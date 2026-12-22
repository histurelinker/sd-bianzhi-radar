import React from 'react';
import { CrawlProgress, EnrichProgress } from '@shared/types';

interface Props {
  crawlProgress: CrawlProgress;
  enrichProgress: EnrichProgress;
  onCancelCrawl: () => void;
  onCancelEnrich: () => void;
}

/**
 * 顶部纤细进度细线 + 轻量状态提示条（避免粗暴大蓝条挤压主界面，仍保留完整实时反馈）
 */
export const CrawlStatusBar: React.FC<Props> = React.memo(
  ({ crawlProgress, enrichProgress, onCancelEnrich }) => {
    if (!crawlProgress.running && !enrichProgress.running) return null;

    if (crawlProgress.running) {
      const pct =
        crawlProgress.totalSources > 0
          ? Math.min(100, Math.round((crawlProgress.completedSources / crawlProgress.totalSources) * 100))
          : 6;
      return (
        <div className="shrink-0 bg-[#F8FAFF] border-b border-blue-200/70">
          <div className="h-[2px] w-full bg-blue-100 overflow-hidden">
            <div
              className="h-full bg-[#1D4ED8] transition-all duration-300"
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>
          <div className="px-4 py-1 flex items-center justify-between gap-3 text-[11.5px] text-[#334155]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-medium text-[#1D4ED8] shrink-0">{crawlProgress.phaseLabel}</span>
              {crawlProgress.currentSourceName && (
                <span className="text-[#5B677A] truncate">正在核查：{crawlProgress.currentSourceName}</span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0 tabular-nums">
              {crawlProgress.newFound > 0 && (
                <span className="px-1.5 py-[1px] rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80 font-medium">
                  新发现 {crawlProgress.newFound} 条
                </span>
              )}
              {crawlProgress.totalSources > 0 && (
                <span className="text-[#5B677A]">
                  {crawlProgress.completedSources}/{crawlProgress.totalSources}
                </span>
              )}
            </div>
          </div>
        </div>
      );
    }

    const epPct =
      enrichProgress.total > 0
        ? Math.min(100, Math.round((enrichProgress.completed / enrichProgress.total) * 100))
        : 6;
    return (
      <div className="shrink-0 bg-emerald-50/50 border-b border-emerald-200/70">
        <div className="h-[2px] w-full bg-emerald-100 overflow-hidden">
          <div
            className="h-full bg-emerald-600 transition-all duration-300"
            style={{ width: `${Math.max(5, epPct)}%` }}
          />
        </div>
        <div className="px-4 py-1 flex items-center justify-between gap-3 text-[11.5px] text-[#334155]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-medium text-emerald-800 shrink-0">
              后台自动拆解岗位表 ({enrichProgress.completed}/{enrichProgress.total})
            </span>
            {enrichProgress.currentTitle && (
              <span className="text-[#5B677A] truncate">{enrichProgress.currentTitle}</span>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {enrichProgress.parsedPositions > 0 && (
              <span className="text-emerald-700 font-medium tabular-nums">
                已拆出 {enrichProgress.parsedPositions} 岗
              </span>
            )}
            <button
              type="button"
              onClick={onCancelEnrich}
              className="h-5 px-2 rounded bg-white hover:bg-emerald-100/70 border border-emerald-200/90 text-emerald-800 text-[11px] font-medium cursor-pointer transition-colors"
            >
              暂停拆表
            </button>
          </div>
        </div>
      </div>
    );
  }
);
