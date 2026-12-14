import { ERRORS, MAX_SEARCH_IMAGES, MAX_TAOBAO_MERCHANTS } from '@/shared/constants';
import {
  dataUrlToBlob,
  delay,
  findByText,
  isVisible,
  PageDomError,
  queryAll,
  throwIfAborted,
  waitFor,
} from '@/shared/dom';
import { SELECTORS } from '@/shared/selectors';
import { createProductMatcher, readProductBrand } from '@/shared/product-match';
import {
  extractTaobaoItemId,
  hostEndsWith,
  isLikelyAdUrl,
  isTaobaoDetailUrl,
  isTaobaoImageResultsPage,
  isTmallItemUrl,
  normalizeImageUrl,
} from '@/shared/url';
import type { PublishTask, SourceProduct, StepResultPayloadMap, TaobaoMatch } from '@/shared/types';
import { parseDisplayedPrice } from '@/shared/validation';
import { AdapterError, detectGates, selectorsDiagnostics, type AdapterContext, type PageAdapter } from './adapter';

export interface ImageSearchInput {
  sourceProduct: SourceProduct;
  startIndex?: number;
  nextPage?: PublishTask['taobaoNextPage'];
  context: AdapterContext;
}

type ImageSearchOutput = StepResultPayloadMap['searching-taobao'];

export function isTaobaoSearchPage(url: URL): boolean {
  return hostEndsWith(url, 'taobao.com') && !/\/item\.htm/.test(url.pathname);
}

function gateError(doc: Document): AdapterError | null {
  const gates = detectGates(doc, SELECTORS.taobaoSearch);
  if (gates.captchaGate) {
    return new AdapterError(
      ERRORS.TAOBAO_CAPTCHA,
      '淘宝页面出现验证码/风控提示，请人工完成验证后在侧边栏点击重试',
      doc.location.pathname,
      selectorsDiagnostics(doc, SELECTORS.taobaoSearch),
    );
  }
  if (gates.loginGate) {
    return new AdapterError(
      ERRORS.TAOBAO_LOGIN_REQUIRED,
      '淘宝未登录或登录已失效，请完成登录后在侧边栏点击重试',
      doc.location.pathname,
      selectorsDiagnostics(doc, SELECTORS.taobaoSearch),
    );
  }
  return null;
}

function itemKey(url: string): string {
  return extractTaobaoItemId(url) ?? normalizeImageUrl(url);
}

