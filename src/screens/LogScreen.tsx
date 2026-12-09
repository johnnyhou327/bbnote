import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import {
  addSet,
  addWorkoutExercise,
  deleteSet,
  discardSession,
  finishSession,
  markGoalAchievements,
  removeWorkoutExercise,
  updateSession,
  updateSet,
} from '../db/repo';
import { announceAchievements } from '../lib/achievementBanner';
import type { Exercise, ID, SetEntry, WorkoutExercise } from '../db/types';
import { Header, Sheet, ConfirmSheet, Empty } from '../components/ui';
import { ExercisePicker } from '../components/ExercisePicker';
import { SetEditor, draftFromSet, parseDraft, type SetDraft } from '../components/SetEditor';
import {
  useAllSets,
  useBodyMetrics,
  useExercises,
  useSession,
  useSettings,
} from '../hooks/useData';
import { useNow } from '../hooks/useNow';
import { useWakeLock } from '../hooks/useWakeLock';
import { useNav } from '../nav';
import { formatClock, formatDuration, formatTime } from '../lib/date';
import {
  bodyweightEstimateWarning,
  bodyweightLookup,
  bySetOrder,
  computeRecord,
  detectPR,
  estimate1RM,
  planProgress,
  roundTo,
  setVolume,
} from '../lib/calc';
import { isNative } from '../lib/platform';

/** 休息结束的提示音。iOS 上 navigator.vibrate 不可用，声音是唯一能穿透耳机/嘈杂环境的通道 */
function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    osc.type = 'sine';
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
    window.setTimeout(() => void ctx.close(), 600);
  } catch {
    // 浏览器策略可能不允许无用户手势播放，静默失败
  }
}

