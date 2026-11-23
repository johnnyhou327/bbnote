import type { DateStr, Goal, GoalStatus, Millis } from '../db/types';
import { goalAchieved, goalProgress, type GoalProgress } from './calc';
import { addDays, daysBetween, fromDateStr, todayStr } from './date';

/** 目标页展示用的四态。和 `Goal.status` 不是一回事，见 `goalDisplayState` */
export type GoalDisplayState = 'active' | 'pending-archive' | 'achieved' | 'abandoned';

export interface GoalPoint {
  date: DateStr;
  value: number;
}

function meetsTarget(goal: Pick<Goal, 'direction' | 'targetValue'>, value: number): boolean {
  return goalAchieved(goal.direction, goal.targetValue, value);
}

/**
 * 目标期内**第一次**达标的那天；没有就 null。
 *
 * 起点也算一个观测点：建目标时当前值就已经到了，那这个目标从第一天起
 * 就是已达成的（起点是创建那一刻的读数）。
 *
 * 只在目标期内找（早于 startDate 的记录不算）—— 那是上一个目标的事。
 */
export function firstAchievedDate(goal: Goal, history: GoalPoint[]): DateStr | null {
  if (meetsTarget(goal, goal.startValue)) return goal.startDate;
  const sorted = [...history].sort((a, b) => a.date.localeCompare(b.date));
  for (const p of sorted) {
    if (p.date < goal.startDate) continue;
    if (!Number.isFinite(p.value)) continue;
    if (meetsTarget(goal, p.value)) return p.date;
  }
  return null;
}

/** 那个日期上的读数。那天没有记录（比如达标日就是起点日）就用起点值 */
export function valueOnDate(
  goal: Pick<Goal, 'startValue'>,
  history: GoalPoint[],
  date: DateStr,
): number {
  return history.find((p) => p.date === date)?.value ?? goal.startValue;
}

/**
 * 达成是**锁存**的：已经达成过的目标不会因为之后的数据回退而变回进行中。
 *
 * 判据按优先级 —— 落库的达标日 → 历史里第一次越线 → 当前值越线。
 * 第三条只用于「刚录完还没跑标记」的那一小段时间；真正的持久化在
 * repo 的 `markGoalAchievements`。
 */
export function goalAchievedLatched(
  goal: Goal,
  current: number | null,
  history: GoalPoint[] = [],
): boolean {
  if (goal.achievedAt) return true;
  if (firstAchievedDate(goal, history) !== null) return true;
  return current !== null && meetsTarget(goal, current);
}

/** 锁存版的达成日。都没有时返回 null（从未达成过） */
export function goalAchievedDate(
  goal: Goal,
  current: number | null,
  history: GoalPoint[] = [],
): DateStr | null {
  if (goal.achievedAt) return goal.achievedAt;
  const first = firstAchievedDate(goal, history);
  if (first) return first;
  if (current !== null && meetsTarget(goal, current)) return todayStr();
  return null;
}

/**
 * 进度 + 锁存。目标页、进步页、回顾页、AI 摘要都用这个，不要直接用
 * `goalProgress` —— 否则会出现「昨天达标今天涨回去，卡片自己变回进行中」。
 */
export function goalProgressWithLatch(
  goal: Goal,
  current: number | null,
  history: GoalPoint[] = [],
): GoalProgress | null {
  const base = goalProgress(goal, current, history);
  if (!base) return null;
  const achievedDate = goalAchievedDate(goal, current, history);
  if (achievedDate === null) return base;
  return { ...base, achieved: true, remaining: 0, achievedDate };
}

/**
 * 展示状态。四个：
 * - `active`：进行中
 * - `pending-archive`：数据已达标、还没收进成就
 * - `achieved`：已归档（已达成）
 * - `abandoned`：已结束（已放弃）
 *
 * 放弃优先于锁存：用户主动放下的目标，不该因为以前抛过一次就到成就里。
 */
export function goalDisplayState(
  goal: Goal,
  current: number | null,
  history: GoalPoint[] = [],
): GoalDisplayState {
  if (goal.status === 'abandoned') return 'abandoned';
  if (goal.status === 'achieved') return 'achieved';
  return goalAchievedLatched(goal, current, history) ? 'pending-archive' : 'active';
}

/** 目标期结束那天：达成日优先，其次归档日，最后是今天 */
export function goalEndDate(goal: Goal, today: DateStr = todayStr()): DateStr {
  if (goal.achievedAt) return goal.achievedAt;
  if (goal.closedAt) return toDateStrOfMillis(goal.closedAt);
  return today;
}

