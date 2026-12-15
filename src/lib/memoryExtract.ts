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

/** 忽略列表给模型看的条数上限，避免长列表挤占提炼正文 */
export const MAX_IGNORED_MEMORY_PROMPT = 40;

/**
 * 把「已有记忆 + 用户忽略过的 + 最近对话」拼成一段给模型看的正文。
 * 忽略过的也列出来，是因为只靠事后按字面过滤挡不住模型换个说法再提一次。
 */
export function formatExtractionInput(
  messages: AIMessage[],
  existing: AIMemory[],
  ignored: string[] = [],
): string {
  const lines: string[] = [];

  if (existing.length > 0) {
    lines.push('【已经记住的（不要重复提议）】');
    for (const memory of existing.slice(0, 40)) lines.push(`- ${memory.content}`);
    lines.push('');
  }

  const ignoredList = ignored
    .map((content) => content.replace(/\s+/g, ' ').trim())
    .filter((content) => content !== '');
  if (ignoredList.length > 0) {
    lines.push('【用户已经忽略的（不要再提议，也不要换个说法重复）】');
    for (const content of ignoredList.slice(-MAX_IGNORED_MEMORY_PROMPT)) {
      lines.push(`- ${content}`);
    }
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
  ignored: string[] = [],
): Promise<MemoryCandidate[]> {
  let text = '';
  for await (const event of streamRequest(
    cfg,
    SYSTEM,
    [{ role: 'user', content: formatExtractionInput(messages, existing, ignored) }],
    undefined,
    signal,
  )) {
    if (event.type === 'text') text += event.text;
  }

  const known = new Set([
    ...existing.map((m) => m.content.replace(/\s+/g, ' ').trim().toLowerCase()),
    ...ignored.map((content) => content.replace(/\s+/g, ' ').trim().toLowerCase()),
  ]);
  return parseMemoryCandidates(text).filter(
    (c) => !known.has(c.content.replace(/\s+/g, ' ').trim().toLowerCase()),
  );
}

/**
 * 把几条分散的用户记忆合并成一条精炼记忆。
 *
 * 和自动提炼一样只调一次无工具的纯文本请求；调用方拿到结果后先给用户
 * 预览确认，确认之前旧记忆一条都不会动。
 */
const MERGE_SYSTEM = [
  '你是 bbnote 的记忆整理器。把用户选中的若干条长期记忆合并成一条更精炼的记忆。',
  '',
  '要求：保留每条里所有不同的事实与限制，去掉重复；相互矛盾时保留更具体、更近期的说法，或综合成不矛盾的表述；不要添加原文没有的信息，不要推测；主语是用户。',
  `合并后只有一句话，最多 ${MAX_MEMORY_CHARS} 字。`,
  `category 只能是 ${AI_MEMORY_CATEGORIES.join(' / ')} 之一，选最贴合的一条。`,
  '只输出 JSON 对象，不要代码块、不要解释。格式：{"content":"…","category":"health"}',
].join('\n');

/** 把选中的记忆按编号列给模型看 */
export function formatMergeInput(memories: AIMemory[]): string {
  const lines = ['【要合并的记忆】'];
  for (let i = 0; i < memories.length; i += 1) {
    const memory = memories[i];
    if (memory) lines.push(`${i + 1}. ${memory.content}`);
  }
  return lines.join('\n');
}

/**
 * 解析合并结果。模型同样可能先写一句客套话或包代码块，所以取第一个 `{`
 * 到最后一个 `}`。内容为空、超长或不是对象一律判为失败，让用户重试，
 * 不把半截结果塞进库。
 */
export function parseMergedMemory(raw: string): MemoryCandidate | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  const record = parsed as Record<string, unknown>;
  const content =
    typeof record.content === 'string' ? record.content.replace(/\s+/g, ' ').trim() : '';
  if (content === '' || content.length > MAX_MEMORY_CHARS) return null;

  const rawCategory = typeof record.category === 'string' ? record.category : '';
  const category = (AI_MEMORY_CATEGORIES as readonly string[]).includes(rawCategory)
    ? (rawCategory as AIMemoryCategory)
    : 'other';
  return { content, category };
}

/** 真发一次合并请求。失败/解析不出来返回 null，由界面提示重试 */
export async function mergeMemories(
  cfg: LLMConfig,
  memories: AIMemory[],
  signal: AbortSignal,
): Promise<MemoryCandidate | null> {
  let text = '';
  for await (const event of streamRequest(
    cfg,
    MERGE_SYSTEM,
    [{ role: 'user', content: formatMergeInput(memories) }],
    undefined,
    signal,
  )) {
    if (event.type === 'text') text += event.text;
  }
  return parseMergedMemory(text);
}
