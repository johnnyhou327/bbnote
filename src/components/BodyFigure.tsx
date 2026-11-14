import { MUSCLE_GROUP_LABEL } from '../db/types';
import type { MuscleIntensity } from '../lib/calc';
import {
  ANTERIOR_SHAPES,
  BODY_VIEWBOX,
  GROUPS_ON_FIGURE,
  MUSCLE_TO_GROUP,
  POSTERIOR_SHAPES,
  heatColorOf,
  heatRamp,
  neutralFill,
  type MuscleKey,
  type MuscleShape,
} from './bodyData';

/**
 * 各部位训练热力图：正面 + 背面两张人体图，每块肌肉按「每周组数」着色。
 *
 * 挂在「历史 → 统计」里，图下面紧跟一张 9 行的表。
 *
 * ## 组件自己不带表格，也没有「看表格」的开关
 *
 * 组件原先自带一张表和一个切换按钮。现在那张表回到了统计页里，就在图下面
 * 一张卡上 —— 因为**图答不了的两个问题（容量、占比）只有表里才有**，
 * 也就是说表不是图的另一种画法，是它的补充。做成切换的话，用户想知道
 * 「胸红了，到底练了多少」还得先点一下；而且切换的另一头必然是第二张
 * 几乎同内容的表（同样的 9 行、同样的顺序，对着两张表找同一个部位，
 * 正是上一个版本删掉的那类重复）。
 *
 * 于是「色不是唯一线索」由三件一起满足：图例给色阶的含义、表格给每个部位的
 * 档位文字、每块多边形还有 `<title>`。图本身仍然不可点。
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
 * 有氧和其他画不出来。窗口内真有组数的，**必须**在图下面那行文字里出现：
 * 只跑跑步机的人整本记录从「训练统计」里消失，那是遗漏导致的谎话，比一个
 * 不精确的数字更糟。0 组的不列 —— 理由写在 `offFigure` 那儿。
 */

/**
 * 图例：五个档位各一行，色块 + 名字 + 区间。
 *
 * 「垫底层」不在这里定成模块级常量 —— 颜色按主题取，模块级求值会把
 * 第一次读到的主题色永久冻住，切主题后人体图还是旧配色。
 */
function Legend() {
  return (
    <div className="bodyfig__legend">
      {heatRamp().map((stop) => (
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
  // 垫底层的颜色，就是「未练到」那一档。用它而不是另挑一个灰：这两件事说的是
  // 同一句话 ——「这块没有训练刺激」。头颈用的是另一个色（neutralFill），
  // 那表达的是「不参与统计」，不是「没练」，所以它必须和这个灰分得开。
  // 每次渲染现取，换主题后不会停在旧配色上
  const baseColor = heatColorOf('none');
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
              fill={baseColor}
              stroke={baseColor}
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
  const byMuscle = new Map(intensity.map((row) => [row.muscle, row]));

  /** 肌肉键 → 它所属肌群的统计行。查不到 = 头颈这种不参与统计的部分 */
  const rowOf = (key: MuscleKey): MuscleIntensity | undefined => {
    const group = MUSCLE_TO_GROUP[key];
    return group === null ? undefined : byMuscle.get(group);
  };

  const colorOf = (key: MuscleKey): string => {
    const row = rowOf(key);
    return row ? heatColorOf(row.level) : neutralFill();
  };

  const titleOf = (key: MuscleKey): string => {
    const row = rowOf(key);
    if (!row) return `${key}（不参与统计）`;
    const stop = heatRamp().find((s) => s.level === row.level);
    return `${MUSCLE_GROUP_LABEL[row.muscle]} · ${stop?.label ?? ''} · ${row.setsPerWeek.toFixed(1)} 组/周`;
  };

  const levelOf = (key: MuscleKey): string => rowOf(key)?.level ?? 'neutral';

  /**
   * 画不进人体图的肌群（有氧、其他），**只留窗口内真有组数的**。
   *
   * 全列的话，一个不跑步的人每次打开统计都会看到「有氧 0.0 组/周 · 其他 0.0 组/周」；
   * 而窗口内一次都没练的时候，这行零会紧跟着图里那句「这段时间没有训练记录」，
   * 把同一件事再说一遍。
   *
   * 不算「静默丢掉」：下面那张表 9 行始终都在，有氧和其他各占一行。省掉的只是
   * 图下面这行提示里多余的 0 —— 这行字存在的理由是「有组数、但画不出来」。
   */
  const offFigure = intensity.filter(
    (row) => !GROUPS_ON_FIGURE.includes(row.muscle) && row.sets > 0,
  );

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
    </div>
  );
}
