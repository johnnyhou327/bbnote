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
  abandonGoal,
  addSet,
  addWorkoutExercise,
  appendAIMessage,
  archiveGoal,
  bootstrap,
  createAIMemory,
  createAIProvider,
  createAIThread,
  createExercise,
  createDerivedMeasureType,
  createGoal,
  createMeasureType,
  createWorkoutPlan,
  AI_THREAD_TRASH_RETENTION_MS,
  deleteAIMemory,
  deleteAIMessage,
  deleteAIProvider,
  deleteAIThread,
  deleteBodyMetric,
  deleteExercise,
  deleteMeasure,
  deleteMeasureType,
  deleteSession,
  deleteWorkoutPlan,
  deleteSet,
  discardSession,
  exportBackup,
  finishSession,
  getActiveProvider,
  getActiveSession,
  getAIContextSnapshot,
  getAIThread,
  getBodyMetricByDate,
  getExerciseHistory,
  getGoal,
  getLastSessionTemplate,
  getMeasureType,
  getSession,
  getSettings,
  ignoreMemoryContents,
  getTrackedRecords,
  getTrainingStats,
  getWorkoutPlan,
  importBackup,
  listAIMemories,
  listIgnoredMemoryContents,
  listAIMessages,
  listAIProviders,
  listAIThreads,
  listDeletedAIThreads,
  listBodyMetrics,
  listDeletedWorkoutPlans,
  listExercises,
  listGoals,
  listMeasureTypes,
  listMeasures,
  listMeasuresByDate,
  listMeasuresByType,
  listSessions,
  listSetsBySession,
  listSetsByWorkoutExercise,
  listWorkoutExercises,
  listWorkoutPlans,
  logWorkout,
  appendToSession,
  getGoalPeriodStats,
  getSetsInRange,
  markGoalAchievements,
  mergeAIMemories,
  setGoalReview,
  setGoalStatus,
  snoozeGoalExpiry,
  extendGoal,
  getTrainingStatsInRange,
  getWorkoutLogInRange,
  MAX_VOLUME_WEEKS,
  newId,
  purgeAIThread,
  purgeExpiredAIThreads,
  purgeWorkoutPlan,
  removeWorkoutExercise,
  renameComponentLabel,
  resolveTrackedExerciseIds,
  restoreAIThread,
  restoreWorkoutPlan,
  setActiveProvider,
  setDerivedAgg,
  setExerciseArchived,
  setMeasureTypeOrder,
  setMeasureTypeTracked,
  setTrackedExerciseIds,
  startSession,
  startSessionFromPlan,
  startSessionWithEntries,
  startSessionWithExercises,
  updateAIMemory,
  updateAIThread,
  updateExercise,
  updateGoal,
  updateMeasureType,
  updateSession,
  updateSet,
  updateSettings,
  updateWorkoutPlan,
  upsertBodyMetric,
  upsertMeasure,
} from '../src/db/repo';
import { seedId, seedKeyOf } from '../src/db/seed';
import { EXERCISE_GUIDES, guideFor } from '../src/db/exerciseNotes';
import {
  ANTERIOR_SHAPES,
  BODY_VIEWBOX,
  heatColorsOf,
  heatRamp,
  MUSCLE_TO_GROUP,
  NEUTRAL_MUSCLE_KEYS,
  POSTERIOR_SHAPES,
  SHAPE_MUSCLE_KEYS,
  heatColorOf,
  neutralFillOf,
} from '../src/components/bodyData';
import type { MuscleIntensityLevel } from '../src/lib/calc';
import {
  MAX_HISTORY_IMAGES,
  MAX_MEMORY_BLOCK_CHARS,
  MAX_STATE_CARD_CHARS,
  buildFirstUserMessage,
  buildSystemPrompt,
  buildTurns,
  dayLabel,
  formatAIStateCard,
  formatMemoryBlock,
  formatResumeNote,
  type AIContextSnapshot,
} from '../src/lib/aiContext';
import {
  MAX_MEMORY_CANDIDATES,
  formatExtractionInput,
  formatMergeInput,
  mergeMemories,
  parseMemoryCandidates,
  parseMergedMemory,
} from '../src/lib/memoryExtract';
import {
  addPendingMemories,
  clearPendingMemories,
  getPendingMemories,
  ignorePendingMemories,
  maybeExtractMemories,
  resetMemoryExtraction,
} from '../src/lib/memoryCandidates';
import {
  MAX_THREAD_SUMMARY_CHARS,
  MIN_SUMMARY_MESSAGES,
  SUMMARY_RECENT_MESSAGES,
  formatSummaryInput,
  maybeSummarizeThread,
  parseThreadSummary,
  summaryCandidates,
} from '../src/lib/threadSummary';
import {
  SPEECH_LANGUAGE,
  buildSpeechContext,
  composeSpeechText,
  isSpeechSupported,
  setSpeechBackend,
  speechErrorMessage,
  type SpeechBackend,
} from '../src/lib/speech';
import {
  MAX_IMPORT_CHARS,
  buildImportBlock,
  findVideoLink,
  prepareImport,
  preparePastedText,
  stripSubtitle,
} from '../src/lib/textImport';
import {
  LLMError,
  applyToolCallDelta,
  buildRequest,
  cfgOf,
  createToolCallState,
  describeLLMError,
  extractDelta,
  extractReasoning,
  extractStopReason,
  extractStreamError,
  extractToolCallDeltas,
  isStreamEnd,
  normalizeBaseUrl,
  readErrorBody,
  readToolCalls,
  streamRequest,
  type ChatTurn,
  type LLMConfig,
  type StreamEvent,
  type ToolDef,
  type WireTurn,
} from '../src/lib/llm';
import { DsmlStreamFilter, type DsmlFilterEvent } from '../src/lib/dsml';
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
  BODYWEIGHT_STALE_DAYS,
  BODYWEIGHT_VOLUME_SEED_KEYS,
  bodyweightEstimateWarning,
  bodyweightLookup,
  bodyweightVolumeFactor,
  forgottenSessionGap,
  lastActivityAt,
  latestBodyweightOf,
  planProgress,
  planSessionSummary,
  setMeetsPlanTarget,
  sessionEndAt,
  setVolume,
  type MuscleLoadWindow,
} from '../src/lib/calc';
import {
  deriveTargetScalars,
  planRowsProgress,
  planRowsSummary,
  planSetActualText,
  planSetTargetText,
  planTargetsOfExercise,
  planTargetsOfItem,
  planTargetsText,
  qualityRateText,
  qualitySummary,
} from '../src/lib/planTargets';
import {
  goalMatchesFilter,
  goalTrendPoints,
  goalWindow,
} from '../src/lib/goalTrend';
import {
  archiveStats,
  daysEarly,
  expirySnoozePatch,
  extendPatch,
  firstAchievedDate,
  goalAchievedDate,
  goalAchievedLatched,
  goalDisplayState,
  goalEndDate,
  goalExpiryPrompt,
  goalProgressWithLatch,
} from '../src/lib/goalLifecycle';
import {
  addDays,
  ageOn,
  backupFilename,
  daysBetween,
  formatTime,
  fromDateStr,
  humanDay,
  recentDayRange,
  startOfWeek,
  toDateStr,
  todayStr,
  weekKey,
} from '../src/lib/date';
import {
  CALIPER_SITES,
  JP3,
  SEX_LABEL,
  SIRI,
  caliperBodyFat,
  caliperBreakdown,
  formatBodyFat,
  jacksonPollock3,
  matchCaliperSites,
  resolveCaliper,
} from '../src/lib/bodyFat';
import { AVATAR_MAX_INPUT_BYTES, AVATAR_SIZE, fileToAvatarDataUrl, squareCrop } from '../src/lib/avatar';
import {
  IMAGE_FALLBACK_MAX_BYTES,
  MAX_IMAGE_INPUT_BYTES,
  dataUrlBytes,
  fileToChatImage,
  fitInside,
} from '../src/lib/imageInput';
import { computeDerived, describeDerived } from '../src/lib/derivedMetrics';
import {
  DEFAULT_THEME,
  THEMES,
  THEME_STORAGE_KEY,
  THEME_TOKENS,
  getThemeId,
  isThemeId,
  resolveTheme,
} from '../src/lib/theme';
import { chartPaletteOf } from '../src/components/charts/chartUtils';
import {
  AI_READ_TOOLS,
  AI_TOOLS,
  AI_WRITE_TOOLS,
  TOOL_RESULT_MAX_CHARS,
  encodeToolResult,
  isWriteTool,
  prepareWrite,
  resolveExercise,
  resolvePlan,
  resolveGoal,
  runTool,
} from '../src/lib/aiTools';
import { buildSessionLabels, groupByDay, realStartTime } from '../src/lib/sessionLabel';
import { APP_VERSION } from '../src/lib/version';
import {
  AI_MEMORY_CATEGORY_LABEL,
  GOAL_STATUS_LABEL,
  MAX_MEMORY_CHARS,
  MAX_MESSAGE_IMAGES,
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  type AIMessage,
  type BackupFile,
  type BodyMetric,
  type DateStr,
  type DerivedAgg,
  type Exercise,
  type Goal,
  type ID,
  type Measure,
  type MeasureType,
  type MuscleGroup,
  type PlanItem,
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
  eq('手动加的动作标了计划外', we.fromPlan, false);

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
  // 自重容量（Hevy 口径）
  //
  // 只认内置的四个动作（引体、反手引体、双杠臂屈伸、倒立撑）：它们 100%
  // 由体重构成，加也是加自己的重量。俯卧撑这类部分自重的动作仍算 0 ——
  // 姿势决定承担比例，乘全体重是假精确。用户自建的同名动作也不自动算。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 自重容量（Hevy 口径）');

  /** 某天中午的时间戳：按组完成日判体重时用，避开零点与夏令时的边界 */
  const dayAt = (day: DateStr) => fromDateStr(day).getTime() + 12 * 3_600_000;

  const bwSet = (
    exerciseId: ID,
    weightKg: number,
    reps: number,
    isWarmup = false,
    completedAt = Date.now(),
  ): SetEntry => ({
    id: `bw-${exerciseId}-${reps}-${weightKg}`,
    workoutExerciseId: 'bw-we',
    sessionId: 'bw-session',
    exerciseId,
    setIndex: 1,
    weightKg,
    reps,
    isWarmup,
    completedAt,
    createdAt: 0,
    updatedAt: 0,
  });

  eq(
    '按体重计容量的动作正好是四个',
    [...BODYWEIGHT_VOLUME_SEED_KEYS].sort().join(','),
    'chinup,dip,handstand-pushup,pullup',
  );
  eq('内置引体因子为 1', bodyweightVolumeFactor(seedId('pullup')), 1);
  eq('内置倒立撑因子为 1', bodyweightVolumeFactor(seedId('handstand-pushup')), 1);
  eq('俯卧撑因子为 0', bodyweightVolumeFactor(seedId('pushup')), 0);
  eq('自建同名动作因子为 0', bodyweightVolumeFactor('custom-pullup'), 0);

  eq('引体 10 次 = 体重×10', setVolume(bwSet(seedId('pullup'), 0, 10), 80), 800);
  eq('反手引体同样计入', setVolume(bwSet(seedId('chinup'), 0, 10), 80), 800);
  eq('双杠臂屈伸同样计入', setVolume(bwSet(seedId('dip'), 0, 8), 80), 640);
  eq('倒立撑同样计入', setVolume(bwSet(seedId('handstand-pushup'), 0, 5), 80), 400);
  eq(
    '负重引体 = (负重 + 体重) × 次数',
    setVolume(bwSet(seedId('pullup'), 10, 8), 80),
    720,
  );
  eq('俯卧撑仍然是 0', setVolume(bwSet(seedId('pushup'), 0, 20), 80), 0);
  eq('悬垂举腿仍然是 0', setVolume(bwSet(seedId('hanging-leg-raise'), 0, 12), 80), 0);
  eq('自建「引体向上」不自动算体重', setVolume(bwSet('custom-pullup', 0, 10), 80), 0);
  eq('不传体重时保持旧口径（0）', totalVolume([bwSet(seedId('pullup'), 0, 10)]), 0);
  eq(
    '热身组即使算体重也不计入容量',
    totalVolume([bwSet(seedId('pullup'), 0, 10, true)], 80),
    0,
  );
  eq(
    'totalVolume 汇总时引体与杠铃同口径',
    totalVolume([bwSet(seedId('pullup'), 0, 10), bwSet(seedId('squat'), 100, 5)], 80),
    1300,
  );

  const bwWeek = weeklyBuckets(
    [bwSet(seedId('pullup'), 0, 10)],
    [startOfWeek(new Date())],
    () => 'back',
    80,
  );
  eq('周汇总含自重容量', bwWeek[0]?.volume, 800);
  const bwLoad = muscleLoadWindow(
    [bwSet(seedId('pullup'), 0, 10)],
    startOfWeek(new Date()),
    addDays(new Date(), 1),
    () => [{ muscle: 'back', weight: 1 }],
    80,
  );
  eq('部位负载的原始容量含自重', bwLoad.tonnage, 800);
  eq('部位负载的分摊容量含自重', bwLoad.totalVolume, 800);

  console.log('\n▸ 体重取最新一次 / 过期提醒');

  const bwMetric = (date: DateStr, weightKg: number): BodyMetric => ({
    id: `bm-${date}`,
    date,
    weightKg,
    bodyFatPct: null,
    createdAt: 0,
    updatedAt: 0,
  });
  eq(
    '最新体重取日期最大的一条',
    latestBodyweightOf([bwMetric('2026-09-01', 70), bwMetric('2026-09-08', 69)])?.kg,
    69,
  );
  eq(
    '最新体重的日期也一起给出',
    latestBodyweightOf([bwMetric('2026-09-01', 70), bwMetric('2026-09-08', 69)])?.date,
    '2026-09-08',
  );
  eq(
    '体重为空的记录不参与',
    latestBodyweightOf([bwMetric('2026-09-01', 70), { ...bwMetric('2026-09-08', 69), weightKg: null }])?.kg,
    70,
  );
  eq('没有体重记录返回 null', latestBodyweightOf([]), null);

  // ── 历史训练用「当时」的体重，不拿今天的体重改写过去 ──
  const lookup = bodyweightLookup([
    bwMetric('2026-09-01', 70),
    bwMetric('2026-10-01', 80),
  ]);
  eq(
    '训练日在第二次称重之后，用 80kg',
    setVolume(bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-10-05')), lookup),
    800,
  );
  eq(
    '训练日在两次称重之间，用 70kg（不是最新的 80kg）',
    setVolume(bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-09-05')), lookup),
    700,
  );
  eq(
    '称重当天就算数',
    setVolume(bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-09-01')), lookup),
    700,
  );
  eq(
    '早于第一次称重时没有体重可用，按 0 计',
    setVolume(bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-08-20')), lookup),
    0,
  );
  eq(
    '后来的体重不会倒着用在更早的训练上',
    totalVolume(
      [
        bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-09-05')),
        bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-10-05')),
      ],
      lookup,
    ),
    1500,
  );
  eq(
    '历史组的负重仍然叠加',
    setVolume(bwSet(seedId('pullup'), 10, 5, false, dayAt('2026-09-05')), lookup),
    400,
  );
  eq(
    '俯卧撑在历史里也还是 0',
    setVolume(bwSet(seedId('pushup'), 0, 20, false, dayAt('2026-09-05')), lookup),
    0,
  );

  eq('过期阈值是 10 天', BODYWEIGHT_STALE_DAYS, 10);
  eq(
    '没有体重时提醒记一次',
    bodyweightEstimateWarning(
      [bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-09-20'))],
      [],
    )?.includes('还没有记录体重'),
    true,
  );
  eq(
    '没有相关动作时不提醒（哪怕没体重）',
    bodyweightEstimateWarning(
      [bwSet(seedId('pushup'), 0, 20, false, dayAt('2026-09-20'))],
      [],
    ),
    null,
  );
  eq(
    '刚好 10 天不提醒',
    bodyweightEstimateWarning(
      [bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-09-20'))],
      [bwMetric('2026-09-10', 69)],
    ),
    null,
  );
  eq(
    '11 天提醒，并带上天数与体重',
    bodyweightEstimateWarning(
      [bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-09-20'))],
      [bwMetric('2026-09-09', 69)],
    )?.includes('11 天前记录的（69kg）'),
    true,
  );
  eq(
    '只按训练日判断，后来称重不能消除那次的过期提醒',
    bodyweightEstimateWarning(
      [bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-09-20'))],
      [bwMetric('2026-09-01', 69), bwMetric('2026-10-01', 72)],
    )?.includes('19 天前记录的（69kg）'),
    true,
  );
  eq(
    '训练早于所有称重时提醒没有体重',
    bodyweightEstimateWarning(
      [bwSet(seedId('pullup'), 0, 10, false, dayAt('2026-08-20'))],
      [bwMetric('2026-09-01', 69)],
    )?.includes('还没有记录体重'),
    true,
  );
  eq(
    '只有热身组时不提醒',
    bodyweightEstimateWarning(
      [bwSet(seedId('pullup'), 0, 10, true, dayAt('2026-09-20'))],
      [bwMetric('2026-09-01', 69)],
    ),
    null,
  );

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

  // ── 忘了点「完成」──────────────────────────────────────
  eq(
    '最后一组取最晚的完成时刻',
    lastActivityAt([{ completedAt: 1000 }, { completedAt: 5000 }, { completedAt: 3000 }]),
    5000,
  );
  eq('一组都没有时没有活动时刻', lastActivityAt([]), null);
  eq(
    '最后一组很近时结束时间用当下',
    sessionEndAt(1000, 1000 + HOUR, 1000 + HOUR + 10 * 60_000),
    1000 + HOUR + 10 * 60_000,
  );
  eq(
    '隔夜才点完成时按最后一组结束',
    sessionEndAt(1000, 1000 + HOUR, 1000 + HOUR + 15 * HOUR),
    1000 + HOUR,
  );
  eq('没有组时退回当下', sessionEndAt(1000, null, 5000), 5000);
  eq(
    '最后一组早于开始时刻的脏数据不让结束早于开始',
    sessionEndAt(1000, 500, 1000 + 20 * HOUR),
    1000,
  );
  eq('空档超过阈值才提示', forgottenSessionGap(1000 + HOUR + 3 * HOUR, 1000 + HOUR), 3 * HOUR);
  eq(
    '两小时以内的空档不提示（训练中途的长休息照常算）',
    forgottenSessionGap(1000 + HOUR + 2 * HOUR, 1000 + HOUR),
    null,
  );
  eq('没有结束时间不提示', forgottenSessionGap(null, 1000), null);
  eq('没有组不提示', forgottenSessionGap(1000, null), null);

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

  eq('色阶五档', heatRamp().length, 5);
  eq('色阶档位与 calc 的五个一致', heatRamp().map((s) => s.level).join(','), 'none,low,near,in,over');
  eq('五档颜色互不相同', new Set(heatRamp().map((s) => s.color)).size, 5);
  eq(
    '查不到的档位回落到「未练到」而不是抛异常',
    heatColorOf('没这个档位' as MuscleIntensityLevel),
    heatRamp()[0]!.color,
  );
  eq(
    '每一档都有区间文案（图例和表格共用）',
    heatRamp().every((s) => s.label.length > 0 && s.hint.length > 0),
    true,
  );
  // 名字现在只有一个出处（MUSCLE_LEVEL_LABEL），色阶从这里取。这条守着它别被
  // 就地改回去 —— 统计页的表格用的是 calc 那份，两边各写一份就会出现
  // 「图例说达标、表格说够量」，而两个词分别看都合理，没人会发现
  eq(
    '色阶的档位名字就是 calc 里那一份',
    heatRamp().map((s) => s.label).join(','),
    heatRamp().map((s) => MUSCLE_LEVEL_LABEL[s.level]).join(','),
  );
  eq(
    '五个档位都有说法',
    Object.keys(MUSCLE_LEVEL_LABEL).length,
    heatRamp().length,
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

  const ratios = heatRamp().map((s) => contrastOnCard(s.color));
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

  // 长按拖动排序：只把用户看见的那几项排到前面，其余项按原相对顺序接在后面。
  // 直接给可见项写 0..n-1 而不处理其余项的话，未跟踪指标会和它们撞号，
  // 指标库（按分类分组后仍按 sortOrder）就会莫名其妙换序
  const orderBefore = (await listMeasureTypes(true)).map((t) => t.id);
  await setMeasureTypeOrder([single.id, custom.id]);
  const ordered = await listMeasureTypes(true);
  eq(
    '拖动的两项排到最前，顺序照传进来的',
    ordered.slice(0, 2).map((t) => t.id).join(','),
    `${single.id},${custom.id}`,
  );
  eq('没参与拖动的项一个不少', ordered.length, orderBefore.length);
  eq(
    '其余项保持原来的相对顺序',
    ordered.slice(2).map((t) => t.id).join(','),
    orderBefore.filter((id) => id !== single.id && id !== custom.id).join(','),
  );
  check(
    '序号连续且从 0 开始，没有和别的项撞号',
    ordered.every((t, i) => t.sortOrder === i),
    ordered.map((t) => `${t.label}:${t.sortOrder}`).join(' '),
  );
  // 重复的 id 与认不出的 id 不能把整次排序弄乱
  await setMeasureTypeOrder([custom.id, custom.id, 'no-such-id', single.id]);
  eq(
    '重复 / 不存在的 id 被忽略',
    (await listMeasureTypes(true)).slice(0, 2).map((t) => t.id).join(','),
    `${custom.id},${single.id}`,
  );
  await setMeasureTypeOrder(orderBefore);
  eq(
    '可以完整还原原来的顺序',
    (await listMeasureTypes(true)).map((t) => t.id).join(','),
    orderBefore.join(','),
  );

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

  // ─────────────────────────────────────────────
  // 自动计算的指标
  // ─────────────────────────────────────────────
  console.log('\n▸ 自动计算指标');
  const source = await createMeasureType({
    label: '训练日握力',
    unit: 'kg',
    category: 'training',
    decimals: 1,
    componentLabels: ['左手', '右手'],
  });
  await upsertMeasure('2026-09-01', source.id, { c1: 50, c2: 60 });
  await upsertMeasure('2026-09-05', source.id, { c1: 55, c2: 58 });
  await upsertMeasure('2026-09-10', source.id, { c1: 52, c2: 56 });

  /** 类型可能已经不存在（比如被删了），算不出来就是空结果 */
  const deriveSnapshot = (type: MeasureType | null | undefined, rows: Measure[]) =>
    type ? computeDerived(type, rows) : { values: {}, dates: {}, sourceCount: 0, latestDate: null };

  const mk = (agg: DerivedAgg, srcRows = sourceRows) =>
    computeDerived(
      {
        components: [
          { key: 'c1', label: '左手' },
          { key: 'c2', label: '右手' },
        ],
        derived: { sourceTypeId: source.id, agg, componentKeys: ['c1', 'c2'] },
      },
      srcRows,
    );

  const sourceRows = await listMeasuresByType(source.id);
  eq('来源指标有 3 条记录', sourceRows.length, 3);

  const maxed = mk('max');
  eq('最大值（左手）', maxed.values['c1'], 55);
  eq('最大值（右手）', maxed.values['c2'], 60);
  eq('最大值取自最早达到那天', maxed.dates['c1'], '2026-09-05');
  eq('参与计算的记录数', maxed.sourceCount, 3);
  eq('最近一条来源日期', maxed.latestDate, '2026-09-10');

  const mined = mk('min');
  eq('最小值（左手）', mined.values['c1'], 50);
  eq('最小值（右手）', mined.values['c2'], 56);

  const latested = mk('latest');
  eq('最新一次（左手）', latested.values['c1'], 52);
  eq('最新一次的日期', latested.dates['c1'], '2026-09-10');

  const meaned = mk('mean');
  near('平均值（左手）', meaned.values['c1'] ?? null, 157 / 3, 0.001);
  eq('平均值没有单一日期', meaned.dates['c1'], null);

  const summed = mk('sum');
  eq('累计（左手）', summed.values['c1'], 157);
  eq('累计（右手）', summed.values['c2'], 174);

  // 某个分项缺值时只影响它自己。9-12 只有左手
  await upsertMeasure('2026-09-12', source.id, { c1: 57, c2: null });
  const withGap = mk('max', await listMeasuresByType(source.id));
  eq('缺分项不影响有值的那个', withGap.values['c1'], 57);
  eq('缺分项的分项保留原来的最大值', withGap.values['c2'], 60);
  eq('有值的记录数只数真正有值的', withGap.sourceCount, 4);

  // 落库：定义存进 measureTypes，值不落库
  const derivedRes = await createDerivedMeasureType({
    label: '历史最大握力',
    sourceTypeId: source.id,
    agg: 'max',
  });
  check('自动计算指标建得出来', derivedRes.ok, derivedRes.ok ? undefined : derivedRes.error);
  const derivedType = derivedRes.ok ? derivedRes.type : null;
  check('定义里记下了来源与算法', derivedType?.derived?.sourceTypeId === source.id && derivedType?.derived?.agg === 'max');
  eq('分项沿用来源的个数', derivedType?.components.length, 2);
  eq('分项沿用来源的名字', derivedType?.components[0]?.label, '左手');
  eq('单位沿用来源', derivedType?.unit, 'kg');
  eq('自动计算的指标不进每日记录', derivedType?.isTracked, false);
  eq(
    '自动计算指标没有自己的记录',
    derivedType ? (await listMeasuresByType(derivedType.id)).length : -1,
    0,
  );
  const computedNow = deriveSnapshot(derivedType, await listMeasures());
  eq('落库后按定义算出左手最大值', computedNow.values['c1'], 57);
  eq('落库后按定义算出右手最大值', computedNow.values['c2'], 60);

  // 单值派生：只取一个分项
  const singleDerived = await createDerivedMeasureType({
    label: '最大左手',
    sourceTypeId: source.id,
    agg: 'max',
    componentKeys: ['c1'],
  });
  check('单分项也能派生', singleDerived.ok, singleDerived.ok ? undefined : singleDerived.error);
  eq('单分项派生是单值指标', singleDerived.ok ? singleDerived.type.components.length : -1, 1);
  eq('单值指标的 key 是 value', singleDerived.ok ? singleDerived.type.components[0]?.key : '', 'value');

  // 校验
  const badSource = await createDerivedMeasureType({ label: '坏来源', sourceTypeId: 'nope', agg: 'max' });
  eq('来源不存在时拒绝', badSource.ok, false);
  const nested = await createDerivedMeasureType({
    label: '套娃',
    sourceTypeId: derivedType?.id ?? 'nope',
    agg: 'max',
  });
  eq('不支持基于自动计算指标再计算', nested.ok, false);
  check('拒绝时说清了原因', !nested.ok && nested.error.includes('自动计算'));
  const badKey = await createDerivedMeasureType({
    label: '坏分项',
    sourceTypeId: source.id,
    agg: 'max',
    componentKeys: ['nope'],
  });
  eq('分项 key 不存在时拒绝', badKey.ok, false);
  const dupLabel = await createDerivedMeasureType({
    label: '历史最大握力',
    sourceTypeId: source.id,
    agg: 'max',
  });
  eq('同名指标拒绝', dupLabel.ok, false);

  // 改名安全：源分项改名后计算照常（按 key 引用，不按名字）
  if (derivedType) {
    await renameComponentLabel(source.id, 'c1', '左握');
    const afterRename = deriveSnapshot(await getMeasureType(derivedType.id), await listMeasures());
    eq('改来源分项名不影响计算', afterRename.values['c1'], 57);
    const srcNow = await getMeasureType(source.id);
    const desc = describeDerived(
      (await getMeasureType(derivedType.id))!,
      srcNow,
    );
    check('说明里写出了算法与来源', desc.includes('全历史最大值') && desc.includes('训练日握力'), desc);
  }

  // 不能手输、不能进每日记录
  if (derivedType) {
    let threw = false;
    try {
      await upsertMeasure('2026-09-13', derivedType.id, { c1: 99 });
    } catch {
      threw = true;
    }
    check('自动计算的指标不能手动记录', threw);
    await setMeasureTypeTracked(derivedType.id, true);
    eq('自动计算的指标不会被加进每日记录', (await getMeasureType(derivedType.id))?.isTracked, false);
  }

  // 被引用的来源不能删 —— 删了派生指标就永远算不出来
  const delSource = await deleteMeasureType(source.id);
  eq('被自动计算指标引用的来源不能删', delSource.ok, false);
  check('拒绝时点名了靠它计算的指标', (delSource.reason ?? '').includes('历史最大握力'), delSource.reason);

  // 换算法
  if (derivedType) {
    await setDerivedAgg(derivedType.id, 'mean');
    eq('换算法写回定义', (await getMeasureType(derivedType.id))?.derived?.agg, 'mean');
    const meanNow = deriveSnapshot(await getMeasureType(derivedType.id), await listMeasures());
    near('换算法后按平均值算', meanNow.values['c1'] ?? null, (50 + 55 + 52 + 57) / 4, 0.001);
    await setDerivedAgg(derivedType.id, 'max');
  }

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

  console.log('\n▸ 目标趋势：窗口与筛选');
  // 窗口止于「今天」和截止日里较早的一天。过了截止日还继续画，会让人以为
  // 目标还在跑；没到截止日就画到截止日，右边会是一段没有数据的空尾巴
  const gwRunning = goalWindow(
    { startDate: '2026-09-01', targetDate: '2026-12-01' },
    '2026-11-14',
  );
  eq('未到截止日：窗口止于今天', `${gwRunning.start}/${gwRunning.end}`, '2026-09-01/2026-11-14');
  eq('未到截止日：不算已结束', gwRunning.ended, false);
  const gwOnEnd = goalWindow(
    { startDate: '2026-09-01', targetDate: '2026-12-01' },
    '2026-12-01',
  );
  eq('截止日当天仍算窗口内', gwOnEnd.end, '2026-12-01');
  eq('截止日当天不算已结束', gwOnEnd.ended, false);
  const gwEnded = goalWindow(
    { startDate: '2026-09-01', targetDate: '2026-12-01' },
    '2027-01-02',
  );
  eq('过了截止日：窗口停在截止日', gwEnded.end, '2026-12-01');
  eq('过了截止日：标为已结束', gwEnded.ended, true);
  const gwFuture = goalWindow(
    { startDate: '2027-01-01', targetDate: '2027-03-01' },
    '2026-11-14',
  );
  eq('开始日设在未来：窗口退化成一天，不构造倒过来的区间', gwFuture.end, '2027-01-01');

  // 第一个点永远是「开始日 + 创建时的起点值」；窗口外的数据不画；
  // 同一天真有记录时用记录值覆盖快照
  const trendHistory = [
    { date: '2026-08-20', value: 69 },
    { date: '2026-09-01', value: 68.4 },
    { date: '2026-10-01', value: 70 },
    { date: '2026-12-05', value: 75 },
    { date: '2026-10-15', value: Number.NaN },
  ];
  const trendPoints = goalTrendPoints({ startValue: 68 }, trendHistory, {
    start: '2026-09-01',
    end: '2026-11-14',
  });
  eq('只留窗口内的点', trendPoints.map((p) => p.date).join(','), '2026-09-01,2026-10-01');
  eq('同一天的真实记录覆盖起点快照', trendPoints[0]?.value, 68.4);
  eq('窗口里的观测值原样保留', trendPoints[1]?.value, 70);
  const anchorOnly = goalTrendPoints({ startValue: 68 }, [], {
    start: '2026-09-01',
    end: '2026-11-14',
  });
  eq('没有历史也保留起点锚点', anchorOnly.length, 1);
  eq('锚点就是创建目标时的起点值', anchorOnly[0]?.value, 68);

  // 「已达成」两套口径都要认：数据实时算出来的，和用户手动标的
  eq('筛选：数据已到但状态还是进行中，归入已达成', goalMatchesFilter('active', true, 'achieved'), true);
  eq('筛选：数据已到就不再算进行中', goalMatchesFilter('active', true, 'active'), false);
  eq('筛选：用户手动标记的已达成也算', goalMatchesFilter('achieved', false, 'achieved'), true);
  eq('筛选：手动标了已达成的不会留在进行中', goalMatchesFilter('achieved', false, 'active'), false);
  eq('筛选：已放弃只出现在全部里', goalMatchesFilter('abandoned', false, 'active'), false);
  eq('筛选：已放弃不属于已达成', goalMatchesFilter('abandoned', false, 'achieved'), false);
  eq('筛选：全部包含已放弃', goalMatchesFilter('abandoned', false, 'all'), true);

  await createGoal(baseGoal);

  console.log('\n▸ 结束训练与历史');
  await finishSession(session.id);
  eq('结束后不再有进行中的训练', await getActiveSession(), undefined);
  const sessions = await listSessions();
  eq('历史里能看到这次训练', sessions.length, 1);

  console.log('\n▸ 长期记忆');
  // 一条给后面备份往返用，顺便验证 CRUD
  const kneeMemory = await createAIMemory({
    content: '  左膝做过前交叉韧带手术，深蹲不宜超过自重  ',
    category: 'health',
  });
  eq('前后空白被清掉', kneeMemory.content, '左膝做过前交叉韧带手术，深蹲不宜超过自重');
  eq('分类落库', kneeMemory.category, 'health');
  eq('来源会话默认是空', kneeMemory.sourceThreadId, null);
  eq('列表里有它', (await listAIMemories()).length, 1);

  // 同一毫秒建两条时排序无法区分先后；等两毫秒，测的才是「新→旧」这条规则
  await new Promise((r) => setTimeout(r, 2));
  const prefMemory = await createAIMemory({
    content: '家里只有哑铃和一根引体架',
    category: 'training',
  });
  eq('新记忆排在最前', (await listAIMemories())[0]?.id, prefMemory.id);

  await updateAIMemory(kneeMemory.id, { content: '左膝做过手术，深蹲不宜超过自重', category: 'profile' });
  const updated = (await listAIMemories()).find((m) => m.id === kneeMemory.id)!;
  eq('内容改得了', updated.content, '左膝做过手术，深蹲不宜超过自重');
  eq('类别改得了', updated.category, 'profile');

  await deleteAIMemory(prefMemory.id);
  eq('删掉的不再出现在列表里', (await listAIMemories()).length, 1);
  check(
    '删除是软删除，行还在库里',
    Boolean((await db.aiMemories.get(prefMemory.id))?.deletedAt),
  );
  const emptyRejected = await createAIMemory({ content: '   ', category: 'other' }).then(
    () => false,
    () => true,
  );
  check('清空内容会被拒绝', emptyRejected);

  const memoryBlockText = formatMemoryBlock(await listAIMemories());
  check('记忆块带标题', memoryBlockText.includes('## 长期记忆'));
  check('每条带类别标签', memoryBlockText.includes(`[${AI_MEMORY_CATEGORY_LABEL.profile}]`));
  check('内容原样在块里', memoryBlockText.includes('左膝做过手术'));
  eq('没有记忆时块是空的', formatMemoryBlock([]), '');

  const many = Array.from({ length: 40 }, (_, i) => ({
    ...kneeMemory,
    id: `fake-${i}`,
    content: `第 ${i} 条：${'很长的记忆内容'.repeat(8)}`,
  }));
  const cappedBlock = formatMemoryBlock(many);
  check(
    `记忆块不超过 ${MAX_MEMORY_BLOCK_CHARS} 字`,
    cappedBlock.length <= MAX_MEMORY_BLOCK_CHARS + 40,
  );
  check('装不下的条数会明说', cappedBlock.includes('还有'));

  const firstMsg = buildFirstUserMessage('## 今天\n体重 71.5', await listAIMemories());
  check('首条用户消息带上了状态卡', firstMsg.includes('体重 71.5'));
  check('也带上了长期记忆', firstMsg.includes('左膝做过手术'));
  check('记忆块在数据概览结束标记之前', firstMsg.indexOf('左膝做过手术') < firstMsg.indexOf('[数据概览结束'));
  const firstMsgNoMem = buildFirstUserMessage('## 今天', []);
  check('没有记忆时不出现空标题', !firstMsgNoMem.includes('## 长期记忆'));

  // —— 会话压缩：摘要选择、解析、注入 ——
  const mkSummaryMsg = (i: number): AIMessage => ({
    id: `sum-${i}`,
    threadId: 'sum-thread',
    role: i % 2 === 1 ? 'user' : 'assistant',
    content: `第 ${i} 条消息`,
    seq: i,
    finish: 'ok',
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
  });
  const longHistory = Array.from({ length: 24 }, (_, i) => mkSummaryMsg(i + 1));
  const cand = summaryCandidates(longHistory, null);
  eq('摘要只取原文窗口之外的部分', cand.length, 24 - SUMMARY_RECENT_MESSAGES);
  eq('第一条候选是最早那条', cand[0]?.seq, 1);
  eq('最后一条候选紧挨着原文窗口', cand.at(-1)?.seq, 24 - SUMMARY_RECENT_MESSAGES);
  eq('已经覆盖过的不再重复摘要', summaryCandidates(longHistory, 10).length, 24 - SUMMARY_RECENT_MESSAGES - 10);
  eq(
    '消息还不够长时没有候选',
    summaryCandidates(longHistory.slice(0, SUMMARY_RECENT_MESSAGES), null).length,
    0,
  );

  const sumInput = formatSummaryInput(cand.slice(0, 3), '之前的摘要内容');
  check('摘要输入带上一版摘要', sumInput.includes('之前的摘要内容'));
  check('摘要输入带上了新增对话', sumInput.includes('用户：第 1 条消息'));

  eq('去掉代码围栏', parseThreadSummary('```text\n用户想减脂\n```'), '用户想减脂');
  eq('去掉开头客套', parseThreadSummary('好的，摘要如下：用户想减脂'), '用户想减脂');
  eq('空摘要返回 null', parseThreadSummary('   '), null);
  eq(
    '摘要不超过上限',
    parseThreadSummary('字'.repeat(MAX_THREAD_SUMMARY_CHARS + 50))?.length,
    MAX_THREAD_SUMMARY_CHARS,
  );

  const fumSummary = buildFirstUserMessage('## 今天', [kneeMemory], '用户想把深蹲提到 120kg');
  check('首条消息带上前情提要', fumSummary.includes('## 这次会话的前情提要'));
  check('摘要内容在里面', fumSummary.includes('深蹲提到 120kg'));
  check('记忆和摘要都在结束标记之前', fumSummary.indexOf('深蹲提到 120kg') < fumSummary.indexOf('[数据概览结束'));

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
  // 软删除的那条也必须在备份里，理由同上。按库里的总行数比，
  // 不写死数字 —— 每加一组测试数据都要回来改一次的话，这条就没人维护了
  eq('备份包含指标记录（含软删除的）', backup.data.measures.length, await db.measures.count());
  eq('备份包含长期记忆（含软删除的）', backup.data.aiMemories.length, await db.aiMemories.count());
  check(
    '软删除的记忆也一并导出',
    backup.data.aiMemories.some((m) => m.id === prefMemory.id && Boolean(m.deletedAt)),
  );
  eq('备份的 schemaVersion 是 5', backup.schemaVersion, 5);
  check(
    '已软删除的记录也一并导出',
    backup.data.sets.some((s) => s.id === doomed.id && Boolean(s.deletedAt)),
  );

  const beforeImport = (await listExercises()).length;
  const importResult = await importBackup(backup);
  check('导入成功', importResult.ok, importResult.reason);
  eq('重复导入不产生重复数据', (await listExercises()).length, beforeImport);
  eq('备份往返后身体数据条目数一致', (await listBodyMetrics()).length, 3);
  eq('备份往返后长期记忆还在', (await listAIMemories()).length, 1);

  const badImport = await importBackup({ format: 'something-else' } as never);
  eq('拒绝非 bbnote 的备份文件', badImport.ok, false);

  const futureImport = await importBackup({ ...backup, schemaVersion: 99 });
  eq('拒绝来自更高版本的备份', futureImport.ok, false);

  // 旧版（v1，没有指标两张表）导出的备份必须还能导进来。
  // 升级是就地迁移，用户手上那份旧备份不会跟着变，读不到就永远读不到了
  const v1Data = { ...backup.data } as Record<string, unknown>;
  delete v1Data.measureTypes;
  delete v1Data.measures;
  delete v1Data.aiMemories;
  const v1Import = await importBackup({
    ...backup,
    schemaVersion: 1,
    data: v1Data,
  } as never);
  check('v1 备份（无指标表）仍可导入', v1Import.ok, v1Import.reason);
  eq('导入 v1 备份后指标库没被清空', (await listMeasureTypes(true)).length >= 14, true);
  eq('导入 v1 备份后长期记忆也没被清空', (await listAIMemories()).length, 1);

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
  console.log('\n▸ 个人资料：年龄');
  // 生日当天才长一岁。写成 `getFullYear() - y` 会在生日当天多算一年，
  // 而体脂公式里的年龄差一岁约差 0.1 个百分点 —— 不多，但没必要错
  eq('生日前一天还是 26 岁', ageOn('1999-06-15', new Date(2026, 5, 14)), 26);
  eq('生日当天满 27', ageOn('1999-06-15', new Date(2026, 5, 15)), 27);
  eq('生日之后是 27', ageOn('1999-06-15', new Date(2026, 5, 16)), 27);
  eq('2/29 生日：平年 2/28 还不长岁', ageOn('2000-02-29', new Date(2026, 1, 28)), 25);
  eq('2/29 生日：平年 3/1 长一岁', ageOn('2000-02-29', new Date(2026, 2, 1)), 26);
  eq('2/29 生日：闰年当天长一岁', ageOn('2000-02-29', new Date(2028, 1, 29)), 28);
  eq('出生当天是 0 岁', ageOn('2026-11-14', new Date(2026, 10, 14)), 0);
  eq('未来生日返回 null', ageOn('2030-01-01', new Date(2026, 0, 1)), null);
  eq('月份不合法返回 null', ageOn('1999-13-01', new Date(2026, 0, 1)), null);
  eq('不存在的闰日返回 null', ageOn('2001-02-29', new Date(2026, 0, 1)), null);
  eq('年份早于 1900 返回 null', ageOn('1899-12-31', new Date(2026, 0, 1)), null);
  eq('乱写的串返回 null', ageOn('不是我', new Date(2026, 0, 1)), null);

  // 四个新设置字段要能存进去、读得回来。它们不是索引字段，所以不需要升 Dexie 版本，
  // 但「写进去读不回来」是设置类 bug 最常见的样子
  await updateSettings({
    birthday: '1999-06-15',
    sex: 'male',
    avatarDataUrl: 'data:image/png;base64,AAAA',
    caliperTypeId: null,
  });
  const sAfter = await getSettings();
  eq('生日落库', sAfter.birthday, '1999-06-15');
  eq('性别落库', sAfter.sex, 'male');
  eq('头像落库', sAfter.avatarDataUrl, 'data:image/png;base64,AAAA');
  eq('皮褶开关落库（null = 明确关掉）', sAfter.caliperTypeId, null);
  await updateSettings({ birthday: null, sex: null, avatarDataUrl: null, caliperTypeId: undefined });
  const sReset = await getSettings();
  eq('生日可以清空', sReset.birthday, null);
  eq('性别可以清空', sReset.sex, null);
  eq('头像可以移除', sReset.avatarDataUrl, null);
  eq('皮褶开关回到自动识别（undefined）', sReset.caliperTypeId, undefined);

  console.log('\n▸ 皮褶体脂（Jackson-Pollock 三处法 + Siri）');
  // 公式常数一个都不能动。这三条用公开算例钉死：改一个数字这里就红
  near('男（胸+腹+腿）22mm / 27 岁', jacksonPollock3(22, 27, 'male'), 6.214, 0.005);
  near('女（三头+上髂+腿）50mm / 30 岁', jacksonPollock3(50, 30, 'female'), 20.7914, 0.005);
  eq('常数逐字来自公开论文', `${JP3.male.a}/${JP3.female.a}/${SIRI.numerator}/${SIRI.offset}`, '1.10938/1.0994921/495/450');
  const bd = caliperBreakdown(22, 27, 'male');
  near('中间量：身体密度', bd?.density ?? null, 1.085017, 0.000001);
  eq('三处读数按和算，结果与和公式一致', caliperBodyFat([5, 8, 9], 27, 'male'), jacksonPollock3(22, 27, 'male'));
  eq('展示格式一位小数', formatBodyFat(6.214), '6.2%');
  // 值域守卫：单位错了（把 cm 当 mm）、年龄离谱、算出来不在人体范围
  eq('和为 0 不算', jacksonPollock3(0, 27, 'male'), null);
  eq('和为负不算', jacksonPollock3(-5, 27, 'male'), null);
  eq('年龄 9 岁不算', jacksonPollock3(22, 9, 'male'), null);
  eq('年龄 101 岁不算', jacksonPollock3(22, 101, 'male'), null);
  eq('皮褶厚到算出负数体脂也不算', jacksonPollock3(2000, 27, 'male'), null);
  eq('NaN 不算', jacksonPollock3(Number.NaN, 27, 'male'), null);
  eq('男女标签', `${SEX_LABEL.male}/${SEX_LABEL.female}`, '男/女');
  eq('男女部位确实不是同一套', CALIPER_SITES.male.labels.join('/') !== CALIPER_SITES.female.labels.join('/'), true);

  // —— 认哪个指标是皮褶记录 ——
  const mkType = (
    id: string,
    label: string,
    labels: string[],
    extra: Partial<MeasureType> = {},
  ): MeasureType => ({
    id,
    label,
    unit: 'mm',
    components: labels.length > 0 ? labels.map((l, i) => ({ key: `c${i + 1}`, label: l })) : [{ key: 'value', label: '' }],
    decimals: 0,
    category: 'other',
    isTracked: false,
    isArchived: false,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    ...extra,
  });
  const calType = mkType('cal1', '皮脂钳', ['胸', '腹', '腿']);
  eq('男 胸/腹/腿 三处认得出，顺序是 胸→腹→腿', matchCaliperSites(calType, 'male')?.join(','), 'c1,c2,c3');
  eq('同一组部位套女性三处法认不出（不是近似，是错）', matchCaliperSites(calType, 'female'), null);
  const femType = mkType('cal2', '皮褶', ['三头肌', '上髂', '大腿']);
  eq('女性的三头/上髂/腿也认得出', matchCaliperSites(femType, 'female')?.join(','), 'c1,c2,c3');
  eq('两个分项的不认', matchCaliperSites(mkType('cal3', 'x', ['胸', '腹']), 'male'), null);
  eq('四个分项的不认', matchCaliperSites(mkType('cal4', 'x', ['胸', '腹', '腿', '背']), 'male'), null);
  eq('部位对不上的不认', matchCaliperSites(mkType('cal5', 'x', ['腰围', '臀围', '大腿']), 'male'), null);

  eq('自动认出用户那种「皮脂钳」', resolveCaliper([calType], { sex: 'male' })?.type.id, 'cal1');
  eq('没填性别也能先按男性认出（只是算不出数）', resolveCaliper([calType], {})?.matchedSex, 'male');
  eq('自动查找时忽略已归档的', resolveCaliper([{ ...calType, isArchived: true }], { sex: 'male' }), null);
  eq('明确关掉（null）时不再自动认', resolveCaliper([calType], { sex: 'male', caliperTypeId: null }), null);
  eq('明确指定时用指定那一个', resolveCaliper([calType, femType], { sex: 'male', caliperTypeId: 'cal1' })?.type.id, 'cal1');
  eq('指定的类型对不上任何性别的三处 → 不认', resolveCaliper([mkType('cal6', 'x', ['一', '二', '三'])], { sex: 'male', caliperTypeId: 'cal6' }), null);
  const dupA = mkType('dupA', '围度三处', ['胸', '腹', '腿'], { sortOrder: 0 });
  const dupB = mkType('dupB', '皮褶厚度', ['胸', '腹', '腿'], { sortOrder: 5 });
  eq('多个候选时优先名字带「皮脂/皮褶」的', resolveCaliper([dupA, dupB], { sex: 'male' })?.type.id, 'dupB');

  console.log('\n▸ 头像');
  const cropWide = squareCrop(400, 300);
  eq('横向图居中裁正方形（左边裁掉 50）', `${cropWide.sx},${cropWide.sy},${cropWide.side}`, '50,0,300');
  const cropTall = squareCrop(300, 400);
  eq('纵向图居中裁正方形（上边裁掉 50）', `${cropTall.sx},${cropTall.sy},${cropTall.side}`, '0,50,300');
  eq('头像边长', AVATAR_SIZE, 256);
  const notImage = await fileToAvatarDataUrl(new File(['x'], 'a.txt', { type: 'text/plain' }));
  check('非图片直接拒绝', !notImage.ok && notImage.error.includes('图片'), JSON.stringify(notImage));
  const tooBig = await fileToAvatarDataUrl(
    new File([new Uint8Array(AVATAR_MAX_INPUT_BYTES + 1)], 'a.png', { type: 'image/png' }),
  );
  check('超过 8MB 直接拒绝', !tooBig.ok && tooBig.error.includes('8MB'), JSON.stringify(tooBig));
  // Node 里没有 FileReader、也没有 canvas：兜底路径读不出来，会明确报错而不是挂住
  const noDecode = await fileToAvatarDataUrl(new File(['x'], 'a.png', { type: 'image/png' }));
  check('没有解码能力时不会吞掉错误', !noDecode.ok, JSON.stringify(noDecode));

  console.log('\n▸ 聊天图片');
  eq('长边超限时等比缩到 1024', `${fitInside(2048, 1536, 1024).width}x${fitInside(2048, 1536, 1024).height}`, '1024x768');
  eq('小图不放大', `${fitInside(300, 200, 1024).width}x${fitInside(300, 200, 1024).height}`, '300x200');
  eq('竖图按高缩', `${fitInside(600, 2400, 1024).width}x${fitInside(600, 2400, 1024).height}`, '256x1024');
  eq('data URL 字节数按 base64 折算', dataUrlBytes('data:image/jpeg;base64,AAAA'), 3);
  const badChatImage = await fileToChatImage(new File(['x'], 'a.txt', { type: 'text/plain' }));
  check(
    '聊天图片拒绝非图片',
    !badChatImage.ok && badChatImage.error.includes('JPG'),
    JSON.stringify(badChatImage),
  );
  const hugeChatImage = await fileToChatImage(
    new File([new Uint8Array(MAX_IMAGE_INPUT_BYTES + 1)], 'a.jpg', { type: 'image/jpeg' }),
  );
  check(
    '超过 10MB 直接拒绝',
    !hugeChatImage.ok && hugeChatImage.error.includes('10MB'),
    JSON.stringify(hugeChatImage),
  );
  // Node 里没有 createImageBitmap，也没有 FileReader：不能缩放、不能读，必须明确报错
  const smallNoReader = await fileToChatImage(
    new File([new Uint8Array(IMAGE_FALLBACK_MAX_BYTES + 1)], 'a.jpg', { type: 'image/jpeg' }),
  );
  check(
    '环境压不了时，大图给出可操作的提示',
    !smallNoReader.ok && smallNoReader.error.includes('500KB'),
    JSON.stringify(smallNoReader),
  );

  console.log('\n▸ 主题');
  eq('六套主题', THEMES.length, 6);
  eq('默认还是黑曜', DEFAULT_THEME, 'obsidian');
  eq('主题 id 互不相同', new Set(THEMES.map((t) => t.id)).size, THEMES.length);
  check('每套主题都有名字和一句调性', THEMES.every((t) => t.name.length > 0 && t.tagline.length > 0));
  eq('主题名字不重复', new Set(THEMES.map((t) => t.name)).size, THEMES.length);
  eq('五套材质主题的名字', THEMES.slice(1).map((t) => t.name).join('、'), '铁板、水泥、黑石、皮质、木板');
  check('isThemeId 认得出全部主题', THEMES.every((t) => isThemeId(t.id)));
  check('isThemeId 不认乱写的', !isThemeId('nope') && !isThemeId(null) && !isThemeId(3));
  // Node 里没有 localStorage，getThemeId 必须安全地回落到默认主题
  eq('没有 localStorage 时回到默认主题（不能抛）', getThemeId(), DEFAULT_THEME);
  eq('不认识的主题名回落默认', resolveTheme('nope'), DEFAULT_THEME);

  // CSS 里 :root 与每个 [data-theme] 块的令牌集合必须**完全一致**：
  // 少一个的后果是那套主题里某个部件保持上一套的颜色，肉眼很难发现
  const themeCss = readFileSync('src/styles/global.css', 'utf8');
  // 只认「行首的选择器 + {」，不认正文/注释里顺带提到的那一句：
  // 主题块上方的注释里就写着 `[data-theme='obsidian']`，按 indexOf 找会把
  // 下一套主题的块当成黑曜的（这条断言曾经因此假通过）
  const cssBlock = (selector: string): string => {
    const quoted = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hit = themeCss.search(new RegExp(`(?:^|\\n)${quoted}\\s*\\{`));
    if (hit < 0) return '';
    const open = themeCss.indexOf('{', hit);
    const close = themeCss.indexOf('}', open);
    return open >= 0 && close > open ? themeCss.slice(open + 1, close) : '';
  };
  const tokensIn = (block: string): string[] =>
    [...block.matchAll(/--([a-z0-9-]+)\s*:/g)].map((m) => m[1]!).sort();
  const rootTokens = tokensIn(cssBlock(':root'));
  const expectedTokens = [...THEME_TOKENS].sort();
  eq('THEME_TOKENS 共 24 个', expectedTokens.length, 24);
  // :root 里还有布局类令牌（半径、安全区），颜色令牌是它的子集；
  // 每个主题块则应当**恰好**是这 24 个 —— 多出来的没人用，少了就是漏改
  check(
    ':root 定义了全部颜色令牌',
    expectedTokens.every((t) => rootTokens.includes(t)),
    expectedTokens.filter((t) => !rootTokens.includes(t)).join(','),
  );
  for (const t of THEMES) {
    const block = cssBlock(t.id === DEFAULT_THEME ? ':root' : `[data-theme='${t.id}']`);
    check(`主题「${t.name}」有 CSS 块`, block.length > 0);
    if (t.id === DEFAULT_THEME) {
      // :root 里还有布局令牌（半径、安全区），只要求颜色令牌都在
      check(
        `主题「${t.name}」覆盖全部令牌`,
        expectedTokens.every((x) => tokensIn(block).includes(x)),
      );
    } else {
      eq(`主题「${t.name}」覆盖全部令牌`, tokensIn(block).join(','), expectedTokens.join(','));
    }
  }

  // 背景质地：黑曜没有（保持最初的样子），其余五套各是一张真实材质照片，
  // 写在各自的块里。五张照片必须是五张不同的文件 ——
  // 抄错一套的表现是「换了主题只有颜色变、材质没变」，很难一眼看出来。
  const textureOf = (id: string): string => {
    const block = id === DEFAULT_THEME ? cssBlock(':root') : cssBlock(`[data-theme='${id}']`);
    const m = block.match(/--bg-texture:\s*([\s\S]*?);/);
    return m ? m[1]!.trim() : '';
  };
  eq('黑曜没有材质照片（就是纯底色）', textureOf('obsidian'), 'none');
  check(
    '其余五套主题都铺了一张材质照片',
    THEMES.filter((t) => t.id !== DEFAULT_THEME).every((t) =>
      /url\('\.\/textures\/[a-z]+\.jpg'\)/.test(textureOf(t.id)),
    ),
    THEMES.map((t) => `${t.id}:${textureOf(t.id).slice(0, 40)}`).join(' '),
  );
  const textures = THEMES.map((t) => textureOf(t.id));
  eq('六套主题的质地互不相同', new Set(textures).size, THEMES.length);
  // 引用的照片必须真的在 src/styles/textures/ 里，而且是 JPEG：
  // 路径写错不会编译报错，只会让那套主题的背景悄无声息地变成一片纯色
  const used = [...themeCss.matchAll(/url\('\.\/textures\/([a-z0-9-]+\.jpg)'\)/g)].map((m) => m[1]!);
  eq('五张材质照片都被引用了一次', used.length, 5);
  for (const f of used) {
    let head = '';
    try {
      head = readFileSync(`src/styles/textures/${f}`).subarray(0, 2).toString('hex');
    } catch {
      // 文件不存在就是下面那条断言该红的时候
    }
    eq(`材质照片 ${f} 存在且是 JPEG`, head, 'ffd8');
  }
  // .app 真的把质地铺上去了才算数；木纹那套额外拉满一屏（避免横向接缝）
  check(
    '.app 铺的是主题给的背景质地',
    /\.app\s*\{[^}]*background-image:\s*var\(--bg-texture\)/.test(themeCss),
  );
  // 每套有照片的主题都要给 .app 写平铺尺寸；漏一套，那张照片会按原始 512px
  // 逻辑像素铺开，在手机上看起来会比别的主题大一倍
  for (const t of THEMES.filter((x) => x.id !== DEFAULT_THEME)) {
    check(
      `主题「${t.name}」给照片写了平铺尺寸`,
      new RegExp(`\\[data-theme='${t.id}'\\]\\s+\\.app\\s*\\{[^}]*background-size:\\s*auto,\\s*\\d+px auto`).test(themeCss),
    );
  }
  // 地址栏底色必须等于该主题的 --bg，否则 iOS 状态栏和页面之间会有一条色差
  const bgOf = (id: string) => cssBlock(`[data-theme='${id}']`).match(/--bg:\s*(#[0-9a-fA-F]{3,8})/)?.[1];
  check(
    '每套主题的 themeColor 就是它的 --bg',
    THEMES.filter((t) => t.id !== DEFAULT_THEME).every((t) => bgOf(t.id) === t.themeColor),
    THEMES.map((t) => `${t.id}:${bgOf(t.id)}/${t.themeColor}`).join(' '),
  );
  // 图表与人体图的配色是具体 hex 表（SVG 表现属性里 var() 不可靠），
  // 每套主题都必须有自己的、合法的值，不能漏一套掉回黑曜
  const hexRe = /^#[0-9a-fA-F]{3,8}$/;
  for (const t of THEMES) {
    const pal = chartPaletteOf(t.id);
    check(
      `主题「${t.name}」的图表配色齐全`,
      Object.values(pal).every((v) => hexRe.test(v)),
      JSON.stringify(pal),
    );
    check(
      `主题「${t.name}」的四条曲线颜色互不相同`,
      new Set([pal.series1, pal.series2, pal.series3, pal.series4]).size === 4,
    );
    const colors = heatColorsOf(t.id);
    check(
      `主题「${t.name}」的色阶五档齐全且合法`,
      ['none', 'low', 'near', 'in', 'over'].every((lv) => hexRe.test(colors[lv as MuscleIntensityLevel])),
      JSON.stringify(colors),
    );
    check(`主题「${t.name}」的中性色是合法 hex`, hexRe.test(neutralFillOf(t.id)));
  }
  // 防闪：首帧前的内联脚本必须认得每一套主题，否则刷新时先闪一下黑曜
  const indexHtml = readFileSync('index.html', 'utf8');
  check(
    'index.html 的内联主题脚本覆盖全部主题 id',
    THEMES.every((t) => indexHtml.includes(`'${t.id}'`)),
    THEMES.map((t) => t.id).filter((id) => !indexHtml.includes(`'${id}'`)).join(','),
  );
  check('index.html 读的是同一个 localStorage 键', indexHtml.includes(THEME_STORAGE_KEY));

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

  // 练完忘了点「完成」，第二天早上补点：结束时间按最后一组算，
  // 隔夜的空档不能算进训练时长
  const forgotten = await startSession('忘了结束');
  const forgottenWe = await addWorkoutExercise(forgotten.id, bench.id);
  const forgottenSet = await addSet({
    workoutExerciseId: forgottenWe.id,
    sessionId: forgotten.id,
    exerciseId: bench.id,
    weightKg: 80,
    reps: 5,
  });
  const lastSetAt = Date.now() - 15 * HOUR;
  await db.sets.update(forgottenSet.id, { completedAt: lastSetAt });
  await updateSession(forgotten.id, { startedAt: lastSetAt - HOUR });
  await finishSession(forgotten.id);
  eq('补点完成时结束时间取最后一组', (await getSession(forgotten.id))?.endedAt, lastSetAt);

  const freshFinish = await startSession('正常结束');
  const freshWe = await addWorkoutExercise(freshFinish.id, squat.id);
  await addSet({
    workoutExerciseId: freshWe.id,
    sessionId: freshFinish.id,
    exerciseId: squat.id,
    weightKg: 100,
    reps: 5,
  });
  const beforeFinish = Date.now();
  await finishSession(freshFinish.id);
  check(
    '最后一组很近时结束时间还是记当下',
    (await getSession(freshFinish.id))?.endedAt! >= beforeFinish,
  );

  console.log('\n▸ 训练计划：达标、快照与模板');
  let planSetSeq = 0;
  const mkPlanSet = (
    weightKg: number,
    reps: number,
    isWarmup = false,
    extra: Partial<SetEntry> = {},
  ): SetEntry => {
    planSetSeq += 1;
    return {
      id: `plan-set-${planSetSeq}`,
      workoutExerciseId: 'plan-we',
      sessionId: 'plan-session',
      exerciseId: squat.id,
      setIndex: planSetSeq,
      weightKg,
      reps,
      isWarmup,
      completedAt: 1_000 * planSetSeq,
      createdAt: 1_000 * planSetSeq,
      updatedAt: 1_000 * planSetSeq,
      ...extra,
    };
  };

  const target = { targetSets: 3, targetReps: 8, targetWeightKg: 60 };
  check('低于目标重量的组不算达标', !setMeetsPlanTarget(mkPlanSet(55, 10), target));
  check('热身组不算达标', !setMeetsPlanTarget(mkPlanSet(60, 8, true), target));
  check('达到次数和重量才算', setMeetsPlanTarget(mkPlanSet(60, 8), target));

  const planPartial = planProgress(target, [
    mkPlanSet(40, 10, true),
    mkPlanSet(60, 8),
    mkPlanSet(62.5, 8),
    mkPlanSet(55, 10),
  ]);
  eq('三个工作组里两组达标', planPartial.doneSets, 2);
  eq('工作组数是三组（热身不算）', planPartial.workingSetCount, 3);
  eq('没做满目标组数就不算达标', planPartial.achieved, false);
  eq('计划容量 = 组数 × 次数 × 重量', planPartial.targetVolume, 3 * 8 * 60);

  const complete = planProgress(target, [
    mkPlanSet(60, 8),
    mkPlanSet(60, 8),
    mkPlanSet(65, 8),
  ]);
  eq('做满目标组数且每组达标', complete.achieved, true);
  eq('实际容量按工作组累加', complete.volume, 60 * 8 + 60 * 8 + 65 * 8);

  const noTargetProgress = planProgress({}, [mkPlanSet(60, 8)]);
  eq('没有目标时 hasTarget 为 false', noTargetProgress.hasTarget, false);
  eq('没有目标时 targetVolume 为 null', noTargetProgress.targetVolume, null);

  const planSum = planSessionSummary([
    { target, sets: [mkPlanSet(60, 8), mkPlanSet(60, 8), mkPlanSet(60, 8)] },
    { target: { targetSets: 2, targetReps: 10 }, sets: [mkPlanSet(60, 8)] },
    { target: {}, sets: [mkPlanSet(100, 5)] },
  ]);
  eq('总结里两个动作带目标', planSum.targetExercises, 2);
  eq('只有一个动作达标', planSum.achievedExercises, 1);
  eq('整场实际容量包含无目标动作', planSum.volume, 60 * 8 * 3 + 60 * 8 + 100 * 5);

  console.log('\n▸ 逐组计划目标：读取、对照与总结');
  const itemTargets = planTargetsOfItem({
    targets: [
      { reps: 5, weightKg: 100 },
      { reps: 5, weightKg: 100 },
      { reps: 8, weightKg: 95 },
    ],
  });
  eq('条目优先用逐组 targets', itemTargets?.length, 3);
  eq('组数由行数派生', deriveTargetScalars(itemTargets ?? []).targetSets, 3);
  eq(
    '各行重量不一致时不派生单值重量',
    deriveTargetScalars(itemTargets ?? []).targetWeightKg,
    undefined,
  );
  eq(
    '各行相同才派生单值',
    deriveTargetScalars([
      { reps: 5, weightKg: 100 },
      { reps: 5, weightKg: 100 },
    ]).targetWeightKg,
    100,
  );
  eq('旧标量铺成 N 行', planTargetsOfItem({ targetSets: 2, targetReps: 10, targetWeightKg: 40 })?.length, 2);
  eq('只有次数没有组数不铺行', planTargetsOfItem({ targetReps: 8 }), null);
  eq('完全没有目标返回 null', planTargetsOfItem({}), null);
  eq(
    '动作优先用 targetPlan 快照',
    planTargetsOfExercise({ targetPlan: [{ reps: 5 }, {}, {}], targetSets: 3 })?.length,
    3,
  );

  eq(
    '统一目标缩成一行',
    planTargetsText([
      { reps: 5, weightKg: 100 },
      { reps: 5, weightKg: 100 },
    ]),
    '2 组 · 100kg × 5',
  );
  eq(
    '不同目标逐组列出',
    planTargetsText([
      { reps: 5, weightKg: 100 },
      { reps: 8, weightKg: 95 },
    ]),
    '2 组：100kg × 5、95kg × 8',
  );
  eq('自重组显示次数', planSetActualText({ weightKg: 0, reps: 8 }), '8 次');

  const rowsProg = planRowsProgress(
    [
      { reps: 5, weightKg: 100 },
      { reps: 5, weightKg: 95 },
      { reps: 8, weightKg: 90 },
    ],
    [
      mkPlanSet(100, 5, false, { planRow: 0, qualityMet: true, note: '停顿约 2 秒' }),
      mkPlanSet(90, 5, false, { planRow: 1 }),
      // 计划外一组、热身一组：都不占计划行
      mkPlanSet(60, 10, false, { planRow: null }),
      mkPlanSet(40, 10, true, { planRow: null }),
    ],
    { metricType: 'weight_reps' },
  );
  eq('按 planRow 对上第 1 行', rowsProg.rows[0]?.set?.weightKg, 100);
  eq('第 1 行数值达标', rowsProg.rows[0]?.met, true);
  eq('第 2 行重量不够不达标', rowsProg.rows[1]?.met, false);
  eq('第 3 行没做', rowsProg.rows[2]?.done, false);
  eq('计划外组单独列出', rowsProg.extraSets.length, 1);
  eq('计划外组不顶替计划行', rowsProg.extraSets[0]?.weightKg, 60);
  eq('质量开关单独统计', rowsProg.rows[0]?.quality, true);
  check('有没做到的组就不算整项达标', !rowsProg.achieved);

  const outOfRange = planRowsProgress(
    [{ reps: 5 }],
    [mkPlanSet(60, 5, false, { planRow: 4 })],
  );
  eq('行号越界的组不丢，算计划外', outOfRange.extraSets.length, 1);

  const legacyProg = planRowsProgress(
    [
      { reps: 8, weightKg: 60 },
      { reps: 8, weightKg: 60 },
    ],
    [mkPlanSet(60, 8), mkPlanSet(60, 8)],
  );
  check('老数据按顺序补到计划行', legacyProg.rows.every((r) => r.done));
  eq('老数据没有多余的计划外组', legacyProg.extraSets.length, 0);

  const timeProg = planRowsProgress(
    [{ weightKg: 50, durationSec: 30 }],
    [mkPlanSet(50, 0, false, { durationSec: 30 })],
    { metricType: 'weight_time' },
  );
  eq('计时动作按时长判定', timeProg.rows[0]?.met, true);

  const rowSum = planRowsSummary([
    {
      targets: [{ reps: 5, weightKg: 100 }, { reps: 5, weightKg: 100 }],
      sets: [
        mkPlanSet(100, 5, false, { planRow: 0, qualityMet: true }),
        mkPlanSet(95, 5, false, { planRow: 1, qualityMet: false }),
      ],
    },
    { targets: null, sets: [mkPlanSet(60, 10)] },
  ]);
  eq('总结里只有一个动作带目标', rowSum.targetExercises, 1);
  eq('计划总行数', rowSum.targetRows, 2);
  eq('数值达标行数', rowSum.metRows, 1);
  eq('质量达标行数', rowSum.qualityRows, 1);
  eq('质量记录过的行数', rowSum.qualityCheckedRows, 2);
  eq('总结容量包含无目标动作', rowSum.volume, 100 * 5 + 95 * 5 + 60 * 10);

  const qs = qualitySummary([true, true, false, null, undefined]);
  eq('质量合格数', qs.met, 2);
  eq('质量分母只算记录过的', qs.recorded, 3);
  eq('质量合格率', qs.pct, 67);
  eq('质量率文案', qualityRateText(qs), '67%');
  const qsNone = qualitySummary([null, undefined]);
  eq('一组质量都没记录时不算 0%', qsNone.pct, null);
  eq('没记录显示缺失', qualityRateText(qsNone), '缺失');

  // 逐组目标落库后：标量由行派生，空行保留为「只要求做几组」
  const perSetPlan = await createWorkoutPlan({
    title: '逐组计划',
    role: 'session',
    status: 'planned',
    items: [
      {
        exerciseId: squat.id,
        exerciseName: squat.name,
        targets: [
          { reps: 5, weightKg: 100 },
          { reps: 5, weightKg: 100, note: '底部停顿 3 秒' },
          { reps: 8, weightKg: 95 },
        ],
      },
    ],
  });
  const perSetItem = (await getWorkoutPlan(perSetPlan.id))?.items[0];
  eq('逐组目标落库', perSetItem?.targets?.length, 3);
  eq('逐组计划派生组数', perSetItem?.targetSets, 3);
  eq('重量不一致不派生单值', perSetItem?.targetWeightKg, undefined);
  eq('行内质量要求保留', perSetItem?.targets?.[1]?.note, '底部停顿 3 秒');

  const blankRowPlan = await createWorkoutPlan({
    title: '空行计划',
    role: 'session',
    status: 'planned',
    items: [
      { exerciseId: squat.id, exerciseName: squat.name, targets: [{}, {}, {}] },
    ],
  });
  eq(
    '全空行代表只要求做三组',
    (await getWorkoutPlan(blankRowPlan.id))?.items[0]?.targetSets,
    3,
  );

  // 组的三个新字段：落库、再改回来；备份导出要带着它们
  const fieldStart = await startSessionWithEntries(
    [{ exerciseId: squat.id, targetPlan: [{ reps: 5 }, {}, {}] }],
    '字段往返测试',
  );
  if (!fieldStart) throw new Error('字段往返测试没能开始训练');
  const fieldWe = (await listWorkoutExercises(fieldStart.session.id))[0];
  if (!fieldWe) throw new Error('字段往返测试没有动作块');
  const savedSet = await addSet({
    workoutExerciseId: fieldWe.id,
    sessionId: fieldStart.session.id,
    exerciseId: squat.id,
    weightKg: 100,
    reps: 5,
    isWarmup: false,
    planRow: 1,
    qualityMet: true,
    note: '停顿约 2 秒',
  });
  const rereadSet = await db.sets.get(savedSet.id);
  eq('planRow 落库', rereadSet?.planRow, 1);
  eq('质量开关落库', rereadSet?.qualityMet, true);
  eq('本组备注落库', rereadSet?.note, '停顿约 2 秒');
  await updateSet(savedSet.id, { qualityMet: false, note: undefined });
  const rereadSet2 = await db.sets.get(savedSet.id);
  eq('质量开关可以改回来', rereadSet2?.qualityMet, false);
  eq('备注可以清空', rereadSet2?.note, undefined);
  await discardSession(fieldStart.session.id);

  const warmupPlan = await createWorkoutPlan({
    title: '热身流程',
    role: 'warmup',
    status: 'template',
    items: [
      {
        exerciseId: squat.id,
        exerciseName: squat.name,
        targetSets: 2,
        targetReps: 10,
        targetWeightKg: 40,
      },
      { exerciseId: pullup.id, exerciseName: pullup.name },
    ],
  });
  check('新建的模板在计划库里', (await listWorkoutPlans()).some((p) => p.id === warmupPlan.id));
  eq('模板状态是 template', (await getWorkoutPlan(warmupPlan.id))?.status, 'template');

  const fromTemplate = await startSessionFromPlan(warmupPlan.id);
  check('按模板成功开始训练', fromTemplate !== null && fromTemplate.created);
  const templateWes = fromTemplate ? await listWorkoutExercises(fromTemplate.session.id) : [];
  const squatWe = templateWes.find((w) => w.exerciseId === squat.id);
  const pullupWe = templateWes.find((w) => w.exerciseId === pullup.id);
  eq('目标组数快照到了训练动作上', squatWe?.targetSets, 2);
  eq('目标次数快照到了训练动作上', squatWe?.targetReps, 10);
  eq('目标重量快照到了训练动作上', squatWe?.targetWeightKg, 40);
  eq('旧计划也快照出逐组目标', squatWe?.targetPlan?.length, 2);
  eq('逐组快照带着目标次数', squatWe?.targetPlan?.[0]?.reps, 10);
  eq('没有目标的动作保持空', pullupWe?.targetSets, undefined);
  eq('训练头记下了来自哪份计划', fromTemplate?.session.planId, warmupPlan.id);
  eq('模板开始后仍然是模板', (await getWorkoutPlan(warmupPlan.id))?.status, 'template');

  // 之后改计划不能回头改已经开始的训练
  await updateWorkoutPlan(warmupPlan.id, {
    items: [{ exerciseId: squat.id, exerciseName: squat.name, targetSets: 5, targetReps: 5 }],
  });
  const unchangedWe = (await listWorkoutExercises(fromTemplate!.session.id)).find(
    (w) => w.exerciseId === squat.id,
  );
  eq('改计划不会改已开始训练的目标', unchangedWe?.targetSets, 2);
  eq('计划本身改成了 5 组', (await getWorkoutPlan(warmupPlan.id))?.items[0]?.targetSets, 5);
  if (fromTemplate) await discardSession(fromTemplate.session.id);

  const planned = await createWorkoutPlan({
    title: '今天腿日',
    role: 'session',
    status: 'planned',
    scheduledFor: todayStr(),
    items: [
      {
        exerciseId: bench.id,
        exerciseName: bench.name,
        targetSets: 3,
        targetReps: 8,
        targetWeightKg: 70,
      },
    ],
  });
  const fromPlanned = await startSessionFromPlan(planned.id);
  check('按单次计划开始训练', fromPlanned?.created === true);
  eq(
    '计划带进来的动作标了 fromPlan',
    (await listWorkoutExercises(fromPlanned!.session.id)).every((we) => we.fromPlan === true),
    true,
  );
  eq('单次计划开始后标记为已用', (await getWorkoutPlan(planned.id))?.status, 'done');
  eq(
    '记下用了它的那次训练',
    (await getWorkoutPlan(planned.id))?.usedSessionId,
    fromPlanned?.session.id,
  );
  check(
    '已用过的单次计划不在默认计划库里',
    !(await listWorkoutPlans()).some((p) => p.id === planned.id),
  );
  check(
    'includeDone 时能查到已用过的计划',
    (await listWorkoutPlans(true)).some((p) => p.id === planned.id),
  );
  if (fromPlanned) await discardSession(fromPlanned.session.id);

  const dedupeStart = await startSessionWithEntries(
    [{ exerciseId: squat.id }, { exerciseId: squat.id }],
    '去重测试',
  );
  eq('重复动作只加一次', (await listWorkoutExercises(dedupeStart!.session.id)).length, 1);
  await discardSession(dedupeStart!.session.id);

  await deleteWorkoutPlan(warmupPlan.id);
  check(
    '删除的计划不再出现在列表里',
    !(await listWorkoutPlans()).some((p) => p.id === warmupPlan.id),
  );
  eq('删除是软删除', (await db.workoutPlans.get(warmupPlan.id))?.deletedAt != null, true);
  check(
    '最近删除里能查到误删的计划',
    (await listDeletedWorkoutPlans()).some((p) => p.id === warmupPlan.id),
  );
  const restoredPlan = await restoreWorkoutPlan(warmupPlan.id);
  eq('恢复后 deletedAt 清空', restoredPlan?.deletedAt, null);
  check(
    '恢复后重新出现在计划库',
    (await listWorkoutPlans()).some((p) => p.id === warmupPlan.id),
  );
  check(
    '恢复后 getWorkoutPlan 能取到',
    (await getWorkoutPlan(warmupPlan.id))?.id === warmupPlan.id,
  );
  eq(
    '没软删除的计划不能被彻底删除',
    await purgeWorkoutPlan(warmupPlan.id),
    false,
  );
  await deleteWorkoutPlan(warmupPlan.id);
  eq('彻底删除一份软删除的计划', await purgeWorkoutPlan(warmupPlan.id), true);
  eq('彻底删除后记录真的没了', await db.workoutPlans.get(warmupPlan.id), undefined);
  check(
    '彻底删除后不在最近删除里',
    !(await listDeletedWorkoutPlans()).some((p) => p.id === warmupPlan.id),
  );
  eq('彻底删除不存在的计划返回 false', await purgeWorkoutPlan('no-such-plan'), false);
  eq('删计划不影响已开始的训练', (await listWorkoutExercises(fromTemplate!.session.id)).length, 2);

  // —— AI 建计划：确认前一个字节都不写 ——
  const plansBefore = (await listWorkoutPlans(true)).length;
  const aiCreate = await prepareWrite('create_training_plan', {
    title: 'AI 推的计划',
    kind: 'planned',
    role: 'session',
    scheduledFor: todayStr(),
    notes: '第一周先找动作感觉',
    items: [
      { exercise: squat.name, targetSets: 4, targetReps: 6, targetWeightKg: 80 },
      {
        exercise: bench.name,
        targetSets: 3,
        targetReps: 8,
        targetWeightKg: 60,
        note: '留 2 次余力',
      },
    ],
  });
  eq('AI 建计划要弹确认卡', aiCreate.kind, 'confirm');
  if (aiCreate.kind === 'confirm') {
    check('确认卡列出计划名', aiCreate.intent.rows.some((r) => r.value === 'AI 推的计划'));
    check(
      '确认卡列出目标次数',
      aiCreate.intent.rows.some((r) => r.value.includes('4 组 · 80kg × 6')),
    );
    eq('确认之前计划数不变', (await listWorkoutPlans(true)).length, plansBefore);
  }
  if (aiCreate.kind !== 'confirm') throw new Error('AI 建计划没有生成确认卡');
  const aiApplied = await aiCreate.intent.apply();
  check('确认之后写入了计划', aiApplied.ok !== false);
  eq('确认之后计划数 +1', (await listWorkoutPlans(true)).length, plansBefore + 1);
  const aiPlan = (await listWorkoutPlans(true)).find((p) => p.title === 'AI 推的计划');
  eq('AI 建的计划标了来源', aiPlan?.source, 'ai');
  eq('AI 建的计划带两个动作', aiPlan?.items.length, 2);
  eq('AI 建的计划是待执行', aiPlan?.status, 'planned');

  const readPlans = await runTool('list_training_plans', {});
  check('读工具能查到 AI 计划', readPlans.json.includes('AI 推的计划'));
  check('读工具带出目标组数', readPlans.json.includes('"targetSets":4'));
  check('旧计划的逐组目标返回 null', readPlans.json.includes('"sets":null'));

  // AI 逐组目标：确认卡逐组展示，确认后落成 targets
  const aiPerSet = await prepareWrite('create_training_plan', {
    title: 'AI 逐组计划',
    items: [
      {
        exercise: squat.name,
        sets: [
          { reps: 5, weightKg: 100 },
          { reps: 5, weightKg: 100, note: '底部停顿 3 秒' },
          { reps: 8, weightKg: 95 },
        ],
      },
    ],
  });
  eq('逐组 sets 也弹确认卡', aiPerSet.kind, 'confirm');
  if (aiPerSet.kind === 'confirm') {
    check(
      '确认卡逐组列出重量次数',
      aiPerSet.intent.rows.some((r) => r.value.includes('3 组：100kg × 5、100kg × 5、95kg × 8')),
      JSON.stringify(aiPerSet.intent.rows),
    );
    check(
      '确认卡带出每组的质量要求',
      aiPerSet.intent.rows.some((r) => r.value.includes('第2组「底部停顿 3 秒」')),
    );
    await aiPerSet.intent.apply();
  }
  const aiPerSetPlan = (await listWorkoutPlans(true)).find((p) => p.title === 'AI 逐组计划');
  eq('AI 逐组计划落成 targets', aiPerSetPlan?.items[0]?.targets?.length, 3);
  eq('AI 逐组计划派生组数', aiPerSetPlan?.items[0]?.targetSets, 3);
  eq('逐组计划不派生单值重量', aiPerSetPlan?.items[0]?.targetWeightKg, undefined);
  const readPerSet = await runTool('list_training_plans', {});
  check('读工具返回逐组 sets', readPerSet.json.includes('"sets":[{'));

  const aiBadSet = await prepareWrite('create_training_plan', {
    title: '坏逐组计划',
    items: [{ exercise: squat.name, sets: [{ reps: 999 }] }],
  });
  eq('逐组次数越界不弹卡', aiBadSet.kind, 'plain');
  if (aiBadSet.kind === 'plain') {
    check('逐组越界给模型一句错', aiBadSet.result.json.includes('次数'));
  }

  const aiUpdate = await prepareWrite('update_training_plan', {
    plan: 'AI 推的计划',
    items: [{ exercise: pullup.name, targetSets: 3, targetReps: 10 }],
    notes: '改成只练引体',
  });
  eq('AI 改计划要弹确认卡', aiUpdate.kind, 'confirm');
  if (aiUpdate.kind === 'confirm') {
    check('确认卡写清动作数变化', aiUpdate.intent.rows.some((r) => r.label === '动作清单'));
    await aiUpdate.intent.apply();
  }
  const updatedAiPlan = (await listWorkoutPlans(true)).find((p) => p.title === 'AI 推的计划');
  eq('AI 改计划后只剩一个动作', updatedAiPlan?.items.length, 1);
  eq('AI 改计划后备注更新', updatedAiPlan?.notes, '改成只练引体');

  const planBadTarget = await prepareWrite('create_training_plan', {
    title: '坏计划',
    items: [{ exercise: squat.name, targetSets: 99 }],
  });
  eq('目标组数越界不弹卡', planBadTarget.kind, 'plain');
  if (planBadTarget.kind === 'plain') {
    check('越界时给模型一句错', planBadTarget.result.json.includes('目标组数'));
  }

  const missingExercise = await prepareWrite('create_training_plan', {
    title: '不存在的动作',
    items: [{ exercise: '宇宙飞船推举' }],
  });
  eq('动作不存在不弹卡', missingExercise.kind, 'plain');

  eq('按名字能找到计划', resolvePlan('AI 推的计划', await listWorkoutPlans(true)).ok, true);
  eq('按 id 也能找到计划', resolvePlan(updatedAiPlan!.id, await listWorkoutPlans(true)).ok, true);
  eq('找不到时交回候选', resolvePlan('压根没有', await listWorkoutPlans(true)).ok, false);

  const planBackup = await exportBackup();
  check('备份包含训练计划', planBackup.data.workoutPlans.some((p) => p.title === 'AI 推的计划'));
  check(
    '备份保留计划的逐组目标',
    planBackup.data.workoutPlans.find((p) => p.title === 'AI 逐组计划')?.items[0]?.targets
      ?.length === 3,
  );
  check(
    '备份保留训练动作上的逐组快照',
    planBackup.data.workoutExercises.some((w) => (w.targetPlan?.length ?? 0) > 0),
  );
  check(
    '备份保留组的计划行与质量字段',
    planBackup.data.sets.some((s) => s.planRow === 1 && s.qualityMet === false),
  );
  const legacyImport = await importBackup({
    ...planBackup,
    schemaVersion: 4,
    data: { ...planBackup.data, workoutPlans: undefined },
  } as unknown as BackupFile);
  check('没有 workoutPlans 字段的旧备份也能导入', legacyImport.ok);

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
    supportsVision: true,
  });
  eq('第一份配置自动启用', p1.isActive, true);
  eq('能看图的开关存下来了', p1.supportsVision, true);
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
  eq('没勾能看图时默认关着', p2.supportsVision, undefined);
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

  // ─────────────────────────────────────────────────────────
  // 离开会话后的自动提炼：只产候选，不写库
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 长期记忆：提炼候选');
  resetMemoryExtraction();
  clearPendingMemories();
  const memThread = await createAIThread(p2.id);
  await appendAIMessage(memThread.id, 'user', '我左膝做过手术，医生让我别做深蹲');
  await appendAIMessage(memThread.id, 'assistant', '那可以用腿举替代，注意膝盖别内扣');
  const memMessages = await listAIMessages(memThread.id);

  const realFetch = globalThis.fetch;
  let extractCalls = 0;
  const candidateJson = JSON.stringify([
    { content: '左膝做过手术，不做深蹲', category: 'health' },
  ]);
  globalThis.fetch = (async () => {
    extractCalls += 1;
    const enc = new TextEncoder();
    const payload = `data: ${JSON.stringify({
      choices: [{ delta: { content: candidateJson } }],
    })}\n\ndata: [DONE]\n\n`;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(payload));
          c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
  }) as typeof fetch;

  try {
    const memCountBefore = await db.aiMemories.count();
    maybeExtractMemories({
      threadId: memThread.id,
      threadTitle: '膝盖与替代动作',
      messages: memMessages,
      consented: true,
    });
    for (let i = 0; i < 100 && getPendingMemories().length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    eq('提炼出了候选', getPendingMemories().length, 1);
    eq('候选内容来自模型', getPendingMemories()[0]?.content, '左膝做过手术，不做深蹲');
    eq('候选带上来源会话', getPendingMemories()[0]?.threadTitle, '膝盖与替代动作');
    eq('提炼请求确实发出去了', extractCalls, 1);
    eq('提炼这一步一行都没写库', await db.aiMemories.count(), memCountBefore);

    maybeExtractMemories({
      threadId: memThread.id,
      threadTitle: '膝盖与替代动作',
      messages: memMessages,
      consented: true,
    });
    await new Promise((r) => setTimeout(r, 80));
    eq('同一批消息不会重复提炼', extractCalls, 1);
    eq('候选也没有变成两条', getPendingMemories().length, 1);

    // 已有记忆里的同一条内容不会再作为候选交出来
    await createAIMemory({ content: '左膝做过手术，不做深蹲', category: 'health' });
    resetMemoryExtraction();
    clearPendingMemories();
    maybeExtractMemories({
      threadId: memThread.id,
      threadTitle: '膝盖与替代动作',
      messages: memMessages,
      consented: true,
    });
    for (let i = 0; i < 100 && extractCalls < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 80));
    eq('库里已经有的不再当候选', getPendingMemories().length, 0);

    // 用户忽略过的候选：落库记录，重启后再次提炼也不会再提醒同一条
    await updateSettings({ ignoredMemoryContents: [] });
    await ignoreMemoryContents([' 不喜欢早起训练 ']);
    eq(
      '忽略内容写进设置',
      (await listIgnoredMemoryContents()).join('|'),
      '不喜欢早起训练',
    );
    await ignoreMemoryContents(['不喜欢早起训练', '不喜欢早起训练']);
    eq('重复忽略不会多存一条', (await listIgnoredMemoryContents()).length, 1);
    resetMemoryExtraction();
    clearPendingMemories();
    const callsBeforeIgnored = extractCalls;
    let ignoredRequestText = '';
    const fetchBeforeIgnored = globalThis.fetch;
    globalThis.fetch = (async (_url, init) => {
      extractCalls += 1;
      ignoredRequestText = typeof init?.body === 'string' ? init.body : '';
      const enc = new TextEncoder();
      const payload = `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content: JSON.stringify([
                { content: '不喜欢早起训练', category: 'preference' },
                { content: '每周固定练三次', category: 'training' },
              ]),
            },
          },
        ],
      })}\n\ndata: [DONE]\n\n`;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode(payload));
            c.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }) as typeof fetch;
    try {
      maybeExtractMemories({
        threadId: memThread.id,
        threadTitle: '膝盖与替代动作',
        messages: memMessages,
        consented: true,
      });
      for (let i = 0; i < 100 && extractCalls === callsBeforeIgnored; i += 1) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 80));
      eq('忽略过的候选不再进队列', getPendingMemories().length, 1);
      eq('只留下没被忽略的新候选', getPendingMemories()[0]?.content, '每周固定练三次');
      check(
        '提炼输入带上了已忽略条目',
        ignoredRequestText.includes('不喜欢早起训练') &&
          ignoredRequestText.includes('已经忽略'),
      );

      resetMemoryExtraction();
      clearPendingMemories();
      addPendingMemories([
        {
          content: '会被忽略的候选',
          category: 'other',
          threadId: 'ignore-thread',
          threadTitle: '忽略测试',
        },
        {
          content: '会保留的候选',
          category: 'other',
          threadId: 'ignore-thread',
          threadTitle: '忽略测试',
        },
      ]);
      await ignorePendingMemories(['会被忽略的候选']);
      eq(
        '忽略后从队列里移走',
        getPendingMemories()
          .map((m) => m.content)
          .join('|'),
        '会保留的候选',
      );
      eq(
        '忽略写进设置',
        (await listIgnoredMemoryContents()).includes('会被忽略的候选'),
        true,
      );
      addPendingMemories([
        {
          content: '会被忽略的候选',
          category: 'other',
          threadId: 'ignore-thread',
          threadTitle: '忽略测试',
        },
      ]);
      eq('同一候选不会再进队列', getPendingMemories().length, 1);
    } finally {
      globalThis.fetch = fetchBeforeIgnored;
    }

    // 没同意联网，或者只有一问没有一答，都不该发请求
    const callsNow = extractCalls;
    resetMemoryExtraction();
    maybeExtractMemories({
      threadId: memThread.id,
      threadTitle: '膝盖与替代动作',
      messages: memMessages,
      consented: false,
    });
    maybeExtractMemories({
      threadId: memThread.id,
      threadTitle: '膝盖与替代动作',
      messages: memMessages.filter((m) => m.role === 'user'),
      consented: true,
    });
    await new Promise((r) => setTimeout(r, 80));
    eq('不该提炼的时候一个请求都没发', extractCalls, callsNow);
  } finally {
    globalThis.fetch = realFetch;
    resetMemoryExtraction();
    clearPendingMemories();
    await updateSettings({ ignoredMemoryContents: [] });
  }

  // ─────────────────────────────────────────────────────────
  // 长期记忆：合并（解析、请求、落库为一个事务）
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 长期记忆：合并');
  const mergeParsed = parseMergedMemory(
    '好的：\n```json\n' +
      JSON.stringify({ content: '  左膝术后避免深蹲，改用腿举  ', category: 'health' }) +
      '\n```',
  );
  eq('能从包了代码块的回复里解析出合并结果', mergeParsed?.content, '左膝术后避免深蹲，改用腿举');
  eq('保留模型给出的合法分类', mergeParsed?.category, 'health');
  eq(
    '不认识的分类落到其他',
    parseMergedMemory('{"content":"只喜欢早上训练","category":"乱写"}')?.category,
    'other',
  );
  eq('内容为空判失败', parseMergedMemory('{"content":"   ","category":"other"}'), null);
  eq('内容超长判失败', parseMergedMemory(JSON.stringify({ content: 'x'.repeat(200), category: 'other' })), null);
  eq('不是 JSON 对象判失败', parseMergedMemory('[]'), null);
  eq('没有 JSON 判失败', parseMergedMemory('我合并好了'), null);

  const mergeSource = [
    { ...kneeMemory, id: 'm1', content: '左膝做过手术', category: 'health' as const },
    { ...kneeMemory, id: 'm2', content: '深蹲不宜超过自重', category: 'health' as const },
    { ...kneeMemory, id: 'm3', content: '习惯早上训练', category: 'preference' as const },
  ];
  const mergeInput = formatMergeInput(mergeSource);
  check('合并输入列出了每条记忆', mergeInput.includes('1. 左膝做过手术') && mergeInput.includes('3. 习惯早上训练'));

  const realFetchMerge = globalThis.fetch;
  let mergeCalls = 0;
  let mergeRequestBody = '';
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    mergeCalls += 1;
    mergeRequestBody = typeof init?.body === 'string' ? init.body : '';
    const enc = new TextEncoder();
    const payload =
      `data: ${JSON.stringify({
        choices: [{ delta: { content: '```json\n{"content":"左膝术后避免自重深蹲，习惯早上训练","category":"health"}\n```' } }],
      })}\n\ndata: [DONE]\n\n`;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(payload));
          c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
  }) as typeof fetch;
  try {
    const ctrl = new AbortController();
    const mergedResult = await mergeMemories(cfgOf(p2), mergeSource, ctrl.signal);
    eq('合并请求发出去了', mergeCalls, 1);
    eq('合并结果从模型文本解析得到', mergedResult?.content, '左膝术后避免自重深蹲，习惯早上训练');
    eq('合并请求带上了每条原始记忆', JSON.parse(mergeRequestBody).messages[1].content.includes('深蹲不宜超过自重'), true);
    check(
      '合并请求不带模型配置与 API Key',
      !mergeRequestBody.includes('sk-') && !mergeRequestBody.includes('apiKey'),
    );
  } finally {
    globalThis.fetch = realFetchMerge;
  }

  const mergeA = await createAIMemory({ content: '合并测试甲：左膝有旧伤', category: 'health' });
  const mergeB = await createAIMemory({ content: '合并测试乙：避免高次数深蹲', category: 'health' });
  const mergeC = await createAIMemory({ content: '合并测试丙：只做自重训练', category: 'training' });
  await mergeAIMemories({
    ids: [mergeA.id, mergeB.id],
    content: '合并结果：左膝有旧伤，避免高次数深蹲',
    category: 'health',
  });
  const afterMerge = await listAIMemories();
  check(
    '合并后旧条目不再出现在列表里',
    !afterMerge.some((m) => m.id === mergeA.id || m.id === mergeB.id),
  );
  check(
    '合并后的新记忆出现在列表里',
    afterMerge.some((m) => m.content === '合并结果：左膝有旧伤，避免高次数深蹲'),
  );
  check(
    '旧条目是软删除而不是硬抹掉',
    Boolean((await db.aiMemories.get(mergeA.id))?.deletedAt) &&
      Boolean((await db.aiMemories.get(mergeB.id))?.deletedAt),
  );
  check(
    '没选中的条目原样保留',
    afterMerge.some((m) => m.id === mergeC.id),
  );
  const mergedSameTx = await mergeAIMemories({
    ids: [mergeC.id, mergeA.id],
    content: '不该成功',
    category: 'other',
  }).then(
    () => null,
    (err: unknown) => err,
  );
  check('选中的活记忆不足两条时拒绝合并', mergedSameTx instanceof Error);
  check(
    '拒绝时旧记忆没有被误删',
    (await db.aiMemories.get(mergeC.id))?.deletedAt == null,
  );
  const mergeTooLong = await mergeAIMemories({
    ids: [mergeC.id, mergeA.id],
    content: 'x'.repeat(200),
    category: 'other',
  }).then(
    () => false,
    () => true,
  );
  check('合并内容超长会被拒绝', mergeTooLong);

  // ─────────────────────────────────────────────────────────
  // 长会话压缩：只压原文窗口之外的部分，增量更新
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 长会话压缩');
  const sumThread = await createAIThread(p2.id);
  for (let i = 1; i <= 24; i += 1) {
    await appendAIMessage(sumThread.id, i % 2 === 1 ? 'user' : 'assistant', `第 ${i} 句`);
  }
  const sumMessages = await listAIMessages(sumThread.id);

  const realFetch2 = globalThis.fetch;
  let summaryCalls = 0;
  globalThis.fetch = (async () => {
    summaryCalls += 1;
    const enc = new TextEncoder();
    const text =
      summaryCalls === 1
        ? '用户计划三个月内把深蹲提到 120kg。'
        : '用户计划三个月内把深蹲提到 120kg；左膝有旧伤，避免高次数深蹲。';
    const payload = `data: ${JSON.stringify({
      choices: [{ delta: { content: text } }],
    })}\n\ndata: [DONE]\n\n`;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode(payload));
          c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
  }) as typeof fetch;

  try {
    maybeSummarizeThread({ threadId: sumThread.id, messages: sumMessages, consented: true });
    for (let i = 0; i < 100; i += 1) {
      const t = await getAIThread(sumThread.id);
      if (t?.summary) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const afterFirst = await getAIThread(sumThread.id);
    check('摘要落库了', afterFirst?.summary?.includes('120kg') === true);
    eq(
      '摘要覆盖到最后一条原文窗口之外的消息',
      afterFirst?.summaryUpToSeq,
      sumMessages[sumMessages.length - SUMMARY_RECENT_MESSAGES - 1]?.seq,
    );
    eq('消息一条都没被删', (await listAIMessages(sumThread.id)).length, 24);
    eq('发了一次摘要请求', summaryCalls, 1);

    maybeSummarizeThread({ threadId: sumThread.id, messages: sumMessages, consented: true });
    await new Promise((r) => setTimeout(r, 80));
    eq('同一批消息不重复摘要', summaryCalls, 1);

    // 再攒 8 条 —— 刚够触发一次增量摘要
    for (let i = 25; i <= 32; i += 1) {
      await appendAIMessage(sumThread.id, i % 2 === 1 ? 'user' : 'assistant', `第 ${i} 句`);
    }
    const newer = await listAIMessages(sumThread.id);
    eq('攒够了才值得再摘要', summaryCandidates(newer, afterFirst?.summaryUpToSeq ?? null).length, MIN_SUMMARY_MESSAGES);
    maybeSummarizeThread({ threadId: sumThread.id, messages: newer, consented: true });
    for (let i = 0; i < 100; i += 1) {
      const t = await getAIThread(sumThread.id);
      if (t?.summary?.includes('旧伤')) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const afterSecond = await getAIThread(sumThread.id);
    check('摘要增量更新了', afterSecond?.summary?.includes('旧伤') === true);
    eq(
      '水位前移到新的边界',
      afterSecond?.summaryUpToSeq,
      newer[newer.length - SUMMARY_RECENT_MESSAGES - 1]?.seq,
    );
    eq('第二次摘要请求发出去了', summaryCalls, 2);
  } finally {
    globalThis.fetch = realFetch2;
  }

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

  console.log('\n▸ AI 助手：图片请求构造');
  const imageDataUrl = 'data:image/jpeg;base64,QUJD';
  const imageTurns: ChatTurn[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: '看这张体脂秤' },
        { type: 'image', dataUrl: imageDataUrl },
      ],
    },
  ];
  const oi = buildRequest(oai, 'SYS', imageTurns, true).body as Record<string, unknown>;
  const oiMsg = (oi.messages as { role: string; content: unknown }[])[1];
  const oiParts = oiMsg?.content as { type: string; text?: string; image_url?: { url: string } }[];
  eq('OpenAI 图片轮发成内容块数组', Array.isArray(oiParts), true);
  eq('OpenAI 文字块原样带上', oiParts?.[0]?.text, '看这张体脂秤');
  eq('OpenAI 图片块用 image_url', oiParts?.[1]?.type, 'image_url');
  eq('OpenAI 的 image_url 直接吃 data URL', oiParts?.[1]?.image_url?.url, imageDataUrl);

  const ai = buildRequest(anth, 'SYS', imageTurns, true).body as Record<string, unknown>;
  const aiMsg = (ai.messages as { role: string; content: unknown }[])[0];
  const aiParts = aiMsg?.content as {
    type: string;
    text?: string;
    source?: { type: string; media_type: string; data: string };
  }[];
  eq('Anthropic 图片轮也是内容块数组', Array.isArray(aiParts), true);
  eq('Anthropic 文字块在前', aiParts?.[0]?.text, '看这张体脂秤');
  eq('Anthropic 图片块拆出 media_type', aiParts?.[1]?.source?.media_type, 'image/jpeg');
  eq('Anthropic 的 data 只留 base64 部分', aiParts?.[1]?.source?.data, 'QUJD');

  const imageOnly: ChatTurn[] = [
    { role: 'user', content: [{ type: 'image', dataUrl: imageDataUrl }] },
  ];
  const aiOnly = buildRequest(anth, 'SYS', imageOnly, true).body as Record<string, unknown>;
  const aiOnlyParts = (aiOnly.messages as { content: unknown[] }[])[0]?.content ?? [];
  eq('图片-only 的轮次不塞空文本块', aiOnlyParts.length, 1);
  eq('图片-only 的轮次仍然带图', (aiOnlyParts[0] as { type: string }).type, 'image');

  console.log('\n▸ AI 助手：带工具的请求构造');
  const toolDefs: ToolDef[] = [
    {
      name: 'get_workouts',
      description: '查某段日期的训练明细',
      parameters: { type: 'object', properties: { from: { type: 'string' } } },
    },
  ];
  // 一轮真实的工具往返：assistant 说要调两个工具 → 两条结果 → 模型据此作答
  const toolTurns: WireTurn[] = [
    { role: 'user', content: '我昨天硬拉做了哪几组' },
    { role: 'assistant', content: '', toolCalls: [] },
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'call_a', name: 'get_workouts', arguments: '{"from":"2026-10-13"}', input: { from: '2026-10-13' } },
        { id: 'call_b', name: 'get_workouts', arguments: '', input: {} },
      ],
    },
    {
      role: 'tool',
      results: [
        { toolCallId: 'call_a', content: '{"sets":8}' },
        { toolCallId: 'call_b', content: '{"sets":0}' },
      ],
    },
  ];

  const ot = buildRequest(oai, 'SYS', toolTurns, true, toolDefs);
  const otb = ot.body as Record<string, unknown>;
  const otmsgs = otb.messages as Record<string, unknown>[];
  const otTools = otb.tools as { type: string; function: { name: string; parameters: unknown } }[];
  eq('OpenAI 兼容的 tools 是 type:function 形态', otTools[0]?.type, 'function');
  eq('OpenAI 兼容的工具名', otTools[0]?.function.name, 'get_workouts');
  // parameters 必须是完整的 JSON Schema 对象，被拍平了模型就不知道要填什么
  check('OpenAI 兼容把 parameters 原样嵌套进去', 'properties' in (otTools[0]?.function.parameters as object ?? {}));
  // 4 个轮次里那个「空文本 + 空工具调用」的退化轮次整个不发，
  // 于是是 system + user + 带调用的 assistant + 摊开的 2 条结果
  eq('OpenAI 兼容：退化的空轮次不发，结果摊开成 2 条', otmsgs.length, 1 + 2 + 2);
  const toolMsgs = otmsgs.filter((m) => m.role === 'tool');
  eq('每条工具结果是一独立消息', toolMsgs.length, 2);
  eq('结果带回配对的 tool_call_id（顺序不乱）', toolMsgs.map((m) => m.tool_call_id).join(','), 'call_a,call_b');
  const asstTool = otmsgs.find((m) => m.role === 'assistant' && 'tool_calls' in m) as
    | { content: unknown; tool_calls: { id: string; function: { arguments: string } }[] }
    | undefined;
  // 带工具调用的轮次按规范把空文本写成 null，不是空串
  eq('OpenAI 兼容：带工具调用的 assistant 空文本写成 null', asstTool?.content, null);
  eq('OpenAI 兼容：两个调用都带上了', asstTool?.tool_calls.length, 2);
  // 空串不是合法 JSON。严格网关（DeepSeek 新版）会拿这一条把整个请求 400 掉
  eq('无参工具的空 arguments 补成 {}', asstTool?.tool_calls[1]?.function.arguments, '{}');
  // 空数组会被严格网关 400；「这一轮没调工具」本来就该是字段缺席
  const emptyCalls = otmsgs.find((m) => Array.isArray(m.tool_calls) && m.tool_calls.length === 0);
  check('空的 tool_calls 数组不出现在请求里', emptyCalls === undefined);

  const anthReq = buildRequest(anth, 'SYS', toolTurns, true, toolDefs);
  const anthBody = anthReq.body as Record<string, unknown>;
  const anthMsgs = anthBody.messages as Record<string, unknown>[];
  const anthTools = anthBody.tools as { name: string; input_schema: unknown }[];
  check('Anthropic 的 tools 用 input_schema', 'input_schema' in (anthTools[0] ?? {}));
  check('Anthropic 的 tools 不带 type:function 那层', !('type' in (anthTools[0] ?? {})));
  // 退化轮次不发；剩下的 user / assistant / 装结果的 user 三轮
  eq('Anthropic：退化的空轮次不发', anthMsgs.length, 3);
  check(
    'Anthropic 不出现空的 content 数组',
    !anthMsgs.some((m) => Array.isArray(m.content) && m.content.length === 0),
  );
  const anthResult = anthMsgs.find((m) => m.role === 'user' && Array.isArray(m.content)) as
    | { content: { type: string; tool_use_id: string; content: string }[] }
    | undefined;
  check('Anthropic 把工具结果收成一条 user 消息', anthResult !== undefined);
  eq('Anthropic：一条消息里装两个 tool_result 块', anthResult?.content.length, 2);
  eq('Anthropic 的 tool_result 带 tool_use_id', anthResult?.content[0]?.tool_use_id, 'call_a');
  const anthAsst = anthMsgs.find((m) => m.role === 'assistant' && Array.isArray(m.content)) as
    | { content: { type: string; input?: unknown; text?: string }[] }
    | undefined;
  // Anthropic 要的是**解析好的对象**，不是字符串。给了字符串会被 400
  const anthUse = anthAsst?.content.find((b) => b.type === 'tool_use');
  check('Anthropic 的 tool_use.input 是对象', typeof anthUse?.input === 'object' && anthUse?.input !== null);
  // 空文本块是非法内容
  check(
    'Anthropic 不给空文本塞 text 块',
    !anthAsst?.content.some((b) => b.type === 'text' && b.text === ''),
  );

  // 不带 tools 时字段整个不出现 —— 旧行为一字不改
  const noTools = buildRequest(oai, 'SYS', turns, true).body as Record<string, unknown>;
  check('不传 tools 时请求里没有 tools 字段', !('tools' in noTools));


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
  eq(
    'extractReasoning 取出 reasoning_content',
    extractReasoning('openai', fr('{"choices":[{"delta":{"reasoning_content":"嗯"}}]}')),
    '嗯',
  );
  eq(
    'extractReasoning 兼容网关的 reasoning 字段',
    extractReasoning('openai', fr('{"choices":[{"delta":{"reasoning":"先想"}}]}')),
    '先想',
  );
  eq(
    '普通 content 帧没有 reasoning',
    extractReasoning('openai', fr('{"choices":[{"delta":{"content":"答"}}]}')),
    null,
  );
  eq(
    'Anthropic 分支不解析 reasoning',
    extractReasoning('anthropic', fr('{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"嗯"}}')),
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

  // 思考模式 + tools：历史 assistant 消息必须把 reasoning_content 原样传回
  const reasonCfg: LLMConfig = {
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-smoke-reason',
    model: 'deepseek-v4.1-flash-1214',
    maxTokens: 0,
  };
  const reasonTurns: WireTurn[] = [
    { role: 'user', content: '今天练什么' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'c1', name: 'get_goals', arguments: '{}', input: {} }],
      reasoningContent: '先查目标',
    },
    { role: 'tool', results: [{ toolCallId: 'c1', content: '{}' }] },
    { role: 'assistant', content: '练腿', reasoningContent: '再想想' },
    { role: 'assistant', content: '旧回答没有推理内容' },
  ];
  const reasonToolReq = buildRequest(reasonCfg, 'sys', reasonTurns, true, [
    { name: 'get_goals', description: '', parameters: { type: 'object' } },
  ]);
  const rmsgs = (reasonToolReq.body as { messages: Record<string, unknown>[] }).messages;
  eq('带 tools 时中间工具轮回传 reasoning_content', rmsgs[2]?.reasoning_content, '先查目标');
  eq('带 tools 时最终回答轮回传 reasoning_content', rmsgs[4]?.reasoning_content, '再想想');
  eq('旧消息没有推理内容时用空串占位', rmsgs[5]?.reasoning_content, '');
  check('带 tools 时 tool_calls 仍然在', Array.isArray(rmsgs[2]?.tool_calls));
  const noToolReq = buildRequest(reasonCfg, 'sys', reasonTurns, true);
  const nmsgs = (noToolReq.body as { messages: Record<string, unknown>[] }).messages;
  check(
    '不带 tools 的请求不附带 reasoning_content',
    nmsgs.every((m) => m.reasoning_content === undefined),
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

  console.log('\n▸ AI 助手：工具调用的帧解析');

  // ── 累积器：喂碎片 → 收口 ──
  // 直接用纯状态喂，不搭流。参数是切成好几帧送来的，这里就是那个形状
  const st = createToolCallState();
  eq('没有帧时收口是空数组', readToolCalls(st).length, 0);

  // OpenAI 首片：带 index/id/name，arguments 是空串
  const d1 = extractToolCallDeltas(
    'openai',
    fr('{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"get_workouts","arguments":""}}]}}]}'),
  );
  eq('OpenAI 首片解出一个碎片', d1.length, 1);
  eq('首片带 index', d1[0]?.index, 0);
  eq('首片带 id', d1[0]?.id, 'call_a');
  eq('首片带 name', d1[0]?.name, 'get_workouts');
  eq('首片空 arguments 解成空串片段', d1[0]?.argsFragment, '');
  for (const d of d1) applyToolCallDelta(st, d);

  // 续传片：只带 index 和 arguments，身份却是空串 —— 直接赋值就会把 id/name 抹掉
  for (const frag of ['{"from":"2026-10-13",', '"to":"2026-10-13",', '"exercise":"硬拉"}']) {
    const ds = extractToolCallDeltas(
      'openai',
      fr(`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"","type":"function","function":{"name":"","arguments":${JSON.stringify(frag)}}}]}}]}`),
    );
    eq(`续传片「${frag.slice(0, 12)}…」身份为空串也解出参数`, ds[0]?.argsFragment, frag);
    for (const d of ds) applyToolCallDelta(st, d);
  }

  const callA = readToolCalls(st);
  eq('碎片刻成三帧也只有一个调用', callA.length, 1);
  eq('续传帧的空 id 没有抹掉已累积的 id', callA[0]?.id, 'call_a');
  eq('续传帧的空 name 没有抹掉已累积的 name', callA[0]?.name, 'get_workouts');
  eq('原始 arguments 串被完整拼回', callA[0]?.arguments, '{"from":"2026-10-13","to":"2026-10-13","exercise":"硬拉"}');
  eq('参数在收口时才解析成对象', callA[0]?.input?.['exercise'], '硬拉');
  eq('参数里的日期原样保留', callA[0]?.input?.['from'], '2026-10-13');

  // 两个调用交错到达：按 index 收口，不能串成一段参数
  const st2 = createToolCallState();
  const feed2 = (index: number, id: string, name: string, args: string) => {
    for (const d of extractToolCallDeltas(
      'openai',
      fr(`{"choices":[{"delta":{"tool_calls":[{"index":${index},"id":"${id}","function":{"name":"${name}","arguments":${JSON.stringify(args)}}}]}}]}`),
    )) {
      applyToolCallDelta(st2, d);
    }
  };
  feed2(0, 'call_1', 'get_workouts', '{"from":"2026-10-13"');
  feed2(1, 'call_2', 'get_goals', '{}');
  feed2(0, '', '', ',"to":"2026-10-13"}');
  const two = readToolCalls(st2);
  eq('两个交错的调用都收下来了', two.length, 2);
  eq('两个调用按 index 排序', two.map((c) => c.name).join(','), 'get_workouts,get_goals');
  eq('交错的参数没有串到另一个调用上', two[0]?.arguments, '{"from":"2026-10-13","to":"2026-10-13"}');
  eq('无参调用的参数收成空对象，不是 null', JSON.stringify(two[1]?.input), '{}');

  // 缺 index / 缺 id / 截断 / 坏帧
  const noIdx = extractToolCallDeltas(
    'openai',
    fr('{"choices":[{"delta":{"tool_calls":[{"function":{"name":"get_goals","arguments":"{}"}}]}}]}'),
  );
  eq('网关不发 index 时按 0 算，而不是得到 undefined 键', noIdx[0]?.index, 0);
  eq('网关不发 id 时碎片照收', noIdx[0]?.name, 'get_goals');

  const stTrunc = createToolCallState();
  for (const d of extractToolCallDeltas(
    'openai',
    fr('{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"get_workouts","arguments":"{\\"from\\":"}}]}}]}'),
  )) {
    applyToolCallDelta(stTrunc, d);
  }
  const truncated = readToolCalls(stTrunc);
  eq('流被截断时参数解不出来', truncated[0]?.input, null);
  eq('但原始串仍然留着，好排查', truncated[0]?.arguments, '{"from":');

  const stBad = createToolCallState();
  for (const d of extractToolCallDeltas(
    'openai',
    fr('{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"x","arguments":"[]"}}]}}]}'),
  )) {
    applyToolCallDelta(stBad, d);
  }
  eq('参数是数组而不是对象时也给 null', readToolCalls(stBad)[0]?.input, null);

  eq(
    '没有 tool_calls 的普通文本帧解不出碎片',
    extractToolCallDeltas('openai', fr('{"choices":[{"delta":{"content":"好"}}]}')).length,
    0,
  );
  eq(
    '夹在中间的坏帧被吞掉，不抛错',
    extractToolCallDeltas('openai', fr('{"choices":[{"delta":{"tool_calls":')).length,
    0,
  );
  eq('残留的 tool_calls 不是数组时也吞掉', extractToolCallDeltas('openai', fr('{"choices":[{"delta":{"tool_calls":{}}}]}')).length, 0);
  eq('choices 为空时没有碎片', extractToolCallDeltas('openai', fr('{"choices":[]}')).length, 0);
  eq('[DONE] 帧没有碎片', extractToolCallDeltas('openai', fr('[DONE]')).length, 0);

  // ── Anthropic ──
  const aStart = extractToolCallDeltas(
    'anthropic',
    fr('{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"get_workouts","input":{}}}'),
  );
  eq('Anthropic 开场块解出身份', aStart.length, 1);
  eq('Anthropic 的身份带 id', aStart[0]?.id, 'toolu_1');
  eq('Anthropic 的身份带 name', aStart[0]?.name, 'get_workouts');
  eq('开场块的 input:{} 不被当成参数碎片', aStart[0]?.argsFragment, undefined);
  eq('Anthropic 的碎片带上内容块索引', aStart[0]?.index, 1);

  const aDelta = extractToolCallDeltas(
    'anthropic',
    fr('{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"from\\":"}}'),
  );
  eq('Anthropic 的增量块取出参数碎片', aDelta[0]?.argsFragment, '{"from":');
  eq('Anthropic 的碎片不夹带身份', aDelta[0]?.name, undefined);
  eq(
    'Anthropic 的文本块不是参数碎片',
    extractToolCallDeltas('anthropic', fr('{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"好"}}'))
      .length,
    0,
  );
  eq(
    'Anthropic 的 content_block_stop 不带碎片',
    extractToolCallDeltas('anthropic', fr('{"type":"content_block_stop","index":1}')).length,
    0,
  );

  // 文本块 index 0 与工具块 index 1 并行：累积器按 index 分开，不串
  const stA = createToolCallState();
  for (const frame of [
    fr('{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_9","name":"get_workouts","input":{}}}'),
    fr('{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"exercise\\":"}}'),
    fr('{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"硬拉\\"}"}}'),
    fr('{"type":"content_block_stop","index":1}'),
  ]) {
    for (const d of extractToolCallDeltas('anthropic', frame)) applyToolCallDelta(stA, d);
  }
  const aDone = readToolCalls(stA);
  eq('Anthropic 的碎片拼成一条完整调用', aDone.length, 1);
  eq('Anthropic 的调用 id 是开场块那个', aDone[0]?.id, 'toolu_9');
  eq('Anthropic 的参数拼回来是对象', aDone[0]?.input?.['exercise'], '硬拉');

  // ── stop_reason ──
  eq(
    'OpenAI 的 finish_reason 能读出来',
    extractStopReason('openai', fr('{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}')),
    'tool_calls',
  );
  eq('OpenAI 还在生成时 finish_reason 是 null', extractStopReason('openai', fr('{"choices":[{"delta":{"content":"好"}}]}')), null);
  eq('OpenAI 的正常结束也能读出来', extractStopReason('openai', fr('{"choices":[{"finish_reason":"stop"}]}')), 'stop');
  eq(
    'Anthropic 的 stop_reason 在 message_delta 上',
    extractStopReason('anthropic', fr('{"type":"message_delta","delta":{"stop_reason":"tool_use"}}')),
    'tool_use',
  );
  eq(
    'Anthropic 的文本块增量里没有 stop_reason',
    extractStopReason('anthropic', fr('{"type":"content_block_delta","delta":{"type":"text_delta","text":"好"}}')),
    null,
  );
  eq('坏帧读不出 stop_reason 也不抛错', extractStopReason('openai', fr('{oops')), null);

  console.log('\n▸ AI 助手：DSML 工具调用兜底');
  const feedDsml = (chunks: string[]): DsmlFilterEvent[] => {
    const f = new DsmlStreamFilter();
    const out: DsmlFilterEvent[] = [];
    for (const c of chunks) out.push(...f.feed(c));
    out.push(...f.finish());
    return out;
  };
  const toolsOf = (evs: DsmlFilterEvent[]) =>
    evs.flatMap((e) => (e.type === 'tool_call' ? [e.call] : []));
  const textOf = (evs: DsmlFilterEvent[]) =>
    evs.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');

  // 用户真机上的原样输出：全角双竖线、三个 invoke、空参数的 invoke
  const userDsml =
    '<｜｜DSML｜｜ calls>\n' +
    '<｜｜DSML｜｜ invoke name="get_training_stats">\n' +
    '<｜｜DSML｜｜ parameter name="from" string="true">2026-12-08</｜｜DSML｜｜ parameter>\n' +
    '<｜｜DSML｜｜ parameter name="to" string="true">2026-12-14</｜｜DSML｜｜ parameter>\n' +
    '</｜｜DSML｜｜ invoke>\n' +
    '<｜｜DSML｜｜ invoke name="get_workouts">\n' +
    '<｜｜DSML｜｜ parameter name="from" string="true">2026-12-11</｜｜DSML｜｜ parameter>\n' +
    '<｜｜DSML｜｜ parameter name="to" string="true">2026-12-14</｜｜DSML｜｜ parameter>\n' +
    '</｜｜DSML｜｜ invoke>\n' +
    '<｜｜DSML｜｜ invoke name="list_training_plans">\n\n</｜｜DSML｜｜ invoke>\n' +
    '</｜｜DSML｜｜ calls>';
  const whole = feedDsml([userDsml]);
  const wholeCalls = toolsOf(whole);
  eq('整段 DSML 不产生任何可见文本', textOf(whole), '');
  eq('三个 invoke 全部解析出来', wholeCalls.length, 3);
  eq(
    '调用名按出现顺序',
    wholeCalls.map((c) => c.name).join(','),
    'get_training_stats,get_workouts,list_training_plans',
  );
  eq(
    'get_training_stats 的日期参数是字符串',
    JSON.stringify(wholeCalls[0]?.input),
    '{"from":"2026-12-08","to":"2026-12-14"}',
  );
  eq(
    'get_workouts 的日期参数',
    JSON.stringify(wholeCalls[1]?.input),
    '{"from":"2026-12-11","to":"2026-12-14"}',
  );
  eq('无参 invoke 的 input 是空对象', JSON.stringify(wholeCalls[2]?.input), '{}');
  eq('无参 invoke 的 arguments 是 {}', wholeCalls[2]?.arguments, '{}');
  eq(
    'tool_start 在调用完成之前就报出名字',
    whole
      .filter((e) => e.type === 'tool_start')
      .map((e) => (e.type === 'tool_start' ? e.name : ''))
      .join(','),
    'get_training_stats,get_workouts,list_training_plans',
  );
  const ids = wholeCalls.map((c) => c.id);
  eq('每个调用的 id 都不为空且互不相同', new Set(ids).size, 3);
  check('调用 id 带 dsml 前缀', ids.every((id) => id.startsWith('dsml_')));

  // 同一段文字被切成单个字符逐帧送进来（流式最常见的真实形态）
  const charByChar = feedDsml([...userDsml]);
  eq('逐字符喂入也能解析出三个调用', toolsOf(charByChar).length, 3);
  eq(
    '逐字符喂入的参数完全一致',
    JSON.stringify(toolsOf(charByChar).map((c) => c.input)),
    JSON.stringify(wholeCalls.map((c) => c.input)),
  );
  eq('逐字符喂入不会漏出标记', textOf(charByChar), '');

  // 正文前后有正常文字：放行文字、吞掉标记
  const mixed =
    '先查一下。\n<||DSML|| tool_calls>\n<||DSML|| invoke name="get_goals">\n</||DSML|| invoke>\n</||DSML|| tool_calls>\n然后给结论。';
  const mixedEvs = feedDsml([...mixed]);
  eq('正常文字照常输出', textOf(mixedEvs), '先查一下。\n然后给结论。');
  eq('ASCII 双竖线也能解析', toolsOf(mixedEvs)[0]?.name, 'get_goals');

  // 单根全角竖线 + string="false" 的 JSON 参数
  const typed =
    '<｜DSML｜invoke name="create_goal">' +
    '<｜DSML｜parameter name="target" string="false">{"weight":73}</｜DSML｜parameter>' +
    '<｜DSML｜parameter name="days" string="false">30</｜DSML｜parameter>' +
    '<｜DSML｜parameter name="enabled" string="false">true</｜DSML｜parameter>' +
    '<｜DSML｜parameter name="note" string="true">保留 3 天</｜DSML｜parameter>' +
    '</｜DSML｜invoke>';
  const typedCall = toolsOf(feedDsml([...typed]))[0];
  eq(
    'string="false" 按 JSON 解析，string="true" 保持字符串',
    JSON.stringify(typedCall?.input),
    '{"target":{"weight":73},"days":30,"enabled":true,"note":"保留 3 天"}',
  );

  // 缺 wrapper、缺 parameter 闭合标签、裸 invoke/parameter 都兜住
  const malformed =
    '<｜DSML｜invoke name="get_workouts">' +
    '<｜DSML｜parameter name="from" string="true">2026-10-13' +
    '</｜DSML｜invoke>\n' +
    '<｜DSML｜invoke name="get_goals"></｜DSML｜invoke>';
  const malformedCalls = toolsOf(feedDsml([...malformed]));
  eq('缺闭合标签的 parameter 仍能取出值', malformedCalls[0]?.input?.['from'], '2026-10-13');
  eq('缺少 wrapper 不影响多个调用', malformedCalls.length, 2);
  eq('两个调用之间的换行不变成正文', textOf(feedDsml([...malformed])), '');
  const bare = toolsOf(
    feedDsml(['<invoke name="get_goals"><parameter name="x" string="true">y</parameter></invoke>']),
  );
  eq('没有 DSML 前缀的裸 invoke 也能解析', bare[0]?.name, 'get_goals');
  eq('裸 parameter 也取出值', bare[0]?.input?.['x'], 'y');

  // 流被截断在半个标记上、普通小于号
  const cutEvs = feedDsml(['正常文字<｜DSM']);
  eq('截断的半个标记被丢掉', textOf(cutEvs), '正常文字');
  eq('普通文本里的小于号原样保留', textOf(feedDsml(['a < b and <div>'])), 'a < b and <div>');

  // 走完整 streamRequest：reasoning_content 帧发 activity，DSML 文本被转成工具调用
  const oaiCfg: LLMConfig = {
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-smoke-dsml',
    model: 'dsml-model',
    maxTokens: 0,
  };
  const realFetchDsml = globalThis.fetch;
  const encDsml = new TextEncoder();
  const sseFrame = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
  const ssePayload = [
    sseFrame({ choices: [{ delta: { reasoning_content: '先想想' } }] }),
    sseFrame({ choices: [{ delta: { content: '<｜DSML｜invoke name="get_goals">' } }] }),
    sseFrame({ choices: [{ delta: { content: '</｜DSML｜invoke>' } }] }),
    'data: [DONE]\n\n',
  ].join('');
  globalThis.fetch = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(encDsml.encode(ssePayload));
          c.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    )) as typeof fetch;
  try {
    const streamEvs: StreamEvent[] = [];
    for await (const ev of streamRequest(
      oaiCfg,
      '',
      [{ role: 'user', content: 'hi' }],
      undefined,
      new AbortController().signal,
    )) {
      streamEvs.push(ev);
    }
    check(
      '只有 reasoning_content 的帧也会发 activity 重置空闲计时',
      streamEvs.some((e) => e.type === 'activity'),
    );
    eq(
      'streamRequest 把 reasoning_content 作为 reasoning 事件吐出',
      streamEvs
        .flatMap((e) => (e.type === 'reasoning' ? [e.text] : []))
        .join(''),
      '先想想',
    );
    eq(
      'DSML 文本转成了 tool_call 事件',
      streamEvs
        .flatMap((e) => (e.type === 'tool_call' ? [e.call.name] : []))
        .join(','),
      'get_goals',
    );
    eq(
      '流式路径上也没有把 DSML 标记当正文输出',
      streamEvs
        .flatMap((e) => (e.type === 'text' ? [e.text] : []))
        .join(''),
      '',
    );
  } finally {
    globalThis.fetch = realFetchDsml;
  }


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

  // 工具活动：它是**纯界面元数据**（不进 wire，见 types.ts），
  // 但正因为不进 wire，更要确认它真的存下来了、封顶了、往返不丢
  const oneCall = {
    name: 'get_workouts',
    label: '硬拉 10-13~10-13',
    argsPreview: '{"exercise":"硬拉","from":"2026-10-13"}',
    status: 'ok' as const,
    resultPreview: 'x'.repeat(400),
  };
  const manyCalls = Array.from({ length: 25 }, (_, i) => ({ ...oneCall, label: `第 ${i} 次` }));
  const m3 = await appendAIMessage(th.id, 'assistant', '查完了。', {
    finish: 'ok',
    toolCalls: manyCalls,
  });
  eq('一次调了 25 下也只留 20 条', m3?.toolCalls?.length, 20);
  eq('留下的是最前面的那些', m3?.toolCalls?.[19]?.label, '第 19 次');
  eq('单条预览被压到 200 字', m3?.toolCalls?.[0]?.resultPreview?.length, 201);
  check('截断保留了开头而不是砍掉开头', m3?.toolCalls?.[0]?.resultPreview?.startsWith('xxx') === true);
  check('参数摘要原样留着', (m3?.toolCalls?.[0]?.argsPreview ?? '').includes('2026-10-13'));
  eq('没有工具活动的消息不带这个字段', (await listAIMessages(th.id))[0]?.toolCalls, undefined);

  // 换行会被压掉：这几行是要渲染成一行小字的，带换行会把气泡撑开
  const withNewlines = await appendAIMessage(th.id, 'assistant', '好了', {
    toolCalls: [{ ...oneCall, resultPreview: '第一行\n第二行' }],
  });
  eq('多行的预览被压成一行', withNewlines?.toolCalls?.[0]?.resultPreview, '第一行 第二行');

  // 只有图片、没有文字的消息：内容为空但不能当成出错占位
  const imgThread = await createAIThread(activeProvider.id);
  const imgMsg = await appendAIMessage(imgThread.id, 'user', '', {
    images: [{ dataUrl: 'data:image/jpeg;base64,QUJD', width: 8, height: 8 }],
  });
  eq('图片原样落库', imgMsg?.images?.[0]?.dataUrl, 'data:image/jpeg;base64,QUJD');
  eq('图片尺寸跟着存', `${imgMsg?.images?.[0]?.width}x${imgMsg?.images?.[0]?.height}`, '8x8');
  const imgThreadAfter = await getAIThread(imgThread.id);
  eq('图片-only 的会话预览不是空白', imgThreadAfter?.lastMessagePreview, '［图片］');
  eq('图片-only 也能定标题', imgThreadAfter?.title, '［图片］');
  const imgReloaded = (await listAIMessages(imgThread.id))[0];
  eq('图片跟着消息读得回来', imgReloaded?.images?.[0]?.dataUrl, 'data:image/jpeg;base64,QUJD');

  const multiImg = await appendAIMessage(imgThread.id, 'user', '看这两张', {
    images: [
      { dataUrl: 'data:image/jpeg;base64,QQ==' },
      { dataUrl: 'data:image/jpeg;base64,Qg==' },
    ],
  });
  eq('一条消息可以带多张图', multiImg?.images?.length, 2);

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

  // reasoning_content 落库并随历史重放
  const reasonMsg = await appendAIMessage(th.id, 'assistant', '带推理的回答', {
    reasoningContent: '先分析数据，再给结论',
  });
  eq('reasoning_content 存到消息上', reasonMsg?.reasoningContent, '先分析数据，再给结论');
  const reloadedReason = (await listAIMessages(th.id)).filter((m) => m.id === reasonMsg?.id)[0];
  eq('重新读出消息仍带 reasoning_content', reloadedReason?.reasoningContent, '先分析数据，再给结论');
  const reasonTurnsBuilt = buildTurns([
    { ...m0!, role: 'user', content: '问', reasoningContent: '不该保留' },
    {
      ...m1!,
      role: 'assistant',
      content: '答',
      reasoningContent: '想过了',
    },
  ]);
  eq('buildTurns 保留助手消息的 reasoning_content', reasonTurnsBuilt[1]?.reasoningContent, '想过了');
  check('buildTurns 不给用户消息带 reasoning_content', !('reasoningContent' in (reasonTurnsBuilt[0] ?? {})));

  // 回收站：删除进回收站、可恢复、彻底删除、过期自动清空
  const trashThread = await createAIThread(activeProvider.id);
  const trashM1 = await appendAIMessage(trashThread.id, 'user', '回收站测试');
  await appendAIMessage(trashThread.id, 'assistant', '回答一');
  const trashM3 = await appendAIMessage(trashThread.id, 'assistant', '回答二');
  await deleteAIMessage(trashM3!.id);
  await deleteAIThread(trashThread.id);
  check(
    '删除后的会话出现在回收站列表',
    (await listDeletedAIThreads()).some((t) => t.id === trashThread.id),
  );
  check('删除后的会话不在正常列表', !(await listAIThreads()).some((t) => t.id === trashThread.id));
  const restoredTrash = await restoreAIThread(trashThread.id);
  check('从回收站恢复会话', restoredTrash !== undefined && restoredTrash.deletedAt === null);
  eq('恢复后会话回到正常列表', (await getAIThread(trashThread.id))?.id, trashThread.id);
  const restoredMsgs = await listAIMessages(trashThread.id);
  eq('恢复后随会话删除的消息都回来', restoredMsgs.length, 2);
  check('之前单独删掉的消息没有复活', !restoredMsgs.some((m) => m.id === trashM3!.id));
  eq('会话的 messageCount 按活着消息重算', (await getAIThread(trashThread.id))?.messageCount, 2);
  check('回收站里没有恢复完的会话', !(await listDeletedAIThreads()).some((t) => t.id === trashThread.id));
  eq('没删除的会话不能直接彻底删除', await purgeAIThread(trashThread.id), false);

  await deleteAIThread(trashThread.id);
  check('再删一次又进回收站', await purgeAIThread(trashThread.id));
  eq('彻底删除后会话记录消失', await db.aiThreads.get(trashThread.id), undefined);
  eq(
    '彻底删除后它的消息也全部抹掉',
    (await db.aiMessages.where('threadId').equals(trashThread.id).toArray()).length,
    0,
  );

  const expiredThread = await createAIThread(activeProvider.id);
  await appendAIMessage(expiredThread.id, 'user', '八天前删的');
  await deleteAIThread(expiredThread.id);
  const expiredAt = Date.now() - AI_THREAD_TRASH_RETENTION_MS - 1000;
  await db.aiThreads.update(expiredThread.id, { deletedAt: expiredAt });
  await db.aiMessages.where('threadId').equals(expiredThread.id).modify({ deletedAt: expiredAt });
  check('满 7 天的会话会在启动时被清掉', (await purgeExpiredAIThreads()) >= 1);
  eq('过期会话已不在库里', await db.aiThreads.get(expiredThread.id), undefined);
  eq(
    '过期会话的消息也被清掉',
    (await db.aiMessages.where('threadId').equals(expiredThread.id).toArray()).length,
    0,
  );
  const freshThread = await createAIThread(activeProvider.id);
  await deleteAIThread(freshThread.id);
  check(
    '刚删除的会话不会被提前清掉',
    (await listDeletedAIThreads()).some((t) => t.id === freshThread.id),
  );
  eq('没有过期会话时清理计数为 0', await purgeExpiredAIThreads(), 0);

  console.log('\n▸ AI 助手：上下文与安全');
  const emptySnap: AIContextSnapshot = {
    today: '2026-09-23',
    heightCm: null,
    weight: null,
    bodyFat: null,
    sex: null,
    ageYears: null,
    caliper: null,
    bmi: null,
    weightDelta28Kg: null,
    weightPerWeekKg: null,
    weightLog: [],
    weeks: [],
    records: [],
    sessions: [],
    measures: [],
    derivedMetrics: [],
    goals: [],
    plans: [],
    totalSessions: 0,
  };
  const emptyCtx = formatAIStateCard(emptySnap);
  // 空库时每个小节都必须有显式的一行。一个缺失的小节和「让模型自己猜」
  // 在它眼里没有区别
  check(
    '空库时每个小节都有显式的一行',
    [
      '（还没有训练记录）',
      '（还没有记录）',
      '（还没有有重量的个人纪录）',
      '（还没有设定目标）',
      '身高：没有记录',
      '体重：没有记录',
    ].every((s) => emptyCtx.includes(s)),
  );
  check(
    '空库时一个标题都不缺',
    [
      '## 今天',
      '## 身体',
      '## 训练量',
      '## 最近一次训练',
      '## 个人纪录',
      '## 其他指标',
      '## 目标',
      '## 说明',
    ].every((s) => emptyCtx.includes(s)),
  );

  const richSnap: AIContextSnapshot = {
    ...emptySnap,
    heightCm: 175,
    weight: { value: 69.8, date: '2026-09-20' },
    bodyFat: { value: 18.2, date: '2026-09-20' },
    sex: 'male',
    ageYears: 27,
    caliper: { date: '2026-09-20', typeLabel: '皮褶', bodyFatPct: 6.2, method: 'JP3+Siri' },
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
    derivedMetrics: [
      {
        label: '历史最大握力',
        unit: 'kg',
        decimals: 1,
        agg: 'max',
        sourceLabel: '当日握力',
        parts: [
          { label: '左手', value: 54 },
          { label: '右手', value: 56 },
        ],
        latestSourceDate: '2026-09-20',
        sourceRecordCount: 12,
      },
    ],
    goals: [
      {
        title: '卧推上到 100',
        metric: 'exercise_1rm',
        current: 92.5,
        target: 100,
        targetDate: '2026-12-31',
        startDate: '2026-09-01',
        direction: 'increase',
        status: 'active',
        achieved: false,
        achievedAt: null,
        closedAt: null,
        review: null,
      },
    ],
    plans: [
      {
        title: '腿日 A',
        status: 'planned',
        role: 'session',
        scheduledFor: '2026-09-23',
        items: ['杠铃深蹲', '罗马尼亚硬拉', '腿弯举'],
      },
      {
        title: '训练前热身',
        status: 'template',
        role: 'warmup',
        scheduledFor: null,
        items: ['动态拉伸', '空杆深蹲', '臀桥'],
      },
    ],
    totalSessions: 49,
  };
  const richCtx = formatAIStateCard(richSnap);
  check('写出体重和它的日期', richCtx.includes('最新体重 69.8kg（09-20）'));
  check('写出 BMI', richCtx.includes('BMI 22.8'));
  // 皮褶估算和手输的体脂率必须并排出现、各自标清来源 —— 否则模型会把
  // 6.2% 和 18.2% 当成同一种数，然后据此给出离谱的建议
  check('皮褶估算单独一行并标了「估算」', richCtx.includes('皮褶估算体脂 6.2%（09-20，JP3+Siri，估算值）'));
  check('手输的体脂率还在', richCtx.includes('体脂 18.2%（09-20）'));
  check('写出年龄与性别', richCtx.includes('性别 男，年龄 27 岁'));
  check('写出近 28 天的体重速率', richCtx.includes('平均每周 -0.35kg'));
  check('个人纪录带动作名与重量', richCtx.includes('杠铃深蹲：最重 100kg×5'));
  // 占比按组数算而不是容量：自重动作的容量恒为 0
  check('训练量按肌群给了组数占比', richCtx.includes('背 29%'));
  check('最近一次训练只给「最重一组」', richCtx.includes('09-21 腿日：杠铃深蹲 4 组（最重一组 100kg×5）'));
  // 状态卡只列指标名，数值必须由模型去查 —— 这样一次化验单不会撑爆卡片
  check('其他指标只列名字并指向工具', richCtx.includes('最大握力 —— 清单和数值用 get_measurements 查'));
  check(
    '自动计算指标指向工具',
    richCtx.includes('自动计算指标：历史最大握力 —— 现算值用 get_measurements 查'),
    richCtx,
  );
  check('目标写出了还差多少', richCtx.includes('还差 7.5kg'));
  // 防幻觉的关键：明确告诉模型它没看到什么
  check('说明段点出了没有列出的训练次数', richCtx.includes('更早的 48 次训练'));
  check('说明段指向工具而不是说「没有记录」', richCtx.includes('都要用工具查（任意日期都能查）'));
  check('有数据的状态卡也在长度上限内', richCtx.length <= MAX_STATE_CARD_CHARS, `实际 ${richCtx.length}`);

  const sys = buildSystemPrompt();
  check('系统提示要求只根据给定数据说话', sys.includes('不要编造'));
  check('系统提示要求涉及伤病时先建议就医', sys.includes('就医'));

  const fum = buildFirstUserMessage(richCtx);
  check('首条消息把状态卡包了起来', fum.includes('BMI 22.8') && fum.includes('数据概览结束'));

  // —— 长期记忆：注入顺序、提炼解析 ——
  const fumWithMemory = buildFirstUserMessage(richCtx, [kneeMemory]);
  check('带记忆的首条消息同时有状态卡', fumWithMemory.includes('BMI 22.8'));
  check(
    '记忆块排在状态卡后面、结束标记前面',
    fumWithMemory.indexOf('## 长期记忆') > fumWithMemory.indexOf('BMI 22.8') &&
      fumWithMemory.indexOf('## 长期记忆') < fumWithMemory.indexOf('[数据概览结束'),
  );

  const parsed = parseMemoryCandidates(
    '好的，找到这些：\n```json\n' +
      JSON.stringify([
        { content: '  只喜欢自由重量  ', category: 'preference' },
        { content: '只喜欢自由重量', category: 'training' },
        { content: 'x'.repeat(200), category: 'health' },
        { content: '夜里十点以后不训练', category: '乱填的' },
      ]) +
      '\n```',
  );
  eq('只留合法且不重复的两条', parsed.length, 2);
  eq('内容前后空白被清掉', parsed[0]?.content, '只喜欢自由重量');
  eq('重复的那条没留下第二遍', parsed[1]?.content, '夜里十点以后不训练');
  eq('不认识的分类落到其他', parsed[1]?.category, 'other');
  const capped = parseMemoryCandidates(
    JSON.stringify(
      Array.from({ length: 8 }, (_, i) => ({ content: `第 ${i} 条`, category: 'other' })),
    ),
  );
  eq(`最多 ${MAX_MEMORY_CANDIDATES} 条`, capped.length, MAX_MEMORY_CANDIDATES);
  eq('坏 JSON 返回空数组', parseMemoryCandidates('好的，没有值得记的').length, 0);
  eq('空数组就是没有候选', parseMemoryCandidates('[]').length, 0);

  const extInput = formatExtractionInput(
    [
      { ...m0!, role: 'user', content: '我不喜欢练腿', seq: 1 },
      { ...m0!, role: 'assistant', content: '那可以多练上肢', seq: 2 },
    ],
    [kneeMemory],
  );
  check('提炼输入里列了已有记忆', extInput.includes('已经记住的'));
  check(
    '已有记忆在对话之前',
    extInput.indexOf('左膝做过手术') < extInput.indexOf('这次的对话'),
  );
  check('对话带上了用户原话', extInput.includes('用户：我不喜欢练腿'));
  const extInputIgnored = formatExtractionInput(
    [
      { ...m0!, role: 'user', content: '我习惯晚上十一点睡', seq: 1 },
      { ...m0!, role: 'assistant', content: '好的，记住了', seq: 2 },
    ],
    [kneeMemory],
    ['不喜欢早起训练'],
  );
  check(
    '提炼输入里列了用户忽略过的内容',
    extInputIgnored.includes('已经忽略') && extInputIgnored.includes('不喜欢早起训练'),
  );

  const histTurns = buildTurns([
    { ...m0!, content: '你好' },
    { ...m1!, content: '   ' },
    { ...m2!, content: '第二句' },
  ]);
  eq('内容为空的出错占位不进历史', histTurns.length, 2);
  eq('历史顺序保持原样', histTurns.map((t) => t.content).join('|'), '你好|第二句');

  // 扁平化的**形状**证明：带 toolCalls 的消息重放到请求里时，只剩 role 和 content。
  // 工具调用的 wire 形态漏进历史就是 400 —— OpenAI 兼容要求紧随其后的
  // `role:'tool'` 带匹配的 tool_call_id，Anthropic 要求配对的 tool_result，
  // 而历史里根本没有这些配对（我们从不落库它们）
  const withTools = buildTurns([m3!]);
  eq('带工具活动的历史照常重放一轮', withTools.length, 1);
  eq(
    '而且只剩 role 与 content 两个字段',
    Object.keys(withTools[0] ?? {}).sort().join(','),
    'content,role',
  );

  // 1.13.0 存的是单数字段 image。改字段名不能把老消息里的图弄丢
  const legacyImg = buildTurns([
    {
      ...m0!,
      content: '旧版的图',
      image: { dataUrl: 'data:image/jpeg;base64,LEGACY' },
    } as unknown as AIMessage,
  ])[0]?.content;
  const legacyParts = Array.isArray(legacyImg) ? legacyImg : [];
  eq(
    '1.13.0 单数 image 字段仍然会重放',
    legacyParts.find((p) => p.type === 'image')?.type === 'image' ? '看图' : '丢了',
    '看图',
  );

  // 图片消息：内容为空也要保留（它是用户真实发过的图），并且拼成内容块数组
  const imgOnlyTurn = buildTurns([
    {
      ...m0!,
      content: '',
      images: [{ dataUrl: 'data:image/jpeg;base64,QUJD', width: 8, height: 8 }],
    },
  ]);
  eq('图片-only 的消息不会被当成空占位丢掉', imgOnlyTurn.length, 1);
  const imgParts = imgOnlyTurn[0]?.content;
  eq(
    '图片-only 的轮次只有图片块',
    Array.isArray(imgParts) ? imgParts.map((p) => p.type).join(',') : 'string',
    'image',
  );

  const textImgParts = buildTurns([
    {
      ...m0!,
      content: '看这张',
      images: [{ dataUrl: 'data:image/jpeg;base64,QUJD' }],
    },
  ])[0]?.content;
  eq(
    '带文字的图片轮次先文字后图片',
    Array.isArray(textImgParts) ? textImgParts.map((p) => p.type).join(',') : 'string',
    'text,image',
  );

  // 只重放最近 MAX_HISTORY_IMAGES 张：更早的图片消息退化成纯文字
  const manyImages = Array.from({ length: MAX_HISTORY_IMAGES + 1 }, (_, i) => ({
    ...m0!,
    seq: i,
    content: `图 ${i}`,
    images: [{ dataUrl: `data:image/jpeg;base64,IMG${i}` }],
  }));
  const replayed = buildTurns(manyImages);
  const replayArrayCount = replayed.filter((t) => Array.isArray(t.content)).length;
  eq(`历史里最多重放 ${MAX_HISTORY_IMAGES} 张图`, replayArrayCount, MAX_HISTORY_IMAGES);
  eq('最早那张退化成纯文字', typeof replayed[0]?.content, 'string');
  const lastParts = replayed[replayed.length - 1]?.content;
  const lastImage = Array.isArray(lastParts)
    ? lastParts.find((p) => p.type === 'image')
    : undefined;
  eq(
    '最新那张图还在',
    lastImage?.type === 'image' ? lastImage.dataUrl : '',
    `data:image/jpeg;base64,IMG${MAX_HISTORY_IMAGES}`,
  );

  // 一条消息里的多张图：文字块 + 每张图各一个块
  const multiParts = buildTurns([
    {
      ...m0!,
      content: '前后对比',
      images: [
        { dataUrl: 'data:image/jpeg;base64,BEFORE' },
        { dataUrl: 'data:image/jpeg;base64,AFTER' },
      ],
    },
  ])[0]?.content;
  eq(
    '一条消息的两张图都拼进去',
    Array.isArray(multiParts) ? multiParts.map((p) => p.type).join(',') : 'string',
    'text,image,image',
  );
  eq('消息张数上限是个正数', MAX_MESSAGE_IMAGES >= 1, true);

  // ── 隔天重开旧会话：历史要带日期，首条要带「对时」提示 ──
  const noons = new Date('2026-12-09T12:00:00').getTime();
  const yesterdayNoon = new Date('2026-12-08T12:00:00').getTime();
  eq('日期标记是本地 MM-DD', dayLabel(noons), '12-09');
  const dayTurns = buildTurns(
    [
      { ...m0!, content: '昨天说的', seq: 0, createdAt: yesterdayNoon },
      { ...m1!, content: '昨天的回复', seq: 1, createdAt: yesterdayNoon + 60_000 },
      { ...m2!, content: '今天重新问', seq: 2, createdAt: noons },
    ],
    noons,
  );
  // 标记打在**边界**上：更早的都是那一天，往回读到这个前缀就知道换天了
  eq('同一天的首条沿用后一条的日期', dayTurns[0]?.content, '昨天说的');
  eq('跨天处标出昨天的日期', dayTurns[1]?.content, '【12-08】 昨天的回复');
  eq('今天的消息不带日期', dayTurns[2]?.content, '今天重新问');

  const resumeNote = formatResumeNote(
    [
      { ...m0!, content: '昨天说的', seq: 0, createdAt: yesterdayNoon },
      { ...m2!, content: '今天重新问', seq: 1, createdAt: noons },
    ],
    noons,
  );
  check('对时提示说清上次是哪天', resumeNote.includes('12-08'), resumeNote);
  check('对时提示说清隔了几天', resumeNote.includes('1 天前'), resumeNote);
  check('对时提示说清今天是哪天', resumeNote.includes('今天是 12-09'), resumeNote);
  eq(
    '当天的新会话不需要对时',
    formatResumeNote([{ ...m2!, createdAt: noons }], noons),
    '',
  );
  const firstWithResume = buildFirstUserMessage('CARD', [], null, resumeNote);
  check('对时提示进了首条消息', firstWithResume.includes('重新接上这次会话'));
  check(
    '对时提示在结束标记之前',
    firstWithResume.indexOf('重新接上这次会话') <
      firstWithResume.indexOf('数据概览结束'),
  );

  const realSnap = await getAIContextSnapshot();
  const realCtx = formatAIStateCard(realSnap);
  check('真实快照生成的状态卡不为空', realCtx.length > 100);
  check('真实快照也在长度上限内', realCtx.length <= MAX_STATE_CARD_CHARS, `实际 ${realCtx.length}`);
  check('真实快照认得出库里的训练次数', realSnap.totalSessions > 0);

  // —— 资料与皮褶估算进入模型上下文 ——
  // 「生日/性别/皮褶」是这一轮新加的三样数据，模型看不到就等于没加
  await updateSettings({ birthday: '1999-06-15', sex: 'male', caliperTypeId: undefined });
  const calfType = await createMeasureType({
    label: '皮褶原卷',
    unit: 'mm',
    category: 'other',
    decimals: 0,
    componentLabels: ['胸', '腹', '腿'],
  });
  await upsertMeasure('2026-10-13', calfType.id, { c1: 5, c2: 8, c3: 9 });

  const calSnap = await getAIContextSnapshot();
  eq('快照带上了性别', calSnap.sex, 'male');
  eq('快照按生日现算年龄', calSnap.ageYears, ageOn('1999-06-15', new Date()));
  eq('快照认出了皮褶指标', calSnap.caliper?.typeLabel, '皮褶原卷');
  eq('快照里皮褶估算的日期', calSnap.caliper?.date, '2026-10-13');
  near('快照里皮褶估算的值', calSnap.caliper?.bodyFatPct ?? null, 6.214, 0.01);
  const calCtx = formatAIStateCard(calSnap);
  check('状态卡里写明了这是估算值', calCtx.includes('皮褶估算体脂') && calCtx.includes('估算值'));

  const bmRun = await runTool('get_body_metrics', {});
  const bmJson = JSON.parse(bmRun.json) as {
    profile: { ageYears: number | null; sex: string | null };
    caliper: { bodyFatPct: number; sites: Record<string, number>; method: string } | null;
  };
  eq('get_body_metrics 带上年龄', bmJson.profile.ageYears, calSnap.ageYears);
  eq('get_body_metrics 带上性别', bmJson.profile.sex, '男');
  check('get_body_metrics 返回皮褶估算', bmJson.caliper !== null);
  eq('估算里三处读数都给了', Object.values(bmJson.caliper?.sites ?? {}).join(','), '5,8,9');
  check('估算里写明了公式来源', (bmJson.caliper?.method ?? '').includes('Jackson-Pollock'));

  // 关掉皮褶计算器（null）之后，快照和工具都不再给估算 —— 这是「不猜」的凭据
  await updateSettings({ caliperTypeId: null });
  const offSnap = await getAIContextSnapshot();
  eq('明确关掉后快照不再给皮褶估算', offSnap.caliper, null);
  const offRun = JSON.parse((await runTool('get_body_metrics', {})).json) as { caliper: unknown };
  eq('明确关掉后工具也不再给', offRun.caliper, null);
  await updateSettings({ birthday: null, sex: null, caliperTypeId: undefined });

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
  const toolMsgBefore = (await listAIMessages(th.id)).find((m) => (m.toolCalls?.length ?? 0) > 0);
  check('库里有带工具活动的消息可以拿来往返', toolMsgBefore !== undefined);
  const aiRoundTrip = await importBackup(backup2);
  check('带 AI 数据的备份可以原样导入回来', aiRoundTrip.ok, aiRoundTrip.reason);
  eq('往返后会话没多也没少', (await listAIThreads()).length, threadsBeforeTrip);
  eq('往返后消息也没多也没少', (await listAIMessages(th.id)).length, backup2.data.aiMessages.filter((m) => m.threadId === th.id && !m.deletedAt).length);
  // toolCalls 是加在消息上的字段、不是新表，所以它「自动」跟着备份走 ——
  // 这条断言就是那个「自动」的凭据：内容逐字节相等，不是只数了个条数
  const toolMsgAfter = (await listAIMessages(th.id)).find((m) => m.id === toolMsgBefore?.id);
  eq(
    '往返后工具活动一字不差',
    JSON.stringify(toolMsgAfter?.toolCalls),
    JSON.stringify(toolMsgBefore?.toolCalls),
  );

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

  // 自重容量走完整条链路：记一次今天的体重 + 一组引体，统计的原始容量
  // 应恰好多出 体重×次数；体重超过 10 天时统计里要带提醒，界面直接渲染它
  const bwMetricToday = await upsertBodyMetric(todayStr(), {
    weightKg: 82,
    bodyFatPct: null,
  });
  const bwStatsWeId = newId();
  const bwStatsSetId = newId();
  await db.sets.add({
    id: bwStatsSetId,
    workoutExerciseId: bwStatsWeId,
    sessionId: pastSessionId,
    exerciseId: seedId('pullup'),
    setIndex: 1,
    weightKg: 0,
    reps: 10,
    isWarmup: false,
    completedAt: Date.now(),
    createdAt: ghostT,
    updatedAt: ghostT,
    deletedAt: null,
  });
  const withBodyweight = await getTrainingStats(1);
  eq(
    '统计的原始容量含引体自重',
    withBodyweight.load.tonnage - withoutGhost.load.tonnage,
    820,
  );
  eq('体重是今天记的，不提醒', withBodyweight.bodyweightWarning, null);

  await db.bodyMetrics.update(bwMetricToday.id, {
    date: toDateStr(addDays(new Date(), -11)),
    updatedAt: ghostT,
  });
  const staleWeight = await getTrainingStats(1);
  check(
    '体重超过 10 天时统计带提醒',
    staleWeight.bodyweightWarning?.includes('11 天前记录的（82kg）') === true,
    `实际 ${staleWeight.bodyweightWarning}`,
  );

  await db.sets.update(bwStatsSetId, { deletedAt: ghostT, updatedAt: ghostT });
  await deleteBodyMetric(bwMetricToday.id);
  const restored = await getTrainingStats(1);
  eq('清理后统计回到原样', restored.load.setCount, withoutGhost.load.setCount);
  eq('清理后不再提醒', restored.bodyweightWarning, null);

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

  // ─────────────────────────────────────────────────────────
  // AI 助手：工具（只读 agent 的数据层）
  //
  // 这一段的核心是**复现并钉死 2026-10-13 那个 bug**：用户那天练了 8 组
  // 重量次数各不相同的硬拉，模型从摘要里读成了「8 组 140kg×3」。
  // 摘要是对的（它只能说「最重一组 140kg×3」），错在只能靠摘要回答。
  // 所以这里造出同一份数据，断言工具**逐组**给得出每组的数字。
  // 任何「取一组代表」的优化都会让这一段变红 —— 那是刻意的。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ AI 助手：工具');

  const activeLeft = await getActiveSession();
  if (activeLeft) await discardSession(activeLeft.id);

  // 用种子 id 找，不用中文名 —— 上面刚做过一轮改名测试
  const exNow = await listExercises(true);
  const dl = exNow.find((e) => e.id === seedId('deadlift'))!;
  const rdl = exNow.find((e) => e.id === seedId('romanian-dl'))!;
  eq('拿到的确实是硬拉', dl.name, '硬拉');

  const dlDay = await startSessionWithExercises([dl.id, rdl.id], '拉日');
  check('建起了 10-13 那次训练', dlDay !== null);
  const dlSession = dlDay!.session;
  const wedOf = async (exerciseId: ID) =>
    (await listWorkoutExercises(dlSession.id)).find((w) => w.exerciseId === exerciseId)!;
  const dlWe = await wedOf(dl.id);
  const rdlWe = await wedOf(rdl.id);

  // 逐组都不一样 —— 这正是「摘要说不清、只有逐组才说得清」的形状
  const dlPlan: [number, number][] = [
    [100, 5],
    [120, 3],
    [140, 3],
    [140, 2],
    [130, 4],
    [125, 6],
    [120, 8],
    [110, 10],
  ];
  // 热身组先加，组序才是用户实际做的顺序
  await addSet({
    workoutExerciseId: dlWe.id,
    sessionId: dlSession.id,
    exerciseId: dl.id,
    weightKg: 60,
    reps: 8,
    isWarmup: true,
  });
  for (const [weightKg, reps] of dlPlan) {
    await addSet({
      workoutExerciseId: dlWe.id,
      sessionId: dlSession.id,
      exerciseId: dl.id,
      weightKg,
      reps,
    });
  }
  const rdlPlan: [number, number][] = [
    [80, 8],
    [80, 8],
    [80, 6],
  ];
  for (const [weightKg, reps] of rdlPlan) {
    await addSet({
      workoutExerciseId: rdlWe.id,
      sessionId: dlSession.id,
      exerciseId: rdl.id,
      weightKg,
      reps,
    });
  }
  await finishSession(dlSession.id);

  // 时间戳回拨到 10-13：addSet / finishSession 用的都是 now()，
  // 而这一段要复现的正是「那一天」。两个动作都回拨，好测按动作过滤
  const t1013 = (h: number, m: number) => new Date(2026, 9, 13, h, m).getTime();
  await updateSession(dlSession.id, { startedAt: t1013(19, 0), endedAt: t1013(20, 30) });
  for (const id of [dlWe.id, rdlWe.id]) {
    for (const s of await listSetsByWorkoutExercise(id)) {
      await updateSet(s.id, { completedAt: t1013(20, 0) });
    }
  }

  // —— repo 层的逐组查询 ——
  const dayFrom = new Date(2026, 9, 13).getTime();
  const dayTo = new Date(2026, 9, 14).getTime();
  const logDay = await getWorkoutLogInRange(dayFrom, dayTo);
  eq('跨表 join 出那一天的一次训练', logDay.length, 1);
  eq('两个动作都在', logDay[0]?.exercises.length, 2);
  const logDl = await getWorkoutLogInRange(dayFrom, dayTo, dl.id);
  eq('带动作 id 时只剩硬拉', logDl[0]?.exercises.map((e) => e.name).join(','), '硬拉');
  eq('动作名取的是记录里的快照', logDl[0]?.exercises[0]?.name, '硬拉');
  eq('窗口外的组一组都不返回', (await getWorkoutLogInRange(dayFrom - 86_400_000, dayFrom)).length, 0);

  // —— get_workouts：那个 bug 的回归测试 ——
  const dayArgs = { from: '2026-10-13', to: '2026-10-13' };
  type SetOut = { no: number; weightKg: number; reps: number; isWarmup: boolean };
  type WorkoutsOut = {
    from: string;
    to: string;
    sessionCount: number;
    totalSetCount: number;
    sessions: { date: string; exercises: { id: string; name: string; sets: SetOut[] }[] }[];
  };

  const wkRes = await runTool('get_workouts', dayArgs);
  check('查训练的工具能跑通', wkRes.ok, wkRes.json.slice(0, 200));
  const dayOut = JSON.parse(wkRes.json) as WorkoutsOut;
  eq('回显了解析后的日期范围', `${dayOut.from}~${dayOut.to}`, '2026-10-13~2026-10-13');
  eq('窗口里就那一次训练', dayOut.sessionCount, 1);
  const dlOut = dayOut.sessions[0]?.exercises.find((e) => e.id === dl.id);
  check('返回里找得到硬拉', dlOut !== undefined);
  const working = (dlOut?.sets ?? []).filter((s) => !s.isWarmup);
  eq('8 组一组不少', working.length, 8);
  eq('逐组重量原样返回', working.map((s) => s.weightKg).join(','), '100,120,140,140,130,125,120,110');
  eq('逐组次数原样返回', working.map((s) => s.reps).join(','), '5,3,3,2,4,6,8,10');
  // 这一条就是那个 bug：8 组被读成「8 组都是 140×3」
  check(
    '不是一个「最重一组」填满 8 组（原始 bug 的回归）',
    !working.every((s) => s.weightKg === 140 && s.reps === 3),
    working.map((s) => `${s.weightKg}×${s.reps}`).join(' '),
  );
  eq('组序是用户实际做的顺序', (dlOut?.sets ?? []).map((s) => s.no).join(','), '1,2,3,4,5,6,7,8,9');
  eq('热身组默认带上，并且被标了出来', (dlOut?.sets ?? []).filter((s) => s.isWarmup).length, 1);

  const noWarm = await runTool('get_workouts', { ...dayArgs, includeWarmup: false });
  check('includeWarmup:false 时热身组被过滤掉', !noWarm.json.includes('"isWarmup":true'));
  eq(
    '过滤掉热身组后只剩 8 组',
    (JSON.parse(noWarm.json) as WorkoutsOut).sessions[0]?.exercises.find((e) => e.id === dl.id)?.sets
      .length,
    8,
  );

  const onlyDl = await runTool('get_workouts', { ...dayArgs, exercise: '硬拉' });
  check('按动作过滤时不带别的动作', !onlyDl.json.includes(rdl.id), onlyDl.json.slice(0, 200));
  check('回显了解析后的动作 id，模型不必再推一遍名字', onlyDl.json.includes(`"id":"${dl.id}"`));

  const otherDay = await runTool('get_workouts', { from: '2026-10-12', to: '2026-10-12' });
  eq('那天没练就是空的', (JSON.parse(otherDay.json) as WorkoutsOut).sessionCount, 0);

  // 状态卡与工具并排：同一份数据，卡里只说得出「最重一组」。
  // 这就是改动的全部理由，写成断言免得日后有人觉得卡里的数够用
  const summaryLine =
    formatAIStateCard({
      ...emptySnap,
      sessions: [
        {
          date: '2026-10-13',
          title: '拉日',
          exercises: [{ name: '硬拉', setCount: 8, topWeightKg: 140, topReps: 3 }],
        },
      ],
    })
      .split('\n')
      .find((l) => l.startsWith('10-13 ')) ?? '';
  check('状态卡里那句只说得出「最重一组」', summaryLine.includes('硬拉 8 组（最重一组 140kg×3）'), summaryLine);

  // —— get_exercise_history ——
  const histRes = await runTool('get_exercise_history', { exercise: '硬拉' });
  check('查动作历史能跑通', histRes.ok, histRes.json.slice(0, 200));
  const histDay = JSON.parse(
    (await runTool('get_exercise_history', { ...dayArgs, exercise: '硬拉' })).json,
  ) as {
    setsInRange: number;
    record: { maxWeightKg: number; maxWeightReps: number; bestE1RM: number; bestByReps: Record<string, number> };
  };
  eq('带日期时逐组只剩那天的（含一组热身）', histDay.setsInRange, 9);
  eq('PR 是最重的那一组', histDay.record.maxWeightKg, 140);
  eq('PR 那一组的次数', histDay.record.maxWeightReps, 3);
  eq('按次数细分的最佳重量里，3 次就是 140', histDay.record.bestByReps['3'], 140);
  eq('热身组不参与 PR（8 次的最佳是 120 不是 60）', histDay.record.bestByReps['8'], 120);
  check('估算 1RM 算得出来', histDay.record.bestE1RM > 140, String(histDay.record.bestE1RM));

  const histMissing = await runTool('get_exercise_history', {});
  check('缺必填参数时报错，不瞎查', !histMissing.ok && histMissing.json.includes('exercise'));

  // —— get_training_stats ——
  const statsDayRes = await runTool('get_training_stats', dayArgs);
  check('查训练量能跑通', statsDayRes.ok, statsDayRes.json.slice(0, 200));
  const stDay = JSON.parse(statsDayRes.json) as {
    days: number;
    sessionCount: number;
    totalSets: number;
    tonnageKg: number;
    byMuscle: { muscle: string; primarySets: number; sets: number }[];
    weeks: { weekStart: string; sessionCount: number; setCount: number }[];
  };
  eq('那一天就是一天', stDay.days, 1);
  // 库里还有别的日期落在 10-13 的已完成训练（更早的测试把一次训练的
  // startedAt 调到了「昨天」），所以这里跟库对账，而不是写死 1
  const completedOn1013 = (await listSessions()).filter(
    (s) => s.status === 'completed' && toDateStr(new Date(s.startedAt)) === '2026-10-13',
  ).length;
  eq('那一天算几次训练，与库里一致', stDay.sessionCount, completedOn1013);
  check('我造的那次被算进去了', completedOn1013 >= 1);
  eq('总组数是正式组，不含热身', stDay.totalSets, dlPlan.length + rdlPlan.length);
  eq(
    '容量 = Σ 重量 × 次数',
    stDay.tonnageKg,
    [...dlPlan, ...rdlPlan].reduce((n, [w, r]) => n + w * r, 0),
  );
  eq('硬拉的 8 组按主肌群算在背上', stDay.byMuscle.find((m) => m.muscle === '背')?.primarySets, 8);
  eq('罗马尼亚硬拉的 3 组按主肌群算在腿上', stDay.byMuscle.find((m) => m.muscle === '腿')?.primarySets, 3);
  // 兼练计权 0.5：硬拉会把腿带上、罗马尼亚硬拉会把背带上，所以加权组数**大于**
  // 主肌群组数。两个数都给，模型才不会把「练到了」说成「专门练了几组」
  check(
    '兼练的组按半组计入，所以加权组数比主肌群组数多',
    (stDay.byMuscle.find((m) => m.muscle === '背')?.sets ?? 0) > 8 &&
      (stDay.byMuscle.find((m) => m.muscle === '腿')?.sets ?? 0) > 3,
    JSON.stringify(stDay.byMuscle),
  );
  check('那一周至少记了这一次训练', (stDay.weeks[0]?.sessionCount ?? 0) >= 1);

  const stInRange = await getTrainingStatsInRange(new Date(2026, 9, 13), new Date(2026, 9, 14));
  eq('显式区间的训练次数与工具一致', stInRange.time.sessionCount, stDay.sessionCount);
  check(
    'sessionsByWeek 里有那一周',
    (stInRange.sessionsByWeek[stDay.weeks[0]!.weekStart] ?? 0) >= 1,
    JSON.stringify(stInRange.sessionsByWeek),
  );

  // —— get_body_metrics ——
  await upsertBodyMetric('2026-10-13', { weightKg: 68.4, bodyFatPct: 17.9 });
  const bmRes = await runTool('get_body_metrics', {});
  const bm = JSON.parse(bmRes.json) as {
    records: { date: string; weightKg: number | null }[];
    trend: { latestWeightKg: number | null };
  };
  check('体重记录里有刚写的那条', bm.records.some((r) => r.weightKg === 68.4), bmRes.json.slice(0, 200));
  check('趋势给出了最新体重', (bm.trend.latestWeightKg ?? 0) > 0);

  const bmRange = JSON.parse(
    (await runTool('get_body_metrics', { from: '2026-10-13', to: '2026-10-13' })).json,
  ) as { records: { date: string }[] };
  check('按日期过滤后只剩那天', bmRange.records.every((r) => r.date === '2026-10-13'));

  // —— get_measurements ——
  const mtRes = await runTool('get_measurements', {});
  const mt = JSON.parse(mtRes.json) as { types: { id: string; label: string }[] };
  check('不给指标名时先给清单', Array.isArray(mt.types) && mt.types.length > 0, mtRes.json.slice(0, 200));
  const firstType = mt.types[0]!;
  const mvRes = await runTool('get_measurements', { metric: firstType.id });
  check('带 id 就能拿到那一项的记录', mvRes.ok && Array.isArray(JSON.parse(mvRes.json).records), mvRes.json.slice(0, 200));
  const mvByName = await runTool('get_measurements', { metric: firstType.label });
  check('按名字也找得到同一个指标', mvByName.ok && JSON.parse(mvByName.json).type.id === firstType.id);
  const mvMiss = await runTool('get_measurements', { metric: '并不存在的指标' });
  check('指标名对不上时如实报失败，并提示怎么拿清单', !mvMiss.ok && mvMiss.json.includes('清单'));

  // —— get_goals ——
  const goalRes = await runTool('get_goals', {});
  check('查目标能跑通', goalRes.ok, goalRes.json.slice(0, 200));
  check('目标结果是一段合法 JSON', Array.isArray(JSON.parse(goalRes.json).goals));

  // —— 名字解析：精确优先，这是那个 bug 的另一半 ——
  const fakeEx = (id: string, name: string, nameEn?: string, isArchived = false) =>
    ({ id, name, nameEn, muscleGroup: 'back', isArchived }) as Exercise;
  const resolveId = (q: string, list: Exercise[]): string => {
    const r = resolveExercise(q, list);
    return r.ok ? r.exercise.id : `不唯一(${r.candidates.map((c) => c.id).join('+')})`;
  };

  const pool = [
    fakeEx('seed:deadlift', '硬拉', 'Conventional Deadlift'),
    fakeEx('seed:romanian-dl', '罗马尼亚硬拉', 'Romanian Deadlift'),
  ];
  eq('精确名字命中，不被子串抢走', resolveId('硬拉', pool), 'seed:deadlift');
  eq('罗马尼亚硬拉也是精确命中', resolveId('罗马尼亚硬拉', pool), 'seed:romanian-dl');
  eq('英文名也认', resolveId('Romanian Deadlift', pool), 'seed:romanian-dl');
  eq('英文名不分大小写', resolveId('romanian deadlift', pool), 'seed:romanian-dl');
  eq('id 直接命中', resolveId('seed:deadlift', pool), 'seed:deadlift');
  eq('名字两边的空格不算数', resolveId('  硬拉  ', pool), 'seed:deadlift');

  // 「硬拉」这个精确名字不存在时，子串会同时命中两个 —— 这时**绝不能猜**，
  // 猜错就是拿罗马尼亚硬拉的组去回答硬拉的问题
  const amb = resolveExercise('硬拉', [fakeEx('a', '传统硬拉'), fakeEx('b', '罗马尼亚硬拉')]);
  check('子串命中多个时不猜，把候选交回去', !amb.ok && amb.candidates.length === 2, JSON.stringify(amb));
  check('候选里带 id，模型能带着它重试', !amb.ok && amb.candidates.map((c) => c.id).join(',') === 'a,b');
  const noneHit = resolveExercise('并不存在的动作', pool);
  check('一个都没命中时指路 search_exercises', !noneHit.ok && noneHit.error.includes('search_exercises'));
  eq('空名字不当成通配', resolveExercise('   ', pool).ok, false);
  eq(
    '子串分支里优先未归档的动作',
    resolveId('划船', [fakeEx('arch', '老式划船', undefined, true), fakeEx('live', '杠铃划船')]),
    'live',
  );

  // 真库上的同一个形状：库里「硬拉」这个词同时属于两个动作
  const realAmb = resolveExercise('硬', exNow);
  check(
    '真动作库里「硬」确实是有歧义的（所以解析必须先精确后子串）',
    !realAmb.ok && realAmb.candidates.length >= 2,
    JSON.stringify(realAmb),
  );

  // —— 未知工具 / 坏参数：都要回一条能让模型自救的话，而不是断掉 ——
  const unknown = await runTool('drop_all_data', {});
  check('未知工具不执行，回一条带工具清单的错', !unknown.ok && unknown.json.includes('get_workouts'));

  const cutArgs = await runTool('get_workouts', null);
  check('参数被截断时报错而不是瞎猜', !cutArgs.ok && cutArgs.json.includes('JSON'));

  const badDate = await runTool('get_workouts', { from: '昨天' });
  check('日期写成人话时给出正确格式', !badDate.ok && badDate.json.includes('YYYY-MM-DD'), badDate.json);
  const impossibleDate = await runTool('get_workouts', { from: '2026-02-31' });
  check('不存在的日期不能被 Date 悄悄进位成 3 月 3 日', !impossibleDate.ok);
  const reversedRange = await runTool('get_workouts', { from: '2026-10-13', to: '2026-10-01' });
  check('起止颠倒时报错', !reversedRange.ok);

  const badMuscle = await runTool('search_exercises', { muscleGroup: '不存在的肌群' });
  check('乱填肌群时把可选值列出来', !badMuscle.ok && badMuscle.json.includes('back'));

  const searchEn = await runTool('search_exercises', { query: 'Deadlift' });
  const searchEnBody = JSON.parse(searchEn.json) as { exercises: { id: string; notes: unknown }[] };
  check('英文名搜得到硬拉', searchEnBody.exercises.some((e) => e.id === dl.id), searchEn.json.slice(0, 200));
  check('英文名连罗马尼亚硬拉一起搜得到', searchEnBody.exercises.some((e) => e.id === rdl.id));
  check(
    '结果里带上了动作定义的位置（问「怎么做」只有它答得了）',
    'notes' in (searchEnBody.exercises[0] ?? {}),
  );

  // —— 结果长度上限：绝不静默截断，也绝不给半截 JSON ——
  const longRes = encodeToolResult({
    sets: Array.from({ length: 400 }, (_, i) => ({ i, weightKg: 100, reps: 5, note: 'x'.repeat(30) })),
  });
  check('超长结果被压到上限内', longRes.length <= TOOL_RESULT_MAX_CHARS, `实际 ${longRes.length}`);
  const longBody = JSON.parse(longRes) as { truncated: boolean; note: string; sets: unknown[] };
  eq('超长时显式写了 truncated', longBody.truncated, true);
  check('截断后仍是完整可解析的 JSON', Array.isArray(longBody.sets) && longBody.sets.length > 0);
  check('说明里讲清了下一步怎么办', longBody.note.includes('缩小'));
  eq('不超长时原样输出', encodeToolResult({ a: 1 }), '{"a":1}');

  const noArrays = encodeToolResult({ text: 'y'.repeat(TOOL_RESULT_MAX_CHARS * 2) });
  check(
    '没有数组可丢时退回只给一句说明，仍然是合法 JSON',
    noArrays.length <= TOOL_RESULT_MAX_CHARS && JSON.parse(noArrays).truncated === true,
    `实际 ${noArrays.length}`,
  );

  // —— 权限边界：工具结果里不能出现模型配置与 API Key ——
  const toolJson = [wkRes, noWarm, onlyDl, otherDay, histRes, statsDayRes, bmRes, mtRes, mvRes, goalRes, searchEn]
    .map((r) => r.json)
    .join('\n');
  check('任何工具的结果里都没有 API Key', !toolJson.includes(secret) && !toolJson.includes('sk-'));
  check('工具结果里没有模型配置字段', !toolJson.includes('apiKey') && !toolJson.includes('baseUrl'));
  check(
    '工具的参数表里也没有让模型交 Key 的地方',
    !JSON.stringify(AI_TOOLS).toLowerCase().includes('apikey'),
  );
  // 读、写分两张表：写的那张必须每一个都走确认卡，所以这个划分要能精确断言
  eq('只读工具 8 个', AI_READ_TOOLS.length, 8);
  eq('写工具 17 个', AI_WRITE_TOOLS.length, 17);
  eq('发给模型的是两张表合起来', AI_TOOLS.length, AI_READ_TOOLS.length + AI_WRITE_TOOLS.length);
  check(
    'isWriteTool 认得出每一个写工具',
    AI_WRITE_TOOLS.every((t) => isWriteTool(t.name)),
    AI_WRITE_TOOLS.filter((t) => !isWriteTool(t.name)).map((t) => t.name).join(','),
  );
  check(
    'isWriteTool 不误伤读工具',
    AI_READ_TOOLS.every((t) => !isWriteTool(t.name)),
    AI_READ_TOOLS.filter((t) => isWriteTool(t.name)).map((t) => t.name).join(','),
  );
  // 工具名里出现这些词就是「模型能删数据」——这条断言是为了让将来加工具的人
  // 停下来想一想，而不是靠 code review 记住
  check(
    '没有任何工具的名字像删除',
    !AI_TOOLS.some((t) => /delete|remove|drop|purge|clear|reset/i.test(t.name)),
    AI_TOOLS.map((t) => t.name).filter((n) => /delete|remove|drop|purge|clear|reset/i.test(n)).join(','),
  );
  check(
    '写工具表里也没有模型配置的字段',
    !/apikey|baseurl|provider|model/i.test(JSON.stringify(AI_WRITE_TOOLS)),
  );

  // 写工具必须**只**经 prepareWrite 交出的闭包落地。直接调 runTool 不该能写
  const directWrite = await runTool('create_exercise', { name: '偷跑的动作', muscleGroup: 'chest', equipment: 'barbell' });
  check('写工具不能走 runTool 直接执行', !directWrite.ok && directWrite.json.includes('确认'), directWrite.json);
  check(
    'runTool 拒绝写工具时不会附带一份包含它的工具清单（自相矛盾）',
    !directWrite.json.includes('available'),
  );
  check(
    '被拒绝之后库里确实没有这个动作',
    !(await listExercises(true)).some((e) => e.name === '偷跑的动作'),
  );

  console.log('\n▸ AI 助手：补录训练（logWorkout）');

  // 补录最容易出的事故，是把过去的组挂到「正在进行」的那次训练上。
  // startSession 会复用进行中的训练，所以它做不了这件事 —— 这正是要另写一个函数的理由
  const liveLog = await startSession('正在进行');
  const liveBefore = (await getActiveSession())!;
  const sq = exNow.find((e) => e.id === seedId('squat'))!;

  const logged = await logWorkout({
    date: '2026-10-06',
    title: '补录的腿日',
    exercises: [
      {
        exerciseId: sq.id,
        sets: [
          { weightKg: 60, reps: 10, isWarmup: true },
          { weightKg: 100, reps: 5 },
          { weightKg: 100, reps: 5, rir: 2 },
        ],
      },
      { exerciseId: dl.id, sets: [{ weightKg: 120, reps: 3 }] },
    ],
  });
  eq('补录写进去 4 组', logged.setCount, 4);
  eq('补录写进去 2 个动作', logged.exerciseCount, 2);

  const back = await getSession(logged.sessionId);
  check('补录出来是一次已完成的训练', back?.status === 'completed', back?.status);
  eq('落在指定的那一天', toDateStr(new Date(back!.startedAt)), '2026-10-06');
  eq('开始与结束同一时刻（跨度为 0，不会污染平均时长）', back!.endedAt, back!.startedAt);
  eq('标题原样存下', back!.title, '补录的腿日');

  // 进行中那次一字未改 —— 这是这个函数最要紧的一条性质
  const liveAfter = (await getActiveSession())!;
  eq('进行中的训练还是那一次', liveAfter.id, liveLog.id);
  eq('进行中的训练没被结束', liveAfter.status, 'in_progress');
  eq('进行中的训练没被改动', liveAfter.updatedAt, liveBefore.updatedAt);

  const backWes = await listWorkoutExercises(logged.sessionId);
  eq('动作按传入顺序排', backWes.map((w) => w.order).join(','), '0,1');
  eq('动作名存了快照', backWes.map((w) => w.exerciseNameSnapshot).join(','), '杠铃深蹲,硬拉');
  eq(
    '第一组的序号从 1 开始',
    (await listSetsByWorkoutExercise(backWes[0]!.id)).map((s) => s.setIndex).join(','),
    '1,2,3',
  );
  eq(
    '第二个动作的组序也是从 1 起（不接着上一个动作数）',
    (await listSetsByWorkoutExercise(backWes[1]!.id)).map((s) => s.setIndex).join(','),
    '1',
  );

  // 逐组查回来的路径与「读」完全同一条 —— 补录写得对不等于是能被读对
  const loggedFrom = new Date(2026, 9, 6).getTime();
  const loggedTo = new Date(2026, 9, 7).getTime();
  const backLog = await getWorkoutLogInRange(loggedFrom, loggedTo);
  eq('按天查得到这次补录', backLog.length, 1);
  eq('查回来是两个动作', backLog[0]?.exercises.length, 2);
  const backSets = backLog[0]?.exercises.find((e) => e.name === '杠铃深蹲')?.sets ?? [];
  eq('逐组重量次数原样读回', backSets.map((s) => `${s.weightKg}×${s.reps}`).join(','), '60×10,100×5,100×5');
  eq('热身组被标了出来', backSets.filter((s) => s.isWarmup).length, 1);
  eq('RIR 原样读回', backSets.filter((s) => s.rir === 2).length, 1);
  eq('没给 RIR 的组是 null 而不是 0', backSets[0]?.rir, null);

  // 同一天补录两次 = 两次训练。合并会让「那天到底练了几次」再也说不清
  const second = await logWorkout({
    date: '2026-10-06',
    exercises: [{ exerciseId: sq.id, sets: [{ weightKg: 80, reps: 5 }] }],
  });
  check('同一天补录两次是两次训练', second.sessionId !== logged.sessionId);
  eq('那天变成两次', (await getWorkoutLogInRange(loggedFrom, loggedTo)).length, 2);

  // 事务：动作解析不出来时整次写入回滚，不留半截训练
  const sessionCountBefore = (await listSessions()).length;
  let threw = false;
  try {
    await logWorkout({
      date: '2026-10-05',
      exercises: [
        { exerciseId: sq.id, sets: [{ weightKg: 100, reps: 5 }] },
        { exerciseId: 'no-such-exercise', sets: [{ weightKg: 100, reps: 5 }] },
      ],
    });
  } catch {
    threw = true;
  }
  check('动作不存在时抛错', threw);
  eq('抛错时一条 session 都没落库（事务回滚）', (await listSessions()).length, sessionCountBefore);

  await discardSession(liveLog.id);

  // ─────────────────────────────────────────────────────────
  // AI 助手：写操作（prepareWrite）
  //
  // 这一段钉的是**那一层闸本身**，不是七个工具各写一遍能不能存进去：
  //  1. 参数不合法 → 不弹卡，直接把错误回给模型（一次没必要的确认
  //     会训练用户闭眼点「确认」）
  //  2. 弹卡之前库里一个字节都不许变 —— 每处 confirm 都跟着一条计数断言
  //  3. apply 之后逐字段回读，特别是**没让改的字段一个都没被顺手改掉**
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ AI 助手：写操作（先弹卡，点了才写）');

  type Prep = Awaited<ReturnType<typeof prepareWrite>>;
  const asConfirm = (r: Prep) => {
    if (r.kind !== 'confirm') throw new Error(`期待确认卡，实际直接回了模型：${r.result.json}`);
    return r.intent;
  };
  const asPlain = (r: Prep) => {
    if (r.kind !== 'plain') throw new Error('期待直接回给模型，实际却弹了确认卡');
    return { ok: r.result.ok, body: JSON.parse(r.result.json) as Record<string, unknown> };
  };
  /**
   * 八张表各有多少行。写工具的每一条断言都拿它做「有没有动过」的凭据。
   *
   * **sets 和 workoutExercises 必须在里面**：`append_to_session` 写的正是这两张表，
   * 而其余写工具一张都不碰它们。少了这两个计数，「弹卡这一刻库里一个字节都没变」
   * 对追加类写操作就是一句空话 —— 它数的那五张表本来就不会变。
   * **measureTypes 同理**：`create_measure_type` / `update_measure_type` 只碰指标定义表；
   * aiMemories 是 `save_memory` 唯一会写的表。
   */
  const libCounts = async () =>
    [
      (await listExercises(true)).length,
      (await listSessions()).length,
      (await listBodyMetrics()).length,
      (await listMeasures()).length,
      (await listGoals(true)).length,
      await db.sets.count(),
      await db.workoutExercises.count(),
      (await listMeasureTypes(true)).length,
      (await listAIMemories()).length,
    ].join('/');
  const cardRow = (rows: { label: string; value: string; from?: string }[], label: string) =>
    rows.find((r) => r.label === label);

  const pwSquat = sq;
  const pwPullup = exNow.find((e) => e.id === seedId('pullup'))!;
  const plank = exNow.find((e) => e.id === seedId('plank'))!;
  eq('四个记录方式各有现成的动作可测', [pwSquat.metricType, pwPullup.metricType, plank.metricType].join(','), 'weight_reps,reps_only,time');

  // —— create_exercise ——
  const countsA = await libCounts();
  const noName = asPlain(await prepareWrite('create_exercise', { muscleGroup: 'legs', equipment: 'dumbbell' }));
  check('缺名字时不弹卡，把错误回给模型', !noName.ok && String(noName.body['error']).includes('name'));
  const longName = asPlain(await prepareWrite('create_exercise', { name: 'X'.repeat(31), muscleGroup: 'legs', equipment: 'dumbbell' }));
  check('名字过长时回一条能自救的错', !longName.ok && String(longName.body['error']).includes('30'));
  const badGroup = asPlain(await prepareWrite('create_exercise', { name: '随便', muscleGroup: '胸大肌', equipment: 'barbell' }));
  check('乱填肌群时把可选值列出来', !badGroup.ok && String(badGroup.body['error']).includes('chest'));
  const dupName = asPlain(await prepareWrite('create_exercise', { name: '硬拉', muscleGroup: 'back', equipment: 'barbell' }));
  check('同名动作不弹卡，直接告诉模型已经有了', !dupName.ok);
  check(
    '回的是已有动作的 id，模型能用 update_exercise 去改它',
    JSON.stringify(dupName.body).includes(seedId('deadlift')),
    JSON.stringify(dupName.body).slice(0, 200),
  );
  eq('四条 reject 之后动作库一行没变', await libCounts(), countsA);

  const newIntent = asConfirm(
    await prepareWrite('create_exercise', {
      name: '保加利亚分腿蹲',
      muscleGroup: 'legs',
      equipment: 'dumbbell',
      secondaryMuscles: ['glutes', 'legs', 'cardio'],
      notes: '后脚搭在凳子上',
    }),
  );
  eq('卡标题', newIntent.title, '新增动作');
  eq('卡上逐项列清了', newIntent.rows.map((r) => r.label).join(','), '名称,主要肌群,器材,记录方式,兼练,备注');
  eq('器材写的是中文', cardRow(newIntent.rows, '器材')?.value, '哑铃');
  eq(
    '兼练去掉了主肌群、也去了重',
    cardRow(newIntent.rows, '兼练')?.value,
    '臀、有氧',
  );
  eq('哑铃动作默认按重量×次数记', cardRow(newIntent.rows, '记录方式')?.value, '重量 × 次数');
  eq('弹卡这一刻库里仍然一个字节都没变', await libCounts(), countsA);

  const wroteEx = await newIntent.apply();
  check('点了确认之后才真的写入', wroteEx.ok !== false);
  const bulgarian = (await listExercises(true)).find((e) => e.name === '保加利亚分腿蹲');
  check('动作库里出现了它', bulgarian !== undefined);
  eq('只多了一个，没有重复建', (await listExercises(true)).filter((e) => e.name === '保加利亚分腿蹲').length, 1);
  const exCountAfterCreate = (await listExercises(true)).length;
  eq('不是种子动作（种子不可删）', bulgarian?.isSeed, false);
  eq('没被顺手归档', bulgarian?.isArchived, false);
  eq('主肌群落的腿', bulgarian?.muscleGroup, 'legs');
  eq('兼练落成了两个', bulgarian?.secondaryMuscles?.join(','), 'glutes,cardio');
  eq('备注落库了（不是 notes / note 串了）', bulgarian?.notes, '后脚搭在凳子上');

  // 自重动作不给 metricType 时应当落到 reps_only —— 让模型少填一个字段
  const bwIntent = asConfirm(
    await prepareWrite('create_exercise', { name: '保加利亚分腿蹲（自重）', muscleGroup: 'legs', equipment: 'bodyweight' }),
  );
  eq('自重动作默认只记次数', cardRow(bwIntent.rows, '记录方式')?.value, '仅次数');

  // —— update_exercise ——
  const bulId = bulgarian!.id;
  const beforeUpd = (await listExercises(true)).find((e) => e.id === bulId)!;
  const missEx = asPlain(await prepareWrite('update_exercise', { exercise: '并不存在的动作', notes: 'x' }));
  check('动作名对不上时不弹卡', !missEx.ok && String(missEx.body['error']).includes('search_exercises'));
  const noField = asPlain(await prepareWrite('update_exercise', { exercise: '保加利亚分腿蹲' }));
  check('一个可改字段都没给时不弹卡', !noField.ok && String(noField.body['error']).includes('没有要改的字段'));
  const clash = asPlain(await prepareWrite('update_exercise', { exercise: '保加利亚分腿蹲', name: '硬拉' }));
  check('改成别的动作的名字时拒绝', !clash.ok && String(clash.body['error']).includes('硬拉'));
  eq('三条 reject 之后动作库一行没变', (await listExercises(true)).length, exCountAfterCreate);

  const updIntent = asConfirm(
    await prepareWrite('update_exercise', {
      exercise: '保加利亚分腿蹲',
      equipment: 'machine',
      metricType: 'time',
      notes: '',
    }),
  );
  eq('改器材显示成「旧 → 新」', `${cardRow(updIntent.rows, '器材')?.from}→${cardRow(updIntent.rows, '器材')?.value}`, '哑铃→固定器械');
  eq('清空备注也显示出来', cardRow(updIntent.rows, '备注')?.value, '清空');
  check('表里没有的字段被忽略，而且明说了', (updIntent.warning ?? '').includes('metricType'), updIntent.warning);

  const wroteUpd = await updIntent.apply();
  const afterUpd = (await listExercises(true)).find((e) => e.id === bulId)!;
  eq('器材确实改了', afterUpd.equipment, 'machine');
  eq('备注确实清了', afterUpd.notes, undefined);
  // 这三条是「白名单 patch」的凭据：一个被忽略的字段要是透传下去，
  // metricType 变成 time 会让这个动作以后再也记不了重量
  eq('被忽略的 metricType 一个字都没动', afterUpd.metricType, beforeUpd.metricType);
  eq('isSeed 没被动', afterUpd.isSeed, beforeUpd.isSeed);
  eq('deletedAt 没被动', afterUpd.deletedAt ?? null, beforeUpd.deletedAt ?? null);
  check('工具结果里也回了被忽略的字段', JSON.stringify(wroteUpd.payload).includes('metricType'), JSON.stringify(wroteUpd.payload).slice(0, 200));

  const archIntent = asConfirm(await prepareWrite('update_exercise', { exercise: '保加利亚分腿蹲', archived: true }));
  eq('归档在卡上明说了历史记录会保留', cardRow(archIntent.rows, '归档')?.value, '归档（历史记录保留，可随时取消）');
  await archIntent.apply();
  const archived = (await listExercises(true)).find((e) => e.id === bulId)!;
  eq('归档了', archived.isArchived, true);
  eq('归档不是删除', archived.deletedAt ?? null, null);

  // —— log_workout ——
  const pwLogDay = '2026-10-08';
  const liveLog2 = await startSession('正在练');
  const liveLog2Id = liveLog2.id;
  const liveLog2At = (await getActiveSession())!.updatedAt;

  const futDate = asPlain(
    await prepareWrite('log_workout', { date: '2099-01-01', exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }] }),
  );
  check('未来日期不弹卡（补录不是排计划）', !futDate.ok && String(futDate.body['error']).includes('将来'));
  const ambEx = asPlain(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '硬', sets: [{ weightKg: 100, reps: 5 }] }] }),
  );
  check('动作名有歧义时不猜，把候选交回去', !ambEx.ok && Array.isArray(ambEx.body['candidates']));
  const noReps = asPlain(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100 }] }] }),
  );
  check('重量次数动作缺次数时拒绝', !noReps.ok && String(noReps.body['error']).includes('reps'));
  const noWeight = asPlain(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '杠铃深蹲', sets: [{ reps: 5 }] }] }),
  );
  check('重量次数动作缺重量时拒绝（不含糊默认 0）', !noWeight.ok && String(noWeight.body['error']).includes('weightKg'));
  // 用户口述的字段被静默丢掉，是本轮最该防的事故 —— 引体向上记不了重量，就得说
  const weightedPullup = asPlain(
    await prepareWrite('log_workout', {
      date: pwLogDay,
      exercises: [{ exercise: '引体向上', sets: [{ weightKg: 20, reps: 8 }] }],
    }),
  );
  check('往「仅次数」的动作里写重量时拒绝，而不是悄悄存成 0', !weightedPullup.ok && String(weightedPullup.body['error']).includes('负重'));
  const timedSquat = asPlain(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5, durationSec: 60 }] }] }),
  );
  check('往重量次数动作里写时间时拒绝', !timedSquat.ok && String(timedSquat.body['error']).includes('时间'));
  const noDuration = asPlain(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '平板支撑', sets: [{}] }] }),
  );
  check('仅时间动作缺秒数时拒绝', !noDuration.ok && String(noDuration.body['error']).includes('durationSec'));
  const emptySets = asPlain(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '杠铃深蹲', sets: [] }] }),
  );
  check('一组都没有时拒绝', !emptySets.ok);
  // countsA 是这一段开始时的行数，中间 startSession 建了一条「正在练」
  eq('一串 reject 之后训练记录一列没变（多的那条是进行中的）', (await listSessions()).length, Number(countsA.split('/')[1]) + 1);

  const logIntent = asConfirm(
    await prepareWrite('log_workout', {
      date: pwLogDay,
      title: '补的拉日',
      exercises: [
        {
          exercise: '杠铃深蹲',
          sets: [
            { weightKg: 60, reps: 10, isWarmup: true },
            { weightKg: 100, reps: 5 },
            { weightKg: 100, reps: 5, rir: 2 },
          ],
        },
        { exercise: '引体向上', sets: [{ reps: 8 }, { weightKg: 0, reps: 6 }] },
      ],
    }),
  );
  // 上一轮那个 bug 就是「把几组压成一行」造成的。卡上必须逐组
  eq(
    '杠铃深蹲那三组逐组上卡',
    cardRow(logIntent.rows, '杠铃深蹲')?.value,
    '60kg × 10 次（热身）、100kg × 5 次、100kg × 5 次',
  );
  eq('引体向上不写 0kg', cardRow(logIntent.rows, '引体向上')?.value, '8 次、6 次');
  eq('卡上给了合计', cardRow(logIntent.rows, '合计')?.value, '2 个动作 · 5 组');
  eq('标题也上卡', cardRow(logIntent.rows, '标题')?.value, '补的拉日');
  eq('弹卡这一刻确实还没写', (await listSessions()).length, Number(countsA.split('/')[1]) + 1);

  const wroteLog = await logIntent.apply();
  check('确认之后写进去了', wroteLog.ok !== false);
  const loggedDay = await getWorkoutLogInRange(new Date(2026, 9, 8).getTime(), new Date(2026, 9, 9).getTime());
  eq('那天多了一次训练', loggedDay.length, 1);
  eq('查回来是两个动作', loggedDay[0]?.exercises.length, 2);
  const backSquat = loggedDay[0]?.exercises.find((e) => e.name === '杠铃深蹲')?.sets ?? [];
  eq(
    '逐组数字与模型给的一字不差',
    backSquat.map((s) => `${s.weightKg}×${s.reps}`).join(','),
    '60×10,100×5,100×5',
  );
  eq('热身标记留着', backSquat.filter((s) => s.isWarmup).length, 1);
  eq('RIR 留着', backSquat.filter((s) => s.rir === 2).length, 1);
  const backPull = loggedDay[0]?.exercises.find((e) => e.name === '引体向上')?.sets ?? [];
  eq('仅次数动作存成 0kg 而不是空', backPull.map((s) => s.weightKg).join(','), '0,0');

  // 补录绝不能挂到「正在进行」的那次训练上 —— 这是新写 logWorkout 的唯一理由
  const liveLog2After = (await getActiveSession())!;
  eq('进行中的训练还是同一条', liveLog2After.id, liveLog2Id);
  eq('它的状态没被碰', liveLog2After.status, 'in_progress');
  eq('它的 updatedAt 也没被碰', liveLog2After.updatedAt, liveLog2At);
  eq('补录建的是另一条', loggedDay[0]?.sessionId === liveLog2Id ? 'same' : 'other', 'other');

  // 那天已经有训练 → 不拦，但卡上必须说清是**新的一次**
  const againIntent = asConfirm(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 90, reps: 5 }] }] }),
  );
  check('那天已有训练时卡上给出警告', (againIntent.warning ?? '').includes('新的一次'), againIntent.warning);
  await againIntent.apply();
  eq('确实变成了两次，没有并进上一次', (await getWorkoutLogInRange(new Date(2026, 9, 8).getTime(), new Date(2026, 9, 9).getTime())).length, 2);

  // 仅时间动作走一遍
  const plankIntent = asConfirm(
    await prepareWrite('log_workout', { date: pwLogDay, exercises: [{ exercise: '平板支撑', sets: [{ durationSec: 60 }, { durationSec: 45 }] }] }),
  );
  eq('仅时间动作按秒上卡', cardRow(plankIntent.rows, '平板支撑')?.value, '60 秒、45 秒');
  await plankIntent.apply();
  const plankBack = (await getWorkoutLogInRange(new Date(2026, 9, 8).getTime(), new Date(2026, 9, 9).getTime()))
    .flatMap((s) => s.exercises)
    .find((e) => e.name === '平板支撑')?.sets ?? [];
  eq('秒数原样读回', plankBack.map((s) => s.durationSec).join(','), '60,45');

  await discardSession(liveLog2.id);

  // —— append_to_session ——
  //
  // 用户真机上的原话：「把一组杠铃深蹲跳补录并合并到 9 月 26 日的某次训练中，
  // 然而它**只能新建一次训练**」。上面那几次补录在 10-08 造出了**三次同一天**的
  // 训练，而且开始时间全是中午、一模一样 —— 正好就是那天真实的形态。这一段钉四件事：
  //   1. 一天多次而不给 which → 不许猜，把当天每一次连 which 带 sessionId 交回去
  //   2. **读端和写端必须数出同一个编号**：从 get_workouts 拿 which、再用它追加，
  //      要落到模型以为的那一次上（两边都从完整会话表算，就是为了这个）
  //   3. 追加**不多出训练**：那天还是三次，只是某一次里多了一组
  //   4. 逐组校验与 log_workout 是同一套
  const apwDay = pwLogDay;
  const apwDayList = (await listSessions()).filter(
    (s) => toDateStr(new Date(s.startedAt)) === apwDay,
  );
  eq('同一天正好有三次训练（下面全靠这个前提）', apwDayList.length, 3);

  type ApBrief = {
    which: number;
    sessionId: string;
    label: string;
    startTime?: string;
    exerciseCount: number;
    setCount: number;
  };
  const apAmb = asPlain(
    await prepareWrite('append_to_session', {
      session: apwDay,
      exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }],
    }),
  );
  check('一天三次而只给日期时不弹卡', !apAmb.ok);
  check('明说要给 which', String(apAmb.body['error']).includes('which'), String(apAmb.body['error']));
  const apBriefs = (apAmb.body['sameDay'] ?? []) as ApBrief[];
  eq('把当天每一次都列了出来', apBriefs.length, 3);
  eq('which 从 1 数到 3，一个不多一个不少', apBriefs.map((b) => b.which).join(','), '1,2,3');
  eq(
    '列的就是那天那三次',
    apBriefs.map((b) => b.sessionId).sort().join(','),
    apwDayList.map((s) => s.id).sort().join(','),
  );
  check(
    '每一次都带着 sessionId —— 模型下一轮才指认得出来',
    apBriefs.every((b) => typeof b.sessionId === 'string' && b.sessionId.length > 0),
  );
  check(
    '还报了几个动作几组，好让模型核对自己认的是不是那一次',
    apBriefs.every((b) => b.exerciseCount > 0 && b.setCount > 0),
  );
  check(
    '这些都是补录出来的训练，不许编造钟点',
    apBriefs.every((b) => b.startTime === undefined),
    apBriefs.map((b) => b.startTime).join(','),
  );

  const apWhich9 = asPlain(
    await prepareWrite('append_to_session', {
      session: apwDay,
      which: 9,
      exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }],
    }),
  );
  check('which 超出当天次数时拒绝', !apWhich9.ok && String(apWhich9.body['error']).includes('9'));
  check('并且照样把当天清单交回去', Array.isArray(apWhich9.body['sameDay']));

  const apWhichBad = asPlain(
    await prepareWrite('append_to_session', {
      session: apwDay,
      which: '第二次',
      exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }],
    }),
  );
  check('which 不是数字时拒绝', !apWhichBad.ok && String(apWhichBad.body['error']).includes('which'));

  const apBadTarget = asPlain(
    await prepareWrite('append_to_session', {
      session: '上次那趟',
      exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }],
    }),
  );
  check(
    '既不是 id 也不是日期时不猜，让模型先去看那天有哪几次',
    !apBadTarget.ok && String(apBadTarget.body['error']).includes('get_workouts'),
  );

  const apEmptyDay = asPlain(
    await prepareWrite('append_to_session', {
      session: '2026-10-09',
      exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }],
    }),
  );
  check(
    '那天没有训练时指路 log_workout',
    !apEmptyDay.ok && String(apEmptyDay.body['error']).includes('log_workout'),
  );

  const apNoSets = asPlain(
    await prepareWrite('append_to_session', { session: apwDay, which: 1, exercises: [] }),
  );
  check('空 exercises 拒绝（与 log_workout 同一段校验）', !apNoSets.ok);
  const apBadSet = asPlain(
    await prepareWrite('append_to_session', {
      session: apwDay,
      which: 1,
      exercises: [{ exercise: '引体向上', sets: [{ weightKg: 20, reps: 8 }] }],
    }),
  );
  check(
    '逐组校验也是同一套：引体向上不能记重量',
    !apBadSet.ok && String(apBadSet.body['error']).includes('负重'),
  );

  const apLive = await startSession('正在练的');
  const apInProgress = asPlain(
    await prepareWrite('append_to_session', {
      session: apLive.id,
      exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }],
    }),
  );
  check(
    '往正在进行的训练里追加时拒绝（那是记录界面的事）',
    !apInProgress.ok && String(apInProgress.body['error']).includes('进行中'),
  );

  const apDiscarded = asPlain(
    await prepareWrite('append_to_session', {
      session: liveLog2Id,
      exercises: [{ exercise: '杠铃深蹲', sets: [{ weightKg: 100, reps: 5 }] }],
    }),
  );
  check(
    '往已丢弃的训练里追加时拒绝',
    !apDiscarded.ok && String(apDiscarded.body['error']).includes('丢弃'),
  );

  // 读端和写端数出来的必须是同一个编号。这一条就是整个改动的落点：
  // 从 get_workouts 拿 which，再用它去追加，必须落到模型以为的那一次上
  const apGw = JSON.parse((await runTool('get_workouts', { from: apwDay, to: apwDay })).json) as {
    sessions: { sessionId: string; which: number; label: string }[];
  };
  const apTargetBrief = apGw.sessions.find((s) => s.sessionId === loggedDay[0]!.sessionId);
  check(
    'get_workouts 里认得出「补的拉日」那一次，也带着 which',
    apTargetBrief !== undefined && apTargetBrief.which >= 1,
    JSON.stringify(apGw.sessions.map((s) => `${s.which}:${s.sessionId}`)),
  );
  const apWhich = apTargetBrief?.which ?? 1;
  const apTargetId = loggedDay[0]!.sessionId;
  const apTargetRowBefore = JSON.stringify(await getSession(apTargetId));

  const apCounts = await libCounts();
  const apIntent = asConfirm(
    await prepareWrite('append_to_session', {
      session: apwDay,
      which: apWhich,
      exercises: [
        // 这次训练里已经有杠铃深蹲（3 组）→ 并进去
        { exercise: '杠铃深蹲', sets: [{ weightKg: 110, reps: 3 }] },
        // 这次训练里没有平板支撑（那天另一次里有，这一次里没有）→ 新增动作
        { exercise: '平板支撑', sets: [{ durationSec: 90 }] },
      ],
    }),
  );
  check('卡标题点名是第几次', apIntent.title.includes(`第 ${apWhich} 次`), apIntent.title);
  check(
    '卡上先摆出目标那一次让用户核对',
    (cardRow(apIntent.rows, '目标')?.value ?? '').includes(apTargetBrief?.label ?? '不存在的标签'),
    cardRow(apIntent.rows, '目标')?.value,
  );
  eq('那次训练已有的规模也摆出来', cardRow(apIntent.rows, '已有')?.value, '2 个动作 · 5 组');
  eq(
    '合并的那一条说清是接在已有的 3 组后面',
    cardRow(apIntent.rows, '杠铃深蹲（接在已有的 3 组后面）')?.value,
    '110kg × 3 次',
  );
  eq(
    '新增的那一条说清这次训练里还没有',
    cardRow(apIntent.rows, '平板支撑（这次训练里还没有，新增动作）')?.value,
    '90 秒',
  );
  eq('卡上给了合计', cardRow(apIntent.rows, '合计')?.value, '2 个动作 · 2 组');
  check('当天有三次时卡上提醒是往第几次里加', (apIntent.warning ?? '').includes(`第 ${apWhich} 次`), apIntent.warning);
  check('并且明说不会多出一次训练', (apIntent.warning ?? '').includes('不会**多出'), apIntent.warning);
  eq('弹卡这一刻库里一个字节都没变（七张表全算上）', await libCounts(), apCounts);

  const apWrote = await apIntent.apply();
  check('确认之后才真的写入', apWrote.ok !== false);
  eq('回读说清写了几组', apWrote.payload['addedSets'], 2);
  eq('回读区分了合并与新增', `${apWrote.payload['mergedExercises']}/${apWrote.payload['addedExercises']}`, '1/1');
  eq('回读的日期是这次训练那一天', apWrote.payload['date'], apwDay);
  eq('回读的 which 与卡上一致', apWrote.payload['which'], apWhich);
  eq('回读里说清没有新建训练', apWrote.payload['note'], '已经并进那次训练，没有新建训练');

  const apCountsAfter = (await libCounts()).split('/').map(Number);
  const apwCountsBefore = apCounts.split('/').map(Number);
  eq(
    '只多了 2 组和 1 个动作块，会话一行都没多（没新建训练）',
    apCountsAfter.map((n, i) => n - (apwCountsBefore[i] ?? 0)).join(','),
    '0,0,0,0,0,2,1,0,0',
  );

  const apwDayAfter = await getWorkoutLogInRange(
    fromDateStr(apwDay).getTime(),
    addDays(fromDateStr(apwDay), 1).getTime(),
  );
  eq('那天**还是三次**训练', apwDayAfter.length, 3);
  const apTargetAfter = apwDayAfter.find((s) => s.sessionId === apTargetId);
  check('目标那一次还在，没被替换掉', apTargetAfter !== undefined);
  eq('它按开始时刻算还是同一天', apTargetAfter?.date, apwDay);

  const apSquatAfter = apTargetAfter?.exercises.find((e) => e.name === '杠铃深蹲')?.sets ?? [];
  eq('深蹲从 3 组变成 4 组', apSquatAfter.length, 4);
  eq('新补的那一组排在最后', `${apSquatAfter[3]?.weightKg}×${apSquatAfter[3]?.reps}`, '110×3');
  eq('序号接着数，没有重号', apSquatAfter[3]?.setIndex, 4);
  eq(
    '原来那三组一字未改',
    apSquatAfter.slice(0, 3).map((s) => `${s.weightKg}×${s.reps}`).join(','),
    '60×10,100×5,100×5',
  );
  const apPlankAfter = apTargetAfter?.exercises.find((e) => e.name === '平板支撑')?.sets ?? [];
  eq('新动作并进了同一次训练', apPlankAfter.map((s) => s.durationSec).join(','), '90');
  eq('这次训练的动作数从 2 变成 3', apTargetAfter?.exercises.length, 3);

  const apOthers = apBriefs.filter((b) => b.sessionId !== apTargetId);
  const apOthersNow = await Promise.all(
    apOthers.map(async (b) => `${b.sessionId}:${(await listSetsBySession(b.sessionId)).length}`),
  );
  eq(
    '另外两次训练一组都没被动',
    apOthersNow.join(','),
    apOthers.map((b) => `${b.sessionId}:${b.setCount}`).join(','),
  );
  eq('目标那次训练的行本身也没被改', JSON.stringify(await getSession(apTargetId)), apTargetRowBefore);

  await discardSession(apLive.id);

  // —— upsert_body_metric ——
  const bodyDay = '2026-10-07';
  await upsertBodyMetric(bodyDay, { weightKg: 70, bodyFatPct: 15 });
  const bodyCount = (await listBodyMetrics()).length;
  const futBody = asPlain(await prepareWrite('upsert_body_metric', { date: '2099-01-01', weightKg: 70 }));
  check('未来的身体数据不弹卡', !futBody.ok);
  const nothingBody = asPlain(await prepareWrite('upsert_body_metric', { date: bodyDay }));
  check('一项都没给时不弹卡', !nothingBody.ok);
  const fatBody = asPlain(await prepareWrite('upsert_body_metric', { date: bodyDay, weightKg: 500 }));
  check('体重越界时把范围说出来', !fatBody.ok && String(fatBody.body['error']).includes('400'));

  const bmIntent = asConfirm(await prepareWrite('upsert_body_metric', { date: bodyDay, weightKg: 70.8 }));
  eq('卡上显示旧值', cardRow(bmIntent.rows, '体重')?.from, '70 kg');
  eq('卡上显示新值', cardRow(bmIntent.rows, '体重')?.value, '70.8 kg');
  check('卡上说明这一天原本就有一条', (bmIntent.warning ?? '').includes('已经有一条'), bmIntent.warning);
  eq('没提到的体脂也被明说保持原值', bmIntent.note ?? '', '保持原值：体脂率 15%');
  await bmIntent.apply();
  const bmAfter = await getBodyMetricByDate(bodyDay);
  eq('体重改了', bmAfter?.weightKg, 70.8);
  // 静默丢数据的那条路径：patch 里显式带 bodyFatPct: undefined 会把已有的抹掉
  eq('没提到的体脂一个数都没丢', bmAfter?.bodyFatPct, 15);
  eq('一天仍然只有一条', (await listBodyMetrics()).length, bodyCount);

  const noteIntent = asConfirm(await prepareWrite('upsert_body_metric', { date: bodyDay, note: '早上空腹' }));
  await noteIntent.apply();
  const bmNote = await getBodyMetricByDate(bodyDay);
  eq('只给备注时体重也保住', bmNote?.weightKg, 70.8);
  eq('只给备注时体脂也保住', bmNote?.bodyFatPct, 15);
  eq('备注写上了', bmNote?.note, '早上空腹');

  // —— upsert_measure ——
  const bpId = seedId('bp');
  const mvDay = '2026-10-07';
  await upsertMeasure(mvDay, bpId, { systolic: 120, diastolic: 80 });
  const mvCount = (await listMeasures()).length;
  const noMetric = asPlain(await prepareWrite('upsert_measure', { date: mvDay, values: [{ component: '收缩压', value: 118 }] }));
  check('没给指标名时不弹卡', !noMetric.ok);
  const unknownMetric = asPlain(
    await prepareWrite('upsert_measure', { date: mvDay, metric: '并不存在的指标', values: [{ component: 'x', value: 1 }] }),
  );
  check('指标不存在时不新建指标，让用户去指标页加', !unknownMetric.ok && String(unknownMetric.body['error']).includes('先'));
  const unknownComp = asPlain(
    await prepareWrite('upsert_measure', { date: mvDay, metric: '血压', values: [{ component: '心率', value: 60 }] }),
  );
  check('分项对不上时把合法分项列出来', !unknownComp.ok && JSON.stringify(unknownComp.body).includes('systolic'));
  const dupComp = asPlain(
    await prepareWrite('upsert_measure', { date: mvDay, metric: '血压', values: [{ component: '收缩压', value: 118 }, { component: 'systolic', value: 119 }] }),
  );
  check('同一个分项给了两次时拒绝（说不清要哪个）', !dupComp.ok);
  const wipeAll = asPlain(
    await prepareWrite('upsert_measure', { date: mvDay, metric: '血压', values: [{ component: '收缩压', value: null }, { component: '舒张压', value: null }] }),
  );
  check('合并结果为空时拒绝 —— 那条路在 repo 里是软删除', !wipeAll.ok);

  const bpIntent = asConfirm(
    await prepareWrite('upsert_measure', { date: mvDay, metric: '血压', values: [{ component: '收缩压', value: 118 }] }),
  );
  eq('改的那项显示旧→新', `${cardRow(bpIntent.rows, '收缩压')?.from}→${cardRow(bpIntent.rows, '收缩压')?.value}`, '120mmHg→118mmHg');
  eq('没改的那项也列出来', cardRow(bpIntent.rows, '舒张压')?.value, '80mmHg');
  eq('弹卡这一刻还没写', (await listMeasures()).length, mvCount);
  await bpIntent.apply();
  const bpAfter = (await listMeasuresByType(bpId)).find((m) => m.date === mvDay);
  eq('改的那项写进去了', bpAfter?.values['systolic'], 118);
  eq('没提到的分项保持原值', bpAfter?.values['diastolic'], 80);
  eq('一天仍然只有一条', (await listMeasuresByType(bpId)).length, 1);

  // 单值指标：模型在 get_measurements 里只见过 label，分项名会写「value」
  const waistIntent = asConfirm(
    await prepareWrite('upsert_measure', { date: mvDay, metric: '腰围', values: [{ component: 'value', value: 82.5 }] }),
  );
  eq('单值指标认 value 这个说法', cardRow(waistIntent.rows, '腰围')?.value, '82.5cm');
  await waistIntent.apply();
  const waistAfter = await listMeasuresByType(seedId('waist'));
  eq('腰围落库', waistAfter.find((m) => m.date === mvDay)?.values['value'], 82.5);

  const waistNull = asPlain(
    await prepareWrite('upsert_measure', { date: mvDay, metric: '腰围', values: [{ component: 'value', value: null }] }),
  );
  check('把唯一一个分项清空也拦下', !waistNull.ok);

  // —— create_measure_type / update_measure_type ——
  // 「指标本身要先在指标页建好」这句话在这一轮被拆掉了：模型现在能建/改指标。
  // 边界没变 —— 能建、能改、能归档，但没有删除，也不能增减分项
  const mtCountBefore = (await listMeasureTypes(true)).length;
  const mtNoLabel = asPlain(await prepareWrite('create_measure_type', { unit: 'cm' }));
  check('建指标缺名字时不弹卡', !mtNoLabel.ok && String(mtNoLabel.body['error']).includes('label'));
  const mtLong = asPlain(await prepareWrite('create_measure_type', { label: 'X'.repeat(31) }));
  check('指标名过长时报出来', !mtLong.ok && String(mtLong.body['error']).includes('30'));
  const mtBadCat = asPlain(await prepareWrite('create_measure_type', { label: '新指标', category: 'body' }));
  check('分类乱填时列出可选值', !mtBadCat.ok && String(mtBadCat.body['error']).includes('other'));
  const mtBadDec = asPlain(await prepareWrite('create_measure_type', { label: '新指标', decimals: 3 }));
  check('小数位只收 0/1/2', !mtBadDec.ok);
  const mtTooMany = asPlain(
    await prepareWrite('create_measure_type', { label: '新指标', components: ['a', 'b', 'c', 'd', 'e'] }),
  );
  check('分项最多 4 个', !mtTooMany.ok && String(mtTooMany.body['error']).includes('4'));
  const mtEmptyComp = asPlain(await prepareWrite('create_measure_type', { label: '新指标', components: [] }));
  check('空的分项数组不算单值指标', !mtEmptyComp.ok);
  const mtDup = asPlain(await prepareWrite('create_measure_type', { label: '腰围' }));
  check(
    '同名指标不弹卡，回既有 id 并提示改用 update',
    !mtDup.ok && JSON.stringify(mtDup.body).includes(seedId('waist')),
    JSON.stringify(mtDup.body).slice(0, 200),
  );
  eq('一串 reject 之后指标库没多一行', (await listMeasureTypes(true)).length, mtCountBefore);

  const skinIntent = asConfirm(
    await prepareWrite('create_measure_type', {
      label: '皮褶',
      unit: 'mm',
      category: 'other',
      decimals: 0,
      components: ['胸', '腹', '腿'],
      tracked: true,
    }),
  );
  eq('卡上列出名称', cardRow(skinIntent.rows, '名称')?.value, '皮褶');
  eq('卡上列出分项', cardRow(skinIntent.rows, '分项')?.value, '胸 / 腹 / 腿');
  eq('卡上说明会加入每日记录', cardRow(skinIntent.rows, '每日记录')?.value, '加入');
  eq('弹卡这一刻指标库一个字节都没变', (await listMeasureTypes(true)).length, mtCountBefore);
  const skinCreated = await skinIntent.apply();
  check('确认后写入了指标库', skinCreated.ok !== false, JSON.stringify(skinCreated.payload));
  const skinType = (await listMeasureTypes(true)).find((t) => t.label === '皮褶');
  eq('落库：单位', skinType?.unit, 'mm');
  eq('落库：分类', skinType?.category, 'other');
  eq('落库：小数位', skinType?.decimals, 0);
  eq('落库：三个分项', skinType?.components.map((c) => c.label).join('/'), '胸/腹/腿');
  eq('落库：加入每日记录', skinType?.isTracked, true);
  eq('指标库多了一行', (await listMeasureTypes(true)).length, mtCountBefore + 1);

  const mtNoChange = asPlain(await prepareWrite('update_measure_type', { metric: '皮褶', decimals: 0 }));
  check('没有任何改动时不弹卡', !mtNoChange.ok && String(mtNoChange.body['error']).includes('没有任何'));
  const mtUnknown = asPlain(await prepareWrite('update_measure_type', { metric: '不存在的指标', label: 'x' }));
  check(
    '指标对不上时提示用 create_measure_type',
    !mtUnknown.ok && String(mtUnknown.body['error']).includes('create_measure_type'),
  );
  const mtCompMismatch = asPlain(
    await prepareWrite('update_measure_type', { metric: '皮褶', componentLabels: ['胸', '腹'] }),
  );
  check(
    '分项个数变了时拒绝（历史值会成孤儿）',
    !mtCompMismatch.ok && String(mtCompMismatch.body['error']).includes('3'),
  );

  const mtIntent = asConfirm(
    await prepareWrite('update_measure_type', {
      metric: '皮褶',
      label: '皮褶厚度',
      componentLabels: ['胸围', '腹围', '腿围'],
      tracked: false,
    }),
  );
  eq(
    '改名那行带旧值',
    `${cardRow(mtIntent.rows, '名称')?.from}→${cardRow(mtIntent.rows, '名称')?.value}`,
    '皮褶→皮褶厚度',
  );
  eq('没变的归档状态不出现在卡上', cardRow(mtIntent.rows, '状态'), undefined);
  eq('弹卡这一刻还没改', (await listMeasureTypes(true)).find((t) => t.id === skinType?.id)?.label, '皮褶');
  await mtIntent.apply();
  const skinAfter = (await listMeasureTypes(true)).find((t) => t.id === skinType?.id);
  eq('改名写进去了', skinAfter?.label, '皮褶厚度');
  eq(
    '分项名逐项改了，key 不变（历史数值还挂在原 key 上）',
    skinAfter?.components.map((c) => `${c.key}:${c.label}`).join(','),
    'c1:胸围,c2:腹围,c3:腿围',
  );
  eq('移出每日记录写进去了', skinAfter?.isTracked, false);

  // —— create_derived_metric / update_derived_metric ——
  // 来源用前面那组「训练日握力」：4 条记录（左 50/55/52/57，右 60/58/56/无）
  const dmCount = (await listMeasureTypes(true)).length;
  const dmIntent = asConfirm(
    await prepareWrite('create_derived_metric', {
      label: '测试历史最大握力',
      source: '训练日握力',
      agg: 'max',
    }),
  );
  eq(
    '卡上写出算法与来源',
    cardRow(dmIntent.rows, '计算方式')?.value,
    '全历史最大值 · 来自「训练日握力」',
  );
  eq('卡上列出取用的分项', cardRow(dmIntent.rows, '取用分项')?.value, '左握 / 右手');
  check(
    '卡上给出当前算得（不是让用户自己猜）',
    String(cardRow(dmIntent.rows, '当前算得')?.value).includes('57.0'),
    String(cardRow(dmIntent.rows, '当前算得')?.value),
  );
  eq('弹卡这一刻指标库没变', (await listMeasureTypes(true)).length, dmCount);
  const dmApplied = await dmIntent.apply();
  check('确认后建出来了', dmApplied.ok !== false, JSON.stringify(dmApplied.payload));
  eq('指标库多了一行', (await listMeasureTypes(true)).length, dmCount + 1);
  const dmType = (await listMeasureTypes(true)).find((t) => t.label === '测试历史最大握力');
  eq('落库：算法', dmType?.derived?.agg, 'max');
  eq('落库：来源按 id 记', dmType?.derived?.sourceTypeId, source.id);
  eq('落库：不进每日记录', dmType?.isTracked, false);

  const dmNested = asPlain(
    await prepareWrite('create_derived_metric', {
      label: '套娃指标',
      source: '测试历史最大握力',
      agg: 'max',
    }),
  );
  check(
    '拒绝基于自动计算的指标再算',
    !dmNested.ok && String(dmNested.body['error']).includes('自动计算'),
  );
  const dmBadAgg = asPlain(
    await prepareWrite('create_derived_metric', {
      label: '中位数握力',
      source: '训练日握力',
      agg: 'median',
    }),
  );
  check(
    '算法只能是那五种（没有 median）',
    !dmBadAgg.ok && String(dmBadAgg.body['error']).includes('max'),
  );
  const dmBadComp = asPlain(
    await prepareWrite('create_derived_metric', {
      label: '坏分项',
      source: '训练日握力',
      agg: 'max',
      components: ['胸'],
    }),
  );
  check(
    '分项对不上时不弹卡',
    !dmBadComp.ok && String(dmBadComp.body['error']).includes('胸'),
  );
  const dmDup = asPlain(
    await prepareWrite('create_derived_metric', {
      label: '测试历史最大握力',
      source: '训练日握力',
      agg: 'max',
    }),
  );
  check(
    '同名时指向 update_derived_metric',
    !dmDup.ok && String(dmDup.body['hint']).includes('update_derived_metric'),
  );
  const dmNoSource = asPlain(
    await prepareWrite('create_derived_metric', {
      label: '没有来源',
      source: '并不存在的指标',
      agg: 'max',
    }),
  );
  check('来源不存在时把候选列出来', !dmNoSource.ok);

  // 自动计算的指标不能被别的写工具当成普通指标
  const upDerived = asPlain(
    await prepareWrite('upsert_measure', {
      date: '2026-09-14',
      metric: '测试历史最大握力',
      values: [{ component: '左手', value: 99 }],
    }),
  );
  check(
    'upsert_measure 拒绝写自动计算的指标',
    !upDerived.ok && String(upDerived.body['error']).includes('自动计算'),
  );
  const umDerived = asPlain(
    await prepareWrite('update_measure_type', { metric: '测试历史最大握力', label: '随便改' }),
  );
  check(
    'update_measure_type 指向 update_derived_metric',
    !umDerived.ok && String(umDerived.body['error']).includes('update_derived_metric'),
  );

  const udWrong = asPlain(
    await prepareWrite('update_derived_metric', { metric: '皮褶厚度', agg: 'max' }),
  );
  check(
    '对普通指标用这个工具时指回 update_measure_type',
    !udWrong.ok && String(udWrong.body['error']).includes('update_measure_type'),
  );
  const udIntent = asConfirm(
    await prepareWrite('update_derived_metric', {
      metric: '测试历史最大握力',
      agg: 'mean',
      label: '测试平均握力',
    }),
  );
  eq(
    '改算法那行带旧值',
    `${cardRow(udIntent.rows, '计算方式')?.from}→${cardRow(udIntent.rows, '计算方式')?.value}`,
    '全历史最大值→全历史平均值',
  );
  const udApplied = await udIntent.apply();
  check('确认后改好了', udApplied.ok !== false, JSON.stringify(udApplied.payload));
  const udType = (await listMeasureTypes(true)).find((t) => t.label === '测试平均握力');
  eq('算法改成平均值', udType?.derived?.agg, 'mean');
  const udComputed = udType ? computeDerived(udType, await listMeasures()) : null;
  near('改完后确实按平均值算', udComputed?.values['c1'] ?? null, (50 + 55 + 52 + 57) / 4, 0.001);

  // —— create_goal ——
  const goalCount = (await listGoals(true)).length;
  const badDir = asPlain(
    await prepareWrite('create_goal', { title: '体重目标', metric: 'weight', startValue: 80, targetValue: 70, direction: 'increase', targetDate: '2099-01-01' }),
  );
  check('方向与两个值矛盾时不弹卡（多半是填反了）', !badDir.ok && String(badDir.body['error']).includes('increase'));
  const noExMetric = asPlain(
    await prepareWrite('create_goal', { title: '卧推目标', metric: 'exercise_1rm', startValue: 100, targetValue: 120, targetDate: '2099-01-01' }),
  );
  check('动作类指标缺动作时拒绝', !noExMetric.ok && String(noExMetric.body['error']).includes('exercise'));
  const exOnWeight = asPlain(
    await prepareWrite('create_goal', { title: '体重目标', metric: 'weight', exercise: '杠铃深蹲', startValue: 80, targetValue: 70, targetDate: '2099-01-01' }),
  );
  check('非动作类指标带 exercise 时拒绝', !exOnWeight.ok);
  const backDate = asPlain(
    await prepareWrite('create_goal', { title: '体重目标', metric: 'weight', startValue: 80, targetValue: 70, startDate: '2099-12-01', targetDate: '2099-11-01' }),
  );
  check('目标日期早于开始日期时拒绝', !backDate.ok && String(backDate.body['error']).includes('早于'));
  const pastDate = asPlain(
    await prepareWrite('create_goal', { title: '体重目标', metric: 'weight', startValue: 80, targetValue: 70, targetDate: '2020-01-01' }),
  );
  check('目标日期已经过去时拒绝', !pastDate.ok && String(pastDate.body['error']).includes('已经过去'));
  const badMetric = asPlain(
    await prepareWrite('create_goal', { title: '体重目标', metric: 'deleted', startValue: 80, targetValue: 70, targetDate: '2099-01-01' }),
  );
  check('乱填 goal metric 时把可选值列出来', !badMetric.ok && String(badMetric.body['error']).includes('body_fat'));
  eq('一串 reject 之后目标一行没变', (await listGoals(true)).length, goalCount);

  const goalIntent = asConfirm(
    await prepareWrite('create_goal', {
      title: '体重降到 70',
      metric: 'weight',
      startValue: 72,
      targetValue: 70,
      targetDate: '2099-01-01',
    }),
  );
  eq('方向没给时按两个值推', cardRow(goalIntent.rows, '方向')?.value, '往下');
  eq('开始日期没给时默认今天', cardRow(goalIntent.rows, '起止')?.value?.startsWith(todayStr()), true);
  const wroteGoal = await goalIntent.apply();
  const createdGoal = await getGoal(String(wroteGoal.payload['id']));
  eq('目标落库了', createdGoal?.title, '体重降到 70');
  eq('状态是进行中', createdGoal?.status, 'active');
  eq('开始日期就是今天', createdGoal?.startDate, todayStr());
  eq('方向落库', createdGoal?.direction, 'decrease');

  // 起点值省略时按库里已有的记录推算，而不是让模型猜
  const derivedGoal = asConfirm(
    await prepareWrite('create_goal', { title: '卧推上 120', metric: 'exercise_1rm', exercise: '杠铃卧推', targetValue: 120, targetDate: '2099-01-01' }),
  );
  const derivedRow = cardRow(derivedGoal.rows, '起点')?.value ?? '';
  check('起点值标明了是推算出来的', derivedRow.includes('按当前记录推算'), derivedRow);
  const benchRecord = computeRecord(await getExerciseHistory(exNow.find((e) => e.id === seedId('bench'))!.id));
  eq('推算出来的起点与「进步」页的口径一致', derivedRow.startsWith(String(Math.round(benchRecord.bestE1RM * 10) / 10)), true);

  // —— update_goal_status ——
  const goalId = createdGoal!.id;
  const noGoal = asPlain(await prepareWrite('update_goal_status', { goal: '并不存在的目标', status: 'achieved' }));
  check('目标找不到时不弹卡', !noGoal.ok);
  const badStatus = asPlain(await prepareWrite('update_goal_status', { goal: goalId, status: 'deleted' }));
  check('状态只能是那三个（没有 deleted）', !badStatus.ok && String(badStatus.body['error']).includes('abandoned'));
  const sameStatus = asPlain(await prepareWrite('update_goal_status', { goal: goalId, status: 'active' }));
  check('已经是这个状态时不弹卡，也不报错', sameStatus.ok && String(sameStatus.body['note']).includes('没有改动'));

  const statusIntent = asConfirm(await prepareWrite('update_goal_status', { goal: '体重降到 70', status: 'achieved' }));
  eq('状态显示旧→新', `${cardRow(statusIntent.rows, '状态')?.from}→${cardRow(statusIntent.rows, '状态')?.value}`, '进行中→已达成');
  await statusIntent.apply();
  const goalAfter = (await getGoal(goalId))!;
  eq('状态改了', goalAfter.status, 'achieved');
  eq('只改了状态：目标值没动', goalAfter.targetValue, 70);
  eq('只改了状态：日期没动', goalAfter.targetDate, '2099-01-01');
  eq('只改了状态：标题没动', goalAfter.title, '体重降到 70');
  check('标成达成时会写下达标日', typeof goalAfter.achievedAt === 'string');
  check('标成达成时会记下收进成就的时间', typeof goalAfter.closedAt === 'number');

  // —— update_goal：改设定，起点不动 ——
  const editGoal = await createGoal({
    title: '卧推再进一步',
    metric: 'exercise_1rm',
    exerciseId: exNow.find((e) => e.id === seedId('bench'))!.id,
    startValue: 90,
    targetValue: 110,
    startDate: '2026-09-01',
    targetDate: '2099-01-01',
    direction: 'increase',
    status: 'active',
  });
  const noChange = asPlain(await prepareWrite('update_goal', { goal: '卧推再进一步', title: '卧推再进一步' }));
  check('什么都没改时不弹卡', noChange.ok && String(noChange.body['note']).includes('没有改动'));
  const badTarget = asPlain(await prepareWrite('update_goal', { goal: '卧推再进一步', targetValue: -5 }));
  check('目标值越界时拒绝', !badTarget.ok);
  const editIntent = asConfirm(
    await prepareWrite('update_goal', {
      goal: '卧推再进一步',
      title: '卧推上 115',
      targetValue: 115,
      startValue: 999,
    }),
  );
  eq('名字按旧→新显示', `${cardRow(editIntent.rows, '名字')?.from}→${cardRow(editIntent.rows, '名字')?.value}`, '卧推再进一步→卧推上 115');
  check('起点值不支持修改，并在卡上说明', String(editIntent.warning ?? '').includes('startValue'));
  eq('确认之前标题没变', (await getGoal(editGoal.id))?.title, '卧推再进一步');
  await editIntent.apply();
  const editedGoal = (await getGoal(editGoal.id))!;
  eq('确认之后标题改了', editedGoal.title, '卧推上 115');
  eq('目标值改了', editedGoal.targetValue, 115);
  eq('起点值一个字都没动', editedGoal.startValue, 90);
  eq('截止日没让改就没动', editedGoal.targetDate, '2099-01-01');

  // —— set_goal_review：可改、留痕、同一段不重复写 ——
  const reviewIntent = asConfirm(
    await prepareWrite('set_goal_review', { goal: '体重降到 70', text: '把训练加到每周三次，睡眠不足的两周几乎没有进展。' }),
  );
  eq('备注卡上写清旧的为空', cardRow(reviewIntent.rows, '备注')?.from, '（空）');
  eq('确认之前没有备注', (await getGoal(goalId))?.review ?? null, null);
  await reviewIntent.apply();
  const reviewed = (await getGoal(goalId))!;
  eq('备注写进去了', reviewed.review, '把训练加到每周三次，睡眠不足的两周几乎没有进展。');
  eq('第一次写也留一条记录', reviewed.reviewHistory?.length, 1);
  eq('记录的来源是 AI', reviewed.reviewHistory?.[0]?.source, 'ai');

  await setGoalReview(goalId, '第一版：每周两次。', 'user');
  await setGoalReview(goalId, '第二版：每周三次，加了一组硬拉。', 'user');
  const historyGoal = (await getGoal(goalId))!;
  eq('连续修改会一条条累积', historyGoal.reviewHistory?.length, 3);
  eq('最新一版就是当前备注', historyGoal.review, '第二版：每周三次，加了一组硬拉。');
  eq('旧版本还在', historyGoal.reviewHistory?.[1]?.text, '第一版：每周两次。');

  const sameReview = asPlain(
    await prepareWrite('set_goal_review', { goal: '体重降到 70', text: '第二版：每周三次，加了一组硬拉。' }),
  );
  check('内容没变时不弹卡', sameReview.ok && String(sameReview.body['note']).includes('没有变化'));

  // get_goals 要把已结束的目标和备注一起交出去
  const allGoalsRes = await runTool('get_goals', {});
  const allGoals = JSON.parse(allGoalsRes.json).goals as Array<Record<string, unknown>>;
  const doneGoal = allGoals.find((g) => g['title'] === '体重降到 70');
  eq('已结束的目标也在列表里', doneGoal?.['status'], '已达成');
  eq('带上了回顾备注', doneGoal?.['review'], '第二版：每周三次，加了一组硬拉。');
  check('带上了达标日', typeof doneGoal?.['achievedAt'] === 'string');

  // 歧义标题不猜
  await createGoal({
    title: '同名目标', metric: 'weight', exerciseId: null,
    startValue: 70, targetValue: 68, startDate: '2026-10-01', targetDate: '2099-01-01',
    direction: 'decrease', status: 'active',
  });
  await createGoal({
    title: '同名目标', metric: 'body_fat', exerciseId: null,
    startValue: 18, targetValue: 15, startDate: '2026-10-01', targetDate: '2099-01-01',
    direction: 'decrease', status: 'active',
  });
  const ambGoal = asPlain(await prepareWrite('update_goal_status', { goal: '同名目标', status: 'abandoned' }));
  check('同名目标不猜，把候选交回去', !ambGoal.ok && (ambGoal.body['candidates'] as unknown[])?.length === 2);

  // —— save_memory：确认卡才写，同一条不重复 ——
  const memCounts = await libCounts();
  const memLong = asPlain(
    await prepareWrite('save_memory', {
      content: 'x'.repeat(MAX_MEMORY_CHARS + 1),
      category: 'other',
    }),
  );
  check(
    '超过字数上限不弹卡',
    !memLong.ok && String(memLong.body['error']).includes(String(MAX_MEMORY_CHARS)),
  );
  const memBadCat = asPlain(
    await prepareWrite('save_memory', { content: '喜欢晨练', category: 'weather' }),
  );
  check(
    '不认识的分类把可选值列出来',
    !memBadCat.ok && String(memBadCat.body['error']).includes('health'),
  );
  const memEmpty = asPlain(
    await prepareWrite('save_memory', { content: '   ', category: 'other' }),
  );
  check('空内容不弹卡', !memEmpty.ok);

  const memoriesBefore = (await listAIMemories()).length;
  const memIntent = asConfirm(
    await prepareWrite('save_memory', {
      content: '习惯早上六点训练',
      category: 'preference',
    }),
  );
  eq('卡标题说清是记住一件事', memIntent.title, '记住这件事');
  eq('卡上列了类别和内容', memIntent.rows.map((r) => r.label).join(','), '类别,内容');
  eq('类别写的是中文', cardRow(memIntent.rows, '类别')?.value, '偏好');
  eq('确认之前库里一行都没多', await libCounts(), memCounts);
  const memWrote = await memIntent.apply();
  check('点了确认才写入', memWrote.ok !== false);
  eq('只多了一条', (await listAIMemories()).length, memoriesBefore + 1);
  check(
    '内容与类别都落库了',
    (await listAIMemories()).some(
      (m) => m.content === '习惯早上六点训练' && m.category === 'preference',
    ),
  );
  const memDup = asPlain(
    await prepareWrite('save_memory', {
      content: '习惯早上六点训练',
      category: 'other',
    }),
  );
  check(
    '同一条内容不再弹卡',
    String(memDup.body['error']).includes('记过'),
    String(memDup.body['error']),
  );
  eq('重复的那次没有多写一行', (await listAIMemories()).length, memoriesBefore + 1);

  // —— 工具结果里不能出现模型配置 ——
  const writeJson = [wroteEx.payload, wroteUpd.payload, wroteLog.payload, wroteGoal.payload]
    .map((p) => JSON.stringify(p))
    .join('\n');
  check('写工具的结果里也没有 API Key', !writeJson.includes(secret) && !writeJson.includes('sk-'));
  check('写工具的结果里也没有模型配置字段', !/apikey|baseurl|provider/i.test(writeJson));

  // —— 提示词里的四条写规则 ——
  const prompt = buildSystemPrompt();
  check('提示词说了每次写都要用户点确认', prompt.includes('确认卡'));
  check('提示词说了不能说「已经加好了」', prompt.includes('等你确认'));
  check('提示词说了用户拒绝后不要重试', prompt.includes('不要重试同一个写'));
  check('提示词说了没有删除能力', prompt.includes('没有删除能力'));
  check('提示词仍然保留原有的防编造与就医两条', prompt.includes('不要编造') && prompt.includes('就医'));
  // 这几条是既有断言依赖的字面，写规则不能把它们挤掉
  check('提示词仍然叫模型先调工具查精确数字', prompt.includes('都必须先调工具查'));

  // —— resolveGoal 纯函数 ——
  const goalPool: Goal[] = [
    {
      id: 'g1', title: '卧推上 120', metric: 'exercise_1rm', exerciseId: null,
      startValue: 100, targetValue: 120, startDate: '2026-01-01', targetDate: '2026-12-01',
      direction: 'increase', status: 'active', createdAt: 0, updatedAt: 0, deletedAt: null,
    },
    {
      id: 'g2', title: '减到 70', metric: 'weight', exerciseId: null,
      startValue: 80, targetValue: 70, startDate: '2026-01-01', targetDate: '2026-12-01',
      direction: 'decrease', status: 'active', createdAt: 0, updatedAt: 0, deletedAt: null,
    },
  ];
  eq('目标 id 直接命中', resolveGoal('g1', goalPool).ok && (resolveGoal('g1', goalPool) as { goal: Goal }).goal.id, 'g1');
  eq('目标标题精确命中', resolveGoal('减到 70', goalPool).ok && (resolveGoal('减到 70', goalPool) as { goal: Goal }).goal.id, 'g2');
  eq('目标标题子串命中', resolveGoal('卧推', goalPool).ok && (resolveGoal('卧推', goalPool) as { goal: Goal }).goal.id, 'g1');
  check('目标名对不上时不猜', !resolveGoal('并不存在的目标', goalPool).ok);
  check('同名目标不猜，回候选', !resolveGoal('减', [...goalPool, { ...goalPool[1]!, id: 'g3', title: '减脂' }]).ok);

  // ─────────────────────────────────────────────────────────
  // 目标：达标锁存、收进成就、到期三选、回顾备注
  //   用户明确要的两条：
  //   1. 「降到 78kg」达成后，第二天称出 78.4 不能变回进行中
  //   2. 到期未达标给「延期 / 结束 / 先放着」三选，不是天天追问
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 目标：锁存与成就档案');

  const latchGoal: Goal = {
    id: 'latch-1', title: '降到 78', metric: 'weight', exerciseId: null,
    startValue: 79, targetValue: 78, startDate: '2026-01-01', targetDate: '2026-03-01',
    direction: 'decrease', status: 'active', createdAt: 0, updatedAt: 0, deletedAt: null,
  };
  const rebound = [
    { date: '2026-01-10', value: 78.0 },
    { date: '2026-01-15', value: 78.4 },
  ];
  eq('第一次越线那天就是达标日', firstAchievedDate(latchGoal, rebound), '2026-01-10');
  check('第二天回弹到 78.4 仍然算已达成', goalAchievedLatched(latchGoal, 78.4, rebound));
  const latchProgress = goalProgressWithLatch(latchGoal, 78.4, rebound);
  eq('回弹后进度不退回', latchProgress?.achieved, true);
  eq('回弹后「还差」是 0', latchProgress?.remaining, 0);
  eq('达标日来自历史里第一次越线', latchProgress?.achievedDate, '2026-01-10');
  eq('数据到了、还没收进成就', goalDisplayState(latchGoal, 78.4, rebound), 'pending-archive');
  eq(
    '目标期之前的记录不算这次目标',
    firstAchievedDate(latchGoal, [{ date: '2025-12-01', value: 77 }]),
    null,
  );
  eq(
    '创建时就已经达标的目标从开始日算起',
    firstAchievedDate({ ...latchGoal, startValue: 78 }, []),
    '2026-01-01',
  );
  eq(
    '中途放下的目标归「已放弃」，哪怕以前达标过',
    goalDisplayState({ ...latchGoal, status: 'abandoned' }, 78.4, rebound),
    'abandoned',
  );

  // 到期三选：延期 / 结束 / 先放着
  const expiredGoal: Goal = {
    ...latchGoal,
    startValue: 85,
    targetValue: 60,
    startDate: '2025-01-01',
    targetDate: '2025-06-01',
  };
  check('到期未达标时追问一次', goalExpiryPrompt(expiredGoal, '2025-06-10'));
  check('没到期不追问', !goalExpiryPrompt(expiredGoal, '2025-05-25'));
  const snoozed = { ...expiredGoal, ...expirySnoozePatch('2025-06-10') };
  eq('先放着的宽限期是 30 天', snoozed.expirySnoozedUntil, '2025-07-10');
  check('先放着之后不再追问', !goalExpiryPrompt(snoozed, '2025-07-01'));
  check('宽限期过后再问一次', goalExpiryPrompt(snoozed, '2025-07-11'));
  eq('延期会清掉先放着的标记', extendPatch('2025-09-01').expirySnoozedUntil, null);
  eq('延期改的是截止日', extendPatch('2025-09-01').targetDate, '2025-09-01');
  check(
    '已达标的目标到期了也不追问',
    !goalExpiryPrompt({ ...latchGoal, achievedAt: '2026-01-10' }, '2026-03-10'),
  );

  // 成就档案统计
  const statGoals: Goal[] = [
    { ...latchGoal, id: 's1', startDate: '2026-01-01', achievedAt: '2026-02-01', targetDate: '2026-03-01', status: 'achieved', closedAt: new Date(2026, 1, 1).getTime() },
    { ...latchGoal, id: 's2', startDate: '2026-01-01', targetDate: '2026-03-01', status: 'abandoned', closedAt: new Date(2026, 0, 11).getTime() },
    { ...latchGoal, id: 's3', startDate: '2026-01-01', targetDate: '2099-01-01', status: 'active' },
  ];
  const stats = archiveStats(statGoals, '2026-04-01');
  eq('统计：达成 1 个', stats.achieved, 1);
  eq('统计：放弃 1 个', stats.abandoned, 1);
  eq('达成率不含进行中', stats.rate, 0.5);
  eq('平均提前 28 天', stats.avgEarlyDays, 28);
  eq('最长的坚持 31 天', stats.longestDays, 31);
  eq('归档日优先取达标日', goalEndDate(statGoals[0]!, '2026-04-01'), '2026-02-01');
  eq('提前/超期按结束日算', daysEarly(statGoals[0]!, '2026-02-01'), 28);

  // —— 落库：标记、归档、放弃、延期 ——
  const latchDates = ['2025-07-01', '2025-07-02'] as const;
  const lm1 = await upsertBodyMetric(latchDates[0], { weightKg: 78.0, bodyFatPct: null });
  const lm2 = await upsertBodyMetric(latchDates[1], { weightKg: 78.4, bodyFatPct: null });
  const mkDbGoal = (title: string) =>
    createGoal({
      title, metric: 'weight', exerciseId: null,
      startValue: 79, targetValue: 78, startDate: latchDates[0], targetDate: '2025-09-01',
      direction: 'decrease', status: 'active',
    });
  const dbArchived = await mkDbGoal('锁存·收进成就');
  const dbAbandoned = await mkDbGoal('锁存·中途放下');

  const newlyMarked = await markGoalAchievements();
  const markedA = newlyMarked.find((g) => g.id === dbArchived.id);
  eq('标记时写下第一次达标的日期', markedA?.achievedAt, latchDates[0]);
  eq('达标值记的是那天的读数', markedA?.achievedValue, 78);
  const notAgain = await markGoalAchievements();
  check('再跑一次不会重复标记', !notAgain.some((g) => g.id === dbArchived.id));
  const markedA2 = (await getGoal(dbArchived.id))!;
  check('回弹到 78.4 后状态仍是待归档', goalDisplayState(markedA2, 78.4, []) === 'pending-archive');

  await archiveGoal(dbArchived.id);
  const archivedRow = (await getGoal(dbArchived.id))!;
  eq('收进成就后状态是 achieved', archivedRow.status, 'achieved');
  eq('归档保留第一次达标日', archivedRow.achievedAt, latchDates[0]);
  eq('归档保留达标值', archivedRow.achievedValue, 78);
  check('归档记下时间', typeof archivedRow.closedAt === 'number');
  check('归档后当前值回弹也不影响', goalAchievedLatched(archivedRow, 78.4, []));
  const dbUnmet = await createGoal({
    title: '锁存·从未达标', metric: 'weight', exerciseId: null,
    startValue: 79, targetValue: 10, startDate: latchDates[0], targetDate: '2025-09-01',
    direction: 'decrease', status: 'active',
  });
  await archiveGoal(dbUnmet.id);
  eq('从未达标过的目标不会被收进成就', (await getGoal(dbUnmet.id))?.status, 'active');

  await abandonGoal(dbAbandoned.id);
  const abandonedRow = (await getGoal(dbAbandoned.id))!;
  eq('放弃后状态是 abandoned', abandonedRow.status, 'abandoned');
  eq('放弃保留曾经达标的日期', abandonedRow.achievedAt, latchDates[0]);
  check('放弃记下时间', typeof abandonedRow.closedAt === 'number');

  const statsRows = await getGoalPeriodStats(markedA2, latchDates[0]);
  eq('回顾期内的记录天数', statsRows.recordedDays, 1);
  eq('回顾期内没有训练次数', statsRows.sessionCount, 0);

  // 回顾期的总容量和其它入口同一个口径：引体等按最新体重计入
  const reviewWeId = newId();
  const reviewSessionId = newId();
  const reviewSetId = newId();
  const reviewT = fromDateStr(latchDates[0]).getTime() + 12 * 3_600_000;
  await db.sets.add({
    id: reviewSetId,
    workoutExerciseId: reviewWeId,
    sessionId: reviewSessionId,
    exerciseId: seedId('pullup'),
    setIndex: 1,
    weightKg: 0,
    reps: 10,
    isWarmup: false,
    completedAt: reviewT,
    createdAt: reviewT,
    updatedAt: reviewT,
    deletedAt: null,
  });
  const reviewRows = await getGoalPeriodStats(markedA2, latchDates[0]);
  // 那天（2025-07-01）当场记了 78.0kg —— 用训练当时的体重，不是今天的最新体重
  eq('回顾期的总容量含引体自重（用训练当天的体重 78.0）', reviewRows.totalVolumeKg, 780);
  eq('回顾期的训练次数算上了这次', reviewRows.sessionCount, 1);
  await db.sets.update(reviewSetId, { deletedAt: reviewT, updatedAt: reviewT });

  // 到期三选真正写库
  const expiryDb = await createGoal({
    title: '到期·三选', metric: 'weight', exerciseId: null,
    startValue: 90, targetValue: 60, startDate: '2024-01-01', targetDate: '2024-06-01',
    direction: 'decrease', status: 'active',
  });
  await snoozeGoalExpiry(expiryDb.id);
  eq(
    '到期三选：先放着写进库',
    (await getGoal(expiryDb.id))?.expirySnoozedUntil,
    expirySnoozePatch().expirySnoozedUntil,
  );
  await extendGoal(expiryDb.id, '2099-01-01');
  const extendedRow = (await getGoal(expiryDb.id))!;
  eq('到期三选：延期改截止日', extendedRow.targetDate, '2099-01-01');
  eq('到期三选：延期清掉先放着', extendedRow.expirySnoozedUntil, null);

  // AI 直接改状态：达成要写达标日，不是只改一个字段
  const aiStatusGoal = await createGoal({
    title: 'AI 手动达成', metric: 'weight', exerciseId: null,
    startValue: 90, targetValue: 60, startDate: '2025-01-01', targetDate: '2099-01-01',
    direction: 'decrease', status: 'active',
  });
  await setGoalStatus(aiStatusGoal.id, 'achieved');
  const aiStatusRow = (await getGoal(aiStatusGoal.id))!;
  eq('AI 标成达成：状态改了', aiStatusRow.status, 'achieved');
  check('AI 标成达成：补上达标日', typeof aiStatusRow.achievedAt === 'string');
  check('AI 标成达成：补上收进成就的时间', typeof aiStatusRow.closedAt === 'number');
  await setGoalStatus(aiStatusGoal.id, 'active');
  const reopened = (await getGoal(aiStatusGoal.id))!;
  eq('重新打开后状态是 active', reopened.status, 'active');
  eq('重新打开不会抹掉达标日', reopened.achievedAt, aiStatusRow.achievedAt);
  eq('重新打开清掉离开时间', reopened.closedAt, null);

  await deleteBodyMetric(lm1.id);
  await deleteBodyMetric(lm2.id);

  // ─────────────────────────────────────────────────────────
  // 同一天的第几次训练
  //   编号是**推导**出来的（当天按开始时间排序的下标），不落库。这里钉四件事：
  //   1. 单次的天不带序号，两次以上才带 —— 否则全部历史记录会一夜之间多出后缀
  //   2. 次序是确定的。AI 补录的会话开始时间都钉在当天中午，同一天补录两次
  //      就得到两个开始时间完全一样的会话，只按 startedAt 排会数出随机的「第几次」
  //   3. 补录的会话不许显示钟点（中午不是一个用户真在过的时刻）
  //   4. get_workouts 必须把 sessionId 和 which 交给模型 —— 这是 2026-10-14 真机上
  //      「只能新建一次训练、没法往已有的里加」的根因
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ AI 助手：同一天的第几次训练');

  const nlMorning = { id: 'nl-m', startedAt: new Date(2026, 8, 26, 7, 12).getTime() };
  const nlEvening = { id: 'nl-e', startedAt: new Date(2026, 8, 26, 18, 40).getTime() };
  const nlSolo = { id: 'nl-s', startedAt: new Date(2026, 8, 27, 9, 0).getTime(), title: '拉日' };
  // 故意乱序喂进去：编号是算出来的，不该依赖调用方给的顺序
  const nlLabels = buildSessionLabels([nlEvening, nlSolo, nlMorning]);
  eq('当天最早的那次是第 1 次', nlLabels.get('nl-m')?.label, '训练（第 1 次）');
  eq('当天第二次', nlLabels.get('nl-e')?.label, '训练（第 2 次）');
  eq('which 就是那个序号', nlLabels.get('nl-e')?.which, 2);
  eq('独苗不带序号', nlLabels.get('nl-s')?.label, '拉日');
  eq('独苗也算第 1 次', nlLabels.get('nl-s')?.which, 1);
  eq('归属的那天按 startedAt 算', nlLabels.get('nl-s')?.day, '2026-09-27');
  eq('当天几次这个数也给出来', nlLabels.get('nl-m')?.dayCount, 2);

  eq('分组内按开始时间升序', (groupByDay([nlEvening, nlMorning]).get('2026-09-26') ?? []).map((s) => s.id).join(','), 'nl-m,nl-e');

  // 两个开始时间一模一样的会话（同一天补录两次就是这个形态）
  const nlNoon = new Date(2026, 8, 26, 12, 0).getTime();
  const nlTies = [
    { id: 'nl-z9', startedAt: nlNoon },
    { id: 'nl-z1', startedAt: nlNoon },
  ];
  const nlTiesA = buildSessionLabels(nlTies);
  const nlTiesB = buildSessionLabels([...nlTies].reverse());
  eq(
    '两个同一时刻的会话也数得出确定的编号（与传入顺序无关）',
    nlTiesA.get('nl-z9')?.which,
    nlTiesB.get('nl-z9')?.which,
  );
  eq('兜底的次序按 id 升序', nlTiesA.get('nl-z1')?.which, 1);

  eq('补录的会话没有钟点', realStartTime({ startedAt: nlNoon, endedAt: nlNoon }), null);
  eq('结束了还没开始的会话也没有钟点', realStartTime({ startedAt: nlNoon, endedAt: nlNoon - 1 }), null);
  eq(
    '真练过一段时间的会话才有钟点',
    realStartTime({ startedAt: nlMorning.startedAt, endedAt: nlMorning.startedAt + 3_600_000 }),
    nlMorning.startedAt,
  );

  // —— 落库之后，工具真的把 sessionId 和 which 交出去了吗 ——
  const nlDay = '2026-01-05';
  const nlDayDate = fromDateStr(nlDay);
  const nlW1 = await logWorkout({
    date: nlDay,
    title: '早上那趟',
    exercises: [{ exerciseId: pwSquat.id, sets: [{ weightKg: 100, reps: 5 }] }],
  });
  const nlW2 = await logWorkout({
    date: nlDay,
    exercises: [{ exerciseId: pwPullup.id, sets: [{ weightKg: 0, reps: 8 }] }],
  });
  eq('那天建出了两次训练', nlW1.sessionId === nlW2.sessionId ? '同一次' : '两次', '两次');

  type GwSession = { sessionId: string; which: number; label: string; startTime?: string };
  const nlGw = JSON.parse((await runTool('get_workouts', { from: nlDay, to: nlDay })).json) as {
    sessions: GwSession[];
  };
  eq('那一天查回来两次训练', nlGw.sessions.length, 2);
  check(
    '每次都给了 sessionId（没有它模型指认不了某一次训练）',
    nlGw.sessions.every((s) => typeof s.sessionId === 'string' && s.sessionId.length > 0),
  );
  eq(
    '两次的 sessionId 正确对应刚建的那两次',
    nlGw.sessions.map((s) => s.sessionId).sort().join(','),
    [nlW1.sessionId, nlW2.sessionId].sort().join(','),
  );
  eq(
    '同一天的编号是 1 和 2，不会重号',
    nlGw.sessions.map((s) => s.which).sort().join(','),
    '1,2',
  );
  check(
    '当天两次以上时标签带序号',
    nlGw.sessions.every((s) => s.label.includes('第 ') && s.label.includes('次')),
  );
  check(
    '补录的会话不给伪造的钟点',
    nlGw.sessions.every((s) => s.startTime === undefined),
  );
  check(
    '默认标题的补录会话标签是「训练（第 N 次）」',
    nlGw.sessions.some((s) => s.label === '训练（第 2 次）' || s.label === '训练（第 1 次）'),
  );

  // 给其中一次补上真实的起止时间，它才该显示钟点
  const nlStart = (await getSession(nlW1.sessionId))!.startedAt;
  await updateSession(nlW1.sessionId, { endedAt: nlStart + 3_600_000 });
  const nlGw2 = JSON.parse((await runTool('get_workouts', { from: nlDay, to: nlDay })).json) as {
    sessions: GwSession[];
  };
  eq(
    '补了真实起止之后就有钟点了',
    nlGw2.sessions.find((s) => s.sessionId === nlW1.sessionId)?.startTime,
    formatTime(nlStart),
  );
  check(
    '另一次仍然没有钟点',
    nlGw2.sessions.find((s) => s.sessionId === nlW2.sessionId)?.startTime === undefined,
  );
  check(
    '读了这一趟之后编号没变（同一个库数出来的编号是稳定的）',
    nlGw2.sessions.find((s) => s.sessionId === nlW1.sessionId)?.which ===
      nlGw.sessions.find((s) => s.sessionId === nlW1.sessionId)?.which,
  );

  // ─────────────────────────────────────────────────────────
  // 版本号
  //
  // 之前同一个包有四个互不相同的版本号：package.json 写 0.1.0、iOS 工程的
  // MARKETING_VERSION 写 1.0、设置页「关于」写死 v0.1.1、导出备份的 appVersion
  // 也写死 0.1.1（旁边还有一句「这个字段没有任何测试守着，改版本号时记得一起改」）。
  // 现在只有**一个**来源：package.json 的 version，构建期注入给代码用。
  // 下面三条就是那个「守着」的测试 —— 版本号飘了会红，不靠人记。
  //
  // 读的是磁盘上的文件而不是 import：smoke 是 vite 打包进 .smoke/ 再跑的，
  // 真去 import 一份 package.json 会被打进产物里，测的就不是仓库里那份了
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 版本号');

  const pkgJson = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  eq('package.json 的 version 注入成代码里的 APP_VERSION', APP_VERSION, pkgJson.version);
  check(
    '版本号是三段式 x.y.z',
    /^\d+\.\d+\.\d+$/.test(pkgJson.version),
    `实际是「${pkgJson.version}」`,
  );

  const pbxText = readFileSync('ios/App/App.xcodeproj/project.pbxproj', 'utf8');
  const pbxVersions = pbxText.match(/^\s*MARKETING_VERSION = ([^;]+);/gm) ?? [];
  eq('iOS 工程的 MARKETING_VERSION 是 Debug/Release 各一处', pbxVersions.length, 2);
  check(
    'iOS 工程的 MARKETING_VERSION 和 package.json 一致',
    pbxVersions.every((line) => line.trim() === `MARKETING_VERSION = ${pkgJson.version};`),
    `实际是 ${JSON.stringify(pbxVersions.map((l) => l.trim()))}`,
  );
  // Info.plist 必须继续引用变量。这条盯的是 agvtool：它会把这俩占位符换成字面量，
  // 那样 pbxproj 里再改版本号就影响不到打出来的包了（见 scripts/version.mjs 的文件头）
  const plistText = readFileSync('ios/App/App/Info.plist', 'utf8');
  check(
    'Info.plist 的版本字段仍然引用 $(MARKETING_VERSION) / $(CURRENT_PROJECT_VERSION)',
    plistText.includes('<string>$(MARKETING_VERSION)</string>') &&
      plistText.includes('<string>$(CURRENT_PROJECT_VERSION)</string>'),
  );

  // ─────────────────────────────────────────────────────────
  // 屏幕旋转
  //
  // iOS 旋转时会按屏幕宽度自动放大文字；转回竖屏后字号可能不还原，
  // 顶栏被撑大，返回键落到状态栏下面点不到。这里钉三件事：字号不跟着
  // 旋转变、页面不能缩放、iPhone 只允许竖屏。删掉任何一条，真机上就可能复发。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 屏幕旋转');

  const viewportMeta =
    readFileSync('index.html', 'utf8').match(
      /<meta\s+name="viewport"\s+content="([^"]+)"/,
    )?.[1] ?? '';
  check('viewport 带 maximum-scale=1', viewportMeta.includes('maximum-scale=1'), viewportMeta);
  check('viewport 关闭用户缩放', viewportMeta.includes('user-scalable=no'), viewportMeta);

  const rotationCss = readFileSync('src/styles/global.css', 'utf8');
  check(
    '关掉 iOS 旋转后自动放大字号',
    /-webkit-text-size-adjust:\s*100%/.test(rotationCss) &&
      /(^|\n)\s*text-size-adjust:\s*100%/.test(rotationCss),
  );

  const iphoneOrientations =
    plistText.match(
      /<key>UISupportedInterfaceOrientations<\/key>\s*<array>([\s\S]*?)<\/array>/,
    )?.[1] ?? '';
  check(
    'iPhone 只支持竖屏',
    iphoneOrientations.includes('UIInterfaceOrientationPortrait') &&
      !iphoneOrientations.includes('Landscape'),
    iphoneOrientations.trim(),
  );

  // ─────────────────────────────────────────────────────────
  // 语音输入
  //
  // 插件本身只能在真机上跑，这里测的是我们自己的那层壳：能力探测、
  // 识别文本怎么和已经打好的字拼起来、系统报错翻成人话。
  // 系统识别每次给的是「整句话到目前为止」，所以拼接必须替换而不是追加 ——
  // 写成加法的话，输入框会变成「我我最近我最近三」。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 语音输入');

  check('Node 里默认没有语音能力', isSpeechSupported() === false);
  check('识别语言是中文', SPEECH_LANGUAGE === 'zh-CN');

  const fakeSpeech: SpeechBackend = {
    available: async () => ({ available: true }),
    checkPermissions: async () => ({ speechRecognition: 'granted' }),
    requestPermissions: async () => ({ speechRecognition: 'granted' }),
    start: async () => {},
    stop: async () => {},
    onPartial: () => {},
    onState: () => {},
    removeListeners: async () => {},
  };
  setSpeechBackend(fakeSpeech);
  check('注入 backend 后能力检查为真', isSpeechSupported() === true);
  setSpeechBackend(null);
  check('撤回注入后能力检查恢复为假', isSpeechSupported() === false);

  eq('空草稿直接说一句', composeSpeechText('', '帮我看下体重'), '帮我看下体重');
  eq(
    '中文和中文之间不插空格',
    composeSpeechText('帮我看下', '最近的体重趋势'),
    '帮我看下最近的体重趋势',
  );
  eq(
    '中文接英文要留空格',
    composeSpeechText('帮我看下', 'PR 是多少'),
    '帮我看下 PR 是多少',
  );
  eq(
    '英文和英文之间要留空格',
    composeSpeechText('check my', 'deadlift PR'),
    'check my deadlift PR',
  );
  eq(
    '英文接中文要留空格',
    composeSpeechText('check', '体重'),
    'check 体重',
  );
  eq(
    '草稿尾部空白先清掉',
    composeSpeechText('帮我看下  ', '体重'),
    '帮我看下体重',
  );
  eq('识别结果为空时保留原草稿', composeSpeechText('原来的字', '   '), '原来的字');
  // 这条是替换语义的探测器：两次 partial 都以同一个 base 拼接，
  // 第二次是整句的完整版，结果里不能出现「我最近我最近」
  const partial1 = composeSpeechText('前缀：', '我最近');
  const partial2 = composeSpeechText('前缀：', '我最近三个月进步了吗');
  eq('第一次 partial 接在草稿后面', partial1, '前缀：我最近');
  eq('第二次 partial 用完整句替换', partial2, '前缀：我最近三个月进步了吗');
  check('结果里没有把两次识别叠起来', !partial2.includes('我最近我最近'));

  const speechContext = buildSpeechContext(['杠铃深蹲', '  ', '杠铃深蹲']);
  check('词表带上领域术语', speechContext.includes('肩袖肌群'));
  check('词表带上用户动作名', speechContext.includes('杠铃深蹲'));
  eq(
    '词表去重',
    speechContext.filter((x) => x === '杠铃深蹲').length,
    1,
  );
  check('词表不含空字符串', speechContext.every((x) => x.trim().length >= 2));

  check(
    '权限被拒翻译成去设置里打开',
    speechErrorMessage(new Error('Permission denied')).includes('设置'),
  );
  check(
    '没听清翻译成再说一次',
    speechErrorMessage('no speech detected').includes('再说一次'),
  );
  check(
    '网络错误翻译成检查连接',
    speechErrorMessage(new Error('Network error')).includes('网络'),
  );
  check(
    '认不出来的错误保留原文',
    speechErrorMessage(new Error('boom 42')).includes('boom 42'),
  );
  check('空错误也有兜底文案', speechErrorMessage(null).includes('失败'));

  check(
    'Info.plist 有语音识别用途说明',
    plistText.includes('<key>NSSpeechRecognitionUsageDescription</key>'),
  );
  check(
    'Info.plist 有麦克风用途说明',
    plistText.includes('<key>NSMicrophoneUsageDescription</key>'),
  );

  // ─────────────────────────────────────────────────────────
  // 文稿导入
  //
  // B 站没有稳定的公开字幕接口，模型也看不了链接里的视频。真正能拿到手的是
  // 字幕文本 —— 但 SRT 里一半的字符是序号和时间轴。这一段钉的就是：
  // 时间轴和序号被丢掉、正文一字不少、超长的不偷偷截断。
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 文稿导入');

  const srt = [
    '1',
    '00:00:01,000 --> 00:00:03,500',
    '<i>大家好</i>',
    '今天讲深蹲',
    '',
    '2',
    '00:00:03,500 --> 00:00:06,000',
    '第一，膝盖方向',
  ].join('\r\n');
  eq(
    'SRT 去掉序号与时间轴，保留正文',
    stripSubtitle(srt),
    '大家好\n今天讲深蹲\n第一，膝盖方向',
  );

  const vtt = [
    'WEBVTT',
    '',
    '00:01.000 --> 00:03.000 align:start',
    '第一条',
    '00:03.000 --> 00:05.000',
    '第二条',
  ].join('\n');
  eq('VTT 去掉头部与时间轴', stripSubtitle(vtt), '第一条\n第二条');

  const srtImport = prepareImport('视频字幕.srt', srt);
  check('字幕文件能导入', srtImport.ok);
  if (srtImport.ok) {
    eq('导入结果指出了这是字幕', srtImport.value.subtitle, true);
    eq('字数按去掉时间轴之后算', srtImport.value.chars, 17);
    check('正文里没有时间轴', !srtImport.value.text.includes('-->'));
  }

  const mdImport = prepareImport('训练笔记.md', '﻿# 腿日\n\n\n\n深蹲 5×5\n');
  check('Markdown 能导入', mdImport.ok);
  if (mdImport.ok) {
    eq('开头的 BOM 被清掉', mdImport.value.text, '# 腿日\n\n深蹲 5×5');
    eq('普通文本不算字幕', mdImport.value.subtitle, false);
  }

  check(
    'PDF 之类的二进制文件被拒绝',
    prepareImport('计划.pdf', 'fake').ok === false,
  );
  const emptyImport = prepareImport('空的.txt', ' \n\n ');
  check(
    '空文件给出明确原因',
    emptyImport.ok === false && emptyImport.error.includes('没有可读'),
  );
  const tooLong = prepareImport('长.txt', '字'.repeat(MAX_IMPORT_CHARS + 1));
  check(
    '超过上限不悄悄截断，而是拒绝',
    tooLong.ok === false && tooLong.error.includes(String(MAX_IMPORT_CHARS)),
  );
  check(
    '刚好到上限可以导入',
    prepareImport('长.txt', '字'.repeat(MAX_IMPORT_CHARS)).ok === true,
  );

  const pasted = preparePastedText('1\n00:00:00,000 --> 00:00:01,000\n粘贴来的字幕');
  check('粘贴的内容也按文本校验', pasted.ok);
  if (pasted.ok) eq('粘贴框里贴 SRT 也能导入正文', pasted.value.text, '粘贴来的字幕');

  const block = buildImportBlock('视频字幕.srt', '深蹲 5×5');
  check('导入块有开头标记', block.startsWith('【导入文件：视频字幕.srt】'));
  check('导入块有结束标记', block.endsWith('【文件结束】'));

  eq(
    '认得出 B 站视频链接',
    findVideoLink('帮我学一下 https://www.bilibili.com/video/BV1xx411c7mD 的训练计划'),
    'https://www.bilibili.com/video/BV1xx411c7mD',
  );
  eq(
    '认得出 b23 短链',
    findVideoLink('https://b23.tv/abc123'),
    'https://b23.tv/abc123',
  );
  eq(
    '认得出手机版链接',
    findVideoLink('https://m.bilibili.com/video/BV1xx411c7mD'),
    'https://m.bilibili.com/video/BV1xx411c7mD',
  );
  check(
    '普通链接不会误拦',
    findVideoLink('看看 https://example.com/video/123') === null,
  );

  // ─────────────────────────────────────────────────────────
  // 追加到已有的训练（appendToSession）
  //
  // 用户真机上的原话：「我想让 LLM 把一组杠铃深蹲跳的数据补录并合并到 9 月 26 日
  // 的某次训练中，然而它只能新建一次训练，这不是我想要的」。这一段钉的是**追加本身**，
  // 四件事各一组断言：
  //   1. 时间戳 —— 用 now() 会把补录的组算进**当前这一周**：用户回看那一周会发现
  //      那天没多出这一组、而今天多了一组。那一条是 now() 回归的探测器
  //   2. 显示顺序 —— 钉一个裸的中午，界面按 completedAt 排会把它放到**第一组**，
  //      而卡上写着「追加到后面」。所以补的组必须晚于这次训练已有的最后一组
  //   3. setIndex 续号 —— 用 count+1 而不是 max+1，软删过中间一组就会重号
  //   4. 会话行不许动 —— 只增不改，一个字节都不变
  // ─────────────────────────────────────────────────────────
  console.log('\n▸ 追加到已有的训练（appendToSession）');

  // 手写而不用 logWorkout：后者把 startedAt 和 endedAt 都钉在当天中午，
  // 而这一段的要害正是「往一次下午 15:00 练的训练里追加」
  const apDay = '2026-01-12';
  const apD = fromDateStr(apDay);
  const apT = new Date(2026, 0, 12, 15, 0, 0, 0).getTime();
  const apSession = newId();
  const apSquatWe = newId();
  const apOldSet = newId();
  await db.sessions.add({
    id: apSession, startedAt: apT, endedAt: apT + 3_600_000, status: 'completed',
    title: '下午那趟', createdAt: apT, updatedAt: apT, deletedAt: null,
  });
  await db.workoutExercises.add({
    id: apSquatWe, sessionId: apSession, exerciseId: pwSquat.id, order: 0,
    exerciseNameSnapshot: '杠铃深蹲', createdAt: apT, updatedAt: apT, deletedAt: null,
  });
  await db.sets.add({
    id: apOldSet, workoutExerciseId: apSquatWe, sessionId: apSession, exerciseId: pwSquat.id,
    setIndex: 1, weightKg: 100, reps: 5, isWarmup: false,
    completedAt: apT, createdAt: apT, updatedAt: apT, deletedAt: null,
  });

  const apSessionBefore = JSON.stringify(await db.sessions.get(apSession));
  const apRes = await appendToSession({
    sessionId: apSession,
    // 一起写两种情形：一个动作这次训练里已经有了（并进去），一个没有（新增块）
    exercises: [
      { exerciseId: pwSquat.id, sets: [{ weightKg: 105, reps: 5 }] },
      { exerciseId: pwPullup.id, sets: [{ weightKg: 0, reps: 8 }, { weightKg: 0, reps: 6 }] },
    ],
  });
  eq('一个动作并进已有的块', apRes.mergedExercises, 1);
  eq('另一个动作是新增', apRes.addedExercises, 1);
  eq('写进去三组就是三组', apRes.addedSets, 3);

  const apWes = await listWorkoutExercises(apSession);
  eq('动作块变成两个', apWes.length, 2);
  eq('新块的 order 续在后面', apWes[1]!.order, 1);
  eq('新块快照的是动作此刻的名字', apWes[1]!.exerciseNameSnapshot, pwPullup.name);

  const apSquatSets = await listSetsByWorkoutExercise(apSquatWe);
  eq('合并的那一组挂在本来的动作块上，不是新起一块', apSquatSets.length, 2);
  eq('setIndex 续在 2', apSquatSets[1]!.setIndex, 2);
  eq('补的是这一组的数据', apSquatSets[1]!.weightKg, 105);

  const apAppended = apSquatSets[1]!;
  eq('补的组算在这次训练那一天（按 startedAt，不是今天）', toDateStr(new Date(apAppended.completedAt)), apDay);
  eq('和这次训练落在同一周', weekKey(new Date(apAppended.completedAt)), weekKey(new Date(apT)));
  check(
    '晚于这次训练已有的最后一组 —— 「追加到后面」不是嘴上说说',
    apAppended.completedAt > apT,
    `补的组 ${new Date(apAppended.completedAt).toISOString()} vs 最后一组 ${new Date(apT).toISOString()}`,
  );

  const apWeekOf = startOfWeek(apD);
  const apThatWeek = await getSetsInRange(apWeekOf.getTime(), addDays(apWeekOf, 7).getTime());
  check('训练那一周的窗口里查得到它', apThatWeek.some((s) => s.id === apAppended.id));
  const apThisWeek = startOfWeek(new Date());
  const apNowWeek = await getSetsInRange(apThisWeek.getTime(), addDays(apThisWeek, 7).getTime());
  check(
    '当前这一周里没有它（completedAt 写成 now() 会让这一条红）',
    !apNowWeek.some((s) => s.id === apAppended.id),
  );

  const apOrdered = await listSetsBySession(apSession);
  check(
    '整场按时间排下来，补的组排在原有那一组**之后**',
    apOrdered.findIndex((s) => s.id === apAppended.id) > apOrdered.findIndex((s) => s.id === apOldSet),
    apOrdered.map((s) => `${s.setIndex}@${s.completedAt - apT}`).join(' '),
  );
  eq('会话行一个字节都没变（只增不改）', JSON.stringify(await db.sessions.get(apSession)), apSessionBefore);

  // 同一动作在会话里出现两次（`addWorkoutExercise` 不查重，是可达的）：
  // 追加到 order 最大的那个 —— 后面那个才是用户最后写的
  const apDupWe = newId();
  await db.workoutExercises.add({
    id: apDupWe, sessionId: apSession, exerciseId: pwSquat.id, order: 5,
    exerciseNameSnapshot: '杠铃深蹲', createdAt: apT, updatedAt: apT, deletedAt: null,
  });
  await appendToSession({
    sessionId: apSession,
    exercises: [{ exerciseId: pwSquat.id, sets: [{ weightKg: 110, reps: 3 }] }],
  });
  eq('并到 order 最大的那一块上', (await listSetsByWorkoutExercise(apDupWe))[0]?.weightKg, 110);
  eq('另一块没被动', (await listSetsByWorkoutExercise(apSquatWe)).length, 2);

  // setIndex 必须是「活着的最大的 + 1」，不是「个数 + 1」：
  // 软删掉中间一组之后个数会比最大 index 小，新组就会拿到一个已经被人占着的号
  const apDelSession = newId();
  const apDelWe = newId();
  const apDelSet2 = newId();
  await db.sessions.add({
    id: apDelSession, startedAt: apT, endedAt: apT + 600_000, status: 'completed',
    createdAt: apT, updatedAt: apT, deletedAt: null,
  });
  await db.workoutExercises.add({
    id: apDelWe, sessionId: apDelSession, exerciseId: pwSquat.id, order: 0,
    exerciseNameSnapshot: '杠铃深蹲', createdAt: apT, updatedAt: apT, deletedAt: null,
  });
  for (const i of [1, 2, 3]) {
    await db.sets.add({
      id: i === 2 ? apDelSet2 : newId(), workoutExerciseId: apDelWe, sessionId: apDelSession,
      exerciseId: pwSquat.id, setIndex: i, weightKg: 60 + i, reps: 5, isWarmup: false,
      completedAt: apT + i, createdAt: apT, updatedAt: apT, deletedAt: null,
    });
  }
  await deleteSet(apDelSet2);
  await appendToSession({
    sessionId: apDelSession,
    exercises: [{ exerciseId: pwSquat.id, sets: [{ weightKg: 90, reps: 5 }] }],
  });
  const apDelSets = await listSetsByWorkoutExercise(apDelWe);
  eq('活着的还是「原来剩下的两组 + 新补的一组」', apDelSets.length, 3);
  eq('新组的 setIndex 是 4：count+1 会给 3，和活着的第 3 组撞号', apDelSets[2]!.setIndex, 4);
  eq('这一块里没有重号', new Set(apDelSets.map((s) => s.setIndex)).size, apDelSets.length);
  const apDelOrdered = await listSetsBySession(apDelSession);
  eq('排出来就是 1、3、4（第 2 组被软删了）', apDelOrdered.map((s) => s.setIndex).join(','), '1,3,4');
  eq('补到最后的那一组确实在整场最后', apDelOrdered[apDelOrdered.length - 1]?.weightKg, 90);

  // 抛错必须整次回滚：写半截比不写更糟
  const apCountsBefore = `${await db.sets.count()}/${await db.workoutExercises.count()}`;
  const apThrew = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return false;
    } catch {
      return true;
    }
  };
  check(
    '训练不存在时抛错',
    await apThrew(() =>
      appendToSession({
        sessionId: 'no-such-session',
        exercises: [{ exerciseId: pwSquat.id, sets: [{ weightKg: 1, reps: 1 }] }],
      }),
    ),
  );
  check(
    '动作解析不出来时抛错（哪怕前面那个动作块已经建好了）',
    await apThrew(() =>
      appendToSession({
        sessionId: apSession,
        exercises: [
          { exerciseId: plank.id, sets: [{ weightKg: 0, reps: 1 }] },
          { exerciseId: 'no-such-exercise', sets: [{ weightKg: 1, reps: 1 }] },
        ],
      }),
    ),
  );
  await deleteSession(apDelSession);
  check(
    '往已删除的训练里追加会抛错',
    await apThrew(() =>
      appendToSession({
        sessionId: apDelSession,
        exercises: [{ exerciseId: pwSquat.id, sets: [{ weightKg: 1, reps: 1 }] }],
      }),
    ),
  );
  eq(
    '抛错时 sets/workoutExercises 一张表都没多一行（事务回滚）',
    `${await db.sets.count()}/${await db.workoutExercises.count()}`,
    apCountsBefore,
  );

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
