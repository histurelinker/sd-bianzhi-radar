import {
  ApplicationStage,
  CalendarEventItem,
  EligibilityStatus,
  EmploymentCategory,
  RegistrationStatus,
} from '@shared/types';

export interface SemanticTone {
  label: string;
  shortLabel?: string;
  dotClass: string;
  pillClass: string;
  textClass: string;
}

const NEUTRAL_TONE: SemanticTone = {
  label: '其他',
  shortLabel: '其他',
  dotClass: 'bg-slate-400',
  pillClass: 'bg-slate-100/90 text-slate-700 border-slate-200/90',
  textClass: 'text-slate-600',
};

/**
 * 报名状态视觉真源（静态字面量，100% 由 Tailwind v4 编入，杜绝动态拼接裁剪）
 */
export const STATUS_TONE: Record<RegistrationStatus, SemanticTone> = {
  urgent: {
    label: '即将截止',
    shortLabel: '急报',
    dotClass: 'bg-rose-600',
    pillClass: 'bg-rose-50 text-rose-700 border-rose-200/90',
    textClass: 'text-rose-700',
  },
  open: {
    label: '正在报名',
    shortLabel: '在报',
    dotClass: 'bg-emerald-600',
    pillClass: 'bg-emerald-50 text-emerald-700 border-emerald-200/90',
    textClass: 'text-emerald-700',
  },
  upcoming: {
    label: '即将开报',
    shortLabel: '待开报',
    dotClass: 'bg-blue-600',
    pillClass: 'bg-blue-50 text-blue-700 border-blue-200/90',
    textClass: 'text-blue-700',
  },
  rolling: {
    label: '长期有效',
    shortLabel: '长期',
    dotClass: 'bg-amber-500',
    pillClass: 'bg-amber-50 text-amber-800 border-amber-200/90',
    textClass: 'text-amber-700',
  },
  needs_verify: {
    label: '时间待核',
    shortLabel: '待核时间',
    dotClass: 'bg-orange-500',
    pillClass: 'bg-orange-50 text-orange-800 border-orange-200/90',
    textClass: 'text-orange-700',
  },
  expired: {
    label: '已截止',
    shortLabel: '已截止',
    dotClass: 'bg-slate-400',
    pillClass: 'bg-slate-100 text-slate-600 border-slate-200/90',
    textClass: 'text-slate-500',
  },
};

/**
 * 7 类编制性质视觉真源（全面收敛为低饱和柔和微色）
 */
export const CATEGORY_TONE: Record<EmploymentCategory, SemanticTone> = {
  civil_servant: {
    label: '公务员 / 选调',
    shortLabel: '公务员',
    dotClass: 'bg-red-600',
    pillClass: 'bg-red-50/90 text-red-700 border-red-200/80',
    textClass: 'text-red-700',
  },
  public_official: {
    label: '正式事业编',
    shortLabel: '事业编',
    dotClass: 'bg-blue-600',
    pillClass: 'bg-blue-50/90 text-blue-700 border-blue-200/80',
    textClass: 'text-blue-700',
  },
  control_quota: {
    label: '控制总量备案制',
    shortLabel: '备案制',
    dotClass: 'bg-teal-600',
    pillClass: 'bg-teal-50/90 text-teal-700 border-teal-200/80',
    textClass: 'text-teal-700',
  },
  talent_intro: {
    label: '人才引进',
    shortLabel: '人才引进',
    dotClass: 'bg-violet-600',
    pillClass: 'bg-violet-50/90 text-violet-700 border-violet-200/80',
    textClass: 'text-violet-700',
  },
  soe_direct: {
    label: '央国企直签',
    shortLabel: '央国企',
    dotClass: 'bg-amber-600',
    pillClass: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
    textClass: 'text-amber-800',
  },
  grassroots: {
    label: '基层专项',
    shortLabel: '基层专项',
    dotClass: 'bg-green-600',
    pillClass: 'bg-green-50/90 text-green-700 border-green-200/80',
    textClass: 'text-green-700',
  },
  contract_dispatch: {
    label: '编外 / 劳务派遣',
    shortLabel: '编外派遣',
    dotClass: 'bg-slate-500',
    pillClass: 'bg-slate-100 text-slate-600 border-slate-200/90',
    textClass: 'text-slate-600',
  },
};

/**
 * B07 资格确定性视觉真源（严禁把 likely_eligible_check 混淆为确定可报）
 */
