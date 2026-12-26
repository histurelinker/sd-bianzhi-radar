import React from 'react';

interface Props {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  size?: 'sm' | 'md';
}

/**
 * 商业桌面级滑动开关（完整支持 role="switch" 与键盘 Space/Enter）
 */
export const Switch: React.FC<Props> = ({
  checked,
  onChange,
  disabled = false,
  id,
  ariaLabel,
  size = 'md',
}) => {
  const trackCls = size === 'sm' ? 'w-8 h-[18px]' : 'w-9 h-5';
  const thumbCls =
    size === 'sm'
      ? checked
        ? 'w-3.5 h-3.5 translate-x-[15px]'
        : 'w-3.5 h-3.5 translate-x-[2px]'
      : checked
      ? 'w-4 h-4 translate-x-[18px]'
      : 'w-4 h-4 translate-x-[2px]';

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex shrink-0 items-center rounded-full transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/40 focus-visible:ring-offset-1 ${trackCls} ${
        disabled
          ? 'cursor-not-allowed opacity-50'
          : 'cursor-pointer'
      } ${checked ? 'bg-[#1D4ED8]' : 'bg-slate-300/90 hover:bg-slate-400/80'}`}
    >
      <span
        className={`switch-thumb pointer-events-none inline-block rounded-full bg-white shadow-[0_1px_2px_rgba(15,23,42,0.22)] transition-transform duration-150 ${thumbCls}`}
      />
    </button>
  );
};
