import {
  AnnouncementRequirements,
  EducationLevel,
  ProfessionalTitleLevel,
  RequirementScope,
  UniversityTier,
} from '../../shared/types';
import { SHANDONG_REGIONS } from '../../shared/shandong-regions';
import {
  collapseCjkSpaces,
  detectMinTitleFromText,
  detectRequiredCerts,
  EDU_LABEL,
  EDU_RANK,
  TITLE_LABEL,
  TITLE_RANK,
} from '../../shared/matcher';
import { MAJOR_TAXONOMY } from '../../shared/major-taxonomy';

const CONDITION_SECTION_RE =
  /(招聘条件|应聘条件|报考条件|报名条件|资格条件|基本条件|岗位条件|任职资格|引进条件|选聘条件|招聘对象|招录对象|学历要求|学历学位要求|专业要求|年龄要求)/;

const NOISE_LINE_RE = /(举报电话|咨询电话|监督电话|技术支持|温馨提示|缴费标准|笔试科目|面试形式)/;

const UNIT_INTRO_NOISE_RE =
  /(?:现有|拥有|在校生|在职职工|教职工|员工\d|职工\d|人员\d+余?人|其中博士\d|其中硕士\d|获批|入选|建有|设有|开设|共有|占地|建筑面积|专业建设点|一流本科|应用型本科|普通本科高校|本科高校|综合性本科|学位授予单位|学位授权点|博士点|硕士点|专科专病|临床重点专科|省级重点专科|国家重点专科|教学成果奖|一流学科|科研流动站|科研工作站|人才培养特色名校|承担[^，。；]{0,16}(?:本科|研究生)[^，。；]{0,10}教学)/;

function stripInstitutionNoise(s: string): string {
  return (s || '')
    .replace(/(?:医学高等专科学校|师范高等专科学校|高等专科学校|专科学校|职业技术学院|职业学院)/g, '')
    .replace(/博士后(?:管理办公室|科研流动站|工作站)(?:行政|管理|助理|工作人员)?/g, '管理岗位');
}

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

