import { ERRORS } from '@/shared/constants';
import {
  countSelectors,
  delay,
  isVisible,
  PageDomError,
  queryAll,
  queryFirst,
  textOf,
  throwIfAborted,
  waitFor,
} from '@/shared/dom';
import { SELECTORS, type SelectorGroup } from '@/shared/selectors';
import { createProductMatcher, readProductBrand } from '@/shared/product-match';
import { isTaobaoDetailUrl, isTmallItemUrl, normalizeImageUrl } from '@/shared/url';
import type { CollectedReviews, ReviewSample, SourceProduct, TaobaoMatch } from '@/shared/types';
import { AdapterError, detectGates, selectorsDiagnostics, type AdapterContext, type PageAdapter } from './adapter';

export interface DetailInput {
  context: AdapterContext;
  sourceProduct: SourceProduct;
  taobaoMatch?: TaobaoMatch;
}

const IMAGE_ATTRIBUTES = [
  'src',
  'data-src',
  'data-ks-lazyload',
  'data-lazy-src',
  'data-original',
] as const;

const BACKGROUND_IMAGE_PATTERN = /url\(["']?(https?:\/\/[^"')\s]+)["']?\)/gi;

function detailPageError(doc: Document): AdapterError | null {
  const gates = detectGates(doc, SELECTORS.taobaoDetail);
  if (gates.captchaGate) {
    return new AdapterError(
      ERRORS.TAOBAO_CAPTCHA,
      '淘宝详情页出现验证码/风控提示，请人工完成验证后在侧边栏点击重试',
      doc.location.pathname,
      selectorsDiagnostics(doc, SELECTORS.taobaoDetail),
    );
  }
  if (gates.loginGate) {
    return new AdapterError(
      ERRORS.TAOBAO_LOGIN_REQUIRED,
      '淘宝未登录或登录已失效，请完成登录后在侧边栏点击重试',
      doc.location.pathname,
      selectorsDiagnostics(doc, SELECTORS.taobaoDetail),
    );
  }
  const { unavailableItem } = SELECTORS.taobaoDetail;
  const unavailable = queryAll(doc, unavailableItem.selectors).some((element) => isVisible(element) &&
    unavailableItem.textMatches.some((message) => textOf(element).trim().replace(/[。！!]+$/u, '') === message),
  );
  if (unavailable) {
    return new AdapterError(ERRORS.TAOBAO_ITEM_UNAVAILABLE, '商品不存在或已下架，无法读取用户评价。', doc.location.pathname);
  }
  return null;
}

function collectReviewImages(container: Element): string[] {
  const urls = new Set<string>();
  const ignoredSelectors = SELECTORS.taobaoDetail.ignoredReviewImages.selectors.join(',');
  const isReviewImage = (element: Element) => {
    const ignored = element.closest(ignoredSelectors);
    return !ignored || !container.contains(ignored);
  };
  const push = (raw: string | null | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:')) return;
    if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('//')) return;
    urls.add(normalizeImageUrl(trimmed));
  };

  for (const el of queryAll(container, SELECTORS.taobaoDetail.reviewImages.selectors)) {
    if (el instanceof HTMLImageElement && isReviewImage(el)) {
      push(el.currentSrc || el.src);
      for (const attr of IMAGE_ATTRIBUTES) push(el.getAttribute(attr));
      push(el.getAttribute('data-ks-lazyload-src'));
    }
  }
  // 少数评价图片以 background-image 呈现
  for (const el of queryAll(container, SELECTORS.taobaoDetail.reviewBackgroundImages.selectors).filter(isReviewImage)) {
    const style = el.getAttribute('style') ?? '';
    for (const match of style.matchAll(BACKGROUND_IMAGE_PATTERN)) {
      if (match[1]) push(match[1]);
    }
  }
  return [...urls].slice(0, 6);
}

function collectReviewText(container: Element): string {
  const clone = container.cloneNode(true) as Element;
  clone.querySelectorAll('img,script,style').forEach((node) => node.remove());
  return textOf(clone).slice(0, 300);
}

