import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { bootstrap } from './db/repo';
import { detectNative, setNative } from './lib/platform';
import { applyTheme, getThemeId } from './lib/theme';
import './styles/global.css';

const root = document.getElementById('root');
if (!root) throw new Error('找不到 #root 挂载点');

/**
 * 启动顺序：先判定平台 → 再完成数据初始化 → 最后才挂载界面。
 *
 * 平台判定必须在这里 await 掉，不能留给组件各自去问：isNative() 是同步读取的，
 * 组件一跑就得拿到确定值。否则设置页那条「请先添加到主屏幕」会先闪一下再消失，
 * 或者反过来 —— 在原生 app 里一直挂着，让用户去添加一个他已经有的主屏幕图标。
 *
 * 数据初始化也要先完成：顺序反过来的话，各页面会在动作库播种完成前就发起查询，
 * 首屏出现一下空状态再跳成有数据，闪一下反而显得像出了故障。
 */
async function boot(): Promise<void> {
  setNative(await detectNative());

  // index.html 的内联脚本已经把 data-theme 挂上了（防首帧闪色）；
  // 这里再走一遍是补上 meta theme-color、状态栏和 localStorage 的规范化
  applyTheme(getThemeId());

  try {
    await bootstrap();
  } catch (err) {
    // 数据库初始化失败不该白屏 —— 至少让用户看到发生了什么
    console.error('数据库初始化失败', err);
  }

  createRoot(root as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
