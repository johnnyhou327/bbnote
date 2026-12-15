import {
  appendAIMessage,
  deleteAIMessage,
  getActiveProvider,
  getAIContextSnapshot,
  getAIThread,
  listAIMemories,
  listAIMessages,
  markGoalAchievements,
} from '../db/repo';
import { announceAchievements } from './achievementBanner';
import type {
  AIMessage,
  AIMessageFinish,
  AIMessageImage,
  AIToolCallRecord,
  AIWriteProposal,
  ID,
} from '../db/types';
import {
  buildFirstUserMessage,
  buildSystemPrompt,
  buildTurns,
  formatAIStateCard,
  formatResumeNote,
} from './aiContext';
import {
  AI_TOOLS,
  encodeToolResult,
  isWriteTool,
  prepareWrite,
  runTool,
  toolLabel,
  type ToolCallResult,
  type WriteIntent,
} from './aiTools';
import {
  cfgOf,
  describeLLMError,
  streamRequest,
  type ChatToolCall,
  type LLMConfig,
  type WireTurn,
} from './llm';

/**
 * 一次流式对话的全部编排。**故意不放在 React 里。**
 *
 * 以前这段跑在 `useAIChat` 的闭包里，卸载就会 abort —— 用户切回训练页，
 * 正在生成的回答就断了。现在每次会话有一个常驻的 `AIChatSession`，
 * 组件只是它的订阅者：离开页面只是退订，请求继续、答完照样落库，回来
 * 还能看到同一段正在长出来的文字。
 *
 * 另一半是 App 切到后台。iOS 会把 WebView 挂起，30 秒的空闲定时器在
 * 挂起期间不会走，回到前台时可能一次性超时把请求掐掉。所以后台时摘掉
 * 定时器，回前台再重新计 30 秒 —— 能不能真的收完取决于系统有没有把
 * 网络连接保住，但至少不再是我们自己把它杀掉。
 */

/**
 * 空闲超时。从 fetch 之前就开始计时，顺带覆盖「地址填错、请求挂着不返回」。
 * 推理模型出第一个可见字之前可能先思考很久 —— streamRequest 每收到一帧
 * （包括只有 reasoning_content 的帧）都会发 activity 事件重置这个计时，
 * 所以这里只需要兜住真正断掉、什么都不发的连接。
 */
const IDLE_TIMEOUT_SECONDS = 60;
const IDLE_TIMEOUT_MS = IDLE_TIMEOUT_SECONDS * 1000;

/** 流式文本刷界面的节流间隔。快模型每秒上百个 delta，不节流就是重渲染风暴 */
const FLUSH_MS = 50;

/**
 * 一轮会话里最多发几次模型请求。
 *
 * 一次跨多工具的任务（查训练/统计/计划/动作 → 拟计划 → 用户确认写入 → 复核）
 * 很容易超过 5 轮；工具调用多几次没关系，别让正常任务撞到上限。
 * 最后一轮**不再带工具定义**，改为要求模型拿已经查到的内容收口 ——
 * 即使真撞到上限，也是基于已有数据给出回答，而不是报错让用户白等。
 */
const MAX_TOOL_ROUNDS = 12;

/**
 * 预算用完时追加在 system 末尾的一句。没有工具可调之后，模型只能
 * 依据前面几轮的结果回答；查不到的部分要如实说查不到，不能再编一个数字。
 */
const TOOL_BUDGET_NOTE =
  '[工具预算已用完] 这次请求不再提供任何工具。不要再声称要去查询，直接根据上面已经拿到的工具结果回答用户；确实没查到的部分，就明确说没有查到。';

/** 落库的预览长度。和 repo 里 `capToolCalls` 的上限同一口径，这里先截一道省内存 */
const PREVIEW_CHARS = 200;

/** 压成单行再截断 —— 工具结果是多行 JSON，直接上屏会把气泡撑开 */
function flatLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

