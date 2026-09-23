import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  appendAIMessage,
  deleteAIMessage,
  getActiveProvider,
  getAIContextSnapshot,
  listAIMessages,
} from '../db/repo';
import type { AIMessage, AIMessageFinish, ID } from '../db/types';
import {
  buildFirstUserMessage,
  buildSystemPrompt,
  buildTurns,
  formatAIContext,
} from '../lib/aiContext';
import { describeLLMError, streamChat, type ChatTurn, type LLMConfig } from '../lib/llm';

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

export interface AIChatState {
  /** 已落库的消息。undefined = 还在加载 */
  messages: AIMessage[] | undefined;
  /** 正在流式接收的文本。**只在内存里**，落库发生在流结束时 */
  partial: string;
  streaming: boolean;
  /** 没能写进消息历史的那种错误（保存失败、没有可用配置） */
  error: string | null;
  send: (text: string) => Promise<void>;
  stop: () => void;
  retry: () => Promise<void>;
  /** 末尾那条回复是失败或被打断的，可以重试 */
  canRetry: boolean;
}

export function useAIChat(threadId: ID): AIChatState {
  const messages = useLiveQuery(() => listAIMessages(threadId), [threadId]);

  const [partial, setPartial] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      setStreaming(true);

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

      let failure: string | null = null;

      try {
        // 每轮重新采集：模型每一轮看到的都是最新数据，而不是打开会话那天的
        const context = formatAIContext(await getAIContextSnapshot());
        const turns: ChatTurn[] = [
          { role: 'user', content: buildFirstUserMessage(context) },
          ...buildTurns(history),
        ];

        arm();
        for await (const delta of streamChat(cfg, buildSystemPrompt(), turns, ctrl.signal)) {
          arm();
          pushDelta(delta);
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
      }

      const text = partialRef.current;
      const finish: AIMessageFinish =
        failure === null ? 'ok' : abortReason() === 'user' ? 'stopped' : 'error';

      try {
        // 只在流结束时落库一次。逐帧写的话：每个 delta 一次事务 →
        // 每次事务触发 useLiveQuery 重跑 → 流循环和重渲染互相打架，
        // 而且模型答得慢时库里会留下一串半截消息
        const saved = await appendAIMessage(threadId, 'assistant', text, {
          finish,
          ...(failure !== null ? { errorText: failure } : {}),
          model: cfg.model,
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
    async (text: string) => {
      const trimmed = text.trim();
      if (trimmed === '') return;

      await withLock(async () => {
        const provider = await getActiveProvider();
        if (!provider) {
          setError('还没有可用的模型配置，先去设置里加一份');
          return;
        }

        // 先落库再发请求。失败了重试才不必让用户把话重打一遍
        try {
          await appendAIMessage(threadId, 'user', trimmed);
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

  const last = messages?.[messages.length - 1];
  const canRetry = !streaming && !!last && last.role === 'assistant' && last.finish !== 'ok';

  return { messages, partial, streaming, error, send, stop, retry, canRetry };
}

/** 只挑协议需要的字段传给网络层 —— provider 里那堆时间戳不该跟着跑 */
function cfgOf(p: {
  protocol: LLMConfig['protocol'];
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
}): LLMConfig {
  return {
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    apiKey: p.apiKey,
    model: p.model,
    maxTokens: p.maxTokens,
  };
}
