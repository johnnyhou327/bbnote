import { useMemo, useState } from 'react';
import { ExercisePicker } from '../components/ExercisePicker';
import { ChipGroup, Empty, Header, Sheet } from '../components/ui';
import { createWorkoutPlan, startSessionWithEntries } from '../db/repo';
import {
  EQUIPMENT_LABEL,
  type ID,
  type PlanItem,
  type PlanRole,
  type WorkoutPlan,
} from '../db/types';
import { useExercises, useLastSessionTemplate, useWorkoutPlans } from '../hooks/useData';
import { humanDay } from '../lib/date';
import { planTargetsOfItem, planTargetsText } from '../lib/planTargets';
import { useNav } from '../nav';

/** 从计划/模板带过来的目标；动作本身单独存在 pickedIds 里 */
type ItemTarget = Pick<
  PlanItem,
  'targets' | 'targetSets' | 'targetReps' | 'targetWeightKg' | 'targetRir' | 'note'
>;

function targetOf(item: PlanItem): ItemTarget {
  // 旧计划只有单值目标，这里统一铺成逐组行 —— 开始训练时才能带上 targetPlan
  const targets = planTargetsOfItem(item);
  return {
    ...(targets ? { targets } : {}),
    ...(item.targetSets != null ? { targetSets: item.targetSets } : {}),
    ...(item.targetReps != null ? { targetReps: item.targetReps } : {}),
    ...(item.targetWeightKg != null ? { targetWeightKg: item.targetWeightKg } : {}),
    ...(item.targetRir != null ? { targetRir: item.targetRir } : {}),
    ...(item.note ? { note: item.note } : {}),
  };
}

function targetLabel(target: ItemTarget): string {
  if (!target.targets || target.targets.length === 0) return '';
  return planTargetsText(target.targets);
}

/**
 * 训练准备页：挑好这次要练的动作，点「开始训练」才真正开始。
 *
 * 之前是在首页按下按钮的瞬间就建 session、开计时，于是「挑今天练什么」的时间
 * 被算进了训练时长里。准备阶段全部只存在 React state 里，不落库 ——
 * 代价是准备到一半被杀就丢了这十几秒，换来的是 startedAt 有干净的语义：
 * 它就是真正开始练的那一刻。
 */
