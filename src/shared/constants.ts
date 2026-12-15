import type { AppSettings, TaskStatus } from './types';

declare const __DEEPSEEK_API_KEY__: string;

export const EXTENSION_NAME = '闲鱼自动铺货助手';
export const DB_NAME = 'xianyu-agent-db';
export const STORAGE_KEYS = {
  settings: 'settings',
  activeTaskSummary: 'activeTaskSummary',
  lastTaskId: 'lastTaskId',
  taskTab: 'taskTab',
  sidePanelTab: 'requestedSidePanelTab',
} as const;

export const TAOBAO_HOME_URL = 'https://s.taobao.com/';
export const MAX_SEARCH_IMAGES = 3;
export const MAX_TAOBAO_RESULT_PAGES = 3;
export const MAX_TAOBAO_MERCHANTS = 10;
export const REVIEW_IMAGE_WARNING_THRESHOLD = 6;
export const TARGET_REVIEW_IMAGES = 9;
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
export const DEEPSEEK_MODEL = 'deepseek-flash';
export const XIANYU_PUBLISH_URL = 'https://www.goofish.com/publish';
export const XIANYU_HOME_URL = 'https://www.goofish.com/';
const LOCAL_DEEPSEEK_API_KEY = typeof __DEEPSEEK_API_KEY__ === 'string' ? __DEEPSEEK_API_KEY__ : '';

export const ACTIVE_STATUSES: TaskStatus[] = [
  'created',
  'collecting-1688',
  'selecting-images',
  'collecting-1688-reviews',
  'searching-taobao',
  'collecting-reviews',
  'generating-copy',
  'calculating-price',
  'filling-xianyu',
  'waiting-confirmation',
  'saving-mapping',
];

/** 等待标签页结果的步骤 */
export const TAB_STEP_STATUSES: TaskStatus[] = [
  'collecting-1688-reviews',
  'searching-taobao',
  'collecting-reviews',
  'filling-xianyu',
];

export const SITE_BY_STATUS: Partial<Record<TaskStatus, string>> = {
  'collecting-1688-reviews': '1688',
  'searching-taobao': 'taobao-image-search',
  'collecting-reviews': 'taobao-detail',
  'filling-xianyu': 'xianyu-publish',
  'waiting-confirmation': 'xianyu-publish',
};

export const DEFAULT_SETTINGS: AppSettings = {
  apiBaseUrl: DEEPSEEK_BASE_URL,
  apiKey: LOCAL_DEEPSEEK_API_KEY,
  model: DEEPSEEK_MODEL,
  defaultShippingCost: 8,
  minImageSide: 500,
  priceRule: {
    mode: 'multiply',
    multiplier: 2.2,
    margin: 10,
    fixedPrice: 29.9,
    roundTo: 0.1,
    minPrice: 9.9,
  },
  timeouts: {
    taobaoSearch: 180,
    taobaoDetail: 240,
    xianyuFill: 300,
    ai: 60,
  },
  debugScreenshots: false,
  reviewScrollRounds: 6,
  features: {
    taobaoSearch: false,
    buyerShow: false,
    autoPublish: false,
  },
  visionModel: '',
  visionMaxCandidates: 2,
};

export const ERRORS = {
  PRICING_INPUT_REQUIRED: 'PRICING_INPUT_REQUIRED',
  PRICING_LIMIT_EXCEEDED: 'PRICING_LIMIT_EXCEEDED',
  TASK_ACTIVE: 'TASK_ACTIVE',
  TASK_NOT_FOUND: 'TASK_NOT_FOUND',
  INVALID_SOURCE: 'INVALID_SOURCE',
  STEP_TIMEOUT: 'STEP_TIMEOUT',
  UNEXPECTED_STEP_RESULT: 'UNEXPECTED_STEP_RESULT',
  TAOBAO_SEARCH_FAILED: 'TAOBAO_SEARCH_FAILED',
  TAOBAO_IMAGE_UPLOAD_UNAVAILABLE: 'TAOBAO_IMAGE_UPLOAD_UNAVAILABLE',
  TAOBAO_LOGIN_REQUIRED: 'TAOBAO_LOGIN_REQUIRED',
  TAOBAO_CAPTCHA: 'TAOBAO_CAPTCHA',
  TAOBAO_NO_RESULTS: 'TAOBAO_NO_RESULTS',
  TAOBAO_ITEM_UNAVAILABLE: 'TAOBAO_ITEM_UNAVAILABLE',
  TAOBAO_PRODUCT_MISMATCH: 'TAOBAO_PRODUCT_MISMATCH',
  REVIEWS_EMPTY: 'REVIEWS_EMPTY',
  IMAGE_DOWNLOAD_FAILED: 'IMAGE_DOWNLOAD_FAILED',
  IMAGES_INSUFFICIENT: 'IMAGES_INSUFFICIENT',
  XIANYU_LOGIN_REQUIRED: 'XIANYU_LOGIN_REQUIRED',
  XIANYU_FORM_NOT_READY: 'XIANYU_FORM_NOT_READY',
  XIANYU_UPLOAD_FAILED: 'XIANYU_UPLOAD_FAILED',
  XIANYU_CAPTCHA: 'XIANYU_CAPTCHA',
  AI_FAILED: 'AI_FAILED',
  MAPPING_WRITE_FAILED: 'MAPPING_WRITE_FAILED',
  PAGE_DOM_MISMATCH: 'PAGE_DOM_MISMATCH',
  UNKNOWN: 'UNKNOWN',
} as const;