/** 页面当前已有的商品链接（用于排除首页推荐，只接受图搜后新出现的结果） */
function collectItemAnchors(doc: Document): HTMLAnchorElement[] {
  const anchors = queryAll<HTMLAnchorElement>(doc, SELECTORS.taobaoSearch.resultLinks.selectors);
  return anchors.filter((anchor) => {
    const href = anchor.href;
    if (!href || !isTaobaoDetailUrl(href)) return false;
    if (isLikelyAdUrl(href)) return false;
    return isVisible(anchor);
  }).sort((left, right) =>
    left.compareDocumentPosition(right) & left.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
}

const SALES_QUANTITY = '(\\d+(?:\\.\\d+)?)(万|千|亿)?\\+?';
const SALES_PREFIX = new RegExp(`(?:已售出?|月销(?:量)?|月售|销量|成交):?${SALES_QUANTITY}`);
const SALES_SUFFIX = new RegExp(`${SALES_QUANTITY}(?:件已售|人(?:已?付款|收货|已购|购买|成交)|件成交)`);
const SALES_FIELD = new RegExp(`^${SALES_QUANTITY}(?:件|人)?$`);

function readSales(text: string, salesField = false): number | undefined {
  const compact = text.normalize('NFKC').replace(/[\s,]/g, '');
  const match = compact.match(SALES_PREFIX) ?? compact.match(SALES_SUFFIX) ?? (salesField ? compact.match(SALES_FIELD) : null);
  if (!match) return;
  const scale = match[2] === '亿' ? 100_000_000 : match[2] === '万' ? 10_000 : match[2] === '千' ? 1_000 : 1;
  const count = Math.round(Number(match[1]) * scale);
  if (Number.isSafeInteger(count)) return count;
}

interface TaobaoResultCard {
  match: TaobaoMatch;
  shopKey?: string;
}

const GENERIC_SHOP_LABEL = /^(?:去?进店(?:看看)?|进店逛逛|进入店铺|查看店铺|店铺|淘宝|天猫|天猫旗舰店|旗舰店|官方旗舰店|官方店|企业店铺|金牌卖家)(?:[>›»→])?$/u;

function readResultCards(anchors: HTMLAnchorElement[]): TaobaoResultCard[] {
  const results: TaobaoResultCard[] = [];
  const { resultCards, resultSales, resultShop, resultTitle, resultImage, resultPrice } = SELECTORS.taobaoSearch;
  const badge = SELECTORS.taobaoSearch.tmallBadge.selectors.join(',');
  for (const anchor of anchors) {
    const href = anchor.href;
    if (!href || !isTaobaoDetailUrl(href) || isLikelyAdUrl(href)) continue;
    const card = anchor.closest('[data-name="item"], [data-name="itemNT"]') ??
      anchor.closest(resultCards.selectors.join(',')) ?? anchor;
    const sales = queryAll(card, resultSales.selectors).filter(isVisible);
    const salesCount = sales.map((element) => readSales(element.getAttribute('data-sales') || element.textContent || '', true))
      .find((count) => count !== undefined) ?? readSales(card.textContent ?? '');
    const shops = queryAll<HTMLElement>(card, resultShop.selectors).filter(isVisible);
    const shopName = shops.map((element) => element.textContent?.trim())
      .find((name) => name && !GENERIC_SHOP_LABEL.test(name.replace(/\s+/g, '')));
    const shopLink = shops.map((element) => element.closest<HTMLAnchorElement>('a[href]')).find((link) =>
      link && !isTaobaoDetailUrl(link.href) && /^https?:/.test(link.href),
    );
    const sellerId = card.getAttribute('data-seller-id') || card.querySelector('[data-seller-id]')?.getAttribute('data-seller-id');
    const shopUrl = shopLink ? new URL(shopLink.href) : undefined;
    const shopId = shopUrl?.searchParams.get('shopId') ?? shopUrl?.searchParams.get('shop_id');
    const shopHost = shopUrl?.hostname;
    const isTmall = isTmallItemUrl(href) || (!!shopUrl && hostEndsWith(shopUrl, 'tmall.com')) ||
      card.matches(badge) || !!card.querySelector(badge) ||
      [...shops, ...queryAll(card, SELECTORS.taobaoSearch.platformLabels.selectors)].some(el =>
        /^(?:天猫(?:超市|国际|旗舰店)?|tmall)$/iu.test(el.textContent?.trim() ?? '') && isVisible(el));
    const uniqueShopHost = shopHost && (/^shop\d+\.taobao\.com$/u.test(shopHost) ||
      /^[a-z0-9-]+\.tmall\.com$/u.test(shopHost) && !/^(?:www|item|detail|list|shop|chaoshi|login|pages)\./u.test(shopHost))
      ? shopHost : undefined;
    const shopKey = sellerId && sellerId !== '0' ? `seller:${sellerId}` : shopId && shopId !== '0' ? `shop:${shopId}` : uniqueShopHost;
    const titleElement = queryAll(card, resultTitle.selectors).find(isVisible);
    const title = titleElement?.getAttribute('data-item-title') || titleElement?.getAttribute('title') ||
      titleElement?.textContent || anchor.getAttribute('title') || anchor.textContent?.trim() || anchor.querySelector('img')?.alt || '';
    const imageElement = queryAll<HTMLImageElement>(card, resultImage.selectors)
      .sort((left, right) => {
        const leftRect = left.getBoundingClientRect();
        const rightRect = right.getBoundingClientRect();
        return rightRect.width * rightRect.height - leftRect.width * leftRect.height;
      })[0];
    const rawImage = imageElement?.currentSrc || imageElement?.getAttribute('src') ||
      imageElement?.getAttribute('data-src') || imageElement?.getAttribute('data-lazyload-src') ||
      imageElement?.getAttribute('data-ks-lazyload');
    const imageUrl = rawImage && /^(https?:)?\/\//i.test(rawImage) ? normalizeImageUrl(rawImage) : undefined;
    const listingPrice = queryAll(card, resultPrice.selectors).map((element) => parseDisplayedPrice(
      element.getAttribute('data-price') || element.getAttribute('content') || element.textContent || '',
    )).find((price) => price !== undefined);
    results.push({
      shopKey,
      match: {
        url: href,
        imageUrl,
        isTmall,
        title: title.replace(/\s+/g, ' ').trim().slice(0, 120),
        brand: readProductBrand(card),
        salesCount,
        listingPrice,
        shopName,
        matchType: 'sales-ranked',
      },
    });
  }
  return results;
}

function rankResultCards(results: Iterable<TaobaoResultCard>, matcher?: ReturnType<typeof createProductMatcher>): TaobaoMatch[] {
  const ranked = [...results].flatMap((card) => {
    const result = matcher?.(card.match);
    if (result?.reason) return [];
    return [{ ...card, score: result?.score ?? 0 }];
  }).sort((left, right) => (right.match.salesCount ?? -1) - (left.match.salesCount ?? -1) || right.score - left.score);
  // 先核对同款，再区分平台，避免异款淘宝商品挡住真正的同款。
  const hasTaobao = ranked.some(({ match }) => !match.isTmall);
  const products = new Set<string>();
  const knownShops = new Set<string>();
  const namedShops = new Map<string, boolean>();
  const candidates: TaobaoMatch[] = [];
  for (const { match, shopKey } of ranked) {
    if (hasTaobao && match.isTmall) continue;
    const product = itemKey(match.url);
    const shopName = match.shopName?.replace(/\s+/g, '').toLowerCase();
    const existingNameHasId = shopName ? namedShops.get(shopName) : undefined;
    if (products.has(product) || (shopKey && knownShops.has(shopKey)) ||
        (existingNameHasId !== undefined && (!shopKey || !existingNameHasId))) continue;
    products.add(product);
    if (shopKey) knownShops.add(shopKey);
    if (shopName) namedShops.set(shopName, Boolean(shopKey));
    candidates.push({ ...match, shopKey, rank: candidates.length + 1, matchType: matcher ? 'product-matched' : match.matchType });
    if (candidates.length === MAX_TAOBAO_MERCHANTS) break;
  }
  return candidates;
}

export function rankTaobaoResults(anchors: HTMLAnchorElement[], source?: Pick<SourceProduct, 'title' | 'brand' | 'skuText'>): TaobaoMatch[] {
  return rankResultCards(readResultCards(anchors), source ? createProductMatcher(source) : undefined);
}

function fileInputs(root: ParentNode): HTMLInputElement[] {
  return queryAll<HTMLInputElement>(root, SELECTORS.taobaoSearch.fileInput.selectors)
    .filter((input) => !input.matches(':disabled'));
}

function findCameraTrigger(doc: Document): HTMLElement | undefined {
  const { selectors, textMatches } = SELECTORS.taobaoSearch.cameraTriggers;
  const named = queryAll<HTMLElement>(doc, ['button', '[role="button"]', 'label']).find((el) =>
    textMatches.some((text) => text === el.textContent?.trim()) && isVisible(el),
  );
  const matched = named ?? queryAll<HTMLElement>(doc, selectors).find(isVisible) ??
    findByText<HTMLElement>(doc, selectors, textMatches);
  if (matched && isVisible(matched)) {
    return matched.closest<HTMLElement>('button, [role="button"], label') ?? matched;
  }
}

async function openImageSearch(
  doc: Document,
  context: AdapterContext,
  signal: AbortSignal,
): Promise<HTMLElement> {
  const initialInputs = new Set(fileInputs(doc));
  const clicked = new Set<HTMLElement>();
  try {
    return await waitFor(() => {
      const gate = gateError(doc);
      if (gate) throw gate;

      const panel = queryAll<HTMLElement>(doc, SELECTORS.taobaoSearch.imageSearchPanel.selectors).find(isVisible);
      if (panel) return panel;

      const trigger = findCameraTrigger(doc);
      const inputs = fileInputs(doc);
      const input = inputs.find((candidate) =>
        !initialInputs.has(candidate) || trigger?.parentElement?.contains(candidate),
      );
      if (input) return input;
      if (!trigger) return clicked.size === 0 ? inputs[0] : undefined;
      if (clicked.has(trigger) || trigger.matches(':disabled, [aria-disabled="true"]')) return;

      clicked.add(trigger);
      trigger.click();
      context.log('已点击淘宝图搜入口，等待上传控件');
    }, { timeoutMs: 12000, signal });
  } catch (err) {
    if (!(err instanceof PageDomError) || err.code !== 'WAIT_TIMEOUT') throw err;
    throw new AdapterError(
      ERRORS.TAOBAO_IMAGE_UPLOAD_UNAVAILABLE,
      clicked.size
        ? '已点击淘宝「搜同款」，但上传面板没有出现。请检查淘宝页面并在侧边栏重试。'
        : '未找到淘宝「搜同款」入口。请确认淘宝搜索页已完整加载，再在侧边栏重试。',
      doc.location.pathname,
      selectorsDiagnostics(doc, SELECTORS.taobaoSearch),
    );
  }
}

function fileFromDataUrl(dataUrl: string, mime: string, index: number): File {
  if (mime !== 'image/jpeg' && mime !== 'image/png') throw new Error('淘宝图搜文件格式必须为 JPEG 或 PNG');
  const blob = dataUrlToBlob(dataUrl);
  const ext = mime === 'image/png' ? 'png' : 'jpg';
  return new File([blob], `xianyu-source-${index}.${ext}`, { type: mime });
}

function submitImage(target: HTMLElement, file: File): 'file' | 'paste' {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  const input = target instanceof HTMLInputElement ? target : fileInputs(target)[0];
  if (input) {
    input.value = '';
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return 'file';
  }
  target.dispatchEvent(new ClipboardEvent('paste', {
    clipboardData: transfer,
    bubbles: true,
    cancelable: true,
    composed: true,
  }));
  return 'paste';
}

function hasUploadRetry(doc: Document): boolean {
  const { imageSearchPanel, imageSearchRetry } = SELECTORS.taobaoSearch;
  return queryAll(doc, imageSearchPanel.selectors).filter(isVisible).some((panel) =>
    queryAll(panel, imageSearchRetry.selectors).some((el) =>
      imageSearchRetry.textMatches.some((text) => el.textContent?.trim() === text) && isVisible(el),
    ),
  );
}

function findSearchConfirmation(doc: Document): HTMLElement | undefined {
  const { imageSearchPanel, imageSearchConfirm } = SELECTORS.taobaoSearch;
  const panels = queryAll(doc, imageSearchPanel.selectors).filter(isVisible);
  for (const panel of panels) {
    const action = queryAll<HTMLElement>(panel, imageSearchConfirm.selectors).find((element) => {
      if (!isVisible(element) || element.closest(':disabled, [aria-disabled="true"], [aria-busy="true"]')) return false;
      return [element.getAttribute('aria-label'), element.textContent, element.getAttribute('value')].some((label) =>
        imageSearchConfirm.textMatches.some((text) => text === label?.trim()),
      );
    });
    if (action) return action.closest<HTMLElement>('button, [role="button"], a') ?? action;
  }
}

function searchPreviews(doc: Document): string[] {
  const { imageSearchPanel, imageSearchPreview } = SELECTORS.taobaoSearch;
  return queryAll(doc, imageSearchPanel.selectors).filter(isVisible).flatMap((panel) =>
    queryAll<HTMLImageElement>(panel, imageSearchPreview.selectors)
      .filter((image) => image.naturalWidth > 0 && isVisible(image)).map((image) => image.currentSrc || image.src),
  );
}

interface PendingSearchConfirmation {
  initialButton?: HTMLElement;
  initialPreviews: ReadonlySet<string>;
  onClick(): void;
}

function nextResultsButton(): HTMLElement | undefined {
  return queryAll<HTMLElement>(document, SELECTORS.taobaoSearch.nextResults.selectors).find((button) =>
    !button.closest('a[href],form,[aria-disabled="true"],.disabled') && !button.matches(':disabled') && isVisible(button) &&
    /^(?:下一页|加载更多)$/u.test((button.getAttribute('aria-label') || button.textContent || '').trim()));
}

function selectTaobaoTab(): boolean {
  const { platformTabs, platformOptions } = SELECTORS.taobaoSearch;
  for (const group of queryAll(document, platformTabs.selectors)) {
    const options = queryAll<HTMLElement>(group, platformOptions.selectors).filter(isVisible);
    if (!options.some(option => option.textContent?.trim() === '天猫')) continue;
    const option = options.find(el => el.textContent?.trim() === '淘宝');
    if (!option || option.closest('a[href],form,:disabled,[aria-disabled="true"],[aria-selected="true"],[aria-pressed="true"],[data-state="active"],.active')) continue;
    option.click();
    return true;
  }
  return false;
}

async function pollNewResults(
  initialKeys: Set<string>,
  timeoutMs: number,
  signal: AbortSignal,
  matcher: ReturnType<typeof createProductMatcher>,
  context: AdapterContext,
  confirmation?: PendingSearchConfirmation,
  paging = false,
): Promise<ImageSearchOutput | 'rejected' | null> {
  const startedAt = Date.now();
  let confirmed = false;
  let selectedPlatform = paging;
  let checkedSalesSort = paging;
  let firstResultAt: number | undefined;
  let lastChangeAt = startedAt;
  let lastSnapshot = '';
  let scrolled = false;
  const cards = new Map<string, TaobaoResultCard>();
  let candidates: TaobaoMatch[] = [];
  const currentPage = (): ImageSearchOutput => ({
    candidates, resultCount: cards.size,
    nextPageSeenIds: isTaobaoImageResultsPage(new URL(document.location.href)) && nextResultsButton()
      ? [...cards.keys()] : undefined,
  });
  while (Date.now() - startedAt < timeoutMs) {
    throwIfAborted(signal);
    const gate = gateError(document);
    if (gate) throw gate;
    const onImageResults = isTaobaoImageResultsPage(new URL(document.location.href));
    if (onImageResults && !selectedPlatform && selectTaobaoTab()) {
      selectedPlatform = true;
      checkedSalesSort = false;
      cards.clear();
      candidates = [];
      firstResultAt = undefined;
      lastSnapshot = '';
      scrolled = false;
      context.log('已选择图搜结果中的淘宝店铺');
      await delay(750);
      continue;
    }
    if (onImageResults && !checkedSalesSort) {
      const salesSort = queryAll<HTMLElement>(document, SELECTORS.taobaoSearch.salesSort.selectors).find((tab) =>
        tab.textContent?.trim() === '销量' && isVisible(tab) && !tab.matches(':disabled, [aria-disabled="true"]'),
      );
      if (salesSort) {
        checkedSalesSort = true;
        const tab = salesSort.closest('[role="tab"], .next-tabs-tab') ?? salesSort;
        if (!tab.matches('[aria-selected="true"], [aria-pressed="true"], [data-state="active"], .next-tabs-tab.active')) {
          salesSort.click();
          context.log('已触发淘宝图搜的销量排序');
          // 等待淘宝的排序请求，保留原图搜条件并让销量视图加载。
          if (firstResultAt !== undefined) lastChangeAt = Date.now();
        }
      }
    }
    const fresh = collectItemAnchors(document).filter((anchor) => (onImageResults && !paging) || !initialKeys.has(itemKey(anchor.href)));
    for (const card of readResultCards(fresh)) {
      const key = itemKey(card.match.url);
      const prior = cards.get(key);
      cards.set(key, {
        shopKey: card.shopKey ?? prior?.shopKey,
        match: { ...card.match, isTmall: card.match.isTmall || prior?.match.isTmall,
          url: prior?.match.url ?? card.match.url, title: card.match.title || prior?.match.title || '',
          imageUrl: card.match.imageUrl ?? prior?.match.imageUrl,
          brand: card.match.brand ?? prior?.match.brand, shopName: card.match.shopName ?? prior?.match.shopName,
          salesCount: card.match.salesCount ?? prior?.match.salesCount, listingPrice: card.match.listingPrice ?? prior?.match.listingPrice },
      });
    }
    if (cards.size) {
      candidates = rankResultCards(cards.values(), matcher);
      const now = Date.now();
      firstResultAt ??= now;
      const snapshot = `${cards.size}:${JSON.stringify(candidates)}`;
      if (snapshot !== lastSnapshot) {
        lastSnapshot = snapshot;
        lastChangeAt = now;
      }
      const elapsed = now - firstResultAt;
      // 当前页稳定后就交给后台逐店采集，只有后台确认候选耗尽才允许翻页。
      const paginated = onImageResults && !!nextResultsButton();
      if (elapsed >= 16000 || ((paginated || elapsed >= 7500) && now - lastChangeAt >= 3500)) {
        return currentPage();
      }
      if (!paginated && !scrolled && elapsed >= 1000) {
        fresh.at(-1)?.scrollIntoView?.({ block: 'start', inline: 'nearest' });
        scrolled = true;
      }
    } else if (confirmation) {
      const rejected = hasUploadRetry(document);
      if (rejected && Date.now() - startedAt > 1500) return 'rejected';
      if (!confirmed && !rejected) {
        const action = findSearchConfirmation(document);
        if (action && (action !== confirmation.initialButton ||
            searchPreviews(document).some((url) => !confirmation.initialPreviews.has(url)))) {
          confirmed = true;
          action.click();
          confirmation.onClick();
        }
      }
    }
    await delay(500);
  }
  return cards.size ? currentPage() : null;
}

export const taobaoImageSearchAdapter: PageAdapter<ImageSearchInput, ImageSearchOutput> = {
  site: 'taobao-image-search',
  matches(url) {
    return isTaobaoSearchPage(url);
  },
  async waitUntilReady(signal) {
    await waitFor(
      () => document.body && document.readyState !== 'loading',
      { timeoutMs: 20000, signal, errorCode: 'PAGE_READY_TIMEOUT', errorMessage: '淘宝页面未加载完成' },
    );
  },
  async execute(input, signal) {
    const { sourceProduct, context } = input;
    const doc = document;
    const matcher = createProductMatcher(sourceProduct);

    const gate = gateError(doc);
    if (gate) throw gate;

    const settings = await context.getSettings();
    // 部分淘宝版本上传后会整页跳转，新的内容脚本应接收图搜结果而不是再上传一次。
    const timeoutMs = Math.max(30, settings.timeouts.taobaoSearch) * 1000;
    if (input.nextPage) {
      if (!isTaobaoImageResultsPage(new URL(doc.location.href))) return { candidates: [] };
      const seen = new Set(input.nextPage.seenIds);
      const anchors = collectItemAnchors(doc);
      // 整页导航后内容脚本会再次收到指令。只在仍显示旧列表时点击一次。
      if (anchors.length && anchors.every((anchor) => seen.has(itemKey(anchor.href)))) {
        const more = nextResultsButton();
        if (!more) return { candidates: [] };
        more.click();
        context.log('当前页同款已查完，正在读取下一页', { page: input.nextPage.page });
      }
      const picked = await pollNewResults(seen, 18000, signal, matcher, context, undefined, true);
      return picked && picked !== 'rejected' ? picked : { candidates: [] };
    }
    if (isTaobaoImageResultsPage(new URL(doc.location.href))) {
      context.reportTaobaoSearchProgress?.('ranking-results');
      const picked = await pollNewResults(new Set(), timeoutMs, signal, matcher, context);
      if (picked && picked !== 'rejected') return picked;
      throw new AdapterError(ERRORS.TAOBAO_NO_RESULTS, '淘宝图搜结果页没有可用商品链接。',
        doc.location.pathname, selectorsDiagnostics(doc, SELECTORS.taobaoSearch));
    }

    const initialKeys = new Set(collectItemAnchors(doc).map((anchor) => itemKey(anchor.href)));

    let target = await openImageSearch(doc, context, signal);
    context.reportTaobaoSearchProgress?.('preparing-image');

    let rejected = 0;
    for (let i = input.startIndex ?? 0; i < Math.min(MAX_SEARCH_IMAGES, sourceProduct.mainImages.length); i++) {
      throwIfAborted(signal);
      const url = sourceProduct.mainImages[i];
      if (!url) continue;
      const fetched = await context.fetchImage(url);
      throwIfAborted(signal);
      if (!fetched) {
        context.log('主图下载失败，尝试下一张', { index: i });
        continue;
      }
      const currentGate = gateError(doc);
      if (currentGate) throw currentGate;
      if (!target.isConnected || (target instanceof HTMLInputElement && target.disabled)) {
        target = await openImageSearch(doc, context, signal);
      }
      const confirmation: PendingSearchConfirmation = {
        initialButton: findSearchConfirmation(doc),
        initialPreviews: new Set(searchPreviews(doc)),
        onClick() {
          context.reportTaobaoSearchProgress?.('search-confirmed');
          context.log('已点击淘宝图搜面板内的搜索按钮');
        },
      };
      try {
        const file = fileFromDataUrl(fetched.dataUrl, fetched.mime, i);
        const method = submitImage(target, file);
        context.reportTaobaoSearchProgress?.('waiting-results', i);
        context.log('已将 1688 主图交给淘宝图搜控件，等待结果', { index: i, size: file.size, mime: file.type, method });
      } catch (err) {
        context.log('向淘宝图搜控件提交图片失败', { index: i, error: String(err) });
        continue;
      }

      const picked = await pollNewResults(initialKeys, timeoutMs, signal, matcher, context, confirmation);
      if (picked === 'rejected') {
        rejected++;
        context.log('淘宝图搜拒绝了这张主图，尝试下一张', { index: i });
        if (i + 1 < Math.min(MAX_SEARCH_IMAGES, sourceProduct.mainImages.length)) context.reportTaobaoSearchProgress?.('trying-next-image');
        continue;
      }
      if (picked) {
        context.log('已核对商品信息并排列可用候选', { count: picked.candidates.length, resultCount: picked.resultCount });
        return picked;
      }
      throw new AdapterError(ERRORS.TAOBAO_NO_RESULTS, '已向淘宝提交 1688 主图，但未等到图搜结果。',
        doc.location.pathname, selectorsDiagnostics(doc, SELECTORS.taobaoSearch));
    }

    throw new AdapterError(
      ERRORS.TAOBAO_IMAGE_UPLOAD_UNAVAILABLE,
      rejected > 0 ? '淘宝拒绝了可上传的 1688 主图，请查看图搜面板的提示。'
        : '未能下载、转换或提交 1688 商品主图。请从原商品页重新发起铺货。',
      doc.location.pathname,
      selectorsDiagnostics(doc, SELECTORS.taobaoSearch),
    );
  },
};
