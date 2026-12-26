export type SourceLayer =
  | 'provincial'
  | 'city'
  | 'county'
  | 'university'
  | 'hospital'
  | 'soe'
  | 'aggregator';

export type CmsAdapterType =
  | 'auto'
  | 'dahan_jcms'
  | 'dahan_js_fragment'
  | 'trs_wcm'
  | 'inspur_channel'
  | 'boda_vsb'
  | 'spa_browser'
  | 'generic_html';

export type EmploymentCategory =
  | 'civil_servant'     // 公务员 / 选调生
  | 'public_official'   // 正式事业编
  | 'control_quota'     // 控制总量备案制（山东特色）
  | 'talent_intro'      // 人才引进 / 优才计划
  | 'soe_direct'        // 央企 / 国企直签
  | 'grassroots'        // 基层专项（三支一扶/社工/军队文职等）
  | 'contract_dispatch'; // 编外 / 合同制 / 劳务派遣

export type RegistrationStatus =
  | 'urgent'        // 48小时内即将截止
  | 'open'          // 正在报名中
  | 'upcoming'      // 即将开始报名
  | 'rolling'       // 长期有效 / 招满即止
  | 'needs_verify'  // 截止时间待人工核实（如日期在图片中）
  | 'expired';      // 已截止

export interface SourceConfig {
  id: string;
  name: string;
  layer: SourceLayer;
  city: string;           // '省直' | '济南' | '青岛' ...
  county?: string;        // '历下区' ...
  url: string;
  extraUrls?: string[];   // 补充入口（如备选栏目页）
  adapter: CmsAdapterType;
  enabled: boolean;
  priority: 1 | 2 | 3;    // 1=核心秒刷, 2=市级/医院/高校/国企, 3=区县长尾
  defaultCategory?: EmploymentCategory;
  linkPattern?: string;   // 可选正则，进一步收敛文章链接
  excludePattern?: string;
  encoding?: 'utf-8' | 'gbk' | 'auto';
  requiresBrowser?: boolean;
  /** 经实测确需兼容老旧政府/高校 TLS 或 HTTP 降级的白名单标记（禁止全局盲降级） */
  allowLegacyTls?: boolean;
  allowHttpFallback?: boolean;
  notes?: string;
}

export interface WechatCheckItem {
  id: string;
  city: string;
  accountName: string;
  focus: string;
  category: string;
  tip?: string;
  isCustom?: boolean;
}

export interface HolidayCalendarData {
  version?: string;
  holidays: string[];
  workdays: string[];
}

export interface RulesBundle {
  version: string;          // e.g. "2026.12.19.1"
  updatedAt: string;        // ISO string
  changelog: string;
  minAppVersion: string;
  sources: SourceConfig[];
  wechatDirectory: WechatCheckItem[];
  holidays?: HolidayCalendarData;
  majorsVersion?: string;
}

export interface SupplementLink {
  title: string;
  url: string;
  publishDate?: string;
  detectedNewDeadline?: string;
  kind?: 'extend' | 'cancel_adjust' | 'post_exam_followup';
}

export type EducationLevel = 'college' | 'bachelor' | 'master' | 'doctor';
export type ProfessionalTitleLevel = 'none' | 'junior' | 'intermediate' | 'associate_senior' | 'senior';
export type GradStatus = 'fresh_current' | 'fresh_grace' | 'experienced';
export type PoliticalStatus =
  | 'cpc_full'
  | 'cpc_probationary'
  | 'cpc_unconfirmed'
  | 'cpc'
  | 'league'
  | 'mass';
export type UniversityTier = '' | 'double_first_class' | '985' | '211' | 'ordinary';
export type SpecialIdentity = 'veteran' | 'grassroots_service' | 'public_funded_grad' | 'disabled';

export interface EducationRecord {
  level: EducationLevel;
  major: string;
  fullTime: boolean;
  hasDegree: boolean;
  gradYear?: number | null;
  universityTier?: UniversityTier;
}

