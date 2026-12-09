import type {
  MetricType,
  PlanItem,
  PlanSetTarget,
  SetEntry,
  WorkoutExercise,
} from '../db/types';
import {
  bySetOrder,
  roundTo,
  setVolume,
  workingSets,
  type BodyweightSource,
} from './calc';

/**
 * 逐组计划目标的读取、展示与达标判定。
 *
 * 为什么单独一个文件：计划目标有三代形状 ——
 * 1. 1.16 之前的单值 `targetSets/targetReps/targetWeightKg/targetRir`
 * 2. 1.17 起的逐组 `targets` / `targetPlan`
 * 3. 两者混用（旧计划没编辑过，新训练却有逐组快照）
 *
 * 界面只该看「一组一组的目标」，不该到处判断 `targets` 在不在、要不要
 * 拿标量合成。所有那套判断收在这里，IO 层（repo）和 UI 层共用。
 */

/** 最多展开多少组，防止一条脏数据把界面撑爆 */
const MAX_SYNTHESIZED_ROWS = 50;

/** 计划里的一行目标。空对象 `{}` = 只要求完成这一组 */
export function normalizeTargetRow(raw: PlanSetTarget): PlanSetTarget {
  const row: PlanSetTarget = {};
  if (raw.reps != null && Number.isFinite(raw.reps) && raw.reps > 0) row.reps = raw.reps;
  // 重量 0 是合法的：自重动作
  if (raw.weightKg != null && Number.isFinite(raw.weightKg) && raw.weightKg >= 0) {
    row.weightKg = raw.weightKg;
  }
  if (raw.durationSec != null && Number.isFinite(raw.durationSec) && raw.durationSec > 0) {
    row.durationSec = raw.durationSec;
  }
  // RIR 0 是合法的：力竭
  if (raw.rir != null && Number.isFinite(raw.rir) && raw.rir >= 0) row.rir = raw.rir;
  if (raw.note?.trim()) row.note = raw.note.trim();
  return row;
}

/** 空行 = 只要求「做完这一组」，它本身是有效信息（计划说做 3 组） */
export function isBlankTargetRow(t: PlanSetTarget): boolean {
  return (
    t.reps == null &&
    t.weightKg == null &&
    t.durationSec == null &&
    t.rir == null &&
    !t.note
  );
}

type ScalarTargets = Pick<
  PlanItem,
  'targetSets' | 'targetReps' | 'targetWeightKg' | 'targetRir'
>;

/**
 * 把旧版单值目标铺成 N 行。`targetSets` 为空时返回 null 而不是铺 1 行 ——
 * 旧语义里没有组数就没有「做满几组算达标」这回事，铺成 1 行会让「只做一组」
 * 突然变成已达标，那是行为倒退。
 */
function synthesize(scalars: ScalarTargets): PlanSetTarget[] | null {
  if (scalars.targetSets == null || !Number.isFinite(scalars.targetSets)) return null;
  const count = Math.min(MAX_SYNTHESIZED_ROWS, Math.max(1, Math.floor(scalars.targetSets)));
  const row: PlanSetTarget = {};
  if (scalars.targetReps != null) row.reps = scalars.targetReps;
  if (scalars.targetWeightKg != null) row.weightKg = scalars.targetWeightKg;
  if (scalars.targetRir != null) row.rir = scalars.targetRir;
  return Array.from({ length: count }, () => ({ ...row }));
}

/** 计划条目的逐组目标；没有就按旧标量合成；再没有就是 null（只加载动作） */
export function planTargetsOfItem(item: Pick<PlanItem, 'targets'> & ScalarTargets): PlanSetTarget[] | null {
  if (item.targets && item.targets.length > 0) return item.targets.map((t) => ({ ...t }));
  return synthesize(item);
}

/** 训练动作上的逐组目标快照；旧数据同样按标量合成 */
export function planTargetsOfExercise(
  we: Pick<WorkoutExercise, 'targetPlan'> & ScalarTargets,
): PlanSetTarget[] | null {
  if (we.targetPlan && we.targetPlan.length > 0) return we.targetPlan.map((t) => ({ ...t }));
  return synthesize(we);
}

