import type { SourceProduct } from '@/shared/types';

export type SourcePricing = Pick<SourceProduct, 'price' | 'unitPriceUncertain' | 'sourceShippingCost' | 'sourceSkuId'>;

type QuoteSelectors = Record<'price' | 'selectedSku' | 'shipping', { selectors: readonly string[] }> & { revealShipping?: boolean };
type SkuQuote = { skuId?: string | number; price?: string | number };

/** 同一函数也在原始页面执行，用于读取页面报价数据和恢复已采集图片的任务。 */
export function capture1688Pricing(
  offerId: string, selectors: QuoteSelectors, savedSkuId?: string | null, doc: Document = document, url: string = location.href,
): SourcePricing {
  const page = new URL(url);
  if (!/(^|\.)1688\.com$/u.test(page.hostname) || !page.pathname.endsWith(`/offer/${offerId}.html`)) {
    return { price: 0, unitPriceUncertain: true };
  }

  const compact = (text: string) => text.normalize('NFKC').replace(/[\s,]/gu, '');
  const amount = (raw: unknown) => {
    const match = compact(String(raw ?? '')).match(/^¥?(\d+(?:\.\d{1,2})?)元?$/u);
    const value = Number(match?.[1]);
    return value >= 0 && value <= 999999 ? value : undefined;
  };
  const readElements = (group: 'price' | 'selectedSku' | 'shipping') => [...new Set(selectors[group].selectors.flatMap((selector) =>
    [...doc.querySelectorAll(selector)].filter((el) => el.tagName === 'META' ||
      (!el.closest('[hidden], [aria-hidden="true"]') && el.getBoundingClientRect().width > 0)),
  ))];
  const textOf = (element: Element) => element.getAttribute('content') || element.textContent || '';
  const priceOf = (text: string) => {
    const value = compact(text);
    const exact = amount(value);
    if (exact !== undefined) return exact;
    if (/(?:\d[~～至到—–-]¥?\d|¥\d+(?:\.\d+)?元?起(?:$|售)|券后|预估|已售|复购率)/u.test(value)) return;
    const withSeparatedQuantity = value.replace(/(\.\d{1,2})(\d+)(?=(?:件|个|套|包|盒|条|只|双|支)起(?:批|订))/u, '$1 $2');
    const prices = [...withSeparatedQuantity.matchAll(/¥(\d+(?:\.\d{1,2})?)(?![\d.]|(?:件|个|套|包|盒|条|只|双|支)起)/gu)];
    return prices.length === 1 ? amount(prices[0]?.[1]) : undefined;
  };
  const pricesOf = (text: string): number[] => {
    const value = compact(text);
    const exact = amount(value);
    if (exact !== undefined && exact > 0) return [exact];
    return [...value.matchAll(/[¥￥](\d+(?:\.\d{1,2})?)(?![\d.])/gu)]
      .map((match) => amount(match[1]))
      .filter((price): price is number => price !== undefined && price > 0);
  };

  const selectedRow = readElements('selectedSku')[0];
  const selectedSkuId = selectedRow?.getAttribute('data-sku-id') || undefined;
  const urlSkuId = page.searchParams.get('skuId') ?? page.searchParams.get('hotSaleSkuId') ?? undefined;
  const skuId = savedSkuId || selectedSkuId || urlSkuId;
  const context = (doc.defaultView as (Window & {
    context?: { result?: {
      global?: { globalData?: { model?: { tradeModel?: { offerId?: string | number } } } };
      data?: { mainPrice?: { fields?: {
        finalPriceModel?: { tradeWithoutPromotion?: { skuMapOriginal?: SkuQuote[] } };
        priceModel?: { currentPrices?: { beginAmount?: number | string; price?: number | string }[] };
      } } };
    } };
  }) | null)?.context?.result;
  const fields = String(context?.global?.globalData?.model?.tradeModel?.offerId) === offerId ? context?.data?.mainPrice?.fields : undefined;
  const skuQuotes = fields?.finalPriceModel?.tradeWithoutPromotion?.skuMapOriginal;
  const skuQuote = Array.isArray(skuQuotes) && skuId ? skuQuotes.find((quote) => String(quote?.skuId) === skuId) : undefined;
  const rowPrice = selectedRow && selectedSkuId === skuId ? priceOf(textOf(selectedRow)) : undefined;
  const structuredPrice = amount(skuQuote?.price);
  const allSkuPrices = Array.isArray(skuQuotes)
    ? skuQuotes.map((quote) => amount(quote?.price)).filter((value): value is number => value !== undefined && value > 0)
    : [];
  const priceElements = readElements('price');
  const visiblePrices = priceElements.filter((element) => element.tagName !== 'META');
  const displayCandidates = (visiblePrices.length ? visiblePrices : priceElements)
    .map((element) => pricesOf(textOf(element)))
    .find((values) => values.length > 0) ?? [];
  const saleLabel = [...doc.querySelectorAll('span')].find((element) => element.textContent?.trim() === '热销款' &&
    !element.closest('[hidden], [aria-hidden="true"]') && element.getBoundingClientRect().width > 0);
  const hotPrice = [saleLabel?.parentElement, saleLabel?.parentElement?.parentElement].map((element) =>
    element && textOf(element).length < 90 ? priceOf(textOf(element)) : undefined,
  ).find((value) => value !== undefined && value > 0);
  const tiers = fields?.priceModel?.currentPrices;
  const tierPrices = Array.isArray(tiers)
    ? tiers.map((tier) => amount(tier.price)).filter((value): value is number => value !== undefined && value > 0)
    : [];
  const priceCandidates = [
    rowPrice,
    structuredPrice,
    hotPrice,
    ...displayCandidates,
    ...allSkuPrices,
    ...tierPrices,
  ].filter((value): value is number => value !== undefined && value > 0);
  // 商品存在多个规格时优先使用最高展示价，避免按最低引流 SKU 低估采购成本。
  const price = priceCandidates.length > 0 ? Math.max(...priceCandidates) : undefined;

  // 详情页会更换物流模块的类名，也会把“运费”、货币符号、整数和小数拆到相邻节点。
  // 只沿配送文案向上找短行，不能用整页文本，否则推荐商品和售后保障也会参与报价。
  const readShipping = () => {
    if (!doc.body) return;
    const isShown = (el: Element) => !el.closest('script,style,noscript,template,[hidden],[aria-hidden="true"]') &&
      el.getBoundingClientRect().width > 0 && doc.defaultView?.getComputedStyle(el).visibility !== 'hidden';
    const visibleText = (el: Element): string => {
      if (!el.querySelector('[hidden],[aria-hidden="true"]')) return (el as HTMLElement).innerText ?? el.textContent ?? '';
      return [...el.childNodes].map((node) => node.nodeType === 3 ? node.nodeValue :
        node.nodeType === 1 && isShown(node as Element) ? visibleText(node as Element) : '').join('');
    };
    const lineOf = (el: Element) => compact(visibleText(el));
    const modules = new Set(readElements('shipping').filter(isShown));
    const rows = new Set<Element>(modules);
    const anchors: Element[] = [];
    const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !/(?:送至|配送至|运费|快递费|配送费|邮费|首件)/u.test(node.nodeValue ?? '') || !isShown(parent)) continue;
      if (/^(?:运费|配送费|快递费|邮费)(?!险)/u.test(compact(node.nodeValue ?? ''))) anchors.push(parent);
      let row: Element | null = parent;
      for (let depth = 0; depth < 5 && row && row !== doc.body; depth++, row = row.parentElement) {
        if ((row.textContent?.length ?? 0) > 500) break;
        const line = lineOf(row);
        if (line.length > 150 || /(?:起批|立即下单|加入进货单|相关推荐|推荐商品)/u.test(line)) break;
        if (/(?:送至|配送至|运费|快递费|配送费|邮费|首件)/u.test(line)) rows.add(row);
      }
    }

    const quotes = new Map<number, Set<number>>();
    const add = (rank: number, value: number | undefined) => {
      if (value === undefined) return;
      if (!quotes.has(rank)) quotes.set(rank, new Set());
      quotes.get(rank)!.add(value);
    };
    const parse = (line: string, priority: number, feeOnly: boolean) => {
      const label = line.replace(/(?:退换?货|退换|退回|售后)(?:包|免|补贴)?运费|运费险/gu, ' ');
      if (!label || label.length > 150 || /(?:运费到付|不配送|无法配送|不支持配送|推荐商品)/u.test(label)) return;
      // 首件和续件分列时，只计算寄一件的费用。起步价、首重费率和区间下限都不能保证利润。
      const pattern = /(?:首件(?:运费)?|(?:单件|一件|1件)?(?:运费|快递费?|配送费|邮费|物流费)):?(?:约|为)?(?:¥(\d+(?:\.\d{1,2})?)元?|(\d+(?:\.\d{1,2})?)元|(\d+(?:\.\d{1,2})?)$)(?![\d.元~至到—–起+\/-])/gu;
      for (const match of label.matchAll(pattern)) {
        if (/(?:续件|续重|首重|减免|补贴|优惠|抵扣|满|省|减|退|免|包)$/u.test(label.slice(0, match.index))) continue;
        add(priority + (match[0].startsWith('首件') ? 2 : 0), amount(match[1] ?? match[2] ?? match[3]));
      }
      if (feeOnly && /^(?:¥?\d+(?:\.\d{1,2})?元?)$/u.test(label)) add(priority, amount(label));
      if (/(?:满|起包邮|不包邮|不免邮|部分|指定|会员|新客|下单|代发包邮|除外|\d件包邮)/u.test(label)) return;
      if (/(?:包邮|免运费|免邮|运费:?(?:免费|卖家承担)|卖家承担运费)/u.test(label)) add(priority, 0);
    };
    for (const row of rows) {
      const line = lineOf(row);
      const destination = /(?:送至|配送至)/u.test(line);
      const feeOnly = /(?:freight|postage|shipping[-_]?fee|delivery[-_]?fee)/iu.test(
        [row.id, row.getAttribute('class'), row.getAttribute('data-testid')].join(' '));
      const priority = destination ? 4 : modules.has(row) ? 3 : 1;
      // 子节点中的 “￥3” 可能还有同级的 “起”，不能脱离其上下文解析。
      const parent = row.parentElement;
      const truncated = parent && rows.has(parent) && /(?:满|起|~|至¥|[-—–]¥?|续重|不包邮|除外)/u.test(lineOf(parent));
      if (!truncated && (destination || modules.has(row) || /(?:运费|配送费|快递费|邮费|首件)/u.test(line))) {
        parse(line, priority, feeOnly);
      }
      if (feeOnly || anchors.includes(row)) {
        for (const attr of ['title', 'aria-label']) {
          const value = row.getAttribute(attr);
          if (value) parse(compact(value), 3, true);
        }
        for (const id of (row.getAttribute('aria-describedby') ?? '').split(/\s+/u)) {
          const tip = id && doc.getElementById(id);
          if (tip && isShown(tip)) parse(lineOf(tip), 5, true);
        }
      }
    }
    const best = quotes.get(Math.max(...quotes.keys()));
    if (best?.size === 1) return [...best][0];
    if (!best && selectors.revealShipping && anchors[0] && doc.defaultView) {
      // 只触发运费说明的悬浮层，不点击购买、修改地址或选择数量。
      anchors[0].dispatchEvent(new doc.defaultView.MouseEvent('mouseover', { bubbles: true }));
      anchors[0].dispatchEvent(new doc.defaultView.MouseEvent('mouseenter'));
    }
    return undefined;
  };
  const shippingCost = readShipping();
  return { price: price ?? 0, unitPriceUncertain: !price, sourceShippingCost: shippingCost,
    sourceSkuId: skuId && /^\d+$/u.test(skuId) ? skuId : undefined };
}