export interface CandidateProfile {
  enabled: boolean;
  education: EducationLevel | '';
  professionalTitle: ProfessionalTitleLevel | '';
  fullTime: boolean;
  hasDegree: boolean;
  majors: string[];
  birthYearMonth: string; // YYYY-MM
  gradStatus: GradStatus | '';
  gradYear: number | null;
  politicalStatus: PoliticalStatus | '';
  // 可折叠选填进阶项（留空表示不卡该条件）
  workYears: number | null;
  certificates: string[];
  explicitMissingCerts?: string[];
  hukouCity: string;
  hukouCounty?: string;
  originCity?: string;
  gender: '' | 'male' | 'female';
  excludeKeywords: string[];
  // v2.0.0 扩展维度
  universityTier?: UniversityTier;
  firstDegreeFullTime?: boolean;
  specialIdentities?: SpecialIdentity[];
  /** 跨专业考研可选前置学历段（如本科计算机 + 硕士工商管理） */
  priorEducations?: EducationRecord[];
}

export type SessionMode = 'main' | 'trial';

export interface TrialProfilePreset {
  id: string;
  label: string;
  profile: CandidateProfile;
  createdAt: string;
  updatedAt: string;
}

export type DocumentKind =
  | 'position_table'
  | 'application_form'
  | 'exam_result'
  | 'adjustment'
  | 'recruitment_notice'
  | 'unknown';

export type ParseState = 'pending' | 'partial' | 'complete' | 'failed';
export type TableCoverage = 'complete' | 'partial' | 'truncated' | 'unknown';
export type MajorMatchKind = 'exact' | 'category' | 'discipline' | 'unlimited' | 'unknown' | 'conflict';
export type DisplayTier = 'precise' | 'qualified' | 'pending' | 'low_fit' | 'mismatch';
export type EligibilityStatus =
  | 'confirmed_eligible'
  | 'likely_eligible_check'
  | 'needs_manual_review'
  | 'low_fit'
  | 'ineligible'
  | 'unset';

export interface SoftReminderItem {
  code: 'cert' | 'hukou' | 'grad_grace' | 'age_boundary' | 'political' | 'physical' | 'work_exp' | 'degree' | 'other';
  label: string;
  requirementText: string;
  source: 'announcement' | 'position';
  positionRef?: string;
}

export interface AttachmentInfo {
  title: string;
  url: string;
  ext: 'xlsx' | 'xls' | 'docx' | 'doc' | 'pdf' | 'zip' | 'image' | 'csv' | 'wps' | 'et' | 'other';
  documentKind?: DocumentKind;
  isPositionTable: boolean;
  parseStatus: 'pending' | 'parsed' | 'skipped' | 'unsupported' | 'failed' | 'retryable_failure';
  parsedRowCount: number;
  errorHint?: string;
  sourcePageUrl?: string;
  contentSha256?: string;
  truncated?: boolean;
  isInlineImage?: boolean;
}

export interface PositionRow {
  rowIndex: number;
  positionCode?: string;
  positionKey?: string;
  sourceName: string;
  unit: string;
  postName: string;
  headcount: number | null;
  education: string;
  degree?: string;
  professionalTitle?: string;
  major: string;
  /** 按学历拆分的专业分支（如本科专业列 vs 研究生专业列） */
  majorByEducation?: {
    college?: string;
    bachelor?: string;
    master?: string;
    doctor?: string;
  };
  age: string;
  gradStatus: string;
  political: string;
  workExp: string;
  gender?: string;
  other: string;
  rawText: string;
}

export type RequirementScope = 'announcement_universal' | 'partial_position_hint';