/**
 * 从逐组目标派生旧版标量摘要。
 *
 * - `targetSets` 永远是行数
 * - 次数/重量/RIR 只有**每一行都写了且完全相同**才写；不一样就留空，
 *   否则旧逻辑会拿一个单值去要求所有组（例如 100/100/95 会被要求全 95）
 *
 * 写进库里的计划同时保留 targets 和这组标量：新界面看 targets，
 * 旧读法（AI 读工具、老备份、还没改到的调用点）看标量。
 */
export function deriveTargetScalars(targets: PlanSetTarget[]): {
  targetSets: number;
} & Pick<PlanItem, 'targetReps' | 'targetWeightKg' | 'targetRir'> {
  const out: { targetSets: number } & Pick<
    PlanItem,
    'targetReps' | 'targetWeightKg' | 'targetRir'
  > = { targetSets: targets.length };
  const uniform = (key: 'reps' | 'weightKg' | 'rir'): number | null => {
    if (targets.length === 0) return null;
    const first = targets[0]?.[key];
    if (first == null) return null;
    return targets.every((t) => t[key] === first) ? first : null;
  };
  const reps = uniform('reps');
  const weight = uniform('weightKg');
  const rir = uniform('rir');
  if (reps != null) out.targetReps = reps;
  if (weight != null) out.targetWeightKg = weight;
  if (rir != null) out.targetRir = rir;
  return out;
}

// ─────────────────────────────────────────────────────────
// 展示
// ─────────────────────────────────────────────────────────

/** 记录方式决定哪些字段是「这一行要说的话」，避免把 reps 目标显示在计时动作上 */
function fieldsFor(metricType: MetricType | undefined): {
  reps: boolean;
  weight: boolean;
  duration: boolean;
} {
  switch (metricType) {
    case 'weight_reps':
      return { reps: true, weight: true, duration: false };
    case 'reps_only':
      return { reps: true, weight: false, duration: false };
    case 'weight_time':
      return { reps: false, weight: true, duration: true };
    case 'time':
      return { reps: false, weight: false, duration: true };
    default:
      // 动作被删了 / 调用方没传：有什么显示什么
      return { reps: true, weight: true, duration: true };
  }
}

/** 「100kg × 5」「30 秒」「8 次」「RIR 2」 */
export function planSetTargetText(t: PlanSetTarget, metricType?: MetricType): string {
  const f = fieldsFor(metricType);
  const parts: string[] = [];
  const weight = f.weight && t.weightKg != null ? t.weightKg : null;
  const reps = f.reps && t.reps != null ? t.reps : null;
  const duration = f.duration && t.durationSec != null ? t.durationSec : null;

  if (weight != null && weight > 0) {
    if (reps != null) parts.push(`${weight}kg × ${reps}`);
    else if (duration != null) parts.push(`${weight}kg × ${duration} 秒`);
    else parts.push(`${weight}kg`);
  } else if (reps != null && duration != null) {
    parts.push(`${reps} 次 · ${duration} 秒`);
  } else if (reps != null) {
    parts.push(`${reps} 次`);
  } else if (duration != null) {
    parts.push(`${duration} 秒`);
  }
  if (f.weight && t.rir != null) parts.push(`RIR ${t.rir}`);
  return parts.join(' · ');
}

/** 实际一组的摘要；和目标用同一套字段口径，才能并排比较 */
export function planSetActualText(
  s: Pick<SetEntry, 'weightKg' | 'reps' | 'durationSec'>,
  metricType?: MetricType,
): string {
  const t: PlanSetTarget = { reps: s.reps, weightKg: s.weightKg };
  if (s.durationSec != null) t.durationSec = s.durationSec;
  return planSetTargetText(t, metricType);
}

/**
 * 整个动作的目标摘要。
 * 各行相同 → `3 组 · 100kg × 5`；不同 → `3 组：100kg×5、100kg×5、95kg×8`。
 */
