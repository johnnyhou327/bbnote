/**
 * bbnote 数据模型
 *
 * 三条贯穿所有实体的约定，是为「未来多端共用」留的口子，不是洁癖：
 *  1. 主键一律 UUID 字符串 —— 自增整数在多设备合并时必然冲突
 *  2. 每张表都有 createdAt / updatedAt —— 未来同步靠它做冲突裁决
 *  3. 删除一律软删除（deletedAt）—— 否则「删除」这个动作无法传播到其他设备
 */

export type ID = string;
export type Millis = number;
/** 'YYYY-MM-DD'，本地日期。刻意不用 Date/时间戳：体重是「哪一天」的属性，不是「哪一刻」 */
export type DateStr = string;

export type MuscleGroup =
  | 'chest'
  | 'back'
  | 'shoulders'
  | 'legs'
  | 'glutes'
  | 'arms'
  | 'core'
  | 'cardio'
  | 'other';

export type Equipment =
  | 'barbell'
  | 'dumbbell'
  | 'machine'
  | 'cable'
  | 'bodyweight'
  | 'other';

/**
 * 记录方式，决定记录界面的表单长什么样。
 * weight_reps 深蹲/卧推 | reps_only 引体/俯卧撑 | weight_time 负重平板 | time 平板支撑
 */
export type MetricType = 'weight_reps' | 'reps_only' | 'weight_time' | 'time';

export type SessionStatus = 'in_progress' | 'completed' | 'discarded';

export type GoalMetric =
  | 'weight'
  | 'body_fat'
  | 'exercise_1rm'
  | 'exercise_max_weight'
  | 'weekly_volume';

export type GoalStatus = 'active' | 'achieved' | 'abandoned';

/** 所有实体的公共字段 */
export interface BaseEntity {
  id: ID;
  createdAt: Millis;
  updatedAt: Millis;
  deletedAt?: Millis | null;
}

/** 动作库定义。用户可自定义、可归档 */
export interface Exercise extends BaseEntity {
  name: string;
  nameEn?: string;
  muscleGroup: MuscleGroup;
  secondaryMuscles?: MuscleGroup[];
  equipment: Equipment;
  metricType: MetricType;
  /** 归档而非删除：历史训练记录仍然引用它，删掉会让旧记录变成孤儿 */
  isArchived: boolean;
  /** 是否内置种子动作。种子动作允许改名和归档，但不允许删除 */
  isSeed?: boolean;
  notes?: string;
}

/** 一次训练 */
export interface WorkoutSession extends BaseEntity {
  startedAt: Millis;
  endedAt?: Millis | null;
  status: SessionStatus;
  title?: string;
  notes?: string;
  /** 当天体重快照，用于自重动作的容量估算 */
  bodyweightKg?: number | null;
  /** 从哪份计划开始的。计划之后被改/删都不影响这次训练的目标快照 */
  planId?: ID | null;
}

/** 一次训练里的某个动作（与动作库是多对一） */
export interface WorkoutExercise extends BaseEntity {
  sessionId: ID;
  exerciseId: ID;
  order: number;
  notes?: string;
  /**
   * 动作名快照。动作库里改了名或归档后，历史训练记录仍应显示当时的名字 ——
   * 否则回看三个月前的训练会看到一堆陌生的新名字。
   */
  exerciseNameSnapshot: string;
  /**
   * 计划目标快照。从计划开始训练时一次性抄下来，**之后改计划不会回头改它** ——
   * 历史回看必须看到当时的计划，而不是被后来编辑过的版本。
   * 三个都为空 = 这个动作没有目标（只从模板加载了动作）。
   */
  targetSets?: number | null;
  targetReps?: number | null;
  targetWeightKg?: number | null;
  targetRir?: number | null;
  /** 计划里为这个动作写的备注（动作级质量要求，例如「底部停顿 3 秒」） */
  planNote?: string;
  /**
   * 开始训练那一刻的**逐组目标快照**。有它时界面按行展示、
   * 按行对照实际；旧的单值 target* 仍保留，供不认逐组的旧逻辑（AI 读工具、
   * 老备份）使用。没有它 = 1.17.0 之前开始的训练，界面会用 target* 合成行。
   */
  targetPlan?: PlanSetTarget[] | null;
  /**
   * 这个动作是不是从计划里带进来的。只用于历史里的「计划内 / 计划外」标签：
   * 计划里的条目可能没有目标（只加载动作），光看 target* 判断不出来。
   * 1.18 之前的老数据没有这个字段，读取时按 targetPlan / planRow 回退。
   */
  fromPlan?: boolean;
}

