import { fromDateStr, todayStr } from './date';
import type { DateStr, Goal, GoalStatus } from '../db/types';

export type GoalListFilter = 'achieved' | 'active' | 'all';

/**
 * 「目标完成情况」的筛选口径。
 *
 * 一个目标是不是「已达成」有两套说法：数据实时算的（progress.achieved）和
 * 用户手动标的（goal.status）。两处必须一起看 —— 只按 status 筛的话，数据早就
 * 到了、用户还没来得及标的目标会留在「进行中」里；只按数据筛的话，用户手动
 * 标了「已达成」的目标又会被漏掉。两套都认，才和列表上那个绿色徽章一致。
 *
 * 「进行中」只收 status === 'active' 且尚未达成的：已放弃的目标既不属于
 * 进行中，也不属于已达成，只在「全部」里出现。
 */
export function goalMatchesFilter(
  status: GoalStatus,
  achieved: boolean,
  filter: GoalListFilter,
): boolean {
  if (filter === 'all') return true;
  const done = status === 'achieved' || achieved;
  if (filter === 'achieved') return done;
  return status === 'active' && !done;
}

export interface GoalWindow {
  start: DateStr;
  /** 今天和截止日里较早的那个。目标期已过时就是截止日本身 */
  end: DateStr;
  /** 今天已经过了截止日 */
  ended: boolean;
}

/**
 * 趋势图要画的那一段：从目标开始那天，到「今天」和「截止日」里较早的一天。
 *
 * 过了截止日之后继续画的记录不算目标期的表现，画进来会让人以为目标还在跑；
 * 而没到今天截止日的，画到截止日就是一条未来没有数据的空尾巴 —— 所以取较早者。
 * 开始日被误设在未来时窗口退化成一天（起止相同），不去构造一个倒过来的区间。
 */
export function goalWindow(
  goal: Pick<Goal, 'startDate' | 'targetDate'>,
  today: DateStr = todayStr(),
): GoalWindow {
  const ended = today > goal.targetDate;
  const end = ended ? goal.targetDate : today;
  return { start: goal.startDate, end: end < goal.startDate ? goal.startDate : end, ended };
}

/**
 * 窗口内要画的点。
 *
 * 第一个点固定是「开始那天 + 目标创建时的起点值」：很多指标第一次记录比目标
 * 创建晚，没有这个锚点，图会从半路开始，看不出目标期的起点在哪。
 * 同一天后来真的有记录时，用记录的值覆盖锚点 —— 真实读数优先于快照。
 */
export function goalTrendPoints(
  goal: Pick<Goal, 'startValue'>,
  history: { date: string; value: number }[],
  window: Pick<GoalWindow, 'start' | 'end'>,
): { date: DateStr; value: number }[] {
  const byDate = new Map<string, number>();
  byDate.set(window.start, goal.startValue);
  for (const h of history) {
    if (h.date < window.start || h.date > window.end) continue;
    if (!Number.isFinite(h.value)) continue;
    byDate.set(h.date, h.value);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value }));
}

/** 图表 x 轴的时间戳 */
export function goalPointX(p: { date: DateStr }): number {
  return fromDateStr(p.date).getTime();
}
