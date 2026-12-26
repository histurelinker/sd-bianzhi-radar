import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Download,
  Edit3,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CmsAdapterType,
  PublishAppOptions,
  PublishRulesOptions,
  RulesBundle,
  SourceConfig,
  SourceHealth,
  SourceLayer,
} from '@shared/types';
import { ALL_CITIES, LAYER_LABELS } from '@shared/shandong-regions';
import { PageHeader } from './ui/PageHeader';
import { SelectMenu } from './ui/SelectMenu';
import { Switch } from './ui/Switch';

interface Props {
  appVersion: string;
  bundle: RulesBundle | null;
  healthList: SourceHealth[];
  onTestSingle: (sourceId: string) => void | Promise<void>;
  onUpsertSource: (src: SourceConfig) => Promise<void>;
  onDeleteSource: (sourceId: string) => Promise<void>;
  onExportLocal: () => Promise<void>;
  onImportLocal: () => Promise<void>;
  onPublishRules: (opts: PublishRulesOptions) => Promise<void>;
  onPublishApp: (opts: PublishAppOptions) => Promise<void>;
}

const EMPTY_FORM: SourceConfig = {
  id: '',
  name: '',
  layer: 'city',
  city: '济南',
  county: '',
  url: 'https://',
  adapter: 'auto',
  enabled: true,
  priority: 2,
};

