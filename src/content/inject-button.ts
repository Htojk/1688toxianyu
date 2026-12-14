import { is1688OfferUrl } from '@/adapters/alibaba-1688';
import { isWidgetMounted, mountPublishWidget } from './mount';

/**
 * 1688 商品页按钮注入。
 * - 只匹配 /offer/{id}.html 详情页；
 * - 同一页面只注入一个按钮（重复注入前检查宿主节点）；
 * - SPA 路由变化时自动清理/重新注入。
 */
export function init1688Button(): void {
  let cleanup: (() => void) | null = null;

  const ensure = () => {
    let match = false;
    try {
      match = is1688OfferUrl(new URL(location.href));
    } catch {
      match = false;
    }
    if (!match) {
      cleanup?.();
      cleanup = null;
      return;
    }
    if (!cleanup && !isWidgetMounted()) {
      cleanup = mountPublishWidget();
    }
  };

  ensure();
  setInterval(ensure, 2000);
}
