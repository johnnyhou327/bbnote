import { useEffect, useRef, useState } from 'react';
import { ConfirmSheet, Empty, Header, Sheet } from '../components/ui';
import { AppIcon } from '../components/icons';
import {
  createAIThread,
  deleteAIThread,
  getAIContextSnapshot,
  updateAIThread,
  updateSettings,
} from '../db/repo';
import { LLM_PROTOCOL_LABEL, type AIMessage, type ID } from '../db/types';
import { useAIChat } from '../hooks/useAIChat';
import { useAIProviders, useAIThread, useAIThreads, useSettings } from '../hooks/useData';
import { formatAIContext } from '../lib/aiContext';
import { humanDay } from '../lib/date';
import { useNav } from '../nav';

/**
 * 空会话页的三个引子。第一句是用户最想问的，也是最能验证「摘要真的带上了」的。
 *
 * 引子里的时间窗要和实际发出去的数据对得上：附带的周训练量最多 8 周、体重趋势
 * 28 天，问「最近三个月」就等于让模型去编它看不到的那五周
 */
const SUGGESTIONS = ['我最近八周进步了吗？', '这周还能加量吗？', '帮我看下体重趋势怎么样'];

/** 粘在底部时算「用户还在看最新内容」的距离阈值 */
const STICK_PX = 80;

// ─────────────────────────────────────────────────────────
// 会话列表（标签根）
// ─────────────────────────────────────────────────────────

