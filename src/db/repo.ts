import { db } from './db';
import { buildSeedExercises, buildSeedMeasureTypes, isSeedId, seedId } from './seed';
import { AI_CONTEXT_LIMITS, type AIContextSnapshot } from '../lib/aiContext';
import {
  bmi,
  bodyweightEstimateWarning,
  bodyweightLookup,
  bySetOrder,
  computeRecord,
  goalAchieved,
  lastActivityAt,
  muscleIntensity,
  muscleLoadWindow,
  muscleWeightsOf,
  sessionEndAt,
  sessionTimeTotals,
  sessionsPerWeek,
  setVolume,
  summarizeRecords,
  weeklyBuckets,
  weightTrend,
  workingSets,
  type ExerciseRecordSummary,
  type MuscleIntensity,
  type MuscleLoadWindow,
  type TimeTotals,
  type WeeklyBucket,
} from '../lib/calc';
import {
  addDays,
  ageOn,
  daysBetween,
  fromDateStr,
  recentDayRange,
  recentWeekStarts,
  startOfWeek,
  toDateStr,
  todayStr,
} from '../lib/date';
import {
  abandonPatch,
  archivePatch,
  expirySnoozePatch,
  extendPatch,
  goalAchievedDate,
  goalAchievedLatched,
  toDateStrOfMillis,
  valueOnDate,
} from '../lib/goalLifecycle';
import { buildMetricReader } from '../lib/metricReadings';
import { normalizeBaseUrl } from '../lib/llm';
import { APP_VERSION } from '../lib/version';
import {
  LLM_PROTOCOL_LABEL,
  MAX_MEMORY_CHARS,
  SCHEMA_VERSION,
  SINGLE_COMPONENT_KEY,
  type AIMemory,
  type AIMemoryCategory,
  type AIMessage,
  type AIMessageImage,
  type AIToolCallRecord,
  type AIWriteProposal,
  type AIMessageFinish,
  type AIMessageRole,
  type AIProvider,
  type AIThread,
  type AppSettings,
  type BackupFile,
  type BodyMetric,
  type DateStr,
  type DerivedAgg,
  type Exercise,
  type Goal,
  type GoalStatus,
  type ID,
  type LLMProtocol,
  type Measure,
  type MeasureCategory,
  type MeasureComponent,
  type MeasureType,
  type Millis,
  type MuscleGroup,
  type PlanItem,
  type PlanRole,
  type PlanSetTarget,
  type PlanSource,
  type SetEntry,
  type WorkoutExercise,
  type WorkoutPlan,
  type WorkoutSession,
} from './types';
import { CALIPER_METHOD, caliperBodyFat, resolveCaliper } from '../lib/bodyFat';
import { computeDerived } from '../lib/derivedMetrics';
import {
  deriveTargetScalars,
  normalizeTargetRow,
  planTargetsOfItem,
} from '../lib/planTargets';

/**
 * 全部数据读写的唯一入口。
 *
 * 组件不直接碰 Dexie —— 将来加多端同步时，脏标记、变更日志、冲突裁决
 * 都只需要在这一个文件里做，不必去改任何界面代码。
 */

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // crypto.randomUUID() 只在安全上下文（HTTPS / localhost）可用。
  // 用局域网 http 在手机上调试时会拿不到，这里退化处理。
  // 对本应用的数据量来说，时间戳 + 随机后缀的碰撞概率可以忽略。
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const now = (): Millis => Date.now();

// ─────────────────────────────────────────────────────────
// 初始化
// ─────────────────────────────────────────────────────────

const SETTINGS_ID = 'singleton' as const;

export async function bootstrap(): Promise<void> {
  await db.transaction('rw', db.exercises, db.measureTypes, db.meta, db.settings, async () => {
    // 播种动作库。只补缺的，不覆盖已有的：用户改了内置动作的名字或把它归档了，
    // 下次启动不该被种子定义改回去。
    const seeded = buildSeedExercises(now());
    const existing = await db.exercises.bulkGet(seeded.map((e) => e.id));
    const missing = seeded.filter((_, i) => !existing[i]);
    if (missing.length > 0) {
      await db.exercises.bulkAdd(missing);
    }

    // 播种指标库。规矩同上：用户把「最大握力」移出了每日记录、给「血压」改了名，
    // 都不该被下一次启动的种子定义抹掉。
    const seededMeasures = buildSeedMeasureTypes(now());
    const existingMeasures = await db.measureTypes.bulkGet(seededMeasures.map((m) => m.id));
    const missingMeasures = seededMeasures.filter((_, i) => !existingMeasures[i]);
    if (missingMeasures.length > 0) {
      await db.measureTypes.bulkAdd(missingMeasures);
    }

    const settings = await db.settings.get(SETTINGS_ID);
    if (!settings) {
      const t = now();
      await db.settings.add({
        id: SETTINGS_ID,
        unit: 'kg',
        defaultRestSec: 90,
        heightCm: null,
        lastBackupAt: null,
        createdAt: t,
        updatedAt: t,
      });
    }

    await db.meta.put({ key: 'schemaVersion', value: SCHEMA_VERSION });
  });
}

export async function getSettings(): Promise<AppSettings> {
  const s = await db.settings.get(SETTINGS_ID);
  if (s) return s;
  const t = now();
  const fresh: AppSettings = {
    id: SETTINGS_ID,
    unit: 'kg',
    defaultRestSec: 90,
    heightCm: null,
    lastBackupAt: null,
    createdAt: t,
    updatedAt: t,
  };
  await db.settings.put(fresh);
  return fresh;
}

export async function updateSettings(patch: Partial<Omit<AppSettings, 'id'>>): Promise<void> {
  const current = await getSettings();
  await db.settings.put({ ...current, ...patch, id: SETTINGS_ID, updatedAt: now() });
}

// ─────────────────────────────────────────────────────────
// 动作库
// ─────────────────────────────────────────────────────────

export async function listExercises(includeArchived = false): Promise<Exercise[]> {
  const all = await db.exercises.toArray();
  const alive = all.filter((e) => !e.deletedAt);
  return (includeArchived ? alive : alive.filter((e) => !e.isArchived)).sort(
    (a, b) => a.muscleGroup.localeCompare(b.muscleGroup) || a.name.localeCompare(b.name, 'zh'),
  );
}

export async function getExercise(id: ID): Promise<Exercise | undefined> {
  const e = await db.exercises.get(id);
  return e && !e.deletedAt ? e : undefined;
}

