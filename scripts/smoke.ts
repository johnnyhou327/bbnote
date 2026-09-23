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

import { db } from '../src/db/db';
import {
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
  getExerciseHistory,
  getLastSessionTemplate,
  getMeasureType,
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
  removeWorkoutExercise,
  renameComponentLabel,
  setActiveProvider,
  setMeasureTypeTracked,
  startSession,
  startSessionWithExercises,
  updateMeasureType,
  updateSession,
  updateSet,
  upsertBodyMetric,
  upsertMeasure,
} from '../src/db/repo';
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
  bmi,
  computeRecord,
  detectPR,
  estimate1RM,
  goalProgress,
  movingAverage,
  totalVolume,
  weeklyBuckets,
} from '../src/lib/calc';
import { addDays, backupFilename, humanDay, startOfWeek, toDateStr, weekKey } from '../src/lib/date';
import type { Goal, SetEntry } from '../src/db/types';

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
