/**
 * URL 规范化工具（纯函数，便于单元测试）。
 */

export function safeParseUrl(raw: string, base?: string): URL | null {
  try {
    return new URL(raw, base);
  } catch {
    return null;
  }
}

export function hostEndsWith(url: URL, domain: string): boolean {
  const host = url.hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

/** 1688 商品 ID：/offer/123456.html */
export function extract1688Id(raw: string): string | null {
  const url = safeParseUrl(raw);
  if (!url || !hostEndsWith(url, '1688.com')) return null;
  const byPath = url.pathname.match(/\/offer\/(\d+)\.html/);
  if (byPath) return byPath[1] ?? null;
  const byQuery = url.searchParams.get('offerId') ?? url.searchParams.get('id');
  return byQuery && /^\d+$/.test(byQuery) ? byQuery : null;
}

export function normalize1688Url(raw: string): string | null {
  const id = extract1688Id(raw);
  return id ? `https://detail.1688.com/offer/${id}.html` : null;
}

/** 淘宝/天猫商品 ID：?id=123 或 /item/123.htm */
export function extractTaobaoItemId(raw: string): string | null {
  const url = safeParseUrl(raw);
  if (!url) return null;
  if (!hostEndsWith(url, 'taobao.com') && !hostEndsWith(url, 'tmall.com')) return null;
  const byQuery = url.searchParams.get('id') ?? url.searchParams.get('itemId');
  if (byQuery && /^\d+$/.test(byQuery)) return byQuery;
  const byPath = url.pathname.match(/\/item\/(\d+)/);
  if (byPath) return byPath[1] ?? null;
  return null;
}

export function isTaobaoDetailUrl(raw: string): boolean {
  const url = safeParseUrl(raw);
  if (!url) return false;
  const supportedHosts = ['item.taobao.com', 'world.taobao.com', 'detail.tmall.com', 'item.tmall.com', 'chaoshi.detail.tmall.com'];
  return url.protocol === 'https:' && supportedHosts.includes(url.hostname) && Boolean(extractTaobaoItemId(raw));
}

export function isTmallItemUrl(raw: string): boolean {
  const url = safeParseUrl(raw);
  return !!url && (hostEndsWith(url, 'tmall.com') ||
    /^(?:true|1)$/iu.test(url.searchParams.get('isTmall') ?? url.searchParams.get('isTmallItem') ?? ''));
}

export function isTaobaoImageResultsPage(url: URL): boolean {
  return url.hostname === 's.taobao.com' && (Boolean(url.searchParams.get('localImgKey')) ||
    (url.searchParams.get('app') === 'imgsearch' && Boolean(url.searchParams.get('tfsid'))));
}

/** 淘宝图搜结果中的广告/跳转链接 */
export function isLikelyAdUrl(raw: string): boolean {
  const lower = raw.toLowerCase();
  return (
    lower.includes('simba') ||
    lower.includes('click.taobao.com') ||
    lower.includes('s.click.taobao.com') ||
    lower.includes('click.simba') ||
    lower.includes('acm=1') ||
    lower.includes('ad_id=')
  );
}

/** 闲鱼商品 ID：goofish.com/item?id=123、/item/123 等 */
export function extractXianyuItemId(raw: string): string | null {
  const url = safeParseUrl(raw);
  if (!url) return null;
  if (!hostEndsWith(url, 'goofish.com')) return null;
  const byQuery = url.searchParams.get('id') ?? url.searchParams.get('itemId');
  if (byQuery && /^\d+$/.test(byQuery)) return byQuery;
  const byPath = url.pathname.match(/\/item\/(\d+)/);
  if (byPath) return byPath[1] ?? null;
  const anyDigits = url.pathname.match(/(\d{5,})/);
  return anyDigits ? (anyDigits[1] ?? null) : null;
}

export function normalizeXianyuUrl(rawOrId: string): string | null {
  if (/^\d+$/.test(rawOrId)) return `https://www.goofish.com/item?id=${rawOrId}`;
  const id = extractXianyuItemId(rawOrId);
  return id ? `https://www.goofish.com/item?id=${id}` : null;
}

/** 是否是闲鱼商品详情页（而不是发布页、首页） */
export function isXianyuItemUrl(raw: string): boolean {
  const url = safeParseUrl(raw);
  if (!url || !hostEndsWith(url, 'goofish.com')) return false;
  return /^\/item(?:\.html?|\/\d+(?:\.html?)?)?\/?$/.test(url.pathname) && Boolean(extractXianyuItemId(raw));
}

export function isXianyuPublishUrl(raw: string): boolean {
  const url = safeParseUrl(raw);
  if (!url || !hostEndsWith(url, 'goofish.com')) return false;
  return /^\/publish(?:\/|$)/i.test(url.pathname);
}

/**
 * 规范化图片地址：
 * - 去掉 1688/淘宝图片 URL 中的尺寸后缀（如 .jpg_400x400.jpg、_60x60.jpg）
 * - 升级协议为 https
 */
export function normalizeImageUrl(raw: string): string {
  let url = raw.trim();
  if (url.startsWith('//')) url = `https:${url}`;
  if (url.startsWith('http://')) url = `https://${url.slice('http://'.length)}`;
  // 阿里系尺寸后缀：xxx.jpg_400x400.jpg -> xxx.jpg；
  // 只去掉“已有扩展名之后再追加的尺寸后缀”，避免把无扩展名地址截断。
  url = url.replace(
    /(\.(?:jpe?g|png|webp|gif))_\d+x\d+(?:[qQ]\d+)?\.(?:jpe?g|png|webp|gif)(?=$|[?#])/i,
    '$1',
  );
  // 淘宝老尺寸后缀：xxx.jpg_Q90.jpg -> xxx.jpg
  url = url.replace(
    /(\.(?:jpe?g|png|webp|gif))_[qQ]\d+\.(?:jpe?g|png|webp|gif)(?=$|[?#])/i,
    '$1',
  );
  return url;
}

/** 仅保留主机与路径用于脱敏日志；保留少量非敏感参数（id/itemId） */
export function sanitizeUrlForLog(raw: string): string {
  const url = safeParseUrl(raw);
  if (!url) return raw.slice(0, 120);
  const kept: string[] = [];
  for (const key of ['id', 'itemId', 'offerId']) {
    const value = url.searchParams.get(key);
    if (value && /^[\w-]{1,30}$/.test(value)) kept.push(`${key}=${value}`);
  }
  const query = kept.length ? `?${kept.join('&')}` : '';
  return `${url.host}${url.pathname}${query}`;
}

export function isAllowedHttpUrl(raw: string): boolean {
  const url = safeParseUrl(raw);
  return !!url && (url.protocol === 'https:' || url.protocol === 'http:');
}
