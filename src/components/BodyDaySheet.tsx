import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  deleteBodyMetric,
  deleteMeasure,
  getBodyMetricByDate,
  updateSettings,
  upsertBodyMetric,
  upsertMeasure,
} from '../db/repo';
import { SINGLE_COMPONENT_KEY, componentValue } from '../db/types';
import type { BodyMetric, DateStr, ID, Measure, MeasureType } from '../db/types';
import { ConfirmSheet, Sheet } from './ui';
import { useMeasureTypes, useMeasuresByDate, useSettings } from '../hooks/useData';
import { todayStr } from '../lib/date';

/**
 * 「记录这一天的身体数据」弹层。
 *
 * 它管一天的**全部**身体数据：体重、体脂率、身高，以及所有已加入每日记录的指标。
 * 按日期做身份，而不是按某一条记录 —— 所以指标详情页和历史列表点某一天进来，
 * 用的是同一个弹层，改数据只有这一个入口。
 *
 * 数据全部加载完才挂载里面的表单，表单的初始值就从 props 同步读出来，
 * 于是完全没有「弹层先渲染、异步数据后到、于是输入框停在空值」这类竞态。
 */
export function BodyDaySheet({
  initialDate,
  focusTypeId,
  onClose,
}: {
  initialDate: DateStr;
  /**
   * 强制把这个指标放进来，即使它没有加入每日记录。
   * 从某个指标自己的详情页进来时用 —— 那边点「记录」的意图很明确，
   * 要是弹层里压根没有它的输入框，这一下就等于什么都没发生
   */
  focusTypeId?: ID;
  onClose: () => void;
}) {
  // 包一层对象：useLiveQuery 加载中返回 undefined，而「那天没有记录」也返回 undefined，
  // 包成 { row } 才能把这两件事分开
  const dayBody = useLiveQuery(async () => ({ row: await getBodyMetricByDate(initialDate) }), [initialDate]);
  const measures = useMeasuresByDate(initialDate);
  const types = useMeasureTypes();
  const settings = useSettings();

  if (!dayBody || measures === undefined || types === undefined || settings === undefined) {
    return null;
  }

  return (
    <DayForm
      initialDate={initialDate}
      body={dayBody.row}
      measures={measures}
      types={types.filter((t) => t.isTracked || t.id === focusTypeId)}
      settingsHeight={settings.heightCm ?? null}
      onClose={onClose}
    />
  );
}

const isBlank = (s: string) => s.trim() === '';
/** 填了但不合法（不是有限数、或不是正数）。留空是合法的，等于「这项没测」 */
const isBad = (s: string) => !isBlank(s) && !(Number.isFinite(Number(s)) && Number(s) > 0);
const toNum = (s: string): number | null => (isBlank(s) || isBad(s) ? null : Number(s));

const cellKey = (typeId: string, componentKey: string) => `${typeId}:${componentKey}`;

