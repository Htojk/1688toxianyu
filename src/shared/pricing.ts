import { ERRORS } from './constants';
import type { AppSettings, ListingCosts, ListingPricing, SourceProduct } from './types';
import { computeSuggestedPrice, FIELD_LIMITS } from './validation';

const MINIMUM_PROFIT_CENTS = 1000;

export function priceInCents(price: number): number {
  return Math.round(price * 100);
}

export function isValidCost(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > FIELD_LIMITS.priceMax) return false;
  return Math.abs(value * 100 - priceInCents(value)) < 0.000001;
}

export function isPricingError(code?: string): boolean {
  return code === ERRORS.PRICING_INPUT_REQUIRED || code === ERRORS.PRICING_LIMIT_EXCEEDED;
}

export function expectedProfit(price: number, pricing: Pick<ListingPricing, 'unitCost' | 'shippingCost'>): number {
  return (priceInCents(price) - priceInCents(pricing.unitCost) - priceInCents(pricing.shippingCost)) / 100;
}

export function meetsPriceFloor(price: unknown, pricing: ListingPricing): boolean {
  return isValidCost(price) && priceInCents(price) >= priceInCents(pricing.minimumPrice) &&
    priceInCents(price) - priceInCents(pricing.unitCost) - priceInCents(pricing.shippingCost) > MINIMUM_PROFIT_CENTS;
}

type PricingResult = { pricing: ListingPricing; error?: never } | { pricing?: never; error: { code: string; message: string } };

export function planListingPrice(
  source: Pick<SourceProduct, 'price' | 'unitPriceUncertain' | 'sourceShippingCost'>,
  costs: ListingCosts | undefined,
  settings: Pick<AppSettings, 'defaultShippingCost' | 'priceRule'>,
  prices: number[] = [],
): PricingResult {
  const unitCost = costs?.unitCost ?? (!source.unitPriceUncertain && source.price > 0 ? source.price : undefined);
  const shippingCost = costs?.shippingCost ?? source.sourceShippingCost ?? settings.defaultShippingCost;
  if (!isValidCost(unitCost) || !isValidCost(shippingCost)) {
    const missing = [!isValidCost(unitCost) ? '单件采购成本' : '', !isValidCost(shippingCost) ? '单件运费' : ''].filter(Boolean).join('和');
    const message = !isValidCost(shippingCost)
      ? `未能确认 1688 的${missing}。请在货源页确认收货地区并展开运费明细后重试，或填写实际金额。`
      : `请补充${missing}，再计算售价。`;
    return { error: { code: ERRORS.PRICING_INPUT_REQUIRED, message } };
  }

  const requiredCents = priceInCents(unitCost) + priceInCents(shippingCost) + MINIMUM_PROFIT_CENTS + 1;
  const minimumCents = Math.max(requiredCents, Math.ceil(settings.priceRule.minPrice * 100 - 0.000001) || 1);
  if (minimumCents > priceInCents(FIELD_LIMITS.priceMax)) {
    return { error: { code: ERRORS.PRICING_LIMIT_EXCEEDED, message: '按当前成本和运费算出的最低标价超出了闲鱼表单可填写的价格范围。' } };
  }
  const comparablePrices = prices.filter((price) => isValidCost(price) && price > 0).slice(0, 5).sort((a, b) => a - b);
  const medianIndex = Math.floor(comparablePrices.length / 2);
  const marketPrice = comparablePrices[medianIndex];
  const reference = marketPrice === undefined ? computeSuggestedPrice(unitCost, settings.priceRule)
    : comparablePrices.length % 2 ? marketPrice : (marketPrice + comparablePrices[medianIndex - 1]!) / 2;
  const referenceCents = Number.isFinite(reference) ? priceInCents(reference) : minimumCents;
  const suggestedPrice = Math.min(FIELD_LIMITS.priceMax, Math.max(minimumCents, referenceCents) / 100);
  return { pricing: { unitCost, shippingCost, minimumPrice: minimumCents / 100, suggestedPrice, comparablePrices } };
}
