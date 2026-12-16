import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Filter,
  MapPin,
  MessageCircle,
  Paperclip,
  Radar,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Square,
  UserCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  Announcement,
  AnnouncementFilter,
  AppSettings,
  AppUpdateInfo,
  CandidateProfile,
  CrawlProgress,
  DashboardStats,
  EmploymentCategory,
  EnrichProgress,
  MatchEvaluation,
  RulesBundle,
  RulesUpdateInfo,
  SourceConfig,
  SourceHealth,
  UpdateDownloadProgress,
} from '@shared/types';
import {
  ALL_CITIES,
  CATEGORY_META,
  LAYER_LABELS,
  SHANDONG_REGIONS,
  STATUS_META,
} from '@shared/shandong-regions';
import {
  calculateAgeYears,
  DEFAULT_CANDIDATE_PROFILE,
  EDU_LABEL,
  evaluateAnnouncementFit,
  hasConfiguredProfile,
} from '@shared/matcher';
import { DetailDrawer, formatCountdownText } from './components/DetailDrawer';
import { MaintainerPanel } from './components/MaintainerPanel';
import { MinePanel } from './components/MinePanel';
import { ProfileModal } from './components/ProfileModal';
import { SettingsModal } from './components/SettingsModal';
import { UpdateModal } from './components/UpdateModal';
import { WechatPanel } from './components/WechatPanel';

type NavView = 'radar' | 'wechat' | 'mine' | 'maintainer';
type FitFilterMode = 'qualified' | 'match_only' | 'mismatch' | 'all';

const INITIAL_SETTINGS: AppSettings = {
  favoriteCities: ['济南', '青岛'],
  bypassProxyForDomestic: true,
  concurrency: 12,
  autoCheckUpdateOnStart: true,
  autoCrawlIntervalHours: 4,
  notifyOnUrgentOrNew: true,
  maintainerMode: false,
  updateRepo: 'histurelinker/sd-bianzhi-radar',
  customMirrorBase: '',
  githubPublishToken: '',
  projectRoot: 'E:\\开发项目\\sd-bianzhi-radar',
  aiEnabled: false,
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  profileOnboardingDone: false,
};

