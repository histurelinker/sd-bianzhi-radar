import * as cheerio from 'cheerio';
import { ExamSchedule } from '../../shared/types';
import { parseSafeExternalUrl } from '../security/net-guard';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseSingleDateTimeFromSnippet(
  snippet: string,
  defaultYear: number,
  defaultEndTime = false
): string | null {
  const clean = (snippet || '').replace(/[（(][^）)]{1,8}[）)]/g, ' ');
  // 若是区间（如缴费/打印准考证起止），取起止端点
  const m = clean.match(
    /(?:(20(?:2\d|3[0-5]))\s*[年.\-/]\s*)?(\d{1,2})\s*[月.\-/]\s*(\d{1,2})\s*[日号]?\s*(?:(?:上午|下午)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?分?)?/
  );
  if (!m) return null;
  const y = m[1] ? Number(m[1]) : defaultYear;
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;

  if (m[4] !== undefined) {
    let hh = Number(m[4]);
    const mm = m[5] !== undefined ? Number(m[5]) : 0;
    if (/下午/.test(clean) && hh >= 1 && hh <= 11) hh += 12;
    if (hh === 24 && mm === 0) return `${y}-${pad2(mo)}-${pad2(d)} 24:00`;
    if (hh > 23) hh = 23;
    return `${y}-${pad2(mo)}-${pad2(d)} ${pad2(hh)}:${pad2(Math.min(59, mm))}`;
  }
  return defaultEndTime ? `${y}-${pad2(mo)}-${pad2(d)} 17:00` : `${y}-${pad2(mo)}-${pad2(d)}`;
}

function parseEndOfRange(snippet: string, defaultYear: number): string | null {
  const parts = snippet.split(/(?:至|到|—+|–+|-|－|~|～)/);
  if (parts.length >= 2) {
    const start = parseSingleDateTimeFromSnippet(parts[0], defaultYear, false);
    const startYear = start ? Number(start.slice(0, 4)) : defaultYear;
    const end = parseSingleDateTimeFromSnippet(parts[parts.length - 1], startYear, true);
    if (end) return end;
  }
  return parseSingleDateTimeFromSnippet(snippet, defaultYear, true);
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
  const pubYear = Number(publishDateYmd?.slice(0, 4)) || new Date().getFullYear();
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

  // 2. 提取缴费截止、准考证打印、笔试日期、面试日期
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const joined = line.length <= 18 && i + 1 < lines.length ? `${line} ${lines[i + 1]}` : line;
    const clauses = joined.split(/[。；;]/);

    for (const clause of clauses) {
      const c = clause.trim();
      if (!c) continue;

      if (!schedule.payEndAt && /(网上缴费|缴费时间|缴费截止|缴纳.{0,4}费)/.test(c)) {
        const dt = parseEndOfRange(c, pubYear);
        if (dt) {
          schedule.payEndAt = dt;
          schedule.extractedEvidence!['payEndAt'] = c.slice(0, 120);
        }
      }

      if (!schedule.admitCardStartAt && /(打印准考证|准考证打印|下载打印.{0,6}准考证)/.test(c)) {
        const parts = c.split(/(?:至|到|—+|–+|-|－|~|～)/);
        const startDt = parseSingleDateTimeFromSnippet(parts[0], pubYear, false);
        if (startDt) {
          schedule.admitCardStartAt = startDt;
          if (parts.length >= 2) {
            const endDt = parseSingleDateTimeFromSnippet(parts[parts.length - 1], Number(startDt.slice(0, 4)), true);
            if (endDt) schedule.admitCardEndAt = endDt;
          }
          schedule.extractedEvidence!['admitCard'] = c.slice(0, 120);
        }
      }

      if (!schedule.writtenExamAt && /(笔试时间|笔试日期|统一笔试|笔试定于|举行笔试)/.test(c)) {
        const dt = parseSingleDateTimeFromSnippet(c, pubYear, false);
        if (dt) {
          schedule.writtenExamAt = dt;
          schedule.extractedEvidence!['writtenExamAt'] = c.slice(0, 120);
        }
      }

      if (!schedule.interviewAt && /(面试时间|面试日期|面试定于|举行面试)/.test(c)) {
        const dt = parseSingleDateTimeFromSnippet(c, pubYear, false);
        if (dt) {
          schedule.interviewAt = dt;
          schedule.extractedEvidence!['interviewAt'] = c.slice(0, 120);
        }
      }
    }
  }

  return schedule;
}
