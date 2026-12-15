import { getTask, listActiveTasks, saveTask, summarizeTask } from '@/db/task-repository';
import {
  ensurePendingMapping,
  keepPendingMapping,
  publishMapping,
  supplementMapping,
} from '@/db/mapping-repository';
import {
  ACTIVE_STATUSES,
  ERRORS,
  MAX_SEARCH_IMAGES,
  MAX_TAOBAO_MERCHANTS,
  MAX_TAOBAO_RESULT_PAGES,
  REVIEW_IMAGE_WARNING_THRESHOLD,
  TARGET_REVIEW_IMAGES,
  SITE_BY_STATUS,
  TAB_STEP_STATUSES,
  TAOBAO_HOME_URL,
  XIANYU_PUBLISH_URL,
} from '@/shared/constants';
import { delay } from '@/shared/dom';
import { createProductMatcher } from '@/shared/product-match';
import type { ApiResponse, RuntimeMessage } from '@/shared/messages';
import { sendTabMessage } from '@/shared/messages';
import {
  extract1688Id,
  extractTaobaoItemId,
  extractXianyuItemId,
  isTaobaoDetailUrl,
  isTaobaoImageResultsPage,
  isTmallItemUrl,
  normalize1688Url,
  normalizeXianyuUrl,
  isXianyuItemUrl,
  isXianyuPublishUrl,
  sanitizeUrlForLog,
  safeParseUrl,
} from '@/shared/url';
import type {
  CollectedReviews,
  PublishTask,
  ReviewSample,
  SelectedImageRecord,
  ListingFacts,
  ListingCosts,
  SourceProduct,
  StepResultPayloadMap,
  TaskError,
  TaskStatus,
  TaobaoMatch,
  TaobaoSearchProgress,
  XianyuListing,
} from '@/shared/types';
import { isPricingError, isValidCost, meetsPriceFloor, planListingPrice } from '@/shared/pricing';
import { generateCopy } from '@/services/ai-client';
import { getSettings } from '@/services/config-service';
import { collectAndSelectImages, downloadImage, listTaskImages } from '@/services/image-service';
import { log } from '@/services/logger';
import { notifySourceTab, persistTaskSummary } from '@/services/task-store';
import { rankTaobaoCandidatesVisually } from '@/services/visual-match-service';
import { applyEvent, type TaskEvent } from './task-machine';

/**
 * 编排器：所有会修改任务状态的入口都通过同一个串行队列执行，
 * 保证“同一任务同一时间只允许一个活动步骤”，也避免后台并发竞态。
 */
let orchestratorChain: Promise<unknown> = Promise.resolve();

export function withOrchestratorLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = orchestratorChain.then(fn, fn);
  orchestratorChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildTaskError(
  code: string,
  message: string,
  step: TaskStatus | string,
  detail?: string,
  retryable = true,
): TaskError {
  return { code, message, step, detail, retryable, at: nowIso() };
}

async function persist(task: PublishTask, images?: SelectedImageRecord[]): Promise<PublishTask> {
  const stamped: PublishTask = { ...task, updatedAt: nowIso() };
  await saveTask(stamped, images);
  await persistTaskSummary(stamped);
  await notifySourceTab(stamped);
  return stamped;
}

async function transition(
  task: PublishTask,
  event: TaskEvent,
  images?: SelectedImageRecord[],
): Promise<{ task: PublishTask; changed: boolean; reason?: string }> {
  const result = applyEvent(task, event);
  if (!result.changed) {
    await log('debug', `忽略事件 ${event.type}：${result.reason ?? ''}`, task.id, { status: task.status });
    return { task: result.task, changed: false, reason: result.reason };
  }
  const saved = await persist(result.task, images);
  await log('info', `状态流转 -> ${saved.status}（${event.type}）`, saved.id);
  return { task: saved, changed: true };
}

