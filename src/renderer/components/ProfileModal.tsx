import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Save,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import {
  CandidateProfile,
  EducationLevel,
  GradStatus,
  PoliticalStatus,
} from '@shared/types';
import { SHANDONG_REGIONS } from '@shared/shandong-regions';
import { expandUserMajors } from '@shared/major-taxonomy';
import { calculateAgeYears, DEFAULT_CANDIDATE_PROFILE } from '@shared/matcher';

interface Props {
  open: boolean;
  profile: CandidateProfile;
  onClose: () => void;
  onSave: (next: CandidateProfile) => Promise<void>;
}

const EDU_OPTIONS: { value: EducationLevel; label: string; tip: string }[] = [
  { value: 'college', label: '大专', tip: '高职/专科' },
  { value: 'bachelor', label: '本科', tip: '普通本科/自考等' },
  { value: 'master', label: '硕士研究生', tip: '学硕/专硕' },
  { value: 'doctor', label: '博士研究生', tip: '含博士后' },
];

const GRAD_OPTIONS: { value: GradStatus; label: string; tip: string }[] = [
  { value: 'fresh_current', label: '当届应届生', tip: '今年或明年即将毕业' },
  { value: 'fresh_grace', label: '择业期内往届', tip: '毕业2年内未落实单位' },
  { value: 'experienced', label: '社会往届人员', tip: '已工作或超过择业期' },
];

const POL_OPTIONS: { value: PoliticalStatus; label: string }[] = [
  { value: 'cpc', label: '中共党员（含预备）' },
  { value: 'league', label: '共青团员' },
  { value: 'mass', label: '群众 / 其他' },
];

const COMMON_CERTS = [
  'CET-4',
  'CET-6',
  '教师资格证',
  '执业医师证',
  '护士执业证',
  '法律职业资格证',
  '初级会计证',
  '中级会计证',
  '注册会计师(CPA)',
  '一级建造师',
];

const COMMON_EXCLUDES = ['劳务派遣', '编外', '辅警', '临床医学', '护理', '中小学教师', '幼儿园'];

const BIRTH_YEARS = Array.from({ length: 42 }, (_, i) => 2008 - i); // 2008 -> 1967
const BIRTH_MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));

