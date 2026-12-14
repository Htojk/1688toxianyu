import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDbForTests } from '@/db/database';
import {
  ensurePendingMapping,
  filterMappings,
  findMappingByTaskId,
  listMappings,
  publishMapping,
  supplementMapping,
} from '@/db/mapping-repository';
import type { PublishTask } from '@/shared/types';

function makeTask(id: string): PublishTask {
  return {
    id,
    status: 'filling-xianyu',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sourceProduct: {
      sourceId: '888',
      sourceUrl: 'https://detail.1688.com/offer/888.html',
      title: `1688 商品 ${id}`,
      price: 12,
      mainImages: [],
      skuText: [],
      detailsText: '',
    },
    taobaoMatch: {
      url: 'https://item.taobao.com/item.htm?id=666',
      title: '淘宝同款',
      rank: 1,
      matchType: 'default-first-valid',
    },
    selectedImages: [],
    generatedContent: {
      title: `闲鱼标题 ${id}`,
      description: '这是一段生成的商品描述，长度符合要求。',
      price: 26.4,
      tags: ['闲置'],
      condition: '全新',
    },
    currentStep: 'filling-xianyu',
    retryCount: 0,
  };
}

beforeEach(async () => {
  resetDbForTests();
  const db = getDb();
  await db.open();
  await Promise.all([db.tasks.clear(), db.images.clear(), db.mappings.clear(), db.logs.clear()]);
});

describe('ensurePendingMapping', () => {
  it('按 taskId 幂等，只创建一条待发布映射', async () => {
    const task = makeTask('task-a');
    await getDb().tasks.put(task);
    const first = await ensurePendingMapping(task);
    const second = await ensurePendingMapping(task);

    expect(first.id).toBe(second.id);
    expect(first.status).toBe('pending-publish');
    expect(first.listingPrice).toBe(26.4);
    expect(first.source1688Id).toBe('888');
    expect(await listMappings()).toHaveLength(1);
  });
});

describe('publishMapping', () => {
  it('回填闲鱼链接，重复消息不会创建重复记录', async () => {
    const task = makeTask('task-b');
    await getDb().tasks.put(task);
    const pending = await ensurePendingMapping(task);

    const first = await publishMapping({
      taskId: task.id,
      xianyuUrl: 'https://www.goofish.com/item?id=123456&spm=x',
    });
    expect(first.mapping.status).toBe('published');
    expect(first.mapping.xianyuItemId).toBe('123456');
    expect(first.mapping.xianyuUrl).toBe('https://www.goofish.com/item?id=123456');

    const second = await publishMapping({
      taskId: task.id,
      xianyuUrl: 'https://www.goofish.com/item?id=123456',
    });
    expect(second.duplicated).toBe(true);
    expect(second.mapping.id).toBe(pending.id);

    const rows = await listMappings();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('published');
  });

  it('没有闲鱼商品 ID 时保持待补录状态', async () => {
    const task = makeTask('task-c');
    await getDb().tasks.put(task);
    await ensurePendingMapping(task);

    const result = await publishMapping({ taskId: task.id, method: 'manual' });
    expect(result.mapping.status).toBe('pending-publish');
    expect(result.mapping.xianyuUrl).toBeUndefined();
    expect(await findMappingByTaskId(task.id)).toBeTruthy();
  });
});

describe('supplementMapping', () => {
  it('校验链接并拒绝与其他映射的闲鱼 ID 冲突', async () => {
    const taskA = makeTask('task-d');
    const taskB = makeTask('task-e');
    await getDb().tasks.bulkPut([taskA, taskB]);
    const mappingA = await ensurePendingMapping(taskA);
    const mappingB = await ensurePendingMapping(taskB);

    const invalid = await supplementMapping(mappingA.id, { xianyuUrl: 'not-a-link' });
    expect(invalid.ok).toBe(false);

    const okA = await supplementMapping(mappingA.id, {
      xianyuUrl: 'https://www.goofish.com/item?id=777777',
    });
    expect(okA.ok).toBe(true);
    expect(okA.mapping?.status).toBe('published');

    const conflict = await supplementMapping(mappingB.id, {
      xianyuUrl: 'https://www.goofish.com/item?id=777777',
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.error).toContain('已关联');
  });
});

describe('filterMappings', () => {
  it('按闲鱼链接/商品 ID、1688 ID 和标题搜索', async () => {
    const task = makeTask('task-f');
    await getDb().tasks.put(task);
    const mapping = await ensurePendingMapping(task);
    await supplementMapping(mapping.id, { xianyuUrl: 'https://www.goofish.com/item?id=424242' });
    const rows = await listMappings();

    expect(filterMappings(rows, '424242')).toHaveLength(1);
    expect(filterMappings(rows, '888')).toHaveLength(1);
    expect(filterMappings(rows, 'task-f')).toHaveLength(1);
    expect(filterMappings(rows, '不存在的关键词')).toHaveLength(0);
    expect(filterMappings(rows, '')).toHaveLength(1);
  });
});
