import { beforeAll, describe, expect, it } from 'vitest';
import { Window } from 'happy-dom';
import { collect1688ReviewsFromDom } from '@/adapters/alibaba-1688-reviews';

const win = new Window({ url: 'https://detail.1688.com/offer/123456.html' });

beforeAll(() => {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = win;
  globals.document = win.document;
  globals.HTMLMetaElement = win.HTMLMetaElement;
  const elementProto = win.Element.prototype as unknown as {
    getBoundingClientRect: (...args: unknown[]) => unknown;
  };
  elementProto.getBoundingClientRect = () => ({
    x: 0, y: 0, top: 0, left: 0, right: 600, bottom: 400, width: 600, height: 400,
    toJSON: () => ({}),
  });
});

describe('1688 用户评价图提取', () => {
  it('只读取评价卡片中的真实晒图并排除头像和普通商品图', () => {
    win.document.body.innerHTML = `
      <div data-testid="offer-title">白钢篆刻刀 手工石刻印章刀</div>
      <div class="product-gallery"><img src="https://cbu01.alicdn.com/product-main.jpg"></div>
      <div class="reviewItem--abc">
        <div class="user"><img class="avatar--x" src="https://cbu01.alicdn.com/avatar.png"></div>
        <div class="reviewContent--x">匿名买家：收到后刻了几方印，刀口很整齐，石头刻字也稳。</div>
        <div class="media--x">
          <img src="https://cbu01.alicdn.com/review-one.jpg_400x400.jpg">
          <img data-src="//cbu01.alicdn.com/review-two.jpg">
        </div>
      </div>
      <div class="commentItem--def">
        <div class="content">包装完整，实物和描述一致，又回购了两支平口刀。</div>
        <div class="photoList--x"><img src="https://cbu01.alicdn.com/review-three.jpg"></div>
      </div>`;

    const collected = collect1688ReviewsFromDom(win.document as unknown as Document);
    expect(collected.productTitle).toBe('白钢篆刻刀 手工石刻印章刀');
    expect(collected.reviewAreaFound).toBe(true);
    expect(collected.reviews).toHaveLength(2);
    expect(collected.reviews[0]?.images).toEqual([
      'https://cbu01.alicdn.com/review-one.jpg',
      'https://cbu01.alicdn.com/review-two.jpg',
    ]);
    expect(collected.reviews[1]?.images).toEqual([
      'https://cbu01.alicdn.com/review-three.jpg',
    ]);
    expect(collected.reviews.flatMap((review) => review.images)).not.toContain(
      'https://cbu01.alicdn.com/avatar.png',
    );
  });
});
