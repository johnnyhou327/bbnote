/**
 * SSE（Server-Sent Events）解码。
 *
 * 这么点东西单独一个文件、纯函数、不碰 fetch，是因为这里有一处按字符串写
 * 必然写错的地方：**一个 chunk 的边界可能落在一个汉字 UTF-8 编码的中间**。
 * 先 toString 再拼字符串的话，那个字会变成「�」，而且只在中文回复里偶发 ——
 * 最难查的那种 bug。所以缓冲必须在字节层，TextDecoder 要带 { stream: true }。
 */

export interface SSEFrame {
  /** `event:` 那一行。OpenAI 兼容的厂商不发这个字段，Anthropic 发 */
  event?: string;
  /** `data:` 那一行；同一帧里多行 data 用 \n 拼起来 */
  data: string;
}

/**
 * 造一个解码器。喂进一个字节块，吐出这个块里**已经完整**的帧；
 * 还不完整的部分留在内部缓冲里等下一块。
 *
 * 返回函数而不是类，是因为调用点只有一处（streamChat 里的读循环），
 * 闭包正好把 decoder 和 buffer 藏得干干净净。
 */
export function createSSEDecoder(): (chunk: Uint8Array) => SSEFrame[] {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  return (chunk) => {
    // stream: true 是关键：多字节字符被切成两半时，decoder 会把残字节留在
    // 自己内部，下一块补上再一起解出来。少了它，半个字立刻变成 U+FFFD。
    buffer += decoder.decode(chunk, { stream: true });

    const frames: SSEFrame[] = [];
    for (;;) {
      const end = findFrameEnd(buffer);
      if (!end) break;
      const raw = buffer.slice(0, end.at);
      buffer = buffer.slice(end.at + end.len);
      const frame = parseFrame(raw);
      // 只有注释行和空行的帧（心跳）解析出 null，丢掉就是了
      if (frame) frames.push(frame);
    }
    return frames;
  };
}

/**
 * 找下一个帧边界。
 *
 * 规范说帧之间用空行分隔，但没说空行必须是 \n\n —— 有些网关（和一部分
 * CDN）会把行尾统一改写成 \r\n，那时候边界是 \r\n\r\n。两种都得认，
 * 否则整条流会一直等一个永远不来的 \n\n，界面上就是「正在思考」转到底。
 */
function findFrameEnd(buf: string): { at: number; len: number } | null {
  const lf = buf.indexOf('\n\n');
  const crlf = buf.indexOf('\r\n\r\n');
  if (lf === -1 && crlf === -1) return null;
  // 取靠前的那个。\r\n\r\n 里不含 \n\n，所以两个位置不会互相干扰
  if (crlf !== -1 && (lf === -1 || crlf <= lf)) return { at: crlf, len: 4 };
  return { at: lf, len: 2 };
}

/** 解析一帧的若干行。没有任何字段就返回 null */
function parseFrame(raw: string): SSEFrame | null {
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    // 空行、以及以「:」开头的注释行（有服务商拿 `: ping` 当心跳）整行忽略
    if (line === '' || line.startsWith(':')) continue;

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    // 规范规定冒号后如果紧跟一个空格就吃掉它 —— 只吃一个，值自身的空格留着
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
  }

  if (event === undefined && dataLines.length === 0) return null;
  const data = dataLines.join('\n');
  return event === undefined ? { data } : { event, data };
}
