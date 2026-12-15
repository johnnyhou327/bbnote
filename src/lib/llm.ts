import type { LLMProtocol } from '../db/types';
import { assertNever } from './assert';
import { DsmlStreamFilter, type DsmlFilterEvent } from './dsml';
import { createSSEDecoder, type SSEFrame } from './sse';

/**
 * 与大模型服务通信的唯一入口。
 *
 * 只支持两套协议：OpenAI 兼容（绝大多数厂商都提供）和 Anthropic 原生。
 * 所有厂商差异都收敛在 buildRequest 那一个 switch 里 —— 这是刻意的：
 * 真机上的网络行为在测试里跑不到（服务商的真实响应、真实 CORS），
 * 能测的只有这个纯函数，所以差异必须只有一处，才锁得住。
 */

/** Anthropic 不给 max_tokens 直接 400，所以总得给一个 */
export const DEFAULT_MAX_TOKENS = 2048;

/** Anthropic 要求显式声明 API 版本 */
const ANTHROPIC_VERSION = '2023-06-01';

/**
 * 探活用的回复上限。刻意取小 —— 只为看通不通，真跑一次 2048 token 的生成太贵。
 * 不给到 1 是因为带思考的模型需要更高的下限。
 */
const PROBE_MAX_TOKENS = 64;

export interface LLMConfig {
  protocol: LLMProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
}

/**
 * 只挑协议需要的字段。后台请求（记忆提炼、会话摘要）和聊天走同一条路，
 * 但都不该把 provider 里那堆时间戳、启用标记带出去。
 */
export function cfgOf(p: {
  protocol: LLMProtocol;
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

/**
 * 一轮消息的内容。纯文字仍是字符串（90% 的轮次都是），带图片的轮次
 * 才用块数组 —— 两套协议的图片块长得不一样，由 buildRequest 各拼各的。
 */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; dataUrl: string };

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string | ChatContentPart[];
  /**
   * 助手历史轮次的思考内容（DeepSeek 等思考模式模型返回的 reasoning_content）。
   * 开启工具调用时，思考模式下要求把历史里的 reasoning_content 原样传回，
   * 否则整次请求会被 400 拒绝。旧数据没有这个字段，发请求时会补空串占位。
   */
  reasoningContent?: string;
}

/** `data:image/jpeg;base64,…` → Anthropic 要的两半。解析不了返回 null */
function parseDataUrl(dataUrl: string): { mediaType: string; data: string } | null {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/.exec(dataUrl);
  if (!m || !m[1] || !m[2]) return null;
  return { mediaType: m[1], data: m[2] };
}

/** OpenAI 兼容协议的块：图片是 `image_url`，URL 直接吃 data URL */
function openAIContent(content: string | ChatContentPart[]): unknown {
  if (typeof content === 'string') return content;
  return content.map((p) =>
    p.type === 'text'
      ? { type: 'text', text: p.text }
      : { type: 'image_url', image_url: { url: p.dataUrl } },
  );
}

/**
 * Anthropic 的块：图片要拆成 media_type + 纯 base64。
 * 空文本块非法（见工具轮次那条注释），所以空串直接不塞。
 */
function anthropicContent(content: string | ChatContentPart[]): unknown {
  if (typeof content === 'string') return content;
  const blocks: Record<string, unknown>[] = [];
  for (const p of content) {
    if (p.type === 'text') {
      if (p.text !== '') blocks.push({ type: 'text', text: p.text });
      continue;
    }
    const parsed = parseDataUrl(p.dataUrl);
    if (parsed) {
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: parsed.mediaType, data: parsed.data },
      });
    }
  }
  // content: [] 是非法请求。真出现这个形态（图坏了、文字也空）就退回空串，
  // 至少不会把整轮 400 掉
  return blocks.length > 0 ? blocks : '';
}

/**
 * 工具调用。两套协议对参数的要求不一样，所以**两个形态都留着**：
 * OpenAI 兼容要那段 JSON **字符串**原样回传，Anthropic 要**解析好的对象**。
 * 在流式收口时一次性把两者都算出来，比在拼请求时再解析靠谱 ——
 * 那时已经知道流有没有被截断了。
 */
export interface ChatToolCall {
  id: string;
  name: string;
  /** 累积出来的原始 JSON 串。空串表示这个工具不吃参数 */
  arguments: string;
  /** 解析后的对象。解析失败（流被截断）为 null，执行前会被拦下 */
  input: Record<string, unknown> | null;
}

/** 带工具调用的 assistant 轮次。content 是这一轮吐出的可见文本，可能为空串 */
export interface AssistantToolTurn {
  role: 'assistant';
  content: string;
  toolCalls: ChatToolCall[];
  /** 这一轮思考过程中模型返回的 reasoning_content，下一轮必须原样带上 */
  reasoningContent?: string;
}

