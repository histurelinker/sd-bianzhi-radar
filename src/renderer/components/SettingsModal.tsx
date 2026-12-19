import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Download,
  FileUp,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  ScanText,
  Shield,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { AppSettings, OcrCapabilityInfo } from '@shared/types';
import { SHANDONG_REGIONS } from '@shared/shandong-regions';
import { TermTooltip } from './TermTooltip';

interface Props {
  open: boolean;
  settings: AppSettings;
  appVersion: string;
  rulesVersion: string;
  onClose: () => void;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onCheckUpdateNow: () => Promise<void>;
  onSettingsUpdated: (next: AppSettings) => void;
}

const AI_PRESETS = [
  {
    label: 'DeepSeek 官方（推荐，性价比高）',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    steps: '1. 访问 platform.deepseek.com 登录；2. 点击左侧「API keys」新建密钥；3. 复制 sk- 开头的密钥粘贴到下方。',
  },
  {
    label: '通义千问（阿里云百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    steps: '1. 访问 bailian.console.aliyun.com；2. 右上角「API-KEY」创建新密钥；3. 复制粘贴到下方。',
  },
  {
    label: '智谱清言（免费额度友好）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    steps: '1. 访问 open.bigmodel.cn 登录；2. 点击右上角「API密钥」复制；3. 粘贴到下方即可。',
  },
];

