import { defineBackground } from 'wxt/utils/define-background';
import { getTask, listActiveTasks, summarizeTask } from '@/db/task-repository';
import { appendLog } from '@/db/log-repository';
import { isRuntimeMessage, type ApiResponse, type RuntimeMessage } from '@/shared/messages';
import { extract1688Id, sanitizeUrlForLog } from '@/shared/url';
import { getImageRecord, blobToDataUrl, fetchTaobaoSearchImage, preparePublishImage } from '@/services/image-service';
import { log } from '@/services/logger';
import { getSettings } from '@/services/config-service';
import { autoSelectProducts } from '@/services/product-scout-service';
import { read1688PricingInTab } from '@/services/source-pricing-service';
import { STORAGE_KEYS } from '@/shared/constants';
import { ScoutError } from '@/shared/product-scout';
import {
  cancelTask,
  handleListingPublished,
  handlePageReady,
  handleStepError,
  handleStepResult,
  handleTabClosed,
  manualCompleteTask,
  markAutoPublishClicked,
  regenerateCopy,
  retryTask,
  selectTaobaoProduct,
  startTask,
  supplementMappingAndSync,
  updateTaobaoSearchProgress,
} from '@/orchestrator/steps';
import { onBackgroundStartup, recoverActiveTasks, redeliverToActiveTab } from '@/orchestrator/recovery';

const WATCHDOG_ALARM = 'xianyu-agent-watchdog';

function sanitizeDetail(detail: unknown): string | undefined {
  if (detail === undefined || detail === null) return undefined;
  let text: string;
  try {
    text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  } catch {
    text = String(detail);
  }
  return text
    .replace(/https?:\/\/[^\s"'<>]+/g, (url) => sanitizeUrlForLog(url))
    .slice(0, 2000);
}

/**
 * 调试截图（默认关闭）：仅在用户显式开启 settings.debugScreenshots 时，
 * 于 STEP_ERROR 后截取当前可见标签页，保存到本地日志。失败不阻塞主流程。
 */
async function captureFailureScreenshot(tabId: number | undefined, taskId: string): Promise<void> {
  if (tabId === undefined) return;
  try {
    const settings = await getSettings();
    if (!settings.debugScreenshots) return;
    const tab = await chrome.tabs.get(tabId);
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: 'jpeg',
      quality: 45,
    });
    // 截图 dataURL 可能很大，限制 2MB，避免撑爆日志存储
    if (!dataUrl || dataUrl.length > 2_000_000) return;
    await appendLog({
      level: 'debug',
      taskId,
      message: '失败页截图（仅本地保存，可能含账号信息）',
      screenshot: dataUrl,
    });
  } catch {
    // 页面不可见 / 缺少权限时静默忽略
  }
}

type SidePanelTab = 'progress' | 'auto-select';

async function requestSidePanelTab(tab: SidePanelTab): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.sidePanelTab]: tab }).catch(() => undefined);
}

async function openSidePanel(
  sender: chrome.runtime.MessageSender,
  preferredTab: SidePanelTab = 'auto-select',
): Promise<ApiResponse> {
  const windowId = sender.tab?.windowId;
  try {
    if (windowId !== undefined && chrome.sidePanel?.open) {
      await chrome.sidePanel.open({ windowId });
      await requestSidePanelTab(preferredTab);
      return { ok: true };
    }
  } catch (err) {
    await log('debug', '自动打开侧边栏失败（需要用户手势，请点击工具栏图标）', undefined, String(err));
  }
  try {
    await chrome.action.setBadgeText({ text: '侧' });
    await chrome.action.setBadgeBackgroundColor({ color: '#ff5c00' });
  } catch {
    // 忽略角标失败
  }
  await requestSidePanelTab(preferredTab);
  return { ok: true, data: { fallback: true, message: '请点击浏览器工具栏的插件图标打开侧边栏' } };
}

