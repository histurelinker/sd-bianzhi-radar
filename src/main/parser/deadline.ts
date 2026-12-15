import * as cheerio from 'cheerio';
import { RegistrationStatus } from '../../shared/types';
import { addChineseWorkdays, formatDateYmd } from './holidays';

export interface DeadlineParseResult {
  regStartAt: string | null;
  regEndAt: string | null;
  regRawText: string;
  isRolling: boolean;
  status: RegistrationStatus;
}

/**
 * 块级 HTML 清洗：先定位正文容器并剥离页眉/导航/侧栏噪音，再仅剥离 span/strong/b/font 等行内样式标签、
 * 保留 p/div/br/tr 换行，彻底解决“1.报名时间：”跨行断句与聚合站侧栏关键词误判。
 */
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

  // 块级标签转换行
  s = s.replace(/<\/?(?:p|div|br|tr|li|h[1-6]|section|article|blockquote|dd|dt)[^>]*>/gi, '\n');
  // 表格单元格加空格隔开
  s = s.replace(/<\/?(?:td|th)[^>]*>/gi, ' ');
  // 其余行内标签直接抹除（不插入换行！）
  s = s.replace(/<[^>]+>/g, '');
  // 常用 HTML 实体解码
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

// 明确非报名截止日期的黑名单上下文（实测高频误判源：年龄截止、工作年限截止、资格初审、缴费等）
const BLACKLIST_CONTEXT_RE =
  /(年龄.{0,10}计算|工作年限.{0,10}计算|任职.{0,10}计算|毕业证.{0,10}取得|学位证.{0,10}取得|资格初审时间|初审时间|查询初审|网上缴费|缴费时间|笔试时间|打印准考证|准考证打印|面试时间|公示期|公示时间|体检时间|报到时间|入职时间)/;

// 报名时间强锚点
const ENROLL_ANCHOR_RE =
  /(报名时间|网上报名|报名起止|报名日期|报名截止|投递时间|简历投递|接收简历|投递截止|网申时间|网申截止|现场报名|报名方式|报名安排|延长.{0,6}报名|报名.{0,4}延长|报名期限)/;

// 长期有效 / 招满即止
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

