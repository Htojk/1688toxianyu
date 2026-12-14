import { normalizeImageUrl } from '@/shared/url';
import type { AppSettings, SourceProduct, TaobaoMatch } from '@/shared/types';
import {
  compareVisualSignatures,
  type VisualSignature,
} from '@/shared/visual-similarity';
import {
  blobToDataUrl,
  downloadImage,
  sha256Hex,
} from './image-service';

interface VisualAsset {
  url: string;
  blob: Blob;
  contentHash: string;
  signature: VisualSignature;
}

interface CandidateVisualRankResult {
  candidates: TaobaoMatch[];
  compared: number;
  visionUsed: boolean;
  visionRejectedAll: boolean;
  warning?: string;
}

interface VisionVerdict {
  label: string;
  sameProduct: boolean;
  confidence: number;
  reason?: string;
}

const MAX_CACHE_ASSETS = 32;
const VISION_CACHE_PREFIX = 'visual-match-v1:';
const VISION_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LOCAL_CONFIDENT_SCORE = 0.72;
const LOCAL_CLEAR_MARGIN = 0.08;
const VISION_MIN_ACCEPT_CONFIDENCE = 0.6;

const assetCache = new Map<string, Promise<VisualAsset | null>>();

function cachedAsset(url: string): Promise<VisualAsset | null> {
  const normalized = normalizeImageUrl(url);
  const cached = assetCache.get(normalized);
  if (cached) return cached;
  const pending = downloadImage(normalized).then((image) =>
    image?.visualSignature
      ? {
          url: image.url,
          blob: image.blob,
          contentHash: image.contentHash,
          signature: image.visualSignature,
        }
      : null,
  );
  assetCache.set(normalized, pending);
  if (assetCache.size > MAX_CACHE_ASSETS) {
    const oldest = assetCache.keys().next().value;
    if (oldest) assetCache.delete(oldest);
  }
  return pending;
}

