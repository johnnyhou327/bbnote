import type { ChatToolCall } from './llm';

/**
 * DeepSeek 的 DSML 工具调用标记解析兜底。
 *
 * 正常情况工具调用走 OpenAI 的 `tool_calls` 字段；但有些 DeepSeek 模型 /
 * 网关会把本应走结构化字段的调用直接当成普通文本吐出来，正文里出现
 * `<｜DSML｜invoke ...>` 或 `<｜｜DSML｜｜ calls>` 这类标记（全角竖线、
 * 双竖线、ASCII 竖线都有）。客户端不认的话：标记原样上屏，模型要查的数据
 * 一条都没查，最后看起来就是「答非所问」或「无响应」。
 *
 * 这里做成流式过滤器：正常文本立刻放出去，DSML 标记及其中的参数收起来、
 * 攒成和原生 tool_calls 一样的 `ChatToolCall`，交给上层走同一套工具执行
 * 和回传流程。标记可能被切在多个 SSE 帧里，所以按字符流缓冲到能判断为止。
 */

export type DsmlFilterEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_start'; name: string }
  | { type: 'tool_call'; call: ChatToolCall };

const WRAPPER_TAGS = new Set(['calls', 'tool_calls', 'function_calls']);
const BARE_TAGS = ['invoke', 'parameter'] as const;
const MARKER = 'DSML';

function isBar(ch: string | undefined): boolean {
  return ch === '|' || ch === '｜';
}

function isSpace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch);
}

/** tag 起始标记能否从 s 这个「以 < 开头」的候选串上判定 */
function classifyStart(s: string): 'no' | 'partial' | 'tag' {
  let i = 1;
  if (i >= s.length) return 'partial';

  if (s[i] === '/') {
    i += 1;
    if (i >= s.length) return 'partial';
  }
  while (i < s.length && isSpace(s[i])) i += 1;
  if (i >= s.length) return 'partial';

  const ch = s[i]!;
  if (isBar(ch)) {
    while (i < s.length && isBar(s[i])) i += 1;
    while (i < s.length && isSpace(s[i])) i += 1;

    for (let k = 0; k < MARKER.length; k += 1) {
      if (i >= s.length) return 'partial';
      if ((s[i] ?? '').toUpperCase() !== MARKER[k]) return 'no';
      i += 1;
    }
    // DSML 后面可能有竖线、空格，然后才是标签名（也存在空标签名的写法）
    while (i < s.length && (isBar(s[i]) || isSpace(s[i]))) i += 1;
    if (i >= s.length) return 'partial';
    const next = s[i]!;
    if (!/[a-zA-Z_]/.test(next) && next !== '>' && next !== '/') return 'no';
    return 'tag';
  }

  // 没带 DSML 前缀的裸标签：只认 invoke / parameter，避免误伤普通文本里的 <>
  const rest = s.slice(i);
  const lower = rest.toLowerCase();
  for (const name of BARE_TAGS) {
    if (lower.startsWith(name)) {
      const after = rest[name.length];
      if (after === undefined) return 'partial';
      if (after === '>' || after === '/' || isSpace(after)) return 'tag';
      return 'no';
    }
    if (name.startsWith(lower)) return 'partial';
  }
  return 'no';
}

interface TagStart {
  index: number;
}

interface FoundTag extends TagStart {
  status: 'tag';
  end: number;
}

type Found = (TagStart & { status: 'partial' }) | FoundTag;

/**
 * 在缓冲区里找下一个可能的 DSML 标签起点。
 * - null：整个缓冲区都是普通文本（没有 `<` 开头像标记的东西）
 * - partial：末尾有个可能是 DSML 标签的半个串，要等后续帧
 * - tag：找到完整标签，end 是 `>` 之后的位置
 */
function findNextTagStart(buffer: string): Found | null {
  let pos = 0;
  for (;;) {
    const idx = buffer.indexOf('<', pos);
    if (idx < 0) return null;
    const candidate = buffer.slice(idx);
    const state = classifyStart(candidate);
    if (state === 'no') {
      pos = idx + 1;
      continue;
    }
    if (state === 'partial') return { index: idx, status: 'partial' };
    const gt = candidate.indexOf('>');
    if (gt < 0) return { index: idx, status: 'partial' };
    return { index: idx, status: 'tag', end: idx + gt + 1 };
  }
}

