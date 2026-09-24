import { useState } from 'react';
import type { DateStr } from '../db/types';
import { addDays, fromDateStr, startOfWeek, toDateStr, todayStr } from '../lib/date';

/**
 * 月历。历史页「日历」那一栏的时间维度入口。
 *
 * ## 周一开头，和 `startOfWeek` 同一条约定
 *
 * 统计口径里「本周」是周一起算的。日历要是从周日起，
 * 同一屏上就会有两套「一周」，用户没法把两边对上。
 *
 * ## 恒定 42 格（6 行 × 7 列）
 *
 * 不管这个月是 4 行还是 6 行都画满 42 格。月行数变了布局高度就变，
 * 翻月份时下面的训练列表会跟着上下跳，点「下个月」大概率点空。
 *
 * ## 只标「练过 / 没练过」，不做容量深浅
 *
 * 按「当月最大值」归一化出来的深浅每个月含义都在变 —— 上个月 8 吨是深色，
 * 这个月练得少，6 吨也变成深色了。是个会骗人的刻度。密度已经能从实心格的
 * 分布看出来，具体练了多少点一下就有。
 */

/** 周一起。和 `startOfWeek` 的 diff 算法必须一致，改一处就要改另一处 */
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

/** 固定 42 格 = 6 行。见头注释 */
const CELLS = 42;

export interface DayMark {
  /** 这一天练了几次。两次以上会在日期下面点一个点 */
  count: number;
}

/** 某个 'YYYY-MM-DD' 所在月份的 1 号 */
function firstOfMonth(day: DateStr): Date {
  const d = fromDateStr(day);
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

export function CalendarMonth({
  marks,
  selected,
  onSelect,
}: {
  /** key 是 'YYYY-MM-DD'。不在表里的日期就是没练过 */
  marks: Map<DateStr, DayMark>;
  /** 选中哪天。受控 —— 「默认选中最近一次训练那天」是调用方的决定 */
  selected: DateStr;
  onSelect: (day: DateStr) => void;
}) {
  // 显示哪个月是日历自己的事，不用调用方操心。
  // 初值取选中那天所在月，所以打开历史页直接落在最近一次训练那个月
  const [month, setMonth] = useState(() => firstOfMonth(selected));
  const today = todayStr();

  const first = firstOfMonth(toDateStr(month));
  // 网格第一格是「1 号所在那一周的周一」，可能落在上个月
  const gridStart = startOfWeek(first);

  const move = (delta: number) =>
    setMonth((m) => new Date(m.getFullYear(), m.getMonth() + delta, 1));

  const days = Array.from({ length: CELLS }, (_, i) => addDays(gridStart, i));

  return (
    <div className="cal">
      <div className="cal__head">
        <button className="cal__nav" onClick={() => move(-1)} aria-label="上个月">
          ‹
        </button>
        {/* 标题本身是个按钮：翻出去好几个月之后，一次点击就能回到今天。
            只给「‹ ›」的话，回今天要点很多下 */}
        <button className="cal__month" onClick={() => setMonth(firstOfMonth(today))}>
          {month.getFullYear()}年{month.getMonth() + 1}月
        </button>
        <button className="cal__nav" onClick={() => move(1)} aria-label="下个月">
          ›
        </button>
      </div>

      <div className="cal__week" aria-hidden="true">
        {WEEKDAYS.map((w) => (
          <span key={w} className="cal__weekday">
            {w}
          </span>
        ))}
      </div>

      <div className="cal__grid">
        {days.map((d) => {
          const key = toDateStr(d);
          const mark = marks.get(key);
          const inMonth = d.getMonth() === month.getMonth() && d.getFullYear() === month.getFullYear();
          const cls = [
            'cal__day',
            !inMonth && 'cal__day--out',
            mark && 'cal__day--trained',
            key === today && 'cal__day--today',
            key === selected && 'cal__day--on',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={key}
              className={cls}
              // 读屏只念数字会不知道这是哪个月、练没练过
              aria-label={`${d.getMonth() + 1}月${d.getDate()}日${
                mark ? `，训练 ${mark.count} 次` : '，没有训练'
              }${key === today ? '，今天' : ''}`}
              aria-pressed={key === selected}
              onClick={() => {
                // 点到上/下个月露出来的那几格时跟着翻月，否则选中的那天
                // 会落在看不见的月份里 —— 日历上什么都没变，下面的列表却换了
                if (!inMonth) setMonth(firstOfMonth(key));
                onSelect(key);
              }}
            >
              <span className="cal__num">{d.getDate()}</span>
              {mark && mark.count > 1 && <span className="cal__dot" />}
            </button>
          );
        })}
      </div>

      <div className="cal__legend">
        <span className="cal__key cal__key--trained" aria-hidden="true" />
        <span>练过的日子</span>
        <span className="cal__key cal__key--today" aria-hidden="true" />
        <span>今天</span>
      </div>
    </div>
  );
}