function readProductTitle(doc: Document): string | undefined {
  const title = textOf(queryFirst(doc, SELECTORS.taobaoDetail.title.selectors)).slice(0, 120);
  return title && !/^(?:淘宝网?|天猫|商品详情)(?:[.\s-]*(?:tmall|taobao)\.com)?$/iu.test(title) ? title : undefined;
}

export function collectReviewsFromDom(doc: Document, root: ParentNode = doc): CollectedReviews {
  const productTitle = readProductTitle(doc);

  const containers = queryAll(root, SELECTORS.taobaoDetail.reviewContainers.selectors).filter(isVisible);
  const reviews: ReviewSample[] = [];
  const seenText = new Set<string>();

  for (const container of containers) {
    if (reviews.length >= 40) break;
    const text = collectReviewText(container);
    const images = collectReviewImages(container);
    if (!text && images.length === 0) continue;
    const key = `${text.slice(0, 60)}|${images[0] ?? ''}`;
    if (seenText.has(key)) continue;
    seenText.add(key);
    reviews.push({
      reviewId: `review-${reviews.length}`,
      text,
      images,
      index: reviews.length,
    });
  }

  return { productTitle, reviewAreaFound: containers.length > 0, reviews };
}

function findReviewControl(root: ParentNode, group: SelectorGroup): HTMLElement | undefined {
  const controls = queryAll<HTMLElement>(root, group.selectors);
  for (const control of controls) {
    if (!isVisible(control) || control.closest(':disabled, [aria-disabled="true"]')) continue;
    const label = control.getAttribute('aria-label') || textOf(control);
    const name = label.replace(/\s+/g, '').replace(/[（(]?[\d.,，]+[万千]?\+?(?:条)?[）)]?$/u, '');
    if (group.textMatches?.includes(name)) {
      return control.closest<HTMLElement>('button, a, [role="button"], [role="tab"]') ?? control;
    }
  }
}

function hasReviewCards(root: ParentNode): boolean {
  return queryAll(root, SELECTORS.taobaoDetail.reviewContainers.selectors).some(isVisible);
}

function findReviewDrawer(doc: Document): HTMLElement | undefined {
  const { reviewDrawer, reviewPhotos } = SELECTORS.taobaoDetail;
  return queryAll<HTMLElement>(doc, reviewDrawer.selectors).find((drawer) => isVisible(drawer) &&
    (/评价|评论/u.test(drawer.getAttribute('aria-label') ?? '') || hasReviewCards(drawer) || findReviewControl(drawer, reviewPhotos)),
  );
}

type ReviewAction = 'tab' | 'all' | 'photos';

async function openReviewControls(
  doc: Document, context: AdapterContext, signal: AbortSignal, clicked: Set<ReviewAction>, firstPass: boolean,
): Promise<void> {
  const { reviewTabTriggers, allReviews, reviewPhotos } = SELECTORS.taobaoDetail;
  let until = Date.now() + (firstPass ? 3000 : 0);
  while (true) {
    throwIfAborted(signal);
    const gate = detailPageError(doc);
    if (gate) throw gate;

    const drawer = findReviewDrawer(doc);
    const action: ReviewAction | undefined = drawer ? 'photos' :
      !clicked.has('all') && findReviewControl(doc, allReviews) ? 'all' :
      !hasReviewCards(doc) ? 'tab' : undefined;
    if (action && !clicked.has(action)) {
      const control = findReviewControl(drawer ?? doc,
        action === 'photos' ? reviewPhotos : action === 'all' ? allReviews : reviewTabTriggers);
      if (control) {
        clicked.add(action);
        control.click();
        context.log('已打开淘宝评价控件', { action });
        until = Date.now() + 3500;
      }
    }
    if (Date.now() >= until) return;
    await delay(250);
  }
}

function scrollReviews(drawer?: HTMLElement): void {
  if (!drawer) {
    window.scrollBy(0, Math.max(window.innerHeight * 0.9, 600));
    return;
  }
  const rows = queryAll<HTMLElement>(drawer, SELECTORS.taobaoDetail.reviewContainers.selectors);
  const row = rows.find(isVisible);
  for (let element = row?.parentElement; element && drawer.contains(element); element = element.parentElement) {
    if (element.clientHeight > 0 && element.scrollHeight > element.clientHeight &&
        /auto|scroll/u.test(window.getComputedStyle(element).overflowY)) {
      element.scrollBy(0, element.clientHeight * 0.9);
      return;
    }
  }
  drawer.scrollBy(0, Math.max(drawer.clientHeight * 0.9, 300));
}

