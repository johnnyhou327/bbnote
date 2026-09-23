import { CHART, useMeasure } from './chartUtils';

/** 目标卡上的迷你走势。没有坐标轴、没有网格 —— 它只回答「在往哪边动」 */
export function Sparkline({
  values,
  width: fixedWidth,
  height = 28,
  color = CHART.series1,
  /** 目标方向为负（减脂）时反转配色：往下走才是好事 */
  downIsGood,
}: {
  values: number[];
  width?: number;
  height?: number;
  color?: string;
  downIsGood?: boolean;
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const w = fixedWidth ?? width;
  const clean = values.filter((v) => Number.isFinite(v));

  if (clean.length < 2 || w <= 0) {
    return <div ref={fixedWidth ? undefined : ref} style={{ width: fixedWidth ?? '100%', height }} />;
  }

  // 两端各留 3px：末点的圆点半径 2.5px，贴边会被画布裁掉半个
  const inset = 3;
  const plotW = w - inset * 2;
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const step = plotW / (clean.length - 1);
  const px = (i: number) => inset + i * step;
  const py = (v: number) => height - inset - ((v - min) / span) * (height - inset * 2);

  const d = clean.map((v, i) => `${i === 0 ? 'M' : 'L'}${px(i).toFixed(1)},${py(v).toFixed(1)}`).join('');
  const first = clean[0]!;
  const last = clean[clean.length - 1]!;
  const rising = last >= first;

  // 走势的好坏由目标方向决定，而不是由「涨」本身决定 —— 减脂时体重下降才是好消息。
  // 不指定方向时用中性蓝，不擅自判定好坏。
  const stroke =
    downIsGood === undefined ? color : (downIsGood ? !rising : rising) ? 'var(--green)' : 'var(--red)';

  return (
    <div ref={fixedWidth ? undefined : ref} style={{ width: fixedWidth ?? '100%', height }}>
      <svg width={w} height={height} aria-hidden="true" style={{ display: 'block' }}>
        <path d={d} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={px(clean.length - 1)} cy={py(last)} r={2.5} fill={stroke} />
      </svg>
    </div>
  );
}
