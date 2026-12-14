import { describe, expect, it } from 'vitest';
import { csvEscape, mappingsToCsv } from '@/shared/csv';
import type { ProductMapping } from '@/shared/types';

const mapping: ProductMapping = {
  id: 'm1',
  taskId: 't1',
  xianyuItemId: '555',
  xianyuUrl: 'https://www.goofish.com/item?id=555',
  source1688Id: '123',
  source1688Url: 'https://detail.1688.com/offer/123.html',
  taobaoUrl: 'https://item.taobao.com/item.htm?id=9',
  title: '标题,带逗号"和引号"',
  sourcePrice: 10,
  listingPrice: 25.5,
  status: 'published',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('csvEscape', () => {
  it('仅在必要时加引号并转义内部引号', () => {
    expect(csvEscape('plain')).toBe('plain');
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape('line\nbreak')).toBe('"line\nbreak"');
  });
});

describe('mappingsToCsv', () => {
  it('输出 BOM、中文表头和转义后的数据行', () => {
    const csv = mappingsToCsv([mapping]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('闲鱼商品ID');
    expect(csv).toContain('"标题,带逗号""和引号"""');
    expect(csv.split('\r\n')).toHaveLength(2);
  });

  it('空列表也包含表头', () => {
    const csv = mappingsToCsv([]);
    expect(csv.replace('﻿', '')).toContain('闲鱼链接');
    expect(csv.split('\r\n')).toHaveLength(1);
  });
});
