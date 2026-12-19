import React from 'react';
import { FileSpreadsheet, Loader2, Square } from 'lucide-react';
import { CrawlProgress, EnrichProgress } from '@shared/types';

interface Props {
  crawlProgress: CrawlProgress;
  enrichProgress: EnrichProgress;
  onCancelCrawl: () => void;
  onCancelEnrich: () => void;
}

/**
 * 独立高频进度条组件：将 290 站抓取与后台拆表进度与主列表隔离，避免刷列表重渲染
 */
export const CrawlStatusBar: React.FC<Props> = React.memo(
  ({ crawlProgress, enrichProgress, onCancelCrawl, onCancelEnrich }) => {
    if (!crawlProgress.running && !enrichProgress.running) return null;

    if (crawlProgress.running) {
      const pct =
        crawlProgress.totalSources > 0
          ? Math.min(100, Math.round((crawlProgress.completedSources / crawlProgress.totalSources) * 100))
          : 5;
      return (
        <div className="bg-blue-50/90 border-b border-blue-200 px-5 py-2 flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-blue-950 font-semibold truncate">
                <span>{crawlProgress.phaseLabel}</span>
                <span className="text-blue-700 font-mono">
                  {crawlProgress.completedSources}/{crawlProgress.totalSources}
                </span>
                {crawlProgress.newFound > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                    新发现 {crawlProgress.newFound} 条
                  </span>
                )}
                {crawlProgress.currentSourceName && (
                  <span className="text-slate-500 font-normal truncate hidden md:inline">
                    正在查看：{crawlProgress.currentSourceName}
                  </span>
                )}
              </div>
              <div className="w-full max-w-md h-1.5 rounded-full bg-blue-200/70 overflow-hidden mt-1">
                <div
                  className="h-full bg-blue-600 transition-all duration-300"
                  style={{ width: `${Math.max(4, pct)}%` }}
                />
              </div>
            </div>
          </div>
          <button
            onClick={onCancelCrawl}
            className="px-2.5 py-1 rounded-lg bg-white border border-blue-200 hover:bg-blue-100 text-blue-800 font-medium flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <Square className="w-3 h-3 fill-current" />
            停止刷新
          </button>
        </div>
      );
    }

    const epPct =
      enrichProgress.total > 0
        ? Math.min(100, Math.round((enrichProgress.completed / enrichProgress.total) * 100))
        : 5;
    return (
      <div className="bg-emerald-50/85 border-b border-emerald-200 px-5 py-1.5 flex items-center justify-between gap-4 text-xs">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <FileSpreadsheet className="w-4 h-4 text-emerald-600 animate-pulse shrink-0" />
          <div className="min-w-0 flex-1 flex items-center gap-2 text-emerald-950">
            <span className="font-semibold shrink-0">
              后台自动拆解岗位表 ({enrichProgress.completed}/{enrichProgress.total})
            </span>
            {enrichProgress.parsedPositions > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-white text-emerald-700 border border-emerald-200 text-[11px] font-semibold shrink-0">
                已拆出 {enrichProgress.parsedPositions} 岗
              </span>
            )}
            <div className="w-28 h-1.5 rounded-full bg-emerald-200 overflow-hidden shrink-0 hidden sm:block">
              <div className="h-full bg-emerald-600 transition-all duration-300" style={{ width: `${Math.max(5, epPct)}%` }} />
            </div>
            {enrichProgress.currentTitle && (
              <span className="text-slate-500 truncate hidden lg:inline">{enrichProgress.currentTitle}</span>
            )}
          </div>
        </div>
        <button
          onClick={onCancelEnrich}
          className="px-2 py-0.5 rounded-lg bg-white border border-emerald-200 hover:bg-emerald-100 text-emerald-800 text-[11px] font-medium shrink-0 cursor-pointer"
        >
          暂停拆表
        </button>
      </div>
    );
  }
);
