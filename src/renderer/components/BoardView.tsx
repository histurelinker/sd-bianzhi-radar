import React, { useEffect, useRef } from 'react';
import { ChevronDown, Database, FilterX, Sparkles, UserCheck } from 'lucide-react';
import {
  Announcement,
  AnnouncementFilter,
  DashboardStats,
  EmploymentCategory,
  SessionMode,
} from '@shared/types';
import { AnnouncementRow } from './AnnouncementRow';
import { BoardFilterBar, FitFilterMode } from './BoardFilterBar';
import { EmptyState } from './ui/EmptyState';
import { ListSkeleton } from './ui/Skeleton';

interface Props {
  stats: DashboardStats | null;
  tab: NonNullable<AnnouncementFilter['tab']>;
  city: string;
  county: string;
  categories: EmploymentCategory[];
  onlyUnread: boolean;
  onlyTodayNew: boolean;
  sortBy: NonNullable<AnnouncementFilter['sortBy']>;
  fitMode: FitFilterMode;
  profileActive: boolean;
  sessionMode: SessionMode;
  rawCount: number;
  qualifiedCount: number;
  filteredOutCount: number;
  displayList: Announcement[];
  visibleItems: Announcement[];
  visibleCount: number;
  loadingList: boolean;
  selectedId: string | null;
  nowMs: number;
  todayYmd: string;
  detailMode: 'inline' | 'drawer';
  focusReading: boolean;
  listPaneWidth: number;
  isDraggingSplit: boolean;
  onSplitterPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onChangeTab: (tab: NonNullable<AnnouncementFilter['tab']>) => void;
  onChangeCity: (city: string) => void;
  onChangeCounty: (county: string) => void;
  onToggleCategory: (cat: EmploymentCategory) => void;
  onToggleUnread: () => void;
  onToggleTodayNew: () => void;
  onChangeSortBy: (sort: NonNullable<AnnouncementFilter['sortBy']>) => void;
  onChangeFitMode: (mode: FitFilterMode) => void;
  onResetFilters: () => void;
  onMarkAllRead: () => void;
  onExportExcel: () => void;
  onStartEnrich: () => void;
  onStartFastCrawl: () => void;
  onGoMine: () => void;
  onSelectAnnouncement: (id: string) => void;
  onToggleBookmark: (id: string, next: boolean) => void;
  onOpenExternal: (url: string) => void;
  onLoadMore: () => void;
  detailSlot: React.ReactNode;
}

/**
 * 在报看板四态主从双栏容器：
 * - 宽屏 inline 模式：左列表(可拖拽调宽) + 1px可拖分隔线 + 右常驻详情
 * - 专注阅读模式：隐藏左列表，右栏全宽展开
 * - 窄屏 drawer 模式：全宽列表 + 右侧滑出抽屉
 */