function normalizeSourceProduct(raw: SourceProduct | undefined): SourceProduct | null {
  if (!raw || typeof raw !== 'object') return null;
  const sourceId = String(raw.sourceId ?? '').replace(/[^\d]/g, '');
  const sourceUrl = raw.sourceUrl ? normalize1688Url(raw.sourceUrl) : null;
  const title = String(raw.title ?? '').trim().slice(0, 120);
  const price = Number(raw.price);
  const mainImages = Array.isArray(raw.mainImages)
    ? raw.mainImages.filter((url) => typeof url === 'string' && /^https?:\/\//i.test(url)).slice(0, 8)
    : [];
  const skuText = Array.isArray(raw.skuText)
    ? raw.skuText.filter((item) => typeof item === 'string').map((item) => item.slice(0, 30)).slice(0, 20)
    : [];
  const detailsText = String(raw.detailsText ?? '').slice(0, 800);
  if (!sourceId || !sourceUrl || !title || mainImages.length === 0) return null;
  return {
    sourceId,
    sourceUrl,
    title,
    brand: typeof raw.brand === 'string' ? raw.brand.trim().slice(0, 60) || undefined : undefined,
    price: Number.isFinite(price) && price > 0 ? Number(price.toFixed(2)) : 0,
    unitPriceUncertain: raw.unitPriceUncertain === true,
    sourceShippingCost: isValidCost(raw.sourceShippingCost) ? raw.sourceShippingCost : undefined,
    sourceSkuId: typeof raw.sourceSkuId === 'string' && /^\d+$/u.test(raw.sourceSkuId) ? raw.sourceSkuId : undefined,
    mainImages,
    skuText,
    detailsText,
  };
}

export async function startTask(
  taskId: string,
  payload: SourceProduct,
  sourceTabId?: number,
): Promise<ApiResponse<ReturnType<typeof summarizeTask>>> {
  return withOrchestratorLock(async () => {
    const active = await listActiveTasks();
    if (active.length > 0) {
      const current = active[0]!;
      return {
        ok: false,
        error: {
          code: ERRORS.TASK_ACTIVE,
          message: `已有进行中的任务（${current.sourceProduct.title}），请先在侧边栏完成或取消后再启动新任务。`,
          retryable: false,
        },
      };
    }
    const sourceProduct = normalizeSourceProduct(payload);
    if (!sourceProduct) {
      return {
        ok: false,
        error: {
          code: ERRORS.INVALID_SOURCE,
          message: '1688 商品信息不完整（标题/主图/链接缺失），无法创建任务。',
          retryable: false,
        },
      };
    }
    const id = taskId || crypto.randomUUID();
    const existing = await getTask(id);
    if (existing) {
      return { ok: true, data: summarizeTask(existing) };
    }
    const settings = await getSettings();
    const timestamp = nowIso();
    const task: PublishTask = {
      id,
      status: 'collecting-1688',
      createdAt: timestamp,
      updatedAt: timestamp,
      sourceProduct,
      automation: {
        taobaoSearch: settings.features.taobaoSearch,
        buyerShow: settings.features.buyerShow,
        autoPublish: settings.features.autoPublish,
      },
      selectedImages: [],
      currentStep: 'collecting-1688',
      currentStepLabel: '正在采集 1688 商品信息',
      retryCount: 0,
      sourceTabId,
    };
    await persist(task);
    await log('info', '任务已创建', task.id, { sourceUrl: sourceProduct.sourceUrl });
    await advanceTaskLocked(task.id);
    return { ok: true, data: summarizeTask(task) };
  });
}

async function autoSelectSourceImages(task: PublishTask): Promise<PublishTask> {
  const sourceImages = [...new Set(task.sourceProduct.mainImages)].slice(0, TARGET_REVIEW_IMAGES);
  if (sourceImages.length === 0) {
    return failTask(task, { code: 'SOURCE_IMAGES_REQUIRED', message: '1688 商品没有可用的发布图片。' });
  }
  const createdAt = new Date().toISOString();
  const records: SelectedImageRecord[] = [];
  let failed = 0;
  for (const url of sourceImages) {
    const image = await downloadImage(url);
    if (!image) {
      failed++;
      continue;
    }
    records.push({
      id: crypto.randomUUID(),
      taskId: task.id,
      kind: 'source',
      sourceReviewId: `source-1688#${task.sourceProduct.mainImages.indexOf(url)}`,
      createdAt,
      url: image.url,
      width: image.width,
      height: image.height,
      blob: image.blob,
      contentHash: image.contentHash,
      pHash: image.pHash,
      order: records.length,
    });
  }
  if (records.length === 0) {
    return failTask(task, { code: 'SOURCE_IMAGE_DOWNLOAD_FAILED', message: '1688 商品主图全部下载失败，请重试。' });
  }
  const warnings = [...(task.warnings ?? [])];
  if (failed > 0) warnings.push(`有 ${failed} 张 1688 商品图下载失败，已自动跳过。`);
  const images = records.map(({
    blob: _blob, taskId: _taskId, createdAt: _createdAt,
    contentHash: _contentHash, pHash: _pHash, ...image
  }) => image);
  const selected = await transition(task, {
    type: 'SOURCE_IMAGES_SELECTED',
    images,
    reviewCount: task.reviewCount,
    warnings,
  }, records);
  return selected.task;
}

/** 对外入口：加锁后推进 */
export async function advanceTask(taskId: string): Promise<void> {
  await withOrchestratorLock(() => advanceTaskLocked(taskId));
}

async function advanceTaskLocked(taskId: string): Promise<void> {
  let task = await getTask(taskId);
  if (!task) return;
  if (!ACTIVE_STATUSES.includes(task.status)) return;

  for (let guard = 0; guard < 12; guard++) {
    switch (task.status) {
      case 'created':
      case 'collecting-1688': {
        const result = await transition(task, { type: 'SOURCE_COLLECTED' });
        task = result.task;
        continue;
      }
      case 'selecting-images': {
        task = await autoSelectSourceImages(task);
        continue;
      }
      case 'collecting-1688-reviews': {
        task = await drive1688ReviewCollection(task);
        return;
      }
      case 'searching-taobao': {
        task = await driveTaobaoSearch(task);
        return;
      }
      case 'collecting-reviews': {
        task = await driveReviewCollection(task);
        return;
      }
      case 'generating-copy': {
        task = await runGeneratingCopy(task);
        continue;
      }
      case 'calculating-price': {
        task = await runCalculatingPrice(task);
        continue;
      }
      case 'filling-xianyu': {
        if (!task.pricing || !meetsPriceFloor(task.generatedContent?.price, task.pricing)) {
          task = await persist({ ...task, status: 'generating-copy', currentStep: 'generating-copy', stepDeadline: undefined });
          continue;
        }
        task = await driveXianyuFill(task);
        return;
      }
      case 'waiting-confirmation': {
        if (task.automation?.autoPublish && !task.autoPublishRequested) {
          task = await driveAutoPublish(task);
        }
        return;
      }
      case 'saving-mapping': {
        task = await runSavingMapping(task);
        continue;
      }
      default:
        return;
    }
  }
  await log('warn', '编排循环达到保护上限，已停止自动推进', task.id);
}

async function drive1688ReviewCollection(task: PublishTask): Promise<PublishTask> {
  const settings = await getSettings();
  const offerId = task.sourceProduct.sourceId;
  const matches = (tab?: chrome.tabs.Tab) =>
    Boolean(tab?.url || tab?.pendingUrl) &&
    extract1688Id(tab?.url || tab?.pendingUrl || '') === offerId;
  let tab = task.sourceTabId === undefined
    ? undefined
    : await chrome.tabs.get(task.sourceTabId).catch(() => undefined);
  if (!matches(tab)) {
    const sourceTabs = await chrome.tabs.query({ url: 'https://detail.1688.com/offer/*' }).catch(() => []);
    tab = sourceTabs.find(matches);
  }
  return driveTab(
    task,
    task.sourceProduct.sourceUrl,
    Math.max(60, settings.timeouts.taobaoDetail + 30),
    `正在优先采集 1688 详情页用户评价图，已收集 ${task.selectedImages.length}/${TARGET_REVIEW_IMAGES} 张`,
    tab,
  );
}

async function driveTaobaoSearch(task: PublishTask): Promise<PublishTask> {
  const settings = await getSettings();
  if (task.taobaoNextPage) {
    const { tabId, page } = task.taobaoNextPage;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    const url = tab && safeParseUrl(tab.pendingUrl || tab.url || '');
    if (tab && url && isTaobaoImageResultsPage(url)) {
      return driveTab(task, TAOBAO_HOME_URL, settings.timeouts.taobaoSearch + 30,
        `当前页已查完，已尝试 ${task.taobaoReviewAttempts?.length ?? 0} 家，累计 ${task.selectedImages.length} 张，正在查第 ${page} 页`, tab);
    }
    // 原图搜页已关闭或被用于其他网站，不操作该标签页。
    task = { ...task, taobaoNextPage: undefined };
    if (task.taobaoReviewAttempts?.length || task.tmallFallback?.length) return searchMoreOrFinish(task);
  }
  const label = task.taobaoReviewAttempts?.length
    ? `已尝试 ${task.taobaoReviewAttempts.length} 家，累计 ${task.selectedImages.length} 张，正在更换主图搜索更多商家`
    : task.tmallFallback?.length ? '暂时只找到天猫同款，换一张主图继续找淘宝店'
      : task.selectedImages.length
        ? `1688 评价图已有 ${task.selectedImages.length} 张，正在打开淘宝图搜补足剩余 ${TARGET_REVIEW_IMAGES - task.selectedImages.length} 张`
        : '正在打开淘宝图片搜索';
  return driveTab(task, TAOBAO_HOME_URL, settings.timeouts.taobaoSearch + 30, label);
}

const TAOBAO_SEARCH_LABELS: Record<TaobaoSearchProgress, string> = {
  'preparing-image': '正在下载并转换 1688 商品主图',
  'waiting-results': '已向淘宝图搜上传主图，等待处理',
  'search-confirmed': '已点击淘宝图搜的「搜索」，等待结果',
  'trying-next-image': '淘宝提示上传失败，正在尝试下一张主图',
  'ranking-results': '正在核对当前页同款，优先找销量高的淘宝店',
};

export async function updateTaobaoSearchProgress(
  message: Extract<RuntimeMessage, { type: 'TAOBAO_SEARCH_PROGRESS' }>, senderTabId?: number,
): Promise<ApiResponse> {
  const label = TAOBAO_SEARCH_LABELS[message.progress];
  if (senderTabId === undefined || typeof label !== 'string') return { ok: true };
  return withOrchestratorLock(async () => {
    const task = await getTask(message.taskId);
    if (task?.status !== 'searching-taobao' || task.activeTabId !== senderTabId) return { ok: true };
    const index = message.imageIndex;
    const image = typeof index === 'number' && Number.isInteger(index) ? task.sourceProduct.mainImages[index] : undefined;
    const taobaoSearchImageUrl = image ?? task.taobaoSearchImageUrl;
    if (task.currentStepLabel !== label || task.taobaoSearchImageUrl !== taobaoSearchImageUrl) {
      await persist({ ...task, taobaoSearchImageUrl, currentStepLabel: label });
    }
    return { ok: true };
  });
}

async function driveReviewCollection(task: PublishTask): Promise<PublishTask> {
  const settings = await getSettings();
  const url = task.taobaoMatch?.url;
  if (!url || !isTaobaoDetailUrl(url)) {
    return failTask(task, { code: ERRORS.TAOBAO_SEARCH_FAILED, message: '缺少有效的淘宝商品链接' });
  }
  const match = task.taobaoMatch;
  const merchant = (match?.isTmall ? '天猫备选 · ' : '') + (match?.shopName || match?.title || '淘宝商品');
  const index = (task.taobaoReviewAttempts?.length ?? 0) + 1;
  const page = match?.resultPage ? `图搜第 ${match.resultPage} 页，` : '';
  const sales = match?.salesCount !== undefined ? `，页面销量 ${match.salesCount}` : '';
  const visual = match?.visualScore !== undefined ? `，图片相似度 ${(match.visualScore * 100).toFixed(0)}%` : '';
  return driveTab(task, url, settings.timeouts.taobaoDetail + 30,
    `${page}正在采集第 ${index} 家的评价图（${merchant}${sales}${visual}），已收集 ${task.selectedImages.length}/${TARGET_REVIEW_IMAGES} 张`);
}

export async function complete1688ReviewCollection(
  task: PublishTask,
  images?: SelectedImageRecord[],
  warning?: string,
): Promise<PublishTask> {
  const enough = task.selectedImages.length >= TARGET_REVIEW_IMAGES;
  const warnings = [...new Set([
    ...(task.warnings ?? []),
    ...(warning ? [warning] : []),
  ])];
  const result = await transition(task, {
    type: 'SOURCE_REVIEWS_COLLECTED',
    images: task.selectedImages,
    reviewCount: task.reviewCount,
    warnings,
    enough,
  }, images);
  if (result.changed) await advanceTaskLocked(task.id);
  return result.task;
}

/** 在编排锁内记录每家结果，包括最后补齐目标的商家。 */
export async function completeReviewAttempt(task: PublishTask, reason: string, code?: string, images?: SelectedImageRecord[]): Promise<PublishTask> {
  const current = task.taobaoMatch;
  if (!current) return failTask(task, { code: ERRORS.TAOBAO_SEARCH_FAILED, message: reason });
  const candidates = task.taobaoCandidates?.length ? task.taobaoCandidates : [current];
  const itemId = (url: string) => extractTaobaoItemId(url) ?? url;
  const attempts = [...(task.taobaoReviewAttempts ?? []).filter((entry) => itemId(entry.url) !== itemId(current.url)), {
    url: current.url,
    label: (current.isTmall ? '天猫备选 · ' : '') + (current.shopName || current.title || `淘宝商品 ${extractTaobaoItemId(current.url) ?? ''}`),
    salesCount: current.salesCount,
    resultPage: current.resultPage,
    visualScore: current.visualScore,
    reason,
    code,
  }];
  const attempted = new Set(attempts.map((entry) => itemId(entry.url)));
  const next = candidates.find((candidate) => !attempted.has(itemId(candidate.url)));
  const updated = { ...task, taobaoCandidates: candidates, taobaoReviewAttempts: attempts };
  const accessBlocked = code === ERRORS.TAOBAO_LOGIN_REQUIRED || code === ERRORS.TAOBAO_CAPTCHA;
  if (updated.selectedImages.length >= TARGET_REVIEW_IMAGES || accessBlocked || attempts.length >= MAX_TAOBAO_MERCHANTS) {
    return finishReviewCollection(updated, images);
  }
  if (!next) return searchMoreOrFinish(updated, images);
  const saved = await persist({ ...updated, taobaoMatch: next, activeTabId: undefined, stepDeadline: undefined,
    currentStepLabel: '正在切换到下一家商户' }, images);
  return driveReviewCollection(saved);
}

async function searchMoreOrFinish(task: PublishTask, images?: SelectedImageRecord[]): Promise<PublishTask> {
  const gallery = task.sourceProduct.mainImages;
  const last = Math.max(task.searchStartIndex ?? 0, gallery.indexOf(task.taobaoSearchImageUrl ?? ''));
  const nextPage = task.taobaoNextPage;
  const startIndex = nextPage ? last : gallery.findIndex((url, i) => i > last && i < MAX_SEARCH_IMAGES && gallery.indexOf(url) === i);
  if (startIndex < 0 && !task.taobaoReviewAttempts?.length && task.tmallFallback?.length) {
    const candidates = task.tmallFallback;
    const result = await transition(task, { type: 'TAOBAO_MATCHED', candidates, match: candidates[0]! });
    if (result.changed) {
      if (result.task.status === 'generating-copy') await closeTaskTaobaoTabs(task);
      await advanceTaskLocked(task.id);
    }
    return result.task;
  }
  if (startIndex < 0 || task.taobaoMatch?.isTmall || (task.taobaoReviewAttempts?.length ?? 0) >= MAX_TAOBAO_MERCHANTS ||
      (task.taobaoMatch?.matchType === 'manual' && task.selectedImages.length >= REVIEW_IMAGE_WARNING_THRESHOLD)) {
    return finishReviewCollection(task, images);
  }
  const result = await transition(task, { type: 'SEARCH_MORE', startIndex, nextPage }, images);
  return result.changed ? driveTaobaoSearch(result.task) : result.task;
}

async function closeTaskTaobaoTabs(task: PublishTask): Promise<void> {
  const tabIds = (task.taobaoTabIds ?? []).filter(
    (tabId) => tabId !== task.sourceTabId,
  );
  if (tabIds.length === 0) return;
  await Promise.all(tabIds.map((tabId) => chrome.tabs.remove(tabId).catch(() => undefined)));
  await log('info', `已关闭本任务打开的 ${tabIds.length} 个淘宝/天猫页签`, task.id);
}

async function finishReviewCollection(task: PublishTask, images?: SelectedImageRecord[]): Promise<PublishTask> {
  const attempts = task.taobaoReviewAttempts ?? [];
  const firstMerchant = task.taobaoCandidates?.find(({ url }) => url === task.selectedImages[0]?.taobaoUrl) ??
    task.taobaoCandidates?.find(({ url }) => attempts.some((attempt) => attempt.url === url && !attempt.code));
  const warnings = [...(task.warnings ?? [])];
  const count = task.selectedImages.length;
  if (count < REVIEW_IMAGE_WARNING_THRESHOLD) {
    const action = count ? '将使用现有图片继续铺货，发布前可补图。' : '将继续填写文案和价格，请在闲鱼发布前手动补图。';
    warnings.push(`评价图不足 ${REVIEW_IMAGE_WARNING_THRESHOLD} 张。已尝试 ${attempts.length} 家，去重后可用 ${count} 张。${action}`);
  } else if (count < TARGET_REVIEW_IMAGES) {
    warnings.push(`已收集 ${count} 张去重后的可用评价图，本次以现有图片继续。`);
  }
  const result = await transition({ ...task, taobaoMatch: firstMerchant }, {
    type: 'REVIEWS_COLLECTED',
    images: task.selectedImages,
    reviewCount: task.reviewCount,
    warnings,
    taobaoProductTitle: firstMerchant?.title || task.taobaoProductTitle,
  }, images);
  if (result.changed) {
    await closeTaskTaobaoTabs(task);
    await advanceTaskLocked(task.id);
  }
  return result.task;
}

async function driveXianyuFill(task: PublishTask): Promise<PublishTask> {
  if (task.selectedImages.length === 0 || task.selectedImages.length > TARGET_REVIEW_IMAGES) {
    return failTask(task, {
      code: ERRORS.IMAGES_INSUFFICIENT,
      message: task.selectedImages.length === 0
        ? '没有可上传的商品图片，请重新选择图片。'
        : `待上传图片超过 ${TARGET_REVIEW_IMAGES} 张，请重新选择。`,
    });
  }
  const settings = await getSettings();
  let mappingId = task.mappingId;
  try {
    const mapping = await ensurePendingMapping(task);
    mappingId = mapping.id;
  } catch (err) {
    await log('error', '创建待发布映射失败', task.id, String(err));
  }
  const withMapping: PublishTask = { ...task, mappingId };
  await persist(withMapping);
  const savedTab = await getPublishTab(withMapping.activeTabId);
  // 重新加载扩展后，已有发布页的旧脚本可能失去连接。只在原任务的发布页补挂脚本，不刷新草稿。
  if (savedTab?.id !== undefined && savedTab.status === 'complete' && task.retryCount > 0 &&
      !(await sendTabMessage(savedTab.id, { type: 'PING' })).ok) {
    const files = chrome.runtime.getManifest().content_scripts?.find((entry) =>
      entry.matches?.includes('https://*.goofish.com/*'))?.js;
    if (files?.length) {
      await chrome.scripting.executeScript({ target: { tabId: savedTab.id }, files })
        .catch(() => log('warn', '原闲鱼发布页脚本未能恢复，等待页面就绪', task.id));
    }
  }
  return driveTab(withMapping, XIANYU_PUBLISH_URL, settings.timeouts.xianyuFill + 30,
    '正在等待闲鱼发布表单就绪并填写，登录提示短暂出现时会自动等待', savedTab);
}

async function getPublishTab(tabId?: number): Promise<chrome.tabs.Tab | undefined> {
  if (tabId === undefined) return;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const url = tab?.pendingUrl || tab?.url;
  return url && isXianyuPublishUrl(url) ? tab : undefined;
}

function isTaskTaobaoTabUrl(raw: string): boolean {
  const url = safeParseUrl(raw);
  return Boolean(url && /(?:^|\.)(?:taobao|tmall)\.com$/iu.test(url.hostname));
}

async function driveTab(
  task: PublishTask, url: string, timeoutSeconds: number, label: string, savedTab?: chrome.tabs.Tab,
): Promise<PublishTask> {
  let opened = false;
  try {
    const tab = savedTab ?? await chrome.tabs.create({ url, active: true });
    opened = true;
    const taobaoTabIds = tab.id !== undefined && isTaskTaobaoTabUrl(tab.url || tab.pendingUrl || url)
      ? [...new Set([...(task.taobaoTabIds ?? []), tab.id])]
      : task.taobaoTabIds;
    const updated: PublishTask = {
      ...task,
      activeTabId: tab.id,
      taobaoTabIds,
      stepDeadline: Date.now() + Math.max(30, timeoutSeconds) * 1000 + 15000,
      currentStepLabel: label,
    };
    const saved = await persist(updated);
    await log('info', `已打开标签页 ${url}`, saved.id, { tabId: tab.id });
    if (tab.id !== undefined) void deliverExecuteStep(tab.id, saved);
    return saved;
  } catch (err) {
    const message = `打开目标页面失败：${err instanceof Error ? err.message : String(err)}`;
    if (!opened && task.status === 'collecting-reviews') return completeReviewAttempt(task, message);
    if (!opened && task.status === 'collecting-1688-reviews') {
      return complete1688ReviewCollection(task, undefined, `${message}，已转为淘宝买家秀补图。`);
    }
    return failTask(task, {
      code: ERRORS.PAGE_DOM_MISMATCH,
      message,
    });
  }
}

async function deliverExecuteStep(tabId: number, task: PublishTask): Promise<void> {
  for (let attempt = 0; attempt < 15; attempt++) {
    if (await sendExecuteStep(tabId, task)) return;
    await delay(1000);
  }
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.status !== 'complete') return;
  await withOrchestratorLock(async () => {
    const current = await getTask(task.id);
    if (!current || current.status !== task.status || current.activeTabId !== tabId) return;
    if (await sendExecuteStep(tabId, current)) return;
    const url = tab.url && safeParseUrl(tab.url);
    const loginRedirect = url && ['login.taobao.com', 'login.tmall.com'].includes(url.hostname);
    const captchaRedirect = url && /(?:_____tmd_____|captcha|punish)/i.test(url.pathname);
    if (current.status === 'collecting-1688-reviews') {
      await complete1688ReviewCollection(
        current,
        undefined,
        loginRedirect
          ? '1688 登录已失效，已跳过 1688 评价图并继续淘宝补图。'
          : captchaRedirect
            ? '1688 页面要求验证，已跳过 1688 评价图并继续淘宝补图。'
            : '未能读取 1688 用户评价，已继续用淘宝买家秀补图。',
      );
      return;
    }
    if (current.status === 'collecting-reviews' && !loginRedirect && !captchaRedirect) {
      await completeReviewAttempt(current, '商品详情页无法读取，未能采集评价。');
      return;
    }
    await failTask(current, {
      code: loginRedirect ? ERRORS.TAOBAO_LOGIN_REQUIRED : captchaRedirect ? ERRORS.TAOBAO_CAPTCHA : 'PAGE_SCRIPT_UNAVAILABLE',
      message: loginRedirect ? '任务页面跳转到了淘宝登录页。完成登录后，请重试当前步骤。'
        : captchaRedirect ? '淘宝页面要求完成验证，请人工处理后重试当前步骤。'
        : '页面已打开，但插件未能接管。请在扩展管理页检查站点访问权限，然后重试当前步骤。',
      detail: tab.url ? sanitizeUrlForLog(tab.url) : undefined,
    });
  });
}

