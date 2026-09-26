import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { deleteBodyMetric, deleteMeasure, getBodyMetricByDate, upsertBodyMetric, upsertMeasure } from '../db/repo';
import { componentValue } from '../db/types';
import type { DateStr, ID, Measure, MeasureType } from '../db/types';
import { ConfirmSheet, Sheet } from './ui';
import { useMeasureTypes, useMeasuresByDate } from '../hooks/useData';
import { todayStr } from '../lib/date';

/**
 * 「改这一项」弹层：一次只编辑一样东西 —— 某一天的体重体脂，或者某一天的某一个指标。
 *
 * 它是为了修 `BodyDaySheet` 那个「管一整天」的毛病而存在的：用户点一条历史握力记录，
 * 想改的就是握力；弹层里却摆着体重、体脂、身高和当天所有指标，而那是一个**整天**的
 * 表单（改日期会把整套数据搬走、把体重留空会把那天的体重删掉）。两件事混在一起，
 * 结果就是「想补一条历史握力，必须先填当天的体重体脂」。
 *
 * 这一版的规矩很硬：**只写 target 指的这项**，一个字节都不碰同一天的其他数据。
 *
 * 日期同样由调用方持有并用 `key={日期}` 重建，理由见 `BodyDaySheet` 的注释 ——
 * useLiveQuery 换 deps 不会重置结果，同一个实例接着渲染会拿到上一天的值。
 */
type CommonProps = {
  initialDate: DateStr;
  onDateChange: (date: DateStr) => void;
  onClose: () => void;
};

type DayItemSheetProps = CommonProps &
  (
    | { target: { kind: 'body' }; typeId?: undefined }
    | { target: { kind: 'measure'; typeId: ID } }
  );

export function DayItemSheet({ initialDate, onDateChange, onClose, target }: DayItemSheetProps) {
  // 分派在这里做，两个子组件各自收自己那套 props —— 直接把联合类型透下去的话，
  // 子组件里的 props.target 还是联合类型，拿不到 typeId
  return target.kind === 'body' ? (
    <BodyItemForm initialDate={initialDate} onDateChange={onDateChange} onClose={onClose} />
  ) : (
    <MeasureItemForm
      initialDate={initialDate}
      onDateChange={onDateChange}
      onClose={onClose}
      typeId={target.typeId}
    />
  );
}

const isBlank = (s: string) => s.trim() === '';
/** 填了但不合法（不是有限数、或不是正数）。留空是合法的，等于「这项没测」 */
const isBad = (s: string) => !isBlank(s) && !(Number.isFinite(Number(s)) && Number(s) > 0);
const toNum = (s: string): number | null => (isBlank(s) || isBad(s) ? null : Number(s));

/**
 * 日期字段。三个弹层共用同一套写法。
 *
 * `value` 直接用 props 里的日期（本组件不含日期 state），改动交给 `onDateChange`，
 * 由调用方换 key 重建 —— 换日期 = 换一个编辑对象，不是把数据搬过去。
 */
function DateField({ date, onDateChange }: { date: DateStr; onDateChange: (d: DateStr) => void }) {
  return (
    <div className="field" style={{ padding: '0 0 4px' }}>
      <div className="field__label">日期</div>
      <input
        className="input"
        type="date"
        value={date}
        max={todayStr()}
        aria-label="日期"
        onChange={(e) => {
          // 日期框在用户改的过程中会先给出空串，那不是一次「换一天」
          if (e.target.value) onDateChange(e.target.value);
        }}
        style={{ width: 160 }}
      />
    </div>
  );
}

