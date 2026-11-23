import { useMemo, useState } from 'react';
import { DEFAULT_TRACKED_EXERCISE_IDS, MAX_TRACKED_EXERCISES, setTrackedExerciseIds } from '../db/repo';
import { GOAL_METRIC_UNIT } from '../db/types';
import { ExercisePicker } from '../components/ExercisePicker';
import { Segmented } from '../components/Segmented';
import { Empty, Header, Stat, StatRow } from '../components/ui';
import { useBodyMetrics, useGoals, useTrackedRecords } from '../hooks/useData';
import { useMetricReadings } from '../hooks/useMetricReadings';
import { useNav } from '../nav';
import { roundTo } from '../lib/calc';
import { goalProgressWithLatch } from '../lib/goalLifecycle';
import { goalMatchesFilter, type GoalListFilter } from '../lib/goalTrend';

/**
 * 进步 = 「我能举起多少」。
 *
 * 和「历史」的分工是刻意的：**容量是投入，重量是能力**。一个人可以容量翻倍
 * 而三大项停滞，也可以减量一半而力量上升（减量期、新手期）。两件事放在
 * 同一页，正好把「练得多了但没变强」这个最该被看见的信号盖掉。
 *
 * 所以这里没有组数、没有容量、没有周对比 —— 那些全在「历史 / 统计」。
 *
 * 每个动作的 PR 看的是**全部历史**，不是某个时间窗：最大卧推重量是「举起来过
 * 多少」，不会因为最近四周没练就变小。
 */