export interface AnnouncementRequirements {
  minEducation: EducationLevel | null;
  educationText: string;
  requireFullTime: boolean;
  requireDegree?: boolean;
  minTitle?: ProfessionalTitleLevel | null;
  titleText?: string;
  titleOrEducation?: EducationLevel | null;
  /** 学历与职称双向替代条款（如：博士学位或副高级及以上职称） */
  educationOrTitle?: ProfessionalTitleLevel | null;
  minAge?: number | null;
  maxAge: number | null;
  maxAgeMaster: number | null;
  maxAgeDoctor: number | null;
  maxAgeAssociateSenior?: number | null;
  maxAgeSenior?: number | null;
  /** 显式出生年月门槛（YYYY-MM 或 YYYY-MM-DD，表示该日及以后出生） */
  birthDateAfter?: string | null;
  birthDateBefore?: string | null;
  ageBaselineDate?: string | null;
  ageMasterRequiresFresh?: boolean;
  ageDoctorRequiresFresh?: boolean;
  ageText: string;
  freshGradOnly: boolean;
  freshGradIncludesGrace?: boolean;
  freshGradYears: number[];
  gradText: string;
  politicalRequired: 'cpc_full' | 'cpc' | 'cpc_or_league' | null;
  minWorkYears: number | null;
  hukouRequired: string[];
  genderRequired: 'male' | 'female' | null;
  certsRequired: string[];
  universityTierRequired?: UniversityTier;
  physicalNotes?: string[];
  majorsMentioned: string[];
  majorsExtractionComplete?: boolean;
  unlimitedMajor: boolean;
  specialAudience?: string[];
  /** 条件适用范围映射：仅 announcement_universal 允许向岗位行下传 */
  scopeMap?: Record<string, RequirementScope>;
  cardBadges: string[];
  rawExcerpts: string[];
  hasTableInBody: boolean;
  tableCoverage?: TableCoverage;
  parsedAt?: string;
}

export type FitLevel = 'match' | 'maybe' | 'mismatch' | 'unset';

export interface PositionMatchResult {
  position: PositionRow;
  fit: 'match' | 'maybe' | 'mismatch';
  displayTier?: DisplayTier;
  eligibilityStatus?: EligibilityStatus;
  majorMatchKind?: MajorMatchKind;
  relevanceScore?: number;
  lowFitReasons?: string[];
  softReminders?: SoftReminderItem[];
  passReasons: string[];
  uncertainReasons: string[];
  failReasons: string[];
}

export interface TopMatchedPositionSnippet {
  positionKey?: string;
  unit: string;
  postName: string;
  headcount: number | null;
  major: string;
  eligibilityStatus: EligibilityStatus;
}

export interface MatchEvaluation {
  fitLevel: FitLevel;
  /** 五档展示归类：精准对口 / 符合条件 / 信息待核 / 层级低相关 / 明确不符 */
  displayTier: DisplayTier | 'unset';
  /** 资格确定性分级：解耦“主列表可见性”与“100%确认符合” */
  eligibilityStatus?: EligibilityStatus;
  /** 同档内相关性排序分（0~100，分高靠前） */
  relevanceScore: number;
  majorMatchKind: MajorMatchKind;
  coverage: TableCoverage;
  headline: string;
  passReasons: string[];
  uncertainReasons: string[];
  lowFitReasons: string[];
  failReasons: string[];
  softReminders?: SoftReminderItem[];
  topMatchedPositions?: TopMatchedPositionSnippet[];
  matchedPositionCount: number;
  maybePositionCount: number;
  lowFitPositionCount: number;
  totalPositionCount: number;
  positionResults: PositionMatchResult[];
  matchedByExclusion?: string;
}

export interface AiEligibilityReview {
  verdict: 'match' | 'maybe' | 'mismatch';
  summary: string;
  reasons: string[];
  suggestedPositions: string[];
  checkedAt: string;
  profileHash?: string;
  contentHash?: string;
  positionsCount?: number;
  tableCoverage?: TableCoverage;
  model?: string;
}

