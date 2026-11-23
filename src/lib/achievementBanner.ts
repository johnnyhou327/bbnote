import { useSyncExternalStore } from 'react';
import type { Goal } from '../db/types';

/**
 * 「目标达成」横幅的队列。
 *
 * 为什么放在模块里而不是某个页面的 state：达成可能发生在任何一次写入之后
 * （记体重、记一组、AI 补录、导入备份），而这些写入分散在好几个页面。
 * 横幅要出现在当时那个页面上方、并且只能出现一次 —— 挂一份全局队列，
 * 每个写入口只管 `announceAchievements`，渲染和消失由一处负责。
 */

let queue: Goal[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function announceAchievements(goals: Goal[]): void {
  if (goals.length === 0) return;
  queue = [...queue, ...goals];
  emit();
}

export function dismissAchievement(): void {
  if (queue.length === 0) return;
  queue = queue.slice(1);
  emit();
}

/** 当前要显示的那一个。没有就是 null */
export function useAchievementNotice(): Goal | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => queue[0] ?? null,
    () => null,
  );
}

/** 测试用：清空队列，免得上一个用例的横幅飘到下一个 */
export function resetAchievementQueue(): void {
  queue = [];
  emit();
}