/**
 * 一组的目标。
 *
 * - 空对象 `{}` = 只要求完成这一组，不检查数值（用来表达「3 组、不限次数」）
 * - 有的字段才会比较：没写次数就不管次数，没写重量就不管重量
 */
export interface PlanSetTarget {
  reps?: number | null;
  weightKg?: number | null;
  durationSec?: number | null;
  rir?: number | null;
  /** 这一组的质量要求，例如「底部停顿 3 秒」 */
  note?: string;
}

/**
 * 计划里的一个动作条目。它存在于计划上，开始训练时才快照到
 * `WorkoutExercise.target*` / `targetPlan`。
 */
export interface PlanItem {
  exerciseId: ID;
  /** 计划创建时的动作名快照 —— 动作改名/归档后计划里仍显示得出来 */
  exerciseName: string;
  /**
   * 逐组目标。有它时 `targetSets` 等标量由它派生（见 repo 的 normalizePlanItem），
   * 但旧字段仍然写，兼容不认 targets 的读法。
   */
  targets?: PlanSetTarget[];
  /** 旧版单值目标。没有 targets 时是唯一来源；有 targets 时是派生摘要 */
  targetSets?: number | null;
  targetReps?: number | null;
  targetWeightKg?: number | null;
  targetRir?: number | null;
  /** 动作级质量要求 / 备注 */
  note?: string;
}

/** 热身包还是正式训练。只影响展示分组，不参与达标计算 */
export type PlanRole = 'warmup' | 'session';

/**
 * 计划的生命周期：
 * - `template` —— 可复用模板，没有日期，可在准备页反复加载
 * - `planned`  —— 某一次的训练计划，开始训练后变 done
 * - `done`     —— 已经用来开始过一次训练；动作和目标已快照进那次训练
 */
export type PlanStatus = 'template' | 'planned' | 'done';

/** 计划是谁写的。AI 写的会在界面上标出来，用户知道该不该逐条核对 */
export type PlanSource = 'manual' | 'ai';

/**
 * 训练计划。**模板和当次计划是同一个实体**，只是 status 不同 ——
 * 同一套编辑器、同一套 AI 工具、同一份备份，不必维护两个几乎一样的结构。
 */
export interface WorkoutPlan extends BaseEntity {
  title: string;
  role: PlanRole;
  status: PlanStatus;
  /** `planned` 的日期；模板和已用的计划为 null */
  scheduledFor?: DateStr | null;
  /** 动作清单，顺序就是训练顺序 */
  items: PlanItem[];
  notes?: string;
  source: PlanSource;
  /** 开始训练后记下是哪一次，便于回看「这个计划实际练成什么样」 */
  usedSessionId?: ID | null;
}

/** 单组记录 —— 整个应用最核心的一张表 */
export interface SetEntry extends BaseEntity {
  workoutExerciseId: ID;
  /** 冗余字段：按次取全部组只走一个索引，不必先查 workoutExercises */
  sessionId: ID;
  /** 冗余字段：算容量、算 PR 只走一个索引 */
  exerciseId: ID;
  /** 该动作内的第几组，1 起 */
  setIndex: number;
  /** 自重动作为 0 */
  weightKg: number;
  reps: number;
  /** metricType 为 time / weight_time 时使用 */
  durationSec?: number | null;
  /** 剩余次数 Reps In Reserve，0 表示力竭 */
  rir?: number | null;
  restSec?: number | null;
  /** 热身组不计入容量统计，也不参与 PR 判定 */
  isWarmup: boolean;
  isFailure?: boolean;
  /**
   * 对应计划里的第几行（0 起）。
   *
   * 三态是有意的：数字 = 计划行；`null` = 明确知道它是计划外（新写入的组都会写
   * `null`）；`undefined` = 1.17.0 之前的老数据，既不知道也不属于任何行，
   * 对照旧计划时按非热身组的先后顺序逐位匹配。
   */
  planRow?: number | null;
  /** 用户判断这一组有没有达到质量要求。null/undefined = 没记录 */
  qualityMet?: boolean | null;
  /** 本组自己的备注，例如「停顿约 2 秒」 */
  note?: string;
  completedAt: Millis;
}

