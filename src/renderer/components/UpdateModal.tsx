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

  // 软件新版已自带最新招聘网址库：有软件更新时自动合二为一，不再让用户点两次按钮
  const showAppCard = Boolean(appUpdate?.hasUpdate);
  const showRulesCard = Boolean(rulesUpdate?.hasUpdate && !showAppCard);
  const isHotPatch = Boolean(showAppCard && appUpdate?.updateMode === 'hot_patch');
  const isStagedReady = Boolean(isHotPatch && appUpdate?.stagedReady);
  const includesRulesUpgrade = Boolean(
    showAppCard && (rulesUpdate?.hasUpdate || appUpdate?.includedRulesVersion)
  );

  const isAnyForce = Boolean(
    (rulesUpdate?.hasUpdate && rulesUpdate.forceUpdate) ||
      (appUpdate?.hasUpdate && appUpdate.forceUpdate)
  );
  const isAnyCanary = Boolean(
    (rulesUpdate?.hasUpdate && rulesUpdate.isCanaryPreview) ||
      (appUpdate?.hasUpdate && appUpdate.isCanaryPreview)
  );

  return (
    <div className="fixed right-5 bottom-5 z-50 w-[410px] max-w-[calc(100vw-2rem)] animate-[fadeIn_0.2s_ease-out]">
      <div className="rounded-2xl bg-white shadow-2xl border border-blue-200/90 ring-1 ring-slate-900/5 overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 text-white">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-amber-300 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold leading-tight flex items-center gap-1.5 truncate">
                {isAnyForce
                  ? '收到重要全量升级'
                  : isStagedReady
                  ? '新版本已准备好'
                  : '发现新版本可更新'}
                {isAnyCanary && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-bold shrink-0">
                    灰度预览
                  </span>
                )}
              </h2>
              <p className="text-[11px] text-blue-100 mt-0.5 truncate">
                {isAnyCanary
                  ? '仅维护者模式可见，亲属设备暂不会收到弹窗'
                  : isStagedReady
                  ? '点一下 1 秒切换新版，不点的话下次开软件也自动升级'
                  : '不影响继续看岗位，一步直达最新版本'}
              </p>
            </div>
          </div>
          {!busy && (
            <button
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-white/15 transition cursor-pointer shrink-0"
              title="暂时收起（稍后可从顶部重新打开）"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="p-4 space-y-3 max-h-[60vh] overflow-y-auto">
          {showRulesCard && rulesUpdate && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-900">
                  <RefreshCw className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  招聘网址规则库新版（免重启）
                </span>
                <span className="text-[11px] font-mono bg-white px-1.5 py-0.5 rounded border border-emerald-200 text-emerald-700 shrink-0">
                  v{rulesUpdate.currentVersion} → v{rulesUpdate.latestVersion}
                </span>
              </div>
              <p className="text-[11px] text-slate-700 leading-relaxed whitespace-pre-wrap line-clamp-3">
                {rulesUpdate.changelog}
              </p>
              <button
                disabled={busy}
                onClick={onApplyRules}
                className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${busy && progress?.kind === 'rules' ? 'animate-spin' : ''}`}
                />
                1 秒热更新网址库
              </button>
            </div>
          )}

          {showAppCard && appUpdate && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-bold text-blue-900">
                  {isHotPatch ? (
                    <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  )}
                  {isStagedReady
                    ? '轻量新版已备好（免安装向导）'
                    : isHotPatch
                    ? '轻量新版可秒级升级'
                    : '软件底座大版本升级'}
                </span>
                <span className="text-[11px] font-mono bg-white px-1.5 py-0.5 rounded border border-blue-200 text-blue-700 shrink-0">
                  v{appUpdate.currentVersion} → v{appUpdate.latestVersion}
                </span>
              </div>
              <p className="text-[11px] text-slate-700 leading-relaxed whitespace-pre-wrap max-h-24 overflow-y-auto">
                {appUpdate.changelog}
              </p>
              <div className="space-y-1">
                <p className="text-[11px] text-slate-600 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  收藏、条件与笔记全部自动保留
                  {isHotPatch
                    ? ` · 仅 ${formatPatchSize(appUpdate.patchSizeBytes)}`
                    : appUpdate.sizeBytes
                    ? ` · 约 ${(appUpdate.sizeBytes / 1048576).toFixed(1)} MB`
                    : ''}
                </p>
                {includesRulesUpgrade && (
                  <p className="text-[11px] text-emerald-700">
                    ✓ 本次升级已同步包含最新山东招聘网址库，一次到位无需重复更新
                  </p>
                )}
              </div>
              <button
                disabled={busy}
                onClick={onInstallApp}
                className={`w-full py-2 px-3 rounded-xl text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition cursor-pointer ${
                  isStagedReady
                    ? 'bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300'
                    : 'bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300'
                }`}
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
                    立即下载并一键安装升级
                  </>
                )}
              </button>
            </div>
          )}

          {progress && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-700 truncate pr-2">{progress.message}</span>
                <span className="font-mono text-slate-500 shrink-0">{progress.percent}%</span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    progress.stage === 'error'
                      ? 'bg-red-500'
                      : progress.stage === 'done' || progress.stage === 'staged'
                      ? 'bg-emerald-500'
                      : 'bg-blue-600'
                  }`}
                  style={{ width: `${Math.max(4, progress.percent)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-2 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px]">
          <span className="text-slate-400">
            {isStagedReady ? '异常自动回退保护 · 安全无忧' : '实时无缓存通道 · 自动完整性校验'}
          </span>
          <button
            disabled={busy}
            onClick={onClose}
            className="px-2.5 py-1 rounded-lg text-slate-600 hover:bg-slate-200/70 disabled:opacity-50 font-medium transition cursor-pointer"
          >
            {isStagedReady ? '下次打开再升' : '稍后再说'}
          </button>
        </div>
      </div>
    </div>
  );
};
