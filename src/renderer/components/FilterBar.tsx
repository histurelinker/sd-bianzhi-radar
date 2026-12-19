import React, { useEffect, useState } from 'react';
import {
  ArrowDownWideNarrow,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Download,
  FileSpreadsheet,
  Filter,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AnnouncementFilter,
  DashboardStats,
  EmploymentCategory,
  SessionMode,
} from '@shared/types';
import { ALL_CITIES, CATEGORY_META, SHANDONG_REGIONS } from '@shared/shandong-regions';

export type FitFilterMode = 'qualified' | 'all' | 'filtered';

interface Props {
  stats: DashboardStats | null;
  tab: NonNullable<AnnouncementFilter['tab']>;
  city: string;
  county: string;
  categories: EmploymentCategory[];
  keyword: string;
  onlyUnread: boolean;
  onlyTodayNew: boolean;
  sortBy: NonNullable<AnnouncementFilter['sortBy']>;
  fitMode: FitFilterMode;
  profileActive: boolean;
  sessionMode: SessionMode;
  collapsed: boolean;
  resultCount: number;
  filteredOutCount: number;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  onChangeTab: (tab: NonNullable<AnnouncementFilter['tab']>) => void;
  onChangeCity: (city: string) => void;
  onChangeCounty: (county: string) => void;
  onToggleCategory: (cat: EmploymentCategory) => void;
  onChangeKeyword: (kw: string) => void;
  onToggleUnread: () => void;
  onToggleTodayNew: () => void;
  onChangeSortBy: (sort: NonNullable<AnnouncementFilter['sortBy']>) => void;
  onChangeFitMode: (mode: FitFilterMode) => void;
  onToggleCollapsed: () => void;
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

export const FilterBar: React.FC<Props> = ({
  stats,
  tab,
  city,
  county,
  categories,
  keyword,
  onlyUnread,
  onlyTodayNew,
  sortBy,
  fitMode,
  profileActive,
  sessionMode,
  collapsed,
  resultCount,
  filteredOutCount,
  searchInputRef,
  onChangeTab,
  onChangeCity,
  onChangeCounty,
  onToggleCategory,
  onChangeKeyword,
  onToggleUnread,
  onToggleTodayNew,
  onChangeSortBy,
  onChangeFitMode,
  onToggleCollapsed,
  onResetFilters,
  onMarkAllRead,
  onExportExcel,
  onStartEnrich,
}) => {
  const [localKw, setLocalKw] = useState(keyword);

  // 250ms 搜索防抖，防止每打一个字触发一次全库扫描
  useEffect(() => {
    setLocalKw(keyword);
  }, [keyword]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (localKw !== keyword) onChangeKeyword(localKw);
    }, 250);
    return () => clearTimeout(t);
  }, [localKw, keyword, onChangeKeyword]);

  const isTrial = sessionMode === 'trial';
  const regionObj = SHANDONG_REGIONS.find((r) => r.city === city);
  const counties = regionObj?.counties || [];

  const statusTabs: Array<{ key: NonNullable<AnnouncementFilter['tab']>; label: string; count?: number }> = [
    { key: 'active', label: '在报全部', count: stats?.totalActive },
    { key: 'urgent', label: '48h急报', count: stats?.urgentCount },
    { key: 'upcoming', label: '即将开始', count: stats?.upcomingCount },
    { key: 'rolling', label: '长期有效', count: stats?.rollingCount },
    { key: 'needs_verify', label: '待核时间', count: stats?.needsVerifyCount },
    ...(!isTrial ? [{ key: 'saved' as const, label: '我收藏的', count: stats?.bookmarkedCount }] : []),
    { key: 'expired', label: '已截止', count: stats?.expiredCount },
  ];

  const hasActiveNarrowFilters = Boolean(city || county || categories.length > 0 || keyword.trim() || onlyUnread || onlyTodayNew);

  return (
    <div className="bg-white border-b border-slate-200 px-5 py-2.5 space-y-2 shrink-0">
      {/* 第 1 行：状态单行标签 + 搜索框 + 排序 + 展开地区/类别筛选 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1 overflow-x-auto">
          {statusTabs.map((t) => {
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => onChangeTab(t.key)}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 transition shrink-0 cursor-pointer ${
                  active
                    ? t.key === 'urgent'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <span>{t.label}</span>
                {typeof t.count === 'number' && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                      active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 搜索框（支持多词空格 AND 匹配岗位表内专业/单位） */}
          <div className="relative w-56 sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              ref={searchInputRef}
              value={localKw}
              onChange={(e) => setLocalKw(e.target.value)}
              placeholder="搜岗位、专业或单位（空格多词）..."
              className="w-full pl-8 pr-7 py-1.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-xs text-slate-800 focus:outline-none focus:border-blue-500"
            />
            {localKw && (
              <button
                type="button"
                onClick={() => {
                  setLocalKw('');
                  onChangeKeyword('');
                }}
                className="absolute right-2 top-2 p-0.5 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                title="清空搜索"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* 排序选择器 */}
          <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2 py-1 text-xs">
            <ArrowDownWideNarrow className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={sortBy}
              onChange={(e) => onChangeSortBy(e.target.value as NonNullable<AnnouncementFilter['sortBy']>)}
              className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
            >
              <option value="smart">智能推荐排序</option>
              <option value="urgency">快截止优先</option>
              <option value="newest">最新发布优先</option>
              <option value="headcount">招录人数最多</option>
            </select>
          </div>

          {/* 折叠/展开 地区与编制筛选 */}
          <button
            type="button"
            onClick={onToggleCollapsed}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
              !collapsed || city || categories.length > 0
                ? 'bg-blue-50 border-blue-200 text-blue-700'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            <Filter className="w-3.5 h-3.5" />
            <span>地市与类别</span>
            {(city || categories.length > 0) && (
              <span className="px-1 rounded bg-blue-600 text-white text-[10px]">
                {(city ? 1 : 0) + categories.length}
              </span>
            )}
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* 第 2 行：快捷芯片（个人条件筛选档位 / 未读 / 今日新出）+ 批量动作 */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {profileActive && (
            <div className="inline-flex items-center rounded-xl bg-slate-100 p-0.5 text-[11px] font-bold">
              <button
                type="button"
                onClick={() => onChangeFitMode('qualified')}
                className={`px-2.5 py-1 rounded-lg transition cursor-pointer flex items-center gap-1 ${
                  fitMode === 'qualified' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Sparkles className="w-3 h-3" />
                看我能报/待核 ({resultCount})
              </button>
              <button
                type="button"
                onClick={() => onChangeFitMode('all')}
                className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  fitMode === 'all' ? 'bg-slate-800 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                显示全部
              </button>
              <button
                type="button"
                onClick={() => onChangeFitMode('filtered')}
                className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  fitMode === 'filtered' ? 'bg-rose-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                看被挡掉的 ({filteredOutCount})
              </button>
            </div>
          )}

          {!isTrial && (
            <button
              type="button"
              onClick={onToggleUnread}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                onlyUnread
                  ? 'bg-blue-600 border-blue-600 text-white'
                  : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
              }`}
            >
              只看未读{stats?.unreadActiveCount ? ` (${stats.unreadActiveCount})` : ''}
            </button>
          )}

          <button
            type="button"
            onClick={onToggleTodayNew}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
              onlyTodayNew
                ? 'bg-emerald-600 border-emerald-600 text-white'
                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
            }`}
          >
            今日新出{stats?.todayNewCount ? ` (${stats.todayNewCount})` : ''}
          </button>

          {hasActiveNarrowFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="px-2 py-1 rounded-lg text-[11px] text-rose-600 hover:bg-rose-50 font-semibold cursor-pointer"
            >
              清空筛选
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          {!isTrial && (stats?.unreadActiveCount || 0) > 0 && (
            <button
              type="button"
              onClick={onMarkAllRead}
              className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-600 font-medium flex items-center gap-1 cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              全标已读
            </button>
          )}
          <button
            type="button"
            onClick={onStartEnrich}
            className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-200 text-slate-600 font-medium flex items-center gap-1 cursor-pointer"
            title="自动下载并拆解尚未解析的 Excel / Word / PDF 岗位表"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            拆解岗位表
          </button>
          <button
            type="button"
            onClick={onExportExcel}
            className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 text-slate-600 font-medium flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            导出表格
          </button>
        </div>
      </div>

      {/* 可折叠区：地市 + 区县 + 7 类编制 */}
      {!collapsed && (
        <div className="pt-2 border-t border-slate-100 space-y-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-slate-400 font-semibold mr-1">地市：</span>
            <button
              type="button"
              onClick={() => {
                onChangeCity('');
                onChangeCounty('');
              }}
              className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                !city ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              全山东
            </button>
            {ALL_CITIES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => {
                  onChangeCity(city === c ? '' : c);
                  onChangeCounty('');
                }}
                className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                  city === c ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {c}
              </button>
            ))}
          </div>

          {counties.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-slate-400 font-semibold mr-1">{city}区县：</span>
              <button
                type="button"
                onClick={() => onChangeCounty('')}
                className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                  !county ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                全部区县
              </button>
              {counties.map((ct) => (
                <button
                  key={ct}
                  type="button"
                  onClick={() => onChangeCounty(county === ct ? '' : ct)}
                  className={`px-2 py-0.5 rounded-md font-medium cursor-pointer ${
                    county === ct ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {ct}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1">
            <span className="text-slate-400 font-semibold mr-1">编制类型：</span>
            {ALL_CATEGORIES.map((cat) => {
              const active = categories.includes(cat);
              const meta = CATEGORY_META[cat];
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => onToggleCategory(cat)}
                  className={`px-2 py-0.5 rounded-md border font-medium cursor-pointer transition ${
                    active ? meta.colorClass + ' ring-1 ring-current' : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {active ? '✓ ' : ''}
                  {meta.shortLabel}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
