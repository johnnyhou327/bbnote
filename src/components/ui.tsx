import { useEffect, type ReactNode } from 'react';
import { AppIcon, type IconName } from './icons';

export function Header({
  title,
  sub,
  onBack,
  onTitleTap,
  actions,
}: {
  title: string;
  sub?: string;
  onBack?: () => void;
  /** 传入后标题变成可点击（用于重命名），并显示一个铅笔提示 */
  onTitleTap?: () => void;
  actions?: ReactNode;
}) {
  const titleNode = (
    <>
      <div className="header__title">
        {title}
        {onTitleTap && (
          <span style={{ fontSize: 14.5, color: 'var(--text-faint)', marginLeft: 5 }}>✎</span>
        )}
      </div>
      {sub && <div className="header__sub">{sub}</div>}
    </>
  );

  return (
    <div className="header">
      {/* flex: 1 把标题一侧撑满剩余宽度，右侧 actions 才不会被长标题挤扁。
          少一个 minWidth: 0，省略号就不生效（flex 子项默认不肯缩到内容宽度以下） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
        {onBack && (
          <button
            className="btn btn--ghost"
            onClick={onBack}
            aria-label="返回"
            style={{ minHeight: 36, padding: '0 8px', marginLeft: -8, fontSize: 17, flexShrink: 0 }}
          >
            ‹
          </button>
        )}
        {onTitleTap ? (
          <button
            onClick={onTitleTap}
            style={{ flex: 1, minWidth: 0, textAlign: 'left' }}
            aria-label={`重命名：${title}`}
          >
            {titleNode}
          </button>
        ) : (
          <div style={{ flex: 1, minWidth: 0 }}>{titleNode}</div>
        )}
      </div>
      {actions && <div className="header__actions">{actions}</div>}
    </div>
  );
}

export function Empty({
  icon,
  title,
  body,
  action,
}: {
  /** 取 icons.tsx 里的名字，不是 emoji —— 见那个文件的头注释 */
  icon: IconName;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty__icon">
        <AppIcon name={icon} size={40} />
      </div>
      <div className="empty__title">{title}</div>
      {body && <div className="empty__body">{body}</div>}
      {action && <div style={{ marginTop: 16 }}>{action}</div>}
    </div>
  );
}

export function Sheet({
  title,
  onClose,
  children,
  footer,
  hideClose,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /**
   * 隐藏表头那个「关闭」。
   * 只在 footer 里已经有一个语义明确的关闭按钮时才用（比如多选动作的「完成（3）」）——
   * 两个关闭按钮并排，用户会分不清哪个才是「选完了」
   */
  hideClose?: boolean;
}) {
  // 弹出层打开时锁定背后页面的滚动
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  return (
    <>
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sheet__grabber" />
        <div className="sheet__head">
          <div className="sheet__title">{title}</div>
          {/* 占位：没有关闭按钮时保持标题左对齐，否则标题会被挤到中间 */}
          {hideClose ? <span style={{ width: 8 }} /> : (
            <button className="btn btn--ghost" onClick={onClose} style={{ minHeight: 36 }}>
              关闭
            </button>
          )}
        </div>
        <div className="sheet__body">{children}</div>
        {footer && (
          <div
            style={{
              padding: '12px 16px',
              borderTop: '1px solid var(--border)',
              flexShrink: 0,
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </>
  );
}

/** 确认对话框。删除类操作一律走它，iOS 上没有原生的 window.confirm 样式，自绘更可控 */
export function ConfirmSheet({
  title,
  message,
  confirmLabel = '确认',
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={title} onClose={onClose}>
      <p style={{ margin: '0 0 18px', lineHeight: 1.6, color: 'var(--text-dim)', fontSize: 15.5 }}>
        {message}
      </p>
      <div className="btn-row">
        <button className="btn btn--block" onClick={onClose}>
          取消
        </button>
        <button
          className={`btn btn--block ${danger ? 'btn--danger' : 'btn--primary'}`}
          style={danger ? { border: '1px solid var(--border)', color: 'var(--red)' } : undefined}
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {confirmLabel}
        </button>
      </div>
    </Sheet>
  );
}

export function Stat({
  label,
  value,
  unit,
  hint,
  tone,
}: {
  label: string;
  value: string | number | null | undefined;
  unit?: string;
  hint?: string;
  tone?: 'accent' | 'gold' | 'green' | 'dim';
}) {
  const color =
    tone === 'accent'
      ? 'var(--accent)'
      : tone === 'gold'
        ? 'var(--gold)'
        : tone === 'green'
          ? 'var(--green)'
          : tone === 'dim'
            ? 'var(--text-dim)'
            : 'var(--text)';
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 4 }}>{label}</div>
      <div
        className="num"
        style={{ fontSize: 23, fontWeight: 700, color, letterSpacing: '-0.02em' }}
      >
        {value === null || value === undefined || value === '' ? '—' : value}
        {unit && value !== null && value !== undefined && value !== '' && (
          <span style={{ fontSize: 13.5, fontWeight: 500, color: 'var(--text-faint)', marginLeft: 3 }}>
            {unit}
          </span>
        )}
      </div>
      {hint && <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginTop: 3 }}>{hint}</div>}
    </div>
  );
}

export function StatRow({ children }: { children: ReactNode }) {
  return <div style={{ display: 'flex', gap: 12 }}>{children}</div>;
}

/**
 * 两列数字网格。
 *
 * 三个指标排一行是上限 —— 再往里加，手机宽度下每格只剩几十像素，
 * 数值和单位会各自折行，「71.5」和「kg」上下分开就读不出是一个数了。
 * 超过三项就换这个：宽度由网格定死，不靠 flex 均分。
 */
export function StatGrid({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px 12px' }}>
      {children}
    </div>
  );
}

/**
 * 单选芯片组。
 *
 * 定义在模块作用域而非组件内部 —— 放在组件里每次渲染都会重新创建组件类型，
 * React 会把整组按钮卸载重建，输入焦点和动画都会丢。
 */
export function ChipGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
  labels,
  hint,
}: {
  label: string;
  options: T[];
  value: T;
  onChange: (v: T) => void;
  labels?: Record<string, string>;
  hint?: string;
}) {
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 8 }}>{label}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {options.map((o) => (
          <button
            key={o}
            className="btn"
            onClick={() => onChange(o)}
            aria-pressed={value === o}
            style={{
              minHeight: 40,
              fontSize: 14.5,
              padding: '0 12px',
              background: value === o ? 'var(--accent)' : 'var(--surface-2)',
              borderColor: value === o ? 'var(--accent)' : 'var(--border)',
            }}
          >
            {labels?.[String(o)] ?? o}
          </button>
        ))}
      </div>
      {hint && (
        <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
          {hint}
        </div>
      )}
    </div>
  );
}
