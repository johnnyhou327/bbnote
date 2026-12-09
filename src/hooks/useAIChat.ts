import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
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
import { announceAchievements } from '../lib/achievementBanner';
import type {
  AIMessage,
  AIMessageFinish,
  AIMessageImage,
  AIToolCallRecord,
  ID,
} from '../db/types';
import {
  buildFirstUserMessage,
  buildSystemPrompt,
  buildTurns,
  formatAIStateCard,
  formatResumeNote,
} from '../lib/aiContext';
import {
  AI_TOOLS,
  encodeToolResult,
  isWriteTool,
  prepareWrite,
  runTool,
  toolLabel,
  type ToolCallResult,
  type WriteIntent,
} from '../lib/aiTools';
import {
  cfgOf,
  describeLLMError,
  streamRequest,
  type ChatToolCall,
  type LLMConfig,
  type WireTurn,
} from '../lib/llm';

/**
 * 一次流式对话的全部编排。
 *
 * 单独一个 hook 而不是塞进 AIScreen 的 JSX 里，是因为这里有三件互相牵连
 * 的事需要一个唯一归属地：abort 的生命周期、StrictMode 的双挂载、
 * 以及「半截文本落库」。放进组件里这三件事会散在 effect、事件回调
 * 和渲染之间，每一处都只看得到一半。
 */

/** 空闲超时。从 fetch 之前就开始计时，顺带覆盖「地址填错、请求挂着不返回」 */
const IDLE_TIMEOUT_MS = 30_000;

/** 流式文本刷界面的节流间隔。快模型每秒上百个 delta，不节流就是重渲染风暴 */
const FLUSH_MS = 50;

/**
 * 一轮会话里最多执行几轮工具。
 *
 * 5 是「先用 append_to_session 试一次 → 被拒（那天有两次，得给 which）→ 改用 which
 * 再来一次」这条真实路径的长度：搜索动作、查那天有哪几次训练、第一次追加被拒、
 * 带着 which 重试成功，正好四轮有调用，第五轮留给模型说话。卡在 4 上的话，
 * 第 4 轮有调用就直接判「查询次数太多」把整轮掐掉，用户看到的是「问了几次没答上来」。
 *
 * 有上限是必须的：模型可以无限地「再查一次」，没有这个数它会把 token 烧在一个
 * 死循环里，而用户只看到一个转圈的界面。
 */
const MAX_TOOL_ROUNDS = 5;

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

export interface AIChatState {
  /** 已落库的消息。undefined = 还在加载 */
  messages: AIMessage[] | undefined;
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
  resolveConfirm: (decision: ConfirmDecision) => void;
  send: (text: string, images?: AIMessageImage[]) => Promise<void>;
  stop: () => void;
  retry: () => Promise<void>;
  /** 末尾那条回复是失败或被打断的，可以重试 */
  canRetry: boolean;
}

