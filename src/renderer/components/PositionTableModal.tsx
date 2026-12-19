import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, Search, Star, X } from 'lucide-react';
import {
  Announcement,
  PositionMatchResult,
  PositionRow,
  SessionMode,
} from '@shared/types';
import { ELIGIBILITY_META } from '@shared/constants';

interface Props {
  open: boolean;
  announcement: Announcement;
  positionResults: PositionMatchResult[];
  savedPositionKeys: Set<string>;
  sessionMode: SessionMode;
  initialKeyword?: string;
  onClose: () => void;
  onToggleSavePosition: (pos: PositionRow) => Promise<void>;
  onExportThisNotice: () => Promise<void>;
}

/**
 * 大屏全量岗位表查看弹窗（彻底消除旧版仅展示前 80 行截断！支持分页加载、筛选、排序、单岗星标与微信转发）
 */
export const PositionTableModal: React.FC<Props> = ({
  open,
  announcement,
  positionResults,
  savedPositionKeys,
  sessionMode,
  initialKeyword = '',
  onClose,
  onToggleSavePosition,
  onExportThisNotice,
}) => {
  const [kw, setKw] = useState(initialKeyword);
  const [fitFilter, setFitFilter] = useState<'all' | 'match' | 'maybe' | 'mismatch'>('all');
  const [sortBy, setSortBy] = useState<'fit' | 'headcount' | 'row'>('fit');
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const isTrial = sessionMode === 'trial';

  const rows = useMemo(() => {
    const tokens = kw
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    let list = positionResults.filter((r) => {
      if (fitFilter !== 'all' && r.fit !== fitFilter) return false;
      if (tokens.length > 0) {
        const hay = `${r.position.positionCode || ''} ${r.position.unit} ${r.position.postName} ${r.position.major} ${r.position.education} ${r.position.other}`.toLowerCase();
        if (!tokens.every((t) => hay.includes(t))) return false;
      }
      return true;
    });

    if (sortBy === 'headcount') {
      list = [...list].sort((a, b) => (b.position.headcount || 0) - (a.position.headcount || 0));
    } else if (sortBy === 'row') {
      list = [...list].sort((a, b) => a.position.rowIndex - b.position.rowIndex);
    }
    return list;
  }, [positionResults, kw, fitFilter, sortBy]);

  if (!open) return null;

  const copyPositionSummary = (p: PositionRow) => {
    const text = [
      `【${announcement.city}】${announcement.title}`,
      `单位：${p.unit || announcement.organization}`,
      `岗位：${p.postName}${p.positionCode ? `（代码 ${p.positionCode}）` : ''}${p.headcount ? ` · 招 ${p.headcount} 人` : ''}`,
      `学历：${p.education || '详见原表'} ｜ 专业：${p.major || '详见原表'}`,
      p.age ? `年龄：${p.age}` : '',
      announcement.regEndAt ? `报名截止：${announcement.regEndAt}` : '',
      `原文：${announcement.url}`,
    ]
      .filter(Boolean)
      .join('\n');
    navigator.clipboard.writeText(text).catch(() => {});
    const k = p.positionKey || String(p.rowIndex);
    setCopiedKey(k);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[94vw] h-[90vh] rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        {/* 顶栏 */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="min-w-0">
            <h2 className="text-sm font-extrabold text-slate-900 truncate">
              完整岗位明细表（共 {positionResults.length} 个岗位）— {announcement.title}
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              支持多词空格搜索、按适配度/人数排序，点击行首星标可将心仪具体岗位收进「我的报考」。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void onExportThisNotice()}
              className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              导出本公告 Excel
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200 hover:text-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 过滤工具条 */}
        <div className="px-5 py-2.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                value={kw}
                onChange={(e) => {
                  setKw(e.target.value);
                  setVisibleLimit(120);
                }}
                placeholder="搜单位、岗位名、专业、代码..."
                className="w-full pl-8 pr-7 py-1.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:border-blue-500"
              />
              {kw && (
                <button
                  type="button"
                  onClick={() => setKw('')}
                  className="absolute right-2 top-2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex rounded-xl bg-slate-100 p-0.5 font-semibold">
              {(
                [
                  ['all', `全部 (${positionResults.length})`],
                  ['match', `可报 (${positionResults.filter((r) => r.fit === 'match').length})`],
                  ['maybe', `待核 (${positionResults.filter((r) => r.fit === 'maybe').length})`],
                  ['mismatch', `不符 (${positionResults.filter((r) => r.fit === 'mismatch').length})`],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFitFilter(k)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] cursor-pointer ${
                    fitFilter === k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-slate-400">当前显示 {rows.length} 条</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'fit' | 'headcount' | 'row')}
              className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium bg-white"
            >
              <option value="fit">按匹配度优先</option>
              <option value="headcount">按招录人数降序</option>
              <option value="row">按原表行序</option>
            </select>
          </div>
        </div>

        {/* 表格内容 */}
        <div className="flex-1 overflow-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="sticky top-0 bg-slate-100 text-slate-600 font-bold z-10 border-b border-slate-200">
              <tr>
                <th className="py-2.5 px-3 w-20">操作</th>
                <th className="py-2.5 px-3 w-28">适配结论</th>
                <th className="py-2.5 px-3 w-44">招聘单位</th>
                <th className="py-2.5 px-3 w-40">岗位名称/代码</th>
                <th className="py-2.5 px-2 w-14 text-center">人数</th>
                <th className="py-2.5 px-3 w-28">学历/学位</th>
                <th className="py-2.5 px-3 min-w-[200px]">专业要求</th>
                <th className="py-2.5 px-3 w-24">年龄</th>
                <th className="py-2.5 px-3 min-w-[220px]">其他条件与判断依据</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.slice(0, visibleLimit).map((r, i) => {
                const p = r.position;
                const pKey = p.positionKey || String(p.rowIndex);
                const isSaved = !isTrial && savedPositionKeys.has(pKey);
                const es = r.eligibilityStatus || 'unset';
                const meta = ELIGIBILITY_META[es];
                return (
                  <tr key={`${pKey}-${i}`} className="hover:bg-blue-50/40 align-top">
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1">
                        {!isTrial && (
                          <button
                            type="button"
                            onClick={() => void onToggleSavePosition(p)}
                            className={`p-1 rounded-md cursor-pointer transition ${
                              isSaved
                                ? 'text-amber-500 bg-amber-50 hover:bg-amber-100'
                                : 'text-slate-400 hover:text-amber-500 hover:bg-slate-100'
                            }`}
                            title={isSaved ? '取消星标岗位' : '星标收藏此细分岗位'}
                          >
                            <Star className={`w-3.5 h-3.5 ${isSaved ? 'fill-current' : ''}`} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => copyPositionSummary(p)}
                          className="p-1 rounded-md text-slate-400 hover:text-blue-600 hover:bg-blue-50 cursor-pointer"
                          title="复制本岗位摘要发微信"
                        >
                          {copiedKey === pKey ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      {es !== 'unset' && meta ? (
                        <span className={`inline-block px-2 py-0.5 rounded-md text-[11px] font-bold border ${meta.badgeClass}`}>
                          {meta.badgeText}
                        </span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 font-medium">{p.unit || '-'}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-bold text-slate-900">{p.postName || '-'}</div>
                      {p.positionCode && <div className="text-[10px] font-mono text-slate-400">{p.positionCode}</div>}
                    </td>
                    <td className="py-2.5 px-2 text-center font-bold text-slate-800">{p.headcount ?? '-'}</td>
                    <td className="py-2.5 px-3 text-slate-700">
                      <div>{p.education || '-'}</div>
                      {p.degree && <div className="text-[10px] text-slate-500">{p.degree}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-slate-800 leading-relaxed">{p.major || '-'}</td>
                    <td className="py-2.5 px-3 text-slate-600">{p.age || '-'}</td>
                    <td className="py-2.5 px-3 space-y-1">
                      <div className="text-slate-600 leading-relaxed">
                        {[p.gradStatus, p.political, p.workExp, p.gender, p.other].filter(Boolean).join('；') || '-'}
                      </div>
                      {r.softReminders && r.softReminders.length > 0 && (
                        <div className="text-[11px] text-amber-700 font-medium">
                          ⚠ {r.softReminders.map((s) => s.label).join('；')}
                        </div>
                      )}
                      {r.failReasons.length > 0 && (
                        <div className="text-[11px] text-rose-600">✕ {r.failReasons.join('；')}</div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {rows.length > visibleLimit && (
            <div className="p-4 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 200)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                继续加载更多（剩余 {rows.length - visibleLimit} 个岗位）
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
