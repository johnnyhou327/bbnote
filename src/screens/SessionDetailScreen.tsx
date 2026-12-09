import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import {
  deleteSession,
  deleteSet,
  removeWorkoutExercise,
  restoreWorkoutPlan,
  updateSession,
  updateSet,
} from '../db/repo';
import type {
  Exercise,
  ID,
  MetricType,
  PlanSetTarget,
  SetEntry,
  WorkoutExercise,
} from '../db/types';
import { ConfirmSheet, Empty, Header, Stat, StatRow } from '../components/ui';
import { Segmented } from '../components/Segmented';
import { SessionTitleSheet } from '../components/SessionTitleSheet';
import { SetEditor, draftFromSet, parseDraft } from '../components/SetEditor';
import {
  useBodyMetrics,
  useExercises,
  useSession,
  useSessions,
  useWorkoutPlanIncludingDeleted,
} from '../hooks/useData';
import { useNav } from '../nav';
import { formatDuration, formatTime, humanDay } from '../lib/date';
import { buildSessionLabels, realStartTime } from '../lib/sessionLabel';
import {
  bodyweightLookup,
  bySetOrder,
  forgottenSessionGap,
  lastActivityAt,
  setVolume,
  workingSets,
} from '../lib/calc';
import {
  planRowsProgress,
  planRowsSummary,
  planSetActualText,
  planSetTargetText,
  planTargetsOfExercise,
  qualityRateText,
  qualitySummary,
  type PlanRowsProgress,
} from '../lib/planTargets';

/**
 * 一次训练的详情。
 *
 * 两种看数据的方式回答两个不同的问题，所以用 toggle 分开：
 *
 * - **按计划**：计划要求做到没有。计划卡默认收起，只留一行摘要；展开后
 *   逐动作看完成组数和质量合格率，再点开才是逐组明细。
 * - **按项目**：这次到底练了什么。每个动作一张卡，所有组按顺序列出，
 *   计划内的动作带绿色标签，计划外的带黄色「自定义」标签。
 *
 * 历史里的编辑入口两边共用：点任意一组都能改数值、补质量和备注。
 */

interface ExerciseBlock {
  we: WorkoutExercise;
  sets: SetEntry[];
  targets: PlanSetTarget[] | null;
  metricType: MetricType | undefined;
  progress: PlanRowsProgress | null;
  fromPlan: boolean;
}

type PlanBlock = ExerciseBlock & {
  targets: PlanSetTarget[];
  progress: PlanRowsProgress;
};

/**
 * 「计划内 / 计划外」。
 *
 * `fromPlan` 是 1.18 起开练时写的快照；老数据没有它，只能退而求其次：
 * 有计划目标、或任一组能对上计划行号，就算计划内。计划里没设目标的老训练
 * 可能被标成计划外，这是拿不到当时来源信息时唯一能做的判断。
 */
function isFromPlan(
  we: WorkoutExercise,
  sets: SetEntry[],
  targets: PlanSetTarget[] | null,
): boolean {
  if (we.fromPlan === true) return true;
  if (we.fromPlan === false) return false;
  return targets !== null || sets.some((s) => typeof s.planRow === 'number');
}

