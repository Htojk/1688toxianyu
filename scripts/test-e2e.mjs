import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { chromium } from 'playwright';

function findInstalledChromium() {
  if (process.env.E2E_CHROMIUM_PATH && existsSync(process.env.E2E_CHROMIUM_PATH)) {
    return process.env.E2E_CHROMIUM_PATH;
  }
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ||
    join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright');
  try {
    const versions = readdirSync(root)
      .filter((name) => /^chromium-\d+$/u.test(name))
      .sort((left, right) => Number(right.split('-')[1]) - Number(left.split('-')[1]));
    for (const version of versions) {
      const executable = join(root, version, 'chrome-win64', 'chrome.exe');
      if (existsSync(executable)) return executable;
    }
  } catch {
    // 交给 Playwright 默认浏览器解析。
  }
}

const sourceUrl = 'https://detail.1688.com/offer/123456.html';
const searchUrl = 'https://s.taobao.com/';
const tmallUrl = 'https://detail.tmall.com/item.htm?id=7800';
const mostSoldUrl = 'https://item.taobao.com/item.htm?id=8899';
const sameShopUrl = 'https://item.taobao.com/item.htm?id=8811';
const thirdShopUrl = 'https://item.taobao.com/item.htm?id=9900';
const fourthShopUrl = 'https://item.taobao.com/item.htm?id=1133';
const additionalShopUrls = Array.from({ length: 7 }, (_, index) => `https://item.taobao.com/item.htm?id=${1200 + index}`);
const brandedDecoyUrl = 'https://item.taobao.com/item.htm?id=1144';
const wrongMaterialUrl = 'https://item.taobao.com/item.htm?id=1155';
const publishUrl = 'https://www.goofish.com/publish';
const listingUrl = 'https://www.goofish.com/item?id=678909';
const unrelatedUrl = 'https://www.goofish.com/item?id=987654';
const cdn = 'https://img.alicdn.com';
const sourceTitle = '普通黑檀乒乓拍';
const loginRetry = process.argv.includes('--login-retry');
const uploadRetry = process.argv.includes('--upload-retry');
const freightRefresh = process.argv.includes('--freight-refresh');
const quoteRefresh = process.argv.includes('--quote-refresh') || freightRefresh;
const manual = process.argv.includes('--manual') || quoteRefresh;
const itemUrl = manual ? 'https://item.tmall.com/item.htm?id=7788' : 'https://item.taobao.com/item.htm?id=7788';
const newTab = process.argv.includes('--new-tab');
const insufficient = process.argv.includes('--insufficient');
const mismatch = process.argv.includes('--mismatch');
const moreShops = process.argv.includes('--more-shops');
const zero = process.argv.includes('--zero');
const refill = process.argv.includes('--refill');
const tmallOnly = process.argv.includes('--tmall-only');
const tmallFirst = process.argv.includes('--tmall-first');
const multiSearch = zero || refill || tmallFirst || tmallOnly;
const delayedReviewDrawer = !manual && !newTab && !insufficient && !mismatch && !moreShops && !multiSearch;
const visitedMerchants = [];
const pageTurns = [];
const deepSeekUrl = 'https://api.deepseek.com/chat/completions';
const modelRequests = [];
const profileRoot = resolve(tmpdir());
const profile = await mkdtemp(join(profileRoot, 'xianyu-extension-e2e-'));
const extensionPath = resolve('.output/chrome-mv3');
const resultRoute = newTab ? '/?localImgKey=localImgSearchKey1_fixture' : '/search?app=imgsearch&tfsid=fixture';

const sourcePage = `
  <title>${sourceTitle} - 阿里巴巴</title><meta property="og:image" content="${cdn}/shop.png">
  <header><h1>测试供应商</h1><img src="${cdn}/shop.png"></header>
  <div class="price-text">${freightRefresh ? '¥0.10' : quoteRefresh ? '1个起批' : '¥12.50'}</div><div class="sku-item">横拍 7层</div>
  ${delayedReviewDrawer ? '<div><span>浙江金华送至陕西西安</span><span>预计12月16日送达</span><span>运费</span><b>￥</b><span>6</span><span>.50</span>满99元包邮</div><div>退货包运费</div>' : ''}
  <div class="img-list-wrapper"><img src="${cdn}/shop.png"></div>
  <div class="detail-gallery-turn"><img class="detail-gallery-img" src="${cdn}/${manual ? 'source.webp' : 'alternate.webp'}"></div>
  <script>
    window.context = { result: {
      global: { globalData: { model: { tradeModel: { offerId: ${manual ? '999999' : '123456'} } } } },
      data: { gallery: { fields: { mainImage: ['${cdn}/${manual ? 'shop.png' : 'source.webp'}'], offerImgList: ['${cdn}/alternate.webp'] } } },
    } };
  </script>`;
