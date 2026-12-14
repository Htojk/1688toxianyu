import { describe, expect, it } from 'vitest';
import {
  buildVisualSignature,
  compareVisualSignatures,
} from '@/shared/visual-similarity';

const SIZE = 32;

function image(fill: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const [r, g, b] = fill(x, y);
      const offset = (y * SIZE + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 255;
    }
  }
  return data;
}

function signature(fill: (x: number, y: number) => [number, number, number]) {
  return buildVisualSignature(image(fill), SIZE, SIZE);
}

describe('visual similarity', () => {
  it('相同图片得到接近满分', () => {
    const sample = signature((x, y) => (x > 8 && x < 24 && y > 10 && y < 18 ? [40, 70, 120] : [245, 245, 245]));
    const result = compareVisualSignatures(sample, sample);
    expect(result.score).toBeGreaterThan(0.98);
  });

  it('左右翻转的同一结构仍保持较高相似度', () => {
    const left = signature((x, y) => (x < 14 && y > 8 && y < 24 ? [35, 35, 35] : [245, 245, 245]));
    const right = signature((x, y) => (x > 17 && y > 8 && y < 24 ? [35, 35, 35] : [245, 245, 245]));
    const result = compareVisualSignatures(left, right);
    expect(result.mirrored).toBe(true);
    expect(result.score).toBeGreaterThan(0.75);
  });

  it('不同颜色和结构的图片分数更低', () => {
    const product = signature((x, y) => (x > 8 && x < 24 && y > 10 && y < 18 ? [40, 70, 120] : [245, 245, 245]));
    const different = signature((x, y) => (y > 4 && y < 8 ? [210, 30, 30] : [20, 90, 40]));
    expect(compareVisualSignatures(product, different).score).toBeLessThan(0.55);
  });
});
