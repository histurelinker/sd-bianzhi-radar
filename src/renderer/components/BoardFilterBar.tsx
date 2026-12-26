import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownWideNarrow,
  CheckCheck,
  Download,
  FileSpreadsheet,
  MoreHorizontal,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  AnnouncementFilter,
  DashboardStats,
  EmploymentCategory,
  SessionMode,
} from '@shared/types';
import { ALL_CITIES, SHANDONG_REGIONS } from '@shared/shandong-regions';
import { CATEGORY_TONE } from '../design/semantic';
import { SegmentedControl } from './ui/SegmentedControl';
import { SelectMenu } from './ui/SelectMenu';
import { Switch } from './ui/Switch';

export type FitFilterMode = 'qualified' | 'all' | 'filtered';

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
  qualifiedCount: number;
  allCount: number;
  filteredOutCount: number;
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
}

const ALL_CATEGORIES: EmploymentCategory[] = [
  'civil_servant',
  'public_official',
  'control_quota',
  'talent_intro',
  'soe_direct',
  'grassroots',
  'contract_dispatch',
];

/**
 * 在报看板左栏紧凑控制头（告别旧版两行 22 个按钮堆叠）：
 * - 第 1 行：资格档位 SegmentedControl（或状态标题）
 * - 第 2 行：状态下拉 + 排序下拉 + 地区/类别筛选 Popover + 更多操作（拆表/导出/全标已读）
 * - 第 3 行（按需）：已选筛选条件轻芯片，随点随删
 */