export async function sendExecuteStep(tabId: number, task: PublishTask): Promise<boolean> {
  const ping = await sendTabMessage<{ site: string }>(tabId, { type: 'PING' });
  if (!ping.ok || ping.data?.site !== SITE_BY_STATUS[task.status]) return false;
  const current = await getTask(task.id);
  if (!current || current.status !== task.status || current.activeTabId !== tabId) return false;
  const result = await sendTabMessage(tabId, { type: 'EXECUTE_STEP', taskId: current.id, step: current.status, task: current });
  return result.ok;
}

async function runGeneratingCopy(task: PublishTask): Promise<PublishTask> {
  const settings = await getSettings();
  const comparables = Object.values(task.verifiedTaobaoPrices ?? {});
  const plan = planListingPrice(task.sourceProduct, task.listingCosts, settings, comparables);
  if (plan.error) return failTask(task, plan.error);
  const { pricing } = plan;
  const updated = await persist({ ...task, pricing, currentStepLabel: '正在生成闲鱼发布文案' });

  const result = await generateCopy(
    {
      source: task.sourceProduct,
      listingFacts: task.listingFacts,
      pricing,
    },
    settings,
  );

  const warnings = (updated.warnings ?? []).filter((warning) => !/^(?:AI (?:增强未启用|调用失败|输出不合法)|未配置模型 API Key|模型(?:调用失败|输出)|利润要求的最低标价)/.test(warning));
  if (pricing.unitCostEstimated) {
    warnings.push(`未能从 1688 确认采购价，已按 ¥${pricing.unitCost.toFixed(2)} 保守估算。`);
  }
  if (pricing.shippingEstimated) {
    warnings.push(`未能从 1688 确认运费，已按 ¥${pricing.shippingCost.toFixed(2)} 估算。`);
  }
  if (pricing.comparablePrices.length && pricing.comparablePrices.every((price) => price < pricing.minimumPrice)) {
    warnings.push('利润要求的最低标价高于本次采到的所有淘宝同款展示价。');
  }
  if (result.warning) {
    warnings.push(result.warning);
    await log('warn', result.warning, task.id);
  }

  const transitioned = await transition({ ...updated, warnings }, {
    type: 'COPY_GENERATED',
    content: result.content,
    usedFallback: result.usedFallback,
  });
  return transitioned.task;
}

