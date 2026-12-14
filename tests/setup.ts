// 为 Dexie 单元测试提供内存版 IndexedDB
import 'fake-indexeddb/auto';

// 测试环境仅模拟最少的 chrome API，避免在 Node 下直接崩溃。
const noop = () => undefined;

if (!(globalThis as { chrome?: unknown }).chrome) {
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: async () => ({}),
        set: async () => noop(),
        remove: async () => noop(),
      },
      onChanged: { addListener: noop, removeListener: noop },
    },
    runtime: {
      sendMessage: async () => ({ ok: true, data: null }),
      onMessage: { addListener: noop },
      lastError: undefined,
    },
    permissions: {
      contains: async () => false,
      request: async () => false,
    },
    tabs: {
      query: async () => [],
    },
  };
}
