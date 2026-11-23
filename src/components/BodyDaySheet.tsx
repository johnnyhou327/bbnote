import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  deleteBodyMetric,
  deleteMeasure,
  getBodyMetricByDate,
  markGoalAchievements,
  updateSettings,
  upsertBodyMetric,
  upsertMeasure,
} from '../db/repo';
import { announceAchievements } from '../lib/achievementBanner';
import { SINGLE_COMPONENT_KEY, componentValue } from '../db/types';
import type { BodyMetric, DateStr, Measure, MeasureType, Sex } from '../db/types';
import { ConfirmSheet, Sheet } from './ui';
import { CaliperHelpSheet } from './CaliperHelpSheet';
import { useMeasureTypes, useMeasuresByDate, useSettings } from '../hooks/useData';
import { ageOn, todayStr } from '../lib/date';
import { CALIPER_SITES, caliperBodyFat, resolveCaliper, type CaliperMatch } from '../lib/bodyFat';

/**
 * 「记录这一天的身体数据」弹层：体重、体脂率、身高，以及所有已加入每日记录的指标。
 * 身体页右上角的「记录」用它 —— 一次把今天的一整套记完。
 *
 * **只管一整天，不管单项**。点某条历史记录（「最大握力 8月25日」）要改单独一项时
 * 走 `DayItemSheet`，那边不会顺手把体重体脂也写一遍。
 *
 * **日期由调用方持有**（`initialDate` + `onDateChange`），弹层自己不含日期 state。
 * 调用方要用 `key={日期}` 让弹层在换日期时整个重建，原因见下面那段注释 —— 这不是风格
 * 问题，写错了就会把用户报过的「体重被搬到别的日期」换个症状带回来。
 *
 * 数据全部加载完才挂载里面的表单，表单的初始值就从 props 同步读出来，
 * 于是完全没有「弹层先渲染、异步数据后到、于是输入框停在空值」这类竞态。
 */
