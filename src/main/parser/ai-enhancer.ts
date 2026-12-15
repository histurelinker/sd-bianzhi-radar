import {
  AiEligibilityReview,
  Announcement,
  AppSettings,
  CandidateProfile,
  EmploymentCategory,
} from '../../shared/types';
import { calculateAgeYears, EDU_LABEL, TITLE_LABEL } from '../../shared/matcher';
import { computeRegistrationStatus } from './deadline';

export interface AiRefineResult {
  regStartAt?: string | null;
  regEndAt?: string | null;
  isRolling?: boolean;
  primaryCategory?: EmploymentCategory;
  summary?: string;
}

/**
 * 可选免费大模型疑难公告增强（支持任意 OpenAI 兼容接口：DeepSeek / 智谱 / 硅基流动 / Gemini 等）
 * 不配置时完全不调用，100% 离线本地运行。
 */
export async function refineAmbiguousNoticeWithAI(
  title: string,
  plainText: string,
  publishDate: string,
  settings: AppSettings
): Promise<AiRefineResult | null> {
  if (!settings.aiEnabled || !settings.aiApiKey?.trim() || !settings.aiBaseUrl?.trim()) {
    return null;
  }

  const endpoint = settings.aiBaseUrl.replace(/\/+$/, '') + '/chat/completions';
  const prompt = [
    '你是山东体制内与国企招聘公告解析助手。请阅读下面公告并严格返回一段 JSON（不要 Markdown 代码块）：',
    '{"regStartAt":"YYYY-MM-DD HH:mm 或 null","regEndAt":"YYYY-MM-DD HH:mm 或 null","isRolling":false,"primaryCategory":"civil_servant|public_official|control_quota|talent_intro|soe_direct|grassroots|contract_dispatch","summary":"30字以内大白话摘要"}',
    '注意：不要把“年龄计算截止日期”当成报名截止时间。',
    `发布日期：${publishDate}`,
    `公告标题：${title}`,
    `公告正文节选：\n${plainText.slice(0, 2600)}`,
  ].join('\n');

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.aiApiKey.trim()}`,
      },
      body: JSON.stringify({
        model: settings.aiModel || 'deepseek-chat',
        temperature: 0.1,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data?.choices?.[0]?.message?.content?.trim();
    if (!content) return null;
    const jsonStr = content.replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(jsonStr) as AiRefineResult;
    // 验证时间格式合法性
    if (parsed.regEndAt && !/^\d{4}-\d{2}-\d{2}/.test(parsed.regEndAt)) {
      parsed.regEndAt = null;
    }
    if (parsed.regStartAt && !/^\d{4}-\d{2}-\d{2}/.test(parsed.regStartAt)) {
      parsed.regStartAt = null;
    }
    // 顺手校验是否可算出状态
    computeRegistrationStatus(parsed.regStartAt || null, parsed.regEndAt || null, !!parsed.isRolling);
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 可选「让 AI 帮我逐条核对这篇公告」按需复核（仅当用户自己在设置中填写了大模型密钥且手动点击时触发）
 */
export async function reviewAnnouncementEligibilityWithAI(
  announcement: Announcement,
  plainText: string,
  profile: CandidateProfile,
  settings: AppSettings,
  cacheMeta?: { profileHash?: string; contentHash?: string }
): Promise<AiEligibilityReview> {
  if (!settings.aiEnabled || !settings.aiApiKey?.trim() || !settings.aiBaseUrl?.trim()) {
    throw new Error('请先在右上角「设置」中开启并填写免费的 AI 接口密钥，再使用一键 AI 复核');
  }

  const age = calculateAgeYears(profile.birthYearMonth);
  const profileLines = [
    `学历：${profile.education ? EDU_LABEL[profile.education] : '未填写'}${profile.fullTime ? '（全日制）' : '（非全日制）'}${profile.hasDegree ? '有学位证' : '无学位证'}`,
    `个人职称：${profile.professionalTitle ? TITLE_LABEL[profile.professionalTitle] : '未填写'}`,
    `所学专业：${profile.majors.length ? profile.majors.join('、') : '未填写'}`,
    `年龄：${age !== null ? `${age}周岁（出生${profile.birthYearMonth}）` : '未填写'}`,
    `毕业状态：${
      profile.gradStatus === 'fresh_current'
        ? `当届应届生${profile.gradYear ? `（${profile.gradYear}届）` : ''}`
        : profile.gradStatus === 'fresh_grace'
        ? '择业期内未落实工作单位'
        : profile.gradStatus === 'experienced'
        ? '社会往届人员'
        : '未填写'
    }`,
    `政治面貌：${
      profile.politicalStatus === 'cpc'
        ? '中共党员（含预备）'
        : profile.politicalStatus === 'league'
        ? '共青团员'
        : profile.politicalStatus === 'mass'
        ? '群众'
        : '未填写'
    }`,
    profile.workYears !== null ? `工作年限：${profile.workYears}年` : '',
    profile.certificates.length ? `持有证书：${profile.certificates.join('、')}` : '',
    profile.hukouCity ? `户籍/生源地：${profile.hukouCity}` : '',
    profile.gender ? `性别：${profile.gender === 'male' ? '男' : '女'}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const posPreview = (announcement.positions || [])
    .slice(0, 45)
    .map(
      (p) =>
        `[${p.rowIndex}] ${p.unit}｜${p.postName}｜学历:${p.education}｜职称:${p.professionalTitle || '-'}｜专业:${p.major}｜经验:${p.workExp || '-'}｜年龄:${p.age}｜面貌:${p.political || '-'}｜其他:${p.other.slice(0, 160)}`
    )
    .join('\n');

  const prompt = [
    '你是资深山东考编/国企报名资格初审顾问。请对照下面的考生条件与招聘公告/岗位表，用通俗大白话判断该考生是否可以报考。',
    '重要原则：如果专业要求属于该考生专业所属的一级大类（如软件工程可报计算机类），应判定为符合；如果不确定则判 maybe，严禁编造不存在的条件。',
    '请严格只返回一段 JSON（不要 Markdown 代码块）：',
    '{"verdict":"match|maybe|mismatch","summary":"一句话核心结论（30字以内）","reasons":["逐条核对说明，最多4条"],"suggestedPositions":["最推荐报的具体岗位名，没有则为空数组"]}',
    '',
    '【考生条件】',
    profileLines,
    '',
    `【公告标题】${announcement.title}`,
    `【所属地区】${announcement.city} ${announcement.county || ''}`,
    `【公告正文节选】\n${plainText.slice(0, 3200)}`,
    posPreview ? `\n【已解析岗位表明细（按相关性优先，前45行）】\n${posPreview.slice(0, 4200)}` : '',
  ].join('\n');

  const endpoint = settings.aiBaseUrl.replace(/\/+$/, '') + '/chat/completions';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.aiApiKey.trim()}`,
      },
      body: JSON.stringify({
        model: settings.aiModel || 'deepseek-chat',
        temperature: 0.1,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      throw new Error(`AI 接口返回状态 ${res.status}，请检查密钥或额度`);
    }
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data?.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error('AI 未返回有效内容');
    const jsonStr = content.replace(/^```json\s*/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(jsonStr) as {
      verdict?: string;
      summary?: string;
      reasons?: string[];
      suggestedPositions?: string[];
    };
    const verdict =
      parsed.verdict === 'match' || parsed.verdict === 'mismatch' ? parsed.verdict : 'maybe';
    return {
      verdict,
      summary: String(parsed.summary || 'AI 已完成核对，请结合下方说明查看').slice(0, 80),
      reasons: Array.isArray(parsed.reasons) ? parsed.reasons.map(String).slice(0, 5) : [],
      suggestedPositions: Array.isArray(parsed.suggestedPositions)
        ? parsed.suggestedPositions.map(String).slice(0, 5)
        : [],
      checkedAt: new Date().toISOString(),
      profileHash: cacheMeta?.profileHash,
      contentHash: cacheMeta?.contentHash,
      model: settings.aiModel || 'deepseek-chat',
    };
  } finally {
    clearTimeout(timer);
  }
}