export const BoardFilterBar: React.FC<Props> = ({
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
  qualifiedCount,
  allCount,
  filteredOutCount,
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
}) => {
  const [filterOpen, setFilterOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [filterPos, setFilterPos] = useState<{ top: number; left: number }>({ top: 120, left: 80 });
  const [morePos, setMorePos] = useState<{ top: number; left: number }>({ top: 120, left: 200 });
  const filterRef = useRef<HTMLDivElement>(null);
  const filterPortalRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const morePortalRef = useRef<HTMLDivElement>(null);

  const updatePopoverPositions = useCallback(() => {
    const margin = 12;
    if (filterOpen && filterRef.current) {
      const rect = filterRef.current.getBoundingClientRect();
      const popW = Math.min(356, window.innerWidth - margin * 2);
      const left = Math.max(margin, Math.min(rect.right - popW, window.innerWidth - popW - margin));
      const top = Math.min(window.innerHeight - 160, Math.round(rect.bottom + 6));
      setFilterPos({ top, left: Math.round(left) });
    }
    if (moreOpen && moreRef.current) {
      const rect = moreRef.current.getBoundingClientRect();
      const popW = 192;
      const left = Math.max(margin, Math.min(rect.right - popW, window.innerWidth - popW - margin));
      const top = Math.min(window.innerHeight - 140, Math.round(rect.bottom + 6));
      setMorePos({ top, left: Math.round(left) });
    }
  }, [filterOpen, moreOpen]);

  useLayoutEffect(() => {
    if (!filterOpen && !moreOpen) return;
    updatePopoverPositions();
  }, [filterOpen, moreOpen, updatePopoverPositions]);

  useEffect(() => {
    if (!filterOpen && !moreOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (filterOpen && !filterRef.current?.contains(t) && !filterPortalRef.current?.contains(t)) {
        setFilterOpen(false);
      }
      if (moreOpen && !moreRef.current?.contains(t) && !morePortalRef.current?.contains(t)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFilterOpen(false);
        setMoreOpen(false);
      }
    };
    window.addEventListener('resize', updatePopoverPositions);
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', updatePopoverPositions);
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [filterOpen, moreOpen, updatePopoverPositions]);

  const isTrial = sessionMode === 'trial';
  const regionObj = SHANDONG_REGIONS.find((r) => r.city === city);
  const counties = regionObj?.counties || [];

  const statusOptions = [
    { value: 'active' as const, label: `在报全部 (${stats?.totalActive ?? 0})` },
    { value: 'urgent' as const, label: `48h 急报 (${stats?.urgentCount ?? 0})` },
    { value: 'upcoming' as const, label: `即将开报 (${stats?.upcomingCount ?? 0})` },
    { value: 'rolling' as const, label: `长期有效 (${stats?.rollingCount ?? 0})` },
    { value: 'needs_verify' as const, label: `待核时间 (${stats?.needsVerifyCount ?? 0})` },
    ...(!isTrial
      ? [{ value: 'saved' as const, label: `我收藏的 (${stats?.savedTabCount ?? stats?.bookmarkedCount ?? 0})` }]
      : []),
    { value: 'expired' as const, label: `已截止 (${stats?.expiredCount ?? 0})` },
  ];

  const sortOptions = [
    { value: 'smart' as const, label: '智能推荐' },
    { value: 'urgency' as const, label: '快截止优先' },
    { value: 'newest' as const, label: '最新发布' },
    { value: 'headcount' as const, label: '招录最多' },
  ];

  const activeFilterCount =
    (city ? 1 : 0) +
    (county ? 1 : 0) +
    categories.length +
    (!isTrial && onlyUnread ? 1 : 0) +
    (onlyTodayNew ? 1 : 0);

  return (
    <div className="bg-white border-b border-slate-200/85 px-3.5 py-2.5 space-y-2 shrink-0">
      {/* 第 1 行：资格档位分段切换（若已配条件且非收藏视图） */}
      {profileActive && tab !== 'saved' ? (
        <SegmentedControl
          size="xs"
          className="w-full grid grid-cols-3"
          value={fitMode}
          onChange={onChangeFitMode}
          options={[
            { value: 'qualified', label: '可报/待核', count: qualifiedCount, accent: 'emerald' },
            { value: 'all', label: '全部', count: allCount },
            { value: 'filtered', label: '被挡掉', count: filteredOutCount, accent: 'rose' },
          ]}
        />
      ) : (
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[13px] font-semibold text-[#0F172A]">
            {tab === 'saved' ? '我收藏与跟进的公告' : '招聘公告列表'}
          </span>
          <span className="text-[12px] text-[#5B677A] tabular-nums">共 {allCount} 条</span>
        </div>
      )}

      {/* 第 2 行：状态下拉 + 排序 + 筛选弹出层 + 更多操作 */}
      <div className="flex items-center gap-1.5">
        <SelectMenu
          size="xs"
          value={tab}
          onChange={onChangeTab}
          options={statusOptions}
          className="flex-1 min-w-[116px]"
          ariaLabel="筛选公告报名状态"
        />

        <SelectMenu
          size="xs"
          value={sortBy}
          onChange={onChangeSortBy}
          options={sortOptions}
          icon={<ArrowDownWideNarrow className="w-3.5 h-3.5" />}
          className="w-[112px] shrink-0"
          align="right"
          ariaLabel="公告排序方式"
        />

        {/* 高级筛选弹出面板（省直+16地市、区县、7类编制、未读/今日） */}
        <div
          ref={filterRef}
          data-popover-open={filterOpen ? 'true' : undefined}
          className="relative shrink-0"
        >
          <button
            type="button"
            onClick={() => {
              setMoreOpen(false);
              setFilterOpen((v) => !v);
            }}
            className={`h-7 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
              filterOpen || activeFilterCount > 0
                ? 'bg-[#EEF3FF] border-[#1D4ED8]/35 text-[#1D4ED8]'
                : 'bg-white border-slate-200/90 text-[#334155] hover:bg-[#F8F9FB]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>筛选</span>
            {activeFilterCount > 0 && (
              <span className="px-1.5 py-0 rounded-full bg-[#1D4ED8] text-white text-[10.5px] tabular-nums">
                {activeFilterCount}
              </span>
            )}
          </button>

          {filterOpen &&
            createPortal(
              <div
                ref={filterPortalRef}
                data-popover-open="true"
                style={{ top: `${filterPos.top}px`, left: `${filterPos.left}px` }}
                className="app-no-drag fixed w-[356px] max-w-[calc(100vw-24px)] max-h-[calc(100vh-140px)] overflow-y-auto rounded-xl bg-white p-4 z-[115] shadow-popover animate-popover space-y-3.5 text-[12px]"
              >
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <span className="font-semibold text-[#0F172A] text-[13px]">地区与编制筛选</span>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={onResetFilters}
                      className="text-[12px] text-rose-600 hover:text-rose-700 font-medium cursor-pointer"
                    >
                      重置全部
                    </button>
                  )}
                </div>

                {/* 省直 + 16 地市 */}
                <div className="space-y-1.5">
                  <div className="text-[11.5px] font-semibold text-[#5B677A]">省直与 16 地市</div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => onChangeCity('')}
                      className={`px-2 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                        !city
                          ? 'bg-[#1D4ED8] text-white'
                          : 'bg-[#F3F5F8] text-[#334155] hover:bg-slate-200/80'
                      }`}
                    >
                      全山东
                    </button>
                    {ALL_CITIES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => onChangeCity(city === c ? '' : c)}
                        className={`px-2 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                          city === c
                            ? 'bg-[#1D4ED8] text-white'
                            : 'bg-[#F3F5F8] text-[#334155] hover:bg-slate-200/80'
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 区县联动 */}
                {counties.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-100">
                    <div className="text-[11.5px] font-semibold text-[#5B677A]">{city}下辖区县</div>
                    <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                      <button
                        type="button"
                        onClick={() => onChangeCounty('')}
                        className={`px-2 py-1 rounded-md text-[11.5px] font-medium cursor-pointer ${
                          !county
                            ? 'bg-[#1D4ED8] text-white'
                            : 'bg-[#F3F5F8] text-[#334155] hover:bg-slate-200/80'
                        }`}
                      >
                        全部区县
                      </button>
                      {counties.map((ct) => (
                        <button
                          key={ct}
                          type="button"
                          onClick={() => onChangeCounty(county === ct ? '' : ct)}
                          className={`px-2 py-1 rounded-md text-[11.5px] font-medium cursor-pointer ${
                            county === ct
                              ? 'bg-[#1D4ED8] text-white'
                              : 'bg-[#F3F5F8] text-[#334155] hover:bg-slate-200/80'
                          }`}
                        >
                          {ct}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 7 类编制 */}
                <div className="space-y-1.5 pt-2 border-t border-slate-100">
                  <div className="text-[11.5px] font-semibold text-[#5B677A]">编制类型（可多选）</div>
                  <div className="flex flex-wrap gap-1.5">
                    {ALL_CATEGORIES.map((cat) => {
                      const active = categories.includes(cat);
                      const tone = CATEGORY_TONE[cat];
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => onToggleCategory(cat)}
                          className={`px-2.5 py-1 rounded-md border text-[11.5px] font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                            active
                              ? `${tone.pillClass} ring-1 ring-current/35`
                              : 'bg-white border-slate-200 text-[#475569] hover:bg-[#F8F9FB]'
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${tone.dotClass}`} />
                          {tone.shortLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 快捷开关 */}
                <div className="space-y-2 pt-2.5 border-t border-slate-100">
                  {!isTrial && (
                    <div className="flex items-center justify-between">
                      <span className="text-[#334155] font-medium">
                        只看未读公告
                        {stats?.unreadActiveCount ? (
                          <span className="text-[#5B677A] ml-1 tabular-nums">({stats.unreadActiveCount})</span>
                        ) : null}
                      </span>
                      <Switch size="sm" checked={onlyUnread} onChange={onToggleUnread} ariaLabel="只看未读公告" />
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-[#334155] font-medium">
                      只看今日新出
                      {stats?.todayNewCount ? (
                        <span className="text-[#5B677A] ml-1 tabular-nums">({stats.todayNewCount})</span>
                      ) : null}
                    </span>
                    <Switch size="sm" checked={onlyTodayNew} onChange={onToggleTodayNew} ariaLabel="只看今日新出" />
                  </div>
                </div>
              </div>,
              document.body
            )}
        </div>

        {/* 更多批量动作 */}
        <div
          ref={moreRef}
          data-popover-open={moreOpen ? 'true' : undefined}
          className="relative shrink-0"
        >
          <button
            type="button"
            onClick={() => {
              setFilterOpen(false);
              setMoreOpen((v) => !v);
            }}
            className="h-7 w-7 rounded-lg border border-slate-200/90 bg-white hover:bg-[#F8F9FB] text-[#475569] flex items-center justify-center cursor-pointer transition-colors"
            title="批量操作（拆解岗位表 / 导出 Excel / 全部标已读）"
            aria-label="更多操作"
          >
            <MoreHorizontal className="w-4 h-4" />
          </button>

          {moreOpen &&
            createPortal(
              <div
                ref={morePortalRef}
                data-popover-open="true"
                style={{ top: `${morePos.top}px`, left: `${morePos.left}px` }}
                className="app-no-drag fixed w-48 rounded-xl bg-white py-1.5 z-[115] shadow-popover animate-popover text-[12.5px]"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onStartEnrich();
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-[#F3F5F8] text-[#0F172A] flex items-center gap-2 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                  <span>拆解待解析岗位表</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onExportExcel();
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-[#F3F5F8] text-[#0F172A] flex items-center gap-2 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  <span>导出当前筛选 Excel</span>
                </button>
                {!isTrial && (stats?.unreadActiveCount || 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onMarkAllRead();
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-[#F3F5F8] text-[#0F172A] flex items-center gap-2 cursor-pointer border-t border-slate-100"
                  >
                    <CheckCheck className="w-3.5 h-3.5 text-[#5B677A]" />
                    <span>全部在报标为已读</span>
                  </button>
                )}
              </div>,
              document.body
            )}
        </div>
      </div>

      {/* 第 3 行（仅存在细筛条件时展示轻芯片） */}
      {activeFilterCount > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {city && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EEF3FF] text-[#1D4ED8] text-[11.5px] font-medium">
              {city}
              {county ? `·${county}` : ''}
              <button
                type="button"
                onClick={() => onChangeCity('')}
                className="hover:text-[#1E3A8A] cursor-pointer"
                aria-label="移除地区筛选"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          {categories.map((cat) => (
            <span
              key={cat}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F3F5F8] text-[#334155] border border-slate-200/80 text-[11.5px] font-medium"
            >
              {CATEGORY_TONE[cat]?.shortLabel || cat}
              <button
                type="button"
                onClick={() => onToggleCategory(cat)}
                className="text-[#5B677A] hover:text-[#0F172A] cursor-pointer"
                aria-label="移除编制筛选"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          {!isTrial && onlyUnread && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#F3F5F8] text-[#334155] border border-slate-200/80 text-[11.5px] font-medium">
              只看未读
              <button
                type="button"
                onClick={onToggleUnread}
                className="text-[#5B677A] hover:text-[#0F172A] cursor-pointer"
                aria-label="移除只看未读筛选"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          {onlyTodayNew && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200/80 text-[11.5px] font-medium">
              今日新出
              <button
                type="button"
                onClick={onToggleTodayNew}
                className="hover:text-emerald-950 cursor-pointer"
                aria-label="移除今日新出筛选"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}
          <button
            type="button"
            onClick={onResetFilters}
            className="text-[11.5px] text-[#5B677A] hover:text-rose-600 px-1 cursor-pointer"
          >
            清空
          </button>
        </div>
      )}
    </div>
  );
};
