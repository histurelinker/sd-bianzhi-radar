import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  CalendarDays,
  ChevronUp,
  ClipboardList,
  Clock,
  Inbox,
  MessageCircle,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Radar,
  Settings,
  Sparkles,
  Sun,
  UserCheck,
  Users,
  Wrench,
} from 'lucide-react';
import {
  AppSettings,
  CandidateProfile,
  DashboardStats,
  SessionMode,
  TrialProfilePreset,
} from '@shared/types';
import { calculateAgeYears, EDU_LABEL } from '@shared/matcher';

export type MainView = 'board' | 'tracker' | 'calendar' | 'wechat' | 'mine' | 'maintainer';
export type SmartViewKey = 'urgent' | 'today' | 'saved' | 'unread';

interface Props {
  activeView: MainView;
  activeSmartView: SmartViewKey | null;
  collapsed: boolean;
  canToggleCollapse?: boolean;
  stats: DashboardStats | null;
  settings: AppSettings;
  profile: CandidateProfile;
  sessionMode: SessionMode;
  activeTrialPreset: TrialProfilePreset | null;
  trialPresets: TrialProfilePreset[];
  hasPendingUpdate: boolean;
  resolvedDark: boolean;
  onToggleDarkTheme: () => void;
  onChangeView: (view: MainView) => void;
  onSelectSmartView: (smart: SmartViewKey) => void;
  onSwitchToMainProfile: () => void;
  onSwitchToTrialProfile: (presetId: string) => void;
  onOpenTrialManager: () => void;
  onOpenSettings: () => void;
  onOpenUpdateModal: () => void;
  onToggleCollapse: () => void;
}

/**
 * 经典商业桌面左侧导航栏（Linear / 飞书风格，宽 216px / 折叠 64px）
 */
