import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { ID } from '../db/types';

/** 按住多久算「按住了」。太短会误触，太长会让人以为没按对 */
const LONG_PRESS_MS = 420;
/** 长按之前手指移动超过这么多像素就当成滚动，取消这次按压 */
const MOVE_CANCEL_PX = 8;
/** 拖完之后紧跟的那次 click 要吞掉，否则松手会顺手点开详情页 */
const TAP_SUPPRESS_MS = 400;

interface Armed {
  id: ID;
  startX: number;
  startY: number;
  touchId: number | null;
  pointerType: 'touch' | 'mouse';
}

interface DragState {
  id: ID;
  startIndex: number;
  targetIndex: number;
  /** 被拖那一行的高度。其余行的让位距离按它算 */
  height: number;
  /** 每行中心点的 clientY。目标位置靠它判断 */
  centers: number[];
}

export interface LongPressReorder {
  /**
   * 挂在列表容器上；行本身要有 `data-reorder-id` 和 `rowStyle`。
   * 是回调 ref 而不是 RefObject —— 身体页在数据加载完之前根本不渲染这个
   * 容器，用 RefObject 的话 effect 第一次跑时拿到 null，之后容器挂上来
   * 也不会再跑，长按永远不生效
   */
  containerRef: (node: HTMLDivElement | null) => void;
  /** 当前应渲染的顺序（拖完到落库之间先用本地顺序，避免闪回原位） */
  orderedIds: ID[];
  /** 当前被拖着的行。没有拖动时为 null */
  draggingId: ID | null;
  isDragging: boolean;
  /** 行上要展开的属性：只负责标记，不接管点击 */
  itemProps: (id: ID) => { 'data-reorder-id': string };
  /** 行内联样式：被拖的跟手、其余行让位 */
  rowStyle: (id: ID, index: number) => CSSProperties | undefined;
  /** 拖动刚结束时紧跟的 click 要忽略 */
  shouldIgnoreTap: () => boolean;
}

/**
 * 长按后上下拖动排序，iOS 那种「按住、提起来、挪位置」的操作。
 *
 * 为什么用原生 touch 监听而不是 React 的 onTouchMove：拖动期间必须
 * `preventDefault()` 才能压住页面滚动，而 React 事件在根节点上是 passive 的，
 * 调了也不会生效 —— 手指一挪页面照样滚，行却不动。所以 touchmove 用
 * `{ passive: false }` 单独挂。
 *
 * 长按之前**绝不** preventDefault：那段时间里手指的移动属于滚动，用户还没
 * 表达排序意图。按住不动 420ms 才算数；中途移动超过 8px 就取消，交给正常滚动。
 *
 * 行的 DOM 顺序在拖动期间不动，只做 transform —— 真的去重排 DOM 的话，
 * React 会把被拖的节点挪到新位置，屏幕上的东西会从手指底下跳一下。
 */
