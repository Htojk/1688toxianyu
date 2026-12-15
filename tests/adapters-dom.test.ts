import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { extractSourceProduct } from '@/adapters/alibaba-1688';
import { capture1688Pricing } from '@/adapters/alibaba-1688-pricing';
import { SELECTORS } from '@/shared/selectors';
import { collectReviewsFromDom } from '@/adapters/taobao-detail';
import { rankTaobaoResults, taobaoImageSearchAdapter } from '@/adapters/taobao-image-search';
import { DEFAULT_SETTINGS } from '@/shared/constants';
import { createProductMatcher } from '@/shared/product-match';

/**
 * 这些测试用 happy-dom 构造“尽可能接近真实页面结构”的 HTML，
 * 只验证适配器的解析逻辑，不代表真实已登录页面的选择器已联调通过。
 */
const win = new Window({ url: 'https://detail.1688.com/offer/123456.html' });

beforeAll(() => {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = win;
  globals.document = win.document;
  globals.HTMLElement = win.HTMLElement;
  globals.HTMLImageElement = win.HTMLImageElement;
  globals.HTMLMetaElement = win.HTMLMetaElement;
  globals.HTMLInputElement = win.HTMLInputElement;
  // happy-dom 默认没有布局尺寸，这里给所有元素一个可见的矩形
  const elementProto = win.Element.prototype as unknown as {
    getBoundingClientRect: (...args: unknown[]) => unknown;
  };
  elementProto.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 100,
    bottom: 100,
    width: 100,
    height: 100,
    toJSON: () => ({}),
  });
});

afterAll(() => {
  win.close();
});

