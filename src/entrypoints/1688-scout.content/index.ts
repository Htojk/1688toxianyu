import { defineContentScript } from 'wxt/utils/define-content-script';
import { scan1688ScoutPage } from '@/adapters/alibaba-1688-scout';
import { initScoutEntry } from '@/content/inject-scout-button';
import type { ApiResponse } from '@/shared/messages';

export default defineContentScript({
  matches: ['https://*.1688.com/*'],
  runAt: 'document_idle',
  main() {
    initScoutEntry();
    chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
      if (
        !message ||
        typeof message !== 'object' ||
        (message as { type?: unknown }).type !== 'SCOUT_SCAN_PAGE'
      ) {
        return false;
      }
      const request = message as {
        mode?: unknown;
        offerId?: unknown;
      };
      if (request.mode !== 'search' && request.mode !== 'detail') {
        sendResponse({
          ok: false,
          error: { code: 'INVALID_SCOUT_MODE', message: '选品页面扫描模式无效' },
        } satisfies ApiResponse);
        return false;
      }
      const offerId = typeof request.offerId === 'string' ? request.offerId : undefined;
      scan1688ScoutPage(request.mode, offerId)
        .then((data) => sendResponse({ ok: true, data } satisfies ApiResponse))
        .catch((error) => {
          sendResponse({
            ok: false,
            error: {
              code: 'SCOUT_SCAN_FAILED',
              message: error instanceof Error ? error.message : String(error),
              retryable: true,
            },
          } satisfies ApiResponse);
        });
      return true;
    });
  },
});