async function runCalculatingPrice(task: PublishTask): Promise<PublishTask> {
  const settings = await getSettings();
  let current = task;
  const comparables = Object.values(current.verifiedTaobaoPrices ?? {});
  let pricing = current.pricing;
  if (!pricing || !current.generatedContent || !meetsPriceFloor(current.generatedContent.price, pricing)) {
    const plan = planListingPrice(current.sourceProduct, current.listingCosts, settings, comparables);
    if (plan.error) return failTask(current, plan.error);
    pricing = plan.pricing;
  }
  let tab = await getPublishTab(current.activeTabId);
  try {
    tab ??= await chrome.tabs.create({ url: XIANYU_PUBLISH_URL, active: true });
  } catch {
    return failTask(current, { code: ERRORS.XIANYU_FORM_NOT_READY, message: '无法打开闲鱼发布页，请重试。' });
  }
  const finalPrice = current.generatedContent &&
    meetsPriceFloor(current.generatedContent.price, pricing)
    ? current.generatedContent.price
    : pricing.suggestedPrice;
  const content = current.generatedContent
    ? { ...current.generatedContent, price: finalPrice }
    : current.generatedContent;
  current = await persist({
    ...current,
    pricing,
    generatedContent: content,
    activeTabId: tab.id,
    currentStepLabel: '售价已计算，正在准备填写闲鱼发布页',
  });
  const result = await transition(current, { type: 'PRICE_CALCULATED', pricing });
  return result.task;
}

async function runSavingMapping(task: PublishTask): Promise<PublishTask> {
  const listing = task.xianyuListing;
  let mappingId = task.mappingId;
  try {
    if (listing?.itemId || listing?.url) {
      const result = await publishMapping({
        taskId: task.id,
        mappingId,
        xianyuItemId: listing.itemId,
        xianyuUrl: listing.url,
        method: listing.captureMethod === 'manual' ? 'manual' : 'automatic',
      });
      mappingId = result.mapping.id;
    } else {
      const pending = await keepPendingMapping(task.id);
      if (pending) mappingId = pending.id;
    }
  } catch (err) {
    return failTask(task, {
      code: ERRORS.MAPPING_WRITE_FAILED,
      message: `写入货源映射失败：${err instanceof Error ? err.message : String(err)}`,
    });
  }
  const withMapping: PublishTask = { ...task, mappingId };
  const transitioned = await transition(withMapping, { type: 'MAPPING_SAVED', mappingId });
  return transitioned.task;
}

async function driveAutoPublish(task: PublishTask): Promise<PublishTask> {
  if (task.activeTabId === undefined) {
    return failTask(task, {
      code: ERRORS.XIANYU_FORM_NOT_READY,
      message: '自动发布缺少当前闲鱼发布页，请重试填写步骤。',
    });
  }
  const response = await sendTabMessage<{ clicked: true }>(task.activeTabId, {
    type: 'AUTO_PUBLISH_TASK',
    taskId: task.id,
  });
  if (!response.ok) {
    const current = await getTask(task.id);
    if (current?.status === 'waiting-confirmation' && current.autoPublishRequested) return current;
    return failTask(task, {
      code: response.error.code || 'XIANYU_AUTO_PUBLISH_FAILED',
      message: response.error.message || '自动发布失败，请检查闲鱼页面后重试。',
      detail: response.error.detail,
    });
  }
  return persist({
    ...task,
    autoPublishRequested: true,
    currentStepLabel: '自动发布已点击，正在等待闲鱼返回商品链接',
  });
}

