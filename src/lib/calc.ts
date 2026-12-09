import {
  MUSCLE_GROUPS,
  type BodyMetric,
  type DateStr,
  type Exercise,
  type Goal,
  type ID,
  type Millis,
  type MuscleGroup,
  type SetEntry,
  type WorkoutSession,
} from '../db/types';
import { seedKeyOf } from '../db/seed';
import { daysBetween, startOfWeek, toDateStr, weekKey } from './date';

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

/**
 * 按 100% 体重计入容量的自重动作（Hevy 口径）。
 *
 * 只认**内置种子动作**的 id：用户自建的「引体向上」不自动算体重 ——
 * 名称可以随便起，按名字匹配迟早把「俯卧撑」也算进去。俯卧撑这类部分自重
 * 动作同样不计，因为实际承担了多少体重取决于姿势，乘全体重是假精确。
 */
export const BODYWEIGHT_VOLUME_SEED_KEYS: readonly string[] = [
  'pullup',
  'chinup',
  'dip',
  'handstand-pushup',
];

/** 这个动作是否按 100% 体重计入容量。是返回 1，否则 0 */
export function bodyweightVolumeFactor(exerciseId: ID): 0 | 1 {
  const key = seedKeyOf(exerciseId);
  return key !== null && BODYWEIGHT_VOLUME_SEED_KEYS.includes(key) ? 1 : 0;
}

/**
 * 某一组该用多少体重。
 *
 * 历史训练不能拿「今天的最新体重」去算 —— 两年前练引体时 75kg，现在 85kg，
 * 把 85kg 乘进那天的次数，等于改写历史。正确的口径是：**那次训练发生时**
 * 最近一次记录的体重。所以这里按组的完成日期去体重时间线上找。
 */
export type BodyweightLookup = (set: SetEntry) => number | null;

/** 各入口可以给一个固定体重（测试、当前一次训练），也可以给按日期查的回调 */
export type BodyweightSource = number | BodyweightLookup | null;

interface WeightPoint {
  date: DateStr;
  kg: number;
}

