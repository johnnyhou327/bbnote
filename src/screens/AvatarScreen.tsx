import { useRef, useState } from 'react';
import { updateSettings } from '../db/repo';
import { AppIcon } from '../components/icons';
import { Header } from '../components/ui';
import { useSettings } from '../hooks/useData';
import { useNav } from '../nav';
import { fileToAvatarDataUrl } from '../lib/avatar';

/**
 * 头像页。
 *
 * 文件输入放在这一页，而不是设置页：设置页已经有一个备份导入的
 * `input[type=file]`，再多一个会让「找备份导入框」的测试和用户都选错。
 *
 * 图片先缩小再存（lib/avatar.ts）。移除头像不需要确认框：重新上传就能恢复，
 * 这和「删除一天记录」不是一回事。
 */
export function AvatarScreen() {
  const nav = useNav();
  const settings = useSettings();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const avatar = settings?.avatarDataUrl ?? null;

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fileToAvatarDataUrl(file);
      if (res.ok) await updateSettings({ avatarDataUrl: res.dataUrl });
      else setError(res.error);
    } catch {
      setError('这张图处理失败，换一张试试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Header title="头像" onBack={() => nav.back()} />
      <div className="screen">
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 16,
            padding: '24px 0 20px',
          }}
        >
          {avatar ? (
            <img className="avatar avatar--large" src={avatar} alt="头像" />
          ) : (
            <div className="avatar avatar--large avatar-placeholder" aria-label="还没有头像">
              <AppIcon name="settings" size={36} />
            </div>
          )}
          <div style={{ fontSize: 13, color: 'var(--text-faint)' }}>
            {avatar ? '当前头像' : '还没有头像'}
          </div>
        </div>

        {error && (
          <div className="banner banner--warn" style={{ marginBottom: 12 }}>
            <AppIcon name="warning" size={22} />
            <div className="banner__body">{error}</div>
          </div>
        )}

        <button
          className="btn btn--primary btn--block"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          {busy ? '处理中…' : '选择照片'}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          aria-label="选择头像图片"
          style={{ display: 'none' }}
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            // 清空 value，否则连续选同一张图不会触发 change
            e.target.value = '';
          }}
        />

        {avatar && (
          <button
            className="btn btn--block"
            style={{ marginTop: 8, color: 'var(--red)' }}
            disabled={busy}
            onClick={() => void updateSettings({ avatarDataUrl: null })}
          >
            移除头像
          </button>
        )}

        <div
          style={{
            marginTop: 14,
            fontSize: 12.5,
            color: 'var(--text-faint)',
            lineHeight: 1.7,
          }}
        >
          照片会先缩到 256×256 存进本机，只用来显示，不会上传到任何地方。
          头像不进备份文件，换设备后重选一张即可。
        </div>
      </div>
    </>
  );
}
