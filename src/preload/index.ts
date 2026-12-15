import { contextBridge, ipcRenderer } from 'electron';
import {
  AiEligibilityReview,
  Announcement,
  AnnouncementFilter,
  AppSettings,
  AppUpdateInfo,
  CandidateProfile,
  CrawlProgress,
  DashboardStats,
  EnrichProgress,
  PublishAppOptions,
  PublishRulesOptions,
  RulesBundle,
  RulesUpdateInfo,
  SourceConfig,
  SourceHealth,
  UpdateDownloadProgress,
} from '../shared/types';

export interface RadarBridgeApi {
  getMeta: () => Promise<{
    appVersion: string;
    builtinAppVersion?: string;
    isHotLoaded?: boolean;
    runtimeCompat?: number;
    rulesVersion: string;
    rulesUpdatedAt: string;
    rulesChangelog: string;
    userDataDir: string;
  }>;
  queryAnnouncements: (filter: AnnouncementFilter) => Promise<Announcement[]>;
  getStats: () => Promise<DashboardStats>;
  updateAnnouncementState: (
    id: string,
    patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string }
  ) => Promise<boolean>;
  exportExcel: (
    filter: AnnouncementFilter,
    onlyQualified?: boolean,
    selectedIds?: string[]
  ) => Promise<{ canceled: boolean; filePath?: string; count?: number }>;
  getCandidateProfile: () => Promise<CandidateProfile>;
  saveCandidateProfile: (patch: Partial<CandidateProfile>) => Promise<CandidateProfile>;
  startEnrich: (limit?: number) => Promise<EnrichProgress>;
  cancelEnrich: () => Promise<EnrichProgress>;
  getEnrichProgress: () => Promise<EnrichProgress>;
  enrichSingle: (id: string) => Promise<Announcement | null>;
  reviewWithAI: (id: string) => Promise<AiEligibilityReview>;
  startCrawl: (opts: {
    mode: 'full' | 'fast' | 'single';
    singleSourceId?: string;
    onlyCity?: string;
  }) => Promise<CrawlProgress>;
  cancelCrawl: () => Promise<CrawlProgress>;
  getCrawlProgress: () => Promise<CrawlProgress>;
  getRulesBundle: () => Promise<RulesBundle>;
  getSourceHealth: () => Promise<SourceHealth[]>;
  upsertSource: (src: SourceConfig) => Promise<RulesBundle>;
  deleteSource: (sourceId: string) => Promise<RulesBundle>;
  exportLocalRules: () => Promise<{ canceled: boolean; filePath?: string }>;
  importLocalRules: (
    rawOrPath?: string
  ) => Promise<{ canceled: boolean; version?: string; sourceCount?: number }>;
  getSettings: () => Promise<AppSettings>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  checkAllUpdates: () => Promise<{
    rulesUpdate: RulesUpdateInfo | null;
    rulesError: string | null;
    appUpdate: AppUpdateInfo | null;
    appError: string | null;
  }>;
  applyRulesUpdate: (info: RulesUpdateInfo) => Promise<{ version: string; sourceCount: number }>;
  installAppUpdate: (
    info: AppUpdateInfo
  ) => Promise<{ started: boolean; mode?: 'hot_patch' | 'full_installer'; installerPath: string }>;
  publishRulesUpdate: (
    opts: PublishRulesOptions
  ) => Promise<{ version: string; sha256: string; rolloutAll: boolean }>;
  publishAppUpdate: (
    opts: PublishAppOptions
  ) => Promise<{ version: string; rolloutAll: boolean; logTail: string }>;
  openExternal: (url: string) => Promise<boolean>;
  onCrawlProgress: (cb: (p: CrawlProgress) => void) => () => void;
  onEnrichProgress: (cb: (p: EnrichProgress) => void) => () => void;
  onDataUpdated: (cb: () => void) => () => void;
  onUpdateAvailable: (
    cb: (payload: { rulesUpdate: RulesUpdateInfo | null; appUpdate: AppUpdateInfo | null }) => void
  ) => () => void;
  onUpdateProgress: (cb: (p: UpdateDownloadProgress) => void) => () => void;
}

