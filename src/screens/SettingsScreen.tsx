import { useEffect, useRef, useState } from 'react';
import { exportBackup, importBackup, updateSettings } from '../db/repo';
import { AppIcon } from '../components/icons';
import type { BackupFile } from '../db/types';
import { ConfirmSheet, Header } from '../components/ui';
import { useSettings } from '../hooks/useData';
import { useNav } from '../nav';
import { ageOn, backupFilename, humanDay, todayStr } from '../lib/date';
import { isNative } from '../lib/platform';
import { themeMeta, useThemeId } from '../lib/theme';
import { APP_VERSION } from '../lib/version';

/** 是否以主屏幕 App 的形式运行。这直接决定了数据会不会被 Safari 清掉 */
function useStandalone(): boolean {
  const [standalone, setStandalone] = useState(false);
  useEffect(() => {
    const nav = window.navigator as Navigator & { standalone?: boolean };
    setStandalone(
      window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true,
    );
  }, []);
  return standalone;
}

/**
 * 原生下的导出：写进 app 的 Documents，再交给系统分享面板。
 *
 * 插件一律动态 import。SettingsScreen 会被 scripts/render.tsx（Node + jsdom）
 * 加载，静态引入插件会让那个 harness 一启动就求值 @capacitor/filesystem。
 *
 * 落点选 Documents 而不是 Cache：Cache 会被 iOS 在存储紧张时回收，那不是备份
 * 该待的地方。Documents 在开了 UIFileSharingEnabled 之后会直接出现在「文件」
 * app 里，不走分享面板也能自己拖走。
 */
async function exportBackupNative(filename: string, json: string): Promise<void> {
  const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem');
  const { Share } = await import('@capacitor/share');

  const { uri } = await Filesystem.writeFile({
    path: filename,
    data: json,
    directory: Directory.Documents,
    encoding: Encoding.UTF8,
  });

  // 写成功之后的分享只是加分项：用户取消不该报错，而且此时文件已经落盘、
  // 「文件」app 里看得到，确实没什么可报的。写失败才会走到外层 catch
  try {
    await Share.share({ files: [uri], title: 'bbnote 备份', dialogTitle: '导出 bbnote 备份' });
  } catch {
    // 忽略：备份已经写好了
  }
}

/**
 * 网页下的导出，保持原样。
 *
 * 注意这套在 Capacitor 的 WKWebView 里是**坏的**：canShare({files}) 通常为
 * false、`<a download>` 不被支持 —— 于是它什么都不做，而调用方照样显示
 * 「备份已导出」。所以原生分支必须走上面那条，不能靠这条兜底。
 */
