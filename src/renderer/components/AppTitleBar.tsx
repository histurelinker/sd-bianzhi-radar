import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  Clock,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  X,
  Zap,
} from 'lucide-react';
import { CrawlProgress, EnrichProgress } from '@shared/types';
import { BrandLogo } from './ui/BrandLogo';

export type RefreshMode = 'fast' | 'full';

interface Props {
  appVersion: string;
  keyword: string;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  refreshMode: RefreshMode;
  crawlProgress: CrawlProgress;
  enrichProgress: EnrichProgress;
  lastCrawlAt?: string | null;
  lastCrawlMode?: 'fast' | 'full' | 'single' | null;
  lastCrawlSuccessSources?: number | null;
  lastCrawlTotalSources?: number | null;
  lastCrawlNewFound?: number | null;
  totalSources?: number;
  nowMs: number;
  hasPendingUpdate: boolean;
  onChangeKeyword: (kw: string) => void;
  onSearchSubmit: () => void;
  onChangeRefreshMode: (mode: RefreshMode) => void;
  onStartCrawl: (mode: RefreshMode) => void;
  onCancelCrawl: () => void;
  onStartEnrich: () => void;
  onCancelEnrich: () => void;
  onOpenUpdateModal: () => void;
  onClickLogo: () => void;
}

interface OverlayInset {
  rightPadding: number;
}