/** 一个动作的全部组。按项目视图和「计划外动作」展开后共用这一套行样式 */
function SetRows({
  block,
  onEdit,
}: {
  block: ExerciseBlock;
  onEdit: (set: SetEntry, we: WorkoutExercise, target: PlanSetTarget | null) => void;
}) {
  const { we, sets, targets, metricType } = block;
  return (
    <>
      {sets.map((s, i) => {
        const target =
          typeof s.planRow === 'number' ? targets?.[s.planRow] ?? null : null;
        return (
          <button
            key={s.id}
            className="row row--tap"
            style={{ width: '100%', textAlign: 'left', paddingLeft: 0, paddingRight: 0 }}
            onClick={() => onEdit(s, we, target)}
          >
            <span
              style={{
                width: 22,
                fontSize: 13.5,
                color: 'var(--text-faint)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {i + 1}
            </span>
            <div className="row__main">
              <div
                className="num"
                style={{
                  fontSize: 16,
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                }}
              >
                <span>{planSetActualText(s, metricType) || `${s.reps} 次`}</span>
                {s.isWarmup && <span className="badge">热身</span>}
                {s.rir !== null && s.rir !== undefined && (
                  <span className="badge">RIR {s.rir}</span>
                )}
                {s.qualityMet === true && <span className="badge badge--green">质量✓</span>}
                {s.qualityMet === false && <span className="badge">质量✗</span>}
              </div>
              {s.note && (
                <div className="row__sub" style={{ marginTop: 2 }}>
                  {s.note}
                </div>
              )}
            </div>
            <span className="row__chevron">›</span>
          </button>
        );
      })}
    </>
  );
}

/** 按项目视图的动作卡 */
function ExerciseCard({
  block,
  onEdit,
}: {
  block: ExerciseBlock;
  onEdit: (set: SetEntry, we: WorkoutExercise, target: PlanSetTarget | null) => void;
}) {
  const { we, sets, fromPlan } = block;
  const maxWeight = Math.max(
    0,
    ...sets.filter((s) => !s.isWarmup).map((s) => s.weightKg),
  );

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <div className="card__head">
        <div
          className="card__title"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            flexWrap: 'wrap',
            minWidth: 0,
          }}
        >
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {we.exerciseNameSnapshot}
          </span>
          {/* 两个标签同一套 badge 尺寸，只换颜色：计划内绿色，自定义黄色 */}
          <span className={`badge ${fromPlan ? 'badge--green' : 'badge--pr'}`}>
            {fromPlan ? '计划内' : '自定义'}
          </span>
        </div>
        {maxWeight > 0 && <span className="badge">最重 {maxWeight}kg</span>}
      </div>

      {sets.length === 0 && <div className="card__hint">这次没有记录任何组。</div>}

      <SetRows block={block} onEdit={onEdit} />

      <button
        className="btn btn--danger btn--block"
        style={{
          marginTop: 8,
          borderTop: '1px solid var(--border)',
          borderRadius: 0,
          fontSize: 14.5,
          minHeight: 40,
        }}
        onClick={() => void removeWorkoutExercise(we.id)}
      >
        移除这个动作及其全部组
      </button>
    </div>
  );
}

