import { getDb, type LogRecord } from './database';

export type LogLevel = LogRecord['level'];

export async function appendLog(entry: Omit<LogRecord, 'id' | 'at'> & { at?: string }): Promise<void> {
  try {
    await getDb().logs.add({
      ...entry,
      at: entry.at ?? new Date().toISOString(),
    });
  } catch {
    // 日志失败不影响主流程
  }
}

export async function listLogs(taskId?: string, limit = 100): Promise<LogRecord[]> {
  const db = getDb();
  let rows: LogRecord[];
  if (taskId) {
    rows = await db.logs.where('taskId').equals(taskId).reverse().sortBy('at');
  } else {
    rows = await db.logs.orderBy('at').reverse().toArray();
  }
  return rows.slice(0, limit);
}

export async function clearLogs(): Promise<void> {
  await getDb().logs.clear();
}

export async function pruneLogs(keep = 500): Promise<void> {
  const db = getDb();
  const count = await db.logs.count();
  if (count <= keep) return;
  const rows = await db.logs.orderBy('id').toArray();
  const remove = rows.slice(0, count - keep);
  await db.logs.bulkDelete(remove.map((row) => row.id!).filter(Boolean));
}
