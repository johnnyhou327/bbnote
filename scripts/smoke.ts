/**
 * 冒烟测试：在 Node 里用 fake-indexeddb 跑完整的数据层与算法。
 *
 * 存在的理由：TypeScript 编译通过不代表运行时能跑。Dexie 的复合索引和唯一索引
 * 写错会在建库时直接抛异常 —— 那是白屏级别的故障，而且只有在真机上第一次打开
 * 才会暴露。与其等人肉发现，不如在这里跑一遍。
 *
 * 必须最先导入 fake-indexeddb：Dexie 在构造时就读取全局 indexedDB，
 * 导入顺序反了会拿到 undefined。
 */
import './tz';

import 'fake-indexeddb/auto';

import { readFileSync } from 'node:fs';

import { db } from '../src/db/db';
import {
  DEFAULT_TRACKED_EXERCISE_IDS,
  MAX_TRACKED_EXERCISES,
  addSet,
  addWorkoutExercise,
  appendAIMessage,
  bootstrap,
  createAIProvider,
  createAIThread,
  createExercise,
  createGoal,
  createMeasureType,
  deleteAIProvider,
  deleteAIThread,
  deleteBodyMetric,
  deleteExercise,
  deleteMeasure,
  deleteMeasureType,
  deleteSession,
  discardSession,
  exportBackup,
  finishSession,
  getActiveProvider,
  getActiveSession,
  getAIContextSnapshot,
  getAIThread,
  getBodyMetricByDate,
  getExerciseHistory,
  getLastSessionTemplate,
  getMeasureType,
  getSettings,
  getTrackedRecords,
  getTrainingStats,
  importBackup,
  listAIMessages,
  listAIProviders,
  listAIThreads,
  listBodyMetrics,
  listExercises,
  listMeasureTypes,
  listMeasures,
  listMeasuresByDate,
  listMeasuresByType,
  listSessions,
  listWorkoutExercises,
  MAX_VOLUME_WEEKS,
  newId,
  removeWorkoutExercise,
  renameComponentLabel,
  resolveTrackedExerciseIds,
  setActiveProvider,
  setExerciseArchived,
  setMeasureTypeTracked,
  setTrackedExerciseIds,
  startSession,
  startSessionWithExercises,
  updateExercise,
  updateMeasureType,
  updateSession,
  updateSet,
  upsertBodyMetric,
  upsertMeasure,
} from '../src/db/repo';
import { seedId, seedKeyOf } from '../src/db/seed';
import { EXERCISE_GUIDES, guideFor } from '../src/db/exerciseNotes';
import {
  ANTERIOR_SHAPES,
  BODY_VIEWBOX,
  HEAT_RAMP,
  MUSCLE_TO_GROUP,
  NEUTRAL_MUSCLE_KEYS,
  POSTERIOR_SHAPES,
  SHAPE_MUSCLE_KEYS,
  heatColorOf,
} from '../src/components/bodyData';
import type { MuscleIntensityLevel } from '../src/lib/calc';
import {
  MAX_CONTEXT_CHARS,
  buildFirstUserMessage,
  buildSystemPrompt,
  buildTurns,
  formatAIContext,
  type AIContextSnapshot,
} from '../src/lib/aiContext';
import {
  LLMError,
  buildRequest,
  describeLLMError,
  extractDelta,
  extractStreamError,
  isStreamEnd,
  normalizeBaseUrl,
  readErrorBody,
  type ChatTurn,
  type LLMConfig,
} from '../src/lib/llm';
import { createSSEDecoder, type SSEFrame } from '../src/lib/sse';
import {
  SECONDARY_MUSCLE_WEIGHT,
  MUSCLE_LEVEL_LABEL,
  WEEKLY_SET_BAND,
  bmi,
  bySetOrder,
  computeRecord,
  detectPR,
  estimate1RM,
  goalProgress,
  movingAverage,
  muscleIntensity,
  muscleLoadWindow,
  muscleWeightsOf,
  roundTo,
  sessionTimeTotals,
  summarizeRecords,
  totalVolume,
  weeklyBuckets,
  type MuscleLoadWindow,
} from '../src/lib/calc';
import {
  addDays,
  backupFilename,
  daysBetween,
  humanDay,
  recentDayRange,
  startOfWeek,
  toDateStr,
  weekKey,
} from '../src/lib/date';
import {
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  type Exercise,
  type Goal,
  type MuscleGroup,
  type SessionStatus,
  type SetEntry,
  type WorkoutSession,
} from '../src/db/types';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function eq(name: string, actual: unknown, expected: unknown) {
  check(name, Object.is(actual, expected), `期望 ${String(expected)}，实际 ${String(actual)}`);
}

function near(name: string, actual: number | null, expected: number, tol = 0.01) {
  check(
    name,
    actual !== null && Math.abs(actual - expected) < tol,
    `期望约 ${expected}，实际 ${String(actual)}`,
  );
}

