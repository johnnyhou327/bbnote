import { useMemo, useState } from 'react';
import {
  createMeasureType,
  deleteMeasureType,
  renameComponentLabel,
  setDerivedAgg,
  setMeasureTypeTracked,
  updateMeasureType,
  updateSettings,
} from '../db/repo';
import {
  DERIVED_AGGS,
  DERIVED_AGG_LABEL,
  MAX_COMPONENTS,
  MEASURE_CATEGORY_LABEL,
  componentValue,
  type DateStr,
  type DerivedAgg,
  type ID,
  type MeasureCategory,
  type MeasureType,
} from '../db/types';
import { ChipGroup, ConfirmSheet, Empty, Header, Sheet, Stat, StatRow } from '../components/ui';
import { AppIcon } from '../components/icons';
import { Legend, LineChart, type LineSeries } from '../components/charts/LineChart';
import { seriesColor } from '../components/charts/chartUtils';
import { componentLabel } from '../components/BodyDaySheet';
import { CaliperHelpSheet } from '../components/CaliperHelpSheet';
import { DayItemSheet } from '../components/DayItemSheet';
import {
  useDerivedValues,
  useLatestMeasureByType,
  useMeasureTypes,
  useMeasuresOfType,
  useSettings,
} from '../hooks/useData';
import { useNav } from '../nav';
import { ageOn, fromDateStr, humanDay, todayStr } from '../lib/date';
import { caliperBodyFat, matchCaliperSites, resolveCaliper } from '../lib/bodyFat';
import { describeDerived } from '../lib/derivedMetrics';

const CATEGORIES = Object.keys(MEASURE_CATEGORY_LABEL) as MeasureCategory[];
const DECIMALS: number[] = [0, 1, 2];
/** 分项数选项直接由上限推出，不另写一份常量，免得两处慢慢对不上 */
const COMPONENT_COUNTS = Array.from({ length: MAX_COMPONENTS }, (_, i) => i + 1);

/**
 * 分项摘要，如「左手 / 右手 · kg」。单值指标只显示单位。
 *
 * 只在**还没有记录**时才显示。有值的时候，formatValues 的输出里已经带了分项名和
 * 单位（「左手 46.0 · 右手 51.0 kg」），再拼一遍摘要就成了
 * 「左手 46.0 · 右手 51.0 kg · 左手 / 右手 · kg」—— 单位写两遍，还把行尾挤成省略号
 */
function describe(type: MeasureType): string {
  const parts: string[] = [];
  if (type.components.length > 1) {
    const names = type.components.map((c) => c.label).filter((l) => l.trim() !== '');
    if (names.length > 0) parts.push(names.join(' / '));
  }
  if (type.unit) parts.push(type.unit);
  return parts.join(' · ');
}

/** 一组数值的紧凑写法，如「左手 52.5 · 右手 55.0 kg」。没有值则返回 null */
function formatValues(
  type: MeasureType,
  values: Record<string, number> | undefined,
): string | null {
  if (!values) return null;
  const multi = type.components.length > 1;
  const parts = type.components
    .map((c) => {
      const v = values[c.key];
      if (typeof v !== 'number') return null;
      const n = v.toFixed(type.decimals);
      return multi ? `${componentLabel(type, c.key)} ${n}` : n;
    })
    .filter((s): s is string => s !== null);
  if (parts.length === 0) return null;
  return `${parts.join(' · ')}${type.unit ? ` ${type.unit}` : ''}`;
}

// ─────────────────────────────────────────────────────────
// 指标库
// ─────────────────────────────────────────────────────────

