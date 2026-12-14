import { read1688PricingInTab } from '@/services/source-pricing-service';
import { reviewScoutProductRelevance } from '@/services/product-scout-ai';
import { delay } from '@/shared/dom';
import { sendTabMessage } from '@/shared/messages';
import {
  build1688SearchUrl,
  DEFAULT_DETAIL_ENRICH_COUNT,
  mergeScoutProduct,
  normalizeScoutQuery,
  normalizeTargetRetailPrice,
  pickDiverseTopProducts,
  PRODUCT_SCOUT_LIMIT,
  scoreScoutProductsForQuery,
  ScoutError,
  selectProductsForInspection,
  type AutoSelectionRequest,
  type AutoSelectionResult,
  type ScoutPageScan,
  type ScoutProduct,
} from '@/shared/product-scout';
import { extract1688Id } from '@/shared/url';

const SEARCH_TAB_TIMEOUT_MS = 25_000;
const DETAIL_TAB_TIMEOUT_MS = 22_000;
const TAB_MESSAGE_ATTEMPTS = 5;

async function waitForTab(
  tabId: number,
  predicate: (tab: chrome.tabs.Tab) => boolean,
  timeoutMs: number,
  code: string,
  message: string,
): Promise<chrome.tabs.Tab> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab?.status === 'complete' && predicate(tab)) return tab;
    await delay(250);
  }
  throw new ScoutError(code, message);
}

async function scanTab(
  tabId: number,
  mode: 'search' | 'detail',
  offerId?: string,
): Promise<ScoutPageScan> {
  let lastMessage = '页面脚本无响应';
  for (let attempt = 0; attempt < TAB_MESSAGE_ATTEMPTS; attempt += 1) {
    const response = await sendTabMessage<ScoutPageScan>(tabId, {
      type: 'SCOUT_SCAN_PAGE',
      mode,
      ...(offerId ? { offerId } : {}),
    });
    if (response.ok && response.data) return response.data;
    if (!response.ok) lastMessage = response.error.message;
    await delay(300);
  }
  throw new ScoutError(
    mode === 'search' ? 'SCOUT_SEARCH_SCAN_FAILED' : 'SCOUT_DETAIL_SCAN_FAILED',
    mode === 'search' ? `无法读取 1688 搜索结果：${lastMessage}` : `无法读取 1688 商品详情：${lastMessage}`,
  );
}

function gateError(gate: 'login' | 'captcha', stage: string): ScoutError {
  return gate === 'captcha'
    ? new ScoutError(
        '1688_SCOUT_CAPTCHA',
        `1688 ${stage}出现验证码。请先在普通标签页完成验证，再回到侧边栏重试。`,
      )
    : new ScoutError(
        '1688_SCOUT_LOGIN_REQUIRED',
        `1688 ${stage}需要登录。请先在 Chrome 中登录 1688，再回到侧边栏重试。`,
      );
}

