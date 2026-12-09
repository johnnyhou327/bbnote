import {
  AI_MEMORY_CATEGORIES,
  AI_MEMORY_CATEGORY_LABEL,
  DERIVED_AGGS,
  DERIVED_AGG_LABEL,
  EQUIPMENT_LABEL,
  EQUIPMENTS,
  GOAL_METRICS,
  GOAL_METRIC_LABEL,
  GOAL_METRIC_UNIT,
  GOAL_STATUS_LABEL,
  GOAL_STATUSES,
  METRIC_TYPES,
  METRIC_TYPE_LABEL,
  MAX_COMPONENTS,
  MAX_MEMORY_CHARS,
  MEASURE_CATEGORIES,
  MEASURE_CATEGORY_LABEL,
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  SINGLE_COMPONENT_KEY,
  type AIWriteProposal,
  type BodyMetric,
  type DateStr,
  type DerivedAgg,
  type Exercise,
  type Goal,
  type GoalMetric,
  type ID,
  type MeasureCategory,
  type MeasureType,
  type MetricType,
  type MuscleGroup,
  type PlanItem,
  type PlanRole,
  type PlanSetTarget,
  type WorkoutPlan,
} from '../db/types';
import {
  appendToSession,
  createAIMemory,
  createDerivedMeasureType,
  createExercise,
  createGoal,
  createMeasureType,
  createWorkoutPlan,
  getAIContextSnapshot,
  getBodyMetricByDate,
  getExerciseHistory,
  getGoal,
  getSession,
  getSettings,
  getTrainingStatsInRange,
  getWorkoutLogInRange,
  listAIMemories,
  listBodyMetrics,
  listExercises,
  listGoals,
  listMeasureTypes,
  listMeasures,
  listMeasuresByType,
  listSessions,
  listSetsBySession,
  listWorkoutExercises,
  listWorkoutPlans,
  logWorkout,
  type LogWorkoutSetInput,
  renameComponentLabel,
  setDerivedAgg,
  setGoalReview,
  setGoalStatus,
  updateExercise,
  updateGoal,
  updateMeasureType,
  updateWorkoutPlan,
  upsertBodyMetric,
  upsertMeasure,
} from '../db/repo';
import { computeRecord, roundTo, weightTrend } from './calc';
import {
  isBlankTargetRow,
  normalizeTargetRow,
  planTargetsOfItem,
  planTargetsText,
} from './planTargets';
import { addDays, ageOn, formatTime, fromDateStr, toDateStr, todayStr } from './date';
import { CALIPER_METHOD, CALIPER_SITES, SEX_LABEL, caliperBodyFat, resolveCaliper } from './bodyFat';
import { computeDerived, describeDerived } from './derivedMetrics';
import type { ToolDef } from './llm';
import { buildSessionLabels, realStartTime, type SessionLabel } from './sessionLabel';

/**
 * AI 助手能调用的工具 —— 只读。
 *
 * ## 权限边界（**改动前务必读**）
 *
 * 用户的原话是「除了大模型配置的 apikey 等信息，都可以放权让大模型读到」。
 * 所以这里读动作、训练、组、身体、指标、目标六张表是**许可内的**，
 * 而 `db.aiProviders` **一行都不许碰**：API Key、baseUrl、模型名绝不进工具结果，
 * 也不进任何发给模型的内容。要加新工具时先问一句「它读的表里有没有 aiProviders」。
 *
 * 写工具在下面的 `AI_WRITE_TOOLS` 里，它们只能经 `prepareWrite` 交出一个 `apply`
 * 闭包（调用方在用户点过确认之后才调），从 `runTool` 走不到。边界是**只增不改不删**。
 *
 * ## 为什么要有工具，而不是把数据都塞进状态卡
 *
 * 状态卡有硬上限（`MAX_STATE_CARD_CHARS`），每个动作每场训练只能留一个代表值。
 * 2026-10-13 用户练了 8 组重量次数各不相同的硬拉，模型从「最重一组 140kg×3」
 * 读成了「8 组 140kg×3」。工具是唯一的解法：**要精确数字就现查**，
 * 而状态卡退化成「该去查什么」的索引。
 *
 * 因此 `get_workouts` **逐组**返回，任何「取一组代表」的优化都会重新造出那个 bug。
 */

/** 工具结果给模型的字符上限。超了要显式写 `truncated`，不许静默截断 */
export const TOOL_RESULT_MAX_CHARS = 6000;

/** 每次工具调用的产出。`label` 是给界面看的一行中文，`json` 是给模型看的 */
export interface ToolCallResult {
  name: string;
  ok: boolean;
  json: string;
  label: string;
  /**
   * 用户在确认卡上点了取消。
   *
   * 界面靠它把活动行画成淡色的「（已取消）」；模型那边也靠正文里那句
   * 「不要重试同一个写」知道这不是失败，而是用户不想这么做。
   */
  denied?: boolean;
  /** 成功建/改计划后指向那份计划，界面可以跳过去看 */
  planId?: ID;
  /**
   * 被拒绝的写提议快照。确认卡一关，卡上的内容就没了；留一份在这里，
   * 用户事后在对话里还能点开看当时提议了什么。
   */
  proposal?: AIWriteProposal;
}

// ─────────────────────────────────────────────────────────
// 参数表
// ─────────────────────────────────────────────────────────

const DATE_DESC = '本地日期，格式 YYYY-MM-DD，例如 2026-10-13';
/** 两个区间工具共用的一句：模型张口就编日期，得明说可以省 */
const DEFAULT_RANGE_DESC = '省略则默认最近 28 天。不要自己编日期，拿不准就不传。';

/**
 * 工具表。名字和参数是**模型看的 API**，措辞直接决定它会不会调对 ——
 * 描述里刻意写死「必须用这个查」和「不要用状态卡」，因为状态卡就在同一个上下文里，
 * 不明确说模型会图省事直接念状态卡。
 *
 * 读、写分成两张表、再合成一张发给模型：分表只为了能精确断言那条边界
 * （每个写工具都必须走确认卡），对模型那边是同一份 `AI_TOOLS`。
 */
export const AI_READ_TOOLS: ToolDef[] = [
  {
    name: 'search_exercises',
    description:
      '按名字或肌群搜索动作库，拿到动作的 id、标准名和当前是否归档。名字不确定、或者不确定用户说的具体是哪个动作时，先用它。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '动作名关键词，中英文都行，例如「硬拉」「bench」。省略则列出全部',
        },
        muscleGroup: { type: 'string', enum: MUSCLE_GROUPS, description: '只看某一块肌群' },
        includeArchived: { type: 'boolean', description: '是否包含已归档的动作，默认 false' },
      },
    },
  },
  {
    name: 'get_workouts',
    description:
      '查某段时间里的训练记录，**逐组**返回每一组的重量、次数、RIR、是否热身。用户问「某天/某段时间做了哪几组」「那天怎么练的」「深蹲做了几组」时必须用这个，不要用状态卡里的数字 —— 状态卡每个动作只给了最重的那一组。' +
      '返回里每次训练都带 `sessionId` 和 `which`（当天第几次，1 起）：**一天可能练两次**，用户说的「那天第二次」就是 `which: 2`。要把数据加进某次已有训练时，先用这个查清楚是哪一次。',
    parameters: {
      type: 'object',
      properties: {
        from: {
          type: 'string',
          description: `起始日期（含）。${DATE_DESC}。${DEFAULT_RANGE_DESC}`,
        },
        to: { type: 'string', description: `结束日期（含）。${DATE_DESC}` },
        exercise: {
          type: 'string',
          description: '只看某个动作，填动作名或动作 id。省略则返回窗口内的全部动作',
        },
        includeWarmup: {
          type: 'boolean',
          description: '是否包含热身组，默认 true。用户只关心正式组时可以传 false',
        },
      },
    },
  },
  {
    name: 'get_exercise_history',
    description:
      '某个动作的完整历史：逐组记录 + 个人纪录（最重的一组、估算 1RM、按次数细分的最佳重量）。用户问「我的硬拉 PR 多少」「这个动作最近怎么样」时用它，别用状态卡里那句概览。',
    parameters: {
      type: 'object',
      properties: {
        exercise: { type: 'string', description: '动作名或动作 id，必填' },
        from: { type: 'string', description: `起始日期（含）。省略则查全部历史。${DATE_DESC}` },
        to: { type: 'string', description: `结束日期（含）。省略则到今天就结束。${DATE_DESC}` },
      },
      required: ['exercise'],
    },
  },
  {
    name: 'get_training_stats',
    description:
      '某段时间的训练量汇总：训练次数、总组数、总容量、各肌群组数与占比、周均。用户问「最近练得够不够」「这个月练了几次」「哪个部位练少了」时用它。',
    parameters: {
      type: 'object',
      properties: {
        from: {
          type: 'string',
          description: `起始日期（含）。${DATE_DESC}。${DEFAULT_RANGE_DESC}`,
        },
        to: { type: 'string', description: `结束日期（含）。${DATE_DESC}` },
      },
    },
  },
  {
    name: 'get_body_metrics',
    description: '体重、体脂、身高的历史记录与趋势（7 天/28 天变化、周均速率）。',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: `起始日期（含）。${DATE_DESC}` },
        to: { type: 'string', description: `结束日期（含）。${DATE_DESC}` },
        limit: { type: 'number', description: '返回最近多少条，默认 30，上限 120' },
      },
    },
  },
  {
    name: 'get_measurements',
    description:
      '其他身体指标（围度、血压、握力这类自定义指标）。**不给 metric 时只返回指标清单**，要具体数值时再带 metric 调一次。自动计算的指标（清单里带 derived 字段的）返回的是现算值，没有逐条记录。',
    parameters: {
      type: 'object',
      properties: {
        metric: {
          type: 'string',
          description: '指标名或指标 id，例如「腰围」。省略则只返回指标清单',
        },
        from: { type: 'string', description: `起始日期（含）。${DATE_DESC}` },
        to: { type: 'string', description: `结束日期（含）。${DATE_DESC}` },
        limit: { type: 'number', description: '返回最近多少条，默认 30，上限 200' },
      },
    },
  },
  {
    name: 'get_goals',
    description:
      '所有状态的目标：进行中（当前值、目标值、还差多少）、数据已达标待收进成就的、' +
      '已达成（已归档）、已放弃。已结束的带上回顾备注和达标日 —— 复盘时先看这张表。',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_training_plans',
    description:
      '训练计划库：可复用的热身/正式训练模板，以及待执行的单次计划，包含每个动作的目标组数、次数、重量。用户问「今天练什么计划」「我有哪些模板」「上次给你排的计划呢」时先查它，不要凭记忆编。',
    parameters: {
      type: 'object',
      properties: {
        includeDone: {
          type: 'boolean',
          description: '是否包含已经用过的单次计划（status=done），默认 false',
        },
      },
    },
  },
];

/** 每个写工具的 description 都以此开头 —— 模型必须先知道「这不会立刻生效」 */
const WRITE_PREFIX = '写入工具：调用后会在用户面前弹一张确认卡，用户点了确认才会真的写入。';

/**
 * 逐组数据。`log_workout` 和 `append_to_session` 收的是**同一套** ——
 * 共用这一份 schema，免得两处各写一遍之后长歪（模型会照着参数表猜格式，
 * 两个工具格式不一致时它会开始瞎编字段）。
 */
const EXERCISES_PARAM = {
  type: 'array',
  description: '这次练的动作，按实际顺序',
  items: {
    type: 'object',
    properties: {
      exercise: { type: 'string', description: '动作名或动作 id' },
      sets: {
        type: 'array',
        description: '逐组。顺序就是实际练的顺序',
        items: {
          type: 'object',
          properties: {
            weightKg: { type: 'number', description: '重量（kg）。自重动作为 0' },
            reps: { type: 'number', description: '次数。计时类动作用 durationSec 代替' },
            durationSec: { type: 'number', description: '持续秒数。计时类动作必填' },
            rir: { type: 'number', description: '还剩几次力竭，0 表示力竭' },
            isWarmup: { type: 'boolean', description: '是不是热身组' },
          },
        },
      },
    },
    required: ['exercise', 'sets'],
  },
};

/** 计划里的一个动作条目。目标全填 = 组数 × 次数 × 重量都能对照；也可以只填一部分 */
const PLAN_ITEMS_PARAM = {
  type: 'array',
  description: '计划里的动作，顺序就是训练顺序',
  items: {
    type: 'object',
    properties: {
      exercise: { type: 'string', description: '动作名或动作 id' },
      sets: {
        type: 'array',
        description:
          '逐组目标：每组重量/次数/时间不同时用这个。给了 sets 就以它为准，targetSets 由行数派生。每个元素是一组；空对象 {} 表示「只要求完成这一组」。',
        items: {
          type: 'object',
          properties: {
            reps: { type: 'number', description: '这一组的目标次数，1–100' },
            weightKg: { type: 'number', description: '这一组的目标重量（kg），0–1000' },
            durationSec: { type: 'number', description: '这一组的目标时长（秒），1–3600' },
            rir: { type: 'number', description: '这一组的目标 RIR，0–10' },
            note: { type: 'string', description: '这一组的质量要求，例如「底部停顿 3 秒」' },
          },
        },
      },
      targetSets: { type: 'number', description: '目标组数，1–20。只数非热身组；给了 sets 时忽略' },
      targetReps: { type: 'number', description: '每组最低次数，1–100' },
      targetWeightKg: { type: 'number', description: '每组最低重量（kg），0–1000' },
      targetRir: { type: 'number', description: '目标余力 RIR，0–10，只作参考不参与达标判定' },
      note: { type: 'string', description: '给这个动作的一句话备注，例如「最后一组留 1 次余力」' },
    },
    required: ['exercise'],
  },
};

/**
 * 写工具表。**这张表里的每一个都必须走确认卡**，一行都不许从 `runTool` 直接执行
 * （`runTool` 里有专门的防御分支）。
 *
 * 边界是**只增不改不删**：往库里加新行的工具（`create_exercise`、`log_workout`、
 * `append_to_session`、`upsert_*`、`create_goal`、`create_measure_type`）和改非历史性字段
 * 的工具（动作的元数据、目标的状态、指标库的定义）都在，而**没有任何 delete / remove /
 * 清空类工具，也没有改或删历史组的工具** —— 训练记录只会越来越长，已有的组一行都不动。
 * 指标库同理：`update_measure_type` 能改名、改单位、归档，但既不能删指标、
 * 也不能改分项的个数（历史数值挂在分项 key 上）。
 * `append_to_session` 是这条边界上新开的一个口子：它只能往已有训练里**加行**，
 * 连会话自己的标题、备注、起止时间都改不了（参数表里根本没有这些字段）。
 */