interface ParsedTag {
  closing: boolean;
  selfClosing: boolean;
  name: string;
  attrs: Record<string, string>;
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (let m = re.exec(source); m !== null; m = re.exec(source)) {
    const key = m[1];
    if (key === undefined) continue;
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key.toLowerCase()] = value;
  }
  return attrs;
}

function parseTag(raw: string): ParsedTag | null {
  if (!raw.startsWith('<') || !raw.endsWith('>')) return null;
  let inner = raw.slice(1, -1).trim();
  let selfClosing = false;
  if (inner.endsWith('/')) {
    selfClosing = true;
    inner = inner.slice(0, -1).trim();
  }
  let closing = false;
  if (inner.startsWith('/')) {
    closing = true;
    inner = inner.slice(1).trim();
  }

  // 剥掉 DSML 前缀。两种形态：
  //   ｜DSML｜ invoke ...   /   ｜｜DSML｜｜ calls   /   ||DSML||...
  const marker = /^(?:[|｜]+\s*DSML\s*[|｜]*\s*)/i;
  if (marker.test(inner)) {
    inner = inner.replace(marker, '');
  }

  inner = inner.trim();
  if (inner === '') return null;
  const nameMatch = /^[a-zA-Z_][\w-]*/.exec(inner);
  if (!nameMatch) return null;
  const name = nameMatch[0];
  const attrs = parseAttrs(inner.slice(name.length));
  return { closing, selfClosing, name: name.toLowerCase(), attrs };
}

