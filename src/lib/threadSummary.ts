/**
 * 长会话的「前情提要」。
 *
 * 聊天每次只带最近 20 轮、8000 字的原文；再往前的会被窗口挤掉，模型于是
 * 表现得像失忆 —— 前面说好的目标、伤病、限制都不记得了。这里把**被挤掉的
 * 那部分**压成一段摘要，每轮随状态卡一起带上，原文仍然留在库里。
 *
 * 摘要只在**离开会话之后**跑，而且必须攒够新消息才跑（见 MIN_SUMMARY_MESSAGES），
 * 不是每聊一句就多发一次请求。它和记忆提炼是两件事：记忆是「用户是谁」，
 * 摘要是「这次聊到哪了」。
 */
import { getAIThread, getActiveProvider, updateAIThread } from '../db/repo';
import type { AIMessage, ID } from '../db/types';
import { cfgOf, streamRequest, type LLMConfig } from './llm';

/** 摘要正文上限。它每轮都要重发，不能比状态卡还长 */
export const MAX_THREAD_SUMMARY_CHARS = 1200;

/**
 * 最近这么多条消息永远按原文发送，不进摘要。
 *
 * 12 条约等于 6 个来回 —— 足够模型接上「刚才说到哪」；同时给 8000 字的
 * 历史预算留出余量，长消息也不会把最近一轮挤掉。
 */
export const SUMMARY_RECENT_MESSAGES = 12;

/** 攒够这么多条「还没进摘要」的消息才值得再打一次模型 */
export const MIN_SUMMARY_MESSAGES = 8;

/** 一次摘要请求最多送多少字。只取最近的一段，更早的已经在上一版摘要里了 */
export const MAX_SUMMARY_INPUT_CHARS = 6000;

const SYSTEM = [
  '你是 bbnote 的会话摘要器。把用户与健身助手更早的对话压缩成一段「前情提要」，',
  '供助手在后续对话里接着用。',
  '',
  '保留：用户的目标与计划、伤病与禁忌、器械与作息限制、明确说过的偏好、',
  '已经得出的结论和还没解决的问题、约定好的下一步。',
  '丢掉：寒暄、重复、助手查了哪些工具、工具返回的原始数据（那些可以重查）。',
  '不要编造对话里没有的内容，不要给建议。用第三人称「用户」。',
  `只输出摘要正文，不要标题、列表符号或代码块，最多 ${MAX_THREAD_SUMMARY_CHARS} 字。`,
].join('\n');

/**
 * 还没有进摘要、且已经落在原文窗口之外的消息。
 *
 * `upToSeq` 是上一版摘要覆盖到的那条消息。返回的是「摘要该补上的那一段」，
 * 最近 SUMMARY_RECENT_MESSAGES 条永远留给原文。
 */
export function summaryCandidates(messages: AIMessage[], upToSeq: number | null): AIMessage[] {
  const usable = messages.filter((m) => m.content.trim() !== '');
  if (usable.length <= SUMMARY_RECENT_MESSAGES) return [];
  const older = usable.slice(0, usable.length - SUMMARY_RECENT_MESSAGES);
  const covered = upToSeq ?? 0;
  return older.filter((m) => m.seq > covered);
}

export function formatSummaryInput(
  messages: AIMessage[],
  previous: string | null,
): string {
  const lines: string[] = [];
  if (previous !== null && previous.trim() !== '') {
    lines.push('【之前的摘要】', previous.trim(), '');
  }
  lines.push('【新增的对话】');

  const picked: string[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.content.trim() === '') continue;
    const text = m.content.trim().slice(0, 1200);
    const line = `${m.role === 'user' ? '用户' : '助手'}：${text}`;
    if (picked.length > 0 && chars + line.length > MAX_SUMMARY_INPUT_CHARS) break;
    picked.push(line);
    chars += line.length + 1;
  }
  lines.push(...picked.reverse());
  return lines.join('\n');
}

/** 模型爱包一层 ``` 或先写「好的，摘要如下：」—— 都剥掉，只留正文 */
export function parseThreadSummary(raw: string): string | null {
  let text = raw.replace(/```[a-zA-Z]*/g, '').trim();
  text = text.replace(/^(好的[，,。]?\s*)?(以下是)?(摘要|总结)(如下)?[：:]\s*/u, '');
  text = text.trim();
  if (text === '') return null;
  return text.slice(0, MAX_THREAD_SUMMARY_CHARS);
}

/** 真发一次摘要请求。失败由调用方处理，这里不吞 */
export async function summarizeThread(
  cfg: LLMConfig,
  previous: string | null,
  messages: AIMessage[],
  signal: AbortSignal,
): Promise<string | null> {
  let text = '';
  for await (const event of streamRequest(
    cfg,
    SYSTEM,
    [{ role: 'user', content: formatSummaryInput(messages, previous) }],
    undefined,
    signal,
  )) {
    if (event.type === 'text') text += event.text;
  }
  return parseThreadSummary(text);
}

const inFlight = new Set<ID>();

/** 测试用总开关：渲染测试里关掉，免得后台请求串进网络桩 */
let enabled = true;

export function setThreadSummaryEnabled(value: boolean): void {
  enabled = value;
}

/**
 * 离开会话时调用。条件不够就什么也不做，**不返回 promise** —— 这是后台动作。
 * 失败静默；下次离开同一个会话、且攒够新消息时会再试。
 */
export function maybeSummarizeThread(input: {
  threadId: ID;
  messages: AIMessage[];
  consented: boolean;
}): void {
  if (!enabled || !input.consented) return;
  if (inFlight.has(input.threadId)) return;
  // 同步占位：两次调用之间隔着好几个 await，晚一步加会双发
  inFlight.add(input.threadId);

  void (async () => {
    try {
      const thread = await getAIThread(input.threadId);
      if (!thread) return;
      const candidates = summaryCandidates(input.messages, thread.summaryUpToSeq ?? null);
      if (candidates.length < MIN_SUMMARY_MESSAGES) return;

      const provider = await getActiveProvider();
      if (!provider) return;

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30_000);
      try {
        const summary = await summarizeThread(
          cfgOf(provider),
          thread.summary ?? null,
          candidates,
          ctrl.signal,
        );
        if (summary === null) return;

        const maxSeq = Math.max(...candidates.map((m) => m.seq));
        const fresh = await getAIThread(input.threadId);
        // 会话被删了，或另一个摘要已经覆盖到更后面 —— 不要倒回去覆盖
        if (!fresh || (fresh.summaryUpToSeq ?? 0) >= maxSeq) return;
        await updateAIThread(input.threadId, { summary, summaryUpToSeq: maxSeq });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      // 后台动作：断网、模型不听话都不该打扰用户，水位也没动，下次再试
      console.warn('会话摘要失败', err);
    } finally {
      inFlight.delete(input.threadId);
    }
  })();
}
