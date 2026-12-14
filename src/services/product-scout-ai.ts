import { getSettings } from '@/services/config-service';
import { requestModelJson } from '@/services/ai-client';
import {
  normalizeScoutQuery,
  type ScoutProduct,
} from '@/shared/product-scout';

export interface ScoutSemanticReview {
  products: ScoutProduct[];
  usedAI: boolean;
  model?: string;
  intent?: string;
  reviewed: number;
  excluded: number;
  warning?: string;
}

interface SemanticAssessment {
  id: string;
  match: boolean;
  relevance: number;
  reason: string;
}

function parseAssessmentResponse(
  raw: unknown,
  products: readonly ScoutProduct[],
): { intent?: string; items: SemanticAssessment[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('模型没有返回 JSON 对象');
  }
  const record = raw as { intent?: unknown; items?: unknown };
  if (!Array.isArray(record.items)) throw new Error('模型返回缺少 items 数组');
  const allowedIds = new Set(products.map((product) => product.offerId));
  const items: SemanticAssessment[] = [];
  for (const item of record.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as { id?: unknown; match?: unknown; relevance?: unknown; reason?: unknown };
    const id = String(entry.id ?? '');
    const relevance = Number(entry.relevance);
    if (!allowedIds.has(id) || !Number.isFinite(relevance)) continue;
    items.push({
      id,
      match: entry.match === true && relevance >= 70,
      relevance: Math.min(100, Math.max(0, relevance)),
      reason: typeof entry.reason === 'string' ? entry.reason.trim().slice(0, 48) : '',
    });
  }
  if (items.length === 0) throw new Error('模型没有返回可用的商品判断');
  return {
    intent: typeof record.intent === 'string' ? record.intent.trim().slice(0, 80) : undefined,
    items,
  };
}

function fallbackRelevance(product: ScoutProduct, query: string): {
  match: boolean;
  relevance: number;
  reason: string;
} {
  const normalizedQuery = normalizeScoutQuery(query).toLowerCase();
  const title = product.title.toLowerCase();
  if (title.includes(normalizedQuery)) {
    return { match: true, relevance: 100, reason: '标题包含完整类目词' };
  }
  const compactQuery = normalizedQuery.replace(/\s+/gu, '');
  const characters = [...new Set([...compactQuery])];
  const matched = characters.filter((character) => title.includes(character)).length;
  const coverage = characters.length ? matched / characters.length : 0;
  return {
    match: coverage >= 0.8,
    relevance: Math.round(coverage * 79),
    reason: '标题关键词匹配',
  };
}

function applyFallback(
  products: readonly ScoutProduct[],
  query: string,
  warning: string,
): ScoutSemanticReview {
  const assessed = products.map((product) => {
    const fallback = fallbackRelevance(product, query);
    return {
      ...product,
      semanticMatch: fallback.match,
      semanticRelevance: fallback.relevance,
      semanticReason: fallback.reason,
    };
  });
  return {
    products: assessed,
    usedAI: false,
    reviewed: assessed.length,
    excluded: assessed.filter((product) => !product.semanticMatch).length,
    warning,
  };
}

const SEMANTIC_SYSTEM_PROMPT = `你是 1688 采购选品审核员。你的任务不是找“字面上相似”的商品，而是判断候选商品是否真的属于用户指定的商品类型。

规则：
1. 先理解用户查询指向的核心商品、用途和形态。材质相同、用途相近、共用一个字，都不等于同一类商品。
2. 只把“主要用途就是该类商品”的标题标为 match=true。相邻用途的手工刀、配件、耗材、替代工具、不同驱动形式的工具应标为 false，即使它能偶尔完成类似动作，除非用户查询本身包含它们。
3. relevance 为 0-100：85-100 是核心匹配，60-84 是同一商品类型的合理变体，0-59 是错误类目、配件或用途明显不同。
4. reason 用不超过 24 个汉字说明判断依据。
5. 必须覆盖输入中的每个候选 id，并且只返回 JSON 对象：
{"intent":"对用户需求的简短解释","items":[{"id":"候选id","match":true,"relevance":95,"reason":"判断依据"}]}

参考例子：
- 查询“白钢篆刻刀”：主要用于印章篆刻、石刻的白钢手工刻刀可以匹配；木雕刀、核雕刀、版画刀、电磨用铣刀、开槽钻头、根雕电动刀头、手术刀都不匹配。
- 查询“相机清洁套装”：镜头笔、气吹、清洁布套装可以匹配；相机背带、三脚架不匹配。`;

export async function reviewScoutProductRelevance(
  products: readonly ScoutProduct[],
  query: string,
): Promise<ScoutSemanticReview> {
  if (products.length === 0) {
    return {
      products: [],
      usedAI: false,
      reviewed: 0,
      excluded: 0,
    };
  }

  const settings = await getSettings();
  if (!settings.apiKey.trim()) {
    return applyFallback(products, query, '未配置模型 API Key，已使用标题关键词做类目筛选。');
  }

  const conciseCandidates = products.slice(0, 36).map((product) => ({
    id: product.offerId,
    title: product.title.slice(0, 180),
    price: product.price,
    shopName: product.shopName,
  }));

  try {
    const raw = await requestModelJson(
      settings,
      [
        { role: 'system', content: SEMANTIC_SYSTEM_PROMPT },
        {
          role: 'user',
          content: JSON.stringify({
            query: normalizeScoutQuery(query),
            candidates: conciseCandidates,
          }),
        },
      ],
      { temperature: 0, maxTokens: 2400, timeoutMs: settings.timeouts.ai * 1000 },
    );
    const parsed = parseAssessmentResponse(raw, products);
    const assessmentById = new Map(parsed.items.map((entry) => [entry.id, entry]));
    const assessed = products.map((product) => {
      const assessment = assessmentById.get(product.offerId);
      if (!assessment) return product;
      return {
        ...product,
        semanticMatch: assessment.match,
        semanticRelevance: assessment.relevance,
        semanticReason: assessment.reason,
      };
    });
    return {
      products: assessed,
      usedAI: true,
      model: settings.model,
      intent: parsed.intent,
      reviewed: assessmentById.size,
      excluded: assessed.filter((product) => product.semanticMatch === false).length,
    };
  } catch (error) {
    return applyFallback(
      products,
      query,
      `大模型语义复核失败，已使用标题关键词筛选：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
