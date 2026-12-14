import { sendRuntimeMessage } from '@/shared/messages';

const HOST_ID = 'xianyu-agent-scout-entry';
let resetTimer: number | undefined;

const STYLE = `
:host { all: initial; }
.scout-entry {
  position: fixed;
  right: 20px;
  bottom: 176px;
  z-index: 2147483645;
  min-width: 104px;
  height: 38px;
  padding: 0 14px;
  border: 1px solid #ffd0b0;
  border-radius: 19px;
  background: #ffffff;
  color: #d25f00;
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.16);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
}
.scout-entry:hover { background: #fff5ee; border-color: #ff8a3d; }
.scout-entry:disabled { opacity: 0.75; cursor: default; }
`;

/** 在所有 1688 页面提供独立入口，不创建铺货任务，也不依赖商品详情页。 */
export function initScoutEntry(): void {
  if (document.getElementById(HOST_ID)) return;

  const host = document.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = STYLE;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'scout-entry';
  button.textContent = '自动选品';
  button.title = '直接打开闲鱼自动选品，无需先点击铺货';
  shadow.append(style, button);
  document.documentElement.appendChild(host);

  button.addEventListener('click', async () => {
    if (resetTimer !== undefined) window.clearTimeout(resetTimer);
    button.disabled = true;
    button.textContent = '正在打开…';
    const response = await sendRuntimeMessage<{ fallback?: boolean; message?: string }>({
      type: 'OPEN_AUTO_SELECT',
    });
    if (response.ok && !response.data?.fallback) {
      button.textContent = '选品已打开';
    } else {
      button.textContent = response.ok
        ? '请点扩展图标'
        : '打开失败，重试';
      button.title = response.ok
        ? response.data?.message ?? '请点击浏览器工具栏的插件图标'
        : response.error.message;
    }
    resetTimer = window.setTimeout(() => {
      button.disabled = false;
      button.textContent = '自动选品';
    }, response.ok && !response.data?.fallback ? 1400 : 2600);
  });
}
