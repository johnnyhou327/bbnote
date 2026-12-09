import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createWorkoutPlan,
  deleteWorkoutPlan,
  startSessionFromPlan,
  updateWorkoutPlan,
} from '../db/repo';
import type { ID, PlanItem, PlanRole, WorkoutPlan } from '../db/types';
import { ExercisePicker } from '../components/ExercisePicker';
import { ChipGroup, ConfirmSheet, Empty, Header } from '../components/ui';
import { useExercises, useWorkoutPlan, useWorkoutPlans } from '../hooks/useData';
import { humanDay, todayStr } from '../lib/date';
import { useNav } from '../nav';

const ROLE_LABEL: Record<PlanRole, string> = {
  warmup: '热身',
  session: '正式',
};

/** 「3×8 @60kg」这种一眼能读的目标摘要。没定的项直接省掉，不留问号 */
function targetText(item: PlanItem): string {
  const parts: string[] = [];
  if (item.targetSets != null || item.targetReps != null) {
    parts.push(`${item.targetSets ?? '?'}×${item.targetReps ?? '?'}`);
  }
  if (item.targetWeightKg != null) parts.push(`@${item.targetWeightKg}kg`);
  return parts.join(' ');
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
  const plans = useWorkoutPlans() ?? [];
  const [startingId, setStartingId] = useState<ID | null>(null);

  const planned = plans.filter((p) => p.status === 'planned');
  const templates = plans.filter((p) => p.status === 'template');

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
      </div>
    </div>
  );

  return (
    <>
      <Header
        title="训练计划"
        sub={plans.length > 0 ? `${planned.length} 个待执行 · ${templates.length} 个模板` : '把常练的流程存下来'}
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
        {plans.length === 0 && (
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

        {plans.length > 0 && (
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
            模板可以反复使用；单次计划开始一次后就算完成，历史里仍能看到当时的目标。
            <br />
            计划只提示目标，不限制你实际怎么练。
          </div>
        )}
      </div>
    </>
  );
}

function numberOrNull(value: string): number | null {
  if (!value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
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
      setItems(existing.items);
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
    const cleanItems = aliveItems.map((it) => ({ ...it, exerciseName: it.exerciseName || byId.get(it.exerciseId)?.name || '' }));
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
          return (
            <div className="card" key={it.exerciseId} style={{ marginBottom: 12 }}>
              <div className="card__head" style={{ marginBottom: 8 }}>
                <div className="card__title">{e?.name ?? it.exerciseName}</div>
                <button
                  className="btn btn--ghost"
                  style={{ minHeight: 36, color: 'var(--text-faint)', padding: '0 8px' }}
                  aria-label={`移除 ${e?.name ?? it.exerciseName}`}
                  onClick={() => setItems((prev) => prev.filter((_, i) => i !== index))}
                >
                  ✕
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {(
                  [
                    ['组', 'targetSets'],
                    ['次', 'targetReps'],
                    ['kg', 'targetWeightKg'],
                  ] as const
                ).map(([label, key]) => (
                  <div key={key} style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12, color: 'var(--text-faint)', marginBottom: 4 }}>
                      {label}
                    </div>
                    <input
                      className="input num"
                      inputMode="decimal"
                      value={it[key] ?? ''}
                      placeholder="—"
                      aria-label={`${e?.name ?? it.exerciseName} 目标${label}`}
                      onChange={(ev) => updateItem(index, { [key]: numberOrNull(ev.target.value) })}
                      style={{ textAlign: 'center', minHeight: 42 }}
                    />
                  </div>
                ))}
              </div>
              {it.note && (
                <div className="card__hint" style={{ marginTop: 6 }}>
                  {it.note}
                </div>
              )}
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
          message="已用它开始过的训练不受影响，动作和目标都已经留在那次训练里。"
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
