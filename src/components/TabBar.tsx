import { assertNever } from '../lib/assert';
import type { Tab } from '../nav';

/** 描边图标，统一 22px、1.8 线宽、圆头圆角，保证六个标签看起来是一套 */
function Icon({ name, active }: { name: Tab; active: boolean }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: active ? 2.1 : 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  switch (name) {
    case 'workout':
      return (
        <svg {...common}>
          <path d="M6.5 6.5v11M17.5 6.5v11M3.5 9.5v5M20.5 9.5v5M6.5 12h11" />
        </svg>
      );
    case 'history':
      return (
        <svg {...common}>
          <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
          <path d="M3.5 4.5v4h4" />
          <path d="M12 7.5V12l3 2" />
        </svg>
      );
    case 'progress':
      return (
        <svg {...common}>
          <path d="M3.5 17.5 9 12l3.5 3.5L20.5 7" />
          <path d="M15.5 7h5v5" />
        </svg>
      );
    case 'body':
      return (
        <svg {...common}>
          <circle cx="12" cy="5" r="2.6" />
          <path d="M12 7.6v7M8 10.5h8M12 14.6 9 20M12 14.6 15 20" />
        </svg>
      );
    case 'goals':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="12" cy="12" r="0.6" fill="currentColor" />
        </svg>
      );
    case 'ai':
      // 一句话气泡：右下角的尖角是它的尾巴
      return (
        <svg {...common}>
          <path d="M4 5.5h16v10.5H8.5L4 19.5z" />
        </svg>
      );
    default:
      // 这个 switch 以前既没有 default 也没有穷尽守卫：加了新的 Tab 成员
      // 却漏了 case，会静默渲染出一个没有图标的标签，而 tsc 一声不吭
      return assertNever(name);
  }
}

const TABS: { key: Tab; label: string }[] = [
  { key: 'workout', label: '训练' },
  { key: 'history', label: '历史' },
  { key: 'progress', label: '进步' },
  { key: 'body', label: '身体' },
  { key: 'goals', label: '目标' },
  { key: 'ai', label: 'AI' },
];

export function TabBar({ current, onChange }: { current: Tab; onChange: (t: Tab) => void }) {
  return (
    <nav className="tabbar" role="tablist">
      {TABS.map((t) => {
        const active = t.key === current;
        return (
          <button
            key={t.key}
            role="tab"
            aria-selected={active}
            className={`tabbar__item${active ? ' tabbar__item--active' : ''}`}
            onClick={() => onChange(t.key)}
          >
            <span className="tabbar__icon">
              <Icon name={t.key} active={active} />
            </span>
            {t.label}
          </button>
        );
      })}
    </nav>
  );
}
