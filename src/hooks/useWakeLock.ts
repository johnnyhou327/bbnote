import { useEffect, useRef } from 'react';

interface WakeLockSentinel {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: 'release', cb: () => void) => void;
}

/**
 * 训练记录期间保持屏幕常亮。
 *
 * 锁屏会打断记录节奏，更麻烦的是 iOS 可能借机回收后台页面。
 * 支持度不完整（iOS Safari 16.4+），拿不到就安静地放弃 —— 这是锦上添花，不是必需功能。
 */
export function useWakeLock(enabled: boolean): void {
  const sentinelRef = useRef<WakeLockSentinel | null>(null);

  useEffect(() => {
    if (!enabled) return;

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