/**
 * 工具执行结果轮。**一个轮次装 N 条结果**：OpenAI 兼容要摊成 N 条独立消息，
 * Anthropic 要收成一条 user 消息里的 N 个块 —— 摊开还是收拢由 buildRequest
 * 决定，调用方不必知道。
 */
export interface ToolResultTurn {
  role: 'tool';
  results: { toolCallId: string; content: string }[];
}

/**
 * 发给网络层的消息。`ChatTurn` 仍然是成员，所以 testConnection、
 * buildTurns 和既有测试一行都不用改。
 */
export type WireTurn = ChatTurn | AssistantToolTurn | ToolResultTurn;

export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema，object 类型 */
  parameters: Record<string, unknown>;
}

function isToolCallTurn(t: WireTurn): t is AssistantToolTurn {
  return t.role === 'assistant' && 'toolCalls' in t;
}

function isToolResultTurn(t: WireTurn): t is ToolResultTurn {
  return t.role === 'tool';
}

/**
 * 既没有文本、也没有工具调用的 assistant 轮次不携带任何信息，整个不发。
 *
 * 正常流程造不出这种轮次（useAIChat 只在确实有调用时才 push），
 * 但发出去的形态是：OpenAI 那边 `{role:'assistant', content:null}` 有些网关会 400，
 * Anthropic 那边会拼出 `content: []` —— 空内容数组是非法请求。
 * 与其在两条分支里各防一次，不如在源头当它不存在。
 */
function isEmptyAssistantTurn(t: WireTurn): boolean {
  return isToolCallTurn(t) && t.content.trim() === '' && t.toolCalls.length === 0;
}

/**
 * 无参工具的 arguments 在流里是空串。空串不是合法 JSON，
 * 严格网关（DeepSeek 新版等）会拿「must be valid JSON」把整个请求 400 掉，
 * 所以回传前一律补成 `{}`。
 */
function normalizeArgs(call: ChatToolCall): string {
  const s = call.arguments.trim();
  return s === '' ? '{}' : call.arguments;
}

export interface LLMRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * 把用户粘进来的地址收拾成 baseUrl。
 *
 * 三件事，都是照着真实误操作来的：粘了整条 URL（……/v1/chat/completions）、
 * 结尾多一个斜杠、忘了写 https://。放任不管的话拼出来的地址是 404，
 * 而 404 的报错看不出是地址的问题。
 *
 * 刻意**不**自动补 /v1：有些服务商的路径不是 /v1（智谱是 /api/paas/v4），
 * 猜错了反而更难查。界面上实时显示拼出来的完整地址，让人自己看。
 */
export function normalizeBaseUrl(raw: string): string {
  let s = raw.trim();
  if (s === '') return '';

  // 缺协议头。本机地址补 http，其余补 https —— 局域网里的 Ollama 没有证书
  if (!/^https?:\/\//i.test(s)) {
    const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
      s,
    );
    s = `${isLocal ? 'http' : 'https'}://${s}`;
  }

  // 误粘了整条路径：剥到 base 为止
  for (const suffix of ['/chat/completions', '/completions', '/messages']) {
    if (s.toLowerCase().endsWith(suffix)) {
      s = s.slice(0, -suffix.length);
      break;
    }
  }

  return s.replace(/\/+$/, '');
}

/** 拼出这次请求要打的完整地址。界面上那份「完整地址」预览用的也是它 */
export function fullUrl(cfg: LLMConfig): string {
  const base = normalizeBaseUrl(cfg.baseUrl);
  return cfg.protocol === 'anthropic' ? `${base}/messages` : `${base}/chat/completions`;
}

/**
 * 造一次请求。
 *
 * 表格式的差异说明见两套协议各自的注释。有两个坑必须写在这里，
 * 因为它们都属于「报错完全看不出原因」那一类：
 *
 * 1. Anthropic 必须带 `anthropic-dangerous-direct-browser-access`，
 *    漏了就是 CORS 预检失败，浏览器只给一句 `TypeError: Failed to fetch`。
 *    这是整个功能里最容易漏、又最难自查的一项 —— 名字里那个
 *    "dangerous" 就是它存在的理由（官方默认禁止浏览器直连）。
 * 2. **不发 temperature。** 当前 Claude 4.6+ 全家、以及一部分 OpenAI
 *    推理模型收到它会直接 400。不发就绕开一整类用户看不懂的报错，
 *    而各家默认值本来就够用。max_tokens 在 OpenAI 协议里同理保持可选。
 */
