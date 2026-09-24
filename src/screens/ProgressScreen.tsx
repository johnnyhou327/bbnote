import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import type { Exercise, ID, MuscleGroup } from '../db/types';
import { MUSCLE_GROUP_LABEL } from '../db/types';
import { Empty, Header, Stat, StatRow } from '../components/ui';
import { BarChart } from '../components/charts/BarChart';
import { CHART } from '../components/charts/chartUtils';
import { useAllSets } from '../hooks/useData';
import { useNav } from '../nav';
import { recentWeekStarts, toDateStr } from '../lib/date';
import { computeRecord, roundTo, weeklyBuckets } from '../lib/calc';

const WEEKS = 12;

export function ProgressScreen() {
  const nav = useNav();
  const allSets = useAllSets();
  const [showVolumeTable, setShowVolumeTable] = useState(false);

  const exercises = useLiveQuery(async () => {
    const all = (await db.exercises.toArray()).filter((e) => !e.deletedAt);
    return new Map<string, Exercise>(all.map((e) => [e.id, e]));
  }, []);
  const exerciseMap = exercises ?? new Map<ID, Exercise>();

  const muscleOf = (id: string): MuscleGroup | undefined => exerciseMap.get(id)?.muscleGroup;

  const weeks = useMemo(() => recentWeekStarts(WEEKS), []);

  const buckets = useMemo(
    () => weeklyBuckets(allSets ?? [], weeks, muscleOf),
    // muscleOf 依赖 exerciseMap，用它的尺寸做依赖已足够：动作库变化时重建即可
    [allSets, weeks, exerciseMap],
  );

  const thisWeek = buckets[buckets.length - 1];
  const lastWeek = buckets[buckets.length - 2];

  const bars = buckets.map((b) => ({
    key: b.weekKey,
    value: Math.round(b.volume),
    label: `${b.weekStart.getMonth() + 1}/${b.weekStart.getDate()}`,
    detail: `${b.setCount} 组`,
  }));

  /** 每个动作的历史纪录。数据量是个人级别，实时算完全够用 */
  const records = useMemo(() => {
    if (!allSets || exerciseMap.size === 0) return [];
    const byExercise = new Map<string, typeof allSets>();
    for (const s of allSets) {
      const arr = byExercise.get(s.exerciseId) ?? [];
      arr.push(s);
      byExercise.set(s.exerciseId, arr);
    }
    return [...byExercise.entries()]
      .map(([exerciseId, sets]) => {
        const rec = computeRecord(sets);
        const lastTrained = Math.max(...sets.map((s) => s.completedAt));
        return { exerciseId, exercise: exerciseMap.get(exerciseId), rec, lastTrained, setCount: sets.length };
      })
      .filter((r) => r.exercise && r.rec.maxWeight > 0)
      .sort((a, b) => b.lastTrained - a.lastTrained);
  }, [allSets, exerciseMap]);

  const muscleTotals = useMemo(() => {
    const map = new Map<MuscleGroup, number>();
    for (const [m, n] of Object.entries(thisWeek?.byMuscle ?? {})) {
      map.set(m as MuscleGroup, n as number);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [thisWeek]);

  const volumeDelta =
    thisWeek && lastWeek && lastWeek.volume > 0
      ? ((thisWeek.volume - lastWeek.volume) / lastWeek.volume) * 100
      : undefined;

  return (
    <>
      <Header title="进步" sub={`最近 ${WEEKS} 周`} />
      <div className="screen">
        <div className="card card--plain">
          <StatRow>
            <Stat label="本周组数" value={thisWeek?.setCount ?? 0} unit="组" />
            <Stat
              label="本周容量"
              value={
                thisWeek && thisWeek.volume > 0
                  ? Math.round(thisWeek.volume).toLocaleString('zh-CN')
                  : '—'
              }
              unit={thisWeek && thisWeek.volume > 0 ? 'kg' : undefined}
            />
            <Stat
              label="对比上周"
              value={
                volumeDelta !== undefined
                  ? `${volumeDelta >= 0 ? '+' : ''}${Math.round(volumeDelta)}`
                  : '—'
              }
              unit={volumeDelta !== undefined ? '%' : undefined}
              tone={volumeDelta === undefined ? 'dim' : volumeDelta >= 0 ? 'green' : 'gold'}
            />
          </StatRow>
        </div>

        <div className="section-label">训练容量</div>
        <div className="card">
          <div className="card__head">
            <div className="card__title">每周总容量</div>
            <button
              className="btn btn--ghost"
              style={{ minHeight: 30, fontSize: 13.5, padding: '0 8px' }}
              onClick={() => setShowVolumeTable((v) => !v)}
            >
              {showVolumeTable ? '看图表' : '看表格'}
            </button>
          </div>

          {showVolumeTable ? (
            <div style={{ maxHeight: 280, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14.5 }}>
                <thead>
                  <tr style={{ color: 'var(--text-faint)', fontSize: 12.5, textAlign: 'left' }}>
                    <th style={{ padding: '6px 0', fontWeight: 500 }}>周起始</th>
                    <th style={{ padding: '6px 0', fontWeight: 500, textAlign: 'right' }}>组数</th>
                    <th style={{ padding: '6px 0', fontWeight: 500, textAlign: 'right' }}>容量</th>
                  </tr>
                </thead>
                <tbody>
                  {[...buckets].reverse().map((b) => (
                    <tr key={b.weekKey} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '8px 0' }}>{toDateStr(b.weekStart).slice(5)}</td>
                      <td className="num" style={{ padding: '8px 0', textAlign: 'right' }}>
                        {b.setCount}
                      </td>
                      <td className="num" style={{ padding: '8px 0', textAlign: 'right' }}>
                        {Math.round(b.volume).toLocaleString('zh-CN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <BarChart
              bars={bars}
              height={172}
              yUnit="kg"
              formatTooltip={(b) =>
                `${Math.round(b.value).toLocaleString('zh-CN')} kg · ${b.detail ?? ''}`
              }
            />
          )}
          <div
            style={{
              marginTop: 10,
              fontSize: 12.5,
              color: 'var(--text-faint)',
              lineHeight: 1.6,
            }}
          >
            容量只统计负重动作。增肌看容量是否稳步上升，减脂看能否维持住 ——
            掉得太快说明吃得太少，肌肉会跟着一起掉。
          </div>
        </div>

        {muscleTotals.length > 0 && (
          <>
            <div className="section-label">本周各部位组数</div>
            <div className="card">
              {muscleTotals.map(([m, n]) => {
                const max = muscleTotals[0]?.[1] ?? 1;
                return (
                  <div key={m} style={{ marginBottom: 10 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 14.5,
                        marginBottom: 4,
                      }}
                    >
                      <span>{MUSCLE_GROUP_LABEL[m]}</span>
                      <span className="num" style={{ color: 'var(--text-dim)' }}>
                        {n} 组
                      </span>
                    </div>
                    <div
                      style={{
                        height: 6,
                        background: 'var(--surface-3)',
                        borderRadius: 3,
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${(n / max) * 100}%`,
                          background: CHART.series1,
                          borderRadius: 3,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
              <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginTop: 12, lineHeight: 1.6 }}>
                组数是跨动作可比的指标。每个部位每周 10–20 组对多数人是有效的增肌区间，
                低于 10 组进步会慢，长期高于 20 组恢复会跟不上。
              </div>
            </div>
          </>
        )}

        <div className="section-label">个人纪录</div>
        {records.length === 0 ? (
          <Empty
            icon="trophy"
            title="还没有个人纪录"
            body="记录几次负重组，这里会自动算出每个动作的最大重量和估算 1RM"
          />
        ) : (
          <div className="card card--flush">
            {records.map((r) => (
              <button
                key={r.exerciseId}
                className="row row--tap"
                style={{ width: '100%', textAlign: 'left' }}
                onClick={() => nav.push({ name: 'exercise-detail', exerciseId: r.exerciseId })}
              >
                <div className="row__main">
                  <div className="row__title">{r.exercise?.name}</div>
                  <div className="row__sub">
                    {MUSCLE_GROUP_LABEL[r.exercise!.muscleGroup]} · {r.setCount} 组记录
                    {r.rec.bestE1RM !== null && ` · 估算 1RM ${roundTo(r.rec.bestE1RM)}kg`}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div className="num" style={{ fontWeight: 700, fontSize: 16 }}>
                    {r.rec.maxWeight}
                    <span style={{ fontSize: 12.5, color: 'var(--text-faint)', marginLeft: 2 }}>kg</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--gold)' }}>最大重量</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
