import type { BodyMetric, Goal, Millis, MuscleGroup, SetEntry } from '../db/types';
import { startOfWeek, weekKey } from './date';

// ─────────────────────────────────────────────────────────
// 估算 1RM
// ─────────────────────────────────────────────────────────

/**
 * Epley 公式。超过 12 次返回 null。
 *
 * 为什么是 Epley：它在 2–10 次区间与实测 1RM 的偏差最小，公式简单到可以心算核对。
 *
 * 为什么 reps === 1 特殊处理：Epley 在 1 次时给出 weight × 1.0333，凭空多出 3.3%。
 * 既然用户真的举起了这个重量 1 次，那就是他的 1RM，没有理由让公式去猜。
 *
 * 为什么 reps > 12 返回 null：所有 1RM 公式在这个区间都严重失真，Epley 和 Brzycki
 * 从 10 次往上开始互相发散，20 次的组两个公式能差出 10%。给一个看起来精确的错数字，
 * 比不给数字更糟 —— 用户会拿它去做决策。
 */
export function estimate1RM(weightKg: number, reps: number): number | null {
  if (!Number.isFinite(weightKg) || !Number.isFinite(reps)) return null;
  if (weightKg <= 0 || reps <= 0) return null;
  if (reps === 1) return weightKg;
  if (reps > 12) return null;
  return weightKg * (1 + reps / 30);
}

export function roundTo(n: number, decimals = 1): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

// ─────────────────────────────────────────────────────────
// 训练容量
// ─────────────────────────────────────────────────────────

/** 单组容量 = 重量 × 次数。自重动作（weightKg 为 0）结果为 0 */
export function setVolume(s: SetEntry): number {
  return (s.weightKg ?? 0) * (s.reps ?? 0);
}

/** 只统计非热身组 —— 热身组是准备工作，不是训练刺激 */
export function workingSets(sets: SetEntry[]): SetEntry[] {
  return sets.filter((s) => !s.isWarmup);
}

export function totalVolume(sets: SetEntry[]): number {
  return workingSets(sets).reduce((sum, s) => sum + setVolume(s), 0);
}

export interface WeeklyBucket {
  weekStart: Date;
  weekKey: string;
  volume: number;
  setCount: number;
  /** 容量对自重动作无意义，所以同时给出跨动作可比的组数 */
  byMuscle: Partial<Record<MuscleGroup, number>>;
}

/**
 * 按周聚合容量与组数。
 *
 * 之所以两个指标都给：容量（kg）对引体向上、俯卧撑这类自重动作恒为 0，
 * 只看容量会得出「背练得少」的错误结论。组数才是跨动作可比的。
 */
export function weeklyBuckets(
  sets: SetEntry[],
  weeks: Date[],
  /** 不需要按肌群拆分时可以省略 */
  muscleOf: (exerciseId: string) => MuscleGroup | undefined = () => undefined,
): WeeklyBucket[] {
  const buckets: WeeklyBucket[] = weeks.map((weekStart) => ({
    weekStart,
    weekKey: weekKey(weekStart),
    volume: 0,
    setCount: 0,
    byMuscle: {},
  }));
  const index = new Map(buckets.map((b) => [b.weekKey, b]));

  for (const s of workingSets(sets)) {
    const bucket = index.get(weekKey(new Date(s.completedAt)));
    if (!bucket) continue;
    bucket.volume += setVolume(s);
    bucket.setCount += 1;
    const m = muscleOf(s.exerciseId);
    if (m) bucket.byMuscle[m] = (bucket.byMuscle[m] ?? 0) + 1;
  }
  return buckets;
}

// ─────────────────────────────────────────────────────────
// 个人纪录（PR）
// ─────────────────────────────────────────────────────────

export interface PersonalRecord {
  /** 历史最大重量 */
  maxWeight: number;
  /** 最大重量对应的那组 */
  maxWeightSet?: SetEntry;
  /** 历史最佳估算 1RM */
  bestE1RM: number | null;
  bestE1RMSet?: SetEntry;
  /** 按次数细分的最佳重量，如 { 5: 100, 8: 90 } */
  bestByReps: Record<number, number>;
}

export function emptyRecord(): PersonalRecord {
  return { maxWeight: 0, bestE1RM: null, bestByReps: {} };
}

