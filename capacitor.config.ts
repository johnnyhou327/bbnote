import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor 装壳配置。
 *
 * appId 一旦定下就**永远不要再改**。免费个人签名下换 id 等于换了一个 app：
 * iOS 按 bundle id 分配容器，旧容器里的 IndexedDB 不会跟过来，用户看到的就是
 * 「数据丢了」。7 天签名到期后重装也必须用同一个 id，否则同样丢。
 */
const config: CapacitorConfig = {
  appId: 'com.jhou.bbnote',
  appName: 'bbnote',
  webDir: 'dist',

  // WebView 的底色，取的是 global.css 里的 --bg。默认是白的，
  // 启动、转屏、键盘弹出撑开页面时会闪一下白
  backgroundColor: '#0b0b0f',

  // 双指缩放关掉。默认本来就是 false，这里显式写出来是为了说明这是**有意**的：
  // 本应用是一套固定布局，放大只会让顶栏和底部标签栏错位。
  // 输入框聚焦时的自动放大是另一回事，那条由 global.css 里「输入框字号 16px」挡着，
  // 不要去调小那个字号
  zoomEnabled: false,

  ios: {
    // 必须 'never'。Capacitor 默认会自动给 WebView 加 content inset，而本应用
    // 自己处理安全区（global.css 的 body{position:fixed;inset:0} 配
    // env(safe-area-inset-*)）。两套叠加会把顶部栏往下推、底部输入栏压到屏幕外
    contentInset: 'never',
  },
};

export default config;
