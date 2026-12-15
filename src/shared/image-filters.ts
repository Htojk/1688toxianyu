/**
 * 买家秀图片筛选（纯函数，便于单元测试）。
 * 规则来自设计文档 6.5：最短边 >= 500、近重复过滤、同一评价最多 2-3 张、
 * 优先横向/方形、最多 6-9 张。
 */

export interface ImageCandidate {
  url: string;
  /** 来源评价标识（或 1688 主图的 'source-1688'） */
  sourceReviewId: string;
  width: number;
  height: number;
  byteLength: number;
  /** 精确内容哈希（例如 SHA-256 hex） */
  contentHash: string;
  /** 感知哈希（aHash 64bit hex），页面环境不可用时可为空 */
  pHash?: string;
  /** 评价在页面上的顺序，越小越靠前 */
  reviewIndex: number;
  /** 图片在评价内的顺序 */
  imageIndex: number;
  /** 与 1688 商品参考图的本地视觉相似度，0-1 */
  visualScore?: number;
  /** 越小越优先：0 为用户确认的商品图，1 为 1688 评价图，2 为淘宝买家秀补充图 */
  preferenceRank?: number;
}

export interface SelectImagesOptions {
  minSide: number;
  maxImages: number;
  /** 每条评价最多保留的图片数 */
  perReviewLimit: number;
  /** pHash 汉明距离阈值（<= 视为近重复） */
  hammingThreshold: number;
  /** 允许的最大宽高比（长图/详情截图会被排除） */
  maxAspectRatio: number;
  /** 最小文件字节数 */
  minByteLength: number;
  /** 有视觉分数时，低于该绝对分数的图片不采用 */
  minVisualScore: number;
  /** 只保留与最高相似度相差不超过该范围的图片 */
  visualMargin: number;
}

export const DEFAULT_IMAGE_OPTIONS: SelectImagesOptions = {
  minSide: 500,
  maxImages: 9,
  perReviewLimit: 3,
  hammingThreshold: 0,
  maxAspectRatio: 2.2,
  minByteLength: 4 * 1024,
  minVisualScore: 0.3,
  visualMargin: 1,
};

export type RejectReason =
  | 'too-small-side'
  | 'bad-aspect'
  | 'too-small-file'
  | 'invalid-size'
  | 'duplicate-content'
  | 'near-duplicate'
  | 'per-review-limit'
  | 'max-images'
  | 'low-visual-similarity'
  | 'below-visual-match-band';

export interface RejectedCandidate {
  url: string;
  reason: RejectReason;
}

export interface SelectImagesResult {
  selected: ImageCandidate[];
  rejected: RejectedCandidate[];
}

export function hexToBits(hex: string): number[] | null {
  const cleaned = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(cleaned)) return null;
  const bits: number[] = [];
  for (const char of cleaned) {
    const nibble = parseInt(char, 16);
    for (let bit = 3; bit >= 0; bit--) bits.push((nibble >> bit) & 1);
  }
  return bits;
}

export function hammingDistance(a: string, b: string): number {
  const bitsA = hexToBits(a);
  const bitsB = hexToBits(b);
  if (!bitsA || !bitsB) return Number.POSITIVE_INFINITY;
  let distance = 0;
  for (let i = 0; i < bitsA.length; i++) {
    if (bitsA[i] !== bitsB[i]) distance++;
  }
  return distance;
}

export function aspectScore(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 0;
  const ratio = width / height;
  // 方形/横向最佳，竖图递减
  if (ratio >= 0.9) return 2;
  if (ratio >= 0.65) return 1;
  return 0;
}

/**
 * 选择可用图片。先按评价顺序、再按尺寸得分排序；同一评价内优先较大图片。
 * 结果最多 maxImages 张。
 */
