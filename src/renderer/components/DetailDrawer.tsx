import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  RefreshCw,
  ScanText,
  Search,
  Sparkles,
  Star,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  AiEligibilityReview,
  Announcement,
  ApplicationStage,
  CandidateProfile,
  ExamSchedule,
  PositionRow,
  SessionMode,
} from '@shared/types';
import { APPLICATION_STAGE_META, ELIGIBILITY_META } from '@shared/constants';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '@shared/matcher';
import { CATEGORY_META, STATUS_META } from '@shared/shandong-regions';
import { PositionTableModal } from './PositionTableModal';

interface Props {
  announcementId: string | null;
  profile: CandidateProfile;
  sessionMode: SessionMode;
  activeTrialId: string | null;
  activeTrialLabel?: string;
  aiEnabled: boolean;
  localOcrEnabled: boolean;
  initialSearchKeyword?: string;
  savedPositionKeys: Set<string>;
  onClose: () => void;
  onDataChanged: () => void;
  onToggleBookmark: (id: string, next: boolean) => Promise<void>;
  onUpdateNote: (id: string, note: string) => Promise<void>;
  onUpsertTracker: (
    announcementId: string,
    patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule }
  ) => Promise<void>;
  onToggleSavePosition: (announcementId: string, pos: PositionRow) => Promise<void>;
  onOpenExternal: (url: string) => void;
}

const STAGE_ORDER: ApplicationStage[] = [
  'watching',
  'preparing',
  'applied_review',
  'wait_payment',
  'paid_exam',
  'written_done',
  'interview',
  'rejected',
  'dropped',
];

