import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
}

interface Props<T extends string = string> {
  options: SelectOption<T>[];
  value: T;
  onChange: (value: T) => void;
  placeholder?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  align?: 'left' | 'right';
  className?: string;
  menuClassName?: string;
  ariaLabel?: string;
}

/**
 * 自定义桌面级下拉选择器：
 * - 完整键盘上下选择、Enter 确认、Esc 关闭，并在展开态主动拦截方向键防串控主列表（P1-05）
 * - 支持外点关闭与高对比度选中态
 */
export function SelectMenu<T extends string = string>({
  options,
  value,
  onChange,
  placeholder = '请选择',
  icon,
  disabled = false,
  size = 'sm',
  align = 'left',
  className = '',
  menuClassName = '',
  ariaLabel,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onDocKey, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onDocKey, true);
    };
  }, [open]);

  const toggleOpen = () => {
    if (disabled) return;
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        const curIdx = options.findIndex((o) => o.value === value);
        setHighlightIdx(curIdx >= 0 ? curIdx : 0);
      }
      return next;
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        const curIdx = options.findIndex((o) => o.value === value);
        setHighlightIdx(curIdx >= 0 ? curIdx : 0);
        setOpen(true);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      setHighlightIdx((i) => (options.length ? (i + 1) % options.length : -1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      setHighlightIdx((i) => (options.length ? (i <= 0 ? options.length - 1 : i - 1) : -1));
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (highlightIdx >= 0 && options[highlightIdx]) {
        onChange(options[highlightIdx].value);
        setOpen(false);
      }
    }
  };

  const sizeCls =
    size === 'xs'
      ? 'h-7 px-2.5 text-[12px] rounded-lg'
      : size === 'md'
      ? 'h-9 px-3 text-[13px] rounded-[10px]'
      : 'h-8 px-2.5 text-[12px] rounded-[9px]';

  return (
    <div
      ref={rootRef}
      data-popover-open={open ? 'true' : undefined}
      className={`relative inline-block ${className}`}
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggleOpen}
        className={`w-full inline-flex items-center justify-between gap-2 border bg-white text-[#0F172A] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/30 ${sizeCls} ${
          disabled
            ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
            : open
            ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/10 cursor-pointer'
            : 'border-slate-200/90 hover:border-slate-300 hover:bg-[#FAFBFD] cursor-pointer'
        }`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          {icon && <span className="text-[#5B677A] shrink-0">{icon}</span>}
          <span className={`truncate ${selected ? 'text-[#0F172A]' : 'text-[#5B677A]'}`}>
            {selected ? selected.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#5B677A] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180 text-[#1D4ED8]' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className={`absolute top-full mt-1.5 min-w-[168px] w-max max-w-[280px] max-h-64 overflow-y-auto rounded-xl bg-white py-1.5 z-50 shadow-popover animate-popover ${
            align === 'right' ? 'right-0' : 'left-0'
          } ${menuClassName}`}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isHi = idx === highlightIdx;
            return (
              <button
                key={opt.value || `__empty_${idx}`}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setHighlightIdx(idx)}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full text-left px-3 py-1.5 flex items-center justify-between gap-2.5 text-[12px] transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-[#EEF3FF] text-[#1D4ED8] font-semibold'
                    : isHi
                    ? 'bg-[#F3F5F8] text-[#0F172A]'
                    : 'text-[#334155] hover:bg-[#F3F5F8]'
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate">{opt.label}</div>
                  {opt.description && (
                    <div className="text-[11px] text-[#5B677A] font-normal truncate mt-0.5">
                      {opt.description}
                    </div>
                  )}
                </div>
                {isSelected && <Check className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
