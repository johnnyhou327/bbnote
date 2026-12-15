import type {
  AIMemory,
  AIMessage,
  DateStr,
  DerivedAgg,
  GoalMetric,
  GoalStatus,
  Millis,
  MuscleGroup,
  PlanRole,
  PlanStatus,
  Sex,
} from '../db/types';
import {
  AI_MEMORY_CATEGORY_LABEL,
  GOAL_METRIC_LABEL,
  GOAL_METRIC_UNIT,
  MUSCLE_GROUP_LABEL,
  messageImages,
} from '../db/types';
import type { ChatContentPart, ChatTurn } from './llm';

/**
 * 送给模型的「用户数据」—— 一张几百字的状态卡。
 *
 * 它不是一份报告，只是「该去查什么」的索引：今天、最近的身体数字、最近
 * 几周的训练量、最近一次训练、几项主要纪录、进行中的目标。逐组明细、
 * 完整历史、全部纪录都在本机库里，模型需要时用工具现查。
 *
 * 分成「repo 采集、lib 格式化」两半，是为了让这里的每一行输出都能脱离
 * Dexie 单测到字符级 —— 这段文本会被真的发出去，也是用户点「ⓘ」时看到的
 * 东西，两者必须是同一份。
 */

/**
 * 快照各段的条数上限。集中放在这里，好按实际效果调。
 * repo 采集时按它取数，格式化时按它输出。
 *
 * 这些数字刻意压得很小：状态卡不是训练报告，多出来的每一行都是每轮
 * 重复付的 token。练了两年的库也不该让用户每问一句都买一份全文。
 */
export const AI_CONTEXT_LIMITS = {
  /** 状态卡只显示最近 3 周；更早的用 get_training_stats 查 */
  weeks: 3,
  /** 状态卡不展开体重流水；趋势单独算，明细用 get_body_metrics 查 */
  weightLog: 1,
  /** 只展示练得最多的前 3 个动作的纪录 */
  records: 3,
  /** 只展示最近 1 次训练 */
  sessions: 1,
  /** 最近一次训练最多列 3 个动作 */
  exercisesPerSession: 3,
  /** 只列指标名，数值让模型去查 */
  measures: 4,
  /** 「其他指标」往回看的日历天数 */
  measureDays: 90,
  /** 状态卡最多列几份训练计划 */
  plans: 4,
  /** 每份计划最多列几个动作名 */
  planItems: 5,
};

/**
 * 状态卡的硬上限。
 *
 * 不是洁癖：这一段会占掉每次请求的输入 token，而一次对话每轮都要重发。
 * 上限越紧，模型越会去用工具；但也不能小到连「最近练了什么、目标是什么」
 * 都装不下。1400 字大约是原来 4000 字摘要的三分之一。
 */
export const MAX_STATE_CARD_CHARS = 1400;

/**
 * 历史窗口。按条数和字符数双限，谁先到算谁。
 * 只限条数，遇到几条超长的回复照样会撑爆；只限字符数，又会把很多条
 * 短对话挤掉。两个都要有。
 */
export const MAX_HISTORY_TURNS = 20;
export const MAX_HISTORY_CHARS = 8000;

/**
 * 历史里最多重放几张图片。
 *
 * 图片按 token 计费，每轮都把所有历史图片重发一遍，长会话会悄悄把钱包烧穿。
 * 只带最近几张：够模型接上「你刚发的那张图」，更早的图片消息退化成纯文字
 * （当时配的文字还在），原文仍在库里、界面上照常显示。
 */
export const MAX_HISTORY_IMAGES = 3;

