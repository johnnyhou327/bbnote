import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { createGoal, deleteGoal, updateGoal } from '../db/repo';
import type { Exercise, Goal, GoalMetric, ID, SetEntry } from '../db/types';
import { GOAL_METRIC_LABEL, GOAL_METRIC_UNIT, METRIC_TYPE_LABEL, MUSCLE_GROUP_LABEL } from '../db/types';
import { ConfirmSheet, Empty, Header, Sheet } from '../components/ui';
import { Sparkline } from '../components/charts/Sparkline';
import { useAllSets, useBodyMetrics, useGoals } from '../hooks/useData';
import { daysBetween, fromDateStr, todayStr } from '../lib/date';
import { estimate1RM, goalProgress, roundTo, weeklyBuckets, type GoalProgress } from '../lib/calc';
import { recentWeekStarts } from '../lib/date';

interface MetricReading {
  current: number | null;
  history: { date: string; value: number }[];
}

/**
 * 把目标换算成「当前值 + 历史序列」。
 * 所有指标都收敛到这一个函数，目标卡片和进度计算就不会各算各的。
 */
function useMetricReadings(): (goal: Goal) => MetricReading {
  const metrics = useBodyMetrics();
  const allSets = useAllSets();

  return useMemo(() => {
    const weightHistory = (metrics ?? [])
      .filter((m) => typeof m.weightKg === 'number' && (m.weightKg ?? 0) > 0)
      .map((m) => ({ date: m.date, value: m.weightKg as number }));

    const fatHistory = (metrics ?? [])
      .filter((m) => typeof m.bodyFatPct === 'number' && (m.bodyFatPct ?? 0) > 0)
      .map((m) => ({ date: m.date, value: m.bodyFatPct as number }));

    const setsByExercise = new Map<string, SetEntry[]>();
    for (const s of allSets ?? []) {
      const arr = setsByExercise.get(s.exerciseId) ?? [];
      arr.push(s);
      setsByExercise.set(s.exerciseId, arr);
    }

    return (goal: Goal): MetricReading => {
      switch (goal.metric) {
        case 'weight':
          return { current: weightHistory.at(-1)?.value ?? null, history: weightHistory };
        case 'body_fat':
          return { current: fatHistory.at(-1)?.value ?? null, history: fatHistory };
        case 'exercise_max_weight':
        case 'exercise_1rm': {
          const sets = goal.exerciseId ? (setsByExercise.get(goal.exerciseId) ?? []) : [];
          const sorted = [...sets].sort((a, b) => a.completedAt - b.completedAt);
          const history: { date: string; value: number }[] = [];
          let best = 0;
          for (const s of sorted) {
            if (s.isWarmup || s.weightKg <= 0) continue;
            const v =
              goal.metric === 'exercise_max_weight'
                ? s.weightKg
                : (estimate1RM(s.weightKg, s.reps) ?? 0);
            if (v > best) {
              best = v;
              // 只记录刷新的点，序列天然单调，一眼能看出进步节奏
              history.push({ date: new Date(s.completedAt).toISOString().slice(0, 10), value: v });
            }
          }
          return { current: best > 0 ? best : null, history };
        }
        case 'weekly_volume': {
          const weeks = recentWeekStarts(12);
          const buckets = weeklyBuckets(allSets ?? [], weeks);
          const history = buckets.map((b) => ({
            date: new Date(b.weekStart).toISOString().slice(0, 10),
            value: Math.round(b.volume),
          }));
          return { current: history.at(-1)?.value ?? null, history };
        }
      }
    };
  }, [metrics, allSets]);
}

