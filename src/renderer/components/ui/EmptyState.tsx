import React from 'react';

interface Props {
  icon: React.ReactNode;
  title: string;
  description: string;
  primaryAction?: {
    label: string;
    onClick: () => void;
    icon?: React.ReactNode;
    trailingIcon?: React.ReactNode;
  };
  secondaryAction?: { label: string; onClick: () => void };
  compact?: boolean;
  className?: string;
}

/**
 * 商业软件标准空态引导卡（替代孤零零的虚线框）
 */
export const EmptyState: React.FC<Props> = ({
  icon,
  title,
  description,
  primaryAction,
  secondaryAction,
  compact = false,
  className = '',
}) => {
  return (
    <div
      className={`rounded-2xl bg-white border border-slate-200/80 shadow-[0_1px_2px_rgba(15,23,42,0.03)] text-center flex flex-col items-center justify-center ${
        compact ? 'py-10 px-5' : 'py-14 px-8'
      } ${className}`}
    >
      <div className="w-12 h-12 rounded-2xl bg-[#F3F5F8] border border-slate-200/80 text-[#5B677A] flex items-center justify-center mb-3.5">
        {icon}
      </div>
      <div className="text-[15px] font-semibold text-[#0F172A]">{title}</div>
      <p className="text-[12.5px] text-[#5B677A] mt-1.5 max-w-md leading-relaxed">{description}</p>
      {(primaryAction || secondaryAction) && (
        <div className="flex flex-wrap items-center justify-center gap-2.5 mt-5">
          {primaryAction && (
            <button
              type="button"
              onClick={primaryAction.onClick}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[10px] bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12.5px] font-semibold shadow-xs transition-colors cursor-pointer"
            >
              {primaryAction.icon}
              {primaryAction.label}
              {primaryAction.trailingIcon}
            </button>
          )}
          {secondaryAction && (
            <button
              type="button"
              onClick={secondaryAction.onClick}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[10px] bg-white hover:bg-[#F3F5F8] border border-slate-200 text-[#334155] text-[12.5px] font-medium transition-colors cursor-pointer"
            >
              {secondaryAction.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
