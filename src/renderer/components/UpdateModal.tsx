import React from 'react';
import { Download, RefreshCw, ShieldCheck, Sparkles, X, Zap } from 'lucide-react';
import { AppUpdateInfo, RulesUpdateInfo, UpdateDownloadProgress } from '@shared/types';

interface Props {
  open: boolean;
  rulesUpdate: RulesUpdateInfo | null;
  appUpdate: AppUpdateInfo | null;
  progress: UpdateDownloadProgress | null;
  busy: boolean;
  onClose: () => void;
  onApplyRules: () => void;
  onInstallApp: () => void;
}

function formatPatchSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '约 0.4 MB';
  if (bytes < 1024 * 1024) {
    return `约 ${Math.max(10, Math.round(bytes / 1024))} KB`;
  }
  return `约 ${(bytes / 1048576).toFixed(1)} MB`;
}

function compareVersionStr(a: string, b: string): number {
  const [coreA, preA = ''] = a.replace(/^v/i, '').split('-', 2);
  const [coreB, preB = ''] = b.replace(/^v/i, '').split('-', 2);
  const pa = coreA.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = coreB.split('.').map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  if (preA !== preB) return preA.localeCompare(preB, undefined, { numeric: true });
  return 0;
}

/**
 * 右下角精致桌面级更新浮卡（去除土味大紫蓝渐变横幅，保持克制商业质感）
 */
