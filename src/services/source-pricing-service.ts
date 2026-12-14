import { capture1688Pricing, type SourcePricing } from '@/adapters/alibaba-1688-pricing';
import { delay } from '@/shared/dom';
import { SELECTORS } from '@/shared/selectors';
import type { PublishTask } from '@/shared/types';
import { extract1688Id } from '@/shared/url';

export async function read1688PricingInTab(tabId: number, offerId: string, skuId?: string, attempts = 3): Promise<SourcePricing | undefined> {
  const { price, selectedSku, shipping } = SELECTORS.ali1688;
  let latest: SourcePricing | undefined;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await delay(500);
    try {
      const [entry] = await chrome.scripting.executeScript({
        target: { tabId }, world: 'MAIN', func: capture1688Pricing,
        args: [offerId, { price, selectedSku, shipping, revealShipping: !latest || attempt === attempts - 2 }, skuId ?? null],
      });
      const quote = entry?.result;
      if (!quote || (!quote.price && quote.sourceShippingCost === undefined)) continue;
      latest = {
        ...(quote.price || !latest ? quote : latest),
        sourceShippingCost: quote.sourceShippingCost ?? latest?.sourceShippingCost,
      };
      if (latest.price && latest.sourceShippingCost !== undefined) break;
    } catch {
      // 新开的商品页在导航完成前可能暂时无法注入。
    }
  }
  return latest;
}

export async function refresh1688Pricing(task: PublishTask): Promise<PublishTask> {
  const source = task.sourceProduct;
  const matches = (tab?: chrome.tabs.Tab) => !!tab?.url && extract1688Id(tab.url) === source.sourceId;
  let temporaryTabId: number | undefined;
  try {
    const original = task.sourceTabId === undefined ? undefined : await chrome.tabs.get(task.sourceTabId).catch(() => undefined);
    const tabs = matches(original) ? [original!] : await chrome.tabs.query({ url: 'https://*.1688.com/offer/*' });
    let tabId = tabs.find(matches)?.id;
    if (tabId === undefined) {
      const url = new URL(source.sourceUrl);
      if (source.sourceSkuId) url.searchParams.set('hotSaleSkuId', source.sourceSkuId);
      const tab = await chrome.tabs.create({ active: false, url: url.href });
      temporaryTabId = tab.id;
      tabId = tab.id;
    }
    if (tabId === undefined) return task;

    const latest = await read1688PricingInTab(tabId, source.sourceId, source.sourceSkuId, temporaryTabId === undefined ? 7 : 13);
    if (!latest) return task;
    return { ...task, sourceProduct: { ...source,
      price: latest.price > 0 ? latest.price : source.price,
      unitPriceUncertain: latest.price > 0 ? latest.unitPriceUncertain : source.unitPriceUncertain,
      sourceShippingCost: latest.sourceShippingCost ?? source.sourceShippingCost,
      sourceSkuId: latest.sourceSkuId ?? source.sourceSkuId,
    } };
  } catch {
    return task;
  } finally {
    if (temporaryTabId !== undefined) {
      const tab = await chrome.tabs.get(temporaryTabId).catch(() => undefined);
      if (matches(tab) && !tab?.active) await chrome.tabs.remove(temporaryTabId).catch(() => undefined);
    }
  }
}
