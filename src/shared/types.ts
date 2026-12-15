/**
 * 核心数据模型。与设计文档第 8 节保持一致，仅有少量穿插编排所需的扩展字段
 * （activeTabId / stepDeadline / failedStep 等），不会破坏文档中的语义。
 */

export type TaskStatus =
  | 'created'
  | 'collecting-1688'
  | 'selecting-images'
  | 'collecting-1688-reviews'
  | 'searching-taobao'
  | 'collecting-reviews'
  | 'generating-copy'
  | 'calculating-price'
  | 'filling-xianyu'
  | 'waiting-confirmation'
  | 'saving-mapping'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type SiteKey = '1688' | 'taobao-image-search' | 'taobao-detail' | 'xianyu-publish';

export interface SourceProduct {
  sourceId: string;
  sourceUrl: string;
  title: string;
  brand?: string;
  price: number;
  unitPriceUncertain?: boolean;
  sourceShippingCost?: number;
  sourceSkuId?: string;
  mainImages: string[];
  skuText: string[];
  detailsText: string;
}

export interface TaobaoMatch {
  url: string;
  title: string;
  /** 图搜结果卡片主图，用于本地视觉核对 */
  imageUrl?: string;
  isTmall?: boolean;
  resultPage?: number;
  rank?: number;
  salesCount?: number;
  listingPrice?: number;
  shopName?: string;
  shopKey?: string;
  brand?: string;
  /** 0-1，当前商品图与 1688 参考图的最高相似度 */
  visualScore?: number;
  visualMethod?: 'local' | 'vision';
  visualConfidence?: number;
  visualReason?: string;
  matchType: 'product-matched' | 'sales-ranked' | 'default-first-valid' | 'manual';
}

export interface TaobaoReviewAttempt {
  url: string;
  label: string;
  resultPage?: number;
  salesCount?: number;
  reason: string;
  code?: string;
  /** 本轮商品的本地/视觉复核相似度 */
  visualScore?: number;
}

export type TaobaoSearchProgress = 'preparing-image' | 'waiting-results' | 'search-confirmed' | 'trying-next-image' | 'ranking-results';

export interface TaskImage {
  id: string;
  url: string;
  /** 来源评价标识。旧任务的 1688 主图记录使用 'source-1688'。 */
  sourceReviewId: string;
  width: number;
  height: number;
  qualityScore?: number;
  /** 排序序号，越小越靠前 */
  order?: number;
  /** 图片来源分类 */
  kind?: 'review' | 'source';
  /** 用户评价图来源：1688 详情页优先，淘宝买家秀只补足缺口 */
  reviewSource?: '1688' | 'taobao';
  taobaoUrl?: string;
  /** 评价图与 1688 参考商品图的最高相似度 */
  visualScore?: number;
  /** 最接近的 1688 参考图 URL */
  visualMatchUrl?: string;
}

export interface ReviewSample {
  reviewId: string;
  text: string;
  images: string[];
  /** 评价在页面默认排序中的顺序 */
  index: number;
}

export interface CollectedReviews {
  productTitle?: string;
  productBrand?: string;
  reviewAreaFound?: boolean;
  reviews: ReviewSample[];
}

export interface GeneratedContent {
  title: string;
  description: string;
  price: number;
  tags: string[];
  condition?: string;
}

export interface ListingFacts {
  condition: string;
  quantity: string;
  reason: string;
  flaws?: string;
  trade?: string;
}

export interface ListingCosts {
  unitCost?: number;
  shippingCost?: number;
}

export interface ListingPricing {
  unitCost: number;
  shippingCost: number;
  minimumPrice: number;
  suggestedPrice: number;
  comparablePrices: number[];
  unitCostEstimated?: boolean;
  shippingEstimated?: boolean;
}

export interface XianyuListing {
  itemId?: string;
  url?: string;
  capturedAt?: string;
  captureMethod: 'automatic' | 'manual' | 'pending';
}

export interface TaskError {
  code: string;
  message: string;
  /** 出错时所处的任务状态 */
  step: TaskStatus | string;
  /** 脱敏后的诊断信息（主机+路径、选择器命中数等） */
  detail?: string;
  selectorsTried?: Record<string, number>;
  retryable: boolean;
  at: string;
}