export default function App() {
  const [nav, setNav] = useState<NavView>('radar');
  const [meta, setMeta] = useState({ appVersion: '1.0.0', rulesVersion: '2026.12.14.1' });
  const [settings, setSettings] = useState<AppSettings>(INITIAL_SETTINGS);
  const [profile, setProfile] = useState<CandidateProfile>(DEFAULT_CANDIDATE_PROFILE);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [mineInitSeq, setMineInitSeq] = useState(1);
  const [fitMode, setFitMode] = useState<FitFilterMode>('qualified');
  const [bundle, setBundle] = useState<RulesBundle | null>(null);
  const [healthList, setHealthList] = useState<SourceHealth[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [items, setItems] = useState<Announcement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [enrichProg, setEnrichProg] = useState<EnrichProgress>({
    running: false,
    total: 0,
    completed: 0,
    parsedPositions: 0,
    currentTitle: '',
  });

  // 筛选条件
  const [tab, setTab] = useState<NonNullable<AnnouncementFilter['tab']>>('active');
  const [city, setCity] = useState('');
  const [county, setCounty] = useState('');
  const [selectedCats, setSelectedCats] = useState<EmploymentCategory[]>([]);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<NonNullable<AnnouncementFilter['sortBy']>>('urgency');

  // 抓取与更新状态
  const [crawlProg, setCrawlProg] = useState<CrawlProgress>({
    running: false,
    phase: 'idle',
    phaseLabel: '待命',
    totalSources: 0,
    completedSources: 0,
    successSources: 0,
    failedSources: 0,
    newFound: 0,
    activeFound: 0,
    currentSourceName: '',
    startedAt: null,
  });

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [rulesUpdate, setRulesUpdate] = useState<RulesUpdateInfo | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateInfo | null>(null);
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(null);
  const [updatingBusy, setUpdatingBusy] = useState(false);
  const [showCollapsedPending, setShowCollapsedPending] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4200);
  }, []);

  const currentFilter: AnnouncementFilter = useMemo(
    () => ({
      tab,
      city,
      county,
      categories: selectedCats,
      search,
      sortBy,
    }),
    [tab, city, county, selectedCats, search, sortBy]
  );

  const reloadData = useCallback(async () => {
    const [m, st, list, b, h, s, p] = await Promise.all([
      window.radarApi.getMeta(),
      window.radarApi.getStats(),
      window.radarApi.queryAnnouncements(currentFilter),
      window.radarApi.getRulesBundle(),
      window.radarApi.getSourceHealth(),
      window.radarApi.getSettings(),
      window.radarApi.getCandidateProfile(),
    ]);
    setMeta({ appVersion: m.appVersion, rulesVersion: m.rulesVersion });
    setStats(st);
    setItems(list);
    setBundle(b);
    setHealthList(h);
    setSettings((prev) => (JSON.stringify(prev) === JSON.stringify(s) ? prev : s));
    setProfile((prev) => (JSON.stringify(prev) === JSON.stringify(p) ? prev : p));
  }, [currentFilter]);

  const reloadDataRef = useRef(reloadData);
  reloadDataRef.current = reloadData;
  const autoCheckEnabledRef = useRef(settings.autoCheckUpdateOnStart);
  autoCheckEnabledRef.current = settings.autoCheckUpdateOnStart;
  const dismissedKeyRef = useRef<string>('');
  const lastAutoCheckAtRef = useRef<number>(0);
  const onboardingCheckedRef = useRef<boolean>(false);

  const openMineTab = useCallback(() => {
    setMineInitSeq((n) => n + 1);
    setNav('mine');
  }, []);

  const markOnboardingDone = useCallback(async () => {
    setOnboardingOpen(false);
    try {
      const saved = await window.radarApi.saveSettings({ profileOnboardingDone: true });
      setSettings(saved);
    } catch {
      // ignore
    }
  }, []);

  const handleSaveProfile = useCallback(async (next: CandidateProfile) => {
    const saved = await window.radarApi.saveCandidateProfile(next);
    setProfile(saved);
    setOnboardingOpen(false);
    try {
      const s = await window.radarApi.saveSettings({ profileOnboardingDone: true });
      setSettings(s);
    } catch {
      // ignore
    }
    if (hasConfiguredProfile(saved)) {
      setFitMode('qualified');
      showToast('个人资料已保存，在报岗位看板已按你的条件自动重筛！');
    } else {
      showToast('已暂停个人条件筛选，恢复展示全部公告');
    }
  }, [showToast]);

  // 首次进入软件且未填写过个人条件时，自动弹出引导填写弹窗（后续统一在顶部「我的」页面维护）
  useEffect(() => {
    if (onboardingCheckedRef.current) return;
    onboardingCheckedRef.current = true;
    void (async () => {
      try {
        const [s, p] = await Promise.all([
          window.radarApi.getSettings(),
          window.radarApi.getCandidateProfile(),
        ]);
        if (!s.profileOnboardingDone && !hasConfiguredProfile(p)) {
          setOnboardingOpen(true);
        }
      } catch {
        // ignore
      }
    })();
  }, []);

  const presentUpdateIfNeeded = useCallback(
    (
      ru: RulesUpdateInfo | null,
      au: AppUpdateInfo | null,
      forceOpen = false
    ) => {
      if (ru) setRulesUpdate(ru);
      if (au) setAppUpdate(au);
      const hasNew = Boolean(ru?.hasUpdate || au?.hasUpdate);
      if (!hasNew) return;
      const verKey = au?.hasUpdate
        ? `app:${au.latestVersion}`
        : `rules:${ru?.hasUpdate ? ru.latestVersion : ''}`;
      if (forceOpen || dismissedKeyRef.current !== verKey) {
        setUpdateModalOpen(true);
      }
    },
    []
  );

  useEffect(() => {
    void reloadData();
  }, [reloadData]);

  // 常驻事件监听 + 进入界面即刻自动检测 + 切回窗口自动复检（右下角自动弹窗，无需手动点击）
  useEffect(() => {
    const off1 = window.radarApi.onCrawlProgress((p) => setCrawlProg(p));
    const off2 = window.radarApi.onDataUpdated(() => {
      void reloadDataRef.current();
    });
    const off3 = window.radarApi.onUpdateAvailable(({ rulesUpdate: ru, appUpdate: au }) => {
      presentUpdateIfNeeded(ru, au, false);
    });
    const off4 = window.radarApi.onUpdateProgress((p) => setUpdateProgress(p));
    const off5 = window.radarApi.onEnrichProgress((ep) => setEnrichProg(ep));

    const runSilentAutoCheck = async (minCooldownMs: number) => {
      const now = Date.now();
      if (now - lastAutoCheckAtRef.current < minCooldownMs) return;
      lastAutoCheckAtRef.current = now;
      try {
        const s = await window.radarApi.getSettings();
        autoCheckEnabledRef.current = s.autoCheckUpdateOnStart;
        if (!s.autoCheckUpdateOnStart) return;
        const res = await window.radarApi.checkAllUpdates();
        presentUpdateIfNeeded(res.rulesUpdate, res.appUpdate, false);
      } catch {
        // quiet on background auto-check failure
      }
    };

    // 进入主界面 0.8 秒后由前端主动触发一次静默检测，彻底杜绝启动事件竞态漏弹
    const startupTimer = setTimeout(() => {
      void runSilentAutoCheck(0);
    }, 800);

    // 窗口一直挂在后台时，用户切回窗口（距上次检测超 10 分钟）自动复检并在右下角弹窗
    const onWindowFocus = () => {
      if (autoCheckEnabledRef.current) {
        void runSilentAutoCheck(10 * 60 * 1000);
      }
    };
    window.addEventListener('focus', onWindowFocus);

    return () => {
      clearTimeout(startupTimer);
      window.removeEventListener('focus', onWindowFocus);
      off1();
      off2();
      off3();
      off4();
      off5();
    };
  }, [presentUpdateIfNeeded]);

  const profileActive = useMemo(() => hasConfiguredProfile(profile), [profile]);

  const profileSummaryText = useMemo(() => {
    if (!profileActive) return '';
    const parts: string[] = [];
    if (profile.education) parts.push(EDU_LABEL[profile.education]);
    if (profile.majors.length) parts.push(profile.majors[0]);
    const age = calculateAgeYears(profile.birthYearMonth);
    if (age !== null) parts.push(`${age}岁`);
    return parts.slice(0, 3).join(' · ') || '已开启筛选';
  }, [profile, profileActive]);

  // 毫秒级全列表资格比对 + 统计
  const evaluatedRows = useMemo(() => {
    return items.map((item) => ({
      item,
      eval: evaluateAnnouncementFit(item, profile),
    }));
  }, [items, profile]);

  const fitCounts = useMemo(() => {
    let precise = 0;
    let qualified = 0;
    let maybe = 0;
    let lowFit = 0;
    let mismatch = 0;
    let unenriched = 0;
    for (const r of evaluatedRows) {
      const t = r.eval.displayTier;
      if (t === 'precise') precise += 1;
      else if (t === 'qualified') qualified += 1;
      else if (t === 'pending') maybe += 1;
      else if (t === 'low_fit') lowFit += 1;
      else if (t === 'mismatch') mismatch += 1;
      if (
        r.item.status !== 'expired' &&
        ((r.item.enrichmentVersion || 0) < 4 || r.item.parseState === 'pending' || r.item.parseState === 'partial')
      ) {
        unenriched += 1;
      }
    }
    return {
      precise,
      qualified,
      match: precise + qualified,
      maybe,
      lowFit,
      mismatch,
      filtered: lowFit + mismatch,
      unenriched,
    };
  }, [evaluatedRows]);

  const { primaryRows, collapsedPendingRows, exportableRows } = useMemo(() => {
    // 收藏与已报名页永远展示全部个人记录，绝不被匹配过滤模式遮挡
    if (!profileActive || tab === 'saved') {
      return { primaryRows: evaluatedRows, collapsedPendingRows: [], exportableRows: evaluatedRows };
    }

    const tierOrder: Record<MatchEvaluation['displayTier'], number> = {
      precise: 0,
      qualified: 1,
      pending: 2,
      unset: 3,
      low_fit: 4,
      mismatch: 5,
    };
    const sortByFit = (a: { item: Announcement; eval: MatchEvaluation }, b: { item: Announcement; eval: MatchEvaluation }) => {
      const ta = tierOrder[a.eval.displayTier] ?? 9;
      const tb = tierOrder[b.eval.displayTier] ?? 9;
      if (ta !== tb) return ta - tb;
      if (a.eval.relevanceScore !== b.eval.relevanceScore) {
        return b.eval.relevanceScore - a.eval.relevanceScore;
      }
      return 0;
    };

    if (fitMode === 'qualified') {
      const directMatches = evaluatedRows
        .filter((r) => r.eval.displayTier === 'precise' || r.eval.displayTier === 'qualified')
        .sort(sortByFit);
      const pendingAll = evaluatedRows
        .filter((r) => r.eval.displayTier === 'pending')
        .sort(sortByFit);
      // 48h 紧急截止或用户已收藏/已报名的待核公告强制置显，绝不因折叠漏报
      const urgentOrSavedPending = pendingAll.filter(
        (r) => r.item.status === 'urgent' || r.item.isBookmarked || r.item.isApplied
      );
      const normalPending = pendingAll.filter(
        (r) => !(r.item.status === 'urgent' || r.item.isBookmarked || r.item.isApplied)
      );
      const primary = [...directMatches, ...urgentOrSavedPending];
      const exportList = showCollapsedPending ? [...primary, ...normalPending] : primary;
      return {
        primaryRows: primary,
        collapsedPendingRows: normalPending,
        exportableRows: exportList,
      };
    }

    let list = evaluatedRows;
    if (fitMode === 'match_only') {
      list = evaluatedRows.filter(
        (r) => r.eval.displayTier === 'precise' || r.eval.displayTier === 'qualified'
      );
    } else if (fitMode === 'mismatch') {
      list = evaluatedRows.filter(
        (r) => r.eval.displayTier === 'mismatch' || r.eval.displayTier === 'low_fit'
      );
    }
    const sorted = [...list].sort(sortByFit);
    return { primaryRows: sorted, collapsedPendingRows: [], exportableRows: sorted };
  }, [evaluatedRows, profileActive, tab, fitMode, showCollapsedPending]);

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedId) || null,
    [items, selectedId]
  );

  const countiesOfSelectedCity = useMemo(() => {
    const found = SHANDONG_REGIONS.find((r) => r.city === city);
    return found ? found.counties : [];
  }, [city]);

  const toggleCategory = (cat: EmploymentCategory) => {
    setSelectedCats((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const handleUpdateState = async (
    id: string,
    patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string }
  ) => {
    await window.radarApi.updateAnnouncementState(id, patch);
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
    const st = await window.radarApi.getStats();
    setStats(st);
  };

  const handleCheckUpdates = async (silentIfLatest = false) => {
    lastAutoCheckAtRef.current = Date.now();
    const res = await window.radarApi.checkAllUpdates();
    setRulesUpdate(res.rulesUpdate);
    setAppUpdate(res.appUpdate);
    if (res.rulesUpdate?.hasUpdate || res.appUpdate?.hasUpdate) {
      dismissedKeyRef.current = '';
      setUpdateModalOpen(true);
    } else if (!silentIfLatest) {
      if (res.rulesError && res.appError) {
        showToast('当前网络暂未连上更新通道，稍后再试或直接拖入规则包文件更新');
      } else {
        showToast(`当前已是最新版本（程序 v${meta.appVersion} / 网址库 v${meta.rulesVersion}）`);
      }
    }
  };

  const handleApplyRulesUpdate = async () => {
    if (!rulesUpdate) return;
    setUpdatingBusy(true);
    try {
      const res = await window.radarApi.applyRulesUpdate(rulesUpdate);
      setRulesUpdate({ ...rulesUpdate, hasUpdate: false, currentVersion: res.version });
      await reloadData();
      showToast(`网址规则库已秒级热更新至 v${res.version}（共 ${res.sourceCount} 个站点）`);
      if (!appUpdate?.hasUpdate) {
        setTimeout(() => {
          setUpdateModalOpen(false);
          setUpdateProgress(null);
        }, 900);
      }
    } catch (e) {
      showToast(`规则更新失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUpdatingBusy(false);
    }
  };

  const handleInstallAppUpdate = async () => {
    if (!appUpdate) return;
    setUpdatingBusy(true);
    try {
      await window.radarApi.installAppUpdate(appUpdate);
    } catch (e) {
      showToast(`软件升级失败：${e instanceof Error ? e.message : String(e)}`);
      setUpdatingBusy(false);
    }
  };

  // 支持直接把亲属群里发来的 .json 规则文件拖进软件窗口秒级导入
  const handleDropFile: React.DragEventHandler<HTMLDivElement> = async (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (!file || !file.name.toLowerCase().endsWith('.json')) return;
    try {
      const text = await file.text();
      const res = await window.radarApi.importLocalRules(text);
      if (!res.canceled) {
        await reloadData();
        showToast(`已通过本地文件热更新规则库至 v${res.version}（共 ${res.sourceCount} 个站点）`);
      }
    } catch (err) {
      showToast(`规则文件导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const hasPendingUpdate = Boolean(rulesUpdate?.hasUpdate || appUpdate?.hasUpdate);

  return (
    <div
      className="h-screen flex flex-col bg-slate-50 overflow-hidden"
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDropFile}
    >
      {/* 顶部导航栏 */}
      <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-700 to-indigo-700 flex items-center justify-center text-white shadow-sm">
              <Radar className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-extrabold text-slate-900 tracking-tight leading-none">
                齐鲁编制雷达
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                全山东 16 市 · 136 区县 · 高校 · 医院 · 央国企在报总汇
              </div>
            </div>
          </div>

          <nav className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
            <button
              onClick={() => setNav('radar')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                nav === 'radar' ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              在报岗位看板
            </button>
            <button
              onClick={() => setNav('wechat')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                nav === 'wechat' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5" />
              公众号查漏卡
            </button>
            <button
              onClick={openMineTab}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                nav === 'mine' ? 'bg-white text-emerald-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
              title={profileActive ? `已启用个人筛选：${profileSummaryText}` : '维护我的学历、职称、专业与报考条件'}
            >
              <UserCheck className="w-3.5 h-3.5" />
              <span>我的</span>
              {profileActive ? (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              ) : (
                <span className="px-1.5 py-0.2 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-bold">
                  待完善
                </span>
              )}
            </button>
            {settings.maintainerMode && (
              <button
                onClick={() => setNav('maintainer')}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                  nav === 'maintainer' ? 'bg-white text-indigo-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                维护者中心
              </button>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          {/* 发现更新醒目提醒按钮 */}
          {hasPendingUpdate ? (
            <button
              onClick={() => setUpdateModalOpen(true)}
              className="px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-900 text-xs font-bold flex items-center gap-1.5 animate-pulse cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-600" />
              {appUpdate?.hasUpdate && appUpdate.stagedReady
                ? `重启升至 v${appUpdate.latestVersion}`
                : '有新版本可更新'}
            </button>
          ) : (
            <button
              onClick={() => void handleCheckUpdates(false)}
              className="px-2.5 py-1.5 rounded-xl hover:bg-slate-100 text-slate-500 text-xs flex items-center gap-1 cursor-pointer"
              title="检查规则库与软件本体是否有更新"
            >
              <Download className="w-3.5 h-3.5" />
              v{meta.appVersion}
            </button>
          )}

          {!crawlProg.running ? (
            <>
              <button
                onClick={() => void window.radarApi.startCrawl({ mode: 'fast' })}
                className="px-3.5 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-700 text-xs font-bold flex items-center gap-1.5 transition cursor-pointer"
                title="20秒极速刷新省级母源与您重点关注的城市"
              >
                <Zap className="w-3.5 h-3.5" />
                极速刷新
              </button>
              <button
                onClick={() => void window.radarApi.startCrawl({ mode: 'full' })}
                className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition cursor-pointer"
                title="扫描全省 290 个官方、区县、高校、医院与国企渠道"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                全山东刷新
              </button>
            </>
          ) : (
            <button
              onClick={() => void window.radarApi.cancelCrawl()}
              className="px-3.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3 h-3 fill-red-600" />
              停止刷新
            </button>
          )}

          <button
            onClick={() => setSettingsOpen(true)}
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-600 transition cursor-pointer"
            title="软件设置与重点城市配置"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 实时刷新进度条 */}
      {crawlProg.running && (
        <div className="shrink-0 bg-blue-600 text-white px-5 py-2 flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span className="font-bold shrink-0">{crawlProg.phaseLabel}</span>
            <span className="text-blue-100 truncate">正在巡检：{crawlProg.currentSourceName || '...'}</span>
          </div>
          <div className="flex items-center gap-4 shrink-0 font-mono">
            <span>
              进度 {crawlProg.completedSources}/{crawlProg.totalSources}
            </span>
            <span>新发现 {crawlProg.newFound} 条</span>
          </div>
        </div>
      )}

      {/* 后台静默拆解岗位表进度条（不挡列表操作） */}
      {!crawlProg.running && enrichProg.running && (
        <div className="shrink-0 bg-emerald-600 text-white px-5 py-1.5 flex items-center justify-between gap-4 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <FileSpreadsheet className="w-3.5 h-3.5 animate-pulse shrink-0" />
            <span className="font-bold shrink-0">后台静默拆解岗位表与门槛中</span>
            <span className="text-emerald-100 truncate">
              正在解析：{enrichProg.currentTitle || '...'}
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="font-mono">
              {enrichProg.completed}/{enrichProg.total} 篇 · 已拆 {enrichProg.parsedPositions} 个岗位
            </span>
            <button
              onClick={() => void window.radarApi.cancelEnrich()}
              className="px-2 py-0.5 rounded bg-emerald-700 hover:bg-emerald-800 text-[11px] font-semibold cursor-pointer"
            >
              暂停
            </button>
          </div>
        </div>
      )}

      {/* 主内容视图 */}
      {nav === 'wechat' ? (
        <div className="flex-1 overflow-y-auto">
          <WechatPanel items={bundle?.wechatDirectory || []} />
        </div>
      ) : nav === 'mine' ? (
        <div className="flex-1 overflow-y-auto">
          <MinePanel
            profile={profile}
            stats={stats}
            matchedCount={fitCounts.match}
            maybeCount={fitCounts.maybe}
            mismatchCount={fitCounts.mismatch}
            initToken={mineInitSeq}
            onSaveProfile={handleSaveProfile}
            onJumpToBoard={(mode) => {
              if (mode === 'saved') {
                setTab('saved');
              } else {
                setTab('active');
                setFitMode(mode);
              }
              setNav('radar');
            }}
          />
        </div>
      ) : nav === 'maintainer' ? (
        <div className="flex-1 overflow-y-auto">
          <MaintainerPanel
            appVersion={meta.appVersion}
            bundle={bundle}
            healthList={healthList}
            onTestSingle={(sid) => void window.radarApi.startCrawl({ mode: 'single', singleSourceId: sid })}
            onUpsertSource={async (src: SourceConfig) => {
              const updated = await window.radarApi.upsertSource(src);
              setBundle(updated);
              await reloadData();
            }}
            onDeleteSource={async (sid: string) => {
              const updated = await window.radarApi.deleteSource(sid);
              setBundle(updated);
              await reloadData();
            }}
            onExportLocal={async () => {
              const res = await window.radarApi.exportLocalRules();
              if (!res.canceled) showToast('已导出本地规则包，可直接发到微信群供亲属拖入导入');
            }}
            onImportLocal={async () => {
              const res = await window.radarApi.importLocalRules();
              if (!res.canceled) {
                await reloadData();
                showToast(`已导入规则库 v${res.version}（共 ${res.sourceCount} 个站点）`);
              }
            }}
            onPublishRules={async (opts) => {
              const res = await window.radarApi.publishRulesUpdate(opts);
              await reloadData();
              showToast(
                res.rolloutAll
                  ? `规则热更新 v${res.version} 已全量推送给所有设备！`
                  : `规则灰度版 v${res.version} 已发布（仅维护者设备可见）`
              );
            }}
            onPublishApp={async (opts) => {
              const res = await window.radarApi.publishAppUpdate(opts);
              await reloadData();
              showToast(
                res.rolloutAll
                  ? `软件新版 v${res.version} 已全量推送给所有设备！`
                  : `软件灰度版 v${res.version} 已发布（仅维护者设备可见）`
              );
            }}
          />
        </div>
      ) : (
        <div className="flex-1 flex min-h-0">
          {/* 左侧主区域：指标卡 + 筛选 + 公告列表 */}
          <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
            {/* 顶部 4 格统计卡片 */}
            <div className="px-5 pt-4 pb-3 grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
              <button
                onClick={() => setTab('active')}
                className="text-left rounded-xl bg-white border border-slate-200 hover:border-blue-300 px-4 py-3 transition cursor-pointer"
              >
                <div className="text-xs text-slate-500">当前在报总计</div>
                <div className="text-2xl font-extrabold text-blue-700 mt-0.5">
                  {stats?.totalActive ?? 0}
                  <span className="text-xs font-normal text-slate-400 ml-1">条</span>
                </div>
              </button>
              <button
                onClick={() => setTab('urgent')}
                className="text-left rounded-xl bg-white border border-slate-200 hover:border-red-300 px-4 py-3 transition cursor-pointer"
              >
                <div className="text-xs text-slate-500">48 小时内紧急截止</div>
                <div className="text-2xl font-extrabold text-red-600 mt-0.5">
                  {stats?.urgentCount ?? 0}
                  <span className="text-xs font-normal text-slate-400 ml-1">条</span>
                </div>
              </button>
              <button
                onClick={() => setTab('upcoming')}
                className="text-left rounded-xl bg-white border border-slate-200 hover:border-indigo-300 px-4 py-3 transition cursor-pointer"
              >
                <div className="text-xs text-slate-500">即将开始报名</div>
                <div className="text-2xl font-extrabold text-indigo-600 mt-0.5">
                  {stats?.upcomingCount ?? 0}
                  <span className="text-xs font-normal text-slate-400 ml-1">条</span>
                </div>
              </button>
              <button
                onClick={() => setTab('saved')}
                className="text-left rounded-xl bg-white border border-slate-200 hover:border-emerald-300 px-4 py-3 transition cursor-pointer"
              >
                <div className="text-xs text-slate-500">我的收藏 / 已报名</div>
                <div className="text-2xl font-extrabold text-emerald-600 mt-0.5">
                  {stats?.bookmarkedCount ?? 0}
                  <span className="text-xs font-normal text-slate-400 mx-1">/</span>
                  {stats?.appliedCount ?? 0}
                </div>
              </button>
            </div>

            {/* 筛选控制面板 */}
            <div className="px-5 pb-3 space-y-2.5 shrink-0">
              {/* 状态页签 + 搜索 + 导出 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ['active', '全部在报'],
                      ['urgent', '48h紧急'],
                      ['upcoming', '即将开报'],
                      ['rolling', '长期/招满即止'],
                      ['needs_verify', '时间待核实'],
                      ['saved', '收藏与已报名'],
                      ['expired', '已截止归档'],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      onClick={() => setTab(k)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        tab === k
                          ? 'bg-slate-900 text-white'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="搜单位、岗位、专业关键词..."
                      className="w-52 pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as NonNullable<AnnouncementFilter['sortBy']>)}
                    className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                  >
                    <option value="urgency">按截止紧迫度</option>
                    <option value="newest">按最新发布时间</option>
                    <option value="headcount">按招录人数最多</option>
                  </select>
                  <button
                    onClick={async () => {
                      const ids = exportableRows.map((r) => r.item.id);
                      const res = await window.radarApi.exportExcel(
                        currentFilter,
                        profileActive && (fitMode === 'qualified' || fitMode === 'match_only'),
                        ids
                      );
                      if (!res.canceled) {
                        showToast(`已导出当前视图的 ${res.count} 条岗位（含匹配结论与明细表）到 Excel`);
                      }
                    }}
                    className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium flex items-center gap-1 cursor-pointer"
                    title="导出当前筛选结果为 Excel 表格（自动带适配结论与匹配岗位明细工作表）"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                    导出表格
                  </button>
                </div>
              </div>

              {/* 地区行：省直 + 16 地市 + 下辖区县 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400 mr-1 flex items-center gap-0.5">
                  <MapPin className="w-3 h-3" />
                  地区
                </span>
                <button
                  onClick={() => {
                    setCity('');
                    setCounty('');
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer ${
                    city === ''
                      ? 'bg-blue-600 text-white font-semibold'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  全山东
                </button>
                {ALL_CITIES.map((c) => (
                  <button
                    key={c}
                    onClick={() => {
                      setCity(c);
                      setCounty('');
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs transition cursor-pointer ${
                      city === c
                        ? 'bg-blue-600 text-white font-semibold'
                        : settings.favoriteCities.includes(c)
                        ? 'bg-blue-50/80 border border-blue-200 text-blue-800 hover:bg-blue-100'
                        : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>

              {/* 若选中某个地市，展开该市下属全部区县快速筛选 */}
              {countiesOfSelectedCity.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pl-12">
                  <button
                    onClick={() => setCounty('')}
                    className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                      county === '' ? 'bg-slate-800 text-white' : 'bg-slate-200/70 text-slate-600 hover:bg-slate-300/60'
                    }`}
                  >
                    {city}全部区县
                  </button>
                  {countiesOfSelectedCity.map((ct) => (
                    <button
                      key={ct}
                      onClick={() => setCounty(ct)}
                      className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                        county === ct ? 'bg-slate-800 text-white' : 'bg-slate-200/70 text-slate-600 hover:bg-slate-300/60'
                      }`}
                    >
                      {ct}
                    </button>
                  ))}
                </div>
              )}

              {/* 7 类编制性质快捷多选开关 */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400 mr-1">编制分类</span>
                {(Object.keys(CATEGORY_META) as EmploymentCategory[]).map((cat) => {
                  const meta = CATEGORY_META[cat];
                  const active = selectedCats.includes(cat);
                  return (
                    <button
                      key={cat}
                      onClick={() => toggleCategory(cat)}
                      title={meta.desc}
                      className="px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer"
                      style={
                        active
                          ? { backgroundColor: meta.color, color: '#fff', borderColor: meta.color }
                          : { backgroundColor: '#fff', color: meta.color, borderColor: `${meta.color}44` }
                      }
                    >
                      {meta.label}
                    </button>
                  );
                })}
                {selectedCats.length > 0 && (
                  <button
                    onClick={() => setSelectedCats([])}
                    className="text-xs text-slate-400 hover:text-slate-700 ml-1 cursor-pointer"
                  >
                    清空分类
                  </button>
                )}
              </div>

              {/* 个人资格红绿灯筛选条 */}
              {profileActive ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-emerald-50/70 border border-emerald-200/80 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-bold text-emerald-900 flex items-center gap-1 mr-1">
                      <Filter className="w-3 h-3 text-emerald-600" />
                      按我的条件筛：
                    </span>
                    <button
                      onClick={() => setFitMode('qualified')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        fitMode === 'qualified'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'bg-white border border-emerald-200 text-emerald-800 hover:bg-emerald-100/60'
                      }`}
                    >
                      精选推荐（{fitCounts.match}{fitCounts.maybe > 0 ? ` · 待核${fitCounts.maybe}` : ''}）
                    </button>
                    <button
                      onClick={() => setFitMode('match_only')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        fitMode === 'match_only'
                          ? 'bg-emerald-700 text-white shadow-xs'
                          : 'bg-white border border-emerald-200 text-emerald-800 hover:bg-emerald-100/60'
                      }`}
                    >
                      只看明确可报（{fitCounts.match}）
                    </button>
                    {fitCounts.filtered > 0 && (
                      <button
                        onClick={() =>
                          setFitMode(fitMode === 'mismatch' ? 'qualified' : 'mismatch')
                        }
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer ${
                          fitMode === 'mismatch'
                            ? 'bg-rose-600 text-white shadow-xs'
                            : 'bg-white border border-rose-200 text-rose-700 hover:bg-rose-50'
                        }`}
                        title="点击核查被自动过滤或归为低相关的公告具体原因，100% 透明防误杀"
                      >
                        已过滤/低相关 {fitCounts.filtered} 条 · {fitMode === 'mismatch' ? '返回精选列表' : '点此复查'}
                      </button>
                    )}
                    <button
                      onClick={() => setFitMode('all')}
                      className={`px-2 py-1 rounded-lg text-xs transition cursor-pointer ${
                        fitMode === 'all'
                          ? 'bg-slate-800 text-white font-semibold'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      全部（{evaluatedRows.length}）
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    {fitCounts.unenriched > 0 && !enrichProg.running && !crawlProg.running && (
                      <button
                        onClick={() => void window.radarApi.startEnrich(150)}
                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                        title="给本地已有但尚未解析的在报公告自动抓门槛与拆 Excel/Word/PDF 岗位表"
                      >
                        <FileSpreadsheet className="w-3 h-3" />
                        补拆剩余 {fitCounts.unenriched} 条岗位表
                      </button>
                    )}
                    <button
                      onClick={openMineTab}
                      className="text-[11px] text-emerald-800 underline hover:text-emerald-950 cursor-pointer"
                    >
                      去「我的」修改条件
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-indigo-50/70 border border-indigo-200/80 px-3.5 py-2 text-xs">
                  <div className="text-indigo-900 flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>
                      <strong>不点进官网就能看出合不合格：</strong>
                      去顶部「我的」填好学历、职称、专业和年龄，软件会自动拆解岗位表附件并帮你筛掉不合条件的公告。
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {fitCounts.unenriched > 0 && !enrichProg.running && !crawlProg.running && (
                      <button
                        onClick={() => void window.radarApi.startEnrich(150)}
                        className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 border border-indigo-200 text-indigo-700 text-[11px] font-semibold cursor-pointer"
                      >
                        先补全 {fitCounts.unenriched} 条门槛标签
                      </button>
                    )}
                    <button
                      onClick={openMineTab}
                      className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                    >
                      去「我的」填写条件
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 公告列表（主列表直接展示精准对口 + 正规通岗，信息待核默认折叠收底） */}
            <div className="flex-1 overflow-y-auto px-5 pb-5 space-y-2.5">
              {primaryRows.length === 0 && collapsedPendingRows.length === 0 ? (
                <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center bg-white rounded-2xl border border-dashed border-slate-300 p-8 space-y-3">
                  <Radar className="w-10 h-10 text-blue-400" />
                  <div className="text-sm font-bold text-slate-800">
                    {stats && stats.totalActive + stats.expiredCount === 0
                      ? '还没有拉取最新公告，点一下右上角「极速刷新」或「全山东刷新」立刻开始！'
                      : profileActive && evaluatedRows.length > 0
                      ? '当前视图下没有符合这一档的公告'
                      : '当前筛选条件下暂无符合条件的公告'}
                  </div>
                  <p className="text-xs text-slate-500 max-w-md leading-relaxed">
                    {profileActive && evaluatedRows.length > 0
                      ? `当前地区和分类共有 ${evaluatedRows.length} 条公告（精准/通岗 ${fitCounts.match} 条 · 信息待核 ${fitCounts.maybe} 条 · 已过滤/低相关 ${fitCounts.filtered} 条），你可以切换上方档位或调整个人条件查看。`
                      : `软件已内置全山东 ${bundle?.sources.length || 290} 个官方、区县、高校、三甲医院与国企招聘源，点击刷新后会自动剔除过期和考后公示，只把现在还能报名的岗位排在最前面。`}
                  </p>
                  {profileActive && evaluatedRows.length > 0 ? (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setFitMode('all')}
                        className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
                      >
                        显示全部 {evaluatedRows.length} 条公告
                      </button>
                      <button
                        onClick={openMineTab}
                        className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer"
                      >
                        去「我的」修改条件
                      </button>
                    </div>
                  ) : (
                    !crawlProg.running && (
                      <button
                        onClick={() => void window.radarApi.startCrawl({ mode: 'fast' })}
                        className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Zap className="w-4 h-4" />
                        立即极速刷新最新在报岗位
                      </button>
                    )
                  )}
                </div>
              ) : (
                <>
                  {primaryRows.length === 0 && collapsedPendingRows.length > 0 && (
                    <div className="rounded-xl bg-amber-50/70 border border-amber-200 px-4 py-3 text-xs text-amber-900 flex items-center justify-between gap-2">
                      <span>
                        当前筛选下暂无实锤专业对口岗位，下方还有 <strong>{collapsedPendingRows.length} 条</strong> 正规单位公告因缺专业明细或附件为扫描件归在「信息待核」中。
                      </span>
                      <button
                        onClick={() => setShowCollapsedPending(true)}
                        className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold shrink-0 cursor-pointer"
                      >
                        立即展开查看
                      </button>
                    </div>
                  )}

                  {primaryRows.map(({ item, eval: ev }) => {
                    const stMeta = STATUS_META[item.status] || STATUS_META.open;
                    const selected = item.id === selectedId;
                    const posCount = item.positions?.length || 0;
                    const posAttCount = (item.attachments || []).filter((a) => a.isPositionTable).length;
                    const badges = item.requirements?.cardBadges || [];
                    return (
                      <div
                        key={item.id}
                        onClick={() => {
                          setSelectedId(item.id);
                          if (!item.isRead) {
                            void handleUpdateState(item.id, { isRead: true });
                          }
                        }}
                        className={`rounded-xl bg-white border p-4 transition cursor-pointer ${
                          selected
                            ? 'border-blue-500 ring-2 ring-blue-500/15 shadow-sm'
                            : profileActive && ev.displayTier === 'precise'
                            ? 'border-emerald-300 hover:border-emerald-400 hover:shadow-xs'
                            : profileActive && ev.displayTier === 'qualified'
                            ? 'border-blue-200 hover:border-blue-300 hover:shadow-xs'
                            : 'border-slate-200 hover:border-blue-300 hover:shadow-xs'
                        } ${item.isRead ? 'opacity-90' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {profileActive && ev.displayTier === 'precise' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[11px] font-bold">
                                  <CheckCircle2 className="w-3 h-3" />
                                  精准对口 · {ev.headline}
                                </span>
                              )}
                              {profileActive && ev.displayTier === 'qualified' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-600 text-white text-[11px] font-bold">
                                  <CheckCircle2 className="w-3 h-3" />
                                  符合条件 · {ev.headline}
                                </span>
                              )}
                              {profileActive && ev.displayTier === 'pending' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold">
                                  <AlertCircle className="w-3 h-3 text-amber-600" />
                                  信息待核 · {ev.headline}
                                </span>
                              )}
                              {profileActive && ev.displayTier === 'low_fit' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-200 text-slate-800 border border-slate-300 text-[11px] font-bold">
                                  <AlertTriangle className="w-3 h-3 text-slate-600" />
                                  层级/经验低相关 · {ev.headline}
                                </span>
                              )}
                              {profileActive && ev.displayTier === 'mismatch' && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 border border-rose-200 text-[11px] font-bold">
                                  <XCircle className="w-3 h-3 text-rose-600" />
                                  不符合 · {ev.headline}
                                </span>
                              )}

                              <span
                                className="px-2 py-0.5 rounded-md text-[11px] font-bold border"
                                style={{
                                  color: stMeta.color,
                                  backgroundColor: stMeta.bg,
                                  borderColor: stMeta.border,
                                }}
                              >
                                {formatCountdownText(item)}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold">
                                {item.city}
                                {item.county ? `·${item.county}` : ''}
                              </span>
                              {item.categories.map((c) => {
                                const cm = CATEGORY_META[c];
                                if (!cm) return null;
                                return (
                                  <span
                                    key={c}
                                    className="px-2 py-0.5 rounded-md text-[11px] font-semibold"
                                    style={{ color: cm.color, backgroundColor: cm.bg }}
                                  >
                                    {cm.shortLabel}
                                  </span>
                                );
                              })}
                              {item.isExtended && (
                                <span className="px-1.5 py-0.5 rounded-md bg-purple-100 text-purple-800 text-[11px] font-bold">
                                  已延期
                                </span>
                              )}
                              {item.isApplied && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                                  <CheckCircle2 className="w-3 h-3" />
                                  已报名
                                </span>
                              )}
                            </div>

                            <h4 className="text-sm font-bold text-slate-900 leading-snug line-clamp-2">
                              {item.title}
                            </h4>

                            {(badges.length > 0 || posCount > 0 || posAttCount > 0) && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {badges.map((b, bi) => (
                                  <span
                                    key={bi}
                                    className="px-2 py-0.5 rounded-md bg-slate-100/90 border border-slate-200/80 text-slate-700 text-[11px] font-medium"
                                  >
                                    {b}
                                  </span>
                                ))}
                                {posCount > 0 ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-semibold">
                                    <FileSpreadsheet className="w-3 h-3" />
                                    已拆岗位表（{posCount}岗）
                                  </span>
                                ) : posAttCount > 0 ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 text-[11px]">
                                    <Paperclip className="w-3 h-3" />
                                    含岗位表附件
                                  </span>
                                ) : null}
                              </div>
                            )}

                            <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span>{item.organization}</span>
                              {item.headcount && (
                                <span className="text-blue-700 font-semibold">招 {item.headcount} 人</span>
                              )}
                              <span>
                                截止：{item.regEndAt || (item.status === 'rolling' ? '长期/招满即止' : '点原文确认')}
                              </span>
                              <span className="text-slate-400">
                                来源：{LAYER_LABELS[item.sourceLayer] || item.sourceLayer} · {item.publishDate}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                            <button
                              onClick={() => void handleUpdateState(item.id, { isBookmarked: !item.isBookmarked })}
                              className="p-2 rounded-lg hover:bg-amber-50 text-slate-400 hover:text-amber-500 transition cursor-pointer"
                              title={item.isBookmarked ? '取消收藏' : '收藏'}
                            >
                              <Bookmark
                                className={`w-4 h-4 ${item.isBookmarked ? 'fill-amber-400 text-amber-500' : ''}`}
                              />
                            </button>
                            <button
                              onClick={() => void window.radarApi.openExternal(item.url)}
                              className="p-2 rounded-lg hover:bg-blue-50 text-slate-400 hover:text-blue-600 transition cursor-pointer"
                              title="直接打开官方原文"
                            >
                              <ExternalLink className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}

                  {/* 底部折叠收拢区：正规单位但缺专业明细或附件为扫描件的「信息待核」公告 */}
                  {collapsedPendingRows.length > 0 && (
                    <div className="pt-2 space-y-2.5">
                      <button
                        type="button"
                        onClick={() => setShowCollapsedPending((v) => !v)}
                        className="w-full rounded-xl bg-amber-50/80 hover:bg-amber-100/70 border border-amber-200 px-4 py-3 flex items-center justify-between text-xs text-amber-950 transition cursor-pointer"
                      >
                        <div className="flex items-center gap-2 text-left">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                          <span>
                            <strong>信息待核（{collapsedPendingRows.length} 条）</strong>：正规单位且未发现硬伤，但官网未写明具体专业或岗位表为扫描件（默认收起防刷屏）
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 font-bold text-amber-800 shrink-0 ml-2">
                          {showCollapsedPending ? '收起' : '展开查看'}
                          {showCollapsedPending ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </span>
                      </button>

                      {showCollapsedPending &&
                        collapsedPendingRows.map(({ item, eval: ev }) => {
                          const stMeta = STATUS_META[item.status] || STATUS_META.open;
                          const selected = item.id === selectedId;
                          const posCount = item.positions?.length || 0;
                          const posAttCount = (item.attachments || []).filter((a) => a.isPositionTable).length;
                          const badges = item.requirements?.cardBadges || [];
                          return (
                            <div
                              key={item.id}
                              onClick={() => {
                                setSelectedId(item.id);
                                if (!item.isRead) {
                                  void handleUpdateState(item.id, { isRead: true });
                                }
                              }}
                              className={`rounded-xl bg-white border p-4 transition cursor-pointer ${
                                selected
                                  ? 'border-blue-500 ring-2 ring-blue-500/15 shadow-sm'
                                  : 'border-amber-200/80 hover:border-amber-300 hover:shadow-xs'
                              } ${item.isRead ? 'opacity-90' : ''}`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold">
                                      <AlertCircle className="w-3 h-3 text-amber-600" />
                                      信息待核 · {ev.headline}
                                    </span>
                                    <span
                                      className="px-2 py-0.5 rounded-md text-[11px] font-bold border"
                                      style={{
                                        color: stMeta.color,
                                        backgroundColor: stMeta.bg,
                                        borderColor: stMeta.border,
                                      }}
                                    >
                                      {formatCountdownText(item)}
                                    </span>
                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold">
                                      {item.city}
                                      {item.county ? `·${item.county}` : ''}
                                    </span>
                                    {item.categories.map((c) => {
                                      const cm = CATEGORY_META[c];
                                      if (!cm) return null;
                                      return (
                                        <span
                                          key={c}
                                          className="px-2 py-0.5 rounded-md text-[11px] font-semibold"
                                          style={{ color: cm.color, backgroundColor: cm.bg }}
                                        >
                                          {cm.shortLabel}
                                        </span>
                                      );
                                    })}
                                  </div>
                                  <h4 className="text-sm font-bold text-slate-900 leading-snug line-clamp-2">
                                    {item.title}
                                  </h4>
                                  {(badges.length > 0 || posCount > 0 || posAttCount > 0) && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      {badges.map((b, bi) => (
                                        <span
                                          key={bi}
                                          className="px-2 py-0.5 rounded-md bg-slate-100/90 border border-slate-200/80 text-slate-700 text-[11px] font-medium"
                                        >
                                          {b}
                                        </span>
                                      ))}
                                      {posCount > 0 ? (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-700 text-[11px] font-semibold">
                                          <FileSpreadsheet className="w-3 h-3" />
                                          已拆岗位表（{posCount}岗）
                                        </span>
                                      ) : posAttCount > 0 ? (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 text-[11px]">
                                          <Paperclip className="w-3 h-3" />
                                          含岗位表附件
                                        </span>
                                      ) : null}
                                    </div>
                                  )}
                                  <div className="text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <span>{item.organization}</span>
                                    <span>
                                      截止：{item.regEndAt || (item.status === 'rolling' ? '长期/招满即止' : '点原文确认')}
                                    </span>
                                    <span className="text-slate-400">
                                      来源：{LAYER_LABELS[item.sourceLayer] || item.sourceLayer} · {item.publishDate}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                                  <button
                                    onClick={() => void handleUpdateState(item.id, { isBookmarked: !item.isBookmarked })}
                                    className="p-2 rounded-lg hover:bg-amber-50 text-slate-400 hover:text-amber-500 transition cursor-pointer"
                                    title={item.isBookmarked ? '取消收藏' : '收藏'}
                                  >
                                    <Bookmark
                                      className={`w-4 h-4 ${item.isBookmarked ? 'fill-amber-400 text-amber-500' : ''}`}
                                    />
                                  </button>
                                  <button
                                    onClick={() => void window.radarApi.openExternal(item.url)}
                                    className="p-2 rounded-lg hover:bg-blue-50 text-slate-400 hover:text-blue-600 transition cursor-pointer"
                                    title="直接打开官方原文"
                                  >
                                    <ExternalLink className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </>
              )}
            </div>
          </main>

          {/* 右侧详情与笔记抽屉 */}
          <DetailDrawer
            item={selectedItem}
            profile={profile}
            aiConfigured={Boolean(settings.aiEnabled && settings.aiApiKey?.trim())}
            onClose={() => setSelectedId(null)}
            onUpdateState={(id, patch) => void handleUpdateState(id, patch)}
            onOpenExternal={(u) => void window.radarApi.openExternal(u)}
            onOpenProfileModal={openMineTab}
            onEnrichSingle={async (id) => {
              const updated = await window.radarApi.enrichSingle(id);
              await reloadData();
              const count = updated?.positions?.length || 0;
              if (updated?.parseState === 'failed') {
                showToast('重抓官网暂未成功，已保留原有缓存，可点原文查看');
              } else if (updated?.parseState === 'partial') {
                showToast(`已拆出 ${count} 个岗位（部分附件暂无法自动拆表，请结合原附件核对）`);
              } else {
                showToast(
                  count > 0
                    ? `解析完成！已从该公告拆出 ${count} 个细分岗位`
                    : '已重新核对公告正文门槛与附件清单'
                );
              }
            }}
            onReviewWithAI={async (id) => {
              const rev = await window.radarApi.reviewWithAI(id);
              await reloadData();
              showToast(`AI 复核完成：${rev.summary}`);
              return rev;
            }}
          />
        </div>
      )}

      {/* 首次进入软件的引导填写弹窗（后续维护统一在顶部「我的」页面） */}
      <ProfileModal
        open={onboardingOpen}
        isFirstTime={true}
        profile={profile}
        onSkipOrClose={() => void markOnboardingDone()}
        onSave={handleSaveProfile}
      />
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        appVersion={meta.appVersion}
        rulesVersion={meta.rulesVersion}
        onClose={() => setSettingsOpen(false)}
        onSave={async (patch) => {
          const saved = await window.radarApi.saveSettings(patch);
          setSettings(saved);
          showToast('设置已保存生效');
        }}
        onCheckUpdateNow={() => handleCheckUpdates(false)}
      />

      <UpdateModal
        open={updateModalOpen}
        rulesUpdate={rulesUpdate}
        appUpdate={appUpdate}
        progress={updateProgress}
        busy={updatingBusy}
        onClose={() => {
          dismissedKeyRef.current = appUpdate?.hasUpdate
            ? `app:${appUpdate.latestVersion}`
            : `rules:${rulesUpdate?.hasUpdate ? rulesUpdate.latestVersion : ''}`;
          setUpdateModalOpen(false);
          setUpdateProgress(null);
        }}
        onApplyRules={() => void handleApplyRulesUpdate()}
        onInstallApp={() => void handleInstallAppUpdate()}
      />

      {/* 轻提示 Toast */}
      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-medium shadow-xl">
          {toast}
        </div>
      )}
    </div>
  );
}
