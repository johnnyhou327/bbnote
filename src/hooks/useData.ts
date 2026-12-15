import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import type {
  AIMemory,
  AIMessage,
  AIProvider,
  AIThread,
  AppSettings,
  BodyMetric,
  DateStr,
  Exercise,
  Goal,
  ID,
  Measure,
  MeasureType,
  SetEntry,
  WorkoutPlan,
  WorkoutSession,
} from '../db/types';
import {
  listDeletedAIThreads,
  getActiveProvider,
  getAIThread,
  getSettings,
  getLastSessionTemplate,
  getWorkoutPlan,
  listWorkoutPlans,
  getTrackedRecords,
  getTrainingStats,
  listAIMemories,
  listAIMessages,
  listAIProviders,
  listAIThreads,
  listDeletedWorkoutPlans,
  listMeasureTypes,
  listMeasures,
  listMeasuresByDate,
  listMeasuresByType,
  type StatsRange,
  type TrackingSnapshot,
  type TrainingStats,
} from '../db/repo';
import { startOfWeek } from '../lib/date';
import { computeDerived, type DerivedComputed } from '../lib/derivedMetrics';

/**
 * 所有读取都走 useLiveQuery：Dexie 在相关表变更时会自动重跑查询。
 * 这让「记录一组 → 容量图跟着涨」这类联动免费成立，
 * 不需要手写任何刷新逻辑，也就不会漏刷新。
 */

export function useSettings(): AppSettings | undefined {
  return useLiveQuery(() => getSettings(), []);
}

export function useActiveSession(): WorkoutSession | undefined {
  return useLiveQuery(async () => {
    const list = await db.sessions.where('status').equals('in_progress').toArray();
    return list.filter((s) => !s.deletedAt).sort((a, b) => b.startedAt - a.startedAt)[0];
  }, []);
}

export function useSession(id: ID | undefined): WorkoutSession | undefined {
  return useLiveQuery(async () => {
    if (!id) return undefined;
    const s = await db.sessions.get(id);
    return s && !s.deletedAt ? s : undefined;
  }, [id]);
}

/** 「复制上次」的模板。没有练过的历史时是 undefined */
export function useLastSessionTemplate() {
  return useLiveQuery(() => getLastSessionTemplate(), []);
}

export function useWorkoutPlans(includeDone = false): WorkoutPlan[] | undefined {
  return useLiveQuery(() => listWorkoutPlans(includeDone), [includeDone]);
}

export function useWorkoutPlan(id: ID | undefined): WorkoutPlan | undefined {
  return useLiveQuery(async () => {
    if (!id) return undefined;
    return getWorkoutPlan(id);
  }, [id]);
}

/**
 * 连软删除的计划一起取。历史详情用它判断「原计划是不是被删了」，
 * 删了还能给一个恢复入口，而不是只显示一句「找不到了」。
 */
export function useWorkoutPlanIncludingDeleted(
  id: ID | undefined,
): WorkoutPlan | undefined {
  return useLiveQuery(async () => {
    if (!id) return undefined;
    return db.workoutPlans.get(id);
  }, [id]);
}

export function useDeletedWorkoutPlans(): WorkoutPlan[] | undefined {
  return useLiveQuery(() => listDeletedWorkoutPlans(), []);
}

export function useExercises(includeArchived = false): Exercise[] | undefined {
  return useLiveQuery(async () => {
    const all = (await db.exercises.toArray()).filter((e) => !e.deletedAt);
    const list = includeArchived ? all : all.filter((e) => !e.isArchived);
    return list.sort(
      (a, b) => a.muscleGroup.localeCompare(b.muscleGroup) || a.name.localeCompare(b.name, 'zh'),
    );
  }, [includeArchived]);
}

export function useExercise(id: ID | undefined): Exercise | undefined {
  return useLiveQuery(async () => {
    if (!id) return undefined;
    const e = await db.exercises.get(id);
    return e && !e.deletedAt ? e : undefined;
  }, [id]);
}

export function useBodyMetrics(): BodyMetric[] | undefined {
  return useLiveQuery(async () => {
    const all = await db.bodyMetrics.orderBy('date').toArray();
    return all.filter((m) => !m.deletedAt);
  }, []);
}

/** 指标库。默认不含已归档的 */
export function useMeasureTypes(includeArchived = false): MeasureType[] | undefined {
  return useLiveQuery(() => listMeasureTypes(includeArchived), [includeArchived]);
}

/** 全部指标记录。表很小（一天最多十几条），整表读进来在内存里筛最省事 */
export function useMeasures(): Measure[] | undefined {
  return useLiveQuery(() => listMeasures(), []);
}

/** 某天记了哪些指标。记录弹层用它回填 */
export function useMeasuresByDate(date: DateStr): Measure[] | undefined {
  return useLiveQuery(() => listMeasuresByDate(date), [date]);
}

/** 某指标的全部历史，按日期升序 */
export function useMeasuresOfType(typeId: ID | undefined): Measure[] | undefined {
  return useLiveQuery(async () => (typeId ? listMeasuresByType(typeId) : []), [typeId]);
}

/** 每个指标最近一次记录。身体页的「其他指标」一行一个，用它显示最新值 */
export function useLatestMeasureByType(): Map<ID, Measure> | undefined {
  return useLiveQuery(async () => {
    const all = await listMeasures();
    const latest = new Map<ID, Measure>();
    // listMeasures 已按日期升序，后写的覆盖先写的，留下的就是最新那条
    for (const m of all) latest.set(m.typeId, m);
    return latest;
  }, []);
}

