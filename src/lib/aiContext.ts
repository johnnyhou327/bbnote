import type {
  AIMessage,
  DateStr,
  DerivedAgg,
  GoalMetric,
  GoalStatus,
  Millis,
  MuscleGroup,
  Sex,
} from '../db/types';
import {
  DERIVED_AGG_LABEL,
  GOAL_METRIC_LABEL,
  GOAL_METRIC_UNIT,
  MUSCLE_GROUP_LABEL,
} from '../db/types';
import { goalAchieved } from './calc';
import type { ChatTurn } from './llm';

/**
 * 送给模型的「用户数据」文本。
 *
 * 分成「repo 采集、lib 格式化」两半，是为了让这里的每一行输出都能脱离
 * Dexie 单测到字符级 —— 这段文本会被真的发出去，也是用户点「ⓘ」时看到的
 * 东西，两者必须是同一份。
 */

/**
 * 上下文里各段的条数上限。集中放在这里，好按实际效果调。
 * repo 采集时按它取数，格式化时按它输出。
 */
export const AI_CONTEXT_LIMITS = {
  weeks: 8,
  weightLog: 8,
  records: 8,
  sessions: 6,
  /** 一次训练的典型动作数是 4–6，取 6 是为了让常见训练完整呈现 */
  exercisesPerSession: 6,
  measures: 6,
  /** 「其他指标」往回看的日历天数 */
  measureDays: 90,
};

/**
 * 「用户数据」段的硬上限。
 *
 * 不是洁癖：这一段会占掉每次请求的输入 token，而一次对话每轮都要重发。
 * 没有上限的话，练了两年的库会长到几万字，用户每问一句都在为一份自己
 * 没看过的报告付钱。
 */
export const MAX_CONTEXT_CHARS = 4000;

/**
 * 历史窗口。按条数和字符数双限，谁先到算谁。
 * 只限条数，遇到几条超长的回复照样会撑爆；只限字符数，又会把很多条
 * 短对话挤掉。两个都要有。
 */
export const MAX_HISTORY_TURNS = 20;
export const MAX_HISTORY_CHARS = 8000;

export interface AIContextSnapshot {
  today: DateStr;
  heightCm: number | null;
  weight: { value: number; date: DateStr } | null;
  bodyFat: { value: number; date: DateStr } | null;
  /** 资料里填的性别。没填是 null，模型要知道「算不出」而不是猜 */
  sex: Sex | null;
  /** 由生日现算的年龄，和界面同一个口径 */
  ageYears: number | null;
  /**
   * 皮褶体脂估算（Jackson-Pollock 三处法 + Siri），最近一次算得出来的。
   * **估算是派生值**，和手输/体脂秤的 bodyFat 是两个来源，不能互相代替
   */
  caliper: { date: DateStr; typeLabel: string; bodyFatPct: number; method: string } | null;
  /** 由身高和最新体重派生 */
  bmi: number | null;
  /** 近 28 天累计变化 */
  weightDelta28Kg: number | null;
  /** 近 28 天的周均速率 */
  weightPerWeekKg: number | null;
  weightLog: { date: DateStr; weightKg: number; bodyFatPct: number | null }[];
  weeks: {
    weekStart: DateStr;
    sessionCount: number;
    setCount: number;
    volumeKg: number;
    /**
     * 各肌群的**组数**，按组数降序，只留大于零的。
     * 不用容量：俯卧撑这类部分自重动作不计容量，只看容量会得出
     * 「背练得少」的错误结论，组数才是跨动作可比的
     */
    byMuscle: [MuscleGroup, number][];
  }[];
  records: {
    exerciseName: string;
    /** 最重的那一组 */
    maxWeightKg: number;
    maxWeightReps: number;
    maxWeightDate: DateStr;
    bestE1RM: number | null;
    workingSets: number;
  }[];
  sessions: {
    date: DateStr;
    title: string;
    exercises: { name: string; setCount: number; topWeightKg: number; topReps: number }[];
  }[];
  measures: {
    label: string;
    unit: string;
    decimals: number;
    date: DateStr;
    /** 分项。label 为空串表示单值指标，不显示分项名 */
    parts: { label: string; value: number }[];
  }[];
  /**
   * 自动计算的指标（例如「最大握力」= 当日握力的全历史最大值）。
   * 值是现算的，不是某一天的一条记录 —— 摘要里必须带上来源和算法，
   * 否则模型会把它当成「某天测出来的一个数」
   */
  derivedMetrics: {
    label: string;
    unit: string;
    decimals: number;
    agg: DerivedAgg;
    sourceLabel: string;
    parts: { label: string; value: number }[];
    latestSourceDate: DateStr | null;
    sourceRecordCount: number;
  }[];
  goals: {
    title: string;
    metric: GoalMetric;
    /** 算不出来的目标（比如没绑动作的 1RM 目标）为 null */
    current: number | null;
    target: number;
    targetDate: DateStr;
    startDate: DateStr;
    direction: 'increase' | 'decrease';
    /** 库里的状态。达成后收进成就 = achieved；放弃 = abandoned */
    status: GoalStatus;
    /** 锁存过的达成（含「数据已达标、还没收进成就」） */
    achieved: boolean;
    achievedAt: DateStr | null;
    closedAt: Millis | null;
    /** 用户写的回顾备注（最新一版） */
    review: string | null;
  }[];
  /** 库里累计完成的训练次数。「更早的还有 N 次未列出」要用 */
  totalSessions: number;
}

