import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
 * - Portal 挂载至 document.body 并自动贴边夹紧与上下翻转，彻底避免被 overflow-hidden 容器裁切
 * - 完整键盘上下选择（含自动滚入视口）、Enter 确认、Esc 关闭，并在展开态主动拦截方向键防串控主列表（P1-05）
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
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value);

  const updatePosition = useCallback(() => {
    const anchor = rootRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    // 触发按钮滚出可见窗口时自动收起浮层，防止悬浮菜单漂浮脱离触发器
    if (rect.bottom < 40 || rect.top > window.innerHeight || rect.width === 0) {
      setOpen(false);
      return;
    }
    const menuEl = menuRef.current;
    const estWidth = Math.min(280, Math.max(168, rect.width, menuEl ? menuEl.offsetWidth : 0));
    const estHeight = Math.min(256, menuEl ? menuEl.offsetHeight : Math.min(options.length * 34 + 12, 256));
    const margin = 8;

    let left = align === 'right' ? rect.right - estWidth : rect.left;
    if (left + estWidth > window.innerWidth - margin) {
      left = window.innerWidth - margin - estWidth;
    }
    if (left < margin) left = margin;

    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - 40 - margin;
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const availHeight = Math.max(96, Math.min(256, openUp ? spaceAbove : spaceBelow));
    const actualHeight = Math.min(estHeight, availHeight);
    const top = openUp
      ? Math.max(44, rect.top - actualHeight - 6)
      : Math.min(window.innerHeight - margin - actualHeight, rect.bottom + 6);

    setMenuStyle({
      position: 'fixed',
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
      minWidth: `${Math.max(168, Math.round(rect.width))}px`,
      maxWidth: '280px',
      maxHeight: `${Math.round(availHeight)}px`,
    });
  }, [align, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    return () => cancelAnimationFrame(raf);
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onResize = () => updatePosition();
    const onScroll = (e: Event) => {
      // 忽略菜单内部自身的滚动事件，避免滚轮浏览选项时菜单位置抖动
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      updatePosition();
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onDocKey, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onDocKey, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open || highlightIdx < 0 || !menuRef.current) return;
    const optEl = menuRef.current.querySelector<HTMLElement>(`[data-opt-idx="${highlightIdx}"]`);
    optEl?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightIdx]);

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

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            data-popover-open="true"
            style={menuStyle}
            className={`app-no-drag max-h-64 overflow-y-auto rounded-xl bg-white py-1.5 z-[120] shadow-popover animate-popover ${menuClassName}`}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHi = idx === highlightIdx;
              return (
                <button
                  key={opt.value || `__empty_${idx}`}
                  type="button"
                  role="option"
                  data-opt-idx={idx}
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
          </div>,
          document.body
        )}
    </div>
  );
}
