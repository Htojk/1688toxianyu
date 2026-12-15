import type {
  CollectedReviews,
  GeneratedContent,
  ListingCosts,
  ListingFacts,
  PublishTask,
  SiteKey,
  SourceProduct,
  StepResultPayloadMap,
  TaobaoSearchProgress,
  TaskError,
  TaskStatus,
} from './types';
import type { AutoSelectionRequest, ScoutPageScan } from './product-scout';

/**
 * 内容脚本与后台统一消息协议（设计文档第 10 节）。
 * 所有业务消息都带 taskId；响应统一为 ApiResponse。
 */

export type RuntimeMessage =
  | { type: 'START_TASK'; taskId: string; payload: SourceProduct; sourceTabId?: number }
  | { type: 'GET_1688_PRODUCT_GALLERY'; offerId: string }
  | { type: 'GET_1688_SOURCE_PRICING'; offerId: string }
  | { type: 'PAGE_READY'; taskId?: string; site: SiteKey; url: string }
  | { type: 'STEP_RESULT'; taskId: string; step: TaskStatus; data: unknown }
  | { type: 'STEP_ERROR'; taskId: string; step: TaskStatus; error: TaskError }
  | { type: 'TAOBAO_SEARCH_PROGRESS'; taskId: string; progress: TaobaoSearchProgress; imageIndex?: number }
  | { type: 'LISTING_PUBLISHED'; taskId?: string; xianyuItemId?: string; xianyuUrl?: string; method?: 'automatic' | 'manual' }
  | { type: 'UPSERT_MAPPING'; taskId: string; mappingId?: string }
  | { type: 'GET_TASK'; taskId: string }
  | { type: 'GET_ACTIVE_TASK' }
  | { type: 'CANCEL_TASK'; taskId: string }
  | { type: 'RETRY_TASK'; taskId: string }
  | { type: 'REGENERATE_COPY'; taskId: string; facts: ListingFacts; costs?: ListingCosts }
  | { type: 'SELECT_TAOBAO_PRODUCT'; taskId: string; url: string }
  | { type: 'MANUAL_COMPLETE_TASK'; taskId: string }
  | { type: 'SUPPLEMENT_MAPPING'; mappingId: string; xianyuUrl: string; xianyuItemId?: string }
  | { type: 'OPEN_SIDE_PANEL' }
  | { type: 'OPEN_AUTO_SELECT' }
  | ({ type: 'AUTO_SELECT_PRODUCTS' } & AutoSelectionRequest)
  // 以下为页面/后台内部消息
  | { type: 'PING' }
  | { type: 'EXECUTE_STEP'; taskId: string; step: TaskStatus; task: PublishTask }
  | { type: 'WATCH_PUBLISH'; taskId: string }
  | { type: 'AUTO_PUBLISH_TASK'; taskId: string }
  | { type: 'AUTO_PUBLISH_CLICKED'; taskId: string }
  | { type: 'TASK_UPDATE'; taskId: string; summary: unknown }
  | { type: 'FETCH_IMAGE'; url: string }
  | { type: 'GET_IMAGE_DATAURL'; imageId: string }
  | { type: 'SCOUT_SCAN_PAGE'; mode: ScoutPageScan['mode']; offerId?: string }
  | { type: 'CONTENT_LOG'; taskId: string; message: string; detail?: unknown };

export interface ApiErrorShape {
  code: string;
  message: string;
  detail?: string;
  selectorsTried?: Record<string, number>;
  retryable?: boolean;
}

export type ApiResponse<T = unknown> =
  | { ok: true; data?: T; instruction?: StepInstruction }
  | { ok: false; error: ApiErrorShape; instruction?: StepInstruction };

export type StepInstruction =
  | { mode: 'EXECUTE_STEP'; task: PublishTask; step: TaskStatus }
  | { mode: 'WATCH_PUBLISH'; taskId: string }
  | { mode: 'NONE' };

export interface FetchImageResult {
  dataUrl: string;
  mime: string;
  width?: number;
  height?: number;
}

export interface StepResultData {
  'searching-taobao': StepResultPayloadMap['searching-taobao'];
  'collecting-reviews': CollectedReviews;
  'filling-xianyu': StepResultPayloadMap['filling-xianyu'];
}

export interface GeneratedCopyPayload {
  content: GeneratedContent;
  usedFallback: boolean;
  warning?: string;
}

export function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  return !!value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';
}

/** 便捷封装：向后台发消息，统一异常为 {ok:false} */
export async function sendRuntimeMessage<T = unknown>(message: RuntimeMessage): Promise<ApiResponse<T>> {
  try {
    const response = (await chrome.runtime.sendMessage(message)) as ApiResponse<T> | undefined;
    return response ?? { ok: false, error: { code: 'EMPTY_RESPONSE', message: '后台无响应' } };
  } catch (err) {
    return {
      ok: false,
      error: { code: 'RUNTIME_ERROR', message: err instanceof Error ? err.message : String(err) },
    };
  }
}

export async function sendTabMessage<T = unknown>(
  tabId: number,
  message: RuntimeMessage,
): Promise<ApiResponse<T>> {
  try {
    const response = (await chrome.tabs.sendMessage(tabId, message)) as ApiResponse<T> | undefined;
    return response ?? { ok: false, error: { code: 'EMPTY_RESPONSE', message: '页面脚本无响应' } };
  } catch (err) {
    return {
      ok: false,
      error: { code: 'TAB_MESSAGE_ERROR', message: err instanceof Error ? err.message : String(err) },
    };
  }
}