export interface EnrichProgress {
  running: boolean;
  total: number;
  completed: number;
  parsedPositions: number;
  currentTitle: string;
}

export interface ExamSchedule {
  applyUrl?: string;
  applyUrlSourcePage?: string;
  applyEmail?: string;
  payEndAt?: string | null;
  admitCardStartAt?: string | null;
  admitCardEndAt?: string | null;
  writtenExamAt?: string | null;
  interviewAt?: string | null;
  accountHint?: string;
  customNote?: string;
  scheduleRevision?: number;
  manualOverrides?: string[];
  extractedEvidence?: Record<string, string>;
}

export type ApplicationStage =
  | 'watching'        // 关注中
  | 'preparing'       // 备料拟报
  | 'applied_review'  // 已报名待初审
  | 'wait_payment'    // 待缴费
  | 'paid_exam'       // 已缴费备考
  | 'written_done'    // 已笔试
  | 'interview'       // 进面/资格复审
  | 'rejected'        // 初审未过
  | 'dropped';        // 已放弃

export interface ApplicationTrackerRecord {
  announcementId: string;
  stage: ApplicationStage;
  manualSchedule: ExamSchedule;
  updatedAt: string;
}

export interface SavedPositionRecord {
  id: string;
  announcementId: string;
  announcementTitle?: string;
  announcementCity?: string;
  announcementRegEndAt?: string | null;
  positionKey: string;
  positionCode?: string;
  unit: string;
  postName: string;
  headcount: number | null;
  major: string;
  education: string;
  sourceName: string;
  snapshot: PositionRow;
  note: string;
  staleWarning?: boolean;
  savedAt: string;
}

export interface CalendarEventItem {
  id: string;
  announcementId: string;
  title: string;
  city: string;
  eventType: 'reg_end' | 'pay_end' | 'admit_card' | 'written_exam' | 'interview';
  label: string;
  dateTime: string;      // YYYY-MM-DD or YYYY-MM-DD HH:mm (CST)
  dateYmd: string;       // YYYY-MM-DD
  stage: ApplicationStage | null;
  isBookmarked: boolean;
  isManual: boolean;
  hasConflict?: boolean; // 同日 ≥2 场笔试/面试
}

export interface Announcement {
  id: string;
  fingerprint: string;
  title: string;
  url: string;
  sourceId: string;
  sourceName: string;
  sourceLayer: SourceLayer;
  city: string;
  county: string;
  organization: string;
  publishDate: string;          // YYYY-MM-DD
  regStartAt: string | null;    // YYYY-MM-DD HH:mm (CST)
  regEndAt: string | null;      // YYYY-MM-DD HH:mm (CST)
  regRawText: string;           // 正文提取出的原句
  isRolling?: boolean;          // 独立长期招聘标记（可与硬截止日共存）
  status: RegistrationStatus;
  categories: EmploymentCategory[];
  primaryCategory: EmploymentCategory;
  headcount: number | null;     // 招录人数（如有）
  summary: string;              // 通俗摘要
  isExtended: boolean;          // 是否被补充公告延长报名
  supplements: SupplementLink[];
  altSources: { name: string; url: string }[];
  // 资格门槛、岗位表结构化缓存与解析版本状态
  requirements?: AnnouncementRequirements;
  attachments?: AttachmentInfo[];
  positions?: PositionRow[];
  positionCount?: number;       // 列表投影模式下透传的总岗位数
  enrichmentVersion?: number;
  parseState?: ParseState;
  contentHash?: string;
  isHidden?: boolean;
  hideReason?: string;
  aiReview?: AiEligibilityReview | null;
  // v2.0.0 考务日程与本地 OCR
  examSchedule?: ExamSchedule;
  ocrText?: string;
  ocrStatus?: 'none' | 'done' | 'unavailable' | 'failed';
  // 本地用户状态（主档案视角）
  isBookmarked: boolean;
  isRead: boolean;
  isApplied: boolean;
  trackerStage?: ApplicationStage | null;
  manualSchedule?: ExamSchedule | null;
  savedPositionCount?: number;
  userNote: string;
  firstSeenAt: string;
  lastCheckedAt: string;
  aiEnhanced?: boolean;
  // 列表投影预计算摘要（仅主列表返回，避免经 IPC 传输 600 行大数组）
  listMatchSummary?: Omit<MatchEvaluation, 'positionResults'>;
  searchHitPositions?: number;
}

