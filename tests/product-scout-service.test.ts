import { beforeEach, describe, expect, it, vi } from 'vitest';
import { autoSelectProducts } from '@/services/product-scout-service';
import { reviewScoutProductRelevance } from '@/services/product-scout-ai';
import { read1688PricingInTab } from '@/services/source-pricing-service';
import { sendTabMessage } from '@/shared/messages';
import type { ScoutPageScan, ScoutProduct } from '@/shared/product-scout';

vi.mock('@/services/source-pricing-service', () => ({
  read1688PricingInTab: vi.fn(),
}));

vi.mock('@/shared/messages', () => ({
  sendTabMessage: vi.fn(),
}));

vi.mock('@/services/product-scout-ai', () => ({
  reviewScoutProductRelevance: vi.fn(),
}));

const candidate = (
  index: number,
  shopName: string,
  overrides: Partial<ScoutProduct> = {},
): ScoutProduct => ({
  offerId: String(1000 + index),
  url: `https://detail.1688.com/offer/${1000 + index}.html`,
  title: `黄铜印规 篆刻定位工具 ${index}`,
  price: 30 + index,
  salesCount: 10000 - index * 500,
  salesLabel: `已售 ${10000 - index * 500}+`,
  shippingCost: 6,
  shopName,
  tags: ['48小时发货'],
  dataSource: 'search',
  ...overrides,
});

describe('自动选品后台流程', () => {
  const created: chrome.tabs.CreateProperties[] = [];
  let tabs = new Map<number, chrome.tabs.Tab>();
  let nextId = 1;

  beforeEach(() => {
    created.length = 0;
    tabs = new Map();
    nextId = 1;
    vi.mocked(sendTabMessage).mockReset();
    vi.mocked(read1688PricingInTab).mockReset();
    vi.mocked(reviewScoutProductRelevance).mockReset();
    vi.mocked(reviewScoutProductRelevance).mockImplementation(async (products) => ({
      products: products.map((product, index) => ({
        ...product,
        semanticMatch: true,
        semanticRelevance: 98 - index * 3,
        semanticReason: '匹配测试类目',
      })),
      usedAI: true,
      model: 'fixture-model',
      intent: '黄铜印规',
      reviewed: products.length,
      excluded: 0,
    }));

    const fakeChrome = {
      windows: {
        getLastFocused: vi.fn(async () => ({ id: 7 })),
      },
      tabs: {
        create: vi.fn(async (properties: chrome.tabs.CreateProperties) => {
          created.push(properties);
          const id = nextId++;
          tabs.set(id, {
            id,
            windowId: properties.windowId ?? 7,
            active: Boolean(properties.active),
            url: properties.url,
            status: properties.url === 'about:blank' ? 'complete' : 'loading',
          } as chrome.tabs.Tab);
          return tabs.get(id);
        }),
        update: vi.fn(async (id: number, properties: chrome.tabs.UpdateProperties) => {
          const tab = tabs.get(id);
          if (!tab) throw new Error('missing tab');
          const next = {
            ...tab,
            url: properties.url ?? tab.url,
            status: 'complete',
          } as chrome.tabs.Tab;
          tabs.set(id, next);
          return next;
        }),
        get: vi.fn(async (id: number) => tabs.get(id)),
        remove: vi.fn(async (id: number) => {
          tabs.delete(id);
        }),
      },
    };
    vi.stubGlobal('chrome', fakeChrome);
  });

  it('扫描搜索页、补查详情、综合排序并打开三个独立店铺详情', async () => {
    const products = [
      candidate(1, '甲店', { price: 28, salesCount: 20000, salesLabel: '已售 2万+' }),
      candidate(2, '甲店', { price: 30, salesCount: 18000 }),
      candidate(3, '乙店', { price: 35, salesCount: 12000 }),
      candidate(4, '丙店', { price: 38, salesCount: 8000 }),
      candidate(5, '丁店', { price: 42, salesCount: 5000 }),
    ];

    vi.mocked(sendTabMessage).mockImplementation(async (_tabId, message) => {
      if (message.type !== 'SCOUT_SCAN_PAGE') {
        return { ok: false, error: { code: 'UNEXPECTED', message: 'unexpected message' } };
      }
      if (message.mode === 'search') {
        return {
          ok: true,
          data: {
            mode: 'search',
            gate: null,
            products,
            diagnostics: { offerLinks: 5, cards: 5, bodyTextLength: 2000 },
          } satisfies ScoutPageScan,
        };
      }
      const base = products.find((entry) => entry.offerId === message.offerId);
      if (!base) {
        return { ok: false, error: { code: 'MISSING', message: 'missing product' } };
      }
      return {
        ok: true,
        data: {
          mode: 'detail',
          gate: null,
          product: {
            ...base,
            positiveRate: 99,
            repeatBuyerRate: 35,
            shippingCost: 0,
            tags: [...base.tags, '一件代发', '7天无理由'],
            dataSource: 'detail',
          },
        } satisfies ScoutPageScan,
      };
    });
    vi.mocked(read1688PricingInTab).mockImplementation(async (_tabId, offerId) => ({
      price: Number(offerId) - 1000 + 25,
      sourceShippingCost: 0,
      unitPriceUncertain: false,
    }));

    const result = await autoSelectProducts({
      query: '黄铜印规',
      targetRetailPrice: 80,
    });

    expect(result.selected).toHaveLength(3);
    expect(new Set(result.selected.map((entry) => entry.shopName)).size).toBe(3);
    expect(result.openedTabIds).toEqual([2, 3, 4]);
    const openedDetails = created.filter((entry) => entry.url?.includes('/offer/'));
    expect(openedDetails).toHaveLength(3);
    expect(openedDetails[0]?.active).toBe(true);
    expect(openedDetails.slice(1).every((entry) => entry.active === false)).toBe(true);
    expect([...tabs.values()].map((tab) => tab.url)).toEqual(
      expect.arrayContaining(result.selected.map((entry) => entry.url)),
    );
    expect(result.enrichedCount).toBeGreaterThan(0);
    expect(result.semanticReview).toMatchObject({
      used: true,
      model: 'fixture-model',
      reviewed: 5,
      excluded: 0,
    });
  });
});