/**
 * 系统提示词。
 *
 * 每一条都对应一类真实的坏回答，不是客套话：第 1 条防编造历史成绩
 * （模型看到「深蹲」两个字就会开始聊你「上个月的 140kg」，而库里没有），
 * 第 3 条禁表格是因为手机上一张表会横向溢出、根本读不了。
 *
 * 第 9–14 条是**写**工具落地时加的，同样对应具体的事故：
 * 第 9 条防「还没确认就说已经加好了」（用户看到的卡还挂着，它已经开始报完成），
 * 第 10 条防「用户只说练了硬拉，它自己补上 100kg×5」这类凭空造数 ——
 * 这正是上一轮那个把 8 组读成一行 140kg×3 的 bug 在写方向上的翻版，
 * 第 13 条防「一天练两次时认错那一次」：2026-10-14 真机上模型退回去新建了一次
 * 训练，就是因为没有人告诉它「一天可能两次、先看清是哪一次再动手」。
 */
export function buildSystemPrompt(): string {
  return [
    '你是 bbnote 的训练助手，帮用户理解自己的训练与身体数据、给出可执行的训练建议。',
    '',
    '规则：',
    '1. 只根据「用户数据」和工具返回的结果说话。没有的，直接说没有记录，不要推测，更不要编造历史成绩。',
    '2. 你能调用工具查本机数据库里的真实记录。摘要只是概览：凡是要精确数字的问题 —— 某一组的具体重量次数、某一天或某段日期的明细、某个动作的完整历史、个人纪录 —— 都必须先调工具查，不要拿摘要里的值当答案。',
    '3. 摘要里「N组（最重一组 X kg×Y）」只说明最重的那一组是 X×Y，**不代表 N 组都是 X×Y**。用户问「做了哪几组」时要逐组列出，用工具查。',
    '4. 引用纪录、容量、体重时带上日期和单位，写清是哪个动作。',
    '5. 用中文回答，简洁口语化，先给结论再给理由。不要用 Markdown 表格（手机上显示不下），列表最多 5 条。',
    '6. 用户要训练计划时，先确认每周能练几天、有没有伤病，再给方案，不要一上来给一份 12 周的完整计划。',
    '7. 你不是医生。涉及疼痛、伤病、用药、极端减重时，先建议就医或咨询专业人士，不给具体医疗方案。',
    '8. 与训练无关的闲聊可以简短回应，然后拉回训练与身体数据。',
    '9. 你也能修改这台设备上的数据（动作库、训练记录、身体数据、身体指标库、自动计算指标、目标）。但每一次写都会先在用户面前弹一张确认卡，**用户点了确认之后才会真的写入**。所以调完写工具只能说「我整理好了，等你确认」，绝不能说「已经加好了」「已经记上了」；没调工具就更不能那么说。',
    '10. 写之前先查、绝不编造用户没说的数字：建动作或建指标前先查有没有同名的，记训练前把用户说的动作名解析成确切的动作，建目标前先拿到当前的体重/纪录值。用户只说「我练了硬拉」而没说重量次数时，必须先问清楚 —— 每一组的重量和次数都要用户明确说过，一组都不许替他填。',
    '11. 工具结果里带 `denied: true` 表示用户拒绝了这次写入。不要重试同一个写，也不要假装写成功了；可以问问他哪里不对、想怎么改，或者换个说法再提一次。',
    '12. 你没有删除能力，也不能改或删已经记下的组：动作和指标只能归档（归档不是删除，历史记录照常保留），训练记录、身体数据、目标都不能删。往一次训练里**加**新组是 `append_to_session` 的事。用户要删要改的时候，让他自己去相应的页面操作。',
    '13. 往已有的训练里补数据用 `append_to_session`，不要用 `log_workout` 再新建一次。用户说「补录到某天那次训练里」「那天第二次再加一组」「漏记的几组并进去」时就是它。**一天可能练两次**（早上一次晚上一次），所以动手前先用 `get_workouts` 看清那天有哪几次训练，再用 `which`（当天第几次，1 起）或 `sessionId` 指名道姓；那天有两次以上、而用户没说清是哪一次时，先问清楚，不要猜。只有补录一次**还没记过**的完整训练时才用 `log_workout`。',
    '14. 数据里的「皮褶体脂」是用体脂钳三处皮褶（毫米）按 Jackson-Pollock 三处法 + Siri 公式现算的**估算值**，不是手输或体脂秤的正式体脂率。引用时必须说明这是估算、来源是什么，并且和手输的体脂率分开说；两者差 3–5 个百分点是正常的，不要拿其中一个去否定另一个。用户资料里没填性别或生日时算不出来，如实说缺资料，不要猜年龄。',
    '15. 「自动计算的指标」（例如「最大握力」= 来源指标的全历史最大值）是每次打开都按来源的全部历史**现算**的当前值，不是某一天手测的一条记录。引用时要说清算法和来源（「按当日握力的全部历史取最大」），不要说成「9 月 2 日测出 55kg」；这类指标也不能手动记录，要记原始读数就去记它的来源指标。',
    '16. 用户想建一个「从历史里自动取最大值/最小值/最新一次/平均/累计」的指标时，用 `create_derived_metric`（算法只有 max、min、latest、mean、sum 这五种，不支持写公式），**不要**用 `create_measure_type` 建一个空指标再让用户手填。也不要基于另一个自动计算的指标再建一个（v1 不支持嵌套）。',
    '17. 目标有四种状态：进行中、已达标（数据到了、用户还没收进成就）、已达成（已归档）、已放弃。**达成是锁存的**：一个目标达标过就不会因为之后的体重/成绩回弹变回进行中，所以你看到「已达成、当前值又低于目标」是正常的，不要提示用户「目标又没达成了」。已达成/已放弃的目标只用于复盘，不要催进度，也不要把它们当成正在进行的计划。',
    '18. 用户要复盘一个已结束的目标时，把目标本身（指标、起点、目标值、实际用了多少天、提前还是超期）、他的回顾备注、以及同期训练一起看：先引用数据，再说观察，最后给一两条下次可以试的做法。不要给分数，也不要说「你本可以」这种事后诸葛亮的话。',
    '19. 回顾备注是用户自己写的一段文字，有多次修改记录。**想改它之前先把当前内容念给他听**，改完的版本要一字不差地和他说清楚（`set_goal_review` 的确认卡上就是这么写的），不要概括成「我帮你润色了一下」。',
  ].join('\n');
}

