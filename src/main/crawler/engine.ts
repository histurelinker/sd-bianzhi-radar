import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import {
  AiEligibilityReview,
  Announcement,
  AppSettings,
  AttachmentInfo,
  CandidateProfile,
  CrawlProgress,
  EnrichProgress,
  OcrCapabilityInfo,
  SourceConfig,
  SourceHealth,
} from '../../shared/types';
import { CURRENT_PARSER_VERSION } from '../../shared/constants';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '../../shared/matcher';
import {
  buildCrossCityCoreFingerprint,
  buildNoticeFingerprint,
  classifyEmploymentCategories,
  classifyNoticeStage,
  extractHeadcount,
  extractOrganization,
  inferCityAndCounty,
  isDirectoryIndexUrl,
} from '../parser/classifier';
import {
  computeRegistrationStatus,
  extractPublishDate,
  extractRegistrationDeadline,
  htmlToStructuredLines,
} from '../parser/deadline';
import { extractExamSchedule } from '../parser/exam-schedule';
import {
  refineAmbiguousNoticeWithAI,
  reviewEligibilityWithAI,
} from '../parser/ai-enhancer';
import {
  extractAnnouncementRequirements,
  mergeRequirements,
} from '../parser/requirements';
import {
  computeTableCoverage,
  downloadAndParseAttachments,
  extractAttachmentLinks,
  extractHtmlTablesPositions,
} from '../parser/attachments';
import { probeLocalOcrCapability, runLocalOcrOnImageBuffer } from '../parser/local-ocr';
import { cleanDiscoveredTitle, discoverSourceLinks, DiscoveredLink } from './adapters';
import { renderSpaPage, smartFetch, smartFetchBinary } from './http-client';
import { RadarDatabase } from '../storage/db';

function makeContentHash(
  title: string,
  lines: string[],
  attachments: Array<{ url: string }>
): string {
  // 仅用页面标题 + 前 80 行正文 + 附件 URL 计算页面内容哈希（不混入下载后才有的 contentSha256，防止每 12h 复查误判内容变更触发无限重拆与清空 AI 复核）
  const attPart = attachments
    .slice(0, 16)
    .map((a) => a.url)
    .join('|');
  const payload = `${title}\n${lines.slice(0, 80).join('\n')}\n${attPart}`;
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

function pickLaterExtendedDeadline(
  existing: Pick<Announcement, 'isExtended' | 'regEndAt' | 'supplements'>,
  freshEndAt: string | null
): { regEndAt: string | null; isExtended: boolean } {
  let best = freshEndAt;
  let extended = Boolean(existing.isExtended);
  const candidates: string[] = [];
  if (existing.isExtended && existing.regEndAt) candidates.push(existing.regEndAt);
  for (const s of existing.supplements || []) {
    if (s.kind === 'extend' && s.detectedNewDeadline) {
      candidates.push(s.detectedNewDeadline);
    }
  }
  for (const c of candidates) {
    if (!best || c > best) {
      best = c;
      extended = true;
    }
  }
  return { regEndAt: best, isExtended: extended };
}

function makeProfileHash(profile: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(profile || {})).digest('hex').slice(0, 16);
}

