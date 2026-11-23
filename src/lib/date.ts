import type { DateStr, Millis } from '../db/types';

/** 本地日期 → 'YYYY-MM-DD'。刻意不用 toISOString()，那是 UTC，晚上录入会串到前一天 */
export function toDateStr(d: Date): DateStr {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function todayStr(): DateStr {
  return toDateStr(new Date());
}

/**
 * 按生日算到 `on` 这一天的周岁。生日没填、格式不对、日期不存在、生日在未来 → null。
 *
 * 2 月 29 日出生的人：非闰年**3 月 1 日**才长一岁（2 月 28 日不算）。
 * 所以这里只比较 (月, 日) 元组，不把 2/29 补成 2/28 —— 补了会在平年提前一天。
 */
export function ageOn(birthday: DateStr, on: Date): number | null {
  const [ys, ms, ds] = birthday.split('-');
  const y = Number(ys);
  const m = Number(ms);
  const d = Number(ds);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  // 校验这一天真实存在（2 月 30 日这种手输/脏数据不该被当成 3 月 2 日）
  const birth = new Date(y, m - 1, d);
  if (birth.getFullYear() !== y || birth.getMonth() !== m - 1 || birth.getDate() !== d) return null;

  const tm = on.getMonth() + 1;
  const td = on.getDate();
  let age = on.getFullYear() - y;
  if (tm < m || (tm === m && td < d)) age -= 1;
  return age >= 0 ? age : null;
}

/**
 * 备份文件名 `bbnote-backup-YYYY-MM-DD.json`。
 *
 * 必须走 `toDateStr`（本地日期），不能图省事写 `toISOString().slice(0, 10)` ——
 * 那是 UTC。本机在 +0800 下，每天 00:00–08:00 导出的备份会被命名成「前一天」，
 * 跟文件内容里那些本地日期自相矛盾；更实际的后果是跨这个边界的两份备份
 * **同名互相覆盖**，而这个文件的全部意义就是当数据安全网。
 */
export function backupFilename(at: Date): string {
  return `bbnote-backup-${toDateStr(at)}.json`;
}

/** 'YYYY-MM-DD' → 本地零点的 Date */
export function fromDateStr(s: DateStr): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** 周一为一周之首。ISO 周是健身统计的惯例，也符合中文语境里「这周练了几次」的直觉 */
export function startOfWeek(d: Date): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = r.getDay(); // 0=周日
  const diff = dow === 0 ? -6 : 1 - dow;
  r.setDate(r.getDate() + diff);
  return r;
}

export function addDays(d: Date, n: number): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() + n);
  return r;
}

/** '2026-W39' 形式的周标识，作为按周分组的 key */
export function weekKey(d: Date): string {
  const monday = startOfWeek(d);
  return toDateStr(monday);
}

/** 生成最近 n 周的起点列表，由旧到新。图表 x 轴用 */
export function recentWeekStarts(n: number, from = new Date()): Date[] {
  const thisMonday = startOfWeek(from);
  const out: Date[] = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(addDays(thisMonday, -7 * i));
  }
  return out;
}

/**
 * 最近 n 天的时间窗，**半开区间** `[from, to)`。
 *
 * `to` 是「明天」的本地零点而不是此刻：把 `to` 定成 `new Date()` 的话，
 * 今天刚记的那组是否落在窗口内就取决于调用发生在几分几秒 —— 同一份数据，
 * 早上打开和晚上打开统计出来不一样。取整到天就没有这个问题。
 *
 * 全部走 `addDays`，**绝不用 `toISOString().slice(0, 10)`**：那是 UTC，
 * 在 +0800 下会把当天 00:00–08:00 之间的一切算到前一天去。这个仓库里
 * 已经有两处这么写了（GoalsScreen），不新增第三处。
 *
 * n=1 表示「今天这一天」：[今天 00:00, 明天 00:00)。
 */
export function recentDayRange(days: number, from = new Date()): { from: Date; to: Date } {
  const today = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  return { from: addDays(today, -(days - 1)), to: addDays(today, 1) };
}

export function daysBetween(a: DateStr | Date, b: DateStr | Date): number {
  const da = typeof a === 'string' ? fromDateStr(a) : a;
  const db = typeof b === 'string' ? fromDateStr(b) : b;
  return Math.round((db.getTime() - da.getTime()) / 86_400_000);
}

/** 「今天 / 昨天 / 3天前 / 9月15日」—— 训练列表里比裸日期好读 */
export function humanDay(ms: Millis | DateStr): string {
  const d = typeof ms === 'number' ? new Date(ms) : fromDateStr(ms);
  const diff = daysBetween(toDateStr(d), todayStr());
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff === 2) return '前天';
  if (diff > 0 && diff < 7) return `${diff}天前`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 档案里用的绝对日期：今年的写「M月D日」，往年的补上年份。
 *
 * 成就档案里的日期是「什么时候发生的」，不是「离今天多久」——
 * `humanDay` 的「昨天/3天前」只适合列表里的最近记录。
 */
export function shortDay(ms: Millis | DateStr): string {
  const d = typeof ms === 'number' ? new Date(ms) : fromDateStr(ms);
  const md = `${d.getMonth() + 1}月${d.getDate()}日`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}年${md}`;
}

export function formatDuration(ms: Millis): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  if (totalMin < 60) return `${totalMin} 分钟`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

export function formatTime(ms: Millis): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatClock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}
