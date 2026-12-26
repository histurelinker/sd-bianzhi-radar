import * as cheerio from 'cheerio';
import { ExamSchedule } from '../../shared/types';
import { parseSafeExternalUrl } from '../security/net-guard';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

const WEEK_PAREN = '(?:\\s*[（(][^）)]{1,8}[）)])?';
const TIME_TAIL = '(?:\\s*(?:上午|下午|中午|晚上)?\\s*\\d{1,2}\\s*[:：时点]\\s*(?:\\d{1,2})?分?)?';
const FULL_DATE_ATOM = `(?:20(?:2\\d|3[0-5])\\s*[年.\\-/]\\s*\\d{1,2}\\s*[月.\\-/]\\s*\\d{1,2}\\s*[日号]?${WEEK_PAREN}${TIME_TAIL}|\\d{1,2}\\s*[月.\\-/]\\s*\\d{1,2}\\s*[日号]?${WEEK_PAREN}${TIME_TAIL})`;
const RIGHT_DATE_ATOM = `(?:${FULL_DATE_ATOM}|\\d{1,2}\\s*[日号]${WEEK_PAREN}${TIME_TAIL})`;
const DATE_RANGE_RE = new RegExp(`(${FULL_DATE_ATOM})\\s*(?:起?至|起到|到|—+|–+|-|－|~|～)\\s*(${RIGHT_DATE_ATOM})`);

interface SchedulePoint {
  year: number;
  month: number;
  day: number;
  text: string;
}