export async function createExercise(
  input: Pick<Exercise, 'name' | 'muscleGroup' | 'equipment' | 'metricType'> &
    Partial<Pick<Exercise, 'nameEn' | 'secondaryMuscles' | 'notes'>>,
): Promise<Exercise> {
  const t = now();
  const exercise: Exercise = {
    id: newId(),
    name: input.name.trim(),
    nameEn: input.nameEn?.trim() || undefined,
    muscleGroup: input.muscleGroup,
    secondaryMuscles: input.secondaryMuscles ?? [],
    equipment: input.equipment,
    metricType: input.metricType,
    isArchived: false,
    isSeed: false,
    notes: input.notes,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.exercises.add(exercise);
  return exercise;
}

export async function updateExercise(id: ID, patch: Partial<Exercise>): Promise<void> {
  const existing = await db.exercises.get(id);
  if (!existing) return;
  // 禁止通过 patch 改写主键和时间戳
  const { id: _ignoredId, createdAt: _ignoredCreatedAt, ...safe } = patch;
  await db.exercises.put({ ...existing, ...safe, id, updatedAt: now() });
}

export async function setExerciseArchived(id: ID, archived: boolean): Promise<void> {
  await updateExercise(id, { isArchived: archived });
}

/**
 * 删除动作。内置动作只能归档不能删 —— 删掉它们不会省事，
 * 只会让「为什么我少了个动作」变成以后要查的 bug。
 */
export async function deleteExercise(id: ID): Promise<{ ok: boolean; reason?: string }> {
  if (isSeedId(id)) {
    return { ok: false, reason: '内置动作不能删除，可以改为归档' };
  }
  const used = await db.sets.where('exerciseId').equals(id).count();
  if (used > 0) {
    return { ok: false, reason: `该动作有 ${used} 组历史记录，不能删除，请改为归档` };
  }
  await updateExercise(id, { deletedAt: now() });
  return { ok: true };
}

// ─────────────────────────────────────────────────────────
// 训练
// ─────────────────────────────────────────────────────────

/** 取进行中的训练。同一时间最多只应有一个 */
export async function getActiveSession(): Promise<WorkoutSession | undefined> {
  const list = await db.sessions.where('status').equals('in_progress').toArray();
  return list.filter((s) => !s.deletedAt).sort((a, b) => b.startedAt - a.startedAt)[0];
}

function makeInProgressSession(title: string | undefined, t: Millis): WorkoutSession {
  return {
    id: newId(),
    startedAt: t,
    endedAt: null,
    status: 'in_progress',
    title,
    notes: undefined,
    bodyweightKg: null,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
}

export async function startSession(title?: string): Promise<WorkoutSession> {
  // 先收尾可能残留的进行中训练，避免出现两个 in_progress
  const existing = await getActiveSession();
  if (existing) return existing;

  const session = makeInProgressSession(title, now());
  await db.sessions.add(session);
  return session;
}

export interface StartSessionResult {
  session: WorkoutSession;
  /** true = 这次新建了训练；false = 复用了已有的一次进行中训练 */
  created: boolean;
}

/**
 * 建一次训练并挂上选好的动作 —— 准备页点「开始训练」走的就是这里。
 *
 * 整个写入是一个事务：训练头和它的全部动作要么一起存在，要么都不存在。
 * 否则中途失败会留下一次「进行中」但没有任何动作的训练，
 * 首页挂着「继续训练」，点进去却是空的。
 *
 * 动作全都解析不出来（或压根没传）时返回 null，不建空 session。
 */
export async function startSessionWithExercises(
  exerciseIds: ID[],
  title?: string,
): Promise<StartSessionResult | null> {
  return startSessionWithEntries(
    exerciseIds.map((exerciseId) => ({ exerciseId })),
    title,
  );
}

/** 准备页/计划带下来的一个动作条目。目标为空 = 只加动作，不设要求 */
export interface SessionPlanEntry {
  exerciseId: ID;
  /** 这个动作来自计划（用于历史里的「计划内」标签；没有目标也要标） */
  fromPlan?: boolean;
  /** 逐组目标快照。有它时下面的标量由它派生，不必调用方再算一遍 */
  targetPlan?: PlanSetTarget[];
  targetSets?: number | null;
  targetReps?: number | null;
  targetWeightKg?: number | null;
  targetRir?: number | null;
  planNote?: string;
}

/** 只把真正有值的目标准字段摘出来 —— 空字段不入库，老数据的形状保持干净 */
function targetFields(entry: SessionPlanEntry): Partial<WorkoutExercise> {
  const plan = entry.targetPlan && entry.targetPlan.length > 0 ? entry.targetPlan : null;
  // 逐组目标在的时候，标量必须由行派生：调用方（准备页）未必同时带标量，
  // 而旧界面/旧读法还指望 targetSets 等字段拿得到摘要
  const derived = plan ? deriveTargetScalars(plan) : null;
  return {
    ...(entry.fromPlan ? { fromPlan: true } : {}),
    ...(plan ? { targetPlan: plan } : {}),
    ...(derived
      ? {
          targetSets: derived.targetSets,
          ...(derived.targetReps != null ? { targetReps: derived.targetReps } : {}),
          ...(derived.targetWeightKg != null ? { targetWeightKg: derived.targetWeightKg } : {}),
          ...(derived.targetRir != null ? { targetRir: derived.targetRir } : {}),
        }
      : {
          ...(entry.targetSets != null ? { targetSets: entry.targetSets } : {}),
          ...(entry.targetReps != null ? { targetReps: entry.targetReps } : {}),
          ...(entry.targetWeightKg != null ? { targetWeightKg: entry.targetWeightKg } : {}),
          ...(entry.targetRir != null ? { targetRir: entry.targetRir } : {}),
        }),
    ...(entry.planNote ? { planNote: entry.planNote } : {}),
  };
}

/**
 * 建一次训练并挂上选好的动作（可带计划目标）。
 *
 * 整个写入是一个事务：训练头和它的全部动作要么一起存在，要么都不存在。
 * 动作全都解析不出来（或压根没传）时返回 null，不建空 session。
 *
 * `planId` 有值时，计划本身也在同一个事务里标记为 done —— 不能出现
 * 「训练建好了、计划还挂在待执行里」这种半截状态。
 */
export async function startSessionWithEntries(
  entries: SessionPlanEntry[],
  title?: string,
  planId?: ID,
): Promise<StartSessionResult | null> {
  // 去重但保持用户挑选的顺序 —— 顺序就是今天打算练的顺序
  const unique: SessionPlanEntry[] = [];
  const seen = new Set<ID>();
  for (const entry of entries) {
    if (seen.has(entry.exerciseId)) continue;
    seen.add(entry.exerciseId);
    unique.push(entry);
  }

  return db.transaction(
    'rw',
    db.sessions,
    db.workoutExercises,
    db.exercises,
    db.workoutPlans,
    async () => {
      // 解析动作放在事务里：用户可能挑完动作之后又去动作库把它删了。
      // 解析不出来的直接丢掉，而不是建完再报错
      const resolved: { exercise: Exercise; entry: SessionPlanEntry }[] = [];
      for (const entry of unique) {
        const e = await getExercise(entry.exerciseId);
        if (e) resolved.push({ exercise: e, entry });
      }
      if (resolved.length === 0) return null;

      // 复用进行中的训练，与 startSession() 保持同一套语义。
      // 这一读必须在事务内 —— 放在事务外，两个入口前后脚进来会各建一个 session
      const active = await getActiveSession();
      const created = !active;
      const t = now();
      const session = active ?? makeInProgressSession(title, t);

      // 开始训练时才把计划标记成已用。模板是可复用的，状态保持 template
      const plan = planId !== undefined ? await getWorkoutPlan(planId) : undefined;
      if (created && plan) session.planId = plan.id;
      if (created) await db.sessions.add(session);
      if (plan && plan.status === 'planned') {
        await db.workoutPlans.update(plan.id, {
          status: 'done',
          usedSessionId: session.id,
          updatedAt: t,
        });
      }

      // 基数必须在插入之前一次性算出来。边插边读的话，read 会把刚写进去的算进来，
      // 序号会变成 0、2、5…… 这种跳着的值
      const siblings = await db.workoutExercises.where('sessionId').equals(session.id).toArray();
      const base = nextOrder(siblings);

      await db.workoutExercises.bulkAdd(
        resolved.map(({ exercise, entry }, i) => ({
          id: newId(),
          sessionId: session.id,
          exerciseId: exercise.id,
          order: base + i,
          // 存名字快照，动作改名后历史记录仍显示当时的名字
          exerciseNameSnapshot: exercise.name,
          ...targetFields(entry),
          createdAt: t,
          updatedAt: t,
          deletedAt: null,
        })),
      );

      return { session, created };
    },
  );
}

/**
 * 下一个可用的排序号 = 现有最大 order + 1。
 *
 * 不能用「存活动作个数」：中间移除过一个动作之后，个数会比最大 order 小，
 * 新动作就会拿到一个已经被人占着的号，两个动作的先后变成不确定的
 */
function nextOrder(siblings: WorkoutExercise[]): number {
  let max = -1;
  for (const we of siblings) {
    if (we.deletedAt) continue;
    if (we.order > max) max = we.order;
  }
  return max + 1;
}

export interface LogWorkoutSetInput {
  weightKg: number;
  reps: number;
  rir?: number | null;
  durationSec?: number | null;
  isWarmup?: boolean;
}

export interface LogWorkoutExerciseInput {
  exerciseId: ID;
  sets: LogWorkoutSetInput[];
}

export interface LogWorkoutResult {
  sessionId: ID;
  exerciseCount: number;
  setCount: number;
}

/**
 * 补录一次已经练完的训练（AI 助手的写工具走这里）。
 *
 * 与 `startSession` / `startSessionWithExercises` 的**关键差别**：那两个会复用
 * 正在进行的训练，而补录绝不能 —— 用户手机里可能正开着今天这一次，补录 10-13
 * 的组要是挂到它上面，就把两天的训练混成了一次。所以这里不读 `getActiveSession`，
 * 只 `add` 一条全新的 `completed` 行。
 *
 * 时间戳取那天的**本地中午**：`toDateStr(new Date(endedAt ?? startedAt))` 决定一场
 * 训练算哪一天，钉在中午能避开时区/夏令时把它串到前后一天。
 * `endedAt` 与 `startedAt` 相等（跨度为 0），`sessionTimeTotals` 会跳过跨度为 0
 * 的会话（calc.ts），所以补录不会污染「平均时长」。
 *
 * 整个写入是一个事务：训练头、它的动作、全部组要么一起存在，要么都不存在。
 */
export async function logWorkout(input: {
  date: DateStr;
  title?: string;
  notes?: string;
  exercises: LogWorkoutExerciseInput[];
}): Promise<LogWorkoutResult> {
  const d = fromDateStr(input.date);
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0).getTime();

  return db.transaction('rw', db.sessions, db.workoutExercises, db.sets, db.exercises, async () => {
    // 在事务内重新解析：拿到 id 之后、写下去之前，动作可能已经被删了。
    // 解析不到就抛，让整个事务回滚 —— 写半截训练比不写更糟
    const resolved: { exercise: Exercise; sets: LogWorkoutSetInput[] }[] = [];
    for (const item of input.exercises) {
      const e = await getExercise(item.exerciseId);
      if (!e) throw new Error(`动作不存在：${item.exerciseId}`);
      resolved.push({ exercise: e, sets: item.sets });
    }

    const session: WorkoutSession = {
      id: newId(),
      startedAt: at,
      endedAt: at,
      status: 'completed',
      title: input.title,
      notes: input.notes,
      bodyweightKg: null,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
    };
    await db.sessions.add(session);

    const rows: WorkoutExercise[] = [];
    const sets: SetEntry[] = [];
    for (const [i, item] of resolved.entries()) {
      const we: WorkoutExercise = {
        id: newId(),
        sessionId: session.id,
        exerciseId: item.exercise.id,
        order: i,
        // 与开始训练时同一条规矩：存名字快照，动作改名后这次记录仍显示当时的名字。
        // 补录没有「当时」，用动作库此刻的名字
        exerciseNameSnapshot: item.exercise.name,
        createdAt: at,
        updatedAt: at,
        deletedAt: null,
      };
      rows.push(we);

      for (const [j, s] of item.sets.entries()) {
        sets.push({
          id: newId(),
          workoutExerciseId: we.id,
          sessionId: session.id,
          exerciseId: item.exercise.id,
          setIndex: j + 1,
          weightKg: s.weightKg,
          reps: s.reps,
          durationSec: s.durationSec ?? null,
          rir: s.rir ?? null,
          restSec: null,
          isWarmup: s.isWarmup ?? false,
          isFailure: false,
          // AI 补录不知道计划行；显式 null 让对照逻辑不要把它当成老数据
          planRow: null,
          completedAt: at,
          createdAt: at,
          updatedAt: at,
          deletedAt: null,
        });
      }
    }

    // 逐组 add 会 N 次事务。这里已经在一个事务里，批量插
    await db.workoutExercises.bulkAdd(rows);
    await db.sets.bulkAdd(sets);

    return { sessionId: session.id, exerciseCount: rows.length, setCount: sets.length };
  });
}

export interface AppendToSessionResult {
  sessionId: ID;
  /** 这次训练里本来没有、新加的动作块个数 */
  addedExercises: number;
  /** 并进已有动作块的个数（同一动作第二次补录） */
  mergedExercises: number;
  addedSets: number;
}

/**
 * 往**已经存在**的训练里追加动作/组（AI 助手的 `append_to_session` 走这里）。
 *
 * 为什么不能用现成的两个函数：
 *
 * - `logWorkout` 只会新建一次训练。用户说「补录到 9 月 26 日那次训练里」时，
 *   新起一次训练就凭空多出一次，当日次数、周统计、动作历史全都跟着变。
 * - `addSet` 把 `completedAt` 钉成 `now()`，而且 `setIndex` 用
 *   `siblings.length + 1`（**是计数不是 max+1**，软删掉中间一组之后会和活着的
 *   index 撞）。往 9-26 的训练里追加却写 `now()`，这一组会被 `weeklyBuckets`、
 *   `muscleLoadWindow`、`getSetsInRange`、`getWorkoutLogInRange` 算到**当前这一周**去。
 *
 * **只增不改**：不碰会话行的任何字段（`status`/`title`/`endedAt`/`updatedAt` 一律不写），
 * 也不改删任何已有的动作块和组。与 `addWorkoutExercise` / `addSet` 同一条规矩 ——
 * 会话的变化由新行的 `updatedAt` 表达，备份合并是逐行判新旧的。
 *
 * 整个写入是一个事务：解析不到会话或动作就抛，让全部新行一起回滚。写半截训练比不写更糟。
 */
export async function appendToSession(input: {
  sessionId: ID;
  exercises: LogWorkoutExerciseInput[];
}): Promise<AppendToSessionResult> {
  return db.transaction('rw', db.sessions, db.workoutExercises, db.sets, db.exercises, async () => {
    // 事务内重取：拿到 id 之后、写下去之前，这次训练可能已经被删了
    const session = await getSession(input.sessionId);
    if (!session) throw new Error(`训练不存在：${input.sessionId}`);

    // 「哪一天」一律按 startedAt 算，与历史页的日历分组、按周统计、以及在界面和
    // AI 之间共用的编号（sessionLabel）完全同一个口径。用 endedAt 的话，
    // 跨午夜的训练（23:50 开始、00:20 结束）会被算到第二天去。
    const d = fromDateStr(toDateStr(new Date(session.startedAt)));
    const y = d.getFullYear();
    const mo = d.getMonth();
    const da = d.getDate();
    const dayStart = new Date(y, mo, da, 0, 0, 0, 0).getTime();
    const noon = new Date(y, mo, da, 12, 0, 0, 0).getTime();
    const dayEnd = new Date(y, mo, da, 23, 59, 59, 999).getTime();

    const existingSets = await listSetsBySession(session.id);
    const existing = await listWorkoutExercises(session.id);

    // 新组的时间戳。三个候选，各有一个坑：
    //
    // - `now()`：会把这一组算进当前这一周（见上面函数注释）
    // - 裸的中午（`logWorkout` 的做法）：`SessionDetailScreen` 的组按 `bySetOrder`
    //   （completedAt → setIndex）排、显示的是**位置**，而模型看到的 `get_workouts`
    //   是按 `setIndex` 排的。往一次下午 15:00 练的训练里钉中午，界面上这一组排到
    //   **第一组**、模型那边它排**最后**，卡上却写着「追加到后面」—— 三处说法互相打架
    // - 所以取 `max(中午, 该会话最后一组 + 1)`：一定晚于已有全部组，「追加」在
    //   每个口径里都是追加；也不早于中午，免得踩到夏令时/时区。
    //   只有训练真练到 23:59:59 时，末尾的 clamp 才会起作用
    let lastSetAt = dayStart;
    for (const s of existingSets) {
      if (s.completedAt > lastSetAt) lastSetAt = s.completedAt;
    }
    const at = Math.min(Math.max(noon, lastSetAt + 1), dayEnd);

    // 已存在的动作块按动作 id 归并，同一个动作在这个会话里出现两次时留 order 最大的
    // 那个（`addWorkoutExercise` 不查重，两次加同一动作是可达的：往后看到的那个
    // 才是用户最后写的）
    const targetByExercise = new Map<ID, WorkoutExercise>();
    for (const we of existing) {
      const cur = targetByExercise.get(we.exerciseId);
      if (!cur || we.order > cur.order) targetByExercise.set(we.exerciseId, we);
    }

    // workoutExerciseId → 下一个可用的 setIndex。**max+1 不是 count+1**：
    // 软删过中间一组之后，个数会比最大 index 小，新组就会拿到一个已经被人占着的号
    const nextIndex = new Map<ID, number>();
    for (const s of existingSets) {
      const cur = nextIndex.get(s.workoutExerciseId) ?? 1;
      if (s.setIndex >= cur) nextIndex.set(s.workoutExerciseId, s.setIndex + 1);
    }

    // createdAt/updatedAt 用**此刻**，而 completedAt 用 at —— 与 `addSet` 一致
    // （`logWorkout` 三者都是 at，因为它补的是一整次从没存在过的训练）。
    // 这一行确实是「今天」往历史里加的一行：备份合并按 updatedAt 判新旧时，
    // 拿一个过去的时间戳会让它被旧备份覆盖掉
    const t = now();
    const rows: WorkoutExercise[] = [];
    const siblings = [...existing];
    const sets: SetEntry[] = [];
    let addedExercises = 0;
    let mergedExercises = 0;

    for (const item of input.exercises) {
      // 事务内重新解析动作：缺失就抛，整个事务回滚
      const e = await getExercise(item.exerciseId);
      if (!e) throw new Error(`动作不存在：${item.exerciseId}`);

      const target = targetByExercise.get(e.id);
      let weId: ID;
      if (target) {
        weId = target.id;
        mergedExercises++;
      } else {
        const row: WorkoutExercise = {
          id: newId(),
          sessionId: session.id,
          exerciseId: e.id,
          order: nextOrder(siblings),
          // 与 `addWorkoutExercise` 同一条规矩：存名字快照，动作改名后这次记录
          // 仍显示当时的名字。补录没有「当时」，用动作库此刻的名字
          exerciseNameSnapshot: e.name,
          createdAt: t,
          updatedAt: t,
          deletedAt: null,
        };
        rows.push(row);
        siblings.push(row);
        // 记进 map 后，同一个动作在这一次输入里出现两遍会并到同一个块上
        targetByExercise.set(e.id, row);
        weId = row.id;
        addedExercises++;
      }

      let idx = nextIndex.get(weId) ?? 1;
      for (const s of item.sets) {
        sets.push({
          id: newId(),
          workoutExerciseId: weId,
          sessionId: session.id,
          exerciseId: e.id,
          setIndex: idx,
          weightKg: s.weightKg,
          reps: s.reps,
          durationSec: s.durationSec ?? null,
          rir: s.rir ?? null,
          restSec: null,
          isWarmup: s.isWarmup ?? false,
          isFailure: false,
          // 追加的组一律算计划外：AI 不知道用户练到计划第几行了
          planRow: null,
          completedAt: at,
          createdAt: t,
          updatedAt: t,
          deletedAt: null,
        });
        idx++;
      }
      nextIndex.set(weId, idx);
    }

    // 逐条 add 会 N 次往返。已经在一个事务里，批量插。
    // 空数组的判断是防「每个动作的 sets 都是空的」这种输入：Dexie 的 bulkAdd([])
    // 没有意义，直接跳过
    if (rows.length) await db.workoutExercises.bulkAdd(rows);
    if (sets.length) await db.sets.bulkAdd(sets);

    return { sessionId: session.id, addedExercises, mergedExercises, addedSets: sets.length };
  });
}

/**
 * 「复制上次」用的模板：最近一次**真正练过**的训练（至少有一个动作）。
 *
 * 只看最近的若干次 —— 完成但一个动作都没有的训练是空壳，
 * 拿它当模板等于什么都没复制，所以遇到就继续往回找。
 */
export async function getLastSessionTemplate(): Promise<
  { session: WorkoutSession; exerciseIds: ID[] } | undefined
> {
  const completed = (await db.sessions.where('status').equals('completed').toArray())
    .filter((s) => !s.deletedAt)
    .sort((a, b) => b.startedAt - a.startedAt)
    // 往回找 20 次足够了。不设上限的话，极端数据下这里会把整张表扫一遍，
    // 而它是每次打开准备页都要跑的
    .slice(0, 20);

  for (const session of completed) {
    const list = await listWorkoutExercises(session.id);
    if (list.length > 0) {
      return { session, exerciseIds: list.map((we) => we.exerciseId) };
    }
  }
  return undefined;
}

// ─────────────────────────────────────────────────────────
// 训练计划 / 模板
// ─────────────────────────────────────────────────────────

export interface WorkoutPlanInput {
  title: string;
  role: PlanRole;
  /** 新建时只能是这两种；done 由开始训练时自动标记 */
  status: 'template' | 'planned';
  scheduledFor?: DateStr | null;
  items: PlanItem[];
  notes?: string;
  source?: PlanSource;
}

/**
 * 把计划条目的可选字段收干净：去空白、空串当没有、目标只留合法值。
 *
 * 有 `targets` 时以行为准，标量由行派生；没有时走旧版单值路径。
 * 注意两处与 1.16 不同的地方：**重量 0**（自重动作）和 **RIR 0**（力竭）
 * 都是合法目标，旧代码的 `> 0` 会把它们静默丢掉。
 */
function normalizePlanItem(item: PlanItem): PlanItem {
  const positive = (v: number | null | undefined): number | null | undefined => {
    if (v == null) return v;
    return Number.isFinite(v) && v > 0 ? v : null;
  };
  const nonNegative = (v: number | null | undefined): number | null | undefined => {
    if (v == null) return v;
    return Number.isFinite(v) && v >= 0 ? v : null;
  };
  const normalized: PlanItem = {
    exerciseId: item.exerciseId,
    exerciseName: item.exerciseName.trim(),
  };

  if (item.targets && item.targets.length > 0) {
    // 空行是有效信息（只要求做完 N 组），不丢；数值/备注各自清洗
    const rows = item.targets.map(normalizeTargetRow);
    normalized.targets = rows;
    const derived = deriveTargetScalars(rows);
    normalized.targetSets = derived.targetSets;
    if (derived.targetReps != null) normalized.targetReps = derived.targetReps;
    if (derived.targetWeightKg != null) normalized.targetWeightKg = derived.targetWeightKg;
    if (derived.targetRir != null) normalized.targetRir = derived.targetRir;
  } else {
    const sets = positive(item.targetSets);
    const reps = positive(item.targetReps);
    const weight = nonNegative(item.targetWeightKg);
    const rir = nonNegative(item.targetRir);
    if (sets != null) normalized.targetSets = sets;
    if (reps != null) normalized.targetReps = reps;
    if (weight != null) normalized.targetWeightKg = weight;
    if (rir != null) normalized.targetRir = rir;
  }

  if (item.note?.trim()) normalized.note = item.note.trim();
  return normalized;
}

export async function getWorkoutPlan(id: ID): Promise<WorkoutPlan | undefined> {
  const plan = await db.workoutPlans.get(id);
  return plan && !plan.deletedAt ? plan : undefined;
}

/**
 * 计划库列表。
 *
 * 默认不返回 done —— 用过的单次计划留在库里只会越积越多，
 * 历史回看走那次训练（WorkoutSession.planId），不需要这份计划本身。
 * 排序：待执行按日期近的在前（没定日期的排后面），模板按最近修改排。
 */
export async function listWorkoutPlans(includeDone = false): Promise<WorkoutPlan[]> {
  const alive = (await db.workoutPlans.toArray()).filter(
    (p) => !p.deletedAt && (includeDone || p.status !== 'done'),
  );
  const rank = (p: WorkoutPlan): number => {
    if (p.status === 'planned') return p.scheduledFor ? 0 : 1;
    return p.status === 'template' ? 2 : 3;
  };
  return alive.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 0 && a.scheduledFor && b.scheduledFor && a.scheduledFor !== b.scheduledFor) {
      return a.scheduledFor < b.scheduledFor ? -1 : 1;
    }
    return b.updatedAt - a.updatedAt || a.title.localeCompare(b.title, 'zh');
  });
}

