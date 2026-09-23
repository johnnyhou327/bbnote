/**
 * ⚠️ 冻结的参考实现 —— 永远不要编辑这个文件。
 *
 * 这是原生化改造（Capacitor 装壳 + 数据层换成 SQLite）之前的 Dexie 建库代码，
 * 逐字节复制自 git 提交 e8fb97d 的 src/db/db.ts。与原件相比只做了三处改动：
 *
 *   1. 加了这段头注释；
 *   2. import 路径 ./types → ../../src/db/types；
 *   3. 数据库名 'bbnote' → 'bbnote-legacy-oracle'（理由见下）。
 *
 * 为什么要改名：分段移植（S1–S7）期间，尚未搬走的那些表仍由 src/db/db.ts 的
 * 'bbnote' 实例读写。两个 Dexie 实例若同名，就共用同一个 IndexedDB 存储区 ——
 * oracle 读到的将是新实现自己写进去的数据，差分测试会退化成「拿应用和自己比」，
 * 永远通过。所以不要把这个名字改回去。
 *
 * 上面版本号与索引的声明一并冻结：它们就是行映射与唯一约束的依据。特别是
 * bodyMetrics 的 &date 与 measures 的 &[typeId+date] 都**不含 deletedAt**，
 * upsertBodyMetric / upsertMeasure 正是靠这一点去查找并复活软删除的行。
 *
 * 与 src/db/repo.ts 的副本关系：那一个 import 的是本文件，不是 src/db/db.ts。
 */

import Dexie, { type Table } from 'dexie';
import type {
  AIMessage,
  AIProvider,
  AIThread,
  AppSettings,
  BodyMetric,
  Exercise,
  Goal,
  ID,
  Measure,
  MeasureType,
  MetaKV,
  SetEntry,
  WorkoutExercise,
  WorkoutSession,
} from '../../src/db/types';

/**
 * 索引不是预先铺的，每一个都对应一个真实查询：
 *
 *  体重趋势图           bodyMetrics.&date          顺序读
 *  「继续上次训练」      sessions.status
 *  一次训练的全部组      sets.sessionId
 *  某动作全部历史组      sets.exerciseId            （算 PR、看 e1RM 进展）
 *  某动作按时间取组      sets.[exerciseId+completedAt]
 *  最近 N 周训练容量     sets.completedAt          范围查询
 *  一次训练按顺序取组    sets.[sessionId+completedAt]
 *  动作选择器搜索        exercises.name / muscleGroup
 *  某指标的历史         measures.typeId            （趋势图、删除守卫）
 *  某天记了哪些指标      measures.date             （记录弹层的回填）
 *  某指标某天的值        measures.&[typeId+date]   upsert 查找 + 一天一项的唯一约束
 *  一个会话的全部消息    aiMessages.threadId       打开会话时按 seq 排序
 */
export class BBNoteDB extends Dexie {
  exercises!: Table<Exercise, ID>;
  sessions!: Table<WorkoutSession, ID>;
  workoutExercises!: Table<WorkoutExercise, ID>;
  sets!: Table<SetEntry, ID>;
  bodyMetrics!: Table<BodyMetric, ID>;
  goals!: Table<Goal, ID>;
  measureTypes!: Table<MeasureType, ID>;
  measures!: Table<Measure, ID>;
  aiProviders!: Table<AIProvider, ID>;
  aiThreads!: Table<AIThread, ID>;
  aiMessages!: Table<AIMessage, ID>;
  meta!: Table<MetaKV, string>;
  settings!: Table<AppSettings, string>;

  constructor() {
    super('bbnote-legacy-oracle');

    this.version(1).stores({
      exercises: 'id, name, muscleGroup, isArchived, updatedAt',
      sessions: 'id, startedAt, status, updatedAt',
      workoutExercises: 'id, sessionId, exerciseId, [sessionId+order], updatedAt',
      sets:
        'id, sessionId, exerciseId, workoutExerciseId, ' +
        '[exerciseId+completedAt], [sessionId+completedAt], completedAt, updatedAt',
      bodyMetrics: 'id, &date, updatedAt',
      goals: 'id, status, metric, updatedAt',
      meta: 'key',
      settings: 'id',
    });

    // v2：身体指标。只声明新增的表 —— Dexie 会把 v1 的 schema 合并上来，
    // 旧表和已存数据原样保留，不需要 .upgrade()，也没有任何东西要转换。
    // 重复声明 v1 的表没有好处，一旦写错一个字符反而变成一次真实的索引迁移。
    // measureTypes 不建 sortOrder / isTracked 索引：整表只有十几行，
    // 和 listExercises 一样读进内存再排，索引反而是白占。
    this.version(2).stores({
      measureTypes: 'id, updatedAt',
      measures: 'id, typeId, date, &[typeId+date], updatedAt',
    });

    // v3：AI 助手。规矩同 v2 —— 只声明新增的三张表，Dexie 把 v1/v2 合并上来。
    // 三张表都是几百行以内的小表，按 v2 的规矩整表/整会话读出、内存里排序，
    // 不额外铺索引。
    //
    // 特别不给 aiMessages 建 &[threadId+seq] 唯一索引：唯一索引不认 deletedAt，
    // 被软删除的消息仍占着那个位置，而调用方写的是 void appendAIMessage(...)，
    // 撞上 ConstraintError 会被静默吞掉 —— 就是 upsertBodyMetric 注释里
    // 记的那个病。seq 的正确性靠事务内取 max+1 保证，不靠索引。
    this.version(3).stores({
      aiProviders: 'id, updatedAt',
      aiThreads: 'id, updatedAt',
      aiMessages: 'id, threadId, updatedAt',
    });
  }
}

export const db = new BBNoteDB();
