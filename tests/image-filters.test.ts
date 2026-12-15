import { describe, expect, it } from 'vitest';
import {
  DEFAULT_IMAGE_OPTIONS,
  hammingDistance,
  orderSelected,
  selectImages,
  type ImageCandidate,
} from '@/shared/image-filters';

let counter = 0;

function makeCandidate(overrides: Partial<ImageCandidate> = {}): ImageCandidate {
  counter += 1;
  return {
    url: `https://cbu01.alicdn.com/img-${counter}.jpg`,
    sourceReviewId: `review-${counter}`,
    width: 800,
    height: 800,
    byteLength: 50_000,
    contentHash: `hash-${counter}`,
    reviewIndex: counter,
    imageIndex: 0,
    ...overrides,
  };
}

describe('hammingDistance', () => {
  it('相同哈希距离为 0，非法哈希为 Infinity', () => {
    expect(hammingDistance('0000000000000000', '0000000000000000')).toBe(0);
    expect(hammingDistance('0000000000000000', '0000000000000001')).toBe(1);
    expect(hammingDistance('not-hex', '0000000000000000')).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('selectImages', () => {
  it('过滤小图、异常长宽比、重复内容与重复评价', () => {
    const small = makeCandidate({ width: 300, height: 300 });
    const longImage = makeCandidate({ width: 600, height: 2000 });
    const duplicate = makeCandidate({ contentHash: 'same-hash' });
    const duplicate2 = makeCandidate({ contentHash: 'same-hash' });
    const perReview = makeCandidate({ sourceReviewId: 'r-1' });
    const perReview2 = makeCandidate({ sourceReviewId: 'r-1' });
    const perReview3 = makeCandidate({ sourceReviewId: 'r-1' });
    const perReview4 = makeCandidate({ sourceReviewId: 'r-1' });

    const result = selectImages(
      [small, longImage, duplicate, duplicate2, perReview, perReview2, perReview3, perReview4],
      { maxImages: 9 },
    );
    const reasons = result.rejected.map((item) => item.reason);
    expect(reasons).toContain('too-small-side');
    expect(reasons).toContain('bad-aspect');
    expect(reasons).toContain('duplicate-content');
    expect(reasons).toContain('per-review-limit');
    expect(result.selected).toHaveLength(4);
  });

  it('按近重复阈值去掉相似图片', () => {
    const first = makeCandidate({ pHash: 'ffffffffffffffff' });
    const near = makeCandidate({ pHash: 'ffffffffffffffff' });
    const far = makeCandidate({ pHash: '0000000000000000' });
    const result = selectImages([first, near, far]);
    expect(result.selected).toHaveLength(2);
    expect(result.rejected.some((item) => item.reason === 'near-duplicate')).toBe(true);
  });

  it('最多保留 maxImages 张，且优先评价顺序靠前的图片', () => {
    const later = makeCandidate({ reviewIndex: 5 });
    const earlier = makeCandidate({ reviewIndex: 1 });
    const result = selectImages([later, earlier], { maxImages: 1 });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0]!.url).toBe(earlier.url);
    expect(result.rejected.some((item) => item.reason === 'max-images')).toBe(true);
  });

  it('按最短边阈值过滤', () => {
    const candidate = makeCandidate({ width: 600, height: 400 });
    const result = selectImages([candidate]);
    expect(result.rejected[0]?.reason).toBe('too-small-side');
    expect(DEFAULT_IMAGE_OPTIONS.minSide).toBe(500);
  });

  it('优先高视觉相似图片，并排除低相似和明显掉队图片', () => {
    const low = makeCandidate({ visualScore: 0.2, reviewIndex: 0 });
    const high = makeCandidate({ visualScore: 0.9, reviewIndex: 5 });
    const nearBest = makeCandidate({ visualScore: 0.79, reviewIndex: 3 });
    const dropped = makeCandidate({ visualScore: 0.55, reviewIndex: 1 });
    const result = selectImages([low, high, nearBest, dropped], { maxImages: 4, visualMargin: 0.1 });

    expect(result.selected.map((item) => item.url)).toEqual([high.url, nearBest.url]);
    expect(result.rejected.some((item) => item.reason === 'low-visual-similarity')).toBe(true);
    expect(result.rejected.some((item) => item.reason === 'below-visual-match-band')).toBe(true);
  });

  it('1688 用户评价图优先于视觉分更高但来自淘宝的补图', () => {
    const source1688 = makeCandidate({
      sourceReviewId: '1688:https://detail.1688.com/offer/1.html#r1',
      preferenceRank: 1,
      visualScore: 0.12,
      reviewIndex: 8,
    });
    const taobao = makeCandidate({
      sourceReviewId: 'https://item.taobao.com/item.htm?id=1#r1',
      preferenceRank: 2,
      visualScore: 0.96,
      reviewIndex: 0,
    });
    const result = selectImages([taobao, source1688], { maxImages: 1, visualMargin: 0.1 });
    expect(result.selected).toHaveLength(1);
    expect(result.selected[0]?.url).toBe(source1688.url);
    expect(result.rejected.some((item) => item.reason === 'low-visual-similarity')).toBe(false);
  });

  it('用户在选图步骤确认的 1688 商品图优先于后续评价图', () => {
    const selectedSource = makeCandidate({
      sourceReviewId: 'source-1688#0',
      preferenceRank: 0,
      visualScore: 0.1,
    });
    const sourceReview = makeCandidate({
      sourceReviewId: '1688:https://detail.1688.com/offer/1.html#r1',
      preferenceRank: 1,
      visualScore: 0.99,
    });
    const result = selectImages([sourceReview, selectedSource], { maxImages: 1, visualMargin: 0.1 });
    expect(result.selected[0]?.url).toBe(selectedSource.url);
  });
});

describe('orderSelected', () => {
  it('生成递增 order 和横竖图得分', () => {
    const ordered = orderSelected([makeCandidate(), makeCandidate({ width: 500, height: 900 })]);
    expect(ordered.map((item) => item.order)).toEqual([0, 1]);
    expect(ordered[0]!.qualityScore).toBe(2);
    expect(ordered[1]!.qualityScore).toBe(0);
  });
});
