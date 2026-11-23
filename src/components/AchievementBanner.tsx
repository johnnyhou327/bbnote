import { useEffect } from 'react';
import { dismissAchievement, useAchievementNotice } from '../lib/achievementBanner';
import { useNav } from '../nav';

/**
 * 达成那一刻的一条横幅，和 PR 提示同一个位置、同一个调子。
 *
 * 只显示一次：队列里的目标在第一次达标时由 `markGoalAchievements` 写入
 * `achievedAt`，之后不会再进队列。点一下去回顾页，不点就自己消失。
 */
export function AchievementBanner() {
  const goal = useAchievementNotice();
  const nav = useNav();

  useEffect(() => {
    if (!goal) return;
    // 六秒足够看清「哪个目标达成了」，再长会挡住下面的操作
    const id = window.setTimeout(dismissAchievement, 6000);
    return () => window.clearTimeout(id);
  }, [goal]);

  if (!goal) return null;

  return (
    <button
      onClick={() => {
        dismissAchievement();
        nav.push({ name: 'goal-detail', goalId: goal.id });
      }}
      style={{
        position: 'fixed',
        left: '50%',
        transform: 'translateX(-50%)',
        top: 'calc(var(--safe-top) + 66px)',
        background: 'var(--gold)',
        color: 'var(--gold-ink)',
        padding: '11px 18px',
        borderRadius: 999,
        fontSize: 15.5,
        fontWeight: 700,
        zIndex: 220,
        boxShadow: '0 8px 28px var(--scrim)',
        whiteSpace: 'nowrap',
        maxWidth: '92vw',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >
      🎯 目标达成 · {goal.title} · 看回顾 ›
    </button>
  );
}
