/**
 * 界面用的一组描边图标，24×24、圆头圆角，和 TabBar 里那套是同一个语言。
 *
 * 存在的理由：这些位置原来放的是 emoji（📓 🔌 💬 🏆 …）。emoji 由系统字体
 * 渲染，颜色、线宽、留白都控制不了，在一套暗色线条界面里是几块彩色异物；
 * 同一个「搜索」在不同系统上还会长得完全不一样。
 */
import { assertNever } from '../lib/assert';

export type IconName =
  | 'search'
  | 'chart'
  | 'trend'
  | 'plug'
  | 'barbell'
  | 'notebook'
  | 'scale'
  | 'chat'
  | 'target'
  | 'trophy'
  | 'list'
  | 'warning'
  | 'check'
  | 'settings'
  | 'phone'
  | 'mic'
  | 'paperclip'
  | 'image';

export function AppIcon({
  name,
  size = 40,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  // 放大到 40px 时 1.8 的线宽会显得又粗又糊（它按 viewBox 等比放大），
  // 所以大图标用细一档的线
  const strokeWidth = size >= 32 ? 1.5 : 1.8;
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    className,
  };

  switch (name) {
    case 'search':
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="M15.8 15.8 20.5 20.5" />
        </svg>
      );

    case 'chart':
      return (
        <svg {...common}>
          <path d="M4 20h16" />
          <path d="M7.5 20v-6M12 20V6M16.5 20v-9" />
        </svg>
      );

    case 'trend':
      return (
        <svg {...common}>
          <path d="M4 4v16h16" />
          <path d="M7.5 15.5 11 11l2.5 2.5L19 8" />
        </svg>
      );

    case 'plug':
      // 插头：两根脚 + 身体 + 一段线
      return (
        <svg {...common}>
          <path d="M9.5 3.5v4M14.5 3.5v4" />
          <path d="M6.5 7.5h11v3.5a5.5 5.5 0 0 1-11 0z" />
          <path d="M12 16.5v4" />
        </svg>
      );

    case 'barbell':
      return (
        <svg {...common}>
          <path d="M3.5 10v4M6.5 7v10M17.5 7v10M20.5 10v4" />
          <path d="M6.5 12h11" />
        </svg>
      );

    case 'notebook':
      return (
        <svg {...common}>
          <path d="M5.5 4.5h13v15h-13z" />
          <path d="M9.5 4.5v15" />
          <path d="M12.5 9h3.5M12.5 12.5h3.5" />
        </svg>
      );

    case 'scale':
      // 体重秤：外壳 + 一个弧形表盘 + 指针
      return (
        <svg {...common}>
          <path d="M4.5 5.5h15v13h-15z" />
          <path d="M8.5 12.5a3.5 3.5 0 0 1 7 0" />
          <path d="m12 12.5 2-2" />
        </svg>
      );

    case 'chat':
      return (
        <svg {...common}>
          <path d="M4.5 6a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H9.5L5 19z" />
        </svg>
      );

    case 'target':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="12" cy="12" r="0.6" fill="currentColor" />
        </svg>
      );

    case 'trophy':
      return (
        <svg {...common}>
          <path d="M7.5 4h9v4.5a4.5 4.5 0 0 1-9 0z" />
          <path d="M7.5 5.5H5a2.5 2.5 0 0 0 2.5 2.5" />
          <path d="M16.5 5.5H19a2.5 2.5 0 0 1-2.5 2.5" />
          <path d="M12 13v3.5" />
          <path d="M8.5 19.5h7" />
        </svg>
      );

    case 'list':
      // 剪贴板：一块板 + 顶部的夹子 + 两行字
      return (
        <svg {...common}>
          <path d="M9 4.5H7.5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-12a2 2 0 0 0-2-2H15" />
          <path d="M9 3.5h6v3H9z" />
          <path d="M9 11h6M9 14.5h4" />
        </svg>
      );

    case 'warning':
      return (
        <svg {...common}>
          <path d="M12 4.2 21 19.8H3z" />
          <path d="M12 10v4" />
          <path d="M12 16.6h.01" />
        </svg>
      );

    case 'check':
      return (
        <svg {...common}>
          <path d="m5 12.5 4.8 4.8L19 7" />
        </svg>
      );

    case 'settings':
      // 两条滑杆，不是齿轮。齿轮只能用"中心圈 + 八根辐条"来画，
      // 而那个形状在 20px 下和太阳图标一模一样 —— 摆在标题栏右上角
      // 会被读成「切换主题」，是个会骗人的图标
      return (
        <svg {...common}>
          <path d="M3.5 8h5.2M15.3 8h5.2" />
          <circle cx="12" cy="8" r="2.6" />
          <path d="M3.5 16h1.6M12.9 16h7.6" />
          <circle cx="9" cy="16" r="2.6" />
        </svg>
      );

    case 'phone':
      // 「添加到主屏幕」提示用：机身 + 一个向下的箭头
      return (
        <svg {...common}>
          <path d="M7.5 3.5h9a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1.5-1.5z" />
          <path d="M12 7v5.5" />
          <path d="M9.8 10.3 12 12.5l2.2-2.2" />
        </svg>
      );

    case 'mic':
      // 一支立着的麦克风：话筒 + 下方半圆托 + 一根短杆
      return (
        <svg {...common}>
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
          <path d="M12 17.5V21" />
        </svg>
      );

    case 'paperclip':
      // 回形针：导入文稿/字幕
      return (
        <svg {...common}>
          <path d="M20 11.5 12.3 19.2a4.5 4.5 0 0 1-6.4-6.4l8.3-8.3a3 3 0 0 1 4.2 4.2l-8 8a1.5 1.5 0 0 1-2.1-2.1l7.3-7.3" />
        </svg>
      );

    case 'image':
      // 相册：聊天里发图片
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m4 17 4.5-4.5a2 2 0 0 1 2.8 0L16 17" />
          <path d="m14 15 1.8-1.8a2 2 0 0 1 2.8 0L21 15.5" />
        </svg>
      );

    default:
      // 加了新的 IconName 却漏了 case 时，这里当场编译不过 ——
      // 而不是在界面上静默渲染出一个空位（TabBar 里踩过同一个坑）
      return assertNever(name);
  }
}