/** 身体数据。date 上有唯一索引，一天只允许一条 */
export interface BodyMetric extends BaseEntity {
  date: DateStr;
  weightKg?: number | null;
  bodyFatPct?: number | null;
  heightCm?: number | null;
  note?: string;
  // BMI 不入库：由 weightKg / (heightCm/100)^2 实时派生，存了就要担心两处不一致
}

/**
 * 身体指标的分类，只影响指标库里的分组和文案（对齐动作库按肌群分组）
 */
export type MeasureCategory = 'training' | 'cardio' | 'girth' | 'blood' | 'other';

/**
 * 生理性别。和生日一起存在「设置 › 个人」里。
 *
 * 皮褶体脂的三处法男女**不是同一套部位、也不是同一组常数**
 * （见 src/lib/bodyFat.ts），所以这个字段不是装饰。
 */
export type Sex = 'male' | 'female';

/**
 * 指标的一项子值。
 *
 * key 创建之后不可变 —— 已记录的数值是按 key 存的，改了 key 那些值就成了孤儿。
 * 名字（label）随时能改，key 不能。
 */
export interface MeasureComponent {
  key: string;
  label: string;
}

/**
 * 身体指标的定义（内置的最大握力是一种，用户自建的血压也是同一种）。
 *
 * 注意和上面的 MetricType 区分：那是「一组训练怎么记录」（重量×次数 / 仅次数），
 * 说的是动作；这里说的是「身体上量出来的一项数值」。两个名字很像，别串了。
 *
 * 分项用来装「一次测量必然同时产出」的数值：血压的收缩压/舒张压、握力的左右手、
 * 一份化验单上的血脂四项。互相独立的数值（腰围和胸围）各自做成独立指标 ——
 * 否则用户只想记腰围，却被迫连胸围一起加进每日记录。
 *
 * 单值指标的 components 恰好一项、key 为 'value'、label 为空串，
 * 这样所有读写路径统一按 key 取值，代码里不必到处判断「有没有分项」。
 */
export interface MeasureType extends BaseEntity {
  label: string;
  /** 无量纲时为空串 */
  unit: string;
  components: MeasureComponent[];
  /** 显示与输入的小数位，0–2 */
  decimals: number;
  category: MeasureCategory;
  /** 是否已加入每日记录。库里的指标不一定都要天天记 */
  isTracked: boolean;
  isArchived: boolean;
  /** 内置指标：可改名、可归档，但不允许删除 */
  isSeed?: boolean;
  sortOrder: number;
  /**
   * 自动计算指标的定义。有这个字段的指标**数值不可手输**，
   * 每次打开都按源指标的历史现算（和 BMI、皮褶体脂同一个口径：派生的量不落库）。
   * 没有这个字段（或为 null）= 普通指标。
   */
  derived?: DerivedMeasure | null;
}

/**
 * 自动计算的算法。v1 **只支持这几种固定聚合**，刻意不做任意公式：
 * 表达式语言要配一个沙箱、一个解析器和一份错误提示，代价远大于收益，
 * 而「从历史里取最大值」这类需求用这五个动词就够覆盖。
 */
export type DerivedAgg = 'max' | 'min' | 'latest' | 'mean' | 'sum';

/**
 * 自动计算指标的定义。
 *
 * 源用 id + 分项 key 引用，**不用名字** —— 用户随时会把「最大握力」改名成
 * 「当日握力」，按名字引用的话改名那一刻所有计算就悄悄断了。
 * key 是位置式/语义式且不可改的，改名不影响。
 *
 * 值永远是算出来的，不存副本：改一条历史记录，最大握力立刻跟着变，
 * 不会出现「两个地方各说各的」。
 */
export interface DerivedMeasure {
  /** 数据来源指标。必须存在、未归档、且本身不是自动计算的（v1 不支持嵌套） */
  sourceTypeId: ID;
  agg: DerivedAgg;
  /**
   * 派生指标第 i 个分项 ← 源指标的哪个分项 key。
   * 长度与派生指标 components 一致（单分项时是 ['value'] 之类的一对一）。
   */
  componentKeys: string[];
}