function parseSmallNumber(raw: string): number | null {
  if (/^\d{1,2}$/.test(raw)) return Number(raw);
  return CN_NUM_MAP[raw] ?? null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * 识别特种封闭定向身份专场（修复：标题中“含退役士兵专项”等混合招考不再污染全体普通岗位！）
 */
export function detectSpecialAudience(title: string, condText: string): string[] {
  const found: string[] = [];
  const probe = `${title}\n${condText.slice(0, 1200)}`;
  const hasGeneralOpen =
    /(?:面向社会公开招聘|面向社会招聘|普通高校毕业生|社会人员均可|非定向|普通岗位|综合类岗位|含.{0,10}专项)/.test(
      probe
    );

  if (
    (/(?:国家)?公费师范(?:生|毕业生)/.test(title) && !hasGeneralOpen) ||
    (!hasGeneralOpen && /(?:仅限|限|面向)[^。；;\n]{0,8}(?:国家)?公费师范/.test(probe))
  ) {
    found.push('国家公费师范生定向');
  }
  if (
    (/(?:公费医学|公费农科)(?:生|毕业生)/.test(title) && !hasGeneralOpen) ||
    (!hasGeneralOpen && /(?:仅限|限|面向)[^。；;\n]{0,8}公费(?:医学|农科)/.test(probe))
  ) {
    found.push('公费定向毕业生');
  }
  if (/(?:退役优秀运动员|优秀运动员安置|退役运动员)/.test(title) && !hasGeneralOpen) {
    found.push('退役优秀运动员安置');
  }
  if (/(?:随军家属|随军未就业家属)/.test(title) && !hasGeneralOpen) {
    found.push('随军家属专项');
  }
  if (/(?:退役(?:大学生)?士兵|退役军人)(?:专项|定向|安置)/.test(title) && !hasGeneralOpen) {
    found.push('退役士兵专项');
  }
  if (/(?:公务员公开遴选|公开遴选公务员|面向.{0,8}在编(?:在岗)?(?:公务员|工作人员)选调)/.test(title)) {
    found.push('体制内在编遴选');
  }
  if (
    /(?:面向.{0,8}(?:村党组织书记|社区党组织书记|服务基层项目人员|三支一扶期满))/.test(title) &&
    !hasGeneralOpen
  ) {
    found.push('基层任职/期满人员定向');
  }
  return found;
}

/**
 * 安全匹配 2 字短专业词（拯救 法学/英语/药学/护理/会计/审计/数学/化学/农学/物理 等 2 字专业，避免普通句子误中）
 */
function matchShortMajorSafely(scanText: string, major: string): boolean {
  if (major.length >= 3) {
    if (major === '教育学') return /教育学(?![历位校生院厅部])/.test(scanText);
    return scanText.includes(major);
  }
  // 2 字专业必须处于专业列举语境中，并避开固定干扰词
  const safeCleaned = scanText
    .replace(/(?:宪法和法律|宪法、法律|国家法律|法律法规|法律规定|法律责任|法律意识|法律顾问|法律援助|社会保险|养老保险|医疗保险|失业保险|工伤保险|生育保险|教育部门|教育系统|教育工作|教育教学|农业农村|农业技术|林业局|体育局|建筑施工|设计院)/g, '')
    .replace(/(?:英语[四六]级|大学英语|英语水平|英语能力|英语口语|英语成绩)/g, '')
    .replace(/(?:宪法学|民商法学|刑法学|行政法学|经济法学|诉讼法学|国际法学|政法学院|司法学|方法学|无法学)/g, '')
    .replace(/(?:中药学|动物药学|临床药学|海洋药学|医药学)/g, '')
    .replace(/(?:护理人员|护理岗位|临床护理|护理服务|监护|维护|保护)/g, '')
    .replace(/(?:初级会计|中级会计|高级会计|注册会计师|会计师|会计从业|会计资格|总会计师|财务会计)/g, '')
    .replace(/(?:内审|外审|工程审计|金融审计|审计师|审计局|审计处)/g, '')
    .replace(/(?:物理治疗|地球物理|工程物理|核物理|应用物理)/g, '')
    .replace(/(?:应用化学|材料化学|生物化学|能源化学|有机化学|无机化学|分析化学|物理化学|化学生物学|化学工程)/g, '')
    .replace(/(?:高等数学|应用数学|金融数学|计算数学|基础数学)/g, '')
    .replace(/(?:中医学|基础医学|临床医学|口腔医学|预防医学|动物医学|法医学|生物医学|全科医学|急诊医学|重症医学|康复医学|眼视光医学|精神医学|放射医学)/g, '');

  const escaped = major.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[、,，;；:：\\s(（/与及和限招])${escaped}(?:专业|学)?(?:$|[、,，;；\\s)）/|等与及和])`);
  return re.test(safeCleaned);
}

/**
 * 从公告标题与结构化正文提取通用资格门槛（v2.0.0：scopeMap、出生年月与基准日、2字专业拯救、学位/院校/体检软提醒）
 */
export function extractAnnouncementRequirements(
  title: string,
  lines: string[],
  hasTableInBody = false
): AnnouncementRequirements {
  const headText = `${title}\n${lines.slice(0, 80).join('\n')}`;
  const scopeMap: Record<string, RequirementScope> = {};

  const conditionLines: string[] = [title];
  let inCondBlock = false;
  let blockBudget = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (CONDITION_SECTION_RE.test(line)) {
      inCondBlock = true;
      blockBudget = 22;
    } else if (
      /^(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)\s*(?:报名|考试|笔试|面试|体检|考察|公示|待遇|纪律)/.test(
        line
      )
    ) {
      inCondBlock = false;
    }
    if (inCondBlock && blockBudget > 0 && !NOISE_LINE_RE.test(line)) {
      conditionLines.push(line);
      blockBudget -= 1;
    } else if (
      /(周岁|出生|学历|学位|职称|正高|副高|高级专业技术|中级专业技术|教授|主任医师|应届|往届|择业期|党员|工作经历|工作年限|工作经验|户籍|生源|不限专业|专业要求|双一流|985|211|视力|身高|色盲|体检特殊标准)/.test(
        line
      ) &&
      !NOISE_LINE_RE.test(line)
    ) {
      conditionLines.push(line);
    }
  }
  const condText = conditionLines.join('\n');

  // ==================== 1. 学历、全日制与学位门槛 ====================
  const eduCandidates = new Set<EducationLevel>();
  const cleanedTitle = collapseCjkSpaces(stripInstitutionNoise(title));

  const titleHasDoctor =
    /(?:博士研究生|博士后|博士人才|博士人员|博士岗位|博士岗|博士专场|优秀博士|招聘博士|招收博士|博士招聘|高层次人才(?:及|和|与)博士|博士[、,，与和及](?:高层次|高级)|高级人才(?:及|和|与)博士|[（(][^）)]{0,8}博士[）)])/.test(
      cleanedTitle
    );
  const titleOnlyDoctor = titleHasDoctor && !/(硕士|本科|大专|专科|初级)/.test(cleanedTitle);
  const titleDoctorOrSenior = titleHasDoctor && /(高级人才|高级岗位|副高|正高)/.test(cleanedTitle);
  const titleOnlyMaster =
    /(硕士研究生|研究生以上)/.test(cleanedTitle) && !/(本科|大专|专科)/.test(cleanedTitle);

  const partialEduCandidates = new Set<EducationLevel>();
  const PARTIAL_POST_PREFIX_RE = /(?:部分|个别|少数|有的|某些|其中部分)[^，。；;\n]{0,14}岗位/;

  for (const rawLine of conditionLines) {
    const clauses = stripInstitutionNoise(rawLine).split(/[。；;]/);
    for (const clause of clauses) {
      let line = collapseCjkSpaces(clause).trim();
      if (!line || !/(学历|学位|大专|专科|本科|硕士|博士|研究生)/.test(line)) continue;

      const hasHardReqVerb =
        /(?:须具有|应具有|要求具有|须取得|应取得|学历(?:学位)?要求[：:]|招聘条件|应聘条件|报考条件)/.test(line);
      if (UNIT_INTRO_NOISE_RE.test(line) && !hasHardReqVerb) continue;

      line = line.replace(
        /(?:，|,)?[^，,。；;\n]{0,10}(?:博士|硕士|研究生|本科)(?:研究生|学历|学位)?(?:者)?优先[^，,。；;\n]{0,6}/g,
        ''
      );

      const isAgeOrWelfareClause =
        /(周岁|岁以下|岁及以下|岁以内|安家费|补贴|津贴|放宽|免笔试|直接面试|生活补助)/.test(line);
      const hasExplicitEduReq =
        /(?:具有|具备|取得|获得|拥有|须为|应为|须具有|应具有|须取得|应取得|要求|限)[^，。；]{0,10}(?:大学|普通高校|全日制)?(?:大专|专科|本科|硕士|博士|研究生)|(?:大专|专科|本科|硕士|博士|研究生)及以上学历|学历(?:及学位)?要求/.test(
          line
        );
      if (isAgeOrWelfareClause && !hasExplicitEduReq) continue;

      const targetSet = PARTIAL_POST_PREFIX_RE.test(line) ? partialEduCandidates : eduCandidates;

      if (/(大专及以上|专科及以上|大学专科|大专学历|专科学历|高职及以上|高职学历|高职高专学历|中专及以上)/.test(line)) {
        targetSet.add('college');
      }
      if (/(本科及以上|大学本科|本科学历|学士及以上|本科、硕士|本科及硕士)/.test(line)) {
        targetSet.add('bachelor');
      }
      if (/(硕士研究生及以上|硕士及以上|硕士以上|研究生及以上学历|硕士学历|具有硕士|取得硕士)/.test(line)) {
        targetSet.add('master');
      }
      if (/(博士研究生|博士学历|具有博士|取得博士|获得博士|博士学位|博士后|招聘博士|招收博士|博士人员|博士岗位)/.test(line)) {
        targetSet.add('doctor');
      }
    }
  }

  let minEducation: EducationLevel | null = null;
  if (eduCandidates.size > 0) {
    for (const lv of eduCandidates) {
      if (!minEducation || EDU_RANK[lv] < EDU_RANK[minEducation]) {
        minEducation = lv;
      }
    }
  } else if (titleOnlyDoctor) {
    minEducation = 'doctor';
  } else if (titleOnlyMaster) {
    minEducation = 'master';
  }

  if (
    titleOnlyDoctor &&
    !eduCandidates.has('college') &&
    !eduCandidates.has('bachelor') &&
    !eduCandidates.has('master')
  ) {
    minEducation = 'doctor';
  }
  if (minEducation) {
    scopeMap.minEducation = 'announcement_universal';
  } else if (partialEduCandidates.size > 0) {
    scopeMap.minEducation = 'partial_position_hint';
  }

  // 先剥离“不含非全日制/不接受非全日制”等反向排除子句，避免反判 requireFullTime 为 false
  const condForFullTimeNeg = condText
    .replace(/(?:不含|不包括|不接受|不招|拒绝)[^，。；;\n]{0,8}非全日制/g, '')
    .replace(/非全日制[^，。；;\n]{0,8}(?:不得|不可|不能|除外)/g, '');
  const explicitlyExcludesPartTime =
    /(?:不含|不包括|不接受|不招|拒绝)[^，。；;\n]{0,8}非全日制|非全日制[^，。；;\n]{0,8}(?:不得|不可|不能|除外)/.test(condText);
  const requireFullTime =
    (explicitlyExcludesPartTime ||
      /(?:具有|须为|要求|限).{0,10}全日制(?:普通)?(?:高校|高等|大学|本科|研究生|学历)/.test(condText)) &&
    !/(非全日制|不限全日制|同等对待|同等享受|部分岗位要求全日制)/.test(condForFullTimeNeg);
  if (requireFullTime) scopeMap.requireFullTime = 'announcement_universal';

  // R2-A5：按子句拆分判定学位硬门槛，跳过放宽/免笔试/补贴/部分岗位/未按期等修饰句，绝不把“取得博士学位者放宽至45岁”误判为全局必须有学位
  const degreeClauses = condText.split(/[。；;\n]+/).map((s) => s.trim()).filter(Boolean);
  const requireDegree =
    !/(?:不要求学位|无学位要求|部分岗位要求学位)/.test(condText) &&
    degreeClauses.some(
      (clause) =>
        !/(?:放宽|优先|免笔试|直接面试|补贴|安家费|部分岗位|未按期|暂未|尚未|不得|不能)/.test(clause) &&
        /(?:须取得|应取得|并取得|要求取得|须具有|应具有|具备|要求)[^。；;\n]{0,14}(?:相应学位|对应学位|学士(?:及以上|以上)?学位|硕士(?:及以上|以上)?学位|博士(?:及以上|以上)?学位|学历及(?:相应)?学位)/.test(
          clause
        )
    );
  if (requireDegree) scopeMap.requireDegree = 'announcement_universal';

  const educationText = minEducation
    ? minEducation === 'doctor'
      ? titleDoctorOrSenior
        ? '限博士或高级职称'
        : '限博士研究生'
      : `${requireFullTime ? '全日制' : ''}${EDU_LABEL[minEducation]}及以上`
    : '';

  // ==================== 1.5 个人职称门槛与双向替代 ====================
  let minTitle: ProfessionalTitleLevel | null = null;
  let titleOrEducation: EducationLevel | null = null;
  let educationOrTitle: ProfessionalTitleLevel | null = titleDoctorOrSenior ? 'associate_senior' : null;

  const condNoNegFresh = condText.replace(/非应届(?:高校)?毕业生/g, '');
  const hasLowerOpenPosts =
    /(?:初级岗位|初级综合类|初级专业技术|面向高校毕业生|面向[^。；;\n]{0,8}应届毕业生|招[^。；;\n]{0,8}应届毕业生|无职称要求|不限职称|中初级|预聘青年教师|青年教师|助理教授|讲师岗位|博士毕业生)/.test(
      condNoNegFresh
    );

  const titleHeadRes = detectMinTitleFromText(cleanedTitle, false);
  if (titleHeadRes.minTitle && !hasLowerOpenPosts) {
    minTitle = titleHeadRes.minTitle;
    titleOrEducation = titleHeadRes.orEducation;
  }

  if (!hasLowerOpenPosts) {
    const foundTitles: { lv: ProfessionalTitleLevel; orEdu: EducationLevel | null }[] = [];
    for (const line of conditionLines) {
      if (!/(正高|副高|高级职称|高级专业技术|中级职称|中级专业技术|教授|主任医师|副主任医师|高级工程师)/.test(line)) {
        continue;
      }
      if (
        /(放宽|安家费|补贴|津贴|优先|部分岗位|相应岗位|中级岗位.*?高级岗位|高级岗位.*?年龄|筑峰|繁荣|名师工程|讲席教授|讲座教授|第一层次|第二层次|现有.*职称|高级职称\d)/.test(
          line
        )
      ) {
        continue;
      }
      const r = detectMinTitleFromText(line, false);
      if (r.minTitle) foundTitles.push({ lv: r.minTitle, orEdu: r.orEducation });
    }
    if (foundTitles.length > 0) {
      let lowest = foundTitles[0];
      for (const ft of foundTitles) {
        if (TITLE_RANK[ft.lv] < TITLE_RANK[lowest.lv]) lowest = ft;
      }
      if (!minTitle || TITLE_RANK[lowest.lv] < TITLE_RANK[minTitle]) {
        minTitle = lowest.lv;
        titleOrEducation = lowest.orEdu;
      }
    }
  }

  if (minTitle && titleOrEducation && minEducation === titleOrEducation && !educationOrTitle) {
    educationOrTitle = minTitle;
  }
  if (minTitle) scopeMap.minTitle = 'announcement_universal';

  const titleText = minTitle
    ? minTitle === 'senior'
      ? titleOrEducation
        ? `${EDU_LABEL[titleOrEducation]}或正高`
        : '限正高级职称'
      : minTitle === 'associate_senior'
      ? titleOrEducation
        ? `${EDU_LABEL[titleOrEducation]}或副高+`
        : '需副高及以上'
      : minTitle === 'intermediate'
      ? titleOrEducation
        ? `${EDU_LABEL[titleOrEducation]}或中级+`
        : '需中级及以上职称'
      : '需初级及以上职称'
    : '';

  // ==================== 2. 年龄上下限、出生年月区间、基准日与硕博/应届放宽（H04） ====================
  let minAge: number | null = null;
  let maxAge: number | null = null;
  let maxAgeMaster: number | null = null;
  let maxAgeDoctor: number | null = null;
  let maxAgeAssociateSenior: number | null = null;
  let maxAgeSenior: number | null = null;
  let birthDateAfter: string | null = null;
  let birthDateBefore: string | null = null;
  let ageBaselineDate: string | null = null;
  let ageMasterRequiresFresh = false;
  let ageDoctorRequiresFresh = false;

  for (const line of conditionLines) {
    if (!/(周岁|岁|年龄|出生)/.test(line)) continue;

    // 保留 18 周岁下限（不再丢弃！）
    if (/(?:年满|满)?\s*18\s*周?岁(?:以上|及以上)|18\s*[-~～至到]\s*\d{2}\s*周?岁/.test(line)) {
      minAge = 18;
    }

    // 显式年龄计算基准日（如 “年龄计算截止时间为2026年5月31日” 或 “截至2026年6月”）
    if (!ageBaselineDate) {
      const mBase = line.match(
        /(?:年龄|周岁)[^。；;\n]{0,16}?(?:计算(?:截止)?(?:时间|日期)?(?:为|至)|截至)\s*(202\d)\s*[年.\-/]\s*(\d{1,2})\s*[月.\-/]?\s*(\d{1,2})?[日号]?/
      );
      if (mBase) {
        const y = Number(mBase[1]);
        const mo = Number(mBase[2]);
        const d = mBase[3] ? Number(mBase[3]) : 1;
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
          ageBaselineDate = `${y}-${pad2(mo)}-${pad2(d)}`;
        }
      }
    }

    // 显式出生年月上限（如 “1989年5月1日以后出生” / “1987年1月及以后出生”，仅提取通用出生日，放宽段单独记）
    if (!birthDateAfter) {
      const mBirth = line.match(
        /(19[6-9]\d|200\d)\s*[年.\-/]\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?\s*(?:及)?以后出生/
      );
      if (mBirth) {
        const idx = mBirth.index || 0;
        const prefix = line.slice(Math.max(0, idx - 22), idx);
        if (!/(?:博士|硕士|研究生|正高|副高|高级职称|放宽)/.test(prefix)) {
          const y = Number(mBirth[1]);
          const mo = Number(mBirth[2]);
          const d = mBirth[3] ? Number(mBirth[3]) : null;
          if (mo >= 1 && mo <= 12) {
            birthDateAfter = d ? `${y}-${pad2(mo)}-${pad2(d)}` : `${y}-${pad2(mo)}`;
          }
        }
      }
    }
    if (!birthDateBefore) {
      const mBefore = line.match(
        /(200\d|201\d)\s*[年.\-/]\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?\s*(?:及)?以前出生/
      );
      if (mBefore) {
        const y = Number(mBefore[1]);
        const mo = Number(mBefore[2]);
        const d = mBefore[3] ? Number(mBefore[3]) : null;
        if (mo >= 1 && mo <= 12) {
          birthDateBefore = d ? `${y}-${pad2(mo)}-${pad2(d)}` : `${y}-${pad2(mo)}`;
        }
      }
    }

    // 正高级年龄放宽
    const mSen = line.match(/正高(?:级)?[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mSen) {
      const n = Number(mSen[1]);
      if (n >= 35 && n <= 60) maxAgeSenior = Math.max(maxAgeSenior || 0, n);
    }

    // 副高/高级职称年龄放宽（先剥离 正高级 防止正高串进副高！）
    const lineNoSenior = line.replace(/正高(?:级)?(?:及以上)?(?:专业技术)?(?:职称|职务|资格|岗位)?/g, '');
    const mAssoc = lineNoSenior.match(
      /(?:副高(?:级)?|高级职称|高级专业技术)[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/
    );
    if (mAssoc) {
      const n = Number(mAssoc[1]);
      if (n >= 35 && n <= 58) maxAgeAssociateSenior = Math.max(maxAgeAssociateSenior || 0, n);
    }

    // 硕博合并放宽（如 “应届硕士、博士研究生放宽至43周岁”）
    const mBoth = line.match(
      /(应届)?(?:硕士|研究生)[、及和与]博士(?:研究生)?[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/
    );
    if (mBoth) {
      const n = Number(mBoth[2]);
      if (n >= 28 && n <= 58) {
        maxAgeMaster = Math.max(maxAgeMaster || 0, n);
        maxAgeDoctor = Math.max(maxAgeDoctor || 0, n);
        if (mBoth[1]) {
          ageMasterRequiresFresh = true;
          ageDoctorRequiresFresh = true;
        }
      }
    }

    // 单独博士放宽
    const mDoc = line.match(/(应届)?博士(?:研究生)?[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mDoc) {
      const n = Number(mDoc[2]);
      if (n >= 28 && n <= 58) {
        maxAgeDoctor = Math.max(maxAgeDoctor || 0, n);
        if (mDoc[1]) ageDoctorRequiresFresh = true;
      }
    }

    // 单独硕士/研究生放宽（注意区分“应届硕士” vs “研究生”覆盖硕博）
    const mMas = line.match(/(应届)?(硕士|研究生)[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mMas) {
      const n = Number(mMas[3]);
      if (n >= 26 && n <= 55) {
        maxAgeMaster = Math.max(maxAgeMaster || 0, n);
        if (mMas[1]) ageMasterRequiresFresh = true;
        // 仅当原文写“研究生”（而非“仅限硕士”）时，博士同样享受该档放宽（H04）
        if (mMas[2] === '研究生' && !/仅限硕士/.test(line)) {
          maxAgeDoctor = Math.max(maxAgeDoctor || 0, n);
          if (mMas[1]) ageDoctorRequiresFresh = true;
        }
      }
    }

    // 通用年龄上限：排除“18周岁以上”
    const cleanedLine = line.replace(/(?:年满|满)?18\s*周?岁(?:以上|及以上)/g, '');
    const caps = [
      ...cleanedLine.matchAll(/(\d{2})\s*周?岁(?:以下|及以下|以内)/g),
      ...cleanedLine.matchAll(/年龄不超过\s*(\d{2})\s*周?岁/g),
    ];
    for (const c of caps) {
      const n = Number(c[1]);
      if (n >= 24 && n <= 55) {
        const cIdx = c.index || 0;
        const clauseBreak = Math.max(
          cleanedLine.lastIndexOf('，', cIdx),
          cleanedLine.lastIndexOf(',', cIdx),
          cleanedLine.lastIndexOf('；', cIdx),
          cleanedLine.lastIndexOf(';', cIdx),
          cleanedLine.lastIndexOf('。', cIdx)
        );
        const prefix = cleanedLine.slice(Math.max(clauseBreak + 1, cIdx - 18), cIdx);
        if (/(博士|高级职称|副高|正高|急需紧缺)/.test(prefix) && !/本科/.test(prefix)) {
          if (/博士/.test(prefix)) maxAgeDoctor = Math.max(maxAgeDoctor || 0, n);
          continue;
        }
        if (/硕士/.test(prefix) && !/本科/.test(prefix)) {
          maxAgeMaster = Math.max(maxAgeMaster || 0, n);
          continue;
        }
        if (maxAge === null || n > maxAge) maxAge = n;
      }
    }
  }

  if (maxAge === null && maxAgeMaster && minEducation === 'master') maxAge = maxAgeMaster;
  if (maxAge === null && maxAgeDoctor && minEducation === 'doctor') maxAge = maxAgeDoctor;
  if (maxAge !== null || birthDateAfter) scopeMap.maxAge = 'announcement_universal';

  let ageText = '';
  if (maxAge) {
    const relaxMax = Math.max(maxAgeMaster || 0, maxAgeDoctor || 0);
    ageText = relaxMax > maxAge ? `≤${maxAge}岁(硕博至${relaxMax})` : `≤${maxAge}周岁`;
  } else if (birthDateAfter) {
    ageText = `${birthDateAfter}后出生`;
  }

  // ==================== 3. 应届 / 往届 / 择业期限制 ====================
  const freshGradYears: number[] = [];
  const yMatches = condText.matchAll(/(202[4-9])\s*届/g);
  for (const ym of yMatches) {
    const y = Number(ym[1]);
    if (!freshGradYears.includes(y)) freshGradYears.push(y);
  }
  freshGradYears.sort();

  const hasSocialOpen =
    /(社会招聘|面向社会公开招聘|面向社会招聘|应届[、和与及]往届|往届生均可|在职人员|社会人员均可|不限应届|部分岗位限应届)/.test(
      headText
    );
  const strongFreshOnly =
    (/(?:仅限|限|只招|专项招聘)[^。；;\n]{0,14}(?:应届|高校毕业生)|(?:校园招聘|选调生|名校人才直通车)/.test(title) ||
      /(?:仅限|限)[^。；;\n]{0,12}(?:202[4-9]届)?应届(?:高校)?毕业生/.test(condText)) &&
    !hasSocialOpen;

  const freshGradIncludesGrace =
    /(?:择业期内未落实|两年内未落实|2年内未落实|离校2年内|视同应届|按应届毕业生对待)/.test(condText);

  const freshGradOnly = strongFreshOnly;
  if (freshGradOnly) scopeMap.freshGradOnly = 'announcement_universal';
  const gradText = freshGradOnly
    ? freshGradYears.length > 0
      ? `限${freshGradYears.join('/')}届应届`
      : '限应届毕业生'
    : '';

  // ==================== 4. 政治面貌（区分正式党员 / 党员含预备 / 党员或团员） ====================
  let politicalRequired: AnnouncementRequirements['politicalRequired'] = null;
  const hasPartialPolitical =
    /(?:部分|个别|少数|有的)[^，。；;\n]{0,14}岗位[^，。；;\n]{0,14}中共(?:正式)?党员/.test(condText) ||
    /(部分岗位|群众|不限政治面貌|政治面貌不限)/.test(condText.slice(0, 1400));
  if (!hasPartialPolitical) {
    if (/(?:须为|要求|仅限|限|政治面貌[：:])[^。；;\n]{0,10}中共党员[^。；;\n]{0,6}(?:或|\/|、)[^。；;\n]{0,6}共青团员/.test(condText)) {
      politicalRequired = 'cpc_or_league';
    } else if (
      /(?:须为|要求|仅限|限|政治面貌[：:])[^。；;\n]{0,10}中共正式党员/.test(condText) &&
      !/含预备/.test(condText)
    ) {
      politicalRequired = 'cpc_full';
    } else if (
      /(?:须为|要求|仅限|限)[^。；;\n]{0,8}中共党员|政治面貌[：:]\s*中共党员/.test(condText) &&
      !/共青团员/.test(condText.slice(0, 1200))
    ) {
      politicalRequired = 'cpc';
    }
  }
  if (politicalRequired) {
    scopeMap.politicalRequired = 'announcement_universal';
    scopeMap.political = 'announcement_universal';
  } else if (/(?:部分|个别|少数|有的)[^，。；;\n]{0,14}岗位[^，。；;\n]{0,14}中共(?:正式)?党员/.test(condText)) {
    scopeMap.politicalRequired = 'partial_position_hint';
    scopeMap.political = 'partial_position_hint';
  }

  // ==================== 5. 公告级工作年限 ====================
  let minWorkYears: number | null = null;
  if (!hasTableInBody) {
    const cleanedWorkText = condText
      .replace(/最低服务年限[^。；;\n]{0,20}/g, '')
      .replace(/服务期(?:不少于|为)?[^。；;\n]{0,16}/g, '')
      .replace(/[^，。；;\n]{0,18}优先[^，。；;\n]{0,8}/g, '');
    const workMatches = [
      ...cleanedWorkText.matchAll(
        /(?:具备|具有|须有|需有|要求|拥有|不少于)?[^。；;\n]{0,8}(\d{1,2}|[一二两三四五六七八九十])\s*年(?:及以上|以上)[^。；;\n]{0,16}(?:工作经[历验]|从业经[历验]|行业经[历验]|销售经[历验]|财务经[历验]|审计经[历验]|管理经[历验]|相关经[历验]|基层工作)/g
      ),
      ...cleanedWorkText.matchAll(
        /不少于\s*(\d{1,2}|[一二两三四五六七八九十])\s*年[^。；;\n]{0,14}(?:工作|行业|相关|财务|销售|管理)?经[历验]/g
      ),
    ];
    for (const mWork of workMatches) {
      const ctx = cleanedWorkText.slice(Math.max(0, (mWork.index || 0) - 20), (mWork.index || 0) + 50);
      if (/(部分岗位|相关岗位|相应岗位|详见岗位表|管理岗|主管|经理|总监|部长|高级)/.test(ctx)) continue;
      const wy = parseSmallNumber(mWork[1]);
      if (wy !== null && wy >= 1 && wy <= 15) {
        if (minWorkYears === null || wy < minWorkYears) minWorkYears = wy;
      }
    }
  }
  if (minWorkYears !== null) scopeMap.minWorkYears = 'announcement_universal';

  const specialAudience = detectSpecialAudience(title, condText);

  // ==================== 6. 户籍 / 生源地要求（支持省/市/区县） ====================
  const hukouRequired: string[] = [];
  if (!/(不限户籍|户籍不限|不限生源|生源不限|部分岗位限户籍)/.test(condText)) {
    const allCounties = SHANDONG_REGIONS.flatMap((r) => r.counties);
    const hkMatches = [
      ...condText.matchAll(/(?:仅限|限|具有)([\u4e00-\u9fa5]{2,6}?)(?:市|县|区|省)?(?:常住)?(?:户籍|户口|生源)/g),
    ];
    for (const mHk of hkMatches) {
      const place = (mHk[1] || '').replace(/^本/, '').trim();
      if (!place) continue;
      const validPlace =
        place === '山东' ||
        SHANDONG_REGIONS.some((r) => place.includes(r.city)) ||
        allCounties.some((c) => place.includes(c.replace(/[市区县]$/, '')) && place.length >= 2);
      if (validPlace && !hukouRequired.includes(place)) {
        hukouRequired.push(place);
      }
    }
  }
  if (hukouRequired.length > 0) scopeMap.hukouRequired = 'announcement_universal';

  // ==================== 7. 性别与院校层次 ====================
  let genderRequired: 'male' | 'female' | null = null;
  if (!/部分岗位/.test(condText)) {
    if (/(?:仅限|限)男性/.test(condText) && !/女性/.test(condText)) genderRequired = 'male';
    else if (/(?:仅限|限)女性/.test(condText) && !/男性/.test(condText)) genderRequired = 'female';
  }
  if (genderRequired) scopeMap.genderRequired = 'announcement_universal';

  let universityTierRequired: UniversityTier = '';
  const tierLine = conditionLines.find(
    (l) =>
      /(?:仅限|须为|要求|限)[^。；;\n]{0,16}(?:985|211|双一流)/.test(l) &&
      !/(?:优先|部分岗位|部分高校|普通高校)/.test(l)
  );
  if (tierLine) {
    if (/双一流/.test(tierLine)) universityTierRequired = 'double_first_class';
    else if (/211/.test(tierLine)) universityTierRequired = '211';
    else if (/985/.test(tierLine)) universityTierRequired = '985';
    scopeMap.universityTierRequired = 'announcement_universal';
  }

  // ==================== 7.5 体检/体能/视力软提醒（B07） ====================
  const physicalNotes: string[] = [];
  if (/(?:单侧裸眼视力|矫正视力|视力[≥>=]?\s*4\.[89]|视力\s*5\.0)/.test(condText)) {
    physicalNotes.push('含视力标准要求，请核对原文体检条款');
  }
  if (/(?:身高[≥>=]?|男性身高|女性身高)/.test(condText)) {
    physicalNotes.push('含身高条件要求，请核对原文');
  }
  if (/(?:无色盲|无色弱|辨色力正常)/.test(condText)) {
    physicalNotes.push('要求无色盲/色弱');
  }
  if (/(?:人民警察体检|公安机关录用人民警察体能测评|体能测评|公务员录用体检特殊标准)/.test(condText)) {
    physicalNotes.push('含体能测评或公安/特殊体检标准');
  }

  // ==================== 8. 公告级证书 ====================
  const certsRequired = detectRequiredCerts(condText);
  if (certsRequired.length > 0) {
    scopeMap.certsRequired = /部分岗位|详见岗位表|相应岗位/.test(condText)
      ? 'partial_position_hint'
      : 'announcement_universal';
  }

  // ==================== 9. 正文专业关键词与“不限专业”（拯救2字专业 + 去除6专业截断！） ====================
  const unlimitedMajor =
    /(?:专业不限|不限专业|无专业限制|不限制专业)/.test(condText) &&
    !/(部分岗位不限专业|详见岗位表|详见招聘计划表|详见.{0,8}汇总表|详见.{0,8}需求表|详见附件|见附件)/.test(condText);

  const majorsMentioned: string[] = [];
  let majorsExtractionComplete = false;
  const majorProbe = condText.slice(0, 3200);
  if (!unlimitedMajor) {
    const stripEduMetaNoise = (txt: string) =>
      txt.replace(
        /(?:高等教育(?:阶段|学历|学位)|教育部(?:学历|学位|留学)|国民教育(?:学历|序列)|成人教育学历|继续教育学历|教育学历|教育学位|职业教育|义务教育|学前教育阶段)/g,
        ''
      );
    const majorLines = conditionLines.filter((l) => /专业|学科|类/.test(l) && l.length < 280);
    const hasExplicitMajorContext = majorLines.length > 0;
    const scanText = stripEduMetaNoise(hasExplicitMajorContext ? majorLines.join(' ') : majorProbe);
    const GENERIC_TWO_CHAR_MAJORS = new Set(['法律', '保险', '教育', '农业', '林业', '体育', '建筑', '设计']);
    for (const entry of MAJOR_TAXONOMY) {
      if (scanText.includes(entry.category) && !majorsMentioned.includes(entry.category)) {
        majorsMentioned.push(entry.category);
      }
      for (const m of entry.majors) {
        if (!hasExplicitMajorContext && m.length <= 2 && GENERIC_TWO_CHAR_MAJORS.has(m)) continue;
        if (!majorsMentioned.includes(m) && matchShortMajorSafely(scanText, m)) {
          majorsMentioned.push(m);
        }
      }
    }
    const hasReferTable = /(?:详见|见|按|参照).{0,10}(?:岗位表|职位表|附件|汇总表|需求表|计划表|目录)/.test(condText);
    const hasEtcTruncation = /(?:等专业|等相关专业|等学科)/.test(scanText);
    // 仅有明确专业条件行时才允许标记 majorsExtractionComplete=true（防止正文兜底扫描误硬拒）
    majorsExtractionComplete = hasExplicitMajorContext && majorsMentioned.length > 0 && !hasReferTable && !hasEtcTruncation;
  } else {
    majorsExtractionComplete = true;
  }

  // ==================== 10. 卡片展示精炼门槛标签 & 原文依据摘录 ====================
  const cardBadges: string[] = [];
  if (educationText) cardBadges.push(educationText);
  if (titleText) cardBadges.push(titleText);
  if (ageText) cardBadges.push(ageText);
  if (gradText) cardBadges.push(gradText);
  if (politicalRequired === 'cpc_full') cardBadges.push('限正式党员');
  else if (politicalRequired === 'cpc') cardBadges.push('限中共党员');
  else if (politicalRequired === 'cpc_or_league') cardBadges.push('限党员或团员');
  if (minWorkYears) cardBadges.push(`需${minWorkYears}年+经验`);
  if (hukouRequired.length) cardBadges.push(`限${hukouRequired[0]}户籍`);
  if (certsRequired.length && scopeMap.certsRequired === 'announcement_universal') {
    cardBadges.push(`需${certsRequired[0]}`);
  }
  if (unlimitedMajor) cardBadges.push('不限专业');
  else if (majorsMentioned.length > 0 && majorsMentioned.length <= 3) {
    cardBadges.push(`专业:${majorsMentioned.slice(0, 2).join('/')}`);
  }

  const rawExcerpts: string[] = [];
  for (const l of conditionLines.slice(1)) {
    if (
      l.length >= 10 &&
      l.length <= 160 &&
      /(学历|本科|硕士|博士|职称|正高|副高|周岁|出生|应届|党员|专业|工作经|证书|户籍|视力|身高)/.test(l)
    ) {
      rawExcerpts.push(l);
      if (rawExcerpts.length >= 4) break;
    }
  }

  return {
    minEducation,
    educationText,
    requireFullTime,
    requireDegree,
    minTitle,
    titleText,
    titleOrEducation,
    educationOrTitle,
    minAge,
    maxAge,
    maxAgeMaster,
    maxAgeDoctor,
    maxAgeAssociateSenior,
    maxAgeSenior,
    birthDateAfter,
    birthDateBefore,
    ageBaselineDate,
    ageMasterRequiresFresh,
    ageDoctorRequiresFresh,
    ageText,
    freshGradOnly,
    freshGradIncludesGrace,
    freshGradYears,
    gradText,
    politicalRequired,
    minWorkYears,
    hukouRequired,
    genderRequired,
    certsRequired,
    universityTierRequired,
    physicalNotes,
    majorsMentioned,
    majorsExtractionComplete,
    unlimitedMajor,
    specialAudience,
    scopeMap,
    cardBadges: cardBadges.slice(0, 5),
    rawExcerpts,
    hasTableInBody,
    parsedAt: new Date().toISOString(),
  };
}

/**
 * 合并来自简章附件的补充门槛：严格防单行岗位污染公告级硬门槛（H02）
 */
export function mergeRequirements(
  base: AnnouncementRequirements,
  extra: AnnouncementRequirements
): AnnouncementRequirements {
  let minEducation = base.minEducation || extra.minEducation;
  if (base.minEducation && extra.minEducation) {
    minEducation =
      EDU_RANK[base.minEducation] <= EDU_RANK[extra.minEducation]
        ? base.minEducation
        : extra.minEducation;
  }
  const educationText =
    minEducation === base.minEducation
      ? base.educationText || extra.educationText
      : extra.educationText || base.educationText;

  // 若已有明细岗位表，禁止附件零散文本收紧公告级通用开关（H02）
  const hasPositionsTable = Boolean(base.hasTableInBody || extra.hasTableInBody);
  const safeScopeMap: Record<string, RequirementScope> = { ...(base.scopeMap || {}) };
  if (!hasPositionsTable && extra.scopeMap) {
    for (const [k, v] of Object.entries(extra.scopeMap)) {
      if (!safeScopeMap[k]) safeScopeMap[k] = v;
    }
  }

  const maxAge = base.maxAge || extra.maxAge;
  const maxAgeMaster = base.maxAgeMaster || extra.maxAgeMaster;
  const maxAgeDoctor = base.maxAgeDoctor || extra.maxAgeDoctor;
  const ageText = base.ageText || extra.ageText;

  const freshGradOnly = hasPositionsTable ? base.freshGradOnly : base.freshGradOnly || extra.freshGradOnly;
  const freshGradYears = base.freshGradYears.length ? base.freshGradYears : extra.freshGradYears;
  const gradText = base.gradText || (hasPositionsTable ? '' : extra.gradText);
  const politicalRequired = hasPositionsTable
    ? base.politicalRequired
    : base.politicalRequired || extra.politicalRequired;
  const minWorkYears = hasPositionsTable ? base.minWorkYears : base.minWorkYears ?? extra.minWorkYears;
  const hukouRequired = base.hukouRequired.length
    ? base.hukouRequired
    : hasPositionsTable
    ? []
    : extra.hukouRequired;
  const genderRequired = hasPositionsTable ? base.genderRequired : base.genderRequired || extra.genderRequired;
  const certsRequired = hasPositionsTable
    ? base.certsRequired
    : [...new Set([...base.certsRequired, ...extra.certsRequired])].slice(0, 6);
  const majorsMentioned = [...new Set([...base.majorsMentioned, ...extra.majorsMentioned])];
  const unlimitedMajor = base.unlimitedMajor || extra.unlimitedMajor;
  const specialAudience = hasPositionsTable
    ? base.specialAudience || []
    : [...new Set([...(base.specialAudience || []), ...(extra.specialAudience || [])])];
  const physicalNotes = [...new Set([...(base.physicalNotes || []), ...(extra.physicalNotes || [])])];
  const cardBadges = [...new Set([...base.cardBadges, ...(hasPositionsTable ? [] : extra.cardBadges)])].slice(0, 5);
  const rawExcerpts = [...new Set([...base.rawExcerpts, ...extra.rawExcerpts])].slice(0, 4);

  return {
    minEducation,
    educationText,
    requireFullTime: hasPositionsTable ? base.requireFullTime : base.requireFullTime || extra.requireFullTime,
    requireDegree: hasPositionsTable ? Boolean(base.requireDegree) : Boolean(base.requireDegree || extra.requireDegree),
    minTitle: base.minTitle || (hasPositionsTable ? null : extra.minTitle) || null,
    titleText: base.titleText || (hasPositionsTable ? '' : extra.titleText) || '',
    titleOrEducation: base.titleOrEducation || extra.titleOrEducation || null,
    educationOrTitle: base.educationOrTitle || extra.educationOrTitle || null,
    minAge: base.minAge ?? extra.minAge ?? null,
    maxAge,
    maxAgeMaster,
    maxAgeDoctor,
    maxAgeAssociateSenior: base.maxAgeAssociateSenior || extra.maxAgeAssociateSenior || null,
    maxAgeSenior: base.maxAgeSenior || extra.maxAgeSenior || null,
    birthDateAfter: base.birthDateAfter || extra.birthDateAfter || null,
    birthDateBefore: base.birthDateBefore || extra.birthDateBefore || null,
    ageBaselineDate: base.ageBaselineDate || extra.ageBaselineDate || null,
    ageMasterRequiresFresh: Boolean(base.ageMasterRequiresFresh || extra.ageMasterRequiresFresh),
    ageDoctorRequiresFresh: Boolean(base.ageDoctorRequiresFresh || extra.ageDoctorRequiresFresh),
    ageText,
    freshGradOnly,
    freshGradIncludesGrace: Boolean(base.freshGradIncludesGrace || extra.freshGradIncludesGrace),
    freshGradYears,
    gradText,
    politicalRequired,
    minWorkYears,
    hukouRequired,
    genderRequired,
    certsRequired,
    universityTierRequired: base.universityTierRequired || (hasPositionsTable ? '' : extra.universityTierRequired) || '',
    physicalNotes,
    majorsMentioned,
    majorsExtractionComplete: Boolean(base.majorsExtractionComplete && (extra.majorsExtractionComplete ?? true)),
    unlimitedMajor,
    specialAudience,
    scopeMap: safeScopeMap,
    cardBadges,
    rawExcerpts,
    hasTableInBody: base.hasTableInBody || extra.hasTableInBody,
    tableCoverage: base.tableCoverage || extra.tableCoverage,
    parsedAt: new Date().toISOString(),
  };
}
