import React, { useState } from 'react';
import { AlertTriangle, Download, FileUp, ShieldAlert } from 'lucide-react';

interface Props {
  safeModeReason: string;
  dbRecoveryMode: boolean;
  dbRecoveryReason: string;
  appVersion: string;
  onExportDiagnostics: () => Promise<void>;
  onImportBackup: () => Promise<void>;
  onContinueReadOnly?: () => void;
}

/**
 * 安全保护/数据恢复界面：遇到极端更新异常或本地数据损坏时，保护原数据不被清空，提供一键导出诊断与备份恢复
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

  const handleDiag = async () => {
    setBusy(true);
    setMsg('');
    try {
      await onExportDiagnostics();
      setMsg('已导出诊断报告（不含隐私与密码），可发送给维护者协助排查。');
    } catch (e) {
      setMsg(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    setBusy(true);
    setMsg('');
    try {
      await onImportBackup();
      setMsg('备份恢复完成，请重新打开软件即可恢复正常使用。');
    } catch (e) {
      setMsg(`恢复失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-lg w-full rounded-2xl bg-white border border-amber-200 shadow-xl p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-base font-extrabold text-slate-900">
              {dbRecoveryMode ? '已为您保护本地数据（只读安全模式）' : '已自动切回稳定保护模式'}
            </h1>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              {dbRecoveryMode
                ? '检测到本地数据文件异常，软件已暂停自动覆盖写入并保留了原始文件副本，您的历史收藏与笔记不会丢失。'
                : '软件检测到上次启动发生异常，已自动保护性回退至内置稳定版本（v' + appVersion + '）。'}
            </p>
          </div>
        </div>

        {(safeModeReason || dbRecoveryReason) && (
          <div className="rounded-xl bg-amber-50/80 border border-amber-200 p-3 text-xs text-amber-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div className="break-all leading-relaxed">{dbRecoveryReason || safeModeReason}</div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            disabled={busy}
            onClick={() => void handleDiag()}
            className="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            导出诊断报告
          </button>
          <button
            disabled={busy}
            onClick={() => void handleImport()}
            className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <FileUp className="w-4 h-4" />
            导入个人备份恢复
          </button>
        </div>

        {onContinueReadOnly && (
          <button
            onClick={onContinueReadOnly}
            className="w-full py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-medium cursor-pointer"
          >
            先以只读方式进入查看岗位
          </button>
        )}

        {msg && <p className="text-xs text-emerald-700 bg-emerald-50 rounded-lg px-3 py-2">{msg}</p>}
      </div>
    </div>
  );
};
