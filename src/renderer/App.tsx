import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronDown,
  Database,
  FilterX,
  Info,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import {
  Announcement,
  AnnouncementFilter,
  AppSettings,
  AppUpdateInfo,
  ApplicationStage,
  CandidateProfile,
  CrawlProgress,
  DashboardStats,
  EmploymentCategory,
  EnrichProgress,
  ExamSchedule,
  GlobalFitStats,
  PositionRow,
  PublishAppOptions,
  PublishRulesOptions,
  RulesBundle,
  RulesUpdateInfo,
  SavedPositionRecord,
  SessionMode,
  SourceConfig,
  SourceHealth,
  TrialProfilePreset,
  UiPreferences,
  UpdateDownloadProgress,
} from '@shared/types';
import { DEFAULT_SETTINGS, formatDateYmd } from '@shared/constants';
import { DEFAULT_CANDIDATE_PROFILE, hasConfiguredProfile } from '@shared/matcher';
import type { AppMetaInfo } from '../preload/index';
import { TopHeader, MainView } from './components/TopHeader';
import { CrawlStatusBar } from './components/CrawlStatusBar';
import { FilterBar, FitFilterMode } from './components/FilterBar';
import { AnnouncementCard } from './components/AnnouncementCard';
import { DetailDrawer } from './components/DetailDrawer';
import { MyTrackerView } from './components/MyTrackerView';
import { CalendarView } from './components/CalendarView';
import { WechatPanel } from './components/WechatPanel';
import { MinePanel } from './components/MinePanel';
import { MaintainerPanel } from './components/MaintainerPanel';
import { ProfileModal } from './components/ProfileModal';
import { TrialProfileModal } from './components/TrialProfileModal';
import { SettingsModal } from './components/SettingsModal';
import { UpdateModal } from './components/UpdateModal';
import { SafeModeView } from './components/SafeModeView';

const PAGE_CHUNK = 50;

const IDLE_CRAWL: CrawlProgress = {
  running: false,
  phase: 'idle',
  phaseLabel: '',
  totalSources: 0,
  completedSources: 0,
  successSources: 0,
  failedSources: 0,
  newFound: 0,
  activeFound: 0,
  currentSourceName: '',
  startedAt: null,
};

const IDLE_ENRICH: EnrichProgress = {
  running: false,
  total: 0,
  completed: 0,
  parsedPositions: 0,
  currentTitle: '',
};

