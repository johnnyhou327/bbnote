import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { bootstrap } from './db/repo';
import './styles/global.css';

const root = document.getElementById('root');
if (!root) throw new Error('找不到 #root 挂载点');

/**
 * 先完成数据初始化再挂载界面。
 * 顺序反过来的话，各页面会在动作库播种完成前就发起查询，
 * 首屏出现一下空状态再跳成有数据，闪一下反而显得像出了故障。
 */
bootstrap()
  .catch((err) => {
    // 数据库初始化失败不该白屏 —— 至少让用户看到发生了什么
    console.error('数据库初始化失败', err);
  })
  .finally(() => {
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  });
