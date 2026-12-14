import type { AppSettings, SiteKey, TaobaoSearchProgress } from '@/shared/types';
import { isVisible, queryAll } from '@/shared/dom';

/** 统一页面适配器接口（设计文档 6.2） */
export interface PageAdapter<TInput, TOutput> {
  site: SiteKey;
  matches(url: URL): boolean;
  waitUntilReady(signal: AbortSignal): Promise<void>;
  execute(input: TInput, signal: AbortSignal): Promise<TOutput>;
}

export interface AdapterImagePayload {
  id: string;
  url: string;
  dataUrl: string;
  mime: string;
}

export interface AdapterContext {
  taskId: string;
  log(message: string, detail?: unknown): void;
  reportTaobaoSearchProgress?(progress: TaobaoSearchProgress, imageIndex?: number): void;
  fetchImage(url: string): Promise<{ dataUrl: string; mime: string } | null>;
  getSettings(): Promise<AppSettings>;
  getTaskImages(): Promise<AdapterImagePayload[]>;
}

export class AdapterError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly detail?: string,
    public readonly selectorsTried?: Record<string, number>,
    public readonly retryable = true,
  ) {
    super(message);
    this.name = 'AdapterError';
  }
}

export interface GateCheckResult {
  loginGate: boolean;
  captchaGate: boolean;
}

interface GateGroup {
  selectors: readonly string[];
  textMatches?: readonly string[];
  textSelectors?: readonly string[];
}

export function detectGates(
  root: ParentNode,
  groups: {
    loginGate?: GateGroup;
    captchaGate?: GateGroup;
  },
): GateCheckResult {
  const detect = (group?: GateGroup) => {
    if (!group) return false;
    const elements = queryAll(root, group.selectors);
    if (elements.some((el) => isVisible(el))) return true;
    const texts = group.textMatches;
    if (texts?.length) {
      const candidates = queryAll(root, group.textSelectors ?? ['button', 'div', 'span', 'p']);
      if (group.textSelectors) {
        return candidates.some((el) =>
          isVisible(el) && texts.some((text) => el.textContent?.includes(text)),
        );
      }
      const text = candidates.map((el) => (el.textContent ?? '').trim()).join(' ');
      return texts.some((t) => text.includes(t));
    }
    return false;
  };
  return {
    loginGate: detect(groups.loginGate),
    captchaGate: detect(groups.captchaGate),
  };
}

export function selectorsDiagnostics(
  root: ParentNode,
  groups: Record<string, unknown>,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, group] of Object.entries(groups)) {
    const selectors =
      group && typeof group === 'object' && Array.isArray((group as { selectors?: unknown }).selectors)
        ? ((group as { selectors: readonly string[] }).selectors)
        : null;
    // 非选择器组（例如文本标记数组）不参与诊断
    if (!selectors) continue;
    try {
      result[key] = queryAll(root, selectors).length;
    } catch {
      result[key] = -1;
    }
  }
  return result;
}
