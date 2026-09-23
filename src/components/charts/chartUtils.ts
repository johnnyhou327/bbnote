import { useEffect, useRef, useState } from 'react';

/**
 * 图表配色。取自 dataviz skill 参考调色板的深色列，针对本应用的深色面 #16161d 校验过。
 *
 * 分类色**按固定顺序取用，不循环**：槽位 1 是蓝、2 是橙、3 是青、4 是黄。
 * 这个顺序本身就是色盲安全机制（相邻两两的 CVD ΔE 8.4，达标），不是随意排的 ——
 * 别为了「这条线好看点」把某个槽位换成别的颜色。
 *
 * 四个槽位都跑过校验器：亮度带、彩度下限、相邻 CVD 分离度、常视分离度、
 * 对 #16161d 的对比度全部通过。四色同时出现时再接上图例和「看表格」视图，
 * 颜色就不是唯一的身份线索了。
 */
export const CHART = {
  surface: '#16161d',
  /** 分类槽位 1 */
  series1: '#3987e5',
  /** 分类槽位 2 */
  series2: '#d95926',
  /** 分类槽位 3 */
  series3: '#199e70',
  /** 分类槽位 4 */
  series4: '#c98500',
  /** 上下文/次要数据。刻意用中性灰而非第二个分类色 —— 它是同一个量的原始观测，
   *  不是另一个「身份」，配上第二个色相会暗示两者是并列关系 */
  context: '#898781',
  grid: '#2c2c2a',
  axis: '#383835',
  inkMuted: '#898781',
  inkSecondary: '#c3c2b7',
} as const;

/**
 * 第 n 个分类槽位（0 起）。超过 4 个分项没有槽位可用 ——
 * 指标的分项数上限就是 4（MAX_COMPONENTS），这里不会真的溢出。
 */
export const SERIES_SLOTS = [CHART.series1, CHART.series2, CHART.series3, CHART.series4] as const;

export function seriesColor(index: number): string {
  return SERIES_SLOTS[index] ?? CHART.context;
}

/** 容器宽度。SVG 用真实像素宽渲染，而不是靠 viewBox 缩放 —— 缩放会把 2px 线宽和字号一起拉变形 */
export function useMeasure<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === 'number' && w > 0) setWidth(w);
    });
    ro.observe(el);
    setWidth(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);

  return { ref, width };
}

/** 把数值域取整成人眼舒服的刻度：0 / 500 / 1000，而不是 0 / 483 / 966 */
export function niceScale(min: number, max: number, tickCount = 4): { min: number; max: number; ticks: number[] } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, ticks: [0, 1] };
  }
  if (min === max) {
    // 全平的数据。给一个对称的余量，否则线会贴在边框上
    const pad = Math.abs(min) > 1 ? Math.abs(min) * 0.1 : 1;
    min -= pad;
    max += pad;
  }
  const span = max - min;
  const rawStep = span / Math.max(1, tickCount);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;

  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  // 用乘法而非累加，避免浮点误差累积出 99.99999999 这样的刻度
  for (let i = 0; niceMin + i * step <= niceMax + step * 1e-9; i++) {
    ticks.push(Number((niceMin + i * step).toFixed(6)));
  }
  return { min: niceMin, max: niceMax, ticks };
}

/** 刻度数字去掉多余小数位：12 而不是 12.0 */
export function fmtTick(v: number): string {
  if (Math.abs(v) >= 1000) return v.toLocaleString('zh-CN');
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(1)));
}

export function fmtWeight(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}