function bestReferenceScore(signature: VisualSignature, references: readonly VisualAsset[]): number | undefined {
  let best: number | undefined;
  for (const reference of references) {
    const score = compareVisualSignatures(signature, reference.signature).score;
    if (best === undefined || score > best) best = score;
  }
  return best;
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? trimmed;
  try {
    return JSON.parse(fenced);
  } catch {
    const start = fenced.indexOf('{');
    const end = fenced.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(fenced.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function createComparisonSheet(source: VisualAsset, candidates: readonly VisualAsset[]): Promise<Blob> {
  const tileWidth = 256;
  const tileHeight = 288;
  const imageSize = 248;
  const canvas = new OffscreenCanvas(tileWidth * (candidates.length + 1), tileHeight);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建视觉复核画布');

  const draw = async (asset: VisualAsset, index: number, label: string) => {
    const left = index * tileWidth;
    context.fillStyle = '#eef0f3';
    context.fillRect(left, 0, tileWidth, tileHeight);
    const bitmap = await createImageBitmap(asset.blob);
    try {
      const scale = Math.min(imageSize / bitmap.width, imageSize / bitmap.height);
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      context.drawImage(bitmap, left + (tileWidth - width) / 2, 8 + (imageSize - height) / 2, width, height);
    } finally {
      bitmap.close?.();
    }
    context.fillStyle = '#111827';
    context.fillRect(left, 256, tileWidth, 32);
    context.fillStyle = '#ffffff';
    context.font = 'bold 18px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, left + tileWidth / 2, 272);
  };

  await draw(source, 0, 'SOURCE');
  for (let index = 0; index < candidates.length; index++) {
    await draw(candidates[index]!, index + 1, String.fromCharCode(65 + index));
  }
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function normalizeVerdicts(value: unknown, labels: readonly string[]): VisionVerdict[] {
  const raw = value && typeof value === 'object' && Array.isArray((value as { candidates?: unknown }).candidates)
    ? (value as { candidates: unknown[] }).candidates
    : [];
  const results: VisionVerdict[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const label = typeof record.label === 'string' ? record.label.trim().toUpperCase() : '';
    if (!labels.includes(label)) continue;
    const confidence = Number(record.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) continue;
    results.push({
      label,
      sameProduct: record.sameProduct === true || record.same_product === true,
      confidence,
      reason: typeof record.reason === 'string' ? record.reason.slice(0, 160) : undefined,
    });
  }
  return results;
}

async function loadVisionCache(key: string): Promise<VisionVerdict[] | null> {
  try {
    const stored = await chrome.storage.local.get(key);
    const value = stored[key] as { at?: number; verdicts?: VisionVerdict[] } | undefined;
    if (!value?.at || Date.now() - value.at > VISION_CACHE_TTL_MS || !Array.isArray(value.verdicts)) return null;
    return value.verdicts;
  } catch {
    return null;
  }
}

async function saveVisionCache(key: string, verdicts: VisionVerdict[]): Promise<void> {
  try {
    await chrome.storage.local.set({ [key]: { at: Date.now(), verdicts } });
  } catch {
    // 缓存失败不应阻塞铺货。
  }
}

async function requestVisionVerdicts(
  settings: AppSettings,
  source: VisualAsset,
  candidates: readonly VisualAsset[],
  signal?: AbortSignal,
): Promise<{ verdicts: VisionVerdict[]; cached: boolean }> {
  const labels = candidates.map((_, index) => String.fromCharCode(65 + index));
  const cacheInput = [settings.model, settings.visionModel, source.contentHash,
    ...candidates.map((candidate) => candidate.contentHash)].join('|');
  const cacheKey = `${VISION_CACHE_PREFIX}${await sha256Hex(new TextEncoder().encode(cacheInput).buffer)}`;
  const cached = await loadVisionCache(cacheKey);
  if (cached) return { verdicts: cached, cached: true };

  const sheet = await createComparisonSheet(source, candidates);
  const dataUrl = await blobToDataUrl(sheet);
  const base = settings.apiBaseUrl.trim().replace(/\/+$/, '');
  if (!base) throw new Error('模型接口地址为空');
  const prompt = [
    '你负责核对淘宝图搜候选是否与 1688 货源为同一款商品，而不是同一品类。',
    '图片左侧 SOURCE 是 1688 货源，右侧 A/B 等是候选商品。',
    '重点比较外形、关键结构、连接方式、配件、套装数量、尺寸比例和材质外观。',
    '忽略背景、角度、光线、水印、促销文字和销量。',
    '看不清的关键差异不要猜；不确定时降低 confidence。',
    '返回 JSON：{"candidates":[{"label":"A","sameProduct":true,"confidence":0.0,"reason":"简短依据"}]}。',
    '必须覆盖所有候选标签，confidence 为 0 到 1。',
  ].join('\n');

  const response = await fetchWithTimeout(
    `${base}/chat/completions`,
    {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey.trim()}`,
      },
      body: JSON.stringify({
        model: settings.visionModel,
        temperature: 0,
        max_tokens: 500,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: prompt },
          {
            role: 'user',
            content: [
              { type: 'text', text: `候选标签：${labels.join('、')}。请逐项判断。` },
              { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } },
            ],
          },
        ],
      }),
    },
    settings.timeouts.ai * 1000,
    signal,
  );
  if (!response.ok) throw new Error(`视觉复核模型返回 HTTP ${response.status}`);
  const payload = await response.json() as { choices?: { message?: { content?: string } }[] };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new Error('视觉复核模型返回空内容');
  const verdicts = normalizeVerdicts(extractJson(content), labels);
  if (!verdicts.length) throw new Error('视觉复核模型未返回有效候选结论');
  await saveVisionCache(cacheKey, verdicts);
  return { verdicts, cached: false };
}

/**
 * 图片搜索候选的视觉排序。
 *
 * - 先本地比较 1688 参考图与前 10 个候选卡片图。
 * - 只有候选分数接近或不够明确时，才把最多 1-3 张候选图与货源图拼成一张请求。
 * - 视觉模型失败时保留本地排序，不中断整个铺货任务。
 */
export async function rankTaobaoCandidatesVisually(
  source: SourceProduct,
  candidates: readonly TaobaoMatch[],
  settings: AppSettings,
  signal?: AbortSignal,
  onLog?: (message: string, detail?: Record<string, unknown>) => void,
): Promise<CandidateVisualRankResult> {
  const sourceAssets = (await Promise.all(source.mainImages.slice(0, 3).map(cachedAsset)))
    .filter((asset): asset is VisualAsset => Boolean(asset));
  if (!sourceAssets.length) {
    return { candidates: [...candidates], compared: 0, visionUsed: false, visionRejectedAll: false };
  }

  const candidateAssets = await Promise.all(candidates.map(async (candidate, index) => ({
    index,
    asset: candidate.imageUrl ? await cachedAsset(candidate.imageUrl) : null,
  })));
  const assetByUrl = new Map(candidateAssets.flatMap((item) =>
    item.asset ? [[normalizeImageUrl(item.asset.url), item.asset] as const] : [],
  ));
  const enriched = candidates.map((candidate) => ({ ...candidate }));
  let compared = 0;
  for (const item of candidateAssets) {
    if (!item.asset) continue;
    const score = bestReferenceScore(item.asset.signature, sourceAssets);
    if (score === undefined) continue;
    compared++;
    enriched[item.index] = {
      ...enriched[item.index]!,
      visualScore: score,
      visualMethod: 'local',
      visualReason: `本地图片结构相似度 ${(score * 100).toFixed(0)}%`,
    };
  }

  const sortCandidates = (rows: TaobaoMatch[]): TaobaoMatch[] => rows.sort((left, right) =>
    (right.visualScore ?? -1) - (left.visualScore ?? -1) ||
    (right.visualConfidence ?? -1) - (left.visualConfidence ?? -1) ||
    (right.salesCount ?? -1) - (left.salesCount ?? -1));

  sortCandidates(enriched);
  if (compared === 0) {
    return { candidates: enriched, compared, visionUsed: false, visionRejectedAll: false };
  }

  const scored = enriched.filter((candidate) => typeof candidate.visualScore === 'number');
  const top = scored[0];
  const second = scored[1];
  const ambiguous = !top || top.visualScore! < LOCAL_CONFIDENT_SCORE ||
    (second !== undefined && top.visualScore! - second.visualScore! < LOCAL_CLEAR_MARGIN);
  const visionAvailable = Boolean(settings.visionModel.trim() && settings.apiKey.trim());
  if (!ambiguous || !visionAvailable || !top?.imageUrl) {
    return {
      candidates: enriched,
      compared,
      visionUsed: false,
      visionRejectedAll: false,
      warning: !visionAvailable && ambiguous
        ? '本地图片相似度不够明确，可在设置中配置视觉复核模型提高准确率。'
        : undefined,
    };
  }

  const visionCount = Math.max(1, Math.min(3, Math.round(settings.visionMaxCandidates || 2)));
  const shortlist = scored
    .map((candidate) => ({
      candidate,
      asset: candidate.imageUrl ? assetByUrl.get(normalizeImageUrl(candidate.imageUrl)) ?? null : null,
    }))
    .filter((item): item is { candidate: TaobaoMatch; asset: VisualAsset } => Boolean(item.asset))
    .slice(0, visionCount);
  if (!shortlist.length) {
    return { candidates: enriched, compared, visionUsed: false, visionRejectedAll: false };
  }

  try {
    const { verdicts, cached } = await requestVisionVerdicts(
      settings,
      sourceAssets[0]!,
      shortlist.map((item) => item.asset),
      signal,
    );
    const byLabel = new Map(verdicts.map((verdict) => [verdict.label, verdict]));
    shortlist.forEach((item, index) => {
      const verdict = byLabel.get(String.fromCharCode(65 + index));
      if (!verdict) return;
      item.candidate.visualMethod = 'vision';
      item.candidate.visualConfidence = verdict.confidence;
      item.candidate.visualReason = verdict.reason ?? (verdict.sameProduct ? '视觉模型确认同款' : '视觉模型未确认同款');
      item.candidate.visualScore = verdict.sameProduct
        ? Math.max(item.candidate.visualScore ?? 0, verdict.confidence)
        : Math.min(item.candidate.visualScore ?? 0.2, 0.2);
    });
    const accepted = shortlist
      .map((item) => item.candidate)
      .filter((candidate) =>
        byLabel.get(String.fromCharCode(65 + shortlist.findIndex((item) => item.candidate === candidate)))?.sameProduct &&
        (candidate.visualConfidence ?? 0) >= VISION_MIN_ACCEPT_CONFIDENCE);
    const rejectedAll = accepted.length === 0 && shortlist.every((item) => {
      const verdict = byLabel.get(String.fromCharCode(65 + shortlist.indexOf(item)));
      return verdict && !verdict.sameProduct && verdict.confidence >= VISION_MIN_ACCEPT_CONFIDENCE;
    });
    const acceptedSet = new Set(accepted);
    const remaining = enriched.filter((candidate) => !acceptedSet.has(candidate));
    const ranked = [...sortCandidates(accepted), ...sortCandidates(remaining)];
    onLog?.(cached ? '已使用缓存的视觉复核结果' : '已完成一次视觉复核', {
      candidates: shortlist.length,
      accepted: accepted.length,
      rejectedAll,
    });
    return {
      candidates: ranked,
      compared,
      visionUsed: true,
      visionRejectedAll: rejectedAll,
    };
  } catch (error) {
    const warning = `视觉复核失败，已回退本地相似度：${error instanceof Error ? error.message : String(error)}`;
    onLog?.(warning);
    return { candidates: enriched, compared, visionUsed: false, visionRejectedAll: false, warning };
  }
}

