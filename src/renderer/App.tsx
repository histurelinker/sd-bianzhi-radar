import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeftRight, Info, X } from 'lucide-react';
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
import { AppTitleBar, RefreshMode } from './components/AppTitleBar';
import { AppSidebar, MainView, SmartViewKey } from './components/AppSidebar';
import { CrawlStatusBar } from './components/CrawlStatusBar';
import { FitFilterMode } from './components/BoardFilterBar';
import { BoardView } from './components/BoardView';
import { AnnouncementDetailPane } from './components/AnnouncementDetailPane';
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
import { useLayoutPrefs } from './hooks/useLayoutPrefs';
import { useNoteDraftStore } from './hooks/useNoteDraftStore';
import { useKeyboardNavigation } from './hooks/useKeyboardNavigation';

interface BoardFilterState {
  tab: NonNullable<AnnouncementFilter['tab']>;
  city: string;
  county: string;
  categories: EmploymentCategory[];
  keyword: string;
  onlyUnread: boolean;
  onlyTodayNew: boolean;
  sortBy: NonNullable<AnnouncementFilter['sortBy']>;
  fitMode: FitFilterMode;
}

const DEFAULT_BOARD_FILTERS: BoardFilterState = {
  tab: 'active',
  city: '',
  county: '',
  categories: [],
  keyword: '',
  onlyUnread: false,
  onlyTodayNew: false,
  sortBy: 'smart',
  fitMode: 'qualified',
};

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
  const [meta, setMeta] = useState<AppMetaInfo | null>(null);
  const [bootReady, setBootReady] = useState(false);
  const [ignoreSafeMode, setIgnoreSafeMode] = useState(false);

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

  // P0-01：本人筛选态与试算临时筛选态物理分离，试算绝不污染本人 uiPreferences
  const [mainFilters, setMainFilters] = useState<BoardFilterState>(DEFAULT_BOARD_FILTERS);
  const [trialFilters, setTrialFilters] = useState<BoardFilterState>(DEFAULT_BOARD_FILTERS);
  const filters = sessionMode === 'trial' ? trialFilters : mainFilters;

  const [rawList, setRawList] = useState<Announcement[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectionSource, setSelectionSource] = useState<'auto' | 'user' | 'notification' | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [crawlProgress, setCrawlProgress] = useState<CrawlProgress>(IDLE_CRAWL);
  const [enrichProgress, setEnrichProgress] = useState<EnrichProgress>(IDLE_ENRICH);
  const [refreshMode, setRefreshMode] = useState<RefreshMode>('fast');
  const [themeMode, setThemeMode] = useState<'light' | 'system' | 'dark'>('light');
  const [systemPrefersDark, setSystemPrefersDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );
  const [density, setDensity] = useState<'standard' | 'compact'>('standard');
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [trialModalOpen, setTrialModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [rulesUpdate, setRulesUpdate] = useState<RulesUpdateInfo | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const reqSeqRef = useRef(0);
  const auxSeqRef = useRef(0);
  const prefsHydratedRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const sessionModeRef = useRef<SessionMode>(sessionMode);
  sessionModeRef.current = sessionMode;
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const rawListRef = useRef<Announcement[]>(rawList);
  rawListRef.current = rawList;

  const showToast = useCallback((msg: string, ms = 3400) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), ms);
  }, []);

  const persistUiPrefs = useCallback((patch: Partial<UiPreferences>) => {
    if (!prefsHydratedRef.current) return;
    // 设备级外观与布局偏好（主题/密度/侧栏宽度）允许在亲友试算模式下同步持久化；筛选态仍严格隔离（P1-4）
    const isTrial = sessionModeRef.current === 'trial';
    const effectivePatch: Partial<UiPreferences> = isTrial
      ? {
          ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
          ...(patch.density !== undefined ? { density: patch.density } : {}),
          ...(patch.sidebarCollapsed !== undefined ? { sidebarCollapsed: patch.sidebarCollapsed } : {}),
          ...(patch.listPaneWidth !== undefined ? { listPaneWidth: patch.listPaneWidth } : {}),
        }
      : patch;
    if (Object.keys(effectivePatch).length === 0) return;
    setSettings((prev) => ({
      ...prev,
      uiPreferences: { ...(prev.uiPreferences || {}), ...effectivePatch },
    }));
    void window.radarApi.saveUiPreferences(effectivePatch).catch(() => {});
  }, []);

  const layout = useLayoutPrefs(activeView, persistUiPrefs);

  const persistNoteApi = useCallback(
    async (id: string, note: string): Promise<{ ok: boolean }> => {
      const res = await window.radarApi.updateAnnouncementState(id, { userNote: note }, 'main');
      return { ok: Boolean(res?.ok) };
    },
    []
  );
  const noteStore = useNoteDraftStore(sessionMode, persistNoteApi);

  const resolvedDark = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // 仅在 bootstrap 完成回填偏好后再同步 DOM 与 Win11 原生标题栏配色，杜绝冷启动深色模式白闪（P1-4）
  useEffect(() => {
    if (!bootReady) return;
    document.documentElement.dataset.theme = resolvedDark ? 'dark' : 'light';
    void window.radarApi
      .setTitleBarTheme?.(resolvedDark, themeMode)
      .then((actualDark) => {
        if (themeMode === 'system' && typeof actualDark === 'boolean') {
          setSystemPrefersDark(actualDark);
        }
      })
      .catch(() => {});
  }, [bootReady, resolvedDark, themeMode]);

  useEffect(() => {
    if (!bootReady) return;
    document.documentElement.dataset.density = density;
  }, [bootReady, density]);

  const handleChangeTheme = useCallback(
    (nextTheme: 'light' | 'system' | 'dark') => {
      setThemeMode(nextTheme);
      persistUiPrefs({ theme: nextTheme });
    },
    [persistUiPrefs]
  );

  const handleToggleDarkTheme = useCallback(() => {
    const nextTheme = resolvedDark ? 'light' : 'dark';
    setThemeMode(nextTheme);
    persistUiPrefs({ theme: nextTheme });
  }, [resolvedDark, persistUiPrefs]);

  const handleChangeDensity = useCallback(
    (nextDensity: 'standard' | 'compact') => {
      setDensity(nextDensity);
      persistUiPrefs({ density: nextDensity });
    },
    [persistUiPrefs]
  );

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

  const updateFilters = useCallback(
    (patch: Partial<BoardFilterState>, persistKeys?: Array<keyof UiPreferences>) => {
      if (sessionModeRef.current === 'trial') {
        setTrialFilters((prev) => ({ ...prev, ...patch }));
        return;
      }
      setMainFilters((prev) => ({ ...prev, ...patch }));
      if (persistKeys && persistKeys.length > 0) {
        const uiPatch: Partial<UiPreferences> = {};
        for (const k of persistKeys) {
          if (k in patch) {
            (uiPatch as Record<string, unknown>)[k] = (patch as Record<string, unknown>)[k];
          }
        }
        if (Object.keys(uiPatch).length > 0) persistUiPrefs(uiPatch);
      }
    },
    [persistUiPrefs]
  );

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => {
      clearInterval(timer);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const refreshAuxiliary = useCallback(async () => {
    const seq = ++auxSeqRef.current;
    try {
      const st = await window.radarApi.getStats();
      if (seq !== auxSeqRef.current) return;
      setStats(st);
      if (sessionMode === 'trial') {
        setSavedPositions([]);
        if (activeTrialId) {
          const gFit = await window.radarApi.getGlobalFitStats({
            sessionMode: 'trial',
            trialProfileId: activeTrialId,
          });
          if (seq !== auxSeqRef.current) return;
          setGlobalFitStats(gFit);
        }
      } else {
        const [gFit, spList] = await Promise.all([
          window.radarApi.getGlobalFitStats({ sessionMode: 'main' }),
          window.radarApi.listSavedPositions(),
        ]);
        if (seq !== auxSeqRef.current) return;
        setGlobalFitStats(gFit);
        setSavedPositions(spList);
      }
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

  const reloadCorePersonalState = useCallback(async () => {
    noteStore.clearAll();
    const [cfg, prof, trials, spList] = await Promise.all([
      window.radarApi.getSettings(),
      window.radarApi.getCandidateProfile(),
      window.radarApi.listTrialProfiles(),
      window.radarApi.listSavedPositions(),
    ]);
    setSettings(cfg);
    const restoredPrefs = cfg.uiPreferences || {};
    if (restoredPrefs.theme === 'light' || restoredPrefs.theme === 'system' || restoredPrefs.theme === 'dark') {
      setThemeMode(restoredPrefs.theme);
    }
    if (restoredPrefs.density === 'standard' || restoredPrefs.density === 'compact') {
      setDensity(restoredPrefs.density);
    }
    setProfile(prof);
    setProfileInitToken((n) => n + 1);
    setTrialPresets(trials);
    setSavedPositions(spList);
    setRefreshNonce((n) => n + 1);
  }, [noteStore.clearAll]);

  // P0-04：解耦轻量首屏启动与耗时统计；仅在基础壳成功挂载且持有真实 meta.bootId 时上报 Stage 2 健康确认
  useEffect(() => {
    let mounted = true;
    const bootstrap = async () => {
      const [m, cfg, prof, trials, b, cp, ep] = await Promise.all([
        window.radarApi.getMeta(),
        window.radarApi.getSettings(),
        window.radarApi.getCandidateProfile(),
        window.radarApi.listTrialProfiles(),
        window.radarApi.getRulesBundle(),
        window.radarApi.getCrawlProgress(),
        window.radarApi.getEnrichProgress(),
      ]);
      if (!mounted) return;
      setMeta(m);
      setSettings(cfg);
      setProfile(prof);
      setProfileInitToken((n) => n + 1);
      setTrialPresets(trials);
      setBundle(b);
      setCrawlProgress(cp);
      setEnrichProgress(ep);

      const prefs = cfg.uiPreferences || {};
      setMainFilters({
        ...DEFAULT_BOARD_FILTERS,
        tab: prefs.tab || 'active',
        city: prefs.city ?? '',
        county: prefs.county ?? '',
        categories: Array.isArray(prefs.categories) ? prefs.categories : [],
        sortBy: prefs.sortBy || 'smart',
        fitMode: prefs.fitMode || 'qualified',
      });
      layout.hydratePrefs({
        sidebarCollapsed: prefs.sidebarCollapsed,
        listPaneWidth: prefs.listPaneWidth,
      });
      if (prefs.refreshMode === 'fast' || prefs.refreshMode === 'full') {
        setRefreshMode(prefs.refreshMode);
      }
      if (prefs.theme === 'light' || prefs.theme === 'system' || prefs.theme === 'dark') {
        setThemeMode(prefs.theme);
      }
      if (prefs.density === 'standard' || prefs.density === 'compact') {
        setDensity(prefs.density);
      }
      prefsHydratedRef.current = true;
      setBootReady(true);

      if (!cfg.profileOnboardingDone) {
        setOnboardingOpen(true);
      }
    };
    void bootstrap().catch(() => {
      // P0-04：初始化失败绝不发送虚假健康确认，交由 Stage 2 看门狗按策略回滚
    });
    return () => {
      mounted = false;
    };
  }, []);

  // 首屏真实挂载成功后用精确 bootId 上报健康（兼容 --hidden-to-tray 与 --smoke-test）
  const confirmedBootRef = useRef<string | null>(null);
  useEffect(() => {
    if (!bootReady || !meta?.bootId) return;
    if (confirmedBootRef.current === meta.bootId) return;
    confirmedBootRef.current = meta.bootId;
    const t = setTimeout(() => {
      void window.radarApi.confirmRendered(meta.bootId);
    }, 30);
    return () => clearTimeout(t);
  }, [bootReady, meta?.bootId]);

  // 订阅主进程推送事件
  useEffect(() => {
    const offCrawl = window.radarApi.onCrawlProgress((p) => {
      setCrawlProgress(p);
      if (!p.running && p.totalSources > 0) setRefreshNonce((n) => n + 1);
    });
    const offEnrich = window.radarApi.onEnrichProgress((p) => {
      setEnrichProgress(p);
      if (!p.running && p.total > 0) setRefreshNonce((n) => n + 1);
    });
    const offData = window.radarApi.onDataUpdated(() => {
      setRefreshNonce((n) => n + 1);
    });
    const offOpenAnn = window.radarApi.onOpenAnnouncement(({ announcementId }) => {
      if (!announcementId) return;
      void noteStore.flushNote(selectedIdRef.current);
      setSessionMode('main');
      setActiveTrialId(null);
      setActiveView('board');
      setSelectedId(announcementId);
      setSelectionSource('notification');
      void window.radarApi.updateAnnouncementState(announcementId, { isRead: true }, 'main').then(() => {
        setRefreshNonce((n) => n + 1);
      }).catch(() => {});
    });
    const offUpdateAvail = window.radarApi.onUpdateAvailable(({ rulesUpdate: ru, appUpdate: au }) => {
      if (ru?.hasUpdate) setRulesUpdate(ru);
      if (au?.hasUpdate) setAppUpdate(au);
      if (ru?.hasUpdate || au?.hasUpdate) setUpdateModalOpen(true);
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
  }, [noteStore.flushNote]);

  useEffect(() => {
    if (activeView === 'maintainer') void refreshMaintainerData();
  }, [activeView, refreshNonce, refreshMaintainerData]);

  // 构建主查询参数
  const currentFilter = useMemo<AnnouncementFilter>(
    () => ({
      tab: sessionMode === 'trial' && filters.tab === 'saved' ? 'active' : filters.tab,
      city: filters.city || undefined,
      county: filters.county || undefined,
      categories: filters.categories.length ? filters.categories : undefined,
      search: filters.keyword.trim() || undefined,
      onlyUnread: sessionMode === 'trial' ? false : filters.onlyUnread,
      onlyTodayNew: filters.onlyTodayNew,
      sortBy: filters.sortBy,
      fitMode: filters.fitMode,
      lightweight: true,
      sessionMode,
      trialProfileId: activeTrialId || undefined,
    }),
    [filters, sessionMode, activeTrialId]
  );

  // 仅当筛选条件改变时重置分页；普通 refreshNonce 刷新保留当前 visibleCount（P1-06）
  const prevFilterSigRef = useRef('');
  useEffect(() => {
    if (!bootReady) return;
    if (sessionMode === 'trial' && !activeTrialId) return;
    const filterSig = JSON.stringify(currentFilter);
    const filterChanged = prevFilterSigRef.current !== filterSig;
    prevFilterSigRef.current = filterSig;

    const seq = ++reqSeqRef.current;
    if (filterChanged) setLoadingList(true);
    window.radarApi
      .queryAnnouncements(currentFilter)
      .then((list) => {
        if (seq !== reqSeqRef.current) return;
        setRawList(list);
        setLoadingList(false);
      })
      .catch((err) => {
        if (seq !== reqSeqRef.current) return;
        setLoadingList(false);
        if (sessionMode === 'trial') {
          showToast(err instanceof Error ? err.message : '亲友试算档案异常，已切回本人档案', 4500);
          setSessionMode('main');
          setActiveTrialId(null);
        }
      });
  }, [bootReady, currentFilter, refreshNonce, sessionMode, activeTrialId, showToast]);

  useEffect(() => {
    if (bootReady) void refreshAuxiliary();
  }, [bootReady, refreshAuxiliary, refreshNonce]);

  const { displayList, qualifiedCount, filteredOutCount } = useMemo(() => {
    if (!profileActive || currentFilter.tab === 'saved') {
      return { displayList: rawList, qualifiedCount: rawList.length, filteredOutCount: 0 };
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
    if (filters.fitMode === 'qualified') {
      return {
        displayList: matchedOrPending,
        qualifiedCount: matchedOrPending.length,
        filteredOutCount: outCount,
      };
    }
    if (filters.fitMode === 'filtered') {
      return {
        displayList: filteredOut,
        qualifiedCount: matchedOrPending.length,
        filteredOutCount: outCount,
      };
    }
    return {
      displayList: rawList,
      qualifiedCount: matchedOrPending.length,
      filteredOutCount: outCount,
    };
  }, [rawList, profileActive, filters.fitMode, currentFilter.tab]);

  // 宽屏常驻双栏自动预选首条（绝不触发 isRead 写入，且不打断系统通知指定打开的公告 P0-02）
  // 当窗口收窄进入抽屉态（<1040px）时，清理仅由宽屏自动预选产生的 selectedId，避免一缩窄就强行弹出抽屉遮住列表
  useEffect(() => {
    if (layout.detailMode === 'drawer' && selectionSource === 'auto') {
      setSelectedId(null);
      setSelectionSource(null);
      return;
    }
    if (activeView !== 'board' || layout.detailMode !== 'inline' || loadingList) return;
    if (selectionSource === 'notification' && selectedId) return;
    if (displayList.length === 0) {
      if (selectionSource === 'auto') setSelectedId(null);
      return;
    }
    const stillVisible = selectedId && displayList.some((x) => x.id === selectedId);
    if (!stillVisible) {
      setSelectedId(displayList[0].id);
      setSelectionSource('auto');
    }
  }, [activeView, layout.detailMode, loadingList, displayList, selectedId, selectionSource]);

  const allDisplayIds = useMemo(() => displayList.map((i) => i.id), [displayList]);

  // 显式用户选择公告（点击或键盘上下键）：先 flush 旧笔记，再唯一执行标读（P0-02）
  const handleUserSelectAnnouncement = useCallback(
    (id: string) => {
      if (selectedIdRef.current && selectedIdRef.current !== id) {
        void noteStore.flushNote(selectedIdRef.current);
      }
      setSelectedId(id);
      setSelectionSource('user');

      if (sessionModeRef.current === 'main') {
        const target = rawList.find((x) => x.id === id);
        if (target && !target.isRead) {
          setRawList((prev) => prev.map((x) => (x.id === id ? { ...x, isRead: true } : x)));
          void window.radarApi.updateAnnouncementState(id, { isRead: true }, 'main').then(() => {
            void refreshAuxiliary();
          });
        }
      }
    },
    [noteStore, rawList, refreshAuxiliary]
  );

  // 跨页（我的报考 / 报考日历）就地打开抽屉详情，不切换当前页面上下文（P1-04）
  const handleOpenDrawerFromSubView = useCallback(
    (id: string) => {
      if (selectedIdRef.current && selectedIdRef.current !== id) {
        void noteStore.flushNote(selectedIdRef.current);
      }
      setSelectedId(id);
      setSelectionSource('user');
    },
    [noteStore]
  );

  const handleSkipOnboarding = useCallback(async () => {
    setOnboardingOpen(false);
    if (!settings.profileOnboardingDone) {
      try {
        const next = await window.radarApi.saveSettings({ profileOnboardingDone: true });
        setSettings(next);
      } catch {
        // ignore in readonly mode
      }
    }
  }, [settings.profileOnboardingDone]);

  // UpdateModal 为右下角非阻塞浮卡，不阻塞 Ctrl+K/F 或列表上下导航；但仍支持 Esc 优先收起
  const hasAnyModalOpen = onboardingOpen || trialModalOpen || settingsOpen;

  useKeyboardNavigation({
    activeView,
    detailMode: layout.detailMode,
    focusReading: layout.focusReading,
    selectedId,
    itemIds: allDisplayIds,
    hasAnyModalOpen,
    onFocusSearch: () => {
      if (activeView !== 'board') setActiveView('board');
      setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 20);
    },
    onCloseTopModal: () => {
      if (settingsOpen) {
        setSettingsOpen(false);
        return true;
      }
      if (trialModalOpen) {
        setTrialModalOpen(false);
        return true;
      }
      if (updateModalOpen && !updateBusy) {
        setUpdateModalOpen(false);
        setUpdateProgress(null);
        return true;
      }
      if (onboardingOpen) {
        void handleSkipOnboarding();
        return true;
      }
      return false;
    },
    onExitFocusReading: () => layout.setFocusReading(false),
    onCloseDrawer: () => {
      void noteStore.flushNote(selectedIdRef.current);
      setSelectedId(null);
      setSelectionSource(null);
    },
    onNavigateItem: (nextId) => {
      handleUserSelectAnnouncement(nextId);
    },
  });

  const handleToggleBookmark = useCallback(
    async (id: string, next: boolean): Promise<boolean> => {
      if (sessionModeRef.current === 'trial') {
        showToast('亲友试算模式下不可修改本人收藏，点击左下角切回「本人档案」即可操作');
        return false;
      }
      const prevRow = rawListRef.current.find((x) => x.id === id);
      setRawList((prev) =>
        prev.map((x) =>
          x.id === id
            ? { ...x, isBookmarked: next, trackerStage: next && !x.trackerStage ? 'watching' : x.trackerStage }
            : x
        )
      );
      try {
        const res = await window.radarApi.updateAnnouncementState(id, { isBookmarked: next }, 'main');
        if (!res?.ok) {
          if (prevRow) {
            setRawList((prev) => prev.map((x) => (x.id === id ? prevRow : x)));
          }
          showToast('当前处于只读保护模式，暂无法修改收藏');
          return false;
        }
        setRefreshNonce((n) => n + 1);
        return true;
      } catch (e) {
        if (prevRow) {
          setRawList((prev) => prev.map((x) => (x.id === id ? prevRow : x)));
        }
        showToast(`修改收藏失败：${e instanceof Error ? e.message : String(e)}`, 4500);
        return false;
      }
    },
    [showToast]
  );

  const handleToggleBookmarkVoid = useCallback(
    (id: string, next: boolean) => {
      void handleToggleBookmark(id, next);
    },
    [handleToggleBookmark]
  );

  const handleOpenExternal = useCallback((url: string) => {
    void window.radarApi.openExternal(url);
  }, []);

  const handleUpsertTracker = useCallback(
    async (
      announcementId: string,
      patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule }
    ) => {
      try {
        await window.radarApi.upsertTracker(announcementId, patch, sessionModeRef.current);
        setRefreshNonce((n) => n + 1);
      } catch (e) {
        showToast(`保存报考进度失败：${e instanceof Error ? e.message : String(e)}`, 4500);
        throw e;
      }
    },
    [showToast]
  );

  const handleToggleSavePosition = useCallback(
    async (announcementId: string, pos: PositionRow) => {
      try {
        const res = await window.radarApi.toggleSavedPosition(announcementId, pos, '', sessionModeRef.current);
        showToast(res.saved ? `已星标岗位「${pos.postName || pos.unit}」` : '已取消星标岗位');
        setRefreshNonce((n) => n + 1);
      } catch (e) {
        showToast(`操作岗位星标失败：${e instanceof Error ? e.message : String(e)}`, 4500);
      }
    },
    [showToast]
  );

  const handleChangeView = useCallback(
    (next: MainView) => {
      void noteStore.flushNote(selectedIdRef.current);
      if (sessionModeRef.current === 'trial' && (next === 'tracker' || next === 'calendar' || next === 'mine')) {
        setSessionMode('main');
        setActiveTrialId(null);
        showToast('已自动切回本人档案视图');
      }
      if (next !== 'board') {
        // 切到子页时先关闭看板选中抽屉，防止子页凭空弹出看板的详情抽屉
        setSelectedId(null);
        setSelectionSource(null);
      } else if (activeView === 'board') {
        // 再次点「在报看板」主入口，清空快捷视图回到常规在报全部
        updateFilters({ tab: 'active', onlyUnread: false, onlyTodayNew: false }, ['tab']);
      }
      setActiveView(next);
    },
    [activeView, noteStore, showToast, updateFilters]
  );

  const handleSelectSmartView = useCallback(
    (smart: SmartViewKey) => {
      void noteStore.flushNote(selectedIdRef.current);
      setActiveView('board');
      if (smart === 'urgent') {
        updateFilters({ tab: 'urgent', onlyUnread: false, onlyTodayNew: false }, ['tab']);
      } else if (smart === 'today') {
        updateFilters({ tab: 'active', onlyUnread: false, onlyTodayNew: true }, ['tab']);
      } else if (smart === 'saved') {
        if (sessionModeRef.current === 'trial') return;
        updateFilters({ tab: 'saved', onlyUnread: false, onlyTodayNew: false }, ['tab']);
      } else if (smart === 'unread') {
        if (sessionModeRef.current === 'trial') return;
        updateFilters({ tab: 'active', onlyUnread: true, onlyTodayNew: false }, ['tab']);
      }
    },
    [noteStore, updateFilters]
  );

  const activeSmartView: SmartViewKey | null = useMemo(() => {
    if (activeView !== 'board') return null;
    if (filters.tab === 'urgent' && !filters.onlyTodayNew && !filters.onlyUnread) return 'urgent';
    if (filters.tab === 'saved') return 'saved';
    if (filters.onlyTodayNew && !filters.onlyUnread) return 'today';
    if (filters.onlyUnread && !filters.onlyTodayNew && sessionMode !== 'trial') return 'unread';
    return null;
  }, [activeView, filters, sessionMode]);

  const handleSwitchToMain = useCallback(() => {
    if (sessionModeRef.current === 'main' && !activeTrialId) return;
    void noteStore.flushAll();
    setLoadingList(true);
    setSessionMode('main');
    setActiveTrialId(null);
    setSelectedId(null);
    setSelectionSource(null);
    showToast('已切回本人报考档案');
  }, [activeTrialId, noteStore, showToast]);

  const handleSwitchToTrial = useCallback(
    (presetId: string, labelOverride?: string) => {
      void noteStore.flushAll();
      const p = trialPresets.find((t) => t.id === presetId);
      setLoadingList(true);
      setSessionMode('trial');
      setActiveTrialId(presetId);
      setTrialFilters({ ...DEFAULT_BOARD_FILTERS });
      setSelectedId(null);
      setSelectionSource(null);
      if (activeView === 'tracker' || activeView === 'calendar' || activeView === 'mine') {
        setActiveView('board');
      }
      showToast(`已进入亲友试算模式：${labelOverride || p?.label || '亲友档案'}`);
    },
    [noteStore, trialPresets, activeView, showToast]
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
    setUpdateProgress(null);
    setUpdateBusy(true);
    try {
      const res = await window.radarApi.applyRulesUpdate(rulesUpdate);
      setUpdateModalOpen(false);
      setRulesUpdate(null);
      setUpdateProgress(null);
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
    setUpdateProgress(null);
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
      try {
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

        const curStats = await window.radarApi.getStats();
        if (curStats.totalActive + curStats.expiredCount === 0) {
          showToast('正在为您首次极速抓取山东重点考编公告...');
          void window.radarApi.startCrawl({ mode: 'fast' });
        }
      } catch (e) {
        showToast(`保存报考条件失败：${e instanceof Error ? e.message : String(e)}`, 4500);
      }
    },
    [showToast]
  );

  const handleResetFilters = useCallback(() => {
    updateFilters(
      {
        tab: 'active',
        city: '',
        county: '',
        categories: [],
        keyword: '',
        onlyUnread: false,
        onlyTodayNew: false,
        fitMode: 'qualified',
      },
      ['tab', 'city', 'county', 'categories', 'fitMode']
    );
  }, [updateFilters]);

  const handleChangeRefreshMode = useCallback(
    (mode: RefreshMode) => {
      setRefreshMode(mode);
      persistUiPrefs({ refreshMode: mode });
    },
    [persistUiPrefs]
  );

  const handleStartCrawl = useCallback(
    async (mode: RefreshMode) => {
      try {
        setCrawlProgress((prev) =>
          prev.running
            ? prev
            : {
                ...prev,
                running: true,
                phase: 'tier1',
                phaseLabel: mode === 'fast' ? '正在启动极速刷新...' : '正在启动全省全量巡检...',
                totalSources: 0,
                completedSources: 0,
                startedAt: new Date().toISOString(),
              }
        );
        const prog = await window.radarApi.startCrawl({ mode });
        if (prog) setCrawlProgress(prog);
        showToast(mode === 'fast' ? '已启动极速刷新（扫描省直与重点地市）' : '已启动全省全量巡检');
      } catch (e) {
        setCrawlProgress(IDLE_CRAWL);
        showToast(`启动刷新失败：${e instanceof Error ? e.message : String(e)}`, 4500);
      }
    },
    [showToast]
  );

  const handleStartEnrich = useCallback(async () => {
    try {
      const prog = await window.radarApi.startEnrich(40);
      if (prog) setEnrichProgress(prog);
      if (prog?.running) {
        showToast(`已在后台启动岗位表拆解（待拆 ${prog.total} 篇）`);
      } else {
        showToast('当前在报公告均已拆解完成，暂无待拆岗位表');
      }
    } catch (e) {
      showToast(`启动拆表失败：${e instanceof Error ? e.message : String(e)}`, 4500);
    }
  }, [showToast]);

  const handleExportExcel = useCallback(async () => {
    try {
      const onlyQual = profileActive && filters.fitMode === 'qualified' && currentFilter.tab !== 'saved';
      const res = await window.radarApi.exportExcel(currentFilter, onlyQual);
      if (!res.canceled) {
        showToast(`已导出 ${res.count ?? 0} 条公告及岗位清单到 Excel！`);
      }
    } catch (e) {
      showToast(`导出失败：${e instanceof Error ? e.message : String(e)}`, 4500);
    }
  }, [currentFilter, profileActive, filters.fitMode, showToast]);

  const appVersion = meta?.appVersion || '2.2.0';

  if (meta && (meta.bootPhase === 'safe_mode' || meta.dbRecoveryMode) && !ignoreSafeMode) {
    return (
      <SafeModeView
        safeModeReason={meta.safeModeReason}
        dbRecoveryMode={meta.dbRecoveryMode}
        dbRecoveryReason={meta.dbRecoveryReason}
        appVersion={appVersion}
        onExportDiagnostics={async () => {
          const res = await window.radarApi.exportDiagnostics();
          return !res?.canceled;
        }}
        onImportBackup={async () => {
          const res = await window.radarApi.importPersonalBackup();
          if (!res.canceled) {
            const freshMeta = await window.radarApi.getMeta();
            setMeta(freshMeta);
            await reloadCorePersonalState();
            setIgnoreSafeMode(true);
            showToast('个人备份已验证恢复！');
            return true;
          }
          return false;
        }}
        onContinueReadOnly={() => setIgnoreSafeMode(true)}
      />
    );
  }

  const hasPendingUpdate = Boolean(rulesUpdate?.hasUpdate || appUpdate?.hasUpdate);

  const detailPaneNode = (
    <AnnouncementDetailPane
      mode={layout.detailMode}
      announcementId={selectedId}
      refreshNonce={refreshNonce}
      profile={effectiveProfile}
      sessionMode={sessionMode}
      activeTrialId={activeTrialId}
      activeTrialLabel={activeTrialPreset?.label}
      aiEnabled={Boolean(settings.aiEnabled && settings.hasAiApiKey)}
      localOcrEnabled={settings.enableLocalOcr !== false}
      initialSearchKeyword={filters.keyword}
      savedPositionKeys={selectedSavedPosKeys}
      focusReading={layout.focusReading}
      getNoteDraft={noteStore.getDraft}
      onChangeNoteDraft={noteStore.updateDraft}
      onFlushNote={(id) => void noteStore.flushNote(id)}
      onRetryNoteSave={(id) => void noteStore.retryNote(id)}
      onShowToast={showToast}
      onToggleFocusReading={() => layout.setFocusReading((v) => !v)}
      onClose={() => {
        void noteStore.flushNote(selectedIdRef.current);
        setSelectedId(null);
        setSelectionSource(null);
      }}
      onDataChanged={() => setRefreshNonce((n) => n + 1)}
      onToggleBookmark={handleToggleBookmark}
      onUpsertTracker={handleUpsertTracker}
      onToggleSavePosition={handleToggleSavePosition}
      onOpenExternal={handleOpenExternal}
    />
  );

  return (
    <div className="h-screen w-screen flex flex-col bg-[#F3F5F8] text-[#0F172A] overflow-hidden">
      {/* Windows 11 一体化无边框顶栏 */}
      <AppTitleBar
        appVersion={appVersion}
        keyword={filters.keyword}
        searchInputRef={searchInputRef}
        refreshMode={refreshMode}
        crawlProgress={crawlProgress}
        enrichProgress={enrichProgress}
        lastCrawlAt={stats?.lastCrawlAt}
        lastCrawlMode={stats?.lastCrawlMode}
        lastCrawlSuccessSources={stats?.lastCrawlSuccessSources}
        lastCrawlTotalSources={stats?.lastCrawlTotalSources}
        lastCrawlNewFound={stats?.lastCrawlNewFound}
        totalSources={stats?.totalSources}
        nowMs={nowMs}
        hasPendingUpdate={hasPendingUpdate}
        onChangeKeyword={(kw) => updateFilters({ keyword: kw })}
        onSearchSubmit={() => {
          if (activeView !== 'board') setActiveView('board');
        }}
        onChangeRefreshMode={handleChangeRefreshMode}
        onStartCrawl={(mode) => void handleStartCrawl(mode)}
        onCancelCrawl={() => void window.radarApi.cancelCrawl()}
        onStartEnrich={() => void handleStartEnrich()}
        onCancelEnrich={() => void window.radarApi.cancelEnrich()}
        onOpenUpdateModal={() => setUpdateModalOpen(true)}
        onClickLogo={() => handleChangeView('board')}
      />

      {/* 顶部细进度条（仅在后台抓取/拆表时出现） */}
      <CrawlStatusBar
        crawlProgress={crawlProgress}
        enrichProgress={enrichProgress}
        onCancelEnrich={() => void window.radarApi.cancelEnrich()}
      />

      {/* 主工作区：左导航 + 右页面内容 */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {!layout.focusReading && (
          <AppSidebar
            activeView={activeView}
            activeSmartView={activeSmartView}
            collapsed={layout.effectiveSidebarCollapsed}
            canToggleCollapse={layout.canToggleSidebar}
            stats={stats}
            settings={settings}
            profile={profile}
            sessionMode={sessionMode}
            activeTrialPreset={activeTrialPreset}
            trialPresets={trialPresets}
            hasPendingUpdate={hasPendingUpdate}
            resolvedDark={resolvedDark}
            onToggleDarkTheme={handleToggleDarkTheme}
            onChangeView={handleChangeView}
            onSelectSmartView={handleSelectSmartView}
            onSwitchToMainProfile={handleSwitchToMain}
            onSwitchToTrialProfile={handleSwitchToTrial}
            onOpenTrialManager={() => setTrialModalOpen(true)}
            onOpenSettings={() => setSettingsOpen(true)}
            onOpenUpdateModal={() => setUpdateModalOpen(true)}
            onToggleCollapse={layout.toggleSidebar}
          />
        )}

        <main className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-[#F8F9FB]">
          {/* 数据只读保护横幅 */}
          {meta?.dbRecoveryMode && (
            <div className="bg-rose-50 border-b border-rose-200 px-5 py-2 text-[12px] text-rose-900 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="truncate">
                  当前处于只读保护模式（{meta.dbRecoveryReason || '本地数据异常'}），为保护历史记录已暂停写入。
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIgnoreSafeMode(false)}
                className="h-7 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-medium shrink-0 cursor-pointer"
              >
                打开恢复向导
              </button>
            </div>
          )}

          {/* 亲友临时试算强隔离横幅 */}
          {sessionMode === 'trial' && activeTrialPreset && (
            <div className="bg-amber-50 border-b border-amber-200/90 px-5 py-1.5 text-[12px] text-amber-950 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>
                  正在使用亲友 <strong className="font-semibold">【{activeTrialPreset.label}】</strong> 条件试算 ·
                  当前视图完全隔离，绝不改动本人收藏、已读、进度与笔记
                </span>
              </div>
              <button
                type="button"
                onClick={handleSwitchToMain}
                className="h-6 px-2.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[11.5px] font-medium cursor-pointer"
              >
                切回本人档案
              </button>
            </div>
          )}

          {activeView === 'board' && (
            <BoardView
              stats={stats}
              tab={currentFilter.tab || 'active'}
              city={filters.city}
              county={filters.county}
              categories={filters.categories}
              onlyUnread={filters.onlyUnread}
              onlyTodayNew={filters.onlyTodayNew}
              sortBy={filters.sortBy}
              fitMode={filters.fitMode}
              keyword={filters.keyword}
              activeTrialId={activeTrialId}
              profileActive={profileActive}
              sessionMode={sessionMode}
              rawCount={rawList.length}
              qualifiedCount={qualifiedCount}
              filteredOutCount={filteredOutCount}
              displayList={displayList}
              loadingList={loadingList}
              selectedId={selectedId}
              density={density}
              nowMs={nowMs}
              todayYmd={todayYmd}
              detailMode={layout.detailMode}
              focusReading={layout.focusReading}
              listPaneWidth={layout.listPaneWidth}
              isDraggingSplit={layout.isDraggingSplit}
              onSplitterPointerDown={layout.onSplitterPointerDown}
              onChangeTab={(nextTab) => updateFilters({ tab: nextTab }, ['tab'])}
              onChangeCity={(nextCity) => updateFilters({ city: nextCity, county: '' }, ['city', 'county'])}
              onChangeCounty={(nextCounty) => updateFilters({ county: nextCounty }, ['county'])}
              onToggleCategory={(cat) => {
                const next = filters.categories.includes(cat)
                  ? filters.categories.filter((c) => c !== cat)
                  : [...filters.categories, cat];
                updateFilters({ categories: next }, ['categories']);
              }}
              onToggleUnread={() => updateFilters({ onlyUnread: !filters.onlyUnread })}
              onToggleTodayNew={() => updateFilters({ onlyTodayNew: !filters.onlyTodayNew })}
              onChangeSortBy={(nextSort) => updateFilters({ sortBy: nextSort }, ['sortBy'])}
              onChangeFitMode={(nextMode) => updateFilters({ fitMode: nextMode }, ['fitMode'])}
              onResetFilters={handleResetFilters}
              onMarkAllRead={async () => {
                if (sessionMode === 'trial') return;
                try {
                  const res = await window.radarApi.markAllRead('main');
                  if (res?.ok) {
                    setRefreshNonce((n) => n + 1);
                    showToast('已将全部在报公告标为已读');
                  } else {
                    showToast('当前处于只读保护模式，暂无法标记已读');
                  }
                } catch (e) {
                  showToast(`标记已读失败：${e instanceof Error ? e.message : String(e)}`, 4500);
                }
              }}
              onExportExcel={() => void handleExportExcel()}
              onStartEnrich={() => void handleStartEnrich()}
              onStartFastCrawl={() => void handleStartCrawl('fast')}
              onGoMine={() => handleChangeView('mine')}
              onSelectAnnouncement={handleUserSelectAnnouncement}
              onToggleBookmark={handleToggleBookmarkVoid}
              onOpenExternal={handleOpenExternal}
              detailSlot={detailPaneNode}
            />
          )}

          {activeView === 'tracker' && (
            <MyTrackerView
              refreshNonce={refreshNonce}
              nowMs={nowMs}
              onOpenAnnouncement={handleOpenDrawerFromSubView}
              onJumpToBoard={() => handleChangeView('board')}
              onDataChanged={() => setRefreshNonce((n) => n + 1)}
            />
          )}

          {activeView === 'calendar' && (
            <CalendarView
              refreshNonce={refreshNonce}
              todayYmd={todayYmd}
              onOpenAnnouncement={handleOpenDrawerFromSubView}
              onJumpToBoard={() => handleChangeView('board')}
            />
          )}

          {activeView === 'wechat' && (
            <WechatPanel
              items={bundle?.wechatDirectory || []}
              favoriteCities={settings.favoriteCities}
              uiPrefs={settings.uiPreferences}
              sessionMode={sessionMode}
              onSaveUiPrefs={persistUiPrefs}
              onTrialBlocked={(msg) => showToast(msg)}
            />
          )}

          {activeView === 'mine' && (
            <MinePanel
              profile={profile}
              stats={stats}
              globalFitStats={globalFitStats}
              initToken={profileInitToken}
              onSaveProfile={async (next) => {
                try {
                  const saved = await window.radarApi.saveCandidateProfile(next);
                  setProfile(saved);
                  setProfileInitToken((n) => n + 1);
                  setRefreshNonce((n) => n + 1);
                  showToast('个人报考条件已更新，全库匹配已重新计算');
                } catch (e) {
                  showToast(`保存个人条件失败：${e instanceof Error ? e.message : String(e)}`, 4500);
                  throw e;
                }
              }}
              onJumpToBoard={(mode) => {
                setActiveView('board');
                if (mode === 'saved') {
                  updateFilters({ tab: 'saved', onlyUnread: false, onlyTodayNew: false }, ['tab']);
                } else {
                  updateFilters({ tab: 'active', fitMode: 'qualified', onlyUnread: false, onlyTodayNew: false }, [
                    'tab',
                    'fitMode',
                  ]);
                }
              }}
              onJumpToTracker={() => handleChangeView('tracker')}
              onJumpToCalendar={() => handleChangeView('calendar')}
            />
          )}

          {activeView === 'maintainer' && settings.maintainerMode && (
            <MaintainerPanel
              appVersion={appVersion}
              bundle={bundle}
              healthList={healthList}
              onTestSingle={async (sourceId) => {
                await window.radarApi.runSingleCrawl(sourceId);
                await refreshMaintainerData();
              }}
              onUpsertSource={async (src: SourceConfig) => {
                try {
                  const b = await window.radarApi.upsertSource(src);
                  setBundle(b);
                } catch (e) {
                  showToast(`保存站点规则失败：${e instanceof Error ? e.message : String(e)}`, 4500);
                  throw e;
                }
              }}
              onDeleteSource={async (sourceId) => {
                try {
                  const b = await window.radarApi.deleteSource(sourceId);
                  setBundle(b);
                } catch (e) {
                  showToast(`删除站点失败：${e instanceof Error ? e.message : String(e)}`, 4500);
                  throw e;
                }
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
      </div>

      {/* 窄屏看板 / 我的报考 / 报考日历 就地抽屉详情 */}
      {layout.detailMode === 'drawer' && detailPaneNode}

      {/* 首次个人条件引导弹窗 */}
      <ProfileModal
        open={onboardingOpen}
        isFirstTime={!settings.profileOnboardingDone}
        profile={profile}
        favoriteCities={settings.favoriteCities}
        onSkipOrClose={() => void handleSkipOnboarding()}
        onSave={handleSaveOnboarding}
      />

      {/* 亲友试算条件管理弹窗 */}
      <TrialProfileModal
        open={trialModalOpen}
        presets={trialPresets}
        activeTrialId={activeTrialId}
        onClose={() => setTrialModalOpen(false)}
        onSelectPreset={handleSwitchToTrial}
        onSavePreset={async (preset) => {
          try {
            const res = await window.radarApi.saveTrialProfile(preset);
            setTrialPresets(res.list);
            showToast(`已保存亲友试算条件「${res.preset.label}」`);
            return res.preset;
          } catch (e) {
            showToast(`保存亲友试算失败：${e instanceof Error ? e.message : String(e)}`, 4500);
            throw e;
          }
        }}
        onDeletePreset={async (id) => {
          try {
            const next = await window.radarApi.deleteTrialProfile(id);
            setTrialPresets(next);
            if (activeTrialId === id) {
              setSessionMode('main');
              setActiveTrialId(null);
            }
            showToast('已删除该亲友试算条件');
          } catch (e) {
            showToast(`删除亲友试算失败：${e instanceof Error ? e.message : String(e)}`, 4500);
          }
        }}
      />

      {/* 左导右容商业设置弹窗 */}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        appVersion={appVersion}
        rulesVersion={meta?.rulesVersion || bundle?.version || '-'}
        totalSources={bundle?.sources.length ?? stats?.totalSources}
        themeMode={themeMode}
        density={density}
        onChangeTheme={handleChangeTheme}
        onChangeDensity={handleChangeDensity}
        onClose={() => setSettingsOpen(false)}
        onSave={async (patch) => {
          try {
            const next = await window.radarApi.saveSettings(patch);
            setSettings(next);
            if (!next.maintainerMode && activeView === 'maintainer') {
              setActiveView('board');
            }
            showToast('设置已保存');
          } catch (e) {
            showToast(`保存设置失败：${e instanceof Error ? e.message : String(e)}`, 4500);
            throw e;
          }
        }}
        onCheckUpdateNow={handleCheckUpdatesNow}
        onSettingsUpdated={(next) => {
          setSettings(next);
          setRefreshNonce((n) => n + 1);
        }}
        onBackupRestored={reloadCorePersonalState}
      />

      {/* 右下角更新浮卡 */}
      <UpdateModal
        open={updateModalOpen}
        rulesUpdate={rulesUpdate}
        appUpdate={appUpdate}
        progress={updateProgress}
        busy={updateBusy}
        onClose={() => {
          if (!updateBusy) {
            setUpdateModalOpen(false);
            setUpdateProgress(null);
          }
        }}
        onApplyRules={() => void handleApplyRules()}
        onInstallApp={() => void handleInstallApp()}
      />

      {/* 顶部居中轻量悬浮 Toast（彻底避开右上角官网/收藏按钮、底部弹窗行及右下角更新卡 P1-3） */}
      {toast && (
        <div className="fixed top-[48px] left-1/2 -translate-x-1/2 z-[90] animate-fade-in pointer-events-auto">
          <div className="flex items-center gap-2 rounded-xl bg-[#0F172A]/95 text-white px-4 py-2 text-[12.5px] font-medium shadow-modal border border-white/10">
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
