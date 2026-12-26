import {
  AiEligibilityReview,
  Announcement,
  AppSettings,
  CandidateProfile,
  EmploymentCategory,
  PositionRow,
} from '../../shared/types';
import { assertPublicHttpUrl } from '../security/net-guard';

const VALID_CATEGORIES = new Set<EmploymentCategory>([
  'civil_servant',
  'public_official',
  'control_quota',
  'talent_intro',
  'soe_direct',
  'grassroots',
  'contract_dispatch',
]);

export interface AiParsedAnnouncement {
  regStartAt: string | null;
  regEndAt: string | null;
  isRolling: boolean;
  primaryCategory: EmploymentCategory | null;
  headcount: number | null;
  summary: string;
}

/**
 * 容错提取模型输出中的 JSON（自动剥离 DeepSeek/QwQ `<think>...</think>` 与前后说明文字 P1-5）
 */
export function extractJsonObjectFromModelText(raw: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string') return null;
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim();

  // 依次扫描所有顶层平衡 {...} 片段（若前置说明含 "{专业不限}" 等非 JSON 花括号，继续向后找真正 JSON）
  let searchFrom = 0;
  while (searchFrom < stripped.length) {
    const start = stripped.indexOf('{', searchFrom);
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let matchedEnd = -1;
    for (let i = start; i < stripped.length; i += 1) {
      const ch = stripped[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else {
        if (ch === '"') inString = true;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) {
            matchedEnd = i;
            break;
          }
        }
      }
    }
    if (matchedEnd < 0) {
      searchFrom = start + 1;
      continue;
    }
    try {
      const parsed = JSON.parse(stripped.slice(start, matchedEnd + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // continue searching next '{'
    }
    searchFrom = start + 1;
  }
  return null;
}

/**
 * 规范化 AI 返回的日期时间串（纯 YYYY-MM-DD 自动补 23:59 / 09:00，并校验公历合法性拒绝 2026-02-30）
 */
function normalizeAiDateTime(val: unknown, isEnd: boolean): string | null {
  if (typeof val !== 'string') return null;
  const s = val.trim();
  if (!s) return null;
  const m = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:[日号\sT]+(\d{1,2}):(\d{1,2}))?/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2015 || y > 2035 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  let hh = m[4] !== undefined ? Number(m[4]) : isEnd ? 23 : 9;
  let mm = m[5] !== undefined ? Number(m[5]) : isEnd ? 59 : 0;
  if (hh === 24 && mm === 0) {
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} 24:00`;
  }
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/**
 * 关键词窗口截取：精准抽取“报名时间/资格条件/聘用待遇”核心段，避免盲切前 2600 字漏掉中后段报名时间（P1-5）
 */
function buildFocusedExcerpt(plainText: string, maxChars = 3200): string {
  if (plainText.length <= maxChars) return plainText;
  const head = plainText.slice(0, 1200);
  const rest = plainText.slice(1200);
  const keywords = ['报名时间', '网上报名', '报名方式', '截止', '招聘条件', '资格条件', '应聘条件', '聘用', '备案制'];
  const snippets: string[] = [];
  for (const kw of keywords) {
    const idx = rest.indexOf(kw);
    if (idx >= 0) {
      const start = Math.max(0, idx - 120);
      const end = Math.min(rest.length, idx + 420);
      const seg = rest.slice(start, end).trim();
      if (seg && !snippets.some((s) => s.includes(seg.slice(0, 40)))) {
        snippets.push(seg);
      }
    }
    if (snippets.join('\n...\n').length >= maxChars - 1200) break;
  }
  const merged = snippets.length > 0 ? `${head}\n...\n${snippets.join('\n...\n')}` : plainText.slice(0, maxChars);
  return merged.slice(0, maxChars);
}

async function callChatCompletion(
  settings: AppSettings,
  prompt: string,
  timeoutMs = 18000,
  maxTokens = 400
): Promise<string | null> {
  if (!settings.aiEnabled || !settings.aiApiKey?.trim() || !settings.aiBaseUrl?.trim()) {
    return null;
  }
  const baseUrl = settings.aiBaseUrl.replace(/\/+$/, '');
  const endpoint = `${baseUrl}/chat/completions`;
  assertPublicHttpUrl(endpoint, true);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // 禁止自动跟随重定向（防止 302 SSRF 至内网或跨源泄漏 Authorization Bearer 密钥）
    const res = await fetch(endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.aiApiKey.trim()}`,
      },
      body: JSON.stringify({
        model: settings.aiModel || 'deepseek-chat',
        temperature: 0.1,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) return null;
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function testAiConnection(
  baseUrl: string,
  apiKey: string,
  model: string
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const t0 = Date.now();
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase || !apiKey.trim()) {
    return { ok: false, latencyMs: 0, message: '请先填写接口地址与密钥' };
  }
  const endpoint = `${cleanBase}/chat/completions`;
  try {
    assertPublicHttpUrl(endpoint, true);
  } catch (e) {
    return { ok: false, latencyMs: 0, message: (e as Error).message };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: model.trim() || 'deepseek-chat',
        max_tokens: 16,
        temperature: 0,
        messages: [{ role: 'user', content: '回复 OK' }],
      }),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - t0;
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        latencyMs,
        message: `连接失败 (HTTP ${res.status})：接口返回重定向，为保护密钥已中止，请核对最终 HTTPS 接口地址`,
      };
    }
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      return {
        ok: false,
        latencyMs,
        message: `连接失败 (HTTP ${res.status})：${errBody.slice(0, 120) || '请检查密钥或模型名称'}`,
      };
    }
    return { ok: true, latencyMs, message: `连接成功（耗时 ${latencyMs}ms），AI 助手可正常使用！` };
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      message: `网络请求失败：${e instanceof Error ? e.message : String(e)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function refineAmbiguousNoticeWithAI(
  title: string,
  plainText: string,
  publishDate: string,
  settings: AppSettings
): Promise<AiParsedAnnouncement | null> {
  const excerpt = buildFocusedExcerpt(plainText, 3000);
  const prompt = `你是山东省公职与国企招聘公告解析专家。请根据以下公告标题和正文，严格返回单个 JSON 对象（不要任何 Markdown 代码块或多余解释）：
{
  "regStartAt": "YYYY-MM-DD HH:mm 或 null",
  "regEndAt": "YYYY-MM-DD HH:mm 或 null",
  "isRolling": true或false,
  "primaryCategory": "civil_servant|public_official|control_quota|talent_intro|soe_direct|grassroots|contract_dispatch",
  "headcount": 整数或null,
  "summary": "用1句大白话说明招什么单位、什么编制、主要学历/专业要求和报名截止时间，不超过55字"
}
注意：绝对不要把“年龄计算截止日期”或“工作年限截止日期”当成报名截止时间。
发文日期：${publishDate}
公告标题：${title}
公告关键段落：
${excerpt}`;

  const content = await callChatCompletion(settings, prompt, 15000, 320);
  if (!content) return null;
  const parsed = extractJsonObjectFromModelText(content);
  if (!parsed) return null;

  const rawCat = typeof parsed.primaryCategory === 'string' ? (parsed.primaryCategory as EmploymentCategory) : null;
  const primaryCategory = rawCat && VALID_CATEGORIES.has(rawCat) ? rawCat : null;

  return {
    regStartAt: normalizeAiDateTime(parsed.regStartAt, false),
    regEndAt: normalizeAiDateTime(parsed.regEndAt, true),
    isRolling: Boolean(parsed.isRolling),
    primaryCategory,
    headcount: typeof parsed.headcount === 'number' && parsed.headcount > 0 ? Math.round(parsed.headcount) : null,
    summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 100) : '',
  };
}

function summarizeCandidateForPrompt(profile: CandidateProfile): string {
  const eduMap: Record<string, string> = {
    college: '大专',
    bachelor: '本科',
    master: '硕士研究生',
    doctor: '博士研究生',
  };
  const titleMap: Record<string, string> = {
    none: '无职称',
    junior: '初级职称',
    intermediate: '中级职称',
    associate_senior: '副高级职称',
    senior: '正高级职称',
  };
  const gradMap: Record<string, string> = {
    fresh_current: `当届应届生${profile.gradYear ? `(${profile.gradYear}届)` : ''}`,
    fresh_grace: '择业期内往届毕业生（毕业2年内）',
    experienced: '社会往届人员',
  };
  const polMap: Record<string, string> = {
    cpc_full: '中共正式党员',
    cpc_probationary: '中共预备党员',
    cpc_unconfirmed: '中共党员（含预备）',
    cpc: '中共党员（含预备）',
    league: '共青团员',
    mass: '群众',
  };
  const tierMap: Record<string, string> = {
    double_first_class: '双一流高校',
    '985': '985工程高校',
    '211': '211工程高校',
    ordinary: '普通本科/高校',
  };
  const specialIdMap: Record<string, string> = {
    veteran: '退役大学生士兵',
    grassroots_service: '服务基层项目人员（三支一扶/西部计划等）',
    public_funded_grad: '公费师范/医/农科毕业生',
    disabled: '残疾人专项',
  };
  return [
    `最高学历：${eduMap[profile.education] || '未填'}（${profile.fullTime ? '全日制' : '非全日制'}，${profile.hasDegree ? '有相应学位' : '无学位'}）`,
    profile.priorEducations?.length
      ? `前置学历：${profile.priorEducations.map((pe) => `${eduMap[pe.level]}-${pe.major}`).join('、')}`
      : '',
    `个人职称：${titleMap[profile.professionalTitle] || '未填'}`,
    `所学专业：${profile.majors.join('、') || '未填'}`,
    `出生年月：${profile.birthYearMonth || '未填'}`,
    `毕业状态：${gradMap[profile.gradStatus] || '未填'}`,
    `政治面貌：${polMap[profile.politicalStatus] || '未填'}`,
    profile.workYears !== null ? `工作年限：${profile.workYears}年` : '',
    profile.certificates.length ? `已持证书：${profile.certificates.join('、')}` : '',
    profile.explicitMissingCerts?.length ? `明确未持证书：${profile.explicitMissingCerts.join('、')}` : '',
    profile.hukouCity ? `户籍地：${profile.hukouCity}${profile.hukouCounty ? '·' + profile.hukouCounty : ''}` : '',
    profile.originCity ? `生源地：${profile.originCity}` : '',
    profile.universityTier ? `毕业院校层次：${tierMap[profile.universityTier] || profile.universityTier}` : '',
    profile.specialIdentities?.length
      ? `专项身份：${profile.specialIdentities.map((id) => specialIdMap[id] || id).join('、')}`
      : '',
    profile.excludeKeywords?.length ? `本人主动排除的关键词：${profile.excludeKeywords.join('、')}` : '',
    profile.gender ? `性别：${profile.gender === 'male' ? '男' : '女'}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function summarizePositionsForPrompt(positions: PositionRow[]): string {
  if (!positions.length) return '（未拆出分列岗位表，请结合正文与附件完整度判断）';
  return positions
    .slice(0, 35)
    .map(
      (p, i) =>
        `${i + 1}. [${p.unit || '-'}] ${p.postName} | 学历:${p.education || '-'} | 职称:${p.professionalTitle || '-'} | 专业:${p.major || '-'} | 年龄:${p.age || '-'} | 身份:${p.gradStatus || '-'} | 其他:${p.other.slice(0, 80) || '-'}`
    )
    .join('\n');
}

