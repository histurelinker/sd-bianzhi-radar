import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  Building2,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Link2,
  MapPin,
  Paperclip,
  RefreshCw,
  Search,
  Sparkles,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  AiEligibilityReview,
  Announcement,
  CandidateProfile,
} from '@shared/types';
import { CATEGORY_META, LAYER_LABELS, STATUS_META } from '@shared/shandong-regions';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '@shared/matcher';

interface Props {
  item: Announcement | null;
  profile: CandidateProfile;
  aiConfigured: boolean;
  onClose: () => void;
  onUpdateState: (
    id: string,
    patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string }
  ) => void;
  onOpenExternal: (url: string) => void;
  onOpenProfileModal: () => void;
  onEnrichSingle: (id: string) => Promise<void>;
  onReviewWithAI: (id: string) => Promise<AiEligibilityReview | null>;
}

export function formatCountdownText(item: Announcement): string {
  if (item.status === 'rolling') return '长期有效 / 招满即止';
  if (item.status === 'needs_verify') return '截止时间待点原文核对';
  if (item.status === 'expired') return '报名已截止';

  const now = Date.now();
  if (item.status === 'upcoming' && item.regStartAt) {
    const startMs = new Date(item.regStartAt.replace(' ', 'T') + ':00').getTime();
    const days = Math.max(1, Math.ceil((startMs - now) / 86400000));
    return `${days} 天后开始报名`;
  }
  if (item.regEndAt) {
    const endMs = new Date(item.regEndAt.replace(' ', 'T') + ':00').getTime();
    const diff = endMs - now;
    if (diff <= 0) return '报名已截止';
    const hours = Math.floor(diff / 3600000);
    if (hours < 48) {
      return `紧急！仅剩 ${Math.max(1, hours)} 小时截止`;
    }
    const days = Math.ceil(diff / 86400000);
    return `距报名截止还剩 ${days} 天`;
  }
  return '正在报名中';
}

