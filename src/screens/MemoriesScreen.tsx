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
import { useEffect, useRef, useState } from 'react';
import { ConfirmSheet, Empty, Header, Sheet } from '../components/ui';
import {
  createAIMemory,
  deleteAIMemory,
  getActiveProvider,
  mergeAIMemories,
  updateAIMemory,
  updateSettings,
} from '../db/repo';
import {
  AI_MEMORY_CATEGORIES,
  AI_MEMORY_CATEGORY_LABEL,
  MAX_MEMORY_CHARS,
  type AIMemory,
  type AIMemoryCategory,
  type AIProvider,
  type ID,
} from '../db/types';
import { useAIMemories, useSettings } from '../hooks/useData';
import { cfgOf } from '../lib/llm';
import {
  ignorePendingMemories,
  removePendingMemories,
  usePendingMemories,
} from '../lib/memoryCandidates';
import { mergeMemories } from '../lib/memoryExtract';
import { useNav } from '../nav';

interface Editor {
  /** null = 新建 */
  id: ID | null;
  content: string;
  category: AIMemoryCategory;
}

interface MergePreview {
  content: string;
  category: AIMemoryCategory;
  sourceIds: ID[];
}

const CATEGORY_OPTIONS: AIMemoryCategory[] = [...AI_MEMORY_CATEGORIES];

