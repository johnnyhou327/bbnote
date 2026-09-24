import { useState } from 'react';
import { MUSCLE_GROUP_LABEL } from '../db/types';
import type { MuscleIntensity } from '../lib/calc';
import {
  ANTERIOR_SHAPES,
  BODY_VIEWBOX,
  GROUPS_ON_FIGURE,
  HEAT_RAMP,
  MUSCLE_TO_GROUP,
  NEUTRAL_FILL,
  POSTERIOR_SHAPES,
  heatColorOf,
  type MuscleKey,
  type MuscleShape,
} from './bodyData';

/**
 * 各部位训练热力图：正面 + 背面两张人体图，每块肌肉按「每周组数」着色。
 *
 * ## 当前没有被任何页面挂载
 *
 * 用户看过截图后决定**本版先不上人体图，留到下个版本**。统计页现在用一张
 * 纯文字表回答同一个问题（部位 / 每周组数 / 容量 / 占比）。
 *
 * 所以这个文件 + `bodyData.ts` 是**有意的留存**，不是忘了删的死代码：
 * 几何数据和映射是这次改版里最难补的部分，删掉下个版本要重来一遍。
 * 没有任何页面 import 它们，因此不会进打包产物，也不花运行时的钱 ——
 * 渲染套件里那一节直接拿 props 挂载它，和统计页长什么样无关，
 * 图哪天回来，那一节断言原样有效。
 *
 * ## 关键机制：颜色由**肌群**决定，不由多边形决定
 *
 * `colorOf` 收的是肌肉键，但它先查 `MUSCLE_TO_GROUP` 得到肌群，再去取那一档的
 * 颜色。所以同一肌群的全部多边形必然同色 —— 不需要任何跨区域同步，
 * 从结构上就不可能画成「左胸深蓝右胸浅蓝」。
 *
 * ## 图不可点
 *
 * 148pt 宽的身体上最小的一块大约 14×16pt，远低于 44pt 的触控标准。做成可点
 * 就是个在健身房单手操作时大概率点不中的控件。交互面是下面那张表格。
 *
 * ## 「色不是唯一线索」三条都做到了
 *
 * 文字图例、`看表格` 切换、每块多边形的 `<title>`。这是 chartUtils.ts 立的规矩 ——
 * 一张只靠颜色编码的图，对红绿色盲（男性约 8%）是不可读的。
 *
 * ## 图上没有位置的肌群必须另说
 *
 * 有氧和其他画不出来。它们**必须**在图下面那行文字里出现：只跑跑步机的人
 * 整本记录从「训练统计」里消失，那是遗漏导致的谎话，比一个不精确的数字更糟。
 */

