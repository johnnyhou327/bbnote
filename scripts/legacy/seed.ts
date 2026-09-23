/**
 * ⚠️ 冻结的参考实现 —— 永远不要编辑这个文件。
 *
 * 这是原生化改造（Capacitor 装壳 + 数据层换成 SQLite）之前的 Dexie 实现，
 * 逐字节复制自 git 提交 e8fb97d 的 src/db/{repo,db,seed}.ts。只做了两处与行为
 * 无关的改动：加了这段头注释，以及把 import 路径指向 ../../src/db/types 与
 * ../../src/lib/*。db.ts 另有一处，见该文件自己的注释。
 *
 * 它存在的唯一理由：scripts/parity.ts 让新实现和它跑同一串操作、再逐读比对。
 * 新实现与它的任何行为差异，都是这次移植引入的 bug。
 *
 * 为什么不直接拿 src/db/ 里的现成实现当参考：移植是分段的（S1–S7），中途
 * src/db/repo.ts 会长时间处在「一半 Dexie 一半 SQLite」的状态 —— 拿它当基准
 * 等于拿半成品当标尺。
 *
 * 为什么必须连那些看起来像 bug 的行为一起冻结：移植的目标正是逐条保住它们。
 * 软删除的行计入 count()、唯一索引不含 deletedAt、update() 只改传进来的列、
 * 导入时吞掉 ConstraintError —— 每一条都有断言守着，而「顺手改对」是这次移植
 * 最容易犯的错（见计划里「必须照抄、不能顺手改对」那张表）。
 *
 * 有意共享 src/db/types.ts 与 src/lib/*：冻结的是存储行为，不是类型契约。
 * 共享类型，两份实现的读取结果才能直接 deep-equal 比对，不必写归一化补丁。
 */

import { SINGLE_COMPONENT_KEY } from '../../src/db/types';
import type {
  Equipment,
  Exercise,
  MeasureCategory,
  MeasureComponent,
  MeasureType,
  MetricType,
  MuscleGroup,
} from '../../src/db/types';

/**
 * 内置种子数据（动作库、身体指标库）。
 *
 * id 用固定字符串而非 UUID，这样重复播种是幂等的 —— 用随机 UUID 的话
 * 每次启动都会插一批新条目进来，用户的库会被重复项淹没。
 */
const SEED_ID_PREFIX = 'seed:';

interface SeedSpec {
  key: string;
  name: string;
  nameEn: string;
  muscleGroup: MuscleGroup;
  secondaryMuscles?: MuscleGroup[];
  equipment: Equipment;
  metricType?: MetricType;
}