export function useLongPressReorder({
  ids,
  onCommit,
  enabled = true,
}: {
  ids: ID[];
  onCommit: (ids: ID[]) => void;
  enabled?: boolean;
}): LongPressReorder {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const containerRef = useCallback((node: HTMLDivElement | null) => setContainer(node), []);
  const [pending, setPending] = useState<ID[] | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const dragRef = useRef<DragState | null>(null);
  const armedRef = useRef<Armed | null>(null);
  const timerRef = useRef<number | null>(null);
  const dragStartYRef = useRef(0);
  const startCenterRef = useRef(0);
  /** 被拖起来的那一个节点。位移直接写它的 style，不走 React */
  const dragNodeRef = useRef<HTMLElement | null>(null);
  const suppressTapUntilRef = useRef(0);
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  /**
   * 拖完先按本地顺序渲染，等 Dexie 查询回来再交班。
   * 否则松手那一刻列表会先弹回原顺序、下一帧再跳到新顺序。
   * 外部数据真的变了（比如别处取消了「加入每日记录」）时也得能自愈：
   * 只保留还存在的 id，新出现的不在 pending 里的接在末尾。
   */
  const orderedIds = useMemo(() => {
    if (!pending) return ids;
    const alive = new Set(ids);
    const kept = pending.filter((id) => alive.has(id));
    const keptSet = new Set(kept);
    return [...kept, ...ids.filter((id) => !keptSet.has(id))];
  }, [ids, pending]);

  const orderedRef = useRef<ID[]>(orderedIds);
  orderedRef.current = orderedIds;

  // 库里的顺序终于跟本地一致了，交还数据源
  useEffect(() => {
    if (!pending) return;
    if (pending.length === ids.length && pending.every((id, i) => id === ids[i])) {
      setPending(null);
    }
  }, [pending, ids]);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  /**
   * 被拖那一行的位移，直接写 DOM。
   *
   * 走 React 的话每一帧 touchmove 都要重渲染整个身体页（图表、人体图都在
   * 这一页），行是连续跟手的，重渲染一多就掉帧落后；而空位是按格跳的，
   * 看上去就成了「空位跑得比行快」。这一行的 transform 也不放进 style 属性
   * —— 那样每次重渲染都会被 React 覆盖回上一次的值，行会原地打滑
   */
  const moveDragNode = useCallback((offsetY: number) => {
    const node = dragNodeRef.current;
    if (node) node.style.transform = `translateY(${offsetY}px) scale(1.01)`;
  }, []);

  /** 按下之后可能成为一次拖动。真正生效要等计时器到点 */
  const arm = useCallback(
    (e: { id: ID; startX: number; startY: number; touchId: number | null; pointerType: 'touch' | 'mouse' }) => {
      clearTimer();
      armedRef.current = e;
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        const armed = armedRef.current;
        if (!armed) return;
        if (!container) return;
        const nodes = [...container.querySelectorAll<HTMLElement>('[data-reorder-id]')];
        const index = nodes.findIndex((n) => n.dataset.reorderId === armed.id);
        if (index < 0) return;
        const rects = nodes.map((n) => n.getBoundingClientRect());
        const centers = rects.map((r) => r.top + r.height / 2);
        const next: DragState = {
          id: armed.id,
          startIndex: index,
          targetIndex: index,
          height: rects[index]!.height,
          centers,
        };
        dragStartYRef.current = armed.startY;
        startCenterRef.current = centers[index]!;
        dragRef.current = next;
        dragNodeRef.current = nodes[index] ?? null;
        setDrag(next);
        moveDragNode(0);
        // 尽力给一次轻震动。iOS WebView 没有 vibrate，调用与否都不影响排序
        try {
          navigator.vibrate?.(10);
        } catch {
          /* 不支持震动就算了 */
        }
      }, LONG_PRESS_MS);
    },
    [clearTimer, container, moveDragNode],
  );

  const updateDrag = useCallback(
    (clientY: number) => {
      const current = dragRef.current;
      if (!current) return;
      const centers = current.centers;
      const startCenter = startCenterRef.current;
      const first = centers[0] ?? startCenter;
      const last = centers[centers.length - 1] ?? first;
      // 手指不能把行拖出列表范围 —— 拖出之后松手，行会落在列表外的地方，
      // 用户既看不见它，也不知道它排到哪去了
      const offsetY = Math.max(
        first - startCenter,
        Math.min(last - startCenter, clientY - dragStartYRef.current),
      );
      moveDragNode(offsetY);

      // 空位落在**离手指最近**的那一格。
      //
      // 以前取的是「中心点已经越过的那一格」：往下拖没问题，往上拖时按下第一帧
      // 就已经「不在」自己那一格之上了，手指才动 1px 空位就跳上去一整行，
      // 之后每越过一格再跳一行，始终领先手指最多一整行 —— 看上去就是空位跑得
      // 比行快、甚至跑到视野外去。按最近格算，空位和行最多差半行，而且永远
      // 在手指过半时才换格。
      const center = startCenter + offsetY;
      let targetIndex = 0;
      let nearest = Math.abs(center - (centers[0] ?? center));
      for (let i = 1; i < centers.length; i += 1) {
        const d = Math.abs(center - centers[i]!);
        if (d < nearest) {
          nearest = d;
          targetIndex = i;
        }
      }
      if (targetIndex === current.targetIndex) return;
      const next = { ...current, targetIndex };
      dragRef.current = next;
      setDrag(next);
    },
    [moveDragNode],
  );

  const finish = useCallback(() => {
    const current = dragRef.current;
    if (!current) return;
    clearTimer();
    armedRef.current = null;
    dragRef.current = null;
    // 提起时的那套样式由 React 收回，跟着手指的位移得这里自己撤掉
    if (dragNodeRef.current) dragNodeRef.current.style.transform = '';
    dragNodeRef.current = null;
    setDrag(null);
    // 长按过就一定吞掉随后的 click：哪怕没挪位置，用户也不是想打开详情页
    suppressTapUntilRef.current = Date.now() + TAP_SUPPRESS_MS;

    if (current.startIndex === current.targetIndex) return;
    const ordered = [...orderedRef.current];
    const [moved] = ordered.splice(current.startIndex, 1);
    if (!moved) return;
    ordered.splice(current.targetIndex, 0, moved);
    setPending(ordered);
    commitRef.current(ordered);
  }, [clearTimer]);

  useEffect(() => {
    const el = container;
    if (!el || !enabled) return;

    const rowIdAt = (target: EventTarget | null): ID | null => {
      const node = (target as HTMLElement | null)?.closest?.<HTMLElement>('[data-reorder-id]');
      if (!node || !el.contains(node)) return null;
      return node.dataset.reorderId ?? null;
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
      if (dragRef.current || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const id = rowIdAt(e.target);
      if (!touch || !id) return;
      arm({
        id,
        startX: touch.clientX,
        startY: touch.clientY,
        touchId: touch.identifier,
        pointerType: 'touch',
      });
    };

    const onTouchMove = (e: TouchEvent) => {
      if (dragRef.current) {
        const touch = touchById(e.touches, armedRef.current?.touchId ?? null) ?? e.touches[0];
        if (!touch) return;
        // 只有按住之后才拦滚动。这一下必须拦住，否则行被拖走、页面也在滚
        if (e.cancelable) e.preventDefault();
        updateDrag(touch.clientY);
        return;
      }
      const armed = armedRef.current;
      if (!armed) return;
      const touch = touchById(e.touches, armed.touchId) ?? e.touches[0];
      if (!touch) return;
      if (
        Math.abs(touch.clientX - armed.startX) > MOVE_CANCEL_PX ||
        Math.abs(touch.clientY - armed.startY) > MOVE_CANCEL_PX
      ) {
        // 手指在长按生效前就动了：这是滚动，不是排序
        clearTimer();
        armedRef.current = null;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (dragRef.current) {
        // 多指时别被另一根手指的抬起骗了：跟的那根还在，就继续拖
        if (touchById(e.touches, armedRef.current?.touchId ?? null)) return;
        finish();
        return;
      }
      clearTimer();
      armedRef.current = null;
    };

    const onPointerDown = (e: PointerEvent) => {
      // 触摸走 touch 系列；这里只补鼠标，桌面浏览器里也能拖
      if (e.pointerType !== 'mouse' || e.button !== 0 || dragRef.current) return;
      const id = rowIdAt(e.target);
      if (!id) return;
      arm({
        id,
        startX: e.clientX,
        startY: e.clientY,
        touchId: null,
        pointerType: 'mouse',
      });
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      if (dragRef.current) {
        e.preventDefault();
        updateDrag(e.clientY);
        return;
      }
      const armed = armedRef.current;
      if (!armed || armed.pointerType !== 'mouse') return;
      if (
        Math.abs(e.clientX - armed.startX) > MOVE_CANCEL_PX ||
        Math.abs(e.clientY - armed.startY) > MOVE_CANCEL_PX
      ) {
        clearTimer();
        armedRef.current = null;
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      if (dragRef.current) finish();
      else {
        clearTimer();
        armedRef.current = null;
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      clearTimer();
      armedRef.current = null;
      if (dragNodeRef.current) dragNodeRef.current.style.transform = '';
      dragNodeRef.current = null;
      if (dragRef.current) {
        dragRef.current = null;
        setDrag(null);
      }
    };
  }, [container, enabled, arm, clearTimer, finish, updateDrag]);

  const itemProps = useCallback(
    (id: ID) => ({ 'data-reorder-id': id }) as const,
    [],
  );

  const rowStyle = useCallback(
    (id: ID, index: number): CSSProperties | undefined => {
      if (!drag) return undefined;
      if (id === drag.id) {
        // transform 故意不在这里：跟手位移由 moveDragNode 直接写 DOM，
        // 放进 style 属性会在每次重渲染（空位换格）时被覆盖回旧值
        return {
          position: 'relative',
          zIndex: 3,
          background: 'var(--surface-2)',
          boxShadow: '0 10px 24px var(--scrim)',
          borderRadius: 'var(--radius-sm)',
          // 跟手期间不要过渡，否则行会慢半拍
          transition: 'none',
          willChange: 'transform',
        };
      }
      // 让位：跨过被拖行的每一行朝它原来的位置挪一格，露出一个行高的空位
      const shift =
        index > drag.startIndex && index <= drag.targetIndex
          ? -drag.height
          : index < drag.startIndex && index >= drag.targetIndex
            ? drag.height
            : 0;
      return {
        transform: shift === 0 ? undefined : `translateY(${shift}px)`,
        transition: 'transform 160ms ease',
      };
    },
    [drag],
  );

  return {
    containerRef,
    orderedIds,
    draggingId: drag?.id ?? null,
    isDragging: drag !== null,
    itemProps,
    rowStyle,
    shouldIgnoreTap: () => Date.now() < suppressTapUntilRef.current,
  };
}