describe('1688 商品解析', () => {
  const freight = (html: string) => {
    win.document.body.innerHTML = html;
    return capture1688Pricing('123456', SELECTORS.ali1688, undefined, win.document as unknown as Document, win.location.href).sourceShippingCost;
  };
  it.each([
    ['<div><span>浙江金华 送至 陕西西安</span><span>预计12月16日送达</span><span>运费</span><i>￥</i><b>3</b><small>.50</small></div><div>退货包运费</div>', 3.5],
    ['<div class="od-DeliveryInfo">送至西安 运费：5.00元 满99元包邮 退货包运费</div>', 5],
    ['<div>送至西安 <span>运费</span> <span>6.80</span></div>', 6.8],
    ['<div>浙江金华送至陕西西安 预计12月16日送达 包邮</div>', 0],
    ['<div class="mainLogistics">快递：免运费 退货包运费</div>', 0],
    ['<div class="offer-logistics">运费 0 元</div>', 0],
    ['<div class="shippingFee">￥4.25</div>', 4.25],
    ['<div><span title="运费￥4.50">运费</span></div>', 4.5],
    ['<div>送至西安 <span aria-describedby="details">运费</span></div><aside id="details">首件5元，续件1元</aside>', 5],
    ['<div class="logistics">送至西安 快递 ¥6.50 满30元免邮</div>', 6.5],
    ['<div>送至西安 运费￥5.50</div><aside>推荐商品 运费￥8</aside>', 5.5],
  ])('自动读取当前地区单件运费 %s', (html, fee) => {
    expect(freight(html)).toBe(fee);
  });

  it.each([
    '退货包运费 7天无理由退货 运费险',
    '运费险￥1.00',
    '满100元免运费',
    '满3件包邮',
    '运费 ￥5.50 起',
    '<span>运费￥5.50</span><small>起</small>',
    '<span>运费</span><b class="freight">￥5.50</b><span>起</span>',
    '满¥99<span class="logistics-tag">包邮</span>',
    '运费 5元起',
    '运费￥3.50 - ￥8.50',
    '运费到付',
    '运费 首重5元，续重2元',
    '运费 ￥5.00 快递 ￥8.00',
    '运费减免￥2',
    '运费：待计算 <span hidden>运费￥4</span>',
  ])('不把条件、区间或售后权益当成单件运费 %s', (label) => {
    expect(freight(`<div class="offer-logistics">送至西安 ${label}</div>`)).toBeUndefined();
  });

  it('读取拆开的 ¥0.10 和运费，跳过起批数量和售后运费', () => {
    win.document.body.innerHTML = `<div class="price">推荐商品 ¥99</div><div class="price-text">1个起批</div>
      <div id="mainPrice"><span>热销款</span><span>￥</span><strong>0</strong><span>.10</span><span>1个起批</span><span>60天老客价</span></div>
      <div class="offer-logistics">浙江金华送至陕西西安 <strong>运费￥5.50</strong></div><div>退货包运费</div>`;
    const quote = capture1688Pricing('123456', SELECTORS.ali1688, undefined, win.document as unknown as Document, win.location.href);
    expect(quote).toMatchObject({ price: 0.1, unitPriceUncertain: false, sourceShippingCost: 5.5 });
  });

  it('同一商品有多个展示价时优先采用最高价格，避免按低价引流 SKU 低估成本', () => {
    const doc = win.document as unknown as Document;
    win.document.body.innerHTML = `<div id="mainPrice">￥0.10–￥0.80</div>
      <div data-sku-id="1234" aria-selected="true">铜钱 ￥0.40</div><div class="offer-logistics">满 100 元包邮</div>`;
    expect(capture1688Pricing('123456', SELECTORS.ali1688, undefined, doc, win.location.href))
      .toEqual({ price: 0.8, unitPriceUncertain: false, sourceSkuId: '1234', sourceShippingCost: undefined });
    expect(capture1688Pricing('123456', SELECTORS.ali1688, '9999', doc, win.location.href).price).toBe(0.8);
  });
  it('页面结构化 SKU 报价有多个价格时选择最高采购价', () => {
    win.document.body.innerHTML = `
      <div id="mainPrice">￥2.00–￥5.00</div>
      <div class="offer-logistics">送至西安 运费￥6</div>
      <script>
        window.context = { result: {
          global: { globalData: { model: { tradeModel: { offerId: '123456' } } } },
          data: { mainPrice: { fields: {
            finalPriceModel: { tradeWithoutPromotion: { skuMapOriginal: [
              { skuId: '1', price: '2.00' }, { skuId: '2', price: '5.00' }, { skuId: '3', price: '3.50' }
            ] } },
            priceModel: { currentPrices: [{ beginAmount: 1, price: '2.00' }] }
          } } }
        } };
      </script>`;
    const quote = capture1688Pricing('123456', SELECTORS.ali1688, '2', win.document as unknown as Document, win.location.href);
    expect(quote.price).toBe(5);
    expect(quote.sourceShippingCost).toBe(6);
  });
  it('提取标题、价格、主图、SKU 与描述', () => {
    win.document.head.innerHTML = `
      <title>测试杯子 - 阿里巴巴</title>
      <meta property="og:image" content="https://cbu01.alicdn.com/img/test.jpg_400x400.jpg" />
      <meta name="description" content="这是 1688 商品的详细描述。" />
    `;
    win.document.body.innerHTML = `
      <h1 class="offer-title">工厂直供 保温杯</h1>
      <div class="price-text">¥12.50</div>
      <div class="detail-gallery-turn"><img class="detail-gallery-img" src="https://cbu01.alicdn.com/img/test.jpg_400x400.jpg"></div>
      <div class="sku-item">红色</div>
      <div class="sku-item">500ml</div>
    `;

    const product = extractSourceProduct(
      win.document as unknown as Document,
      'https://detail.1688.com/offer/123456.html?spm=a.b.c',
    );
    expect(product.sourceId).toBe('123456');
    expect(product.sourceUrl).toBe('https://detail.1688.com/offer/123456.html');
    expect(product.title).toContain('保温杯');
    expect(product.price).toBe(12.5);
    expect(product.mainImages).toEqual(['https://cbu01.alicdn.com/img/test.jpg']);
    expect(product.skuText).toContain('红色');
    expect(product.detailsText).toContain('详细描述');
  });

  it('只采集已匹配商品的相册数据，不把其他区域的图片当作候选', () => {
    win.document.head.innerHTML = '<title>测试商品</title><meta property="og:image" content="https://img.alicdn.com/store.png">';
    win.document.body.innerHTML = `
      <header><img src="https://img.alicdn.com/avatar.png"></header>
      <div class="img-list-wrapper"><img src="https://img.alicdn.com/banner.png"></div>
    `;
    const doc = win.document as unknown as Document;
    const url = 'https://detail.1688.com/offer/123456.html';
    expect(extractSourceProduct(doc, url, ['//img.alicdn.com/main.png']).mainImages)
      .toEqual(['https://img.alicdn.com/main.png']);
    expect(() => extractSourceProduct(doc, url)).toThrow(/未识别到 1688 商品相册/);
  });

  it('缺少商品 ID 时抛出明确错误', () => {
    expect(() =>
      extractSourceProduct(win.document as unknown as Document, 'https://example.com/offer/1.html'),
    ).toThrow(/1688 商品 ID/);
  });
});

