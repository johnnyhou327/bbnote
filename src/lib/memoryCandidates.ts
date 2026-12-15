/**
 * 「刚刚聊完，有 N 条记忆待确认」的全局小队列。
 *
 * 为什么要一个模块级 store，而不是挂在界面上：提炼是在**用户离开会话之后**
 * 才跑的。跑完时那个会话组件已经卸载了，结果总得有个地方落 ——
 * 落到库里就是「模型没经确认就写了记忆」，落到组件 state 里又跟着卸载一起没了。
 * 这里只在内存里放一会儿，用户去记忆页处理完就清掉；即使 App 被杀掉，
 * 丢的也只是几条候选，不会丢已确认的记忆。
 */
import { useSyncExternalStore } from 'react';
import {
  getActiveProvider,
  ignoreMemoryContents,
  listAIMemories,
  listIgnoredMemoryContents,
} from '../db/repo';
import type { AIMessage, ID } from '../db/types';
import { cfgOf } from './llm';
import { extractMemories, type PendingMemory } from './memoryExtract';

let pending: PendingMemory[] = [];
const listeners = new Set<() => void>();
// 用户忽略过的内容。内存里留一份，方便同步挡住后台刚提炼完、正要进队列的旧候选
let ignoredKeys = new Set<string>();

function contentKey(content: string): string {
  return content.replace(/\s+/g, ' ').trim().toLowerCase();
}

function emit(): void {
  for (const listener of listeners) listener();
}

function snapshot(): PendingMemory[] {
  return pending;
}

export function subscribePendingMemories(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePendingMemories(): PendingMemory[] {
  return useSyncExternalStore(subscribePendingMemories, snapshot, snapshot);
}

export function getPendingMemories(): PendingMemory[] {
  return pending;
}

/** 往队列里加候选。同样或已被忽略的内容不再进队列 */
export function addPendingMemories(items: PendingMemory[]): void {
  const known = new Set(pending.map((m) => contentKey(m.content)));
  const fresh = items.filter((m) => {
    const key = contentKey(m.content);
    if (ignoredKeys.has(key) || known.has(key)) return false;
    known.add(key);
    return true;
  });
  if (fresh.length === 0) return;
  pending = [...pending, ...fresh];
  emit();
}

/** 处理完（写入或忽略）的候选从队列里去掉 */
export function removePendingMemories(contents: string[]): void {
  const drop = new Set(contents.map(contentKey));
  const next = pending.filter((m) => !drop.has(contentKey(m.content)));
  if (next.length === pending.length) return;
  pending = next;
  emit();
}

/**
 * 用户点「全部忽略」，或者写入时没勾选某几条：把这些候选永久记成已忽略，
 * 并从当前提醒队列里拿走。以后提炼和进队列都会跳过它们。
 */
export async function ignorePendingMemories(contents: string[]): Promise<void> {
  const cleaned = contents
    .map((content) => content.replace(/\s+/g, ' ').trim())
    .filter((content) => content !== '');
  if (cleaned.length === 0) return;
  await ignoreMemoryContents(cleaned);
  for (const content of cleaned) ignoredKeys.add(contentKey(content));
  removePendingMemories(cleaned);
}

export function clearPendingMemories(): void {
  if (pending.length === 0) return;
  pending = [];
  emit();
}

/**
 * 每个会话已经提炼到哪条消息（按 seq）。只在内存里，App 重启后归零 ——
 * 代价是重启后第一次离开会话可能多提炼一次，重复的候选会按内容去重，
 * 不会写重。
 */
const watermark = new Map<ID, number>();
const inFlight = new Set<ID>();

/** 测试用：把队列和水位都清掉 */
export function resetMemoryExtraction(): void {
  pending = [];
  watermark.clear();
  inFlight.clear();
  ignoredKeys = new Set();
  emit();
}

/**
 * 测试用总开关。渲染测试里关掉：那里用网络桩模拟聊天，卸载时冒出的
 * 后台提炼会多打一次桩，把「第几次请求」数乱。提炼本身在 data 测试里
 * 用假 fetch 单独验证。
 */
let enabled = true;

export function setMemoryExtractionEnabled(value: boolean): void {
  enabled = value;
}

/**
 * 离开会话时调用。没有新消息、正在提炼、或还没同意联网时直接跳过。
 *
 * **不返回 promise**：这是背景动作，界面不该等它。失败静默，
 * 下次离开同一个会话会再试一次。
 */
export function maybeExtractMemories(input: {
  threadId: ID;
  threadTitle: string;
  messages: AIMessage[];
  consented: boolean;
}): void {
  if (!enabled || !input.consented) return;

  const usable = input.messages.filter((m) => m.content.trim() !== '');
  // 至少一问一答才谈得上「这次聊了什么」
  const hasUser = usable.some((m) => m.role === 'user');
  const hasAssistant = usable.some((m) => m.role === 'assistant');
  if (!hasUser || !hasAssistant) return;

  const maxSeq = Math.max(...usable.map((m) => m.seq));
  if ((watermark.get(input.threadId) ?? -1) >= maxSeq) return;
  if (inFlight.has(input.threadId)) return;
  inFlight.add(input.threadId);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30_000);

  void (async () => {
    try {
      const provider = await getActiveProvider();
      if (!provider) return;
      const [existing, ignored] = await Promise.all([
        listAIMemories(),
        listIgnoredMemoryContents(),
      ]);
      // 提炼期间可能刚有新一轮忽略，合并进来再挡一次
      for (const content of ignored) ignoredKeys.add(contentKey(content));
      const candidates = await extractMemories(
        cfgOf(provider),
        usable,
        existing,
        ctrl.signal,
        ignored,
      );
      watermark.set(input.threadId, maxSeq);
      addPendingMemories(
        candidates.map((candidate) => ({
          ...candidate,
          threadId: input.threadId,
          threadTitle: input.threadTitle,
        })),
      );
    } catch (err) {
      // 静默：网络失败/模型不认 JSON 都不该在用户切页面时弹错误。
      // 水位不前移，下次离开还会再试
      console.warn('提炼记忆失败', err);
    } finally {
      clearTimeout(timer);
      inFlight.delete(input.threadId);
    }
  })();
}