function parseDatePoint(
  str: string,
  defaultYear: number,
  defaultMonth: number | null,
  isEnd: boolean
): ParsedDatePoint | null {
  // 匹配 2026年12月15日 17:00 / 2026-12-15 16:30 / 12月18日17时 / 18日16:00
  const mFull = str.match(
    /(?:(202\d)\s*[年.\-/]\s*)?(?:(\d{1,2})\s*[月.\-/]\s*)?(\d{1,2})\s*[日号]?\s*(?:(?:上午|下午|中午|晚上)?\s*(\d{1,2})\s*[:：时点]\s*(\d{1,2})?分?)?/
  );
  if (!mFull) return null;

  const year = mFull[1] ? Number(mFull[1]) : defaultYear;
  const month = mFull[2] ? Number(mFull[2]) : defaultMonth;
  const day = Number(mFull[3]);
  if (!month || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const checkDate = new Date(year, month - 1, day);
  if (
    checkDate.getFullYear() !== year ||
    checkDate.getMonth() !== month - 1 ||
    checkDate.getDate() !== day
  ) {
    return null;
  }

  let hour = isEnd ? 17 : 9;
  let minute = 0;
  let hasExplicitTime = false;
  if (mFull[4] !== undefined) {
    hour = Number(mFull[4]);
    minute = mFull[5] !== undefined ? Number(mFull[5]) : 0;
    if (/下午|晚上/.test(str) && hour >= 1 && hour <= 11) {
      hour += 12;
    }
    if (hour > 23) hour = 23;
    if (minute > 59) minute = 59;
    hasExplicitTime = true;
  } else if (isEnd) {
    // 没写具体几点时，保守认为当天 23:59 截止，绝不提前误杀
    hour = 23;
    minute = 59;
  }

  return { year, month, day, hour, minute, hasExplicitTime };
}

/**
 * 根据起止时间与当前系统时间，计算实时状态
 */
export function computeRegistrationStatus(
  regStartAt: string | null,
  regEndAt: string | null,
  isRolling: boolean,
  now: Date = new Date()
): RegistrationStatus {
  if (regEndAt) {
    const endMs = new Date(regEndAt.replace(' ', 'T') + ':00').getTime();
    if (!Number.isNaN(endMs)) {
      const diffMs = endMs - now.getTime();
      if (diffMs < 0) return 'expired';
      if (regStartAt) {
        const startMs = new Date(regStartAt.replace(' ', 'T') + ':00').getTime();
        if (!Number.isNaN(startMs) && startMs > now.getTime()) {
          return 'upcoming';
        }
      }
      if (diffMs <= 48 * 3600 * 1000) return 'urgent';
      return 'open';
    }
  }
  if (isRolling) return 'rolling';
  if (regStartAt) {
    const startMs = new Date(regStartAt.replace(' ', 'T') + ':00').getTime();
    if (!Number.isNaN(startMs) && startMs > now.getTime()) {
      return 'upcoming';
    }
  }
  return 'needs_verify';
}

/**
 * 从结构化公告正文中精准提取报名起止时间（带防误判黑名单、跨行合并、工作日换算）
 */
export function extractRegistrationDeadline(
  lines: string[],
  publishDateYmd: string,
  now: Date = new Date()
): DeadlineParseResult {
  const pubYear = Number(publishDateYmd?.slice(0, 4)) || now.getFullYear();
  const fullText = lines.join('\n');

  // 合并“标题行（仅含报名时间：）”与其下一行，彻底消除孤立标签行
  const mergedLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i];
    if (cur.length <= 20 && ENROLL_ANCHOR_RE.test(cur) && i + 1 < lines.length) {
      mergedLines.push(`${cur} ${lines[i + 1]}`);
      i += 1;
    } else {
      mergedLines.push(cur);
    }
  }

  // 收集候选片段：先找强锚点行，并剥离行内黑名单子句（如同一段既有报名时间又有初审时间）
  const candidateSegments: string[] = [];
  for (let i = 0; i < mergedLines.length; i++) {
    const line = mergedLines[i];
    if (ENROLL_ANCHOR_RE.test(line)) {
      // 按句号/分号拆分，过滤黑名单子句
      const clauses = line.split(/[。；;]/);
      for (const c of clauses) {
        if (!c.trim()) continue;
        if (BLACKLIST_CONTEXT_RE.test(c) && !ENROLL_ANCHOR_RE.test(c)) continue;
        candidateSegments.push(c.trim());
      }
      // 顺带把下一句（如果不含黑名单）也纳入备选
      if (i + 1 < mergedLines.length && !BLACKLIST_CONTEXT_RE.test(mergedLines[i + 1])) {
        candidateSegments.push(mergedLines[i + 1].slice(0, 180));
      }
    }
  }

  // 日期片段通用子正则
  const DATE_ATOM =
    '(?:202\\d\\s*[年.\\-/]\\s*\\d{1,2}\\s*[月.\\-/]\\s*\\d{1,2}\\s*[日号]?(?:\\s*(?:上午|下午|中午|晚上)?\\s*\\d{1,2}\\s*[:：时点]\\s*(?:\\d{1,2})?分?)?|\\d{1,2}\\s*[月.\\-/]\\s*\\d{1,2}\\s*[日号]?(?:\\s*(?:上午|下午|中午|晚上)?\\s*\\d{1,2}\\s*[:：时点]\\s*(?:\\d{1,2})?分?)?|\\d{1,2}\\s*[日号]\\s*(?:上午|下午)?\\s*\\d{1,2}\\s*[:：时点]\\s*(?:\\d{1,2})?分?)';

  const RANGE_RE = new RegExp(`(${DATE_ATOM})\\s*(?:至|到|—+|–+|-|~|～)\\s*(${DATE_ATOM})`);
  const UNTIL_RE = new RegExp(
    `(?:自[^，。；\\n]{0,16}?起至|即日起至|截止时间[为：:]?|截至|延长至|截止至|不晚于|于)\\s*(${DATE_ATOM})(?:\\s*止|前|结束)?`
  );
  const WORKDAY_RE =
    /(?:自(?:本)?(?:公告|简章)?发布之日起|即日起)[^，。；\n]{0,8}?(\d{1,2})\s*个?(工作日|自然日|天|日)内?/;

  const tryExtractFromSegment = (seg: string): DeadlineParseResult | null => {
    if (BLACKLIST_CONTEXT_RE.test(seg) && !ENROLL_ANCHOR_RE.test(seg)) return null;

    // 模式 1：明确的起止区间（如 2026年12月10日9:00至12月18日16:00）
    const mRange = seg.match(RANGE_RE);
    if (mRange) {
      const startPt = parseDatePoint(mRange[1], pubYear, null, false);
      if (startPt) {
        let endPt = parseDatePoint(mRange[2], startPt.year, startPt.month, true);
        if (endPt) {
          // 跨年处理（例如 2026年12月28日 至 1月5日）
          if (endPt.year === startPt.year && endPt.month < startPt.month && startPt.month >= 11 && endPt.month <= 2) {
            endPt = { ...endPt, year: startPt.year + 1 };
          }
          const regStartAt = toIsoLocal(startPt);
          const regEndAt = toIsoLocal(endPt);
          return {
            regStartAt,
            regEndAt,
            regRawText: seg.slice(0, 140),
            isRolling: false,
            status: computeRegistrationStatus(regStartAt, regEndAt, false, now),
          };
        }
      }
    }

    // 模式 2：即日起至某截止日 / 延长至某日
    const mUntil = seg.match(UNTIL_RE);
    if (mUntil) {
      const endPt = parseDatePoint(mUntil[1], pubYear, null, true);
      if (endPt) {
        const regStartAt = publishDateYmd ? `${publishDateYmd} 09:00` : null;
        const regEndAt = toIsoLocal(endPt);
        return {
          regStartAt,
          regEndAt,
          regRawText: seg.slice(0, 140),
          isRolling: false,
          status: computeRegistrationStatus(regStartAt, regEndAt, false, now),
        };
      }
    }

    // 模式 3：自公告发布之日起 X 个工作日/自然日内
    const mWork = seg.match(WORKDAY_RE);
    if (mWork && publishDateYmd) {
      const count = Number(mWork[1]);
      const unit = mWork[2];
      if (count > 0 && count <= 60) {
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
          isRolling: false,
          status: computeRegistrationStatus(regStartAt, regEndAt, false, now),
        };
      }
    }

    return null;
  };

  for (const seg of candidateSegments) {
    const res = tryExtractFromSegment(seg);
    if (res) return res;
  }

  // 模式 4：长期有效 / 招满即止
  const rollingMatch = candidateSegments.find((s) => ROLLING_RE.test(s)) || lines.find((l) => ROLLING_RE.test(l));
  if (rollingMatch) {
    return {
      regStartAt: publishDateYmd ? `${publishDateYmd} 09:00` : null,
      regEndAt: null,
      regRawText: rollingMatch.slice(0, 140),
      isRolling: true,
      status: 'rolling',
    };
  }

  // 模式 5：弱兜底——正文无明确“报名时间”词但包含“即日起至/截止”
  for (const line of mergedLines) {
    if (BLACKLIST_CONTEXT_RE.test(line)) continue;
    if (/(报名|投递|应聘|申请)/.test(line)) {
      const res = tryExtractFromSegment(line);
      if (res) return res;
    }
  }

  // 兜底：若距发文已超 90 天且无截止日，大概率为历史旧帖，标记过期；近期帖子标为“时间待核实”绝不漏报
  if (publishDateYmd) {
    const pubMs = new Date(`${publishDateYmd}T00:00:00`).getTime();
    if (!Number.isNaN(pubMs) && now.getTime() - pubMs > 90 * 24 * 3600 * 1000) {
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
    regRawText: fullText.length < 80 ? '正文过短或可能为图片公告，请点击原文核对报名时间' : '未识别到明确报名日期，请点击原文确认',
    isRolling: false,
    status: 'needs_verify',
  };
}

