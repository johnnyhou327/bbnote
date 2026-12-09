import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createWorkoutPlan,
  deleteWorkoutPlan,
  purgeWorkoutPlan,
  restoreWorkoutPlan,
  startSessionFromPlan,
  updateWorkoutPlan,
} from '../db/repo';
import type {
  ID,
  PlanItem,
  PlanRole,
  PlanSetTarget,
  WorkoutPlan,
} from '../db/types';
import { ExercisePicker } from '../components/ExercisePicker';
import { ChipGroup, ConfirmSheet, Empty, Header } from '../components/ui';
import {
  useDeletedWorkoutPlans,
  useExercises,
  useWorkoutPlan,
  useWorkoutPlans,
} from '../hooks/useData';
import { humanDay, todayStr } from '../lib/date';
import { planTargetsOfItem, planTargetsText } from '../lib/planTargets';
import { useNav } from '../nav';

const ROLE_LABEL: Record<PlanRole, string> = {
  warmup: '热身',
  session: '正式',
};

/** 计划条目的一眼摘要。「3 组 · 100kg × 5」/「3 组：100、100、95」 */
function targetText(item: PlanItem): string {
  const targets = planTargetsOfItem(item);
  return targets ? planTargetsText(targets) : '';
}

function planSummary(plan: WorkoutPlan): string {
  const items = plan.items;
  const targets = items.map(targetText).filter(Boolean);
  const detail = targets.length > 0 ? targets.slice(0, 3).join('、') : '只加载动作，不设目标';
  const more = targets.length > 3 ? ` 等 ${targets.length} 项` : '';
  return `${items.length} 个动作 · ${detail}${more}`;
}