/**
 * 从历史组中提炼 PR。
 *
 * 刻意不缓存、不落库。个人数据量（几千组）下这是毫秒级运算，而缓存会引入
 * 「用户改了历史记录 → 缓存没跟上 → 显示假 PR」这类最难排查的不一致。
 * 为一个自用工具省这点算力，换一个会骗人的数字，不划算。
 *
 * excludeId 用于「新增一组后判断它是不是 PR」：把自己排除在历史之外。
 */
export function computeRecord(sets: SetEntry[], excludeId?: string): PersonalRecord {
  const rec = emptyRecord();
  for (const s of sets) {
    if (s.isWarmup) continue;
    if (excludeId && s.id === excludeId) continue;
    if (!(s.weightKg > 0)) continue;

    if (s.weightKg > rec.maxWeight) {
      rec.maxWeight = s.weightKg;
      rec.maxWeightSet = s;
    }
    const e = estimate1RM(s.weightKg, s.reps);
    if (e !== null && (rec.bestE1RM === null || e > rec.bestE1RM)) {
      rec.bestE1RM = e;
      rec.bestE1RMSet = s;
    }
    const prev = rec.bestByReps[s.reps];
    if (prev === undefined || s.weightKg > prev) {
      rec.bestByReps[s.reps] = s.weightKg;
    }
  }
  return rec;
}

export interface PRVerdict {
  isWeightPR: boolean;
  isE1RMPR: boolean;
  /** 突破前的旧纪录，用于文案「超过之前的 100kg」 */
  prevMaxWeight: number;
  prevBestE1RM: number | null;
}

/**
 * 判断某一组是否破了纪录。这是记录界面即时反馈的依据。
 * 必须有历史数据才有「破纪录」可言 —— 第一次练某个动作不算破纪录，
 * 否则新人每个动作的第一组都会弹 PR，反馈就失去意义了。
 */
export function detectPR(candidate: SetEntry, history: SetEntry[]): PRVerdict {
  const hasHistory = history.some((s) => !s.isWarmup && s.weightKg > 0);
  const prior = computeRecord(history, candidate.id);

  const verdict: PRVerdict = {
    isWeightPR: false,
    isE1RMPR: false,
    prevMaxWeight: prior.maxWeight,
    prevBestE1RM: prior.bestE1RM,
  };

  if (!hasHistory || candidate.isWarmup || !(candidate.weightKg > 0)) return verdict;

  verdict.isWeightPR = candidate.weightKg > prior.maxWeight;
  const e = estimate1RM(candidate.weightKg, candidate.reps);
  verdict.isE1RMPR = e !== null && prior.bestE1RM !== null && e > prior.bestE1RM;
  return verdict;
}

/** 某动作历史最大重量，用于记录界面的 PB 徽标 */
export function exerciseMaxWeight(sets: SetEntry[]): number {
  return computeRecord(sets).maxWeight;
}

// ─────────────────────────────────────────────────────────
// 身体数据
// ─────────────────────────────────────────────────────────

export function bmi(weightKg: number, heightCm: number): number | null {
  if (!(weightKg > 0) || !(heightCm > 0)) return null;
  const m = heightCm / 100;
  return weightKg / (m * m);
}

export function bmiCategory(value: number): { label: string; tone: 'low' | 'normal' | 'high' | 'veryhigh' } {
  if (value < 18.5) return { label: '偏轻', tone: 'low' };
  if (value < 24) return { label: '正常', tone: 'normal' };
  if (value < 28) return { label: '偏重', tone: 'high' };
  return { label: '肥胖', tone: 'veryhigh' };
}

/**
 * 体重的 7 日移动平均。
 *
 * 单日体重会被水分、钠摄入、糖原、排便状态影响，波动 1–2kg 是常态。
 * 看单日数字做增肌减脂决策等于看噪声 —— 趋势线才是信号。
 * 窗口取 7 天是为了覆盖一整周的训练/休息周期。
 */
export function movingAverage(values: number[], window = 7): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    const from = Math.max(0, i - window + 1);
    const slice = values.slice(from, i + 1);
    const valid = slice.filter((v) => Number.isFinite(v));
    out.push(valid.length === 0 ? null : valid.reduce((a, b) => a + b, 0) / valid.length);
  }
  return out;
}

