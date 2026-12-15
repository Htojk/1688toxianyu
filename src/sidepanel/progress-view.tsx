import { useCallback, useEffect, useState } from 'react';
import { ERRORS, MAX_TAOBAO_MERCHANTS, REVIEW_IMAGE_WARNING_THRESHOLD, STORAGE_KEYS, TARGET_REVIEW_IMAGES } from '@/shared/constants';
import type { ListingFacts, PublishTask, TaskStatus, TaskSummary } from '@/shared/types';
import type { ApiResponse } from '@/shared/messages';
import { sendRuntimeMessage } from '@/shared/messages';
import { expectedProfit, isPricingError } from '@/shared/pricing';
import { FIELD_LIMITS, FLOW_STEPS, TASK_STATUS_LABELS } from '@/shared/validation';
import { normalizeXianyuUrl, isXianyuItemUrl } from '@/shared/url';
import { listTaskImages } from '@/services/image-service';
import { readTaskSummary } from '@/services/task-store';
import { formatTime } from './utils';

interface ProgressViewProps {
  onOpenMappings: () => void;
}

interface PreviewImage {
  id: string;
  objectUrl: string;
  kind?: string;
  reviewSource?: '1688' | 'taobao';
}

const EMPTY_LISTING_FACTS: ListingFacts = { condition: '', quantity: '', reason: '' };

const STEP_DESCRIPTIONS: Record<string, string> = {
  'collecting-1688': '提取标题、价格、SKU、主图和来源链接',
  'selecting-images': '确认要上传的 1688 商品图，最多 9 张',
  'collecting-1688-reviews': '优先读取 1688 详情页的用户评价真实图片，够数后不再去淘宝找图',
  'searching-taobao': '优先按销量逐家查淘宝店，翻页和换图后仍无淘宝同款才用天猫备选',
  'collecting-reviews': `只补 1688 评价图不足的部分；跨店去重并尽量凑齐 ${TARGET_REVIEW_IMAGES} 张，最多查 ${MAX_TAOBAO_MERCHANTS} 家`,
  'generating-copy': '用户配置 AI 时增强生成；否则从 10 套内置闲鱼模板自动生成',
  'calculating-price': '按 1688 自动采集的最高采购价和运费计算闲鱼售价',
  'filling-xianyu': '上传图片并填写闲鱼发布表单',
  'waiting-confirmation': '请人工检查后点击闲鱼发布按钮（插件不会自动发布）',
  'saving-mapping': '捕获闲鱼商品链接并写入货源映射',
  completed: '铺货完成，可长期按闲鱼链接查询 1688 货源',
};

function stepClass(
  index: number,
  summary: TaskSummary | null,
  steps: TaskStatus[] = FLOW_STEPS,
): 'done' | 'active' | 'failed' | 'pending' {
  if (!summary) return 'pending';
  const currentIndex = steps.indexOf(summary.status);
  const failedIndex =
    summary.status === 'failed' && summary.failedStep ? steps.indexOf(summary.failedStep) : -1;

  if (failedIndex >= 0) {
    if (index === failedIndex) return 'failed';
    return index < failedIndex ? 'done' : 'pending';
  }
  if (summary.status === 'completed') return 'done';
  if (summary.status === 'cancelled') return 'pending';
  if (currentIndex < 0) return 'pending';
  if (index < currentIndex) return 'done';
  if (index === currentIndex) return 'active';
  return 'pending';
}