export function SessionDetailScreen({ sessionId }: { sessionId: ID }) {
  const nav = useNav();
  const session = useSession(sessionId);
  const exercises = useExercises(true);
  // 这一层只拿得到 sessionId（useSession），算不出「当天第几次」——
  // 序号要拿同一天的全部兄弟会话才数得出来，所以整份都取回来
  const allSessions = useSessions();
  const sessionPlan = useWorkoutPlanIncludingDeleted(session?.planId ?? undefined);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 编辑一组时把动作和它对上的计划行一起带上：没有它们，历史里就没法补质量开关
  const [editing, setEditing] = useState<{
    set: SetEntry;
    we: WorkoutExercise;
    target: PlanSetTarget | null;
  } | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [fixingEnd, setFixingEnd] = useState(false);
  // null = 还没手动切过，按「有计划默认按计划」自动落位
  const [mode, setMode] = useState<'plan' | 'items' | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [openActions, setOpenActions] = useState<Set<ID>>(() => new Set());
  // 「计划外动作」和计划内动作一样：先收起，展开后再逐个动作看组
  const [otherOpen, setOtherOpen] = useState(false);
  const [openOtherActions, setOpenOtherActions] = useState<Set<ID>>(() => new Set());
  const [restoringPlan, setRestoringPlan] = useState(false);
  const metrics = useBodyMetrics() ?? [];

  const data = useLiveQuery(async () => {
    const wes = (await db.workoutExercises.where('sessionId').equals(sessionId).toArray())
      .filter((w) => !w.deletedAt)
      .sort((a, b) => a.order - b.order);
    const sets = (await db.sets.where('sessionId').equals(sessionId).toArray())
      .filter((s) => !s.deletedAt)
      .sort(bySetOrder);
    return { wes, sets };
  }, [sessionId]);

  const exerciseById = useMemo(() => {
    const m = new Map<string, Exercise>();
    for (const e of exercises ?? []) m.set(e.id, e);
    return m;
  }, [exercises]);

  // 与历史列表、与 AI 写工具同一处实现（lib/sessionLabel）
  const label = useMemo(
    () => (allSessions ? buildSessionLabels(allSessions).get(sessionId) : undefined),
    [allSessions, sessionId],
  );

  if (!session) {
    return (
      <>
        <Header title="训练详情" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这次训练" body="它可能已经被删除了" />
        </div>
      </>
    );
  }

  const sets = data?.sets ?? [];
  const working = workingSets(sets);
  const durationMs = (session.endedAt ?? session.startedAt) - session.startedAt;
  // AI 补录的会话 startedAt === endedAt，算出来的时长是 0。那不是「练了 0 分钟」，
  // 而是「这次补录没有时长」—— 有真实起止的训练才给时长和钟点
  const at = realStartTime(session);
  // 容量和记录页、历史预览同一个口径：引体等四个自重动作按训练当时的体重计入
  const bodyweightOf = bodyweightLookup(metrics);
  const volume = working.reduce((n, s) => n + setVolume(s, bodyweightOf), 0);
  // 忘了点「完成」、隔夜才补点的训练：结束时间比最后一组晚出一大截。
  // 给一个一键修正的入口，已经结束的这类记录也能改回来
  const lastSetAt = lastActivityAt(sets);
  const staleGap = forgottenSessionGap(session.endedAt, lastSetAt);

  // 计划达标：动作上的目标是从开始训练那一刻快照下来的，
  // 之后计划被改/删都不影响这里
  const blocks: ExerciseBlock[] = (data?.wes ?? []).map((we) => {
    const weSets = sets.filter((s) => s.workoutExerciseId === we.id);
    const targets = planTargetsOfExercise(we);
    const metricType = exerciseById.get(we.exerciseId)?.metricType;
    const progress = targets
      ? planRowsProgress(targets, weSets, {
          ...(metricType !== undefined ? { metricType } : {}),
          bodyweight: bodyweightOf,
        })
      : null;
    return {
      we,
      sets: weSets,
      targets,
      metricType,
      progress,
      fromPlan: isFromPlan(we, weSets, targets),
    };
  });

  const planBlocks = blocks.filter(
    (b): b is PlanBlock => b.progress !== null && b.targets !== null,
  );
  // 计划里只加载动作、没设目标的条目也算计划内，只是没有「完成几组」可对照
  const planNoTargetBlocks = blocks.filter(
    (b) => b.progress === null && b.fromPlan,
  );
  const otherBlocks = blocks.filter((b) => b.progress === null && !b.fromPlan);
  const hasPlan = planBlocks.length > 0 || planNoTargetBlocks.length > 0;
  const effectiveMode: 'plan' | 'items' = hasPlan ? (mode ?? 'plan') : 'items';

  const planTotal = planRowsSummary(
    blocks.map((b) => ({
      targets: b.targets,
      sets: b.sets,
      ...(b.metricType !== undefined ? { metricType: b.metricType } : {}),
      bodyweight: bodyweightOf,
    })),
  );
  const planQuality = qualitySummary(
    planBlocks.flatMap((b) => b.progress.rows.map((r) => r.quality)),
  );
  const summaryBits = [
    `${planTotal.achievedExercises}/${planTotal.targetExercises} 个动作达标`,
    `${planTotal.metRows}/${planTotal.targetRows} 组达标`,
  ];
  if (planTotal.targetVolume != null) {
    summaryBits.push(
      `计划容量 ${Math.round(planTotal.targetVolume).toLocaleString('zh-CN')} kg`,
    );
  }
  summaryBits.push(`实际 ${Math.round(planTotal.volume).toLocaleString('zh-CN')} kg`);
  summaryBits.push(
    planQuality.recorded > 0
      ? `质量合格率 ${qualityRateText(planQuality)}`
      : '质量 缺失',
  );
  const summaryText = summaryBits.join(' · ');

  const otherSetCount = otherBlocks.reduce((n, b) => n + b.sets.length, 0);
  const otherVolume = workingSets(otherBlocks.flatMap((b) => b.sets)).reduce(
    (n, s) => n + setVolume(s, bodyweightOf),
    0,
  );
  const otherSummaryBits = [
    `${otherBlocks.length} 个动作`,
    `${otherSetCount} 组`,
  ];
  if (otherVolume > 0) {
    otherSummaryBits.push(
      `实际 ${Math.round(otherVolume).toLocaleString('zh-CN')} kg`,
    );
  }
  const otherSummary = otherSummaryBits.join(' · ');

  const planActionBlocks: ExerciseBlock[] = [...planBlocks, ...planNoTargetBlocks];
  const allActionsOpen =
    planActionBlocks.length > 0 &&
    planActionBlocks.every((b) => openActions.has(b.we.id));

  const toggleAction = (id: ID) => {
    setOpenActions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllActions = () => {
    setOpenActions(
      allActionsOpen ? new Set() : new Set(planActionBlocks.map((b) => b.we.id)),
    );
  };

  const allOtherOpen =
    otherBlocks.length > 0 &&
    otherBlocks.every((b) => openOtherActions.has(b.we.id));

  const toggleOtherAction = (id: ID) => {
    setOpenOtherActions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllOtherActions = () => {
    setOpenOtherActions(
      allOtherOpen ? new Set() : new Set(otherBlocks.map((b) => b.we.id)),
    );
  };

  const editSet = (
    set: SetEntry,
    we: WorkoutExercise,
    target: PlanSetTarget | null,
  ) => setEditing({ set, we, target });

  const restorePlan = async () => {
    const planId = session.planId;
    if (!planId || restoringPlan) return;
    setRestoringPlan(true);
    const restored = await restoreWorkoutPlan(planId);
    setRestoringPlan(false);
    if (restored) nav.push({ name: 'plan-detail', planId: restored.id });
  };

  return (
    <>
      <Header
        title={label?.label ?? (session.title || '训练')}
        // 还没结束的训练算不出时长。endedAt 为空时 durationMs 是 0，写「0 分钟」
        // 会让人以为自己练了 0 分钟，而不是「正在练」
        sub={
          session.status === 'in_progress'
            ? `${humanDay(session.startedAt)} · 进行中`
            : at !== null
              ? `${humanDay(session.startedAt)} · ${formatTime(at)} 开始 · ${formatDuration(durationMs)}`
              : humanDay(session.startedAt)
        }
        onTitleTap={() => setTitleEditing(true)}
        onBack={() => nav.back()}
      />

      <div className="screen">
        <div className="card">
          <StatRow>
            <Stat label="有效组数" value={working.length} unit="组" />
            <Stat
              label="总容量"
              value={volume > 0 ? Math.round(volume).toLocaleString('zh-CN') : '—'}
              unit="kg"
            />
            <Stat
              label="时长"
              value={
                session.status === 'in_progress'
                  ? '进行中'
                  : at !== null
                    ? Math.round(durationMs / 60_000)
                    : '—'
              }
              unit={session.status === 'in_progress' || at === null ? undefined : '分'}
            />
          </StatRow>
        </div>

        {hasPlan && (
          <div style={{ marginTop: 12 }}>
            <Segmented
              label="训练记录视图"
              options={[
                { value: 'plan', label: '按计划' },
                { value: 'items', label: '按项目' },
              ]}
              value={effectiveMode}
              onChange={(v) => setMode(v as 'plan' | 'items')}
            />
          </div>
        )}

        {effectiveMode === 'plan' && hasPlan && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__head">
              {/* 整块摘要都能点：收起时只留一行，展开后才出现逐动作列表 */}
              <button
                className="row row--tap"
                aria-expanded={planOpen}
                aria-label={planOpen ? '收起计划内动作' : '展开计划内动作'}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: 0,
                  border: 'none',
                  background: 'none',
                  color: 'inherit',
                  textAlign: 'left',
                }}
                onClick={() => setPlanOpen((v) => !v)}
              >
                <div className="row__main">
                  <div
                    className="card__title"
                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                  >
                    计划内动作
                    <span style={{ color: 'var(--text-faint)', fontSize: 13 }}>
                      {planOpen ? '▾' : '›'}
                    </span>
                  </div>
                  {planBlocks.length > 0 && (
                    <div
                      className="card__hint"
                      style={{ marginTop: 3, lineHeight: 1.55 }}
                    >
                      {summaryText}
                    </div>
                  )}
                </div>
              </button>

              {session.planId && sessionPlan && !sessionPlan.deletedAt && (
                <button
                  className="btn btn--ghost"
                  style={{ flexShrink: 0, minHeight: 32, fontSize: 13 }}
                  onClick={() =>
                    nav.push({ name: 'plan-detail', planId: sessionPlan.id })
                  }
                >
                  查看原计划 ›
                </button>
              )}
              {session.planId && sessionPlan?.deletedAt && (
                <button
                  className="btn btn--ghost"
                  style={{ flexShrink: 0, minHeight: 32, fontSize: 13 }}
                  disabled={restoringPlan}
                  onClick={() => void restorePlan()}
                >
                  {restoringPlan ? '恢复中…' : '恢复原计划'}
                </button>
              )}
            </div>

            {planOpen && (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    marginTop: 8,
                  }}
                >
                  <button
                    className="btn btn--ghost"
                    style={{ minHeight: 32, fontSize: 13 }}
                    onClick={toggleAllActions}
                  >
                    {allActionsOpen ? '全部收起' : '全部展开'}
                  </button>
                </div>

                {planBlocks.map(({ we, sets: weSets, metricType, progress }) => {
                  const open = openActions.has(we.id);
                  const done = progress.rows.filter((r) => r.done).length;
                  const q = qualitySummary(progress.rows.map((r) => r.quality));
                  // 热身组不占计划行，和「计划外」的组一起放在动作末尾
                  const otherSets = [
                    ...weSets.filter((s) => s.isWarmup),
                    ...progress.extraSets,
                  ].sort(bySetOrder);
                  return (
                    <div
                      key={we.id}
                      style={{
                        borderTop: '1px solid var(--border)',
                        paddingTop: 10,
                        marginTop: 10,
                      }}
                    >
                      <button
                        className="row row--tap"
                        aria-expanded={open}
                        aria-label={`${we.exerciseNameSnapshot} 明细`}
                        style={{
                          width: '100%',
                          paddingLeft: 0,
                          paddingRight: 0,
                          textAlign: 'left',
                        }}
                        onClick={() => toggleAction(we.id)}
                      >
                        <div className="row__main">
                          <div
                            className="row__title"
                            style={{
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontWeight: 650,
                            }}
                          >
                            {we.exerciseNameSnapshot}
                          </div>
                          <div className="row__sub">
                            {done}/{progress.rows.length} 组
                            {progress.achieved && (
                              <span style={{ color: 'var(--green)' }}> · 已达标</span>
                            )}
                            {' · '}质量 {qualityRateText(q)}
                          </div>
                        </div>
                        <span className="row__chevron">{open ? '▾' : '›'}</span>
                      </button>

                      {open && (
                        <div style={{ marginTop: 4 }}>
                          {we.planNote && (
                            <div
                              className="card__hint"
                              style={{ color: 'var(--gold)', marginTop: 2 }}
                            >
                              {we.planNote}
                            </div>
                          )}

                          {progress.rows.map((row) => (
                            <button
                              key={row.index}
                              className="row row--tap"
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                paddingLeft: 0,
                                paddingRight: 0,
                              }}
                              onClick={() => {
                                if (row.set) editSet(row.set, we, row.target);
                              }}
                            >
                              <span
                                style={{
                                  width: 46,
                                  flexShrink: 0,
                                  fontSize: 12.5,
                                  color: 'var(--text-faint)',
                                }}
                              >
                                第{row.index + 1}组
                              </span>
                              <div className="row__main">
                                <div style={{ fontSize: 14.5 }}>
                                  {planSetTargetText(row.target, metricType) ||
                                    '完成这一组'}
                                  {row.target.note && (
                                    <span style={{ color: 'var(--gold)' }}>
                                      {' '}
                                      · {row.target.note}
                                    </span>
                                  )}
                                </div>
                                <div
                                  style={{
                                    fontSize: 12.5,
                                    marginTop: 2,
                                    color: 'var(--text-faint)',
                                    lineHeight: 1.5,
                                  }}
                                >
                                  {row.set ? (
                                    <>
                                      实际 {planSetActualText(row.set, metricType)}
                                      {row.met === true && (
                                        <span style={{ color: 'var(--green)' }}>
                                          {' '}
                                          · ✓达标
                                        </span>
                                      )}
                                      {row.met === false && (
                                        <span style={{ color: 'var(--red)' }}>
                                          {' '}
                                          · 未达标
                                        </span>
                                      )}
                                      {row.quality === true && (
                                        <span style={{ color: 'var(--green)' }}>
                                          {' '}
                                          · 质量✓
                                        </span>
                                      )}
                                      {row.quality === false && (
                                        <span style={{ color: 'var(--red)' }}>
                                          {' '}
                                          · 质量✗
                                        </span>
                                      )}
                                      {row.quality === null && row.target.note
                                        ? ' · 质量未记录'
                                        : ''}
                                      {row.set.note ? ` · ${row.set.note}` : ''}
                                    </>
                                  ) : (
                                    '未记录'
                                  )}
                                </div>
                              </div>
                              {row.set && <span className="row__chevron">›</span>}
                            </button>
                          ))}

                          {otherSets.map((s) => (
                            <button
                              key={s.id}
                              className="row row--tap"
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                paddingLeft: 0,
                                paddingRight: 0,
                              }}
                              onClick={() => editSet(s, we, null)}
                            >
                              <span style={{ width: 46, flexShrink: 0 }} />
                              <div className="row__main">
                                <div style={{ fontSize: 14.5 }}>
                                  {planSetActualText(s, metricType)}
                                  {s.isWarmup && (
                                    <span className="badge" style={{ marginLeft: 6 }}>
                                      热身
                                    </span>
                                  )}
                                  {s.qualityMet === true && (
                                    <span
                                      className="badge badge--green"
                                      style={{ marginLeft: 6 }}
                                    >
                                      质量✓
                                    </span>
                                  )}
                                  {s.qualityMet === false && (
                                    <span className="badge" style={{ marginLeft: 6 }}>
                                      质量✗
                                    </span>
                                  )}
                                </div>
                                <div className="row__sub">自定义</div>
                              </div>
                              <span className="row__chevron">›</span>
                            </button>
                          ))}

                          <button
                            className="btn btn--ghost btn--block"
                            style={{
                              marginTop: 8,
                              color: 'var(--red)',
                              fontSize: 13,
                            }}
                            onClick={() => void removeWorkoutExercise(we.id)}
                          >
                            移除这个动作及其全部组
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {planNoTargetBlocks.map((b) => {
                  const { we, sets: weSets } = b;
                  const open = openActions.has(we.id);
                  return (
                    <div
                      key={we.id}
                      style={{
                        borderTop: '1px solid var(--border)',
                        paddingTop: 10,
                        marginTop: 10,
                      }}
                    >
                      <button
                        className="row row--tap"
                        aria-expanded={open}
                        aria-label={`${we.exerciseNameSnapshot} 明细`}
                        style={{
                          width: '100%',
                          paddingLeft: 0,
                          paddingRight: 0,
                          textAlign: 'left',
                        }}
                        onClick={() => toggleAction(we.id)}
                      >
                        <div className="row__main">
                          <div
                            className="row__title"
                            style={{
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontWeight: 650,
                            }}
                          >
                            {we.exerciseNameSnapshot}
                          </div>
                          <div className="row__sub">
                            未设目标 · {weSets.length} 组
                          </div>
                        </div>
                        <span className="row__chevron">{open ? '▾' : '›'}</span>
                      </button>

                      {open && (
                        <div style={{ marginTop: 4 }}>
                          {we.planNote && (
                            <div
                              className="card__hint"
                              style={{ color: 'var(--gold)', marginTop: 2 }}
                            >
                              {we.planNote}
                            </div>
                          )}
                          <SetRows block={b} onEdit={editSet} />
                          <button
                            className="btn btn--ghost btn--block"
                            style={{
                              marginTop: 8,
                              color: 'var(--red)',
                              fontSize: 13,
                            }}
                            onClick={() => void removeWorkoutExercise(we.id)}
                          >
                            移除这个动作及其全部组
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        )}

        {effectiveMode === 'plan' && hasPlan && otherBlocks.length > 0 && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__head">
              <button
                className="row row--tap"
                aria-expanded={otherOpen}
                aria-label={otherOpen ? '收起计划外动作' : '展开计划外动作'}
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: 0,
                  border: 'none',
                  background: 'none',
                  color: 'inherit',
                  textAlign: 'left',
                }}
                onClick={() => setOtherOpen((v) => !v)}
              >
                <div className="row__main">
                  <div
                    className="card__title"
                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                  >
                    计划外动作（{otherBlocks.length}）
                    <span style={{ color: 'var(--text-faint)', fontSize: 13 }}>
                      {otherOpen ? '▾' : '›'}
                    </span>
                  </div>
                  <div className="card__hint" style={{ marginTop: 3, lineHeight: 1.55 }}>
                    {otherSummary}
                  </div>
                </div>
              </button>
            </div>

            {otherOpen && (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    marginTop: 8,
                  }}
                >
                  <button
                    className="btn btn--ghost"
                    style={{ minHeight: 32, fontSize: 13 }}
                    onClick={toggleAllOtherActions}
                  >
                    {allOtherOpen ? '全部收起' : '全部展开'}
                  </button>
                </div>

                {otherBlocks.map((b) => {
                  const { we } = b;
                  const open = openOtherActions.has(we.id);
                  const maxWeight = Math.max(
                    0,
                    ...b.sets.filter((s) => !s.isWarmup).map((s) => s.weightKg),
                  );
                  return (
                    <div
                      key={we.id}
                      style={{
                        borderTop: '1px solid var(--border)',
                        paddingTop: 10,
                        marginTop: 10,
                      }}
                    >
                      <button
                        className="row row--tap"
                        aria-expanded={open}
                        aria-label={`${we.exerciseNameSnapshot} 明细`}
                        style={{
                          width: '100%',
                          paddingLeft: 0,
                          paddingRight: 0,
                          textAlign: 'left',
                        }}
                        onClick={() => toggleOtherAction(we.id)}
                      >
                        <div className="row__main">
                          <div
                            className="row__title"
                            style={{
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontWeight: 650,
                            }}
                          >
                            {we.exerciseNameSnapshot}
                          </div>
                          <div className="row__sub">
                            {b.sets.length} 组
                            {maxWeight > 0 ? ` · 最重 ${maxWeight}kg` : ''}
                          </div>
                        </div>
                        <span className="row__chevron">{open ? '▾' : '›'}</span>
                      </button>

                      {open && (
                        <div style={{ marginTop: 4 }}>
                          <SetRows block={b} onEdit={editSet} />
                          <button
                            className="btn btn--ghost btn--block"
                            style={{
                              marginTop: 8,
                              color: 'var(--red)',
                              fontSize: 13,
                            }}
                            onClick={() => void removeWorkoutExercise(we.id)}
                          >
                            移除这个动作及其全部组
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
          </div>
        )}

        {effectiveMode === 'plan' && hasPlan && (
          <button
            className="btn btn--dashed btn--block"
            style={{ marginTop: 4 }}
            onClick={() => setMode('items')}
          >
            按项目查看全部动作
          </button>
        )}

        {effectiveMode === 'items' &&
          blocks.map((b) => <ExerciseCard key={b.we.id} block={b} onEdit={editSet} />)}

        {staleGap !== null && lastSetAt !== null && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__hint">
              最后一组之后又挂了 {formatDuration(staleGap)} 才结束，可能是忘了点「完成」。
              按最后一组（{formatTime(lastSetAt)}）结束的话，时长是{' '}
              {formatDuration(Math.max(0, lastSetAt - session.startedAt))}。
            </div>
            <button
              className="btn btn--block"
              style={{ marginTop: 10 }}
              disabled={fixingEnd}
              onClick={() => {
                setFixingEnd(true);
                void updateSession(session.id, { endedAt: lastSetAt }).finally(() =>
                  setFixingEnd(false),
                );
              }}
            >
              按最后一组结束时间修正
            </button>
          </div>
        )}

        {session.notes && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__hint" style={{ marginBottom: 6 }}>
              备注
            </div>
            <div style={{ fontSize: 15.5, lineHeight: 1.6 }}>{session.notes}</div>
          </div>
        )}

        <button
          className="btn btn--danger btn--block"
          style={{ marginTop: 24 }}
          onClick={() => setConfirmDelete(true)}
        >
          删除这次训练
        </button>
      </div>

      {editing && (
        <SetEditor
          // 理由同记录页：草稿只在挂载时取一次，换一组靠 key 重挂载
          key={editing.set.id}
          metricType={
            exerciseById.get(editing.set.exerciseId)?.metricType ?? 'weight_reps'
          }
          equipment={exerciseById.get(editing.set.exerciseId)?.equipment ?? 'barbell'}
          draft={draftFromSet(editing.set)}
          title="修改这一组"
          // 计划行带上目标；没有计划目标的组也能补质量开关和本组备注
          planTarget={editing.target ?? undefined}
          onSave={(d) => void updateSet(editing.set.id, parseDraft(d))}
          onDelete={() => void deleteSet(editing.set.id)}
          onClose={() => setEditing(null)}
        />
      )}

      {titleEditing && (
        <SessionTitleSheet
          sessionId={sessionId}
          title={session.title ?? ''}
          onClose={() => setTitleEditing(false)}
        />
      )}

      {confirmDelete && (
        <ConfirmSheet
          title="删除这次训练"
          message="这次训练及其全部组都会被删除。删除是永久性的，无法撤销。"
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteSession(sessionId);
            nav.goHome();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
