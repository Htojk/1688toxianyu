import { DEFAULT_SETTINGS, STORAGE_KEYS } from '@/shared/constants';
import type { AppSettings } from '@/shared/types';

function mergeSettings(stored: Partial<AppSettings> | undefined): AppSettings {
  const value = stored ?? {};
  const legacyDefaults = !value.apiKey?.trim() && value.apiBaseUrl === 'https://api.openai.com/v1' && value.model === 'gpt-4o-mini';
  return {
    ...DEFAULT_SETTINGS,
    ...value,
    ...(legacyDefaults ? { apiBaseUrl: DEFAULT_SETTINGS.apiBaseUrl, model: DEFAULT_SETTINGS.model } : {}),
    priceRule: { ...DEFAULT_SETTINGS.priceRule, ...(value.priceRule ?? {}) },
    timeouts: { ...DEFAULT_SETTINGS.timeouts, ...(value.timeouts ?? {}) },
    features: {
      taobaoSearch: value.features?.taobaoSearch === true,
      buyerShow: value.features?.buyerShow === true,
      autoPublish: value.features?.autoPublish === true,
    },
  };
}

export async function getSettings(): Promise<AppSettings> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const storedSettings = stored[STORAGE_KEYS.settings] as Partial<AppSettings> | undefined;
  const merged = mergeSettings(storedSettings);
  // 本机构建密钥只在用户尚未保存有效 Key 时作为默认值，不覆盖用户主动填写的 Key。
  return {
    ...merged,
    apiKey: storedSettings?.apiKey?.trim() || DEFAULT_SETTINGS.apiKey,
  };
}

export async function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const merged: AppSettings = {
    ...current,
    ...patch,
    priceRule: { ...current.priceRule, ...(patch.priceRule ?? {}) },
    timeouts: { ...current.timeouts, ...(patch.timeouts ?? {}) },
    features: {
      taobaoSearch: (patch.features ?? current.features).taobaoSearch,
      buyerShow: (patch.features ?? current.features).buyerShow,
      autoPublish: (patch.features ?? current.features).autoPublish,
    },
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: merged });
  return merged;
}

export function describeHostPermission(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.origin}/*`;
  } catch {
    return null;
  }
}
