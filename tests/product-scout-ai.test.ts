import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestModelJson } from '@/services/ai-client';
import { getSettings } from '@/services/config-service';
import { reviewScoutProductRelevance } from '@/services/product-scout-ai';
import { DEFAULT_SETTINGS } from '@/shared/constants';
import type { ScoutProduct } from '@/shared/product-scout';

vi.mock('@/services/config-service', () => ({
  getSettings: vi.fn(),
}));

vi.mock('@/services/ai-client', () => ({
  requestModelJson: vi.fn(),
}));

const base = (offerId: string, title: string): ScoutProduct => ({
  offerId,
  url: `https://detail.1688.com/offer/${offerId}.html`,
  title,
  price: 6,
  salesCount: 100,
  shopName: '测试店铺',
  tags: [],
  dataSource: 'search',
});

describe('自动选品大模型语义复核', () => {
  beforeEach(() => {
    vi.mocked(getSettings).mockReset();
    vi.mocked(requestModelJson).mockReset();
    vi.mocked(getSettings).mockResolvedValue({
      ...DEFAULT_SETTINGS,
      apiKey: 'fixture-key',
      model: 'fixture-model',
    });
  });

  it('按真实用途排除字面相似的电磨铣刀和木雕刀', async () => {
    const products = [
      base('1', '白钢篆刻刀 平口3*8MM 手工印章石刻刀'),
      base('2', '木雕根雕工具 白钢铣刀 电动雕刻刀头'),
      base('3', '白钢手工木刻刀 版画胶板雕刻刀'),
    ];
    vi.mocked(requestModelJson).mockResolvedValue({
      intent: '手工刻印章和石头用的白钢篆刻刀',
      items: [
        { id: '1', match: true, relevance: 98, reason: '手工石刻印章用篆刻刀' },
        { id: '2', match: false, relevance: 12, reason: '电磨用铣刀，不是手工篆刻刀' },
        { id: '3', match: false, relevance: 35, reason: '木刻版画刀，用途不同' },
      ],
    });

    const result = await reviewScoutProductRelevance(products, '白钢篆刻刀');

    expect(result.usedAI).toBe(true);
    expect(result.excluded).toBe(2);
    expect(result.intent).toContain('印章');
    expect(result.products[0]).toMatchObject({
      semanticMatch: true,
      semanticRelevance: 98,
    });
    expect(result.products[1]).toMatchObject({
      semanticMatch: false,
      semanticRelevance: 12,
    });
    const request = JSON.parse(
      vi.mocked(requestModelJson).mock.calls[0]?.[1]?.[1]?.content ?? '{}',
    ) as { query: string; candidates: { title: string }[] };
    expect(request.query).toBe('白钢篆刻刀');
    expect(request.candidates[1]?.title).toContain('电动雕刻刀头');
  });

  it('未配置密钥时退回标题关键词筛选并给出提示', async () => {
    vi.mocked(getSettings).mockResolvedValue({
      ...DEFAULT_SETTINGS,
      apiKey: '',
    });
    const result = await reviewScoutProductRelevance(
      [
        base('1', '白钢篆刻刀 手工印章石刻刀'),
        base('2', '不锈钢厨房剪刀'),
      ],
      '白钢篆刻刀',
    );
    expect(result.usedAI).toBe(false);
    expect(result.warning).toContain('未配置模型');
    expect(result.products[0]?.semanticMatch).toBe(true);
    expect(result.products[1]?.semanticMatch).toBe(false);
    expect(vi.mocked(requestModelJson)).not.toHaveBeenCalled();
  });
});
