import { useEffect, useRef, useState } from 'react';
import { getThemeId, type ThemeId } from '../../lib/theme';

/**
 * 图表配色。每套主题一份，黑曜那份就是原来的值，一个字没改。
 *
 * 分类色**按固定顺序取用，不循环**：槽位 1 是蓝/主色、2 是橙、3 是青、4 是黄。
 * 这个顺序本身就是色盲安全机制（相邻两两的 CVD ΔE 达标），不是随意排的 ——
 * 别为了「这条线好看点」把某个槽位换成别的颜色。新主题的四色同样要满足
 * 「四个槽位互不相同、对各自 surface 有足够对比」，smoke 里有一条在查。
 *
 * 为什么是具体色值而不是 CSS 变量：这些颜色最终写成 SVG 的 `fill`/`stroke`
 * 表现属性，`var()` 在表现属性里各浏览器支持不一致，不能赌。
 */
interface ChartPalette {
  surface: string;
  series1: string;
  series2: string;
  series3: string;
  series4: string;
  context: string;
  grid: string;
  axis: string;
  inkMuted: string;
  inkSecondary: string;
}

const PALETTES: Record<ThemeId, ChartPalette> = {
  obsidian: {
    surface: '#16161d',
    series1: '#3987e5',
    series2: '#d95926',
    series3: '#199e70',
    series4: '#c98500',
    context: '#898781',
    grid: '#2c2c2a',
    axis: '#383835',
    inkMuted: '#898781',
    inkSecondary: '#c3c2b7',
  },
  mist: {
    surface: '#ffffff',
    series1: '#2f6fd0',
    series2: '#c25a1f',
    series3: '#1f8a5b',
    series4: '#9a6a00',
    context: '#7d8794',
    grid: '#e2e7ee',
    axis: '#cfd6df',
    inkMuted: '#7d8794',
    inkSecondary: '#3d4753',
  },
  neon: {
    surface: '#150f1f',
    series1: '#ff3fa4',
    series2: '#3fe0ff',
    series3: '#b76bff',
    series4: '#ffd166',
    context: '#8f7aa5',
    grid: '#2a1f38',
    axis: '#3b2c4e',
    inkMuted: '#8f7aa5',
    inkSecondary: '#d9c6e8',
  },
  terracotta: {
    surface: '#fffaf4',
    series1: '#b4552d',
    series2: '#2f6f8f',
    series3: '#2f7d4f',
    series4: '#8a5a00',
    context: '#8a7565',
    grid: '#ece0d3',
    axis: '#dccab8',
    inkMuted: '#8a7565',
    inkSecondary: '#4a3627',
  },
  polar: {
    surface: '#0a0a0a',
    series1: '#e0b558',
    series2: '#6fa8ff',
    series3: '#6bd39a',
    series4: '#ff7a59',
    context: '#7a746a',
    grid: '#1f1f1f',
    axis: '#333333',
    inkMuted: '#7a746a',
    inkSecondary: '#c9c2b4',
  },
};

/** 某套主题的图表配色。给测试和选择页预览用 */
export function chartPaletteOf(theme: ThemeId): ChartPalette {
  return PALETTES[theme];
}

/**
 * 当前主题的图表配色。
 *
 * 做成 Proxy 是为了让调用点（`CHART.series1` 之类二十多处）一个字都不用改，
 * 而每次取值都按当前主题查一次。图表只在页面挂载时渲染，切主题那一刻用户
 * 在主题页上，回到图表页时组件重建、拿到的自然是新配色。
 */
export const CHART: ChartPalette = new Proxy({} as ChartPalette, {
  get: (_target, key) => PALETTES[getThemeId()][key as keyof ChartPalette],
});

/**
 * 第 n 个分类槽位（0 起）。超过 4 个分项没有槽位可用 ——
 * 指标的分项数上限就是 4（MAX_COMPONENTS），这里不会真的溢出。
 */
export function seriesColor(index: number): string {
  const slots = [CHART.series1, CHART.series2, CHART.series3, CHART.series4];
  return slots[index] ?? CHART.context;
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