/** 界面上的一行工具活动。运行中就要上屏，所以 status 比落库记录多一个 'running' */
export interface AIToolActivity {
  name: string;
  /** 一行中文。运行中是工具名，跑完换成带具体参数/范围的那一行 */
  label: string;
  /** 参数的单行摘要，落库时带上（回看历史时知道它拿什么查的） */
  argsPreview: string;
  status: 'running' | 'ok' | 'error' | 'denied';
  resultPreview?: string;
  /** 成功建/改计划后可以点开看的那份计划 */
  planId?: ID;
  /** 被拒绝的提议快照，点开可以看到当时要写的每一行 */
  proposal?: AIWriteProposal;
}

/**
 * 屏幕上那张待确认的写卡。
 *
 * `phase` 有三个值而不是一个布尔「写入中」：失败之后卡**要留在屏幕上**，
 * 否则用户刚看到一行红字就没了，只剩模型一句「写入失败了」。
 */
export interface AIConfirmState {
  intent: WriteIntent;
  phase: 'idle' | 'writing' | 'failed';
  error: string | null;
}

/** 用户在卡上的决定 */
export type ConfirmDecision = 'confirm' | 'cancel';

/** 一次会话在内存里的状态。落库的消息不在这里，由组件用 live query 读 */
export interface AIChatSessionState {
  /** 正在流式接收的文本。**只在内存里**，落库发生在流结束时 */
  partial: string;
  streaming: boolean;
  /** 本次回答查了哪些数据。流式刷新，跑完后跟着消息落库 */
  tools: AIToolActivity[];
  /**
   * 服务商不支持工具调用时的降级提示。**刻意不落库**：
   * 它是每次请求都会重新得出的结论（同一份配置、同一个模型），
   * 存进历史只会让每条消息都挂一句同样的话。
   */
  notice: string | null;
  /** 没能写进消息历史的那种错误（保存失败、没有可用配置） */
  error: string | null;
  /**
   * 待用户点头的写入。非 null 时屏幕上有一张卡，而**数据库一个字节都还没变**。
   * 只有 `resolveConfirm` 点了「确认」，`intent.apply` 才会被调用。
   */
  confirm: AIConfirmState | null;
}

const EMPTY_STATE: AIChatSessionState = {
  partial: '',
  streaming: false,
  tools: [],
  notice: null,
  error: null,
  confirm: null,
};

/** 当前是不是在后台。初始值读一次 document，给「后台里打开发送」这种边角兜底 */
let appHidden = typeof document !== 'undefined' && document.hidden;

let lifecycleHooked = false;

/**
 * 全局只挂一次：App 切前/后台时，通知所有正在跑的会话摘掉 / 重新武装空闲定时器。
 *
 * `@capacitor/app` 是主路径，document 的 visibilitychange 是兜底 ——
 * 两边都触发时只是多清一次 / 多重设一次定时器，没有副作用。
 */
function hookAppLifecycle(): void {
  if (lifecycleHooked || typeof window === 'undefined') return;
  lifecycleHooked = true;

  const apply = (hidden: boolean) => {
    if (appHidden === hidden) return;
    appHidden = hidden;
    for (const s of sessions.values()) {
      if (hidden) s.onAppHidden();
      else s.onAppVisible();
    }
  };

  document.addEventListener('visibilitychange', () => apply(document.hidden));
  void import('@capacitor/app')
    .then(({ App }) => {
      void App.addListener('appStateChange', ({ isActive }) => apply(!isActive));
    })
    .catch(() => {
      // Web / 测试环境没有原生插件，document 那条照样管用
    });
}

export class AIChatSession {
  readonly threadId: ID;

  private state: AIChatSessionState = EMPTY_STATE;
  private listeners = new Set<() => void>();

  private ctrl: AbortController | null = null;
  private busy = false;
  private pending: ((d: ConfirmDecision) => void) | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private partialText = '';
  /** 'user' = 用户点了停止；'timeout' = 卡住了。每次 run 重置 */
  private reason: 'user' | 'timeout' | null = null;
  /** 写卡在等用户点头时，空闲超时必须摘掉 */
  private waitingConfirm = false;

  /** 已落库、但界面还没跟上来的那条消息的 id */
  private savedId: ID | null = null;

  constructor(threadId: ID) {
    this.threadId = threadId;
  }