export const UpdateModal: React.FC<Props> = ({
  open,
  rulesUpdate,
  appUpdate,
  progress,
  busy,
  onClose,
  onApplyRules,
  onInstallApp,
}) => {
  if (!open || (!rulesUpdate?.hasUpdate && !appUpdate?.hasUpdate)) return null;

  const showAppCard = Boolean(appUpdate?.hasUpdate);
  const isHotPatch = Boolean(showAppCard && appUpdate?.updateMode === 'hot_patch');
  const isStagedReady = Boolean(isHotPatch && appUpdate?.stagedReady);
  // 只有当热更包确实内置了 >= 当前最新 rulesUpdate 版本的规则库时，才合并展示；否则允许用户独立秒更网站清单
  const appCoversLatestRules = Boolean(
    showAppCard &&
      isHotPatch &&
      appUpdate?.includedRulesVersion &&
      (!rulesUpdate?.hasUpdate ||
        compareVersionStr(appUpdate.includedRulesVersion, rulesUpdate.latestVersion) >= 0)
  );
  const showRulesCard = Boolean(rulesUpdate?.hasUpdate && (!showAppCard || !appCoversLatestRules));
  const includesRulesUpgrade = appCoversLatestRules;
  const isAnyForce = Boolean(
    (rulesUpdate?.hasUpdate && rulesUpdate.forceUpdate) ||
      (appUpdate?.hasUpdate && appUpdate.forceUpdate)
  );
  const isAnyCanary = Boolean(
    (rulesUpdate?.hasUpdate && rulesUpdate.isCanaryPreview) ||
      (appUpdate?.hasUpdate && appUpdate.isCanaryPreview)
  );

  return (
    <div
      role="dialog"
      aria-label="软件更新通知"
      className="fixed right-5 bottom-5 z-50 w-[400px] max-w-[calc(100vw-2rem)] animate-fade-in"
    >
      <div className="rounded-2xl bg-white shadow-modal border border-slate-200/90 overflow-hidden">
        <div className="flex items-start justify-between px-4 py-3.5 bg-[#FAFBFD] border-b border-slate-200/80 gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#EEF3FF] text-[#1D4ED8] flex items-center justify-center shrink-0 mt-0.5">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[13.5px] font-semibold text-[#0F172A] leading-tight flex items-center gap-1.5 truncate">
                {isAnyForce
                  ? '收到重要版本升级'
                  : isStagedReady
                  ? '新版本已就绪'
                  : '发现新版本可更新'}
                {isAnyCanary && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10.5px] font-medium shrink-0">
                    灰度预览
                  </span>
                )}
              </h2>
              <p className="text-[11.5px] text-[#5B677A] mt-0.5 truncate">
                {isStagedReady
                  ? '点一下 1 秒切换新版，不点的话下次开软件也会自动生效'
                  : '收藏、报考进度与笔记原样保留，升级安全无忧'}
              </p>
            </div>
          </div>
          {!busy && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-[#5B677A] hover:bg-slate-200/70 hover:text-[#0F172A] transition-colors cursor-pointer shrink-0"
              title="暂时收起"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-4 space-y-3 max-h-[60vh] overflow-y-auto">
          {showRulesCard && rulesUpdate && (
            <div className="rounded-xl border border-slate-200/85 bg-[#FAFBFD] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#0F172A]">
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  山东招聘网站清单新版
                </span>
                <span className="text-[11.5px] font-mono bg-white px-2 py-0.5 rounded-md border border-slate-200 text-[#334155] shrink-0 tabular-nums">
                  v{rulesUpdate.currentVersion} → v{rulesUpdate.latestVersion}
                </span>
              </div>
              <p className="text-[12px] text-[#475569] leading-relaxed whitespace-pre-wrap line-clamp-3">
                {rulesUpdate.changelog}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={onApplyRules}
                className="w-full h-9 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${busy && progress?.kind === 'rules' ? 'animate-spin' : ''}`}
                />
                1 秒免重启更新网站清单
              </button>
            </div>
          )}

          {showAppCard && appUpdate && (
            <div className="rounded-xl border border-slate-200/85 bg-[#FAFBFD] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[#0F172A]">
                  {isHotPatch ? (
                    <Zap className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                  )}
                  {isStagedReady
                    ? '轻量新版已备好'
                    : isHotPatch
                    ? '轻量新版可秒级升级'
                    : '软件全量安装包升级'}
                </span>
                <span className="text-[11.5px] font-mono bg-white px-2 py-0.5 rounded-md border border-slate-200 text-[#1D4ED8] shrink-0 tabular-nums">
                  v{appUpdate.currentVersion} → v{appUpdate.latestVersion}
                </span>
              </div>
              <p className="text-[12px] text-[#475569] leading-relaxed whitespace-pre-wrap max-h-24 overflow-y-auto">
                {appUpdate.changelog}
              </p>
              <div className="space-y-1 text-[11.5px] text-[#5B677A]">
                <p className="flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  已通过官方数字签名校验 · 个人数据原样保留
                  {isHotPatch
                    ? ` · ${formatPatchSize(appUpdate.patchSizeBytes)}`
                    : appUpdate.sizeBytes
                    ? ` · 约 ${(appUpdate.sizeBytes / 1048576).toFixed(1)} MB`
                    : ''}
                </p>
                {includesRulesUpgrade && (
                  <p className="text-emerald-700 pl-5">
                    ✓ 本次升级已同步包含最新山东招聘网站清单
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={onInstallApp}
                className="w-full h-9 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12.5px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {isStagedReady ? (
                  <>
                    <Zap className="w-3.5 h-3.5" />
                    立即重启生效（1 秒）
                  </>
                ) : isHotPatch ? (
                  <>
                    <Zap className="w-3.5 h-3.5" />
                    立即下载并秒级升级（{formatPatchSize(appUpdate.patchSizeBytes)}）
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    立即下载并一键升级
                  </>
                )}
              </button>
            </div>
          )}

          {progress && (
            <div className="rounded-xl border border-slate-200/80 bg-[#F8F9FB] p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[#334155] truncate pr-2">{progress.message}</span>
                <span className="font-mono text-[#5B677A] shrink-0 tabular-nums">{progress.percent}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    progress.stage === 'error'
                      ? 'bg-rose-500'
                      : progress.stage === 'done' || progress.stage === 'staged'
                      ? 'bg-emerald-500'
                      : 'bg-[#1D4ED8]'
                  }`}
                  style={{ width: `${Math.max(4, progress.percent)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 bg-[#FAFBFD] border-t border-slate-100 flex items-center justify-between text-[11.5px]">
          <span className="text-[#5B677A]">
            {isStagedReady ? '异常自动回退保护' : '官方离线数字签名校验'}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="px-2.5 py-1 rounded-lg text-[#475569] hover:bg-slate-200/70 disabled:opacity-50 font-medium transition-colors cursor-pointer"
          >
            {isStagedReady ? '下次打开再升' : '稍后再说'}
          </button>
        </div>
      </div>
    </div>
  );
};
