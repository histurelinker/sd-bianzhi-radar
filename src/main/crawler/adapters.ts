import * as cheerio from 'cheerio';
import { SourceConfig } from '../../shared/types';
import { classifyNoticeStage } from '../parser/classifier';
import { renderSpaPage, smartFetch } from './http-client';

export interface DiscoveredLink {
  title: string;
  url: string;
  dateHint?: string;
}

const SUBCOLUMN_KEYWORDS =
  /(招考录用|公开招聘|事业单位招聘|人事考试|人才招聘|人才引进|招贤纳士|诚聘英才|招聘信息|招聘公告|招聘专栏|公告公示|通知公告|人事信息|招考信息|国企招聘)/;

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
    return new URL(h, baseUrl).toString();
  } catch {
    return null;
  }
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/&middot;|&nbsp;/gi, ' ')
    .replace(/^[·•▪●\-–—\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isValidCalendarYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 2020 || year > 2035 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(year, month - 1, day);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

function extractDateNearText(str: string): string | undefined {
  const matches = str.matchAll(/(?<!\d)(202[4-9])[-/.年](\d{1,2})[-/.月](\d{1,2})(?!\d)/g);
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
 * 通用 HTML 链接提取（适配 TRS / 浪潮 / 博达 VSB / 地市集约化 / 大汉静态列表）
 */
export function extractLinksFromHtml(html: string, baseUrl: string, source: SourceConfig): DiscoveredLink[] {
  const $ = cheerio.load(html);
  const seen = new Set<string>();
  const out: DiscoveredLink[] = [];

  const linkPattern = source.linkPattern ? new RegExp(source.linkPattern, 'i') : null;
  const excludePattern = source.excludePattern ? new RegExp(source.excludePattern, 'i') : null;

  $('a[href]').each((_, el) => {
    const $a = $(el);
    const href = $a.attr('href') || '';
    const abs = resolveAbsUrl(href, baseUrl);
    if (!abs || seen.has(abs)) return;

    const rawTitle = $a.attr('title') || $a.text() || '';
    const title = cleanTitle(rawTitle);
    if (title.length < 6 || title.length > 160) return;

    if (linkPattern && !linkPattern.test(abs)) return;
    if (excludePattern && excludePattern.test(abs)) return;

    // 过滤纯导航链接、栏目首页与附件下载直链
    if (/\.(pdf|docx?|xlsx?|zip|rar|jpg|png|jpeg|gif)(\?.*)?$/i.test(abs)) return;
    if (/\/col\/col\d+\/index\.html?$/i.test(abs) || /\/channels\/ch\d+\/?$/i.test(abs)) return;
    if (/\/(index|default)\.(html?|shtml|aspx|jsp)$/i.test(abs) && title.length < 14) return;

    const stage = classifyNoticeStage(title);
    if (stage !== 'recruitment' && stage !== 'supplement_extend' && stage !== 'cancel_adjust') {
      return;
    }

    // 尝试从相邻兄弟/父容器抓取发文日期提示
    const parentText = $a.closest('li, tr, div, dd').text() || '';
    const dateHint = extractDateNearText(parentText) || extractDateNearText(abs);

    seen.add(abs);
    out.push({ title, url: abs, dateHint });
  });

  return out;
}

/**
 * 专门解析大汉新版集约化站群（如济南市人社局 col18625）：
 * 栏目页通过 `<script id="xxx" src="/cms_files/...">` 或 `<script type="text/xml">` 注入文章列表
 */
async function extractDahanJsFragmentLinks(
  html: string,
  baseUrl: string,
  source: SourceConfig,
  bypassProxy: boolean
): Promise<DiscoveredLink[]> {
  const results: DiscoveredLink[] = [];
  const seen = new Set<string>();

  const pushUnique = (items: DiscoveredLink[]) => {
    for (const it of items) {
      if (!seen.has(it.url)) {
        seen.add(it.url);
        results.push(it);
      }
    }
  };

  // 1. 先查内嵌 `<script type="text/xml">` 或 `CDATA`（经典大汉 JCMS 写法）
  const cdataMatches = html.matchAll(/<record><!\[CDATA\[([\s\S]*?)\]\]><\/record>/gi);
  for (const m of cdataMatches) {
    pushUnique(extractLinksFromHtml(m[1], baseUrl, source));
  }

  // 2. 查新版大汉 `authorizedReadUnitId` 对应的 `/cms_files/...js` 动态数据脚本
  const unitScripts = [
    ...html.matchAll(/authorizedReadUnitId\s*=\s*["']([a-f0-9]+)["'][\s\S]{0,200}?src=["']([^"']+)["']/gi),
    ...html.matchAll(/<script[^>]+src=["']([^"']*\/cms_files\/[^"']*unit[^"']*\.js[^"']*)["']/gi),
  ];

  const scriptUrls = new Set<string>();
  for (const m of unitScripts) {
    const src = m[2] || m[1];
    const abs = resolveAbsUrl(src, baseUrl);
    if (abs) scriptUrls.add(abs);
  }

  for (const sUrl of [...scriptUrls].slice(0, 3)) {
    try {
      const resp = await smartFetch(sUrl, { timeoutMs: 8000, bypassProxy, encoding: source.encoding || 'auto' });
      if (resp.status === 200 && resp.body) {
        // 解析 document.write(...) 或转义 HTML 片段
        const unescaped = resp.body
          .replace(/\\"/g, '"')
          .replace(/\\'/g, "'")
          .replace(/\\\//g, '/')
          .replace(/\\n|\\r|\\t/g, ' ');
        pushUnique(extractLinksFromHtml(unescaped, baseUrl, source));
      }
    } catch {
      // ignore single fragment failure
    }
  }

  // 3. 兜底提取当前页普通链接
  pushUnique(extractLinksFromHtml(html, baseUrl, source));
  return results;
}

/**
 * 1 跳自动发现区县/高校/医院首页里的“招聘/招考/人才引进”子栏目并深入抓取
 */
function discoverRecruitmentSubcolumns(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const origin = new URL(baseUrl).origin;
  const candidates: { url: string; score: number }[] = [];
  const seen = new Set<string>([baseUrl]);

  $('a[href]').each((_, el) => {
    const $a = $(el);
    const text = cleanTitle($a.attr('title') || $a.text() || '');
    if (!text || text.length > 26) return;
    if (!SUBCOLUMN_KEYWORDS.test(text)) return;

    const abs = resolveAbsUrl($a.attr('href') || '', baseUrl);
    if (!abs || seen.has(abs)) return;
    // 只深入同域名或同父域的政务栏目，避免跳去无关外站
    try {
      const targetHost = new URL(abs).hostname;
      const baseHost = new URL(origin).hostname;
      const baseRoot = baseHost.split('.').slice(-3).join('.');
      if (!targetHost.endsWith(baseRoot)) return;
    } catch {
      return;
    }

    seen.add(abs);
    let score = 1;
    if (/(事业单位招聘|公开招聘|招考录用|人才招聘|招聘专栏)/.test(text)) score = 10;
    else if (/(人才引进|招聘信息|招考信息|诚聘英才)/.test(text)) score = 8;
    else if (/(通知公告|公告公示)/.test(text)) score = 4;
    candidates.push({ url: abs, score });
  });

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((c) => c.url);
}

/**
 * 6 合 1 通用采集入口：根据站点配置与实测特征自动调度最合适的解析适配器
 */
export async function crawlSourceListings(
  source: SourceConfig,
  bypassProxy: boolean
): Promise<{ links: DiscoveredLink[]; httpStatus: number; latencyMs: number; finalUrl: string }> {
  const entryUrls = [source.url, ...(source.extraUrls || [])];
  const allLinks: DiscoveredLink[] = [];
  const seenUrls = new Set<string>();
  let mainStatus = 0;
  let mainLatency = 0;
  let mainFinalUrl = source.url;

  const mergeLinks = (items: DiscoveredLink[]) => {
    for (const it of items) {
      if (!seenUrls.has(it.url)) {
        seenUrls.add(it.url);
        allLinks.push(it);
      }
    }
  };

  for (let i = 0; i < entryUrls.length; i++) {
    const u = entryUrls[i];
    const resp =
      source.adapter === 'spa_browser' || source.requiresBrowser
        ? await renderSpaPage(u, 15000)
        : await smartFetch(u, { timeoutMs: 10000, bypassProxy, encoding: source.encoding || 'auto' });

    if (i === 0) {
      mainStatus = resp.status;
      mainLatency = resp.latencyMs;
      mainFinalUrl = resp.finalUrl;
    }

    if (resp.status < 200 || resp.status >= 400 || !resp.body) continue;

    // 针对大汉新版/旧版站群做专用片段抓取
    const isDahan =
      source.adapter === 'dahan_js_fragment' ||
      source.adapter === 'dahan_jcms' ||
      resp.body.includes('authorizedReadUnitId') ||
      resp.body.includes('jcms_files') ||
      resp.body.includes('<record><![CDATA[');

    let found: DiscoveredLink[] = [];
    if (isDahan) {
      found = await extractDahanJsFragmentLinks(resp.body, resp.finalUrl, source, bypassProxy);
    } else {
      found = extractLinksFromHtml(resp.body, resp.finalUrl, source);
    }

    // 如果检测到页面是极短 SPA 空壳（例如山东高速/国聘网），自动升档用隐身渲染器重试
    if (
      found.length === 0 &&
      !source.requiresBrowser &&
      resp.body.length < 6000 &&
      /(<div id="app"|<div id="root"|window\.__INITIAL_STATE__)/i.test(resp.body)
    ) {
      try {
        const rendered = await renderSpaPage(u, 14000);
        if (rendered.status >= 200 && rendered.status < 400 && rendered.body) {
          found = extractLinksFromHtml(rendered.body, rendered.finalUrl, source);
        }
      } catch {
        // ignore spa fallback error
      }
    }

    mergeLinks(found);

    // 若首页直接命中的招聘条数较少（如区县政府网/高校/医院首页），自动 1 跳钻入“公开招聘/人才引进/通知公告”子栏
    if (i === 0 && found.length < 5) {
      const subCols = discoverRecruitmentSubcolumns(resp.body, resp.finalUrl);
      for (const subUrl of subCols) {
        try {
          const subResp = await smartFetch(subUrl, {
            timeoutMs: 9000,
            bypassProxy,
            encoding: source.encoding || 'auto',
          });
          if (subResp.status >= 200 && subResp.status < 400 && subResp.body) {
            const subLinks =
              subResp.body.includes('authorizedReadUnitId') || subResp.body.includes('<record><![CDATA[')
                ? await extractDahanJsFragmentLinks(subResp.body, subResp.finalUrl, source, bypassProxy)
                : extractLinksFromHtml(subResp.body, subResp.finalUrl, source);
            mergeLinks(subLinks);
          }
        } catch {
          // ignore subcolumn error
        }
      }
    }
  }

  return {
    links: allLinks.slice(0, 35), // 单站只取最新前 35 条，保证单机刷新极速
    httpStatus: mainStatus,
    latencyMs: mainLatency,
    finalUrl: mainFinalUrl,
  };
}
