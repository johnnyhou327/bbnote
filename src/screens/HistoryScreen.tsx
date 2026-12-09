import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import {
  deleteSession,
  deleteSet,
  MAX_VOLUME_WEEKS,
  removeWorkoutExercise,
  updateSession,
  updateSet,
  type StatsRange,
} from '../db/repo';
import {
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  type DateStr,
  type Exercise,
  type ID,
  type MuscleGroup,
  type PlanSetTarget,
  type SetEntry,
  type WorkoutExercise,
} from '../db/types';
import { BodyFigure } from '../components/BodyFigure';
import { CalendarMonth, type DayMark } from '../components/CalendarMonth';
import { Segmented } from '../components/Segmented';
import { BarChart } from '../components/charts/BarChart';
import { ConfirmSheet, Empty, Header, Stat, StatRow } from '../components/ui';
import { SessionTitleSheet } from '../components/SessionTitleSheet';
import { SetEditor, draftFromSet, parseDraft } from '../components/SetEditor';
import {
  useBodyMetrics,
  useExercises,
  useSession,
  useSessions,
  useTrainingStats,
} from '../hooks/useData';
import { useNav } from '../nav';
import { formatDuration, formatTime, humanDay, toDateStr, todayStr } from '../lib/date';
import { buildSessionLabels, realStartTime } from '../lib/sessionLabel';
import {
  APPROACH_RATIO,
  MUSCLE_LEVEL_LABEL,
  WEEKLY_SET_BAND,
  bodyweightEstimateWarning,
  bodyweightLookup,
  bySetOrder,
  forgottenSessionGap,
  lastActivityAt,
  setVolume,
  workingSets,
} from '../lib/calc';
import {
  planRowsProgress,
  planRowsSummary,
  planSetActualText,
  planSetTargetText,
  planTargetsOfExercise,
} from '../lib/planTargets';

/**
 * 历史 = 「我练了多少」。两个视图回答两个不同的问题：
 *
 * - **日历**：哪天练了、那天练了什么。时间维度。
 * - **统计**：这段时间各部位练了多少、量够不够。汇总维度。
 *
 * 「我能举起多少」不在这里，在「进步」页。容量是投入、重量是能力，
 * 混在一页会把「容量涨了但力量没涨」这个最重要的信号盖掉。
 */

/** 一次训练的摘要（组数、容量、时长、练了哪些部位），日历和列表都要用 */
function useSessionSummaries() {
  const sessions = useSessions();
  const allSets = useLiveQuery(async () => (await db.sets.toArray()).filter((s) => !s.deletedAt), []);
  // 含归档：历史里练过的动作后来被归档了，它练的是哪块肌肉还得查得到
  const exercises = useExercises(true);
  const metrics = useBodyMetrics();

  return useMemo(() => {
    if (!sessions || !allSets) return undefined;
    const byId = new Map<string, SetEntry[]>();
    for (const s of allSets) {
      const arr = byId.get(s.sessionId) ?? [];
      arr.push(s);
      byId.set(s.sessionId, arr);
    }
    const muscleOf = new Map((exercises ?? []).map((e) => [e.id, e.muscleGroup]));
    // 历史容量按「那次训练发生时」最近一次体重算，不拿今天的体重改写过去
    const bodyweightOf = bodyweightLookup(metrics ?? []);
    return sessions.map((sess) => {
      const sets = byId.get(sess.id) ?? [];
      const working = workingSets(sets);
      // 主肌群去重后按 MUSCLE_GROUPS 的固定顺序排 —— 顺序跟着动作出现先后走的话，
      // 同一份数据两次渲染都可能不同
      const muscles: MuscleGroup[] = MUSCLE_GROUPS.filter((m) =>
        working.some((s) => muscleOf.get(s.exerciseId) === m),
      );
      return {
        session: sess,
        sets,
        setCount: working.length,
        muscles,
        volume: working.reduce((n, s) => n + setVolume(s, bodyweightOf), 0),
        // 没结束的训练算不出时长。endedAt 为空时这里是 0，界面上不能写「0 分钟」
        durationMs: (sess.endedAt ?? sess.startedAt) - sess.startedAt,
      };
    });
  }, [sessions, allSets, exercises, metrics]);
}

type Summary = NonNullable<ReturnType<typeof useSessionSummaries>>[number];

