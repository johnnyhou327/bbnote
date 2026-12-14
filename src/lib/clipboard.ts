import { isNative } from './platform';

/**
 * 写系统剪贴板。
 *
 * 原生容器里走 Capacitor Clipboard 插件 —— WKWebView 的
 * `navigator.clipboard` 在自定义 scheme 下行为不稳定；网页环境退回
 * 标准 API，再不行用隐藏 textarea + execCommand 兜底。
 *
 * 动态 import 插件：Node 测试环境不启动原生模块，静态引入会让测试一启动
 * 就去求值 @capacitor/clipboard。
 */
export async function copyText(text: string): Promise<boolean> {
  if (text === '') return false;

  if (isNative()) {
    try {
      const { Clipboard } = await import('@capacitor/clipboard');
      await Clipboard.write({ string: text });
      return true;
    } catch {
      // 插件不可用时继续走网页兜底
    }
  }

  try {
    const clip = navigator.clipboard;
    if (clip !== undefined && typeof clip.writeText === 'function') {
      await clip.writeText(text);
      return true;
    }
  } catch {
    // 无权限 / 非安全上下文：走 execCommand
  }

  try {
    if (typeof document === 'undefined') return false;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