/** footer 里那对按钮：左边「删除」（有记录才给），右边「保存」 */
function Footer({
  canDelete,
  canSave,
  onDelete,
  onSave,
}: {
  canDelete: boolean;
  canSave: boolean;
  onDelete: () => void;
  onSave: () => void;
}) {
  return (
    <div className="btn-row">
      {canDelete && (
        <button
          className="btn"
          style={{ color: 'var(--red)', borderColor: 'var(--border)' }}
          onClick={onDelete}
        >
          删除
        </button>
      )}
      <button className="btn btn--primary btn--block" disabled={!canSave} onClick={onSave}>
        保存
      </button>
    </div>
  );
}

/** 体重 + 体脂。身体页的体重记录行点进来就是它 */
function BodyItemForm({ initialDate, onDateChange, onClose }: CommonProps) {
  // 包成 { row } 才能把「加载中」和「那天没有记录」分开
  const day = useLiveQuery(
    async () => ({ row: await getBodyMetricByDate(initialDate) }),
    [initialDate],
  );
  if (!day) return null;

  return (
    <BodyItemFields
      date={initialDate}
      onDateChange={onDateChange}
      existing={day.row}
      onClose={onClose}
    />
  );
}

function BodyItemFields({
  date,
  onDateChange,
  existing,
  onClose,
}: {
  date: DateStr;
  onDateChange: (d: DateStr) => void;
  existing: { id: ID; weightKg?: number | null; bodyFatPct?: number | null } | undefined;
  onClose: () => void;
}) {
  const [weight, setWeight] = useState(existing?.weightKg ? String(existing.weightKg) : '');
  const [fat, setFat] = useState(existing?.bodyFatPct ? String(existing.bodyFatPct) : '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const cells = [weight, fat];
  const filled = cells.some((s) => !isBlank(s));
  // 全空且原本有记录 → 保存禁用，只留「删除」。否则「清空 + 保存」等于一次
  // 不吭声的删除，而用户可能只是在重填
  const canSave = !cells.some(isBad) && filled && date <= todayStr();

  const save = () => {
    void (async () => {
      // 只写这一行。不碰指标，也不碰别的日期
      await upsertBodyMetric(date, { weightKg: toNum(weight), bodyFatPct: toNum(fat) });
      onClose();
    })();
  };

  return (
    <>
      <Sheet
        title="记录体重体脂"
        onClose={onClose}
        footer={
          <Footer
            canDelete={Boolean(existing)}
            canSave={canSave}
            onDelete={() => setConfirmDelete(true)}
            onSave={save}
          />
        }
      >
        <DateField date={date} onDateChange={onDateChange} />
        <div style={{ marginBottom: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
          改日期只是换一天来编辑，原来那天的记录不会动。这里只改体重和体脂，不碰当天的指标。
        </div>

        <div className="field" style={{ padding: '0 0 12px' }}>
          <div className="field__label">体重</div>
          <input
            className="input input--num"
            inputMode="decimal"
            value={weight}
            aria-label="体重"
            onChange={(e) => setWeight(e.target.value)}
            placeholder="65.0"
            autoFocus
          />
          <span className="field__suffix">kg</span>
        </div>

        <div className="field">
          <div className="field__label">体脂率</div>
          <input
            className="input input--num"
            inputMode="decimal"
            value={fat}
            aria-label="体脂率"
            onChange={(e) => setFat(e.target.value)}
            placeholder="可留空"
          />
          <span className="field__suffix">%</span>
        </div>
      </Sheet>

      {/* 确认框与 Sheet 平级，不嵌在它里面：Sheet 是 fixed + z-index 定位的，
          嵌进去会落进父层的堆叠上下文，遮罩盖不住下面那张表 */}
      {confirmDelete && existing && (
        <ConfirmSheet
          title="删除这天的体重体脂"
          message={`将删除 ${date} 的体重和体脂记录。当天的指标不受影响。`}
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void (async () => {
              await deleteBodyMetric(existing.id);
              onClose();
            })();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}

/** 某一个指标。指标详情页的历史行和「记录」按钮点进来都是它 */
function MeasureItemForm({ initialDate, onDateChange, onClose, typeId }: CommonProps & { typeId: ID }) {
  // 含归档：归档不影响「改历史记录」，而默认那档会把归档的排除掉，
  // 于是从归档指标的历史行进来看不到 type —— 今天的实现是靠 focusTypeId 硬塞进来
  const types = useMeasureTypes(true);
  const measures = useMeasuresByDate(initialDate);

  if (types === undefined || measures === undefined) return null;

  const type = types.find((t) => t.id === typeId);
  if (!type) {
    return (
      <Sheet title="指标" onClose={onClose}>
        <div style={{ fontSize: 15, color: 'var(--text-dim)' }}>
          找不到这个指标，它可能已经被删除了。
        </div>
      </Sheet>
    );
  }

  const existing = measures.find((m) => m.typeId === type.id);
  return (
    <MeasureItemFields
      date={initialDate}
      onDateChange={onDateChange}
      type={type}
      existing={existing}
      onClose={onClose}
    />
  );
}

function MeasureItemFields({
  date,
  onDateChange,
  type,
  existing,
  onClose,
}: {
  date: DateStr;
  onDateChange: (d: DateStr) => void;
  type: MeasureType;
  existing: Measure | undefined;
  onClose: () => void;
}) {
  const [cells, setCells] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const c of type.components) {
      const v = componentValue(existing, c.key);
      if (v !== null) init[c.key] = String(v);
    }
    return init;
  });
  const [confirmDelete, setConfirmDelete] = useState(false);

  const all = type.components.map((c) => cells[c.key] ?? '');
  const filled = all.some((s) => !isBlank(s));
  const canSave = !all.some(isBad) && filled && date <= todayStr();

  const save = () => {
    void (async () => {
      // upsertMeasure 是**整行覆盖**：少传的分项会被抹掉，所以这里把该指标的
      // 全部分项一起提交（上面也把全部分项都渲染出来、都回填了）。
      // 只改右手而把左手抹掉，就是这么来的
      const values: Record<string, number | null> = {};
      for (const c of type.components) values[c.key] = toNum(cells[c.key] ?? '');
      await upsertMeasure(date, type.id, values);
      onClose();
    })();
  };

  return (
    <>
      <Sheet
        title={`记录${type.label}`}
        onClose={onClose}
        footer={
          <Footer
            canDelete={Boolean(existing)}
            canSave={canSave}
            onDelete={() => setConfirmDelete(true)}
            onSave={save}
          />
        }
      >
        <DateField date={date} onDateChange={onDateChange} />
        <div style={{ marginBottom: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
          改日期只是换一天来编辑，原来那天的记录不会动。这里只改「{type.label}」这一项。
        </div>

        {type.components.map((c, i) => {
          // 分项名不能空口说「左手」—— 单独看挺好，但读屏软件读出来就没了归属。
          // 和整日弹层同一个规则：多分项写「最大握力 左手」，单值指标就写指标名
          const multiLabel = type.components.length > 1 && !isBlank(c.label);
          return (
            <div key={c.key} className="field" style={{ padding: i === 0 ? '0 0 12px' : 0 }}>
              <div className="field__label">{multiLabel ? c.label : type.label}</div>
              <input
                className="input input--num"
                inputMode="decimal"
                value={cells[c.key] ?? ''}
                aria-label={multiLabel ? `${type.label} ${c.label}` : type.label}
                onChange={(e) => setCells((prev) => ({ ...prev, [c.key]: e.target.value }))}
                placeholder="未测"
                autoFocus={i === 0}
              />
              {type.unit && <span className="field__suffix">{type.unit}</span>}
            </div>
          );
        })}
      </Sheet>

      {confirmDelete && existing && (
        <ConfirmSheet
          title={`删除这天的${type.label}`}
          message={`将删除 ${date} 的${type.label}记录。当天的体重和其他指标不受影响。`}
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void (async () => {
              await deleteMeasure(existing.id);
              onClose();
            })();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
