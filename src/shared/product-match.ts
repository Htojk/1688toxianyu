import { queryAll, textOf } from './dom';
import { PRODUCT_BRAND_SELECTORS } from './selectors';

interface ProductEvidence {
  title: string;
  brand?: string;
  skuText?: readonly string[];
  shopName?: string;
}

type ProductMatch = { score: number; reason?: never } | { score?: never; reason: string };

const TABLE_TENNIS_BRANDS = [
  { name: '斯蒂卡', aliases: /斯[帝蒂]卡|\bstiga\b/iu },
  { name: '红双喜', aliases: /红双喜|\bdhs\b/iu },
  { name: '蝴蝶', aliases: /蝴蝶牌?|\bbutterfly\b/iu },
];
const UNBRANDED = /^(?:无(?:品牌|牌)?|无标|不详|其他|其它|无品牌\/无注册商标|oem|odm|通用|none|unbranded|generic)$/iu;
const PROMOTION_WORDS = /测试|包邮|热卖|新品|新款|批发|工厂直供|厂家直销|跨境|现货|男女通用|专用|升级版|正品|同款|官方旗舰店|正宗|商品详情/gu;

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\u200b-\u200d]/gu, '');
}

function productTitle(text: string): string {
  return normalize(text).replace(/乒乓球拍|兵[乓兵]球?拍|table\s*tennis\s*(?:rackets?|paddles?|bats?)/giu, '乒乓拍')
    .replace(/黑檀木|\bebony\b/giu, '黑檀').replace(PROMOTION_WORDS, ' ');
}

function declaredBrand(value?: string | null): string | undefined {
  const brand = value?.trim();
  return brand && brand.length <= 60 && !UNBRANDED.test(brand.replace(/\s+/gu, '')) ? brand : undefined;
}

export function readProductBrand(root: Document | Element): string | undefined {
  const cardBrand = 'getAttribute' in root ? declaredBrand(root.getAttribute('data-brand')) : undefined;
  if (cardBrand) return cardBrand;

  const selectors = 'getAttribute' in root ? [...PRODUCT_BRAND_SELECTORS, '[data-brand]'] : PRODUCT_BRAND_SELECTORS;
  for (const element of queryAll(root, selectors)) {
    const itemProp = element.getAttribute('itemprop');
    const attrName = element.getAttribute('data-attr-name');
    const value = textOf(element);
    const brand = declaredBrand(element.getAttribute('data-brand') ??
      ((itemProp === 'brand' || attrName === '品牌' || element.closest('[itemprop="brand"]')) ? value.replace(/^品牌\s*[:：]?\s*/u, '')
        : value.match(/^品牌\s*[:：]?\s*(.{1,60})$/u)?.[1]));
    if (brand) return brand;
  }
}

function brandOf(evidence: ProductEvidence, tableTennis: boolean): { key: string; label: string } | undefined {
  const explicit = declaredBrand(evidence.brand ?? evidence.title.match(/(?:品牌|brand)\s*[:：]\s*([^，,；;|\s]+)/iu)?.[1]);
  const text = explicit ?? (tableTennis ? `${normalize(evidence.title)} ${normalize(evidence.shopName ?? '')}` : '');
  const known = TABLE_TENNIS_BRANDS.find(({ aliases }) => aliases.test(text));
  if (known) return { key: known.name, label: known.name };
  if (explicit) return { key: normalize(explicit).replace(/[^\p{L}\p{N}]/gu, ''), label: explicit };
}

function isTableTennis(title: string): boolean {
  return /乒乓|底板.{0,4}(?:直拍|横拍)|table\s*tennis/u.test(title);
}

function tableTennisForm(title: string): string | undefined {
  if (/乒乓(?:球)?拍(?:包|套(?:$|\s|保护|收纳|防水|硬壳))|单卖拍套|球拍收纳包/u.test(title) && !/附|赠|送拍套|含拍套/u.test(title)) return '拍套';
  if (/裸板|仅底板|单底板|底板(?:横拍|直拍|直板|横板)?(?:$|\s)/u.test(title) && !/成品拍|已贴胶|双面反胶/u.test(title)) return '底板';
  if (/套胶|胶皮/u.test(title) && !/乒乓拍|成品拍|底板/u.test(title)) return '胶皮';
  if (/乒乓拍|成品拍/u.test(title)) return '成品拍';
  if (/底板/u.test(title)) return '底板';
}

function modelNumbers(title: string): string[] {
  return [...normalize(title).matchAll(/\b[a-z]{1,6}-?\d{2,6}[a-z]?\b/gu)].map(([model]) => model.replace('-', ''));
}

function titleGrams(title: string): Set<string> {
  const grams = new Set<string>();
  for (const [word] of title.matchAll(/\b[a-z]{3,}\b/gu)) grams.add(word);
  for (const [word] of title.matchAll(/\p{Script=Han}{2,}/gu)) {
    for (let index = 0; index < word.length - 1; index++) grams.add(word.slice(index, index + 2));
  }
  return grams;
}

interface HardSpecs {
  quantities: Map<string, Set<string>>;
  measurements: Map<string, Set<string>>;
  models: Set<string>;
}

