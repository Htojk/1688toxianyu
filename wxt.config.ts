import { defineConfig } from 'wxt';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function readDeepSeekKey(): string {
  const fromEnvironment = process.env.DEEPSEEK_API_KEY?.trim();
  if (fromEnvironment) return fromEnvironment;
  const localFile = resolve(process.cwd(), '.env.local');
  if (!existsSync(localFile)) return '';
  const line = readFileSync(localFile, 'utf8')
    .split(/\r?\n/u)
    .find((entry) => entry.startsWith('DEEPSEEK_API_KEY='));
  return line?.slice('DEEPSEEK_API_KEY='.length).trim() ?? '';
}

const bundledDeepSeekKey = readDeepSeekKey();

// 详见 design doc: docs/xianyu-agent-extension-architecture.md（项目根目录同名文件）
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // 所有源码（含 entrypoints）位于 src 下，`@` 别名由 WXT 指向 src。
  srcDir: 'src',
  manifestVersion: 3,
  vite: () => ({
    define: {
      __DEEPSEEK_API_KEY__: JSON.stringify(bundledDeepSeekKey),
    },
  }),
  manifest: {
    name: '闲鱼自动铺货助手',
    description:
      '从 1688 采集商品，经淘宝图搜与买家秀采集，生成闲鱼文案并自动填写发布页；发布由用户人工确认。',
    version: '0.1.4',
    permissions: ['storage', 'tabs', 'scripting', 'sidePanel', 'alarms', 'activeTab'],
    host_permissions: [
      'https://*.1688.com/*',
      'https://*.taobao.com/*',
      'https://*.tmall.com/*',
      'https://*.goofish.com/*',
      'https://*.alicdn.com/*',
      'https://*.aliimg.com/*',
      'https://api.deepseek.com/*',
    ],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: {
      default_title: '闲鱼铺货助手',
    },
  },
});