function DayForm({
  initialDate,
  body,
  measures,
  types,
  settingsHeight,
  onClose,
}: {
  initialDate: DateStr;
  body: BodyMetric | undefined;
  measures: Measure[];
  types: MeasureType[];
  settingsHeight: number | null;
  onClose: () => void;
}) {
  const [date, setDate] = useState(initialDate);
  const [weight, setWeight] = useState(body?.weightKg ? String(body.weightKg) : '');
  const [fat, setFat] = useState(body?.bodyFatPct ? String(body.bodyFatPct) : '');
  const [height, setHeight] = useState(
    settingsHeight ? String(settingsHeight) : body?.heightCm ? String(body.heightCm) : '',
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [cells, setCells] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const m of measures) {
      const type = types.find((t) => t.id === m.typeId);
      if (!type) continue;
      for (const c of type.components) {
        const v = componentValue(m, c.key);
        if (v !== null) init[cellKey(m.typeId, c.key)] = String(v);
      }
    }
    return init;
  });

  const bodyCells = [weight, fat];
  const allCells = [...bodyCells, ...types.flatMap((t) => t.components.map((c) => cells[cellKey(t.id, c.key)] ?? ''))];
  const anythingFilled = allCells.some((s) => !isBlank(s));
  // 有东西可清空也算「可保存」：把某天记错的值全删掉是正当操作
  const hasExisting = Boolean(body) || measures.length > 0;
  const valid = !allCells.some(isBad) && (anythingFilled || hasExisting);

  const save = () => {
    const weightKg = toNum(weight);
    const bodyFatPct = toNum(fat);
    const nextHeight = toNum(height);
    const moved = date !== initialDate;

    void (async () => {
      // 1. 体重那一行。两个字段都空、而且原本也没有 —— 不写。
      //    否则「只记了握力」的那天会凭空多出一条空体重记录
      if (weightKg !== null || bodyFatPct !== null) {
        await upsertBodyMetric(date, { weightKg, bodyFatPct });
      } else if (body) {
        // 原本有、现在清空了：留一条空记录会让「那天到底记没记」说不清
        await deleteBodyMetric(body.id);
      }

      // 2. 各项指标。整份覆盖：填了的写进去，空的传 null 由 repo 剔除；
      //    一项都没填就把那天的这条记录软删除
      for (const type of types) {
        const values: Record<string, number | null> = {};
        for (const c of type.components) {
          values[c.key] = toNum(cells[cellKey(type.id, c.key)] ?? '');
        }
        await upsertMeasure(date, type.id, values);
      }

      // 3. 改了日期 = 把这条记录搬过去。旧日期上不能原样再留一份
      if (moved) {
        if (body) await deleteBodyMetric(body.id);
        for (const m of measures) await deleteMeasure(m.id);
      }

      // 身高一年也不变一次，所以存在设置里，不作为每日观测的指标。
      // BMI 由它和体重实时算出来
      if (nextHeight !== null && nextHeight !== settingsHeight) {
        await updateSettings({ heightCm: nextHeight });
      }
      onClose();
    })();
  };

  return (
    <>
    <Sheet
      title="记录身体数据"
      onClose={onClose}
      footer={
        <div className="btn-row">
          {/* 只有那天确实有东西才给删。删的是这一天的全部数据，不只是体重 ——
              所以文案说的是「这天的记录」，不是「体重」 */}
          {hasExisting && (
            <button
              className="btn"
              style={{ color: 'var(--red)', borderColor: 'var(--border)' }}
              onClick={() => setConfirmDelete(true)}
            >
              删除
            </button>
          )}
          <button className="btn btn--primary btn--block" disabled={!valid} onClick={save}>
            保存
          </button>
        </div>
      }
    >
      <div className="field" style={{ padding: '0 0 12px' }}>
        <div className="field__label">日期</div>
        <input
          className="input"
          type="date"
          value={date}
          max={todayStr()}
          aria-label="日期"
          onChange={(e) => setDate(e.target.value)}
          style={{ width: 160 }}
        />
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

      <div className="field" style={{ padding: '0 0 12px' }}>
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

      <div className="field" style={{ padding: types.length > 0 ? '0 0 12px' : 0 }}>
        <div className="field__label">身高</div>
        <input
          className="input input--num"
          inputMode="decimal"
          value={height}
          aria-label="身高"
          onChange={(e) => setHeight(e.target.value)}
          placeholder="175"
        />
        <span className="field__suffix">cm</span>
      </div>

      <div style={{ marginTop: 4, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
        身高存在设置里，只需要填一次，用来算 BMI。
      </div>

      {types.length > 0 && (
        <>
          <div
            style={{
              marginTop: 18,
              marginBottom: 12,
              paddingTop: 12,
              borderTop: '1px solid var(--border)',
              fontSize: 13.5,
              color: 'var(--text-faint)',
            }}
          >
            其他指标
          </div>
          {types.map((type) => (
            <div key={type.id} style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 13.5, color: 'var(--text-dim)', marginBottom: 6 }}>
                {type.label}
                {type.unit && (
                  <span style={{ color: 'var(--text-faint)', marginLeft: 5 }}>{type.unit}</span>
                )}
              </div>
              {/* 两个分项并排，三四个折成两行 —— 四项挤在一行里手机上点不准 */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                {type.components.map((c) => {
                  const multi = type.components.length > 1 && !isBlank(c.label);
                  return (
                    <div key={c.key} style={{ flex: '1 1 calc(50% - 5px)', minWidth: 0 }}>
                      {multi && (
                        <div
                          style={{
                            fontSize: 12.5,
                            color: 'var(--text-faint)',
                            marginBottom: 4,
                          }}
                        >
                          {c.label}
                        </div>
                      )}
                      <input
                        className="input input--num"
                        inputMode="decimal"
                        value={cells[cellKey(type.id, c.key)] ?? ''}
                        aria-label={multi ? `${type.label} ${c.label}` : type.label}
                        placeholder="未测"
                        style={{ width: '100%' }}
                        onChange={(e) =>
                          setCells((prev) => ({
                            ...prev,
                            [cellKey(type.id, c.key)]: e.target.value,
                          }))
                        }
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </>
      )}
    </Sheet>

    {/* 确认框与记录弹层平级，不嵌在它里面 —— Sheet 是 fixed + z-index 定位的，
        嵌进去会落进父层的堆叠上下文，遮罩盖不住下面那张表 */}
    {confirmDelete && (
      <ConfirmSheet
        title="删除这天的记录"
        message={`将删除 ${initialDate} 的体重、体脂和当天记录的全部指标。`}
        confirmLabel="删除"
        danger
        onConfirm={() => {
          void (async () => {
            if (body) await deleteBodyMetric(body.id);
            for (const m of measures) await deleteMeasure(m.id);
            onClose();
          })();
        }}
        onClose={() => setConfirmDelete(false)}
      />
    )}
    </>
  );
}

/** 单值指标的展示名：分项名是空串时退回指标名 */
export function componentLabel(type: MeasureType, componentKey: string): string {
  if (componentKey === SINGLE_COMPONENT_KEY) return type.label;
  const c = type.components.find((x) => x.key === componentKey);
  return c && !isBlank(c.label) ? c.label : type.label;
}