export function BodyDaySheet({
  initialDate,
  onDateChange,
  onClose,
}: {
  initialDate: DateStr;
  /**
   * 用户把日期改成另一天。**调用方必须换 key 重建本组件**，不要只是改 initialDate。
   *
   * useLiveQuery 在 deps 变化时不把结果重置为 undefined（内部 hasResult 跨 deps 保留），
   * 所以「改日期后同一个实例继续渲染」的那一帧里，dayBody / measures 还是**上一天**的，
   * 下面那道 `if (!dayBody …) return null` 拦不住，带新 key 的表单会拿上一天的体重当
   * 自己的初值，然后写进新日期。换 key 重建之后，新实例的 deps 从出生到销毁都不变，
   * 陈旧值窗口根本不存在。
   */
  onDateChange: (date: DateStr) => void;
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

  // 皮褶体脂：自动认/指定/关掉都在 resolveCaliper 里，这里只管把结果传下去
  const sex = settings.sex ?? null;
  const age = settings.birthday ? ageOn(settings.birthday, new Date()) : null;
  const caliper = resolveCaliper(types, { sex, caliperTypeId: settings.caliperTypeId });

  // 皮褶那个指标即使没加入每日记录也要出现（用户手机上它就是 isTracked: false），
  // 否则整个弹层里看不到它、也就没法补录读数
  const tracked = types.filter((t) => t.isTracked);
  const formTypes =
    caliper && !tracked.some((t) => t.id === caliper.type.id)
      ? [...tracked, caliper.type]
      : tracked;

  return (
    <DayForm
      date={initialDate}
      onDateChange={onDateChange}
      body={dayBody.row}
      measures={measures}
      types={formTypes}
      caliper={caliper}
      sex={sex}
      age={age}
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
  date,
  onDateChange,
  body,
  measures,
  types,
  caliper,
  sex,
  age,
  settingsHeight,
  onClose,
}: {
  date: DateStr;
  onDateChange: (date: DateStr) => void;
  body: BodyMetric | undefined;
  measures: Measure[];
  /** 已跟踪的指标 ∪ 皮褶指标（即使它没加入每日记录） */
  types: MeasureType[];
  caliper: CaliperMatch | null;
  sex: Sex | null;
  age: number | null;
  settingsHeight: number | null;
  onClose: () => void;
}) {
  const [weight, setWeight] = useState(body?.weightKg ? String(body.weightKg) : '');
  const [fat, setFat] = useState(body?.bodyFatPct ? String(body.bodyFatPct) : '');
  const [height, setHeight] = useState(
    settingsHeight ? String(settingsHeight) : body?.heightCm ? String(body.heightCm) : '',
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showCaliperHelp, setShowCaliperHelp] = useState(false);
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

  // 皮褶那块是单独一块，通用「其他指标」里要把它去掉，否则同一项出现两次
  const genericTypes = caliper ? types.filter((t) => t.id !== caliper.type.id) : types;
  const caliperLabels = caliper ? CALIPER_SITES[caliper.matchedSex].labels : null;
  const caliperNums = caliper
    ? caliper.keys.map((k) => toNum(cells[cellKey(caliper.type.id, k)] ?? ''))
    : [];
  // 三处都填了才现算。估算值只用于显示，保存时写回库里的仍然只有那三个读数
  const caliperEstimate =
    caliper && sex && age !== null && caliperNums.length === 3 && caliperNums.every((v) => v !== null)
      ? caliperBodyFat([caliperNums[0]!, caliperNums[1]!, caliperNums[2]!], age, sex)
      : null;
  const caliperHint = !caliper
    ? null
    : !sex
      ? '先在 设置 › 个人 里填性别和生日，才能估算。'
      : age === null
        ? '先在 设置 › 个人 里填生日，年龄要进公式。'
        : null;

  const bodyCells = [weight, fat];
  const allCells = [...bodyCells, ...types.flatMap((t) => t.components.map((c) => cells[cellKey(t.id, c.key)] ?? ''))];
  const anythingFilled = allCells.some((s) => !isBlank(s));
  const hasExisting = Boolean(body) || measures.length > 0;
  // 全空时不给保存。整屏都空着按下保存，本来就是「这一天什么都没有」的意思 ——
  // 那件事归「删除」按钮管，两条路径各有各的名字，用户不用猜按下哪个会发生什么。
  // （以前允许全空保存，看起来无害，但它正是「点错了就悄悄删掉一天」的入口）
  const valid = !allCells.some(isBad) && anythingFilled;
  // 将来那一天不给存：日期框的 max 只是 UI 提示，不是校验
  const futureDate = date > todayStr();

  const save = () => {
    const weightKg = toNum(weight);
    const bodyFatPct = toNum(fat);
    const nextHeight = toNum(height);

    void (async () => {
      // 1. 体重那一行。两个字段都空、而且原本也没有 —— 不写。
      //    否则「只记了握力」的那天会凭空多出一条空体重记录。
      //    原本有、现在两项都留空 = 这天没量体重，把那一条去掉 —— 和下面指标「留空
      //    就是没测」是同一套语义，不搞两套。
      //    （「整屏全空」这种情况到不了这里：全空时保存按钮是禁用的，那种意图归「删除」）
      if (weightKg !== null || bodyFatPct !== null) {
        await upsertBodyMetric(date, { weightKg, bodyFatPct });
      } else if (body) {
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

      // 3. 身高一年也不变一次，所以存在设置里，不作为每日观测的指标。
      //    BMI 由它和体重实时算出来
      if (nextHeight !== null && nextHeight !== settingsHeight) {
        await updateSettings({ heightCm: nextHeight });
      }

      // 体重/体脂可能刚好把某个目标推过线。达标是锁存的：这里写的达标日
      // 之后不会再被回弹的读数抹掉
      announceAchievements(await markGoalAchievements());
      onClose();
    })();
  };

  /** 删除这天的全部数据。原来躺在 save() 的一条分支里，现在只有这一个入口 */
  const removeDay = () => {
    void (async () => {
      if (body) await deleteBodyMetric(body.id);
      for (const m of measures) await deleteMeasure(m.id);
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
          <button
            className="btn btn--primary btn--block"
            disabled={!valid || futureDate}
            onClick={save}
          >
            保存
          </button>
        </div>
      }
    >
      <div className="field" style={{ padding: '0 0 4px' }}>
        <div className="field__label">日期</div>
        <input
          className="input"
          type="date"
          value={date}
          max={todayStr()}
          aria-label="日期"
          onChange={(e) => {
            // 日期框在部分状态下会先给出空串（用户正在改），那不是一次「换一天」
            if (e.target.value) onDateChange(e.target.value);
          }}
          style={{ width: 160 }}
        />
      </div>
      {/* 换日期不是「把这些数搬过去」，是「换一个编辑对象」：表单会重新载入新那天的数据，
          原来那天一条都不会少。不写清楚的话，用户会以为自己在搬数据 */}
      <div style={{ marginBottom: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
        改日期只是换一天来编辑，原来那天的记录不会动。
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

      {genericTypes.length > 0 && (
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
          {genericTypes.map((type) => (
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

      {/* 皮褶体脂单独一块：三项读数照常落库（upsertMeasure 走 types 里的这一项），
          估算值只是现算出来的显示，不写进 BodyMetric.bodyFatPct */}
      {caliper && caliperLabels && (
        <>
          <div
            style={{
              marginTop: 18,
              marginBottom: 10,
              paddingTop: 12,
              borderTop: '1px solid var(--border)',
              fontSize: 13.5,
              color: 'var(--text-faint)',
            }}
          >
            皮褶体脂 · {caliper.type.label}
            <button
              className="btn btn--ghost"
              style={{ minHeight: 30, fontSize: 13, marginLeft: 8, padding: '0 8px' }}
              onClick={() => setShowCaliperHelp(true)}
            >
              怎么算的 ›
            </button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {caliper.keys.map((key, i) => (
              <div key={key} style={{ flex: '1 1 calc(33% - 7px)', minWidth: 0 }}>
                <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginBottom: 4 }}>
                  {caliperLabels[i]}
                </div>
                <input
                  className="input input--num"
                  inputMode="decimal"
                  value={cells[cellKey(caliper.type.id, key)] ?? ''}
                  aria-label={`${caliper.type.label} ${caliperLabels[i]}`}
                  placeholder="未测"
                  style={{ width: '100%' }}
                  onChange={(e) =>
                    setCells((prev) => ({
                      ...prev,
                      [cellKey(caliper.type.id, key)]: e.target.value,
                    }))
                  }
                />
              </div>
            ))}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 8,
              marginTop: 10,
              fontSize: 13.5,
              color: caliperEstimate !== null ? 'var(--text)' : 'var(--text-faint)',
            }}
          >
            <span>估算体脂</span>
            <span
              className="num"
              style={{
                fontSize: 20,
                fontWeight: 700,
                color: caliperEstimate !== null ? 'var(--accent)' : 'var(--text-faint)',
              }}
            >
              {caliperEstimate !== null ? `≈ ${caliperEstimate.toFixed(1)}%` : '—'}
            </span>
          </div>
          <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            {caliperHint ??
              '单位是毫米。三处读数是正式记录，体脂率只是按公式现算的估算值（误差 ±3–5%）。'}
          </div>
        </>
      )}
    </Sheet>

    {/* 确认框与记录弹层平级，不嵌在它里面 —— Sheet 是 fixed + z-index 定位的，
        嵌进去会落进父层的堆叠上下文，遮罩盖不住下面那张表 */}
    {showCaliperHelp && caliper && sex && (
      <CaliperHelpSheet
        sex={sex}
        age={age}
        sitesMm={
          caliperNums.length === 3 && caliperNums.every((v): v is number => v !== null)
            ? [caliperNums[0]!, caliperNums[1]!, caliperNums[2]!]
            : undefined
        }
        onClose={() => setShowCaliperHelp(false)}
      />
    )}

    {confirmDelete && (
      <ConfirmSheet
        title="删除这天的记录"
        message={`将删除 ${date} 的体重、体脂和当天记录的全部指标。`}
        confirmLabel="删除"
        danger
        onConfirm={removeDay}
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
