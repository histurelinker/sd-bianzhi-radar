import { HolidayCalendarData } from '../../shared/types';

// 2025-2027 中国法定节假日与调休补班内置兜底表（支持通过 rules-bundle.json 热更新覆盖）
// 2027 年严格按国务院办公厅官方放假通知录入（春节 2 月 5–13 日，1 月 31 日、2 月 14 日上班）
const BUILTIN_HOLIDAYS: string[] = [
  // 2025
  '2025-01-01',
  '2025-01-28', '2025-01-29', '2025-01-30', '2025-01-31', '2025-02-01', '2025-02-02', '2025-02-03', '2025-02-04',
  '2025-04-04', '2025-04-05', '2025-04-06',
  '2025-05-01', '2025-05-02', '2025-05-03', '2025-05-04', '2025-05-05',
  '2025-05-31', '2025-06-01', '2025-06-02',
  '2025-10-01', '2025-10-02', '2025-10-03', '2025-10-04', '2025-10-05', '2025-10-06', '2025-10-07', '2025-10-08',
  // 2026
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07',
  // 2027（国务院办公厅 2027 年部分节假日安排：元旦 1.1-1.3；春节 2.5-2.13；清明 4.3-4.5；劳动节 5.1-5.5；端午 6.9-6.11；中秋 9.15-9.17；国庆 10.1-10.7）
  '2027-01-01', '2027-01-02', '2027-01-03',
  '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
  '2027-04-03', '2027-04-04', '2027-04-05',
  '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
  '2027-06-09', '2027-06-10', '2027-06-11',
  '2027-09-15', '2027-09-16', '2027-09-17',
  '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05', '2027-10-06', '2027-10-07',
];

const BUILTIN_WORKDAY_OVERRIDES: string[] = [
  // 2025
  '2025-01-26', '2025-02-08', '2025-04-27', '2025-09-28', '2025-10-11',
  // 2026
  '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10',
  // 2027（春节 1.31/2.14，劳动节 4.24/5.8，国庆 9.26/10.9）
  '2027-01-31', '2027-02-14', '2027-04-24', '2027-05-08', '2027-09-26', '2027-10-09',
];

let activeHolidays = new Set<string>(BUILTIN_HOLIDAYS);
let activeWorkdayOverrides = new Set<string>(BUILTIN_WORKDAY_OVERRIDES);

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 合并来自 rules-bundle.json 的热更新节假日与补班表（与内置兜底取并集，防止缺失旧年份）
 */
export function applyHolidayCalendarOverride(calendar?: HolidayCalendarData | null): void {
  activeHolidays = new Set<string>(BUILTIN_HOLIDAYS);
  activeWorkdayOverrides = new Set<string>(BUILTIN_WORKDAY_OVERRIDES);
  if (!calendar) return;
  if (Array.isArray(calendar.holidays)) {
    for (const d of calendar.holidays) {
      if (typeof d === 'string' && YMD_RE.test(d)) {
        activeHolidays.add(d);
        activeWorkdayOverrides.delete(d);
      }
    }
  }
  if (Array.isArray(calendar.workdays)) {
    for (const d of calendar.workdays) {
      if (typeof d === 'string' && YMD_RE.test(d)) {
        activeWorkdayOverrides.add(d);
        activeHolidays.delete(d);
      }
    }
  }
}

export function getBuiltinHolidayCalendar(): HolidayCalendarData {
  return {
    version: '2027.official',
    holidays: [...BUILTIN_HOLIDAYS],
    workdays: [...BUILTIN_WORKDAY_OVERRIDES],
  };
}

export function formatDateYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isChineseWorkday(d: Date): boolean {
  const key = formatDateYmd(d);
  if (activeWorkdayOverrides.has(key)) return true;
  if (activeHolidays.has(key)) return false;
  const dow = d.getDay();
  return dow !== 0 && dow !== 6;
}

/**
 * 从发布日期起算第 N 个工作日（按政务常规口径：自发布之日起 N 个工作日内，截止当日 17:00）
 */
export function addChineseWorkdays(startDateYmd: string, workdays: number): Date {
  const parts = startDateYmd.split('-').map(Number);
  const d = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1, 17, 0, 0);
  let remaining = Math.max(1, workdays);
  while (remaining > 0) {
    d.setDate(d.getDate() + 1);
    if (isChineseWorkday(d)) {
      remaining -= 1;
    }
  }
  d.setHours(17, 0, 0, 0);
  return d;
}
