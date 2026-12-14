import { delay, isVisible } from '@/shared/dom';
import {
  normalizeScoutQuery,
  type ScoutGate,
  type ScoutPageScan,
  type ScoutProduct,
} from '@/shared/product-scout';
import { SELECTORS } from '@/shared/selectors';
import { extract1688Id, normalize1688Url } from '@/shared/url';

const SEARCH_WAIT_ATTEMPTS = 22;
const DETAIL_WAIT_ATTEMPTS = 18;
const WAIT_INTERVAL_MS = 300;

const compactText = (value: string): string =>
  value.normalize('NFKC').replace(/[\u00a0\t ]+/gu, ' ').replace(/\n{2,}/gu, '\n').trim();

const rawText = (element: Element | null | undefined): string =>
  element ? compactText((element as HTMLElement).innerText ?? element.textContent ?? '') : '';

const elementIsShown = (element: Element): boolean => {
  if (element.closest('[hidden], [aria-hidden="true"], script, style, noscript, template')) return false;
  try {
    return isVisible(element);
  } catch {
    return true;
  }
};

function containsVisibleText(
  doc: Document,
  selectors: readonly string[],
  texts: readonly string[],
): boolean {
  for (const selector of selectors) {
    for (const element of doc.querySelectorAll(selector)) {
      if (!elementIsShown(element)) continue;
      const text = rawText(element);
      if (texts.some((entry) => text.includes(entry))) return true;
    }
  }
  return false;
}

export function detect1688ScoutGate(doc: Document): ScoutGate | null {
  const scout = SELECTORS.ali1688Scout;
  for (const selector of scout.captchaGate.selectors) {
    if ([...doc.querySelectorAll(selector)].some(elementIsShown)) return 'captcha';
  }
  if (
    containsVisibleText(
      doc,
      scout.captchaGate.textSelectors,
      scout.captchaGate.textMatches,
    )
  ) {
    return 'captcha';
  }

  for (const selector of scout.loginGate.selectors) {
    if ([...doc.querySelectorAll(selector)].some(elementIsShown)) return 'login';
  }
  if (
    containsVisibleText(
      doc,
      scout.loginGate.textSelectors,
      scout.loginGate.textMatches,
    )
  ) {
    return 'login';
  }
  return null;
}

function parseUnitCount(value: string, unit?: string): number | undefined {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return undefined;
  const multiplier = /万|w/iu.test(unit ?? '')
    ? 10000
    : /千|k/iu.test(unit ?? '')
      ? 1000
      : 1;
  return Math.round(amount * multiplier);
}

export function parseScoutSales(text: string): { count: number; label: string } | undefined {
  const normalized = compactText(text);
  const matches: { count: number; label: string }[] = [];
  const beforePattern =
    /(?:已售|成交|月销|销量|售出)\s*([0-9]+(?:\.[0-9]+)?)\s*(万|千|w|k)?\s*(\+)?/giu;
  const afterPattern =
    /([0-9]+(?:\.[0-9]+)?)\s*(万|千|w|k)?\s*(\+)?\s*(?:件|笔|单|人)?\s*(?:已售|人付款|人已付款|人购买|件已售|笔成交)/giu;

  for (const pattern of [beforePattern, afterPattern]) {
    for (const match of normalized.matchAll(pattern)) {
      const count = parseUnitCount(match[1] ?? '', match[2]);
      if (count !== undefined) {
        matches.push({ count, label: match[0].replace(/\s+/gu, ' ').trim() });
      }
    }
  }
  for (const match of normalized.matchAll(
    /(全网\s*)?([0-9]+(?:\.[0-9]+)?)\s*(万|千|w|k)?\s*(\+)?\s*件(?!起|套|个)/giu,
  )) {
    if (!match[1] && !match[3] && !match[4]) continue;
    const count = parseUnitCount(match[2] ?? '', match[3]);
    if (count !== undefined) {
      matches.push({ count, label: match[0].replace(/\s+/gu, ' ').trim() });
    }
  }
  if (matches.length === 0) return undefined;
  return matches.sort((left, right) => right.count - left.count)[0];
}

