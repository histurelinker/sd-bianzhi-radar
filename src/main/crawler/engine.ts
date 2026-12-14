import crypto from 'node:crypto';
import {
  AiEligibilityReview,
  Announcement,
  AppSettings,
  CrawlProgress,
  EnrichProgress,
  SourceConfig,
  SourceHealth,
} from '../../shared/types';
import { evaluateAnnouncementFit, hasConfiguredProfile } from '../../shared/matcher';
import {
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
import {
  refineAmbiguousNoticeWithAI,
  reviewAnnouncementEligibilityWithAI,
} from '../parser/ai-enhancer';
import {
  extractAnnouncementRequirements,
  mergeRequirements,
} from '../parser/requirements';
import {
  downloadAndParseAttachments,
  extractAttachmentLinks,
  extractHtmlPositionTables,
} from '../parser/attachments';
import { crawlSourceListings, DiscoveredLink } from './adapters';
import { smartFetch } from './http-client';
import { RadarDatabase } from '../storage/db';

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

/**
 * 构造一句零黑话大白话摘要
 */
function buildPlainSummary(
  org: string,
  headcount: number | null,
  regRawText: string,
  isRolling: boolean
): string {
  const parts: string[] = [];
  if (org) parts.push(`招录单位：${org}`);
  if (headcount) parts.push(`计划招 ${headcount} 人`);
  if (isRolling) parts.push('长期/招满即止');
  else if (regRawText) parts.push(regRawText.slice(0, 65));
  return parts.join(' ｜ ');
}

export interface CrawlRunOptions {
  mode: 'full' | 'fast' | 'single';
  singleSourceId?: string;
  onlyCity?: string;
  skipBackgroundEnrich?: boolean;
}

export class CrawlEngine {
  private cancelled = false;
  private enrichCancelled = false;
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

  /**
   * 3 档优先级分层调度：
   * Tier 1: 用户重点关注城市（含该市所有区县/高校/医院）+ 省级超级母源 -> 15~25秒首屏出炉
   * Tier 2: 其余 16 市主站 + 高校 + 医院 + 央国企 + 聚合补漏
   * Tier 3: 其余非重点关注城市的 100+ 区县后台静默巡检
   */
  async run(options: CrawlRunOptions = { mode: 'full' }): Promise<CrawlProgress> {
    if (this.progress.running) return this.getProgress();
    this.cancelled = false;

    const settings = this.getSettings();
    let enabled = this.getSources().filter((s) => s.enabled);

    if (options.mode === 'single' && options.singleSourceId) {
      enabled = this.getSources().filter((s) => s.id === options.singleSourceId);
    } else if (options.onlyCity) {
      enabled = enabled.filter((s) => s.city === options.onlyCity || s.city === '省直');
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
      currentSourceName: '',
      startedAt: new Date().toISOString(),
    });

    // 刷新前先重算本地存量公告是否已过截止时间
    this.db.recalculateAllStatuses();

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
          await this.processSingleSource(src, settings);
        }
      });

      await Promise.all(workers);
      // 每个梯队跑完立刻落盘并通知前端刷新界面
      this.db.saveToDisk();
      this.onBatchUpdated();
    }

    // 全量关联补充/延期公告到原公告
    this.linkSupplementNotices();
    this.db.recalculateAllStatuses();
    this.db.saveToDisk();
    this.onBatchUpdated();

    this.emitProgress({
      running: false,
      phase: this.cancelled ? 'cancelled' : 'done',
      phaseLabel: this.cancelled ? '已手动停止' : '全量巡检完成',
      currentSourceName: '',
    });

    // 第 2 阶段：首屏出炉后后台静默拆解在报公告的 Excel/Word/PDF 岗位表（不阻塞主刷新）
    if (!this.cancelled && !options.skipBackgroundEnrich) {
      void this.enrichPendingAnnouncements({ limit: 80 });
    }

    return this.getProgress();
  }

  private async processSingleSource(source: SourceConfig, settings: AppSettings): Promise<void> {
    const nowIso = new Date().toISOString();
    const prevHealth = this.db.getSourceHealth(source.id);

    try {
      const { links, httpStatus, latencyMs } = await crawlSourceListings(
        source,
        settings.bypassProxyForDomestic
      );

      let activeInSource = 0;
      let newInSource = 0;

      // 增量策略：跳过库里已经完整解析过的旧 URL，只对新公告或未过期且超过 12 小时未复核的抓正文
      const toInspect: DiscoveredLink[] = [];
      for (const link of links) {
        const existing = this.db.getAnnouncementByUrl(link.url);
        if (!existing) {
          toInspect.push(link);
        } else {
          // 跳过已截止旧帖；对仍活跃或待核实的超过 12h 再复查一次
          const ageH = (Date.now() - new Date(existing.lastCheckedAt).getTime()) / 3600000;
          if (existing.status !== 'expired' && ageH > 12) {
            toInspect.push(link);
          }
        }
      }

      // 限制单源单次最多抓取 8 篇新正文，并设 22 秒总时长预算防止极慢站点拖垮整体刷新
      const sourceDeadline = Date.now() + 22_000;
      for (const link of toInspect.slice(0, 8)) {
        if (this.cancelled || Date.now() > sourceDeadline) break;
        const parsed = await this.inspectArticle(link, source, settings);
        if (!parsed) continue;
        const { isNew, announcement } = this.upsertWithDedup(parsed, source);
        if (isNew) newInSource += 1;
        if (announcement.status !== 'expired') activeInSource += 1;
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
      this.db.upsertSourceHealth(health);

      this.emitProgress({
        completedSources: this.progress.completedSources + 1,
        successSources: this.progress.successSources + (health.status !== 'error' ? 1 : 0),
        failedSources: this.progress.failedSources + (health.status === 'error' ? 1 : 0),
        newFound: this.progress.newFound + newInSource,
        activeFound: this.progress.activeFound + activeInSource,
      });
    } catch (err) {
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

  private async inspectArticle(
    link: DiscoveredLink,
    source: SourceConfig,
    settings: AppSettings
  ): Promise<Announcement | null> {
    try {
      if (isDirectoryIndexUrl(link.url)) return null;
      const resp = await smartFetch(link.url, {
        timeoutMs: 6500,
        bypassProxy: settings.bypassProxyForDomestic,
        encoding: source.encoding || 'auto',
      });
      if (resp.status < 200 || resp.status >= 400 || !resp.body) return null;
      if (isDirectoryIndexUrl(resp.finalUrl)) return null;

      const lines = htmlToStructuredLines(resp.body);
      const plainText = lines.join('\n');
      const publishDate = link.dateHint || extractPublishDate(plainText, resp.finalUrl);
      const now = new Date();

      let deadline = extractRegistrationDeadline(lines, publishDate, now);
      // 若属于“取消/核减岗位公告”且无新的报名截止日，仅用于关联原公告，不作为独立“在报”占坑
      if (classifyNoticeStage(link.title) === 'cancel_adjust' && !deadline.regEndAt) {
        deadline = { ...deadline, status: 'expired' };
      }
      const catRes = classifyEmploymentCategories(link.title, plainText, source);
      const geo = inferCityAndCounty(link.title, plainText, source.city, source.county);
      const headcount = extractHeadcount(link.title, plainText);
      const organization = extractOrganization(link.title, source.name);

      // 第 1 阶段零延迟提炼：正文门槛 + 网页内嵌岗位表 + 附件清单
      const htmlPositions = extractHtmlPositionTables(resp.body);
      const attachments = extractAttachmentLinks(resp.body, resp.finalUrl);
      const requirements = extractAnnouncementRequirements(
        link.title,
        lines,
        htmlPositions.length > 0
      );
      const hasPendingPosAtt = attachments.some(
        (a) => a.isPositionTable && a.parseStatus === 'pending'
      );
      // 若已过期或无需拆附件则一步到位标记为 enrichmentVersion=2；否则标记为 1 交第 2 阶段后台静默拆表
      const enrichmentVersion = deadline.status === 'expired' || !hasPendingPosAtt ? 2 : 1;

      let primaryCategory = catRes.primaryCategory;
      let categories = catRes.categories;
      let summary = buildPlainSummary(organization, headcount, deadline.regRawText, deadline.isRolling);
      let aiEnhanced = false;

      // 若开启了可选免费 AI 增强，仅对“时间待核实”的少量疑难公告调用一次
      if (settings.aiEnabled && deadline.status === 'needs_verify') {
        const ai = await refineAmbiguousNoticeWithAI(link.title, plainText, publishDate, settings);
        if (ai) {
          aiEnhanced = true;
          const newStart = ai.regStartAt ?? deadline.regStartAt;
          const newEnd = ai.regEndAt ?? deadline.regEndAt;
          const newRolling = ai.isRolling ?? deadline.isRolling;
          deadline = {
            regStartAt: newStart,
            regEndAt: newEnd,
            isRolling: newRolling,
            regRawText: deadline.regRawText + (newEnd ? `（AI 辅助识别截止：${newEnd}）` : ''),
            status: computeRegistrationStatus(newStart, newEnd, newRolling, now),
          };
          if (ai.primaryCategory) {
            primaryCategory = ai.primaryCategory;
            if (!categories.includes(primaryCategory)) {
              categories = [primaryCategory, ...categories].slice(0, 3);
            }
          }
          if (ai.summary) summary = ai.summary;
        }
      }

      const fingerprint = buildNoticeFingerprint(link.title, geo.city);
      const nowIso = now.toISOString();

      return {
        id: makeId(resp.finalUrl),
        fingerprint,
        title: link.title,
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
        status: deadline.status,
        categories,
        primaryCategory,
        headcount,
        summary,
        isExtended: false,
        supplements: [],
        altSources: [],
        requirements,
        attachments,
        positions: htmlPositions,
        enrichmentVersion,
        aiReview: null,
        isBookmarked: false,
        isRead: false,
        isApplied: false,
        userNote: '',
        firstSeenAt: nowIso,
        lastCheckedAt: nowIso,
        aiEnhanced,
      };
    } catch {
      return null;
    }
  }

  /**
   * 第 2 阶段：后台静默补全正文门槛与拆解 Excel / Word / 文字版 PDF 岗位表
   * 优先处理重点关注城市与正文未一票否决的在报公告，全程不卡首屏
   */
  async enrichPendingAnnouncements(opts: { limit?: number } = {}): Promise<EnrichProgress> {
    if (this.enrichProgress.running) return this.getEnrichProgress();
    this.enrichCancelled = false;

    const settings = this.getSettings();
    const profile = this.db.getCandidateProfile();
    const profileActive = hasConfiguredProfile(profile);
    const favCities = new Set(settings.favoriteCities || []);

    const candidates = this.db.getAnnouncementsNeedingEnrichment(opts.limit ?? 120);
    if (candidates.length === 0) {
      return this.getEnrichProgress();
    }

    // 优先级排序：未在公告级被淘汰的 > 重点城市 > 急报/在报 > 其他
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
          // 单条补全失败绝不中断整个后台队列
          this.db.updateEnrichment(item.id, { enrichmentVersion: 2 });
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
    this.db.saveToDisk();
    this.onBatchUpdated();
    this.emitEnrichProgress({
      running: false,
      currentTitle: '',
    });
    return this.getEnrichProgress();
  }

  /**
   * 单条公告手动强制重新拆解正文门槛与岗位表附件（供详情抽屉“重新解析岗位表”按钮使用）
   */
  async enrichSingleAnnouncement(id: string): Promise<Announcement | null> {
    const item = this.db.getAnnouncementById(id);
    if (!item) return null;
    const settings = this.getSettings();
    await this.enrichOneInternal(item, settings, true);
    this.db.saveToDisk();
    this.onBatchUpdated();
    return this.db.getAnnouncementById(id);
  }

  private async enrichOneInternal(
    item: Announcement,
    settings: AppSettings,
    forceRefetch: boolean
  ): Promise<number> {
    let requirements = item.requirements;
    let attachments = item.attachments || [];
    let positions = item.positions || [];

    // 1. 若是旧版 v1.0.x 存量公告或强制重抓，先抓公告网页正文提炼门槛、网页表格与附件列表
    if (forceRefetch || (item.enrichmentVersion || 0) < 1 || !requirements) {
      const resp = await smartFetch(item.url, {
        timeoutMs: 8000,
        bypassProxy: settings.bypassProxyForDomestic,
        encoding: 'auto',
      });
      if (resp.status >= 200 && resp.status < 400 && resp.body) {
        const lines = htmlToStructuredLines(resp.body);
        const htmlPositions = extractHtmlPositionTables(resp.body);
        attachments = extractAttachmentLinks(resp.body, resp.finalUrl);
        requirements = extractAnnouncementRequirements(item.title, lines, htmlPositions.length > 0);
        positions = htmlPositions;
      }
    }

    // 2. 若有待拆解的岗位表附件，后台下载并拆表（Excel / Word / 文字版 PDF）
    const pendingAtts = attachments.filter((a) => a.isPositionTable && (forceRefetch || a.parseStatus === 'pending'));
    if (pendingAtts.length > 0) {
      const prepared = forceRefetch
        ? attachments.map((a) =>
            a.isPositionTable && a.ext !== 'zip' && a.ext !== 'image' && a.ext !== 'other'
              ? { ...a, parseStatus: 'pending' as const, parsedRowCount: 0, errorHint: undefined }
              : a
          )
        : attachments;

      const attRes = await downloadAndParseAttachments(
        prepared,
        item.url,
        settings.bypassProxyForDomestic
      );
      attachments = attRes.attachments;
      if (attRes.positions.length > 0) {
        // 优先保留附件拆出的完整岗位表，同时不丢网页表
        positions = positions.length > 0 ? [...positions, ...attRes.positions].slice(0, 600) : attRes.positions;
      }
      if (attRes.extraTextLines.length > 0 && requirements) {
        const extraReq = extractAnnouncementRequirements(item.title, attRes.extraTextLines, positions.length > 0);
        requirements = mergeRequirements(requirements, extraReq);
      }
    }

    this.db.updateEnrichment(item.id, {
      requirements,
      attachments,
      positions,
      enrichmentVersion: 2,
    });
    return positions.length;
  }

  /**
   * 详情抽屉可选按需「让 AI 帮我逐条核对这篇公告」
   */
  async reviewAnnouncementWithAI(id: string): Promise<AiEligibilityReview> {
    const item = this.db.getAnnouncementById(id);
    if (!item) throw new Error('未找到该公告记录');
    const settings = this.getSettings();
    const profile = this.db.getCandidateProfile();

    // 先尽量拿一遍最新正文供 AI 阅读（失败则退回本地摘要与门槛摘录）
    let plainText = [item.summary, item.regRawText, ...(item.requirements?.rawExcerpts || [])].join('\n');
    try {
      const resp = await smartFetch(item.url, {
        timeoutMs: 8000,
        bypassProxy: settings.bypassProxyForDomestic,
        encoding: 'auto',
      });
      if (resp.status >= 200 && resp.status < 400 && resp.body) {
        plainText = htmlToStructuredLines(resp.body).join('\n');
      }
    } catch {
      // fallback to local summary
    }

    const review = await reviewAnnouncementEligibilityWithAI(item, plainText, profile, settings);
    this.db.saveAiReview(id, review);
    this.onBatchUpdated();
    return review;
  }

  /**
   * 跨源智能去重归并：同一招聘多站转载时，自动保留最权威官方链接（.gov.cn/单位官网优先于聚合站）
   */
  private upsertWithDedup(
    incoming: Announcement,
    source: SourceConfig
  ): { isNew: boolean; announcement: Announcement } {
    const byUrl = this.db.getAnnouncementByUrl(incoming.url);
    if (byUrl) {
      const merged: Announcement = {
        ...byUrl,
        regStartAt: incoming.regStartAt || byUrl.regStartAt,
        regEndAt: incoming.regEndAt || byUrl.regEndAt,
        regRawText: incoming.regRawText || byUrl.regRawText,
        status: incoming.status,
        categories: incoming.categories,
        primaryCategory: incoming.primaryCategory,
        headcount: incoming.headcount ?? byUrl.headcount,
        summary: incoming.summary || byUrl.summary,
        requirements: incoming.requirements || byUrl.requirements,
        attachments:
          (byUrl.attachments?.length || 0) > 0 && (byUrl.enrichmentVersion || 0) >= 2
            ? byUrl.attachments
            : incoming.attachments,
        positions:
          (byUrl.positions?.length || 0) > 0
            ? byUrl.positions
            : incoming.positions,
        enrichmentVersion: Math.max(byUrl.enrichmentVersion || 0, incoming.enrichmentVersion || 0),
        lastCheckedAt: incoming.lastCheckedAt,
        aiEnhanced: incoming.aiEnhanced || byUrl.aiEnhanced,
      };
      this.db.upsertAnnouncement(merged);
      return { isNew: false, announcement: merged };
    }

    const byFp = this.db.getAnnouncementByFingerprint(incoming.fingerprint);
    if (byFp) {
      const oldRank = LAYER_AUTHORITY[byFp.sourceLayer] ?? 50;
      const newRank = LAYER_AUTHORITY[source.layer] ?? 50;

      const altSources = [...(byFp.altSources || [])];
      if (newRank > oldRank) {
        // 新来源更权威（如官网替代了聚合站），晋升为主链接，旧链接存为备用源
        if (!altSources.some((a) => a.url === byFp.url)) {
          altSources.push({ name: byFp.sourceName, url: byFp.url });
        }
        const promoted: Announcement = {
          ...byFp,
          url: incoming.url,
          sourceId: incoming.sourceId,
          sourceName: incoming.sourceName,
          sourceLayer: incoming.sourceLayer,
          regStartAt: incoming.regStartAt || byFp.regStartAt,
          regEndAt: incoming.regEndAt || byFp.regEndAt,
          regRawText: incoming.regRawText || byFp.regRawText,
          status: incoming.regEndAt ? incoming.status : byFp.status,
          requirements: incoming.requirements || byFp.requirements,
          attachments: incoming.attachments?.length ? incoming.attachments : byFp.attachments,
          positions: incoming.positions?.length ? incoming.positions : byFp.positions,
          enrichmentVersion: incoming.attachments?.some((a) => a.isPositionTable && a.parseStatus === 'pending')
            ? 1
            : Math.max(byFp.enrichmentVersion || 0, incoming.enrichmentVersion || 0),
          altSources,
          lastCheckedAt: incoming.lastCheckedAt,
        };
        this.db.upsertAnnouncement(promoted);
        return { isNew: false, announcement: promoted };
      } else {
        if (!altSources.some((a) => a.url === incoming.url)) {
          altSources.push({ name: incoming.sourceName, url: incoming.url });
        }
        const kept: Announcement = {
          ...byFp,
          // 若原记录缺截止时间或门槛而补漏源提取到了，互补补全
          regStartAt: byFp.regStartAt || incoming.regStartAt,
          regEndAt: byFp.regEndAt || incoming.regEndAt,
          status: byFp.regEndAt ? byFp.status : incoming.status,
          requirements: byFp.requirements || incoming.requirements,
          attachments: byFp.attachments?.length ? byFp.attachments : incoming.attachments,
          positions: byFp.positions?.length ? byFp.positions : incoming.positions,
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
   * 自动关联“延长报名时间 / 补充公告”到对应的原招聘公告，并更新原公告截止日期与延期标签
   */
  private linkSupplementNotices(): void {
    const all = this.db.queryAnnouncements({ tab: 'all' });
    const supplements = all.filter((a) => {
      const st = classifyNoticeStage(a.title);
      return st === 'supplement_extend' || st === 'cancel_adjust';
    });
    const originals = all.filter((a) => classifyNoticeStage(a.title) === 'recruitment');

    for (const sup of supplements) {
      const supKey = sup.organization || sup.title.slice(0, 16);
      if (supKey.length < 4) continue;

      const parent = originals.find(
        (orig) =>
          orig.id !== sup.id &&
          orig.city === sup.city &&
          (orig.organization === sup.organization ||
            orig.title.includes(supKey.slice(0, 8)) ||
            sup.title.includes(orig.organization))
      );

      if (!parent) continue;
      const already = (parent.supplements || []).some((s) => s.url === sup.url);
      if (already) continue;

      const updatedSupplements = [
        ...(parent.supplements || []),
        {
          title: sup.title,
          url: sup.url,
          publishDate: sup.publishDate,
          detectedNewDeadline: sup.regEndAt || undefined,
        },
      ];

      let regEndAt = parent.regEndAt;
      let isExtended = parent.isExtended;
      if (sup.regEndAt && (!parent.regEndAt || sup.regEndAt > parent.regEndAt)) {
        regEndAt = sup.regEndAt;
        isExtended = true;
      }

      const status = computeRegistrationStatus(
        parent.regStartAt,
        regEndAt,
        parent.status === 'rolling'
      );

      this.db.upsertAnnouncement({
        ...parent,
        regEndAt,
        isExtended,
        status,
        supplements: updatedSupplements,
      });
    }
  }
}
