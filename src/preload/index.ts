import { contextBridge, ipcRenderer } from 'electron';
import {
  AiEligibilityReview,
  Announcement,
  AnnouncementFilter,
  AppSettings,
  AppUpdateInfo,
  ApplicationStage,
  ApplicationTrackerRecord,
  CalendarEventItem,
  CandidateProfile,
  CrawlProgress,
  DashboardStats,
  EnrichProgress,
  ExamSchedule,
  GlobalFitStats,
  OcrCapabilityInfo,
  PositionRow,
  PublishAppOptions,
  PublishRulesOptions,
  RulesBundle,
  RulesUpdateInfo,
  SavedPositionRecord,
  SessionMode,
  SourceConfig,
  SourceHealth,
  TrialProfilePreset,
  UiPreferences,
  UpdateDownloadProgress,
} from '../shared/types';

export interface AppMetaInfo {
  bootId: string;
  bootPhase: 'idle' | 'staged' | 'trial' | 'healthy' | 'failed' | 'rollback' | 'safe_mode';
  isTrial: boolean;
  safeModeReason: string;
  dbRecoveryMode: boolean;
  dbRecoveryReason: string;
  appVersion: string;
  builtinAppVersion?: string;
  isHotLoaded?: boolean;
  runtimeCompat?: number;
  rulesVersion: string;
  rulesTrack?: string;
  rulesUpdatedAt: string;
  rulesChangelog: string;
  userDataDir: string;
}

export interface RadarBridgeApi {
  getMeta: () => Promise<AppMetaInfo>;
  confirmRendered: (bootId?: string) => Promise<boolean>;
  setTitleBarTheme: (isDark: boolean, themeMode?: 'light' | 'system' | 'dark') => Promise<boolean>;
  quitCompletely: () => Promise<boolean>;
  queryAnnouncements: (filter: AnnouncementFilter) => Promise<Announcement[]>;
  getAnnouncementDetail: (
    id: string,
    opts?: { sessionMode?: SessionMode; trialProfileId?: string }
  ) => Promise<Announcement | null>;
  getStats: () => Promise<DashboardStats>;
  getGlobalFitStats: (opts?: { sessionMode?: SessionMode; trialProfileId?: string }) => Promise<GlobalFitStats>;
  updateAnnouncementState: (
    id: string,
    patch: { isBookmarked?: boolean; isRead?: boolean; isApplied?: boolean; userNote?: string },
    sessionMode?: SessionMode
  ) => Promise<{ ok: boolean; persistedRevision: number }>;
  markAllRead: (sessionMode?: SessionMode) => Promise<{ ok: boolean }>;
  exportExcel: (
    filter: AnnouncementFilter,
    onlyQualified?: boolean,
    selectedIds?: string[]
  ) => Promise<{ canceled: boolean; filePath?: string; count?: number }>;

  // 报考进度、单岗收藏与日历
  listTrackers: () => Promise<ApplicationTrackerRecord[]>;
  upsertTracker: (
    announcementId: string,
    patch: { stage?: ApplicationStage | null; manualSchedule?: ExamSchedule },
    sessionMode?: SessionMode
  ) => Promise<ApplicationTrackerRecord | null>;
  listSavedPositions: (announcementId?: string) => Promise<SavedPositionRecord[]>;
  toggleSavedPosition: (
    announcementId: string,
    position: PositionRow,
    note?: string,
    sessionMode?: SessionMode
  ) => Promise<{ saved: boolean; record?: SavedPositionRecord }>;
  updateSavedPositionNote: (
    savedPosId: string,
    note: string,
    sessionMode?: SessionMode
  ) => Promise<{ ok: boolean }>;
  getCalendarEvents: () => Promise<CalendarEventItem[]>;

  // 本人档案与临时试算画像
  getCandidateProfile: () => Promise<CandidateProfile>;
  saveCandidateProfile: (patch: Partial<CandidateProfile>) => Promise<CandidateProfile>;
  listTrialProfiles: () => Promise<TrialProfilePreset[]>;
  saveTrialProfile: (preset: {
    id?: string;
    label: string;
    profile: CandidateProfile;
  }) => Promise<{ preset: TrialProfilePreset; list: TrialProfilePreset[] }>;
  deleteTrialProfile: (id: string) => Promise<TrialProfilePreset[]>;

