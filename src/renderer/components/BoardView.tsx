import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Database, FilterX, Sparkles, UserCheck } from 'lucide-react';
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
  keyword: string;
  activeTrialId: string | null;
  profileActive: boolean;
  sessionMode: SessionMode;
  rawCount: number;
  qualifiedCount: number;
  filteredOutCount: number;
  displayList: Announcement[];
  loadingList: boolean;
  selectedId: string | null;
  density: 'standard' | 'compact';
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
  detailSlot: React.ReactNode;
}

const VIRTUAL_OVERSCAN = 8;

/**
 * 轻量可变高虚拟行测量包裹器：实时反馈每行真实渲染高度，支持拖拽分栏与标准/紧凑密度自适应
 */
const VirtualRowWrapper: React.FC<{
  itemId: string;
  top: number;
  measureEpoch: number;
  onMeasure: (id: string, height: number) => void;
  children: React.ReactNode;
}> = React.memo(({ itemId, top, measureEpoch, onMeasure, children }) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.getBoundingClientRect().height;
    if (h > 20) onMeasure(itemId, Math.round(h));
  }, [itemId, onMeasure, measureEpoch]);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 20) onMeasure(itemId, Math.round(h));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [itemId, onMeasure]);

  return (
    <div
      ref={ref}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        transform: `translateY(${top}px)`,
      }}
    >
      {children}
    </div>
  );
});

