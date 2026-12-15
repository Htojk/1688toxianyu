import { ACTIVE_STATUSES } from '@/shared/constants';
import type { PublishTask, SelectedImageRecord, TaskSummary } from '@/shared/types';
import { getDb } from './database';

export async function saveTask(task: PublishTask, images?: SelectedImageRecord[]): Promise<void> {
  const db = getDb();
  if (!images) {
    await db.tasks.put(task);
    return;
  }
  await db.transaction('rw', db.tasks, db.images, async () => {
    await db.images.where('taskId').equals(task.id).delete();
    await db.images.bulkPut(images);
    await db.tasks.put(task);
  });
}

export async function getTask(taskId: string): Promise<PublishTask | undefined> {
  return getDb().tasks.get(taskId);
}

export async function listTasks(limit = 50): Promise<PublishTask[]> {
  const all = await getDb().tasks.orderBy('updatedAt').reverse().toArray();
  return all.slice(0, limit);
}

export async function listActiveTasks(): Promise<PublishTask[]> {
  const all = await getDb().tasks.toArray();
  return all
    .filter((task) => ACTIVE_STATUSES.includes(task.status))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

export async function deleteTask(taskId: string): Promise<void> {
  const db = getDb();
  await db.transaction('rw', db.tasks, db.images, async () => {
    await db.tasks.delete(taskId);
    const imageIds = await db.images.where('taskId').equals(taskId).primaryKeys();
    await db.images.bulkDelete(imageIds);
  });
}

export async function cleanupOldImages(maxAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
  const cutoff = new Date(Date.now() - maxAgeMs).toISOString();
  const db = getDb();
  const stale = await db.images.where('createdAt').below(cutoff).toArray();
  if (stale.length) await db.images.bulkDelete(stale.map((item) => item.id));
  return stale.length;
}

export function summarizeTask(task: PublishTask): TaskSummary {
  return {
    id: task.id,
    status: task.status,
    currentStep: task.currentStep,
    currentStepLabel: task.currentStepLabel,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    sourceTitle: task.sourceProduct.title,
    sourceUrl: task.sourceProduct.sourceUrl,
    sourcePrice: task.sourceProduct.price,
    automation: task.automation,
    taobaoUrl: task.taobaoMatch?.url,
    taobaoReviewAttempts: task.taobaoReviewAttempts,
    taobaoSearchImageUrl: task.taobaoSearchImageUrl,
    imageCount: task.selectedImages.length,
    reviewCount: task.reviewCount,
    generatedContent: task.generatedContent,
    pricing: task.pricing,
    lastError: task.lastError,
    failedStep: task.failedStep,
    warnings: task.warnings,
    mappingId: task.mappingId,
    xianyuListing: task.xianyuListing,
  };
}

export async function clearImagesCache(): Promise<void> {
  await getDb().images.clear();
}

export async function clearTasksAndImages(): Promise<void> {
  const db = getDb();
  await db.transaction('rw', db.tasks, db.images, async () => {
    await db.tasks.clear();
    await db.images.clear();
  });
}