export function buildRequest(
  cfg: LLMConfig,
  system: string,
  turns: WireTurn[],
  stream: boolean,
  tools?: ToolDef[],
): LLMRequest {
  const base = normalizeBaseUrl(cfg.baseUrl);
  const useTools = tools !== undefined && tools.length > 0;

  switch (cfg.protocol) {
    case 'openai': {
      // 一个工具结果轮次摊成 N 条独立消息，顺序必须跟 tool_calls 里的 id 对得上
      const outgoing: Record<string, unknown>[] = turns.flatMap(
        (t): Record<string, unknown>[] => {
          if (isEmptyAssistantTurn(t)) return [];
          if (isToolResultTurn(t)) {
            return t.results.map((r) => ({
              role: 'tool',
              tool_call_id: r.toolCallId,
              content: r.content,
            }));
          }
          if (isToolCallTurn(t)) {
            const calls = t.toolCalls.map((c) => ({
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: normalizeArgs(c) },
            }));
            return [
              {
                role: 'assistant',
                // 带工具调用的轮次按规范把空文本写成 null，不是空串
                content: t.content === '' ? null : t.content,
                // DeepSeek 思考模式：请求带 tools 时，历史 assistant 消息里的
                // reasoning_content 必须原样传回，否则 400。不带 tools 时官方
                // 文档说明无需传回（传了也会被忽略），所以不带 tools 的请求
                // 保持原样，避免给严格网关多塞不认识的可选字段。
                // 旧消息没有存过 reasoning_content，用空串占位，保证字段存在。
                ...(useTools ? { reasoning_content: t.reasoningContent ?? '' } : {}),
                // 空数组不能发出去。严格网关见到 `tool_calls: []` 直接 400，
                // 而「这一轮没有工具调用」本来就该是字段缺席
                ...(calls.length > 0 ? { tool_calls: calls } : {}),
              },
            ];
          }
          return [
            {
              role: t.role,
              content: openAIContent(t.content),
              ...(t.role === 'assistant' && useTools
                ? { reasoning_content: t.reasoningContent ?? '' }
                : {}),
            },
          ];
        },
      );

      return {
        url: `${base}/chat/completions`,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: {
          model: cfg.model,
          // system 走 messages[0]
          messages: system ? [{ role: 'system', content: system }, ...outgoing] : outgoing,
          stream,
          // 用户没填就不发这个字段 —— 省略在 OpenAI 协议里是合法的，
          // 而且能绕开「推理模型只认 max_completion_tokens」那类兼容问题
          ...(cfg.maxTokens > 0 ? { max_tokens: cfg.maxTokens } : {}),
          ...(useTools
            ? {
                tools: tools.map((t) => ({
                  type: 'function',
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
              }
            : {}),
        },
      };
    }

    case 'anthropic': {
      // 反过来：一个结果轮次收成**一条** user 消息，里面装 N 个 tool_result 块。
      // Anthropic 要求 assistant 的 tool_use 紧接着就是回答它的 user 轮次
      const outgoing: Record<string, unknown>[] = turns
        .filter((t) => !isEmptyAssistantTurn(t))
        .map((t) => {
          if (isToolResultTurn(t)) {
            return {
              role: 'user',
              content: t.results.map((r) => ({
                type: 'tool_result',
                tool_use_id: r.toolCallId,
                content: r.content,
              })),
            };
          }
          if (isToolCallTurn(t)) {
            return {
              role: 'assistant',
              content: [
                // 空文本块是非法内容，干脆不塞这个块
                ...(t.content === '' ? [] : [{ type: 'text', text: t.content }]),
                ...t.toolCalls.map((c) => ({
                  type: 'tool_use',
                  id: c.id,
                  name: c.name,
                  // 这里必须是**已解析的对象**。input 为 null 说明流被截断了，
                  // 给 {} 让服务端先接住，真正的报错由工具执行那一层给
                  input: c.input ?? {},
                })),
              ],
            };
          }
          return { role: t.role, content: anthropicContent(t.content) };
        });

      return {
        url: `${base}/messages`,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.apiKey,
          'anthropic-version': ANTHROPIC_VERSION,
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: {
          model: cfg.model,
          max_tokens: cfg.maxTokens > 0 ? cfg.maxTokens : DEFAULT_MAX_TOKENS,
          // system 是顶层字段。塞进 messages 数组会被 400
          ...(system ? { system } : {}),
          messages: outgoing,
          stream,
          ...(useTools
            ? {
                tools: tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  input_schema: t.parameters,
                })),
              }
            : {}),
        },
      };
    }

    default:
      return assertNever(cfg.protocol);
  }
}

