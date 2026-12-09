/**
 * 长期记忆页：既是「AI 记住的我」，也是候选记忆的确认台。
 *
 * 两段内容的分工：
 * 1. 顶部是**刚刚提炼出来的候选** —— 用户勾选后才写库。没有这一段，
 *    「自动提炼」就会变成「模型自己决定记住什么」，那是用户明确否掉的。
 * 2. 下面是**已经写进库的记忆**，可以手动添加、修改、删除。
 *
 * 写入路径只有两条：这里的手动添加，和候选区的勾选确认。AI 的 save_memory
 * 工具走确认卡，最终也落到同一张表。
 */
import { useState } from 'react';
import { ConfirmSheet, Empty, Header, Sheet } from '../components/ui';
import {
  createAIMemory,
  deleteAIMemory,
  updateAIMemory,
} from '../db/repo';
import {
  AI_MEMORY_CATEGORIES,
  AI_MEMORY_CATEGORY_LABEL,
  MAX_MEMORY_CHARS,
  type AIMemory,
  type AIMemoryCategory,
  type ID,
} from '../db/types';
import { useAIMemories } from '../hooks/useData';
import { removePendingMemories, usePendingMemories } from '../lib/memoryCandidates';
import { useNav } from '../nav';

interface Editor {
  /** null = 新建 */
  id: ID | null;
  content: string;
  category: AIMemoryCategory;
}

const CATEGORY_OPTIONS: AIMemoryCategory[] = [...AI_MEMORY_CATEGORIES];