const searchPage = `
  <p>验证码帮助</p><div hidden>扫码登录</div>
  <button type="button" onclick="location.assign('/search?q=wrong')">搜索</button>
  <div class="items"><a href="https://item.taobao.com/item.htm?id=1001">搜索前的推荐</a></div>
  <script>
    setTimeout(() => {
      const camera = document.createElement('button');
      camera.className = 'search-img-btn';
      camera.textContent = '搜同款';
      camera.onclick = () => setTimeout(() => {
        const panel = document.createElement('div');
        panel.className = 'image-search-context-wrapper';
        panel.textContent = '按图片搜索';
        panel.insertAdjacentHTML('beforeend', '<input type="file" id="image-search-custom-file-input" accept=".jpg,.jpeg,.png" hidden>');
        const search = document.createElement('button');
        search.textContent = '搜索';
        let prepared = false;
        let route = '${resultRoute}';
        search.onclick = () => location.assign(prepared ? route : '/search?q=too-early');
        ${newTab ? '' : 'panel.append(search);'}
        document.body.append(panel);
        panel.querySelector('input').onchange = async (event) => {
          const file = event.target.files[0];
          if (!file) return;
          const bytes = new Uint8Array(await file.arrayBuffer());
          const reject = () => {
            panel.querySelector('button')?.remove();
            panel.insertAdjacentHTML('beforeend', '<button type="button">重试</button>');
          };
          if (file.type !== 'image/jpeg' || !file.name.endsWith('.jpg') || bytes[0] !== 255 || bytes[1] !== 216) {
            reject();
            return;
          }
          const bitmap = await createImageBitmap(file);
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(bitmap, 0, 0);
          const [left, right] = [80, 430].map(x => ctx.getImageData(x, 400, 1, 1).data[1]);
          bitmap.close();
          const alternate = left < 80 && right > 180;
          if (${multiSearch} && alternate) route += '&alternate=1';
          const correctSource = ${newTab ? 'alternate' : '(left > 180 && right < 80) || (' + multiSearch + ' && alternate)'};
          if (!correctSource) {
            reject();
            return;
          }
          ${newTab ? `window.open('${resultRoute}', '_blank');` : `setTimeout(() => {
            const preview = new Image(80, 80);
            preview.onload = () => { prepared = true; };
            preview.src = URL.createObjectURL(file);
            panel.append(preview);
          }, 650);`}
        };
      }, 450);
      document.body.append(camera);
    }, 350);
  </script>`;
function resultCard(url, shop, sales, title = sourceTitle, displayedPrice = 36) {
  return `<article data-name="item"><a href="${url}">${title}</a><span data-price="${displayedPrice}">¥${displayedPrice}</span><span class="realSales">${sales}</span>
    <span class="shopNameText">${shop}</span></article>`;
}

const merchantCards = [
  resultCard(fourthShopUrl, '丁店', '已售 200'), resultCard(itemUrl, '乙店', '已售 2千+', '横拍 黑檀木乒乓球拍 成品拍', 40.5),
  resultCard(thirdShopUrl, '丙店', '1,000人付款'),
  ...(insufficient || moreShops || delayedReviewDrawer ? additionalShopUrls.map((url, index) =>
    resultCard(url, `后续店 ${index + 5}`, `月销 ${190 - index * 10}`)) : []),
];
const topSellerCards = [resultCard(mostSoldUrl, '甲店', '1.2万+人已付款', sourceTitle, 34.5), resultCard(sameShopUrl, '甲店', '9千件已售')];
const tmallCard = resultCard(tmallUrl, '天猫高销店', '月销 80万');
const resultsPage = `
  ${delayedReviewDrawer ? '<div role="tablist"><button role="tab">天猫</button><button role="tab" onclick="window.taobaoClicks=(window.taobaoClicks||0)+1">淘宝</button></div>' : ''}
  ${delayedReviewDrawer ? '<style>main article { min-height: 175px; }</style>' : ''}
  ${delayedReviewDrawer ? '<ul role="tablist"><li class="next-tabs-tab active" role="tab" aria-selected="true"><div class="next-tabs-tab-inner">综合</div></li><li class="next-tabs-tab" role="tab" aria-selected="false"><div class="next-tabs-tab-inner" id="sales">销量</div></li></ul>' : ''}
  <main class="items">
    ${mismatch ? '' : tmallCard}
    <a href="https://click.simba.taobao.com/cc?ad_id=3">广告</a>
    ${resultCard(brandedDecoyUrl, '高销店', '9万+件已售', '斯帝卡 STIGA 黑檀乒乓球拍')}
    ${resultCard(wrongMaterialUrl, '碳素店', '6万+件已售', '碳素乒乓球拍')}
    ${mismatch ? '' : moreShops ? merchantCards[1] : merchantCards.join('')}
    ${mismatch ? '' : delayedReviewDrawer ? `<script>
      window.salesSortClicks = 0;
      document.querySelector('#sales').addEventListener('click', (event) => {
        window.salesSortClicks++;
        event.target.closest('[role="tab"]').setAttribute('aria-selected', 'true');
        window.addEventListener('scroll', () => setTimeout(() =>
          document.querySelector('main').insertAdjacentHTML('beforeend', ${JSON.stringify(topSellerCards.join(''))}), 4500), { once: true });
      });
    </script>` : topSellerCards.join('')}
  </main>
  ${moreShops || newTab || insufficient ? `<button aria-label="下一页" id="nextPage">下一页</button><script>
    const pages = ${JSON.stringify([merchantCards.slice(0, 3).join(''), merchantCards.slice(3).join('')])};
    document.querySelector('#nextPage').onclick = async function () {
      await window.recordPageTurn();
      const content = pages.shift();
      this.disabled = !pages.length;
      document.querySelector('main').innerHTML = content;
    };
  </script>` : ''}`;
const reviewNames = Array.from({ length: 9 }, (_, index) => `review-${index + 1}`);
const detailPage = (names, title = sourceTitle, brand = '') => `
  <div id="tbpc-detail-item-title"><h1>${title} 天猫同款</h1></div>
  ${brand ? `<div data-attr-name="品牌">品牌：${brand}</div>` : ''}
  <button role="tab" data-tab="review" onclick="document.querySelector('#reviews').hidden = false">有图评价</button>
  <section id="reviews" hidden>
    <div class="rate-item">文字评价 <img class="buyer-avatar" src="${cdn}/shop.png" width="80" height="80"></div>
    ${names.map((name, index) => `<div class="rate-item">测试评价 ${index}<img src="${cdn}/${name}.png" width="80" height="80"></div>`).join('')}
  </section>`;
