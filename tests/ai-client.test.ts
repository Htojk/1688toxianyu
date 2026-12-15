import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateCopy } from '@/services/ai-client';
import { copyProblem } from '@/services/xianyu-style';
import { DEFAULT_SETTINGS } from '@/shared/constants';
import type { ListingPricing, SourceProduct } from '@/shared/types';

const source: SourceProduct = {
  sourceId: '123456',
  sourceUrl: 'https://detail.1688.com/offer/123456.html',
  title: '全新黑檀乒乓拍',
  price: 12.5,
  skuText: ['横拍'],
  detailsText: '黑檀木多层底板',
  mainImages: [],
};

const pricing: ListingPricing = {
  unitCost: 12.5, shippingCost: 4.5, minimumPrice: 27.01, suggestedPrice: 27.5, comparablePrices: [26, 29],
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('闲鱼文案', () => {
  it('不把示例和定价数据里的数字当作实际参数', () => {
    const draft = { title: '黑檀横拍', description: '黑檀木的，底板是7层。\n\n这把[售价]。', price: 29, tags: ['横拍'] };
    expect(copyProblem(draft, source)).toContain('没有的数字');
    expect(copyProblem(draft, { ...source, skuText: ['横拍 7层'] })).toBeUndefined();
    expect(copyProblem({ ...draft, description: '拍柄长29厘米。' }, source)).toContain('没有的数字');
  });
  it('没有密钥时使用模板并保留本件商品已确认的信息', async () => {
    const fetchModel = vi.fn();
    vi.stubGlobal('fetch', fetchModel);
    const result = await generateCopy({ source, pricing,
      listingFacts: { condition: '99新', quantity: '3套', reason: '搬家带不走' } }, DEFAULT_SETTINGS);
    expect(fetchModel).not.toHaveBeenCalled();
    expect(result.usedFallback).toBe(true);
    expect(result.content.title).toBe('黑檀乒乓拍 横拍');
    expect(result.content.condition).toBe('99新');
    expect(result.content.description).toContain('搬家带不走。');
    expect(result.content.description).toContain('黑檀乒乓拍');
    expect(result.content.description).toContain('99新，还剩3套。');
    expect(result.content.description.match(/27\.5元/g)).toHaveLength(1);
    expect(result.content.description).not.toMatch(/成色 |转卖原因|规格参考|同款标题/);
  });

  it('拒绝模型虚构成色、数量和转卖原因', async () => {
    vi.useFakeTimers();
    const fetchModel = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({
      title: '黑檀乒乓拍', description: '99新，搬家带不走，还剩3套。', price: 27.5, tags: ['乒乓拍'],
    }) } }] }));
    vi.stubGlobal('fetch', fetchModel);
    const pending = generateCopy({ source, pricing }, { ...DEFAULT_SETTINGS, apiKey: 'fixture-key' });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(result.usedFallback).toBe(true);
    expect(result.warning).toContain('未确认的售卖信息');
    expect(result.content.description).not.toMatch(/99新|搬家|3套/);
  });

  it('保留合规的模型文案，并替换只赚 10 元的模型售价', async () => {
    const fetchModel = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify({
      title: '黑檀乒乓拍', description: '这款是黑檀球拍，想了解横拍规格可以留言。', price: 27, tags: ['乒乓拍'],
    }) } }] }));
    vi.stubGlobal('fetch', fetchModel);
    const result = await generateCopy({ source, pricing }, { ...DEFAULT_SETTINGS, apiKey: 'fixture-key' });
    expect(result.usedAI).toBe(true);
    expect(result.content.price).toBe(27.5);
    expect(result.content.description).toContain('27.5元');
    expect(result.warning).toContain('定价未通过校验');
  });

  it('分段保留有效细节，本地合入卖家情况并按核准后的价格填写', async () => {
    const fetchModel = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ choices: [{ message: {
      content: JSON.stringify({ title: '黑檀乒乓拍 横拍', description:
        '平时打横拍的看看这把。黑檀木的，多层底板。\r\n\r\n这把[售价]。想看哪处细节跟我说。', price: 25,
        tags: ['#闲鱼', '乒乓拍', '#乒乓拍', '运动装备', '横拍'] }),
    } }] }));
    vi.stubGlobal('fetch', fetchModel);
    const result = await generateCopy({ source, pricing, listingFacts: {
      condition: '95新', reason: '我买重了。', quantity: '还剩2把', flaws: '拍柄有一道浅痕', trade: '只在东门面交',
    } }, { ...DEFAULT_SETTINGS, apiKey: 'fixture-key' });
    const request = JSON.parse(fetchModel.mock.calls[0]![1].body as string);
    const guide = JSON.parse(request.messages[1].content);
    expect(guide.writingGuide).toMatchObject({ category: '运动装备', hasSellerNotes: true });
    expect(guide.source.title).toBe('黑檀乒乓拍');
    expect(request.messages[1].content).not.toMatch(/95新|我买重了|2把|浅痕|东门/);
    expect(result.usedAI).toBe(true);
    expect(result.content.tags).toEqual(['闲鱼', '乒乓拍', '运动装备', '横拍']);
    expect(result.content.description).toBe('我买重了。平时打横拍的看看这把。黑檀木的，多层底板。\n\n95新，还剩2把。拍柄有一道浅痕。\n\n只在东门面交。这把27.5元。想看哪处细节跟我说。');
  });

  it.each([
    ['厂家直销 USB-C 数据线', '数码', '接口'],
    ['短袖亚麻衬衫', '穿搭', '尺码'],
    ['窄缝收纳盒', '家居', '长宽高'],
    ['合金铜钱摆件', '饰品摆件', '合金'],
    ['小学英语绘本', '图书', '版本'],
  ])('给%s提供相应的写作重点', async (title, category, focus) => {
    const fetchModel = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ choices: [{ message: {
      content: JSON.stringify({ title: title.replace('厂家直销 ', ''), description: '先看下这款的尺寸。\n\n[售价]出。', price: 30, tags: ['闲鱼'] }),
    } }] }));
    vi.stubGlobal('fetch', fetchModel);
    await generateCopy({ source: { ...source, title, skuText: [], detailsText: '' }, pricing },
      { ...DEFAULT_SETTINGS, apiKey: 'fixture-key' });
    const { messages } = JSON.parse(fetchModel.mock.calls[0]![1].body as string);
    const input = JSON.parse(messages[1].content);
    expect(input.writingGuide.category).toBe(category);
    expect(input.writingGuide.voice).toContain(focus);
    expect(input.source.title).not.toContain('厂家直销');
  });

  it('模型写死金额时给出具体修改意见，第二次改用核准价格', async () => {
    vi.useFakeTimers();
    const reply = (description: string) => Response.json({ choices: [{ message: {
      content: JSON.stringify({ title: '黑檀乒乓拍 横拍', description, price: 28, tags: ['乒乓拍'] }),
    } }] });
    const fetchModel = vi.fn().mockResolvedValueOnce(reply('这把是横拍，19元拿走。'))
      .mockResolvedValueOnce(reply('看好握法再拍哦，这把是横拍。\n\n[售价]出。'));
    vi.stubGlobal('fetch', fetchModel);
    const pending = generateCopy({ source, pricing }, { ...DEFAULT_SETTINGS, apiKey: 'fixture-key' });
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(JSON.parse(fetchModel.mock.calls[1]![1].body).messages.at(-1).content).toContain('不要手写金额');
    expect(result.content.description).toBe('看好握法再拍哦，这把是横拍。\n\n28元出。');
  });
});
