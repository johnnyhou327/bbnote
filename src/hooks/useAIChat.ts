import { useEffect, useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { listAIMessages } from '../db/repo';
import type { AIMessage, AIMessageImage, ID } from '../db/types';
import {
  getChatSession,
  type AIChatSessionState,
  type AIConfirmState,
  type AIToolActivity,
  type ConfirmDecision,
} from '../lib/aiChatSession';

export type { AIConfirmState, AIToolActivity, ConfirmDecision };

/**
 * AI 助手的一次会话在界面上的视图。
 *
 * 真正的请求编排不在这里，而在 `lib/aiChatSession.ts` 里那个常驻对象上 ——
 * 这样用户切走页面、App 进后台，正在生成的回答都不会因为组件卸载而中断。
 * 这个 hook 只负责两件事：订阅那份内存状态、把消息表读出来。
 */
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
  const session = getChatSession(threadId);

  // 常驻对象上的状态订阅。subscribe 只增删一个 listener，不碰请求生命周期
  const live = useSyncExternalStoreShim(session);

  /**
   * 落库成功、且 useLiveQuery 已经把这条推上来之后，才把 partial 交出去。
   * 直接清掉的话，Dexie 的变更通知和这次通知不在同一个 batch 里，
   * 屏幕上会闪一下「回答消失又出现」。
   *
   * 组件不在场时没人 ack，partial 留在内存里也没有界面读它；
   * 下次进来发送时会先清空，不会串台。
   */
  useEffect(() => {
    const id = session.savedMessageId;
    if (id === null) return;
    if (!messages?.some((m) => m.id === id)) return;
    session.ackSaved();
  }, [messages, session]);

  const last = messages?.[messages.length - 1];
  const canRetry = !live.streaming && !!last && last.role === 'assistant' && last.finish !== 'ok';

  return {
    messages,
    partial: live.partial,
    streaming: live.streaming,
    tools: live.tools,
    notice: live.notice,
    error: live.error,
    confirm: live.confirm,
    resolveConfirm: session.resolveConfirm,
    send: session.send,
    stop: session.stop,
    retry: session.retry,
    canRetry,
  };
}

/**
 * React 19 自带 `useSyncExternalStore`，这里单独包一层只是为了让
 * 「快照一定是同一对象」这条约束只写一次：session 每次变化都造新对象，
 * 没变化就返回旧对象。
 */
function useSyncExternalStoreShim(session: ReturnType<typeof getChatSession>): AIChatSessionState {
  return useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
}