const SEED_SPECS: SeedSpec[] = [
  // ── 腿 ──────────────────────────────────────────────
  { key: 'squat', name: '杠铃深蹲', nameEn: 'Barbell Back Squat', muscleGroup: 'legs', secondaryMuscles: ['glutes', 'core'], equipment: 'barbell' },
  { key: 'front-squat', name: '颈前深蹲', nameEn: 'Front Squat', muscleGroup: 'legs', secondaryMuscles: ['core'], equipment: 'barbell' },
  { key: 'leg-press', name: '腿举', nameEn: 'Leg Press', muscleGroup: 'legs', equipment: 'machine' },
  { key: 'romanian-dl', name: '罗马尼亚硬拉', nameEn: 'Romanian Deadlift', muscleGroup: 'legs', secondaryMuscles: ['glutes', 'back'], equipment: 'barbell' },
  { key: 'leg-curl', name: '腿弯举', nameEn: 'Leg Curl', muscleGroup: 'legs', equipment: 'machine' },
  { key: 'leg-extension', name: '腿屈伸', nameEn: 'Leg Extension', muscleGroup: 'legs', equipment: 'machine' },
  { key: 'walking-lunge', name: '哑铃行走箭步蹲', nameEn: 'Walking Lunge', muscleGroup: 'legs', secondaryMuscles: ['glutes'], equipment: 'dumbbell' },
  { key: 'calf-raise', name: '站姿提踵', nameEn: 'Standing Calf Raise', muscleGroup: 'legs', equipment: 'machine' },
  { key: 'hip-thrust', name: '臀推', nameEn: 'Barbell Hip Thrust', muscleGroup: 'glutes', equipment: 'barbell' },

  // ── 胸 ──────────────────────────────────────────────
  { key: 'bench', name: '杠铃卧推', nameEn: 'Barbell Bench Press', muscleGroup: 'chest', secondaryMuscles: ['shoulders', 'arms'], equipment: 'barbell' },
  { key: 'incline-bench', name: '上斜杠铃卧推', nameEn: 'Incline Bench Press', muscleGroup: 'chest', secondaryMuscles: ['shoulders'], equipment: 'barbell' },
  { key: 'db-bench', name: '哑铃卧推', nameEn: 'Dumbbell Bench Press', muscleGroup: 'chest', secondaryMuscles: ['arms'], equipment: 'dumbbell' },
  { key: 'db-incline', name: '上斜哑铃卧推', nameEn: 'Incline Dumbbell Press', muscleGroup: 'chest', secondaryMuscles: ['shoulders'], equipment: 'dumbbell' },
  { key: 'cable-fly', name: '绳索夹胸', nameEn: 'Cable Crossover', muscleGroup: 'chest', equipment: 'cable' },
  { key: 'pec-deck', name: '蝴蝶机夹胸', nameEn: 'Pec Deck', muscleGroup: 'chest', equipment: 'machine' },
  { key: 'dip', name: '双杠臂屈伸', nameEn: 'Dip', muscleGroup: 'chest', secondaryMuscles: ['arms'], equipment: 'bodyweight', metricType: 'reps_only' },
  { key: 'pushup', name: '俯卧撑', nameEn: 'Push-up', muscleGroup: 'chest', secondaryMuscles: ['arms'], equipment: 'bodyweight', metricType: 'reps_only' },

  // ── 背 ──────────────────────────────────────────────
  { key: 'deadlift', name: '硬拉', nameEn: 'Conventional Deadlift', muscleGroup: 'back', secondaryMuscles: ['legs', 'glutes'], equipment: 'barbell' },
  { key: 'pullup', name: '引体向上', nameEn: 'Pull-up', muscleGroup: 'back', secondaryMuscles: ['arms'], equipment: 'bodyweight', metricType: 'reps_only' },
  { key: 'chinup', name: '反手引体向上', nameEn: 'Chin-up', muscleGroup: 'back', secondaryMuscles: ['arms'], equipment: 'bodyweight', metricType: 'reps_only' },
  { key: 'lat-pulldown', name: '高位下拉', nameEn: 'Lat Pulldown', muscleGroup: 'back', secondaryMuscles: ['arms'], equipment: 'machine' },
  { key: 'barbell-row', name: '杠铃划船', nameEn: 'Barbell Row', muscleGroup: 'back', secondaryMuscles: ['arms'], equipment: 'barbell' },
  { key: 'db-row', name: '单臂哑铃划船', nameEn: 'One-arm Dumbbell Row', muscleGroup: 'back', secondaryMuscles: ['arms'], equipment: 'dumbbell' },
  { key: 'seated-row', name: '坐姿绳索划船', nameEn: 'Seated Cable Row', muscleGroup: 'back', equipment: 'cable' },
  { key: 'face-pull', name: '面拉', nameEn: 'Face Pull', muscleGroup: 'back', secondaryMuscles: ['shoulders'], equipment: 'cable' },
  { key: 'shrug', name: '杠铃耸肩', nameEn: 'Barbell Shrug', muscleGroup: 'back', equipment: 'barbell' },

  // ── 肩 ──────────────────────────────────────────────
  { key: 'ohp', name: '站姿杠铃推举', nameEn: 'Overhead Press', muscleGroup: 'shoulders', secondaryMuscles: ['core'], equipment: 'barbell' },
  { key: 'db-shoulder-press', name: '坐姿哑铃推举', nameEn: 'Dumbbell Shoulder Press', muscleGroup: 'shoulders', equipment: 'dumbbell' },
  { key: 'lateral-raise', name: '哑铃侧平举', nameEn: 'Lateral Raise', muscleGroup: 'shoulders', equipment: 'dumbbell' },
  { key: 'rear-delt-fly', name: '俯身飞鸟', nameEn: 'Rear Delt Fly', muscleGroup: 'shoulders', equipment: 'dumbbell' },
  { key: 'upright-row', name: '直立划船', nameEn: 'Upright Row', muscleGroup: 'shoulders', equipment: 'barbell' },

  // ── 手臂 ────────────────────────────────────────────
  { key: 'barbell-curl', name: '杠铃弯举', nameEn: 'Barbell Curl', muscleGroup: 'arms', equipment: 'barbell' },
  { key: 'db-curl', name: '哑铃弯举', nameEn: 'Dumbbell Curl', muscleGroup: 'arms', equipment: 'dumbbell' },
  { key: 'hammer-curl', name: '锤式弯举', nameEn: 'Hammer Curl', muscleGroup: 'arms', equipment: 'dumbbell' },
  { key: 'preacher-curl', name: '牧师凳弯举', nameEn: 'Preacher Curl', muscleGroup: 'arms', equipment: 'machine' },
  { key: 'tricep-pushdown', name: '绳索下压', nameEn: 'Tricep Pushdown', muscleGroup: 'arms', equipment: 'cable' },
  { key: 'skull-crusher', name: '仰卧臂屈伸', nameEn: 'Skull Crusher', muscleGroup: 'arms', equipment: 'barbell' },
  { key: 'overhead-ext', name: '过顶臂屈伸', nameEn: 'Overhead Tricep Extension', muscleGroup: 'arms', equipment: 'dumbbell' },

  // ── 核心 ────────────────────────────────────────────
  { key: 'plank', name: '平板支撑', nameEn: 'Plank', muscleGroup: 'core', equipment: 'bodyweight', metricType: 'time' },
  { key: 'weighted-plank', name: '负重平板支撑', nameEn: 'Weighted Plank', muscleGroup: 'core', equipment: 'other', metricType: 'weight_time' },
  { key: 'hanging-leg-raise', name: '悬垂举腿', nameEn: 'Hanging Leg Raise', muscleGroup: 'core', equipment: 'bodyweight', metricType: 'reps_only' },
  { key: 'cable-crunch', name: '绳索卷腹', nameEn: 'Cable Crunch', muscleGroup: 'core', equipment: 'cable' },
  { key: 'ab-wheel', name: '健腹轮', nameEn: 'Ab Wheel Rollout', muscleGroup: 'core', equipment: 'other', metricType: 'reps_only' },

  // ── 有氧 ────────────────────────────────────────────
  { key: 'treadmill', name: '跑步机', nameEn: 'Treadmill', muscleGroup: 'cardio', equipment: 'machine', metricType: 'time' },
  { key: 'rowing-machine', name: '划船机', nameEn: 'Rowing Machine', muscleGroup: 'cardio', equipment: 'machine', metricType: 'time' },
  { key: 'stair-master', name: '爬楼机', nameEn: 'Stair Master', muscleGroup: 'cardio', equipment: 'machine', metricType: 'time' },
];

