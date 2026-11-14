import { useMemo, useState, type CSSProperties } from 'react';
import { setMeasureTypeOrder, setMeasureTypeTracked, updateSettings } from '../db/repo';
import type { BodyMetric, DateStr, MeasureType } from '../db/types';
import { Empty, Header, Sheet, Stat, StatGrid, StatRow } from '../components/ui';
import { Legend, LineChart, type LineSeries } from '../components/charts/LineChart';
import { CHART } from '../components/charts/chartUtils';
import { BodyDaySheet, componentLabel } from '../components/BodyDaySheet';
import { DayItemSheet } from '../components/DayItemSheet';
import { CaliperHelpSheet } from '../components/CaliperHelpSheet';
import { useCaliper } from '../hooks/useCaliper';
import { useLongPressReorder } from '../hooks/useLongPressReorder';
import {
  useBodyMetrics,
  useDerivedValues,
  useLatestMeasureByType,
  useMeasureTypes,
  useSettings,
} from '../hooks/useData';
import { useNav } from '../nav';
import { fromDateStr, humanDay, todayStr } from '../lib/date';
import { bmi, bmiCategory, movingAverage, weightTrend } from '../lib/calc';
import { CALIPER_SITES } from '../lib/bodyFat';

function fmtDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 体重记录默认只列最近 7 条。
 *
 * 每天称一次的话这就是一周，够回答「我最近有没有在记、记成什么样」；而「有没有在变」
 * 是上面那张图和「变化」那两格的事，列表不是趋势的载体。全列出来的话，记满一年
 * 就是 365 行，把页面底下拖成一条没有信息量的长尾巴 —— 真要翻旧账的人点一下
 * 「全部 N 条」就是了。
 *
 * 按**条数**卡，不按「最近 7 天」：隔三差五才称一次的人，按天数会剩下一两行、
 * 甚至一行都不剩，而这一段的任务恰恰是「我最近记下了什么」。
 */
const RECENT_RECORDS = 7;

/**
 * 某一项最近一个有值的记录，连同那天的日期。
 *
 * 刻意**不**取「最新那条记录」：体脂不是每次称重都测，取整条的话，
 * 今天只填了体重，体脂率就会立刻变成「—」，把上周测的那个数盖掉。
 * 每一项各自回溯到自己最近有值的那天，日期跟着一起显示，就不存在张冠李戴。
 */
function latestOf(
  rows: BodyMetric[],
  pick: (m: BodyMetric) => number | null | undefined,
): { value: number; date: DateStr } | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row) continue;
    const v = pick(row);
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
      return { value: v, date: row.date };
    }
  }
  return null;
}

