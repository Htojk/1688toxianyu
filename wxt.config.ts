import { defineConfig } from 'wxt';

// 详见 design doc: docs/xianyu-agent-extension-architecture.md（项目根目录同名文件）
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  // 所有源码（含 entrypoints）位于 src 下，`@` 别名由 WXT 指向 src。
  srcDir: 'src',
  manifestVersion: 3,
  vite: () => ({
    define: {
      // 对外版本不内置任何模型密钥；用户只能在自己的浏览器设置里填写。
      __DEEPSEEK_API_KEY__: JSON.stringify(''),
    },
  }),
  manifest: {
    name: '闲鱼自动铺货助手',
    description:
      '从 1688 采集商品，经淘宝图搜与买家秀采集，生成闲鱼文案并自动填写发布页；发布由用户人工确认。',
    version: '0.2.0',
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
