import { useState } from 'react';
import type { Equipment, MetricType, PlanSetTarget, SetEntry } from '../db/types';
import { WEIGHT_STEP } from '../db/types';
import { planSetTargetText } from '../lib/planTargets';
import { Sheet } from './ui';

function Stepper({
  label,
  value,
  onChange,
  step,
  min = 0,
  max = 9999,
  suffix,
  decimals = 1,
  inputMode = 'decimal',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  step: number;
  min?: number;
  max?: number;
  suffix?: string;
  decimals?: number;
  inputMode?: 'decimal' | 'numeric';
}) {
  const nudge = (dir: 1 | -1) => {
    const current = Number(value);
    const base = Number.isFinite(current) ? current : 0;
    const next = Math.min(max, Math.max(min, base + dir * step));
    onChange(String(Number(next.toFixed(decimals))));
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>
        {label}
        {suffix ? ` (${suffix})` : ''}
      </div>
      <div style={{ display: 'flex', alignItems: 'stretch', gap: 8 }}>
        {/* 汗手或戴手套时，按钮比键盘可靠得多。所以 +/- 做成和输入框一样大的触控目标 */}
        <button
          className="btn"
          onClick={() => nudge(-1)}
          aria-label={`${label} 减少`}
          style={{ width: 56, minHeight: 52, fontSize: 21, flexShrink: 0 }}
        >
          −
        </button>
        <input
          className="input num"
          aria-label={label}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          inputMode={inputMode}
          // iOS 上必须阻止自动纠错和自动大写，否则数字键盘也会被干扰
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          style={{ textAlign: 'center', fontSize: 24, fontWeight: 700, minHeight: 52 }}
        />
        <button
          className="btn"
          onClick={() => nudge(1)}
          aria-label={`${label} 增加`}
          style={{ width: 56, minHeight: 52, fontSize: 21, flexShrink: 0 }}
        >
          ＋
        </button>
      </div>
    </div>
  );
}

export interface SetDraft {
  weightKg: string;
  reps: string;
  durationSec: string;
  rir: number | null;
  isWarmup: boolean;
  /** 本组备注（质量细节，例如「停顿约 2 秒」） */
  note: string;
  /** 质量是否达标。null = 还没记录 */
  qualityMet: boolean | null;
  /**
   * 对应计划第几行。number = 计划行；null = 明确的计划外；undefined =
   * 老数据、不碰这个字段（保存时也不会凭空写进去）
   */
  planRow: number | null | undefined;
}

