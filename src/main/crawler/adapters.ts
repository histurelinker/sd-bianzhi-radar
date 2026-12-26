import * as cheerio from 'cheerio';
import { SourceConfig } from '../../shared/types';
import { classifyFollowupNotice, classifyNoticeStage } from '../parser/classifier';
import { renderSpaPage, smartFetch } from './http-client';

export interface DiscoveredLink {
  title: string;
  url: string;
  dateHint?: string;
  isPostExamFollowup?: boolean;
}

const SUBCOLUMN_KEYWORDS =
  /(招考录用|公开招聘|事业单位招聘|人事考试|人才招聘|人才引进|招贤纳士|诚聘英才|招聘信息|招聘公告|招聘专栏|公告公示|通知公告|人事信息|招考信息|国企招聘|人事招聘|医院招聘|校园招聘|社会招聘|加入我们|招聘启事|人力资源|人事人才|政务公开)/;

const SECOND_HOP_KEYWORDS = /(招考录用|公开招聘|事业单位|人事考试|人才引进|招聘公告|通知公告)/;

function resolveAbsUrl(href: string, baseUrl: string): string | null {
  const h = (href || '').trim();
  if (
    !h ||
    h.startsWith('#') ||
    h.startsWith('javascript:') ||
    h.startsWith('mailto:') ||
    h.startsWith('tel:')
  ) {
    return null;
  }
  try {
    const u = new URL(h, baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function cleanDiscoveredTitle(raw: string): string {
  return (raw || '')
    // 清除残缺 HTML 标签片段（修复如 `...面试递补的通知<b`）
    .replace(/<[^>]*$/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&middot;|&nbsp;/gi, ' ')
    // 清除列表项常见的“主题：... 日期：2026-12-14”或前导日期“12-14 ”
    .replace(/^主题[：:]\s*/g, '')
    .replace(/\s*日期[：:]\s*\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?\s*$/g, '')
    .replace(/^(?:\d{4}[-/.])?\d{1,2}[-/.]\d{1,2}\s+/g, '')
    .replace(/\s+\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/g, '')
    .replace(/^[·•▪●\-–—\s|｜]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 2015 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

function extractDateNearText(str: string): string | undefined {
  const matches = str.matchAll(/(?<!\d)(20(?:1[5-9]|2\d|3[0-5]))[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/g);
  for (const m of matches) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (isValidCalendarYmd(y, mo, d)) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return undefined;
}

/**
 * 正确提取中国常见 eTLD+1 根域名：区分 .gov.cn / .edu.cn / .com.cn / .org.cn（3 段）与 .com / .cn / .net（2 段）
 * 修复 `www.qiluhospital.cn` 把 `www.` 算进根域从而误拒 `hr.qiluhospital.cn`（P0-2）
 */
export function getRegistrableDomain(hostname: string): string {
  const parts = (hostname || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  const thirdLevelTlds = new Set(['gov.cn', 'edu.cn', 'com.cn', 'org.cn', 'net.cn', 'ac.cn']);
  if (thirdLevelTlds.has(lastTwo)) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function compileSafeRegex(pattern?: string): RegExp | null {
  if (!pattern) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

/**
 * 通用 HTML 链接提取（修复 dateHint 跨条污染、安全正则、O02 已报名后续考务通知识别）
 */
export function extractLinksFromHtml(
  html: string,
  baseUrl: string,
  source: SourceConfig,
  opts?: { captureFollowups?: boolean }
): DiscoveredLink[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const out: DiscoveredLink[] = [];

  const linkPattern = compileSafeRegex(source.linkPattern);
  const excludePattern = compileSafeRegex(source.excludePattern);

  $('a[href]').each((_, el) => {
    const $a = $(el);
    const href = $a.attr('href') || '';
    const abs = resolveAbsUrl(href, baseUrl);
    if (!abs || seen.has(abs)) return;

    const rawTitle = $a.attr('title') || $a.text() || '';
    const title = cleanDiscoveredTitle(rawTitle);
    if (title.length < 6 || title.length > 160) return;

    if (linkPattern && !linkPattern.test(abs) && !linkPattern.test(title)) return;
    if (excludePattern && (excludePattern.test(abs) || excludePattern.test(title))) return;

    if (/\.(pdf|docx?|xlsx?|zip|rar|7z|jpg|png|jpeg|gif|mp4|wps|et)(\?.*)?$/i.test(abs)) return;
    if (/\/col\/col\d+\/index\.html?$/i.test(abs) || /\/channels\/ch\d+\/?$/i.test(abs)) return;
    if (/\/(index|default)\.(html?|shtml|aspx|jsp)$/i.test(abs) && title.length < 14) return;

    const stage = classifyNoticeStage(title);
    const isFollowup = Boolean(opts?.captureFollowups && stage === 'post_exam_noise' && classifyFollowupNotice(title));
    if (
      stage !== 'recruitment' &&
      stage !== 'supplement_extend' &&
      stage !== 'cancel_adjust' &&
      !isFollowup
    ) {
      return;
    }

    // 修复 P0-4 跨条日期污染：仅当紧邻容器 li/tr/dd 内只包含 1 个主链接时才信任容器文本日期
    let dateHint = extractDateNearText(abs);
    if (!dateHint) {
      const $item = $a.closest('li, tr, dd');
      if ($item.length > 0 && $item.find('a[href]').length <= 2) {
        dateHint = extractDateNearText($item.text() || '');
      }
    }

    seen.add(abs);
    out.push({ title, url: abs, dateHint, isPostExamFollowup: isFollowup || undefined });
  });

  return out;
}

/**
 * 解析大汉 JCMS 站群（覆盖静态 XML、unit JS 片段以及山东地市/济南各区县高频使用的 dataproxy.jsp 接口）
 */
async function extractDahanLinks(
  html: string,
  baseUrl: string,
  source: SourceConfig,
  bypassProxy: boolean,
  captureFollowups: boolean
): Promise<DiscoveredLink[]> {
  const results: DiscoveredLink[] = [];
  const seen = new Set<string>();
  const fetchOpts = {
    timeoutMs: 9000,
    bypassProxy,
    encoding: source.encoding || 'auto',
    allowLegacyTls: source.allowLegacyTls,
    allowHttpFallback: source.allowHttpFallback,
  };

  const pushUnique = (items: DiscoveredLink[]) => {
    for (const it of items) {
      if (!seen.has(it.url)) {
        seen.add(it.url);
        results.push(it);
      }
    }
  };

  // 1) 内联 <script type="text/xml"> CDATA 片段
  const cdataMatches = html.matchAll(/<record><!\[CDATA\[([\s\S]*?)\]\]><\/record>/gi);
  for (const m of cdataMatches) {
    pushUnique(extractLinksFromHtml(m[1], baseUrl, source, { captureFollowups }));
  }

  // 2) 外链 /cms_files/... 或 /jcms_files/... JS 片段（不限于含 unit）
  const scriptSrcMatches = html.matchAll(
    /<script[^>]+src=["']([^"']*(?:cms_files|jcms_files)[^"']*\.js[^"']*)["']/gi
  );
  const scriptUrls: string[] = [];
  for (const m of scriptSrcMatches) {
    const abs = resolveAbsUrl(m[1], baseUrl);
    if (abs) scriptUrls.push(abs);
  }
  for (const sUrl of scriptUrls.slice(0, 4)) {
    try {
      const resp = await smartFetch(sUrl, fetchOpts);
      if (resp.status >= 200 && resp.status < 300) {
        const unescaped = resp.body.replace(/\\"/g, '"').replace(/\\\//g, '/').replace(/\\'/g, "'");
        pushUnique(extractLinksFromHtml(unescaped, baseUrl, source, { captureFollowups }));
      }
    } catch {
      // ignore
    }
  }

  // 3) 大汉动态 dataproxy.jsp 接口（山东地市与济南区县站群核心列表接口，P0-2）
  const colIdMatch =
    html.match(/columnid["']?\s*[:=]\s*["']?(\d{3,8})/i) ||
    baseUrl.match(/\/col\/col(\d{3,8})\//i);
  const unitIdMatch = html.match(/unitid["']?\s*[:=]\s*["']?(\d{3,8})/i);
  const webIdMatch = html.match(/(?:webid|appid)["']?\s*[:=]\s*["']?(\d{1,6})/i);
  if (colIdMatch && unitIdMatch) {
    try {
      const origin = new URL(baseUrl).origin;
      const colId = colIdMatch[1];
      const unitId = unitIdMatch[1];
      const webId = webIdMatch ? webIdMatch[1] : '1';
      // 抓取前 2 页（每页 25 条）
      for (let page = 0; page < 2; page += 1) {
        const startRecord = page * 25 + 1;
        const endRecord = startRecord + 24;
        const proxyUrl = `${origin}/module/web/jpage/dataproxy.jsp?startrecord=${startRecord}&endrecord=${endRecord}&perpage=25&col=1&appid=${webId}&webid=${webId}&path=%2F&columnid=${colId}&sourceContentType=1&unitid=${unitId}&webname=&permissiontype=0`;
        const resp = await smartFetch(proxyUrl, { ...fetchOpts, timeoutMs: 8000 });
        if (resp.status >= 200 && resp.status < 300 && resp.body.length > 80) {
          const recs = [...resp.body.matchAll(/<record><!\[CDATA\[([\s\S]*?)\]\]><\/record>/gi)];
          if (recs.length === 0) break;
          for (const rm of recs) {
            pushUnique(extractLinksFromHtml(rm[1], baseUrl, source, { captureFollowups }));
          }
          if (recs.length < 20) break;
        } else {
          break;
        }
      }
    } catch {
      // ignore dataproxy fallback failure
    }
  }

  return results;
}

/**
 * 发现第 2 页翻页链接（覆盖 TRS index_1.html / 博达 list/2.htm / 通用下一页）
 */
function findNextPageUrl(html: string, baseUrl: string): string | null {
  const $ = cheerio.load(html);
  const baseDomain = getRegistrableDomain(new URL(baseUrl).hostname);
  let candidate: string | null = null;
  $('a[href]').each((_, el) => {
    if (candidate) return;
    const text = ($(el).text() || '').replace(/\s+/g, '').trim();
    const href = $(el).attr('href') || '';
    if (text === '下一页' || text === '下页' || text === '2' || text === '>') {
      const abs = resolveAbsUrl(href, baseUrl);
      if (abs && abs !== baseUrl) {
        try {
          if (getRegistrableDomain(new URL(abs).hostname) === baseDomain) {
            candidate = abs;
          }
        } catch {
          // ignore
        }
      }
    }
  });
  return candidate;
}

/**
 * 从首页发现“招考录用 / 公开招聘 / 通知公告 / 政务公开”等高价值子栏目
 */
function discoverSubcolumns(html: string, baseUrl: string, secondHop = false): string[] {
  const $ = cheerio.load(html);
  const scored: { url: string; score: number }[] = [];
  const seen = new Set<string>([baseUrl]);
  const baseDomain = getRegistrableDomain(new URL(baseUrl).hostname);
  const kwRe = secondHop ? SECOND_HOP_KEYWORDS : SUBCOLUMN_KEYWORDS;

  $('a[href]').each((_, el) => {
    const $a = $(el);
    const text = cleanDiscoveredTitle($a.attr('title') || $a.text() || '');
    if (!text || text.length > 28) return;
    if (!kwRe.test(text)) return;

    const abs = resolveAbsUrl($a.attr('href') || '', baseUrl);
    if (!abs || seen.has(abs)) return;
    try {
      const u = new URL(abs);
      if (getRegistrableDomain(u.hostname) !== baseDomain) return;
    } catch {
      return;
    }

    let score = 1;
    if (/公开招聘|招考录用|事业单位招聘|人才招聘|人事招聘|医院招聘|招聘公告|招聘专栏|校园招聘|社会招聘/.test(text)) {
      score = 10;
    } else if (/人才引进|招贤纳士|诚聘英才|招聘信息|人事考试|招考信息|国企招聘|招聘启事/.test(text)) {
      score = 8;
    } else if (/人事人才|人力资源|加入我们/.test(text)) {
      score = 6;
    } else if (/通知公告|公告公示/.test(text)) {
      score = 4;
    } else if (/政务公开/.test(text)) {
      score = 2;
    }

    seen.add(abs);
    scored.push({ url: abs, score });
  });

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, secondHop ? 2 : 4)
    .map((s) => s.url);
}

/**
 * 判断页面是否为需要浏览器渲染的 SPA 空壳或 WAF 挑战页（放宽旧版 `< 6000` 硬限制 P0-2）
 */
export function looksLikeSpaOrWafChallenge(status: number, body: string, extractedCount: number): boolean {
  if (status === 412 || status === 521 || status === 202) return true;
  if (extractedCount > 0) return false;
  const hasSpaMarkers =
    /id=["'](?:app|root|__next|__nuxt)["']|window\.__INITIAL_STATE__|__NEXT_DATA__|webpackJsonp|vite\/client/i.test(
      body
    );
  const chineseChars = (body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, '').match(/[\u4e00-\u9fa5]/g) || []).length;
  if (hasSpaMarkers && chineseChars < 180) return true;
  if (body.length < 3000 && chineseChars < 60) return true;
  return false;
}

/**
 * 执行单站点列表发现（支持大汉 dataproxy、2 页翻页、2 跳子栏目、WAF 412 / SPA 渲染与 O02 考后跟踪）
 */
export async function discoverSourceLinks(
  source: SourceConfig,
  bypassProxy: boolean,
  opts?: { captureFollowups?: boolean; isCancelled?: () => boolean }
): Promise<{
  links: DiscoveredLink[];
  httpStatus: number;
  latencyMs: number;
  usedSpa?: boolean;
}> {
  const captureFollowups = Boolean(opts?.captureFollowups);
  const isCancelled = opts?.isCancelled || (() => false);
  const entryUrls = [source.url, ...(source.extraUrls || [])];
  const allLinks: DiscoveredLink[] = [];
  const seenUrl = new Set<string>();
  let bestStatus = 0;
  let totalLatency = 0;
  let usedSpa = false;

  const recordStatus = (st: number) => {
    if (!st) return;
    if (bestStatus === 0) {
      bestStatus = st;
      return;
    }
    // 任意备用入口 (extraUrls) 正常返回 2xx/3xx 时优先记为健康状态，避免误标 error 触发退避
    const curOk = bestStatus >= 200 && bestStatus < 400;
    const nextOk = st >= 200 && st < 400;
    if (!curOk && nextOk) bestStatus = st;
  };

  const fetchOpts = {
    timeoutMs: 11000,
    bypassProxy,
    encoding: source.encoding || 'auto',
    allowLegacyTls: source.allowLegacyTls,
    allowHttpFallback: source.allowHttpFallback,
  };

  const pushUnique = (items: DiscoveredLink[]) => {
    for (const it of items) {
      if (!seenUrl.has(it.url)) {
        seenUrl.add(it.url);
        allLinks.push(it);
      }
    }
  };

  const inspectListHtml = async (html: string, finalUrl: string, allowPagination: boolean) => {
    const htmlLinks = extractLinksFromHtml(html, finalUrl, source, { captureFollowups });
    pushUnique(htmlLinks);

    if (
      source.adapter === 'dahan_js_fragment' ||
      source.adapter === 'dahan_jcms' ||
      html.includes('cms_files') ||
      html.includes('jcms_files') ||
      html.includes('dataproxy.jsp') ||
      html.includes('text/xml')
    ) {
      const dahanLinks = await extractDahanLinks(html, finalUrl, source, bypassProxy, captureFollowups);
      pushUnique(dahanLinks);
    }

    // 对精准栏目页追加抓取第 2 页，避免大统考高峰漏抓第 2 页
    if (allowPagination && !isCancelled() && allLinks.length > 0 && allLinks.length < 35) {
      const page2 = findNextPageUrl(html, finalUrl);
      if (page2) {
        try {
          const p2Resp = await smartFetch(page2, { ...fetchOpts, timeoutMs: 8500 });
          if (p2Resp.status >= 200 && p2Resp.status < 300) {
            pushUnique(extractLinksFromHtml(p2Resp.body, p2Resp.finalUrl, source, { captureFollowups }));
          }
        } catch {
          // ignore pagination error
        }
      }
    }
  };

  let anyResponse = false;
  let lastErr: unknown = null;

  for (let i = 0; i < entryUrls.length; i += 1) {
    if (isCancelled()) break;
    const u = entryUrls[i];
    let resp;
    try {
      resp =
        source.requiresBrowser || source.adapter === 'spa_browser'
          ? ((usedSpa = true), await renderSpaPage(u, 15000, Boolean(source.allowLegacyTls)))
          : await smartFetch(u, fetchOpts);
    } catch (err) {
      lastErr = err;
      if (i === 0 && entryUrls.length === 1) throw err;
      continue;
    }

    anyResponse = true;
    recordStatus(resp.status);
    totalLatency += resp.latencyMs;

    if (resp.status >= 200 && resp.status < 400) {
      await inspectListHtml(resp.body, resp.finalUrl, i === 0);
    }

    // SPA 空壳或 412/521 WAF 自动升档隐身浏览器渲染
    if (
      !isCancelled() &&
      !source.requiresBrowser &&
      source.adapter !== 'spa_browser' &&
      looksLikeSpaOrWafChallenge(resp.status, resp.body, allLinks.length)
    ) {
      try {
        const spaResp = await renderSpaPage(u, 14000, Boolean(source.allowLegacyTls));
        usedSpa = true;
        recordStatus(spaResp.status);
        await inspectListHtml(spaResp.body, spaResp.finalUrl, false);
      } catch {
        // ignore spa fallback failure
      }
    }

    // 2 跳子栏目发现（针对仍落在首页的源，最多进入 2 跳找到招考录用栏目）
    if (i === 0 && !isCancelled() && allLinks.length < 4 && resp.status >= 200 && resp.status < 400) {
      const subCols = discoverSubcolumns(resp.body, resp.finalUrl, false);
      for (const subUrl of subCols.slice(0, 3)) {
        if (isCancelled()) break;
        try {
          const subResp = await smartFetch(subUrl, { ...fetchOpts, timeoutMs: 8500 });
          if (subResp.status >= 200 && subResp.status < 300) {
            const beforeCount = allLinks.length;
            await inspectListHtml(subResp.body, subResp.finalUrl, true);
            // 若 1 跳进的是“政务公开”中转页仍无链接，再跳 1 层找“招考录用/公开招聘”
            if (!isCancelled() && allLinks.length === beforeCount && allLinks.length < 3) {
              const hop2Cols = discoverSubcolumns(subResp.body, subResp.finalUrl, true);
              for (const h2 of hop2Cols.slice(0, 1)) {
                if (isCancelled()) break;
                try {
                  const h2Resp = await smartFetch(h2, { ...fetchOpts, timeoutMs: 8000 });
                  if (h2Resp.status >= 200 && h2Resp.status < 300) {
                    await inspectListHtml(h2Resp.body, h2Resp.finalUrl, false);
                  }
                } catch {
                  // ignore hop2 error
                }
              }
            }
          }
        } catch {
          // ignore subcolumn error
        }
        if (allLinks.length >= 12) break;
      }
    }
  }

  if (!anyResponse && !isCancelled()) {
    throw lastErr instanceof Error ? lastErr : new Error(lastErr ? String(lastErr) : '全部入口地址访问失败');
  }

  return { links: allLinks, httpStatus: bestStatus || 200, latencyMs: totalLatency, usedSpa };
}
