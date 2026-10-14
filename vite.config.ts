import { defineConfig, type PluginOption } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import pkg from './package.json';

/**
 * 两种构建目标，靠 mode 区分（`vite build --mode native`）：
 *
 * - 默认（web）：照旧带 PWA —— service worker、manifest、根绝对路径。
 * - native：给 Capacitor 装壳用的，**一份 PWA 痕迹都不能留**。
 *
 * 为什么 native 不能带 PWA：WKWebView 里 `navigator.serviceWorker` 根本不存在，
 * dist/registerSW.js 的 `if ('serviceWorker' in navigator)` 会静默 no-op ——
 * 不报错，只是白搭一份 SW 和 manifest 进包；而 manifest 的 start_url/scope 都是
 * '/'，在 capacitor://localhost 下毫无意义。
 *
 * 为什么 native 用相对路径：web 构建产出的是 `/assets/xxx.js` 这类根绝对路径。
 * 在 app 里它会被解析成 capacitor://localhost/assets/xxx.js —— 恰好也能跑，
 * 但这依赖「scheme 不变且页面永远在根路径」这个隐含前提。相对路径没有这个隐患。
 *
 * 注意 `base` 只在返回的对象里按模式给，不动全局默认值：`npm run dev` 仍然是
 * web 那一套，浏览器的开发回路在第 1 阶段照常能用（第 2 阶段数据层换成 SQLite
 * 之后，浏览器回路才失去意义，那时 dev 会显示一行「只在设备上运行」）。
 */
export default defineConfig(({ mode }) => {
  const native = mode === 'native';

  const plugins: PluginOption[] = [react()];

  if (!native) {
    plugins.push(
      ...VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['icon.svg', 'icon-maskable.svg', 'apple-touch-icon.png'],
        manifest: {
          name: 'bbnote 健身记录',
          short_name: 'bbnote',
          description: '增肌减脂：身体数据与训练记录',
          lang: 'zh-CN',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          orientation: 'portrait',
          background_color: '#0b0b0f',
          theme_color: '#0b0b0f',
          icons: [
            // 普通图标：全出血方形，图形占满
            { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
            // maskable 必须用单独一份：Android 会按自己的形状裁切，
            // 图形要收进中心安全区，否则两侧的杠铃片会被切掉。
            // 这两份由图 pwa-*-maskable.png 提供，图形横向只占 56%（安全区上限 80%）
            { src: 'pwa-192-maskable.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
            { src: 'pwa-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
        workbox: {
          // 全部资源预缓存 —— 断网冷启动必须完整可用
          globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
          navigateFallback: 'index.html',
        },
      }),
    );
  }

  return {
    base: native ? './' : '/',
    plugins,
    // 版本号的单一来源是 package.json 的 version。返回对象只有一个，
    // 所以 web / native / 两个测试 harness 的 --ssr 构建 / vite dev 全都被注入。
    // 业务代码只从 src/lib/version.ts 里读它，别处不许直接用 __APP_VERSION__。
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
  };
});