/** 服务端返回的错误。status 为 null 表示错误来自流中途而不是 HTTP 状态码 */
export class LLMError extends Error {
  status: number | null;

  constructor(message: string, status: number | null) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
  }
}

function parseJSON(text: string): Record<string, unknown> | null {
  const s = text.trim();
  if (s === '' || (s[0] !== '{' && s[0] !== '[')) return null;
  try {
    const v: unknown = JSON.parse(s);
    return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    // 坏 JSON 返回 null 而不是抛错：流里混进一个半截帧不该让整条流断掉
    return null;
  }
}

/** 从各种形态的 error 字段里抠出人话 */
function errorMessage(err: unknown): string | null {
  if (typeof err === 'string' && err.trim() !== '') return err;
  if (err !== null && typeof err === 'object') {
    const m = (err as { message?: unknown }).message;
    if (typeof m === 'string' && m.trim() !== '') return m;
  }
  return null;
}

/**
 * 从出错的响应里抠出人话。
 *
 * 两种形态都吃：OpenAI 兼容的 `{error:{message}}`、Anthropic 的
 * `{type:'error',error:{message}}`。都解析不出来就退回正文前 200 字 ——
 * 地址填错时网关常常返回一页 HTML，不截断的话会往界面上糊一屏标签。
 *
 * **密钥永远不进这里**：只读服务端的响应正文，绝不回显请求头。
 */
export async function readErrorBody(res: Response): Promise<string> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    // 正文读不出来（连接已经断了）也要给出状态码，不能把错误吞掉
  }
  const payload = parseJSON(text);
  const detail = payload ? (errorMessage(payload.error) ?? errorMessage(payload)) : null;
  if (detail) return detail;

  const trimmed = text.trim();
  if (trimmed === '') return `HTTP ${res.status}`;
  return trimmed.slice(0, 200);
}

/**
 * 把各种失败翻成中文。集中在这一处，聊天页和「测试连接」共用同一套说法。
 *
 * 状态码那几条给的是**下一步做什么**，不是状态码的含义 ——
 * 用户看到「404」不知道该改哪儿，看到「检查地址是否漏了 /v1」才知道。
 */
export function describeLLMError(err: unknown): string {
  // 用户自己点了停止，不是错误
  if (err instanceof Error && err.name === 'AbortError') return '已停止';

  if (err instanceof LLMError) {
    const s = err.status;
    if (s === 401 || s === 403) return 'API Key 无效，或这把 Key 没有这个模型的权限';
    if (s === 404) return '地址或模型名不对（404）。检查地址是否漏了 /v1，以及模型名是否正确';
    if (s === 429) return '被限流了，等一会儿再试';
    if (s !== null && s >= 500) return `服务商出错了（${s}），稍后再试`;
    if (s !== null && s >= 400) return `请求被拒绝（${s}）：${err.message}`;
    return err.message;
  }

  // fetch 在网络层失败时抛 TypeError，浏览器的 message 只有干巴巴一句
  // "Failed to fetch"，不说原因。这里把可能的原因一次列全
  if (err instanceof TypeError) {
    return '请求发不出去。常见原因：地址填错、Key 无效、断网，或该服务不允许浏览器直接调用（CORS）';
  }

  if (err instanceof Error && err.message) return err.message;
  return '请求失败，未知原因';
}

/**
 * 一次流式请求产出的东西。
 *
 * 工具调用和文本在**同一股流**里（这正是两套协议的设计），所以这里把
 * 「一帧解析出几种东西」摊平成事件，由调用方决定怎么用。
 * `streamChat` 只转发 `text`，因此旧的调用点看到的行为与以前完全一致。
 */
export type StreamEvent =
  | { type: 'text'; text: string }
  /**
   * 思考过程增量（reasoning_content）。不展示给用户，但必须累计起来：
   * 思考模式下回传历史时要用它，而且它本身也说明连接还活着。
   */
  | { type: 'reasoning'; text: string }
  /** 只知道名字、参数还没拼完。界面靠它先显示「正在查询…」 */
  | { type: 'tool_start'; name: string }
  | { type: 'tool_call'; call: ChatToolCall }
  | { type: 'notice'; text: string }
  /**
   * 服务端还活着，但这一帧没有可见内容（例如推理模型只发 reasoning_content）。
   * 调用方拿它重置空闲计时器，否则慢模型思考超过 30 秒会被我们自己掐断。
   */
  | { type: 'activity' }
  | { type: 'done'; stopReason: string | null };

function postStream(
  cfg: LLMConfig,
  system: string,
  turns: WireTurn[],
  tools: ToolDef[] | undefined,
  signal: AbortSignal,
): Promise<Response> {
  const { url, headers, body } = buildRequest(cfg, system, turns, true, tools);
  // 调用裸 fetch，不写 window.fetch —— 测试环境里 dom.window 上没有 fetch
  return fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
}

