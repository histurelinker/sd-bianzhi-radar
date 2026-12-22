import React from 'react';

interface Props {
  size?: number;
  className?: string;
}

/**
 * 齐鲁编制雷达专属矢量品牌图标（深靛蓝精密雷达扫描与信标）
 */
export const BrandLogo: React.FC<Props> = ({ size = 28, className = '' }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="ql-bg" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2563EB" />
          <stop offset="55%" stopColor="#1D4ED8" />
          <stop offset="100%" stopColor="#1E3A8A" />
        </linearGradient>
        <linearGradient id="ql-sweep" x1="32" y1="32" x2="51" y2="14" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#93C5FD" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#BAE6FD" stopOpacity="0.62" />
        </linearGradient>
        <linearGradient id="ql-sheen" x1="0" y1="0" x2="0" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* 圆角主底与微光边缘 */}
      <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#ql-bg)" />
      <rect x="2" y="2" width="60" height="30" rx="15" fill="url(#ql-sheen)" />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="14.25" stroke="white" strokeOpacity="0.18" strokeWidth="1.5" />

      {/* 同心雷达刻度环 */}
      <circle cx="32" cy="32" r="21" stroke="white" strokeOpacity="0.26" strokeWidth="1.75" />
      <circle cx="32" cy="32" r="14" stroke="white" strokeOpacity="0.34" strokeWidth="1.5" />
      <circle cx="32" cy="32" r="7.2" stroke="white" strokeOpacity="0.45" strokeWidth="1.5" />

      {/* 十字基准线 */}
      <line x1="32" y1="11" x2="32" y2="53" stroke="white" strokeOpacity="0.18" strokeWidth="1.25" strokeLinecap="round" />
      <line x1="11" y1="32" x2="53" y2="32" stroke="white" strokeOpacity="0.18" strokeWidth="1.25" strokeLinecap="round" />

      {/* 右上象限精密扫描扇区 */}
      <path d="M32 32 L32 11 A21 21 0 0 1 50.2 21.5 Z" fill="url(#ql-sweep)" />
      <line x1="32" y1="32" x2="46.8" y2="17.2" stroke="#E0F2FE" strokeWidth="2" strokeLinecap="round" />

      {/* 锁定目标信标（琥珀金高光点） */}
      <circle cx="43.5" cy="20.5" r="6" fill="#FBBF24" fillOpacity="0.28" />
      <circle cx="43.5" cy="20.5" r="3.6" fill="#FCD34D" stroke="#FFFFFF" strokeWidth="1.25" />

      {/* 中心核心点 */}
      <circle cx="32" cy="32" r="3" fill="#FFFFFF" />
    </svg>
  );
};
