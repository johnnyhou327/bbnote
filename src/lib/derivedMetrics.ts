import type {
  DateStr,
  DerivedAgg,
  DerivedMeasure,
  Measure,
  MeasureType,
} from '../db/types';
import { DERIVED_AGG_LABEL } from '../db/types';

/**
 * 自动计算指标（派生指标）的取值引擎。
 *
 * 一条铁律：**值不落库**。这个文件只做一件事 —— 把源指标的记录列表变成
 * 派生指标的各分项数值。和 BMI、皮褶体脂一样，界面上每次打开都重算。
 *
 * 不落库的理由不是洁癖：改了历史记录（比如把 9 月的握力从 54 改成 57），
 * 存了副本就必须再写一遍同步逻辑，漏一条，界面上就会出现「历史 57、
 * 最大握力还是 54」这种自相矛盾。
 */

export interface DerivedComputed {
  /** key = 派生指标分项的 key */
  values: Record<string, number>;
  /**
   * 这个值取自哪一天。max / min 是**第一次达到**那天（破纪录的日期），
   * latest 是那条记录的日期；mean / sum 没有单一日期，为 null
   */
  dates: Record<string, DateStr | null>;
  /** 参与计算的源记录条数（任一被引用的分项有值即算一条） */
  sourceCount: number;
  /** 最近一条源记录的日期 */
  latestDate: DateStr | null;
}

/** 只算一个分项的点：有值的记录，按日期升序 */
function pointsOf(
  def: DerivedMeasure,
  sourceKey: string,
  measures: Measure[],
): { date: DateStr; value: number }[] {
  const out: { date: DateStr; value: number }[] = [];
  for (const m of measures) {
    if (m.typeId !== def.sourceTypeId) continue;
    const v = m.values[sourceKey];
    if (typeof v === 'number' && Number.isFinite(v)) out.push({ date: m.date, value: v });
  }
  // 同一天一条（唯一索引保证），这里只需要稳定顺序；按日期升序后，
  // max/min 取「第一个」就是最早达到那天
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function aggregate(points: { date: DateStr; value: number }[], agg: DerivedAgg): {
  value: number | null;
  date: DateStr | null;
} {
  if (points.length === 0) return { value: null, date: null };
  switch (agg) {
    case 'max': {
      let best = points[0]!;
      for (const p of points) if (p.value > best.value) best = p;
      return { value: best.value, date: best.date };
    }
    case 'min': {
      let best = points[0]!;
      for (const p of points) if (p.value < best.value) best = p;
      return { value: best.value, date: best.date };
    }
    case 'latest': {
      const last = points[points.length - 1]!;
      return { value: last.value, date: last.date };
    }
    case 'mean': {
      const sum = points.reduce((acc, p) => acc + p.value, 0);
      return { value: sum / points.length, date: null };
    }
    case 'sum': {
      const sum = points.reduce((acc, p) => acc + p.value, 0);
      return { value: sum, date: null };
    }
  }
}

/**
 * 按定义算出派生指标的当前值。
 *
 * `type` 只用到 components（拿派生分项的 key）和 derived；传入完整
 * MeasureType 或一个 `{components, derived}` 都是可以的。
 */
export function computeDerived(
  type: Pick<MeasureType, 'components' | 'derived'>,
  measures: Measure[],
): DerivedComputed {
  const def = type.derived;
  const computed: DerivedComputed = {
    values: {},
    dates: {},
    sourceCount: 0,
    latestDate: null,
  };
  if (!def) return computed;

  const seenDates = new Set<DateStr>();
  type.components.forEach((component, i) => {
    const sourceKey = def.componentKeys[i];
    if (!sourceKey) return;
    const points = pointsOf(def, sourceKey, measures);
    const { value, date } = aggregate(points, def.agg);
    if (value !== null) computed.values[component.key] = value;
    computed.dates[component.key] = date;
    for (const p of points) seenDates.add(p.date);
  });

  computed.sourceCount = seenDates.size;
  computed.latestDate =
    seenDates.size === 0 ? null : [...seenDates].sort((a, b) => b.localeCompare(a))[0]!;
  return computed;
}

/** 「全历史最大值」这样的一句话，用在指标库、详情页和 AI 确认卡上 */
export function describeAgg(agg: DerivedAgg): string {
  return DERIVED_AGG_LABEL[agg];
}

/**
 * 一句人类可读的定义，例如：
 * 全历史最大值 · 来自「当日握力」（左手 ← 左手、右手 ← 右手）
 *
 * 分项名两边相同时也只写一遍，免得「左手 ← 左手」看起来像个 bug。
 */
export function describeDerived(type: MeasureType, source: MeasureType | undefined): string {
  const def = type.derived;
  if (!def) return '';
  const from = source ? `来自「${source.label}」` : '来源指标已不存在';
  const maps = type.components
    .map((c, i) => {
      const sourceKey = def.componentKeys[i];
      const src = source?.components.find((x) => x.key === sourceKey);
      if (!src) return null;
      const target = c.label.trim() === '' ? type.label : c.label;
      const srcLabel = src.label.trim() === '' ? source!.label : src.label;
      return target === srcLabel ? srcLabel : `${target} ← ${srcLabel}`;
    })
    .filter((s): s is string => s !== null);
  return `${describeAgg(def.agg)} · ${from}${maps.length > 0 ? `（${maps.join('、')}）` : ''}`;
}