/**
 * 流式请求，带工具。逐段吐出增量文本与工具调用。
 *
 * 分帧交给 sse.ts，这里只管 HTTP 和「什么时候算结束」。
 *
 * 要点的三件事：
 * 1. 参数碎片**逐帧只累积、不解析**，流结束后才解析一次 —— 那时才知道
 *    流有没有被截断。
 * 2. 结束哨兵要跳出整条流（`break frames`），不是直接 return：
 *    `[DONE]` 之后还要把累积好的工具调用吐出去。
 * 3. 不认 tools 的服务商降级重发一次，见下面 `looksLikeToolRejection`。
 */
export async function* streamRequest(
  cfg: LLMConfig,
  system: string,
  turns: WireTurn[],
  tools: ToolDef[] | undefined,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent, void, void> {
  const wantsTools = tools !== undefined && tools.length > 0;
  let res = await postStream(cfg, system, turns, wantsTools ? tools : undefined, signal);

  if (!res.ok) {
    const detail = await readErrorBody(res);

    // 兜底：不认 tools 的模型/网关，去掉 tools 重发一次，否则助手在那些模型上
    // 直接不可用。**只在三件事同时成立时**才降级：确实发了 tools、状态码是
    // 400/422、正文里确实提到 tool/function。401/403/429/5xx 跟工具有没有发
    // 毫无关系，重发只会白花一次配额，还把真正的错误掩盖成「重试过了还是不行」
    const toolRejected =
      wantsTools &&
      (res.status === 400 || res.status === 422) &&
      /tool|function/i.test(detail);
    if (!toolRejected) throw new LLMError(detail, res.status);

    res = await postStream(cfg, system, turns, undefined, signal);
    if (!res.ok) throw new LLMError(await readErrorBody(res), res.status);

    yield { type: 'notice', text: '当前模型不支持工具调用，已改为只依据数据摘要回答' };
  }

  if (!res.body) {
    throw new LLMError('服务商没有返回流式内容，可能它不支持 stream', null);
  }

  // 200 但返回一整块 JSON（非 SSE）时，喂给 SSE 解码器会一帧都解不出来，
  // 表现成「回答是空的」，完全看不出原因。**只在明确是 JSON 时拦** ——
  // 不给 content-type 的服务商不少，拿「没有 event-stream 就报错」会误伤它们
  const ctype = (res.headers.get('content-type') ?? '').toLowerCase();
  if (ctype.includes('application/json')) {
    throw new LLMError('服务商没有返回流式内容（收到一整块 JSON），请确认这个模型支持流式输出', null);
  }

  const state = createToolCallState();
  // DSML 兜底过滤器：正常文本原样放行，模型漏出来的工具标记收成调用
  const dsml = new DsmlStreamFilter();
  let stopReason: string | null = null;
  const decode = createSSEDecoder();
  const reader = res.body.getReader();

  const yieldDsml = function* (evs: DsmlFilterEvent[]): Generator<StreamEvent> {
    for (const e of evs) {
      if (e.type === 'text') yield { type: 'text', text: e.text };
      else if (e.type === 'tool_start') yield { type: 'tool_start', name: e.name };
      else yield { type: 'tool_call', call: e.call };
    }
  };

  try {
    frames: for (;;) {
      const { done, value } = await reader.read();
      // 没见到结束哨兵就断了 = 正常收尾，不是错误。有些厂商不发 [DONE]
      if (done) break;

      for (const frame of decode(value)) {
        if (isStreamEnd(cfg.protocol, frame)) break frames;

        const streamErr = extractStreamError(cfg.protocol, frame);
        if (streamErr) throw new LLMError(streamErr, null);

        // 哪怕这一帧只有 reasoning_content，也说明连接还活着
        yield { type: 'activity' };

        const reasoning = extractReasoning(cfg.protocol, frame);
        if (reasoning !== null) yield { type: 'reasoning', text: reasoning };

        const sr = extractStopReason(cfg.protocol, frame);
        if (sr !== null) stopReason = sr;

        for (const d of extractToolCallDeltas(cfg.protocol, frame)) {
          applyToolCallDelta(state, d);
          // 身份一到就先告诉界面「正在查 XX」，别让用户对着空白等参数拼完
          if (d.name !== undefined && d.name !== '') yield { type: 'tool_start', name: d.name };
        }

        const delta = extractDelta(cfg.protocol, frame);
        if (delta !== null) yield* yieldDsml(dsml.feed(delta));
      }
    }
  } finally {
    // 停止 / 出错 / 组件卸载时把连接关掉。少了这一步，「停止」之后请求
    // 仍在服务端跑完并计费
    void reader.cancel().catch(() => {});
  }

  yield* yieldDsml(dsml.finish());
  for (const call of readToolCalls(state)) yield { type: 'tool_call', call };
  yield { type: 'done', stopReason };
}

/**
 * 流式聊天。逐段吐出增量文本。
 *
 * 现在是 `streamRequest` 的薄包装：只转发文本、不发工具，
 * 于是旧调用点和旧测试一行都不用改。
 */
export async function* streamChat(
  cfg: LLMConfig,
  system: string,
  turns: ChatTurn[],
  signal: AbortSignal,
): AsyncGenerator<string, void, void> {
  for await (const ev of streamRequest(cfg, system, turns, undefined, signal)) {
    if (ev.type === 'text') yield ev.text;
  }
}

/**
 * 这一帧是不是结束哨兵。
 *
 * OpenAI 兼容发 `data: [DONE]`；Anthropic 发 `event: message_stop`。
 * Anthropic 这边看的是 JSON 里的 type 而不是 SSE 的 event: 行 ——
 * 有网关会把 event: 行吃掉，type 字段则一直都在。
 */
export function isStreamEnd(protocol: LLMProtocol, frame: SSEFrame): boolean {
  if (protocol === 'openai') return frame.data.trim() === '[DONE]';
  return parseJSON(frame.data)?.type === 'message_stop';
}

/**
 * 流中途下发的错误。返回 null 表示这一帧不是错误。
 *
 * 服务端已经用 200 开头之后才出错时走这条路（限流、内容审核、上游超时），
 * 不认的话表现就是「回答答到一半没了」，而用户完全不知道发生了什么。
 */
export function extractStreamError(protocol: LLMProtocol, frame: SSEFrame): string | null {
  const payload = parseJSON(frame.data);
  if (!payload) return null;

  if (protocol === 'openai') {
    if (payload.error === undefined) return null;
    return errorMessage(payload.error) ?? '服务端返回了一个错误';
  }

  if (payload.type !== 'error') return null;
  return errorMessage(payload.error) ?? '服务端返回了一个错误';
}

/**
 * 从一帧里取增量文本。返回 null 表示这一帧没有文本 ——
 * 心跳、角色帧、`choices: []`、结束帧都走这里，**都不是错误**。
 * 坏帧绝不能中断整条流，否则一句中文里夹一个空帧就前功尽弃。
 */
export function extractDelta(protocol: LLMProtocol, frame: SSEFrame): string | null {
  if (frame.data === '[DONE]') return null;
  const payload = parseJSON(frame.data);
  if (!payload) return null;

  if (protocol === 'openai') {
    const choices = payload.choices;
    if (!Array.isArray(choices) || choices.length === 0) return null;
    const delta = (choices[0] as { delta?: { content?: unknown } } | undefined)?.delta;
    const content = delta?.content;
    // 带推理的模型会另发 reasoning_content 帧（甚至和 content 同帧）。
    // 那是模型的草稿，不是回答，不给用户看
    return typeof content === 'string' && content !== '' ? content : null;
  }

  if (payload.type !== 'content_block_delta') return null;
  const delta = payload.delta as { type?: unknown; text?: unknown } | undefined;
  if (delta?.type !== 'text_delta') return null;
  return typeof delta.text === 'string' && delta.text !== '' ? delta.text : null;
}

/**
 * 从一帧里取思考内容（OpenAI 兼容的 `reasoning_content`，部分网关叫 `reasoning`）。
 * Anthropic 分支没有启用思考，返回 null。和 extractDelta 一样，坏帧返回 null。
 */
export function extractReasoning(protocol: LLMProtocol, frame: SSEFrame): string | null {
  if (protocol !== 'openai' || frame.data === '[DONE]') return null;
  const payload = parseJSON(frame.data);
  if (!payload) return null;
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const delta = (
    choices[0] as
      | { delta?: { reasoning_content?: unknown; reasoning?: unknown } }
      | undefined
  )?.delta;
  for (const value of [delta?.reasoning_content, delta?.reasoning]) {
    if (typeof value === 'string' && value !== '') return value;
  }
  return null;
}

/**
 * 一帧里的工具调用碎片。
 *
 * 返回**数组**而不是单个：OpenAI 兼容允许一帧同时开多个调用
 * （`tool_calls: [{index:0,…},{index:1,…}]`），只看 `[0]` 会静悄悄丢掉后面那个。
 *
 * 碎片**不在这里解析参数** —— 参数是切成好几帧送来的，
 * 逐帧 JSON.parse 必然解出半截。累积交给 applyToolCallDelta。
 *
 * 两套协议的帧形状：
 * - OpenAI：首片带 `{index, id, function:{name, arguments:""}}`，后续片只带
 *   `{index, function:{arguments:"片段"}}`，结束帧 `finish_reason:'tool_calls'`。
 * - Anthropic：`content_block_start` 带 `content_block:{type:'tool_use',id,name}`
 *   → `content_block_delta` 带 `delta:{type:'input_json_delta',partial_json}`
 *   → `message_delta` 带 `delta.stop_reason:'tool_use'`。
 *   注意开场那个 `input:{}` **不是最终参数**，别拿它当输入。
 */
export interface RawToolCallDelta {
  /**
   * 调用序号。缺省按 0 —— 有些网关不发这个字段，
   * 当真值去用会得到 `undefined` 键，两个调用就串成一个了
   */
  index: number;
  /** 调用身份。只有首片带；续传帧会带空串，见 applyToolCallDelta */
  id?: string;
  name?: string;
  /** 参数 JSON 的一段碎片。OpenAI 是 function.arguments，Anthropic 是 partial_json */
  argsFragment?: string;
}

export function extractToolCallDeltas(
  protocol: LLMProtocol,
  frame: SSEFrame,
): RawToolCallDelta[] {
  const payload = parseJSON(frame.data);
  if (!payload) return [];

  if (protocol === 'openai') {
    const choices = payload.choices;
    if (!Array.isArray(choices) || choices.length === 0) return [];
    const raw = (choices[0] as { delta?: { tool_calls?: unknown } } | undefined)?.delta?.tool_calls;
    if (!Array.isArray(raw)) return [];

    const out: RawToolCallDelta[] = [];
    for (const item of raw) {
      const c = item as {
        index?: unknown;
        id?: unknown;
        function?: { name?: unknown; arguments?: unknown };
      };
      const d: RawToolCallDelta = { index: typeof c.index === 'number' ? c.index : 0 };
      if (typeof c.id === 'string') d.id = c.id;
      if (typeof c.function?.name === 'string') d.name = c.function.name;
      if (typeof c.function?.arguments === 'string') d.argsFragment = c.function.arguments;
      out.push(d);
    }
    return out;
  }

  const index = typeof payload.index === 'number' ? payload.index : 0;

  if (payload.type === 'content_block_start') {
    const block = payload.content_block as
      | { type?: unknown; id?: unknown; name?: unknown }
      | undefined;
    if (block?.type !== 'tool_use') return [];
    const d: RawToolCallDelta = { index };
    if (typeof block.id === 'string') d.id = block.id;
    if (typeof block.name === 'string') d.name = block.name;
    return [d];
  }

  if (payload.type === 'content_block_delta') {
    const delta = payload.delta as { type?: unknown; partial_json?: unknown } | undefined;
    if (delta?.type !== 'input_json_delta') return [];
    const d: RawToolCallDelta = { index };
    if (typeof delta.partial_json === 'string') d.argsFragment = delta.partial_json;
    return [d];
  }

  return [];
}

/**
 * 这一帧报的停止原因。返回 null 表示这一帧没说。
 *
 * 只用来判断「还要不要再跑一轮」，**不拿它决定要不要执行工具** ——
 * 真正决定的是收口后有没有拿到 tool_call，那是结果的证据。
 */
export function extractStopReason(protocol: LLMProtocol, frame: SSEFrame): string | null {
  const payload = parseJSON(frame.data);
  if (!payload) return null;

  if (protocol === 'openai') {
    const choices = payload.choices;
    if (!Array.isArray(choices) || choices.length === 0) return null;
    const reason = (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason;
    return typeof reason === 'string' && reason !== '' ? reason : null;
  }

  if (payload.type !== 'message_delta') return null;
  const reason = (payload.delta as { stop_reason?: unknown } | undefined)?.stop_reason;
  return typeof reason === 'string' && reason !== '' ? reason : null;
}

interface PendingToolCall {
  id: string;
  name: string;
  argsJson: string;
}

/**
 * 流式工具调用的累积器。
 *
 * 做成「纯状态 + 纯函数」而不是闭包，是为了让测试能一段一段地喂碎片、
 * 再单独断言收口结果，不用搭起一条真流。
 */
export interface ToolCallState {
  byIndex: Map<number, PendingToolCall>;
}

export function createToolCallState(): ToolCallState {
  return { byIndex: new Map() };
}

export function applyToolCallDelta(state: ToolCallState, d: RawToolCallDelta): void {
  let cur = state.byIndex.get(d.index);
  if (!cur) {
    cur = { id: '', name: '', argsJson: '' };
    state.byIndex.set(d.index, cur);
  }
  // **只在非空时覆盖身份。** 流式续传帧会带 `id: ""` / `name: ""`，
  // 直接赋值就把已累积的身份抹掉了 —— 执行时报的是 `unknown tool ""`，
  // 隔着几百行代码根本看不出是这儿丢的
  if (d.id !== undefined && d.id !== '') cur.id = d.id;
  if (d.name !== undefined && d.name !== '') cur.name = d.name;
  if (d.argsFragment !== undefined) cur.argsJson += d.argsFragment;
}

/**
 * 收口：按 index 升序取出调用。
 *
 * 参数在**这里**才解析，流结束时才知道够不够完整。
 * 空串是良性的 —— 无参工具的 arguments 本来就是空串，按 `{}` 处理；
 * 解析不出来（流被截断、或者参数不是个对象）给 null，由执行层拦下并回一条
 *「参数不完整」，而不是拿半个参数去查库。
 */
export function readToolCalls(state: ToolCallState): ChatToolCall[] {
  return [...state.byIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c]) => ({
      id: c.id,
      name: c.name,
      arguments: c.argsJson,
      input: parseToolArgs(c.argsJson),
    }));
}

