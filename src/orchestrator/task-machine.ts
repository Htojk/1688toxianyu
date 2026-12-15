import { ACTIVE_STATUSES, ERRORS, TARGET_REVIEW_IMAGES } from '@/shared/constants';
import { isPricingError } from '@/shared/pricing';
import type {
  GeneratedContent,
  ListingCosts,
  ListingFacts,
  ListingPricing,
  PublishTask,
  TaobaoMatch,
  TaskError,
  TaskImage,
  TaskStatus,
  XianyuListing,
} from '@/shared/types';

/**
 * 确定型任务状态机（设计文档第 9 节）。
 * 纯函数实现：输入事件，输出新任务对象；不产生任何副作用，便于测试与恢复。
 */

export type TaskEvent =
  | { type: 'SOURCE_COLLECTED' }
  | {
      type: 'SOURCE_IMAGES_SELECTED';
      images: TaskImage[];
      reviewCount?: number;
      warnings?: string[];
    }
  | {
      type: 'SOURCE_REVIEWS_COLLECTED';
      images: TaskImage[];
      warnings?: string[];
      reviewCount?: number;
      enough: boolean;
    }
  | { type: 'SEARCH_MORE'; startIndex: number; nextPage?: PublishTask['taobaoNextPage'] }
  | { type: 'TAOBAO_MATCHED'; match: TaobaoMatch; candidates?: TaobaoMatch[]; nextPage?: PublishTask['taobaoNextPage'] }
  | {
      type: 'REVIEWS_COLLECTED';
      images: TaskImage[];
      warnings?: string[];
      reviewCount?: number;
      taobaoProductTitle?: string;
    }
  | { type: 'COPY_GENERATED'; content: GeneratedContent; usedFallback?: boolean }
  | { type: 'PRICE_CALCULATED'; pricing: ListingPricing }
  | { type: 'REGENERATE_COPY'; facts: ListingFacts; costs?: ListingCosts }
  | { type: 'FORM_FILLED' }
  | { type: 'LISTING_PUBLISHED'; listing: XianyuListing }
  | { type: 'MAPPING_SAVED'; mappingId?: string }
  | { type: 'FAIL'; error: TaskError }
  | { type: 'RETRY'; keepReviews?: boolean }
  | { type: 'CANCEL' };

export interface TransitionResult {
  task: PublishTask;
  changed: boolean;
  /** 未发生变化时的原因（幂等/非法流转），用于日志 */
  reason?: string;
}

export function isActiveStatus(status: TaskStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return status === 'completed' || status === 'cancelled';
}

const FORWARD_TRANSITIONS: Partial<Record<TaskStatus, TaskStatus>> = {
  'collecting-1688': 'selecting-images',
  'selecting-images': 'generating-copy',
  'collecting-1688-reviews': 'searching-taobao',
  'searching-taobao': 'collecting-reviews',
  'collecting-reviews': 'generating-copy',
  'generating-copy': 'calculating-price',
  'calculating-price': 'filling-xianyu',
  'filling-xianyu': 'waiting-confirmation',
  'waiting-confirmation': 'saving-mapping',
  'saving-mapping': 'completed',
};

/** 事件与允许触发的源状态 */
const EVENT_SOURCE_STATUS: Record<Exclude<TaskEvent['type'], 'FAIL' | 'RETRY' | 'CANCEL'>, TaskStatus> = {
  SOURCE_COLLECTED: 'collecting-1688',
  SOURCE_IMAGES_SELECTED: 'selecting-images',
  SOURCE_REVIEWS_COLLECTED: 'collecting-1688-reviews',
  SEARCH_MORE: 'collecting-reviews',
  TAOBAO_MATCHED: 'searching-taobao',
  REVIEWS_COLLECTED: 'collecting-reviews',
  COPY_GENERATED: 'generating-copy',
  PRICE_CALCULATED: 'calculating-price',
  REGENERATE_COPY: 'waiting-confirmation',
  FORM_FILLED: 'filling-xianyu',
  LISTING_PUBLISHED: 'waiting-confirmation',
  MAPPING_SAVED: 'saving-mapping',
};