/** 一张图在历史预算里折算多少字 —— 让它也占位，否则长会话会把几十条图塞进去 */
export const HISTORY_IMAGE_CHARS = 1200;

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
    /** 分项。label 为空串表示单值指标；状态卡只列指标名，数值由工具查 */
    parts: { label: string; value: number }[];
  }[];
  /**
   * 自动计算的指标（例如「最大握力」= 当日握力的全历史最大值）。
   * 值是现算的，不是某一天的一条记录 —— 工具和界面必须带上来源和算法，
   * 否则会被当成「某天测出来的一个数」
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
  /**
   * 待执行的单次计划和可复用模板（不含已经用过的）。
   * 卡里只放名字和动作名，目标数值用 list_training_plans 查。
   */
  plans: {
    title: string;
    status: PlanStatus;
    role: PlanRole;
    scheduledFor: DateStr | null;
    items: string[];
  }[];
  /** 库里累计完成的训练次数。「更早的还有 N 次未列出」要用 */
  totalSessions: number;
}

/**
 * 长期记忆的注入上限。记忆是每轮都要重发的东西，和状态卡一样要压住；
 * 超出的按「旧的不列」处理，并在块尾说明还有几条，模型知道可以问。
 */
export const MAX_MEMORY_BLOCK_CHARS = 1600;

export function formatMemoryBlock(memories: AIMemory[]): string {
  if (memories.length === 0) return '';
  const header = '## 长期记忆（用户确认过、可以长期沿用）';
  const lines: string[] = [header];
  let chars = header.length;
  let omitted = 0;
  for (const memory of memories) {
    const line = `- [${AI_MEMORY_CATEGORY_LABEL[memory.category]}] ${memory.content}`;
    if (chars + line.length + 1 > MAX_MEMORY_BLOCK_CHARS) {
      omitted += 1;
      continue;
    }
    lines.push(line);
    chars += line.length + 1;
  }
  if (omitted > 0) lines.push(`（还有 ${omitted} 条较早的记忆没有列出）`);
  return lines.join('\n');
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
    '2. 你能调用工具查本机数据库里的真实记录。「用户数据」只是一张很小的状态卡：凡是要精确数字的问题 —— 某一组的具体重量次数、某一天或某段日期的明细、某个动作的完整历史、全部个人纪录 —— 都必须先调工具查，不要拿卡里的概览当答案。卡里列出的「最重一组」只能按原样引用（带上日期），不能当成每一组都这样。',
    '3. 状态卡里「N组（最重一组 X kg×Y）」只说明最重的那一组是 X×Y，**不代表 N 组都是 X×Y**。用户问「做了哪几组」时要逐组列出，用工具查。',
    '4. 引用纪录、容量、体重时带上日期和单位，写清是哪个动作。',
    '5. 用中文回答，简洁口语化，先给结论再给理由。不要用 Markdown 表格（手机上显示不下），列表最多 5 条。',
    '6. 用户要训练计划时，先确认每周能练几天、有没有伤病，再给方案，不要一上来给一份 12 周的完整计划。',
    '7. 你不是医生。涉及疼痛、伤病、用药、极端减重时，先建议就医或咨询专业人士，不给具体医疗方案。',
    '8. 与训练无关的闲聊可以简短回应，然后拉回训练与身体数据。',
    '9. 你也能修改这台设备上的数据（动作库、训练记录、身体数据、身体指标库、自动计算指标、目标、训练计划与模板）。但每一次写都会先在用户面前弹一张确认卡，**用户点了确认之后才会真的写入**。所以调完写工具只能说「我整理好了，等你确认」，绝不能说「已经加好了」「已经记上了」；没调工具就更不能那么说。',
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
    '20. 状态卡不是完整档案：更早的训练、逐组明细、完整体重/围度历史、全部个人纪录、已结束目标的回顾都不在里面。用户问到这些时先调工具，不要因为卡里没写就说「没有记录」；工具能查任意日期。',
    '21. 「长期记忆」是用户确认过、可以长期沿用的偏好和事实（伤病、器械、作息、称呼等）。用它少问重复的问题，但不要拿它当训练数据的来源；和用户当轮说的话冲突时，以当轮为准。用户明确说「记住…」时，用 save_memory 提议写入 —— 会先弹确认卡，用户点了才会存。',
    '22. 「前情提要」是本会话里较早、已经滑出原文窗口的对话摘要。它让你接上之前聊到哪，但不是用户刚说的话；和当轮原文冲突时以原文为准。需要其中提到的精确数据时，仍然先调工具查。',
    '23. 用户可能随消息发来图片（训练截图、体脂秤/皮褶读数、动作姿势照片、课表等）。只描述图里真实看得到的内容，看不清就说看不清，不要脑补；图里的数字可以作为讨论依据，但要写进训练或身体数据仍然得走工具和确认卡。图片是用户发给服务商看的，不要在回答里复述「我收到了图片」这类废话。',
    '24. 历史消息前面可能带【MM-DD】，表示那句话是那天说的；没带日期的是今天。用户隔了几天重新打开会话、或者看到「重新接上这次会话」时，先以今天的状态卡和用户这次说的话为准，历史只当背景 —— 不要默认上次聊的话题、上次的数字今天还成立，也不要在用户问今天安排时接着上次的进度往下说。',
    '25. 「训练计划 / 模板」是用户排好的安排，不是已经发生的训练。问「今天练什么」「我有哪些模板」时先调 list_training_plans；要新建或修改就用 create_training_plan / update_training_plan（确认卡之后才落库）。计划建好**不等于训练已经开始**，必须由用户自己在计划库或首页点「开始」。计划里的目标只是提示，没做到也不会改任何训练记录，不要事后指责用户。',
  ].join('\n');
}