function parseToolArgs(json: string): Record<string, unknown> | null {
  const s = json.trim();
  if (s === '') return {};
  const v = parseJSON(s);
  if (v === null || Array.isArray(v)) return null;
  return v;
}

/**
 * 打一次非流式请求，只为确认「地址 / Key / 模型名」这三样都对。
 *
 * 列为必做而非可选：真机上不可测的那部分（服务商的真实行为、真实 CORS）
 * 只能靠它把结果交回用户自查。
 */
export async function testConnection(cfg: LLMConfig): Promise<{ ok: boolean; detail: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);

  try {
    // Anthropic 的 max_tokens 是必填的，探活时按 PROBE_MAX_TOKENS 封顶；
    // OpenAI 兼容这边保持用户自己的设置（0 = 干脆不发这个字段）
    const probe: LLMConfig =
      cfg.protocol === 'anthropic'
        ? { ...cfg, maxTokens: Math.min(cfg.maxTokens || PROBE_MAX_TOKENS, PROBE_MAX_TOKENS) }
        : cfg;

    const { url, headers, body } = buildRequest(probe, '', [{ role: 'user', content: 'hi' }], false);
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const detail = await readErrorBody(res);
      // 与聊天失败共用一套说法，用户在两个地方看到的是同一种解释
      return { ok: false, detail: describeLLMError(new LLMError(detail, res.status)) };
    }
    return { ok: true, detail: '连接成功，模型可用' };
  } catch (err) {
    if (controller.signal.aborted) return { ok: false, detail: '超时了：20 秒没有响应' };
    return { ok: false, detail: describeLLMError(err) };
  } finally {
    clearTimeout(timer);
  }
}

