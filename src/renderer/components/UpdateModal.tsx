import React from 'react';
import { Download, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react';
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

  const isAnyForce = Boolean(
    (rulesUpdate?.hasUpdate && rulesUpdate.forceUpdate) ||
      (appUpdate?.hasUpdate && appUpdate.forceUpdate)
  );
  const isAnyCanary = Boolean(
    (rulesUpdate?.hasUpdate && rulesUpdate.isCanaryPreview) ||
      (appUpdate?.hasUpdate && appUpdate.isCanaryPreview)
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 bg-gradient-to-r from-blue-700 to-indigo-700 text-white">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-5 h-5 text-amber-300" />
            <div>
              <h2 className="text-base font-bold leading-tight flex items-center gap-2">
                {isAnyForce ? '收到重要全量升级推送' : '发现新版本更新'}
                {isAnyCanary && (
                  <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[11px] font-bold">
                    内部灰度测试版
                  </span>
                )}
              </h2>
              <p className="text-xs text-blue-100 mt-0.5">
                {isAnyCanary
                  ? '此版本未勾选全量推送，仅您开启了维护者模式的电脑可见，亲属设备不会收到弹窗'
                  : '已从国内高速通道核验完成，点击下方按钮即可自动升级'}
              </p>
            </div>
          </div>
          {!busy && (
            <button
              onClick={onClose}
              className="p-1 rounded-lg hover:bg-white/15 transition cursor-pointer"
              title="稍后再说"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
          {rulesUpdate?.hasUpdate && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-900">
                  <RefreshCw className="w-4 h-4 text-emerald-600" />
                  招聘网址规则库有新版（无需重启软件）
                </span>
                <span className="text-xs font-mono bg-white px-2 py-0.5 rounded-md border border-emerald-200 text-emerald-700">
                  v{rulesUpdate.currentVersion} → v{rulesUpdate.latestVersion}
                </span>
              </div>
              <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                {rulesUpdate.changelog}
              </p>
              {rulesUpdate.sourceCount > 0 && (
                <p className="text-xs text-emerald-800">
                  本次包含全省 <strong>{rulesUpdate.sourceCount}</strong> 个官方与重点招聘渠道，体积仅约几十 KB，1 秒完成热替换。
                </p>
              )}
              <button
                disabled={busy}
                onClick={onApplyRules}
                className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300 text-white text-sm font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${busy && progress?.kind === 'rules' ? 'animate-spin' : ''}`} />
                立即更新网址规则库（秒级生效）
              </button>
            </div>
          )}

          {appUpdate?.hasUpdate && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-sm font-bold text-blue-900">
                  <Download className="w-4 h-4 text-blue-600" />
                  软件本体有新版本
                </span>
                <span className="text-xs font-mono bg-white px-2 py-0.5 rounded-md border border-blue-200 text-blue-700">
                  v{appUpdate.currentVersion} → v{appUpdate.latestVersion}
                </span>
              </div>
              <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                {appUpdate.changelog}
              </p>
              <p className="text-xs text-slate-600 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" />
                安装程序将自动下载并校验完整性，您已收藏和标记的岗位记录不会丢失。
                {appUpdate.sizeBytes ? `（约 ${(appUpdate.sizeBytes / 1048576).toFixed(1)} MB）` : ''}
              </p>
              <button
                disabled={busy}
                onClick={onInstallApp}
                className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-sm font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <Download className="w-4 h-4" />
                立即下载并升级软件
              </button>
            </div>
          )}

          {progress && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700">{progress.message}</span>
                <span className="font-mono text-slate-500">{progress.percent}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    progress.stage === 'error'
                      ? 'bg-red-500'
                      : progress.stage === 'done'
                      ? 'bg-emerald-500'
                      : 'bg-blue-600'
                  }`}
                  style={{ width: `${Math.max(4, progress.percent)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end">
          <button
            disabled={busy}
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-sm text-slate-600 hover:bg-slate-200/70 disabled:opacity-50 transition cursor-pointer"
          >
            稍后再更新
          </button>
        </div>
      </div>
    </div>
  );
};
