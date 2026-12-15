import { DEEPSEEK_BASE_URL } from '@/shared/constants';
import { cleanSourceText, composeListing, copyProblem, styleFor, XIANYU_PROMPT } from './xianyu-style';
import type { AppSettings, GeneratedContent, ListingFacts, ListingPricing, SourceProduct } from '@/shared/types';
import {
  buildFallbackContent,
  FIELD_LIMITS,
  validateGeneratedContent,
  type ValidationIssue,
} from '@/shared/validation';

export interface AiCopyInput {
  source: SourceProduct;
  listingFacts?: ListingFacts;
  pricing: ListingPricing;
}

export interface AiCopyResult {
  content: GeneratedContent;
  usedFallback: boolean;
  usedAI: boolean;
  warning?: string;
  issues: ValidationIssue[];
}

function buildUserPrompt(input: AiCopyInput): string {
  const { pricing } = input;
  const { category, voice } = styleFor(input.source.title);
  return JSON.stringify(
    {
      writingGuide: { category, voice, hasSellerNotes: Object.values(input.listingFacts ?? {}).some(Boolean) },
      source: {
        title: cleanSourceText(input.source.title),
        brand: input.source.brand,
        skus: input.source.skuText.map(cleanSourceText).filter(Boolean).slice(0, 10),
        description: cleanSourceText(input.source.detailsText.slice(0, 500)),
      },
      pricing,
      priceRange: priceBoundsOf(pricing),
      limits: {
        titleMax: FIELD_LIMITS.titleMax,
        descriptionMax: FIELD_LIMITS.descMax,
        tagsMax: FIELD_LIMITS.tagMaxCount,
      },
    },
    null,
    2,
  );
}

function priceBoundsOf(pricing: ListingPricing): { min: number; max: number } {
  const min = pricing.minimumPrice;
  const max = Math.min(FIELD_LIMITS.priceMax, pricing.suggestedPrice * 5);
  return { min, max };
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(candidate ?? '');
  } catch {
    const start = candidate?.indexOf('{');
    const end = candidate?.lastIndexOf('}');
    if (start !== undefined && end !== undefined && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

async function callChatCompletion(
  settings: AppSettings,
  messages: { role: string; content: string }[],
  timeoutMs: number,
  signal?: AbortSignal,
  options: { temperature?: number; maxTokens?: number } = {},
): Promise<string> {
  const base = settings.apiBaseUrl.trim().replace(/\/+$/, '');
  if (!base) throw new Error('模型接口地址为空');
  const isDeepSeek = new URL(base).origin === DEEPSEEK_BASE_URL;
  const response = await fetchWithTimeout(
    `${base}/chat/completions`,
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages,
        temperature: options.temperature ?? 0.7,
        ...(isDeepSeek ? {
          thinking: { type: 'disabled' },
          max_tokens: options.maxTokens ?? 900,
        } : {}),
        response_format: { type: 'json_object' },
      }),
    },
    timeoutMs,
    signal,
  );
  if (!response.ok) {
    throw new Error(`模型接口返回 HTTP ${response.status}`);
  }
  const payload = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  const content = payload.choices?.[0]?.message?.content;
  if (!content?.trim()) throw new Error('模型返回了空文案');
  return content;
}

export async function requestModelJson(
  settings: AppSettings,
  messages: { role: string; content: string }[],
  options: {
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<unknown> {
  if (!settings.apiKey.trim()) throw new Error('未配置模型 API Key');
  const raw = await callChatCompletion(
    settings,
    messages,
    options.timeoutMs ?? settings.timeouts.ai * 1000,
    options.signal,
    { temperature: options.temperature, maxTokens: options.maxTokens },
  );
  return extractJson(raw);
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('已取消'));
      },
      { once: true },
    );
  });
}

/**
 * 生成文案。失败/未配置时回退到模板，不阻塞主流程（设计文档 11 节）。
 */
export async function generateCopy(input: AiCopyInput, settings: AppSettings, signal?: AbortSignal): Promise<AiCopyResult> {
  const { category, closing } = styleFor(input.source.title);
  const fallback = buildFallbackContent({
    sourceTitle: cleanSourceText(input.source.title),
    sourcePrice: input.source.price,
    suggestedPrice: input.pricing.suggestedPrice,
    skuText: input.source.skuText.map(cleanSourceText).filter(Boolean),
    category, closing,
  });
  const bounds = priceBoundsOf(input.pricing);

  if (!settings.apiKey.trim()) {
    return {
      content: composeListing(fallback, input.listingFacts),
      usedFallback: true,
      usedAI: false,
      warning: 'AI 增强未启用：未配置用户 API Key，已自动使用内置的 10 套闲鱼发布模板。',
      issues: [],
    };
  }

  const messages = [
    { role: 'system', content: XIANYU_PROMPT },
    { role: 'user', content: buildUserPrompt(input) },
  ];

  let lastError = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await callChatCompletion(settings, messages, settings.timeouts.ai * 1000, signal);
      const parsed = extractJson(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('模型返回内容不是合法 JSON 对象');
      const validation = validateGeneratedContent(parsed, fallback, bounds);
      const issue = validation.issues.find(({ field }) => field === 'description' || field === 'title');
      const problem = issue?.message ?? copyProblem(validation.content, input.source);
      if (problem) {
        messages.push({ role: 'user', content: `请重新生成完整 JSON。上次的问题是${problem}。` });
        throw new Error(problem);
      }
      return {
        content: composeListing(validation.content, input.listingFacts),
        usedFallback: false,
        usedAI: true,
        warning: validation.ok ? undefined : `模型输出已修正：${validation.issues.map((i) =>
          i.field === 'price' ? `定价未通过校验，改用 ¥${fallback.price.toFixed(2)}。` : i.message).join(' ')}`,
        issues: validation.issues,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (signal?.aborted || attempt === 1) break;
      await sleep(800 * (attempt + 1), signal).catch(() => undefined);
    }
  }

  return {
    content: composeListing(fallback, input.listingFacts),
    usedFallback: true,
    usedAI: false,
    warning: lastError
      ? `AI 调用失败，已使用内置闲鱼发布模板：${lastError}`
      : 'AI 输出不合法，已使用内置闲鱼发布模板。',
    issues: [],
  };
}