  // 拆表、本地免费 OCR 与 AI
  startEnrich: (limit?: number) => Promise<EnrichProgress>;
  cancelEnrich: () => Promise<EnrichProgress>;
  getEnrichProgress: () => Promise<EnrichProgress>;
  enrichSingle: (
    id: string,
    opts?: { sessionMode?: SessionMode; trialProfileId?: string }
  ) => Promise<Announcement | null>;
  probeLocalOcr: (forceReprobe?: boolean) => Promise<OcrCapabilityInfo>;
  runLocalOcr: (
    announcementId: string,
    opts?: { sessionMode?: SessionMode; trialProfileId?: string }
  ) => Promise<{
    ok: boolean;
    ocrText: string;
    capability: OcrCapabilityInfo;
    announcement: Announcement | null;
    message: string;
  }>;
  reviewWithAI: (
    id: string,
    opts?: { sessionMode?: SessionMode; trialProfileId?: string }
  ) => Promise<AiEligibilityReview>;
  testAiConnection: (params: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  }) => Promise<{ ok: boolean; latencyMs: number; message: string }>;

  // 采集与规则
  startCrawl: (opts: {
    mode: 'full' | 'fast' | 'single';
    singleSourceId?: string;
    onlyCity?: string;
    ignoreBackoff?: boolean;
  }) => Promise<CrawlProgress>;
  runSingleCrawl: (sourceId: string) => Promise<CrawlProgress>;
  cancelCrawl: () => Promise<CrawlProgress>;
  getCrawlProgress: () => Promise<CrawlProgress>;
  getRulesBundle: () => Promise<RulesBundle>;
  getSourceHealth: () => Promise<SourceHealth[]>;
  upsertSource: (src: SourceConfig) => Promise<RulesBundle>;
  deleteSource: (sourceId: string) => Promise<RulesBundle>;
  exportLocalRules: () => Promise<{ canceled: boolean; filePath?: string }>;
  importLocalRules: (
    rawJson?: string
  ) => Promise<{ canceled: boolean; version?: string; sourceCount?: number }>;

  // 设置、密钥与备份诊断
  getSettings: () => Promise<AppSettings>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  updateSecret: (kind: 'aiApiKey' | 'githubPublishToken', plainValue: string) => Promise<AppSettings>;
  saveUiPreferences: (patch: Partial<UiPreferences>) => Promise<UiPreferences>;
  exportPersonalBackup: () => Promise<{ canceled: boolean; filePath?: string }>;
  importPersonalBackup: () => Promise<{
    canceled: boolean;
    restoredTrackers?: number;
    restoredPositions?: number;
    restoredNotes?: number;
  }>;
  exportDiagnostics: () => Promise<{ canceled: boolean; filePath?: string }>;

  // 验签热更新
  checkAllUpdates: () => Promise<{
    rulesUpdate: RulesUpdateInfo | null;
    rulesError: string | null;
    appUpdate: AppUpdateInfo | null;
    appError: string | null;
  }>;
  applyRulesUpdate: (infoOrVersion?: RulesUpdateInfo | string) => Promise<{ version: string; sourceCount: number }>;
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

  // 推送事件订阅
  onCrawlProgress: (cb: (p: CrawlProgress) => void) => () => void;
  onEnrichProgress: (cb: (p: EnrichProgress) => void) => () => void;
  onDataUpdated: (cb: () => void) => () => void;
  onOpenAnnouncement: (cb: (payload: { announcementId: string }) => void) => () => void;
  onUpdateAvailable: (
    cb: (payload: { rulesUpdate: RulesUpdateInfo | null; appUpdate: AppUpdateInfo | null }) => void
  ) => () => void;
  onUpdateProgress: (cb: (p: UpdateDownloadProgress) => void) => () => void;
}

