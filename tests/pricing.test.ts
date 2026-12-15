import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, ERRORS } from '@/shared/constants';
import { expectedProfit, meetsPriceFloor, planListingPrice } from '@/shared/pricing';
import { parseDisplayedPrice } from '@/shared/validation';

describe('闲鱼单件定价', () => {
  it('淘宝图搜、买家秀和自动发布默认全部关闭', () => {
    expect(DEFAULT_SETTINGS.features).toEqual({
      taobaoSearch: false,
      buyerShow: false,
      autoPublish: false,
    });
  });

  it('按分计算利润，10 元不达标，10.01 元达标', () => {
    const settings = { ...DEFAULT_SETTINGS, defaultShippingCost: 8.06 };
    const { pricing } = planListingPrice({ price: 12.35 }, undefined, settings, [18, 20, 25]);
    expect(pricing).toMatchObject({ unitCost: 12.35, shippingCost: 8.06, minimumPrice: 30.42, suggestedPrice: 30.42 });
    expect(meetsPriceFloor(30.41, pricing!)).toBe(false);
    expect(meetsPriceFloor(30.42, pricing!)).toBe(true);
    expect(expectedProfit(30.42, pricing!)).toBe(10.01);
  });

  it('采购价或运费未读到时使用保守估算继续，不阻塞流程', () => {
    const source = { price: 1, unitPriceUncertain: true };
    const estimated = planListingPrice(source, undefined, DEFAULT_SETTINGS);
    expect(estimated.pricing).toMatchObject({
      unitCost: 29.9,
      shippingCost: 8,
      minimumPrice: 47.91,
      unitCostEstimated: true,
      shippingEstimated: true,
    });
    expect(planListingPrice(source, { unitCost: 3.35, shippingCost: 0 }, DEFAULT_SETTINGS).pricing?.minimumPrice).toBe(13.36);
  });

  it('成本过高时报告无法定价，保留淘宝单价且排除价格区间', () => {
    expect(planListingPrice({ price: 999999 }, { shippingCost: 0 }, DEFAULT_SETTINGS).error?.code).toBe(ERRORS.PRICING_LIMIT_EXCEEDED);
    expect(parseDisplayedPrice('￥ 1,002 . 50')).toBe(1002.5);
    expect(parseDisplayedPrice('￥ 10.00 - ￥ 12.00')).toBeUndefined();
  });

  it('默认使用 1688 运费，同时保留任务手填金额的优先级', () => {
    const source = { price: 0.10, sourceShippingCost: 4.8 };
    expect(planListingPrice(source, undefined, DEFAULT_SETTINGS).pricing?.minimumPrice).toBe(14.91);
    expect(planListingPrice(source, { shippingCost: 0 }, DEFAULT_SETTINGS).pricing?.minimumPrice).toBe(10.11);
  });
});
