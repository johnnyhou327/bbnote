import { useMemo, useState } from 'react';
import {
  archiveGoal,
  abandonGoal,
  createGoal,
  updateGoal,
} from '../db/repo';
import type { Exercise, Goal, GoalMetric, ID } from '../db/types';
import { GOAL_METRIC_LABEL, GOAL_METRIC_UNIT, METRIC_TYPE_LABEL, MUSCLE_GROUP_LABEL } from '../db/types';
import { daysBetween, fromDateStr, todayStr } from '../lib/date';
import { roundTo } from '../lib/calc';
import { Sheet } from './ui';
import type { MetricReading } from '../hooks/useMetricReadings';

/** 新建时的默认窗口：三个月。再来一次时沿用上一次目标期的长度 */
function defaultTargetDate(prefill: Partial<Goal> | null | undefined): string {
  if (prefill?.startDate && prefill.targetDate) {
    const span = daysBetween(prefill.startDate, prefill.targetDate);
    if (span > 0) {
      const d = fromDateStr(todayStr());
      d.setDate(d.getDate() + span);
      return d.toISOString().slice(0, 10);
    }
  }
  const d = new Date();
  d.setMonth(d.getMonth() + 3);
  return d.toISOString().slice(0, 10);
}

/**
 * 新建 / 编辑目标的弹层。
 *
 * 从 GoalsScreen 里提出来，是因为回顾页的「再来一次」也要用它 ——
 * 两处各写一份表单，迟早会出现「新建时起点自动取当前值、再来一次时不会」。
 *
 * `achieved` 是调用方算好的**锁存**状态：数据达标、但用户还没收进成就。
 * 编辑页不自己算 —— 那需要全部历史，手里只有一条目标。
 */
