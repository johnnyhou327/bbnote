import { Sheet } from './ui';
import type { Sex } from '../db/types';
import {
  CALIPER_METHOD,
  CALIPER_SITES,
  JP3,
  SEX_LABEL,
  SIRI,
  caliperBreakdown,
} from '../lib/bodyFat';

/**
 * 「皮褶体脂怎么算的」。从每日记录、身体页、指标详情三处打开。
 *
 * 说明文字里的常数全部从 lib/bodyFat.ts 取，不在这里手抄一遍 ——
 * 说明写 1.10938、代码里是 1.1093 的那种不一致，用户永远发现不了，
 * 但它会让「按说明手算」和「App 算的」对不上。
 *
 * 公式页也明确写了两件事：单位是毫米；这是估算，不是医疗测量。
 */
export function CaliperHelpSheet({
  sex,
  age,
  sitesMm,
  onClose,
}: {
  sex: Sex;
  age: number | null;
  /** 当前那天的三处读数。没填全就不展示逐步演算 */
  sitesMm?: [number, number, number];
  onClose: () => void;
}) {
  const labels = CALIPER_SITES[sex].labels;
  const other: Sex = sex === 'male' ? 'female' : 'male';
  const k = JP3[sex];
  const canWork = Boolean(age !== null && sitesMm && sitesMm.every((v) => Number.isFinite(v) && v > 0));
  const work =
    canWork && age !== null && sitesMm
      ? caliperBreakdown(sitesMm[0] + sitesMm[1] + sitesMm[2], age, sex)
      : null;

  const sectionTitle = {
    marginTop: 18,
    marginBottom: 6,
    fontSize: 14.5,
    fontWeight: 650,
    color: 'var(--text)',
  } as const;
  const body = { fontSize: 14, lineHeight: 1.75, color: 'var(--text-dim)' } as const;
  const formula = {
    margin: '8px 0',
    padding: '10px 12px',
    background: 'var(--surface-2)',
    borderRadius: 'var(--radius-sm)',
    fontSize: 13,
    lineHeight: 1.8,
    color: 'var(--text)',
    fontVariantNumeric: 'tabular-nums' as const,
    wordBreak: 'break-word' as const,
  };

  return (
    <Sheet title="皮褶体脂怎么算的" onClose={onClose}>
      <div style={body}>
        用体脂钳量三处皮褶（单位必须是 <strong style={{ color: 'var(--text)' }}>毫米 mm</strong>），
        三处相加得到 S，再代入下面的公式。这是 {CALIPER_METHOD}，属于估算，
        不是医疗测量。
      </div>

      <div style={sectionTitle}>三步</div>
      <ol style={{ ...body, margin: '0', paddingLeft: 20 }}>
        <li>量三处皮褶，每处读 mm，得到 {labels.join('、')}。</li>
        <li>三处相加：S = {labels.join(' + ')}（mm）。</li>
        <li>代入公式得身体密度 D，再用 Siri 公式换算成体脂率。</li>
      </ol>

      <div style={sectionTitle}>公式</div>
      <div style={{ ...body, fontSize: 13.5 }}>
        现在按 <strong style={{ color: 'var(--accent)' }}>{SEX_LABEL[sex]}</strong> 的
        {labels.join('/')} 计算：
      </div>
      <div style={formula}>
        D = {k.a} − {k.b} × S + {k.c} × S² − {k.d} × 年龄
        <br />
        体脂率 = {SIRI.numerator} ÷ D − {SIRI.offset}
      </div>
      <div style={{ ...body, fontSize: 12.5, color: 'var(--text-faint)' }}>
        另一套（{SEX_LABEL[other]} · {CALIPER_SITES[other].labels.join('/')}）：
        D = {JP3[other].a} − {JP3[other].b} × S + {JP3[other].c} × S² −{' '}
        {JP3[other].d} × 年龄。男女的部位和常数都不同，不能混用。
      </div>

      <div style={sectionTitle}>拿现在这组数算一遍</div>
      {work && age !== null && sitesMm ? (
        <div style={formula}>
          S = {sitesMm[0]} + {sitesMm[1]} + {sitesMm[2]} = {work.sumMm} mm
          <br />
          D = {k.a} − {k.b}×{work.sumMm} + {k.c}×{work.sumMm}² − {k.d}×{age} ={' '}
          {work.density.toFixed(4)}
          <br />
          体脂率 = {SIRI.numerator} ÷ {work.density.toFixed(4)} − {SIRI.offset} ={' '}
          <strong style={{ color: 'var(--accent)' }}>{work.pct.toFixed(1)}%</strong>
        </div>
      ) : (
        <div style={{ ...body, fontSize: 13.5 }}>
          {age === null
            ? '先在 设置 › 个人 里填生日（年龄要进公式）。'
            : '三处读数都填了，这里会逐步展开算式。'}
        </div>
      )}

      <div style={sectionTitle}>怎么量</div>
      <ul style={{ ...body, margin: 0, paddingLeft: 20 }}>
        <li>同一侧身体、同一时间（建议早晨空腹），每次都固定同一个人测。</li>
        <li>用拇指和食指捏起皮肤和皮下脂肪，卡尺垂直夹住，读 2 秒内的数。</li>
        <li>每处测 2–3 次取平均；不要隔着衣服，也不要刚运动完测。</li>
        <li>单位是毫米。厘米读数会算出离谱的体脂率，App 会拒绝显示。</li>
      </ul>

      <div style={sectionTitle}>为什么只是估算</div>
      <div style={body}>
        公式来自人群统计，默认皮褶厚度和全身脂肪的比例对每个人都一样 ——
        实际差 ±3–5 个百分点很常见。水肿、脱水、测量手法、捏的深度都会影响结果。
        它适合看**长期趋势**，不适合拿单次数字和体脂秤对账。
      </div>

      <div style={sectionTitle}>和手输的体脂率是什么关系</div>
      <div style={body}>
        手输/体脂秤的「体脂率」是你的正式记录，App 不会覆盖它。皮褶估算是根据三项读数
        **现算**出来的派生值（和 BMI 一样不落库），两个数并排显示、各说各的来源。
        差得大不一定是 bug，先看是不是单位或测量部位不对。
      </div>
    </Sheet>
  );
}
