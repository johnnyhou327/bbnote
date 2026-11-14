import { useSyncExternalStore } from 'react';

/**
 * 主题。
 *
 * 颜色值只有一份来源：`src/styles/global.css` 里的 `[data-theme='...']` 块。
 * 这里只放「有哪些主题、叫什么、怎么切换」，不重复写一套色板 —— 两处色板
 * 迟早会不一致，而不一致的表现是某个主题里出现一个别的主题的蓝。
 *
 * 偏好存 localStorage 而不是 AppSettings：设置是 IndexedDB 里的异步数据，
 * 等它加载完再上主题，用户会先看见一帧旧配色。localStorage 在首帧之前就能读。
 */

export type ThemeId = 'obsidian' | 'steel' | 'concrete' | 'stone' | 'leather' | 'wood';

export const DEFAULT_THEME: ThemeId = 'obsidian';
export const THEME_STORAGE_KEY = 'bbnote.theme';

export interface ThemeMeta {
  id: ThemeId;
  name: string;
  tagline: string;
  scheme: 'dark' | 'light';
  /** 地址栏/状态栏底色，必须等于该主题的 --bg（测试守着） */
  themeColor: string;
  /** 选择页上的四个色点：背景 / 卡片 / 主色 / 强调色 */
  swatches: [string, string, string, string];
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'obsidian',
    name: '黑曜',
    tagline: '最初的样子，冷调深色、没有材质',
    scheme: 'dark',
    themeColor: '#0b0b0f',
    swatches: ['#0b0b0f', '#1e1e27', '#5b8cff', '#ffb340'],
  },
  {
    id: 'steel',
    name: '铁板',
    tagline: '防滑花纹钢板，冷灰',
    scheme: 'dark',
    themeColor: '#111214',
    swatches: ['#111214', '#1f2226', '#6f9bd1', '#e3ab55'],
  },
  {
    id: 'concrete',
    name: '水泥',
    tagline: '抹过的水泥墙，暖灰',
    scheme: 'light',
    themeColor: '#d5cec3',
    swatches: ['#d5cec3', '#e2dcd2', '#8c5a2c', '#8a6512'],
  },
  {
    id: 'stone',
    name: '黑石',
    tagline: '近黑的大理石，褐色石纹',
    scheme: 'dark',
    themeColor: '#0d0b09',
    swatches: ['#0d0b09', '#1c1813', '#c98a4b', '#e0c060'],
  },
  {
    id: 'leather',
    name: '皮质',
    tagline: '棕色牛皮的粒面，暖棕',
    scheme: 'dark',
    themeColor: '#2b1b11',
    swatches: ['#2b1b11', '#3f2a1c', '#d9a25e', '#ffd479'],
  },
  {
    id: 'wood',
    name: '木板',
    tagline: '浅色松木横板墙，米白',
    scheme: 'light',
    themeColor: '#e6e1d8',
    swatches: ['#e6e1d8', '#ece6dc', '#9a5f2a', '#8a6512'],
  },
];

export const THEME_IDS: ThemeId[] = THEMES.map((t) => t.id);

export function isThemeId(v: unknown): v is ThemeId {
  return typeof v === 'string' && (THEME_IDS as string[]).includes(v);
}

export function resolveTheme(v: unknown): ThemeId {
  return isThemeId(v) ? v : DEFAULT_THEME;
}

export function themeMeta(id: ThemeId): ThemeMeta {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!;
}

// ── 当前主题 ─────────────────────────────────────────────

let listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function getThemeId(): ThemeId {
  try {
    return resolveTheme(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    // 隐私模式/被禁用时 localStorage 会抛
    return DEFAULT_THEME;
  }
}

/**
 * 应用主题：写 html[data-theme]（CSS 从这里取色）、地址栏底色、localStorage。
 * 在首帧之前调用（main.tsx），也在用户点选时调用。
 */
export function applyTheme(id: ThemeId): void {
  const t = resolveTheme(id);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, t);
  } catch {
    // 存不下也不影响本次显示
  }
  if (typeof document !== 'undefined') {
    document.documentElement.dataset['theme'] = t;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', themeMeta(t).themeColor);
  }
  syncStatusBar(t);
  emit();
}

/**
 * iOS 状态栏文字颜色。浅色主题要深色字，否则白字打在米白背景上看不见。
 * 插件是动态 import 的：render.tsx 在 Node 里加载本文件，静态引入会当场炸。
 * 插件没注册/调用失败都无所谓，页面本身照样是对的。
 */
function syncStatusBar(t: ThemeId): void {
  const cap = (globalThis as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  if (!cap?.isNativePlatform?.()) return;
  const darkText = themeMeta(t).scheme === 'light';
  void import('@capacitor/status-bar')
    .then(({ StatusBar, Style }) =>
      StatusBar.setStyle({ style: darkText ? Style.Dark : Style.Light }),
    )
    .catch(() => {});
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 当前主题。用在需要跟着主题重绘的地方（选择页的高亮、设置页的文案） */
export function useThemeId(): ThemeId {
  return useSyncExternalStore(subscribe, getThemeId, () => DEFAULT_THEME);
}

/**
 * 主题必须覆盖的全部令牌（`global.css` 的 `:root` 与每个主题块）：23 个颜色
 * 加 1 个背景质地。smoke 拿它做两件事：每个块是否齐全、有没有引用了不存在的
 * 令牌。新增/删除令牌时，这里和 CSS 要一起改 —— 那条断言就是防止漏改的。
 *
 * 背景质地不再是一段内联 SVG，而是 `src/styles/textures/` 下的真实材质照片
 * （铁板 / 水泥 / 黑石 / 皮质 / 木板）；黑曜没有质地，值是 `none`。
 */
export const THEME_TOKENS = [
  'bg',
  'surface',
  'surface-2',
  'surface-3',
  'border',
  'border-strong',
  'text',
  'text-dim',
  'text-faint',
  'accent',
  'accent-dim',
  'accent-ink',
  'gold',
  'gold-dim',
  'green',
  'green-dim',
  'red',
  'red-dim',
  'scrim',
  'badge-accent-text',
  'banner-accent-text',
  'banner-warn-text',
  'gold-ink',
  'bg-texture',
] as const;