const api: RadarBridgeApi = {
  getMeta: () => ipcRenderer.invoke('app:get-meta'),
  confirmRendered: (bootId) => ipcRenderer.invoke('app:confirm-rendered', bootId),
  setTitleBarTheme: (isDark, themeMode) => ipcRenderer.invoke('app:set-theme-overlay', Boolean(isDark), themeMode),
  quitCompletely: () => ipcRenderer.invoke('app:quit-completely'),
  queryAnnouncements: (filter) => ipcRenderer.invoke('announcements:query', filter),
  getAnnouncementDetail: (id, opts) => ipcRenderer.invoke('announcements:get-detail', id, opts),
  getStats: () => ipcRenderer.invoke('announcements:stats'),
  getGlobalFitStats: (opts) => ipcRenderer.invoke('announcements:global-fit-stats', opts),
  updateAnnouncementState: (id, patch, sessionMode) =>
    ipcRenderer.invoke('announcements:update-state', id, patch, sessionMode),
  markAllRead: (sessionMode) => ipcRenderer.invoke('announcements:mark-all-read', sessionMode),
  exportExcel: (filter, onlyQualified = false, selectedIds?: string[]) =>
    ipcRenderer.invoke('announcements:export-excel', filter, onlyQualified, selectedIds),

  listTrackers: () => ipcRenderer.invoke('tracker:list'),
  upsertTracker: (announcementId, patch, sessionMode) =>
    ipcRenderer.invoke('tracker:upsert', announcementId, patch, sessionMode),
  listSavedPositions: (announcementId) => ipcRenderer.invoke('saved-positions:list', announcementId),
  toggleSavedPosition: (announcementId, position, note, sessionMode) =>
    ipcRenderer.invoke('saved-positions:toggle', announcementId, position, note, sessionMode),
  updateSavedPositionNote: (savedPosId, note, sessionMode) =>
    ipcRenderer.invoke('saved-positions:update-note', savedPosId, note, sessionMode),
  getCalendarEvents: () => ipcRenderer.invoke('calendar:events'),

  getCandidateProfile: () => ipcRenderer.invoke('profile:get'),
  saveCandidateProfile: (patch) => ipcRenderer.invoke('profile:save', patch),
  listTrialProfiles: () => ipcRenderer.invoke('trial-profiles:list'),
  saveTrialProfile: (preset) => ipcRenderer.invoke('trial-profiles:save', preset),
  deleteTrialProfile: (id) => ipcRenderer.invoke('trial-profiles:delete', id),

  startEnrich: (limit) => ipcRenderer.invoke('enrich:start', limit),
  cancelEnrich: () => ipcRenderer.invoke('enrich:cancel'),
  getEnrichProgress: () => ipcRenderer.invoke('enrich:progress'),
  enrichSingle: (id, opts) => ipcRenderer.invoke('enrich:single', id, opts),
  probeLocalOcr: (forceReprobe = false) => ipcRenderer.invoke('ocr:probe', forceReprobe),
  runLocalOcr: (announcementId, opts) => ipcRenderer.invoke('ocr:run', announcementId, opts),
  reviewWithAI: (id, opts) => ipcRenderer.invoke('ai:review-eligibility', id, opts),
  testAiConnection: (params) => ipcRenderer.invoke('ai:test-connection', params),

  startCrawl: (opts) => ipcRenderer.invoke('crawl:start', opts),
  runSingleCrawl: (sourceId) => ipcRenderer.invoke('crawl:run-single', sourceId),
  cancelCrawl: () => ipcRenderer.invoke('crawl:cancel'),
  getCrawlProgress: () => ipcRenderer.invoke('crawl:progress'),
  getRulesBundle: () => ipcRenderer.invoke('rules:get-bundle'),
  getSourceHealth: () => ipcRenderer.invoke('rules:get-health'),
  upsertSource: (src) => ipcRenderer.invoke('rules:upsert-source', src),
  deleteSource: (sourceId) => ipcRenderer.invoke('rules:delete-source', sourceId),
  exportLocalRules: () => ipcRenderer.invoke('rules:export-local'),
  importLocalRules: (rawJson) => ipcRenderer.invoke('rules:import-local', rawJson),

  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  updateSecret: (kind, plainValue) => ipcRenderer.invoke('settings:update-secret', kind, plainValue),
  saveUiPreferences: (patch) => ipcRenderer.invoke('settings:save-ui-prefs', patch),
  exportPersonalBackup: () => ipcRenderer.invoke('backup:export'),
  importPersonalBackup: () => ipcRenderer.invoke('backup:import'),
  exportDiagnostics: () => ipcRenderer.invoke('diagnostics:export'),

  checkAllUpdates: () => ipcRenderer.invoke('updater:check-all'),
  applyRulesUpdate: (infoOrVersion) => ipcRenderer.invoke('updater:apply-rules', infoOrVersion),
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
  onOpenAnnouncement: (cb) => {
    const fn = (_: unknown, payload: { announcementId: string }) => cb(payload);
    ipcRenderer.on('app:open-announcement', fn);
    return () => ipcRenderer.removeListener('app:open-announcement', fn);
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