export const BoardView: React.FC<Props> = ({
  stats,
  tab,
  city,
  county,
  categories,
  onlyUnread,
  onlyTodayNew,
  sortBy,
  fitMode,
  profileActive,
  sessionMode,
  rawCount,
  qualifiedCount,
  filteredOutCount,
  displayList,
  visibleItems,
  visibleCount,
  loadingList,
  selectedId,
  nowMs,
  todayYmd,
  detailMode,
  focusReading,
  listPaneWidth,
  isDraggingSplit,
  onSplitterPointerDown,
  onChangeTab,
  onChangeCity,
  onChangeCounty,
  onToggleCategory,
  onToggleUnread,
  onToggleTodayNew,
  onChangeSortBy,
  onChangeFitMode,
  onResetFilters,
  onMarkAllRead,
  onExportExcel,
  onStartEnrich,
  onStartFastCrawl,
  onGoMine,
  onSelectAnnouncement,
  onToggleBookmark,
  onOpenExternal,
  onLoadMore,
  detailSlot,
}) => {
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || visibleCount >= displayList.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore();
      },
      { root: listScrollRef.current, rootMargin: '200px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visibleCount, displayList.length, onLoadMore]);

  const showListPane = !(detailMode === 'inline' && focusReading);
  const isDbEmpty = Boolean(stats && stats.totalActive + stats.expiredCount === 0);

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden bg-[#F8F9FB]">
      {/* 左栏：公告情报流 */}
      {showListPane && (
        <div
          style={detailMode === 'inline' ? { width: listPaneWidth } : undefined}
          className={`flex flex-col h-full bg-white shrink-0 overflow-hidden ${
            detailMode === 'inline' ? 'border-r border-slate-200/85' : 'flex-1 w-full'
          }`}
        >
          <BoardFilterBar
            stats={stats}
            tab={tab}
            city={city}
            county={county}
            categories={categories}
            onlyUnread={onlyUnread}
            onlyTodayNew={onlyTodayNew}
            sortBy={sortBy}
            fitMode={fitMode}
            profileActive={profileActive}
            sessionMode={sessionMode}
            qualifiedCount={qualifiedCount}
            allCount={rawCount}
            filteredOutCount={filteredOutCount}
            onChangeTab={onChangeTab}
            onChangeCity={onChangeCity}
            onChangeCounty={onChangeCounty}
            onToggleCategory={onToggleCategory}
            onToggleUnread={onToggleUnread}
            onToggleTodayNew={onToggleTodayNew}
            onChangeSortBy={onChangeSortBy}
            onChangeFitMode={onChangeFitMode}
            onResetFilters={onResetFilters}
            onMarkAllRead={onMarkAllRead}
            onExportExcel={onExportExcel}
            onStartEnrich={onStartEnrich}
          />

          {/* 未填个人条件时的克制轻量引导条 */}
          {!profileActive && sessionMode === 'main' && (
            <div className="px-3.5 py-2.5 bg-[#F5F8FF] border-b border-blue-200/75 flex items-center justify-between gap-2 text-[12px] shrink-0">
              <div className="flex items-center gap-2 text-[#1E3A8A] min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                <span className="truncate">填好学历专业，自动置顶你能报的岗位</span>
              </div>
              <button
                type="button"
                onClick={onGoMine}
                className="px-2.5 py-1 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[11.5px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <UserCheck className="w-3 h-3" />
                去填写
              </button>
            </div>
          )}

          {/* 列表滚动体 */}
          <div ref={listScrollRef} className="flex-1 overflow-y-auto bg-[#F8F9FB]/40">
            {loadingList ? (
              <ListSkeleton count={7} />
            ) : visibleItems.length === 0 ? (
              <div className="p-5">
                <EmptyState
                  compact
                  icon={isDbEmpty ? <Database className="w-5 h-5" /> : <FilterX className="w-5 h-5" />}
                  title={isDbEmpty ? '本地还没有招聘公告' : '当前条件下暂无符合的公告'}
                  description={
                    isDbEmpty
                      ? '点击顶部「极速刷新」即可抓取省直与山东 16 地市官方招考公告。'
                      : filteredOutCount > 0 && fitMode === 'qualified'
                      ? `还有 ${filteredOutCount} 条公告因硬门槛未匹配被自动收起，可切至「全部」复查。`
                      : '试试清空地市/搜索词，或点击顶部「极速刷新」获取最新招考。'
                  }
                  primaryAction={
                    isDbEmpty
                      ? { label: '立即极速抓取', onClick: onStartFastCrawl }
                      : filteredOutCount > 0 && fitMode === 'qualified'
                      ? { label: `查看全部 (${rawCount})`, onClick: () => onChangeFitMode('all') }
                      : { label: '重置筛选条件', onClick: onResetFilters }
                  }
                  secondaryAction={
                    !isDbEmpty && filteredOutCount > 0 && fitMode === 'qualified'
                      ? { label: '重置筛选', onClick: onResetFilters }
                      : undefined
                  }
                />
              </div>
            ) : (
              <div>
                {visibleItems.map((item) => (
                  <AnnouncementRow
                    key={item.id}
                    item={item}
                    selected={selectedId === item.id}
                    sessionMode={sessionMode}
                    nowMs={nowMs}
                    todayYmd={todayYmd}
                    onSelect={onSelectAnnouncement}
                    onToggleBookmark={onToggleBookmark}
                    onOpenExternal={onOpenExternal}
                  />
                ))}

                {visibleCount < displayList.length && (
                  <div ref={loadMoreRef} className="py-4 text-center bg-white">
                    <button
                      type="button"
                      onClick={onLoadMore}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#F3F5F8] hover:bg-slate-200/80 text-[12px] font-medium text-[#334155] cursor-pointer tabular-nums"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                      加载更多（已显示 {visibleCount} / {displayList.length}）
                    </button>
                  </div>
                )}

                {visibleCount >= displayList.length && displayList.length > 0 && (
                  <div className="py-4 text-center text-[11.5px] text-[#5B677A] tabular-nums">
                    已显示全部 {displayList.length} 条公告
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 可拖拽垂直分栏手柄（仅 inline 非专注态展示） */}
      {detailMode === 'inline' && !focusReading && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调节列表宽度"
          onPointerDown={onSplitterPointerDown}
          className={`w-[5px] -ml-[2px] -mr-[3px] z-10 cursor-col-resize relative group shrink-0 ${
            isDraggingSplit ? 'bg-[#1D4ED8]/25' : 'hover:bg-[#1D4ED8]/15'
          }`}
        >
          <div
            className={`absolute inset-y-0 left-[2px] w-[1px] transition-colors ${
              isDraggingSplit ? 'bg-[#1D4ED8]' : 'bg-transparent group-hover:bg-[#1D4ED8]/60'
            }`}
          />
        </div>
      )}

      {/* 右栏常驻详情（inline 模式下直接嵌入此处） */}
      {detailMode === 'inline' && detailSlot}
    </div>
  );
};
