import { STORAGE_KEYS } from '@/shared/constants';
import type { PublishTask, TaskSummary } from '@/shared/types';
import { summarizeTask } from '@/db/task-repository';

/** 把任务摘要写入 chrome.storage.local，供 Side Panel 订阅（后台休眠后可恢复 UI） */
export async function persistTaskSummary(task: PublishTask): Promise<TaskSummary> {
  const summary = summarizeTask(task);
  await chrome.storage.local.set({
    [STORAGE_KEYS.activeTaskSummary]: summary,
    [STORAGE_KEYS.lastTaskId]: task.id,
  });
  return summary;
}

export async function readTaskSummary(): Promise<TaskSummary | null> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.activeTaskSummary);
  return (stored[STORAGE_KEYS.activeTaskSummary] as TaskSummary | undefined) ?? null;
}

export async function notifySourceTab(task: PublishTask): Promise<void> {
  if (!task.sourceTabId) return;
  const summary = summarizeTask(task);
  try {
    await chrome.tabs.sendMessage(task.sourceTabId, {
      type: 'TASK_UPDATE',
      taskId: task.id,
      summary,
    });
  } catch {
    // 1688 标签页可能已关闭，忽略
  }
}
