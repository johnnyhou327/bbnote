import { useMemo } from 'react';
import type { Goal, SetEntry } from '../db/types';
import { estimate1RM, weeklyBuckets } from '../lib/calc';
import { recentWeekStarts, toDateStr } from '../lib/date';
import { useAllSets, useBodyMetrics } from './useData';

export interface MetricReading {
  current: number | null;
  history: { date: string; value: number }[];
}

/**
 * 把目标换算成「当前值 + 历史序列」。
 *
 * 所有指标都收敛到这一个函数：目标页的目标卡片、进步页的「目标完成情况」、
 * 以后 AI 摘要里提到目标进度，都必须从这里取数。各算各的迟早会出现
 * 「卡片写着已达成、摘要里写着还差 5kg」—— 这个仓库已经修过一次同类问题
 * （见 calc.ts 的 goalAchieved）。
 *
 * 从 GoalsScreen 里提出来是为了给进步页复用，逻辑一行没改。
 */
export function useMetricReadings(): (goal: Goal) => MetricReading {
  const metrics = useBodyMetrics();
  const allSets = useAllSets();

  return useMemo(() => {
    const weightHistory = (metrics ?? [])
      .filter((m) => typeof m.weightKg === 'number' && (m.weightKg ?? 0) > 0)
      .map((m) => ({ date: m.date, value: m.weightKg as number }));

    const fatHistory = (metrics ?? [])
      .filter((m) => typeof m.bodyFatPct === 'number' && (m.bodyFatPct ?? 0) > 0)
      .map((m) => ({ date: m.date, value: m.bodyFatPct as number }));

    const setsByExercise = new Map<string, SetEntry[]>();
    for (const s of allSets ?? []) {
      const arr = setsByExercise.get(s.exerciseId) ?? [];
      arr.push(s);
      setsByExercise.set(s.exerciseId, arr);
    }

    return (goal: Goal): MetricReading => {
      switch (goal.metric) {
        case 'weight':
          return { current: weightHistory.at(-1)?.value ?? null, history: weightHistory };
        case 'body_fat':
          return { current: fatHistory.at(-1)?.value ?? null, history: fatHistory };
        case 'exercise_max_weight':
        case 'exercise_1rm': {
          const sets = goal.exerciseId ? (setsByExercise.get(goal.exerciseId) ?? []) : [];
          const sorted = [...sets].sort((a, b) => a.completedAt - b.completedAt);
          const history: { date: string; value: number }[] = [];
          let best = 0;
          for (const s of sorted) {
            if (s.isWarmup || s.weightKg <= 0) continue;
            const v =
              goal.metric === 'exercise_max_weight'
                ? s.weightKg
                : (estimate1RM(s.weightKg, s.reps) ?? 0);
            if (v > best) {
              best = v;
              // 只记录刷新的点，序列天然单调，一眼能看出进步节奏
              history.push({ date: toDateStr(new Date(s.completedAt)), value: v });
            }
          }
          return { current: best > 0 ? best : null, history };
        }
        case 'weekly_volume': {
          const weeks = recentWeekStarts(12);
          const buckets = weeklyBuckets(allSets ?? [], weeks);
          const history = buckets.map((b) => ({
            date: toDateStr(b.weekStart),
            value: Math.round(b.volume),
          }));
          return { current: history.at(-1)?.value ?? null, history };
        }
      }
    };
  }, [metrics, allSets]);
}
