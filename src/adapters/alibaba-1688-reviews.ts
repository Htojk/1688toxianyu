import { detect1688ScoutGate } from '@/adapters/alibaba-1688-scout';
import { is1688OfferUrl } from '@/adapters/alibaba-1688';
import { getSettings } from '@/services/config-service';
import { countSelectors, delay, isVisible, PageDomError, queryAll, textOf, throwIfAborted, waitFor } from '@/shared/dom';
import { SELECTORS, type SelectorGroup } from '@/shared/selectors';
import { normalizeImageUrl } from '@/shared/url';
import type { CollectedReviews, ReviewSample } from '@/shared/types';
import { AdapterError, selectorsDiagnostics, type PageAdapter } from './adapter';

const IMAGE_ATTRIBUTES = [
  'src',
  'data-src',
  'data-ks-lazyload',
  'data-ks-lazyload-src',
  'data-lazy-src',
  'data-original',
] as const;

const BACKGROUND_IMAGE_PATTERN = /url\(["']?(https?:\/\/[^"')\s]+)["']?\)/gi;

function readProductTitle(doc: Document): string | undefined {
  const selectors = [...SELECTORS.ali1688.title.selectors, ...SELECTORS.ali1688.titleFallback.selectors];
  for (const selector of selectors) {
    for (const element of doc.querySelectorAll(selector)) {
      const value = textOf(element).replace(/[-_—|]\s*阿里巴巴.*$/u, '').trim();
      if (value.length >= 2) return value.slice(0, 120);
    }
  }
  const title = doc.title.replace(/[-_—|]\s*阿里巴巴.*$/u, '').trim();
  return title || undefined;
}

