/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

// 构建期由 vite.config.ts 的 define 注入（值 = package.json 的 version）。
// 直接读它的地方只有 src/lib/version.ts，业务代码请从那里 import。
declare const __APP_VERSION__: string;
