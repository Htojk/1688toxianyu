import { describe, expect, it } from 'vitest';
import { applyEvent, canAcceptEvent } from '@/orchestrator/task-machine';
import type { PublishTask, TaskError } from '@/shared/types';

function makeTask(overrides: Partial<PublishTask> = {}): PublishTask {
  return {
    id: 'task-machine-1',
    status: 'searching-taobao',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sourceProduct: {
      sourceId: '123',
      sourceUrl: 'https://detail.1688.com/offer/123.html',
      title: '1688 商品',
      price: 10,
      mainImages: ['https://cbu01.alicdn.com/a.jpg'],
      skuText: [],
      detailsText: '',
    },
    selectedImages: [],
    automation: { taobaoSearch: true, buyerShow: true, autoPublish: false },
    currentStep: 'searching-taobao',
    retryCount: 0,
    ...overrides,
  };
}

const error: TaskError = {
  code: 'TAOBAO_SEARCH_FAILED',
  message: '图搜失败',
  step: 'searching-taobao',
  retryable: true,
  at: '2026-01-01T00:00:00.000Z',
};

describe('任务状态机', () => {
  it('基础流程关闭淘宝和买家秀时，选图后直接生成文案，不打开淘宝', () => {
    const source = makeTask({
      status: 'collecting-1688',
      automation: { taobaoSearch: false, buyerShow: false, autoPublish: false },
    });
    const imageStep = applyEvent(source, { type: 'SOURCE_COLLECTED' }).task;
    const next = applyEvent(imageStep, {
      type: 'SOURCE_IMAGES_SELECTED',
      images: [{
        id: 'base-image',
        kind: 'source',
        url: 'https://cbu01.alicdn.com/a.jpg',
        width: 800,
        height: 800,
        sourceReviewId: 'source-1688#0',
      }],
    }).task;
    expect(next.status).toBe('generating-copy');
    expect(next.selectedImages).toHaveLength(1);
  });

  it('淘宝图搜可选：只开图搜不做买家秀时，核对价格后直接生成文案', () => {
    const task = makeTask({
      status: 'searching-taobao',
      automation: { taobaoSearch: true, buyerShow: false, autoPublish: false },
    });
    const next = applyEvent(task, {
      type: 'TAOBAO_MATCHED',
      match: {
        url: 'https://item.taobao.com/item.htm?id=8',
        title: '同款',
        listingPrice: 39.9,
        matchType: 'product-matched',
      },
    }).task;
    expect(next.status).toBe('generating-copy');
    expect(next.verifiedTaobaoPrices?.['https://item.taobao.com/item.htm?id=8']).toBe(39.9);
  });

  it('只开启买家秀但不开启淘宝时，1688 评价不足也直接进入文案，不强行打开淘宝', () => {
    const task = makeTask({
      status: 'collecting-1688-reviews',
      automation: { taobaoSearch: false, buyerShow: true, autoPublish: false },
    });
    const next = applyEvent(task, {
      type: 'SOURCE_REVIEWS_COLLECTED',
      images: [],
      enough: false,
    }).task;
    expect(next.status).toBe('generating-copy');
  });

  it('先采集 1688 用户评价图，足够时跳过淘宝，不足时才去淘宝补图', () => {
    const source = makeTask({ status: 'collecting-1688' });
    const imageStep = applyEvent(source, { type: 'SOURCE_COLLECTED' }).task;
    expect(imageStep.status).toBe('selecting-images');
    const reviewStep = applyEvent(imageStep, {
      type: 'SOURCE_IMAGES_SELECTED',
      images: [{
        id: 'listing-image',
        kind: 'source',
        url: 'https://cbu01.alicdn.com/a.jpg',
        width: 800,
        height: 800,
        sourceReviewId: 'source-1688#0',
      }],
    }).task;
    expect(reviewStep.status).toBe('collecting-1688-reviews');

    const one = {
      id: 'source-review-1',
      kind: 'review' as const,
      reviewSource: '1688' as const,
      url: 'https://cbu01.alicdn.com/review-1.jpg',
      width: 800,
      height: 800,
      sourceReviewId: '1688:https://detail.1688.com/offer/123.html#r1',
    };
    const insufficient = applyEvent(reviewStep, {
      type: 'SOURCE_REVIEWS_COLLECTED',
      images: [one],
      reviewCount: 1,
      enough: false,
    }).task;
    expect(insufficient).toMatchObject({
      status: 'searching-taobao',
      selectedImages: [one],
    });

    const nine = Array.from({ length: 9 }, (_, index) => ({
      ...one,
      id: `source-review-${index}`,
      url: `https://cbu01.alicdn.com/review-${index}.jpg`,
      sourceReviewId: `1688:https://detail.1688.com/offer/123.html#r${index}`,
    }));
    const enough = applyEvent(reviewStep, {
      type: 'SOURCE_REVIEWS_COLLECTED',
      images: nine,
      enough: true,
    }).task;
    expect(enough.status).toBe('generating-copy');
    expect(enough.selectedImages).toHaveLength(9);
  });

  it('淘宝补图失败重试时保留已经优先选中的 1688 评价图', () => {
    const sourceReview = {
      id: 'source-review',
      kind: 'review' as const,
      reviewSource: '1688' as const,
      url: 'https://cbu01.alicdn.com/review.jpg',
      width: 800,
      height: 800,
      sourceReviewId: '1688:https://detail.1688.com/offer/123.html#r1',
    };
    const taobaoReview = {
      ...sourceReview,
      id: 'taobao-review',
      reviewSource: 'taobao' as const,
      sourceReviewId: 'https://item.taobao.com/item.htm?id=1#r1',
    };
    const failed = makeTask({
      status: 'failed',
      failedStep: 'collecting-reviews',
      taobaoMatch: { url: 'https://item.taobao.com/item.htm?id=1', title: '同款', matchType: 'manual' },
      selectedImages: [sourceReview, taobaoReview],
    });
    const resumed = applyEvent(failed, { type: 'RETRY' }).task;
    expect(resumed.status).toBe('collecting-reviews');
    expect(resumed.selectedImages).toEqual([sourceReview]);
  });

  it('旧版图标误计的任务重试时使用新发布页，新版本部分成功时原页补图', () => {
    const failed = makeTask({ status: 'failed', failedStep: 'filling-xianyu', activeTabId: 55,
      lastError: { ...error, code: 'XIANYU_UPLOAD_FAILED', selectorsTried: { uploadedImages: 1 } } });
    expect(applyEvent(failed, { type: 'RETRY' }).task.activeTabId).toBeUndefined();
    failed.lastError!.selectorsTried!.previewSlots = 1;
    expect(applyEvent(failed, { type: 'RETRY' }).task.activeTabId).toBe(55);
  });
  it('补搜保留前一轮尝试、图片与可比价格，补搜无新增时也能进入定价', () => {
    const first = { url: 'https://item.taobao.com/item.htm?id=1', title: '同款', matchType: 'product-matched' as const };
    const second = { ...first, url: 'https://item.taobao.com/item.htm?id=2' };
    const task = makeTask({ status: 'collecting-reviews', taobaoCandidates: [first], taobaoMatch: first,
      taobaoReviewAttempts: [{ url: first.url, label: '甲店', reason: '新增 1 张' }],
      selectedImages: [{ id: 'img', kind: 'review', url: 'https://img.alicdn.com/a.jpg', width: 800, height: 800, sourceReviewId: 'a' }],
      verifiedTaobaoPrices: { [first.url]: 22 }, activeTabId: 1 });
    const resumed = applyEvent({ ...task, status: 'failed', failedStep: 'collecting-reviews' }, { type: 'RETRY', keepReviews: true });
    expect(resumed.task.selectedImages).toEqual(task.selectedImages);
    const search = applyEvent(resumed.task, { type: 'SEARCH_MORE', startIndex: 1 });
    expect(search.task).toMatchObject({ status: 'searching-taobao', searchStartIndex: 1, activeTabId: undefined });
    const next = applyEvent(search.task, { type: 'TAOBAO_MATCHED', match: second, candidates: [first, second] });
    expect(next.task).toMatchObject({ status: 'collecting-reviews', taobaoReviewAttempts: task.taobaoReviewAttempts,
      selectedImages: task.selectedImages, verifiedTaobaoPrices: task.verifiedTaobaoPrices, taobaoMatch: second });
    const completed = applyEvent(search.task, { type: 'REVIEWS_COLLECTED', images: task.selectedImages });
    expect(completed.task.status).toBe('generating-copy');
    expect(applyEvent(makeTask(), { type: 'REVIEWS_COLLECTED', images: [] }).changed).toBe(false);
  });

  it('记住原图搜标签页，当前页无同款时可以续查，换图和手选时清除翻页记录', () => {
    const nextPage = { page: 2, tabId: 22, seenIds: ['1', '2'] };
    const empty = applyEvent(makeTask(), { type: 'SEARCH_MORE', startIndex: 0, nextPage });
    expect(empty.task).toMatchObject({ status: 'searching-taobao', taobaoNextPage: nextPage });
    const match = { url: 'https://item.taobao.com/item.htm?id=3', title: '同款', matchType: 'product-matched' as const };
    const third = { ...nextPage, page: 3, seenIds: ['1', '2', '3'] };
    const current = applyEvent(empty.task, { type: 'TAOBAO_MATCHED', match, nextPage: third });
    expect(current.task).toMatchObject({ status: 'collecting-reviews', taobaoNextPage: third });
    const switched = applyEvent(current.task, { type: 'SEARCH_MORE', startIndex: 1 });
    expect(switched.task.taobaoNextPage).toBeUndefined();
    const manual = applyEvent(empty.task, { type: 'TAOBAO_MATCHED', match: { ...match, matchType: 'manual' } });
    expect(manual.task.taobaoNextPage).toBeUndefined();
    expect(applyEvent(current.task, { type: 'REVIEWS_COLLECTED', images: [] }).task.taobaoNextPage).toBeUndefined();
  });

  it('按顺序推进并保存图搜结果', () => {
    const result = applyEvent(makeTask(), {
      type: 'TAOBAO_MATCHED',
      match: { url: 'https://item.taobao.com/item.htm?id=1', title: '淘宝同款', rank: 1, matchType: 'default-first-valid' },
    });
    expect(result.changed).toBe(true);
    expect(result.task.status).toBe('collecting-reviews');
    expect(result.task.taobaoMatch?.url).toContain('taobao.com');
    expect(result.task.activeTabId).toBeUndefined();
  });

  it('文案生成后进入独立的计算售价步骤，再进入发布页填写', () => {
    const copy = applyEvent(makeTask({ status: 'generating-copy' }), {
      type: 'COPY_GENERATED',
      content: { title: '测试商品', description: '测试描述内容足够长。', price: 30, tags: ['测试'] },
      usedFallback: true,
    }).task;
    expect(copy.status).toBe('calculating-price');
    const priced = applyEvent({ ...copy, activeTabId: 88 }, {
      type: 'PRICE_CALCULATED',
      pricing: {
        unitCost: 10,
        shippingCost: 5,
        minimumPrice: 25.01,
        suggestedPrice: 31.5,
        comparablePrices: [],
      },
    }).task;
    expect(priced.status).toBe('filling-xianyu');
    expect(priced.generatedContent?.price).toBe(30);
    expect(priced.activeTabId).toBe(88);
  });

  it('拒绝与当前状态不符的事件（幂等）', () => {
    const task = makeTask({ status: 'collecting-reviews' });
    const result = applyEvent(task, {
      type: 'TAOBAO_MATCHED',
      match: { url: 'https://item.taobao.com/item.htm?id=1', title: 'x', rank: 1, matchType: 'default-first-valid' },
    });
    expect(result.changed).toBe(false);
    expect(result.task).toBe(task);
    expect(canAcceptEvent('collecting-reviews', 'TAOBAO_MATCHED')).toBe(false);
  });

  it('LISTING_PUBLISHED 只能在等待人工确认时触发', () => {
    expect(canAcceptEvent('filling-xianyu', 'LISTING_PUBLISHED')).toBe(false);
    expect(canAcceptEvent('waiting-confirmation', 'LISTING_PUBLISHED')).toBe(true);
    const result = applyEvent(makeTask({ status: 'waiting-confirmation' }), {
      type: 'LISTING_PUBLISHED',
      listing: { itemId: '999', url: 'https://www.goofish.com/item?id=999', captureMethod: 'automatic' },
    });
    expect(result.changed).toBe(true);
    expect(result.task.status).toBe('saving-mapping');
    expect(result.task.xianyuListing?.itemId).toBe('999');
  });

  it('失败记录 failedStep，重试回到失败步骤', () => {
    const failed = applyEvent(makeTask(), { type: 'FAIL', error });
    expect(failed.task.status).toBe('failed');
    expect(failed.task.failedStep).toBe('searching-taobao');
    expect(failed.task.retryCount).toBe(0);

    const retried = applyEvent(failed.task, { type: 'RETRY' });
    expect(retried.task.status).toBe('searching-taobao');
    expect(retried.task.retryCount).toBe(1);
    expect(retried.task.lastError).toBeUndefined();
    expect(retried.task.failedStep).toBeUndefined();
  });

  it('重复失败与对终态取消均被拒绝', () => {
    const failed = applyEvent(makeTask(), { type: 'FAIL', error });
    const again = applyEvent(failed.task, { type: 'FAIL', error });
    expect(again.changed).toBe(false);

    const cancelled = applyEvent(makeTask(), { type: 'CANCEL' });
    expect(cancelled.task.status).toBe('cancelled');
    const cancelAgain = applyEvent(cancelled.task, { type: 'CANCEL' });
    expect(cancelAgain.changed).toBe(false);
  });

  it('只有失败任务可以重试', () => {
    const result = applyEvent(makeTask({ status: 'collecting-reviews' }), { type: 'RETRY' });
    expect(result.changed).toBe(false);
  });

  it('旧任务只有一个自动候选时重新图搜，手动选择的商品仍从评价步骤重试', () => {
    const match = { url: 'https://item.taobao.com/item.htm?id=1', title: '同款', matchType: 'default-first-valid' } as const;
    const failed = makeTask({ status: 'failed', failedStep: 'collecting-reviews', taobaoMatch: match });
    const automatic = applyEvent(failed, { type: 'RETRY' });
    expect(automatic.task.status).toBe('searching-taobao');
    expect(automatic.task.taobaoMatch).toBeUndefined();
    const manual = applyEvent({ ...failed, taobaoMatch: { ...match, matchType: 'manual' } }, { type: 'RETRY' });
    expect(manual.task.status).toBe('collecting-reviews');
    expect(manual.task.taobaoMatch?.url).toBe(match.url);
  });

  it('重试旧版已核对的三家商店时重新图搜以获取更多候选', () => {
    const taobaoCandidates = [1, 2, 3].map((rank) => ({ url: `https://item.taobao.com/item.htm?id=${rank}`,
      title: '同款', matchType: 'product-matched' as const, rank }));
    const result = applyEvent(makeTask({ status: 'failed', failedStep: 'collecting-reviews',
      taobaoMatch: taobaoCandidates[0], taobaoCandidates }), { type: 'RETRY' });
    expect(result.task.status).toBe('searching-taobao');
    expect(result.task.taobaoCandidates).toBeUndefined();
  });
});
