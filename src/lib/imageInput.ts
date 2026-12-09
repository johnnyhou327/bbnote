/**
 * 聊天图片：把用户选的一张图压成模型吃得下的 data URL。
 *
 * 为什么必须压：原图动辄几 MB，而这条消息会进 IndexedDB、进备份、
 * 还会在后续几轮里重发给模型（按 token 计费）。压到最长边 1024px、
 * JPEG 0.82，一张训练截图大约 100–400KB，够模型看清动作和数字。
 *
 * **JSDOM 里跑不了 canvas**（和 avatar.ts 同一个问题）：render.tsx 是
 * Node + jsdom，`createImageBitmap` 不存在。所以先探测能力，不行就走
 * FileReader 兜底（小图原样存），测试测的就是这条兜底路径。
 *
 * 只从相册选图，不做相机拍照 —— 相机权限和界面是另一件事。
 */
import type { AIMessageImage } from '../db/types';

/** 选图时的原始大小上限。再大的图在手机上解码都吃力 */
export const MAX_IMAGE_INPUT_BYTES = 10 * 1024 * 1024;

/** 压缩后的最长边。1024px 足够看清体脂秤数字、训练截图的表格 */
export const MAX_IMAGE_SIDE = 1024;

/** JPEG 起始质量。压完仍超上限就逐档降，最低到 0.45 */
export const IMAGE_JPEG_QUALITY = 0.82;

/** 压缩后的 data URL 目标上限（约等于 base64 解码后的字节数） */
export const MAX_IMAGE_OUTPUT_BYTES = 700 * 1024;

/** 环境不能缩放时允许原样存的大小 */
export const IMAGE_FALLBACK_MAX_BYTES = 500 * 1024;

/** 视觉模型普遍只认这几种；iOS 相册还可能给出 HEIC，压缩路径会转成 JPEG */
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export type ChatImageResult =
  | { ok: true; image: AIMessageImage }
  | { ok: false; error: string };

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}

/** data URL 解码后的字节数。只用来和上限比，不做精确统计 */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return 0;
  const b64 = dataUrl.slice(comma + 1);
  return Math.floor((b64.length * 3) / 4);
}

/** 等比缩到最长边不超过 max，不放大 */
export function fitInside(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= max || longest <= 0) return { width, height };
  const k = max / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

async function compress(file: Blob): Promise<AIMessageImage | null> {
  // 先探测能力，再碰图片解码 —— jsdom 和老 WebView 里这里直接走兜底，
  // 不留一个永远不 resolve 的 onload
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const size = fitInside(bitmap.width, bitmap.height, MAX_IMAGE_SIDE);
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      // JPEG 没有透明通道。不铺白底的话，带透明区域的 PNG 会变成黑底
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size.width, size.height);
      ctx.drawImage(bitmap, 0, 0, size.width, size.height);

      let best: string | null = null;
      for (const quality of [IMAGE_JPEG_QUALITY, 0.7, 0.58, 0.45]) {
        const url = canvas.toDataURL('image/jpeg', quality);
        if (!url.startsWith('data:image/jpeg')) return null;
        best = url;
        if (dataUrlBytes(url) <= MAX_IMAGE_OUTPUT_BYTES) break;
      }
      if (best === null) return null;
      return { dataUrl: best, width: size.width, height: size.height };
    } finally {
      bitmap.close?.();
    }
  } catch {
    return null;
  }
}

export async function fileToChatImage(file: File): Promise<ChatImageResult> {
  if (!ALLOWED_TYPES.includes(file.type)) {
    return { ok: false, error: '只支持 JPG、PNG、WebP、GIF 图片' };
  }
  if (file.size > MAX_IMAGE_INPUT_BYTES) {
    return { ok: false, error: '这张图太大了（超过 10MB），换一张' };
  }

  const compressed = await compress(file);
  if (compressed) return { ok: true, image: compressed };

  // 兜底：不能缩放时只收小图。大图原样存会撑大数据库和备份
  if (file.size <= IMAGE_FALLBACK_MAX_BYTES) {
    try {
      return { ok: true, image: { dataUrl: await readAsDataUrl(file) } };
    } catch {
      return { ok: false, error: '读不出这张图，换一张试试' };
    }
  }
  return { ok: false, error: '这张图太大（超过 500KB），当前环境无法压缩，换一张小一点的' };
}
