/**
 * 平台判定缝：整个应用里「现在跑在原生容器里还是网页里」的唯一答案来源。
 *
 * 为什么要专门开一条缝，而不是各处自己去问 Capacitor：
 *
 * 1. **模块顶层绝不能静态 import 任何 Capacitor 包。** 两个 Node harness
 *    （scripts/smoke.ts、scripts/render.tsx）是用 `vite build --ssr` 打包的，
 *    SSR 构建会把裸 import 外置 —— 静态引入等于让 harness 一启动就求值
 *    @capacitor/core 的 registerPlugin。所以探测走运行时 + 动态 import()，
 *    让 Vite 把它切成一个只在原生分支才求值的 chunk。
 *
 * 2. **必须能被测试翻转。** 原生与网页两条分支的文案是相反的：设置页那条
 *    「请先添加到主屏幕」在原生 app 里是错的（用户已经有主屏幕图标了），
 *    export 通路也是两套。而 render.tsx 的纪律是「先 setGlobal，再动态 import
 *    App」。若 isNative() 只有真机上才可能为真，那条断言会继续通过 ——
 *    断言通过而应用是错的，是最糟的组合。
 *
 * 判定结果放在全局而不是模块变量：harness 可以在 import App **之前**写它，
 * 不必先拿到本模块的引用。
 */

/** 用带前缀的字符串，避免和页面上的其它全局撞名 */
const FLAG = '__bbnote_isNative';

/**
 * 探测真实平台。main.tsx 在启动时 await 一次，之后全局标志就一直是确定的。
 *
 * 取不到 @capacitor/core（浏览器、Node harness、或包加载失败）一律按网页处理。
 * 这也意味着「没探测过」和「确实在网页里」都读到 false —— 无害，因为
 * main.tsx 是先 await 探测再 createRoot().render()，组件永远在探测之后才跑。
 */
export async function detectNative(): Promise<boolean> {
  try {
    const { Capacitor } = await import('@capacitor/core');
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/** 写入判定结果。main.tsx 启动时调；测试直接调它就能翻转分支 */
export function setNative(value: boolean): void {
  (globalThis as unknown as Record<string, unknown>)[FLAG] = value;
}

export function isNative(): boolean {
  return (globalThis as unknown as Record<string, unknown>)[FLAG] === true;
}