export function PlansScreen() {
  const nav = useNav();
  // 已完成也要列出来：单次计划一开始就变 done，不列的话「当时要求每组做什么」
  // 在库里就再也找不到了（用户 1.16 实练后的反馈）
  const plans = useWorkoutPlans(true) ?? [];
  // 软删除的计划还在库里。给一个「最近删除」，误删不用重新录入
  const deleted = useDeletedWorkoutPlans() ?? [];
  const [startingId, setStartingId] = useState<ID | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<WorkoutPlan | null>(null);

  const planned = plans.filter((p) => p.status === 'planned');
  const templates = plans.filter((p) => p.status === 'template');
  const done = plans.filter((p) => p.status === 'done');

  const start = async (plan: WorkoutPlan) => {
    if (startingId) return;
    setStartingId(plan.id);
    const result = await startSessionFromPlan(plan.id);
    setStartingId(null);
    if (!result) return;
    nav.replace({ name: 'log', sessionId: result.session.id });
  };

  const renderCard = (plan: WorkoutPlan) => (
    <div className="card" key={plan.id} style={{ marginBottom: 12 }}>
      <div className="card__head">
        <div style={{ minWidth: 0 }}>
          <div className="card__title" style={{ display: 'flex', gap: 7, alignItems: 'center' }}>
            {plan.title}
            <span className={`badge ${plan.role === 'warmup' ? '' : 'badge--accent'}`}>
              {ROLE_LABEL[plan.role]}
            </span>
          </div>
          <div className="card__hint" style={{ marginTop: 3 }}>
            {plan.status === 'planned' && plan.scheduledFor
              ? `${humanDay(plan.scheduledFor)} · `
              : ''}
            {planSummary(plan)}
          </div>
          {plan.notes && (
            <div className="card__hint" style={{ marginTop: 3 }}>
              {plan.notes}
            </div>
          )}
        </div>
      </div>
      <div className="btn-row" style={{ marginTop: 10 }}>
        {plan.status === 'done' ? (
          <>
            <button
              className="btn btn--block"
              onClick={() => nav.push({ name: 'plan-detail', planId: plan.id })}
            >
              查看
            </button>
            {plan.usedSessionId && (
              <button
                className="btn btn--primary btn--block"
                onClick={() =>
                  nav.push({ name: 'session', sessionId: plan.usedSessionId as ID })
                }
              >
                看训练
              </button>
            )}
          </>
        ) : (
          <>
            <button
              className="btn btn--block"
              onClick={() => nav.push({ name: 'plan-detail', planId: plan.id })}
            >
              查看
            </button>
            <button
              className="btn btn--block"
              onClick={() => nav.push({ name: 'plan-edit', planId: plan.id })}
            >
              编辑
            </button>
            <button
              className="btn btn--primary btn--block"
              disabled={startingId !== null}
              onClick={() => void start(plan)}
            >
              开始
            </button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      <Header
        title="训练计划"
        sub={
          plans.length > 0
            ? `${planned.length} 个待执行 · ${templates.length} 个模板${
                done.length > 0 ? ` · ${done.length} 个已完成` : ''
              }`
            : '把常练的流程存下来'
        }
        onBack={() => nav.back()}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            onClick={() => nav.push({ name: 'plan-edit', template: false })}
          >
            ＋ 新计划
          </button>
        }
      />

      <div className="screen">
        {plans.length === 0 && deleted.length === 0 && (
          <Empty
            icon="list"
            title="还没有训练计划"
            body="把热身或正式训练的动作与目标存成模板，下次一点就开始。也可以让 AI 帮你设计一份。"
            action={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button
                  className="btn btn--primary btn--lg btn--block"
                  onClick={() => nav.push({ name: 'plan-edit', template: true })}
                >
                  ＋ 新建模板
                </button>
                <button
                  className="btn btn--block"
                  onClick={() => nav.push({ name: 'plan-edit', template: false })}
                >
                  ＋ 新建计划
                </button>
              </div>
            }
          />
        )}

        {plans.length === 0 && deleted.length > 0 && (
          <div className="card">
            <div className="card__hint">
              没有可用的计划。下面「最近删除」里有 {deleted.length} 份可以恢复。
            </div>
          </div>
        )}

        {planned.length > 0 && (
          <>
            <div className="section-label">待执行</div>
            {planned.map(renderCard)}
          </>
        )}

        {templates.length > 0 && (
          <>
            <div className="section-label">模板</div>
            {templates.map(renderCard)}
          </>
        )}

        {done.length > 0 && (
          <>
            <div className="section-label">已完成</div>
            {done.map(renderCard)}
          </>
        )}

        {deleted.length > 0 && (
          <>
            <div className="section-label">最近删除</div>
            {deleted.map((plan) => (
              <div className="card" key={plan.id} style={{ marginBottom: 12 }}>
                <div className="card__head">
                  <div style={{ minWidth: 0 }}>
                    <div className="card__title">{plan.title}</div>
                    <div className="card__hint" style={{ marginTop: 3 }}>
                      {plan.deletedAt != null ? `${humanDay(plan.deletedAt)}删除 · ` : ''}
                      {plan.items.length} 个动作
                    </div>
                  </div>
                </div>
                <div className="btn-row" style={{ marginTop: 10 }}>
                  <button
                    className="btn btn--block"
                    onClick={() => void restoreWorkoutPlan(plan.id)}
                  >
                    恢复
                  </button>
                  <button
                    className="btn btn--danger btn--block"
                    onClick={() => setPurgeTarget(plan)}
                  >
                    彻底删除
                  </button>
                </div>
              </div>
            ))}
          </>
        )}

        {(plans.length > 0 || deleted.length > 0) && (
          <button
            className="btn btn--dashed btn--block"
            style={{ marginTop: 4 }}
            onClick={() => nav.push({ name: 'plan-edit', template: true })}
          >
            ＋ 新建模板
          </button>
        )}

        {plans.length > 0 && (
          <div
            style={{
              marginTop: 16,
              fontSize: 12.5,
              color: 'var(--text-faint)',
              lineHeight: 1.6,
              textAlign: 'center',
            }}
          >
            模板可以反复使用；单次计划开始一次后进「已完成」，明细随时能回看。
            <br />
            计划只提示目标，不限制你实际怎么练。
          </div>
        )}
      </div>

      {purgeTarget && (
        <ConfirmSheet
          title="彻底删除计划"
          message={`「${purgeTarget.title}」将从本机永久删除，无法恢复。已经用它开始过的训练不受影响，动作和目标都已经留在那次训练里。`}
          confirmLabel="彻底删除"
          danger
          onConfirm={() => {
            const target = purgeTarget;
            setPurgeTarget(null);
            void purgeWorkoutPlan(target.id);
          }}
          onClose={() => setPurgeTarget(null)}
        />
      )}
    </>
  );
}

function numberOrNull(value: string): number | null {
  if (!value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 重量 0 是合法的（自重动作），不能和次数用同一个 >0 校验 */
function nonNegativeOrNull(value: string): number | null {
  if (!value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * 编辑器里的初始行。运行时空计划不该把「只有次数目标、没有组数」铺成 1 行
 * （会让只做一组就显示达标），但用户打开编辑器时得看到那个次数 ——
 * 这里补一行，保存后它自然变成明确的 1 组目标。
 */
function targetsForEditor(item: PlanItem): PlanSetTarget[] | null {
  const targets = planTargetsOfItem(item);
  if (targets) return targets;
  if (item.targetReps != null || item.targetWeightKg != null || item.targetRir != null) {
    const row: PlanSetTarget = {};
    if (item.targetReps != null) row.reps = item.targetReps;
    if (item.targetWeightKg != null) row.weightKg = item.targetWeightKg;
    if (item.targetRir != null) row.rir = item.targetRir;
    return [row];
  }
  return null;
}

export function PlanEditorScreen({ planId, template }: { planId: ID | undefined; template: boolean | undefined }) {
  const nav = useNav();
  const existing = useWorkoutPlan(planId);
  const exercises = useExercises(true);

  const [title, setTitle] = useState('');
  const [role, setRole] = useState<PlanRole>('session');
  const [status, setStatus] = useState<'template' | 'planned'>(
    template === true ? 'template' : 'planned',
  );
  const [scheduledFor, setScheduledFor] = useState<string>(todayStr());
  const [items, setItems] = useState<PlanItem[]>([]);
  const [notes, setNotes] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const initializedRef = useRef<ID | 'new' | null>(null);

  // 只灌一次。useLiveQuery 在保存后还会再推一次新数据，每次覆盖的话
  // 用户正在输入的备注会被自己刚保存的旧值顶掉（也丢光标）
  useEffect(() => {
    if (planId !== undefined) {
      if (!existing || initializedRef.current === existing.id) return;
      initializedRef.current = existing.id;
      setTitle(existing.title);
      setRole(existing.role);
      setStatus(existing.status === 'template' ? 'template' : 'planned');
      setScheduledFor(existing.scheduledFor ?? todayStr());
      // 旧计划只有单值目标，进编辑器时铺成逐组行；之后保存就落成 targets
      setItems(
        existing.items.map((it) => {
          const targets = targetsForEditor(it);
          return {
            exerciseId: it.exerciseId,
            exerciseName: it.exerciseName,
            ...(targets ? { targets: targets.map((t) => ({ ...t })) } : {}),
            ...(it.note ? { note: it.note } : {}),
          };
        }),
      );
      setNotes(existing.notes ?? '');
      return;
    }
    if (initializedRef.current === null) {
      initializedRef.current = 'new';
      setTitle(template === true ? '热身模板' : '训练计划');
      setRole(template === true ? 'warmup' : 'session');
    }
  }, [existing, planId, template]);

  const byId = useMemo(() => new Map((exercises ?? []).map((e) => [e.id, e])), [exercises]);
  const aliveItems = items.filter((it) => byId.has(it.exerciseId));

  const updateItem = (index: number, patch: Partial<PlanItem>) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, ...patch } : it)));
  };

  const updateTarget = (
    itemIndex: number,
    rowIndex: number,
    patch: Partial<PlanSetTarget>,
  ) => {
    setItems((prev) =>
      prev.map((it, i) =>
        i === itemIndex
          ? {
              ...it,
              targets: (it.targets ?? []).map((t, j) =>
                j === rowIndex ? { ...t, ...patch } : t,
              ),
            }
          : it,
      ),
    );
  };

  const addTargetRow = (itemIndex: number) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== itemIndex) return it;
        const rows = it.targets ?? [];
        const last = rows[rows.length - 1];
        return { ...it, targets: [...rows, last ? { ...last } : {}] };
      }),
    );
  };

  const removeTargetRow = (itemIndex: number, rowIndex: number) => {
    setItems((prev) =>
      prev.map((it, i) =>
        i === itemIndex
          ? { ...it, targets: (it.targets ?? []).filter((_, j) => j !== rowIndex) }
          : it,
      ),
    );
  };

  /** 把第 1 组的数值抄到其余各组；每行自己的备注/RIR 保留 */
  const applyFirstRowToAll = (itemIndex: number) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== itemIndex) return it;
        const rows = it.targets ?? [];
        const first = rows[0];
        if (!first) return it;
        return {
          ...it,
          targets: rows.map((r) => {
            const next: PlanSetTarget = { ...r };
            // exactOptionalPropertyTypes：没填的字段要删键，不能写 undefined
            if (first.reps !== undefined) next.reps = first.reps;
            else delete next.reps;
            if (first.weightKg !== undefined) next.weightKg = first.weightKg;
            else delete next.weightKg;
            if (first.durationSec !== undefined) next.durationSec = first.durationSec;
            else delete next.durationSec;
            return next;
          }),
        };
      }),
    );
  };

  const toggleExercise = (id: ID) => {
    setItems((prev) => {
      if (prev.some((it) => it.exerciseId === id)) {
        return prev.filter((it) => it.exerciseId !== id);
      }
      const e = byId.get(id);
      if (!e) return prev;
      return [...prev, { exerciseId: e.id, exerciseName: e.name }];
    });
  };

  const save = async () => {
    if (busy) return;
    const titleText = title.trim() || (status === 'template' ? '未命名模板' : '未命名计划');
    const cleanItems: PlanItem[] = aliveItems.map((it) => {
      const name = it.exerciseName || byId.get(it.exerciseId)?.name || '';
      const rows = it.targets ?? [];
      const item: PlanItem = { exerciseId: it.exerciseId, exerciseName: name };
      // 只写 targets；标量由 repo 的 normalizePlanItem 从行派生。
      // 行被全删时不能留下旧的 targetSets 等字段，否则「没目标」会变回老目标
      if (rows.length > 0) item.targets = rows;
      if (it.note?.trim()) item.note = it.note.trim();
      return item;
    });
    setBusy(true);
    if (planId !== undefined && existing) {
      await updateWorkoutPlan(planId, {
        title: titleText,
        role,
        status,
        scheduledFor: status === 'planned' ? scheduledFor || null : null,
        items: cleanItems,
        notes: notes.trim() || null,
      });
    } else {
      await createWorkoutPlan({
        title: titleText,
        role,
        status,
        scheduledFor: status === 'planned' ? scheduledFor || null : null,
        items: cleanItems,
        notes: notes.trim() || undefined,
      });
    }
    setBusy(false);
    nav.back();
  };

  if (planId !== undefined && existing === undefined) {
    return (
      <>
        <Header title="编辑计划" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这份计划" body="它可能已经被删除了" />
        </div>
      </>
    );
  }

  return (
    <>
      <Header
        title={planId === undefined ? '新建计划' : '编辑计划'}
        sub={`${aliveItems.length} 个动作`}
        onBack={() => nav.back()}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            disabled={busy}
            onClick={() => void save()}
          >
            保存
          </button>
        }
      />

      <div className="screen">
        <div className="section-label">名称</div>
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="例如：腿日 A / 训练前热身"
          aria-label="计划名称"
          autoComplete="off"
          style={{ marginBottom: 18 }}
        />

        <ChipGroup
          label="用途"
          options={['session', 'warmup'] satisfies PlanRole[]}
          value={role}
          onChange={setRole}
          labels={ROLE_LABEL}
        />
        <ChipGroup
          label="形态"
          options={['planned', 'template'] satisfies ('template' | 'planned')[]}
          value={status}
          onChange={setStatus}
          labels={{ planned: '单次计划', template: '可复用模板' }}
          hint={
            status === 'planned'
              ? '开始一次后标记为已完成，不会留在计划库里反复出现。'
              : '可以反复加载到任意一次训练。'
          }
        />

        {status === 'planned' && (
          <>
            <div className="section-label">日期</div>
            <input
              className="input"
              type="date"
              value={scheduledFor}
              onChange={(e) => setScheduledFor(e.target.value)}
              style={{ marginBottom: 18 }}
            />
          </>
        )}

        <div className="section-label">动作与目标（{aliveItems.length}）</div>
        {aliveItems.length === 0 && (
          <div className="card">
            <div className="card__hint">
              还没有动作。目标可以只填组数、次数或重量中的一部分，没填的项不做检查。
            </div>
          </div>
        )}

        {aliveItems.map((it, index) => {
          const e = byId.get(it.exerciseId);
          const name = e?.name ?? it.exerciseName;
          // 按动作的计量方式决定填哪几列：只做次数的动作不该冒出 kg 输入框
          const metricType = e?.metricType ?? 'weight_reps';
          const showWeight = metricType === 'weight_reps' || metricType === 'weight_time';
          const showReps = metricType === 'weight_reps' || metricType === 'reps_only';
          const showTime = metricType === 'time' || metricType === 'weight_time';
          const rows = it.targets ?? [];
          const fieldLabel = {
            fontSize: 12,
            color: 'var(--text-faint)',
            marginBottom: 4,
          } as const;
          return (
            <div className="card" key={it.exerciseId} style={{ marginBottom: 12 }}>
              <div className="card__head" style={{ marginBottom: 8 }}>
                <div className="card__title">{name}</div>
                <button
                  className="btn btn--ghost"
                  style={{ minHeight: 36, color: 'var(--text-faint)', padding: '0 8px' }}
                  aria-label={`移除 ${name}`}
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))}
                >
                  ✕
                </button>
              </div>

              {rows.length === 0 && (
                <div className="card__hint" style={{ marginBottom: 8 }}>
                  没有目标行：只加载动作，练的时候随便记。
                </div>
              )}

              {rows.map((row, r) => (
                <div
                  key={r}
                  style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 8 }}
                >
                  <div
                    style={{
                      flex: '0 0 46px',
                      fontSize: 12.5,
                      color: 'var(--text-faint)',
                      paddingBottom: 12,
                    }}
                  >
                    第{r + 1}组
                  </div>
                  {showReps && (
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={fieldLabel}>次</div>
                      <input
                        className="input num"
                        inputMode="numeric"
                        value={row.reps ?? ''}
                        placeholder="—"
                        aria-label={`${name} 第${r + 1}组次数`}
                        onChange={(ev) =>
                          updateTarget(index, r, { reps: numberOrNull(ev.target.value) })
                        }
                        style={{ textAlign: 'center', minHeight: 42 }}
                      />
                    </div>
                  )}
                  {showWeight && (
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={fieldLabel}>kg</div>
                      <input
                        className="input num"
                        inputMode="decimal"
                        value={row.weightKg ?? ''}
                        placeholder="—"
                        aria-label={`${name} 第${r + 1}组重量`}
                        onChange={(ev) =>
                          updateTarget(index, r, { weightKg: nonNegativeOrNull(ev.target.value) })
                        }
                        style={{ textAlign: 'center', minHeight: 42 }}
                      />
                    </div>
                  )}
                  {showTime && (
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={fieldLabel}>秒</div>
                      <input
                        className="input num"
                        inputMode="numeric"
                        value={row.durationSec ?? ''}
                        placeholder="—"
                        aria-label={`${name} 第${r + 1}组秒数`}
                        onChange={(ev) =>
                          updateTarget(index, r, { durationSec: numberOrNull(ev.target.value) })
                        }
                        style={{ textAlign: 'center', minHeight: 42 }}
                      />
                    </div>
                  )}
                  <button
                    className="btn btn--ghost"
                    style={{
                      flex: '0 0 40px',
                      minHeight: 42,
                      color: 'var(--text-faint)',
                      padding: 0,
                    }}
                    aria-label={`${name} 删除第${r + 1}组`}
                    onClick={() => removeTargetRow(index, r)}
                  >
                    ✕
                  </button>
                </div>
              ))}

              <div className="btn-row" style={{ marginTop: 4 }}>
                <button
                  className="btn btn--block"
                  aria-label={`${name} 加一组`}
                  onClick={() => addTargetRow(index)}
                >
                  ＋ 加一组
                </button>
                {rows.length > 1 && (
                  <button
                    className="btn btn--block"
                    aria-label={`${name} 统一为第 1 组`}
                    onClick={() => applyFirstRowToAll(index)}
                  >
                    统一为第 1 组
                  </button>
                )}
              </div>

              <div style={{ ...fieldLabel, marginTop: 12 }}>质量要求 / 备注（可选）</div>
              <textarea
                className="input"
                value={it.note ?? ''}
                onChange={(ev) => updateItem(index, { note: ev.target.value })}
                placeholder="例如：底部停顿 3 秒"
                aria-label={`${name} 计划备注`}
                rows={2}
                style={{ resize: 'vertical' }}
              />
            </div>
          );
        })}

        <button
          className="btn btn--dashed btn--block"
          style={{ marginTop: 4 }}
          onClick={() => setPickerOpen(true)}
        >
          ＋ 选择动作
        </button>

        <div className="section-label" style={{ marginTop: 18 }}>
          备注（可留空）
        </div>
        <textarea
          className="input"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="例如：最后一组留 1 次余力"
          aria-label="计划备注"
          rows={3}
          style={{ resize: 'vertical' }}
        />

        {planId !== undefined && (
          <button
            className="btn btn--danger btn--block"
            style={{ marginTop: 20 }}
            onClick={() => setConfirmDelete(true)}
          >
            删除这份计划
          </button>
        )}
      </div>

      {pickerOpen && (
        <ExercisePicker
          excludeIds={[]}
          selectedIds={aliveItems.map((it) => it.exerciseId)}
          onToggle={toggleExercise}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {confirmDelete && planId !== undefined && (
        <ConfirmSheet
          title="删除计划"
          message="已用它开始过的训练不受影响，动作和目标都已经留在那次训练里。删除后可以在计划库的「最近删除」里恢复。"
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteWorkoutPlan(planId).then(() => nav.back());
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
