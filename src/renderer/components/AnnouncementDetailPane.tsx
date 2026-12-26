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
  Minimize2,
  RefreshCw,
  RotateCcw,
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
  EligibilityStatus,
  ExamSchedule,
  PositionMatchResult,
  PositionRow,
  SessionMode,
} from '@shared/types';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '@shared/matcher';
import {
  getCategoryTone,
  getEligibilityTone,
  getStatusTone,
  STAGE_TONE,
} from '../design/semantic';
import { NoteSaveStatus } from '../hooks/useNoteDraftStore';
import { PositionTableModal } from './PositionTableModal';
import { EmptyState } from './ui/EmptyState';
import { SegmentedControl } from './ui/SegmentedControl';
import { SelectMenu } from './ui/SelectMenu';
import { SemanticBadge } from './ui/SemanticBadge';
import { DetailSkeleton } from './ui/Skeleton';

interface Props {
  mode: 'inline' | 'drawer';
  announcementId: string | null;
  refreshNonce?: number;
  profile: CandidateProfile;
  sessionMode: SessionMode;
  activeTrialId: string | null;
  activeTrialLabel?: string;
  aiEnabled: boolean;
  localOcrEnabled: boolean;
  initialSearchKeyword?: string;
  savedPositionKeys: Set<string>;
  focusReading?: boolean;
  getNoteDraft: (id: string | null, serverNote: string) => { value: string; status: NoteSaveStatus; dirty: boolean };
  onChangeNoteDraft: (id: string, nextVal: string, serverBaseVal?: string) => void;
  onFlushNote: (id: string) => void;
  onRetryNoteSave: (id: string) => void;
  onShowToast?: (msg: string) => void;
  onToggleFocusReading?: () => void;
  onClose: () => void;
  onDataChanged: () => void;
  onToggleBookmark: (id: string, next: boolean) => Promise<boolean>;
  onUpsertTracker: (
    announcementId: string,
    patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule }
  ) => Promise<void>;
  onToggleSavePosition: (announcementId: string, pos: PositionRow) => Promise<void>;
  onOpenExternal: (url: string) => void;
}

type PosEligTab = 'all' | 'confirmed_eligible' | 'likely_eligible_check' | 'needs_manual_review' | 'excluded';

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

function splitDateAndTime(raw?: string | null): { date: string; time: string } {
  const s = (raw || '').trim();
  if (!s) return { date: '', time: '' };
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  if (!m) return { date: '', time: '' };
  return { date: m[1], time: m[2] || '' };
}

function combineDateAndTime(date: string, time: string): string {
  const d = date.trim();
  if (!d) return '';
  const t = time.trim();
  return t ? `${d} ${t}` : d;
}

const ScheduleDateField: React.FC<{
  label: string;
  value?: string | null;
  withTime?: boolean;
  onChange: (next: string) => void;
}> = ({ label, value, withTime = false, onChange }) => {
  const { date, time } = splitDateAndTime(value);
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-[#5B677A]">{label}</label>
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="text-[11px] text-[#5B677A] hover:text-rose-600 cursor-pointer"
          >
            清空
          </button>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <input
          type="date"
          value={date}
          onChange={(e) => onChange(combineDateAndTime(e.target.value, withTime ? time : ''))}
          className="flex-1 min-w-0 h-8 rounded-lg border border-slate-200 bg-white px-2 text-[12px] text-[#0F172A] tabular-nums focus:outline-none focus:border-[#1D4ED8]"
        />
        {withTime && (
          <input
            type="time"
            value={time}
            disabled={!date}
            onChange={(e) => onChange(combineDateAndTime(date, e.target.value))}
            title={date ? '可选填具体截止/开考时分' : '请先选择日期'}
            className="w-[92px] h-8 rounded-lg border border-slate-200 bg-white disabled:bg-slate-50 disabled:text-slate-400 px-2 text-[12px] text-[#0F172A] tabular-nums focus:outline-none focus:border-[#1D4ED8]"
          />
        )}
      </div>
    </div>
  );
};

/**
 * 商业级公告详情与结构化岗位工作区（同时承担宽屏常驻右栏 inline + 窄屏/跨页抽屉 drawer）：
 * - P0-02：彻底移除加载自动写已读副作用，严格绑定请求序号与当前 announcementId 防快切串写
 * - P1-08：岗位表按真实 eligibilityStatus 分档（高度匹配 / 需自查 / 核原文 / 偏低或不符）
 * - 结构化岗位行卡片彻底根治旧版“单位/岗位被挤成 1 字 1 行细面条”
 */