export const DetailDrawer: React.FC<Props> = ({
  item,
  profile,
  aiConfigured,
  onClose,
  onUpdateState,
  onOpenExternal,
  onOpenProfileModal,
  onEnrichSingle,
  onReviewWithAI,
}) => {
  const [note, setNote] = useState('');
  const [posTab, setPosTab] = useState<'qualified' | 'all'>('qualified');
  const [posSearch, setPosSearch] = useState('');
  const [enriching, setEnriching] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    setNote(item?.userNote || '');
    setPosSearch('');
    setAiError(null);
    setPosTab(hasConfiguredProfile(profile) ? 'qualified' : 'all');
    // 仅在切换到另一条公告时重置草稿与表内搜索词，避免后台补拆岗位表时清空输入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  const evaluation = useMemo(
    () => (item ? evaluateAnnouncementFit(item, profile) : null),
    [item, profile]
  );

  const visiblePositions = useMemo(() => {
    if (!item || !item.positions || item.positions.length === 0) return [];
    const profileActive = hasConfiguredProfile(profile);
    const list =
      profileActive && evaluation && evaluation.positionResults.length > 0
        ? evaluation.positionResults
        : item.positions.map((p) => ({
            position: p,
            fit: (evaluation?.fitLevel === 'mismatch' ? 'mismatch' : 'maybe') as 'match' | 'maybe' | 'mismatch',
            displayTier: (evaluation?.displayTier === 'unset' ? 'pending' : evaluation?.displayTier || 'pending'),
            lowFitReasons: evaluation?.lowFitReasons || [],
            passReasons: [],
            uncertainReasons: evaluation?.fitLevel === 'mismatch' ? [] : ['公告尚未完成逐行比对'],
            failReasons: evaluation?.failReasons || [],
          }));

    let filtered = list;
    if (profileActive && posTab === 'qualified') {
      filtered = list.filter((r) => r.fit === 'match' || r.fit === 'maybe');
    }
    if (posSearch.trim()) {
      const kw = posSearch.trim().toLowerCase();
      filtered = filtered.filter((r) =>
        `${r.position.unit} ${r.position.postName} ${r.position.major} ${r.position.education} ${r.position.workExp} ${r.position.other}`
          .toLowerCase()
          .includes(kw)
      );
    }
    return filtered;
  }, [item, profile, evaluation, posTab, posSearch]);

  if (!item || !evaluation) return null;

  const stMeta = STATUS_META[item.status] || STATUS_META.open;
  const profileActive = hasConfiguredProfile(profile);
  const totalPositions = item.positions?.length || 0;
  const qualifiedCount = evaluation.matchedPositionCount + evaluation.maybePositionCount;

  const handleReEnrich = async () => {
    setEnriching(true);
    try {
      await onEnrichSingle(item.id);
    } finally {
      setEnriching(false);
    }
  };

  const handleAiReview = async () => {
    setAiBusy(true);
    setAiError(null);
    try {
      await onReviewWithAI(item.id);
    } catch (e) {
      setAiError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <aside className="w-[480px] shrink-0 border-l border-slate-200 bg-white flex flex-col h-full shadow-lg">
      <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="px-2 py-0.5 text-xs font-bold rounded-md border"
              style={{ color: stMeta.color, backgroundColor: stMeta.bg, borderColor: stMeta.border }}
            >
              {formatCountdownText(item)}
            </span>
            {item.isExtended && (
              <span className="px-2 py-0.5 text-xs font-bold rounded-md bg-purple-100 text-purple-800 border border-purple-200">
                已延期报名
              </span>
            )}
            {item.aiEnhanced && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200">
                <Sparkles className="w-3 h-3" />
                AI辅助核对
              </span>
            )}
          </div>
          <h3 className="text-base font-bold text-slate-900 leading-snug">{item.title}</h3>
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {/* 1. 个人资格智能核对结论卡 */}
        {profileActive ? (
          <div
            className={`rounded-xl border p-3.5 space-y-2 text-xs ${
              evaluation.displayTier === 'precise'
                ? 'bg-emerald-50/80 border-emerald-300'
                : evaluation.displayTier === 'qualified'
                ? 'bg-blue-50/80 border-blue-300'
                : evaluation.displayTier === 'low_fit'
                ? 'bg-slate-100/90 border-slate-300'
                : evaluation.displayTier === 'mismatch'
                ? 'bg-rose-50/80 border-rose-300'
                : 'bg-amber-50/80 border-amber-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-extrabold text-sm">
                {evaluation.displayTier === 'precise' ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="text-emerald-900">精准对口 · {evaluation.headline}</span>
                  </>
                ) : evaluation.displayTier === 'qualified' ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
                    <span className="text-blue-900">符合条件 · {evaluation.headline}</span>
                  </>
                ) : evaluation.displayTier === 'low_fit' ? (
                  <>
                    <AlertTriangle className="w-4 h-4 text-slate-600 shrink-0" />
                    <span className="text-slate-800">层级/经验低相关 · {evaluation.headline}</span>
                  </>
                ) : evaluation.displayTier === 'mismatch' ? (
                  <>
                    <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span className="text-rose-900">明确不符合 · {evaluation.headline}</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span className="text-amber-900">信息待核 · {evaluation.headline}</span>
                  </>
                )}
              </div>
              <button
                onClick={onOpenProfileModal}
                className="text-[11px] underline text-slate-600 hover:text-slate-900 shrink-0 cursor-pointer"
              >
                修改条件
              </button>
            </div>

            {evaluation.failReasons.length > 0 && (
              <ul className="space-y-1 text-rose-800">
                {evaluation.failReasons.map((r, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="font-bold">✗</span>
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            )}

            {evaluation.lowFitReasons.length > 0 && (
              <ul className="space-y-1 text-slate-700">
                {evaluation.lowFitReasons.map((r, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="font-bold">▽</span>
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            )}

            {evaluation.passReasons.length > 0 && (
              <ul className="space-y-1 text-emerald-900">
                {evaluation.passReasons.map((r, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="font-bold">✓</span>
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            )}

            {evaluation.uncertainReasons.length > 0 && (
              <ul className="space-y-1 text-amber-900">
                {evaluation.uncertainReasons.map((r, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <span className="font-bold">!</span>
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            )}

            {/* 可选按需一键 AI 深度复核 */}
            {aiConfigured && (
              <div className="pt-2 border-t border-black/5 flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-600">觉得条件绕口？可让 AI 逐条复核全文</span>
                <button
                  disabled={aiBusy}
                  onClick={() => void handleAiReview()}
                  className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Sparkles className={`w-3 h-3 ${aiBusy ? 'animate-spin' : ''}`} />
                  {aiBusy ? 'AI 核对中...' : item.aiReview ? '重新 AI 复核' : '让 AI 帮我复核'}
                </button>
              </div>
            )}
            {aiError && <div className="text-[11px] text-rose-700">{aiError}</div>}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-emerald-300 bg-emerald-50/50 p-3 flex items-center justify-between gap-2 text-xs">
            <span className="text-emerald-900">填一下你的学历、专业和年龄，软件立刻帮你核对能不能报</span>
            <button
              onClick={onOpenProfileModal}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold shrink-0 cursor-pointer"
            >
              填写我的条件
            </button>
          </div>
        )}

        {/* AI 复核结果展示（如已点过） */}
        {item.aiReview && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-1.5 text-xs">
            <div className="font-bold text-indigo-900 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
              AI 逐条复核结论：{item.aiReview.summary}
            </div>
            {item.aiReview.reasons.length > 0 && (
              <ul className="list-disc pl-4 space-y-0.5 text-indigo-900/90">
                {item.aiReview.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
            {item.aiReview.suggestedPositions.length > 0 && (
              <div className="text-[11px] text-indigo-800 pt-1">
                <span className="font-bold">推荐关注岗位：</span>
                {item.aiReview.suggestedPositions.join('、')}
              </div>
            )}
          </div>
        )}

        {/* 主操作大按钮 */}
        <button
          onClick={() => onOpenExternal(item.url)}
          className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-sm transition cursor-pointer"
        >
          <ExternalLink className="w-4 h-4" />
          打开官方原文查看详情并报名
        </button>

        {/* 快捷状态切换 */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            onClick={() => onUpdateState(item.id, { isBookmarked: !item.isBookmarked })}
            className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              item.isBookmarked
                ? 'bg-amber-50 border-amber-300 text-amber-800'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Bookmark className={`w-4 h-4 ${item.isBookmarked ? 'fill-amber-400 text-amber-500' : ''}`} />
            {item.isBookmarked ? '已收藏关注' : '收藏此岗位'}
          </button>

          <button
            onClick={() => onUpdateState(item.id, { isApplied: !item.isApplied })}
            className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
              item.isApplied
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <CheckCircle2 className={`w-4 h-4 ${item.isApplied ? 'text-emerald-600' : ''}`} />
            {item.isApplied ? '已标记为报名' : '标记为已报名'}
          </button>
        </div>

        {/* 2. 已自动拆出的岗位表明细（软件内直接看，不用下 Excel！） */}
        {totalPositions > 0 && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                已自动拆出岗位表明细（共 {totalPositions} 个岗位）
              </div>
              {profileActive && (
                <div className="flex items-center gap-1 bg-white p-0.5 rounded-lg border border-slate-200 text-[11px]">
                  <button
                    onClick={() => setPosTab('qualified')}
                    className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                      posTab === 'qualified'
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    可报/待核 ({qualifiedCount})
                  </button>
                  <button
                    onClick={() => setPosTab('all')}
                    className={`px-2 py-0.5 rounded-md font-semibold cursor-pointer ${
                      posTab === 'all'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    全部 ({totalPositions})
                  </button>
                </div>
              )}
            </div>

            {totalPositions >= 4 && (
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  value={posSearch}
                  onChange={(e) => setPosSearch(e.target.value)}
                  placeholder="在岗位表内搜索单位、岗位名或专业..."
                  className="w-full pl-7 pr-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs"
                />
              </div>
            )}

            {visiblePositions.length === 0 ? (
              <div className="text-center py-4 bg-white rounded-lg border border-dashed border-slate-200 text-xs text-slate-500 space-y-1.5">
                <div>当前表内未找到符合你条件的岗位</div>
                {profileActive && posTab === 'qualified' && (
                  <button
                    onClick={() => setPosTab('all')}
                    className="text-blue-600 underline cursor-pointer"
                  >
                    点此查看全部 {totalPositions} 个岗位核对卡点
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {visiblePositions.slice(0, 80).map((pr) => (
                  <div
                    key={`${pr.position.sourceName}-${pr.position.rowIndex}`}
                    className={`rounded-lg border p-2.5 bg-white text-[11px] space-y-1 ${
                      profileActive && pr.fit === 'match'
                        ? 'border-emerald-300 bg-emerald-50/30'
                        : profileActive && pr.fit === 'mismatch'
                        ? 'border-slate-200 opacity-75'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-bold text-slate-900">
                        {profileActive && (
                          <span className="mr-1">
                            {pr.displayTier === 'precise'
                              ? '🟢'
                              : pr.displayTier === 'qualified'
                              ? '🔵'
                              : pr.displayTier === 'pending'
                              ? '🟡'
                              : pr.displayTier === 'low_fit'
                              ? '⚪'
                              : '❌'}
                          </span>
                        )}
                        {pr.position.postName}
                        {pr.position.unit && pr.position.unit !== pr.position.postName && (
                          <span className="font-normal text-slate-500 ml-1">
                            · {pr.position.unit}
                          </span>
                        )}
                      </div>
                      {pr.position.headcount && (
                        <span className="shrink-0 px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-semibold">
                          招{pr.position.headcount}人
                        </span>
                      )}
                    </div>
                    <div className="text-slate-700 space-y-0.5">
                      {pr.position.major && (
                        <div>
                          <span className="text-slate-400">专业：</span>
                          {pr.position.major}
                        </div>
                      )}
                      {(pr.position.education || pr.position.professionalTitle || pr.position.age) && (
                        <div>
                          {pr.position.education && (
                            <span className="mr-2">
                              <span className="text-slate-400">学历：</span>
                              {pr.position.education}
                            </span>
                          )}
                          {pr.position.professionalTitle && (
                            <span className="mr-2">
                              <span className="text-slate-400">职称/等级：</span>
                              {pr.position.professionalTitle}
                            </span>
                          )}
                          {pr.position.age && (
                            <span>
                              <span className="text-slate-400">年龄：</span>
                              {pr.position.age}
                            </span>
                          )}
                        </div>
                      )}
                      {(pr.position.gradStatus || pr.position.political || pr.position.workExp || pr.position.other) && (
                        <div className="text-slate-500">
                          <span className="text-slate-400">其他：</span>
                          {[pr.position.gradStatus, pr.position.political, pr.position.workExp, pr.position.other]
                            .filter(Boolean)
                            .join('；')}
                        </div>
                      )}
                    </div>
                    {profileActive && (pr.failReasons.length > 0 || pr.passReasons.length > 0 || pr.uncertainReasons.length > 0) && (
                      <div
                        className={`pt-1 border-t border-slate-100 ${
                          pr.fit === 'match'
                            ? 'text-emerald-700'
                            : pr.fit === 'mismatch'
                            ? 'text-rose-700'
                            : 'text-amber-700'
                        }`}
                      >
                        {pr.fit === 'mismatch'
                          ? `卡点：${pr.failReasons.join('；')}`
                          : pr.fit === 'match'
                          ? `命中：${pr.passReasons.join('；')}`
                          : `待核：${pr.uncertainReasons.join('；')}`}
                      </div>
                    )}
                  </div>
                ))}
                {visiblePositions.length > 80 && (
                  <div className="text-center text-[11px] text-slate-400 py-1">
                    已显示前 80 条，可用上方搜索框或点击「导出表格」查看全部 {visiblePositions.length} 条
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 3. 公告附件直达与拆表状态 */}
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="font-bold text-slate-800 flex items-center gap-1.5">
              <Paperclip className="w-3.5 h-3.5 text-blue-600" />
              岗位表与公告附件
              {item.attachments && item.attachments.length > 0 && (
                <span className="text-[11px] font-normal text-slate-400">
                  （{item.attachments.length} 个）
                </span>
              )}
            </div>
            <button
              disabled={enriching}
              onClick={() => void handleReEnrich()}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${enriching ? 'animate-spin' : ''}`} />
              {enriching ? '正在拆解...' : '重新解析门槛与附件'}
            </button>
          </div>

          {item.attachments && item.attachments.length > 0 ? (
            <div className="space-y-1.5">
              {item.attachments.map((att, idx) => (
                <button
                  key={idx}
                  onClick={() => onOpenExternal(att.url)}
                  className="w-full text-left p-2 rounded-lg bg-slate-50 hover:bg-blue-50/70 border border-slate-200/80 transition cursor-pointer space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-800 truncate flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                      {att.title}
                    </span>
                    <span
                      className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        att.parseStatus === 'parsed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : att.parseStatus === 'pending'
                          ? 'bg-blue-100 text-blue-700'
                          : att.parseStatus === 'skipped'
                          ? 'bg-slate-200 text-slate-600'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {att.parseStatus === 'parsed'
                        ? att.parsedRowCount > 0
                          ? `已拆 ${att.parsedRowCount} 岗`
                          : '已读文字'
                        : att.parseStatus === 'pending'
                        ? '待自动拆表'
                        : att.parseStatus === 'skipped'
                        ? '报名辅助表'
                        : '点此直接看'}
                    </span>
                  </div>
                  {att.errorHint && (
                    <div className="text-[11px] text-amber-700 pl-5">{att.errorHint}</div>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-slate-500">
              暂未发现独立下载附件（部分官网需点上方按钮进入原页面查看内嵌内容或登录后下载）。
            </div>
          )}
        </div>

        {/* 4. 正文提炼门槛标签与原文依据 */}
        {item.requirements && (item.requirements.cardBadges.length > 0 || item.requirements.rawExcerpts.length > 0) && (
          <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2 text-xs">
            <div className="font-bold text-slate-800">正文提取的报名门槛摘要</div>
            {item.requirements.cardBadges.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {item.requirements.cardBadges.map((b, i) => (
                  <span
                    key={i}
                    className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700 text-[11px] font-semibold"
                  >
                    {b}
                  </span>
                ))}
              </div>
            )}
            {item.requirements.rawExcerpts.length > 0 && (
              <div className="space-y-1 text-[11px] text-slate-600 pt-1 border-t border-slate-200/70">
                {item.requirements.rawExcerpts.map((ex, i) => (
                  <div key={i} className="leading-relaxed">
                    · {ex}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 关键信息卡 */}
        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="text-slate-500 w-16 shrink-0">所属地区</span>
            <span className="font-semibold text-slate-900">
              {item.city}
              {item.county ? ` · ${item.county}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <Building2 className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="text-slate-500 w-16 shrink-0">招录单位</span>
            <span className="font-medium text-slate-900">{item.organization}</span>
          </div>
          {item.headcount && (
            <div className="flex items-center gap-2 text-slate-700">
              <Users className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="text-slate-500 w-16 shrink-0">招录人数</span>
              <span className="font-bold text-blue-700">约 {item.headcount} 人</span>
            </div>
          )}
          <div className="flex items-start gap-2 text-slate-700">
            <CalendarClock className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
            <span className="text-slate-500 w-16 shrink-0">报名时段</span>
            <div className="space-y-1">
              <div className="font-semibold text-slate-900">
                {item.regStartAt || '见原文'} 至{' '}
                {item.regEndAt || (item.status === 'rolling' ? '长期/招满即止' : '请核对原文')}
              </div>
              <div className="text-[11px] text-slate-500 leading-relaxed">
                原文摘录：{item.regRawText}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 text-slate-700 pt-1 border-t border-slate-200/80">
            <Link2 className="w-4 h-4 text-slate-400 shrink-0" />
            <span className="text-slate-500 w-16 shrink-0">抓取来源</span>
            <span className="text-slate-700">
              [{LAYER_LABELS[item.sourceLayer] || item.sourceLayer}] {item.sourceName}（发文：{item.publishDate}）
            </span>
          </div>
        </div>

        {/* 编制标签及大白话解释 */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-slate-700">编制 / 用工性质识别</div>
          <div className="space-y-1.5">
            {item.categories.map((cat) => {
              const meta = CATEGORY_META[cat];
              if (!meta) return null;
              return (
                <div
                  key={cat}
                  className="rounded-lg px-3 py-2 text-xs border"
                  style={{ backgroundColor: meta.bg, borderColor: `${meta.color}33` }}
                >
                  <div className="font-bold" style={{ color: meta.color }}>
                    {meta.label}
                  </div>
                  <div className="text-slate-600 mt-0.5">{meta.desc}</div>
                </div>
              );
            })}
          </div>
        </div>

        {/* 补充 / 延期公告联动 */}
        {item.supplements && item.supplements.length > 0 && (
          <div className="rounded-xl border border-purple-200 bg-purple-50/70 p-3.5 space-y-2">
            <div className="text-xs font-bold text-purple-900 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-purple-600" />
              关联的补充 / 延期 / 核减公告
            </div>
            {item.supplements.map((sup, i) => (
              <button
                key={i}
                onClick={() => onOpenExternal(sup.url)}
                className="w-full text-left p-2 rounded-lg bg-white hover:bg-purple-100/50 border border-purple-200/80 text-xs transition cursor-pointer"
              >
                <div className="font-medium text-purple-900">{sup.title}</div>
                <div className="text-[11px] text-purple-700 mt-0.5">
                  发文：{sup.publishDate || '近期'}
                  {sup.detectedNewDeadline ? ` ｜ 自动更新截止至：${sup.detectedNewDeadline}` : ''}
                </div>
              </button>
            ))}
          </div>
        )}

        {/* 其他转载来源 */}
        {item.altSources && item.altSources.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-bold text-slate-700">同公告其他来源（已自动去重归并）</div>
            <div className="flex flex-wrap gap-1.5">
              {item.altSources.map((alt, i) => (
                <button
                  key={i}
                  onClick={() => onOpenExternal(alt.url)}
                  className="px-2.5 py-1 rounded-lg text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 transition cursor-pointer"
                >
                  {alt.name} ↗
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 个人备忘录 */}
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-slate-700 block">
            我的备忘笔记（自动保存在本机）
          </label>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => onUpdateState(item.id, { userNote: note })}
            rows={3}
            placeholder="比如：岗位表第3行计算机专业符合、需提前准备学信网认证、截止前一天提醒孩子报名..."
            className="w-full rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500"
          />
        </div>
      </div>
    </aside>
  );
};
