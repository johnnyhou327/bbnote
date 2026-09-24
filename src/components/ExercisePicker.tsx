import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { EQUIPMENT_LABEL, MUSCLE_GROUP_LABEL, type Exercise, type ID } from '../db/types';
import { Sheet } from './ui';

/** 最近用过的动作，按使用时间倒序。健身房里有 80% 的时间在练那几个固定动作 */
function useRecentExerciseIds(limit = 6): ID[] {
  return (
    useLiveQuery(async () => {
      const recent = await db.sets.orderBy('completedAt').reverse().limit(120).toArray();
      const seen: ID[] = [];
      for (const s of recent) {
        if (s.deletedAt) continue;
        if (!seen.includes(s.exerciseId)) seen.push(s.exerciseId);
        if (seen.length >= limit) break;
      }
      return seen;
    }, [limit]) ?? []
  );
}

/**
 * 两种用法，二选一 —— 用联合类型而不是一串可选 prop，
 * 这样「多选却忘了传 onToggle」会在编译期就报出来，而不是运行时点了没反应
 */
type ExercisePickerProps = {
  /** 本次训练已经加过的动作，避免重复添加。多选模式下要传 [] */
  excludeIds: ID[];
  onClose: () => void;
} & (
  | {
      /** 单选：点一下选中并关闭。记录页的「添加动作」用的是这一档 */
      onPick: (exerciseId: ID) => void;
      selectedIds?: undefined;
      onToggle?: undefined;
      maxSelected?: undefined;
    }
  | {
      /** 多选：点行只切换选中、不关闭，选中集合由父组件持有 */
      selectedIds: ID[];
      onToggle: (exerciseId: ID) => void;
      onPick?: undefined;
      /**
       * 多选上限。到顶之后再勾就不再接受，并把原因写在搜索框下面 ——
       * 静默忽略的话，用户看到的是「点了没反应」，而完成按钮上的数字也不动，
       * 只会以为界面卡了
       */
      maxSelected?: number;
    }
);

export function ExercisePicker(props: ExercisePickerProps) {
  const { excludeIds, selectedIds, onPick, onToggle, onClose, maxSelected } = props;
  const multi = selectedIds !== undefined;
  const [query, setQuery] = useState('');
  /** 上一次点击因为到上限被拒了。任何一次有效的切换都会把它清掉 */
  const [capped, setCapped] = useState(false);

  const toggle = (id: ID) => {
    if (!onToggle || !selectedIds) return;
    if (!selectedIds.includes(id) && maxSelected !== undefined && selectedIds.length >= maxSelected) {
      setCapped(true);
      return;
    }
    setCapped(false);
    onToggle(id);
  };
  const exercises = useLiveQuery(async () => {
    const all = (await db.exercises.toArray()).filter((e) => !e.deletedAt && !e.isArchived);
    return all;
  }, []);
  const recentIds = useRecentExerciseIds();

  const { recent, groups } = useMemo(() => {
    const list = exercises ?? [];
    const q = query.trim().toLowerCase();
    const matched = q
      ? list.filter(
          (e) =>
            e.name.toLowerCase().includes(q) ||
            (e.nameEn ?? '').toLowerCase().includes(q) ||
            MUSCLE_GROUP_LABEL[e.muscleGroup].includes(q),
        )
      : list;

    const avail = matched.filter((e) => !excludeIds.includes(e.id));
    const recentList = q
      ? []
      : (recentIds
          .map((id) => avail.find((e) => e.id === id))
          .filter((e): e is Exercise => Boolean(e)));

    const byGroup = new Map<string, Exercise[]>();
    for (const e of avail) {
      const key = MUSCLE_GROUP_LABEL[e.muscleGroup];
      const arr = byGroup.get(key) ?? [];
      arr.push(e);
      byGroup.set(key, arr);
    }
    return { recent: recentList, groups: [...byGroup.entries()] };
  }, [exercises, query, excludeIds, recentIds]);

  const renderRow = (e: Exercise) => {
    const on = selectedIds?.includes(e.id) ?? false;
    return (
      <button
        key={e.id}
        className="row row--tap"
        style={{ width: '100%', textAlign: 'left' }}
        onClick={() => {
          // 多选模式下点行只切换选中，不关闭 —— 用户还要接着挑下一个
          if (multi) {
            toggle(e.id);
            return;
          }
          onPick?.(e.id);
          onClose();
        }}
      >
        <div className="row__main">
          <div className="row__title" style={on ? { color: 'var(--accent)' } : undefined}>
            {e.name}
          </div>
          <div className="row__sub">
            {EQUIPMENT_LABEL[e.equipment]}
            {e.secondaryMuscles && e.secondaryMuscles.length > 0
              ? ` · 兼练 ${e.secondaryMuscles.map((m) => MUSCLE_GROUP_LABEL[m]).join('、')}`
              : ''}
          </div>
        </div>
        <span className="row__chevron" style={on ? { color: 'var(--accent)' } : undefined}>
          {on ? '✓' : '＋'}
        </span>
      </button>
    );
  };

  return (
    <Sheet
      title={multi ? '选择动作' : '添加动作'}
      onClose={onClose}
      hideClose={multi}
      footer={
        multi ? (
          <button className="btn btn--primary btn--block" onClick={onClose}>
            完成（{selectedIds.length}）
          </button>
        ) : undefined
      }
    >
      <input
        className="input"
        placeholder="搜索动作名或肌群"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoComplete="off"
        style={{ marginBottom: 12 }}
      />

      {capped && (
        <div className="card__hint" style={{ color: 'var(--gold)', marginBottom: 10 }}>
          最多跟踪 {maxSelected} 个动作。先取消一个，再选新的。
        </div>
      )}

      {recent.length > 0 && (
        <>
          <div className="section-label" style={{ marginTop: 4 }}>
            最近用过
          </div>
          <div className="card card--flush">{recent.map(renderRow)}</div>
        </>
      )}

      {groups.map(([group, list]) => (
        <div key={group}>
          <div className="section-label">{group}</div>
          <div className="card card--flush">{list.map(renderRow)}</div>
        </div>
      ))}

      {groups.length === 0 && (
        <div className="empty">
          <div className="empty__title">没有匹配的动作</div>
          <div className="empty__body">换个关键词，或者到动作库里新建一个</div>
        </div>
      )}
    </Sheet>
  );
}
