/**
 * 通用 DOM 查询/等待工具。选择器全部来自 selectors.ts，业务代码中不写裸选择器。
 */

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
  signal?: AbortSignal;
}

export class PageDomError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly detail?: string,
  ) {
    super(message);
    this.name = 'PageDomError';
  }
}

export function abortError(message = '操作已取消'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

export function isVisible(el: Element | null | undefined): boolean {
  if (!el) return false;
  const element = el as HTMLElement;
  if (!(element as HTMLElement).isConnected) return false;
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function queryFirst<T extends Element = Element>(
  root: ParentNode,
  selectors: readonly string[],
): T | null {
  for (const selector of selectors) {
    const found = root.querySelector<T>(selector);
    if (found) return found;
  }
  return null;
}

export function queryAll<T extends Element = Element>(
  root: ParentNode,
  selectors: readonly string[],
): T[] {
  const result = new Set<T>();
  for (const selector of selectors) {
    root.querySelectorAll<T>(selector).forEach((el) => result.add(el));
  }
  return [...result];
}

export function findByText<T extends Element = HTMLElement>(
  root: ParentNode,
  selectors: readonly string[],
  texts: readonly string[],
): T | null {
  const candidates = queryAll<T>(root, selectors);
  for (const element of candidates) {
    const text = (element.textContent ?? '').trim();
    if (texts.some((t) => text.includes(t))) return element;
  }
  // 兜底：在限制范围内扫描所有按钮/页签的文本
  if (texts.length > 0) {
    const fallback = root.querySelectorAll<T>('button, a, li, span, div');
    for (const element of fallback) {
      const text = (element.textContent ?? '').trim();
      if (text.length > 0 && text.length <= 20 && texts.some((t) => text.includes(t))) {
        return element;
      }
    }
  }
  return null;
}

/** 统计一组选择器命中的元素数量，用于失败诊断（脱敏，不含页面文本） */
export function countSelectors(root: ParentNode, selectors: readonly string[]): number {
  return queryAll(root, selectors).length;
}

export function selectorDiagnostics(
  root: ParentNode,
  groups: Record<string, { selectors: readonly string[] }>,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, group] of Object.entries(groups)) {
    try {
      result[key] = countSelectors(root, group.selectors);
    } catch {
      result[key] = -1;
    }
  }
  return result;
}

export async function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 轮询等待条件为真；默认 20 秒超时。支持 AbortSignal。 */
export async function waitFor<T>(
  probe: () => T | null | undefined | false,
  options: WaitOptions & { errorCode?: string; errorMessage?: string } = {},
): Promise<T> {
  const { timeoutMs = 20000, intervalMs = 250, signal, errorCode, errorMessage } = options;
  const startedAt = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    throwIfAborted(signal);
    const value = probe();
    if (value) return value;
    if (Date.now() - startedAt > timeoutMs) {
      throw new PageDomError(errorMessage ?? '等待页面元素超时', errorCode ?? 'WAIT_TIMEOUT');
    }
    await delay(intervalMs);
  }
}

/** 滚动页面以触发懒加载 */
export async function scrollByScreens(count: number, signal?: AbortSignal): Promise<void> {
  for (let i = 0; i < count; i++) {
    throwIfAborted(signal);
    window.scrollBy(0, Math.max(window.innerHeight * 0.9, 600));
    await delay(500);
  }
}

export function textOf(el: Element | null | undefined): string {
  if (!el) return '';
  if (el instanceof HTMLMetaElement) return (el.content ?? '').trim();
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * React 受控输入框需要调用原生 setter 并派发事件，普通赋值不会更新组件状态。
 */
export function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** contenteditable 描述框写入 */
export function setContentEditableValue(el: HTMLElement, value: string): void {
  el.focus();
  el.textContent = value;
  el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64] = dataUrl.split(',');
  const mime = header?.match(/data:([^;]+)/)?.[1] ?? 'application/octet-stream';
  const binary = atob(base64 ?? '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}
