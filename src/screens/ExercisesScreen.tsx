import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import { AppIcon } from '../components/icons';
import {
  createExercise,
  deleteExercise,
  setExerciseArchived,
  updateExercise,
} from '../db/repo';
import {
  EQUIPMENT_LABEL,
  METRIC_TYPE_LABEL,
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  type Equipment,
  type Exercise,
  type ID,
  type MetricType,
  type MuscleGroup,
} from '../db/types';
import { guideFor } from '../db/exerciseNotes';
import { ChipGroup, ConfirmSheet, Empty, Header, Sheet, Stat, StatRow } from '../components/ui';
import { LineChart, type LineSeries } from '../components/charts/LineChart';
import { CHART } from '../components/charts/chartUtils';
import { useExercise, useExerciseHistory } from '../hooks/useData';
import { useNav } from '../nav';
import { humanDay } from '../lib/date';
import { computeRecord, estimate1RM, roundTo } from '../lib/calc';

// 肌群顺序取自 types.ts 的显式数组，不是标签表的对象键顺序 —— 见那里的注释
const EQUIPMENTS = Object.keys(EQUIPMENT_LABEL) as Equipment[];
const METRIC_TYPES = Object.keys(METRIC_TYPE_LABEL) as MetricType[];

/** 单行动作，列表和详情共用 */
function ExerciseRow({ exercise, onTap }: { exercise: Exercise; onTap: () => void }) {
  return (
    <button className="row row--tap" style={{ width: '100%', textAlign: 'left' }} onClick={onTap}>
      <div className="row__main">
        <div className="row__title">
          {exercise.name}
          {exercise.isArchived && (
            <span className="badge" style={{ marginLeft: 6 }}>
              已归档
            </span>
          )}
        </div>
        <div className="row__sub">
          {MUSCLE_GROUP_LABEL[exercise.muscleGroup]} · {EQUIPMENT_LABEL[exercise.equipment]}
          {exercise.metricType !== 'weight_reps' && ` · ${METRIC_TYPE_LABEL[exercise.metricType]}`}
        </div>
      </div>
      <span className="row__chevron">›</span>
    </button>
  );
}

/**
 * 动作说明里的一段：小标题 + 一段话（`text`）或几条要点（`items`）。
 *
 * 两种形态是有意的 —— 训练方法适合写成一段话，要点和误区一眼扫过更好，
 * 四段全用同一种排版会变成一堵墙。`label` 留空时不画小标题（用户的备注
 * 只有一个段落、外面已经有小节标题时用得上）。
 */
