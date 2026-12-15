import { getDb } from '@/db/database';
import { TARGET_REVIEW_IMAGES } from '@/shared/constants';
import { sanitizeUrlForLog, normalizeImageUrl } from '@/shared/url';
import {
  DEFAULT_IMAGE_OPTIONS,
  orderSelected,
  selectImages,
  type ImageCandidate,
} from '@/shared/image-filters';
import {
  buildVisualSignature,
  compareVisualSignatures,
  type VisualSignature,
} from '@/shared/visual-similarity';
import type {
  AppSettings,
  PublishTask,
  ReviewSample,
  SelectedImageRecord,
} from '@/shared/types';
import { log } from './logger';

export interface DownloadedImage {
  url: string;
  blob: Blob;
  mime: string;
  byteLength: number;
  width: number;
  height: number;
  contentHash: string;
  pHash?: string;
  visualSignature?: VisualSignature;
}

/** 从图片字节头解析宽高，避免依赖 canvas（可单元测试） */
export function readImageDimensions(bytes: Uint8Array): { width: number; height: number; type: string } | null {
  // PNG
  if (
    bytes.length > 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    return width > 0 && height > 0 ? { width, height, type: 'image/png' } : null;
  }
  // GIF
  if (bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const width = bytes[6]! | (bytes[7]! << 8);
    const height = bytes[8]! | (bytes[9]! << 8);
    return width > 0 && height > 0 ? { width, height, type: 'image/gif' } : null;
  }
  // JPEG
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = bytes[offset + 1]!;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
      if (length < 2) break;
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        const height = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        const width = (bytes[offset + 7]! << 8) | bytes[offset + 8]!;
        return width > 0 && height > 0 ? { width, height, type: 'image/jpeg' } : null;
      }
      offset += 2 + length;
    }
    return null;
  }
  // WebP
  if (
    bytes.length > 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      return { width, height, type: 'image/webp' };
    }
    if (chunk === 'VP8 ') {
      const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
      const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
      return width > 0 && height > 0 ? { width, height, type: 'image/webp' } : null;
    }
    if (chunk === 'VP8L') {
      const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      return width > 0 && height > 0 ? { width, height, type: 'image/webp' } : null;
    }
  }
  return null;
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** aHash 感知哈希（8x8 灰度）。Service Worker 中 canvas 不可用时返回 null。 */
export async function computeAHash(blob: Blob): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(8, 8);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, 8, 8);
    const data = ctx.getImageData(0, 0, 8, 8).data;
    const gray: number[] = [];
    for (let i = 0; i < data.length; i += 4) {
      gray.push(data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114);
    }
    const avg = gray.reduce((sum, value) => sum + value, 0) / gray.length;
    let hex = '';
    for (let nibble = 0; nibble < 16; nibble++) {
      let value = 0;
      for (let bit = 0; bit < 4; bit++) {
        const index = nibble * 4 + bit;
        value = (value << 1) | ((gray[index] ?? 0) > avg ? 1 : 0);
      }
      hex += value.toString(16);
    }
    bitmap.close?.();
    return hex;
  } catch {
    return null;
  }
}

/** 32x32 低分辨率结构签名，用于不调用模型的本地视觉相似度排序。 */
export async function computeVisualSignature(blob: Blob): Promise<VisualSignature | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(32, 32);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) {
      bitmap.close?.();
      return null;
    }
    const side = Math.min(bitmap.width, bitmap.height);
    const sourceX = Math.max(0, (bitmap.width - side) / 2);
    const sourceY = Math.max(0, (bitmap.height - side) / 2);
    context.drawImage(bitmap, sourceX, sourceY, side, side, 0, 0, 32, 32);
    const imageData = context.getImageData(0, 0, 32, 32);
    bitmap.close?.();
    return buildVisualSignature(imageData.data, imageData.width, imageData.height);
  } catch {
    return null;
  }
}