export default function App() {
  // 元信息与安全恢复状态
  const [meta, setMeta] = useState<AppMetaInfo | null>(null);
  const [ignoreSafeMode, setIgnoreSafeMode] = useState(false);

  // 核心业务状态
  const [activeView, setActiveView] = useState<MainView>('board');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [profile, setProfile] = useState<CandidateProfile>(DEFAULT_CANDIDATE_PROFILE);
  const [profileInitToken, setProfileInitToken] = useState(1);
  const [trialPresets, setTrialPresets] = useState<TrialProfilePreset[]>([]);
  const [sessionMode, setSessionMode] = useState<SessionMode>('main');
  const [activeTrialId, setActiveTrialId] = useState<string | null>(null);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [globalFitStats, setGlobalFitStats] = useState<GlobalFitStats | null>(null);
  const [bundle, setBundle] = useState<RulesBundle | null>(null);
  const [healthList, setHealthList] = useState<SourceHealth[]>([]);
  const [savedPositions, setSavedPositions] = useState<SavedPositionRecord[]>([]);

  // 列表与筛选
  const [tab, setTab] = useState<NonNullable<AnnouncementFilter['tab']>>('active');
  const [city, setCity] = useState('');
  const [county, setCounty] = useState('');
  const [categories, setCategories] = useState<EmploymentCategory[]>([]);
  const [keyword, setKeyword] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [onlyTodayNew, setOnlyTodayNew] = useState(false);
  const [sortBy, setSortBy] = useState<NonNullable<AnnouncementFilter['sortBy']>>('smart');
  const [fitMode, setFitMode] = useState<FitFilterMode>('qualified');
  const [filterCollapsed, setFilterCollapsed] = useState(true);

  const [rawList, setRawList] = useState<Announcement[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [visibleCount, setVisibleCount] = useState(PAGE_CHUNK);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // 进度条与弹窗
  const [crawlProgress, setCrawlProgress] = useState<CrawlProgress>(IDLE_CRAWL);
  const [enrichProgress, setEnrichProgress] = useState<EnrichProgress>(IDLE_ENRICH);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [trialModalOpen, setTrialModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [rulesUpdate, setRulesUpdate] = useState<RulesUpdateInfo | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);

  // 底部轻量反馈条 + 60 秒倒计时刷新时钟
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const reqSeqRef = useRef(0);
  const prefsHydratedRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string, ms = 3600) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), ms);
  }, []);

  const activeTrialPreset = useMemo(() => {
    if (sessionMode !== 'trial' || !activeTrialId) return null;
    return trialPresets.find((t) => t.id === activeTrialId) || null;
  }, [sessionMode, activeTrialId, trialPresets]);

  const effectiveProfile = useMemo(
    () => (activeTrialPreset ? activeTrialPreset.profile : profile),
    [activeTrialPreset, profile]
  );

  const profileActive = useMemo(() => hasConfiguredProfile(effectiveProfile), [effectiveProfile]);

  const todayYmd = useMemo(() => formatDateYmd(new Date(nowMs)), [nowMs]);

  const selectedSavedPosKeys = useMemo(() => {
    if (!selectedId || sessionMode === 'trial') return new Set<string>();
    const set = new Set<string>();
    for (const sp of savedPositions) {
      if (sp.announcementId === selectedId) set.add(sp.positionKey);
    }
    return set;
  }, [savedPositions, selectedId, sessionMode]);

  // 60 秒实时倒计时脉冲
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => {
      clearInterval(timer);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // 持久化 UI 筛选偏好（轻量节流）
  const persistUiPrefs = useCallback((patch: Partial<UiPreferences>) => {
    if (!prefsHydratedRef.current) return;
    setSettings((prev) => ({
      ...prev,
      uiPreferences: { ...(prev.uiPreferences || {}), ...patch },
    }));
    void window.radarApi.saveUiPreferences(patch).catch(() => {});
  }, []);

  // 刷新辅助统计数据
  const refreshAuxiliary = useCallback(async () => {
    try {
      const [st, gFit, spList] = await Promise.all([
        window.radarApi.getStats(),
        window.radarApi.getGlobalFitStats({
          sessionMode,
          trialProfileId: activeTrialId || undefined,
        }),
        window.radarApi.listSavedPositions(),
      ]);
      setStats(st);
      setGlobalFitStats(gFit);
      setSavedPositions(spList);
    } catch {
      // ignore transient error
    }
  }, [sessionMode, activeTrialId]);

  const refreshMaintainerData = useCallback(async () => {
    try {
      const [b, h] = await Promise.all([
        window.radarApi.getRulesBundle(),
        window.radarApi.getSourceHealth(),
      ]);
      setBundle(b);
      setHealthList(h);
    } catch {
      // ignore
    }
  }, []);

  // 首次初始化 + 立即上报 Stage 2 渲染健康确认（防止 15 秒看门狗误回滚）
  useEffect(() => {
    let mounted = true;
    const bootstrap = async () => {
      try {
        const [m, cfg, prof, trials, b, st, spList, cp, ep] = await Promise.all([
          window.radarApi.getMeta(),
          window.radarApi.getSettings(),
          window.radarApi.getCandidateProfile(),
          window.radarApi.listTrialProfiles(),
          window.radarApi.getRulesBundle(),
          window.radarApi.getStats(),
          window.radarApi.listSavedPositions(),
          window.radarApi.getCrawlProgress(),
          window.radarApi.getEnrichProgress(),
        ]);
        if (!mounted) return;
        setMeta(m);
        setSettings(cfg);
        setProfile(prof);
        setTrialPresets(trials);
        setBundle(b);
        setStats(st);
        setSavedPositions(spList);
        setCrawlProgress(cp);
        setEnrichProgress(ep);

        // 恢复上次筛选状态
        const prefs = cfg.uiPreferences || {};
        if (prefs.tab) setTab(prefs.tab);
        if (prefs.city !== undefined) setCity(prefs.city);
        if (prefs.county !== undefined) setCounty(prefs.county);
        if (Array.isArray(prefs.categories)) setCategories(prefs.categories);
        if (prefs.sortBy) setSortBy(prefs.sortBy);
        if (prefs.fitMode) setFitMode(prefs.fitMode);
        if (typeof prefs.filterCollapsed === 'boolean') setFilterCollapsed(prefs.filterCollapsed);
        prefsHydratedRef.current = true;

        if (!cfg.profileOnboardingDone) {
          setOnboardingOpen(true);
        }

        // 立即确认首帧已成功渲染（兼容 --hidden-to-tray 与 --smoke-test）
        setTimeout(() => {
          void window.radarApi.confirmRendered(m.bootId);
        }, 40);

        const gFit = await window.radarApi.getGlobalFitStats();
        if (mounted) setGlobalFitStats(gFit);
      } catch {
        // 极端情况下也尽量发一次兜底心跳避免无故锁死
        setTimeout(() => {
          void window.radarApi.confirmRendered().catch(() => {});
        }, 80);
      }
    };
    void bootstrap();
    return () => {
      mounted = false;
    };
  }, []);

  // 订阅主进程推送事件
  useEffect(() => {
    const offCrawl = window.radarApi.onCrawlProgress((p) => {
      setCrawlProgress(p);
      if (!p.running && p.totalSources > 0) {
        setRefreshNonce((n) => n + 1);
      }
    });
    const offEnrich = window.radarApi.onEnrichProgress((p) => {
      setEnrichProgress(p);
      if (!p.running && p.total > 0) {
        setRefreshNonce((n) => n + 1);
      }
    });
    const offData = window.radarApi.onDataUpdated(() => {
      setRefreshNonce((n) => n + 1);
    });
    const offOpenAnn = window.radarApi.onOpenAnnouncement(({ announcementId }) => {
      if (!announcementId) return;
      setSessionMode('main');
      setActiveTrialId(null);
      setActiveView('board');
      setSelectedId(announcementId);
    });
    const offUpdateAvail = window.radarApi.onUpdateAvailable(({ rulesUpdate: ru, appUpdate: au }) => {
      if (ru?.hasUpdate) setRulesUpdate(ru);
      if (au?.hasUpdate) setAppUpdate(au);
      if (ru?.hasUpdate || au?.hasUpdate) {
        setUpdateModalOpen(true);
      }
    });
    const offUpdateProg = window.radarApi.onUpdateProgress((p) => setUpdateProgress(p));

    return () => {
      offCrawl();
      offEnrich();
      offData();
      offOpenAnn();
      offUpdateAvail();
      offUpdateProg();
    };
  }, []);

  // 维护者工作台激活时加载最新健康列表
  useEffect(() => {
    if (activeView === 'maintainer') {
      void refreshMaintainerData();
    }
  }, [activeView, refreshNonce, refreshMaintainerData]);

  // 查询公告主列表（带请求序号防旧响应覆盖）
  const currentFilter = useMemo<AnnouncementFilter>(
    () => ({
      tab: sessionMode === 'trial' && tab === 'saved' ? 'active' : tab,
      city: city || undefined,
      county: county || undefined,
      categories: categories.length ? categories : undefined,
      search: keyword.trim() || undefined,
      onlyUnread: sessionMode === 'trial' ? false : onlyUnread,
      onlyTodayNew,
      sortBy,
      lightweight: true,
      sessionMode,
      trialProfileId: activeTrialId || undefined,
    }),
    [tab, city, county, categories, keyword, onlyUnread, onlyTodayNew, sortBy, sessionMode, activeTrialId]
  );

  useEffect(() => {
    const seq = ++reqSeqRef.current;
    setLoadingList(true);
    void window.radarApi
      .queryAnnouncements(currentFilter)
      .then((list) => {
        if (seq !== reqSeqRef.current) return;
        setRawList(list);
        setVisibleCount(PAGE_CHUNK);
        setLoadingList(false);
      })
      .catch(() => {
        if (seq === reqSeqRef.current) setLoadingList(false);
      });
  }, [currentFilter, refreshNonce]);

  useEffect(() => {
    void refreshAuxiliary();
  }, [refreshAuxiliary, refreshNonce]);

  // 根据 B07 资格结论应用客户端 fitMode 过滤
  const { displayList, filteredOutCount } = useMemo(() => {
    if (!profileActive || currentFilter.tab === 'saved') {
      return { displayList: rawList, filteredOutCount: 0 };
    }
    let outCount = 0;
    const matchedOrPending: Announcement[] = [];
    const filteredOut: Announcement[] = [];
    for (const item of rawList) {
      const st = item.listMatchSummary?.eligibilityStatus;
      if (st === 'ineligible' || st === 'low_fit') {
        outCount += 1;
        filteredOut.push(item);
      } else {
        matchedOrPending.push(item);
      }
    }
    if (fitMode === 'qualified') {
      return { displayList: matchedOrPending, filteredOutCount: outCount };
    }
    if (fitMode === 'filtered') {
      return { displayList: filteredOut, filteredOutCount: outCount };
    }
    return { displayList: rawList, filteredOutCount: outCount };
  }, [rawList, profileActive, fitMode, currentFilter.tab]);

  const visibleItems = useMemo(
    () => displayList.slice(0, visibleCount),
    [displayList, visibleCount]
  );

  // 滚动到底部自动加载下一批卡片
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || visibleCount >= displayList.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleCount((n) => Math.min(displayList.length, n + PAGE_CHUNK));
        }
      },
      { rootMargin: '240px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visibleCount, displayList.length]);

  // 全局快捷键：Esc 关抽屉/弹窗、Ctrl+F 聚焦搜索、↑/↓ 切换列表选中项
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        if (activeView === 'board' && searchInputRef.current) {
          e.preventDefault();
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
        return;
      }
      if (e.key === 'Escape') {
        if (selectedId) setSelectedId(null);
        else if (settingsOpen) setSettingsOpen(false);
        else if (trialModalOpen) setTrialModalOpen(false);
        else if (updateModalOpen) setUpdateModalOpen(false);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (activeView !== 'board' || !visibleItems.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const curIdx = selectedId ? visibleItems.findIndex((i) => i.id === selectedId) : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? Math.min(visibleItems.length - 1, curIdx + 1)
            : Math.max(0, curIdx <= 0 ? 0 : curIdx - 1);
        const target = visibleItems[nextIdx];
        if (target) setSelectedId(target.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeView, visibleItems, selectedId, settingsOpen, trialModalOpen, updateModalOpen]);

  // 动作处理器
  const handleSelectAnnouncement = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (sessionMode === 'main') {
        const target = rawList.find((x) => x.id === id);
        if (target && !target.isRead) {
          setRawList((prev) => prev.map((x) => (x.id === id ? { ...x, isRead: true } : x)));
          void window.radarApi.updateAnnouncementState(id, { isRead: true }, 'main').then(() => {
            void refreshAuxiliary();
          });
        }
      }
    },
    [sessionMode, rawList, refreshAuxiliary]
  );

  const handleToggleBookmark = useCallback(
    async (id: string, next: boolean) => {
      if (sessionMode === 'trial') {
        showToast('临时试算模式下不可修改收藏，点上方“切回本人档案”即可操作');
        return;
      }
      setRawList((prev) =>
        prev.map((x) =>
          x.id === id
            ? { ...x, isBookmarked: next, trackerStage: next && !x.trackerStage ? 'watching' : x.trackerStage }
            : x
        )
      );
      await window.radarApi.updateAnnouncementState(id, { isBookmarked: next }, 'main');
      setRefreshNonce((n) => n + 1);
    },
    [sessionMode, showToast]
  );

  const handleUpdateNote = useCallback(
    async (id: string, note: string) => {
      await window.radarApi.updateAnnouncementState(id, { userNote: note }, sessionMode);
    },
    [sessionMode]
  );

  const handleUpsertTracker = useCallback(
    async (
      announcementId: string,
      patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule }
    ) => {
      await window.radarApi.upsertTracker(announcementId, patch, sessionMode);
      setRefreshNonce((n) => n + 1);
    },
    [sessionMode]
  );

  const handleToggleSavePosition = useCallback(
    async (announcementId: string, pos: PositionRow) => {
      const res = await window.radarApi.toggleSavedPosition(announcementId, pos, '', sessionMode);
      showToast(res.saved ? `已星标岗位「${pos.postName || pos.unit}」` : '已取消星标岗位');
      setRefreshNonce((n) => n + 1);
    },
    [sessionMode, showToast]
  );

  const handleChangeView = useCallback(
    (next: MainView) => {
      if (sessionMode === 'trial' && (next === 'tracker' || next === 'calendar' || next === 'mine')) {
        setSessionMode('main');
        setActiveTrialId(null);
        showToast('已自动切回本人档案视图');
      }
      setActiveView(next);
    },
    [sessionMode, showToast]
  );

  const handleCheckUpdatesNow = useCallback(async () => {
    try {
      const res = await window.radarApi.checkAllUpdates();
      setRulesUpdate(res.rulesUpdate);
      setAppUpdate(res.appUpdate);
      if (res.rulesUpdate?.hasUpdate || res.appUpdate?.hasUpdate) {
        setUpdateModalOpen(true);
      } else if (res.appError || res.rulesError) {
        showToast(`检查更新暂未连通：${res.appError || res.rulesError}`, 4500);
      } else {
        showToast('当前已经是最新版本，无需更新');
      }
    } catch (e) {
      showToast(`检查更新失败：${e instanceof Error ? e.message : String(e)}`, 4500);
    }
  }, [showToast]);

  const handleApplyRules = useCallback(async () => {
    if (!rulesUpdate) return;
    setUpdateBusy(true);
    try {
      const res = await window.radarApi.applyRulesUpdate(rulesUpdate);
      setUpdateModalOpen(false);
      setRulesUpdate(null);
      const [m, b] = await Promise.all([window.radarApi.getMeta(), window.radarApi.getRulesBundle()]);
      setMeta(m);
      setBundle(b);
      showToast(`网站目录已更新至 v${res.version}（共 ${res.sourceCount} 个官方站点）`);
    } catch (e) {
      showToast(`更新失败：${e instanceof Error ? e.message : String(e)}`, 5000);
    } finally {
      setUpdateBusy(false);
    }
  }, [rulesUpdate, showToast]);

  const handleInstallApp = useCallback(async () => {
    if (!appUpdate) return;
    setUpdateBusy(true);
    try {
      await window.radarApi.installAppUpdate(appUpdate);
    } catch (e) {
      showToast(`升级安装失败：${e instanceof Error ? e.message : String(e)}`, 5000);
      setUpdateBusy(false);
    }
  }, [appUpdate, showToast]);

  const handleSaveOnboarding = useCallback(
    async (nextProfile: CandidateProfile, selectedFavCities: string[]) => {
      const savedProf = await window.radarApi.saveCandidateProfile(nextProfile);
      const savedCfg = await window.radarApi.saveSettings({
        favoriteCities: selectedFavCities,
        profileOnboardingDone: true,
      });
      setProfile(savedProf);
      setProfileInitToken((n) => n + 1);
      setSettings(savedCfg);
      setOnboardingOpen(false);
      setRefreshNonce((n) => n + 1);
      showToast('个人报考条件已保存！');

      // 首次空库自动启动一轮极速抓取，避免冷启动白板
      const curStats = await window.radarApi.getStats();
      if (curStats.totalActive + curStats.expiredCount === 0) {
        showToast('正在为您首次极速抓取山东重点考编公告...');
        void window.radarApi.startCrawl({ mode: 'fast' });
      }
    },
    [showToast]
  );

  const handleResetFilters = useCallback(() => {
    setTab('active');
    setCity('');
    setCounty('');
    setCategories([]);
    setKeyword('');
    setOnlyUnread(false);
    setOnlyTodayNew(false);
    setFitMode('qualified');
    persistUiPrefs({ tab: 'active', city: '', county: '', categories: [], fitMode: 'qualified' });
  }, [persistUiPrefs]);

  const handleExportExcel = useCallback(async () => {
    try {
      const onlyQual = profileActive && fitMode === 'qualified' && currentFilter.tab !== 'saved';
      const res = await window.radarApi.exportExcel(currentFilter, onlyQual);
      if (!res.canceled) {
        showToast(`已导出 ${res.count ?? 0} 条公告及岗位清单到 Excel！`);
      }
    } catch (e) {
      showToast(`导出失败：${e instanceof Error ? e.message : String(e)}`, 4500);
    }
  }, [currentFilter, profileActive, fitMode, showToast]);

  // 安全模式 / 数据库只读恢复视图
  if (meta && (meta.bootPhase === 'safe_mode' || meta.dbRecoveryMode) && !ignoreSafeMode) {
    return (
      <SafeModeView
        safeModeReason={meta.safeModeReason}
        dbRecoveryMode={meta.dbRecoveryMode}
        dbRecoveryReason={meta.dbRecoveryReason}
        appVersion={meta.appVersion}
        onExportDiagnostics={async () => {
          await window.radarApi.exportDiagnostics();
        }}
        onImportBackup={async () => {
          const res = await window.radarApi.importPersonalBackup();
          if (!res.canceled) {
            setRefreshNonce((n) => n + 1);
            setIgnoreSafeMode(true);
            showToast('个人备份已恢复！');
          }
        }}
        onContinueReadOnly={() => setIgnoreSafeMode(true)}
      />
    );
  }

  const hasPendingUpdate = Boolean(rulesUpdate?.hasUpdate || appUpdate?.hasUpdate);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopHeader
        activeView={activeView}
        onChangeView={handleChangeView}
        stats={stats}
        settings={settings}
        crawlProgress={crawlProgress}
        sessionMode={sessionMode}
        activeTrialPreset={activeTrialPreset}
        trialPresets={trialPresets}
        hasPendingUpdate={hasPendingUpdate}
        onStartCrawl={(mode) => void window.radarApi.startCrawl({ mode })}
        onCancelCrawl={() => void window.radarApi.cancelCrawl()}
        onSwitchToMainProfile={() => {
          setSessionMode('main');
          setActiveTrialId(null);
          showToast('已切回本人报考档案');
        }}
        onSwitchToTrialProfile={(presetId) => {
          const p = trialPresets.find((t) => t.id === presetId);
          setSessionMode('trial');
          setActiveTrialId(presetId);
          if (activeView === 'tracker' || activeView === 'calendar' || activeView === 'mine') {
            setActiveView('board');
          }
          showToast(`已进入亲友试算模式：${p?.label || '临时档案'}`);
        }}
        onOpenTrialManager={() => setTrialModalOpen(true)}
        onOpenUpdateModal={() => setUpdateModalOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* 数据只读保护横幅 */}
      {meta?.dbRecoveryMode && (
        <div className="bg-rose-50 border-b border-rose-200 px-5 py-2 text-xs text-rose-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              当前处于只读保护模式（{meta.dbRecoveryReason || '本地数据异常'}），为保护您的原始记录已暂停写入，建议前往「设置」导入个人备份或导出诊断包。
            </span>
          </div>
          <button
            type="button"
            onClick={() => setIgnoreSafeMode(false)}
            className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold shrink-0 cursor-pointer"
          >
            打开恢复向导
          </button>
        </div>
      )}

      {/* 亲友临时试算隔离提示条（D4 / H09） */}
      {sessionMode === 'trial' && activeTrialPreset && (
        <div className="bg-amber-50 border-b border-amber-300 px-5 py-2 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              正在用亲友 <strong className="font-bold">【{activeTrialPreset.label}】</strong>{' '}
              的条件临时试算 · 仅展示匹配结果，绝不改动您的收藏、报考进度与笔记
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              setSessionMode('main');
              setActiveTrialId(null);
              showToast('已切回本人档案');
            }}
            className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer"
          >
            一键切回本人档案
          </button>
        </div>
      )}

      {/* 独立高频抓取 / 拆表进度条 */}
      <CrawlStatusBar
        crawlProgress={crawlProgress}
        enrichProgress={enrichProgress}
        onCancelCrawl={() => void window.radarApi.cancelCrawl()}
        onCancelEnrich={() => void window.radarApi.cancelEnrich()}
      />

      {/* 主内容区 */}
      <main className="flex-1">
        {activeView === 'board' && (
          <>
            <FilterBar
              stats={stats}
              tab={currentFilter.tab || 'active'}
              city={city}
              county={county}
              categories={categories}
              keyword={keyword}
              onlyUnread={onlyUnread}
              onlyTodayNew={onlyTodayNew}
              sortBy={sortBy}
              fitMode={fitMode}
              profileActive={profileActive}
              sessionMode={sessionMode}
              collapsed={filterCollapsed}
              resultCount={displayList.length}
              filteredOutCount={filteredOutCount}
              searchInputRef={searchInputRef}
              onChangeTab={(nextTab) => {
                setTab(nextTab);
                persistUiPrefs({ tab: nextTab });
              }}
              onChangeCity={(nextCity) => {
                setCity(nextCity);
                setCounty('');
                persistUiPrefs({ city: nextCity, county: '' });
              }}
              onChangeCounty={(nextCounty) => {
                setCounty(nextCounty);
                persistUiPrefs({ county: nextCounty });
              }}
              onToggleCategory={(cat) => {
                const next = categories.includes(cat)
                  ? categories.filter((c) => c !== cat)
                  : [...categories, cat];
                setCategories(next);
                persistUiPrefs({ categories: next });
              }}
              onChangeKeyword={(kw) => setKeyword(kw)}
              onToggleUnread={() => setOnlyUnread((v) => !v)}
              onToggleTodayNew={() => setOnlyTodayNew((v) => !v)}
              onChangeSortBy={(nextSort) => {
                setSortBy(nextSort);
                persistUiPrefs({ sortBy: nextSort });
              }}
              onChangeFitMode={(nextMode) => {
                setFitMode(nextMode);
                persistUiPrefs({ fitMode: nextMode });
              }}
              onToggleCollapsed={() => {
                const next = !filterCollapsed;
                setFilterCollapsed(next);
                persistUiPrefs({ filterCollapsed: next });
              }}
              onResetFilters={handleResetFilters}
              onMarkAllRead={async () => {
                if (sessionMode === 'trial') return;
                await window.radarApi.markAllRead('main');
                setRefreshNonce((n) => n + 1);
                showToast('已将当前在招公告全部标为已读');
              }}
              onExportExcel={() => void handleExportExcel()}
              onStartEnrich={() => {
                void window.radarApi.startEnrich(40);
                showToast('已在后台启动职位表自动拆解');
              }}
            />

            <div className="max-w-7xl mx-auto px-5 py-4 space-y-3">
              {/* 未设个人条件时的贴心引导条 */}
              {!profileActive && sessionMode === 'main' && (
                <div className="rounded-2xl bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-blue-950">
                    <Sparkles className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>
                      填好学历、专业和出生年月后，系统会自动拆解每个岗位表，把<strong>你能报的岗位</strong>优先置顶！
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveView('mine')}
                    className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    去填写报考条件
                  </button>
                </div>
              )}

              {/* 公告列表 */}
              {loadingList ? (
                <div className="py-16 text-center text-xs text-slate-400">正在加载招聘公告...</div>
              ) : visibleItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white py-16 px-6 text-center space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 mx-auto flex items-center justify-center text-slate-400">
                    {stats && stats.totalActive + stats.expiredCount === 0 ? (
                      <Database className="w-6 h-6" />
                    ) : (
                      <FilterX className="w-6 h-6" />
                    )}
                  </div>
                  <div className="text-sm font-bold text-slate-800">
                    {stats && stats.totalActive + stats.expiredCount === 0
                      ? '本地还没有招聘公告'
                      : '当前筛选条件下暂无符合的公告'}
                  </div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    {stats && stats.totalActive + stats.expiredCount === 0
                      ? '点击上方「极速刷新」即可立即抓取山东 16 地市重点官方招考公告。'
                      : filteredOutCount > 0 && fitMode === 'qualified'
                      ? `还有 ${filteredOutCount} 条公告因学历/专业/年龄等硬门槛未匹配被收起，您可以切换查看全部或放宽筛选条件。`
                      : '试试切换地市、清空搜索词，或点击「极速刷新」拉取最新公告。'}
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    {stats && stats.totalActive + stats.expiredCount === 0 ? (
                      <button
                        type="button"
                        onClick={() => void window.radarApi.startCrawl({ mode: 'fast' })}
                        className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                      >
                        立即极速抓取
                      </button>
                    ) : (
                      <>
                        {filteredOutCount > 0 && fitMode === 'qualified' && (
                          <button
                            type="button"
                            onClick={() => {
                              setFitMode('all');
                              persistUiPrefs({ fitMode: 'all' });
                            }}
                            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                          >
                            查看全部 ({rawList.length})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          className="px-4 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer"
                        >
                          清空筛选条件
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="space-y-2.5">
                    {visibleItems.map((item) => (
                      <AnnouncementCard
                        key={item.id}
                        item={item}
                        selected={selectedId === item.id}
                        sessionMode={sessionMode}
                        nowMs={nowMs}
                        todayYmd={todayYmd}
                        onSelect={handleSelectAnnouncement}
                        onToggleBookmark={(id, next) => void handleToggleBookmark(id, next)}
                        onOpenExternal={(url) => void window.radarApi.openExternal(url)}
                      />
                    ))}
                  </div>

                  {/* 底部加载更多锚点 */}
                  {visibleCount < displayList.length && (
                    <div ref={loadMoreRef} className="py-5 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleCount((n) => Math.min(displayList.length, n + PAGE_CHUNK))
                        }
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        <ChevronDown className="w-4 h-4" />
                        加载更多（已显示 {visibleCount} / 共 {displayList.length} 条）
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {activeView === 'tracker' && (
          <MyTrackerView
            onOpenAnnouncement={(id) => {
              setSelectedId(id);
            }}
            onDataChanged={() => setRefreshNonce((n) => n + 1)}
          />
        )}

        {activeView === 'calendar' && (
          <CalendarView
            onOpenAnnouncement={(id) => {
              setSelectedId(id);
            }}
          />
        )}

        {activeView === 'wechat' && (
          <WechatPanel
            items={bundle?.wechatDirectory || []}
            favoriteCities={settings.favoriteCities}
            uiPrefs={settings.uiPreferences}
            onSaveUiPrefs={persistUiPrefs}
          />
        )}

        {activeView === 'mine' && (
          <MinePanel
            profile={profile}
            stats={stats}
            globalFitStats={globalFitStats}
            initToken={profileInitToken}
            onSaveProfile={async (next) => {
              const saved = await window.radarApi.saveCandidateProfile(next);
              setProfile(saved);
              setProfileInitToken((n) => n + 1);
              setRefreshNonce((n) => n + 1);
              showToast('个人报考条件已更新，全库匹配已重新计算！');
            }}
            onJumpToBoard={(mode) => {
              setActiveView('board');
              if (mode === 'saved') {
                setTab('saved');
                persistUiPrefs({ tab: 'saved' });
              } else {
                setTab('active');
                setFitMode('qualified');
                persistUiPrefs({ tab: 'active', fitMode: 'qualified' });
              }
            }}
            onJumpToTracker={() => setActiveView('tracker')}
            onJumpToCalendar={() => setActiveView('calendar')}
          />
        )}

        {activeView === 'maintainer' && settings.maintainerMode && (
          <MaintainerPanel
            appVersion={meta?.appVersion || '2.0.0'}
            bundle={bundle}
            healthList={healthList}
            onTestSingle={async (sourceId) => {
              await window.radarApi.startCrawl({
                mode: 'single',
                singleSourceId: sourceId,
                ignoreBackoff: true,
              });
              await refreshMaintainerData();
            }}
            onUpsertSource={async (src: SourceConfig) => {
              const b = await window.radarApi.upsertSource(src);
              setBundle(b);
            }}
            onDeleteSource={async (sourceId) => {
              const b = await window.radarApi.deleteSource(sourceId);
              setBundle(b);
            }}
            onExportLocal={async () => {
              const res = await window.radarApi.exportLocalRules();
              if (!res.canceled) showToast(`规则包已导出至：${res.filePath}`);
            }}
            onImportLocal={async () => {
              const res = await window.radarApi.importLocalRules();
              if (!res.canceled) {
                await refreshMaintainerData();
                showToast(`已导入规则包 v${res.version}（${res.sourceCount} 站）`);
              }
            }}
            onPublishRules={async (opts: PublishRulesOptions) => {
              await window.radarApi.publishRulesUpdate(opts);
            }}
            onPublishApp={async (opts: PublishAppOptions) => {
              await window.radarApi.publishAppUpdate(opts);
            }}
          />
        )}
      </main>

      {/* 右侧详情抽屉 */}
      <DetailDrawer
        announcementId={selectedId}
        profile={effectiveProfile}
        sessionMode={sessionMode}
        activeTrialId={activeTrialId}
        activeTrialLabel={activeTrialPreset?.label}
        aiEnabled={Boolean(settings.aiEnabled && settings.hasAiApiKey)}
        localOcrEnabled={settings.enableLocalOcr !== false}
        initialSearchKeyword={keyword}
        savedPositionKeys={selectedSavedPosKeys}
        onClose={() => setSelectedId(null)}
        onDataChanged={() => setRefreshNonce((n) => n + 1)}
        onToggleBookmark={handleToggleBookmark}
        onUpdateNote={handleUpdateNote}
        onUpsertTracker={handleUpsertTracker}
        onToggleSavePosition={handleToggleSavePosition}
        onOpenExternal={(url) => void window.radarApi.openExternal(url)}
      />

      {/* 首次个人条件引导弹窗 */}
      <ProfileModal
        open={onboardingOpen}
        isFirstTime={!settings.profileOnboardingDone}
        profile={profile}
        favoriteCities={settings.favoriteCities}
        onSkipOrClose={async () => {
          setOnboardingOpen(false);
          if (!settings.profileOnboardingDone) {
            const next = await window.radarApi.saveSettings({ profileOnboardingDone: true });
            setSettings(next);
          }
        }}
        onSave={handleSaveOnboarding}
      />

      {/* 亲友临时试算条件管理弹窗 */}
      <TrialProfileModal
        open={trialModalOpen}
        presets={trialPresets}
        activeTrialId={activeTrialId}
        onClose={() => setTrialModalOpen(false)}
        onSelectPreset={(id) => {
          setSessionMode('trial');
          setActiveTrialId(id);
          setTrialModalOpen(false);
          if (activeView === 'tracker' || activeView === 'calendar' || activeView === 'mine') {
            setActiveView('board');
          }
        }}
        onSavePreset={async (preset) => {
          const res = await window.radarApi.saveTrialProfile(preset);
          setTrialPresets(res.list);
          showToast(`已保存亲友试算条件「${res.preset.label}」`);
          return res.preset;
        }}
        onDeletePreset={async (id) => {
          const next = await window.radarApi.deleteTrialProfile(id);
          setTrialPresets(next);
          if (activeTrialId === id) {
            setSessionMode('main');
            setActiveTrialId(null);
          }
          showToast('已删除该亲友试算条件');
        }}
      />

      {/* 系统设置弹窗 */}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        appVersion={meta?.appVersion || '2.0.0'}
        rulesVersion={meta?.rulesVersion || bundle?.version || '-'}
        onClose={() => setSettingsOpen(false)}
        onSave={async (patch) => {
          const next = await window.radarApi.saveSettings(patch);
          setSettings(next);
          if (!next.maintainerMode && activeView === 'maintainer') {
            setActiveView('board');
          }
          showToast('设置已保存');
        }}
        onCheckUpdateNow={handleCheckUpdatesNow}
        onSettingsUpdated={(next) => {
          setSettings(next);
          setRefreshNonce((n) => n + 1);
        }}
      />

      {/* 在线验签更新弹窗 */}
      <UpdateModal
        open={updateModalOpen}
        rulesUpdate={rulesUpdate}
        appUpdate={appUpdate}
        progress={updateProgress}
        busy={updateBusy}
        onClose={() => {
          if (!updateBusy) setUpdateModalOpen(false);
        }}
        onApplyRules={() => void handleApplyRules()}
        onInstallApp={() => void handleInstallApp()}
      />

      {/* 底部轻量 Toast */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 animate-fade-in">
          <div className="flex items-center gap-2 rounded-full bg-slate-900/95 text-white px-4 py-2 text-xs font-medium shadow-xl border border-slate-700/80">
            <Info className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-slate-400 hover:text-white ml-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
