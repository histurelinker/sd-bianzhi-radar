import {
  AnnouncementRequirements,
  EducationLevel,
  ProfessionalTitleLevel,
} from '../../shared/types';
import { SHANDONG_REGIONS } from '../../shared/shandong-regions';
import {
  detectMinTitleFromText,
  detectRequiredCerts,
  EDU_LABEL,
  EDU_RANK,
  TITLE_LABEL,
  TITLE_RANK,
} from '../../shared/matcher';
import { MAJOR_TAXONOMY } from '../../shared/major-taxonomy';

// 识别招聘条件段落锚点
const CONDITION_SECTION_RE =
  /(招聘条件|应聘条件|报考条件|报名条件|资格条件|基本条件|岗位条件|任职资格|引进条件|选聘条件|招聘对象|招录对象|学历|专业要求|年龄)/;

// 避免把无关的“退费/公示/联系方式”误当门槛
const NOISE_LINE_RE = /(举报电话|咨询电话|监督电话|技术支持|温馨提示|缴费标准|笔试科目|面试形式)/;

/**
 * 从公告标题与结构化正文提取通用资格门槛（纯本地离线、防误杀保守原则）
 */
export function extractAnnouncementRequirements(
  title: string,
  lines: string[],
  hasTableInBody = false
): AnnouncementRequirements {
  const fullText = `${title}\n${lines.join('\n')}`;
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
      blockBudget = 16;
    } else if (/^(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)\s*(?:报名|考试|笔试|面试|体检|考察|公示|待遇|纪律)/.test(line)) {
      inCondBlock = false;
    }
    if (inCondBlock && blockBudget > 0 && !NOISE_LINE_RE.test(line)) {
      conditionLines.push(line);
      blockBudget -= 1;
    } else if (
      /(周岁以下|周岁以内|学历|学位|职称|正高|副高|高级专业技术|中级专业技术|教授|主任医师|应届|往届|党员|工作经历|工作年限|户籍|生源|不限专业|专业要求)/.test(
        line
      ) &&
      !NOISE_LINE_RE.test(line)
    ) {
      conditionLines.push(line);
    }
  }
  const condText = conditionLines.join('\n');

  // ==================== 1. 学历门槛（取公告允许的最低学历，防止多岗位公告被“博士”误杀） ====================
  const eduCandidates = new Set<EducationLevel>();

  // 标题强信号：整篇就是博士/博士后/硕士专场
  const titleOnlyDoctor =
    /(博士研究生|博士后|博士人才|高层次人才及博士|招收博士)/.test(title) &&
    !/(硕士|本科|大专|专科)/.test(title);
  const titleOnlyMaster =
    /(硕士研究生|研究生以上)/.test(title) && !/(本科|大专|专科)/.test(title);

  // 逐行扫描学历资格条款
  for (const line of conditionLines) {
    if (!/(学历|学位|大专|专科|本科|硕士|博士|研究生)/.test(line)) continue;
    // 忽略纯待遇/放宽年龄条款（如“博士研究生年龄可放宽至45周岁”“博士给予安家费”）
    if (/(安家费|补贴|津贴|放宽|免笔试|直接面试|生活补助)/.test(line) && !/(具有|具备|须为|应为|要求|限|以上学历)/.test(line)) {
      continue;
    }
    if (/(大专及以上|专科及以上|大学专科|大专学历|高职|中专及以上)/.test(line)) {
      eduCandidates.add('college');
    }
    if (/(本科及以上|大学本科|本科学历|学士及以上|本科、硕士|本科及硕士)/.test(line)) {
      eduCandidates.add('bachelor');
    }
    if (/(硕士研究生及以上|硕士及以上|研究生及以上学历|硕士学历|具有硕士)/.test(line)) {
      eduCandidates.add('master');
    }
    if (/(博士研究生|博士学历|具有博士|博士学位|博士后)/.test(line)) {
      eduCandidates.add('doctor');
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

  // 二次校验：若标题明确写“博士研究生工作人员公告”且正文也未出现本科/大专/硕士可报表述，确认 minEducation='doctor'
  if (titleOnlyDoctor && !/(大专及以上|本科及以上|硕士及以上|硕士研究生及以上)/.test(condText)) {
    minEducation = 'doctor';
  }

  const requireFullTime =
    /(?:具有|须为|要求|限).{0,10}全日制(?:普通)?(?:高校|高等|大学|本科|研究生|学历)/.test(condText) &&
    !/(非全日制|不限全日制|同等对待|同等享受)/.test(condText);

  const educationText = minEducation
    ? minEducation === 'doctor'
      ? '限博士研究生'
      : `${requireFullTime ? '全日制' : ''}${EDU_LABEL[minEducation]}及以上`
    : '';

  // ==================== 1.5 个人职称门槛（正高 / 副高 / 中级，保守防误杀混合岗位公告） ====================
  let minTitle: ProfessionalTitleLevel | null = null;
  let titleOrEducation: EducationLevel | null = null;
  const hasLowerOpenPosts = /(?:初级岗位|初级综合类|初级专业技术|面向高校毕业生|应届毕业生|无职称要求|不限职称|中初级)/.test(
    condText
  );

  // 标题直接标明“高级专业技术岗位 / 正高级 / 副高级 / 中级岗位”
  const titleHeadRes = detectMinTitleFromText(title, false);
  if (titleHeadRes.minTitle && !hasLowerOpenPosts) {
    minTitle = titleHeadRes.minTitle;
    titleOrEducation = titleHeadRes.orEducation;
  }

  // 扫描正文资格条件条款，取最宽松（最低）档职称，避免“中级及高级岗位”误判成纯高级
  if (!hasLowerOpenPosts) {
    const foundTitles: { lv: ProfessionalTitleLevel; orEdu: EducationLevel | null }[] = [];
    for (const line of conditionLines) {
      if (!/(正高|副高|高级职称|高级专业技术|中级职称|中级专业技术|教授|主任医师|副主任医师|高级工程师)/.test(line)) {
        continue;
      }
      // 忽略“放宽至XX岁 / 安家费 / 优先 / 部分岗位 / 相应岗位”非全篇硬门槛句
      if (/(放宽|安家费|补贴|津贴|优先|部分岗位|相应岗位|中级岗位.*?高级岗位|高级岗位.*?年龄)/.test(line)) {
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
        // 如果该子句紧跟在“博士/中级职称/高级职称放宽”之后，不拉高普通本科上限
        const prefix = cleanedLine.slice(Math.max(0, (c.index || 0) - 18), c.index || 0);
        if (/(博士|高级职称|副高|正高|急需紧缺)/.test(prefix)) {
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

  // ==================== 5. 公告级工作年限（多岗公告若含多档年限，取最低避免高管岗误杀初级岗） ====================
  let minWorkYears: number | null = null;
  if (!hasTableInBody) {
    const workMatches = [
      ...condText.matchAll(
        /(?:具备|具有|须有|需有|要求)[^。；;\n]{0,10}(\d{1,2})\s*年以上[^。；;\n]{0,12}(?:工作经历|工作经验|基层工作|从业经验)/g
      ),
    ];
    for (const mWork of workMatches) {
      const ctx = condText.slice(Math.max(0, (mWork.index || 0) - 20), (mWork.index || 0) + 45);
      if (/(部分岗位|相关岗位|相应岗位|详见岗位表|管理岗|主管|经理|总监|部长|高级)/.test(ctx)) continue;
      const wy = Number(mWork[1]);
      if (wy >= 1 && wy <= 10) {
        if (minWorkYears === null || wy < minWorkYears) minWorkYears = wy;
      }
    }
  }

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
    !/(部分岗位不限专业|详见岗位表)/.test(condText);

  const majorsMentioned: string[] = [];
  const majorProbe = condText.slice(0, 2200);
  if (!unlimitedMajor) {
    // 优先查“专业要求：...”或“招收XX、XX专业”片段
    const majorLines = conditionLines.filter((l) => /专业|学科|类/.test(l) && l.length < 220);
    const scanText = majorLines.length > 0 ? majorLines.join(' ') : majorProbe;
    for (const entry of MAJOR_TAXONOMY) {
      if (scanText.includes(entry.category) && !majorsMentioned.includes(entry.category)) {
        majorsMentioned.push(entry.category);
      } else {
        for (const m of entry.majors) {
          if (m.length >= 3 && scanText.includes(m) && !majorsMentioned.includes(m)) {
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
  const minEducation = base.minEducation || extra.minEducation;
  const educationText = base.educationText || extra.educationText;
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
  const cardBadges = [...new Set([...base.cardBadges, ...extra.cardBadges])].slice(0, 5);
  const rawExcerpts = [...new Set([...base.rawExcerpts, ...extra.rawExcerpts])].slice(0, 3);

  return {
    minEducation,
    educationText,
    requireFullTime: base.requireFullTime || extra.requireFullTime,
    minTitle: base.minTitle || extra.minTitle || null,
    titleText: base.titleText || extra.titleText || '',
    titleOrEducation: base.titleOrEducation || extra.titleOrEducation || null,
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
    cardBadges,
    rawExcerpts,
    hasTableInBody: base.hasTableInBody || extra.hasTableInBody,
    parsedAt: new Date().toISOString(),
  };
}
