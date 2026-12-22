import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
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

interface Props {
  appVersion: string;
  keyword: string;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  crawlProgress: CrawlProgress;
  enrichProgress: EnrichProgress;
  hasPendingUpdate: boolean;
  onChangeKeyword: (kw: string) => void;
  onSearchSubmit: () => void;
  onStartCrawl: (mode: 'fast' | 'full') => void;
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

/**
 * Windows 11 一体化无边框标题栏（P1-02）：
 * - 精准响应 windowControlsOverlay geometrychange，永不遮挡系统最小化/最大化/关闭按钮及 Win11 分屏网格
 * - 居中全局快捷搜索（Ctrl+K / Ctrl+F），右侧紧凑刷新胶囊
 */
export const AppTitleBar: React.FC<Props> = ({
  appVersion,
  keyword,
  searchInputRef,
  crawlProgress,
  enrichProgress,
  hasPendingUpdate,
  onChangeKeyword,
  onSearchSubmit,
  onStartCrawl,
  onCancelCrawl,
  onStartEnrich,
  onCancelEnrich,
  onOpenUpdateModal,
  onClickLogo,
}) => {
  const [localKw, setLocalKw] = useState(keyword);
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const [inset, setInset] = useState<OverlayInset>(() => ({ rightPadding: readTitlebarRightInset() }));
  const refreshRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLocalKw(keyword);
  }, [keyword]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (localKw !== keyword) onChangeKeyword(localKw);
    }, 220);
    return () => clearTimeout(t);
  }, [localKw, keyword, onChangeKeyword]);

  useEffect(() => {
    const updateInset = () => setInset({ rightPadding: readTitlebarRightInset() });
    window.addEventListener('resize', updateInset);
    const wco = (navigator as Navigator & {
      windowControlsOverlay?: EventTarget;
    }).windowControlsOverlay;
    wco?.addEventListener?.('geometrychange', updateInset);
    return () => {
      window.removeEventListener('resize', updateInset);
      wco?.removeEventListener?.('geometrychange', updateInset);
    };
  }, []);

  useEffect(() => {
    if (!refreshMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (refreshRef.current && !refreshRef.current.contains(e.target as Node)) {
        setRefreshMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [refreshMenuOpen]);

  const crawlPct =
    crawlProgress.running && crawlProgress.totalSources > 0
      ? Math.min(100, Math.round((crawlProgress.completedSources / crawlProgress.totalSources) * 100))
      : 0;
  const enrichPct =
    enrichProgress.running && enrichProgress.total > 0
      ? Math.min(100, Math.round((enrichProgress.completed / enrichProgress.total) * 100))
      : 0;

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
      <div className="app-no-drag flex-1 max-w-[440px] mx-auto min-w-[180px]">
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

      {/* 右侧操作胶囊区（已避开 Windows 原生三键） */}
      <div className="app-no-drag flex items-center gap-1.5 shrink-0">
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

        {crawlProgress.running ? (
          <div className="h-7 pl-2.5 pr-1 rounded-lg bg-white border border-blue-200 flex items-center gap-2 text-[12px] shadow-2xs">
            <Loader2 className="w-3.5 h-3.5 text-[#1D4ED8] animate-spin shrink-0" />
            <span className="text-[#0F172A] font-medium tabular-nums">
              刷新中 {crawlProgress.completedSources}/{crawlProgress.totalSources}
            </span>
            <span className="text-[#5B677A] tabular-nums hidden lg:inline">{crawlPct}%</span>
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
              onClick={() => onStartCrawl('fast')}
              className="h-7 pl-2.5 pr-2 rounded-l-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
              title="约 20 秒刷新省直官网与重点关注城市"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>极速刷新</span>
            </button>
            <button
              type="button"
              onClick={() => setRefreshMenuOpen((v) => !v)}
              className="h-7 px-1.5 rounded-r-lg bg-[#1E40AF] hover:bg-[#1E3A8A] text-white/90 border-l border-white/15 flex items-center cursor-pointer transition-colors"
              aria-label="更多刷新与拆表方式"
              title="更多刷新方式"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {refreshMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-60 rounded-xl bg-white py-1.5 z-50 shadow-popover animate-popover">
                <button
                  type="button"
                  onClick={() => {
                    setRefreshMenuOpen(false);
                    onStartCrawl('fast');
                  }}
                  className="w-full text-left px-3.5 py-2 hover:bg-[#F3F5F8] cursor-pointer transition-colors"
                >
                  <div className="text-[12.5px] font-semibold text-[#0F172A] flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    极速刷新（约 20 秒）
                  </div>
                  <div className="text-[11.5px] text-[#5B677A] mt-0.5 pl-5">
                    扫描省直母源与重点关注地市
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRefreshMenuOpen(false);
                    onStartCrawl('full');
                  }}
                  className="w-full text-left px-3.5 py-2 hover:bg-[#F3F5F8] cursor-pointer transition-colors border-t border-slate-100"
                >
                  <div className="text-[12.5px] font-semibold text-[#0F172A] flex items-center gap-1.5">
                    <RefreshCw className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    全省 290 站全量巡检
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
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
};