function collectReviewImages(container: Element): string[] {
  const urls = new Set<string>();
  const ignoredSelectors = SELECTORS.ali1688Reviews.ignoredReviewImages.selectors.join(',');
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

  for (const element of queryAll(container, SELECTORS.ali1688Reviews.reviewImages.selectors)) {
    if (element.tagName !== 'IMG' || !isReviewImage(element)) continue;
    const image = element as HTMLImageElement;
    push(image.currentSrc || image.src);
    for (const attribute of IMAGE_ATTRIBUTES) push(image.getAttribute(attribute));
  }
  for (const element of queryAll(container, SELECTORS.ali1688Reviews.reviewBackgroundImages.selectors)
    .filter(isReviewImage)) {
    const style = element.getAttribute('style') ?? '';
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

function findReviewContainers(doc: Document, allowLooseTextFallback = false): Element[] {
  const { reviewContainers, reviewRoots } = SELECTORS.ali1688Reviews;
  const direct = queryAll(doc, reviewContainers.selectors).filter(isVisible);
  if (direct.length > 0) return direct;

  const roots = queryAll(doc, reviewRoots.selectors)
    .filter(isVisible)
    .filter((root) => {
      const length = textOf(root).length;
      return length <= 30000 && root.querySelector('img');
    });
  const fallback = new Set<Element>();
  for (const root of roots) {
    for (const element of root.querySelectorAll(
      '[class*="item" i], [class*="card" i], [data-testid*="item" i], li',
    )) {
      if (!isVisible(element) || !element.querySelector('img')) continue;
      const textLength = textOf(element).length;
      if (textLength >= 8 && textLength <= 500) fallback.add(element);
    }
  }
  if (fallback.size === 0 && allowLooseTextFallback) {
    for (const element of doc.querySelectorAll(
      '[class*="item" i], [class*="card" i], [data-testid*="item" i], li, article',
    )) {
      if (!isVisible(element) || !element.querySelector('img')) continue;
      if (element.querySelector('a[href*="/offer/"]')) continue;
      const text = textOf(element);
      if (text.length < 12 || text.length > 500 || /[¥￥]\s*\d/u.test(text)) continue;
      if (/(?:评价|买家|晒图|追评|匿名|收到|质量|实物|包装|满意|好评|回购|做工)/u.test(text)) {
        fallback.add(element);
      }
    }
  }
  return [...fallback];
}

export function collect1688ReviewsFromDom(
  doc: Document,
  allowLooseTextFallback = false,
): CollectedReviews {
  const productTitle = readProductTitle(doc);
  const containers = findReviewContainers(doc, allowLooseTextFallback);
  const reviews: ReviewSample[] = [];
  const seen = new Set<string>();

  for (const container of containers) {
    if (reviews.length >= 40) break;
    const text = collectReviewText(container);
    const images = collectReviewImages(container);
    if (!text && images.length === 0) continue;
    const key = `${text.slice(0, 60)}|${images[0] ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reviews.push({
      reviewId: `1688-review-${reviews.length}`,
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
    const label = (control.getAttribute('aria-label') || textOf(control))
      .replace(/\s+/gu, '')
      .replace(/[（(]?[\d.,，]+[万千]?\+?(?:条)?[）)]?$/u, '');
    if (group.textMatches?.some((text) => label === text || label.startsWith(`${text}(`))) {
      return control.closest<HTMLElement>('button, a, [role="button"], [role="tab"], li') ?? control;
    }
  }
}

type ReviewAction = 'tab' | 'photos' | 'all';

async function openReviewControls(
  doc: Document,
  clicked: Set<ReviewAction>,
  signal: AbortSignal,
  firstPass: boolean,
): Promise<void> {
  const { reviewTabTriggers, allReviews, reviewPhotos } = SELECTORS.ali1688Reviews;
  let until = Date.now() + (firstPass ? 2800 : 0);
  while (true) {
    throwIfAborted(signal);
    const action: ReviewAction | undefined =
      !clicked.has('tab') && findReviewControl(doc, reviewTabTriggers) ? 'tab' :
      !clicked.has('photos') && findReviewControl(doc, reviewPhotos) ? 'photos' :
      !clicked.has('all') && findReviewControl(doc, allReviews) ? 'all' :
      undefined;
    if (action) {
      const control = findReviewControl(doc, action === 'tab' ? reviewTabTriggers : action === 'photos' ? reviewPhotos : allReviews);
      if (control) {
        clicked.add(action);
        control.click();
        until = Date.now() + 3200;
      }
    }
    if (Date.now() >= until) return;
    await delay(250);
  }
}

function scrollReviews(containers: Element[]): void {
  const first = containers[0];
  for (let element = first?.parentElement; element && element !== document.body; element = element.parentElement) {
    if (element.clientHeight > 0 && element.scrollHeight > element.clientHeight &&
        /auto|scroll/u.test(window.getComputedStyle(element).overflowY)) {
      element.scrollBy(0, element.clientHeight * 0.9);
      break;
    }
  }
  window.scrollBy(0, Math.max(window.innerHeight * 0.9, 600));
}

function pageGate(doc: Document): AdapterError | null {
  const gate = detect1688ScoutGate(doc);
  if (!gate) return null;
  return new AdapterError(
    gate === 'captcha' ? '1688_REVIEW_CAPTCHA' : '1688_REVIEW_LOGIN_REQUIRED',
    gate === 'captcha'
      ? '1688 详情页出现验证码，已跳过 1688 评价图并继续淘宝补图。'
      : '1688 详情页需要登录，已跳过 1688 评价图并继续淘宝补图。',
    doc.location.pathname,
    selectorsDiagnostics(doc, SELECTORS.ali1688Reviews),
  );
}

export const alibaba1688ReviewsAdapter: PageAdapter<null, CollectedReviews> = {
  site: '1688',
  matches(url) {
    return is1688OfferUrl(url);
  },
  async waitUntilReady(signal) {
    const doc = document;
    try {
      await waitFor(() => {
        if (document.readyState === 'loading') return false;
        const gate = pageGate(doc);
        if (gate) throw gate;
        return Boolean(readProductTitle(doc)) ||
          findReviewContainers(doc).length > 0 ||
          Boolean(findReviewControl(doc, SELECTORS.ali1688Reviews.reviewTabTriggers));
      }, { timeoutMs: 20000, signal, errorCode: '1688_REVIEW_PAGE_NOT_READY' });
    } catch (error) {
      if (error instanceof AdapterError) throw error;
      if (!(error instanceof PageDomError)) throw error;
      throw new AdapterError(
        error.code,
        '1688 商品详情页未显示可识别的评价入口，将跳过并继续淘宝补图。',
        doc.location.pathname,
        selectorsDiagnostics(doc, SELECTORS.ali1688Reviews),
      );
    }
  },
  async execute(_input, signal) {
    const doc = document;
    const settings = await getSettings();
    const rounds = Math.max(0, Math.min(12, settings.reviewScrollRounds));
    const clicked = new Set<ReviewAction>();
    const collected = new Map<string, ReviewSample>();
    const imageUrls = new Set<string>();
    let reviewAreaFound = false;

    for (let round = 0; round <= rounds; round++) {
      throwIfAborted(signal);
      const gate = pageGate(doc);
      if (gate) throw gate;
      await openReviewControls(doc, clicked, signal, round === 0);
      const containers = findReviewContainers(doc, clicked.size > 0);
      reviewAreaFound ||= containers.length > 0 || clicked.size > 0;
      const latest = collect1688ReviewsFromDom(doc, clicked.size > 0);
      for (const review of latest.reviews) {
        const key = `${review.text}|${review.images[0] ?? ''}`;
        if (collected.has(key)) continue;
        const index = collected.size;
        collected.set(key, { ...review, index });
        review.images.forEach((url) => imageUrls.add(url));
      }
      if (round === 0 && !reviewAreaFound) break;
      if (round === rounds || imageUrls.size >= 40) break;
      scrollReviews(containers);
      await delay(900);
    }

    const reviews = [...collected.values()].sort(
      (left, right) => Number(Boolean(right.images.length)) - Number(Boolean(left.images.length)),
    );
    return {
      productTitle: readProductTitle(doc),
      reviewAreaFound,
      reviews,
    };
  },
};

export function count1688ReviewSelectors(doc: Document): Record<string, number> {
  return {
    containers: countSelectors(doc, SELECTORS.ali1688Reviews.reviewContainers.selectors),
    roots: countSelectors(doc, SELECTORS.ali1688Reviews.reviewRoots.selectors),
  };
}
