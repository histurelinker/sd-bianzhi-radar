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

/**
 * 判断时间字符串（ISO UTC / 本地时间 / 纯 YYYY-MM-DD）是否属于本机时区的“今日”
 */
export function isTimestampLocalToday(raw?: string | null, now: Date = new Date()): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s) return false;
  const today = formatDateYmd(now);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s === today;
  const ms = parseLocalDateTimeMs(s);
  if (ms === null) return s.startsWith(today);
  return formatDateYmd(new Date(ms)) === today;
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

function isValidCalendarDate(y: number, mo: number, d: number): boolean {
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return false;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const check = new Date(y, mo - 1, d);
  return check.getFullYear() === y && check.getMonth() === mo - 1 && check.getDate() === d;
}

/**
 * 统一解析本地/中国标准时间（兼容 YYYY-MM-DD、YYYY-MM-DD HH:mm[:ss]、24:00 及带 Z/±HH:MM 偏移的 ISO 串；拒绝 2026-02-30 等非法公历日）
 */
export function parseLocalDateTimeMs(
  raw?: string | null,
  defaultTime: { hour: number; minute: number; second?: number } = { hour: 23, minute: 59, second: 59 }
): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD
  const dOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dOnly) {
    const y = Number(dOnly[1]);
    const mo = Number(dOnly[2]);
    const d = Number(dOnly[3]);
    if (!isValidCalendarDate(y, mo, d)) return null;
    const dt = new Date(y, mo - 1, d, defaultTime.hour, defaultTime.minute, defaultTime.second ?? 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }

  // 带显式时区偏移的 ISO 8601（如 2026-12-20T09:00:00.000Z 或 +08:00）：校验公历日合法后保留时区偏移精确解析
  const isoTz = s.match(/^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/i);
  if (isoTz) {
    const y = Number(isoTz[1]);
    const mo = Number(isoTz[2]);
    const d = Number(isoTz[3]);
    if (!isValidCalendarDate(y, mo, d)) return null;
    const parsed = Date.parse(s);
    return Number.isNaN(parsed) ? null : parsed;
  }

  // 无时区本地日期时间：YYYY-MM-DD HH:mm[:ss] 或 YYYY-MM-DDTHH:mm[:ss]
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = Number(m[6] || 0);
    if (!isValidCalendarDate(y, mo, d)) return null;
    // 24:00 精确表达次日 00:00:00 边界（M06）
    if (hh === 24 && mm === 0 && ss === 0) {
      const dt = new Date(y, mo - 1, d + 1, 0, 0, 0, 0);
      return Number.isNaN(dt.getTime()) ? null : dt.getTime();
    }
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
    const dt = new Date(y, mo - 1, d, hh, mm, ss, 0);
    return Number.isNaN(dt.getTime()) ? null : dt.getTime();
  }

  const parsed = new Date(s).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * 兼容旧版无代码岗位指纹（用于星标岗位迁移/命中回退）
 */
export function buildLegacyPositionKey(pos: Partial<PositionRow>): string {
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

/**
 * 为岗位行生成跨重新解析稳定的业务指纹（优先采用官方岗位代码；无代码行完整纳入学历/专业/应届/性别/政治/年龄防兄弟岗碰撞）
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
  if (code) {
    return fnv1aHex(`code:${code}|${unit}|${postName}`);
  }
  const majorFull = String(pos.major || '')
    .trim()
    .replace(/\s+/g, '');
  const edu = String(pos.education || '')
    .trim()
    .replace(/\s+/g, '');
  const grad = String(pos.gradStatus || '')
    .trim()
    .replace(/\s+/g, '');
  const gender = String(pos.gender || '')
    .trim()
    .replace(/\s+/g, '');
  const pol = String(pos.political || '')
    .trim()
    .replace(/\s+/g, '');
  const age = String(pos.age || '')
    .trim()
    .replace(/\s+/g, '');
  const hasExtra = Boolean(grad || gender || pol || age || majorFull.length > 48 || edu.length > 20);
  if (!hasExtra) {
    return fnv1aHex(`row:${unit}|${postName}|${edu}|${majorFull}`);
  }
  return fnv1aHex(`row2:${unit}|${postName}|${edu}|${majorFull}|${grad}|${gender}|${pol}|${age}`);
}
