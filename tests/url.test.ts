import { describe, expect, it } from 'vitest';
import {
  extract1688Id,
  extractTaobaoItemId,
  extractXianyuItemId,
  isLikelyAdUrl,
  isTaobaoDetailUrl,
  isTaobaoImageResultsPage,
  isXianyuItemUrl,
  isXianyuPublishUrl,
  normalize1688Url,
  normalizeImageUrl,
  normalizeXianyuUrl,
  sanitizeUrlForLog,
} from '@/shared/url';

describe('1688 URL', () => {
  it('提取商品 ID 并规范化链接', () => {
    expect(extract1688Id('https://detail.1688.com/offer/123456789.html?spm=a.b.c')).toBe('123456789');
    expect(normalize1688Url('https://m.1688.com/offer/987654321.html')).toBe(
      'https://detail.1688.com/offer/987654321.html',
    );
  });

  it('拒绝非 1688 域名', () => {
    expect(extract1688Id('https://example.com/offer/123.html')).toBeNull();
  });
});

describe('淘宝 URL', () => {
  it('支持 item.htm?id 和 /item/ 两种形式', () => {
    expect(extractTaobaoItemId('https://item.taobao.com/item.htm?id=456789')).toBe('456789');
    expect(extractTaobaoItemId('https://detail.tmall.com/item/123456.htm')).toBe('123456');
  });

  it('识别图搜结果中的广告链接', () => {
    expect(isLikelyAdUrl('https://click.simba.taobao.com/cc?ad_id=1')).toBe(true);
    expect(isLikelyAdUrl('https://item.taobao.com/item.htm?id=1')).toBe(false);
  });

  it('区分可接管的商品页、图搜结果和普通搜索', () => {
    expect(isTaobaoDetailUrl('https://detail.tmall.com/item.htm?id=7788')).toBe(true);
    expect(isTaobaoDetailUrl('https://s.taobao.com/?id=7788')).toBe(false);
    expect(isTaobaoImageResultsPage(new URL('https://s.taobao.com/search?app=imgsearch&tfsid=fixture'))).toBe(true);
    expect(isTaobaoImageResultsPage(new URL('https://s.taobao.com/?localImgKey=localImgSearchKey1_fixture'))).toBe(true);
    expect(isTaobaoImageResultsPage(new URL('https://s.taobao.com/?localImgKey='))).toBe(false);
    expect(isTaobaoImageResultsPage(new URL('https://s.taobao.com/search?q=保温杯'))).toBe(false);
  });
});

describe('闲鱼 URL', () => {
  it('解析商品 ID、链接并按 ID 规范化', () => {
    expect(extractXianyuItemId('https://www.goofish.com/item?id=555123')).toBe('555123');
    expect(normalizeXianyuUrl('555123')).toBe('https://www.goofish.com/item?id=555123');
    expect(normalizeXianyuUrl('https://www.goofish.com/item?id=555123&spm=x')).toBe(
      'https://www.goofish.com/item?id=555123',
    );
  });

  it('区分发布页与商品页', () => {
    expect(isXianyuPublishUrl('https://www.goofish.com/publish')).toBe(true);
    expect(isXianyuPublishUrl('https://www.goofish.com/item?id=1')).toBe(false);
    expect(isXianyuItemUrl('https://www.goofish.com/item?id=1')).toBe(true);
    expect(isXianyuItemUrl('https://www.goofish.com/publish')).toBe(false);
    expect(isXianyuItemUrl('https://www.goofish.com/publish?id=678909')).toBe(false);
    expect(isXianyuItemUrl('https://www.goofish.com/personal?id=678909')).toBe(false);
  });

  it('拒绝无效链接', () => {
    expect(normalizeXianyuUrl('not-a-url')).toBeNull();
    expect(normalizeXianyuUrl('https://example.com/item?id=1')).toBeNull();
  });
});

describe('图片 URL 与日志脱敏', () => {
  it('去除尺寸后缀并升级 https', () => {
    expect(normalizeImageUrl('//cbu01.alicdn.com/a.jpg_400x400.jpg')).toBe(
      'https://cbu01.alicdn.com/a.jpg',
    );
    expect(normalizeImageUrl('http://img.alicdn.com/b.jpg_Q90.jpg')).toBe(
      'https://img.alicdn.com/b.jpg',
    );
  });

  it('脱敏后只保留域名、路径和敏感度较低的商品 ID', () => {
    expect(
      sanitizeUrlForLog('https://www.goofish.com/item?id=123&token=secret&foo=bar'),
    ).toBe('www.goofish.com/item?id=123');
  });
});