/**
 * 某天某项指标的值。唯一索引 [typeId+date] 强制「一项指标一天只有一条」，
 * 与 BodyMetric 的「一天一条」是同一条规矩。
 */
export interface Measure extends BaseEntity {
  date: DateStr;
  typeId: ID;
  /** 只存填过的分项。缺项 = 那天没测这一项，与 BodyMetric 里 null 同义 */
  values: Record<string, number>;
}

export interface Goal extends BaseEntity {
  title: string;
  metric: GoalMetric;
  /** metric 与动作相关时必填 */
  exerciseId?: ID | null;
  startValue: number;
  targetValue: number;
  startDate: DateStr;
  targetDate: DateStr;
  /** 只影响文案和配色，不参与计算 */
  direction: 'increase' | 'decrease';
  status: GoalStatus;
  /**
   * 第一次达标的那天。**一旦写入就不再清空**。
   *
   * 这是「锁存」的关键：体重目标写成「降到 78kg」，某天称出 78.0 达标，
   * 第二天称出 78.4 —— 目标仍然是已达成。按当前值现算的话它会自己跳回
   * 进行中，用户会觉得 App 把已经做到的事又收回去了。
   */
  achievedAt?: DateStr | null;
  /** 第一次达标时的读数。回顾页写「达标于 78.0kg」，不受之后反弹影响 */
  achievedValue?: number | null;
  /** 离开进行中的那天（收进成就或放弃）。回顾页算「用了多少天」用它 */
  closedAt?: Millis | null;
  /**
   * 到期未达标时用户选了「先放着」，在这个日期之前不再追问。
   *
   * 不落库的话，卡片每次渲染都会重新弹出「延期 / 结束 / 先放着」，
   * 那等于替他选了「每次打开都问一遍」
   */
  expirySnoozedUntil?: DateStr | null;
  /** 回顾备注的最新一版 */
  review?: string | null;
  /**
   * 备注的每一次提交，按时间从旧到新。只增不改 —— 用户明确要求能查到
   * 「谁在什么时候把这段改成了什么」，覆盖式保存会把这条线索抹掉
   */
  reviewHistory?: GoalReviewEntry[];
}

export interface GoalReviewEntry {
  at: Millis;
  text: string;
  /** 没写就是用户自己改的。AI 改的标出来，回顾时能分清哪句是谁写的 */
  source?: 'user' | 'ai';
}

/**
 * 大模型接口协议。只有这两种 —— 其余厂商几乎都提供 OpenAI 兼容端点，
 * 用 openai 这一支加上改地址就能接上。
 */
export type LLMProtocol = 'openai' | 'anthropic';

/**
 * 一份大模型服务的配置。用户可以存多份（DeepSeek 一份、本机 Ollama 一份），
 * 启用其中一份，聊天时用启用中的那份。
 *
 * 这张表**不进备份文件**。理由见 repo.ts 里 exportBackup 的注释：
 * 备份是一个会被分享出去的 JSON，而 API Key 一旦进去就跟着到处跑。
 */
export interface AIProvider extends BaseEntity {
  label: string;
  protocol: LLMProtocol;
  /** 规范化后的地址，见 llm.ts 的 normalizeBaseUrl */
  baseUrl: string;
  apiKey: string;
  model: string;
  /**
   * 回复长度上限。Anthropic 必填（不给直接 400）；
   * OpenAI 兼容协议留空表示干脆不发这个字段，省掉「推理模型只认
   * max_completion_tokens」那一类兼容性问题。
   */
  maxTokens: number;
  isActive: boolean;
  /**
   * 这份配置用的模型能不能看图。**默认 false**：给纯文本模型发图片块
   * 多数服务商直接 400，而且报错看不出原因。用户在配置里勾了才显示
   * 聊天页的图片按钮。
   */
  supportsVision?: boolean;
}

