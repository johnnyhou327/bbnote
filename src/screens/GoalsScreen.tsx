import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import {
  abandonGoal,
  archiveGoal,
  deleteGoal,
  extendGoal,
  snoozeGoalExpiry,
} from '../db/repo';
import type { Exercise, Goal, ID } from '../db/types';
import { GOAL_METRIC_LABEL, GOAL_METRIC_UNIT } from '../db/types';
import { ConfirmSheet, Empty, Header, Sheet } from '../components/ui';
import { Sparkline } from '../components/charts/Sparkline';
import { GoalEditor } from '../components/GoalEditor';
import { useGoals } from '../hooks/useData';
import { useMetricReadings } from '../hooks/useMetricReadings';
import { useNav } from '../nav';
import { addDays, daysBetween, fromDateStr, shortDay, todayStr, toDateStr } from '../lib/date';
import { roundTo } from '../lib/calc';
import {
  goalDisplayState,
  goalExpiryPrompt,
  goalProgressWithLatch,
  goalAchievedLatched,
  type GoalDisplayState,
} from '../lib/goalLifecycle';

interface GoalRow {
  goal: Goal;
  reading: ReturnType<ReturnType<typeof useMetricReadings>>;
  progress: ReturnType<typeof goalProgressWithLatch>;
  state: GoalDisplayState;
}

/**
 * 目标页。
 *
 * 三块，从「现在要做什么」到「做过什么」：
 * 1. 进行中（含数据已达标、等用户点一下收进成就的）—— 逐条展示进度
 * 2. 已结束（延期/结束/先放着三种选择只出现在到期未达标的卡下面）
 * 3. 成就档案 —— 只放最近几条，全量在「回顾」页
 *
 * 达成是锁存的（`goalLifecycle`），所以这里不会出现「昨天达标今天涨回去、
 * 卡片自己变回进行中」。
 */