export function AIThreadsScreen() {
  const nav = useNav();
  const threads = useAIThreads();
  const providers = useAIProviders();
  // 用列表而不是 useActiveProvider()：那个 hook 的 undefined 既表示「还在加载」
  // 也表示「一份都没有」，界面分不出该转圈还是该显示空状态；数组就能分
  const list = providers ?? [];
  const active = list.find((p) => p.isActive);
  const lockRef = useRef(false);

  const openNew = (question?: string) => {
    // 连点两下会建出两个空会话 —— state 更新是异步的，挡不住第二次点击
    if (!active || lockRef.current) return;
    lockRef.current = true;
    void (async () => {
      try {
        const t = await createAIThread(active.id);
        nav.push({
          name: 'ai-chat',
          threadId: t.id,
          ...(question !== undefined ? { prefill: question } : {}),
        });
      } finally {
        lockRef.current = false;
      }
    })();
  };

  return (
    <>
      <Header
        title="AI 助手"
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            disabled={!active}
            onClick={() => openNew()}
          >
            新会话
          </button>
        }
      />

      <div className="screen">
        {providers === undefined ? null : active === undefined ? (
          <Empty
            icon="plug"
            title="还没有配置模型"
            body="助手需要一个可以调用的模型。填地址、Key 和模型名三样就能开始，也可以从常见服务商里选一个预设。"
            action={
              <button
                className="btn btn--primary"
                onClick={() => nav.push({ name: 'ai-providers' })}
              >
                去配置
              </button>
            }
          />
        ) : threads === undefined ? null : threads.length === 0 ? (
          <Empty
            icon="chat"
            title="开始聊点什么"
            body={`每次提问都会自动带上最近 8 周的训练与身体数据，发给「${active.label}」。可以从下面这些问起。`}
            action={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {SUGGESTIONS.map((q) => (
                  <button key={q} className="btn btn--block" onClick={() => openNew(q)}>
                    {q}
                  </button>
                ))}
              </div>
            }
          />
        ) : (
          // threads 还没回来时上面就返回 null 了，这里它一定有值。
          // 原来写的是 threads !== undefined && length === 0，于是「providers 回来了、
          // threads 还没回来」的那一帧会走到这个分支，渲染出一张没有子节点的卡片 ——
          // 屏幕上先闪一条 2px 高的空框横线，下一帧才被真实内容替换
          <div className="card card--flush">
            {threads.map((t) => (
              <button
                className="row row--tap"
                key={t.id}
                style={{ width: '100%', textAlign: 'left' }}
                onClick={() => nav.push({ name: 'ai-chat', threadId: t.id })}
              >
                <div className="row__main">
                  <div className="row__title">{t.title}</div>
                  <div className="row__sub">
                    {/* 建会话时 lastMessageAt 就被写成当下，所以「0 条」的会话会显示成
                        「今天」—— 看着像聊过。一条消息都还没有时直说 */}
                    {t.messageCount === 0
                      ? `还没有消息 · ${humanDay(t.lastMessageAt)}`
                      : [
                          humanDay(t.lastMessageAt),
                          t.lastMessagePreview,
                          `${t.messageCount} 条`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                  </div>
                </div>
                <span className="row__chevron">›</span>
              </button>
            ))}
          </div>
        )}

        {active !== undefined && (
          <div style={{ marginTop: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.7 }}>
            {/* 句号收在按钮前面。写成「去 [模型配置] 。」的话，按钮两侧的间隙会把句号
                推到离前一个字很远的地方，看起来像「模型配置 。」 */}
            用的是「{active.label}」（{active.model}）。想换一个模型，去
            <button
              className="btn btn--ghost"
              style={{ minHeight: 28, fontSize: 13.5, padding: '0 6px', margin: 0 }}
              onClick={() => nav.push({ name: 'ai-providers' })}
            >
              模型配置
            </button>
          </div>
        )}
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────
// 单个会话
// ─────────────────────────────────────────────────────────

export function AIChatScreen({ threadId }: { threadId: ID }) {
  const nav = useNav();
  const thread = useAIThread(threadId);
  const providers = useAIProviders();
  const settings = useSettings();
  const chat = useAIChat(threadId);

  const list = providers ?? [];
  const active = list.find((p) => p.isActive);
  /** 这条会话原本用的配置被删了。历史照常看，只是得说一声换了谁在答 */
  const orphan = thread !== undefined && !list.some((p) => p.id === thread.providerId);

  const route = nav.route;
  const [draft, setDraft] = useState(
    route.name === 'ai-chat' ? (route.prefill ?? '') : '',
  );
  const [pending, setPending] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [ctx, setCtx] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  /** 用户往回翻的时候别把他拽回底部 */
  const stickRef = useRef(true);

  useEffect(() => {
    const el = listRef.current;
    if (!el || !stickRef.current) return;
    // 必须是这个 div 的 scrollTop：body 是 position:fixed + overflow:hidden，
    // window.scrollTo 在真机上什么也不会发生
    el.scrollTop = el.scrollHeight;
  }, [chat.messages, chat.partial]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
  };

  const canSend = active !== undefined && thread !== undefined;

  const fire = (text: string) => {
    setDraft('');
    // 不接住的话，任何一次 rejection 都会变成 Node 的 unhandled rejection
    void chat.send(text).catch((err) => console.warn('AI 发送失败', err));
  };

  const submit = () => {
    const t = draft.trim();
    if (t === '' || !canSend || chat.streaming) return;
    // 第一次联网前必须明确同意。aiConsentedAt 为空时一个请求都不发
    if (settings?.aiConsentedAt == null) {
      setPending(t);
      return;
    }
    fire(t);
  };

  const openContext = () => {
    setCtxOpen(true);
    setCtx(null);
    void getAIContextSnapshot()
      .then((snap) => setCtx(formatAIContext(snap)))
      .catch((err) => console.warn('整理上下文失败', err));
  };

  const messages: AIMessage[] = chat.messages ?? [];
  const lastId = messages[messages.length - 1]?.id;

  return (
    <>
      <Header
        title={thread?.title ?? 'AI 助手'}
        sub={active ? active.model : '没有可用的模型配置'}
        onBack={nav.back}
        onTitleTap={
          thread
            ? () => {
                setTitleDraft(thread.title);
                setRenaming(true);
              }
            : undefined
        }
        actions={
          <>
            <button
              className="btn btn--ghost"
              style={{ minHeight: 36, padding: '0 10px' }}
              aria-label="本次会发送的内容"
              onClick={openContext}
            >
              ⓘ
            </button>
            <button
              className="btn btn--ghost"
              style={{ minHeight: 36, padding: '0 10px' }}
              aria-label="删除会话"
              onClick={() => setConfirmDelete(true)}
            >
              删除
            </button>
          </>
        }
      />

      <div className="screen chat" ref={listRef} onScroll={onScroll}>
        {messages.map((m) => (
          <div className={`chat__msg chat__msg--${m.role}`} key={m.id}>
            {m.content !== '' && <div className="chat__bubble">{m.content}</div>}
            {m.role === 'assistant' && m.finish !== 'ok' && (
              <div className="chat__meta">
                <span>{m.errorText ?? (m.finish === 'stopped' ? '已停止' : '出错了')}</span>
                {m.id === lastId && chat.canRetry && (
                  <button
                    className="btn btn--ghost"
                    style={{ minHeight: 30, fontSize: 13.5, padding: '0 10px' }}
                    onClick={() =>
                      void chat.retry().catch((err) => console.warn('AI 重试失败', err))
                    }
                  >
                    重试
                  </button>
                )}
              </div>
            )}
          </div>
        ))}

        {chat.streaming && (
          <div className="chat__msg chat__msg--assistant">
            {chat.partial === '' ? (
              <div className="chat__bubble chat__bubble--muted">正在思考…</div>
            ) : (
              <div className="chat__bubble">
                {chat.partial}
                <span className="chat__caret" />
              </div>
            )}
          </div>
        )}

        {messages.length === 0 && !chat.streaming && (
          <div className="chat__intro">
            会自动带上最近 8 周的训练与身体数据。问什么都可以，比如「我最近八周进步了吗」。
          </div>
        )}
      </div>

      {chat.error && (
        <div className="banner banner--warn" style={{ margin: '0 12px 8px' }}>
          <AppIcon name="warning" size={22} />
          <div className="banner__body">{chat.error}</div>
        </div>
      )}

      {active === undefined && (
        <div className="banner banner--warn" style={{ margin: '0 12px 8px' }}>
          <AppIcon name="warning" size={22} />
          <div className="banner__body">
            还没有可用的模型配置，先去设置里加一份。
          </div>
        </div>
      )}

      {orphan && active !== undefined && (
        <div className="chat__hint">
          原来的模型配置已被删除，这条会话现在由「{active.label}」回答。
        </div>
      )}

      <div className="chat-composer">
        <textarea
          className="input chat__textarea"
          value={draft}
          aria-label="输入消息"
          rows={1}
          placeholder={canSend ? '问点什么…' : '先配置一个模型'}
          disabled={!canSend}
          onChange={(e) => setDraft(e.target.value)}
        />
        {chat.streaming ? (
          <button
            className="btn btn--danger"
            style={{ flexShrink: 0, minHeight: 44 }}
            onClick={chat.stop}
          >
            停止
          </button>
        ) : (
          <button
            className="btn btn--primary"
            style={{ flexShrink: 0, minHeight: 44 }}
            disabled={!canSend || draft.trim() === ''}
            onClick={submit}
          >
            发送
          </button>
        )}
      </div>

      {/* 第一次联网的知情同意。确认之前一个字节都不出去 */}
      {pending !== null && (
        <ConfirmSheet
          title="这是本应用第一次联网"
          message={`接下来会把最近 8 周的训练、身体指标和体重记录发送到「${
            active?.label ?? '未配置'
          }」，用于生成回复。AI 建议仅供参考，不能替代医生或教练，身体不适请就医。`}
          confirmLabel="同意并发送"
          onConfirm={() => {
            const t = pending;
            void updateSettings({ aiConsentedAt: Date.now() })
              .then(() => fire(t))
              .catch((err) => console.warn('记录同意时间失败', err));
          }}
          onClose={() => setPending(null)}
        />
      )}

      {ctxOpen && (
        <Sheet title="本次会发送的内容" onClose={() => setCtxOpen(false)}>
          <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.7 }}>
            {active ? (
              <>
                发给「{active.label}」· {LLM_PROTOCOL_LABEL[active.protocol]} · {active.model}
                <br />
              </>
            ) : null}
            下面是每次提问时附带的用户数据摘要。它不落库，每轮重新生成，所以数字永远是最新的。
          </div>
          <div className="chat__ctx">{ctx ?? '正在整理…'}</div>
        </Sheet>
      )}

      {renaming && thread && (
        <Sheet
          title="重命名会话"
          onClose={() => setRenaming(false)}
          footer={
            <button
              className="btn btn--primary btn--block"
              disabled={titleDraft.trim() === ''}
              onClick={() => {
                void updateAIThread(thread.id, { title: titleDraft.trim() });
                setRenaming(false);
              }}
            >
              保存
            </button>
          }
        >
          <div style={{ marginBottom: 8 }}>
            <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>
              会话名称
            </div>
            <input
              className="input"
              value={titleDraft}
              aria-label="会话名称"
              onChange={(e) => setTitleDraft(e.target.value)}
            />
          </div>
        </Sheet>
      )}

      {confirmDelete && thread && (
        <ConfirmSheet
          title="删除会话"
          message={`「${thread.title}」和它的全部消息都会从这个设备上删除。`}
          confirmLabel="删除"
          danger
          onConfirm={() => {
            // 删完留在这个屏幕上会看到一场空，直接退回列表
            void deleteAIThread(thread.id).then(() => nav.back());
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