export const DetailDrawer: React.FC<Props> = ({
  announcementId,
  profile,
  sessionMode,
  activeTrialId,
  activeTrialLabel,
  aiEnabled,
  localOcrEnabled,
  initialSearchKeyword = '',
  savedPositionKeys,
  onClose,
  onDataChanged,
  onToggleBookmark,
  onUpdateNote,
  onUpsertTracker,
  onToggleSavePosition,
  onOpenExternal,
}) => {
  const [item, setItem] = useState<Announcement | null>(null);
  const [loading, setLoading] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiEligibilityReview | null>(null);
  const [aiError, setAiError] = useState('');
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrMessage, setOcrMessage] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [noteStatus, setNoteStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [posSearch, setPosSearch] = useState(initialSearchKeyword);
  const [tableModalOpen, setTableModalOpen] = useState(false);
  const [copiedFlag, setCopiedFlag] = useState<'link' | 'wechat' | null>(null);

  // 编辑报考日程弹层
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [schedDraft, setSchedDraft] = useState<ExamSchedule>({});
  const [savingSched, setSavingSched] = useState(false);

  // 高清长图缩放灯箱
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1);

  const noteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTrial = sessionMode === 'trial';

  useEffect(() => {
    setPosSearch(initialSearchKeyword);
  }, [initialSearchKeyword, announcementId]);

  useEffect(() => {
    if (!announcementId) {
      setItem(null);
      return;
    }
    let active = true;
    setLoading(true);
    setAiError('');
    setOcrMessage('');
    setEditingSchedule(false);
    setNoteStatus('idle');
    window.radarApi
      .getAnnouncementDetail(announcementId, {
        sessionMode,
        trialProfileId: activeTrialId || undefined,
      })
      .then((detail) => {
        if (!active) return;
        setItem(detail);
        setAiResult(detail?.aiReview || null);
        setNoteDraft(detail?.userNote || '');
        if (detail && !isTrial && !detail.isRead) {
          void window.radarApi
            .updateAnnouncementState(detail.id, { isRead: true }, 'main')
            .then(() => onDataChanged());
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
    };
  }, [announcementId, sessionMode, activeTrialId]);

  const evalRes = useMemo(() => {
    if (!item) return null;
    return evaluateAnnouncementFit(item, profile);
  }, [item, profile]);

  const filteredPreviewRows = useMemo(() => {
    if (!evalRes) return [];
    const tokens = posSearch
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (!tokens.length) return evalRes.positionResults;
    return evalRes.positionResults.filter((r) => {
      const hay = `${r.position.positionCode || ''} ${r.position.unit} ${r.position.postName} ${r.position.major} ${r.position.education} ${r.position.other}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [evalRes, posSearch]);

  if (!announcementId) return null;

  const mergedSchedule: ExamSchedule = {
    ...(item?.examSchedule || {}),
    ...(item?.manualSchedule || {}),
  };

  const handleNoteChange = (val: string) => {
    setNoteDraft(val);
    if (isTrial || !item) return;
    setNoteStatus('saving');
    if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
    const curId = item.id;
    noteTimerRef.current = setTimeout(async () => {
      try {
        await onUpdateNote(curId, val);
        setNoteStatus('saved');
      } catch {
        setNoteStatus('error');
      }
    }, 500);
  };

  const handleEnrichSingle = async () => {
    if (!item) return;
    setEnriching(true);
    try {
      const updated = await window.radarApi.enrichSingle(item.id);
      if (updated) {
        setItem(isTrial ? { ...updated, userNote: '', aiReview: null } : updated);
        onDataChanged();
      }
    } finally {
      setEnriching(false);
    }
  };

  const handleRunOcr = async () => {
    if (!item) return;
    setOcrLoading(true);
    setOcrMessage('');
    try {
      const res = await window.radarApi.runLocalOcr(item.id);
      setOcrMessage(res.message);
      if (res.announcement) {
        setItem(isTrial ? { ...res.announcement, userNote: '', aiReview: null } : res.announcement);
        onDataChanged();
      }
    } catch (e) {
      setOcrMessage(`识图失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setOcrLoading(false);
    }
  };

  const handleAiReview = async () => {
    if (!item) return;
    setAiLoading(true);
    setAiError('');
    try {
      const res = await window.radarApi.reviewWithAI(item.id, {
        sessionMode,
        trialProfileId: activeTrialId || undefined,
      });
      setAiResult(res);
      if (!isTrial) onDataChanged();
    } catch (e) {
      setAiError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiLoading(false);
    }
  };

  const handleStageChange = async (stage: ApplicationStage | null) => {
    if (!item || isTrial) return;
    await onUpsertTracker(item.id, { stage });
    setItem({ ...item, trackerStage: stage });
  };

  const openScheduleEditor = () => {
    setSchedDraft({
      applyUrl: mergedSchedule.applyUrl || '',
      applyEmail: mergedSchedule.applyEmail || '',
      payEndAt: mergedSchedule.payEndAt || '',
      admitCardStartAt: mergedSchedule.admitCardStartAt || '',
      writtenExamAt: mergedSchedule.writtenExamAt || '',
      interviewAt: mergedSchedule.interviewAt || '',
      accountHint: mergedSchedule.accountHint || '',
    });
    setEditingSchedule(true);
  };

  const saveScheduleEditor = async () => {
    if (!item || isTrial) return;
    setSavingSched(true);
    try {
      await onUpsertTracker(item.id, { manualSchedule: schedDraft });
      setItem({ ...item, manualSchedule: { ...(item.manualSchedule || {}), ...schedDraft } });
      setEditingSchedule(false);
    } finally {
      setSavingSched(false);
    }
  };

  const handleCopy = (kind: 'link' | 'wechat') => {
    if (!item) return;
    const text =
      kind === 'link'
        ? item.url
        : [
            `【${item.city}${item.county ? '·' + item.county : ''}】${item.title}`,
            item.regEndAt ? `报名截止：${item.regEndAt}` : item.isRolling ? '报名时间：长期有效/招满即止' : '',
            item.requirements?.cardBadges?.length ? `主要条件：${item.requirements.cardBadges.join(' / ')}` : '',
            `官方原文：${item.url}`,
          ]
            .filter(Boolean)
            .join('\n');
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedFlag(kind);
    setTimeout(() => setCopiedFlag(null), 1600);
  };

  const imageAtts = (item?.attachments || []).filter((a) => a.ext === 'image');
  const fileAtts = (item?.attachments || []).filter((a) => a.ext !== 'image');
  const eligStatus = evalRes?.eligibilityStatus || 'unset';
  const eligMeta = ELIGIBILITY_META[eligStatus];

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-slate-900/35 backdrop-blur-[1px] flex justify-end"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <aside className="w-full max-w-[740px] bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden">
          {/* 顶部工具栏 */}
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              {isTrial && (
                <span className="px-2 py-0.5 rounded-md bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-bold shrink-0">
                  试算视角：{activeTrialLabel}
                </span>
              )}
              <span className="text-xs font-bold text-slate-500 truncate">
                {item ? `${item.city}${item.county ? ' · ' + item.county : ''} ｜ ${item.sourceName}` : '正在加载详情...'}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {item && (
                <>
                  <button
                    type="button"
                    onClick={() => handleCopy('wechat')}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-medium flex items-center gap-1 cursor-pointer"
                  >
                    {copiedFlag === 'wechat' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedFlag === 'wechat' ? '已复制摘要' : '发微信摘要'}
                  </button>
                  {!isTrial && (
                    <button
                      type="button"
                      onClick={() =>
                        void onToggleBookmark(item.id, !item.isBookmarked).then(() =>
                          setItem({ ...item, isBookmarked: !item.isBookmarked })
                        )
                      }
                      className={`px-2.5 py-1.5 rounded-lg border text-xs font-bold flex items-center gap-1 cursor-pointer ${
                        item.isBookmarked
                          ? 'bg-amber-50 border-amber-300 text-amber-800'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Bookmark className={`w-3.5 h-3.5 ${item.isBookmarked ? 'fill-current' : ''}`} />
                      {item.isBookmarked ? '已收藏' : '收藏'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenExternal(item.url)}
                    className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    打开官网原文
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-200 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* 抽屉正文 */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
            {loading || !item ? (
              <div className="py-20 flex flex-col items-center justify-center text-slate-400 gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
                <span>正在读取完整公告与岗位表...</span>
              </div>
            ) : (
              <>
                {/* 1. 标题与核心标签 */}
                <section className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-md font-bold border ${STATUS_META[item.status]?.colorClass || ''}`}>
                      {STATUS_META[item.status]?.label || item.status}
                    </span>
                    {item.categories.map((c) => (
                      <span key={c} className={`px-2 py-0.5 rounded-md border font-medium ${CATEGORY_META[c]?.colorClass || ''}`}>
                        {CATEGORY_META[c]?.label || c}
                      </span>
                    ))}
                    {item.publishDate && <span className="text-slate-400 ml-1">发布于 {item.publishDate}</span>}
                  </div>
                  <h2 className="text-base font-extrabold text-slate-950 leading-snug">{item.title}</h2>
                  {item.summary && <p className="text-slate-600 leading-relaxed">{item.summary}</p>}
                  {item.regRawText && (
                    <div className="rounded-xl bg-blue-50/70 border border-blue-200/80 px-3 py-2 text-blue-950 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <strong>报名时间：</strong>
                        {item.regEndAt
                          ? `${item.regStartAt ? item.regStartAt + ' 至 ' : '截至 '} ${item.regEndAt}`
                          : item.isRolling
                          ? '长期有效 / 招满即止'
                          : item.regRawText}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy('link')}
                        className="text-blue-700 hover:underline font-medium cursor-pointer"
                      >
                        {copiedFlag === 'link' ? '✓ 已复制原文链接' : '复制原文链接'}
                      </button>
                    </div>
                  )}
                </section>

                {/* 2. 本人报考进度状态机 + 报考日程与入口（试算模式下隐藏防误改） */}
                {!isTrial && (
                  <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                        <CalendarClock className="w-4 h-4 text-blue-600" />
                        我的报考进度与日程安排
                      </div>
                      <button
                        type="button"
                        onClick={openScheduleEditor}
                        className="text-blue-600 hover:text-blue-800 font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        补充/修正日程
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {STAGE_ORDER.map((st) => {
                        const meta = APPLICATION_STAGE_META[st];
                        const active = item.trackerStage === st;
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => void handleStageChange(active ? null : st)}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition cursor-pointer ${
                              active
                                ? meta.badgeClass + ' ring-1 ring-current shadow-xs'
                                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {active ? '✓ ' : ''}
                            {meta.shortLabel}
                          </button>
                        );
                      })}
                    </div>

                    {/* 关键考务节点与官方报名入口 */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px]">
                      {mergedSchedule.applyUrl && (
                        <div className="sm:col-span-2 rounded-xl bg-white border border-blue-200 p-2.5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-bold text-blue-900">自动识别到的报名系统入口</div>
                            <div className="text-slate-500 truncate">{mergedSchedule.applyUrl}</div>
                            <div className="text-[10px] text-amber-700 mt-0.5">
                              ⚠ 填报身份证号前，请确认该链接域名与官方原文一致
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenExternal(mergedSchedule.applyUrl!)}
                            className="px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold shrink-0 cursor-pointer"
                          >
                            去报名系统
                          </button>
                        </div>
                      )}
                      {mergedSchedule.applyEmail && (
                        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                          <span className="text-slate-400">报名邮箱：</span>
                          <span className="font-mono font-semibold text-slate-800">{mergedSchedule.applyEmail}</span>
                        </div>
                      )}
                      {mergedSchedule.payEndAt && (
                        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                          <span className="text-slate-400">缴费截止：</span>
                          <span className="font-semibold text-amber-800">{mergedSchedule.payEndAt}</span>
                        </div>
                      )}
                      {mergedSchedule.admitCardStartAt && (
                        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                          <span className="text-slate-400">准考证打印：</span>
                          <span className="font-semibold text-indigo-800">{mergedSchedule.admitCardStartAt}</span>
                        </div>
                      )}
                      {mergedSchedule.writtenExamAt && (
                        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                          <span className="text-slate-400">笔试时间：</span>
                          <span className="font-bold text-rose-700">{mergedSchedule.writtenExamAt}</span>
                        </div>
                      )}
                      {mergedSchedule.interviewAt && (
                        <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                          <span className="text-slate-400">面试时间：</span>
                          <span className="font-bold text-purple-700">{mergedSchedule.interviewAt}</span>
                        </div>
                      )}
                      {mergedSchedule.accountHint && (
                        <div className="sm:col-span-2 rounded-lg bg-white border border-slate-200 px-2.5 py-1.5">
                          <span className="text-slate-400">账号备忘：</span>
                          <span className="text-slate-700">{mergedSchedule.accountHint}</span>
                        </div>
                      )}
                    </div>

                    {/* 内联日程编辑器 */}
                    {editingSchedule && (
                      <div className="rounded-xl bg-white border border-blue-200 p-3 space-y-2.5">
                        <div className="font-bold text-slate-800">手动录入或修正报考节点（会同步到「报考日历」并开启提醒）</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div>
                            <label className="text-[11px] text-slate-500 block mb-0.5">缴费截止（如 2026-05-12 17:00）</label>
                            <input
                              value={schedDraft.payEndAt || ''}
                              onChange={(e) => setSchedDraft({ ...schedDraft, payEndAt: e.target.value })}
                              placeholder="YYYY-MM-DD HH:mm"
                              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] text-slate-500 block mb-0.5">打印准考证日（如 2026-05-20）</label>
                            <input
                              value={schedDraft.admitCardStartAt || ''}
                              onChange={(e) => setSchedDraft({ ...schedDraft, admitCardStartAt: e.target.value })}
                              placeholder="YYYY-MM-DD"
                              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] text-slate-500 block mb-0.5">笔试时间（如 2026-05-24 09:00）</label>
                            <input
                              value={schedDraft.writtenExamAt || ''}
                              onChange={(e) => setSchedDraft({ ...schedDraft, writtenExamAt: e.target.value })}
                              placeholder="YYYY-MM-DD HH:mm"
                              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] text-slate-500 block mb-0.5">面试时间（如 2026-06-15）</label>
                            <input
                              value={schedDraft.interviewAt || ''}
                              onChange={(e) => setSchedDraft({ ...schedDraft, interviewAt: e.target.value })}
                              placeholder="YYYY-MM-DD"
                              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="text-[11px] text-slate-500 block mb-0.5">报名账号/密码备忘（仅提示如“手机号+常用密码”，勿存银行卡）</label>
                            <input
                              value={schedDraft.accountHint || ''}
                              onChange={(e) => setSchedDraft({ ...schedDraft, accountHint: e.target.value })}
                              placeholder="例如：微信扫码登录 / 手机号 138xxxx 注册"
                              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                            />
                          </div>
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingSchedule(false)}
                            className="px-3 py-1 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            disabled={savingSched}
                            onClick={() => void saveScheduleEditor()}
                            className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold cursor-pointer"
                          >
                            {savingSched ? '保存中...' : '保存日程'}
                          </button>
                        </div>
                      </div>
                    )}
                  </section>
                )}

                {/* 3. 条件核对结论 + 软提醒 + 可选 AI 核对 */}
                {hasConfiguredProfile(profile) && evalRes && (
                  <section className="rounded-2xl border border-slate-200 p-4 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className={`px-2.5 py-0.5 rounded-lg font-bold border ${eligMeta?.badgeClass || ''}`}>
                          {eligMeta?.label || '条件评估'}
                        </span>
                        <span className="font-bold text-slate-800">{evalRes.headline}</span>
                      </div>
                      {aiEnabled && (
                        <button
                          type="button"
                          disabled={aiLoading}
                          onClick={() => void handleAiReview()}
                          className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 font-bold flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          {aiLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                          {aiResult ? '重新让 AI 复核' : 'AI 帮我逐条核对'}
                        </button>
                      )}
                    </div>

                    {evalRes.passReasons.length > 0 && (
                      <div className="space-y-1 text-emerald-800">
                        {evalRes.passReasons.slice(0, 4).map((r, i) => (
                          <div key={i} className="flex items-start gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                            <span>{r}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {evalRes.softReminders && evalRes.softReminders.length > 0 && (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 p-2.5 space-y-1 text-amber-900">
                        <div className="font-bold flex items-center gap-1 text-amber-800">
                          <AlertCircle className="w-3.5 h-3.5" />
                          以下细节请人工自查确认（未发现硬冲突，因此已为你保留在主列表）
                        </div>
                        {evalRes.softReminders.map((sr, i) => (
                          <div key={i} className="pl-4 text-[11px]">
                            • <strong>{sr.label}</strong>：{sr.requirementText}
                          </div>
                        ))}
                      </div>
                    )}

                    {evalRes.uncertainReasons.length > 0 && (
                      <div className="space-y-1 text-slate-600">
                        {evalRes.uncertainReasons.slice(0, 3).map((r, i) => (
                          <div key={i} className="flex items-start gap-1.5">
                            <HelpCircle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                            <span>{r}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {evalRes.failReasons.length > 0 && (
                      <div className="space-y-1 text-rose-700">
                        {evalRes.failReasons.map((r, i) => (
                          <div key={i}>✕ {r}</div>
                        ))}
                      </div>
                    )}

                    {aiError && <div className="text-rose-600 bg-rose-50 rounded-lg px-2.5 py-1.5">{aiError}</div>}

                    {aiResult && (
                      <div className="rounded-xl bg-indigo-50/70 border border-indigo-200 p-3 space-y-1.5">
                        <div className="font-bold text-indigo-900 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                          AI 辅助复核结论：{aiResult.summary}
                        </div>
                        {aiResult.reasons.map((rs, i) => (
                          <div key={i} className="text-indigo-950/90 pl-4">
                            • {rs}
                          </div>
                        ))}
                        {aiResult.suggestedPositions.length > 0 && (
                          <div className="text-indigo-800 font-semibold pl-4">
                            推荐优先看：{aiResult.suggestedPositions.join('、')}
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {/* 4. 岗位表明细预览 + 一键大屏展开 */}
                <section className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                      <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                      岗位表明细（已拆出 {item.positions?.length || 0} 个岗位）
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={enriching}
                        onClick={() => void handleEnrichSingle()}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 font-medium flex items-center gap-1 cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${enriching ? 'animate-spin' : ''}`} />
                        {enriching ? '重新拆表中...' : '重新拆解岗位表'}
                      </button>
                      {(item.positions?.length || 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => setTableModalOpen(true)}
                          className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Maximize2 className="w-3.5 h-3.5" />
                          大屏展开全部
                        </button>
                      )}
                    </div>
                  </div>

                  {(item.positions?.length || 0) > 0 ? (
                    <>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                        <input
                          value={posSearch}
                          onChange={(e) => setPosSearch(e.target.value)}
                          placeholder="在当前公告的岗位表里筛选专业、单位或岗位名..."
                          className="w-full pl-8 pr-7 py-1.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:border-blue-500 text-xs"
                        />
                        {posSearch && (
                          <button
                            type="button"
                            onClick={() => setPosSearch('')}
                            className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="rounded-xl border border-slate-200 overflow-x-auto">
                        <table className="w-full text-left border-collapse text-[11px]">
                          <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                            <tr>
                              {!isTrial && <th className="py-2 px-2 w-8">星标</th>}
                              <th className="py-2 px-2 w-20">结论</th>
                              <th className="py-2 px-2">单位 / 岗位</th>
                              <th className="py-2 px-2 w-10 text-center">人数</th>
                              <th className="py-2 px-2">学历与专业要求</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredPreviewRows.slice(0, 30).map((r, idx) => {
                              const p = r.position;
                              const pKey = p.positionKey || String(p.rowIndex);
                              const saved = !isTrial && savedPositionKeys.has(pKey);
                              const pMeta = ELIGIBILITY_META[r.eligibilityStatus || 'unset'];
                              return (
                                <tr key={`${pKey}-${idx}`} className="hover:bg-blue-50/40 align-top">
                                  {!isTrial && (
                                    <td className="py-2 px-2">
                                      <button
                                        type="button"
                                        onClick={() => void onToggleSavePosition(item.id, p)}
                                        className={`p-1 rounded cursor-pointer ${
                                          saved ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'
                                        }`}
                                        title={saved ? '取消星标岗位' : '星标收藏该岗位'}
                                      >
                                        <Star className={`w-3.5 h-3.5 ${saved ? 'fill-current' : ''}`} />
                                      </button>
                                    </td>
                                  )}
                                  <td className="py-2 px-2">
                                    {r.eligibilityStatus && r.eligibilityStatus !== 'unset' && pMeta ? (
                                      <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold border ${pMeta.badgeClass}`}>
                                        {pMeta.badgeText}
                                      </span>
                                    ) : (
                                      <span className="text-slate-400">-</span>
                                    )}
                                  </td>
                                  <td className="py-2 px-2">
                                    <div className="font-bold text-slate-900">{p.postName || '-'}</div>
                                    <div className="text-slate-500">{p.unit}</div>
                                  </td>
                                  <td className="py-2 px-2 text-center font-bold">{p.headcount ?? '-'}</td>
                                  <td className="py-2 px-2">
                                    <div className="text-slate-800">{p.major || '-'}</div>
                                    <div className="text-slate-500 mt-0.5">
                                      {[p.education, p.degree, p.age, p.other].filter(Boolean).join(' ｜ ')}
                                    </div>
                                    {r.softReminders && r.softReminders.length > 0 && (
                                      <div className="text-amber-700 mt-0.5">
                                        ⚠ {r.softReminders.map((s) => s.label).join('；')}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        {filteredPreviewRows.length > 30 && (
                          <div className="p-2.5 bg-slate-50 border-t border-slate-200 text-center">
                            <button
                              type="button"
                              onClick={() => setTableModalOpen(true)}
                              className="text-emerald-700 hover:underline font-bold cursor-pointer"
                            >
                              仅预览前 30 条，点击大屏查看全部 {filteredPreviewRows.length} 个岗位 →
                            </button>
                          </div>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="rounded-xl bg-slate-50 border border-dashed border-slate-200 p-3.5 text-slate-500">
                      本公告暂未拆出分列岗位表（可能岗位直接写在正文、图片长图或需在官网点击下载附件）。
                    </div>
                  )}
                </section>

                {/* 5. 高清招聘长图画廊 + 缩放灯箱 + Windows 本地免费识图 (D6 / H08) */}
                {imageAtts.length > 0 && (
                  <section className="space-y-2.5 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                        <ImageIcon className="w-4 h-4 text-indigo-600" />
                        招聘长图预览（{imageAtts.length} 张，点击可放大细看）
                      </div>
                      {localOcrEnabled && (
                        <button
                          type="button"
                          disabled={ocrLoading}
                          onClick={() => void handleRunOcr()}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-300 text-white font-bold flex items-center gap-1 cursor-pointer"
                        >
                          {ocrLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanText className="w-3.5 h-3.5" />}
                          {ocrLoading ? '本机免费识图中...' : '一键提取图片文字（免付费）'}
                        </button>
                      )}
                    </div>

                    {ocrMessage && (
                      <div className="rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-1.5 text-indigo-900">
                        {ocrMessage}
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {imageAtts.map((img, i) => (
                        <button
                          key={img.url + i}
                          type="button"
                          onClick={() => {
                            setLightboxUrl(img.url);
                            setLightboxZoom(1);
                          }}
                          className="group relative rounded-xl border border-slate-200 overflow-hidden bg-slate-100 aspect-[4/3] cursor-pointer hover:border-indigo-400"
                        >
                          <img
                            src={img.url}
                            alt={img.title || '招聘图片'}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover group-hover:scale-105 transition"
                          />
                          <div className="absolute inset-x-0 bottom-0 bg-slate-900/60 text-white text-[10px] px-2 py-1 truncate">
                            点击高清放大
                          </div>
                        </button>
                      ))}
                    </div>

                    {item.ocrText && (
                      <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
                        <div className="font-bold text-slate-700 text-[11px]">
                          图片提取文字（仅供参考，关键日期请以原图为准）
                        </div>
                        <pre className="whitespace-pre-wrap font-sans text-[11px] text-slate-600 max-h-48 overflow-y-auto leading-relaxed">
                          {item.ocrText}
                        </pre>
                      </div>
                    )}
                  </section>
                )}

                {/* 6. 附件下载清单 */}
                {fileAtts.length > 0 && (
                  <section className="space-y-2 pt-2 border-t border-slate-100">
                    <div className="font-bold text-slate-900 text-sm">官方附件（{fileAtts.length} 份）</div>
                    <div className="space-y-1.5">
                      {fileAtts.map((att, idx) => (
                        <div
                          key={att.url + idx}
                          className="rounded-xl border border-slate-200 px-3 py-2 flex items-center justify-between gap-2 bg-white"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-800 truncate">{att.title}</div>
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              {att.ext.toUpperCase()}
                              {att.parsedRowCount > 0 ? ` · 已拆 ${att.parsedRowCount} 岗` : ''}
                              {att.errorHint ? ` · ${att.errorHint}` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onOpenExternal(att.url)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 hover:text-blue-700 text-slate-700 font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            打开/下载
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* 7. 补充公告 / 核减变更 / 已报名后续考务通知 (O02) */}
                {item.supplements && item.supplements.length > 0 && (
                  <section className="space-y-2 pt-2 border-t border-slate-100">
                    <div className="font-bold text-slate-900 text-sm">关联补充与后续考务通知</div>
                    <div className="space-y-1.5">
                      {item.supplements.map((s, idx) => (
                        <button
                          key={s.url + idx}
                          type="button"
                          onClick={() => onOpenExternal(s.url)}
                          className={`w-full text-left rounded-xl border px-3 py-2 transition cursor-pointer ${
                            s.kind === 'post_exam_followup'
                              ? 'bg-purple-50 border-purple-200 hover:bg-purple-100/70'
                              : s.kind === 'cancel_adjust'
                              ? 'bg-rose-50 border-rose-200 hover:bg-rose-100/70'
                              : 'bg-orange-50 border-orange-200 hover:bg-orange-100/70'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-900">{s.title}</span>
                            <span className="text-[10px] text-slate-500 shrink-0">{s.publishDate || ''}</span>
                          </div>
                          {s.detectedNewDeadline && (
                            <div className="text-[11px] text-orange-800 mt-0.5">
                              检测到延长截止时间：{s.detectedNewDeadline}
                            </div>
                          )}
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {/* 8. 个人笔记（500ms 防抖 + 等待真实磁盘落盘后才显“已自动保存” B05；试算模式隐藏） */}
                {!isTrial && (
                  <section className="space-y-1.5 pt-2 border-t border-slate-100">
                    <div className="flex items-center justify-between">
                      <label className="font-bold text-slate-900 text-sm">我的个人备忘</label>
                      <span className="text-[11px] text-slate-400">
                        {noteStatus === 'saving'
                          ? '正在写入本机保存...'
                          : noteStatus === 'saved'
                          ? '✓ 已自动保存到本机'
                          : noteStatus === 'error'
                          ? '保存失败，请重试'
                          : '输入后自动保存，升级软件绝不丢失'}
                      </span>
                    </div>
                    <textarea
                      value={noteDraft}
                      onChange={(e) => handleNoteChange(e.target.value)}
                      rows={3}
                      placeholder="记一下心仪岗位代码、需要准备的证明材料、报录比情况或咨询电话..."
                      className="w-full rounded-xl border border-slate-200 bg-slate-50 focus:bg-white p-3 text-xs text-slate-800 focus:outline-none focus:border-blue-500 resize-y"
                    />
                  </section>
                )}
              </>
            )}
          </div>
        </aside>
      </div>

      {/* 全屏岗位表弹窗 */}
      {item && evalRes && (
        <PositionTableModal
          open={tableModalOpen}
          announcement={item}
          positionResults={evalRes.positionResults}
          savedPositionKeys={savedPositionKeys}
          sessionMode={sessionMode}
          initialKeyword={posSearch}
          onClose={() => setTableModalOpen(false)}
          onToggleSavePosition={(pos) => onToggleSavePosition(item.id, pos)}
          onExportThisNotice={async () => {
            await window.radarApi.exportExcel(
              { tab: 'all', sessionMode, trialProfileId: activeTrialId || undefined },
              false,
              [item.id]
            );
          }}
        />
      )}

      {/* 高清长图缩放灯箱 */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/85 flex flex-col"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxUrl(null);
          }}
        >
          <div className="px-5 py-3 bg-slate-900/90 text-white flex items-center justify-between gap-3 shrink-0">
            <div className="text-xs font-bold">招聘原图高清查看（可滚动与缩放）</div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.max(0.5, Number((z - 0.5).toFixed(1))))}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                title="缩小"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono w-12 text-center">{Math.round(lightboxZoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.min(3.5, Number((z + 0.5).toFixed(1))))}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                title="放大"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onOpenExternal(lightboxUrl)}
                className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-xs font-semibold cursor-pointer"
              >
                浏览器打开原图
              </button>
              <button
                type="button"
                onClick={() => setLightboxUrl(null)}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto p-6 flex items-start justify-center">
            <img
              src={lightboxUrl}
              alt="招聘长图"
              referrerPolicy="no-referrer"
              style={{ width: `${Math.round(lightboxZoom * 100)}%`, maxWidth: 'none' }}
              className="rounded-lg shadow-2xl bg-white"
            />
          </div>
        </div>
      )}
    </>
  );
};