export function parseScoutRate(
  text: string,
  labelPattern: string,
): number | undefined {
  const normalized = compactText(text);
  const patterns = [
    new RegExp(`(?:${labelPattern})\\s*[:：]?\\s*([0-9]{1,3}(?:\\.[0-9]+)?)\\s*%`, 'iu'),
    new RegExp(`([0-9]{1,3}(?:\\.[0-9]+)?)\\s*%\\s*(?:${labelPattern})`, 'iu'),
  ];
  for (const pattern of patterns) {
    const match = normalized.match(pattern);
    const value = Number(match?.[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 100) return value;
  }
  return undefined;
}

function withoutShippingAndPromotions(text: string): string {
  return compactText(text)
    .replace(/(?:运费|快递费|配送费|邮费)\s*[:：]?\s*[¥￥]?\s*\d+(?:\.\d+)?/gu, ' ')
    .replace(/(?:满\s*\d+(?:\.\d+)?\s*元?包邮|退货运费险|运费险)/gu, ' ');
}

export function parseScoutPriceRange(
  text: string,
  allowBareNumbers = false,
): { min?: number; max?: number } {
  const normalized = withoutShippingAndPromotions(text);
  const values: number[] = [];
  for (const match of normalized.matchAll(
    /[¥￥]\s*([0-9]+(?:\.[0-9]+)?)\s*[-~～至]\s*[¥￥]?\s*([0-9]+(?:\.[0-9]+)?)/gu,
  )) {
    values.push(Number(match[1]), Number(match[2]));
  }
  for (const match of normalized.matchAll(/[¥￥]\s*([0-9]+(?:\.[0-9]+)?)/gu)) {
    values.push(Number(match[1]));
  }
  const positiveValues = values.filter((value) => Number.isFinite(value) && value > 0);
  let valuesToUse = positiveValues;
  if (valuesToUse.length === 0 && allowBareNumbers) {
    valuesToUse = [...normalized.matchAll(/\b([0-9]{1,6}(?:\.[0-9]{1,2})?)\b/gu)]
      .map((match) => Number(match[1]))
      .filter((value) => Number.isFinite(value) && value > 0);
  }
  if (valuesToUse.length === 0) return {};
  return { min: Math.min(...valuesToUse), max: Math.max(...valuesToUse) };
}

export function parseScoutShipping(text: string): number | undefined {
  const normalized = compactText(text)
    .replace(/(?:退货运费险|运费险|退换货包运费|退货包运费)/gu, ' ');
  if (/(?:不包邮|不参与包邮|满\s*\d+(?:\.\d+)?\s*元?包邮)/u.test(normalized)) {
    return undefined;
  }
  if (/(?:包邮|免运费|免邮|卖家承担运费)/u.test(normalized)) return 0;
  const match = normalized.match(
    /(?:运费|快递费|配送费|邮费)\s*[:：]?\s*[¥￥]?\s*([0-9]+(?:\.[0-9]+)?)/u,
  );
  const value = Number(match?.[1]);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function parseScoutMinOrder(text: string): number | undefined {
  const normalized = compactText(text);
  const match =
    normalized.match(
      /([0-9]+)\s*(?:件|个|套|盒|包|条|只|支|瓶|台)\s*起(?:批|售|购|订)/u,
    ) ?? normalized.match(/起批(?:量)?\s*[:：]?\s*([0-9]+)/u);
  const value = Number(match?.[1]);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export function parseScoutDispatchHours(text: string): number | undefined {
  const normalized = compactText(text);
  const match = normalized.match(/([0-9]{1,3})\s*(?:小时|h)(?:内)?\s*发货/iu);
  const hours = Number(match?.[1]);
  if (Number.isFinite(hours) && hours > 0 && hours <= 720) return hours;
  if (/当天发货|当日发货/u.test(normalized)) return 24;
  if (/次日发货/u.test(normalized)) return 48;
  return undefined;
}

function collectScoutTags(text: string): string[] {
  const normalized = compactText(text);
  return [
    ['一件代发', /一件代发/u],
    ['支持代发', /支持代发/u],
    ['24小时发货', /24小时(?:内)?发货/u],
    ['48小时发货', /48小时(?:内)?发货/u],
    ['7天无理由', /7天无理由/u],
    ['退货包运费', /退货包运费/u],
    ['破损补发', /破损补发/u],
    ['源头工厂', /源头工厂|源头厂货/u],
    ['实力商家', /实力商家/u],
    ['超级工厂', /超级工厂/u],
    ['诚信通', /诚信通/u],
    ['先采后付', /先采后付/u],
  ]
    .filter(([, pattern]) => (pattern as RegExp).test(normalized))
    .map(([label]) => label as string);
}

function findShopName(card: Element, title: string): string | undefined {
  const selectors = [
    '[class*="shop-name" i]',
    '[class*="shopName" i]',
    '[class*="company-name" i]',
    '[class*="companyName" i]',
    '[class*="sellerName" i]',
    '[class*="supplier" i]',
    '[class*="descText" i]',
    'a[href*="company.1688.com"]',
    'a[href*="shop.1688.com"]',
  ];
  for (const selector of selectors) {
    for (const element of card.querySelectorAll(selector)) {
      const text = rawText(element);
      if (text.length >= 2 && text.length <= 60 && text !== title && !/[¥￥]/u.test(text)) {
        return text;
      }
    }
  }
  return undefined;
}

function findCard(doc: Document, anchor: HTMLAnchorElement, offerId: string): Element | null {
  const explicitCard = anchor.closest(
    SELECTORS.ali1688Scout.searchCards.selectors.join(','),
  );
  let current: Element | null = anchor;
  let fallback: Element | null = explicitCard;
  for (let depth = 0; current && current !== doc.body && depth < 8; depth += 1) {
    const text = rawText(current);
    if (text.length > 1800) break;
    const ids = new Set(
      [...current.querySelectorAll<HTMLAnchorElement>('a[href*="/offer/"]')]
        .map((link) => extract1688Id(link.href))
        .filter((id): id is string => Boolean(id)),
    );
    if (ids.size > 1) break;
    if (ids.size === 1 && !ids.has(offerId)) break;
    if (text.length >= 30) fallback = current;
    const hasTitleNode = [...current.querySelectorAll(
      '[data-title], [class*="title" i], [class*="Title" i], h2, h3',
    )].some((element) => {
      const candidate = rawText(element);
      return candidate.length >= 4 && candidate.length <= 180 && !/[¥￥]/u.test(candidate);
    });
    const hasPrice = /[¥￥]\s*[\d.]+/u.test(text);
    const hasSales = /(?:已售|成交|月销|销量|全网|回头率|\d+\+?\s*件)/u.test(text);
    if (hasTitleNode && hasPrice && hasSales) {
      return current;
    }
    current = current.parentElement;
  }
  return fallback;
}

function titleFromAnchor(anchor: HTMLAnchorElement): string {
  const explicitTitle = anchor.getAttribute('title');
  if (explicitTitle?.trim()) {
    return compactText(explicitTitle).slice(0, 180);
  }
  const titleElement = anchor.querySelector<HTMLElement>('[title]');
  const image = anchor.querySelector<HTMLImageElement>('img[alt]');
  const raw =
    titleElement?.getAttribute('title') ??
      anchor.textContent ??
      image?.alt ??
      '';
  const cleaned = compactText(raw)
    .replace(/\s*[¥￥]\s*\d+.*$/u, '')
    .replace(/\s+(?:已售|成交|月销|销量|包邮|运费).*$/u, '')
    .trim();
  if (
    cleaned.length < 4 ||
    cleaned.length > 180 ||
    cleaned.startsWith('找相似') ||
    /(?:综合服务|采购咨询|旺旺在线|有限公司|商贸有限公司)/u.test(cleaned)
  ) {
    return '';
  }
  return cleaned.slice(0, 180);
}

function extractCardTitle(card: Element, anchor: HTMLAnchorElement): string {
  const candidates = [
    ...card.querySelectorAll<HTMLElement>(
      '[data-title], [class*="title" i], [class*="Title" i], h2, h3, [title], img[alt]',
    ),
  ];
  const explicit = candidates
    .map((element) => {
      const explicitText = element.getAttribute('data-title') ?? element.getAttribute('title');
      const text = compactText(
        explicitText ??
          (element.tagName === 'IMG' ? (element as HTMLImageElement).alt : element.textContent) ??
          '',
      );
      const className = String(element.className ?? '');
      const priority = explicitText
        ? 300
        : element.tagName === 'IMG'
          ? 0
          : /(?:titleText|offerTitle|mainTitle|productTitle|itemTitle)/iu.test(className)
            ? 200
            : /title/i.test(className)
              ? 100
              : 0;
      return { text, className, priority };
    })
    .filter(({ text }) =>
      text.length >= 4 &&
      text.length <= 180 &&
      !/[¥￥]/u.test(text) &&
      !/(?:找相似|综合服务|采购咨询|旺旺在线|有限公司|商贸有限公司)/u.test(text) &&
      !/^(?:退货包运费|先采后付|官方物流|一件代发|48H发货|首单减.*|好评率.*|回头率.*)$/u.test(text),
    )
    .sort((left, right) => {
      return right.priority - left.priority ||
        left.text.length - right.text.length;
    });
  if (explicit[0]) return explicit[0].text;

  const anchorTitle = titleFromAnchor(anchor);
  if (anchorTitle.length >= 4) return anchorTitle;

  const fullText = rawText(card);
  const afterServiceRating = fullText.match(
    /物流时效\s*\d\.\d+([\s\S]+?)(?=首单|好评率|券后价|元宝|官方物流|退货包运费|先采后付|全网|回头率|[¥￥]\s*[\d.]+)/u,
  )?.[1];
  if (afterServiceRating) {
    const cleaned = compactText(afterServiceRating).slice(0, 180);
    if (cleaned.length >= 4) return cleaned;
  }
  return '';
}

function productFromCard(card: Element, anchor: HTMLAnchorElement, offerId: string): ScoutProduct | null {
  const title = extractCardTitle(card, anchor);
  if (!title) return null;
  const fullText = rawText(card);
  const priceElementText = [...card.querySelectorAll<HTMLElement>('[class*="price" i], [data-price]')]
    .map(rawText)
    .filter(Boolean)
    .join(' ');
  const priceElementRange = parseScoutPriceRange(priceElementText, true);
  const prices = priceElementRange.min !== undefined
    ? priceElementRange
    : parseScoutPriceRange(fullText);
  if (prices.min === undefined) return null;
  const sales = parseScoutSales(fullText);
  const tags = collectScoutTags(fullText);
  const shopName = findShopName(card, title);
  const normalizedUrl = normalize1688Url(anchor.href) ?? `https://detail.1688.com/offer/${offerId}.html`;
  const lines = fullText.split('\n').map((line) => line.trim());
  const isAd =
    lines.some((line) => line === '广告' || line === '推广') ||
    card.matches('[data-ad], [data-advertise], [data-is-ad]') ||
    /(?:^|\.)click\.simba\.|simba\./iu.test(anchor.href);

  return {
    offerId,
    url: normalizedUrl,
    title,
    price: prices.min,
    priceMax: prices.max,
    salesCount: sales?.count,
    salesLabel: sales?.label,
    shippingCost: parseScoutShipping(fullText),
    positiveRate: parseScoutRate(fullText, '好评率?|满意度|正面评价'),
    repeatBuyerRate: parseScoutRate(fullText, '回头率|复购率'),
    shopName,
    minOrderQuantity: parseScoutMinOrder(fullText),
    dispatchHours: parseScoutDispatchHours(fullText),
    tags,
    isAd,
    dataSource: 'search',
  };
}

export function extract1688ScoutProducts(doc: Document): {
  products: ScoutProduct[];
  offerLinks: number;
} {
  const anchors = [
    ...new Set(
      SELECTORS.ali1688Scout.searchOfferLinks.selectors.flatMap((selector) => [
        ...doc.querySelectorAll<HTMLAnchorElement>(selector),
      ]),
    ),
  ];
  const byOffer = new Map<string, HTMLAnchorElement>();
  for (const anchor of anchors) {
    const offerId = extract1688Id(anchor.href);
    if (!offerId) continue;
    const current = byOffer.get(offerId);
    const currentWeight = current ? titleFromAnchor(current).length : -1;
    if (!current || titleFromAnchor(anchor).length > currentWeight) byOffer.set(offerId, anchor);
  }

  const products: ScoutProduct[] = [];
  for (const [offerId, anchor] of byOffer) {
    const card = findCard(doc, anchor, offerId);
    if (!card) continue;
    const product = productFromCard(card, anchor, offerId);
    if (product) products.push(product);
  }
  return { products, offerLinks: anchors.length };
}

function detailTitle(doc: Document): string {
  const selectors = [
    ...SELECTORS.ali1688.title.selectors,
    ...SELECTORS.ali1688.titleFallback.selectors,
  ];
  for (const selector of selectors) {
    for (const element of doc.querySelectorAll(selector)) {
      const value = compactText(
        element.tagName === 'META'
          ? (element as HTMLMetaElement).content
          : element.getAttribute('content') ?? rawText(element),
      )
        .replace(/[-_—|]\s*阿里巴巴.*$/u, '')
        .replace(/^\s*【(?:现货|新品|热卖|厂家直销|工厂直供)】/u, '')
        .trim();
      if (value.length >= 2) return value.slice(0, 180);
    }
  }
  return compactText(
    doc.title.replace(/[-_—|]\s*阿里巴巴.*$/u, '').replace(/^\s*【.*?】/u, ''),
  ).slice(0, 180);
}

export function extract1688ScoutDetail(doc: Document, url: string): ScoutProduct | null {
  const offerId = extract1688Id(url);
  if (!offerId) return null;
  const title = detailTitle(doc);
  const bodyText = rawText(doc.body).slice(0, 50000);
  const priceText = SELECTORS.ali1688.price.selectors
    .flatMap((selector) => [...doc.querySelectorAll(selector)])
    .map((element) =>
      element.tagName === 'META' ? (element as HTMLMetaElement).content : rawText(element),
    )
    .join(' ');
  const price = parseScoutPriceRange(priceText, true);
  const sales = parseScoutSales(bodyText);
  const tags = collectScoutTags(bodyText);
  const shopName =
    rawText(doc.querySelector('[class*="company" i], [class*="shop-name" i], [class*="supplier" i]'))
      .slice(0, 60) || undefined;

  return {
    offerId,
    url: normalize1688Url(url) ?? url,
    title: title || `1688 商品 ${offerId}`,
    price: price.min,
    priceMax: price.max,
    salesCount: sales?.count,
    salesLabel: sales?.label,
    shippingCost: parseScoutShipping(bodyText),
    positiveRate: parseScoutRate(bodyText, '好评率?|满意度|正面评价'),
    repeatBuyerRate: parseScoutRate(bodyText, '回头率|复购率'),
    shopName,
    minOrderQuantity: parseScoutMinOrder(bodyText),
    dispatchHours: parseScoutDispatchHours(bodyText),
    tags,
    dataSource: 'detail',
  };
}

export async function scan1688ScoutPage(
  mode: 'search' | 'detail',
  offerId?: string,
): Promise<ScoutPageScan> {
  const attempts = mode === 'search' ? SEARCH_WAIT_ATTEMPTS : DETAIL_WAIT_ATTEMPTS;
  let lastSearch = { products: [] as ScoutProduct[], offerLinks: 0 };
  let lastDetail: ScoutProduct | null = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const gate = detect1688ScoutGate(document);
    if (gate) return { mode, gate };

    if (mode === 'search') {
      lastSearch = extract1688ScoutProducts(document);
      if (lastSearch.products.length >= 8 || (attempt >= 12 && lastSearch.products.length > 0)) {
        return {
          mode,
          gate: null,
          products: lastSearch.products,
          diagnostics: {
            offerLinks: lastSearch.offerLinks,
            cards: lastSearch.products.length,
            bodyTextLength: rawText(document.body).length,
          },
        };
      }
      if (attempt === 4 && lastSearch.products.length < 8) window.scrollBy(0, 700);
      if (attempt === 9 && lastSearch.products.length < 8) window.scrollBy(0, 900);
    } else {
      if (offerId && extract1688Id(location.href) !== offerId) {
        return { mode, gate: null, diagnostics: { offerLinks: 0, cards: 0, bodyTextLength: 0 } };
      }
      lastDetail = extract1688ScoutDetail(document, location.href);
      if (
        lastDetail &&
        lastDetail.title &&
        !lastDetail.title.startsWith('1688 商品 ') &&
        (lastDetail.price !== undefined || lastDetail.salesCount !== undefined || attempt >= 8)
      ) {
        return {
          mode,
          gate: null,
          product: lastDetail,
          diagnostics: {
            offerLinks: document.querySelectorAll('a[href*="/offer/"]').length,
            cards: 1,
            bodyTextLength: rawText(document.body).length,
          },
        };
      }
    }
    await delay(WAIT_INTERVAL_MS);
  }

  if (mode === 'search') {
    return {
      mode,
      gate: null,
      products: lastSearch.products,
      diagnostics: {
        offerLinks: lastSearch.offerLinks,
        cards: lastSearch.products.length,
        bodyTextLength: rawText(document.body).length,
      },
    };
  }
  return {
    mode,
    gate: null,
    ...(lastDetail ? { product: lastDetail } : {}),
    diagnostics: {
      offerLinks: document.querySelectorAll('a[href*="/offer/"]').length,
      cards: lastDetail ? 1 : 0,
      bodyTextLength: rawText(document.body).length,
    },
  };
}

export function normalizedScoutQueryForUrl(query: string): string {
  return normalizeScoutQuery(query);
}
