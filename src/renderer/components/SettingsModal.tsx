import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Download,
  FileUp,
  Info,
  KeyRound,
  Loader2,
  MapPin,
  Monitor,
  Moon,
  RefreshCw,
  Save,
  ScanText,
  Shield,
  Sparkles,
  Sun,
  Wrench,
  X,
} from 'lucide-react';
import { AppSettings, OcrCapabilityInfo } from '@shared/types';
import { SHANDONG_REGIONS } from '@shared/shandong-regions';
import { TermTooltip } from './TermTooltip';
import { SelectMenu } from './ui/SelectMenu';
import { Switch } from './ui/Switch';

type SettingsSectionKey = 'general' | 'guardian' | 'backup' | 'ai' | 'about';

interface Props {
  open: boolean;
  settings: AppSettings;
  appVersion: string;
  rulesVersion: string;
  totalSources?: number;
  themeMode: 'light' | 'system' | 'dark';
  density: 'standard' | 'compact';
  onChangeTheme: (theme: 'light' | 'system' | 'dark') => void;
  onChangeDensity: (density: 'standard' | 'compact') => void;
  onClose: () => void;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onCheckUpdateNow: () => Promise<void>;
  onSettingsUpdated: (next: AppSettings) => void;
  onBackupRestored: () => Promise<void>;
}

const AI_PRESETS = [
  {
    label: 'DeepSeek 官方（推荐）',
    shortName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    steps: '1. 访问 platform.deepseek.com 登录；2. 点击左侧「API keys」新建密钥；3. 复制 sk- 开头的密钥粘贴到下方。',
  },
  {
    label: '通义千问（阿里云百炼）',
    shortName: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    steps: '1. 访问 bailian.console.aliyun.com；2. 右上角「API-KEY」创建新密钥；3. 复制粘贴到下方。',
  },
  {
    label: '智谱清言（免费额度友好）',
    shortName: '智谱清言',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4-flash',
    steps: '1. 访问 open.bigmodel.cn 登录；2. 点击右上角「API密钥」复制；3. 粘贴到下方即可。',
  },
];

/**
 * 商业桌面标准「左分类导航 + 右分组设置」弹窗（告别旧版 600 行单栏长滚动）：
 * - 完整保留草稿隔离（wasOpenRef）与 C 端三件套指引
 * - P2-03：导入个人备份后立即同步重载全量状态并刷新草稿，绝不被旧草稿覆盖
 */