export const AI_WRITE_TOOLS: ToolDef[] = [
  {
    name: 'create_exercise',
    description: `${WRITE_PREFIX}往动作库里加一个新动作。**先调 search_exercises 查重**，已经有同名的就改用 update_exercise。`,
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '动作名，例如「保加利亚分腿蹲」' },
        nameEn: { type: 'string', description: '英文名，可不填' },
        muscleGroup: { type: 'string', enum: MUSCLE_GROUPS, description: '主要练的肌群' },
        equipment: { type: 'string', enum: EQUIPMENTS, description: '器材' },
        metricType: {
          type: 'string',
          enum: METRIC_TYPES,
          description: '怎么记这一组。默认 weight_reps（重量 × 次数）',
        },
        secondaryMuscles: {
          type: 'array',
          items: { type: 'string', enum: MUSCLE_GROUPS },
          description: '兼练的肌群，最多 3 个',
        },
        notes: { type: 'string', description: '动作要领、注意事项' },
      },
      required: ['name', 'muscleGroup', 'equipment'],
    },
  },
  {
    name: 'update_exercise',
    description: `${WRITE_PREFIX}改动作库里的一个已有动作：改名、改肌群、改器材、改备注，或者归档 / 取消归档。**归档不是删除**，历史记录照旧在。记录方式（metricType）改不了。`,
    parameters: {
      type: 'object',
      properties: {
        exercise: { type: 'string', description: '动作名或动作 id' },
        name: { type: 'string', description: '新的动作名' },
        nameEn: { type: 'string', description: '新的英文名' },
        muscleGroup: { type: 'string', enum: MUSCLE_GROUPS, description: '新的主要肌群' },
        equipment: { type: 'string', enum: EQUIPMENTS, description: '新的器材' },
        secondaryMuscles: {
          type: 'array',
          items: { type: 'string', enum: MUSCLE_GROUPS },
          description: '新的兼练肌群',
        },
        notes: { type: 'string', description: '新的备注' },
        archived: {
          type: 'boolean',
          description: 'true 归档（新建训练时不再出现在列表里），false 取消归档',
        },
      },
      required: ['exercise'],
    },
  },
  {
    name: 'log_workout',
    description: `${WRITE_PREFIX}补录一次**新的**训练，可以指定过去的日期。**每一组都要逐组给出来**：用户说「昨天硬拉 100 做了 5 次、120 做了 3 次」就写两组，不要压成一组。用户没说的重量次数必须先问，不要替他编。动作名不确定时先调 search_exercises。**要把数据并进某一次已经存在的训练（补录漏记的几组），改用 append_to_session** —— 用这个工具会凭空多出一次训练。`,
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: `这次训练是哪一天。${DATE_DESC}。不能是将来` },
        title: { type: 'string', description: '这次训练的名字，例如「拉日」' },
        notes: { type: 'string', description: '训练备注' },
        exercises: EXERCISES_PARAM,
      },
      required: ['date', 'exercises'],
    },
  },
  {
    name: 'append_to_session',
    description: `${WRITE_PREFIX}把动作和组**追加到某一次已经存在的训练里**，不新建训练。用户说「补录到某天那次训练里」「那天第二次再加一组」「漏记的几组并进去」时用这个。先用 get_workouts 看清那天有哪几次训练（返回里每次都有 which），再指名道姓：一天可能练两次，不指清楚就会加到另一次上。这个工具**只加行**：不会改那次训练的标题、备注、起止时间，也不会动任何已有的组。只是补录一次还没记过的完整训练时，用 log_workout。`,
    parameters: {
      type: 'object',
      properties: {
        session: {
          type: 'string',
          description: `加到哪一次训练。填 get_workouts 返回的 sessionId，或者那次训练的日期（${DATE_DESC}）`,
        },
        which: {
          type: 'number',
          description:
            '当 session 填的是日期、而那天有两次以上训练时必填：1 = 当天最早的那次。填了 sessionId 时不用给',
        },
        exercises: EXERCISES_PARAM,
      },
      required: ['session', 'exercises'],
    },
  },
  {
    name: 'upsert_body_metric',
    description: `${WRITE_PREFIX}补录某一天的体重 / 体脂率。一天只留一条记录，同一天再写就是改那一条；没给的项保持原值。身高在设置里改，这里写不了。`,
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: `哪一天。${DATE_DESC}。不能是将来` },
        weightKg: { type: 'number', description: '体重（kg），20–400' },
        bodyFatPct: { type: 'number', description: '体脂率（%），1–75' },
        note: { type: 'string', description: '备注' },
      },
      required: ['date'],
    },
  },
  {
    name: 'upsert_measure',
    description: `${WRITE_PREFIX}补录某项身体指标某一天的值（血压、腰围、最大握力之类）。**只写列出来的分项**，该指标那天的其他分项保持原值。指标库里还没有这个指标时，先用 create_measure_type 建。分项名用 get_measurements 里看到的那个名字。`,
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: `哪一天。${DATE_DESC}。不能是将来` },
        metric: { type: 'string', description: '指标名或指标 id，例如「血压」' },
        values: {
          type: 'array',
          description: '要写的分项。没列出来的分项不改',
          items: {
            type: 'object',
            properties: {
              component: { type: 'string', description: '分项名，例如「收缩压」。单值指标填 value' },
              value: { type: 'number', description: '数值' },
            },
            required: ['component', 'value'],
          },
        },
      },
      required: ['date', 'metric', 'values'],
    },
  },
  {
    name: 'create_measure_type',
    description: `${WRITE_PREFIX}往指标库里加一个**手输**的新指标（例如「腰围」「血压」「皮褶」）。**先调 get_measurements 不带 metric 看完整清单查重**，同名已经存在时改用 update_measure_type。加入每日记录（tracked）的指标会出现在每天的身体记录弹层里。要建「从历史里自动取最大值/平均」这类指标，用 create_derived_metric，不要用这个。`,
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: '指标名，例如「腰围」，最多 30 字' },
        unit: { type: 'string', description: '单位，例如「cm」「mmHg」。没有单位就省略' },
        category: {
          type: 'string',
          enum: MEASURE_CATEGORIES,
          description: '分类。训练/有氧之外的常用值：girth（围度）、blood（血压）、other',
        },
        decimals: { type: 'number', description: '保留几位小数，0–2，默认 1' },
        components: {
          type: 'array',
          items: { type: 'string' },
          description:
            '分项名，例如血压的「收缩压」「舒张压」，最多 4 个。省略 = 单值指标（最常见的用法）',
        },
        tracked: { type: 'boolean', description: '是否加入每日记录，默认 false' },
      },
      required: ['label'],
    },
  },
  {
    name: 'update_measure_type',
    description: `${WRITE_PREFIX}改指标库里的一个已有指标：改名、改单位、改分类、改小数位、加入/移出每日记录、归档，或者改分项名。**分项的个数改不了**（历史数值挂在分项上），要增减分项只能新建一个指标。归档不是删除，历史记录都在。`,
    parameters: {
      type: 'object',
      properties: {
        metric: { type: 'string', description: '指标名或指标 id' },
        label: { type: 'string', description: '新的指标名' },
        unit: { type: 'string', description: '新的单位。传空串表示去掉单位' },
        category: { type: 'string', enum: MEASURE_CATEGORIES, description: '新的分类' },
        decimals: { type: 'number', description: '新的小数位，0–2' },
        tracked: { type: 'boolean', description: 'true 加入每日记录，false 移出' },
        archived: { type: 'boolean', description: 'true 归档，false 取消归档' },
        componentLabels: {
          type: 'array',
          items: { type: 'string' },
          description: '新的分项名，个数必须和现有分项完全一致',
        },
      },
      required: ['metric'],
    },
  },
  {
    name: 'create_derived_metric',
    description: `${WRITE_PREFIX}建一个**自动计算**的指标：数值不是手输的，而是从另一个指标的现有记录里按固定算法算出来。例如源指标是「当日握力」（左手/右手），算法选 max，就得到一个「历史最大握力」。支持的算法只有 max / min / latest / mean / sum 这五种固定聚合，不能写公式、也不能基于另一个自动计算的指标再算。每次打开都按源指标的历史现算，改了历史记录它立刻跟着变。**先 get_measurements 确认源指标的名字和分项**。`,
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: '新指标名，例如「最大握力」，最多 30 字' },
        source: { type: 'string', description: '数据来源指标的名字或 id，例如「当日握力」' },
        agg: {
          type: 'string',
          enum: DERIVED_AGGS,
          description:
            '算法：max 全历史最大值、min 最小值、latest 最新一次、mean 平均值、sum 累计。想「从历史里取最大值」就用 max',
        },
        components: {
          type: 'array',
          items: { type: 'string' },
          description:
            '从源指标取哪几个分项（填分项名），最多 4 个。省略 = 源指标的全部分项',
        },
        unit: { type: 'string', description: '单位。省略则沿用源指标' },
        category: {
          type: 'string',
          enum: MEASURE_CATEGORIES,
          description: '分类。省略则沿用源指标',
        },
        decimals: { type: 'number', description: '保留几位小数，0–2。省略则沿用源指标' },
      },
      required: ['label', 'source', 'agg'],
    },
  },
  {
    name: 'update_derived_metric',
    description: `${WRITE_PREFIX}改一个自动计算的指标：换算法（例如从最大值改成平均值）、改名、单位、分类、小数位、分项名、归档。**来源指标不能换** —— 要换来源就新建一个。`,
    parameters: {
      type: 'object',
      properties: {
        metric: { type: 'string', description: '自动计算指标的名字或 id' },
        agg: {
          type: 'string',
          enum: DERIVED_AGGS,
          description: '新的算法：max / min / latest / mean / sum',
        },
        label: { type: 'string', description: '新的指标名' },
        unit: { type: 'string', description: '新的单位。传空串表示去掉单位' },
        category: { type: 'string', enum: MEASURE_CATEGORIES, description: '新的分类' },
        decimals: { type: 'number', description: '新的小数位，0–2' },
        archived: { type: 'boolean', description: 'true 归档，false 取消归档' },
        componentLabels: {
          type: 'array',
          items: { type: 'string' },
          description: '新的分项名，个数必须和现有分项完全一致',
        },
      },
      required: ['metric'],
    },
  },
  {
    name: 'create_goal',
    description: `${WRITE_PREFIX}建一个新目标。起点值可以省略，省略时按库里的当前记录推算。动作相关的指标必须给 exercise。`,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '目标的名字，例如「卧推上 100kg」' },
        metric: { type: 'string', enum: GOAL_METRICS, description: '盯的是哪个指标' },
        exercise: {
          type: 'string',
          description: 'metric 是动作相关时必填：动作名或动作 id',
        },
        startValue: { type: 'number', description: '起点值。省略则按当前记录推算' },
        targetValue: { type: 'number', description: '目标值' },
        direction: {
          type: 'string',
          enum: ['increase', 'decrease'],
          description: '往哪个方向走。省略则按目标值与起点值的大小关系判断',
        },
        startDate: { type: 'string', description: `开始日期。${DATE_DESC}。默认今天` },
        targetDate: { type: 'string', description: `目标日期。${DATE_DESC}。不能早于开始日期` },
      },
      required: ['title', 'metric', 'targetValue', 'targetDate'],
    },
  },
  {
    name: 'update_goal_status',
    description: `${WRITE_PREFIX}把目标标成已达成或已放弃，也可以改回进行中。标成已达成会写下达标日并收进成就；「达成」是锁存的，以后再改回进行中也不会抹掉曾经达成的事实。没有「删除目标」这回事。`,
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: '目标的名字或 id' },
        status: { type: 'string', enum: GOAL_STATUSES, description: '改成什么状态' },
      },
      required: ['goal', 'status'],
    },
  },
  {
    name: 'update_goal',
    description: `${WRITE_PREFIX}改目标本身的设定：名字、目标值、截止日、方向。**起点值改不了** —— 它固定为目标创建那一刻的读数，进度百分比靠它。已结束的目标也能改，但改完不会自动变回进行中。`,
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: '目标的名字或 id' },
        title: { type: 'string', description: '新的目标名' },
        targetValue: { type: 'number', description: '新的目标值' },
        targetDate: { type: 'string', description: `新的截止日期。${DATE_DESC}，不能早于开始日期` },
        direction: {
          type: 'string',
          enum: ['increase', 'decrease'],
          description: '往哪个方向走',
        },
      },
      required: ['goal'],
    },
  },
  {
    name: 'set_goal_review',
    description: `${WRITE_PREFIX}写或改一个目标的回顾备注（进行中、已达成、已放弃都能写）。每次保存都会在修改记录里留一条，旧的不会被覆盖。**动手前先把当前备注原文说给用户听**，改完的版本一字不差地告诉他。`,
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: '目标的名字或 id' },
        text: {
          type: 'string',
          description: '完整的备注文本。传空字符串表示清空备注',
        },
      },
      required: ['goal', 'text'],
    },
  },
  {
    name: 'save_memory',
    description: `${WRITE_PREFIX}把一件值得长期记住的事写进「长期记忆」。只记用户明确希望你记住、且以后每次对话都用得上的**稳定事实与偏好**：伤病与禁忌、器械条件、作息、称呼、训练习惯。不要记一次性的训练数据、当天的体重或临时计划（那些用工具查）。用户没有明确说「记住」时，先问一句再提议。`,
    parameters: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: `一句话说清，最多 ${MAX_MEMORY_CHARS} 字。例如「左膝做过前交叉韧带手术，深蹲不宜超过自重」`,
        },
        category: {
          type: 'string',
          enum: AI_MEMORY_CATEGORIES,
          description: 'profile=关于我，preference=偏好，training=训练，health=身体，other=其他',
        },
      },
      required: ['content', 'category'],
    },
  },
  {
    name: 'create_training_plan',
    description: `${WRITE_PREFIX}创建一份训练计划或可复用模板。**先调 list_training_plans 查重**，同一套流程已经有模板就改用 update_training_plan。动作名不确定时先 search_exercises，不要编动作。目标只提示、不拦截：用户实际练的时候可以超出或没做到，不会改训练记录。计划建好后由用户自己点「开始」才会启动训练，你不要声称已经开始了训练。`,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '计划名，例如「腿日 A」「训练前热身」' },
        kind: {
          type: 'string',
          enum: ['planned', 'template'],
          description:
            'planned = 某一次的训练计划，开始一次后标记完成；template = 可反复加载的模板。默认 planned',
        },
        role: {
          type: 'string',
          enum: ['session', 'warmup'],
          description: 'session = 正式训练，warmup = 热身。默认 session',
        },
        scheduledFor: {
          type: 'string',
          description: `计划哪天执行，kind=planned 时用；省略就是今天。${DATE_DESC}`,
        },
        items: PLAN_ITEMS_PARAM,
        notes: { type: 'string', description: '整份计划的备注' },
      },
      required: ['title', 'items'],
    },
  },
  {
    name: 'update_training_plan',
    description: `${WRITE_PREFIX}修改一份已有的训练计划或模板：名字、形态、用途、日期、备注，或者**整体替换**动作清单。只想改一个动作的目标也要把完整清单重新给出来 —— 没列出的动作会被移除。已经用它开始的训练不受影响，目标在开始那一刻就快照下来了。`,
    parameters: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: '计划名或计划 id' },
        title: { type: 'string', description: '新的计划名' },
        kind: {
          type: 'string',
          enum: ['planned', 'template'],
          description: '把计划改成单次计划或可复用模板',
        },
        role: { type: 'string', enum: ['session', 'warmup'], description: '正式训练或热身' },
        scheduledFor: { type: 'string', description: `新的执行日期。${DATE_DESC}` },
        items: PLAN_ITEMS_PARAM,
        notes: { type: 'string', description: '新的备注，空字符串表示清空' },
      },
      required: ['plan'],
    },
  },
];

/**
 * 发给模型的完整工具表。写工具也在里面 —— 但它们**只可能**经 `prepareWrite`
 * 交出一个 `apply` 闭包，而调用方（hook）只在用户点过确认之后才调它。
 */
export const AI_TOOLS: ToolDef[] = [...AI_READ_TOOLS, ...AI_WRITE_TOOLS];

/** 上面那张表的全部工具名，用于未知工具时回一条有用的错 */
export const AI_TOOL_NAMES: string[] = AI_TOOLS.map((t) => t.name);

/** 写工具的名单。判定走它，不要用命名前缀猜 */
const WRITE_TOOL_NAMES = new Set(AI_WRITE_TOOLS.map((t) => t.name));

export function isWriteTool(name: string): boolean {
  return WRITE_TOOL_NAMES.has(name);
}

// ─────────────────────────────────────────────────────────
// 参数读取
// ─────────────────────────────────────────────────────────

type Args = Record<string, unknown>;