describe('淘宝图搜结果选择', () => {
  it('卖家 ID 为占位值时按店名区分，从图片链接读取缺失的商品标题', () => {
    win.document.body.innerHTML = ['甲店', '乙店', '甲店'].map((name, index) =>
      `<article data-name="item" data-seller-id="0"><a href="https://item.taobao.com/item.htm?id=${index + 10}"><img alt="保温杯" src="//img.alicdn.com/item-${index}.jpg_400x400.jpg"></a>
        <span class="shopNameText">${name}</span></article>`).join('');
    const anchors = [...win.document.querySelectorAll('a')] as unknown as HTMLAnchorElement[];
    const results = rankTaobaoResults(anchors, { title: '保温杯', skuText: [] });
    expect(results.map(({ shopName }) => shopName)).toEqual(['甲店', '乙店']);
    expect(results[0]?.imageUrl).toBe('https://img.alicdn.com/item-0.jpg');
  });

  it('低销量淘宝店优先于高销量天猫店，只有天猫时按销量保留不同店铺备选', () => {
    const wrapper = win.document.body;
    wrapper.innerHTML = `
      <a href="https://click.simba.taobao.com/cc?ad_id=1" title="广告商品">广告</a>
      <a href="https://item.taobao.com/item.htm?id=111" title="低销量">销量 36</a>
      <a href="https://item.taobao.com/item.htm?id=111" title="重复链接">销量 36</a>
      <div data-name="item"><a href="https://detail.tmall.com/item.htm?id=222">最高销量</a><span class="realSales">1.2万+人付款</span><span class="shopNameText">甲店</span></div>
      <div data-name="item"><a href="https://detail.tmall.com/item.htm?id=444">同店商品</a><span class="realSales">8千件已售</span><span class="shopNameText">甲店</span></div>
      <div data-name="item"><a href="https://detail.tmall.com/item.htm?id=555">第二销量</a><span class="realSales">已售 1,302+</span><span class="shopNameText">乙店</span></div>
    `;
    const anchors = [...wrapper.querySelectorAll('a')] as unknown as HTMLAnchorElement[];
    const result = rankTaobaoResults(anchors);
    expect(result.map((item) => [item.rank, item.salesCount, item.shopName])).toEqual([[1, 36, undefined]]);
    expect(rankTaobaoResults(anchors.slice(3)).map(item => [item.rank, item.salesCount, item.shopName, item.isTmall])).toEqual([
      [1, 12000, '甲店', true], [2, 1302, '乙店', true],
    ]);
  });

  it('识别淘宝链接背后的天猫店铺、图标和平台参数，不依赖商品标题中的天猫字样', () => {
    win.document.body.innerHTML = `
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=11">保温杯</a><img alt="天猫"></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=12">保温杯</a><a href="https://shop123.tmall.com/">店铺</a></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=13&isTmall=true">保温杯</a></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=14">天猫同款保温杯</a></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=16">保温杯</a><span>天猫</span></article>
      <article data-name="item"><a href="https://chaoshi.detail.tmall.com/item.htm?id=15">保温杯</a></article>`;
    const anchors = [...win.document.querySelectorAll('a')] as unknown as HTMLAnchorElement[];
    expect(rankTaobaoResults(anchors).map(item => item.title)).toEqual(['天猫同款保温杯']);
  });

  it('通过同款核对后优先高销量，最多留下十家不同商家', () => {
    const source = { title: '厨房玻璃密封罐', skuText: [] };
    win.document.body.innerHTML = Array.from({ length: 12 }, (_, index) => `
      <article data-name="item" data-seller-id="${index}">
        <a href="https://item.taobao.com/item.htm?id=${501 + index}">${index === 11 ? '玻璃密封罐' : source.title}</a>
        <span class="realSales">${index === 11 ? '１.２万＋人已付款' : `月销 ${index * 60 + 20}`}</span>
      </article>`).join('');
    const anchors = [...win.document.querySelectorAll('a')] as unknown as HTMLAnchorElement[];
    const results = rankTaobaoResults(anchors, source);
    expect(results).toHaveLength(10);
    expect(results[0]).toMatchObject({ salesCount: 12000, rank: 1, url: 'https://item.taobao.com/item.htm?id=512' });
    expect(results[9]).toMatchObject({ salesCount: 140, rank: 10, url: 'https://item.taobao.com/item.htm?id=503' });
  });

  it('没有有效结果时返回空列表', () => {
    const wrapper = win.document.createElement('div');
    wrapper.innerHTML = '<a href="https://click.simba.taobao.com/cc?ad_id=1">广告</a>';
    const anchors = [...wrapper.querySelectorAll('a')] as unknown as HTMLAnchorElement[];
    expect(rankTaobaoResults(anchors)).toEqual([]);
  });

  it('进店文案不当成店名，相同展示名的不同卖家依商家 ID 区分', () => {
    const wrapper = win.document.body;
    wrapper.innerHTML = `
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=201">甲</a><span class="shopName">进店 ›</span></article>
      <article data-name="itemNT"><a href="https://item.tmall.com/item.htm?id=202">乙</a><span class="shopName">进店</span></article>
      <article data-name="item" data-seller-id="11"><a href="https://item.taobao.com/item.htm?id=203">丙</a><span class="shopName">同名店</span><span class="realSales">120</span></article>
      <article data-name="item" data-seller-id="12"><a href="https://item.taobao.com/item.htm?id=204">丁</a><span class="shopName">同名店</span></article>
    `;
    const anchors = [...wrapper.querySelectorAll('a')] as unknown as HTMLAnchorElement[];
    expect(rankTaobaoResults(anchors.slice(0, 2)).map(({ title }) => title)).toEqual(['甲']);
    expect(rankTaobaoResults(anchors.slice(1, 2))[0]).toMatchObject({ title: '乙', isTmall: true, shopName: undefined });
    expect(rankTaobaoResults(anchors.slice(2)).map(({ title }) => title)).toEqual(['丙', '丁']);
  });

  it('普通黑檀成品拍排除高销量斯蒂卡、碳素拍和底板', () => {
    const source = { title: '普通黑檀乒乓拍', skuText: ['横拍'] };
    win.document.body.innerHTML = `
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=301">斯帝卡STIGA 黑檀乒乓球拍</a><span class="realSales">20万</span></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=302">碳素乒乓球拍</a><span class="realSales">15万</span></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=303">黑檀乒乓球拍底板</a><span class="realSales">10万</span></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=304">横拍 黑檀木乒乓球拍成品拍</a><span class="realSales">200</span></article>
      <article data-name="item"><a href="https://item.taobao.com/item.htm?id=305">黑檀木乒乓球拍</a><span class="realSales">300</span></article>
    `;
    const anchors = [...win.document.querySelectorAll('a')] as unknown as HTMLAnchorElement[];
    expect(rankTaobaoResults(anchors, source).map((item) => item.url.split('=')[1])).toEqual(['305', '304']);
    expect(createProductMatcher(source)({ title: '黑檀乒乓拍', brand: 'STIGA' }).reason).toContain('斯蒂卡');
    expect(createProductMatcher({ title: '斯帝卡黑檀乒乓拍' })({ title: 'STIGA 黑檀木乒乓球拍' }).reason).toBeUndefined();
  });
});