export function ProgressView({ onOpenMappings }: ProgressViewProps) {
  const [summary, setSummary] = useState<TaskSummary | null>(null);
  const [task, setTask] = useState<PublishTask | null>(null);
  const [images, setImages] = useState<PreviewImage[]>([]);
  const [manualUrl, setManualUrl] = useState('');
  const [taobaoUrl, setTaobaoUrl] = useState('');
  const [listingFacts, setListingFacts] = useState<ListingFacts>(EMPTY_LISTING_FACTS);
  const [unitCostText, setUnitCostText] = useState('');
  const [shippingCostText, setShippingCostText] = useState('');
  const [sourceImageUrls, setSourceImageUrls] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshSummary = useCallback(async () => {
    const next = await readTaskSummary();
    setSummary(next);
  }, []);

  useEffect(() => {
    void refreshSummary();
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area !== 'local') return;
      if (STORAGE_KEYS.activeTaskSummary in changes) {
        setSummary((changes[STORAGE_KEYS.activeTaskSummary]?.newValue as TaskSummary | undefined) ?? null);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [refreshSummary]);

  useEffect(() => {
    if (!summary?.id) {
      setTask(null);
      return;
    }
    let cancelled = false;
    void sendRuntimeMessage<PublishTask | null>({ type: 'GET_TASK', taskId: summary.id }).then((response) => {
      if (!cancelled && response.ok) setTask(response.data ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [summary?.id, summary?.updatedAt]);

  useEffect(() => {
    setListingFacts(task?.listingFacts ?? EMPTY_LISTING_FACTS);
  }, [task?.id, task?.listingFacts?.condition, task?.listingFacts?.quantity, task?.listingFacts?.reason,
    task?.listingFacts?.flaws, task?.listingFacts?.trade]);

  useEffect(() => {
    setUnitCostText(task?.listingCosts?.unitCost?.toString() ?? '');
    setShippingCostText(task?.listingCosts?.shippingCost?.toString() ?? '');
  }, [task?.id, task?.listingCosts?.unitCost, task?.listingCosts?.shippingCost]);

  useEffect(() => {
    const taskId = summary?.id;
    if (!taskId || !summary?.imageCount) {
      setImages([]);
      return;
    }
    let cancelled = false;
    const urls: string[] = [];
    void listTaskImages(taskId).then((rows) => {
      if (cancelled) return;
      const next = rows.map((row) => {
        const objectUrl = URL.createObjectURL(row.blob);
        urls.push(objectUrl);
        return { id: row.id, objectUrl, kind: row.kind, reviewSource: row.reviewSource };
      });
      setImages(next);
    });
    return () => {
      cancelled = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [summary?.id, summary?.imageCount]);

  useEffect(() => {
    if (!task || task.status !== 'selecting-images') {
      setSourceImageUrls([]);
      return;
    }
    const chosen = task.selectedImages
      .filter((image) => image.kind === 'source')
      .map((image) => image.url);
    setSourceImageUrls(
      chosen.length > 0
        ? chosen
        : task.sourceProduct.mainImages.slice(0, Math.min(6, TARGET_REVIEW_IMAGES)),
    );
  }, [task?.id, task?.status]);

  const runAction = async (fn: () => Promise<ApiResponse>, successText?: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fn();
      if (!response.ok) {
        setNotice(`操作失败：${response.error.message}`);
      } else if (successText) {
        setNotice(successText);
      }
      await refreshSummary();
    } finally {
      setBusy(false);
    }
  };

  const retry = () =>
    summary &&
    runAction(() => sendRuntimeMessage({ type: 'RETRY_TASK', taskId: summary.id }), '已从失败步骤重新开始');

  const cancel = () => {
    if (!summary) return;
    if (!window.confirm('取消当前任务？已生成的映射记录会保留，但流程不会继续。')) return;
    void runAction(() => sendRuntimeMessage({ type: 'CANCEL_TASK', taskId: summary.id }), '任务已取消');
  };

  const toggleSourceImage = (url: string) => {
    if (!task) return;
    setSourceImageUrls((current) => {
      const next = current.includes(url)
        ? current.filter((entry) => entry !== url)
        : [...current, url].slice(0, TARGET_REVIEW_IMAGES);
      return task.sourceProduct.mainImages.filter((entry) => next.includes(entry));
    });
  };

  const confirmSourceImages = () => {
    if (!summary || sourceImageUrls.length === 0) return;
    void runAction(
      () => sendRuntimeMessage({
        type: 'SELECT_SOURCE_IMAGES',
        taskId: summary.id,
        imageUrls: sourceImageUrls,
      }),
      '已保存图片选择，正在继续铺货',
    );
  };

  const submitManualLink = () => {
    if (!summary) return;
    const normalized = normalizeXianyuUrl(manualUrl.trim());
    if (!normalized) {
      setNotice('请输入有效的闲鱼商品链接或商品 ID');
      return;
    }
    setManualUrl('');
    void runAction(
      () =>
        sendRuntimeMessage({
          type: 'LISTING_PUBLISHED',
          taskId: summary.id,
          xianyuUrl: normalized,
          method: 'manual',
        }),
      '闲鱼链接已提交，正在写入货源映射',
    );
  };

  const completeWithoutLink = () => {
    if (!summary) return;
    if (!window.confirm('确认已完成发布？映射会保留为「待补录」，可以稍后在货源映射表补充闲鱼链接。')) return;
    void runAction(
      () => sendRuntimeMessage({ type: 'MANUAL_COMPLETE_TASK', taskId: summary.id }),
      '任务已结束，映射保留为待补录状态',
    );
  };

  const focusXianyuTab = async () => {
    const tab = task?.activeTabId !== undefined
      ? await chrome.tabs.get(task.activeTabId).catch(() => undefined)
      : (await chrome.tabs.query({ url: ['https://*.goofish.com/publish*'] }))[0];
    if (tab?.id) {
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    } else {
      setNotice('没有找到已打开的闲鱼标签页，请先在浏览器中登录闲鱼网页版。');
    }
  };

  if (!summary) {
    return (
      <div className="card">
        <div className="empty">
          暂无任务。
          <br />
          请在浏览器中打开 1688 商品详情页，点击右下角「铺货至闲鱼」按钮。
        </div>
      </div>
    );
  }

  const content = task?.generatedContent ?? summary.generatedContent;
  const pricing = summary.pricing;
  const isActive = !['completed', 'failed', 'cancelled'].includes(summary.status);
  const flowSteps = FLOW_STEPS.filter((step) => {
    if (!summary.automation) return true;
    if (step === 'collecting-1688-reviews') return summary.automation.buyerShow;
    if (step === 'searching-taobao') return summary.automation.taobaoSearch;
    if (step === 'collecting-reviews') {
      return summary.automation.buyerShow && summary.automation.taobaoSearch;
    }
    return true;
  });
  const updateCopy = () => runAction(() => sendRuntimeMessage({ type: 'REGENERATE_COPY', taskId: summary.id,
    facts: listingFacts, costs: {
      unitCost: unitCostText === '' ? undefined : Number(unitCostText),
      shippingCost: shippingCostText === '' ? undefined : Number(shippingCostText),
    } }));
  const costFields = (
    <div className="grid-2">
      <label className="field">
        <span>单件采购成本（元）</span>
        <input type="number" min="0" max={FIELD_LIMITS.priceMax} step="0.01" value={unitCostText}
          placeholder={task?.sourceProduct.unitPriceUncertain || summary.sourcePrice <= 0 ? '自动保守估算' : `1688最高价 ${summary.sourcePrice.toFixed(2)}`}
          onChange={(event) => setUnitCostText(event.target.value)} />
      </label>
      <label className="field">
        <span>单件运费（元）</span>
        <input type="number" min="0" max={FIELD_LIMITS.priceMax} step="0.01" value={shippingCostText}
          placeholder={task?.sourceProduct.sourceShippingCost !== undefined ? `1688 ¥${task.sourceProduct.sourceShippingCost.toFixed(2)}` : '留空自动读取'}
          onChange={(event) => setShippingCostText(event.target.value)} />
      </label>
    </div>
  );

  return (
    <div>
      {notice && <div className="notice">{notice}</div>}

      <div className="card">
        <div className="row">
          <span className="status-pill pending-publish">{TASK_STATUS_LABELS[summary.status]}</span>
          <div className="spacer" />
          <span className="muted small">更新于 {formatTime(summary.updatedAt)}</span>
        </div>
        <div style={{ marginTop: 8, fontWeight: 600 }}>{summary.sourceTitle}</div>
        <div className="row small" style={{ marginTop: 6 }}>
          <a href={summary.sourceUrl} target="_blank" rel="noreferrer">
            1688 货源
          </a>
          {summary.taobaoUrl && (
            <a href={summary.taobaoUrl} target="_blank" rel="noreferrer">
              淘宝同款
            </a>
          )}
          <div className="spacer" />
          <span className="muted">1688最高价 ¥{summary.sourcePrice.toFixed(2)}</span>
        </div>
        {task?.id === summary.id && task.sourceProduct.sourceShippingCost !== undefined && (
          <div className="muted small" style={{ marginTop: 4 }}>
            1688 当前收货地运费 ¥{task.sourceProduct.sourceShippingCost.toFixed(2)}
            {task.listingCosts?.shippingCost !== undefined && '（已手动覆盖）'}
          </div>
        )}
        <div className="row small" style={{ marginTop: 4 }}>
          <span className="muted">任务 ID：</span>
          <span className="mono">{summary.id.slice(0, 8)}</span>
          {summary.reviewCount !== undefined && (
            <span className="muted">评价 {summary.reviewCount} 条</span>
          )}
          <span className="muted">图片 {summary.imageCount} 张</span>
        </div>
        {summary.currentStepLabel && (
          <div className="muted small" style={{ marginTop: 6 }}>
            {summary.currentStepLabel}
          </div>
        )}
        {summary.taobaoSearchImageUrl && (
          <div className="row small" style={{ marginTop: 8 }}>
            <a href={summary.taobaoSearchImageUrl} target="_blank" rel="noreferrer">
              <img src={summary.taobaoSearchImageUrl} alt="淘宝图搜使用的 1688 商品图" width={48} height={48}
                style={{ objectFit: 'contain', display: 'block' }} />
            </a>
            <span className="muted">淘宝图搜使用的商品图</span>
          </div>
        )}
        {summary.warnings?.filter((warning) => warning.startsWith('评价图不足')).map((warning) => (
          <div key={warning} role="status" className="warning-box">{warning}</div>
        ))}
        {!!summary.taobaoReviewAttempts?.length && (
          <ul className="small" aria-label="已尝试商家">
            {summary.taobaoReviewAttempts.map((attempt, index) => (
              <li key={attempt.url}>
                {attempt.resultPage && <span className="muted">第 {index + 1} 家 · 图搜第 {attempt.resultPage} 页 · </span>}
                <a href={attempt.url} target="_blank" rel="noreferrer">{attempt.label}</a>
                {attempt.salesCount !== undefined && `（页面销量 ${attempt.salesCount.toLocaleString('zh-CN')}）`} {attempt.reason}
                {attempt.visualScore !== undefined && `（视觉相似度 ${(attempt.visualScore * 100).toFixed(0)}%）`}
              </li>
            ))}
          </ul>
        )}
        {isActive && (
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" className="btn danger small" onClick={cancel} disabled={busy}>
              取消任务
            </button>
            <div className="spacer" />
          </div>
        )}
      </div>

      {summary.status === 'selecting-images' && task?.id === summary.id && (
        <div className="card">
          <h3>选择发布图片</h3>
          <div className="muted small" style={{ marginBottom: 8 }}>
            从 1688 商品图中确认要上传到闲鱼的图片，最多 {TARGET_REVIEW_IMAGES} 张。后续开启买家秀时，只会用真实评价图补足剩余位置。
          </div>
          <div className="source-image-choice-grid">
            {task.sourceProduct.mainImages.map((url, index) => {
              const selected = sourceImageUrls.includes(url);
              return (
                <label key={url} className={`source-image-choice ${selected ? 'selected' : ''}`}>
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => toggleSourceImage(url)}
                  />
                  <img src={url} alt={`1688 商品图 ${index + 1}`} />
                  <span>图 {index + 1}</span>
                </label>
              );
            })}
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <span className="muted small">已选 {sourceImageUrls.length} 张</span>
            <div className="spacer" />
            <button
              type="button"
              className="btn primary"
              disabled={busy || sourceImageUrls.length === 0}
              onClick={confirmSourceImages}
            >
              使用所选图片继续
            </button>
          </div>
        </div>
      )}

      {summary.status === 'failed' && (
        <div className="card">
          <div className="error-box">
            <div style={{ fontWeight: 600 }}>
              失败步骤：{summary.failedStep ? TASK_STATUS_LABELS[summary.failedStep] : '未知'}（
              {summary.lastError?.code ?? 'UNKNOWN'}）
            </div>
            <div style={{ marginTop: 4 }}>{summary.lastError?.message}</div>
            {summary.lastError?.detail && (
              <div className="mono" style={{ marginTop: 4 }}>{summary.lastError.detail}</div>
            )}
            {summary.lastError?.selectorsTried && (
              <div className="mono" style={{ marginTop: 4 }}>
                选择器命中：{JSON.stringify(summary.lastError.selectorsTried)}
              </div>
            )}
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" className="btn primary" onClick={retry} disabled={busy}>
              重试当前步骤
            </button>
            <button type="button" className="btn danger" onClick={cancel} disabled={busy}>
              取消任务
            </button>
          </div>
          {isPricingError(summary.lastError?.code) && (
            <form style={{ marginTop: 10 }} onSubmit={(event) => { event.preventDefault(); void updateCopy(); }}>
              {costFields}
              <button type="submit" className="btn primary" disabled={busy}>核算售价并继续</button>
            </form>
          )}
          {(summary.failedStep === 'searching-taobao' || summary.lastError?.code === ERRORS.TAOBAO_PRODUCT_MISMATCH) && (
            <form style={{ marginTop: 10 }} onSubmit={(event) => {
              event.preventDefault();
              void runAction(() => sendRuntimeMessage({ type: 'SELECT_TAOBAO_PRODUCT', taskId: summary.id, url: taobaoUrl }),
                '已选定淘宝商品，继续采集买家秀');
            }}>
              <label className="field">
                <span>手动选好同款后，粘贴淘宝或天猫商品链接</span>
                <input type="url" value={taobaoUrl} onChange={(event) => setTaobaoUrl(event.target.value)} />
              </label>
              <button type="submit" className="btn" disabled={busy || !taobaoUrl.trim()}>使用该商品继续铺货</button>
            </form>
          )}
        </div>
      )}

      {(summary.status === 'waiting-confirmation' || summary.status === 'completed') && (
        <div className="card">
          <h3>发布确认</h3>
          {summary.status === 'waiting-confirmation' ? (
            <>
              <div className="muted small" style={{ marginBottom: 8 }}>
                闲鱼发布页已自动填写完成。请切换到闲鱼标签页检查图片、价格和文案，然后手动点击「发布」。
                插件不会自动点击发布按钮。
              </div>
              {!pricing && <div className="warning-box">这份旧草稿缺少成本和运费核算。补充金额后可重新定价。</div>}
              {pricing && content && (
                <div className="muted small" style={{ marginBottom: 8 }}>
                  <div>单件成本 ¥{pricing.unitCost.toFixed(2)}　运费 ¥{pricing.shippingCost.toFixed(2)}</div>
                  <div>最低标价 ¥{pricing.minimumPrice.toFixed(2)}</div>
                  <div>预计单件利润 ¥{expectedProfit(content.price, pricing).toFixed(2)}</div>
                </div>
              )}
              <div className="row" style={{ marginBottom: 8 }}>
                <button type="button" className="btn" onClick={focusXianyuTab}>
                  打开闲鱼标签页
                </button>
              </div>
              <form onSubmit={(event) => {
                event.preventDefault();
                void updateCopy();
              }}>
                <div className="muted small">可调整成本和运费。下方售卖信息选填，按实际情况写，留空就不提。</div>
                {costFields}
                <div className="grid-2">
                  <label className="field"><span>成色</span><input value={listingFacts.condition} maxLength={32} placeholder="如 99 新"
                    onChange={(event) => setListingFacts({ ...listingFacts, condition: event.target.value })} /></label>
                  <label className="field"><span>剩余数量</span><input value={listingFacts.quantity} maxLength={24} placeholder="如 3 套"
                    onChange={(event) => setListingFacts({ ...listingFacts, quantity: event.target.value })} /></label>
                </div>
                <label className="field"><span>转卖原因</span><input value={listingFacts.reason} maxLength={160} placeholder="如 买多了、搬家带不走"
                  onChange={(event) => setListingFacts({ ...listingFacts, reason: event.target.value })} /></label>
                <label className="field"><span>瑕疵或注意事项</span><input value={listingFacts.flaws ?? ''} maxLength={100} placeholder="如 外盒一角有压痕"
                  onChange={(event) => setListingFacts({ ...listingFacts, flaws: event.target.value })} /></label>
                <label className="field"><span>交易方式</span><input value={listingFacts.trade ?? ''} maxLength={80} placeholder="如 同城可面交，不议价"
                  onChange={(event) => setListingFacts({ ...listingFacts, trade: event.target.value })} /></label>
                <button type="submit" className="btn" disabled={busy}>重新生成并填写文案</button>
              </form>
              <label className="field">
                <span>发布成功后，可粘贴闲鱼商品链接（自动捕获失败时使用）</span>
                <input
                  type="text"
                  placeholder="https://www.goofish.com/item?id=..."
                  value={manualUrl}
                  onChange={(event) => setManualUrl(event.target.value)}
                />
              </label>
              <div className="row">
                <button type="button" className="btn primary" onClick={submitManualLink} disabled={busy || !manualUrl.trim()}>
                  提交链接并完成
                </button>
                <button type="button" className="btn" onClick={completeWithoutLink} disabled={busy}>
                  已完成发布（稍后补录链接）
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="muted small">任务已完成。</div>
              {summary.xianyuListing?.url && isXianyuItemUrl(summary.xianyuListing.url) && (
                <div style={{ marginTop: 8 }}>
                  <a href={summary.xianyuListing.url} target="_blank" rel="noreferrer">
                    打开已发布的闲鱼商品
                  </a>
                </div>
              )}
              <div className="row" style={{ marginTop: 10 }}>
                <button type="button" className="btn" onClick={onOpenMappings}>
                  查看货源映射
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="card">
        <h3>流程进度</h3>
        <div className="steps">
          {flowSteps.map((step, index) => {
            const state = stepClass(index, summary, flowSteps);
            return (
              <div key={step} className={`step ${state}`}>
                <div className="rail">
                  <div className="dot" />
                  {index < flowSteps.length - 1 && <div className="line" />}
                </div>
                <div>
                  <div className="label">{TASK_STATUS_LABELS[step]}</div>
                  <div className="desc">{STEP_DESCRIPTIONS[step] ?? ''}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {content && (
        <div className="card">
          <h3>闲鱼文案预览</h3>
          <div className="preview-title">{content.title}</div>
          <div className="row">
            <span className="price-line">¥{content.price.toFixed(2)}</span>
            {content.condition && <span className="tag">{content.condition}</span>}
          </div>
          <div className="tags">
            {content.tags.map((tag) => (
              <span key={tag} className="tag">
                #{tag}
              </span>
            ))}
          </div>
          <div className="preview-desc" style={{ marginTop: 8 }}>
            {content.description}
          </div>
          {task?.usedFallbackCopy && (
            <div className="warning-box">当前文案来自模板或经过修正，建议发布前人工润色。</div>
          )}
        </div>
      )}

      {summary.warnings?.some((warning) => !warning.startsWith('评价图不足')) && (
        <div className="card">
          <h3>降级提示</h3>
          {summary.warnings.filter((warning) => !warning.startsWith('评价图不足')).map((warning, index) => (
            <div key={index} className="warning-box">
              {warning}
            </div>
          ))}
        </div>
      )}

      {images.length > 0 && (
        <div className="card">
          <h3>已选图片（{images.length}）</h3>
          <div className="thumb-grid">
            {images.map((image) => (
              <div key={image.id} className="thumb">
                <img src={image.objectUrl} alt="买家秀图片" />
                {image.kind && (
                  <span className="kind">
                    {image.kind === 'source'
                      ? '1688主图'
                      : image.reviewSource === '1688' ? '1688评价' : '淘宝买家秀'}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