export const AppSidebar: React.FC<Props> = ({
  activeView,
  activeSmartView,
  collapsed,
  canToggleCollapse = true,
  stats,
  settings,
  profile,
  sessionMode,
  activeTrialPreset,
  trialPresets,
  hasPendingUpdate,
  resolvedDark,
  onToggleDarkTheme,
  onChangeView,
  onSelectSmartView,
  onSwitchToMainProfile,
  onSwitchToTrialProfile,
  onOpenTrialManager,
  onOpenSettings,
  onOpenUpdateModal,
  onToggleCollapse,
}) => {
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onDocKey, true);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onDocKey, true);
    };
  }, [profileMenuOpen]);

  const isTrial = sessionMode === 'trial';
  const age = calculateAgeYears(profile.birthYearMonth);
  const profileSubtitle = [
    profile.education ? EDU_LABEL[profile.education] : '',
    profile.majors[0] || '',
    age !== null ? `${age}岁` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const mainNav: Array<{
    key: MainView;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      key: 'board',
      label: '在报看板',
      icon: <Radar className="w-[16px] h-[16px] shrink-0" />,
      badge: stats?.totalActive,
    },
    {
      key: 'tracker',
      label: '我的报考',
      icon: <ClipboardList className="w-[16px] h-[16px] shrink-0" />,
      badge: !isTrial ? stats?.activeTrackedCount ?? stats?.trackedCount : undefined,
    },
    {
      key: 'calendar',
      label: '报考日历',
      icon: <CalendarDays className="w-[16px] h-[16px] shrink-0" />,
    },
    {
      key: 'wechat',
      label: '公众号查漏',
      icon: <MessageCircle className="w-[16px] h-[16px] shrink-0" />,
    },
    {
      key: 'mine',
      label: '我的条件',
      icon: <UserCheck className="w-[16px] h-[16px] shrink-0" />,
    },
  ];

  if (settings.maintainerMode) {
    mainNav.push({
      key: 'maintainer',
      label: '维护者中心',
      icon: <Wrench className="w-[16px] h-[16px] shrink-0" />,
    });
  }

  const rawSmartViews: Array<{
    key: SmartViewKey;
    label: string;
    icon: React.ReactNode;
    count?: number;
    accentDot?: string;
    hidden?: boolean;
  }> = [
    {
      key: 'urgent',
      label: '48h 急报',
      icon: <Clock className="w-[15px] h-[15px] shrink-0" />,
      count: stats?.urgentCount,
      accentDot: (stats?.urgentCount || 0) > 0 ? 'bg-rose-500' : undefined,
    },
    {
      key: 'today',
      label: '今日新出',
      icon: <Sparkles className="w-[15px] h-[15px] shrink-0" />,
      count: stats?.todayNewCount,
    },
    {
      key: 'saved',
      label: '我收藏的',
      icon: <Bookmark className="w-[15px] h-[15px] shrink-0" />,
      count: stats?.savedTabCount ?? stats?.bookmarkedCount,
      hidden: isTrial,
    },
    {
      key: 'unread',
      label: '未读公告',
      icon: <Inbox className="w-[15px] h-[15px] shrink-0" />,
      count: stats?.unreadActiveCount,
      hidden: isTrial,
    },
  ];
  const smartViews = rawSmartViews.filter((x) => !x.hidden);

  return (
    <aside
      style={{ width: collapsed ? 64 : 216 }}
      className="bg-[#F3F5F8] border-r border-slate-200/85 flex flex-col justify-between shrink-0 select-none transition-[width] duration-150"
    >
      {/* 上半区：主导航 + 快捷视图 */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
        <div className="space-y-0.5">
          {!collapsed && (
            <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-[#5B677A]">
              工作台
            </div>
          )}
          {mainNav.map((item) => {
            const active = activeView === item.key && !(item.key === 'board' && activeSmartView !== null);
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onChangeView(item.key)}
                title={collapsed ? item.label : undefined}
                className={`relative w-full h-9 rounded-[9px] flex items-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/30 ${
                  collapsed ? 'justify-center px-0' : 'justify-between px-2.5'
                } ${
                  active
                    ? 'bg-white text-[#0F172A] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06),0_0_0_1px_rgba(15,23,42,0.05)]'
                    : 'text-[#475569] hover:bg-black/[0.04] hover:text-[#0F172A] font-medium'
                }`}
              >
                {active && (
                  <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[#1D4ED8]" />
                )}
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className={active ? 'text-[#1D4ED8]' : 'text-[#5B677A]'}>{item.icon}</span>
                  {!collapsed && <span className="text-[13px] truncate">{item.label}</span>}
                </span>
                {!collapsed && typeof item.badge === 'number' && item.badge > 0 && (
                  <span
                    className={`px-1.5 py-[1px] rounded-md text-[11px] font-medium tabular-nums ${
                      active ? 'bg-[#EEF3FF] text-[#1D4ED8]' : 'text-[#5B677A]'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* 快捷筛选视图 */}
        <div className="space-y-0.5 pt-1 border-t border-slate-200/75">
          {!collapsed && (
            <div className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-[#5B677A]">
              快捷视图
            </div>
          )}
          {smartViews.map((sv) => {
            const active = activeView === 'board' && activeSmartView === sv.key;
            return (
              <button
                key={sv.key}
                type="button"
                onClick={() => onSelectSmartView(sv.key)}
                title={collapsed ? sv.label : undefined}
                className={`relative w-full h-8 rounded-[8px] flex items-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]/30 ${
                  collapsed ? 'justify-center px-0' : 'justify-between px-2.5'
                } ${
                  active
                    ? 'bg-white text-[#0F172A] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.05),0_0_0_1px_rgba(15,23,42,0.05)]'
                    : 'text-[#475569] hover:bg-black/[0.04] hover:text-[#0F172A] font-medium'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={
                      active
                        ? 'text-[#1D4ED8]'
                        : sv.key === 'urgent' && (sv.count || 0) > 0
                        ? 'text-rose-600'
                        : 'text-[#5B677A]'
                    }
                  >
                    {sv.icon}
                  </span>
                  {!collapsed && <span className="text-[12.5px] truncate">{sv.label}</span>}
                </span>
                {!collapsed && typeof sv.count === 'number' && sv.count > 0 && (
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-medium tabular-nums ${
                      sv.key === 'urgent' ? 'text-rose-700 font-semibold' : 'text-[#5B677A]'
                    }`}
                  >
                    {sv.accentDot && <span className={`w-1.5 h-1.5 rounded-full ${sv.accentDot}`} />}
                    {sv.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* 下半区：当前档案身份卡 + 工具底栏 */}
      <div className="px-2.5 py-2.5 border-t border-slate-200/80 space-y-2">
        <div
          ref={profileRef}
          data-popover-open={profileMenuOpen ? 'true' : undefined}
          className="relative"
        >
          <button
            type="button"
            onClick={() => setProfileMenuOpen((v) => !v)}
            title={
              isTrial && activeTrialPreset
                ? `当前试算：${activeTrialPreset.label}`
                : `本人档案${profileSubtitle ? ` · ${profileSubtitle}` : ''}`
            }
            className={`w-full rounded-[10px] border transition-colors cursor-pointer flex items-center ${
              collapsed ? 'justify-center p-2' : 'justify-between px-2.5 py-2 gap-2'
            } ${
              isTrial
                ? 'bg-amber-50 border-amber-300/90 text-amber-950 hover:bg-amber-100/70'
                : 'bg-white border-slate-200/90 text-[#0F172A] hover:border-slate-300 shadow-[0_1px_1px_rgba(15,23,42,0.03)]'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                  isTrial ? 'bg-amber-200/80 text-amber-900' : 'bg-[#EEF3FF] text-[#1D4ED8]'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
              </div>
              {!collapsed && (
                <div className="min-w-0 text-left">
                  <div className="text-[12px] font-semibold truncate leading-tight">
                    {isTrial && activeTrialPreset ? `试算：${activeTrialPreset.label}` : '本人档案'}
                  </div>
                  <div
                    className={`text-[11px] truncate mt-0.5 leading-tight ${
                      isTrial ? 'text-amber-800' : 'text-[#5B677A]'
                    }`}
                  >
                    {isTrial ? '隔离视图 · 不改本人记录' : profileSubtitle || '点击完善报考条件'}
                  </div>
                </div>
              )}
            </div>
            {!collapsed && <ChevronUp className="w-3.5 h-3.5 text-[#5B677A] shrink-0" />}
          </button>

          {profileMenuOpen && (
            <div className="absolute left-0 bottom-full mb-2 w-64 rounded-xl bg-white py-1.5 z-50 shadow-popover animate-popover">
              <div className="px-3 py-1 text-[11px] font-semibold text-[#5B677A]">当前筛选视角</div>
              <button
                type="button"
                onClick={() => {
                  if (isTrial) onSwitchToMainProfile();
                  setProfileMenuOpen(false);
                }}
                className={`w-full text-left px-3 py-2 flex items-center justify-between text-[12.5px] hover:bg-[#F3F5F8] cursor-pointer ${
                  !isTrial ? 'bg-[#EEF3FF]/70 text-[#1D4ED8] font-semibold' : 'text-[#0F172A]'
                }`}
              >
                <span>本人档案（含收藏与进度）</span>
                {!isTrial && <span className="text-[11px]">当前</span>}
              </button>

              {trialPresets.length > 0 && (
                <>
                  <div className="my-1 border-t border-slate-100" />
                  <div className="px-3 py-1 text-[11px] font-semibold text-[#5B677A]">
                    亲友临时试算（数据隔离）
                  </div>
                  {trialPresets.map((p) => {
                    const isAct = isTrial && activeTrialPreset?.id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          onSwitchToTrialProfile(p.id);
                          setProfileMenuOpen(false);
                        }}
                        className={`w-full text-left px-3 py-1.5 flex items-center justify-between text-[12.5px] hover:bg-amber-50/80 cursor-pointer ${
                          isAct ? 'bg-amber-50 text-amber-900 font-semibold' : 'text-[#334155]'
                        }`}
                      >
                        <span className="truncate pr-2">{p.label}</span>
                        {isAct && <span className="text-[11px] text-amber-700 shrink-0">试算中</span>}
                      </button>
                    );
                  })}
                </>
              )}

              <div className="my-1 border-t border-slate-100" />
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  onOpenTrialManager();
                }}
                className="w-full text-left px-3 py-2 text-[12px] text-[#1D4ED8] hover:bg-[#EEF3FF]/70 font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                管理 / 新建亲友试算条件...
              </button>
            </div>
          )}
        </div>

        {/* 底部操作行：设置 + 更新 + 折叠 */}
        <div className={`flex items-center ${collapsed ? 'flex-col gap-1' : 'justify-between gap-1'}`}>
          <button
            type="button"
            onClick={onOpenSettings}
            title="软件设置与备份"
            className={`h-8 rounded-lg text-[#475569] hover:text-[#0F172A] hover:bg-black/[0.045] flex items-center transition-colors cursor-pointer ${
              collapsed ? 'w-9 justify-center' : 'flex-1 px-2.5 gap-2 text-[12.5px] font-medium'
            }`}
          >
            <Settings className="w-4 h-4 text-[#5B677A] shrink-0" />
            {!collapsed && <span>软件设置</span>}
          </button>

          <button
            type="button"
            onClick={onToggleDarkTheme}
            title={resolvedDark ? '切换为浅色明亮主题' : '切换为深色护眼主题'}
            aria-label={resolvedDark ? '切换为浅色明亮主题' : '切换为深色护眼主题'}
            className="h-8 w-8 rounded-lg text-[#5B677A] hover:text-[#0F172A] hover:bg-black/[0.045] flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            {resolvedDark ? <Sun className="w-4 h-4 text-amber-500" /> : <Moon className="w-4 h-4" />}
          </button>

          {hasPendingUpdate && (
            <button
              type="button"
              onClick={onOpenUpdateModal}
              title="发现新版本，点击查看更新"
              className="h-8 w-8 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 flex items-center justify-center cursor-pointer shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
          )}

          {canToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title={collapsed ? '展开左侧导航栏' : '收起左侧导航栏'}
              aria-label={collapsed ? '展开左侧导航栏' : '收起左侧导航栏'}
              className="h-8 w-8 rounded-lg text-[#5B677A] hover:text-[#0F172A] hover:bg-black/[0.045] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};
