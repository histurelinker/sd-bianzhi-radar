import { AppSettings, EmploymentCategory } from '../../shared/types';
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
