/**
 * App 版本号 —— 全 app 唯一的取值处。
 *
 * 值的来源是 `package.json` 的 `version`，由 `vite.config.ts` 的 `define`
 * 在**构建期**静态替换进来（`__APP_VERSION__` 就是那一处注入）。
 * 这是全仓库**唯一**读 `__APP_VERSION__` 的文件：别处一律 `import { APP_VERSION }`，
 * 这样将来换注入方式（比如改成从 Capacitor 原生层读）只用改这一个地方。
 *
 * **脱离 vite 会炸**：`node -e "require('./src/lib/version.ts')"`、
 * 或把源码喂给别的打包器而不带 define，都会在这里抛 `ReferenceError:
 * __APP_VERSION__ is not defined` —— 那是构建配置丢了，不是运行期异常，别去 catch。
 *
 * 改版本号请用 `node scripts/version.mjs <新版本号>`，它会一次改掉
 * package.json 和 iOS 工程的 MARKETING_VERSION；smoke 里有一条断言把
 * 这两处和这里钉在一起，飘了就红。
 */

/** 形如 `1.3.0`。iOS 工程里对应 MARKETING_VERSION，两者由 smoke 的断言守住 */
export const APP_VERSION: string = __APP_VERSION__;
