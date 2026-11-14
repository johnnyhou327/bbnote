/**
 * 头像：把用户选的一张图缩成 256×256 的 JPEG data URL。
 *
 * 为什么要缩：原图动辄几 MB，而设置是单行记录，每次读设置都会把它整段读进内存，
 * 备份之外的开销不值得。256px 在手机上显示 44–112px 已经足够清晰。
 *
 * **JSDOM 里跑不了 canvas**：render.tsx 是 Node + jsdom，`createImageBitmap`
 * 不存在、`getContext('2d')` 拿不到 2D 上下文。所以这里先探测能力，不行就走
 * FileReader 兜底（小图原样存），测试测的就是这条兜底路径 —— 不假装能解码图片。
 */

export const AVATAR_MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const AVATAR_FALLBACK_MAX_BYTES = 400 * 1024;
export const AVATAR_SIZE = 256;
export const AVATAR_JPEG_QUALITY = 0.85;

export type AvatarResult = { ok: true; dataUrl: string } | { ok: false; error: string };

/** 居中裁成正方形时的源矩形。纯函数，方便断言 */
export function squareCrop(
  width: number,
  height: number,
): { sx: number; sy: number; side: number } {
  const side = Math.max(1, Math.min(width, height));
  return { sx: Math.max(0, (width - side) / 2), sy: Math.max(0, (height - side) / 2), side };
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}

async function compress(file: Blob): Promise<string | null> {
  // 先探测能力，再碰图片解码。jsdom 里 createImageBitmap 是 undefined，
  // 老 WebView 也可能没有 —— 直接走兜底，不要留下一个永远不 resolve 的 onload
  if (typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = AVATAR_SIZE;
      canvas.height = AVATAR_SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const { sx, sy, side } = squareCrop(bitmap.width, bitmap.height);
      ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
      const url = canvas.toDataURL('image/jpeg', AVATAR_JPEG_QUALITY);
      return url.startsWith('data:image/jpeg') ? url : null;
    } finally {
      bitmap.close?.();
    }
  } catch {
    return null;
  }
}

export async function fileToAvatarDataUrl(file: File): Promise<AvatarResult> {
  if (!file.type.startsWith('image/')) {
    return { ok: false, error: '这不是图片文件，换一张 JPG/PNG 试试' };
  }
  if (file.size > AVATAR_MAX_INPUT_BYTES) {
    return { ok: false, error: '这张图太大了（超过 8MB），换一张' };
  }

  const compressed = await compress(file);
  if (compressed) return { ok: true, dataUrl: compressed };

  // 兜底：环境不能缩放时，小图原样存（大图会撑大设置行，宁可让用户换一张）
  if (file.size <= AVATAR_FALLBACK_MAX_BYTES) {
    try {
      return { ok: true, dataUrl: await readAsDataUrl(file) };
    } catch {
      return { ok: false, error: '读不出这张图，换一张试试' };
    }
  }
  return { ok: false, error: '这张图太大，换一张小于 400KB 的' };
}