async function exportBackupWeb(filename: string, json: string): Promise<void> {
  const file = new File([json], filename, { type: 'application/json' });

  // iOS 上优先走分享面板：可以直接「存储到文件」放进 iCloud Drive。
  // 直接下载在 iOS Safari 上会落到下载目录，用户不容易找到
  const navShare = navigator as Navigator & {
    canShare?: (d: { files: File[] }) => boolean;
    share?: (d: { files: File[]; title?: string }) => Promise<void>;
  };
  if (navShare.canShare?.({ files: [file] }) && navShare.share) {
    await navShare.share({ files: [file], title: 'bbnote 备份' });
    return;
  }

  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface StorageInfo {
  usage?: number;
  quota?: number;
}

export function SettingsScreen() {
  const nav = useNav();
  const settings = useSettings();
  const themeId = useThemeId();
  const age = settings?.birthday ? ageOn(settings.birthday, new Date()) : null;
  const standalone = useStandalone();
  const native = isNative();
  const [storage, setStorage] = useState<StorageInfo>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [pendingImport, setPendingImport] = useState<BackupFile | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const nav2 = navigator as Navigator & {
      storage?: { estimate?: () => Promise<StorageInfo>; persisted?: () => Promise<boolean> };
    };
    void nav2.storage?.estimate?.().then(setStorage).catch(() => {});

    // Safari 上这个 API 基本无效，调用只是为了碰碰运气，失败无所谓。
    // 真正靠得住的是「添加到主屏幕」和定期导出备份这两件事。
    try {
      const persist = (nav2.storage as unknown as { persist?: () => Promise<boolean> })?.persist;
      if (typeof persist === 'function') void persist.call(nav2.storage).catch(() => {});
    } catch {
      // 忽略
    }
  }, []);

  const doExport = async () => {
    setBusy('export');
    try {
      const backup = await exportBackup();
      const json = JSON.stringify(backup, null, 2);
      // 本地日期，不是 UTC —— 理由写在 backupFilename 的注释里
      const filename = backupFilename(new Date());

      if (isNative()) {
        await exportBackupNative(filename, json);
      } else {
        await exportBackupWeb(filename, json);
      }

      await updateSettings({ lastBackupAt: Date.now() });
      setMessage({ tone: 'ok', text: '备份已导出' });
    } catch (err) {
      // 用户在分享面板点了取消不是错误，不该弹报错
      const aborted = err instanceof Error && err.name === 'AbortError';
      if (!aborted) setMessage({ tone: 'warn', text: '导出失败，请重试' });
    } finally {
      setBusy(null);
    }
  };

  const onPickFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy('import');
    try {
      const text = await f.text();
      const parsed = JSON.parse(text) as BackupFile;
      setPendingImport(parsed);
    } catch {
      setMessage({ tone: 'warn', text: '这个文件读不出来，确认是 bbnote 导出的备份吗？' });
    } finally {
      setBusy(null);
    }
  };

  const usageMb = storage.usage ? (storage.usage / 1024 / 1024).toFixed(1) : null;

  return (
    <>
      <Header title="设置" onBack={() => nav.back()} />
      <div className="screen">
        {/* 原生 app 里这条整段不渲染。WKWebView 里 matchMedia('(display-mode:
            standalone)') 与 navigator.standalone 都是 false，不特判的话，一个
            已经装在主屏幕上的 app 会叫用户去「添加到主屏幕」。 */}
        {!native && !standalone && (
          <div className="banner banner--warn">
            <AppIcon name="phone" size={22} />
            <div className="banner__body">
              <div className="banner__title">请先添加到主屏幕</div>
              现在是在 Safari 标签页里运行。Safari 会清除 7 天未访问的网站数据，
              添加成主屏幕 App 后才不受这条规则影响。点底部分享按钮 → “添加到主屏幕”。
            </div>
          </div>
        )}

        {message && (
          <div className={`banner banner--${message.tone === 'ok' ? 'accent' : 'warn'}`}>
            <AppIcon name={message.tone === 'ok' ? 'check' : 'warning'} size={22} />
            <div className="banner__body">{message.text}</div>
            <button className="btn btn--ghost" onClick={() => setMessage(null)}>
              好
            </button>
          </div>
        )}

        <div className="section-label">个人</div>
        <div className="card card--flush">
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.push({ name: 'avatar' })}
          >
            <div className="row__main">
              <div className="row__title">头像</div>
              <div className="row__sub">{settings?.avatarDataUrl ? '已设置' : '未设置'}</div>
            </div>
            {settings?.avatarDataUrl ? (
              <img className="avatar" src={settings.avatarDataUrl} alt="当前头像" />
            ) : (
              <span className="row__chevron">›</span>
            )}
          </button>
        </div>

        <div className="card card--flush" style={{ marginTop: 10 }}>
          <div className="field">
            <div className="field__label">生日</div>
            <input
              className="input"
              type="date"
              min="1900-01-01"
              max={todayStr()}
              aria-label="生日"
              value={settings?.birthday ?? ''}
              onChange={(e) => void updateSettings({ birthday: e.target.value || null })}
            />
            <span className="field__suffix" style={{ color: 'var(--text-dim)' }}>
              {age === null ? '—' : `年龄 ${age} 岁`}
            </span>
          </div>
          <div className="field">
            <div className="field__label">
              性别
              <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginTop: 2 }}>
                体脂公式和部分分析要用
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {(['male', 'female'] as const).map((s) => (
                <button
                  key={s}
                  className="btn"
                  aria-pressed={settings?.sex === s}
                  aria-label={s === 'male' ? '性别 男' : '性别 女'}
                  style={{
                    minHeight: 40,
                    fontSize: 14.5,
                    padding: '0 14px',
                    background: settings?.sex === s ? 'var(--accent)' : 'var(--surface-2)',
                    borderColor: settings?.sex === s ? 'var(--accent)' : 'var(--border)',
                    color: settings?.sex === s ? 'var(--accent-ink)' : 'var(--text)',
                  }}
                  onClick={() => void updateSettings({ sex: s })}
                >
                  {s === 'male' ? '男' : '女'}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <div className="field__label">身高</div>
            <input
              className="input input--num"
              inputMode="decimal"
              value={settings?.heightCm ?? ''}
              placeholder="未设置"
              onChange={(e) =>
                void updateSettings({
                  heightCm: e.target.value.trim() === '' ? null : Number(e.target.value),
                })
              }
            />
            <span className="field__suffix">cm</span>
          </div>
          <div className="field">
            <div className="field__label">
              默认组间休息
              <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginTop: 2 }}>
                记录一组后自动开始倒计时
              </div>
            </div>
            <input
              className="input input--num"
              inputMode="numeric"
              value={settings?.defaultRestSec ?? 90}
              onChange={(e) =>
                void updateSettings({ defaultRestSec: Math.max(0, Number(e.target.value) || 0) })
              }
            />
            <span className="field__suffix">秒</span>
          </div>
        </div>

        <div className="section-label">外观</div>
        <div className="card card--flush">
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.push({ name: 'theme' })}
          >
            <div className="row__main">
              <div className="row__title">主题</div>
              <div className="row__sub">当前：{themeMeta(themeId).name}</div>
            </div>
            <span className="row__chevron">›</span>
          </button>
        </div>

        <div className="section-label">AI 助手</div>
        <div className="card card--flush">
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.push({ name: 'ai-providers' })}
          >
            <div className="row__main">
              <div className="row__title">模型配置</div>
              <div className="row__sub">填服务商地址、Key 和模型名，可以存多份</div>
            </div>
            <span className="row__chevron">›</span>
          </button>
        </div>
        <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.7 }}>
          聊天时会把你要发送的数据直接发给这里填的服务商。除此外本应用不发任何请求，
          也不会在后台自动联网。API Key 不进备份文件。
        </div>

        <div className="section-label">备份</div>
        <div className="card">
          <div style={{ fontSize: 14.5, lineHeight: 1.65, color: 'var(--text-dim)' }}>
            数据只存在这台手机上，没有上传到任何服务器。
            开启 AI 助手后，你选择发送的数据会直接发给模型服务商。
            {/* 这条备份提醒在两种平台下成立的理由不同：网页版是怕 Safari 清数据，
                原生版是怕卸载 app（以及免费签名 7 天到期后重装）。提醒本身都要有 */}
            {native
              ? '但数据只在这一台设备上，删除 app 就会一起没了，所以请定期导出备份。'
              : '但 iOS 会在长期不打开后清除网站数据，所以请定期导出备份。'}
            <br />
            <br />
            上次备份：
            <strong style={{ color: 'var(--text)' }}>
              {settings?.lastBackupAt ? humanDay(settings.lastBackupAt) : '从未备份'}
            </strong>
            {usageMb && (
              <>
                <br />
                已用存储：<strong style={{ color: 'var(--text)' }}>{usageMb} MB</strong>
              </>
            )}
          </div>

          <button
            className="btn btn--primary btn--block"
            style={{ marginTop: 14 }}
            disabled={busy === 'export'}
            onClick={() => void doExport()}
          >
            {busy === 'export' ? '导出中…' : '导出备份'}
          </button>

          <button
            className="btn btn--block"
            style={{ marginTop: 8 }}
            disabled={busy === 'import'}
            onClick={() => fileRef.current?.click()}
          >
            从备份导入
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              void onPickFile(e.target.files?.[0]);
              // 清空 value，否则连续选同一个文件不会触发 change
              e.target.value = '';
            }}
          />

          <div style={{ marginTop: 12, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            导入是「合并」不是「覆盖」：同一份记录以更新时间较新的为准，
            所以导入旧备份不会把你手机上更新的数据抹掉。
          </div>
        </div>

        <div className="section-label">关于</div>
        <div className="card card--flush">
          <div className="row">
            <div className="row__main">
              <div className="row__title">bbnote</div>
              <div className="row__sub">v{APP_VERSION} · 数据保存在本机；使用 AI 助手时会联网</div>
            </div>
          </div>
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.push({ name: 'exercises' })}
          >
            <div className="row__main">
              <div className="row__title">管理动作库</div>
              <div className="row__sub">新建、编辑、归档训练动作</div>
            </div>
            <span className="row__chevron">›</span>
          </button>
          <button
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left' }}
            onClick={() => nav.push({ name: 'measure-types' })}
          >
            <div className="row__main">
              <div className="row__title">管理身体指标</div>
              <div className="row__sub">握力、血压、围度……挑要每天记的，也可以自己添加</div>
            </div>
            <span className="row__chevron">›</span>
          </button>
        </div>
      </div>

      {pendingImport && (
        <ConfirmSheet
          title="导入备份"
          message={`备份导出时间：${
            pendingImport.exportedAt ? humanDay(pendingImport.exportedAt) : '未知'
          }。将合并其中的 ${
            (pendingImport.data?.sets?.length ?? 0) +
            (pendingImport.data?.bodyMetrics?.length ?? 0) +
            (pendingImport.data?.measures?.length ?? 0)
          } 条记录，已有的较新数据不会被覆盖。`}
          confirmLabel="导入"
          onConfirm={() => {
            void importBackup(pendingImport).then((res) => {
              setMessage(
                res.ok
                  ? { tone: 'ok', text: '导入完成' }
                  : { tone: 'warn', text: res.reason ?? '导入失败' },
              );
            });
          }}
          onClose={() => setPendingImport(null)}
        />
      )}
    </>
  );
}