export interface PublishTask {
  id: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  sourceProduct: SourceProduct;
  /** 启动任务时保存的功能开关，避免任务中途修改设置影响当前流程 */
  automation?: WorkflowFeatures;
  /** 自动发布开关开启后，记录已经向闲鱼页面发出过点击指令，避免恢复时重复点击 */
  autoPublishRequested?: boolean;
  taobaoMatch?: TaobaoMatch;
  taobaoCandidates?: TaobaoMatch[];
  /** 只有翻页、换图后仍无淘宝同款才启用。 */
  tmallFallback?: TaobaoMatch[];
  /** 当前页候选耗尽后，回到原图搜标签页继续。 */
  taobaoNextPage?: { tabId: number; page: number; seenIds: string[] };
  /** 追加图搜从哪张 1688 主图开始，跨跳转和后台重启保留。 */
  searchStartIndex?: number;
  taobaoReviewAttempts?: TaobaoReviewAttempt[];
  taobaoSearchImageUrl?: string;
  selectedImages: TaskImage[];
  generatedContent?: GeneratedContent;
  listingFacts?: ListingFacts;
  listingCosts?: ListingCosts;
  pricing?: ListingPricing;
  verifiedTaobaoPrices?: Record<string, number>;
  xianyuListing?: XianyuListing;
  mappingId?: string;
  currentStep: string;
  retryCount: number;
  lastError?: TaskError;
  /** 失败前所处的状态，重试时回到该状态 */
  failedStep?: TaskStatus;
  /** 当前步骤等待的标签页 ID */
  activeTabId?: number;
  /** 当前步骤的截止时间（毫秒时间戳），用于后台休眠后的超时判定 */
  stepDeadline?: number;
  /** 发起任务的 1688 标签页，用于把进度推回页面悬浮状态 */
  sourceTabId?: number;
  /** 任务自动打开的淘宝/天猫页签，采集完成后统一关闭，避免误关用户自己的页签 */
  taobaoTabIds?: number[];
  /** 降级提示，例如未配置模型时使用模板文案 */
  warnings?: string[];
  /** 实际采集到的评价数量（含无图评价） */
  reviewCount?: number;
  /** 最近一次进度说明 */
  currentStepLabel?: string;
  /** 本任务是否使用了模板文案（未配置 API Key 或模型返回不合法） */
  usedFallbackCopy?: boolean;
  /** 收集到的淘宝商品页标题 */
  taobaoProductTitle?: string;
  /** 用于生成文案的评价样本（只保留文本和图片计数，图片本身在 images 表） */
  reviewSamples?: Pick<ReviewSample, 'reviewId' | 'text' | 'images' | 'index'>[];
}

export interface ProductMapping {
  id: string;
  taskId: string;
  xianyuItemId?: string;
  xianyuUrl?: string;
  source1688Id: string;
  source1688Url: string;
  taobaoUrl?: string;
  title: string;
  sourcePrice: number;
  listingPrice: number;
  status: 'pending-publish' | 'published' | 'offline';
  createdAt: string;
  updatedAt: string;
  /** 人工补录的备注/错误修正标记 */
  notes?: string;
}

export interface SelectedImageRecord extends TaskImage {
  taskId: string;
  blob: Blob;
  createdAt: string;
  contentHash?: string;
  pHash?: string;
}

export interface AppSettings {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  defaultShippingCost: number | null;
  /** 图片最短边下限（像素） */
  minImageSide: number;
  priceRule: {
    mode: 'multiply' | 'margin' | 'fixed';
    multiplier: number;
    margin: number;
    fixedPrice: number;
    roundTo: number;
    minPrice: number;
  };
  timeouts: {
    /** 秒 */
    taobaoSearch: number;
    taobaoDetail: number;
    xianyuFill: number;
    ai: number;
  };
  /** 失败时是否尝试截取当前页面（脱敏后仅本地保存） */
  debugScreenshots: boolean;
  /** 买家秀采集的分批滚动次数上限 */
  reviewScrollRounds: number;
  features: WorkflowFeatures;
  /** 可选的多模态复核模型；留空时只使用本地视觉相似度 */
  visionModel: string;
  /** 单次最多送入视觉复核的候选数量，控制调用成本 */
  visionMaxCandidates: number;
}

export interface WorkflowFeatures {
  taobaoSearch: boolean;
  buyerShow: boolean;
  autoPublish: boolean;
}

export interface TaskSummary {
  id: string;
  status: TaskStatus;
  currentStep: string;
  currentStepLabel?: string;
  createdAt: string;
  updatedAt: string;
  sourceTitle: string;
  sourceUrl: string;
  sourcePrice: number;
  automation?: WorkflowFeatures;
  taobaoUrl?: string;
  taobaoReviewAttempts?: TaobaoReviewAttempt[];
  imageCount: number;
  taobaoSearchImageUrl?: string;
  reviewCount?: number;
  generatedContent?: GeneratedContent;
  pricing?: ListingPricing;
  lastError?: TaskError;
  failedStep?: TaskStatus;
  warnings?: string[];
  mappingId?: string;
  xianyuListing?: XianyuListing;
}

export interface StepResultPayloadMap {
  'collecting-1688-reviews': CollectedReviews;
  'searching-taobao': { candidates: TaobaoMatch[]; resultCount?: number; nextPageSeenIds?: string[] };
  'collecting-reviews': CollectedReviews;
  'filling-xianyu': {
    filled: {
      title: boolean;
      description: boolean;
      price: boolean;
      listingPrice: number;
      images: number;
    };
  };
}
