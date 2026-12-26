import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// 主进程已在 loadFile 前按持久化偏好设置 nativeTheme.themeSource，
// 渲染器首帧挂载前同步对齐 data-theme，彻底杜绝深色冷启动白闪（FOUC）
if (typeof document !== 'undefined' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  document.documentElement.dataset.theme = window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