const drawerDetailPage = `
  <main><h1>${sourceTitle} 商品详情</h1><div id="review-entry"></div></main>
  <script>
    const mount = document.querySelector('#review-entry');
    const stats = { tab: 0, all: 0, photos: 0, scroll: 0 };
    window.reviewStats = stats;
    const names = ${JSON.stringify(['review-1', 'review-duplicate-2', ...reviewNames.slice(4)])};
    const card = (name) => '<div class="Comment--fixture" style="height:100px">图文评价<img src="${cdn}/' + name + '.png" width="80" height="80"></div>';
    setTimeout(() => {
      const reviewTab = document.createElement('div');
      reviewTab.className = 'tabDetailItemTitle--fixture';
      reviewTab.textContent = '用户评价（1.2万+）';
      mount.append(reviewTab);
      reviewTab.onclick = () => {
        stats.tab++;
        setTimeout(() => {
          const all = document.createElement('div');
          all.className = 'ShowButton--fixture';
          all.textContent = '查看全部评价';
          mount.append(all);
          all.onclick = () => {
            stats.all++;
            setTimeout(() => {
              const drawer = document.createElement('div');
              drawer.setAttribute('role', 'dialog');
              drawer.setAttribute('aria-label', '全部评价');
              drawer.innerHTML = '<button type="button">有图（6）</button><div id="viewport" style="height:90px;overflow:auto"></div>';
              mount.append(drawer);
              const viewport = drawer.querySelector('#viewport');
              drawer.querySelector('button').onclick = () => {
                stats.photos++;
                viewport.innerHTML = card(names[0]) + '<div style="height:120px"></div>';
                viewport.addEventListener('scroll', () => {
                  stats.scroll++;
                  setTimeout(() => viewport.insertAdjacentHTML('beforeend', names.slice(1).map(card).join('')), 150);
                }, { once: true });
              };
            }, 500);
          };
        }, 600);
      };
    }, 450);
  </script>`;
const publishPage = `
  <header><div class="login-box">登录</div></header>
  <section class="login-panel" id="session" role="dialog">
    <div class="modal-mask">扫码登录</div><div class="modal-body">请登录</div>
    <div class="modal-footer">登录后发布</div>
  </section>
  <template id="fields">
  <textarea placeholder="描述一下你的闲置" maxlength="1000"></textarea>
  <input type="text" aria-label="原价" placeholder="0.00">
  <input type="number" placeholder="0.00">
  ${delayedReviewDrawer ? `
    <div class="imgList--fixture"></div>
    <div class="ant-upload"><input id="photo" type="file" multiple accept="image/png,image/jpeg,image/webp" hidden>
      <div class="upload-item--fixture"><div class="upload-content--fixture">
        <img src="${cdn}/shop.png" width="12" height="12"><span>添加首图</span>
      </div></div>
    </div>` : '<div class="upload-previews"></div><input id="photo" type="file" accept="image/*" hidden>'}
  <button type="button" onclick="document.body.dataset.submitted = 'true'">发布</button>
  </template>
  <script>
    window.restoreSession = () => {
      document.querySelector('#session').style.opacity = '0';
      document.body.append(document.querySelector('#fields').content.cloneNode(true));
      window.received = [];
      document.querySelector('#photo').onchange = (event) => {
        if (event.target.multiple) {
          const files = Array.from(event.target.files);
          const partial = ${uploadRetry} && !window.received.length;
          window.received.push(files.map(f => f.name));
          const list = document.querySelector('.imgList--fixture');
          files.slice(0, partial ? 4 : undefined).forEach((file, index) => {
            const slot = document.createElement('div');
            slot.className = 'preview-container--fixture';
            slot.innerHTML = '<img width="24" height="24" src="${cdn}/shop.png"><img style="display:none" width="96" height="96" src="${cdn}/shop.png">';
            list.append(slot);
            setTimeout(() => {
              slot.firstElementChild.remove();
              const thumb = new Image(96, 96);
              thumb.className = 'fixture-thumbnail';
              thumb.src = URL.createObjectURL(file);
              slot.append(thumb);
              slot.insertAdjacentHTML('beforeend', '<div class="delete-btn--fixture"><img width="16" height="16" src="${cdn}/shop.png"></div>');
            }, 500 + index * 100);
          });
          if (partial) setTimeout(() => document.body.insertAdjacentHTML('beforeend',
            '<div class="ant-message-error">图片上传失败</div>'), 1500);
          event.target.value = '';
          return;
        }
        if (event.target.files.length !== 1) return;
        window.received.push({ type: event.target.files[0].type, size: event.target.files[0].size });
        const img = new Image(80, 80);
        img.src = URL.createObjectURL(event.target.files[0]);
        setTimeout(() => document.querySelector('.upload-previews').append(img), 250);
        event.target.value = '';
      };
    };
    ${loginRetry ? '' : 'setTimeout(window.restoreSession, 2200);'}
  </script>`;

const html = (body) => `<!doctype html><html lang="zh"><head><meta charset="utf-8"></head><body>${body}</body></html>`;
let context;
let panel;
const unloadWarnings = [];
function observePermissionsPolicy(page) {
  page.on('console', (message) => {
    if (/permissions policy violation: unload/i.test(message.text())) unloadWarnings.push(message.text());
  });
}

