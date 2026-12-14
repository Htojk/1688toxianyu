import { defineContentScript } from 'wxt/utils/define-content-script';
import { mountAdapterContentScript } from '@/content/adapter-runtime';
import { taobaoDetailAdapter } from '@/adapters/taobao-detail';
import { isTaobaoDetailUrl } from '@/shared/url';

export default defineContentScript({
  matches: [
    'https://item.taobao.com/*',
    'https://detail.tmall.com/*',
    'https://item.tmall.com/*',
    'https://chaoshi.detail.tmall.com/*',
    'https://world.taobao.com/item/*',
  ],
  runAt: 'document_idle',
  main() {
    mountAdapterContentScript({
      site: 'taobao-detail',
      matches: (url) => isTaobaoDetailUrl(url.href),
      waitUntilReady: (signal) => taobaoDetailAdapter.waitUntilReady(signal),
      execute: (task, context, signal) => taobaoDetailAdapter.execute({
        context, sourceProduct: task.sourceProduct, taobaoMatch: task.taobaoMatch,
      }, signal),
    });
  },
});