export function GoalsScreen() {
  const goals = useGoals();
  const readMetric = useMetricReadings();
  const exercises = useLiveQuery(async () => {
    const all = (await db.exercises.toArray()).filter((e) => !e.deletedAt);
    return new Map<string, Exercise>(all.map((e) => [e.id, e]));
  }, []);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Goal | null>(null);
  const [deleting, setDeleting] = useState<Goal | null>(null);

  const exerciseMap = exercises ?? new Map<ID, Exercise>();
  const active = (goals ?? []).filter((g) => g.status === 'active');
  const finished = (goals ?? []).filter((g) => g.status !== 'active');

  /**
   * 每个进行中目标的进度，只算一次。
   *
   * 卡片上的「✓ 已达成」是**按数据实时算的**，而 goal.status 要用户手动改。所以
   * 一个目标的数据早就到了、用户还没手动标，它照样留在「进行中」这张列表里。
   * 顶栏要是只数列表长度，就会出现「4 个进行中」下面挂着一张写着「已达成」的卡片。
   * 两处用同一份结果，就不会各说各的
   */
  const progressById = useMemo(() => {
    const m = new Map<ID, GoalProgress | null>();
    for (const g of active) {
      const r = readMetric(g);
      m.set(g.id, goalProgress(g, r.current, r.history));
    }
    return m;
  }, [active, readMetric]);
  const reached = [...progressById.values()].filter((p) => p?.achieved).length;

  return (
    <>
      <Header
        title="目标"
        sub={
          active.length > 0
            ? `${active.length} 个进行中${reached > 0 ? ` · ${reached} 个已达标` : ''}`
            : undefined
        }
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            onClick={() => setCreating(true)}
          >
            新建
          </button>
        }
      />
      <div className="screen">
        {active.length === 0 && (
          <Empty
            icon="target"
            title="还没有目标"
            body="设一个具体、可衡量的目标，比如「3 个月内深蹲最大重量到 140kg」。目标越具体，越容易判断现在的做法对不对。"
            action={
              <button className="btn btn--primary" onClick={() => setCreating(true)}>
                设一个目标
              </button>
            }
          />
        )}

        {active.map((goal) => {
          const reading = readMetric(goal);
          const progress = progressById.get(goal.id) ?? null;
          const exercise = goal.exerciseId ? exerciseMap.get(goal.exerciseId) : undefined;
          const daysLeft = daysBetween(todayStr(), goal.targetDate);

          return (
            <button
              key={goal.id}
              className="card"
              style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 12 }}
              onClick={() => setEditing(goal)}
            >
              <div className="card__head" style={{ marginBottom: 6 }}>
                <div style={{ minWidth: 0 }}>
                  <div className="card__title">{goal.title}</div>
                  <div className="card__hint">
                    {GOAL_METRIC_LABEL[goal.metric]}
                    {exercise ? ` · ${exercise.name}` : ''}
                    {' · '}
                    {daysLeft > 0 ? `还剩 ${daysLeft} 天` : daysLeft === 0 ? '今天到期' : `已超期 ${-daysLeft} 天`}
                  </div>
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--text-faint)', whiteSpace: 'nowrap' }}>
                  {fromDateStr(goal.targetDate).getMonth() + 1}/
                  {fromDateStr(goal.targetDate).getDate()}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, marginTop: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span
                      className="num"
                      style={{ fontSize: 26, fontWeight: 700, letterSpacing: '-0.02em' }}
                    >
                      {progress ? roundTo(progress.current, 1) : '—'}
                    </span>
                    <span style={{ fontSize: 13.5, color: 'var(--text-faint)' }}>
                      {GOAL_METRIC_UNIT[goal.metric]}
                    </span>
                    <span style={{ fontSize: 13.5, color: 'var(--text-dim)', marginLeft: 4 }}>
                      → {goal.targetValue}
                      {GOAL_METRIC_UNIT[goal.metric]}
                    </span>
                  </div>
                  {reading.history.length >= 2 && (
                    <div style={{ marginTop: 6, width: 110 }}>
                      <Sparkline
                        values={reading.history.map((h) => h.value)}
                        width={110}
                        height={26}
                        downIsGood={goal.direction === 'decrease'}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div style={{ marginTop: 12 }}>
                <div
                  style={{
                    height: 7,
                    background: 'var(--surface-3)',
                    borderRadius: 4,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${Math.max(0, Math.min(1, progress?.ratio ?? 0)) * 100}%`,
                      background: progress?.achieved ? 'var(--green)' : 'var(--accent)',
                      borderRadius: 4,
                      transition: 'width 0.3s ease',
                    }}
                  />
                </div>
                <div
                  style={{
                    marginTop: 8,
                    fontSize: 13.5,
                    color: progress?.achieved ? 'var(--green)' : 'var(--text-dim)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <span>
                    {!progress
                      ? '还没有可用数据'
                      : progress.achieved
                        ? '✓ 已达成'
                        : `还差 ${roundTo(progress.remaining, 1)}${GOAL_METRIC_UNIT[goal.metric]}`}
                  </span>
                  {progress?.projectedDate && !progress.achieved && (
                    <span style={{ color: 'var(--text-faint)' }}>
                      按当前速度约 {progress.projectedDate.getMonth() + 1}月
                      {progress.projectedDate.getDate()}日
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}

        {finished.length > 0 && (
          <>
            <div className="section-label">已结束</div>
            <div className="card card--flush">
              {finished.map((g) => (
                <button
                  key={g.id}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => setEditing(g)}
                >
                  <div className="row__main">
                    <div className="row__title">{g.title}</div>
                    <div className="row__sub">
                      目标 {g.targetValue}
                      {GOAL_METRIC_UNIT[g.metric]}
                    </div>
                  </div>
                  <span className={`badge ${g.status === 'achieved' ? 'badge--green' : ''}`}>
                    {g.status === 'achieved' ? '已达成' : '已放弃'}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {(creating || editing) && (
        <GoalEditor
          initial={editing}
          exerciseMap={exerciseMap}
          readMetric={readMetric}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onDelete={editing ? () => setDeleting(editing) : undefined}
        />
      )}

      {deleting && (
        <ConfirmSheet
          title="删除目标"
          message={`将删除目标「${deleting.title}」。已记录的训练和身体数据不受影响。`}
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteGoal(deleting.id);
            setCreating(false);
            setEditing(null);
          }}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

function GoalEditor({
  initial,
  exerciseMap,
  readMetric,
  onClose,
  onDelete,
}: {
  initial: Goal | null;
  exerciseMap: Map<ID, Exercise>;
  readMetric: (g: Goal) => MetricReading;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const exerciseList = useMemo(
    () => [...exerciseMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh')),
    [exerciseMap],
  );

  const [title, setTitle] = useState(initial?.title ?? '');
  const [metric, setMetric] = useState<GoalMetric>(initial?.metric ?? 'weight');
  const [exerciseId, setExerciseId] = useState<ID | ''>(initial?.exerciseId ?? '');
  const [targetValue, setTargetValue] = useState(initial ? String(initial.targetValue) : '');
  const [startDate, setStartDate] = useState(initial?.startDate ?? todayStr());
  const [targetDate, setTargetDate] = useState(
    initial?.targetDate ?? (() => {
      const d = new Date();
      d.setMonth(d.getMonth() + 3);
      return d.toISOString().slice(0, 10);
    })(),
  );
  const [direction, setDirection] = useState<'increase' | 'decrease'>(
    initial?.direction ?? 'increase',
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
      title={initial ? '编辑目标' : '新建目标'}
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
                status: 'active' as const,
              };
              if (initial) void updateGoal(initial.id, payload);
              else void createGoal(payload);
              onClose();
            }}
          >
            保存
          </button>
        </div>
      }
    >
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>目标名称</div>
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="例如：3 个月增重 3kg"
          autoFocus={!initial}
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
          <div style={{ display: 'flex', gap: 6 }}>
            {(
              [
                ['active', '进行中'],
                ['achieved', '已达成'],
                ['abandoned', '已放弃'],
              ] as const
            ).map(([s, label]) => (
              <button
                key={s}
                className="btn"
                onClick={() => void updateGoal(initial.id, { status: s })}
                style={{
                  flex: 1,
                  minHeight: 44,
                  fontSize: 14.5,
                  background: initial.status === s ? 'var(--accent)' : 'var(--surface-2)',
                  borderColor: initial.status === s ? 'var(--accent)' : 'var(--border)',
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </Sheet>
  );
}
