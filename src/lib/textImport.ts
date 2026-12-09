/**
 * 把外部文稿变成一条能发出去的聊天内容。
 *
 * 背景：模型看不了 B 站链接里的视频和声音，也没有稳定接口去抓字幕。用户能
 * 拿到的、真正有信息量的东西是**字幕文本**或自己的笔记。所以这里只做三件事：
 * 认文件类型、把字幕里的时间轴和序号去掉、拦住超长文本。
 *
 * 上限不是随便定的：一条消息会整个存进 IndexedDB，也会整个进入下一次请求的
 * 上下文。两万字大约两三万 token，足够一份 20 分钟的视频字幕；再长就会把
 * 状态卡和最近几轮对话一起挤掉，模型反而更容易忘掉「你要它干什么」。
 */

/** 一条导入文稿的字数上限。超了请用户自己删减，而不是悄悄截断 */
export const MAX_IMPORT_CHARS = 20000;

/** 文件选择框的 accept 属性。和下面 prepareImport 的白名单必须一致 */
export const IMPORT_ACCEPT = '.txt,.md,.csv,.srt,.vtt';

/** 读文件前先按字节拦一道：20 万字的中文也才 600KB 左右，2MB 足够宽松 */
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

const ALLOWED_NAME = /\.(txt|md|csv|srt|vtt)$/i;
const SUBTITLE_NAME = /\.(srt|vtt)$/i;

/** SRT/VTT 的时间轴行，例如 00:01:02,500 --> 00:01:04,000 或 00:01:02.500 --> ... align:start */
const TIMING = /^\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3}/;
/** SRT 的 cue 序号。四位以上多半是正文里的数字，不要当序号删掉 */
const CUE_NUMBER = /^\d{1,4}$/;
/** VTT 的元数据块。NOTE 后面可能跟几行注释，这里只丢标题行本身 */
const VTT_META = /^(WEBVTT|NOTE|STYLE|REGION)\b/i;

export interface PreparedImport {
  text: string;
  chars: number;
  /** 是不是去掉了时间轴的字幕文件（界面用它说清做了什么处理） */
  subtitle: boolean;
}

export type ImportResult =
  | { ok: true; value: PreparedImport }
  | { ok: false; error: string };

function normalizeNewlines(text: string): string {
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

/**
 * 去掉字幕的时间轴、序号和格式标签。
 *
 * 保留每一条字幕一行，不合并成段：合并需要判断句子边界，中文标点又经常
 * 出现在下一条的开头，合错了反而更难读。逐行反而最接近人看字幕的节奏。
 */
export function stripSubtitle(text: string): string {
  const out: string[] = [];
  for (const raw of normalizeNewlines(text).split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    if (VTT_META.test(line)) continue;
    if (TIMING.test(line)) continue;
    if (CUE_NUMBER.test(line)) continue;
    // <v 说话人>、<i>斜体</i> 这类标签对模型没有意义
    const cleaned = line.replace(/<\/?[a-z][^>]*>/gi, '').trim();
    if (cleaned !== '') out.push(cleaned);
  }
  return out.join('\n');
}

/** 纯文本的统一清洗：换行、BOM、连续空行 */
function cleanPlain(text: string): string {
  return normalizeNewlines(text).replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 校验并整理一份导入内容。文件名决定要不要去时间轴；上限按整理后的字数算，
 * 因为时间轴本来就不该占用户的额度。
 */
export function prepareImport(fileName: string, raw: string): ImportResult {
  if (!ALLOWED_NAME.test(fileName)) {
    return { ok: false, error: '只支持 txt、md、csv、srt、vtt 这几种文本文件。' };
  }

  const subtitle = SUBTITLE_NAME.test(fileName);
  const text = subtitle ? cleanPlain(stripSubtitle(raw)) : cleanPlain(raw);

  if (text === '') {
    return { ok: false, error: '这个文件里没有可读的文字。' };
  }
  if (text.length > MAX_IMPORT_CHARS) {
    return {
      ok: false,
      error: `文稿有 ${text.length} 字，超过 ${MAX_IMPORT_CHARS} 字的上限。可以先只保留最相关的一段。`,
    };
  }
  return { ok: true, value: { text, chars: text.length, subtitle } };
}

/**
 * 粘贴进来的内容走同一条校验（文件名写死成 .txt）。
 * 粘贴框里可能贴的是 SRT 原文，所以上面截时间轴的函数要能单独用。
 */
export function preparePastedText(raw: string): ImportResult {
  // 从字幕网站复制时常常连着时间轴一起贴进来。认出时间轴就按字幕处理，
  // 否则用户会看到输入框里多出一堆「00:00:01,000 --> …」
  const looksLikeSubtitle = normalizeNewlines(raw)
    .split('\n')
    .some((line) => TIMING.test(line.trim()));
  return looksLikeSubtitle
    ? prepareImport('粘贴的字幕.srt', raw)
    : prepareImport('粘贴的文稿.txt', raw);
}

/** 插进输入框的那段文字。首尾都有标记，模型能分清「资料」和「我的问题」 */
export function buildImportBlock(fileName: string, text: string): string {
  return `【导入文件：${fileName}】\n${text}\n【文件结束】`;
}

/**
 * 找出消息里的 B 站视频链接。找到了就先解释「看不了」，再给字幕导入的入口 ——
 * 直接发过去，模型只能回一句「我无法访问链接」，用户白等一轮。
 */
const VIDEO_LINK =
  /https?:\/\/(?:www\.|m\.)?(?:bilibili\.com\/video\/[A-Za-z0-9]+|b23\.tv\/[A-Za-z0-9]+)/i;

export function findVideoLink(text: string): string | null {
  const match = text.match(VIDEO_LINK);
  return match?.[0] ?? null;
}
