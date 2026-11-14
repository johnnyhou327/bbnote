import { useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import type { Exercise, ID } from '../db/types';
import { GOAL_METRIC_LABEL, GOAL_METRIC_UNIT, GOAL_STATUS_LABEL } from '../db/types';
import { Empty, Header } from '../components/ui';
import { Legend, LineChart, type LineSeries } from '../components/charts/LineChart';
import { CHART } from '../components/charts/chartUtils';
import { useGoals } from '../hooks/useData';
import { useMetricReadings } from '../hooks/useMetricReadings';
import { useNav } from '../nav';
import { daysBetween, fromDateStr, todayStr } from '../lib/date';
import { goalProgress, roundTo } from '../lib/calc';
import { goalTrendPoints, goalWindow, goalPointX } from '../lib/goalTrend';

/** 图上用的短日期：M/D。窗口跨一年以上时补上年份，否则两个端点会读成同一年 */
function axisDate(ms: number, withYear: boolean): string {
  const d = new Date(ms);
  return withYear
    ? `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
    : `${d.getMonth() + 1}/${d.getDate()}`;
}

function humanDate(dateStr: string): string {
  const d = fromDateStr(dateStr);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 目标的趋势详情：从目标开始那天到「今天 / 截止日」的窗口里，指标实际怎么走的。
 *
 * 从「进步 › 目标完成情况」点进来。以前那一行是跳到目标标签页，可那里只有
 * 一张当前进度卡 —— 用户真正想问的是「这半个月到底在涨还是在平」，那得看图。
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
  const progress = goal && reading ? goalProgress(goal, reading.current, reading.history) : null;

  const window = useMemo(
    () => (goal ? goalWindow(goal, todayStr()) : null),
    [goal],
  );

  const points = useMemo(
    () => (goal && window ? goalTrendPoints(goal, reading?.history ?? [], window) : []),
    [goal, window, reading],
  );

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
  const days = daysBetween(window.start, window.end) + 1;

  return (
    <>
      <Header
        title={goal.title}
        sub={[GOAL_METRIC_LABEL[goal.metric], exercise?.name].filter(Boolean).join(' · ')}
        onBack={() => nav.back()}
      />
      <div className="screen">
        <div className="card card--plain">
          <div className="card__head">
            <div className="card__title">当前进度</div>
            {/* 数据和用户手动标记是两回事：数据到了标「已达成」，
                只是手动改了状态的标「已标记」，和进步页那一栏同一个口径 */}
            {progress?.achieved ? (
              <span className="badge badge--green">已达成</span>
            ) : goal.status !== 'active' ? (
              <span className="badge">
                {goal.status === 'achieved' ? '已标记' : GOAL_STATUS_LABEL.abandoned}
              </span>
            ) : null}
          </div>

          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span className="num" style={{ fontSize: 30, fontWeight: 750, letterSpacing: '-0.02em' }}>
              {progress ? roundTo(progress.current) : '—'}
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
                  ? '✓ 已达成'
                  : `还差 ${roundTo(progress.remaining)}${unit}`}
            </span>
            {progress?.projectedDate && !progress.achieved && (
              <span style={{ color: 'var(--text-faint)' }}>
                按当前速度约 {progress.projectedDate.getMonth() + 1}月
                {progress.projectedDate.getDate()}日
              </span>
            )}
          </div>
        </div>

        <div className="section-label">目标期内趋势</div>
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
                ]}
              />
              <div style={{ marginTop: 8 }}>
                <LineChart
                  series={series}
                  height={200}
                  yUnit={unit}
                  xDomain={[startMs, endMs]}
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
            {window.ended
              ? `目标期已经在 ${humanDate(goal.targetDate)} 结束，图只画到截止日；之后记录的数据仍会计入上面的当前值。`
              : `图从目标开始那天画到今天 ${humanDate(todayStr())}，截止 ${humanDate(goal.targetDate)} 之前会继续更新。`}
          </div>
        </div>

        <div className="section-label">目标设定</div>
        <div className="card card--flush">
          <div className="row">
            <div className="row__main">
              <div className="row__title">起点</div>
              <div className="row__sub">开始日 {humanDate(goal.startDate)}</div>
            </div>
            <div className="row__value num">
              {roundTo(goal.startValue)}
              {unit}
            </div>
          </div>
          <div className="row">
            <div className="row__main">
              <div className="row__title">目标</div>
              <div className="row__sub">截止 {humanDate(goal.targetDate)}</div>
            </div>
            <div className="row__value num">
              {goal.targetValue}
              {unit}
            </div>
          </div>
          <div className="row">
            <div className="row__main">
              <div className="row__title">趋势窗口</div>
              <div className="row__sub">
                {humanDate(window.start)} – {humanDate(window.end)}
                {window.ended ? ' · 已截止' : ''}
              </div>
            </div>
            <div className="row__value num">{days} 天</div>
          </div>
        </div>
      </div>
    </>
  );
}
