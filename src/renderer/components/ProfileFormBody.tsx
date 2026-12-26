import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  CandidateProfile,
  EducationLevel,
  EducationRecord,
  GradStatus,
  PoliticalStatus,
  ProfessionalTitleLevel,
  SpecialIdentity,
  UniversityTier,
} from '@shared/types';
import { SHANDONG_REGIONS } from '@shared/shandong-regions';
import { expandUserMajors, searchMoeMajors } from '@shared/major-taxonomy';
import { calculateAgeYears, DEFAULT_CANDIDATE_PROFILE } from '@shared/matcher';
import { SelectMenu } from './ui/SelectMenu';
import { Switch } from './ui/Switch';

interface Props {
  profile: CandidateProfile;
  initToken: number | string;
  submitLabel?: string;
  secondaryAction?: {
    label: string;
    onClick: () => void;
  };
  showPauseAndReset?: boolean;
  stickyFooter?: boolean;
  onSave: (next: CandidateProfile) => Promise<void>;
}

const EDU_OPTIONS: { value: EducationLevel; label: string; tip: string }[] = [
  { value: 'college', label: '大专', tip: '高职 / 专科' },
  { value: 'bachelor', label: '本科', tip: '普通本科 / 自考等' },
  { value: 'master', label: '硕士研究生', tip: '学硕 / 专硕' },
  { value: 'doctor', label: '博士研究生', tip: '含博士后' },
];

const TITLE_OPTIONS: { value: ProfessionalTitleLevel; label: string; tip: string }[] = [
  { value: 'none', label: '无职称', tip: '未评职称 / 应届' },
  { value: 'junior', label: '初级职称', tip: '助教 / 助理工程师' },
  { value: 'intermediate', label: '中级职称', tip: '讲师 / 工程师 / 主治' },
  { value: 'associate_senior', label: '副高级', tip: '副教授 / 高工 / 副高' },
  { value: 'senior', label: '正高级', tip: '教授 / 正高工 / 主任' },
];

const GRAD_OPTIONS: { value: GradStatus; label: string; tip: string }[] = [
  { value: 'fresh_current', label: '当届应届生', tip: '今年或明年即将毕业' },
  { value: 'fresh_grace', label: '择业期内往届', tip: '毕业2年内未落实单位' },
  { value: 'experienced', label: '社会往届人员', tip: '已工作或超过择业期' },
];

const POL_OPTIONS: { value: PoliticalStatus; label: string }[] = [
  { value: 'cpc_full', label: '中共正式党员' },
  { value: 'cpc_probationary', label: '中共预备党员' },
  { value: 'league', label: '共青团员' },
  { value: 'mass', label: '群众 / 其他' },
];

const SPECIAL_ID_OPTIONS: { value: SpecialIdentity; label: string }[] = [
  { value: 'veteran', label: '退役大学生士兵 / 退役军人' },
  { value: 'grassroots_service', label: '服务基层项目期满（三支一扶/西部计划等）' },
  { value: 'public_funded_grad', label: '公费师范 / 公费医学 / 公费农科生' },
];

const COMMON_CERTS = [
  'CET-4',
  'CET-6',
  '教师资格证',
  '执业医师证',
  '规培证',
  '执业药师证',
  '护士执业证',
  '法律职业资格证(A证)',
  '初级会计证',
  '中级会计证',
  '注册会计师(CPA)',
  '一级建造师',
  '普通话二级甲等',
  '计算机二级',
  '社会工作者职业资格证',
];

const COMMON_EXCLUDES = ['劳务派遣', '编外', '辅警', '临床医学', '护理', '中小学教师', '幼儿园'];
const BIRTH_MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));