/** 时间窗。三档和 StatsRange 的对应关系只在这一处，别在别处再写一遍数字 */
const RANGES: { value: string; label: string; range: StatsRange }[] = [
  { value: '4w', label: '4 周', range: 28 },
  { value: '12w', label: '12 周', range: 84 },
  { value: 'all', label: '全部', range: 'all' },
];

const DEFAULT_RANGE = '12w';

/**
 * 概况格里的时长。超过两小时换算成小时，否则用分钟。
 *
 * 不复用 `formatDuration`：那个返回「1 小时 20 分」，放在 23px 的数字格里
 * 会折行或者缩成一团 —— 它适合行内文字，不适合大数字。
 */
function durationParts(ms: number): { value: number; unit: string } {
  const min = Math.round(ms / 60_000);
  if (min >= 120) return { value: Math.round((min / 60) * 10) / 10, unit: '小时' };
  return { value: min, unit: '分' };
}

export function HistoryScreen() {
  const summaries = useSessionSummaries();
  const [tab, setTab] = useState<'calendar' | 'stats'>('calendar');

  return (
    <>
      <Header title="历史" sub={summaries ? `共 ${summaries.length} 次训练` : undefined} />
      <div className="screen">
        {summaries && summaries.length === 0 && (
          <Empty
            icon="notebook"
            title="还没有训练记录"
            body="到「训练」标签页开始第一次训练，这里就会有你全部的记录"
          />
        )}

        {summaries && summaries.length > 0 && (
          <>
            <Segmented
              label="历史视图"
              options={[
                { value: 'calendar', label: '日历' },
                { value: 'stats', label: '统计' },
              ]}
              value={tab}
              onChange={setTab}
            />
            {/* 两个视图各自持有状态（选中哪天 / 选了哪个时间窗），所以是
                条件渲染而不是两个都挂上再藏一个 —— 藏起来那个的定时器和
                查询不会停，是这一页最容易被忽略的开销 */}
            {tab === 'calendar' ? <CalendarPane summaries={summaries} /> : <StatsPane />}
          </>
        )}
      </div>
    </>
  );
}

function CalendarPane({ summaries }: { summaries: Summary[] }) {
  const nav = useNav();

  // 「当天第几次」。**必须喂完整的一份会话表**：只拿当天那几条算，会给出
  // 「这天只有一次」而漏掉「当天第 2 次」。`useSessions` 就是完整的一份
  // （全表、按 startedAt 倒序），和 AI 写工具那边算序号用的同一个函数 —— 两处
  // 数出两个编号的话，用户在聊天里看到「第 2 次」、回历史页却是另一次
  const labels = useMemo(
    () => buildSessionLabels(summaries.map((s) => s.session)),
    [summaries],
  );

  const marks = useMemo(() => {
    const m = new Map<DateStr, DayMark>();
    for (const s of summaries) {
      const key = toDateStr(new Date(s.session.startedAt));
      m.set(key, { count: (m.get(key)?.count ?? 0) + 1 });
    }
    return m;
  }, [summaries]);

  // 默认落在最近一次训练那天，不是今天：打开历史多半是想看上次练了什么，
  // 而今天很可能是个休息日。`picked` 一旦有值就不再跟着数据漂 ——
  // 否则用户在别处记一组，正在看的那天会被顶掉
  const [picked, setPicked] = useState<DateStr | null>(null);
  const latest = summaries[0];
  const selected =
    picked ?? (latest ? toDateStr(new Date(latest.session.startedAt)) : todayStr());

  const dayList = summaries.filter((s) => toDateStr(new Date(s.session.startedAt)) === selected);
  const daySets = dayList.reduce((n, s) => n + s.setCount, 0);
  // 这一天的容量里如果掺了按体重估算的组，体重太久没更新时要提醒一句
  const metrics = useBodyMetrics() ?? [];
  const bodyweightWarning = bodyweightEstimateWarning(
    dayList.flatMap((s) => s.sets),
    metrics,
  );

  return (
    <>
      <CalendarMonth marks={marks} selected={selected} onSelect={setPicked} />

      <div className="section-label">
        {humanDay(selected)}
        {dayList.length > 0 && ` · ${dayList.length} 次训练 · ${daySets} 组`}
      </div>

      {dayList.length === 0 ? (
        <div className="card">
          <div className="card__hint">这天没有训练。日历上有颜色的日子点一下就能看那天的记录。</div>
        </div>
      ) : (
        <div className="card card--flush">
          {dayList.map((s) => {
            // 一天两次时标题变成「训练（第 2 次）」；当天只有一次就还是原来的样子
            const label = labels.get(s.session.id)?.label ?? (s.session.title || '训练');
            // 钟点只在真有的时候显示。AI 补录的会话 startedAt === endedAt === 当天中午
            // （见 repo 的 logWorkout），对它写「12:00 开始」是在编造一个用户从没在过的时刻
            const at = realStartTime(s.session);
            return (
              <button
                key={s.session.id}
                className="row row--tap"
                style={{ width: '100%', textAlign: 'left' }}
                onClick={() => nav.push({ name: 'session', sessionId: s.session.id })}
              >
                <div className="row__main">
                  <div className="row__title">{label}</div>
                  {/* 第一行保持原样：时间、组数、容量、时长。部位另起一行，
                      免得一条长串里数字和部位混在一起难扫 */}
                  <div className="row__sub">
                    {at !== null && `${formatTime(at)} 开始 · `}
                    {s.setCount} 组
                    {s.volume > 0 && ` · ${Math.round(s.volume).toLocaleString('zh-CN')} kg`}
                    {s.durationMs > 0 && ` · ${formatDuration(s.durationMs)}`}
                  </div>
                  {s.muscles.length > 0 && (
                    <div className="row__sub" style={{ color: 'var(--text-faint)' }}>
                      {s.muscles.map((m) => MUSCLE_GROUP_LABEL[m]).join(' · ')}
                    </div>
                  )}
                </div>
                {/* 没结束的训练也在历史里。不给个标记的话，它看起来就是一条
                    「没有时长」的普通记录 */}
                {s.session.status === 'in_progress' && <span className="badge">进行中</span>}
                <span className="row__chevron">›</span>
              </button>
            );
          })}
        </div>
      )}

      {bodyweightWarning && (
        <div
          className="card__hint"
          style={{ marginTop: 10, lineHeight: 1.6, color: 'var(--text-faint)' }}
        >
          {bodyweightWarning}
        </div>
      )}
    </>
  );
}

