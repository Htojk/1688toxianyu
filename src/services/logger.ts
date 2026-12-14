import { appendLog, type LogLevel } from '@/db/log-repository';
import { sanitizeUrlForLog } from '@/shared/url';

function detailToString(detail: unknown): string | undefined {
  if (detail === undefined || detail === null) return undefined;
  if (typeof detail === 'string') return detail.slice(0, 2000);
  try {
    return JSON.stringify(detail).slice(0, 2000);
  } catch {
    return String(detail).slice(0, 2000);
  }
}

export async function log(
  level: LogLevel,
  message: string,
  taskId?: string,
  detail?: unknown,
): Promise<void> {
  await appendLog({ level, message: message.slice(0, 500), taskId, detail: detailToString(detail) });
}

/** 记录页面 URL 时不保留查询参数中的敏感值 */
export function describeUrl(url: string): string {
  return sanitizeUrlForLog(url);
}
