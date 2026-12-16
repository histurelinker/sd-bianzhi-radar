import {
  AnnouncementRequirements,
  EducationLevel,
  ProfessionalTitleLevel,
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

// 识别招聘条件段落锚点（不含裸“学历”，避免单位简介里的学历结构统计把整段拉进条件块）
const CONDITION_SECTION_RE =
  /(招聘条件|应聘条件|报考条件|报名条件|资格条件|基本条件|岗位条件|任职资格|引进条件|选聘条件|招聘对象|招录对象|学历要求|学历学位要求|专业要求|年龄要求)/;

// 避免把无关的“退费/公示/联系方式”误当门槛
const NOISE_LINE_RE = /(举报电话|咨询电话|监督电话|技术支持|温馨提示|缴费标准|笔试科目|面试形式)/;

// 单位/高校/医院简介与学科实力宣传句（如“现有员工1800人，硕士及以上学位人员600人”“在校本科生29501人”“获批博士点”“承担本科教学”）
const UNIT_INTRO_NOISE_RE =
  /(?:现有|拥有|在校生|在职职工|教职工|员工\d|职工\d|人员\d+余?人|其中博士\d|其中硕士\d|获批|入选|建有|设有|开设|共有|占地|建筑面积|专业建设点|一流本科|应用型本科|普通本科高校|本科高校|综合性本科|学位授予单位|学位授权点|博士点|硕士点|专科专病|临床重点专科|省级重点专科|国家重点专科|教学成果奖|一流学科|科研流动站|科研工作站|人才培养特色名校|承担[^，。；]{0,16}(?:本科|研究生)[^，。；]{0,10}教学)/;

// 剥离容易干扰学历/博士判定的机构名与管理部门名（如“医学高等专科学校”“博士后管理办公室”）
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

/**
 * 识别特种封闭定向身份专场（普通社会/应届考生不具备前置身份）
 */
export function detectSpecialAudience(title: string, condText: string): string[] {
  const found: string[] = [];
  const probe = `${title}\n${condText.slice(0, 1200)}`;
  const hasGeneralOpen = /(?:面向社会公开招聘|面向社会招聘|普通高校毕业生|社会人员均可|非定向)/.test(probe);

  if (/(?:国家)?公费师范(?:生|毕业生)/.test(title) || (!hasGeneralOpen && /(?:仅限|限|面向)[^。；;\n]{0,8}(?:国家)?公费师范/.test(probe))) {
    found.push('国家公费师范生定向');
  }
  if (/(?:公费医学|公费农科)(?:生|毕业生)/.test(title) || (!hasGeneralOpen && /(?:仅限|限|面向)[^。；;\n]{0,8}公费(?:医学|农科)/.test(probe))) {
    found.push('公费定向毕业生');
  }
  if (/(?:退役优秀运动员|优秀运动员安置|退役运动员)/.test(title)) {
    found.push('退役优秀运动员安置');
  }
  if (/(?:随军家属|随军未就业家属)/.test(title)) {
    found.push('随军家属专项');
  }
  if (/(?:退役(?:大学生)?士兵|退役军人)(?:专项|定向|安置)/.test(title)) {
    found.push('退役士兵专项');
  }
  if (/(?:公务员公开遴选|公开遴选公务员|面向.{0,8}在编(?:在岗)?(?:公务员|工作人员)选调)/.test(title)) {
    found.push('体制内在编遴选');
  }
  if (/(?:面向.{0,8}(?:村党组织书记|社区党组织书记|服务基层项目人员|三支一扶期满))/.test(title)) {
    found.push('基层任职/期满人员定向');
  }
  return found;
}

/**
 * 从公告标题与结构化正文提取通用资格门槛（纯本地离线、严格区分年龄放宽与学历门槛）
 */
export function extractAnnouncementRequirements(
  title: string,
  lines: string[],
  hasTableInBody = false
): AnnouncementRequirements {
  const headText = `${title}\n${lines.slice(0, 80).join('\n')}`;

  // 挑出与资格条件最相关的句子（同时保留标题）
  const conditionLines: string[] = [title];
  let inCondBlock = false;
  let blockBudget = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (CONDITION_SECTION_RE.test(line)) {
      inCondBlock = true;
      blockBudget = 18;
    } else if (/^(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)\s*(?:报名|考试|笔试|面试|体检|考察|公示|待遇|纪律)/.test(line)) {
      inCondBlock = false;
    }
    if (inCondBlock && blockBudget > 0 && !NOISE_LINE_RE.test(line)) {
      conditionLines.push(line);
      blockBudget -= 1;
    } else if (
      /(周岁以下|周岁以内|周岁及以下|学历|学位|职称|正高|副高|高级专业技术|中级专业技术|教授|主任医师|应届|往届|党员|工作经历|工作年限|工作经验|户籍|生源|不限专业|专业要求)/.test(
        line
      ) &&
      !NOISE_LINE_RE.test(line)
    ) {
      conditionLines.push(line);
    }
  }
  const condText = conditionLines.join('\n');

  // ==================== 1. 学历门槛（按子句清洗，杜绝单位简介统计、“博士32周岁以下”与校名“专科”污染学历门槛） ====================
  const eduCandidates = new Set<EducationLevel>();
  const cleanedTitle = collapseCjkSpaces(stripInstitutionNoise(title));

  // 标题强信号：整篇就是博士/博士后/硕士专场（已剥离“医学高等专科学校”“博士后管理办公室”）
  const titleHasDoctor =
    /(?:博士研究生|博士后|博士人才|博士人员|博士岗位|博士岗|博士专场|优秀博士|招聘博士|招收博士|博士招聘|高层次人才(?:及|和|与)博士|博士[、,，与和及](?:高层次|高级)|高级人才(?:及|和|与)博士|[（(][^）)]{0,8}博士[）)])/.test(
      cleanedTitle
    );
  const titleOnlyDoctor = titleHasDoctor && !/(硕士|本科|大专|专科|初级)/.test(cleanedTitle);
  const titleDoctorOrSenior = titleHasDoctor && /(高级人才|高级岗位|副高|正高)/.test(cleanedTitle);
  const titleOnlyMaster =
    /(硕士研究生|研究生以上)/.test(cleanedTitle) && !/(本科|大专|专科)/.test(cleanedTitle);

  // 按分句逐条扫描学历资格条款
  for (const rawLine of conditionLines) {
    const clauses = stripInstitutionNoise(rawLine).split(/[。；;]/);
    for (const clause of clauses) {
      let line = collapseCjkSpaces(clause).trim();
      if (!line || !/(学历|学位|大专|专科|本科|硕士|博士|研究生)/.test(line)) continue;

      // 关键防误判：忽略单位/医院/高校简介与教学职责句（如“现有职工...硕士及以上学位人员600人”“普通本科高校”“获批博士点”）
      const hasHardReqVerb = /(?:须具有|应具有|要求具有|须取得|应取得|学历(?:学位)?要求[：:]|招聘条件|应聘条件|报考条件)/.test(
        line
      );
      if (UNIT_INTRO_NOISE_RE.test(line) && !hasHardReqVerb) {
        continue;
      }

      // 剥离“博士优先”“研究生学历优先”等加分项
      line = line.replace(/(?:，|,)?[^，,。；;\n]{0,10}(?:博士|硕士|研究生|本科)(?:研究生|学历|学位)?(?:者)?优先[^，,。；;\n]{0,6}/g, '');

      // 关键防误杀：忽略纯年龄条款/待遇条款（如“博士研究生32周岁及以下”“博士放宽至45岁”“博士安家费”），避免把硕博混合公告误判为限博士！
      const isAgeOrWelfareClause =
        /(周岁|岁以下|岁及以下|岁以内|安家费|补贴|津贴|放宽|免笔试|直接面试|生活补助)/.test(line);
      const hasExplicitEduReq =
        /(?:具有|具备|取得|获得|拥有|须为|应为|须具有|应具有|须取得|应取得|要求|限)[^，。；]{0,10}(?:大学|普通高校|全日制)?(?:大专|专科|本科|硕士|博士|研究生)|(?:大专|专科|本科|硕士|博士|研究生)及以上学历|学历(?:及学位)?要求/.test(
          line
        );
      if (isAgeOrWelfareClause && !hasExplicitEduReq) {
        continue;
      }

      if (/(大专及以上|专科及以上|大学专科|大专学历|专科学历|高职及以上|高职学历|高职高专学历|中专及以上)/.test(line)) {
        eduCandidates.add('college');
      }
      if (/(本科及以上|大学本科|本科学历|学士及以上|本科、硕士|本科及硕士)/.test(line)) {
        eduCandidates.add('bachelor');
      }
      if (/(硕士研究生及以上|硕士及以上|硕士以上|研究生及以上学历|硕士学历|具有硕士|取得硕士)/.test(line)) {
        eduCandidates.add('master');
      }
      if (/(博士研究生|博士学历|具有博士|取得博士|获得博士|博士学位|博士后|招聘博士|招收博士|博士人员|博士岗位)/.test(line)) {
        eduCandidates.add('doctor');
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

  // 二次校验：若标题明确是博士专场且清洗后的正文门槛未出现大专/本科/硕士可报表述，确认 minEducation='doctor'
  if (
    titleOnlyDoctor &&
    !eduCandidates.has('college') &&
    !eduCandidates.has('bachelor') &&
    !eduCandidates.has('master')
  ) {
    minEducation = 'doctor';
  }

  const requireFullTime =
    /(?:具有|须为|要求|限).{0,10}全日制(?:普通)?(?:高校|高等|大学|本科|研究生|学历)/.test(condText) &&
    !/(非全日制|不限全日制|同等对待|同等享受)/.test(condText);

  const educationText = minEducation
    ? minEducation === 'doctor'
      ? titleDoctorOrSenior
        ? '限博士或高级职称'
        : '限博士研究生'
      : `${requireFullTime ? '全日制' : ''}${EDU_LABEL[minEducation]}及以上`
    : '';

  // ==================== 1.5 个人职称门槛与双向替代（博士或副高 / 硕士或中级） ====================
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

  // 双向替代同步：若正文写了“博士学位或副高级职称”，则学历为博士门槛时也允许副高级职称替代！
  if (minTitle && titleOrEducation && minEducation === titleOrEducation && !educationOrTitle) {
    educationOrTitle = minTitle;
  }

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

  // ==================== 2. 年龄上限（支持硕博与高级职称放宽识别） ====================
  let maxAge: number | null = null;
  let maxAgeMaster: number | null = null;
  let maxAgeDoctor: number | null = null;
  let maxAgeAssociateSenior: number | null = null;
  let maxAgeSenior: number | null = null;

  for (const line of conditionLines) {
    if (!/(周岁|岁|年龄|出生)/.test(line)) continue;
    const mSen = line.match(/正高(?:级)?[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mSen) {
      const n = Number(mSen[1]);
      if (n >= 35 && n <= 60) maxAgeSenior = Math.max(maxAgeSenior || 0, n);
    }
    const mAssoc = line.match(/(?:副高(?:级)?|高级职称|高级专业技术)[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mAssoc) {
      const n = Number(mAssoc[1]);
      if (n >= 35 && n <= 58) maxAgeAssociateSenior = Math.max(maxAgeAssociateSenior || 0, n);
    }
    const mDoc = line.match(/博士[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mDoc) {
      const n = Number(mDoc[1]);
      if (n >= 28 && n <= 58) maxAgeDoctor = Math.max(maxAgeDoctor || 0, n);
    }
    const mMas = line.match(/(?:硕士|研究生)[^。；;\n]{0,20}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mMas) {
      const n = Number(mMas[1]);
      if (n >= 26 && n <= 55) maxAgeMaster = Math.max(maxAgeMaster || 0, n);
    }
    const mBoth = line.match(/(?:硕士|研究生)[、及和与]博士[^。；;\n]{0,18}?(?:放宽至|不超过|在|为)?(\d{2})\s*周?岁/);
    if (mBoth) {
      const n = Number(mBoth[1]);
      if (n >= 28 && n <= 58) {
        maxAgeMaster = Math.max(maxAgeMaster || 0, n);
        maxAgeDoctor = Math.max(maxAgeDoctor || 0, n);
      }
    }

    // 通用年龄上限：排除“18周岁以上”“年满18周岁”
    const cleanedLine = line.replace(/(?:年满|满)?18\s*周?岁以上/g, '');
    const caps = [
      ...cleanedLine.matchAll(/(\d{2})\s*周?岁(?:以下|及以下|以内)/g),
      ...cleanedLine.matchAll(/年龄不超过\s*(\d{2})\s*周?岁/g),
    ];
    for (const c of caps) {
      const n = Number(c[1]);
      if (n >= 24 && n <= 55) {
        // 仅检查当前分句内的前缀，彻底防止“本科35岁，博士40岁”跨逗号串句！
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
        // 若出现多个通用上限，取最大（最宽松）避免误杀
        if (maxAge === null || n > maxAge) maxAge = n;
      }
    }
  }
  if (maxAge === null && maxAgeMaster && minEducation === 'master') maxAge = maxAgeMaster;
  if (maxAge === null && maxAgeDoctor && minEducation === 'doctor') maxAge = maxAgeDoctor;

  let ageText = '';
  if (maxAge) {
    const relaxMax = Math.max(maxAgeMaster || 0, maxAgeDoctor || 0);
    ageText = relaxMax > maxAge ? `≤${maxAge}岁(硕博至${relaxMax})` : `≤${maxAge}周岁`;
  }

  // ==================== 3. 应届 / 往届限制 ====================
  const freshGradYears: number[] = [];
  const yMatches = condText.matchAll(/(202[5-8])\s*届/g);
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
      /(?:仅限|限)[^。；;\n]{0,12}(?:202[5-8]届)?应届(?:高校)?毕业生/.test(condText)) &&
    !hasSocialOpen;

  const freshGradOnly = strongFreshOnly;
  const gradText = freshGradOnly
    ? freshGradYears.length > 0
      ? `限${freshGradYears.join('/')}届应届`
      : '限应届毕业生'
    : '';

  // ==================== 4. 政治面貌 ====================
  const politicalRequired: 'cpc' | null =
    /(?:须为|要求|仅限|限)[^。；;\n]{0,8}中共党员|政治面貌[：:]\s*中共党员/.test(condText) &&
    !/(部分岗位|共青团员|群众|不限)/.test(condText.slice(0, 1200))
      ? 'cpc'
      : null;

  // ==================== 5. 公告级工作年限（支持数字与中文数字，多岗取最低避免高管岗误杀初级岗） ====================
  let minWorkYears: number | null = null;
  if (!hasTableInBody) {
    const workMatches = [
      ...condText.matchAll(
        /(?:具备|具有|须有|需有|要求|拥有|不少于)?[^。；;\n]{0,8}(\d{1,2}|[一二两三四五六七八九十])\s*年(?:及以上|以上)[^。；;\n]{0,16}(?:工作经[历验]|从业经[历验]|行业经[历验]|销售经[历验]|财务经[历验]|审计经[历验]|管理经[历验]|相关经[历验]|基层工作)/g
      ),
      ...condText.matchAll(
        /不少于\s*(\d{1,2}|[一二两三四五六七八九十])\s*年[^。；;\n]{0,14}(?:工作|行业|相关|财务|销售|管理)?经[历验]/g
      ),
    ];
    for (const mWork of workMatches) {
      const ctx = condText.slice(Math.max(0, (mWork.index || 0) - 20), (mWork.index || 0) + 50);
      if (/(部分岗位|相关岗位|相应岗位|详见岗位表|管理岗|主管|经理|总监|部长|高级)/.test(ctx)) continue;
      const wy = parseSmallNumber(mWork[1]);
      if (wy !== null && wy >= 1 && wy <= 15) {
        if (minWorkYears === null || wy < minWorkYears) minWorkYears = wy;
      }
    }
  }

  const specialAudience = detectSpecialAudience(title, condText);

  // ==================== 6. 户籍要求 ====================
  const hukouRequired: string[] = [];
  if (!/(不限户籍|户籍不限|不限生源)/.test(condText)) {
    const mHk = condText.match(/(?:仅限|限|具有)([\u4e00-\u9fa5]{2,5}?)(?:市|县|区|省)?(?:常住)?户籍/);
    if (mHk && mHk[1]) {
      const place = mHk[1].replace(/本$/, '');
      if (place === '山东' || SHANDONG_REGIONS.some((r) => place.includes(r.city))) {
        hukouRequired.push(place);
      }
    }
  }

  // ==================== 7. 性别 ====================
  let genderRequired: 'male' | 'female' | null = null;
  if (/(?:仅限|限)男性/.test(condText) && !/女性/.test(condText)) genderRequired = 'male';
  else if (/(?:仅限|限)女性/.test(condText) && !/男性/.test(condText)) genderRequired = 'female';

  // ==================== 8. 公告级证书 ====================
  const certsRequired = detectRequiredCerts(condText);

  // ==================== 9. 正文专业关键词与“不限专业” ====================
  const unlimitedMajor =
    /(?:专业不限|不限专业|无专业限制|不限制专业)/.test(condText) &&
    !/(部分岗位不限专业|详见岗位表|详见招聘计划表|详见.{0,8}汇总表|详见.{0,8}需求表|详见附件|见附件)/.test(condText);

  const majorsMentioned: string[] = [];
  const majorProbe = condText.slice(0, 2200);
  if (!unlimitedMajor) {
    // 优先查“专业要求：...”或“招收XX、XX专业”片段，先剥离“高等教育学历/教育部学历/高等教育学位”防误命中“教育学”！
    const stripEduMetaNoise = (txt: string) =>
      txt.replace(
        /(?:高等教育(?:阶段|学历|学位)|教育部(?:学历|学位|留学)|国民教育(?:学历|序列)|成人教育学历|继续教育学历|教育学历|教育学位|职业教育|义务教育|学前教育阶段)/g,
        ''
      );
    const majorLines = conditionLines.filter((l) => /专业|学科|类/.test(l) && l.length < 220);
    const scanText = stripEduMetaNoise(majorLines.length > 0 ? majorLines.join(' ') : majorProbe);
    for (const entry of MAJOR_TAXONOMY) {
      if (scanText.includes(entry.category) && !majorsMentioned.includes(entry.category)) {
        majorsMentioned.push(entry.category);
      } else {
        for (const m of entry.majors) {
          if (m.length >= 3 && scanText.includes(m) && !majorsMentioned.includes(m)) {
            if (m === '教育学' && !/教育学(?![历位校生院厅部])/.test(scanText)) continue;
            majorsMentioned.push(m);
            break;
          }
        }
      }
      if (majorsMentioned.length >= 6) break;
    }
  }

  // ==================== 10. 卡片展示精炼门槛标签 & 原文依据摘录 ====================
  const cardBadges: string[] = [];
  if (educationText) cardBadges.push(educationText);
  if (titleText) cardBadges.push(titleText);
  if (ageText) cardBadges.push(ageText);
  if (gradText) cardBadges.push(gradText);
  if (politicalRequired === 'cpc') cardBadges.push('限中共党员');
  if (minWorkYears) cardBadges.push(`需${minWorkYears}年+经验`);
  if (hukouRequired.length) cardBadges.push(`限${hukouRequired[0]}户籍`);
  if (certsRequired.length) cardBadges.push(`需${certsRequired[0]}`);
  if (unlimitedMajor) cardBadges.push('不限专业');
  else if (majorsMentioned.length > 0 && majorsMentioned.length <= 3) {
    cardBadges.push(`专业:${majorsMentioned.slice(0, 2).join('/')}`);
  }

  const rawExcerpts: string[] = [];
  for (const l of conditionLines.slice(1)) {
    if (
      l.length >= 10 &&
      l.length <= 160 &&
      /(学历|本科|硕士|博士|职称|正高|副高|周岁|应届|党员|专业|工作经|证书|户籍)/.test(l)
    ) {
      rawExcerpts.push(l);
      if (rawExcerpts.length >= 3) break;
    }
  }

  return {
    minEducation,
    educationText,
    requireFullTime,
    minTitle,
    titleText,
    titleOrEducation,
    educationOrTitle,
    maxAge,
    maxAgeMaster,
    maxAgeDoctor,
    maxAgeAssociateSenior,
    maxAgeSenior,
    ageText,
    freshGradOnly,
    freshGradYears,
    gradText,
    politicalRequired,
    minWorkYears,
    hukouRequired,
    genderRequired,
    certsRequired,
    majorsMentioned,
    unlimitedMajor,
    specialAudience,
    cardBadges: cardBadges.slice(0, 5),
    rawExcerpts,
    hasTableInBody,
    parsedAt: new Date().toISOString(),
  };
}

/**
 * 合并来自岗位表正文（如 Word/PDF 简章附件）的补充门槛，不破坏已有准确字段
 */
export function mergeRequirements(
  base: AnnouncementRequirements,
  extra: AnnouncementRequirements
): AnnouncementRequirements {
  // 合并最低学历时取更宽松的一方，避免附件里单条博士说明把整篇本硕简章覆盖成限博士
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
  const maxAge = base.maxAge || extra.maxAge;
  const maxAgeMaster = base.maxAgeMaster || extra.maxAgeMaster;
  const maxAgeDoctor = base.maxAgeDoctor || extra.maxAgeDoctor;
  const ageText = base.ageText || extra.ageText;
  const freshGradOnly = base.freshGradOnly || extra.freshGradOnly;
  const freshGradYears = base.freshGradYears.length ? base.freshGradYears : extra.freshGradYears;
  const gradText = base.gradText || extra.gradText;
  const politicalRequired = base.politicalRequired || extra.politicalRequired;
  const minWorkYears = base.minWorkYears || extra.minWorkYears;
  const hukouRequired = base.hukouRequired.length ? base.hukouRequired : extra.hukouRequired;
  const genderRequired = base.genderRequired || extra.genderRequired;
  const certsRequired = [...new Set([...base.certsRequired, ...extra.certsRequired])].slice(0, 4);
  const majorsMentioned = [...new Set([...base.majorsMentioned, ...extra.majorsMentioned])].slice(0, 6);
  const unlimitedMajor = base.unlimitedMajor || extra.unlimitedMajor;
  const specialAudience = [...new Set([...(base.specialAudience || []), ...(extra.specialAudience || [])])];
  const cardBadges = [...new Set([...base.cardBadges, ...extra.cardBadges])].slice(0, 5);
  const rawExcerpts = [...new Set([...base.rawExcerpts, ...extra.rawExcerpts])].slice(0, 3);

  return {
    minEducation,
    educationText,
    requireFullTime: base.requireFullTime || extra.requireFullTime,
    minTitle: base.minTitle || extra.minTitle || null,
    titleText: base.titleText || extra.titleText || '',
    titleOrEducation: base.titleOrEducation || extra.titleOrEducation || null,
    educationOrTitle: base.educationOrTitle || extra.educationOrTitle || null,
    maxAge,
    maxAgeMaster,
    maxAgeDoctor,
    maxAgeAssociateSenior: base.maxAgeAssociateSenior || extra.maxAgeAssociateSenior || null,
    maxAgeSenior: base.maxAgeSenior || extra.maxAgeSenior || null,
    ageText,
    freshGradOnly,
    freshGradYears,
    gradText,
    politicalRequired,
    minWorkYears,
    hukouRequired,
    genderRequired,
    certsRequired,
    majorsMentioned,
    unlimitedMajor,
    specialAudience,
    cardBadges,
    rawExcerpts,
    hasTableInBody: base.hasTableInBody || extra.hasTableInBody,
    tableCoverage: base.tableCoverage || extra.tableCoverage,
    parsedAt: new Date().toISOString(),
  };
}