export const ProfileFormBody: React.FC<Props> = ({
  profile,
  initToken,
  submitLabel = '保存并立即筛一遍',
  secondaryAction,
  showPauseAndReset = true,
  stickyFooter = false,
  onSave,
}) => {
  const [form, setForm] = useState<CandidateProfile>(profile);
  const [selectedMajors, setSelectedMajors] = useState<string[]>(profile.majors || []);
  const [majorQuery, setMajorQuery] = useState('');
  const [majorDropdownOpen, setMajorDropdownOpen] = useState(false);
  const [majorHighlightIdx, setMajorHighlightIdx] = useState(-1);
  const [majorLimitHint, setMajorLimitHint] = useState('');
  const majorBoxRef = useRef<HTMLDivElement>(null);
  const majorComposingRef = useRef(false);
  const [customCertInput, setCustomCertInput] = useState('');
  const [excludeInput, setExcludeInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const lastTokenRef = useRef<number | string | null>(null);

  const currentYear = new Date().getFullYear();
  const birthYears = useMemo(() => Array.from({ length: 45 }, (_, i) => currentYear - 17 - i), [currentYear]);
  const gradYears = useMemo(() => [currentYear - 1, currentYear, currentYear + 1, currentYear + 2], [currentYear]);

  useEffect(() => {
    if (lastTokenRef.current === initToken) return;
    lastTokenRef.current = initToken;
    setForm(profile);
    setSelectedMajors((profile.majors || []).slice(0, 3));
    setMajorQuery('');
    setMajorLimitHint('');
    setMajorDropdownOpen(false);
    setExcludeInput((profile.excludeKeywords || []).join('、'));
    const hasAdv = Boolean(
      profile.workYears !== null ||
        (profile.certificates && profile.certificates.length > 0) ||
        profile.hukouCity ||
        profile.gender ||
        profile.universityTier ||
        (profile.specialIdentities && profile.specialIdentities.length > 0) ||
        (profile.priorEducations && profile.priorEducations.length > 0) ||
        (profile.excludeKeywords && profile.excludeKeywords.length > 0)
    );
    setShowAdvanced(hasAdv);
  }, [initToken, profile]);

  useEffect(() => {
    if (!majorDropdownOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (majorBoxRef.current && !majorBoxRef.current.contains(e.target as Node)) {
        setMajorDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [majorDropdownOpen]);

  const majorSuggestions = useMemo(() => {
    if (selectedMajors.length >= 3) return [];
    const q = majorQuery.trim();
    if (!q) return [];
    return searchMoeMajors(q, 8).filter((s) => !selectedMajors.includes(s.name));
  }, [majorQuery, selectedMajors]);

  // 合并已选标签与输入框尚未按回车的文本，确保直接点保存也不会漏掉正在输入的专业
  const parsedMajors = useMemo(() => {
    const pending = majorQuery
      .split(/[、,，;；/|]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    const merged = [...selectedMajors];
    for (const p of pending) {
      if (!merged.includes(p)) merged.push(p);
    }
    return merged.slice(0, 3);
  }, [selectedMajors, majorQuery]);

  const commitMajorsFromText = (raw: string) => {
    const tokens = raw
      .split(/[、,，;；/|]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    if (!tokens.length) return;
    const next = [...selectedMajors];
    let overflow = 0;
    for (const tok of tokens) {
      if (next.includes(tok)) continue;
      if (next.length >= 3) {
        overflow += 1;
        continue;
      }
      next.push(tok);
    }
    setSelectedMajors(next);
    setMajorQuery('');
    setMajorDropdownOpen(false);
    setMajorLimitHint(
      overflow > 0
        ? '最多支持同时填 3 个主专业；若是跨专业考研，可在下方「更多选填条件」添加前置学历。'
        : ''
    );
  };

  const addMajorChip = (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    if (selectedMajors.includes(clean)) {
      setMajorQuery('');
      setMajorDropdownOpen(false);
      setMajorHighlightIdx(-1);
      return;
    }
    if (selectedMajors.length >= 3) {
      setMajorDropdownOpen(false);
      setMajorHighlightIdx(-1);
      setMajorLimitHint('最多支持同时填 3 个主专业，请先删掉一个再添加，或在下方添加前置学历。');
      return;
    }
    setSelectedMajors((prev) => [...prev, clean]);
    setMajorQuery('');
    setMajorDropdownOpen(false);
    setMajorHighlightIdx(-1);
    setMajorLimitHint('');
  };

  const removeMajorChip = (name: string) => {
    setSelectedMajors((prev) => prev.filter((m) => m !== name));
    setMajorLimitHint('');
  };

  const excludeTokenSet = useMemo(
    () =>
      new Set(
        excludeInput
          .split(/[、,，;；/|\s]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      ),
    [excludeInput]
  );

  const isDirty = useMemo(() => {
    const allowPrior = form.education === 'master' || form.education === 'doctor';
    const curPrior = allowPrior ? (form.priorEducations || []).filter((pe) => pe.major.trim().length >= 2) : [];
    const basePrior =
      profile.education === 'master' || profile.education === 'doctor'
        ? (profile.priorEducations || []).filter((pe) => pe.major.trim().length >= 2)
        : [];
    const curGradYear =
      form.gradStatus === 'fresh_current' || form.gradStatus === 'fresh_grace' ? form.gradYear : null;
    const baseGradYear =
      profile.gradStatus === 'fresh_current' || profile.gradStatus === 'fresh_grace' ? profile.gradYear : null;

    const snapA = JSON.stringify({
      education: form.education,
      professionalTitle: form.professionalTitle,
      fullTime: form.fullTime,
      hasDegree: form.hasDegree,
      majors: parsedMajors,
      birthYearMonth: form.birthYearMonth,
      gradStatus: form.gradStatus,
      gradYear: curGradYear,
      politicalStatus: form.politicalStatus,
      workYears: form.workYears,
      certificates: form.certificates,
      hukouCity: form.hukouCity,
      hukouCounty: form.hukouCounty || '',
      originCity: form.originCity || '',
      gender: form.gender,
      universityTier: form.universityTier || '',
      firstDegreeFullTime: Boolean(form.firstDegreeFullTime),
      specialIdentities: form.specialIdentities || [],
      priorEducations: curPrior,
      excludeKeywords: [...excludeTokenSet].slice(0, 12),
    });
    const snapB = JSON.stringify({
      education: profile.education,
      professionalTitle: profile.professionalTitle,
      fullTime: profile.fullTime,
      hasDegree: profile.hasDegree,
      majors: (profile.majors || []).slice(0, 3),
      birthYearMonth: profile.birthYearMonth,
      gradStatus: profile.gradStatus,
      gradYear: baseGradYear,
      politicalStatus: profile.politicalStatus,
      workYears: profile.workYears,
      certificates: profile.certificates,
      hukouCity: profile.hukouCity,
      hukouCounty: profile.hukouCounty || '',
      originCity: profile.originCity || '',
      gender: profile.gender,
      universityTier: profile.universityTier || '',
      firstDegreeFullTime: Boolean(profile.firstDegreeFullTime),
      specialIdentities: profile.specialIdentities || [],
      priorEducations: basePrior,
      excludeKeywords: (profile.excludeKeywords || []).slice(0, 12),
    });
    return snapA !== snapB;
  }, [form, parsedMajors, excludeTokenSet, profile]);

  const handleRevertDraft = () => {
    setForm(profile);
    setSelectedMajors((profile.majors || []).slice(0, 3));
    setMajorQuery('');
    setMajorLimitHint('');
    setExcludeInput((profile.excludeKeywords || []).join('、'));
  };

  const expandedMajors = useMemo(() => expandUserMajors(parsedMajors), [parsedMajors]);
  const computedAge = useMemo(() => calculateAgeYears(form.birthYearMonth), [form.birthYearMonth]);
  const [birthY, birthM] = (form.birthYearMonth || '').split('-');
  const selectedRegion = SHANDONG_REGIONS.find((r) => r.city === form.hukouCity);

  const setBirthPart = (y: string, m: string) => {
    if (!y) {
      setForm({ ...form, birthYearMonth: '' });
      return;
    }
    setForm({ ...form, birthYearMonth: `${y}-${m || '01'}` });
  };

  const toggleCert = (cert: string) => {
    const has = form.certificates.includes(cert);
    const next = has ? form.certificates.filter((c) => c !== cert) : [...form.certificates, cert];
    setForm({ ...form, certificates: next });
  };

  const addCustomCert = () => {
    const c = customCertInput.trim();
    if (!c) return;
    if (!form.certificates.includes(c)) {
      setForm({ ...form, certificates: [...form.certificates, c] });
    }
    setCustomCertInput('');
  };

  const toggleSpecialIdentity = (id: SpecialIdentity) => {
    const cur = form.specialIdentities || [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    setForm({ ...form, specialIdentities: next });
  };

  const toggleQuickExclude = (kw: string) => {
    const list = [...excludeTokenSet];
    const next = list.includes(kw) ? list.filter((x) => x !== kw) : [...list, kw];
    setExcludeInput(next.join('、'));
  };

  const addPriorEdu = () => {
    const cur = form.priorEducations || [];
    if (cur.length >= 2) return;
    const item: EducationRecord = {
      level: 'bachelor',
      major: '',
      fullTime: true,
      hasDegree: true,
    };
    setForm({ ...form, priorEducations: [...cur, item] });
  };

  const updatePriorEdu = (idx: number, patch: Partial<EducationRecord>) => {
    const next = [...(form.priorEducations || [])];
    next[idx] = { ...next[idx], ...patch };
    setForm({ ...form, priorEducations: next });
  };

  const removePriorEdu = (idx: number) => {
    const next = (form.priorEducations || []).filter((_, i) => i !== idx);
    setForm({ ...form, priorEducations: next });
  };

  const handleSubmit = async (enableAfterSave = true) => {
    setSaving(true);
    try {
      const excludeKeywords = [...excludeTokenSet].slice(0, 12);
      const allowPrior = form.education === 'master' || form.education === 'doctor';
      const cleanPrior = allowPrior
        ? (form.priorEducations || []).filter((pe) => pe.major.trim().length >= 2)
        : [];
      const cleanGradYear =
        form.gradStatus === 'fresh_current' || form.gradStatus === 'fresh_grace' ? form.gradYear : null;
      const next: CandidateProfile = {
        ...form,
        enabled: enableAfterSave,
        majors: parsedMajors,
        gradYear: cleanGradYear,
        priorEducations: cleanPrior,
        excludeKeywords,
      };
      await onSave(next);
    } catch {
      // error toast already surfaced by parent
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!window.confirm('确定要清空当前所有已填的个人报考条件吗？')) return;
    setSaving(true);
    try {
      const empty = { ...DEFAULT_CANDIDATE_PROFILE };
      await onSave(empty);
      setForm(empty);
      setSelectedMajors([]);
      setMajorQuery('');
      setMajorLimitHint('');
      setExcludeInput('');
    } catch {
      // error toast already surfaced by parent
    } finally {
      setSaving(false);
    }
  };

  const cardBtnCls = (active: boolean) =>
    `relative text-left px-3 py-2.5 rounded-xl border transition-all cursor-pointer ${
      active
        ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#0F172A] ring-1 ring-[#1D4ED8]/20'
        : 'bg-white border-slate-200/90 text-[#334155] hover:border-slate-300 hover:bg-[#FAFBFD]'
    }`;

  return (
    <div className="space-y-6 text-[12.5px]">
      {/* 1. 最高学历 */}
      <section className="space-y-2.5">
        <div className="font-semibold text-[#0F172A] text-[13.5px]">1. 最高学历</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {EDU_OPTIONS.map((opt) => {
            const active = form.education === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setForm({ ...form, education: active ? '' : opt.value })}
                className={cardBtnCls(active)}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={`font-semibold text-[13px] ${active ? 'text-[#1D4ED8]' : 'text-[#0F172A]'}`}>
                    {opt.label}
                  </span>
                  {active && <Check className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />}
                </div>
                <div className="text-[11.5px] text-[#5B677A] mt-0.5">{opt.tip}</div>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-6 pt-1.5 text-[#334155]">
          <div className="flex items-center gap-2">
            <Switch
              size="sm"
              checked={form.fullTime}
              onChange={(v) => setForm({ ...form, fullTime: v })}
              ariaLabel="全日制普通高校学历"
            />
            <span>全日制普通高校学历</span>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              size="sm"
              checked={form.hasDegree}
              onChange={(v) => setForm({ ...form, hasDegree: v })}
              ariaLabel="已取得相应学位证"
            />
            <span>已取得（或按期取得）相应学位证</span>
          </div>
        </div>
      </section>

      {/* 2. 个人职称 */}
      <section className="space-y-2.5 pt-4 border-t border-slate-100">
        <div className="flex items-center justify-between gap-2">
          <div className="font-semibold text-[#0F172A] text-[13.5px]">
            2. 个人职称
            <span className="ml-2 text-[12px] font-normal text-[#5B677A]">
              自动过滤要求正高/副高/中级职称的高校与医院岗
            </span>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {TITLE_OPTIONS.map((opt) => {
            const active = form.professionalTitle === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setForm({ ...form, professionalTitle: active ? '' : opt.value })}
                className={cardBtnCls(active)}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className={`font-semibold text-[12.5px] ${active ? 'text-[#1D4ED8]' : 'text-[#0F172A]'}`}>
                    {opt.label}
                  </span>
                  {active && <Check className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />}
                </div>
                <div className="text-[11px] text-[#5B677A] mt-0.5 leading-snug">{opt.tip}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. 所学专业（教育部标准目录实时联想 + 标签胶囊，兼容自由输入与顿号粘贴） */}
      <section className="space-y-2.5 pt-4 border-t border-slate-100">
        <div className="flex items-center justify-between gap-2">
          <div className="font-semibold text-[#0F172A] text-[13.5px]">
            3. 所学专业
            <span className="ml-2 text-[12px] font-normal text-[#5B677A]">
              输入关键词或 6 位代码联想选择，最多 3 个
            </span>
          </div>
          {selectedMajors.length > 0 && (
            <span className="text-[11.5px] text-[#5B677A] tabular-nums">{selectedMajors.length} / 3</span>
          )}
        </div>

        <div ref={majorBoxRef} className="relative" data-popover-open={majorDropdownOpen && majorSuggestions.length > 0 ? 'true' : undefined}>
          <div className="min-h-[42px] rounded-xl border border-slate-200/95 bg-white px-2.5 py-1.5 flex flex-wrap items-center gap-1.5 focus-within:ring-2 focus-within:ring-[#1D4ED8]/15 focus-within:border-[#1D4ED8] transition-all">
            {selectedMajors.map((m) => (
              <span
                key={m}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EEF3FF] border border-blue-200/80 text-[#1D4ED8] text-[12.5px] font-medium"
              >
                <span>{m}</span>
                <button
                  type="button"
                  onClick={() => removeMajorChip(m)}
                  aria-label={`移除专业 ${m}`}
                  className="p-0.5 rounded hover:bg-blue-200/60 text-[#1D4ED8] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
            <div className="flex-1 min-w-[180px] flex items-center gap-1.5 px-1">
              <Search className="w-3.5 h-3.5 text-[#5B677A] shrink-0" />
              <input
                value={majorQuery}
                onCompositionStart={() => {
                  majorComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  majorComposingRef.current = false;
                  const val = e.currentTarget.value;
                  if (/[、,，;；]/.test(val)) {
                    const validToks = val
                      .split(/[、,，;；/|]+/)
                      .map((s) => s.trim())
                      .filter((s) => s.length >= 2);
                    if (validToks.length > 0) {
                      commitMajorsFromText(val);
                      return;
                    }
                  }
                  if (selectedMajors.length < 3 && val.trim()) {
                    setMajorDropdownOpen(true);
                    setMajorHighlightIdx(-1);
                  }
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (selectedMajors.length >= 3 && val.trim()) {
                    setMajorQuery(val);
                    setMajorDropdownOpen(false);
                    setMajorLimitHint('最多支持同时填 3 个主专业，请先删掉一个再添加，或在下方添加前置学历。');
                    return;
                  }
                  if (!majorComposingRef.current && /[、,，;；]/.test(val)) {
                    const validToks = val
                      .split(/[、,，;；/|]+/)
                      .map((s) => s.trim())
                      .filter((s) => s.length >= 2);
                    if (validToks.length > 0) {
                      commitMajorsFromText(val);
                      return;
                    }
                  }
                  setMajorQuery(val);
                  setMajorDropdownOpen(Boolean(val.trim()) && selectedMajors.length < 3);
                  setMajorHighlightIdx(-1);
                }}
                onFocus={() => {
                  if (majorQuery.trim() && selectedMajors.length < 3) setMajorDropdownOpen(true);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229 || majorComposingRef.current) return;
                  if (e.key === 'Backspace' && !majorQuery && selectedMajors.length > 0) {
                    removeMajorChip(selectedMajors[selectedMajors.length - 1]);
                    return;
                  }
                  if (e.key === 'ArrowDown' && majorSuggestions.length > 0) {
                    e.preventDefault();
                    setMajorDropdownOpen(true);
                    setMajorHighlightIdx((i) => (i + 1) % majorSuggestions.length);
                    return;
                  }
                  if (e.key === 'ArrowUp' && majorSuggestions.length > 0) {
                    e.preventDefault();
                    setMajorHighlightIdx((i) => (i <= 0 ? majorSuggestions.length - 1 : i - 1));
                    return;
                  }
                  if (e.key === 'Escape' && majorDropdownOpen && majorSuggestions.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setMajorDropdownOpen(false);
                    setMajorHighlightIdx(-1);
                    return;
                  }
                  if (e.key === 'Enter' && majorQuery.trim()) {
                    e.preventDefault();
                    if (majorDropdownOpen && majorHighlightIdx >= 0 && majorSuggestions[majorHighlightIdx]) {
                      addMajorChip(majorSuggestions[majorHighlightIdx].name);
                    } else {
                      commitMajorsFromText(majorQuery);
                    }
                  }
                }}
                placeholder={
                  selectedMajors.length === 0
                    ? '搜专业名或代码，如：软件工程、会计学、080902、法律(非法学)...'
                    : selectedMajors.length < 3
                    ? '继续搜索添加第 2 / 3 个专业，回车确认...'
                    : '已选满 3 个专业'
                }
                aria-label="搜索或输入所学专业"
                className="w-full h-7 bg-transparent text-[13px] text-[#0F172A] placeholder:text-[#5B677A] focus:outline-none"
              />
            </div>
          </div>

          {majorDropdownOpen && majorSuggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-30 rounded-xl bg-white border border-slate-200/90 shadow-popover animate-popover overflow-hidden">
              <div
                role="listbox"
                aria-label="教育部专业目录联想结果"
                className="max-h-56 overflow-y-auto py-1.5"
              >
                {majorSuggestions.map((sug, idx) => {
                  const isHi = idx === majorHighlightIdx;
                  return (
                    <button
                      key={`${sug.name}-${sug.code}`}
                      type="button"
                      role="option"
                      aria-selected={isHi}
                      onMouseEnter={() => setMajorHighlightIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        addMajorChip(sug.name);
                      }}
                      className={`w-full text-left px-3.5 py-2 flex items-center justify-between gap-3 text-[12.5px] transition-colors cursor-pointer ${
                        isHi ? 'bg-[#EEF3FF] text-[#1D4ED8]' : 'text-[#0F172A] hover:bg-[#F3F5F8]'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-medium truncate">{sug.name}</span>
                        {sug.isCategory && (
                          <span className="px-1.5 py-[1px] rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10.5px] font-medium shrink-0">
                            大类
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[11.5px] text-[#5B677A] shrink-0">
                        <span className="font-mono tabular-nums">{sug.code}</span>
                        <span className="truncate max-w-[120px]">{sug.category}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="px-3.5 py-1.5 bg-[#FAFBFD] border-t border-slate-100 text-[11px] text-[#5B677A] flex items-center justify-between gap-2">
                <span>↑↓ 选择目录项 · Enter 直接添加输入内容</span>
                <span className="shrink-0">Esc 收起</span>
              </div>
            </div>
          )}
        </div>

        {majorLimitHint && (
          <div className="text-[11.5px] text-amber-800 bg-amber-50 border border-amber-200/80 rounded-lg px-3 py-1.5">
            {majorLimitHint}
          </div>
        )}
        {parsedMajors.length > 0 ? (
          <div className="rounded-xl bg-[#F5F8FF] border border-blue-200/80 px-3.5 py-2.5 text-[12px] text-[#1E3A8A] flex items-start gap-2">
            <Sparkles className="w-4 h-4 text-[#1D4ED8] shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold">教育部专业大类自动关联：</span>
              {expandedMajors.displayLabels.length > 0
                ? `除精确匹配「${parsedMajors.join(' / ')}」，还会自动匹配「${expandedMajors.displayLabels.join('、')}」及“不限专业”岗位，绝不串到其他兄弟专业。`
                : `已记录「${parsedMajors.join(' / ')}」及“不限专业”岗位；若名称生僻，可将所属大类一并加入。`}
            </div>
          </div>
        ) : (
          <p className="text-[12px] text-[#5B677A]">
            内置教育部 2026 本科与研究生专业目录（含 4/6 位代码），直接搜索点选或按回车添加毕业证上的专业全称即可。
          </p>
        )}
      </section>

      {/* 4. 出生年月 & 5. 政治面貌 */}
      <section className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-4 border-t border-slate-100">
        <div className="space-y-2">
          <div className="font-semibold text-[#0F172A] text-[13.5px] flex items-center justify-between">
            <span>4. 出生年月</span>
            {computedAge !== null && (
              <span className="text-[12px] font-medium text-[#1D4ED8] bg-[#EEF3FF] px-2 py-0.5 rounded-md tabular-nums">
                当前约 {computedAge} 周岁
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <SelectMenu
              size="md"
              value={birthY || ''}
              onChange={(v) => setBirthPart(v, birthM || '01')}
              options={[
                { value: '', label: '不填年份' },
                ...birthYears.map((y) => ({ value: String(y), label: `${y} 年` })),
              ]}
              ariaLabel="出生年份"
            />
            <SelectMenu
              size="md"
              value={birthY ? birthM || '01' : ''}
              disabled={!birthY}
              onChange={(v) => setBirthPart(birthY, v)}
              options={[
                { value: '', label: '月份' },
                ...BIRTH_MONTHS.map((m) => ({ value: m, label: `${Number(m)} 月` })),
              ]}
              ariaLabel="出生月份"
            />
          </div>
          <p className="text-[11.5px] text-[#5B677A]">
            自动识别 35/38/40/43/45 岁红线与硕博/应届放宽规则，边界月份保留提醒。
          </p>
        </div>

        <div className="space-y-2">
          <div className="font-semibold text-[#0F172A] text-[13.5px]">5. 政治面貌</div>
          {form.politicalStatus === 'cpc_unconfirmed' && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11.5px] text-amber-900">
              旧版本为“中共党员”，请确认选择下方「中共正式党员」或「中共预备党员」。
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            {POL_OPTIONS.map((opt) => {
              const active = form.politicalStatus === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setForm({ ...form, politicalStatus: active ? '' : opt.value })}
                  className={`h-9 px-3 rounded-lg border text-[12.5px] font-medium transition-colors cursor-pointer flex items-center justify-between ${
                    active
                      ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8] font-semibold'
                      : 'bg-white border-slate-200/90 text-[#334155] hover:bg-[#FAFBFD]'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6. 毕业身份 */}
      <section className="space-y-2.5 pt-4 border-t border-slate-100">
        <div className="font-semibold text-[#0F172A] text-[13.5px]">6. 毕业身份</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {GRAD_OPTIONS.map((opt) => {
            const active = form.gradStatus === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setForm({ ...form, gradStatus: active ? '' : opt.value })}
                className={cardBtnCls(active)}
              >
                <div className="flex items-center justify-between">
                  <span className={`font-semibold text-[12.5px] ${active ? 'text-[#1D4ED8]' : 'text-[#0F172A]'}`}>
                    {opt.label}
                  </span>
                  {active && <Check className="w-3.5 h-3.5 text-[#1D4ED8]" />}
                </div>
                <div className="text-[11.5px] text-[#5B677A] mt-0.5">{opt.tip}</div>
              </button>
            );
          })}
        </div>
        {(form.gradStatus === 'fresh_current' || form.gradStatus === 'fresh_grace') && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-[#5B677A]">毕业届别：</span>
            {gradYears.map((yr) => (
              <button
                key={yr}
                type="button"
                onClick={() => setForm({ ...form, gradYear: form.gradYear === yr ? null : yr })}
                className={`h-7 px-3 rounded-lg border text-[12px] font-medium cursor-pointer tabular-nums ${
                  form.gradYear === yr
                    ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                    : 'bg-white border-slate-200 text-[#334155] hover:bg-[#F3F5F8]'
                }`}
              >
                {yr} 届
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 可折叠进阶条件 */}
      <section className="pt-4 border-t border-slate-100">
        <button
          type="button"
          onClick={() => setShowAdvanced(!showAdvanced)}
          className="w-full flex items-center justify-between px-4 py-2.5 rounded-xl bg-[#F8F9FB] hover:bg-[#F1F4F9] border border-slate-200/85 text-[#0F172A] font-semibold text-[13px] cursor-pointer transition-colors"
        >
          <span>更多选填条件（跨专业本科学历 / 证书 / 户籍区县 / 院校 / 专项身份 / 排除词）</span>
          <span className="flex items-center gap-1 text-[#5B677A] font-normal text-[12px] shrink-0">
            {showAdvanced ? '收起' : '展开'}
            {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {showAdvanced && (
          <div className="mt-3 p-4 rounded-xl bg-[#FAFBFD] border border-slate-200/85 space-y-4">
            {/* 跨专业前置学历段 */}
            {(form.education === 'master' || form.education === 'doctor') && (
              <div className="space-y-2 pb-3.5 border-b border-slate-200/75">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-[#0F172A]">跨专业考研/考博？添加本科（前置）专业</div>
                    <div className="text-[11.5px] text-[#5B677A] mt-0.5">
                      如“本科计算机 + 硕士工商管理”，添加后可同步命中「本科及以上·计算机类」且不误推「硕士及以上·计算机类」。
                    </div>
                  </div>
                  {(form.priorEducations?.length || 0) < 2 && (
                    <button
                      type="button"
                      onClick={addPriorEdu}
                      className="h-7 px-2.5 rounded-lg bg-white border border-slate-200 hover:bg-[#EEF3FF] hover:text-[#1D4ED8] text-[#334155] text-[12px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      添加前置学历
                    </button>
                  )}
                </div>
                {(form.priorEducations || []).map((pe, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white p-2.5 rounded-xl border border-slate-200/85"
                  >
                    <div className="sm:col-span-3">
                      <SelectMenu
                        size="xs"
                        value={pe.level}
                        onChange={(v) => updatePriorEdu(idx, { level: v as EducationLevel })}
                        options={[
                          { value: 'bachelor', label: '本科' },
                          { value: 'master', label: '硕士' },
                          { value: 'college', label: '大专' },
                        ]}
                        className="w-full"
                      />
                    </div>
                    <input
                      value={pe.major}
                      onChange={(e) => updatePriorEdu(idx, { major: e.target.value })}
                      placeholder="前置学历具体专业名（如：计算机科学与技术）"
                      className="sm:col-span-6 h-7 rounded-lg border border-slate-200 px-2.5 text-[12px] focus:outline-none focus:border-[#1D4ED8]"
                    />
                    <div className="sm:col-span-2 flex items-center gap-1.5 text-[11.5px] text-[#475569]">
                      <Switch
                        size="sm"
                        checked={pe.fullTime}
                        onChange={(v) => updatePriorEdu(idx, { fullTime: v })}
                        ariaLabel="前置学历是否全日制"
                      />
                      <span>全日制</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removePriorEdu(idx)}
                      className="sm:col-span-1 p-1 text-[#5B677A] hover:text-rose-600 justify-self-end cursor-pointer"
                      title="删除此前置学历"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="font-medium text-[#334155] block mb-1 text-[12px]">工作年限</label>
                <SelectMenu
                  size="sm"
                  value={form.workYears === null ? '' : String(form.workYears)}
                  onChange={(v) => setForm({ ...form, workYears: v === '' ? null : Number(v) })}
                  className="w-full"
                  options={[
                    { value: '', label: '不填' },
                    { value: '0', label: '0 年（无工作经历）' },
                    { value: '1', label: '1 年' },
                    { value: '2', label: '2 年' },
                    { value: '3', label: '3 年' },
                    { value: '5', label: '5 年' },
                    { value: '8', label: '8 年' },
                    { value: '10', label: '10 年及以上' },
                  ]}
                />
              </div>

              <div>
                <label className="font-medium text-[#334155] block mb-1 text-[12px]">户籍 / 生源地市</label>
                <SelectMenu
                  size="sm"
                  value={form.hukouCity}
                  onChange={(v) => setForm({ ...form, hukouCity: v, hukouCounty: '' })}
                  className="w-full"
                  options={[
                    { value: '', label: '不填（不按户籍筛）' },
                    { value: '山东', label: '山东省内通用' },
                    ...SHANDONG_REGIONS.map((r) => ({ value: r.city, label: `山东 · ${r.city}` })),
                    { value: '省外', label: '山东省外' },
                  ]}
                />
              </div>

              <div>
                <label className="font-medium text-[#334155] block mb-1 text-[12px]">户籍区县（可选）</label>
                <SelectMenu
                  size="sm"
                  value={form.hukouCounty || ''}
                  disabled={!selectedRegion}
                  onChange={(v) => setForm({ ...form, hukouCounty: v })}
                  className="w-full"
                  options={[
                    { value: '', label: '不限具体区县' },
                    ...(selectedRegion?.counties || []).map((c) => ({ value: c, label: c })),
                  ]}
                />
              </div>

              <div>
                <label className="font-medium text-[#334155] block mb-1 text-[12px]">性别与院校</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <SelectMenu
                    size="sm"
                    value={form.gender}
                    onChange={(v) => setForm({ ...form, gender: v as '' | 'male' | 'female' })}
                    options={[
                      { value: '', label: '性别' },
                      { value: 'male', label: '男' },
                      { value: 'female', label: '女' },
                    ]}
                  />
                  <SelectMenu
                    size="sm"
                    value={form.universityTier || ''}
                    onChange={(v) => setForm({ ...form, universityTier: v as UniversityTier })}
                    align="right"
                    options={[
                      { value: '', label: '院校' },
                      { value: '985', label: '985高校' },
                      { value: '211', label: '211高校' },
                      { value: 'double_first_class', label: '双一流' },
                      { value: 'ordinary', label: '普通高校' },
                    ]}
                  />
                </div>
              </div>
            </div>

            {/* 专项身份 */}
            <div className="space-y-1.5">
              <div className="font-medium text-[#334155] text-[12px]">特殊加分 / 定向身份（具备才勾选）</div>
              <div className="flex flex-wrap gap-1.5">
                {SPECIAL_ID_OPTIONS.map((opt) => {
                  const active = (form.specialIdentities || []).includes(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => toggleSpecialIdentity(opt.value)}
                      className={`px-2.5 py-1 rounded-lg border text-[12px] font-medium cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8]'
                          : 'bg-white border-slate-200 text-[#475569] hover:bg-[#F3F5F8]'
                      }`}
                    >
                      {active ? '✓ ' : ''}
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 资格证书 */}
            <div className="space-y-1.5">
              <div className="font-medium text-[#334155] text-[12px]">
                已持有资格证书与英语等级（未勾选不会盲目挡人，会在卡片标黄提醒自查）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {COMMON_CERTS.map((cert) => {
                  const active = form.certificates.includes(cert);
                  return (
                    <button
                      key={cert}
                      type="button"
                      onClick={() => toggleCert(cert)}
                      className={`px-2.5 py-1 rounded-lg border text-[11.5px] font-medium cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8]'
                          : 'bg-white border-slate-200 text-[#475569] hover:bg-[#F3F5F8]'
                      }`}
                    >
                      {active ? '✓ ' : ''}
                      {cert}
                    </button>
                  );
                })}
                {form.certificates
                  .filter((c) => !COMMON_CERTS.includes(c))
                  .map((cert) => (
                    <button
                      key={cert}
                      type="button"
                      onClick={() => toggleCert(cert)}
                      className="px-2.5 py-1 rounded-lg border bg-[#EEF3FF] border-[#1D4ED8] text-[#1D4ED8] text-[11.5px] font-medium cursor-pointer"
                    >
                      ✓ {cert} ×
                    </button>
                  ))}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <input
                  value={customCertInput}
                  onChange={(e) => setCustomCertInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addCustomCert();
                    }
                  }}
                  placeholder="输入其他证书名后回车或点添加（如：心理咨询师、特种设备作业证）"
                  className="flex-1 h-8 rounded-lg border border-slate-200 bg-white px-3 text-[12px] focus:outline-none focus:border-[#1D4ED8]"
                />
                <button
                  type="button"
                  onClick={addCustomCert}
                  className="h-8 px-3 rounded-lg bg-[#F3F5F8] hover:bg-slate-200/80 text-[#0F172A] text-[12px] font-medium cursor-pointer"
                >
                  添加
                </button>
              </div>
            </div>

            {/* 排除词 */}
            <div className="space-y-1.5">
              <div className="font-medium text-[#334155] text-[12px]">不想看的岗位排除词</div>
              <input
                value={excludeInput}
                onChange={(e) => setExcludeInput(e.target.value)}
                placeholder="用顿号隔开，例如：劳务派遣、辅警、护理"
                className="w-full h-8 rounded-lg border border-slate-200 bg-white px-3 text-[12px] focus:outline-none focus:border-[#1D4ED8]"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] text-[#5B677A]">快捷点选：</span>
                {COMMON_EXCLUDES.map((kw) => {
                  const active = excludeTokenSet.has(kw);
                  return (
                    <button
                      key={kw}
                      type="button"
                      onClick={() => toggleQuickExclude(kw)}
                      className={`px-2 py-0.5 rounded-md border text-[11.5px] cursor-pointer transition-colors ${
                        active
                          ? 'bg-rose-50 border-rose-200 text-rose-700 font-medium'
                          : 'bg-white border-slate-200 text-[#475569] hover:bg-[#F3F5F8]'
                      }`}
                    >
                      {active ? '✕ ' : '+ '}
                      {kw}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* 底部操作条（MinePanel 内粘底固定，首屏即可随时保存并提示未保存修改） */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 ${
          stickyFooter
            ? 'sticky bottom-0 z-20 -mx-6 -mb-6 mt-6 px-6 py-3.5 rounded-b-xl bg-white/95 backdrop-blur-sm border-t border-slate-200/90 shadow-[0_-4px_16px_rgba(15,23,42,0.05)]'
            : 'pt-4 border-t border-slate-200/85'
        }`}
      >
        <div className="flex items-center gap-2 flex-wrap">
          {isDirty && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200/90 text-amber-800 text-[11.5px] font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              有未保存的修改
            </span>
          )}
          {isDirty && (
            <button
              type="button"
              disabled={saving}
              onClick={handleRevertDraft}
              className="h-8 px-2.5 rounded-lg hover:bg-slate-100 text-[#475569] text-[12px] font-medium cursor-pointer"
            >
              还原
            </button>
          )}
          {showPauseAndReset && profile.enabled && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmit(false)}
              className="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-[#F3F5F8] text-[#475569] text-[12px] font-medium cursor-pointer"
            >
              暂停条件筛选
            </button>
          )}
          {showPauseAndReset && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleReset()}
              className="h-8 px-2.5 rounded-lg hover:bg-slate-100 text-[#5B677A] text-[12px] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              清空重填
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {secondaryAction && (
            <button
              type="button"
              disabled={saving}
              onClick={secondaryAction.onClick}
              className="h-9 px-4 rounded-lg text-[12.5px] text-[#475569] hover:bg-slate-100 font-medium cursor-pointer"
            >
              {secondaryAction.label}
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSubmit(true)}
            className="h-9 px-5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[12.5px] font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {saving ? '保存中...' : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
