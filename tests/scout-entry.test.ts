import { afterEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { initScoutEntry } from '@/content/inject-scout-button';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;

afterEach(() => {
  if (originalDocument) {
    (globalThis as Record<string, unknown>).document = originalDocument;
  } else {
    delete (globalThis as Record<string, unknown>).document;
  }
  if (originalWindow) {
    (globalThis as Record<string, unknown>).window = originalWindow;
  } else {
    delete (globalThis as Record<string, unknown>).window;
  }
});

describe('1688 自动选品独立入口', () => {
  it('页面无需铺货即可注入按钮，点击只打开选品而不创建任务', async () => {
    const win = new Window({
      url: 'https://s.1688.com/selloffer/offer_search.htm?keywords=白钢篆刻刀&charset=utf8',
    });
    (globalThis as Record<string, unknown>).window = win;
    (globalThis as Record<string, unknown>).document = win.document;

    const sendMessage = vi.fn(async () => ({ ok: true, data: {} }));
    (vi.mocked(chrome.runtime) as unknown as { sendMessage: typeof sendMessage }).sendMessage = sendMessage;

    initScoutEntry();
    const host = win.document.getElementById('xianyu-agent-scout-entry');
    const button = host?.shadowRoot?.querySelector('.scout-entry') as unknown as {
      textContent: string | null;
      title: string;
      disabled: boolean;
      click: () => void;
    } | null;
    expect(button?.textContent).toBe('自动选品');
    expect(button?.title).toContain('无需先点击铺货');

    button?.click();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage).toHaveBeenCalledWith({ type: 'OPEN_AUTO_SELECT' });
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'START_TASK' }));
    await vi.waitFor(() => expect(button?.textContent).toBe('选品已打开'));
  });
});
