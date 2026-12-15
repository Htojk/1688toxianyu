import { getTask, listActiveTasks, saveTask } from '@/db/task-repository';
import { cleanupOldImages } from '@/db/task-repository';
import { ERRORS, TAB_STEP_STATUSES } from '@/shared/constants';
import { sendTabMessage } from '@/shared/messages';
import type { PublishTask, TaskStatus } from '@/shared/types';
import { log } from '@/services/logger';
import { persistTaskSummary } from '@/services/task-store';
import { advanceTask, complete1688ReviewCollection, completeReviewAttempt, failTask, sendExecuteStep, withOrchestratorLock } from './steps';
import { applyEvent } from './task-machine';

/**
 * 恢复器：Service Worker 休眠、Chrome 重启、页面刷新后，
 * 根据持久化状态把任务接续到当前步骤。
 *
 * 策略：
 * - 等待页面结果的步骤：若标签页仍在且内容脚本存活，重新下发执行指令；
 *   标签页丢失则重新打开（重试当前步骤）。
 * - 本地计算步骤（生成文案/保存映射）：直接重新推进。
 * - 等待人工确认发布：只重新监听发布结果，不重复填写。
 * - 超过步骤截止时间：标记失败，保留重试入口，不静默重开页面。
 */

const REDELIVER_IDLE_MS = 45_000;

function isWaitingTab(status: TaskStatus): boolean {
  return TAB_STEP_STATUSES.includes(status);
}

async function tabExists(tabId?: number): Promise<boolean> {
  if (tabId === undefined) return false;
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

export async function redeliverToActiveTab(task: PublishTask): Promise<boolean> {
  if (task.activeTabId === undefined) return false;
  if (task.status === 'waiting-confirmation') {
    return (await sendTabMessage(task.activeTabId, { type: 'WATCH_PUBLISH', taskId: task.id })).ok;
  }
  if (!isWaitingTab(task.status)) return false;
  return sendExecuteStep(task.activeTabId, task);
}

async function failTimedOut(task: PublishTask): Promise<void> {
  await withOrchestratorLock(async () => {
    const current = await getTask(task.id);
    if (!current || current.status !== task.status) return;
    if (!current.stepDeadline || Date.now() <= current.stepDeadline) return;
    if (current.status === 'collecting-1688-reviews') {
      await complete1688ReviewCollection(
        current,
        undefined,
        '等待 1688 用户评价图超时，已继续用淘宝买家秀补图。',
      );
      return;
    }
    if (current.status === 'collecting-reviews') {
      await completeReviewAttempt(current, '等待商品详情或评价列表超时。');
      return;
    }
    if (current.status === 'searching-taobao' && current.taobaoReviewAttempts?.length) {
      await failTask(current, { code: ERRORS.STEP_TIMEOUT, message: '等待补充图搜结果超时。' });
      return;
    }
    const result = applyEvent(current, {
      type: 'FAIL',
      error: {
        code: ERRORS.STEP_TIMEOUT,
        message: '页面步骤等待超时。请确认页面已加载/已登录后，在侧边栏点击重试当前步骤。',
        step: current.status,
        retryable: true,
        at: new Date().toISOString(),
      },
    });
    if (result.changed) {
      await saveTask(result.task);
      await persistTaskSummary(result.task);
      await log('error', '步骤超时，任务已标记失败', result.task.id, { step: task.status });
    }
  });
}

export async function recoverActiveTasks(): Promise<void> {
  const tasks = await listActiveTasks();
  for (const task of tasks) {
    try {
      if (task.status === 'waiting-confirmation') {
        if (task.automation?.autoPublish && !task.autoPublishRequested) {
          void advanceTask(task.id);
          continue;
        }
        if (await tabExists(task.activeTabId)) {
          await redeliverToActiveTab(task);
        }
        continue;
      }
      if (task.status === 'generating-copy' || task.status === 'calculating-price' ||
          task.status === 'saving-mapping' || task.status === 'created' || task.status === 'collecting-1688') {
        void advanceTask(task.id);
        continue;
      }
      if (!isWaitingTab(task.status)) continue;

      if (task.stepDeadline && Date.now() > task.stepDeadline) {
        await failTimedOut(task);
        continue;
      }
      if (await tabExists(task.activeTabId)) {
        const idleFor = Date.now() - new Date(task.updatedAt).getTime();
        if (idleFor < REDELIVER_IDLE_MS) continue;
        const delivered = await redeliverToActiveTab(task);
        if (!delivered) {
          await log('warn', '标签页存在但页面脚本未响应，等待人工重试', task.id, { tabId: task.activeTabId });
        }
        continue;
      }
      // 标签页已关闭：重新打开当前步骤页面
      await log('warn', '页面标签页已关闭，重新打开当前步骤', task.id, { status: task.status });
      void advanceTask(task.id);
    } catch (err) {
      await log('warn', '恢复任务时出现异常', task.id, String(err));
    }
  }
}

export async function onBackgroundStartup(): Promise<void> {
  try {
    await cleanupOldImages();
  } catch (err) {
    await log('warn', '清理临时图片失败', undefined, String(err));
  }
  await recoverActiveTasks();
}