function readTitlebarRightInset(): number {
  const wco = (navigator as Navigator & {
    windowControlsOverlay?: { visible?: boolean; getTitlebarAreaRect?: () => DOMRect };
  }).windowControlsOverlay;
  if (wco?.visible && typeof wco.getTitlebarAreaRect === 'function') {
    const rect = wco.getTitlebarAreaRect();
    const rightSpace = Math.max(0, window.innerWidth - (rect.x + rect.width));
    if (rightSpace > 40) return Math.ceil(rightSpace) + 8;
  }
  const isWin = /windows/i.test(navigator.userAgent);
  return isWin ? 142 : 14;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLastUpdate(
  iso: string | null | undefined,
  nowMs: number
): { compact: string; full: string; relative: string; stale: boolean } {
  if (!iso) {
    return {
      compact: '尚未更新',
      full: '还没有刷新过官方站点',
      relative: '',
      stale: true,
    };
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return {
      compact: '尚未更新',
      full: '还没有刷新过官方站点',
      relative: '',
      stale: true,
    };
  }

  const diffMs = Math.max(0, nowMs - d.getTime());
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHour = Math.floor(diffMs / 3_600_000);
  const diffDay = Math.floor(diffMs / 86_400_000);
  const stale = diffHour >= 12;

  const now = new Date(nowMs);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const md = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fullDate = `${d.getFullYear()}-${md} ${hm}`;

  let relative = '';
  if (diffMin < 1) relative = '刚刚';
  else if (diffMin < 60) relative = `${diffMin} 分钟前`;
  else if (diffHour < 24) relative = `${diffHour} 小时前`;
  else relative = `${diffDay} 天前`;

  let compact = '';
  if (diffMin < 1) compact = '更新于 刚刚';
  else if (diffMin < 60) compact = `更新于 ${diffMin}分钟前`;
  else if (sameDay) compact = `更新于 今天 ${hm}`;
  else if (isYesterday) compact = `更新于 昨天 ${hm}`;
  else if (d.getFullYear() === now.getFullYear()) compact = `上次更新 ${md} ${hm}`;
  else compact = `上次更新 ${d.getFullYear()}-${md}`;

  return {
    compact,
    full: `${fullDate}（${relative}）`,
    relative,
    stale,
  };
}

/**
 * Windows 11 一体化无边框标题栏（P1-02）：
 * - 精准响应 windowControlsOverlay geometrychange，永不遮挡系统最小化/最大化/关闭按钮及 Win11 分屏网格
 * - 居中全局快捷搜索（Ctrl+K / Ctrl+F），右侧展示上次更新时间 + 记忆模式刷新胶囊
 * - 刷新模式下拉菜单通过 createPortal 挂载至 document.body，彻底规避 Windows 高 DPI 下无边框 app-drag 命中区干扰
 */
export const AppTitleBar: React.FC<Props> = ({
  appVersion,
  keyword,
  searchInputRef,
  refreshMode,
  crawlProgress,
  enrichProgress,
  lastCrawlAt,
  lastCrawlMode,
  lastCrawlSuccessSources,
  lastCrawlTotalSources,
  lastCrawlNewFound,
  totalSources,
  nowMs,
  hasPendingUpdate,
  onChangeKeyword,
  onSearchSubmit,
  onChangeRefreshMode,
  onStartCrawl,
  onCancelCrawl,
  onStartEnrich,
  onCancelEnrich,
  onOpenUpdateModal,
  onClickLogo,
}) => {
  const [localKw, setLocalKw] = useState(keyword);
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number }>({ top: 44, right: 148 });
  const [inset, setInset] = useState<OverlayInset>(() => ({ rightPadding: readTitlebarRightInset() }));
  const refreshRef = useRef<HTMLDivElement>(null);
  const menuPortalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLocalKw(keyword);
  }, [keyword]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (localKw !== keyword) onChangeKeyword(localKw);
    }, 220);
    return () => clearTimeout(t);
  }, [localKw, keyword, onChangeKeyword]);

  const updateMenuPosition = useCallback(() => {
    const anchor = refreshRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const rightOffset = Math.max(12, Math.round(window.innerWidth - rect.right));
    const topOffset = Math.round(rect.bottom + 6);
    setMenuPos({ top: topOffset, right: rightOffset });
  }, []);

  useLayoutEffect(() => {
    if (!refreshMenuOpen) return;
    updateMenuPosition();
  }, [refreshMenuOpen, updateMenuPosition]);

  useEffect(() => {
    const updateInset = () => {
      setInset({ rightPadding: readTitlebarRightInset() });
      if (refreshMenuOpen) updateMenuPosition();
    };
    window.addEventListener('resize', updateInset);
    const wco = (navigator as Navigator & {
      windowControlsOverlay?: EventTarget;
    }).windowControlsOverlay;
    wco?.addEventListener?.('geometrychange', updateInset);
    return () => {
      window.removeEventListener('resize', updateInset);
      wco?.removeEventListener?.('geometrychange', updateInset);
    };
  }, [refreshMenuOpen, updateMenuPosition]);

  useEffect(() => {
    if (!refreshMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (refreshRef.current?.contains(target)) return;
      if (menuPortalRef.current?.contains(target)) return;
      setRefreshMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRefreshMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [refreshMenuOpen]);

  const crawlPct =
    crawlProgress.running && crawlProgress.totalSources > 0
      ? Math.min(100, Math.round((crawlProgress.completedSources / crawlProgress.totalSources) * 100))
      : 0;
  const enrichPct =
    enrichProgress.running && enrichProgress.total > 0
      ? Math.min(100, Math.round((enrichProgress.completed / enrichProgress.total) * 100))
      : 0;

  const lastUpdate = formatLastUpdate(lastCrawlAt, nowMs);
  const lastModeText =
    lastCrawlMode === 'fast'
      ? '极速刷新'
      : lastCrawlMode === 'full'
      ? '全量巡检'
      : lastCrawlMode === 'single'
      ? '单站核查'
      : '';
  const lastUpdateTooltip = lastCrawlAt
    ? [
        `上次${lastModeText || '数据'}更新：${lastUpdate.full}`,
        typeof lastCrawlSuccessSources === 'number' && typeof lastCrawlTotalSources === 'number' && lastCrawlTotalSources > 0
          ? `巡检 ${lastCrawlSuccessSources}/${lastCrawlTotalSources} 站正常`
          : '',
        typeof lastCrawlNewFound === 'number' && lastCrawlNewFound > 0
          ? `新发现 ${lastCrawlNewFound} 条公告`
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '还没有刷新过官网数据，点击右侧刷新按钮立即抓取';

  const isFullMode = refreshMode === 'full';
  const sourceCountLabel = totalSources && totalSources > 0 ? totalSources : 290;

  const handleSelectModeAndRun = (mode: RefreshMode) => {
    setRefreshMenuOpen(false);
    onChangeRefreshMode(mode);
    onStartCrawl(mode);
  };

  return (
    <header
      className="h-10 bg-[#F3F5F8] border-b border-slate-200/85 flex items-center justify-between gap-3 pl-3 shrink-0 z-40 app-drag relative"
      style={{ paddingRight: `${inset.rightPadding}px` }}
    >
      {/* 左侧品牌标识 */}
      <button
        type="button"
        onClick={onClickLogo}
        className="app-no-drag flex items-center gap-2 shrink-0 rounded-lg px-1.5 py-1 hover:bg-black/[0.04] transition-colors cursor-pointer"
        title="返回在报看板"
      >
        <BrandLogo size={22} />
        <span className="text-[13px] font-semibold tracking-[-0.01em] text-[#0F172A]">
          齐鲁编制雷达
        </span>
        <span className="hidden sm:inline-block px-1.5 py-[1px] rounded bg-slate-200/75 text-[#5B677A] text-[10.5px] font-medium tabular-nums">
          v{appVersion}
        </span>
      </button>

      {/* 中央全局快捷搜索框（Ctrl+K / Ctrl+F） */}
      <div className="app-no-drag flex-1 max-w-[420px] mx-auto min-w-[160px]">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-[#5B677A] absolute left-3 pointer-events-none" />
          <input
            ref={searchInputRef}
            value={localKw}
            onChange={(e) => setLocalKw(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                onChangeKeyword(localKw);
                onSearchSubmit();
              }
            }}
            placeholder="搜岗位、专业或单位（空格多词）..."
            className="w-full h-7 pl-8 pr-16 rounded-lg bg-white/90 hover:bg-white focus:bg-white border border-slate-200/90 focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/12 text-[12px] text-[#0F172A] placeholder:text-[#5B677A] focus:outline-none transition-all shadow-[0_1px_1px_rgba(15,23,42,0.03)]"
          />
          {localKw ? (
            <button
              type="button"
              onClick={() => {
                setLocalKw('');
                onChangeKeyword('');
              }}
              className="absolute right-2 p-0.5 rounded text-[#5B677A] hover:text-[#0F172A] hover:bg-slate-100 cursor-pointer"
              title="清空搜索"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="hidden md:inline-flex items-center px-1.5 py-[1px] rounded bg-[#F3F5F8] border border-slate-200/90 text-[10px] font-mono text-[#5B677A] absolute right-2 pointer-events-none">
              Ctrl K
            </kbd>
          )}
        </div>
      </div>

      {/* 右侧状态与操作胶囊区（已避开 Windows 原生三键） */}
      <div className="app-no-drag flex items-center gap-2 shrink-0">
        {hasPendingUpdate && (
          <button
            type="button"
            onClick={onOpenUpdateModal}
            className="h-7 px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200/90 text-amber-800 text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
            <span>发现新版</span>
          </button>
        )}

        {/* 上次更新时间轻提示（空闲时展示，悬浮看完整精确时间与巡检统计） */}
        {!crawlProgress.running && !enrichProgress.running && (
          <button
            type="button"
            onClick={() => setRefreshMenuOpen((v) => !v)}
            title={lastUpdateTooltip}
            className="hidden lg:inline-flex items-center gap-1.5 h-7 px-2 rounded-lg text-[11.5px] text-[#5B677A] hover:text-[#0F172A] hover:bg-black/[0.04] transition-colors cursor-pointer tabular-nums"
          >
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                lastUpdate.stale ? 'bg-amber-400' : 'bg-emerald-500'
              }`}
            />
            <span>{lastUpdate.compact}</span>
          </button>
        )}

        {crawlProgress.running ? (
          <div className="h-7 pl-2.5 pr-1 rounded-lg bg-white border border-blue-200 flex items-center gap-2 text-[12px] shadow-2xs">
            <Loader2 className="w-3.5 h-3.5 text-[#1D4ED8] animate-spin shrink-0" />
            <span className="text-[#0F172A] font-medium tabular-nums">
              {crawlProgress.totalSources > 0
                ? `刷新中 ${crawlProgress.completedSources}/${crawlProgress.totalSources}`
                : '启动刷新中...'}
            </span>
            {crawlProgress.totalSources > 0 && (
              <span className="text-[#5B677A] tabular-nums hidden xl:inline">{crawlPct}%</span>
            )}
            <button
              type="button"
              onClick={onCancelCrawl}
              className="h-5 px-1.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
              title="停止本次刷新"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              停止
            </button>
          </div>
        ) : enrichProgress.running ? (
          <div className="h-7 pl-2.5 pr-1 rounded-lg bg-white border border-emerald-200 flex items-center gap-2 text-[12px] shadow-2xs">
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 animate-pulse shrink-0" />
            <span className="text-[#0F172A] font-medium tabular-nums">
              拆表 {enrichProgress.completed}/{enrichProgress.total} ({enrichPct}%)
            </span>
            <button
              type="button"
              onClick={onCancelEnrich}
              className="h-5 px-1.5 rounded bg-slate-100 hover:bg-slate-200 text-[#475569] text-[11px] font-medium cursor-pointer"
            >
              暂停
            </button>
          </div>
        ) : (
          <div
            ref={refreshRef}
            data-popover-open={refreshMenuOpen ? 'true' : undefined}
            className="relative flex items-center"
          >
            <button
              type="button"
              onClick={() => onStartCrawl(refreshMode)}
              className="h-7 pl-2.5 pr-2 rounded-l-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
              title={
                isFullMode
                  ? `点击立即启动全省 ${sourceCountLabel} 站全量巡检 · ${lastUpdateTooltip}`
                  : `点击立即启动极速刷新（约 20 秒） · ${lastUpdateTooltip}`
              }
            >
              {isFullMode ? <RefreshCw className="w-3.5 h-3.5" /> : <Zap className="w-3.5 h-3.5" />}
              <span>{isFullMode ? '全量巡检' : '极速刷新'}</span>
            </button>
            <button
              type="button"
              onClick={() => setRefreshMenuOpen((v) => !v)}
              className="h-7 px-1.5 rounded-r-lg bg-[#1E40AF] hover:bg-[#1E3A8A] text-white/90 border-l border-white/15 flex items-center cursor-pointer transition-colors"
              aria-label="更多刷新与拆表方式"
              aria-expanded={refreshMenuOpen}
              title="切换刷新模式或拆解岗位表"
            >
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-150 ${
                  refreshMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>
        )}
      </div>

      {/* Portal 挂载至 document.body，彻底脱离无边框 app-drag 容器，保证高 DPI 100% 稳定点击 */}
      {refreshMenuOpen &&
        !crawlProgress.running &&
        !enrichProgress.running &&
        createPortal(
          <div
            ref={menuPortalRef}
            role="menu"
            data-popover-open="true"
            style={{ top: `${menuPos.top}px`, right: `${menuPos.right}px` }}
            className="app-no-drag fixed w-72 rounded-xl bg-white py-1.5 z-[100] shadow-popover animate-popover select-none"
          >
            {/* 顶部上次更新时间状态条 */}
            <div className="px-3.5 py-2 border-b border-slate-100 bg-[#FAFBFD] rounded-t-xl">
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#334155]">
                  <Clock className="w-3.5 h-3.5 text-[#5B677A]" />
                  上次更新
                </span>
                <span
                  className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                    lastUpdate.stale ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      lastUpdate.stale ? 'bg-amber-400' : 'bg-emerald-500'
                    }`}
                  />
                  {lastUpdate.relative || '尚未更新'}
                </span>
              </div>
              <div className="text-[11px] text-[#5B677A] mt-1 pl-5 tabular-nums leading-snug">
                {lastCrawlAt ? (
                  <>
                    <div>{lastUpdate.full}</div>
                    {(lastModeText || (typeof lastCrawlTotalSources === 'number' && lastCrawlTotalSources > 0)) && (
                      <div className="mt-0.5 text-[#64748B]">
                        {[
                          lastModeText ? `方式：${lastModeText}` : '',
                          typeof lastCrawlSuccessSources === 'number' &&
                          typeof lastCrawlTotalSources === 'number' &&
                          lastCrawlTotalSources > 0
                            ? `${lastCrawlSuccessSources}/${lastCrawlTotalSources} 站正常`
                            : '',
                          typeof lastCrawlNewFound === 'number' && lastCrawlNewFound > 0
                            ? `新增 ${lastCrawlNewFound} 条`
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    )}
                  </>
                ) : (
                  <div>还没有刷新过官网数据，选择下方模式立即抓取</div>
                )}
              </div>
            </div>

            <div className="px-3.5 pt-2 pb-1 text-[10.5px] font-semibold text-[#5B677A] tracking-wide">
              切换并立即执行
            </div>

            <button
              type="button"
              onClick={() => handleSelectModeAndRun('fast')}
              className={`w-full text-left px-3.5 py-2 hover:bg-[#F3F5F8] cursor-pointer transition-colors ${
                refreshMode === 'fast' ? 'bg-[#EEF3FF]/55' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#0F172A] flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  极速刷新（约 20 秒）
                </span>
                {refreshMode === 'fast' && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-[#EEF3FF] text-[#1D4ED8] text-[10.5px] font-medium shrink-0">
                    <Check className="w-3 h-3" />
                    当前默认
                  </span>
                )}
              </div>
              <div className="text-[11.5px] text-[#5B677A] mt-0.5 pl-5">
                扫描省直母源与重点关注地市
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleSelectModeAndRun('full')}
              className={`w-full text-left px-3.5 py-2 hover:bg-[#F3F5F8] cursor-pointer transition-colors border-t border-slate-100 ${
                refreshMode === 'full' ? 'bg-[#EEF3FF]/55' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[#0F172A] flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  全省 {sourceCountLabel} 站全量巡检
                </span>
                {refreshMode === 'full' && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded bg-[#EEF3FF] text-[#1D4ED8] text-[10.5px] font-medium shrink-0">
                    <Check className="w-3 h-3" />
                    当前默认
                  </span>
                )}
              </div>
              <div className="text-[11.5px] text-[#5B677A] mt-0.5 pl-5">
                含省直、16 地市 136 区县与高校医院
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setRefreshMenuOpen(false);
                onStartEnrich();
              }}
              className="w-full text-left px-3.5 py-2 hover:bg-[#F3F5F8] cursor-pointer transition-colors border-t border-slate-100"
            >
              <div className="text-[12.5px] font-semibold text-[#0F172A] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                后台自动拆解岗位表
              </div>
              <div className="text-[11.5px] text-[#5B677A] mt-0.5 pl-5">
                批量解析未拆开的 Excel / Word / PDF
              </div>
            </button>
          </div>,
          document.body
        )}
    </header>
  );
};
