export type ScoutGate = 'login' | 'captcha';

export interface ScoutProduct {
  offerId: string;
  url: string;
  title: string;
  price?: number;
  priceMax?: number;
  salesCount?: number;
  salesLabel?: string;
  shippingCost?: number;
  positiveRate?: number;
  repeatBuyerRate?: number;
  shopName?: string;
  minOrderQuantity?: number;
  dispatchHours?: number;
  tags: string[];
  isAd?: boolean;
  dataSource: 'search' | 'detail';
  semanticMatch?: boolean;
  semanticRelevance?: number;
  semanticReason?: string;
}

export type ScoutScoreKey =
  | 'sales'
  | 'price'
  | 'shipping'
  | 'positiveRate'
  | 'profit'
  | 'supplier'
  | 'fulfillment'
  | 'relevance';

export type ScoutScoreBreakdown = Record<ScoutScoreKey, number>;

export interface ScoredScoutProduct extends ScoutProduct {
  score: number;
  breakdown: ScoutScoreBreakdown;
  estimatedGrossProfit: number;
  shippingEstimated: boolean;
  reasons: string[];
}

export interface AutoSelectionRequest {
  query: string;
  targetRetailPrice?: number;
}

export interface AutoSelectionResult {
  query: string;
  searchUrl: string;
  targetRetailPrice: number;
  scannedCount: number;
  enrichedCount: number;
  selected: ScoredScoutProduct[];
  openedTabIds: number[];
  warnings: string[];
  semanticReview?: {
    used: boolean;
    model?: string;
    intent?: string;
    reviewed: number;
    excluded: number;
    warning?: string;
  };
}

export interface ScoutPageScan {
  mode: 'search' | 'detail';
  gate: ScoutGate | null;
  products?: ScoutProduct[];
  product?: ScoutProduct;
  diagnostics?: {
    offerLinks: number;
    cards: number;
    bodyTextLength: number;
  };
}

export class ScoutError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly detail?: string,
    public readonly retryable = true,
  ) {
    super(message);
    this.name = 'ScoutError';
  }
}

export const DEFAULT_TARGET_RETAIL_PRICE = 80;
export const DEFAULT_DETAIL_ENRICH_COUNT = 6;
export const PRODUCT_SCOUT_LIMIT = 3;

export const SCOUT_CRITERIA = [
  { key: 'sales', label: '销量与需求', weight: 24 },
  { key: 'price', label: '价格竞争力', weight: 15 },
  { key: 'shipping', label: '运费', weight: 15 },
  { key: 'positiveRate', label: '好评率', weight: 15 },
  { key: 'profit', label: '预估利润', weight: 10 },
  { key: 'supplier', label: '复购与供应商', weight: 8 },
  { key: 'fulfillment', label: '代发与时效', weight: 8 },
  { key: 'relevance', label: '类目匹配', weight: 5 },
] as const satisfies readonly { key: ScoutScoreKey; label: string; weight: number }[];

const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));

export function normalizeScoutQuery(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/gu, ' ').trim();
}

export function normalizeTargetRetailPrice(value?: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TARGET_RETAIL_PRICE;
  return clamp(Math.round((value ?? DEFAULT_TARGET_RETAIL_PRICE) * 100) / 100, 20, 1000);
}

export function build1688SearchUrl(query: string): string {
  return `https://s.1688.com/selloffer/offer_search.htm?keywords=${encodeURIComponent(query)}&charset=utf8`;
}

export function formatScoutCount(count: number | undefined): string {
  if (!count || count <= 0) return '销量待核验';
  if (count >= 10000) return `${(count / 10000).toFixed(count >= 100000 ? 0 : 1)}万+`;
  if (count >= 1000) return `${(count / 1000).toFixed(1)}千+`;
  return `${Math.round(count)}`;
}

function queryTokens(query: string): string[] {
  const normalized = normalizeScoutQuery(query).toLowerCase();
  const tokens = new Set<string>();
  for (const part of normalized.split(/[\s,，、/|]+/u).filter(Boolean)) {
    if (part.length <= 2) {
      tokens.add(part);
      continue;
    }
    for (let index = 0; index < part.length - 1; index += 1) {
      tokens.add(part.slice(index, index + 2));
    }
  }
  return [...tokens];
}

function relevanceScore(product: ScoutProduct, query: string): number {
  if (product.semanticRelevance !== undefined) {
    return clamp(product.semanticRelevance / 100);
  }
  const normalizedQuery = normalizeScoutQuery(query).toLowerCase();
  const haystack = `${product.title} ${product.shopName ?? ''} ${product.tags.join(' ')}`.toLowerCase();
  if (normalizedQuery && haystack.includes(normalizedQuery)) return 1;
  const tokens = queryTokens(query);
  if (tokens.length === 0) return 0.5;
  return clamp(tokens.filter((token) => haystack.includes(token)).length / tokens.length);
}

function isTruthyTag(product: ScoutProduct, pattern: RegExp): boolean {
  return product.tags.some((tag) => pattern.test(tag));
}