export const taobaoDetailAdapter: PageAdapter<DetailInput, CollectedReviews> = {
  site: 'taobao-detail',
  matches(url) {
    return isTaobaoDetailUrl(url.toString());
  },
  async waitUntilReady(signal) {
    const doc = document;
    const { ready, reviewTabTriggers, allReviews } = SELECTORS.taobaoDetail;
    try {
      await waitFor(() => {
        if (document.readyState === 'loading') return false;
        const gate = detailPageError(doc);
        if (gate) throw gate;
        return queryAll(doc, ready.selectors).some(isVisible) || hasReviewCards(doc) ||
          findReviewControl(doc, reviewTabTriggers) || findReviewControl(doc, allReviews);
      }, { timeoutMs: 25000, signal, errorCode: 'PAGE_READY_TIMEOUT' });
    } catch (error) {
      if (!(error instanceof PageDomError) || error.code !== 'PAGE_READY_TIMEOUT') throw error;
      throw new AdapterError(error.code, '淘宝页面未显示可识别的商品主体或评价入口。',
        doc.location.pathname, selectorsDiagnostics(doc, SELECTORS.taobaoDetail));
    }
  },
  async execute(input, signal) {
    const { context, sourceProduct, taobaoMatch } = input;
    const doc = document;
    throwIfAborted(signal);

    const gate = detailPageError(doc);
    if (gate) throw gate;

    const matcher = taobaoMatch?.matchType === 'manual' ? undefined : createProductMatcher(sourceProduct);
    if (matcher && taobaoMatch?.isTmall === false && isTmallItemUrl(doc.location.href)) {
      throw new AdapterError(ERRORS.TAOBAO_ITEM_UNAVAILABLE, '该淘宝链接跳转到了天猫，已跳过。', doc.location.pathname);
    }
    const confirmProduct = () => {
      const brand = readProductBrand(doc);
      const result = matcher?.({ title: readProductTitle(doc) || taobaoMatch?.title || '',
        brand: brand ?? taobaoMatch?.brand, shopName: taobaoMatch?.shopName });
      if (result?.reason) throw new AdapterError(ERRORS.TAOBAO_PRODUCT_MISMATCH, result.reason, doc.location.pathname);
      return brand;
    };
    confirmProduct();

    const settings = await context.getSettings();
    const rounds = Math.max(0, Math.min(12, settings.reviewScrollRounds));
    let productTitle: string | undefined;
    let reviewAreaFound = false;
    const clicked = new Set<ReviewAction>();
    const collected = new Map<string, ReviewSample>();
    const imageUrls = new Set<string>();

    for (let round = 0; round <= rounds; round++) {
      throwIfAborted(signal);
      const currentGate = detailPageError(doc);
      if (currentGate) throw currentGate;
      await openReviewControls(doc, context, signal, clicked, round === 0);
      const drawer = findReviewDrawer(doc);
      const latest = collectReviewsFromDom(doc, drawer ?? doc);
      productTitle ||= latest.productTitle;
      reviewAreaFound ||= Boolean(latest.reviewAreaFound || drawer || clicked.size);
      for (const review of latest.reviews) {
        const key = `${review.text}|${review.images[0] ?? ''}`;
        if (collected.has(key)) continue;
        const index = collected.size;
        collected.set(key, { ...review, index, reviewId: `review-${index}` });
        review.images.forEach((url) => imageUrls.add(url));
      }
      if (round === rounds || imageUrls.size >= 40) break;
      scrollReviews(drawer);
      await delay(900);
    }
    const reviews = [...collected.values()].sort((left, right) => Number(Boolean(right.images.length)) - Number(Boolean(left.images.length)));

    const containerCount = countSelectors(doc, SELECTORS.taobaoDetail.reviewContainers.selectors);
    context.log('买家秀采集完成', {
      reviews: reviews.length,
      containers: containerCount,
      withImages: reviews.filter((review) => review.images.length > 0).length,
    });

    return { productTitle, productBrand: confirmProduct(), reviewAreaFound, reviews };
  },
};