/**
 * 把状态卡作为**一次性首条 user 消息**拼进去，而不是塞进 system：
 * system 在各家协议里的位置和权限规则都不一样（Anthropic 是顶层字段，
 * OpenAI 是 messages[0]），首条 user 消息则两边都吃。这段也不落库、
 * 每轮重新生成 —— 所以模型每一轮看到的都是最新数据。
 */
export function formatSummaryBlock(summary: string | null): string {
  if (summary === null || summary.trim() === '') return '';
  return `## 这次会话的前情提要（较早的原文已经不在窗口里）\n${summary.trim()}`;
}

export function buildFirstUserMessage(
  context: string,
  memories: AIMemory[] = [],
  summary: string | null = null,
  resume: string | null = null,
): string {
  const extras = [
    formatMemoryBlock(memories),
    formatSummaryBlock(summary),
    resume ?? '',
  ].filter((b) => b !== '');
  return `[以下是用户的最新数据概览（状态卡），每次对话都会重新生成；精确数据请用工具查]\n${context}${
    extras.length > 0 ? `\n\n${extras.join('\n\n')}` : ''
  }\n[数据概览结束。下面是正常的对话]`;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 本地日期，`MM-DD`。历史消息靠它标出「这是哪天说的」 */
export function dayLabel(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dayStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * 隔了几天重新打开一个旧会话时，给模型的一段「对时」提示。
 *
 * 状态卡里一直有「今天」，但历史消息只有 role/content、没有时间 ——
 * 模型会把上次聊的内容当成刚发生的，于是用户今天问计划，它还在说上次那组
 * 训练。这里把「上次是几天前」明说出来，再配一条规则让历史只当背景。
 */
export function formatResumeNote(
  messages: AIMessage[],
  nowMs: number = Date.now(),
): string {
  const start = dayStart(nowMs);
  const older = messages.filter((m) => m.createdAt < start);
  const last = older[older.length - 1];
  if (!last) return '';
  const days = Math.max(1, Math.round((start - dayStart(last.createdAt)) / 86_400_000));
  return [
    '## 重新接上这次会话',
    `上次对话发生在 ${dayLabel(last.createdAt)}（${days} 天前），今天是 ${dayLabel(nowMs)}。`,
    '先按今天的状态和用户这次说的话回答；历史只当背景，不要默认上次聊的话题、上次的数字今天还成立。',
  ].join('\n');
}

/** 状态卡的降级视图：超长时按这个顺序往下砍 */
interface StateView {
  weeks: number;
  exercises: number;
  records: number;
  goals: number;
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

/** '2026-09-20' → '09-20'。状态卡里全是同年日期，年份是噪声 */
function md(date: DateStr): string {
  return date.length >= 10 ? date.slice(5) : date;
}

/**
 * 状态卡。长度超出上限时按「最不重要先砍」逐条降级：
 * 最近一次训练的动作数 → 个人纪录 → 进行中的目标 → 周数。
 * 但无论怎么砍，都会明确写出「还有什么要用工具查」。
 */
export function formatAIStateCard(snap: AIContextSnapshot): string {
  const view: StateView = { weeks: 3, exercises: 3, records: 3, goals: 4 };
  let text = renderState(snap, view);

  const steps: { key: keyof StateView; floor: number }[] = [
    { key: 'exercises', floor: 1 },
    { key: 'records', floor: 0 },
    { key: 'goals', floor: 0 },
    { key: 'weeks', floor: 1 },
  ];
  for (const { key, floor } of steps) {
    while (text.length > MAX_STATE_CARD_CHARS && view[key] > floor) {
      view[key] -= 1;
      text = renderState(snap, view);
    }
  }

  // 兜底。照上面的降级顺序正常走不到这里，但上限是硬保证
  if (text.length > MAX_STATE_CARD_CHARS) {
    return `${text.slice(0, MAX_STATE_CARD_CHARS)}\n（内容过长，已截断）`;
  }
  return text;
}

function goalStateLabel(g: AIContextSnapshot['goals'][number]): string {
  if (g.status === 'abandoned') return '已放弃';
  if (g.status === 'achieved') return '已达成';
  return g.achieved ? '已达标（待归档）' : '进行中';
}

function renderState(snap: AIContextSnapshot, view: StateView): string {
  const out: string[] = [];

  // —— 今天 ——
  out.push('## 今天', snap.today);

  // —— 身体 ——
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
  out.push('## 身体', body.join('，'));
  if (snap.weightDelta28Kg !== null && snap.weightPerWeekKg !== null) {
    out.push(
      `近 28 天体重：累计 ${signed(snap.weightDelta28Kg)}kg，平均每周 ${signed(snap.weightPerWeekKg, 2)}kg`,
    );
  } else if (snap.weight) {
    out.push('近 28 天体重：记录不足两周，算不出趋势');
  }

  // —— 训练量 ——
  // 截取末尾几周：snap.weeks 是旧→新，卡里要新→旧。
  const weeks = snap.weeks.slice(-view.weeks).reverse();
  out.push(`## 训练量（最近 ${weeks.length} 周，新→旧）`);
  if (weeks.length === 0) {
    out.push('（还没有训练记录）');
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

  // —— 最近一次训练 ——
  // 全库只留最近 1 次：它回答「最近练了什么」，逐组数字仍然靠工具
  out.push('## 最近一次训练');
  const last = snap.sessions[0];
  if (!last) {
    out.push('（还没有训练记录）');
  } else {
    const name = last.title.trim() === '' ? '训练' : last.title;
    const ex = last.exercises.slice(0, view.exercises);
    const detail =
      ex.length === 0
        ? '没有记录动作'
        : ex
            .map(
              (e) =>
                `${e.name} ${e.setCount} 组（最重一组 ${r1(e.topWeightKg)}kg×${e.topReps}）`,
            )
            .join('，');
    const hidden = last.exercises.length - ex.length;
    out.push(`${md(last.date)} ${name}：${detail}${hidden > 0 ? `，另有 ${hidden} 个动作` : ''}`);
  }

  // —— 个人纪录 ——
  // 只留几个主要动作的「最重一组」：这是概览，不是完整纪录表
  out.push('## 个人纪录');
  if (view.records === 0) {
    out.push('（完整纪录和每个动作的历史用 get_exercise_history 查）');
  } else if (snap.records.length === 0) {
    out.push('（还没有有重量的个人纪录）');
  } else {
    for (const p of snap.records.slice(0, view.records)) {
      const e1rm = p.bestE1RM ? `，估算 1RM ${r1(p.bestE1RM)}kg` : '';
      out.push(
        `${p.exerciseName}：最重 ${r1(p.maxWeightKg)}kg×${p.maxWeightReps}（${md(p.maxWeightDate)}）${e1rm}`,
      );
    }
  }

  // —— 其他指标 ——
  // 只列名字，不列数值：一次化验单四五个数，铺开会把卡撑爆；
  // 模型需要数值时用 get_measurements 查，还能顺带拿到全部分项
  out.push('## 其他指标（近 90 天）');
  if (snap.measures.length === 0) {
    out.push('（还没有记录）');
  } else {
    const labels = snap.measures.slice(0, 4).map((m) => m.label);
    out.push(`${labels.join('、')} —— 清单和数值用 get_measurements 查`);
  }
  if (snap.derivedMetrics.length > 0) {
    const labels = snap.derivedMetrics.slice(0, 4).map((d) => d.label);
    out.push(`自动计算指标：${labels.join('、')} —— 现算值用 get_measurements 查`);
  }

  // —— 目标 ——
  // 只列进行中的（含「已达标待归档」）。已达成/已放弃的只给个数：
  // 它们只用于复盘，摆在卡里会让模型对着收进成就的目标继续催进度
  const live = snap.goals.filter((g) => g.status === 'active');
  const closed = snap.goals.filter((g) => g.status !== 'active');
  out.push('## 目标');
  if (snap.goals.length === 0) {
    out.push('（还没有设定目标）');
  } else if (live.length === 0) {
    out.push(`（没有进行中的目标；已结束 ${closed.length} 个，复盘用 get_goals 查）`);
  } else {
    for (const g of live.slice(0, view.goals)) {
      const unit = GOAL_METRIC_UNIT[g.metric];
      const cur = g.current === null ? '当前值未知' : `当前 ${r1(g.current)}${unit}`;
      // 锁存的达成优先：达标后回弹也不再算「还差」
      const gap =
        g.achieved || g.current === null
          ? ''
          : `，还差 ${r1(Math.abs(g.target - g.current))}${unit}`;
      out.push(
        `${g.title}（${goalStateLabel(g)}，${GOAL_METRIC_LABEL[g.metric]}，${g.direction === 'increase' ? '往上' : '往下'}）：${cur} → ${g.target}${unit}${gap}，截止 ${g.targetDate}`,
      );
    }
    const hidden = live.length - Math.min(live.length, view.goals);
    if (hidden > 0) out.push(`还有 ${hidden} 个进行中的目标（用 get_goals 查）`);
  }

  // —— 训练计划 ——
  // 只列待执行和模板，已经用过的计划只属于那次训练的历史。
  // 目标数值不铺开：一份计划七八个动作，全写出来就没有状态卡了
  out.push('## 训练计划');
  if (snap.plans.length === 0) {
    out.push('（还没有待执行的计划或模板）');
  } else {
    for (const p of snap.plans) {
      const kind = p.status === 'template' ? '模板' : '待执行';
      const role = p.role === 'warmup' ? '热身' : '正式';
      const when = p.scheduledFor ? ` ${md(p.scheduledFor)}` : '';
      const names = p.items.slice(0, AI_CONTEXT_LIMITS.planItems);
      const more = p.items.length > names.length ? ` 等 ${p.items.length} 个动作` : '';
      out.push(
        `${kind}「${p.title}」（${role}${when}）：${names.join('、')}${more}`,
      );
    }
    out.push('每个动作的目标组数/次数/重量用 list_training_plans 查。');
  }

  // —— 说明 ——
  // 这一段是防幻觉的关键：明确告诉模型它没看到什么。少了它，
  // 模型会把「没列出来」当成「没有」，直接回一句「你没有更早的训练记录」
  out.push('## 说明');
  out.push(
    '这是概览，不是完整档案：只列了最近几周的周训练量、最近一次训练、几个主要动作的纪录和进行中的目标。',
  );
  const hiddenSessions = snap.totalSessions - snap.sessions.length;
  out.push(
    hiddenSessions > 0
      ? `更早的 ${hiddenSessions} 次训练、逐组明细、完整体重/围度历史、全部个人纪录和已结束目标的回顾，都要用工具查（任意日期都能查）。`
      : '逐组明细、完整体重/围度历史、全部个人纪录和已结束目标的回顾，都要用工具查（任意日期都能查）。',
  );
  out.push(`累计完成 ${snap.totalSessions} 次训练。`);
  out.push('用户没给过的（睡眠、饮食、伤病、日常活动量）不要猜，直接问。');

  return out.join('\n');
}

/**
 * 把已落库的消息整理成发给模型的历史。
 *
 * 丢掉**内容为空且没有图片**的消息：那是我们自己造的出错占位，模型不该看到。
 * 图片-only 的消息内容为空，但它是用户真实发过的一张图，不能丢。
 * 被停止但有内容的照常发 —— 用户确实在屏幕上看到了那段文字，
 * 模型不接着它说反而会让下一轮答非所问。
 *
 * 从最新往回取，直到条数或字符数到顶。第一条无论多长都保留，
 * 不然刚发的那句话可能被它自己挤掉。图片只重放最近 `MAX_HISTORY_IMAGES`
 * 张，更早的退化成纯文字。
 */
export function buildTurns(messages: AIMessage[], nowMs: number = Date.now()): ChatTurn[] {
  const usable = messages.filter(
    (m) => m.content.trim() !== '' || messageImages(m).length > 0,
  );
  const picked: ChatTurn[] = [];
  let chars = 0;
  let images = 0;
  const today = dayLabel(nowMs);
  /** 最近一条已收进历史的日期。跨天时给更早那条打上日期标记 */
  let newerDay: string | null = null;

  for (let i = usable.length - 1; i >= 0; i -= 1) {
    const m = usable[i];
    if (!m) continue;
    if (picked.length >= MAX_HISTORY_TURNS) break;

    // 这条消息还能带上几张图：全局只重放最近 MAX_HISTORY_IMAGES 张
    const slots = Math.max(0, MAX_HISTORY_IMAGES - images);
    const usedImages = messageImages(m).slice(0, slots);
    // 预算用超了：图片不再带，纯文字的更早消息也不再进来
    const weight = m.content.length + usedImages.length * HISTORY_IMAGE_CHARS;
    if (chars + weight > MAX_HISTORY_CHARS && picked.length > 0) break;
    // 一条既没文字、图片又被预算挤掉的消息不携带任何信息
    if (m.content.trim() === '' && usedImages.length === 0) continue;

    const day = dayLabel(m.createdAt);
    // 今天的话不用标；更早的日期在跨天处标一次，让模型知道那段不是刚说的。
    // 最新一条如果本来就是前几天（例如第二天点重试），也要标出来
    const mark =
      (newerDay === null ? day !== today : day !== newerDay) ? `【${day}】` : '';
    const text = mark === '' ? m.content : m.content === '' ? mark : `${mark} ${m.content}`;

    // 思考模式模型：助手历史要带上当时存下的 reasoning_content，
    // 带 tools 的请求才不会被服务端以「必须传回 reasoning_content」拒绝
    const reasoning =
      m.role === 'assistant' && m.reasoningContent
        ? { reasoningContent: m.reasoningContent }
        : {};
    if (usedImages.length > 0) {
      images += usedImages.length;
      const parts: ChatContentPart[] = [];
      if (text !== '') parts.push({ type: 'text', text });
      for (const img of usedImages) parts.push({ type: 'image', dataUrl: img.dataUrl });
      picked.push({ role: m.role, content: parts, ...reasoning });
    } else {
      picked.push({ role: m.role, content: text, ...reasoning });
    }
    newerDay = day;
    chars += weight;
  }

  return picked.reverse();
}