export interface ProviderPreset {
  label: string;
  protocol: LLMProtocol;
  /** 空串表示「自定义」：选了不覆盖用户已经填的内容 */
  baseUrl: string;
  /**
   * 模型名。**只作 placeholder 与「选择预设时填入空框」用** ——
   * 各家的模型名迭代很快，写死的值过几个月就会 404，
   * 所以界面上要标一句「以服务商文档为准」，让人知道这里可以改。
   */
  modelHint?: string;
}

/**
 * 常见服务商的预设。选预设 = 帮忙填字段，不加锁：所有字段随时可改。
 *
 * 地址是各家文档里的 OpenAI 兼容端点。它们仍可能变，所以界面上要实时
 * 显示拼出来的完整地址、并提供「测试连接」—— 真伪交给那两样，而不是这里。
 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    label: 'Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    modelHint: 'claude-sonnet-5',
  },
  {
    label: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    modelHint: 'gpt-4o',
  },
  {
    label: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    modelHint: 'deepseek-chat',
  },
  {
    label: '月之暗面 Kimi',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    modelHint: 'moonshot-v1-8k',
  },
  {
    label: '智谱 GLM',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    modelHint: 'glm-4-plus',
  },
  {
    label: '阿里通义',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelHint: 'qwen-plus',
  },
  {
    label: '硅基流动',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    modelHint: 'deepseek-ai/DeepSeek-V3',
  },
  {
    label: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelHint: 'anthropic/claude-sonnet-5',
  },
  {
    label: 'Ollama（本机）',
    protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    modelHint: 'qwen2.5:14b',
  },
  {
    label: 'LM Studio（本机）',
    protocol: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    modelHint: 'local-model',
  },
  { label: '自定义', protocol: 'openai', baseUrl: '' },
];