/** 一个会话。消息另存，靠 threadId 关联 */
export interface AIThread extends BaseEntity {
  title: string;
  /** 用的是哪份配置。配置被删后这里会悬空，历史记录照常可读 */
  providerId: ID;
  /** 以下三个是列表页的冗余字段：免得为了画一列标题把全部消息读一遍 */
  lastMessageAt: Millis;
  lastMessagePreview: string;
  messageCount: number;
  /**
   * 早于原文窗口的那部分对话的摘要。长会话里旧消息会被历史窗口挤掉，
   * 没有它模型就「忘了」前面聊过什么；有它就把旧的那段压成几句带上。
   * 只存摘要，不存原文 —— 原文一直在 aiMessages 里。
   */
  summary?: string | null;
  /** 摘要覆盖到哪条消息（含该 seq）。之后的消息仍然按原文发送 */
  summaryUpToSeq?: number | null;
}

export type AIMessageRole = 'user' | 'assistant';

/** ok 正常答完 ｜ stopped 用户点了停止 ｜ error 出错或超时 */
export type AIMessageFinish = 'ok' | 'stopped' | 'error';

/**
 * 一次工具调用的**界面元数据**。只用来回看/展示「这条回答查了什么」，
 * 那个工具的原始返回**不落库** —— 只读工具很便宜，下一轮要数据就重查，
 * 把几千字的 JSON 存进库里只会让备份变大、让历史消息变得不可读。
 *
 * 字段是**预览**不是全文：预览长度在 `appendAIMessage` 里封顶，
 * 免得话多的循环把 aiMessages 撑肿。
 */
export interface AIToolCallRecord {
  name: string;
  /** 给界面看的一行中文，如「训练 10-13」 */
  label: string;
  /** 参数的单行摘要，如 `{"from":"2026-10-13","to":"2026-10-13"}` */
  argsPreview: string;
  /**
   * `denied` = 写工具的确认卡上被用户点了取消。它**不是失败**：
   * 一次都没执行过，库里没有任何变化。回看历史时这一行要用淡色而不是红色。
   */
  status: 'ok' | 'error' | 'denied';
  /** 结果开头的单行摘要，失败时是错误原因 */
  resultPreview?: string;
  /** 成功建/改训练计划后记下的计划 id，界面可以直接跳过去看 */
  planId?: ID;
  /**
   * 被用户拒绝的写提议快照。`denied` 的那一行光写「已取消」看不出
   * 用户到底拒绝了什么 —— 事后能点开看当时准备写的内容。
   */
  proposal?: AIWriteProposal;
}

/** 一条确认卡的内容快照。字段与 `aiTools.ts` 的 WriteIntent 对应，但独立定义，
 * 避免 db/types 反向依赖工具层 */
export interface AIWriteProposal {
  /** 卡的标题，如「新建训练计划」 */
  title: string;
  /** 一行说明，如「新建计划「腿日 A」（5 个动作）」 */
  label: string;
  rows: { label: string; value: string; from?: string }[];
  /** 卡上的补充说明（例如被忽略的字段） */
  note?: string;
}

/**
 * 用户发的一张图片。
 *
 * 存的是**压缩过**的 data URL（见 `lib/imageInput.ts`，最长边约 1024px、
 * JPEG 0.82），不是原图：原图几 MB，进库之后每次读历史、每次备份都要
 * 带着它走一遍。data URL 自带 `data:image/jpeg;base64,` 前缀，回放成请求
 * 时要的是前缀后面的东西。
 */
export interface AIMessageImage {
  /** `data:image/jpeg;base64,…` */
  dataUrl: string;
  /** 压缩后的像素尺寸，界面上按比例显示、避免加载时跳一下 */
  width?: number;
  height?: number;
}

