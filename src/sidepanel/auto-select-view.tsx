import { useEffect, useState } from 'react';
import { sendRuntimeMessage } from '@/shared/messages';
import {
  DEFAULT_TARGET_RETAIL_PRICE,
  formatScoutCount,
  SCOUT_CRITERIA,
  type AutoSelectionResult,
  type ScoredScoutProduct,
} from '@/shared/product-scout';

const LAST_RESULT_KEY = 'autoSelectionLastResult';

function shippingText(product: ScoredScoutProduct): string {
  if (product.shippingCost === undefined) return '待核验';
  return product.shippingCost === 0 ? '包邮' : `¥${product.shippingCost.toFixed(1)}`;
}

function positiveRateText(product: ScoredScoutProduct): string {
  return product.positiveRate === undefined ? '待核验' : `${product.positiveRate.toFixed(1)}%`;
}

function salesText(product: ScoredScoutProduct): string {
  return product.salesLabel || formatScoutCount(product.salesCount);
}

function fulfillmentText(product: ScoredScoutProduct): string {
  if (product.dispatchHours !== undefined) return `${product.dispatchHours}h`;
  if (product.tags.some((tag) => /一件代发|支持代发/u.test(tag))) return '可代发';
  return '待核验';
}

export function AutoSelectView() {
  const [query, setQuery] = useState('');
  const [targetPrice, setTargetPrice] = useState(String(DEFAULT_TARGET_RETAIL_PRICE));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AutoSelectionResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    void chrome.storage.local.get(LAST_RESULT_KEY).then((stored) => {
      if (cancelled) return;
      const previous = stored[LAST_RESULT_KEY] as AutoSelectionResult | undefined;
      if (previous?.selected?.length) setResult(previous);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const runSelection = async () => {
    const normalizedQuery = query.trim();
    if (normalizedQuery.length < 2) {
      setError('请输入至少 2 个字的商品类目或关键词');
      return;
    }
    const parsedTarget = Number(targetPrice);
    if (!Number.isFinite(parsedTarget) || parsedTarget < 20 || parsedTarget > 1000) {
      setError('参考闲鱼售价需在 20-1000 元之间');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const response = await sendRuntimeMessage<AutoSelectionResult>({
        type: 'AUTO_SELECT_PRODUCTS',
        query: normalizedQuery,
        targetRetailPrice: parsedTarget,
      });
      if (!response.ok) {
        setError(
          response.error.detail
            ? `${response.error.message}（${response.error.detail}）`
            : response.error.message,
        );
        return;
      }
      const next = response.data ?? null;
      setResult(next);
      if (next) await chrome.storage.local.set({ [LAST_RESULT_KEY]: next });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const openProduct = async (product: ScoredScoutProduct) => {
    await chrome.tabs.create({ url: product.url, active: true });
  };

  return (
    <div className="scout-view">
      {error && <div className="error-box">{error}</div>}

      <div className="card">
        <h3>按类目自动选品</h3>
        <label className="field">
          <span>商品类目或关键词</span>
          <input
            type="text"
            value={query}
            placeholder="例如：文房篆刻、模型工具、钓鱼收纳"
            maxLength={60}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !busy) void runSelection();
            }}
          />
        </label>
        <label className="field">
          <span>参考闲鱼售价（用于估算毛利）</span>
          <input
            type="number"
            min={20}
            max={1000}
            step={1}
            value={targetPrice}
            onChange={(event) => setTargetPrice(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn primary scout-submit"
          disabled={busy || query.trim().length < 2}
          onClick={() => void runSelection()}
        >
          {busy ? '正在筛选并补查详情…' : '筛选 3 个并打开详情'}
        </button>
        <div className="muted small scout-footnote">
          只读 1688 搜索和商品详情，不会自动发布或绕过登录、验证码。
        </div>
      </div>

      <div className="card">
        <h3>综合评分角度</h3>
        <div className="scout-criteria">
          {SCOUT_CRITERIA.map((criterion) => (
            <div className="scout-criterion" key={criterion.key}>
              <span>{criterion.label}</span>
              <b>{criterion.weight}%</b>
            </div>
          ))}
        </div>
      </div>

      {busy && (
        <div className="notice">
          正在扫描 1688 搜索结果，并补查候选商品的好评率、运费、复购与代发条件。
        </div>
      )}

      {result && !busy && (
        <div className="scout-results">
          <div className="scout-results-head">
            <div>
              <h3>已选出 {result.selected.length} 个商品</h3>
              <div className="muted small">
                类目“{result.query}” · 扫描 {result.scannedCount} 个 · 补查 {result.enrichedCount} 个
              </div>
              {result.semanticReview?.intent && (
                <div className="muted small scout-intent">
                  识别意图：{result.semanticReview.intent}
                </div>
              )}
            </div>
            <div className="scout-result-badges">
              <div className={`scout-ai-badge ${result.semanticReview?.used ? 'used' : ''}`}>
                {result.semanticReview?.used ? '大模型语义复核' : '关键词语义复核'}
              </div>
              <div className="scout-opened">{result.openedTabIds.length} 个详情已打开</div>
            </div>
          </div>

          {result.warnings.length > 0 && (
            <div className="warning-box">
              {result.warnings.map((warning) => (
                <div key={warning}>{warning}</div>
              ))}
            </div>
          )}

          {result.selected.map((product, index) => (
            <article className="card scout-result-card" key={product.offerId}>
              <div className="scout-result-top">
                <span className="scout-rank">{index + 1}</span>
                <div className="scout-title">{product.title}</div>
                <div className="scout-score">
                  <strong>{product.score.toFixed(1)}</strong>
                  <span>综合分</span>
                </div>
              </div>

              <div className="scout-metrics">
                <div><span>销量</span><b>{salesText(product)}</b></div>
                <div><span>采购价</span><b>¥{product.price?.toFixed(1) ?? '—'}</b></div>
                <div><span>运费</span><b>{shippingText(product)}</b></div>
                <div><span>好评率</span><b>{positiveRateText(product)}</b></div>
                <div><span>预计毛利</span><b className={product.estimatedGrossProfit < 0 ? 'scout-negative' : ''}>¥{product.estimatedGrossProfit.toFixed(1)}</b></div>
                <div><span>代发/时效</span><b>{fulfillmentText(product)}</b></div>
              </div>

              {product.reasons.length > 0 && (
                <div className="scout-reasons">
                  {product.reasons.slice(0, 5).map((reason) => (
                    <span key={reason}>{reason}</span>
                  ))}
                </div>
              )}

              <details className="scout-breakdown">
                <summary>评分构成</summary>
                <div className="scout-breakdown-grid">
                  {SCOUT_CRITERIA.map((criterion) => (
                    <div key={criterion.key}>
                      <span>{criterion.label}</span>
                      <b>{product.breakdown[criterion.key].toFixed(0)}</b>
                    </div>
                  ))}
                </div>
              </details>

              <div className="row scout-result-actions">
                <span className="muted small">
                  {product.shippingEstimated ? '运费未读到，毛利按 ¥8 估算' : '毛利未计平台费和退换成本'}
                </span>
                <div className="spacer" />
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void openProduct(product)}
                >
                  打开详情
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