/** 今天及以前还没执行的单次计划，首页用来提示「今天该练这个」 */
export async function listDuePlans(today = todayStr()): Promise<WorkoutPlan[]> {
  return (await listWorkoutPlans()).filter(
    (p) => p.status === 'planned' && p.scheduledFor != null && p.scheduledFor <= today,
  );
}

export async function createWorkoutPlan(input: WorkoutPlanInput): Promise<WorkoutPlan> {
  const t = now();
  const plan: WorkoutPlan = {
    id: newId(),
    title: input.title.trim() || '未命名计划',
    role: input.role,
    status: input.status,
    // 只有待执行的单次计划记日期；模板没有「哪天」这回事
    scheduledFor: input.status === 'planned' ? (input.scheduledFor ?? null) : null,
    items: input.items.map(normalizePlanItem),
    notes: input.notes?.trim() || undefined,
    source: input.source ?? 'manual',
    usedSessionId: null,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.workoutPlans.add(plan);
  return plan;
}

export interface WorkoutPlanPatch {
  title?: string;
  role?: PlanRole;
  status?: 'template' | 'planned' | 'done';
  scheduledFor?: DateStr | null;
  items?: PlanItem[];
  /** null/空串 = 清掉备注 */
  notes?: string | null;
  usedSessionId?: ID | null;
}

export async function updateWorkoutPlan(id: ID, patch: WorkoutPlanPatch): Promise<void> {
  const existing = await getWorkoutPlan(id);
  if (!existing) return;
  const next: WorkoutPlan = {
    ...existing,
    ...(patch.title !== undefined ? { title: patch.title.trim() || existing.title } : {}),
    ...(patch.role !== undefined ? { role: patch.role } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.scheduledFor !== undefined ? { scheduledFor: patch.scheduledFor } : {}),
    ...(patch.items !== undefined ? { items: patch.items.map(normalizePlanItem) } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes?.trim() || undefined } : {}),
    ...(patch.usedSessionId !== undefined ? { usedSessionId: patch.usedSessionId } : {}),
    id,
    updatedAt: now(),
  };
  // 模板没有日期；从 planned 改回 template 时顺手清掉，避免留下误导性字段
  if (next.status === 'template') next.scheduledFor = null;
  await db.workoutPlans.put(next);
}

/** 软删除计划。已经用它开始过的训练不受影响（目标已快照在 workoutExercises 上） */
export async function deleteWorkoutPlan(id: ID): Promise<void> {
  const t = now();
  await db.workoutPlans.update(id, { deletedAt: t, updatedAt: t });
}

/** 从「最近删除」里恢复一份计划。返回恢复后的计划，找不到就是 undefined */
export async function restoreWorkoutPlan(id: ID): Promise<WorkoutPlan | undefined> {
  const plan = await db.workoutPlans.get(id);
  if (!plan) return undefined;
  const t = now();
  const restored: WorkoutPlan = { ...plan, deletedAt: null, updatedAt: t };
  await db.workoutPlans.put(restored);
  return restored;
}

/** 最近删除的计划，删除时间近的在前 */
export async function listDeletedWorkoutPlans(limit = 20): Promise<WorkoutPlan[]> {
  const deleted = (await db.workoutPlans.toArray())
    .filter((p) => p.deletedAt != null)
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
  return deleted.slice(0, Math.max(0, limit));
}

/**
 * 彻底删除一份计划，无法恢复。
 *
 * 只处理「最近删除」里的计划：还在用的计划必须先软删除，免得一次误触
 * 就绕过确认直接丢数据。已经用它开始过的训练不受影响，目标早就在开练时
 * 快照到 workoutExercises 上了。
 */
export async function purgeWorkoutPlan(id: ID): Promise<boolean> {
  const plan = await db.workoutPlans.get(id);
  if (!plan || plan.deletedAt == null) return false;
  await db.workoutPlans.delete(id);
  return true;
}

/**
 * 按计划开始训练。
 *
 * 计划条目的目标在 startSessionWithEntries 里被抄到这次训练的动作上；
 * 单次计划同时被标记为 done（模板保持可复用）。
 */
export async function startSessionFromPlan(
  planId: ID,
  title?: string,
): Promise<StartSessionResult | null> {
  const plan = await getWorkoutPlan(planId);
  if (!plan) return null;
  return startSessionWithEntries(
    plan.items.map((item) => {
      // 旧计划没有 targets 时也显式铺成行快照。之后计划怎么改，这次训练都
      // 看自己这份快照 —— 这就是「历史回看看到的是当时的计划」。
      const targetPlan = planTargetsOfItem(item);
      return {
        exerciseId: item.exerciseId,
        fromPlan: true,
        ...(targetPlan ? { targetPlan } : {}),
        targetSets: item.targetSets,
        targetReps: item.targetReps,
        targetWeightKg: item.targetWeightKg,
        targetRir: item.targetRir,
        planNote: item.note,
      };
    }),
    title ?? plan.title,
    plan.id,
  );
}

export async function updateSession(id: ID, patch: Partial<WorkoutSession>): Promise<void> {
  const existing = await db.sessions.get(id);
  if (!existing) return;
  const { id: _id, createdAt: _createdAt, ...safe } = patch;
  await db.sessions.put({ ...existing, ...safe, id, updatedAt: now() });
}

/**
 * 结束训练。结束时刻不一定是「现在」：练完忘了点完成、第二天才补点的时候，
 * 按最后一组的完成时刻结束，隔夜的空档不算进训练时长（见 calc.sessionEndAt）。
 */
export async function finishSession(id: ID): Promise<void> {
  const session = await getSession(id);
  if (!session) return;
  const endedAt = sessionEndAt(session.startedAt, lastActivityAt(await listSetsBySession(id)));
  await updateSession(id, { status: 'completed', endedAt });
}

export async function discardSession(id: ID): Promise<void> {
  await updateSession(id, { status: 'discarded', endedAt: now() });
}

/** 彻底删除一次训练及其全部动作和组 */
export async function deleteSession(id: ID): Promise<void> {
  await db.transaction('rw', db.sessions, db.workoutExercises, db.sets, async () => {
    const t = now();
    await db.sets.where('sessionId').equals(id).modify({ deletedAt: t, updatedAt: t });
    await db.workoutExercises.where('sessionId').equals(id).modify({ deletedAt: t, updatedAt: t });
    await db.sessions.update(id, { deletedAt: t, updatedAt: t });
  });
}

export async function listSessions(limit?: number): Promise<WorkoutSession[]> {
  const all = (await db.sessions.orderBy('startedAt').reverse().toArray()).filter(
    (s) => !s.deletedAt && s.status !== 'discarded',
  );
  return typeof limit === 'number' ? all.slice(0, limit) : all;
}

export async function getSession(id: ID): Promise<WorkoutSession | undefined> {
  const s = await db.sessions.get(id);
  return s && !s.deletedAt ? s : undefined;
}

// ── 训练中的动作 ────────────────────────────────────────

export async function listWorkoutExercises(sessionId: ID): Promise<WorkoutExercise[]> {
  const list = await db.workoutExercises.where('sessionId').equals(sessionId).toArray();
  return list.filter((we) => !we.deletedAt).sort((a, b) => a.order - b.order);
}

