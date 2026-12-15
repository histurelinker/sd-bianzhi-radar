import {
  Announcement,
  CandidateProfile,
  EducationLevel,
  MatchEvaluation,
  PositionMatchResult,
  PositionRow,
  ProfessionalTitleLevel,
} from './types';
import { expandUserMajors, ExpandedMajorProfile, matchMajorRequirement } from './major-taxonomy';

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
  hukouCity: '',
  gender: '',
  excludeKeywords: [],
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

export function hasConfiguredProfile(profile?: CandidateProfile | null): boolean {
  if (!profile || !profile.enabled) return false;
  return Boolean(
    profile.education ||
      profile.professionalTitle ||
      (profile.majors && profile.majors.length > 0) ||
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

/**
 * 按出生年月计算截至当前日期（或参考年份）的实岁周岁
 */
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

/**
 * 从某一行岗位表的“学历要求”单元格识别最低学历要求（防误杀：如“本科及以上”=本科，同时出现多种取最低）
 */
export function detectMinEducationFromText(text: string): {
  minEdu: EducationLevel | null;
  requireFullTime: boolean;
  requireDegree: boolean;
} {
  const s = (text || '').trim();
  if (!s || /不限|无要求/.test(s)) {
    return { minEdu: null, requireFullTime: false, requireDegree: false };
  }

  const levels: EducationLevel[] = [];
  if (/(大专|专科|高职)/.test(s)) levels.push('college');
  if (/(本科|学士|大学学历)/.test(s)) levels.push('bachelor');
  if (/(硕士|研究生)/.test(s) && !/博士研究生/.test(s.replace(/硕士研究生/g, ''))) {
    levels.push('master');
  } else if (/硕士/.test(s)) {
    levels.push('master');
  }
  if (/博士/.test(s)) levels.push('doctor');

  // 特殊情况：“研究生及以上”未提硕士/本科时，最低按硕士处理
  if (levels.length === 0 && /研究生/.test(s)) {
    levels.push('master');
  }

  let minEdu: EducationLevel | null = null;
  for (const lv of levels) {
    if (!minEdu || EDU_RANK[lv] < EDU_RANK[minEdu]) {
      minEdu = lv;
    }
  }

  const requireFullTime = /全日制|普通高校统招|统招/.test(s) && !/非全日制|不限全日制/.test(s);
  const requireDegree = /(相应学位|对应学位|学士及以上学位|硕士及以上学位|博士学位|学历及学位|学历学位)/.test(s);

  return { minEdu, requireFullTime, requireDegree };
}

/**
 * 从岗位表某行文本（岗位等级 / 职称列 / 其他条件）提取最低职称要求：
 * - 精准区分 正高 / 副高（含高级职称）/ 中级 / 初级
 * - 防误伤：识别“博士学位或副高级职称”二选一条款（返回 orEducation）、忽略“副高优先”与“放宽年龄”条款
 */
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

  // 剥离“优先”“年龄放宽至XX岁”等非硬性门槛子句，防止把加分项或放宽条款误判为必选职称
  const clauses = raw
    .split(/[。；;\n]/)
    .map((c) => c.trim())
    .filter((c) => c && !/(?:优先|放宽至|安家费|补贴|津贴|免笔试)/.test(c));

  const s = clauses.join('；');
  if (!s) return { minTitle: null, orEducation: null };

  // 识别“博士或副高 / 硕士或中级”这类二选一替代学历条件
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

  // 在岗位表的“岗位等级/职称”专属列里：
  // 注意“初级/初级岗位”在事业单位里是入门级岗位（无职称也可报考），仅当明确写“具备/持有初级职称”才卡初级；
  // 而“中级/副高/正高”属于明确高职称门槛。
  const cleaned = s.replace(/(初级中学|高级中学|中小学|高级技工|高中教师|初中教师|初级会计|中级会计)/g, '');

  const levels: ProfessionalTitleLevel[] = [];
  if (/(?:具有|具备|须有|需有|持有|取得)[^。；;]{0,8}初级(?:专业技术)?(?:职称|资格|职务)/.test(cleaned)) {
    levels.push('junior');
  }

  if (
    (fromTitleColumn && /^(?:中级|中级岗|中级岗位|专业技术中级|专技[八九十]|专技[89]|专技10)/.test(cleaned)) ||
    /(?:中级(?:及以上)?(?:专业技术)?(?:职称|职务|资格)|讲师及以上|主治医师|主管护师|中级工程师)/.test(cleaned)
  ) {
    levels.push('intermediate');
  }

  if (
    (fromTitleColumn && /(?:副高|副高级|高级岗|高级岗位|专业技术副高|专技[五六七]|专技[567])/.test(cleaned)) ||
    /(?:副高(?:级)?(?:及以上)?(?:专业技术)?(?:职称|职务|资格)?|高级(?:专业技术)?(?:职称|职务|岗位)|副教授|副研究员|副主任医师|副主任护师|副主任药师|副主任技师|高级工程师|高级会计师|高级经济师)/.test(
      cleaned
    )
  ) {
    levels.push('associate_senior');
  }

  if (
    (fromTitleColumn && /(?:正高|正高级|专业技术正高|专技[一二三四]|专技[1-4](?:级|岗)?)/.test(cleaned)) ||
    /(?:正高(?:级)?(?:专业技术)?(?:职称|职务|资格)?|正高级工程师|正高级会计师|正高级经济师|教授(?:职称|职务|岗)?(?!级高工)|主任医师|主任护师|主任药师|主任技师)/.test(
      cleaned
    )
  ) {
    // 排除“副教授/副主任医师”里的子串误匹配
    const noSub = cleaned.replace(/(?:副教授|副研究员|副主任医师|副主任护师|副主任药师|副主任技师|副高)/g, '');
    if (/(?:正高|教授|主任医师|主任护师|主任药师|主任技师|专技[一二三四1-4])/.test(noSub)) {
      levels.push('senior');
    }
  }

  if (levels.length === 0) return { minTitle: null, orEducation: null };

  // 同一格若出现多档（如“中级及以上”“副高/正高”），取最低档防止误杀
  let minTitle: ProfessionalTitleLevel = levels[0];
  for (const lv of levels) {
    if (TITLE_RANK[lv] < TITLE_RANK[minTitle]) minTitle = lv;
  }

  return { minTitle, orEducation };
}

/**
 * 判断考生当前学历 + 职称是否满足岗位/公告的职称要求（兼容“博士或副高”替代条件）
 */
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

/**
 * 从文本解析某岗位的年龄上限（支持针对硕博与高级职称自动放宽）
 */
export function detectAgeLimitForUser(
  text: string,
  userEdu: EducationLevel | '',
  userTitle: ProfessionalTitleLevel | '' = ''
): number | null {
  const s = (text || '').trim();
  if (!s || /年龄不限|不限年龄/.test(s)) return null;

  let baseMax: number | null = null;
  let masterMax: number | null = null;
  let doctorMax: number | null = null;
  let assocSeniorMax: number | null = null;
  let seniorMax: number | null = null;

  // 硕士/博士/高级职称放宽表述
  const mDoc = s.match(/博士[^。；;\n]{0,16}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mDoc) doctorMax = Number(mDoc[1]);
  const mMas = s.match(/(?:硕士|研究生)[^。；;\n]{0,16}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mMas) masterMax = Number(mMas[1]);
  const mSen = s.match(/正高(?:级)?[^。；;\n]{0,16}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mSen) seniorMax = Number(mSen[1]);
  const mAssoc = s.match(/(?:副高(?:级)?|高级职称)[^。；;\n]{0,16}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mAssoc) assocSeniorMax = Number(mAssoc[1]);

  // 通用年龄上限，如 35周岁以下 / 38岁及以下 / ≤35 / 40周岁以内
  const capMatches = [
    ...s.matchAll(/(?:年龄(?:在|为)?|不超过|≤|<=)?(\d{2})\s*周?岁(?:及以下|以下|以内)/g),
    ...s.matchAll(/不超过\s*(\d{2})\s*周?岁/g),
    ...s.matchAll(/[≤<=]\s*(\d{2})\s*周?岁?/g),
  ];
  for (const m of capMatches) {
    const n = Number(m[1]);
    if (n >= 22 && n <= 58) {
      if (baseMax === null || n > baseMax) baseMax = n;
    }
  }

  let limit = baseMax;
  if (userEdu === 'doctor' && doctorMax) limit = Math.max(limit || 0, doctorMax);
  if (userEdu === 'master' && masterMax) limit = Math.max(limit || 0, masterMax);
  if (userTitle === 'senior' && seniorMax) limit = Math.max(limit || 0, seniorMax);
  if ((userTitle === 'associate_senior' || userTitle === 'senior') && assocSeniorMax) {
    limit = Math.max(limit || 0, assocSeniorMax);
  }
  return limit;
}

/**
 * 提取文本中的硬性证书要求（仅匹配明确写“须持有/具有/取得XX证”的强要求，防误伤“优先”）
 */
export function detectRequiredCerts(text: string): string[] {
  const s = text || '';
  const found: string[] = [];
  const rules: [string, RegExp][] = [
    ['教师资格证', /(?:具备|具有|持有|取得|须有|需有|提供)[^。；;\n]{0,14}教师资格证|教师资格证(?:书)?(?:要求)?[：:]/],
    ['执业医师证', /(?:具备|具有|持有|取得|须有|需有)[^。；;\n]{0,12}(?:执业)?医师资格证|执业医师证/],
    ['护士执业证', /(?:具备|具有|持有|取得|须有|需有)[^。；;\n]{0,12}护士(?:执业|资格)证/],
    ['法律职业资格证', /(?:通过|取得|持有|具备|具有)[^。；;\n]{0,12}(?:国家)?(?:法律职业资格|司法考试)/],
    ['CET-6', /(?:英语六级|大学英语六级|CET-?6)(?!优先|者优先)/i],
    ['CET-4', /(?:英语四级|大学英语四级|CET-?4)(?!优先|者优先)/i],
    ['初级会计证', /(?:具备|具有|持有|取得)[^。；;\n]{0,10}初级会计/],
    ['中级会计证', /(?:具备|具有|持有|取得)[^。；;\n]{0,10}中级会计/],
    ['注册会计师(CPA)', /(?:具备|具有|持有|取得)[^。；;\n]{0,10}(?:注册会计师|CPA)/i],
    ['一级建造师', /(?:具备|具有|持有|取得)[^。；;\n]{0,10}一级建造师/],
  ];
  for (const [label, re] of rules) {
    if (re.test(s) && !new RegExp(`${label.replace(/[()]/g, '')}[^。；;]{0,6}优先`).test(s)) {
      found.push(label);
    }
  }
  return found;
}

function userHasCert(userCerts: string[], requiredCert: string): boolean {
  const normUser = userCerts.map((c) => c.toUpperCase().replace(/\s+/g, ''));
  const req = requiredCert.toUpperCase();
  if (req.includes('CET-4')) {
    return normUser.some((u) => /CET-?[46]|英语[四六]级|专四|专八|雅思|托福/.test(u));
  }
  if (req.includes('CET-6')) {
    return normUser.some((u) => /CET-?6|英语六级|专八|雅思|托福/.test(u));
  }
  if (req.includes('初级会计')) {
    return normUser.some((u) => /(初|中|高)级会计|注册会计师|CPA/.test(u));
  }
  if (req.includes('中级会计')) {
    return normUser.some((u) => /(中|高)级会计|注册会计师|CPA/.test(u));
  }
  const core = req.replace(/证$|证书$|\(.*?\)/g, '');
  return normUser.some((u) => u.includes(core) || core.includes(u.replace(/证$/, '')));
}

/**
 * 针对岗位表中的单个细分岗位行，对照个人条件给出 match / maybe / mismatch 及清晰原因
 */
export function evaluateSinglePosition(
  pos: PositionRow,
  profile: CandidateProfile,
  expandedMajors: ExpandedMajorProfile,
  userAge: number | null,
  announcementCity: string
): PositionMatchResult {
  const passReasons: string[] = [];
  const uncertainReasons: string[] = [];
  const failReasons: string[] = [];
  const combined = `${pos.unit} ${pos.postName} ${pos.education} ${pos.major} ${pos.age} ${pos.gradStatus} ${pos.political} ${pos.workExp} ${pos.other} ${pos.rawText}`;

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

  // 2. 学历
  if (profile.education) {
    const eduText = pos.education || pos.other || pos.rawText;
    const { minEdu, requireFullTime, requireDegree } = detectMinEducationFromText(eduText);
    if (minEdu) {
      if (EDU_RANK[profile.education] < EDU_RANK[minEdu]) {
        failReasons.push(`学历需${EDU_LABEL[minEdu]}及以上`);
      } else {
        passReasons.push(`学历符合(${EDU_LABEL[minEdu]}+)`);
      }
    }
    if (requireFullTime && !profile.fullTime) {
      failReasons.push('要求全日制学历');
    }
    if (requireDegree && !profile.hasDegree) {
      failReasons.push('要求取得相应学位证');
    }
  }

  // 2.5 个人职称（正高 / 副高 / 中级 / 初级）
  if (profile.professionalTitle) {
    const fromCol = Boolean(pos.professionalTitle && pos.professionalTitle.trim());
    const tRes = fromCol
      ? detectMinTitleFromText(`${pos.professionalTitle} ${pos.other}`, true)
      : detectMinTitleFromText(`${pos.postName} ${pos.education} ${pos.other} ${pos.rawText}`, false);
    if (tRes.minTitle) {
      const chk = checkTitleSatisfied(
        profile.professionalTitle,
        profile.education,
        tRes.minTitle,
        tRes.orEducation
      );
      if (chk.ok) passReasons.push(chk.reason);
      else failReasons.push(`职称不符（${chk.reason}）`);
    }
  }

  // 3. 专业（核心判定）
  if (profile.majors?.length) {
    const majorSource = pos.major || '';
    const mRes = matchMajorRequirement(majorSource, expandedMajors, true);
    if (mRes.status === 'match') {
      passReasons.push(mRes.reason);
    } else if (mRes.status === 'mismatch') {
      failReasons.push(`专业不符（${mRes.reason}）`);
    } else {
      uncertainReasons.push(mRes.reason);
    }
  }

  // 4. 年龄
  if (userAge !== null) {
    const ageLimit = detectAgeLimitForUser(
      `${pos.age} ${pos.other}`,
      profile.education,
      profile.professionalTitle
    );
    if (ageLimit !== null) {
      if (userAge > ageLimit) {
        failReasons.push(`年龄超限（要求≤${ageLimit}岁，你当前${userAge}岁）`);
      } else {
        passReasons.push(`年龄符合(≤${ageLimit}岁)`);
      }
    }
  }

  // 5. 应届/往届状态
  const gradText = `${pos.gradStatus} ${pos.other}`;
  if (profile.gradStatus) {
    const onlyFresh =
      /(仅限|限|面向).{0,8}(?:202[567]届)?应届|应届毕业生(?:岗)?|限高校毕业生/.test(gradText) &&
      !/往届|社会人员|不限/.test(gradText);
    if (onlyFresh) {
      if (profile.gradStatus === 'experienced') {
        failReasons.push('限应届毕业生');
      } else if (profile.gradStatus === 'fresh_grace') {
        uncertainReasons.push('岗位限应届，你在择业期内请核对是否视同应届');
      } else {
        passReasons.push('应届身份符合');
      }
    }
  }

  // 6. 政治面貌
  const polText = `${pos.political} ${pos.other}`;
  if (profile.politicalStatus) {
    const needCpc = /(中共党员|中国共产党党员)/.test(polText) && !/共青团员|群众|不限/.test(polText);
    if (needCpc) {
      if (profile.politicalStatus !== 'cpc') {
        failReasons.push('限中共党员(含预备)');
      } else {
        passReasons.push('党员身份符合');
      }
    }
  }

  // 7. 工作年限（仅在用户填了工作年限时判定）
  if (profile.workYears !== null && profile.workYears !== undefined) {
    const expText = `${pos.workExp} ${pos.other}`;
    const mExp = expText.match(/(\d{1,2})\s*年以上[^。；;\n]{0,10}(?:工作经[历验]|从业经[历验]|基层工作)/);
    if (mExp) {
      const reqYears = Number(mExp[1]);
      if (profile.workYears < reqYears) {
        failReasons.push(`需${reqYears}年以上工作经验`);
      } else {
        passReasons.push(`工作经验符合(≥${reqYears}年)`);
      }
    }
  }

  // 8. 资格证书（仅在用户填了证书列表时检查缺失；若用户完全没填证书则只提示“需核对证书”防误杀）
  const reqCerts = detectRequiredCerts(`${pos.other} ${pos.rawText}`);
  if (reqCerts.length > 0) {
    if (profile.certificates && profile.certificates.length > 0) {
      const missing = reqCerts.filter((rc) => !userHasCert(profile.certificates, rc));
      if (missing.length > 0) {
        failReasons.push(`需持有${missing.join('、')}`);
      } else {
        passReasons.push(`证书符合(${reqCerts.join('/')})`);
      }
    } else {
      uncertainReasons.push(`岗位要求${reqCerts.join('、')}（未在个人条件中登记证书）`);
    }
  }

  // 9. 性别（仅在用户填写性别时判定）
  if (profile.gender) {
    const onlyMale = /(仅限男性|限男性|性别[：:]?男|岗位适合男性)/.test(pos.other);
    const onlyFemale = /(仅限女性|限女性|性别[：:]?女|岗位适合女性)/.test(pos.other);
    if (onlyMale && profile.gender === 'female') failReasons.push('限男性');
    if (onlyFemale && profile.gender === 'male') failReasons.push('限女性');
  }

  // 10. 户籍（仅在用户填写户籍且明确限本市时判定）
  if (profile.hukouCity?.trim()) {
    const hk = pos.other;
    const mLocal = hk.match(/限([\u4e00-\u9fa5]{2,4}?(?:市|县|区|省))户籍|([\u4e00-\u9fa5]{2,4}?(?:市|县|区))生源/);
    if (mLocal) {
      const reqPlace = (mLocal[1] || mLocal[2] || '').replace(/[市省县区]$/, '');
      const userPlace = profile.hukouCity.trim().replace(/[市省县区]$/, '');
      if (reqPlace && userPlace && !userPlace.includes(reqPlace) && !reqPlace.includes(userPlace)) {
        if (!(reqPlace === '山东' && announcementCity && userPlace !== '省外')) {
          failReasons.push(`限${mLocal[1] || mLocal[2]}户籍`);
        }
      }
    }
  }

  const fit: PositionMatchResult['fit'] =
    failReasons.length > 0 ? 'mismatch' : uncertainReasons.length > 0 ? 'maybe' : 'match';

  return {
    position: pos,
    fit,
    passReasons,
    uncertainReasons,
    failReasons,
  };
}

/**
 * 综合评估一篇公告（公告级门槛 + 岗位表明细行）是否符合当前考生条件
 */
export function evaluateAnnouncementFit(
  announcement: Announcement,
  profile?: CandidateProfile | null,
  now: Date = new Date()
): MatchEvaluation {
  if (!hasConfiguredProfile(profile) || !profile) {
    return {
      fitLevel: 'unset',
      headline: '',
      passReasons: [],
      uncertainReasons: [],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      totalPositionCount: announcement.positions?.length || 0,
      positionResults: [],
    };
  }

  const expandedMajors = expandUserMajors(profile.majors || []);
  const userAge = calculateAgeYears(profile.birthYearMonth, now);
  const req = announcement.requirements;
  const positions = announcement.positions || [];
  const attachments = announcement.attachments || [];

  const passReasons: string[] = [];
  const uncertainReasons: string[] = [];
  const failReasons: string[] = [];

  // 0. 用户自定义排除词（命中标题/单位/摘要/编制分类直接标红）
  if (profile.excludeKeywords?.length) {
    const probeText = `${announcement.title} ${announcement.organization} ${announcement.summary}`;
    for (const kw of profile.excludeKeywords) {
      const cleanKw = kw.trim();
      if (cleanKw && probeText.includes(cleanKw)) {
        return {
          fitLevel: 'mismatch',
          headline: `已排除：含「${cleanKw}」`,
          passReasons: [],
          uncertainReasons: [],
          failReasons: [`命中你的排除关键词「${cleanKw}」`],
          matchedPositionCount: 0,
          maybePositionCount: 0,
          totalPositionCount: positions.length,
          positionResults: [],
          matchedByExclusion: cleanKw,
        };
      }
    }
  }

  // 1. 公告级硬性门槛核对
  if (req) {
    // 1.1 学历
    if (profile.education && req.minEducation) {
      if (EDU_RANK[profile.education] < EDU_RANK[req.minEducation]) {
        failReasons.push(
          `学历不符：要求${EDU_LABEL[req.minEducation]}及以上（你当前为${EDU_LABEL[profile.education]}）`
        );
      } else {
        passReasons.push(`学历符合（要求${req.educationText || EDU_LABEL[req.minEducation] + '及以上'}）`);
      }
    }
    if (req.requireFullTime && !profile.fullTime) {
      failReasons.push('学历性质不符：公告要求全日制学历');
    }

    // 1.15 个人职称（若公告已拆出岗位表明细，则留给岗位表逐行判定，避免混合招初/高级岗的公告被一刀切）
    if (profile.professionalTitle && req.minTitle && positions.length === 0) {
      const chk = checkTitleSatisfied(
        profile.professionalTitle,
        profile.education,
        req.minTitle,
        req.titleOrEducation || null
      );
      if (chk.ok) passReasons.push(chk.reason);
      else failReasons.push(`职称不符：${chk.reason}`);
    }

    // 1.2 年龄（考虑硕博及高级职称放宽）
    if (userAge !== null && req.maxAge) {
      let effectiveMax = req.maxAge;
      if (profile.education === 'doctor' && req.maxAgeDoctor) {
        effectiveMax = Math.max(effectiveMax, req.maxAgeDoctor);
      } else if (profile.education === 'master' && req.maxAgeMaster) {
        effectiveMax = Math.max(effectiveMax, req.maxAgeMaster);
      }
      if (profile.professionalTitle === 'senior' && req.maxAgeSenior) {
        effectiveMax = Math.max(effectiveMax, req.maxAgeSenior);
      }
      if (
        (profile.professionalTitle === 'associate_senior' || profile.professionalTitle === 'senior') &&
        req.maxAgeAssociateSenior
      ) {
        effectiveMax = Math.max(effectiveMax, req.maxAgeAssociateSenior);
      }
      if (userAge > effectiveMax) {
        failReasons.push(`年龄超限：上限${effectiveMax}周岁（你当前约${userAge}周岁）`);
      } else {
        passReasons.push(`年龄符合（上限${effectiveMax}周岁）`);
      }
    }

    // 1.3 应届/往届
    if (profile.gradStatus && req.freshGradOnly) {
      if (profile.gradStatus === 'experienced') {
        failReasons.push(`身份不符：${req.gradText || '仅限应届毕业生'}`);
      } else if (profile.gradStatus === 'fresh_grace') {
        uncertainReasons.push(`公告${req.gradText || '限应届毕业生'}，你在择业期内建议核对是否视同应届`);
      } else {
        // 如果公告限定了具体届别且用户填了毕业年份，做核对
        if (profile.gradYear && req.freshGradYears.length > 0 && !req.freshGradYears.includes(profile.gradYear)) {
          uncertainReasons.push(
            `公告提及${req.freshGradYears.join('/')}届，你填写为${profile.gradYear}届，请确认届别`
          );
        } else {
          passReasons.push('应届毕业生身份符合');
        }
      }
    }

    // 1.4 政治面貌
    if (profile.politicalStatus && req.politicalRequired === 'cpc') {
      if (profile.politicalStatus !== 'cpc') {
        failReasons.push('政治面貌不符：公告明确要求中共党员（含预备）');
      } else {
        passReasons.push('中共党员身份符合');
      }
    }

    // 1.5 工作年限（若公告已拆出岗位明细表，则留给每个细分岗位逐行判断，防止单个高管岗卡死全部初级岗）
    if (
      positions.length === 0 &&
      profile.workYears !== null &&
      profile.workYears !== undefined &&
      req.minWorkYears
    ) {
      if (profile.workYears < req.minWorkYears) {
        failReasons.push(`工作经验不足：要求${req.minWorkYears}年以上（你填写${profile.workYears}年）`);
      } else {
        passReasons.push(`工作经验符合（需≥${req.minWorkYears}年）`);
      }
    }

    // 1.6 户籍（仅当明确限定且与用户户籍冲突时）
    if (profile.hukouCity?.trim() && req.hukouRequired.length > 0) {
      const userHk = profile.hukouCity.trim().replace(/[市省县区]$/, '');
      const ok = req.hukouRequired.some((h) => {
        const hn = h.replace(/[市省县区]$/, '');
        if (hn === '山东' && userHk !== '省外' && userHk !== '外省') return true;
        return userHk.includes(hn) || hn.includes(userHk);
      });
      if (!ok) {
        failReasons.push(`户籍不符：公告限${req.hukouRequired.join('/')}户籍`);
      } else {
        passReasons.push(`户籍符合（${req.hukouRequired.join('/')}）`);
      }
    }

    // 1.7 性别
    if (profile.gender && req.genderRequired && profile.gender !== req.genderRequired) {
      failReasons.push(`性别不符：公告仅限${req.genderRequired === 'male' ? '男性' : '女性'}`);
    }

    // 1.8 证书（仅在用户填写了证书清单且公告全篇强制要求时判定）
    if (req.certsRequired.length > 0 && positions.length === 0) {
      if (profile.certificates && profile.certificates.length > 0) {
        const missing = req.certsRequired.filter((c) => !userHasCert(profile.certificates, c));
        if (missing.length > 0) {
          failReasons.push(`证书不符：公告要求${missing.join('、')}`);
        } else {
          passReasons.push(`证书符合（${req.certsRequired.join('、')}）`);
        }
      } else {
        uncertainReasons.push(`公告要求${req.certsRequired.join('、')}，请核对是否具备`);
      }
    }
  }

  // 如果公告级通用硬性条件已经明确卡死，直接返回 mismatch（同时仍把岗位表解析数保留）
  if (failReasons.length > 0) {
    return {
      fitLevel: 'mismatch',
      headline: failReasons[0].split('（')[0],
      passReasons,
      uncertainReasons,
      failReasons,
      matchedPositionCount: 0,
      maybePositionCount: 0,
      totalPositionCount: positions.length,
      positionResults: [],
    };
  }

  // 2. 若已解析出岗位明细表（网页表格或 Excel/Word/PDF 附件），逐行核对！
  if (positions.length > 0) {
    const positionResults = positions.map((pos) =>
      evaluateSinglePosition(pos, profile, expandedMajors, userAge, announcement.city)
    );
    const matched = positionResults.filter((r) => r.fit === 'match');
    const maybe = positionResults.filter((r) => r.fit === 'maybe');

    // 按匹配度排序：match 在前，maybe 其次，mismatch 在后
    const order = { match: 0, maybe: 1, mismatch: 2 };
    positionResults.sort((a, b) => order[a.fit] - order[b.fit]);

    if (matched.length > 0) {
      const sampleNames = matched
        .slice(0, 2)
        .map((r) => r.position.postName || r.position.unit)
        .filter(Boolean)
        .join('、');
      passReasons.unshift(
        `岗位表共 ${positions.length} 个岗位，已匹配 ${matched.length} 个${sampleNames ? `（如：${sampleNames}）` : ''}`
      );
      return {
        fitLevel: 'match',
        headline: `匹配 ${matched.length}/${positions.length} 个岗位`,
        passReasons,
        uncertainReasons,
        failReasons: [],
        matchedPositionCount: matched.length,
        maybePositionCount: maybe.length,
        totalPositionCount: positions.length,
        positionResults,
      };
    }

    if (maybe.length > 0) {
      uncertainReasons.unshift(
        `岗位表共 ${positions.length} 个岗位，其中 ${maybe.length} 个未发现硬伤，建议展开核对`
      );
      return {
        fitLevel: 'maybe',
        headline: `${maybe.length} 个岗位待核对`,
        passReasons,
        uncertainReasons,
        failReasons: [],
        matchedPositionCount: 0,
        maybePositionCount: maybe.length,
        totalPositionCount: positions.length,
        positionResults,
      };
    }

    // 全部岗位行均被淘汰 -> 汇总最常见卡点原因
    const reasonCounts = new Map<string, number>();
    for (const r of positionResults) {
      const topReason = r.failReasons[0] || '条件不符';
      const bucket = topReason.startsWith('专业不符')
        ? '岗位表内无匹配专业'
        : topReason.startsWith('职称不符')
        ? '岗位表职称要求不符'
        : topReason.startsWith('学历')
        ? '岗位表学历门槛不符'
        : topReason;
      reasonCounts.set(bucket, (reasonCounts.get(bucket) || 0) + 1);
    }
    const topCause = [...reasonCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '表内无匹配岗位';
    const failSummary = `已核对岗位表全部 ${positions.length} 个岗位，无符合项（主要原因：${topCause}）`;
    return {
      fitLevel: 'mismatch',
      headline: topCause,
      passReasons,
      uncertainReasons: [],
      failReasons: [failSummary],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  // 3. 暂无岗位表明细行时：依据正文专业、附件状态做兜底判断（宁标 maybe 绝不误杀！）
  const hasPosAttachment = attachments.some((a) => a.isPositionTable);
  const pendingAttachment = attachments.some((a) => a.isPositionTable && a.parseStatus === 'pending');
  const unsupportedAttachment = attachments.some(
    (a) => a.isPositionTable && (a.parseStatus === 'unsupported' || a.parseStatus === 'failed')
  );

  if (req && profile.majors?.length) {
    if (req.unlimitedMajor) {
      passReasons.push('正文注明不限专业');
    } else if (req.majorsMentioned.length > 0 && !hasPosAttachment) {
      const mRes = matchMajorRequirement(req.majorsMentioned.join('、'), expandedMajors, false);
      if (mRes.status === 'match') {
        passReasons.push(mRes.reason);
      } else if (mRes.status === 'mismatch') {
        failReasons.push(`正文提及专业不符（${mRes.reason}）`);
        return {
          fitLevel: 'mismatch',
          headline: `专业不符：${req.majorsMentioned.slice(0, 2).join('/')}`,
          passReasons,
          uncertainReasons: [],
          failReasons,
          matchedPositionCount: 0,
          maybePositionCount: 0,
          totalPositionCount: 0,
          positionResults: [],
        };
      } else {
        uncertainReasons.push(mRes.reason);
      }
    } else if (pendingAttachment) {
      uncertainReasons.push('正在后台自动拆解岗位表附件，稍后自动更新专业匹配结果');
    } else if (unsupportedAttachment) {
      uncertainReasons.push('附件为扫描件或旧格式文档，请打开右侧附件直接查看专业要求');
    } else {
      uncertainReasons.push('正文未列出具体专业，请点原文核对岗位要求');
    }
  } else if (!req) {
    uncertainReasons.push('旧版已抓公告尚未提取门槛，点顶部「补全岗位门槛」即可自动解析');
  }

  if (uncertainReasons.length === 0 && passReasons.length > 0) {
    return {
      fitLevel: 'match',
      headline: '公告门槛全部符合',
      passReasons,
      uncertainReasons: [],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      totalPositionCount: 0,
      positionResults: [],
    };
  }

  const headline = pendingAttachment
    ? '通用门槛符合 · 拆表中'
    : unsupportedAttachment
    ? '通用门槛符合 · 需看原附件'
    : passReasons.length > 0
    ? '通用门槛符合 · 待核专业'
    : '条件未明 · 需点原文核对';

  return {
    fitLevel: 'maybe',
    headline,
    passReasons,
    uncertainReasons,
    failReasons: [],
    matchedPositionCount: 0,
    maybePositionCount: 0,
    totalPositionCount: 0,
    positionResults: [],
  };
}