export interface WeightTrend {
  latest?: BodyMetric;
  /** 相对 7 天前的变化 */
  delta7?: number;
  /** 相对 28 天前的变化 —— 这个才是判断增肌减脂是否有效的依据 */
  delta28?: number;
  /** 周均变化速率 */
  perWeek?: number;
}

export function weightTrend(metrics: BodyMetric[]): WeightTrend {
  const withWeight = metrics.filter((m) => typeof m.weightKg === 'number' && m.weightKg > 0);
  if (withWeight.length === 0) return {};
  const latest = withWeight[withWeight.length - 1];
  if (!latest?.weightKg) return {};

  const findNearestBefore = (daysAgo: number): BodyMetric | undefined => {
    const cutoff = latest.date;
    const target = new Date(cutoff);
    target.setDate(target.getDate() - daysAgo);
    // 取目标日期之前最近的一条，避免「上周没称重就没数据」
    let best: BodyMetric | undefined;
    for (const m of withWeight) {
      if (!m.weightKg) continue;
      if (m.date <= cutoff && new Date(m.date) <= target) best = m;
    }
    return best;
  };

  const trend: WeightTrend = { latest };
  const d7 = findNearestBefore(7);
  const d28 = findNearestBefore(28);
  if (d7?.weightKg) trend.delta7 = latest.weightKg - d7.weightKg;
  if (d28?.weightKg) {
    trend.delta28 = latest.weightKg - d28.weightKg;
    const days = (new Date(latest.date).getTime() - new Date(d28.date).getTime()) / 86_400_000;
    if (days > 0) trend.perWeek = (trend.delta28 / days) * 7;
  }
  return trend;
}

// ─────────────────────────────────────────────────────────
// 目标进度
// ─────────────────────────────────────────────────────────

export interface GoalProgress {
  current: number;
  /** 0–1，超出目标时会大于 1（不截断，界面自行决定怎么表现） */
  ratio: number;
  /** 距离目标还差多少，已达成则为 0 */
  remaining: number;
  achieved: boolean;
  /** 按当前速率预计达成日期，无法估算时为 null */
  projectedDate: Date | null;
}

/**
 * 当前值是否已经越过目标。
 *
 * 单独抽出来是因为它有两个消费方：目标卡片算进度、AI 摘要算「还差多少」。
 * 两边各写一遍比较方向的话，迟早会有一边忘了判已达成 —— 那正是「卡片写着
 * ✓ 已达成、发给模型的摘要里写着还差 5kg」的来源
 */
export function goalAchieved(
  direction: 'increase' | 'decrease',
  target: number,
  current: number,
): boolean {
  return direction === 'increase' ? current >= target : current <= target;
}

export function goalProgress(goal: Goal, current: number | null, history?: { date: string; value: number }[]): GoalProgress | null {
  if (current === null || !Number.isFinite(current)) return null;

  const span = goal.targetValue - goal.startValue;
  const ratio = span === 0 ? (current >= goal.targetValue ? 1 : 0) : (current - goal.startValue) / span;
  const achieved = goalAchieved(goal.direction, goal.targetValue, current);
  const remaining = achieved
    ? 0
    : Math.abs(goal.direction === 'increase' ? goal.targetValue - current : current - goal.targetValue);

  // 按历史增速外推。少于 2 个数据点或没有净变化时不预测 —— 猜出来的日期比没有更糟
  let projectedDate: Date | null = null;
  if (!achieved && history && history.length >= 2) {
    const first = history[0];
    const last = history[history.length - 1];
    if (first && last) {
      const days = (new Date(last.date).getTime() - new Date(first.date).getTime()) / 86_400_000;
      const delta = last.value - first.value;
      const movingToward = goal.direction === 'increase' ? delta > 0 : delta < 0;
      if (days > 0 && movingToward) {
        const perDay = Math.abs(delta) / days;
        const daysNeeded = remaining / perDay;
        // 超过 3 年就不必显示了，那是噪声不是预测
        if (daysNeeded < 1095) {
          projectedDate = new Date(Date.now() + daysNeeded * 86_400_000);
        }
      }
    }
  }

  return { current, ratio, remaining, achieved, projectedDate };
}

/** 今天的训练是否已完成 —— 首页打卡用 */
export function isSameLocalDay(a: Millis, b: Millis): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

export function weekStartOf(ms: Millis): Date {
  return startOfWeek(new Date(ms));
}