export function useAIChat(threadId: ID): AIChatState {
  const messages = useLiveQuery(() => listAIMessages(threadId), [threadId]);

  const [partial, setPartial] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [tools, setTools] = useState<AIToolActivity[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<AIConfirmState | null>(null);

  /**
   * 权威副本在 ref 里，state 只是渲染镜像。
   * `for await` 的每一轮是独立的宏任务，从 state 读「上一轮的文本」
   * 拿到的永远是闭包里的旧值 —— 这是这类代码最常见的 bug。
   */
  const partialRef = useRef('');
  const ctrlRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const flushRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 已落库、但界面还没跟上来的那条消息的 id。用来决定何时把 partial 交还给库里 */
  const savedIdRef = useRef<ID | null>(null);
  /**
   * 正在等用户点确认的那个 resolver。
   *
   * 放在 ref 里而不是 state：`run()` 那个 `for await` 循环活在普通闭包里，
   * 从 state 只能读到它开始那一轮的值 —— 和 `partialRef` 同一个理由。
   */
  const pendingRef = useRef<((d: ConfirmDecision) => void) | null>(null);

  // 落库成功、且 useLiveQuery 已经把这条推上来之后，才把 partial 交出去。
  // 直接 setPartial('') 的话，Dexie 的变更通知和这次 setState 不在同一个
  // batch 里，屏幕上会闪一下「回答消失又出现」
  useEffect(() => {
    const id = savedIdRef.current;
    if (!id) return;
    if (!messages?.some((m) => m.id === id)) return;
    savedIdRef.current = null;
    partialRef.current = '';
    setPartial('');
  }, [messages]);

  // 卸载即停。`for await` 的循环活在普通闭包里，组件卸载**不会**让它停下 ——
  // 它会继续烧 token 直到答完。停掉既省钱，也省下一条用户看不见的请求
  useEffect(
    () => () => {
      ctrlRef.current?.abort();
      if (flushRef.current !== null) clearTimeout(flushRef.current);
    },
    [],
  );

  const pushDelta = useCallback((delta: string) => {
    partialRef.current += delta;
    if (flushRef.current !== null) return;
    flushRef.current = setTimeout(() => {
      flushRef.current = null;
      setPartial(partialRef.current);
    }, FLUSH_MS);
  }, []);

  const run = useCallback(
    async (history: AIMessage[], cfg: LLMConfig): Promise<void> => {
      /**
       * controller 在这里 new，**不在 effect 里**。
       * StrictMode 下 React 19 会 mount → unmount → mount；如果 controller
       * 由 effect 创建、又在同一个 effect 的清理里 abort，第二次挂载拿到的
       * 就是已经被 abort 的那一个，首次发送必然立刻失败。
       * （main.tsx 开着 StrictMode，render.tsx 没开，所以测试抓不到这一类）
       */
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;

      partialRef.current = '';
      setPartial('');
      setError(null);
      setNotice(null);
      setStreaming(true);
      /**
       * 工具活动的权威副本，和 `partialRef` 同一个理由：`for await` 的每一轮
       * 是独立的宏任务，从 state 里读「已经查了几条」拿到的永远是闭包里的旧值。
       */
      const activity: AIToolActivity[] = [];
      setTools([]);

      // 'user' = 用户点了停止或切走了页面；'timeout' = 卡住了
      let reason: 'user' | 'timeout' | null = null;
      /**
       * 读 reason 一律走这个函数。它带返回类型标注，TS 就不会把变量
       * 窄化成「此刻看到的值」—— 定时器回调里那次 `reason = 'timeout'`
       * 是控制流分析看不见的，直接比较会报「两个类型没有重叠」。
       */
      const abortReason = (): 'user' | 'timeout' | null => reason;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const arm = () => {
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          reason = 'timeout';
          ctrl.abort();
        }, IDLE_TIMEOUT_MS);
      };
      /**
       * 摘掉空闲超时。
       *
       * 等用户点确认的时候必须摘：那个 30 秒是「服务器多久没吐东西」的容忍度，
       * 而用户盯着确认卡读上一分钟是完全正常的。不摘的话定时器会在读卡读到
       * 一半时开火，把整轮中断 —— 卡还挂在屏幕上，背后的请求已经死了。
       */
      const suspend = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
      };

      /**
       * 等用户在卡上做决定。
       *
       * `ctrl.signal` 上这个 abort 监听**是必须的**：用户按「停止」和组件卸载
       * 走的都是 `ctrl.abort()`，而这一刻没有请求在飞，外面的 catch 抓不到。
       * 少了它，这个 promise 永远不 resolve，`run()` 挂死、`streaming` 一直是
       * true、输入框再也回不来。
       */
      const waitForDecision = (): Promise<ConfirmDecision> =>
        new Promise((resolve) => {
          const done = (d: ConfirmDecision) => {
            if (pendingRef.current !== done) return;
            pendingRef.current = null;
            ctrl.signal.removeEventListener('abort', onAbort);
            resolve(d);
          };
          const onAbort = () => done('cancel');
          if (ctrl.signal.aborted) {
            done('cancel');
            return;
          }
          pendingRef.current = done;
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
        suspend();
        setConfirm({ intent, phase: 'idle', error: null });
        const decision = await waitForDecision();
        // 卸载之后不要再留一个会开火的空定时器
        if (!ctrl.signal.aborted) arm();
        setConfirm(null);

        if (decision === 'cancel') {
          return {
            name: call.name,
            ok: false,
            denied: true,
            label: `${intent.label}（已取消）`,
            json: JSON.stringify({
              denied: true,
              reason:
                '用户取消了这次写入，没有任何数据被改动。不要重试同一个写；' +
                '可以问用户哪里不对、想怎么改，或者换个说法再提一次。',
            }),
          };
        }

        // 按钮在这期间禁用，避免二次点击（第二次点击落在 pendingRef 已清空的空档里）
        setConfirm({ intent, phase: 'writing', error: null });
        try {
          const out = await intent.apply();
          setConfirm(null);
          // AI 的写入（补录体重、改训练组）同样可能让目标越线。横幅只在这里
          // 静默补记 —— 不往工具结果里塞，模型不该因为「用户达成了目标」而改变回答
          announceAchievements(await markGoalAchievements());
          return {
            name: call.name,
            ok: out.ok !== false,
            label: out.label,
            json: encodeToolResult(out.payload),
          };
        } catch (err) {
          const message = err instanceof Error && err.message ? err.message : '写入失败';
          // 卡留在屏幕上、footer 只剩「关闭」：用户得看得到底哪里错了
          setConfirm({ intent, phase: 'failed', error: message });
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

      try {
        // 每次发送重新采集：模型看到的是最新数据，而不是打开会话那天的。
        // 发出的是一张很小的状态卡 —— 它只是「该去查什么」的索引，
        // 精确数字一律走工具，连工具轮次一起重发时也不会把钱包烧穿
        const [snapshot, memories, thread] = await Promise.all([
          getAIContextSnapshot(),
          listAIMemories(),
          getAIThread(threadId),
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
          arm();
          const calls: ChatToolCall[] = [];
          /** 这一轮吐的可见文本。它要么是最终回答，要么是「我查一下」这类过渡话 */
          let roundText = '';

          // 文本跨轮**累加**进 partialRef（不在轮次间清零）：用户看到的是一条
          // 连贯的回答，落库也仍然只在最后写一次
          for await (const ev of streamRequest(
            cfg,
            buildSystemPrompt(),
            turns,
            AI_TOOLS,
            ctrl.signal,
          )) {
            arm();
            if (ev.type === 'text') {
              roundText += ev.text;
              pushDelta(ev.text);
            } else if (ev.type === 'tool_call') {
              calls.push(ev.call);
            } else if (ev.type === 'notice') {
              setNotice(ev.text);
            }
          }

          // 停止键在流中间按下：这一轮的工具不再执行，但已经吐出来的文本照常落库
          if (ctrl.signal.aborted) break;
          // 没有工具调用 = 这就是最终回答
          if (calls.length === 0) break;

          if (round === MAX_TOOL_ROUNDS - 1) {
            failure = '查询次数太多，已停止';
            break;
          }

          /**
           * 带 tool_calls 的轮次**只在这段内存里存在**。
           * 它绝不落库：历史里没有配对的 `role:'tool'` / `tool_result`，
           * 一旦被塞回请求，OpenAI 兼容端和 Anthropic 都会 400。
           * 详见 types.ts 里 `AIMessage.toolCalls` 的注释。
           */
          turns.push({ role: 'assistant', content: roundText, toolCalls: calls });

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
            setTools([...activity]);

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
            };
            setTools([...activity]);
            results.push({ toolCallId: call.id, content: res.json });
          }

          if (ctrl.signal.aborted) break;
          turns.push({ role: 'tool', results });
        }
      } catch (err) {
        if (reason === null && ctrl.signal.aborted) reason = 'user';
        const why = abortReason();
        if (why === 'timeout') {
          failure = '超时了：30 秒没有新内容';
        } else if (why === 'user') {
          failure = '已停止';
        } else {
          failure = describeLLMError(err);
        }
      } finally {
        if (timer !== null) clearTimeout(timer);
        if (flushRef.current !== null) {
          clearTimeout(flushRef.current);
          flushRef.current = null;
        }
        // 收尾时补一次全量：节流窗口里最后几个 delta 还没上过屏
        setPartial(partialRef.current);
        setStreaming(false);
        // 卡不能跨轮残留。失败那张是例外：它要留着让用户看清原因，
        // 由用户自己点「关闭」收走
        setConfirm((c) => (c !== null && c.phase === 'failed' ? c : null));
      }

      /**
       * 在「工具执行中」或「两轮之间」按下停止时，abort **不会抛异常** ——
       * 那一刻没有请求在飞，所以 catch 根本不会执行，reason 也就没人来设。
       * 不补这一次判断，用户按了停止却会落库一条 finish:'ok' 的回复。
       */
      if (failure === null && ctrl.signal.aborted) {
        if (reason === null) reason = 'user';
        failure = abortReason() === 'timeout' ? '超时了：30 秒没有新内容' : '已停止';
      }

      const text = partialRef.current;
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
      }));

      try {
        // 只在流结束时落库一次。逐帧写的话：每个 delta 一次事务 →
        // 每次事务触发 useLiveQuery 重跑 → 流循环和重渲染互相打架，
        // 而且模型答得慢时库里会留下一串半截消息
        const saved = await appendAIMessage(threadId, 'assistant', text, {
          finish,
          ...(failure !== null ? { errorText: failure } : {}),
          model: cfg.model,
          ...(records.length > 0 ? { toolCalls: records } : {}),
        });
        if (!saved) {
          setError('这条回复没能保存：会话已经不在');
          return;
        }
        savedIdRef.current = saved.id;
        // 出错的那条回复也落库了，失败原因挂在消息自己身上（errorText），
        // 界面从消息读，不再看这个局部状态
        setError(null);
      } catch (err) {
        // 不能 void 掉：存失败却一声不响，用户会以为回答还在
        console.warn('AI 回复保存失败', err);
        setError('回复已生成，但保存失败');
      }
    },
    [threadId, pushDelta],
  );

  /** 起一轮之前占住手。两次快速点击都通过了检查的话，会写出两条用户消息 */
  const withLock = useCallback(async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      await fn();
    } finally {
      busyRef.current = false;
    }
  }, []);

  const send = useCallback(
    async (text: string, images?: AIMessageImage[]) => {
      const trimmed = text.trim();
      const pics = images ?? [];
      // 图片-only 的消息也合法：文字空、图非空就发
      if (trimmed === '' && pics.length === 0) return;

      await withLock(async () => {
        const provider = await getActiveProvider();
        if (!provider) {
          setError('还没有可用的模型配置，先去设置里加一份');
          return;
        }

        // 先落库再发请求。失败了重试才不必让用户把话重打一遍
        try {
          await appendAIMessage(
            threadId,
            'user',
            trimmed,
            pics.length > 0 ? { images: pics } : undefined,
          );
        } catch (err) {
          console.warn('AI 消息保存失败', err);
          setError('发送失败：这条消息没能保存下来');
          return;
        }

        const history = await listAIMessages(threadId);
        await run(history, cfgOf(provider));
      });
    },
    [threadId, run, withLock],
  );

  const retry = useCallback(async () => {
    await withLock(async () => {
      const list = await listAIMessages(threadId);
      const last = list[list.length - 1];
      if (!last || last.role !== 'assistant' || last.finish === 'ok') return;

      const provider = await getActiveProvider();
      if (!provider) {
        setError('还没有可用的模型配置，先去设置里加一份');
        return;
      }

      // 把失败的那条从历史里去掉：带着它重发的话，模型会看到我们自己的
      // 报错文本，然后开始评论那个报错
      const base = list.slice(0, -1);
      await deleteAIMessage(last.id);
      await run(base, cfgOf(provider));
    });
  }, [threadId, run, withLock]);

  const stop = useCallback(() => {
    ctrlRef.current?.abort();
  }, []);

  /**
   * 用户在确认卡上做的决定。
   *
   * 没有待决的卡时还接一次「取消」：那是写入失败之后卡留在屏幕上的情况，
   * 此时点「关闭」只是把它收起来，没有任何别的含义。
   */
  const resolveConfirm = useCallback((decision: ConfirmDecision) => {
    const pending = pendingRef.current;
    if (pending) {
      pending(decision);
      return;
    }
    setConfirm((c) => (c !== null && c.phase === 'failed' ? null : c));
  }, []);

  const last = messages?.[messages.length - 1];
  const canRetry = !streaming && !!last && last.role === 'assistant' && last.finish !== 'ok';

  return {
    messages,
    partial,
    streaming,
    tools,
    notice,
    error,
    confirm,
    resolveConfirm,
    send,
    stop,
    retry,
    canRetry,
  };
}