/**
 * 每个自动计算指标的当前值。查询跟着 measures 表走 —— 改了任何一条历史记录，
 * Dexie 都会让这里重算，界面上不会留下一个过期数字。
 */
export function useDerivedValues(): Map<ID, DerivedComputed> | undefined {
  return useLiveQuery(async () => {
    const [types, all] = await Promise.all([listMeasureTypes(true), listMeasures()]);
    const map = new Map<ID, DerivedComputed>();
    for (const t of types) {
      if (t.derived) map.set(t.id, computeDerived(t, all));
    }
    return map;
  }, []);
}

export function useGoals(): Goal[] | undefined {
  return useLiveQuery(async () => {
    const all = (await db.goals.toArray()).filter((g) => !g.deletedAt);
    const active = all.filter((g) => g.status === 'active');
    const rest = all.filter((g) => g.status !== 'active');
    const byDate = (a: Goal, b: Goal) => a.targetDate.localeCompare(b.targetDate);
    return [...active.sort(byDate), ...rest.sort(byDate)];
  }, []);
}

export function useSessions(): WorkoutSession[] | undefined {
  return useLiveQuery(async () => {
    const all = await db.sessions.orderBy('startedAt').reverse().toArray();
    return all.filter((s) => !s.deletedAt && s.status !== 'discarded');
  }, []);
}

/** 某次训练的全部组 */
export function useSessionSets(sessionId: ID | undefined): SetEntry[] | undefined {
  return useLiveQuery(async () => {
    if (!sessionId) return undefined;
    const list = await db.sets.where('sessionId').equals(sessionId).toArray();
    return list
      .filter((s) => !s.deletedAt)
      .sort((a, b) => a.completedAt - b.completedAt || a.setIndex - b.setIndex);
  }, [sessionId]);
}

/** 某动作的全部历史组，按时间升序 */
export function useExerciseHistory(exerciseId: ID | undefined): SetEntry[] | undefined {
  return useLiveQuery(async () => {
    if (!exerciseId) return undefined;
    const list = await db.sets.where('exerciseId').equals(exerciseId).toArray();
    return list.filter((s) => !s.deletedAt).sort((a, b) => a.completedAt - b.completedAt);
  }, [exerciseId]);
}

/** 本周（周一起算）的全部组 */
export function useThisWeekSets(): SetEntry[] | undefined {
  return useLiveQuery(async () => {
    const from = startOfWeek(new Date()).getTime();
    const list = await db.sets.where('completedAt').aboveOrEqual(from).toArray();
    return list.filter((s) => !s.deletedAt);
  }, []);
}

/** 最近 n 周的全部组，用于容量趋势 */
export function useRecentSets(weeks: number): SetEntry[] | undefined {
  return useLiveQuery(async () => {
    const monday = startOfWeek(new Date());
    const from = new Date(monday);
    from.setDate(from.getDate() - 7 * (weeks - 1));
    const list = await db.sets.where('completedAt').aboveOrEqual(from.getTime()).toArray();
    return list.filter((s) => !s.deletedAt);
  }, [weeks]);
}

/** 全部组。只在数据量可控的派生统计里用，避免到处写范围查询 */
export function useAllSets(): SetEntry[] | undefined {
  return useLiveQuery(async () => (await db.sets.toArray()).filter((s) => !s.deletedAt), []);
}

/**
 * 统计页的全部数字。`range` 是天数或 'all'，切换时 Dexie 会重跑查询。
 *
 * 返回 undefined 表示「还在加载」，与「这段时间没练过」是两回事 ——
 * 调用方必须先判 undefined 再判数据为空，否则打开页面的第一帧会闪一下
 * 「暂无训练记录」。
 */
export function useTrainingStats(range: StatsRange): TrainingStats | undefined {
  return useLiveQuery(() => getTrainingStats(range), [range]);
}

/** 进步页跟踪的动作及其历史 PR */
export function useTrackedRecords(): TrackingSnapshot | undefined {
  return useLiveQuery(() => getTrackedRecords(), []);
}

// ─────────────────────────────────────────────────────────
// AI 助手
// ─────────────────────────────────────────────────────────

export function useAIProviders(): AIProvider[] | undefined {
  return useLiveQuery(() => listAIProviders(), []);
}

/** 聊天要用的那份配置。undefined 有两种可能：还在加载，或者根本没配 */
export function useActiveProvider(): AIProvider | undefined {
  return useLiveQuery(() => getActiveProvider(), []);
}

export function useAIThreads(): AIThread[] | undefined {
  return useLiveQuery(() => listAIThreads(), []);
}

export function useAIThread(id: ID | undefined): AIThread | undefined {
  return useLiveQuery(async () => (id ? getAIThread(id) : undefined), [id]);
}

/** 回收站里的会话，最近删除的在前 */
export function useDeletedAIThreads(): AIThread[] | undefined {
  return useLiveQuery(() => listDeletedAIThreads(), []);
}

/** 长期记忆，新→旧 */
export function useAIMemories(): AIMemory[] | undefined {
  return useLiveQuery(() => listAIMemories(), []);
}

/** 一个会话的全部消息，已按 seq 升序 */
export function useAIMessages(threadId: ID | undefined): AIMessage[] | undefined {
  return useLiveQuery(async () => (threadId ? listAIMessages(threadId) : []), [threadId]);
}