export function ProgressScreen() {
  const nav = useNav();
  const tracked = useTrackedRecords();
  const metrics = useBodyMetrics();
  const goals = useGoals();
  const readMetric = useMetricReadings();
  const [managing, setManaging] = useState(false);
  /**
   * 「目标完成情况」的筛选。默认「全部」，和加筛选之前看到的一样 ——
   * 一个筛选控件不该一进来就替用户把东西藏掉。
   */
  const [goalFilter, setGoalFilter] = useState<GoalListFilter>('all');

  /** 最新一次体重。相对力量的分母，没有它就只能显示绝对重量 */
  const bodyweight = useMemo(() => {
    const withWeight = (metrics ?? []).filter((m) => (m.weightKg ?? 0) > 0);
    return withWeight.length > 0 ? (withWeight[withWeight.length - 1]?.weightKg ?? null) : null;
  }, [metrics]);

  const records = tracked?.records ?? [];

  /**
   * 三大项总和 = 三项**估算 1RM** 之和。
   *
   * 用 1RM 而不是最大重量：三个人各自 80kg 做 3 次、5 次、8 次，最大重量都是
   * 80，能力却差得远。1RM 把次数折算进去，三项相加才有意义。
   *
   * 任何一项算不出来（只练过 12 次以上的组，或者用户把它从跟踪列表里去掉了）
   * 总和就是 `—`，不拿最大重量去凑 —— 一个由两种口径拼出来的数字，
   * 比没有数字更糟
   */
  const bigThree = records.filter((r) => DEFAULT_TRACKED_EXERCISE_IDS.includes(r.exerciseId));
  const noE1RM = bigThree.filter((r) => r.bestE1RM === null);
  const total1RM =
    bigThree.length === DEFAULT_TRACKED_EXERCISE_IDS.length && noE1RM.length === 0
      ? bigThree.reduce((n, r) => n + (r.bestE1RM ?? 0), 0)
      : null;

  const totalHint =
    total1RM !== null
      ? '卧推 + 深蹲 + 硬拉的估算 1RM'
      : bigThree.length < DEFAULT_TRACKED_EXERCISE_IDS.length
        ? '三大项里有动作不在跟踪列表里'
        : `${noE1RM.map((r) => r.name).join('、')}还没有 12 次以内的记录，算不出 1RM`;

  const goalRows = useMemo(
    () =>
      (goals ?? []).map((goal) => {
        const reading = readMetric(goal);
        // 锁存版：已达成的目标不因为数据回弹而在这里变回「进行中」
        return { goal, progress: goalProgressWithLatch(goal, reading.current, reading.history) };
      }),
    [goals, readMetric],
  );

  const shownGoals = useMemo(
    () =>
      goalRows.filter(({ goal, progress }) =>
        // 中途放下的目标即使当初达标过，也不进「已达成」—— 成就档案里它也是
        // 归在「已放弃」的，两处口径不能反着来
        goalMatchesFilter(
          goal.status,
          (progress?.achieved ?? false) && goal.status !== 'abandoned',
          goalFilter,
        ),
      ),
    [goalRows, goalFilter],
  );

  return (
    <>
      <Header
        title="进步"
        sub={tracked ? `跟踪 ${records.length} 个动作` : undefined}
        actions={
          <button className="btn btn--ghost" style={{ minHeight: 34 }} onClick={() => setManaging(true)}>
            管理
          </button>
        }
      />
      <div className="screen">
        <div className="section-label">力量水平</div>
        <div className="card card--plain">
          <StatRow>
            <Stat
              label="三大项总和"
              value={total1RM === null ? '—' : Math.round(total1RM).toLocaleString('zh-CN')}
              unit={total1RM === null ? undefined : 'kg'}
              hint={totalHint}
            />
            <Stat
              label="相对力量"
              value={
                total1RM !== null && bodyweight ? (total1RM / bodyweight).toFixed(2) : '—'
              }
              unit={total1RM !== null && bodyweight ? '×体重' : undefined}
              hint={
                bodyweight
                  ? `体重 ${bodyweight}kg`
                  : '到「身体」页记一次体重才能算'
              }
            />
          </StatRow>
        </div>

        <div className="section-label">跟踪的动作</div>
        {records.length === 0 ? (
          <Empty
            icon="trophy"
            title="还没有个人纪录"
            body="记录几次负重组，这里会自动算出最大重量和估算 1RM"
            action={
              <button className="btn btn--primary" onClick={() => setManaging(true)}>
                选择要跟踪的动作
              </button>
            }
          />
        ) : (
          <div className="card card--flush">
            {records.map((r) => {
              const rel = bodyweight && r.maxWeight > 0 ? r.maxWeight / bodyweight : null;
              return (
                <button
                  key={r.exerciseId}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => nav.push({ name: 'exercise-detail', exerciseId: r.exerciseId })}
                >
                  <div className="row__main">
                    <div className="row__title">
                      {r.name}
                      {/* 归档的动作还留着:用户特意把它放上跟踪列表，不该因为归档就消失 */}
                      {r.isArchived && <span className="badge" style={{ marginLeft: 6 }}>已归档</span>}
                    </div>
                    {/* 这一行刚好塞得下。「记录」二字和 ×体重 中间那个空格都是
                        能省的 —— 右边那列还占着最大重量的宽度，多一个字就会
                        把相对力量截成「1.88× ...」，而那是这一行最值钱的数字。
                        加上字距前先在浏览器里量过 */}
                    <div className="row__sub">
                      {r.setCount === 0 ? '还没有记录' : `${r.setCount} 组`}
                      {r.bestE1RM !== null && ` · 估算 1RM ${roundTo(r.bestE1RM)}kg`}
                      {rel !== null && ` · ${rel.toFixed(2)}×体重`}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className="num" style={{ fontWeight: 700, fontSize: 16 }}>
                      {r.maxWeight > 0 ? r.maxWeight : '—'}
                      {r.maxWeight > 0 && (
                        <span style={{ fontSize: 12.5, color: 'var(--text-faint)', marginLeft: 2 }}>
                          kg
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--gold)' }}>最大重量</div>
                  </div>
                  <span className="row__chevron">›</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="section-label">目标完成情况</div>
        {goalRows.length === 0 ? (
          <div className="card">
            <div className="card__hint">
              还没有定过目标。到「目标」标签页定一个，这里会显示它完成得怎么样。
            </div>
          </div>
        ) : (
          <>
            <Segmented
              label="目标筛选"
              options={[
                { value: 'achieved', label: '已达成' },
                { value: 'active', label: '进行中' },
                { value: 'all', label: '全部' },
              ]}
              value={goalFilter}
              onChange={setGoalFilter}
              small
            />
            {shownGoals.length === 0 ? (
              <div className="card">
                <div className="card__hint">
                  {goalFilter === 'achieved'
                    ? '还没有已达成的目标。目标的数据到了这里就会自己跳过来，不用去改状态。'
                    : '没有进行中的目标。到「目标」标签页新建一个，或切到「全部」看看已结束的。'}
                </div>
              </div>
            ) : (
              <div className="card card--flush">
                {shownGoals.map(({ goal, progress }) => {
                  const unit = GOAL_METRIC_UNIT[goal.metric];
                  const pct = progress ? Math.round(progress.ratio * 100) : null;
                  return (
                    <button
                      key={goal.id}
                      className="row row--tap"
                      style={{ width: '100%', textAlign: 'left' }}
                      // 点进去看图，而不是跳去目标页。用户想知道的是「这半个月
                      // 在涨还是在平」，那在目标卡上看不到
                      onClick={() => nav.push({ name: 'goal-detail', goalId: goal.id })}
                    >
                      <div className="row__main">
                        <div className="row__title">{goal.title}</div>
                        <div className="row__sub">
                          {progress === null
                            ? '还没有数据'
                            : `现在 ${roundTo(progress.current)}${unit} · 目标 ${goal.targetValue}${unit}`}
                        </div>
                      </div>
                      {progress?.achieved ? (
                        <span className="badge badge--green">已达成</span>
                      ) : (
                        <span className="num" style={{ fontSize: 14.5, color: 'var(--text-dim)' }}>
                          {pct === null ? '—' : `${pct}%`}
                        </span>
                      )}
                      {/* 筛「已达成 / 进行中」时，状态徽章照旧：让用户看清
                          这个目标是数据到了，还是他自己手动标了 */}
                      {goal.status !== 'active' && (
                        <span className="badge" style={{ marginLeft: 6 }}>
                          {goal.status === 'achieved' ? '已归档' : '已放弃'}
                        </span>
                      )}
                      <span className="row__chevron">›</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        <div className="card__hint" style={{ marginTop: 14, lineHeight: 1.7 }}>
          跟踪列表最多 {MAX_TRACKED_EXERCISES} 个动作，和 API 密钥一样不进备份 ——
          换设备后会回到默认的三大项。
        </div>
      </div>

      {managing && tracked && (
        <ExercisePicker
          excludeIds={[]}
          selectedIds={records.map((r) => r.exerciseId)}
          maxSelected={MAX_TRACKED_EXERCISES}
          onToggle={(id) => {
            const has = records.some((r) => r.exerciseId === id);
            // 保持顺序稳定：取消再勾回来会跑到末尾，列表跟着跳，看着像丢了什么
            const next = has
              ? tracked.ids.filter((x) => x !== id)
              : [...tracked.ids, id];
            void setTrackedExerciseIds(next);
          }}
          onClose={() => setManaging(false)}
        />
      )}
    </>
  );
}
