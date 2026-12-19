import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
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
import { expandUserMajors } from '@shared/major-taxonomy';
import { calculateAgeYears, DEFAULT_CANDIDATE_PROFILE } from '@shared/matcher';

interface Props {
  profile: CandidateProfile;
  initToken: number | string;
  submitLabel?: string;
  secondaryAction?: {
    label: string;
    onClick: () => void;
  };
  showPauseAndReset?: boolean;
  onSave: (next: CandidateProfile) => Promise<void>;
}

const EDU_OPTIONS: { value: EducationLevel; label: string; tip: string }[] = [
  { value: 'college', label: '大专', tip: '高职/专科' },
  { value: 'bachelor', label: '本科', tip: '普通本科/自考等' },
  { value: 'master', label: '硕士研究生', tip: '学硕/专硕' },
  { value: 'doctor', label: '博士研究生', tip: '含博士后' },
];

const TITLE_OPTIONS: { value: ProfessionalTitleLevel; label: string; tip: string }[] = [
  { value: 'none', label: '无职称', tip: '未评职称/刚毕业' },
  { value: 'junior', label: '初级职称', tip: '助教/助理工程师等' },
  { value: 'intermediate', label: '中级职称', tip: '讲师/工程师/主治医师' },
  { value: 'associate_senior', label: '副高级', tip: '副教授/高工/副主任医师' },
  { value: 'senior', label: '正高级', tip: '教授/正高工/主任医师' },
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
  { value: 'veteran', label: '退役大学生士兵/退役军人' },
  { value: 'grassroots_service', label: '服务基层项目期满（三支一扶/西部计划等）' },
  { value: 'public_funded_grad', label: '公费师范/公费医学/公费农科生' },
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
  onSave,
}) => {
  const [form, setForm] = useState<CandidateProfile>(profile);
  const [majorsInput, setMajorsInput] = useState('');
  const [customCertInput, setCustomCertInput] = useState('');
  const [excludeInput, setExcludeInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const lastTokenRef = useRef<number | string | null>(null);

  // 动态计算出生年份与毕业届别，永不过期
  const currentYear = new Date().getFullYear();
  const birthYears = useMemo(() => Array.from({ length: 45 }, (_, i) => currentYear - 17 - i), [currentYear]);
  const gradYears = useMemo(() => [currentYear - 1, currentYear, currentYear + 1, currentYear + 2], [currentYear]);

  useEffect(() => {
    if (lastTokenRef.current === initToken) return;
    lastTokenRef.current = initToken;
    setForm(profile);
    setMajorsInput((profile.majors || []).join('、'));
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

  const parsedMajors = useMemo(
    () =>
      majorsInput
        .split(/[、,，;；/|\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
        .slice(0, 3),
    [majorsInput]
  );

  // 严格按 Set 精确比对排除词（修复旧版 substring includes 误亮 Bug）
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
      const cleanPrior = (form.priorEducations || []).filter((pe) => pe.major.trim().length >= 2);
      const next: CandidateProfile = {
        ...form,
        enabled: enableAfterSave,
        majors: parsedMajors,
        priorEducations: cleanPrior,
        excludeKeywords,
      };
      await onSave(next);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!window.confirm('确定要清空当前所有已填的个人报考条件吗？')) return;
    setSaving(true);
    try {
      const empty = { ...DEFAULT_CANDIDATE_PROFILE };
      setForm(empty);
      setMajorsInput('');
      setExcludeInput('');
      await onSave(empty);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 text-xs">
      {/* 1. 最高学历 */}
      <section className="space-y-2">
        <div className="font-bold text-slate-900 text-sm">1. 最高学历</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {EDU_OPTIONS.map((opt) => {
            const active = form.education === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setForm({ ...form, education: active ? '' : opt.value })}
                className={`text-left px-3 py-2.5 rounded-xl border transition cursor-pointer ${
                  active
                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                    : 'bg-white border-slate-200 text-slate-700 hover:border-emerald-300'
                }`}
              >
                <div className="font-bold text-xs">{opt.label}</div>
                <div className={`text-[11px] mt-0.5 ${active ? 'text-emerald-100' : 'text-slate-400'}`}>
                  {opt.tip}
                </div>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-5 pt-1 text-slate-700">
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={form.fullTime}
              onChange={(e) => setForm({ ...form, fullTime: e.target.checked })}
              className="rounded"
            />
            <span>全日制普通高校学历</span>
          </label>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={form.hasDegree}
              onChange={(e) => setForm({ ...form, hasDegree: e.target.checked })}
              className="rounded"
            />
            <span>已取得（或按期取得）相应学位证</span>
          </label>
        </div>
      </section>

      {/* 2. 个人职称 */}
      <section className="space-y-2 pt-3 border-t border-slate-100">
        <div className="flex items-center justify-between gap-2">
          <div className="font-bold text-slate-900 text-sm">
            2. 个人职称（自动过滤高校/医院要求正高、副高、中级职称的岗位）
          </div>
          {!form.professionalTitle && (
            <span className="text-[11px] text-slate-400">未选则默认不按职称过滤</span>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {TITLE_OPTIONS.map((opt) => {
            const active = form.professionalTitle === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setForm({ ...form, professionalTitle: active ? '' : opt.value })}
                className={`text-left px-2.5 py-2 rounded-xl border transition cursor-pointer ${
                  active
                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                    : 'bg-white border-slate-200 text-slate-700 hover:border-emerald-300'
                }`}
              >
                <div className="font-bold text-xs">{opt.label}</div>
                <div className={`text-[10px] mt-0.5 leading-tight ${active ? 'text-emerald-100' : 'text-slate-400'}`}>
                  {opt.tip}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. 所学专业 */}
      <section className="space-y-2 pt-3 border-t border-slate-100">
        <div className="font-bold text-slate-900 text-sm">3. 所学专业（支持填 1～3 个或填 6 位专业代码）</div>
        <input
          value={majorsInput}
          onChange={(e) => setMajorsInput(e.target.value)}
          placeholder="例如：软件工程、或 会计学、或 法律(非法学)、或 学科教学(语文)"
          className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
        />
        {parsedMajors.length > 0 ? (
          <div className="rounded-xl bg-emerald-50/80 border border-emerald-200 px-3.5 py-2 text-[11px] text-emerald-900 flex items-start gap-2">
            <Sparkles className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">教育部专业大类自动关联：</span>
              {expandedMajors.displayLabels.length > 0
                ? `除了精确匹配「${parsedMajors.join(' / ')}」，还会自动匹配「${expandedMajors.displayLabels.join('、')}」以及“不限专业”岗位，绝不串到其他兄弟专业。`
                : `已记录「${parsedMajors.join(' / ')}」及“不限专业”岗位；若名称较生僻，可把所属大类用顿号写在后面。`}
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500">
            内置教育部 2026 本科与研究生专业目录（含代码），只需写毕业证上的具体专业名即可。
          </p>
        )}
      </section>

      {/* 4. 出生年月 & 5. 政治面貌 */}
      <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
        <div className="space-y-2">
          <div className="font-bold text-slate-900 text-sm flex items-center justify-between">
            <span>4. 出生年月（自动算周岁与出生日线）</span>
            {computedAge !== null && (
              <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                当前约 {computedAge} 周岁
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select
              value={birthY || ''}
              onChange={(e) => setBirthPart(e.target.value, birthM || '01')}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800"
            >
              <option value="">不填年份</option>
              {birthYears.map((y) => (
                <option key={y} value={String(y)}>
                  {y} 年
                </option>
              ))}
            </select>
            <select
              value={birthY ? birthM || '01' : ''}
              disabled={!birthY}
              onChange={(e) => setBirthPart(birthY, e.target.value)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 disabled:bg-slate-100"
            >
              <option value="">月份</option>
              {BIRTH_MONTHS.map((m) => (
                <option key={m} value={m}>
                  {Number(m)} 月
                </option>
              ))}
            </select>
          </div>
          <p className="text-[11px] text-slate-500">
            兼容 35/38/40/43/45 岁上限、出生年月红线与硕博/应届放宽规则，边界月份自动保留提醒。
          </p>
        </div>

        <div className="space-y-2">
          <div className="font-bold text-slate-900 text-sm">5. 政治面貌</div>
          {form.politicalStatus === 'cpc_unconfirmed' && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-800">
              旧版本为“中共党员”，请确认选择下方「中共正式党员」或「中共预备党员」，以防误判限正式党员的岗位。
            </div>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            {POL_OPTIONS.map((opt) => {
              const active = form.politicalStatus === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setForm({ ...form, politicalStatus: active ? '' : opt.value })}
                  className={`text-left px-3 py-1.5 rounded-lg border font-medium transition cursor-pointer flex items-center justify-between ${
                    active
                      ? 'bg-blue-600 border-blue-600 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span>{opt.label}</span>
                  {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 6. 毕业身份 */}
      <section className="space-y-2 pt-3 border-t border-slate-100">
        <div className="font-bold text-slate-900 text-sm">6. 毕业身份</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {GRAD_OPTIONS.map((opt) => {
            const active = form.gradStatus === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setForm({ ...form, gradStatus: active ? '' : opt.value })}
                className={`text-left px-3 py-2 rounded-xl border transition cursor-pointer ${
                  active
                    ? 'bg-emerald-600 border-emerald-600 text-white'
                    : 'bg-white border-slate-200 text-slate-700 hover:border-emerald-300'
                }`}
              >
                <div className="font-bold">{opt.label}</div>
                <div className={`text-[11px] mt-0.5 ${active ? 'text-emerald-100' : 'text-slate-400'}`}>
                  {opt.tip}
                </div>
              </button>
            );
          })}
        </div>
        {(form.gradStatus === 'fresh_current' || form.gradStatus === 'fresh_grace') && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-slate-600">毕业届别：</span>
            {gradYears.map((yr) => (
              <button
                key={yr}
                type="button"
                onClick={() => setForm({ ...form, gradYear: form.gradYear === yr ? null : yr })}
                className={`px-2.5 py-1 rounded-lg border text-xs font-semibold cursor-pointer ${
                  form.gradYear === yr
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {yr} 届
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 可折叠进阶条件 */}
      <section className="pt-3 border-t border-slate-200">
        <button
          type="button"
          onClick={() => setShowAdvanced(!showAdvanced)}
          className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-800 font-bold cursor-pointer"
        >
          <span>更多选填条件（跨专业本科学历 / 证书 / 户籍区县 / 院校 / 专项身份 / 排除词）</span>
          <span className="flex items-center gap-1 text-slate-500 font-normal shrink-0">
            {showAdvanced ? '收起' : '展开选填'}
            {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {showAdvanced && (
          <div className="mt-3 p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-4">
            {/* 跨专业前置学历段 (H03) */}
            {(form.education === 'master' || form.education === 'doctor') && (
              <div className="space-y-2 pb-3 border-b border-slate-200/80">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-bold text-slate-800">跨专业考研/考博？添加本科（前置）专业</div>
                    <div className="text-[11px] text-slate-500">
                      例如“本科计算机 + 硕士工商管理”：添加后遇到「本科及以上·计算机类」也能自动匹配，遇到「硕士及以上·计算机类」不会误推。
                    </div>
                  </div>
                  {(form.priorEducations?.length || 0) < 2 && (
                    <button
                      type="button"
                      onClick={addPriorEdu}
                      className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      添加前置学历
                    </button>
                  )}
                </div>
                {(form.priorEducations || []).map((pe, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white p-2.5 rounded-xl border border-slate-200"
                  >
                    <select
                      value={pe.level}
                      onChange={(e) => updatePriorEdu(idx, { level: e.target.value as EducationLevel })}
                      className="sm:col-span-3 rounded-lg border border-slate-200 px-2 py-1.5"
                    >
                      <option value="bachelor">本科</option>
                      <option value="master">硕士</option>
                      <option value="college">大专</option>
                    </select>
                    <input
                      value={pe.major}
                      onChange={(e) => updatePriorEdu(idx, { major: e.target.value })}
                      placeholder="前置学历具体专业名（如：计算机科学与技术）"
                      className="sm:col-span-6 rounded-lg border border-slate-200 px-2.5 py-1.5"
                    />
                    <label className="sm:col-span-2 flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pe.fullTime}
                        onChange={(e) => updatePriorEdu(idx, { fullTime: e.target.checked })}
                      />
                      全日制
                    </label>
                    <button
                      type="button"
                      onClick={() => removePriorEdu(idx)}
                      className="sm:col-span-1 p-1 text-slate-400 hover:text-rose-600 justify-self-end cursor-pointer"
                      title="删除此前置学历"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">工作年限</label>
                <select
                  value={form.workYears === null ? '' : String(form.workYears)}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      workYears: e.target.value === '' ? null : Number(e.target.value),
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                >
                  <option value="">不填</option>
                  <option value="0">0 年（无工作经历）</option>
                  <option value="1">1 年</option>
                  <option value="2">2 年</option>
                  <option value="3">3 年</option>
                  <option value="5">5 年</option>
                  <option value="8">8 年</option>
                  <option value="10">10 年及以上</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">户籍 / 生源地市</label>
                <select
                  value={form.hukouCity}
                  onChange={(e) => setForm({ ...form, hukouCity: e.target.value, hukouCounty: '' })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                >
                  <option value="">不填（不按户籍过滤）</option>
                  <option value="山东">山东省内通用</option>
                  {SHANDONG_REGIONS.map((r) => (
                    <option key={r.city} value={r.city}>
                      山东 · {r.city}
                    </option>
                  ))}
                  <option value="省外">山东省外</option>
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">户籍区县（可选）</label>
                <select
                  value={form.hukouCounty || ''}
                  disabled={!selectedRegion}
                  onChange={(e) => setForm({ ...form, hukouCounty: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 disabled:bg-slate-100"
                >
                  <option value="">不限具体区县</option>
                  {(selectedRegion?.counties || []).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">性别 & 毕业院校</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={form.gender}
                    onChange={(e) => setForm({ ...form, gender: e.target.value as '' | 'male' | 'female' })}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-2"
                  >
                    <option value="">性别不填</option>
                    <option value="male">男</option>
                    <option value="female">女</option>
                  </select>
                  <select
                    value={form.universityTier || ''}
                    onChange={(e) => setForm({ ...form, universityTier: e.target.value as UniversityTier })}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-2"
                  >
                    <option value="">院校不填</option>
                    <option value="985">985高校</option>
                    <option value="211">211高校</option>
                    <option value="double_first_class">双一流</option>
                    <option value="ordinary">普通高校</option>
                  </select>
                </div>
              </div>
            </div>

            {/* 专项定向身份解锁 */}
            <div className="space-y-1.5">
              <div className="font-semibold text-slate-700">特殊加分/定向身份（具备才勾选，可解锁对应专项岗位）</div>
              <div className="flex flex-wrap gap-1.5">
                {SPECIAL_ID_OPTIONS.map((opt) => {
                  const active = (form.specialIdentities || []).includes(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => toggleSpecialIdentity(opt.value)}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                        active
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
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
              <div className="font-semibold text-slate-700">
                已持有的资格证书与英语等级（未勾选的证书不会盲目挡人，会在卡片用黄色提示你自查）
              </div>
              <div className="flex flex-wrap gap-1.5">
                {COMMON_CERTS.map((cert) => {
                  const active = form.certificates.includes(cert);
                  return (
                    <button
                      key={cert}
                      type="button"
                      onClick={() => toggleCert(cert)}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer transition ${
                        active
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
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
                      className="px-2.5 py-1 rounded-lg border bg-indigo-600 border-indigo-600 text-white text-[11px] font-medium cursor-pointer"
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
                  placeholder="还有其他证书？输入后点右侧添加（如：心理咨询师、特种设备作业证）"
                  className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={addCustomCert}
                  className="px-3 py-1.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 font-semibold cursor-pointer"
                >
                  添加
                </button>
              </div>
            </div>

            {/* 排除词 */}
            <div className="space-y-1.5">
              <div className="font-semibold text-slate-700">不想看的岗位排除词（自动收进已过滤列表）</div>
              <input
                value={excludeInput}
                onChange={(e) => setExcludeInput(e.target.value)}
                placeholder="用顿号隔开，例如：劳务派遣、辅警、护理"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-400">快捷点选：</span>
                {COMMON_EXCLUDES.map((kw) => {
                  const active = excludeTokenSet.has(kw);
                  return (
                    <button
                      key={kw}
                      type="button"
                      onClick={() => toggleQuickExclude(kw)}
                      className={`px-2 py-0.5 rounded-md border text-[11px] cursor-pointer ${
                        active
                          ? 'bg-rose-100 border-rose-300 text-rose-800 font-semibold'
                          : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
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

      {/* 底部操作条 */}
      <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {showPauseAndReset && profile.enabled && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSubmit(false)}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 text-xs font-medium cursor-pointer"
            >
              暂停条件筛选
            </button>
          )}
          {showPauseAndReset && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleReset()}
              className="px-2.5 py-2 rounded-xl hover:bg-slate-100 text-slate-500 text-xs flex items-center gap-1 cursor-pointer"
              title="清空所有已填条件"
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
              className="px-4 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              {secondaryAction.label}
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSubmit(true)}
            className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Save className="w-4 h-4" />
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