export interface AIMessage extends BaseEntity {
  threadId: ID;
  role: AIMessageRole;
  content: string;
  /**
   * 用户这条消息附带的图片（每条消息最多 `MAX_MESSAGE_IMAGES` 张）。
   * **只有用户消息会有**；它是消息的一部分，会随历史一起重放给模型
   * （只重放最近几张，见 `aiContext.MAX_HISTORY_IMAGES`），也会跟着备份走。
   *
   * 图片-only 的消息 content 可以是空串 —— `buildTurns` 不能因为文本为空
   * 就把整条消息丢掉。
   */
  images?: AIMessageImage[];
  /**
   * 会话内序号，0 起。
   *
   * **刻意不用 createdAt 排序**：用户消息和它的回复可能落在同一毫秒里
   * （本地写完用户消息就发请求，模型答得快时确实会撞），靠时间戳排顺序
   * 会随机翻转。序号是唯一稳定的依据。
   */
  seq: number;
  finish: AIMessageFinish;
  /** finish 为 error 时给用户看的原因 */
  errorText?: string;
  /** 答这条用的模型名快照，回看时知道是谁答的 */
  model?: string;
  /**
   * 答这条时的思考过程（DeepSeek 等思考模式模型返回的 reasoning_content）。
   * 和 toolCalls 不同，它**会**随历史重放给模型：带 tools 的请求里思考模式
   * 要求原样传回历史 reasoning_content，否则 400。旧消息没有这个字段。
   */
  reasoningContent?: string;
  /**
   * 答这条时查了哪些数据。**纯界面元数据**。
   *
   * 它**永远不参与拼请求**：`buildTurns` 只读 role/content，所以带工具调用的
   * wire 形态在结构上就漏不进历史（漏进去会 400 —— OpenAI 兼容要求每个
   * `tool_calls` 后面跟着配对的 `role:'tool'`，Anthropic 要求配对的
   * `tool_result`，而历史里没有这些配对）。加字段而不是新建表，是为了不动
   * `SCHEMA_VERSION`、不碰 `BackupFile` 那几处协同点，而且它自动跟着备份往返。
   */
  toolCalls?: AIToolCallRecord[];
}

/**
 * 取一条消息带的图。1.13.0 落库的是单数字段 `image`，1.14.0 起是 `images`；
 * 读的时候两种都认，写的时候只写 `images`。老消息不能因为改了个字段名就
 * 在历史里消失 —— 用户看到的是「我发的图不见了」。
 */
export function messageImages(m: AIMessage): AIMessageImage[] {
  if (m.images !== undefined && m.images.length > 0) return m.images;
  const legacy = (m as AIMessage & { image?: AIMessageImage }).image;
  return legacy !== undefined ? [legacy] : [];
}

/** 长期记忆的分类。只影响展示和排序，不参与匹配 */
export type AIMemoryCategory = 'profile' | 'preference' | 'training' | 'health' | 'other';

export const AI_MEMORY_CATEGORIES = [
  'profile',
  'preference',
  'training',
  'health',
  'other',
] as const;

/**
 * 一条消息最多带几张图。4 张够发一组训练截图或视频的关键帧，
 * 再多 token 成本就控制不住了（历史里还会重放）。
 */
export const MAX_MESSAGE_IMAGES = 4;

/** 一条记忆的字符上限。一句话能说清的事，不该写成一篇文章 */
export const MAX_MEMORY_CHARS = 120;

export const AI_MEMORY_CATEGORY_LABEL: Record<AIMemoryCategory, string> = {
  profile: '关于我',
  preference: '偏好',
  training: '训练',
  health: '身体',
  other: '其他',
};

/**
 * 一条长期记忆：用户**确认过**的、值得每次对话都带上的一句话事实。
 *
 * 它不存工具结果、不存训练数字 —— 那些数据每轮从状态卡和工具里取，永远最新。
 * 这里只存「模型猜不到、必须问一次就记住」的东西：伤病史、器械条件、作息、
 * 称呼、明确说过的偏好。写入前一定经过确认卡或记忆页，模型不能自己塞进来。
 */
export interface AIMemory extends BaseEntity {
  content: string;
  category: AIMemoryCategory;
  /** 从哪次对话里提炼出来的。手动添加、或来源会话已删时为 null */
  sourceThreadId: ID | null;
}

