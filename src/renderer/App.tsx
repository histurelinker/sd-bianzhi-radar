import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bookmark,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  MapPin,
  MessageCircle,
  Radar,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import {
  Announcement,
  AnnouncementFilter,
  AppSettings,
  AppUpdateInfo,
  CrawlProgress,
  DashboardStats,
  EmploymentCategory,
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
import { DetailDrawer, formatCountdownText } from './components/DetailDrawer';
import { MaintainerPanel } from './components/MaintainerPanel';
import { SettingsModal } from './components/SettingsModal';
import { UpdateModal } from './components/UpdateModal';
import { WechatPanel } from './components/WechatPanel';

type NavView = 'radar' | 'wechat' | 'maintainer';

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
};

export default function App() {
  const [nav, setNav] = useState<NavView>('radar');
  const [meta, setMeta] = useState({ appVersion: '1.0.0', rulesVersion: '2026.12.14.1' });
  const [settings, setSettings] = useState<AppSettings>(INITIAL_SETTINGS);
  const [bundle, setBundle] = useState<RulesBundle | null>(null);
  const [healthList, setHealthList] = useState<SourceHealth[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [items, setItems] = useState<Announcement[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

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
    const [m, st, list, b, h, s] = await Promise.all([
      window.radarApi.getMeta(),
      window.radarApi.getStats(),
      window.radarApi.queryAnnouncements(currentFilter),
      window.radarApi.getRulesBundle(),
      window.radarApi.getSourceHealth(),
      window.radarApi.getSettings(),
    ]);
    setMeta({ appVersion: m.appVersion, rulesVersion: m.rulesVersion });
    setStats(st);
    setItems(list);
    setBundle(b);
    setHealthList(h);
    setSettings(s);
  }, [currentFilter]);

  useEffect(() => {
    void reloadData();
  }, [reloadData]);

  useEffect(() => {
    const off1 = window.radarApi.onCrawlProgress((p) => setCrawlProg(p));
    const off2 = window.radarApi.onDataUpdated(() => {
      void reloadData();
    });
    const off3 = window.radarApi.onUpdateAvailable(({ rulesUpdate: ru, appUpdate: au }) => {
      if (ru) setRulesUpdate(ru);
      if (au) setAppUpdate(au);
      if (ru?.hasUpdate || au?.hasUpdate) {
        setUpdateModalOpen(true);
      }
    });
    const off4 = window.radarApi.onUpdateProgress((p) => setUpdateProgress(p));
    return () => {
      off1();
      off2();
      off3();
      off4();
    };
  }, [reloadData]);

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
    const res = await window.radarApi.checkAllUpdates();
    setRulesUpdate(res.rulesUpdate);
    setAppUpdate(res.appUpdate);
    if (res.rulesUpdate?.hasUpdate || res.appUpdate?.hasUpdate) {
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
              有新版本可更新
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

      {/* 主内容视图 */}
      {nav === 'wechat' ? (
        <div className="flex-1 overflow-y-auto">
          <WechatPanel items={bundle?.wechatDirectory || []} />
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
                      const res = await window.radarApi.exportExcel(currentFilter);
                      if (!res.canceled) showToast(`已导出 ${res.count} 条岗位到 Excel 表格`);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-medium flex items-center gap-1 cursor-pointer"
                    title="导出当前筛选结果为 Excel 表格"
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
            </div>

            {/* 公告列表 */}
            <div className="flex-1 overflow-y-auto px-5 pb-5 space-y-2.5">
              {items.length === 0 ? (
                <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center bg-white rounded-2xl border border-dashed border-slate-300 p-8 space-y-3">
                  <Radar className="w-10 h-10 text-blue-400" />
                  <div className="text-sm font-bold text-slate-800">
                    {stats && stats.totalActive + stats.expiredCount === 0
                      ? '还没有拉取最新公告，点一下右上角「极速刷新」或「全山东刷新」立刻开始！'
                      : '当前筛选条件下暂无符合条件的公告'}
                  </div>
                  <p className="text-xs text-slate-500 max-w-md leading-relaxed">
                    软件已内置全山东 {bundle?.sources.length || 290} 个官方、区县、高校、三甲医院与国企招聘源，点击刷新后会自动剔除过期和考后公示，只把现在还能报名的岗位排在最前面。
                  </p>
                  {!crawlProg.running && (
                    <button
                      onClick={() => void window.radarApi.startCrawl({ mode: 'fast' })}
                      className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Zap className="w-4 h-4" />
                      立即极速刷新最新在报岗位
                    </button>
                  )}
                </div>
              ) : (
                items.map((item) => {
                  const stMeta = STATUS_META[item.status] || STATUS_META.open;
                  const selected = item.id === selectedId;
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
                          : 'border-slate-200 hover:border-blue-300 hover:shadow-xs'
                      } ${item.isRead ? 'opacity-85' : ''}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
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
                })
              )}
            </div>
          </main>

          {/* 右侧详情与笔记抽屉 */}
          <DetailDrawer
            item={selectedItem}
            onClose={() => setSelectedId(null)}
            onUpdateState={(id, patch) => void handleUpdateState(id, patch)}
            onOpenExternal={(u) => void window.radarApi.openExternal(u)}
          />
        </div>
      )}

      {/* 弹窗层 */}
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
