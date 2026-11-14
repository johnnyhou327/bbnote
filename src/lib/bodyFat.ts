import type { ID, MeasureType, Sex } from '../db/types';

/**
 * 皮褶（体脂钳）三处法估算体脂率。
 *
 * 两个公式都是公开的经典公式，常数一个都不能改 —— 这里集中成常量，
 * 计算、帮助页的说明文字、测试三处都读同一份，免得「说明里写 1.10938、
 * 代码里是 1.1093」这种最难发现的不一致。
 *
 * 男性三处：胸、腹、大腿（Jackson & Pollock, 1978）
 * 女性三处：三头肌、上髂、大腿（Jackson & Pollock & Ward, 1980）
 * 身体密度 D 由三处皮褶之和 S（**毫米**）与年龄算出，
 * 再用 Siri (1956) 公式：体脂率 = 495 / D − 450。
 *
 * 注意：女性的三处和男性**不是同一套部位**。拿胸/腹/腿去套女性常数
 * 是错的，不是「近似」。所以 resolveCaliper 按性别认分项，认不出就不算。
 */

export const CALIPER_METHOD = 'Jackson-Pollock 三处法 + Siri';

export const JP3 = {
  male: { a: 1.10938, b: 0.0008267, c: 0.0000016, d: 0.0002574 },
  female: { a: 1.0994921, b: 0.0009929, c: 0.0000023, d: 0.0001392 },
} as const;

export const SIRI = { numerator: 495, offset: 450 } as const;

/** 男女各自的三个部位名，以及用来认指标分项的关键字（任一命中即可） */
export const CALIPER_SITES: Record<Sex, { labels: [string, string, string]; keywords: [string[], string[], string[]] }> = {
  male: {
    labels: ['胸', '腹', '大腿'],
    keywords: [['胸'], ['腹'], ['腿', '大腿']],
  },
  female: {
    labels: ['三头肌', '上髂', '大腿'],
    keywords: [['三头', '肱三'], ['髂'], ['腿', '大腿']],
  },
};

export const SEX_LABEL: Record<Sex, string> = { male: '男', female: '女' };

/**
 * 三处皮褶之和 → 中间量：和、身体密度、体脂率。任一项不合法就返回 null，不硬算。
 *
 * 值域守卫不是洁癖：皮褶输入单位错了（把 cm 当 mm）会算出离谱的数，
 * 宁可界面上不显示，也不要给一个看起来像真的假数字。
 *
 * 帮助页要把「5 + 8 + 9 = 22 → D=… → 6.2%」一步步写出来，所以返回中间量，
 * 而不是只给最后那个百分数。
 */
export function caliperBreakdown(
  sumMm: number,
  ageYears: number,
  sex: Sex,
): { sumMm: number; density: number; pct: number } | null {
  if (!Number.isFinite(sumMm) || sumMm <= 0) return null;
  if (!Number.isFinite(ageYears) || ageYears < 10 || ageYears > 100) return null;
  const k = JP3[sex];
  const density = k.a - k.b * sumMm + k.c * sumMm * sumMm - k.d * ageYears;
  if (!(density > 0)) return null;
  const pct = SIRI.numerator / density - SIRI.offset;
  if (!Number.isFinite(pct) || pct <= 0 || pct >= 75) return null;
  return { sumMm, density, pct };
}

/** 三处皮褶之和 → 体脂率（%）。 */
export function jacksonPollock3(sumMm: number, ageYears: number, sex: Sex): number | null {
  return caliperBreakdown(sumMm, ageYears, sex)?.pct ?? null;
}

/** 三处的毫米读数 → 体脂率。顺序必须与 CALIPER_SITES[sex].labels 一致 */
export function caliperBodyFat(
  sitesMm: [number, number, number],
  ageYears: number,
  sex: Sex,
): number | null {
  const sum = sitesMm[0] + sitesMm[1] + sitesMm[2];
  return jacksonPollock3(sum, ageYears, sex);
}

export interface CaliperMatch {
  type: MeasureType;
  /** 三个分项的 key，顺序 = CALIPER_SITES[sex].labels */
  keys: [string, string, string];
  /** 这套分项名是按哪个性别的部位认出来的 */
  matchedSex: Sex;
}

/** 在一个指标的分项里找齐某个性别的三处部位。认不齐返回 null */
export function matchCaliperSites(type: MeasureType, sex: Sex): [string, string, string] | null {
  if (type.components.length !== 3) return null;
  const site = CALIPER_SITES[sex];
  const used = new Set<string>();
  const keys: string[] = [];
  for (const words of site.keywords) {
    const hit = type.components.find(
      (c) => !used.has(c.key) && words.some((w) => c.label.includes(w)),
    );
    if (!hit) return null;
    used.add(hit.key);
    keys.push(hit.key);
  }
  return [keys[0]!, keys[1]!, keys[2]!];
}

/**
 * 认「哪个指标是皮褶的三处记录」。
 *
 * `caliperTypeId` 是三态（与 trackedExerciseIds 同一套）：
 * - `null`      —— 用户明确关掉，不再自动认
 * - 具体 ID     —— 用户指定了
 * - `undefined` —— 自动：在未归档、恰好三个分项的指标里按部位名找
 *
 * 没填性别时先按男性三处找、再按女性找（用户的「皮脂钳」是胸/腹/腿，
 * 没填性别也能先把输入框显示出来，只是算不出数）。
 */
export function resolveCaliper(
  types: MeasureType[],
  opts: { sex?: Sex | null; caliperTypeId?: ID | null },
): CaliperMatch | null {
  if (opts.caliperTypeId === null) return null;
  const sexOrder: Sex[] = opts.sex ? [opts.sex] : ['male', 'female'];
  const live = types.filter((t) => !t.isArchived);

  if (opts.caliperTypeId !== undefined) {
    const type = live.find((t) => t.id === opts.caliperTypeId);
    if (!type) return null;
    for (const sex of sexOrder) {
      const keys = matchCaliperSites(type, sex);
      if (keys) return { type, keys, matchedSex: sex };
    }
    return null;
  }

  const candidates: CaliperMatch[] = [];
  for (const type of live) {
    for (const sex of sexOrder) {
      const keys = matchCaliperSites(type, sex);
      if (keys) {
        candidates.push({ type, keys, matchedSex: sex });
        break;
      }
    }
  }
  if (candidates.length === 0) return null;
  // 同名候选时优先名字里带「皮脂/皮褶」的（用户建的那类），再按库里的人工顺序
  const preferred = candidates.filter((c) => /皮脂|皮褶/.test(c.type.label));
  const pool = preferred.length > 0 ? preferred : candidates;
  pool.sort((a, b) => a.type.sortOrder - b.type.sortOrder || a.type.label.localeCompare(b.type.label));
  return pool[0]!;
}

/** 一行的展示值：`≈ 6.2%`。算不出来返回 null，由界面决定显示什么 */
export function formatBodyFat(pct: number): string {
  return `${pct.toFixed(1)}%`;
}