/** 全局设置，单例 */
export interface AppSettings {
  id: 'singleton';
  heightCm?: number | null;
  unit: 'kg' | 'lb';
  defaultRestSec: number;
  /** 上次导出备份的时间，超过 7 天首页提醒 */
  lastBackupAt?: Millis | null;
  /**
   * 第一次发送消息前的知情同意时间。这个 app 原本是纯本地的，
   * 往外发数据必须是用户明确点过头的 —— 为空时不允许发出任何请求。
   */
  aiConsentedAt?: Millis | null;
  /**
   * 「进步」页跟踪哪些动作的纪录，顺序就是卡片顺序。
   *
   * 两个状态必须分开，不能合并：
   * - `undefined` —— 用户从没设过，回落到默认的三大项
   * - `[]`       —— 用户明确清空了，**不回落**
   * 合并的话用户永远删不掉「杠铃深蹲」，删完下次打开它又回来了。
   *
   * 放在 AppSettings 而不是新建一张表，是因为它**不进备份**（和 API Key、
   * 身高同一个先例）：不动 db.ts / SCHEMA_VERSION / BackupFile，也就不碰
   * smoke.ts 里那些按行号写死的断言。代价是换设备后回到默认三项。
   */
  trackedExerciseIds?: ID[];
  /** 生日。年龄永远由它现算（见 lib/date.ts 的 ageOn），不落库 */
  birthday?: DateStr | null;
  sex?: Sex | null;
  /**
   * 头像，一张缩到 256px 的 JPEG data URL（约 20–40KB）。
   * 和设置里其他字段一样不进备份 —— 换设备后重选一张即可。
   */
  avatarDataUrl?: string | null;
  /**
   * 皮褶体脂认哪个指标。三态，理由同 trackedExerciseIds：
   * - `undefined` —— 自动识别（按分项名找胸/腹/腿）
   * - `null`      —— 用户明确关掉了，不再自动认
   * - `ID`        —— 用户指定了某个指标
   */
  caliperTypeId?: ID | null;
  /**
   * 用户忽略过（或在候选确认时没勾选）的记忆内容。以后自动提炼不再把
   * 这些内容当新候选反复提醒。和设置里其他字段一样只存在本机、不进备份；
   * 大小写/空白不同视为同一条，最多保留最近 120 条。
   */
  ignoredMemoryContents?: string[];
  createdAt: Millis;
  updatedAt: Millis;
}

/** 键值表，存 schemaVersion 之类的元信息 */
export interface MetaKV {
  key: string;
  value: unknown;
}

/** 导出/导入的备份格式。同时也是未来接同步时的传输格式 */
export interface BackupFile {
  format: 'bbnote-backup';
  schemaVersion: number;
  exportedAt: Millis;
  appVersion: string;
  data: {
    exercises: Exercise[];
    sessions: WorkoutSession[];
    workoutExercises: WorkoutExercise[];
    sets: SetEntry[];
    bodyMetrics: BodyMetric[];
    goals: Goal[];
    // v2 新增。v1 的备份里没有这两项，导入时按空数组处理
    measureTypes: MeasureType[];
    measures: Measure[];
    // v3 新增的对话记录（v1/v2 备份里没有，导入按空数组处理）。
    // 注意这里**没有 aiProviders** —— 模型配置不进备份，API Key 不该跟着备份文件走。
    // 那个类型定义在文件上方，跟这里缺席是同一件事的两面。
    aiThreads: AIThread[];
    aiMessages: AIMessage[];
    // v4 新增。v1~v3 的备份里没有，导入时按空数组处理
    aiMemories: AIMemory[];
    // v5 新增。v1~v4 的备份里没有，导入时按空数组处理
    workoutPlans: WorkoutPlan[];
  };
}

/** v5：训练计划与可复用模板 */
export const SCHEMA_VERSION = 5;

/**
 * 肌群的**规范顺序**：胸 背 肩 腿 臀 手臂 核心 有氧 其他。
 *
 * 单独的数组，而不是靠 MUSCLE_GROUP_LABEL 的对象键顺序。对象键顺序是
 * 「碰巧」的 —— 有人为了排版去重排那张标签表，所有按肌群排列的列表
 * （动作库分组、统计表格、人体图色阶）会跟着静默换序，没有编译错误，
 * 也没有测试会响。顺序是产品决策，就该写成一个显式的数组。
 */
export const MUSCLE_GROUPS: MuscleGroup[] = [
  'chest',
  'back',
  'shoulders',
  'legs',
  'glutes',
  'arms',
  'core',
  'cardio',
  'other',
];

/** 肌群的中文名 */
export const MUSCLE_GROUP_LABEL: Record<MuscleGroup, string> = {
  chest: '胸',
  back: '背',
  shoulders: '肩',
  legs: '腿',
  glutes: '臀',
  arms: '手臂',
  core: '核心',
  cardio: '有氧',
  other: '其他',
};

