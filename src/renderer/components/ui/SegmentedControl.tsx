import React from 'react';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
  accent?: 'default' | 'emerald' | 'rose' | 'amber';
}

interface Props<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * Apple / Linear 风格凹槽白块分段控制器
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'sm',
  className = '',
}: Props<T>) {
  const padCls = size === 'xs' ? 'px-2.5 py-1 text-[12px]' : 'px-3 py-1.5 text-[12px]';

  return (
    <div
      role="tablist"
      className={`inline-flex items-center rounded-[10px] bg-[#E9EDF3] p-[3px] gap-0.5 ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const countTone = active
          ? opt.accent === 'emerald'
            ? 'text-emerald-700 bg-emerald-50'
            : opt.accent === 'rose'
            ? 'text-rose-700 bg-rose-50'
            : opt.accent === 'amber'
            ? 'text-amber-800 bg-amber-50'
            : 'text-[#1D4ED8] bg-[#EFF4FF]'
          : 'text-[#5B677A] bg-black/[0.04]';

        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={`inline-flex items-center justify-center gap-1.5 rounded-[7px] font-medium transition-all duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/35 ${padCls} ${
              active
                ? 'bg-white text-[#0F172A] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.08),0_0_0_1px_rgba(15,23,42,0.04)]'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            {opt.icon}
            <span>{opt.label}</span>
            {typeof opt.count === 'number' && (
              <span className={`px-1.5 py-0.2 rounded-full text-[11px] font-medium tabular-nums ${countTone}`}>
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