/**
 * 可选按需 AI 资格逐条复核（显式告知 tableCoverage 防未拆全时误判 mismatch P1-5）
 */
export async function reviewEligibilityWithAI(
  announcement: Announcement,
  plainText: string,
  profile: CandidateProfile,
  settings: AppSettings
): Promise<AiEligibilityReview | null> {
  const coverage = announcement.requirements?.tableCoverage || 'unknown';
  const prompt = `你是山东省公务员/事业编/国企资格审查助手。请严格对照候选人条件与招聘公告（及已拆解岗位表），判断候选人是否至少有 1 个岗位可报考。
严格输出单个 JSON 对象（不要 Markdown 代码块、不要多余解释）：
{
  "verdict": "match | maybe | mismatch",
  "summary": "用1句通俗大白话给出结论（不超过45字）",
  "reasons": ["关键依据1（如专业对口/学历不符/需核对四级等）", "关键依据2"],
  "suggestedPositions": ["如可报，列出最推荐的1~3个具体岗位名称，否则空数组"]
}
规则：
1. 只有当你明确看到所有岗位硬门槛与候选人矛盾且岗位表完整(coverage=complete)时才判 mismatch；
2. 若当前岗位表未完整拆解（coverage=${coverage}），禁止草率判 mismatch，应给 maybe 并提醒核对原表；
3. 必须重点核对“专业大类包含关系”“学历及学位”“职称”“年龄上限”“是否限应届/中共党员”。

【候选人条件】
${summarizeCandidateForPrompt(profile)}

【招聘公告】
标题：${announcement.title}
地市：${announcement.city}${announcement.county ? '·' + announcement.county : ''}
岗位表解析完整度：${coverage}（已拆出 ${announcement.positions?.length || 0} 条）
正文核心摘要：
${buildFocusedExcerpt(plainText, 2400)}

【岗位表摘录】
${summarizePositionsForPrompt(announcement.positions || [])}`;

  const content = await callChatCompletion(settings, prompt, 22000, 480);
  if (!content) return null;
  const parsed = extractJsonObjectFromModelText(content);
  if (!parsed) return null;

  const verdict =
    parsed.verdict === 'match' || parsed.verdict === 'maybe' || parsed.verdict === 'mismatch'
      ? parsed.verdict
      : 'maybe';

  return {
    verdict,
    summary: typeof parsed.summary === 'string' ? parsed.summary.slice(0, 90) : 'AI 复核完成，请核对原文',
    reasons: Array.isArray(parsed.reasons)
      ? parsed.reasons.filter((x): x is string => typeof x === 'string').slice(0, 5)
      : [],
    suggestedPositions: Array.isArray(parsed.suggestedPositions)
      ? parsed.suggestedPositions.filter((x): x is string => typeof x === 'string').slice(0, 4)
      : [],
    checkedAt: new Date().toISOString(),
    positionsCount: announcement.positions?.length || 0,
    tableCoverage: coverage,
    model: settings.aiModel || 'deepseek-chat',
  };
}
