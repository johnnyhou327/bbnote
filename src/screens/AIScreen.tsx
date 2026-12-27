import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ConfirmSheet, Empty, Header, Sheet } from '../components/ui';
import { AppIcon } from '../components/icons';
import {
  AI_THREAD_TRASH_RETENTION_MS,
  createAIThread,
  deleteAIThread,
  getAIContextSnapshot,
  listAIMemories,
  listAIMessages,
  purgeAIThread,
  purgeExpiredAIThreads,
  restoreAIThread,
  updateAIThread,
  updateSettings,
} from '../db/repo';
import {
  LLM_PROTOCOL_LABEL,
  MAX_MESSAGE_IMAGES,
  messageImages,
  type AIMessage,
  type AIMessageImage,
  type AIThread,
  type ID,
} from '../db/types';
import {
  useAIChat,
  type AIConfirmState,
  type AIToolActivity,
  type ConfirmDecision,
} from '../hooks/useAIChat';
import {
  useAIMemories,
  useAIProviders,
  useAIThread,
  useAIThreads,
  useDeletedAIThreads,
  useSettings,
} from '../hooks/useData';
import { useSpeechInput } from '../hooks/useSpeechInput';
import {
  formatAIStateCard,
  formatMemoryBlock,
  formatSummaryBlock,
} from '../lib/aiContext';
import { maybeExtractMemories, usePendingMemories } from '../lib/memoryCandidates';
import { maybeSummarizeThread } from '../lib/threadSummary';
import { whenThreadIdle } from '../lib/aiChatSession';
import { copyText } from '../lib/clipboard';
import { fileToChatImage } from '../lib/imageInput';
import { humanDay } from '../lib/date';
import {
  IMPORT_ACCEPT,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_CHARS,
  buildImportBlock,
  findVideoLink,
  prepareImport,
  preparePastedText,
} from '../lib/textImport';
import { useNav } from '../nav';

/**
 * 空会话页的四个引子。前两句吃状态卡里的周训练量和身体趋势，后两句必须去查库 ——
 * 用户点一下就看到了「它会自己翻记录」这件事，不用先读完一段说明。
 *
 * （这里原本有条约束：引子的时间窗要和附带的摘要对得上，问超过八周的就是
 * 让模型编。工具补上之后这条约束没有了，任意日期都查得到；状态卡收窄到
 * 最近三周之后，八周的问题会由模型自己去调工具。）
 */
const SUGGESTIONS = [
  '我最近八周进步了吗？',
  '这周还能加量吗？',
  '帮我看下体重趋势怎么样',
  '我硬拉的最好成绩是多少？',
  // 这条是「它还能改数据」的入口。每条确认卡都会把要写的东西列清楚，
  // 用户点一次就知道了：原来它可以替我记，但得我点头
  '帮我把保加利亚分腿蹲加进动作库',
];

/** 粘在底部时算「用户还在看最新内容」的距离阈值 */
const STICK_PX = 80;

/**
 * 输入框最多长到约 5 行，再长就在框里滚动。和 .chat__textarea 的
 * max-height 保持一致：JS 按这个值截断，CSS 兜底。
 */
const COMPOSER_MAX_HEIGHT = 132;

/** 长按气泡多久算「按住了」，和长按排序保持同一手感 */
const LONG_PRESS_MS = 420;
/** 长按之前手指移动超过这个距离算滚动，取消本次长按 */
const MOVE_CANCEL_PX = 8;
/** 复制提示停留时间 */
const COPY_TOAST_MS = 2200;

/** 落库的记录与内存里的活动行只差一个 'running'；计划和提议链接两边都要能点 */
type ToolLineItem = Pick<AIToolActivity, 'name' | 'label' | 'status' | 'planId' | 'proposal'>;

/**
 * 一条回答查了哪些数据 —— 让用户看得见「它刚才去翻了库」，
 * 而不是凭空说出一个数字。
 *
 * 只渲染 `label`：落库记录里的 `resultPreview` 是原始 JSON 的截断，
 * 那是给模型看的，摆到界面上只会是一串带花括号的噪音。失败的行标红，
 * 具体原因模型会在回答里讲 —— 它收到的是同一句话。
 */
function ToolLines({ items }: { items: ToolLineItem[] }) {
  const nav = useNav();
  // 被拒绝的提议只活在历史行上，点开时才铺成和确认卡一样的逐行样式
  const [proposal, setProposal] = useState<ToolLineItem['proposal'] | null>(null);
  if (items.length === 0) return null;
  return (
    <>
      <div className="chat__tools">
        {items.map((t, i) => (
          <div
            className={`chat__tool${
              t.status === 'error'
                ? ' chat__tool--bad'
                : t.status === 'denied'
                  ? ' chat__tool--denied'
                  : ''
            }`}
            // 同名工具可以在一条回答里查好几次，index 是唯一稳的 key
            key={`${t.name}-${i}`}
          >
            <span>
              {t.label}
              {t.status === 'running' ? '…' : ''}
              {t.status === 'denied' ? '（已取消）' : ''}
            </span>
            {t.planId ? (
              <button
                className="btn btn--ghost"
                style={{ minHeight: 28, padding: '0 8px', fontSize: 12.5, flexShrink: 0 }}
                onClick={() => nav.push({ name: 'plan-detail', planId: t.planId as ID })}
              >
                查看计划 ›
              </button>
            ) : t.proposal ? (
              <button
                className="btn btn--ghost"
                style={{ minHeight: 28, padding: '0 8px', fontSize: 12.5, flexShrink: 0 }}
                onClick={() => setProposal(t.proposal ?? null)}
              >
                查看提议 ›
              </button>
            ) : null}
          </div>
        ))}
      </div>

      {proposal && (
        <Sheet title={proposal.title || '当时的提议'} onClose={() => setProposal(null)}>
          <div className="card__hint" style={{ marginBottom: 10, lineHeight: 1.6 }}>
            {proposal.label}
          </div>
          {proposal.rows.map((r, i) => (
            <div
              key={i}
              style={{
                display: 'flex',
                gap: 10,
                padding: '6px 0',
                fontSize: 14.5,
                borderTop: i > 0 ? '1px solid var(--border)' : 'none',
              }}
            >
              <span style={{ flexShrink: 0, minWidth: 58, color: 'var(--text-faint)' }}>
                {r.label}
              </span>
              <span style={{ minWidth: 0, lineHeight: 1.5 }}>
                {r.from !== undefined ? `${r.from} → ${r.value}` : r.value}
              </span>
            </div>
          ))}
          {proposal.note && (
            <div className="card__hint" style={{ marginTop: 10, lineHeight: 1.6 }}>
              {proposal.note}
            </div>
          )}
          <div className="card__hint" style={{ marginTop: 10 }}>
            这次提议被拒绝了，没有写入任何数据。
          </div>
        </Sheet>
      )}
    </>
  );
}