/** 体重记录按日期升序，去掉没有数值/非正数的行 */
function weightPoints(metrics: BodyMetric[]): WeightPoint[] {
  return metrics
    .filter((m) => typeof m.weightKg === 'number' && m.weightKg > 0)
    .map((m) => ({ date: m.date, kg: m.weightKg! }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** 二分找「日期不晚于 day」的最近一条。DateStr 是 YYYY-MM-DD，字符串序即日期序 */
function latestPointAtOrBefore(points: WeightPoint[], day: DateStr): WeightPoint | null {
  let lo = 0;
  let hi = points.length - 1;
  let best: WeightPoint | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.date <= day) {
      best = points[mid]!;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * 从全部体重记录生成「这一组做的时候，最新体重是多少」。
 *
 * 复杂度是每组一次二分（O(log n)）。体重记录是几十到几百条的量级，几万组
 * 也算得动，不需要把容量落库 —— 存下来反而会在补记体重后变成一份过期的旧数。
 */
export function bodyweightLookup(metrics: BodyMetric[]): BodyweightLookup {
  const points = weightPoints(metrics);
  return (s) =>
    latestPointAtOrBefore(points, toDateStr(new Date(s.completedAt)))?.kg ?? null;
}

function bodyweightForSet(s: SetEntry, source: BodyweightSource): number {
  if (source === null) return 0;
  if (bodyweightVolumeFactor(s.exerciseId) !== 1) return 0;
  const kg = typeof source === 'number' ? source : source(s);
  return kg !== null && kg > 0 ? kg : 0;
}

/** 单组容量 =（负重 + 体重）× 次数。自重动作（weightKg 为 0）默认结果为 0 */
export function setVolume(s: SetEntry, bodyweight: BodyweightSource = null): number {
  return ((s.weightKg ?? 0) + bodyweightForSet(s, bodyweight)) * (s.reps ?? 0);
}

/** 只统计非热身组 —— 热身组是准备工作，不是训练刺激 */
export function workingSets(sets: SetEntry[]): SetEntry[] {
  return sets.filter((s) => !s.isWarmup);
}

/**
 * 组的排列顺序：先按完成时间，同一毫秒的按组序。
 *
 * 只比完成时间的话，同一毫秒内记下的两组谁在前是随机的 —— 取决于库里返回的顺序，
 * 而主键是随机 UUID。记录页和 repo 各自排一遍，两边的顺序就会悄悄分叉；
 * 所以这个比较器只此一份，谁要排序都拿它。
 */
export function bySetOrder(a: SetEntry, b: SetEntry): number {
  return a.completedAt - b.completedAt || a.setIndex - b.setIndex;
}

export function totalVolume(
  sets: SetEntry[],
  bodyweight: BodyweightSource = null,
): number {
  return workingSets(sets).reduce((sum, s) => sum + setVolume(s, bodyweight), 0);
}

export interface LatestBodyweight {
  kg: number;
  date: DateStr;
}

/** 最新一次有数值的体重。没有记录返回 null */
export function latestBodyweightOf(metrics: BodyMetric[]): LatestBodyweight | null {
  let latest: LatestBodyweight | null = null;
  for (const m of metrics) {
    const kg = m.weightKg;
    if (typeof kg !== 'number' || !(kg > 0)) continue;
    if (!latest || m.date > latest.date) latest = { kg, date: m.date };
  }
  return latest;
}

/** 体重多久没更新就该提醒一次。太久以前的体重估当前自重容量，误差会肉眼可见 */
export const BODYWEIGHT_STALE_DAYS = 10;

/**
 * 自重容量估算的提醒文案。不该提醒时返回 null。
 *
 * 只在「这批组里真的有按体重计容量的动作」时才说 —— 一句和当前数据无关的
 * 「该称体重了」，在用户刚练完深蹲时只会被当成噪音。
 *
 * 过期与否按**每组自己的训练日**判断：历史训练用的是那天之前最后一次体重，
 * 今天称没称重不影响两年前那组引体。一周里多组时取最旧的那条来提醒。
 */
export function bodyweightEstimateWarning(
  sets: SetEntry[],
  metrics: BodyMetric[],
): string | null {
  const points = weightPoints(metrics);
  let worst: { days: number; kg: number } | null = null;
  let missing = false;

  for (const s of workingSets(sets)) {
    if (bodyweightVolumeFactor(s.exerciseId) !== 1) continue;
    const day = toDateStr(new Date(s.completedAt));
    const at = latestPointAtOrBefore(points, day);
    if (!at) {
      missing = true;
      continue;
    }
    const days = daysBetween(at.date, day);
    if (!worst || days > worst.days) worst = { days, kg: at.kg };
  }

  if (worst && worst.days > BODYWEIGHT_STALE_DAYS) {
    return `训练时最新的一次体重是 ${worst.days} 天前记录的（${worst.kg}kg）。引体、反手引体、双杠臂屈伸、倒立撑按它估算容量，可能有偏差 —— 建议更新一下体重。`;
  }
  if (missing) {
    return '训练时还没有记录体重，引体、双杠臂屈伸这类自重动作的容量按 0 计 —— 记一次体重就能算进去。';
  }
  return null;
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
  /** 体重来源：固定值或按组的训练日查历史体重 */
  bodyweight: BodyweightSource = null,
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
    bucket.volume += setVolume(s, bodyweight);
    bucket.setCount += 1;
    const m = muscleOf(s.exerciseId);
    if (m) bucket.byMuscle[m] = (bucket.byMuscle[m] ?? 0) + 1;
  }
  return buckets;
}

/**
 * 按周统计训练**次数**，键是 `weekKey`（那一周的周一日期）。
 *
 * `weeklyBuckets` 只管组和容量，不知道「几次训练」；训练量摘要和统计页都要
 * 这个数，各写一遍就会出现「摘要说这周 3 次、图表那周 4 次」这种自相矛盾。
 *
 * 只算 `status === 'completed'`：正在练的那次还没结束，`discarded` 是用户自己
 * 放弃的，都不该记成练过。
 */
export function sessionsPerWeek(sessions: WorkoutSession[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of sessions) {
    if (s.status !== 'completed') continue;
    const k = weekKey(new Date(s.startedAt));
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}

// ─────────────────────────────────────────────────────────
// 兼练肌群计权
// ─────────────────────────────────────────────────────────

/**
 * 兼练肌群算几组。
 *
 * 这个数字是权衡出来的，两个极端都不行：
 * - 算 0：只练卧推的人会看到胸深蓝、肩和手臂是灰的 —— 和动作选择器刚告诉他的
 *   「卧推兼练三头」自相矛盾。
 * - 算 1：硬拉会把腿和背同时点满，看上去像那天练了两个部位。
 *
 * 0.5 = 「半组」，粗到能心算，也够让「练了但没专门练」和「完全没碰」在图上分开。
 */
export const SECONDARY_MUSCLE_WEIGHT = 0.5;

export interface MuscleWeight {
  muscle: MuscleGroup;
  /** 1 = 主肌群，SECONDARY_MUSCLE_WEIGHT = 兼练 */
  weight: number;
}

/**
 * 建一个「动作 id → 它练到哪些肌群、各算多少」的查表函数。
 *
 * 返回闭包而不是 Map，是为了让 `weeklyBuckets` 的 `muscleOf` 参数那种
 * `(id) => ...` 形状和新代码共用同一份判定 —— 「这个动作练到什么」这个问题的
 * 答案必须只有一处，否则热力图和 AI 摘要会逐年漂移成两个说法。
 *
 * 必须去重：动作的兼练里如果又写了一遍主肌群（用户手滑，或种子数据如此），
 * 不去重就会让一组算成 1.5 组，凭空多出 50% 的训练量。
 */
export function muscleWeightsOf(
  exercises: Exercise[],
  secondaryWeight = SECONDARY_MUSCLE_WEIGHT,
): (exerciseId: ID) => MuscleWeight[] | undefined {
  const table = new Map<ID, MuscleWeight[]>();
  for (const e of exercises) {
    const out: MuscleWeight[] = [{ muscle: e.muscleGroup, weight: 1 }];
    const seen = new Set<MuscleGroup>([e.muscleGroup]);
    for (const m of e.secondaryMuscles ?? []) {
      if (seen.has(m)) continue;
      seen.add(m);
      out.push({ muscle: m, weight: secondaryWeight });
    }
    table.set(e.id, out);
  }
  // 查不到 = 动作已被删除（或调用方没把归档的算进来）。调用方必须把这个情况
  // 和「练的是有氧」区分开 —— 见 MuscleLoadWindow.unattributedSets
  return (id) => table.get(id);
}

// ─────────────────────────────────────────────────────────
// 窗口内的部位负载
// ─────────────────────────────────────────────────────────

export interface MuscleLoad {
  muscle: MuscleGroup;
  /** 把它当主肌群练的组数，整数 */
  primarySets: number;
  /** 含兼练计权的组数，可能是小数 */
  sets: number;
  /** 主肌群的容量小计 */
  primaryVolume: number;
  /** 含兼练计权的容量小计 */
  volume: number;
}

export interface MuscleLoadWindow {
  from: Date;
  /** 开区间端点，见 date.ts 的 recentDayRange */
  to: Date;
  days: number;
  /** days / 7，用来把窗口内的量折算成「每周」。可以是小数 */
  weeks: number;
  /** **恒有 9 项**，顺序同 MUSCLE_GROUPS。图和表都靠这一点对齐 */
  byMuscle: MuscleLoad[];
  /** 窗口内的原始组数（非热身）。0 表示这段时间真的没练 */
  setCount: number;
  /** 各肌群 sets 之和，是**加权**组数：主 1 + 兼 0.5，别当成原始组数用 */
  totalSets: number;
  /**
   * 各肌群 volume 之和，是**加权**容量：一次卧推会把 500kg 记进胸、250kg 记进肩。
   *
   * 一组算进两个肌群是刻意的，所以这个数**大于**举起来的重量 —— 它是「各部位
   * 分摊到多少负荷」，只在部位之间做占比时分母才有意义。要「这次练了多重」
   * 请用下面的 `tonnage`。
   */
  totalVolume: number;
  /**
   * 窗口内的原始训练量：Σ 重量 × 次数，不含兼练加权。
   *
   * 和 `totalVolume(sets)`、柱状图的每根柱子是**同一个口径**，也就是训练记录页
   * 「本次总容量」和训练页「本周容量」一直在用的那个。同一屏上出现两个都叫
   * 「总容量」的数字，用户只会以为哪里算错了。
   */
  tonnage: number;
  /** 动作已被删除、无法归到任何肌群的组数 */
  unattributedSets: number;
}

/**
 * 聚合某个时间窗内的部位负载。
 *
 * 为什么不扩展 `weeklyBuckets`：它的 `byMuscle` 被文档和 `getAIContextSnapshot`
 * 钉死为「组数不是容量」，往里塞容量就是破坏既有数据结构；而且它按周起点分桶，
 * 算不出「窗口内的周均速率」。两者共用 `muscleWeightsOf` 这个回调，
 * 保证对「这个动作练到什么」答案一致。
 *
 * 热身组一律走 `workingSets()`，不在任何地方就地重写 `filter(s => !s.isWarmup)`。
 */
export function muscleLoadWindow(
  sets: SetEntry[],
  from: Date,
  to: Date,
  muscleWeights: (exerciseId: ID) => MuscleWeight[] | undefined = () => undefined,
  /** 体重来源：固定值或按组的训练日查历史体重 */
  bodyweight: BodyweightSource = null,
): MuscleLoadWindow {
  const byMuscle = new Map<MuscleGroup, MuscleLoad>(
    MUSCLE_GROUPS.map((m) => [
      m,
      { muscle: m, primarySets: 0, sets: 0, primaryVolume: 0, volume: 0 },
    ]),
  );

  const window: MuscleLoadWindow = {
    from,
    to,
    days: Math.max(0, Math.round((to.getTime() - from.getTime()) / 86_400_000)),
    weeks: 0,
    byMuscle: [],
    setCount: 0,
    totalSets: 0,
    totalVolume: 0,
    tonnage: 0,
    unattributedSets: 0,
  };
  window.weeks = window.days / 7;

  const fromMs = from.getTime();
  const toMs = to.getTime();

  for (const s of workingSets(sets)) {
    if (!(s.completedAt >= fromMs && s.completedAt < toMs)) continue;
    window.setCount += 1;

    const vol = setVolume(s, bodyweight);
    // 先记原始量再判能不能归类：动作被删掉的组仍然是人真举起来的重量，
    // 算「练了多重」时必须算进去（只是不知道该记到哪个部位上）
    window.tonnage += vol;

    const weights = muscleWeights(s.exerciseId);
    if (!weights || weights.length === 0) {
      window.unattributedSets += 1;
      continue;
    }
    for (const { muscle, weight } of weights) {
      const row = byMuscle.get(muscle);
      // 理论上去重之后不会重复，但 Map 查找失败也不能静默跳过 ——
      // 那是「肌群表加了一项、MUSCLE_GROUPS 忘了加」的症状
      if (!row) continue;
      row.sets += weight;
      row.volume += vol * weight;
      if (weight === 1) {
        row.primarySets += 1;
        row.primaryVolume += vol;
      }
    }
  }

  window.byMuscle = MUSCLE_GROUPS.map((m) => byMuscle.get(m)!);
  window.totalSets = window.byMuscle.reduce((sum, r) => sum + r.sets, 0);
  window.totalVolume = window.byMuscle.reduce((sum, r) => sum + r.volume, 0);
  return window;
}

// ─────────────────────────────────────────────────────────
// 部位强度色阶
// ─────────────────────────────────────────────────────────

/**
 * 每个肌群每周多少组算「练够了」。
 *
 * 10–20 不是拍脑袋：进步页一直把这个区间写给用户看（「每个部位每周 10–20 组」），
 * 热力图必须编码同一组边界 —— 图说「偏少」而文字说「达标」是最难被发现的 bug，
 * 因为两个数字分别看都合理。
 */
export const WEEKLY_SET_BAND = { low: 10, high: 20 } as const;

/**
 * 「接近达标」的下界，取达标下限的一半。
 *
 * 由 band 推导而不是写死 5：有人调整达标区间时，「接近」应该跟着动。
 */
export const APPROACH_RATIO = 0.5;

export type MuscleIntensityLevel = 'none' | 'low' | 'near' | 'in' | 'over';

/**
 * 档位对应的说法。**判定和说法放在一起**，颜色留在 `bodyData`（那是画图的事）。
 *
 * 统计页现在是纯文字表，人体图推到下个版本 —— 但「达标 / 不足」这套词是
 * 区间的含义，不是图的装饰，所以它的家在 calc 这边，图回来了也不用搬家。
 */
export const MUSCLE_LEVEL_LABEL: Record<MuscleIntensityLevel, string> = {
  none: '未练到',
  low: '不足',
  near: '接近达标',
  in: '达标',
  over: '偏多',
};

export interface MuscleIntensity {
  muscle: MuscleGroup;
  level: MuscleIntensityLevel;
  /** 窗口内的加权组数折算成每周 */
  setsPerWeek: number;
  sets: number;
}

/**
 * 把负载折算成每周速率并分档。
 *
 * **恒返回 9 个肌群**：图和表的行数对不上，用户会以为漏了。没练到的肌群返回
 * level `'none'`，由界面画成「未练到」色而不是留白 —— 留白和「这块没画」
 * 分不出来。
 *
 * 分母是整个窗口长度，不是「有训练的天数」。问的是「这段时间平均每周练多少」，
 * 只在窗口的一小段里猛练然后停掉，周均就应该掉下来。
 */
export function muscleIntensity(
  load: MuscleLoadWindow,
  band: { low: number; high: number } = WEEKLY_SET_BAND,
): MuscleIntensity[] {
  const approachFrom = band.low * APPROACH_RATIO;
  return load.byMuscle.map((row) => {
    const setsPerWeek = load.weeks > 0 ? row.sets / load.weeks : row.sets;
    let level: MuscleIntensityLevel;
    if (row.sets <= 0) level = 'none';
    else if (setsPerWeek < approachFrom) level = 'low';
    else if (setsPerWeek < band.low) level = 'near';
    else if (setsPerWeek <= band.high) level = 'in';
    else level = 'over';
    return { muscle: row.muscle, level, setsPerWeek, sets: row.sets };
  });
}

// ─────────────────────────────────────────────────────────
// 训练时间
// ─────────────────────────────────────────────────────────

export interface TimeTotals {
  /** 窗口内的已完成训练次数 */
  sessionCount: number;
  /** 有有效时长的次数，avgMs 的分母 */
  timedCount: number;
  /** 总时长（毫秒） */
  totalMs: number;
  /** 平均时长，无有效样本时为 **null 不是 0**（界面渲染成「—」） */
  avgMs: number | null;
}

/**
 * 某个时间窗内的训练时间合计。
 *
 * 三条口径，每一条都是为了不给出一个偏低的假数字：
 * - **按 `startedAt` 归属窗口**，不是 `endedAt`。跨午夜的一次训练只能落进一周，
 *   否则同一场训练会在两周里各算一次。
 * - **只算 `status === 'completed'`**。`in_progress` 是正在练的那次，
 *   把它算进平均时长会拖低整个数字；`discarded` 是用户主动放弃的，
 *   更不该当成训练量。
 * - **`endedAt < startedAt` 的脏数据只计次数、不计时长**。一条坏行相加
 *   能把平均时长拖成负数。它仍然计进 `sessionCount`，因为训练确实发生了 ——
 *   日历上那天有记录，计数却说没有，两个页面会互相矛盾。
 */
export function sessionTimeTotals(
  sessions: WorkoutSession[],
  from: Date,
  to: Date,
): TimeTotals {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  let sessionCount = 0;
  let timedCount = 0;
  let totalMs = 0;

  for (const s of sessions) {
    if (s.status !== 'completed') continue;
    if (!(s.startedAt >= fromMs && s.startedAt < toMs)) continue;
    sessionCount += 1;
    const end = s.endedAt;
    if (typeof end !== 'number' || !Number.isFinite(end)) continue;
    const span = end - s.startedAt;
    if (span <= 0) continue;
    timedCount += 1;
    totalMs += span;
  }

  return {
    sessionCount,
    timedCount,
    totalMs,
    avgMs: timedCount === 0 ? null : totalMs / timedCount,
  };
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
  /** 力量 PB。和 isWeightPR 相互独立 —— 一组可以只占其中一个，也可以两个都占 */
  isStrengthPR: boolean;
  /** 突破前的旧纪录，用于文案「超过之前的 100kg」 */
  prevMaxWeight: number;
  /** 之前最好的估算 1RM。这是会被展示的显示口径，因此封顶在 12 次 */
  prevBestE1RM: number | null;
}

/**
 * 排「谁更重」的键：先比重量，重量相同时比次数。
 *
 * 重量相同时把次数拉进来做加时赛，是为了让 70kg×13 和 70kg×12 分得出胜负。
 * 少了这一位，两组会互相判平，谁都拿不到徽标 —— 用户加了一组 70kg×12，
 * 前面那组 70kg×13 的「重量PB」反而消失了。
 */
function weightRankKey(s: SetEntry): readonly number[] {
  return [s.weightKg, s.reps];
}

/**
 * 排「谁更强」的键：估算 1RM 封顶在 12 次，再拿重量、次数做加时赛。
 *
 * 为什么不直接用 estimate1RM：它在 12 次以上返回 null（那个数字会被展示，
 * 公式在该区间失真，宁可不说）。但 null 没法参与排序 —— 70kg×13 同重量、
 * 比 70kg×12 多做一次，显然不弱，却因为 null 被判成「不是力量纪录」，
 * 徽标就没了。
 *
 * 为什么不干脆把上限拿掉、一路算到 40 次：公式在高次数区会高估，
 * 20kg×40 算出来 46.7，会盖过 45kg×1 的 45 —— 随手练的高次数组把真正的大重量
 * 从力量纪录上挤下去。封顶之后，超过 12 次的部分不抬分、只做加时赛：
 * 既不凭失真公式抢纪录，也不像 null 那样把 13 次直接判死。
 */
function strengthRankKey(s: SetEntry): readonly number[] {
  return [estimate1RM(s.weightKg, Math.min(s.reps, 12)) ?? 0, s.weightKg, s.reps];
}

/**
 * a 是否「不弱于」b —— 逐位比排序键，遇到第一个不同的位就分胜负。
 *
 * 键完全相同时（同重量同次数，也就是同一组成绩）**先做到的算纪录持有者**。
 * 这一条是「追平纪录不算破纪录」的落点：后做的那组判给自己「不算」，
 * 而先做的那组不会因为后面又来一组一样的就把徽标丢掉。
 */
function atLeastAsStrong(
  a: SetEntry,
  b: SetEntry,
  key: (s: SetEntry) => readonly number[],
): boolean {
  const ka = key(a);
  const kb = key(b);
  for (let i = 0; i < ka.length; i++) {
    const x = ka[i] ?? 0;
    const y = kb[i] ?? 0;
    if (x !== y) return x > y;
  }
  if (a.completedAt !== b.completedAt) return a.completedAt < b.completedAt;
  return a.setIndex < b.setIndex;
}

/**
 * 判断某一组是否破了纪录。这是记录界面即时反馈的依据。
 *
 * 判据是「**没有别的组不弱于你**」，而不是「你比别的组都强」。两者只差一个等号，
 * 但这个等号在平手时就是全部差别：认前者，追平纪录的那一组不算破纪录，
 * 先达成的那一组保住徽标；认后者，平手的两组会互相判负，谁都没有徽标。
 *
 * 必须有别的组才有「破纪录」可言 —— 第一次练某个动作不算破纪录，
 * 否则新人每个动作的第一组都会弹 PR，反馈就失去意义了。
 */
export function detectPR(candidate: SetEntry, history: SetEntry[]): PRVerdict {
  // 候选组自己排除在外，别人是不是也把它传进来了都不影响结果
  const others = history.filter(
    (s) => s.id !== candidate.id && !s.isWarmup && s.weightKg > 0,
  );
  const prior = computeRecord(others);

  const verdict: PRVerdict = {
    isWeightPR: false,
    isStrengthPR: false,
    prevMaxWeight: prior.maxWeight,
    prevBestE1RM: prior.bestE1RM,
  };

  if (others.length === 0 || candidate.isWarmup || !(candidate.weightKg > 0)) return verdict;

  verdict.isWeightPR = !others.some((o) => atLeastAsStrong(o, candidate, weightRankKey));
  verdict.isStrengthPR = !others.some((o) => atLeastAsStrong(o, candidate, strengthRankKey));
  return verdict;
}

/** 某动作历史最大重量，用于记录界面的 PB 徽标 */
export function exerciseMaxWeight(sets: SetEntry[]): number {
  return computeRecord(sets).maxWeight;
}

export interface ExerciseRecordSummary {
  exerciseId: ID;
  maxWeight: number;
  maxWeightSet?: SetEntry;
  bestE1RM: number | null;
  bestE1RMSet?: SetEntry;
  /** 该动作历史总组数（非热身）。用来区分「从没练过」和「练过但都是自重」 */
  setCount: number;
}

/**
 * 按给定顺序汇总若干动作的 PR。
 *
 * **看全部历史，不看时间窗。** 「我能举起多少」和「我最近在练什么」是两个问题：
 * 上个月推了 100kg，这个月没推，最大重量依然是 100kg —— 套上 4 周窗口
 * 会让这个数字掉下去，而它衡量的从来不是最近的状态。
 *
 * **包含没有数据的动作。** 用户刚把「杠铃硬拉」加进跟踪列表，看到卡片是空的
 * 会怀疑功能坏了；显示「暂无记录」才是诚实的。所以这里不 filter，由调用方
 * 用 `setCount === 0` 决定文案。
 */
export function summarizeRecords(sets: SetEntry[], exerciseIds: ID[]): ExerciseRecordSummary[] {
  const byExercise = new Map<ID, SetEntry[]>();
  for (const s of sets) {
    const list = byExercise.get(s.exerciseId);
    if (list) list.push(s);
    else byExercise.set(s.exerciseId, [s]);
  }

  return exerciseIds.map((exerciseId) => {
    const own = byExercise.get(exerciseId) ?? [];
    const rec = computeRecord(own);
    return {
      exerciseId,
      maxWeight: rec.maxWeight,
      maxWeightSet: rec.maxWeightSet,
      bestE1RM: rec.bestE1RM,
      bestE1RMSet: rec.bestE1RMSet,
      setCount: workingSets(own).length,
    };
  });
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
  /**
   * 是否已达成。**只看当前值**；要「达成后不再变回进行中」的锁存语义，
   * 用 `lib/goalLifecycle.ts` 的 `goalProgressWithLatch`
   */
  achieved: boolean;
  /** 达成那天。只有锁存版会填，这里恒为 null */
  achievedDate: DateStr | null;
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

  return { current, ratio, remaining, achieved, achievedDate: null, projectedDate };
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

// ─────────────────────────────────────────────────────────
// 训练时长：忘了点「完成」的处理
// ─────────────────────────────────────────────────────────

/** 最后一组之后超过这么久还挂着，就当成「忘了点完成」。两小时内的空档照常算 */
export const FORGOTTEN_SESSION_GAP_MS = 2 * 60 * 60 * 1000;

/** 一次训练里最后一次活动（最后一组完成）的时刻。一组都没有时为 null */
export function lastActivityAt(sets: Pick<SetEntry, 'completedAt'>[]): Millis | null {
  if (sets.length === 0) return null;
  let max = sets[0]!.completedAt;
  for (const s of sets) if (s.completedAt > max) max = s.completedAt;
  return max;
}

/**
 * 点「完成」时该写进 `endedAt` 的时刻。
 *
 * 正常情况就是当下。但用户练完忘了点「完成」、第二天早上才补点的时候，
 * 把隔夜的空档算进训练时长会得到 15 小时这种数字，平均时长、运动时间全被
 * 拖坏。最后一组之后超过 `FORGOTTEN_SESSION_GAP_MS` 没动静，就按最后一组
 * 的完成时刻结束；训练中途的长休息（没超过阈值）仍然照实算。
 */
export function sessionEndAt(
  startedAt: Millis,
  lastActivity: Millis | null,
  at: Millis = Date.now(),
): Millis {
  if (lastActivity !== null && at - lastActivity > FORGOTTEN_SESSION_GAP_MS) {
    return Math.max(lastActivity, startedAt);
  }
  return at;
}

/**
 * 已结束的训练里，结束时间比最后一组多出来的空档。只有超过阈值才返回，
 * 否则 `null` —— 界面据此决定要不要给「按最后一组修正」的入口。
 */
export function forgottenSessionGap(
  endedAt: Millis | null | undefined,
  lastActivity: Millis | null,
): Millis | null {
  if (!endedAt || lastActivity === null) return null;
  const gap = endedAt - lastActivity;
  return gap > FORGOTTEN_SESSION_GAP_MS ? gap : null;
}

// ─────────────────────────────────────────────────────────
// 训练计划达标
// ─────────────────────────────────────────────────────────

/** 计划给一个动作定的目标。字段全空 = 只加载动作，不做任何检查 */
export interface PlanTarget {
  targetSets?: number | null;
  targetReps?: number | null;
  targetWeightKg?: number | null;
  targetRir?: number | null;
}

/**
 * 一组算不算完成目标的一部分：次数和重量各自「不低于目标」。
 * 没定那一项就不限制那一项。
 *
 * 热身组不算 —— 它本来就不该拿来充工作组数。
 */
export function setMeetsPlanTarget(set: SetEntry, target: PlanTarget): boolean {
  if (set.isWarmup) return false;
  if (target.targetReps != null && set.reps < target.targetReps) return false;
  if (target.targetWeightKg != null && set.weightKg < target.targetWeightKg) return false;
  return true;
}

export interface PlanProgress {
  /** 这个动作有没有目标（组数/次数/重量任一） */
  hasTarget: boolean;
  /** 计划容量 = 组数 × 次数 × 重量；任一项没定就是 null，不猜 */
  targetVolume: number | null;
  /** 达到次数/重量要求的非热身组数 */
  doneSets: number;
  /** 一共练了几组非热身组（含没达标的那几组） */
  workingSetCount: number;
  /** 实际容量（非热身组） */
  volume: number;
  /** 做满目标组数且每组都达标 */
  achieved: boolean;
}

export function planProgress(
  target: PlanTarget,
  sets: SetEntry[],
  bodyweight: BodyweightSource = null,
): PlanProgress {
  const working = workingSets(sets);
  let doneSets = 0;
  let volume = 0;
  for (const s of working) {
    if (setMeetsPlanTarget(s, target)) doneSets += 1;
    volume += setVolume(s, bodyweight);
  }

  const hasTarget =
    target.targetSets != null || target.targetReps != null || target.targetWeightKg != null;
  const targetVolume =
    target.targetSets != null && target.targetReps != null && target.targetWeightKg != null
      ? target.targetSets * target.targetReps * target.targetWeightKg
      : null;

  return {
    hasTarget,
    targetVolume,
    doneSets,
    workingSetCount: working.length,
    volume: roundTo(volume, 0),
    achieved: target.targetSets != null && doneSets >= target.targetSets,
  };
}

export interface PlanSessionSummary {
  /** 带目标的动作数 */
  targetExercises: number;
  achievedExercises: number;
  /** 计划总容量；一个能算的都没有时为 null */
  targetVolume: number | null;
  /** 整次训练的实际容量（所有动作的非热身组） */
  volume: number;
}

/**
 * 练完后的计划总结。只看非热身组，口径和动作卡上的进度完全一致。
 * `rows` 要传整次训练的全部动作（不只是带目标的），实际容量才完整。
 */
export function planSessionSummary(
  rows: { target: PlanTarget; sets: SetEntry[]; bodyweight?: BodyweightSource }[],
): PlanSessionSummary {
  let targetExercises = 0;
  let achievedExercises = 0;
  let targetVolume: number | null = null;
  let volume = 0;

  for (const row of rows) {
    const p = planProgress(row.target, row.sets, row.bodyweight ?? null);
    volume += p.volume;
    if (!p.hasTarget) continue;
    targetExercises += 1;
    if (p.achieved) achievedExercises += 1;
    if (p.targetVolume != null) targetVolume = (targetVolume ?? 0) + p.targetVolume;
  }

  return { targetExercises, achievedExercises, targetVolume, volume: roundTo(volume, 0) };
}
