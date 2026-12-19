import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Download,
  Edit3,
  Plus,
  RefreshCw,
  Rocket,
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
  if (parts.length < 3) return '1.0.2';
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
  const [kw, setKw] = useState('');
  const [editing, setEditing] = useState<SourceConfig | null>(null);

  // 规则热更新发布选项（含是否全量推送开关）
  const [changelog, setChangelog] = useState('');
  const [rulesRolloutAll, setRulesRolloutAll] = useState(true);
  const [rulesForce, setRulesForce] = useState(false);
  const [publishing, setPublishing] = useState(false);

  // 软件新版一键发布选项（默认极速只发约 0.3 MB 轻量热更包，10 秒上线；需要时可勾选重打完整安装包）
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
    let idle = 0;
    for (const s of sources) {
      const st = healthMap.get(s.id)?.status || 'idle';
      if (st === 'ok') ok++;
      else if (st === 'warn') warn++;
      else if (st === 'error') err++;
      else idle++;
    }
    return { ok, warn, err, idle };
  }, [sources, healthMap]);

  const filtered = sources.filter((s) => {
    if (layerFilter && s.layer !== layerFilter) return false;
    const st = healthMap.get(s.id)?.status || 'idle';
    if (statusFilter && st !== statusFilter) return false;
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

  const handleSaveForm = async () => {
    if (!editing || !editing.name.trim() || !editing.url.trim()) return;
    const toSave: SourceConfig = {
      ...editing,
      id: editing.id.trim() || `custom-${Date.now()}`,
      name: editing.name.trim(),
      url: editing.url.trim(),
    };
    await onUpsertSource(toSave);
    setEditing(null);
    setNotice(`已保存「${toSave.name}」，您可以点上方按钮一键热更新推送给所有亲属设备！`);
  };

  const handlePublish = async () => {
    const msg = changelog.trim() || '修复部分改版官网地址并补充新招聘源';
    setPublishing(true);
    setNotice('');
    try {
      await onPublishRules({
        changelog: msg,
        rolloutAll: rulesRolloutAll,
        forceUpdate: rulesForce,
      });
      setChangelog('');
      setNotice(
        rulesRolloutAll
          ? '规则热更新已【全量推送】上线！所有已安装的亲属电脑打开软件或自动巡检时将立刻弹窗提示更新。'
          : '规则热更新已按【仅内部灰度】发布，目前只有维护者设备可见，未推送给亲属。'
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
        ? '正在后台编译并打包瘦身完整安装包（约 60 MB）与轻量热更包并上传（约需 1~2 分钟，请勿关闭软件）...'
        : '正在后台极速编译并发布轻量代码热更包（约 0.3~0.5 MB，约 10 秒完成，请勿关闭软件）...'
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
          ? `软件新版 v${nextAppVersion}（${includeFullInstaller ? '含完整安装包 + 轻量热更' : '极速轻量秒更包'}）已【全量推送】上线！已安装设备会自动在后台静默备好并提示 1 秒重启生效。`
          : `软件新版 v${nextAppVersion} 已按【仅内部灰度】发布，仅维护者设备可测，不会打扰亲属。`
      );
    } catch (e) {
      setNotice(`软件发版失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPublishingApp(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-5">
      {/* 一键推送热更新区 */}
      <div className="rounded-2xl bg-gradient-to-r from-slate-900 to-blue-900 text-white p-5 space-y-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold flex items-center gap-2">
              <Activity className="w-5 h-5 text-sky-400" />
              维护者中心 · 网站源健康体检与一键热更新发布
            </h2>
            <p className="text-xs text-slate-300 mt-1">
              当前规则库版本：<span className="font-mono text-sky-300">v{bundle?.version}</span> ｜ 共 {sources.length} 个监控源（正常 {summary.ok} / 暂无新帖 {summary.warn} / 报错 {summary.err} / 未测 {summary.idle}）
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setEditing({ ...EMPTY_FORM })}
              className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              新增招聘网站
            </button>
            <button
              onClick={onExportLocal}
              className="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              导出规则包
            </button>
            <button
              onClick={onImportLocal}
              className="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              导入规则包
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-2 border-t border-white/15">
          {/* 卡片 1：规则库秒级热更新 */}
          <div className="rounded-xl bg-white/10 border border-white/15 p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-emerald-300">① 发布「网址规则库」秒级热更新（免重启生效）</div>
            <input
              value={changelog}
              onChange={(e) => setChangelog(e.target.value)}
              placeholder="更新说明（如：修复日照人社局网址、新增某三甲医院）"
              className="w-full rounded-lg bg-white/10 border border-white/20 px-3 py-1.5 text-xs text-white placeholder:text-slate-300 focus:outline-none focus:bg-white/15"
            />
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-200">
              <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold text-amber-200">
                <input
                  type="checkbox"
                  checked={rulesRolloutAll}
                  onChange={(e) => setRulesRolloutAll(e.target.checked)}
                  className="rounded"
                />
                全量升级推送（选了就给全部已安装设备推送）
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rulesForce}
                  disabled={!rulesRolloutAll}
                  onChange={(e) => setRulesForce(e.target.checked)}
                  className="rounded"
                />
                标注为重要必升
              </label>
            </div>
            <button
              disabled={publishing || publishingApp}
              onClick={handlePublish}
              className="w-full py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-emerald-800 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {publishing
                ? '正在推送规则热更新...'
                : rulesRolloutAll
                ? '一键发布规则热更新（全员推送）'
                : '仅发灰度预览（不推给亲属）'}
            </button>
          </div>

          {/* 卡片 2：软件新版一键发布（默认极速 0.3 MB 轻量包，约 10 秒上线） */}
          <div className="rounded-xl bg-white/10 border border-white/15 p-3.5 space-y-2.5">
            <div className="text-xs font-bold text-sky-300">
              ② 一键发布「软件新版」（默认极速轻量秒更，约 10 秒上线）
            </div>
            <div className="flex gap-2">
              <input
                value={nextAppVersion}
                onChange={(e) => {
                  versionDirtyRef.current = true;
                  setNextAppVersion(e.target.value);
                }}
                placeholder="新版本号 如 2.0.1"
                className="w-28 rounded-lg bg-white/10 border border-white/20 px-2.5 py-1.5 text-xs font-mono text-white placeholder:text-slate-300 focus:outline-none"
              />
              <input
                value={appChangelog}
                onChange={(e) => setAppChangelog(e.target.value)}
                placeholder="本次软件升级说明（将直接展示在亲属弹窗里）"
                className="flex-1 rounded-lg bg-white/10 border border-white/20 px-3 py-1.5 text-xs text-white placeholder:text-slate-300 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-200">
              <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold text-amber-200">
                <input
                  type="checkbox"
                  checked={appRolloutAll}
                  onChange={(e) => setAppRolloutAll(e.target.checked)}
                  className="rounded"
                />
                全量升级推送
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={appForce}
                  disabled={!appRolloutAll}
                  onChange={(e) => setAppForce(e.target.checked)}
                  className="rounded"
                />
                标注为重要必升
              </label>
              <label
                className="inline-flex items-center gap-1.5 cursor-pointer text-sky-200"
                title="平时改页面、改筛选、修抓取逻辑无需勾选；只有升级底层引擎或新增依赖包时才需勾选"
              >
                <input
                  type="checkbox"
                  checked={includeFullInstaller}
                  onChange={(e) => setIncludeFullInstaller(e.target.checked)}
                  className="rounded"
                />
                同步重打完整安装包（约 60 MB）
              </label>
            </div>
            <button
              disabled={publishing || publishingApp}
              onClick={handlePublishApp}
              className="w-full py-2 rounded-lg bg-sky-400 hover:bg-sky-300 disabled:bg-sky-800 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Rocket className="w-3.5 h-3.5" />
              {publishingApp
                ? includeFullInstaller
                  ? '正在打包并上传完整安装包...'
                  : '正在极速编译并发布轻量更新...'
                : appRolloutAll
                ? includeFullInstaller
                  ? `打包发布 v${nextAppVersion} 完整安装包（全员推送）`
                  : `极速发布 v${nextAppVersion} 轻量更新（约 10 秒上线）`
                : `发布 v${nextAppVersion} 灰度预览版`}
            </button>
          </div>
        </div>
        {notice && <div className="text-xs text-amber-200 bg-black/30 rounded-lg px-3 py-2 whitespace-pre-wrap">{notice}</div>}
      </div>

      {/* 筛选栏 */}
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={kw}
          onChange={(e) => setKw(e.target.value)}
          placeholder="搜索网站名、地市、区县或网址..."
          className="w-64 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs focus:outline-none focus:border-blue-500"
        />
        <select
          value={layerFilter}
          onChange={(e) => setLayerFilter(e.target.value)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs"
        >
          <option value="">全部层级 ({sources.length})</option>
          {Object.entries(LAYER_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs"
        >
          <option value="">全部体检状态</option>
          <option value="ok">正常抓到公告 ({summary.ok})</option>
          <option value="warn">连通但暂无新招聘 ({summary.warn})</option>
          <option value="error">访问异常需检查 ({summary.err})</option>
          <option value="idle">尚未刷新测试 ({summary.idle})</option>
        </select>
        {summary.err > 0 && (
          <button
            type="button"
            disabled={retestingFailed}
            onClick={async () => {
              const failedSources = sources.filter(
                (s) => s.enabled && (healthMap.get(s.id)?.status || 'idle') === 'error'
              );
              if (!failedSources.length) return;
              setRetestingFailed(true);
              setNotice(`开始逐个重测 ${failedSources.length} 个异常源（忽略退避冷却）...`);
              try {
                for (let i = 0; i < failedSources.length; i++) {
                  const s = failedSources[i];
                  setNotice(`正在重测异常源 (${i + 1}/${failedSources.length})：${s.name}`);
                  await onTestSingle(s.id);
                }
                setNotice(`已完成 ${failedSources.length} 个异常源的批量重测。`);
              } finally {
                setRetestingFailed(false);
              }
            }}
            className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 disabled:opacity-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retestingFailed ? 'animate-spin' : ''}`} />
            {retestingFailed ? '正在批量重测...' : `一键重测失败源 (${summary.err})`}
          </button>
        )}
      </div>

      {/* 源表 */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-2.5">启用</th>
                <th className="px-4 py-2.5">站点名称与网址</th>
                <th className="px-4 py-2.5">地区 / 层级</th>
                <th className="px-4 py-2.5">模板</th>
                <th className="px-4 py-2.5">健康状态</th>
                <th className="px-4 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((s) => {
                const h = healthMap.get(s.id);
                const st = h?.status || 'idle';
                const badgeClass =
                  st === 'ok'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : st === 'warn'
                    ? 'bg-amber-50 text-amber-700 border-amber-200'
                    : st === 'error'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : 'bg-slate-100 text-slate-500 border-slate-200';
                return (
                  <tr key={s.id} className="hover:bg-slate-50/80">
                    <td className="px-4 py-2.5">
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={(e) => onUpsertSource({ ...s, enabled: e.target.checked })}
                        className="rounded cursor-pointer"
                      />
                    </td>
                    <td className="px-4 py-2.5 max-w-sm">
                      <div className="font-semibold text-slate-900 truncate">{s.name}</div>
                      <div className="text-[11px] text-slate-400 truncate font-mono">{s.url}</div>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-600">
                      {s.city}
                      {s.county ? `·${s.county}` : ''} / {LAYER_LABELS[s.layer] || s.layer}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">{s.adapter}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`inline-block px-2 py-0.5 rounded-md border text-[11px] ${badgeClass}`}>
                          {st === 'ok' && `正常 · 抓到 ${h?.foundCount} 条 (${h?.latencyMs}ms)`}
                          {st === 'warn' && `连通 · 0条在招 (${h?.latencyMs}ms)`}
                          {st === 'error' && `异常 · ${h?.errorMessage || '超时'}`}
                          {st === 'idle' && '未检测'}
                        </span>
                        {(h?.consecutiveFailures || 0) >= 3 && (
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              (h?.consecutiveFailures || 0) >= 5
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                            title="连续失败达到 5 次的网站会在自动巡检时暂缓 24 小时，手动点击右侧刷新可立即强测"
                          >
                            连败 {h?.consecutiveFailures} 次
                            {(h?.consecutiveFailures || 0) >= 5 ? ' · 24h退避' : ''}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                      <button
                        onClick={() => void onTestSingle(s.id)}
                        className="p-1.5 rounded-lg hover:bg-blue-50 text-blue-600 cursor-pointer"
                        title="单独立即测活并刷新此网站"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => setEditing({ ...s })}
                        className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
                        title="编辑此站点规则"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => {
                          if (window.confirm(`确定删除招聘网站「${s.name}」吗？删除后本地列表将不再抓取该站点。`)) {
                            void onDeleteSource(s.id);
                          }
                        }}
                        className="p-1.5 rounded-lg hover:bg-red-50 text-red-500 cursor-pointer"
                        title="删除站点"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 新增 / 编辑站点弹窗 */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 space-y-3.5 shadow-2xl border border-slate-200">
            <h3 className="text-sm font-bold text-slate-900">
              {editing.id ? '编辑招聘网站规则' : '新增招聘网站'}
            </h3>
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="text-slate-600 block mb-1">网站名称</label>
                <input
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="例如：青岛市市立医院人才招聘"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                />
              </div>
              <div>
                <label className="text-slate-600 block mb-1">招聘栏目网址</label>
                <input
                  value={editing.url}
                  onChange={(e) => setEditing({ ...editing, url: e.target.value })}
                  placeholder="https://..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-slate-600 block mb-1">层级</label>
                  <select
                    value={editing.layer}
                    onChange={(e) => setEditing({ ...editing, layer: e.target.value as SourceLayer })}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-2"
                  >
                    {Object.entries(LAYER_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-slate-600 block mb-1">所属地市</label>
                  <select
                    value={editing.city}
                    onChange={(e) => setEditing({ ...editing, city: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-2"
                  >
                    {ALL_CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-slate-600 block mb-1">所属区县（可选）</label>
                  <input
                    value={editing.county || ''}
                    onChange={(e) => setEditing({ ...editing, county: e.target.value })}
                    placeholder="如：历下区"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="text-slate-600 block mb-1">解析模板</label>
                  <select
                    value={editing.adapter}
                    onChange={(e) => setEditing({ ...editing, adapter: e.target.value as CmsAdapterType })}
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-2"
                  >
                    <option value="auto">智能自动识别</option>
                    <option value="dahan_jcms">大汉 JCMS</option>
                    <option value="dahan_js_fragment">大汉新版 JS 片段</option>
                    <option value="trs_wcm">拓尔思 TRS</option>
                    <option value="inspur_channel">浪潮集约化</option>
                    <option value="boda_vsb">高校/医院 博达VSB</option>
                    <option value="spa_browser">动态网页隐身渲染</option>
                    <option value="generic_html">通用网页列表</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setEditing(null)}
                className="px-3.5 py-1.5 rounded-lg text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleSaveForm}
                className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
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
