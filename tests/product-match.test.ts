import { describe, expect, it } from 'vitest';
import { createProductMatcher } from '@/shared/product-match';

describe('product matcher hard specifications', () => {
  it('拒绝件数或尺寸明显不一致的候选', () => {
    const matcher = createProductMatcher({
      title: '白钢篆刻刀 5支套装',
      skuText: ['5支'],
    });
    expect(matcher({ title: '白钢篆刻刀 3支套装' }).reason).toContain('数量');

    const ruler = createProductMatcher({ title: '纯铜鲁班尺 30cm', skuText: [] });
    expect(ruler({ title: '纯铜鲁班尺 50cm' }).reason).toContain('cm');
  });

  it('保留件数和型号一致的候选', () => {
    const matcher = createProductMatcher({
      title: 'T12 焊台烙铁头 5支套装',
      skuText: ['K头', '刀头', '尖头'],
    });
    expect(matcher({ title: 'T12 烙铁头 5支套装 K刀尖头' }).reason).toBeUndefined();
  });
});
