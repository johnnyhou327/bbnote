/**
 * 同一天里第几次训练 —— 界面和 AI 助手共用的一套说法。
 *
 * ## 为什么要有「第几次」
 *
 * 一天练两次是常事（早上一次晚上一次），而训练记录里**没有任何字段能把它们分开**：
 * `WorkoutSession` 只有 id、时间戳和一个可选标题，两条未命名记录的标题都是空串。
 * 界面上两行长得一模一样，AI 助手那边更是连 sessionId 都拿不到，
 * 于是用户说「补录到 9 月 26 日那次训练里」时，模型**没有办法指认是哪一次**，
 * 只能退回去新建一次训练 —— 这正是 2026-10-14 真机上暴露的那个问题。
 *
 * ## 为什么是推导出来的，不是存下来的
 *
 * 序号 = 「当天按开始时间排序的下标」，是个纯粹的派生量。把它存成字段就要迁移、
 * 要在新建和软删时维护、还会和真实顺序漂移；推导出来的序号**对已有的历史数据
 * 自动成立**，一行迁移代码都不用写，也不可能对不上。
 *
 * ## 和「哪一天」的口径
 *
 * 一天一律按 `startedAt` 算，与历史页的日历分组（HistoryScreen）和按周统计
 * （calc 的 sessionsPerWeek / sessionTimeTotals）一致。刻意不用
 * `endedAt ?? startedAt`：跨午夜的训练（23:50 开始、00:20 结束）会因此被算到
 * 第二天去，于是「界面上写在 9-26、模型看到的是 9-27、序号按 9-26 数」自相矛盾。
 */

import type { DateStr, ID, Millis } from '../db/types';
import { toDateStr } from './date';

/**
 * 算编号需要的三样。刻意不收 `WorkoutSession`：
 * 这个模块要同时给 db 层和界面用，收窄成结构类型就不必反向依赖 db。
 */
export interface LabelInput {
  id: ID;
  startedAt: Millis;
  title?: string;
}

export interface SessionLabel {
  id: ID;
  /** 归属的那一天，'YYYY-MM-DD' */
  day: DateStr;
  /** 当天第几次，1 起（1 = 当天最早的那次） */
  which: number;
  /** 当天一共有几次。等于 1 时 `label` 不带序号 */
  dayCount: number;
  /** 展示用的中文，如「训练（第 2 次）」 */
  label: string;
}

/** 没有标题时的兜底名，与历史页原来的写法一致 */
function baseTitle(s: LabelInput): string {
  const t = s.title?.trim();
  return t ? t : '训练';
}

/**
 * 按天分组，每组内按开始时间**升序**（所以下标 + 1 就是「第几次」）。
 *
 * 这是全模块唯一的排序实现：`buildSessionLabels` 和写工具的目标解析都走它，
 * 两处各排一遍迟早会排成两个结果。
 */
export function groupByDay(sessions: LabelInput[]): Map<DateStr, LabelInput[]> {
  const out = new Map<DateStr, LabelInput[]>();
  for (const s of sessions) {
    const day = toDateStr(new Date(s.startedAt));
    const arr = out.get(day);
    if (arr) arr.push(s);
    else out.set(day, [s]);
  }
  for (const arr of out.values()) {
    // 次序靠 id 兜底，不是一个可有可无的讲究：AI 补录的会话
    // `startedAt === endedAt === 当天中午`（见 repo 的 logWorkout），
    // 同一天补录两次就得到两个开始时间**一模一样**的会话。
    // 只按 startedAt 排的话，「哪次算第 2 次」取决于底层遍历顺序，
    // 同一次问话两次读出来可能给出相反的答案 —— 模型说「加到第 2 次」，
    // 落下去却进了另一次。id 是 UUID，取出来的次序本身是任意的，
    // 但它是确定的：同一个库、同样的数据，永远数出同一个编号。
    arr.sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  return out;
}

/**
 * 一次算出全部会话的编号，避免调用点各自数一遍。
 *
 * **喂进来的必须是完整的一份会话列表**（`listSessions()`），不能是
 * `getWorkoutLogInRange` 的返回值：那个函数只返回「窗口内有组的会话」，
 * 一次刚开的、还没记组的训练会让两边的序号差一位 —— 模型说「第 2 次」，
 * 写进去的是另一次。
 */
export function buildSessionLabels(sessions: LabelInput[]): Map<ID, SessionLabel> {
  const out = new Map<ID, SessionLabel>();
  for (const [day, list] of groupByDay(sessions)) {
    list.forEach((s, i) => {
      const which = i + 1;
      const base = baseTitle(s);
      out.set(s.id, {
        id: s.id,
        day,
        which,
        dayCount: list.length,
        // 当天只有一次时不带序号：「第 1 次」在独苗身上是噪音，
        // 而且会让所有历史记录一夜之间多出一个后缀
        label: list.length > 1 ? `${base}（第 ${which} 次）` : base,
      });
    });
  }
  return out;
}

/**
 * 真有开始时刻的训练才返回钟点，否则 null。
 *
 * AI 补录的会话 `startedAt === endedAt === 当天中午`（见 repo 的 logWorkout），
 * 对着它显示「12:00 开始」是在编一个用户从没在过的时刻。判断依据是
 * 「结束晚于开始」—— 只有真正计时练过的训练才有真实的钟点。
 */
export function realStartTime(s: {
  startedAt: Millis;
  endedAt?: Millis | null;
}): Millis | null {
  const end = s.endedAt ?? null;
  return end !== null && end > s.startedAt ? s.startedAt : null;
}
