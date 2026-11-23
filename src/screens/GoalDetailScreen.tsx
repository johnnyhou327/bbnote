import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import {
  archiveGoal,
  getGoalPeriodStats,
  setGoalReview,
  type GoalPeriodStats,
} from '../db/repo';
import type { Exercise, Goal, ID } from '../db/types';
import { GOAL_METRIC_LABEL, GOAL_METRIC_UNIT } from '../db/types';
import { Empty, Header, Sheet } from '../components/ui';
import { GoalEditor } from '../components/GoalEditor';
import { Legend, LineChart, type LineSeries } from '../components/charts/LineChart';
import { CHART } from '../components/charts/chartUtils';
import { useGoals } from '../hooks/useData';
import { useMetricReadings } from '../hooks/useMetricReadings';
import { useNav } from '../nav';
import {
  daysBetween,
  formatTime,
  fromDateStr,
  shortDay,
  todayStr,
} from '../lib/date';
import { roundTo } from '../lib/calc';
import { goalPointX, goalTrendPoints, goalWindow } from '../lib/goalTrend';
import {
  daysEarly,
  goalAchievedDate,
  goalDisplayState,
  goalEndDate,
  goalProgressWithLatch,
  toDateStrOfMillis,
} from '../lib/goalLifecycle';

/** 图上用的短日期：M/D。窗口跨一年以上时补上年份，否则两个端点会读成同一年 */
function axisDate(ms: number, withYear: boolean): string {
  const d = new Date(ms);
  return withYear
    ? `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
    : `${d.getMonth() + 1}/${d.getDate()}`;
}

function fullDate(dateStr: string): string {
  const d = fromDateStr(dateStr);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 目标详情。两种形态，靠目标自己的状态分：
 *
 * - 进行中：当前进度 + 目标期内趋势（从「进步 › 目标完成情况」点进来时看的）
 * - 已结束：**回顾**。结果数字、这段时期的训练与记录、回顾备注（可改、留痕）、
 *   以及「再来一次」—— 后者用旧目标预填，但起点重新取当前值
 */
export function GoalDetailScreen({ goalId }: { goalId: ID }) {
  const nav = useNav();
  const goals = useGoals();
  const readMetric = useMetricReadings();
  const exercises = useLiveQuery(async () => {
    const all = (await db.exercises.toArray()).filter((e) => !e.deletedAt);
    return new Map<string, Exercise>(all.map((e) => [e.id, e]));
  }, []);

  const goal = goals?.find((g) => g.id === goalId);
  const reading = goal ? readMetric(goal) : null;
  const state = goal && reading ? goalDisplayState(goal, reading.current, reading.history) : 'active';
  const reviewMode = state === 'achieved' || state === 'abandoned';
  const progress =
    goal && reading ? goalProgressWithLatch(goal, reading.current, reading.history) : null;

  const today = todayStr();
  const endDate =
    goal && reviewMode
      ? state === 'abandoned' && goal.closedAt
        ? toDateStrOfMillis(goal.closedAt)
        : goalEndDate(goal, today)
      : null;

  const window = useMemo(() => {
    if (!goal) return null;
    if (reviewMode && endDate) {
      return {
        start: goal.startDate,
        end: endDate < goal.startDate ? goal.startDate : endDate,
        ended: true,
      };
    }
    return goalWindow(goal, today);
  }, [goal, reviewMode, endDate, today]);

  const points = useMemo(
    () => (goal && window ? goalTrendPoints(goal, reading?.history ?? [], window) : []),
    [goal, window, reading],
  );

  // 回顾期的训练摘要。只在回顾模式取 —— 进行中的目标没有「这段时间」可总结
  const [stats, setStats] = useState<GoalPeriodStats | null>(null);
  useEffect(() => {
    if (!goal || !reviewMode || !endDate) {
      setStats(null);
      return;
    }
    let cancelled = false;
    void getGoalPeriodStats(goal, endDate).then((s) => {
      if (!cancelled) setStats(s);
    });
    return () => {
      cancelled = true;
    };
  }, [goal, reviewMode, endDate]);

  const achievedDate = goal && reading
    ? goalAchievedDate(goal, reading.current, reading.history)
    : null;

  const series = useMemo((): LineSeries[] => {
    if (!goal || !window || points.length === 0) return [];
    const startMs = fromDateStr(window.start).getTime();
    const endMs = fromDateStr(window.end).getTime();
    const built: LineSeries[] = [
      {
        key: 'actual',
        label: '实际',
        color: CHART.series1,
        points: points.map((p) => ({ x: goalPointX(p), y: p.value })),
        area: true,
        endLabel: true,
      },
    ];
    // 目标值画成一条虚线。实线会被读成第二条实测序列；虚线一眼就是「标准在哪」
    if (endMs > startMs) {
      built.push({
        key: 'target',
        label: '目标',
        color: CHART.inkMuted,
        points: [
          { x: startMs, y: goal.targetValue },
          { x: endMs, y: goal.targetValue },
        ],
        width: 1.5,
        dash: true,
      });
    }
    return built;
  }, [goal, window, points]);

  const [retrying, setRetrying] = useState(false);
  const [editingReview, setEditingReview] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  if (goals !== undefined && !goal) {
    return (
      <>
        <Header title="目标" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="target" title="找不到这个目标" body="它可能已经被删除了" />
        </div>
      </>
    );
  }
  if (!goal || !window || !reading) return null;

  const unit = GOAL_METRIC_UNIT[goal.metric];
  const exercise = goal.exerciseId ? exercises?.get(goal.exerciseId) : undefined;
  const startMs = fromDateStr(window.start).getTime();
  const endMs = fromDateStr(window.end).getTime();
  const withYear = endMs - startMs > 365 * 86_400_000;
  const totalDays = Math.max(1, daysBetween(goal.startDate, window.end) + 1);
  const early = reviewMode && state === 'achieved' && endDate ? daysEarly(goal, endDate) : null;

  return (
    <>
      <Header
        title={goal.title}
        sub={[GOAL_METRIC_LABEL[goal.metric], exercise?.name].filter(Boolean).join(' · ')}
        onBack={() => nav.back()}
      />
      <div className="screen">
        {reviewMode ? (
          <>
            <div className="card card--plain">
              <div className="card__head">
                <div className="card__title">结果</div>
                <span className={`badge ${state === 'achieved' ? 'badge--green' : ''}`}>
                  {state === 'achieved' ? '已达成' : '已放弃'}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                <span
                  className="num"
                  style={{ fontSize: 30, fontWeight: 750, letterSpacing: '-0.02em' }}
                >
                  {roundTo(
                    state === 'achieved'
                      ? (goal.achievedValue ?? progress?.current ?? goal.targetValue)
                      : (progress?.current ?? goal.achievedValue ?? goal.startValue),
                  )}
                </span>
                <span style={{ fontSize: 14, color: 'var(--text-faint)' }}>{unit}</span>
                <span style={{ fontSize: 14, color: 'var(--text-dim)', marginLeft: 4 }}>
                  {state === 'achieved' ? '达标 · ' : '结束时 · '}
                  目标 {goal.targetValue}
                  {unit}
                </span>
              </div>
              <div
                style={{
                  marginTop: 14,
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '6px 20px',
                  fontSize: 13.5,
                  color: 'var(--text-dim)',
                }}
              >
                <span>
                  起点 {roundTo(goal.startValue)}
                  {unit}
                </span>
                <span>用时 {totalDays} 天</span>
                {early !== null && (
                  <span style={{ color: early >= 0 ? 'var(--green)' : 'var(--text-dim)' }}>
                    {early > 0
                      ? `比计划提前 ${early} 天`
                      : early === 0
                        ? '正好按期'
                        : `超期 ${-early} 天`}
                  </span>
                )}
                {state === 'achieved' && achievedDate && <span>{shortDay(achievedDate)} 达标</span>}
              </div>
            </div>

            <div className="section-label">这段时间你做了什么</div>
            <div className="card card--flush">
              {stats === null ? (
                <div className="row">
                  <div className="row__main">
                    <div className="row__sub">正在统计…</div>
                  </div>
                </div>
              ) : stats.sessionCount === 0 && (stats.recordedDays ?? 0) === 0 && !stats.exercise ? (
                <div className="row">
                  <div className="row__main">
                    <div className="row__sub">
                      这段时间没有记录到训练或体重数据 —— 回顾里空着，本身就是一条信息。
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  {stats.sessionCount > 0 && (
                    <StatRow
                      title="完成训练"
                      sub={`${Math.round(stats.totalVolumeKg).toLocaleString('zh-CN')}kg 容量`}
                      value={`${stats.sessionCount} 次`}
                    />
                  )}
                  {stats.exercise && (
                    <StatRow
                      title={stats.exercise.name}
                      sub={
                        stats.exercise.fromKg !== null && stats.exercise.toKg !== null
                          ? `${roundTo(stats.exercise.fromKg)}kg → ${roundTo(stats.exercise.toKg)}kg`
                          : '该动作最重一组'
                      }
                      value={`${stats.exercise.sessionCount} 次`}
                    />
                  )}
                  {stats.recordedDays !== null && stats.recordedDays > 0 && (
                    <StatRow
                      title={`记录了 ${stats.recordedDays} 天`}
                      sub={
                        stats.longestStreak
                          ? `最长连续 ${stats.longestStreak} 天`
                          : '有记录的日子'
                      }
                      value={`${goal.metric === 'weight' ? '体重' : '体脂'}`}
                    />
                  )}
                </>
              )}
            </div>

            <div className="section-label">回顾备注</div>
            <div className="card">
              <div
                style={{
                  whiteSpace: 'pre-wrap',
                  lineHeight: 1.7,
                  fontSize: 14.5,
                  color: goal.review ? 'var(--text)' : 'var(--text-faint)',
                }}
              >
                {goal.review ||
                  '还没写。写下这段时间你做了什么、哪件事起了作用 —— 半年后回看，这比数字有用。'}
              </div>
              <div className="btn-row" style={{ marginTop: 12 }}>
                <button
                  className="btn btn--block"
                  onClick={() => setEditingReview(true)}
                >
                  {goal.review ? '修改备注' : '写备注'}
                </button>
                {(goal.reviewHistory?.length ?? 0) > 0 && (
                  <button className="btn" onClick={() => setShowHistory(true)}>
                    修改记录 {goal.reviewHistory!.length}
                  </button>
                )}
              </div>
            </div>

            <button
              className="btn btn--primary btn--block"
              style={{ marginTop: 16 }}
              onClick={() => setRetrying(true)}
            >
              再来一次
            </button>
            <div
              style={{
                marginTop: 8,
                fontSize: 12.5,
                color: 'var(--text-faint)',
                textAlign: 'center',
                lineHeight: 1.6,
              }}
            >
              沿用这个目标和指标，起点重新取现在的值。
            </div>
          </>
        ) : (
          <ActiveProgressCard
            goal={goal}
            progress={progress}
            state={state}
            onArchive={() => void archiveGoal(goal.id)}
          />
        )}

        <div className="section-label">
          {reviewMode ? '目标期内走势' : '目标期内趋势'}
        </div>
        <div className="card">
          <div className="card__head">
            <div className="card__title">{GOAL_METRIC_LABEL[goal.metric]}</div>
            <div className="card__hint num">
              {axisDate(startMs, withYear)} – {axisDate(endMs, withYear)}
            </div>
          </div>

          {series.length > 0 ? (
            <>
              <Legend
                items={[
                  { color: CHART.series1, label: '实际' },
                  ...(series.length > 1 ? [{ color: CHART.inkMuted, label: '目标' }] : []),
                  ...(reviewMode && achievedDate
                    ? [{ color: 'var(--green)', label: '达标日' }]
                    : []),
                ]}
              />
              <div style={{ marginTop: 8 }}>
                <LineChart
                  series={series}
                  height={200}
                  yUnit={unit}
                  xDomain={[startMs, endMs]}
                  markers={
                    reviewMode && achievedDate
                      ? [
                          {
                            x: fromDateStr(achievedDate).getTime(),
                            label: '达标',
                            color: 'var(--green)',
                          },
                        ]
                      : undefined
                  }
                  formatX={(x) => axisDate(x, withYear)}
                  formatTooltip={(x) => {
                    const d = new Date(x);
                    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
                  }}
                  emptyHint="目标期开始后还没有记录"
                />
              </div>
              {points.length < 2 && (
                <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
                  图上的起点是创建目标时的 {roundTo(goal.startValue)}
                  {unit}；之后还没有新的记录。
                </div>
              )}
              {(goal.metric === 'exercise_max_weight' || goal.metric === 'exercise_1rm') && (
                <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
                  这两类指标只在刷新个人纪录的那天有点，平着的线段表示这段时间没有新的最好成绩。
                </div>
              )}
            </>
          ) : (
            <div style={{ fontSize: 14, color: 'var(--text-faint)', padding: '18px 0' }}>
              这个目标还没有可用的数据。
            </div>
          )}

          <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.7 }}>
            {reviewMode
              ? `图只画到目标结束那天（${shortDay(window.end)}），之后的记录不算这次目标的表现。`
              : window.ended
                ? `目标期已经在 ${fullDate(goal.targetDate)} 结束，图只画到截止日；之后记录的数据仍会计入上面的当前值。`
                : `图从目标开始那天画到今天 ${fullDate(todayStr())}，截止 ${fullDate(goal.targetDate)} 之前会继续更新。`}
          </div>
        </div>

        <div className="section-label">目标设定</div>
        <div className="card card--flush">
          <div className="row">
            <div className="row__main">
              <div className="row__title">起点</div>
              <div className="row__sub">开始日 {fullDate(goal.startDate)}</div>
            </div>
            <div className="row__value num">
              {roundTo(goal.startValue)}
              {unit}
            </div>
          </div>
          <div className="row">
            <div className="row__main">
              <div className="row__title">目标</div>
              <div className="row__sub">截止 {fullDate(goal.targetDate)}</div>
            </div>
            <div className="row__value num">
              {goal.targetValue}
              {unit}
            </div>
          </div>
          {reviewMode ? (
            <div className="row">
              <div className="row__main">
                <div className="row__title">目标期</div>
                <div className="row__sub">
                  {fullDate(window.start)} – {fullDate(window.end)}
                </div>
              </div>
              <div className="row__value num">{totalDays} 天</div>
            </div>
          ) : (
            <div className="row">
              <div className="row__main">
                <div className="row__title">趋势窗口</div>
                <div className="row__sub">
                  {fullDate(window.start)} – {fullDate(window.end)}
                  {window.ended ? ' · 已截止' : ''}
                </div>
              </div>
              <div className="row__value num">{totalDays} 天</div>
            </div>
          )}
        </div>
      </div>

      {retrying && (
        <GoalEditor
          initial={null}
          prefill={goal}
          exerciseMap={exercises ?? new Map<ID, Exercise>()}
          readMetric={readMetric}
          onClose={() => setRetrying(false)}
        />
      )}

      {editingReview && (
        <ReviewSheet
          initial={goal.review ?? ''}
          onClose={() => setEditingReview(false)}
          onSave={(text) => {
            void setGoalReview(goal.id, text, 'user');
            setEditingReview(false);
          }}
        />
      )}

      {showHistory && (
        <Sheet title="备注修改记录" onClose={() => setShowHistory(false)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {[...(goal.reviewHistory ?? [])].reverse().map((h, i) => (
              <div
                key={`${h.at}-${i}`}
                style={{
                  padding: 12,
                  background: 'var(--surface-2)',
                  borderRadius: 'var(--radius-sm)',
                }}
              >
                <div
                  style={{
                    fontSize: 12.5,
                    color: 'var(--text-faint)',
                    marginBottom: 6,
                    display: 'flex',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>
                    {shortDay(h.at)} {formatTime(h.at)}
                    {h.source === 'ai' ? ' · AI 修改' : ''}
                  </span>
                  {i === 0 && <span style={{ color: 'var(--accent)' }}>当前</span>}
                </div>
                <div style={{ fontSize: 14, lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>
                  {h.text || '（清空）'}
                </div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            每次保存都会留一条，旧的不会被覆盖。这里记录的是「当时写的是什么」，
            不是逐字对比 —— 文字的变化自己看两版就知道了。
          </div>
        </Sheet>
      )}
    </>
  );
}

/** 进行中 / 待归档的当前进度卡 */
function ActiveProgressCard({
  goal,
  progress,
  state,
  onArchive,
}: {
  goal: Goal;
  progress: ReturnType<typeof goalProgressWithLatch>;
  state: ReturnType<typeof goalDisplayState>;
  onArchive: () => void;
}) {
  const unit = GOAL_METRIC_UNIT[goal.metric];
  return (
    <div className="card card--plain">
      <div className="card__head">
        <div className="card__title">当前进度</div>
        {state === 'pending-archive' ? (
          <span className="badge badge--green">已达标</span>
        ) : null}
      </div>

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span className="num" style={{ fontSize: 30, fontWeight: 750, letterSpacing: '-0.02em' }}>
          {state === 'pending-archive'
            ? roundTo(goal.achievedValue ?? progress?.current ?? 0)
            : progress
              ? roundTo(progress.current)
              : '—'}
        </span>
        <span style={{ fontSize: 14, color: 'var(--text-faint)' }}>{unit}</span>
        <span style={{ fontSize: 14, color: 'var(--text-dim)', marginLeft: 4 }}>
          → {goal.targetValue}
          {unit}
        </span>
      </div>

      <div
        style={{
          height: 7,
          background: 'var(--surface-3)',
          borderRadius: 4,
          overflow: 'hidden',
          marginTop: 12,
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
              ? `✓ 已达成${goal.achievedAt ? ` · ${shortDay(goal.achievedAt)} 达标` : ''}`
              : `还差 ${roundTo(progress.remaining)}${unit}`}
        </span>
        {progress?.projectedDate && !progress.achieved && (
          <span style={{ color: 'var(--text-faint)' }}>
            按当前速度约 {progress.projectedDate.getMonth() + 1}月
            {progress.projectedDate.getDate()}日
          </span>
        )}
      </div>

      {state === 'pending-archive' && (
        <>
          <button
            className="btn btn--primary btn--block"
            style={{ marginTop: 14 }}
            onClick={onArchive}
          >
            ✓ 收进成就
          </button>
          <div
            style={{
              marginTop: 8,
              fontSize: 12.5,
              color: 'var(--text-faint)',
              textAlign: 'center',
              lineHeight: 1.6,
            }}
          >
            收进成就后，这个目标会移到成就档案，可以随时回来回顾。
          </div>
        </>
      )}
    </div>
  );
}

function StatRow({ title, sub, value }: { title: string; sub: string; value: string }) {
  return (
    <div className="row">
      <div className="row__main">
        <div className="row__title">{title}</div>
        <div className="row__sub">{sub}</div>
      </div>
      <div className="row__value num">{value}</div>
    </div>
  );
}

function ReviewSheet({
  initial,
  onSave,
  onClose,
}: {
  initial: string;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <Sheet
      title="回顾备注"
      onClose={onClose}
      footer={
        <div className="btn-row">
          <button className="btn btn--primary btn--block" onClick={() => onSave(text)}>
            保存
          </button>
        </div>
      }
    >
      <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.7, marginBottom: 10 }}>
        这段时间你做了什么、哪件事起了作用、下次想改什么。每次保存都会留下一条修改记录。
      </div>
      <textarea
        className="input"
        aria-label="回顾备注"
        rows={8}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="例如：把训练从每周两次加到三次；硬拉改成每两周加 2.5kg。睡眠不足的那两周几乎没有进展。"
        style={{ lineHeight: 1.6, resize: 'vertical' }}
      />
    </Sheet>
  );
}