function readString(args: Args, key: string): string | null {
  const v = args[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function readBool(args: Args, key: string, fallback: boolean): boolean {
  const v = args[key];
  return typeof v === 'boolean' ? v : fallback;
}

/** 日期参数。非法日期**必须报错**，不能悄悄变成 1970 或者被 Date 自动进位 */
function readDate(args: Args, key: string): Date | null | 'bad' {
  const raw = readString(args, key);
  if (raw === null) return null;
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw);
  if (!m) return 'bad';
  const s: DateStr = `${m[1]}-${m[2]?.padStart(2, '0')}-${m[3]?.padStart(2, '0')}`;
  const d = fromDateStr(s);
  // 2026-02-31 这种会被 Date 悄悄进位成 3 月 3 日，回头对不上就查不出原因
  return toDateStr(d) === s ? d : 'bad';
}

interface Window {
  from: Date;
  to: Date;
  fromStr: DateStr;
  toStr: DateStr;
  /** 默认窗口，模型没给日期 */
  isDefault: boolean;
}

/**
 * 解出半开区间 `[from, to)`。
 *
 * `to` 传进来是「含当天」的，所以加一天变成开区间端点 —— 与 `recentDayRange`
 * 同一条规矩：取整到天，今天刚记的那组不会因为调用发生在几分几秒而漏掉。
 */
function readWindow(args: Args, defaultDays = 28): Window | { error: string } {
  const fromRaw = readDate(args, 'from');
  const toRaw = readDate(args, 'to');
  if (fromRaw === 'bad' || toRaw === 'bad') {
    return { error: `日期格式不对，要 ${DATE_DESC}` };
  }

  const to = addDays(toRaw ?? new Date(), 1);
  const from = fromRaw ?? addDays(to, -defaultDays);
  if (from.getTime() >= to.getTime()) return { error: '起始日期必须早于结束日期' };

  return {
    from,
    to,
    fromStr: toDateStr(from),
    // 回显给模型的是「含当天」的那一天，不是开区间端点 —— 否则模型会以为少算了一天
    toStr: toDateStr(addDays(to, -1)),
    isDefault: fromRaw === null && toRaw === null,
  };
}

// ─────────────────────────────────────────────────────────
// 动作名 → 动作
// ─────────────────────────────────────────────────────────

export interface ExerciseCandidate {
  id: ID;
  name: string;
  muscleGroup: string;
}

export type ExerciseMatch =
  | { ok: true; exercise: Exercise }
  | { ok: false; error: string; candidates: ExerciseCandidate[] };

function toCandidate(e: Exercise): ExerciseCandidate {
  return { id: e.id, name: e.name, muscleGroup: MUSCLE_GROUP_LABEL[e.muscleGroup] };
}

/**
 * 把用户/模型写的「硬拉」换成一个确切的动作。
 *
 * **顺序是刻意的**：先精确匹配，再子串匹配。仓库里查动作只有 `seed:<key>`
 * 这一条路，没有任何按名字查的机制，所以这里是新写的 —— 而按名字子串匹配
 * 正是最初那个 bug 的来源：「硬拉」会同时命中「罗马尼亚硬拉」(seed:romanian-dl)
 * 和「硬拉」(seed:deadlift)，模型于是可能拿着罗马尼亚硬拉的组去回答硬拉的问题。
 *
 * 命中多个时**不猜**，把候选交回给模型让它带 id 再调一次 —— 猜错就是编数据。
 * 纯函数，入参是动作列表，便于脱离 Dexie 单测。
 */
export function resolveExercise(query: string, exercises: Exercise[]): ExerciseMatch {
  const q = query.trim();
  if (q === '') return { ok: false, error: '动作名不能为空', candidates: [] };

  const byId = exercises.find((e) => e.id === q);
  if (byId) return { ok: true, exercise: byId };

  const ql = q.toLowerCase();
  const eqName = exercises.filter(
    (e) => e.name.trim().toLowerCase() === ql || (e.nameEn ?? '').trim().toLowerCase() === ql,
  );
  if (eqName.length === 1 && eqName[0]) return { ok: true, exercise: eqName[0] };
  if (eqName.length > 1) {
    return {
      ok: false,
      error: `「${q}」精确匹配到 ${eqName.length} 个动作，请挑一个用它的 id 重试`,
      candidates: eqName.map(toCandidate),
    };
  }

  const hits = exercises.filter(
    (e) => e.name.toLowerCase().includes(ql) || (e.nameEn ?? '').toLowerCase().includes(ql),
  );
  // 归档的动作只在没别的可选时才拿出来 —— 用户说「硬拉」时想查的是现在练的那个
  const live = hits.filter((e) => !e.isArchived);
  const pool = live.length > 0 ? live : hits;

  if (pool.length === 1 && pool[0]) return { ok: true, exercise: pool[0] };
  if (pool.length === 0) {
    return {
      ok: false,
      error: `库里没有叫做「${q}」的动作。先用 search_exercises 查一下确切的名字或 id`,
      candidates: [],
    };
  }
  return {
    ok: false,
    error: `「${q}」匹配到 ${pool.length} 个动作，不要猜，挑一个用它的 id 重试`,
    candidates: pool.slice(0, 20).map(toCandidate),
  };
}

async function matchExercise(query: string): Promise<ExerciseMatch> {
  return resolveExercise(query, await listExercises(true));
}

// ─────────────────────────────────────────────────────────
// 结果编码
// ─────────────────────────────────────────────────────────

/** 找出任意深度下元素最多的那个数组 —— 裁的时候从它开始 */
function biggestArray(value: unknown, best: unknown[] | null = null): unknown[] | null {
  if (Array.isArray(value)) {
    let b: unknown[] | null = best;
    if (b === null || value.length > b.length) b = value;
    for (const item of value) b = biggestArray(item, b);
    return b;
  }
  if (value !== null && typeof value === 'object') {
    let b = best;
    for (const item of Object.values(value)) b = biggestArray(item, b);
    return b;
  }
  return best;
}

/**
 * 编码成给模型看的 JSON，**保证是完整合法的一段**。
 *
 * 超长时从最大的数组里逐条丢，并显式写上 `truncated` 与一句中文说明 ——
 * 对齐 `formatAIStateCard` 「绝不静默截断」的做法。**不截字符串**：
 * 那会把 JSON 切一半，模型收到的是解不动的一段文本，比少给几条更糟。
 */
export function encodeToolResult(payload: Record<string, unknown>): string {
  const text = JSON.stringify(payload);
  if (text.length <= TOOL_RESULT_MAX_CHARS) return text;

  // 深拷贝一份再裁：裁的是数组本身，不能把调用方的对象改掉
  const trimmed: Record<string, unknown> = JSON.parse(
    JSON.stringify({
      ...payload,
      truncated: true,
      note: '结果过长，只返回了一部分。缩小日期范围、指定具体动作，或调小 limit 再查一次',
    }),
  ) as Record<string, unknown>;

  for (let i = 0; i < 500; i += 1) {
    const s = JSON.stringify(trimmed);
    if (s.length <= TOOL_RESULT_MAX_CHARS) return s;
    const arr = biggestArray(trimmed);
    if (!arr || arr.length === 0) break;
    arr.pop();
  }

  // 兜底：某个字段本身就是一段巨长的字符串，数组丢光了还是超。这时只能只留说明
  return JSON.stringify({
    truncated: true,
    note: '结果过长，无法完整返回。请缩小日期范围或指定具体动作再查一次',
  });
}

// ─────────────────────────────────────────────────────────
// 各个工具
// ─────────────────────────────────────────────────────────

const MAX_SEARCH_RESULTS = 40;
const MAX_SESSIONS = 30;
const MAX_HISTORY_SETS = 200;
const MAX_METRICS = 120;
const MAX_MEASURE_ROWS = 200;

/**
 * 工具的一次产出。
 *
 * `ok:false` + 正文里带 `error`/`candidates` 是**正常的一步**，不是崩溃：
 * 「动作名对不上」这种事交给模型带着候选重试就好。但 `ok` 要如实反映
 * 「这次没办成」—— 界面靠它决定用不用红字，说成成功就是在骗用户。
 */
interface ToolOutcome {
  payload: Args;
  label: string;
  ok?: boolean;
}

/** '2026-10-13' → '10-13'。上下文里全是同年日期，年份是噪声 */
function md(date: DateStr): string {
  return date.length >= 10 ? date.slice(5) : date;
}

/** 「最近 28 天」这种默认窗口，标签里不写死日期更好读 */
function rangeLabel(w: Window): string {
  return w.isDefault ? `最近 ${Math.round((w.to.getTime() - w.from.getTime()) / 86_400_000)} 天` : `${md(w.fromStr)}~${md(w.toStr)}`;
}

async function toolSearchExercises(args: Args): Promise<ToolOutcome> {
  const query = readString(args, 'query');
  const muscle = readString(args, 'muscleGroup');
  const includeArchived = readBool(args, 'includeArchived', false);

  if (muscle !== null && !(MUSCLE_GROUPS as string[]).includes(muscle)) {
    throw new Error(`肌群「${muscle}」不存在。可选：${MUSCLE_GROUPS.join('、')}`);
  }

  let list = await listExercises(includeArchived);
  if (muscle !== null) list = list.filter((e) => e.muscleGroup === muscle);
  if (query !== null) {
    const ql = query.toLowerCase();
    list = list.filter(
      (e) => e.name.toLowerCase().includes(ql) || (e.nameEn ?? '').toLowerCase().includes(ql),
    );
  }

  const shown = list.slice(0, MAX_SEARCH_RESULTS);
  return {
    payload: {
      query,
      muscleGroup: muscle,
      count: list.length,
      ...(list.length > shown.length ? { omitted: list.length - shown.length } : {}),
      exercises: shown.map((e) => ({
        id: e.id,
        name: e.name,
        nameEn: e.nameEn ?? null,
        muscleGroup: MUSCLE_GROUP_LABEL[e.muscleGroup],
        secondaryMuscles: (e.secondaryMuscles ?? []).map((m) => MUSCLE_GROUP_LABEL[m]),
        equipment: EQUIPMENT_LABEL[e.equipment],
        metricType: METRIC_TYPE_LABEL[e.metricType],
        isArchived: e.isArchived,
        // 用户给动作写的定义就存在这里，问「这个动作怎么做」时只有它答得了
        notes: e.notes ?? null,
      })),
    },
    label: query ? `搜索动作「${query}」` : '浏览动作库',
  };
}

async function toolGetWorkouts(args: Args): Promise<ToolOutcome> {
  const w = readWindow(args);
  if ('error' in w) throw new Error(w.error);
  const includeWarmup = readBool(args, 'includeWarmup', true);

  const nameArg = readString(args, 'exercise');
  let exercise: Exercise | null = null;
  if (nameArg !== null) {
    const m = await matchExercise(nameArg);
    if (!m.ok) return refMatchFailure(m);
    exercise = m.exercise;
  }

  const log = await getWorkoutLogInRange(w.from.getTime(), w.to.getTime(), exercise?.id);
  const shown = log.slice(0, MAX_SESSIONS);

  // 标签必须从**完整**的会话表算，不能用 log（见 sessionLabel 的注释）
  const labels = buildSessionLabels(await listSessions());

  return {
    payload: {
      from: w.fromStr,
      to: w.toStr,
      // 回显解析后的动作，免得模型自己又推一遍名字
      exercise: exercise ? { id: exercise.id, name: exercise.name } : null,
      includeWarmup,
      sessionCount: log.length,
      totalSetCount: shown.reduce(
        (n, s) => n + s.exercises.reduce((k, e) => k + e.sets.length, 0),
        0,
      ),
      ...(log.length > shown.length ? { omittedSessions: log.length - shown.length } : {}),
      sessions: shown.map((s) => {
        const l = labels.get(s.sessionId);
        const at = realStartTime(s);
        return {
          // sessionId 是这里最要紧的一个字段：没有它模型**没有任何办法**指认
          // 某一次训练，「往 9-26 第二次训练里加一组」这种要求就只能靠新建一次
          // 来交差（2026-10-14 真机上就是这么失败的）。append_to_session 靠它定位
          sessionId: s.sessionId,
          date: s.date,
          // 当天第几次，1 起。用户嘴里说的「第二次」就是它
          which: l?.which ?? 1,
          label: l?.label ?? (s.title || '训练'),
          ...(at !== null ? { startTime: formatTime(at) } : {}),
          title: s.title,
          // 逐组。**不要在这里做任何「取代表」的合并** —— 见文件头
          exercises: s.exercises.map((e) => ({
            id: e.exerciseId,
            name: e.name,
            sets: e.sets
              .filter((x) => includeWarmup || !x.isWarmup)
              .map((x) => ({
                no: x.setIndex,
                weightKg: x.weightKg,
                reps: x.reps,
                rir: x.rir,
                isWarmup: x.isWarmup,
                ...(x.durationSec !== null ? { durationSec: x.durationSec } : {}),
              })),
          })),
        };
      }),
    },
    label: `${exercise ? exercise.name : '训练'} ${rangeLabel(w)}`,
  };
}

/** 动作名没解析出来时，把候选原样交给模型 —— 这是它的下一步输入，不是错误 */
function refMatchFailure(m: ExerciseMatch & { ok: false }): ToolOutcome {
  return {
    payload: {
      error: m.error,
      ...(m.candidates.length > 0 ? { candidates: m.candidates } : {}),
    },
    label: '动作名对不上',
    ok: false,
  };
}

async function toolGetExerciseHistory(args: Args): Promise<ToolOutcome> {
  const nameArg = readString(args, 'exercise');
  if (nameArg === null) throw new Error('必须给 exercise（动作名或动作 id）');

  const m = await matchExercise(nameArg);
  if (!m.ok) return refMatchFailure(m);
  const ex = m.exercise;

  const all = await getExerciseHistory(ex.id);
  // PR 一律按**全部历史**算，不受查询窗口影响 —— 问「我的 PR 多少」时
  // 用户要的是历史最好成绩，不是这段时间里的最好成绩
  const pr = computeRecord(all);

  const fromRaw = readDate(args, 'from');
  const toRaw = readDate(args, 'to');
  if (fromRaw === 'bad' || toRaw === 'bad') throw new Error(`日期格式不对，要 ${DATE_DESC}`);
  const fromMs = fromRaw ? fromRaw.getTime() : Number.NEGATIVE_INFINITY;
  const toMs = toRaw ? addDays(toRaw, 1).getTime() : Number.POSITIVE_INFINITY;
  if (fromMs >= toMs) throw new Error('起始日期必须早于结束日期');

  const inRange = all.filter((s) => s.completedAt >= fromMs && s.completedAt < toMs);
  const shown = inRange.slice(0, MAX_HISTORY_SETS);

  return {
    payload: {
      exercise: { id: ex.id, name: ex.name, muscleGroup: MUSCLE_GROUP_LABEL[ex.muscleGroup] },
      from: fromRaw ? toDateStr(fromRaw) : null,
      to: toRaw ? toDateStr(toRaw) : null,
      totalSets: all.length,
      setsInRange: inRange.length,
      ...(inRange.length > shown.length ? { omittedSets: inRange.length - shown.length } : {}),
      // 按时间升序，方便模型看进展
      sets: shown.map((s) => ({
        date: toDateStr(new Date(s.completedAt)),
        weightKg: s.weightKg,
        reps: s.reps,
        rir: s.rir ?? null,
        isWarmup: s.isWarmup,
      })),
      record: {
        maxWeightKg: pr.maxWeight > 0 ? pr.maxWeight : null,
        maxWeightReps: pr.maxWeightSet?.reps ?? null,
        maxWeightDate: pr.maxWeightSet ? toDateStr(new Date(pr.maxWeightSet.completedAt)) : null,
        bestE1RM: pr.bestE1RM === null ? null : roundTo(pr.bestE1RM),
        bestByReps: pr.bestByReps,
      },
    },
    label: `${ex.name} 历史`,
  };
}

async function toolGetTrainingStats(args: Args): Promise<ToolOutcome> {
  const w = readWindow(args);
  if ('error' in w) throw new Error(w.error);

  const st = await getTrainingStatsInRange(w.from, w.to);

  return {
    payload: {
      from: w.fromStr,
      to: w.toStr,
      days: st.days,
      sessionCount: st.time.sessionCount,
      avgSessionMinutes: st.time.avgMs === null ? null : Math.round(st.time.avgMs / 60_000),
      totalSets: st.load.setCount,
      /** 原始容量 Σ 重量×次数，不含兼练加权。和记录页的「总容量」同一个口径 */
      tonnageKg: Math.round(st.load.tonnage),
      byMuscle: st.load.byMuscle
        .filter((m) => m.sets > 0)
        .map((m) => ({
          muscle: MUSCLE_GROUP_LABEL[m.muscle],
          /** 把它当主肌群练的组数，整数。答「这个部位练了几组」用这个 */
          primarySets: m.primarySets,
          /**
           * 加权组数：主肌群 1、兼练 0.5，所以会带小数。
           * 它**大于** primarySets（硬拉会把腿带上），答「练到了哪些部位」用这个
           */
          sets: roundTo(m.sets, 1),
          weeklySets: st.load.weeks > 0 ? roundTo(m.sets / st.load.weeks, 1) : null,
          share: st.load.totalSets > 0 ? Math.round((m.sets / st.load.totalSets) * 100) : 0,
        })),
      // 各肌群「每周多少组」是判断练得够不够的主要依据，参考区间一并给出
      weeklySetBand: { low: 10, high: 20, note: '这是常见的每肌群每周组数参考区间' },
      weeks: st.weeks.map((b) => ({
        weekStart: toDateStr(b.weekStart),
        sessionCount: st.sessionsByWeek[b.weekKey] ?? 0,
        setCount: b.setCount,
        volumeKg: Math.round(b.volume),
      })),
      unattributedSets: st.load.unattributedSets,
    },
    label: `训练量 ${rangeLabel(w)}`,
  };
}

async function toolGetBodyMetrics(args: Args): Promise<ToolOutcome> {
  const fromRaw = readDate(args, 'from');
  const toRaw = readDate(args, 'to');
  if (fromRaw === 'bad' || toRaw === 'bad') throw new Error(`日期格式不对，要 ${DATE_DESC}`);
  const limitArg = args['limit'];
  const limit =
    typeof limitArg === 'number' && Number.isFinite(limitArg)
      ? Math.min(Math.max(Math.floor(limitArg), 1), MAX_METRICS)
      : 30;

  const all = await listBodyMetrics();
  const fromStr = fromRaw ? toDateStr(fromRaw) : null;
  const toStr = toRaw ? toDateStr(toRaw) : null;
  const filtered = all.filter(
    (m) => (fromStr === null || m.date >= fromStr) && (toStr === null || m.date <= toStr),
  );
  const shown = filtered.slice(-limit);
  const trend = weightTrend(all);

  // 资料与皮褶估算。年龄永远由生日现算，和界面同一个口径
  const settings = await getSettings();
  const sex = settings.sex ?? null;
  const ageYears = settings.birthday ? ageOn(settings.birthday, new Date()) : null;
  const [types, allMeasures] = await Promise.all([listMeasureTypes(true), listMeasures()]);
  const caliperMatch = resolveCaliper(types, { sex, caliperTypeId: settings.caliperTypeId });
  let caliper: Args | null = null;
  if (caliperMatch && sex && ageYears !== null) {
    const rows = allMeasures
      .filter((m) => m.typeId === caliperMatch.type.id)
      .sort((a, b) => a.date.localeCompare(b.date));
    for (let i = rows.length - 1; i >= 0 && caliper === null; i -= 1) {
      const row = rows[i];
      if (!row) continue;
      const values = caliperMatch.keys.map((k) => row.values[k]);
      if (values.some((v) => typeof v !== 'number' || !(v > 0))) continue;
      const pct = caliperBodyFat(
        [values[0] as number, values[1] as number, values[2] as number],
        ageYears,
        sex,
      );
      if (pct === null) continue;
      caliper = {
        date: row.date,
        typeLabel: caliperMatch.type.label,
        unit: caliperMatch.type.unit,
        sites: Object.fromEntries(
          caliperMatch.keys.map((k, idx) => [
            CALIPER_SITES[caliperMatch.matchedSex].labels[idx] ?? k,
            values[idx],
          ]),
        ),
        bodyFatPct: roundTo(pct, 1),
        method: CALIPER_METHOD,
        note: '皮褶估算值，和手输/体脂秤的体脂率是两个来源，不要混为一谈',
      };
    }
  }

  return {
    payload: {
      from: fromStr,
      to: toStr,
      count: filtered.length,
      ...(filtered.length > shown.length ? { omitted: filtered.length - shown.length } : {}),
      profile: {
        ageYears,
        sex: sex === null ? null : SEX_LABEL[sex],
        note: '年龄由出生日期现算。资料缺失时在 App 的「设置 › 个人」里填',
      },
      caliper,
      trend: {
        latestWeightKg: trend.latest?.weightKg ?? null,
        latestDate: trend.latest?.date ?? null,
        delta7Kg: trend.delta7 === undefined ? null : roundTo(trend.delta7),
        delta28Kg: trend.delta28 === undefined ? null : roundTo(trend.delta28),
        perWeekKg: trend.perWeek === undefined ? null : roundTo(trend.perWeek, 2),
      },
      records: shown.map((m) => ({
        date: m.date,
        weightKg: m.weightKg ?? null,
        bodyFatPct: m.bodyFatPct ?? null,
        heightCm: m.heightCm ?? null,
        note: m.note ?? null,
      })),
    },
    label: '体重与体脂',
  };
}

function measureTypeBrief(t: MeasureType, lastDate: DateStr | null): Args {
  return {
    id: t.id,
    label: t.label,
    unit: t.unit,
    decimals: t.decimals,
    category: t.category,
    isTracked: t.isTracked,
    isArchived: t.isArchived,
    // 分项：血压的收缩压/舒张压、握力的左右手。单值指标只有一个分项
    components: t.components.map((c) => ({ key: c.key, label: c.label })),
    lastDate,
    // 自动计算的指标：值是算出来的，没有自己的记录
    ...(t.derived
      ? {
          derived: {
            agg: t.derived.agg,
            aggLabel: DERIVED_AGG_LABEL[t.derived.agg],
            sourceTypeId: t.derived.sourceTypeId,
          },
        }
      : {}),
  };
}

/**
 * 指标名（或 id）→ MeasureType。
 *
 * 抽成函数是为了让 `upsert_measure` 和 `get_measurements` 用**同一套口径** ——
 * 读得到的那一个，写也必须写得到；两处各写一遍迟早在「同名两个指标」上分叉。
 *
 * 「多个命中」返回 undefined 而不是随手挑一个：写错指标的后果不可逆，
 * 宁可让模型带着候选再问一次。
 */
function pickMeasureType(query: string, types: MeasureType[]): MeasureType | undefined {
  const byId = types.find((t) => t.id === query);
  if (byId) return byId;
  const ql = query.toLowerCase();
  const eq = types.filter((t) => t.label.trim().toLowerCase() === ql);
  if (eq.length === 1) return eq[0];
  const hits = types.filter((t) => t.label.toLowerCase().includes(ql));
  return eq.length > 1 || hits.length !== 1 ? undefined : hits[0];
}

async function toolGetMeasurements(args: Args): Promise<ToolOutcome> {
  const metricArg = readString(args, 'metric');
  const [types, all] = await Promise.all([listMeasureTypes(true), listMeasures()]);

  const lastDateOf = new Map<ID, DateStr>();
  for (const m of all) lastDateOf.set(m.typeId, m.date);

  // 没指名指标时先给清单：清单短、够模型挑一个，再带着 id 回来要数值
  if (metricArg === null) {
    return {
      payload: {
        count: types.length,
        note: '要具体数值时，带 metric 参数再调一次（可以填 id 或名字）',
        types: types.map((t) => measureTypeBrief(t, lastDateOf.get(t.id) ?? null)),
      },
      label: '指标清单',
    };
  }

  const ql = metricArg.toLowerCase();
  const eq = types.filter((t) => t.label.trim().toLowerCase() === ql);
  const hits = types.filter((t) => t.label.toLowerCase().includes(ql));
  const picked = pickMeasureType(metricArg, types);

  if (!picked) {
    return {
      payload: {
        error:
          (eq.length > 1 || hits.length > 1
            ? `「${metricArg}」匹配到多个指标，挑一个用它的 id 重试`
            : `库里没有叫做「${metricArg}」的指标`) + '。不带 metric 参数可以看完整清单',
        candidates: (eq.length > 1 ? eq : hits).slice(0, 20).map((t) => ({ id: t.id, label: t.label })),
      },
      label: '指标对不上',
      ok: false,
    };
  }

  // 自动计算的指标没有自己的记录，给模型「现算出来的当前值」，别让它对着
  // 一张空 records 表得出「一次都没记过」的结论
  if (picked.derived) {
    const source = types.find((t) => t.id === picked.derived!.sourceTypeId);
    const computed = computeDerived(picked, all);
    const nameOf = (label: string) => label.trim() || picked.label;
    return {
      payload: {
        type: measureTypeBrief(picked, computed.latestDate),
        definition: describeDerived(picked, source),
        values: Object.fromEntries(
          picked.components.map((c) => [nameOf(c.label), computed.values[c.key] ?? null]),
        ),
        dates: Object.fromEntries(
          picked.components.map((c) => [nameOf(c.label), computed.dates[c.key] ?? null]),
        ),
        sourceRecordCount: computed.sourceCount,
        latestSourceDate: computed.latestDate,
        note: '这是自动算出来的当前值，由来源指标的全部历史现算，不是一条可以手输的记录',
      },
      label: `自动指标 ${picked.label}`,
    };
  }

  const fromRaw = readDate(args, 'from');
  const toRaw = readDate(args, 'to');
  if (fromRaw === 'bad' || toRaw === 'bad') throw new Error(`日期格式不对，要 ${DATE_DESC}`);
  const limitArg = args['limit'];
  const limit =
    typeof limitArg === 'number' && Number.isFinite(limitArg)
      ? Math.min(Math.max(Math.floor(limitArg), 1), MAX_MEASURE_ROWS)
      : 30;

  const fromStr = fromRaw ? toDateStr(fromRaw) : null;
  const toStr = toRaw ? toDateStr(toRaw) : null;
  const rows = all
    .filter(
      (m) =>
        m.typeId === picked.id &&
        (fromStr === null || m.date >= fromStr) &&
        (toStr === null || m.date <= toStr),
    )
    .sort((a, b) => a.date.localeCompare(b.date));
  const shown = rows.slice(-limit);

  return {
    payload: {
      type: measureTypeBrief(picked, lastDateOf.get(picked.id) ?? null),
      from: fromStr,
      to: toStr,
      count: rows.length,
      ...(rows.length > shown.length ? { omitted: rows.length - shown.length } : {}),
      records: shown.map((m) => ({
        date: m.date,
        // 按分项打平成 { 收缩压: 120, 舒张压: 80 }，别给模型一串没有名字的数字
        values: Object.fromEntries(
          picked.components.map((c) => [c.label, m.values[c.key] ?? null]),
        ),
      })),
    },
    label: `指标 ${picked.label}`,
  };
}

async function toolGetGoals(): Promise<ToolOutcome> {
  // 复用 getAIContextSnapshot：`current` 的算法只该有一处，
  // 各写一遍必然出现「状态卡说还差 5kg、工具说还差 3kg」
  const snap = await getAIContextSnapshot();

  return {
    payload: {
      today: todayStr(),
      count: snap.goals.length,
      goals: snap.goals.map((g) => ({
        title: g.title,
        metric: g.metric,
        metricLabel: GOAL_METRIC_LABEL[g.metric],
        unit: GOAL_METRIC_UNIT[g.metric],
        current: g.current === null ? null : roundTo(g.current),
        target: g.target,
        direction: g.direction === 'increase' ? '往上' : '往下',
        startDate: g.startDate,
        targetDate: g.targetDate,
        // 四态用同一个口径：锁存过的达成不会因为当前值回弹而变回「进行中」
        status:
          g.status === 'abandoned'
            ? '已放弃'
            : g.status === 'achieved'
              ? '已达成'
              : g.achieved
                ? '已达标（待收进成就）'
                : '进行中',
        achieved: g.achieved,
        achievedAt: g.achievedAt,
        closedAt: g.closedAt === null ? null : toDateStr(new Date(g.closedAt)),
        review: g.review,
        gap:
          g.achieved
            ? 0
            : g.current === null
              ? null
              : roundTo(Math.abs(g.target - g.current)),
      })),
    },
    label: '当前目标',
  };
}

const PLAN_STATUS_LABEL: Record<WorkoutPlan['status'], string> = {
  template: '模板',
  planned: '待执行',
  done: '已用过',
};

async function toolGetTrainingPlans(args: Args): Promise<ToolOutcome> {
  const includeDone = readBool(args, 'includeDone', false);
  const [plans, exercises] = await Promise.all([
    listWorkoutPlans(includeDone),
    listExercises(true),
  ]);
  const nameOf = new Map(exercises.map((e) => [e.id, e.name]));

  return {
    payload: {
      today: todayStr(),
      count: plans.length,
      plans: plans.map((p) => ({
        id: p.id,
        title: p.title,
        status: PLAN_STATUS_LABEL[p.status],
        kind: p.status === 'template' ? 'template' : 'planned',
        role: p.role === 'warmup' ? '热身' : '正式',
        scheduledFor: p.scheduledFor,
        notes: p.notes ?? null,
        items: p.items.map((it) => ({
          exerciseId: it.exerciseId,
          // 用动作库的当前名字；动作改名后计划里的快照可能已经旧了
          exercise: nameOf.get(it.exerciseId) ?? it.exerciseName,
          // 逐组目标；旧计划为 null，模型可以退回下面的标量
          sets: it.targets ?? null,
          targetSets: it.targetSets ?? null,
          targetReps: it.targetReps ?? null,
          targetWeightKg: it.targetWeightKg ?? null,
          targetRir: it.targetRir ?? null,
          note: it.note ?? null,
        })),
      })),
    },
    label: `训练计划 ${plans.length} 份`,
  };
}

// ─────────────────────────────────────────────────────────
// 写工具：先 plan，用户确认之后才 apply
// ─────────────────────────────────────────────────────────

/** 确认卡上的一行。有 `from` 就渲染成「旧 → 新」 */
export interface WriteRow {
  label: string;
  value: string;
  from?: string;
}

/**
 * 一次待确认的写入。
 *
 * `apply` 是 **plan 跑完之后留下的闭包**，捕获了那次解析出来的 id 与规范化后的值。
 * 这一点是刻意的：卡上显示的东西和真正写进去的东西出自同一次解析，
 * 结构上不可能对不上。也正因为没有第二个入口，一次写入只可能来自
 * `prepareWrite` 交出来的这个闭包 —— 而调用方只在用户点过确认之后才调它。
 */
export interface WriteIntent {
  tool: string;
  /** 确认卡标题 */
  title: string;
  /** 活动行 + 落库记录里的那一行中文 */
  label: string;
  rows: WriteRow[];
  /** 需要额外提醒的后果，比如「这一天已有一次训练」 */
  warning?: string;
  note?: string;
  apply: () => Promise<ToolOutcome>;
}

/**
 * `prepareWrite` 的两种产出。
 *
 * `plain` = **不需要打扰用户**，这条结果直接回给模型：要么是参数不合法
 * （模型自己能改），要么是「本来就已经是这样了」这种无事发生的回答。
 * 只有 `confirm` 才会在界面上弹卡。
 */
export type PrepareResult =
  | { kind: 'plain'; result: ToolCallResult }
  | { kind: 'confirm'; intent: WriteIntent };

/** 参数不合法 / 无事可做：不弹卡，直接交给模型 */
function plain(name: string, label: string, payload: Args, ok = false): PrepareResult {
  return { kind: 'plain', result: { name, ok, label, json: encodeToolResult(payload) } };
}

/** 把一次动作解析的失败原样交给模型 —— 和读工具的 refMatchFailure 同一套话 */
function matchReject(name: string, label: string, m: ExerciseMatch & { ok: false }): PrepareResult {
  return plain(name, label, {
    error: m.error,
    ...(m.candidates.length > 0 ? { candidates: m.candidates } : {}),
  });
}

/** 表里没写的字段**忽略但不静默**：静默忽略正是「说改了其实没改」的来源 */
function extraFields(args: Args, allowed: string[]): string[] {
  return Object.keys(args).filter((k) => !allowed.includes(k));
}

function ignoredNote(fields: string[]): string {
  return `已忽略不支持的字段：${fields.join('、')}`;
}

function briefExercise(e: Exercise): Args {
  return {
    id: e.id,
    name: e.name,
    nameEn: e.nameEn ?? null,
    muscleGroup: MUSCLE_GROUP_LABEL[e.muscleGroup],
    muscleGroupKey: e.muscleGroup,
    secondaryMuscles: (e.secondaryMuscles ?? []).map((m) => MUSCLE_GROUP_LABEL[m]),
    equipment: EQUIPMENT_LABEL[e.equipment],
    metricType: METRIC_TYPE_LABEL[e.metricType],
    isArchived: e.isArchived,
    notes: e.notes ?? null,
  };
}

// —— 参数读取（写工具专用） ——

/** 枚举参数：没给 → null；给了但不认识 → 'bad' */
function readEnum<T extends string>(args: Args, key: string, allowed: readonly T[]): T | null | 'bad' {
  const raw = readString(args, key);
  if (raw === null) return null;
  return (allowed as readonly string[]).includes(raw) ? (raw as T) : 'bad';
}

/** 数值参数：没给 → null；给了但不是有限数 → 'bad' */
function readNumber(args: Args, key: string): number | null | 'bad' {
  const v = args[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) return 'bad';
  return v;
}

/**
 * 文本参数：没给 → `{given:false}`；给了空串 → `{given:true, value:null}`（清空）；
 * 给了内容 → 去掉两头的空格。
 */
function readText(args: Args, key: string): { given: boolean; value: string | null } {
  const v = args[key];
  if (v === undefined || v === null || typeof v !== 'string') return { given: false, value: null };
  const t = v.trim();
  return { given: true, value: t === '' ? null : t };
}

/** 必填日期。合法时返回 Date，不合法时返回一句给模型看的中文 */
function readDateOrError(args: Args, key: string): Date | string {
  if (readString(args, key) === null) return `必须给 ${key}（${DATE_DESC}）`;
  const d = readDate(args, key);
  if (d === 'bad' || d === null) return `日期格式不对，要 ${DATE_DESC}`;
  return d;
}

/** 补录不能往将来写 —— 那是记录，不是计划 */
function futureError(d: Date, what: string): string | null {
  const s = toDateStr(d);
  const today = todayStr();
  return s > today ? `${what}不能是将来（今天是 ${today}）` : null;
}

function rangeError(v: number, lo: number, hi: number, what: string): string | null {
  return v < lo || v > hi ? `${what}要在 ${lo}–${hi} 之间，收到的是 ${v}` : null;
}

/** 肌群数组：去重、去掉主肌群、上限 3 个。返回一句中文表示出错 */
function readMuscleList(args: Args, key: string, primary: MuscleGroup | null): MuscleGroup[] | string {
  const v = args[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return `${key} 要是一个数组`;
  const out: MuscleGroup[] = [];
  for (const item of v) {
    if (typeof item !== 'string' || !(MUSCLE_GROUPS as readonly string[]).includes(item)) {
      return `${key} 里有不认识的值「${String(item)}」。可选：${MUSCLE_GROUPS.join('、')}`;
    }
    const g = item as MuscleGroup;
    if (g === primary || out.includes(g)) continue;
    out.push(g);
  }
  if (out.length > 3) return `${key} 最多 3 个`;
  return out;
}

/**
 * 一组的文字形式：`60kg × 10 次`、`8 次`、`20kg × 60 秒`。
 * 0 的重量不写出来 —— 引体向上写成「0kg × 8 次」会让人以为记错了。
 */
function setText(s: {
  weightKg: number;
  reps: number;
  durationSec: number | null;
  isWarmup: boolean;
}): string {
  const parts: string[] = [];
  if (s.durationSec !== null && s.durationSec > 0) {
    if (s.weightKg > 0) parts.push(`${s.weightKg}kg`);
    parts.push(`${s.durationSec} 秒`);
  } else {
    if (s.weightKg > 0) parts.push(`${s.weightKg}kg`);
    parts.push(`${s.reps} 次`);
  }
  return `${parts.join(' × ')}${s.isWarmup ? '（热身）' : ''}`;
}

// —— 动作库 ——

const CREATE_EXERCISE_FIELDS = [
  'name',
  'nameEn',
  'muscleGroup',
  'equipment',
  'metricType',
  'secondaryMuscles',
  'notes',
];

async function planCreateExercise(args: Args): Promise<PrepareResult> {
  const NAME = 'create_exercise';
  const LABEL = '新增动作';
  const name = readString(args, 'name');
  if (name === null) return plain(NAME, LABEL, { error: '必须给 name（动作名）' });
  if (name.length > 30) return plain(NAME, LABEL, { error: `动作名太长（${name.length} 字），最多 30 字` });

  const muscleGroup = readEnum(args, 'muscleGroup', MUSCLE_GROUPS);
  if (muscleGroup === null) return plain(NAME, LABEL, { error: '必须给 muscleGroup' });
  if (muscleGroup === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的肌群。可选：${MUSCLE_GROUPS.join('、')}` });
  }
  const equipment = readEnum(args, 'equipment', EQUIPMENTS);
  if (equipment === null) return plain(NAME, LABEL, { error: '必须给 equipment' });
  if (equipment === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的器材。可选：${EQUIPMENTS.join('、')}` });
  }
  const metricType = readEnum(args, 'metricType', METRIC_TYPES);
  if (metricType === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的记录方式。可选：${METRIC_TYPES.join('、')}` });
  }
  const secondary = readMuscleList(args, 'secondaryMuscles', muscleGroup);
  if (typeof secondary === 'string') return plain(NAME, LABEL, { error: secondary });

  const nameEn = readString(args, 'nameEn');
  const notes = readString(args, 'notes');
  // 记录方式按「怎么记这一组」定：器材是自重的默认只记次数，不用模型操心
  const mt: MetricType =
    metricType ?? (equipment === 'bodyweight' ? 'reps_only' : 'weight_reps');

  const all = await listExercises(true);
  const dup = all.find((e) => e.name.trim().toLowerCase() === name.toLowerCase());
  if (dup) {
    return plain(NAME, LABEL, {
      error: `已经有一个叫「${dup.name}」的动作${dup.isArchived ? '（已归档）' : ''}`,
      existing: { id: dup.id, name: dup.name, isArchived: dup.isArchived },
      hint: '要用 update_exercise 改它，或者换一个名字',
    });
  }

  const ignored = extraFields(args, CREATE_EXERCISE_FIELDS);
  const rows: WriteRow[] = [
    { label: '名称', value: name },
    ...(nameEn !== null ? [{ label: '英文名', value: nameEn }] : []),
    { label: '主要肌群', value: MUSCLE_GROUP_LABEL[muscleGroup] },
    { label: '器材', value: EQUIPMENT_LABEL[equipment] },
    { label: '记录方式', value: METRIC_TYPE_LABEL[mt] },
    ...(secondary.length > 0
      ? [{ label: '兼练', value: secondary.map((m) => MUSCLE_GROUP_LABEL[m]).join('、') }]
      : []),
    ...(notes !== null ? [{ label: '备注', value: notes }] : []),
  ];

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '新增动作',
      label: `新增动作 ${name}`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        // 卡出现到用户点确认之间，同名动作可能刚被建出来。再查一次，
        // 命中就如实说没写 —— 重复的动作比没写上更麻烦
        const again = (await listExercises(true)).find(
          (e) => e.name.trim().toLowerCase() === name.toLowerCase(),
        );
        if (again) {
          return {
            ok: false,
            label: `新增动作 ${name}`,
            payload: {
              error: `同名动作「${again.name}」已经存在，没有再建一个`,
              existing: { id: again.id, name: again.name },
            },
          };
        }
        const created = await createExercise({
          name,
          muscleGroup,
          equipment,
          metricType: mt,
          ...(nameEn !== null ? { nameEn } : {}),
          ...(secondary.length > 0 ? { secondaryMuscles: secondary } : {}),
          ...(notes !== null ? { notes } : {}),
        });
        return {
          label: `新增动作 ${created.name}`,
          payload: {
            created: briefExercise(created),
            ...(ignored.length > 0 ? { ignored } : {}),
            note_msg: '已经写进动作库',
          },
        };
      },
    },
  };
}

const UPDATE_EXERCISE_FIELDS = [
  'exercise',
  'name',
  'nameEn',
  'muscleGroup',
  'equipment',
  'secondaryMuscles',
  'notes',
  'archived',
];

async function planUpdateExercise(args: Args): Promise<PrepareResult> {
  const NAME = 'update_exercise';
  const LABEL = '改动作';
  const q = readString(args, 'exercise');
  if (q === null) return plain(NAME, LABEL, { error: '必须给 exercise（动作名或动作 id）' });
  const m = await matchExercise(q);
  if (!m.ok) return matchReject(NAME, LABEL, m);
  const ex = m.exercise;

  const nameText = readText(args, 'name');
  if (nameText.given && (nameText.value === null || nameText.value.length > 30)) {
    return plain(NAME, LABEL, { error: '动作名不能为空，也不能超过 30 字' });
  }
  const muscleGroup = readEnum(args, 'muscleGroup', MUSCLE_GROUPS);
  if (muscleGroup === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的肌群。可选：${MUSCLE_GROUPS.join('、')}` });
  }
  const equipment = readEnum(args, 'equipment', EQUIPMENTS);
  if (equipment === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的器材。可选：${EQUIPMENTS.join('、')}` });
  }
  const archived = args['archived'];
  if (archived !== undefined && typeof archived !== 'boolean') {
    return plain(NAME, LABEL, { error: 'archived 要填 true 或 false' });
  }

  // 只有模型**明确给了**这几个字段才算要改；没给的一律不动。
  // 这一层白名单是必须的：repo 的 updateExercise 会把 patch 原样写进去，
  // 透传 args 就等于把 metricType / isSeed / deletedAt 也交给了模型
  const patch: Partial<Exercise> = {};
  const rows: WriteRow[] = [];

  if (nameText.given && nameText.value !== null) {
    const clash = (await listExercises(true)).find(
      (e) => e.id !== ex.id && e.name.trim().toLowerCase() === nameText.value!.toLowerCase(),
    );
    if (clash) {
      return plain(NAME, LABEL, {
        error: `已经有一个别的动作叫「${clash.name}」`,
        existing: { id: clash.id, name: clash.name },
        hint: '换一个名字，或者用 update_exercise 去改那一个',
      });
    }
    patch.name = nameText.value;
    rows.push({ label: '名称', from: ex.name, value: nameText.value });
  }

  const nameEnText = readText(args, 'nameEn');
  if (nameEnText.given) {
    patch.nameEn = nameEnText.value ?? undefined;
    rows.push({
      label: '英文名',
      ...(ex.nameEn ? { from: ex.nameEn } : {}),
      value: nameEnText.value ?? '清空',
    });
  }

  if (muscleGroup !== null && muscleGroup !== ex.muscleGroup) {
    patch.muscleGroup = muscleGroup;
    rows.push({
      label: '主要肌群',
      from: MUSCLE_GROUP_LABEL[ex.muscleGroup],
      value: MUSCLE_GROUP_LABEL[muscleGroup],
    });
  }

  if (equipment !== null && equipment !== ex.equipment) {
    patch.equipment = equipment;
    rows.push({ label: '器材', from: EQUIPMENT_LABEL[ex.equipment], value: EQUIPMENT_LABEL[equipment] });
  }

  const secondaryGiven = args['secondaryMuscles'] !== undefined && args['secondaryMuscles'] !== null;
  if (secondaryGiven) {
    const secondary = readMuscleList(args, 'secondaryMuscles', muscleGroup ?? ex.muscleGroup);
    if (typeof secondary === 'string') return plain(NAME, LABEL, { error: secondary });
    patch.secondaryMuscles = secondary;
    const label = secondary.map((x) => MUSCLE_GROUP_LABEL[x]).join('、');
    rows.push({
      label: '兼练',
      ...(ex.secondaryMuscles && ex.secondaryMuscles.length > 0
        ? { from: ex.secondaryMuscles.map((x) => MUSCLE_GROUP_LABEL[x]).join('、') }
        : {}),
      value: label === '' ? '清空' : label,
    });
  }

  const notesText = readText(args, 'notes');
  if (notesText.given) {
    patch.notes = notesText.value ?? undefined;
    rows.push({
      label: '备注',
      ...(ex.notes ? { from: ex.notes } : {}),
      value: notesText.value ?? '清空',
    });
  }

  if (typeof archived === 'boolean' && archived !== ex.isArchived) {
    patch.isArchived = archived;
    rows.push({
      label: '归档',
      from: ex.isArchived ? '已归档' : '在用',
      value: archived ? '归档（历史记录保留，可随时取消）' : '取消归档',
    });
  }

  if (rows.length === 0) {
    return plain(NAME, LABEL, {
      error: '没有要改的字段。要归档就传 archived:true / false',
      current: briefExercise(ex),
    });
  }

  const ignored = extraFields(args, UPDATE_EXERCISE_FIELDS);
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '修改动作',
      label: `修改动作 ${ex.name}`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        const cur = await getExerciseById(ex.id);
        if (!cur) {
          return { ok: false, label: `修改动作 ${ex.name}`, payload: { error: '这个动作已经不在了' } };
        }
        await updateExercise(ex.id, patch);
        const after = await getExerciseById(ex.id);
        return {
          label: `修改动作 ${after?.name ?? ex.name}`,
          payload: {
            updated: after ? briefExercise(after) : null,
            changed: Object.keys(patch),
            // 被忽略的字段也要出现在**工具结果**里，而不只是卡片上：
            // 模型看到「我说要改 metricType，结果 changed 里没有它」，才会去解释
            ...(ignored.length > 0 ? { ignored } : {}),
            note_msg: '已经写进动作库',
          },
        };
      },
    },
  };
}

/** 按 id 重新读一次动作（含归档、排除已删）。写完之后回读用它 */
async function getExerciseById(id: ID): Promise<Exercise | undefined> {
  return (await listExercises(true)).find((e) => e.id === id);
}

// —— 训练 ——

const LOG_WORKOUT_FIELDS = ['date', 'title', 'notes', 'exercises'];

interface PlannedExercise {
  exercise: Exercise;
  sets: LogWorkoutSetInput[];
  texts: string[];
}

/**
 * 读 `exercises` 参数、逐组按动作的记录方式校验。`log_workout` 和
 * `append_to_session` 走**同一段**代码 —— 两处各写一遍迟早会校验出两个结果，
 * 而「同一个动作在一个工具里允许、在另一个里被拒」是最难查的那种不一致。
 *
 * 返回一条**已经 reject 好**的 `PrepareResult`（参数不合法，直接交给模型改），
 * 或者解析结果本身。
 */
async function readExercisePayload(
  name: string,
  label: string,
  raw: unknown,
): Promise<PrepareResult | { planned: PlannedExercise[]; total: number }> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return plain(name, label, { error: '必须给 exercises，至少一个动作' });
  }
  if (raw.length > 20) return plain(name, label, { error: '一次最多 20 个动作' });

  const all = await listExercises(true);
  const planned: PlannedExercise[] = [];
  let total = 0;

  for (const rawItem of raw) {
    if (rawItem === null || typeof rawItem !== 'object') {
      return plain(name, label, { error: 'exercises 的每一项都要是一个对象：{exercise, sets}' });
    }
    const item = rawItem as Args;
    const q = readString(item, 'exercise');
    if (q === null) return plain(name, label, { error: '每个动作都要给 exercise（动作名或 id）' });

    const m = resolveExercise(q, all);
    if (!m.ok) return matchReject(name, `${label}：动作名对不上`, m);
    const ex = m.exercise;

    const rawSets = item['sets'];
    if (!Array.isArray(rawSets) || rawSets.length === 0) {
      return plain(name, label, { error: `「${ex.name}」一组都没有，sets 至少给一组` });
    }
    if (rawSets.length > 30) return plain(name, label, { error: `「${ex.name}」最多 30 组` });

    const sets: LogWorkoutSetInput[] = [];
    const texts: string[] = [];
    for (const [i, rs] of rawSets.entries()) {
      if (rs === null || typeof rs !== 'object') {
        return plain(name, label, { error: `「${ex.name}」第 ${i + 1} 组要是一个对象` });
      }
      const s = rs as Args;
      const v = validateSet(ex, s, i + 1);
      if (typeof v === 'string') return plain(name, label, { error: v });
      sets.push(v.entry);
      texts.push(setText({
        weightKg: v.entry.weightKg,
        reps: v.entry.reps,
        durationSec: v.entry.durationSec ?? null,
        isWarmup: v.entry.isWarmup ?? false,
      }));
    }
    total += sets.length;
    planned.push({ exercise: ex, sets, texts });
  }

  if (total > 200) return plain(name, label, { error: `一次最多 200 组，这次有 ${total} 组` });
  return { planned, total };
}

async function planLogWorkout(args: Args): Promise<PrepareResult> {
  const NAME = 'log_workout';
  const LABEL = '补录训练';
  const d = readDateOrError(args, 'date');
  if (typeof d === 'string') return plain(NAME, LABEL, { error: d });
  const fut = futureError(d, '训练的日期');
  if (fut !== null) return plain(NAME, LABEL, { error: fut });
  const date = toDateStr(d);

  // 逐组校验和 append_to_session 共用（见 readExercisePayload）
  const parsed = await readExercisePayload(NAME, LABEL, args['exercises']);
  // PrepareResult 一定带 kind，成功的那份不带 —— 这是两者的判别式
  if ('kind' in parsed) return parsed;
  const { planned, total } = parsed;

  // 那天已经练过：不拦，但要在卡上说清楚这会**多出一次**训练而不是并进去。
  // 按 startedAt 算哪天（同 getWorkoutLogInRange），别用 endedAt
  const sameDay = (await listSessions()).filter(
    (s) => toDateStr(new Date(s.startedAt)) === date,
  );

  const title = readString(args, 'title');
  const notes = readString(args, 'notes');
  const ignored = extraFields(args, LOG_WORKOUT_FIELDS);
  const rows: WriteRow[] = [
    { label: '日期', value: date },
    ...(title !== null ? [{ label: '标题', value: title }] : []),
    ...planned.map((p) => ({ label: p.exercise.name, value: p.texts.join('、') })),
    { label: '合计', value: `${planned.length} 个动作 · ${total} 组` },
  ];
  const warning =
    sameDay.length > 0
      ? `这一天已经有 ${sameDay.length} 次训练了。这条会作为**新的一次**记录，不会并进去`
      : ignored.length > 0
        ? ignoredNote(ignored)
        : undefined;

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: `补录 ${md(date)} 的训练`,
      label: `补录 ${md(date)} 的训练 · ${planned.length} 个动作 ${total} 组`,
      rows,
      ...(warning !== undefined ? { warning } : {}),
      apply: async () => {
        const r = await logWorkout({
          date,
          ...(title !== null ? { title } : {}),
          ...(notes !== null ? { notes } : {}),
          exercises: planned.map((p) => ({ exerciseId: p.exercise.id, sets: p.sets })),
        });
        // 回读一遍：卡上说的是「要写什么」，这里说的是「真写进去了什么」
        const log = await getWorkoutLogInRange(d.getTime(), addDays(d, 1).getTime(), undefined);
        const written = log.find((x) => x.sessionId === r.sessionId);
        return {
          label: `补录 ${md(date)} 的训练`,
          payload: {
            sessionId: r.sessionId,
            date,
            exerciseCount: r.exerciseCount,
            setCount: r.setCount,
            written: (written?.exercises ?? []).map((e) => ({
              name: e.name,
              sets: e.sets.map((x) => ({ no: x.setIndex, weightKg: x.weightKg, reps: x.reps })),
            })),
            note: '已经写进训练记录',
          },
        };
      },
    },
  };
}

type SessionRow = Awaited<ReturnType<typeof listSessions>>[number];

/**
 * 把 `session`（id 或日期）+ `which` 解析成一次确定的训练。
 *
 * 返回一条 reject、或者解析出的那一次。**解析只做一次**：调用方把它的 id 交给
 * `apply` 闭包，之后绝不再按 `which` 重解析 —— 卡弹出到用户点确认之间可能又新建了
 * 一次同一天的训练，序号会漂，那就写到另一次训练上去了。卡上的标签可以过期，
 * id 不会。
 */
async function resolveAppendTarget(
  args: Args,
  all: SessionRow[],
  labels: Map<ID, SessionLabel>,
): Promise<PrepareResult | { session: SessionRow }> {
  const NAME = 'append_to_session';
  const LABEL = '追加到已有训练';

  const sessionArg = readString(args, 'session');
  if (sessionArg === null) {
    return plain(NAME, LABEL, {
      error: `必须给 session：训练 id，或者那次训练的日期（${DATE_DESC}）`,
    });
  }

  // 先按 id 精确命中。用 getSession 而不是在 all 里找：被丢弃的训练不在
  // listSessions 里，用户在聊天里贴了它的 id 时要能说出「它已经被丢弃了」，
  // 而不是一句含糊的「找不到」
  const byId = await getSession(sessionArg);
  if (byId) return { session: byId };

  const d = readDate(args, 'session');
  if (d === 'bad' || d === null) {
    return plain(NAME, LABEL, {
      error: `找不到这次训练：「${sessionArg}」既不是任何训练的 id，也不是一个日期（日期要 ${DATE_DESC}）。先调 get_workouts 看清那天有哪几次训练`,
    });
  }
  const day = toDateStr(d);
  const sameDay = all
    .filter((s) => labels.get(s.id)?.day === day)
    // 按序号升序交给模型：它读到的第一行就是「第 1 次」，不容易认错
    .sort((a, b) => (labels.get(a.id)?.which ?? 1) - (labels.get(b.id)?.which ?? 1));
  if (sameDay.length === 0) {
    return plain(NAME, LABEL, {
      error: `${day} 这天没有任何训练记录。要新建一次训练请用 log_workout`,
    });
  }
  if (sameDay.length > 1) {
    // 一天练两次时，光给日期是**指认不了的** —— 这正是 2026-10-14 真机上
    // 模型退回「新建一次训练」的那个岔路口。把当天每一次连 which 带 id 一起
    // 交给它，它下一轮就能指名道姓
    const whichRaw = readNumber(args, 'which');
    if (whichRaw === 'bad') {
      return plain(NAME, LABEL, { error: 'which 要是一个数字（当天第几次，1 起）' });
    }
    if (whichRaw === null) {
      return plain(NAME, LABEL, {
        error: `${day} 有 ${sameDay.length} 次训练，请指定 which（1 = 当天最早的那次），或者直接用下面某个 sessionId`,
        sameDay: await daySessionBriefs(sameDay, labels),
      });
    }
    const pick = sameDay.find((s) => (labels.get(s.id)?.which ?? 1) === whichRaw);
    if (!pick) {
      return plain(NAME, LABEL, {
        error: `${day} 只有 ${sameDay.length} 次训练，没有第 ${whichRaw} 次。下面就是那天的全部训练`,
        sameDay: await daySessionBriefs(sameDay, labels),
      });
    }
    return { session: pick };
  }
  const only = sameDay[0]!;
  const whichRaw = readNumber(args, 'which');
  if (whichRaw === 'bad') {
    return plain(NAME, LABEL, { error: 'which 要是一个数字（当天第几次，1 起）' });
  }
  if (whichRaw !== null && whichRaw !== 1) {
    return plain(NAME, LABEL, {
      error: `${day} 只有 1 次训练，没有第 ${whichRaw} 次`,
      sameDay: await daySessionBriefs(sameDay, labels),
    });
  }
  return { session: only };
}

/**
 * 某一天的训练清单，也就是 reject 时交给模型的**下一轮输入**。
 * 带上 `which` 和 `sessionId` 两把钥匙、以及每次练了几个动作几组 ——
 * 用户说「那天第二次」时，模型拿它就能核对自己有没有认错那一次。
 */
async function daySessionBriefs(
  list: SessionRow[],
  labels: Map<ID, SessionLabel>,
): Promise<Args[]> {
  const out: Args[] = [];
  for (const s of list) {
    const l = labels.get(s.id);
    const at = realStartTime(s);
    out.push({
      which: l?.which ?? 1,
      sessionId: s.id,
      label: l?.label ?? (s.title || '训练'),
      ...(at !== null ? { startTime: formatTime(at) } : {}),
      exerciseCount: (await listWorkoutExercises(s.id)).length,
      setCount: (await listSetsBySession(s.id)).length,
    });
  }
  return out;
}

const APPEND_FIELDS = ['session', 'which', 'exercises'];

async function planAppendToSession(args: Args): Promise<PrepareResult> {
  const NAME = 'append_to_session';
  const LABEL = '追加到已有训练';

  // 完整会话表：当天第几次、以及「哪天算哪天」，都从它算（见 sessionLabel 的注释）
  const all = await listSessions();
  const labels = buildSessionLabels(all);

  const found = await resolveAppendTarget(args, all, labels);
  if ('kind' in found) return found;
  const target = found.session;

  const label = labels.get(target.id);
  const targetLabel = label?.label ?? (target.title || '训练');
  const day = label?.day ?? toDateStr(new Date(target.startedAt));
  const which = label?.which ?? 1;
  const dayCount = label?.dayCount ?? 1;
  // 只有当天练了两次以上才报序号 —— 与界面上的写法一致（见 sessionLabel）
  const whichText = dayCount > 1 ? `第 ${which} 次训练` : '的训练';

  // 正在进行的那次走记录界面：往它里面「补录」会把还没练完的顺序搅乱
  if (target.status === 'in_progress') {
    return plain(NAME, LABEL, {
      error: `「${targetLabel}」正在进行中，还没结束。往正在进行的训练里加组要用记录界面，这里只往已经练完的训练里补`,
    });
  }
  if (target.status === 'discarded') {
    return plain(NAME, LABEL, {
      error: `「${targetLabel}」已经被丢弃了，不能往里面追加。要重记这次训练请用 log_workout`,
    });
  }

  const parsed = await readExercisePayload(NAME, LABEL, args['exercises']);
  // PrepareResult 一定带 kind，成功的那份不带 —— 这是两者的判别式
  if ('kind' in parsed) return parsed;
  const { planned, total } = parsed;

  const existingWes = await listWorkoutExercises(target.id);
  const existingSets = await listSetsBySession(target.id);

  // 这次训练里每个动作**已经**有多少组。同一个动作在会话里可能有两个动作块
  // （`addWorkoutExercise` 不查重），取 order 最大的那个 —— 与 repo 的
  // appendToSession 是同一套判断，卡上说「接在哪后面」才是真的接在那里
  const blockOf = new Map<ID, { weId: ID; order: number }>();
  for (const we of existingWes) {
    const cur = blockOf.get(we.exerciseId);
    if (!cur || we.order > cur.order) blockOf.set(we.exerciseId, { weId: we.id, order: we.order });
  }
  const setsIn = new Map<ID, number>();
  for (const s of existingSets) {
    setsIn.set(s.workoutExerciseId, (setsIn.get(s.workoutExerciseId) ?? 0) + 1);
  }

  const at = realStartTime(target);
  const ignored = extraFields(args, APPEND_FIELDS);
  const rows: WriteRow[] = [
    // 先把「就是这一次」摆出来让用户核：时刻只在真有的时候写（AI 补录的会话
    // startedAt === endedAt，那时显示「12:00 开始」是在编造用户从没在过的时刻）
    {
      label: '目标',
      value: `${targetLabel}${at !== null ? ` · ${formatTime(at)} 开始` : ''}`,
    },
    { label: '已有', value: `${existingWes.length} 个动作 · ${existingSets.length} 组` },
    ...planned.map((p) => {
      const b = blockOf.get(p.exercise.id);
      const n = b ? (setsIn.get(b.weId) ?? 0) : 0;
      return {
        label: b
          ? `${p.exercise.name}（接在已有的 ${n} 组后面）`
          : `${p.exercise.name}（这次训练里还没有，新增动作）`,
        value: p.texts.join('、'),
      };
    }),
    { label: '合计', value: `${planned.length} 个动作 · ${total} 组` },
  ];
  const warning =
    dayCount > 1
      ? `这一天有 ${dayCount} 次训练，这次往第 ${which} 次里加。**不会**多出一次训练`
      : ignored.length > 0
        ? ignoredNote(ignored)
        : undefined;

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: `追加到 ${md(day)} ${whichText}`,
      label: `追加到 ${md(day)} ${whichText} · ${planned.length} 个动作 ${total} 组`,
      rows,
      ...(warning !== undefined ? { warning } : {}),
      apply: async () => {
        // 用**解析时定下来的 id**，不按 which 重解析：见 resolveAppendTarget
        const r = await appendToSession({
          sessionId: target.id,
          exercises: planned.map((p) => ({ exerciseId: p.exercise.id, sets: p.sets })),
        });
        // 回读：卡上说的是「要写什么」，这里说的是「真写进去了什么」
        const wes = await listWorkoutExercises(target.id);
        const sets = await listSetsBySession(target.id);
        return {
          label: `追加到 ${md(day)} ${whichText}`,
          payload: {
            sessionId: target.id,
            date: day,
            which,
            addedExercises: r.addedExercises,
            mergedExercises: r.mergedExercises,
            addedSets: r.addedSets,
            // 这次训练**还是那一次**：动作数和组数只会变多，训练次数不变
            sessionExerciseCount: wes.length,
            sessionSetCount: sets.length,
            written: planned.map((p) => ({
              name: p.exercise.name,
              sets: sets
                .filter((s) => s.exerciseId === p.exercise.id)
                .map((s) => ({ no: s.setIndex, weightKg: s.weightKg, reps: s.reps })),
            })),
            note: '已经并进那次训练，没有新建训练',
          },
        };
      },
    },
  };
}

/** 一组训练记录按动作的记录方式校验。返回一条中文错误，或规范化后的那一组 */
function validateSet(
  ex: Exercise,
  s: Args,
  no: number,
): string | { entry: LogWorkoutSetInput } {
  const weight = readNumber(s, 'weightKg');
  const reps = readNumber(s, 'reps');
  const duration = readNumber(s, 'durationSec');
  const rir = readNumber(s, 'rir');
  const warm = s['isWarmup'];
  const where = `「${ex.name}」第 ${no} 组`;
  if (weight === 'bad' || reps === 'bad' || duration === 'bad' || rir === 'bad') {
    return `${where}里的数值不是数字`;
  }
  if (warm !== undefined && typeof warm !== 'boolean') return `${where}的 isWarmup 要填 true 或 false`;
  if (rir !== null) {
    const e = rangeError(rir, 0, 10, `${where}的 rir`);
    if (e !== null) return e;
  }

  /**
   * 给了这个动作**记不了**的字段时报错，不「悄悄按 0 写下去」。
   *
   * 这是本轮的核心风险在写方向上的翻版：用户说「引体向上，负重 20kg 做了 8 个」，
   * 而库里这个动作的记录方式是「仅次数」—— 静默存成 0kg 的话，卡上写着 20kg、
   * 库里是 0，而且没有任何痕迹。宁可拒绝并说清怎么改。
   */
  const cannot = (field: string, v: number | null, hint: string): string | null =>
    v !== null && v !== 0 ? `${where}给了 ${field}，但「${ex.name}」按「${METRIC_TYPE_LABEL[ex.metricType]}」记，${hint}` : null;

  const body = (): Omit<LogWorkoutSetInput, 'weightKg' | 'reps'> => ({
    ...(rir !== null ? { rir } : {}),
    ...(warm === true ? { isWarmup: true } : {}),
  });

  switch (ex.metricType) {
    case 'weight_reps': {
      const bad = cannot('durationSec', duration, '不能记时间。要记时间请先在动作库里改它的记录方式');
      if (bad !== null) return bad;
      if (reps === null) return `${where}要记次数（reps）`;
      if (weight === null) return `${where}要记重量（weightKg），自重的动作请传 0`;
      const err = setRange(where, reps, weight);
      if (err !== null) return err;
      return { entry: { weightKg: weight, reps, ...body() } };
    }
    case 'reps_only': {
      const bad = cannot('weightKg', weight, '不能记重量。要记负重请先在动作库里把它改成「重量 × 次数」');
      if (bad !== null) return bad;
      const bad2 = cannot('durationSec', duration, '不能记时间');
      if (bad2 !== null) return bad2;
      if (reps === null) return `${where}要记次数（reps）`;
      const err = setRange(where, reps, 0);
      if (err !== null) return err;
      return { entry: { weightKg: 0, reps, ...body() } };
    }
    case 'weight_time': {
      const bad = cannot('reps', reps, '不能记次数。要记次数请先在动作库里改它的记录方式');
      if (bad !== null) return bad;
      if (duration === null) return `${where}要记时间（durationSec）`;
      if (weight === null) return `${where}要记重量（weightKg），自重的动作请传 0`;
      const err = rangeError(weight, 0, 1000, `${where}的重量`);
      if (err !== null) return err;
      const de = rangeError(duration, 1, 7200, `${where}的时间（秒）`);
      if (de !== null) return de;
      return { entry: { weightKg: weight, reps: 0, durationSec: duration, ...body() } };
    }
    case 'time': {
      const bad = cannot('weightKg', weight, '不能记重量');
      if (bad !== null) return bad;
      const bad2 = cannot('reps', reps, '不能记次数');
      if (bad2 !== null) return bad2;
      if (duration === null) return `${where}要记时间（durationSec）`;
      const de = rangeError(duration, 1, 7200, `${where}的时间（秒）`);
      if (de !== null) return de;
      return { entry: { weightKg: 0, reps: 0, durationSec: duration, ...body() } };
    }
  }
}

function setRange(where: string, reps: number, weight: number): string | null {
  const re = rangeError(reps, 1, 500, `${where}的次数`);
  if (re !== null) return re;
  return rangeError(weight, 0, 1000, `${where}的重量`);
}

// —— 身体数据 ——

const BODY_METRIC_FIELDS = ['date', 'weightKg', 'bodyFatPct', 'note'];

async function planUpsertBodyMetric(args: Args): Promise<PrepareResult> {
  const NAME = 'upsert_body_metric';
  const LABEL = '补录身体数据';
  const d = readDateOrError(args, 'date');
  if (typeof d === 'string') return plain(NAME, LABEL, { error: d });
  const fut = futureError(d, '记录的日期');
  if (fut !== null) return plain(NAME, LABEL, { error: fut });
  const date = toDateStr(d);

  const weight = readNumber(args, 'weightKg');
  const fat = readNumber(args, 'bodyFatPct');
  if (weight === 'bad' || fat === 'bad') return plain(NAME, LABEL, { error: '体重和体脂率要是数字' });
  const noteText = readText(args, 'note');
  if (weight === null && fat === null && !noteText.given) {
    return plain(NAME, LABEL, { error: '至少要给 weightKg、bodyFatPct、note 里的一个' });
  }
  if (weight !== null) {
    const e = rangeError(weight, 20, 400, '体重（kg）');
    if (e !== null) return plain(NAME, LABEL, { error: e });
  }
  if (fat !== null) {
    const e = rangeError(fat, 1, 75, '体脂率（%）');
    if (e !== null) return plain(NAME, LABEL, { error: e });
  }

  const existing = await getBodyMetricByDate(date);
  const rows: WriteRow[] = [];
  if (weight !== null) {
    rows.push({
      label: '体重',
      ...(typeof existing?.weightKg === 'number' ? { from: `${existing.weightKg} kg` } : {}),
      value: `${weight} kg`,
    });
  }
  if (fat !== null) {
    rows.push({
      label: '体脂率',
      ...(typeof existing?.bodyFatPct === 'number' ? { from: `${existing.bodyFatPct} %` } : {}),
      value: `${fat} %`,
    });
  }
  if (noteText.given) {
    rows.push({
      label: '备注',
      ...(existing?.note ? { from: existing.note } : {}),
      value: noteText.value ?? '清空',
    });
  }
  // 没提到的项会原样保留。这一句是必须的：用户看到「体重 → 70.8」时，
  // 得知道体脂率那一条不会被顺手抹掉
  const kept = existing
    ? [
        typeof existing.weightKg === 'number' && weight === null ? `体重 ${existing.weightKg}kg` : null,
        typeof existing.bodyFatPct === 'number' && fat === null ? `体脂率 ${existing.bodyFatPct}%` : null,
        existing.note && !noteText.given ? '备注' : null,
      ].filter((x): x is string => x !== null)
    : [];

  const ignored = extraFields(args, BODY_METRIC_FIELDS);
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: `记录 ${md(date)} 的身体数据`,
      label: `补录 ${md(date)} 的身体数据`,
      rows,
      ...(existing ? { warning: `这一天已经有一条记录了，会改那一条（一天只留一条）` } : {}),
      ...(kept.length > 0 ? { note: `保持原值：${kept.join('、')}` } : {}),
      apply: async () => {
        const cur = await getBodyMetricByDate(date);
        // 条件展开是必须的：patch 里显式带 `bodyFatPct: undefined` 会把已有的体脂抹掉。
        // 没给的项在这里回填成「当前值」，等于什么都不改
        const patch: Pick<BodyMetric, 'weightKg' | 'bodyFatPct'> & { note?: string } = {
          weightKg: weight ?? cur?.weightKg ?? null,
          bodyFatPct: fat ?? cur?.bodyFatPct ?? null,
          ...(noteText.given ? { note: noteText.value ?? undefined } : {}),
        };
        const saved = await upsertBodyMetric(date, patch);
        return {
          label: `记录 ${md(date)} 的身体数据`,
          payload: {
            date,
            weightKg: typeof saved.weightKg === 'number' ? saved.weightKg : null,
            bodyFatPct: typeof saved.bodyFatPct === 'number' ? saved.bodyFatPct : null,
            note: saved.note ?? null,
            ...(ignored.length > 0 ? { ignored } : {}),
            note_msg: '已经写进身体数据',
          },
        };
      },
    },
  };
}

const MEASURE_FIELDS = ['date', 'metric', 'values'];

async function planUpsertMeasure(args: Args): Promise<PrepareResult> {
  const NAME = 'upsert_measure';
  const LABEL = '补录身体指标';
  const d = readDateOrError(args, 'date');
  if (typeof d === 'string') return plain(NAME, LABEL, { error: d });
  const fut = futureError(d, '记录的日期');
  if (fut !== null) return plain(NAME, LABEL, { error: fut });
  const date = toDateStr(d);

  const metricArg = readString(args, 'metric');
  if (metricArg === null) return plain(NAME, LABEL, { error: '必须给 metric（指标名或 id）' });
  const types = await listMeasureTypes(true);
  const picked = pickMeasureType(metricArg, types);
  if (!picked) {
    const ql = metricArg.toLowerCase();
    const hits = types.filter((t) => t.label.toLowerCase().includes(ql));
    return plain(NAME, LABEL, {
      error:
        (hits.length > 1
          ? `「${metricArg}」匹配到多个指标，挑一个用它的 id 重试`
          : `库里没有叫做「${metricArg}」的指标`) + '。指标要先在指标页建好',
      candidates: hits.slice(0, 20).map((t) => ({ id: t.id, label: t.label })),
    });
  }
  if (picked.derived) {
    const source = types.find((t) => t.id === picked.derived!.sourceTypeId);
    return plain(NAME, LABEL, {
      error: `「${picked.label}」是自动计算的指标（${DERIVED_AGG_LABEL[picked.derived.agg]} · 来自「${source?.label ?? '已删除的指标'}」），不能手动记录`,
      hint: '要记原始读数，去记它的来源指标；要换成手输指标请用 create_measure_type 新建一个',
    });
  }

  const rawValues = args['values'];
  if (!Array.isArray(rawValues) || rawValues.length === 0) {
    return plain(NAME, LABEL, { error: '必须给 values，至少一项' });
  }

  const single = picked.components.length === 1;
  const changes: { key: string; label: string; value: number | null }[] = [];
  for (const raw of rawValues) {
    if (raw === null || typeof raw !== 'object') {
      return plain(NAME, LABEL, { error: 'values 的每一项都要是 {component, value}' });
    }
    const item = raw as Args;
    const comp = readString(item, 'component');
    if (comp === null) return plain(NAME, LABEL, { error: '每一项都要给 component（分项名）' });
    const key = matchComponent(comp, picked, single);
    if (key === null) {
      return plain(NAME, LABEL, {
        error: `「${picked.label}」没有叫做「${comp}」的分项`,
        components: picked.components.map((c) => ({ key: c.key, label: c.label === '' ? 'value' : c.label })),
      });
    }
    if (changes.some((c) => c.key === key)) {
      return plain(NAME, LABEL, { error: `分项「${comp}」给了两次，说不清要哪一个` });
    }
    const raw2 = item['value'];
    if (raw2 !== null && (typeof raw2 !== 'number' || !Number.isFinite(raw2))) {
      return plain(NAME, LABEL, { error: `分项「${comp}」的 value 要是数字` });
    }
    changes.push({
      key,
      label: picked.components.find((c) => c.key === key)?.label || picked.label,
      value: raw2 === null ? null : (raw2 as number),
    });
  }

  const rowsExisting = (await listMeasuresByType(picked.id)).find((m) => m.date === date);
  const merged: Record<string, number | null> = { ...(rowsExisting?.values ?? {}) };
  for (const c of changes) {
    if (c.value === null) delete merged[c.key];
    else merged[c.key] = c.value;
  }
  if (Object.keys(merged).length === 0) {
    // repo 的 upsertMeasure 在「一项都没填」时会把那天的记录**软删除**。
    // 这里永远不该走到那条路
    return plain(NAME, LABEL, {
      error: '这样写等于把那天的记录清空。要清空请在指标页操作',
    });
  }

  const rows: WriteRow[] = picked.components.map((c) => {
    const label = c.label === '' ? picked.label : c.label;
    const before = rowsExisting?.values[c.key];
    const change = changes.find((x) => x.key === c.key);
    if (change === undefined) {
      return {
        label,
        ...(typeof before === 'number' ? { value: `${before}${picked.unit}` } : { value: '（没记）' }),
        ...(typeof before === 'number' ? { from: `${before}${picked.unit}` } : {}),
      };
    }
    if (change.value === null) {
      return {
        label,
        ...(typeof before === 'number' ? { from: `${before}${picked.unit}` } : {}),
        value: '清空',
      };
    }
    return {
      label,
      ...(typeof before === 'number' ? { from: `${before}${picked.unit}` } : {}),
      value: `${change.value}${picked.unit}`,
    };
  });

  const ignored = extraFields(args, MEASURE_FIELDS);
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: `记录 ${md(date)} 的${picked.label}`,
      label: `补录 ${md(date)} ${picked.label}`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        const saved = await upsertMeasure(date, picked.id, merged);
        if (!saved) {
          return { ok: false, label: LABEL, payload: { error: '没能写入（那天的记录被清空了）' } };
        }
        return {
          label: `补录 ${md(date)} ${picked.label}`,
          payload: {
            date,
            metric: { id: picked.id, label: picked.label, unit: picked.unit },
            values: Object.fromEntries(
              picked.components.map((c) => [
                c.label === '' ? picked.label : c.label,
                saved.values[c.key] ?? null,
              ]),
            ),
            note_msg: '已经写进身体指标',
          },
        };
      },
    },
  };
}

/**
 * 分项名 → 分项 key。先按 key 精确匹配，再按 label（不分大小写）。
 *
 * 两条路都要：key 创建后不可变（types.ts 明说），而 label 随时能改；
 * 但模型在 get_measurements 里看到的**只有 label**，只认 key 会大面积失手。
 */
// —— 指标库（定义） ——

const MAX_MEASURE_LABEL = 30;
const MAX_COMPONENT_LABEL = 10;

/**
 * 分项名数组：没给 → null；不合法 → 一句中文。
 * 空数组算不合法 —— 想要单值指标就省掉这个字段，别给个空数组。
 */
function readComponentLabels(args: Args, key: string): string[] | string | null {
  const v = args[key];
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v)) return `${key} 要是一个字符串数组`;
  if (v.length === 0) return `${key} 不能是空数组（单值指标省略这个字段）`;
  if (v.length > MAX_COMPONENTS) return `${key} 最多 ${MAX_COMPONENTS} 个`;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== 'string') return `${key} 里每一项都要是字符串`;
    const t = item.trim();
    if (t === '') return `${key} 里有空的分项名`;
    if (t.length > MAX_COMPONENT_LABEL) {
      return `分项名「${t}」太长，最多 ${MAX_COMPONENT_LABEL} 字`;
    }
    out.push(t);
  }
  return out;
}

/** 小数位：没给 → null；不是 0/1/2 → 'bad' */
function readDecimals(args: Args): number | null | 'bad' {
  const v = readNumber(args, 'decimals');
  if (v === null || v === 'bad') return v;
  return v === 0 || v === 1 || v === 2 ? v : 'bad';
}

const CREATE_MEASURE_TYPE_FIELDS = [
  'label',
  'unit',
  'category',
  'decimals',
  'components',
  'tracked',
];

async function planCreateMeasureType(args: Args): Promise<PrepareResult> {
  const NAME = 'create_measure_type';
  const LABEL = '新增指标';
  const labelText = readText(args, 'label');
  if (!labelText.given || labelText.value === null) {
    return plain(NAME, LABEL, { error: '必须给 label（指标名）' });
  }
  const label = labelText.value;
  if (label.length > MAX_MEASURE_LABEL) {
    return plain(NAME, LABEL, { error: `指标名太长（${label.length} 字），最多 ${MAX_MEASURE_LABEL} 字` });
  }

  const unit = readText(args, 'unit').value ?? '';
  const category = readEnum(args, 'category', MEASURE_CATEGORIES);
  if (category === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的分类。可选：${MEASURE_CATEGORIES.join('、')}` });
  }
  const decimals = readDecimals(args);
  if (decimals === 'bad') return plain(NAME, LABEL, { error: 'decimals 只能是 0、1、2' });
  const components = readComponentLabels(args, 'components');
  if (typeof components === 'string') return plain(NAME, LABEL, { error: components });

  const trackedRaw = args['tracked'];
  if (trackedRaw !== undefined && typeof trackedRaw !== 'boolean') {
    return plain(NAME, LABEL, { error: 'tracked 要传 true 或 false' });
  }
  const tracked = trackedRaw === true;

  const all = await listMeasureTypes(true);
  const dup = all.find((t) => t.label.trim().toLowerCase() === label.toLowerCase());
  if (dup) {
    return plain(NAME, LABEL, {
      error: `已经有一个叫「${dup.label}」的指标${dup.isArchived ? '（已归档）' : ''}`,
      existing: { id: dup.id, label: dup.label, isArchived: dup.isArchived },
      hint: '要用 update_measure_type 改它，或者换一个名字',
    });
  }

  const cat: MeasureCategory = category ?? 'other';
  const dec = decimals ?? 1;
  const ignored = extraFields(args, CREATE_MEASURE_TYPE_FIELDS);
  const rows: WriteRow[] = [
    { label: '名称', value: label },
    { label: '单位', value: unit === '' ? '（无）' : unit },
    { label: '分类', value: MEASURE_CATEGORY_LABEL[cat] },
    { label: '小数位', value: String(dec) },
    { label: '分项', value: components ? components.join(' / ') : '单值' },
    { label: '每日记录', value: tracked ? '加入' : '不加入' },
  ];

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '新增指标',
      label: `新增指标 ${label}`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        // 卡挂着的时候同名指标可能刚被建出来。再查一次，命中就如实说没写
        const again = (await listMeasureTypes(true)).find(
          (t) => t.label.trim().toLowerCase() === label.toLowerCase(),
        );
        if (again) {
          return {
            ok: false,
            label: `新增指标 ${label}`,
            payload: {
              error: `同名指标「${again.label}」已经存在，没有再建一个`,
              existing: { id: again.id, label: again.label },
            },
          };
        }
        const created = await createMeasureType({
          label,
          unit,
          category: cat,
          decimals: dec,
          ...(components !== null ? { componentLabels: components } : {}),
          isTracked: tracked,
        });
        return {
          label: `新增指标 ${created.label}`,
          payload: {
            created: measureTypeBrief(created, null),
            ...(ignored.length > 0 ? { ignored } : {}),
            note_msg: '已经写进指标库',
          },
        };
      },
    },
  };
}

