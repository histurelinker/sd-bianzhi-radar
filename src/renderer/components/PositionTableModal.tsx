import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Copy, Download, Search, Star, X } from 'lucide-react';
import {
  Announcement,
  EligibilityStatus,
  PositionMatchResult,
  PositionRow,
  SessionMode,
} from '@shared/types';
import { getEligibilityTone } from '../design/semantic';
import { SegmentedControl } from './ui/SegmentedControl';
import { SelectMenu } from './ui/SelectMenu';
import { SemanticBadge } from './ui/SemanticBadge';

interface Props {
  open: boolean;
  announcement: Announcement;
  positionResults: PositionMatchResult[];
  savedPositionKeys: Set<string>;
  sessionMode: SessionMode;
  profileConfigured?: boolean;
  initialKeyword?: string;
  onClose: () => void;
  onToggleSavePosition: (pos: PositionRow) => Promise<void>;
  onExportThisNotice: () => Promise<void>;
}

type ModalEligFilter = 'all' | 'confirmed_eligible' | 'likely_eligible_check' | 'needs_manual_review' | 'excluded';

/**
 * 大屏全量岗位明细表弹窗（P1-08：按真实 eligibilityStatus 分档，绝不将“需自查”混充“稳过可报”）
 */
export const PositionTableModal: React.FC<Props> = ({
  open,
  announcement,
  positionResults,
  savedPositionKeys,
  sessionMode,
  profileConfigured = true,
  initialKeyword = '',
  onClose,
  onToggleSavePosition,
  onExportThisNotice,
}) => {
  const [kw, setKw] = useState(initialKeyword);
  const [eligFilter, setEligFilter] = useState<ModalEligFilter>('all');
  const [sortBy, setSortBy] = useState<'fit' | 'headcount' | 'row'>('fit');
  const [visibleLimit, setVisibleLimit] = useState(120);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
  const userPickedEligRef = useRef(false);

  const isTrial = sessionMode === 'trial';

  const hasAnyAge = useMemo(
    () => positionResults.some((r) => Boolean(r.position.age && r.position.age.trim() && r.position.age.trim() !== '-')),
    [positionResults]
  );

  const counts = useMemo(() => {
    let confirmed = 0;
    let likely = 0;
    let manual = 0;
    let excluded = 0;
    for (const r of positionResults) {
      const es: EligibilityStatus = r.eligibilityStatus || 'unset';
      if (es === 'confirmed_eligible') confirmed++;
      else if (es === 'likely_eligible_check') likely++;
      else if (es === 'needs_manual_review') manual++;
      else if (es === 'ineligible' || es === 'low_fit') excluded++;
    }
    return { total: positionResults.length, confirmed, likely, manual, excluded };
  }, [positionResults]);

  useEffect(() => {
    if (!open) return;
    userPickedEligRef.current = false;
    setKw(initialKeyword);
    setVisibleLimit(120);
  }, [open, announcement.id, initialKeyword]);

  // 智能默认聚焦可报岗位；若条件关闭或用户在自动聚焦态下输入搜索词，自动回落「全部」避免误藏结果（P1-8）
  useEffect(() => {
    if (!open) return;
    if (!profileConfigured) {
      setEligFilter('all');
      return;
    }
    if (userPickedEligRef.current) return;
    if (kw.trim()) {
      setEligFilter('all');
      return;
    }
    if (counts.confirmed > 0 && counts.excluded > 0) {
      setEligFilter('confirmed_eligible');
    } else if (counts.confirmed === 0 && counts.likely > 0 && counts.excluded > 0) {
      setEligFilter('likely_eligible_check');
    } else {
      setEligFilter('all');
    }
  }, [open, announcement.id, profileConfigured, counts.confirmed, counts.likely, counts.excluded, kw]);

  const rows = useMemo(() => {
    const tokens = kw
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    let list = positionResults.filter((r) => {
      const es: EligibilityStatus = r.eligibilityStatus || 'unset';
      if (eligFilter === 'confirmed_eligible' && es !== 'confirmed_eligible') return false;
      if (eligFilter === 'likely_eligible_check' && es !== 'likely_eligible_check') return false;
      if (eligFilter === 'needs_manual_review' && es !== 'needs_manual_review') return false;
      if (eligFilter === 'excluded' && es !== 'ineligible' && es !== 'low_fit') return false;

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
  }, [positionResults, kw, eligFilter, sortBy]);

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
    setTimeout(() => setCopiedKey((cur) => (cur === k ? null : cur)), 1600);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="完整岗位明细表"
      data-detail-overlay="true"
      className="fixed inset-x-0 top-[40px] bottom-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[94vw] h-full max-h-[calc(100vh-72px)] rounded-2xl bg-white shadow-modal border border-slate-200/90 flex flex-col overflow-hidden animate-fade-in">
        {/* 顶栏 */}
        <div className="px-6 py-4 border-b border-slate-200/85 flex items-center justify-between gap-4 bg-[#FAFBFD]">
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[#0F172A] truncate">
              完整岗位明细表（共 {positionResults.length} 岗）— {announcement.title}
            </h2>
            <p className="text-[12px] text-[#5B677A] mt-0.5">
              支持多词空格精准检索，点击行首星标可将具体细分岗位收进「我的报考」对比追踪。
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void onExportThisNotice()}
              className="h-8 px-3.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              导出本公告 Excel
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#5B677A] hover:bg-slate-200/70 hover:text-[#0F172A] cursor-pointer"
              aria-label="关闭大屏岗位表"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 过滤工具条 */}
        <div className="px-6 py-3 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-3 bg-white">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-[#5B677A] absolute left-3 top-2.5 pointer-events-none" />
              <input
                value={kw}
                onChange={(e) => {
                  setKw(e.target.value);
                  setVisibleLimit(120);
                }}
                placeholder="搜单位、岗位名、专业或代码..."
                className="w-full h-8 pl-8 pr-7 rounded-lg border border-slate-200/90 bg-[#F8F9FB] focus:bg-white focus:outline-none focus:border-[#1D4ED8] text-[12.5px]"
              />
              {kw && (
                <button
                  type="button"
                  onClick={() => setKw('')}
                  aria-label="清空岗位表搜索"
                  className="absolute right-2 top-2 text-[#5B677A] hover:text-[#0F172A] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {profileConfigured ? (
              <SegmentedControl
                size="xs"
                value={eligFilter}
                onChange={(v) => {
                  userPickedEligRef.current = true;
                  setEligFilter(v);
                  setVisibleLimit(120);
                }}
                options={[
                  { value: 'all', label: '全部', count: counts.total },
                  { value: 'confirmed_eligible', label: '高度匹配', count: counts.confirmed, accent: 'emerald' },
                  { value: 'likely_eligible_check', label: '需自查', count: counts.likely, accent: 'amber' },
                  { value: 'needs_manual_review', label: '核原文', count: counts.manual },
                  { value: 'excluded', label: '偏低/不符', count: counts.excluded, accent: 'rose' },
                ]}
              />
            ) : (
              <span className="text-[12px] text-[#5B677A] bg-[#F3F5F8] px-2.5 py-1 rounded-lg tabular-nums">
                未填个人条件，展示全部 {counts.total} 个原始岗位
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5">
            <span className="text-[12px] text-[#5B677A] tabular-nums">当前显示 {rows.length} 岗</span>
            <SelectMenu
              size="xs"
              value={sortBy}
              onChange={(v) => setSortBy(v as 'fit' | 'headcount' | 'row')}
              options={[
                { value: 'fit', label: '按匹配度优先' },
                { value: 'headcount', label: '按招录人数降序' },
                { value: 'row', label: '按原表行序' },
              ]}
              align="right"
              className="w-36"
            />
          </div>
        </div>

        {/* 商业级高密度数据表格（全空年龄列自动隐藏，把横向空间让给专业要求与判断依据） */}
        <div className="flex-1 overflow-auto">
          <table className={`w-full text-left border-collapse text-[12.5px] ${hasAnyAge ? 'min-w-[1100px]' : 'min-w-[1020px]'}`}>
            <thead className="sticky top-0 bg-[#F3F5F8] text-[#475569] font-semibold z-10 border-b border-slate-200/90">
              <tr>
                <th className="py-2.5 px-3 w-[72px]">操作</th>
                <th className="py-2.5 px-2 w-[44px] text-center">#</th>
                <th className="py-2.5 px-3 w-[104px]">资格结论</th>
                <th className="py-2.5 px-3 w-[180px]">招聘单位</th>
                <th className="py-2.5 px-3 w-[160px]">岗位名称 / 代码</th>
                <th className="py-2.5 px-2 w-[56px] text-center">人数</th>
                <th className="py-2.5 px-3 w-[112px]">学历 / 学位</th>
                <th className="py-2.5 px-3 min-w-[300px]">专业要求</th>
                {hasAnyAge && <th className="py-2.5 px-2 w-[82px]">年龄</th>}
                <th className="py-2.5 px-3 min-w-[200px]">其他条件与判断依据</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={hasAnyAge ? 10 : 9} className="py-12 px-6 text-center text-[13px] text-[#5B677A] bg-white">
                    <div>当前筛选条件下暂无匹配岗位</div>
                    {(kw.trim() || eligFilter !== 'all') && (
                      <div className="mt-2.5 flex items-center justify-center gap-2">
                        {eligFilter !== 'all' && (
                          <button
                            type="button"
                            onClick={() => {
                              userPickedEligRef.current = true;
                              setEligFilter('all');
                            }}
                            className="h-7 px-3 rounded-lg bg-[#EEF3FF] text-[#1D4ED8] text-[12px] font-medium cursor-pointer"
                          >
                            查看全部 {counts.total} 岗
                          </button>
                        )}
                        {kw.trim() && (
                          <button
                            type="button"
                            onClick={() => setKw('')}
                            className="h-7 px-3 rounded-lg border border-slate-200 bg-white text-[#475569] text-[12px] font-medium cursor-pointer"
                          >
                            清空搜索词
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
              rows.slice(0, visibleLimit).map((r, i) => {
                const p = r.position;
                const pKey = p.positionKey || String(p.rowIndex);
                const isSaved = !isTrial && savedPositionKeys.has(pKey);
                const es = r.eligibilityStatus || 'unset';
                const tone = getEligibilityTone(es);
                return (
                  <tr
                    key={`${pKey}-${i}`}
                    className="odd:bg-white even:bg-[#FAFBFD]/65 hover:bg-[#EEF3FF]/50 align-top transition-colors"
                  >
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1">
                        {!isTrial && (
                          <button
                            type="button"
                            onClick={() => void onToggleSavePosition(p)}
                            className={`p-1 rounded-md cursor-pointer transition-colors ${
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
                          className="p-1 rounded-md text-[#5B677A] hover:text-[#1D4ED8] hover:bg-[#EEF3FF] cursor-pointer"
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
                    <td className="py-2.5 px-3 text-center text-[#5B677A] tabular-nums">{p.rowIndex}</td>
                    <td className="py-2.5 px-3">
                      {es !== 'unset' ? (
                        <SemanticBadge tone={tone} text={tone.shortLabel} />
                      ) : (
                        <span className="text-[#5B677A]">-</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-[#334155] font-medium leading-relaxed">{p.unit || '-'}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[#0F172A] leading-snug">{p.postName || '-'}</div>
                      {p.positionCode && (
                        <div className="text-[11px] font-mono text-[#5B677A] mt-0.5">{p.positionCode}</div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-center font-semibold text-[#0F172A] tabular-nums">
                      {p.headcount ?? '-'}
                    </td>
                    <td className="py-2.5 px-3 text-[#334155]">
                      <div>{p.education || '-'}</div>
                      {p.degree && <div className="text-[11.5px] text-[#5B677A] mt-0.5">{p.degree}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-[#0F172A] leading-relaxed">
                      {(() => {
                        const rowKey = `${pKey}-${i}`;
                        const isExp = expandedRows.has(rowKey);
                        const majorTxt = p.major || '-';
                        const isLong = majorTxt.length > 110;
                        return (
                          <div>
                            <div className={!isExp && isLong ? 'line-clamp-3' : ''}>{majorTxt}</div>
                            {isLong && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRows((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(rowKey)) next.delete(rowKey);
                                    else next.add(rowKey);
                                    return next;
                                  })
                                }
                                className="text-[11.5px] text-[#1D4ED8] hover:underline font-medium mt-1 cursor-pointer"
                              >
                                {isExp ? '收起' : '展开全文'}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    {hasAnyAge && <td className="py-2.5 px-2 text-[#475569] tabular-nums">{p.age || '-'}</td>}
                    <td className="py-2.5 px-3 space-y-1">
                      {(() => {
                        const rowKey = `${pKey}-${i}-other`;
                        const isExp = expandedRows.has(rowKey);
                        const otherTxt = [p.gradStatus, p.political, p.workExp, p.gender, p.other].filter(Boolean).join('；') || '-';
                        const isLong = otherTxt.length > 100;
                        return (
                          <div className="text-[#475569] leading-relaxed">
                            <div className={!isExp && isLong ? 'line-clamp-3' : ''}>{otherTxt}</div>
                            {isLong && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRows((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(rowKey)) next.delete(rowKey);
                                    else next.add(rowKey);
                                    return next;
                                  })
                                }
                                className="text-[11.5px] text-[#1D4ED8] hover:underline font-medium mt-0.5 cursor-pointer"
                              >
                                {isExp ? '收起' : '展开全文'}
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      {r.softReminders && r.softReminders.length > 0 && (
                        <div className="text-[11.5px] text-amber-800 font-medium flex items-start gap-1">
                          <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                          <span>{r.softReminders.map((s) => s.label).join('；')}</span>
                        </div>
                      )}
                      {r.failReasons.length > 0 && (
                        <div className="text-[11.5px] text-rose-700">✕ {r.failReasons.join('；')}</div>
                      )}
                    </td>
                  </tr>
                );
              }))}
            </tbody>
          </table>

          {rows.length > visibleLimit && (
            <div className="p-4 text-center bg-white border-t border-slate-100">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 200)}
                className="px-4 py-2 rounded-lg bg-[#F3F5F8] hover:bg-slate-200/80 text-[#334155] text-[12.5px] font-medium cursor-pointer tabular-nums"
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
