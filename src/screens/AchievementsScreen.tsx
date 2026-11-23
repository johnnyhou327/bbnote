import { useState } from 'react';
import { GOAL_METRIC_UNIT } from '../db/types';
import { Empty, Header } from '../components/ui';
import { Segmented } from '../components/Segmented';
import { useGoals } from '../hooks/useData';
import { useNav } from '../nav';
import { shortDay, todayStr } from '../lib/date';
import { roundTo } from '../lib/calc';
import {
  archiveStats,
  daysEarly,
  goalDisplayState,
  goalEndDate,
} from '../lib/goalLifecycle';

type Filter = 'achieved' | 'abandoned' | 'all';

/**
 * 成就档案。
 *
 * 这里只放**已经结束**的目标（达成或放弃）。进行中的目标留在目标页 ——
 * 混在一起的话，这个页面的意义就变成了「按状态筛选」，而不是「我做到过什么」。
 *
 * 统计只数已结束的目标算达成率：把还没走完的目标算作没达成，
 * 等于每天早上把达成率往下拉一次，人就不敢设新目标了（见 archiveStats）。
 */
export function AchievementsScreen() {
  const nav = useNav();
  const goals = useGoals();
  const [filter, setFilter] = useState<Filter>('achieved');

  const today = todayStr();
  const rows = (goals ?? [])
    .map((g) => ({ goal: g, state: goalDisplayState(g, null, []) }))
    .filter((r) => r.state === 'achieved' || r.state === 'abandoned')
    .sort((a, b) => (b.goal.closedAt ?? 0) - (a.goal.closedAt ?? 0));

  const stats = archiveStats(goals ?? [], today);
  const shown = rows.filter((r) => filter === 'all' || r.state === filter);

  return (
    <>
      <Header
        title="成就档案"
        sub={rows.length > 0 ? `${rows.length} 个已结束的目标` : undefined}
        onBack={() => nav.back()}
      />
      <div className="screen">
        {rows.length === 0 ? (
          <Empty
            icon="target"
            title="还没有成就"
            body="达成一个目标后，点一下「收进成就」，它就会出现在这里，附上这段时间的数据和你的回顾。"
          />
        ) : (
          <>
            <div className="card">
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, 1fr)',
                  gap: '14px 10px',
                }}
              >
                <Stat label="设过的目标" value={`${stats.total}`} />
                <Stat label="已达成" value={`${stats.achieved}`} tone="green" />
                <Stat
                  label="达成率"
                  value={stats.rate === null ? '—' : `${Math.round(stats.rate * 100)}%`}
                  hint="不含进行中"
                />
                <Stat
                  label="平均提前"
                  value={
                    stats.avgEarlyDays === null
                      ? '—'
                      : stats.avgEarlyDays >= 0
                        ? `${stats.avgEarlyDays} 天`
                        : `超期 ${-stats.avgEarlyDays} 天`
                  }
                />
              </div>
              {stats.longestDays !== null && (
                <div
                  style={{
                    marginTop: 14,
                    paddingTop: 12,
                    borderTop: '1px solid var(--border)',
                    fontSize: 13,
                    color: 'var(--text-faint)',
                  }}
                >
                  最长的目标坚持了 <strong style={{ color: 'var(--text)' }}>{stats.longestDays} 天</strong>
                  {stats.abandoned > 0 ? `；${stats.abandoned} 个中途放下` : ''}
                </div>
              )}
            </div>

            <div style={{ margin: '14px 0 10px' }}>
              <Segmented
                label="筛选成就"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: 'achieved', label: `已达成 ${stats.achieved}` },
                  { value: 'abandoned', label: `已放弃 ${stats.abandoned}` },
                  { value: 'all', label: '全部' },
                ]}
              />
            </div>

            {shown.length === 0 ? (
              <div
                style={{
                  fontSize: 14,
                  color: 'var(--text-faint)',
                  textAlign: 'center',
                  padding: '28px 0',
                }}
              >
                {filter === 'achieved' ? '还没有收进成就的目标。' : '没有这一类。'}
              </div>
            ) : (
              <div className="card card--flush">
                {shown.map(({ goal, state }) => {
                  const unit = GOAL_METRIC_UNIT[goal.metric];
                  const end = goalEndDate(goal, today);
                  const early = state === 'achieved' ? daysEarly(goal, end) : null;
                  return (
                    <button
                      key={goal.id}
                      className="row row--tap"
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => nav.push({ name: 'goal-detail', goalId: goal.id })}
                    >
                      <div className="row__main">
                        <div className="row__title">{goal.title}</div>
                        <div className="row__sub">
                          {state === 'achieved'
                            ? `${shortDay(end)} 达标 · ${roundTo(goal.achievedValue ?? goal.targetValue, 1)}${unit}${
                                early === null || early === 0
                                  ? ''
                                  : early > 0
                                    ? ` · 提前 ${early} 天`
                                    : ` · 超期 ${-early} 天`
                              }`
                            : `${shortDay(end)} 结束 · 目标 ${goal.targetValue}${unit}`}
                        </div>
                      </div>
                      <span className={`badge ${state === 'achieved' ? 'badge--green' : ''}`}>
                        {state === 'achieved' ? '已达成' : '已放弃'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'green';
}) {
  return (
    <div>
      <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginBottom: 3 }}>
        {label}
        {hint ? <span style={{ opacity: 0.7 }}> · {hint}</span> : null}
      </div>
      <div
        className="num"
        style={{
          fontSize: 22,
          fontWeight: 700,
          letterSpacing: '-0.01em',
          color: tone === 'green' ? 'var(--green)' : 'var(--text)',
        }}
      >
        {value}
      </div>
    </div>
  );
}