export function SetupScreen() {
  const nav = useNav();
  // 连归档的也要查得到：上次训练里的动作可能已经归档，
  // 复制过来之后仍然得显示得出名字
  const exercises = useExercises(true);
  const template = useLastSessionTemplate();
  const plans = useWorkoutPlans() ?? [];
  const templates = plans.filter((p) => p.status === 'template');

  const [pickedIds, setPickedIds] = useState<ID[]>([]);
  const [targets, setTargets] = useState<Record<ID, ItemTarget>>({});
  // 从计划带进来的动作。计划条目可能没有目标，不能只靠 targetPlan 判断
  // 历史里该标「计划内」还是「计划外」
  const [fromPlanIds, setFromPlanIds] = useState<ID[]>([]);
  const [title, setTitle] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveTitle, setSaveTitle] = useState('');
  const [saveRole, setSaveRole] = useState<PlanRole>('session');
  const [savingTemplate, setSavingTemplate] = useState(false);

  const byId = useMemo(() => new Map((exercises ?? []).map((e) => [e.id, e])), [exercises]);

  // 渲染和提交前都过一遍存活列表：挑完之后动作可能被删除或归档，
  // 不滤掉就会渲染出一行空白，提交时也会被 repo 丢掉
  const picked = pickedIds
    .map((id) => byId.get(id))
    .filter((e): e is NonNullable<typeof e> => e !== undefined);
  const aliveIds = picked.map((e) => e.id);

  const toggle = (id: ID) => {
    setPickedIds((ids) => {
      // 顺手把已经解析不出来的 id 清掉，免得选中计数和实际清单对不上
      const alive = ids.filter((x) => byId.has(x));
      return alive.includes(id) ? alive.filter((x) => x !== id) : [...alive, id];
    });
    setTargets((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    // 取消勾选后再手动加回来，就不再算「从计划带进来」的动作
    setFromPlanIds((ids) => ids.filter((x) => x !== id));
  };

  const applyTemplate = () => {
    if (!template) return;
    setPickedIds(template.exerciseIds);
    // 复制上次训练没有计划目标，清掉之前从计划里带过来的目标，
    // 否则界面上会挂着一些和这次无关的要求
    setTargets({});
    setFromPlanIds([]);
    // 用户自己已经敲了名字就别覆盖 —— 复制动作不该顺手改掉他写的东西
    setTitle((v) => v || template.session.title || '');
  };

  /**
   * 加载计划/模板：追加到当前清单，去重、保持顺序。
   * 已经在清单里的动作不重复加；它原来没有目标的话，用模板里的目标补上。
   */
  const applyPlan = (plan: WorkoutPlan) => {
    setPickedIds((ids) => {
      const alive = ids.filter((x) => byId.has(x));
      const next = [...alive];
      for (const item of plan.items) {
        if (byId.has(item.exerciseId) && !next.includes(item.exerciseId)) {
          next.push(item.exerciseId);
        }
      }
      return next;
    });
    setTargets((prev) => {
      const next = { ...prev };
      for (const item of plan.items) {
        if (!byId.has(item.exerciseId)) continue;
        if (next[item.exerciseId]) continue;
        next[item.exerciseId] = targetOf(item);
      }
      return next;
    });
    const planExerciseIds = plan.items
      .map((item) => item.exerciseId)
      .filter((id) => byId.has(id));
    setFromPlanIds((ids) => [...new Set([...ids, ...planExerciseIds])]);
    setTitle((v) => v || plan.title);
  };

  const start = async () => {
    if (busy || aliveIds.length === 0) return;
    setBusy(true);
    const result = await startSessionWithEntries(
      aliveIds.map((exerciseId) => {
        const t = targets[exerciseId];
        return {
          exerciseId,
          ...(fromPlanIds.includes(exerciseId) ? { fromPlan: true } : {}),
          ...(t?.targets ? { targetPlan: t.targets } : {}),
          ...(t?.targetSets != null ? { targetSets: t.targetSets } : {}),
          ...(t?.targetReps != null ? { targetReps: t.targetReps } : {}),
          ...(t?.targetWeightKg != null ? { targetWeightKg: t.targetWeightKg } : {}),
          ...(t?.targetRir != null ? { targetRir: t.targetRir } : {}),
          ...(t?.note ? { planNote: t.note } : {}),
        };
      }),
      title.trim() || undefined,
    );
    if (!result) {
      // 一个动作都没解析出来（挑完之后又被删了）。留在准备页让用户重挑，
      // 而不是跳进一个空白的记录页
      setPickedIds([]);
      setBusy(false);
      return;
    }
    // replace 而不是 push：训练已经开始，返回键不该回到这张已经过期的清单
    nav.replace({ name: 'log', sessionId: result.session.id });
  };

  const openSaveTemplate = () => {
    setSaveTitle(title.trim() || `${picked.length} 个动作的模板`);
    setSaveRole('session');
    setSaveOpen(true);
  };

  const saveAsTemplate = async () => {
    if (savingTemplate || aliveIds.length === 0) return;
    const items: PlanItem[] = [];
    for (const id of aliveIds) {
      const e = byId.get(id);
      if (!e) continue;
      items.push({ exerciseId: id, exerciseName: e.name, ...(targets[id] ?? {}) });
    }
    setSavingTemplate(true);
    await createWorkoutPlan({
      title: saveTitle.trim() || '未命名模板',
      role: saveRole,
      status: 'template',
      items,
    });
    setSavingTemplate(false);
    setSaveOpen(false);
  };

  // 上次训练没写标题时用「日期 · 几个动作」代替。原本这里会掉出「未命名训练」
  // 这种内部占位词，摆在按钮上像是哪里出了错
  const templateLabel = template
    ? `复制上次：${
        template.session.title ||
        `${humanDay(template.session.startedAt)} · ${template.exerciseIds.length} 个动作`
      }`
    : null;

  return (
    <>
      <Header
        title="准备训练"
        sub={aliveIds.length > 0 ? `已选 ${aliveIds.length} 个动作` : '还没有选动作'}
        onBack={() => nav.back()}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            disabled={aliveIds.length === 0 || busy}
            onClick={() => void start()}
          >
            开始训练
          </button>
        }
      />

      <div className="screen">
        {picked.length === 0 ? (
          <Empty
            icon="barbell"
            title="今天练什么？"
            body="选好动作再开始。计时从点「开始训练」那一刻起算，挑动作的时间不算进去。"
            action={
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <button
                  className="btn btn--primary btn--lg btn--block"
                  onClick={() => setPickerOpen(true)}
                >
                  ＋ 选择动作
                </button>
                {templateLabel && (
                  <button className="btn btn--block" onClick={applyTemplate}>
                    {templateLabel}
                  </button>
                )}
                {templates.map((plan) => (
                  <button
                    key={plan.id}
                    className="btn btn--block"
                    onClick={() => applyPlan(plan)}
                  >
                    加载模板：{plan.title}（{plan.items.length} 个动作）
                  </button>
                ))}
                {templates.length === 0 && (
                  <button className="btn btn--block" onClick={() => nav.push({ name: 'plans' })}>
                    管理训练计划
                  </button>
                )}
              </div>
            }
          />
        ) : (
          <>
            <div className="section-label">训练名称（可留空）</div>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：腿日 A"
              aria-label="训练名称"
              autoComplete="off"
              style={{ marginBottom: 18 }}
            />

            <div className="section-label">本次动作（{picked.length}）</div>
            <div className="card card--flush">
              {picked.map((e, i) => {
                const target = targets[e.id];
                return (
                  <button
                    key={e.id}
                    className="row row--tap"
                    style={{ width: '100%', textAlign: 'left' }}
                    aria-label={`移除 ${e.name}`}
                    onClick={() => {
                      setPickedIds((ids) => ids.filter((x) => x !== e.id));
                      setTargets((prev) => {
                        const next = { ...prev };
                        delete next[e.id];
                        return next;
                      });
                    }}
                  >
                    <span style={{ fontSize: 14.5, color: 'var(--text-faint)', width: 16 }}>{i + 1}</span>
                    <div className="row__main">
                      <div className="row__title">{e.name}</div>
                      <div className="row__sub">
                        {EQUIPMENT_LABEL[e.equipment]}
                        {target && targetLabel(target) ? (
                          <span style={{ color: 'var(--gold)' }}> · 目标 {targetLabel(target)}</span>
                        ) : null}
                      </div>
                    </div>
                    <span className="row__chevron">✕</span>
                  </button>
                );
              })}
            </div>

            <button
              className="btn btn--dashed btn--block"
              style={{ marginTop: 10 }}
              onClick={() => setPickerOpen(true)}
            >
              ＋ 选择动作
            </button>

            {templateLabel && (
              <button className="btn btn--block" style={{ marginTop: 10 }} onClick={applyTemplate}>
                {templateLabel}
              </button>
            )}

            {templates.map((plan) => (
              <button
                key={plan.id}
                className="btn btn--block"
                style={{ marginTop: 10 }}
                onClick={() => applyPlan(plan)}
              >
                加载模板：{plan.title}（{plan.items.length} 个动作）
              </button>
            ))}

            <button
              className="btn btn--block"
              style={{ marginTop: 10 }}
              onClick={openSaveTemplate}
            >
              存为模板
            </button>

            <button
              className="btn btn--block"
              style={{ marginTop: 20 }}
              onClick={() => nav.back()}
            >
              取消
            </button>
          </>
        )}
      </div>

      {pickerOpen && (
        <ExercisePicker
          // 多选模式下已选列表自己就是「已添加」的表示，不能塞进 excludeIds ——
          // 那样选中一个就从列表里消失，用户再也没法取消选择
          excludeIds={[]}
          selectedIds={aliveIds}
          onToggle={toggle}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {saveOpen && (
        <Sheet
          title="存为模板"
          onClose={() => setSaveOpen(false)}
          footer={
            <button
              className="btn btn--primary btn--block"
              disabled={savingTemplate}
              onClick={() => void saveAsTemplate()}
            >
              保存模板
            </button>
          }
        >
          <div className="section-label" style={{ marginTop: 0 }}>
            模板名称
          </div>
          <input
            className="input"
            value={saveTitle}
            onChange={(e) => setSaveTitle(e.target.value)}
            placeholder="例如：训练前热身"
            aria-label="模板名称"
            autoComplete="off"
            style={{ marginBottom: 18 }}
          />
          <ChipGroup
            label="用途"
            options={['session', 'warmup'] satisfies PlanRole[]}
            value={saveRole}
            onChange={setSaveRole}
            labels={{ session: '正式训练', warmup: '热身' }}
            hint={`会把当前 ${picked.length} 个动作一起存进去，目标也一起保存。之后在准备页可以一键加载。`}
          />
        </Sheet>
      )}
    </>
  );
}
