import { describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import {
  extract1688ScoutDetail,
  extract1688ScoutProducts,
  parseScoutDispatchHours,
  parseScoutMinOrder,
  parseScoutPriceRange,
  parseScoutRate,
  parseScoutSales,
  parseScoutShipping,
} from '@/adapters/alibaba-1688-scout';
import {
  build1688SearchUrl,
  mergeScoutProduct,
  pickDiverseTopProducts,
  scoreScoutProductsForQuery,
  selectProductsForInspection,
  type ScoutProduct,
} from '@/shared/product-scout';

const product = (overrides: Partial<ScoutProduct>): ScoutProduct => ({
  offerId: '1001',
  url: 'https://detail.1688.com/offer/1001.html',
  title: '黄铜印规 篆刻定位工具',
  price: 35,
  salesCount: 50000,
  salesLabel: '已售 5万+',
  shippingCost: 0,
  positiveRate: 98,
  repeatBuyerRate: 32,
  shopName: '甲店',
  minOrderQuantity: 1,
  dispatchHours: 48,
  tags: ['一件代发', '48小时发货', '7天无理由', '源头工厂'],
  dataSource: 'detail',
  ...overrides,
});

describe('1688 选品指标解析', () => {
  it('解析销量、价格、运费和比例', () => {
    expect(parseScoutSales('已售 1.2万+件')).toMatchObject({ count: 12000 });
    expect(parseScoutSales('3千+人付款')).toMatchObject({ count: 3000 });
    expect(parseScoutSales('全网3100+件')).toMatchObject({ count: 3100 });
    expect(parseScoutSales('40+件')).toMatchObject({ count: 40 });
    expect(parseScoutPriceRange('¥35.50-42.80 运费 ¥6')).toEqual({ min: 35.5, max: 42.8 });
    expect(parseScoutShipping('48小时发货 包邮')).toBe(0);
    expect(parseScoutShipping('运费 ¥6')).toBe(6);
    expect(parseScoutRate('好评率 98.5%', '好评率?')).toBe(98.5);
    expect(parseScoutRate('回头率：32%', '回头率|复购率')).toBe(32);
    expect(parseScoutMinOrder('1件起批')).toBe(1);
    expect(parseScoutMinOrder('2件起购')).toBe(2);
    expect(parseScoutDispatchHours('48小时内发货')).toBe(48);
    expect(parseScoutDispatchHours('当天发货')).toBe(24);
  });

  it('从搜索结果卡片提取候选并去重', () => {
    const win = new Window({ url: 'https://s.1688.com/selloffer/offer_search.htm?keywords=印规' });
    win.document.body.innerHTML = `
      <div data-h5-type="offerCard">
        <a href="https://detail.1688.com/offer/1001.html" title="黄铜印规 篆刻定位工具">黄铜印规 篆刻定位工具</a>
        <a href="https://detail.1688.com/offer/1001.html"><img alt="黄铜印规"></a>
        <span class="price">¥35.50-42.80</span>
        <span>已售 1.2万+件</span>
        <span class="shop-name">甲工艺品厂</span>
        <span>运费 ¥6</span>
        <span>一件代发 48小时发货 7天无理由 源头工厂</span>
        <span>回头率 28% 好评率 98%</span>
      </div>
      <div data-h5-type="offerCard">
        <a href="https://detail.1688.com/offer/1002.html" title="纯铜鲁班尺 30cm">纯铜鲁班尺 30cm</a>
        <span class="price">¥28.80</span>
        <span>成交 3000+件</span>
        <span>包邮 支持代发</span>
      </div>`;
    const extracted = extract1688ScoutProducts(win.document as unknown as Document);
    expect(extracted.offerLinks).toBe(3);
    expect(extracted.products).toHaveLength(2);
    expect(extracted.products[0]).toMatchObject({
      offerId: '1001',
      title: '黄铜印规 篆刻定位工具',
      price: 35.5,
      priceMax: 42.8,
      salesCount: 12000,
      shippingCost: 6,
      positiveRate: 98,
      repeatBuyerRate: 28,
      shopName: '甲工艺品厂',
      dispatchHours: 48,
    });
    expect(extracted.products[0]?.tags).toEqual(
      expect.arrayContaining(['一件代发', '48小时发货', '7天无理由', '源头工厂']),
    );
    expect(extracted.products[1]).toMatchObject({
      offerId: '1002',
      price: 28.8,
      salesCount: 3000,
      shippingCost: 0,
    });
  });

  it('从新版卡片标题节点提取商品名，不把服务评分和店铺名当成标题', () => {
    const win = new Window({ url: 'https://s.1688.com/selloffer/offer_search.htm?keywords=白钢篆刻刀&charset=utf8' });
    win.document.body.innerHTML = `
      <a class="offerCard--dMshu5T4" href="https://detail.1688.com/offer/2001.html">
        <div class="hoverPanel--x">淮安测试商贸有限公司 综合服务 采购咨询 4.0 物流时效 3.4</div>
        <div class="titleText--abc">白钢篆刻刀 平口3*8MM 手工石刻印章刀</div>
        <div class="price--abc">¥6.20</div>
        <div class="sales--abc">400+件</div>
        <div class="companyName--abc">淮安测试商贸有限公司</div>
        <div>退货包运费 先采后付 回头率49% 好评率100%的口碑商品</div>
      </a>`;
    const extracted = extract1688ScoutProducts(win.document as unknown as Document);
    expect(extracted.products[0]).toMatchObject({
      offerId: '2001',
      title: '白钢篆刻刀 平口3*8MM 手工石刻印章刀',
      price: 6.2,
      salesCount: 400,
      positiveRate: 100,
      repeatBuyerRate: 49,
    });
  });

  it('从商品详情提取好评、复购和履约信息', () => {
    const win = new Window({ url: 'https://detail.1688.com/offer/1001.html' });
    win.document.body.innerHTML = `
      <div data-testid="offer-title">黄铜印规 篆刻定位工具</div>
      <div class="price-text">¥36.80</div>
      <div>已售 5000+件 好评率 97.5% 回头率 32%</div>
      <div>1件起批 48小时发货 一件代发 7天无理由 退货包运费</div>
      <div>运费 ¥5</div>`;
    const detail = extract1688ScoutDetail(
      win.document as unknown as Document,
      'https://detail.1688.com/offer/1001.html',
    );
    expect(detail).toMatchObject({
      offerId: '1001',
      title: '黄铜印规 篆刻定位工具',
      price: 36.8,
      salesCount: 5000,
      positiveRate: 97.5,
      repeatBuyerRate: 32,
      minOrderQuantity: 1,
      dispatchHours: 48,
      shippingCost: 5,
      dataSource: 'detail',
    });
  });
});

describe('自动选品评分', () => {
  it('综合销量、运费、好评、价格、利润和履约条件排序', () => {
    const ranked = scoreScoutProductsForQuery(
      [
        product({ offerId: 'strong' }),
        product({
          offerId: 'weak',
          price: 72,
          salesCount: 600,
          salesLabel: '已售 600',
          shippingCost: 15,
          positiveRate: 84,
          repeatBuyerRate: 5,
          dispatchHours: 120,
          minOrderQuantity: 5,
          tags: [],
        }),
      ],
      '黄铜印规',
      80,
    );
    expect(ranked[0]?.offerId).toBe('strong');
    expect(ranked[0]?.score).toBeGreaterThan(ranked[1]?.score ?? 100);
    expect(ranked[0]?.estimatedGrossProfit).toBe(45);
  });

  it('优先选择不同店铺，并限制详情补查时单店占比', () => {
    const ranked = scoreScoutProductsForQuery(
      [
        product({ offerId: 'a1', shopName: '甲店' }),
        product({ offerId: 'a2', shopName: '甲店', price: 36 }),
        product({ offerId: 'a3', shopName: '甲店', price: 37 }),
        product({ offerId: 'b1', shopName: '乙店', price: 38 }),
        product({ offerId: 'c1', shopName: '丙店', price: 39 }),
      ],
      '黄铜印规',
      80,
    );
    const top = pickDiverseTopProducts(ranked, 3);
    expect(new Set(top.map((entry) => entry.shopName)).size).toBe(3);
    const inspect = selectProductsForInspection(ranked, 4);
    expect(inspect.filter((entry) => entry.shopName === '甲店')).toHaveLength(2);
    expect(inspect).toHaveLength(4);
  });

  it('详情补查结果覆盖搜索页缺失字段', () => {
    const merged = mergeScoutProduct(
      product({
        shippingCost: undefined,
        positiveRate: undefined,
        dataSource: 'search',
      }),
      {
        shippingCost: 0,
        positiveRate: 99,
        repeatBuyerRate: 35,
        tags: ['48小时发货'],
        dataSource: 'detail',
      },
    );
    expect(merged).toMatchObject({
      shippingCost: 0,
      positiveRate: 99,
      repeatBuyerRate: 35,
      dataSource: 'detail',
    });
    expect(merged.tags).toEqual(expect.arrayContaining(['一件代发', '48小时发货']));
  });

  it('1688 搜索链接显式声明 UTF-8，避免中文关键词被错误解码', () => {
    const url = build1688SearchUrl('白钢篆刻刀');
    expect(url).toContain('charset=utf8');
    expect(decodeURIComponent(new URL(url).searchParams.get('keywords') ?? '')).toBe('白钢篆刻刀');
  });
});