export function BodyScreen() {
  const nav = useNav();
  const metrics = useBodyMetrics();
  const settings = useSettings();
  const measureTypes = useMeasureTypes();
  const latestMeasures = useLatestMeasureByType();
  const derivedValues = useDerivedValues();
  /**
   * 打开的是哪一张弹层、开在哪一天。null = 关着。
   *
   * 两个入口各弹一张：右上角「记录」弹**整日**表单（一次记完今天的一整套），
   * 点体重记录里的某一行弹**单项**表单（那一行是体重体脂，就只改体重体脂）。
   * 点哪一行就改哪一行，是从「用户想改一条历史握力，却被要求先填当天的体重体脂」
   * 这件事上学的。
   *
   * 日期存在这里、而不是弹层内部，是为了能用 key 让弹层在换日期时整个重建 ——
   * 理由见 BodyDaySheet 的注释，写错了会读到上一天的旧值。
   */
  const [sheet, setSheet] = useState<{ kind: 'day' | 'body'; date: DateStr } | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [askHeight, setAskHeight] = useState(false);
  const [showAllRecords, setShowAllRecords] = useState(false);
  const [showCaliperHelp, setShowCaliperHelp] = useState(false);
  const caliper = useCaliper();

  const withWeight = useMemo(
    () => (metrics ?? []).filter((m) => typeof m.weightKg === 'number' && (m.weightKg ?? 0) > 0),
    [metrics],
  );

  /**
   * 「其他指标」里列什么：已加入每日记录的，加上自动计算的。
   * 自动计算的指标虽然不在每日记录里，但它们是「我现在最大能拉多少」这类
   * 一眼要看的数，藏在指标库里就失去了意义。
   */
  const listed = useMemo(
    () => (measureTypes ?? []).filter((t) => t.isTracked || t.derived),
    [measureTypes],
  );

  /**
   * 「其他指标」支持长按拖动排序。顺序写回 MeasureType.sortOrder，
   * 指标库（按分类分组后仍按 sortOrder 排）也跟着走同一份顺序。
   * 至少两行才开 —— 一行的时候按住了也没有地方可挪。
   */
  const reorder = useLongPressReorder({
    ids: listed.map((t) => t.id),
    onCommit: (next) => void setMeasureTypeOrder(next),
    enabled: listed.length > 1,
  });
  const orderedListed = useMemo(() => {
    const byId = new Map(listed.map((t) => [t.id, t] as const));
    return reorder.orderedIds
      .map((id) => byId.get(id))
      .filter((t): t is MeasureType => t !== undefined);
  }, [listed, reorder.orderedIds]);

  const trend = useMemo(() => weightTrend(metrics ?? []), [metrics]);

  // 记录列表：新的在前。默认只画最近 RECENT_RECORDS 条，其余的等「全部 N 条」
  const records = useMemo(() => [...(metrics ?? [])].reverse(), [metrics]);
  const shownRecords = showAllRecords ? records : records.slice(0, RECENT_RECORDS);

  const series = useMemo((): LineSeries[] => {
    if (withWeight.length === 0) return [];
    const points = withWeight.map((m) => ({
      x: fromDateStr(m.date).getTime(),
      y: m.weightKg as number,
    }));
    const ma = movingAverage(points.map((p) => p.y), 7);
    const maPoints = points
      .map((p, i) => ({ x: p.x, y: ma[i] }))
      .filter((p): p is { x: number; y: number } => p.y !== null && p.y !== undefined);

    return [
      // 每日体重是原始观测，作为上下文压成灰色；移动平均才是信号。
      // 两者不是并列的两个「身份」，所以不给它配第二个分类色
      {
        key: 'daily',
        label: '每日体重',
        color: CHART.context,
        points,
        width: 1.5,
      },
      {
        key: 'ma',
        label: '7 日平均',
        color: CHART.series1,
        points: maPoints,
        area: true,
        endLabel: true,
      },
    ];
  }, [withWeight]);

  const latest = trend.latest;
  const latestWeight = latestOf(metrics ?? [], (m) => m.weightKg);
  const latestFat = latestOf(metrics ?? [], (m) => m.bodyFatPct);
  const heightCm =
    settings?.heightCm ?? latestOf(metrics ?? [], (m) => m.heightCm)?.value ?? null;
  // BMI 用的是「最新体重」而不是「最新那条记录里的体重」：两者的区别在于
  // 一条只有体脂的记录会不会把体重盖成空
  const currentBmi = latestWeight && heightCm ? bmi(latestWeight.value, heightCm) : null;
  const bmiInfo = currentBmi ? bmiCategory(currentBmi) : null;

  // 一条记录都没有才算空。要等查询真的回来再判断，否则首帧会闪一下空态 ——
  // 加载中是 undefined，那时候说「你还没记过」是错的
  const loaded = metrics !== undefined && latestMeasures !== undefined;
  const nothingAtAll =
    loaded &&
    (metrics?.length ?? 0) === 0 &&
    (latestMeasures?.size ?? 0) === 0 &&
    listed.length === 0;

  const deltaTone = (d?: number) => {
    if (d === undefined) return 'dim' as const;
    return Math.abs(d) < 0.15 ? ('dim' as const) : ('accent' as const);
  };

  // 皮褶体脂卡。估算值不落库，所以这里只展示、不写回任何一张表
  const caliperSex = caliper.match?.matchedSex ?? null;
  const caliperSites =
    caliper.latest && caliper.match && caliperSex
      ? caliper.match.keys.map((key, i) => ({
          label: CALIPER_SITES[caliperSex].labels[i] ?? '',
          value: caliper.latest?.measure.values[key] ?? 0,
        }))
      : null;
  const caliperHint = !caliper.sex
    ? '先在 设置 › 个人 填性别和生日，才能估算。'
    : caliper.age === null
      ? '先在 设置 › 个人 填生日，年龄要进公式。'
      : caliper.latest
        ? null
        : '三处皮褶都填了才会估算。';

  return (
    <>
      <Header
        title="身体"
        sub={latest ? `最近记录 ${humanDay(latest.date)}` : undefined}
        actions={
          <button
            className="btn btn--primary"
            style={{ minHeight: 36 }}
            onClick={() => setSheet({ kind: 'day', date: todayStr() })}
          >
            记录
          </button>
        }
      />

      <div className="screen">
        {nothingAtAll && (
          <Empty
            icon="scale"
            title="还没有身体数据"
            body="每天固定时间称一次体重（建议早上空腹、上完厕所后），连续记录两周以上才看得出趋势"
            action={
              <button className="btn btn--primary" onClick={() => setSheet({ kind: 'day', date: todayStr() })}>
                记录一条
              </button>
            }
          />
        )}

        {!nothingAtAll && (
          <>
            {/* 最新数据放在最前面：进身体页第一眼要看到的就是「现在是多少」，
                而不是先滚过趋势图和记录列表 */}
            <div className="section-label">最新数据</div>
            {/* 无框：这一格是纯数字，不画边界反而更像"一屏数据"而不是"一个盒子"。
                保留 .card class，既有的 .screen .card 选择器不受影响 */}
            <div className="card card--plain">
              <StatGrid>
                <Stat
                  label="体重"
                  value={latestWeight ? Number(latestWeight.value.toFixed(1)) : '—'}
                  unit={latestWeight ? 'kg' : undefined}
                  hint={latestWeight ? humanDay(latestWeight.date) : '还没有记录'}
                />
                <Stat
                  label="体脂率"
                  value={latestFat ? Number(latestFat.value.toFixed(1)) : '—'}
                  unit={latestFat ? '%' : undefined}
                  hint={latestFat ? humanDay(latestFat.date) : '还没有记录'}
                />
                <Stat
                  label="BMI"
                  value={currentBmi ? Number(currentBmi.toFixed(1)) : '—'}
                  hint={bmiInfo?.label ?? (heightCm ? undefined : '填了身高才能算')}
                  tone={
                    bmiInfo?.tone === 'normal'
                      ? 'green'
                      : bmiInfo?.tone === 'low'
                        ? 'dim'
                        : bmiInfo
                          ? 'gold'
                          : undefined
                  }
                />
                <Stat
                  label="身高"
                  value={heightCm ? Number(heightCm.toFixed(1)) : '—'}
                  unit={heightCm ? 'cm' : undefined}
                  hint={heightCm ? undefined : '只需要填一次'}
                />
              </StatGrid>
              {!heightCm && (
                <button
                  className="btn btn--ghost"
                  style={{ marginTop: 12, fontSize: 14.5, minHeight: 40 }}
                  onClick={() => setAskHeight(true)}
                >
                  设置身高以计算 BMI ›
                </button>
              )}
            </div>

            {/* 皮褶体脂。没有认到皮褶指标就整卡不出现 —— 不制造空状态。
                估算值现算不落库，所以这里没有任何写操作 */}
            {caliper.match && (
              <div className="card" style={{ marginTop: 12 }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, color: 'var(--text-faint)' }}>皮褶体脂（估算）</div>
                    <div
                      className="num"
                      style={{
                        fontSize: 26,
                        fontWeight: 700,
                        marginTop: 2,
                        color: caliper.latest ? 'var(--accent)' : 'var(--text-faint)',
                      }}
                    >
                      {caliper.latest ? `≈ ${caliper.latest.pct.toFixed(1)}%` : '—'}
                    </div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-dim)', marginTop: 3 }}>
                      {caliper.latest && caliperSites
                        ? `${humanDay(caliper.latest.measure.date)} · ${caliperSites
                            .map((s) => `${s.label} ${s.value}`)
                            .join(' · ')} mm`
                        : `按 ${caliper.match.type.label} 的三处读数算`}
                    </div>
                  </div>
                  <button
                    className="btn btn--ghost"
                    style={{ minHeight: 36, fontSize: 14 }}
                    onClick={() => setShowCaliperHelp(true)}
                  >
                    怎么算的 ›
                  </button>
                </div>

                {caliperHint && (
                  <div style={{ fontSize: 12.5, color: 'var(--text-faint)', marginTop: 8, lineHeight: 1.6 }}>
                    {caliperHint}
                    {(caliper.sex === null || caliper.age === null) && (
                      <button
                        className="btn btn--ghost"
                        style={{ minHeight: 32, fontSize: 13, marginLeft: 6, padding: '0 8px' }}
                        onClick={() => nav.push({ name: 'settings' })}
                      >
                        去设置
                      </button>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                  {!caliper.match.type.isTracked && (
                    <button
                      className="btn"
                      style={{ minHeight: 38 }}
                      onClick={() => void setMeasureTypeTracked(caliper.match!.type.id, true)}
                    >
                      加入每日记录
                    </button>
                  )}
                  <button
                    className="btn"
                    style={{ minHeight: 38 }}
                    onClick={() => setSheet({ kind: 'day', date: todayStr() })}
                  >
                    记录
                  </button>
                </div>

                <div style={{ fontSize: 12, color: 'var(--text-faint)', marginTop: 10, lineHeight: 1.6 }}>
                  这是估算值，和手输/体脂秤的体脂率并列显示，谁也不覆盖谁。
                </div>
              </div>
            )}

            {/* 其他指标紧跟最新数据，不放到页面最底下 ——
                只记握力、还没记过体重的人，翻到最底才能看见自己记的东西 */}
            <div
              className="section-label"
              style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}
            >
              <span>其他指标</span>
              {listed.length > 1 && (
                <span style={{ fontWeight: 400, fontSize: 12.5 }}>长按拖动排序</span>
              )}
            </div>
            {listed.length > 0 ? (
              <div className="card card--flush reorderable" ref={reorder.containerRef}>
                {orderedListed.map((t, i) => (
                  <MeasureRow
                    key={t.id}
                    type={t}
                    latest={latestMeasures?.get(t.id)?.values}
                    derived={t.derived ? derivedValues?.get(t.id)?.values : undefined}
                    dragProps={reorder.itemProps(t.id)}
                    dragStyle={reorder.rowStyle(t.id, i)}
                    onTap={() => {
                      // 刚拖完松手时浏览器还会补一次 click，不吞掉就会顺手打开详情
                      if (reorder.shouldIgnoreTap()) return;
                      nav.push({ name: 'measure-detail', typeId: t.id });
                    }}
                  />
                ))}
                <button
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  onClick={() => nav.push({ name: 'measure-types' })}
                >
                  <div className="row__main">
                    <div className="row__title" style={{ color: 'var(--accent)' }}>
                      指标库
                    </div>
                    <div className="row__sub">添加握力、血压、围度等你关心的指标</div>
                  </div>
                  <span className="row__chevron">›</span>
                </button>
              </div>
            ) : (
              <button
                className="card card--flush"
                style={{ width: '100%', display: 'block', textAlign: 'left' }}
                onClick={() => nav.push({ name: 'measure-types' })}
              >
                <div className="row">
                  <div className="row__main">
                    <div className="row__title">去指标库挑几个</div>
                    <div className="row__sub">
                      握力、静息心率、血压、腰围这些，挑中的会出现在每天的记录弹层里
                    </div>
                  </div>
                  <span className="row__chevron">›</span>
                </div>
              </button>
            )}
          </>
        )}

        {withWeight.length > 0 && (
          <>
            <div className="section-label">变化</div>
            <div className="card card--plain">
              <StatRow>
                <Stat
                  label="近 7 天"
                  value={trend.delta7 !== undefined ? `${trend.delta7 >= 0 ? '+' : ''}${trend.delta7.toFixed(1)}` : '—'}
                  unit={trend.delta7 !== undefined ? 'kg' : undefined}
                  tone={deltaTone(trend.delta7)}
                />
                <Stat
                  label="近 28 天"
                  value={trend.delta28 !== undefined ? `${trend.delta28 >= 0 ? '+' : ''}${trend.delta28.toFixed(1)}` : '—'}
                  unit={trend.delta28 !== undefined ? 'kg' : undefined}
                  tone={deltaTone(trend.delta28)}
                />
                <Stat
                  label="周均速率"
                  value={trend.perWeek !== undefined ? `${trend.perWeek >= 0 ? '+' : ''}${trend.perWeek.toFixed(2)}` : '—'}
                  // 这是「每周变化多少」，不是体重本身。写成 kg 会读成「一周里 -0.23kg 就是当前体重」
                  unit={trend.perWeek !== undefined ? 'kg/周' : undefined}
                  tone={deltaTone(trend.perWeek)}
                />
              </StatRow>
              <div
                style={{
                  marginTop: 12,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border)',
                  fontSize: 12.5,
                  color: 'var(--text-faint)',
                  lineHeight: 1.6,
                }}
              >
                {trend.perWeek !== undefined ? (
                  <>
                    增肌期每周增重 0.25–0.5kg 是较快的速度，再快多半是脂肪。
                    减脂期每周减 0.5–1% 体重比较稳，掉得太快会连带掉肌肉。
                  </>
                ) : (
                  <>记录两周以上才能算趋势。单日体重受水分、糖原和排便影响，波动 1–2kg 是正常的。</>
                )}
              </div>
            </div>

            <div className="section-label">体重趋势</div>
            <div className="card">
              <div className="card__head">
                <div className="card__title">每日体重与 7 日平均</div>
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
                          体重 (kg)
                        </th>
                        <th style={{ padding: '6px 0', fontWeight: 500, textAlign: 'right' }}>
                          体脂 (%)
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...withWeight].reverse().map((m) => (
                        <tr key={m.id} style={{ borderTop: '1px solid var(--border)' }}>
                          <td style={{ padding: '8px 0' }}>{m.date.slice(5).replace('-', '/')}</td>
                          <td className="num" style={{ padding: '8px 0', textAlign: 'right' }}>
                            {m.weightKg?.toFixed(1)}
                          </td>
                          <td
                            className="num"
                            style={{ padding: '8px 0', textAlign: 'right', color: 'var(--text-dim)' }}
                          >
                            {m.bodyFatPct ? m.bodyFatPct.toFixed(1) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  {/* 两条线必须给图例 —— 不能让读者只靠颜色去猜哪条是哪条 */}
                  <Legend
                    items={[
                      { color: CHART.series1, label: '7 日平均（趋势）' },
                      { color: CHART.context, label: '每日体重（原始）' },
                    ]}
                  />
                  <div style={{ marginTop: 8 }}>
                    <LineChart
                      series={series}
                      yUnit=""
                      height={188}
                      formatX={fmtDate}
                      formatTooltip={(x) =>
                        `${new Date(x).getMonth() + 1}月${new Date(x).getDate()}日`
                      }
                    />
                  </div>
                </>
              )}
            </div>

            {/* 展开/收起放在小标题这一行，不放列表末尾：展开之后列表会长出几百行，
                按钮留在末尾的话，想收起来得先滚到底，而这一趟滚动本身没有信息 */}
            <div
              className="section-label"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
            >
              <span>体重记录</span>
              {records.length > RECENT_RECORDS && (
                <button
                  className="btn btn--ghost"
                  style={{ minHeight: 28, fontSize: 13.5, padding: '0 6px' }}
                  onClick={() => setShowAllRecords((v) => !v)}
                >
                  {showAllRecords ? '只显示最近 7 条' : `全部 ${records.length} 条`}
                </button>
              )}
            </div>
            <div className="card card--flush">
              {shownRecords.map((m) => (
                <button
                  key={m.id}
                  className="row row--tap"
                  style={{ width: '100%', textAlign: 'left' }}
                  aria-label={`修改 ${m.date} 的身体数据`}
                  onClick={() => setSheet({ kind: 'body', date: m.date })}
                >
                  <div className="row__main">
                    <div className="row__title num">
                      {m.weightKg ? `${m.weightKg.toFixed(1)} kg` : '—'}
                      {m.bodyFatPct ? (
                        <span style={{ color: 'var(--text-dim)', fontSize: 14.5, marginLeft: 8 }}>
                          体脂 {m.bodyFatPct.toFixed(1)}%
                        </span>
                      ) : null}
                    </div>
                    <div className="row__sub">{humanDay(m.date)}</div>
                  </div>
                  <span className="row__chevron">›</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* key={date}：换日期时整个重建，让新实例自己去查新那天的数据。
          不加 key 的话 useLiveQuery 会带着上一天的结果接着渲染，表单就拿着
          上一天的体重当自己的初值 —— 用户报过的「改日期把体重搬过去」就是这么来的 */}
      {sheet?.kind === 'day' && (
        <BodyDaySheet
          key={sheet.date}
          initialDate={sheet.date}
          onDateChange={(date) => setSheet({ kind: 'day', date })}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === 'body' && (
        <DayItemSheet
          key={sheet.date}
          initialDate={sheet.date}
          onDateChange={(date) => setSheet({ kind: 'body', date })}
          target={{ kind: 'body' }}
          onClose={() => setSheet(null)}
        />
      )}

      {askHeight && (
        <HeightPrompt
          onClose={() => setAskHeight(false)}
          onSave={(cm) => void updateSettings({ heightCm: cm })}
        />
      )}

      {showCaliperHelp && caliper.sex && (
        <CaliperHelpSheet
          sex={caliper.sex}
          age={caliper.age}
          sitesMm={
            caliperSites && caliperSites.length === 3
              ? [caliperSites[0]!.value, caliperSites[1]!.value, caliperSites[2]!.value]
              : undefined
          }
          onClose={() => setShowCaliperHelp(false)}
        />
      )}
    </>
  );
}

/** 身体页上的一行指标：最新值 + 名称，点进详情 */
function MeasureRow({
  type,
  latest,
  derived,
  onTap,
  dragProps,
  dragStyle,
}: {
  type: MeasureType;
  latest: Record<string, number> | undefined;
  /** 自动计算指标的当前值。有它就不用 latest（那种指标没有自己的记录） */
  derived?: Record<string, number> | undefined;
  onTap: () => void;
  /** 长按排序用：标记这一行可以被拖 */
  dragProps?: { 'data-reorder-id': string };
  /** 长按排序用：被拖起来 / 给别行让位时的位移 */
  dragStyle?: CSSProperties;
}) {
  const multi = type.components.length > 1;
  // 行宽有限，自动计算的指标只给分项数值：单位放最后，标记靠标题上的「计算」
  const values = derived ?? latest;
  const parts = type.components
    .map((c) => {
      const v = values?.[c.key];
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const n = v.toFixed(type.decimals);
      return multi ? `${componentLabel(type, c.key)} ${n}` : n;
    })
    .filter((s): s is string => s !== null);

  return (
    <button
      className="row row--tap"
      style={{ width: '100%', textAlign: 'left', ...dragStyle }}
      onClick={onTap}
      {...dragProps}
    >
      <div className="row__main">
        <div className="row__title">
          {type.label}
          {type.derived && (
            <span className="badge" style={{ marginLeft: 6 }}>
              计算
            </span>
          )}
        </div>
        <div className="row__sub">
          {parts.length > 0
            ? `${parts.join(' · ')}${type.unit ? ` ${type.unit}` : ''}`
            : type.derived
              ? '还没有可算的数据'
              : '还没有记录'}
        </div>
      </div>
      <span className="row__chevron">›</span>
    </button>
  );
}

function HeightPrompt({ onClose, onSave }: { onClose: () => void; onSave: (cm: number) => void }) {
  const [value, setValue] = useState('');
  return (
    <Sheet
      title="设置身高"
      onClose={onClose}
      footer={
        <button
          className="btn btn--primary btn--block"
          disabled={!(Number(value) > 0)}
          onClick={() => {
            onSave(Number(value));
            onClose();
          }}
        >
          保存
        </button>
      }
    >
      <div className="field" style={{ padding: 0 }}>
        <div className="field__label">身高</div>
        <input
          className="input input--num"
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="175"
          autoFocus
        />
        <span className="field__suffix">cm</span>
      </div>
      <div style={{ marginTop: 14, fontSize: 12.5, color: 'var(--text-faint)', lineHeight: 1.6 }}>
        身高只用于计算 BMI，存在设置里，不需要每次记录都填。
      </div>
    </Sheet>
  );
}
