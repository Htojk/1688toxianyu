import { SELECTORS } from '@/shared/selectors';
import { isVisible, queryAll, queryFirst, textOf, waitFor } from '@/shared/dom';
import { readProductBrand } from '@/shared/product-match';
import { extract1688Id, hostEndsWith, normalizeImageUrl } from '@/shared/url';
import type { SourceProduct } from '@/shared/types';
import type { PageAdapter } from './adapter';
import { AdapterError, selectorsDiagnostics } from './adapter';
import { capture1688Pricing, type SourcePricing } from './alibaba-1688-pricing';

/** 判断当前 URL 是否为 1688 商品详情页 */
export function is1688OfferUrl(url: URL): boolean {
  return hostEndsWith(url, '1688.com') && /\/offer\/\d+\.html/.test(url.pathname);
}

function cleanTitle(raw: string): string {
  return raw
    .replace(/[-_—|]\s*阿里巴巴.*$/u, '')
    .replace(/^\s*【(?:现货|新品|热卖|厂家直销|工厂直供)】/u, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function readProductTitle(doc: Document): string {
  const titles = queryAll(doc, SELECTORS.ali1688.title.selectors);
  const productTitle = titles.map((el) => cleanTitle(textOf(el))).find(Boolean);
  return productTitle || cleanTitle(doc.title) || cleanTitle(textOf(queryFirst(doc, SELECTORS.ali1688.titleFallback.selectors)));
}

function collectImageUrls(doc: Document, productGallery: readonly string[]): string[] {
  const urls = new Set<string>();
  const push = (raw: string | null | undefined) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:')) return;
    const normalized = normalizeImageUrl(trimmed);
    if (!/^https?:\/\//i.test(normalized)) return;
    urls.add(normalized);
  };
  for (const raw of productGallery) push(raw);
  if (urls.size > 0) return [...urls].slice(0, 6);

  const { mainImage, galleryThumbnails } = SELECTORS.ali1688;
  const images = queryAll<HTMLImageElement>(doc, [...mainImage.selectors, ...galleryThumbnails.selectors]);
  for (const el of images) {
    if (!isVisible(el)) continue;
    const rendered = el.currentSrc || el.getAttribute('src');
    const renderedImage = el.naturalWidth > 1 ? rendered : null;
    const source = [renderedImage, el.getAttribute('data-lazyload-src'), el.getAttribute('data-ks-lazyload'),
      el.getAttribute('data-src'), el.getAttribute('data-lazy-src'), el.getAttribute('data-original'), rendered]
      .find((raw) => raw && /^(https?:)?\/\//i.test(raw));
    push(source);
  }
  return [...urls].slice(0, 6);
}

function collectSkuText(doc: Document): string[] {
  const values = new Set<string>();
  for (const el of queryAll(doc, SELECTORS.ali1688.sku.selectors)) {
    const text = textOf(el).slice(0, 30);
    if (!text || text.length > 30) continue;
    if (/^[¥￥$]?\d+(\.\d+)?$/.test(text)) continue;
    values.add(text);
    if (values.size >= 20) break;
  }
  return [...values];
}

function collectDetails(doc: Document): string {
  const meta = doc.querySelector('meta[name="description"]');
  if (meta instanceof HTMLMetaElement && meta.content.trim()) return meta.content.trim().slice(0, 800);
  const detail = queryFirst(doc, SELECTORS.ali1688.detail.selectors);
  return textOf(detail).slice(0, 800);
}

export function extractSourceProduct(doc: Document, url: string, productGallery: readonly string[] = [], pagePricing?: SourcePricing): SourceProduct {
  const parsed = new URL(url);
  const sourceId = extract1688Id(url);
  if (!sourceId) {
    throw new AdapterError(
      'INVALID_1688_URL',
      '无法从当前页面识别 1688 商品 ID',
      parsed.pathname,
      selectorsDiagnostics(doc, SELECTORS.ali1688),
      false,
    );
  }

  const title = readProductTitle(doc).slice(0, 120);
  if (!title) {
    throw new AdapterError(
      'SOURCE_TITLE_MISSING',
      '未能提取 1688 商品标题',
      parsed.pathname,
      selectorsDiagnostics(doc, SELECTORS.ali1688),
    );
  }

  const pricing = pagePricing && (pagePricing.price > 0 || pagePricing.sourceShippingCost !== undefined) ? pagePricing
    : capture1688Pricing(sourceId, SELECTORS.ali1688, undefined, doc, url);

  const mainImages = collectImageUrls(doc, productGallery);
  if (mainImages.length === 0) {
    throw new AdapterError(
      'SOURCE_IMAGE_MISSING',
      '未识别到 1688 商品相册。请打开商品详情并等主图显示后，再发起铺货。',
      parsed.pathname,
      selectorsDiagnostics(doc, SELECTORS.ali1688),
    );
  }

  return {
    sourceId,
    sourceUrl: `https://detail.1688.com/offer/${sourceId}.html`,
    title,
    brand: readProductBrand(doc),
    ...pricing,
    mainImages,
    skuText: collectSkuText(doc),
    detailsText: collectDetails(doc),
  };
}

export const alibaba1688Adapter: PageAdapter<null, SourceProduct> = {
  site: '1688',
  matches(url) {
    return is1688OfferUrl(url);
  },
  async waitUntilReady(signal) {
    await waitFor(
      () => readProductTitle(document),
      {
        timeoutMs: 20000,
        signal,
        errorCode: 'PAGE_READY_TIMEOUT',
        errorMessage: '1688 商品页标题未出现',
      },
    );
  },
  async execute() {
    return extractSourceProduct(document, location.href);
  },
};
