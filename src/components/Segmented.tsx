import type { ReactNode } from 'react';

/**
 * 页内分段控件（iOS 那种 segmented control）。
 *
 * 和 `ui.tsx` 的 `ChipGroup` 的分工，别混用：
 * - `ChipGroup` 是「多选一，选项可能十几项、要换行、每项宽度按内容走」；
 * - 这里是「两三项、等宽、用来切换同一块区域的内容」。
 *
 * 全 App 的圆角药丸在改版时收敛到只剩这一类控件（见 global.css 的令牌注释）。
 * 所以它的圆角用 `--radius-sm` 而不是 `999px`，靠 padding 撑出滑块感。
 *
 * `role="tablist"` / `role="tab"` 和 `TabBar` 同一个写法。两边都是「切换一块
 * 内容」，读屏念出来的是「选项卡，已选中」，比 `aria-pressed` 的「按钮，已按下」
 * 更贴近实际行为。
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  small,
}: {
  /** 这个控件自己不显示标题，所以必须有一个名字给读屏 */
  label: string;
  options: { value: T; label: ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  /**
   * 小一号。用于同屏出现两个分段控件的场合（历史页：上面那个切视图、
   * 下面那个切时间窗）。一样大的两个并排，用户分不出哪个是「换一页」。
   */
  small?: boolean;
}) {
  return (
    <div className={`seg${small ? ' seg--sm' : ''}`} role="tablist" aria-label={label}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={active}
            className={`seg__item${active ? ' seg__item--active' : ''}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