export function GoalEditor({
  initial,
  prefill,
  achieved = false,
  exerciseMap,
  readMetric,
  onClose,
  onDelete,
}: {
  initial: Goal | null;
  /** 「再来一次」：用旧目标的指标/动作/目标值预填，起点重新取当前值 */
  prefill?: Partial<Goal> | null;
  /** 锁存过的达成（只对已存在的目标有意义） */
  achieved?: boolean;
  exerciseMap: Map<ID, Exercise>;
  readMetric: (g: Goal) => MetricReading;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const exerciseList = useMemo(
    () => [...exerciseMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh')),
    [exerciseMap],
  );

  const src = initial ?? prefill ?? null;
  const [title, setTitle] = useState(src?.title ?? '');
  const [metric, setMetric] = useState<GoalMetric>(src?.metric ?? 'weight');
  const [exerciseId, setExerciseId] = useState<ID | ''>(src?.exerciseId ?? '');
  const [targetValue, setTargetValue] = useState(
    src?.targetValue !== undefined && src.targetValue > 0 ? String(src.targetValue) : '',
  );
  const [startDate, setStartDate] = useState(initial?.startDate ?? todayStr());
  const [targetDate, setTargetDate] = useState(
    initial?.targetDate ?? defaultTargetDate(prefill),
  );
  const [direction, setDirection] = useState<'increase' | 'decrease'>(
    src?.direction ?? 'increase',
  );

  const needsExercise = metric === 'exercise_1rm' || metric === 'exercise_max_weight';

  // 起点取创建时的实际值。让用户手填一个「起点」，等于邀请他填错，
  // 之后所有进度百分比都是错的
  const snapshot = useMemo(() => {
    if (initial) return initial.startValue;
    const probe: Goal = {
      id: 'probe',
      title: '',
      metric,
      exerciseId: needsExercise && exerciseId ? exerciseId : null,
      startValue: 0,
      targetValue: 0,
      startDate,
      targetDate,
      direction,
      status: 'active',
      createdAt: 0,
      updatedAt: 0,
      deletedAt: null,
    };
    return readMetric(probe).current;
  }, [initial, metric, exerciseId, needsExercise, readMetric, startDate, targetDate, direction]);

  /**
   * 目标值输入框里的灰字建议：比当前值再往前一步的量级。
   *
   * 不能对所有指标一律 +3。周训练容量的当前值是五位数（比如 12,500kg），
   * +3 读起来是「比这周多练 3 公斤」。按量级给百分比才说得通。
   * 方向也要跟着走 —— 选了「减少」还建议一个更高的值，等于给了个反方向的目标
   */
  const suggestedTarget = useMemo(() => {
    if (snapshot === null) return null;
    const bump =
      metric === 'weekly_volume' ? Math.max(100, Math.round((snapshot * 0.1) / 100) * 100) : 3;
    const raw = direction === 'increase' ? snapshot + bump : snapshot - bump;
    // 往下的建议值可能落到 0 以下（体脂 1.5% 减 3），那不是个能填的目标
    return raw > 0 ? roundTo(raw, 1) : null;
  }, [snapshot, metric, direction]);

  const valid =
    title.trim() !== '' &&
    Number(targetValue) > 0 &&
    (!needsExercise || exerciseId !== '') &&
    snapshot !== null;

  const unit = GOAL_METRIC_UNIT[metric];

  return (
    <Sheet
      title={initial ? '编辑目标' : prefill ? '再来一次' : '新建目标'}
      onClose={onClose}
      footer={
        <div className="btn-row">
          {onDelete && (
            <button
              className="btn"
              style={{ color: 'var(--red)', borderColor: 'var(--border)' }}
              onClick={onDelete}
            >
              删除
            </button>
          )}
          <button
            className="btn btn--primary btn--block"
            disabled={!valid}
            onClick={() => {
              const payload = {
                title: title.trim(),
                metric,
                exerciseId: needsExercise ? exerciseId : null,
                startValue: initial ? initial.startValue : (snapshot as number),
                targetValue: Number(targetValue),
                startDate,
                targetDate,
                direction,
                // 编辑时保留原状态。以前这里写死 'active'，编辑一个已归档目标的
                // 名字会把它悄悄从成就里拽回进行中
                status: initial ? initial.status : ('active' as const),
              };
              if (initial) void updateGoal(initial.id, payload);
              else void createGoal(payload);
              onClose();
            }}
          >
            {prefill && !initial ? '开始' : '保存'}
          </button>
        </div>
      }
    >
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>目标名称</div>
        <input
          className="input"
          aria-label="目标名称"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="例如：3 个月增重 3kg"
          autoFocus={!initial && !prefill}
        />
      </div>

      {!initial && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 8 }}>
            衡量指标
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {(Object.keys(GOAL_METRIC_LABEL) as GoalMetric[]).map((m) => (
              <button
                key={m}
                className="btn"
                onClick={() => setMetric(m)}
                style={{
                  minHeight: 40,
                  fontSize: 14.5,
                  padding: '0 12px',
                  background: metric === m ? 'var(--accent)' : 'var(--surface-2)',
                  borderColor: metric === m ? 'var(--accent)' : 'var(--border)',
                }}
              >
                {GOAL_METRIC_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
      )}

      {needsExercise && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>选择动作</div>
          <select
            className="input"
            value={exerciseId}
            onChange={(e) => setExerciseId(e.target.value)}
            disabled={Boolean(initial)}
          >
            <option value="">请选择…</option>
            {exerciseList.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}（{MUSCLE_GROUP_LABEL[e.muscleGroup]}·{METRIC_TYPE_LABEL[e.metricType]}）
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="field" style={{ padding: '0 0 12px' }}>
        <div className="field__label">目标值</div>
        <input
          className="input input--num"
          aria-label="目标值"
          inputMode="decimal"
          value={targetValue}
          onChange={(e) => setTargetValue(e.target.value)}
          placeholder={suggestedTarget !== null ? String(suggestedTarget) : '0'}
        />
        <span className="field__suffix">{unit}</span>
      </div>

      <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>开始</div>
          <input
            className="input"
            aria-label="开始日期"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            disabled={Boolean(initial)}
          />
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>截止</div>
          <input
            className="input"
            aria-label="截止日期"
            type="date"
            value={targetDate}
            min={startDate}
            onChange={(e) => setTargetDate(e.target.value)}
          />
        </div>
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 8 }}>方向</div>
        <div style={{ display: 'flex', gap: 6 }}>
          {(['increase', 'decrease'] as const).map((d) => (
            <button
              key={d}
              className="btn"
              onClick={() => setDirection(d)}
              style={{
                flex: 1,
                minHeight: 44,
                background: direction === d ? 'var(--accent)' : 'var(--surface-2)',
                borderColor: direction === d ? 'var(--accent)' : 'var(--border)',
              }}
            >
              {d === 'increase' ? '增加' : '减少'}
            </button>
          ))}
        </div>
      </div>

      <div
        style={{
          padding: 12,
          background: 'var(--surface-2)',
          borderRadius: 'var(--radius-sm)',
          fontSize: 13.5,
          lineHeight: 1.6,
          color: 'var(--text-dim)',
        }}
      >
        {snapshot !== null ? (
          // 编辑时 snapshot 是**创建那一刻**的值，不是当前值。照抄新建时那句
          // 「起点自动取当前值」，会和它自己显示的数字打架 —— 比如这里写着 100kg、
          // 而现在的历史最佳已经是 120kg
          initial ? (
            <>
              起点固定为创建时的{' '}
              <strong style={{ color: 'var(--text)' }}>{roundTo(snapshot, 1)}{unit}</strong>
              {needsExercise ? '（该动作当时的历史最佳）' : ''}，之后不再变，进度百分比才有参照。
            </>
          ) : (
            <>
              起点自动取当前值 <strong style={{ color: 'var(--text)' }}>{roundTo(snapshot, 1)}{unit}</strong>
              {needsExercise ? '（该动作的历史最佳）' : ''}，这样进度百分比才有意义。
            </>
          )
        ) : (
          <>还没有可用于这个指标的数据，先记录几次再来设目标。</>
        )}
      </div>

      {initial && (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 8 }}>状态</div>
          {initial.status === 'achieved' ? (
            <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.6 }}>
              已达成并收进成就档案，可以在那里回顾这次目标。
            </div>
          ) : initial.status === 'abandoned' ? (
            <button
              className="btn"
              style={{ minHeight: 44 }}
              onClick={() => {
                // 重新打开：清掉「离开进行中」的时间，但保留达成日（如果确实达成过）
                void updateGoal(initial.id, { status: 'active', closedAt: null });
                onClose();
              }}
            >
              重新打开
            </button>
          ) : (
            <div className="btn-row">
              {achieved ? (
                <button
                  className="btn btn--primary btn--block"
                  onClick={() => {
                    void archiveGoal(initial.id);
                    onClose();
                  }}
                >
                  ✓ 收进成就
                </button>
              ) : null}
              <button
                className="btn"
                style={{ minHeight: 44 }}
                onClick={() => {
                  void abandonGoal(initial.id);
                  onClose();
                }}
              >
                结束（放弃）
              </button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