export function MemoriesScreen() {
  const nav = useNav();
  const memories = useAIMemories();
  const pending = usePendingMemories();

  const [editor, setEditor] = useState<Editor | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AIMemory | null>(null);
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selected = pending.filter((p) => !ignored.has(p.content));

  const toggle = (content: string) => {
    setIgnored((prev) => {
      const next = new Set(prev);
      if (next.has(content)) next.delete(content);
      else next.add(content);
      return next;
    });
  };

  const writeSelected = () => {
    if (selected.length === 0 || writing) return;
    setWriting(true);
    setError(null);
    void (async () => {
      try {
        for (const candidate of selected) {
          await createAIMemory({
            content: candidate.content,
            category: candidate.category,
            sourceThreadId: candidate.threadId,
          });
        }
        removePendingMemories(selected.map((c) => c.content));
        setIgnored(new Set());
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : '写入失败了，再试一次。');
      } finally {
        setWriting(false);
      }
    })();
  };

  const ignoreAll = () => {
    removePendingMemories(pending.map((p) => p.content));
    setIgnored(new Set());
  };

  const openAdd = () => {
    setError(null);
    setEditor({ id: null, content: '', category: 'other' });
  };

  const openEdit = (memory: AIMemory) => {
    setError(null);
    setEditor({ id: memory.id, content: memory.content, category: memory.category });
  };

  const saveEditor = () => {
    if (editor === null) return;
    const content = editor.content.replace(/\s+/g, ' ').trim();
    if (content === '' || content.length > MAX_MEMORY_CHARS) return;
    void (async () => {
      try {
        if (editor.id === null) {
          await createAIMemory({ content, category: editor.category });
        } else {
          await updateAIMemory(editor.id, { content, category: editor.category });
        }
        setEditor(null);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : '保存失败了，再试一次。');
      }
    })();
  };

  const list = memories ?? [];
  const nothing = list.length === 0 && pending.length === 0;

  return (
    <>
      <Header
        title="长期记忆"
        sub="确认过的事实，每次对话都会带上"
        onBack={nav.back}
        actions={
          <button className="btn btn--primary" style={{ minHeight: 36 }} onClick={openAdd}>
            添加
          </button>
        }
      />

      <div className="screen">
        {pending.length > 0 && (
          <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 14 }}>
            <div style={{ padding: '14px 16px 10px' }}>
              <div className="row__title">刚刚的对话里提炼出 {pending.length} 条</div>
              <div className="row__sub" style={{ marginTop: 4 }}>
                勾选要记住的，点下面的按钮才会写入。没选的一条都不会存。
              </div>
            </div>
            {pending.map((candidate) => {
              const checked = !ignored.has(candidate.content);
              return (
                <button
                  key={candidate.content}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  aria-pressed={checked}
                  onClick={() => toggle(candidate.content)}
                >
                  <div className="row__main">
                    <div className="row__title">{candidate.content}</div>
                    <div className="row__sub">
                      {AI_MEMORY_CATEGORY_LABEL[candidate.category]} · 来自「
                      {candidate.threadTitle}」
                    </div>
                  </div>
                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: 18,
                      color: checked ? 'var(--accent)' : 'var(--text-faint)',
                    }}
                  >
                    {checked ? '✓' : '○'}
                  </span>
                </button>
              );
            })}
            {error !== null && (
              <div style={{ padding: '0 16px 8px', fontSize: 13, color: 'var(--red)' }}>
                {error}
              </div>
            )}
            <div className="btn-row" style={{ padding: '8px 16px 16px' }}>
              <button className="btn" onClick={ignoreAll}>
                全部忽略
              </button>
              <button
                className="btn btn--primary btn--block"
                disabled={selected.length === 0 || writing}
                onClick={writeSelected}
              >
                {writing ? '写入中…' : `写入选中的 ${selected.length} 条`}
              </button>
            </div>
          </div>
        )}

        {memories === undefined ? null : nothing ? (
          <Empty
            icon="notebook"
            title="还没有长期记忆"
            body="聊完之后，助手会从对话里提炼出值得记住的事，放在这里等你确认。也可以点右上角「添加」，手动记一条 —— 比如伤病、器械条件、作息。"
          />
        ) : list.length > 0 ? (
          <div className="card card--flush">
            {list.map((memory) => (
              <button
                className="row row--tap"
                key={memory.id}
                style={{ width: '100%', textAlign: 'left' }}
                onClick={() => openEdit(memory)}
              >
                <div className="row__main">
                  <div className="row__title">{memory.content}</div>
                  <div className="row__sub">{AI_MEMORY_CATEGORY_LABEL[memory.category]}</div>
                </div>
                <span className="row__chevron">›</span>
              </button>
            ))}
          </div>
        ) : null}

        {list.length > 0 && (
          <div
            style={{
              marginTop: 12,
              fontSize: 12.5,
              color: 'var(--text-faint)',
              lineHeight: 1.7,
            }}
          >
            记忆只在这台设备上，也会跟着备份走。助手没有删除能力 —— 要删哪条，点进去自己删。
          </div>
        )}
      </div>

      {editor !== null && (
        <Sheet
          title={editor.id === null ? '添加记忆' : '编辑记忆'}
          onClose={() => setEditor(null)}
          footer={
            <div className="btn-row">
              {editor.id !== null && (
                <button
                  className="btn btn--danger"
                  onClick={() => {
                    const target = list.find((m) => m.id === editor.id) ?? null;
                    setEditor(null);
                    setConfirmDelete(target);
                  }}
                >
                  删除
                </button>
              )}
              <button
                className="btn btn--primary btn--block"
                disabled={
                  editor.content.trim() === '' || editor.content.length > MAX_MEMORY_CHARS
                }
                onClick={saveEditor}
              >
                保存
              </button>
            </div>
          }
        >
          <textarea
            className="input"
            aria-label="记忆内容"
            rows={3}
            style={{ minHeight: 92, lineHeight: 1.6 }}
            placeholder="一句话说清，例如：左膝做过前交叉韧带手术，深蹲不宜超过自重"
            value={editor.content}
            onChange={(e) => setEditor({ ...editor, content: e.target.value })}
          />
          <div
            style={{
              marginTop: 6,
              fontSize: 12.5,
              color:
                editor.content.length > MAX_MEMORY_CHARS ? 'var(--red)' : 'var(--text-faint)',
            }}
          >
            {editor.content.length} / {MAX_MEMORY_CHARS} 字
          </div>
          <div style={{ marginTop: 14 }}>
            <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 8 }}>
              类别
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {CATEGORY_OPTIONS.map((category) => (
                <button
                  key={category}
                  className="btn"
                  aria-pressed={editor.category === category}
                  style={{
                    minHeight: 40,
                    fontSize: 14.5,
                    padding: '0 12px',
                    background:
                      editor.category === category ? 'var(--accent)' : 'var(--surface-2)',
                    borderColor:
                      editor.category === category ? 'var(--accent)' : 'var(--border)',
                  }}
                  onClick={() => setEditor({ ...editor, category })}
                >
                  {AI_MEMORY_CATEGORY_LABEL[category]}
                </button>
              ))}
            </div>
          </div>
          {error !== null && (
            <div style={{ marginTop: 10, fontSize: 13, color: 'var(--red)' }}>{error}</div>
          )}
        </Sheet>
      )}

      {confirmDelete !== null && (
        <ConfirmSheet
          title="删除这条记忆"
          message={`「${confirmDelete.content}」会从这台设备上删除，以后对话不再带上它。`}
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteAIMemory(confirmDelete.id);
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </>
  );
}