export interface SourceHealth {
  sourceId: string;
  lastRunAt: string | null;
  lastOkAt: string | null;
  status: 'idle' | 'ok' | 'warn' | 'error';
  httpStatus: number | null;
  latencyMs: number | null;
  foundCount: number;
  activeCount: number;
  errorMessage: string | null;
  consecutiveFailures: number;
}

export interface CrawlProgress {
  running: boolean;
  phase: 'idle' | 'tier1' | 'tier2' | 'tier3' | 'done' | 'cancelled';
  phaseLabel: string;
  totalSources: number;
  completedSources: number;
  successSources: number;
  failedSources: number;
  newFound: number;
  activeFound: number;
  matchedNewFound?: number;
  currentSourceName: string;
  startedAt: string | null;
}

export interface UiPreferences {
  tab?: AnnouncementFilter['tab'];
  city?: string;
  county?: string;
  categories?: EmploymentCategory[];
  sortBy?: AnnouncementFilter['sortBy'];
  fitMode?: 'qualified' | 'all' | 'filtered';
  refreshMode?: 'fast' | 'full';
  theme?: 'light' | 'system' | 'dark';
  density?: 'standard' | 'compact';
  filterCollapsed?: boolean;
  sidebarCollapsed?: boolean;
  listPaneWidth?: number;
  windowBounds?: { x?: number; y?: number; width: number; height: number };
  windowMaximized?: boolean;
  wechatChecked?: Record<string, { followed: boolean; lastCheckedAt?: string }>;
  customWechatItems?: WechatCheckItem[];
}

export interface AppSettings {
  favoriteCities: string[];           // 重点关注城市（优先极速刷新）
  bypassProxyForDomestic: boolean;    // 强制国内官网直连（绕过代理）
  concurrency: number;                // 并发数（默认 12）
  autoCheckUpdateOnStart: boolean;    // 启动自动检查规则与软件更新
  autoCrawlIntervalHours: number;     // 0=关闭，默认 4 小时自动后台刷新
  notifyOnUrgentOrNew: boolean;       // 发现匹配新公告或临近截止时桌面提醒
  minimizeToTrayOnClose?: boolean;    // 默认 true：点右上角关闭缩至系统托盘继续提醒
  launchAtStartup?: boolean;          // 默认 false：开机静默启动到托盘
  trayFirstHintShown?: boolean;       // 首次缩托盘提示是否已展示
  enableLocalOcr?: boolean;           // 默认 true：使用 Windows 自带本地 OCR 增强长图识别
  maintainerMode: boolean;            // 维护者模式（默认关闭，防亲属误触）
  updateRepo: string;                 // e.g. "histurelinker/sd-bianzhi-radar"
  customMirrorBase: string;           // 可选自定义国内镜像/Cloudflare 域名
  githubPublishToken: string;         // 维护者发布可选 Token（安全存储加密，渲染层脱敏）
  projectRoot: string;                // 维护者本机工程目录（默认空，不再硬编码个人路径）
  aiEnabled: boolean;                 // 可选大模型疑难公告增强
  aiBaseUrl: string;
  aiApiKey: string;                   // 仅主进程内部解密后可用，渲染层恒脱敏
  aiModel: string;
  hasAiApiKey?: boolean;
  aiApiKeyMasked?: string;
  hasGithubPublishToken?: boolean;
  githubPublishTokenMasked?: string;
  profileOnboardingDone?: boolean;    // 是否已完成首次进入的个人条件引导
  uiPreferences?: UiPreferences;
}

