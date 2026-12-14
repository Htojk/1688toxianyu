/**
 * 轻量本地视觉相似度。
 *
 * 不调用模型，使用低分辨率灰度结构、梯度方向和颜色分布生成紧凑签名。
 * 它只负责候选排序和评价图筛选；最终发布仍保留人工确认。
 */

export interface VisualSignature {
  /** 8x8 空间灰度结构，已去均值并归一化 */
  spatial: number[];
  /** 4x4 区域 x 4 个梯度方向的局部边缘分布 */
  edges: number[];
  /** 4x4x4 RGB 颜色直方图 */
  color: number[];
}

export interface VisualSimilarity {
  score: number;
  spatial: number;
  edge: number;
  color: number;
  mirrored: boolean;
}

const GRID = 8;
const EDGE_GRID = 4;
const COLOR_BINS = 4;
const EDGE_BINS = 4;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function normalizeL2(values: number[]): number[] {
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  return norm > 0 ? values.map((value) => value / norm) : values.slice();
}

function normalizeSpatial(values: number[]): number[] {
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  return normalizeL2(values.map((value) => value - mean));
}

function cosine(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < length; index++) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  return leftNorm > 0 && rightNorm > 0 ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
}

function colorIntersection(left: number[], right: number[]): number {
  let score = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index++) score += Math.min(left[index] ?? 0, right[index] ?? 0);
  return clamp01(score);
}

function borderUniformity(rgba: Uint8ClampedArray, width: number, height: number): { uniform: boolean; rgb: [number, number, number] } {
  let count = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x > 1 && x < width - 2 && y > 1 && y < height - 2) continue;
      const offset = (y * width + x) * 4;
      red += rgba[offset] ?? 255;
      green += rgba[offset + 1] ?? 255;
      blue += rgba[offset + 2] ?? 255;
      count++;
    }
  }
  const mean: [number, number, number] = [
    red / Math.max(1, count),
    green / Math.max(1, count),
    blue / Math.max(1, count),
  ];
  let variance = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x > 1 && x < width - 2 && y > 1 && y < height - 2) continue;
      const offset = (y * width + x) * 4;
      const dr = (rgba[offset] ?? 255) - mean[0];
      const dg = (rgba[offset + 1] ?? 255) - mean[1];
      const db = (rgba[offset + 2] ?? 255) - mean[2];
      variance += (dr * dr + dg * dg + db * db) / 3;
    }
  }
  const deviation = Math.sqrt(variance / Math.max(1, count));
  return { uniform: deviation < 24, rgb: mean };
}

