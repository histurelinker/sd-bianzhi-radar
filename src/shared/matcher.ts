import {
  Announcement,
  CandidateProfile,
  DisplayTier,
  EducationLevel,
  EducationRecord,
  EligibilityStatus,
  MajorMatchKind,
  MatchEvaluation,
  PositionMatchResult,
  PositionRow,
  ProfessionalTitleLevel,
  SoftReminderItem,
  SpecialIdentity,
  TableCoverage,
  TopMatchedPositionSnippet,
  UniversityTier,
} from './types';
import {
  expandUserMajors,
  ExpandedMajorProfile,
  matchMajorRequirement,
} from './major-taxonomy';
import { SHANDONG_REGIONS } from './shandong-regions';

export const DEFAULT_CANDIDATE_PROFILE: CandidateProfile = {
  enabled: false,
  education: '',
  professionalTitle: '',
  fullTime: true,
  hasDegree: true,
  majors: [],
  birthYearMonth: '',
  gradStatus: '',
  gradYear: null,
  politicalStatus: '',
  workYears: null,
  certificates: [],
  explicitMissingCerts: [],
  hukouCity: '',
  hukouCounty: '',
  originCity: '',
  gender: '',
  excludeKeywords: [],
  universityTier: '',
  firstDegreeFullTime: true,
  specialIdentities: [],
  priorEducations: [],
};

export const EDU_RANK: Record<EducationLevel, number> = {
  college: 1,
  bachelor: 2,
  master: 3,
  doctor: 4,
};

export const EDU_LABEL: Record<EducationLevel, string> = {
  college: '大专',
  bachelor: '本科',
  master: '硕士研究生',
  doctor: '博士研究生',
};

export const TITLE_RANK: Record<ProfessionalTitleLevel, number> = {
  none: 0,
  junior: 1,
  intermediate: 2,
  associate_senior: 3,
  senior: 4,
};

export const TITLE_LABEL: Record<ProfessionalTitleLevel, string> = {
  none: '无职称',
  junior: '初级职称',
  intermediate: '中级职称',
  associate_senior: '副高级职称',
  senior: '正高级职称',
};

const UNIVERSITY_TIER_RANK: Record<UniversityTier, number> = {
  '': 0,
  ordinary: 1,
  double_first_class: 2,
  '211': 3,
  '985': 4,
};

const CN_NUM_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseSmallNum(raw: string): number | null {
  if (/^\d{1,2}$/.test(raw)) return Number(raw);
  return CN_NUM_MAP[raw] ?? null;
}

function stripInstAndAdminNoise(s: string): string {
  return (s || '')
    .replace(/(?:医学高等专科学校|师范高等专科学校|高等专科学校|专科学校|职业技术学院|职业学院)/g, '')
    .replace(/博士后(?:管理办公室|科研流动站|工作站)(?:行政|管理|助理|工作人员)?/g, '管理岗位');
}

export function collapseCjkSpaces(s: string): string {
  let out = s || '';
  let prev = '';
  while (out !== prev) {
    prev = out;
    out = out.replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa5])/g, '$1$2');
  }
  return out;
}

export function isGarbagePositionRow(pos: PositionRow): boolean {
  const unit = collapseCjkSpaces((pos.unit || '').trim());
  const post = collapseCjkSpaces((pos.postName || '').trim());
  const edu = collapseCjkSpaces((pos.education || '').trim());
  const major = collapseCjkSpaces((pos.major || '').trim());
  const other = collapseCjkSpaces((pos.other || '').trim());

  if (/^(?:学历|学历要求|学历及学位|学历学位|文化程度)$/.test(edu)) return true;
  if (
    /^(?:岗位类别|岗位名称|招聘岗位|岗位及代码|职位名称)$/.test(post) &&
    (/^(?:单位名称|招聘单位|用人单位|主管部门|部门)$/.test(unit) ||
      /^(?:专业|专业要求|专业名称|招聘专业名称|所需专业|学科专业)$/.test(major))
  ) {
    return true;
  }

  if (
    /^(?:性别|民族|出生年月|身份证号|身份证号码|工作单位|授奖单位|家庭成员|联系电话|应聘单位|见|\(公章\)|（公章）|公章|工作单位意见|主管部门意见)$/.test(
      edu
    )
  ) {
    return true;
  }
  if (
    /^(?:户口|应聘岗位|主管部门意见|工作单位意见|月|日)$/.test(major) &&
    !/(?:大专|专科|本科|硕士|博士|研究生|高中|中专|不限)/.test(edu)
  ) {
    return true;
  }

  if (
    edu.length >= 45 &&
    !/(?:大专|专科|高职|本科|学士|硕士|博士|研究生|高中|中专|技校|不限|无要求)/.test(edu) &&
    ((unit.length >= 16 && edu.startsWith(unit.slice(0, 16))) ||
      /(?:成立于\d{4}年|注册资本|全资子公司|公司立足|致力于打造)/.test(edu))
  ) {
    return true;
  }

  if (/^x{3,}$/i.test(post) || /^x{3,}(?:\s+x{3,})*$/i.test(major)) return true;
  if (/毕业证上的专业名称|格式[：:]\s*X{3,}/i.test(`${major} ${other}`)) return true;

  if (/^(?:企业地址|单位地址|联系地址|联系电话|联系人|报名电话|公司简介|企业简介)[：:]/.test(post)) {
    return true;
  }
  if (/^\d{9,16}$/.test(post) || /^核减\d+名/.test(post)) return true;

  return false;
}

export function hasConfiguredProfile(profile?: CandidateProfile | null): boolean {
  if (!profile || !profile.enabled) return false;
  return Boolean(
    profile.education ||
      profile.professionalTitle ||
      (profile.majors && profile.majors.length > 0) ||
      (profile.priorEducations && profile.priorEducations.length > 0) ||
      profile.birthYearMonth ||
      profile.gradStatus ||
      profile.politicalStatus ||
      profile.workYears !== null ||
      (profile.certificates && profile.certificates.length > 0) ||
      profile.hukouCity ||
      profile.gender ||
      (profile.excludeKeywords && profile.excludeKeywords.length > 0)
  );
}

function hasCoreQualificationProfile(profile: CandidateProfile): boolean {
  return Boolean(
    profile.education ||
      profile.professionalTitle ||
      (profile.majors && profile.majors.length > 0) ||
      (profile.priorEducations && profile.priorEducations.length > 0) ||
      profile.birthYearMonth ||
      profile.gradStatus ||
      profile.politicalStatus ||
      profile.workYears !== null
  );
}

function parseBaselineDate(baselineYmd?: string | null, fallbackNow: Date = new Date()): Date {
  if (baselineYmd) {
    const m = baselineYmd.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/);
    if (m) {
      return new Date(Number(m[1]), Number(m[2]) - 1, m[3] ? Number(m[3]) : 1);
    }
  }
  return fallbackNow;
}

export function calculateAgeYears(birthYearMonth: string, now: Date = new Date()): number | null {
  const m = (birthYearMonth || '').match(/^(\d{4})[-/.年](\d{1,2})/);
  if (!m) return null;
  const by = Number(m[1]);
  const bm = Number(m[2]);
  if (by < 1950 || by > 2015 || bm < 1 || bm > 12) return null;
  let age = now.getFullYear() - by;
  if (now.getMonth() + 1 < bm) {
    age -= 1;
  }
  return age;
}

function parseYmTuple(ym?: string | null): { y: number; m: number; d?: number } | null {
  if (!ym) return null;
  const m = ym.match(/^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2}))?/);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: m[3] ? Number(m[3]) : undefined };
}

/**
 * 独立校验出生年月上限（birthDateAfter，如 1990年5月以后出生 → 不能早于该月）
 */
function checkBirthDateAfterBound(
  birthYearMonth: string,
  birthDateAfter?: string | null
): { status: 'pass' | 'boundary' | 'fail'; reason: string } | null {
  if (!birthDateAfter) return null;
  const u = parseYmTuple(birthYearMonth);
  const req = parseYmTuple(birthDateAfter);
  if (!u || !req) return null;
  const uVal = u.y * 12 + u.m;
  const rVal = req.y * 12 + req.m;
  if (uVal < rVal) {
    return { status: 'fail', reason: `出生年月超限（要求 ${birthDateAfter} 以后出生，你为 ${birthYearMonth}）` };
  }
  if (uVal === rVal && req.d && req.d > 1) {
    return {
      status: 'boundary',
      reason: `出生年月与截止日（${birthDateAfter} 以后出生）同月，请按身份证具体出生日核对`,
    };
  }
  return { status: 'pass', reason: `出生年月符合（要求 ${birthDateAfter} 以后出生）` };
}

/**
 * 独立校验出生年月下限（birthDateBefore，如 2008年5月以前出生 → 须满 18 周岁，绝不短接上限年龄 maxAge！）
 */
function checkBirthDateBeforeBound(
  birthYearMonth: string,
  birthDateBefore?: string | null
): { status: 'pass' | 'fail'; reason: string } | null {
  if (!birthDateBefore) return null;
  const u = parseYmTuple(birthYearMonth);
  const req = parseYmTuple(birthDateBefore);
  if (!u || !req) return null;
  const uVal = u.y * 12 + u.m;
  const rVal = req.y * 12 + req.m;
  if (uVal > rVal) {
    return { status: 'fail', reason: `未达最低年龄（要求 ${birthDateBefore} 以前出生）` };
  }
  return { status: 'pass', reason: `最低年龄符合（要求 ${birthDateBefore} 以前出生）` };
}

export function detectMinEducationFromText(
  text: string,
  fromEduColumn = true
): {
  minEdu: EducationLevel | null;
  requireFullTime: boolean;
  requireDegree: boolean;
  orTitle: ProfessionalTitleLevel | null;
  explicitUnlimited: boolean;
  belowCollege: boolean;
} {
  const emptyRes = {
    minEdu: null,
    requireFullTime: false,
    requireDegree: false,
    orTitle: null,
    explicitUnlimited: false,
    belowCollege: false,
  };
  const cleanedRaw = collapseCjkSpaces(stripInstAndAdminNoise(text || '')).trim();
  if (!cleanedRaw) return emptyRes;

  if (
    (fromEduColumn && /^(?:不限|无要求|无|学历不限|不限学历|无学历要求)$/.test(cleanedRaw)) ||
    (/(?:学历不限|不限学历|无学历要求)/.test(cleanedRaw) &&
      !/(?:大专|专科|本科|学士|硕士|博士|研究生)/.test(cleanedRaw))
  ) {
    return { ...emptyRes, explicitUnlimited: true };
  }

  const clauses = cleanedRaw
    .split(/[。；;\n]/)
    .map((rawClause) => {
      let c = rawClause.trim();
      if (!c) return '';
      c = c.replace(/(?:，|,)?[^，,。；;\n]{0,10}(?:博士|硕士|研究生|本科)(?:研究生|学历|学位)?(?:者)?优先[^，,。；;\n]{0,6}/g, '');
      if (!fromEduColumn) {
        c = c
          .replace(
            /(?:承担|讲授|主讲|从事|负责|开展|参与|指导)[^，,。；;\n]{0,24}?(?:本科|研究生|硕士|博士|专科)[^，,。；;\n]{0,14}?(?:教学|课程|专业课|实验|实习|培养|论文|学生|生)/g,
            ''
          )
          .replace(/(?:本科生|研究生|硕士生|博士生)(?:培养|教学|管理|指导|辅导|课程|招生)/g, '')
          .replace(/(?:第一学历|本科阶段|本科起点|硕士阶段)(?:须|需|应)?(?:为|具有|是)?[^，,。；;\n]{0,24}/g, '');
      }
      return c.trim();
    })
    .filter((c) => {
      if (!c) return false;
      const isAgeOrBenefit = /(周岁|岁以下|岁及以下|岁以内|安家费|补贴|津贴|放宽|优先|免笔试)/.test(c);
      const isExplicitEdu = /(?:具有|具备|取得|获得|须为|应为|要求|限|学历|学位|研究生|本科|大专|博士[；;]|^博士)/.test(
        c.replace(/博士[^，。；]{0,12}(?:周岁|放宽|优先|安家费|补贴)/g, '')
      );
      if (isAgeOrBenefit && !isExplicitEdu) return false;
      if (!fromEduColumn) {
        return /(?:具有|具备|须为|应为|须具有|要求|限|取得|学历|学位|及以上|以上|博士研究生|硕士研究生|大学本科|大专学历|专科学历|^(?:博士|硕士|学士)(?:及以上|以上)?$)/.test(
          c
        );
      }
      return true;
    });
  const s = clauses.join('；');
  if (!s) return emptyRes;

  const belowCollege =
    /(?:中专|技校|高中|初中)(?:\/(?:中专|技校|高中|技校))?(?:及以上|以上|学历|以下)?/.test(s) &&
    !/(?:大专|专科|高职|本科|学士|硕士|博士|研究生)/.test(s);

  const levels: EducationLevel[] = [];
  if (/(?:大专|专科|高职)(?!专病|门诊|医院|中心)/.test(s)) levels.push('college');
  if (/(?:本科|学士|大学学历)/.test(s)) levels.push('bachelor');

  const hasMaster = /硕士/.test(s);
  const hasDoctor = /博士/.test(s);
  const hasGrad = /研究生/.test(s);

  if (hasMaster || (hasGrad && !hasDoctor)) {
    levels.push('master');
  }
  if (hasDoctor) {
    levels.push('doctor');
  }

  let minEdu: EducationLevel | null = null;
  for (const lv of levels) {
    if (!minEdu || EDU_RANK[lv] < EDU_RANK[minEdu]) {
      minEdu = lv;
    }
  }

  let orTitle: ProfessionalTitleLevel | null = null;
  if (
    /(?:博士|博士研究生|博士学位)[^。；;]{0,10}(?:或|\/|、)[^。；;]{0,12}(?:正高|副高|高级职称|高级专业技术|教授|主任医师)/.test(s) ||
    /(?:正高|副高|高级职称|高级专业技术|教授|主任医师)[^。；;]{0,10}(?:或|\/)[^。；;]{0,10}(?:博士|博士研究生|博士学位)/.test(s)
  ) {
    orTitle = /副高|高级职称|高级专业技术|副主任医师|副教授/.test(s) ? 'associate_senior' : 'senior';
  } else if (
    /(?:硕士|研究生)[^。；;]{0,10}(?:或|\/)[^。；;]{0,10}(?:中级|副高|高级)/.test(s) ||
    /(?:中级职称|中级专业技术)[^。；;]{0,10}(?:或|\/)[^。；;]{0,10}(?:硕士|研究生)/.test(s)
  ) {
    orTitle = 'intermediate';
  }

  const sForFullTimeNeg = s
    .replace(/(?:不含|不包括|不接受|不招|拒绝)[^，。；;\n]{0,8}非全日制/g, '')
    .replace(/非全日制[^，。；;\n]{0,8}(?:不得|不可|不能|除外)/g, '');
  const bansPartTime =
    /(?:不含|不包括|不接受|不招|拒绝)[^，。；;\n]{0,8}非全日制|非全日制[^，。；;\n]{0,8}(?:不得|不可|不能|除外)/.test(s);
  const requireFullTime =
    (bansPartTime || /全日制|普通高校统招|统招/.test(s)) && !/非全日制|不限全日制/.test(sForFullTimeNeg);
  const requireDegree =
    /(相应学位|对应学位|学士(?:及以上|以上)?学位|硕士(?:及以上|以上)?学位|博士(?:及以上|以上)?学位|学历及学位|学历学位)/.test(
      s
    ) && !/不要求学位|无学位要求/.test(s);

  return {
    minEdu,
    requireFullTime,
    requireDegree,
    orTitle,
    explicitUnlimited: false,
    belowCollege,
  };
}

