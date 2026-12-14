import type { ProductMapping, PublishTask } from '@/shared/types';
import { computeSuggestedPrice } from '@/shared/validation';
import { extract1688Id, extractXianyuItemId, normalizeXianyuUrl } from '@/shared/url';
import { DEFAULT_SETTINGS } from '@/shared/constants';
import { getDb } from './database';

function nowIso(): string {
  return new Date().toISOString();
}

export async function listMappings(): Promise<ProductMapping[]> {
  return getDb().mappings.orderBy('createdAt').reverse().toArray();
}

export async function getMapping(id: string): Promise<ProductMapping | undefined> {
  return getDb().mappings.get(id);
}

export async function findMappingByXianyuItemId(itemId: string): Promise<ProductMapping | undefined> {
  return getDb().mappings.where('xianyuItemId').equals(itemId).first();
}

export async function findMappingByTaskId(taskId: string): Promise<ProductMapping | undefined> {
  return getDb().mappings.where('taskId').equals(taskId).first();
}

export async function saveMapping(mapping: ProductMapping): Promise<void> {
  await getDb().mappings.put(mapping);
}

/**
 * 进入闲鱼发布页时创建 pending-publish 映射。
 * 按 taskId 幂等：同一任务重复进入发布页不会产生多条记录。
 */