export const AnnouncementDetailPane: React.FC<Props> = ({
  mode,
  announcementId,
  refreshNonce = 0,
  profile,
  sessionMode,
  activeTrialId,
  activeTrialLabel,
  aiEnabled,
  localOcrEnabled,
  initialSearchKeyword = '',
  savedPositionKeys,
  focusReading = false,
  getNoteDraft,
  onChangeNoteDraft,
  onFlushNote,
  onRetryNoteSave,
  onShowToast,
  onToggleFocusReading,
  onClose,
  onDataChanged,
  onToggleBookmark,
  onUpsertTracker,
  onToggleSavePosition,
  onOpenExternal,
}) => {
  const [item, setItem] = useState<Announcement | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [enrichingId, setEnrichingId] = useState<string | null>(null);
  const [aiLoadingId, setAiLoadingId] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AiEligibilityReview | null>(null);
  const [aiError, setAiError] = useState('');
  const [ocrLoadingId, setOcrLoadingId] = useState<string | null>(null);
  const [ocrMessage, setOcrMessage] = useState('');
  const [posSearch, setPosSearch] = useState(initialSearchKeyword);
  const [posEligTab, setPosEligTab] = useState<PosEligTab>('all');
  const [tableModalOpen, setTableModalOpen] = useState(false);
  const [copiedFlag, setCopiedFlag] = useState<string | null>(null);

  const [editingSchedule, setEditingSchedule] = useState(false);
  const [schedDraft, setSchedDraft] = useState<ExamSchedule>({});
  const [savingSchedId, setSavingSchedId] = useState<string | null>(null);

  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [brokenImgUrls, setBrokenImgUrls] = useState<Set<string>>(() => new Set());
  const [expandedPosKeys, setExpandedPosKeys] = useState<Set<string>>(() => new Set());

  const detailReqSeqRef = useRef(0);
  const activeAnnIdRef = useRef<string | null>(announcementId);
  activeAnnIdRef.current = announcementId;
  const userPickedPosTabForIdRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const isTrial = sessionMode === 'trial';
  const enriching = Boolean(item && enrichingId === item.id);
  const aiLoading = Boolean(item && aiLoadingId === item.id);
  const ocrLoading = Boolean(item && ocrLoadingId === item.id);
  const savingSched = Boolean(item && savingSchedId === item.id);

  // 切换公告时重置局部视图状态，防止旧弹窗/旧灯箱串到新公告（与顶栏搜索关键词解耦）
  useEffect(() => {
    setPosEligTab('all');
    userPickedPosTabForIdRef.current = null;
    setTableModalOpen(false);
    setLightboxUrl(null);
    setEditingSchedule(false);
    setAiError('');
    setOcrMessage('');
    setLoadError('');
    setBrokenImgUrls(new Set());
    setExpandedPosKeys(new Set());
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [announcementId]);

  useEffect(() => {
    setPosSearch(initialSearchKeyword);
  }, [announcementId, initialSearchKeyword]);

  // 灯箱或大屏弹窗内 Esc 优先关闭自身（若内部有下拉菜单展开，先交给下拉消费 Esc）
  useEffect(() => {
    if (!lightboxUrl && !tableModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!lightboxUrl && document.querySelector('[data-popover-open="true"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (lightboxUrl) setLightboxUrl(null);
        else if (tableModalOpen) setTableModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [lightboxUrl, tableModalOpen]);

  // 严格按请求序号加载详情，彻底不触发 isRead 副作用（P0-02）
  useEffect(() => {
    const seq = ++detailReqSeqRef.current;
    if (!announcementId) {
      setItem(null);
      setAiResult(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setItem(null); // 立即解除旧公告动作绑定，杜绝加载期间误操作上一条公告
    setAiResult(null);
    setLoadError('');

    window.radarApi
      .getAnnouncementDetail(announcementId, {
        sessionMode,
        trialProfileId: activeTrialId || undefined,
      })
      .then((detail) => {
        if (seq !== detailReqSeqRef.current) return;
        if (!detail) {
          setItem(null);
          setLoadError('未找到该公告（可能已被清理或不在本地库中）');
          return;
        }
        setItem(detail);
        setAiResult(detail.aiReview || null);
      })
      .catch((err) => {
        if (seq !== detailReqSeqRef.current) return;
        setItem(null);
        setLoadError(err instanceof Error ? err.message : '读取公告详情失败');
      })
      .finally(() => {
        if (seq === detailReqSeqRef.current) setLoading(false);
      });
  }, [announcementId, sessionMode, activeTrialId]);

  // 静默同步：当左栏收藏/进度或后台拆表更新数据时，无闪烁刷新当前已打开的公告详情
  const prevRefreshNonceRef = useRef(refreshNonce);
  useEffect(() => {
    if (refreshNonce === prevRefreshNonceRef.current) return;
    prevRefreshNonceRef.current = refreshNonce;
    if (!announcementId) return;
    const seq = ++detailReqSeqRef.current;
    window.radarApi
      .getAnnouncementDetail(announcementId, {
        sessionMode,
        trialProfileId: activeTrialId || undefined,
      })
      .then((detail) => {
        if (seq !== detailReqSeqRef.current) return;
        if (!detail) {
          setItem(null);
          setLoadError('未找到该公告（可能已被清理或不在本地库中）');
          return;
        }
        setItem(detail);
        setAiResult(detail.aiReview || null);
        setLoadError('');
      })
      .catch(() => {
        // ignore background silent sync error
      })
      .finally(() => {
        if (seq === detailReqSeqRef.current) setLoading(false);
      });
  }, [refreshNonce, announcementId, sessionMode, activeTrialId]);

  const evalRes = useMemo(() => {
    if (!item) return null;
    return evaluateAnnouncementFit(item, profile);
  }, [item, profile]);

  const profileConfigured = useMemo(() => hasConfiguredProfile(profile), [profile]);

  // 未填个人条件（或试算档案未设专业学历）时，自动回退展示全部原始岗位行，绝不出现“共 23 岗但全部 0”
  const displayPositionResults = useMemo<PositionMatchResult[]>(() => {
    if (evalRes && evalRes.positionResults.length > 0) return evalRes.positionResults;
    const raw = item?.positions || [];
    if (raw.length === 0) return [];
    return raw.map((position) => ({
      position,
      fit: 'maybe',
      eligibilityStatus: 'unset',
      displayTier: 'pending',
      passReasons: [],
      uncertainReasons: [],
      failReasons: [],
      softReminders: [],
    }));
  }, [evalRes, item]);

  const posCounts = useMemo(() => {
    const rows = displayPositionResults;
    let confirmed = 0;
    let likely = 0;
    let manual = 0;
    let excluded = 0;
    for (const r of rows) {
      const es = r.eligibilityStatus || 'unset';
      if (es === 'confirmed_eligible') confirmed++;
      else if (es === 'likely_eligible_check') likely++;
      else if (es === 'needs_manual_review') manual++;
      else if (es === 'low_fit' || es === 'ineligible') excluded++;
    }
    return { total: rows.length, confirmed, likely, manual, excluded };
  }, [displayPositionResults]);

  // 智能聚焦：已设条件且存在可报岗与被排除岗混排时，默认定位到「高度匹配」或「需自查」；
  // 若条件被清空或用户在自动聚焦状态下输入表内搜索词，自动回落「全部」避免锁死搜索结果（P1-8）
  useEffect(() => {
    if (!profileConfigured) {
      setPosEligTab('all');
      return;
    }
    if (!item) return;
    if (userPickedPosTabForIdRef.current === item.id) return;
    if (posSearch.trim()) {
      setPosEligTab('all');
      return;
    }
    if (posCounts.confirmed > 0 && posCounts.excluded > 0) {
      setPosEligTab('confirmed_eligible');
    } else if (posCounts.confirmed === 0 && posCounts.likely > 0 && posCounts.excluded > 0) {
      setPosEligTab('likely_eligible_check');
    } else {
      setPosEligTab('all');
    }
  }, [item?.id, profileConfigured, posCounts.confirmed, posCounts.likely, posCounts.excluded, posSearch]);

  const filteredPreviewRows = useMemo(() => {
    const tokens = posSearch
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    return displayPositionResults.filter((r) => {
      const es: EligibilityStatus = r.eligibilityStatus || 'unset';
      if (posEligTab === 'confirmed_eligible' && es !== 'confirmed_eligible') return false;
      if (posEligTab === 'likely_eligible_check' && es !== 'likely_eligible_check') return false;
      if (posEligTab === 'needs_manual_review' && es !== 'needs_manual_review') return false;
      if (posEligTab === 'excluded' && es !== 'ineligible' && es !== 'low_fit') return false;
      if (tokens.length > 0) {
        const hay = `${r.position.positionCode || ''} ${r.position.unit} ${r.position.postName} ${r.position.major} ${r.position.education} ${r.position.other}`.toLowerCase();
        if (!tokens.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }, [displayPositionResults, posSearch, posEligTab]);

  const mergedSchedule = useMemo<ExamSchedule>(() => {
    const auto = item?.examSchedule || {};
    const manual = item?.manualSchedule || {};
    const overrides = new Set(Array.isArray(manual.manualOverrides) ? manual.manualOverrides : []);
    const pickStr = (
      k: 'applyUrl' | 'applyEmail' | 'payEndAt' | 'admitCardStartAt' | 'writtenExamAt' | 'interviewAt' | 'accountHint'
    ): string | undefined => {
      const mv = manual[k];
      if (typeof mv === 'string' && mv.trim()) return mv.trim();
      if (overrides.has(k)) return undefined;
      const av = auto[k];
      return typeof av === 'string' && av.trim() ? av.trim() : undefined;
    };
    return {
      ...auto,
      ...manual,
      applyUrl: pickStr('applyUrl'),
      applyEmail: pickStr('applyEmail'),
      payEndAt: pickStr('payEndAt'),
      admitCardStartAt: pickStr('admitCardStartAt'),
      writtenExamAt: pickStr('writtenExamAt'),
      interviewAt: pickStr('interviewAt'),
      accountHint: pickStr('accountHint'),
    };
  }, [item]);

  if (mode === 'drawer' && !announcementId) return null;

  const isCurrentLoaded = Boolean(item && item.id === announcementId && !loading);
  const noteState = getNoteDraft(item?.id || null, item?.userNote || '');

  const handleEnrichSingle = async () => {
    if (!item) return;
    const targetId = item.id;
    setEnrichingId(targetId);
    try {
      const updated = await window.radarApi.enrichSingle(targetId, {
        sessionMode,
        trialProfileId: activeTrialId || undefined,
      });
      if (updated && activeAnnIdRef.current === targetId) {
        setItem(updated);
        onDataChanged();
      }
    } catch (e) {
      onShowToast?.(`重新拆表失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setEnrichingId((cur) => (cur === targetId ? null : cur));
    }
  };

  const handleRunOcr = async () => {
    if (!item) return;
    const targetId = item.id;
    setOcrLoadingId(targetId);
    setOcrMessage('');
    try {
      const res = await window.radarApi.runLocalOcr(targetId, {
        sessionMode,
        trialProfileId: activeTrialId || undefined,
      });
      if (activeAnnIdRef.current !== targetId) return;
      setOcrMessage(res.message);
      if (res.announcement) {
        setItem(res.announcement);
        onDataChanged();
      }
    } catch (e) {
      if (activeAnnIdRef.current === targetId) {
        setOcrMessage(`识图失败：${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      setOcrLoadingId((cur) => (cur === targetId ? null : cur));
    }
  };

  const handleAiReview = async () => {
    if (!item) return;
    const targetId = item.id;
    setAiLoadingId(targetId);
    setAiError('');
    try {
      const res = await window.radarApi.reviewWithAI(targetId, {
        sessionMode,
        trialProfileId: activeTrialId || undefined,
      });
      if (activeAnnIdRef.current !== targetId) return;
      setAiResult(res);
      if (!isTrial) onDataChanged();
    } catch (e) {
      if (activeAnnIdRef.current === targetId) {
        setAiError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setAiLoadingId((cur) => (cur === targetId ? null : cur));
    }
  };

  const handleStageChange = async (nextVal: string) => {
    if (!item || isTrial) return;
    const targetId = item.id;
    const stage = (nextVal || null) as ApplicationStage | null;
    try {
      await onUpsertTracker(targetId, { stage });
      if (activeAnnIdRef.current === targetId) {
        setItem((prev) => (prev && prev.id === targetId ? { ...prev, trackerStage: stage } : prev));
      }
    } catch {
      // toast already handled in App
    }
  };

  const openScheduleEditor = () => {
    setSchedDraft({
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
    const targetId = item.id;
    setSavingSchedId(targetId);
    try {
      const editableKeys: Array<'payEndAt' | 'admitCardStartAt' | 'writtenExamAt' | 'interviewAt' | 'accountHint'> = [
        'payEndAt',
        'admitCardStartAt',
        'writtenExamAt',
        'interviewAt',
        'accountHint',
      ];
      const existingOverrides = new Set(
        Array.isArray(item.manualSchedule?.manualOverrides) ? item.manualSchedule.manualOverrides : []
      );
      for (const k of editableKeys) {
        const nextVal = String(schedDraft[k] || '').trim();
        const autoVal = String(item.examSchedule?.[k] || '').trim();
        if (!nextVal && (autoVal || existingOverrides.has(k))) {
          existingOverrides.add(k);
        } else if (nextVal) {
          existingOverrides.delete(k);
        }
      }
      const nextManual: ExamSchedule = {
        ...(item.manualSchedule || {}),
        payEndAt: String(schedDraft.payEndAt || '').trim(),
        admitCardStartAt: String(schedDraft.admitCardStartAt || '').trim(),
        writtenExamAt: String(schedDraft.writtenExamAt || '').trim(),
        interviewAt: String(schedDraft.interviewAt || '').trim(),
        accountHint: String(schedDraft.accountHint || '').trim(),
        manualOverrides: [...existingOverrides],
      };
      await onUpsertTracker(targetId, { manualSchedule: nextManual });
      if (activeAnnIdRef.current === targetId) {
        setItem((prev) =>
          prev && prev.id === targetId
            ? { ...prev, manualSchedule: nextManual }
            : prev
        );
        setEditingSchedule(false);
      }
    } catch {
      // toast already handled in App
    } finally {
      setSavingSchedId((cur) => (cur === targetId ? null : cur));
    }
  };

  const handleCopyText = (flag: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedFlag(flag);
    setTimeout(() => setCopiedFlag((cur) => (cur === flag ? null : cur)), 1600);
  };

  const handleCopyNotice = (kind: 'link' | 'wechat') => {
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
    handleCopyText(kind, text);
  };

  const handleCopyPos = (p: PositionRow) => {
    if (!item) return;
    const text = [
      `【${item.city}】${item.title}`,
      `单位：${p.unit || item.organization}`,
      `岗位：${p.postName}${p.positionCode ? `（代码 ${p.positionCode}）` : ''}${p.headcount ? ` · 招 ${p.headcount} 人` : ''}`,
      `学历：${p.education || '详见原表'} ｜ 专业：${p.major || '详见原表'}`,
      item.regEndAt ? `报名截止：${item.regEndAt}` : '',
      `原文：${item.url}`,
    ]
      .filter(Boolean)
      .join('\n');
    handleCopyText(`pos:${p.positionKey || p.rowIndex}`, text);
  };

  const imageAtts = (item?.attachments || []).filter((a) => a.ext === 'image');
  const fileAtts = (item?.attachments || []).filter((a) => a.ext !== 'image');
  const eligStatus = evalRes?.eligibilityStatus || 'unset';
  const eligTone = getEligibilityTone(eligStatus);

  const stageSelectOptions = [
    { value: '', label: '未标记报考进度' },
    ...STAGE_ORDER.map((st) => ({ value: st, label: STAGE_TONE[st].label })),
  ];

  const paneContent = (
    <div className="flex flex-col h-full bg-white overflow-hidden">
      {/* 顶部粘性操作头 */}
      <div className="px-5 h-12 border-b border-slate-200/85 bg-[#FAFBFD] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {mode === 'inline' && onToggleFocusReading && isCurrentLoaded && (
            <button
              type="button"
              onClick={onToggleFocusReading}
              className="p-1.5 rounded-lg text-[#5B677A] hover:text-[#0F172A] hover:bg-slate-200/60 transition-colors cursor-pointer shrink-0"
              title={focusReading ? '退出专注阅读，恢复分栏' : '专注阅读模式（隐藏侧栏与列表）'}
            >
              {focusReading ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          )}
          {isTrial && (
            <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[11.5px] font-medium shrink-0">
              试算：{activeTrialLabel}
            </span>
          )}
          <span className="text-[12px] text-[#5B677A] truncate">
            {isCurrentLoaded && item
              ? `${item.city}${item.county ? ' · ' + item.county : ''}  /  ${item.sourceName}`
              : loading
              ? '正在读取公告详情...'
              : '公告详情预览'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isCurrentLoaded && item && (
            <>
              <button
                type="button"
                onClick={() => handleCopyNotice('wechat')}
                className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#334155] text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {copiedFlag === 'wechat' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-[#5B677A]" />
                )}
                <span>{copiedFlag === 'wechat' ? '已复制' : '发微信摘要'}</span>
              </button>
              {!isTrial && (
                <button
                  type="button"
                  onClick={() => {
                    const targetId = item.id;
                    const nextVal = !item.isBookmarked;
                    void onToggleBookmark(targetId, nextVal).then((ok) => {
                      if (ok && activeAnnIdRef.current === targetId) {
                        setItem((prev) => (prev && prev.id === targetId ? { ...prev, isBookmarked: nextVal } : prev));
                      }
                    });
                  }}
                  className={`h-7 px-2.5 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    item.isBookmarked
                      ? 'bg-amber-50 border-amber-300/90 text-amber-800'
                      : 'bg-white border-slate-200 text-[#334155] hover:bg-[#F3F5F8]'
                  }`}
                >
                  <Bookmark className={`w-3.5 h-3.5 ${item.isBookmarked ? 'fill-current text-amber-500' : 'text-[#5B677A]'}`} />
                  <span>{item.isBookmarked ? '已收藏' : '收藏'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenExternal(item.url)}
                className="h-7 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>打开官网原文</span>
              </button>
            </>
          )}
          {mode === 'drawer' && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#5B677A] hover:bg-slate-200/70 hover:text-[#0F172A] cursor-pointer"
              aria-label="关闭详情"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* 正文内容滚动区 */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        {!announcementId ? (
          <div className="h-full flex items-center justify-center p-8">
            <EmptyState
              compact
              icon={<FileSpreadsheet className="w-6 h-6" />}
              title="选择左侧任意公告查看详情"
              description="支持键盘 ↑ / ↓ 方向键连续浏览全山东招聘公告与拆解后的岗位明细，无需反复弹窗遮挡。"
              className="border-none shadow-none bg-transparent"
            />
          </div>
        ) : loading ? (
          <DetailSkeleton />
        ) : loadError || !item ? (
          <div className="h-full flex items-center justify-center p-8">
            <EmptyState
              compact
              icon={<AlertCircle className="w-6 h-6 text-rose-500" />}
              title="暂时无法加载该公告"
              description={loadError || '该公告记录不存在或已从列表中移除。'}
            />
          </div>
        ) : (
          <div className={`mx-auto px-6 py-5 space-y-5 ${focusReading ? 'max-w-5xl' : 'max-w-4xl'}`}>
            {/* 1. 公告标题与核心报名时间带 */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <SemanticBadge tone={getStatusTone(item.status)} />
                {item.categories.map((c) => (
                  <SemanticBadge key={c} tone={getCategoryTone(c)} />
                ))}
                {item.publishDate && (
                  <span className="text-[12px] text-[#5B677A] tabular-nums ml-1">
                    发布于 {item.publishDate}
                  </span>
                )}
              </div>

              <h2 className="text-[18px] font-semibold text-[#0F172A] leading-[1.4] tracking-[-0.01em]">
                {item.title}
              </h2>

              {(() => {
                // 剔除与下方“报名时间”专属卡片重复的报名日期短语（兼容无竖线单段摘要）
                const dedupedSummary = (item.summary || '')
                  .replace(/(?:^|\s*[|｜]\s*)(?:未识别到明确报名日期.*|报名(?:时间|截止).*|长期有效.*|招满即止.*)$/u, '')
                  .trim();
                return dedupedSummary ? (
                  <p className="text-[13px] text-[#475569] leading-relaxed">{dedupedSummary}</p>
                ) : null;
              })()}

              {/* 核心时间与链接条 */}
              <div className="rounded-xl bg-[#F8F9FB] border border-slate-200/85 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                <div className="text-[#0F172A]">
                  <span className="text-[#5B677A] mr-1.5">报名时间：</span>
                  <span className="font-medium tabular-nums">
                    {item.regEndAt
                      ? `${item.regStartAt ? item.regStartAt + ' 至 ' : '截至 '} ${item.regEndAt}`
                      : item.isRolling
                      ? '长期有效 / 招满即止'
                      : item.regRawText || '未识别到明确报名日期，请点击官网原文确认'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyNotice('link')}
                  className="text-[#1D4ED8] hover:underline font-medium text-[12px] cursor-pointer shrink-0"
                >
                  {copiedFlag === 'link' ? '✓ 已复制原文链接' : '复制原文链接'}
                </button>
              </div>
            </section>

            {/* 2. 资格核对结论卡 + AI 复核 */}
            {hasConfiguredProfile(profile) && evalRes && (
              <section className="rounded-xl border border-slate-200/90 bg-white p-4 space-y-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <SemanticBadge tone={eligTone} text={eligTone.label} />
                    <span className="text-[13px] font-semibold text-[#0F172A]">{evalRes.headline}</span>
                  </div>
                  {aiEnabled && (
                    <button
                      type="button"
                      disabled={aiLoading}
                      onClick={() => void handleAiReview()}
                      className="h-7 px-2.5 rounded-lg bg-[#EEF3FF] hover:bg-blue-100/80 border border-blue-200/80 text-[#1D4ED8] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      {aiLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                      <span>{aiResult ? '重新 AI 复核' : 'AI 逐条核对'}</span>
                    </button>
                  )}
                </div>

                {evalRes.passReasons.length > 0 && (
                  <div className="space-y-1 text-[12.5px] text-emerald-800">
                    {evalRes.passReasons.slice(0, 4).map((r, i) => (
                      <div key={i} className="flex items-start gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                        <span>{r}</span>
                      </div>
                    ))}
                  </div>
                )}

                {evalRes.softReminders && evalRes.softReminders.length > 0 && (
                  <div className="rounded-lg bg-amber-50/90 border border-amber-200/90 p-3 space-y-1 text-amber-950 text-[12px]">
                    <div className="font-semibold flex items-center gap-1.5 text-amber-900">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      以下细节请结合原文自查（未见硬冲突，已保留展示）
                    </div>
                    {evalRes.softReminders.map((sr, i) => (
                      <div key={i} className="pl-5 text-amber-900/90">
                        • <strong className="font-semibold">{sr.label}</strong>：{sr.requirementText}
                      </div>
                    ))}
                  </div>
                )}

                {evalRes.uncertainReasons.length > 0 && (
                  <div className="space-y-1 text-[12px] text-[#475569]">
                    {evalRes.uncertainReasons.slice(0, 3).map((r, i) => (
                      <div key={i} className="flex items-start gap-1.5">
                        <HelpCircle className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                        <span>{r}</span>
                      </div>
                    ))}
                  </div>
                )}

                {evalRes.failReasons.length > 0 && (
                  <div className="space-y-1 text-[12px] text-rose-700">
                    {evalRes.failReasons.map((r, i) => (
                      <div key={i}>✕ {r}</div>
                    ))}
                  </div>
                )}

                {aiError && (
                  <div className="text-[12px] text-rose-700 bg-rose-50 border border-rose-200/80 rounded-lg px-3 py-2">
                    {aiError}
                  </div>
                )}

                {aiResult && (
                  <div className="rounded-lg bg-[#F5F8FF] border border-blue-200/80 p-3 space-y-1.5 text-[12px]">
                    <div className="font-semibold text-[#1E3A8A] flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      AI 辅助复核：{aiResult.summary}
                    </div>
                    {aiResult.reasons.map((rs, i) => (
                      <div key={i} className="text-[#334155] pl-5">
                        • {rs}
                      </div>
                    ))}
                    {aiResult.suggestedPositions.length > 0 && (
                      <div className="text-[#1D4ED8] font-medium pl-5">
                        建议优先看：{aiResult.suggestedPositions.join('、')}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* 3. 本人报考进度与日程（试算模式下严格隐藏） */}
            {!isTrial && (
              <section className="rounded-xl border border-slate-200/90 bg-[#FAFBFD] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0F172A]">
                    <CalendarClock className="w-4 h-4 text-[#1D4ED8]" />
                    <span>报考进度与关键日程</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <SelectMenu
                      size="xs"
                      value={item.trackerStage || ''}
                      onChange={(v) => void handleStageChange(v)}
                      options={stageSelectOptions}
                      className="w-40"
                      align="right"
                      ariaLabel="选择当前报考阶段"
                    />
                    <button
                      type="button"
                      onClick={openScheduleEditor}
                      className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#334155] text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-[#5B677A]" />
                      <span>编辑日程</span>
                    </button>
                  </div>
                </div>

                {/* 关键节点 2 列网格 */}
                {(mergedSchedule.applyUrl ||
                  mergedSchedule.applyEmail ||
                  mergedSchedule.payEndAt ||
                  mergedSchedule.admitCardStartAt ||
                  mergedSchedule.writtenExamAt ||
                  mergedSchedule.interviewAt ||
                  mergedSchedule.accountHint) && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[12px]">
                    {mergedSchedule.applyUrl && (
                      <div className="sm:col-span-2 rounded-lg bg-white border border-blue-200/80 px-3 py-2 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-medium text-[#0F172A]">官方报名系统入口</div>
                          <div className="text-[11.5px] text-[#5B677A] truncate">{mergedSchedule.applyUrl}</div>
                          <div className="text-[11px] text-amber-800 mt-0.5">
                            填报敏感证件号前，请确认该域名与公告原文一致
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenExternal(mergedSchedule.applyUrl!)}
                          className="h-7 px-3 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-medium shrink-0 cursor-pointer"
                        >
                          去报名
                        </button>
                      </div>
                    )}
                    {mergedSchedule.applyEmail && (
                      <div className="rounded-lg bg-white border border-slate-200/80 px-3 py-2">
                        <span className="text-[#5B677A]">报名邮箱：</span>
                        <span className="font-mono font-medium text-[#0F172A]">{mergedSchedule.applyEmail}</span>
                      </div>
                    )}
                    {mergedSchedule.payEndAt && (
                      <div className="rounded-lg bg-white border border-slate-200/80 px-3 py-2 tabular-nums">
                        <span className="text-[#5B677A]">缴费截止：</span>
                        <span className="font-semibold text-amber-800">{mergedSchedule.payEndAt}</span>
                      </div>
                    )}
                    {mergedSchedule.admitCardStartAt && (
                      <div className="rounded-lg bg-white border border-slate-200/80 px-3 py-2 tabular-nums">
                        <span className="text-[#5B677A]">打印准考证：</span>
                        <span className="font-semibold text-indigo-700">{mergedSchedule.admitCardStartAt}</span>
                      </div>
                    )}
                    {mergedSchedule.writtenExamAt && (
                      <div className="rounded-lg bg-white border border-slate-200/80 px-3 py-2 tabular-nums">
                        <span className="text-[#5B677A]">笔试时间：</span>
                        <span className="font-semibold text-rose-700">{mergedSchedule.writtenExamAt}</span>
                      </div>
                    )}
                    {mergedSchedule.interviewAt && (
                      <div className="rounded-lg bg-white border border-slate-200/80 px-3 py-2 tabular-nums">
                        <span className="text-[#5B677A]">面试时间：</span>
                        <span className="font-semibold text-purple-700">{mergedSchedule.interviewAt}</span>
                      </div>
                    )}
                    {mergedSchedule.accountHint && (
                      <div className="sm:col-span-2 rounded-lg bg-white border border-slate-200/80 px-3 py-2">
                        <span className="text-[#5B677A]">账号备忘：</span>
                        <span className="text-[#334155]">{mergedSchedule.accountHint}</span>
                      </div>
                    )}
                  </div>
                )}

                {editingSchedule && (
                  <div className="rounded-xl bg-white border border-blue-200/90 p-3.5 space-y-3 text-[12px]">
                    <div className="font-semibold text-[#0F172A]">
                      手动录入或修正考务节点（自动同步至「报考日历」并开启桌面提醒）
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <ScheduleDateField
                        label="缴费截止（日期 + 可选时分）"
                        value={schedDraft.payEndAt}
                        withTime
                        onChange={(v) => setSchedDraft({ ...schedDraft, payEndAt: v })}
                      />
                      <ScheduleDateField
                        label="打印准考证日"
                        value={schedDraft.admitCardStartAt}
                        onChange={(v) => setSchedDraft({ ...schedDraft, admitCardStartAt: v })}
                      />
                      <ScheduleDateField
                        label="笔试时间（日期 + 可选时分）"
                        value={schedDraft.writtenExamAt}
                        withTime
                        onChange={(v) => setSchedDraft({ ...schedDraft, writtenExamAt: v })}
                      />
                      <ScheduleDateField
                        label="面试日期"
                        value={schedDraft.interviewAt}
                        onChange={(v) => setSchedDraft({ ...schedDraft, interviewAt: v })}
                      />
                      <div className="sm:col-span-2">
                        <label className="text-[#5B677A] block mb-1">报名账号提示（仅写提示，请勿存银行卡）</label>
                        <input
                          value={schedDraft.accountHint || ''}
                          onChange={(e) => setSchedDraft({ ...schedDraft, accountHint: e.target.value })}
                          placeholder="例如：手机号 138xxxx 注册 / 微信扫码登录"
                          className="w-full h-8 rounded-lg border border-slate-200 px-2.5 text-[12px] focus:outline-none focus:border-[#1D4ED8]"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingSchedule(false)}
                        className="h-7 px-3 rounded-lg text-[#475569] hover:bg-slate-100 cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={savingSched}
                        onClick={() => void saveScheduleEditor()}
                        className="h-7 px-3.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white font-medium cursor-pointer"
                      >
                        {savingSched ? '保存中...' : '保存日程'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* 4. 结构化岗位表明细（彻底消灭旧版 1 字 1 行挤断 + 按 eligibilityStatus 严谨分档） */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-[#1D4ED8]" />
                  <h3 className="text-[14px] font-semibold text-[#0F172A]">
                    岗位表明细
                    <span className="ml-1.5 text-[12px] font-normal text-[#5B677A] tabular-nums">
                      共 {item.positions?.length || 0} 个岗位
                    </span>
                  </h3>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={enriching}
                    onClick={() => void handleEnrichSingle()}
                    className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#334155] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 text-[#5B677A] ${enriching ? 'animate-spin' : ''}`} />
                    <span>{enriching ? '重新拆表中...' : '重新拆表'}</span>
                  </button>
                  {(item.positions?.length || 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => setTableModalOpen(true)}
                      className="h-7 px-2.5 rounded-lg bg-[#EEF3FF] hover:bg-blue-100/80 border border-blue-200/80 text-[#1D4ED8] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>大屏全表</span>
                    </button>
                  )}
                </div>
              </div>

              {(item.positions?.length || 0) > 0 ? (
                <>
                  {/* 岗位表过滤条（按真实 eligibilityStatus 分档 P1-08；未配条件时仅展示原始岗位数提示） */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {profileConfigured ? (
                      <SegmentedControl
                        size="xs"
                        value={posEligTab}
                        onChange={(nextTab) => {
                          if (item) userPickedPosTabForIdRef.current = item.id;
                          setPosEligTab(nextTab);
                        }}
                        options={[
                          { value: 'all', label: '全部', count: posCounts.total },
                          { value: 'confirmed_eligible', label: '高度匹配', count: posCounts.confirmed, accent: 'emerald' },
                          { value: 'likely_eligible_check', label: '需自查', count: posCounts.likely, accent: 'amber' },
                          { value: 'needs_manual_review', label: '核原文', count: posCounts.manual },
                          { value: 'excluded', label: '偏低/不符', count: posCounts.excluded, accent: 'rose' },
                        ]}
                      />
                    ) : (
                      <div className="text-[12px] text-[#5B677A] bg-[#F3F5F8] px-2.5 py-1 rounded-lg tabular-nums">
                        展示全部 {posCounts.total} 个原始岗位（填写学历与专业后自动按资格分档）
                      </div>
                    )}

                    <div className="relative w-full sm:w-56">
                      <Search className="w-3.5 h-3.5 text-[#5B677A] absolute left-2.5 top-2 pointer-events-none" />
                      <input
                        value={posSearch}
                        onChange={(e) => setPosSearch(e.target.value)}
                        placeholder="表内搜专业、单位或岗位..."
                        className="w-full h-7 pl-8 pr-6 rounded-lg border border-slate-200/90 bg-[#F8F9FB] focus:bg-white focus:border-[#1D4ED8] focus:outline-none text-[12px] text-[#0F172A]"
                      />
                      {posSearch && (
                        <button
                          type="button"
                          onClick={() => setPosSearch('')}
                          className="absolute right-2 top-1.5 text-[#5B677A] hover:text-[#0F172A] cursor-pointer"
                          aria-label="清空岗位表搜索"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 结构化岗位卡片列表（每岗清晰两段排版，永不竖排挤断） */}
                  {filteredPreviewRows.length === 0 ? (
                    <div className="rounded-xl border border-slate-200/80 bg-[#FAFBFD] py-8 text-center text-[12.5px] text-[#5B677A]">
                      当前筛选下无匹配岗位行，试试切换上方分档或清空搜索词。
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200/90 divide-y divide-slate-200/75 overflow-hidden bg-white">
                      {filteredPreviewRows.slice(0, 30).map((r, idx) => {
                        const p = r.position;
                        const pKey = p.positionKey || String(p.rowIndex);
                        const saved = !isTrial && savedPositionKeys.has(pKey);
                        const pTone = getEligibilityTone(r.eligibilityStatus || 'unset');
                        const copyKey = `pos:${pKey}`;
                        const extraSpecs = [p.education, p.degree, p.age, p.gradStatus, p.political, p.workExp, p.other]
                          .filter(Boolean)
                          .join('  ·  ');

                        return (
                          <div
                            key={`${pKey}-${idx}`}
                            className="p-3.5 hover:bg-[#FAFBFD] transition-colors space-y-2"
                          >
                            {/* 岗卡上行：星标 + 结论 + 岗位名/单位/代码 + 右侧人数与复制 */}
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-2 min-w-0">
                                {!isTrial && (
                                  <button
                                    type="button"
                                    onClick={() => void onToggleSavePosition(item.id, p)}
                                    className={`mt-0.5 p-1 rounded-md transition-colors cursor-pointer shrink-0 ${
                                      saved
                                        ? 'text-amber-500 bg-amber-50'
                                        : 'text-slate-300 hover:text-amber-500 hover:bg-slate-100'
                                    }`}
                                    title={saved ? '取消星标岗位' : '星标收藏该具体岗位'}
                                    aria-label={saved ? '取消星标岗位' : '星标收藏该具体岗位'}
                                  >
                                    <Star className={`w-3.5 h-3.5 ${saved ? 'fill-current' : ''}`} />
                                  </button>
                                )}
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-[13.5px] font-semibold text-[#0F172A]">
                                      {p.postName || '未标注岗位名'}
                                    </span>
                                    {r.eligibilityStatus && r.eligibilityStatus !== 'unset' && (
                                      <SemanticBadge tone={pTone} text={pTone.shortLabel} />
                                    )}
                                    {p.positionCode && (
                                      <span className="text-[11px] font-mono text-[#5B677A] bg-[#F3F5F8] px-1.5 py-[1px] rounded">
                                        {p.positionCode}
                                      </span>
                                    )}
                                  </div>
                                  {p.unit && (
                                    <div className="text-[12px] text-[#5B677A] mt-0.5">{p.unit}</div>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {p.headcount !== null && p.headcount !== undefined && (
                                  <span className="px-2 py-0.5 rounded-md bg-[#F3F5F8] text-[#0F172A] text-[12px] font-semibold tabular-nums">
                                    招 {p.headcount} 人
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleCopyPos(p)}
                                  className="p-1.5 rounded-md text-[#5B677A] hover:text-[#1D4ED8] hover:bg-[#EEF3FF] transition-colors cursor-pointer"
                                  title="复制此岗位摘要发微信"
                                >
                                  {copiedFlag === copyKey ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>

                            {/* 岗卡下行：舒展可读的门槛与专业要求（超长国企职责默认折叠至 3 行可点击展开） */}
                            {(() => {
                              const rowExpandKey = `${pKey}-${idx}`;
                              const isExpanded = expandedPosKeys.has(rowExpandKey);
                              const majorLong = (p.major || '').length > 130;
                              const specsLong = extraSpecs.length > 130;
                              const hasLongText = majorLong || specsLong;
                              return (
                                <div className="pl-7 space-y-1 text-[12px] leading-relaxed">
                                  {p.major && (
                                    <div className={`text-[#0F172A] ${!isExpanded && majorLong ? 'line-clamp-3' : ''}`}>
                                      <span className="text-[#5B677A] mr-1.5">专业要求：</span>
                                      <span>{p.major}</span>
                                    </div>
                                  )}
                                  {extraSpecs && (
                                    <div className={`text-[#475569] ${!isExpanded && specsLong ? 'line-clamp-3' : ''}`}>
                                      <span className="text-[#5B677A] mr-1.5">门槛条件：</span>
                                      <span>{extraSpecs}</span>
                                    </div>
                                  )}
                                  {hasLongText && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedPosKeys((prev) => {
                                          const next = new Set(prev);
                                          if (next.has(rowExpandKey)) next.delete(rowExpandKey);
                                          else next.add(rowExpandKey);
                                          return next;
                                        })
                                      }
                                      className="text-[11.5px] text-[#1D4ED8] hover:underline font-medium cursor-pointer"
                                    >
                                      {isExpanded ? '收起详情' : '展开全部条件'}
                                    </button>
                                  )}
                                  {r.softReminders && r.softReminders.length > 0 && (
                                    <div className="text-amber-800 flex items-start gap-1 pt-0.5">
                                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                                      <span>需自查：{r.softReminders.map((s) => s.label).join('；')}</span>
                                    </div>
                                  )}
                                  {r.failReasons.length > 0 && (
                                    <div className="text-rose-700 pt-0.5">
                                      ✕ 不符原因：{r.failReasons.join('；')}
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        );
                      })}

                      {filteredPreviewRows.length > 30 && (
                        <div className="p-3 bg-[#FAFBFD] text-center">
                          <button
                            type="button"
                            onClick={() => setTableModalOpen(true)}
                            className="text-[12.5px] text-[#1D4ED8] hover:underline font-medium cursor-pointer"
                          >
                            已预览前 30 个岗位，点击大屏全表查看全部 {filteredPreviewRows.length} 个岗位 →
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-xl bg-[#FAFBFD] border border-slate-200/80 p-4 text-[12.5px] text-[#5B677A]">
                  本公告暂未拆出分列岗位表（岗位可能直接写在正文、招聘长图，或需在官网打开下载附件）。
                </div>
              )}
            </section>

            {/* 5. 高清招聘长图画廊 + Windows 本机免费 OCR */}
            {imageAtts.length > 0 && (
              <section className="space-y-3 pt-4 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-[#0F172A] text-[14px] flex items-center gap-1.5">
                    <ImageIcon className="w-4 h-4 text-[#1D4ED8]" />
                    <span>招聘长图预览（{imageAtts.length} 张）</span>
                  </div>
                  {localOcrEnabled && (
                    <button
                      type="button"
                      disabled={ocrLoading}
                      onClick={() => void handleRunOcr()}
                      className="h-7 px-3 rounded-lg bg-[#EEF3FF] hover:bg-blue-100/80 border border-blue-200/80 text-[#1D4ED8] text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {ocrLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanText className="w-3.5 h-3.5" />}
                      <span>{ocrLoading ? '本机识图中...' : '免费提取图片文字'}</span>
                    </button>
                  )}
                </div>

                {ocrMessage && (
                  <div className="rounded-lg bg-[#F5F8FF] border border-blue-200/80 px-3 py-2 text-[12px] text-[#1E3A8A]">
                    {ocrMessage}
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {imageAtts.map((img, i) => {
                    const isBroken = brokenImgUrls.has(img.url);
                    return (
                      <button
                        key={img.url + i}
                        type="button"
                        onClick={() => {
                          if (isBroken) {
                            onOpenExternal(img.url);
                          } else {
                            setLightboxUrl(img.url);
                            setLightboxZoom(1);
                          }
                        }}
                        className="group relative rounded-xl border border-slate-200/90 overflow-hidden bg-[#F3F5F8] aspect-[4/3] cursor-pointer hover:border-[#1D4ED8]"
                      >
                        {isBroken ? (
                          <div className="w-full h-full flex flex-col items-center justify-center p-3 text-center gap-1.5 text-[#5B677A]">
                            <ImageIcon className="w-5 h-5 text-slate-400" />
                            <span className="text-[11.5px]">原图暂无法预览</span>
                            <span className="text-[11px] text-[#1D4ED8] font-medium">点击打开官网原图</span>
                          </div>
                        ) : (
                          <>
                            <img
                              src={img.url}
                              alt={img.title || '招聘图片'}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenImgUrls((prev) => {
                                  const next = new Set(prev);
                                  next.add(img.url);
                                  return next;
                                })
                              }
                              className="w-full h-full object-cover group-hover:scale-103 transition-transform duration-200"
                            />
                            <div className="absolute inset-x-0 bottom-0 bg-[#0F172A]/65 text-white text-[11px] px-2.5 py-1 truncate">
                              点击高清放大
                            </div>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>

                {item.ocrText && (
                  <div className="rounded-xl bg-[#F8F9FB] border border-slate-200/85 p-3.5 space-y-1.5">
                    <div className="font-semibold text-[#334155] text-[12px]">
                      图片提取文字（仅供参考，关键日期请以原图为准）
                    </div>
                    <pre className="whitespace-pre-wrap font-sans text-[12px] text-[#475569] max-h-48 overflow-y-auto leading-relaxed">
                      {item.ocrText}
                    </pre>
                  </div>
                )}
              </section>
            )}

            {/* 6. 官方附件清单 */}
            {fileAtts.length > 0 && (
              <section className="space-y-2.5 pt-4 border-t border-slate-100">
                <div className="font-semibold text-[#0F172A] text-[14px]">官方附件（{fileAtts.length} 份）</div>
                <div className="space-y-1.5">
                  {fileAtts.map((att, idx) => (
                    <div
                      key={att.url + idx}
                      className="rounded-xl border border-slate-200/85 px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white hover:bg-[#FAFBFD] transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[12.5px] text-[#0F172A] truncate">{att.title}</div>
                        <div className="text-[11.5px] text-[#5B677A] mt-0.5 tabular-nums">
                          {att.ext.toUpperCase()}
                          {att.parsedRowCount > 0 ? ` · 已拆 ${att.parsedRowCount} 岗` : ''}
                          {att.errorHint ? ` · ${att.errorHint}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenExternal(att.url)}
                        className="h-7 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-[#EEF3FF] hover:text-[#1D4ED8] hover:border-blue-200 text-[#334155] text-[12px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>打开/下载</span>
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* 7. 关联补充公告 */}
            {item.supplements && item.supplements.length > 0 && (
              <section className="space-y-2.5 pt-4 border-t border-slate-100">
                <div className="font-semibold text-[#0F172A] text-[14px]">关联补充与后续考务通知</div>
                <div className="space-y-1.5">
                  {item.supplements.map((s, idx) => (
                    <button
                      key={s.url + idx}
                      type="button"
                      onClick={() => onOpenExternal(s.url)}
                      className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-colors cursor-pointer ${
                        s.kind === 'post_exam_followup'
                          ? 'bg-purple-50/70 border-purple-200/90 hover:bg-purple-50'
                          : s.kind === 'cancel_adjust'
                          ? 'bg-rose-50/70 border-rose-200/90 hover:bg-rose-50'
                          : 'bg-amber-50/70 border-amber-200/90 hover:bg-amber-50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[12.5px]">
                        <span className="font-medium text-[#0F172A]">{s.title}</span>
                        <span className="text-[11.5px] text-[#5B677A] tabular-nums shrink-0">{s.publishDate || ''}</span>
                      </div>
                      {s.detectedNewDeadline && (
                        <div className="text-[12px] text-amber-900 mt-0.5 tabular-nums">
                          检测到延长截止时间：{s.detectedNewDeadline}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* 8. 个人备忘（托管至 useNoteDraftStore，切公告不丢、只读不伪装保存） */}
            {!isTrial && (
              <section className="space-y-2 pt-4 border-t border-slate-100 pb-6">
                <div className="flex items-center justify-between">
                  <label htmlFor="ann-personal-note" className="font-semibold text-[#0F172A] text-[14px]">
                    我的个人备忘
                  </label>
                  <div className="flex items-center gap-2 text-[12px]">
                    {noteState.status === 'saving' && <span className="text-[#5B677A]">正在写入本机...</span>}
                    {noteState.status === 'saved' && <span className="text-emerald-700">✓ 已保存至本机</span>}
                    {noteState.status === 'readonly' && (
                      <span className="text-rose-700 font-medium">只读保护模式，暂无法写入磁盘</span>
                    )}
                    {noteState.status === 'error' && (
                      <button
                        type="button"
                        onClick={() => onRetryNoteSave(item.id)}
                        className="text-rose-700 hover:underline font-medium inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        保存失败，点击重试
                      </button>
                    )}
                    {noteState.status === 'idle' && (
                      <span className="text-[#5B677A]">输入后自动保存，切换公告不丢失</span>
                    )}
                  </div>
                </div>
                <textarea
                  id="ann-personal-note"
                  value={noteState.value}
                  onChange={(e) => onChangeNoteDraft(item.id, e.target.value, item.userNote || '')}
                  onBlur={() => onFlushNote(item.id)}
                  rows={3}
                  placeholder="记下心仪岗位代码、需准备的证明材料、报录比或单位咨询电话..."
                  className="w-full rounded-xl border border-slate-200/90 bg-[#F8F9FB] focus:bg-white p-3 text-[13px] text-[#0F172A] placeholder:text-[#5B677A] focus:outline-none focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/10 resize-y transition-all"
                />
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      {mode === 'inline' ? (
        <section className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-white">
          {paneContent}
        </section>
      ) : (
        <div
          className="fixed inset-x-0 top-[40px] bottom-0 z-40 bg-[#0F172A]/30 backdrop-blur-[1px] flex justify-end"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="公告详情"
            className="w-full max-w-[760px] h-full bg-white shadow-modal border-l border-slate-200/90 animate-slide-right"
          >
            {paneContent}
          </aside>
        </div>
      )}

      {/* 大屏全量岗位表（按需挂载，关闭时不跑任何过滤计算 P1-06） */}
      {tableModalOpen && item && displayPositionResults.length > 0 && (
        <div data-detail-overlay="true">
          <PositionTableModal
            open={tableModalOpen}
            announcement={item}
            positionResults={displayPositionResults}
            savedPositionKeys={savedPositionKeys}
            sessionMode={sessionMode}
            profileConfigured={profileConfigured}
            initialKeyword={posSearch}
            onClose={() => setTableModalOpen(false)}
            onToggleSavePosition={(pos) => onToggleSavePosition(item.id, pos)}
            onExportThisNotice={async () => {
              try {
                const res = await window.radarApi.exportExcel(
                  { tab: 'all', sessionMode, trialProfileId: activeTrialId || undefined },
                  false,
                  [item.id]
                );
                if (!res.canceled) {
                  onShowToast?.('已导出本公告岗位清单到 Excel！');
                }
              } catch (e) {
                onShowToast?.(`导出失败：${e instanceof Error ? e.message : String(e)}`);
              }
            }}
          />
        </div>
      )}

      {/* 高清长图缩放灯箱 */}
      {lightboxUrl && (
        <div
          data-detail-overlay="true"
          role="dialog"
          aria-modal="true"
          aria-label="招聘原图高清查看"
          className="fixed inset-x-0 top-[40px] bottom-0 z-50 bg-[#0F172A]/88 flex flex-col"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxUrl(null);
          }}
        >
          <div className="px-5 py-3 bg-[#0F172A]/95 border-b border-white/10 text-white flex items-center justify-between gap-3 shrink-0">
            <div className="text-[13px] font-medium">招聘原图高清查看</div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.max(0.5, Number((z - 0.5).toFixed(1))))}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                title="缩小"
                aria-label="缩小图片"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-[12px] font-mono w-12 text-center tabular-nums">
                {Math.round(lightboxZoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.min(3.5, Number((z + 0.5).toFixed(1))))}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                title="放大"
                aria-label="放大图片"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onOpenExternal(lightboxUrl)}
                className="px-3 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-[12px] font-medium cursor-pointer"
              >
                浏览器打开原图
              </button>
              <button
                type="button"
                onClick={() => setLightboxUrl(null)}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                aria-label="关闭原图查看"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto p-6">
            {brokenImgUrls.has(lightboxUrl) ? (
              <div className="max-w-md mx-auto mt-16 rounded-2xl bg-white/10 border border-white/15 p-8 text-center text-white space-y-3">
                <ImageIcon className="w-8 h-8 mx-auto text-slate-300" />
                <div className="text-[14px] font-semibold">该图片暂无法直接加载</div>
                <p className="text-[12px] text-slate-300">
                  部分官网启用了防盗链或需外链直开，请点击下方按钮在浏览器查看原图。
                </p>
                <button
                  type="button"
                  onClick={() => onOpenExternal(lightboxUrl)}
                  className="px-4 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-[12.5px] font-medium cursor-pointer"
                >
                  打开官网原图
                </button>
              </div>
            ) : (
              <img
                src={lightboxUrl}
                alt="招聘长图"
                referrerPolicy="no-referrer"
                onError={() =>
                  setBrokenImgUrls((prev) => {
                    const next = new Set(prev);
                    next.add(lightboxUrl);
                    return next;
                  })
                }
                style={{ width: `${Math.round(lightboxZoom * 100)}%`, maxWidth: 'none' }}
                className="block mx-auto rounded-lg shadow-2xl bg-white"
              />
            )}
          </div>
        </div>
      )}
    </>
  );
};