function StatsPane() {
  const [rangeKey, setRangeKey] = useState(DEFAULT_RANGE);
  const picked = RANGES.find((r) => r.value === rangeKey) ?? RANGES[1]!;
  const stats = useTrainingStats(picked.range);

  // 还在加载时什么都不画。闪一帧「这段时间没有训练」比空白更糟 ——
  // 用户会以为数据丢了
  if (!stats) return null;

  const { load, time, weeks, weeksTruncated } = stats;
  const total = durationParts(time.totalMs);

  // 组数（频次）来自 intensity、容量来自 byMuscle，两边都是按 MUSCLE_GROUPS
  // 排好的同样 9 行，按肌群名对上即可 —— 各排各的再按下标 join 会多一个
  // 「哪天有人改了排序就静默错位」的机会
  const volumeOf = new Map(load.byMuscle.map((r) => [r.muscle, r.volume]));
  const muscleRows = stats.intensity.map((row) => ({
    ...row,
    volume: volumeOf.get(row.muscle) ?? 0,
  }));

  /** 合计行的每周组数。weeks 为 0 的情况和 muscleIntensity 里同一处理 */
  const totalPerWeek = load.weeks > 0 ? load.totalSets / load.weeks : load.totalSets;

  return (
    <>
      <Segmented
        label="统计时间范围"
        options={RANGES.map((r) => ({ value: r.value, label: r.label }))}
        value={rangeKey}
        onChange={setRangeKey}
        small
      />

      <div className="section-label">训练概况</div>
      <div className="card card--plain">
        <StatRow>
          <Stat label="训练次数" value={time.sessionCount} unit="次" />
          <Stat
            label="运动时间"
            value={time.timedCount === 0 ? '—' : total.value}
            unit={time.timedCount === 0 ? undefined : total.unit}
            hint={time.timedCount === 0 ? '没有记录时长的训练' : undefined}
          />
          <Stat
            label="平均每次"
            value={time.avgMs === null ? '—' : durationParts(time.avgMs).value}
            unit={time.avgMs === null ? undefined : durationParts(time.avgMs).unit}
            hint={time.timedCount > 0 ? `按 ${time.timedCount} 次算` : undefined}
          />
        </StatRow>
        <div style={{ marginTop: 16 }}>
          <StatRow>
            <Stat label="有效组数" value={load.setCount} unit="组" hint="不含热身" />
            {/* 用 tonnage 而不是 totalVolume：前者是「重量 × 次数」，和记录页的
                「本次总容量」、下面柱状图的每根柱子同一个口径。totalVolume 把
                兼练肌群那半份也算进去，会明显大于举起来的重量 —— 两个都叫
                「总容量」的数字摆在同一屏，用户只会以为哪里算错了 */}
            <Stat
              label="总容量"
              value={load.tonnage > 0 ? Math.round(load.tonnage).toLocaleString('zh-CN') : '—'}
              unit={load.tonnage > 0 ? 'kg' : undefined}
              hint="引体等含自重"
            />
          </StatRow>
        </div>
        {stats.bodyweightWarning && (
          <div
            style={{
              marginTop: 12,
              paddingTop: 10,
              borderTop: '1px solid var(--border)',
              fontSize: 12.5,
              color: 'var(--text-faint)',
              lineHeight: 1.5,
            }}
          >
            {stats.bodyweightWarning}
          </div>
        )}
      </div>

      {/* 图在上面、表在下面，不分两个视图、也不做切换。

          图只有「组数」一个维度（颜色就是组数），容量和占比它答不了 —— 所以
          表不是图的另一种画法，是它的补充，两个都得在场。图那边原先自带一个
          「看表格」开关，撤掉了：切换的另一头只会是这张表，而这张表本来就
          要多两列，做成切换等于「点一下才看得到另一列数字」，白白多一次交互。

          空窗口那句话在图里（「整个人体图都是灰的」），这里不再重复一遍 ——
          同一屏上两张卡各说一句同义的话，是最容易被忽略的那种啰嗦 */}
      <div className="section-label">训练部位</div>
      <div className="card">
        <BodyFigure intensity={stats.intensity} setCount={load.setCount} />
      </div>
      <div className="card" style={{ marginTop: 12 }}>
        <table className="bodyfig__table">
          <thead>
            <tr>
              <th>部位</th>
              <th className="num">每周组数</th>
              <th className="num">容量</th>
              <th className="num">占比</th>
            </tr>
          </thead>
          <tbody>
            {/* 恒 9 行、固定顺序。按容量排序看着更「智能」，但换个时间窗顺序就变，
                找同一个部位得重新扫一遍；空行留着还能一眼看出哪块没练到 */}
            {muscleRows.map((row) => (
              <tr key={row.muscle}>
                <td>
                  {MUSCLE_GROUP_LABEL[row.muscle]}
                  <span className="bodyfig__table-note"> {MUSCLE_LEVEL_LABEL[row.level]}</span>
                </td>
                <td className="num">{row.setsPerWeek > 0 ? row.setsPerWeek.toFixed(1) : '—'}</td>
                <td className="num">
                  {row.volume > 0 ? Math.round(row.volume).toLocaleString('zh-CN') : '—'}
                  {row.volume > 0 && <span className="bodyfig__table-note"> kg</span>}
                </td>
                <td className="num">
                  {row.volume > 0 ? `${Math.round((row.volume / load.totalVolume) * 100)}%` : '—'}
                </td>
              </tr>
            ))}
            {/* 合计行不能省。占比的分母是「各部位分摊到的负荷」，它比上面的
                「总容量」大 —— 一次卧推的重量同时记进胸和肩。不把这个分母
                摆出来，用户把这一列加一遍再和总容量对，只会以为总数算错了 */}
            <tr className="bodyfig__table-total">
              <td>合计</td>
              <td className="num">{totalPerWeek > 0 ? totalPerWeek.toFixed(1) : '—'}</td>
              <td className="num">
                {load.totalVolume > 0 ? Math.round(load.totalVolume).toLocaleString('zh-CN') : '—'}
                {load.totalVolume > 0 && <span className="bodyfig__table-note"> kg</span>}
              </td>
              <td className="num">{load.totalVolume > 0 ? '100%' : '—'}</td>
            </tr>
          </tbody>
        </table>

        {/* 用模板字符串而不是多行 JSX 文本：JSX 会把换行接成一个空格，
            中文里就成了「进两行， 合计」——逗号后面多一个空格，肉眼看得出来 */}
        {load.setCount > 0 && (
          <div className="bodyfig__note">
            {`每周 ${WEEKLY_SET_BAND.low}–${WEEKLY_SET_BAND.high} 组是常见的增肌区间，少于 ${
              WEEKLY_SET_BAND.low * APPROACH_RATIO
            } 组基本没有刺激。`}
          </div>
        )}
        {load.setCount > 0 && (
          <div className="bodyfig__note">
            {/* 「合计比总容量大」这句话是有条件的：只有存在兼练肌群时才成立。
                没有兼练动作的人（自己建的动作默认不带 secondaryMuscles）
                两块数字相等，还写着「大于」就是明着说错 */}
            {load.totalVolume > load.tonnage
              ? `兼练肌群按半组计入：卧推的每组给肩和手臂各算 0.5 组，所以「每周组数」和「合计」是分摊口径，比实际练的多，合计也就大于上面的「总容量」。`
              : '这些动作都没有兼练肌群，容量「合计」就是各部位容量之和，和上面的「总容量」相等。'}
          </div>
        )}
        {/* 动作被删掉的那些组。静默丢掉就是「遗漏导致的谎话」——
            总量和上面每一行之和对不上时，用户只会以为哪里算错了 */}
        {load.unattributedSets > 0 && (
          <div className="bodyfig__note">
            另有 {load.unattributedSets} 组来自已删除的动作，不计入上面任何一行。
          </div>
        )}
      </div>

      <div className="section-label">每周容量</div>
      <div className="card">
        <BarChart
          bars={weeks.map((b) => ({
            key: b.weekKey,
            value: Math.round(b.volume),
            label: `${b.weekStart.getMonth() + 1}/${b.weekStart.getDate()}`,
            detail: `${b.setCount} 组`,
          }))}
          height={172}
          yUnit="kg"
          formatTooltip={(b) => `${Math.round(b.value).toLocaleString('zh-CN')} kg · ${b.detail ?? ''}`}
        />
        <div className="card__hint" style={{ marginTop: 10, lineHeight: 1.6 }}>
          {/* 「柱子加起来和总容量对不上」这句话必须分情况说：截断时柱子**少于**
              总量（早的那些周根本没画），不截断时是**略多于**（头尾两周不满 7 天，
              会把窗口外那几天的组也算进来）。方向相反，不能共用一句。
              两句都用模板字符串拼 —— 多行 JSX 文本会在中文逗号后面插一个空格 */}
          {weeksTruncated
            ? `按周（周一起算）聚合。时间窗太长，这里只画了最近 ${MAX_VOLUME_WEEKS} 周，更早的容量没画出来，所以柱子加起来少于上面的总容量。增肌看它是否稳步上升，减脂看能不能维持住 —— 掉得太快说明吃得太少，肌肉会跟着一起掉。`
            : '按周（周一起算）聚合。头尾两周可能不满 7 天，会把窗口外那几天的量也算进来，所以柱子加起来略多于上面的总容量。增肌看它是否稳步上升，减脂看能不能维持住 —— 掉得太快说明吃得太少，肌肉会跟着一起掉。'}
        </div>
      </div>
    </>
  );
}