  getSnapshot = (): AIChatSessionState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    hookAppLifecycle();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      releaseIfIdle(this);
    };
  };

  /** App 进入后台：挂起期间的 30 秒不算数，否则回前台一落地就超时 */
  onAppHidden(): void {
    this.suspendIdle();
  }

  /** 回前台：重新给 30 秒。等确认卡 / 没在跑的时候不用武装 */
  onAppVisible(): void {
    if (this.state.streaming && !this.waitingConfirm) this.armIdle();
  }

  /** 界面已经看到落库的回复，可以把内存里的半截文本收走了 */
  ackSaved(): void {
    this.savedId = null;
    this.partialText = '';
    this.setState({ partial: '' });
  }

  /** 后台任务（提炼记忆、补摘要）应当等这一轮彻底结束再开始 */
  get isBusy(): boolean {
    return this.busy;
  }

  subscriberCount(): number {
    return this.listeners.size;
  }

  /** 已落库、但界面可能还没看到的那条回复。组件用它决定何时清掉 partial */
  get savedMessageId(): ID | null {
    return this.savedId;
  }

  send = async (text: string, images?: AIMessageImage[]): Promise<void> => {
    const trimmed = text.trim();
    const pics = images ?? [];
    // 图片-only 的消息也合法：文字空、图非空就发
    if (trimmed === '' && pics.length === 0) return;
    if (this.busy) return;

    this.busy = true;
    try {
      const provider = await getActiveProvider();
      if (!provider) {
        this.setState({ error: '还没有可用的模型配置，先去设置里加一份' });
        return;
      }

      // 先落库再发请求。失败了重试才不必让用户把话重打一遍
      try {
        await appendAIMessage(
          this.threadId,
          'user',
          trimmed,
          pics.length > 0 ? { images: pics } : undefined,
        );
      } catch (err) {
        console.warn('AI 消息保存失败', err);
        this.setState({ error: '发送失败：这条消息没能保存下来' });
        return;
      }

      const history = await listAIMessages(this.threadId);
      await this.run(history, cfgOf(provider));
    } finally {
      this.busy = false;
      this.notify();
      releaseIfIdle(this);
    }
  };

  retry = async (): Promise<void> => {
    if (this.busy) return;
    this.busy = true;
    try {
      const list = await listAIMessages(this.threadId);
      const last = list[list.length - 1];
      if (!last || last.role !== 'assistant' || last.finish === 'ok') return;

      const provider = await getActiveProvider();
      if (!provider) {
        this.setState({ error: '还没有可用的模型配置，先去设置里加一份' });
        return;
      }

      // 把失败的那条从历史里去掉：带着它重发的话，模型会看到我们自己的
      // 报错文本，然后开始评论那个报错
      const base = list.slice(0, -1);
      await deleteAIMessage(last.id);
      await this.run(base, cfgOf(provider));
    } finally {
      this.busy = false;
      this.notify();
      releaseIfIdle(this);
    }
  };

  stop = (): void => {
    this.ctrl?.abort();
  };

  /**
   * 用户在确认卡上做的决定。
   *
   * 没有待决的卡时还接一次「取消」：那是写入失败之后卡留在屏幕上的情况，
   * 此时点「关闭」只是把它收起来，没有任何别的含义。
   */
  resolveConfirm = (decision: ConfirmDecision): void => {
    const pending = this.pending;
    if (pending) {
      pending(decision);
      return;
    }
    this.setState((s) => (s.confirm !== null && s.confirm.phase === 'failed' ? { confirm: null } : {}));
  };

  private notify(): void {
    for (const l of this.listeners) l();
  }

  private setState(
    patch:
      | Partial<AIChatSessionState>
      | ((s: AIChatSessionState) => Partial<AIChatSessionState>),
  ): void {
    const next = typeof patch === 'function' ? patch(this.state) : patch;
    this.state = { ...this.state, ...next };
    this.notify();
  }

  private suspendIdle(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private armIdle(): void {
    this.suspendIdle();
    // 后台里不武装：系统可能把整个 WebView 挂起，定时器一旦堆积，
    // 回前台时同一刻开火就变成「刚回来就说超时」
    if (appHidden || this.waitingConfirm) return;
    this.idleTimer = setTimeout(() => {
      this.reason = 'timeout';
      this.ctrl?.abort();
    }, IDLE_TIMEOUT_MS);
  }

  private pushDelta(delta: string): void {
    this.partialText += delta;
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.setState({ partial: this.partialText });
    }, FLUSH_MS);
  }

  private async run(history: AIMessage[], cfg: LLMConfig): Promise<void> {
    /**
     * controller 每次 run 现建。它现在活在这个常驻对象上，不随组件卸载销毁 ——
     * 组件走了请求照跑，答完照样落库。
     */
    const ctrl = new AbortController();
    this.ctrl = ctrl;

    this.partialText = '';
    this.reason = null;
    this.waitingConfirm = false;
    this.setState({
      partial: '',
      error: null,
      notice: null,
      streaming: true,
      tools: [],
      // 上一轮失败留下的卡不能带进新的一轮
      confirm: this.state.confirm?.phase === 'failed' ? this.state.confirm : null,
    });

    /**
     * 工具活动的权威副本，和 `partialText` 同一个理由：`for await` 的每一轮
     * 是独立的宏任务，从 state 里读「已经查了几条」拿到的永远是闭包里的旧值。
     */
    const activity: AIToolActivity[] = [];

    /**
     * 读 reason 一律走这个函数。它带返回类型标注，TS 就不会把变量
     * 窄化成「此刻看到的值」—— 定时器回调里那次 `reason = 'timeout'`
     * 是控制流分析看不见的，直接比较会报「两个类型没有重叠」。
     */
    const abortReason = (): 'user' | 'timeout' | null => this.reason;

    /**
     * 等用户在卡上做决定。
     *
     * `ctrl.signal` 上这个 abort 监听**是必须的**：用户按「停止」时这一刻
     * 没有请求在飞，外面的 catch 抓不到。少了它，这个 promise 永远不
     * resolve，`run()` 挂死、`streaming` 一直是 true、输入框再也回不来。
     *
     * 组件卸载**不再** abort：用户只是切到别的页面，回来还要接着点这张卡。
     */
    const waitForDecision = (): Promise<ConfirmDecision> =>
      new Promise((resolve) => {
        const done = (d: ConfirmDecision) => {
          if (this.pending !== done) return;
          this.pending = null;
          this.waitingConfirm = false;
          ctrl.signal.removeEventListener('abort', onAbort);
          resolve(d);
        };
        const onAbort = () => done('cancel');
        if (ctrl.signal.aborted) {
          done('cancel');
          return;
        }
        this.waitingConfirm = true;
        this.pending = done;
        ctrl.signal.addEventListener('abort', onAbort, { once: true });
      });

    /**
     * 一次写调用：先规划成一张卡 → 等用户 → 点了确认才真的写。
     *
     * 顺序是刻意的。`prepareWrite` **只解析、不写**，所以在 `waitForDecision`
     * 返回之前，库里一个字节都没变；而真正写下去的 `intent.apply` 是那次解析
     * 留下的闭包，「卡上显示什么」和「写进去什么」出自同一次解析。
     */
    const runWrite = async (call: ChatToolCall): Promise<ToolCallResult> => {
      const prepared = await prepareWrite(call.name, call.input);
      // 参数不合法 / 无事可做：不打扰用户，直接当工具结果回给模型
      if (prepared.kind === 'plain') return prepared.result;

      const intent = prepared.intent;
      this.suspendIdle();
      this.setState({ confirm: { intent, phase: 'idle', error: null } });
      const decision = await waitForDecision();
      // 停止键和确认卡撞上时不要再留一个会开火的定时器
      if (!ctrl.signal.aborted) this.armIdle();
      this.setState({ confirm: null });

      if (decision === 'cancel') {
        return {
          name: call.name,
          ok: false,
          denied: true,
          label: `${intent.label}（已取消）`,
          // 卡一关就没了。留一份快照，用户事后还能在对话里点开看当时提议了什么
          proposal: {
            title: intent.title,
            label: intent.label,
            rows: intent.rows.map((r) => ({ ...r })),
            ...(intent.note ? { note: intent.note } : {}),
          },
          json: JSON.stringify({
            denied: true,
            reason:
              '用户取消了这次写入，没有任何数据被改动。不要重试同一个写；' +
              '可以问用户哪里不对、想怎么改，或者换个说法再提一次。',
          }),
        };
      }

      // 按钮在这期间禁用，避免二次点击（第二次点击落在 pending 已清空的空档里）
      this.setState({ confirm: { intent, phase: 'writing', error: null } });
      try {
        const out = await intent.apply();
        this.setState({ confirm: null });
        // AI 的写入（补录体重、改训练组）同样可能让目标越线。横幅只在这里
        // 静默补记 —— 不往工具结果里塞，模型不该因为「用户达成了目标」而改变回答
        announceAchievements(await markGoalAchievements());
        // 只有计划类写工具的成功 payload 才带 id；别让一个同名 id 字段把
        // 用户带到不相关的计划上
        const planId =
          call.name === 'create_training_plan' || call.name === 'update_training_plan'
            ? out.payload['id']
            : undefined;
        return {
          name: call.name,
          ok: out.ok !== false,
          label: out.label,
          json: encodeToolResult(out.payload),
          ...(typeof planId === 'string' ? { planId } : {}),
        };
      } catch (err) {
        const message = err instanceof Error && err.message ? err.message : '写入失败';
        // 卡留在屏幕上、footer 只剩「关闭」：用户得看得到底哪里错了
        this.setState({ confirm: { intent, phase: 'failed', error: message } });
        return {
          name: call.name,
          ok: false,
          label: intent.label,
          json: JSON.stringify({
            error: `写入失败：${message}`,
            note: '这次改动可能没有生效，让用户回看对应的页面确认一下再说',
          }),
        };
      }
    };

    let failure: string | null = null;
    /** 最终回答那一轮的思考内容，落库以便下次带 tools 请求时原样传回 */
    let answerReasoning = '';

    try {
      // 每次发送重新采集：模型看到的是最新数据，而不是打开会话那天的。
      // 发出的是一张很小的状态卡 —— 它只是「该去查什么」的索引，
      // 精确数字一律走工具，连工具轮次一起重发时也不会把钱包烧穿
      const [snapshot, memories, thread] = await Promise.all([
        getAIContextSnapshot(),
        listAIMemories(),
        getAIThread(this.threadId),
      ]);
      const context = formatAIStateCard(snapshot);
      // 摘要覆盖到的旧消息不再逐条重发：它们已经被压成一段前情提要，
      // 再发一遍既浪费预算，又可能把最近几轮挤出窗口
      const covered = thread?.summaryUpToSeq ?? 0;
      const windowMessages = covered > 0 ? history.filter((m) => m.seq > covered) : history;
      const turns: WireTurn[] = [
        {
          role: 'user',
          content: buildFirstUserMessage(
            context,
            memories,
            thread?.summary ?? null,
            // 隔天重开旧会话时先对时：历史没有时间戳，模型会把上次的话
            // 当成刚说的。这条提示让「今天」重新成为基准
            formatResumeNote(windowMessages),
          ),
        },
        ...buildTurns(windowMessages),
      ];

      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        this.armIdle();
        const calls: ChatToolCall[] = [];
        /** 这一轮吐的可见文本。它要么是最终回答，要么是「我查一下」这类过渡话 */
        let roundText = '';
        /** 这一轮模型吐出的思考内容 */
        let roundReasoning = '';

        /**
         * 最后一轮不再发工具定义，并明确要求模型收口。预算用完之后
         * 与其报错让用户白等，不如让它拿已经查到的数据给出一个回答。
         */
        const lastRound = round === MAX_TOOL_ROUNDS - 1;
        if (lastRound) {
          this.setState({ notice: '工具查询轮次已用完，下面是基于已查到内容的回答' });
        }

        // 文本跨轮**累加**进 partialText（不在轮次间清零）：用户看到的是一条
        // 连贯的回答，落库也仍然只在最后写一次
        for await (const ev of streamRequest(
          cfg,
          lastRound ? `${buildSystemPrompt()}\n\n${TOOL_BUDGET_NOTE}` : buildSystemPrompt(),
          turns,
          lastRound ? undefined : AI_TOOLS,
          ctrl.signal,
        )) {
          this.armIdle();
          if (ev.type === 'text') {
            roundText += ev.text;
            this.pushDelta(ev.text);
          } else if (ev.type === 'reasoning') {
            roundReasoning += ev.text;
          } else if (ev.type === 'tool_call') {
            calls.push(ev.call);
          } else if (ev.type === 'notice') {
            this.setState({ notice: ev.text });
          }
        }

        // 停止键在流中间按下：这一轮的工具不再执行，但已经吐出来的文本照常落库
        if (ctrl.signal.aborted) {
          answerReasoning = roundReasoning;
          break;
        }
        // 没有工具调用 = 这就是最终回答。
        // 最后一轮手里没有工具，哪怕服务端硬塞 tool_calls 也不执行，直接收口
        if (lastRound || calls.length === 0) {
          answerReasoning = roundReasoning;
          break;
        }

        /**
         * 带 tool_calls 的轮次**只在这段内存里存在**。
         * 它绝不落库：历史里没有配对的 `role:'tool'` / `tool_result`，
         * 一旦被塞回请求，OpenAI 兼容端和 Anthropic 都会 400。
         * 详见 types.ts 里 `AIMessage.toolCalls` 的注释。
         */
        // reasoning_content 是思考模式工具循环的硬要求：下一轮请求必须原样带上，
        // 否则服务端会以「The reasoning_content in the thinking mode must be
        // passed back to the API」400 拒绝。
        turns.push({
          role: 'assistant',
          content: roundText,
          toolCalls: calls,
          ...(roundReasoning !== '' ? { reasoningContent: roundReasoning } : {}),
        });

        const results: { toolCallId: string; content: string }[] = [];
        for (const call of calls) {
          if (ctrl.signal.aborted) break;

          const argsPreview = flatLine(
            // input 为 null = 参数碎片没拼成合法 JSON。照样执行，
            // 工具会说「参数不是完整的 JSON」，模型据此重试
            call.input === null ? '(参数不完整)' : JSON.stringify(call.input),
            PREVIEW_CHARS,
          );
          // 先把「正在查」推上屏再执行：工具要读库，这中间用户盯着空白界面
          const at = activity.length;
          activity.push({
            name: call.name,
            label: toolLabel(call.name),
            argsPreview,
            status: 'running',
          });
          this.setState({ tools: [...activity] });

          // 两个入口都永不抛：失败也是一条 ok:false 的结果回到模型（界面标红）。
          // 写工具走确认门 —— 它自己会先把 activity[at] 改成 denied / 或由下面统一收尾
          const res = isWriteTool(call.name)
            ? await runWrite(call)
            : await runTool(call.name, call.input);
          activity[at] = {
            name: res.name,
            label: res.label,
            argsPreview,
            status: res.denied ? 'denied' : res.ok ? 'ok' : 'error',
            resultPreview: flatLine(res.json, PREVIEW_CHARS),
            ...(res.planId !== undefined ? { planId: res.planId } : {}),
            ...(res.proposal !== undefined ? { proposal: res.proposal } : {}),
          };
          this.setState({ tools: [...activity] });
          results.push({ toolCallId: call.id, content: res.json });
        }

        if (ctrl.signal.aborted) break;
        turns.push({ role: 'tool', results });
      }
    } catch (err) {
      if (this.reason === null && ctrl.signal.aborted) this.reason = 'user';
      const why = abortReason();
      if (why === 'timeout') {
        failure = `超时了：${IDLE_TIMEOUT_SECONDS} 秒没有新内容`;
      } else if (why === 'user') {
        failure = '已停止';
      } else {
        failure = describeLLMError(err);
      }
    } finally {
      this.suspendIdle();
      if (this.flushTimer !== null) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      // 收尾时补一次全量：节流窗口里最后几个 delta 还没上过屏
      this.setState({
        partial: this.partialText,
        streaming: false,
        // 卡不能跨轮残留。失败那张是例外：它要留着让用户看清原因，
        // 由用户自己点「关闭」收走
        confirm:
          this.state.confirm !== null && this.state.confirm.phase === 'failed'
            ? this.state.confirm
            : null,
      });
      this.pending = null;
      this.waitingConfirm = false;
    }

    /**
     * 在「工具执行中」或「两轮之间」按下停止时，abort **不会抛异常** ——
     * 那一刻没有请求在飞，所以 catch 根本不会执行，reason 也就没人来设。
     * 不补这一次判断，用户按了停止却会落库一条 finish:'ok' 的回复。
     */
    if (failure === null && ctrl.signal.aborted) {
      if (this.reason === null) this.reason = 'user';
      failure =
        abortReason() === 'timeout'
          ? `超时了：${IDLE_TIMEOUT_SECONDS} 秒没有新内容`
          : '已停止';
    }

    const text = this.partialText;
    // 模型一个字都没吐、也没成功调工具：落库成「成功」只会留下一条空气泡，
    // 用户看起来就是无响应。标成错误，至少能点「重试」
    if (failure === null && text.trim() === '') {
      failure = '模型没有返回内容';
    }
    const finish: AIMessageFinish =
      failure === null ? 'ok' : abortReason() === 'user' ? 'stopped' : 'error';

    // 界面活动行 → 落库元数据。原始工具返回**不落库**，只留一行预览
    const records: AIToolCallRecord[] = activity.map((a) => ({
      name: a.name,
      label: a.label,
      argsPreview: a.argsPreview,
      // 此刻循环已经结束，不可能还有 running
      status: a.status === 'error' ? 'error' : a.status === 'denied' ? 'denied' : 'ok',
      ...(a.resultPreview ? { resultPreview: a.resultPreview } : {}),
      ...(a.planId !== undefined ? { planId: a.planId } : {}),
      ...(a.proposal !== undefined ? { proposal: a.proposal } : {}),
    }));

    try {
      // 只在流结束时落库一次。逐帧写的话：每个 delta 一次事务 →
      // 每次事务触发 useLiveQuery 重跑 → 流循环和重渲染互相打架，
      // 而且模型答得慢时库里会留下一串半截消息
      const saved = await appendAIMessage(this.threadId, 'assistant', text, {
        finish,
        ...(failure !== null ? { errorText: failure } : {}),
        model: cfg.model,
        ...(records.length > 0 ? { toolCalls: records } : {}),
        ...(answerReasoning !== '' ? { reasoningContent: answerReasoning } : {}),
      });
      if (!saved) {
        this.setState({ error: '这条回复没能保存：会话已经不在' });
        return;
      }
      this.savedId = saved.id;
      // 出错的那条回复也落库了，失败原因挂在消息自己身上（errorText），
      // 界面从消息读，不再看这个局部状态
      this.setState({ error: null });
    } catch (err) {
      // 不能 void 掉：存失败却一声不响，用户会以为回答还在
      console.warn('AI 回复保存失败', err);
      this.setState({ error: '回复已生成，但保存失败' });
    } finally {
      if (this.ctrl === ctrl) this.ctrl = null;
      releaseIfIdle(this);
    }
  }

}