export interface RulesUpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  changelog: string;
  publishedAt: string;
  downloadUrls: string[];
  sha256: string;
  sourceCount: number;
  rolloutAll: boolean;
  forceUpdate: boolean;
  isCanaryPreview?: boolean;
  mirrorUsed?: string;
  sequence?: number;
  verifiedBySignature?: boolean;
}

export interface HotPatchMeta {
  version: string;
  runtimeCompat: number;
  fileName: string;
  releaseTag?: string;
  sha256: string;
  sizeBytes?: number;
  rulesVersion?: string;
}

export interface AppUpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  changelog: string;
  publishedAt: string;
  updateMode: 'hot_patch' | 'full_installer';
  stagedReady?: boolean;
  patchUrls?: string[];
  patchFileName?: string;
  patchSha256?: string;
  patchSizeBytes?: number;
  runtimeCompat?: number;
  includedRulesVersion?: string;
  installerUrls: string[];
  installerFileName: string;
  sha256: string;
  sizeBytes?: number;
  rolloutAll: boolean;
  forceUpdate: boolean;
  isCanaryPreview?: boolean;
  mirrorUsed?: string;
  sequence?: number;
  verifiedBySignature?: boolean;
}

export interface PublishRulesOptions {
  changelog: string;
  rolloutAll: boolean;
  forceUpdate?: boolean;
}

export interface PublishAppOptions {
  nextVersion: string;
  changelog: string;
  rolloutAll: boolean;
  forceUpdate?: boolean;
  includeFullInstaller?: boolean;
}

export interface UpdateDownloadProgress {
  kind: 'rules' | 'app';
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  mirrorUrl: string;
  stage: 'downloading' | 'verifying' | 'staged' | 'installing' | 'done' | 'error';
  message: string;
}

export interface AnnouncementFilter {
  search?: string;
  city?: string;                // '' = 全省
  county?: string;              // '' = 全部区县
  categories?: EmploymentCategory[];
  tab?: 'active' | 'urgent' | 'upcoming' | 'rolling' | 'needs_verify' | 'saved' | 'expired' | 'all';
  sortBy?: 'smart' | 'urgency' | 'newest' | 'headcount';
  fitMode?: 'qualified' | 'all' | 'filtered';
  onlyUnread?: boolean;
  onlyTodayNew?: boolean;
  sessionMode?: 'main' | 'trial';
  trialProfileId?: string | null;
  lightweight?: boolean;        // true = 列表投影，不返回全量 positions[]
  limit?: number;
  offset?: number;
}

export interface DashboardStats {
  totalActive: number;
  urgentCount: number;
  openCount: number;
  upcomingCount: number;
  rollingCount: number;
  needsVerifyCount: number;
  todayNewCount: number;
  unreadActiveCount?: number;
  bookmarkedCount: number;
  savedTabCount?: number;
  appliedCount: number;
  trackedCount?: number;
  activeTrackedCount?: number;
  savedPositionCount?: number;
  expiredCount: number;
  totalSources: number;
  enabledSources: number;
  healthySources: number;
  warnSources?: number;
  errorSources?: number;
  lastCrawlAt?: string | null;
  lastCrawlMode?: 'fast' | 'full' | 'single' | null;
  lastCrawlSuccessSources?: number | null;
  lastCrawlTotalSources?: number | null;
  lastCrawlNewFound?: number | null;
}

export interface GlobalFitStats {
  totalActive: number;
  confirmedCount: number;
  likelyCheckCount: number;
  pendingCount: number;
  lowFitCount: number;
  ineligibleCount: number;
  filteredTotalCount: number;
}

export interface OcrCapabilityInfo {
  checked: boolean;
  available: boolean;
  language?: string;
  languages?: string[];
  maxImageDimension?: number;
  reason?: string;
}