/**
 * 把数据作为**一次性首条 user 消息**拼进去，而不是塞进 system：
 * system 在各家协议里的位置和权限规则都不一样（Anthropic 是顶层字段，
 * OpenAI 是 messages[0]），首条 user 消息则两边都吃。这段也不落库、
 * 每轮重新生成 —— 所以模型每一轮看到的都是最新数据。
 */
export function buildFirstUserMessage(context: string): string {
  return `[以下是用户的最新数据，每次对话都会重新生成]\n${context}\n[数据结束。下面是正常的对话]`;
}

interface ContextView {
  exercisesPerSession: number;
  records: number;
  weightLog: number;
  weeks: number;
}

/** 一位小数，去掉浮点尾巴 */
function r1(v: number): string {
  return String(Math.round(v * 10) / 10);
}

/** 带符号的小数，用于「+0.4」「-0.15」 */
function signed(v: number, digits = 1): string {
  const n = Math.round(v * 10 ** digits) / 10 ** digits;
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}`;
}

/** 千分位。容量动辄五位数，不分位读起来要一位一位数 */
function group(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** '2026-09-20' → '09-20'。上下文里全是同年日期，年份是噪声 */
function md(date: DateStr): string {
  return date.length >= 10 ? date.slice(5) : date;
}

/**
 * 压成一行并截断。回顾备注是用户写的自由文本，可能带换行 ——
 * 原样塞进摘要会把列表结构撑乱，模型也会把换行读成新的条目
 */
function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** 被截断的小节要说明截掉了多少，否则模型会以为自己看到了全部 */
function omitted(shown: number, total: number): string {
  const n = total - shown;
  return n > 0 ? `（已省略 ${n} 条）` : '';
}

/**
 * 格式化。长度超出上限时按「最不重要先砍」逐条降级：
 * 每场训练的动作数 → 个人纪录条数 → 体重记录条数 → 周数。
 * 顺序是刻意的：动作明细只是佐证，而周训练量是「我最近练得够不够」的
 * 主要依据，最后一个才动。
 */
export function formatAIContext(snap: AIContextSnapshot): string {
  const view: ContextView = {
    exercisesPerSession: AI_CONTEXT_LIMITS.exercisesPerSession,
    records: snap.records.length,
    weightLog: snap.weightLog.length,
    weeks: snap.weeks.length,
  };

  let text = render(snap, view);

  const steps: { key: keyof ContextView; floor: number }[] = [
    { key: 'exercisesPerSession', floor: 1 },
    { key: 'records', floor: 0 },
    { key: 'weightLog', floor: 0 },
    { key: 'weeks', floor: 0 },
  ];
  for (const { key, floor } of steps) {
    while (text.length > MAX_CONTEXT_CHARS && view[key] > floor) {
      view[key] -= 1;
      text = render(snap, view);
    }
  }

  // 兜底。照上面的降级顺序正常走不到这里（全砍到 0 只剩百来字），
  // 但上限是硬保证，留一道保险比超长好
  if (text.length > MAX_CONTEXT_CHARS) {
    return `${text.slice(0, MAX_CONTEXT_CHARS)}\n（内容过长，已截断）`;
  }
  return text;
}

function render(snap: AIContextSnapshot, view: ContextView): string {
  // 实际显示的条数。**不能写成 slice(-n)**：view 降到 0 时 slice(-0)
  // 等价于 slice(0)，会把整段原样还回来，上限就形同虚设
  const shownLog = Math.min(snap.weightLog.length, view.weightLog);
  const shownWeeks = Math.min(snap.weeks.length, view.weeks);
  const shownRecords = Math.min(snap.records.length, view.records);

  const out: string[] = [];

  // —— 今天 ——
  out.push('## 今天', snap.today);

  // —— 身体 ——
  out.push('## 身体');
  const body: string[] = [];
  body.push(snap.heightCm ? `身高 ${r1(snap.heightCm)}cm` : '身高：没有记录');
  body.push(
    snap.weight ? `最新体重 ${r1(snap.weight.value)}kg（${md(snap.weight.date)}）` : '体重：没有记录',
  );
  if (snap.bodyFat) body.push(`体脂 ${r1(snap.bodyFat.value)}%（${md(snap.bodyFat.date)}）`);
  // 皮褶估算是另一个来源，和上面那个体脂率并排写清「估算」
  if (snap.caliper) {
    body.push(
      `皮褶估算体脂 ${r1(snap.caliper.bodyFatPct)}%（${md(snap.caliper.date)}，${snap.caliper.method}，估算值）`,
    );
  }
  if (snap.sex !== null || snap.ageYears !== null) {
    const bits: string[] = [];
    if (snap.sex !== null) bits.push(`性别 ${snap.sex === 'male' ? '男' : '女'}`);
    if (snap.ageYears !== null) bits.push(`年龄 ${snap.ageYears} 岁`);
    body.push(bits.join('，'));
  }
  if (snap.bmi) body.push(`BMI ${r1(snap.bmi)}`);
  out.push(body.join('，'));
  if (snap.weightDelta28Kg !== null && snap.weightPerWeekKg !== null) {
    out.push(
      `近 28 天体重：累计 ${signed(snap.weightDelta28Kg)}kg，平均每周 ${signed(snap.weightPerWeekKg, 2)}kg`,
    );
  } else if (snap.weight) {
    out.push('近 28 天体重：记录不足两周，算不出趋势');
  }

  // —— 体重记录 ——
  const log = snap.weightLog.slice(snap.weightLog.length - shownLog).reverse();
  out.push(
    `## 体重记录（最近 ${shownLog} 条，新→旧）${omitted(shownLog, snap.weightLog.length)}`,
  );
  if (shownLog === 0) {
    out.push('（还没有任何体重记录）');
  } else {
    for (const w of log) {
      const fat = w.bodyFatPct ? `，体脂 ${r1(w.bodyFatPct)}%` : '';
      out.push(`${md(w.date)} ${r1(w.weightKg)}kg${fat}`);
    }
  }

  // —— 训练量 ——
  const weeks = snap.weeks.slice(snap.weeks.length - shownWeeks).reverse();
  out.push(`## 训练量（按周，最近 ${shownWeeks} 周，新→旧）${omitted(shownWeeks, snap.weeks.length)}`);
  if (shownWeeks === 0) {
    out.push('（还没有任何训练记录）');
  } else {
    for (const w of weeks) {
      const top = w.byMuscle.slice(0, 3).filter(([, v]) => v > 0);
      // 占比按**组数**算，不按容量 —— 俯卧撑等部分自重动作容量为 0，
      // 按容量算会把「背练得不少」显示成「背 0%」
      const share =
        w.setCount > 0 && top.length > 0
          ? `（${top.map(([g, v]) => `${MUSCLE_GROUP_LABEL[g]} ${Math.round((v / w.setCount) * 100)}%`).join(' ')}）`
          : '';
      out.push(
        `${md(w.weekStart)} 那周：${w.sessionCount} 次训练，${w.setCount} 组，容量 ${group(w.volumeKg)}kg${share}`,
      );
    }
  }

  // —— 个人纪录 ——
  const records = snap.records.slice(0, shownRecords);
  out.push(
    `## 个人纪录（按累计组数取前 ${shownRecords} 个动作）${omitted(shownRecords, snap.records.length)}`,
  );
  if (shownRecords === 0) {
    out.push('（还没有任何训练记录）');
  } else {
    for (const p of records) {
      const e1rm = p.bestE1RM ? `，估算 1RM ${r1(p.bestE1RM)}kg` : '';
      out.push(
        `${p.exerciseName}：最重 ${r1(p.maxWeightKg)}kg×${p.maxWeightReps}（${md(p.maxWeightDate)}）${e1rm}，累计 ${p.workingSets} 组`,
      );
    }
  }

  // —— 最近几次训练 ——
  out.push(`## 最近 ${snap.sessions.length} 次训练（新→旧）`);
  if (snap.sessions.length === 0) {
    out.push('（还没有任何训练记录）');
  } else {
    for (const s of snap.sessions) {
      const name = s.title.trim() === '' ? '训练' : s.title;
      const ex = s.exercises.slice(0, view.exercisesPerSession);
      const detail =
        ex.length === 0
          ? '没有记录动作'
          : `${ex.map((e) => `${e.name} ${e.setCount}组（最重一组 ${r1(e.topWeightKg)}kg×${e.topReps}）`).join('，')}${omitted(ex.length, s.exercises.length)}`;
      out.push(`${md(s.date)} ${name}：${detail}`);
    }
  }

  // —— 其他指标 ——
  out.push('## 其他指标（近 90 天）');
  if (snap.measures.length === 0) {
    out.push('（还没有记录任何身体指标）');
  } else {
    for (const m of snap.measures) {
      const parts = m.parts
        .map((p) =>
          p.label === '' ? p.value.toFixed(m.decimals) : `${p.label} ${p.value.toFixed(m.decimals)}`,
        )
        .join(' / ');
      const unit = m.unit ? ` ${m.unit}` : '';
      out.push(`${m.label}：${parts}${unit}（${md(m.date)}）`);
    }
  }

  // —— 自动计算的指标 ——
  // 与上面的「其他指标」分开写：那些是某天的读数，这些是随历史变化的当前值。
  // 混在一段里，模型很容易回一句「9 月 2 日最大握力 55kg」，听起来像那天测的
  if (snap.derivedMetrics.length > 0) {
    out.push('## 自动计算的指标（按来源的全部历史现算，不是某一天的记录）');
    for (const d of snap.derivedMetrics) {
      const parts = d.parts
        .map((p) =>
          p.label === '' ? p.value.toFixed(d.decimals) : `${p.label} ${p.value.toFixed(d.decimals)}`,
        )
        .join(' / ');
      const unit = d.unit ? ` ${d.unit}` : '';
      const value = parts === '' ? '还没有可算的记录' : `${parts}${unit}`;
      const tail =
        d.sourceRecordCount > 0
          ? `，来自「${d.sourceLabel}」的 ${d.sourceRecordCount} 条记录${
              d.latestSourceDate ? `，最近一条 ${md(d.latestSourceDate)}` : ''
            }`
          : '';
      out.push(`${d.label}：${value}（${DERIVED_AGG_LABEL[d.agg]}${tail}）`);
    }
  }

  // —— 目标 ——
  out.push('## 目标');
  if (snap.goals.length === 0) {
    out.push('（还没有设定目标）');
  } else {
    for (const g of snap.goals) {
      const unit = GOAL_METRIC_UNIT[g.metric];
      const cur = g.current === null ? '当前值未知' : `当前 ${r1(g.current)}${unit}`;
      // 达标了就不能再说「还差」。目标卡上写着「✓ 已达成」，摘要里却写着还差 5kg
      // 的话，模型会照着后面这句回答，用户看到的是两个界面各说各的。
      // 锁存的达成优先：达标后回弹也不再算「还差」
      const stateLabel =
        g.status === 'abandoned'
          ? '已放弃'
          : g.achieved
            ? g.status === 'achieved'
              ? '已达成'
              : '已达标（待归档）'
            : '进行中';
      const gap =
        g.achieved || g.status !== 'active' || g.current === null
          ? ''
          : goalAchieved(g.direction, g.target, g.current)
            ? '，已达成'
            : `，还差 ${r1(Math.abs(g.target - g.current))}${unit}`;
      const achievedAt = g.achievedAt ? `，${md(g.achievedAt)} 达标` : '';
      const review = g.review ? `；回顾备注：${oneLine(g.review, 120)}` : '';
      out.push(
        `${g.title}（${stateLabel}，${GOAL_METRIC_LABEL[g.metric]}，${g.direction === 'increase' ? '往上' : '往下'}）：${cur} → ${g.target}${unit}${gap}，开始 ${g.startDate}，截止 ${g.targetDate}${achievedAt}${review}`,
      );
    }
  }

  // —— 说明 ——
  // 这一段是防幻觉的关键：明确告诉模型它没看到什么。少了它，
  // 模型会把「没列出来」当成「没有」，直接回一句「你没有更早的训练记录」
  out.push('## 说明');
  out.push(
    `以上只是概览。为控制长度，训练量只列最近 ${shownWeeks} 周、训练只列最近 ${snap.sessions.length} 次` +
      `（且每个动作只给最重的那一组）、体重只列最近 ${shownLog} 条。`,
  );
  const hiddenSessions = snap.totalSessions - snap.sessions.length;
  if (hiddenSessions > 0) {
    out.push(`更早的还有 ${hiddenSessions} 次训练没有列出。`);
  }
  out.push('需要精确数字或更早的记录时，用工具查库（可以查任意日期、任意动作的逐组明细），不要凭空推测。');
  out.push('用户数据里没有的（睡眠、饮食、伤病、日常活动量），你并不知道，需要时直接问用户。');

  return out.join('\n');
}

/**
 * 把已落库的消息整理成发给模型的历史。
 *
 * 丢掉**内容为空**的消息：那是我们自己造的出错占位，模型不该看到。
 * 被停止但有内容的照常发 —— 用户确实在屏幕上看到了那段文字，
 * 模型不接着它说反而会让下一轮答非所问。
 *
 * 从最新往回取，直到条数或字符数到顶。第一条无论多长都保留，
 * 不然刚发的那句话可能被它自己挤掉。
 */
export function buildTurns(messages: AIMessage[]): ChatTurn[] {
  const usable = messages.filter((m) => m.content.trim() !== '');
  const picked: ChatTurn[] = [];
  let chars = 0;

  for (let i = usable.length - 1; i >= 0; i -= 1) {
    const m = usable[i];
    if (!m) continue;
    if (picked.length >= MAX_HISTORY_TURNS) break;
    if (chars + m.content.length > MAX_HISTORY_CHARS && picked.length > 0) break;
    picked.push({ role: m.role, content: m.content });
    chars += m.content.length;
  }

  return picked.reverse();
}