/** 加权组数。整数就不带小数点 —— 「12 组」比「12.0 组」干净 */
function setsText(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * 垫底层的颜色，就是「未练到」那一档。
 *
 * 用它而不是另挑一个灰：这两件事说的是同一句话 —— 「这块没有训练刺激」。
 * 头颈用的是另一个色（NEUTRAL_FILL），那表达的是「不参与统计」，不是「没练」，
 * 所以它必须和这个灰分得开。
 */
const BODY_BASE = heatColorOf('none');

/** 图例：五个档位各一行，色块 + 名字 + 区间 */
function Legend() {
  return (
    <div className="bodyfig__legend">
      {HEAT_RAMP.map((stop) => (
        <div className="bodyfig__legend-item" key={stop.level}>
          <span className="bodyfig__swatch" style={{ background: stop.color }} />
          <span className="bodyfig__legend-label">{stop.label}</span>
          <span className="bodyfig__legend-hint">{stop.hint}</span>
        </div>
      ))}
    </div>
  );
}

/** 一张人体图。正面背面共用，区别只在数据源 */
function BodyView({
  shapes,
  colorOf,
  titleOf,
  levelOf,
  label,
}: {
  shapes: MuscleShape[];
  colorOf: (key: MuscleKey) => string;
  titleOf: (key: MuscleKey) => string;
  /** 档位挂在 data 属性上，渲染测试就不必靠颜色反推 */
  levelOf: (key: MuscleKey) => string;
  label: string;
}) {
  return (
    <svg
      className="bodyfig__svg"
      viewBox={`0 0 ${BODY_VIEWBOX.width} ${BODY_VIEWBOX.height}`}
      role="img"
      aria-label={label}
    >
      {/*
       * 垫底层：把所有多边形用「身体底色」加粗画一遍，数据层再叠在上面。
       *
       * 上游的几何数据在肌肉之间留了缝（胸骨那条竖线、脊柱、大腿与大腿之间），
       * 不垫底的话缝里露出的是**页面背景色**，人体图看起来像被切成碎块的机甲，
       * 而不是一具身体。垫一层以后缝里是身体底色，读起来是「肌肉之间有筋膜」，
       * 这本来就是解剖图的画法。
       *
       * 加粗到 3 是必须的：那些缝宽约 2 个坐标单位，细描边补不上。
       */}
      <g className="bodyfig__base">
        {shapes.flatMap((shape) =>
          shape.points.map((points, j) => (
            <polygon
              key={`${shape.muscle}-${j}`}
              points={points}
              fill={BODY_BASE}
              stroke={BODY_BASE}
              strokeWidth={3}
              vectorEffect="non-scaling-stroke"
              aria-hidden="true"
            />
          )),
        )}
      </g>
      <g className="bodyfig__data">
        {shapes.flatMap((shape) =>
          shape.points.map((points, j) => (
            <polygon
              key={`${shape.muscle}-${j}`}
              points={points}
              fill={colorOf(shape.muscle)}
              // 描边**跟着填充色走**，不是画一圈深色轮廓线。
              //
              // 用深色描边的版本我试过：60 多条肌肉边界全变成深色线，整个人体图
              // 看起来像一张「分成 60 块拼起来的机甲图」，而颜色反倒成了配角 ——
              // 这张图要表达的信息全在颜色里。同色描边让同一肌群的多边形糊成
              // 一整块（胸就是一整块胸，不是左胸右胸两瓣），相邻的不同档位之间
              // 也不再有黑线插一脚。
              stroke={colorOf(shape.muscle)}
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              data-muscle={shape.muscle}
              data-level={levelOf(shape.muscle)}
              // 66 个 <title> 全念一遍是噪音，屏蔽掉；下面那张表格是完整通道
              aria-hidden="true"
            >
              <title>{titleOf(shape.muscle)}</title>
            </polygon>
          )),
        )}
      </g>
    </svg>
  );
}

export function BodyFigure({
  intensity,
  setCount,
}: {
  /** 恒 9 项，来自 `muscleIntensity()` */
  intensity: MuscleIntensity[];
  /** 窗口内的原始组数。0 表示这段时间真的一次都没练 —— 要给出解释 */
  setCount: number;
}) {
  const [showTable, setShowTable] = useState(false);
  const byMuscle = new Map(intensity.map((row) => [row.muscle, row]));

  /** 肌肉键 → 它所属肌群的统计行。查不到 = 头颈这种不参与统计的部分 */
  const rowOf = (key: MuscleKey): MuscleIntensity | undefined => {
    const group = MUSCLE_TO_GROUP[key];
    return group === null ? undefined : byMuscle.get(group);
  };

  const colorOf = (key: MuscleKey): string => {
    const row = rowOf(key);
    return row ? heatColorOf(row.level) : NEUTRAL_FILL;
  };

  const titleOf = (key: MuscleKey): string => {
    const row = rowOf(key);
    if (!row) return `${key}（不参与统计）`;
    const stop = HEAT_RAMP.find((s) => s.level === row.level);
    return `${MUSCLE_GROUP_LABEL[row.muscle]} · ${stop?.label ?? ''} · ${row.setsPerWeek.toFixed(1)} 组/周`;
  };

  const levelOf = (key: MuscleKey): string => rowOf(key)?.level ?? 'neutral';

  /** 画不进人体图的肌群（有氧、其他） */
  const offFigure = intensity.filter((row) => !GROUPS_ON_FIGURE.includes(row.muscle));

  if (showTable) {
    return (
      <div className="bodyfig">
        <button className="btn btn--ghost bodyfig__toggle" onClick={() => setShowTable(false)}>
          看人体图
        </button>
        <table className="bodyfig__table">
          <thead>
            <tr>
              <th>部位</th>
              <th className="num">每周组数</th>
              <th className="num">总组数</th>
              <th className="num">状态</th>
            </tr>
          </thead>
          <tbody>
            {intensity.map((row) => (
              <tr key={row.muscle}>
                <td>
                  <span
                    className="bodyfig__swatch bodyfig__swatch--inline"
                    style={{ background: heatColorOf(row.level) }}
                  />
                  {MUSCLE_GROUP_LABEL[row.muscle]}
                  {!GROUPS_ON_FIGURE.includes(row.muscle) && (
                    <span className="bodyfig__table-note"> 不上图</span>
                  )}
                </td>
                <td className="num">{row.setsPerWeek > 0 ? row.setsPerWeek.toFixed(1) : '—'}</td>
                <td className="num">{row.sets > 0 ? setsText(row.sets) : '—'}</td>
                <td className="num bodyfig__state">
                  {HEAT_RAMP.find((s) => s.level === row.level)?.label ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="bodyfig__note">
          兼练肌群按半组计入 —— 卧推的每一组给肩和手臂各算 0.5 组。所以「总组数」加起来
          会大于实际练的组数：它衡量的是训练刺激分给了谁，不是做了多少功。
        </div>
      </div>
    );
  }

  return (
    <div className="bodyfig">
      <div className="bodyfig__views" role="group" aria-label="各部位训练热力图">
        <BodyView
          shapes={ANTERIOR_SHAPES}
          colorOf={colorOf}
          titleOf={titleOf}
          levelOf={levelOf}
          label="正面"
        />
        <BodyView
          shapes={POSTERIOR_SHAPES}
          colorOf={colorOf}
          titleOf={titleOf}
          levelOf={levelOf}
          label="背面"
        />
      </div>

      {setCount === 0 && (
        <div className="bodyfig__hint">这段时间没有训练记录，所以整个人体图都是灰的。</div>
      )}

      {offFigure.length > 0 && (
        <div className="bodyfig__off">
          {offFigure
            .map((row) => `${MUSCLE_GROUP_LABEL[row.muscle]} ${row.setsPerWeek.toFixed(1)} 组/周`)
            .join(' · ')}
          <span className="bodyfig__table-note"> 不画在人体图上</span>
        </div>
      )}

      <Legend />

      <button className="btn btn--ghost bodyfig__toggle" onClick={() => setShowTable(true)}>
        看表格
      </button>
    </div>
  );
}