export const ProfileModal: React.FC<Props> = ({ open, profile, onClose, onSave }) => {
  const [form, setForm] = useState<CandidateProfile>(profile);
  const [majorsInput, setMajorsInput] = useState('');
  const [customCertInput, setCustomCertInput] = useState('');
  const [excludeInput, setExcludeInput] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const wasOpenRef = useRef(false);

  // 仅在弹窗从“关闭 → 打开”那一刻初始化表单，彻底杜绝后台刷新数据时清空用户正在输入的内容
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setForm(profile);
      setMajorsInput((profile.majors || []).join('、'));
      setExcludeInput((profile.excludeKeywords || []).join('、'));
      const hasAdv = Boolean(
        profile.workYears !== null ||
          (profile.certificates && profile.certificates.length > 0) ||
          profile.hukouCity ||
          profile.gender ||
          (profile.excludeKeywords && profile.excludeKeywords.length > 0)
      );
      setShowAdvanced(hasAdv);
    }
    wasOpenRef.current = open;
  }, [open, profile]);

  const parsedMajors = useMemo(
    () =>
      majorsInput
        .split(/[、,，;；/|\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
        .slice(0, 3),
    [majorsInput]
  );

  const expandedMajors = useMemo(() => expandUserMajors(parsedMajors), [parsedMajors]);
  const computedAge = useMemo(() => calculateAgeYears(form.birthYearMonth), [form.birthYearMonth]);

  if (!open) return null;

  const [birthY, birthM] = (form.birthYearMonth || '').split('-');

  const setBirthPart = (y: string, m: string) => {
    if (!y) {
      setForm({ ...form, birthYearMonth: '' });
      return;
    }
    setForm({ ...form, birthYearMonth: `${y}-${m || '01'}` });
  };

  const toggleCert = (cert: string) => {
    const has = form.certificates.includes(cert);
    const next = has
      ? form.certificates.filter((c) => c !== cert)
      : [...form.certificates, cert];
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

  const toggleQuickExclude = (kw: string) => {
    const list = excludeInput
      .split(/[、,，;；/|\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const next = list.includes(kw) ? list.filter((x) => x !== kw) : [...list, kw];
    setExcludeInput(next.join('、'));
  };

  const handleSave = async (enableAfterSave = true) => {
    setSaving(true);
    try {
      const excludeKeywords = excludeInput
        .split(/[、,，;；/|\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);

      const next: CandidateProfile = {
        ...form,
        enabled: enableAfterSave,
        majors: parsedMajors,
        excludeKeywords,
      };
      await onSave(next);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setSaving(true);
    try {
      await onSave({ ...DEFAULT_CANDIDATE_PROFILE });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 flex flex-col max-h-[88vh] overflow-hidden">
        {/* 头部 */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-gradient-to-r from-emerald-50/80 to-blue-50/70">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shadow-xs">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">我的报考条件（点进官网前先筛一遍）</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                只保存在你这台电脑本地，填完立刻自动标出「能报 / 待核对 / 不符合」，未填项默认不卡人。
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-white/80 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 表单主体 */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs">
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
                    onClick={() =>
                      setForm({ ...form, education: active ? '' : opt.value })
                    }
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

          {/* 2. 所学专业 */}
          <section className="space-y-2 pt-3 border-t border-slate-100">
            <div className="font-bold text-slate-900 text-sm">2. 所学专业（支持填 1～2 个，用顿号或逗号隔开）</div>
            <input
              value={majorsInput}
              onChange={(e) => setMajorsInput(e.target.value)}
              placeholder="例如：软件工程、或 会计学、财务管理、或 汉语言文学、或 临床医学"
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            />
            {parsedMajors.length > 0 ? (
              <div className="rounded-xl bg-emerald-50/80 border border-emerald-200 px-3.5 py-2 text-[11px] text-emerald-900 flex items-start gap-2">
                <Sparkles className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">防误杀大类自动关联：</span>
                  {expandedMajors.displayLabels.length > 0
                    ? `除了精确匹配「${parsedMajors.join(' / ')}」，还会自动帮你命中「${expandedMajors.displayLabels.join('、')}」以及所有“不限专业”岗位。`
                    : `已记录「${parsedMajors.join(' / ')}」及所有“不限专业”岗位；如该专业名称较冷门，建议把所属大类也用顿号并列填在后面（例如：某某工程、机械类）。`}
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-slate-500">
                填具体专业名即可（如“软件工程”），软件内置教育部专业目录，会自动帮你兼容“计算机类 / 工学 / 不限专业”。
              </p>
            )}
          </section>

          {/* 3. 出生年月 & 毕业状态 */}
          <section className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
            <div className="space-y-2">
              <div className="font-bold text-slate-900 text-sm flex items-center justify-between">
                <span>3. 出生年月（自动算周岁）</span>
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
                  {BIRTH_YEARS.map((y) => (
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
                自动对照 30/35/38/40 周岁上限，硕博学历会自动识别放宽年龄条款。
              </p>
            </div>

            <div className="space-y-2">
              <div className="font-bold text-slate-900 text-sm">4. 政治面貌</div>
              <div className="grid grid-cols-1 gap-1.5">
                {POL_OPTIONS.map((opt) => {
                  const active = form.politicalStatus === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        setForm({ ...form, politicalStatus: active ? '' : opt.value })
                      }
                      className={`text-left px-3 py-1.5 rounded-lg border font-medium transition cursor-pointer flex items-center justify-between ${
                        active
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {active && <Check className="w-3.5 h-3.5" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 5. 毕业状态 */}
          <section className="space-y-2 pt-3 border-t border-slate-100">
            <div className="font-bold text-slate-900 text-sm">5. 毕业身份（应对“限应届毕业生”岗位）</div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {GRAD_OPTIONS.map((opt) => {
                const active = form.gradStatus === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      setForm({ ...form, gradStatus: active ? '' : opt.value })
                    }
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
            {form.gradStatus === 'fresh_current' && (
              <div className="flex items-center gap-2 pt-1">
                <span className="text-slate-600">预计毕业年份：</span>
                {[2026, 2027, 2028].map((yr) => (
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
              <span>更多选填条件（工作年限 / 证书四六级 / 户籍 / 性别 / 排除词）</span>
              <span className="flex items-center gap-1 text-slate-500 font-normal">
                {showAdvanced ? '收起' : '展开选填（不填不卡人）'}
                {showAdvanced ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </span>
            </button>

            {showAdvanced && (
              <div className="mt-3 p-4 rounded-xl bg-slate-50/70 border border-slate-200 space-y-4">
                {/* 工作年限 + 户籍 + 性别 */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
                      <option value="">不填（不按经验过滤）</option>
                      <option value="0">0 年（暂无工作经历）</option>
                      <option value="1">1 年</option>
                      <option value="2">2 年</option>
                      <option value="3">3 年</option>
                      <option value="5">5 年及以上</option>
                    </select>
                  </div>

                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">户籍 / 生源地</label>
                    <select
                      value={form.hukouCity}
                      onChange={(e) => setForm({ ...form, hukouCity: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                    >
                      <option value="">不填（不按户籍过滤）</option>
                      <option value="山东">山东省内（通用）</option>
                      {SHANDONG_REGIONS.map((r) => (
                        <option key={r.city} value={r.city}>
                          山东 · {r.city}
                        </option>
                      ))}
                      <option value="省外">山东省外</option>
                    </select>
                  </div>

                  <div>
                    <label className="font-semibold text-slate-700 block mb-1">性别</label>
                    <select
                      value={form.gender}
                      onChange={(e) =>
                        setForm({ ...form, gender: e.target.value as '' | 'male' | 'female' })
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2"
                    >
                      <option value="">不填</option>
                      <option value="male">男</option>
                      <option value="female">女</option>
                    </select>
                  </div>
                </div>

                {/* 持有证书与外语 */}
                <div className="space-y-1.5">
                  <div className="font-semibold text-slate-700">
                    已持有的资格证书与英语等级（勾了才严格核对证书，全不勾则仅在卡片提醒）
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
                      placeholder="还有其他证书？输入后点右侧添加（如：心理咨询师、计算机二级）"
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

                {/* 不想看的排除词 */}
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
                      const active = excludeInput.includes(kw);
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
        </div>

        {/* 底部操作栏 */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {profile.enabled && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave(false)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 text-xs font-medium cursor-pointer"
              >
                暂停条件筛选
              </button>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleReset()}
              className="px-2.5 py-2 rounded-xl hover:bg-slate-200/70 text-slate-500 text-xs flex items-center gap-1 cursor-pointer"
              title="清空所有已填条件"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              清空重填
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs text-slate-600 hover:bg-slate-200/70 cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave(true)}
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Save className="w-4 h-4" />
              保存并立即筛一遍
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