function scoreReasons(
  product: ScoutProduct,
  context: {
    estimatedShipping: number;
    estimatedProfit: number;
    targetRetailPrice: number;
    medianPrice: number;
  },
): string[] {
  const reasons: string[] = [];
  if (product.semanticReason) {
    reasons.push(`语义复核：${product.semanticReason}`);
  }
  if (product.salesCount && product.salesCount > 0) {
    reasons.push(`销量 ${product.salesLabel ?? formatScoutCount(product.salesCount)}`);
  }
  if (product.shippingCost === 0) {
    reasons.push('运费 0 元');
  } else if (product.shippingCost !== undefined) {
    reasons.push(`运费约 ¥${product.shippingCost.toFixed(1)}`);
  }
  if (product.positiveRate !== undefined) {
    reasons.push(`好评率 ${product.positiveRate.toFixed(1)}%`);
  }
  if (product.repeatBuyerRate !== undefined) {
    reasons.push(`回头/复购率 ${product.repeatBuyerRate.toFixed(1)}%`);
  }
  if (product.price !== undefined && product.price > 0) {
    if (product.price <= context.medianPrice * 0.85) {
      reasons.push(`低于同批中位价 ¥${context.medianPrice.toFixed(1)}`);
    }
    reasons.push(
      `按售价 ¥${context.targetRetailPrice} 预计毛利约 ¥${context.estimatedProfit.toFixed(1)}`,
    );
  }
  if (product.dispatchHours !== undefined && product.dispatchHours <= 48) {
    reasons.push(`${product.dispatchHours} 小时发货`);
  }
  if (isTruthyTag(product, /一件代发|支持代发/u)) {
    reasons.push('支持一件代发');
  }
  if (isTruthyTag(product, /源头工厂|实力商家|超级工厂|诚信通/u)) {
    reasons.push('供应商资质标签');
  }
  if (product.minOrderQuantity !== undefined && product.minOrderQuantity > 1) {
    reasons.push(`${product.minOrderQuantity} 件起批`);
  }
  return reasons.slice(0, 6);
}

function scoreScoutProductsInternal(
  products: readonly ScoutProduct[],
  targetRetailPriceInput: number | undefined = DEFAULT_TARGET_RETAIL_PRICE,
  query = '',
): ScoredScoutProduct[] {
  const targetRetailPrice = normalizeTargetRetailPrice(targetRetailPriceInput);
  const validPrices = products
    .map((product) => product.price)
    .filter((price): price is number => price !== undefined && Number.isFinite(price) && price > 0);
  const minPrice = validPrices.length ? Math.min(...validPrices) : 0;
  const maxPrice = validPrices.length ? Math.max(...validPrices) : 0;
  const sortedPrices = [...validPrices].sort((left, right) => left - right);
  const medianPrice = sortedPrices.length
    ? sortedPrices[Math.floor(sortedPrices.length / 2)] ?? 0
    : 0;
  const maxSales = Math.max(1, ...products.map((product) => product.salesCount ?? 0));

  return products
    .filter(
      (product) =>
        product.offerId &&
        product.url &&
        product.title &&
        product.price !== undefined &&
        product.price > 0,
    )
    .map((product) => {
      const price = product.price ?? 0;
      const estimatedShipping = product.shippingCost ?? 8;
      const estimatedGrossProfit = targetRetailPrice - price - estimatedShipping;
      const sales = product.salesCount && product.salesCount > 0
        ? Math.log1p(product.salesCount) / Math.log1p(maxSales)
        : 0;

      const relativePrice = maxPrice > minPrice ? 1 - (price - minPrice) / (maxPrice - minPrice) : 1;
      const budgetFit = clamp(1 - price / Math.max(targetRetailPrice * 1.1, 1));
      const priceScore = clamp(relativePrice * 0.6 + budgetFit * 0.4);

      const shippingScore = product.shippingCost === undefined
        ? 0.45
        : product.shippingCost === 0
          ? 1
          : clamp(1 - product.shippingCost / 25, 0.05, 1);

      const positiveScore = product.positiveRate === undefined
        ? 0.5
        : clamp((product.positiveRate - 70) / 30);

      const profitScore = clamp(estimatedGrossProfit / Math.max(targetRetailPrice * 0.6, 1));

      const repeatScore = product.repeatBuyerRate === undefined
        ? 0.35
        : clamp(product.repeatBuyerRate / 40);
      const trustTagScore = isTruthyTag(product, /源头工厂|实力商家|超级工厂|诚信通/u) ? 1 : 0;
      const shopScore = product.shopName ? 1 : 0;
      const supplierScore = clamp(repeatScore * 0.55 + trustTagScore * 0.3 + shopScore * 0.15);

      const minOrderScore = product.minOrderQuantity === undefined
        ? 0.6
        : product.minOrderQuantity <= 1
          ? 1
          : product.minOrderQuantity === 2
            ? 0.55
            : 0.2;
      const dispatchScore = product.dispatchHours === undefined
        ? 0.55
        : product.dispatchHours <= 24
          ? 1
          : product.dispatchHours <= 48
            ? 0.85
            : 0.45;
      const dropShipScore = isTruthyTag(product, /一件代发|支持代发/u) ? 1 : 0.55;
      const afterSalesScore = isTruthyTag(product, /7天无理由|退货包运费|破损补发/u) ? 1 : 0.55;
      const fulfillmentScore = clamp(
        minOrderScore * 0.3 +
          dispatchScore * 0.25 +
          dropShipScore * 0.25 +
          afterSalesScore * 0.2,
      );

      const relevance = relevanceScore(product, query);
      const breakdown: ScoutScoreBreakdown = {
        sales: Math.round(sales * 1000) / 10,
        price: Math.round(priceScore * 1000) / 10,
        shipping: Math.round(shippingScore * 1000) / 10,
        positiveRate: Math.round(positiveScore * 1000) / 10,
        profit: Math.round(profitScore * 1000) / 10,
        supplier: Math.round(supplierScore * 1000) / 10,
        fulfillment: Math.round(fulfillmentScore * 1000) / 10,
        relevance: Math.round(relevance * 1000) / 10,
      };

      const total = SCOUT_CRITERIA.reduce(
        (sum, criterion) => sum + (breakdown[criterion.key] / 100) * criterion.weight,
        0,
      );
      return {
        ...product,
        score: Math.round(total * 10) / 10,
        breakdown,
        estimatedGrossProfit: Math.round(estimatedGrossProfit * 10) / 10,
        shippingEstimated: product.shippingCost === undefined,
        reasons: scoreReasons(product, {
          estimatedShipping,
          estimatedProfit: estimatedGrossProfit,
          targetRetailPrice,
          medianPrice,
        }),
      };
    })
    .sort((left, right) => right.score - left.score || (right.salesCount ?? 0) - (left.salesCount ?? 0));
}

