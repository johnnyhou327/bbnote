import { useEffect, useRef } from 'react';
import { isNative } from '../lib/platform';

interface WakeLockSentinel {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: 'release', cb: () => void) => void;
}

/**
 * 训练记录期间保持屏幕常亮。
 *
 * 锁屏会打断记录节奏，更麻烦的是 iOS 可能借机回收后台页面。
 *
 * 两条平台通路差得很远，必须分开：
 *
 * - 原生：走 @capacitor-community/keep-awake 插件。WKWebView 里
 *   `navigator.wakeLock` 基本不存在（它 16.4 才进 Safari，在 WKWebView 里
 *   可用性更差），靠网页 API 等于训练到一半熄屏。插件是原生调用，稳。
 * - 网页：照旧 navigator.wakeLock，支持度不完整（iOS Safari 16.4+），
 *   拿不到就安静放弃 —— 那是锦上添花，不是必需功能。
 *
 * 插件一律动态 import：本文件会被 scripts/render.tsx（Node + jsdom）加载，
 * 静态引入会让那个 harness 一启动就去求值 @capacitor/keep-awake。
 */
export function useWakeLock(enabled: boolean): void {
  const sentinelRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    if (!enabled) return;

    if (isNative()) {
      let cancelled = false;
      void (async () => {
        try {
          const { KeepAwake } = await import('@capacitor-community/keep-awake');
          if (!cancelled) await KeepAwake.keepAwake();
        } catch {
          // 拿不到就安静放弃，不影响记录
        }
      })();

      return () => {
        cancelled = true;
        // 离开记录页必须还回去，否则整个 app 一直常亮、耗电
        void import('@capacitor-community/keep-awake')
          .then(({ KeepAwake }) => KeepAwake.allowSleep())
          .catch(() => {});
      };
    }

    let cancelled = false;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> };
    };
    if (!nav.wakeLock) return;

    const request = async () => {
      try {
        const s = await nav.wakeLock!.request('screen');
        if (cancelled) {
          void s.release();
          return;
        }
        sentinelRef.current = s;
        // 系统在切后台或低电量时会自行释放，回到前台要重新申请
        s.addEventListener('release', () => {
          sentinelRef.current = null;
        });
      } catch {
        // 用户拒绝或系统不允许，忽略
      }
    };

    void request();

    const onVisible = () => {
      if (document.visibilityState === 'visible' && !sentinelRef.current) void request();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinelRef.current?.release().catch(() => {});
      sentinelRef.current = null;
    };
  }, [enabled]);
}