const api: RadarBridgeApi = {
  getMeta: () => ipcRenderer.invoke('app:get-meta'),
  queryAnnouncements: (filter) => ipcRenderer.invoke('announcements:query', filter),
  getStats: () => ipcRenderer.invoke('announcements:stats'),
  updateAnnouncementState: (id, patch) => ipcRenderer.invoke('announcements:update-state', id, patch),
  exportExcel: (filter, onlyQualified = false, selectedIds?: string[]) =>
    ipcRenderer.invoke('announcements:export-excel', filter, onlyQualified, selectedIds),
  getCandidateProfile: () => ipcRenderer.invoke('profile:get'),
  saveCandidateProfile: (patch) => ipcRenderer.invoke('profile:save', patch),
  startEnrich: (limit) => ipcRenderer.invoke('enrich:start', limit),
  cancelEnrich: () => ipcRenderer.invoke('enrich:cancel'),
  getEnrichProgress: () => ipcRenderer.invoke('enrich:progress'),
  enrichSingle: (id) => ipcRenderer.invoke('enrich:single', id),
  reviewWithAI: (id) => ipcRenderer.invoke('ai:review-eligibility', id),
  startCrawl: (opts) => ipcRenderer.invoke('crawl:start', opts),
  cancelCrawl: () => ipcRenderer.invoke('crawl:cancel'),
  getCrawlProgress: () => ipcRenderer.invoke('crawl:progress'),
  getRulesBundle: () => ipcRenderer.invoke('rules:get-bundle'),
  getSourceHealth: () => ipcRenderer.invoke('rules:get-health'),
  upsertSource: (src) => ipcRenderer.invoke('rules:upsert-source', src),
  deleteSource: (sourceId) => ipcRenderer.invoke('rules:delete-source', sourceId),
  exportLocalRules: () => ipcRenderer.invoke('rules:export-local'),
  importLocalRules: (rawOrPath) => ipcRenderer.invoke('rules:import-local', rawOrPath),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  checkAllUpdates: () => ipcRenderer.invoke('updater:check-all'),
  applyRulesUpdate: (info) => ipcRenderer.invoke('updater:apply-rules', info),
  installAppUpdate: (info) => ipcRenderer.invoke('updater:install-app', info),
  publishRulesUpdate: (opts) => ipcRenderer.invoke('updater:publish-rules', opts),
  publishAppUpdate: (opts) => ipcRenderer.invoke('updater:publish-app', opts),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  onCrawlProgress: (cb) => {
    const fn = (_: unknown, p: CrawlProgress) => cb(p);
    ipcRenderer.on('crawl:progress', fn);
    return () => ipcRenderer.removeListener('crawl:progress', fn);
  },
  onEnrichProgress: (cb) => {
    const fn = (_: unknown, p: EnrichProgress) => cb(p);
    ipcRenderer.on('enrich:progress', fn);
    return () => ipcRenderer.removeListener('enrich:progress', fn);
  },
  onDataUpdated: (cb) => {
    const fn = () => cb();
    ipcRenderer.on('data:updated', fn);
    return () => ipcRenderer.removeListener('data:updated', fn);
  },
  onUpdateAvailable: (cb) => {
    const fn = (_: unknown, payload: { rulesUpdate: RulesUpdateInfo | null; appUpdate: AppUpdateInfo | null }) =>
      cb(payload);
    ipcRenderer.on('updater:available', fn);
    return () => ipcRenderer.removeListener('updater:available', fn);
  },
  onUpdateProgress: (cb) => {
    const fn = (_: unknown, p: UpdateDownloadProgress) => cb(p);
    ipcRenderer.on('updater:progress', fn);
    return () => ipcRenderer.removeListener('updater:progress', fn);
  },
};

contextBridge.exposeInMainWorld('radarApi', api);
