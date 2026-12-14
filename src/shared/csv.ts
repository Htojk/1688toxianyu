import type { ProductMapping } from './types';

/** CSV 字段转义（逗号、引号、换行） */
export function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

const CSV_HEADERS = [
  '闲鱼商品ID',
  '闲鱼链接',
  '1688商品ID',
  '1688链接',
  '淘宝商品链接',
  '商品标题',
  '1688价格',
  '闲鱼售价',
  '状态',
  '创建时间',
  '更新时间',
] as const;

export function mappingsToCsv(mappings: ProductMapping[]): string {
  const lines = [CSV_HEADERS.join(',')];
  for (const mapping of mappings) {
    lines.push(
      [
        mapping.xianyuItemId ?? '',
        mapping.xianyuUrl ?? '',
        mapping.source1688Id,
        mapping.source1688Url,
        mapping.taobaoUrl ?? '',
        mapping.title,
        mapping.sourcePrice.toFixed(2),
        mapping.listingPrice.toFixed(2),
        mapping.status,
        mapping.createdAt,
        mapping.updatedAt,
      ]
        .map(csvEscape)
        .join(','),
    );
  }
  // 带 BOM，便于 Excel 正确识别中文
  return `﻿${lines.join('\r\n')}`;
}
