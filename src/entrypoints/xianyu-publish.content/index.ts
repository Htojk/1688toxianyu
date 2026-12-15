import { defineContentScript } from 'wxt/utils/define-content-script';
import { AdapterError } from '@/adapters/adapter';
import { detectPublishSuccess, isGoofishUrl, xianyuPublishAdapter } from '@/adapters/xianyu-publish';
import { mountAdapterContentScript } from '@/content/adapter-runtime';
import { delay, isVisible, queryAll, textOf } from '@/shared/dom';
import { sendRuntimeMessage, type ApiResponse } from '@/shared/messages';
import { meetsPriceFloor } from '@/shared/pricing';
import { SELECTORS } from '@/shared/selectors';

/**
 * 闲鱼发布页：填充与“发布成功”检测。
 *
 * 自动发布开关关闭时只监听人工发布结果；开关开启时，由后台明确下发
 * AUTO_PUBLISH_TASK 后才会点击页面上的最终发布按钮。
 */

let watcherTaskId: string | null = null;
let watcherTimer: number | null = null;

function stopWatcher(): void {
  if (watcherTimer !== null) {
    clearInterval(watcherTimer);
    watcherTimer = null;
  }
  watcherTaskId = null;
}

function startPublishWatcher(taskId: string): void {
  if (watcherTaskId === taskId) return;
  stopWatcher();
  watcherTaskId = taskId;

  const check = async () => {
    const success = detectPublishSuccess(document, location.href);
    if (success && watcherTaskId === taskId) {
      stopWatcher();
      await sendRuntimeMessage({
        type: 'LISTING_PUBLISHED',
        taskId,
        xianyuItemId: success.itemId,
        xianyuUrl: success.url,
        method: 'automatic',
      });
    }
  };

  void check();
  watcherTimer = window.setInterval(() => void check(), 2000);
  // 最多监听 40 分钟，避免页面长期驻留时无限轮询
  window.setTimeout(() => {
    if (watcherTaskId === taskId) stopWatcher();
  }, 40 * 60 * 1000);
}

export function findAutoPublishControl(doc: Document = document): HTMLElement | undefined {
  const { submitButton } = SELECTORS.xianyuPublish;
  const labels = new Set(['发布', '确认发布', '立即发布']);
  return queryAll<HTMLElement>(doc, [...submitButton.selectors, 'button', '[role="button"]'])
    .filter((element) =>
      isVisible(element) &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      !element.matches(':disabled, [aria-disabled="true"]'),
    )
    .find((element) => labels.has(textOf(element).replace(/\s+/gu, '')));
}

async function clickPublishForAutomation(taskId: string): Promise<{ clicked: true }> {
  startPublishWatcher(taskId);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (detectPublishSuccess(document, location.href)) return { clicked: true };
    const control = findAutoPublishControl(document);
    if (control) {
      control.scrollIntoView({ block: 'center' });
      const marked = await sendRuntimeMessage({ type: 'AUTO_PUBLISH_CLICKED', taskId });
      if (!marked.ok) {
        throw new AdapterError('XIANYU_AUTO_PUBLISH_FAILED', marked.error.message || '自动发布状态同步失败。');
      }
      control.click();
      void sendRuntimeMessage({
        type: 'CONTENT_LOG',
        taskId,
        message: '自动发布开关已开启，插件已点击闲鱼发布按钮',
      });
      return { clicked: true };
    }
    await delay(300);
  }
  throw new AdapterError('XIANYU_AUTO_PUBLISH_UNAVAILABLE', '未找到可点击的闲鱼发布按钮，请检查登录、验证码或发布页状态。');
}

export default defineContentScript({
  matches: ['https://*.goofish.com/*'],
  runAt: 'document_idle',
  main() {
    chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
      const request = message as { type?: unknown; taskId?: unknown };
      if (request?.type !== 'AUTO_PUBLISH_TASK' || typeof request.taskId !== 'string') return false;
      clickPublishForAutomation(request.taskId)
        .then((data) => sendResponse({ ok: true, data } satisfies ApiResponse))
        .catch((error) => sendResponse({
          ok: false,
          error: {
            code: error instanceof AdapterError ? error.code : 'XIANYU_AUTO_PUBLISH_FAILED',
            message: error instanceof Error ? error.message : String(error),
            retryable: true,
          },
        } satisfies ApiResponse));
      return true;
    });

    mountAdapterContentScript({
      site: 'xianyu-publish',
      matches: isGoofishUrl,
      waitUntilReady: (signal) => xianyuPublishAdapter.waitUntilReady(signal),
      execute: (task, context, signal) => {
        if (!task.generatedContent) {
          throw new AdapterError(
            'MISSING_GENERATED_CONTENT',
            '任务缺少生成的闲鱼文案，请先在侧边栏重试生成文案步骤',
          );
        }
        if (!task.pricing || !meetsPriceFloor(task.generatedContent.price, task.pricing)) {
          throw new AdapterError('PRICING_INPUT_REQUIRED', '任务需要按单件成本和运费重新核算售价，请在侧边栏重试。');
        }
        return xianyuPublishAdapter.execute({ content: task.generatedContent, expectedImages: task.selectedImages.length, context }, signal);
      },
      onAfterExecute: (task) => {
        startPublishWatcher(task.id);
      },
      onWatchPublish: (taskId) => {
        startPublishWatcher(taskId);
      },
    });
  },
});