/** 从 32x32 左右的 RGBA 缩略图生成视觉签名。 */
export function buildVisualSignature(rgba: Uint8ClampedArray, width: number, height: number): VisualSignature {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { spatial: new Array(GRID * GRID).fill(0), edges: new Array(EDGE_GRID * EDGE_GRID * EDGE_BINS).fill(0), color: new Array(COLOR_BINS ** 3).fill(0) };
  }

  const background = borderUniformity(rgba, width, height);
  const gray = new Float32Array(width * height);
  const weights = new Float32Array(width * height);
  const spatial = new Array(GRID * GRID).fill(0);
  const color = new Array(COLOR_BINS ** 3).fill(0);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const offset = p * 4;
      const red = rgba[offset] ?? 255;
      const green = rgba[offset + 1] ?? 255;
      const blue = rgba[offset + 2] ?? 255;
      gray[p] = red * 0.299 + green * 0.587 + blue * 0.114;

      const nx = x / Math.max(1, width - 1) * 2 - 1;
      const ny = y / Math.max(1, height - 1) * 2 - 1;
      const center = Math.exp(-(nx * nx + ny * ny) / (2 * 0.36 * 0.36));
      let weight = 0.12 + 0.88 * center;
      if (background.uniform) {
        const distance = Math.sqrt(
          (red - background.rgb[0]) ** 2 + (green - background.rgb[1]) ** 2 + (blue - background.rgb[2]) ** 2,
        );
        weight *= 0.12 + 0.88 * clamp01(distance / 90);
      }
      weights[p] = weight;

      const cellX = Math.min(GRID - 1, Math.floor(x / width * GRID));
      const cellY = Math.min(GRID - 1, Math.floor(y / height * GRID));
      spatial[cellY * GRID + cellX] = (spatial[cellY * GRID + cellX] ?? 0) + gray[p]! * weight;

      const colorIndex =
        Math.min(COLOR_BINS - 1, Math.floor(red / 256 * COLOR_BINS)) * COLOR_BINS * COLOR_BINS +
        Math.min(COLOR_BINS - 1, Math.floor(green / 256 * COLOR_BINS)) * COLOR_BINS +
        Math.min(COLOR_BINS - 1, Math.floor(blue / 256 * COLOR_BINS));
      color[colorIndex] = (color[colorIndex] ?? 0) + weight;
    }
  }

  const edges = new Array(EDGE_GRID * EDGE_GRID * EDGE_BINS).fill(0);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x;
      const dx = (gray[p + 1] ?? 0) - (gray[p - 1] ?? 0);
      const dy = (gray[p + width] ?? 0) - (gray[p - width] ?? 0);
      const magnitude = Math.sqrt(dx * dx + dy * dy);
      if (magnitude < 2) continue;
      const angle = Math.atan2(dy, dx);
      const normalized = angle < 0 ? angle + Math.PI : angle;
      const bin = Math.min(EDGE_BINS - 1, Math.floor(normalized / Math.PI * EDGE_BINS));
      const cellX = Math.min(EDGE_GRID - 1, Math.floor(x / width * EDGE_GRID));
      const cellY = Math.min(EDGE_GRID - 1, Math.floor(y / height * EDGE_GRID));
      const weight = weights[p] ?? 1;
      const index = (cellY * EDGE_GRID + cellX) * EDGE_BINS + bin;
      edges[index] = (edges[index] ?? 0) + magnitude * weight;
    }
  }

  const colorTotal = color.reduce((sum, value) => sum + value, 0);
  return {
    spatial: normalizeSpatial(spatial),
    edges: normalizeL2(edges),
    color: color.map((value) => value / Math.max(1, colorTotal)),
  };
}

/** 水平镜像会改变空间位置和梯度方向，用于容忍左右翻转的实拍图。 */
export function mirrorVisualSignature(signature: VisualSignature): VisualSignature {
  const spatial = new Array(GRID * GRID).fill(0);
  const edges = new Array(EDGE_GRID * EDGE_GRID * EDGE_BINS).fill(0);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) spatial[y * GRID + (GRID - 1 - x)] = signature.spatial[y * GRID + x] ?? 0;
  }
  // 梯度的方向按无向轴处理，水平翻转后 0↔3、1↔2。
  const mirroredBins = [3, 2, 1, 0];
  for (let y = 0; y < EDGE_GRID; y++) {
    for (let x = 0; x < EDGE_GRID; x++) {
      for (let bin = 0; bin < EDGE_BINS; bin++) {
        const target = (y * EDGE_GRID + (EDGE_GRID - 1 - x)) * EDGE_BINS + mirroredBins[bin]!;
        edges[target] = signature.edges[(y * EDGE_GRID + x) * EDGE_BINS + bin] ?? 0;
      }
    }
  }
  return { spatial, edges, color: signature.color.slice() };
}

function compareOne(left: VisualSignature, right: VisualSignature): Omit<VisualSimilarity, 'mirrored'> {
  const spatial = clamp01((cosine(left.spatial, right.spatial) + 1) / 2);
  const edge = clamp01(cosine(left.edges, right.edges));
  const color = colorIntersection(left.color, right.color);
  return {
    spatial,
    edge,
    color,
    score: clamp01(spatial * 0.32 + edge * 0.48 + color * 0.2),
  };
}

/** 比较两张图片；翻转版本取较高分，减少左右构图差异影响。 */
export function compareVisualSignatures(left: VisualSignature, right: VisualSignature): VisualSimilarity {
  const direct = compareOne(left, right);
  const mirrored = compareOne(left, mirrorVisualSignature(right));
  return mirrored.score > direct.score ? { ...mirrored, mirrored: true } : { ...direct, mirrored: false };
}