/**
 * 在报看板四态主从双栏容器（内置零依赖可变高虚拟滚动，支持数千条公告零掉帧）：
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
  keyword,
  activeTrialId,
  profileActive,
  sessionMode,
  rawCount,
  qualifiedCount,
  filteredOutCount,
  displayList,
  loadingList,
  selectedId,
  density,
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
  detailSlot,
}) => {
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const heightsRef = useRef<Map<string, number>>(new Map());
  const displayListRef = useRef<Announcement[]>(displayList);
  displayListRef.current = displayList;
  const scrollTopRef = useRef(0);
  const [measureVersion, setMeasureVersion] = useState(0);
  const [measureEpoch, setMeasureEpoch] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(720);
  const scrollRafRef = useRef<number | null>(null);

  const estimatedRowHeight = density === 'compact' ? 86 : 114;
  const estimatedRowHeightRef = useRef(estimatedRowHeight);
  estimatedRowHeightRef.current = estimatedRowHeight;

  // 密度、模式或分栏拖拽结束时清空旧高度缓存重测（拖拽进行中不抖动清空 P1-2）
  const prevWidthRef = useRef(listPaneWidth);
  const prevDensityRef = useRef(density);
  const prevDetailModeRef = useRef(detailMode);
  useEffect(() => {
    if (isDraggingSplit) return;
    if (
      prevWidthRef.current === listPaneWidth &&
      prevDensityRef.current === density &&
      prevDetailModeRef.current === detailMode
    ) {
      return;
    }
    prevWidthRef.current = listPaneWidth;
    prevDensityRef.current = density;
    prevDetailModeRef.current = detailMode;
    heightsRef.current.clear();
    setMeasureEpoch((e) => e + 1);
    setMeasureVersion((v) => v + 1);
  }, [density, listPaneWidth, detailMode, isDraggingSplit]);

  // 定期修剪离屏已删除公告的高度缓存，防止长驻托盘多日后 Map 无界增长
  useEffect(() => {
    if (heightsRef.current.size > displayList.length + 500) {
      const liveIds = new Set(displayList.map((d) => d.id));
      for (const k of heightsRef.current.keys()) {
        if (!liveIds.has(k)) heightsRef.current.delete(k);
      }
    }
  }, [displayList]);

  // 挂载/退出专注阅读重建滚动容器，或 loadingList 结束时，恢复或对齐真实 scrollTop 防止白屏（P0-3）
  useEffect(() => {
    const el = listScrollRef.current;
    if (!el) return;
    const syncViewport = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    syncViewport();
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const restored = Math.min(scrollTopRef.current, maxScroll);
    if (Math.abs(el.scrollTop - restored) > 1) {
      el.scrollTop = restored;
    }
    scrollTopRef.current = el.scrollTop;
    setScrollTop(el.scrollTop);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncViewport);
    ro.observe(el);
    return () => ro.disconnect();
  }, [detailMode, focusReading, loadingList]);

  const handleMeasureRow = useCallback((id: string, height: number) => {
    const prev = heightsRef.current.get(id);
    if (prev !== undefined && Math.abs(prev - height) <= 1) return;
    const oldH = prev ?? estimatedRowHeightRef.current;
    const delta = height - oldH;
    heightsRef.current.set(id, height);

    // 向上滚入未测量行时同步补偿 scrollTop，防止视口内卡片跳动（P1-2）
    const scroller = listScrollRef.current;
    if (scroller && delta !== 0 && scroller.scrollTop > 0) {
      const list = displayListRef.current;
      let y = 0;
      for (let i = 0; i < list.length; i++) {
        if (list[i].id === id) {
          if (y < scroller.scrollTop) {
            const nextTop = Math.max(0, scroller.scrollTop + delta);
            scroller.scrollTop = nextTop;
            scrollTopRef.current = nextTop;
            setScrollTop(nextTop);
          }
          break;
        }
        y += heightsRef.current.get(list[i].id) ?? estimatedRowHeightRef.current;
      }
    }
    setMeasureVersion((v) => v + 1);
  }, []);

  const handleListScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (listScrollRef.current) {
        scrollTopRef.current = listScrollRef.current.scrollTop;
        setScrollTop(listScrollRef.current.scrollTop);
      }
    });
  }, []);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  // 构建前缀偏移数组（O(n) 纯数字累加，即使 5000 条也 < 0.2ms）
  const layoutMetrics = useMemo(() => {
    const n = displayList.length;
    const offsets = new Float64Array(n + 1);
    let y = 0;
    for (let i = 0; i < n; i++) {
      offsets[i] = y;
      const h = heightsRef.current.get(displayList[i].id) ?? estimatedRowHeight;
      y += h;
    }
    offsets[n] = y;
    return { offsets, totalHeight: y };
  }, [displayList, estimatedRowHeight, measureVersion]);

  // 切换筛选条件、搜索词或亲友试算档案时回到顶部（P1-2）
  const filterResetSig = `${sessionMode}|${activeTrialId || ''}|${tab}|${city}|${county}|${categories.join(',')}|${keyword.trim()}|${onlyUnread}|${onlyTodayNew}|${sortBy}|${fitMode}`;
  const prevFilterResetSigRef = useRef(filterResetSig);
  useEffect(() => {
    if (prevFilterResetSigRef.current === filterResetSig) return;
    prevFilterResetSigRef.current = filterResetSig;
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
    scrollTopRef.current = 0;
    setScrollTop(0);
  }, [filterResetSig]);

  // 列表缩小时按真实 scrollHeight 夹紧 scrollTop，避免把底部页脚回弹 49px（P1-1）
  useEffect(() => {
    const scroller = listScrollRef.current;
    if (!scroller) return;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (scroller.scrollTop > maxScroll + 2) {
      scroller.scrollTop = maxScroll;
      scrollTopRef.current = maxScroll;
      setScrollTop(maxScroll);
    }
  }, [layoutMetrics.totalHeight, viewportHeight]);

  // 键盘上下切换或通知定位时，自动将目标行平滑滚入可见视口（兼容虚拟化未挂载行与异步加载 P1-2）
  const prevSelectedIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId || selectedId === prevSelectedIdRef.current) {
      if (!selectedId) prevSelectedIdRef.current = null;
      return;
    }
    const scroller = listScrollRef.current;
    if (!scroller) return;
    const idx = displayList.findIndex((x) => x.id === selectedId);
    if (idx < 0) return;
    prevSelectedIdRef.current = selectedId;
    const rowTop = layoutMetrics.offsets[idx];
    const rowBottom = layoutMetrics.offsets[idx + 1];
    const curTop = scroller.scrollTop;
    const curBottom = curTop + scroller.clientHeight;
    if (rowTop < curTop) {
      const nextTop = Math.max(0, rowTop - 8);
      scroller.scrollTop = nextTop;
      scrollTopRef.current = nextTop;
      setScrollTop(nextTop);
    } else if (rowBottom > curBottom) {
      const nextTop = Math.max(0, rowBottom - scroller.clientHeight + 8);
      scroller.scrollTop = nextTop;
      scrollTopRef.current = nextTop;
      setScrollTop(nextTop);
    }
  }, [selectedId, displayList, layoutMetrics]);

  // 二分查找当前可视切片范围
  const visibleSlice = useMemo(() => {
    const n = displayList.length;
    if (n === 0) return { start: 0, end: -1 };
    const { offsets } = layoutMetrics;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] <= scrollTop) lo = mid + 1;
      else hi = mid;
    }
    const start = Math.max(0, lo - VIRTUAL_OVERSCAN);
    const maxY = scrollTop + viewportHeight;
    let end = lo;
    while (end < n - 1 && offsets[end] < maxY) {
      end += 1;
    }
    end = Math.min(n - 1, end + VIRTUAL_OVERSCAN);
    return { start, end };
  }, [displayList.length, layoutMetrics, scrollTop, viewportHeight]);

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

          {/* 列表滚动体（可变高虚拟列表，数千条零掉帧） */}
          <div
            ref={listScrollRef}
            onScroll={handleListScroll}
            className="flex-1 overflow-y-auto bg-[#F8F9FB]/40"
          >
            {loadingList ? (
              <ListSkeleton count={7} />
            ) : displayList.length === 0 ? (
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
                <div
                  style={{
                    position: 'relative',
                    height: `${Math.max(0, layoutMetrics.totalHeight)}px`,
                    width: '100%',
                  }}
                >
                  {visibleSlice.end >= visibleSlice.start &&
                    displayList.slice(visibleSlice.start, visibleSlice.end + 1).map((item, offsetIdx) => {
                      const realIdx = visibleSlice.start + offsetIdx;
                      return (
                        <VirtualRowWrapper
                          key={item.id}
                          itemId={item.id}
                          top={layoutMetrics.offsets[realIdx]}
                          measureEpoch={measureEpoch}
                          onMeasure={handleMeasureRow}
                        >
                          <AnnouncementRow
                            item={item}
                            selected={selectedId === item.id}
                            sessionMode={sessionMode}
                            density={density}
                            nowMs={nowMs}
                            todayYmd={todayYmd}
                            onSelect={onSelectAnnouncement}
                            onToggleBookmark={onToggleBookmark}
                            onOpenExternal={onOpenExternal}
                          />
                        </VirtualRowWrapper>
                      );
                    })}
                </div>
                <div className="py-4 text-center text-[11.5px] text-[#5B677A] tabular-nums">
                  已显示全部 {displayList.length} 条公告
                </div>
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