export function planTargetsText(targets: PlanSetTarget[], metricType?: MetricType): string {
  if (targets.length === 0) return '';
  const texts = targets.map((t) => planSetTargetText(t, metricType));
  const first = texts[0] ?? '';
  const uniform = texts.every((x) => x === first);
  if (uniform) {
    return first ? `${targets.length} 组 · ${first}` : `${targets.length} 组`;
  }
  const shown = texts
    .slice(0, 6)
    .map((x) => x || '任意')
    .join('、');
  const more = texts.length > 6 ? ` 等 ${texts.length} 组` : '';
  return `${targets.length} 组：${shown}${more}`;
}

// ─────────────────────────────────────────────────────────
// 达标判定
// ─────────────────────────────────────────────────────────

export interface PlanRowProgress {
  index: number;
  target: PlanSetTarget;
  /** 对上这一行的那一组；还没做就是 null */
  set: SetEntry | null;
  /** 数值目标是否达到。null = 这一行没有数值要求 */
  met: boolean | null;
  /** 质量开关；null = 没记录 */
  quality: boolean | null;
  /** 有组，且数值要求没有落空 */
  done: boolean;
}

export interface PlanRowsProgress {
  rows: PlanRowProgress[];
  /** 计划外的非热身组（含同一行被重复记录的多余组） */
  extraSets: SetEntry[];
  /** 计划容量 = Σ 每行 weight × reps；任一行缺数就是 null */
  targetVolume: number | null;
  /** 实际容量（按体重折算自重动作） */
  volume: number;
  achieved: boolean;
}

/** 这一组有没有达到一行的数值要求。不看质量开关 —— 那是单独一栏 */
function rowMet(
  target: PlanSetTarget,
  set: SetEntry,
  metricType: MetricType | undefined,
): boolean | null {
  const f = fieldsFor(metricType);
  let checked = false;
  if (f.reps && target.reps != null) {
    checked = true;
    if (set.reps < target.reps) return false;
  }
  if (f.weight && target.weightKg != null) {
    checked = true;
    if (set.weightKg < target.weightKg) return false;
  }
  if (f.duration && target.durationSec != null) {
    checked = true;
    if ((set.durationSec ?? 0) < target.durationSec) return false;
  }
  return checked ? true : null;
}

/**
 * 逐组对照。
 *
 * 匹配规则（三态 planRow 的意义见 types.ts）：
 * - 数字 → 直接对到那一行
 * - null → 明确是计划外
 * - undefined → 1.17 之前的老数据，按非热身组的先后顺序补到还空着的行上
 *
 * 热身组不占计划行。多出来的组只算实际容量，不顶替没做的计划行。
 */
export function planRowsProgress(
  targets: PlanSetTarget[],
  sets: SetEntry[],
  opts?: { metricType?: MetricType; bodyweight?: BodyweightSource },
): PlanRowsProgress {
  const metricType = opts?.metricType;
  const working = workingSets(sets);

  const assigned = new Map<number, SetEntry>();
  const legacy: SetEntry[] = [];
  const extraSets: SetEntry[] = [];
  for (const s of working) {
    if (typeof s.planRow === 'number') {
      if (assigned.has(s.planRow)) extraSets.push(s);
      else assigned.set(s.planRow, s);
    } else if (s.planRow === null) {
      extraSets.push(s);
    } else {
      legacy.push(s);
    }
  }
  legacy.sort(bySetOrder);

  let legacyAt = 0;
  const rows = targets.map((target, index) => {
    let set = assigned.get(index) ?? null;
    if (set === null && legacyAt < legacy.length) {
      set = legacy[legacyAt] ?? null;
      if (set !== null) legacyAt += 1;
    }
    const met = set === null ? null : rowMet(target, set, metricType);
    return {
      index,
      target,
      set,
      met,
      quality: set?.qualityMet ?? null,
      done: set !== null && met !== false,
    };
  });
  // 没用上的老组（目标行数少于实际组数）也是计划外
  extraSets.push(...legacy.slice(legacyAt));
  // 行号越界/不是整数的组（计划被改过、或数据被手工修过）同样不能丢：
  // 它们对不上任何一行，但仍然是用户练过的真实记录
  for (const [index, s] of assigned) {
    if (!Number.isInteger(index) || index < 0 || index >= targets.length) extraSets.push(s);
  }

  let targetVolume: number | null = null;
  for (const t of targets) {
    if (t.weightKg == null || t.reps == null) {
      targetVolume = null;
      break;
    }
    targetVolume = (targetVolume ?? 0) + t.weightKg * t.reps;
  }

  return {
    rows,
    extraSets,
    targetVolume,
    volume: roundTo(working.reduce((n, s) => n + setVolume(s, opts?.bodyweight ?? null), 0), 0),
    achieved: rows.length > 0 && rows.every((r) => r.done),
  };
}