function parameterValue(raw: string, stringMode: boolean | null): unknown {
  if (stringMode === true) return raw;
  const trimmed = raw.trim();
  if (stringMode === false) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return trimmed;
    }
  }
  // 没写 string 属性：像 JSON 值就按 JSON 解析，否则当字符串
  if (trimmed !== '' && /^[{["\-0-9tfn]/.test(trimmed)) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      // 落到字符串
    }
  }
  return raw;
}

export class DsmlStreamFilter {
  private buffer = '';
  private mode: 'text' | 'dsml' = 'text';
  private wrapperDepth = 0;
  /** 刚结束一段 DSML，紧跟着的空白不要当成正文吐出去 */
  private justClosedDsml = false;

  private currentCall: string | null = null;
  private params: Record<string, unknown> = {};
  private currentParam: {
    name: string;
    stringMode: boolean | null;
    value: string;
  } | null = null;

  private seq = 0;

  /** 喂一段增量文本，返回这一小段里已经能确定的事件 */
  feed(chunk: string): DsmlFilterEvent[] {
    if (chunk === '') return [];
    this.buffer += chunk;
    const events: DsmlFilterEvent[] = [];

    for (;;) {
      if (this.currentParam !== null) {
        const found = findNextTagStart(this.buffer);
        if (found === null) {
          this.currentParam.value += this.buffer;
          this.buffer = '';
          break;
        }
        if (found.status === 'partial') {
          this.currentParam.value += this.buffer.slice(0, found.index);
          this.buffer = this.buffer.slice(found.index);
          break;
        }
        this.currentParam.value += this.buffer.slice(0, found.index);
        const raw = this.buffer.slice(found.index, found.end);
        this.buffer = this.buffer.slice(found.end);
        this.handleTag(raw, events);
        continue;
      }

      const found = findNextTagStart(this.buffer);
      if (found === null) {
        this.emitText(this.buffer, events);
        this.buffer = '';
        break;
      }
      if (found.status === 'partial') {
        this.emitText(this.buffer.slice(0, found.index), events);
        this.buffer = this.buffer.slice(found.index);
        break;
      }

      const before = this.buffer.slice(0, found.index);
      const raw = this.buffer.slice(found.index, found.end);
      this.buffer = this.buffer.slice(found.end);
      this.emitText(before, events);
      this.handleTag(raw, events);
    }

    return events;
  }

  /** 流结束：把缓冲区里剩下的内容收尾，并吐出此前攒下的工具调用 */
  finish(): DsmlFilterEvent[] {
    const events: DsmlFilterEvent[] = [];

    if (this.currentParam !== null) {
      const param = this.currentParam;
      param.value += this.buffer;
      this.buffer = '';
      this.finishParam();
    }

    if (this.buffer !== '') {
      const found = findNextTagStart(this.buffer);
      if (found === null) {
        this.emitText(this.buffer, events);
      } else if (found.status === 'tag') {
        // 前面的文本还有意义，标签本身（没来得及处理）丢弃
        this.emitText(this.buffer.slice(0, found.index), events);
      } else {
        // 末尾是半个 DSML 标签 / 标记，丢掉，别把原始标记露给用户
        this.emitText(this.buffer.slice(0, found.index), events);
      }
      this.buffer = '';
    }

    if (this.currentCall !== null) this.finishCall(events);
    return events;
  }

  private emitText(text: string, events: DsmlFilterEvent[]): void {
    if (text === '') return;
    if (this.mode === 'dsml') {
      // 标签之间的换行 / 缩进不是回答内容
      if (text.trim() === '') return;
    } else if (this.justClosedDsml) {
      const trimmed = text.replace(/^\s+/, '');
      if (trimmed === '') return;
      this.justClosedDsml = false;
      events.push({ type: 'text', text: trimmed });
      return;
    }
    if (this.mode === 'dsml') this.justClosedDsml = false;
    events.push({ type: 'text', text });
  }

  private enterDsml(): void {
    this.mode = 'dsml';
    this.justClosedDsml = false;
  }

  private leaveDsml(): void {
    if (this.wrapperDepth > 0 || this.currentCall !== null || this.currentParam !== null) return;
    this.mode = 'text';
    this.justClosedDsml = true;
  }

  private handleTag(raw: string, events: DsmlFilterEvent[]): void {
    const tag = parseTag(raw);
    if (!tag) return;
    const name = tag.name;

    if (WRAPPER_TAGS.has(name)) {
      if (tag.closing) {
        this.finishParam();
        if (this.currentCall !== null) this.finishCall(events);
        this.wrapperDepth = Math.max(0, this.wrapperDepth - 1);
        this.leaveDsml();
      } else {
        this.enterDsml();
        this.wrapperDepth += 1;
      }
      return;
    }

    if (name === 'invoke') {
      if (tag.closing) {
        this.finishParam();
        if (this.currentCall !== null) this.finishCall(events);
        this.leaveDsml();
        return;
      }
      this.enterDsml();
      // 上一个 invoke 没写闭合标签就直接开下一个：先把上一个收下来
      this.finishParam();
      if (this.currentCall !== null) this.finishCall(events);
      const toolName = (tag.attrs['name'] ?? '').trim();
      this.currentCall = toolName;
      this.params = {};
      if (toolName !== '' && !tag.selfClosing) {
        events.push({ type: 'tool_start', name: toolName });
      }
      if (tag.selfClosing) {
        this.leaveDsml();
        if (toolName !== '') this.finishCall(events);
      }
      return;
    }

    if (name === 'parameter') {
      if (tag.closing) {
        this.finishParam();
        return;
      }
      if (this.currentCall === null) return;
      this.enterDsml();
      // 上一个参数没闭合：先收尾
      this.finishParam();
      const paramName = (tag.attrs['name'] ?? '').trim();
      if (paramName === '') return;
      const s = tag.attrs['string'];
      const stringMode = s === 'true' ? true : s === 'false' ? false : null;
      this.currentParam = { name: paramName, stringMode, value: '' };
      if (tag.selfClosing) this.finishParam();
      return;
    }
  }

  private finishParam(): void {
    const param = this.currentParam;
    if (param === null) return;
    this.currentParam = null;
    this.params[param.name] = parameterValue(param.value, param.stringMode);
  }

  private finishCall(events: DsmlFilterEvent[]): void {
    this.finishParam();
    const name = this.currentCall;
    this.currentCall = null;
    const input = this.params;
    this.params = {};
    if (name === null || name === '') {
      this.leaveDsml();
      return;
    }
    this.seq += 1;
    const call: ChatToolCall = {
      id: `dsml_${Date.now().toString(36)}_${this.seq}`,
      name,
      arguments: JSON.stringify(input),
      input,
    };
    events.push({ type: 'tool_call', call });
    this.leaveDsml();
  }
}