function GuideBlock({ label, text, items }: { label?: string; text?: string; items?: string[] }) {
  return (
    <div className="guide">
      {label && <div className="guide__label">{label}</div>}
      {text && <div className="guide__text">{text}</div>}
      {items && (
        <ul className="guide__list">
          {items.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ExercisesScreen() {
  const nav = useNav();
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const exercises = useLiveQuery(async () => {
    const all = (await db.exercises.toArray()).filter((e) => !e.deletedAt);
    return all.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  }, []);

  const { active, archived } = useMemo(() => {
    const list = exercises ?? [];
    return {
      active: list.filter((e) => !e.isArchived),
      archived: list.filter((e) => e.isArchived),
    };
  }, [exercises]);

  /** 按 MUSCLE_GROUPS 的顺序分组（胸背肩腿臀手臂核心有氧其他），与新建动作时的
   *  肌群芯片同一套顺序。按 muscleGroup 的英文字面量排会得到「手臂、背、有氧、胸…」——
   *  对中文用户来说那是随机顺序。组内的动作按中文名排 */
  const groups = useMemo(
    () =>
      MUSCLE_GROUPS.map((g) => [g, active.filter((e) => e.muscleGroup === g)] as const).filter(
        ([, list]) => list.length > 0,
      ),
    [active],
  );

  return (
    <>
      <Header
        title="动作库"
        sub={`${active.length} 个动作`}
        onBack={() => nav.back()}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            onClick={() => setCreating(true)}
          >
            新建
          </button>
        }
      />
      <div className="screen">
        {groups.map(([group, list]) => (
          <div key={group}>
            <div className="section-label">{MUSCLE_GROUP_LABEL[group]}</div>
            <div className="card card--flush">
              {list.map((e) => (
                <ExerciseRow
                  key={e.id}
                  exercise={e}
                  onTap={() => nav.push({ name: 'exercise-detail', exerciseId: e.id })}
                />
              ))}
            </div>
          </div>
        ))}

        {archived.length > 0 && (
          <>
            <button
              className="btn btn--block"
              style={{ marginTop: 20 }}
              onClick={() => setShowArchived((v) => !v)}
            >
              {showArchived ? '收起' : `查看已归档（${archived.length}）`}
            </button>
            {showArchived && (
              <div className="card card--flush" style={{ marginTop: 12 }}>
                {archived.map((e) => (
                  <ExerciseRow
                    key={e.id}
                    exercise={e}
                    onTap={() => nav.push({ name: 'exercise-detail', exerciseId: e.id })}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {creating && <ExerciseEditor onClose={() => setCreating(false)} />}
    </>
  );
}

export function ExerciseDetailScreen({ exerciseId }: { exerciseId: ID }) {
  const nav = useNav();
  const exercise = useExercise(exerciseId);
  const history = useExerciseHistory(exerciseId);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);

  const record = useMemo(() => computeRecord(history ?? []), [history]);

  /** 估算 1RM 随时间的进展。超过 12 次的组 estimate1RM 返回 null，自然被排除 */
  const series = useMemo((): LineSeries[] => {
    const points = (history ?? [])
      .filter((s) => !s.isWarmup)
      .map((s) => ({ x: s.completedAt, y: estimate1RM(s.weightKg, s.reps) }))
      .filter((p): p is { x: number; y: number } => p.y !== null);
    if (points.length === 0) return [];
    return [
      {
        key: 'e1rm',
        label: '估算 1RM',
        color: CHART.series1,
        points,
        area: points.length > 3,
        endLabel: true,
      },
    ];
  }, [history]);

  /** 表格视图用同一份 e1RM 计算，避免图表和表格给出不一致的数字 */
  const e1rmRows = useMemo(
    () =>
      (history ?? [])
        .filter((s) => !s.isWarmup && estimate1RM(s.weightKg, s.reps) !== null)
        .reverse(),
    [history],
  );

  const bestByReps = useMemo(() => {
    const entries = Object.entries(record.bestByReps)
      .map(([reps, w]) => ({ reps: Number(reps), weight: w }))
      .sort((a, b) => a.reps - b.reps);
    return entries;
  }, [record]);

  if (!exercise) {
    return (
      <>
        <Header title="动作" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这个动作" body="它可能已经被删除了" />
        </div>
      </>
    );
  }

  const setCount = history?.length ?? 0;
  // 内置说明认 id 不认名字：动作改过名之后这段说明还得在（见 exerciseNotes.ts）
  const guide = guideFor(exercise);
  const myNote = exercise.notes?.trim();

  return (
    <>
      <Header
        title={exercise.name}
        sub={`${MUSCLE_GROUP_LABEL[exercise.muscleGroup]} · ${EQUIPMENT_LABEL[exercise.equipment]}`}
        onBack={() => nav.back()}
        actions={
          <button className="btn" style={{ minHeight: 36 }} onClick={() => setEditing(true)}>
            编辑
          </button>
        }
      />
      <div className="screen">
        {exercise.isArchived && (
          <div className="banner banner--warn">
            <span>📦</span>
            <div className="banner__body">
              这个动作已归档，不会出现在添加动作的列表里，但历史记录完整保留。
            </div>
          </div>
        )}

        {setCount === 0 ? (
          <Empty icon="chart" title="还没有训练记录" body="练过这个动作之后，这里会显示力量进展曲线" />
        ) : (
          <>
            <div className="card">
              <StatRow>
                <Stat label="最大重量" value={record.maxWeight} unit="kg" tone="gold" />
                <Stat
                  label="最佳 1RM"
                  value={record.bestE1RM !== null ? roundTo(record.bestE1RM) : '—'}
                  unit={record.bestE1RM !== null ? 'kg' : undefined}
                />
                <Stat label="累计组数" value={setCount} unit="组" />
              </StatRow>
              {record.maxWeightSet && (
                <div
                  style={{
                    marginTop: 12,
                    paddingTop: 10,
                    borderTop: '1px solid var(--border)',
                    fontSize: 12.5,
                    color: 'var(--text-faint)',
                  }}
                >
                  最大重量出现在 {humanDay(record.maxWeightSet.completedAt)} ·{' '}
                  {record.maxWeightSet.weightKg}kg × {record.maxWeightSet.reps}
                </div>
              )}
            </div>

            {series.length > 0 && (
              <>
                <div className="section-label">估算 1RM 进展</div>
                <div className="card">
                  <div className="card__head">
                    <div className="card__title">力量趋势</div>
                    <button
                      className="btn btn--ghost"
                      style={{ minHeight: 30, fontSize: 13.5, padding: '0 8px' }}
                      onClick={() => setShowTable((v) => !v)}
                    >
                      {showTable ? '看图表' : '看表格'}
                    </button>
                  </div>

                  {showTable ? (
                    <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14.5 }}>
                        <thead>
                          <tr style={{ color: 'var(--text-faint)', fontSize: 12.5, textAlign: 'left' }}>
                            <th style={{ padding: '6px 0', fontWeight: 500 }}>日期</th>
                            <th style={{ padding: '6px 0', fontWeight: 500, textAlign: 'right' }}>
                              重量 × 次数
                            </th>
                            <th style={{ padding: '6px 0', fontWeight: 500, textAlign: 'right' }}>
                              估算 1RM
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {e1rmRows.map((s) => (
                            <tr key={s.id} style={{ borderTop: '1px solid var(--border)' }}>
                              <td style={{ padding: '8px 0' }}>{humanDay(s.completedAt)}</td>
                              <td className="num" style={{ padding: '8px 0', textAlign: 'right' }}>
                                {s.weightKg} × {s.reps}
                              </td>
                              <td className="num" style={{ padding: '8px 0', textAlign: 'right' }}>
                                {roundTo(estimate1RM(s.weightKg, s.reps) ?? 0)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <>
                      <LineChart
                        series={series}
                        height={176}
                        yUnit=""
                        formatX={(x) =>
                          `${new Date(x).getMonth() + 1}/${new Date(x).getDate()}`
                        }
                        formatTooltip={(x) =>
                          `${new Date(x).getMonth() + 1}月${new Date(x).getDate()}日`
                        }
                        emptyHint="需要 12 次以内的负重组才能估算 1RM"
                      />
                      <div
                        style={{
                          marginTop: 10,
                          fontSize: 12.5,
                          color: 'var(--text-faint)',
                          lineHeight: 1.6,
                        }}
                      >
                        按 Epley 公式从每组反推。它看的是「同等次数下能举多重」的变化，
                        比单看最大重量更能反映真实力量增长 —— 最大重量要等到状态好、有人保护才敢试。
                      </div>
                    </>
                  )}
                </div>
              </>
            )}

            {bestByReps.length > 0 && (
              <>
                <div className="section-label">各次数的历史最佳</div>
                <div className="card card--flush">
                  {bestByReps.map((b) => (
                    <div className="row" key={b.reps}>
                      <div className="row__main">
                        <div className="row__title">{b.reps} 次</div>
                      </div>
                      <div className="num" style={{ fontWeight: 650 }}>
                        {b.weight}
                        <span style={{ fontSize: 12.5, color: 'var(--text-faint)', marginLeft: 2 }}>
                          kg
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}

        {/* 说明排在训练数据后面、归档/删除前面：这一页主角还是「这个动作练得怎么样」，
            参考文字是补充。没有说明的新建动作给一句提示，否则用户不会知道有这个字段 */}
        {(guide || myNote) && (
          <>
            <div className="section-label">{guide ? '动作说明' : '我的备注'}</div>
            <div className="card">
              {guide && (
                <>
                  <GuideBlock label="训练方法" text={guide.how} />
                  <GuideBlock label="核心要点" items={guide.cues} />
                  <GuideBlock label="预期收益" items={guide.gains} />
                  <GuideBlock label="常见误区" items={guide.mistakes} />
                </>
              )}
              {myNote && <GuideBlock label={guide ? '我的备注' : undefined} text={myNote} />}
            </div>
          </>
        )}
        {!guide && !myNote && (
          <>
            <div className="section-label">动作说明</div>
            <div className="card card--plain">
              <div className="card__hint">
                这是你自己建的动作，还没有写说明。点右上角「编辑」可以补上做法和要点。
              </div>
            </div>
          </>
        )}

        <div style={{ marginTop: 24, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button
            className="btn btn--block"
            onClick={() => void setExerciseArchived(exercise.id, !exercise.isArchived)}
          >
            {exercise.isArchived ? '取消归档' : '归档这个动作'}
          </button>
          {!exercise.isSeed && (
            <button className="btn btn--danger btn--block" onClick={() => setConfirmDelete(true)}>
              删除这个动作
            </button>
          )}
        </div>

        {deleteError && (
          <div className="banner banner--warn" style={{ marginTop: 12 }}>
            <AppIcon name="warning" size={22} />
            <div className="banner__body">{deleteError}</div>
          </div>
        )}
      </div>

      {editing && (
        <ExerciseEditor
          initial={exercise}
          onClose={() => setEditing(false)}
          onSave={(patch) => void updateExercise(exercise.id, patch)}
        />
      )}

      {confirmDelete && (
        <ConfirmSheet
          title="删除动作"
          message="删除后无法恢复。如果只是暂时不练，建议改为归档。"
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteExercise(exercise.id).then((res) => {
              if (res.ok) nav.back();
              else setDeleteError(res.reason ?? '删除失败');
            });
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}

function ExerciseEditor({
  initial,
  onClose,
  onSave,
}: {
  initial?: Exercise;
  onClose: () => void;
  onSave?: (patch: Partial<Exercise>) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [muscleGroup, setMuscleGroup] = useState<MuscleGroup>(initial?.muscleGroup ?? 'chest');
  const [equipment, setEquipment] = useState<Equipment>(initial?.equipment ?? 'barbell');
  const [metricType, setMetricType] = useState<MetricType>(initial?.metricType ?? 'weight_reps');
  const [notes, setNotes] = useState(initial?.notes ?? '');

  const valid = name.trim() !== '';

  const submit = () => {
    // 清空输入框要真的清掉：传空字符串会留下一个空字段，界面上「我的备注」
    // 那一块就会一直挂在详情页上、里面什么都没有
    const payload = {
      name: name.trim(),
      muscleGroup,
      equipment,
      metricType,
      notes: notes.trim() || undefined,
    };
    if (initial && onSave) onSave(payload);
    else void createExercise(payload);
    onClose();
  };

  return (
    <Sheet
      title={initial ? '编辑动作' : '新建动作'}
      onClose={onClose}
      footer={
        <button className="btn btn--primary btn--block" disabled={!valid} onClick={submit}>
          保存
        </button>
      }
    >
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>动作名称</div>
        <input
          className="input"
          aria-label="动作名称"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：史密斯机卧推"
          autoFocus={!initial}
        />
      </div>

      <ChipGroup
        label="主要肌群"
        options={MUSCLE_GROUPS}
        value={muscleGroup}
        onChange={setMuscleGroup}
        labels={MUSCLE_GROUP_LABEL}
      />
      <ChipGroup
        label="器材"
        options={EQUIPMENTS}
        value={equipment}
        onChange={setEquipment}
        labels={EQUIPMENT_LABEL}
      />
      <ChipGroup
        label="记录方式"
        options={METRIC_TYPES}
        value={metricType}
        onChange={setMetricType}
        labels={METRIC_TYPE_LABEL}
      />

      <div style={{ fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
        记录方式决定每次记一组时要填什么。引体向上、俯卧撑这类自重动作选「仅次数」，
        平板支撑选「仅时间」，多数负重动作保持默认的「重量 × 次数」。
      </div>

      <div style={{ marginTop: 16 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>我的备注</div>
        <textarea
          className="input guide-input"
          aria-label="我的备注"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={
            initial?.isSeed
              ? '例：安全杆放在第 5 孔，握距小指压住滚花'
              : '例：史密斯机，凳子放第 3 格'
          }
        />
        <div style={{ fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6, marginTop: 6 }}>
          {initial?.isSeed
            ? '写你自己的：器械档位、握距、注意的地方。内置动作另有一份通用的动作说明，这一段是补充。'
            : '这段就是它的说明，写清怎么做、要注意什么。'}
        </div>
      </div>
    </Sheet>
  );
}