export function SessionDetailScreen({ sessionId }: { sessionId: ID }) {
  const nav = useNav();
  const session = useSession(sessionId);
  const exercises = useExercises(true);
  // 这一层只拿得到 sessionId（useSession），算不出「当天第几次」——
  // 序号要拿同一天的全部兄弟会话才数得出来，所以整份都取回来
  const allSessions = useSessions();
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 编辑一组时把动作和它对上的计划行一起带上：没有它们，历史里就没法补质量开关
  const [editing, setEditing] = useState<{
    set: SetEntry;
    we: WorkoutExercise;
    target: PlanSetTarget | null;
  } | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [fixingEnd, setFixingEnd] = useState(false);
  const metrics = useBodyMetrics() ?? [];

  const data = useLiveQuery(async () => {
    const wes = (await db.workoutExercises.where('sessionId').equals(sessionId).toArray())
      .filter((w) => !w.deletedAt)
      .sort((a, b) => a.order - b.order);
    const sets = (await db.sets.where('sessionId').equals(sessionId).toArray())
      .filter((s) => !s.deletedAt)
      .sort(bySetOrder);
    return { wes, sets };
  }, [sessionId]);

  const exerciseById = useMemo(() => {
    const m = new Map<string, Exercise>();
    for (const e of exercises ?? []) m.set(e.id, e);
    return m;
  }, [exercises]);

  // 与历史列表、与 AI 写工具同一处实现（lib/sessionLabel）
  const label = useMemo(
    () => (allSessions ? buildSessionLabels(allSessions).get(sessionId) : undefined),
    [allSessions, sessionId],
  );

  if (!session) {
    return (
      <>
        <Header title="训练详情" onBack={() => nav.back()} />
        <div className="screen">
          <Empty icon="search" title="找不到这次训练" body="它可能已经被删除了" />
        </div>
      </>
    );
  }

  const sets = data?.sets ?? [];
  const working = workingSets(sets);
  const durationMs = (session.endedAt ?? session.startedAt) - session.startedAt;
  // AI 补录的会话 startedAt === endedAt，算出来的时长是 0。那不是「练了 0 分钟」，
  // 而是「这次补录没有时长」—— 有真实起止的训练才给时长和钟点
  const at = realStartTime(session);
  // 容量和记录页、历史预览同一个口径：引体等四个自重动作按训练当时的体重计入
  const bodyweightOf = bodyweightLookup(metrics);
  const volume = working.reduce((n, s) => n + setVolume(s, bodyweightOf), 0);
  // 忘了点「完成」、隔夜才补点的训练：结束时间比最后一组晚出一大截。
  // 给一个一键修正的入口，已经结束的这类记录也能改回来
  const lastSetAt = lastActivityAt(sets);
  const staleGap = forgottenSessionGap(session.endedAt, lastSetAt);

  // 计划达标：动作上的目标是从开始训练那一刻快照下来的，
  // 之后计划被改/删都不影响这里
  const planExercises = (data?.wes ?? []).map((we) => {
    const weSets = sets.filter((s) => s.workoutExerciseId === we.id);
    const targets = planTargetsOfExercise(we);
    const metricType = exerciseById.get(we.exerciseId)?.metricType;
    const progress = targets
      ? planRowsProgress(targets, weSets, {
          ...(metricType !== undefined ? { metricType } : {}),
          bodyweight: bodyweightOf,
        })
      : null;
    return { we, sets: weSets, targets, metricType, progress };
  });
  const withTarget = planExercises.filter(
    (r): r is typeof r & { progress: NonNullable<typeof r.progress> } => r.progress !== null,
  );
  const planTotal = planRowsSummary(
    planExercises.map((r) => ({
      targets: r.targets,
      sets: r.sets,
      ...(r.metricType !== undefined ? { metricType: r.metricType } : {}),
      bodyweight: bodyweightOf,
    })),
  );

  return (
    <>
      <Header
        title={label?.label ?? (session.title || '训练')}
        // 还没结束的训练算不出时长。endedAt 为空时 durationMs 是 0，写「0 分钟」
        // 会让人以为自己练了 0 分钟，而不是「正在练」
        sub={
          session.status === 'in_progress'
            ? `${humanDay(session.startedAt)} · 进行中`
            : at !== null
              ? `${humanDay(session.startedAt)} · ${formatTime(at)} 开始 · ${formatDuration(durationMs)}`
              : humanDay(session.startedAt)
        }
        onTitleTap={() => setTitleEditing(true)}
        onBack={() => nav.back()}
      />

      <div className="screen">
        <div className="card">
          <StatRow>
            <Stat label="有效组数" value={working.length} unit="组" />
            <Stat
              label="总容量"
              value={
                volume > 0
                  ? Math.round(volume).toLocaleString('zh-CN')
                  : '—'
              }
              unit="kg"
            />
            <Stat
              label="时长"
              value={
                session.status === 'in_progress'
                  ? '进行中'
                  : at !== null
                    ? Math.round(durationMs / 60_000)
                    : '—'
              }
              unit={session.status === 'in_progress' || at === null ? undefined : '分'}
            />
          </StatRow>
        </div>

        {withTarget.length > 0 && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__head">
              <div style={{ minWidth: 0 }}>
                <div className="card__title">计划达标</div>
                <div className="card__hint" style={{ marginTop: 3 }}>
                  {planTotal.achievedExercises}/{planTotal.targetExercises} 个动作达标
                  {planTotal.targetVolume != null
                    ? ` · 计划容量 ${Math.round(planTotal.targetVolume).toLocaleString('zh-CN')} kg · 实际 ${Math.round(planTotal.volume).toLocaleString('zh-CN')} kg`
                    : ''}
                  {planTotal.targetRows > 0
                    ? ` · ${planTotal.metRows}/${planTotal.targetRows} 组达标`
                    : ''}
                  {planTotal.qualityCheckedRows > 0
                    ? ` · 质量 ${planTotal.qualityRows}/${planTotal.qualityCheckedRows} 组`
                    : ''}
                </div>
              </div>
              {session.planId && (
                <button
                  className="btn btn--ghost"
                  style={{ flexShrink: 0, minHeight: 32, fontSize: 13 }}
                  onClick={() => nav.push({ name: 'plan-detail', planId: session.planId as ID })}
                >
                  查看原计划 ›
                </button>
              )}
            </div>

            {withTarget.map(({ we, sets: weSets, metricType, progress }) => {
              // 热身组不占计划行，和「计划外」的组一起放在动作末尾
              const otherSets = [
                ...weSets.filter((s) => s.isWarmup),
                ...progress.extraSets,
              ].sort(bySetOrder);
              return (
                <div
                  key={we.id}
                  style={{
                    borderTop: '1px solid var(--border)',
                    paddingTop: 10,
                    marginTop: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      fontSize: 14.5,
                    }}
                  >
                    <span
                      style={{
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        fontWeight: 650,
                      }}
                    >
                      {we.exerciseNameSnapshot}
                    </span>
                    <span
                      style={{
                        flexShrink: 0,
                        color: progress.achieved ? 'var(--green)' : 'var(--text-faint)',
                        fontWeight: 600,
                        fontSize: 13,
                      }}
                    >
                      {progress.achieved
                        ? '已达标'
                        : `${progress.rows.filter((r) => r.done).length}/${progress.rows.length} 组`}
                    </span>
                  </div>

                  {we.planNote && (
                    <div className="card__hint" style={{ color: 'var(--gold)', marginTop: 2 }}>
                      {we.planNote}
                    </div>
                  )}

                  <div style={{ marginTop: 4 }}>
                    {progress.rows.map((row) => (
                      <button
                        key={row.index}
                        className="row row--tap"
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          paddingLeft: 0,
                          paddingRight: 0,
                        }}
                        onClick={() => {
                          if (row.set) setEditing({ set: row.set, we, target: row.target });
                        }}
                      >
                        <span
                          style={{
                            width: 46,
                            flexShrink: 0,
                            fontSize: 12.5,
                            color: 'var(--text-faint)',
                          }}
                        >
                          第{row.index + 1}组
                        </span>
                        <div className="row__main">
                          <div style={{ fontSize: 14.5 }}>
                            {planSetTargetText(row.target, metricType) || '完成这一组'}
                            {row.target.note && (
                              <span style={{ color: 'var(--gold)' }}> · {row.target.note}</span>
                            )}
                          </div>
                          <div
                            style={{
                              fontSize: 12.5,
                              marginTop: 2,
                              color: 'var(--text-faint)',
                              lineHeight: 1.5,
                            }}
                          >
                            {row.set ? (
                              <>
                                实际 {planSetActualText(row.set, metricType)}
                                {row.met === true && (
                                  <span style={{ color: 'var(--green)' }}> · ✓达标</span>
                                )}
                                {row.met === false && (
                                  <span style={{ color: 'var(--red)' }}> · 未达标</span>
                                )}
                                {row.quality === true && (
                                  <span style={{ color: 'var(--green)' }}> · 质量✓</span>
                                )}
                                {row.quality === false && (
                                  <span style={{ color: 'var(--red)' }}> · 质量✗</span>
                                )}
                                {row.quality === null && row.target.note && ' · 质量未记录'}
                                {row.set.note ? ` · ${row.set.note}` : ''}
                              </>
                            ) : (
                              '未记录'
                            )}
                          </div>
                        </div>
                        {row.set && <span className="row__chevron">›</span>}
                      </button>
                    ))}

                    {otherSets.map((s) => (
                      <button
                        key={s.id}
                        className="row row--tap"
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          paddingLeft: 0,
                          paddingRight: 0,
                        }}
                        onClick={() => setEditing({ set: s, we, target: null })}
                      >
                        <span style={{ width: 46, flexShrink: 0 }} />
                        <div className="row__main">
                          <div style={{ fontSize: 14.5 }}>
                            {planSetActualText(s, metricType)}
                            {s.isWarmup && (
                              <span className="badge" style={{ marginLeft: 6 }}>
                                热身
                              </span>
                            )}
                          </div>
                          <div className="row__sub">计划外</div>
                        </div>
                        <span className="row__chevron">›</span>
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {staleGap !== null && lastSetAt !== null && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__hint">
              最后一组之后又挂了 {formatDuration(staleGap)} 才结束，可能是忘了点「完成」。
              按最后一组（{formatTime(lastSetAt)}）结束的话，时长是{' '}
              {formatDuration(Math.max(0, lastSetAt - session.startedAt))}。
            </div>
            <button
              className="btn btn--block"
              style={{ marginTop: 10 }}
              disabled={fixingEnd}
              onClick={() => {
                setFixingEnd(true);
                void updateSession(session.id, { endedAt: lastSetAt }).finally(() =>
                  setFixingEnd(false),
                );
              }}
            >
              按最后一组结束时间修正
            </button>
          </div>
        )}

        {planExercises.map(({ we, sets: weSets, progress }) => {
          const maxWeight = Math.max(0, ...weSets.filter((s) => !s.isWarmup).map((s) => s.weightKg));
          return (
            <div className="card" key={we.id} style={{ marginTop: 12 }}>
              <div className="card__head">
                <div className="card__title">{we.exerciseNameSnapshot}</div>
                {maxWeight > 0 && <span className="badge">最重 {maxWeight}kg</span>}
              </div>
              {progress ? (
                // 计划行连同计划外的组都已经列在上面的「计划达标」里，这里不再重复；
                // 点那一行照样能改，这张卡只剩「移除这个动作」这个入口
                <div className="card__hint">
                  每一组都在上面的「计划达标」里，点那一行就能修改或补质量记录。
                </div>
              ) : (
                weSets.map((s, i) => (
                  <button
                    key={s.id}
                    className="row row--tap"
                    style={{ width: '100%', textAlign: 'left', paddingLeft: 0, paddingRight: 0 }}
                    onClick={() => setEditing({ set: s, we, target: null })}
                  >
                    <span style={{ width: 22, fontSize: 13.5, color: 'var(--text-faint)' }}>{i + 1}</span>
                    <div className="row__main">
                      <div className="num" style={{ fontSize: 16, fontWeight: 600 }}>
                        {s.weightKg > 0 ? `${s.weightKg}kg × ${s.reps}` : `${s.reps} 次`}
                        {s.durationSec ? ` · ${s.durationSec}秒` : ''}
                      </div>
                    </div>
                    {s.isWarmup && <span className="badge">热身</span>}
                    {s.rir !== null && s.rir !== undefined && <span className="badge">RIR {s.rir}</span>}
                    <span className="row__chevron">›</span>
                  </button>
                ))
              )}
              {/* 这是这张卡上唯一会删数据的按钮，得让人看出来它可点、且是危险动作。
                  之前用 --text-faint 的灰字，看着跟禁用状态没区别 */}
              <button
                className="btn btn--danger btn--block"
                style={{
                  marginTop: 8,
                  borderTop: '1px solid var(--border)',
                  borderRadius: 0,
                  fontSize: 14.5,
                  minHeight: 40,
                }}
                onClick={() => void removeWorkoutExercise(we.id)}
              >
                移除这个动作及其全部组
              </button>
            </div>
          );
        })}

        {session.notes && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card__hint" style={{ marginBottom: 6 }}>
              备注
            </div>
            <div style={{ fontSize: 15.5, lineHeight: 1.6 }}>{session.notes}</div>
          </div>
        )}

        <button
          className="btn btn--danger btn--block"
          style={{ marginTop: 24 }}
          onClick={() => setConfirmDelete(true)}
        >
          删除这次训练
        </button>
      </div>

      {editing && (
        <SetEditor
          // 理由同记录页：草稿只在挂载时取一次，换一组靠 key 重挂载
          key={editing.set.id}
          metricType={exerciseById.get(editing.set.exerciseId)?.metricType ?? 'weight_reps'}
          equipment={exerciseById.get(editing.set.exerciseId)?.equipment ?? 'barbell'}
          draft={draftFromSet(editing.set)}
          title="修改这一组"
          // 计划行带上目标，历史里也能补「质量达标」和本组备注
          planTarget={editing.target ?? undefined}
          onSave={(d) => void updateSet(editing.set.id, parseDraft(d))}
          onDelete={() => void deleteSet(editing.set.id)}
          onClose={() => setEditing(null)}
        />
      )}

      {titleEditing && (
        <SessionTitleSheet
          sessionId={sessionId}
          title={session.title ?? ''}
          onClose={() => setTitleEditing(false)}
        />
      )}

      {confirmDelete && (
        <ConfirmSheet
          title="删除这次训练"
          message="这次训练及其全部组都会被删除。删除是永久性的，无法撤销。"
          confirmLabel="删除"
          danger
          onConfirm={() => {
            void deleteSession(sessionId);
            nav.goHome();
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  );
}