function suggestNextPatch(ver: string): string {
  const parts = ver.replace(/^v/i, '').split('.').map((n) => Number(n) || 0);
  if (parts.length < 3) return '2.1.1';
  return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

export const MaintainerPanel: React.FC<Props> = ({
  appVersion,
  bundle,
  healthList,
  onTestSingle,
  onUpsertSource,
  onDeleteSource,
  onExportLocal,
  onImportLocal,
  onPublishRules,
  onPublishApp,
}) => {
  const [layerFilter, setLayerFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [sortBy, setSortBy] = useState<'default' | 'error_first' | 'latency_desc' | 'found_desc' | 'failures_desc'>('default');
  const [onlySlow, setOnlySlow] = useState(false);
  const [kw, setKw] = useState('');
  const [editing, setEditing] = useState<SourceConfig | null>(null);

  const [changelog, setChangelog] = useState('');
  const [rulesRolloutAll, setRulesRolloutAll] = useState(true);
  const [rulesForce, setRulesForce] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const [nextAppVersion, setNextAppVersion] = useState(() => suggestNextPatch(appVersion));
  const versionDirtyRef = useRef(false);
  const [appChangelog, setAppChangelog] = useState('');
  const [appRolloutAll, setAppRolloutAll] = useState(true);
  const [appForce, setAppForce] = useState(false);
  const [includeFullInstaller, setIncludeFullInstaller] = useState(false);
  const [publishingApp, setPublishingApp] = useState(false);
  const [retestingFailed, setRetestingFailed] = useState(false);

  useEffect(() => {
    if (!versionDirtyRef.current) {
      setNextAppVersion(suggestNextPatch(appVersion));
    }
  }, [appVersion]);

  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-popover-open="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        setEditing(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [editing]);

  const [notice, setNotice] = useState('');

  const healthMap = useMemo(() => {
    const m = new Map<string, SourceHealth>();
    for (const h of healthList) m.set(h.sourceId, h);
    return m;
  }, [healthList]);

  const sources = bundle?.sources || [];

  const summary = useMemo(() => {
    let ok = 0;
    let warn = 0;
    let err = 0;
    let enabledErr = 0;
    let idle = 0;
    let slowCount = 0;
    let errTimeout = 0;
    let errHttp = 0;
    let errNetwork = 0;
    for (const s of sources) {
      const h = healthMap.get(s.id);
      const st = h?.status || 'idle';
      if ((h?.latencyMs || 0) >= 3000) slowCount++;
      if (st === 'ok') ok++;
      else if (st === 'warn') warn++;
      else if (st === 'error') {
        err++;
        if (s.enabled) enabledErr++;
        const msg = (h?.errorMessage || '').toLowerCase();
        if (/超时|timeout|aborted/.test(msg)) errTimeout++;
        else if (/http\s*[45]\d\d/.test(msg)) errHttp++;
        else errNetwork++;
      } else idle++;
    }
    return { ok, warn, err, enabledErr, idle, slowCount, errTimeout, errHttp, errNetwork };
  }, [sources, healthMap]);

  const filtered = useMemo(() => {
    const base = sources.filter((s) => {
      if (layerFilter && s.layer !== layerFilter) return false;
      const h = healthMap.get(s.id);
      const st = h?.status || 'idle';
      if (statusFilter && st !== statusFilter) return false;
      if (onlySlow && (h?.latencyMs || 0) < 3000) return false;
      if (kw.trim()) {
        const q = kw.trim().toLowerCase();
        return (
          s.name.toLowerCase().includes(q) ||
          s.city.toLowerCase().includes(q) ||
          (s.county || '').toLowerCase().includes(q) ||
          s.url.toLowerCase().includes(q)
        );
      }
      return true;
    });
    if (sortBy === 'default') return base;
    const statusRank: Record<string, number> = { error: 0, warn: 1, idle: 2, ok: 3 };
    return [...base].sort((a, b) => {
      const ha = healthMap.get(a.id);
      const hb = healthMap.get(b.id);
      if (sortBy === 'error_first') {
        const ra = statusRank[ha?.status || 'idle'] ?? 2;
        const rb = statusRank[hb?.status || 'idle'] ?? 2;
        if (ra !== rb) return ra - rb;
        return (hb?.consecutiveFailures || 0) - (ha?.consecutiveFailures || 0);
      }
      if (sortBy === 'latency_desc') {
        return (hb?.latencyMs ?? -1) - (ha?.latencyMs ?? -1);
      }
      if (sortBy === 'found_desc') {
        return (hb?.foundCount ?? -1) - (ha?.foundCount ?? -1);
      }
      if (sortBy === 'failures_desc') {
        return (hb?.consecutiveFailures || 0) - (ha?.consecutiveFailures || 0);
      }
      return 0;
    });
  }, [sources, healthMap, layerFilter, statusFilter, onlySlow, kw, sortBy]);

  const handleSaveForm = async () => {
    if (!editing || !editing.name.trim() || !editing.url.trim()) return;
    const toSave: SourceConfig = {
      ...editing,
      id: editing.id.trim() || `custom-${Date.now()}`,
      name: editing.name.trim(),
      url: editing.url.trim(),
    };
    try {
      await onUpsertSource(toSave);
      setEditing(null);
      setNotice(`已保存「${toSave.name}」，可点击上方按钮推送规则热更新。`);
    } catch (e) {
      setNotice(`保存站点失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handlePublish = async () => {
    const msg = changelog.trim() || '修复部分改版官网地址并补充新招聘源';
    setPublishing(true);
    setNotice('');
    try {
      await onPublishRules({ changelog: msg, rolloutAll: rulesRolloutAll, forceUpdate: rulesForce });
      setChangelog('');
      setNotice(
        rulesRolloutAll
          ? '规则热更新已全量推送上线，已安装设备打开软件或巡检时将自动提示更新。'
          : '规则热更新已按内部灰度发布，目前仅维护者设备可见。'
      );
    } catch (e) {
      setNotice(`发布失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPublishing(false);
    }
  };

  const handlePublishApp = async () => {
    const msg = appChangelog.trim() || `齐鲁编制雷达 v${nextAppVersion} 功能升级`;
    setPublishingApp(true);
    setNotice(
      includeFullInstaller
        ? '正在后台编译并打包完整安装包与轻量热更包并上传（约 1~2 分钟）...'
        : '正在后台编译并发布轻量代码热更包（约 10 秒完成）...'
    );
    try {
      await onPublishApp({
        nextVersion: nextAppVersion,
        changelog: msg,
        rolloutAll: appRolloutAll,
        forceUpdate: appForce,
        includeFullInstaller,
      });
      setAppChangelog('');
      versionDirtyRef.current = false;
      setNextAppVersion(suggestNextPatch(nextAppVersion));
      setNotice(
        appRolloutAll
          ? `软件新版 v${nextAppVersion} 已全量推送上线。`
          : `软件新版 v${nextAppVersion} 已按内部灰度发布。`
      );
    } catch (e) {
      setNotice(`软件发版失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPublishingApp(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F8F9FB] overflow-hidden">
      <PageHeader
        title="维护者中心"
        subtitle={`当前规则库 v${bundle?.version || '-'} · 共 ${sources.length} 个监控站点（正常 ${summary.ok} / 暂无新帖 ${summary.warn} / 异常 ${summary.err} / 未测 ${summary.idle}）`}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                void onExportLocal().catch((e) =>
                  setNotice(`导出规则包失败：${e instanceof Error ? e.message : String(e)}`)
                )
              }
              className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#334155] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#5B677A]" />
              导出规则包
            </button>
            <button
              type="button"
              onClick={() =>
                void onImportLocal().catch((e) =>
                  setNotice(`导入规则包失败：${e instanceof Error ? e.message : String(e)}`)
                )
              }
              className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#334155] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[#5B677A]" />
              导入规则包
            </button>
            <button
              type="button"
              onClick={() => setEditing({ ...EMPTY_FORM })}
              className="h-8 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              新增站点
            </button>
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-7xl mx-auto p-6 space-y-5">
          {/* 发布面板（两张克制卡片） */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl bg-white border border-slate-200/85 p-4 space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="text-[13.5px] font-semibold text-[#0F172A]">
                1. 发布「网址规则库」秒级热更新（免重启生效）
              </div>
              <input
                value={changelog}
                onChange={(e) => setChangelog(e.target.value)}
                placeholder="更新说明（如：修复日照人社局网址、新增某三甲医院）"
                className="w-full h-8 rounded-lg border border-slate-200 bg-[#F8F9FB] focus:bg-white px-3 text-[12.5px] focus:outline-none focus:border-[#1D4ED8]"
              />
              <div className="flex flex-wrap items-center gap-5 text-[12px] text-[#475569]">
                <div className="flex items-center gap-2">
                  <Switch size="sm" checked={rulesRolloutAll} onChange={setRulesRolloutAll} ariaLabel="规则全量推送" />
                  <span>全量推送所有设备</span>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    checked={rulesForce}
                    disabled={!rulesRolloutAll}
                    onChange={setRulesForce}
                    ariaLabel="标注必升"
                  />
                  <span>标注为重要必升</span>
                </div>
              </div>
              <button
                type="button"
                disabled={publishing || publishingApp}
                onClick={() => void handlePublish()}
                className="w-full h-8 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {publishing
                  ? '正在签名并推送规则热更新...'
                  : rulesRolloutAll
                  ? '发布规则热更新（全员推送）'
                  : '仅发布灰度预览'}
              </button>
            </div>

            <div className="rounded-xl bg-white border border-slate-200/85 p-4 space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
              <div className="text-[13.5px] font-semibold text-[#0F172A]">
                2. 发布「软件新版」（默认 0.3MB 轻量秒更包）
              </div>
              <div className="flex gap-2">
                <input
                  value={nextAppVersion}
                  onChange={(e) => {
                    versionDirtyRef.current = true;
                    setNextAppVersion(e.target.value);
                  }}
                  placeholder="2.1.1"
                  className="w-24 h-8 rounded-lg border border-slate-200 bg-[#F8F9FB] focus:bg-white px-2.5 text-[12.5px] font-mono focus:outline-none focus:border-[#1D4ED8]"
                />
                <input
                  value={appChangelog}
                  onChange={(e) => setAppChangelog(e.target.value)}
                  placeholder="本次软件升级说明（将直接展示在更新通知卡里）"
                  className="flex-1 h-8 rounded-lg border border-slate-200 bg-[#F8F9FB] focus:bg-white px-3 text-[12.5px] focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-[#475569]">
                <div className="flex items-center gap-2">
                  <Switch size="sm" checked={appRolloutAll} onChange={setAppRolloutAll} ariaLabel="软件全量推送" />
                  <span>全量推送</span>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    checked={appForce}
                    disabled={!appRolloutAll}
                    onChange={setAppForce}
                    ariaLabel="重要必升"
                  />
                  <span>重要必升</span>
                </div>
                <div className="flex items-center gap-2">
                  <Switch
                    size="sm"
                    checked={includeFullInstaller}
                    onChange={setIncludeFullInstaller}
                    ariaLabel="同步重打完整安装包"
                  />
                  <span>同步打完整安装包</span>
                </div>
              </div>
              <button
                type="button"
                disabled={publishing || publishingApp}
                onClick={() => void handlePublishApp()}
                className="w-full h-8 rounded-lg bg-[#0F172A] hover:bg-slate-800 disabled:opacity-50 text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Rocket className="w-3.5 h-3.5" />
                {publishingApp
                  ? includeFullInstaller
                    ? '正在打包并上传完整安装包...'
                    : '正在编译并发布轻量热更包...'
                  : appRolloutAll
                  ? includeFullInstaller
                    ? `发布 v${nextAppVersion} 完整安装包 + 热更`
                    : `极速发布 v${nextAppVersion} 轻量更新`
                  : `发布 v${nextAppVersion} 灰度预览`}
              </button>
            </div>
          </div>

          {notice && (
            <div className="rounded-xl bg-[#F5F8FF] border border-blue-200/80 px-4 py-2.5 text-[12.5px] text-[#1E3A8A] whitespace-pre-wrap">
              {notice}
            </div>
          )}

          {/* 站点筛选工具条 */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-[#5B677A] absolute left-3 top-2.5 pointer-events-none" />
              <input
                value={kw}
                onChange={(e) => setKw(e.target.value)}
                placeholder="搜索站点名、地市、区县或网址..."
                className="w-full h-8 pl-8 pr-3 rounded-lg border border-slate-200 bg-white text-[12.5px] focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>

            <SelectMenu
              size="sm"
              value={layerFilter}
              onChange={setLayerFilter}
              className="w-40"
              options={[
                { value: '', label: `全部层级 (${sources.length})` },
                ...Object.entries(LAYER_LABELS).map(([k, v]) => ({ value: k, label: v })),
              ]}
            />

            <SelectMenu
              size="sm"
              value={statusFilter}
              onChange={setStatusFilter}
              className="w-44"
              options={[
                { value: '', label: '全部体检状态' },
                { value: 'ok', label: `正常抓到公告 (${summary.ok})` },
                { value: 'warn', label: `连通暂无新帖 (${summary.warn})` },
                { value: 'error', label: `访问异常 (${summary.err})` },
                { value: 'idle', label: `尚未测试 (${summary.idle})` },
              ]}
            />

            <SelectMenu
              size="sm"
              value={sortBy}
              onChange={(v) => setSortBy(v as typeof sortBy)}
              icon={<ArrowUpDown className="w-3.5 h-3.5" />}
              className="w-40"
              options={[
                { value: 'default', label: '默认排序' },
                { value: 'error_first', label: '异常站点优先' },
                { value: 'failures_desc', label: '连续失败最多' },
                { value: 'latency_desc', label: '响应耗时最长' },
                { value: 'found_desc', label: '抓到公告最多' },
              ]}
            />

            {(summary.slowCount > 0 || onlySlow) && (
              <button
                type="button"
                onClick={() => setOnlySlow((v) => !v)}
                className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium cursor-pointer transition-colors tabular-nums ${
                  onlySlow
                    ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8]'
                    : 'bg-white border-slate-200 text-[#475569] hover:bg-[#F3F5F8]'
                }`}
              >
                慢站点 ≥3s ({summary.slowCount})
              </button>
            )}

            {summary.enabledErr > 0 && (
              <button
                type="button"
                disabled={retestingFailed}
                onClick={async () => {
                  const failedSources = sources.filter(
                    (s) => s.enabled && (healthMap.get(s.id)?.status || 'idle') === 'error'
                  );
                  if (!failedSources.length) return;
                  setRetestingFailed(true);
                  setNotice(`开始逐个重测 ${failedSources.length} 个已启用的异常源...`);
                  try {
                    for (let i = 0; i < failedSources.length; i++) {
                      const s = failedSources[i];
                      setNotice(`正在重测异常源 (${i + 1}/${failedSources.length})：${s.name}`);
                      await onTestSingle(s.id);
                    }
                    setNotice(`已完成 ${failedSources.length} 个异常源的批量重测。`);
                  } catch (e) {
                    setNotice(`批量重测中断：${e instanceof Error ? e.message : String(e)}`);
                  } finally {
                    setRetestingFailed(false);
                  }
                }}
                className="h-8 px-3 rounded-lg bg-amber-50 hover:bg-amber-100 disabled:opacity-50 border border-amber-200 text-amber-900 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${retestingFailed ? 'animate-spin' : ''}`} />
                {retestingFailed ? '批量重测中...' : `一键重测异常源 (${summary.enabledErr})`}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#5B677A] tabular-nums">
            {summary.err > 0 && (
              <>
                <span>当前异常分布：</span>
                <span className="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200/80 text-rose-700">
                  超时 {summary.errTimeout}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200/80 text-amber-800">
                  HTTP 4xx/5xx {summary.errHttp}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-[#475569]">
                  TLS / 连接异常 {summary.errNetwork}
                </span>
              </>
            )}
            <span className="ml-auto">当前筛选命中 {filtered.length} / {sources.length} 站</span>
          </div>

          {/* 监控源列表 */}
          <div className="rounded-xl border border-slate-200/85 bg-white overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="overflow-x-auto">
              <table className="w-full table-fixed text-left text-[12.5px]">
                <thead className="bg-[#F3F5F8] border-b border-slate-200/85 text-[#475569] font-semibold">
                  <tr>
                    <th className="px-3 py-2.5 w-[60px]">启用</th>
                    <th className="px-3 py-2.5 w-[34%]">站点名称与网址</th>
                    <th className="px-3 py-2.5 w-[17%]">地区 / 层级</th>
                    <th className="px-3 py-2.5 w-[13%]">适配器</th>
                    <th className="px-3 py-2.5 w-[24%]">
                      <button
                        type="button"
                        onClick={() =>
                          setSortBy((cur) =>
                            cur === 'error_first' ? 'latency_desc' : cur === 'latency_desc' ? 'found_desc' : 'error_first'
                          )
                        }
                        className="inline-flex items-center gap-1 hover:text-[#1D4ED8] cursor-pointer"
                        title="点击切换按异常优先 / 耗时 / 条数排序"
                      >
                        <span>健康状态</span>
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="px-3 py-2.5 w-[108px] text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {filtered.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 px-6 text-center text-[13px] text-[#5B677A]">
                        <div>当前筛选条件下暂无匹配站点</div>
                        <button
                          type="button"
                          onClick={() => {
                            setLayerFilter('');
                            setStatusFilter('');
                            setOnlySlow(false);
                            setKw('');
                            setSortBy('default');
                          }}
                          className="mt-2.5 h-7 px-3 rounded-lg bg-[#EEF3FF] text-[#1D4ED8] text-[12px] font-medium cursor-pointer"
                        >
                          重置全部筛选
                        </button>
                      </td>
                    </tr>
                  ) : (
                  filtered.map((s) => {
                    const h = healthMap.get(s.id);
                    const st = h?.status || 'idle';
                    const badgeClass =
                      st === 'ok'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : st === 'warn'
                        ? 'bg-amber-50 text-amber-800 border-amber-200'
                        : st === 'error'
                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                        : 'bg-slate-100 text-[#5B677A] border-slate-200';
                    const statusText =
                      st === 'ok'
                        ? `正常 · ${h?.foundCount}条 (${h?.latencyMs}ms)`
                        : st === 'warn'
                        ? `连通 · 0条 (${h?.latencyMs}ms)`
                        : st === 'error'
                        ? `异常 · ${h?.errorMessage || '超时'}`
                        : '未检测';
                    return (
                      <tr key={s.id} className="hover:bg-[#FAFBFD] transition-colors">
                        <td className="px-3 py-2.5">
                          <Switch
                            size="sm"
                            checked={s.enabled}
                            onChange={(v) =>
                              void onUpsertSource({ ...s, enabled: v }).catch((e) =>
                                setNotice(`切换站点状态失败：${e instanceof Error ? e.message : String(e)}`)
                              )
                            }
                            ariaLabel={`启用 ${s.name}`}
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-[#0F172A] truncate" title={s.name}>
                            {s.name}
                          </div>
                          <div className="text-[11.5px] text-[#5B677A] truncate font-mono" title={s.url}>
                            {s.url}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 truncate text-[#475569]" title={`${s.city}${s.county ? `·${s.county}` : ''} / ${LAYER_LABELS[s.layer] || s.layer}`}>
                          {s.city}
                          {s.county ? `·${s.county}` : ''} / {LAYER_LABELS[s.layer] || s.layer}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11.5px] text-[#5B677A] truncate" title={s.adapter}>
                          {s.adapter}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span
                              title={statusText}
                              className={`inline-block max-w-full truncate px-2 py-0.5 rounded-md border text-[11.5px] tabular-nums ${badgeClass}`}
                            >
                              {statusText}
                            </span>
                            {(h?.consecutiveFailures || 0) >= 3 && (
                              <span
                                className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-medium tabular-nums shrink-0 ${
                                  (h?.consecutiveFailures || 0) >= 5
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                连败 {h?.consecutiveFailures} 次
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              void Promise.resolve(onTestSingle(s.id)).catch((e) =>
                                setNotice(`单站测活失败：${e instanceof Error ? e.message : String(e)}`)
                              )
                            }
                            className="p-1.5 rounded-lg hover:bg-[#EEF3FF] text-[#1D4ED8] cursor-pointer"
                            title="立即单站测活"
                            aria-label={`立即单站测活 ${s.name}`}
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditing({ ...s })}
                            className="p-1.5 rounded-lg hover:bg-slate-100 text-[#475569] cursor-pointer"
                            title="编辑规则"
                            aria-label={`编辑规则 ${s.name}`}
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (window.confirm(`确定删除招聘网站「${s.name}」吗？`)) {
                                void onDeleteSource(s.id).catch((e) =>
                                  setNotice(`删除站点失败：${e instanceof Error ? e.message : String(e)}`)
                                );
                              }
                            }}
                            className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-600 cursor-pointer"
                            title="删除站点"
                            aria-label={`删除站点 ${s.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  }))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* 新增 / 编辑站点弹窗 */}
      {editing && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={editing.id ? '编辑招聘网站规则' : '新增招聘网站'}
          data-detail-overlay="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditing(null);
          }}
          className="fixed inset-x-0 top-[40px] bottom-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-5 space-y-4 shadow-modal border border-slate-200/90">
            <h3 className="text-[15px] font-semibold text-[#0F172A]">
              {editing.id ? '编辑招聘网站规则' : '新增招聘网站'}
            </h3>
            <div className="space-y-3 text-[12.5px]">
              <div>
                <label className="text-[#5B677A] block mb-1">网站名称</label>
                <input
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="例如：青岛市市立医院人才招聘"
                  className="w-full h-8 rounded-lg border border-slate-200 px-3 focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="text-[#5B677A] block mb-1">招聘栏目网址</label>
                <input
                  value={editing.url}
                  onChange={(e) => setEditing({ ...editing, url: e.target.value })}
                  placeholder="https://..."
                  className="w-full h-8 rounded-lg border border-slate-200 px-3 font-mono text-[12px] focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[#5B677A] block mb-1">层级</label>
                  <SelectMenu
                    size="sm"
                    value={editing.layer}
                    onChange={(v) => setEditing({ ...editing, layer: v as SourceLayer })}
                    className="w-full"
                    options={Object.entries(LAYER_LABELS).map(([k, v]) => ({ value: k, label: v }))}
                  />
                </div>
                <div>
                  <label className="text-[#5B677A] block mb-1">所属地市</label>
                  <SelectMenu
                    size="sm"
                    value={editing.city}
                    onChange={(v) => setEditing({ ...editing, city: v })}
                    className="w-full"
                    options={ALL_CITIES.map((c) => ({ value: c, label: c }))}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[#5B677A] block mb-1">所属区县（可选）</label>
                  <input
                    value={editing.county || ''}
                    onChange={(e) => setEditing({ ...editing, county: e.target.value })}
                    placeholder="如：历下区"
                    className="w-full h-8 rounded-lg border border-slate-200 px-3 focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="text-[#5B677A] block mb-1">解析模板</label>
                  <SelectMenu
                    size="sm"
                    value={editing.adapter}
                    onChange={(v) => setEditing({ ...editing, adapter: v as CmsAdapterType })}
                    className="w-full"
                    align="right"
                    options={[
                      { value: 'auto', label: '智能自动识别' },
                      { value: 'dahan_jcms', label: '大汉 JCMS' },
                      { value: 'dahan_js_fragment', label: '大汉新版 JS' },
                      { value: 'trs_wcm', label: '拓尔思 TRS' },
                      { value: 'inspur_channel', label: '浪潮集约化' },
                      { value: 'boda_vsb', label: '高校/医院 博达VSB' },
                      { value: 'spa_browser', label: '动态网页渲染' },
                      { value: 'generic_html', label: '通用网页列表' },
                    ]}
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="h-8 px-3.5 rounded-lg text-[12.5px] text-[#475569] hover:bg-slate-100 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleSaveForm()}
                className="h-8 px-4 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12.5px] font-medium cursor-pointer"
              >
                保存规则
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
