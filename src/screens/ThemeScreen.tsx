import { AppIcon } from '../components/icons';
import { Header } from '../components/ui';
import { useNav } from '../nav';
import { THEMES, applyTheme, useThemeId, type ThemeId } from '../lib/theme';

/**
 * 主题选择页。
 *
 * 点一下立即生效，没有「保存」按钮 —— 主题是看一眼就知道要不要的东西，
 * 多一步确认只会让人来回点两次。也只影响这台设备：偏好存 localStorage，
 * 不进备份、不上传。
 *
 * 色点用的是色板上写死的具体色值（THEMES 里的 swatches），不是 CSS 变量：
 * 这一页要在当前主题下同时展示**别的**主题长什么样。
 */
export function ThemeScreen() {
  const nav = useNav();
  const current = useThemeId();

  const choose = (id: ThemeId) => {
    applyTheme(id);
  };

  return (
    <>
      <Header title="主题" onBack={() => nav.back()} />
      <div className="screen">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {THEMES.map((t) => {
            const active = current === t.id;
            return (
              <button
                key={t.id}
                className={`card theme-card${active ? ' theme-card--active' : ''}`}
                aria-pressed={active}
                aria-label={`主题 ${t.name}`}
                style={{
                  width: '100%',
                  textAlign: 'left',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  minHeight: 64,
                }}
                onClick={() => choose(t.id)}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontSize: 16.5, fontWeight: 650 }}>{t.name}</span>
                    {active && <AppIcon name="check" size={16} />}
                  </div>
                  <div
                    style={{ marginTop: 3, fontSize: 12.5, color: 'var(--text-faint)' }}
                  >
                    {t.tagline} · {t.texture}质地
                  </div>
                </div>
                <div className="theme-swatches" aria-hidden="true">
                  {t.swatches.map((c) => (
                    <span key={c} className="theme-swatch" style={{ background: c }} />
                  ))}
                </div>
              </button>
            );
          })}
        </div>

        <div
          style={{
            marginTop: 16,
            fontSize: 12.5,
            color: 'var(--text-faint)',
            lineHeight: 1.7,
          }}
        >
          点一下立即生效，只影响这台设备。五套主题除了配色，背景质地也各不相同
          （岩石 / 磨砂 / 拉丝金属 / 木纹 / 皮革）。主题偏好不进备份文件；
          换设备后默认回到「黑曜」。
        </div>
      </div>
    </>
  );
}
