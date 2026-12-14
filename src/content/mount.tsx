import { createRoot, type Root } from 'react-dom/client';
import { PublishWidget, WIDGET_CSS } from './float-status';

const HOST_ID = 'xianyu-agent-widget-host';

let root: Root | null = null;

/** 在 1688 页面注入唯一的铺货按钮（Shadow DOM 隔离宿主样式） */
export function mountPublishWidget(): (() => void) | null {
  if (document.getElementById(HOST_ID)) return null;

  const host = document.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = WIDGET_CSS;
  const container = document.createElement('div');
  shadow.append(style, container);
  document.documentElement.appendChild(host);

  root = createRoot(container);
  root.render(<PublishWidget />);

  return () => {
    root?.unmount();
    root = null;
    host.remove();
  };
}

export function isWidgetMounted(): boolean {
  return Boolean(document.getElementById(HOST_ID));
}
