import { useState } from 'react';
import { updateSession } from '../db/repo';
import type { ID } from '../db/types';
import { Sheet } from './ui';

/**
 * 改训练名的小弹层。记录页和历史详情共用 ——
 * 训练名自动沿用了计划名、练完才发现不对，是最常见的改名场景，
 * 两个入口必须改到同一处、用同一套文案。
 *
 * 留空 = 清掉自定义名，历史里回到「日期 · 第几次」的自动标签。
 */
export function SessionTitleSheet({
  sessionId,
  title,
  onClose,
}: {
  sessionId: ID;
  title: string;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(title);

  return (
    <Sheet
      title="训练名称"
      onClose={onClose}
      footer={
        <button
          className="btn btn--primary btn--block"
          onClick={() => {
            void updateSession(sessionId, { title: draft.trim() || undefined });
            onClose();
          }}
        >
          保存
        </button>
      }
    >
      <input
        className="input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="例如：腿日 A"
        aria-label="训练名称"
        autoComplete="off"
        autoFocus
      />
      <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.5 }}>
        留空就回到按日期自动生成的名字。
      </div>
    </Sheet>
  );
}
