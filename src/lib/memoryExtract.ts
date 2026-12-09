/**
 * 从一段对话里提炼「值得长期记住」的候选记忆。
 *
 * 只提炼、不写入 —— 候选先摆在记忆页上，用户勾选确认后才进库。这是用户
 * 定下的规则：自动提炼可以省事，但「模型自己决定记住什么」不行。
 *
 * 这里刻意不复用聊天的那套工具调用：提炼只需要读一段文本、吐一段 JSON，
 * 给它工具只会让模型去查数据、把一次便宜的小请求变成一次昂贵的多轮。
 */
import {
  AI_MEMORY_CATEGORIES,
  MAX_MEMORY_CHARS,
  type AIMemory,
  type AIMemoryCategory,
  type AIMessage,
} from '../db/types';
import { streamRequest, type LLMConfig } from './llm';

/** 一次提炼最多产出几条。太多会变成「什么都记」，用户还得逐条删 */
export const MAX_MEMORY_CANDIDATES = 5;

/** 送给提炼请求的对话正文上限。只取最近的部分，旧消息早就被聊透了 */
export const MAX_EXTRACT_TRANSCRIPT_CHARS = 6000;

export interface MemoryCandidate {
  content: string;
  category: AIMemoryCategory;
}

/** 候选在界面上还要带上来源会话，方便用户想起来「这是哪次聊的」 */
export interface PendingMemory extends MemoryCandidate {
  threadId: string;
  threadTitle: string;
}

const SYSTEM = [
  '你是 bbnote 的记忆整理器。从用户与健身助手的对话里，找出值得**长期记住**的用户信息。',
  '',
  '只记稳定的、以后每次对话都用得上的事实与偏好：伤病与禁忌、器械条件、作息、称呼、训练习惯、明确说过的偏好。',
  '不要记一次性的训练数据（某天做了几组几 kg）、临时计划、助手自己的建议或推测。',
  '用户没有明确表达的内容不要补全、不要猜测。每条一句话，主语是用户，最多 ' +
    MAX_MEMORY_CHARS +
    ' 字。',
  '最多输出 ' +
    MAX_MEMORY_CANDIDATES +
    ' 条；没有值得记的就输出空数组 []。',
  `category 只能是 ${AI_MEMORY_CATEGORIES.join(' / ')} 之一。`,
  '只输出 JSON 数组，不要代码块、不要解释。格式：[{"content":"…","category":"health"}]',
].join('\n');

/** 把「已有记忆 + 最近对话」拼成一段给模型看的正文 */
export function formatExtractionInput(messages: AIMessage[], existing: AIMemory[]): string {
  const lines: string[] = [];

  if (existing.length > 0) {
    lines.push('【已经记住的（不要重复提议）】');
    for (const memory of existing.slice(0, 40)) lines.push(`- ${memory.content}`);
    lines.push('');
  }

  lines.push('【这次的对话】');
  const picked: string[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.content.trim() === '') continue;
    const text = message.content.trim().slice(0, 1200);
    const line = `${message.role === 'user' ? '用户' : '助手'}：${text}`;
    if (picked.length > 0 && chars + line.length > MAX_EXTRACT_TRANSCRIPT_CHARS) break;
    picked.push(line);
    chars += line.length + 1;
  }
  lines.push(...picked.reverse());
  return lines.join('\n');
}

/**
 * 解析模型吐回来的 JSON。模型很爱在数组外面包一层 ```json，
 * 或者先写一句「好的，我找到这些：」—— 所以取第一个 `[` 到最后一个 `]`，
 * 而不是假设整段就是 JSON。
 */
export function parseMemoryCandidates(raw: string): MemoryCandidate[] {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: MemoryCandidate[] = [];
  const seen = new Set<string>();
  for (const item of parsed) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    const content =
      typeof record.content === 'string' ? record.content.replace(/\s+/g, ' ').trim() : '';
    if (content === '' || content.length > MAX_MEMORY_CHARS) continue;

    const rawCategory = typeof record.category === 'string' ? record.category : '';
    const category = (AI_MEMORY_CATEGORIES as readonly string[]).includes(rawCategory)
      ? (rawCategory as AIMemoryCategory)
      : 'other';

    const key = content.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ content, category });
    if (out.length >= MAX_MEMORY_CANDIDATES) break;
  }
  return out;
}

/**
 * 真发一次提炼请求。失败就返回空数组 —— 这是**后台**动作，
 * 不该弹错误打断用户；下一次离开会话时会再试。
 */
export async function extractMemories(
  cfg: LLMConfig,
  messages: AIMessage[],
  existing: AIMemory[],
  signal: AbortSignal,
): Promise<MemoryCandidate[]> {
  let text = '';
  for await (const event of streamRequest(
    cfg,
    SYSTEM,
    [{ role: 'user', content: formatExtractionInput(messages, existing) }],
    undefined,
    signal,
  )) {
    if (event.type === 'text') text += event.text;
  }

  const known = new Set(existing.map((m) => m.content.trim().toLowerCase()));
  return parseMemoryCandidates(text).filter((c) => !known.has(c.content.toLowerCase()));
}
