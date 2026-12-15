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
  notes?: string;
}

export interface WechatCheckItem {
  id: string;
  city: string;
  accountName: string;
  focus: string;
  category: string;
  tip?: string;
}

export interface RulesBundle {
  version: string;          // e.g. "2026.12.14.1"
  updatedAt: string;        // ISO string
  changelog: string;
  minAppVersion: string;
  sources: SourceConfig[];
  wechatDirectory: WechatCheckItem[];
}

export interface SupplementLink {
  title: string;
  url: string;
  publishDate?: string;
  detectedNewDeadline?: string;
}

export type EducationLevel = 'college' | 'bachelor' | 'master' | 'doctor';
export type ProfessionalTitleLevel = 'none' | 'junior' | 'intermediate' | 'associate_senior' | 'senior';
export type GradStatus = 'fresh_current' | 'fresh_grace' | 'experienced';
export type PoliticalStatus = 'cpc' | 'league' | 'mass';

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
  hukouCity: string;
  gender: '' | 'male' | 'female';
  excludeKeywords: string[];
}

export type DocumentKind =
  | 'position_table'
  | 'application_form'
  | 'exam_result'
  | 'adjustment'
  | 'recruitment_notice'
  | 'unknown';

export type ParseState = 'pending' | 'partial' | 'complete' | 'failed';
export type TableCoverage = 'complete' | 'partial' | 'unknown';
export type MajorMatchKind = 'exact' | 'category' | 'discipline' | 'unlimited' | 'unknown' | 'conflict';
export type DisplayTier = 'precise' | 'qualified' | 'pending' | 'low_fit' | 'mismatch';

export interface AttachmentInfo {
  title: string;
  url: string;
  ext: 'xlsx' | 'xls' | 'docx' | 'doc' | 'pdf' | 'zip' | 'image' | 'other';
  documentKind?: DocumentKind;
  isPositionTable: boolean;
  parseStatus: 'pending' | 'parsed' | 'skipped' | 'unsupported' | 'failed';
  parsedRowCount: number;
  errorHint?: string;
}

export interface PositionRow {
  rowIndex: number;
  sourceName: string;
  unit: string;
  postName: string;
  headcount: number | null;
  education: string;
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
  other: string;
  rawText: string;
}

export interface AnnouncementRequirements {
  minEducation: EducationLevel | null;
  educationText: string;
  requireFullTime: boolean;
  minTitle?: ProfessionalTitleLevel | null;
  titleText?: string;
  titleOrEducation?: EducationLevel | null;
  /** 学历与职称双向替代条款（如：博士学位或副高级及以上职称） */
  educationOrTitle?: ProfessionalTitleLevel | null;
  maxAge: number | null;
  maxAgeMaster: number | null;
  maxAgeDoctor: number | null;
  maxAgeAssociateSenior?: number | null;
  maxAgeSenior?: number | null;
  ageText: string;
  freshGradOnly: boolean;
  freshGradYears: number[];
  gradText: string;
  politicalRequired: 'cpc' | null;
  minWorkYears: number | null;
  hukouRequired: string[];
  genderRequired: 'male' | 'female' | null;
  certsRequired: string[];
  majorsMentioned: string[];
  unlimitedMajor: boolean;
  specialAudience?: string[];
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
  majorMatchKind?: MajorMatchKind;
  relevanceScore?: number;
  lowFitReasons?: string[];
  passReasons: string[];
  uncertainReasons: string[];
  failReasons: string[];
}

export interface MatchEvaluation {
  fitLevel: FitLevel;
  /** 五档精细展示归类：精准对口 / 符合条件 / 信息待核 / 层级低相关 / 明确不符 */
  displayTier: DisplayTier | 'unset';
  /** 同档内相关性排序分（0~100，分高靠前） */
  relevanceScore: number;
  majorMatchKind: MajorMatchKind;
  coverage: TableCoverage;
  headline: string;
  passReasons: string[];
  uncertainReasons: string[];
  lowFitReasons: string[];
  failReasons: string[];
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
  model?: string;
}

export interface EnrichProgress {
  running: boolean;
  total: number;
  completed: number;
  parsedPositions: number;
  currentTitle: string;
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
  regStartAt: string | null;    // ISO or YYYY-MM-DD HH:mm
  regEndAt: string | null;      // ISO or YYYY-MM-DD HH:mm
  regRawText: string;           // 正文提取出的原句
  status: RegistrationStatus;
  categories: EmploymentCategory[];
  primaryCategory: EmploymentCategory;
  headcount: number | null;     // 招录人数（如有）
  summary: string;              // 通俗摘要
  isExtended: boolean;          // 是否被补充公告延长报名
  supplements: SupplementLink[];
  altSources: { name: string; url: string }[];
  // v1.1.0+ 资格门槛、岗位表结构化缓存与解析版本状态
  requirements?: AnnouncementRequirements;
  attachments?: AttachmentInfo[];
  positions?: PositionRow[];
  enrichmentVersion?: number;
  parseState?: ParseState;
  contentHash?: string;
  isHidden?: boolean;
  hideReason?: string;
  aiReview?: AiEligibilityReview | null;
  // 本地用户状态
  isBookmarked: boolean;
  isRead: boolean;
  isApplied: boolean;
  userNote: string;
  firstSeenAt: string;
  lastCheckedAt: string;
  aiEnhanced?: boolean;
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
  currentSourceName: string;
  startedAt: string | null;
}

export interface AppSettings {
  favoriteCities: string[];           // 重点关注城市（优先 20 秒极速刷新）
  bypassProxyForDomestic: boolean;    // 强制国内官网直连（绕过代理）
  concurrency: number;                // 并发数（默认 12）
  autoCheckUpdateOnStart: boolean;    // 启动自动检查规则与软件更新
  autoCrawlIntervalHours: number;     // 0=关闭，默认 4 小时自动后台刷新
  notifyOnUrgentOrNew: boolean;       // 发现紧急或新公告时弹窗提醒
  maintainerMode: boolean;            // 维护者模式（默认关闭，防亲属误触）
  updateRepo: string;                 // e.g. "histurelinker/sd-bianzhi-radar"
  customMirrorBase: string;           // 可选自定义国内镜像/Cloudflare 域名
  githubPublishToken: string;         // 维护者一键发布可选 Token（平时留空用本机 gh）
  projectRoot: string;                // 维护者本机工程目录（供软件内一键打包发版使用）
  aiEnabled: boolean;                 // 可选免费大模型疑难公告增强
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
  profileOnboardingDone?: boolean;    // 是否已完成首次进入的个人条件引导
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
  /** 'hot_patch' = 约 0.3~0.5 MB 轻量代码秒更；'full_installer' = 约 60 MB 完整安装程序 */
  updateMode: 'hot_patch' | 'full_installer';
  /** 轻量热更包是否已在后台静默预下载并校验就绪（点一下 1 秒重启生效） */
  stagedReady?: boolean;
  /** 轻量热更包候选下载地址 */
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
  /** false（默认）= 极速只发约 0.3~0.5 MB 轻量热更包；true = 同步重打完整安装程序 */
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
  sortBy?: 'urgency' | 'newest' | 'headcount';
  onlyUnread?: boolean;
}

export interface DashboardStats {
  totalActive: number;      // urgent + open + upcoming + rolling + needs_verify
  urgentCount: number;
  openCount: number;
  upcomingCount: number;
  rollingCount: number;
  needsVerifyCount: number;
  todayNewCount: number;
  bookmarkedCount: number;
  appliedCount: number;
  expiredCount: number;
  totalSources: number;
  enabledSources: number;
  healthySources: number;
}
