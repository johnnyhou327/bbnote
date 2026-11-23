import { useMemo, useState } from 'react';
import { CHART, fmtTick, niceScale, useMeasure } from './chartUtils';

export interface LinePoint {
  x: number;
  y: number;
}

export interface LineSeries {
  key: string;
  label: string;
  color: string;
  points: LinePoint[];
  /** 只在主线（信号）上开，避免两条线末端标签打架 */
  endLabel?: boolean;
  /** 线下方 10% 透明度的同色淡染，用来把趋势托出来 */
  area?: boolean;
  width?: number;
  /** 虚线。给「目标值」这类参考水平线用，实线会读成第三条实测序列 */
  dash?: boolean;
}

const PAD = { top: 12, right: 16, bottom: 22, left: 42 };

export function LineChart({
  series,
  height = 176,
  yUnit = '',
  formatX,
  formatTooltip,
  emptyHint = '还没有数据',
  xDomain,
  markers,
}: {
  series: LineSeries[];
  height?: number;
  yUnit?: string;
  formatX: (x: number) => string;
  formatTooltip: (x: number) => string;
  emptyHint?: string;
  /**
   * 竖线标注，比如「达标日」。和目标值那条横虚线一样是参考线，
   * 不能画成数据序列 —— 否则末端圆点、tooltip 会把它当成读数
   */
  markers?: { x: number; label?: string; color?: string }[];
  /**
   * 固定横轴范围。默认按数据首尾，适合「有多少画多少」的常年趋势图；
   * 目标的趋势图要的是「从开始日到截止日（或今天）」这一整段 —— 哪怕
   * 最后一次记录在一周前，右端也停在窗口末，而不是让线提前结束。
   */
  xDomain?: [number, number];
}) {
  const { ref, width } = useMeasure<HTMLDivElement>();
  const [activeX, setActiveX] = useState<number | null>(null);

  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = Math.max(0, height - PAD.top - PAD.bottom);

  const all = useMemo(() => series.flatMap((s) => s.points), [series]);

  const { xMin, xMax, yScale } = useMemo(() => {
    if (all.length === 0) {
      return { xMin: 0, xMax: 1, yScale: niceScale(0, 1) };
    }
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => p.y);
    const yMin = Math.min(...ys);
    const yMax = Math.max(...ys);
    // 折线图不必从 0 起 —— 体重的有意义区间是 [63, 68] 而不是 [0, 68]，
    // 从 0 起会把全部变化压成一条看不出东西的平线
    const pad = (yMax - yMin) * 0.18 || 1;
    const [dataMin, dataMax] = [Math.min(...xs), Math.max(...xs)];
    return {
      xMin: xDomain ? xDomain[0] : dataMin,
      // 单一时间点给固定范围时（目标开始当天就截止），给 1ms 的跨度会让
      // 点贴在左边缘；退回到数据自己的单点处理（居中）
      xMax: xDomain && xDomain[1] > xDomain[0] ? xDomain[1] : dataMax,
      yScale: niceScale(yMin - pad, yMax + pad, 4),
    };
  }, [all, xDomain]);

  const sx = (x: number) => (xMax === xMin ? PAD.left + plotW / 2 : PAD.left + ((x - xMin) / (xMax - xMin)) * plotW);
  const sy = (y: number) => {
    const span = yScale.max - yScale.min || 1;
    return PAD.top + plotH - ((y - yScale.min) / span) * plotH;
  };

  // 触摸交互取最近点：手指不可能精确落在 2px 的线上
  const handlePointer = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - rect.left + PAD.left;
    let best: number | null = null;
    let bestDist = Infinity;
    for (const p of all) {
      const d = Math.abs(sx(p.x) - px);
      if (d < bestDist) {
        bestDist = d;
        best = p.x;
      }
    }
    setActiveX(best);
  };

  if (all.length === 0) {
    return (
      <div
        ref={ref}
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--text-faint)',
          fontSize: 14.5,
        }}
      >
        {emptyHint}
      </div>
    );
  }

  const activePoints = activeX === null
    ? []
    : series
        .map((s) => ({ s, p: s.points.find((q) => q.x === activeX) }))
        .filter((v): v is { s: LineSeries; p: LinePoint } => Boolean(v.p));

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <svg
        width={width || 1}
        height={height}
        role="img"
        aria-label={`折线图，${series.map((s) => s.label).join('、')}`}
        style={{ display: 'block', touchAction: 'pan-y' }}
      >
        {/* 网格：一格一格的实线细发丝，颜色只比背景高一档，永远退到数据后面 */}
        {yScale.ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={PAD.left + plotW}
              y1={sy(t)}
              y2={sy(t)}
              stroke={CHART.grid}
              strokeWidth={1}
            />
            <text
              x={PAD.left - 7}
              y={sy(t)}
              textAnchor="end"
              dominantBaseline="middle"
              fill={CHART.inkMuted}
              fontSize={11.5}
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {fmtTick(t)}
            </text>
          </g>
        ))}

        {/* x 轴只有首尾两个刻度。中间塞满日期在手机宽度上必然重叠成一团。
            只有一个数据点时首尾是同一个日期，左右各印一遍就是同一个日期出现两次 ——
            点落在正中，日期也该落在正中 */}
        {xMax === xMin ? (
          <text
            x={PAD.left + plotW / 2}
            y={height - 6}
            textAnchor="middle"
            fill={CHART.inkMuted}
            fontSize={11.5}
          >
            {formatX(xMin)}
          </text>
        ) : (
          <>
            <text x={PAD.left} y={height - 6} fill={CHART.inkMuted} fontSize={11.5}>
              {formatX(xMin)}
            </text>
            <text
              x={PAD.left + plotW}
              y={height - 6}
              textAnchor="end"
              fill={CHART.inkMuted}
              fontSize={11.5}
            >
              {formatX(xMax)}
            </text>
          </>
        )}

        {(markers ?? []).map((m, i) => {
          const x = sx(m.x);
          if (x < PAD.left - 1 || x > PAD.left + plotW + 1) return null;
          return (
            <g key={`marker-${i}`}>
              <line
                x1={x}
                x2={x}
                y1={PAD.top}
                y2={PAD.top + plotH}
                stroke={m.color ?? CHART.inkMuted}
                strokeWidth={1.5}
                strokeDasharray="3 4"
              />
              {m.label && (
                <text
                  x={Math.min(Math.max(x, PAD.left + 2), PAD.left + plotW - 2)}
                  y={PAD.top + 10}
                  textAnchor={x < PAD.left + plotW / 2 ? 'start' : 'end'}
                  fill={m.color ?? CHART.inkMuted}
                  fontSize={11}
                >
                  {m.label}
                </text>
              )}
            </g>
          );
        })}

        {series.map((s) => {
          if (s.points.length === 0) return null;
          const d = s.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('');
          const color = s.color;
          return (
            <g key={s.key}>
              {s.area && (
                <path
                  d={`${d}L${sx(s.points[s.points.length - 1]!.x).toFixed(1)},${PAD.top + plotH}L${sx(s.points[0]!.x).toFixed(1)},${PAD.top + plotH}Z`}
                  fill={color}
                  opacity={0.1}
                />
              )}
              <path
                d={d}
                fill="none"
                stroke={color}
                strokeWidth={s.width ?? 2}
                strokeDasharray={s.dash ? '5 4' : undefined}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </g>
          );
        })}

        {/* 末端圆点：8px 直径 + 2px 背景色圆环，让它压在线上也能看清 */}
        {series.map((s) => {
          const last = s.points[s.points.length - 1];
          if (!last) return null;
          return (
            <circle
              key={`end-${s.key}`}
              cx={sx(last.x)}
              cy={sy(last.y)}
              r={4}
              fill={s.color}
              stroke={CHART.surface}
              strokeWidth={2}
            />
          );
        })}

        {/* 只给主线标末端值。每个点都标数字等于没标 */}
        {series
          .filter((s) => s.endLabel)
          .map((s) => {
            const last = s.points[s.points.length - 1];
            if (!last) return null;
            const y = sy(last.y);
            // 靠顶时把标签压到点下方，否则会被裁掉
            const above = y > PAD.top + 14;
            return (
              <text
                key={`lbl-${s.key}`}
                x={Math.min(sx(last.x) + 8, width - PAD.right)}
                y={above ? y - 7 : y + 15}
                textAnchor="end"
                fill="var(--text)"
                fontSize={12.5}
                fontWeight={650}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {fmtTick(last.y)}
                {yUnit}
              </text>
            );
          })}

        {activeX !== null && (
          <g pointerEvents="none">
            <line
              x1={sx(activeX)}
              x2={sx(activeX)}
              y1={PAD.top}
              y2={PAD.top + plotH}
              stroke={CHART.axis}
              strokeWidth={1}
            />
            {activePoints.map(({ s, p }) => (
              <circle
                key={s.key}
                cx={sx(p.x)}
                cy={sy(p.y)}
                r={4.5}
                fill={s.color}
                stroke={CHART.surface}
                strokeWidth={2}
              />
            ))}
          </g>
        )}

        {/* 命中层盖满整个绘图区。手指够不到 2px 的线，命中区必须远大于标记本身 */}
        <rect
          x={PAD.left}
          y={PAD.top}
          width={plotW}
          height={plotH}
          fill="transparent"
          onPointerDown={handlePointer}
          onPointerMove={(e) => {
            if (e.buttons > 0 || e.pointerType === 'mouse') handlePointer(e);
          }}
          onPointerLeave={() => setActiveX(null)}
          onPointerUp={() => setActiveX(null)}
          onPointerCancel={() => setActiveX(null)}
        />
      </svg>

      {activeX !== null && (
        <div
          style={{
            position: 'absolute',
            left: Math.min(Math.max(sx(activeX), 56), Math.max(56, width - 56)),
            top: 4,
            transform: 'translateX(-50%)',
            background: 'var(--surface-3)',
            border: '1px solid var(--border-strong)',
            borderRadius: 8,
            padding: '6px 9px',
            fontSize: 12.5,
            lineHeight: 1.5,
            pointerEvents: 'none',
            whiteSpace: 'nowrap',
            boxShadow: '0 6px 20px var(--scrim)',
            zIndex: 5,
          }}
        >
          <div style={{ color: 'var(--text-dim)', marginBottom: 2 }}>{formatTooltip(activeX)}</div>
          {activePoints.map(({ s, p }) => (
            <div key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              {/* 身份由色块承担，文字始终用文本色 —— 浅色相当文字会读不清 */}
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 2,
                  background: s.color,
                  flexShrink: 0,
                }}
              />
              <span style={{ color: 'var(--text-dim)' }}>{s.label}</span>
              <span className="num" style={{ fontWeight: 650, marginLeft: 'auto' }}>
                {fmtTick(p.y)}
                {yUnit}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 图例。两条及以上必须给 —— 不能让读者只靠颜色去猜哪条是哪条 */
export function Legend({ items }: { items: { color: string; label: string }[] }) {
  return (
    <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 8 }}>
      {items.map((it) => (
        <span
          key={it.label}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12.5, color: 'var(--text-dim)' }}
        >
          <span
            style={{
              width: 10,
              height: 3,
              borderRadius: 2,
              background: it.color,
              flexShrink: 0,
            }}
          />
          {it.label}
        </span>
      ))}
    </div>
  );
}