function detectPositionEducation(pos: PositionRow): {
  minEdu: EducationLevel | null;
  requireFullTime: boolean;
  requireDegree: boolean;
  orTitle: ProfessionalTitleLevel | null;
  explicitUnlimited: boolean;
  belowCollege: boolean;
} {
  let eduInput = pos.education || '';
  if (!eduInput && !pos.other && pos.rawText) {
    const mInline = pos.rawText.match(/(?:^|\s|\d[.、])学历(?:学位)?(?:要求)?[：:]([^；;\n。]{2,40})/);
    if (mInline) eduInput = mInline[1];
  }
  const eduCollapsed = collapseCjkSpaces(eduInput).replace(/\s+/g, '');
  const degCollapsed = collapseCjkSpaces(pos.degree || '').replace(/\s+/g, '');
  const fromEdu = detectMinEducationFromText(eduInput, true);
  const fromOther = detectMinEducationFromText(pos.other || '', false);
  const postClean = collapseCjkSpaces(stripInstAndAdminNoise(pos.postName || ''));
  const otherClean = collapseCjkSpaces(stripInstAndAdminNoise(pos.other || '')).trim();
  const firstOtherSeg = (otherClean.split(/[；;。\n]/)[0] || '').trim();

  const explicitDegRequired =
    Boolean(degCollapsed && !/^(?:不限|无|无要求|-|—|\/)$/.test(degCollapsed)) &&
    /(学士|硕士|博士|相应学位|学位)/.test(degCollapsed);

  const leadingDegreeDoctor =
    /^博士/.test(degCollapsed) ||
    /^(?:博士(?:学位|研究生|及以上|以上)?)$/.test(firstOtherSeg) ||
    /(?:^|[；;。\s])(?:具有|取得|须具有)?博士学位(?=[；;。\s,，]|$)/.test(otherClean);
  const leadingDegreeMaster =
    /^硕士/.test(degCollapsed) || /^(?:硕士(?:学位|研究生|及以上|以上)?)$/.test(firstOtherSeg);
  const leadingDegreeBachelor =
    /^学士/.test(degCollapsed) || /^(?:学士(?:学位|及以上|以上)?)$/.test(firstOtherSeg);

  let minEdu = fromEdu.minEdu;
  if (!minEdu && !fromEdu.explicitUnlimited && !fromEdu.belowCollege) {
    if (leadingDegreeDoctor) minEdu = 'doctor';
    else if (leadingDegreeMaster) minEdu = 'master';
    else if (leadingDegreeBachelor) minEdu = 'bachelor';
    else minEdu = fromOther.minEdu;
  }

  const requireFullTime = fromEdu.requireFullTime || fromOther.requireFullTime;
  const requireDegree =
    fromEdu.requireDegree ||
    fromOther.requireDegree ||
    explicitDegRequired ||
    leadingDegreeDoctor ||
    leadingDegreeMaster ||
    leadingDegreeBachelor;
  const orTitle = fromEdu.orTitle || fromOther.orTitle;

  const eduIsGenericGrad =
    /^(?:普通)?(?:全日制)?(?:研究生(?:及以上|以上|学历)?|硕士研究生或博士研究生|)$/.test(eduCollapsed);
  const postIsExplicitDoctor =
    /^(?:博士|博士后)/.test(postClean) || /(?:博士岗|博士岗位|博士专场|博士\d+)/.test(postClean);
  const otherStartsDoctor =
    leadingDegreeDoctor ||
    (/(?:^|[；;。\s])博士(?:研究生|学位|学历)?(?=[；;。\s,，]|$)/.test(otherClean) &&
      !/硕士/.test(firstOtherSeg) &&
      !/本科|学士/.test(firstOtherSeg));

  if (
    eduIsGenericGrad &&
    (postIsExplicitDoctor || otherStartsDoctor) &&
    !/本科|硕士/.test(eduCollapsed)
  ) {
    minEdu = 'doctor';
  }

  return {
    minEdu,
    requireFullTime,
    requireDegree,
    orTitle,
    explicitUnlimited: fromEdu.explicitUnlimited || (!minEdu && fromOther.explicitUnlimited),
    belowCollege: fromEdu.belowCollege || (!minEdu && fromOther.belowCollege),
  };
}

export function detectMinTitleFromText(
  text: string,
  fromTitleColumn = false
): {
  minTitle: ProfessionalTitleLevel | null;
  orEducation: EducationLevel | null;
} {
  const raw = (text || '').trim();
  if (!raw || /不限职称|职称不限|无职称要求/.test(raw)) {
    return { minTitle: null, orEducation: null };
  }

  const clauses = raw
    .split(/[。；;\n]/)
    .map((c) => c.trim())
    .filter((c) => c && !/(?:优先|放宽至|安家费|补贴|津贴|免笔试|不要求.*职称|无需.*职称)/.test(c));

  const s = clauses.join('；');
  if (!s) return { minTitle: null, orEducation: null };

  let orEducation: EducationLevel | null = null;
  if (
    /(?:博士|博士研究生|博士学位)[^。；;]{0,10}(?:或|\/|、)[^。；;]{0,12}(?:正高|副高|高级职称|高级专业技术|教授|主任医师|中级)/.test(
      s
    ) ||
    /(?:正高|副高|高级职称|高级专业技术|教授|主任医师)[^。；;]{0,10}(?:或|\/)[^。；;]{0,10}(?:博士|博士研究生|博士学位)/.test(
      s
    )
  ) {
    orEducation = 'doctor';
  } else if (
    /(?:硕士|研究生)[^。；;]{0,10}(?:或|\/)[^。；;]{0,10}(?:中级|副高|高级)/.test(s) ||
    /(?:中级职称|中级专业技术)[^。；;]{0,10}(?:或|\/)[^。；;]{0,10}(?:硕士|研究生)/.test(s)
  ) {
    orEducation = 'master';
  }

  const cleaned = s
    .replace(/(初级中学|高级中学|中小学|高级技工|高中教师|初中教师|初级会计|中级会计)/g, '')
    .replace(/(教授助理|助理教授|科研助理|教学助理|院长助理|校长助理|博士后管理办公室)/g, '')
    .replace(/专技(?:1[123]|十一|十二|十三)(?:级|岗)?/g, '入门初级岗');

  const levels: ProfessionalTitleLevel[] = [];

  if (/(?:具有|具备|须有|需有|持有|取得)[^。；;]{0,8}初级(?:专业技术)?(?:职称|资格|职务)/.test(cleaned)) {
    levels.push('junior');
  }

  if (
    (fromTitleColumn &&
      /(?:^|[\s、,，/])(?:中级|中级岗|中级岗位|专业技术中级|专技(?:[89]|10)(?!\d)|专技[八九十](?![一二三]))/.test(
        cleaned
      )) ||
    /(?:中级(?:及以上)?(?:专业技术)?(?:职称|职务|资格)|讲师及以上|主治医师|主管护师|中级工程师|专技(?:[89]|10)(?:级|岗)(?!\d)|专技[八九十](?:级|岗)(?![一二三]))/.test(
      cleaned
    )
  ) {
    levels.push('intermediate');
  }

  const noSubSenior = cleaned.replace(
    /(?:副教授|副研究员|副研究馆员|副编审|副译审|副主任医师|副主任护师|副主任药师|副主任技师|副高(?:级)?(?:专业技术)?(?:职称|职务|资格)?)/g,
    ''
  );
  if (
    (fromTitleColumn && /(?:正高(?:级)?|专业技术正高|专技[1-4](?!\d)|专技[一二三四](?![一二三]))/.test(noSubSenior)) ||
    /(?:正高(?:级)?(?:专业技术)?(?:职称|职务|资格)?|正高级工程师|正高级会计师|正高级经济师|正高级实验师|正高级农艺师|正高级政工师|正高级统计师|正高级审计师|正高级讲师|正高级教师|教授(?:职称|职务|岗)?(?!级高工)|研究馆员|编审|译审|主任医师|主任护师|主任药师|主任技师|主任记者|主任编辑|播音指导|专技[1-4](?:级|岗)(?!\d)|专技[一二三四](?:级|岗))/.test(
      noSubSenior
    )
  ) {
    levels.push('senior');
  }

  const noSeniorPrefix = cleaned.replace(
    /正高(?:级)?(?:及以上)?(?:专业技术)?(?:职称|职务|资格|工程师|会计师|经济师|实验师|农艺师|政工师|统计师|审计师|讲师|教师|岗位|岗)?/g,
    ''
  );
  if (
    (fromTitleColumn && /(?:副高|副高级|高级岗|高级岗位|专业技术副高|专技[567](?!\d)|专技[五六七])/.test(noSeniorPrefix)) ||
    /(?:副高(?:级)?(?:及以上)?(?:专业技术)?(?:职称|职务|资格)?|高级(?:专业技术)?(?:职称|职务|岗位)|副教授|副研究员|副研究馆员|副编审|副译审|副主任医师|副主任护师|副主任药师|副主任技师|高级工程师|高级会计师|高级经济师|高级实验师|高级农艺师|高级畜牧师|高级政工师|高级统计师|高级审计师|高级讲师|高级教师|高级记者|高级编辑|专技[567](?:级|岗)(?!\d)|专技[五六七](?:级|岗))/.test(
      noSeniorPrefix
    )
  ) {
    levels.push('associate_senior');
  }

  if (levels.length === 0) return { minTitle: null, orEducation: null };

  let minTitle: ProfessionalTitleLevel = levels[0];
  for (const lv of levels) {
    if (TITLE_RANK[lv] < TITLE_RANK[minTitle]) minTitle = lv;
  }

  return { minTitle, orEducation };
}

function checkEducationSatisfied(
  userEdu: EducationLevel,
  userTitle: ProfessionalTitleLevel | '',
  minEdu: EducationLevel,
  orTitle: ProfessionalTitleLevel | null
): { ok: boolean; reason: string } {
  if (EDU_RANK[userEdu] >= EDU_RANK[minEdu]) {
    return { ok: true, reason: `学历符合（要求${EDU_LABEL[minEdu]}及以上）` };
  }
  if (orTitle && userTitle && TITLE_RANK[userTitle] >= TITLE_RANK[orTitle]) {
    return {
      ok: true,
      reason: `满足替代职称条件（${TITLE_LABEL[orTitle]}及以上可替代${EDU_LABEL[minEdu]}）`,
    };
  }
  return {
    ok: false,
    reason: `要求${EDU_LABEL[minEdu]}及以上（你当前为${EDU_LABEL[userEdu]}）`,
  };
}

function checkTitleSatisfied(
  userTitle: ProfessionalTitleLevel,
  userEdu: EducationLevel | '',
  minTitle: ProfessionalTitleLevel,
  orEducation: EducationLevel | null
): { ok: boolean; reason: string } {
  if (TITLE_RANK[userTitle] >= TITLE_RANK[minTitle]) {
    return { ok: true, reason: `职称符合（要求${TITLE_LABEL[minTitle]}及以上）` };
  }
  if (orEducation && userEdu && EDU_RANK[userEdu] >= EDU_RANK[orEducation]) {
    return {
      ok: true,
      reason: `满足替代学历条件（${EDU_LABEL[orEducation]}及以上可替代${TITLE_LABEL[minTitle]}）`,
    };
  }
  return {
    ok: false,
    reason: `要求${TITLE_LABEL[minTitle]}及以上（你当前为${TITLE_LABEL[userTitle]}）`,
  };
}

export interface AgeLimitDetail {
  minAge: number | null;
  maxAge: number | null;
  birthDateAfter: string | null;
  birthDateBefore: string | null;
  requiresFreshForRelax?: boolean;
}

/**
 * 5 级优先年龄解析（H04）：支持出生年月、18岁下限、正高不串副高、应届硕博放宽判定、博士仅当原文覆盖“研究生/博士”时继承
 */
