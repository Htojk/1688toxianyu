import { defineContentScript } from 'wxt/utils/define-content-script';
import { init1688Button } from '@/content/inject-button';

export default defineContentScript({
  matches: ['https://*.1688.com/offer/*'],
  runAt: 'document_idle',
  main() {
    init1688Button();
  },
});