export const SettingsModal: React.FC<Props> = ({
  open,
  settings,
  appVersion,
  rulesVersion,
  onClose,
  onSave,
  onCheckUpdateNow,
  onSettingsUpdated,
}) => {
  const [form, setForm] = useState<AppSettings>(settings);
  const [newAiKey, setNewAiKey] = useState('');
  const [checking, setChecking] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestMsg, setAiTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ocrCap, setOcrCap] = useState<OcrCapabilityInfo | null>(null);
  const [probingOcr, setProbingOcr] = useState(false);
  const [backupMsg, setBackupMsg] = useState('');
  const [versionClicks, setVersionClicks] = useState(0);
  const [maintainerUnlocked, setMaintainerUnlocked] = useState(settings.maintainerMode);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setForm(settings);
      setNewAiKey('');
      setAiTestMsg(null);
      setBackupMsg('');
      setMaintainerUnlocked(settings.maintainerMode);
      setVersionClicks(0);
      void window.radarApi.probeLocalOcr(false).then(setOcrCap).catch(() => {});
    }
    wasOpenRef.current = open;
  }, [open, settings]);

  if (!open) return null;

  const toggleFavCity = (city: string) => {
    const has = form.favoriteCities.includes(city);
    const next = has ? form.favoriteCities.filter((c) => c !== city) : [...form.favoriteCities, city];
    setForm({ ...form, favoriteCities: next });
  };

  const handleSave = async () => {
    // 仅保存非密钥设置项，密钥通过独立安全通道更新
    const patch: Partial<AppSettings> = {
      favoriteCities: form.favoriteCities,
      bypassProxyForDomestic: form.bypassProxyForDomestic,
      concurrency: form.concurrency,
      autoCheckUpdateOnStart: form.autoCheckUpdateOnStart,
      autoCrawlIntervalHours: form.autoCrawlIntervalHours,
      notifyOnUrgentOrNew: form.notifyOnUrgentOrNew,
      minimizeToTrayOnClose: form.minimizeToTrayOnClose,
      launchAtStartup: form.launchAtStartup,
      enableLocalOcr: form.enableLocalOcr,
      maintainerMode: form.maintainerMode,
      updateRepo: form.updateRepo,
      customMirrorBase: form.customMirrorBase,
      aiEnabled: form.aiEnabled,
      aiBaseUrl: form.aiBaseUrl,
      aiModel: form.aiModel,
    };
    await onSave(patch);
    if (newAiKey.trim()) {
      const updated = await window.radarApi.updateSecret('aiApiKey', newAiKey.trim());
      onSettingsUpdated(updated);
    }
    onClose();
  };

  const handleClearAiKey = async () => {
    const updated = await window.radarApi.updateSecret('aiApiKey', '');
    onSettingsUpdated(updated);
    setForm((prev) => ({ ...prev, hasAiApiKey: false, aiApiKeyMasked: '' }));
    setNewAiKey('');
    setAiTestMsg({ ok: true, text: '已清除本机保存的 AI 密钥' });
  };

  // 修复旧 Bug：检查更新不再静默提交未保存的设置草稿！
  const handleCheckUpdate = async () => {
    setChecking(true);
    try {
      await onCheckUpdateNow();
    } finally {
      setChecking(false);
    }
  };

  const handleTestAi = async () => {
    setTestingAi(true);
    setAiTestMsg(null);
    try {
      const res = await window.radarApi.testAiConnection({
        baseUrl: form.aiBaseUrl,
        apiKey: newAiKey.trim() || undefined,
        model: form.aiModel,
      });
      setAiTestMsg({ ok: res.ok, text: res.message });
    } catch (e) {
      setAiTestMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTestingAi(false);
    }
  };

  const handleReprobeOcr = async () => {
    setProbingOcr(true);
    try {
      const cap = await window.radarApi.probeLocalOcr(true);
      setOcrCap(cap);
    } finally {
      setProbingOcr(false);
    }
  };

  const handleExportBackup = async () => {
    setBackupMsg('');
    const res = await window.radarApi.exportPersonalBackup();
    if (!res.canceled) {
      setBackupMsg('已将你的个人条件、亲友试算、收藏、进度和笔记导出为备份文件（不含任何密钥）。');
    }
  };

  const handleImportBackup = async () => {
    setBackupMsg('');
    try {
      const res = await window.radarApi.importPersonalBackup();
      if (!res.canceled) {
        setBackupMsg(
          `恢复成功！已恢复 ${res.restoredTrackers || 0} 条报考进度、${res.restoredPositions || 0} 个星标岗位与 ${res.restoredNotes || 0} 条个人收藏/笔记。`
        );
      }
    } catch (e) {
      setBackupMsg(`恢复失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleExportDiagnostics = async () => {
    const res = await window.radarApi.exportDiagnostics();
    if (!res.canceled) {
      setBackupMsg('已导出脱敏运行诊断报告（自动剔除个人档案、笔记和密钥），可放心发给维护者排错。');
    }
  };

  const matchedPreset = AI_PRESETS.find((p) => form.aiBaseUrl.includes(new URL(p.baseUrl).hostname));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col max-h-[88vh] overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">软件设置</h2>
            <p
              className="text-xs text-slate-500 mt-0.5 select-none cursor-default"
              onClick={() => {
                const next = versionClicks + 1;
                setVersionClicks(next);
                if (next >= 5) setMaintainerUnlocked(true);
              }}
              title="软件版本信息"
            >
              软件版本 v{appVersion} ｜ 网址库 v{rulesVersion}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6 text-xs">
          {/* 1. 重点关注城市 */}
          <section className="space-y-2">
            <div className="font-bold text-slate-900 text-sm">1. 重点关注城市（点“极速刷新”时优先 20 秒扫完）</div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SHANDONG_REGIONS.map((r) => {
                const active = form.favoriteCities.includes(r.city);
                return (
                  <button
                    key={r.city}
                    type="button"
                    onClick={() => toggleFavCity(r.city)}
                    className={`px-3 py-1.5 rounded-lg border font-medium transition cursor-pointer ${
                      active
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {r.city}
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. 托盘守护、定时提醒与自动刷新 */}
          <section className="space-y-3 pt-4 border-t border-slate-100">
            <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
              <Bell className="w-4 h-4 text-blue-600" />
              2. 后台守护、截止提醒与自动刷新
            </div>

            <div className="space-y-2.5 bg-slate-50/80 border border-slate-200 rounded-xl p-3.5">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.minimizeToTrayOnClose !== false}
                  onChange={(e) => setForm({ ...form, minimizeToTrayOnClose: e.target.checked })}
                  className="mt-0.5 rounded"
                />
                <div>
                  <div className="font-semibold text-slate-800">点右上角关闭（×）时缩小到右下角托盘继续提醒（推荐）</div>
                  <div className="text-slate-500">
                    在报名截止前 24 小时 / 6 小时、缴费截止前 12 小时及笔面试前 1 天自动弹窗提醒；右键托盘图标可随时彻底退出。
                  </div>
                </div>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(form.launchAtStartup)}
                  onChange={(e) => setForm({ ...form, launchAtStartup: e.target.checked })}
                  className="mt-0.5 rounded"
                />
                <div>
                  <div className="font-semibold text-slate-800">开机后自动在右下角托盘静默运行（默认关闭）</div>
                  <div className="text-slate-500">开启后每次开机不会弹大窗口打扰，只默默盯紧你的报考截止日。</div>
                </div>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.notifyOnUrgentOrNew}
                  onChange={(e) => setForm({ ...form, notifyOnUrgentOrNew: e.target.checked })}
                  className="rounded"
                />
                <span className="text-slate-700 font-medium">发现符合条件的新公告或临近截止时，在电脑右下角弹窗提醒</span>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-slate-700 font-medium block mb-1">后台自动刷新频率</label>
                <select
                  value={form.autoCrawlIntervalHours}
                  onChange={(e) => setForm({ ...form, autoCrawlIntervalHours: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                >
                  <option value={0}>关闭（仅手动点击刷新）</option>
                  <option value={2}>每 2 小时极速刷新重点城市</option>
                  <option value={4}>每 4 小时极速刷新重点城市（推荐）</option>
                  <option value={8}>每 8 小时刷新一次</option>
                </select>
              </div>
              <div>
                <label className="text-slate-700 font-medium block mb-1">刷新速度档位</label>
                <select
                  value={form.concurrency}
                  onChange={(e) => setForm({ ...form, concurrency: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                >
                  <option value={6}>温和省电（老电脑推荐）</option>
                  <option value={12}>均衡速度（推荐）</option>
                  <option value={18}>极速模式（宽带较好时）</option>
                </select>
              </div>
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={form.bypassProxyForDomestic}
                onChange={(e) => setForm({ ...form, bypassProxyForDomestic: e.target.checked })}
                className="mt-0.5 rounded"
              />
              <div>
                <div className="font-semibold text-slate-800">政府和高校官网优先国内直连（推荐开启）</div>
                <div className="text-slate-500">即使电脑同时开着加速/代理软件，也能稳定读取山东各地政府官网。</div>
              </div>
            </label>
          </section>

          {/* 3. 本机免费识图 (Windows WinRT OCR) & 个人备份 */}
          <section className="space-y-3 pt-4 border-t border-slate-100">
            <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
              <ScanText className="w-4 h-4 text-indigo-600" />
              3. 招聘长图免费识图与数据备份
            </div>

            <div className="rounded-xl border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.enableLocalOcr !== false}
                  onChange={(e) => setForm({ ...form, enableLocalOcr: e.target.checked })}
                  className="rounded"
                />
                <div>
                  <div className="font-semibold text-slate-800">启用本机免费识图（利用 Windows 系统自带中文识别，零费用）</div>
                  <div className="text-[11px] text-slate-500">
                    {ocrCap
                      ? ocrCap.available
                        ? `✓ 本机已就绪（支持语言：${ocrCap.language || '简体中文'}）`
                        : '当前系统未检测到简体中文识别组件，仍可直接在详情抽屉放大看高清原图'
                      : '正在检测本机识图支持...'}
                  </div>
                </div>
              </label>
              <button
                type="button"
                disabled={probingOcr}
                onClick={() => void handleReprobeOcr()}
                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 font-medium cursor-pointer"
              >
                {probingOcr ? '检测中...' : '重新检测'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => void handleExportBackup()}
                className="py-2 px-3 rounded-xl border border-slate-200 bg-white hover:bg-blue-50 hover:border-blue-300 text-slate-700 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-blue-600" />
                导出个人备份
              </button>
              <button
                type="button"
                onClick={() => void handleImportBackup()}
                className="py-2 px-3 rounded-xl border border-slate-200 bg-white hover:bg-emerald-50 hover:border-emerald-300 text-slate-700 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FileUp className="w-3.5 h-3.5 text-emerald-600" />
                导入恢复备份
              </button>
              <button
                type="button"
                onClick={() => void handleExportDiagnostics()}
                className="py-2 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5 text-slate-500" />
                导出脱敏诊断包
              </button>
            </div>
            {backupMsg && <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-emerald-800">{backupMsg}</div>}
          </section>

          {/* 4. 可选 AI 助手（C 端零理解门槛三件套：中文名 + 悬浮解释 + 1-2-3 步实操指引 + 测试连接） */}
          <section className="space-y-3 pt-4 border-t border-slate-100">
            <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              4. 疑难公告 AI 复核助手（完全可选，不填也能 100% 正常使用）
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.aiEnabled}
                onChange={(e) => setForm({ ...form, aiEnabled: e.target.checked })}
                className="rounded"
              />
              <span className="text-slate-700">
                开启后，在详情页可一键「让 AI 帮我逐条核对这篇公告」并自动补全复杂截止时间
              </span>
            </label>

            {form.aiEnabled && (
              <div className="space-y-3 bg-indigo-50/50 p-3.5 rounded-xl border border-indigo-100">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-500">一键填入常用平台：</span>
                  {AI_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setForm({ ...form, aiBaseUrl: p.baseUrl, aiModel: p.model })}
                      className="px-2 py-1 rounded-lg bg-white border border-indigo-200 hover:bg-indigo-100 text-indigo-800 text-[11px] font-medium cursor-pointer"
                    >
                      {p.label.split('（')[0]}
                    </button>
                  ))}
                </div>

                {matchedPreset && (
                  <div className="rounded-lg bg-white/90 border border-indigo-100 px-3 py-2 text-[11px] text-slate-600">
                    <strong className="text-indigo-800">获取密钥 3 步指引：</strong>
                    {matchedPreset.steps}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <div className="flex items-center mb-1">
                      <label htmlFor="ai-base-url" className="text-slate-700 font-medium">
                        接口网址（Base URL）
                      </label>
                      <TermTooltip
                        title="接口网址"
                        content="就是大模型平台用来接收提问的官方网址，点上方快捷按钮会自动帮你填好，一般不用手改。"
                      />
                    </div>
                    <input
                      id="ai-base-url"
                      value={form.aiBaseUrl}
                      onChange={(e) => setForm({ ...form, aiBaseUrl: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <div className="flex items-center mb-1">
                      <label htmlFor="ai-model" className="text-slate-700 font-medium">
                        模型名称（Model）
                      </label>
                      <TermTooltip
                        title="模型名称"
                        content="指定请哪位 AI 助手来帮你核对公告，例如 deepseek-chat 或 qwen-plus。"
                      />
                    </div>
                    <input
                      id="ai-model"
                      value={form.aiModel}
                      onChange={(e) => setForm({ ...form, aiModel: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <div className="flex items-center mb-1">
                      <label htmlFor="ai-key" className="text-slate-700 font-medium">
                        访问密钥（API Key）
                      </label>
                      <TermTooltip
                        title="访问密钥"
                        content="你在平台后台申请的专属通行证（通常以 sk- 开头），软件会用 Windows 系统加密锁在本机，绝不上传。"
                      />
                    </div>
                    <input
                      id="ai-key"
                      type="password"
                      value={newAiKey}
                      onChange={(e) => setNewAiKey(e.target.value)}
                      placeholder={
                        form.hasAiApiKey
                          ? `已安全加密保存 (${form.aiApiKeyMasked || '****'})，重填则覆盖`
                          : '粘贴 sk-... 密钥'
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={testingAi}
                      onClick={() => void handleTestAi()}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 text-white font-bold flex items-center gap-1 cursor-pointer"
                    >
                      {testingAi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      测试连接
                    </button>
                    {form.hasAiApiKey && (
                      <button
                        type="button"
                        onClick={() => void handleClearAiKey()}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 text-slate-600 font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        清除已存密钥
                      </button>
                    )}
                  </div>
                  {aiTestMsg && (
                    <span className={`font-medium ${aiTestMsg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>
                      {aiTestMsg.text}
                    </span>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 5. 软件在线更新（维护者模式默认隐藏，连点顶部版本号 5 次解锁） */}
          <section className="space-y-3 pt-4 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                <RefreshCw className="w-4 h-4 text-emerald-600" />
                5. 软件自动更新
              </div>
              <button
                type="button"
                disabled={checking}
                onClick={() => void handleCheckUpdate()}
                className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                立即检查更新
              </button>
            </div>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.autoCheckUpdateOnStart}
                onChange={(e) => setForm({ ...form, autoCheckUpdateOnStart: e.target.checked })}
                className="rounded"
              />
              <span className="text-slate-700">每次打开软件自动检查新版本与最新招聘网站清单（全程官方数字签名校验）</span>
            </label>

            {maintainerUnlocked && (
              <div className="space-y-2.5 pt-2">
                <label className="flex items-start gap-2.5 cursor-pointer bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <input
                    type="checkbox"
                    checked={form.maintainerMode}
                    onChange={(e) => setForm({ ...form, maintainerMode: e.target.checked })}
                    className="mt-0.5 rounded"
                  />
                  <div>
                    <div className="font-bold text-slate-800 flex items-center gap-1">
                      <Wrench className="w-3.5 h-3.5" />
                      开启维护者工作台（仅软件维护人使用）
                    </div>
                    <div className="text-slate-500">管理 290 个采集站点健康状态与签名推送。</div>
                  </div>
                </label>

                {form.maintainerMode && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                    <div>
                      <label className="text-slate-600 block mb-1">发布仓库</label>
                      <input
                        value={form.updateRepo}
                        onChange={(e) => setForm({ ...form, updateRepo: e.target.value })}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="text-slate-600 block mb-1">可选国内加速域名（须 HTTPS）</label>
                      <input
                        value={form.customMirrorBase}
                        onChange={(e) => setForm({ ...form, customMirrorBase: e.target.value })}
                        placeholder="留空则自动多镜像切换"
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-200/70 cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <Save className="w-4 h-4" />
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
};