function parseDatePointWithRollover(
  snippet: string,
  defaultYear: number,
  pubMonth: number,
  defaultMonth: number | null,
  defaultEndTime: boolean,
  explicitYearOverride = false
): SchedulePoint | null {
  const clean = (snippet || '').replace(/[（(][^）)]{1,8}[）)]/g, ' ');
  // R2-A2：defaultMonth 为空时强制要求显式“月+日”（含年分隔或“月”字），绝不能被行首“2. ”/“40元”/“2026年度”里的裸数字提前截断！
  const fullMonthDayRe =
    /(?:(20(?:2\d|3[0-5]))\s*[年.\-/]\s*(\d{1,2})\s*[月.\-/]\s*(\d{1,2})\s*[日号]?|(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?|(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*[日号])\s*(?:(?:上午|下午|中午|晚上)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?分?)?/;
  const dayOnlyRe =
    /(\d{1,2})\s*[日号]\s*(?:(?:上午|下午|中午|晚上)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?分?)?/;

  let explicitYear: number | null = null;
  let mo: number | null = null;
  let d = 0;
  let hourStr: string | undefined;
  let minStr: string | undefined;
  let matchedSpan = '';

  const mf = clean.match(fullMonthDayRe);
  if (mf) {
    matchedSpan = mf[0];
    if (mf[1]) {
      explicitYear = Number(mf[1]);
      mo = Number(mf[2]);
      d = Number(mf[3]);
    } else if (mf[4]) {
      mo = Number(mf[4]);
      d = Number(mf[5]);
    } else {
      mo = Number(mf[6]);
      d = Number(mf[7]);
    }
    hourStr = mf[8];
    minStr = mf[9];
  } else if (defaultMonth !== null) {
    const md = clean.match(dayOnlyRe);
    if (!md) return null;
    matchedSpan = md[0];
    mo = defaultMonth;
    d = Number(md[1]);
    hourStr = md[2];
    minStr = md[3];
  } else {
    return null;
  }

  let y = explicitYear !== null ? explicitYear : defaultYear;
  if (!mo || mo < 1 || mo > 12 || d < 1 || d > 31) return null;

  // 11~12 月发文而节点无显式年份且落在 1~2 月 → 自动跨年至次年（如 2026-12-20 公告写 “1月16日笔试” -> 2027-01-16）
  if (explicitYear === null && !explicitYearOverride && pubMonth >= 11 && mo <= 2 && y === defaultYear) {
    y += 1;
  }

  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;

  if (hourStr !== undefined) {
    let hh = Number(hourStr);
    const mm = minStr !== undefined ? Number(minStr) : 0;
    if (/下午|晚上/.test(matchedSpan) && hh >= 1 && hh <= 11) hh += 12;
    if (hh === 24 && mm === 0) return { year: y, month: mo, day: d, text: `${y}-${pad2(mo)}-${pad2(d)} 24:00` };
    if (hh > 23) hh = 23;
    return {
      year: y,
      month: mo,
      day: d,
      text: `${y}-${pad2(mo)}-${pad2(d)} ${pad2(hh)}:${pad2(Math.min(59, mm))}`,
    };
  }
  return {
    year: y,
    month: mo,
    day: d,
    text: defaultEndTime ? `${y}-${pad2(mo)}-${pad2(d)} 17:00` : `${y}-${pad2(mo)}-${pad2(d)}`,
  };
}

function parseDateRangePair(
  snippet: string,
  pubYear: number,
  pubMonth: number,
  defaultEndTime: boolean
): { start: string | null; end: string | null } {
  const mRange = snippet.match(DATE_RANGE_RE);
  if (mRange) {
    const startPt = parseDatePointWithRollover(mRange[1], pubYear, pubMonth, null, false);
    if (startPt) {
      let endPt = parseDatePointWithRollover(mRange[2], startPt.year, pubMonth, startPt.month, defaultEndTime, true);
      if (endPt) {
        // 区间跨年（如 12月28日至1月3日）：终点月份小于起点月份则年份 +1
        if (endPt.year === startPt.year && endPt.month < startPt.month && startPt.month >= 10 && endPt.month <= 3) {
          endPt = {
            ...endPt,
            year: startPt.year + 1,
            text: `${startPt.year + 1}${endPt.text.slice(4)}`,
          };
        }
        return { start: startPt.text, end: endPt.text };
      }
      return { start: startPt.text, end: null };
    }
  }
  const single = parseDatePointWithRollover(snippet, pubYear, pubMonth, null, defaultEndTime);
  return { start: single?.text || null, end: single?.text || null };
}

/**
 * 从公告正文与 HTML 中结构化提取全考务节点（独立报名入口 URL/邮箱、缴费截止、打准考证、笔试/面试时间）
 * 严格标注 applyUrlSourcePage 提醒用户核对官网域名（B03）
 */
export function extractExamSchedule(
  lines: string[],
  html: string,
  sourcePageUrl: string,
  publishDateYmd: string
): ExamSchedule {
  const now = new Date();
  const pubYear = Number(publishDateYmd?.slice(0, 4)) || now.getFullYear();
  const pubMonth = Number(publishDateYmd?.slice(5, 7)) || (now.getMonth() + 1);
  const schedule: ExamSchedule = {
    applyUrlSourcePage: sourcePageUrl,
    extractedEvidence: {},
  };

  // 1. 提取独立报名网址（优先从含“报名入口/报名系统/网上报名/登录/网申”的 <a> 或正文 URL 提取）
  const applyAnchorRe = /(报名入口|报名系统|网上报名|网报系统|网申入口|招考系统|人才引进报名|点击报名|在线报名|报名网址)/;
  const candidateUrls: Array<{ url: string; score: number }> = [];

  if (html) {
    try {
      const $ = cheerio.load(html);
      $('a[href]').each((_, el) => {
        const href = ($(el).attr('href') || '').trim();
        const text = ($(el).text() || '').replace(/\s+/g, ' ').trim();
        const parentText = ($(el).parent().text() || '').slice(0, 120);
        if (!href || /\.(xlsx?|docx?|pdf|zip|rar|png|jpe?g)(\?|$)/i.test(href)) return;
        let abs = '';
        try {
          abs = new URL(href, sourcePageUrl).toString();
        } catch {
          return;
        }
        const safe = parseSafeExternalUrl(abs);
        if (!safe) return;
        // 排除公告原文自身
        if (abs === sourcePageUrl) return;
        if (applyAnchorRe.test(text) || applyAnchorRe.test(parentText)) {
          const score =
            applyAnchorRe.test(text) ? 10 : /(bm|baoming|zhaopin|zp|recruit|ks|exam|sydw)/i.test(abs) ? 8 : 5;
          candidateUrls.push({ url: abs, score });
        }
      });
    } catch {
      // ignore html parse err
    }
  }

  for (const line of lines) {
    if (/(报名网址|报名网站|报名入口|报名系统|登录|网申|简历投递)/.test(line)) {
      const urlMatch = line.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/);
      if (urlMatch) {
        const cleanedUrl = urlMatch[0].replace(/[）)。，；;,!！\]】]+$/, '');
        if (parseSafeExternalUrl(cleanedUrl) && cleanedUrl !== sourcePageUrl) {
          candidateUrls.push({ url: cleanedUrl, score: 9 });
        }
      }
    }
    if (!schedule.applyEmail && /(邮箱|邮件|投递|发送至|发至|报名邮箱)/.test(line)) {
      const em = line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if (em) {
        schedule.applyEmail = em[0];
        schedule.extractedEvidence!['applyEmail'] = line.slice(0, 120);
      }
    }
  }

  if (candidateUrls.length > 0) {
    candidateUrls.sort((a, b) => b.score - a.score);
    schedule.applyUrl = candidateUrls[0].url;
  }

  // 2. 提取缴费截止、准考证打印、笔试日期、面试日期（采用完整日期原子匹配，绝不用 split('-') 撕碎 ISO 日期）
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const joined = line.length <= 18 && i + 1 < lines.length ? `${line} ${lines[i + 1]}` : line;
    const clauses = joined.split(/[。；;]/);

    for (const clause of clauses) {
      const c = clause.trim();
      if (!c) continue;

      if (!schedule.payEndAt && /(网上缴费|缴费时间|缴费截止|缴纳.{0,4}费)/.test(c)) {
        const pair = parseDateRangePair(c, pubYear, pubMonth, true);
        const dt = pair.end || pair.start;
        if (dt) {
          schedule.payEndAt = dt;
          schedule.extractedEvidence!['payEndAt'] = c.slice(0, 120);
        }
      }

      if (!schedule.admitCardStartAt && /(打印准考证|准考证打印|下载打印.{0,6}准考证)/.test(c)) {
        const pair = parseDateRangePair(c, pubYear, pubMonth, true);
        if (pair.start) {
          schedule.admitCardStartAt = pair.start;
          if (pair.end && pair.end !== pair.start) {
            schedule.admitCardEndAt = pair.end;
          }
          schedule.extractedEvidence!['admitCard'] = c.slice(0, 120);
        }
      }

      if (!schedule.writtenExamAt && /(笔试时间|笔试日期|统一笔试|笔试定于|举行笔试)/.test(c)) {
        const pt = parseDatePointWithRollover(c, pubYear, pubMonth, null, false);
        if (pt) {
          schedule.writtenExamAt = pt.text;
          schedule.extractedEvidence!['writtenExamAt'] = c.slice(0, 120);
        }
      }

      if (!schedule.interviewAt && /(面试时间|面试日期|面试定于|举行面试)/.test(c)) {
        const pt = parseDatePointWithRollover(c, pubYear, pubMonth, null, false);
        if (pt) {
          schedule.interviewAt = pt.text;
          schedule.extractedEvidence!['interviewAt'] = c.slice(0, 120);
        }
      }
    }
  }

  return schedule;
}