const QUANTITY_PATTERN = /(\d+(?:\.\d+)?)(件套|件装|片装|支|枚|格|层|件|个|只|片|套|本|张|根|条|把|块|双|对)/gu;
const MEASUREMENT_PATTERN = /(\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?)(mm|cm|ml|kg|g|寸)/gu;
const MODEL_PATTERN = /\b(?:[a-z]{1,6}-?\d{1,6}|a3)\b/gu;

function hardSpecs(text: string): HardSpecs {
  const compact = normalize(text).replace(/\s+/gu, '');
  const quantities = new Map<string, Set<string>>();
  const measurements = new Map<string, Set<string>>();
  const models = new Set<string>();
  const add = (map: Map<string, Set<string>>, key: string, value: string) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key)!.add(value.replace(/^0+(?=\d)/u, ''));
  };
  for (const match of compact.matchAll(QUANTITY_PATTERN)) {
    const unit = match[2]!.replace(/^(?:件套|件装|片装)$/u, '件')!;
    add(quantities, unit, match[1]!);
  }
  for (const match of compact.matchAll(MEASUREMENT_PATTERN)) add(measurements, match[2]!, match[1]!);
  for (const match of compact.matchAll(MODEL_PATTERN)) models.add(match[0]!.replace('-', ''));
  return { quantities, measurements, models };
}

function conflictsForMeasuredUnit(source: Map<string, Set<string>>, candidate: Map<string, Set<string>>): string | undefined {
  for (const [unit, values] of source) {
    const candidateValues = candidate.get(unit);
    if (candidateValues?.size && ![...values].some((value) => candidateValues.has(value))) {
      return `候选标注的${unit}规格与货源不一致。`;
    }
  }
}

/** 图搜只提供候选。用明确的商品信息筛选后，再交给销量排序。 */
export function createProductMatcher(source: ProductEvidence): (candidate: ProductEvidence) => ProductMatch {
  const sourceTitle = productTitle(source.title);
  const sourceIsTableTennis = isTableTennis(sourceTitle);
  const sourceForm = tableTennisForm(sourceTitle);
  const sourceBrand = brandOf(source, sourceIsTableTennis);
  const sourceModels = modelNumbers(source.title);
  const sourceSpecs = hardSpecs([source.title, ...(source.skuText ?? [])].join(' '));
  const sourceGrams = titleGrams(sourceTitle);
  const sourceText = [sourceTitle, ...(source.skuText ?? []).map(productTitle)].join(' ');
  const hasEbony = (text: string) => /黑檀/u.test(text.replace(/仿黑檀|黑檀(?:色|纹)/gu, ''));
  const needsEbony = sourceIsTableTennis && hasEbony(sourceText);

  return (candidate) => {
    if (!candidate.title.trim()) return { reason: '商品标题缺失，无法核对同款。' };
    const title = productTitle(candidate.title);
    const candidateBrand = brandOf(candidate, sourceIsTableTennis || isTableTennis(title));
    if (candidateBrand && (!sourceBrand || sourceBrand.key !== candidateBrand.key)) {
      return { reason: sourceBrand ? `货源品牌为${sourceBrand.label}，候选标注${candidateBrand.label}。`
        : `货源未注明品牌，候选标注${candidateBrand.label}。` };
    }
    if (sourceBrand && !candidateBrand) return { reason: `候选未能核对到货源品牌${sourceBrand.label}。` };

    const candidateForm = tableTennisForm(title);
    if (sourceIsTableTennis && (!isTableTennis(title) || (sourceForm && sourceForm !== candidateForm))) {
      return { reason: '候选的商品品类或球拍形式与货源不一致。' };
    }
    if (needsEbony && !hasEbony(title)) return { reason: '候选未显示货源的黑檀规格。' };

    const models = modelNumbers(candidate.title);
    if (sourceModels.length && !sourceModels.some((model) => models.includes(model))) {
      return { reason: '候选未显示与货源一致的型号。' };
    }
    const candidateSpecs = hardSpecs(candidate.title);
    const quantityConflict = conflictsForMeasuredUnit(sourceSpecs.quantities, candidateSpecs.quantities);
    if (quantityConflict) return { reason: quantityConflict.replace('规格', '数量') };
    const measurementConflict = conflictsForMeasuredUnit(sourceSpecs.measurements, candidateSpecs.measurements);
    if (measurementConflict) return { reason: measurementConflict };
    if (sourceSpecs.models.size && candidateSpecs.models.size &&
        ![...sourceSpecs.models].some((model) => candidateSpecs.models.has(model))) {
      return { reason: '候选标注的具体型号与货源不一致。' };
    }
    if (needsEbony && sourceForm && candidateForm === sourceForm) return { score: 3 };

    const candidateGrams = titleGrams(title);
    const shared = [...sourceGrams].filter((gram) => candidateGrams.has(gram)).length;
    const coverage = shared / Math.max(1, sourceGrams.size);
    const compact = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '');
    const from = compact(sourceTitle);
    const to = compact(title);
    if (from.length >= 3 && to.includes(from)) return { score: 3 };
    if (shared >= 2 && coverage >= 0.5) return { score: coverage >= 0.75 ? 3 : 2 };
    return { reason: '候选标题与货源的品类或关键规格重合不足。' };
  };
}