export function SetEditor({
  metricType,
  equipment,
  draft,
  onSave,
  onDelete,
  onClose,
  title,
  planTarget,
}: {
  metricType: MetricType;
  equipment: Equipment;
  /** 初始草稿。编辑过程中的状态由组件内部维护，保存时才通过 onSave 交出去 */
  draft: SetDraft;
  onSave: (d: SetDraft) => void;
  onDelete?: () => void;
  onClose: () => void;
  title: string;
  /** 这一组对应的计划目标。有值时显示要求、质量开关与预填 */
  planTarget?: PlanSetTarget | undefined;
}) {
  // 草稿只在挂载时取一次。
  //
  // 不要用 effect 跟着 draft 走：调用方每次渲染都会现构造一个 draft 对象
  // （draftFromSet(editing.set)），依赖一换 effect 就把用户正在敲的数字整段
  // 冲回打开面板时的旧值。父页面里定时器每 20 秒走一次、liveQuery 一有写入
  // 就重渲染，打得越快越容易赶上下一次重渲染 —— 真机上表现就是「输着输着
  // 又跳回复制来的上一组」。换一组编辑靠调用方的 key 重新挂载。
  const [local, setLocal] = useState<SetDraft>(draft);

  const showWeight = metricType === 'weight_reps' || metricType === 'weight_time';
  const showReps = metricType === 'weight_reps' || metricType === 'reps_only';
  const showTime = metricType === 'time' || metricType === 'weight_time';

  const valid =
    (showWeight ? local.weightKg.trim() !== '' : true) &&
    (showReps ? local.reps.trim() !== '' : true) &&
    (showTime ? local.durationSec.trim() !== '' : true);

  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <div className="btn-row">
          {onDelete && (
            <button
              className="btn"
              style={{ color: 'var(--red)', borderColor: 'var(--border)' }}
              onClick={() => {
                onDelete();
                onClose();
              }}
            >
              删除
            </button>
          )}
          <button
            className="btn btn--primary btn--block"
            disabled={!valid}
            onClick={() => {
              onSave(local);
              onClose();
            }}
          >
            保存
          </button>
        </div>
      }
    >
      {planTarget && (
        <div
          style={{
            marginBottom: 16,
            padding: '10px 12px',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--surface-2)',
            border: '1px solid var(--border)',
          }}
        >
          <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginBottom: 4 }}>
            计划要求
          </div>
          <div style={{ fontSize: 15, fontWeight: 650 }}>
            {planSetTargetText(planTarget, metricType) || '完成这一组'}
          </div>
          {planTarget.note && (
            <div style={{ fontSize: 13.5, color: 'var(--gold)', marginTop: 4 }}>
              {planTarget.note}
            </div>
          )}
        </div>
      )}

      {showWeight && (
        <Stepper
          label="重量"
          suffix="kg"
          value={local.weightKg}
          // 一律用函数式更新：连打两个键时，第二次 onChange 必须叠在最新的
          // 草稿上，不能用渲染时闭包里那份旧的 —— 否则后一次会把前一个字符抹掉
          onChange={(v) => setLocal((prev) => ({ ...prev, weightKg: v }))}
          // 步长跟着器材走：杠铃最小 2.5kg（每边 1.25kg 片），哑铃 1kg，器械 5kg 一档
          step={WEIGHT_STEP[equipment] ?? 2.5}
        />
      )}
      {showReps && (
        <Stepper
          label="次数"
          suffix="次"
          value={local.reps}
          onChange={(v) => setLocal((prev) => ({ ...prev, reps: v }))}
          step={1}
          decimals={0}
          inputMode="numeric"
        />
      )}
      {showTime && (
        <Stepper
          label="时长"
          suffix="秒"
          value={local.durationSec}
          onChange={(v) => setLocal((prev) => ({ ...prev, durationSec: v }))}
          step={5}
          decimals={0}
          inputMode="numeric"
        />
      )}

      <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>
        RIR 剩余次数（可选）
      </div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        {[0, 1, 2, 3, 4, 5].map((r) => (
          <button
            key={r}
            className="btn"
            onClick={() =>
              setLocal((prev) => ({ ...prev, rir: prev.rir === r ? null : r }))
            }
            style={{
              flex: 1,
              minHeight: 44,
              background: local.rir === r ? 'var(--accent)' : 'var(--surface-2)',
              borderColor: local.rir === r ? 'var(--accent)' : 'var(--border)',
              fontWeight: 650,
            }}
          >
            {r}
          </button>
        ))}
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginBottom: 16, lineHeight: 1.5 }}>
        这组做完还剩几次力。0 表示力竭。留 1–3 次是增肌的常见练法，长期力竭会拖累恢复。
      </div>

      {planTarget && (
        <>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>
            质量达标（可选）
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            {(
              [
                [true, '达标'],
                [false, '没做到'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={label}
                className="btn"
                style={{
                  flex: 1,
                  minHeight: 44,
                  background: local.qualityMet === value ? 'var(--accent)' : 'var(--surface-2)',
                  borderColor: local.qualityMet === value ? 'var(--accent)' : 'var(--border)',
                  fontWeight: 650,
                }}
                onClick={() =>
                  setLocal((prev) => ({
                    ...prev,
                    qualityMet: prev.qualityMet === value ? null : value,
                  }))
                }
              >
                {label}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginBottom: 16, lineHeight: 1.5 }}>
            对照计划里这一组的质量要求（例如底部停顿）。再点一次可以取消记录。
          </div>
        </>
      )}

      <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>
        本组备注（可选）
      </div>
      <textarea
        className="input"
        value={local.note}
        onChange={(e) => setLocal((prev) => ({ ...prev, note: e.target.value }))}
        placeholder="例如：停顿约 2 秒"
        aria-label="本组备注"
        rows={2}
        style={{ resize: 'vertical', marginBottom: 16 }}
      />

      {/* 计划行必须是工作组：标成热身会让这一组不再算作完成计划行 */}
      {!planTarget && (
        <button
          className="row"
          style={{
            width: '100%',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--surface-2)',
          }}
          onClick={() => setLocal((prev) => ({ ...prev, isWarmup: !prev.isWarmup }))}
        >
          <div className="row__main">
            <div className="row__title">热身组</div>
            <div className="row__sub">不计入容量统计，也不会算作个人纪录</div>
          </div>
          <span className={`badge ${local.isWarmup ? 'badge--accent' : ''}`}>
            {local.isWarmup ? '是' : '否'}
          </span>
        </button>
      )}
    </Sheet>
  );
}

/** 从已有组生成编辑草稿 */
export function draftFromSet(s: SetEntry): SetDraft {
  return {
    weightKg: s.weightKg ? String(s.weightKg) : '',
    reps: s.reps ? String(s.reps) : '',
    durationSec: s.durationSec ? String(s.durationSec) : '',
    rir: s.rir ?? null,
    isWarmup: s.isWarmup,
    note: s.note ?? '',
    qualityMet: s.qualityMet ?? null,
    // 保留三态：老组 `planRow` 是 undefined，编辑时不要把它变成 null
    planRow: s.planRow,
  };
}

/** 还没做的计划行：用目标预填，质量与备注留空等用户判断 */
export function draftFromTarget(target: PlanSetTarget, planRow: number): SetDraft {
  return {
    weightKg: target.weightKg != null ? String(target.weightKg) : '',
    reps: target.reps != null ? String(target.reps) : '',
    durationSec: target.durationSec != null ? String(target.durationSec) : '',
    rir: target.rir ?? null,
    isWarmup: false,
    note: '',
    qualityMet: null,
    planRow,
  };
}

export function parseDraft(d: SetDraft): {
  weightKg: number;
  reps: number;
  durationSec: number | null;
  rir: number | null;
  isWarmup: boolean;
  note: string | undefined;
  qualityMet: boolean | null;
  planRow: number | null | undefined;
} {
  const note = d.note.trim();
  return {
    weightKg: Number(d.weightKg) || 0,
    reps: Number(d.reps) || 0,
    durationSec: d.durationSec.trim() === '' ? null : Number(d.durationSec) || 0,
    rir: d.rir,
    isWarmup: d.isWarmup,
    note: note ? note : undefined,
    qualityMet: d.qualityMet,
    planRow: d.planRow,
  };
}
