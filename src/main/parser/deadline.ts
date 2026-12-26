import * as cheerio from 'cheerio';
import { parseLocalDateTimeMs } from '../../shared/constants';
import { RegistrationStatus } from '../../shared/types';
import { addChineseWorkdays, formatDateYmd } from './holidays';

export interface DeadlineParseResult {
  regStartAt: string | null;
  regEndAt: string | null;
  regRawText: string;
  isRolling: boolean;
  status: RegistrationStatus;
}

export function htmlToStructuredLines(html: string): string[] {
  let targetHtml = html;
  if (/<body[\s>]/i.test(html)) {
    try {
      const $ = cheerio.load(html);
      $(
        'script, style, header, nav, footer, aside, .header, .nav, .navbar, .footer, .sidebar, .side, .breadcrumb, .menu, #header, #footer, #nav'
      ).remove();
      const mainSelectors = [
        '.TRS_Editor',
        '#zoom',
        '.article-content',
        '.art-content',
        '.offcn_shocont',
        '.zg_main_left',
        '.v_news_content',
        '.news_con',
        '.content-body',
        'article',
      ];
      for (const sel of mainSelectors) {
        const found = $(sel).first();
        if (found.length && found.text().trim().length >= 80) {
          targetHtml = found.html() || targetHtml;
          break;
        }
      }
      if (targetHtml === html) {
        targetHtml = $('body').html() || html;
      }
    } catch {
      // fall back to regex strip
    }
  }

  let s = targetHtml
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  s = s.replace(/<\/?(?:p|div|br|tr|li|h[1-6]|section|article|blockquote|dd|dt)[^>]*>/gi, '\n');
  s = s.replace(/<\/?(?:td|th)[^>]*>/gi, ' ');
  s = s.replace(/<[^>]+>/g, '');
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/&ndash;|&#8211;/gi, '–')
    .replace(/&ldquo;|&rdquo;/gi, '"')
    .replace(/&lsquo;|&rsquo;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

  return s
    .split('\n')
    .map((line) => line.replace(/[ \t\u3000]+/g, ' ').trim())
    .filter((line) => line.length > 0);
}

const BLACKLIST_CONTEXT_RE =
  /(年龄.{0,10}计算|工作年限.{0,10}计算|任职.{0,10}计算|毕业证.{0,10}取得|学位证.{0,10}取得|资格初审时间|初审时间|查询初审|网上缴费|缴费时间|笔试时间|打印准考证|准考证打印|面试时间|公示期|公示时间|体检时间|报到时间|入职时间)/;

const ENROLL_ANCHOR_RE =
  /(报名时间|网上报名|报名起止|报名日期|报名截止|报名有效期|有效期限|投递时间|简历投递|接收简历|投递截止|网申时间|网申截止|现场报名|报名方式|报名安排|延长.{0,6}报名|报名.{0,4}延长|报名期限)/;

const ROLLING_RE =
  /(长期有效|常年招聘|常年有效|全年招聘|全年受理|招满即止|招满为止|额满即止|额满为止|随到随招|长期接受报名|长期接收简历|直至岗位招满)/;

interface ParsedDatePoint {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  hasExplicitTime: boolean;
}

function toIsoLocal(p: ParsedDatePoint): string {
  const y = p.year;
  const m = String(p.month).padStart(2, '0');
  const d = String(p.day).padStart(2, '0');
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}`;
}

function parseChineseSmallInt(raw: string): number | null {
  const s = (raw || '').trim();
  if (/^\d{1,2}$/.test(s)) return Number(s);
  const map: Record<string, number> = {
    一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  };
  if (map[s] !== undefined) return map[s];
  const m1 = s.match(/^十([一二三四五六七八九])$/);
  if (m1) return 10 + map[m1[1]];
  const m2 = s.match(/^([二三四五])十([一二三四五六七八九])?$/);
  if (m2) return map[m2[1]] * 10 + (m2[2] ? map[m2[2]] : 0);
  return null;
}

function parseDatePoint(
  str: string,
  defaultYear: number,
  defaultMonth: number | null,
  isEnd: boolean
): ParsedDatePoint | null {
  // 允许日期与时刻之间穿插星期括号，如 “2026年12月18日（周五）17:00”
  const cleaned = str.replace(/[（(][^）)]{1,8}[）)]/g, ' ');
  const mFull = cleaned.match(
    /(?:(20(?:1[5-9]|2\d|3[0-5]))\s*[年.\-/]\s*)?(?:(\d{1,2})\s*[月.\-/]\s*)?(\d{1,2})\s*[日号]?\s*(?:(?:上午|下午|中午|晚上)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?分?)?/
  );
  if (!mFull) return null;

  let year = mFull[1] ? Number(mFull[1]) : defaultYear;
  let month = mFull[2] ? Number(mFull[2]) : defaultMonth;
  let day = Number(mFull[3]);
  if (!month || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const checkDate = new Date(year, month - 1, day);
  if (
    checkDate.getFullYear() !== year ||
    checkDate.getMonth() !== month - 1 ||
    checkDate.getDate() !== day
  ) {
    return null;
  }

  let hour = isEnd ? 23 : 9;
  let minute = isEnd ? 59 : 0;
  let hasExplicitTime = false;
  if (mFull[4] !== undefined) {
    hour = Number(mFull[4]);
    minute = mFull[5] !== undefined ? Number(mFull[5]) : 0;
    if (/下午|晚上/.test(cleaned) && hour >= 1 && hour <= 11) {
      hour += 12;
    }
    // M06：24:00 精确表达当天结束（保留 24:00 让 parseLocalDateTimeMs 按次日 00:00 精确计算）
    if (hour === 24 && minute === 0) {
      return { year, month, day, hour: 24, minute: 0, hasExplicitTime: true };
    }
    if (hour > 23) {
      hour = 23;
      minute = 59;
    }
    if (minute > 59) minute = 59;
    hasExplicitTime = true;
  }

  return { year, month, day, hour, minute, hasExplicitTime };
}

/**
 * 根据起止时间与当前系统时间计算实时状态（统一用 parseLocalDateTimeMs 兼容 YYYY-MM-DD、带秒与 24:00）
 */
export function computeRegistrationStatus(
  regStartAt: string | null,
  regEndAt: string | null,
  isRolling: boolean,
  now: Date = new Date()
): RegistrationStatus {
  const endMs = parseLocalDateTimeMs(regEndAt);
  const startMs = parseLocalDateTimeMs(regStartAt);

  if (endMs !== null) {
    const diffMs = endMs - now.getTime();
    if (diffMs < 0) return 'expired';
    if (startMs !== null && startMs > now.getTime()) {
      return 'upcoming';
    }
    if (diffMs <= 48 * 3600 * 1000) return 'urgent';
    return 'open';
  }
  if (isRolling) return 'rolling';
  if (startMs !== null && startMs > now.getTime()) {
    return 'upcoming';
  }
  return 'needs_verify';
}

/**
 * 从结构化公告正文中精准提取报名起止时间（补齐 P0-5 全部 6 大语法盲区与 M06 长期+硬截止共存）
 */
export function extractRegistrationDeadline(
  lines: string[],
  publishDateYmd: string,
  now: Date = new Date()
): DeadlineParseResult {
  const pubYear = Number(publishDateYmd?.slice(0, 4)) || now.getFullYear();
  const pubMonth = Number(publishDateYmd?.slice(5, 7)) || (now.getMonth() + 1);
  const fullText = lines.join('\n');

  const mergedLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    if (cur.length <= 22 && ENROLL_ANCHOR_RE.test(cur) && i + 1 < lines.length) {
      mergedLines.push(`${cur} ${lines[i + 1]}`);
      i += 1;
    } else {
      mergedLines.push(cur);
    }
  }

  const candidateSegments: string[] = [];
  for (let i = 0; i < mergedLines.length; i++) {
    const line = mergedLines[i];
    if (ENROLL_ANCHOR_RE.test(line)) {
      const clauses = line.split(/[。；;]/);
      for (const c of clauses) {
        if (!c.trim()) continue;
        if (BLACKLIST_CONTEXT_RE.test(c) && !ENROLL_ANCHOR_RE.test(c)) continue;
        candidateSegments.push(c.trim());
      }
      if (i + 1 < mergedLines.length && !BLACKLIST_CONTEXT_RE.test(mergedLines[i + 1])) {
        candidateSegments.push(mergedLines[i + 1].slice(0, 180));
      }
    }
  }

  const WEEK_PAREN = '(?:\\s*[（(][^）)]{1,6}[）)])?';
  const TIME_TAIL = '(?:\\s*(?:上午|下午|中午|晚上)?\\s*\\d{1,2}\\s*[:：时点]\\s*(?:\\d{1,2})?分?)?';
  const FULL_DATE_ATOM = `(?:20(?:1[5-9]|2\\d|3[0-5])\\s*[年.\\-/]\\s*\\d{1,2}\\s*[月.\\-/]\\s*\\d{1,2}\\s*[日号]?${WEEK_PAREN}${TIME_TAIL}|\\d{1,2}\\s*[月.\\-/]\\s*\\d{1,2}\\s*[日号]?${WEEK_PAREN}${TIME_TAIL})`;
  // 右端允许裸“18日”无钟点（修复 “2026年12月10日至18日” 失败 P0-5）
  const RIGHT_DATE_ATOM = `(?:${FULL_DATE_ATOM}|\\d{1,2}\\s*[日号]${WEEK_PAREN}${TIME_TAIL})`;

  const RANGE_RE = new RegExp(`(${FULL_DATE_ATOM})\\s*(?:起?至|起到|到|—+|–+|-|－|~|～)\\s*(${RIGHT_DATE_ATOM})`);
  // 补齐 有效期至/有效期限至/报名至/截止日期，移除裸“于”避免误杀开报时间，改为“于...前/止/截止”
  const UNTIL_RE = new RegExp(
    `(?:自[^，。；\\n]{0,18}?起至|即日起至|截止时间[为：:]?|截止日期[为：:]?|有效期限?至|报名至|截至|延长至|截止至|不晚于)\\s*(${FULL_DATE_ATOM})(?:\\s*(?:止|前|结束))?`
  );
  const BEFORE_END_RE = new RegExp(
    `于\\s*(${FULL_DATE_ATOM})\\s*(?:前|止|截止)`
  );
  // 支持阿拉伯数字与中文数字工作日（如“五个工作日内”“十五个工作日内”）
  const WORKDAY_RE =
    /(?:自(?:本)?(?:公告|简章)?发布之日起|即日起)[^，。；\n]{0,10}?(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*个?(工作日|自然日|天|日)内?/;

  const hasRollingText = Boolean(
    candidateSegments.find((s) => ROLLING_RE.test(s)) || lines.find((l) => ROLLING_RE.test(l))
  );

  const applyCrossYearIfNeeded = (pt: ParsedDatePoint, rawSegment: string): ParsedDatePoint => {
    // 发文在 11~12 月且单截止日未写年份、落在 1~2 月 -> 年份 +1（P0-5）
    if (!/20(?:1[5-9]|2\d|3[0-5])/.test(rawSegment) && pubMonth >= 11 && pt.month <= 2 && pt.year === pubYear) {
      return { ...pt, year: pubYear + 1 };
    }
    return pt;
  };

  const tryExtractFromSegment = (seg: string): DeadlineParseResult | null => {
    if (BLACKLIST_CONTEXT_RE.test(seg) && !ENROLL_ANCHOR_RE.test(seg)) return null;
    const isRollingHere = ROLLING_RE.test(seg) || hasRollingText;

    // 模式 1：明确起止区间（同样支持跨年 11~12 月发文 → 次年 1~2 月开报）
    const mRange = seg.match(RANGE_RE);
    if (mRange) {
      const parsedStart = parseDatePoint(mRange[1], pubYear, null, false);
      if (parsedStart) {
        const startPt = applyCrossYearIfNeeded(parsedStart, mRange[1]);
        let endPt = parseDatePoint(mRange[2], startPt.year, startPt.month, true);
        if (endPt) {
          if (endPt.year === startPt.year && endPt.month < startPt.month && startPt.month >= 10 && endPt.month <= 3) {
            endPt = { ...endPt, year: startPt.year + 1 };
          }
          const regStartAt = toIsoLocal(startPt);
          const regEndAt = toIsoLocal(endPt);
          return {
            regStartAt,
            regEndAt,
            regRawText: seg.slice(0, 140),
            isRolling: isRollingHere,
            status: computeRegistrationStatus(regStartAt, regEndAt, isRollingHere, now),
          };
        }
      }
    }

    // 模式 2：即日起至 / 有效期至 / 截止至 / 延长至 / 于...前
    const mUntil = seg.match(UNTIL_RE) || (!/(开始|启动|开放)报名/.test(seg) ? seg.match(BEFORE_END_RE) : null);
    if (mUntil) {
      const parsedEnd = parseDatePoint(mUntil[1], pubYear, null, true);
      if (parsedEnd) {
        const endPt = applyCrossYearIfNeeded(parsedEnd, mUntil[1]);
        const regStartAt = publishDateYmd ? `${publishDateYmd} 09:00` : null;
        const regEndAt = toIsoLocal(endPt);
        return {
          regStartAt,
          regEndAt,
          regRawText: seg.slice(0, 140),
          isRolling: isRollingHere,
          status: computeRegistrationStatus(regStartAt, regEndAt, isRollingHere, now),
        };
      }
    }

    // 模式 3：自公告发布之日起 X 个工作日/自然日内（支持中文数字）
    const mWork = seg.match(WORKDAY_RE);
    if (mWork && publishDateYmd) {
      const count = parseChineseSmallInt(mWork[1]);
      const unit = mWork[2];
      if (count && count > 0 && count <= 60) {
        let endDate: Date;
        if (unit === '工作日') {
          endDate = addChineseWorkdays(publishDateYmd, count);
        } else {
          const [y, mo, da] = publishDateYmd.split('-').map(Number);
          endDate = new Date(y, mo - 1, da + count, 17, 0, 0);
        }
        const regStartAt = `${publishDateYmd} 09:00`;
        const regEndAt = `${formatDateYmd(endDate)} 17:00`;
        return {
          regStartAt,
          regEndAt,
          regRawText: `${seg.slice(0, 110)}（按发文日 ${publishDateYmd} 自动推算）`,
          isRolling: isRollingHere,
          status: computeRegistrationStatus(regStartAt, regEndAt, isRollingHere, now),
        };
      }
    }

    return null;
  };

  // 先在所有强锚点段落提取（哪怕同时写“招满即止，有效期至2025年12月31日”也必须抓到硬截止上限！）
  for (const seg of candidateSegments) {
    const res = tryExtractFromSegment(seg);
    if (res) return res;
  }

  // 再扫正文里包含“有效期至/招满即止”的补充句（解决长期公告带硬截止日却被直接放行成永久 rolling 的问题 P0-5）
  for (const line of mergedLines) {
    if (BLACKLIST_CONTEXT_RE.test(line)) continue;
    if (/(报名|投递|应聘|申请|有效期|有效期限|招满)/.test(line)) {
      const res = tryExtractFromSegment(line);
      if (res) return res;
    }
  }

  // 纯无硬截止日的长期有效 / 招满即止
  const rollingMatch = candidateSegments.find((s) => ROLLING_RE.test(s)) || lines.find((l) => ROLLING_RE.test(l));
  if (rollingMatch) {
    // 超过 365 天的纯无日期长期帖降级待核实（防万年僵尸帖）
    if (publishDateYmd) {
      const pubMs = parseLocalDateTimeMs(publishDateYmd);
      if (pubMs !== null && now.getTime() - pubMs > 365 * 24 * 3600 * 1000) {
        return {
          regStartAt: `${publishDateYmd} 09:00`,
          regEndAt: null,
          regRawText: `${rollingMatch.slice(0, 110)}（已发布超1年，请核实是否仍在招）`,
          isRolling: true,
          status: 'needs_verify',
        };
      }
    }
    return {
      regStartAt: publishDateYmd ? `${publishDateYmd} 09:00` : null,
      regEndAt: null,
      regRawText: rollingMatch.slice(0, 140),
      isRolling: true,
      status: 'rolling',
    };
  }

  if (publishDateYmd) {
    const pubMs = parseLocalDateTimeMs(publishDateYmd);
    if (pubMs !== null && now.getTime() - pubMs > 90 * 24 * 3600 * 1000) {
      return {
        regStartAt: null,
        regEndAt: null,
        regRawText: `发布于 ${publishDateYmd}（已超90天且未标长期有效）`,
        isRolling: false,
        status: 'expired',
      };
    }
  }

  return {
    regStartAt: null,
    regEndAt: null,
    regRawText:
      fullText.length < 80
        ? '正文过短或可能为图片公告，请点击原文核对报名时间'
        : '未识别到明确报名日期，请点击原文确认',
    isRolling: false,
    status: 'needs_verify',
  };
}

function formatValidatedYmd(yStr: string, mStr: string, dStr: string): string | null {
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 2015 || y > 2035 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * 单独从 URL 中提取精确发文日期（支持 /YYYY/MM/DD/、tYYYYMMDD_、/YYYYMM/ 保守月末估算，扩展至 2015~2035，修复 P0-4）
 */
export function extractPublishDateFromUrl(url: string): string | null {
  const u1 = url.match(/\/(20(?:1[5-9]|2\d|3[0-5]))\/(\d{1,2})\/(\d{1,2})\//);
  if (u1) {
    const valid = formatValidatedYmd(u1[1], u1[2], u1[3]);
    if (valid) return valid;
  }
  const u2 = url.match(/t(20(?:1[5-9]|2\d|3[0-5]))(\d{2})(\d{2})_/);
  if (u2) {
    const valid = formatValidatedYmd(u2[1], u2[2], u2[3]);
    if (valid) return valid;
  }
  const u3 = url.match(/\/(20(?:1[5-9]|2\d|3[0-5]))(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\//);
  if (u3) {
    const valid = formatValidatedYmd(u3[1], u3[2], u3[3]);
    if (valid) return valid;
  }
  // 浪潮/省人社厅常见 /201807/64798.shtml -> 保守估算为当月最后一天，绝不回退成“今天”！
  const uYm = url.match(/\/(20(?:1[5-9]|2\d|3[0-5]))(0[1-9]|1[0-2])\//);
  if (uYm) {
    const y = Number(uYm[1]);
    const m = Number(uYm[2]);
    const lastDay = new Date(y, m, 0).getDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
  return null;
}

/**
 * 从 URL 与详情页正文提取发文日期（优先级：URL 精确日 > 详情元信息发布时间 > 单条目 dateHint > 正文前800字 > 兜底）
 */
export function extractPublishDate(
  text: string,
  url: string,
  fallbackNow: Date = new Date(),
  dateHint?: string
): string {
  const fromUrl = extractPublishDateFromUrl(url);
  if (fromUrl) return fromUrl;

  const mMeta = text.match(
    /(?:发布时间|发布日期|发文日期|成文日期|信息时间|时间|日期)[：:]\s*(20(?:1[5-9]|2\d|3[0-5]))[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/
  );
  if (mMeta) {
    const valid = formatValidatedYmd(mMeta[1], mMeta[2], mMeta[3]);
    if (valid) return valid;
  }

  if (dateHint && /^\d{4}-\d{2}-\d{2}$/.test(dateHint)) {
    return dateHint;
  }

  for (const mAny of text
    .slice(0, 800)
    .matchAll(/(?<!\d)(20(?:1[5-9]|2\d|3[0-5]))[-/](\d{1,2})[-/](\d{1,2})(?!\d)/g)) {
    const valid = formatValidatedYmd(mAny[1], mAny[2], mAny[3]);
    if (valid) return valid;
  }

  return formatDateYmd(fallbackNow);
}
