import { useMemo, useState } from 'react';
import { CHART, fmtTick, niceScale, useMeasure } from './chartUtils';

export interface Bar {
  key: string;
  value: number;
  label: string;
  /** 悬停时补充显示的信息 */
  detail?: string;
}

const PAD = { top: 16, right: 8, bottom: 22, left: 42 };
/** 柱子最多这么粗。不填满槽位，留白比满铺好看 */
const MAX_BAR_W = 24;
/** 相邻柱之间的空隙，用背景色留白分隔，而不是给柱子描边 */
const GAP = 2;

/**
 * 轴刻度和柱子标签上的 k 缩写。
 *
 * **不能在这里四舍五入**：轴刻度的步长是 500 的时候会出现 1500 这样的刻度，
 * `Math.round(1500/1000)` 写成「2k」，和它上面那条 2000 的网格线标签重名 ——
 * 同一根轴上两个 2k。半 k 就得老实写成 1.5k
 */
function fmtK(v: number): string {
  return v >= 1000 ? `${fmtTick(v / 1000)}k` : fmtTick(v);
}

/** 圆角只在数据端（顶部），基线一端保持方形 —— 柱子是从 0 长出来的，圆底会让它看起来悬空 */
function barPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  if (h <= 0) return '';
  return `M${x},${y + h}L${x},${y + rr}Q${x},${y} ${x + rr},${y}L${x + w - rr},${y}Q${x + w},${y} ${x + w},${y + rr}L${x + w},${y + h}Z`;
}

export function BarChart({
  bars,
  height = 168,
  yUnit = '',
  formatTooltip,
}: {
  bars: Bar[];
  height?: number;
  yUnit?: string;
  formatTooltip?: (b: Bar) => string;
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const [active, setActive] = useState<string | null>(null);

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = Math.max(0, height - PAD.top - PAD.bottom);

  const yScale = useMemo(() => {
    const max = Math.max(0, ...bars.map((b) => b.value));
    // 容量图必须从 0 起 —— 柱子长度就是数值本身，截断基线会说谎
    return niceScale(0, max || 1, 4);
  }, [bars]);

  const sy = (v: number) => {
    const span = yScale.max - yScale.min || 1;
    return PAD.top + plotH - ((v - yScale.min) / span) * plotH;
  };

  if (bars.length === 0) {
    return (
      <div
        ref={ref}
        style={{ height, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-faint)', fontSize: 14.5 }}
      >
        还没有数据
      </div>
    );
  }

  const slot = plotW / bars.length;
  const barW = Math.max(3, Math.min(MAX_BAR_W, slot - GAP));
  const maxValue = Math.max(...bars.map((b) => b.value));
  const lastBar = bars[bars.length - 1];
  /**
   * 一根柱子都没有值时，数值轴没有意义。
   *
   * yScale 的兜底是 niceScale(0, 1)，于是轴刻会变成 0 / 0.3 / 0.5 / 0.8 / 1，
   * 单位还写着 kg —— 而同一张卡片上的「本周容量」显示的是「—」。只练自重动作
   * （重量记 0）或者只记了热身组的人，看到的就是这串 0.3kg
   */
  const allZero = maxValue <= 0;

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg width={width || 1} height={height} role="img" aria-label="柱状图" style={{ display: 'block' }}>
        {/* 全零时只留基线和提示语，不画数值轴 */}
        {(allZero ? [yScale.min] : yScale.ticks).map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={PAD.left + plotW} y1={sy(t)} y2={sy(t)} stroke={CHART.grid} strokeWidth={1} />
            <text
              x={PAD.left - 7}
              y={sy(t)}
              textAnchor="end"
              dominantBaseline="middle"
              fill={CHART.inkMuted}
              fontSize={11.5}
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {fmtK(t)}
            </text>
          </g>
        ))}

        {bars.map((b, i) => {
          const x = PAD.left + i * slot + (slot - barW) / 2;
          const y = sy(b.value);
          const h = PAD.top + plotH - y;
          return (
            <g key={b.key}>
              {h > 0.5 && (
                <path
                  d={barPath(x, y, barW, h, 4)}
                  fill={CHART.series1}
                  opacity={active === null || active === b.key ? 1 : 0.45}
                />
              )}
              {/* 空周也要看得见 —— 一条零高度的柱子会被当成渲染错误 */}
              {h <= 0.5 && (
                <rect x={x} y={PAD.top + plotH - 1.5} width={barW} height={1.5} fill={CHART.grid} rx={0.75} />
              )}
              <rect
                x={PAD.left + i * slot}
                y={PAD.top}
                width={slot}
                height={plotH}
                fill="transparent"
                onPointerDown={() => setActive(b.key)}
                onPointerEnter={() => setActive(b.key)}
                onPointerLeave={() => setActive(null)}
                onPointerCancel={() => setActive(null)}
              />
            </g>
          );
        })}

        {/* 只标最高的一根。每根都标数字就成了一片噪声 */}
        {maxValue > 0 && (
          <text
            x={PAD.left + bars.indexOf(bars.find((b) => b.value === maxValue)!) * slot + slot / 2}
            y={sy(maxValue) - 6}
            textAnchor="middle"
            fill="var(--text)"
            fontSize={11.5}
            fontWeight={650}
          >
            {fmtK(maxValue)}
          </text>
        )}

        <text x={PAD.left} y={height - 6} fill={CHART.inkMuted} fontSize={11.5}>
          {bars[0]?.label}
        </text>
        {bars.length > 1 && (
          <text x={PAD.left + plotW} y={height - 6} textAnchor="end" fill={CHART.inkMuted} fontSize={11.5}>
            {lastBar?.label}
          </text>
        )}

        {allZero && (
          <text
            x={PAD.left + plotW / 2}
            y={PAD.top + plotH / 2}
            textAnchor="middle"
            dominantBaseline="middle"
            fill={CHART.inkMuted}
            fontSize={13.5}
          >
            这段时间没有可统计的容量
          </text>
        )}
      </svg>

      {active && (
        <div
          style={{
            position: 'absolute',
            left: 8,
            top: 0,
            background: 'var(--surface-3)',
            border: '1px solid var(--border-strong)',
            borderRadius: 8,
            padding: '6px 9px',
            fontSize: 12.5,
            lineHeight: 1.5,
            pointerEvents: 'none',
            boxShadow: '0 6px 20px rgba(0,0,0,0.45)',
            zIndex: 5,
          }}
        >
          <div style={{ color: 'var(--text-dim)' }}>
            {bars.find((b) => b.key === active)?.label} 那周
          </div>
          <div style={{ fontWeight: 650 }}>
            {formatTooltip
              ? formatTooltip(bars.find((b) => b.key === active)!)
              : `${fmtTick(bars.find((b) => b.key === active)?.value ?? 0)}${yUnit}`}
          </div>
        </div>
      )}
    </div>
  );
}