export function GoalsScreen() {
  const nav = useNav();
  const goals = useGoals();
  const readMetric = useMetricReadings();
  const exercises = useLiveQuery(async () => {
    const all = (await db.exercises.toArray()).filter((e) => !e.deletedAt);
    return new Map<string, Exercise>(all.map((e) => [e.id, e]));
  }, []);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Goal | null>(null);
  const [deleting, setDeleting] = useState<Goal | null>(null);
  const [extending, setExtending] = useState<Goal | null>(null);
  const [archiving, setArchiving] = useState<Goal | null>(null);
  const [closing, setClosing] = useState<Goal | null>(null);

  const exerciseMap = exercises ?? new Map<ID, Exercise>();

  // 进度只算一次：卡片、顶栏计数、达标判定共用同一份结果
  const rows = useMemo((): GoalRow[] => {
    return (goals ?? []).map((g) => {
      const reading = readMetric(g);
      return {
        goal: g,
        reading,
        progress: goalProgressWithLatch(g, reading.current, reading.history),
        state: goalDisplayState(g, reading.current, reading.history),
      };
    });
  }, [goals, readMetric]);

  const ongoing = rows.filter((r) => r.state === 'active' || r.state === 'pending-archive');
  const pending = rows.filter((r) => r.state === 'pending-archive');
  const archived = rows
    .filter((r) => r.state === 'achieved' || r.state === 'abandoned')
    .sort((a, b) => (b.goal.closedAt ?? 0) - (a.goal.closedAt ?? 0));
  const achievedCount = archived.filter((r) => r.state === 'achieved').length;

  const today = todayStr();

  return (
    <>
      <Header
        title="目标"
        sub={
          rows.length > 0
            ? [
                ongoing.length > 0 ? `${ongoing.length} 个进行中` : null,
                pending.length > 0 ? `${pending.length} 个待收进成就` : null,
              ]
                .filter(Boolean)
                .join(' · ')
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
        {rows.length === 0 && (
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

        {ongoing.map((row) => {
          const { goal, progress, reading } = row;
          const exercise = goal.exerciseId ? exerciseMap.get(goal.exerciseId) : undefined;
          const daysLeft = daysBetween(today, goal.targetDate);
          // 只有「到期且没达标」才问「延期/结束/先放着」。已达标的不问 ——
          // 目标已经做到了，日期过了不影响这个事实
          const needsDecision = row.state === 'active' && goalExpiryPrompt(goal, today);
          const pendingArchive = row.state === 'pending-archive';

          return (
            <div key={goal.id} style={{ marginBottom: 12 }}>
              <button
                className="card"
                style={{
                  display: 'block',
                  width: '100%',
                  textAlign: 'left',
                  marginBottom: 0,
                  borderColor: pendingArchive ? 'var(--green)' : undefined,
                }}
                onClick={() => setEditing(goal)}
              >
                <div className="card__head" style={{ marginBottom: 6 }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="card__title">{goal.title}</div>
                    <div className="card__hint">
                      {GOAL_METRIC_LABEL[goal.metric]}
                      {exercise ? ` · ${exercise.name}` : ''}
                      {' · '}
                      {pendingArchive
                        ? `${goal.achievedAt ?? ''} 达标`
                        : daysLeft > 0
                          ? `还剩 ${daysLeft} 天`
                          : daysLeft === 0
                            ? '今天到期'
                            : `已超期 ${-daysLeft} 天`}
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
                        {pendingArchive
                          ? roundTo(goal.achievedValue ?? progress?.current ?? 0, 1)
                          : progress
                            ? roundTo(progress.current, 1)
                            : '—'}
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

              {pendingArchive && (
                <div className="btn-row" style={{ marginTop: 8 }}>
                  <button
                    className="btn btn--primary btn--block"
                    onClick={() => setArchiving(goal)}
                  >
                    ✓ 收进成就
                  </button>
                </div>
              )}

              {needsDecision && (
                <div className="btn-row" style={{ marginTop: 8 }}>
                  <button className="btn" onClick={() => setExtending(goal)}>
                    延期
                  </button>
                  <button className="btn" onClick={() => setClosing(goal)}>
                    结束
                  </button>
                  <button className="btn" onClick={() => void snoozeGoalExpiry(goal.id)}>
                    先放着
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {archived.length > 0 && (
          <>
            <div className="section-label">成就档案 · {archived.length}</div>
            <div className="card card--flush">
              {archived.slice(0, 3).map((row) => (
                <button
                  key={row.goal.id}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => nav.push({ name: 'goal-detail', goalId: row.goal.id })}
                >
                  <div className="row__main">
                    <div className="row__title">{row.goal.title}</div>
                    <div className="row__sub">
                      {shortDay(row.goal.closedAt ?? row.goal.targetDate)}
                      {row.goal.achievedAt ? ` · ${shortDay(row.goal.achievedAt)} 达标` : ''}
                    </div>
                  </div>
                  <span
                    className={`badge ${row.state === 'achieved' ? 'badge--green' : ''}`}
                  >
                    {row.state === 'achieved' ? '已达成' : '已放弃'}
                  </span>
                </button>
              ))}
              <button
                className="row row--tap"
                style={{ width: '100%', textAlign: 'left' }}
                onClick={() => nav.push({ name: 'achievements' })}
              >
                <div className="row__main">
                  <div className="row__title" style={{ color: 'var(--accent)' }}>
                    全部回顾
                  </div>
                  <div className="row__sub">
                    设过 {rows.length} 个 · 达成 {achievedCount} 个
                  </div>
                </div>
                <span style={{ color: 'var(--text-faint)' }}>›</span>
              </button>
            </div>
          </>
        )}
      </div>

      {(creating || editing) && (
        <GoalEditor
          initial={editing}
          achieved={editing ? goalAchievedLatched(editing, readMetric(editing).current, readMetric(editing).history) : false}
          exerciseMap={exerciseMap}
          readMetric={readMetric}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onDelete={editing ? () => setDeleting(editing) : undefined}
        />
      )}

      {archiving && (
        <ConfirmSheet
          title="收进成就"
          message={`把「${archiving.title}」收进成就档案？${
            archiving.achievedAt ? `达成于 ${archiving.achievedAt}，` : ''
          }之后它不会再出现在进行中列表，随时可以在成就档案里回顾。`}
          confirmLabel="收进成就"
          onConfirm={() => {
            void archiveGoal(archiving.id);
            setArchiving(null);
          }}
          onClose={() => setArchiving(null)}
        />
      )}

      {closing && (
        <ConfirmSheet
          title="结束这个目标"
          message={`把「${closing.title}」标记为已放弃？它会进成就档案的「已放弃」一栏，回顾备注照旧可以写。${
            closing.achievedAt ? '它曾经达标过，这个日期会保留。' : ''
          }`}
          confirmLabel="结束"
          danger
          onConfirm={() => {
            void abandonGoal(closing.id);
            setClosing(null);
          }}
          onClose={() => setClosing(null)}
        />
      )}

      {extending && (
        <ExtendSheet
          goal={extending}
          onClose={() => setExtending(null)}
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

/** 延期：只让用户选一个新的截止日，默认往后推 30 天 */
function ExtendSheet({ goal, onClose }: { goal: Goal; onClose: () => void }) {
  const [date, setDate] = useState(() => {
    const base = goal.targetDate > todayStr() ? fromDateStr(goal.targetDate) : new Date();
    return toDateStr(addDays(base, 30));
  });
  return (
    <Sheet
      title="延期"
      onClose={onClose}
      footer={
        <div className="btn-row">
          <button
            className="btn btn--primary btn--block"
            disabled={date <= todayStr()}
            onClick={() => {
              void extendGoal(goal.id, date);
              onClose();
            }}
          >
            确定
          </button>
        </div>
      }
    >
      <div style={{ fontSize: 14, color: 'var(--text-dim)', lineHeight: 1.7, marginBottom: 12 }}>
        把「{goal.title}」的截止日往后挪。起点和进度都不变，已经走过的路不会重来。
      </div>
      <input
        className="input"
        aria-label="新的截止日期"
        type="date"
        value={date}
        min={toDateStr(addDays(new Date(), 1))}
        onChange={(e) => setDate(e.target.value)}
      />
    </Sheet>
  );
}