export async function ensurePendingMapping(task: PublishTask): Promise<ProductMapping> {
  const db = getDb();
  const existing = await db.mappings.where('taskId').equals(task.id).first();
  const content = task.generatedContent;
  const listingPrice =
    content?.price ??
    computeSuggestedPrice(task.sourceProduct.price, DEFAULT_SETTINGS.priceRule);
  const title = content?.title || task.sourceProduct.title;
  const taobaoUrl = task.taobaoMatch?.url;
  const sourcePrice = task.pricing?.unitCost ?? task.sourceProduct.price;
  if (existing) {
    if (existing.status !== 'pending-publish' || !content ||
        (existing.title === title && existing.listingPrice === listingPrice && existing.taobaoUrl === taobaoUrl &&
          existing.sourcePrice === sourcePrice)) return existing;
    const updated = { ...existing, title, listingPrice, sourcePrice, taobaoUrl, updatedAt: nowIso() };
    await db.mappings.put(updated);
    return updated;
  }

  const source1688Id =
    extract1688Id(task.sourceProduct.sourceUrl) || task.sourceProduct.sourceId || '';
  const mapping: ProductMapping = {
    id: crypto.randomUUID(),
    taskId: task.id,
    source1688Id,
    source1688Url: task.sourceProduct.sourceUrl,
    taobaoUrl,
    title,
    sourcePrice,
    listingPrice,
    status: 'pending-publish',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  await db.mappings.put(mapping);
  return mapping;
}

export interface PublishMappingInput {
  taskId?: string;
  mappingId?: string;
  xianyuItemId?: string;
  xianyuUrl?: string;
  method?: 'automatic' | 'manual';
}

export interface PublishMappingResult {
  mapping: ProductMapping;
  duplicated: boolean;
}

/**
 * 发布成功后回填闲鱼商品 ID / 链接。
 * 幂等规则（设计文档 8.1 / 10）：
 * - 有闲鱼商品 ID 时，以 `xianyuItemId` 唯一索引做 upsert；
 * - 重复消息不会创建重复记录；
 * - 自动捕获失败时保留 pending-publish，不做任何覆盖。
 */
export async function publishMapping(input: PublishMappingInput): Promise<PublishMappingResult> {
  const db = getDb();
  const itemIdFromUrl = input.xianyuUrl ? extractXianyuItemId(input.xianyuUrl) : null;
  const itemId = input.xianyuItemId || itemIdFromUrl || undefined;
  const normalizedUrl =
    (input.xianyuUrl ? normalizeXianyuUrl(input.xianyuUrl) : null) ??
    (itemId ? normalizeXianyuUrl(itemId) : null) ??
    undefined;

  return db.transaction('rw', db.mappings, async () => {
    let mapping: ProductMapping | undefined;
    if (input.mappingId) mapping = await db.mappings.get(input.mappingId);
    if (!mapping && itemId) {
      mapping = await db.mappings.where('xianyuItemId').equals(itemId).first();
    }
    if (!mapping && input.taskId) {
      const byTask = await db.mappings.where('taskId').equals(input.taskId).toArray();
      mapping = byTask.find((row) => row.status === 'pending-publish') ?? byTask[0];
    }
    if (!mapping && input.taskId) {
      const task = await getDb().tasks.get(input.taskId);
      if (task) mapping = await ensurePendingMapping(task);
    }

    if (!mapping) {
      throw new Error('找不到可回填的映射记录');
    }

    const duplicated = Boolean(itemId && mapping.xianyuItemId === itemId);
    const updated: ProductMapping = {
      ...mapping,
      xianyuItemId: itemId ?? mapping.xianyuItemId,
      xianyuUrl: normalizedUrl ?? mapping.xianyuUrl,
      status: itemId ? 'published' : mapping.status,
      updatedAt: nowIso(),
      notes:
        input.method === 'manual' && !itemId
          ? '人工补录：尚未填写闲鱼商品链接'
          : mapping.notes,
    };

    try {
      await db.mappings.put(updated);
      return { mapping: updated, duplicated };
    } catch (err) {
      // unique 索引冲突：说明同一闲鱼商品已存在另一条映射，改为更新已有记录
      if (itemId) {
        const existing = await db.mappings.where('xianyuItemId').equals(itemId).first();
        if (existing) {
          const merged: ProductMapping = {
            ...existing,
            xianyuUrl: normalizedUrl ?? existing.xianyuUrl,
            status: 'published',
            updatedAt: nowIso(),
          };
          await db.mappings.put(merged);
          return { mapping: merged, duplicated: true };
        }
      }
      throw err;
    }
  });
}

/** 发布捕获失败时，仅结束任务但映射保持 pending-publish（不伪造闲鱼链接） */
export async function keepPendingMapping(taskId: string): Promise<ProductMapping | undefined> {
  const db = getDb();
  const mapping = await db.mappings.where('taskId').equals(taskId).first();
  if (!mapping) return undefined;
  const updated: ProductMapping = { ...mapping, updatedAt: nowIso() };
  await db.mappings.put(updated);
  return updated;
}

export interface SupplementInput {
  xianyuUrl: string;
  xianyuItemId?: string;
}

export interface SupplementResult {
  ok: boolean;
  mapping?: ProductMapping;
  error?: string;
}

/** Side Panel 人工补录/编辑闲鱼链接，带 URL 与商品 ID 校验 */
export async function supplementMapping(mappingId: string, input: SupplementInput): Promise<SupplementResult> {
  const db = getDb();
  const mapping = await db.mappings.get(mappingId);
  if (!mapping) return { ok: false, error: '映射记录不存在' };

  const itemIdFromUrl = extractXianyuItemId(input.xianyuUrl);
  const itemId = input.xianyuItemId || itemIdFromUrl || undefined;
  if (!itemId) {
    return { ok: false, error: '无法从链接中解析出闲鱼商品 ID' };
  }
  const normalizedUrl = normalizeXianyuUrl(input.xianyuUrl) ?? normalizeXianyuUrl(itemId);
  if (!normalizedUrl) return { ok: false, error: '闲鱼链接格式不正确' };

  const conflict = await db.mappings.where('xianyuItemId').equals(itemId).first();
  if (conflict && conflict.id !== mappingId) {
    return { ok: false, error: `该闲鱼商品已关联到另一条映射（${conflict.title}）` };
  }

  const updated: ProductMapping = {
    ...mapping,
    xianyuItemId: itemId,
    xianyuUrl: normalizedUrl,
    status: 'published',
    updatedAt: nowIso(),
  };
  await db.mappings.put(updated);
  return { ok: true, mapping: updated };
}

export interface EditMappingInput {
  title?: string;
  source1688Url?: string;
  xianyuUrl?: string;
  taobaoUrl?: string;
  sourcePrice?: number;
  listingPrice?: number;
  status?: ProductMapping['status'];
  notes?: string;
}

/** 编辑映射的普通字段（不含任务采集数据覆盖以外的修复入口） */
export async function editMapping(mappingId: string, patch: EditMappingInput): Promise<SupplementResult> {
  const db = getDb();
  const mapping = await db.mappings.get(mappingId);
  if (!mapping) return { ok: false, error: '映射记录不存在' };

  const updated: ProductMapping = { ...mapping, updatedAt: nowIso() };
  if (patch.title !== undefined) updated.title = patch.title.trim().slice(0, 80) || mapping.title;
  if (patch.source1688Url !== undefined && patch.source1688Url.trim()) {
    const id = extract1688Id(patch.source1688Url.trim());
    if (!id) return { ok: false, error: '1688 链接格式不正确' };
    if (id !== mapping.source1688Id) {
      updated.source1688Id = id;
      updated.source1688Url = `https://detail.1688.com/offer/${id}.html`;
    }
  }
  if (patch.taobaoUrl !== undefined) {
    updated.taobaoUrl = patch.taobaoUrl.trim() || undefined;
  }
  if (patch.xianyuUrl !== undefined && patch.xianyuUrl.trim()) {
    const result = await supplementMapping(mappingId, { xianyuUrl: patch.xianyuUrl.trim() });
    if (!result.ok || !result.mapping) return result;
    return { ok: true, mapping: { ...result.mapping, ...updated, xianyuItemId: result.mapping.xianyuItemId, xianyuUrl: result.mapping.xianyuUrl, status: result.mapping.status } };
  }
  if (typeof patch.sourcePrice === 'number' && Number.isFinite(patch.sourcePrice) && patch.sourcePrice > 0) {
    updated.sourcePrice = Number(patch.sourcePrice.toFixed(2));
  }
  if (typeof patch.listingPrice === 'number' && Number.isFinite(patch.listingPrice) && patch.listingPrice > 0) {
    updated.listingPrice = Number(patch.listingPrice.toFixed(2));
  }
  if (patch.status && ['pending-publish', 'published', 'offline'].includes(patch.status)) {
    updated.status = patch.status;
  }
  if (patch.notes !== undefined) updated.notes = patch.notes.slice(0, 200);
  await db.mappings.put(updated);
  return { ok: true, mapping: updated };
}

export async function deleteMapping(mappingId: string): Promise<void> {
  await getDb().mappings.delete(mappingId);
}

/** 本地模糊搜索：闲鱼链接/商品 ID、1688 链接/ID、标题、淘宝链接 */
export function filterMappings(mappings: ProductMapping[], query: string): ProductMapping[] {
  const q = query.trim().toLowerCase();
  if (!q) return mappings;
  return mappings.filter((mapping) => {
    const haystack = [
      mapping.title,
      mapping.xianyuItemId,
      mapping.xianyuUrl,
      mapping.source1688Id,
      mapping.source1688Url,
      mapping.taobaoUrl,
      mapping.status,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export async function clearMappings(): Promise<void> {
  await getDb().mappings.clear();
}