export async function downloadImage(url: string, timeoutMs = 20000): Promise<DownloadedImage | null> {
  const normalized = normalizeImageUrl(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // host_permissions 覆盖 alicdn/aliimg，Service Worker 可直接请求
    const response = await fetch(normalized, {
      credentials: 'include',
      signal: controller.signal,
      cache: 'force-cache',
    });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob.size || blob.size > MAX_IMAGE_BYTES) return null;
    const buffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const dims = readImageDimensions(bytes);
    if (!dims) return null;
    const [contentHash, pHash, visualSignature] = await Promise.all([
      sha256Hex(buffer),
      computeAHash(blob),
      computeVisualSignature(blob),
    ]);
    if (!pHash) return null;
    return {
      url: normalized,
      blob,
      mime: blob.type || dims.type,
      byteLength: blob.size,
      width: dims.width,
      height: dims.height,
      contentHash,
      pHash,
      visualSignature: visualSignature ?? undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await worker(items[index]!, index);
    }
  });
  await Promise.all(runners);
  return results;
}

export interface ImagePipelineResult {
  records: SelectedImageRecord[];
  added: number;
  reviewCount: number;
  found: number;
  downloaded: number;
  failed: number;
  rejected: number;
}

export type ReviewImageSource = '1688' | 'taobao';

interface PendingCandidate {
  candidate: ImageCandidate;
  record: SelectedImageRecord;
}

interface VisualReference {
  url: string;
  signature: VisualSignature;
}

const visualReferenceCache = new Map<string, Promise<VisualReference | null>>();

function loadVisualReference(url: string): Promise<VisualReference | null> {
  const cached = visualReferenceCache.get(url);
  if (cached) return cached;
  const pending = downloadImage(url).then((image) =>
    image?.visualSignature ? { url: image.url, signature: image.visualSignature } : null,
  );
  visualReferenceCache.set(url, pending);
  if (visualReferenceCache.size > 12) {
    const oldest = visualReferenceCache.keys().next().value;
    if (oldest) visualReferenceCache.delete(oldest);
  }
  return pending;
}

async function loadVisualReferences(urls: readonly string[]): Promise<VisualReference[]> {
  const unique = [...new Set(urls)].slice(0, 3);
  const references = await mapWithConcurrency(unique, 3, loadVisualReference);
  return references.filter((reference): reference is VisualReference => Boolean(reference));
}

function bestVisualMatch(
  signature: VisualSignature | null | undefined,
  references: readonly VisualReference[],
): { score: number; referenceUrl: string } | null {
  if (!signature || references.length === 0) return null;
  let best: { score: number; referenceUrl: string } | null = null;
  for (const reference of references) {
    const score = compareVisualSignatures(signature, reference.signature).score;
    if (!best || score > best.score) best = { score, referenceUrl: reference.url };
  }
  return best;
}