export async function addWorkoutExercise(sessionId: ID, exerciseId: ID): Promise<WorkoutExercise> {
  const exercise = await getExercise(exerciseId);
  if (!exercise) throw new Error(`动作不存在: ${exerciseId}`);

  const siblings = await listWorkoutExercises(sessionId);
  const t = now();
  const we: WorkoutExercise = {
    id: newId(),
    sessionId,
    exerciseId,
    order: nextOrder(siblings),
    // 存名字快照，动作改名后历史记录仍显示当时的名字
    exerciseNameSnapshot: exercise.name,
    // 训练中手动加的动作：历史里标「计划外」
    fromPlan: false,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.workoutExercises.add(we);
  return we;
}

export async function removeWorkoutExercise(id: ID): Promise<void> {
  await db.transaction('rw', db.workoutExercises, db.sets, async () => {
    const t = now();
    await db.sets.where('workoutExerciseId').equals(id).modify({ deletedAt: t, updatedAt: t });
    await db.workoutExercises.update(id, { deletedAt: t, updatedAt: t });
  });
}

// ── 组 ──────────────────────────────────────────────────

export async function listSetsByWorkoutExercise(workoutExerciseId: ID): Promise<SetEntry[]> {
  const list = await db.sets.where('workoutExerciseId').equals(workoutExerciseId).toArray();
  return list.filter((s) => !s.deletedAt).sort((a, b) => a.setIndex - b.setIndex);
}

export async function listSetsBySession(sessionId: ID): Promise<SetEntry[]> {
  const list = await db.sets.where('sessionId').equals(sessionId).toArray();
  return list.filter((s) => !s.deletedAt).sort(bySetOrder);
}

export interface NewSetInput {
  workoutExerciseId: ID;
  sessionId: ID;
  exerciseId: ID;
  weightKg: number;
  reps: number;
  rir?: number | null;
  durationSec?: number | null;
  isWarmup?: boolean;
  /** 对应计划里的第几行；计划外/普通记录写 null（不写 undefined） */
  planRow?: number | null;
  qualityMet?: boolean | null;
  note?: string;
}

/** 追加一组。这必须在用户点下按钮的瞬间就落库 —— 手机随时可能被系统杀掉 */
export async function addSet(input: NewSetInput): Promise<SetEntry> {
  const siblings = await listSetsByWorkoutExercise(input.workoutExerciseId);
  const t = now();
  const entry: SetEntry = {
    id: newId(),
    workoutExerciseId: input.workoutExerciseId,
    sessionId: input.sessionId,
    exerciseId: input.exerciseId,
    setIndex: siblings.length + 1,
    weightKg: input.weightKg,
    reps: input.reps,
    durationSec: input.durationSec ?? null,
    rir: input.rir ?? null,
    restSec: null,
    isWarmup: input.isWarmup ?? false,
    isFailure: false,
    // 显式写 null：读的时候要区分「新记录、明确不在计划里」（null）和
    // 「1.17 之前的老数据、根本不知道有 planRow 这回事」（undefined）
    planRow: input.planRow ?? null,
    ...(input.qualityMet !== undefined ? { qualityMet: input.qualityMet } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    completedAt: t,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.sets.add(entry);
  return entry;
}

export async function updateSet(id: ID, patch: Partial<SetEntry>): Promise<void> {
  const existing = await db.sets.get(id);
  if (!existing) return;
  const { id: _id, createdAt: _createdAt, ...safe } = patch;
  await db.sets.put({ ...existing, ...safe, id, updatedAt: now() });
}

export async function deleteSet(id: ID): Promise<void> {
  const t = now();
  await db.sets.update(id, { deletedAt: t, updatedAt: t });
}

// ─────────────────────────────────────────────────────────
// 身体数据
// ─────────────────────────────────────────────────────────

export async function listBodyMetrics(): Promise<BodyMetric[]> {
  const all = await db.bodyMetrics.orderBy('date').toArray();
  return all.filter((m) => !m.deletedAt);
}

export async function getBodyMetricByDate(date: DateStr): Promise<BodyMetric | undefined> {
  const m = await db.bodyMetrics.where('date').equals(date).first();
  return m && !m.deletedAt ? m : undefined;
}

export async function getLatestBodyMetric(): Promise<BodyMetric | undefined> {
  const list = await listBodyMetrics();
  return list[list.length - 1];
}

/** 同一天重复录入视为修正，不新建一条 —— 一天只应有一个体重值 */
export async function upsertBodyMetric(
  date: DateStr,
  patch: Pick<BodyMetric, 'weightKg' | 'bodyFatPct'> & { note?: string },
): Promise<BodyMetric> {
  // 查找必须**包含**软删除的行：&date 唯一索引不认 deletedAt，
  // 一条被删掉的记录仍然占着那一天。若这里过滤掉它，下面的 add() 会撞上
  // 唯一约束抛 ConstraintError —— 而调用方是 void upsert(...)，
  // 报错被吞掉、弹层照常关闭，用户以为存上了。命中已删除的行就复活它。
  const existing = await db.bodyMetrics.where('date').equals(date).first();
  const t = now();
  if (existing) {
    const merged: BodyMetric = { ...existing, ...patch, deletedAt: null, updatedAt: t };
    await db.bodyMetrics.put(merged);
    return merged;
  }
  const fresh: BodyMetric = {
    id: newId(),
    date,
    weightKg: patch.weightKg ?? null,
    bodyFatPct: patch.bodyFatPct ?? null,
    heightCm: null,
    note: patch.note,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.bodyMetrics.add(fresh);
  return fresh;
}

export async function deleteBodyMetric(id: ID): Promise<void> {
  await db.bodyMetrics.update(id, { deletedAt: now(), updatedAt: now() });
}

// ─────────────────────────────────────────────────────────
// 身体指标：定义（指标库）
// ─────────────────────────────────────────────────────────

export async function listMeasureTypes(includeArchived = false): Promise<MeasureType[]> {
  const all = (await db.measureTypes.toArray()).filter((t) => !t.deletedAt);
  const list = includeArchived ? all : all.filter((t) => !t.isArchived);
  return list.sort((a, b) => a.sortOrder - b.sortOrder);
}

export async function getMeasureType(id: ID): Promise<MeasureType | undefined> {
  const t = await db.measureTypes.get(id);
  return t && !t.deletedAt ? t : undefined;
}

/**
 * 按用户拖出来的顺序重写 sortOrder。
 *
 * 传进来的通常是身体页「其他指标」里实际看得到的那几项。不在其中的指标
 * （没加入每日记录的、归档的）不能丢，也不能和它们撞同一个序号 —— 撞了之后
 * 排序就退化成「谁的数组位置靠前谁在前」，指标库里会莫名其妙换序。
 * 所以排完可见项，其余按原来的相对顺序接在后面。
 *
 * 只认库里真的存在、且没删除的 id：重复的去掉，认不出的忽略 ——
 * 拖拽结束时界面用的是本地快照，中途别处删掉一项也不该让整次排序失败。
 */
export async function setMeasureTypeOrder(orderedIds: ID[]): Promise<void> {
  const all = await listMeasureTypes(true);
  const known = new Set(all.map((t) => t.id));
  const seen = new Set<ID>();
  const first: ID[] = [];
  for (const id of orderedIds) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    first.push(id);
  }
  for (const t of all) if (!seen.has(t.id)) first.push(t.id);

  const t = now();
  await db.transaction('rw', db.measureTypes, async () => {
    for (let i = 0; i < first.length; i += 1) {
      await db.measureTypes.update(first[i]!, { sortOrder: i, updatedAt: t });
    }
  });
}

export interface MeasureTypeInput {
  label: string;
  unit: string;
  category: MeasureCategory;
  decimals: number;
  /**
   * 各分项的名字。空数组或省略 = 单值指标。
   * 只收名字、不收 key —— key 由这里分配，界面碰不到它
   */
  componentLabels?: string[];
  /** 新建时直接加入每日记录。默认 false —— 库里的指标不一定都要天天记 */
  isTracked?: boolean;
}

export async function createMeasureType(input: MeasureTypeInput): Promise<MeasureType> {
  const all = await listMeasureTypes(true);
  const labels = (input.componentLabels ?? []).filter((l) => l.trim() !== '');
  const t = now();
  const fresh: MeasureType = {
    id: newId(),
    label: input.label.trim(),
    unit: input.unit.trim(),
    components: labels.length > 0 ? labels.map((label, i) => ({ key: componentKey(i), label: label.trim() })) : singleComponent(),
    decimals: clampDecimals(input.decimals),
    category: input.category,
    isTracked: input.isTracked ?? false,
    isArchived: false,
    sortOrder: all.length,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.measureTypes.add(fresh);
  return fresh;
}

export interface DerivedMeasureInput {
  label: string;
  /** 省略 = 沿用源指标的单位 */
  unit?: string;
  /** 省略 = 沿用源指标的分类 */
  category?: MeasureCategory;
  /** 省略 = 沿用源指标的小数位 */
  decimals?: number;
  sourceTypeId: ID;
  agg: DerivedAgg;
  /** 源指标的分项 key，按派生指标的分项顺序。省略 = 源指标的全部分项 */
  componentKeys?: string[];
  /** 派生指标的分项名。省略 = 沿用源分项名 */
  componentLabels?: string[];
}

export type DerivedCreateResult =
  | { ok: true; type: MeasureType }
  | { ok: false; error: string };

/**
 * 建一个自动计算的指标。
 *
 * 校验全部放在这里而不是只放在界面/AI 工具里：这个函数是唯一的落库入口，
 * 界面、AI 的确认卡、导入备份的脚本将来都可能走到它。
 */
export async function createDerivedMeasureType(
  input: DerivedMeasureInput,
): Promise<DerivedCreateResult> {
  const label = input.label.trim();
  if (label === '') return { ok: false, error: '指标名不能为空' };

  const all = await listMeasureTypes(true);
  const dup = all.find((t) => t.label.trim().toLowerCase() === label.toLowerCase());
  if (dup) return { ok: false, error: `已经有一个叫「${dup.label}」的指标` };

  const source = all.find((t) => t.id === input.sourceTypeId);
  if (!source) return { ok: false, error: '来源指标不存在' };
  if (source.derived) {
    return { ok: false, error: '来源指标本身是自动计算的，暂不支持再基于它计算' };
  }
  if (source.isArchived) {
    return { ok: false, error: `来源指标「${source.label}」已归档，取消归档后再试` };
  }

  const keys = input.componentKeys ?? source.components.map((c) => c.key);
  if (keys.length === 0) return { ok: false, error: '至少要取一个分项' };
  if (new Set(keys).size !== keys.length) return { ok: false, error: '取用的分项重复了' };
  for (const key of keys) {
    if (!source.components.some((c) => c.key === key)) {
      return { ok: false, error: `来源指标「${source.label}」里没有这个分项` };
    }
  }
  if (input.componentLabels && input.componentLabels.length !== keys.length) {
    return { ok: false, error: '分项名的个数必须和取用的分项数一致' };
  }

  // 只取一个分项时按单值指标存（key=value、label 为空），
  // 这样所有读写路径仍然统一按 key 取值，不必到处判断「有没有分项」
  const single = keys.length === 1;
  const components: MeasureComponent[] = single
    ? singleComponent()
    : keys.map((key, i) => {
        const src = source.components.find((c) => c.key === key);
        const name = input.componentLabels?.[i]?.trim() || src?.label || `第 ${i + 1} 项`;
        return { key: componentKey(i), label: name };
      });

  const t = now();
  const fresh: MeasureType = {
    id: newId(),
    label,
    unit: (input.unit ?? source.unit).trim(),
    components,
    decimals: clampDecimals(input.decimals ?? source.decimals),
    category: input.category ?? source.category,
    // 自动计算的指标没有「当天要填的格子」，永远不进每日记录
    isTracked: false,
    isArchived: false,
    sortOrder: all.length,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
    derived: { sourceTypeId: source.id, agg: input.agg, componentKeys: keys },
  };
  await db.measureTypes.add(fresh);
  return { ok: true, type: fresh };
}

/** 换算法（最大值 ↔ 平均值……）。定义不存在时什么也不做 */
export async function setDerivedAgg(id: ID, agg: DerivedAgg): Promise<void> {
  const type = await getMeasureType(id);
  if (!type?.derived) return;
  await db.measureTypes.update(id, {
    derived: { ...type.derived, agg },
    updatedAt: now(),
  });
}

/**
 * 位置式 key：c1、c2……
 * 不从用户输入的文字派生 —— 用户把「左手」打成「左乎」，key 就成了「左乎」，
 * 而 key 不可改，那批已记录的数值就永远挂在一个错别字底下。
 */
function componentKey(index: number): string {
  return `c${index + 1}`;
}

function singleComponent(): MeasureComponent[] {
  return [{ key: SINGLE_COMPONENT_KEY, label: '' }];
}

function clampDecimals(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(0, Math.min(2, Math.round(n)));
}

/**
 * 只能改这些字段。components 刻意不在其中：分项的 key 变了，已记录的数值
 * 就成了孤儿；数量变了，多出来的项永远没有值。改名字走 renameComponentLabel。
 */
export async function updateMeasureType(
  id: ID,
  patch: Partial<Pick<MeasureType, 'label' | 'unit' | 'decimals' | 'category' | 'isTracked' | 'isArchived'>>,
): Promise<void> {
  const { label, unit, decimals, ...rest } = patch;
  await db.measureTypes.update(id, {
    ...rest,
    ...(label !== undefined ? { label: label.trim() } : {}),
    ...(unit !== undefined ? { unit: unit.trim() } : {}),
    ...(decimals !== undefined ? { decimals: clampDecimals(decimals) } : {}),
    updatedAt: now(),
  });
}

export async function renameComponentLabel(typeId: ID, key: string, label: string): Promise<void> {
  const type = await getMeasureType(typeId);
  if (!type) return;
  const components = type.components.map((c) => (c.key === key ? { ...c, label: label.trim() } : c));
  await db.measureTypes.update(typeId, { components, updatedAt: now() });
}

export async function setMeasureTypeTracked(id: ID, isTracked: boolean): Promise<void> {
  const type = await getMeasureType(id);
  // 自动计算的指标没有「当天要填的格子」。界面本来就不给这个按钮，
  // 这里再挡一道，免得以后某个新入口把它塞进每日记录
  if (!type || (type.derived && isTracked)) return;
  await db.measureTypes.update(id, { isTracked, updatedAt: now() });
}

/** 内置指标只能归档。已经有记录的也只能归档 —— 删了那些数值就成了孤儿 */
export async function deleteMeasureType(id: ID): Promise<{ ok: boolean; reason?: string }> {
  if (isSeedId(id)) {
    return { ok: false, reason: '内置指标不能删除。如果不想用了，可以归档。' };
  }
  // 有自动计算的指标靠它取数时不能删 —— 删了那些指标就永远算不出东西，
  // 而且界面上只会显示「来源指标已不存在」，用户很难自己把因果连起来
  const dependents = (await listMeasureTypes(true)).filter(
    (t) => t.id !== id && t.derived?.sourceTypeId === id,
  );
  if (dependents.length > 0) {
    return {
      ok: false,
      reason: `「${dependents.map((t) => t.label).join('」「')}」要靠这个指标计算，删掉它就没有来源了。建议改为归档。`,
    };
  }
  const used = await db.measures.where('typeId').equals(id).count();
  if (used > 0) {
    return { ok: false, reason: `这个指标已经有 ${used} 条记录，删掉它们就成了孤儿。建议改为归档。` };
  }
  await db.measureTypes.update(id, { deletedAt: now(), updatedAt: now() });
  return { ok: true };
}

// ─────────────────────────────────────────────────────────
// 身体指标：记录（某天某项的值）
// ─────────────────────────────────────────────────────────

export async function listMeasures(): Promise<Measure[]> {
  const all = await db.measures.orderBy('date').toArray();
  return all.filter((m) => !m.deletedAt);
}

export async function listMeasuresByDate(date: DateStr): Promise<Measure[]> {
  const list = await db.measures.where('date').equals(date).toArray();
  return list.filter((m) => !m.deletedAt);
}

export async function listMeasuresByType(typeId: ID): Promise<Measure[]> {
  const list = await db.measures.where('typeId').equals(typeId).toArray();
  return list.filter((m) => !m.deletedAt).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 记下某天某项指标的值。
 *
 * 两条语义，写清楚是因为它们最容易在后续改动里悄悄腐烂：
 *
 * 1. **整份覆盖，不是补丁。** 调用方永远提交该指标的全部分项，没填的传 null，
 *    由这里负责剔除。与 upsertBodyMetric 显式传 null 的写法一致。
 *    「只传改了的那个分项」会让清空某个分项变得做不到。
 * 2. **一个分项都没填，就把那天的这条软删除。** 用户把值全清空了，
 *    留一条空记录会让「那天到底记没记」变得说不清。
 *
 * 查找包含软删除的行并复活 —— 理由同 upsertBodyMetric：唯一索引不认 deletedAt。
 */
export async function upsertMeasure(
  date: DateStr,
  typeId: ID,
  values: Record<string, number | null>,
): Promise<Measure | undefined> {
  // 自动计算指标的值是算出来的，落一条手输记录只会在详情页产生一份
  // 和计算结果打架的「历史」。界面上没有入口，这里兜住任何别的调用方
  const type = await getMeasureType(typeId);
  if (type?.derived) {
    throw new Error(`「${type.label}」是自动计算出来的指标，不能手动记录`);
  }

  const kept: Record<string, number> = {};
  for (const [key, v] of Object.entries(values)) {
    if (typeof v === 'number' && Number.isFinite(v)) kept[key] = v;
  }

  const existing = await db.measures.where('[typeId+date]').equals([typeId, date]).first();
  const t = now();

  if (Object.keys(kept).length === 0) {
    if (existing && !existing.deletedAt) {
      await db.measures.update(existing.id, { deletedAt: t, updatedAt: t });
    }
    return undefined;
  }

  if (existing) {
    const merged: Measure = { ...existing, values: kept, deletedAt: null, updatedAt: t };
    await db.measures.put(merged);
    return merged;
  }

  const fresh: Measure = {
    id: newId(),
    date,
    typeId,
    values: kept,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.measures.add(fresh);
  return fresh;
}

export async function deleteMeasure(id: ID): Promise<void> {
  await db.measures.update(id, { deletedAt: now(), updatedAt: now() });
}

// ─────────────────────────────────────────────────────────
// 目标
// ─────────────────────────────────────────────────────────

export async function listGoals(includeInactive = false): Promise<Goal[]> {
  const all = (await db.goals.toArray()).filter((g) => !g.deletedAt);
  const active = all.filter((g) => g.status === 'active');
  const rest = all.filter((g) => g.status !== 'active');
  const sortByTargetDate = (a: Goal, b: Goal) => a.targetDate.localeCompare(b.targetDate);
  return includeInactive
    ? [...active.sort(sortByTargetDate), ...rest.sort(sortByTargetDate)]
    : active.sort(sortByTargetDate);
}

export async function getGoal(id: ID): Promise<Goal | undefined> {
  const g = await db.goals.get(id);
  return g && !g.deletedAt ? g : undefined;
}

export async function createGoal(input: Omit<Goal, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt'>): Promise<Goal> {
  const t = now();
  const goal: Goal = { ...input, id: newId(), createdAt: t, updatedAt: t, deletedAt: null };
  await db.goals.add(goal);
  return goal;
}

export async function updateGoal(id: ID, patch: Partial<Goal>): Promise<void> {
  const existing = await db.goals.get(id);
  if (!existing) return;
  const { id: _id, createdAt: _createdAt, ...safe } = patch;
  await db.goals.put({ ...existing, ...safe, id, updatedAt: now() });
}

export async function deleteGoal(id: ID): Promise<void> {
  const t = now();
  await db.goals.update(id, { deletedAt: t, updatedAt: t });
}

/**
 * 把「数据已经越线但还没记下来」的目标补上达标日，返回这次**新**标记的目标。
 *
 * 达成是锁存的（见 `lib/goalLifecycle.ts`）：写完这次以后，目标不会因为
 * 第二天体重回弹而变回进行中。调用方在每次可能改变指标值的写入之后调它
 * —— 体重、体脂、训练组、AI 补录、导入备份 —— 否则「达成那一刻」的
 * 提示和回顾页的达标日都无从谈起。
 *
 * 只碰进行中的目标；已达成/已放弃的不动。已经标记过的也不重复写。
 */
export async function markGoalAchievements(): Promise<Goal[]> {
  const [goals, metrics, allSets] = await Promise.all([
    listGoals(),
    listBodyMetrics(),
    db.sets.toArray(),
  ]);
  const pending = goals.filter((g) => !g.achievedAt);
  if (pending.length === 0) return [];

  const read = buildMetricReader(metrics, allSets.filter((s) => !s.deletedAt));
  const t = now();
  const newly: Goal[] = [];
  for (const g of pending) {
    const r = read(g);
    const achievedAt = goalAchievedDate(g, r.current, r.history);
    if (!achievedAt) continue;
    const achievedValue = valueOnDate(g, r.history, achievedAt);
    await db.goals.update(g.id, { achievedAt, achievedValue, updatedAt: t });
    newly.push({ ...g, achievedAt, achievedValue, updatedAt: t });
  }
  return newly;
}

/** 收进成就。只有在数据里确实达标过的目标才会被归档，不会凭空造一个达标日 */
export async function archiveGoal(id: ID): Promise<void> {
  const goal = await getGoal(id);
  if (!goal) return;
  if (goal.status !== 'active') return;
  const [metrics, allSets] = await Promise.all([listBodyMetrics(), db.sets.toArray()]);
  const read = buildMetricReader(metrics, allSets.filter((s) => !s.deletedAt));
  const r = read(goal);
  if (!goalAchievedLatched(goal, r.current, r.history)) return;
  await updateGoal(id, archivePatch(goal, r.current, r.history, now()));
}

/** 结束（放弃）一个目标。以前达成过的话，达标日保留 —— 那是发生过的事实 */
export async function abandonGoal(id: ID): Promise<void> {
  const goal = await getGoal(id);
  if (!goal) return;
  if (goal.status !== 'active') return;
  await updateGoal(id, abandonPatch(goal, now()));
}

/**
 * 直接改状态（AI 工具用）。和 UI 的 archiveGoal/abandonGoal 区别：
 * AI 可能把一个数据还没越线的目标手动标成达成 —— 用户口头说了「这个我算完成了」。
 * 那种情况下依然要有一个达标日，取今天：那一天就是「他说完成的那天」。
 *
 * 改回进行中时保留 achievedAt —— 锁存不会因为重新打开就失效。
 */
export async function setGoalStatus(id: ID, status: GoalStatus): Promise<void> {
  const goal = await getGoal(id);
  if (!goal || goal.status === status) return;
  if (status === 'abandoned') {
    await updateGoal(id, abandonPatch(goal, now()));
    return;
  }
  if (status === 'achieved') {
    const [metrics, allSets] = await Promise.all([listBodyMetrics(), db.sets.toArray()]);
    const read = buildMetricReader(metrics, allSets.filter((s) => !s.deletedAt));
    const r = read(goal);
    const patch = archivePatch(goal, r.current, r.history, now());
    await updateGoal(id, {
      ...patch,
      achievedAt: patch.achievedAt ?? todayStr(),
      achievedValue: patch.achievedValue,
    });
    return;
  }
  await updateGoal(id, { status: 'active', closedAt: null });
}

/** 到期未达标时用户选「先放着」：安静一段时间，不归档也不催 */
export async function snoozeGoalExpiry(id: ID): Promise<void> {
  await updateGoal(id, expirySnoozePatch());
}

/** 到期未达标时用户选「延期」：改截止日，重新开始倒计时 */
export async function extendGoal(id: ID, targetDate: DateStr): Promise<void> {
  await updateGoal(id, extendPatch(targetDate));
}

/**
 * 写回顾备注。每次写都往 `reviewHistory` 里追加一条，旧的永远留着 ——
 * 用户要求能查到「谁在什么时候把这段改成了什么」，覆盖式保存会把线索抹掉。
 * 内容没变就不写（否则点两下保存会多出两条一模一样的记录）。
 */
export async function setGoalReview(
  id: ID,
  text: string,
  source: 'user' | 'ai' = 'user',
): Promise<void> {
  const goal = await getGoal(id);
  if (!goal) return;
  const clean = text.trim();
  if (clean === (goal.review ?? '').trim()) return;
  const t = now();
  const history = [...(goal.reviewHistory ?? []), { at: t, text: clean, source }].slice(-100);
  await updateGoal(id, { review: clean, reviewHistory: history });
}

/** 目标期内的训练与记录摘要。回顾页用，纯统计，不做评价 */
export interface GoalPeriodStats {
  from: DateStr;
  to: DateStr;
  /** 这段时间里至少有一组的训练次数 */
  sessionCount: number;
  /** 正式组的容量合计（kg） */
  totalVolumeKg: number;
  /** 目标绑动作时的该动作情况 */
  exercise: {
    name: string;
    sessionCount: number;
    /** 期内第一天 / 最后一天该动作的最重正式组 */
    fromKg: number | null;
    toKg: number | null;
  } | null;
  /** 体重/体脂类目标：这段窗口里记录了多少天、最长连续记录多少天 */
  recordedDays: number | null;
  longestStreak: number | null;
}

export async function getGoalPeriodStats(
  goal: Goal,
  endOverride?: DateStr,
): Promise<GoalPeriodStats> {
  const to =
    endOverride ??
    goal.achievedAt ??
    (goal.closedAt ? toDateStrOfMillis(goal.closedAt) : todayStr());
  const fromMs = fromDateStr(goal.startDate).getTime();
  const toMs = addDays(fromDateStr(to), 1).getTime();
  const sets = await getSetsInRange(fromMs, toMs);
  const sessionIds = new Set(sets.map((s) => s.sessionId));
  const metrics = await listBodyMetrics();
  // 回顾期可能横跨很久，自重容量按每组发生时的体重算
  const bodyweightOf = bodyweightLookup(metrics);
  const totalVolumeKg = workingSets(sets).reduce(
    (sum, s) => sum + setVolume(s, bodyweightOf),
    0,
  );

  let exercise: GoalPeriodStats['exercise'] = null;
  if (goal.exerciseId) {
    const exSets = sets
      .filter((s) => s.exerciseId === goal.exerciseId && !s.isWarmup && s.weightKg > 0)
      .sort(bySetOrder);
    if (exSets.length > 0) {
      const bySession = new Map<ID, SetEntry[]>();
      for (const s of exSets) {
        const arr = bySession.get(s.sessionId) ?? [];
        arr.push(s);
        bySession.set(s.sessionId, arr);
      }
      const sessions = [...bySession.values()];
      const bestOf = (list: SetEntry[]) => Math.max(...list.map((s) => s.weightKg));
      const ex = await db.exercises.get(goal.exerciseId);
      exercise = {
        name: ex?.name ?? '已删除的动作',
        sessionCount: sessions.length,
        fromKg: sessions.length > 0 ? bestOf(sessions[0]!) : null,
        toKg: sessions.length > 0 ? bestOf(sessions[sessions.length - 1]!) : null,
      };
    }
  }

  let recordedDays: number | null = null;
  let longestStreak: number | null = null;
  if (goal.metric === 'weight' || goal.metric === 'body_fat') {
    const key = goal.metric === 'weight' ? 'weightKg' : 'bodyFatPct';
    const dates = [
      ...new Set(
        metrics
          .filter((m) => m.date >= goal.startDate && m.date <= to && (m[key] ?? 0) > 0)
          .map((m) => m.date),
      ),
    ].sort();
    recordedDays = dates.length;
    let streak = 0;
    let best = 0;
    for (let i = 0; i < dates.length; i += 1) {
      streak = i > 0 && daysBetween(dates[i - 1]!, dates[i]!) === 1 ? streak + 1 : 1;
      if (streak > best) best = streak;
    }
    longestStreak = best;
  }

  return {
    from: goal.startDate,
    to,
    sessionCount: sessionIds.size,
    totalVolumeKg,
    exercise,
    recordedDays,
    longestStreak,
  };
}

// ─────────────────────────────────────────────────────────
// 派生查询（供 PR 计算与图表使用）
// ─────────────────────────────────────────────────────────

/** 某动作的全部历史组，按完成时间升序。PR 计算和 e1RM 进展曲线都用它 */
export async function getExerciseHistory(exerciseId: ID): Promise<SetEntry[]> {
  const list = await db.sets.where('exerciseId').equals(exerciseId).toArray();
  return list.filter((s) => !s.deletedAt).sort(bySetOrder);
}

/** 指定时间范围内的全部组，用于周容量统计 */
export async function getSetsInRange(from: Millis, to: Millis): Promise<SetEntry[]> {
  const list = await db.sets.where('completedAt').between(from, to, true, false).toArray();
  return list.filter((s) => !s.deletedAt);
}

/**
 * 逐组明细里的一组。刻意把 isWarmup / rir / durationSec 都带上 ——
 * 回答「哪几组」要的是每一组本身，任何「取一组代表」都会重新造出下面那个 bug。
 */
export interface WorkoutLogSet {
  setIndex: number;
  weightKg: number;
  reps: number;
  rir: number | null;
  isWarmup: boolean;
  durationSec: number | null;
}

export interface WorkoutLogExercise {
  exerciseId: ID;
  name: string;
  sets: WorkoutLogSet[];
}

export interface WorkoutLogSession {
  sessionId: ID;
  date: DateStr;
  title: string;
  startedAt: Millis;
  endedAt: Millis | null;
  exercises: WorkoutLogExercise[];
}

/**
 * 指定时间范围内的**逐组**训练明细 —— AI 助手的 `get_workouts` 用它。
 *
 * 和 `getAIContextSnapshot` 里那段「每个动作只取最重的一组」是**两回事**：
 * 摘要要短，这里要全。2026-10-13 那场 8 组重量次数各不相同的硬拉被读成
 * 「8 组 140kg×3」，正是因为当时只能拿到代表值。
 *
 * 窗口按**组的完成时刻**切（同 `getSetsInRange`），所以跨零点的训练只有落在
 * 窗口内的那几组会被返回。窗口内一组的都没有时直接返回空数组。
 *
 * 跨表 join 按仓库惯例留在 repo，一次读齐三张表 —— 别让工具层自己循环调
 * `listSetsBySession` 变成 N+1。
 */
export async function getWorkoutLogInRange(
  from: Millis,
  to: Millis,
  exerciseId?: ID,
): Promise<WorkoutLogSession[]> {
  const inRange = await getSetsInRange(from, to);
  const wanted = exerciseId ? inRange.filter((s) => s.exerciseId === exerciseId) : inRange;
  if (wanted.length === 0) return [];

  const sessionIds = [...new Set(wanted.map((s) => s.sessionId))];

  const [workoutExercises, exercises, sessions] = await Promise.all([
    // 只捞窗口内的那几次会话，不整表拉
    db.workoutExercises.where('sessionId').anyOf(sessionIds).toArray(),
    // 含归档：历史记录引用着已归档的动作，名字还得查得到
    listExercises(true),
    listSessions(),
  ]);

  const idToName = new Map(exercises.map((e) => [e.id, e.name]));

  const weById = new Map<ID, WorkoutExercise>();
  const weBySession = new Map<ID, WorkoutExercise[]>();
  for (const we of workoutExercises) {
    if (we.deletedAt) continue;
    weById.set(we.id, we);
    const arr = weBySession.get(we.sessionId);
    if (arr) arr.push(we);
    else weBySession.set(we.sessionId, [we]);
  }

  const setsByWe = new Map<ID, WorkoutLogSet[]>();
  for (const s of wanted) {
    // 动作行被删掉时它的组不该再出现（理论上删动作行会连带删组，这里是兜底）
    if (!weById.has(s.workoutExerciseId)) continue;
    const row: WorkoutLogSet = {
      setIndex: s.setIndex,
      weightKg: s.weightKg,
      reps: s.reps,
      rir: s.rir ?? null,
      isWarmup: s.isWarmup,
      durationSec: s.durationSec ?? null,
    };
    const arr = setsByWe.get(s.workoutExerciseId);
    if (arr) arr.push(row);
    else setsByWe.set(s.workoutExerciseId, [row]);
  }

  const out: WorkoutLogSession[] = [];
  // listSessions 已按开始时间倒序，顺手就是「新→旧」
  for (const s of sessions) {
    if (!sessionIds.includes(s.id)) continue;

    const ordered = (weBySession.get(s.id) ?? []).sort((a, b) => a.order - b.order);
    const exercisesOut: WorkoutLogExercise[] = [];
    for (const we of ordered) {
      const list = setsByWe.get(we.id);
      if (!list || list.length === 0) continue;
      // 按组序升序：组序就是用户实际做的顺序，比完成时刻可靠
      list.sort((a, b) => a.setIndex - b.setIndex);
      exercisesOut.push({
        exerciseId: we.exerciseId,
        name: we.exerciseNameSnapshot || (idToName.get(we.exerciseId) ?? '已归档的动作'),
        sets: list,
      });
    }
    if (exercisesOut.length === 0) continue;

    out.push({
      sessionId: s.id,
      // 一律用**开始时刻**那一天。全仓库「这次训练算哪天」只有这一个答案：
      // 历史页的日历分组、按周统计（calc 的 sessionsPerWeek / sessionTimeTotals）
      // 都按 startedAt 算。以前这里是 `endedAt ?? startedAt`，跨午夜的训练
      // （23:50 开始、00:20 结束）会被算到第二天，于是界面上写在 9-26 的这一次，
      // 模型看到的是 9-27 —— 工具结果和用户眼睛对不上时，一定是工具错。
      date: toDateStr(new Date(s.startedAt)),
      title: s.title ?? '',
      startedAt: s.startedAt,
      endedAt: s.endedAt ?? null,
      exercises: exercisesOut,
    });
  }
  return out;
}

// ─────────────────────────────────────────────────────────
// 训练统计（历史页的「统计」标签）
// ─────────────────────────────────────────────────────────

/** 统计页的时间窗，数字是天数，'all' 表示全部历史 */
export type StatsRange = number | 'all';

export interface TrainingStats {
  /** 窗口，半开区间 [from, to)。`to` 是「明天」的本地零点，不是此刻 */
  from: Date;
  to: Date;
  days: number;
  load: MuscleLoadWindow;
  /** 恒 9 项，顺序同 MUSCLE_GROUPS，供人体图和表格共用 */
  intensity: MuscleIntensity[];
  time: TimeTotals;
  /** 窗口内逐周的容量，由旧到新，柱状图用 */
  weeks: WeeklyBucket[];
  /** `weeks` 被截断过（窗口太长，只画了最近 MAX_VOLUME_WEEKS 周） */
  weeksTruncated: boolean;
  /**
   * 每周的训练**次数**，键是 `WeeklyBucket.weekKey`。
   * `weeklyBuckets` 只管组和容量，数不出「几次训练」，所以另给一份。
   */
  sessionsByWeek: Record<string, number>;
  /**
   * 自重容量估算的提醒（体重太久没更新 / 完全没记过）。
   * 不需要提醒时为 null，界面照着这条渲染一行小字即可。
   */
  bodyweightWarning: string | null;
}

/**
 * 柱状图最多画多少根柱子。
 *
 * 26 周约等于半年。390pt 宽下每根约 11pt，再密下去柱子会细成一条线，
 * 相邻两周的差别就看不出来了 —— 一张看不出差别的图比没有图更误导。
 */
export const MAX_VOLUME_WEEKS = 26;

/**
 * 覆盖 `[from, to)` 的那些周起点（周一）。
 *
 * 头尾两周通常不满 7 天，所以柱状图加起来会略大于窗口内的总量。
 * 这是**按周聚合的固有代价**，不是错 —— 界面上有一行文字说明它。
 * 不用 `recentWeekStarts` 是因为那个函数锚在「今天」，而这里的窗口
 * 可能是用户选的历史区间（`全部` 尤其）。
 */
function weekStartsIn(from: Date, to: Date): Date[] {
  const last = startOfWeek(addDays(to, -1));
  const out: Date[] = [];
  for (let w = startOfWeek(from); w.getTime() <= last.getTime(); w = addDays(w, 7)) {
    out.push(w);
  }
  return out;
}

/**
 * 全部历史的时间窗：从最早那一组所在的那天，到明天零点。
 *
 * 窗口至少是一整天。若按「最早那组的时刻」起算，一个今天刚开始用的人会拿到
 * 一个几小时的窗口，`weeks` 趋近 0，每周组数被放大成天文数字 —— 练了 3 组
 * 显示「210 组/周」，比不给数字更糟。
 */
function allHistoryRange(sets: SetEntry[]): { from: Date; to: Date } {
  const to = addDays(new Date(), 1);
  let earliest = Number.POSITIVE_INFINITY;
  for (const s of sets) if (s.completedAt < earliest) earliest = s.completedAt;
  if (!Number.isFinite(earliest)) return { from: addDays(to, -1), to };
  const first = addDays(new Date(earliest), 0);
  return { from: first.getTime() < to.getTime() ? first : addDays(to, -1), to };
}

/**
 * 统计页要的全部数字，**一次快照**。
 *
 * 和 `getAIContextSnapshot` 是同一个套路：一次 `Promise.all` 把要用的表读齐，
 * 在**唯一一个地方**过滤软删除，然后全部交给 `calc.ts` 里的纯函数。
 * 这样页面上每个数字都出自同一份数据，不会出现「概况说练了 12 次、
 * 图表加起来只有 11 次」这种自相矛盾 —— 那才是统计页最致命的错误。
 *
 * 动作列表含归档：历史记录引用着已归档的动作，热力图还得知道它练的是哪块肌肉。
 */
export async function getTrainingStats(range: StatsRange): Promise<TrainingStats> {
  const [exercises, sessions, allSets, metrics] = await Promise.all([
    listExercises(true),
    listSessions(),
    db.sets.toArray(),
    listBodyMetrics(),
  ]);

  const liveSets = allSets.filter((s) => !s.deletedAt);
  const { from, to } = range === 'all' ? allHistoryRange(liveSets) : recentDayRange(range);
  return statsFor(exercises, sessions, liveSets, metrics, from, to);
}

/**
 * 显式区间的同一套统计 —— AI 助手的 `get_training_stats` 用它。
 *
 * 「9 月 1 日到 10 月 1 日练了多少」按天数换算要凑整，窗口必然对不上；
 * 更要紧的是**统计逻辑只有一份**：各写一遍必然算出两个数，
 * 而「概况说练了 12 次、图表加起来 11 次」正是统计页最致命的错误。
 */
export async function getTrainingStatsInRange(from: Date, to: Date): Promise<TrainingStats> {
  const [exercises, sessions, allSets, metrics] = await Promise.all([
    listExercises(true),
    listSessions(),
    db.sets.toArray(),
    listBodyMetrics(),
  ]);

  return statsFor(
    exercises,
    sessions,
    allSets.filter((s) => !s.deletedAt),
    metrics,
    from,
    to,
  );
}

function statsFor(
  exercises: Exercise[],
  sessions: WorkoutSession[],
  liveSets: SetEntry[],
  metrics: BodyMetric[],
  from: Date,
  to: Date,
): TrainingStats {
  // 引体等自重动作按「每组训练发生时」最近一次体重计入容量。体重是个会变的量，
  // 所有算容量的入口都从这里取同一个回调 —— 分开算会出现同一页两个容量
  const bodyweightOf = bodyweightLookup(metrics);
  const load = muscleLoadWindow(liveSets, from, to, muscleWeightsOf(exercises), bodyweightOf);

  const allWeeks = weeklyBuckets(liveSets, weekStartsIn(from, to), undefined, bodyweightOf);
  const weeksTruncated = allWeeks.length > MAX_VOLUME_WEEKS;

  // 提醒也只针对这个窗口里的训练：一张「全部」的统计页不该因为两年前某次
  // 引体而报「体重该更新了」
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const windowSets = liveSets.filter((s) => s.completedAt >= fromMs && s.completedAt < toMs);

  return {
    from,
    to,
    days: load.days,
    load,
    intensity: muscleIntensity(load),
    time: sessionTimeTotals(sessions, from, to),
    weeks: weeksTruncated ? allWeeks.slice(-MAX_VOLUME_WEEKS) : allWeeks,
    weeksTruncated,
    sessionsByWeek: Object.fromEntries(sessionsPerWeek(sessions)),
    bodyweightWarning: bodyweightEstimateWarning(windowSets, metrics),
  };
}

/**
 * 「进步」页默认跟踪的三个动作：杠铃卧推、杠铃深蹲、硬拉。
 *
 * 用固定种子 id 而不是中文名。动作库允许改名 —— 靠名字匹配的话，用户把
 * 「硬拉」改成「传统硬拉」之后就跟踪不上了，而且失败是**静默**的：
 * 卡片显示「暂无记录」，看起来像没练过，而不像配置丢了。
 */
export const DEFAULT_TRACKED_EXERCISE_IDS: ID[] = [
  seedId('bench'),
  seedId('squat'),
  seedId('deadlift'),
];

/** 跟踪列表上限。再多卡片就刷不到头了，而这一页是「一眼看三大项」用的 */
export const MAX_TRACKED_EXERCISES = 6;

/**
 * 把设置里存的跟踪列表解析成一个能用的 id 列表。
 *
 * 四步，顺序不能换：
 *  1. `undefined`（从没设过）→ 回落默认三大项；`[]`（明确清空过）→ **保持空**。
 *     把这两种状态合并的话，用户删掉「杠铃深蹲」下次打开它又回来了。
 *  2. 剔除查不到的 id —— 动作被删了，留着只会在界面上变成一张空卡片。
 *  3. 去重保序。顺序就是卡片顺序，用户排过的顺序不该被重排掉。
 *  4. 截断到上限。存的时候已经限过了，但手改过的备份、老版本数据都可能超。
 *
 * **已归档的保留**：用户特意把它放上跟踪列表，归档只表示「不在这里新建了」，
 * 不代表从此不看它的纪录 —— 和动作库其余部分的口径一致。
 */
export function resolveTrackedExerciseIds(
  settings: Pick<AppSettings, 'trackedExerciseIds'>,
  exerciseById: Map<ID, Exercise>,
): ID[] {
  const raw = settings.trackedExerciseIds ?? DEFAULT_TRACKED_EXERCISE_IDS;
  const out: ID[] = [];
  const seen = new Set<ID>();
  for (const id of raw) {
    if (seen.has(id) || !exerciseById.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_TRACKED_EXERCISES) break;
  }
  return out;
}

export async function setTrackedExerciseIds(ids: ID[]): Promise<void> {
  // 写入这一层就截断，而不是等读的时候截：否则库里存着 8 项、界面只显示 6 项，
  // 用户下次进编辑页会看到 8 个芯片，和刚才看到的对不上
  await updateSettings({ trackedExerciseIds: ids.slice(0, MAX_TRACKED_EXERCISES) });
}

export interface TrackedRecord extends ExerciseRecordSummary {
  name: string;
  isArchived: boolean;
}

export interface TrackingSnapshot {
  /** 解析后的跟踪列表，顺序即卡片顺序 */
  ids: ID[];
  records: TrackedRecord[];
}

/**
 * 「进步」页要的全部数字，一次快照。
 *
 * PR 刻意**不套时间窗**：上个月推了 100kg、这个月没推，最大重量依然是 100kg。
 * 套上 4 周窗口会让这个数字凭空掉下去，而它衡量的从来不是最近的状态。
 * （热力图看窗口是另一回事 —— 那问的是「我最近在练什么」。）
 */
export async function getTrackedRecords(): Promise<TrackingSnapshot> {
  const [settings, exercises, allSets] = await Promise.all([
    getSettings(),
    listExercises(true),
    db.sets.toArray(),
  ]);

  const byId = new Map(exercises.map((e) => [e.id, e]));
  const ids = resolveTrackedExerciseIds(settings, byId);
  const summaries = summarizeRecords(
    allSets.filter((s) => !s.deletedAt),
    ids,
  );

  return {
    ids,
    records: summaries.map((s) => {
      // resolveTrackedExerciseIds 已经把查不到的剔掉了，这里的兜底只是为了让
      // 类型收敛 —— 但真走到这一支也不该崩，历史记录比动作定义活得久
      const e = byId.get(s.exerciseId);
      return { ...s, name: e?.name ?? '已删除的动作', isArchived: e?.isArchived ?? false };
    }),
  };
}

// ─────────────────────────────────────────────────────────
// AI 助手：模型配置
// ─────────────────────────────────────────────────────────

/** 表单交上来的配置。id / 时间戳 / isActive 由这一层管，界面不碰 */
export interface AIProviderInput {
  label: string;
  protocol: LLMProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  maxTokens: number;
  /** 模型能不能看图。缺省 false，见 types.ts */
  supportsVision?: boolean;
}

export async function listAIProviders(): Promise<AIProvider[]> {
  const all = (await db.aiProviders.toArray()).filter((p) => !p.deletedAt);
  // 启用中的排最前，其余按创建时间。整表只有几行，读进内存再排。
  //
  // 末尾的 id 不能省。createdAt 是毫秒精度，而用户连着建两份配置基本都落在
  // 同一毫秒里；打平之后 sort 会退回输入顺序，输入顺序是 toArray() 的主键
  // 顺序 —— 也就是 UUID 的字典序，每次运行都不一样。deleteAIProvider 正是靠
  // 这个顺序决定「启用标记交给谁」，于是同一个操作会时灵时不灵（实测约 10%
  // 的运行里交给了另一份）。
  //
  // 换成 SQLite 之后同样要收口，但原因不同：ORDER BY createdAt 的平局由
  // rowid 决定，那是插入顺序，跟这里的 UUID 顺序又不是一回事 —— 不收口的话
  // 这次移植会静默改掉「标记交给谁」。
  return all.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export async function getAIProvider(id: ID): Promise<AIProvider | undefined> {
  const p = await db.aiProviders.get(id);
  return p && !p.deletedAt ? p : undefined;
}

/**
 * 聊天要用的那份配置。没有启用中的配置时返回 undefined。
 *
 * 软删除的那条也过滤一次：虽然 setActiveProvider 会把已删除的行的标记一并
 * 清掉，但那是另一处的承诺，这里不指望它。
 */
export async function getActiveProvider(): Promise<AIProvider | undefined> {
  const all = await db.aiProviders.toArray();
  return all.find((p) => p.isActive && !p.deletedAt);
}

export async function createAIProvider(input: AIProviderInput): Promise<AIProvider> {
  const t = now();
  const existing = await listAIProviders();
  const provider: AIProvider = {
    id: newId(),
    label: input.label.trim() || LLM_PROTOCOL_LABEL[input.protocol],
    protocol: input.protocol,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    apiKey: input.apiKey.trim(),
    model: input.model.trim(),
    maxTokens: input.maxTokens,
    // 条件展开：老配置没有这个字段 = 不能看图，和显式 false 同一个意思
    ...(input.supportsVision ? { supportsVision: true } : {}),
    // 第一份配置自动启用。不自动启用的话，用户配完还得再点一下「启用」，
    // 而在此之前点发送只会得到一句「没有启用中的配置」—— 白挨一次错
    isActive: existing.length === 0,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.aiProviders.add(provider);
  return provider;
}

/**
 * 改配置。isActive 不在可改字段里 —— 启用状态一律走 setActiveProvider，
 * 「恰好一份启用中」才有唯一入口。
 */
export async function updateAIProvider(id: ID, patch: Partial<AIProviderInput>): Promise<void> {
  const existing = await db.aiProviders.get(id);
  if (!existing) return;
  const merged: AIProvider = { ...existing, ...patch, id, updatedAt: now() };
  // 这几个字段存的是规范化后的值，不能在界面上原样回写
  if (patch.baseUrl !== undefined) merged.baseUrl = normalizeBaseUrl(patch.baseUrl);
  if (patch.label !== undefined) merged.label = patch.label.trim() || existing.label;
  if (patch.apiKey !== undefined) merged.apiKey = patch.apiKey.trim();
  if (patch.model !== undefined) merged.model = patch.model.trim();
  await db.aiProviders.put(merged);
}

export async function setActiveProvider(id: ID): Promise<void> {
  const t = now();
  await db.transaction('rw', db.aiProviders, async () => {
    // 先全清再置一条。已软删除的也一起清 —— 它们不该继续持有一个
    // 「启用中」的标记。放在事务里，「恰好一份启用中」才是真的
    await db.aiProviders.toCollection().modify({ isActive: false, updatedAt: t });
    await db.aiProviders.update(id, { isActive: true, updatedAt: t });
  });
}

/**
 * 删除一份配置。**只留一份时拒绝** —— 删掉最后一份，助手就彻底不能用了，
 * 而用户想要的多半只是「这个不用了」。
 */
export async function deleteAIProvider(id: ID): Promise<{ ok: boolean; reason?: string }> {
  const live = await listAIProviders();
  if (live.length <= 1) {
    return { ok: false, reason: '至少要保留一份可用的配置，否则助手就不能用了' };
  }
  const target = live.find((p) => p.id === id);
  if (!target) return { ok: true };

  const t = now();
  await db.transaction('rw', db.aiProviders, async () => {
    await db.aiProviders.update(id, { deletedAt: t, updatedAt: t, isActive: false });
    // 删掉的正好是启用中的那份：把启用标记交给剩下的一份，
    // 否则用户会停在「有配置但没启用」的状态，点发送直接报错
    if (target.isActive) {
      const survivor = live.find((p) => p.id !== id);
      if (survivor) await db.aiProviders.update(survivor.id, { isActive: true, updatedAt: t });
    }
  });
  return { ok: true };
}

// ─────────────────────────────────────────────────────────
// AI 助手：会话与消息
// ─────────────────────────────────────────────────────────

export async function listAIThreads(): Promise<AIThread[]> {
  const all = (await db.aiThreads.toArray()).filter((t) => !t.deletedAt);
  return all.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
}

export async function getAIThread(id: ID): Promise<AIThread | undefined> {
  const t = await db.aiThreads.get(id);
  return t && !t.deletedAt ? t : undefined;
}

export async function createAIThread(providerId: ID): Promise<AIThread> {
  const t = now();
  const thread: AIThread = {
    id: newId(),
    // 标题先占个位，第一条用户消息进来时改写
    title: '新会话',
    providerId,
    lastMessageAt: t,
    lastMessagePreview: '',
    messageCount: 0,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.aiThreads.add(thread);
  return thread;
}

export async function updateAIThread(
  id: ID,
  patch: {
    title?: string;
    providerId?: ID;
    summary?: string | null;
    summaryUpToSeq?: number | null;
  },
): Promise<void> {
  const existing = await db.aiThreads.get(id);
  if (!existing) return;
  await db.aiThreads.put({ ...existing, ...patch, id, updatedAt: now() });
}

/**
 * 回收站保留天数。删除的会话先进回收站，7 天内可恢复，
 * 满 7 天后由 purgeExpiredAIThreads 自动彻底清掉。
 */
export const AI_THREAD_TRASH_RETENTION_DAYS = 7;
export const AI_THREAD_TRASH_RETENTION_MS =
  AI_THREAD_TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/**
 * 删除一个会话及其全部消息 —— 软删除，进回收站。
 *
 * 只标记当前还活着的消息：之前单条重试删掉的消息保持原来的 deletedAt，
 * 恢复会话时只把跟会话同一批删除的消息恢复回来，已经删掉的那条不会复活。
 */
export async function deleteAIThread(id: ID): Promise<void> {
  await db.transaction('rw', db.aiThreads, db.aiMessages, async () => {
    const thread = await db.aiThreads.get(id);
    if (!thread || thread.deletedAt) return;
    const messages = await db.aiMessages.where('threadId').equals(id).toArray();
    // 用删除时间戳当这一批的标记：恢复时只认与 thread.deletedAt 完全相等的消息。
    // 同一毫秒里先删单条消息（重试）再删整个会话时，两个时间戳会撞上，
    // 那条早被删掉的消息就会在恢复时跟着复活。所以避开已有的 deletedAt
    let t = now();
    for (const m of messages) {
      if (m.deletedAt != null && m.deletedAt >= t) t = m.deletedAt + 1;
    }
    for (const m of messages) {
      if (!m.deletedAt) await db.aiMessages.update(m.id, { deletedAt: t, updatedAt: t });
    }
    await db.aiThreads.update(id, { deletedAt: t, updatedAt: t });
  });
}

/** 回收站里的会话，按删除时间倒序（最近删的在前） */
export async function listDeletedAIThreads(limit = 50): Promise<AIThread[]> {
  const deleted = (await db.aiThreads.toArray())
    .filter((t) => t.deletedAt != null)
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
  return deleted.slice(0, Math.max(0, limit));
}

/** 从回收站恢复一个会话以及随它一起删除的消息。找不到/没在回收站里返回 undefined */
export async function restoreAIThread(id: ID): Promise<AIThread | undefined> {
  return db.transaction('rw', db.aiThreads, db.aiMessages, async () => {
    const thread = await db.aiThreads.get(id);
    if (!thread || thread.deletedAt == null) return undefined;
    const deletedAt = thread.deletedAt;
    const t = now();
    const messages = await db.aiMessages.where('threadId').equals(id).toArray();
    let liveCount = 0;
    for (const m of messages) {
      if (m.deletedAt === deletedAt) {
        await db.aiMessages.update(m.id, { deletedAt: null, updatedAt: t });
        liveCount += 1;
      } else if (!m.deletedAt) {
        liveCount += 1;
      }
    }
    const restored: AIThread = {
      ...thread,
      deletedAt: null,
      messageCount: liveCount,
      updatedAt: t,
    };
    await db.aiThreads.put(restored);
    return restored;
  });
}

/**
 * 彻底删除回收站里的会话和它的全部消息，无法恢复。
 * 只处理已在回收站里的会话：还在用的会话必须先软删除，避免一次误触绕过确认。
 */
export async function purgeAIThread(id: ID): Promise<boolean> {
  return db.transaction('rw', db.aiThreads, db.aiMessages, async () => {
    const thread = await db.aiThreads.get(id);
    if (!thread || thread.deletedAt == null) return false;
    await db.aiMessages.where('threadId').equals(id).delete();
    await db.aiThreads.delete(id);
    return true;
  });
}

/** 清掉回收站里满 7 天的会话。启动和打开回收站时顺手调用，返回清掉的个数 */
export async function purgeExpiredAIThreads(nowMs: number = Date.now()): Promise<number> {
  const cutoff = nowMs - AI_THREAD_TRASH_RETENTION_MS;
  const expired = (await db.aiThreads.toArray())
    .filter((t) => t.deletedAt != null && t.deletedAt <= cutoff)
    .map((t) => t.id);
  let removed = 0;
  for (const id of expired) {
    if (await purgeAIThread(id)) removed += 1;
  }
  return removed;
}

/**
 * 一个会话的全部消息，按 seq 升序。
 *
 * **刻意不按 createdAt 排**：用户消息和它的回复可能落在同一毫秒里，
 * 靠时间戳排顺序会随机翻转。详见 types.ts 的 AIMessage.seq
 */
export async function listAIMessages(threadId: ID): Promise<AIMessage[]> {
  const all = await db.aiMessages.where('threadId').equals(threadId).toArray();
  return all.filter((m) => !m.deletedAt).sort((a, b) => a.seq - b.seq);
}

/** 预览用的单行摘要：压掉换行、截断 */
function previewOf(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 一条消息最多记几次工具调用、每条记录最多留多少字 */
const MAX_TOOL_CALLS_PER_MESSAGE = 20;
const MAX_TOOL_PREVIEW_CHARS = 200;
/** 被拒绝的提议快照：最多几行、每行多少字 */
const MAX_PROPOSAL_ROWS = 30;
const MAX_PROPOSAL_VALUE_CHARS = 160;

function capProposal(p: AIWriteProposal): AIWriteProposal {
  return {
    title: previewOf(p.title, 100),
    label: previewOf(p.label, 100),
    rows: p.rows.slice(0, MAX_PROPOSAL_ROWS).map((r) => ({
      label: previewOf(r.label, 60),
      value: previewOf(r.value, MAX_PROPOSAL_VALUE_CHARS),
      ...(r.from !== undefined ? { from: previewOf(r.from, MAX_PROPOSAL_VALUE_CHARS) } : {}),
    })),
    ...(p.note ? { note: previewOf(p.note, 200) } : {}),
  };
}

/**
 * 把工具活动压进上限里。模型偶尔会连查十几次，不封顶的话一条消息能带上
 * 几十 KB 的预览，`aiMessages` 会跟着备份一起越长越大 ——
 * 而这些字段本来就只是「让用户看见查了什么」。
 *
 * 新增的 `planId` / `proposal` 也必须在这里显式带上：这个函数是重建对象，
 * 漏一个字段就等于落库时把它扔掉（「查看计划」「查看提议」都会失效）。
 */
function capToolCalls(calls: AIToolCallRecord[] | undefined): AIToolCallRecord[] | undefined {
  if (!calls || calls.length === 0) return undefined;
  return calls.slice(0, MAX_TOOL_CALLS_PER_MESSAGE).map((c) => ({
    name: c.name,
    label: previewOf(c.label, MAX_TOOL_PREVIEW_CHARS),
    argsPreview: previewOf(c.argsPreview, MAX_TOOL_PREVIEW_CHARS),
    status: c.status,
    ...(c.resultPreview ? { resultPreview: previewOf(c.resultPreview, MAX_TOOL_PREVIEW_CHARS) } : {}),
    ...(c.planId ? { planId: c.planId } : {}),
    ...(c.proposal ? { proposal: capProposal(c.proposal) } : {}),
  }));
}

/**
 * 追加一条消息，并同步会话上的冗余字段。
 *
 * 三件事必须在同一个事务里：分配 seq、写消息、更新会话计数。
 * 分开写的话，两个并发调用（快速连点、或流结束与重试撞上）会拿到同一个 seq，
 * 或者让 messageCount 少算一条。
 *
 * 会话已被软删除时返回 undefined 且**不复活它** —— 删除是用户的决定，
 * 一条晚到的流式回复不该把它拽回来。
 */
export async function appendAIMessage(
  threadId: ID,
  role: AIMessageRole,
  content: string,
  opts?: {
    finish?: AIMessageFinish;
    errorText?: string;
    model?: string;
    /** 这条回答查过哪些数据（界面元数据，不参与拼请求，见 types.ts） */
    toolCalls?: AIToolCallRecord[];
    /** 用户发的图（压缩过的 data URL），见 types.ts 的 AIMessageImage */
    images?: AIMessageImage[];
    /** 思考模式模型的 reasoning_content，下一轮随历史传回 */
    reasoningContent?: string;
  },
): Promise<AIMessage | undefined> {
  return db.transaction('rw', db.aiMessages, db.aiThreads, async () => {
    const thread = await db.aiThreads.get(threadId);
    if (!thread || thread.deletedAt) return undefined;

    const t = now();
    // seq 取**所有兄弟（含已软删除的）**的最大值 + 1：重试会删掉一条旧回复，
    // 只算存活的话新消息会退回一个刚被释放的序号
    const siblings = await db.aiMessages.where('threadId').equals(threadId).toArray();
    const seq = siblings.reduce((max, m) => (m.seq > max ? m.seq : max), -1) + 1;

    const toolCalls = capToolCalls(opts?.toolCalls);

    const message: AIMessage = {
      id: newId(),
      threadId,
      role,
      content,
      seq,
      finish: opts?.finish ?? 'ok',
      // 条件展开而不是赋 undefined：exactOptionalPropertyTypes 下两者不等价
      ...(opts?.errorText ? { errorText: opts.errorText } : {}),
      ...(opts?.model ? { model: opts.model } : {}),
      ...(toolCalls ? { toolCalls } : {}),
      ...(opts?.images && opts.images.length > 0 ? { images: opts.images } : {}),
      ...(opts?.reasoningContent ? { reasoningContent: opts.reasoningContent } : {}),
      createdAt: t,
      updatedAt: t,
      deletedAt: null,
    };
    await db.aiMessages.add(message);

    const live = siblings.filter((m) => !m.deletedAt);
    // 图片-only 的消息没有文字，列表页不能显示空白一行
    const previewText =
      content.trim() === '' && opts?.images && opts.images.length > 0 ? '［图片］' : content;
    await db.aiThreads.update(threadId, {
      lastMessageAt: t,
      lastMessagePreview: previewOf(previewText, 40),
      messageCount: live.length + 1,
      // 标题取第一条用户消息。助手先开口的情况不存在，所以只认 role
      title:
        role === 'user' && !live.some((m) => m.role === 'user')
          ? previewOf(previewText, 20) || thread.title
          : thread.title,
      updatedAt: t,
    });

    return message;
  });
}

/**
 * 删掉一条消息。重试时用来丢掉那条失败的回复 ——
 * 它是我们自己造的记录，不该留在对话历史里让模型看到。
 */
export async function deleteAIMessage(id: ID): Promise<void> {
  await db.transaction('rw', db.aiMessages, db.aiThreads, async () => {
    const msg = await db.aiMessages.get(id);
    if (!msg || msg.deletedAt) return;
    const t = now();
    const rest = (await db.aiMessages.where('threadId').equals(msg.threadId).toArray()).filter(
      (m) => !m.deletedAt && m.id !== id,
    );
    await db.aiMessages.update(id, { deletedAt: t, updatedAt: t });
    await db.aiThreads.update(msg.threadId, { messageCount: rest.length, updatedAt: t });
  });
}

// ─────────────────────────────────────────────────────────
// AI 助手：长期记忆
// ─────────────────────────────────────────────────────────

/** 活着的记忆，新→旧。整表几十行，读进内存排序就够 */
export async function listAIMemories(): Promise<AIMemory[]> {
  const all = await db.aiMemories.toArray();
  return all.filter((m) => !m.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function createAIMemory(input: {
  content: string;
  category: AIMemoryCategory;
  sourceThreadId?: ID | null;
}): Promise<AIMemory> {
  const content = input.content.replace(/\s+/g, ' ').trim();
  if (content === '') throw new Error('记忆内容不能为空');
  const t = now();
  const memory: AIMemory = {
    id: newId(),
    content,
    category: input.category,
    sourceThreadId: input.sourceThreadId ?? null,
    createdAt: t,
    updatedAt: t,
    deletedAt: null,
  };
  await db.aiMemories.add(memory);
  return memory;
}

export async function updateAIMemory(
  id: ID,
  patch: { content?: string; category?: AIMemoryCategory },
): Promise<void> {
  const existing = await db.aiMemories.get(id);
  if (!existing || existing.deletedAt) return;
  const next: Partial<AIMemory> = { updatedAt: now() };
  if (patch.content !== undefined) {
    const content = patch.content.replace(/\s+/g, ' ').trim();
    if (content === '') throw new Error('记忆内容不能为空');
    next.content = content;
  }
  if (patch.category !== undefined) next.category = patch.category;
  await db.aiMemories.update(id, next);
}

/** 用户删除一条记忆。软删除，和别处一样；备份里也带着 deletedAt */
export async function deleteAIMemory(id: ID): Promise<void> {
  const existing = await db.aiMemories.get(id);
  if (!existing || existing.deletedAt) return;
  const t = now();
  await db.aiMemories.update(id, { deletedAt: t, updatedAt: t });
}

/** 忽略候选记忆的上限。只用来屏蔽重复提醒，保留最近的就够了 */
const MAX_IGNORED_MEMORY_CONTENTS = 120;

/** 用户明确忽略过的记忆内容（按最近忽略的顺序保留） */
export async function listIgnoredMemoryContents(): Promise<string[]> {
  const settings = await getSettings();
  return settings.ignoredMemoryContents ?? [];
}

/**
 * 记下用户忽略的候选记忆。内容按空白折叠、忽略大小写去重；
 * 设置页和备份都不展示它，它只用于让自动提炼别再重复提醒同一条。
 */
export async function ignoreMemoryContents(contents: string[]): Promise<void> {
  const settings = await getSettings();
  const current = settings.ignoredMemoryContents ?? [];
  const seen = new Set<string>();
  const next: string[] = [];
  for (const raw of [...current, ...contents]) {
    const content = raw.replace(/\s+/g, ' ').trim();
    const key = content.toLowerCase();
    if (content === '' || seen.has(key)) continue;
    seen.add(key);
    next.push(content);
  }
  const trimmed = next.slice(-MAX_IGNORED_MEMORY_CONTENTS);
  if (
    trimmed.length === current.length &&
    trimmed.every((content, i) => content === current[i])
  ) {
    return;
  }
  await updateSettings({ ignoredMemoryContents: trimmed });
}

/**
 * 把选中的多条记忆替换成一条合并后的记忆。
 *
 * 必须在同一个事务里完成：先软删旧条目、再插入新条目。中途失败（比如旧的
 * 条目刚好已被删掉）就整体回滚，避免出现「旧的全没了、新的一条也没有」。
 * 这是用户确认合并预览后唯一会动库的入口。
 */
export async function mergeAIMemories(input: {
  ids: ID[];
  content: string;
  category: AIMemoryCategory;
}): Promise<AIMemory> {
  const content = input.content.replace(/\s+/g, ' ').trim();
  if (content === '') throw new Error('记忆内容不能为空');
  if (content.length > MAX_MEMORY_CHARS) {
    throw new Error(`一条记忆最多 ${MAX_MEMORY_CHARS} 字`);
  }
  const ids = [...new Set(input.ids)];
  if (ids.length < 2) throw new Error('至少选择两条记忆才能合并');

  return db.transaction('rw', db.aiMemories, async () => {
    const t = now();
    const live: AIMemory[] = [];
    for (const id of ids) {
      const existing = await db.aiMemories.get(id);
      if (existing && !existing.deletedAt) live.push(existing);
    }
    if (live.length < 2) throw new Error('选中的记忆已经发生变化，请刷新后重试');

    for (const memory of live) {
      await db.aiMemories.update(memory.id, { deletedAt: t, updatedAt: t });
    }
    const merged: AIMemory = {
      id: newId(),
      content,
      category: input.category,
      // 合并的来源不止一个会话，不再挂在某一个会话上
      sourceThreadId: null,
      createdAt: t,
      updatedAt: t,
      deletedAt: null,
    };
    await db.aiMemories.add(merged);
    return merged;
  });
}

// ─────────────────────────────────────────────────────────
// AI 助手：上下文快照
// ─────────────────────────────────────────────────────────

/**
 * 采集发给模型的用户数据。
 *
 * 跨表逻辑按仓库惯例放在 repo（getLastSessionTemplate 是同一个先例），
 * 这里只产**纯数据结构**，一行文案都不拼 —— 格式化全在 lib/aiContext.ts，
 * 那边可以脱离 Dexie 单测到字符级。用户点「ⓘ」看到的和真发出去的必须是
 * 同一份文本，所以只有一处格式化。
 *
 * 采集量按 AI_CONTEXT_LIMITS 截断，别让练了两年的库每轮重发一遍全文。
 */
export async function getAIContextSnapshot(): Promise<AIContextSnapshot> {
  const [
    settings,
    exercises,
    sessions,
    workoutExercises,
    sets,
    metrics,
    measureTypes,
    measures,
    goals,
    plans,
  ] = await Promise.all([
      getSettings(),
      // 含归档：历史记录里引用着已归档的动作，名字还得查得到
      listExercises(true),
      listSessions(),
      db.workoutExercises.toArray(),
      db.sets.toArray(),
      listBodyMetrics(),
      listMeasureTypes(true),
      listMeasures(),
      // 全部目标，含已达成/已放弃：复盘时要用到它们，但摘要里会明确标出状态，
      // 免得模型对着一个已经收进成就的目标继续催进度
      listGoals(true),
      // 待执行计划和模板。已经用过的单次计划不进来 —— 它们属于那次训练的历史
      listWorkoutPlans(),
    ]);

  const liveSets = sets.filter((s) => !s.deletedAt);
  const completed = sessions.filter((s) => s.status === 'completed');
  const idToName = new Map(exercises.map((e) => [e.id, e.name]));
  const idToMuscle = new Map(exercises.map((e) => [e.id, e.muscleGroup]));

  // —— 身体 ——
  // 每一项各自回溯到自己最近有值的那天：体脂不是每次称重都测，
  // 取「最新那条记录」会把上周测的体脂盖成空（同 BodyScreen 的 latestOf）
  const lastWith = (key: 'weightKg' | 'bodyFatPct' | 'heightCm'): { value: number; date: DateStr } | null => {
    for (let i = metrics.length - 1; i >= 0; i -= 1) {
      const row = metrics[i];
      if (!row) continue;
      const v = row[key];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) return { value: v, date: row.date };
    }
    return null;
  };

  const weightRec = lastWith('weightKg');
  const fatRec = lastWith('bodyFatPct');
  // 身高优先取设置里的，与身体页一致 —— 两处显示的必须是同一个数
  const heightCm = settings.heightCm ?? lastWith('heightCm')?.value ?? null;
  const trend = weightTrend(metrics);

  // —— 资料与皮褶估算 ——
  // 年龄永远现算，和界面同一个口径；皮褶值也是派生量，不落库
  const sex = settings.sex ?? null;
  const ageYears = settings.birthday ? ageOn(settings.birthday, new Date()) : null;
  const caliperMatch = resolveCaliper(measureTypes, { sex, caliperTypeId: settings.caliperTypeId });
  let caliper: AIContextSnapshot['caliper'] = null;
  if (caliperMatch && sex && ageYears !== null) {
    const rows = measures
      .filter((m) => m.typeId === caliperMatch.type.id)
      .sort((a, b) => b.date.localeCompare(a.date));
    for (const row of rows) {
      const values = caliperMatch.keys.map((k) => row.values[k]);
      if (values.some((v) => typeof v !== 'number' || !(v > 0))) continue;
      const pct = caliperBodyFat(
        [values[0] as number, values[1] as number, values[2] as number],
        ageYears,
        sex,
      );
      if (pct === null) continue;
      caliper = {
        date: row.date,
        typeLabel: caliperMatch.type.label,
        bodyFatPct: pct,
        method: CALIPER_METHOD,
      };
      break;
    }
  }

  const weightLog = metrics
    .filter((m) => typeof m.weightKg === 'number' && (m.weightKg ?? 0) > 0)
    .slice(-AI_CONTEXT_LIMITS.weightLog)
    .map((m) => ({
      date: m.date,
      weightKg: m.weightKg as number,
      bodyFatPct: m.bodyFatPct ?? null,
    }));

  // —— 训练量 ——
  const weekStarts = recentWeekStarts(AI_CONTEXT_LIMITS.weeks);
  // 自重动作的容量按每组训练当时的体重估算，和统计页、训练页同一个口径
  const buckets = weeklyBuckets(
    liveSets,
    weekStarts,
    (id) => idToMuscle.get(id),
    bodyweightLookup(metrics),
  );

  // 次数得另算：weeklyBuckets 只管组和容量，不知道「几次训练」
  const perWeek = sessionsPerWeek(completed);

  const weeks = buckets.map((b) => ({
    weekStart: toDateStr(b.weekStart),
    sessionCount: perWeek.get(b.weekKey) ?? 0,
    setCount: b.setCount,
    volumeKg: b.volume,
    // byMuscle 记的是**组数**，不是容量（俯卧撑等部分自重动作容量为 0），
    // 所以这里按组数排序、aiContext 也按组数算占比
    byMuscle: (Object.entries(b.byMuscle) as [MuscleGroup, number][]).sort((a, b2) => b2[1] - a[1]),
  }));

  // —— 按动作归集训练组 ——
  // 这几个 Map 一次建好：下面 PR、目标、单次训练三处都要用，
  // 每处各自 filter 一遍就是 O(表行数 × 处数)
  const workingByExercise = new Map<ID, SetEntry[]>();
  for (const s of workingSets(liveSets)) {
    const arr = workingByExercise.get(s.exerciseId);
    if (arr) arr.push(s);
    else workingByExercise.set(s.exerciseId, [s]);
  }

  const setsBySession = new Map<ID, SetEntry[]>();
  for (const s of liveSets) {
    const arr = setsBySession.get(s.sessionId);
    if (arr) arr.push(s);
    else setsBySession.set(s.sessionId, [s]);
  }

  const weBySession = new Map<ID, WorkoutExercise[]>();
  for (const we of workoutExercises) {
    if (we.deletedAt) continue;
    const arr = weBySession.get(we.sessionId);
    if (arr) arr.push(we);
    else weBySession.set(we.sessionId, [we]);
  }

  // —— 个人纪录 ——
  // 按累计组数取前 N 个动作：练得最多的动作才是用户真正关心的，
  // 而按最大重量取会全是硬拉和深蹲
  const records = [...workingByExercise.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([exerciseId, list]) => ({ exerciseId, list, rec: computeRecord(list) }))
    // 一个只有自重动作的库，PR 是 0kg —— 那不是纪录，不列
    .filter(({ rec }) => rec.maxWeight > 0)
    .slice(0, AI_CONTEXT_LIMITS.records)
    .map(({ exerciseId, list, rec }) => ({
      exerciseName: idToName.get(exerciseId) ?? '已归档的动作',
      maxWeightKg: rec.maxWeight,
      maxWeightReps: rec.maxWeightSet?.reps ?? 0,
      maxWeightDate: rec.maxWeightSet ? toDateStr(new Date(rec.maxWeightSet.completedAt)) : '',
      bestE1RM: rec.bestE1RM,
      workingSets: list.length,
    }));

  // —— 最近几次训练 ——
  const sessionLog = completed.slice(0, AI_CONTEXT_LIMITS.sessions).map((s) => {
    const ordered = (weBySession.get(s.id) ?? []).slice().sort((a, b) => a.order - b.order);
    const sessionSets = setsBySession.get(s.id) ?? [];
    const byWe = new Map<ID, SetEntry[]>();
    for (const x of sessionSets) {
      const arr = byWe.get(x.workoutExerciseId);
      if (arr) arr.push(x);
      else byWe.set(x.workoutExerciseId, [x]);
    }

    const exercisesOut = ordered
      .map((we) => {
        const xs = (byWe.get(we.id) ?? []).filter((x) => !x.isWarmup);
        // 取最重的一组作为这个动作的代表
        let top: SetEntry | undefined;
        for (const x of xs) if (!top || x.weightKg > top.weightKg) top = x;
        return {
          name: we.exerciseNameSnapshot || (idToName.get(we.exerciseId) ?? '未知动作'),
          setCount: xs.length,
          topWeightKg: top?.weightKg ?? 0,
          topReps: top?.reps ?? 0,
        };
      })
      // 加了但一组都没练的动作不列
      .filter((e) => e.setCount > 0);

    return {
      date: toDateStr(new Date(s.endedAt ?? s.startedAt)),
      title: s.title ?? '',
      exercises: exercisesOut,
    };
  });

  // —— 其他指标 ——
  // 只看已加入每日记录的那些，并且每项只取最近一次 ——
  // 一次化验单四五个数，逐次铺开很快就占满预算
  const typeById = new Map(measureTypes.map((mt) => [mt.id, mt]));
  const cutoff = toDateStr(addDays(new Date(), -AI_CONTEXT_LIMITS.measureDays));
  const seenTypes = new Set<ID>();
  const measureLog: AIContextSnapshot['measures'] = [];
  const recentMeasures = measures.filter((m) => m.date >= cutoff).sort((a, b) => b.date.localeCompare(a.date));

  for (const m of recentMeasures) {
    if (measureLog.length >= AI_CONTEXT_LIMITS.measures) break;
    if (seenTypes.has(m.typeId)) continue;
    const type = typeById.get(m.typeId);
    if (!type || !type.isTracked) continue;
    seenTypes.add(m.typeId);
    measureLog.push({
      label: type.label,
      unit: type.unit,
      decimals: type.decimals,
      date: m.date,
      parts: type.components
        .map((c) => ({
          // 单值指标不显示分项名（它的 label 本来就是空串）
          label: type.components.length > 1 ? c.label : '',
          value: m.values[c.key],
        }))
        .filter((p): p is { label: string; value: number } => typeof p.value === 'number' && Number.isFinite(p.value)),
    });
  }

  // —— 自动计算的指标 ——
  // 值是现算的，不落库。归档的不列：归档就是「不想再看了」，塞进上下文只会
  // 让模型拿一个用户已经放下的数去做建议
  const derivedMetrics: AIContextSnapshot['derivedMetrics'] = [];
  for (const t of measureTypes) {
    if (!t.derived || t.isArchived) continue;
    const source = typeById.get(t.derived.sourceTypeId);
    const computed = computeDerived(t, measures);
    derivedMetrics.push({
      label: t.label,
      unit: t.unit,
      decimals: t.decimals,
      agg: t.derived.agg,
      sourceLabel: source?.label ?? '已删除的指标',
      parts: t.components
        .map((c) => ({
          label: t.components.length > 1 ? c.label : '',
          value: computed.values[c.key],
        }))
        .filter(
          (p): p is { label: string; value: number } =>
            typeof p.value === 'number' && Number.isFinite(p.value),
        ),
      latestSourceDate: computed.latestDate,
      sourceRecordCount: computed.sourceCount,
    });
  }

  // —— 目标 ——
  // 当前值就地算，不共用 GoalsScreen 里的 useMetricReadings —— 那是个 hook，
  // 拿不到这里来用。两边的口径保持一致：口径一散，模型看到的和界面上
  // 显示的就是两个数
  const goalCurrent = (g: Goal): number | null => {
    switch (g.metric) {
      case 'weight':
        return weightRec?.value ?? null;
      case 'body_fat':
        return fatRec?.value ?? null;
      case 'weekly_volume': {
        // 最近一周（可能是进行中的这一周），与目标页取的同一个桶
        const last = buckets[buckets.length - 1];
        return last ? Math.round(last.volume) : null;
      }
      case 'exercise_max_weight':
      case 'exercise_1rm': {
        const list = g.exerciseId ? workingByExercise.get(g.exerciseId) : undefined;
        if (!list || list.length === 0) return null;
        const rec = computeRecord(list);
        if (g.metric === 'exercise_max_weight') return rec.maxWeight > 0 ? rec.maxWeight : null;
        return rec.bestE1RM;
      }
    }
  };

  return {
    today: todayStr(),
    heightCm,
    weight: weightRec,
    bodyFat: fatRec,
    sex,
    ageYears,
    caliper,
    bmi: weightRec && heightCm ? bmi(weightRec.value, heightCm) : null,
    weightDelta28Kg: trend.delta28 ?? null,
    weightPerWeekKg: trend.perWeek ?? null,
    weightLog,
    weeks,
    records,
    sessions: sessionLog,
    measures: measureLog,
    derivedMetrics,
    goals: goals.map((g) => {
      const current = goalCurrent(g);
      return {
        title: g.title,
        metric: g.metric,
        current,
        target: g.targetValue,
        targetDate: g.targetDate,
        startDate: g.startDate,
        direction: g.direction,
        status: g.status,
        achievedAt: g.achievedAt ?? null,
        // 锁存：达标过就是达标过，之后回弹不改这个判断
        achieved:
          g.achievedAt != null ||
          (current !== null && goalAchieved(g.direction, g.targetValue, current)),
        closedAt: g.closedAt ?? null,
        review: g.review ?? null,
      };
    }),
    plans: plans.slice(0, AI_CONTEXT_LIMITS.plans).map((p) => ({
      title: p.title,
      status: p.status,
      role: p.role,
      scheduledFor: p.scheduledFor ?? null,
      items: p.items
        .slice(0, AI_CONTEXT_LIMITS.planItems)
        .map((it) => idToName.get(it.exerciseId) ?? it.exerciseName),
    })),
    totalSessions: completed.length,
  };
}

// ─────────────────────────────────────────────────────────
// 备份 / 恢复
// ─────────────────────────────────────────────────────────

export async function exportBackup(): Promise<BackupFile> {
  const [
    exercises,
    sessions,
    workoutExercises,
    sets,
    bodyMetrics,
    goals,
    measureTypes,
    measures,
    aiThreads,
    aiMessages,
    aiMemories,
    workoutPlans,
  ] = await Promise.all([
    db.exercises.toArray(),
    db.sessions.toArray(),
    db.workoutExercises.toArray(),
    db.sets.toArray(),
    db.bodyMetrics.toArray(),
    db.goals.toArray(),
    db.measureTypes.toArray(),
    db.measures.toArray(),
    db.aiThreads.toArray(),
    db.aiMessages.toArray(),
    db.aiMemories.toArray(),
    db.workoutPlans.toArray(),
  ]);
  return {
    format: 'bbnote-backup',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now(),
    // 导出这一份备份的 app 版本，格式是 `1.3.0`（= 构建期的 package.json version）。
    // 以前这里是写死的字符串加一句「改版本号时记得一起改」—— 现在由 smoke 的
    // 版本守卫钉住，忘了改会红在测试上，不靠人记
    appVersion: APP_VERSION,
    // 软删除的记录也一并导出：否则「删除」这个动作到了新设备上会丢失，
    // 被删的数据会在合并时又冒出来
    data: {
      exercises,
      sessions,
      workoutExercises,
      sets,
      bodyMetrics,
      goals,
      measureTypes,
      measures,
      aiThreads,
      aiMessages,
      aiMemories,
      workoutPlans,
    },
    // ⚠️ 上面**没有 aiProviders**，这是刻意的：备份是一个会被用户存进
    // iCloud Drive、随手分享出去的 JSON，而 API Key 一旦进去就跟着到处跑。
    // 应用里没有任何加密层（IndexedDB 本来就是明文），能守住的只有
    // 「不把它写出去」这一条。代价是换手机后要重填一次地址和 Key，
    // 设置页的文案直说了这件事。AppSettings 本来就不进备份，同一个先例。
  };
}

export interface ImportResult {
  ok: boolean;
  reason?: string;
  counts?: Record<string, number>;
}

/**
 * 导入备份。按 id 合并，冲突以 updatedAt 较新者为准。
 * 这是「合并」不是「覆盖」—— 导入不该让设备上较新的数据被旧备份抹掉。
 */
export async function importBackup(backup: BackupFile): Promise<ImportResult> {
  if (backup?.format !== 'bbnote-backup') {
    return { ok: false, reason: '文件格式不对，不是 bbnote 的备份' };
  }
  if (backup.schemaVersion > SCHEMA_VERSION) {
    return {
      ok: false,
      reason: `备份来自更新的版本（v${backup.schemaVersion}），当前应用只支持到 v${SCHEMA_VERSION}，请先更新应用`,
    };
  }

  const counts: Record<string, number> = {};

  await db.transaction(
    'rw',
    [
      db.exercises,
      db.sessions,
      db.workoutExercises,
      db.sets,
      db.bodyMetrics,
      db.goals,
      db.measureTypes,
      db.measures,
      db.aiThreads,
      db.aiMessages,
      db.aiMemories,
      db.workoutPlans,
    ],
    async () => {
      const tables: [string, { put: (v: never) => Promise<unknown> }, unknown[]][] = [
        ['exercises', db.exercises as never, backup.data.exercises ?? []],
        ['sessions', db.sessions as never, backup.data.sessions ?? []],
        ['workoutExercises', db.workoutExercises as never, backup.data.workoutExercises ?? []],
        ['sets', db.sets as never, backup.data.sets ?? []],
        ['bodyMetrics', db.bodyMetrics as never, backup.data.bodyMetrics ?? []],
        ['goals', db.goals as never, backup.data.goals ?? []],
        // v1 的备份里没有这两项，?? [] 让旧备份照常导入
        ['measureTypes', db.measureTypes as never, backup.data.measureTypes ?? []],
        ['measures', db.measures as never, backup.data.measures ?? []],
        // v3 的对话记录同理：v1/v2 的备份里没有，?? [] 兜住。
        // aiProviders 不在这张表里，也不该被加进来 —— 见 exportBackup
        ['aiThreads', db.aiThreads as never, backup.data.aiThreads ?? []],
        ['aiMessages', db.aiMessages as never, backup.data.aiMessages ?? []],
        // v4 的长期记忆；旧备份没有这一项，?? [] 兜住
        ['aiMemories', db.aiMemories as never, backup.data.aiMemories ?? []],
        // v5 的训练计划；同理，v4 及以前的备份里没有
        ['workoutPlans', db.workoutPlans as never, backup.data.workoutPlans ?? []],
      ];
      for (const [name, table, incoming] of tables) {
        counts[name] = incoming.length;
        for (const record of incoming as { id: ID; updatedAt: Millis }[]) {
          const existing = await (table as unknown as { get: (id: ID) => Promise<{ updatedAt: Millis } | undefined> }).get(record.id);
          if (!existing || (record.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
            try {
              await table.put(record as never);
            } catch (err) {
              // 唯一索引撞车：两台设备同一天各记了同一项指标，两条记录 id 不同
              // 却占着同一个 [typeId+date]（bodyMetrics 的 &date 同理）。
              // 不捕获的话整个导入事务会回滚 —— 所有表一起失败，而调用方是
              // void importBackup(...).then(...)，界面上连个提示都不会有。
              // 逐条跳过这一条，其余的照常导入。
              if ((err as { name?: string }).name === 'ConstraintError') {
                counts[name] = Math.max(0, (counts[name] ?? 1) - 1);
                continue;
              }
              throw err;
            }
          }
        }
      }
    },
  );

  await updateSettings({ lastBackupAt: now() });
  // 导入进来的历史可能已经让某些目标越线。不弹横幅（那不是「刚刚达成」），
  // 但要把达标日补上，否则回顾页写不出「哪天做到的」
  await markGoalAchievements();
  return { ok: true, counts };
}