export function MeasureTypesScreen() {
  const nav = useNav();
  const types = useMeasureTypes(true);
  const latest = useLatestMeasureByType();
  const derivedValues = useDerivedValues();
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const { active, archived } = useMemo(() => {
    const list = types ?? [];
    return {
      active: list.filter((t) => !t.isArchived),
      archived: list.filter((t) => t.isArchived),
    };
  }, [types]);

  const groups = useMemo(() => {
    const map = new Map<MeasureCategory, MeasureType[]>();
    for (const t of active) {
      const arr = map.get(t.category) ?? [];
      arr.push(t);
      map.set(t.category, arr);
    }
    return [...map.entries()];
  }, [active]);

  const trackedCount = active.filter((t) => t.isTracked).length;

  const row = (type: MeasureType) => {
    // 自动计算的指标没有自己的记录，值要从派生引擎里取
    const derived = type.derived ? derivedValues?.get(type.id) : undefined;
    const values = formatValues(type, derived ? derived.values : latest?.get(type.id)?.values);
    const summary = describe(type);
    return (
      <div className="row" key={type.id}>
        {/* 点整行 = 看这个指标的详情；尾部按钮 = 加入/移出每日记录。
            两个点击目标职责分开，不重叠 —— 在手机上挨着放，合成一个必然误触 */}
        <button
          className="row__main"
          style={{ textAlign: 'left' }}
          onClick={() => nav.push({ name: 'measure-detail', typeId: type.id })}
          aria-label={`查看 ${type.label}`}
        >
          <div className="row__title">
            {type.label}
            {type.derived && (
              <span className="badge" style={{ marginLeft: 6 }}>
                计算
              </span>
            )}
            {type.isArchived && (
              <span className="badge" style={{ marginLeft: 6 }}>
                已归档
              </span>
            )}
          </div>
          <div className="row__sub">
            {type.derived
              ? (values ?? '还没有可算的数据')
              : (values ?? (summary ? `还没有记录 · ${summary}` : '还没有记录'))}
          </div>
        </button>
        {/* 自动计算的指标不进每日记录，没有这个开关 */}
        {!type.derived && (
          <button
            className="btn btn--ghost"
            style={{
              minHeight: 36,
              fontSize: 14.5,
              padding: '0 10px',
              flexShrink: 0,
              color: type.isTracked ? 'var(--accent)' : 'var(--text-faint)',
            }}
            aria-label={type.isTracked ? `移出每日记录：${type.label}` : `加入每日记录：${type.label}`}
            onClick={() => void setMeasureTypeTracked(type.id, !type.isTracked)}
          >
            {type.isTracked ? '✓ 每日' : '＋ 每日'}
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      <Header
        title="指标库"
        sub={trackedCount > 0 ? `${trackedCount} 项加入每日记录` : '还没有加入每日记录'}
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
        <div style={{ fontSize: 13.5, color: 'var(--text-dim)', lineHeight: 1.7, padding: '0 2px' }}>
          点「＋ 每日」把指标放进每天的记录弹层，之后记身体数据时顺手就能填。
          只是偶尔看一眼的，不加也不影响在这里查历史。
        </div>
        {active.some((t) => t.derived) && (
          <div style={{ fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.7, padding: '0 2px' }}>
            带「计算」标记的指标不是手输的：每次打开都按来源指标的历史现算，
            改了历史记录它会立刻跟着变。
          </div>
        )}

        {groups.map(([category, list]) => (
          <div key={category}>
            <div className="section-label">{MEASURE_CATEGORY_LABEL[category]}</div>
            <div className="card card--flush">{list.map(row)}</div>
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
                {archived.map(row)}
              </div>
            )}
          </>
        )}
      </div>

      {creating && <MeasureTypeEditor onClose={() => setCreating(false)} />}
    </>
  );
}

// ─────────────────────────────────────────────────────────
// 指标详情
// ─────────────────────────────────────────────────────────

export function MeasureDetailScreen({ typeId }: { typeId: ID }) {
  const nav = useNav();
  const types = useMeasureTypes(true);
  const measures = useMeasuresOfType(typeId);
  /**
   * 弹层按「哪一天」打开，null = 关着。
   *
   * 原来是 `recording: boolean` + `initialDate={latest?.date ?? todayStr()}`，
   * 于是两个入口都落到**最新那条记录的日期**上：
   *
   * - 点「记录」想记今天，实际打开的是上次那天，保存后把上次的值改掉 ——
   *   历史永远加不出新的一天，用户看到的就是「每次只刷新最新值」；
   * - 点历史里的某一行（aria-label 写着「修改 6月26日 的记录」），打开的
   *   还是最新那天，那一行的日期根本没被用上 —— 改历史记录这件事做不到。
   *
   * 日期是这份数据的主键之一（唯一索引 [typeId+date]），弹层开在哪一天必须是
   * 调用方明确传进来的，不能由「最新一条」猜。
   */
  const [sheetDate, setSheetDate] = useState<DateStr | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [showCaliperHelp, setShowCaliperHelp] = useState(false);

  const type = (types ?? []).find((t) => t.id === typeId);
  const history = measures ?? [];
  const latest = history[history.length - 1];

  // 自动计算指标的值。总是先调 hook，再按 type 决定用不用 —— 早期 return 之后不能调 hook
  const derivedValues = useDerivedValues();

  // 皮褶体脂：认哪个指标、这里能不能算。全都只读，写设置的只有下面那两个按钮
  const settings = useSettings();
  const sex = settings?.sex ?? null;
  const age = settings?.birthday ? ageOn(settings.birthday, new Date()) : null;
  const caliper = useMemo(
    () => resolveCaliper(types ?? [], { sex, caliperTypeId: settings?.caliperTypeId }),
    [types, sex, settings?.caliperTypeId],
  );
  const caliperEstimate = useMemo(() => {
    if (!caliper || caliper.type.id !== typeId || !sex || age === null) return null;
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const row = history[i];
      if (!row) continue;
      const values = caliper.keys.map((k) => row.values[k]);
      if (values.some((v) => typeof v !== 'number' || !(v > 0))) continue;
      const pct = caliperBodyFat(
        [values[0] as number, values[1] as number, values[2] as number],
        age,
        sex,
      );
      if (pct !== null) {
        return {
          date: row.date,
          pct,
          sitesMm: [values[0] as number, values[1] as number, values[2] as number] as [
            number,
            number,
            number,
          ],
        };
      }
    }
    return null;
  }, [caliper, typeId, sex, age, history]);

  /** 每个分项一条线。某分项一次都没填过就不画它 —— 图例里挂一条空线只会让人困惑 */
  const series = useMemo((): LineSeries[] => {
    if (!type || history.length === 0) return [];
    const built = type.components
      .map((c, i) => ({
        key: c.key,
        label: componentLabel(type, c.key),
        color: seriesColor(i),
        points: history
          .map((m) => ({ x: fromDateStr(m.date).getTime(), y: componentValue(m, c.key) }))
          .filter((p): p is { x: number; y: number } => p.y !== null),
      }))
      .filter((s) => s.points.length > 0);
    // 末端数值标签只开在第一条线上。多条同时开会互相压住，读不成
    return built.map((s, i) => (i === 0 ? { ...s, endLabel: true } : s));
  }, [type, history]);

  if (types !== undefined && !type) {
    return (
      <>
        <Header title="指标" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这个指标" body="它可能已经被删除了" />
        </div>
      </>
    );
  }
  if (!type) return null;

  const multi = type.components.length > 1;
  const rowsByNewest = [...history].reverse();

  const derived = type.derived;
  const derivedComputed = derived ? derivedValues?.get(type.id) : undefined;
  const derivedSource = derived
    ? (types ?? []).find((t) => t.id === derived.sourceTypeId)
    : undefined;

  const isCaliper = caliper?.type.id === type.id;
  // 能不能当皮褶计算器：三个分项、且部位名能对上三处。
  // 知道性别就只认自己那一套（女性的三处和男性不是同一套部位）
  const canBeCaliper =
    type.components.length === 3 &&
    (sex
      ? matchCaliperSites(type, sex) !== null
      : matchCaliperSites(type, 'male') !== null || matchCaliperSites(type, 'female') !== null);
  const explicitCaliper = settings?.caliperTypeId === type.id;

  return (
    <>
      <Header
        title={type.label}
        sub={[MEASURE_CATEGORY_LABEL[type.category], type.unit].filter(Boolean).join(' · ')}
        onBack={() => nav.back()}
        actions={
          // 自动计算的指标没有可填的值，只给「编辑」
          type.derived ? (
            <button className="btn" style={{ minHeight: 36 }} onClick={() => setEditing(true)}>
              编辑
            </button>
          ) : // 「记录」只在已加入每日记录时才给 —— 否则弹层里根本没有这个指标的输入框，
          // 点进去等于什么都没发生
          type.isTracked ? (
            <button
              className="btn btn--primary"
              style={{ minHeight: 36 }}
              onClick={() => setSheetDate(todayStr())}
            >
              记录
            </button>
          ) : (
            <button className="btn" style={{ minHeight: 36 }} onClick={() => setEditing(true)}>
              编辑
            </button>
          )
        }
      />
      <div className="screen">
        {type.isArchived && (
          <div className="banner banner--warn">
            <span>📦</span>
            <div className="banner__body">
              这个指标已归档，不会出现在指标库和每日记录里，但历史记录完整保留。
            </div>
          </div>
        )}

        {derived ? (
          <>
            {!derivedSource && (
              <div className="banner banner--warn">
                <span>⚠️</span>
                <div className="banner__body">
                  来源指标已经不在了（可能被删除）。这个指标现在算不出值。
                </div>
              </div>
            )}
            {derivedSource?.isArchived && (
              <div className="banner banner--warn">
                <span>📦</span>
                <div className="banner__body">
                  来源指标「{derivedSource.label}」已归档，取消归档后才会重新计算。
                </div>
              </div>
            )}

            <div className="card">
              <StatRow>
                {type.components.map((c) => {
                  const v = derivedComputed?.values[c.key];
                  return (
                    <Stat
                      key={c.key}
                      label={componentLabel(type, c.key)}
                      value={typeof v === 'number' ? v.toFixed(type.decimals) : '—'}
                      unit={typeof v === 'number' && type.unit ? type.unit : undefined}
                    />
                  );
                })}
              </StatRow>
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border)',
                  fontSize: 12.5,
                  color: 'var(--text-faint)',
                  lineHeight: 1.7,
                }}
              >
                <div style={{ color: 'var(--text-dim)', fontSize: 13.5 }}>
                  {describeDerived(type, derivedSource)}
                </div>
                <div style={{ marginTop: 4 }}>
                  {derivedComputed && derivedComputed.sourceCount > 0
                    ? `按来源的 ${derivedComputed.sourceCount} 条记录现算${
                        derivedComputed.latestDate
                          ? `，最近一条在 ${humanDay(derivedComputed.latestDate)}`
                          : ''
                      }`
                    : '来源指标还没有记录，有值以后这里会自动出现'}
                  。不能手动填写 —— 改了来源的历史，这里立刻跟着变。
                </div>
              </div>
            </div>

            {multi && (
              <>
                <div className="section-label">各分项</div>
                <div className="card card--flush">
                  {type.components.map((c) => {
                    const d = derivedComputed?.dates[c.key];
                    const v = derivedComputed?.values[c.key];
                    const sub = d
                      ? `取自 ${humanDay(d)}`
                      : derivedComputed && derivedComputed.sourceCount > 0
                        ? `按全部 ${derivedComputed.sourceCount} 条记录计算`
                        : '还没有可算的记录';
                    return (
                      <div className="row" key={c.key}>
                        <div className="row__main">
                          <div className="row__title">{componentLabel(type, c.key)}</div>
                          <div className="row__sub">{sub}</div>
                        </div>
                        <span className="num" style={{ fontWeight: 600 }}>
                          {typeof v === 'number' ? v.toFixed(type.decimals) : '—'}
                          {typeof v === 'number' && type.unit ? ` ${type.unit}` : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </>
        ) : history.length === 0 ? (
          <Empty
            icon="trend"
            title="还没有记录"
            body={
              type.isTracked
                ? '点右上角「记录」填一次，或者到身体页的「记录」里和其他数据一起填。'
                : '这个指标还没加入每日记录。想天天填的话，先把它加进去。'
            }
            action={
              <button
                className="btn btn--primary"
                onClick={() =>
                  type.isTracked
                    ? setSheetDate(todayStr())
                    : void setMeasureTypeTracked(type.id, true)
                }
              >
                {type.isTracked ? '记录一次' : '加入每日记录'}
              </button>
            }
          />
        ) : (
          <>
            <div className="card">
              <StatRow>
                {type.components.map((c) => {
                  const v = componentValue(latest, c.key);
                  return (
                    <Stat
                      key={c.key}
                      label={componentLabel(type, c.key)}
                      // 保留小数位，和下面历史记录里的写法一致。之前套了层 Number()，
                      // 46.0 被读成 46 —— 同一屏上同一个数字两种写法
                      value={v !== null ? v.toFixed(type.decimals) : '—'}
                      unit={v !== null && type.unit ? type.unit : undefined}
                    />
                  );
                })}
              </StatRow>
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border)',
                  fontSize: 12.5,
                  color: 'var(--text-faint)',
                }}
              >
                最近一次 {latest ? humanDay(latest.date) : '—'} · 累计记录 {history.length} 次
              </div>

              {isCaliper && (
                <div
                  style={{
                    marginTop: 12,
                    paddingTop: 10,
                    borderTop: '1px solid var(--border)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, color: 'var(--text-faint)' }}>
                        皮褶体脂（估算）
                      </div>
                      <div
                        className="num"
                        style={{
                          fontSize: 22,
                          fontWeight: 700,
                          marginTop: 2,
                          color: caliperEstimate ? 'var(--accent)' : 'var(--text-faint)',
                        }}
                      >
                        {caliperEstimate ? `≈ ${caliperEstimate.pct.toFixed(1)}%` : '—'}
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-dim)', marginTop: 2 }}>
                        {caliperEstimate
                          ? `${humanDay(caliperEstimate.date)} · 按 ${
                              caliper?.matchedSex === 'male' ? '男' : '女'
                            }性三处法现算，不写回体脂率`
                          : !sex || age === null
                            ? '先在 设置 › 个人 填性别和生日'
                            : '录满三处皮褶读数才会有估算'}
                      </div>
                    </div>
                    <button
                      className="btn btn--ghost"
                      style={{ minHeight: 34, fontSize: 13.5 }}
                      onClick={() => setShowCaliperHelp(true)}
                    >
                      怎么算的 ›
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="section-label">趋势</div>
            <div className="card">
              <div className="card__head">
                <div className="card__title">{multi ? '各分项变化' : `${type.label}变化`}</div>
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
                      <tr style={{ color: 'var(--text-faint)', fontSize: 12.5 }}>
                        <th style={{ padding: '6px 0', fontWeight: 500, textAlign: 'left' }}>日期</th>
                        {type.components.map((c) => (
                          <th
                            key={c.key}
                            style={{ padding: '6px 0', fontWeight: 500, textAlign: 'right' }}
                          >
                            {componentLabel(type, c.key)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rowsByNewest.map((m) => (
                        <tr key={m.id} style={{ borderTop: '1px solid var(--border)' }}>
                          <td style={{ padding: '8px 0' }}>{m.date.slice(5).replace('-', '/')}</td>
                          {type.components.map((c) => {
                            const v = componentValue(m, c.key);
                            return (
                              <td
                                key={c.key}
                                className="num"
                                style={{
                                  padding: '8px 0',
                                  textAlign: 'right',
                                  color: v === null ? 'var(--text-faint)' : undefined,
                                }}
                              >
                                {v === null ? '—' : v.toFixed(type.decimals)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  {/* 两条及以上必须给图例 —— 不能让读者只靠颜色去猜哪条是哪条 */}
                  {series.length > 1 && (
                    <Legend items={series.map((s) => ({ color: s.color, label: s.label }))} />
                  )}
                  <div style={{ marginTop: 8 }}>
                    <LineChart
                      series={series}
                      yUnit=""
                      height={188}
                      formatX={(x) => `${new Date(x).getMonth() + 1}/${new Date(x).getDate()}`}
                      formatTooltip={(x) =>
                        `${new Date(x).getMonth() + 1}月${new Date(x).getDate()}日`
                      }
                    />
                  </div>
                </>
              )}
            </div>

            <div className="section-label">历史记录</div>
            {/* 每一行都可点，不卡 isTracked：改一条历史记录只需要「那一天的那一项」，
                和它有没有加入每日记录无关（那个限制是整日弹层时代的遗留 ——
                那时候弹层里只列已追踪的指标，没加入的进去也找不到输入框） */}
            <div className="card card--flush">
              {rowsByNewest.map((m) => (
                <button
                  key={m.id}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  aria-label={`修改 ${m.date} 的记录`}
                  onClick={() => setSheetDate(m.date)}
                >
                  <div className="row__main">
                    <div className="row__value" style={{ textAlign: 'left' }}>
                      {formatValues(type, m.values) ?? '—'}
                    </div>
                    <div className="row__sub">{humanDay(m.date)}</div>
                  </div>
                  <span className="row__chevron">›</span>
                </button>
              ))}
            </div>
            {!type.isTracked && (
              <div
                style={{
                  marginTop: 10,
                  fontSize: 12.5,
                  color: 'var(--text-faint)',
                  lineHeight: 1.6,
                }}
              >
                点某一行就能改那天的数据。想每天都能记它，先加入每日记录。
              </div>
            )}
          </>
        )}

        <div style={{ marginTop: 24, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {!type.derived && (
            <button
              className="btn btn--block"
              onClick={() => void setMeasureTypeTracked(type.id, !type.isTracked)}
            >
              {type.isTracked ? '移出每日记录' : '加入每日记录'}
            </button>
          )}
          {/* 皮褶计算器的指定/取消。自动认到的类型不给按钮 —— 已经是了。
              自动计算的指标也不能当皮褶来源，它自己没有读数 */}
          {!type.derived &&
            (explicitCaliper ? (
              <button
                className="btn btn--block"
                onClick={() => void updateSettings({ caliperTypeId: undefined })}
              >
                恢复自动识别皮褶指标
              </button>
            ) : (
              canBeCaliper &&
              !isCaliper && (
                <button
                  className="btn btn--block"
                  onClick={() => void updateSettings({ caliperTypeId: type.id })}
                >
                  设为皮褶体脂计算器
                </button>
              )
            ))}
          <button className="btn btn--block" onClick={() => setEditing(true)}>
            {type.derived ? '编辑名称、单位与算法' : '编辑名称与单位'}
          </button>
          <button
            className="btn btn--block"
            onClick={() => void updateMeasureType(type.id, { isArchived: !type.isArchived })}
          >
            {type.isArchived ? '取消归档' : '归档这个指标'}
          </button>
          {!type.isSeed && (
            <button className="btn btn--danger btn--block" onClick={() => setConfirmDelete(true)}>
              删除这个指标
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

      {/* 只编辑这一个指标：改历史记录时，用户要改的就是这一项，不该被当天的
          体重体脂挡在门外。key={date} 的理由见 BodyDaySheet 的注释 */}
      {sheetDate && (
        <DayItemSheet
          key={sheetDate}
          initialDate={sheetDate}
          onDateChange={setSheetDate}
          target={{ kind: 'measure', typeId: type.id }}
          onClose={() => setSheetDate(null)}
        />
      )}

      {showCaliperHelp && sex && (
        <CaliperHelpSheet
          sex={sex}
          age={age}
          sitesMm={caliperEstimate?.sitesMm}
          onClose={() => setShowCaliperHelp(false)}
        />
      )}

      {editing && <MeasureTypeEditor initial={type} onClose={() => setEditing(false)} />}

      {confirmDelete && (
        <ConfirmSheet
          title="删除指标"
          message="删除后无法恢复。已经有记录的指标建议改为归档。"
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteMeasureType(type.id).then((res) => {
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

// ─────────────────────────────────────────────────────────
// 新建 / 编辑指标
// ─────────────────────────────────────────────────────────

function MeasureTypeEditor({
  initial,
  onClose,
}: {
  initial?: MeasureType;
  onClose: () => void;
}) {
  const [label, setLabel] = useState(initial?.label ?? '');
  const [unit, setUnit] = useState(initial?.unit ?? '');
  const [category, setCategory] = useState<MeasureCategory>(initial?.category ?? 'other');
  const [decimals, setDecimals] = useState<number>(initial?.decimals ?? 1);
  const [count, setCount] = useState<number>(initial?.components.length ?? 1);
  const [agg, setAgg] = useState<DerivedAgg>(initial?.derived?.agg ?? 'max');
  const [componentLabels, setComponentLabels] = useState<string[]>(() => {
    const init = ['', '', '', ''];
    initial?.components.forEach((c, i) => {
      if (i < init.length) init[i] = c.label;
    });
    return init;
  });

  const valid = label.trim() !== '';
  const multi = count > 1;
  // 编辑时不能改分项数：改了已记录的值就成了孤儿
  const editing = Boolean(initial);

  /** 分项名留空但选了多项时，补一个占位名 —— 否则两个输入框会都叫「血压」，没法区分 */
  const resolvedLabels = (): string[] =>
    componentLabels.slice(0, count).map((l, i) => l.trim() || `第 ${i + 1} 项`);

  const submit = () => {
    if (initial) {
      void (async () => {
        await updateMeasureType(initial.id, { label, unit, category, decimals });
        if (initial.derived && agg !== initial.derived.agg) {
          await setDerivedAgg(initial.id, agg);
        }
        for (let i = 0; i < initial.components.length; i++) {
          const c = initial.components[i];
          if (!c) continue;
          const next = (componentLabels[i] ?? '').trim() || `第 ${i + 1} 项`;
          if (next !== c.label) await renameComponentLabel(initial.id, c.key, next);
        }
        onClose();
      })();
      return;
    }
    void createMeasureType({
      label,
      unit,
      category,
      decimals,
      componentLabels: multi ? resolvedLabels() : [],
    });
    onClose();
  };

  return (
    <Sheet
      title={editing ? '编辑指标' : '新建指标'}
      onClose={onClose}
      footer={
        <button className="btn btn--primary btn--block" disabled={!valid} onClick={submit}>
          保存
        </button>
      }
    >
      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>指标名称</div>
        <input
          className="input"
          value={label}
          aria-label="指标名称"
          onChange={(e) => setLabel(e.target.value)}
          placeholder="例如：颈围"
          autoFocus={!editing}
        />
      </div>

      <div style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 6 }}>单位</div>
        <input
          className="input"
          value={unit}
          aria-label="单位"
          onChange={(e) => setUnit(e.target.value)}
          placeholder="例如：cm"
          style={{ width: 200 }}
        />
      </div>

      <ChipGroup
        label="分类"
        options={CATEGORIES}
        value={category}
        onChange={setCategory}
        labels={MEASURE_CATEGORY_LABEL}
      />

      {/* 自动计算的指标在这里换算法。来源指标刻意不让换 —— 换了来源等于换了一个
          指标，历史用户的认知会断，不如新建一个 */}
      {initial?.derived && (
        <ChipGroup
          label="计算方式"
          options={DERIVED_AGGS}
          value={agg}
          onChange={setAgg}
          labels={DERIVED_AGG_LABEL}
          hint="数值按来源指标的现有记录现算，不能手输。改了来源的历史，这里立刻跟着变。"
        />
      )}

      {editing ? (
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 8 }}>分项名称</div>
          {initial!.components.map((c, i) => (
            <div key={c.key} style={{ marginBottom: 10 }}>
              <input
                className="input"
                value={componentLabels[i] ?? ''}
                aria-label={`第 ${i + 1} 项名称`}
                onChange={(e) =>
                  setComponentLabels((prev) => {
                    const next = [...prev];
                    next[i] = e.target.value;
                    return next;
                  })
                }
                placeholder={c.label || `第 ${i + 1} 项`}
              />
            </div>
          ))}
          <div style={{ fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
            分项的数量不能改 —— 改少了，已经记下的数值会没有归属。需要另一种分法就新建一个指标。
          </div>
        </div>
      ) : (
        <>
          <ChipGroup
            label="分项数"
            options={COMPONENT_COUNTS}
            value={count}
            onChange={setCount}
            labels={Object.fromEntries(COMPONENT_COUNTS.map((n) => [n, `${n} 项`]))}
            // 「项」在这个页面有两种意思（一项指标 / 一个分项），前半句说前者、
            // 后半句说后者，读起来会打架。分项一律叫「分项」，指标一律叫「指标」
            hint="一次测量必然同时得到的几个数值，才算一项指标。握力分左右手两个分项，血压分收缩压、舒张压两个分项。腰围和胸围是分两次量的，各自单独建。"
          />

          {multi && (
            <div style={{ marginBottom: 16 }}>
              {Array.from({ length: count }, (_, i) => (
                <div key={i} style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 13.5, color: 'var(--text-faint)', marginBottom: 4 }}>
                    第 {i + 1} 项
                  </div>
                  <input
                    className="input"
                    value={componentLabels[i] ?? ''}
                    aria-label={`第 ${i + 1} 项名称`}
                    onChange={(e) =>
                      setComponentLabels((prev) => {
                        const next = [...prev];
                        next[i] = e.target.value;
                        return next;
                      })
                    }
                    placeholder={i === 0 ? '例如：收缩压' : '例如：舒张压'}
                  />
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <ChipGroup
        label="小数位"
        options={DECIMALS}
        value={decimals}
        onChange={setDecimals}
        labels={{ 0: '整数', 1: '一位', 2: '两位' }}
      />

      {!editing && (
        <div style={{ fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
          新建的指标默认不进每日记录。存好之后在列表里点「＋ 每日」把它加进去，
          它就会出现在每天的记录弹层里。
        </div>
      )}
    </Sheet>
  );
}
