import { defineContentScript } from 'wxt/utils/define-content-script';
import { mountAdapterContentScript } from '@/content/adapter-runtime';
import { isTaobaoSearchPage, taobaoImageSearchAdapter } from '@/adapters/taobao-image-search';

export default defineContentScript({
  matches: ['https://s.taobao.com/*'],
  runAt: 'document_idle',
  main() {
    mountAdapterContentScript({
      site: 'taobao-image-search',
      matches: isTaobaoSearchPage,
      waitUntilReady: (signal) => taobaoImageSearchAdapter.waitUntilReady(signal),
      execute: (task, context, signal) =>
        taobaoImageSearchAdapter.execute({
          sourceProduct: task.sourceProduct, context, startIndex: task.searchStartIndex, nextPage: task.taobaoNextPage,
        }, signal),
    });
  },
});