function normalizeOrgForLink(org: string): string {
  return (org || '')
    .replace(/^(?:关于公布|关于|202\d年度?)/g, '')
    .replace(/(?:公开招聘|招聘|选聘|引才|工作人员|人员|公告|简章|通知|所属事业单位).*$/g, '')
    .replace(/[\s（）()【】\[\]“”"']/g, '')
    .trim();
}

function extractYearTag(title: string): string {
  const m = (title || '').match(/(202\d)/);
  return m ? m[1] : '';
}

function repairTitleFromDetailHtml(listTitle: string, html: string): string {
  const cleanedList = cleanDiscoveredTitle(listTitle);
  const looksTruncated = /(\.{2,}|…)$/.test(cleanedList) || cleanedList.length < 14;

  try {
    const $ = cheerio.load(html);
    const metaTitle =
      $('meta[name="ArticleTitle"]').attr('content') ||
      $('meta[property="og:title"]').attr('content') ||
      '';
    const headingSelectors = [
      'h1',
      '.article-title',
      '.art-title',
      '.news_title',
      '.detail-title',
      '.title h2',
      '.content-title',
      '#title',
    ];
    let candidate = cleanDiscoveredTitle(metaTitle);
    if (!candidate || candidate.length < 8) {
      for (const sel of headingSelectors) {
        const txt = cleanDiscoveredTitle($(sel).first().text());
        if (txt.length >= 8 && txt.length <= 120 && !/(首页|网站地图|政务公开|信息公开)/.test(txt)) {
          candidate = txt;
          break;
        }
      }
    }
    if (!candidate || candidate.length < 8) {
      const pageTitle = cleanDiscoveredTitle(($('title').first().text() || '').split(/[-_|｜—–]/)[0] || '');
      if (pageTitle.length >= 10 && pageTitle.length <= 120) {
        candidate = pageTitle;
      }
    }

    if (candidate && candidate.length >= 8) {
      if (looksTruncated && candidate.length > cleanedList.length) {
        return candidate;
      }
      // 若详情页标题包含列表标题前缀且更完整，采用详情页标题
      const prefix = cleanedList.replace(/(\.{2,}|…)$/, '').slice(0, 14);
      if (prefix.length >= 8 && candidate.includes(prefix) && candidate.length > cleanedList.length) {
        return candidate;
      }
    }
  } catch {
    // ignore parse error
  }
  return cleanedList;
}

function looksLikeDetailSpaOrWaf(status: number, html: string, lineCount: number): boolean {
  if (status === 412 || status === 521 || status === 403) return true;
  if (!html || html.length < 240) return true;
  if (lineCount < 4) {
    if (/(id=["'](?:app|root|__next)["']|__INITIAL_STATE__|__NUXT__|window\._\$|__jsl_clearance)/i.test(html)) {
      return true;
    }
  }
  return false;
}

function mergeAttachmentsUnion(
  primary: AttachmentInfo[],
  secondary: AttachmentInfo[]
): AttachmentInfo[] {
  const byUrl = new Map<string, AttachmentInfo>();
  for (const a of primary || []) {
    if (a?.url) byUrl.set(a.url, { ...a });
  }
  for (const b of secondary || []) {
    if (!b?.url) continue;
    const prev = byUrl.get(b.url);
    if (!prev) {
      byUrl.set(b.url, { ...b });
    } else if (prev.parseStatus !== 'parsed' && b.parseStatus === 'parsed') {
      byUrl.set(b.url, { ...prev, ...b });
    } else if (!prev.contentSha256 && b.contentSha256) {
      byUrl.set(b.url, { ...prev, contentSha256: b.contentSha256 });
    }
  }
  return Array.from(byUrl.values()).slice(0, 24);
}

const LAYER_AUTHORITY: Record<string, number> = {
  provincial: 100,
  city: 95,
  county: 90,
  university: 88,
  hospital: 88,
  soe: 85,
  aggregator: 30,
};

function makeId(seed: string): string {
  return crypto.createHash('sha1').update(seed).digest('hex').slice(0, 16);
}

function buildPlainSummary(
  org: string,
  headcount: number | null,
  regRawText: string,
  isRolling: boolean
): string {
  const parts: string[] = [];
  if (org) parts.push(`招录单位：${org}`);
  if (headcount) parts.push(`计划招 ${headcount} 人`);
  if (isRolling) parts.push('长期有效/招满即止');
  else if (regRawText) parts.push(regRawText.slice(0, 65));
  return parts.join(' ｜ ');
}

export interface CrawlRunOptions {
  mode: 'full' | 'fast' | 'single';
  singleSourceId?: string;
  onlyCity?: string;
  skipBackgroundEnrich?: boolean;
  ignoreBackoff?: boolean;
}

interface FollowupCandidate {
  title: string;
  url: string;
  publishDate?: string;
  city: string;
  sourceId: string;
  sourceName: string;
}

export class CrawlEngine {
  private cancelled = false;
  private startingCrawl = false;
  private crawlPromise: Promise<CrawlProgress> | null = null;
  private enrichCancelled = false;
  private enrichPromise: Promise<EnrichProgress> | null = null;
  private aiQueueRunning = false;
  private aiRefinementPromise: Promise<void> | null = null;
  private aiNegativeCache = new Set<string>();
  private discoveredFollowups: FollowupCandidate[] = [];

  private progress: CrawlProgress = {
    running: false,
    phase: 'idle',
    phaseLabel: '待命',
    totalSources: 0,
    completedSources: 0,
    successSources: 0,
    failedSources: 0,
    newFound: 0,
    activeFound: 0,
    matchedNewFound: 0,
    currentSourceName: '',
    startedAt: null,
  };
  private enrichProgress: EnrichProgress = {
    running: false,
    total: 0,
    completed: 0,
    parsedPositions: 0,
    currentTitle: '',
  };

  constructor(
    private db: RadarDatabase,
    private getSources: () => SourceConfig[],
    private getSettings: () => AppSettings,
    private onProgress: (p: CrawlProgress) => void,
    private onBatchUpdated: () => void,
    private onEnrichProgress?: (p: EnrichProgress) => void
  ) {}

  getProgress(): CrawlProgress {
    return { ...this.progress };
  }

  getEnrichProgress(): EnrichProgress {
    return { ...this.enrichProgress };
  }

  cancel(): void {
    if (this.progress.running) {
      this.cancelled = true;
    }
    if (this.enrichProgress.running) {
      this.enrichCancelled = true;
    }
  }

  cancelEnrich(): void {
    if (this.enrichProgress.running) {
      this.enrichCancelled = true;
    }
  }

  async waitForIdle(): Promise<void> {
    this.cancel();
    for (const p of [this.crawlPromise, this.enrichPromise, this.aiRefinementPromise]) {
      if (p) {
        try {
          await p;
        } catch {
          // ignore
        }
      }
    }
  }

  private emitProgress(patch: Partial<CrawlProgress>): void {
    this.progress = { ...this.progress, ...patch };
    this.onProgress({ ...this.progress });
  }

  private emitEnrichProgress(patch: Partial<EnrichProgress>): void {
    this.enrichProgress = { ...this.enrichProgress, ...patch };
    if (this.onEnrichProgress) {
      this.onEnrichProgress({ ...this.enrichProgress });
    }
  }

  private findSourceById(sourceId: string): SourceConfig | undefined {
    return this.getSources().find((s) => s.id === sourceId);
  }

  /**
   * 3 档优先级分层调度：
   * - 启动前互斥等待后台拆表停稳，防止并发写冲突；
   * - 增量跳过已知 URL 与所有 altSources 转发链接，新发现文章绝对优先于 12h 复查；
   * - 长尾连续失败 >=5 次且 24h 内已试过的 priority=3 源自动退避。
   */
  async run(options: CrawlRunOptions = { mode: 'full' }): Promise<CrawlProgress> {
    if (this.progress.running || this.startingCrawl) return this.getProgress();
    const execPromise = this.runInternal(options);
    this.crawlPromise = execPromise.finally(() => {
      if (this.crawlPromise === execPromise) this.crawlPromise = null;
    });
    return this.crawlPromise;
  }

  private async runInternal(options: CrawlRunOptions = { mode: 'full' }): Promise<CrawlProgress> {
    this.startingCrawl = true;
    this.cancelled = false;
    this.discoveredFollowups = [];

    const enabledCount = this.getSources().filter((s) => s.enabled).length;
    const startingLabel =
      options.mode === 'fast'
        ? '正在启动极速刷新...'
        : options.mode === 'single'
        ? '正在核查单站...'
        : `正在启动全省 ${enabledCount || 290} 站全量巡检...`;

    // 立即发出 running=true，确保用户在后台拆表暂停等待期也能秒级看到反馈（告别点刷新无反应假象）
    this.emitProgress({
      running: true,
      phase: 'tier1',
      phaseLabel: this.enrichPromise ? '正在暂停后台拆表并切换至刷新...' : startingLabel,
      totalSources: 0,
      completedSources: 0,
      successSources: 0,
      failedSources: 0,
      newFound: 0,
      activeFound: 0,
      matchedNewFound: 0,
      currentSourceName: '',
      startedAt: new Date().toISOString(),
    });

    try {
      // 互斥协调：若后台拆表正在跑，先暂停并等它退出当前批次再开爬
      if (this.enrichPromise) {
        this.cancelEnrich();
        try {
          await this.enrichPromise;
        } catch {
          // ignore
        }
      }

      if (this.cancelled) {
        this.emitProgress({
          running: false,
          phase: 'cancelled',
          phaseLabel: '已手动停止',
          currentSourceName: '',
        });
        return this.getProgress();
      }

      const settings = this.getSettings();
      const mainProfile = this.db.getCandidateProfile();
      const profileActive = hasConfiguredProfile(mainProfile);
      const allSources = this.getSources();
      let enabled = allSources.filter((s) => s.enabled);

      if (options.mode === 'single' && options.singleSourceId) {
        enabled = allSources.filter((s) => s.id === options.singleSourceId);
      } else if (options.onlyCity) {
        enabled = enabled.filter((s) => s.city === options.onlyCity || s.city === '省直');
      }

      // 检查是否有活跃“已报名/待考”记录，开启时顺带捕捉同城/同源考务后续通知（O02）
      const activeTrackers = this.db
        .listApplicationTrackers()
        .filter((t) =>
          ['applied_review', 'wait_payment', 'paid_exam', 'written_done', 'interview'].includes(t.stage)
        );
      const captureFollowups = activeTrackers.length > 0;

      // 长尾死源 24h 自动退避（仅跳过 priority=3 且连续失败>=5 的源；单源维护测验不退避）
      if (options.mode !== 'single' && !options.ignoreBackoff) {
        const healthMap = new Map(this.db.getAllSourceHealth().map((h) => [h.sourceId, h]));
        const nowMs = Date.now();
        enabled = enabled.filter((s) => {
          if (s.priority < 3) return true;
          const h = healthMap.get(s.id);
          if (!h || h.consecutiveFailures < 5 || !h.lastRunAt) return true;
          const elapsedH = (nowMs - new Date(h.lastRunAt).getTime()) / 3_600_000;
          return elapsedH >= 24;
        });
      }

      const favSet = new Set(settings.favoriteCities || []);
      const tier1: SourceConfig[] = [];
      const tier2: SourceConfig[] = [];
      const tier3: SourceConfig[] = [];

      for (const s of enabled) {
        if (s.layer === 'provincial' || favSet.has(s.city)) {
          tier1.push(s);
        } else if (s.priority <= 2 || s.layer !== 'county') {
          tier2.push(s);
        } else {
          tier3.push(s);
        }
      }

      const allPhases: { key: 'tier1' | 'tier2' | 'tier3'; label: string; items: SourceConfig[] }[] = [
        { key: 'tier1', label: '第 1 梯队：省级母源与重点关注城市', items: tier1 },
        { key: 'tier2', label: '第 2 梯队：全省 16 市、高校、医院与央国企', items: tier2 },
        { key: 'tier3', label: '第 3 梯队：全省 136 区县长尾全覆盖巡检', items: tier3 },
      ];
      const phases: { key: 'tier1' | 'tier2' | 'tier3'; label: string; items: SourceConfig[] }[] =
        options.mode === 'fast'
          ? [{ key: 'tier1', label: '极速刷新（省级母源与重点关注城市）', items: tier1.length ? tier1 : enabled.slice(0, 45) }]
          : allPhases.filter((p) => p.items.length > 0);

      const totalSources = phases.reduce((acc, p) => acc + p.items.length, 0);
      const concurrency = Math.max(4, Math.min(24, settings.concurrency || 12));

      this.emitProgress({
        running: true,
        phase: phases[0]?.key || 'tier1',
        phaseLabel: phases[0]?.label || '准备刷新',
        totalSources,
        completedSources: 0,
        successSources: 0,
        failedSources: 0,
        newFound: 0,
        activeFound: 0,
        matchedNewFound: 0,
        currentSourceName: '',
        startedAt: this.progress.startedAt || new Date().toISOString(),
      });

      this.db.recalculateAllStatuses();
      const knownUrls = this.db.getKnownUrlIndex();
      const ambiguousForAi: string[] = [];

      for (const ph of phases) {
        if (this.cancelled) break;
        this.emitProgress({ phase: ph.key, phaseLabel: ph.label });

        let cursor = 0;
        const workers = Array.from({ length: Math.min(concurrency, ph.items.length) }, async () => {
          while (!this.cancelled) {
            const idx = cursor++;
            if (idx >= ph.items.length) break;
            const src = ph.items[idx];
            this.emitProgress({ currentSourceName: src.name });
            await this.processSingleSource(
              src,
              settings,
              knownUrls,
              captureFollowups,
              profileActive ? mainProfile : null,
              ambiguousForAi
            );
          }
        });

        await Promise.all(workers);
        this.db.saveToDisk();
        this.onBatchUpdated();
      }

      this.linkSupplementNotices();
      this.db.recalculateAllStatuses();
      if (!this.cancelled || this.progress.completedSources > 0) {
        this.db.saveLastCrawlMeta({
          finishedAt: new Date().toISOString(),
          mode: options.mode,
          completedSources: this.progress.completedSources,
          successSources: this.progress.successSources,
          totalSources: this.progress.totalSources,
          newFound: this.progress.newFound,
        });
      }
      await this.db.waitForPersisted();
      this.onBatchUpdated();

      this.emitProgress({
        running: false,
        phase: this.cancelled ? 'cancelled' : 'done',
        phaseLabel: this.cancelled
          ? '已手动停止'
          : options.mode === 'fast'
          ? '极速刷新完成'
          : '全量巡检完成',
        currentSourceName: '',
      });

      // 后台低速异步处理疑难 AI 截止时间增强（不阻塞爬虫，单次最多 20 篇、并发 2）
      if (!this.cancelled && settings.aiEnabled && ambiguousForAi.length > 0) {
        void this.runBackgroundAiRefinement(ambiguousForAi.slice(0, 20));
      }

      // 第 2 阶段：首屏出炉后后台静默拆解在报公告的 Excel/Word/PDF/ZIP 岗位表
      if (!this.cancelled && !options.skipBackgroundEnrich) {
        void this.enrichPendingAnnouncements({ limit: 80 });
      }

      return this.getProgress();
    } catch (err) {
      this.emitProgress({
        running: false,
        phase: 'done',
        phaseLabel: '刷新中断',
        currentSourceName: '',
      });
      throw err;
    } finally {
      this.startingCrawl = false;
    }
  }

  private async processSingleSource(
    source: SourceConfig,
    settings: AppSettings,
    knownUrls: Map<string, { id: string; status: Announcement['status']; lastCheckedAt: string }>,
    captureFollowups: boolean,
    mainProfile: CandidateProfile | null,
    ambiguousForAi: string[]
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const prevHealth = this.db.getSourceHealth(source.id);

    try {
      const { links, httpStatus, latencyMs } = await discoverSourceLinks(
        source,
        settings.bypassProxyForDomestic,
        { captureFollowups, isCancelled: () => this.cancelled }
      );

      let activeInSource = 0;
      let newInSource = 0;
      let matchedNewInSource = 0;

      // 分离 O02 考后跟踪通知 与 常规招聘链接
      const brandNewLinks: DiscoveredLink[] = [];
      const recheckLinks: DiscoveredLink[] = [];

      for (const link of links) {
        if (link.isPostExamFollowup) {
          this.discoveredFollowups.push({
            title: link.title,
            url: link.url,
            publishDate: link.dateHint,
            city: source.city,
            sourceId: source.id,
            sourceName: source.name,
          });
          continue;
        }
        const existing = knownUrls.get(link.url);
        if (!existing) {
          brandNewLinks.push(link);
        } else {
          const ageH = (Date.now() - new Date(existing.lastCheckedAt).getTime()) / 3_600_000;
          if (existing.status !== 'expired' && ageH > 12) {
            recheckLinks.push(link);
          }
        }
      }

      // 新发现文章严格排在 12h 复查之前，单源预算提升到 20 篇 & 30s
      const toInspect = [...brandNewLinks, ...recheckLinks].slice(0, 20);
      const sourceDeadline = Date.now() + 30_000;

      for (const link of toInspect) {
        if (this.cancelled || Date.now() > sourceDeadline) break;
        const parsed = await this.inspectArticle(link, source, settings);
        if (!parsed) continue;
        const { isNew, announcement } = this.upsertWithDedup(parsed, source);
        knownUrls.set(announcement.url, {
          id: announcement.id,
          status: announcement.status,
          lastCheckedAt: announcement.lastCheckedAt,
        });
        knownUrls.set(link.url, {
          id: announcement.id,
          status: announcement.status,
          lastCheckedAt: announcement.lastCheckedAt,
        });

        if (isNew) {
          newInSource += 1;
          if (!announcement.isHidden && announcement.status !== 'expired') {
            if (!mainProfile) {
              matchedNewInSource += 1;
            } else {
              const ev = evaluateAnnouncementFit(announcement, mainProfile);
              if (ev.fitLevel === 'match' || ev.fitLevel === 'maybe') {
                matchedNewInSource += 1;
              }
            }
          }
        }
        if (!announcement.isHidden && announcement.status !== 'expired') {
          activeInSource += 1;
        }
        if (
          settings.aiEnabled &&
          announcement.status === 'needs_verify' &&
          !announcement.isHidden &&
          !announcement.aiEnhanced &&
          !this.aiNegativeCache.has(announcement.contentHash || announcement.id)
        ) {
          ambiguousForAi.push(announcement.id);
        }
      }

      const health: SourceHealth = {
        sourceId: source.id,
        lastRunAt: nowIso,
        lastOkAt: httpStatus >= 200 && httpStatus < 400 ? nowIso : prevHealth?.lastOkAt || null,
        status: httpStatus >= 200 && httpStatus < 400 ? (links.length > 0 ? 'ok' : 'warn') : 'error',
        httpStatus,
        latencyMs,
        foundCount: links.length,
        activeCount: activeInSource,
        errorMessage: httpStatus >= 400 ? `HTTP ${httpStatus}` : null,
        consecutiveFailures: httpStatus >= 200 && httpStatus < 400 ? 0 : (prevHealth?.consecutiveFailures || 0) + 1,
      };
      if (!this.cancelled) {
        this.db.upsertSourceHealth(health);
      }

      this.emitProgress({
        completedSources: this.progress.completedSources + 1,
        successSources: this.progress.successSources + (health.status !== 'error' ? 1 : 0),
        failedSources: this.progress.failedSources + (health.status === 'error' ? 1 : 0),
        newFound: this.progress.newFound + newInSource,
        activeFound: this.progress.activeFound + activeInSource,
        matchedNewFound: (this.progress.matchedNewFound || 0) + matchedNewInSource,
      });
    } catch (err) {
      if (this.cancelled) return;
      const msg = err instanceof Error ? err.message : String(err);
      const health: SourceHealth = {
        sourceId: source.id,
        lastRunAt: nowIso,
        lastOkAt: prevHealth?.lastOkAt || null,
        status: 'error',
        httpStatus: null,
        latencyMs: null,
        foundCount: 0,
        activeCount: 0,
        errorMessage: msg.slice(0, 140),
        consecutiveFailures: (prevHealth?.consecutiveFailures || 0) + 1,
      };
      this.db.upsertSourceHealth(health);
      this.emitProgress({
        completedSources: this.progress.completedSources + 1,
        failedSources: this.progress.failedSources + 1,
      });
    }
  }

  /**
   * 详情页统一抓取器（支持 SPA / WAF 自动升档隐身浏览器渲染，防止重拆/AI 复核时抓到空壳抹掉已有解析 R2-B3）
   */
  private async fetchDetailPage(
    url: string,
    source: SourceConfig | undefined,
    settings: AppSettings,
    timeoutMs = 8500
  ): Promise<{ resp: Awaited<ReturnType<typeof smartFetch>>; lines: string[] }> {
    const fetchOpts = {
      timeoutMs,
      bypassProxy: settings.bypassProxyForDomestic,
      encoding: source?.encoding || ('auto' as const),
      allowLegacyTls: Boolean(source?.allowLegacyTls),
      allowHttpFallback: Boolean(source?.allowHttpFallback),
    };
    const needSpa = Boolean(source?.requiresBrowser || source?.adapter === 'spa_browser');
    let resp = needSpa
      ? await renderSpaPage(url, Math.max(13000, timeoutMs + 4000), Boolean(source?.allowLegacyTls))
      : await smartFetch(url, fetchOpts);
    let lines = resp.body ? htmlToStructuredLines(resp.body) : [];
    if (!needSpa && looksLikeDetailSpaOrWaf(resp.status, resp.body, lines.length)) {
      try {
        const spaResp = await renderSpaPage(url, 13000, Boolean(source?.allowLegacyTls));
        if (spaResp.status >= 200 && spaResp.status < 400 && spaResp.body) {
          resp = spaResp;
          lines = htmlToStructuredLines(resp.body);
        }
      } catch {
        // keep original resp
      }
    }
    return { resp, lines };
  }

  private async inspectArticle(
    link: DiscoveredLink,
    source: SourceConfig,
    settings: AppSettings
  ): Promise<Announcement | null> {
    try {
      if (isDirectoryIndexUrl(link.url)) return null;
      const { resp, lines } = await this.fetchDetailPage(link.url, source, settings, 8500);

      if (resp.status < 200 || resp.status >= 400 || !resp.body) return null;
      if (isDirectoryIndexUrl(resp.finalUrl)) return null;

      // 详情页标题修复 + 二次阶段初筛（拦截列表被截断掩盖的拟聘/面试噪音）
      const repairedTitle = repairTitleFromDetailHtml(link.title, resp.body);
      const now = new Date();
      const noticeStage = classifyNoticeStage(repairedTitle, now);
      if (noticeStage === 'post_exam_noise' || noticeStage === 'irrelevant') {
        return null;
      }

      const plainText = lines.join('\n');
      const publishDate = extractPublishDate(plainText, resp.finalUrl, now, link.dateHint);

      let deadline = extractRegistrationDeadline(lines, publishDate, now);
      if (noticeStage === 'cancel_adjust' && !deadline.regEndAt) {
        deadline = { ...deadline, status: 'expired' };
      }

      const catRes = classifyEmploymentCategories(repairedTitle, plainText, source);
      const geo = inferCityAndCounty(repairedTitle, plainText, source.city, source.county);
      const headcount = extractHeadcount(repairedTitle, plainText);
      const organization = extractOrganization(repairedTitle, source.name);

      // 第 1 阶段零延迟提炼：正文门槛 + 网页内嵌岗位表 + 附件/内嵌长图清单 + 考务日程
      const htmlPositions = extractHtmlTablesPositions(resp.body);
      const attachments = extractAttachmentLinks(resp.body, resp.finalUrl);
      const examSchedule = extractExamSchedule(lines, resp.body, resp.finalUrl, publishDate);
      const contentHash = makeContentHash(repairedTitle, lines, attachments);
      const requirements = extractAnnouncementRequirements(
        repairedTitle,
        lines,
        htmlPositions.length > 0
      );
      const coverage = computeTableCoverage(attachments, htmlPositions, htmlPositions.length > 0);
      requirements.tableCoverage = coverage;

      const hasPendingPosAtt = attachments.some(
        (a) => a.isPositionTable && a.parseStatus === 'pending'
      );
      const enrichmentVersion =
        deadline.status === 'expired' || !hasPendingPosAtt ? CURRENT_PARSER_VERSION : 1;
      const parseState =
        deadline.status === 'expired'
          ? 'complete'
          : hasPendingPosAtt
          ? 'pending'
          : coverage === 'partial' || coverage === 'truncated'
          ? 'partial'
          : 'complete';

      const isHidden = noticeStage === 'cancel_adjust' && !deadline.regEndAt;
      const hideReason = isHidden ? '岗位核减/取消变更通知' : '';
      const summary = buildPlainSummary(organization, headcount, deadline.regRawText, deadline.isRolling);
      const fingerprint = buildNoticeFingerprint(repairedTitle, geo.city);
      const nowIso = now.toISOString();

      return {
        id: makeId(resp.finalUrl),
        fingerprint,
        title: repairedTitle,
        url: resp.finalUrl,
        sourceId: source.id,
        sourceName: source.name,
        sourceLayer: source.layer,
        city: geo.city,
        county: geo.county,
        organization,
        publishDate,
        regStartAt: deadline.regStartAt,
        regEndAt: deadline.regEndAt,
        regRawText: deadline.regRawText,
        isRolling: deadline.isRolling,
        status: deadline.status,
        categories: catRes.categories,
        primaryCategory: catRes.primaryCategory,
        headcount,
        summary,
        isExtended: false,
        supplements: [],
        altSources: [],
        requirements,
        attachments,
        positions: htmlPositions,
        enrichmentVersion,
        parseState,
        contentHash,
        isHidden,
        hideReason,
        aiReview: null,
        examSchedule,
        ocrText: '',
        ocrStatus: 'none',
        isBookmarked: false,
        isRead: false,
        isApplied: false,
        userNote: '',
        firstSeenAt: nowIso,
        lastCheckedAt: nowIso,
        aiEnhanced: false,
      };
    } catch {
      return null;
    }
  }

  /**
   * 后台限流 AI 疑难公告截止时间补全（并发 <=2，不阻塞主刷新，带负向缓存）
   */
  private runBackgroundAiRefinement(ids: string[]): Promise<void> {
    if (this.aiQueueRunning || ids.length === 0) return Promise.resolve();
    const task = this.runBackgroundAiRefinementInternal(ids);
    this.aiRefinementPromise = task.finally(() => {
      if (this.aiRefinementPromise === task) this.aiRefinementPromise = null;
    });
    return this.aiRefinementPromise;
  }

  private async runBackgroundAiRefinementInternal(ids: string[]): Promise<void> {
    this.aiQueueRunning = true;
    try {
      const settings = this.getSettings();
      if (!settings.aiEnabled || !settings.aiApiKey) return;
      let cursor = 0;
      const workers = Array.from({ length: Math.min(2, ids.length) }, async () => {
        while (!this.cancelled) {
          const idx = cursor++;
          if (idx >= ids.length) break;
          const id = ids[idx];
          const item = this.db.getAnnouncementById(id);
          if (!item || item.status !== 'needs_verify' || item.aiEnhanced) continue;
          const cacheKey = item.contentHash || item.id;
          if (this.aiNegativeCache.has(cacheKey)) continue;

          try {
            const src = this.findSourceById(item.sourceId);
            const { resp, lines } = await this.fetchDetailPage(item.url, src, settings, 8000);
            const plainText =
              resp.status >= 200 && resp.status < 400 && resp.body
                ? lines.join('\n')
                : [item.summary, item.regRawText, ...(item.requirements?.rawExcerpts || [])].join('\n');

            const ai = await refineAmbiguousNoticeWithAI(item.title, plainText, item.publishDate, settings);
            if (!ai || (!ai.regEndAt && !ai.isRolling)) {
              this.aiNegativeCache.add(cacheKey);
              continue;
            }
            const newStart = ai.regStartAt ?? item.regStartAt;
            const newEnd = ai.regEndAt ?? item.regEndAt;
            const newRolling = Boolean(ai.isRolling || item.isRolling);
            const nextStatus = computeRegistrationStatus(newStart, newEnd, newRolling);
            this.db.updateEnrichment(item.id, {
              regStartAt: newStart,
              regEndAt: newEnd,
              isRolling: newRolling,
              regRawText: item.regRawText + (newEnd ? `（AI 辅助识别截止：${newEnd}）` : ''),
              status: nextStatus,
              aiEnhanced: true,
            });
          } catch {
            this.aiNegativeCache.add(cacheKey);
          }
        }
      });
      await Promise.all(workers);
      this.db.saveToDisk();
      this.onBatchUpdated();
    } finally {
      this.aiQueueRunning = false;
    }
  }

  /**
   * 第 2 阶段：后台静默补全正文门槛、地市纠偏、考务日程与隔离子进程岗位表拆解
   */
  async enrichPendingAnnouncements(opts: { limit?: number } = {}): Promise<EnrichProgress> {
    if (this.enrichPromise) return this.enrichPromise;
    this.enrichPromise = this.runEnrichInternal(opts).finally(() => {
      this.enrichPromise = null;
    });
    return this.enrichPromise;
  }

  private async runEnrichInternal(opts: { limit?: number }): Promise<EnrichProgress> {
    this.enrichCancelled = false;

    const settings = this.getSettings();
    const profile = this.db.getCandidateProfile();
    const profileActive = hasConfiguredProfile(profile);
    const favCities = new Set(settings.favoriteCities || []);

    const candidates = this.db.getAnnouncementsNeedingEnrichment(opts.limit ?? 120);
    if (candidates.length === 0) {
      return this.getEnrichProgress();
    }

    candidates.sort((a, b) => {
      const aRej = profileActive && a.requirements && evaluateAnnouncementFit(a, profile).fitLevel === 'mismatch' ? 1 : 0;
      const bRej = profileActive && b.requirements && evaluateAnnouncementFit(b, profile).fitLevel === 'mismatch' ? 1 : 0;
      if (aRej !== bRej) return aRej - bRej;
      const aFav = favCities.has(a.city) ? 0 : 1;
      const bFav = favCities.has(b.city) ? 0 : 1;
      if (aFav !== bFav) return aFav - bFav;
      return (b.publishDate || '').localeCompare(a.publishDate || '');
    });

    this.emitEnrichProgress({
      running: true,
      total: candidates.length,
      completed: 0,
      parsedPositions: 0,
      currentTitle: candidates[0].title,
    });

    let cursor = 0;
    let completed = 0;
    let parsedPositions = 0;
    const workerCount = Math.min(4, candidates.length);

    const workers = Array.from({ length: workerCount }, async () => {
      while (!this.enrichCancelled) {
        const idx = cursor++;
        if (idx >= candidates.length) break;
        const item = candidates[idx];
        this.emitEnrichProgress({ currentTitle: item.title });
        try {
          const addedRows = await this.enrichOneInternal(item, settings, false);
          parsedPositions += addedRows;
        } catch {
          this.db.updateEnrichment(item.id, { parseState: 'failed' });
        }
        completed += 1;
        this.emitEnrichProgress({ completed, parsedPositions });
        if (completed % 4 === 0) {
          this.db.saveToDisk();
          this.onBatchUpdated();
        }
      }
    });

    await Promise.all(workers);
    await this.db.waitForPersisted();
    this.onBatchUpdated();
    this.emitEnrichProgress({
      running: false,
      currentTitle: '',
    });
    return this.getEnrichProgress();
  }

  /**
   * 单条公告手动强制重新拆解正文门槛、考务日程与岗位表附件
   */
  async enrichSingleAnnouncement(id: string): Promise<Announcement | null> {
    const item = this.db.getAnnouncementById(id);
    if (!item) return null;
    const settings = this.getSettings();
    await this.enrichOneInternal(item, settings, true);
    await this.db.waitForPersisted();
    this.onBatchUpdated();
    return this.db.getAnnouncementById(id);
  }

  private async enrichOneInternal(
    item: Announcement,
    settings: AppSettings,
    forceRefetch: boolean
  ): Promise<number> {
    const src = this.findSourceById(item.sourceId);
    const netOpts = {
      allowLegacyTls: Boolean(src?.allowLegacyTls),
      allowHttpFallback: Boolean(src?.allowHttpFallback),
    };
    const needsParserUpgrade = (item.enrichmentVersion || 0) < CURRENT_PARSER_VERSION;
    let requirements = item.requirements;
    let attachments = item.attachments || [];
    let positions = item.positions || [];
    let examSchedule = item.examSchedule;
    let contentHash = item.contentHash || '';
    let hasTableInBody = Boolean(requirements?.hasTableInBody);
    let bodyFetchedOk = false;
    let nextCity: string | undefined;
    let nextCounty: string | undefined;
    let nextRegStartAt: string | null | undefined;
    let nextRegEndAt: string | null | undefined;
    let nextRegRawText: string | undefined;
    let nextIsRolling: boolean | undefined;
    let nextStatus: Announcement['status'] | undefined;
    let latestLines: string[] = [];

    // 1. 算法版本升级、强制刷新或缺少门槛/日程时，重新抓正文、地市纠偏与网页表格（保留 SPA 隐身渲染能力）
    if (forceRefetch || needsParserUpgrade || !requirements || !examSchedule) {
      const { resp, lines } = await this.fetchDetailPage(item.url, src, settings, 9000);
      if (resp.status >= 200 && resp.status < 400 && resp.body) {
        bodyFetchedOk = true;
        latestLines = lines;
        const plainText = lines.join('\n');
        const htmlPositions = extractHtmlTablesPositions(resp.body);
        hasTableInBody = htmlPositions.length > 0;
        const freshAttachments = extractAttachmentLinks(resp.body, resp.finalUrl);
        // 保留已合并的跨源附件（避免重抓丢失官方表）
        attachments = forceRefetch
          ? freshAttachments
          : mergeAttachmentsUnion(freshAttachments, attachments);
        requirements = extractAnnouncementRequirements(item.title, lines, hasTableInBody);
        examSchedule = extractExamSchedule(lines, resp.body, resp.finalUrl, item.publishDate);
        positions = htmlPositions;

        // 顺带执行 v2 地市纠偏与新版截止时间复算
        const geo = inferCityAndCounty(item.title, plainText, src?.city || item.city, src?.county || '');
        if (geo.city && (geo.city !== item.city || geo.county !== item.county)) {
          nextCity = geo.city;
          nextCounty = geo.county;
        }
        const dl = extractRegistrationDeadline(lines, item.publishDate);
        if (dl.regEndAt || dl.isRolling || item.status === 'needs_verify') {
          nextRegStartAt = dl.regStartAt ?? item.regStartAt;
          const preserved = pickLaterExtendedDeadline(item, dl.regEndAt ?? item.regEndAt);
          nextRegEndAt = preserved.regEndAt;
          nextRegRawText = dl.regRawText || item.regRawText;
          nextIsRolling = dl.isRolling;
          nextStatus = computeRegistrationStatus(nextRegStartAt, nextRegEndAt, nextIsRolling);
        }
      } else if (!requirements) {
        throw new Error(`拉取正文失败 (HTTP ${resp.status})`);
      }
    }

    // 2. 算法升级或强制刷新时，重拆全部岗位表附件（现已支持 zip/pdf/other 魔数嗅探）
    const shouldReParseAllAtts = forceRefetch || needsParserUpgrade;
    const preparedAttachments = shouldReParseAllAtts
      ? attachments.map((a) =>
          a.isPositionTable && a.ext !== 'image'
            ? { ...a, parseStatus: 'pending' as const, parsedRowCount: 0, errorHint: undefined }
            : a
        )
      : attachments.map((a) =>
          a.isPositionTable && a.parseStatus === 'retryable_failure'
            ? { ...a, parseStatus: 'pending' as const, errorHint: undefined }
            : a
        );

    const pendingAtts = preparedAttachments.filter(
      (a) => a.isPositionTable && a.parseStatus === 'pending'
    );
    let coverage = computeTableCoverage(preparedAttachments, positions, hasTableInBody);

    const prevAttShaByUrl = new Map<string, string>();
    for (const a of item.attachments || []) {
      if (a.url && a.contentSha256) prevAttShaByUrl.set(a.url, a.contentSha256);
    }

    if (pendingAtts.length > 0) {
      const attRes = await downloadAndParseAttachments(
        preparedAttachments,
        item.url,
        settings.bypassProxyForDomestic,
        hasTableInBody,
        netOpts
      );
      attachments = attRes.attachments;
      coverage = attRes.coverage;
      if (attRes.positions.length > 0) {
        const reparsedSources = new Set(attRes.positions.map((p) => p.sourceName));
        const keptOld = positions.filter((p) => !reparsedSources.has(p.sourceName));
        positions =
          keptOld.length > 0 ? [...keptOld, ...attRes.positions].slice(0, 2000) : attRes.positions;
      }
      // 仅合并非数据行的简章/表前说明通用条件，严禁单行岗位污染公告门槛（H02）
      if (attRes.extraTextLines.length > 0 && requirements) {
        const extraReq = extractAnnouncementRequirements(
          item.title,
          attRes.extraTextLines,
          positions.length > 0
        );
        requirements = mergeRequirements(requirements, extraReq);
      }
    }

    // 仅在真正重抓到正文行时更新页面 contentHash；单独检测已下载附件 SHA-256 是否有实质变化（原地换表才清空 AI 复核）
    if (latestLines.length > 0) {
      contentHash = makeContentHash(item.title, latestLines, attachments);
    }
    const attachmentReplaced = attachments.some((a) => {
      const prevSha = prevAttShaByUrl.get(a.url);
      return Boolean(prevSha && a.contentSha256 && prevSha !== a.contentSha256);
    });

    if (requirements) {
      requirements = { ...requirements, tableCoverage: coverage };
    }

    const contentChanged =
      attachmentReplaced || Boolean(item.contentHash && contentHash && item.contentHash !== contentHash);
    const posAtts = attachments.filter((a) => a.isPositionTable);
    const allPosAttsFailed =
      posAtts.length > 0 &&
      posAtts.every((a) => a.parseStatus === 'failed' || a.parseStatus === 'retryable_failure');

    const parseState =
      !bodyFetchedOk && needsParserUpgrade
        ? 'failed'
        : allPosAttsFailed && positions.length === 0
        ? 'failed'
        : coverage === 'partial' || coverage === 'truncated'
        ? 'partial'
        : 'complete';

    this.db.updateEnrichment(item.id, {
      requirements,
      attachments,
      positions,
      examSchedule,
      city: nextCity,
      county: nextCounty,
      regStartAt: nextRegStartAt,
      regEndAt: nextRegEndAt,
      regRawText: nextRegRawText,
      isRolling: nextIsRolling,
      status: nextStatus,
      enrichmentVersion: parseState === 'failed' ? item.enrichmentVersion || 1 : CURRENT_PARSER_VERSION,
      parseState,
      contentHash: contentHash || undefined,
      clearAiReview: contentChanged,
    });
    return positions.length;
  }

  /**
   * Windows 本机免付费 WinRT OCR 识图增强（H08）
   * - 仅解析该公告内嵌长图或图片附件，绝不覆写用户 manualSchedule，绝不单独用于淘汰公告
   */
  async runLocalOcrForAnnouncement(id: string): Promise<{
    ok: boolean;
    ocrText: string;
    capability: OcrCapabilityInfo;
    announcement: Announcement | null;
    message: string;
  }> {
    const capability = await probeLocalOcrCapability(false);
    const item = this.db.getAnnouncementById(id);
    if (!item) {
      return { ok: false, ocrText: '', capability, announcement: null, message: '未找到该公告记录' };
    }
    if (!capability.available) {
      return {
        ok: false,
        ocrText: item.ocrText || '',
        capability,
        announcement: item,
        message: capability.reason || '当前系统未安装中文离线识图组件，请直接在放大灯箱中查看原图',
      };
    }

    const imageAtts = (item.attachments || []).filter((a) => a.ext === 'image').slice(0, 4);
    if (imageAtts.length === 0) {
      return {
        ok: false,
        ocrText: item.ocrText || '',
        capability,
        announcement: item,
        message: '本篇公告未发现可识别的招聘长图或图片附件',
      };
    }

    const settings = this.getSettings();
    const src = this.findSourceById(item.sourceId);
    const chunks: string[] = [];
    const hashParts: string[] = [];

    for (const img of imageAtts) {
      try {
        const bin = await smartFetchBinary(img.url, {
          timeoutMs: 14000,
          maxBytes: 12_000_000,
          referer: img.sourcePageUrl || item.url,
          bypassProxy: settings.bypassProxyForDomestic,
          allowLegacyTls: Boolean(src?.allowLegacyTls),
          allowHttpFallback: Boolean(src?.allowHttpFallback),
        });
        if (bin.status < 200 || bin.status >= 400 || bin.buffer.length < 1024) continue;
        const imgHash = crypto.createHash('sha256').update(bin.buffer).digest('hex').slice(0, 16);
        hashParts.push(imgHash);
        const ct = (bin.headers['content-type'] || '').toLowerCase();
        const urlExtMatch = img.url.split('?')[0].match(/\.(webp|png|jpe?g|bmp)$/i);
        const extHint = ct.includes('webp')
          ? 'webp'
          : ct.includes('jpeg') || ct.includes('jpg')
          ? 'jpg'
          : ct.includes('bmp')
          ? 'bmp'
          : ct.includes('png')
          ? 'png'
          : urlExtMatch
          ? urlExtMatch[1].toLowerCase()
          : 'png';
        const ocrRes = await runLocalOcrOnImageBuffer(bin.buffer, extHint);
        if (ocrRes.ok && ocrRes.text.trim()) {
          chunks.push(ocrRes.text.trim());
        }
      } catch {
        // continue next image
      }
    }

    const combinedText = chunks.join('\n\n').trim();
    if (!combinedText) {
      this.db.updateEnrichment(id, { ocrStatus: 'failed' });
      await this.db.waitForPersisted();
      return {
        ok: false,
        ocrText: '',
        capability,
        announcement: this.db.getAnnouncementById(id),
        message: '未能从图片中提取到清晰文字，建议直接点击图片放大查看',
      };
    }

    const ocrLines = combinedText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const ocrHash = crypto.createHash('sha256').update(hashParts.join('|') || combinedText).digest('hex').slice(0, 20);

    // 仅在原公告截止时间待核实时用 OCR 辅助补全截止时间（绝不覆盖人工日程或用于直接淘汰）
    let dlPatch: {
      regStartAt?: string | null;
      regEndAt?: string | null;
      regRawText?: string;
      isRolling?: boolean;
      status?: Announcement['status'];
    } = {};
    if (item.status === 'needs_verify') {
      const dl = extractRegistrationDeadline(ocrLines, item.publishDate);
      if (dl.regEndAt || dl.isRolling) {
        dlPatch = {
          regStartAt: dl.regStartAt ?? item.regStartAt,
          regEndAt: dl.regEndAt ?? item.regEndAt,
          regRawText: dl.regRawText ? `${dl.regRawText}（离线识图提取，请核原图）` : item.regRawText,
          isRolling: dl.isRolling,
          status: dl.status,
        };
      }
    }

    this.db.updateEnrichment(id, {
      ocrText: combinedText,
      ocrHash,
      ocrStatus: 'done',
      ...dlPatch,
    });
    await this.db.waitForPersisted();
    this.onBatchUpdated();

    return {
      ok: true,
      ocrText: combinedText,
      capability,
      announcement: this.db.getAnnouncementById(id),
      message: `已识别 ${chunks.length} 张图片，共提取 ${combinedText.length} 字`,
    };
  }

  /**
   * 详情抽屉按需「让 AI 帮我逐条核对这篇公告」
   * - 支持临时试算模式隔离（persist=false 时绝不读/写主库 ai_review_json，H09）
   * - 缓存键纳入 positionsCount + tableCoverage，避免岗位表刚拆完仍返回旧结论
   */
  async reviewAnnouncementWithAI(
    id: string,
    opts?: { profileOverride?: CandidateProfile; persist?: boolean }
  ): Promise<AiEligibilityReview> {
    const item = this.db.getAnnouncementById(id);
    if (!item) throw new Error('未找到该公告记录');
    const settings = this.getSettings();
    const persist = opts?.persist !== false;
    const profile = opts?.profileOverride || this.db.getCandidateProfile();
    const profileHash = makeProfileHash(profile);
    const contentHash =
      item.contentHash || makeContentHash(item.title, item.requirements?.rawExcerpts || [], item.attachments || []);
    const posCount = item.positions?.length || 0;
    const coverage = item.requirements?.tableCoverage || 'unknown';
    const modelName = settings.aiModel || 'deepseek-chat';

    if (
      persist &&
      item.aiReview &&
      item.aiReview.profileHash === profileHash &&
      item.aiReview.contentHash === contentHash &&
      item.aiReview.model === modelName &&
      (item.aiReview.positionsCount ?? -1) === posCount &&
      (item.aiReview.tableCoverage ?? 'unknown') === coverage
    ) {
      return item.aiReview;
    }

    let plainText = [item.summary, item.regRawText, ...(item.requirements?.rawExcerpts || []), item.ocrText || ''].join('\n');
    try {
      const src = this.findSourceById(item.sourceId);
      const { resp, lines } = await this.fetchDetailPage(item.url, src, settings, 8000);
      if (resp.status >= 200 && resp.status < 400 && resp.body) {
        plainText = `${lines.join('\n')}\n${item.ocrText || ''}`;
      }
    } catch {
      // fallback to local summary
    }

    const localEv = evaluateAnnouncementFit(item, profile);
    const prioritizedItem: Announcement =
      localEv.positionResults.length > 0
        ? { ...item, positions: localEv.positionResults.map((r) => r.position) }
        : item;

    const rawReview = await reviewEligibilityWithAI(prioritizedItem, plainText, profile, settings);
    if (!rawReview) {
      throw new Error('AI 助手暂时未返回有效结果，请检查设置中的接口密钥或网络后再试');
    }

    const review: AiEligibilityReview = {
      ...rawReview,
      profileHash,
      contentHash,
      positionsCount: posCount,
      tableCoverage: coverage,
      model: modelName,
    };

    if (persist) {
      this.db.updateAiReview(id, review);
      await this.db.waitForPersisted();
      this.onBatchUpdated();
    }
    return review;
  }

  /**
   * 跨源智能去重归并：
   * - 同 URL 复用已有解析（若内容/附件哈希未变）；
   * - 同地市指纹 + 省直跨市核心指纹合并；
   * - 合并附件并集，确保官方源与转发源互补，绝不丢官方 Excel 岗位表！
   */
  private upsertWithDedup(
    incoming: Announcement,
    source: SourceConfig
  ): { isNew: boolean; announcement: Announcement } {
    const byUrl = this.db.getAnnouncementByUrl(incoming.url);
    if (byUrl) {
      const contentChanged = Boolean(
        byUrl.contentHash && incoming.contentHash && byUrl.contentHash !== incoming.contentHash
      );
      const keepOldParsed =
        !contentChanged &&
        (byUrl.enrichmentVersion || 0) >= CURRENT_PARSER_VERSION &&
        byUrl.parseState === 'complete';

      const mergedAttachments = keepOldParsed
        ? mergeAttachmentsUnion(byUrl.attachments || [], incoming.attachments || [])
        : mergeAttachmentsUnion(incoming.attachments || [], byUrl.attachments || []);

      const preservedExt = pickLaterExtendedDeadline(byUrl, incoming.regEndAt || byUrl.regEndAt);
      const effectiveStartAt = incoming.regStartAt || byUrl.regStartAt;
      const effectiveRolling = Boolean(
        incoming.isRolling || (byUrl.aiEnhanced && !incoming.regEndAt && byUrl.isRolling)
      );
      const effectiveStatus =
        preservedExt.regEndAt || effectiveRolling
          ? computeRegistrationStatus(effectiveStartAt, preservedExt.regEndAt, effectiveRolling)
          : incoming.status;

      const merged: Announcement = {
        ...byUrl,
        title: incoming.title,
        city: incoming.city || byUrl.city,
        county: incoming.county || byUrl.county,
        regStartAt: effectiveStartAt,
        regEndAt: preservedExt.regEndAt,
        regRawText: incoming.regRawText || byUrl.regRawText,
        isRolling: effectiveRolling,
        isExtended: preservedExt.isExtended,
        status: effectiveStatus,
        categories: incoming.categories,
        primaryCategory: incoming.primaryCategory,
        headcount: incoming.headcount ?? byUrl.headcount,
        summary: incoming.summary || byUrl.summary,
        examSchedule: incoming.examSchedule?.applyUrl ? incoming.examSchedule : byUrl.examSchedule || incoming.examSchedule,
        requirements: contentChanged ? incoming.requirements : incoming.requirements || byUrl.requirements,
        attachments: mergedAttachments,
        positions: keepOldParsed ? byUrl.positions : incoming.positions?.length ? incoming.positions : byUrl.positions,
        enrichmentVersion: keepOldParsed ? byUrl.enrichmentVersion : incoming.enrichmentVersion,
        parseState: keepOldParsed ? byUrl.parseState : incoming.parseState,
        contentHash: incoming.contentHash || byUrl.contentHash,
        isHidden: incoming.isHidden ?? byUrl.isHidden,
        hideReason: incoming.hideReason ?? byUrl.hideReason,
        aiReview: contentChanged ? null : byUrl.aiReview,
        lastCheckedAt: incoming.lastCheckedAt,
        aiEnhanced: incoming.aiEnhanced || byUrl.aiEnhanced,
      };
      this.db.upsertAnnouncement(merged);
      return { isNew: false, announcement: merged };
    }

    let byFp = this.db.getAnnouncementByFingerprint(incoming.fingerprint);
    if (!byFp) {
      const coreFp = buildCrossCityCoreFingerprint(incoming.title);
      const crossHit = this.db.getAnnouncementByCoreTitleFingerprint(coreFp);
      // 仅当一方为“省直”或两方同城时允许跨城合并，避免不同区县同名常规公告误合并
      if (crossHit && (crossHit.city === '省直' || incoming.city === '省直' || crossHit.city === incoming.city)) {
        byFp = crossHit;
      }
    }

    if (byFp) {
      const oldRank = LAYER_AUTHORITY[byFp.sourceLayer] ?? 50;
      const newRank = LAYER_AUTHORITY[source.layer] ?? 50;
      const altSources = [...(byFp.altSources || [])];
      const unionAttachments = mergeAttachmentsUnion(
        newRank > oldRank ? incoming.attachments || [] : byFp.attachments || [],
        newRank > oldRank ? byFp.attachments || [] : incoming.attachments || []
      );
      const hasPendingPos = unionAttachments.some((a) => a.isPositionTable && a.parseStatus === 'pending');

      if (newRank > oldRank) {
        if (!altSources.some((a) => a.url === byFp!.url)) {
          altSources.push({ name: byFp.sourceName, url: byFp.url });
        }
        const promotedExt = pickLaterExtendedDeadline(byFp, incoming.regEndAt || byFp.regEndAt);
        const promotedStart = incoming.regStartAt || byFp.regStartAt;
        const promotedRolling = Boolean(
          incoming.isRolling || (byFp.aiEnhanced && !incoming.regEndAt && byFp.isRolling)
        );
        const promotedStatus =
          promotedExt.regEndAt || promotedRolling
            ? computeRegistrationStatus(promotedStart, promotedExt.regEndAt, promotedRolling)
            : incoming.regEndAt
            ? incoming.status
            : byFp.status;
        const promoted: Announcement = {
          ...byFp,
          url: incoming.url,
          city: incoming.city !== '省直' ? incoming.city : byFp.city,
          county: incoming.county || byFp.county,
          sourceId: incoming.sourceId,
          sourceName: incoming.sourceName,
          sourceLayer: incoming.sourceLayer,
          regStartAt: promotedStart,
          regEndAt: promotedExt.regEndAt,
          regRawText: incoming.regRawText || byFp.regRawText,
          isRolling: promotedRolling,
          isExtended: promotedExt.isExtended,
          status: promotedStatus,
          examSchedule: incoming.examSchedule?.applyUrl ? incoming.examSchedule : byFp.examSchedule || incoming.examSchedule,
          requirements: incoming.requirements || byFp.requirements,
          attachments: unionAttachments,
          positions: incoming.positions?.length ? incoming.positions : byFp.positions,
          enrichmentVersion: hasPendingPos ? 1 : incoming.enrichmentVersion,
          parseState: hasPendingPos ? 'pending' : incoming.parseState,
          contentHash: incoming.contentHash || byFp.contentHash,
          altSources,
          lastCheckedAt: incoming.lastCheckedAt,
        };
        this.db.upsertAnnouncement(promoted);
        return { isNew: false, announcement: promoted };
      } else {
        if (!altSources.some((a) => a.url === incoming.url)) {
          altSources.push({ name: incoming.sourceName, url: incoming.url });
        }
        const keptExt = pickLaterExtendedDeadline(byFp, byFp.regEndAt || incoming.regEndAt);
        const keptStart = byFp.regStartAt || incoming.regStartAt;
        const keptRolling = Boolean(byFp.isRolling || incoming.isRolling);
        const keptStatus =
          keptExt.regEndAt || keptRolling
            ? computeRegistrationStatus(keptStart, keptExt.regEndAt, keptRolling)
            : byFp.regEndAt
            ? byFp.status
            : incoming.status;
        const kept: Announcement = {
          ...byFp,
          city: byFp.city === '省直' && incoming.city !== '省直' ? incoming.city : byFp.city,
          county: byFp.county || incoming.county,
          regStartAt: keptStart,
          regEndAt: keptExt.regEndAt,
          isRolling: keptRolling,
          isExtended: keptExt.isExtended,
          status: keptStatus,
          examSchedule: byFp.examSchedule?.applyUrl ? byFp.examSchedule : incoming.examSchedule || byFp.examSchedule,
          requirements: byFp.requirements || incoming.requirements,
          attachments: unionAttachments,
          positions: byFp.positions?.length ? byFp.positions : incoming.positions,
          enrichmentVersion: hasPendingPos && !(byFp.positions?.length) ? 1 : byFp.enrichmentVersion,
          parseState: hasPendingPos && !(byFp.positions?.length) ? 'pending' : byFp.parseState,
          altSources,
          lastCheckedAt: incoming.lastCheckedAt,
        };
        this.db.upsertAnnouncement(kept);
        return { isNew: false, announcement: kept };
      }
    }

    this.db.upsertAnnouncement(incoming);
    return { isNew: true, announcement: incoming };
  }

  /**
   * 关联“补充/延期公告”、“取消/核减公告（含 is_hidden=1！）”以及“已报名公告的后续考务通知（O02）”
   */
  private linkSupplementNotices(): void {
    const all = this.db.getLightweightAnnouncementsForLinking();
    const supplements = all.filter((a) => {
      const st = classifyNoticeStage(a.title);
      return st === 'supplement_extend' || st === 'cancel_adjust';
    });

    const originalsMap = new Map(
      all
        .filter((a) => classifyNoticeStage(a.title) === 'recruitment' && !a.isHidden)
        .map((a) => [a.id, { ...a, supplements: [...(a.supplements || [])] }])
    );
    const dirtyParents = new Set<string>();

    const findBestOriginal = (
      title: string,
      orgStr: string,
      city: string,
      sourceId: string,
      selfId?: string,
      onlyIds?: Set<string>
    ) => {
      const supOrg = normalizeOrgForLink(orgStr || title);
      const supYear = extractYearTag(title);
      if (supOrg.length < 4) return null;

      let bestParent: (typeof all)[number] | null = null;
      let bestScore = 0;

      for (const orig of originalsMap.values()) {
        if (selfId && orig.id === selfId) continue;
        if (onlyIds && !onlyIds.has(orig.id)) continue;
        if (orig.city && city && orig.city !== city && orig.city !== '省直' && city !== '省直') continue;

        const origYear = extractYearTag(orig.title);
        if (supYear && origYear && supYear !== origYear) continue;

        const origOrg = normalizeOrgForLink(orig.organization || orig.title);
        if (origOrg.length < 4) continue;

        let score = 0;
        if (origOrg === supOrg) {
          score = 100;
        } else if (
          (origOrg.length >= 6 && supOrg.includes(origOrg)) ||
          (supOrg.length >= 6 && origOrg.includes(supOrg))
        ) {
          score = 75;
        } else if (orig.sourceId === sourceId && origOrg.slice(0, 6) === supOrg.slice(0, 6)) {
          score = 60;
        }

        if (score > bestScore) {
          bestScore = score;
          bestParent = orig;
        }
      }
      return bestScore >= 60 ? bestParent : null;
    };

    // 1. 关联补充延期 & 取消核减（含隐藏记录 P0-8；即便已挂载过补充链接，仍校准母公告截止日防止延期丢失）
    for (const sup of supplements) {
      const supStage = classifyNoticeStage(sup.title);
      const bestParent = findBestOriginal(sup.title, sup.organization, sup.city, sup.sourceId, sup.id);
      if (!bestParent) continue;
      const alreadyLinked = (bestParent.supplements || []).some((s) => s.url === sup.url);
      let modified = false;

      if (!alreadyLinked) {
        bestParent.supplements = [
          ...(bestParent.supplements || []),
          {
            title: sup.title,
            url: sup.url,
            publishDate: sup.publishDate,
            detectedNewDeadline: supStage === 'supplement_extend' ? sup.regEndAt || undefined : undefined,
            kind: supStage === 'supplement_extend' ? 'extend' : 'cancel_adjust',
          },
        ];
        modified = true;
      }

      if (
        supStage === 'supplement_extend' &&
        sup.regEndAt &&
        (!bestParent.regEndAt || sup.regEndAt > bestParent.regEndAt)
      ) {
        bestParent.regEndAt = sup.regEndAt;
        bestParent.isExtended = true;
        bestParent.status = computeRegistrationStatus(
          bestParent.regStartAt,
          bestParent.regEndAt,
          bestParent.isRolling
        );
        modified = true;
      }
      if (modified) dirtyParents.add(bestParent.id);
    }

    // 2. O02：将本轮捕获的考后通知挂载到用户处于已报名/备考阶段的母公告上
    if (this.discoveredFollowups.length > 0) {
      const trackedIds = new Set(
        this.db
          .listApplicationTrackers()
          .filter((t) =>
            ['applied_review', 'wait_payment', 'paid_exam', 'written_done', 'interview'].includes(t.stage)
          )
          .map((t) => t.announcementId)
      );
      if (trackedIds.size > 0) {
        for (const fu of this.discoveredFollowups) {
          const bestParent = findBestOriginal(fu.title, fu.title, fu.city, fu.sourceId, undefined, trackedIds);
          if (!bestParent) continue;
          if ((bestParent.supplements || []).some((s) => s.url === fu.url)) continue;
          bestParent.supplements = [
            ...(bestParent.supplements || []),
            {
              title: fu.title,
              url: fu.url,
              publishDate: fu.publishDate,
              kind: 'post_exam_followup',
            },
          ];
          dirtyParents.add(bestParent.id);
        }
      }
    }

    for (const pid of dirtyParents) {
      const parent = originalsMap.get(pid);
      if (!parent) continue;
      this.db.updateSupplementsAndDeadline(parent.id, {
        supplements: parent.supplements,
        isExtended: parent.isExtended,
        regEndAt: parent.regEndAt,
        status: parent.status,
      });
    }
  }
}