try {
  const requestedChannel = process.env.E2E_BROWSER_CHANNEL;
  const installedChromium = requestedChannel ? undefined : findInstalledChromium();
  context = await chromium.launchPersistentContext(profile, {
    // Chrome 137+ 禁用了命令行侧载扩展；使用 Playwright Chromium 验证 MV3 行为。
    ...(installedChromium ? { executablePath: installedChromium } : { channel: requestedChannel || 'chromium' }),
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--enable-unsafe-extension-debugging',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  context.on('page', observePermissionsPolicy);
  for (const page of context.pages()) observePermissionsPolicy(page);
  let browserSession;
  let id;
  try {
    browserSession = await context.browser().newBrowserCDPSession();
    ({ id } = await browserSession.send('Extensions.loadUnpacked', { path: extensionPath }));
  } catch {
    // 新版 Chrome 可能只允许命令行加载扩展；从扩展 Service Worker URL 获取 ID。
    const worker = context.serviceWorkers()[0] ??
      await context.waitForEvent('serviceworker', { timeout: 10_000 });
    id = new URL(worker.url()).host;
  }
  const source = context.pages()[0];
  panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await context.exposeFunction('recordPageTurn', async () => {
    const visited = [...visitedMerchants];
    const progress = await panel.evaluate(async () => {
      const { lastTaskId } = await chrome.storage.local.get('lastTaskId');
      const { data } = await chrome.runtime.sendMessage({ type: 'GET_TASK', taskId: lastTaskId });
      return { completed: data.taobaoReviewAttempts?.length ?? 0, images: data.selectedImages.length };
    });
    pageTurns.push({ visited, ...progress });
  });
  await panel.evaluate(async (defaultShippingCost) => {
    await chrome.storage.local.set({
      settings: {
        reviewScrollRounds: 1,
        defaultShippingCost,
        features: { taobaoSearch: true, buyerShow: true },
      },
    });
  }, manual || delayedReviewDrawer ? null : 6.5);
  if (delayedReviewDrawer) {
    await panel.getByRole('button', { name: '设置', exact: true }).click();
    assert.equal(await panel.getByLabel('接口地址', { exact: true }).inputValue(), 'https://api.deepseek.com');
    assert.equal(await panel.getByLabel('模型名称').inputValue(), 'deepseek-flash');
    await panel.getByLabel(/^API Key/).fill('fixture-key');
    await panel.getByRole('button', { name: '保存设置', exact: true }).click();
    await panel.getByText('设置已保存到本机').waitFor();
    await panel.getByRole('button', { name: '铺货进度', exact: true }).click();
  }

  const { imagePayloads, reviewPayloads } = await source.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    const ctx = canvas.getContext('2d');
    const imagePayloads = Array.from({ length: 10 }, (_, pattern) => {
      const image = ctx.createImageData(512, 512);
      let rng = 1351 + pattern;
      for (let y = 0; y < 512; y++) {
        for (let x = 0; x < 512; x++) {
          rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
          const light = [x < 256, y < 256, (x < 256) === (y < 256), Math.abs(x - y) < 128,
            x % 256 < 128, y % 256 < 128, (x % 256 < 128) === (y % 256 < 128),
            x % 128 < 64, y % 128 < 64, (x % 128 < 64) === (y % 128 < 64)][pattern];
          const offset = 4 * (y * 512 + x);
          image.data[offset] = (light ? 160 : 20) + (rng >>> 27);
          image.data[offset + 1] = light ? 220 : 40;
          image.data[offset + 2] = light ? 240 : 60;
          image.data[offset + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
      return { png: canvas.toDataURL('image/png').split(',')[1], webp: canvas.toDataURL('image/webp').split(',')[1] };
    });
    // 同一商品结构，加入不同边缘遮挡块模拟不同角度/背景，同时保证内容哈希和感知哈希不同。
    const reviewPayloads = Array.from({ length: 9 }, (_, variant) => {
      const image = ctx.createImageData(512, 512);
      const shift = variant * 3;
      for (let y = 0; y < 512; y++) {
        for (let x = 0; x < 512; x++) {
          const baseLight = x + shift < 256;
          let blocked = false;
          for (let block = 0; block < 5; block++) {
            const bx = (variant * 43 + block * 149 + 32) % 416;
            const by = (variant * 67 + block * 181 + 32) % 416;
            if (x >= bx && x < bx + 64 && y >= by && y < by + 64) {
              blocked = true;
              break;
            }
            const barX = (variant * 37 + block * 101 + 17) % 492;
            if (x >= barX && x < barX + 20) {
              blocked = true;
              break;
            }
          }
          const light = blocked ? false : baseLight;
          const offset = 4 * (y * 512 + x);
          image.data[offset] = light ? 174 : 28;
          image.data[offset + 1] = light ? 222 : 48;
          image.data[offset + 2] = light ? 238 : 68;
          image.data[offset + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
      return { png: canvas.toDataURL('image/png').split(',')[1] };
    });
    return { imagePayloads, reviewPayloads };
  });
  const assets = [
    ['source.webp', imagePayloads[0].webp, 'image/webp'],
    ['alternate.webp', imagePayloads[2].webp, 'application/octet-stream'],
    ['shop.png', imagePayloads[1].png, 'image/png'],
    ...reviewNames.map((name, index) => [`${name}.png`, reviewPayloads[index].png, 'image/png']),
    ['review-duplicate-2.png', reviewPayloads[1].png, 'image/png'],
  ];
  const images = new Map(assets.map(([name, data, type]) =>
    [`${cdn}/${name}`, { contentType: type, body: Buffer.from(data, 'base64') }],
  ));
  if (manual) {
    const large = images.get(`${cdn}/review-1.png`);
    large.body = Buffer.concat([large.body, Buffer.alloc(5 * 1024 * 1024)]);
    large.contentType = 'application/octet-stream';
  }
  const pages = new Map([
    [sourceUrl, sourcePage], [searchUrl, manual ? '<p>当前版没有图搜入口</p>' : searchPage],
    [`https://s.taobao.com${resultRoute}`, tmallFirst || tmallOnly ? tmallCard : multiSearch ? topSellerCards.join('') : resultsPage],
    [`https://s.taobao.com${resultRoute}&alternate=1`, tmallOnly ? tmallCard : tmallFirst ? topSellerCards.join('') :
      resultCard(sameShopUrl, '甲店', '已售 10000') +
      (zero ? `<button aria-label="下一页" onclick="window.recordPageTurn(); this.disabled=true;
        document.querySelector('article a').href='${tmallUrl}'">下一页</button>` : resultCard(itemUrl, '乙店', '月销 1200'))],
    [tmallUrl, detailPage(reviewNames)],
    [mostSoldUrl, zero ? detailPage([]) : tmallFirst ? detailPage(reviewNames) : newTab ? detailPage(reviewNames, sourceTitle, 'STIGA') :
      detailPage([...reviewNames.slice(0, delayedReviewDrawer ? 4 : 2), 'missing'])],
    [itemUrl, delayedReviewDrawer ? drawerDetailPage : detailPage(refill ? reviewNames.slice(2) :
      insufficient || moreShops ? reviewNames.slice(2, 5) : reviewNames.slice(0, 6))],
    [sameShopUrl, detailPage(reviewNames)], [thirdShopUrl, detailPage([])],
    [fourthShopUrl, detailPage(insufficient ? [] : moreShops ? reviewNames.slice(5, 8) : reviewNames)],
    ...additionalShopUrls.map((url, index) => [url, detailPage(insufficient && index < 6 ? [] : reviewNames)]),
    [brandedDecoyUrl, detailPage(reviewNames, '斯蒂卡黑檀乒乓拍')], [wrongMaterialUrl, detailPage(reviewNames, '碳素乒乓球拍')],
    [publishUrl, publishPage], [listingUrl, '<h1>模拟发布成功</h1>'],
    [unrelatedUrl, '<h1>其他闲鱼商品</h1>'],
  ]);
  await context.route('https://**/*', async (route) => {
    const url = route.request().url();
    if (url === deepSeekUrl) {
      modelRequests.push({ data: route.request().postDataJSON(), authorization: route.request().headers().authorization });
      const description = modelRequests.length === 1 ? '平时打横拍的看看这把。黑檀木的，底板是7层。\n\n这把[售价]。习惯直拍的别选错啦。' :
        '这把是黑檀横拍。底板是7层。\n\n[售价]出。拍前看准握法哦。';
      const title = modelRequests.length === 1 ? '黑檀乒乓球拍' : '黑檀横拍乒乓球拍';
      return route.fulfill({ json: { choices: [{ message: { content: JSON.stringify({
        title, description, price: modelRequests.length === 1 ? 29 : 29.9, tags: ['闲鱼', '乒乓球拍', '运动装备', '横拍'],
      }) } }] } });
    }
    if (route.request().isNavigationRequest() && url.includes('/item.htm?id=')) visitedMerchants.push(url);
    const body = pages.get(url);
    if (body !== undefined) {
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        headers: { 'Permissions-Policy': 'unload=()' },
        body: html(body),
      });
    }
    const image = images.get(url);
    if (image) return route.fulfill(image);
    return route.abort();
  });

  await source.goto(sourceUrl);
  const button = source.getByRole('button', { name: '铺货至闲鱼', exact: true });
  await button.waitFor();
  assert.equal(await button.count(), 1);
  await button.click();
  await panel.getByRole('button', { name: '使用所选图片继续', exact: true }).waitFor({ timeout: 30000 });
  await panel.getByRole('button', { name: '使用所选图片继续', exact: true }).click();
  if (manual) {
    await panel.getByText(/TAOBAO_IMAGE_UPLOAD_UNAVAILABLE/).waitFor({ timeout: 20000 });
    await panel.getByLabel('手动选好同款后，粘贴淘宝或天猫商品链接').fill(itemUrl);
    await panel.getByRole('button', { name: '使用该商品继续铺货' }).click();
    await panel.getByText(/PRICING_INPUT_REQUIRED/).waitFor({ timeout: 35000 });
    assert.equal(context.pages().some((page) => page.url() === publishUrl), false);
    if (freightRefresh) {
      await source.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<div>送至西安 <span id="fee" aria-describedby="fee-tip">运费 ¥3起</span></div>');
        document.getElementById('fee').addEventListener('mouseover', () => {
          setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<aside id="fee-tip">首件5.50元，续件1元</aside>'), 300);
        }, { once: true });
      });
      await panel.getByRole('button', { name: '核算售价并继续' }).click();
    } else if (quoteRefresh) {
      await source.evaluate(() => document.body.insertAdjacentHTML('afterbegin', `<div id="mainPrice"><span>热销款</span><span>￥</span><strong>0</strong><span>.10</span><span>1个起批</span></div><div class="offer-logistics">送至西安 运费￥5.50</div>`));
      await panel.getByRole('button', { name: '重试当前步骤' }).click();
    } else {
      await panel.getByLabel('单件采购成本（元）').fill('15');
      await panel.getByLabel('单件运费（元）').fill('0');
      await panel.getByRole('button', { name: '核算售价并继续' }).click();
    }
  }
  if (loginRetry) {
    await panel.getByText(/XIANYU_LOGIN_REQUIRED/).waitFor({ timeout: 100000 });
    const blocked = context.pages().find((page) => page.url() === publishUrl);
    assert.ok(blocked);
    const previous = await panel.evaluate(async () => {
      const { lastTaskId } = await chrome.storage.local.get('lastTaskId');
      return (await chrome.runtime.sendMessage({ type: 'GET_TASK', taskId: lastTaskId })).data;
    });
    assert.equal(previous.selectedImages.length, 9);
    assert.equal(previous.lastError.selectorsTried.loginGate, 4);
    assert.equal(previous.lastError.selectorsTried.loginBlocking, 1);
    assert.equal(previous.lastError.selectorsTried.priceInput, 0);
    // 模拟用户重新加载新版扩展，原发布页不刷新，已缓存的任务必须还能续填。
    // 用与首次加载相同的方式重新加载临时扩展，保留原有存储与发布标签页。
    if (!browserSession) throw new Error('当前 Chromium 不支持扩展重载 CDP 接口');
    const reloaded = await browserSession.send('Extensions.loadUnpacked', { path: extensionPath });
    assert.equal(reloaded.id, id);
    panel = await context.newPage();
    await panel.goto(`chrome-extension://${id}/sidepanel.html`, { waitUntil: 'domcontentloaded' });
    await panel.getByText(/XIANYU_LOGIN_REQUIRED/).waitFor();
    assert.equal(await panel.evaluate(async () => (await chrome.storage.local.get('lastTaskId')).lastTaskId), previous.id);
    await blocked.evaluate(() => window.restoreSession());
    await panel.getByRole('button', { name: '重试当前步骤' }).click();
    await panel.getByRole('button', { name: '打开闲鱼标签页' }).waitFor({ timeout: 30000 });
    assert.equal(context.pages().filter((page) => page.url() === publishUrl).length, 1);
    assert.equal(await blocked.locator('.fixture-thumbnail').count(), 9);
    assert.equal(Number(await blocked.getByRole('spinbutton').inputValue()), previous.generatedContent.price);
    assert.equal(modelRequests.length, 1);
  }
  const openPublish = panel.getByRole('button', { name: '打开闲鱼标签页' });
  if (uploadRetry) {
    await panel.getByText(/XIANYU_UPLOAD_FAILED/).waitFor({ timeout: 85000 });
    await panel.locator('.error-box').getByText(/已确认 4\/9 张/).waitFor();
    const blocked = context.pages().find((page) => page.url() === publishUrl);
    await blocked.locator('.ant-message-error').evaluate(el => el.remove());
    await panel.getByRole('button', { name: '重试当前步骤' }).click();
  }
  if (mismatch) {
    await panel.getByText(/TAOBAO_PRODUCT_MISMATCH/).waitFor({ timeout: 25000 });
    assert.equal(await panel.getByLabel('手动选好同款后，粘贴淘宝或天猫商品链接').isVisible(), true);
    assert.equal(await openPublish.isVisible(), false);
  } else if (insufficient) {
    await openPublish.waitFor({ timeout: 120000 });
    const attempts = panel.getByRole('list', { name: '已尝试商家' }).getByRole('listitem');
    assert.equal(await attempts.count(), 10);
    assert.match(await attempts.nth(0).innerText(), /甲店.*下载失败 1 张.*新增 2 张/);
    assert.match(await attempts.nth(1).innerText(), /乙店.*新增 3 张.*累计 5 张/);
    assert.match(await attempts.nth(2).innerText(), /丙店.*未找到用户评价图/);
    assert.match(await attempts.nth(9).innerText(), /后续店 10.*未找到用户评价图/);
    await panel.getByText(/评价图不足 6 张。已尝试 10 家，去重后可用 5 张/).waitFor();
  } else {
    await openPublish.waitFor({ timeout: 90000 });
  }

  const task = await panel.evaluate(async () => {
    const { lastTaskId } = await chrome.storage.local.get('lastTaskId');
    return (await chrome.runtime.sendMessage({ type: 'GET_TASK', taskId: lastTaskId })).data;
  });
  assert.equal(task.status, mismatch ? 'failed' : 'waiting-confirmation');
  assert.equal(task.sourceProduct.title, sourceTitle);
  assert.equal(task.sourceProduct.mainImages[0], `${cdn}/source.webp`);
  if (!manual) assert.equal(task.taobaoSearchImageUrl, `${cdn}/${newTab || multiSearch ? 'alternate' : 'source'}.webp`);
  assert.equal(task.sourceProduct.price, quoteRefresh ? 0.1 : 12.5);
  assert.ok(task.sourceProduct.skuText.includes('横拍 7层'));
  const firstThree = [mostSoldUrl, itemUrl, thirdShopUrl];
  const standardVisits = newTab ? [...firstThree, fourthShopUrl] : firstThree.slice(0, zero ? 1 : 2);
  const expectedVisits = mismatch ? [] : manual ? [itemUrl] : tmallOnly ? [tmallUrl] : tmallFirst ? [mostSoldUrl] : insufficient || moreShops ?
    [...firstThree, fourthShopUrl, ...additionalShopUrls.slice(0, insufficient ? 6 : 1)] : standardVisits;
  if (JSON.stringify(visitedMerchants) !== JSON.stringify(expectedVisits)) {
    const diagnostics = await panel.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('xianyu-agent-db');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const rows = await new Promise((resolve, reject) => {
        const request = db.transaction('logs').objectStore('logs').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return rows.filter((row) => row.message?.startsWith('图片流程完成')).slice(-12);
    });
    console.log('图片筛选诊断', diagnostics);
  }
  assert.deepEqual(visitedMerchants, expectedVisits);
  assert.deepEqual(pageTurns, moreShops ? [
    { visited: [mostSoldUrl, itemUrl], completed: 2, images: 5 },
    { visited: [...firstThree, fourthShopUrl], completed: 4, images: 8 },
  ] : zero ? [{ visited: [mostSoldUrl], completed: 1, images: 0 }] : []);
  if (!mismatch) {
    const expectedMatch = manual || newTab ? itemUrl : tmallOnly ? tmallUrl :
      zero ? mostSoldUrl : task.selectedImages[0]?.taobaoUrl ?? mostSoldUrl;
    assert.equal(task.taobaoReviewAttempts.length, expectedVisits.length);
    assert.equal(task.taobaoMatch.url, expectedMatch);
    assert.equal(task.taobaoMatch.matchType, manual ? 'manual' : 'product-matched');
    if (!manual) {
      const visualRank = task.taobaoCandidates.findIndex((candidate) => candidate.url === expectedMatch);
      assert.equal(task.taobaoMatch.rank, visualRank + 1);
    }
  }
  if (newTab) {
    assert.equal(task.taobaoReviewAttempts[0].code, 'TAOBAO_PRODUCT_MISMATCH');
    assert.match(task.taobaoReviewAttempts[0].reason, /货源未注明品牌.*斯蒂卡/);
  }
  const expectedImages = insufficient ? 5 : mismatch || zero ? 0 : manual ? 6 : 9;
  if (zero) await panel.getByText(/评价图不足 6 张。已尝试 1 家，去重后可用 0 张.*手动补图/).waitFor();
  if (refill) assert.deepEqual([...new Set(task.selectedImages.map((image) => image.taobaoUrl))].sort(), [mostSoldUrl, itemUrl].sort());
  assert.equal(task.selectedImages.length, expectedImages);
  if (moreShops) {
    assert.ok(task.selectedImages.some(({ taobaoUrl }) => taobaoUrl === fourthShopUrl));
    assert.deepEqual(task.taobaoReviewAttempts.map(({ resultPage }) => resultPage), [1, 1, 2, 2, 3]);
    await panel.getByText('第 5 家 · 图搜第 3 页 ·', { exact: true }).waitFor();
  }
  if (delayedReviewDrawer) {
    const searchResults = context.pages().find((page) => page.url() === `https://s.taobao.com${resultRoute}`);
    assert.ok(searchResults);
    assert.equal(await searchResults.evaluate(() => window.salesSortClicks), 1);
    assert.equal(await searchResults.evaluate(() => window.taobaoClicks), 1);
    const detail = context.pages().find((page) => page.url() === itemUrl);
    assert.ok(detail);
    assert.deepEqual(await detail.evaluate(() => window.reviewStats), { tab: 1, all: 1, photos: 1, scroll: 1 });
    assert.deepEqual(
      [...new Set(task.selectedImages.map(({ taobaoUrl }) => taobaoUrl).filter(Boolean))].sort(),
      [mostSoldUrl, itemUrl].sort(),
    );
    assert.ok(task.selectedImages.every(({ url }) => !url.includes('duplicate')));
    assert.equal(modelRequests.length, 1);
    assert.equal(modelRequests[0].authorization, 'Bearer fixture-key');
    assert.equal(modelRequests[0].data.model, 'deepseek-flash');
    const modelPrompt = JSON.parse(modelRequests[0].data.messages.find(({ role }) => role === 'user').content);
    assert.deepEqual(modelPrompt.pricing.comparablePrices, [34.5, 40.5]);
    assert.equal(modelPrompt.pricing.minimumPrice, 29.01);
    assert.equal(task.generatedContent.price, 37.5);
    assert.match(task.generatedContent.description, /底板是7层。\n\n这把37\.5元。/);
    assert.equal(modelPrompt.writingGuide.category, '运动装备');
    await panel.getByText('预计单件利润 ¥18.50', { exact: true }).waitFor();
    assert.deepEqual(modelRequests[0].data.thinking, { type: 'disabled' });
    assert.deepEqual(modelRequests[0].data.response_format, { type: 'json_object' });
    assert.equal(task.usedFallbackCopy, false);
    assert.doesNotMatch(task.generatedContent.description, /成色|还剩|搬家/);
  }
  if (mismatch) {
    assert.equal(task.mappingId, undefined);
    assert.equal(context.pages().some((page) => page.url() === publishUrl), false);
    assert.deepEqual(unloadWarnings, []);
    console.log('通过［图搜无可信同款］未访问高销量异款，报告原因并保留手动选款入口');
  } else {
    assert.ok(task.selectedImages.every((image) => image.kind === 'review' || image.kind === 'source'));
    assert.ok(task.generatedContent.description.length > 0);
    if (quoteRefresh) {
      await panel.getByText('1688 当前收货地运费 ¥5.50', { exact: true }).waitFor();
      assert.equal(task.pricing.minimumPrice, 15.61);
      assert.equal(task.pricing.unitCost, 0.1);
      assert.equal(task.pricing.shippingCost, 5.5);
    } else if (manual) {
      assert.equal(task.pricing.minimumPrice, 25.01);
      assert.equal(task.pricing.unitCost, 15);
      assert.equal(task.pricing.shippingCost, 0);
    }
    const publish = context.pages().find((page) => page.url() === publishUrl);
    assert.ok(publish);
    assert.match(await publish.locator('textarea').inputValue(), new RegExp(`^${task.generatedContent.title}\\n\\n`));
    assert.equal(Number(await publish.getByRole('spinbutton').inputValue()), task.generatedContent.price);
    assert.equal(await publish.getByLabel('原价').inputValue(), '');
    assert.equal(await publish.locator('.upload-previews img, .fixture-thumbnail').count(), expectedImages);
    assert.equal(await publish.locator('body').getAttribute('data-submitted'), null);
    if (manual) {
      const sent = await publish.evaluate(() => window.received);
      assert.equal(sent.filter(file => file.type === 'image/jpeg').length, 1);
      assert.ok(sent.every(file => file.size <= 5 * 1024 * 1024));
    }

    if (delayedReviewDrawer) {
      const names = Array.from(
        { length: 9 },
        (_, index) => `xianyu-${index + 1}.${index < 2 ? 'webp' : 'png'}`,
      );
      assert.deepEqual(await publish.evaluate(() => window.received), uploadRetry ? [names, names.slice(4)] : [names]);
      await panel.getByLabel('单件采购成本（元）').fill('13.20');
      await panel.getByLabel('单件运费（元）').fill('5.10');
      await panel.getByLabel('成色', { exact: true }).fill('99新');
      await panel.getByLabel('剩余数量', { exact: true }).fill('3套');
      await panel.getByLabel('转卖原因', { exact: true }).fill('搬家带不走');
      await panel.getByLabel('瑕疵或注意事项', { exact: true }).fill('外盒一角有压痕');
      await panel.getByLabel('交易方式', { exact: true }).fill('同城可面交');
      await panel.getByRole('button', { name: '重新生成并填写文案' }).click();
      await publish.waitForFunction(() => document.querySelector('textarea').value.includes('搬家带不走。'));
      await openPublish.waitFor();
      assert.equal(await publish.locator('textarea').inputValue(),
        '黑檀横拍乒乓球拍\n\n搬家带不走。这把是黑檀横拍。底板是7层。\n\n99新，还剩3套。外盒一角有压痕。\n\n同城可面交。29.9元出。拍前看准握法哦。');
      assert.doesNotMatch(modelRequests[1].data.messages[1].content, /搬家|3套|99新|外盒|同城可面交/);
      assert.equal(Number(await publish.getByRole('spinbutton').inputValue()), 29.9);
      await panel.getByText('预计单件利润 ¥11.60', { exact: true }).waitFor();
      assert.equal(modelRequests.length, 2);
      assert.equal(await publish.locator('.fixture-thumbnail').count(), expectedImages);
      assert.equal(await publish.evaluate(() => window.received.length), uploadRetry ? 2 : 1);
      assert.equal(context.pages().filter((page) => page.url() === publishUrl).length, 1);
    }

    const unrelated = await context.newPage();
    const unrelatedReady = unrelated.waitForEvent('console', {
      predicate: (message) => message.text().includes('xianyu-publish content script ready'),
      timeout: 10000,
    });
    await unrelated.goto(unrelatedUrl);
    await unrelatedReady;
    assert.equal(await openPublish.isVisible(), true);
    await publish.goto(listingUrl);
    await panel.getByRole('link', { name: '打开已发布的闲鱼商品' }).waitFor();
    await panel.reload();
    await panel.getByRole('button', { name: '货源映射', exact: true }).click();
    const search = panel.getByPlaceholder('搜索闲鱼链接/商品 ID、1688 链接、标题…');
    await search.fill(listingUrl);
    const mapping = panel.getByRole('row').filter({ has: panel.locator(`a[href="${sourceUrl}"]`) });
    await mapping.first().waitFor();
    assert.equal(await mapping.count(), 1);
    assert.equal(await mapping.locator(`a[href="${sourceUrl}"]`).count(), 1);
    if (delayedReviewDrawer) assert.match(await mapping.innerText(), /黑檀横拍乒乓球拍/);
    assert.deepEqual(unloadWarnings, [], '插件在禁用 unload 的页面触发了权限策略警告');
    const scenario = tmallOnly ? '所有主图都没有淘宝同款，才使用天猫备选' : tmallFirst ? '首轮仅天猫，换主图找到淘宝同款，未进天猫' :
      uploadRetry ? '上传中断后识别 4 张已完成预览，重试仅补 5 张' :
      loginRetry ? '登录弹窗持续存在，恢复后复用原任务、9 张评价图和定价' :
      insufficient ? '十家仅 5 张，提示后继续' : zero ? '补搜无新店，零图继续' : refill ? '首轮仅一家，换图补搜并跨轮去重' :
      freightRefresh ? '运费缺失后自动展开悬浮说明，按首件运费继续定价' : quoteRefresh ? '重试自动刷新1688单价和运费，保留此前评价图片' : manual ? '排除其它商品的相册并支持手动选款' : newTab ? '接管 localImgKey 图搜，前三家累计 6 张继续' :
      moreShops ? '前两家 5 张才翻页，第四家 8 张再翻页，第五家补足 9 张' : '滚动发现高销量同款，跨店凑齐 9 张，DeepSeek 生成与事实补充回填';
    console.log(`通过［${scenario}］1688 采集 → 淘宝同款 → ${expectedImages} 张评价图 → 闲鱼回填并等待人工确认 → 模拟发布成功 → 货源映射查询`);
  }
} catch (error) {
  if (panel) {
    console.error('侧边栏状态', await panel.locator('main').innerText({ timeout: 2000 }).catch(() => '不可用'));
  }
  throw error;
} finally {
  await context?.close();
  if (dirname(profile) === profileRoot && basename(profile).startsWith('xianyu-extension-e2e-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