const UPDATE_MEASURE_TYPE_FIELDS = [
  'metric',
  'label',
  'unit',
  'category',
  'decimals',
  'tracked',
  'archived',
  'componentLabels',
];

async function planUpdateMeasureType(args: Args): Promise<PrepareResult> {
  const NAME = 'update_measure_type';
  const LABEL = '改指标';
  const q = readString(args, 'metric');
  if (q === null) return plain(NAME, LABEL, { error: '必须给 metric（指标名或指标 id）' });

  const types = await listMeasureTypes(true);
  const picked = pickMeasureType(q, types);
  if (!picked) {
    const ql = q.toLowerCase();
    const hits = types.filter((t) => t.label.toLowerCase().includes(ql));
    return plain(NAME, LABEL, {
      error:
        (hits.length > 1
          ? `「${q}」匹配到多个指标，挑一个用它的 id 重试`
          : `库里没有叫做「${q}」的指标`) + '。要新建请用 create_measure_type',
      candidates: hits.slice(0, 20).map((t) => ({ id: t.id, label: t.label })),
    });
  }
  // 自动计算的指标走另一个工具：改它的 label/单位没问题，但每日记录、分项、
  // 算法这些边界不同，混在一个工具里模型很容易把两种指标当成一种
  if (picked.derived) {
    return plain(NAME, LABEL, {
      error: `「${picked.label}」是自动计算的指标，要用 update_derived_metric 改`,
    });
  }

  const labelText = readText(args, 'label');
  if (labelText.given && (labelText.value === null || labelText.value.length > MAX_MEASURE_LABEL)) {
    return plain(NAME, LABEL, {
      error: `指标名不能为空，也不能超过 ${MAX_MEASURE_LABEL} 字`,
    });
  }
  const unitText = readText(args, 'unit');
  const category = readEnum(args, 'category', MEASURE_CATEGORIES);
  if (category === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的分类。可选：${MEASURE_CATEGORIES.join('、')}` });
  }
  const decimals = readDecimals(args);
  if (decimals === 'bad') return plain(NAME, LABEL, { error: 'decimals 只能是 0、1、2' });

  const boolField = (key: string): boolean | null | 'bad' => {
    const raw = args[key];
    if (raw === undefined || raw === null) return null;
    return typeof raw === 'boolean' ? raw : 'bad';
  };
  const tracked = boolField('tracked');
  if (tracked === 'bad') return plain(NAME, LABEL, { error: 'tracked 要传 true 或 false' });
  const archived = boolField('archived');
  if (archived === 'bad') return plain(NAME, LABEL, { error: 'archived 要传 true 或 false' });

  const comps = readComponentLabels(args, 'componentLabels');
  if (typeof comps === 'string') return plain(NAME, LABEL, { error: comps });
  if (comps !== null && comps.length !== picked.components.length) {
    return plain(NAME, LABEL, {
      error: `「${picked.label}」现在有 ${picked.components.length} 个分项，componentLabels 给了 ${comps.length} 个。分项增减只能新建一个指标`,
      components: picked.components.map((c) => ({ key: c.key, label: c.label })),
    });
  }

  const patch: Parameters<typeof updateMeasureType>[1] = {};
  const rows: WriteRow[] = [];
  const compChanges: { key: string; label: string }[] = [];

  if (labelText.given && labelText.value !== null && labelText.value !== picked.label) {
    patch.label = labelText.value;
    rows.push({ label: '名称', from: picked.label, value: labelText.value });
  }
  if (unitText.given) {
    const next = unitText.value ?? '';
    if (next !== picked.unit) {
      patch.unit = next;
      rows.push({
        label: '单位',
        from: picked.unit === '' ? '（无）' : picked.unit,
        value: next === '' ? '（无）' : next,
      });
    }
  }
  if (category !== null && category !== picked.category) {
    patch.category = category;
    rows.push({
      label: '分类',
      from: MEASURE_CATEGORY_LABEL[picked.category],
      value: MEASURE_CATEGORY_LABEL[category],
    });
  }
  if (decimals !== null && decimals !== picked.decimals) {
    patch.decimals = decimals;
    rows.push({ label: '小数位', from: String(picked.decimals), value: String(decimals) });
  }
  if (tracked !== null && tracked !== picked.isTracked) {
    patch.isTracked = tracked;
    rows.push({
      label: '每日记录',
      from: picked.isTracked ? '加入' : '不加入',
      value: tracked ? '加入' : '不加入',
    });
  }
  if (archived !== null && archived !== picked.isArchived) {
    patch.isArchived = archived;
    rows.push({
      label: '状态',
      from: picked.isArchived ? '已归档' : '正常',
      value: archived ? '已归档' : '正常',
    });
  }
  if (comps !== null) {
    comps.forEach((next, i) => {
      const c = picked.components[i];
      if (!c || next === c.label) return;
      compChanges.push({ key: c.key, label: next });
      rows.push({
        label: `分项 ${i + 1}`,
        from: c.label === '' ? '（空）' : c.label,
        value: next,
      });
    });
  }

  if (rows.length === 0) {
    return plain(NAME, LABEL, { error: '没有任何一项要改（给的值和现在都一样）' });
  }

  const ignored = extraFields(args, UPDATE_MEASURE_TYPE_FIELDS);
  const changed = rows.map((r) => r.label).join('、');
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: `修改指标 ${picked.label}`,
      label: `改指标 ${picked.label}（${changed}）`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        const again = (await listMeasureTypes(true)).find((t) => t.id === picked.id);
        if (!again) {
          return { ok: false, label: LABEL, payload: { error: '这个指标已经不在了，没有改' } };
        }
        await updateMeasureType(picked.id, patch);
        for (const c of compChanges) await renameComponentLabel(picked.id, c.key, c.label);
        const after = (await listMeasureTypes(true)).find((t) => t.id === picked.id);
        return {
          label: `改指标 ${picked.label}`,
          payload: {
            metric: after ? measureTypeBrief(after, null) : null,
            ...(ignored.length > 0 ? { ignored } : {}),
            note_msg: '已经改好',
          },
        };
      },
    },
  };
}

// —— 自动计算指标 ——

/** 派生指标当前值的紧凑写法，用在确认卡和工具结果里 */
function derivedValueText(
  type: Pick<MeasureType, 'label' | 'unit' | 'decimals' | 'components'>,
  computed: { values: Record<string, number> },
): string {
  const parts = type.components
    .map((c) => {
      const v = computed.values[c.key];
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      const n = v.toFixed(type.decimals);
      return c.label.trim() === '' ? n : `${c.label} ${n}`;
    })
    .filter((s): s is string => s !== null);
  if (parts.length === 0) return '（还没有可算的记录）';
  return `${parts.join(' / ')}${type.unit ? ` ${type.unit}` : ''}`;
}

/** 与 repo 里一致的临时 type：用于在落库前预览「建好之后会算成什么」 */
function previewDerivedType(
  label: string,
  unit: string,
  decimals: number,
  source: MeasureType,
  agg: DerivedAgg,
  keys: string[],
): Pick<MeasureType, 'label' | 'unit' | 'decimals' | 'components' | 'derived'> {
  const single = keys.length === 1;
  return {
    label,
    unit,
    decimals,
    components: single
      ? [{ key: SINGLE_COMPONENT_KEY, label: '' }]
      : keys.map((key, i) => ({
          key: `c${i + 1}`,
          label: source.components.find((c) => c.key === key)?.label ?? `第 ${i + 1} 项`,
        })),
    derived: { sourceTypeId: source.id, agg, componentKeys: keys },
  };
}

const CREATE_DERIVED_FIELDS = ['label', 'source', 'agg', 'components', 'unit', 'category', 'decimals'];

async function planCreateDerivedMetric(args: Args): Promise<PrepareResult> {
  const NAME = 'create_derived_metric';
  const LABEL = '建自动指标';
  const labelText = readText(args, 'label');
  if (!labelText.given || labelText.value === null) {
    return plain(NAME, LABEL, { error: '必须给 label（新指标名）' });
  }
  const label = labelText.value;
  if (label.length > MAX_MEASURE_LABEL) {
    return plain(NAME, LABEL, {
      error: `指标名太长（${label.length} 字），最多 ${MAX_MEASURE_LABEL} 字`,
    });
  }

  const sourceQ = readString(args, 'source');
  if (sourceQ === null) return plain(NAME, LABEL, { error: '必须给 source（来源指标）' });
  const types = await listMeasureTypes(true);
  const source = pickMeasureType(sourceQ, types);
  if (!source) {
    const ql = sourceQ.toLowerCase();
    const hits = types.filter((t) => t.label.toLowerCase().includes(ql));
    return plain(NAME, LABEL, {
      error:
        (hits.length > 1
          ? `「${sourceQ}」匹配到多个指标，挑一个用它的 id 重试`
          : `库里没有叫做「${sourceQ}」的指标`) + '。不带 metric 调 get_measurements 可以看完整清单',
      candidates: hits.slice(0, 20).map((t) => ({ id: t.id, label: t.label })),
    });
  }
  if (source.derived) {
    return plain(NAME, LABEL, {
      error: `来源指标「${source.label}」本身是自动计算的，暂不支持再基于它计算`,
    });
  }
  if (source.isArchived) {
    return plain(NAME, LABEL, {
      error: `来源指标「${source.label}」已归档，先取消归档`,
    });
  }

  const agg = readEnum(args, 'agg', DERIVED_AGGS);
  if (agg === null) return plain(NAME, LABEL, { error: '必须给 agg（算法）' });
  if (agg === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的算法。可选：${DERIVED_AGGS.join('、')}` });
  }

  const compArg = readComponentLabels(args, 'components');
  if (typeof compArg === 'string') return plain(NAME, LABEL, { error: compArg });
  const keys: string[] = [];
  if (compArg) {
    for (const name of compArg) {
      const key = matchComponent(name, source, source.components.length === 1);
      if (!key) {
        return plain(NAME, LABEL, {
          error: `来源指标「${source.label}」里没有分项「${name}」`,
          components: source.components.map((c) => ({ key: c.key, label: c.label })),
        });
      }
      if (keys.includes(key)) {
        return plain(NAME, LABEL, { error: `分项「${name}」被取了两次` });
      }
      keys.push(key);
    }
  } else {
    for (const c of source.components) keys.push(c.key);
  }

  const unit = readText(args, 'unit').value ?? source.unit;
  const category = readEnum(args, 'category', MEASURE_CATEGORIES);
  if (category === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的分类。可选：${MEASURE_CATEGORIES.join('、')}` });
  }
  const decimals = readDecimals(args);
  if (decimals === 'bad') return plain(NAME, LABEL, { error: 'decimals 只能是 0、1、2' });

  const dup = types.find((t) => t.label.trim().toLowerCase() === label.toLowerCase());
  if (dup) {
    return plain(NAME, LABEL, {
      error: `已经有一个叫「${dup.label}」的指标${dup.derived ? '（自动计算的）' : ''}`,
      existing: { id: dup.id, label: dup.label, isDerived: Boolean(dup.derived) },
      hint: dup.derived
        ? '要改它用 update_derived_metric'
        : '要用 update_measure_type 改它，或者换一个名字',
    });
  }

  const cat: MeasureCategory = category ?? source.category;
  const dec = decimals ?? source.decimals;
  const preview = previewDerivedType(label, unit, dec, source, agg, keys);
  const computed = computeDerived(preview, await listMeasures());
  const keyNames = keys.map((k) => source.components.find((c) => c.key === k)?.label ?? k);

  const ignored = extraFields(args, CREATE_DERIVED_FIELDS);
  const rows: WriteRow[] = [
    { label: '名称', value: label },
    { label: '计算方式', value: `${DERIVED_AGG_LABEL[agg]} · 来自「${source.label}」` },
    { label: '取用分项', value: keyNames.join(' / ') },
    { label: '单位', value: unit === '' ? '（无）' : unit },
    { label: '小数位', value: String(dec) },
    { label: '分类', value: MEASURE_CATEGORY_LABEL[cat] },
    { label: '当前算得', value: derivedValueText(preview, computed) },
  ];

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '建自动指标',
      label: `建自动指标 ${label}（${DERIVED_AGG_LABEL[agg]} · 来自「${source.label}」）`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        // 卡挂着的时候同名指标可能刚被建出来，再查一次
        const again = (await listMeasureTypes(true)).find(
          (t) => t.label.trim().toLowerCase() === label.toLowerCase(),
        );
        if (again) {
          return {
            ok: false,
            label: `建自动指标 ${label}`,
            payload: { error: `同名指标「${again.label}」已经存在，没有再建一个` },
          };
        }
        const res = await createDerivedMeasureType({
          label,
          unit,
          category: cat,
          decimals: dec,
          sourceTypeId: source.id,
          agg,
          componentKeys: keys,
        });
        if (!res.ok) {
          return { ok: false, label: `建自动指标 ${label}`, payload: { error: res.error } };
        }
        const nowComputed = computeDerived(res.type, await listMeasures());
        return {
          label: `建自动指标 ${res.type.label}`,
          payload: {
            created: measureTypeBrief(res.type, nowComputed.latestDate),
            definition: describeDerived(res.type, source),
            currentValue: derivedValueText(res.type, nowComputed),
            sourceRecordCount: nowComputed.sourceCount,
            ...(ignored.length > 0 ? { ignored } : {}),
            note_msg: '已经写进指标库；这个指标的数值是算出来的，不能手动记录',
          },
        };
      },
    },
  };
}

const UPDATE_DERIVED_FIELDS = [
  'metric',
  'agg',
  'label',
  'unit',
  'category',
  'decimals',
  'archived',
  'componentLabels',
];

async function planUpdateDerivedMetric(args: Args): Promise<PrepareResult> {
  const NAME = 'update_derived_metric';
  const LABEL = '改自动指标';
  const q = readString(args, 'metric');
  if (q === null) return plain(NAME, LABEL, { error: '必须给 metric（指标名或指标 id）' });

  const types = await listMeasureTypes(true);
  const picked = pickMeasureType(q, types);
  if (!picked) {
    const ql = q.toLowerCase();
    const hits = types.filter((t) => t.label.toLowerCase().includes(ql));
    return plain(NAME, LABEL, {
      error:
        (hits.length > 1 ? `「${q}」匹配到多个指标，挑一个用它的 id 重试` : `库里没有叫做「${q}」的指标`),
      candidates: hits.slice(0, 20).map((t) => ({ id: t.id, label: t.label })),
    });
  }
  const def = picked.derived;
  if (!def) {
    return plain(NAME, LABEL, {
      error: `「${picked.label}」不是自动计算的指标，普通指标用 update_measure_type 改`,
    });
  }
  const source = types.find((t) => t.id === def.sourceTypeId);

  const agg = readEnum(args, 'agg', DERIVED_AGGS);
  if (agg === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的算法。可选：${DERIVED_AGGS.join('、')}` });
  }
  const labelText = readText(args, 'label');
  if (labelText.given && (labelText.value === null || labelText.value.length > MAX_MEASURE_LABEL)) {
    return plain(NAME, LABEL, { error: `指标名不能为空，也不能超过 ${MAX_MEASURE_LABEL} 字` });
  }
  const unitText = readText(args, 'unit');
  const category = readEnum(args, 'category', MEASURE_CATEGORIES);
  if (category === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的分类。可选：${MEASURE_CATEGORIES.join('、')}` });
  }
  const decimals = readDecimals(args);
  if (decimals === 'bad') return plain(NAME, LABEL, { error: 'decimals 只能是 0、1、2' });

  const boolField = (key: string): boolean | null | 'bad' => {
    const raw = args[key];
    if (raw === undefined || raw === null) return null;
    return typeof raw === 'boolean' ? raw : 'bad';
  };
  const archived = boolField('archived');
  if (archived === 'bad') return plain(NAME, LABEL, { error: 'archived 要传 true 或 false' });

  const comps = readComponentLabels(args, 'componentLabels');
  if (typeof comps === 'string') return plain(NAME, LABEL, { error: comps });
  if (comps !== null && comps.length !== picked.components.length) {
    return plain(NAME, LABEL, {
      error: `「${picked.label}」现在有 ${picked.components.length} 个分项，componentLabels 给了 ${comps.length} 个`,
      components: picked.components.map((c) => ({ key: c.key, label: c.label })),
    });
  }

  const patch: Parameters<typeof updateMeasureType>[1] = {};
  const rows: WriteRow[] = [];
  const compChanges: { key: string; label: string }[] = [];

  const nextAgg: DerivedAgg = agg ?? def.agg;
  if (agg !== null && agg !== def.agg) {
    const oldType = previewDerivedType(picked.label, picked.unit, picked.decimals, source ?? picked, def.agg, def.componentKeys);
    const newType = previewDerivedType(picked.label, picked.unit, picked.decimals, source ?? picked, agg, def.componentKeys);
    const measures = await listMeasures();
    rows.push({
      label: '计算方式',
      from: DERIVED_AGG_LABEL[def.agg],
      value: DERIVED_AGG_LABEL[agg],
    });
    rows.push({
      label: '当前算得',
      from: derivedValueText(oldType, computeDerived(oldType, measures)),
      value: derivedValueText(newType, computeDerived(newType, measures)),
    });
  }
  if (labelText.given && labelText.value !== null && labelText.value !== picked.label) {
    patch.label = labelText.value;
    rows.push({ label: '名称', from: picked.label, value: labelText.value });
  }
  if (unitText.given) {
    const next = unitText.value ?? '';
    if (next !== picked.unit) {
      patch.unit = next;
      rows.push({
        label: '单位',
        from: picked.unit === '' ? '（无）' : picked.unit,
        value: next === '' ? '（无）' : next,
      });
    }
  }
  if (category !== null && category !== picked.category) {
    patch.category = category;
    rows.push({
      label: '分类',
      from: MEASURE_CATEGORY_LABEL[picked.category],
      value: MEASURE_CATEGORY_LABEL[category],
    });
  }
  if (decimals !== null && decimals !== picked.decimals) {
    patch.decimals = decimals;
    rows.push({ label: '小数位', from: String(picked.decimals), value: String(decimals) });
  }
  if (archived !== null && archived !== picked.isArchived) {
    patch.isArchived = archived;
    rows.push({
      label: '状态',
      from: picked.isArchived ? '已归档' : '正常',
      value: archived ? '已归档' : '正常',
    });
  }
  if (comps !== null) {
    comps.forEach((next, i) => {
      const c = picked.components[i];
      if (!c || next === c.label) return;
      compChanges.push({ key: c.key, label: next });
      rows.push({
        label: `分项 ${i + 1}`,
        from: c.label === '' ? '（空）' : c.label,
        value: next,
      });
    });
  }

  if (rows.length === 0) {
    return plain(NAME, LABEL, { error: '没有任何一项要改（给的值和现在都一样）' });
  }

  const ignored = extraFields(args, UPDATE_DERIVED_FIELDS);
  const changed = rows.map((r) => r.label).join('、');
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: `修改自动指标 ${picked.label}`,
      label: `改自动指标 ${picked.label}（${changed}）`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        const again = (await listMeasureTypes(true)).find((t) => t.id === picked.id);
        if (!again?.derived) {
          return { ok: false, label: LABEL, payload: { error: '这个指标已经不在了，没有改' } };
        }
        await updateMeasureType(picked.id, patch);
        if (nextAgg !== again.derived.agg) await setDerivedAgg(picked.id, nextAgg);
        for (const c of compChanges) await renameComponentLabel(picked.id, c.key, c.label);
        const after = (await listMeasureTypes(true)).find((t) => t.id === picked.id);
        const computed = after ? computeDerived(after, await listMeasures()) : null;
        return {
          label: `改自动指标 ${picked.label}`,
          payload: {
            metric: after ? measureTypeBrief(after, computed?.latestDate ?? null) : null,
            currentValue:
              after && computed ? derivedValueText(after, computed) : '（算不出来）',
            ...(ignored.length > 0 ? { ignored } : {}),
            note_msg: '已经改好',
          },
        };
      },
    },
  };
}

function matchComponent(query: string, type: MeasureType, single: boolean): string | null {
  const q = query.trim();
  if (q === '') return null;
  const byKey = type.components.find((c) => c.key === q);
  if (byKey) return byKey.key;
  const ql = q.toLowerCase();
  const byLabel = type.components.find((c) => c.label.trim().toLowerCase() === ql);
  if (byLabel) return byLabel.key;
  // 单值指标：它的 label 本来就是空串，模型只会叫它「value」或者指标自己的名字
  if (single) {
    const c = type.components[0];
    if (c && (ql === 'value' || ql === type.label.trim().toLowerCase())) return c.key;
  }
  return null;
}

// —— 目标 ——

const GOAL_FIELDS = [
  'title',
  'metric',
  'exercise',
  'startValue',
  'targetValue',
  'direction',
  'startDate',
  'targetDate',
];

export interface GoalCandidate {
  id: ID;
  title: string;
  status: string;
}

export type GoalMatch = { ok: true; goal: Goal } | { ok: false; error: string; candidates: GoalCandidate[] };

/**
 * 把「卧推上 100kg」这样的说法换成一个确切的目标。
 * 顺序对齐 `resolveExercise`：id → 标题精确 → 标题子串；多个命中不猜。
 */
export function resolveGoal(query: string, goals: Goal[]): GoalMatch {
  const q = query.trim();
  if (q === '') return { ok: false, error: '目标名不能为空', candidates: [] };

  const byId = goals.find((g) => g.id === q);
  if (byId) return { ok: true, goal: byId };

  const ql = q.toLowerCase();
  const exact = goals.filter((g) => g.title.trim().toLowerCase() === ql);
  if (exact.length === 1 && exact[0]) return { ok: true, goal: exact[0] };
  const pool = exact.length > 1 ? exact : goals.filter((g) => g.title.toLowerCase().includes(ql));
  if (pool.length === 1 && pool[0]) return { ok: true, goal: pool[0] };
  if (pool.length === 0) {
    return { ok: false, error: `没有叫做「${q}」的目标`, candidates: [] };
  }
  return {
    ok: false,
    error: `「${q}」匹配到 ${pool.length} 个目标，挑一个用它的 id 重试`,
    candidates: pool.slice(0, 20).map((g) => ({ id: g.id, title: g.title, status: GOAL_STATUS_LABEL[g.status] })),
  };
}

/** 起点值的取值区间。越界的输入基本都是手滑 */
const GOAL_VALUE_RANGE: Record<GoalMetric, [number, number]> = {
  weight: [20, 400],
  body_fat: [1, 75],
  exercise_1rm: [0, 1000],
  exercise_max_weight: [0, 1000],
  weekly_volume: [0, 10_000_000],
};

// —— 训练计划 ——

const PLAN_ROLE_OPTIONS = ['session', 'warmup'] as const;
const PLAN_KIND_OPTIONS = ['planned', 'template'] as const;
const PLAN_TARGET_SPECS = [
  ['targetSets', 1, 20, '目标组数'],
  ['targetReps', 1, 100, '目标次数'],
  ['targetWeightKg', 0, 1000, '目标重量'],
  ['targetRir', 0, 10, '目标 RIR'],
] as const;
const PLAN_ITEM_FIELDS = [
  'exercise',
  'sets',
  'targetSets',
  'targetReps',
  'targetWeightKg',
  'targetRir',
  'note',
];
const MAX_PLAN_ITEMS = 30;
/** 一个动作最多逐组列多少行。再多的计划更像训练记录，不像计划 */
const MAX_PLAN_SET_ROWS = 20;

interface PlanCandidate {
  id: ID;
  title: string;
  status: string;
}

type ParsedPlanItems =
  | { ok: true; items: PlanItem[]; ignored: string[] }
  | { ok: false; error: string; candidates?: ExerciseCandidate[] };

/** 计划条目 → 确认卡/工具结果上的一行摘要。逐组目标连同每组的质量要求一起说清楚 */
function planItemTargetText(item: PlanItem): string {
  const targets = planTargetsOfItem(item);
  if (!targets) return '只加载动作，不设目标';
  const parts = [planTargetsText(targets)];
  // planTargetsText 只讲数值；行内的质量要求（如「底部停顿 3 秒」）跟在后面，
  // 否则确认卡上看不出这组除了数字还有什么要求
  const notes = targets
    .map((t, i) => (t.note ? `第${i + 1}组「${t.note}」` : ''))
    .filter(Boolean);
  if (notes.length > 0) parts.push(notes.join('、'));
  if (item.note) parts.push(item.note);
  return parts.join(' · ');
}

/** 解析模型给的逐组目标。全空的行丢掉；任何一格越界都整条拒绝，不悄悄改数 */
function parsePlanSetTargets(
  raw: unknown,
  itemIndex: number,
): { rows: PlanSetTarget[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: `第 ${itemIndex + 1} 个动作的 sets 要是一个数组` };
  if (raw.length > MAX_PLAN_SET_ROWS) {
    return {
      error: `第 ${itemIndex + 1} 个动作的 sets 最多 ${MAX_PLAN_SET_ROWS} 行，收到 ${raw.length} 行`,
    };
  }
  const rows: PlanSetTarget[] = [];
  for (let j = 0; j < raw.length; j += 1) {
    const entry = raw[j];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { error: `第 ${itemIndex + 1} 个动作第 ${j + 1} 组不是对象` };
    }
    const a = entry as Args;
    const row: PlanSetTarget = {};
    for (const [key, lo, hi, what] of [
      ['reps', 1, 100, '次数'],
      ['weightKg', 0, 1000, '重量'],
      ['durationSec', 1, 3600, '时长'],
      ['rir', 0, 10, 'RIR'],
    ] as const) {
      const v = readNumber(a, key);
      if (v === 'bad') {
        return { error: `第 ${itemIndex + 1} 个动作第 ${j + 1} 组的 ${key} 要是数字` };
      }
      if (v === null) continue;
      const err = rangeError(v, lo, hi, `第 ${itemIndex + 1} 个动作第 ${j + 1} 组的${what}`);
      if (err !== null) return { error: err };
      row[key] = v;
    }
    const note = readString(a, 'note');
    if (note !== null) {
      if (note.length > 100) {
        return { error: `第 ${itemIndex + 1} 个动作第 ${j + 1} 组的 note 最多 100 个字` };
      }
      row.note = note;
    }
    // 空行本来是有效的「只要求完成这一组」，但模型把每个元素都留空说明它
    // 其实没想好要什么；退回标量路径更不容易误读
    if (!isBlankTargetRow(row)) rows.push(normalizeTargetRow(row));
  }
  return { rows };
}

/**
 * 解析模型给的计划动作清单。
 *
 * 动作照 `matchExercise` 的规矩解析：命中多个不猜，把候选交回去。
 * 同一动作在一份计划里出现两次只保留第一次 —— 计划里的顺序就是训练顺序，
 * 重复项除了让确认卡看起来像出了错之外没有意义。
 */
async function parsePlanItems(raw: unknown): Promise<ParsedPlanItems> {
  if (!Array.isArray(raw)) return { ok: false, error: 'items 要是一个数组' };
  if (raw.length === 0) return { ok: false, error: 'items 不能为空，一份计划至少要有一个动作' };
  if (raw.length > MAX_PLAN_ITEMS) {
    return { ok: false, error: `一份计划最多 ${MAX_PLAN_ITEMS} 个动作，收到 ${raw.length} 个` };
  }

  const items: PlanItem[] = [];
  const seen = new Set<ID>();
  const ignored = new Set<string>();

  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: `第 ${i + 1} 个动作不是对象` };
    }
    const a = entry as Args;
    for (const f of extraFields(a, PLAN_ITEM_FIELDS)) ignored.add(f);

    const q = readString(a, 'exercise');
    if (q === null) return { ok: false, error: `第 ${i + 1} 个动作缺少 exercise（动作名或 id）` };
    const m = await matchExercise(q);
    if (!m.ok) {
      return {
        ok: false,
        error: `第 ${i + 1} 个动作：${m.error}`,
        ...(m.candidates.length > 0 ? { candidates: m.candidates } : {}),
      };
    }
    if (seen.has(m.exercise.id)) continue;
    seen.add(m.exercise.id);

    const item: PlanItem = { exerciseId: m.exercise.id, exerciseName: m.exercise.name };

    // sets 优先：给了逐组目标就不再读单值标量，否则两套数打架
    let targets: PlanSetTarget[] | null = null;
    if (a['sets'] !== undefined && a['sets'] !== null) {
      const parsedSets = parsePlanSetTargets(a['sets'], i);
      if ('error' in parsedSets) return { ok: false, error: parsedSets.error };
      if (parsedSets.rows.length > 0) targets = parsedSets.rows;
    }

    if (targets) {
      item.targets = targets;
      item.targetSets = targets.length;
    } else {
      for (const [key, lo, hi, what] of PLAN_TARGET_SPECS) {
        const v = readNumber(a, key);
        if (v === 'bad') {
          return { ok: false, error: `第 ${i + 1} 个动作的 ${key} 要是数字` };
        }
        if (v === null) continue;
        const err = rangeError(v, lo, hi, `第 ${i + 1} 个动作的${what}`);
        if (err !== null) return { ok: false, error: err };
        item[key] = v;
      }
    }
    const note = readString(a, 'note');
    if (note !== null) item.note = note;
    items.push(item);
  }

  return { ok: true, items, ignored: [...ignored] };
}

type PlanMatch =
  | { ok: true; plan: WorkoutPlan }
  | { ok: false; error: string; candidates: PlanCandidate[] };

function toPlanCandidate(p: WorkoutPlan): PlanCandidate {
  return { id: p.id, title: p.title, status: PLAN_STATUS_LABEL[p.status] };
}

/** 计划名 → 计划。和 resolveExercise 一样：不猜，多个命中就交候选 */
export function resolvePlan(query: string, plans: WorkoutPlan[]): PlanMatch {
  const q = query.trim();
  if (q === '') return { ok: false, error: '计划名不能为空', candidates: [] };

  const byId = plans.find((p) => p.id === q);
  if (byId) return { ok: true, plan: byId };

  const ql = q.toLowerCase();
  const exact = plans.filter((p) => p.title.trim().toLowerCase() === ql);
  if (exact.length === 1 && exact[0]) return { ok: true, plan: exact[0] };
  if (exact.length > 1) {
    return {
      ok: false,
      error: `「${q}」精确匹配到 ${exact.length} 份计划，挑一个用它的 id 重试`,
      candidates: exact.map(toPlanCandidate),
    };
  }

  const hits = plans.filter((p) => p.title.toLowerCase().includes(ql));
  if (hits.length === 1 && hits[0]) return { ok: true, plan: hits[0] };
  if (hits.length === 0) {
    return {
      ok: false,
      error: `没有叫做「${q}」的计划。先用 list_training_plans 查一下`,
      candidates: [],
    };
  }
  return {
    ok: false,
    error: `「${q}」匹配到 ${hits.length} 份计划，不要猜，挑一个用它的 id 重试`,
    candidates: hits.slice(0, 20).map(toPlanCandidate),
  };
}

async function planCreateTrainingPlan(args: Args): Promise<PrepareResult> {
  const NAME = 'create_training_plan';
  const LABEL = '建训练计划';
  const title = readString(args, 'title');
  if (title === null) return plain(NAME, LABEL, { error: '必须给 title（计划名）' });
  if (title.length > 60) return plain(NAME, LABEL, { error: '计划名最多 60 个字' });

  const kind = readEnum(args, 'kind', PLAN_KIND_OPTIONS);
  if (kind === 'bad') {
    return plain(NAME, LABEL, { error: 'kind 只能是 planned（单次计划）或 template（模板）' });
  }
  const status: 'planned' | 'template' = kind ?? 'planned';

  const role = readEnum(args, 'role', PLAN_ROLE_OPTIONS);
  if (role === 'bad') return plain(NAME, LABEL, { error: 'role 只能是 session（正式）或 warmup（热身）' });
  const planRole: PlanRole = role ?? 'session';

  const parsed = await parsePlanItems(args['items']);
  if (!parsed.ok) {
    return plain(NAME, LABEL, {
      error: parsed.error,
      ...(parsed.candidates ? { candidates: parsed.candidates } : {}),
    });
  }

  let scheduledFor: DateStr | null = null;
  if (status === 'planned') {
    const raw = args['scheduledFor'];
    const d = raw === undefined || raw === null ? new Date() : readDateOrError(args, 'scheduledFor');
    if (typeof d === 'string') return plain(NAME, LABEL, { error: d });
    scheduledFor = toDateStr(d);
  } else if (args['scheduledFor'] !== undefined && args['scheduledFor'] !== null) {
    // 模板没有「哪天执行」这回事，给了也不该悄悄塞进字段里
    return plain(NAME, LABEL, { error: '模板不设执行日期；要指定日期就把 kind 设成 planned' });
  }

  const notes = readText(args, 'notes');
  if (notes.given && notes.value !== null && notes.value.length > 300) {
    return plain(NAME, LABEL, { error: '备注最多 300 个字' });
  }

  const existing = await listWorkoutPlans(false);
  const dup = existing.find((p) => p.title.trim().toLowerCase() === title.toLowerCase());

  const ignored = extraFields(args, ['title', 'kind', 'role', 'scheduledFor', 'items', 'notes']);
  const rows: WriteRow[] = [
    { label: '计划', value: title },
    { label: '形态', value: status === 'template' ? '可复用模板' : '单次计划' },
    { label: '用途', value: planRole === 'warmup' ? '热身' : '正式训练' },
    ...(scheduledFor !== null ? [{ label: '日期', value: scheduledFor }] : []),
    ...parsed.items.map((it) => ({
      label: it.exerciseName,
      value: planItemTargetText(it),
    })),
    ...(notes.value ? [{ label: '备注', value: notes.value }] : []),
  ];

  const ignoredList = [...ignored, ...parsed.ignored];
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '新建训练计划',
      label: `新建计划「${title}」（${parsed.items.length} 个动作）`,
      rows,
      ...(dup ? { warning: `已经有一份叫做「${dup.title}」的计划，确认后会多出一份同名计划` } : {}),
      ...(ignoredList.length > 0 ? { note: ignoredNote(ignoredList) } : {}),
      apply: async () => {
        const plan = await createWorkoutPlan({
          title,
          role: planRole,
          status,
          scheduledFor,
          items: parsed.items,
          ...(notes.value !== null ? { notes: notes.value } : {}),
          source: 'ai',
        });
        return {
          payload: {
            id: plan.id,
            title: plan.title,
            kind: status,
            itemCount: plan.items.length,
            note: '计划已保存。启动训练需要用户自己在计划库或首页点「开始」',
          },
          label: `建计划 ${plan.title}`,
        };
      },
    },
  };
}

async function planUpdateTrainingPlan(args: Args): Promise<PrepareResult> {
  const NAME = 'update_training_plan';
  const LABEL = '改训练计划';
  const q = readString(args, 'plan');
  if (q === null) return plain(NAME, LABEL, { error: '必须给 plan（计划名或 id）' });

  const plans = await listWorkoutPlans(false);
  const m = resolvePlan(q, plans);
  if (!m.ok) {
    return plain(NAME, LABEL, {
      error: m.error,
      ...(m.candidates.length > 0 ? { candidates: m.candidates } : {}),
    });
  }
  const plan = m.plan;

  const title = readText(args, 'title');
  if (title.given && title.value === null) return plain(NAME, LABEL, { error: '计划名不能是空字符串' });
  if (title.value !== null && title.value.length > 60) {
    return plain(NAME, LABEL, { error: '计划名最多 60 个字' });
  }

  const kind = readEnum(args, 'kind', PLAN_KIND_OPTIONS);
  if (kind === 'bad') {
    return plain(NAME, LABEL, { error: 'kind 只能是 planned（单次计划）或 template（模板）' });
  }
  const role = readEnum(args, 'role', PLAN_ROLE_OPTIONS);
  if (role === 'bad') return plain(NAME, LABEL, { error: 'role 只能是 session 或 warmup' });

  let items: PlanItem[] | null = null;
  let ignoredItems: string[] = [];
  if (args['items'] !== undefined && args['items'] !== null) {
    const parsed = await parsePlanItems(args['items']);
    if (!parsed.ok) {
      return plain(NAME, LABEL, {
        error: parsed.error,
        ...(parsed.candidates ? { candidates: parsed.candidates } : {}),
      });
    }
    items = parsed.items;
    ignoredItems = parsed.ignored;
  }

  const scheduled = readText(args, 'scheduledFor');
  let scheduledFor: DateStr | null | undefined;
  if (scheduled.given && scheduled.value === null) {
    scheduledFor = null;
  } else if (scheduled.value !== null) {
    const d = readDateOrError(args, 'scheduledFor');
    if (typeof d === 'string') return plain(NAME, LABEL, { error: d });
    scheduledFor = toDateStr(d);
  }

  const notes = readText(args, 'notes');
  if (notes.value !== null && notes.value.length > 300) {
    return plain(NAME, LABEL, { error: '备注最多 300 个字' });
  }

  const nextStatus: 'planned' | 'template' =
    kind ?? (plan.status === 'template' ? 'template' : 'planned');
  const nextRole: PlanRole = role ?? plan.role;
  const nextTitle = title.value ?? plan.title;
  const nextItems = items ?? plan.items;
  const nextScheduled =
    scheduledFor !== undefined
      ? scheduledFor
      : plan.status === 'planned'
        ? plan.scheduledFor
        : nextStatus === 'planned'
          ? todayStr()
          : null;

  const changes: string[] = [];
  if (nextTitle !== plan.title) changes.push('name');
  if (nextStatus !== plan.status) changes.push('kind');
  if (nextRole !== plan.role) changes.push('role');
  if (nextScheduled !== plan.scheduledFor) changes.push('date');
  if (items !== null) changes.push('items');
  if (notes.given) changes.push('notes');
  if (changes.length === 0) {
    return plain(NAME, LABEL, { note: `「${plan.title}」没有改动` }, true);
  }

  const existing = plans.filter((p) => p.id !== plan.id);
  const dup = existing.find((p) => p.title.trim().toLowerCase() === nextTitle.toLowerCase());

  const ignored = extraFields(args, ['plan', 'title', 'kind', 'role', 'scheduledFor', 'items', 'notes']);
  const rows: WriteRow[] = [{ label: '计划', value: `#${plan.title}` }];
  if (nextTitle !== plan.title) {
    rows.push({ label: '名称', from: plan.title, value: nextTitle });
  }
  if (nextStatus !== plan.status) {
    rows.push({
      label: '形态',
      from: PLAN_STATUS_LABEL[plan.status],
      value: PLAN_STATUS_LABEL[nextStatus],
    });
  }
  if (nextRole !== plan.role) {
    rows.push({
      label: '用途',
      from: plan.role === 'warmup' ? '热身' : '正式训练',
      value: nextRole === 'warmup' ? '热身' : '正式训练',
    });
  }
  if (nextScheduled !== plan.scheduledFor) {
    rows.push({ label: '日期', from: plan.scheduledFor ?? '—', value: nextScheduled ?? '—' });
  }
  if (items !== null) {
    rows.push({ label: '动作清单', from: `${plan.items.length} 个`, value: `${items.length} 个` });
    for (const it of items) rows.push({ label: it.exerciseName, value: planItemTargetText(it) });
  }
  if (notes.given) {
    rows.push({ label: '备注', from: plan.notes ?? '—', value: notes.value ?? '（清空）' });
  }

  const ignoredList = [...ignored, ...ignoredItems];
  const noteText = [
    '已经用这份计划开始过的训练不受影响：目标在开始那一刻就快照在那次训练里了。',
    ignoredList.length > 0 ? ignoredNote(ignoredList) : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '修改训练计划',
      label: `修改计划「${nextTitle}」`,
      rows,
      ...(dup ? { warning: `已经有一份叫做「${dup.title}」的计划，确认后会有两份同名计划` } : {}),
      note: noteText,
      apply: async () => {
        await updateWorkoutPlan(plan.id, {
          ...(title.value !== null ? { title: title.value } : {}),
          ...(kind !== null ? { status: kind } : {}),
          ...(role !== null ? { role } : {}),
          ...(nextScheduled !== undefined ? { scheduledFor: nextScheduled } : {}),
          ...(items !== null ? { items } : {}),
          ...(notes.given ? { notes: notes.value } : {}),
        });
        return {
          payload: {
            id: plan.id,
            title: nextTitle,
            kind: nextStatus,
            itemCount: nextItems.length,
            note: '已保存。目标变化不会回头改已经开始的训练',
          },
          label: `改计划 ${nextTitle}`,
        };
      },
    },
  };
}