const sessions = new Map<ID, AIChatSession>();

/** 取（或建）一个常驻会话。同一个 threadId 永远拿到同一个实例 */
export function getChatSession(threadId: ID): AIChatSession {
  let session = sessions.get(threadId);
  if (session === undefined) {
    session = new AIChatSession(threadId);
    sessions.set(threadId, session);
  }
  return session;
}

/** 没有订阅者、也没在跑：这个实例可以回收了。下次进来重建成空状态即可 */
function releaseIfIdle(session: AIChatSession): void {
  if (session.isBusy) return;
  // listeners 是私有的，这里用一遍 subscribe 的语义不好直接读 —— 换成公开的计数
  if (session.subscriberCount() === 0) sessions.delete(session.threadId);
}

/**
 * 等某个会话「真的忙完」再执行回调：流结束、回复也落库之后。
 *
 * 离开会话时提炼记忆 / 补前情提要用的。以前它跟 abort 抢跑；现在流会
 * 继续跑下去，必须在回复落库后再读历史，否则摘要里永远缺最后一段。
 */
export function whenThreadIdle(threadId: ID, cb: () => void): void {
  const session = sessions.get(threadId);
  if (session === undefined || (!session.isBusy && !session.getSnapshot().streaming)) {
    queueMicrotask(cb);
    return;
  }
  const unsub = session.subscribe(() => {
    if (!session.isBusy && !session.getSnapshot().streaming) {
      unsub();
      cb();
    }
  });
}