export function detectAgeLimitDetailed(
  text: string,
  userEdu: EducationLevel | '',
  userTitle: ProfessionalTitleLevel | '' = '',
  userGradStatus: CandidateProfile['gradStatus'] = ''
): AgeLimitDetail {
  const s = (text || '').trim();
  const empty: AgeLimitDetail = { minAge: null, maxAge: null, birthDateAfter: null, birthDateBefore: null };
  if (!s || /年龄不限|不限年龄/.test(s)) return empty;

  let minAge: number | null = null;
  if (/(?:年满|满)?\s*18\s*周?岁(?:以上|及以上)|18\s*[-~～至到]\s*\d{2}\s*周?岁/.test(s)) {
    minAge = 18;
  }

  let birthDateAfter: string | null = null;
  let birthDateBefore: string | null = null;
  const mBirth = s.match(/(19[6-9]\d|200\d)\s*[年.\-/]\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?\s*(?:及)?以后出生/);
  if (mBirth) {
    const idx = mBirth.index || 0;
    const prefix = s.slice(Math.max(0, idx - 22), idx);
    if (!/(?:博士|硕士|研究生|正高|副高|高级职称|放宽)/.test(prefix)) {
      const y = Number(mBirth[1]);
      const mo = String(Number(mBirth[2])).padStart(2, '0');
      const d = mBirth[3] ? `-${String(Number(mBirth[3])).padStart(2, '0')}` : '';
      birthDateAfter = `${y}-${mo}${d}`;
    }
  }
  const mBefore = s.match(/(200\d|201\d)\s*[年.\-/]\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?\s*(?:及)?以前出生/);
  if (mBefore) {
    const y = Number(mBefore[1]);
    const mo = String(Number(mBefore[2])).padStart(2, '0');
    const d = mBefore[3] ? `-${String(Number(mBefore[3])).padStart(2, '0')}` : '';
    birthDateBefore = `${y}-${mo}${d}`;
  }

  let baseMax: number | null = null;
  let masterMax: number | null = null;
  let doctorMax: number | null = null;
  let masterNeedsFresh = false;
  let doctorNeedsFresh = false;
  let assocSeniorMax: number | null = null;
  let seniorMax: number | null = null;

  const mBoth = s.match(/(应届)?(?:硕士|研究生)[、及和与]博士(?:研究生)?[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mBoth) {
    const n = Number(mBoth[2]);
    if (n >= 26 && n <= 58) {
      masterMax = Math.max(masterMax || 0, n);
      doctorMax = Math.max(doctorMax || 0, n);
      if (mBoth[1]) {
        masterNeedsFresh = true;
        doctorNeedsFresh = true;
      }
    }
  }
  const mDoc = s.match(/(应届)?博士(?:研究生)?[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mDoc) {
    const n = Number(mDoc[2]);
    if (n >= 26 && n <= 58) {
      doctorMax = Math.max(doctorMax || 0, n);
      if (mDoc[1]) doctorNeedsFresh = true;
    }
  }
  const mMas = s.match(/(应届)?(硕士|研究生)[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mMas) {
    const n = Number(mMas[3]);
    if (n >= 24 && n <= 55) {
      masterMax = Math.max(masterMax || 0, n);
      if (mMas[1]) masterNeedsFresh = true;
      if (mMas[2] === '研究生' && !/仅限硕士/.test(s)) {
        doctorMax = Math.max(doctorMax || 0, n);
        if (mMas[1]) doctorNeedsFresh = true;
      }
    }
  }
  const mSen = s.match(/正高(?:级)?[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mSen) seniorMax = Number(mSen[1]);
  const sNoSenior = s.replace(/正高(?:级)?(?:及以上)?(?:专业技术)?(?:职称|职务|资格|岗位)?/g, '');
  const mAssoc = sNoSenior.match(/(?:副高(?:级)?|高级职称)[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mAssoc) assocSeniorMax = Number(mAssoc[1]);

  const cleanedForCap = s.replace(/(?:年满|满)?\s*18\s*周?岁(?:以上|及以上)/g, '');
  const capMatches = [
    ...cleanedForCap.matchAll(/(?:年龄(?:在|为)?|不超过|≤|<=)?(\d{2})\s*周?岁(?:及以下|以下|以内)/g),
    ...cleanedForCap.matchAll(/不超过\s*(\d{2})\s*周?岁/g),
    ...cleanedForCap.matchAll(/[≤<=]\s*(\d{2})\s*周?岁?/g),
  ];
  for (const m of capMatches) {
    const n = Number(m[1]);
    if (n < 22 || n > 58) continue;
    const idx = m.index ?? 0;
    const clauseBreak = Math.max(
      cleanedForCap.lastIndexOf('，', idx),
      cleanedForCap.lastIndexOf(',', idx),
      cleanedForCap.lastIndexOf('；', idx),
      cleanedForCap.lastIndexOf(';', idx),
      cleanedForCap.lastIndexOf('。', idx),
      cleanedForCap.lastIndexOf('\n', idx)
    );
    const prefix = cleanedForCap.slice(Math.max(clauseBreak + 1, idx - 22), idx);
    if (/(?:博士|正高|副高|高级职称|急需紧缺)/.test(prefix) && !/本科/.test(prefix)) {
      if (/博士/.test(prefix)) doctorMax = Math.max(doctorMax || 0, n);
      continue;
    }
    if (/(?:硕士|研究生)/.test(prefix) && !/本科/.test(prefix)) {
      masterMax = Math.max(masterMax || 0, n);
      continue;
    }
    if (baseMax === null || n > baseMax) baseMax = n;
  }

  let limit = baseMax;
  let requiresFreshForRelax = false;
  const isFresh = userGradStatus === 'fresh_current' || userGradStatus === 'fresh_grace' || !userGradStatus;

  if (userEdu === 'doctor' && doctorMax) {
    if (!doctorNeedsFresh || isFresh) {
      limit = Math.max(limit || 0, doctorMax);
      if (doctorNeedsFresh && userGradStatus === 'fresh_grace') requiresFreshForRelax = true;
    }
  } else if (userEdu === 'master' && masterMax) {
    if (!masterNeedsFresh || isFresh) {
      limit = Math.max(limit || 0, masterMax);
      if (masterNeedsFresh && userGradStatus === 'fresh_grace') requiresFreshForRelax = true;
    }
  }
  if (userTitle === 'senior' && seniorMax) limit = Math.max(limit || 0, seniorMax);
  if ((userTitle === 'associate_senior' || userTitle === 'senior') && assocSeniorMax) {
    limit = Math.max(limit || 0, assocSeniorMax);
  }

  return { minAge, maxAge: limit, birthDateAfter, birthDateBefore, requiresFreshForRelax };
}

export function detectAgeLimitForUser(
  text: string,
  userEdu: EducationLevel | '',
  userTitle: ProfessionalTitleLevel | '' = '',
  userGradStatus: CandidateProfile['gradStatus'] = ''
): number | null {
  return detectAgeLimitDetailed(text, userEdu, userTitle, userGradStatus).maxAge;
}

export interface ParsedCertRequirements {
  requiredNow: string[];
  oneOfGroups: string[][];
}

export function detectRequiredCertsDetailed(text: string): ParsedCertRequirements {
  const raw = text || '';
  const requiredSet = new Set<string>();
  const oneOfGroups: string[][] = [];

  const certMatchers: [string, RegExp][] = [
    ['高中教师资格证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}(?:高级中学|高中)教师资格证/],
    ['初中教师资格证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}(?:初级中学|初中)教师资格证/],
    ['小学教师资格证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}小学教师资格证/],
    ['幼儿园教师资格证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}幼儿园教师资格证/],
    ['教师资格证', /(?:具备|具有|持有|取得|须有|需有|提供)[^，。；;\n]{0,14}教师资格证|教师资格证(?:书)?(?:要求)?[：:]/],
    ['规培证', /(?:住院医师规范化培训合格证|规培(?:合格)?证|完成住院医师规范化培训)/],
    ['执业医师证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}(?:执业)?医师(?:资格)?证|执业医师证/],
    ['执业药师证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}执业药师(?:资格)?证/],
    ['护士执业证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}护士(?:执业|资格)证/],
    ['法律职业资格证(A证)', /(?:法律职业资格(?:证书)?\s*[（(]?A类|A证|国家法律职业资格A)/i],
    ['法律职业资格证', /(?:通过|取得|持有|具备|具有)[^，。；;\n]{0,14}(?:国家)?(?:法律职业资格|司法考试)/],
    ['英语专业八级(TEM-8)', /(?:英语专业八级|专八|TEM-?8)/i],
    ['英语专业四级(TEM-4)', /(?:英语专业四级|专四|TEM-?4)/i],
    ['CET-6', /(?:英语六级|大学英语六级|CET-?6)/i],
    ['CET-4', /(?:英语四级|大学英语四级|CET-?4)/i],
    ['普通话二级甲等', /普通话[^，。；;\n]{0,8}二级甲等/],
    ['普通话二级乙等', /普通话[^，。；;\n]{0,8}二级乙等/],
    ['计算机二级', /(?:全国)?计算机(?:等级考试)?二级/],
    ['社会工作者职业资格证', /(?:社会工作者(?:职业资格|职业水平)证|社工证)/],
    ['初级会计证', /(?:具备|具有|持有|取得)[^，。；;\n]{0,12}初级会计/],
    ['中级会计证', /(?:具备|具有|持有|取得)[^，。；;\n]{0,12}中级会计/],
    ['注册会计师(CPA)', /(?:具备|具有|持有|取得|通过)[^，。；;\n]{0,12}(?:注册会计师|CPA)/i],
    ['一级建造师', /(?:具备|具有|持有|取得)[^，。；;\n]{0,12}一级建造师/],
  ];

  const clauses = raw.split(/[。；;\n]/);
  for (const rawClause of clauses) {
    const c = rawClause.trim();
    if (!c) continue;
    if (
      /(?:不要求|无需|不需要|可不具有|暂不要求|先上岗再考证|入职后.{0,10}取得|聘用后.{0,10}取得|试用期内.{0,10}取得|(?:一|二|两|1|2)年内取得)/.test(
        c
      )
    ) {
      continue;
    }
    if (/(?:者优先|优先考虑|优先录用|优先聘用|同等条件下优先|优先$)/.test(c)) {
      continue;
    }

    const matchedInClause: string[] = [];
    for (const [label, re] of certMatchers) {
      const m = c.match(re);
      if (!m) continue;
      // 避免“高中教师资格证”又重复匹配泛化的“教师资格证”，“法考A证”重复匹配“法律职业资格证”
      if (label === '教师资格证' && matchedInClause.some((x) => x.endsWith('教师资格证'))) continue;
      if (label === '法律职业资格证' && matchedInClause.some((x) => x.startsWith('法律职业资格证'))) continue;
      const tail = c.slice((m.index || 0) + m[0].length, (m.index || 0) + m[0].length + 14);
      if (/^[^，。；;]{0,8}优先/.test(tail)) continue;
      if (!matchedInClause.includes(label)) matchedInClause.push(label);
    }

    if (matchedInClause.length >= 2 && /(?:或|\/|之一)/.test(c)) {
      oneOfGroups.push(matchedInClause);
    } else {
      for (const label of matchedInClause) {
        requiredSet.add(label);
      }
    }
  }

  return { requiredNow: [...requiredSet], oneOfGroups };
}

export function detectRequiredCerts(text: string): string[] {
  const det = detectRequiredCertsDetailed(text);
  const all = new Set(det.requiredNow);
  for (const grp of det.oneOfGroups) {
    for (const item of grp) all.add(item);
  }
  return [...all];
}

function userHasCert(userCerts: string[], requiredCert: string): boolean {
  const normUser = (userCerts || []).map((c) => c.toUpperCase().replace(/\s+/g, ''));
  const req = requiredCert.toUpperCase();
  if (req.includes('CET-4')) {
    return normUser.some((u) => /CET-?[46]|英语[四六]级|专[四八]|TEM-?[48]|雅思|托福/.test(u));
  }
  if (req.includes('CET-6')) {
    return normUser.some((u) => /CET-?6|英语六级|专八|TEM-?8|雅思|托福/.test(u));
  }
  if (req.includes('TEM-4') || req.includes('专业四级')) {
    return normUser.some((u) => /专[四八]|TEM-?[48]/.test(u));
  }
  if (req.includes('TEM-8') || req.includes('专业八级')) {
    return normUser.some((u) => /专八|TEM-?8/.test(u));
  }
  if (req.includes('普通话二级乙等')) {
    return normUser.some((u) => /普通话(?:一级|二级[甲乙]等)/.test(u));
  }
  if (req.includes('普通话二级甲等')) {
    return normUser.some((u) => /普通话(?:一级|二级甲等)/.test(u));
  }
  if (req.includes('初级会计')) {
    return normUser.some((u) => /(初|中|高)级会计|注册会计师|CPA/.test(u));
  }
  if (req.includes('中级会计')) {
    return normUser.some((u) => /(中|高)级会计|注册会计师|CPA/.test(u));
  }
  if (req.includes('教师资格证')) {
    if (req.includes('高中')) return normUser.some((u) => /(高中|高级中学|高校)教师资格/.test(u));
    if (req.includes('初中')) return normUser.some((u) => /(初中|初级中学|高中|高级中学)教师资格/.test(u));
    if (req.includes('小学')) return normUser.some((u) => /(小学|初中|高中|中学)教师资格/.test(u));
    if (req.includes('幼儿园')) return normUser.some((u) => /幼儿园教师资格/.test(u));
    return normUser.some((u) => /教师资格|教资/.test(u));
  }
  if (req.includes('规培')) {
    return normUser.some((u) => /规培|住院医师规范化培训/.test(u));
  }
  if (req.includes('法律职业资格证(A证)')) {
    return normUser.some((u) => /(?:法律职业资格|法考).*A|A证/.test(u));
  }
  const core = req.replace(/证$|证书$|\(.*?\)/g, '');
  return normUser.some((u) => u.includes(core) || core.includes(u.replace(/证$|证书$/, '')));
}

/**
 * 反向蕴含判定（显式声明“未持有某证书”）：
 * 严格遵循逆否命题（缺低阶 ⇒ 缺高阶；缺大类 ⇒ 缺子类），绝不把“缺 CET-6”反推成“缺 CET-4”！
 */
function userExplicitlyLacksCert(missingCerts: string[], requiredCert: string): boolean {
  if (!missingCerts || missingCerts.length === 0) return false;
  const normMissing = missingCerts.map((c) => c.toUpperCase().replace(/\s+/g, ''));
  const req = requiredCert.toUpperCase().replace(/\s+/g, '');

  // 1. 精确同名（含标准别称）
  if (normMissing.includes(req)) return true;

  // 2. 英语四六级逆否：明确无 CET-4 ⇒ 必然无 CET-6（但无 CET-6 绝不推导出无 CET-4）
  if (req.includes('CET-6') || req.includes('六级')) {
    return normMissing.some(
      (m) => m.includes('CET-6') || m.includes('六级') || m.includes('CET-4') || m.includes('四级')
    );
  }
  if (req.includes('CET-4') || req.includes('四级')) {
    return normMissing.some((m) => m.includes('CET-4') || m.includes('四级'));
  }

  // 3. 法律职业资格证：缺父级“法律职业资格证/法考证” ⇒ 缺 A证/B证/C证（兼容无括号写法“法律职业资格证A证”）
  if (req.startsWith('法律职业资格证') || req.includes('法考')) {
    const reqNoParen = req.replace(/[()（）]/g, '');
    return normMissing.some((m) => {
      const mNoParen = m.replace(/[()（）]/g, '');
      return mNoParen === reqNoParen || mNoParen === '法律职业资格证' || mNoParen === '法考证' || mNoParen === '法考';
    });
  }

  // 4. 教师资格证：仅当明确声明缺通用“教师资格证/教资”或完全同名学段时判缺（缺高中教资绝不推导出缺小学教资）
  if (req.endsWith('教师资格证')) {
    return normMissing.some((m) => m === req || m === '教师资格证' || m === '教资');
  }

  // 5. 会计职称逆否：缺初级会计 ⇒ 缺中级（缺中级绝不推导出缺初级）
  if (req.includes('中级会计')) {
    return normMissing.some((m) => m.includes('中级会计') || m.includes('初级会计'));
  }
  if (req.includes('初级会计')) {
    return normMissing.some((m) => m.includes('初级会计'));
  }

  // 6. 普通话逆否：缺二级乙等 ⇒ 缺二级甲等及以上（缺二级甲等绝不推导出缺二级乙等）
  if (req.includes('普通话')) {
    if (req.includes('二甲') || req.includes('二级甲等')) {
      return normMissing.some((m) => m.includes('二甲') || m.includes('二级甲等') || m.includes('二乙') || m.includes('二级乙等'));
    }
    if (req.includes('二乙') || req.includes('二级乙等')) {
      return normMissing.some((m) => m.includes('二乙') || m.includes('二级乙等'));
    }
  }

  // 7. 专四/专八逆否 + 其余独立证书别称归一化（CPA、执业医师/药师/护士、规培、社工、一建、计算机二级）
  if (req.includes('TEM-8') || req.includes('专八')) {
    return normMissing.some(
      (m) => m.includes('TEM-8') || m.includes('专八') || m.includes('TEM-4') || m.includes('专四')
    );
  }
  if (req.includes('TEM-4') || req.includes('专四')) {
    return normMissing.some((m) => m.includes('TEM-4') || m.includes('专四'));
  }
  const STANDALONE_CERT_ALIASES: string[][] = [
    ['CPA', '注册会计师'],
    ['执业医师'],
    ['执业药师'],
    ['护士执业'],
    ['规培'],
    ['社工证', '社会工作者'],
    ['一级建造师', '一建'],
    ['计算机二级'],
  ];
  for (const group of STANDALONE_CERT_ALIASES) {
    if (group.some((alias) => req.includes(alias))) {
      return normMissing.some((m) => group.some((alias) => m.includes(alias)));
    }
  }

  return false;
}

function isCertDisciplineRelated(cert: string, expanded: ExpandedMajorProfile): boolean {
  const allText = [...expanded.rawMajors, ...expanded.categoryTerms, ...expanded.disciplineTerms].join(' ');
  if (!allText) return true;
  if (cert === '执业医师证' || cert === '规培证') return /(医学|临床|口腔|中医|中西医|预防|麻醉|儿科|精神)/.test(allText);
  if (cert === '执业药师证') return /(药学|中药|制药|医学|化学)/.test(allText);
  if (cert === '护士执业证') return /(护理|助产|医学)/.test(allText);
  if (cert.startsWith('法律职业资格证')) return /(法学|法律|司法|纪检)/.test(allText);
  if (cert.endsWith('教师资格证')) return /(教育|师范|中文|汉语言|数学|英语|物理|化学|生物|历史|地理|思政|音乐|体育|美术|心理)/.test(allText);
  if (cert === '一级建造师') return /(土木|建筑|工程管理|工程造价|水利|交通|测绘|安全工程|工学)/.test(allText);
  if (cert === '注册会计师(CPA)' || cert.includes('会计')) return /(会计|审计|财务|财会|金融|经济|财政|税务|工商管理)/.test(allText);
  return true;
}

/**
 * 精准提取工作经验年限要求（剥离“最低服务年限”“服务期”“优先”避免把 5 年服务期当 5 年工作经验！）
 */
export function detectRequiredWorkYears(text: string): number | null {
  const s = (text || '')
    .replace(/最低服务年限[^。；;\n]{0,20}/g, '')
    .replace(/服务期(?:不少于|为|满)?[^。；;\n]{0,18}/g, '')
    .replace(/[^，。；;\n]{0,20}(?:者)?优先[^，。；;\n]{0,8}/g, '')
    .trim();
  if (!s) return null;
  const patterns = [
    /(\d{1,2}|[一二两三四五六七八九十])\s*年(?:及以上|以上)[^。；;\n]{0,48}?(?:工作经[历验]|从业经[历验]|行业经[历验]|销售经[历验]|财务经[历验]|审计经[历验]|管理经[历验]|投资经[历验]|相关[\u4e00-\u9fa5]{0,4}经[历验]|施工|政企|云计算|算力|基层工作)/g,
    /不少于\s*(\d{1,2}|[一二两三四五六七八九十])\s*年[^。；;\n]{0,36}?(?:工作|相关|行业|财务|审计|销售|管理|投资|云计算|算力)?[\u4e00-\u9fa5]{0,4}经[历验]/g,
    /(?:具有|具备|须有|需有|拥有|满)\s*(\d{1,2}|[一二两三四五六七八九十])\s*年[^。；;\n]{0,36}?(?:工作经[历验]|从业经[历验]|相关(?:[\u4e00-\u9fa5]{0,4})?经[历验]|临床诊疗|管理工作|管理经[历验])/g,
  ];
  let best: number | null = null;
  for (const re of patterns) {
    for (const m of s.matchAll(re)) {
      const n = parseSmallNum(m[1]);
      if (n !== null && n >= 1 && n <= 20) {
        if (best === null || n > best) best = n;
      }
    }
  }
  return best;
}

const SAFE_TITLE_STRIP_RE =
  /(?:银行客户经理|客户经理助理|管培生|储备经理|项目助理|部门助理|院长助理|校长助理|教授助理|科研助理|教学助理|博士后管理办公室|博士后科研流动站|学生干部|团干部|后备干部)/g;

const EXECUTIVE_SENIOR_ROLE_RE =
  /(?:校长|副校长|院长|副院长|党委(?:副)?书记|系主任|中高层干部|董事长|总经理|副总经理|职业经理人|总会计师|总工程师|总经济师|首席科学家|首席专家|学科带头人|学术带头人|领军人才|泰山学者|特聘教授)/;

const MID_MANAGEMENT_ROLE_RE =
  /(?:(?:部门|中心|片区|项目|社区医养中心)负责人|副部长|(?<!干)部长|总监|销售经理|营销经理|业务经理|部门经理|财务经理|投资经理|工程经理|生产经理|运营经理)/;

const FRONTLINE_LABOR_ROLE_RE =
  /(?:保安(?:员|服务)?|门卫|安检员|保洁|环卫|绿化养护|宿管|宿舍管理|厨师|帮厨|面点|餐厅服务|驾驶员|司机|押运员|护工|护理辅助|护理员|物业维修|水电工|维修电工|(?<!电)电工(?!类|专业|本科|研究生|硕|博)|焊工|钳工|普工|操作工|装卸工|搬运工|勤杂|收银员|收费员|售票员|消防员|辅警|警务辅助|协管员)/;

const SPECIAL_AUDIENCE_LIST: [string, RegExp][] = [
  ['国家公费师范生定向', /(?:国家)?公费师范(?:生|毕业生)/],
  ['公费定向毕业生', /(?:公费医学|公费农科)(?:生|毕业生)/],
  ['退役优秀运动员安置', /(?:退役优秀运动员|优秀运动员安置|退役运动员)/],
  ['随军家属专项', /(?:随军家属|随军未就业家属)/],
  ['退役士兵专项', /(?:退役(?:大学生)?士兵|退役军人)(?:专项|定向|安置)/],
  ['体制内在编遴选', /(?:公务员公开遴选|公开遴选公务员|面向.{0,8}在编(?:在岗)?(?:公务员|工作人员)选调)/],
  ['基层任职/期满人员定向', /(?:面向.{0,8}(?:村党组织书记|社区党组织书记|服务基层项目人员|三支一扶期满))/],
];

function detectSpecialAudienceInline(text: string): string[] {
  const hits: string[] = [];
  for (const [label, re] of SPECIAL_AUDIENCE_LIST) {
    if (re.test(text)) hits.push(label);
  }
  return hits;
}

/**
 * 过滤掉用户自身已具备的特种身份（如 退役士兵/三支一扶/公费师范生 可直接解锁对应定向岗！）
 */
function filterUnmatchedSpecialAudience(
  audienceList: string[],
  userSpecials?: SpecialIdentity[]
): string[] {
  if (!audienceList.length) return [];
  const set = new Set(userSpecials || []);
  return audienceList.filter((item) => {
    if (item === '退役士兵专项' && set.has('veteran')) return false;
    if (item === '基层任职/期满人员定向' && set.has('grassroots_service')) return false;
    if ((item === '国家公费师范生定向' || item === '公费定向毕业生') && set.has('public_funded_grad')) {
      return false;
    }
    return true;
  });
}

function checkCrossDomainHardSpecialty(
  postName: string,
  expanded: ExpandedMajorProfile
): string | null {
  if (!postName || !expanded.rawMajors.length) return null;
  const userDisc = [...expanded.rawMajors, ...expanded.categoryTerms, ...expanded.disciplineTerms].join(' ');
  const medicalPost = /(?:临床医师|内科医师|外科医师|妇产科|儿科医师|麻醉师|麻醉医师|口腔医师|眼科医师|影像医师|超声医师|检验技师|药剂师|中医师|护士|护理岗)/.test(
    postName
  );
  if (medicalPost && !/(医学|临床|护理|药学|口腔|中医|预防)/.test(userDisc)) {
    return '岗位属医疗卫生硬专业岗，与你的专业跨度较大';
  }
  const hardEngPost = /(?:站场专业工程师|电气工程师|机械工程师|土木工程师|结构工程师|暖通工程师|化工工程师|冶金工程师|采矿工程师|测绘工程师|信号工程师|给排水工程师|焊接工程师)/.test(
    postName
  );
  if (hardEngPost && !/(工学|工程|机械|电气|土木|建筑|化工|材料|测绘|交通|轨道|计算机|自动化)/.test(userDisc)) {
    return '岗位属硬工科专业技术岗，与你的专业跨度较大';
  }
  return null;
}

interface CandidateEduTrack {
  label: string;
  level: EducationLevel | '';
  majors: string[];
  expandedMajors: ExpandedMajorProfile;
  fullTime: boolean;
  hasDegree: boolean;
  gradYear: number | null;
  universityTier: UniversityTier;
  isPrimary: boolean;
}

function buildCandidateEduTracks(profile: CandidateProfile): CandidateEduTrack[] {
  const tracks: CandidateEduTrack[] = [
    {
      label: profile.education ? `${EDU_LABEL[profile.education]}(最高学历)` : '主学历',
      level: profile.education,
      majors: profile.majors || [],
      expandedMajors: expandUserMajors(profile.majors || []),
      fullTime: profile.fullTime,
      hasDegree: profile.hasDegree,
      gradYear: profile.gradYear,
      universityTier: profile.universityTier || '',
      isPrimary: true,
    },
  ];
  for (const pe of profile.priorEducations || []) {
    if (!pe?.level) continue;
    const mArr = pe.major ? [pe.major] : [];
    tracks.push({
      label: `${EDU_LABEL[pe.level]}(前置学历)`,
      level: pe.level,
      majors: mArr,
      expandedMajors: expandUserMajors(mArr),
      fullTime: pe.fullTime,
      hasDegree: pe.hasDegree,
      gradYear: pe.gradYear ?? null,
      universityTier: pe.universityTier || '',
      isPrimary: false,
    });
  }
  return tracks;
}

function evaluateLowFitSignals(params: {
  roleText: string;
  fullText: string;
  primaryCategory?: Announcement['primaryCategory'];
  minEdu: EducationLevel | null;
  reqWorkYears: number | null;
  profile: CandidateProfile;
  expandedMajors: ExpandedMajorProfile;
  majorMatchKind: MajorMatchKind;
  specialAudience: string[];
}): string[] {
  const {
    roleText,
    fullText,
    primaryCategory,
    minEdu,
    reqWorkYears,
    profile,
    expandedMajors,
    majorMatchKind,
    specialAudience,
  } = params;
  const reasons: string[] = [];
  const cleanedRole = roleText.replace(SAFE_TITLE_STRIP_RE, '');
  const isFreshLike = profile.gradStatus === 'fresh_current' || profile.gradStatus === 'fresh_grace';
  const isHighTitle =
    profile.professionalTitle === 'associate_senior' || profile.professionalTitle === 'senior';
  const hasSeniorExp = (profile.workYears ?? 0) >= 3;
  const isBachelorOrAbove =
    profile.education === 'bachelor' ||
    profile.education === 'master' ||
    profile.education === 'doctor';

  const unmatchedSpecials = filterUnmatchedSpecialAudience(specialAudience, profile.specialIdentities);
  if (unmatchedSpecials.length > 0) {
    reasons.push(`限特定前置身份：${unmatchedSpecials.join('、')}`);
  }

  if (EXECUTIVE_SENIOR_ROLE_RE.test(cleanedRole)) {
    if (profile.education !== 'doctor' && !isHighTitle) {
      reasons.push('职级偏高：属高层领导、院长/校长或学术带头人岗位');
    }
  } else if (MID_MANAGEMENT_ROLE_RE.test(cleanedRole)) {
    if ((isFreshLike && !hasSeniorExp) || (profile.workYears !== null && profile.workYears < 2)) {
      reasons.push('职级偏高：属中层管理/负责人岗位，通常需多年带队与行业经验');
    }
  }

  if (reqWorkYears !== null && reqWorkYears >= 2 && profile.workYears === null && isFreshLike) {
    reasons.push(`要求 ${reqWorkYears} 年以上经验（应届/择业期默认未填工龄；若有工作经历可在「我的条件」补充）`);
  }

  if (isBachelorOrAbove) {
    const cleanedForDispatch = fullText
      .replace(/(?:非|不是|不属于|无|绝非|并非)(?:劳务派遣|第三方派遣|编外|临聘)/g, '')
      .replace(/劳务派遣人员(?:报考|应聘|报名)[^。；;\n]{0,20}/g, '');
    const isFormalSkillPost =
      /(?:事业编制|纳入编制|正式编制)/.test(fullText) && /(?:技师|技能岗|实验员)/.test(cleanedRole);

    if (FRONTLINE_LABOR_ROLE_RE.test(cleanedRole) && !isFormalSkillPost) {
      reasons.push('层级/职能低相关：一线安保、驾驶、后勤或辅助操作岗位');
    } else if (
      primaryCategory === 'contract_dispatch' ||
      /(?:劳务派遣|第三方派遣|劳务外包|编外临聘|临时聘用)/.test(cleanedForDispatch)
    ) {
      reasons.push('用工性质低相关：劳务派遣或编外临聘岗位');
    } else if (
      /(?:仅限高中|初中及以上|高中及以上|中专(?:\/技校)?及以上|技校及以上)/.test(fullText) &&
      !minEdu
    ) {
      reasons.push('学历定位偏低：面向高中/中专及以下基础操作岗');
    }
  }

  if (majorMatchKind === 'unknown') {
    const crossHint = checkCrossDomainHardSpecialty(cleanedRole, expandedMajors);
    if (crossHint) reasons.push(crossHint);
  }

  return reasons;
}

function checkPoliticalStatus(
  required: 'cpc_full' | 'cpc' | 'cpc_or_league' | null,
  userPol: CandidateProfile['politicalStatus'],
  source: 'announcement' | 'position',
  positionRef?: string
): {
  pass?: string;
  fail?: string;
  reminder?: SoftReminderItem;
} {
  if (!required || !userPol) return {};
  if (required === 'cpc_or_league') {
    if (['cpc_full', 'cpc_probationary', 'cpc_unconfirmed', 'cpc', 'league'].includes(userPol)) {
      return { pass: '政治面貌符合（中共党员或共青团员）' };
    }
    return { fail: '政治面貌不符（限中共党员或共青团员）' };
  }
  if (required === 'cpc_full') {
    if (userPol === 'cpc_full') return { pass: '中共正式党员身份符合' };
    if (userPol === 'cpc_probationary') {
      return { fail: '政治面貌不符（限中共正式党员，不含预备党员）' };
    }
    if (userPol === 'cpc_unconfirmed' || userPol === 'cpc') {
      return {
        reminder: {
          code: 'political',
          label: '限中共正式党员（需确认转正状态）',
          requirementText: '岗位要求中共正式党员，请在「我的条件」区分正式党员或预备党员',
          source,
          positionRef,
        },
      };
    }
    return { fail: '政治面貌不符（限中共正式党员）' };
  }
  // required === 'cpc' (含预备)
  if (['cpc_full', 'cpc_probationary', 'cpc_unconfirmed', 'cpc'].includes(userPol)) {
    return { pass: '中共党员身份符合' };
  }
  return { fail: '政治面貌不符（限中共党员含预备）' };
}

function checkHukouMatch(
  reqPlaces: string[],
  profile: CandidateProfile,
  announcementCity: string
): { status: 'pass' | 'fail' | 'remind'; reason: string } | null {
  if (!reqPlaces.length) return null;
  const userCity = (profile.hukouCity || '').trim().replace(/[市省县区]$/, '');
  const userCounty = (profile.hukouCounty || '').trim().replace(/[市区县]$/, '');
  const userOrigin = (profile.originCity || '').trim().replace(/[市省县区]$/, '');

  if (!userCity && !userOrigin) {
    return { status: 'remind', reason: `限 ${reqPlaces.join('/')} 户籍或生源（你尚未填写户籍地）` };
  }

  const originIsShandong = Boolean(
    userOrigin && (userOrigin.includes('山东') || SHANDONG_REGIONS.some((r) => userOrigin.includes(r.city)))
  );
  const cityIsShandong = Boolean(
    userCity && userCity !== '省外' && userCity !== '外省'
  );

  const extractSpecificCounty = (place: string): string | null => {
    const clean = place.trim();
    if (!clean) return null;
    for (const reg of SHANDONG_REGIONS) {
      if (clean === reg.city || clean === `${reg.city}市`) return null;
      for (const c of reg.counties) {
        const cShort = c.replace(/[市区县]$/, '');
        if (
          clean === c ||
          clean === cShort ||
          clean.endsWith(c) ||
          (clean.startsWith(reg.city) && clean.endsWith(cShort))
        ) {
          return cShort;
        }
      }
    }
    if (/[县区]$/.test(clean)) {
      return clean.replace(/^.+?市/, '').replace(/[县区]$/, '');
    }
    return null;
  };

  const ok = reqPlaces.some((h) => {
    const hn = h.replace(/[市省县区]$/, '');
    if (hn === '山东' && (cityIsShandong || originIsShandong)) return true;
    const reqCountyShort = extractSpecificCounty(h);
    if (reqCountyShort) {
      // R2-B8：岗位精确要求到区县（如“济南市历下区”或“历下区”）时，严禁让仅填地市“济南”通过 hn.includes(u) 误放行！
      const countyPool = [userCounty, userOrigin].filter(Boolean);
      return countyPool.some((u) => u === reqCountyShort || u.includes(reqCountyShort));
    }
    const pool = [userCity, userCounty, userOrigin].filter(Boolean);
    return pool.some((u) => u.includes(hn) || hn.includes(u));
  });
  if (ok) return { status: 'pass', reason: `户籍/生源符合（${reqPlaces.join('/')}）` };
  if (reqPlaces.length === 1 && reqPlaces[0] === '山东' && announcementCity && (cityIsShandong || originIsShandong)) {
    return { status: 'pass', reason: '山东户籍/生源符合' };
  }
  // 用户仅填了地市（未填具体区县）且岗位要求该地市下辖区县户籍时，给出提醒而非直接误淘汰
  if (userCity && !userCounty) {
    const reg = SHANDONG_REGIONS.find((r) => userCity.includes(r.city) || r.city.includes(userCity));
    if (reg) {
      const countyInUserCity = reqPlaces.some((h) => {
        const hn = h.replace(/[市区县]$/, '');
        const reqC = extractSpecificCounty(h);
        return reg.counties.some((c) => {
          const cShort = c.replace(/[市区县]$/, '');
          return c === h || cShort === hn || (reqC !== null && reqC === cShort);
        });
      });
      if (countyInUserCity) {
        return {
          status: 'remind',
          reason: `限 ${reqPlaces.join('/')} 户籍/生源（你填写了${reg.city}但未填具体区县，请核对）`,
        };
      }
    }
  }
  return { status: 'fail', reason: `限 ${reqPlaces.join('/')} 户籍或生源` };
}

export interface UniversalAnnouncementFallback {
  primaryCategory?: Announcement['primaryCategory'];
  announcementTitle?: string;
  specialAudience?: string[];
  fallbackMinEdu?: EducationLevel | null;
  fallbackEduOrTitle?: ProfessionalTitleLevel | null;
  fallbackRequireFullTime?: boolean;
  fallbackRequireDegree?: boolean;
  fallbackMinTitle?: ProfessionalTitleLevel | null;
  fallbackTitleOrEdu?: EducationLevel | null;
  fallbackMinAge?: number | null;
  fallbackBaseMaxAge?: number | null;
  fallbackMaxAge?: number | null;
  fallbackBirthDateAfter?: string | null;
  fallbackBirthDateBefore?: string | null;
  fallbackAgeBaselineDate?: string | null;
  fallbackAgeRequiresFresh?: boolean;
  fallbackFreshGradOnly?: boolean;
  fallbackFreshGradIncludesGrace?: boolean;
  fallbackFreshGradYears?: number[];
  fallbackPoliticalRequired?: 'cpc_full' | 'cpc' | 'cpc_or_league' | null;
  fallbackMinWorkYears?: number | null;
  fallbackHukouRequired?: string[];
  fallbackGenderRequired?: 'male' | 'female' | null;
  fallbackCertsRequired?: string[];
  fallbackUniversityTier?: UniversityTier;
  physicalNotes?: string[];
}

/**
 * 针对岗位表中的单个细分岗位行，对照个人条件（支持跨专业多学历段 + 软提醒解耦 + 全量通用条件安全下传）给出评估
 */
export function evaluateSinglePosition(
  pos: PositionRow,
  profile: CandidateProfile,
  expandedMajors: ExpandedMajorProfile,
  userAge: number | null,
  announcementCity: string,
  announcementMeta?: UniversalAnnouncementFallback,
  now: Date = new Date()
): PositionMatchResult {
  const passReasons: string[] = [];
  const uncertainReasons: string[] = [];
  const failReasons: string[] = [];
  const softReminders: SoftReminderItem[] = [];
  const posRef = pos.postName || pos.unit || `第${pos.rowIndex}行`;
  const combined = `${pos.unit} ${pos.postName} ${pos.education} ${pos.degree || ''} ${pos.professionalTitle || ''} ${pos.major} ${pos.age} ${pos.gradStatus} ${pos.political} ${pos.workExp} ${pos.gender || ''} ${pos.other} ${pos.rawText}`;

  // 1. 排除关键词
  if (profile.excludeKeywords?.length) {
    for (const kw of profile.excludeKeywords) {
      const cleanKw = kw.trim();
      if (cleanKw && combined.includes(cleanKw)) {
        failReasons.push(`命中排除词「${cleanKw}」`);
        break;
      }
    }
  }

  // 2 + 3. 学历 + 全日制 + 学位 + 专业 + 院校层次（支持 H03 跨专业多学历段独立组合验证！）
  const eduRes = detectPositionEducation(pos);
  const useFallbackEdu =
    eduRes.minEdu === null && !eduRes.explicitUnlimited && !eduRes.belowCollege;
  const effectiveMinEdu =
    eduRes.minEdu ?? (useFallbackEdu ? announcementMeta?.fallbackMinEdu ?? null : null);
  const effectiveEduOrTitle =
    eduRes.orTitle ?? (useFallbackEdu ? announcementMeta?.fallbackEduOrTitle ?? null : null);
  const effectiveReqFullTime = eduRes.requireFullTime || Boolean(announcementMeta?.fallbackRequireFullTime);
  const effectiveReqDegree = eduRes.requireDegree || Boolean(announcementMeta?.fallbackRequireDegree);

  let majorInput = pos.major || '';
  if (!majorInput && pos.rawText) {
    const mMajor = pos.rawText.match(/(?:^|\s|\d[.、])专业(?:要求)?[：:]([^；;\n。]{2,150})/);
    if (mMajor) majorInput = mMajor[1].trim();
  }

  // 行级院校层次
  let rowUniversityTier: UniversityTier = announcementMeta?.fallbackUniversityTier || '';
  const rowTierText = `${pos.education} ${pos.other}`;
  if (/(?:仅限|须为|要求|限)[^。；;\n]{0,12}(?:985|211|双一流)/.test(rowTierText) && !/优先/.test(rowTierText)) {
    if (/双一流/.test(rowTierText)) rowUniversityTier = 'double_first_class';
    else if (/211/.test(rowTierText)) rowUniversityTier = '211';
    else if (/985/.test(rowTierText)) rowUniversityTier = '985';
  }

  const tracks = buildCandidateEduTracks(profile);
  const trackOutcomes = tracks.map((tr) => {
    const tPass: string[] = [];
    const tUncertain: string[] = [];
    const tFail: string[] = [];
    const tRemind: SoftReminderItem[] = [];
    let mKind: MajorMatchKind = 'unknown';

    if (tr.level) {
      if (effectiveMinEdu) {
        const chk = checkEducationSatisfied(tr.level, profile.professionalTitle, effectiveMinEdu, effectiveEduOrTitle);
        if (chk.ok) tPass.push(chk.reason);
        else tFail.push(`学历不符（${chk.reason}）`);
      } else if (eduRes.explicitUnlimited) {
        tPass.push('学历不限');
      } else if (eduRes.belowCollege) {
        tPass.push('学历符合（要求中专/高中及以下）');
      } else {
        tUncertain.push('未标明学历要求，请核对原文或岗位表');
      }
      if (effectiveReqFullTime && !tr.fullTime) {
        tFail.push('要求全日制学历');
      }
      if (effectiveReqDegree && !tr.hasDegree) {
        tFail.push('要求取得相应学位证');
      }
    }

    if (tr.majors.length > 0) {
      const mRes = matchMajorRequirement(
        majorInput,
        tr.expandedMajors,
        true,
        tr.level,
        pos.majorByEducation
      );
      mKind = mRes.kind;
      if (mRes.status === 'match') tPass.push(mRes.reason);
      else if (mRes.status === 'mismatch') tFail.push(`专业不符（${mRes.reason}）`);
      else tUncertain.push(mRes.reason);
    }

    if (rowUniversityTier) {
      if (tr.universityTier) {
        if (UNIVERSITY_TIER_RANK[tr.universityTier] < UNIVERSITY_TIER_RANK[rowUniversityTier]) {
          tFail.push(`院校层次不符（岗位限 ${rowUniversityTier === 'double_first_class' ? '双一流' : rowUniversityTier} 高校）`);
        } else {
          tPass.push('院校层次符合');
        }
      } else {
        tRemind.push({
          code: 'other',
          label: `需核对毕业院校层次（限${rowUniversityTier === 'double_first_class' ? '双一流' : rowUniversityTier}）`,
          requirementText: `该岗位要求${rowUniversityTier === 'double_first_class' ? '双一流' : rowUniversityTier}高校毕业`,
          source: 'position',
          positionRef: posRef,
        });
      }
    }

    return { track: tr, tPass, tUncertain, tFail, tRemind, mKind };
  });

  // 选取最优学历段：优先无失败项且专业精确度最高者
  const kindRank: Record<MajorMatchKind, number> = {
    exact: 5,
    category: 4,
    discipline: 3,
    unlimited: 2,
    unknown: 1,
    conflict: 0,
  };
  trackOutcomes.sort((a, b) => {
    const aFail = a.tFail.length === 0 ? 0 : 1;
    const bFail = b.tFail.length === 0 ? 0 : 1;
    if (aFail !== bFail) return aFail - bFail;
    const aUnc = a.tUncertain.length === 0 ? 0 : 1;
    const bUnc = b.tUncertain.length === 0 ? 0 : 1;
    if (aUnc !== bUnc) return aUnc - bUnc;
    return kindRank[b.mKind] - kindRank[a.mKind];
  });

  const bestTrack = trackOutcomes[0];
  let majorMatchKind: MajorMatchKind = bestTrack.mKind;
  if (!bestTrack.track.isPrimary && bestTrack.tFail.length === 0) {
    passReasons.push(`用前置学历（${bestTrack.track.label}）匹配成功`);
  }
  passReasons.push(...bestTrack.tPass);
  uncertainReasons.push(...bestTrack.tUncertain);
  failReasons.push(...bestTrack.tFail);
  softReminders.push(...bestTrack.tRemind);

  // 2.5 个人职称（含公告通用职称兜底）
  const fromTitleCol = Boolean(pos.professionalTitle && pos.professionalTitle.trim());
  const tRes = fromTitleCol
    ? detectMinTitleFromText(`${pos.professionalTitle} ${pos.other}`, true)
    : detectMinTitleFromText(`${pos.postName} ${pos.education} ${pos.other} ${!pos.other ? pos.rawText : ''}`, false);
  const effMinTitle = tRes.minTitle ?? announcementMeta?.fallbackMinTitle ?? null;
  const effTitleOrEdu = tRes.minTitle ? tRes.orEducation : announcementMeta?.fallbackTitleOrEdu ?? null;

  if (effMinTitle) {
    if (profile.professionalTitle) {
      const chk = checkTitleSatisfied(
        profile.professionalTitle,
        profile.education,
        effMinTitle,
        effTitleOrEdu
      );
      if (chk.ok) passReasons.push(chk.reason);
      else failReasons.push(`职称不符（${chk.reason}）`);
    } else if (
      (effMinTitle === 'senior' || effMinTitle === 'associate_senior') &&
      !(effTitleOrEdu && profile.education && EDU_RANK[profile.education] >= EDU_RANK[effTitleOrEdu])
    ) {
      uncertainReasons.push(`岗位要求${TITLE_LABEL[effMinTitle]}及以上（尚未在「我的条件」填写职称）`);
    }
  }

  // 4. 年龄（H04：尊重行级年龄不限、行级放宽上限与硕博/高级职称放宽上限，绝不用 35 岁基准 birthDateAfter 误杀放宽人群）
  const ageBaseDate = parseBaselineDate(announcementMeta?.fallbackAgeBaselineDate, now);
  const effAge = profile.birthYearMonth ? calculateAgeYears(profile.birthYearMonth, ageBaseDate) : userAge;
  const ageTextForRow = `${pos.age} ${pos.other} ${!pos.age && !pos.other ? pos.rawText : ''}`;
  const rowExplicitAgeUnlimited = /年龄不限|不限年龄/.test(ageTextForRow);
  const rowAgeDet = detectAgeLimitDetailed(
    ageTextForRow,
    profile.education,
    profile.professionalTitle,
    profile.gradStatus
  );
  const effMinAge = rowAgeDet.minAge ?? (rowExplicitAgeUnlimited ? null : announcementMeta?.fallbackMinAge ?? null);
  let effMaxAge = rowAgeDet.maxAge;
  let relaxGraceRemind = Boolean(rowAgeDet.requiresFreshForRelax);
  let ageRelaxedAboveBase = false;
  if (effMaxAge === null && !rowExplicitAgeUnlimited && announcementMeta?.fallbackMaxAge) {
    effMaxAge = announcementMeta.fallbackMaxAge;
    if (
      announcementMeta.fallbackBaseMaxAge &&
      announcementMeta.fallbackMaxAge > announcementMeta.fallbackBaseMaxAge
    ) {
      ageRelaxedAboveBase = true;
    }
    if (announcementMeta.fallbackAgeRequiresFresh && profile.gradStatus === 'fresh_grace') {
      relaxGraceRemind = true;
    }
  } else if (
    rowAgeDet.maxAge !== null &&
    announcementMeta?.fallbackBaseMaxAge &&
    rowAgeDet.maxAge > announcementMeta.fallbackBaseMaxAge
  ) {
    ageRelaxedAboveBase = true;
  }

  // 仅当本行未声明年龄不限、未由行级更高年龄或硕博/职称放宽条款突破基准上限时，才使用公告基准 birthDateAfter
  const canUseFallbackBirth =
    !rowExplicitAgeUnlimited && rowAgeDet.maxAge === null && !ageRelaxedAboveBase;
  const effBirthAfter =
    rowAgeDet.birthDateAfter || (canUseFallbackBirth ? announcementMeta?.fallbackBirthDateAfter ?? null : null);
  const effBirthBefore =
    rowAgeDet.birthDateBefore || (!rowExplicitAgeUnlimited && rowAgeDet.minAge === null ? announcementMeta?.fallbackBirthDateBefore ?? null : null);

  if (profile.birthYearMonth) {
    // R2-A1：上下限年龄完全解耦——下限（18岁/birthDateBefore）独立校验，绝不能短接上限（maxAge/硕博放宽上限）！
    const beforeChk = checkBirthDateBeforeBound(profile.birthYearMonth, effBirthBefore);
    if (beforeChk) {
      if (beforeChk.status === 'fail') failReasons.push(beforeChk.reason);
    } else if (effAge !== null && effMinAge !== null && effAge < effMinAge) {
      failReasons.push(`未达最低年龄（要求满 ${effMinAge} 周岁，你当前约 ${effAge} 岁）`);
    }

    const afterChk = checkBirthDateAfterBound(profile.birthYearMonth, effBirthAfter);
    if (afterChk) {
      if (afterChk.status === 'fail') failReasons.push(afterChk.reason);
      else if (afterChk.status === 'boundary') {
        softReminders.push({
          code: 'age_boundary',
          label: '出生年月紧邻截止线，请核对具体出生日',
          requirementText: afterChk.reason,
          source: 'position',
          positionRef: posRef,
        });
      } else {
        passReasons.push(afterChk.reason);
      }
    } else if (effAge !== null && effMaxAge !== null) {
      if (effAge > effMaxAge) {
        // 若仅超 1 岁且未明写出生日截止线，检查是否为当年边界月（同月生）给出提醒或直接淘汰
        const uYm = parseYmTuple(profile.birthYearMonth);
        if (effAge === effMaxAge + 1 && uYm && uYm.m === ageBaseDate.getMonth() + 1) {
          softReminders.push({
            code: 'age_boundary',
            label: `年龄紧邻 ${effMaxAge} 周岁上限，请按报名截止日核对`,
            requirementText: `要求≤${effMaxAge}周岁，出生月与基准月接近`,
            source: 'position',
            positionRef: posRef,
          });
        } else {
          failReasons.push(`年龄超限（要求≤${effMaxAge}岁，你当前约${effAge}岁）`);
        }
      } else {
        passReasons.push(`年龄符合(≤${effMaxAge}岁)`);
        if (relaxGraceRemind) {
          softReminders.push({
            code: 'age_boundary',
            label: '硕博年龄放宽条款含“应届”字样，请核对择业期是否适用',
            requirementText: `当前按放宽上限 ${effMaxAge} 岁估算，请确认择业期是否享受该放宽`,
            source: 'position',
            positionRef: posRef,
          });
        }
      }
    }
  }

  // 5. 应届 / 往届 / 择业期 + 行级届别校验（独立评估专属列，避免 pos.other 里的“户籍不限/性别不限”误消应届限制）
  const gradCol = (pos.gradStatus || '').trim();
  const gradText = `${gradCol} ${pos.other}`;
  const SCOPED_GRAD_UNLIMITED_RE = /(?:身份|毕业生|对象|应届|毕业状态|人员类别)不限|不限(?:应届|身份|毕业生|对象)/;
  if (profile.gradStatus) {
    const gradColAllowsSocial = /往届|社会人员|不限/.test(gradCol);
    const otherAllowsSocial = /往届|社会人员/.test(pos.other) || SCOPED_GRAD_UNLIMITED_RE.test(pos.other);
    const gradColOnlyFresh =
      /(?:仅限|限|面向).{0,8}(?:202[4-9]届)?应届|应届毕业生(?:岗)?|限高校毕业生|^202[4-9]届应届/.test(gradCol) &&
      !gradColAllowsSocial;
    const otherOnlyFresh =
      /(?:仅限|限|面向).{0,8}(?:202[4-9]届)?应届|应届毕业生(?:岗)?|限高校毕业生/.test(pos.other) &&
      !otherAllowsSocial;
    const onlyFresh = gradColOnlyFresh || (!gradColAllowsSocial && otherOnlyFresh);
    const rowYears = [...gradText.matchAll(/(202[4-9])\s*届/g)].map((m) => Number(m[1]));
    const effYears = rowYears.length > 0 ? rowYears : announcementMeta?.fallbackFreshGradYears || [];
    const rowIncludesGrace =
      /(?:择业期|两年内未落实|2年内未落实|视同应届)/.test(gradText) ||
      Boolean(announcementMeta?.fallbackFreshGradIncludesGrace);
    const rowExcludesGrace = /(?:不含择业期|仅限当届|当年应届)/.test(gradText);

    const rowOverridesFreshFallback =
      gradColAllowsSocial ||
      otherAllowsSocial ||
      /工作经[历验]/.test(`${pos.workExp} ${pos.other}`);

    if (onlyFresh || (announcementMeta?.fallbackFreshGradOnly && !rowOverridesFreshFallback)) {
      if (profile.gradStatus === 'experienced') {
        failReasons.push('限应届毕业生');
      } else if (profile.gradStatus === 'fresh_grace') {
        if (rowExcludesGrace) {
          failReasons.push('限当年应届毕业生（不含择业期）');
        } else if (rowIncludesGrace) {
          passReasons.push('择业期视同应届符合');
        } else {
          softReminders.push({
            code: 'grad_grace',
            label: '岗位限应届，请核对择业期是否视同应届',
            requirementText: gradText.slice(0, 80) || '公告限应届毕业生',
            source: 'position',
            positionRef: posRef,
          });
        }
      } else {
        if (profile.gradYear && effYears.length > 0 && !effYears.includes(profile.gradYear)) {
          softReminders.push({
            code: 'grad_grace',
            label: `岗位注明 ${effYears.join('/')} 届（你为 ${profile.gradYear} 届），请核对届别`,
            requirementText: `要求届别：${effYears.join('/')}届`,
            source: 'position',
            positionRef: posRef,
          });
        } else {
          passReasons.push('应届身份符合');
        }
      }
    }
  }

  // 6. 政治面貌（4 态精细判定；独立列优先，防 pos.other 的“户籍不限/性别不限”误消中共党员门槛）
  const polCol = (pos.political || '').trim();
  const polOther = pos.other || (!polCol ? pos.rawText : '');
  const SCOPED_POL_UNLIMITED_RE = /(?:政治面貌|党员)不限|不限(?:政治面貌|党员)/;
  const detectPolFromSegment = (seg: string, allowBareUnlimited: boolean): 'cpc_full' | 'cpc' | 'cpc_or_league' | null => {
    if (!seg) return null;
    if (/群众|党员优先/.test(seg)) return null;
    if (allowBareUnlimited ? /不限/.test(seg) : SCOPED_POL_UNLIMITED_RE.test(seg)) return null;
    if (/中共党员.{0,6}(?:或|\/|、).{0,6}共青团员/.test(seg)) return 'cpc_or_league';
    if (/中共正式党员/.test(seg) && !/含预备/.test(seg)) return 'cpc_full';
    if (/(?:中共(?:预备)?党员|中国共产党党员)/.test(seg) && !/共青团员/.test(seg)) return 'cpc';
    return null;
  };
  const polColExplicitlyOpen = /共青团员|群众|不限|党员优先/.test(polCol);
  const polOtherExplicitlyOpen = /共青团员|群众|党员优先/.test(polOther) || SCOPED_POL_UNLIMITED_RE.test(polOther);
  const rowPolReq = detectPolFromSegment(polCol, true) ?? (!polColExplicitlyOpen ? detectPolFromSegment(polOther, false) : null);
  const effPolReq =
    rowPolReq ??
    (!polColExplicitlyOpen && !polOtherExplicitlyOpen ? announcementMeta?.fallbackPoliticalRequired ?? null : null);
  const polChk = checkPoliticalStatus(effPolReq, profile.politicalStatus, 'position', posRef);
  if (polChk.pass) passReasons.push(polChk.pass);
  if (polChk.fail) failReasons.push(polChk.fail);
  if (polChk.reminder) softReminders.push(polChk.reminder);

  // 7. 工作年限（含公告通用工龄兜底）
  const rowWorkYears = detectRequiredWorkYears(`${pos.workExp} ${pos.other} ${pos.rawText}`);
  const reqWorkYears = rowWorkYears ?? announcementMeta?.fallbackMinWorkYears ?? null;
  if (reqWorkYears !== null && profile.workYears !== null && profile.workYears !== undefined) {
    if (profile.workYears < reqWorkYears) {
      failReasons.push(`需${reqWorkYears}年以上工作经验（你填写${profile.workYears}年）`);
    } else {
      passReasons.push(`工作经验符合(≥${reqWorkYears}年)`);
    }
  }

  // 8. 资格证书（区分用户显式缺失 / 跨行硬执业证 / 软提醒自查 B07）
  const certDet = detectRequiredCertsDetailed(`${pos.other} ${pos.rawText}`);
  const allReqCerts = [...new Set([...certDet.requiredNow, ...(announcementMeta?.fallbackCertsRequired || [])])];
  const HARD_LICENSE_SET = new Set([
    '执业医师证',
    '规培证',
    '执业药师证',
    '护士执业证',
    '法律职业资格证',
    '法律职业资格证(A证)',
    '教师资格证',
    '高中教师资格证',
    '初中教师资格证',
    '小学教师资格证',
    '幼儿园教师资格证',
    '一级建造师',
    '注册会计师(CPA)',
  ]);
  const userCerts = profile.certificates || [];
  const missingCerts = profile.explicitMissingCerts || [];
  for (const rc of allReqCerts) {
    if (userHasCert(userCerts, rc)) {
      passReasons.push(`证书符合(${rc})`);
    } else if (userExplicitlyLacksCert(missingCerts, rc)) {
      failReasons.push(`缺少必持证书「${rc}」`);
    } else if (HARD_LICENSE_SET.has(rc) && !isCertDisciplineRelated(rc, bestTrack.track.expandedMajors)) {
      failReasons.push(`需持有${rc}（强行业准入证书）`);
    } else {
      softReminders.push({
        code: 'cert',
        label: `需自查是否持有「${rc}」`,
        requirementText: `岗位要求持有 ${rc}（如已持有可在「我的条件」勾选）`,
        source: 'position',
        positionRef: posRef,
      });
    }
  }
  for (const grp of certDet.oneOfGroups) {
    if (grp.some((rc) => userHasCert(userCerts, rc))) {
      passReasons.push(`证书符合(${grp.join('或')})`);
    } else if (grp.every((rc) => userExplicitlyLacksCert(missingCerts, rc))) {
      failReasons.push(`缺少证书（需 ${grp.join('或')} 之一）`);
    } else if (grp.every((rc) => HARD_LICENSE_SET.has(rc) && !isCertDisciplineRelated(rc, bestTrack.track.expandedMajors))) {
      failReasons.push(`需持有${grp.join('或')}之一`);
    } else {
      softReminders.push({
        code: 'cert',
        label: `需自查是否持有「${grp.join('或')}」之一`,
        requirementText: `岗位要求具备 ${grp.join(' 或 ')}`,
        source: 'position',
        positionRef: posRef,
      });
    }
  }

  // 9. 性别（独立 pos.gender 列优先，仅作用域明确的“性别不限”可覆盖公告通用性别）
  if (profile.gender) {
    const genderCol = (pos.gender || '').trim();
    const genderProbe = `${genderCol} ${pos.other}`;
    const genderExplicitlyUnlimited =
      /不限/.test(genderCol) || /性别不限|不限性别|男女不限/.test(pos.other);
    const onlyMale =
      /^(?:男|男性|限男)$/.test(genderCol) ||
      /(仅限男性|限男性|性别[：:]?男|岗位适合男性)/.test(genderProbe) ||
      (!/女/.test(genderCol) && !genderExplicitlyUnlimited && announcementMeta?.fallbackGenderRequired === 'male');
    const onlyFemale =
      /^(?:女|女性|限女)$/.test(genderCol) ||
      /(仅限女性|限女性|性别[：:]?女|岗位适合女性)/.test(genderProbe) ||
      (!/男/.test(genderCol) && !genderExplicitlyUnlimited && announcementMeta?.fallbackGenderRequired === 'female');
    if (onlyMale && profile.gender === 'female') failReasons.push('限男性');
    if (onlyFemale && profile.gender === 'male') failReasons.push('限女性');
  }

  // 10. 户籍 / 生源地（排除“不限XX市户籍”反义词，行级 + 公告通用兜底）
  const rowHkPlaces: string[] = [];
  const hkCleanOther = (pos.other || '').replace(/(?:不限|无限制|免限)[\u4e00-\u9fa5]{0,6}(?:户籍|户口|生源)/g, '');
  const mLocal = hkCleanOther.match(/(?:仅)?限([\u4e00-\u9fa5]{2,5}?(?:市|县|区|省))户籍|(?<![不无免])([\u4e00-\u9fa5]{2,5}?(?:市|县|区))生源/);
  if (mLocal) {
    const p = (mLocal[1] || mLocal[2] || '').trim();
    if (p) rowHkPlaces.push(p);
  }
  const effHkPlaces = rowHkPlaces.length > 0 ? rowHkPlaces : announcementMeta?.fallbackHukouRequired || [];
  const hkChk = checkHukouMatch(effHkPlaces, profile, announcementCity);
  if (hkChk) {
    if (hkChk.status === 'fail') failReasons.push(hkChk.reason);
    else if (hkChk.status === 'pass') passReasons.push(hkChk.reason);
    else {
      softReminders.push({
        code: 'hukou',
        label: hkChk.reason,
        requirementText: hkChk.reason,
        source: 'position',
        positionRef: posRef,
      });
    }
  }

  // 10.5 公告级体检/视力/身高软提醒
  for (const pn of announcementMeta?.physicalNotes || []) {
    softReminders.push({
      code: 'physical',
      label: pn,
      requirementText: pn,
      source: 'announcement',
    });
  }

  // 11. 正交多维层级/经验/用工/特种身份适配度检查
  const rowSpecialAudience = [
    ...(announcementMeta?.specialAudience || []),
    ...detectSpecialAudienceInline(`${pos.postName} ${pos.gradStatus} ${pos.other}`),
  ];
  const lowFitReasons =
    failReasons.length === 0
      ? evaluateLowFitSignals({
          roleText: pos.postName,
          fullText: combined,
          primaryCategory: announcementMeta?.primaryCategory,
          minEdu: eduRes.minEdu,
          reqWorkYears,
          profile,
          expandedMajors: bestTrack.track.expandedMajors,
          majorMatchKind,
          specialAudience: [...new Set(rowSpecialAudience)],
        })
      : [];

  // 12. 证据驱动定档 + 资格确定性分级（B07：解耦主列表可见性与100%确定性！）
  let displayTier: DisplayTier;
  let fit: PositionMatchResult['fit'];
  let eligibilityStatus: EligibilityStatus;
  let relevanceScore = 0;

  if (failReasons.length > 0) {
    displayTier = 'mismatch';
    fit = 'mismatch';
    eligibilityStatus = 'ineligible';
    relevanceScore = 0;
  } else if (lowFitReasons.length > 0) {
    displayTier = 'low_fit';
    fit = 'mismatch';
    eligibilityStatus = 'low_fit';
    relevanceScore = 10;
  } else if (uncertainReasons.length > 0 || !hasCoreQualificationProfile(profile)) {
    displayTier = 'pending';
    fit = 'maybe';
    eligibilityStatus = 'needs_manual_review';
    relevanceScore = majorMatchKind === 'exact' ? 52 : majorMatchKind === 'category' ? 46 : 34;
  } else {
    const isPrecise =
      majorMatchKind === 'exact' ||
      majorMatchKind === 'category' ||
      majorMatchKind === 'discipline' ||
      !profile.majors?.length;
    displayTier = isPrecise ? 'precise' : 'qualified';
    fit = 'match';
    eligibilityStatus = softReminders.length > 0 ? 'likely_eligible_check' : 'confirmed_eligible';
    relevanceScore = isPrecise
      ? majorMatchKind === 'exact'
        ? 94
        : majorMatchKind === 'category'
        ? 88
        : majorMatchKind === 'discipline'
        ? 82
        : 80
      : 72;
    if (softReminders.length > 0) {
      relevanceScore -= Math.min(4, softReminders.length);
    }
  }

  if (displayTier === 'precise' || displayTier === 'qualified') {
    if (profile.education === 'master' || profile.education === 'doctor') {
      if (eduRes.minEdu === profile.education) relevanceScore += 4;
      if (eduRes.minEdu === 'college') relevanceScore -= 14;
      if (announcementMeta?.primaryCategory === 'grassroots') relevanceScore -= 12;
    }
    if (
      announcementMeta?.primaryCategory === 'civil_servant' ||
      announcementMeta?.primaryCategory === 'public_official' ||
      announcementMeta?.primaryCategory === 'talent_intro'
    ) {
      relevanceScore += 3;
    }
    relevanceScore = Math.max(55, Math.min(100, relevanceScore));
  }

  return {
    position: pos,
    fit,
    displayTier,
    eligibilityStatus,
    majorMatchKind,
    relevanceScore,
    lowFitReasons,
    softReminders,
    passReasons,
    uncertainReasons,
    failReasons,
  };
}

function inferAnnouncementCoverage(announcement: Announcement): TableCoverage {
  if (announcement.requirements?.tableCoverage) return announcement.requirements.tableCoverage;
  const posAtts = (announcement.attachments || []).filter(
    (a) => a.isPositionTable && (!a.documentKind || a.documentKind === 'position_table')
  );
  const posCount = announcement.positions?.length || 0;
  if (posAtts.length === 0) return posCount > 0 ? 'complete' : 'unknown';
  if (posAtts.some((a) => a.truncated)) return 'truncated';
  const hasUnresolved = posAtts.some(
    (a) =>
      a.parseStatus === 'pending' ||
      a.parseStatus === 'failed' ||
      a.parseStatus === 'retryable_failure' ||
      a.parseStatus === 'unsupported'
  );
  if (hasUnresolved) return posCount > 0 ? 'partial' : 'unknown';
  return posCount > 0 ? 'complete' : 'unknown';
}

function dedupeSoftReminders(items: SoftReminderItem[]): SoftReminderItem[] {
  const seen = new Set<string>();
  const out: SoftReminderItem[] = [];
  for (const item of items) {
    const key = `${item.code}:${item.label}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out.slice(0, 6);
}

/**
 * 综合评估一篇公告（公告级 + 岗位表明细行）的资格、软提醒、层级适配与相关性排序分（v2.0.0）
 */
export function evaluateAnnouncementFit(
  announcement: Announcement,
  profile?: CandidateProfile | null,
  now: Date = new Date()
): MatchEvaluation {
  const coverage = inferAnnouncementCoverage(announcement);

  if (!hasConfiguredProfile(profile) || !profile) {
    return {
      fitLevel: 'unset',
      displayTier: 'unset',
      eligibilityStatus: 'unset',
      relevanceScore: 0,
      majorMatchKind: 'unknown',
      coverage,
      headline: '',
      passReasons: [],
      uncertainReasons: [],
      lowFitReasons: [],
      failReasons: [],
      softReminders: [],
      topMatchedPositions: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: 0,
      totalPositionCount: announcement.positions?.length || 0,
      positionResults: [],
    };
  }

  const tracks = buildCandidateEduTracks(profile);
  const primaryExpanded = tracks[0].expandedMajors;
  const req = announcement.requirements;
  const ageBaseline = parseBaselineDate(req?.ageBaselineDate || announcement.regEndAt || announcement.publishDate, now);
  const userAge = calculateAgeYears(profile.birthYearMonth, ageBaseline);
  const rawPositions = announcement.positions || [];
  const positions = rawPositions.filter((p) => !isGarbagePositionRow(p));
  const attachments = announcement.attachments || [];

  const passReasons: string[] = [];
  const uncertainReasons: string[] = [];
  const failReasons: string[] = [];
  const softReminders: SoftReminderItem[] = [];

  // 0. 用户自定义排除词
  if (profile.excludeKeywords?.length) {
    const probeText = `${announcement.title} ${announcement.organization} ${announcement.summary}`;
    for (const kw of profile.excludeKeywords) {
      const cleanKw = kw.trim();
      if (cleanKw && probeText.includes(cleanKw)) {
        return {
          fitLevel: 'mismatch',
          displayTier: 'mismatch',
          eligibilityStatus: 'ineligible',
          relevanceScore: 0,
          majorMatchKind: 'unknown',
          coverage,
          headline: `已排除：含「${cleanKw}」`,
          passReasons: [],
          uncertainReasons: [],
          lowFitReasons: [],
          failReasons: [`命中你的排除关键词「${cleanKw}」`],
          softReminders: [],
          topMatchedPositions: [],
          matchedPositionCount: 0,
          maybePositionCount: 0,
          lowFitPositionCount: 0,
          totalPositionCount: positions.length,
          positionResults: [],
          matchedByExclusion: cleanKw,
        };
      }
    }
  }

  // 0.5 仅填排除词未填核心条件
  if (!hasCoreQualificationProfile(profile)) {
    return {
      fitLevel: 'maybe',
      displayTier: 'pending',
      eligibilityStatus: 'needs_manual_review',
      relevanceScore: 30,
      majorMatchKind: 'unknown',
      coverage,
      headline: '建议补全学历/专业开启精准匹配',
      passReasons: [],
      uncertainReasons: ['当前仅设置了排除词，在「我的条件」补全学历与专业后可自动精准筛选'],
      lowFitReasons: [],
      failReasons: [],
      softReminders: [],
      topMatchedPositions: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: 0,
      totalPositionCount: positions.length,
      positionResults: [],
    };
  }

  const titleHasGeneralOpen = /(?:面向社会|综合类岗位|普通岗位|含.{0,10}专项)/.test(announcement.title);
  const titleSpecialAudience = [
    ...(req?.specialAudience || []),
    ...(titleHasGeneralOpen ? [] : detectSpecialAudienceInline(announcement.title)),
  ];
  const uniqueSpecialAudience = filterUnmatchedSpecialAudience(
    [...new Set(titleSpecialAudience)],
    profile.specialIdentities
  );

  const cleanedTitle = collapseCjkSpaces(stripInstAndAdminNoise(announcement.title));
  const titleHasDoctor =
    /(?:博士研究生|博士后|博士人才|博士人员|博士岗位|博士岗|博士专场|优秀博士|招聘博士|招收博士|博士招聘|高层次人才(?:及|和|与)博士|博士[、,，与和及](?:高层次|高级)|高级人才(?:及|和|与)博士|[（(][^）)]{0,8}博士[）)])/.test(
      cleanedTitle
    );
  const titleOnlyDoctor = titleHasDoctor && !/(硕士|本科|大专|专科|初级)/.test(cleanedTitle);
  const titleDoctorOrSenior = titleHasDoctor && /(高级人才|高级岗位|副高|正高)/.test(cleanedTitle);

  // ==================== 分支 1：无有效岗位表明细行（公告级评估） ====================
  if (positions.length === 0) {
    const effMinEdu = titleOnlyDoctor ? 'doctor' : req?.minEducation ?? null;
    const effEduOrTitle = req?.educationOrTitle ?? (titleDoctorOrSenior ? 'associate_senior' : null);

    // 1.1 学历 + 全日制 + 学位 + 专业（同样支持跨专业多学历段 H03）
    const hasPosAttachment = attachments.some((a) => a.isPositionTable);
    const pendingAttachment = attachments.some(
      (a) => a.isPositionTable && (a.parseStatus === 'pending' || a.parseStatus === 'retryable_failure')
    );
    const unsupportedAttachment = attachments.some(
      (a) => a.isPositionTable && (a.parseStatus === 'unsupported' || a.parseStatus === 'failed')
    );

    const annTrackOutcomes = tracks.map((tr) => {
      const tPass: string[] = [];
      const tUnc: string[] = [];
      const tFail: string[] = [];
      const tRem: SoftReminderItem[] = [];
      let mKind: MajorMatchKind = 'unknown';

      if (tr.level) {
        if (effMinEdu) {
          const chk = checkEducationSatisfied(tr.level, profile.professionalTitle, effMinEdu, effEduOrTitle);
          if (chk.ok) tPass.push(chk.reason);
          else tFail.push(`学历不符：${chk.reason}`);
        } else if (req && !/(?:学历不限|不限学历)/.test((req.rawExcerpts || []).join(' '))) {
          tUnc.push('正文未明确标出最低学历要求，请点原文或附件核对');
        }
        if (req?.requireFullTime && !tr.fullTime) tFail.push('学历性质不符：公告要求全日制学历');
        if (req?.requireDegree && !tr.hasDegree) tFail.push('学位不符：公告要求取得相应学位');
      }

      if (req && tr.majors.length > 0) {
        if (req.unlimitedMajor) {
          mKind = 'unlimited';
          tPass.push('正文明确注明不限专业');
        } else if (req.majorsMentioned?.length && !hasPosAttachment) {
          const mRes = matchMajorRequirement(
            req.majorsMentioned.join('、'),
            tr.expandedMajors,
            false,
            tr.level
          );
          mKind = mRes.kind;
          if (mRes.status === 'match') {
            tPass.push(mRes.reason);
          } else if (mRes.status === 'mismatch') {
            if (req.majorsExtractionComplete === false) {
              tUnc.push(`正文仅列举部分专业（如${req.majorsMentioned.slice(0, 3).join('/')}等），请核对原文`);
            } else {
              tFail.push(`正文提及专业不符（${mRes.reason}）`);
            }
          } else {
            tUnc.push(mRes.reason);
          }
        } else if (pendingAttachment) {
          tUnc.push('正在后台自动拆解岗位表附件，稍后自动更新专业匹配结果');
        } else if (unsupportedAttachment) {
          tUnc.push('附件为图片/扫描件或旧格式文档，请打开详情查看');
        } else {
          tUnc.push('正文未列出具体专业，请点原文核对岗位要求');
        }
      } else if (!req) {
        tUnc.push('尚未提取正文门槛，点「重新拆解」或查看原文');
      }

      if (req?.universityTierRequired) {
        if (tr.universityTier) {
          if (UNIVERSITY_TIER_RANK[tr.universityTier] < UNIVERSITY_TIER_RANK[req.universityTierRequired]) {
            tFail.push(`院校层次不符：限${req.universityTierRequired === 'double_first_class' ? '双一流' : req.universityTierRequired}高校`);
          } else {
            tPass.push('毕业院校层次符合');
          }
        } else {
          tRem.push({
            code: 'other',
            label: `需自查毕业院校层次（限${req.universityTierRequired === 'double_first_class' ? '双一流' : req.universityTierRequired}）`,
            requirementText: '公告包含院校层次门槛',
            source: 'announcement',
          });
        }
      }

      return { track: tr, tPass, tUnc, tFail, tRem, mKind };
    });

    const kindRank: Record<MajorMatchKind, number> = {
      exact: 5,
      category: 4,
      discipline: 3,
      unlimited: 2,
      unknown: 1,
      conflict: 0,
    };
    annTrackOutcomes.sort((a, b) => {
      const aF = a.tFail.length === 0 ? 0 : 1;
      const bF = b.tFail.length === 0 ? 0 : 1;
      if (aF !== bF) return aF - bF;
      return kindRank[b.mKind] - kindRank[a.mKind];
    });
    const bestAnnTrack = annTrackOutcomes[0];
    const majorMatchKind = bestAnnTrack.mKind;
    passReasons.push(...bestAnnTrack.tPass);
    uncertainReasons.push(...bestAnnTrack.tUnc);
    failReasons.push(...bestAnnTrack.tFail);
    softReminders.push(...bestAnnTrack.tRem);

    // 1.2 个人职称
    if (req?.minTitle) {
      if (profile.professionalTitle) {
        const chk = checkTitleSatisfied(
          profile.professionalTitle,
          profile.education,
          req.minTitle,
          req.titleOrEducation || null
        );
        if (chk.ok) passReasons.push(chk.reason);
        else failReasons.push(`职称不符：${chk.reason}`);
      } else if (
        (req.minTitle === 'senior' || req.minTitle === 'associate_senior') &&
        !(
          req.titleOrEducation &&
          profile.education &&
          EDU_RANK[profile.education] >= EDU_RANK[req.titleOrEducation]
        )
      ) {
        uncertainReasons.push(`公告要求${TITLE_LABEL[req.minTitle]}及以上（尚未在「我的条件」填写职称）`);
      }
    }

    // 1.3 年龄（H04：先计算硕博/高级职称放宽上限，若已突破基础年龄上限则绝不用本科 35 岁基准 birthDateAfter 误杀！）
    if (profile.birthYearMonth) {
      let effectiveMax: number | null = req?.maxAge ?? null;
      const isFresh =
        profile.gradStatus === 'fresh_current' || profile.gradStatus === 'fresh_grace' || !profile.gradStatus;
      let graceRelaxRemind = false;
      if (req) {
        if (profile.education === 'doctor' && req.maxAgeDoctor) {
          if (!req.ageDoctorRequiresFresh || isFresh) {
            effectiveMax = effectiveMax !== null ? Math.max(effectiveMax, req.maxAgeDoctor) : req.maxAgeDoctor;
            if (req.ageDoctorRequiresFresh && profile.gradStatus === 'fresh_grace') graceRelaxRemind = true;
          }
        } else if (profile.education === 'master' && req.maxAgeMaster) {
          if (!req.ageMasterRequiresFresh || isFresh) {
            effectiveMax = effectiveMax !== null ? Math.max(effectiveMax, req.maxAgeMaster) : req.maxAgeMaster;
            if (req.ageMasterRequiresFresh && profile.gradStatus === 'fresh_grace') graceRelaxRemind = true;
          }
        }
        if (profile.professionalTitle === 'senior' && req.maxAgeSenior) {
          effectiveMax = effectiveMax !== null ? Math.max(effectiveMax, req.maxAgeSenior) : req.maxAgeSenior;
        }
        if (
          (profile.professionalTitle === 'associate_senior' || profile.professionalTitle === 'senior') &&
          req.maxAgeAssociateSenior
        ) {
          effectiveMax =
            effectiveMax !== null ? Math.max(effectiveMax, req.maxAgeAssociateSenior) : req.maxAgeAssociateSenior;
        }
      }
      const ageRelaxedAboveBase = Boolean(req?.maxAge && effectiveMax !== null && effectiveMax > req.maxAge);
      const effectiveBirthAfter = ageRelaxedAboveBase ? null : req?.birthDateAfter;

      // R2-A1：上下限年龄完全解耦——下限独立校验，绝不能因满足 18 岁下限而绕过上限年龄校验
      const beforeChk = checkBirthDateBeforeBound(profile.birthYearMonth, req?.birthDateBefore);
      if (beforeChk) {
        if (beforeChk.status === 'fail') failReasons.push(beforeChk.reason);
      } else if (userAge !== null && req?.minAge && userAge < req.minAge) {
        failReasons.push(`未达最低年龄：要求满 ${req.minAge} 周岁`);
      }

      const afterChk = checkBirthDateAfterBound(profile.birthYearMonth, effectiveBirthAfter);
      if (afterChk) {
        if (afterChk.status === 'fail') failReasons.push(afterChk.reason);
        else if (afterChk.status === 'boundary') {
          softReminders.push({
            code: 'age_boundary',
            label: '出生年月紧邻截止线，请按身份证出生日核对',
            requirementText: afterChk.reason,
            source: 'announcement',
          });
        } else passReasons.push(afterChk.reason);
      } else if (userAge !== null && effectiveMax !== null) {
        if (userAge > effectiveMax) {
          const uYm = parseYmTuple(profile.birthYearMonth);
          if (userAge === effectiveMax + 1 && uYm && uYm.m === ageBaseline.getMonth() + 1) {
            softReminders.push({
              code: 'age_boundary',
              label: `年龄紧邻 ${effectiveMax} 周岁上限，请核对出生日与基准日`,
              requirementText: `上限 ${effectiveMax} 周岁`,
              source: 'announcement',
            });
          } else {
            failReasons.push(`年龄超限：上限${effectiveMax}周岁（你当前约${userAge}周岁）`);
          }
        } else {
          passReasons.push(`年龄符合（上限${effectiveMax}周岁）`);
          if (graceRelaxRemind) {
            softReminders.push({
              code: 'age_boundary',
              label: '硕博年龄放宽条款含“应届”字样，请核对择业期是否适用',
              requirementText: `按放宽上限 ${effectiveMax} 岁估算`,
              source: 'announcement',
            });
          }
        }
      }
    }

    // 1.4 应届/往届/择业期
    if (profile.gradStatus && req?.freshGradOnly) {
      if (profile.gradStatus === 'experienced') {
        failReasons.push(`身份不符：${req.gradText || '仅限应届毕业生'}`);
      } else if (profile.gradStatus === 'fresh_grace') {
        if (req.freshGradIncludesGrace) {
          passReasons.push('择业期视同应届符合');
        } else {
          softReminders.push({
            code: 'grad_grace',
            label: `公告${req.gradText || '限应届'}，请核对择业期是否视同应届`,
            requirementText: req.gradText || '限应届毕业生',
            source: 'announcement',
          });
        }
      } else if (
        profile.gradYear &&
        req.freshGradYears?.length &&
        !req.freshGradYears.includes(profile.gradYear)
      ) {
        softReminders.push({
          code: 'grad_grace',
          label: `公告提及${req.freshGradYears.join('/')}届（你为${profile.gradYear}届），请确认届别`,
          requirementText: `公告届别：${req.freshGradYears.join('/')}届`,
          source: 'announcement',
        });
      } else {
        passReasons.push('应届毕业生身份符合');
      }
    }

    // 1.5 政治面貌
    const annPolChk = checkPoliticalStatus(req?.politicalRequired ?? null, profile.politicalStatus, 'announcement');
    if (annPolChk.pass) passReasons.push(annPolChk.pass);
    if (annPolChk.fail) failReasons.push(annPolChk.fail);
    if (annPolChk.reminder) softReminders.push(annPolChk.reminder);

    // 1.6 工作年限
    const annWorkYears = req?.minWorkYears ?? detectRequiredWorkYears(`${announcement.title} ${announcement.summary}`);
    if (annWorkYears !== null && profile.workYears !== null && profile.workYears !== undefined) {
      if (profile.workYears < annWorkYears) {
        failReasons.push(`工作经验不足：要求${annWorkYears}年以上（你填写${profile.workYears}年）`);
      } else {
        passReasons.push(`工作经验符合（需≥${annWorkYears}年）`);
      }
    }

    // 1.7 户籍与性别（修复空值安全）
    if (req?.hukouRequired?.length) {
      const hk = checkHukouMatch(req.hukouRequired, profile, announcement.city);
      if (hk) {
        if (hk.status === 'fail') failReasons.push(`户籍不符：${hk.reason}`);
        else if (hk.status === 'pass') passReasons.push(hk.reason);
        else {
          softReminders.push({
            code: 'hukou',
            label: hk.reason,
            requirementText: hk.reason,
            source: 'announcement',
          });
        }
      }
    }
    if (profile.gender && req?.genderRequired && profile.gender !== req.genderRequired) {
      failReasons.push(`性别不符：公告仅限${req.genderRequired === 'male' ? '男性' : '女性'}`);
    }

    // 1.8 证书（空值安全 req?.certsRequired?.length + 软提醒）
    if (req?.certsRequired?.length && req.scopeMap?.certsRequired !== 'partial_position_hint') {
      const HARD_LICENSE_SET = new Set([
        '执业医师证',
        '规培证',
        '执业药师证',
        '护士执业证',
        '法律职业资格证',
        '法律职业资格证(A证)',
        '教师资格证',
        '高中教师资格证',
        '初中教师资格证',
        '小学教师资格证',
        '幼儿园教师资格证',
        '一级建造师',
        '注册会计师(CPA)',
      ]);
      const userCerts = profile.certificates || [];
      const missingCerts = profile.explicitMissingCerts || [];
      for (const c of req.certsRequired) {
        if (userHasCert(userCerts, c)) {
          passReasons.push(`证书符合（${c}）`);
        } else if (userExplicitlyLacksCert(missingCerts, c)) {
          failReasons.push(`证书不符：公告要求${c}`);
        } else if (HARD_LICENSE_SET.has(c) && !isCertDisciplineRelated(c, bestAnnTrack.track.expandedMajors)) {
          failReasons.push(`证书不符：公告要求${c}`);
        } else {
          softReminders.push({
            code: 'cert',
            label: `需自查是否持有「${c}」`,
            requirementText: `公告要求具备 ${c}`,
            source: 'announcement',
          });
        }
      }
    }

    // 1.8.5 体检/视力软提醒
    for (const pn of req?.physicalNotes || []) {
      softReminders.push({
        code: 'physical',
        label: pn,
        requirementText: pn,
        source: 'announcement',
      });
    }

    const dedupReminders = dedupeSoftReminders(softReminders);

    if (failReasons.length > 0) {
      return {
        fitLevel: 'mismatch',
        displayTier: 'mismatch',
        eligibilityStatus: 'ineligible',
        relevanceScore: 0,
        majorMatchKind: majorMatchKind === 'conflict' ? 'conflict' : 'unknown',
        coverage,
        headline: failReasons[0].split('（')[0],
        passReasons,
        uncertainReasons: [],
        lowFitReasons: [],
        failReasons,
        softReminders: [],
        topMatchedPositions: [],
        matchedPositionCount: 0,
        maybePositionCount: 0,
        lowFitPositionCount: 0,
        totalPositionCount: 0,
        positionResults: [],
      };
    }

    const annLowFits = evaluateLowFitSignals({
      roleText: announcement.title,
      fullText: `${announcement.title} ${announcement.organization} ${announcement.summary} ${(req?.rawExcerpts || []).join(' ')}`,
      primaryCategory: announcement.primaryCategory,
      minEdu: effMinEdu,
      reqWorkYears: annWorkYears,
      profile,
      expandedMajors: bestAnnTrack.track.expandedMajors,
      majorMatchKind,
      specialAudience: uniqueSpecialAudience,
    });
    if (annLowFits.length > 0) {
      return {
        fitLevel: 'mismatch',
        displayTier: 'low_fit',
        eligibilityStatus: 'low_fit',
        relevanceScore: 10,
        majorMatchKind,
        coverage,
        headline: annLowFits[0].split('（')[0],
        passReasons,
        uncertainReasons,
        lowFitReasons: annLowFits,
        failReasons: [],
        softReminders: [],
        topMatchedPositions: [],
        matchedPositionCount: 0,
        maybePositionCount: 0,
        lowFitPositionCount: 0,
        totalPositionCount: 0,
        positionResults: [],
      };
    }

    if (uncertainReasons.length === 0 && passReasons.length > 0) {
      const isPrecise =
        majorMatchKind === 'exact' ||
        majorMatchKind === 'category' ||
        majorMatchKind === 'discipline' ||
        !profile.majors?.length;
      let score =
        majorMatchKind === 'exact'
          ? 90
          : majorMatchKind === 'category'
          ? 85
          : majorMatchKind === 'discipline'
          ? 80
          : 70;
      if (profile.education === 'master' || profile.education === 'doctor') {
        if (effMinEdu === 'college') score -= 14;
        if (announcement.primaryCategory === 'grassroots') score -= 12;
      }
      const status: EligibilityStatus =
        dedupReminders.length > 0 ? 'likely_eligible_check' : 'confirmed_eligible';
      return {
        fitLevel: 'match',
        displayTier: isPrecise ? 'precise' : 'qualified',
        eligibilityStatus: status,
        relevanceScore: Math.max(55, Math.min(100, score)),
        majorMatchKind,
        coverage,
        headline:
          status === 'likely_eligible_check'
            ? `可能符合 · 需自查 ${dedupReminders.length} 项`
            : !profile.majors?.length
            ? '公告基本条件符合'
            : isPrecise
            ? '公告门槛与专业高度匹配'
            : '正规通岗 · 明确不限专业',
        passReasons,
        uncertainReasons: [],
        lowFitReasons: [],
        failReasons: [],
        softReminders: dedupReminders,
        topMatchedPositions: [],
        matchedPositionCount: 0,
        maybePositionCount: 0,
        lowFitPositionCount: 0,
        totalPositionCount: 0,
        positionResults: [],
      };
    }

    const headline = pendingAttachment
      ? '通用门槛符合 · 拆表中'
      : unsupportedAttachment
      ? '通用门槛符合 · 需看原附件'
      : passReasons.length > 0
      ? '信息未完整 · 待核专业/细节'
      : '条件未明 · 需点原文核对';

    return {
      fitLevel: 'maybe',
      displayTier: 'pending',
      eligibilityStatus: 'needs_manual_review',
      relevanceScore: passReasons.length > 0 ? 42 : 28,
      majorMatchKind,
      coverage,
      headline,
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
      softReminders: dedupReminders,
      topMatchedPositions: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: 0,
      totalPositionCount: 0,
      positionResults: [],
    };
  }

  // ==================== 分支 2：存在有效岗位表明细行（逐行评估 + 安全通用条件下传 H02） ====================
  const isUniversal = (key: string) =>
    !req?.scopeMap || req.scopeMap[key] !== 'partial_position_hint';

  const fallbackMinEdu =
    titleOnlyDoctor && !titleDoctorOrSenior
      ? 'doctor'
      : isUniversal('minEducation')
      ? req?.minEducation ?? (titleOnlyDoctor ? 'doctor' : null)
      : null;
  const fallbackEduOrTitle = req?.educationOrTitle ?? (titleDoctorOrSenior ? 'associate_senior' : null);

  const fallbackBaseMaxAge: number | null = isUniversal('maxAge') ? req?.maxAge ?? null : null;
  let fallbackMaxAge: number | null = fallbackBaseMaxAge;
  let fallbackAgeRequiresFresh = false;
  if (isUniversal('maxAge') && req) {
    const isFresh = profile.gradStatus === 'fresh_current' || profile.gradStatus === 'fresh_grace' || !profile.gradStatus;
    if (profile.education === 'doctor' && req.maxAgeDoctor) {
      if (!req.ageDoctorRequiresFresh || isFresh) {
        fallbackMaxAge = fallbackMaxAge !== null ? Math.max(fallbackMaxAge, req.maxAgeDoctor) : req.maxAgeDoctor;
        if (req.ageDoctorRequiresFresh) fallbackAgeRequiresFresh = true;
      }
    } else if (profile.education === 'master' && req.maxAgeMaster) {
      if (!req.ageMasterRequiresFresh || isFresh) {
        fallbackMaxAge = fallbackMaxAge !== null ? Math.max(fallbackMaxAge, req.maxAgeMaster) : req.maxAgeMaster;
        if (req.ageMasterRequiresFresh) fallbackAgeRequiresFresh = true;
      }
    }
    if (profile.professionalTitle === 'senior' && req.maxAgeSenior) {
      fallbackMaxAge = fallbackMaxAge !== null ? Math.max(fallbackMaxAge, req.maxAgeSenior) : req.maxAgeSenior;
    }
    if (
      (profile.professionalTitle === 'associate_senior' || profile.professionalTitle === 'senior') &&
      req.maxAgeAssociateSenior
    ) {
      fallbackMaxAge =
        fallbackMaxAge !== null ? Math.max(fallbackMaxAge, req.maxAgeAssociateSenior) : req.maxAgeAssociateSenior;
    }
  }

  const fallbackMeta: UniversalAnnouncementFallback = {
    primaryCategory: announcement.primaryCategory,
    announcementTitle: announcement.title,
    specialAudience: uniqueSpecialAudience,
    fallbackMinEdu,
    fallbackEduOrTitle,
    fallbackRequireFullTime: isUniversal('requireFullTime') && Boolean(req?.requireFullTime),
    fallbackRequireDegree: isUniversal('requireDegree') && Boolean(req?.requireDegree),
    fallbackMinTitle: isUniversal('minTitle') ? req?.minTitle ?? null : null,
    fallbackTitleOrEdu: req?.titleOrEducation ?? null,
    fallbackMinAge: req?.minAge ?? null,
    fallbackBaseMaxAge,
    fallbackMaxAge,
    fallbackBirthDateAfter: isUniversal('maxAge') ? req?.birthDateAfter ?? null : null,
    fallbackBirthDateBefore: isUniversal('maxAge') ? req?.birthDateBefore ?? null : null,
    fallbackAgeBaselineDate: req?.ageBaselineDate ?? announcement.regEndAt ?? announcement.publishDate ?? null,
    fallbackAgeRequiresFresh,
    fallbackFreshGradOnly: isUniversal('freshGradOnly') && Boolean(req?.freshGradOnly),
    fallbackFreshGradIncludesGrace: Boolean(req?.freshGradIncludesGrace),
    fallbackFreshGradYears: req?.freshGradYears || [],
    fallbackPoliticalRequired: isUniversal('politicalRequired') ? req?.politicalRequired ?? null : null,
    fallbackMinWorkYears: isUniversal('minWorkYears') ? req?.minWorkYears ?? null : null,
    fallbackHukouRequired: isUniversal('hukouRequired') ? req?.hukouRequired || [] : [],
    fallbackGenderRequired: isUniversal('genderRequired') ? req?.genderRequired ?? null : null,
    fallbackCertsRequired:
      req?.scopeMap?.certsRequired === 'announcement_universal' ? req?.certsRequired || [] : [],
    fallbackUniversityTier: isUniversal('universityTierRequired') ? req?.universityTierRequired || '' : '',
    physicalNotes: req?.physicalNotes || [],
  };

  const positionResults = positions.map((pos) =>
    evaluateSinglePosition(pos, profile, primaryExpanded, userAge, announcement.city, fallbackMeta, now)
  );

  const tierRank: Record<DisplayTier, number> = {
    precise: 0,
    qualified: 1,
    pending: 2,
    low_fit: 3,
    mismatch: 4,
  };
  positionResults.sort((a, b) => {
    const ta = tierRank[a.displayTier || 'pending'];
    const tb = tierRank[b.displayTier || 'pending'];
    if (ta !== tb) return ta - tb;
    const sa = a.eligibilityStatus === 'confirmed_eligible' ? 0 : 1;
    const sb = b.eligibilityStatus === 'confirmed_eligible' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return (b.relevanceScore || 0) - (a.relevanceScore || 0);
  });

  const preciseRows = positionResults.filter((r) => r.displayTier === 'precise');
  const qualifiedRows = positionResults.filter((r) => r.displayTier === 'qualified');
  const pendingRows = positionResults.filter((r) => r.displayTier === 'pending');
  const lowFitRows = positionResults.filter((r) => r.displayTier === 'low_fit');
  const matchedRows = [...preciseRows, ...qualifiedRows];

  if (matchedRows.length > 0) {
    const confirmedRows = matchedRows.filter((r) => r.eligibilityStatus === 'confirmed_eligible');
    const topRow = matchedRows[0];
    const displayTier: DisplayTier = preciseRows.length > 0 ? 'precise' : 'qualified';
    const overallStatus: EligibilityStatus =
      confirmedRows.length > 0 ? 'confirmed_eligible' : 'likely_eligible_check';

    const topSnippets: TopMatchedPositionSnippet[] = matchedRows.slice(0, 2).map((r) => ({
      positionKey: r.position.positionKey,
      unit: r.position.unit,
      postName: r.position.postName,
      headcount: r.position.headcount,
      major: r.position.major,
      eligibilityStatus: r.eligibilityStatus || 'likely_eligible_check',
    }));

    const sampleNames = topSnippets
      .map((s) => s.postName || s.unit)
      .filter(Boolean)
      .join('、');
    passReasons.unshift(
      `岗位表共 ${positions.length} 个岗位，已匹配 ${matchedRows.length} 个${sampleNames ? `（如：${sampleNames}）` : ''}`
    );

    const rowReminders =
      overallStatus === 'likely_eligible_check'
        ? dedupeSoftReminders(matchedRows.slice(0, 3).flatMap((r) => r.softReminders || []))
        : [];
    const countBonus = Math.min(6, Math.floor(Math.log2(matchedRows.length + 1) * 2));
    const score = Math.min(100, (topRow.relevanceScore || 80) + countBonus);

    return {
      fitLevel: 'match',
      displayTier,
      eligibilityStatus: overallStatus,
      relevanceScore: score,
      majorMatchKind: topRow.majorMatchKind || 'unknown',
      coverage,
      headline:
        overallStatus === 'likely_eligible_check'
          ? `可能符合 ${matchedRows.length}/${positions.length} 岗 · 需自查细节`
          : !profile.majors?.length
          ? `条件符合 ${matchedRows.length}/${positions.length} 个岗位`
          : displayTier === 'precise'
          ? `高度匹配 ${preciseRows.length}/${positions.length} 个岗位`
          : `可报通岗 ${matchedRows.length}/${positions.length} 个`,
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
      softReminders: rowReminders,
      topMatchedPositions: topSnippets,
      matchedPositionCount: matchedRows.length,
      maybePositionCount: pendingRows.length,
      lowFitPositionCount: lowFitRows.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  if (pendingRows.length > 0) {
    const topPending = pendingRows[0];
    uncertainReasons.unshift(
      `岗位表共 ${positions.length} 个岗位，其中 ${pendingRows.length} 个未发现硬伤但缺少完整专业/条件明细，建议展开核对`
    );
    return {
      fitLevel: 'maybe',
      displayTier: 'pending',
      eligibilityStatus: 'needs_manual_review',
      relevanceScore: topPending.relevanceScore || 38,
      majorMatchKind: topPending.majorMatchKind || 'unknown',
      coverage,
      headline: `${pendingRows.length} 个岗位待核原文`,
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
      softReminders: dedupeSoftReminders(topPending.softReminders || []),
      topMatchedPositions: [],
      matchedPositionCount: 0,
      maybePositionCount: pendingRows.length,
      lowFitPositionCount: lowFitRows.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  if (uniqueSpecialAudience.length > 0) {
    const specialText = `限特定前置身份：${uniqueSpecialAudience.join('、')}`;
    return {
      fitLevel: 'mismatch',
      displayTier: 'low_fit',
      eligibilityStatus: 'low_fit',
      relevanceScore: 10,
      majorMatchKind: 'unknown',
      coverage,
      headline: specialText,
      passReasons,
      uncertainReasons: [],
      lowFitReasons: [specialText],
      failReasons: [],
      softReminders: [],
      topMatchedPositions: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: positionResults.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  const isStrictDoctorNotice =
    (titleOnlyDoctor && !titleDoctorOrSenior) ||
    (req?.minEducation === 'doctor' && !req?.educationOrTitle);
  const allFailedOnEduForDoctorNotice =
    isStrictDoctorNotice &&
    Boolean(profile.education) &&
    profile.education !== 'doctor' &&
    positionResults.length > 0 &&
    positionResults.every((r) => r.failReasons.some((f) => f.startsWith('学历')));

  // 覆盖不完整或超 2000 行截断保护：严禁提前误判为明确不符！
  if ((coverage === 'partial' || coverage === 'truncated') && !allFailedOnEduForDoctorNotice) {
    const reasonText =
      coverage === 'truncated'
        ? `已拆解前 ${positions.length} 个岗位暂不匹配，但本表岗位数过多未全部展开，请点原附件核对`
        : `已拆解的 ${positions.length} 个岗位暂不匹配，但本公告仍有未完全解析的岗位表附件，建议点原文确认`;
    uncertainReasons.push(reasonText);
    return {
      fitLevel: 'maybe',
      displayTier: 'pending',
      eligibilityStatus: 'needs_manual_review',
      relevanceScore: 26,
      majorMatchKind: 'unknown',
      coverage,
      headline: coverage === 'truncated' ? '岗位表过长未全拆 · 请看原附件' : '仍有未拆附件 · 建议点原文确认',
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
      softReminders: [],
      topMatchedPositions: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: lowFitRows.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  if (lowFitRows.length > 0 && lowFitRows.length === positionResults.length) {
    const firstLow = lowFitRows[0].lowFitReasons?.[0] || '岗位职级或经验要求相关性较低';
    return {
      fitLevel: 'mismatch',
      displayTier: 'low_fit',
      eligibilityStatus: 'low_fit',
      relevanceScore: 10,
      majorMatchKind: lowFitRows[0].majorMatchKind || 'unknown',
      coverage,
      headline: firstLow.split('（')[0],
      passReasons,
      uncertainReasons: [],
      lowFitReasons: [
        `已核对全部 ${positions.length} 个岗位，均属层级/经验/身份低相关（主要：${firstLow}）`,
      ],
      failReasons: [],
      softReminders: [],
      topMatchedPositions: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: lowFitRows.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  const reasonCounts = new Map<string, number>();
  for (const r of positionResults) {
    const topReason = r.failReasons[0] || r.lowFitReasons?.[0] || '条件不符';
    const bucket = topReason.startsWith('专业不符')
      ? '岗位表内无匹配专业'
      : topReason.startsWith('职称不符')
      ? '岗位表职称要求不符'
      : topReason.startsWith('学历')
      ? '岗位表学历门槛不符'
      : topReason.startsWith('职级偏高')
      ? '岗位职级偏高'
      : topReason.startsWith('要求 ')
      ? '工作经验要求偏高'
      : topReason;
    reasonCounts.set(bucket, (reasonCounts.get(bucket) || 0) + 1);
  }
  const topCause = [...reasonCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '表内无匹配岗位';
  const failSummary = `已核对岗位表全部 ${positions.length} 个岗位，无符合项（主要原因：${topCause}）`;
  return {
    fitLevel: 'mismatch',
    displayTier: 'mismatch',
    eligibilityStatus: 'ineligible',
    relevanceScore: 0,
    majorMatchKind: 'conflict',
    coverage,
    headline: topCause,
    passReasons,
    uncertainReasons: [],
    lowFitReasons: lowFitRows.length > 0 ? [`其中 ${lowFitRows.length} 个属层级/经验低相关`] : [],
    failReasons: [failSummary],
    softReminders: [],
    topMatchedPositions: [],
    matchedPositionCount: 0,
    maybePositionCount: 0,
    lowFitPositionCount: lowFitRows.length,
    totalPositionCount: positions.length,
    positionResults,
  };
}