function isValidImageHost(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * 保留之前入选的图，跨商家校验图片内容后再补足目标数量。
 */
export async function collectAndSelectImages(
  task: PublishTask,
  merchantUrl: string,
  reviews: ReviewSample[],
  settings: AppSettings,
  signal?: AbortSignal,
  reviewSource: ReviewImageSource = 'taobao',
): Promise<ImagePipelineResult> {
  const maxDownloads = 40;
  const visualReferences = await loadVisualReferences(task.sourceProduct.mainImages);
  const selectedIds = new Set(task.selectedImages.map(({ id }) => id));
  const existing = (await listTaskImages(task.id)).filter((record) => selectedIds.has(record.id) && record.contentHash);
  const existingUrls = new Set(existing.map(({ url }) => url));
  const reviewImageRefs: { url: string; review: ReviewSample; imageIndex: number }[] = [];
  const seenUrl = new Set<string>();
  for (const review of reviews) {
    for (let i = 0; i < review.images.length; i++) {
      const raw = review.images[i];
      if (!raw) continue;
      const url = normalizeImageUrl(raw);
      if (!isValidImageHost(url) || seenUrl.has(url)) continue;
      seenUrl.add(url);
      reviewImageRefs.push({ url, review, imageIndex: i });
      if (reviewImageRefs.length >= maxDownloads) break;
    }
    if (reviewImageRefs.length >= maxDownloads) break;
  }

  let downloadedCount = 0;
  let failedCount = 0;
  const downloaded = await mapWithConcurrency(reviewImageRefs.filter(({ url }) => !existingUrls.has(url)), 4, async (ref) => {
    if (signal?.aborted) return null;
    const image = await downloadImage(ref.url);
    if (image) downloadedCount++;
    else failedCount++;
    return image ? { ref, image } : null;
  });

  const candidates: PendingCandidate[] = [];
  let visualCompared = 0;
  for (const [index, record] of existing.entries()) {
    const visual = bestVisualMatch(await computeVisualSignature(record.blob), visualReferences);
    if (visual) visualCompared++;
    const visualRecord = visual
      ? { ...record, visualScore: visual.score, visualMatchUrl: visual.referenceUrl }
      : record;
    candidates.push({
      record: visualRecord,
      candidate: {
        ...visualRecord,
        contentHash: visualRecord.contentHash!,
        byteLength: visualRecord.blob.size,
        reviewIndex: index - existing.length,
        imageIndex: 0,
        visualScore: visual?.score,
        preferenceRank: visualRecord.kind === 'source'
          ? 0
          : visualRecord.reviewSource === '1688' || visualRecord.sourceReviewId.startsWith('1688:')
            ? 1
            : 2,
      },
    });
  }
  const createdAt = new Date().toISOString();
  for (const item of downloaded) {
    if (!item) continue;
    const sourceReviewId = reviewSource === '1688'
      ? `1688:${merchantUrl}#${item.ref.review.reviewId}`
      : `${merchantUrl}#${item.ref.review.reviewId}`;
    const visual = bestVisualMatch(item.image.visualSignature, visualReferences);
    if (visual) visualCompared++;
    const record: SelectedImageRecord = {
      id: crypto.randomUUID(),
      taskId: task.id,
      kind: 'review',
      reviewSource,
      ...(reviewSource === 'taobao' ? { taobaoUrl: merchantUrl } : {}),
      sourceReviewId,
      createdAt,
      url: item.image.url,
      width: item.image.width,
      height: item.image.height,
      blob: item.image.blob,
      contentHash: item.image.contentHash,
      pHash: item.image.pHash,
      visualScore: visual?.score,
      visualMatchUrl: visual?.referenceUrl,
    };
    candidates.push({
      record,
      candidate: {
        url: item.image.url,
        sourceReviewId,
        width: item.image.width,
        height: item.image.height,
        byteLength: item.image.byteLength,
        contentHash: item.image.contentHash,
        pHash: item.image.pHash,
        reviewIndex: item.ref.review.index,
        imageIndex: item.ref.imageIndex,
        visualScore: visual?.score,
        preferenceRank: reviewSource === '1688' ? 1 : 2,
      },
    });
  }

  const optionBase = {
    minSide: Math.max(200, settings.minImageSide),
    maxImages: TARGET_REVIEW_IMAGES,
    perReviewLimit: 2,
    hammingThreshold: 0,
    maxAspectRatio: 2.2,
    minByteLength: 4 * 1024,
    minVisualScore: 0.3,
    // 仅按绝对阈值过滤；同款图片按相似度排序，避免单张异常高分误杀其他角度。
    visualMargin: 1,
  };

  const selection = selectImages(
    candidates.map((item) => item.candidate),
    optionBase,
  );

  const selectedOrdered = orderSelected(selection.selected);
  const byCandidate = new Map(candidates.map(({ candidate, record }) => [candidate.url, record]));
  const records = selectedOrdered.flatMap(({ url, order, qualityScore }) => {
    const record = byCandidate.get(url);
    return record ? [{ ...record, order, qualityScore }] : [];
  });
  const added = records.filter(({ id }) => !selectedIds.has(id)).length;
  const selectedVisual = records.flatMap((record) => typeof record.visualScore === 'number' ? [record.visualScore] : []);
  const averageVisual = selectedVisual.length
    ? selectedVisual.reduce((sum, score) => sum + score, 0) / selectedVisual.length
    : undefined;
  const rejectedReasons = selection.rejected.reduce<Record<string, number>>((counts, item) => {
    counts[item.reason] = (counts[item.reason] ?? 0) + 1;
    return counts;
  }, {});
  await log(
    'info',
    `图片流程完成：下载成功 ${downloadedCount}，失败 ${failedCount}，视觉比对 ${visualCompared}，新增 ${added}，累计 ${records.length}`,
    task.id,
    {
      rejected: selection.rejected.length,
      lowVisualRejected: selection.rejected.filter((item) =>
        item.reason === 'low-visual-similarity' || item.reason === 'below-visual-match-band').length,
      averageVisualScore: averageVisual?.toFixed(3),
      rejectedReasons,
    },
  );

  return {
    records,
    added,
    reviewCount: reviews.length,
    found: reviewImageRefs.length,
    downloaded: downloadedCount,
    failed: failedCount,
    rejected: selection.rejected.length,
  };
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_SEARCH_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_IMAGE_EDGE = 1600;

/** 只转换发送给闲鱼的副本，保留缓存原图。按文件头判断类型，避免 CDN 返回通用 MIME。 */
export async function preparePublishImage(blob: Blob): Promise<Blob> {
  const format = readImageDimensions(new Uint8Array(await blob.arrayBuffer()))?.type;
  const limit = 5 * 1024 * 1024;
  if (!format) throw new Error('无法识别评价图格式');
  const original = blob.slice(0, blob.size, format);
  if (original.size <= limit && ['image/jpeg', 'image/png', 'image/webp'].includes(format)) return original;
  const bitmap = await createImageBitmap(original);
  try {
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法创建图片画布');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.78, 0.65]) {
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      if (jpeg.type === 'image/jpeg' && jpeg.size <= limit) return jpeg;
    }
    throw new Error('图片压缩后仍超过 5 MB');
  } finally {
    bitmap.close();
  }
}

/** 下载货源主图，转换成淘宝图片搜索可上传的 JPEG 或 PNG。 */
export async function fetchTaobaoSearchImage(
  url: string,
  timeoutMs = 20000,
): Promise<{ dataUrl: string; mime: string } | null> {
  const normalized = normalizeImageUrl(url);
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(normalized, { credentials: 'include', signal: controller.signal });
    if (!response.ok) return null;
    const buffer = await response.arrayBuffer();
    if (!buffer.byteLength || buffer.byteLength > MAX_IMAGE_BYTES) return null;
    const format = readImageDimensions(new Uint8Array(buffer))?.type;
    const original = new Blob([buffer], { type: format });
    const bitmap = await createImageBitmap(original);
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      if ((format === 'image/jpeg' || format === 'image/png') &&
          longest <= MAX_SEARCH_IMAGE_EDGE && original.size <= MAX_SEARCH_IMAGE_BYTES) {
        return { dataUrl: await blobToDataUrl(original), mime: format };
      }
      const scale = Math.min(1, MAX_SEARCH_IMAGE_EDGE / longest);
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)),
        Math.max(1, Math.round(bitmap.height * scale)));
      const context = canvas.getContext('2d');
      if (!context) return null;
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
      if (jpeg.type !== 'image/jpeg' || jpeg.size > MAX_SEARCH_IMAGE_BYTES) return null;
      return { dataUrl: await blobToDataUrl(jpeg), mime: jpeg.type };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function listTaskImages(taskId: string): Promise<SelectedImageRecord[]> {
  const rows = await getDb().images.where('taskId').equals(taskId).toArray();
  return rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export async function getImageRecord(imageId: string): Promise<SelectedImageRecord | undefined> {
  return getDb().images.get(imageId);
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
}

export { DEFAULT_IMAGE_OPTIONS };