function RestTimer({ endsAt, onDismiss }: { endsAt: number; onDismiss: () => void }) {
  const now = useNow(500);
  const remaining = Math.max(0, Math.ceil((endsAt - now) / 1000));
  const total = useRef(endsAt - now).current;
  const done = remaining <= 0;
  const firedRef = useRef(false);

  useEffect(() => {
    if (done && !firedRef.current) {
      firedRef.current = true;
      beep();
    }
  }, [done]);

  const pct = total > 0 ? Math.max(0, Math.min(1, remaining / (total / 1000))) : 0;

  return (
    <div
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 'calc(var(--safe-bottom) + 8px)',
        padding: '0 14px',
        zIndex: 50,
      }}
    >
      <div
        className="card"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          boxShadow: '0 10px 32px var(--scrim)',
          borderColor: done ? 'var(--green)' : 'var(--border-strong)',
          padding: '10px 14px',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13.5, color: done ? 'var(--green)' : 'var(--text-dim)', fontWeight: 600 }}>
            {done ? '休息结束，可以下一组了' : '组间休息'}
          </div>
          <div
            className="num"
            style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', marginTop: 1 }}
          >
            {formatClock(remaining)}
          </div>
          <div
            style={{
              height: 3,
              background: 'var(--surface-3)',
              borderRadius: 2,
              marginTop: 6,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${pct * 100}%`,
                background: done ? 'var(--green)' : 'var(--accent)',
                transition: 'width 0.5s linear',
              }}
            />
          </div>
        </div>
        <button className="btn" onClick={onDismiss} style={{ minHeight: 44 }}>
          {done ? '知道了' : '跳过'}
        </button>
      </div>
    </div>
  );
}

export function LogScreen({ sessionId }: { sessionId: ID }) {
  const nav = useNav();
  const session = useSession(sessionId);
  const allSets = useAllSets();
  const exercises = useExercises(true);
  const settings = useSettings();
  const metrics = useBodyMetrics() ?? [];
  const now = useNow(20_000);

  useWakeLock(true);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [editing, setEditing] = useState<{ set: SetEntry; we: WorkoutExercise } | null>(null);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [restEndsAt, setRestEndsAt] = useState<number | null>(null);
  const [prToast, setPrToast] = useState<string | null>(null);
  const [newSetId, setNewSetId] = useState<string | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const workoutExercises = useLiveQuery(async () => {
    const list = await db.workoutExercises.where('sessionId').equals(sessionId).toArray();
    return list.filter((w) => !w.deletedAt).sort((a, b) => a.order - b.order);
  }, [sessionId]);

  const setsByWe = useMemo(() => {
    const map = new Map<string, SetEntry[]>();
    for (const s of allSets ?? []) {
      if (s.sessionId !== sessionId) continue;
      const arr = map.get(s.workoutExerciseId) ?? [];
      arr.push(s);
      map.set(s.workoutExerciseId, arr);
    }
    // 用 bySetOrder 而不是就地比 completedAt：同一毫秒内记下的两组只比完成时间
    // 会排出随机顺序（主键是随机 UUID）。历史页那一份列表走的是同一个比较器，
    // 同一份数据走哪个入口拿到的顺序都该是一样的
    for (const arr of map.values()) {
      arr.sort(bySetOrder);
    }
    return map;
  }, [allSets, sessionId]);

  const historyByExercise = useMemo(() => {
    const map = new Map<string, SetEntry[]>();
    for (const s of allSets ?? []) {
      const arr = map.get(s.exerciseId) ?? [];
      arr.push(s);
      map.set(s.exerciseId, arr);
    }
    // 同 setsByWe：同一毫秒的两组要靠组序收口，否则 history 的顺序也是随机的
    for (const arr of map.values()) {
      arr.sort(bySetOrder);
    }
    return map;
  }, [allSets]);

  const exerciseById = useMemo(() => {
    const m = new Map<string, Exercise>();
    for (const e of exercises ?? []) m.set(e.id, e);
    return m;
  }, [exercises]);

  const totalSets = [...setsByWe.values()].reduce((n, arr) => n + arr.length, 0);
  /**
   * 除去热身组的组数。顶栏和结束确认里报的都得是它 —— 这个数要和历史里的
   * 「有效组数」、进步里的「本周组数」对得上。报总数的话，记完 4 组回头在
   * 历史里看到 3 组，会以为丢了一组。
   */
  const workingTotal = [...setsByWe.values()].reduce(
    (n, arr) => n + arr.filter((s) => !s.isWarmup).length,
    0,
  );
  const warmupTotal = totalSets - workingTotal;
  // 引体、反手引体、双杠臂屈伸、倒立撑按训练当时的体重计入容量；
  // 其余自重动作只算组数
  const bodyweightOf = bodyweightLookup(metrics);
  const sessionSets = [...setsByWe.values()].flat();
  const totalVolumeKg = sessionSets
    .filter((s) => !s.isWarmup)
    .reduce((sum, s) => sum + setVolume(s, bodyweightOf), 0);
  const bodyweightWarning = bodyweightEstimateWarning(sessionSets, metrics);

  // PR 提示两秒后自动消失，不挡住后续操作
  useEffect(() => {
    if (!prToast) return;
    const id = window.setTimeout(() => setPrToast(null), 2600);
    return () => window.clearTimeout(id);
  }, [prToast]);

  const checkPR = (candidate: SetEntry, exerciseId: ID) => {
    const verdict = detectPR(candidate, historyByExercise.get(exerciseId) ?? []);
    if (verdict.isWeightPR) {
      setPrToast(
        `🏆 新纪录！${candidate.weightKg}kg × ${candidate.reps}` +
          // 同重量多做一次也算重量 PB（见 calc.ts 的排序键），那时候不能说「超过
          // 之前的 100kg」—— 重量根本没超过，超过的是次数
          (candidate.weightKg > verdict.prevMaxWeight
            ? `，超过之前的 ${verdict.prevMaxWeight}kg`
            : ''),
      );
    } else if (verdict.isStrengthPR) {
      // 13 次以上的组没有可展示的估算 1RM（公式在那里失真），这时报喜不报数
      const e = estimate1RM(candidate.weightKg, candidate.reps);
      setPrToast(
        e !== null ? `📈 力量新高！估算 1RM 达到 ${roundTo(e)}kg` : '📈 力量新高！',
      );
    }
    return verdict;
  };

  const handleAddSet = async (we: WorkoutExercise) => {
    const existing = setsByWe.get(we.id) ?? [];
    const last = existing[existing.length - 1];
    const lastHistory = (historyByExercise.get(we.exerciseId) ?? []).at(-1);
    // 优先复制本组前一组的参数；没有就取该动作上次训练的最后一组。
    // 健身房里多数组是重复上一组，不该让人重新敲两个数字
    const source = last ?? lastHistory;

    const created = await addSet({
      workoutExerciseId: we.id,
      sessionId,
      exerciseId: we.exerciseId,
      weightKg: source?.weightKg ?? 0,
      reps: source?.reps ?? 0,
      durationSec: source?.durationSec ?? null,
      rir: source?.rir ?? null,
      isWarmup: false,
    });

    setNewSetId(created.id);
    checkPR(created, we.exerciseId);
    // 训练目标（最大重量 / 1RM / 周容量）可能被这一组推过线
    announceAchievements(await markGoalAchievements());

    const secs = settings?.defaultRestSec ?? 90;
    if (secs > 0) setRestEndsAt(Date.now() + secs * 1000);
  };

  const handleSaveEdit = async (set: SetEntry, we: WorkoutExercise, draft: SetDraft) => {
    const parsed = parseDraft(draft);
    await updateSet(set.id, parsed);
    checkPR({ ...set, ...parsed }, we.exerciseId);
    announceAchievements(await markGoalAchievements());
  };

  const handleAddExercise = async (exerciseId: ID) => {
    await addWorkoutExercise(sessionId, exerciseId);
  };

  if (!session) {
    return (
      <>
        <Header title="训练" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这次训练" body="它可能已经被删除了" />
        </div>
      </>
    );
  }

  const existingIds = (workoutExercises ?? []).map((w) => w.exerciseId);

  return (
    <>
      <Header
        title={session.title || '训练中'}
        onTitleTap={() => {
          setTitleDraft(session.title ?? '');
          setTitleEditing(true);
        }}
        sub={`${formatTime(session.startedAt)} 开始 · ${formatDuration(now - session.startedAt)} · ${workingTotal} 组`}
        onBack={() => nav.back()}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            onClick={() => setConfirmFinish(true)}
          >
            完成
          </button>
        }
      />

      <div className="screen">
        {(workoutExercises ?? []).length === 0 && (
          <Empty
            icon="barbell"
            title="还没有动作"
            body="添加今天要练的第一个动作"
            action={
              <button className="btn btn--primary" onClick={() => setPickerOpen(true)}>
                ＋ 添加动作
              </button>
            }
          />
        )}

        {(workoutExercises ?? []).map((we) => {
          const sets = setsByWe.get(we.id) ?? [];
          const history = historyByExercise.get(we.exerciseId) ?? [];
          const record = computeRecord(history);
          // 上次训练（不含今天这次）的组，作为「上次 60×8」的提示来源
          const prevSessionSets = history.filter((s) => s.sessionId !== sessionId && !s.isWarmup);
          const lastTimeSummary = prevSessionSets.slice(-3);
          const plan = planProgress(
            {
              targetSets: we.targetSets,
              targetReps: we.targetReps,
              targetWeightKg: we.targetWeightKg,
              targetRir: we.targetRir,
            },
            sets,
            bodyweightOf,
          );
          const targetParts: string[] = [];
          if (we.targetSets != null && we.targetReps != null) {
            targetParts.push(`${we.targetSets}×${we.targetReps}`);
          } else if (we.targetSets != null) {
            targetParts.push(`${we.targetSets} 组`);
          } else if (we.targetReps != null) {
            targetParts.push(`${we.targetReps} 次`);
          }
          if (we.targetWeightKg != null) targetParts.push(`@${we.targetWeightKg}kg`);

          return (
            <div className="card" key={we.id} style={{ marginBottom: 12 }}>
              <div className="card__head" style={{ marginBottom: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div
                    className="card__title"
                    style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}
                  >
                    {we.exerciseNameSnapshot}
                    {record.maxWeight > 0 && (
                      <span className="badge badge--pr">PB {record.maxWeight}kg</span>
                    )}
                  </div>
                  {lastTimeSummary.length > 0 && (
                    <div className="card__hint" style={{ marginTop: 3 }}>
                      上次{' '}
                      {lastTimeSummary
                        .map((s) => `${s.weightKg > 0 ? `${s.weightKg}kg×` : ''}${s.reps}`)
                        .join('、')}
                    </div>
                  )}
                  {plan.hasTarget && (
                    <div
                      className="card__hint"
                      style={{
                        marginTop: 3,
                        color: plan.achieved ? 'var(--green)' : 'var(--gold)',
                        fontWeight: 600,
                      }}
                    >
                      {plan.achieved ? '✓ 已达标 · ' : ''}
                      目标 {targetParts.join(' ')} ·{' '}
                      {we.targetSets != null
                        ? `达标 ${plan.doneSets}/${we.targetSets} 组`
                        : `已做 ${plan.doneSets} 组`}
                    </div>
                  )}
                  {!plan.hasTarget && we.planNote && (
                    <div className="card__hint" style={{ marginTop: 3 }}>
                      {we.planNote}
                    </div>
                  )}
                </div>
                <button
                  className="btn btn--ghost"
                  style={{ minHeight: 36, color: 'var(--text-faint)', padding: '0 8px' }}
                  onClick={() => void removeWorkoutExercise(we.id)}
                  aria-label="移除动作"
                >
                  ✕
                </button>
              </div>

              {sets.map((s, i) => {
                const verdict = detectPR(s, history);
                const isNew = s.id === newSetId;
                return (
                  <button
                    key={s.id}
                    className="row row--tap"
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      paddingLeft: 0,
                      paddingRight: 0,
                      background: isNew ? 'var(--surface-2)' : undefined,
                      borderRadius: isNew ? 8 : undefined,
                    }}
                    onClick={() => setEditing({ set: s, we })}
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
                        style={{ fontSize: 16, fontWeight: 650, display: 'flex', alignItems: 'center', gap: 6 }}
                      >
                        {s.isWarmup && <span className="badge">热身</span>}
                        <span>
                          {s.weightKg > 0 ? `${s.weightKg}kg × ${s.reps}` : `${s.reps} 次`}
                        </span>
                        {!s.weightKg && s.durationSec ? <span>{s.durationSec} 秒</span> : null}
                        {s.weightKg > 0 && s.durationSec ? (
                          <span style={{ color: 'var(--text-dim)' }}>{s.durationSec}秒</span>
                        ) : null}
                        {/* 两个徽标各说各的：重量 PB 是「举起了没用过的重量」，力量 PB
                            是「估算 1RM 最高」。一组可以只占其一 —— 120kg×1 是重量 PB
                            但不是力量 PB（如果历史上有 110kg×3 的话），两个都要显示 */}
                        {verdict.isWeightPR && <span className="badge badge--pr">🏆 重量PB</span>}
                        {verdict.isStrengthPR && (
                          <span className="badge badge--green">📈 力量PB</span>
                        )}
                      </div>
                    </div>
                    {s.rir !== null && s.rir !== undefined && (
                      <span className="badge">RIR {s.rir}</span>
                    )}
                    <span className="row__chevron">›</span>
                  </button>
                );
              })}

              <button
                className="btn btn--dashed btn--block"
                style={{ marginTop: sets.length > 0 ? 10 : 0 }}
                onClick={() => void handleAddSet(we)}
              >
                ＋ 添加一组
                {sets.length > 0 && (
                  <span style={{ color: 'var(--text-faint)', fontWeight: 400 }}>
                    （复制上一组）
                  </span>
                )}
              </button>
            </div>
          );
        })}

        {(workoutExercises ?? []).length > 0 && (
          <button
            className="btn btn--block"
            style={{ marginTop: 4 }}
            onClick={() => setPickerOpen(true)}
          >
            ＋ 添加动作
          </button>
        )}

        <button
          className="btn btn--danger btn--block"
          style={{ marginTop: 20 }}
          onClick={() => setConfirmDiscard(true)}
        >
          放弃这次训练
        </button>

        <div
          style={{
            marginTop: 16,
            fontSize: 12.5,
            color: 'var(--text-faint)',
            lineHeight: 1.6,
            textAlign: 'center',
          }}
        >
          记录会实时保存。即使 iPhone 锁屏或{isNative() ? ' app 被切到后台' : ' Safari 被关闭'}，数据也不会丢，
          <br />
          重新打开应用会提示你继续。
          {totalVolumeKg > 0 && (
            <>
              <br />
              本次总容量 {Math.round(totalVolumeKg).toLocaleString('zh-CN')} kg
            </>
          )}
          {bodyweightWarning && (
            <>
              <br />
              {bodyweightWarning}
            </>
          )}
        </div>
      </div>

      {restEndsAt !== null && (
        <RestTimer endsAt={restEndsAt} onDismiss={() => setRestEndsAt(null)} />
      )}

      {prToast && (
        <div
          style={{
            position: 'fixed',
            left: '50%',
            transform: 'translateX(-50%)',
            top: 'calc(var(--safe-top) + 66px)',
            background: 'var(--gold)',
            color: 'var(--gold-ink)',
            padding: '11px 18px',
            borderRadius: 999,
            fontSize: 15.5,
            fontWeight: 700,
            zIndex: 200,
            boxShadow: '0 8px 28px var(--scrim)',
            whiteSpace: 'nowrap',
            maxWidth: '92vw',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {prToast}
        </div>
      )}

      {pickerOpen && (
        <ExercisePicker
          excludeIds={existingIds}
          onPick={(id) => void handleAddExercise(id)}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {editing && (
        <SetEditor
          // 换一组编辑时按 id 重挂载，草稿才会重新取。不要靠组件内部同步
          // draft —— 父页面每次重渲染都会现造一个 draft 对象，那样会把
          // 正在输入的数字冲回旧值
          key={editing.set.id}
          metricType={exerciseById.get(editing.we.exerciseId)?.metricType ?? 'weight_reps'}
          equipment={exerciseById.get(editing.we.exerciseId)?.equipment ?? 'barbell'}
          draft={draftFromSet(editing.set)}
          title={editing.we.exerciseNameSnapshot}
          onSave={(d) => void handleSaveEdit(editing.set, editing.we, d)}
          onDelete={() => void deleteSet(editing.set.id)}
          onClose={() => setEditing(null)}
        />
      )}

      {confirmFinish && (
        <ConfirmSheet
          title="完成这次训练"
          message={
            totalSets === 0
              ? '这次训练一组都还没记录，确定要结束吗？'
              : `本次共记录 ${workingTotal} 组${
                  warmupTotal > 0 ? `（另有 ${warmupTotal} 组热身不计入）` : ''
                }。结束后仍可在「历史」里查看和修改。`
          }
          confirmLabel="完成"
          onConfirm={() => {
            void finishSession(sessionId);
            nav.goHome();
          }}
          onClose={() => setConfirmFinish(false)}
        />
      )}

      {confirmDiscard && (
        <ConfirmSheet
          title="放弃这次训练"
          message="这次训练将被标记为已放弃，不会出现在历史记录里。此操作无法撤销。"
          confirmLabel="放弃"
          danger
          onConfirm={() => {
            void discardSession(sessionId);
            nav.goHome();
          }}
          onClose={() => setConfirmDiscard(false)}
        />
      )}

      {titleEditing && (
        <Sheet
          title="训练名称"
          onClose={() => setTitleEditing(false)}
          footer={
            <button
              className="btn btn--primary btn--block"
              onClick={() => {
                void updateSession(sessionId, { title: titleDraft.trim() || undefined });
                setTitleEditing(false);
              }}
            >
              保存
            </button>
          }
        >
          <input
            className="input"
            value={titleDraft}
            onChange={(e) => setTitleDraft(e.target.value)}
            placeholder="例如：腿日 A"
            autoFocus
          />
        </Sheet>
      )}
    </>
  );
}