async function main() {
  console.log('\n▸ 初始化与种子数据');
  await bootstrap();
  const exercises = await listExercises();
  check(`播种了内置动作（${exercises.length} 个）`, exercises.length >= 40);
  check('内置动作带中文名', exercises.some((e) => e.name === '杠铃深蹲'));
  check('自重动作的记录方式正确', exercises.find((e) => e.name === '引体向上')?.metricType === 'reps_only');
  check('平板支撑是纯计时动作', exercises.find((e) => e.name === '平板支撑')?.metricType === 'time');

  const measureTypes = await listMeasureTypes(true);
  check(`播种了内置指标（${measureTypes.length} 个）`, measureTypes.length === 14);
  check('内置指标里有最大握力', measureTypes.some((t) => t.label === '最大握力'));
  const grip = measureTypes.find((t) => t.label === '最大握力')!;
  eq('最大握力是左右手两项', grip.components.length, 2);
  eq('最大握力单位是 kg', grip.unit, 'kg');
  const trackedSeed = measureTypes.filter((t) => t.isTracked);
  eq('内置指标里只有最大握力默认进每日记录', trackedSeed.length, 1);
  eq('默认进每日记录的就是最大握力', trackedSeed[0]?.id, grip.id);
  check('内置指标都带 isSeed', measureTypes.every((t) => t.isSeed));
  eq('单值指标的分项 key 是 value', measureTypes.find((t) => t.label === '静息心率')?.components[0]?.key, 'value');
  eq('血脂四项有四个分项', measureTypes.find((t) => t.label === '血脂四项')?.components.length, 4);

  // 重复播种必须幂等，否则每次启动动作库都会翻倍
  await bootstrap();
  const again = await listExercises();
  eq('重复播种不会新增动作', again.length, exercises.length);
  eq('重复播种不会新增指标', (await listMeasureTypes(true)).length, measureTypes.length);

  console.log('\n▸ 估算 1RM（Epley）');
  eq('1 次时直接返回实际重量', estimate1RM(100, 1), 100);
  near('100kg × 5 次', estimate1RM(100, 5), 116.67, 0.1);
  eq('13 次返回 null（高次数区间公式失真）', estimate1RM(60, 13), null);
  eq('重量为 0 返回 null', estimate1RM(0, 5), null);
  eq('次数为 0 返回 null', estimate1RM(100, 0), null);

  console.log('\n▸ 训练记录：动作、组、容量');
  const squat = exercises.find((e) => e.name === '杠铃深蹲')!;
  const pullup = exercises.find((e) => e.name === '引体向上')!;
  const session = await startSession('测试腿日');
  eq('开始训练后能查到进行中的训练', (await getActiveSession())?.id, session.id);

  const we = await addWorkoutExercise(session.id, squat.id);
  eq('动作名做了快照', we.exerciseNameSnapshot, '杠铃深蹲');

  const s1 = await addSet({ workoutExerciseId: we.id, sessionId: session.id, exerciseId: squat.id, weightKg: 100, reps: 5 });
  const s2 = await addSet({ workoutExerciseId: we.id, sessionId: session.id, exerciseId: squat.id, weightKg: 100, reps: 5 });
  eq('第一组序号为 1', s1.setIndex, 1);
  eq('第二组序号为 2', s2.setIndex, 2);

  const warmup = await addSet({
    workoutExerciseId: we.id, sessionId: session.id, exerciseId: squat.id,
    weightKg: 40, reps: 10, isWarmup: true,
  });
  const history = await getExerciseHistory(squat.id);
  eq('热身组不计入总容量', totalVolume(history), 100 * 5 + 100 * 5);

  console.log('\n▸ 个人纪录与破纪录判定');
  const recBefore = computeRecord(history.filter((h) => h.id !== s2.id));
  eq('历史最大重量', recBefore.maxWeight, 100);
  eq('热身组不参与 PR', Object.keys(recBefore.bestByReps).includes('10'), false);

  const notPR = detectPR(s2, history.filter((h) => h.id !== s2.id));
  eq('追平纪录不算破纪录', notPR.isWeightPR, false);

  const prSet = await addSet({ workoutExerciseId: we.id, sessionId: session.id, exerciseId: squat.id, weightKg: 110, reps: 3 });
  const historyAfter = await getExerciseHistory(squat.id);
  const prVerdict = detectPR(prSet, historyAfter.filter((h) => h.id !== prSet.id));
  eq('超过历史最大重量判定为破纪录', prVerdict.isWeightPR, true);
  eq('记录突破前的旧纪录', prVerdict.prevMaxWeight, 100);
  check('首练不误报 PR', (() => {
    const only = [prSet];
    return detectPR(prSet, only.filter((h) => h.id !== prSet.id)).isWeightPR === false;
  })());

  // ─────────────────────────────────────────────────────────
  // 破纪录判定：平手、加时赛、高次数
  //
  // 手搭的夹具，不走库：这里要验的是排序规则本身（谁比谁强、平手算谁的），
  // 塞进库里只会把上面「该动作累计 4 组」那类计数断言搅乱。
  // 数字取自用户实机上报的那一场：臀推 40×10 → 60×12 → 70×13，之后又补了一组 70×12。
  // ─────────────────────────────────────────────────────────
  let prSeq = 0;
  const mkPRSet = (weightKg: number, reps: number): SetEntry => {
    prSeq += 1;
    // 先造的 completedAt / setIndex 更小，也就是「先做到的」
    return {
      ...s1,
      id: `pr-fixture-${prSeq}`,
      weightKg,
      reps,
      setIndex: prSeq,
      completedAt: 1_700_000_000_000 + prSeq,
    };
  };

  const hip40 = mkPRSet(40, 10);
  const hip60 = mkPRSet(60, 12);
  const hip70x13 = mkPRSet(70, 13);
  const hip70x12 = mkPRSet(70, 12);
  // 候选组自己也在数组里，顺带验一下「排除自己」这步没漏
  const hipAll = [hip40, hip60, hip70x13, hip70x12];

  const v70x13 = detectPR(hip70x13, hipAll);
  eq('同重量多做一次，仍然判为重量 PB', v70x13.isWeightPR, true);
  eq('13 次也拿得到力量 PB', v70x13.isStrengthPR, true);

  const v70x12 = detectPR(hip70x12, hipAll);
  eq('被 70kg×13 压住的 70kg×12 不算重量 PB', v70x12.isWeightPR, false);
  eq('同一组也不算力量 PB', v70x12.isStrengthPR, false);

  // 判据是「没有别的组不弱于你」。写成「排除自己、再比严格大于」的话，
  // 上面这两组会互相判平、双双丢徽标 —— 用户报的就是这个：
  // 加了一组 70kg×12 之后，前面 70kg×13 的「重量PB」凭空消失
  eq(
    '少了 70kg×13 自己那一行，它照样是重量 PB',
    detectPR(hip70x13, [hip40, hip60, hip70x12]).isWeightPR,
    true,
  );

  // 完全相同的两组：先做到的持有徽标，后来追平的不算破纪录（既有语义）
  eq('后来追平的那一组不算破纪录', detectPR(mkPRSet(70, 13), [hip70x13]).isWeightPR, false);
  eq('先做到的那一组不会被后来追平的挤掉', detectPR(hip70x13, [mkPRSet(70, 13)]).isWeightPR, true);

  // 排序分封顶在 12 次：超过 12 次的部分只做加时赛，不许凭失真的公式抬分。
  // 不封顶的话 20kg×40 会算出 46.7，把 45kg×1 的 45 压在下面
  const heavy45x1 = mkPRSet(45, 1);
  const highRep20x40 = mkPRSet(20, 40);
  eq(
    '20kg×40 抢不走 45kg×1 的力量纪录',
    detectPR(highRep20x40, [heavy45x1]).isStrengthPR,
    false,
  );
  eq('45kg×1 仍然是力量 PB', detectPR(heavy45x1, [highRep20x40]).isStrengthPR, true);
  eq('20kg×40 没有可展示的估算 1RM', estimate1RM(20, 40), null);

  // 两个徽标各说各的：举起了没用过的重量 ≠ 估算 1RM 最高
  const sq95x5 = mkPRSet(95, 5);
  const sq100x1 = mkPRSet(100, 1);
  eq('100kg×1 是重量 PB（更重）', detectPR(sq100x1, [sq95x5]).isWeightPR, true);
  eq(
    '100kg×1 不是力量 PB（95kg×5 的估算 1RM 更高）',
    detectPR(sq100x1, [sq95x5]).isStrengthPR,
    false,
  );
  eq('95kg×5 仍然是力量 PB', detectPR(sq95x5, [sq100x1]).isStrengthPR, true);

  // 组的排列：同一毫秒的两组按组序收口。
  // 只比完成时间的话，这一对的先后取决于库里返回的顺序（主键是随机 UUID），
  // 于是「哪一组在前」会随运行变化 —— 记录页和 repo 都按这个顺序渲染，
  // 顺序一飘，徽标落在哪一行也就跟着飘。所以比较器只此一份，且在这里锁住。
  const sameMs1 = { ...hip70x13, id: 'same-ms-1', completedAt: 1_700_000_009_000, setIndex: 1 };
  const sameMs2 = { ...hip70x12, id: 'same-ms-2', completedAt: 1_700_000_009_000, setIndex: 2 };
  eq(
    '同一毫秒的两组按组序排（组序小的在前）',
    [sameMs2, sameMs1].sort(bySetOrder).map((s) => s.id).join(','),
    'same-ms-1,same-ms-2',
  );
  eq(
    '完成时间不同时，组序不参与比较',
    [hip70x13, hip40].sort(bySetOrder).map((s) => s.id).join(','),
    `${hip40.id},${hip70x13.id}`,
  );

  // 自重动作：容量为 0，但组数要算数
  const wePull = await addWorkoutExercise(session.id, pullup.id);
  await addSet({ workoutExerciseId: wePull.id, sessionId: session.id, exerciseId: pullup.id, weightKg: 0, reps: 12 });
  const pullHistory = await getExerciseHistory(pullup.id);
  eq('自重动作容量为 0', totalVolume(pullHistory), 0);
  eq('自重动作仍计入组数', pullHistory.length, 1);

  console.log('\n▸ 编辑与删除');
  await updateSet(s1.id, { weightKg: 102.5 });
  const afterEdit = await getExerciseHistory(squat.id);
  eq('修改后的重量已落库', afterEdit.find((h) => h.id === s1.id)?.weightKg, 102.5);

  await removeWorkoutExercise(wePull.id);
  eq('移除动作会一并移除它的组', (await getExerciseHistory(pullup.id)).length, 0);

  console.log('\n▸ 周容量聚合');
  // 重新查询而不是复用上面的变量：historyAfter 是改重量之前取的快照，
  // 应用里 useLiveQuery 每次都重新查，这里也照做，避免测试自己骗自己
  const current = await getExerciseHistory(squat.id);
  // 此刻 squat 名下共 4 组：s1、s2、热身组、prSet。热身组应被排除，有效组数是 3
  eq('该动作累计 4 组', current.length, 4);
  const weeks = [startOfWeek(new Date())];
  const buckets = weeklyBuckets(current, weeks, () => 'legs');
  eq('本周有效组数为 3（热身组被排除）', buckets[0]?.setCount, 3);
  near('本周容量 = 102.5×5 + 100×5 + 110×3', buckets[0]?.volume ?? null, 1342.5, 0.01);
  eq('肌群分组已填充', buckets[0]?.byMuscle.legs, 3);

  const outside = weeklyBuckets(
    [{ ...s1, completedAt: Date.now() - 30 * 86_400_000 } as SetEntry],
    weeks,
  );
  eq('范围外的组不会被计入', outside[0]?.setCount, 0);

  // ─────────────────────────────────────────────────────────
  // 部位负载 / 训练时间 / 跟踪动作
  //
  // 这一段用手搭的夹具，不走 repo：要测的是窗口边界、兼练计权、色阶分档这些
  // **精确到小数点**的行为，走库就得先把时间戳塞进过去某一天，边界反而模糊。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 兼练肌群计权');

  const mkExercise = (
    id: string,
    muscleGroup: MuscleGroup,
    secondaryMuscles: MuscleGroup[] = [],
  ): Exercise => ({
    id,
    name: id,
    muscleGroup,
    secondaryMuscles,
    equipment: 'barbell',
    metricType: 'weight_reps',
    isArchived: false,
    createdAt: 0,
    updatedAt: 0,
  });

  const weightsOf = muscleWeightsOf([
    mkExercise('e-bench', 'chest', ['shoulders', 'arms']),
    // 兼练里又写了一遍主肌群，还重复写了同一个兼练 —— 用户手滑的典型形态
    mkExercise('e-dirty', 'back', ['back', 'arms', 'arms']),
    mkExercise('e-squat', 'legs'),
  ]);

  const benchW = weightsOf('e-bench')!;
  eq('主肌群权重为 1', benchW[0]?.muscle, 'chest');
  eq('主肌群权重为 1（数值）', benchW[0]?.weight, 1);
  eq('兼练肌群权重为 0.5', benchW[1]?.weight, SECONDARY_MUSCLE_WEIGHT);
  eq('兼练肌群全部列出', benchW.map((w) => w.muscle).join(','), 'chest,shoulders,arms');

  const dirtyW = weightsOf('e-dirty')!;
  eq('兼练里重复写主肌群会去重', dirtyW.map((w) => w.muscle).join(','), 'back,arms');
  eq('去重后主肌群仍然只记一次', dirtyW.filter((w) => w.muscle === 'back').length, 1);
  eq('重复的兼练肌群也只算一次', dirtyW.filter((w) => w.muscle === 'arms').length, 1);

  eq('没有兼练时只有主肌群一项', weightsOf('e-squat')!.length, 1);
  eq('动作已被删除时查不到', weightsOf('nope'), undefined);

  console.log('\n▸ 部位负载窗口');

  // 锚在本地 9/24 下午。窗口 = [9/21 00:00, 9/25 00:00)，恰好 4 天
  const anchor = new Date(2026, 8, 24, 15, 0);
  const win = recentDayRange(4, anchor);
  const at = (day: number, hour = 12) => new Date(2026, 8, day, hour).getTime();

  let setSeq = 0;
  const mkSet = (
    exerciseId: string,
    weightKg: number,
    reps: number,
    completedAt: number,
    isWarmup = false,
  ): SetEntry => {
    setSeq += 1;
    return {
      id: `fx-${setSeq}`,
      workoutExerciseId: 'fx-we',
      sessionId: 'fx-sess',
      exerciseId,
      setIndex: setSeq,
      weightKg,
      reps,
      isWarmup,
      completedAt,
      createdAt: completedAt,
      updatedAt: completedAt,
    };
  };

  // 两条边界各用不同动作，这样「左边漏了」和「右边漏了」报出来的断言不一样
  const loadSets: SetEntry[] = [
    mkSet('e-bench', 100, 5, at(21)), // 9/21 12:00 —— 窗口第一天
    mkSet('e-bench', 100, 5, at(23)), // 9/23 12:00 —— 窗口最后一天
    mkSet('e-bench', 60, 10, at(22), true), // 热身，不该计入
    mkSet('e-squat', 120, 5, at(22)),
    mkSet('e-gone', 50, 8, at(22)), // 动作已删除，归不了类
    mkSet('e-squat', 120, 5, at(20, 23)), // 9/20 23:00 —— 左边界之外
    mkSet('e-bench', 100, 5, at(25, 0)), // 9/25 00:00 —— 右端点自身，半开区间里在外
  ];
  const load = muscleLoadWindow(loadSets, win.from, win.to, weightsOf);
  const rowOf = (m: MuscleGroup) => load.byMuscle.find((r) => r.muscle === m)!;

  eq('负载表恒有 9 行，顺序同 MUSCLE_GROUPS', load.byMuscle.map((r) => r.muscle).join(','), MUSCLE_GROUPS.join(','));
  eq('窗口天数', load.days, 4);
  near('周数按 4/7 算', load.weeks, 4 / 7, 1e-9);
  // 7 组里有 4 组有效：两条边界外的各一组、热身一组都被排除
  eq('原始组数', load.setCount, 4);
  eq('热身组被排除（含则胸会是 3 组）', rowOf('chest').primarySets, 2);
  eq('左边界之外（9/20 23:00）的组不计入', rowOf('legs').primarySets, 1);
  eq('右端点自身（9/25 00:00）的组不计入', rowOf('chest').primarySets, 2);

  eq('主肌群组数是整数', rowOf('chest').primarySets, 2);
  eq('主肌群容量', rowOf('chest').primaryVolume, 100 * 5 * 2);
  near('兼练肌群拿半组', rowOf('shoulders').sets, 1);
  near('兼练肌群拿一半容量', rowOf('shoulders').volume, 500);
  eq('兼练肌群不计入 primarySets', rowOf('shoulders').primarySets, 0);
  near('两个兼练肌群各自减半', rowOf('arms').sets, 1);
  near('腿：主肌群满组', rowOf('legs').sets, 1);
  eq('没练到的肌群是 0 而不是缺行', rowOf('glutes').sets, 0);

  // 胸 2（主）+ 肩 1 + 手臂 1（兼）+ 腿 1 = 5。按原始组数算是 3，两个数不一样
  // 正是「加权」这件事本身 —— 若有人把 totalSets 当成原始组数用，这条会拧着他
  near('totalSets 是加权和，不是原始组数', load.totalSets, 5, 1e-9);
  eq(
    'totalVolume 含兼练的那一半',
    load.totalVolume,
    1000 /* 胸：100×5×2 */ + 500 /* 肩 */ + 500 /* 手臂 */ + 600 /* 腿 */,
  );
  // 这个窗口里 totalVolume 是 2600、tonnage 是 2000 —— 界面上「总容量」那一格
  // 必须用后者：实际举起来的重量不可能因为兼练了肩就凭空变多。用错的话，
  // 同一屏的「总容量」和柱子（走 totalVolume(sets)）会给出两个数
  eq(
    'tonnage 是原始训练量，不含兼练加权',
    load.tonnage,
    1000 /* 卧推 100×5 ×2 */ + 600 /* 深蹲 120×5 */ + 400 /* 已删动作 50×8 */,
  );
  check(
    'tonnage 小于 totalVolume（守卫：两者一旦相等，说明加权那半边被去掉了）',
    load.tonnage < load.totalVolume,
    `tonnage ${load.tonnage} / totalVolume ${load.totalVolume}`,
  );
  // 动作已删的组归不到任何肌群上，但仍然是人真举起来的重量。
  // 在 totalVolume 里它一根毛都不算 —— 所以这两条断言必须分开写
  eq('动作已删的组也算进 tonnage（漏掉的话会少 400）', load.tonnage, 2000);
  eq(
    '但那一组进不了 totalVolume',
    load.totalVolume,
    1000 + 500 + 500 + 600,
  );
  eq('动作已删除的组被单独报出来', load.unattributedSets, 1);
  eq(
    '原始组数 = 归类组数 + 未归类组数（守卫：防止静默丢组）',
    load.setCount,
    load.byMuscle.reduce((n, r) => n + r.primarySets, 0) + load.unattributedSets,
  );

  console.log('\n▸ 部位强度色阶');

  /** 只有 chest 有数据的假窗口。weeks=1 时 sets 就是每周组数，边界能写准 */
  const intensityAt = (sets: number, weeks = 1) => {
    const w: MuscleLoadWindow = {
      from: new Date(0),
      to: new Date(0),
      days: weeks * 7,
      weeks,
      byMuscle: MUSCLE_GROUPS.map((m) => ({
        muscle: m,
        primarySets: sets,
        sets,
        primaryVolume: 0,
        volume: 0,
      })),
      setCount: sets,
      totalSets: sets * MUSCLE_GROUPS.length,
      totalVolume: 0,
      tonnage: 0,
      unattributedSets: 0,
    };
    return muscleIntensity(w)[0]!.level;
  };

  eq('达标区间下限', WEEKLY_SET_BAND.low, 10);
  eq('达标区间上限', WEEKLY_SET_BAND.high, 20);
  eq('色阶恒返回 9 个肌群', muscleIntensity(muscleLoadWindow([], win.from, win.to)).length, MUSCLE_GROUPS.length);

  // 把 0 → 40 组/周扫一遍，一次性钉住全部四个边界。
  // 「达标」两端闭区间（10 和 20 都算达标）是这里唯一容易写反的地方。
  eq(
    '色阶分档：0 未练到，<5 不足，5–10 接近，10–20 达标，>20 偏高',
    [0, 4.9, 5, 9.9, 10, 20, 20.1, 40]
      .map((n) => intensityAt(n))
      .join(','),
    'none,low,near,near,in,in,over,over',
  );

  // 归一化真的在用：同样 6 组，摊在 4 天窗口里是 10.5 组/周（达标），
  // 摊在 12 周窗口里是 0.5 组/周（不足）。去掉 `/weeks` 这两条会给出同一个档
  eq('4 天窗内 6 组 = 10.5 组/周', intensityAt(6, 4 / 7), 'in');
  eq('12 周窗内 6 组 = 0.5 组/周', intensityAt(6, 12), 'low');

  const ladder = muscleIntensity(
    muscleLoadWindow(
      Array.from({ length: 21 }, (_, i) => mkSet('e-squat', 100, 5, at(21, 8) + i * 1000)),
      win.from,
      win.to,
      weightsOf,
    ),
  );
  const legRow = ladder.find((r) => r.muscle === 'legs')!;
  near('窗口速率由 sets / weeks 得出', legRow.setsPerWeek, 21 / (4 / 7), 1e-9);
  eq('21 组摊在 4 天里 = 36.75 组/周，偏高', legRow.level, 'over');

  console.log('\n▸ 训练时间口径');

  let sessSeq = 0;
  const mkSession = (
    status: SessionStatus,
    startedAt: number,
    endedAt?: number | null,
  ): WorkoutSession => {
    sessSeq += 1;
    return { id: `fs-${sessSeq}`, startedAt, endedAt, status, createdAt: startedAt, updatedAt: startedAt };
  };
  const HOUR = 3_600_000;
  const one = (status: SessionStatus, startedAt: number, endedAt?: number | null) =>
    sessionTimeTotals([mkSession(status, startedAt, endedAt)], win.from, win.to);

  // 每条排除规则单独喂一个会话，期望值各不相同 —— 报错时能直接指名是哪条规则，
  // 而不是四条断言都写「4」然后一起红
  eq('进行中的训练不计入（正在练 ≠ 练完了）', one('in_progress', at(22), null).sessionCount, 0);
  eq('已放弃的训练不计入', one('discarded', at(22), at(22) + 5 * HOUR).sessionCount, 0);
  eq(
    '开始时间在窗口外的整条排除（结束时间落在窗口内也没用）',
    one('completed', at(20, 18), at(20, 18) + 9 * HOUR).sessionCount,
    0,
  );

  const noEnd = one('completed', at(22), null);
  eq('没有结束时间：仍算一次训练', noEnd.sessionCount, 1);
  eq('没有结束时间：不进时长样本', noEnd.timedCount, 0);
  eq('没有结束时间：平均时长给 null 而不是 0', noEnd.avgMs, null);

  const bad = one('completed', at(22), at(22) - HOUR);
  eq('结束早于开始的脏数据：仍算一次训练', bad.sessionCount, 1);
  eq('结束早于开始的脏数据：不把总时长拖成负数', bad.totalMs, 0);
  eq('结束早于开始的脏数据：不进平均时长分母', bad.timedCount, 0);

  const times = sessionTimeTotals(
    [
      mkSession('completed', at(21, 18), at(21, 18) + 1 * HOUR), // 有效，1h
      mkSession('completed', at(22, 18), at(22, 18) + 2 * HOUR), // 有效，2h
      mkSession('completed', at(23, 18)), // 缺结束时间
      mkSession('completed', at(23, 20), at(23, 20) - HOUR), // 脏数据
      mkSession('in_progress', at(22, 10)), // 正在练
      mkSession('discarded', at(22, 9), at(22, 9) + 5 * HOUR), // 已放弃
      mkSession('completed', at(20, 18), at(20, 18) + 9 * HOUR), // 开始于窗口外
    ],
    win.from,
    win.to,
  );
  eq('混合状态下的训练次数', times.sessionCount, 4);
  eq('混合状态下的时长样本数', times.timedCount, 2);
  eq('混合状态下的总时长', times.totalMs, 3 * HOUR);
  near('平均时长的分母是「有时长的次数」不是总次数', times.avgMs, 1.5 * HOUR, 1);

  const empty = sessionTimeTotals([], win.from, win.to);
  eq('窗口内什么都没练时次数为 0', empty.sessionCount, 0);
  eq('窗口内没有有效样本时不编一个 0 出来', empty.avgMs, null);

  // 跨午夜：按 startedAt 归属，所以 9/24 23:00 开始的那次属于 9/24 那天的窗口，
  // 而它结束在 9/25 —— 若按 endedAt 归属就会滑到 9/25 的窗口里去
  const midnight = sessionTimeTotals(
    [mkSession('completed', at(24, 23), at(25, 1))],
    recentDayRange(1, anchor).from,
    recentDayRange(1, anchor).to,
  );
  eq('跨午夜的训练归属开始那天', midnight.sessionCount, 1);
  eq('跨午夜的训练时长照常算', midnight.totalMs, 2 * HOUR);

  console.log('\n▸ 跟踪动作的纪录汇总');

  const summary = summarizeRecords(
    [
      ...loadSets,
      // 更早的历史：远远在窗口之外，但 PR 必须看得到
      mkSet('e-bench', 130, 2, at(1)),
      // 纯自重：练过，但没有任何可比的重量
      mkSet('e-pull', 0, 12, at(2)),
      mkSet('e-pull', 0, 15, at(2)),
    ],
    ['e-bench', 'e-pull', 'e-never'],
  );

  eq('按传入顺序输出', summary.map((s) => s.exerciseId).join(','), 'e-bench,e-pull,e-never');
  eq('没练过的动作也返回一行', summary.length, 3);
  // 窗口内 bench 最大只有 100，130 来自窗口外的历史 —— 套上窗口这条会掉到 100
  eq('PR 看全部历史，不套时间窗', summary[0]?.maxWeight, 130);
  eq('最佳 1RM 取历史最好的一组', roundTo(summary[0]!.bestE1RM!), 138.7);
  // 卧推共 5 组：9/21、9/23、9/25 00:00 三组在窗口里，130kg 那组在窗口外
  // （PR 不看窗口，所以它照样算进最大重量），9/22 那组是热身
  eq('热身组不进 setCount', summary[0]?.setCount, 4);

  check(
    '自重动作：练过（setCount>0）但没有可比重量（maxWeight 0）',
    summary[1]?.setCount === 2 && summary[1]?.maxWeight === 0,
    `setCount=${summary[1]?.setCount} maxWeight=${summary[1]?.maxWeight}`,
  );
  eq('自重动作没有 1RM 可言', summary[1]?.bestE1RM, null);

  eq('从没练过时最大重量是 0', summary[2]?.maxWeight, 0);
  eq('从没练过时 1RM 是 null 而不是 0', summary[2]?.bestE1RM, null);
  eq('从没练过时组数是 0（界面靠它决定说「暂无记录」）', summary[2]?.setCount, 0);

  // ─────────────────────────────────────────────────────────
  // 人体图的几何数据与色阶
  //
  // 这一段守的是「vendor 进来的第三方数据有没有被正确理解」：映射表漏一个键、
  // viewBox 照抄上游、色阶被人改散 —— 三种都不会有编译错误，只会在图上
  // 表现成一块灰、一截截掉的腿、或者两档颜色分不出来。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 人体图：几何数据');

  const allShapes = [...ANTERIOR_SHAPES, ...POSTERIOR_SHAPES];
  eq('前视图多边形数', ANTERIOR_SHAPES.length, 13);
  eq('后视图多边形数', POSTERIOR_SHAPES.length, 14);
  eq('肌肉键总数', SHAPE_MUSCLE_KEYS.length, 22);
  eq('肌肉键没有重复', new Set(SHAPE_MUSCLE_KEYS).size, SHAPE_MUSCLE_KEYS.length);
  // 上游加了新肌肉而映射表没跟上时，那一块会静默变成透明 —— 图上看是「洞」
  check(
    '映射表覆盖了每一个肌肉键',
    SHAPE_MUSCLE_KEYS.every((k) => k in MUSCLE_TO_GROUP),
    SHAPE_MUSCLE_KEYS.filter((k) => !(k in MUSCLE_TO_GROUP)).join(','),
  );
  check(
    '映射表里没有多余的键',
    Object.keys(MUSCLE_TO_GROUP).length === SHAPE_MUSCLE_KEYS.length,
    `映射表 ${Object.keys(MUSCLE_TO_GROUP).length} 项 vs 数据 ${SHAPE_MUSCLE_KEYS.length} 个键`,
  );
  check(
    '每块多边形的肌肉键都在映射表里',
    allShapes.every((s) => s.muscle in MUSCLE_TO_GROUP),
    allShapes.filter((s) => !(s.muscle in MUSCLE_TO_GROUP)).map((s) => s.muscle).join(','),
  );

  // 有氧和其他在人体图上**没有位置**，这不是遗漏。它必须恰好是这两个 ——
  // 哪天不小心把某个肌群漏出映射表，这条会把它揪出来
  const groupsOnFigure = new Set(
    SHAPE_MUSCLE_KEYS.map((k) => MUSCLE_TO_GROUP[k]).filter((g): g is MuscleGroup => g !== null),
  );
  eq(
    '图上没有位置的肌群恰好是有氧和其他',
    MUSCLE_GROUPS.filter((g) => !groupsOnFigure.has(g)).join(','),
    'cardio,other',
  );
  eq('不上色、只用来画轮廓的键', NEUTRAL_MUSCLE_KEYS.join(','), 'head,neck');

  // 实测包围盒。上游组件写的是 viewBox="0 0 100 200"，而数据一直画到 y=220 ——
  // 照抄那个值会把小腿最下面两截整个裁掉。这两条一起才说明问题：
  // 第一条证明我们装得下，第二条证明「装得下」不是废话
  let maxX = 0;
  let maxY = 0;
  for (const s of allShapes) {
    for (const p of s.points) {
      const n = p.split(' ').map(Number);
      for (let i = 0; i < n.length; i += 2) {
        if ((n[i] ?? 0) > maxX) maxX = n[i]!;
        if ((n[i + 1] ?? 0) > maxY) maxY = n[i + 1]!;
      }
    }
  }
  check(
    'viewBox 装得下所有坐标',
    maxX <= BODY_VIEWBOX.width && maxY <= BODY_VIEWBOX.height,
    `实测包围盒 ${maxX}×${maxY}，viewBox ${BODY_VIEWBOX.width}×${BODY_VIEWBOX.height}`,
  );
  check(
    '上游那个 200 的高度确实装不下（否则上一条是空过）',
    maxY > 200,
    `实测最大 y=${maxY}，若 ≤ 200 则上一条测不出任何东西`,
  );
  check(
    '每个 points 都是成对的数字',
    allShapes.every((s) =>
      s.points.every((p) => {
        const n = p.split(' ').map(Number);
        return n.length >= 6 && n.length % 2 === 0 && n.every((v) => Number.isFinite(v));
      }),
    ),
    '存在点数不足、坐标个数为奇数或含 NaN 的多边形',
  );

  console.log('\n▸ 人体图：色阶');

  eq('色阶五档', HEAT_RAMP.length, 5);
  eq('色阶档位与 calc 的五个一致', HEAT_RAMP.map((s) => s.level).join(','), 'none,low,near,in,over');
  eq('五档颜色互不相同', new Set(HEAT_RAMP.map((s) => s.color)).size, 5);
  eq(
    '查不到的档位回落到「未练到」而不是抛异常',
    heatColorOf('没这个档位' as MuscleIntensityLevel),
    HEAT_RAMP[0]!.color,
  );
  eq(
    '每一档都有区间文案（图例和表格共用）',
    HEAT_RAMP.every((s) => s.label.length > 0 && s.hint.length > 0),
    true,
  );
  // 名字现在只有一个出处（MUSCLE_LEVEL_LABEL），色阶从这里取。这条守着它别被
  // 就地改回去 —— 统计页的表格用的是 calc 那份，两边各写一份就会出现
  // 「图例说达标、表格说够量」，而两个词分别看都合理，没人会发现
  eq(
    '色阶的档位名字就是 calc 里那一份',
    HEAT_RAMP.map((s) => s.label).join(','),
    HEAT_RAMP.map((s) => MUSCLE_LEVEL_LABEL[s.level]).join(','),
  );
  eq(
    '五个档位都有说法',
    Object.keys(MUSCLE_LEVEL_LABEL).length,
    HEAT_RAMP.length,
  );

  /** WCAG 相对亮度 */
  const luminance = (hex: string): number => {
    const n = Number.parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
  };
  /** 相对 --surface 的对比度。图就画在卡片上，所以拿卡片底色当基准 */
  const contrastOnCard = (hex: string): number => {
    const a = luminance(hex);
    const b = luminance('#16161d');
    const [hi, lo] = a > b ? [a, b] : [b, a];
    return (hi + 0.05) / (lo + 0.05);
  };

  const ratios = HEAT_RAMP.map((s) => contrastOnCard(s.color));
  // 顺序色阶的定义就是「颜色深浅能读作数值大小」。这四条都从色号现算，
  // 改色号时它直接告诉你有没有把色阶改散
  check(
    '色阶亮度严格单调递增',
    ratios.every((r, i) => i === 0 || r > (ratios[i - 1] ?? 0)),
    ratios.map((r) => r.toFixed(2)).join(' → '),
  );
  check(
    '四个着色档在卡片底色上都看得见（对比度 ≥ 3）',
    ratios.slice(1).every((r) => r >= 3),
    ratios.slice(1).map((r) => r.toFixed(2)).join(', '),
  );
  check(
    '「未练到」刻意是低对比的（读作「这里没点亮」，不是另一档颜色）',
    (ratios[0] ?? 0) < 1.5,
    `实际 ${(ratios[0] ?? 0).toFixed(2)}`,
  );
  check(
    '「不足」和「未练到」分得开（否则 1 组和 0 组看不出区别）',
    (ratios[1] ?? 0) / (ratios[0] ?? 1) >= 2,
    `${(ratios[0] ?? 0).toFixed(2)} → ${(ratios[1] ?? 0).toFixed(2)}`,
  );

  // 色阶里有两个停靠点钉着主题色。改了 --accent 却忘了改色阶，热力图上的
  // 「达标」就会和按钮的蓝悄悄分家 —— 并排看才发现，而那时已经上线了
  const css = readFileSync('src/styles/global.css', 'utf8');
  const tokenOf = (name: string): string | undefined =>
    css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,8})`))?.[1];
  eq('色阶的「接近达标」用的是主题色 --accent', heatColorOf('near'), tokenOf('accent'));
  eq('色阶的「偏多」用的是 --gold', heatColorOf('over'), tokenOf('gold'));
  eq('色阶的「未练到」用的是 --surface-3', heatColorOf('none'), tokenOf('surface-3'));

  console.log('\n▸ 身体数据');
  await upsertBodyMetric('2026-09-01', { weightKg: 70, bodyFatPct: 18 });
  await upsertBodyMetric('2026-09-01', { weightKg: 69.5, bodyFatPct: 17.6 });
  const metrics = await listBodyMetrics();
  eq('同一天重复录入是修正而非新增', metrics.length, 1);
  eq('当天的值被更新', metrics[0]?.weightKg, 69.5);

  await upsertBodyMetric('2026-08-25', { weightKg: 71, bodyFatPct: null });
  await upsertBodyMetric('2026-09-08', { weightKg: 69, bodyFatPct: null });
  const sorted = await listBodyMetrics();
  eq('按日期升序排列', sorted[0]?.date, '2026-08-25');
  eq('按日期升序排列（末位）', sorted[sorted.length - 1]?.date, '2026-09-08');

  near('BMI 计算', bmi(70, 175), 22.86, 0.01);
  eq('身高为 0 时 BMI 返回 null', bmi(70, 0), null);

  const ma = movingAverage([1, 2, 3, 4, 5, 6, 7, 8], 3);
  near('移动平均窗口正确', ma[7] ?? null, 7, 0.01);

  console.log('\n▸ 身体指标');
  const [gripKeyLeft, gripKeyRight] = grip.components.map((c) => c.key);
  await upsertMeasure('2026-09-02', grip.id, { [gripKeyLeft!]: 52.5, [gripKeyRight!]: 55 });
  const gripRows = await listMeasuresByType(grip.id);
  eq('一天一项指标只存一条', gripRows.length, 1);
  eq('左手值写对了', gripRows[0]?.values[gripKeyLeft!], 52.5);

  // 整份覆盖而非打补丁：第二次只提交左手，右手必须被抹掉而不是留着旧值
  await upsertMeasure('2026-09-02', grip.id, { [gripKeyLeft!]: 53, [gripKeyRight!]: null });
  const overwritten = await listMeasuresByType(grip.id);
  eq('同一天重复录入是覆盖而非新增', overwritten.length, 1);
  eq('提交的值被更新', overwritten[0]?.values[gripKeyLeft!], 53);
  eq('没提交的分项被清掉，不留旧值', gripKeyRight! in (overwritten[0]?.values ?? {}), false);

  await upsertMeasure('2026-09-09', grip.id, { [gripKeyLeft!]: 54, [gripKeyRight!]: 56 });
  const gripHistory = await listMeasuresByType(grip.id);
  eq('按日期升序，最早的在前', gripHistory[0]?.date, '2026-09-02');
  eq('按日期升序，最新的在后', gripHistory[1]?.date, '2026-09-09');
  eq('按天能取到当天的全部指标', (await listMeasuresByDate('2026-09-09')).length, 1);

  // 软删除的行仍占着 [typeId+date] 这个唯一索引位 —— 查找必须把它算进来并复活，
  // 否则「删掉今天 → 重新记今天」会撞唯一约束，而写入是 void 的，报错被吞掉
  await deleteMeasure(gripHistory[1]!.id);
  eq('软删除后不再出现在查询里', (await listMeasuresByType(grip.id)).length, 1);
  await upsertMeasure('2026-09-09', grip.id, { [gripKeyLeft!]: 54.5, [gripKeyRight!]: null });
  const revived = await listMeasuresByType(grip.id);
  eq('软删除后重新录入不会新建第二条', revived.length, 2);
  eq('复活的是原来那条记录', revived[1]?.id, gripHistory[1]!.id);
  eq('复活后的值已更新', revived[1]?.values[gripKeyLeft!], 54.5);

  // 全部清空 = 那天没测，记录本身应该消失
  await upsertMeasure('2026-09-09', grip.id, { [gripKeyLeft!]: null, [gripKeyRight!]: null });
  eq('全部留空则删掉那天的记录', (await listMeasuresByType(grip.id)).length, 1);

  // 自建指标：分项 key 是位置式的 c1…cN，不从用户输入的文字派生
  const custom = await createMeasureType({
    label: '颈围', unit: 'cm', category: 'girth', decimals: 1, componentLabels: ['放松', '用力'],
  });
  eq('自建指标默认不进每日记录', custom.isTracked, false);
  eq('自建指标的分项 key 是 c1', custom.components[0]?.key, 'c1');
  eq('自建指标的分项 key 是 c2', custom.components[1]?.key, 'c2');
  eq('自建指标的分项名保留用户输入', custom.components[0]?.label, '放松');

  const single = await createMeasureType({ label: '单值指标', unit: '', category: 'other', decimals: 0 });
  eq('没给分项名就是单值指标', single.components.length, 1);
  eq('单值指标的分项 key 是 value', single.components[0]?.key, 'value');

  await setMeasureTypeTracked(custom.id, true);
  eq('加入每日记录后 isTracked 为真', (await getMeasureType(custom.id))?.isTracked, true);
  await updateMeasureType(custom.id, { label: '  颈围（早上）  ', decimals: 9 });
  const renamed = await getMeasureType(custom.id);
  eq('改名会去掉首尾空格', renamed?.label, '颈围（早上）');
  eq('小数位被夹在 0–2', renamed?.decimals, 2);
  await renameComponentLabel(custom.id, 'c1', '放松状态');
  eq('分项名可以改', (await getMeasureType(custom.id))?.components[0]?.label, '放松状态');
  eq('改分项名不会动 key', (await getMeasureType(custom.id))?.components[0]?.key, 'c1');

  const seedDeleteGuard = await deleteMeasureType(grip.id);
  eq('内置指标不能删除', seedDeleteGuard.ok, false);
  check('给出了不能删除的原因', Boolean(seedDeleteGuard.reason));

  await upsertMeasure('2026-09-03', custom.id, { c1: 38 });
  const measureInUse = await deleteMeasureType(custom.id);
  eq('有记录的指标不能删除', measureInUse.ok, false);
  const unusedType = await createMeasureType({ label: '临时指标', unit: '', category: 'other', decimals: 0 });
  const unusedTypeDelete = await deleteMeasureType(unusedType.id);
  eq('没有记录的指标可以删除', unusedTypeDelete.ok, true);
  eq(
    '删除后不再出现在指标库里',
    (await listMeasureTypes(true)).some((t) => t.id === unusedType.id),
    false,
  );

  const allMeasures = await listMeasures();
  check('指标记录能整表读出', allMeasures.length >= 2);

  console.log('\n▸ 目标进度');
  const baseGoal: Omit<Goal, 'id' | 'createdAt' | 'updatedAt' | 'deletedAt'> = {
    title: '增重 3kg', metric: 'weight', exerciseId: null,
    startValue: 68, targetValue: 71,
    startDate: '2026-09-01', targetDate: '2026-12-01',
    direction: 'increase', status: 'active',
  };
  const goalHistory = [
    { date: '2026-09-01', value: 68 },
    { date: '2026-09-15', value: 69 },
  ];
  const p = goalProgress({ ...baseGoal, id: 'g', createdAt: 0, updatedAt: 0 } as Goal, 69.5, goalHistory);
  near('进度比例', p?.ratio ?? null, 0.5, 0.01);
  near('还差多少', p?.remaining ?? null, 1.5, 0.01);
  eq('未达成', p?.achieved, false);
  check('按速率外推了达成日期', p?.projectedDate !== null);

  const done = goalProgress({ ...baseGoal, id: 'g', createdAt: 0, updatedAt: 0 } as Goal, 71.2, goalHistory);
  eq('达到目标值即达成', done?.achieved, true);
  eq('达成后剩余为 0', done?.remaining, 0);

  const noData = goalProgress({ ...baseGoal, id: 'g', createdAt: 0, updatedAt: 0 } as Goal, null, []);
  eq('没有数据时不做预测', noData, null);

  // 减脂方向
  const cutGoal: Goal = {
    ...baseGoal, id: 'g2', createdAt: 0, updatedAt: 0, deletedAt: null,
    title: '减脂', startValue: 75, targetValue: 70, direction: 'decrease',
  };
  const cut = goalProgress(cutGoal, 72, []);
  near('减脂进度比例', cut?.ratio ?? null, 0.6, 0.01);
  eq('减脂未达成', cut?.achieved, false);
  const cutDone = goalProgress(cutGoal, 69.5, []);
  eq('减到目标以下即达成', cutDone?.achieved, true);

  await createGoal(baseGoal);

  console.log('\n▸ 结束训练与历史');
  await finishSession(session.id);
  eq('结束后不再有进行中的训练', await getActiveSession(), undefined);
  const sessions = await listSessions();
  eq('历史里能看到这次训练', sessions.length, 1);

  console.log('\n▸ 备份导出与导入');
  // 先软删除一组，验证它仍然出现在备份里。
  // 如果备份漏掉软删除的记录，「删除」这个动作到了新设备上就会丢失，
  // 被删的数据会在合并时又冒出来
  const setsBeforeDelete = (await getExerciseHistory(squat.id)).length;
  const doomed = (await getExerciseHistory(squat.id)).find((s) => s.reps === 3)!;
  await updateSet(doomed.id, { deletedAt: Date.now() });
  eq('软删除后不再出现在查询里', (await getExerciseHistory(squat.id)).length, setsBeforeDelete - 1);
  check('软删除的记录仍在库中', (await db.sets.get(doomed.id)) !== undefined);

  const backup = await exportBackup();
  eq('备份格式标识正确', backup.format, 'bbnote-backup');
  check('备份包含训练记录', backup.data.sets.length > 0);
  eq('备份包含身体数据', backup.data.bodyMetrics.length, 3);
  check('备份包含指标定义', backup.data.measureTypes.length >= 14);
  // 3 条 = 握力 9/02、握力 9/09（已软删除）、自建指标 9/03。
  // 软删除的那条也必须在备份里，理由同上
  eq('备份包含指标记录（含软删除的）', backup.data.measures.length, 3);
  eq('备份的 schemaVersion 是 3', backup.schemaVersion, 3);
  check(
    '已软删除的记录也一并导出',
    backup.data.sets.some((s) => s.id === doomed.id && Boolean(s.deletedAt)),
  );

  const beforeImport = (await listExercises()).length;
  const importResult = await importBackup(backup);
  check('导入成功', importResult.ok, importResult.reason);
  eq('重复导入不产生重复数据', (await listExercises()).length, beforeImport);
  eq('备份往返后身体数据条目数一致', (await listBodyMetrics()).length, 3);

  const badImport = await importBackup({ format: 'something-else' } as never);
  eq('拒绝非 bbnote 的备份文件', badImport.ok, false);

  const futureImport = await importBackup({ ...backup, schemaVersion: 99 });
  eq('拒绝来自更高版本的备份', futureImport.ok, false);

  // 旧版（v1，没有指标两张表）导出的备份必须还能导进来。
  // 升级是就地迁移，用户手上那份旧备份不会跟着变，读不到就永远读不到了
  const v1Data = { ...backup.data } as Record<string, unknown>;
  delete v1Data.measureTypes;
  delete v1Data.measures;
  const v1Import = await importBackup({
    ...backup,
    schemaVersion: 1,
    data: v1Data,
  } as never);
  check('v1 备份（无指标表）仍可导入', v1Import.ok, v1Import.reason);
  eq('导入 v1 备份后指标库没被清空', (await listMeasureTypes(true)).length >= 14, true);

  // 导入时逐条撞唯一索引不能让整次导入回滚。
  // 两台设备同一天同一项各记了一条 → 两个不同的 id 争同一个 [typeId+date]
  const collision: typeof backup = {
    ...backup,
    data: {
      ...backup.data,
      measures: [
        ...backup.data.measures,
        {
          ...backup.data.measures[0]!,
          id: 'collision-row',
          typeId: grip.id,
          date: '2026-09-02',
          values: { [gripKeyLeft!]: 99 },
        },
      ],
    },
  };
  const collisionImport = await importBackup(collision);
  check('撞唯一索引不会让整次导入失败', collisionImport.ok, collisionImport.reason);
  eq('撞索引的那条被跳过，原有的没被改写', (await listMeasuresByType(grip.id))[0]?.values[gripKeyLeft!], 53);
  const afterCollision = await listMeasureTypes(true);
  check('同一批里的其它表照常导入', afterCollision.length >= 14);

  console.log('\n▸ 删除守卫');
  // 软删除的行仍占着 &date 唯一索引位。查找时必须把它算进来并复活，
  // 否则「删掉今天 → 重新记今天」会撞唯一约束，而写入是 void 的，报错被吞掉，
  // 界面上表现为弹层正常关闭、数据却没了
  const beforeRevive = (await listBodyMetrics()).length;
  const today = (await listBodyMetrics()).find((m) => m.date === '2026-09-01')!;
  await deleteBodyMetric(today.id);
  eq('软删除后体重记录少一条', (await listBodyMetrics()).length, beforeRevive - 1);
  await upsertBodyMetric('2026-09-01', { weightKg: 69.8, bodyFatPct: null });
  const reAdded = await listBodyMetrics();
  eq('重新录入同一天不会新建第二条', reAdded.length, beforeRevive);
  eq('复活的是原来那条记录', reAdded.find((m) => m.date === '2026-09-01')?.id, today.id);
  eq('复活后的值已更新', reAdded.find((m) => m.date === '2026-09-01')?.weightKg, 69.8);
  eq('回到 3 条', reAdded.length, 3);

  const seedExercise = exercises.find((e) => e.isSeed)!;
  const seedDelete = await deleteExercise(seedExercise.id);
  eq('内置动作不能删除', seedDelete.ok, false);
  check('给出了不能删除的原因', Boolean(seedDelete.reason));

  const usedExercise = await createExercise({
    name: '临时动作', muscleGroup: 'chest', equipment: 'barbell', metricType: 'weight_reps',
  });
  const session2 = await startSession();
  const we2 = await addWorkoutExercise(session2.id, usedExercise.id);
  await addSet({ workoutExerciseId: we2.id, sessionId: session2.id, exerciseId: usedExercise.id, weightKg: 50, reps: 5 });
  const usedDelete = await deleteExercise(usedExercise.id);
  eq('有历史记录的自建动作不能删除', usedDelete.ok, false);

  await deleteSession(session2.id);
  eq('删除训练后其记录消失', (await listSessions()).length, 1);

  console.log('\n▸ 按天取身体数据 / 单项写入');
  // 「改某一天的体重」这条路上的第一个查询就是 getBodyMetricByDate。
  // 它以前零覆盖，而它返回 undefined 的两种含义（那天没记 / 被软删了）只在这里分得开
  eq('取到当天的记录', (await getBodyMetricByDate('2026-09-08'))?.weightKg, 69);
  eq('从来没记过的那天是 undefined', await getBodyMetricByDate('2026-05-01'), undefined);
  const sep8 = (await listBodyMetrics()).find((m) => m.date === '2026-09-08')!;
  await deleteBodyMetric(sep8.id);
  eq('软删除的那天也是 undefined', await getBodyMetricByDate('2026-09-08'), undefined);
  await upsertBodyMetric('2026-09-08', { weightKg: 69, bodyFatPct: null });
  eq('复活后取回的是原来那条', (await getBodyMetricByDate('2026-09-08'))?.id, sep8.id);

  // 界面上的单项编辑靠的就是这套 ...patch 语义：只提交这一项，同一天的另一项保持原值。
  // 它要是退化成整行覆盖，用户「只改历史握力」或者「只改体重」就会把当天的另一项清掉
  await upsertBodyMetric('2026-06-15', { weightKg: 72.4, bodyFatPct: 19.1 });
  await upsertBodyMetric('2026-06-15', { weightKg: 72.9 });
  eq('只传体重时体重被更新', (await getBodyMetricByDate('2026-06-15'))?.weightKg, 72.9);
  eq('没传的体脂率保持原值', (await getBodyMetricByDate('2026-06-15'))?.bodyFatPct, 19.1);
  await upsertBodyMetric('2026-06-15', { bodyFatPct: 18.4 });
  eq('只传体脂时体脂被更新', (await getBodyMetricByDate('2026-06-15'))?.bodyFatPct, 18.4);
  eq('没传的体重保持原值', (await getBodyMetricByDate('2026-06-15'))?.weightKg, 72.9);
  await upsertBodyMetric('2026-06-15', { bodyFatPct: null });
  eq('显式传 null 才是清掉那一项', (await getBodyMetricByDate('2026-06-15'))?.bodyFatPct, null);
  eq('清一项不会连另一项一起清', (await getBodyMetricByDate('2026-06-15'))?.weightKg, 72.9);

  console.log('\n▸ 日期工具');
  eq('日期格式化不带时区偏移', toDateStr(new Date(2026, 8, 22)), '2026-09-22');
  const wk = startOfWeek(new Date(2026, 8, 22)); // 周二
  eq('周一为一周之首', toDateStr(wk), '2026-09-21');
  eq('周日归属上一周', toDateStr(startOfWeek(new Date(2026, 8, 27))), '2026-09-21');
  eq('周标识用周一日期', weekKey(new Date(2026, 8, 24)), '2026-09-21');

  // 备份文件名。原先写的是 `new Date().toISOString().slice(0, 10)` —— 那是 UTC，
  // 在 +0800 下每天 00:00–08:00 导出的备份会命名为「前一天」，与文件内容里那些
  // 本地日期自相矛盾；更实际的后果是跨这个边界的两份备份**同名互相覆盖**，
  // 而这个文件的全部意义就是当数据安全网。
  const beforeDawn = new Date(2026, 8, 24, 0, 13); // 本地 9/24 00:13
  eq(
    '备份文件名用本地日期，不是 UTC',
    backupFilename(beforeDawn),
    'bbnote-backup-2026-09-24.json',
  );
  check(
    '这个时刻的 UTC 日期确实是前一天（否则上面那条是空过）',
    beforeDawn.toISOString().slice(0, 10) === '2026-09-23',
    `实际 UTC 日期 ${beforeDawn.toISOString().slice(0, 10)} —— 时区钉没生效（见 scripts/tz.ts）`,
  );

  // humanDay 是界面里「今天 / 昨天 / 3天前 / 9月15日」那套标签的唯一实现。
  // 这里刻意用 addDays 现算，而不是写死某个具体日期再写死期望 —— 后者是一颗定时
  // 炸弹：render.tsx 里「体脂率回溯」那条正是这么挂过一次（种子写死 2026-09-20，
  // 期望写死「3天前」，跨过午夜就成了「4天前」）。
  eq('相对日期：昨天', humanDay(toDateStr(addDays(new Date(), -1))), '昨天');
  eq('相对日期：前天', humanDay(toDateStr(addDays(new Date(), -2))), '前天');
  eq('相对日期：一周内用 n天前', humanDay(toDateStr(addDays(new Date(), -3))), '3天前');
  const longAgo = addDays(new Date(), -9);
  eq(
    '相对日期：超过一周回到月日',
    humanDay(toDateStr(longAgo)),
    `${longAgo.getMonth() + 1}月${longAgo.getDate()}日`,
  );

  // 「统计」页的时间窗。三条不变量：
  //   1. to 是**明天**的零点，窗口半开 [from, to)。定成「此刻」的话，今天刚记的
  //      那组是否落进窗口就取决于调用发生在几分几秒 —— 同一份数据早晚打开不一样。
  //   2. 窗口长度恰好是 n 天。
  //   3. 两端都是本地零点，所以 `>= from && < to` 这个过滤条件在边界上不含糊。
  const range4 = recentDayRange(4, new Date(2026, 8, 24, 15, 40)); // 9/24 下午
  eq('时间窗的 to 是明天的零点（不是此刻）', toDateStr(range4.to), '2026-09-25');
  eq('时间窗的 from 是 n-1 天前（4 天窗含今天）', toDateStr(range4.from), '2026-09-21');
  eq('时间窗长度恰好是 n 天', daysBetween(range4.from, range4.to), 4);
  eq(
    '时间窗两端都是本地零点',
    `${range4.from.getHours()}${range4.from.getMinutes()}${range4.to.getHours()}${range4.to.getMinutes()}`,
    '0000',
  );

  // 零点刚过是最容易出错的一刻：本地 9/24 00:13 的 UTC 日期还是 9/23。
  // 若哪天有人把这里改成 toISOString().slice(0, 10)，本地当天的训练会被
  // 整个甩出窗口，而白天跑测试永远看不出来。
  const dawn = new Date(2026, 8, 24, 0, 13);
  eq('时间窗跨零点不串到前一天', toDateStr(recentDayRange(1, dawn).from), '2026-09-24');
  check(
    '这个时刻的 UTC 日期确实是前一天（否则上面那条是空过）',
    dawn.toISOString().slice(0, 10) === '2026-09-23',
    `实际 UTC 日期 ${dawn.toISOString().slice(0, 10)} —— 时区钉没生效（见 scripts/tz.ts）`,
  );

  // 跨月、跨年。setDate 负数是合法的，但值得钉住而不是想当然
  eq('时间窗能跨月', toDateStr(recentDayRange(4, new Date(2026, 9, 2)).from), '2026-09-29');
  eq('时间窗能跨年', toDateStr(recentDayRange(4, new Date(2026, 0, 2)).from), '2025-12-30');

  // 窗口内最后一个时刻（今天的 23:59）必须还在窗口里 —— 这正是半开区间要保证的
  const lastMoment = new Date(2026, 8, 24, 23, 59, 59);
  check(
    '今天 23:59 落在窗口内',
    lastMoment.getTime() >= range4.from.getTime() && lastMoment.getTime() < range4.to.getTime(),
    `lastMoment=${lastMoment.getTime()} range=[${range4.from.getTime()}, ${range4.to.getTime()})`,
  );
  // 半开的另一头：`to` 自身被排除。所有调用方写的都是同一个表达式
  // `t >= from && t < to`，这里钉住它的边界行为，免得有人改成 `<= to`
  // 之后相邻两个窗口在同一条记录上各算一次
  check(
    'to 这个时刻本身被排除在窗口外',
    !(range4.to.getTime() >= range4.from.getTime() && range4.to.getTime() < range4.to.getTime()),
    '窗口过滤写成了 <= to',
  );

  // 肌群顺序现在是显式数组（types.ts），而标签表仍然是一个对象。
  // 两者必须覆盖同一组键，否则加了新肌群却只改一边时：
  // 标签表多一个键 → 那个肌群永远不会出现在任何按 MUSCLE_GROUPS 排列的列表里；
  // 少一个键 → 渲染时 MUSCLE_GROUP_LABEL[g] 是 undefined，屏幕上出现一片空白格。
  // 两种都不会编译报错。
  console.log('\n▸ 肌群常量');
  eq(
    'MUSCLE_GROUPS 与标签表覆盖同一组肌群',
    [...MUSCLE_GROUPS].sort().join(','),
    Object.keys(MUSCLE_GROUP_LABEL).sort().join(','),
  );
  eq('MUSCLE_GROUPS 里没有重复', new Set(MUSCLE_GROUPS).size, MUSCLE_GROUPS.length);
  // 顺序钉死。统计表格和人体图色阶都按这个顺序排，重排它会同时改动
  // 好几处的视觉结果 —— 那应该是一次有意识的改动，顺带改这条断言，
  // 而不是悄悄跟着标签表的排版一起变
  eq(
    '肌群顺序钉死：胸背肩腿臀手臂核心，有氧和其他垫底',
    MUSCLE_GROUPS.join(','),
    'chest,back,shoulders,legs,glutes,arms,core,cardio,other',
  );

  console.log('\n▸ 内置动作的说明');
  // 拿真实播种出来的动作逐个反查，而不是比对「说明表的 key 列表」：
  // key 写错一个字母不会编译报错，只会让那个动作的整段说明在界面上静默消失
  eq(
    '每个内置动作都能查到说明',
    exercises.filter((e) => guideFor(e) === undefined).map((e) => e.name).join(','),
    '',
  );
  eq(
    '说明表里没有多余的 key（也没有拼错的）',
    Object.keys(EXERCISE_GUIDES).sort().join(','),
    exercises.map((e) => seedKeyOf(e.id)).sort().join(','),
  );

  // 认 id 不认名字：内置动作允许用户改名，改了名说明还得在
  const squatSeed = exercises.find((e) => e.name === '杠铃深蹲')!;
  eq(
    '内置动作改了名，说明还在',
    guideFor({ id: squatSeed.id })?.how,
    guideFor({ id: squatSeed.id, name: '我自己改的名字' } as Exercise)?.how,
  );
  // 「没有」而不是「空」：界面上要因此显示一句提示，而不是渲染四段空白
  eq('自建动作没有内置说明', guideFor({ id: 'abc-123' }), undefined);
  eq('自建动作就算重名也没有', guideFor({ id: '杠铃深蹲' }), undefined);

  const guides = exercises.map((e) => guideFor(e)!);
  eq(
    '训练方法各不相同（不是复制粘贴出来的）',
    new Set(guides.map((g) => g.how)).size,
    guides.length,
  );
  // 四段的长度上限。这些字是在手机上读的：详情页被塞成一堵墙不会有任何
  // 一条测试失败，只会让人不再往下滚 —— 所以把「读得完」写成断言
  const sections: [string, number, string[]][] = [
    ['训练方法', 110, guides.map((g) => g.how)],
    ['核心要点', 40, guides.flatMap((g) => g.cues)],
    ['预期收益', 40, guides.flatMap((g) => g.gains)],
    ['常见误区', 40, guides.flatMap((g) => g.mistakes)],
  ];
  for (const [label, max, list] of sections) {
    eq(`${label}没有空条目`, list.filter((t) => t !== t.trim() || t === '').length, 0);
    const longest = Math.max(...list.map((t) => t.length));
    check(`${label}最长一条 ${longest} 字，不超过 ${max}`, longest <= max);
  }
  // 要点和误区是列表项，不是句子：句号结尾会让列表读起来像被截断的段落
  const bullets = guides.flatMap((g) => [...g.cues, ...g.gains, ...g.mistakes]);
  eq('要点/收益/误区都不以句号结尾', bullets.filter((t) => t.endsWith('。')).length, 0);
  eq('同一段说明里没有重复的条目', guides.filter((g) => new Set([...g.cues, ...g.gains, ...g.mistakes]).size < g.cues.length + g.gains.length + g.mistakes.length).length, 0);
  eq('每段至少两条要点、两条误区', guides.filter((g) => g.cues.length < 2 || g.mistakes.length < 2).length, 0);

  // 这一段放在最后是有意的：上面的流程在 session 里一直留着数据，
  // 早些插进来只会命中「复用已有训练」那一条分支，新建分支根本覆盖不到
  console.log('\n▸ 准备页：选好动作再开始');
  const bench = exercises.find((e) => e.name === '杠铃卧推')!;

  const sessionsBefore = await db.sessions.count();
  eq('一个动作都没有时不建训练', await startSessionWithExercises([]), null);
  eq(
    '挑中的动作全被删掉时也不建训练',
    await startSessionWithExercises(['已删除-1', '已删除-2']),
    null,
  );
  eq('失败时不在库里留下训练', await db.sessions.count(), sessionsBefore);

  const started = await startSessionWithExercises([squat.id, pullup.id, squat.id], '新腿日');
  check('新建训练成功', started !== null);
  eq('标记为新建', started?.created, true);
  eq('标题已写入', started?.session.title, '新腿日');
  eq('开始时刻已写入', typeof started?.session.startedAt, 'number');

  const startedWes = await listWorkoutExercises(started!.session.id);
  eq('重复挑选的动作被去重', startedWes.length, 2);
  eq('保留用户挑选的顺序', startedWes.map((w) => w.exerciseId).join(','), [squat.id, pullup.id].join(','));
  eq('排序号从 0 连续递增', startedWes.map((w) => w.order).join(','), '0,1');
  eq('动作名做了快照', startedWes[0]?.exerciseNameSnapshot, '杠铃深蹲');

  const reused = await startSessionWithExercises([bench.id]);
  eq('已有进行中的训练时复用同一个', reused?.session.id, started?.session.id);
  eq('复用不算新建', reused?.created, false);
  const afterReuse = await listWorkoutExercises(started!.session.id);
  eq('复用时新动作接在后面', afterReuse.length, 3);
  eq('接上的动作不和已有的重号', afterReuse.map((w) => w.order).join(','), '0,1,2');

  await finishSession(started!.session.id);
  const partial = await startSessionWithExercises(['已删除-1', squat.id, bench.id]);
  eq('无效的 id 被跳过，有效的照常新建', partial?.created, true);
  eq('只挂上解析得出的动作', (await listWorkoutExercises(partial!.session.id)).length, 2);

  // 移除中间一个动作之后再添加：新号必须接着最大的那个走。
  // 用「存活动作个数」当基数的话，这里新动作会拿到 2，和现存的那个撞号
  await finishSession(partial!.session.id);
  const trio = await startSessionWithExercises([squat.id, pullup.id, bench.id]);
  const trioList = await listWorkoutExercises(trio!.session.id);
  await removeWorkoutExercise(trioList[1]!.id);
  await addWorkoutExercise(trio!.session.id, squat.id);
  const afterRemove = await listWorkoutExercises(trio!.session.id);
  eq(
    '移除中间的动作后新加的不会和现存的重号',
    new Set(afterRemove.map((w) => w.order)).size,
    afterRemove.length,
  );
  await finishSession(trio!.session.id);

  console.log('\n▸ 复制上次');
  // 时间手工岔开：同一毫秒内建的两次训练谁更「近」是不确定的，
  // 靠插入顺序去猜会让这条测试时灵时不灵
  const older = await startSessionWithExercises([pullup.id], '早些时候');
  await finishSession(older!.session.id);
  await updateSession(older!.session.id, { startedAt: Date.now() - 86_400_000 });

  const newer = await startSessionWithExercises([squat.id, bench.id], '最近一次');
  await finishSession(newer!.session.id);

  const tpl = await getLastSessionTemplate();
  eq('取最近完成的那次', tpl?.session.title, '最近一次');
  eq('带回上次的动作', tpl?.exerciseIds.join(','), [squat.id, bench.id].join(','));

  const live = await startSessionWithExercises([pullup.id], '正在进行');
  eq('进行中的训练不会被当成上次', (await getLastSessionTemplate())?.session.title, '最近一次');
  await discardSession(live!.session.id);

  // 完成但一个动作都没有的训练是空壳，拿它当模板等于什么都没复制
  const hollow = await startSession();
  await finishSession(hollow.id);
  await updateSession(hollow.id, { startedAt: Date.now() + 60_000 });
  eq(
    '没有动作的已完成训练会被跳过',
    (await getLastSessionTemplate())?.session.title,
    '最近一次',
  );

  // ─────────────────────────────────────────────────────────
  // AI 助手
  //
  // 这一段放在最后，是因为「备份导出与导入」与「删除守卫」两段带着绝对
  // 行数断言，不能在前面多写任何 bodyMetrics / measures / sets / sessions。
  // 本段只写 AI 那三张表（外加一次只读的 exportBackup），互不干扰。
  // ─────────────────────────────────────────────────────────

  console.log('\n▸ AI 助手：模型配置');
  const secret = 'sk-smoke-secret-9f3a7c';
  const p1 = await createAIProvider({
    label: '冒烟测试服务',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1/',
    apiKey: secret,
    model: 'claude-sonnet-4-5',
    maxTokens: 0,
  });
  eq('第一份配置自动启用', p1.isActive, true);
  eq('地址规范化去掉了尾斜杠', p1.baseUrl, 'https://api.anthropic.com/v1');
  eq('列表里只有一份配置', (await listAIProviders()).length, 1);

  const p2 = await createAIProvider({
    label: '本机 Ollama',
    protocol: 'openai',
    baseUrl: 'localhost:11434/v1',
    apiKey: '',
    model: 'llama3.1',
    maxTokens: 0,
  });
  eq('第二份不自动启用', p2.isActive, false);
  eq('本机地址补 http 而不是 https', p2.baseUrl, 'http://localhost:11434/v1');
  eq('启用中的排在列表最前', (await listAIProviders())[0]?.id, p1.id);

  await setActiveProvider(p2.id);
  await setActiveProvider(p2.id);
  const liveProviders = await listAIProviders();
  eq('连点两次后仍然恰好一份启用中', liveProviders.filter((x) => x.isActive).length, 1);
  eq('启用的是最后点的那份', (await getActiveProvider())?.id, p2.id);

  const p3 = await createAIProvider({
    label: '临时配置',
    protocol: 'openai',
    baseUrl: 'https://example.com/v1',
    apiKey: 'sk-temp',
    model: 'temp',
    maxTokens: 512,
  });
  await setActiveProvider(p3.id);
  await deleteAIProvider(p3.id);
  // 删掉的正好是启用中的那份：标记必须交出去，否则用户停在「有配置但没启用」，
  // 点发送只会得到一句「没有启用中的配置」
  const afterDel = await listAIProviders();
  eq('删掉启用中的那份后仍然恰好一份启用中', afterDel.filter((x) => x.isActive).length, 1);
  // 绝不在这里写死 p1.id：交给 p1 还是 p2，取决于两者 createdAt 是否落在同一
  // 毫秒，同一毫秒时由 id 收口 —— 而 id 是随机 UUID，写死必然偶发失败
  // （实测 20 次里挂 2 次）。要守的性质是「交给了剩下的一份，而不是跟着被删的
  // 那份一起消失」，两份里是哪一份并不重要
  const heir = afterDel.find((x) => x.isActive);
  check(
    '启用标记交给了幸存者',
    heir !== undefined && (heir.id === p1.id || heir.id === p2.id),
    `实际 ${String(heir?.id)}`,
  );

  await deleteAIProvider(p1.id);
  eq('删掉启用中的那份后标记再次转移', (await getActiveProvider())?.id, p2.id);

  const lastDelete = await deleteAIProvider(p2.id);
  eq('只剩一份配置时拒绝删除', lastDelete.ok, false);
  check('拒绝时说清了原因', (lastDelete.reason ?? '').includes('至少要保留'));

  console.log('\n▸ AI 助手：地址规范化');
  eq(
    '剥掉误粘的整条 OpenAI 路径',
    normalizeBaseUrl('https://api.deepseek.com/v1/chat/completions'),
    'https://api.deepseek.com/v1',
  );
  eq(
    '剥掉误粘的整条 Anthropic 路径',
    normalizeBaseUrl('https://api.anthropic.com/v1/messages'),
    'https://api.anthropic.com/v1',
  );
  eq('非本机地址补 https', normalizeBaseUrl('api.deepseek.com/v1'), 'https://api.deepseek.com/v1');
  eq('空串仍是空串', normalizeBaseUrl('   '), '');

  console.log('\n▸ AI 助手：请求构造');
  const anth: LLMConfig = {
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    apiKey: 'sk-x',
    model: 'claude-sonnet-4-5',
    maxTokens: 0,
  };
  const oai: LLMConfig = { ...anth, protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1' };
  const turns: ChatTurn[] = [{ role: 'user', content: '你好' }];

  const ar = buildRequest(anth, 'SYS', turns, true);
  eq('Anthropic 的地址', ar.url, 'https://api.anthropic.com/v1/messages');
  eq('Anthropic 用 x-api-key', ar.headers['x-api-key'], 'sk-x');
  eq('Anthropic 带版本头', ar.headers['anthropic-version'], '2023-06-01');
  // 漏了这个头就是 CORS 预检失败，浏览器只给一句「Failed to fetch」
  eq(
    'Anthropic 带浏览器直连头',
    ar.headers['anthropic-dangerous-direct-browser-access'],
    'true',
  );
  check('Anthropic 不发 Authorization', ar.headers.Authorization === undefined);
  const ab = ar.body as Record<string, unknown>;
  eq('Anthropic 的 system 在顶层', ab.system, 'SYS');
  eq('Anthropic 的 messages 只有对话轮次', (ab.messages as unknown[]).length, 1);
  eq('maxTokens 为 0 时 Anthropic 仍然发 2048', ab.max_tokens, 2048);

  const or = buildRequest(oai, 'SYS', turns, true);
  eq('OpenAI 兼容的地址', or.url, 'https://api.deepseek.com/v1/chat/completions');
  eq('OpenAI 兼容用 Bearer', or.headers.Authorization, 'Bearer sk-x');
  const ob = or.body as Record<string, unknown>;
  const omsgs = ob.messages as { role: string; content: string }[];
  eq('OpenAI 兼容的 system 是 messages[0]', omsgs[0]?.role, 'system');
  eq('system 的内容没走样', omsgs[0]?.content, 'SYS');
  eq('对话轮次跟在 system 后面', omsgs.length, 2);
  // 省略 max_tokens 在 OpenAI 协议里是合法的，还能绕开
  // 「推理模型只认 max_completion_tokens」那类兼容问题
  check('maxTokens 为 0 时 OpenAI 兼容干脆不发这个字段', !('max_tokens' in ob));
  eq('两种协议都发 stream', [ab.stream, ob.stream].join(','), 'true,true');
  // 当前 Claude 4.6+ 与部分推理模型收到 temperature 会直接 400
  check('两种协议都不发 temperature', !('temperature' in ab) && !('temperature' in ob));

  console.log('\n▸ AI 助手：SSE 解码');
  const dec = createSSEDecoder();
  const enc = new TextEncoder();
  eq('一个 chunk 里两条帧', dec(enc.encode('data: a\n\ndata: b\n\n')).length, 2);
  eq('帧被切成两半时先不解出', dec(enc.encode('data: {"a":1}')).length, 0);
  eq('补齐换行后才解出', dec(enc.encode('\n\n')).length, 1);

  // 多字节 UTF-8 被 chunk 边界切开 —— 按字符串切片写会得到「�」，
  // 中文回复里会随机冒出乱码方块。这里只能按字节构造，字符串切片复现不出来
  const dec2 = createSSEDecoder();
  const head = enc.encode('data: {"t":"');
  const tail = enc.encode('"}\n\n');
  // 你 = E4 BD A0，好 = E5 A5 BD。切在「好」的第一个字节之后
  eq('中文字符被切开时先不解帧', dec2(new Uint8Array([...head, 0xe4, 0xbd, 0xa0, 0xe5])).length, 0);
  const rest = dec2(new Uint8Array([0xa5, 0xbd, ...tail]));
  eq('跨 chunk 的中文没有变成乱码', rest[0]?.data, '{"t":"你好"}');

  const dec3 = createSSEDecoder();
  eq('注释行与空行被忽略', dec3(enc.encode(': ping\n\ndata: x\n\n')).length, 1);

  console.log('\n▸ AI 助手：流式增量');
  const fr = (data: string): SSEFrame => ({ data });
  eq(
    'OpenAI 首帧只有 role 时没有文本',
    extractDelta('openai', fr('{"choices":[{"delta":{"role":"assistant"}}]}')),
    null,
  );
  eq('choices 为空数组时没有文本', extractDelta('openai', fr('{"choices":[]}')), null);
  eq('坏 JSON 返回 null 而不是抛错', extractDelta('openai', fr('{"choices":[{"delta":')), null);
  eq(
    '紧随其后的好帧照常解出',
    extractDelta('openai', fr('{"choices":[{"delta":{"content":"好"}}]}')),
    '好',
  );
  eq(
    '推理模型的草稿不给用户看',
    extractDelta('openai', fr('{"choices":[{"delta":{"reasoning_content":"嗯"}}]}')),
    null,
  );
  eq('Anthropic 的 message_start 没有文本', extractDelta('anthropic', fr('{"type":"message_start"}')), null);
  eq('Anthropic 的 ping 没有文本', extractDelta('anthropic', fr('{"type":"ping"}')), null);
  eq(
    'Anthropic 的文本增量',
    extractDelta(
      'anthropic',
      fr('{"type":"content_block_delta","delta":{"type":"text_delta","text":"你"}}'),
    ),
    '你',
  );

  eq('OpenAI 的结束哨兵', isStreamEnd('openai', fr('[DONE]')), true);
  // 有的网关会把 event: 行吃掉，type 字段则一直都在
  eq('Anthropic 的结束哨兵看 type 不看 event 行', isStreamEnd('anthropic', fr('{"type":"message_stop"}')), true);
  eq('普通帧不是结束哨兵', isStreamEnd('openai', fr('{"choices":[]}')), false);
  eq(
    'Anthropic 的流中途错误',
    extractStreamError('anthropic', fr('{"type":"error","error":{"message":"超载了"}}')),
    '超载了',
  );
  eq(
    'OpenAI 兼容的流中途错误',
    extractStreamError('openai', fr('{"error":{"message":"被限流"}}')),
    '被限流',
  );
  eq('正常帧不算错误', extractStreamError('openai', fr('{"choices":[]}')), null);

  console.log('\n▸ AI 助手：错误文案');
  eq(
    'OpenAI 形态的错误体',
    await readErrorBody(new Response('{"error":{"message":"额度不足"}}', { status: 401 })),
    '额度不足',
  );
  eq(
    'Anthropic 形态的错误体',
    await readErrorBody(new Response('{"type":"error","error":{"message":"模型不存在"}}', { status: 404 })),
    '模型不存在',
  );
  const htmlErr = await readErrorBody(new Response(`<html>${'x'.repeat(400)}</html>`, { status: 502 }));
  check('网关返回的 HTML 被截断到 200 字内', htmlErr.length <= 200 && htmlErr.startsWith('<html>'));
  eq('正文为空时退回状态码', await readErrorBody(new Response('', { status: 500 })), 'HTTP 500');
  check('401 指向 Key', describeLLMError(new LLMError('x', 401)).includes('Key'));
  check('404 提示检查 /v1', describeLLMError(new LLMError('x', 404)).includes('/v1'));
  check(
    '网络层失败时列出了可能的原因',
    describeLLMError(new TypeError('Failed to fetch')).includes('CORS'),
  );
  eq(
    '用户主动停止不算错误',
    describeLLMError(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    '已停止',
  );

  console.log('\n▸ AI 助手：会话与消息');
  const activeProvider = (await getActiveProvider())!;
  const th = await createAIThread(activeProvider.id);
  eq('新会话先给个占位标题', th.title, '新会话');
  eq('会话里一条消息都没有', (await listAIMessages(th.id)).length, 0);

  const m0 = await appendAIMessage(th.id, 'user', '我最近进步了吗？');
  const m1 = await appendAIMessage(th.id, 'assistant', '有进步。');
  const m2 = await appendAIMessage(th.id, 'user', '那下一阶段呢？');
  eq('seq 从 0 起递增', [m0?.seq, m1?.seq, m2?.seq].join(','), '0,1,2');

  // 同一毫秒里连写两条：靠 createdAt 排序会随机翻转，seq 不会。
  // 用户消息和它的回复落在同一毫秒里是常态，不是极端情况
  const tight = await createAIThread(activeProvider.id);
  const t0 = await appendAIMessage(tight.id, 'user', 'A');
  const t1 = await appendAIMessage(tight.id, 'assistant', 'B');
  eq('同一毫秒连写两条也不撞号', t1!.seq, t0!.seq + 1);
  eq('按 seq 读回来的顺序就是写入顺序', (await listAIMessages(tight.id)).map((m) => m.content).join(''), 'AB');

  const afterTh = await getAIThread(th.id);
  eq('会话的消息数同步更新', afterTh?.messageCount, 3);
  eq('预览取了最后一条', afterTh?.lastMessagePreview, '那下一阶段呢？');
  eq('标题由第一条用户消息定下来', afterTh?.title, '我最近进步了吗？');
  check('lastMessageAt 更新到了最后一轮', (afterTh?.lastMessageAt ?? 0) >= (m2?.createdAt ?? 0));

  await appendAIMessage(th.id, 'user', `${'很长的一句话。'.repeat(12)}\n第二行`);
  const afterLong = await getAIThread(th.id);
  check('过长的预览被截断', (afterLong?.lastMessagePreview.length ?? 999) <= 41);
  check('预览里不含换行', !(afterLong?.lastMessagePreview ?? '').includes('\n'));

  const doomed2 = await createAIThread(activeProvider.id);
  await appendAIMessage(doomed2.id, 'user', '留下两条');
  await appendAIMessage(doomed2.id, 'assistant', '好的');
  await deleteAIThread(doomed2.id);
  eq('删掉会话后读不到它的消息', (await listAIMessages(doomed2.id)).length, 0);
  check(
    '级联删的是软删除而不是抹掉',
    (await db.aiMessages.where('threadId').equals(doomed2.id).toArray()).every(
      (m) => m.deletedAt !== null && m.deletedAt !== undefined,
    ),
  );
  eq('往已删除的会话里追加返回 undefined', await appendAIMessage(doomed2.id, 'user', '在吗'), undefined);
  eq('不会把已删除的会话复活', await getAIThread(doomed2.id), undefined);
  eq('被拒绝的那条也没有写进去', (await listAIMessages(doomed2.id)).length, 0);

  console.log('\n▸ AI 助手：上下文与安全');
  const emptySnap: AIContextSnapshot = {
    today: '2026-09-23',
    heightCm: null,
    weight: null,
    bodyFat: null,
    bmi: null,
    weightDelta28Kg: null,
    weightPerWeekKg: null,
    weightLog: [],
    weeks: [],
    records: [],
    sessions: [],
    measures: [],
    goals: [],
    totalSessions: 0,
  };
  const emptyCtx = formatAIContext(emptySnap);
  // 空库时每个小节都必须有显式的一行。一个缺失的小节和「让模型自己猜」
  // 在它眼里没有区别
  check(
    '空库时每个小节都有显式的一行',
    [
      '（还没有任何体重记录）',
      '（还没有任何训练记录）',
      '（还没有记录任何身体指标）',
      '（还没有设定目标）',
      '身高：没有记录',
    ].every((s) => emptyCtx.includes(s)),
  );
  check(
    '空库时一个标题都不缺',
    ['## 今天', '## 身体', '## 体重记录', '## 训练量', '## 个人纪录', '## 目标', '## 说明'].every(
      (s) => emptyCtx.includes(s),
    ),
  );

  const richSnap: AIContextSnapshot = {
    ...emptySnap,
    heightCm: 175,
    weight: { value: 69.8, date: '2026-09-20' },
    bodyFat: { value: 18.2, date: '2026-09-20' },
    bmi: 22.8,
    weightDelta28Kg: -1.4,
    weightPerWeekKg: -0.35,
    weightLog: [{ date: '2026-09-20', weightKg: 69.8, bodyFatPct: 18.2 }],
    weeks: [
      {
        weekStart: '2026-09-21',
        sessionCount: 3,
        setCount: 42,
        volumeKg: 12500,
        byMuscle: [['back', 12]],
      },
    ],
    records: [
      {
        exerciseName: '杠铃深蹲',
        maxWeightKg: 100,
        maxWeightReps: 5,
        maxWeightDate: '2026-09-18',
        bestE1RM: 116.7,
        workingSets: 30,
      },
    ],
    sessions: [
      {
        date: '2026-09-21',
        title: '腿日',
        exercises: [{ name: '杠铃深蹲', setCount: 4, topWeightKg: 100, topReps: 5 }],
      },
    ],
    measures: [
      {
        label: '最大握力',
        unit: 'kg',
        decimals: 1,
        date: '2026-09-20',
        parts: [
          { label: '左手', value: 53 },
          { label: '右手', value: 48 },
        ],
      },
    ],
    goals: [
      {
        title: '卧推上到 100',
        metric: 'exercise_1rm',
        current: 92.5,
        target: 100,
        targetDate: '2026-12-31',
        direction: 'increase',
      },
    ],
    totalSessions: 49,
  };
  const richCtx = formatAIContext(richSnap);
  check('写出体重和它的日期', richCtx.includes('最新体重 69.8kg（09-20）'));
  check('写出 BMI', richCtx.includes('BMI 22.8'));
  check('写出近 28 天的体重速率', richCtx.includes('平均每周 -0.35kg'));
  check('个人纪录带动作名与重量', richCtx.includes('杠铃深蹲：最重 100kg×5'));
  // 占比按组数算而不是容量：自重动作的容量恒为 0
  check('训练量按肌群给了组数占比', richCtx.includes('背 29%'));
  check('其他指标带上了分项', richCtx.includes('最大握力：左手 53.0 / 右手 48.0 kg'));
  check('目标写出了还差多少', richCtx.includes('还差 7.5kg'));
  // 防幻觉的关键：明确告诉模型它没看到什么
  check('说明段点出了没有列出的训练次数', richCtx.includes('还有 48 次训练没有列出'));
  check('有数据的上下文也在长度上限内', richCtx.length <= MAX_CONTEXT_CHARS, `实际 ${richCtx.length}`);

  const sys = buildSystemPrompt();
  check('系统提示要求只根据给定数据说话', sys.includes('不要编造'));
  check('系统提示要求涉及伤病时先建议就医', sys.includes('就医'));

  const fum = buildFirstUserMessage(richCtx);
  check('首条消息把数据段包了起来', fum.includes('BMI 22.8') && fum.includes('数据结束'));

  const histTurns = buildTurns([
    { ...m0!, content: '你好' },
    { ...m1!, content: '   ' },
    { ...m2!, content: '第二句' },
  ]);
  eq('内容为空的出错占位不进历史', histTurns.length, 2);
  eq('历史顺序保持原样', histTurns.map((t) => t.content).join('|'), '你好|第二句');

  const realSnap = await getAIContextSnapshot();
  const realCtx = formatAIContext(realSnap);
  check('真实快照生成的上下文不为空', realCtx.length > 100);
  check('真实快照也在长度上限内', realCtx.length <= MAX_CONTEXT_CHARS, `实际 ${realCtx.length}`);
  check('真实快照认得出库里的训练次数', realSnap.totalSessions > 0);

  // 安全回归：这个 JSON 会被用户「存储到 iCloud Drive」。
  // 任何人日后把 aiProviders 加进备份，这一条立刻变红
  const backup2 = await exportBackup();
  check('备份文件里不含 API Key', !JSON.stringify(backup2).includes(secret));
  check('备份里没有模型配置整张表', !('aiProviders' in (backup2.data as unknown as Record<string, unknown>)));
  check(
    '备份带上了会话与消息',
    backup2.data.aiThreads.length > 0 && backup2.data.aiMessages.length > 0,
  );
  // 密钥一旦进了备份就会跟着文件到处跑。这条断言和上面两条互为双保险
  check('备份里连 Key 的前缀都没有', !JSON.stringify(backup2).includes('sk-smoke'));

  // 备份的五处协同点少改一处，新数据就会「导得出去、导不回来」——
  // 而且不会报错，只是静默地少一批。往返一次才测得到
  const threadsBeforeTrip = (await listAIThreads()).length;
  const aiRoundTrip = await importBackup(backup2);
  check('带 AI 数据的备份可以原样导入回来', aiRoundTrip.ok, aiRoundTrip.reason);
  eq('往返后会话没多也没少', (await listAIThreads()).length, threadsBeforeTrip);
  eq('往返后消息也没多也没少', (await listAIMessages(th.id)).length, backup2.data.aiMessages.filter((m) => m.threadId === th.id && !m.deletedAt).length);

  // ─────────────────────────────────────────────────────────
  // 训练统计与跟踪动作（repo 层）
  //
  // 纯函数的行为在上面各自测过了，这一段测的是**接线**：窗口怎么算、
  // 软删除在哪一层过滤、PR 走的是哪一份数据。这些错了不会让纯函数变红，
  // 只会让页面上的数字悄悄变成另一个口径的。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 训练统计：窗口');

  const statsToday = await getTrainingStats(1);
  eq('统计结果恒含 9 个肌群', statsToday.intensity.length, MUSCLE_GROUPS.length);
  eq('1 天窗的天数', statsToday.days, 1);
  eq('窗口左端是今天零点', toDateStr(statsToday.from), toDateStr(new Date()));
  eq('窗口右端是明天零点（不是此刻）', toDateStr(statsToday.to), toDateStr(addDays(new Date(), 1)));
  eq(
    '归类组数 + 未归类组数 = 原始组数',
    statsToday.load.byMuscle.reduce((n, r) => n + r.primarySets, 0) + statsToday.load.unattributedSets,
    statsToday.load.setCount,
  );
  check(
    '窗口内有已完成的训练（正在练的那次不算）',
    statsToday.time.sessionCount > 0,
    `实际 ${statsToday.time.sessionCount} 次`,
  );

  const stats4w = await getTrainingStats(28);
  eq('4 周窗的天数', stats4w.days, 28);
  check(
    '窗口放大不会让组数变少（守卫：证明真的按窗口筛了）',
    stats4w.load.setCount >= statsToday.load.setCount,
    `4 周 ${stats4w.load.setCount} 组 < 今天 ${statsToday.load.setCount} 组`,
  );

  const statsAll = await getTrainingStats('all');
  check('全部历史的窗口至少一整天', statsAll.days >= 1, `实际 ${statsAll.days} 天`);
  check(
    '全部历史的组数不少于 4 周窗',
    statsAll.load.setCount >= stats4w.load.setCount,
    `全部 ${statsAll.load.setCount} < 4 周 ${stats4w.load.setCount}`,
  );
  check(
    '全部历史的窗口右端也是明天零点',
    toDateStr(statsAll.to) === toDateStr(addDays(new Date(), 1)),
    toDateStr(statsAll.to),
  );

  console.log('\n▸ 跟踪动作：PR 看全部历史，热力图看窗口');

  // 造一条**窗口之外**的历史。直接写库而不是走 addSet：addSet 把 completedAt
  // 钉成此刻，造不出一年前的记录，而这正是要测的那个差别
  const YEAR = 365 * 86_400_000;
  const pastT = Date.now() - YEAR;
  const pastWeId = newId();
  const pastSessionId = newId();
  await db.sessions.add({
    id: pastSessionId, startedAt: pastT, endedAt: pastT + 3_600_000, status: 'completed',
    createdAt: pastT, updatedAt: pastT, deletedAt: null,
  });
  await db.workoutExercises.add({
    id: pastWeId, sessionId: pastSessionId, exerciseId: bench.id, order: 0,
    exerciseNameSnapshot: '杠铃卧推', createdAt: pastT, updatedAt: pastT, deletedAt: null,
  });
  await db.sets.add({
    id: newId(), workoutExerciseId: pastWeId, sessionId: pastSessionId, exerciseId: bench.id,
    setIndex: 1, weightKg: 200, reps: 1, isWarmup: false,
    completedAt: pastT, createdAt: pastT, updatedAt: pastT, deletedAt: null,
  });

  const tracked = await getTrackedRecords();
  const benchRec = tracked.records.find((r) => r.exerciseId === bench.id)!;
  eq('进步页认下一年前的 PR', benchRec.maxWeight, 200);
  eq('进步页顺带给出动作名', benchRec.name, '杠铃卧推');
  eq('跟踪列表按传入顺序出卡片', tracked.records.length, tracked.ids.length);

  const statsAfterPast = await getTrainingStats(1);
  eq(
    '热力图只看窗口，一年前那组不进今天的统计',
    statsAfterPast.load.setCount,
    statsToday.load.setCount,
  );

  // 软删除的组必须从统计里消失。这里单独造一组、删掉、再比一次 ——
  // 套件前面删过训练（软删除连带删掉了它的组），但那些组都带着「今天」的
  // 时间戳，跟着窗口一起漂：过滤条件去掉之后两边同时多算，差值是 0，
  // 断言照样是绿的。**必须造一条只影响一边的记录才测得到这个过滤。**
  const ghostWeId = newId();
  const ghostSetId = newId();
  const ghostT = Date.now();
  await db.workoutExercises.add({
    id: ghostWeId, sessionId: pastSessionId, exerciseId: bench.id, order: 1,
    exerciseNameSnapshot: '杠铃卧推', createdAt: ghostT, updatedAt: ghostT, deletedAt: null,
  });
  await db.sets.add({
    id: ghostSetId, workoutExerciseId: ghostWeId, sessionId: pastSessionId, exerciseId: bench.id,
    setIndex: 2, weightKg: 300, reps: 1, isWarmup: false,
    completedAt: ghostT, createdAt: ghostT, updatedAt: ghostT, deletedAt: null,
  });

  const withGhost = await getTrainingStats(1);
  eq('刚写入的组立刻进统计', withGhost.load.setCount, statsToday.load.setCount + 1);

  await db.sets.update(ghostSetId, { deletedAt: ghostT, updatedAt: ghostT });
  const withoutGhost = await getTrainingStats(1);
  eq('软删除的组从统计里消失', withoutGhost.load.setCount, statsToday.load.setCount);

  // 每周容量柱状图。用户看到的是一排柱子、底下写着「12 周」，所以这里要证的
  // 不是「算出了几个数」，而是**柱子和周真的对得上**：对不上的话柱高是错的，
  // 而柱高错了不会让任何纯函数变红
  console.log('\n▸ 每周容量：柱子和周对齐');

  const weeksToday = await getTrainingStats(1);
  eq('1 天窗只画本周一根柱子', weeksToday.weeks.length, 1);
  eq(
    '窗口再窄，最后一根柱子也是本周',
    toDateStr(weeksToday.weeks[0]!.weekStart),
    toDateStr(startOfWeek(new Date())),
  );
  check(
    '每根柱子都落在周一',
    weeksToday.weeks.every((b) => b.weekStart.getDay() === 1),
  );

  const weeks4w = await getTrainingStats(28);
  check(
    '相邻柱子正好差 7 天（守卫：证明是按周分桶，不是按天）',
    weeks4w.weeks.every(
      (b, i, a) => i === 0 || daysBetween(a[i - 1]!.weekStart, b.weekStart) === 7,
    ),
    weeks4w.weeks.map((b) => toDateStr(b.weekStart)).join(','),
  );
  check('4 周窗不超过 5 根柱子（两端不满一周各占一根）', weeks4w.weeks.length <= 5, `实际 ${weeks4w.weeks.length} 根`);
  check('短窗口不标截断', !weeks4w.weeksTruncated);

  // 上面那条一年前的记录让「全部历史」跨了 53 周。柱子不能跟着画 53 根 ——
  // 390pt 宽下每根会细成一条线
  const allFresh = await getTrainingStats('all');
  eq('窗口再长也最多画 26 根柱子', allFresh.weeks.length, MAX_VOLUME_WEEKS);
  check('并且说明「只画了最近 26 周」', allFresh.weeksTruncated);
  eq(
    '截断时留下的是最近的那些周',
    toDateStr(allFresh.weeks.at(-1)!.weekStart),
    toDateStr(startOfWeek(new Date())),
  );
  // 柱子和「总容量」那一格比的是同一个东西 —— 但只有 load.tonnage 是同口径的。
  // totalVolume 把兼练肌群那半份也算了进去，拿它比会得出「柱子远小于总量」，
  // 而界面上那行说明却写着「略多于」，两边对不上
  const barsSum = (w: { volume: number }[]) => w.reduce((n, b) => n + b.volume, 0);
  check(
    '不截断时柱子之和 ≈ tonnage（头尾两周不满 7 天，只会略多）',
    barsSum(weeks4w.weeks) >= weeks4w.load.tonnage - 1e-9,
    `柱子合计 ${barsSum(weeks4w.weeks)} < tonnage ${weeks4w.load.tonnage}`,
  );
  eq(
    '柱子之和就是同一窗口内的原始训练量',
    barsSum(weeks4w.weeks),
    weeks4w.load.tonnage,
  );
  check(
    '守卫：拿 totalVolume 去比就对不上（兼练加权不是柱子的口径）',
    barsSum(weeks4w.weeks) < weeks4w.load.totalVolume,
    `柱子 ${barsSum(weeks4w.weeks)} / totalVolume ${weeks4w.load.totalVolume}`,
  );
  // 截断时方向相反：更早的 27 周根本没画出来，柱子当然少于总量。
  // 界面上那行说明因此是分两句写的
  check(
    '截断时柱子之和**少于** tonnage（早的那些周没画）',
    barsSum(allFresh.weeks) <= allFresh.load.tonnage + 1e-9,
    `柱子合计 ${barsSum(allFresh.weeks)} > tonnage ${allFresh.load.tonnage}`,
  );

  console.log('\n▸ 跟踪列表解析');

  const allExercises = await listExercises(true);
  const byId = new Map(allExercises.map((e) => [e.id, e]));

  const defaults = resolveTrackedExerciseIds({}, byId);
  eq('从没设过时回落默认三项', defaults.length, 3);
  eq(
    '默认就是卧推、深蹲、硬拉',
    defaults.map((id) => byId.get(id)?.name).join(','),
    '杠铃卧推,杠铃深蹲,硬拉',
  );
  eq(
    '默认 id 指的是真实存在的动作（种子 key 拼错会被这条抓住）',
    defaults.every((id) => byId.has(id)),
    true,
  );

  const squatId = byId.get(seedId('squat'))!.id;
  const deadliftId = byId.get(seedId('deadlift'))!.id;

  // `[]` 和 `undefined` 必须是两种状态：合并的话用户永远删不掉「杠铃深蹲」
  eq('明确清空后不回落', resolveTrackedExerciseIds({ trackedExerciseIds: [] }, byId).length, 0);
  eq('undefined 才回落', resolveTrackedExerciseIds({ trackedExerciseIds: undefined }, byId).length, 3);
  eq(
    '悬空的 id 被剔除',
    resolveTrackedExerciseIds({ trackedExerciseIds: ['没有这个动作', squatId] }, byId).join(','),
    squatId,
  );
  eq(
    '保序去重',
    resolveTrackedExerciseIds(
      { trackedExerciseIds: [deadliftId, squatId, deadliftId] },
      byId,
    ).join(','),
    [deadliftId, squatId].join(','),
  );
  eq(
    '超过上限就截断',
    resolveTrackedExerciseIds({ trackedExerciseIds: allExercises.map((e) => e.id) }, byId).length,
    MAX_TRACKED_EXERCISES,
  );

  // 归档不等于放弃跟踪：用户特意把它放上列表，归档只表示「不再从这里新建」
  await setExerciseArchived(squatId, true);
  eq(
    '已归档的动作仍留在跟踪列表里',
    resolveTrackedExerciseIds({ trackedExerciseIds: [squatId] }, byId).join(','),
    squatId,
  );
  await setExerciseArchived(squatId, false);

  // 改名之后仍解析到同一个动作 —— 这条守着「用 id 不用中文名」这个决定
  const deadliftName = byId.get(deadliftId)!.name;
  await updateExercise(deadliftId, { name: '传统硬拉' });
  const afterRename = new Map((await listExercises(true)).map((e) => [e.id, e]));
  eq(
    '动作改名后跟踪列表不受影响',
    resolveTrackedExerciseIds({ trackedExerciseIds: DEFAULT_TRACKED_EXERCISE_IDS }, afterRename).join(','),
    DEFAULT_TRACKED_EXERCISE_IDS.join(','),
  );
  eq(
    '改名后进步页显示的是新名字',
    (await getTrackedRecords()).records.find((r) => r.exerciseId === deadliftId)?.name,
    '传统硬拉',
  );
  await updateExercise(deadliftId, { name: deadliftName });

  console.log('\n▸ 跟踪列表的写入与备份');

  await setTrackedExerciseIds(allExercises.map((e) => e.id));
  eq(
    '写入时就截断，不留下「存了 8 项只显示 6 项」',
    (await getSettings()).trackedExerciseIds?.length,
    MAX_TRACKED_EXERCISES,
  );

  await setTrackedExerciseIds([bench.id]);
  const backupBeforeTrip = await exportBackup();
  check(
    '备份里没有跟踪动作列表（和 API Key、身高同一个先例）',
    !JSON.stringify(backupBeforeTrip).includes('trackedExerciseIds'),
  );
  await importBackup(backupBeforeTrip);
  eq(
    '导入备份不会清空跟踪列表',
    (await getSettings()).trackedExerciseIds?.join(','),
    bench.id,
  );

  await setTrackedExerciseIds([]);
  eq('清空后就是空的，不回落默认', (await getTrackedRecords()).records.length, 0);

  await db.delete();

  console.log(`\n${'─'.repeat(46)}`);
  console.log(failed === 0 ? `✅ 全部通过：${passed} 项` : `❌ ${failed} 项失败，${passed} 项通过`);
  console.log('─'.repeat(46));
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\n测试执行出错：', err);
  process.exit(1);
});