export function canAcceptEvent(status: TaskStatus, eventType: TaskEvent['type']): boolean {
  if (status === 'searching-taobao' && (eventType === 'SEARCH_MORE' || eventType === 'REVIEWS_COLLECTED')) return true;
  if (eventType === 'FAIL') return ACTIVE_STATUSES.includes(status);
  if (eventType === 'CANCEL') return !isTerminalStatus(status);
  if (eventType === 'RETRY') return status === 'failed';
  const source = EVENT_SOURCE_STATUS[eventType];
  return source === status;
}

export function applyEvent(task: PublishTask, event: TaskEvent, now = new Date()): TransitionResult {
  const timestamp = now.toISOString();
  const reject = (reason: string): TransitionResult => ({ task, changed: false, reason });

  if (event.type === 'CANCEL') {
    if (isTerminalStatus(task.status)) return reject('任务已结束，忽略取消');
    return {
      task: {
        ...task,
        status: 'cancelled',
        currentStep: 'cancelled',
        currentStepLabel: '已取消',
        activeTabId: undefined,
        stepDeadline: undefined,
        updatedAt: timestamp,
      },
      changed: true,
    };
  }

  if (event.type === 'FAIL') {
    if (!ACTIVE_STATUSES.includes(task.status)) return reject('任务不在进行中，忽略失败事件');
    if (task.status === 'failed') return reject('重复失败事件');
    return {
      task: {
        ...task,
        status: 'failed',
        currentStep: 'failed',
        currentStepLabel: `失败：${event.error.message}`,
        failedStep: task.status,
        lastError: event.error,
        stepDeadline: undefined,
        updatedAt: timestamp,
      },
      changed: true,
    };
  }

  if (event.type === 'RETRY') {
    if (task.status !== 'failed') return reject('只有失败任务可以重试');
    const accessBlocked = task.lastError?.code === ERRORS.TAOBAO_LOGIN_REQUIRED || task.lastError?.code === ERRORS.TAOBAO_CAPTCHA;
    const retryReviews = task.failedStep === 'collecting-reviews' && !accessBlocked && !event.keepReviews;
    const refreshCandidates = retryReviews && task.taobaoMatch?.matchType !== 'manual';
    const resume = refreshCandidates ? 'searching-taobao' : task.failedStep;
    // 旧版可能把“添加首图”的图标当作第一张上传图，无法从数量推断缺的是哪一张。
    // 保留旧页供核对，在新发布页从头上传，复用原任务、图片和定价。
    const oldPreviewError = resume === 'filling-xianyu' && task.lastError?.code === ERRORS.XIANYU_UPLOAD_FAILED &&
      task.lastError.selectorsTried?.uploadedImages === 1 && task.lastError.selectorsTried?.previewSlots === undefined;
    if (!resume || !ACTIVE_STATUSES.includes(resume)) return reject('缺少可恢复的步骤');
    const retainedSourceImages = task.selectedImages.filter(
      (image) =>
        image.kind === 'source' ||
        image.reviewSource === '1688' ||
        image.sourceReviewId.startsWith('1688:'),
    );
    return {
      task: {
        ...task,
        status: resume,
        currentStep: resume,
        currentStepLabel: '重试中',
        lastError: undefined,
        failedStep: undefined,
        retryCount: task.retryCount + 1,
        taobaoMatch: refreshCandidates ? undefined : retryReviews ? task.taobaoCandidates?.[0] ?? task.taobaoMatch : task.taobaoMatch,
        taobaoCandidates: refreshCandidates ? undefined : task.taobaoCandidates,
        tmallFallback: resume === 'searching-taobao' ? undefined : task.tmallFallback,
        taobaoReviewAttempts: retryReviews ? [] : task.taobaoReviewAttempts,
        selectedImages: retryReviews ? retainedSourceImages : task.selectedImages,
        reviewCount: retryReviews ? undefined : task.reviewCount,
        verifiedTaobaoPrices: retryReviews ? undefined : task.verifiedTaobaoPrices,
        taobaoProductTitle: retryReviews ? undefined : task.taobaoProductTitle,
        taobaoSearchImageUrl: refreshCandidates ? undefined : task.taobaoSearchImageUrl,
        searchStartIndex: refreshCandidates ? undefined : task.searchStartIndex,
        taobaoNextPage: resume === 'searching-taobao' ? undefined : task.taobaoNextPage,
        autoPublishRequested: undefined,
        activeTabId: !oldPreviewError && (resume === 'filling-xianyu' || resume === 'generating-copy') ? task.activeTabId : undefined,
        stepDeadline: undefined,
        updatedAt: timestamp,
      },
      changed: true,
    };
  }

  if (event.type === 'REGENERATE_COPY') {
    const pricingFailed = task.status === 'failed' && task.failedStep === 'generating-copy' && isPricingError(task.lastError?.code);
    if (!pricingFailed && !canAcceptEvent(task.status, event.type)) return reject('当前任务无法重新定价');
    return { task: { ...task, status: 'generating-copy', currentStep: 'generating-copy',
      currentStepLabel: '正在准备重新定价', listingFacts: event.facts, listingCosts: event.costs ?? task.listingCosts,
      pricing: undefined, generatedContent: undefined, lastError: undefined, failedStep: undefined, updatedAt: timestamp }, changed: true };
  }

  if (!canAcceptEvent(task.status, event.type)) {
    // 幂等：重复的结果消息直接忽略，不报错
    return reject(`当前状态 ${task.status} 不接受事件 ${event.type}`);
  }

  if (task.status === 'searching-taobao' && (event.type === 'SEARCH_MORE' || event.type === 'REVIEWS_COLLECTED') &&
      !task.taobaoReviewAttempts?.length && !(event.type === 'SEARCH_MORE' && (event.nextPage || task.tmallFallback?.length))) {
    return reject('尚未尝试任何商家');
  }
  const nextStatus =
    event.type === 'REVIEWS_COLLECTED'
      ? 'generating-copy'
      : event.type === 'SOURCE_IMAGES_SELECTED'
        ? event.images.length >= TARGET_REVIEW_IMAGES
          ? 'generating-copy'
          : task.automation?.buyerShow
          ? 'collecting-1688-reviews'
          : task.automation?.taobaoSearch ? 'searching-taobao' : 'generating-copy'
        : event.type === 'SOURCE_REVIEWS_COLLECTED'
          ? event.enough
            ? 'generating-copy'
            : task.automation?.taobaoSearch ? 'searching-taobao' : 'generating-copy'
          : event.type === 'TAOBAO_MATCHED'
            ? task.automation?.buyerShow ? 'collecting-reviews' : 'generating-copy'
            : event.type === 'PRICE_CALCULATED'
              ? 'filling-xianyu'
              : FORWARD_TRANSITIONS[task.status];
  if (!nextStatus) return reject(`状态 ${task.status} 没有后续步骤`);

  const base: PublishTask = {
    ...task,
    status: nextStatus,
    currentStep: nextStatus,
    stepDeadline: undefined,
    activeTabId: undefined,
    updatedAt: timestamp,
  };

  switch (event.type) {
    case 'SEARCH_MORE':
      return { task: { ...base, status: 'searching-taobao', currentStep: 'searching-taobao',
        searchStartIndex: event.startIndex, taobaoNextPage: event.nextPage,
        currentStepLabel: event.nextPage ? '当前页已查完，正在查找下一页同款' : '正在换用另一张 1688 主图寻找更多同款商家' }, changed: true };
    case 'SOURCE_COLLECTED':
      return { task: { ...base, currentStepLabel: '1688 商品已采集，请选择要发布的图片' }, changed: true };
    case 'SOURCE_IMAGES_SELECTED':
      return {
        task: {
          ...base,
          selectedImages: event.images,
          reviewCount: event.reviewCount,
          warnings: event.warnings,
          currentStepLabel: nextStatus === 'searching-taobao'
            ? `已选择 ${event.images.length} 张图片，准备开启淘宝图搜`
            : nextStatus === 'collecting-1688-reviews'
              ? `已选择 ${event.images.length} 张图片，准备优先采集买家秀`
              : `已选择 ${event.images.length} 张图片，准备生成文案`,
        },
        changed: true,
      };
    case 'SOURCE_REVIEWS_COLLECTED':
      return {
        task: {
          ...base,
          selectedImages: event.images,
          reviewCount: event.reviewCount,
          warnings: event.warnings,
          taobaoNextPage: undefined,
          currentStepLabel: event.enough
            ? `已采集 ${event.images.length} 张 1688 用户评价图，准备定价`
            : task.automation?.taobaoSearch
              ? `已有 ${event.images.length} 张图片，准备用淘宝买家秀补足`
              : `已有 ${event.images.length} 张图片，准备生成文案`,
        },
        changed: true,
      };
    case 'TAOBAO_MATCHED':
      return {
        task: {
          ...base,
          taobaoMatch: event.match,
          taobaoCandidates: event.candidates ?? [event.match],
          tmallFallback: undefined,
          taobaoNextPage: event.nextPage,
          taobaoReviewAttempts: event.match.matchType === 'manual' ? [] : task.taobaoReviewAttempts ?? [],
          verifiedTaobaoPrices: event.match.listingPrice
            ? { ...task.verifiedTaobaoPrices, [event.match.url]: event.match.listingPrice }
            : task.verifiedTaobaoPrices,
          currentStepLabel: nextStatus === 'generating-copy'
            ? '已核对淘宝同款价格，未启用买家秀，准备生成文案'
            : event.match.matchType === 'manual' ? '已接收手动选择的淘宝商品' : '已根据商品匹配程度和销量排列候选商家',
        },
        changed: true,
      };
    case 'REVIEWS_COLLECTED':
      return {
        task: {
          ...base,
          selectedImages: event.images,
          taobaoNextPage: undefined,
          reviewCount: event.reviewCount,
          warnings: event.warnings,
          taobaoProductTitle: event.taobaoProductTitle,
          currentStepLabel: `评价图采集结束，共 ${event.images.length} 张，准备定价`,
        },
        changed: true,
      };
    case 'COPY_GENERATED':
      return {
        task: {
          ...base,
          generatedContent: event.content,
          activeTabId: task.activeTabId,
          usedFallbackCopy: event.usedFallback,
          currentStepLabel: '文案已生成',
        },
        changed: true,
      };
    case 'PRICE_CALCULATED':
      return {
        task: {
          ...base,
          pricing: event.pricing,
          generatedContent: task.generatedContent,
          activeTabId: task.activeTabId,
          currentStepLabel: '售价已计算，正在填写闲鱼发布页',
        },
        changed: true,
      };
    case 'FORM_FILLED':
      return {
        task: { ...base, activeTabId: task.activeTabId, currentStepLabel: '发布页已填写，等待人工确认发布' },
        changed: true,
      };
    case 'LISTING_PUBLISHED':
      return {
        task: {
          ...base,
          xianyuListing: event.listing,
          currentStepLabel: '检测到闲鱼发布结果',
        },
        changed: true,
      };
    case 'MAPPING_SAVED':
      return {
        task: {
          ...base,
          mappingId: event.mappingId ?? task.mappingId,
          currentStepLabel: '货源映射已保存',
        },
        changed: true,
      };
    default:
      return reject('未知事件');
  }
}
