import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, Save, Shield, Sparkles, Wrench, X } from 'lucide-react';
import { AppSettings } from '@shared/types';
import { SHANDONG_REGIONS } from '@shared/shandong-regions';

interface Props {
  open: boolean;
  settings: AppSettings;
  appVersion: string;
  rulesVersion: string;
  onClose: () => void;
  onSave: (patch: Partial<AppSettings>) => Promise<void>;
  onCheckUpdateNow: () => Promise<void>;
}

export const SettingsModal: React.FC<Props> = ({
  open,
  settings,
  appVersion,
  rulesVersion,
  onClose,
  onSave,
  onCheckUpdateNow,
}) => {
  const [form, setForm] = useState<AppSettings>(settings);
  const [checking, setChecking] = useState(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setForm(settings);
    }
    wasOpenRef.current = open;
  }, [open, settings]);

  if (!open) return null;

  const toggleFavCity = (city: string) => {
    const has = form.favoriteCities.includes(city);
    const next = has
      ? form.favoriteCities.filter((c) => c !== city)
      : [...form.favoriteCities, city];
    setForm({ ...form, favoriteCities: next });
  };

  const handleSave = async () => {
    await onSave(form);
    onClose();
  };

  const handleCheck = async () => {
    setChecking(true);
    try {
      await onSave(form);
      await onCheckUpdateNow();
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col max-h-[86vh] overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">软件设置</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              软件版本 v{appVersion} ｜ 网址规则库 v{rulesVersion}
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
            <div className="font-bold text-slate-900 text-sm">1. 重点关注城市（点刷新时优先 20 秒扫完）</div>
            <p className="text-slate-500">
              选出您或家人最想去的城市，点击刷新时会优先扫这些城市及下属所有区县，第一时间出结果。
            </p>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {SHANDONG_REGIONS.map((r) => {
                const active = form.favoriteCities.includes(r.city);
                return (
                  <button
                    key={r.city}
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

          {/* 2. 网络与自动巡检 */}
          <section className="space-y-3 pt-4 border-t border-slate-100">
            <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-blue-600" />
              2. 网络防断连与定时刷新
            </div>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={form.bypassProxyForDomestic}
                onChange={(e) => setForm({ ...form, bypassProxyForDomestic: e.target.checked })}
                className="mt-0.5 rounded"
              />
              <div>
                <div className="font-semibold text-slate-800">政府和高校官网强制走国内直连（推荐开启）</div>
                <div className="text-slate-500">
                  很多山东政府和高校官网会拦截海外代理 IP；打开此选项后，即使电脑开着代理软件也能稳定刷新。
                </div>
              </div>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-slate-700 font-medium block mb-1">后台自动巡检间隔</label>
                <select
                  value={form.autoCrawlIntervalHours}
                  onChange={(e) => setForm({ ...form, autoCrawlIntervalHours: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                >
                  <option value={0}>关闭（仅手动点击刷新）</option>
                  <option value={2}>每 2 小时自动刷新重点城市</option>
                  <option value={4}>每 4 小时自动刷新重点城市（推荐）</option>
                  <option value={8}>每 8 小时自动刷新一次</option>
                </select>
              </div>
              <div>
                <label className="text-slate-700 font-medium block mb-1">同时抓取网站数（速度控制）</label>
                <select
                  value={form.concurrency}
                  onChange={(e) => setForm({ ...form, concurrency: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2"
                >
                  <option value={6}>温和模式（6 并发，老电脑省流量）</option>
                  <option value={12}>均衡模式（12 并发，推荐）</option>
                  <option value={18}>极速模式（18 并发，带宽好时选）</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.notifyOnUrgentOrNew}
                onChange={(e) => setForm({ ...form, notifyOnUrgentOrNew: e.target.checked })}
                className="rounded"
              />
              <span className="text-slate-700">后台发现新招聘公告时，在电脑右下角弹窗提醒</span>
            </label>
          </section>

          {/* 3. 热更新与维护者模式 */}
          <section className="space-y-3 pt-4 border-t border-slate-100">
            <div className="flex items-center justify-between">
              <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                <Wrench className="w-4 h-4 text-emerald-600" />
                3. 自动热更新与维护者设置
              </div>
              <button
                disabled={checking}
                onClick={handleCheck}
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
              <span className="text-slate-700">每次打开软件自动检查规则库与新版本，有更新立即弹窗提示（免翻墙）</span>
            </label>

            <label className="flex items-start gap-2.5 cursor-pointer bg-slate-50 border border-slate-200 rounded-xl p-3">
              <input
                type="checkbox"
                checked={form.maintainerMode}
                onChange={(e) => setForm({ ...form, maintainerMode: e.target.checked })}
                className="mt-0.5 rounded"
              />
              <div>
                <div className="font-bold text-slate-800">开启「维护者中心」（仅软件维护人开启）</div>
                <div className="text-slate-500">
                  开启后顶部会出现「维护者中心」入口，可以查看全山东 290 个网站的体检状态、增改失效网址，并一键向所有亲属电脑发布规则热更新。平时发给亲属时保持关闭即可。
                </div>
              </div>
            </label>

            {form.maintainerMode && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div>
                  <label className="text-slate-600 block mb-1">更新发布仓库（GitHub）</label>
                  <input
                    value={form.updateRepo}
                    onChange={(e) => setForm({ ...form, updateRepo: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-600 block mb-1">可选自有国内加速域名（留空则自动多镜像切换）</label>
                  <input
                    value={form.customMirrorBase}
                    onChange={(e) => setForm({ ...form, customMirrorBase: e.target.value })}
                    placeholder="如 https://update.yourdomain.com"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
            )}
          </section>

          {/* 4. 可选 AI 增强 */}
          <section className="space-y-3 pt-4 border-t border-slate-100">
            <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              4. 疑难公告 AI 辅助识别（完全可选，不填也能 100% 正常使用）
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.aiEnabled}
                onChange={(e) => setForm({ ...form, aiEnabled: e.target.checked })}
                className="rounded"
              />
              <span className="text-slate-700">
                遇到正文不规范的截止日期自动让 AI 看一眼，同时在公告详情里解锁「让 AI 帮我逐条核对这篇公告」按钮
              </span>
            </label>
            {form.aiEnabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-indigo-50/50 p-3 rounded-xl border border-indigo-100">
                <div>
                  <label className="text-slate-600 block mb-1">接口地址</label>
                  <input
                    value={form.aiBaseUrl}
                    onChange={(e) => setForm({ ...form, aiBaseUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-600 block mb-1">模型名</label>
                  <input
                    value={form.aiModel}
                    onChange={(e) => setForm({ ...form, aiModel: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="text-slate-600 block mb-1">API Key</label>
                  <input
                    type="password"
                    value={form.aiApiKey}
                    onChange={(e) => setForm({ ...form, aiApiKey: e.target.value })}
                    placeholder="sk-..."
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-200/70 cursor-pointer"
          >
            取消
          </button>
          <button
            onClick={handleSave}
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
