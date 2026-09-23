import { useEffect, useState } from 'react';

/** 定时重渲染。用于「已进行 42 分钟」这类需要自己走动的文案 */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}
