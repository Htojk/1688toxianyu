import { describe, expect, it } from 'vitest';
import {
  buildFallbackContent,
  computeSuggestedPrice,
  FIELD_LIMITS,
  parsePrice,
  roundPrice,
  validateGeneratedContent,
  XIANYU_LISTING_TEMPLATES,
} from '@/shared/validation';
import type { AppSettings, GeneratedContent } from '@/shared/types';

const fallback: GeneratedContent = {
  title: '默认标题',
  description: '这是一段默认描述文本，长度足够通过校验。',
  price: 29.9,
  tags: ['闲置'],
  condition: '全新',
};

const rule: AppSettings['priceRule'] = {
  mode: 'multiply',
  multiplier: 2.2,
  margin: 10,
  fixedPrice: 29.9,
  roundTo: 0.1,
  minPrice: 9.9,
};

describe('价格计算', () => {
  it('按倍率加价并取整、兜底最低价', () => {
    expect(computeSuggestedPrice(10, rule)).toBe(22);
    expect(computeSuggestedPrice(1, rule)).toBe(9.9);
    expect(computeSuggestedPrice(10, { ...rule, mode: 'margin' })).toBe(20);
    expect(computeSuggestedPrice(100, { ...rule, mode: 'fixed' })).toBe(29.9);
  });

  it('roundPrice 按粒度取整且不低于最低价', () => {
    expect(roundPrice(21.17, 0.1, 9.9)).toBe(21.2);
    expect(roundPrice(1, 0.1, 9.9)).toBe(9.9);
  });

  it('parsePrice 支持带货币符号与逗号的字符串', () => {
    expect(parsePrice('¥1,299.50')).toBe(1299.5);
    expect(parsePrice('not a price')).toBeNull();
    expect(parsePrice(12)).toBe(12);
  });
});

describe('模型输出校验', () => {
  it('接受合法输出', () => {
    const result = validateGeneratedContent(
      {
        title: '九成新无线鼠标',
        description: '功能正常，成色好，支持闲鱼交易，欢迎咨询。',
        price: 39.9,
        tags: ['鼠标', '无线'],
        condition: '九成新',
      },
      fallback,
      { min: 10, max: 100 },
    );
    expect(result.ok).toBe(true);
    expect(result.content.price).toBe(39.9);
    expect(result.content.tags).toEqual(['鼠标', '无线']);
  });

  it('标题超长截断、价格越界回退并记录问题', () => {
    const result = validateGeneratedContent(
      {
        title: 'x'.repeat(50),
        description: '描述内容足够长，符合最小长度要求。',
        price: 99999,
        tags: ['a', 'a', 'b'],
      },
      fallback,
      { min: 10, max: 100 },
    );
    expect(result.ok).toBe(false);
    expect(result.content.title.length).toBe(FIELD_LIMITS.titleMax);
    expect(result.content.price).toBe(fallback.price);
    expect(result.content.tags).toEqual(['a', 'b']);
    expect(result.issues.map((issue) => issue.field)).toContain('price');
  });

  it('空输出完全回退到模板', () => {
    const result = validateGeneratedContent(null, fallback);
    expect(result.content).toEqual(fallback);
    expect(result.ok).toBe(false);
  });

  it('模板文案满足最小长度限制', () => {
    const content = buildFallbackContent({
      sourceTitle: '测试商品',
      sourcePrice: 10,
      suggestedPrice: 22,
      skuText: ['红色', 'L'],
    });
    expect(content.title.length).toBeGreaterThanOrEqual(FIELD_LIMITS.titleMin);
    expect(content.description.length).toBeGreaterThanOrEqual(FIELD_LIMITS.descMin);
    expect(content.price).toBe(22);
    expect(content.condition).toBeUndefined();
    expect(content.description).not.toMatch(/全新|包邮|退换/);
  });

  it('内置 10 套通用闲鱼模板，均可替换商品名、规格和售价', () => {
    expect(XIANYU_LISTING_TEMPLATES).toHaveLength(10);
    expect(new Set(XIANYU_LISTING_TEMPLATES).size).toBe(10);
    for (const template of XIANYU_LISTING_TEMPLATES) {
      expect(template).toContain('{name}');
      expect(template).toContain('{detail}');
      expect(template).toContain('{closing}');
      expect(template.match(/\[售价\]/gu)).toHaveLength(1);
    }
  });
});
