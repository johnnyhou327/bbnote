import { useMemo } from 'react';
import type { Measure, Sex } from '../db/types';
import { ageOn } from '../lib/date';
import { caliperBodyFat, resolveCaliper, type CaliperMatch } from '../lib/bodyFat';
import { useMeasures, useMeasureTypes, useSettings } from './useData';

export interface CaliperState {
  /** 认到的指标和三个分项；没认到/被明确关掉时为 null */
  match: CaliperMatch | null;
  age: number | null;
  sex: Sex | null;
  /** 最近一条三处齐全、能算出来的记录。算不出来/资料不全时为 null */
  latest: { measure: Measure; pct: number } | null;
  /** 查询是否还在加载 */
  loading: boolean;
}

/**
 * 皮褶体脂的派生状态：认哪个指标、年龄性别齐不齐、最近一次能算出多少。
 *
 * **只读**。这个 hook 不写任何表 —— 估算值不落库（和 BMI 同一个口径），
 * 手输的体脂率永远是正式记录。
 */
export function useCaliper(): CaliperState {
  const settings = useSettings();
  const types = useMeasureTypes();
  const measures = useMeasures();

  const sex = settings?.sex ?? null;
  const age = useMemo(
    () => (settings?.birthday ? ageOn(settings.birthday, new Date()) : null),
    [settings?.birthday],
  );

  const match = useMemo(
    () =>
      resolveCaliper(types ?? [], {
        sex,
        caliperTypeId: settings?.caliperTypeId,
      }),
    [types, sex, settings?.caliperTypeId],
  );

  const latest = useMemo(() => {
    if (!match || !measures || age === null || !sex) return null;
    const rows = measures
      .filter((m) => m.typeId === match.type.id)
      .sort((a, b) => a.date.localeCompare(b.date));
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i];
      if (!row) continue;
      const values = match.keys.map((k) => row.values[k]);
      if (values.some((v) => typeof v !== 'number' || !(v > 0))) continue;
      const pct = caliperBodyFat(
        [values[0] as number, values[1] as number, values[2] as number],
        age,
        sex,
      );
      if (pct !== null) return { measure: row, pct };
    }
    return null;
  }, [match, measures, age, sex]);

  return {
    match,
    age,
    sex,
    latest,
    loading:
      settings === undefined || types === undefined || measures === undefined,
  };
}