export function scoreScoutProducts(
  products: readonly ScoutProduct[],
  targetRetailPriceInput: number | undefined = DEFAULT_TARGET_RETAIL_PRICE,
): ScoredScoutProduct[] {
  return scoreScoutProductsInternal(products, targetRetailPriceInput, '');
}

export function scoreScoutProductsForQuery(
  products: readonly ScoutProduct[],
  query: string,
  targetRetailPrice?: number,
): ScoredScoutProduct[] {
  return scoreScoutProductsInternal(products, targetRetailPrice, query);
}

function diversityKey(product: ScoutProduct): string {
  return (product.shopName ?? '').trim().toLowerCase() || product.offerId;
}

export function selectProductsForInspection(
  products: readonly ScoredScoutProduct[],
  limit = DEFAULT_DETAIL_ENRICH_COUNT,
): ScoredScoutProduct[] {
  const selected: ScoredScoutProduct[] = [];
  const perShop = new Map<string, number>();
  for (const product of products) {
    if (selected.length >= limit) break;
    const key = diversityKey(product);
    const count = perShop.get(key) ?? 0;
    if (count >= 2) continue;
    selected.push(product);
    perShop.set(key, count + 1);
  }
  if (selected.length < limit) {
    const selectedIds = new Set(selected.map((product) => product.offerId));
    for (const product of products) {
      if (selected.length >= limit) break;
      if (!selectedIds.has(product.offerId)) selected.push(product);
    }
  }
  return selected;
}

export function pickDiverseTopProducts(
  products: readonly ScoredScoutProduct[],
  count = PRODUCT_SCOUT_LIMIT,
): ScoredScoutProduct[] {
  const selected: ScoredScoutProduct[] = [];
  const usedShops = new Set<string>();
  for (const product of products) {
    if (selected.length >= count) break;
    const key = diversityKey(product);
    if (usedShops.has(key)) continue;
    selected.push(product);
    usedShops.add(key);
  }
  if (selected.length < count) {
    const selectedIds = new Set(selected.map((product) => product.offerId));
    for (const product of products) {
      if (selected.length >= count) break;
      if (!selectedIds.has(product.offerId)) selected.push(product);
    }
  }
  return selected;
}

export function mergeScoutProduct(base: ScoutProduct, detail?: Partial<ScoutProduct>): ScoutProduct {
  if (!detail) return base;
  return {
    ...base,
    ...detail,
    offerId: base.offerId,
    url: base.url,
    title: detail.title?.trim() || base.title,
    price: detail.price !== undefined && detail.price > 0 ? detail.price : base.price,
    shippingCost: detail.shippingCost !== undefined ? detail.shippingCost : base.shippingCost,
    positiveRate: detail.positiveRate ?? base.positiveRate,
    repeatBuyerRate: detail.repeatBuyerRate ?? base.repeatBuyerRate,
    shopName: detail.shopName?.trim() || base.shopName,
    minOrderQuantity: detail.minOrderQuantity ?? base.minOrderQuantity,
    dispatchHours: detail.dispatchHours ?? base.dispatchHours,
    salesCount: Math.max(base.salesCount ?? 0, detail.salesCount ?? 0) || undefined,
    salesLabel: detail.salesLabel || base.salesLabel,
    tags: [...new Set([...base.tags, ...(detail.tags ?? [])])],
    isAd: detail.isAd ?? base.isAd,
    dataSource: detail.dataSource ?? 'detail',
  };
}