export const ELIGIBILITY_TONE: Record<EligibilityStatus, SemanticTone> = {
  confirmed_eligible: {
    label: '高度匹配',
    shortLabel: '高度匹配',
    dotClass: 'bg-emerald-600',
    pillClass: 'bg-emerald-50 text-emerald-800 border-emerald-200/90',
    textClass: 'text-emerald-700',
  },
  likely_eligible_check: {
    label: '可能符合 · 需自查',
    shortLabel: '需自查',
    dotClass: 'bg-amber-500',
    pillClass: 'bg-amber-50 text-amber-800 border-amber-200/90',
    textClass: 'text-amber-800',
  },
  needs_manual_review: {
    label: '信息未完整 · 核原文',
    shortLabel: '核原文',
    dotClass: 'bg-sky-500',
    pillClass: 'bg-sky-50 text-sky-800 border-sky-200/90',
    textClass: 'text-sky-700',
  },
  low_fit: {
    label: '方向偏低',
    shortLabel: '方向偏低',
    dotClass: 'bg-slate-400',
    pillClass: 'bg-slate-100 text-slate-600 border-slate-200/90',
    textClass: 'text-slate-600',
  },
  ineligible: {
    label: '条件不符',
    shortLabel: '条件不符',
    dotClass: 'bg-rose-500',
    pillClass: 'bg-rose-50 text-rose-700 border-rose-200/90',
    textClass: 'text-rose-700',
  },
  unset: {
    label: '未设条件',
    shortLabel: '未筛选',
    dotClass: 'bg-slate-300',
    pillClass: 'bg-slate-100 text-slate-600 border-slate-200/90',
    textClass: 'text-slate-500',
  },
};

/**
 * 报考进度 9 阶段视觉真源
 */
export const STAGE_TONE: Record<ApplicationStage, SemanticTone> = {
  watching: {
    label: '关注中',
    shortLabel: '关注中',
    dotClass: 'bg-slate-500',
    pillClass: 'bg-slate-100 text-slate-700 border-slate-200',
    textClass: 'text-slate-700',
  },
  preparing: {
    label: '备料拟报',
    shortLabel: '拟报',
    dotClass: 'bg-amber-500',
    pillClass: 'bg-amber-50 text-amber-800 border-amber-200',
    textClass: 'text-amber-800',
  },
  applied_review: {
    label: '已报名待初审',
    shortLabel: '待初审',
    dotClass: 'bg-blue-600',
    pillClass: 'bg-blue-50 text-blue-700 border-blue-200',
    textClass: 'text-blue-700',
  },
  wait_payment: {
    label: '初审通过待缴费',
    shortLabel: '待缴费',
    dotClass: 'bg-orange-500',
    pillClass: 'bg-orange-50 text-orange-800 border-orange-300',
    textClass: 'text-orange-800',
  },
  paid_exam: {
    label: '已缴费备考',
    shortLabel: '已缴费',
    dotClass: 'bg-emerald-600',
    pillClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    textClass: 'text-emerald-700',
  },
  written_done: {
    label: '已参加笔试',
    shortLabel: '已笔试',
    dotClass: 'bg-indigo-600',
    pillClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    textClass: 'text-indigo-700',
  },
  interview: {
    label: '进面 / 资格复审',
    shortLabel: '进面',
    dotClass: 'bg-purple-600',
    pillClass: 'bg-purple-50 text-purple-700 border-purple-200',
    textClass: 'text-purple-700',
  },
  rejected: {
    label: '初审未通过',
    shortLabel: '未过审',
    dotClass: 'bg-rose-600',
    pillClass: 'bg-rose-50 text-rose-700 border-rose-200',
    textClass: 'text-rose-700',
  },
  dropped: {
    label: '已放弃报考',
    shortLabel: '已放弃',
    dotClass: 'bg-slate-400',
    pillClass: 'bg-slate-100 text-slate-600 border-slate-200',
    textClass: 'text-slate-600',
  },
};

/**
 * 考务日历 5 类事件视觉真源
 */
export const CALENDAR_EVENT_TONE: Record<CalendarEventItem['eventType'], SemanticTone> = {
  reg_end: {
    label: '报名截止',
    dotClass: 'bg-rose-600',
    pillClass: 'bg-rose-50 text-rose-800 border-rose-200/90',
    textClass: 'text-rose-700',
  },
  pay_end: {
    label: '缴费截止',
    dotClass: 'bg-amber-500',
    pillClass: 'bg-amber-50 text-amber-800 border-amber-200/90',
    textClass: 'text-amber-800',
  },
  admit_card: {
    label: '打印准考证',
    dotClass: 'bg-indigo-600',
    pillClass: 'bg-indigo-50 text-indigo-800 border-indigo-200/90',
    textClass: 'text-indigo-700',
  },
  written_exam: {
    label: '笔试日期',
    dotClass: 'bg-blue-600',
    pillClass: 'bg-blue-50 text-blue-800 border-blue-200/90',
    textClass: 'text-blue-700',
  },
  interview: {
    label: '面试日期',
    dotClass: 'bg-purple-600',
    pillClass: 'bg-purple-50 text-purple-800 border-purple-200/90',
    textClass: 'text-purple-700',
  },
};

export function getStatusTone(status?: string): SemanticTone {
  return (status && STATUS_TONE[status as RegistrationStatus]) || NEUTRAL_TONE;
}

export function getCategoryTone(category?: string): SemanticTone {
  return (category && CATEGORY_TONE[category as EmploymentCategory]) || NEUTRAL_TONE;
}

export function getEligibilityTone(status?: string): SemanticTone {
  return (status && ELIGIBILITY_TONE[status as EligibilityStatus]) || ELIGIBILITY_TONE.unset;
}

export function getStageTone(stage?: string | null): SemanticTone | null {
  if (!stage) return null;
  return STAGE_TONE[stage as ApplicationStage] || NEUTRAL_TONE;
}