export async function markAutoPublishClicked(taskId: string): Promise<ApiResponse> {
  const task = await getTask(taskId);
  if (!task || task.status !== 'waiting-confirmation' || task.automation?.autoPublish !== true) {
    return {
      ok: false,
      error: { code: 'AUTO_PUBLISH_NOT_ALLOWED', message: '当前任务未开启自动发布或不在等待确认阶段。', retryable: false },
    };
  }
  const saved = await persist({
    ...task,
    autoPublishRequested: true,
    currentStepLabel: '自动发布已点击，正在等待闲鱼返回商品链接',
  });
  return { ok: true, data: summarizeTask(saved) };
}

export async function failTask(
  task: PublishTask,
  error: { code: string; message: string; detail?: string; selectorsTried?: Record<string, number> },
  images?: SelectedImageRecord[],
): Promise<PublishTask> {
  // 补搜失败不丢弃已采集的评价图，也不在登录或验证页面继续发起搜索。
  if (task.status === 'searching-taobao' && task.taobaoReviewAttempts?.length && error.code !== 'TAB_CLOSED') {
    return finishReviewCollection({ ...task, warnings: [...(task.warnings ?? []), '补充图搜已停止。' + error.message] }, images);
  }
  const result = await transition(task, {
    type: 'FAIL',
    error: { ...buildTaskError(error.code, error.message, task.status, error.detail), selectorsTried: error.selectorsTried },
  }, images);
  if (result.changed) {
    await log('error', `任务失败：${error.message}`, task.id, {
      code: error.code,
      step: task.status,
      detail: error.detail,
      selectorsTried: error.selectorsTried,
    });
  }
  return result.task;
}

