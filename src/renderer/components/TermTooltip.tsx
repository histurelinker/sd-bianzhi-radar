import React, { useState } from 'react';
import { HelpCircle } from 'lucide-react';

interface Props {
  title?: string;
  content: string;
}

/**
 * 零理解门槛悬浮解释组件（严禁嵌套在 <label> 或 <button> 内部，保持无障碍语义清晰）
 */
export const TermTooltip: React.FC<Props> = ({ title, content }) => {
  const [open, setOpen] = useState(false);

  return (
    <span
      className="relative inline-flex items-center align-middle ml-1"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setOpen(false)}
        aria-label={title ? `解释：${title}` : '查看通俗解释'}
        className="text-[#5B677A] hover:text-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/35 cursor-pointer p-0.5 rounded"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span
          role="tooltip"
          className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 z-50 w-64 rounded-xl bg-[#0F172A] text-white text-[12px] leading-relaxed p-3 shadow-popover pointer-events-none animate-popover"
        >
          {title && <span className="block font-semibold text-blue-200 mb-0.5">{title}</span>}
          <span className="text-slate-100">{content}</span>
        </span>
      )}
    </span>
  );
};