export function buildSeedExercises(now: number): Exercise[] {
  return SEED_SPECS.map((spec) => ({
    id: `${SEED_ID_PREFIX}${spec.key}`,
    name: spec.name,
    nameEn: spec.nameEn,
    muscleGroup: spec.muscleGroup,
    secondaryMuscles: spec.secondaryMuscles ?? [],
    equipment: spec.equipment,
    metricType: spec.metricType ?? 'weight_reps',
    isArchived: false,
    isSeed: true,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }));
}

export function isSeedId(id: string): boolean {
  return id.startsWith(SEED_ID_PREFIX);
}

// ─────────────────────────────────────────────────────────
// 身体指标库
// ─────────────────────────────────────────────────────────

interface SeedMeasureSpec {
  key: string;
  label: string;
  unit: string;
  category: MeasureCategory;
  /** 分项。留空即单值指标。同一项测量必然同时产出的数值才放一起 */
  components?: MeasureComponent[];
  decimals?: number;
  /** 是否默认出现在每日记录里。只有最大握力默认开着，其余等用户从库里挑 */
  isTracked?: boolean;
}

/**
 * 内置指标库。挑的是体检和健身里最常被记录的那些，覆盖四类：
 * 训练相关、心肺、围度、血液代谢。
 *
 * 内置的 key 用语义命名（left / right），因为它们是固定的、不会变的；
 * 用户自建的指标用位置式 c1…cN —— 把「左手」这类输入转成 key 的话，
 * 一个错别字会被永久焊死在已存的数值上，而 key 又不可改。
 */