export function MemoriesScreen() {
  const nav = useNav();
  const memories = useAIMemories();
  const pending = usePendingMemories();
  const settings = useSettings();

  const [editor, setEditor] = useState<Editor | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AIMemory | null>(null);
  // 当前候选里还没勾选的（点写入或忽略才落成永久忽略）
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 合并：先选条目，再让模型提炼，最后在预览里确认才落库
  const [mergeMode, setMergeMode] = useState(false);
  const [mergeSelected, setMergeSelected] = useState<Set<ID>>(new Set());
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [mergePreview, setMergePreview] = useState<MergePreview | null>(null);
  const [mergeSaving, setMergeSaving] = useState(false);
  const [consentLabel, setConsentLabel] = useState<string | null>(null);
  const consentPendingRef = useRef<{ sources: AIMemory[]; provider: AIProvider } | null>(null);
  const mergeAbortRef = useRef<AbortController | null>(null);
  const mergeRunRef = useRef(0);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      mergeRunRef.current += 1;
      mergeAbortRef.current?.abort();
      mergeAbortRef.current = null;
    };
  }, []);

  const list = memories ?? [];
  const selected = pending.filter((p) => !unchecked.has(p.content));
  const mergeSourceIds = list.filter((m) => mergeSelected.has(m.id)).map((m) => m.id);

  const toggle = (content: string) => {
    setUnchecked((prev) => {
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
    const skipped = pending.filter((candidate) => unchecked.has(candidate.content));
    const chosen = selected.map((c) => c.content);
    void (async () => {
      try {
        // 没勾选的等于用户点了忽略：记下来，别再反复提醒。
        if (skipped.length > 0) {
          await ignorePendingMemories(skipped.map((c) => c.content));
        }
        for (const candidate of selected) {
          await createAIMemory({
            content: candidate.content,
            category: candidate.category,
            sourceThreadId: candidate.threadId,
          });
        }
        removePendingMemories(chosen);
        setUnchecked(new Set());
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : '写入失败了，再试一次。');
      } finally {
        setWriting(false);
      }
    })();
  };

  const ignoreAll = () => {
    if (pending.length === 0) return;
    setError(null);
    void (async () => {
      try {
        await ignorePendingMemories(pending.map((p) => p.content));
        setUnchecked(new Set());
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : '忽略失败了，再试一次。');
      }
    })();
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

  const enterMerge = () => {
    setError(null);
    setMergeError(null);
    setMergeSelected(new Set());
    setMergeMode(true);
  };

  const cancelMerge = () => {
    mergeRunRef.current += 1;
    mergeAbortRef.current?.abort();
    mergeAbortRef.current = null;
    consentPendingRef.current = null;
    setConsentLabel(null);
    setMergeBusy(false);
    setMergeError(null);
    setMergePreview(null);
    setMergeMode(false);
    setMergeSelected(new Set());
  };

  const toggleMergeSelection = (id: ID) => {
    setMergeSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runMerge = async (sources: AIMemory[], provider: AIProvider) => {
    const requestId = ++mergeRunRef.current;
    setMergeBusy(true);
    setMergeError(null);
    const ctrl = new AbortController();
    mergeAbortRef.current = ctrl;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 60_000);
    try {
      const result = await mergeMemories(cfgOf(provider), sources, ctrl.signal);
      if (!aliveRef.current || mergeRunRef.current !== requestId) return;
      if (result === null) {
        setMergeError('模型没有返回能用的合并结果，再试一次。');
        return;
      }
      setMergePreview({
        content: result.content,
        category: result.category,
        sourceIds: sources.map((m) => m.id),
      });
    } catch (err) {
      if (!aliveRef.current || mergeRunRef.current !== requestId) return;
      if (timedOut) {
        setMergeError('合并请求超时了，再试一次。');
      } else {
        setMergeError(
          err instanceof Error && err.message ? err.message : '合并失败了，再试一次。',
        );
      }
    } finally {
      clearTimeout(timer);
      if (mergeAbortRef.current === ctrl) mergeAbortRef.current = null;
      if (aliveRef.current && mergeRunRef.current === requestId) setMergeBusy(false);
    }
  };

  const requestMerge = () => {
    const sources = list.filter((m) => mergeSelected.has(m.id));
    if (sources.length < 2 || mergeBusy) return;
    setMergeError(null);
    void (async () => {
      const provider = await getActiveProvider();
      if (!aliveRef.current) return;
      if (!provider) {
        setMergeError('还没有可用的模型配置，先去设置里加一份。');
        return;
      }
      // 第一次联网前先征得同意；确认之前连模型请求都不会发
      if (settings?.aiConsentedAt == null) {
        consentPendingRef.current = { sources, provider };
        setConsentLabel(provider.label);
        return;
      }
      await runMerge(sources, provider);
    })();
  };

  const confirmMerge = () => {
    if (mergePreview === null || mergeSaving) return;
    const content = mergePreview.content.replace(/\s+/g, ' ').trim();
    if (content === '' || content.length > MAX_MEMORY_CHARS) return;
    setMergeSaving(true);
    setMergeError(null);
    const requestId = mergeRunRef.current;
    void (async () => {
      try {
        await mergeAIMemories({
          ids: mergePreview.sourceIds,
          content,
          category: mergePreview.category,
        });
        if (!aliveRef.current || mergeRunRef.current !== requestId) return;
        setMergePreview(null);
        setMergeMode(false);
        setMergeSelected(new Set());
        setMergeError(null);
      } catch (err) {
        if (!aliveRef.current || mergeRunRef.current !== requestId) return;
        setMergeError(
          err instanceof Error && err.message ? err.message : '合并失败了，再试一次。',
        );
      } finally {
        if (aliveRef.current) setMergeSaving(false);
      }
    })();
  };

  const nothing = list.length === 0 && pending.length === 0;

  return (
    <>
      <Header
        title={mergeMode ? '合并记忆' : '长期记忆'}
        sub={mergeMode ? '选择要合并的条目，由助手提炼成一条' : '确认过的事实，每次对话都会带上'}
        onBack={mergeMode ? cancelMerge : nav.back}
        actions={
          mergeMode ? (
            <button className="btn" style={{ minHeight: 36 }} onClick={cancelMerge}>
              取消
            </button>
          ) : (
            <div style={{ display: 'flex', gap: 6 }}>
              {list.length >= 2 && (
                <button className="btn" style={{ minHeight: 36 }} onClick={enterMerge}>
                  合并
                </button>
              )}
              <button className="btn btn--primary" style={{ minHeight: 36 }} onClick={openAdd}>
                添加
              </button>
            </div>
          )
        }
      />

      <div className="screen">
        {!mergeMode && pending.length > 0 && (
          <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 14 }}>
            <div style={{ padding: '14px 16px 10px' }}>
              <div className="row__title">刚刚的对话里提炼出 {pending.length} 条</div>
              <div className="row__sub" style={{ marginTop: 4 }}>
                勾选要记住的，点下面的按钮才会写入。没选的会记为忽略，以后不再提醒。
              </div>
            </div>
            {pending.map((candidate) => {
              const checked = !unchecked.has(candidate.content);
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

        {mergeMode && (
          <div className="card" style={{ padding: 14, marginBottom: 14 }}>
            <div className="row__title">选择要合并的记忆</div>
            <div className="row__sub" style={{ marginTop: 4, lineHeight: 1.6 }}>
              已选 {mergeSourceIds.length} 条，至少 2 条。助手会提炼成一条更精炼的记忆，
              确认前不会改动现有记忆。
            </div>
            {mergeError !== null && (
              <div style={{ marginTop: 8, fontSize: 13, color: 'var(--red)' }}>{mergeError}</div>
            )}
            <div className="btn-row" style={{ marginTop: 12 }}>
              <button className="btn" onClick={cancelMerge}>
                取消
              </button>
              <button
                className="btn btn--primary btn--block"
                disabled={mergeSourceIds.length < 2 || mergeBusy}
                onClick={requestMerge}
              >
                {mergeBusy ? '提炼中…' : `合并选中的 ${mergeSourceIds.length} 条`}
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
            {list.map((memory) => {
              const checked = mergeSelected.has(memory.id);
              return (
                <button
                  className="row row--tap"
                  key={memory.id}
                  style={{ width: '100%', textAlign: 'left' }}
                  {...(mergeMode ? { 'aria-pressed': checked } : {})}
                  onClick={() => {
                    if (mergeMode) toggleMergeSelection(memory.id);
                    else openEdit(memory);
                  }}
                >
                  <div className="row__main">
                    <div className="row__title">{memory.content}</div>
                    <div className="row__sub">{AI_MEMORY_CATEGORY_LABEL[memory.category]}</div>
                  </div>
                  {mergeMode ? (
                    <span
                      style={{
                        flexShrink: 0,
                        fontSize: 18,
                        color: checked ? 'var(--accent)' : 'var(--text-faint)',
                      }}
                    >
                      {checked ? '✓' : '○'}
                    </span>
                  ) : (
                    <span className="row__chevron">›</span>
                  )}
                </button>
              );
            })}
          </div>
        ) : null}

        {list.length > 0 && !mergeMode && (
          <div
            style={{
              marginTop: 12,
              fontSize: 12.5,
              color: 'var(--text-faint)',
              lineHeight: 1.7,
            }}
          >
            记忆只在这台设备上，也会跟着备份走。助手没有删除能力 —— 要删哪条，点进去自己删。
            多条内容分散时，点右上角「合并」可让助手提炼成一条。
          </div>
        )}
      </div>

      {mergePreview !== null && (
        <Sheet
          title="确认合并"
          onClose={() => {
            if (mergeSaving) return;
            setMergePreview(null);
            setMergeError(null);
          }}
          footer={
            <div className="btn-row">
              <button
                className="btn btn--block"
                disabled={mergeSaving}
                onClick={() => {
                  setMergePreview(null);
                  setMergeError(null);
                }}
              >
                取消
              </button>
              <button
                className="btn btn--primary btn--block"
                disabled={
                  mergeSaving ||
                  mergePreview.content.trim() === '' ||
                  mergePreview.content.length > MAX_MEMORY_CHARS
                }
                onClick={confirmMerge}
              >
                {mergeSaving ? '合并中…' : '确认合并'}
              </button>
            </div>
          }
        >
          <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.6 }}>
            确认后会把这 {mergePreview.sourceIds.length} 条旧记忆替换为下面这一条；现在还没有改动任何记忆。
          </div>
          <textarea
            className="input"
            aria-label="合并后的记忆"
            rows={4}
            style={{ marginTop: 10, minHeight: 104, lineHeight: 1.6 }}
            value={mergePreview.content}
            onChange={(e) => setMergePreview({ ...mergePreview, content: e.target.value })}
          />
          <div
            style={{
              marginTop: 6,
              fontSize: 12.5,
              color:
                mergePreview.content.length > MAX_MEMORY_CHARS
                  ? 'var(--red)'
                  : 'var(--text-faint)',
            }}
          >
            {mergePreview.content.length} / {MAX_MEMORY_CHARS} 字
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
                  aria-pressed={mergePreview.category === category}
                  style={{
                    minHeight: 40,
                    fontSize: 14.5,
                    padding: '0 12px',
                    background:
                      mergePreview.category === category ? 'var(--accent)' : 'var(--surface-2)',
                    borderColor:
                      mergePreview.category === category ? 'var(--accent)' : 'var(--border)',
                  }}
                  onClick={() => setMergePreview({ ...mergePreview, category })}
                >
                  {AI_MEMORY_CATEGORY_LABEL[category]}
                </button>
              ))}
            </div>
          </div>
          {mergeError !== null && (
            <div style={{ marginTop: 10, fontSize: 13, color: 'var(--red)' }}>{mergeError}</div>
          )}
        </Sheet>
      )}

      {consentLabel !== null && (
        <ConfirmSheet
          title="这是本应用第一次联网"
          message={`合并记忆需要把选中的内容发送到「${consentLabel}」进行提炼；不会发送模型配置或 API Key。确认前不会改动现有记忆。`}
          confirmLabel="同意并合并"
          onConfirm={() => {
            const pendingConsent = consentPendingRef.current;
            consentPendingRef.current = null;
            setConsentLabel(null);
            if (pendingConsent === null) return;
            void updateSettings({ aiConsentedAt: Date.now() })
              .then(() => {
                if (!aliveRef.current) return;
                void runMerge(pendingConsent.sources, pendingConsent.provider);
              })
              .catch((err) => {
                if (!aliveRef.current) return;
                setMergeError(
                  err instanceof Error && err.message ? err.message : '记录同意时间失败，再试一次。',
                );
              });
          }}
          onClose={() => {
            consentPendingRef.current = null;
            setConsentLabel(null);
          }}
        />
      )}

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