function formatValidatedYmd(yStr: string, mStr: string, dStr: string): string | null {
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 2020 || y > 2035 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * 单独从正文/标题提取发文日期（YYYY-MM-DD，带严格公历合法性校验，杜绝 2026-12-60）
 */
export function extractPublishDate(text: string, url: string, fallbackNow: Date = new Date()): string {
  // 1. 先从 URL 提取（大汉 /2026/12/10/、TRS /t20261208_）
  const u1 = url.match(/\/(202[4-9])\/(\d{1,2})\/(\d{1,2})\//);
  if (u1) {
    const valid = formatValidatedYmd(u1[1], u1[2], u1[3]);
    if (valid) return valid;
  }

  const u2 = url.match(/t(202[4-9])(\d{2})(\d{2})_/);
  if (u2) {
    const valid = formatValidatedYmd(u2[1], u2[2], u2[3]);
    if (valid) return valid;
  }

  // 2. 从页面元信息/顶部文本提取“发布时间/发布日期”
  const mMeta = text.match(/(?:发布时间|发布日期|时间|日期)[：:]\s*(202[4-9])[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/);
  if (mMeta) {
    const valid = formatValidatedYmd(mMeta[1], mMeta[2], mMeta[3]);
    if (valid) return valid;
  }

  // 3. 普通 YYYY-MM-DD（优先前 800 字符）
  for (const mAny of text.slice(0, 800).matchAll(/(?<!\d)(202[4-9])[-/](\d{1,2})[-/](\d{1,2})(?!\d)/g)) {
    const valid = formatValidatedYmd(mAny[1], mAny[2], mAny[3]);
    if (valid) return valid;
  }

  return formatDateYmd(fallbackNow);
}