const SEED_MEASURE_SPECS: SeedMeasureSpec[] = [
  // ── 训练相关 ────────────────────────────────────────
  {
    key: 'grip',
    label: '最大握力',
    unit: 'kg',
    category: 'training',
    components: [
      { key: 'left', label: '左手' },
      { key: 'right', label: '右手' },
    ],
    decimals: 1,
    isTracked: true,
  },

  // ── 心肺 ────────────────────────────────────────────
  { key: 'resting-hr', label: '静息心率', unit: '次/分', category: 'cardio', decimals: 0 },
  {
    key: 'bp',
    label: '血压',
    unit: 'mmHg',
    category: 'cardio',
    components: [
      { key: 'systolic', label: '收缩压' },
      { key: 'diastolic', label: '舒张压' },
    ],
    decimals: 0,
  },
  { key: 'spo2', label: '血氧饱和度', unit: '%', category: 'cardio', decimals: 0 },
  { key: 'vital-capacity', label: '肺活量', unit: 'mL', category: 'cardio', decimals: 0 },

  // ── 围度 ────────────────────────────────────────────
  // 各自独立成项，而不是合成一个「围度」指标：想只记腰围的人
  // 不该被迫连胸围一起加进每日记录
  { key: 'waist', label: '腰围', unit: 'cm', category: 'girth', decimals: 1 },
  { key: 'chest', label: '胸围', unit: 'cm', category: 'girth', decimals: 1 },
  { key: 'hip', label: '臀围', unit: 'cm', category: 'girth', decimals: 1 },
  { key: 'arm', label: '臂围', unit: 'cm', category: 'girth', decimals: 1 },
  { key: 'thigh', label: '大腿围', unit: 'cm', category: 'girth', decimals: 1 },

  // ── 血液代谢 ────────────────────────────────────────
  { key: 'glucose', label: '空腹血糖', unit: 'mmol/L', category: 'blood', decimals: 1 },
  {
    key: 'lipid',
    label: '血脂四项',
    unit: 'mmol/L',
    category: 'blood',
    components: [
      { key: 'tc', label: '总胆固醇' },
      { key: 'tg', label: '甘油三酯' },
      { key: 'hdl', label: 'HDL-C' },
      { key: 'ldl', label: 'LDL-C' },
    ],
    decimals: 2,
  },
  { key: 'uric-acid', label: '尿酸', unit: 'μmol/L', category: 'blood', decimals: 0 },

  // ── 其他 ────────────────────────────────────────────
  { key: 'body-temp', label: '体温', unit: '°C', category: 'other', decimals: 1 },
];

export function buildSeedMeasureTypes(now: number): MeasureType[] {
  return SEED_MEASURE_SPECS.map((spec, i) => ({
    id: `${SEED_ID_PREFIX}${spec.key}`,
    label: spec.label,
    unit: spec.unit,
    components: spec.components ?? [{ key: SINGLE_COMPONENT_KEY, label: '' }],
    decimals: spec.decimals ?? 1,
    category: spec.category,
    isTracked: spec.isTracked ?? false,
    isArchived: false,
    isSeed: true,
    sortOrder: i,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }));
}
