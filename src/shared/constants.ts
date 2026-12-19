import { AppSettings, ApplicationStage, EligibilityStatus, PositionRow } from './types';

function fnv1aHex(str: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0xdeadbeef;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xffff;
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/**
 * 统一解析/地市/搜索索引/清洗版本号（共享于主进程与渲染进程，消除硬编码魔法数）
 */
export const CURRENT_PARSER_VERSION = 5;
export const CURRENT_GEO_VERSION = 2;
export const CURRENT_SEARCH_INDEX_VERSION = 2;
export const CURRENT_CLEANUP_VERSION = 2;
export const DB_USER_VERSION = 2;

export const DEFAULT_SETTINGS: AppSettings = {
  favoriteCities: ['济南', '青岛'],
  bypassProxyForDomestic: true,
  concurrency: 12,
  autoCheckUpdateOnStart: true,
  autoCrawlIntervalHours: 4,
  notifyOnUrgentOrNew: true,
  minimizeToTrayOnClose: true,
  launchAtStartup: false,
  trayFirstHintShown: false,
  enableLocalOcr: true,
  maintainerMode: false,
  updateRepo: 'histurelinker/sd-bianzhi-radar',
  customMirrorBase: '',
  githubPublishToken: '',
  projectRoot: '',
  aiEnabled: false,
  aiBaseUrl: 'https://api.deepseek.com/v1',
  aiApiKey: '',
  aiModel: 'deepseek-chat',
  hasAiApiKey: false,
  hasGithubPublishToken: false,
  profileOnboardingDone: false,
  uiPreferences: {},
};

export function formatDateYmd(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const APPLICATION_STAGE_META: Record<
  ApplicationStage,
  { label: string; shortLabel: string; color: string; badgeClass: string; group: 'plan' | 'active' | 'done' }
> = {
  watching: {
    label: '关注中',
    shortLabel: '关注中',
    color: 'slate',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    group: 'plan',
  },
  preparing: {
    label: '备料拟报',
    shortLabel: '拟报',
    color: 'amber',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    group: 'plan',
  },
  applied_review: {
    label: '已报名待初审',
    shortLabel: '待初审',
    color: 'blue',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
    group: 'active',
  },
  wait_payment: {
    label: '初审通过待缴费',
    shortLabel: '待缴费',
    color: 'orange',
    badgeClass: 'bg-orange-50 text-orange-800 border-orange-300',
    group: 'active',
  },
  paid_exam: {
    label: '已缴费备考',
    shortLabel: '已缴费',
    color: 'emerald',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    group: 'active',
  },
  written_done: {
    label: '已参加笔试',
    shortLabel: '已笔试',
    color: 'indigo',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    group: 'active',
  },
  interview: {
    label: '进面 / 资格复审',
    shortLabel: '进面',
    color: 'purple',
    badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
    group: 'active',
  },
  rejected: {
    label: '初审未通过',
    shortLabel: '未过审',
    color: 'rose',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    group: 'done',
  },
  dropped: {
    label: '已放弃报考',
    shortLabel: '已放弃',
    color: 'gray',
    badgeClass: 'bg-slate-100 text-slate-500 border-slate-200',
    group: 'done',
  },
};

export const ELIGIBILITY_META: Record<
  EligibilityStatus,
  { label: string; badgeText: string; badgeClass: string; desc: string }
> = {
  confirmed_eligible: {
    label: '高度匹配',
    badgeText: '高度匹配',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    desc: '核心学历、专业、年龄、职称等硬门槛均明确符合',
  },
  likely_eligible_check: {
    label: '可能符合 · 需自查',
    badgeText: '可能符合·需自查',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    desc: '核心条件已通过，个别小条件（如四六级/户籍/择业期口径）建议点开核对一下',
  },
  needs_manual_review: {
    label: '信息未完整 · 需核原文',
    badgeText: '建议核对原文',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
    desc: '岗位表暂未拆全或专业列为空白，请点开官方原文确认',
  },
  low_fit: {
    label: '方向不太匹配',
    badgeText: '方向偏低',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
    desc: '偏向特定定向身份、高层领军或基础后勤类岗位',
  },
  ineligible: {
    label: '条件不符合',
    badgeText: '条件不符',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    desc: '存在明确的学历、专业、年龄、职称或必备证书硬冲突',
  },
  unset: {
    label: '未填个人条件',
    badgeText: '未筛选',
    badgeClass: 'bg-slate-100 text-slate-500 border-slate-200',
    desc: '填写学历与专业后自动筛选可报岗位',
  },
};

/**
 * 统一解析本地/中国标准时间（兼容 YYYY-MM-DD、YYYY-MM-DD HH:mm、YYYY-MM-DD HH:mm:ss 及 ISO 串，绝不产生 NaN）
 */
export function parseLocalDateTimeMs(raw?: string | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(y, m - 1, d, 23, 59, 59, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }

  // YYYY-MM-DD HH:mm[:ss] 或带 T
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = Number(m[6] || 0);
    // 24:00 精确表达次日 00:00:00 边界（M06）
    if (hh === 24 && mm === 0 && ss === 0) {
      const dt = new Date(y, mo - 1, d + 1, 0, 0, 0, 0);
      return Number.isNaN(dt.getTime()) ? null : dt.getTime();
    }
    const dt = new Date(y, mo - 1, d, hh, mm, ss, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }

  const parsed = new Date(s).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * 为岗位行生成跨重新解析稳定的业务指纹（优先采用官方岗位代码，辅以单位/岗位/专业/来源，避免 rowIndex 漂移，H10）
 */
export function buildPositionKey(pos: Partial<PositionRow>): string {
  const code = String(pos.positionCode || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  const unit = String(pos.unit || '')
    .trim()
    .replace(/\s+/g, '');
  const postName = String(pos.postName || '')
    .trim()
    .replace(/\s+/g, '');
  const majorHead = String(pos.major || '')
    .trim()
    .replace(/\s+/g, '')
    .slice(0, 48);
  const edu = String(pos.education || '')
    .trim()
    .replace(/\s+/g, '')
    .slice(0, 20);
  const base = code ? `code:${code}|${unit}|${postName}` : `row:${unit}|${postName}|${edu}|${majorHead}`;
  return fnv1aHex(base);
}
