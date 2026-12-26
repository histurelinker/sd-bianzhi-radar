import React, { useState } from 'react';
import { AlertTriangle, Download, FileUp, ShieldAlert } from 'lucide-react';
import { BrandLogo } from './ui/BrandLogo';

interface Props {
  safeModeReason: string;
  dbRecoveryMode: boolean;
  dbRecoveryReason: string;
  appVersion: string;
  onExportDiagnostics: () => Promise<boolean>;
  onImportBackup: () => Promise<boolean>;
  onContinueReadOnly?: () => void;
}

/**
 * 安全保护 / 数据只读恢复界面（P2-04：导入备份会自动留存损坏文件证物并重建可写库）
 */
export const SafeModeView: React.FC<Props> = ({
  safeModeReason,
  dbRecoveryMode,
  dbRecoveryReason,
  appVersion,
  onExportDiagnostics,
  onImportBackup,
  onContinueReadOnly,
}) => {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [isErr, setIsErr] = useState(false);

  const handleDiag = async () => {
    setBusy(true);
    setMsg('');
    setIsErr(false);
    try {
      const done = await onExportDiagnostics();
      if (done) {
        setMsg('已导出脱敏诊断报告（不含个人档案与密钥），可放心发送给维护者协助排查。');
      }
    } catch (e) {
      setIsErr(true);
      setMsg(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    setBusy(true);
    setMsg('');
    setIsErr(false);
    try {
      const done = await onImportBackup();
      if (done) {
        setMsg('个人备份已验证并安全恢复（原数据文件已自动保留备份），正在进入软件...');
      }
    } catch (e) {
      setIsErr(true);
      setMsg(`恢复失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-screen w-screen bg-[#F3F5F8] flex flex-col overflow-hidden">
      {/* 顶部无边框拖拽条，确保 Windows 系统窗口按钮不遮挡内容且可拖动窗口 */}
      <header className="h-[40px] bg-[#F3F5F8] border-b border-slate-200/80 px-3.5 flex items-center gap-2 shrink-0 app-drag select-none">
        <BrandLogo size={20} />
        <span className="text-[12.5px] font-semibold text-[#0F172A]">齐鲁编制雷达</span>
        <span className="px-1.5 py-[1px] rounded bg-slate-200/75 text-[#5B677A] text-[10.5px] font-medium tabular-nums">
          v{appVersion}
        </span>
      </header>

      <div className="flex-1 overflow-y-auto flex flex-col items-center justify-center p-6">
        <div className="flex items-center gap-2.5 mb-5">
          <BrandLogo size={28} />
          <span className="text-[15px] font-semibold text-[#0F172A]">齐鲁编制雷达 v{appVersion}</span>
        </div>

        <div className="max-w-lg w-full rounded-2xl bg-white border border-slate-200/90 shadow-modal p-6 space-y-5">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-[16px] font-semibold text-[#0F172A]">
                {dbRecoveryMode ? '已为您保护本地数据（只读安全模式）' : '已自动切回稳定保护模式'}
              </h1>
              <p className="text-[12.5px] text-[#475569] mt-1 leading-relaxed">
                {dbRecoveryMode
                  ? '检测到本地数据文件异常，软件已暂停覆盖写入并完好保留原始文件。导入个人备份时会自动保留原数据备份，不会丢失任何历史记录。'
                  : `软件检测到上次启动异常，已自动保护性回退至内置稳定版本（v${appVersion}），您的个人收藏与报考记录均安全无损。`}
              </p>
            </div>
          </div>

          {(safeModeReason || dbRecoveryReason) && (
            <details className="rounded-xl bg-amber-50/80 border border-amber-200/90 p-3 text-[12px] text-amber-950">
              <summary className="cursor-pointer font-medium flex items-center gap-1.5 select-none">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>查看技术详情（排错参考）</span>
              </summary>
              <div className="mt-2 pl-5 break-all leading-relaxed text-amber-900/90 font-mono text-[11.5px]">
                {dbRecoveryReason || safeModeReason}
              </div>
            </details>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleImport()}
              className="h-10 px-4 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <FileUp className="w-4 h-4" />
              导入个人备份恢复
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDiag()}
              className="h-10 px-4 rounded-xl border border-slate-200 bg-white hover:bg-[#F3F5F8] disabled:opacity-50 text-[#0F172A] text-[12.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Download className="w-4 h-4 text-[#5B677A]" />
              导出脱敏诊断报告
            </button>
          </div>

          {onContinueReadOnly && (
            <button
              type="button"
              onClick={onContinueReadOnly}
              className="w-full h-9 rounded-xl border border-slate-200/80 hover:bg-[#F8F9FB] text-[#475569] text-[12.5px] font-medium cursor-pointer transition-colors"
            >
              先以只读方式进入查看岗位
            </button>
          )}

          {msg && (
            <p
              className={`text-[12px] rounded-xl px-3.5 py-2.5 border ${
                isErr
                  ? 'bg-rose-50 border-rose-200 text-rose-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {msg}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