/**
 * 写入确认卡。
 *
 * 用它而不是 `ConfirmSheet`：那个组件的 `onConfirm` 是同步的、而且无条件
 * 立刻 `onClose()` —— 撑不住「正在写入…」这个中间态，更撑不住失败之后
 * 把卡留在屏幕上显示原因。
 *
 * 正文逐行渲染 `intent.rows`：有 `from` 的写成「旧 → 新」。补录训练时
 * 每一组都是独立一行 —— 这正是本轮要防的那件事（把几组压成一行）。
 */
function AIConfirmCard({
  state,
  onDecision,
}: {
  state: AIConfirmState;
  onDecision: (d: ConfirmDecision) => void;
}) {
  const { intent, phase } = state;
  const busy = phase === 'writing';
  const failed = phase === 'failed';

  return (
    <Sheet
      title={intent.title}
      // 写入中不让点背板收起来：那一刻闭包正在跑，界面收掉会让人以为已经结束了
      onClose={busy ? () => {} : () => onDecision('cancel')}
      hideClose
      footer={
        failed ? (
          <button className="btn btn--block" onClick={() => onDecision('cancel')}>
            关闭
          </button>
        ) : (
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn--block" disabled={busy} onClick={() => onDecision('cancel')}>
              取消
            </button>
            <button
              className="btn btn--primary btn--block"
              disabled={busy}
              onClick={() => onDecision('confirm')}
            >
              {busy ? '正在写入…' : '确认写入'}
            </button>
          </div>
        )
      }
    >
      <div className="chat__confirm">
        {intent.rows.map((r, i) => (
          <div className="chat__confirm-row" key={`${r.label}-${i}`}>
            <span className="chat__confirm-label">{r.label}</span>
            <span className="chat__confirm-value">
              {r.from !== undefined && (
                <>
                  <span className="chat__confirm-from">{r.from}</span>
                  <span className="chat__confirm-arrow">→</span>
                </>
              )}
              {r.value}
            </span>
          </div>
        ))}
        {intent.warning !== undefined && (
          <div className="chat__confirm-warn">{intent.warning}</div>
        )}
        {failed ? (
          <div className="chat__confirm-err">没能写入：{state.error}</div>
        ) : (
          <div className="chat__confirm-note">
            {intent.note ?? '确认后才会写入这台设备。没有点确认之前，数据库不会有任何变化。'}
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ─────────────────────────────────────────────────────────
// 会话列表（标签根）
// ─────────────────────────────────────────────────────────

/** 左滑露出的「删除」按钮宽度，和 CSS 里的 .thread-swipe__action 保持一致 */
const SWIPE_ACTION_WIDTH = 76;
/** 滑过按钮一半就吸附到打开状态 */
const SWIPE_OPEN_THRESHOLD = SWIPE_ACTION_WIDTH / 2;
/** 删除会话后的提示停留时间 */
const TRASH_TOAST_MS = 2400;

interface SwipeGesture {
  startX: number;
  startY: number;
  startOffset: number;
  axis: 'x' | 'y' | null;
  moved: boolean;
  touchId?: number;
}

/**
 * 会话卡左滑露出删除按钮，和微信会话列表同样的操作方式。
 *
 * 触摸用 touch 事件、鼠标用 pointer 事件：iOS 真机上是触摸，桌面/测试用鼠标。
 * 两者只各管一种 pointerType，避免同一次触摸被处理两遍。竖直方向的小幅移动
 * 交给页面滚动（CSS 的 touch-action: pan-y 也保证浏览器不把横滑当成滚动）。
 */
function SwipeableThreadCard({
  thread,
  open,
  onOpen,
  onClose,
  onOpenThread,
  onRename,
  onDelete,
}: {
  thread: AIThread;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onOpenThread: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const gesture = useRef<SwipeGesture | null>(null);
  const offsetRef = useRef<number | null>(null);
  const suppressClick = useRef(false);

  const setOffset = (value: number | null) => {
    offsetRef.current = value;
    setDragOffset(value);
  };

  const begin = (x: number, y: number, touchId?: number) => {
    gesture.current = {
      startX: x,
      startY: y,
      startOffset: open ? -SWIPE_ACTION_WIDTH : 0,
      axis: null,
      moved: false,
      ...(touchId !== undefined ? { touchId } : {}),
    };
    suppressClick.current = false;
  };

  const move = (x: number, y: number) => {
    const g = gesture.current;
    if (!g) return;
    const dx = x - g.startX;
    const dy = y - g.startY;
    if (g.axis === null) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (Math.abs(dx) <= Math.abs(dy)) {
        // 竖直手势：让页面正常滚动，这次不再当横滑处理
        g.axis = 'y';
        gesture.current = null;
        setOffset(null);
        return;
      }
      g.axis = 'x';
      g.moved = true;
    }
    if (g.axis !== 'x') return;
    const next = Math.max(-SWIPE_ACTION_WIDTH, Math.min(0, g.startOffset + dx));
    setOffset(next);
  };

  const end = () => {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    if (g.axis === 'x' && g.moved) {
      const finalOffset = offsetRef.current ?? (open ? -SWIPE_ACTION_WIDTH : 0);
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 80);
      setOffset(null);
      if (finalOffset <= -SWIPE_OPEN_THRESHOLD) onOpen();
      else onClose();
      return;
    }
    setOffset(null);
  };

  const touchById = (list: {
    length: number;
    [index: number]: { identifier: number; clientX: number; clientY: number } | undefined;
  }): { identifier: number; clientX: number; clientY: number } | null => {
    const id = gesture.current?.touchId;
    if (id === undefined) return null;
    for (let i = 0; i < list.length; i += 1) {
      const t = list[i];
      if (t && t.identifier === id) return t;
    }
    return null;
  };

  const offset = dragOffset ?? (open ? -SWIPE_ACTION_WIDTH : 0);

  return (
    <div className="thread-swipe">
      <button
        className="thread-swipe__action"
        aria-label={`删除 ${thread.title}`}
        onClick={(e) => {
          e.stopPropagation();
          onDelete();
        }}
      >
        删除
      </button>
      <div
        className={`thread-swipe__foreground${
          dragOffset !== null ? ' thread-swipe__foreground--dragging' : ''
        }`}
        style={{ transform: `translateX(${offset}px)` }}
        onTouchStart={(e) => {
          if (e.touches.length !== 1) return;
          const t = e.touches[0];
          if (!t) return;
          begin(t.clientX, t.clientY, t.identifier);
        }}
        onTouchMove={(e) => {
          const t = touchById(e.touches);
          if (t) move(t.clientX, t.clientY);
        }}
        onTouchEnd={() => end()}
        onTouchCancel={() => end()}
        onPointerDown={(e) => {
          if (e.pointerType === 'touch' || e.button !== 0) return;
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            /* 测试环境可能没有指针捕获，不影响拖动 */
          }
          begin(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'touch') return;
          move(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (e.pointerType === 'touch') return;
          end();
        }}
        onPointerCancel={(e) => {
          if (e.pointerType === 'touch') return;
          end();
        }}
      >
        <div className="thread-card">
          <button
            className="thread-card__main"
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              if (open) {
                onClose();
                return;
              }
              onOpenThread();
            }}
          >
            <div className="thread-card__title">{thread.title}</div>
            <div className="thread-card__preview">
              {/* 建会话时 lastMessageAt 就被写成当下，所以「0 条」的会话会显示成
                  「今天」—— 看着像聊过。一条消息都还没有时直说 */}
              {thread.messageCount === 0
                ? '还没有消息，点进去问第一句'
                : thread.lastMessagePreview || '（没有文字预览）'}
            </div>
            <div className="thread-card__meta">
              {humanDay(thread.lastMessageAt)} · {thread.messageCount} 条
            </div>
          </button>
          <button
            className="thread-card__rename"
            aria-label={`重命名 ${thread.title}`}
            onClick={onRename}
          >
            ✎
          </button>
        </div>
      </div>
    </div>
  );
}

/** 回收站里还剩几天被自动清空（向上取整，0 = 已到期） */
function trashDaysLeft(deletedAt: number, nowMs: number = Date.now()): number {
  const left = deletedAt + AI_THREAD_TRASH_RETENTION_MS - nowMs;
  if (left <= 0) return 0;
  return Math.ceil(left / (24 * 60 * 60 * 1000));
}

/** AI 会话回收站：恢复会话或彻底删除，满 7 天的会在打开时顺手清掉 */
export function AIThreadTrashScreen() {
  const nav = useNav();
  const deleted = useDeletedAIThreads() ?? [];
  const [purgeTarget, setPurgeTarget] = useState<AIThread | null>(null);

  useEffect(() => {
    void purgeExpiredAIThreads();
  }, []);

  return (
    <>
      <Header title="回收站" onBack={() => nav.back()} />
      <div className="screen">
        {deleted.length === 0 ? (
          <Empty
            icon="list"
            title="回收站是空的"
            body="在会话列表里向左滑动并点「删除」的会话会先放到这里，7 天后自动清空。"
          />
        ) : (
          <>
            <div className="card__hint" style={{ marginBottom: 12, lineHeight: 1.7 }}>
              删除的会话会在这里保留 7 天，到期自动彻底清空。彻底删除后无法恢复。
            </div>
            {deleted.map((t) => {
              const days = t.deletedAt != null ? trashDaysLeft(t.deletedAt) : 0;
              return (
                <div className="card" key={t.id} style={{ marginBottom: 12 }}>
                  <div className="card__head">
                    <div style={{ minWidth: 0 }}>
                      <div className="card__title">{t.title}</div>
                      <div className="card__hint" style={{ marginTop: 3 }}>
                        {t.deletedAt != null ? `${humanDay(t.deletedAt)}删除 · ` : ''}
                        {days > 0 ? `${days} 天后自动清空` : '即将自动清空'}
                      </div>
                      <div className="thread-card__preview" style={{ marginTop: 6 }}>
                        {t.messageCount === 0
                          ? '没有消息'
                          : t.lastMessagePreview || '（没有文字预览）'}
                      </div>
                    </div>
                  </div>
                  <div className="btn-row" style={{ marginTop: 10 }}>
                    <button
                      className="btn btn--block"
                      onClick={() => void restoreAIThread(t.id)}
                    >
                      恢复
                    </button>
                    <button
                      className="btn btn--danger btn--block"
                      onClick={() => setPurgeTarget(t)}
                    >
                      彻底删除
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {purgeTarget && (
        <ConfirmSheet
          title="彻底删除会话"
          message={`「${purgeTarget.title}」和它的全部消息会被永久删除，无法恢复。`}
          confirmLabel="彻底删除"
          danger
          onConfirm={() => {
            const target = purgeTarget;
            setPurgeTarget(null);
            void purgeAIThread(target.id);
          }}
          onClose={() => setPurgeTarget(null)}
        />
      )}
    </>
  );
}

export function AIThreadsScreen() {
  const nav = useNav();
  const threads = useAIThreads();
  const providers = useAIProviders();
  // 用列表而不是 useActiveProvider()：那个 hook 的 undefined 既表示「还在加载」
  // 也表示「一份都没有」，界面分不出该转圈还是该显示空状态；数组就能分
  const list = providers ?? [];
  const active = list.find((p) => p.isActive);
  const lockRef = useRef(false);
  const memories = useAIMemories();
  const pendingMemories = usePendingMemories();
  const savedCount = memories?.length ?? 0;
  const deletedThreads = useDeletedAIThreads() ?? [];
  const [renaming, setRenaming] = useState<AIThread | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [openSwipeId, setOpenSwipeId] = useState<ID | null>(null);
  const [trashToast, setTrashToast] = useState<string | null>(null);
  const trashToastTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (trashToastTimer.current !== null) window.clearTimeout(trashToastTimer.current);
    },
    [],
  );

  const deleteFromList = (target: AIThread) => {
    setOpenSwipeId(null);
    void deleteAIThread(target.id).then(() => {
      setTrashToast('已移到回收站，7 天内可以恢复');
      if (trashToastTimer.current !== null) window.clearTimeout(trashToastTimer.current);
      trashToastTimer.current = window.setTimeout(() => setTrashToast(null), TRASH_TOAST_MS);
    });
  };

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
            body={`每次提问都会自动带上一张训练与身体的状态卡（最近几周的训练量、最近一次训练、进行中的目标），发给「${active.label}」；需要更早、更细的记录时它会自己去查。它也能帮你往动作库里加动作、补录训练和身体数据、建目标 —— 这类改动会先给你看一张确认卡，你点了确认才写入。可以从下面这些问起。`}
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
          <div className="thread-list">
            {threads.map((t) => (
              <SwipeableThreadCard
                key={t.id}
                thread={t}
                open={openSwipeId === t.id}
                onOpen={() => setOpenSwipeId(t.id)}
                onClose={() => setOpenSwipeId((cur) => (cur === t.id ? null : cur))}
                onOpenThread={() => nav.push({ name: 'ai-chat', threadId: t.id })}
                onRename={() => {
                  setOpenSwipeId(null);
                  setRenaming(t);
                  setTitleDraft(t.title);
                }}
                onDelete={() => deleteFromList(t)}
              />
            ))}
          </div>
        )}

        {deletedThreads.length > 0 && (
          <div className="card card--flush" style={{ marginTop: 14 }}>
            <button
              className="row row--tap"
              aria-label="回收站"
              style={{ width: '100%', textAlign: 'left' }}
              onClick={() => {
                setOpenSwipeId(null);
                nav.push({ name: 'ai-trash' });
              }}
            >
              <div className="row__main">
                <div className="row__title">回收站</div>
                <div className="row__sub">
                  {deletedThreads.length} 个已删除会话 · 7 天后自动清空
                </div>
              </div>
              <span className="row__chevron">›</span>
            </button>
          </div>
        )}

        {pendingMemories.length > 0 && (
          <button
            className="card"
            style={{
              width: '100%',
              marginTop: 14,
              textAlign: 'left',
              borderColor: 'var(--accent)',
            }}
            onClick={() => nav.push({ name: 'memories' })}
          >
            <div className="row__title">
              有 {pendingMemories.length} 条记忆等你确认
            </div>
            <div className="row__sub" style={{ marginTop: 4 }}>
              刚从聊过的内容里提炼出来，勾选之后才会记住。
            </div>
          </button>
        )}

        {savedCount > 0 && (
          <div className="card card--flush" style={{ marginTop: 14 }}>
            <button
              className="row row--tap"
              style={{ width: '100%', textAlign: 'left' }}
              onClick={() => nav.push({ name: 'memories' })}
            >
              <div className="row__main">
                <div className="row__title">长期记忆</div>
                <div className="row__sub">
                  助手记住的 {savedCount} 条事实，每次对话都会带上
                </div>
              </div>
              <span className="row__chevron">›</span>
            </button>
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

        {threads !== undefined && threads.length > 0 && (
          <div style={{ marginTop: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.7 }}>
            长会话会自动把滑出窗口的较早内容压成一段前情提要，原文一条都不会删；
            点进会话右上角的 ⓘ 能看到这次到底发了什么。想改标题，点列表行右边的 ✎；
            向左滑动某条会话可以删除，删除的会话会在回收站保留 7 天。
          </div>
        )}
      </div>

      {renaming !== null && (
        <Sheet
          title="重命名会话"
          onClose={() => setRenaming(null)}
          footer={
            <button
              className="btn btn--primary btn--block"
              disabled={titleDraft.trim() === ''}
              onClick={() => {
                const title = titleDraft.trim();
                if (title === '') return;
                void updateAIThread(renaming.id, { title }).then(() => setRenaming(null));
              }}
            >
              保存
            </button>
          }
        >
          <input
            className="input"
            aria-label="会话标题"
            value={titleDraft}
            maxLength={40}
            onChange={(e) => setTitleDraft(e.target.value)}
          />
          <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            默认标题是第一条消息的前几个字；改过之后就一直用你起的名字。
          </div>
        </Sheet>
      )}

      {trashToast !== null && (
        <div className="chat__copy-toast" role="status" aria-live="polite">
          {trashToast}
        </div>
      )}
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
  const [pending, setPending] = useState<{
    text: string;
    images: AIMessageImage[];
  } | null>(null);
  /** 待发送的图片（每条消息最多 MAX_MESSAGE_IMAGES 张）。发送或移除后清空 */
  const [images, setImages] = useState<AIMessageImage[]>([]);
  const [imageBusy, setImageBusy] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [ctx, setCtx] = useState<string | null>(null);
  /**
   * 被选中的气泡（长按复制后默认全选）。进入这个状态后气泡才恢复原生
   * 文本选择，用户可以拖两端手柄改选其中一段再系统拷贝；点别处自动退出。
   */
  const [selectingKey, setSelectingKey] = useState<string | null>(null);
  /** 同一个气泡再次长按也要重新全选（key 没变时 effect 不会重跑） */
  const [selectionTick, setSelectionTick] = useState(0);
  const selectingKeyRef = useRef<string | null>(null);
  selectingKeyRef.current = selectingKey;
  const [copyToast, setCopyToast] = useState<string | null>(null);

  // 语音识别出来的文字直接替换草稿；用户自己打字或发送时 cancel()，
  // 立刻丢弃还在路上的识别结果，避免两边抢输入框
  const speech = useSpeechInput(setDraft);

  const [attachOpen, setAttachOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  /** 识别到 B 站链接时先解释看不了，再给字幕导入的入口；text 是待发原文 */
  const [video, setVideo] = useState<{ link: string; text: string } | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** 用户往回翻的时候别把他拽回底部 */
  const stickRef = useRef(true);

  /**
   * 输入框跟着内容长高（微信/飞书那样），超过上限改为框内滚动。
   * 先把高度归零再读 scrollHeight：缩短文字时当前高度会把 scrollHeight
   * 撑住，不归零就永远缩不回去。
   */
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (el === null) return;
    // 测试环境（jsdom）里 scrollHeight 恒为 0；保持 CSS 的 min-height
    if (el.scrollHeight <= 0) return;
    el.style.height = 'auto';
    const content = el.scrollHeight;
    el.style.height = `${Math.min(content, COMPOSER_MAX_HEIGHT)}px`;
    el.style.overflowY = content > COMPOSER_MAX_HEIGHT ? 'auto' : 'hidden';
    // 输入框变高会挤掉消息列表的可视高度；贴在底部时要继续贴着
    const list = listRef.current;
    if (list !== null && stickRef.current) list.scrollTop = list.scrollHeight;
  }, [draft]);

  useEffect(() => {
    const el = listRef.current;
    if (!el || !stickRef.current) return;
    // 必须是这个 div 的 scrollTop：body 是 position:fixed + overflow:hidden，
    // window.scrollTo 在真机上什么也不会发生
    el.scrollTop = el.scrollHeight;
  }, [chat.messages, chat.partial]);

  useEffect(() => {
    if (copyToast === null) return;
    const id = window.setTimeout(() => setCopyToast(null), COPY_TOAST_MS);
    return () => window.clearTimeout(id);
  }, [copyToast]);

  /** 选中状态变化后，把对应气泡的全部文字设为选区（拖手柄即可改选） */
  useEffect(() => {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    if (sel === null) return;
    if (selectingKey === null) {
      sel.removeAllRanges();
      return;
    }
    const list = listRef.current;
    if (list === null) return;
    const bubble = [...list.querySelectorAll<HTMLElement>('[data-copy-key]')].find(
      (n) => n.dataset.copyKey === selectingKey,
    );
    if (!bubble) return;
    sel.removeAllRanges();
    sel.selectAllChildren(bubble);
  }, [selectingKey, selectionTick]);

  /**
   * 气泡长按复制：与微信一致，长按气泡默认复制整条文字；同时全选气泡内文字，
   * 进入可选择状态，用户可再拖动选区手柄截取其中一段。
   *
   * 默认气泡上 `user-select: none`，屏蔽 iOS 自带的慢速长按选词，保证我们的
   * 长按计时器（420ms）先触发；进入 selecting 状态后才打开原生选择。
   */
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    let timer: number | null = null;
    let armed: {
      key: string;
      startX: number;
      startY: number;
      touchId: number | null;
      pointerType: 'touch' | 'mouse';
    } | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const bubbleAt = (target: EventTarget | null): HTMLElement | null => {
      const node = (target as Element | null)?.closest?.<HTMLElement>('[data-copy-key]');
      if (!node || !el.contains(node)) return null;
      return node;
    };

    const findBubble = (key: string): HTMLElement | null =>
      [...el.querySelectorAll<HTMLElement>('[data-copy-key]')].find(
        (n) => n.dataset.copyKey === key,
      ) ?? null;

    const clearSelectionIfOutside = (node: HTMLElement | null) => {
      const cur = selectingKeyRef.current;
      if (cur === null) return;
      if (node !== null && node.dataset.copyKey === cur) return;
      setSelectingKey(null);
    };

    const trigger = (key: string) => {
      const node = findBubble(key);
      if (!node) return;
      const text = node.textContent ?? '';
      if (text.trim() === '') return;
      setSelectingKey(key);
      setSelectionTick((n) => n + 1);
      void copyText(text).then((ok) => {
        setCopyToast(ok ? '已复制整条消息 · 拖动选框可改选部分' : '复制失败，请重试');
      });
    };

    const arm = (state: NonNullable<typeof armed>) => {
      clearTimer();
      armed = state;
      timer = window.setTimeout(() => {
        timer = null;
        const current = armed;
        armed = null;
        if (!current) return;
        trigger(current.key);
        try {
          navigator.vibrate?.(10);
        } catch {
          /* 不支持震动就算了 */
        }
      }, LONG_PRESS_MS);
    };

    const touchById = (list: TouchList, id: number | null): Touch | null => {
      if (id === null) return null;
      for (let i = 0; i < list.length; i += 1) {
        const t = list[i];
        if (t && t.identifier === id) return t;
      }
      return null;
    };

    const onTouchStart = (e: TouchEvent) => {
      const node = bubbleAt(e.target);
      clearSelectionIfOutside(node);
      if (armed || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const key = node?.dataset.copyKey ?? '';
      if (!touch || key === '') return;
      arm({
        key,
        startX: touch.clientX,
        startY: touch.clientY,
        touchId: touch.identifier,
        pointerType: 'touch',
      });
    };

    const onTouchMove = (e: TouchEvent) => {
      const current = armed;
      if (!current || current.pointerType !== 'touch') return;
      const touch = touchById(e.touches, current.touchId) ?? e.touches[0];
      if (!touch) return;
      if (
        Math.abs(touch.clientX - current.startX) > MOVE_CANCEL_PX ||
        Math.abs(touch.clientY - current.startY) > MOVE_CANCEL_PX
      ) {
        clearTimer();
        armed = null;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const current = armed;
      if (!current || current.pointerType !== 'touch') return;
      if (touchById(e.touches, current.touchId)) return;
      clearTimer();
      armed = null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const node = bubbleAt(e.target);
      clearSelectionIfOutside(node);
      if (armed) return;
      const key = node?.dataset.copyKey ?? '';
      if (key === '') return;
      arm({
        key,
        startX: e.clientX,
        startY: e.clientY,
        touchId: null,
        pointerType: 'mouse',
      });
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      const current = armed;
      if (!current || current.pointerType !== 'mouse') return;
      if (
        Math.abs(e.clientX - current.startX) > MOVE_CANCEL_PX ||
        Math.abs(e.clientY - current.startY) > MOVE_CANCEL_PX
      ) {
        clearTimer();
        armed = null;
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      if (!armed || armed.pointerType !== 'mouse') return;
      clearTimer();
      armed = null;
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    return () => {
      clearTimer();
      armed = null;
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, []);

  // 重试等不经过 submit 的发送入口也要把麦克风关掉并丢弃迟到结果，
  // 否则识别结果会继续改刚被清空的输入框
  const cancelSpeech = speech.cancel;
  useEffect(() => {
    if (chat.streaming) cancelSpeech();
  }, [chat.streaming, cancelSpeech]);

  /**
   * 离开会话时才做两件后台事：提炼长期记忆、给长会话补前情提要。
   * 用 ref 存最新状态：卸载的 cleanup 读到的是最后一次渲染的值，而不是
   * effect 创建时的旧值。会话被删掉时 thread 先变 undefined，这里自然置空，
   * 不会为一个已经删掉的会话发请求。
   */
  const extractRef = useRef<{
    threadTitle: string;
    consented: boolean;
  } | null>(null);
  extractRef.current =
    thread !== undefined && settings !== undefined
      ? {
          threadTitle: thread.title,
          consented: settings.aiConsentedAt != null,
        }
      : null;

  useEffect(() => {
    return () => {
      const input = extractRef.current;
      if (input === null) return;
      /**
       * 流还在这边跑的时候不能马上提炼：读到的历史里会缺最后那条回复，
       * 摘要也会停在半句话上。等这一轮彻底结束（回复已落库）再读一次。
       */
      whenThreadIdle(threadId, () => {
        void listAIMessages(threadId).then((messages) => {
          maybeExtractMemories({
            threadId,
            threadTitle: input.threadTitle,
            messages,
            consented: input.consented,
          });
          // 摘要要的是「这次聊到哪」，会话标题用不上
          maybeSummarizeThread({ threadId, messages, consented: input.consented });
        });
      });
    };
  }, [threadId]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
  };

  const canSend = active !== undefined && thread !== undefined;

  const fire = (text: string, pics: AIMessageImage[]) => {
    // 发送后必须清空、且不再接受迟到识别结果，否则刚发出的文字会留在输入框里
    speech.cancel();
    setDraft('');
    setImages([]);
    setImageError(null);
    // 不接住的话，任何一次 rejection 都会变成 Node 的 unhandled rejection
    void chat.send(text, pics).catch((err) => console.warn('AI 发送失败', err));
  };

  /** 过完「B 站链接」这一关之后真正发送：同意页 → 请求 */
  const deliver = (text: string) => {
    speech.cancel();
    // 第一次联网前必须明确同意。aiConsentedAt 为空时一个请求都不发
    if (settings?.aiConsentedAt == null) {
      setPending({ text, images });
      return;
    }
    fire(text, images);
  };

  const submit = () => {
    const t = draft.trim();
    if ((t === '' && images.length === 0) || !canSend || chat.streaming) return;
    // 模型打不开 B 站视频。先拦住并给出「怎么把内容弄进来」，而不是让它
    // 回一句「我无法访问链接」，白等一轮。带图时不拦 —— 图本身就是要发的内容
    if (images.length === 0) {
      const link = findVideoLink(t);
      if (link !== null) {
        speech.cancel();
        setVideo({ link, text: t });
        return;
      }
    }
    deliver(t);
  };

  /** 逐张处理：一张失败不影响其余的，失败原因留在输入栏上方 */
  const pickImages = (files: File[]) => {
    const room = MAX_MESSAGE_IMAGES - images.length;
    if (room <= 0) {
      setImageError(`一条消息最多带 ${MAX_MESSAGE_IMAGES} 张图`);
      return;
    }
    const batch = files.slice(0, room);
    if (files.length > room) {
      setImageError(`一条消息最多带 ${MAX_MESSAGE_IMAGES} 张图，多出的没有加进来`);
    } else {
      setImageError(null);
    }
    setImageBusy(true);
    void (async () => {
      try {
        for (const file of batch) {
          const result = await fileToChatImage(file);
          if (!result.ok) {
            setImageError(result.error);
            continue;
          }
          // 用函数式更新：循环里别的状态可能已经变了
          setImages((prev) =>
            prev.length >= MAX_MESSAGE_IMAGES ? prev : [...prev, result.image],
          );
        }
      } catch (err) {
        console.warn('图片处理失败', err);
        setImageError('读不出这张图，换一张试试。');
      } finally {
        setImageBusy(false);
      }
    })();
  };

  /** 把整理好的文稿接在草稿后面；返回是否成功，失败原因由调用方展示 */
  const mergeImport = (fileName: string, text: string): void => {
    speech.cancel();
    const block = buildImportBlock(fileName, text);
    setDraft((prev) =>
      prev.trim() === ''
        ? `${block}\n\n`
        : `${prev.replace(/\s+$/, '')}\n\n${block}\n\n`,
    );
  };

  const applyPaste = () => {
    const result = preparePastedText(pasteText);
    if (!result.ok) {
      setPasteError(result.error);
      return;
    }
    mergeImport('粘贴的文稿', result.value.text);
    setPasteOpen(false);
    setPasteText('');
    setPasteError(null);
    setImportError(null);
  };

  const readImportFile = (file: File) => {
    if (file.size > MAX_IMPORT_BYTES) {
      setImportError('文件超过 2MB，先精简一下再导入。');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = prepareImport(file.name, String(reader.result ?? ''));
      if (!result.ok) {
        setImportError(result.error);
        return;
      }
      mergeImport(file.name, result.value.text);
      setImportError(null);
    };
    reader.onerror = () => setImportError('读不了这个文件，换一个试试。');
    reader.readAsText(file);
  };

  const openContext = () => {
    setCtxOpen(true);
    setCtx(null);
    void Promise.all([getAIContextSnapshot(), listAIMemories()])
      .then(([snap, memories]) => {
        // 预览必须和真发出去的一致：记忆块、前情提要也是每轮都带的，
        // 只展示状态卡会让用户以为这些没发出去
        setCtx(
          [
            formatAIStateCard(snap),
            formatMemoryBlock(memories),
            formatSummaryBlock(thread?.summary ?? null),
          ]
            .filter((part) => part !== '')
            .join('\n\n'),
        );
      })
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
            {messageImages(m).map((img, i) => (
              <img
                className="chat__image"
                key={`${m.id}-img-${i}`}
                src={img.dataUrl}
                alt="发送的图片"
                width={img.width}
                height={img.height}
              />
            ))}
            {m.content !== '' && (
              <div
                className={`chat__bubble${
                  selectingKey === `msg:${m.id}` ? ' chat__bubble--selecting' : ''
                }`}
                data-copy-key={`msg:${m.id}`}
              >
                {m.content}
              </div>
            )}
            {/* 重开 app 后活动行从消息自己身上读回来 —— 那段工具返回没落库，
                所以这里只能显示「查了什么」，不能显示「查到了什么」 */}
            {m.role === 'assistant' && <ToolLines items={m.toolCalls ?? []} />}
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
              // 已经在查数据时不再说「正在思考」：下面那行说得更具体
              chat.tools.length === 0 ? (
                <div className="chat__bubble chat__bubble--muted">正在思考…</div>
              ) : null
            ) : (
              <div
                className={`chat__bubble${
                  selectingKey === 'stream' ? ' chat__bubble--selecting' : ''
                }`}
                data-copy-key="stream"
              >
                {chat.partial}
                <span className="chat__caret" />
              </div>
            )}
            <ToolLines items={chat.tools} />
          </div>
        )}

        {messages.length === 0 && !chat.streaming && (
          <div className="chat__intro">
            会自动带上一张训练与身体的状态卡；要精确到某一组、某一天时，它会自己去查完整记录。
            也能让它补录或新增 —— 那种改动会先弹一张确认卡，你点了确认才写入。
            问什么都可以，比如「我 10-13 硬拉做了哪几组」。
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

      {/* 降级提示。不落库，所以只在刚发生的那一轮显示 —— 下次提问会重新得出同样的结论 */}
      {chat.notice !== null && <div className="chat__hint">{chat.notice}</div>}

      {copyToast !== null && (
        <div className="chat__copy-toast" role="status" aria-live="polite">
          {copyToast}
        </div>
      )}

      {orphan && active !== undefined && (
        <div className="chat__hint">
          原来的模型配置已被删除，这条会话现在由「{active.label}」回答。
        </div>
      )}

      {speech.error !== null && <div className="chat__hint">{speech.error}</div>}
      {importError !== null && <div className="chat__hint">{importError}</div>}

      {imageError !== null && <div className="chat__hint">{imageError}</div>}

      {images.length > 0 && (
        <div className="chat__attach">
          {images.map((img, i) => (
            <div className="chat__attach-item" key={`pending-${i}`}>
              <img className="chat__attach-thumb" src={img.dataUrl} alt="待发送的图片" />
              <button
                className="chat__attach-x"
                aria-label={`移除第 ${i + 1} 张图片`}
                onClick={() => setImages((prev) => prev.filter((_, j) => j !== i))}
              >
                ×
              </button>
            </div>
          ))}
          <div className="chat__attach-note">
            {images.length}/{MAX_MESSAGE_IMAGES} 张 · 点发送才发出
          </div>
        </div>
      )}

      <div className="chat-composer">
        <input
          ref={fileRef}
          type="file"
          accept={IMPORT_ACCEPT}
          style={{ display: 'none' }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // 清空 value，否则同一个文件选第二次不会触发 change
            e.target.value = '';
            if (file) readImportFile(file);
          }}
        />
        <input
          ref={imageRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length > 0) pickImages(files);
          }}
        />
        <button
          className="btn btn--ghost chat__round"
          style={{ flexShrink: 0, minHeight: 44 }}
          aria-label="添加附件"
          disabled={!canSend || chat.streaming}
          onClick={() => {
            setImportError(null);
            setAttachOpen(true);
          }}
        >
          <AppIcon name="paperclip" size={21} />
        </button>
        {speech.supported && (
          <button
            className={`btn btn--ghost chat__round${speech.listening ? ' chat__round--on' : ''}`}
            style={{ flexShrink: 0, minHeight: 44 }}
            aria-label={speech.listening ? '停止语音输入' : '语音输入'}
            aria-pressed={speech.listening}
            disabled={!canSend || speech.busy || chat.streaming}
            onClick={() => speech.toggle(draft)}
          >
            <AppIcon name="mic" size={22} />
          </button>
        )}
        <textarea
          ref={composerRef}
          className="input chat__textarea"
          value={draft}
          aria-label="输入消息"
          rows={1}
          placeholder={canSend ? '问点什么…' : '先配置一个模型'}
          disabled={!canSend}
          onChange={(e) => {
            // 用户伸手改字：以手打的为准，立刻丢掉识别中/停止后还在等的结果，
            // 否则迟到的 partial 会把刚输入的文字覆盖掉
            speech.cancel();
            setDraft(e.target.value);
          }}
          onFocus={() => setSelectingKey(null)}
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
            disabled={!canSend || (draft.trim() === '' && images.length === 0)}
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
          message={`接下来会把一张训练与身体的状态卡（最近几周的训练量、最近一次训练、主要纪录和进行中的目标）发送到「${
            active?.label ?? '未配置'
          }」，用于生成回复。回答需要更精确的数据时，它还会自己去查这台设备上的训练与身体记录 —— 范围是任意日期，读不到模型配置和 API Key。它也会**提议**改动（比如往动作库里加一个动作、补录一次训练）：这类改动每次都会先给你看一张确认卡，你点了确认才会写入，取消就什么都不写。如果用语音输入，音频会交给系统语音识别处理（可能由 Apple 完成识别），识别出的文字只填进输入框、不会自动发出。如果你选了图片发送，图片也会压缩后直接发给同一个服务商。AI 建议仅供参考，不能替代医生或教练，身体不适请就医。`}
          confirmLabel="同意并发送"
          onConfirm={() => {
            const p = pending;
            void updateSettings({ aiConsentedAt: Date.now() })
              .then(() => fire(p.text, p.images))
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
            下面是每次提问时附带的内容。它不落库，每次发送重新生成，所以数字永远是最新的。
            如果有，还会带上你确认过的长期记忆，以及这次长会话的前情提要（较早的原文不在窗口里，
            已被压缩成摘要）。
            <br />
            状态卡只是概览：只列最近几周的训练量、最近一次训练、几个主要纪录和进行中的目标。
            需要精确数字时，它用工具去查本机库里的逐组记录、完整历史、身体指标与目标 ——
            任意日期都可以查，但拿不到模型配置和 API Key。
            <br />
            它也能改动作库、补录训练与身体数据、建目标。每次改动都会先弹一张确认卡列出要写什么，
            你点确认才写入；取消就什么都不写。它没有删除能力，动作只能归档。
          </div>
          <div className="chat__ctx">{ctx ?? '正在整理…'}</div>
        </Sheet>
      )}

      {attachOpen && (
        <Sheet title="添加附件" onClose={() => setAttachOpen(false)}>
          <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.7 }}>
            附件和输入框里的文字会作为
            <strong>同一条消息</strong>
            发出：选完只是放进输入栏上方的预览，点了「发送」才会真的发出去，不会在你打字之前先让助手开始看。
          </div>

          <button
            className="btn btn--block"
            style={{ marginTop: 12 }}
            aria-label="从相册选照片"
            disabled={active?.supportsVision !== true || imageBusy}
            onClick={() => {
              setAttachOpen(false);
              setImageError(null);
              imageRef.current?.click();
            }}
          >
            {imageBusy ? '正在处理图片…' : `从相册选照片（最多 ${MAX_MESSAGE_IMAGES} 张）`}
          </button>
          <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            {active?.supportsVision === true
              ? '训练截图、体脂秤/皮褶读数、动作姿势都可以。发之前会自动压缩。'
              : '当前模型没开启看图。去「模型配置」编辑在用的那份，把「看图能力」选成「能看图」。'}
          </div>

          <button
            className="btn btn--block"
            style={{ marginTop: 12 }}
            onClick={() => {
              setAttachOpen(false);
              fileRef.current?.click();
            }}
          >
            选择文件（笔记 / CSV / 字幕）
          </button>
          <div style={{ marginTop: 6, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            支持 txt / md / csv / srt / vtt，srt 和 vtt 会自动去掉时间轴与序号，
            最多 {MAX_IMPORT_CHARS} 字。内容会插进输入框，可以接着写问题。
          </div>

          <button
            className="btn btn--block"
            style={{ marginTop: 12 }}
            onClick={() => {
              setAttachOpen(false);
              setPasteError(null);
              setPasteOpen(true);
            }}
          >
            粘贴字幕或文稿
          </button>

          <div
            style={{
              marginTop: 16,
              paddingTop: 12,
              borderTop: '1px solid var(--border)',
              fontSize: 12.5,
              color: 'var(--text-faint)',
              lineHeight: 1.7,
            }}
          >
            视频暂时不能直接发给模型（OpenAI / Anthropic 的接口都不吃视频文件）。
            想让它看动作，可以截 2–4 张关键帧当照片发；想看讲解，就复制字幕走上面的导入。
          </div>
        </Sheet>
      )}

      {pasteOpen && (
        <Sheet
          title="粘贴字幕或文稿"
          onClose={() => setPasteOpen(false)}
          footer={
            <button
              className="btn btn--primary btn--block"
              disabled={pasteText.trim() === ''}
              onClick={applyPaste}
            >
              插入输入框
            </button>
          }
        >
          <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.7 }}>
            从 B 站视频页复制字幕，或把训练计划、笔记贴进来。最多 {MAX_IMPORT_CHARS} 字，
            插入后可以接着在输入框里写问题。
          </div>
          <textarea
            className="input"
            aria-label="粘贴的文稿"
            rows={8}
            style={{ marginTop: 10, minHeight: 180, lineHeight: 1.6 }}
            placeholder="在这里粘贴……"
            value={pasteText}
            onChange={(e) => {
              setPasteText(e.target.value);
              setPasteError(null);
            }}
          />
          <div
            style={{
              marginTop: 6,
              fontSize: 12.5,
              color: pasteText.length > MAX_IMPORT_CHARS ? 'var(--red)' : 'var(--text-faint)',
            }}
          >
            {pasteText.length} / {MAX_IMPORT_CHARS} 字
          </div>
          {pasteError !== null && (
            <div style={{ marginTop: 6, fontSize: 13, color: 'var(--red)' }}>{pasteError}</div>
          )}
        </Sheet>
      )}

      {video !== null && (
        <Sheet
          title="这个链接我读不到内容"
          onClose={() => setVideo(null)}
          footer={
            <div className="btn-row">
              <button className="btn btn--ghost" onClick={() => setVideo(null)}>
                取消
              </button>
              <button
                className="btn btn--primary btn--block"
                onClick={() => {
                  const text = video.text;
                  setVideo(null);
                  deliver(text);
                }}
              >
                仍然发送链接
              </button>
            </div>
          }
        >
          <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.7 }}>
            模型打不开视频，也听不到里面的声音，只能看到这条链接
            <span style={{ color: 'var(--text-faint)' }}>（{video.link}）</span>。
            想让它学视频里的训练计划，可以在 B 站视频页把「字幕」复制下来，或把简介、文稿贴进来。
          </div>
          <button
            className="btn btn--primary btn--block"
            style={{ marginTop: 12 }}
            onClick={() => {
              setVideo(null);
              setPasteError(null);
              setPasteOpen(true);
            }}
          >
            粘贴字幕或文稿
          </button>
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

      {/* 待确认的写入。出现它的时候库里的数据**一个字节都还没变** */}
      {chat.confirm !== null && (
        <AIConfirmCard state={chat.confirm} onDecision={chat.resolveConfirm} />
      )}

      {confirmDelete && thread && (
        <ConfirmSheet
          title="删除会话"
          message={`「${thread.title}」会移到回收站，7 天内可以恢复；彻底删除或在回收站里等满 7 天才会真正消失。`}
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