describe('淘宝搜同款上传', () => {
  const sourceProduct = {
    sourceId: '123456',
    sourceUrl: 'https://detail.1688.com/offer/123456.html',
    title: '保温杯',
    price: 12.5,
    mainImages: ['https://cbu01.alicdn.com/example.png'],
    skuText: [],
    detailsText: '',
  };

  it.each(['file', 'paste'])('等待异步加载的搜同款入口，并通过 %s 提交主图', async (method) => {
    vi.useFakeTimers();
    vi.stubGlobal('DataTransfer', win.DataTransfer);
    vi.stubGlobal('ClipboardEvent', win.ClipboardEvent);
    vi.stubGlobal('Event', win.Event);
    vi.stubGlobal('File', win.File);
    vi.stubGlobal('Blob', win.Blob);
    try {
      win.document.body.innerHTML = `
        <div hidden>扫码登录</div>
        <span>订单验证码帮助</span>
        <div id="search"></div>
      `;
      const search = win.document.querySelector('#search')!;
      const fetchImage = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,AA==', mime: 'image/png' }));
      const log = vi.fn();
      const onImage = vi.fn((_file: unknown) => {
        search.insertAdjacentHTML('beforeend', '<a href="https://item.taobao.com/item.htm?id=111">保温杯同款</a>');
      });
      setTimeout(() => {
        search.innerHTML = '<button aria-label="搜同款"><span>搜同款</span></button>';
        search.querySelector('button')!.addEventListener('click', () => {
          setTimeout(() => {
            search.insertAdjacentHTML('beforeend', '<div class="search-image-container"></div>');
            const panel = search.querySelector('.search-image-container')!;
            if (method === 'file') {
              panel.innerHTML = '<input type="file" accept="image/*" hidden>';
              const file = panel.querySelector('input')!;
              file.addEventListener('change', () => onImage(file.files[0]));
            } else {
              panel.addEventListener('paste', (event) => {
                onImage((event as InstanceType<typeof win.ClipboardEvent>).clipboardData?.files[0]);
              });
            }
          }, 1100);
        });
      }, 500);

      const result = taobaoImageSearchAdapter.execute({
        sourceProduct,
        context: {
          taskId: 'search-1',
          log,
          fetchImage,
          getSettings: async () => DEFAULT_SETTINGS,
          getTaskImages: async () => [],
        },
      }, new AbortController().signal);
      void result.catch(() => undefined);
      await vi.runAllTimersAsync();
      expect(onImage, JSON.stringify(log.mock.calls)).toHaveBeenCalledTimes(1);
      expect(onImage.mock.calls[0]?.[0]).toMatchObject({ name: 'xianyu-source-0.png', type: 'image/png', size: 1 });
      expect(fetchImage).toHaveBeenCalledWith(sourceProduct.mainImages[0]);
      await expect(result).resolves.toMatchObject({ candidates: [{ url: 'https://item.taobao.com/item.htm?id=111', rank: 1 }] });
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('当前页有同款时先返回，收到续查指令后仅点击一次加载更多，排除已查商品', async () => {
    vi.useFakeTimers();
    const oldUrl = win.location.href;
    try {
      win.happyDOM.setURL('https://s.taobao.com/?localImgKey=fixture');
      const first = 'https://item.taobao.com/item.htm?id=111';
      const second = 'https://item.taobao.com/item.htm?id=222';
      win.document.body.innerHTML = `<a href="${first}">保温杯同款</a><button aria-label="下一页">下一页</button>`;
      const turn = vi.fn(() => {
        setTimeout(() => win.document.body.insertAdjacentHTML('beforeend', `<a href="${second}">保温杯同款</a>`), 800);
      });
      win.document.querySelector('button')!.addEventListener('click', turn);
      const context = { taskId: 'page-test', log: vi.fn(), fetchImage: vi.fn(),
        getSettings: async () => DEFAULT_SETTINGS, getTaskImages: async () => [] };
      const signal = new AbortController().signal;
      const scan = taobaoImageSearchAdapter.execute({ sourceProduct, context }, signal);
      await vi.runAllTimersAsync();
      const result = await scan;
      expect(result.candidates.map(({ url }) => url)).toEqual([first]);
      expect(turn).not.toHaveBeenCalled();
      const nextPage = { tabId: 5, page: 2, seenIds: result.nextPageSeenIds! };
      for (let i = 0; i < 2; i++) {
        const resumed = taobaoImageSearchAdapter.execute({ sourceProduct, context, nextPage }, signal);
        await vi.runAllTimersAsync();
        expect((await resumed).candidates.map(({ url }) => url)).toEqual([second]);
        expect(turn).toHaveBeenCalledTimes(1);
      }
      expect(context.fetchImage).not.toHaveBeenCalled();
    } finally {
      win.happyDOM.setURL(oldUrl);
      vi.useRealTimers();
    }
  });

  it('出现真实的验证码弹窗时停止图搜', async () => {
    win.document.body.innerHTML = '<div role="dialog">请完成滑动验证</div>';
    const fetchImage = vi.fn();
    await expect(taobaoImageSearchAdapter.execute({
      sourceProduct,
      context: {
        taskId: 'search-2',
        log: vi.fn(),
        fetchImage,
        getSettings: async () => DEFAULT_SETTINGS,
        getTaskImages: async () => [],
      },
    }, new AbortController().signal)).rejects.toMatchObject({ code: 'TAOBAO_CAPTCHA' });
    expect(fetchImage).not.toHaveBeenCalled();
  });
});

describe('淘宝买家秀解析', () => {
  it('提取评价文本与图片，并规范化图片地址', () => {
    win.document.body.innerHTML = `
      <div class="ItemHeader"><h1 class="mainTitle">淘宝同款保温杯</h1></div>
      <div class="rate-item">
        <div class="content">质量不错，保温效果很好，物流也很快。</div>
        <img class="buyer-avatar" src="https://img.alicdn.com/avatar.jpg" />
        <img src="https://img.alicdn.com/imgextra/i1/abc.jpg_400x400.jpg" />
      </div>
      <div class="rate-item">
        <div class="content">和描述一致，回购第二次了。</div>
      </div>
    `;
    const reviews = collectReviewsFromDom(win.document as unknown as Document);
    expect(reviews.productTitle).toContain('保温杯');
    expect(reviews.reviews).toHaveLength(2);
    expect(reviews.reviews[0]?.text).toContain('保温效果');
    expect(reviews.reviews[0]?.images[0]).toBe('https://img.alicdn.com/imgextra/i1/abc.jpg');
    expect(reviews.reviews[0]?.images).toHaveLength(1);
    expect(reviews.reviews[0]?.index).toBe(0);
  });
});
