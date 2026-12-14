import { defineContentScript } from 'wxt/utils/define-content-script';
import { is1688OfferUrl } from '@/adapters/alibaba-1688';
import { alibaba1688ReviewsAdapter } from '@/adapters/alibaba-1688-reviews';
import { mountAdapterContentScript } from '@/content/adapter-runtime';
import { init1688Button } from '@/content/inject-button';

export default defineContentScript({
  matches: ['https://*.1688.com/offer/*'],
  runAt: 'document_idle',
  main() {
    init1688Button();
    mountAdapterContentScript({
      site: '1688',
      matches: (url) => is1688OfferUrl(url),
      waitUntilReady: (signal) => alibaba1688ReviewsAdapter.waitUntilReady(signal),
      execute: (_task, _context, signal) => alibaba1688ReviewsAdapter.execute(null, signal),
    });
  },
});