export function selectImages(
  candidates: ImageCandidate[],
  options: Partial<SelectImagesOptions> = {},
): SelectImagesResult {
  const opts: SelectImagesOptions = { ...DEFAULT_IMAGE_OPTIONS, ...options };
  const selected: ImageCandidate[] = [];
  const rejected: RejectedCandidate[] = [];
  const perReviewCount = new Map<string, number>();
  const contentHashes = new Set<string>();
  const pHashes: string[] = [];

  const hasVisualScores = candidates.some((candidate) => typeof candidate.visualScore === 'number');
  const viableVisualScores = candidates.filter((candidate) =>
    candidate.width >= opts.minSide && candidate.height >= opts.minSide &&
    Math.max(candidate.width / candidate.height, candidate.height / candidate.width) <= opts.maxAspectRatio &&
    candidate.byteLength >= opts.minByteLength && typeof candidate.visualScore === 'number',
  ).map((candidate) => candidate.visualScore!);
  // 用前三高分均值做参考，避免一张异常高分的背景/构图把同款实拍全部挤掉。
  const topVisualScores = viableVisualScores.sort((left, right) => right - left).slice(0, 3);
  const visualReference = topVisualScores.length
    ? topVisualScores.reduce((sum, score) => sum + score, 0) / topVisualScores.length
    : undefined;
  const visualFloor = visualReference === undefined
    ? undefined
    : Math.max(opts.minVisualScore, visualReference - opts.visualMargin);

  // 有视觉分数时先保留更像货源的商品实拍，再考虑评价顺序。
  const sorted = [...candidates].sort((a, b) => {
    const priorityDiff = (a.preferenceRank ?? 1) - (b.preferenceRank ?? 1);
    if (priorityDiff !== 0) return priorityDiff;
    if (hasVisualScores) {
      const visualDiff = (b.visualScore ?? -1) - (a.visualScore ?? -1);
      if (Math.abs(visualDiff) > 0.000001) return visualDiff;
    }
    if (a.reviewIndex !== b.reviewIndex) return a.reviewIndex - b.reviewIndex;
    if (a.imageIndex !== b.imageIndex) return a.imageIndex - b.imageIndex;
    return b.width * b.height - a.width * a.height;
  });

  for (const candidate of sorted) {
    if (selected.length >= opts.maxImages) {
      rejected.push({ url: candidate.url, reason: 'max-images' });
      continue;
    }
    if (candidate.width <= 0 || candidate.height <= 0) {
      rejected.push({ url: candidate.url, reason: 'invalid-size' });
      continue;
    }
    if (Math.min(candidate.width, candidate.height) < opts.minSide) {
      rejected.push({ url: candidate.url, reason: 'too-small-side' });
      continue;
    }
    const maxRatio = Math.max(candidate.width / candidate.height, candidate.height / candidate.width);
    if (maxRatio > opts.maxAspectRatio) {
      rejected.push({ url: candidate.url, reason: 'bad-aspect' });
      continue;
    }
    if (candidate.byteLength < opts.minByteLength) {
      rejected.push({ url: candidate.url, reason: 'too-small-file' });
      continue;
    }
    if (visualFloor !== undefined && typeof candidate.visualScore === 'number' &&
        (candidate.preferenceRank ?? 2) > 1) {
      if (candidate.visualScore < opts.minVisualScore) {
        rejected.push({ url: candidate.url, reason: 'low-visual-similarity' });
        continue;
      }
      if (candidate.visualScore < visualFloor) {
        rejected.push({ url: candidate.url, reason: 'below-visual-match-band' });
        continue;
      }
    }
    if (contentHashes.has(candidate.contentHash)) {
      rejected.push({ url: candidate.url, reason: 'duplicate-content' });
      continue;
    }
    if (candidate.pHash) {
      const nearDup = pHashes.some((hash) => hammingDistance(hash, candidate.pHash!) <= opts.hammingThreshold);
      if (nearDup) {
        rejected.push({ url: candidate.url, reason: 'near-duplicate' });
        continue;
      }
    }
    const used = perReviewCount.get(candidate.sourceReviewId) ?? 0;
    if (used >= opts.perReviewLimit) {
      rejected.push({ url: candidate.url, reason: 'per-review-limit' });
      continue;
    }

    selected.push(candidate);
    perReviewCount.set(candidate.sourceReviewId, used + 1);
    contentHashes.add(candidate.contentHash);
    if (candidate.pHash) pHashes.push(candidate.pHash);
  }

  return { selected, rejected };
}

/** 将排序后的候选转换成带 order / qualityScore 的输出 */
export function orderSelected<T extends ImageCandidate>(
  selected: T[],
): (T & { order: number; qualityScore: number })[] {
  return selected.map((item, index) => ({ ...item, order: index, qualityScore: aspectScore(item.width, item.height) }));
}
