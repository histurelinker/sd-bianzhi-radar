import React, { useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ClipboardList,
  MessageCircle,
  Radar,
  RefreshCw,
  Settings,
  Sparkles,
  Square,
  UserCheck,
  Users,
  Wrench,
  Zap,
} from 'lucide-react';
import {
  AppSettings,
  CrawlProgress,
  DashboardStats,
  SessionMode,
  TrialProfilePreset,
} from '@shared/types';

export type MainView = 'board' | 'tracker' | 'calendar' | 'wechat' | 'mine' | 'maintainer';

interface Props {
  activeView: MainView;
  onChangeView: (view: MainView) => void;
  stats: DashboardStats | null;
  settings: AppSettings;
  crawlProgress: CrawlProgress;
  sessionMode: SessionMode;
  activeTrialPreset: TrialProfilePreset | null;
  trialPresets: TrialProfilePreset[];
  hasPendingUpdate: boolean;
  onStartCrawl: (mode: 'fast' | 'full') => void;
  onCancelCrawl: () => void;
  onSwitchToMainProfile: () => void;
  onSwitchToTrialProfile: (presetId: string) => void;
  onOpenTrialManager: () => void;
  onOpenUpdateModal: () => void;
  onOpenSettings: () => void;
}

export const TopHeader: React.FC<Props> = ({
  activeView,
  onChangeView,
  stats,
  settings,
  crawlProgress,
  sessionMode,
  activeTrialPreset,
  trialPresets,
  hasPendingUpdate,
  onStartCrawl,
  onCancelCrawl,
  onSwitchToMainProfile,
  onSwitchToTrialProfile,
  onOpenTrialManager,
  onOpenUpdateModal,
  onOpenSettings,
}) => {
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [refreshMenuOpen, setRefreshMenuOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);
  const refreshRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
      if (refreshRef.current && !refreshRef.current.contains(e.target as Node)) {
        setRefreshMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const navItems: Array<{
    key: MainView;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { key: 'board', label: '在报看板', icon: <Radar className="w-4 h-4" />, badge: stats?.totalActive },
    {
      key: 'tracker',
      label: '我的报考',
      icon: <ClipboardList className="w-4 h-4" />,
      badge: (stats?.trackedCount || 0) + (stats?.savedPositionCount || 0) > 0 ? stats?.trackedCount : undefined,
    },
    { key: 'calendar', label: '报考日历', icon: <CalendarDays className="w-4 h-4" /> },
    { key: 'wechat', label: '公众号查漏', icon: <MessageCircle className="w-4 h-4" /> },
    { key: 'mine', label: '我的条件', icon: <UserCheck className="w-4 h-4" /> },
  ];

  if (settings.maintainerMode) {
    navItems.push({ key: 'maintainer', label: '维护者', icon: <Wrench className="w-4 h-4" /> });
  }

  return (
    <header className="bg-white border-b border-slate-200 px-4 h-14 flex items-center justify-between gap-3 shrink-0 z-30">
      {/* 左侧品牌 + 导航 */}
      <div className="flex items-center gap-4 min-w-0">
        <button
          type="button"
          onClick={() => onChangeView('board')}
          className="flex items-center gap-2 shrink-0 cursor-pointer"
        >
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white flex items-center justify-center shadow-xs">
            <Radar className="w-4 h-4" />
          </div>
          <div className="text-left hidden xl:block">
            <div className="text-sm font-extrabold text-slate-900 leading-none">齐鲁编制雷达</div>
            <div className="text-[10px] text-slate-400 mt-0.5">全山东考编与国企助手</div>
          </div>
        </button>

        <nav className="flex items-center gap-1 overflow-x-auto">
          {navItems.map((nav) => {
            const active = activeView === nav.key;
            return (
              <button
                key={nav.key}
                type="button"
                onClick={() => onChangeView(nav.key)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition shrink-0 cursor-pointer ${
                  active
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {nav.icon}
                <span>{nav.label}</span>
                {typeof nav.badge === 'number' && nav.badge > 0 && (
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                      active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {nav.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 右侧：画像切换器 + 刷新 + 更新提示 + 设置 */}
      <div className="flex items-center gap-2 shrink-0">
        {/* 本人 / 亲友临时试算切换器 */}
        <div className="relative" ref={profileRef}>
          <button
            type="button"
            onClick={() => setProfileMenuOpen((v) => !v)}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${
              sessionMode === 'trial'
                ? 'bg-amber-50 border-amber-300 text-amber-900'
                : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
            title="随时帮亲友临时试算可报岗位，不影响本人收藏与笔记"
          >
            <Users className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span className="max-w-[110px] truncate">
              {sessionMode === 'trial' && activeTrialPreset
                ? `试算：${activeTrialPreset.label}`
                : '本人档案'}
            </span>
            <ChevronDown className="w-3.5 h-3.5 opacity-60" />
          </button>

          {profileMenuOpen && (
            <div className="absolute right-0 mt-1.5 w-60 rounded-2xl bg-white shadow-xl border border-slate-200 py-1.5 z-50 text-xs">
              <div className="px-3 py-1.5 text-[11px] font-semibold text-slate-400">
                当前筛选视角
              </div>
              <button
                type="button"
                onClick={() => {
                  onSwitchToMainProfile();
                  setProfileMenuOpen(false);
                }}
                className={`w-full text-left px-3 py-2 flex items-center justify-between hover:bg-slate-50 cursor-pointer ${
                  sessionMode === 'main' ? 'text-blue-700 font-bold bg-blue-50/50' : 'text-slate-700'
                }`}
              >
                <span>本人档案（含收藏与报考进度）</span>
                {sessionMode === 'main' && <span className="text-[10px] text-blue-600">当前</span>}
              </button>

              {trialPresets.length > 0 && (
                <>
                  <div className="my-1 border-t border-slate-100" />
                  <div className="px-3 py-1 text-[11px] font-semibold text-slate-400">
                    临时帮亲友试算（不改动本人记录）
                  </div>
                  {trialPresets.map((p) => {
                    const isAct = sessionMode === 'trial' && activeTrialPreset?.id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          onSwitchToTrialProfile(p.id);
                          setProfileMenuOpen(false);
                        }}
                        className={`w-full text-left px-3 py-2 flex items-center justify-between hover:bg-amber-50/70 cursor-pointer ${
                          isAct ? 'text-amber-900 font-bold bg-amber-50' : 'text-slate-700'
                        }`}
                      >
                        <span className="truncate pr-2">{p.label}</span>
                        {isAct && <span className="text-[10px] text-amber-700 shrink-0">试算中</span>}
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
                className="w-full text-left px-3 py-2 text-blue-600 hover:bg-blue-50 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                管理 / 新建亲友试算条件...
              </button>
            </div>
          )}
        </div>

        {/* 刷新按钮 */}
        {crawlProgress.running ? (
          <button
            type="button"
            onClick={onCancelCrawl}
            className="px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
            停止
          </button>
        ) : (
          <div className="relative flex items-center" ref={refreshRef}>
            <button
              type="button"
              onClick={() => onStartCrawl('fast')}
              className="px-3 py-1.5 rounded-l-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
              title="20 秒快速刷新省级官网与你的重点关注城市"
            >
              <Zap className="w-3.5 h-3.5" />
              极速刷新
            </button>
            <button
              type="button"
              onClick={() => setRefreshMenuOpen((v) => !v)}
              className="px-1.5 py-1.5 rounded-r-xl bg-emerald-700 hover:bg-emerald-800 text-white border-l border-emerald-500/40 cursor-pointer"
              title="更多刷新方式"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            {refreshMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-52 rounded-xl bg-white shadow-xl border border-slate-200 py-1 z-50 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setRefreshMenuOpen(false);
                    onStartCrawl('fast');
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 cursor-pointer"
                >
                  <div className="font-bold text-slate-800">极速刷新（约 20 秒）</div>
                  <div className="text-[11px] text-slate-400">扫省级官网与重点关注城市</div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRefreshMenuOpen(false);
                    onStartCrawl('full');
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-slate-50 cursor-pointer border-t border-slate-100"
                >
                  <div className="font-bold text-slate-800 flex items-center gap-1">
                    <RefreshCw className="w-3 h-3 text-blue-600" />
                    全省 290 站全量巡检
                  </div>
                  <div className="text-[11px] text-slate-400">含全省 16 市 136 区县与高校医院</div>
                </button>
              </div>
            )}
          </div>
        )}

        {/* 有新版可更新指示 */}
        {hasPendingUpdate && (
          <button
            type="button"
            onClick={onOpenUpdateModal}
            className="px-2.5 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-900 text-xs font-bold flex items-center gap-1 animate-pulse cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            有新版
          </button>
        )}

        {/* 设置按钮 */}
        <button
          type="button"
          onClick={onOpenSettings}
          className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition cursor-pointer"
          title="软件设置与备份"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
