import {
  Announcement,
  CandidateProfile,
  DisplayTier,
  EducationLevel,
  MajorMatchKind,
  MatchEvaluation,
  PositionMatchResult,
  PositionRow,
  ProfessionalTitleLevel,
  TableCoverage,
} from './types';
import {
  expandUserMajors,
  ExpandedMajorProfile,
  matchMajorRequirement,
} from './major-taxonomy';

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

/**
 * 折叠 PDF/Excel 单元格换行造成的中文词内空白（如“博士 研究生”“博士研 究生”“硕士研究 生以上”）
 */
export function collapseCjkSpaces(s: string): string {
  let out = s || '';
  let prev = '';
  while (out !== prev) {
    prev = out;
    out = out.replace(/([\u4e00-\u9fa5])\s+([\u4e00-\u9fa5])/g, '$1$2');
  }
  return out;
}

/**
 * 识别误拆入岗位表的脏行（重复表头行、跨列公司简介横幅、报名登记表/介绍信字段行、模板占位行、企业地址行）
 */
export function isGarbagePositionRow(pos: PositionRow): boolean {
  const unit = collapseCjkSpaces((pos.unit || '').trim());
  const post = collapseCjkSpaces((pos.postName || '').trim());
  const edu = collapseCjkSpaces((pos.education || '').trim());
  const major = collapseCjkSpaces((pos.major || '').trim());
  const other = collapseCjkSpaces((pos.other || '').trim());

  // 1. 重复表头行（如 单位名称 | 岗位类别 | 学历 | 招聘专业名称）
  if (/^(?:学历|学历要求|学历及学位|学历学位|文化程度)$/.test(edu)) return true;
  if (
    /^(?:岗位类别|岗位名称|招聘岗位|岗位及代码|职位名称)$/.test(post) &&
    (/^(?:单位名称|招聘单位|用人单位|主管部门|部门)$/.test(unit) ||
      /^(?:专业|专业要求|专业名称|招聘专业名称|所需专业|学科专业)$/.test(major))
  ) {
    return true;
  }

  // 2. 报名登记表 / 同意应聘介绍信 / 个人简历表单碎片行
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

  // 3. 跨整行合并的公司简介/分组横幅被复制到多列（如 泰山医养健康集团）
  if (
    edu.length >= 45 &&
    !/(?:大专|专科|高职|本科|学士|硕士|博士|研究生|高中|中专|技校|不限|无要求)/.test(edu) &&
    ((unit.length >= 16 && edu.startsWith(unit.slice(0, 16))) ||
      /(?:成立于\d{4}年|注册资本|全资子公司|公司立足|致力于打造)/.test(edu))
  ) {
    return true;
  }

  // 4. 模板示例占位行（如 xxxx / 毕业证上的专业名称）
  if (/^x{3,}$/i.test(post) || /^x{3,}(?:\s+x{3,})*$/i.test(major)) return true;
  if (/毕业证上的专业名称|格式[：:]\s*X{3,}/i.test(`${major} ${other}`)) return true;

  // 5. 企业地址 / 联系方式说明行 / 准考证号 / 核减行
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
      profile.birthYearMonth ||
      profile.gradStatus ||
      profile.politicalStatus ||
      profile.workYears !== null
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
 * 从某一行岗位表的“学历要求”单元格识别最低学历要求（防误杀：折叠中文断行空格、剥离年龄/安家费/岗位职责教学条款与机构名，支持学历或职称双向替代）
 */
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

  // 逐句剥离纯年龄放宽/安家费/优先条款；若非学历专列，同时剥离“承担本科和研究生教学”“本科阶段需为XX专业”等非门槛描述
  const clauses = cleanedRaw
    .split(/[。；;\n]/)
    .map((rawClause) => {
      let c = rawClause.trim();
      if (!c) return '';
      // 剥离“博士优先”“研究生学历优先”等加分项，避免抬高硬门槛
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
        // 非学历列必须出现明确学历/学位门槛信号，避免正文职责或单位简介里孤立词汇误触发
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

  // 关键修复：“博士研究生”“博士 研究生”“研究生学历，博士学位”均仅含博士不含硕士，绝不能误判为 master！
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

  const requireFullTime = /全日制|普通高校统招|统招/.test(s) && !/非全日制|不限全日制/.test(s);
  const requireDegree = /(相应学位|对应学位|学士及以上学位|硕士及以上学位|博士学位|学历及学位|学历学位)/.test(s);

  return {
    minEdu,
    requireFullTime,
    requireDegree,
    orTitle,
    explicitUnlimited: false,
    belowCollege,
  };
}

/**
 * 结合岗位行全部字段（postName + education + other）精准识别该行真实最低学历：
 * - 修复 `博士 研究生`/`博士研 究生` 空格拆词误判硕士
 * - 修复 `学历="研究生"` + `学位="博士"`（位于 other 开头，即使后文含“本科阶段需为...”）漏判博士
 * - 严格隔离 `other` 中的教学职责（如“承担本科和研究生专业课教学”），绝不污染无学历列的高校教师表！
 */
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
  const fromEdu = detectMinEducationFromText(eduInput, true);
  const fromOther = detectMinEducationFromText(pos.other || '', false);
  const postClean = collapseCjkSpaces(stripInstAndAdminNoise(pos.postName || ''));
  const otherClean = collapseCjkSpaces(stripInstAndAdminNoise(pos.other || '')).trim();
  const firstOtherSeg = (otherClean.split(/[；;。\n]/)[0] || '').trim();

  // 解析旧版缓存中附着在 other 首段的独立“学位”列（如 “博士；1.具有...” / “硕士及以上；...”）
  const leadingDegreeDoctor =
    /^(?:博士(?:学位|研究生|及以上|以上)?)$/.test(firstOtherSeg) ||
    /(?:^|[；;。\s])(?:具有|取得|须具有)?博士学位(?=[；;。\s,，]|$)/.test(otherClean);
  const leadingDegreeMaster = /^(?:硕士(?:学位|研究生|及以上|以上)?)$/.test(firstOtherSeg);
  const leadingDegreeBachelor = /^(?:学士(?:学位|及以上|以上)?)$/.test(firstOtherSeg);

  let minEdu = fromEdu.minEdu;
  if (!minEdu && !fromEdu.explicitUnlimited && !fromEdu.belowCollege) {
    if (leadingDegreeDoctor) minEdu = 'doctor';
    else if (leadingDegreeMaster) minEdu = 'master';
    else if (leadingDegreeBachelor) minEdu = 'bachelor';
    else minEdu = fromOther.minEdu;
  }

  const requireFullTime = fromEdu.requireFullTime || fromOther.requireFullTime;
  const requireDegree = fromEdu.requireDegree || fromOther.requireDegree || leadingDegreeDoctor || leadingDegreeMaster || leadingDegreeBachelor;
  const orTitle = fromEdu.orTitle || fromOther.orTitle;

  // 关键修复：当学历列只写宽泛的“研究生/研究生及以上/研究生学历”（或为空），但学位列/岗位名明写博士时，锁定为 doctor！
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

/**
 * 从岗位表某行文本（岗位等级 / 职称列 / 其他条件）提取最低职称要求：
 * - 精准修复：专技13/12/11级与专技十一/十二/十三级归初级，正高级职称不再误判副高，教授助理不再误判正高！
 * - 支持双向替代条款（博士或副高 / 硕士或中级）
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

  // 剥离“优先”“年龄放宽至XX岁”“不要求职称”等非硬性门槛子句
  const clauses = raw
    .split(/[。；;\n]/)
    .map((c) => c.trim())
    .filter((c) => c && !/(?:优先|放宽至|安家费|补贴|津贴|免笔试|不要求.*职称|无需.*职称)/.test(c));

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

  // 先剥离易造成子串误判的干扰词（初级中学/高级中学/教授助理/助理教授/专技11~13入门初级）
  const cleaned = s
    .replace(/(初级中学|高级中学|中小学|高级技工|高中教师|初中教师|初级会计|中级会计)/g, '')
    .replace(/(教授助理|助理教授|科研助理|教学助理|院长助理|校长助理|博士后管理办公室)/g, '')
    // 专技11/12/13级、专技十一/十二/十三级属于事业单位入门级初级岗位（无职称应届生也可报）
    .replace(/专技(?:1[123]|十一|十二|十三)(?:级|岗)?/g, '入门初级岗');

  const levels: ProfessionalTitleLevel[] = [];

  if (/(?:具有|具备|须有|需有|持有|取得)[^。；;]{0,8}初级(?:专业技术)?(?:职称|资格|职务)/.test(cleaned)) {
    levels.push('junior');
  }

  // 中级：严格数字边界，防止 专技10/11/12/13 与 专技十三 串台
  if (
    (fromTitleColumn && /(?:^|[\s、,，/])(?:中级|中级岗|中级岗位|专业技术中级|专技(?:[89]|10)(?!\d)|专技[八九十](?![一二三]))/.test(cleaned)) ||
    /(?:中级(?:及以上)?(?:专业技术)?(?:职称|职务|资格)|讲师及以上|主治医师|主管护师|中级工程师|专技(?:[89]|10)(?:级|岗)(?!\d)|专技[八九十](?:级|岗)(?![一二三]))/.test(
      cleaned
    )
  ) {
    levels.push('intermediate');
  }

  // 先识别正高，再剥离正高子串识别副高（彻底修复“正高级职称”被“高级职称”误匹配为副高，覆盖全系列国标高评职称！）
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

  // 剥离“正高...”后再匹配副高/高级职称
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

  // 同一格若出现多档（如“中级及以上”“副高/正高”），取最低档防止误杀
  let minTitle: ProfessionalTitleLevel = levels[0];
  for (const lv of levels) {
    if (TITLE_RANK[lv] < TITLE_RANK[minTitle]) minTitle = lv;
  }

  return { minTitle, orEducation };
}

/**
 * 双向核验学历门槛（兼容“博士学位或副高级职称”——本科+副高也可通过！）
 */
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

/**
 * 双向核验职称门槛（兼容“博士或副高”替代条件）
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
 * 从文本解析某岗位的年龄上限（严格隔离本科/硕士/博士/高级职称分支，修复“本科35岁、博士40岁”漏给本科40岁！）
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

  const mDoc = s.match(/博士[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mDoc) doctorMax = Number(mDoc[1]);
  const mMas = s.match(/(?:硕士|研究生)[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mMas) masterMax = Number(mMas[1]);
  const mSen = s.match(/正高(?:级)?[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mSen) seniorMax = Number(mSen[1]);
  const mAssoc = s.match(/(?:副高(?:级)?|高级职称)[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
  if (mAssoc) assocSeniorMax = Number(mAssoc[1]);

  // 逐句提取通用上限，严格避开仅属于博士/硕士/高级职称的放宽子句
  const capMatches = [
    ...s.matchAll(/(?:年龄(?:在|为)?|不超过|≤|<=)?(\d{2})\s*周?岁(?:及以下|以下|以内)/g),
    ...s.matchAll(/不超过\s*(\d{2})\s*周?岁/g),
    ...s.matchAll(/[≤<=]\s*(\d{2})\s*周?岁?/g),
  ];
  for (const m of capMatches) {
    const n = Number(m[1]);
    if (n < 22 || n > 58) continue;
    const idx = m.index ?? 0;
    const clauseBreak = Math.max(
      s.lastIndexOf('，', idx),
      s.lastIndexOf(',', idx),
      s.lastIndexOf('；', idx),
      s.lastIndexOf(';', idx),
      s.lastIndexOf('。', idx),
      s.lastIndexOf('\n', idx)
    );
    const prefix = s.slice(Math.max(clauseBreak + 1, idx - 22), idx);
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
  if (userEdu === 'doctor' && doctorMax) limit = Math.max(limit || 0, doctorMax);
  else if (userEdu === 'master' && masterMax) limit = Math.max(limit || 0, masterMax);
  if (userTitle === 'senior' && seniorMax) limit = Math.max(limit || 0, seniorMax);
  if ((userTitle === 'associate_senior' || userTitle === 'senior') && assocSeniorMax) {
    limit = Math.max(limit || 0, assocSeniorMax);
  }
  return limit;
}

export interface ParsedCertRequirements {
  requiredNow: string[];
  oneOfGroups: string[][];
}

/**
 * 精准提取报考前强制必持证书（彻底剔除“优先”“不要求”“入职后一年内取得”等非硬性门槛，支持 A或B 二选一）
 */
export function detectRequiredCertsDetailed(text: string): ParsedCertRequirements {
  const raw = text || '';
  const requiredSet = new Set<string>();
  const oneOfGroups: string[][] = [];

  const certMatchers: [string, RegExp][] = [
    ['教师资格证', /(?:具备|具有|持有|取得|须有|需有|提供)[^，。；;\n]{0,14}教师资格证|教师资格证(?:书)?(?:要求)?[：:]/],
    ['执业医师证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}(?:执业)?医师(?:资格)?证|执业医师证/],
    ['护士执业证', /(?:具备|具有|持有|取得|须有|需有)[^，。；;\n]{0,14}护士(?:执业|资格)证/],
    ['法律职业资格证', /(?:通过|取得|持有|具备|具有)[^，。；;\n]{0,14}(?:国家)?(?:法律职业资格|司法考试)/],
    ['CET-6', /(?:英语六级|大学英语六级|CET-?6)/i],
    ['CET-4', /(?:英语四级|大学英语四级|CET-?4)/i],
    ['初级会计证', /(?:具备|具有|持有|取得)[^，。；;\n]{0,12}初级会计/],
    ['中级会计证', /(?:具备|具有|持有|取得)[^，。；;\n]{0,12}中级会计/],
    ['注册会计师(CPA)', /(?:具备|具有|持有|取得|通过)[^，。；;\n]{0,12}(?:注册会计师|CPA)/i],
    ['一级建造师', /(?:具备|具有|持有|取得)[^，。；;\n]{0,12}一级建造师/],
  ];

  // 按句切分逐句校验，彻底隔离“不要求”“优先”“入职后取得”
  const clauses = raw.split(/[。；;\n]/);
  for (const rawClause of clauses) {
    const c = rawClause.trim();
    if (!c) continue;
    // 剔除明确否定、加分优先、或入职后宽限期考取条款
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

/** 兼容旧导出：返回强制必持证书列表（不含优先/否定/入职后取得） */
export function detectRequiredCerts(text: string): string[] {
  const det = detectRequiredCertsDetailed(text);
  const all = new Set(det.requiredNow);
  for (const grp of det.oneOfGroups) {
    for (const item of grp) all.add(item);
  }
  return [...all];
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
 * 判断某项国家强准入证书与用户专业是否明显跨行（如工商管理 vs 执业医师证/护士证/一建）
 */
function isCertDisciplineRelated(cert: string, expanded: ExpandedMajorProfile): boolean {
  const allText = [...expanded.rawMajors, ...expanded.categoryTerms, ...expanded.disciplineTerms].join(' ');
  if (!allText) return true;
  if (cert === '执业医师证') return /(医学|临床|口腔|中医|中西医|预防|麻醉|儿科|精神)/.test(allText);
  if (cert === '护士执业证') return /(护理|助产|医学)/.test(allText);
  if (cert === '法律职业资格证') return /(法学|法律|司法|纪检)/.test(allText);
  if (cert === '教师资格证') return /(教育|师范|中文|汉语言|数学|英语|物理|化学|生物|历史|地理|思政|音乐|体育|美术|心理)/.test(allText);
  if (cert === '一级建造师') return /(土木|建筑|工程管理|工程造价|水利|交通|测绘|安全工程|工学)/.test(allText);
  if (cert === '注册会计师(CPA)' || cert.includes('会计')) return /(会计|审计|财务|财会|金融|经济|财政|税务|工商管理)/.test(allText);
  return true;
}

/**
 * 精准提取岗位/正文中的工作经验年限要求（覆盖阿拉伯数字、中文数字及销售/财务/管理/相关经验多变体）
 */
export function detectRequiredWorkYears(text: string): number | null {
  const s = (text || '').trim();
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

// ==================== 正交多维层级/场景适配评估（绝不与硬资格混为一谈） ====================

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
 * 当专业列缺失时，检查岗位名是否明显属于跨行业硬专业技术岗（如临床医师、麻醉、站场工程师）
 */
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

  // 1. 特种封闭定向身份（公费师范/退役运动员/随军家属/在编遴选等）
  if (specialAudience.length > 0) {
    reasons.push(`限特定前置身份：${specialAudience.join('、')}`);
  }

  // 2. 高层领导 / 顶尖学术带头人（对非博士、非副高/正高用户标低相关）
  if (EXECUTIVE_SENIOR_ROLE_RE.test(cleanedRole)) {
    if (profile.education !== 'doctor' && !isHighTitle) {
      reasons.push('职级偏高：属高层领导、院长/校长或学术带头人岗位');
    }
  } else if (MID_MANAGEMENT_ROLE_RE.test(cleanedRole)) {
    // 中层管理岗：对未填多年经验的应届/择业期用户标低相关
    if ((isFreshLike && !hasSeniorExp) || (profile.workYears !== null && profile.workYears < 2)) {
      reasons.push('职级偏高：属中层管理/负责人岗位，通常需多年带队与行业经验');
    }
  }

  // 3. 应届/择业期未填工龄，但岗位明确要求 >=2 年经验（温和移入低相关并告知填工龄可放行）
  if (reqWorkYears !== null && reqWorkYears >= 2 && profile.workYears === null && isFreshLike) {
    reasons.push(`要求 ${reqWorkYears} 年以上经验（应届/择业期默认未填工龄；若有读研前工作经历可在「我的」填写放行）`);
  }

  // 4. 一线体力/安保/后勤/操作岗 & 明确劳务派遣/编外临聘（仅针对本科/硕士/博士，绝不挡大专用户）
  if (isBachelorOrAbove) {
    const cleanedForDispatch = fullText
      .replace(/(?:非|不是|不属于|无|绝非|并非)(?:劳务派遣|第三方派遣|编外|临聘)/g, '')
      .replace(/劳务派遣人员(?:报考|应聘|报名)[^。；;\n]{0,20}/g, '');
    const isFormalSkillPost = /(?:事业编制|纳入编制|正式编制)/.test(fullText) && /(?:技师|技能岗|实验员)/.test(cleanedRole);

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

  // 5. 跨行业硬专业岗位名防穿透（仅在专业列空白/未知时生效）
  if (majorMatchKind === 'unknown') {
    const crossHint = checkCrossDomainHardSpecialty(cleanedRole, expandedMajors);
    if (crossHint) reasons.push(crossHint);
  }

  return reasons;
}

/**
 * 针对岗位表中的单个细分岗位行，对照个人条件给出正交多维评估（资格、层级适配与相关性排序分）
 */
export function evaluateSinglePosition(
  pos: PositionRow,
  profile: CandidateProfile,
  expandedMajors: ExpandedMajorProfile,
  userAge: number | null,
  announcementCity: string,
  announcementMeta?: {
    primaryCategory?: Announcement['primaryCategory'];
    announcementTitle?: string;
    specialAudience?: string[];
    fallbackMinEdu?: EducationLevel | null;
    fallbackEduOrTitle?: ProfessionalTitleLevel | null;
    fallbackMaxAge?: number | null;
    fallbackFreshGradOnly?: boolean;
    fallbackPoliticalCpc?: boolean;
  }
): PositionMatchResult {
  const passReasons: string[] = [];
  const uncertainReasons: string[] = [];
  const failReasons: string[] = [];
  const combined = `${pos.unit} ${pos.postName} ${pos.education} ${pos.professionalTitle || ''} ${pos.major} ${pos.age} ${pos.gradStatus} ${pos.political} ${pos.workExp} ${pos.other} ${pos.rawText}`;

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

  // 2. 学历（含空格拆词修复、学位列穿透、职责剥离、行级缺省回退公告级最低学历；真正未标明学历时绝不谎称“精准对口”）
  const eduRes = detectPositionEducation(pos);
  const useFallbackEdu =
    eduRes.minEdu === null && !eduRes.explicitUnlimited && !eduRes.belowCollege;
  const effectiveMinEdu =
    eduRes.minEdu ?? (useFallbackEdu ? announcementMeta?.fallbackMinEdu ?? null : null);
  const effectiveEduOrTitle =
    eduRes.orTitle ?? (useFallbackEdu ? announcementMeta?.fallbackEduOrTitle ?? null : null);
  if (profile.education) {
    if (effectiveMinEdu) {
      const chk = checkEducationSatisfied(
        profile.education,
        profile.professionalTitle,
        effectiveMinEdu,
        effectiveEduOrTitle
      );
      if (chk.ok) passReasons.push(chk.reason);
      else failReasons.push(`学历不符（${chk.reason}）`);
    } else if (eduRes.explicitUnlimited) {
      passReasons.push('学历不限');
    } else if (eduRes.belowCollege) {
      passReasons.push('学历符合（要求中专/高中及以下）');
    } else {
      uncertainReasons.push('未标明学历要求，请核对原文或岗位表');
    }
    if (eduRes.requireFullTime && !profile.fullTime) {
      failReasons.push('要求全日制学历');
    }
    if (eduRes.requireDegree && !profile.hasDegree) {
      failReasons.push('要求取得相应学位证');
    }
  }

  // 2.5 个人职称（双向替代 + 修复专技13级/正高/教授助理正则漏洞；未填个人职称时，正高/副高岗归入待核防误推）
  const fromTitleCol = Boolean(pos.professionalTitle && pos.professionalTitle.trim());
  const tRes = fromTitleCol
    ? detectMinTitleFromText(`${pos.professionalTitle} ${pos.other}`, true)
    : detectMinTitleFromText(`${pos.postName} ${pos.education} ${pos.other} ${!pos.other ? pos.rawText : ''}`, false);
  if (tRes.minTitle) {
    if (profile.professionalTitle) {
      const chk = checkTitleSatisfied(
        profile.professionalTitle,
        profile.education,
        tRes.minTitle,
        tRes.orEducation
      );
      if (chk.ok) passReasons.push(chk.reason);
      else failReasons.push(`职称不符（${chk.reason}）`);
    } else if (
      (tRes.minTitle === 'senior' || tRes.minTitle === 'associate_senior') &&
      !(tRes.orEducation && profile.education && EDU_RANK[profile.education] >= EDU_RANK[tRes.orEducation])
    ) {
      uncertainReasons.push(`岗位要求${TITLE_LABEL[tRes.minTitle]}及以上（尚未在「我的」填写个人职称）`);
    }
  }

  // 3. 专业（严格有向匹配、学历分支选择、括号排除、空单元格绝不判绿！兼顾旧表打包在 rawText 内的“2.专业：...”结构化子段）
  let majorInput = pos.major || '';
  if (!majorInput && pos.rawText) {
    const mMajor = pos.rawText.match(/(?:^|\s|\d[.、])专业(?:要求)?[：:]([^；;\n。]{2,150})/);
    if (mMajor) majorInput = mMajor[1].trim();
  }
  let majorMatchKind: MajorMatchKind = 'unknown';
  if (profile.majors?.length) {
    const mRes = matchMajorRequirement(
      majorInput,
      expandedMajors,
      true,
      profile.education,
      pos.majorByEducation
    );
    majorMatchKind = mRes.kind;
    if (mRes.status === 'match') {
      passReasons.push(mRes.reason);
    } else if (mRes.status === 'mismatch') {
      failReasons.push(`专业不符（${mRes.reason}）`);
    } else {
      uncertainReasons.push(mRes.reason);
    }
  }

  // 4. 年龄（行级优先；行内未写且非“年龄不限”时继承公告级年龄上限）
  if (userAge !== null) {
    const ageTextForRow = `${pos.age} ${pos.other} ${!pos.age && !pos.other ? pos.rawText : ''}`;
    let ageLimit = detectAgeLimitForUser(
      ageTextForRow,
      profile.education,
      profile.professionalTitle
    );
    if (ageLimit === null && !/年龄不限|不限年龄/.test(ageTextForRow) && announcementMeta?.fallbackMaxAge) {
      ageLimit = announcementMeta.fallbackMaxAge;
    }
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
    } else if (
      announcementMeta?.fallbackFreshGradOnly &&
      profile.gradStatus === 'experienced' &&
      !/(往届|社会人员|不限|工作经[历验])/.test(combined)
    ) {
      failReasons.push('公告限应届毕业生');
    }
  }

  // 6. 政治面貌（兼容“中共正式党员/预备党员”与打包在 rawText 内的“4.其他：中共正式党员”）
  const polText = `${pos.political} ${pos.other} ${!pos.political && !pos.other ? pos.rawText : ''}`;
  if (profile.politicalStatus) {
    const needCpc =
      /(中共(?:正式|预备)?党员|中国共产党党员)/.test(polText) &&
      !/共青团员|群众|不限|党员优先/.test(polText);
    if (needCpc) {
      if (profile.politicalStatus !== 'cpc') {
        failReasons.push('限中共党员(含预备)');
      } else {
        passReasons.push('党员身份符合');
      }
    } else if (
      announcementMeta?.fallbackPoliticalCpc &&
      profile.politicalStatus !== 'cpc' &&
      !/(共青团员|群众|不限|党员优先)/.test(polText)
    ) {
      failReasons.push('公告限中共党员(含预备)');
    }
  }

  // 7. 工作年限（全面识别中英文数字与行业/销售/财务经验；用户填了明确工龄走硬门槛，应届未填走 low_fit）
  const reqWorkYears = detectRequiredWorkYears(`${pos.workExp} ${pos.other} ${pos.rawText}`);
  if (reqWorkYears !== null && profile.workYears !== null && profile.workYears !== undefined) {
    if (profile.workYears < reqWorkYears) {
      failReasons.push(`需${reqWorkYears}年以上工作经验（你填写${profile.workYears}年）`);
    } else {
      passReasons.push(`工作经验符合(≥${reqWorkYears}年)`);
    }
  }

  // 8. 资格证书（仅校验报考前必持 requiredNow；强跨行国家执业证直接拦截，同专业忘填则温和待核）
  const certDet = detectRequiredCertsDetailed(`${pos.other} ${pos.rawText}`);
  const HARD_LICENSE_SET = new Set([
    '执业医师证',
    '护士执业证',
    '法律职业资格证',
    '教师资格证',
    '一级建造师',
    '注册会计师(CPA)',
  ]);
  for (const rc of certDet.requiredNow) {
    const userCerts = profile.certificates || [];
    if (userHasCert(userCerts, rc)) {
      passReasons.push(`证书符合(${rc})`);
    } else if (HARD_LICENSE_SET.has(rc) && !isCertDisciplineRelated(rc, expandedMajors)) {
      failReasons.push(`需持有${rc}（强行业准入证书）`);
    } else if (userCerts.length > 0 && !HARD_LICENSE_SET.has(rc)) {
      uncertainReasons.push(`岗位要求${rc}，请核对是否持有`);
    } else {
      uncertainReasons.push(`岗位要求${rc}（尚未在个人条件中登记该证书）`);
    }
  }
  for (const grp of certDet.oneOfGroups) {
    const userCerts = profile.certificates || [];
    if (grp.some((rc) => userHasCert(userCerts, rc))) {
      passReasons.push(`证书符合(${grp.join('或')})`);
    } else if (grp.every((rc) => HARD_LICENSE_SET.has(rc) && !isCertDisciplineRelated(rc, expandedMajors))) {
      failReasons.push(`需持有${grp.join('或')}之一`);
    } else {
      uncertainReasons.push(`岗位要求${grp.join('或')}之一，请核对`);
    }
  }

  // 9. 性别
  if (profile.gender) {
    const onlyMale = /(仅限男性|限男性|性别[：:]?男|岗位适合男性)/.test(pos.other);
    const onlyFemale = /(仅限女性|限女性|性别[：:]?女|岗位适合女性)/.test(pos.other);
    if (onlyMale && profile.gender === 'female') failReasons.push('限男性');
    if (onlyFemale && profile.gender === 'male') failReasons.push('限女性');
  }

  // 10. 户籍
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
          expandedMajors,
          majorMatchKind,
          specialAudience: [...new Set(rowSpecialAudience)],
        })
      : [];

  // 12. 证据驱动定档 + 档内相关性排序分
  let displayTier: DisplayTier;
  let fit: PositionMatchResult['fit'];
  let relevanceScore = 0;

  if (failReasons.length > 0) {
    displayTier = 'mismatch';
    fit = 'mismatch';
    relevanceScore = 0;
  } else if (lowFitReasons.length > 0) {
    displayTier = 'low_fit';
    fit = 'mismatch';
    relevanceScore = 10;
  } else if (uncertainReasons.length > 0 || !hasCoreQualificationProfile(profile)) {
    displayTier = 'pending';
    fit = 'maybe';
    relevanceScore = majorMatchKind === 'exact' ? 52 : majorMatchKind === 'category' ? 46 : 34;
  } else if (
    majorMatchKind === 'exact' ||
    majorMatchKind === 'category' ||
    majorMatchKind === 'discipline' ||
    !profile.majors?.length
  ) {
    displayTier = 'precise';
    fit = 'match';
    relevanceScore =
      majorMatchKind === 'exact'
        ? 94
        : majorMatchKind === 'category'
        ? 88
        : majorMatchKind === 'discipline'
        ? 82
        : 80;
  } else {
    // 明确注明“不限专业”的正规岗位
    displayTier = 'qualified';
    fit = 'match';
    relevanceScore = 72;
  }

  // 同档内细腻排序加减分：硕博遇大专门槛或基层专项降权排后，贴合学历加分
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
    majorMatchKind,
    relevanceScore,
    lowFitReasons,
    passReasons,
    uncertainReasons,
    failReasons,
  };
}

function inferAnnouncementCoverage(announcement: Announcement): TableCoverage {
  if (announcement.requirements?.tableCoverage) return announcement.requirements.tableCoverage;
  const posAtts = (announcement.attachments || []).filter((a) => a.isPositionTable);
  const posCount = announcement.positions?.length || 0;
  if (posAtts.length === 0) return posCount > 0 ? 'complete' : 'unknown';
  const hasUnresolved = posAtts.some(
    (a) => a.parseStatus === 'pending' || a.parseStatus === 'failed' || a.parseStatus === 'unsupported'
  );
  if (hasUnresolved) return posCount > 0 ? 'partial' : 'unknown';
  return posCount > 0 ? 'complete' : 'unknown';
}

/**
 * 综合评估一篇公告（公告级 + 岗位表明细行）的资格、层级适配与相关性排序分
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
      relevanceScore: 0,
      majorMatchKind: 'unknown',
      coverage,
      headline: '',
      passReasons: [],
      uncertainReasons: [],
      lowFitReasons: [],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: 0,
      totalPositionCount: announcement.positions?.length || 0,
      positionResults: [],
    };
  }

  const expandedMajors = expandUserMajors(profile.majors || []);
  const userAge = calculateAgeYears(profile.birthYearMonth, now);
  const req = announcement.requirements;
  const rawPositions = announcement.positions || [];
  const positions = rawPositions.filter((p) => !isGarbagePositionRow(p));
  const attachments = announcement.attachments || [];

  const passReasons: string[] = [];
  const uncertainReasons: string[] = [];
  const lowFitReasons: string[] = [];
  const failReasons: string[] = [];

  // 0. 用户自定义排除词（命中标题/单位/摘要直接标红）
  if (profile.excludeKeywords?.length) {
    const probeText = `${announcement.title} ${announcement.organization} ${announcement.summary}`;
    for (const kw of profile.excludeKeywords) {
      const cleanKw = kw.trim();
      if (cleanKw && probeText.includes(cleanKw)) {
        return {
          fitLevel: 'mismatch',
          displayTier: 'mismatch',
          relevanceScore: 0,
          majorMatchKind: 'unknown',
          coverage,
          headline: `已排除：含「${cleanKw}」`,
          passReasons: [],
          uncertainReasons: [],
          lowFitReasons: [],
          failReasons: [`命中你的排除关键词「${cleanKw}」`],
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

  // 0.5 仅填排除词而未填任何个人资格档案时，温和返回待补全，绝不把所有带岗位表的公告判绿
  if (!hasCoreQualificationProfile(profile)) {
    return {
      fitLevel: 'maybe',
      displayTier: 'pending',
      relevanceScore: 30,
      majorMatchKind: 'unknown',
      coverage,
      headline: '建议补全学历/专业开启精准匹配',
      passReasons: [],
      uncertainReasons: ['当前仅设置了排除词，在「我的」补全学历与专业后可自动精准筛选'],
      lowFitReasons: [],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: 0,
      totalPositionCount: positions.length,
      positionResults: [],
    };
  }

  // 识别标题级特种封闭身份 & 标题级博士专场（即使旧公告尚未抓到正文 req，也能即时生效！）
  const titleSpecialAudience = [
    ...(req?.specialAudience || []),
    ...detectSpecialAudienceInline(announcement.title),
  ];
  const uniqueSpecialAudience = [...new Set(titleSpecialAudience)];

  const cleanedTitle = collapseCjkSpaces(stripInstAndAdminNoise(announcement.title));
  const titleHasDoctor =
    /(?:博士研究生|博士后|博士人才|博士人员|博士岗位|博士岗|博士专场|优秀博士|招聘博士|招收博士|博士招聘|高层次人才(?:及|和|与)博士|博士[、,，与和及](?:高层次|高级)|高级人才(?:及|和|与)博士|[（(][^）)]{0,8}博士[）)])/.test(
      cleanedTitle
    );
  const titleOnlyDoctor = titleHasDoctor && !/(硕士|本科|大专|专科|初级)/.test(cleanedTitle);
  const titleDoctorOrSenior = titleHasDoctor && /(高级人才|高级岗位|副高|正高)/.test(cleanedTitle);

  // 1. 仅在【没有解析出有效岗位表明细行】时，才由公告级门槛直接做硬淘汰！
  //    一旦存在有效岗位明细行（positions.length > 0），必须交给逐行评估（彻底杜绝“山东高速22个硕士岗被公告级误杀”）！
  if (positions.length === 0) {
    // 1.1 学历（含标题强博士专场兜底 + 双向替代；标题明写博士专场时优先纠偏旧缓存被单位简介污染的误判）
    const effMinEdu = titleOnlyDoctor
      ? 'doctor'
      : req?.minEducation ?? null;
    const effEduOrTitle =
      req?.educationOrTitle ?? (titleDoctorOrSenior ? 'associate_senior' : null);

    if (profile.education) {
      if (effMinEdu) {
        const chk = checkEducationSatisfied(
          profile.education,
          profile.professionalTitle,
          effMinEdu,
          effEduOrTitle
        );
        if (chk.ok) passReasons.push(chk.reason);
        else failReasons.push(`学历不符：${chk.reason}`);
      } else if (req && !/(?:学历不限|不限学历)/.test((req.rawExcerpts || []).join(' '))) {
        uncertainReasons.push('正文未明确标出最低学历要求，请点原文或附件核对');
      }
    }
    if (req?.requireFullTime && !profile.fullTime) {
      failReasons.push('学历性质不符：公告要求全日制学历');
    }

    // 1.2 个人职称（双向替代；未填个人职称时，正高/副高门槛归入待核防误推）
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
        uncertainReasons.push(`公告要求${TITLE_LABEL[req.minTitle]}及以上（尚未在「我的」填写个人职称）`);
      }
    }

    // 1.3 年龄（考虑硕博及高级职称放宽）
    if (userAge !== null && req?.maxAge) {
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

    // 1.4 应届/往届
    if (profile.gradStatus && req?.freshGradOnly) {
      if (profile.gradStatus === 'experienced') {
        failReasons.push(`身份不符：${req.gradText || '仅限应届毕业生'}`);
      } else if (profile.gradStatus === 'fresh_grace') {
        uncertainReasons.push(`公告${req.gradText || '限应届毕业生'}，你在择业期内建议核对是否视同应届`);
      } else {
        if (profile.gradYear && req.freshGradYears.length > 0 && !req.freshGradYears.includes(profile.gradYear)) {
          uncertainReasons.push(
            `公告提及${req.freshGradYears.join('/')}届，你填写为${profile.gradYear}届，请确认届别`
          );
        } else {
          passReasons.push('应届毕业生身份符合');
        }
      }
    }

    // 1.5 政治面貌
    if (profile.politicalStatus && req?.politicalRequired === 'cpc') {
      if (profile.politicalStatus !== 'cpc') {
        failReasons.push('政治面貌不符：公告明确要求中共党员（含预备）');
      } else {
        passReasons.push('中共党员身份符合');
      }
    }

    // 1.6 工作年限
    const annWorkYears = req?.minWorkYears ?? detectRequiredWorkYears(`${announcement.title} ${announcement.summary}`);
    if (annWorkYears !== null && profile.workYears !== null && profile.workYears !== undefined) {
      if (profile.workYears < annWorkYears) {
        failReasons.push(`工作经验不足：要求${annWorkYears}年以上（你填写${profile.workYears}年）`);
      } else {
        passReasons.push(`工作经验符合（需≥${annWorkYears}年）`);
      }
    }

    // 1.7 户籍与性别
    if (profile.hukouCity?.trim() && req?.hukouRequired.length) {
      const userHk = profile.hukouCity.trim().replace(/[市省县区]$/, '');
      const ok = req.hukouRequired.some((h) => {
        const hn = h.replace(/[市省县区]$/, '');
        if (hn === '山东' && userHk !== '省外' && userHk !== '外省') return true;
        return userHk.includes(hn) || hn.includes(userHk);
      });
      if (!ok) failReasons.push(`户籍不符：公告限${req.hukouRequired.join('/')}户籍`);
      else passReasons.push(`户籍符合（${req.hukouRequired.join('/')}）`);
    }
    if (profile.gender && req?.genderRequired && profile.gender !== req.genderRequired) {
      failReasons.push(`性别不符：公告仅限${req.genderRequired === 'male' ? '男性' : '女性'}`);
    }

    // 1.8 证书（仅检查强准入证书，避免填了四六级却误伤教资）
    if (req?.certsRequired.length) {
      const HARD_LICENSE_SET = new Set([
        '执业医师证',
        '护士执业证',
        '法律职业资格证',
        '教师资格证',
        '一级建造师',
        '注册会计师(CPA)',
      ]);
      const userCerts = profile.certificates || [];
      for (const c of req.certsRequired) {
        if (userHasCert(userCerts, c)) {
          passReasons.push(`证书符合（${c}）`);
        } else if (HARD_LICENSE_SET.has(c) && !isCertDisciplineRelated(c, expandedMajors)) {
          failReasons.push(`证书不符：公告要求${c}`);
        } else {
          uncertainReasons.push(`公告要求${c}，请核对是否具备`);
        }
      }
    }

    if (failReasons.length > 0) {
      return {
        fitLevel: 'mismatch',
        displayTier: 'mismatch',
        relevanceScore: 0,
        majorMatchKind: 'unknown',
        coverage,
        headline: failReasons[0].split('（')[0],
        passReasons,
        uncertainReasons,
        lowFitReasons: [],
        failReasons,
        matchedPositionCount: 0,
        maybePositionCount: 0,
        lowFitPositionCount: 0,
        totalPositionCount: 0,
        positionResults: [],
      };
    }

    // 1.9 无岗位表时的专业核对
    const hasPosAttachment = attachments.some((a) => a.isPositionTable);
    const pendingAttachment = attachments.some((a) => a.isPositionTable && a.parseStatus === 'pending');
    const unsupportedAttachment = attachments.some(
      (a) => a.isPositionTable && (a.parseStatus === 'unsupported' || a.parseStatus === 'failed')
    );

    let majorMatchKind: MajorMatchKind = 'unknown';
    if (req && profile.majors?.length) {
      if (req.unlimitedMajor) {
        majorMatchKind = 'unlimited';
        passReasons.push('正文明确注明不限专业');
      } else if (req.majorsMentioned.length > 0 && !hasPosAttachment) {
        const mRes = matchMajorRequirement(
          req.majorsMentioned.join('、'),
          expandedMajors,
          false,
          profile.education
        );
        majorMatchKind = mRes.kind;
        if (mRes.status === 'match') {
          passReasons.push(mRes.reason);
        } else if (mRes.status === 'mismatch') {
          failReasons.push(`正文提及专业不符（${mRes.reason}）`);
          return {
            fitLevel: 'mismatch',
            displayTier: 'mismatch',
            relevanceScore: 0,
            majorMatchKind: 'conflict',
            coverage,
            headline: `专业不符：${req.majorsMentioned.slice(0, 2).join('/')}`,
            passReasons,
            uncertainReasons: [],
            lowFitReasons: [],
            failReasons,
            matchedPositionCount: 0,
            maybePositionCount: 0,
            lowFitPositionCount: 0,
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
      uncertainReasons.push('尚未提取正文门槛，点「补全岗位门槛」或原文查看');
    }

    // 1.10 无岗位表公告的正交多维层级/场景适配检查（保安、驾驶员、院长、学科带头人、劳务派遣、公费师范/退役运动员、3年经验等！）
    const annLowFits = evaluateLowFitSignals({
      roleText: announcement.title,
      fullText: `${announcement.title} ${announcement.organization} ${announcement.summary} ${(req?.rawExcerpts || []).join(' ')}`,
      primaryCategory: announcement.primaryCategory,
      minEdu: effMinEdu,
      reqWorkYears: annWorkYears,
      profile,
      expandedMajors,
      majorMatchKind,
      specialAudience: uniqueSpecialAudience,
    });
    if (annLowFits.length > 0) {
      return {
        fitLevel: 'mismatch',
        displayTier: 'low_fit',
        relevanceScore: 10,
        majorMatchKind,
        coverage,
        headline: annLowFits[0].split('（')[0],
        passReasons,
        uncertainReasons,
        lowFitReasons: annLowFits,
        failReasons: [],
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
      return {
        fitLevel: 'match',
        displayTier: isPrecise ? 'precise' : 'qualified',
        relevanceScore: Math.max(55, Math.min(100, score)),
        majorMatchKind,
        coverage,
        headline: !profile.majors?.length
          ? '公告基本条件符合'
          : isPrecise
          ? '公告门槛与专业匹配'
          : '正规通岗 · 明确不限专业',
        passReasons,
        uncertainReasons: [],
        lowFitReasons: [],
        failReasons: [],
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
      ? '通用门槛符合 · 待核专业'
      : '条件未明 · 需点原文核对';

    return {
      fitLevel: 'maybe',
      displayTier: 'pending',
      relevanceScore: passReasons.length > 0 ? 42 : 28,
      majorMatchKind,
      coverage,
      headline,
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: 0,
      totalPositionCount: 0,
      positionResults: [],
    };
  }

  // 2. 存在有效岗位表明细行：逐行正交评估（绝不被公告级误杀！）
  //    仅对单行自身未写明学历（且非不限/中专高中）的行，按需继承公告级最低学历，彻底修复“某一行职责含本科/研究生导致全表140行丢博士门槛”！
  const fallbackMinEdu =
    titleOnlyDoctor && !titleDoctorOrSenior
      ? 'doctor'
      : req?.minEducation ?? (titleOnlyDoctor ? 'doctor' : null);
  const fallbackEduOrTitle =
    req?.educationOrTitle ?? (titleDoctorOrSenior ? 'associate_senior' : null);
  let fallbackMaxAge: number | null = req?.maxAge ?? null;
  if (fallbackMaxAge !== null) {
    if (profile.education === 'doctor' && req?.maxAgeDoctor) {
      fallbackMaxAge = Math.max(fallbackMaxAge, req.maxAgeDoctor);
    } else if (profile.education === 'master' && req?.maxAgeMaster) {
      fallbackMaxAge = Math.max(fallbackMaxAge, req.maxAgeMaster);
    }
    if (profile.professionalTitle === 'senior' && req?.maxAgeSenior) {
      fallbackMaxAge = Math.max(fallbackMaxAge, req.maxAgeSenior);
    }
    if (
      (profile.professionalTitle === 'associate_senior' || profile.professionalTitle === 'senior') &&
      req?.maxAgeAssociateSenior
    ) {
      fallbackMaxAge = Math.max(fallbackMaxAge, req.maxAgeAssociateSenior);
    }
  }

  const positionResults = positions.map((pos) =>
    evaluateSinglePosition(pos, profile, expandedMajors, userAge, announcement.city, {
      primaryCategory: announcement.primaryCategory,
      announcementTitle: announcement.title,
      specialAudience: uniqueSpecialAudience,
      fallbackMinEdu,
      fallbackEduOrTitle,
      fallbackMaxAge,
      fallbackFreshGradOnly: Boolean(req?.freshGradOnly),
      fallbackPoliticalCpc: req?.politicalRequired === 'cpc',
    })
  );

  // 按档位 + 同档相关性分数排序：precise > qualified > pending > low_fit > mismatch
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
    return (b.relevanceScore || 0) - (a.relevanceScore || 0);
  });

  const preciseRows = positionResults.filter((r) => r.displayTier === 'precise');
  const qualifiedRows = positionResults.filter((r) => r.displayTier === 'qualified');
  const pendingRows = positionResults.filter((r) => r.displayTier === 'pending');
  const lowFitRows = positionResults.filter((r) => r.displayTier === 'low_fit');
  const matchedRows = [...preciseRows, ...qualifiedRows];

  if (matchedRows.length > 0) {
    const topRow = matchedRows[0];
    const displayTier: DisplayTier = preciseRows.length > 0 ? 'precise' : 'qualified';
    const sampleNames = matchedRows
      .slice(0, 2)
      .map((r) => r.position.postName || r.position.unit)
      .filter(Boolean)
      .join('、');
    passReasons.unshift(
      `岗位表共 ${positions.length} 个岗位，已匹配 ${matchedRows.length} 个${sampleNames ? `（如：${sampleNames}）` : ''}`
    );
    // 公告排序分以最佳岗位为主，匹配数量只给封顶 +6 小幅加成（防 30 个低质行压过 1 个精准好岗）
    const countBonus = Math.min(6, Math.floor(Math.log2(matchedRows.length + 1) * 2));
    const score = Math.min(100, (topRow.relevanceScore || 80) + countBonus);

    return {
      fitLevel: 'match',
      displayTier,
      relevanceScore: score,
      majorMatchKind: topRow.majorMatchKind || 'unknown',
      coverage,
      headline: !profile.majors?.length
        ? `条件符合 ${matchedRows.length}/${positions.length} 个岗位`
        : displayTier === 'precise'
        ? `精准匹配 ${preciseRows.length}/${positions.length} 个岗位`
        : `可报通岗 ${matchedRows.length}/${positions.length} 个`,
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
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
      relevanceScore: topPending.relevanceScore || 38,
      majorMatchKind: topPending.majorMatchKind || 'unknown',
      coverage,
      headline: `${pendingRows.length} 个岗位待核对`,
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: pendingRows.length,
      lowFitPositionCount: lowFitRows.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  // 公告标题已明确为特种封闭定向专场（如公费师范/退役运动员），即使尚有未拆附件也直接归入 low_fit，不留在待核！
  if (uniqueSpecialAudience.length > 0) {
    const specialText = `限特定前置身份：${uniqueSpecialAudience.join('、')}`;
    return {
      fitLevel: 'mismatch',
      displayTier: 'low_fit',
      relevanceScore: 10,
      majorMatchKind: 'unknown',
      coverage,
      headline: specialText,
      passReasons,
      uncertainReasons: [],
      lowFitReasons: [specialText],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: positionResults.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  // 拆表覆盖不完整保护：若还有未拆解/失败/扫描件附件，通常不提前硬判红；
  // 但若公告标题或正文门槛已明确为纯博士专场（非“博士或高级”）且用户非博士、已拆行又全部因学历淘汰，直接判红防博士专场滞留待核！
  const isStrictDoctorNotice =
    (titleOnlyDoctor && !titleDoctorOrSenior) ||
    (req?.minEducation === 'doctor' && !req?.educationOrTitle);
  const allFailedOnEduForDoctorNotice =
    isStrictDoctorNotice &&
    Boolean(profile.education) &&
    profile.education !== 'doctor' &&
    positionResults.length > 0 &&
    positionResults.every((r) => r.failReasons.some((f) => f.startsWith('学历')));

  if (coverage === 'partial' && !allFailedOnEduForDoctorNotice) {
    uncertainReasons.push(
      `已拆解的 ${positions.length} 个岗位暂不匹配，但本公告仍有未完全解析的岗位表附件，建议点原文确认`
    );
    return {
      fitLevel: 'maybe',
      displayTier: 'pending',
      relevanceScore: 26,
      majorMatchKind: 'unknown',
      coverage,
      headline: '仍有未拆附件 · 建议点原文确认',
      passReasons,
      uncertainReasons,
      lowFitReasons: [],
      failReasons: [],
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: lowFitRows.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  // 全部岗位行均被归为 low_fit（无硬资格冲突，但全为高管/体力/多年经验/定向身份）
  if (lowFitRows.length > 0 && lowFitRows.length === positionResults.length) {
    const firstLow = lowFitRows[0].lowFitReasons?.[0] || '岗位职级或经验要求相关性较低';
    return {
      fitLevel: 'mismatch',
      displayTier: 'low_fit',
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
      matchedPositionCount: 0,
      maybePositionCount: 0,
      lowFitPositionCount: lowFitRows.length,
      totalPositionCount: positions.length,
      positionResults,
    };
  }

  // 全部岗位行均硬淘汰（或硬淘汰 + low_fit 混合）-> 汇总最常见卡点原因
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
    relevanceScore: 0,
    majorMatchKind: 'conflict',
    coverage,
    headline: topCause,
    passReasons,
    uncertainReasons: [],
    lowFitReasons: lowFitRows.length > 0 ? [`其中 ${lowFitRows.length} 个属层级/经验低相关`] : [],
    failReasons: [failSummary],
    matchedPositionCount: 0,
    maybePositionCount: 0,
    lowFitPositionCount: lowFitRows.length,
    totalPositionCount: positions.length,
    positionResults,
  };
}
