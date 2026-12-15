import type { AppSettings, GeneratedContent, TaskStatus } from './types';

/** 闲鱼页面字段限制（发布前仍由人工确认，这里是最保守的本地校验） */
export const FIELD_LIMITS = {
  titleMin: 2,
  titleMax: 30,
  descMin: 10,
  descMax: 1000,
  tagMaxCount: 5,
  tagMaxLength: 10,
  priceMin: 0.01,
  priceMax: 999999,
} as const;

export interface ValidationIssue {
  field: 'title' | 'description' | 'price' | 'tags' | 'condition';
  message: string;
}

export function clampText(input: unknown, max: number): string {
  if (typeof input !== 'string') return '';
  return input.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function parsePrice(input: unknown): number | null {
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  if (typeof input === 'string') {
    const match = input.replace(/,/g, '').match(/\d+(?:\.\d+)?/);
    if (match) {
      const value = Number(match[0]);
      return Number.isFinite(value) ? value : null;
    }
  }
  return null;
}

/** 商品卡片价格。区间、混合文案与其它数字不作为可比单价。 */
export function parseDisplayedPrice(text: string): number | undefined {
  const normalized = text.normalize('NFKC').replace(/[\s,]/gu, '');
  const match = normalized.match(/^(?:¥)?(\d+(?:\.\d{1,2})?)元?$/u);
  const price = Number(match?.[1]);
  return price > 0 && price <= FIELD_LIMITS.priceMax ? price : undefined;
}

export function roundPrice(value: number, roundTo: number, minPrice: number = FIELD_LIMITS.priceMin): number {
  const step = roundTo > 0 ? roundTo : 0.1;
  const rounded = Math.round(value / step) * step;
  const fixed = Number(rounded.toFixed(2));
  return Math.max(minPrice, fixed);
}

export function computeSuggestedPrice(sourcePrice: number, rule: AppSettings['priceRule']): number {
  let raw: number;
  if (rule.mode === 'multiply') raw = sourcePrice * (rule.multiplier || 2);
  else if (rule.mode === 'margin') raw = sourcePrice + (rule.margin || 0);
  else raw = rule.fixedPrice || sourcePrice * 2;
  if (!Number.isFinite(raw)) raw = sourcePrice * 2;
  return roundPrice(raw, rule.roundTo, rule.minPrice);
}

/**
 * 校验并修正模型输出。返回修正后的文案与问题列表。
 * 设计文档 7.3：插件必须校验字段长度、价格范围和空值，不直接信任模型原始文本。
 */
export function validateGeneratedContent(
  raw: unknown,
  fallback: GeneratedContent,
  priceBounds?: { min: number; max: number },
): { content: GeneratedContent; issues: ValidationIssue[]; ok: boolean } {
  const issues: ValidationIssue[] = [];
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  let title = clampText(record.title, FIELD_LIMITS.titleMax);
  if (!title) {
    issues.push({ field: 'title', message: '标题为空' });
    title = fallback.title;
  } else if (title.length < FIELD_LIMITS.titleMin) {
    issues.push({ field: 'title', message: '标题过短' });
    title = fallback.title;
  }

  // 保留闲鱼正文的短段落，标题和标签仍然只允许单行。
  let description = typeof record.description === 'string'
    ? record.description.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/gu, ' ').replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n').trim().slice(0, FIELD_LIMITS.descMax) : '';
  if (!description || description.length < FIELD_LIMITS.descMin) {
    issues.push({ field: 'description', message: '描述为空或过短' });
    description = fallback.description;
  }

  let price = parsePrice(record.price);
  if (price === null) {
    issues.push({ field: 'price', message: '价格不是有效数字' });
    price = fallback.price;
  }
  if (priceBounds) {
    if (price < priceBounds.min || price > priceBounds.max) {
      issues.push({ field: 'price', message: '价格超出允许范围' });
      price = fallback.price;
    }
  }
  if (price < FIELD_LIMITS.priceMin || price > FIELD_LIMITS.priceMax) {
    issues.push({ field: 'price', message: '价格超出有效范围' });
    price = fallback.price;
  }
  price = Number(price.toFixed(2));

  const rawTags = Array.isArray(record.tags) ? record.tags : [];
  const tags: string[] = [];
  for (const item of rawTags) {
    const tag = typeof item === 'string' ? clampText(item.trim().replace(/^[#＃]+/u, ''), FIELD_LIMITS.tagMaxLength) : '';
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= FIELD_LIMITS.tagMaxCount) break;
  }
  if (tags.length === 0) {
    issues.push({ field: 'tags', message: '缺少标签，已使用默认标签' });
    tags.push(...fallback.tags);
  }

  const condition = clampText(record.condition, 10) || fallback.condition;

  return {
    content: { title, description, price, tags, condition },
    issues,
    ok: issues.length === 0,
  };
}

export function buildFallbackContent(params: {
  sourceTitle: string;
  sourcePrice: number;
  suggestedPrice: number;
  skuText?: string[];
  taobaoTitle?: string;
  category?: string;
  closing?: string;
}): GeneratedContent {
  const baseTitle = clampText(params.sourceTitle, FIELD_LIMITS.titleMax) || '商品详情';
  const specs = [...new Set(params.skuText?.map(s => clampText(s, 30)).filter(s => s && !baseTitle.includes(s)))];
  const single = specs.length === 1 ? specs[0] : undefined;
  const title = single && baseTitle.length + single.length < FIELD_LIMITS.titleMax ? baseTitle + ' ' + single : baseTitle;
  const detail = single
    ? `这款是${single}。`
    : specs.length
      ? `可选的规格有${specs.slice(0, 3).join('、')}，拍前先对好款式。`
      : '具体样式和规格可以对照图片确认。';
  const closing = params.closing || '有哪处想问清楚的，直接问我就行。';
  const templateIndex = listingTemplateIndex(baseTitle);
  const template = XIANYU_LISTING_TEMPLATES[templateIndex]!;
  const description = template.replace('{name}', baseTitle).replace('{detail}', detail).replace('{closing}', closing);
  const tags = ['闲鱼', baseTitle, params.category, single, ['整理','分享','精选','实用'][templateIndex % 4]];
  return {
    title,
    description,
    price: params.suggestedPrice,
    tags: [...new Set(tags.map(tag => clampText(tag, FIELD_LIMITS.tagMaxLength)).filter(Boolean))],
  };
}

/** 10 套通用闲鱼发布模板。仅替换商品名、规格和收尾句，不虚构成色、经历或商家承诺。 */
export const XIANYU_LISTING_TEMPLATES = [
  '出一件{name}。{detail}\n\n[售价]出。{closing}',
  '这次出的是{name}。{detail}\n\n[售价]出。{closing}',
  '{name}，先把规格说清楚。{detail}\n\n[售价]出。{closing}',
  '整理出一件{name}。{detail}\n\n[售价]出。{closing}',
  '给有需要的人出一件{name}。{detail}\n\n[售价]出。{closing}',
  '{name}的信息放在这里，方便对照。{detail}\n\n[售价]出。{closing}',
  '出一件{name}，重点信息如下。{detail}\n\n[售价]出。{closing}',
  '这次整理的是{name}。{detail}\n\n[售价]出。{closing}',
  '有一件{name}可以出。{detail}\n\n[售价]出。{closing}',
  '这件是{name}。{detail}\n\n[售价]出。{closing}',
] as const;

function listingTemplateIndex(name: string): number {
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)!) >>> 0;
  return hash % XIANYU_LISTING_TEMPLATES.length;
}

/** 状态列表用于 UI 展示 */
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  created: '已创建',
  'collecting-1688': '采集 1688 商品',
  'selecting-images': '自动选择图片',
  'collecting-1688-reviews': '优先采集 1688 评价图',
  'searching-taobao': '淘宝图搜',
  'collecting-reviews': '淘宝买家秀补图',
  'generating-copy': '生成文案',
  'calculating-price': '计算售价',
  'filling-xianyu': '填写闲鱼发布页',
  'waiting-confirmation': '等待人工确认发布',
  'saving-mapping': '保存货源映射',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

/** 正常流程的步骤顺序（用于侧边栏进度展示） */
export const FLOW_STEPS: TaskStatus[] = [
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
  'completed',
];