async function routeMessage(message: RuntimeMessage, sender: chrome.runtime.MessageSender): Promise<ApiResponse> {
  switch (message.type) {
    case 'GET_1688_SOURCE_PRICING': {
      const tabId = sender.tab?.id;
      if (sender.frameId !== 0 || tabId === undefined || !sender.url || extract1688Id(sender.url) !== message.offerId) {
        return { ok: false, error: { code: 'SOURCE_TAB_MISMATCH', message: '当前标签页与 1688 商品不匹配' } };
      }
      return { ok: true, data: await read1688PricingInTab(tabId, message.offerId) };
    }
    case 'GET_1688_PRODUCT_GALLERY': {
      const tabId = sender.tab?.id;
      if (sender.frameId !== 0 || tabId === undefined || !sender.url || extract1688Id(sender.url) !== message.offerId) {
        return { ok: false, error: { code: 'SOURCE_TAB_MISMATCH', message: '当前标签页与 1688 商品不匹配' } };
      }
      const [entry] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [message.offerId],
        func: (offerId: string) => {
          const result = (window as unknown as { context?: { result?: {
            global?: { globalData?: { model?: { tradeModel?: { offerId?: string | number } } } };
            data?: { gallery?: { fields?: { mainImage?: unknown; offerImgList?: unknown; wlImageInfos?: unknown } } };
          } } }).context?.result;
          if (location.pathname !== `/offer/${offerId}.html` ||
              String(result?.global?.globalData?.model?.tradeModel?.offerId) !== offerId) return [];
          const gallery = result?.data?.gallery?.fields;
          if (!gallery) return [];
          const urls: string[] = [];
          for (const value of [gallery.mainImage, gallery.offerImgList, gallery.wlImageInfos]) {
            for (const entry of Array.isArray(value) ? value.slice(0, 12) : [value]) {
              const raw: unknown = typeof entry === 'object' && entry !== null ? entry.fullPathImageURI : entry;
              if (typeof raw === 'string' && /^(https?:)?\/\//i.test(raw)) urls.push(raw);
            }
          }
          return urls;
        },
      });
      return { ok: true, data: entry?.result ?? [] };
    }
    case 'START_TASK': {
      const result = await startTask(message.taskId, message.payload, sender.tab?.id);
      if (result.ok) void openSidePanel(sender, 'progress');
      return result;
    }
    case 'PAGE_READY':
      return handlePageReady(message, sender);
    case 'STEP_RESULT':
      return handleStepResult(message, sender.tab?.id);
    case 'TAOBAO_SEARCH_PROGRESS':
      return updateTaobaoSearchProgress(message, sender.tab?.id);
    case 'STEP_ERROR': {
      const response = await handleStepError(message, sender.tab?.id);
      await captureFailureScreenshot(sender.tab?.id, message.taskId);
      return response;
    }
    case 'LISTING_PUBLISHED':
      return handleListingPublished(message, sender.tab?.id);
    case 'GET_TASK': {
      const task = await getTask(message.taskId);
      return { ok: true, data: task ?? null };
    }
    case 'GET_ACTIVE_TASK': {
      const active = await listActiveTasks();
      return { ok: true, data: active[0] ? summarizeTask(active[0]) : null };
    }
    case 'CANCEL_TASK':
      return cancelTask(message.taskId);
    case 'RETRY_TASK':
      return retryTask(message.taskId);
    case 'REGENERATE_COPY':
      return regenerateCopy(message.taskId, message.facts, message.costs);
    case 'SELECT_TAOBAO_PRODUCT':
      return selectTaobaoProduct(message.taskId, message.url);
    case 'MANUAL_COMPLETE_TASK':
      return manualCompleteTask(message.taskId);
    case 'AUTO_PUBLISH_CLICKED':
      return markAutoPublishClicked(message.taskId);
    case 'SUPPLEMENT_MAPPING':
      return supplementMappingAndSync(message.mappingId, message.xianyuUrl, message.xianyuItemId);
    case 'OPEN_SIDE_PANEL':
      return openSidePanel(sender, 'progress');
    case 'OPEN_AUTO_SELECT':
      return openSidePanel(sender, 'auto-select');
    case 'AUTO_SELECT_PRODUCTS': {
      try {
        return {
          ok: true,
          data: await autoSelectProducts({
            query: message.query,
            targetRetailPrice: message.targetRetailPrice,
          }),
        };
      } catch (error) {
        if (error instanceof ScoutError) {
          return {
            ok: false,
            error: {
              code: error.code,
              message: error.message,
              detail: error.detail,
              retryable: error.retryable,
            },
          };
        }
        throw error;
      }
    }
    case 'FETCH_IMAGE': {
      const result = await fetchTaobaoSearchImage(message.url);
      if (!result) {
        return { ok: false, error: { code: 'IMAGE_FETCH_FAILED', message: '图片下载失败' } };
      }
      return { ok: true, data: result };
    }
    case 'GET_IMAGE_DATAURL': {
      const record = await getImageRecord(message.imageId);
      if (!record) return { ok: false, error: { code: 'IMAGE_NOT_FOUND', message: '图片不存在' } };
      const file = await preparePublishImage(record.blob);
      return {
        ok: true,
        data: {
          id: record.id,
          url: record.url,
          dataUrl: await blobToDataUrl(file),
          mime: file.type,
        },
      };
    }
    case 'CONTENT_LOG': {
      await log('debug', message.message, message.taskId, sanitizeDetail(message.detail));
      return { ok: true };
    }
    case 'UPSERT_MAPPING':
      return { ok: true, data: { ignored: true } };
    case 'PING':
      return { ok: true, data: { background: true } };
    case 'EXECUTE_STEP':
    case 'WATCH_PUBLISH':
    case 'AUTO_PUBLISH_TASK':
    case 'TASK_UPDATE':
    case 'SCOUT_SCAN_PAGE':
      return { ok: false, error: { code: 'INVALID_TARGET', message: '该消息只应发送给内容脚本' } };
    default:
      return { ok: false, error: { code: 'UNKNOWN_MESSAGE', message: '未知消息类型' } };
  }
}

export default defineBackground(() => {
  let recovering = false;

  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isRuntimeMessage(message)) return false;
    routeMessage(message, sender)
      .then(sendResponse)
      .catch(async (err) => {
        await log('error', '处理消息异常', undefined, `${message.type}: ${String(err)}`);
        sendResponse({
          ok: false,
          error: { code: 'BACKGROUND_ERROR', message: err instanceof Error ? err.message : String(err) },
        } satisfies ApiResponse);
      });
    return true;
  });

  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: true })
      .catch(() => undefined);
  }

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== 'complete') return;
    void (async () => {
      const active = await listActiveTasks();
      const task = active.find((item) => item.activeTabId === tabId);
      if (!task) return;
      if (tab.url) {
        await log('debug', '任务标签页加载完成', task.id, {
          tabId,
          url: sanitizeUrlForLog(tab.url),
          status: task.status,
        });
      }
      await redeliverToActiveTab(task);
    })().catch(() => undefined);
  });

  chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
    void handleTabClosed(tabId, removeInfo.isWindowClosing).catch(() => undefined);
  });

  chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== WATCHDOG_ALARM) return;
    if (recovering) return;
    recovering = true;
    recoverActiveTasks()
      .catch(() => undefined)
      .finally(() => {
        recovering = false;
      });
  });

  chrome.runtime.onStartup.addListener(() => {
    void onBackgroundStartup();
  });
  chrome.runtime.onInstalled.addListener(() => {
    void onBackgroundStartup();
  });

  void onBackgroundStartup();

  console.info('[xianyu-agent] background service worker ready');
});
