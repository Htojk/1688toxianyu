import { defineContentScript } from 'wxt/utils/define-content-script';
import { AdapterError } from '@/adapters/adapter';
import { detectPublishSuccess, isGoofishUrl, xianyuPublishAdapter } from '@/adapters/xianyu-publish';
import { mountAdapterContentScript } from '@/content/adapter-runtime';
import { sendRuntimeMessage } from '@/shared/messages';
import { meetsPriceFloor } from '@/shared/pricing';

/**
 * 闲鱼发布页：填充与“发布成功”检测。
 *
 * 注意：这里只监听 URL / 成功提示，从不点击发布按钮。
 * 用户在闲鱼页面人工点击发布后，插件捕获商品链接并回写映射。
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

export default defineContentScript({
  matches: ['https://*.goofish.com/*'],
  runAt: 'document_idle',
  main() {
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