export interface QualitySummary {
  /** 明确标为「达标」的组数 */
  met: number;
  /** 记录过质量（达标或不达标）的组数 */
  recorded: number;
  /** 合格率；一组都没记录时为 null，界面显示「缺失」而不是 0% */
  pct: number | null;
}

/**
 * 质量合格率。分母只算**记录过**的组 —— 没记录不等于没做到，
 * 把它算成失败会让用户看到凭空出现的低分。
 */
export function qualitySummary(
  values: (boolean | null | undefined)[],
): QualitySummary {
  let met = 0;
  let recorded = 0;
  for (const v of values) {
    if (v == null) continue;
    recorded += 1;
    if (v === true) met += 1;
  }
  return {
    met,
    recorded,
    pct: recorded > 0 ? Math.round((met / recorded) * 100) : null,
  };
}

/** 质量率文案：`90%` / `缺失`。括号里的计数由调用方决定要不要展示 */
export function qualityRateText(q: QualitySummary): string {
  return q.pct === null ? '缺失' : `${q.pct}%`;
}

export interface PlanRowsSessionSummary {
  /** 带目标的动作数 */
  targetExercises: number;
  achievedExercises: number;
  /** 计划要求的总组数 */
  targetRows: number;
  /** 数值达标的计划行数 */
  metRows: number;
  /** 明确标了「质量达标」的行数 */
  qualityRows: number;
  /** 点过质量开关的行数（分子/分母都给它） */
  qualityCheckedRows: number;
  targetVolume: number | null;
  volume: number;
}

/**
 * 一次训练的计划总结。`rows` 要传全部动作（不只带目标的），
 * 实际容量才完整 —— 与旧 `planSessionSummary` 同一条口径。
 */
export function planRowsSummary(
  rows: {
    targets: PlanSetTarget[] | null;
    sets: SetEntry[];
    metricType?: MetricType;
    bodyweight?: BodyweightSource;
  }[],
): PlanRowsSessionSummary {
  let targetExercises = 0;
  let achievedExercises = 0;
  let targetRows = 0;
  let metRows = 0;
  let qualityRows = 0;
  let qualityCheckedRows = 0;
  let targetVolume: number | null = null;
  let volume = 0;

  for (const row of rows) {
    const bodyweight = row.bodyweight ?? null;
    if (!row.targets || row.targets.length === 0) {
      volume += workingSets(row.sets).reduce((n, s) => n + setVolume(s, bodyweight), 0);
      continue;
    }
    const p = planRowsProgress(row.targets, row.sets, {
      ...(row.metricType !== undefined ? { metricType: row.metricType } : {}),
      bodyweight,
    });
    volume += p.volume;
    targetExercises += 1;
    if (p.achieved) achievedExercises += 1;
    targetRows += p.rows.length;
    metRows += p.rows.filter((r) => r.met === true).length;
    qualityCheckedRows += p.rows.filter((r) => r.quality !== null).length;
    qualityRows += p.rows.filter((r) => r.quality === true).length;
    if (p.targetVolume != null) targetVolume = (targetVolume ?? 0) + p.targetVolume;
  }

  return {
    targetExercises,
    achievedExercises,
    targetRows,
    metRows,
    qualityRows,
    qualityCheckedRows,
    targetVolume,
    volume: roundTo(volume, 0),
  };
}