export async function handleStepResult(
  message: Extract<RuntimeMessage, { type: 'STEP_RESULT' }>,
  senderTabId?: number,
): Promise<ApiResponse> {
  return withOrchestratorLock(async () => {
    const task = await getTask(message.taskId);
    if (!task) {
      return { ok: false, error: { code: ERRORS.TASK_NOT_FOUND, message: '任务不存在', retryable: false } };
    }
    if (task.status !== message.step) {
      await log('debug', '忽略过期的步骤结果（幂等处理）', task.id, {
        taskStatus: task.status,
        step: message.step,
      });
      return { ok: true, data: { ignored: true } };
    }
    if (TAB_STEP_STATUSES.includes(task.status) && (senderTabId === undefined || senderTabId !== task.activeTabId)) {
      return {
        ok: false,
        error: { code: 'TAB_MISMATCH', message: '步骤结果来自非当前任务标签页，已忽略', retryable: false },
      };
    }

    switch (message.step) {
      case 'collecting-1688-reviews': {
        const data = message.data as CollectedReviews | null;
        const reviews = sanitizeReviews(data?.reviews);
        const settings = await getSettings();
        let pipeline: Awaited<ReturnType<typeof collectAndSelectImages>>;
        try {
          pipeline = await collectAndSelectImages(
            task,
            task.sourceProduct.sourceUrl,
            reviews,
            settings,
            undefined,
            '1688',
          );
        } catch (err) {
          await log('warn', '1688 用户评价图处理失败，将使用淘宝买家秀补图', task.id, String(err));
          const next = await complete1688ReviewCollection(
            task,
            undefined,
            '1688 用户评价图处理失败，将使用淘宝买家秀补图。',
          );
          return { ok: true, data: { failed: next.status === 'failed' } };
        }
        const updated: PublishTask = {
          ...task,
          selectedImages: pipeline.records.map(({
            blob: _blob, taskId: _taskId, createdAt: _createdAt,
            contentHash: _contentHash, pHash: _pHash, ...image
          }) => image),
          reviewCount: (task.reviewCount ?? 0) + pipeline.reviewCount,
        };
        const reason = pipeline.found > 0
          ? `1688 发现 ${pipeline.found} 张用户评价图，下载失败 ${pipeline.failed} 张，筛选去重后新增 ${pipeline.added} 张。`
          : reviews.length
            ? `1688 读取到 ${reviews.length} 条评价，未找到可用用户评价图。`
            : data?.reviewAreaFound
              ? '1688 已打开评价区，但未读取到用户评价。'
              : '1688 未找到可读取的用户评价区。';
        await log('info', reason, task.id, { selected: updated.selectedImages.length });
        const next = await complete1688ReviewCollection(updated, pipeline.records);
        return { ok: true, data: { failed: next.status === 'failed' } };
      }
      case 'searching-taobao': {
        const data = message.data as Partial<StepResultPayloadMap['searching-taobao'] & TaobaoMatch> | null;
        const page = task.taobaoNextPage?.page ?? 1;
        const ids = Array.isArray(data?.nextPageSeenIds) ? data.nextPageSeenIds.filter((id) => typeof id === 'string') : [];
        const nextPage = senderTabId !== undefined && page < MAX_TAOBAO_RESULT_PAGES && ids.length
          ? { tabId: senderTabId, page: page + 1, seenIds: [...new Set([...(task.taobaoNextPage?.seenIds ?? []), ...ids])] }
          : undefined;
        const raw = Array.isArray(data?.candidates) ? data.candidates : data?.url ? [data] : [];
        const settings = await getSettings();
        const normalizedRaw: TaobaoMatch[] = raw.flatMap((item) => {
          if (typeof item?.url !== 'string' || !isTaobaoDetailUrl(item.url)) return [];
          return [{
            url: item.url,
            imageUrl: typeof item.imageUrl === 'string' && /^(https?:)?\/\//i.test(item.imageUrl)
              ? item.imageUrl
              : undefined,
            isTmall: item.isTmall === true || isTmallItemUrl(item.url),
            title: typeof item.title === 'string' ? item.title.trim().slice(0, 120) : '',
            shopName: typeof item.shopName === 'string' ? item.shopName.trim().slice(0, 80) : undefined,
            shopKey: typeof item.shopKey === 'string' ? item.shopKey.trim().slice(0, 100) : undefined,
            brand: typeof item.brand === 'string' ? item.brand.trim().slice(0, 60) : undefined,
            salesCount: typeof item.salesCount === 'number' && Number.isSafeInteger(item.salesCount) && item.salesCount >= 0
              ? item.salesCount
              : undefined,
            listingPrice: isValidCost(item.listingPrice) && item.listingPrice > 0 ? item.listingPrice : undefined,
            matchType: 'product-matched' as const,
          }];
        });
        const matcher = createProductMatcher(task.sourceProduct);
        const textMatchedRaw = normalizedRaw.filter((item) => !matcher(item).reason);
        const visualRanking = await rankTaobaoCandidatesVisually(
          task.sourceProduct,
          textMatchedRaw,
          settings,
          undefined,
          (message, detail) => void log('info', message, task.id, detail),
        );
        if (visualRanking.warning) {
          await log('warn', visualRanking.warning, task.id);
        }
        if (visualRanking.visionRejectedAll ||
            (visualRanking.compared > 0 && (visualRanking.candidates[0]?.visualScore ?? 0) < 0.27)) {
          const message = visualRanking.visionRejectedAll
            ? '图搜候选未通过视觉复核，无法确认是同一款商品。请手动选择准确的淘宝同款链接。'
            : '图搜候选与货源图片的本地结构相似度过低，无法可靠确认同款。请手动选择准确的淘宝同款链接。';
          await failTask(task, { code: ERRORS.TAOBAO_PRODUCT_MISMATCH, message });
          return { ok: false, error: { code: ERRORS.TAOBAO_PRODUCT_MISMATCH, message, retryable: true } };
        }
        const previous = task.taobaoReviewAttempts?.length ? task.taobaoCandidates ?? [] : [];
        const candidates: TaobaoMatch[] = [...previous];
        const backup = [...(task.tmallFallback ?? [])];
        const seenItems = new Set(previous.map(({ url }) => extractTaobaoItemId(url) ?? url));
        for (const item of visualRanking.candidates) {
          if (candidates.length >= MAX_TAOBAO_MERCHANTS) break;
          if (typeof item?.url !== 'string' || !isTaobaoDetailUrl(item.url)) continue;
          const id = extractTaobaoItemId(item.url) ?? item.url;
          if (seenItems.has(id)) continue;
          const isTmall = item.isTmall === true || isTmallItemUrl(item.url);
          if (isTmall && previous.length) continue;
          const match: TaobaoMatch = {
            url: item.url,
            imageUrl: item.imageUrl,
            isTmall,
            title: typeof item.title === 'string' ? item.title.trim().slice(0, 120) : '',
            shopName: typeof item.shopName === 'string' ? item.shopName.trim().slice(0, 80) : undefined,
            shopKey: typeof item.shopKey === 'string' ? item.shopKey.trim().slice(0, 100) : undefined,
            brand: typeof item.brand === 'string' ? item.brand.trim().slice(0, 60) : undefined,
            salesCount: typeof item.salesCount === 'number' && Number.isSafeInteger(item.salesCount) && item.salesCount >= 0 ? item.salesCount : undefined,
            listingPrice: isValidCost(item.listingPrice) && item.listingPrice > 0 ? item.listingPrice : undefined,
            rank: candidates.length + 1,
            resultPage: page,
            visualScore: typeof item.visualScore === 'number' ? item.visualScore : undefined,
            visualMethod: item.visualMethod,
            visualConfidence: item.visualConfidence,
            visualReason: item.visualReason,
            matchType: 'product-matched',
          };
          if (matcher(match).reason) continue;
          const name = match.shopName?.replace(/\s+/gu, '').toLowerCase();
          const pool = isTmall ? backup : candidates;
          if (pool.some((prior) => prior.shopKey && match.shopKey ? prior.shopKey === match.shopKey :
            name && prior.shopName?.replace(/\s+/gu, '').toLowerCase() === name)) continue;
          if (isTmall) {
            if (!backup.some(prior => extractTaobaoItemId(prior.url) === id)) backup.push(match);
            continue;
          }
          seenItems.add(id);
          candidates.push(match);
        }
        const match = candidates[previous.length];
        if (!match) {
          if (nextPage || task.taobaoReviewAttempts?.length || backup.length) {
            const tmallFallback = backup.sort((a, b) =>
              (b.visualScore ?? -1) - (a.visualScore ?? -1) ||
              (b.salesCount ?? -1) - (a.salesCount ?? -1))
              .slice(0, MAX_TAOBAO_MERCHANTS).map((item, i) => ({ ...item, rank: i + 1 }));
            await searchMoreOrFinish({ ...task, taobaoNextPage: nextPage, tmallFallback });
            return { ok: true };
          }
          const observed = data?.resultCount;
          const count = Math.max(raw.length, typeof observed === 'number' && Number.isSafeInteger(observed) ? observed : 0);
          const code = count > 0 ? ERRORS.TAOBAO_PRODUCT_MISMATCH : ERRORS.TAOBAO_SEARCH_FAILED;
          const message = count > 0 ? `图搜返回 ${count} 个商品，但都未能核对为同款。请核对品牌、品类和关键规格后手动选择。`
            : '淘宝图搜没有返回可尝试的商品链接。';
          await failTask(task, { code, message });
          return { ok: false, error: { code, message, retryable: true } };
        }
        const result = await transition(task, {
          type: 'TAOBAO_MATCHED',
          match,
          candidates,
          nextPage,
        });
        if (result.changed) {
          if (result.task.status === 'generating-copy') await closeTaskTaobaoTabs(task);
          await advanceTaskLocked(result.task.id);
        }
        return { ok: true, data: { advanced: result.changed } };
      }
      case 'collecting-reviews': {
        const data = message.data as CollectedReviews | null;
        if (task.taobaoMatch?.matchType !== 'manual') {
          const result = createProductMatcher(task.sourceProduct)({
            title: data?.productTitle || task.taobaoMatch?.title || '',
            brand: data?.productBrand || task.taobaoMatch?.brand,
            shopName: task.taobaoMatch?.shopName,
          });
          if (result.reason) {
            const next = await completeReviewAttempt(task, result.reason, ERRORS.TAOBAO_PRODUCT_MISMATCH);
            return { ok: true, data: { failed: next.status === 'failed' } };
          }
        }
        if (!task.taobaoMatch) return { ok: false, error: { code: ERRORS.UNEXPECTED_STEP_RESULT, message: '缺少当前淘宝商品' } };
        const reviews = sanitizeReviews(data?.reviews);
        const settings = await getSettings();
        let pipeline: Awaited<ReturnType<typeof collectAndSelectImages>>;
        try {
          pipeline = await collectAndSelectImages(task, task.taobaoMatch.url, reviews, settings);
        } catch (err) {
          const code = ERRORS.IMAGE_DOWNLOAD_FAILED;
          await log('warn', '当前商家评价图处理失败', task.id, String(err));
          await completeReviewAttempt(task, '当前商家评价图处理失败，已跳过。', code);
          return { ok: true };
        }
        const updated: PublishTask = { ...task,
          selectedImages: pipeline.records.map(({ blob: _blob, taskId: _taskId, createdAt: _createdAt,
            contentHash: _contentHash, pHash: _pHash, ...image }) => image),
          reviewCount: (task.reviewCount ?? 0) + pipeline.reviewCount,
          taobaoProductTitle: data?.productTitle || task.taobaoProductTitle,
          verifiedTaobaoPrices: task.taobaoMatch.listingPrice ?
            { ...task.verifiedTaobaoPrices, [task.taobaoMatch.url]: task.taobaoMatch.listingPrice } : task.verifiedTaobaoPrices,
        };
        const reason = pipeline.found > 0
          ? `发现 ${pipeline.found} 张评价图，下载失败 ${pipeline.failed} 张，筛选去重后新增 ${pipeline.added} 张，累计 ${updated.selectedImages.length} 张。`
          : reviews.length ? `读取到 ${reviews.length} 条评价，未找到用户评价图。`
            : data?.reviewAreaFound ? '已打开评价区，但未读取到用户评价。' : '未找到可读取的用户评价区。';
        const next = await completeReviewAttempt(updated, reason, undefined, pipeline.records);
        return { ok: true, data: { failed: next.status === 'failed' } };
      }
      case 'filling-xianyu': {
        const data = message.data as Partial<StepResultPayloadMap['filling-xianyu']> | null;
        const filled = data?.filled;
        if (!filled?.title || !filled.description || !filled.price || !task.pricing ||
            filled.listingPrice !== task.generatedContent?.price || !meetsPriceFloor(filled.listingPrice, task.pricing) ||
            !Number.isInteger(filled.images) || filled.images < task.selectedImages.length) {
          await failTask(task, { code: ERRORS.XIANYU_FORM_NOT_READY, message: '发布表单未完成，检查文字、价格和图片后重试。' });
          return { ok: false, error: { code: ERRORS.XIANYU_FORM_NOT_READY, message: '发布表单未完成' } };
        }
        const result = await transition(task, { type: 'FORM_FILLED' });
        return { ok: true, data: { advanced: result.changed } };
      }
      default:
        return {
          ok: false,
          error: { code: ERRORS.UNEXPECTED_STEP_RESULT, message: `不支持的步骤 ${message.step}`, retryable: false },
        };
    }
  });
}