async function planCreateGoal(args: Args): Promise<PrepareResult> {
  const NAME = 'create_goal';
  const LABEL = '建目标';
  const title = readString(args, 'title');
  if (title === null) return plain(NAME, LABEL, { error: '必须给 title（目标的名字）' });
  const metric = readEnum(args, 'metric', GOAL_METRICS);
  if (metric === null) return plain(NAME, LABEL, { error: '必须给 metric' });
  if (metric === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的指标。可选：${GOAL_METRICS.join('、')}` });
  }

  const needsExercise = metric === 'exercise_1rm' || metric === 'exercise_max_weight';
  const exerciseArg = readString(args, 'exercise');
  let exercise: Exercise | null = null;
  if (needsExercise) {
    if (exerciseArg === null) {
      return plain(NAME, LABEL, { error: `${GOAL_METRIC_LABEL[metric]}目标必须给 exercise（动作名或 id）` });
    }
    const m = await matchExercise(exerciseArg);
    if (!m.ok) return matchReject(NAME, LABEL, m);
    exercise = m.exercise;
  } else if (exerciseArg !== null) {
    return plain(NAME, LABEL, {
      error: `${GOAL_METRIC_LABEL[metric]}目标不该带 exercise`,
    });
  }

  const target = readNumber(args, 'targetValue');
  if (target === null) return plain(NAME, LABEL, { error: '必须给 targetValue（目标值）' });
  if (target === 'bad') return plain(NAME, LABEL, { error: 'targetValue 要是数字' });
  const tErr = rangeError(target, GOAL_VALUE_RANGE[metric][0], GOAL_VALUE_RANGE[metric][1], '目标值');
  if (tErr !== null) return plain(NAME, LABEL, { error: tErr });

  const startRaw = readNumber(args, 'startValue');
  if (startRaw === 'bad') return plain(NAME, LABEL, { error: 'startValue 要是数字' });

  const unit = GOAL_METRIC_UNIT[metric];
  let start = startRaw;
  let derived = false;
  if (start === null) {
    const got = await deriveStartValue(metric, exercise);
    if ('error' in got) return plain(NAME, LABEL, { error: got.error });
    start = got.value;
    derived = true;
  }
  const sErr = rangeError(start, GOAL_VALUE_RANGE[metric][0], GOAL_VALUE_RANGE[metric][1], '起点值');
  if (sErr !== null) return plain(NAME, LABEL, { error: sErr });

  const directionArg = readEnum(args, 'direction', ['increase', 'decrease'] as const);
  if (directionArg === 'bad') {
    return plain(NAME, LABEL, { error: 'direction 只能是 increase 或 decrease' });
  }
  const direction: 'increase' | 'decrease' =
    directionArg ?? (target >= start ? 'increase' : 'decrease');
  // 方向与两个值对不上时，多半是模型把 startValue 和 targetValue 填反了
  if (direction === 'increase' && target < start) {
    return plain(NAME, LABEL, {
      error: `方向是 increase，但目标值 ${target} 低于起点值 ${start}`,
    });
  }
  if (direction === 'decrease' && target > start) {
    return plain(NAME, LABEL, {
      error: `方向是 decrease，但目标值 ${target} 高于起点值 ${start}`,
    });
  }

  const startDateArg = args['startDate'];
  const startD = startDateArg === undefined || startDateArg === null
    ? new Date()
    : readDateOrError(args, 'startDate');
  if (typeof startD === 'string') return plain(NAME, LABEL, { error: startD });
  // 开始日期**允许是将来**（「下个月开始减脂」是正常的目标），所以这里不查未来
  const startDate = toDateStr(startD);

  const targetD = readDateOrError(args, 'targetDate');
  if (typeof targetD === 'string') return plain(NAME, LABEL, { error: targetD });
  const targetDate = toDateStr(targetD);
  // 先报「已经过去」再说「早于开始」：开始日期默认是今天，所以一个过去的
  // 目标日期两条都占 —— 说它「已经过去了」比说它「早于今天」有用得多
  if (targetDate < todayStr()) {
    return plain(NAME, LABEL, { error: `目标日期 ${targetDate} 已经过去了` });
  }
  if (targetDate < startDate) {
    return plain(NAME, LABEL, { error: `目标日期 ${targetDate} 早于开始日期 ${startDate}` });
  }

  // 同指标同动作已经挂着一个进行中的目标：不拦，但要在卡上提醒一句
  const existingGoals = await listGoals();
  const dup = existingGoals.find(
    (g) => g.metric === metric && (g.exerciseId ?? null) === (exercise?.id ?? null),
  );

  const ignored = extraFields(args, GOAL_FIELDS);
  const rows: WriteRow[] = [
    { label: '目标', value: title },
    { label: '指标', value: GOAL_METRIC_LABEL[metric] },
    ...(exercise !== null ? [{ label: '动作', value: exercise.name }] : []),
    { label: '起点', value: `${roundTo(start)}${unit}${derived ? '（按当前记录推算）' : ''}` },
    { label: '目标', value: `${target}${unit}` },
    { label: '方向', value: direction === 'increase' ? '往上' : '往下' },
    { label: '起止', value: `${startDate} ~ ${targetDate}` },
  ];

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '新建目标',
      label: `新建目标 ${title}`,
      rows,
      ...(dup ? { warning: `已经有一个同指标的进行中目标「${dup.title}」` } : {}),
      ...(ignored.length > 0 && !dup ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        const created = await createGoal({
          title,
          metric,
          exerciseId: exercise?.id ?? null,
          startValue: roundTo(start),
          targetValue: target,
          startDate,
          targetDate,
          direction,
          status: 'active',
        });
        return {
          label: `新建目标 ${created.title}`,
          payload: {
            id: created.id,
            title: created.title,
            metric: GOAL_METRIC_LABEL[created.metric],
            startValue: created.startValue,
            targetValue: created.targetValue,
            startDate: created.startDate,
            targetDate: created.targetDate,
            direction: created.direction,
            status: GOAL_STATUS_LABEL[created.status],
            note_msg: '已经写进目标',
          },
        };
      },
    },
  };
}

/**
 * 起点值没给时按库里的当前记录推算。
 *
 * 复用的是**已经存在的权威口径**：体重/体脂/周容量取 `getAIContextSnapshot()`
 * （和工具 `get_goals` 的 `current` 同一个来源），动作类的取
 * `computeRecord(getExerciseHistory(...))`（和 `goalCurrent` 里那一支等价）。
 * 不新写一套「当前值」，否则状态卡说 71.2、目标说 70.8。
 */
async function deriveStartValue(
  metric: GoalMetric,
  exercise: Exercise | null,
): Promise<{ value: number } | { error: string }> {
  if (metric === 'exercise_1rm' || metric === 'exercise_max_weight') {
    if (!exercise) return { error: '动作类目标要先给 exercise' };
    const rec = computeRecord(await getExerciseHistory(exercise.id));
    const v = metric === 'exercise_max_weight' ? rec.maxWeight : rec.bestE1RM;
    if (v === null || v <= 0) {
      return { error: `「${exercise.name}」还没有可用的重量记录，先把起点值明确给出来` };
    }
    return { value: roundTo(v) };
  }

  const snap = await getAIContextSnapshot();
  if (metric === 'weight') {
    return snap.weight ? { value: snap.weight.value } : { error: '库里还没有体重记录，先把起点值明确给出来' };
  }
  if (metric === 'body_fat') {
    return snap.bodyFat ? { value: snap.bodyFat.value } : { error: '库里还没有体脂记录，先把起点值明确给出来' };
  }
  const last = snap.weeks[snap.weeks.length - 1];
  return last
    ? { value: Math.round(last.volumeKg) }
    : { error: '还没有训练记录，算不出周容量，先把起点值明确给出来' };
}

async function planUpdateGoalStatus(args: Args): Promise<PrepareResult> {
  const NAME = 'update_goal_status';
  const LABEL = '改目标状态';
  const q = readString(args, 'goal');
  if (q === null) return plain(NAME, LABEL, { error: '必须给 goal（目标名或 id）' });
  const status = readEnum(args, 'status', GOAL_STATUSES);
  if (status === null) return plain(NAME, LABEL, { error: '必须给 status' });
  if (status === 'bad') {
    return plain(NAME, LABEL, { error: `不认识的状态。可选：${GOAL_STATUSES.join('、')}` });
  }

  const m = resolveGoal(q, await listGoals(true));
  if (!m.ok) return plain(NAME, LABEL, { error: m.error, ...(m.candidates.length > 0 ? { candidates: m.candidates } : {}) });
  const goal = m.goal;
  if (goal.status === status) {
    // 无事可做时不要弹卡 —— 一次没有必要的确认会训练用户闭眼点确认
    return plain(
      NAME,
      LABEL,
      { note: `「${goal.title}」已经是${GOAL_STATUS_LABEL[status]}了，没有改动` },
      true,
    );
  }

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '改目标状态',
      label: `目标「${goal.title}」${GOAL_STATUS_LABEL[status]}`,
      rows: [
        { label: '目标', value: goal.title },
        { label: '指标', value: GOAL_METRIC_LABEL[goal.metric] },
        { label: '状态', from: GOAL_STATUS_LABEL[goal.status], value: GOAL_STATUS_LABEL[status] },
      ],
      apply: async () => {
        // 走 repo 的状态补丁：标成达成时写下达标日和收进成就的时间，
        // 而不是只改一个 status —— 否则回顾页没有「哪天做到的」
        await setGoalStatus(goal.id, status);
        const after = await getGoal(goal.id);
        return {
          label: `目标「${goal.title}」${GOAL_STATUS_LABEL[status]}`,
          payload: {
            id: goal.id,
            title: goal.title,
            status: after ? GOAL_STATUS_LABEL[after.status] : GOAL_STATUS_LABEL[status],
            note_msg: '已经写进目标',
          },
        };
      },
    },
  };
}

const GOAL_EDIT_FIELDS = ['goal', 'title', 'targetValue', 'targetDate', 'direction'];

/**
 * 改目标设定。起点值和开始日期**刻意不支持** ——
 * 起点是创建那一刻的读数（进度百分比的分母），后改等于把「已经走了多远」
 * 重算一遍；开始日期则决定趋势窗口和目标期长度。
 * 这两项要变，正确做法是「再来一次」建一个新目标。
 */
async function planUpdateGoal(args: Args): Promise<PrepareResult> {
  const NAME = 'update_goal';
  const LABEL = '改目标';
  const q = readString(args, 'goal');
  if (q === null) return plain(NAME, LABEL, { error: '必须给 goal（目标名或 id）' });

  const m = resolveGoal(q, await listGoals(true));
  if (!m.ok) {
    return plain(NAME, LABEL, {
      error: m.error,
      ...(m.candidates.length > 0 ? { candidates: m.candidates } : {}),
    });
  }
  const goal = m.goal;
  const unit = GOAL_METRIC_UNIT[goal.metric];
  const patch: Partial<Goal> = {};
  const rows: WriteRow[] = [];

  const title = readString(args, 'title');
  if (title !== null && title !== goal.title) {
    patch.title = title;
    rows.push({ label: '名字', from: goal.title, value: title });
  }

  const target = readNumber(args, 'targetValue');
  if (target === 'bad') return plain(NAME, LABEL, { error: 'targetValue 要是数字' });
  if (target !== null) {
    const err = rangeError(
      target,
      GOAL_VALUE_RANGE[goal.metric][0],
      GOAL_VALUE_RANGE[goal.metric][1],
      '目标值',
    );
    if (err !== null) return plain(NAME, LABEL, { error: err });
    if (target !== goal.targetValue) {
      patch.targetValue = target;
      rows.push({
        label: '目标值',
        from: `${goal.targetValue}${unit}`,
        value: `${target}${unit}`,
      });
    }
  }

  const direction = readEnum(args, 'direction', ['increase', 'decrease'] as const);
  if (direction === 'bad') {
    return plain(NAME, LABEL, { error: 'direction 只能是 increase 或 decrease' });
  }
  if (direction !== null && direction !== goal.direction) {
    patch.direction = direction;
    rows.push({
      label: '方向',
      from: goal.direction === 'increase' ? '往上' : '往下',
      value: direction === 'increase' ? '往上' : '往下',
    });
  }

  if (args['targetDate'] !== undefined && args['targetDate'] !== null) {
    const d = readDateOrError(args, 'targetDate');
    if (typeof d === 'string') return plain(NAME, LABEL, { error: d });
    const targetDate = toDateStr(d);
    if (targetDate < goal.startDate) {
      return plain(NAME, LABEL, {
        error: `新的截止日期 ${targetDate} 早于目标开始日期 ${goal.startDate}`,
      });
    }
    if (targetDate !== goal.targetDate) {
      patch.targetDate = targetDate;
      rows.push({ label: '截止', from: goal.targetDate, value: targetDate });
    }
  }

  // 方向换了、目标值没给时，新旧组合可能是反的（往上却设了个低于起点的目标）
  const nextDir = patch.direction ?? goal.direction;
  const nextTarget = patch.targetValue ?? goal.targetValue;
  if (nextDir === 'increase' && nextTarget < goal.startValue) {
    return plain(NAME, LABEL, {
      error: `方向是往上，但目标值 ${nextTarget} 低于起点值 ${goal.startValue}`,
    });
  }
  if (nextDir === 'decrease' && nextTarget > goal.startValue) {
    return plain(NAME, LABEL, {
      error: `方向是往下，但目标值 ${nextTarget} 高于起点值 ${goal.startValue}`,
    });
  }

  if (rows.length === 0) {
    return plain(NAME, LABEL, { note: `「${goal.title}」没有改动` }, true);
  }

  const ignored = extraFields(args, GOAL_EDIT_FIELDS);
  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '修改目标',
      label: `修改目标「${goal.title}」`,
      rows,
      ...(ignored.length > 0 ? { warning: ignoredNote(ignored) } : {}),
      apply: async () => {
        await updateGoal(goal.id, patch);
        const after = await getGoal(goal.id);
        return {
          label: `修改目标「${goal.title}」`,
          payload: {
            id: goal.id,
            title: after?.title ?? goal.title,
            targetValue: after?.targetValue ?? goal.targetValue,
            targetDate: after?.targetDate ?? goal.targetDate,
            direction: after?.direction ?? goal.direction,
            status: after ? GOAL_STATUS_LABEL[after.status] : GOAL_STATUS_LABEL[goal.status],
            note_msg: '已经写进目标',
          },
        };
      },
    },
  };
}

/**
 * 写/改回顾备注。`text` 允许空字符串（= 清空），所以不能用 readString ——
 * 那个函数把空串当「没给」。
 */
async function planSetGoalReview(args: Args): Promise<PrepareResult> {
  const NAME = 'set_goal_review';
  const LABEL = '写回顾备注';
  const q = readString(args, 'goal');
  if (q === null) return plain(NAME, LABEL, { error: '必须给 goal（目标名或 id）' });
  const raw = args['text'];
  if (typeof raw !== 'string') return plain(NAME, LABEL, { error: '必须给 text（备注文本）' });
  const text = raw.trim();

  const m = resolveGoal(q, await listGoals(true));
  if (!m.ok) {
    return plain(NAME, LABEL, {
      error: m.error,
      ...(m.candidates.length > 0 ? { candidates: m.candidates } : {}),
    });
  }
  const goal = m.goal;
  const current = (goal.review ?? '').trim();
  if (text === current) {
    return plain(NAME, LABEL, { note: `「${goal.title}」的回顾备注没有变化，未改动` }, true);
  }

  return {
    kind: 'confirm',
    intent: {
      tool: NAME,
      title: '回顾备注',
      label: `写「${goal.title}」的回顾备注`,
      rows: [
        { label: '目标', value: goal.title },
        { label: '备注', from: current || '（空）', value: text || '（清空）' },
      ],
      apply: async () => {
        await setGoalReview(goal.id, text, 'ai');
        return {
          label: `写「${goal.title}」的回顾备注`,
          payload: {
            id: goal.id,
            title: goal.title,
            review: text,
            note_msg: '已经写进目标，旧的版本保留在修改记录里',
          },
        };
      },
    },
  };
}

/**
 * 把模型提议的一条长期记忆变成确认卡。
 *
 * 和别处的写工具一样，plan 只解析、不写；`apply` 里还会再查一次重 ——
 * 卡出现到用户点确认之间，记忆页可能刚好加过同一条。
 */
async function planSaveMemory(args: Args): Promise<PrepareResult> {
  const content = (readText(args, 'content').value ?? '').replace(/\s+/g, ' ').trim();
  if (content === '') {
    return plain('save_memory', '记一条长期记忆', {
      error: 'content 不能为空：用一句话写清要记住什么',
    });
  }
  if (content.length > MAX_MEMORY_CHARS) {
    return plain('save_memory', '记一条长期记忆', {
      error: `一条记忆最多 ${MAX_MEMORY_CHARS} 字，把次要的细节去掉，只留最关键的一句`,
    });
  }

  const category = readEnum(args, 'category', AI_MEMORY_CATEGORIES);
  if (category === null || category === 'bad') {
    return plain('save_memory', '记一条长期记忆', {
      error: `category 必须是 ${AI_MEMORY_CATEGORIES.join(' / ')} 之一`,
    });
  }

  const extras = extraFields(args, ['content', 'category']);
  const existing = (await listAIMemories()).find((m) => m.content === content);
  if (existing) {
    return plain(
      'save_memory',
      '记一条长期记忆',
      {
        error: '这条已经记过了，没有重复写入',
        existing: { id: existing.id, content: existing.content },
      },
      true,
    );
  }

  return {
    kind: 'confirm',
    intent: {
      tool: 'save_memory',
      title: '记住这件事',
      label: '长期记忆',
      rows: [
        { label: '类别', value: AI_MEMORY_CATEGORY_LABEL[category] },
        { label: '内容', value: content },
      ],
      note:
        extras.length > 0
          ? `${ignoredNote(extras)}。确认后写入长期记忆，以后每次对话都会带上。`
          : '确认后写入长期记忆，以后每次对话都会带上。没有点确认之前，数据库不会有任何变化。',
      apply: async () => {
        const again = (await listAIMemories()).find((m) => m.content === content);
        if (again) {
          return {
            ok: false,
            label: '长期记忆',
            payload: { error: '这条已经记过了，没有重复写入', existingId: again.id },
          };
        }
        const memory = await createAIMemory({ content, category });
        return {
          label: '长期记忆',
          payload: {
            saved: {
              id: memory.id,
              content: memory.content,
              category: AI_MEMORY_CATEGORY_LABEL[memory.category],
            },
            note_msg: '已写入长期记忆，以后每次对话都会带上',
          },
        };
      },
    },
  };
}

/** 写工具的 plan 名单。`prepareWrite` 只认这张表 */
const WRITE_PLANS: Record<string, (args: Args) => Promise<PrepareResult>> = {
  create_exercise: planCreateExercise,
  update_exercise: planUpdateExercise,
  log_workout: planLogWorkout,
  append_to_session: planAppendToSession,
  upsert_body_metric: planUpsertBodyMetric,
  upsert_measure: planUpsertMeasure,
  create_measure_type: planCreateMeasureType,
  update_measure_type: planUpdateMeasureType,
  create_derived_metric: planCreateDerivedMetric,
  update_derived_metric: planUpdateDerivedMetric,
  create_goal: planCreateGoal,
  update_goal_status: planUpdateGoalStatus,
  update_goal: planUpdateGoal,
  set_goal_review: planSetGoalReview,
  save_memory: planSaveMemory,
  create_training_plan: planCreateTrainingPlan,
  update_training_plan: planUpdateTrainingPlan,
};

const WRITE_LABELS: Record<string, string> = {
  create_exercise: '新增动作',
  update_exercise: '修改动作',
  log_workout: '补录训练',
  append_to_session: '追加到已有训练',
  upsert_body_metric: '补录身体数据',
  upsert_measure: '补录身体指标',
  create_measure_type: '新增指标',
  update_measure_type: '修改指标',
  create_derived_metric: '建自动指标',
  update_derived_metric: '改自动指标',
  create_goal: '新建目标',
  update_goal_status: '修改目标状态',
  update_goal: '修改目标',
  set_goal_review: '写回顾备注',
  save_memory: '记入长期记忆',
  create_training_plan: '新建训练计划',
  update_training_plan: '修改训练计划',
};

/**
 * 把一次写调用解析成一个待确认的意图。**永远不抛**（同 `runTool` 的理由）。
 *
 * 只解析，不写。真正写下去的是返回的 `intent.apply`，而调用方要先拿到用户的确认。
 */
export async function prepareWrite(name: string, args: Args | null): Promise<PrepareResult> {
  const label = WRITE_LABELS[name] ?? '写操作';
  const plan = WRITE_PLANS[name];
  if (!plan) return plain(name, label, { error: `没有名为「${name}」的写工具` });
  if (args === null) {
    return plain(name, label, {
      error: '参数不是完整的 JSON（响应可能被截断了），请重新发起这次写入',
    });
  }
  try {
    return await plan(args);
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : '处理这次写入时出错';
    return plain(name, label, { error: message });
  }
}



type Handler = (args: Args) => Promise<ToolOutcome>;

const HANDLERS: Record<string, { handler: Handler; label: string }> = {
  search_exercises: { handler: toolSearchExercises, label: '搜索动作' },
  get_workouts: { handler: toolGetWorkouts, label: '查训练记录' },
  get_exercise_history: { handler: toolGetExerciseHistory, label: '查动作历史' },
  get_training_stats: { handler: toolGetTrainingStats, label: '查训练量' },
  get_body_metrics: { handler: toolGetBodyMetrics, label: '查身体数据' },
  get_measurements: { handler: toolGetMeasurements, label: '查身体指标' },
  get_goals: { handler: toolGetGoals, label: '查目标' },
  list_training_plans: { handler: toolGetTrainingPlans, label: '查训练计划' },
};

/**
 * 工具的中文名。给界面用 —— 调用还没返回时也要先上屏一行「正在查训练记录」，
 * 而那时候 `runTool` 的结果（带更具体的一行摘要）还没有。
 */
export function toolLabel(name: string): string {
  return HANDLERS[name]?.label ?? WRITE_LABELS[name] ?? '调用工具';
}

/**
 * 执行一次工具调用。**永远不抛**：任何失败都变成一条 `ok:false` 的结果回到模型，
 * 让它有机会改参数重试。抛出去的话整轮对话就断了，用户看到的是「请求失败」，
 * 而模型其实只差一个日期格式。
 *
 * `args` 为 null 表示流里的参数 JSON 被截断了 —— 这种情况不能瞎猜参数，
 * 直接告诉模型重来一次。
 */
export async function runTool(name: string, args: Args | null): Promise<ToolCallResult> {
  const fallbackLabel = toolLabel(name);

  // 防御，不是主路径：写工具由 `prepareWrite` 走。少了这一条，下面那句
  // 「没有名为 X 的工具」会附上一份**包含 X** 的可用工具清单，自相矛盾
  if (isWriteTool(name)) {
    return {
      name,
      ok: false,
      label: fallbackLabel,
      json: JSON.stringify({
        error: '写操作不能直接执行，必须先把改动提给用户确认',
      }),
    };
  }

  if (args === null) {
    return {
      name,
      ok: false,
      label: fallbackLabel,
      json: JSON.stringify({
        error: '参数不是完整的 JSON（响应可能被截断了），请重新发起这次查询',
      }),
    };
  }

  const entry = HANDLERS[name];
  if (!entry) {
    return {
      name,
      ok: false,
      label: fallbackLabel,
      json: JSON.stringify({
        error: `没有名为「${name}」的工具`,
        available: AI_TOOL_NAMES,
      }),
    };
  }

  try {
    const outcome = await entry.handler(args);
    return {
      name,
      ok: outcome.ok ?? true,
      label: outcome.label,
      json: encodeToolResult(outcome.payload),
    };
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : '工具执行失败';
    return {
      name,
      ok: false,
      label: fallbackLabel,
      json: JSON.stringify({ error: message }),
    };
  }
}