export const EQUIPMENT_LABEL: Record<Equipment, string> = {
  barbell: '杠铃',
  dumbbell: '哑铃',
  machine: '固定器械',
  cable: '绳索',
  bodyweight: '自重',
  other: '其他',
};

/** 器材的全部取值。理由同 MUSCLE_GROUPS：取值该是显式的，不靠对象键 */
export const EQUIPMENTS: Equipment[] = [
  'barbell',
  'dumbbell',
  'machine',
  'cable',
  'bodyweight',
  'other',
];

export const METRIC_TYPE_LABEL: Record<MetricType, string> = {
  weight_reps: '重量 × 次数',
  reps_only: '仅次数',
  weight_time: '负重 × 时间',
  time: '仅时间',
};

/** 记录方式的全部取值。理由同 MUSCLE_GROUPS */
export const METRIC_TYPES: MetricType[] = ['weight_reps', 'reps_only', 'weight_time', 'time'];

export const MEASURE_CATEGORY_LABEL: Record<MeasureCategory, string> = {
  training: '训练相关',
  cardio: '心肺',
  girth: '围度',
  blood: '血液代谢',
  other: '其他',
};

/** 指标分类的全部取值。理由同 MUSCLE_GROUPS —— AI 工具的 enum 也从这里取 */
export const MEASURE_CATEGORIES: MeasureCategory[] = ['training', 'cardio', 'girth', 'blood', 'other'];

export const DERIVED_AGG_LABEL: Record<DerivedAgg, string> = {
  max: '全历史最大值',
  min: '全历史最小值',
  latest: '最新一次的值',
  mean: '全历史平均值',
  sum: '全历史累计',
};

/** 自动计算的算法全集。AI 工具的 enum 从这取，别再写第二份 */
export const DERIVED_AGGS: DerivedAgg[] = ['max', 'min', 'latest', 'mean', 'sum'];

export const GOAL_METRIC_LABEL: Record<GoalMetric, string> = {
  weight: '体重',
  body_fat: '体脂率',
  exercise_1rm: '动作估算 1RM',
  exercise_max_weight: '动作最大重量',
  weekly_volume: '周训练容量',
};

export const GOAL_METRIC_UNIT: Record<GoalMetric, string> = {
  weight: 'kg',
  body_fat: '%',
  exercise_1rm: 'kg',
  exercise_max_weight: 'kg',
  weekly_volume: 'kg',
};

/** 目标的全部指标。理由同 MUSCLE_GROUPS */
export const GOAL_METRICS: GoalMetric[] = [
  'weight',
  'body_fat',
  'exercise_1rm',
  'exercise_max_weight',
  'weekly_volume',
];

export const GOAL_STATUS_LABEL: Record<GoalStatus, string> = {
  active: '进行中',
  achieved: '已达成',
  abandoned: '已放弃',
};

/** 目标的全部状态。**少一个 'deleted' 是刻意的** —— 没有哪个入口能删掉目标 */
export const GOAL_STATUSES: GoalStatus[] = ['active', 'achieved', 'abandoned'];

export const LLM_PROTOCOL_LABEL: Record<LLMProtocol, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
};

/** 单值指标那个唯一分项的 key */
export const SINGLE_COMPONENT_KEY = 'value';

/** 分项数上限。血脂四项是常规化验单里分项最多的一项，图表分类色也到 4 色为止 */
export const MAX_COMPONENTS = 4;

/**
 * 取某个分项的值。
 * 开着 noUncheckedIndexedAccess，values[key] 的类型是 number | undefined，
 * 这里统一收敛成 number | null，免得每个调用点各写一遍兜底。
 */
export function componentValue(m: Measure | undefined, key: string): number | null {
  const v = m?.values[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * 每种器材的配重步进（kg）。用于记录界面的 +/- 按钮。
 * 杠铃最小配重是 2.5kg（一边 1.25kg 片），哑铃通常 1kg 起步，
 * 固定器械多为 5kg 一档，绳索可微调到 2.5kg。
 */
export const WEIGHT_STEP: Record<Equipment, number> = {
  barbell: 2.5,
  dumbbell: 1,
  machine: 5,
  cable: 2.5,
  bodyweight: 2.5,
  other: 1,
};