function sanitizeReviews(input: unknown): ReviewSample[] {
  if (!Array.isArray(input)) return [];
  const reviews: ReviewSample[] = [];
  for (let index = 0; index < input.length && reviews.length < 60; index++) {
    const raw = input[index] as Partial<ReviewSample> | null;
    if (!raw || typeof raw !== 'object') continue;
    const text = typeof raw.text === 'string' ? raw.text.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    const images = Array.isArray(raw.images)
      ? raw.images
          .filter((url): url is string => typeof url === 'string' && /^(https?:)?\/\//i.test(url))
          .slice(0, 6)
      : [];
    if (!text && images.length === 0) continue;
    reviews.push({
      reviewId: typeof raw.reviewId === 'string' ? raw.reviewId : `review-${reviews.length}`,
      text,
      images,
      index: reviews.length,
    });
  }
  return reviews;
}

export async function handleStepError(
  message: Extract<RuntimeMessage, { type: 'STEP_ERROR' }>,
  senderTabId?: number,
): Promise<ApiResponse> {
  return withOrchestratorLock(async () => {
    const task = await getTask(message.taskId);
    if (!task) {
      return { ok: false, error: { code: ERRORS.TASK_NOT_FOUND, message: '任务不存在', retryable: false } };
    }
    if (task.status !== message.step) {
      return { ok: true, data: { ignored: true } };
    }
    if (TAB_STEP_STATUSES.includes(task.status) && (senderTabId === undefined || senderTabId !== task.activeTabId)) {
      return { ok: false, error: { code: 'TAB_MISMATCH', message: '错误来自非当前标签页', retryable: false } };
    }
    if (task.status === 'collecting-1688-reviews') {
      const next = await complete1688ReviewCollection(
        task,
        undefined,
        `${message.error.message || '无法读取 1688 用户评价'}，已继续用淘宝买家秀补图。`,
      );
      return { ok: true, data: { failed: next.status === 'failed' } };
    }
    const accessBlocked = message.error.code === ERRORS.TAOBAO_CAPTCHA || message.error.code === ERRORS.TAOBAO_LOGIN_REQUIRED;
    if (task.status === 'searching-taobao' && task.tmallFallback?.length &&
        (message.error.code === ERRORS.TAOBAO_NO_RESULTS || message.error.code === ERRORS.TAOBAO_IMAGE_UPLOAD_UNAVAILABLE)) {
      await searchMoreOrFinish({ ...task, taobaoNextPage: undefined });
      return { ok: true };
    }
    if (task.status === 'collecting-reviews' && (!accessBlocked || task.selectedImages.length >= REVIEW_IMAGE_WARNING_THRESHOLD)) {
      const next = await completeReviewAttempt(task, message.error.message || '商品详情页未能加载评价。', message.error.code);
      return { ok: true, data: { failed: next.status === 'failed' } };
    }
    const failed = await failTask(task, {
      code: message.error.code || ERRORS.UNKNOWN,
      message: message.error.message || '页面步骤失败',
      detail: message.error.detail,
      selectorsTried: message.error.selectorsTried,
    });
    return { ok: true, data: { failed: failed.status === 'failed' } };
  });
}

export async function handlePageReady(
  message: Extract<RuntimeMessage, { type: 'PAGE_READY' }>,
  sender: chrome.runtime.MessageSender,
): Promise<ApiResponse> {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return { ok: true, instruction: { mode: 'NONE' } };

  // 闲鱼商品页：自动捕获发布结果（页面跳转/刷新后的恢复路径）
  if (message.site === 'xianyu-publish' && isXianyuItemUrl(message.url)) {
    const active = await listActiveTasks();
    const waiting = active.find((task) => task.activeTabId === tabId && task.status === 'waiting-confirmation');
    if (waiting) {
      await recordListingPublished(waiting.id, message.url, undefined, 'automatic');
    }
  }

  return withOrchestratorLock(async () => {
    const active = await listActiveTasks();
    let task = active.find((item) => item.activeTabId === tabId);
    const url = safeParseUrl(sender.url ?? message.url);
    const opener = sender.tab?.openerTabId;
    if (!task && message.site === 'taobao-image-search' && opener !== undefined && url && isTaobaoImageResultsPage(url)) {
      const search = active.find((item) => item.status === 'searching-taobao' && item.activeTabId === opener);
      if (search) {
        task = await persist({
          ...search,
          activeTabId: tabId,
          taobaoTabIds: [...new Set([...(search.taobaoTabIds ?? []), tabId])],
          currentStepLabel: '正在读取淘宝图搜结果',
        });
      }
    }
    if (!task) return { ok: true, instruction: { mode: 'NONE' } };
    if (SITE_BY_STATUS[task.status] !== message.site) return { ok: true, instruction: { mode: 'NONE' } };
    if (task.status === 'waiting-confirmation') {
      return { ok: true, instruction: { mode: 'WATCH_PUBLISH', taskId: task.id } };
    }
    if (TAB_STEP_STATUSES.includes(task.status)) {
      await log('info', '页面就绪，下发步骤指令', task.id, { tabId, site: message.site });
      return {
        ok: true,
        instruction: { mode: 'EXECUTE_STEP', task, step: task.status },
      };
    }
    return { ok: true, instruction: { mode: 'NONE' } };
  });
}

async function recordListingPublished(
  taskId: string,
  xianyuUrl?: string,
  xianyuItemId?: string,
  method: 'automatic' | 'manual' | 'pending' = 'automatic',
): Promise<ApiResponse> {
  return withOrchestratorLock(async () => {
    const task = await getTask(taskId);
    if (!task) {
      return { ok: false, error: { code: ERRORS.TASK_NOT_FOUND, message: '任务不存在', retryable: false } };
    }
    const itemId = xianyuItemId || (xianyuUrl ? extractXianyuItemId(xianyuUrl) : undefined);
    const normalizedUrl = xianyuUrl
      ? normalizeXianyuUrl(xianyuUrl) ?? undefined
      : itemId
        ? normalizeXianyuUrl(itemId) ?? undefined
        : undefined;

    if (task.status === 'completed') {
      // 幂等：重复的发布成功消息只做映射 upsert，不改变任务状态
      if (itemId || normalizedUrl) {
        await publishMapping({
          taskId,
          mappingId: task.mappingId,
          xianyuItemId: itemId ?? undefined,
          xianyuUrl: normalizedUrl,
          method: method === 'manual' ? 'manual' : 'automatic',
        });
      }
      return { ok: true, data: { duplicated: true } };
    }
    if (task.status === 'cancelled' || task.status === 'failed') {
      return { ok: true, data: { ignored: true } };
    }
    if (task.status !== 'waiting-confirmation') {
      return {
        ok: false,
        error: {
          code: ERRORS.UNEXPECTED_STEP_RESULT,
          message: `任务当前状态（${task.status}）不接受发布成功消息`,
          retryable: false,
        },
      };
    }

    const listing: XianyuListing = {
      itemId: itemId ?? undefined,
      url: normalizedUrl,
      capturedAt: nowIso(),
      captureMethod: method,
    };
    const transitioned = await transition(task, { type: 'LISTING_PUBLISHED', listing });
    if (transitioned.changed) await advanceTaskLocked(transitioned.task.id);
    return { ok: true, data: { taskId } };
  });
}

export async function handleListingPublished(
  message: Extract<RuntimeMessage, { type: 'LISTING_PUBLISHED' }>,
  senderTabId?: number,
): Promise<ApiResponse> {
  let taskId = message.taskId;
  if (!taskId) {
    const active = await listActiveTasks();
    const waiting = active.find((task) => task.status === 'waiting-confirmation');
    taskId = waiting?.id;
  }
  if (!taskId) {
    return { ok: false, error: { code: ERRORS.TASK_NOT_FOUND, message: '找不到等待发布确认的任务', retryable: false } };
  }
  if (message.method !== 'manual') {
    const task = await getTask(taskId);
    if (task?.status === 'completed') return { ok: true, data: { duplicated: true } };
    const autoPublishResult = task?.automation?.autoPublish === true && task.autoPublishRequested === true;
    if (!autoPublishResult && (senderTabId === undefined || task?.activeTabId !== senderTabId)) {
      return { ok: false, error: { code: 'PUBLISH_RESULT_MISMATCH', message: '发布结果与当前闲鱼任务标签页不匹配' } };
    }
    if (!message.xianyuUrl || !isXianyuItemUrl(message.xianyuUrl)) {
      return { ok: false, error: { code: 'PUBLISH_RESULT_MISMATCH', message: '发布结果与当前闲鱼任务标签页不匹配' } };
    }
  }
  return recordListingPublished(taskId, message.xianyuUrl, message.xianyuItemId, message.method ?? 'automatic');
}

/** 用户确认已发布但暂时无法捕获链接：任务完成，映射保留 pending-publish */
export async function manualCompleteTask(taskId: string): Promise<ApiResponse> {
  return withOrchestratorLock(async () => {
    const task = await getTask(taskId);
    if (!task) return { ok: false, error: { code: ERRORS.TASK_NOT_FOUND, message: '任务不存在', retryable: false } };
    if (task.status !== 'waiting-confirmation') {
      return {
        ok: false,
        error: { code: ERRORS.UNEXPECTED_STEP_RESULT, message: '只有等待发布确认的任务可以手动完成', retryable: false },
      };
    }
    const listing: XianyuListing = {
      capturedAt: nowIso(),
      captureMethod: 'pending',
    };
    const transitioned = await transition(task, { type: 'LISTING_PUBLISHED', listing });
    if (transitioned.changed) await advanceTaskLocked(transitioned.task.id);
    return { ok: true, data: summarizeTask(transitioned.task) };
  });
}

export async function retryTask(taskId: string): Promise<ApiResponse> {
  return withOrchestratorLock(async () => {
    const task = await getTask(taskId);
    if (!task) return { ok: false, error: { code: ERRORS.TASK_NOT_FOUND, message: '任务不存在', retryable: false } };
    if ((await listActiveTasks()).some((active) => active.id !== taskId)) {
      return { ok: false, error: { code: ERRORS.TASK_ACTIVE, message: '有其他铺货任务正在运行，请先完成该任务。' } };
    }
    // 旧版会在候选用尽后按图片数量报错。缓存仍在时，重试只补搜剩余商家。
    if (task.status === 'failed' && task.failedStep === 'collecting-reviews' &&
        task.lastError?.code === ERRORS.IMAGES_INSUFFICIENT && task.taobaoReviewAttempts?.length &&
        task.selectedImages.length < REVIEW_IMAGE_WARNING_THRESHOLD) {
      const cache = new Set((await listTaskImages(taskId)).map(({ id }) => id));
      if (task.selectedImages.every((image) => image.kind === 'review' && cache.has(image.id))) {
        const resumed = applyEvent(task, { type: 'RETRY', keepReviews: true });
        if (resumed.changed) {
          await searchMoreOrFinish(resumed.task);
          return { ok: true };
        }
      }
    }
    const resetImages = task.failedStep === 'collecting-reviews' &&
      task.lastError?.code !== ERRORS.TAOBAO_LOGIN_REQUIRED && task.lastError?.code !== ERRORS.TAOBAO_CAPTCHA;
    const transitioned = await transition(task, { type: 'RETRY' }, resetImages ? [] : undefined);
    if (!transitioned.changed) {
      return {
        ok: false,
        error: { code: ERRORS.UNEXPECTED_STEP_RESULT, message: transitioned.reason ?? '无法重试', retryable: false },
      };
    }
    await advanceTaskLocked(transitioned.task.id);
    return { ok: true, data: summarizeTask(transitioned.task) };
  });
}

export async function regenerateCopy(taskId: string, input: ListingFacts, costs?: ListingCosts): Promise<ApiResponse> {
  return withOrchestratorLock(async () => {
    const task = await getTask(taskId);
    const pricingFailed = task?.status === 'failed' && task.failedStep === 'generating-copy' && isPricingError(task.lastError?.code);
    if (!task || (!pricingFailed && (task.status !== 'waiting-confirmation' || !await getPublishTab(task.activeTabId)))) {
      return { ok: false, error: { code: ERRORS.XIANYU_FORM_NOT_READY, message: '请保持当前任务的闲鱼发布页打开，再重新生成文案。' } };
    }
    if ((await listActiveTasks()).some((active) => active.id !== taskId)) {
      return { ok: false, error: { code: ERRORS.TASK_ACTIVE, message: '请先完成正在进行的铺货任务。' } };
    }
    if ([costs?.unitCost, costs?.shippingCost].some((value) => value !== undefined && !isValidCost(value))) {
      return { ok: false, error: { code: ERRORS.PRICING_INPUT_REQUIRED, message: '采购成本和运费请填写非负金额，最多两位小数。' } };
    }
    const proposedCosts = costs ? { unitCost: costs.unitCost, shippingCost: costs.shippingCost } : undefined;
    // 失败任务交给生成步骤重新采集 1688 报价，不能在这里用旧快照拦截重试。
    if (!pricingFailed) {
      const plan = planListingPrice(task.sourceProduct, proposedCosts ?? task.listingCosts, await getSettings());
      if (plan.error) return { ok: false, error: plan.error };
    }
    const clean = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
    const facts: ListingFacts = {
      condition: clean(input?.condition, 32), quantity: clean(input?.quantity, 24), reason: clean(input?.reason, 160),
      flaws: clean(input?.flaws, 100), trade: clean(input?.trade, 80),
    };
    const result = await transition(task, { type: 'REGENERATE_COPY', facts, costs: proposedCosts });
    if (!result.changed) return { ok: false, error: { code: ERRORS.UNEXPECTED_STEP_RESULT, message: '当前任务无法重新生成文案。' } };
    await advanceTaskLocked(taskId);
    return { ok: true };
  });
}

export async function selectTaobaoProduct(taskId: string, rawUrl: string): Promise<ApiResponse> {
  const url = rawUrl.trim();
  if (!isTaobaoDetailUrl(url)) {
    return { ok: false, error: { code: ERRORS.TAOBAO_SEARCH_FAILED, message: '请输入有效的淘宝或天猫商品详情链接。' } };
  }
  return withOrchestratorLock(async () => {
    const task = await getTask(taskId);
    if (!task || task.status !== 'failed' || (task.failedStep !== 'searching-taobao' && task.lastError?.code !== ERRORS.TAOBAO_PRODUCT_MISMATCH)) {
      return { ok: false, error: { code: ERRORS.UNEXPECTED_STEP_RESULT, message: '只有淘宝图搜失败的任务可以手动选款。' } };
    }
    if ((await listActiveTasks()).length) {
      return { ok: false, error: { code: ERRORS.TASK_ACTIVE, message: '有其他铺货任务正在运行，请先完成该任务。' } };
    }
    const resumed = applyEvent({ ...task, failedStep: 'searching-taobao' }, { type: 'RETRY' });
    const matched = await transition(resumed.task, {
      type: 'TAOBAO_MATCHED', match: { url, title: '', matchType: 'manual' },
    });
    if (matched.changed) {
      if (matched.task.status === 'generating-copy') await closeTaskTaobaoTabs(resumed.task);
      await advanceTaskLocked(taskId);
    }
    return { ok: true };
  });
}

export async function cancelTask(taskId: string): Promise<ApiResponse> {
  return withOrchestratorLock(async () => {
    const task = await getTask(taskId);
    if (!task) return { ok: false, error: { code: ERRORS.TASK_NOT_FOUND, message: '任务不存在', retryable: false } };
    const transitioned = await transition(task, { type: 'CANCEL' });
    if (!transitioned.changed) {
      return {
        ok: false,
        error: { code: ERRORS.UNEXPECTED_STEP_RESULT, message: transitioned.reason ?? '无法取消', retryable: false },
      };
    }
    return { ok: true, data: summarizeTask(transitioned.task) };
  });
}

export async function supplementMappingAndSync(
  mappingId: string,
  xianyuUrl: string,
  xianyuItemId?: string,
): Promise<ApiResponse> {
  const result = await supplementMapping(mappingId, { xianyuUrl, xianyuItemId });
  if (!result.ok || !result.mapping) {
    return {
      ok: false,
      error: { code: 'MAPPING_INVALID', message: result.error ?? '补录失败', retryable: false },
    };
  }
  const mapping = result.mapping;
  if (mapping.taskId) {
    const task = await getTask(mapping.taskId);
    if (task && task.status === 'waiting-confirmation') {
      await recordListingPublished(task.id, mapping.xianyuUrl, mapping.xianyuItemId, 'manual');
    } else if (task && task.status === 'saving-mapping') {
      void advanceTask(task.id);
    }
  }
  return { ok: true, data: mapping };
}

/** 供恢复器与超时检查使用的辅助信息 */
export function expectedSiteForStatus(status: TaskStatus): string | undefined {
  return SITE_BY_STATUS[status];
}

export { transition };

/** 评价候选的标签页消失时继续下一家，其他页面保留重试入口。 */
export async function handleTabClosed(tabId: number, isWindowClosing: boolean): Promise<void> {
  await withOrchestratorLock(async () => {
    const active = await listActiveTasks();
    const task = active.find(
      (item) => item.activeTabId === tabId && TAB_STEP_STATUSES.includes(item.status),
    );
    if (!task) return;
    if (task.status === 'collecting-1688-reviews' && !isWindowClosing) {
      await complete1688ReviewCollection(
        task,
        undefined,
        '1688 商品标签页已关闭，已跳过 1688 评价图并继续淘宝补图。',
      );
      return;
    }
    if (task.status === 'collecting-reviews' && !isWindowClosing) {
      await completeReviewAttempt(task, '商品详情标签页已关闭，未能读取用户评价。');
      return;
    }
    await failTask(task, {
      code: 'TAB_CLOSED',
      message: '任务页面标签页被关闭，请点击重试当前步骤。',
    });
  });
}