export async function autoSelectProducts(
  request: AutoSelectionRequest,
): Promise<AutoSelectionResult> {
  const query = normalizeScoutQuery(request.query ?? '');
  if (query.length < 2) {
    throw new ScoutError('SCOUT_QUERY_TOO_SHORT', '请输入至少 2 个字的商品类目或关键词', undefined, false);
  }
  if (query.length > 60) {
    throw new ScoutError('SCOUT_QUERY_TOO_LONG', '类目或关键词请控制在 60 个字以内', undefined, false);
  }

  const targetRetailPrice = normalizeTargetRetailPrice(request.targetRetailPrice);
  const searchUrl = build1688SearchUrl(query);
  const warnings: string[] = [];
  let inspectionTabId: number | undefined;

  try {
    const currentWindow = await chrome.windows
      .getLastFocused({ windowTypes: ['normal'] })
      .catch(() => undefined);
    const windowId = currentWindow?.id;
    const inspectionTab = await chrome.tabs.create({
      url: 'about:blank',
      active: false,
      ...(windowId !== undefined ? { windowId } : {}),
    });
    if (inspectionTab.id === undefined) {
      throw new ScoutError('SCOUT_TAB_CREATE_FAILED', '无法创建 1688 选品标签页');
    }
    inspectionTabId = inspectionTab.id;

    await chrome.tabs.update(inspectionTabId, { url: searchUrl });
    await waitForTab(
      inspectionTabId,
      (tab) => Boolean(tab.url && /(?:^|\.)1688\.com$/iu.test(new URL(tab.url).hostname)),
      SEARCH_TAB_TIMEOUT_MS,
      'SCOUT_SEARCH_TIMEOUT',
      '1688 搜索页加载超时，请检查网络或登录状态后重试',
    );
    const searchScan = await scanTab(inspectionTabId, 'search');
    if (searchScan.gate) throw gateError(searchScan.gate, '搜索页');

    const candidates = (searchScan.products ?? []).filter(
      (product) =>
        product.offerId &&
        product.url &&
        product.title &&
        product.price !== undefined &&
        product.price > 0,
    );
    if (candidates.length < PRODUCT_SCOUT_LIMIT) {
      throw new ScoutError(
        'SCOUT_NOT_ENOUGH_PRODUCTS',
        `只找到 ${candidates.length} 个可评分商品，至少需要 ${PRODUCT_SCOUT_LIMIT} 个。请换更具体的类目词，或先在 1688 完成登录。`,
        JSON.stringify(searchScan.diagnostics ?? {}),
      );
    }

    const semanticReview = await reviewScoutProductRelevance(candidates, query);
    if (semanticReview.warning) warnings.push(semanticReview.warning);
    const matchedCandidates = semanticReview.products.filter(
      (product) => product.semanticMatch === true,
    );
    const unassessedCandidates = semanticReview.products.filter(
      (product) => product.semanticMatch === undefined,
    );
    const reviewedCandidates = [
      ...matchedCandidates,
      ...unassessedCandidates,
    ].sort(
      (left, right) =>
        (right.semanticRelevance ?? 0) - (left.semanticRelevance ?? 0),
    );
    if (reviewedCandidates.length < PRODUCT_SCOUT_LIMIT) {
      throw new ScoutError(
        'SCOUT_NOT_ENOUGH_CATEGORY_MATCHES',
        `在 ${candidates.length} 个搜索结果中，只确认了 ${reviewedCandidates.length} 个符合“${query}”类目的商品，未继续用无关商品凑数。请换更具体的商品词后重试。`,
        JSON.stringify({
          intent: semanticReview.intent,
          reviewed: semanticReview.reviewed,
          excluded: semanticReview.excluded,
        }),
      );
    }

    const preliminary = scoreScoutProductsForQuery(
      reviewedCandidates,
      query,
      targetRetailPrice,
    );
    const detailPool = selectProductsForInspection(preliminary, DEFAULT_DETAIL_ENRICH_COUNT);
    const enriched = new Map<string, ScoutProduct>();

    for (const product of detailPool) {
      try {
        await chrome.tabs.update(inspectionTabId, { url: product.url });
        await waitForTab(
          inspectionTabId,
          (tab) => Boolean(tab.url && extract1688Id(tab.url) === product.offerId),
          DETAIL_TAB_TIMEOUT_MS,
          'SCOUT_DETAIL_TIMEOUT',
          `商品 ${product.offerId} 详情页加载超时`,
        );
        const detailScan = await scanTab(inspectionTabId, 'detail', product.offerId);
        if (detailScan.gate) {
          warnings.push(
            detailScan.gate === 'captcha'
              ? '详情补查遇到验证码，已改用搜索页数据完成排序。'
              : '详情补查需要登录，已改用搜索页数据完成排序。',
          );
          break;
        }

        const pricing = await read1688PricingInTab(
          inspectionTabId,
          product.offerId,
          undefined,
          3,
        ).catch(() => undefined);
        const detail = detailScan.product;
        const merged = mergeScoutProduct(product, {
          ...(detail ?? {}),
          price:
            pricing && pricing.price > 0
              ? pricing.price
              : detail?.price,
          shippingCost:
            pricing?.sourceShippingCost !== undefined
              ? pricing.sourceShippingCost
              : detail?.shippingCost,
          dataSource: 'detail',
        });
        enriched.set(product.offerId, merged);
      } catch (error) {
        warnings.push(
          `商品 ${product.offerId} 的详情补查失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const mergedCandidates = reviewedCandidates.map((product) =>
      mergeScoutProduct(product, enriched.get(product.offerId)),
    );
    const ranked = scoreScoutProductsForQuery(mergedCandidates, query, targetRetailPrice);
    const selected = pickDiverseTopProducts(ranked, PRODUCT_SCOUT_LIMIT);
    if (selected.length === 0) {
      throw new ScoutError('SCOUT_NO_VALID_PRODUCTS', '没有找到满足基础条件的商品');
    }
    if (selected.length < PRODUCT_SCOUT_LIMIT) {
      warnings.push(`只筛选出 ${selected.length} 个有效商品，未凑满 3 个。`);
    }
    if (enriched.size < selected.length) {
      warnings.push('部分商品详情补查未完成，相关分数使用搜索页可见数据计算。');
    }

    await chrome.tabs.remove(inspectionTabId).catch(() => undefined);
    inspectionTabId = undefined;

    const openedTabIds: number[] = [];
    for (const [index, product] of selected.entries()) {
      try {
        const createProperties: chrome.tabs.CreateProperties = {
          url: product.url,
          active: index === 0,
        };
        if (windowId !== undefined) createProperties.windowId = windowId;
        const opened = await chrome.tabs.create(createProperties);
        if (opened.id !== undefined) openedTabIds.push(opened.id);
      } catch (error) {
        warnings.push(
          `无法打开商品 ${product.offerId}：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (openedTabIds.length === 0) {
      throw new ScoutError('SCOUT_OPEN_TABS_FAILED', '已完成筛选，但无法自动打开商品详情标签页');
    }

    return {
      query,
      searchUrl,
      targetRetailPrice,
      scannedCount: candidates.length,
      enrichedCount: enriched.size,
      selected,
      openedTabIds,
      warnings,
      semanticReview: {
        used: semanticReview.usedAI,
        model: semanticReview.model,
        intent: semanticReview.intent,
        reviewed: semanticReview.reviewed,
        excluded: semanticReview.excluded,
        warning: semanticReview.warning,
      },
    };
  } finally {
    if (inspectionTabId !== undefined) {
      await chrome.tabs.remove(inspectionTabId).catch(() => undefined);
    }
  }
}