export const SettingsModal: React.FC<Props> = ({
  open,
  settings,
  appVersion,
  rulesVersion,
  totalSources,
  themeMode,
  density,
  onChangeTheme,
  onChangeDensity,
  onClose,
  onSave,
  onCheckUpdateNow,
  onSettingsUpdated,
  onBackupRestored,
}) => {
  const [section, setSection] = useState<SettingsSectionKey>('general');
  const [form, setForm] = useState<AppSettings>(settings);
  const [newAiKey, setNewAiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [aiTestMsg, setAiTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [ocrCap, setOcrCap] = useState<OcrCapabilityInfo | null>(null);
  const [probingOcr, setProbingOcr] = useState(false);
  const [backupMsg, setBackupMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [versionClicks, setVersionClicks] = useState(0);
  const [maintainerUnlocked, setMaintainerUnlocked] = useState(settings.maintainerMode);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setForm(settings);
      setNewAiKey('');
      setAiTestMsg(null);
      setBackupMsg(null);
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
    setSaving(true);
    try {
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
        try {
          const updated = await window.radarApi.updateSecret('aiApiKey', newAiKey.trim());
          onSettingsUpdated(updated);
        } catch (secretErr) {
          setSection('ai');
          setAiTestMsg({
            ok: false,
            text: `AI 密钥加密保存失败：${secretErr instanceof Error ? secretErr.message : String(secretErr)}`,
          });
          return;
        }
      }
      onClose();
    } catch {
      // error toast already displayed by parent
    } finally {
      setSaving(false);
    }
  };

  const handleClearAiKey = async () => {
    try {
      const updated = await window.radarApi.updateSecret('aiApiKey', '');
      onSettingsUpdated(updated);
      setForm((prev) => ({ ...prev, hasAiApiKey: false, aiApiKeyMasked: '' }));
      setNewAiKey('');
      setAiTestMsg({ ok: true, text: '已立即清除本机保存的 AI 密钥（即时生效）' });
    } catch (e) {
      setAiTestMsg({ ok: false, text: `清除失败：${e instanceof Error ? e.message : String(e)}` });
    }
  };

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
    } catch {
      // ignore probe failure
    } finally {
      setProbingOcr(false);
    }
  };

  const handleExportBackup = async () => {
    setBackupMsg(null);
    try {
      const res = await window.radarApi.exportPersonalBackup();
      if (!res.canceled) {
        setBackupMsg({
          ok: true,
          text: '已导出个人条件、亲友试算、收藏、进度与笔记备份（不含任何密钥）。',
        });
      }
    } catch (e) {
      setBackupMsg({ ok: false, text: `导出备份失败：${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const handleImportBackup = async () => {
    setBackupMsg(null);
    try {
      const res = await window.radarApi.importPersonalBackup();
      if (!res.canceled) {
        const freshCfg = await window.radarApi.getSettings();
        setForm(freshCfg);
        await onBackupRestored();
        setBackupMsg({
          ok: true,
          text: `恢复成功！已同步 ${res.restoredTrackers || 0} 条报考进度、${res.restoredPositions || 0} 个星标岗位与 ${res.restoredNotes || 0} 条收藏/笔记。`,
        });
      }
    } catch (e) {
      setBackupMsg({ ok: false, text: `恢复失败：${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const handleExportDiagnostics = async () => {
    setBackupMsg(null);
    try {
      const res = await window.radarApi.exportDiagnostics();
      if (!res.canceled) {
        setBackupMsg({
          ok: true,
          text: '已导出脱敏运行诊断包（自动剔除个人档案、笔记和密钥），可放心发给维护者排错。',
        });
      }
    } catch (e) {
      setBackupMsg({ ok: false, text: `导出诊断失败：${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const sourceCountDisplay = totalSources && totalSources > 0 ? totalSources : 290;

  const matchedPreset = AI_PRESETS.find((p) => {
    try {
      return form.aiBaseUrl.includes(new URL(p.baseUrl).hostname);
    } catch {
      return false;
    }
  });

  const navItems: Array<{ key: SettingsSectionKey; label: string; icon: React.ReactNode }> = [
    { key: 'general', label: '外观与城市', icon: <MapPin className="w-4 h-4" /> },
    { key: 'guardian', label: '守护与刷新', icon: <Bell className="w-4 h-4" /> },
    { key: 'backup', label: '识图与备份', icon: <ScanText className="w-4 h-4" /> },
    { key: 'ai', label: 'AI 复核助手', icon: <Sparkles className="w-4 h-4" /> },
    { key: 'about', label: '更新与关于', icon: <Info className="w-4 h-4" /> },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="软件设置"
      className="fixed inset-x-0 top-[40px] bottom-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[780px] h-[560px] max-h-[85vh] rounded-2xl bg-white shadow-modal border border-slate-200/90 flex flex-col overflow-hidden animate-fade-in">
        {/* 顶部标题条 */}
        <div className="px-5 h-13 border-b border-slate-200/85 bg-[#FAFBFD] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <h2 className="text-[15px] font-semibold text-[#0F172A]">软件设置</h2>
            <span
              className="text-[12px] text-[#5B677A] select-none cursor-default tabular-nums"
              onClick={() => {
                setVersionClicks((cur) => {
                  const next = cur + 1;
                  if (next >= 5) {
                    setMaintainerUnlocked(true);
                    setSection('about');
                  }
                  return next;
                });
              }}
              title="软件版本信息"
            >
              v{appVersion} · 网址库 v{rulesVersion}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#5B677A] hover:bg-slate-200/70 hover:text-[#0F172A] cursor-pointer"
            aria-label="关闭设置"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 主体：左分类导栏 + 右设置区 */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <nav className="w-[184px] bg-[#F3F5F8] border-r border-slate-200/80 p-2.5 space-y-0.5 shrink-0 overflow-y-auto">
            {navItems.map((it) => {
              const active = section === it.key;
              return (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => setSection(it.key)}
                  className={`w-full h-9 px-3 rounded-[9px] flex items-center gap-2.5 text-[12.5px] transition-colors cursor-pointer ${
                    active
                      ? 'bg-white text-[#1D4ED8] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.06)]'
                      : 'text-[#475569] hover:bg-black/[0.04] hover:text-[#0F172A] font-medium'
                  }`}
                >
                  <span className={active ? 'text-[#1D4ED8]' : 'text-[#5B677A]'}>{it.icon}</span>
                  <span>{it.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 overflow-y-auto p-6 space-y-5 text-[12.5px]">
            {section === 'general' && (
              <div className="space-y-5">
                {/* 外观主题与阅读密度（点击即时生效并自动记忆） */}
                <div className="space-y-3 pb-4 border-b border-slate-100">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[#0F172A]">外观主题与列表密度</h3>
                    <p className="text-[12px] text-[#5B677A] mt-0.5">
                      即时生效并自动记住，夜间刷公告可随时切至深色护眼模式。
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <div className="text-[12px] font-medium text-[#334155]">界面主题</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {([
                          { key: 'light', label: '浅色', icon: <Sun className="w-3.5 h-3.5" /> },
                          { key: 'system', label: '跟随系统', icon: <Monitor className="w-3.5 h-3.5" /> },
                          { key: 'dark', label: '深色护眼', icon: <Moon className="w-3.5 h-3.5" /> },
                        ] as const).map((opt) => {
                          const active = themeMode === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => onChangeTheme(opt.key)}
                              className={`h-8 px-2 rounded-lg border text-[12px] font-medium inline-flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8] font-semibold'
                                  : 'bg-white border-slate-200/90 text-[#334155] hover:bg-[#F8F9FB]'
                              }`}
                            >
                              {opt.icon}
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-[12px] font-medium text-[#334155]">列表信息密度</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {([
                          { key: 'standard', label: '标准舒适' },
                          { key: 'compact', label: '紧凑高密' },
                        ] as const).map((opt) => {
                          const active = density === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => onChangeDensity(opt.key)}
                              className={`h-8 px-2.5 rounded-lg border text-[12px] font-medium transition-colors cursor-pointer ${
                                active
                                  ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8] font-semibold'
                                  : 'bg-white border-slate-200/90 text-[#334155] hover:bg-[#F8F9FB]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <h3 className="text-[14px] font-semibold text-[#0F172A]">重点关注地市</h3>
                  <p className="text-[12px] text-[#5B677A] mt-0.5">
                    勾选你想优先盯紧的山东地市，点击「极速刷新」时 20 秒内优先完成省直与这些城市的扫描。
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {SHANDONG_REGIONS.map((r) => {
                    const active = form.favoriteCities.includes(r.city);
                    return (
                      <button
                        key={r.city}
                        type="button"
                        onClick={() => toggleFavCity(r.city)}
                        className={`h-8 px-3.5 rounded-lg border text-[12.5px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8] font-semibold'
                            : 'bg-white border-slate-200/90 text-[#334155] hover:bg-[#F8F9FB]'
                        }`}
                      >
                        {active ? '✓ ' : ''}
                        {r.city}
                      </button>
                    );
                  })}
                </div>
                <div className="rounded-xl bg-[#FAFBFD] border border-slate-200/80 p-3.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-[#0F172A]">政府和高校官网优先国内直连（推荐）</div>
                    <div className="text-[12px] text-[#5B677A] mt-0.5">
                      电脑同时开着加速或代理软件时，自动绕开代理稳定抓取山东各地政府官网。
                    </div>
                  </div>
                  <Switch
                    checked={form.bypassProxyForDomestic}
                    onChange={(v) => setForm({ ...form, bypassProxyForDomestic: v })}
                    ariaLabel="政府和高校官网优先国内直连"
                  />
                </div>
              </div>
            )}

            {section === 'guardian' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-[14px] font-semibold text-[#0F172A]">托盘守护、提醒与自动刷新</h3>
                  <p className="text-[12px] text-[#5B677A] mt-0.5">
                    控制软件关闭后的驻留方式、考试截止前桌面提醒以及后台巡检频率。
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200/85 divide-y divide-slate-100 bg-white overflow-hidden">
                  <div className="p-3.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#0F172A]">点关闭（×）时缩至右下角托盘继续提醒</div>
                      <div className="text-[12px] text-[#5B677A] mt-0.5">
                        在报名截止前 24h / 6h、缴费截止前 12h 及笔面试前 1 天自动提醒；关闭此开关则点 × 直接退出。
                      </div>
                    </div>
                    <Switch
                      checked={form.minimizeToTrayOnClose !== false}
                      onChange={(v) => setForm({ ...form, minimizeToTrayOnClose: v })}
                      ariaLabel="关闭时缩至托盘"
                    />
                  </div>
                  <div className="p-3.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#0F172A]">开机后在托盘静默运行</div>
                      <div className="text-[12px] text-[#5B677A] mt-0.5">
                        开启后开机不弹大窗打扰，只在后台盯紧你的报考日程。
                      </div>
                    </div>
                    <Switch
                      checked={Boolean(form.launchAtStartup)}
                      onChange={(v) => setForm({ ...form, launchAtStartup: v })}
                      ariaLabel="开机静默启动"
                    />
                  </div>
                  <div className="p-3.5 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[#0F172A]">发现匹配新公告或临近截止时弹窗提醒</div>
                      <div className="text-[12px] text-[#5B677A] mt-0.5">
                        通过 Windows 系统右下角通知提醒，点击通知直达对应公告。
                      </div>
                    </div>
                    <Switch
                      checked={form.notifyOnUrgentOrNew}
                      onChange={(v) => setForm({ ...form, notifyOnUrgentOrNew: v })}
                      ariaLabel="桌面通知提醒"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="text-[#334155] font-medium block mb-1.5">后台自动刷新频率</label>
                    <SelectMenu
                      size="md"
                      value={String(form.autoCrawlIntervalHours)}
                      onChange={(v) => setForm({ ...form, autoCrawlIntervalHours: Number(v) })}
                      className="w-full"
                      options={[
                        { value: '0', label: '关闭（仅手动点击刷新）' },
                        { value: '2', label: '每 2 小时极速刷新' },
                        { value: '4', label: '每 4 小时极速刷新（推荐）' },
                        { value: '8', label: '每 8 小时刷新一次' },
                      ]}
                    />
                  </div>
                  <div>
                    <label className="text-[#334155] font-medium block mb-1.5">刷新并发档位</label>
                    <SelectMenu
                      size="md"
                      value={String(form.concurrency)}
                      onChange={(v) => setForm({ ...form, concurrency: Number(v) })}
                      className="w-full"
                      options={[
                        { value: '6', label: '温和省电（老电脑推荐）' },
                        { value: '12', label: '均衡速度（推荐）' },
                        { value: '18', label: '极速模式（宽带较好）' },
                      ]}
                    />
                  </div>
                </div>
              </div>
            )}

            {section === 'backup' && (
              <div className="space-y-5">
                <div className="space-y-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[#0F172A]">本机免费长图识图</h3>
                    <p className="text-[12px] text-[#5B677A] mt-0.5">
                      调用 Windows 系统自带中文识别引擎提取招聘长图文字，全程离线免费。
                    </p>
                  </div>
                  <div className="rounded-xl border border-slate-200/85 bg-[#FAFBFD] p-4 flex items-center justify-between gap-3">
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-medium text-[#0F172A]">启用本机免费识图</div>
                      <div className="text-[12px] text-[#5B677A]">
                        {ocrCap
                          ? ocrCap.available
                            ? `✓ 本机已就绪（支持语言：${ocrCap.language || '简体中文'}）`
                            : '未检测到系统简体中文识图包，仍可在详情页高清缩放查看原图'
                          : '正在检测系统识图组件...'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        disabled={probingOcr}
                        onClick={() => void handleReprobeOcr()}
                        className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#334155] text-[12px] font-medium cursor-pointer"
                      >
                        {probingOcr ? '检测中...' : '重新检测'}
                      </button>
                      <Switch
                        checked={form.enableLocalOcr !== false}
                        onChange={(v) => setForm({ ...form, enableLocalOcr: v })}
                        ariaLabel="启用本机免费识图"
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-3 pt-4 border-t border-slate-100">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[#0F172A]">个人数据备份与排错</h3>
                    <p className="text-[12px] text-[#5B677A] mt-0.5">
                      换电脑或重装系统前可一键导出备份（含个人条件、亲友试算、收藏、进度与笔记，绝不含任何密钥）。
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleExportBackup()}
                      className="h-10 px-3 rounded-xl border border-slate-200/90 bg-white hover:bg-[#EEF3FF] hover:border-blue-200 text-[#0F172A] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <Download className="w-4 h-4 text-[#1D4ED8]" />
                      导出个人备份
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleImportBackup()}
                      className="h-10 px-3 rounded-xl border border-slate-200/90 bg-white hover:bg-emerald-50 hover:border-emerald-200 text-[#0F172A] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <FileUp className="w-4 h-4 text-emerald-600" />
                      导入恢复备份
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportDiagnostics()}
                      className="h-10 px-3 rounded-xl border border-slate-200/90 bg-white hover:bg-[#F3F5F8] text-[#475569] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <Shield className="w-4 h-4 text-[#5B677A]" />
                      导出脱敏诊断
                    </button>
                  </div>
                  {backupMsg && (
                    <div
                      className={`rounded-xl border px-3.5 py-2.5 text-[12px] ${
                        backupMsg.ok
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          : 'bg-rose-50 border-rose-200 text-rose-800'
                      }`}
                    >
                      {backupMsg.text}
                    </div>
                  )}
                </div>
              </div>
            )}

            {section === 'ai' && (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[#0F172A]">疑难公告 AI 复核助手</h3>
                    <p className="text-[12px] text-[#5B677A] mt-0.5">
                      完全可选，不填也能 100% 正常使用；开启后可在公告详情一键请大模型逐条复核复杂条款。
                    </p>
                  </div>
                  <Switch
                    checked={form.aiEnabled}
                    onChange={(v) => setForm({ ...form, aiEnabled: v })}
                    ariaLabel="开启 AI 复核助手"
                  />
                </div>

                {!form.aiEnabled && (
                  <div className="rounded-xl bg-[#FAFBFD] border border-slate-200/85 p-4 space-y-2.5 text-[12px] text-[#475569]">
                    <div className="font-semibold text-[#0F172A]">不开启也能 100% 免费使用全部核心功能</div>
                    <ul className="space-y-1.5 list-disc pl-4 leading-relaxed">
                      <li>全省 {sourceCountDisplay} 个官方站点抓取、教育部专业大类匹配、岗位表自动拆解和本机免费识图均离线运行，无需任何接口密钥。</li>
                      <li>仅在遇到措辞特别复杂的公告（如特殊加分、定向条件或长篇补充说明）时，可按需开启本开关，在公告详情页一键请大模型辅助复核。</li>
                      <li>支持 DeepSeek、通义千问、智谱、豆包、Kimi 等平台，你的访问密钥仅使用 Windows 系统安全库加密保存在本机。</li>
                    </ul>
                  </div>
                )}

                {form.aiEnabled && (
                  <div className="space-y-3.5 rounded-xl bg-[#FAFBFD] border border-slate-200/85 p-4">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12px] text-[#5B677A]">快捷填入平台：</span>
                      {AI_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => {
                            setForm({ ...form, aiBaseUrl: p.baseUrl, aiModel: p.model });
                            setAiTestMsg(null);
                          }}
                          className="h-7 px-2.5 rounded-lg bg-white border border-slate-200 hover:border-[#1D4ED8]/50 hover:text-[#1D4ED8] text-[#334155] text-[12px] font-medium cursor-pointer transition-colors"
                        >
                          {p.shortName}
                        </button>
                      ))}
                    </div>

                    {matchedPreset && (
                      <div className="rounded-lg bg-white border border-blue-200/75 px-3 py-2 text-[12px] text-[#334155]">
                        <strong className="text-[#1D4ED8] font-semibold">获取密钥 3 步指引：</strong>
                        {matchedPreset.steps}
                      </div>
                    )}

                    <div className="space-y-3">
                      <div>
                        <div className="flex items-center mb-1">
                          <label htmlFor="ai-base-url" className="text-[#334155] font-medium text-[12px]">
                            接口网址（Base URL）
                          </label>
                          <TermTooltip
                            title="接口网址"
                            content="大模型平台接收提问的官方网址，点上方快捷按钮会自动填好，一般无需手改。"
                          />
                        </div>
                        <input
                          id="ai-base-url"
                          value={form.aiBaseUrl}
                          onChange={(e) => setForm({ ...form, aiBaseUrl: e.target.value })}
                          className="w-full h-8 rounded-lg border border-slate-200 bg-white px-3 font-mono text-[12px] focus:outline-none focus:border-[#1D4ED8]"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <div className="flex items-center mb-1">
                            <label htmlFor="ai-model" className="text-[#334155] font-medium text-[12px]">
                              模型名称（Model）
                            </label>
                            <TermTooltip
                              title="模型名称"
                              content="指定具体使用的 AI 模型代号，如 deepseek-chat 或 qwen-plus。"
                            />
                          </div>
                          <input
                            id="ai-model"
                            value={form.aiModel}
                            onChange={(e) => setForm({ ...form, aiModel: e.target.value })}
                            className="w-full h-8 rounded-lg border border-slate-200 bg-white px-3 font-mono text-[12px] focus:outline-none focus:border-[#1D4ED8]"
                          />
                        </div>

                        <div>
                          <div className="flex items-center mb-1">
                            <label htmlFor="ai-key" className="text-[#334155] font-medium text-[12px]">
                              访问密钥（API Key）
                            </label>
                            <TermTooltip
                              title="访问密钥"
                              content="平台后台申请的专属密钥（通常以 sk- 开头），由 Windows 系统加密存在本机，切换接口地址时绝不跨平台复用。"
                            />
                          </div>
                          <input
                            id="ai-key"
                            type="password"
                            value={newAiKey}
                            onChange={(e) => setNewAiKey(e.target.value)}
                            placeholder={
                              form.hasAiApiKey
                                ? `已加密保存 (${form.aiApiKeyMasked || '****'})，重填覆盖`
                                : '粘贴 sk-... 密钥'
                            }
                            className="w-full h-8 rounded-lg border border-slate-200 bg-white px-3 font-mono text-[12px] focus:outline-none focus:border-[#1D4ED8]"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={testingAi}
                          onClick={() => void handleTestAi()}
                          className="h-8 px-3.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {testingAi ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                          测试连接
                        </button>
                        {form.hasAiApiKey && (
                          <button
                            type="button"
                            onClick={() => void handleClearAiKey()}
                            className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 text-[#475569] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            清除密钥
                          </button>
                        )}
                      </div>
                      {aiTestMsg && (
                        <span className={`text-[12px] font-medium ${aiTestMsg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {aiTestMsg.text}
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {section === 'about' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200/85 bg-[#FAFBFD] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-[14px] font-semibold text-[#0F172A]">齐鲁编制雷达 v{appVersion}</div>
                    <div className="text-[12px] text-[#5B677A] mt-0.5 tabular-nums">
                      当前山东官方网址库：v{rulesVersion} · 官方数字签名安全校验
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={checking}
                    onClick={() => void handleCheckUpdate()}
                    className="h-8 px-3.5 rounded-lg bg-white border border-slate-200 hover:bg-[#EEF3FF] hover:border-blue-200 hover:text-[#1D4ED8] text-[#0F172A] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                    立即检查更新
                  </button>
                </div>

                <div className="rounded-xl border border-slate-200/85 bg-white p-3.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-medium text-[#0F172A]">启动时自动检查新版本与网站目录</div>
                    <div className="text-[12px] text-[#5B677A] mt-0.5">
                      后台自动静默校验官方签名，备好后一键 1 秒切换，不丢任何个人记录。
                    </div>
                  </div>
                  <Switch
                    checked={form.autoCheckUpdateOnStart}
                    onChange={(v) => setForm({ ...form, autoCheckUpdateOnStart: v })}
                    ariaLabel="启动自动检查更新"
                  />
                </div>

                {maintainerUnlocked && (
                  <div className="space-y-3 pt-2 border-t border-slate-100">
                    <div className="rounded-xl border border-slate-200/85 bg-[#FAFBFD] p-3.5 flex items-center justify-between gap-4">
                      <div>
                        <div className="font-semibold text-[#0F172A] flex items-center gap-1.5">
                          <Wrench className="w-3.5 h-3.5 text-[#1D4ED8]" />
                          开启维护者工作台
                        </div>
                        <div className="text-[12px] text-[#5B677A] mt-0.5">
                          管理 {sourceCountDisplay} 个采集站点健康体检与官方签名发版。
                        </div>
                      </div>
                      <Switch
                        checked={form.maintainerMode}
                        onChange={(v) => setForm({ ...form, maintainerMode: v })}
                        ariaLabel="开启维护者工作台"
                      />
                    </div>

                    {form.maintainerMode && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-[#FAFBFD] p-3.5 border border-slate-200/85">
                        <div>
                          <label className="text-[#5B677A] block mb-1 text-[12px]">发布仓库</label>
                          <input
                            value={form.updateRepo}
                            onChange={(e) => setForm({ ...form, updateRepo: e.target.value })}
                            className="w-full h-8 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[12px]"
                          />
                        </div>
                        <div>
                          <label className="text-[#5B677A] block mb-1 text-[12px]">可选国内加速域名（HTTPS）</label>
                          <input
                            value={form.customMirrorBase}
                            onChange={(e) => setForm({ ...form, customMirrorBase: e.target.value })}
                            placeholder="留空则自动多镜像切换"
                            className="w-full h-8 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[12px]"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 底部动作栏 */}
        <div className="px-5 py-3 bg-[#FAFBFD] border-t border-slate-200/85 flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-lg text-[12.5px] text-[#475569] hover:bg-slate-200/70 font-medium cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="h-8 px-4 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? '保存中...' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  );
};