export function toDateStrOfMillis(ms: Millis): DateStr {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export interface ArchiveStats {
  /** 设过的目标总数（含进行中） */
  total: number;
  achieved: number;
  abandoned: number;
  active: number;
  /** 达成 / (达成 + 放弃)，没有已结束的目标时为 null */
  rate: number | null;
  /** 平均提前多少天达成。负数表示平均超期。没有可用数据时为 null */
  avgEarlyDays: number | null;
  /** 最长的目标坚持了多少天（从开始到达成/放弃/今天） */
  longestDays: number | null;
}

/**
 * 成就档案顶部的统计。
 *
 * 达成率的分母刻意排除进行中的目标 —— 把还没走完的目标算成「没达成」，
 * 等于每天早上都把达成率往下拉一次，只会让人不敢设新目标。
 */
export function archiveStats(goals: Goal[], today: DateStr = todayStr()): ArchiveStats {
  let achieved = 0;
  let abandoned = 0;
  let active = 0;
  const early: number[] = [];
  const durations: number[] = [];

  for (const g of goals) {
    const state = goalDisplayState(g, null, []);
    if (state === 'abandoned') abandoned += 1;
    else if (state === 'achieved') achieved += 1;
    else active += 1;

    if (state === 'abandoned' || state === 'achieved') {
      const end = goalEndDate(g, today);
      durations.push(daysBetween(g.startDate, end));
      if (state === 'achieved') early.push(daysBetween(end, g.targetDate));
    }
  }

  const closed = achieved + abandoned;
  return {
    total: goals.length,
    achieved,
    abandoned,
    active,
    rate: closed === 0 ? null : achieved / closed,
    avgEarlyDays: early.length === 0 ? null : Math.round(early.reduce((a, b) => a + b, 0) / early.length),
    longestDays: durations.length === 0 ? null : Math.max(...durations),
  };
}

/**
 * 归档动作要写的字段。
 *
 * 达成日只从「已经锁存的达标日 / 历史里第一次越线」取，**不拿今天兜底**：
 * 归档的前提就是确实达成过，凭空写一个今天的日期会让回顾页多出一个假的
 * 「达成于今天」。手动标记达成的情况由调用方自己给日期。
 */
export function archivePatch(
  goal: Goal,
  current: number | null,
  history: GoalPoint[],
  now: Millis,
): Pick<Goal, 'status' | 'achievedAt' | 'achievedValue' | 'closedAt'> {
  const achievedAt = goal.achievedAt ?? firstAchievedDate(goal, history) ?? goalAchievedDate(goal, current, history);
  const point = achievedAt ? history.find((p) => p.date === achievedAt)?.value : undefined;
  return {
    status: 'achieved',
    achievedAt,
    achievedValue: goal.achievedValue ?? point ?? current ?? goal.startValue,
    closedAt: goal.closedAt ?? now,
  };
}

/** 放弃要写的字段。已锁存的达成日保留 —— 它确实达成过，这是事实，不该被抹掉 */
export function abandonPatch(goal: Goal, now: Millis): Pick<Goal, 'status' | 'closedAt'> {
  return { status: 'abandoned', closedAt: goal.closedAt ?? now };
}

/** 目标期是不是已经过了（只看日期，不含今天） */
export function goalExpired(goal: Pick<Goal, 'targetDate'>, today: DateStr = todayStr()): boolean {
  return today > goal.targetDate;
}

/** 「先放着」安静多少天再提醒一次。不是永久忽略，也不是天天追问 */
export const EXPIRY_SNOOZE_DAYS = 30;

/**
 * 到期未达标的目标，现在该不该弹「延期 / 结束 / 先放着」。
 *
 * 达标的（待归档）不问 —— 目标已经做到了，日期过了不影响这个事实。
 */
export function goalExpiryPrompt(
  goal: Goal,
  today: DateStr = todayStr(),
): boolean {
  if (goal.status !== 'active') return false;
  // 已经达成（哪怕还没收进成就）就不再问「到期了怎么办」—— 它已经做到了
  if (goal.achievedAt) return false;
  if (!goalExpired(goal, today)) return false;
  return !goal.expirySnoozedUntil || today >= goal.expirySnoozedUntil;
}

/** 「先放着」要写的字段 */
export function expirySnoozePatch(
  today: DateStr = todayStr(),
  days = EXPIRY_SNOOZE_DAYS,
): Pick<Goal, 'expirySnoozedUntil'> {
  return { expirySnoozedUntil: toDateStrOfMillis(addDays(fromDateStr(today), days).getTime()) };
}

/** 延期：只改截止日，清掉「先放着」的标记（新的日期本来就该重新提醒） */
export function extendPatch(targetDate: DateStr): Pick<Goal, 'targetDate' | 'expirySnoozedUntil'> {
  return { targetDate, expirySnoozedUntil: null };
}

/** 给回顾页用：距截止提前几天（正）或超期几天（负） */
export function daysEarly(goal: Pick<Goal, 'targetDate'>, end: DateStr): number {
  return daysBetween(end, goal.targetDate);
}

export const GOAL_DISPLAY_LABEL: Record<GoalDisplayState, string> = {
  active: '进行中',
  'pending-archive': '已达标',
  achieved: '已达成',
  abandoned: '已放弃',
};

/** 和展示状态同源的状态徽章用语（AI 和界面共用，避免各说各的） */
export function goalStatusLabelOf(state: GoalDisplayState): string {
  return GOAL_DISPLAY_LABEL[state];
}

export type { GoalStatus };
