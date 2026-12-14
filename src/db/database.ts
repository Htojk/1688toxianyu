import Dexie, { type EntityTable } from 'dexie';
import { DB_NAME } from '@/shared/constants';
import type { PublishTask, ProductMapping, SelectedImageRecord } from '@/shared/types';

export interface LogRecord {
  id?: number;
  taskId?: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  detail?: string;
  /** 失败页面截图（dataURL，仅本地保存，默认关闭） */
  screenshot?: string;
  at: string;
}

export type AgentDatabase = Dexie & {
  tasks: EntityTable<PublishTask, 'id'>;
  images: EntityTable<SelectedImageRecord, 'id'>;
  mappings: EntityTable<ProductMapping, 'id'>;
  logs: EntityTable<LogRecord, 'id'>;
};

let database: AgentDatabase | null = null;

export function getDb(): AgentDatabase {
  if (database) return database;
  const db = new Dexie(DB_NAME) as AgentDatabase;
  db.version(1).stores({
    tasks: 'id, status, updatedAt, createdAt',
    images: 'id, taskId, kind, createdAt',
    mappings: 'id, &xianyuItemId, source1688Id, taskId, status, createdAt, updatedAt',
    logs: '++id, taskId, at, level',
  });
  database = db;
  return db;
}

/** 测试使用：注入 fake-indexeddb 或重置单例 */
export function resetDbForTests(): void {
  database = null;
}
