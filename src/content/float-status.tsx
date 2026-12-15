import { useEffect, useRef, useState } from 'react';
import { extractSourceProduct } from '@/adapters/alibaba-1688';
import type { SourcePricing } from '@/adapters/alibaba-1688-pricing';
import { sendRuntimeMessage } from '@/shared/messages';
import { isPricingError } from '@/shared/pricing';
import { TASK_STATUS_LABELS } from '@/shared/validation';
import { extract1688Id } from '@/shared/url';
import type { TaskSummary } from '@/shared/types';

type Phase = 'idle' | 'working' | 'success' | 'error';

interface UiState {
  phase: Phase;
  message: string;
  disabled: boolean;
  taskId?: string;
  retryPricingOfferId?: string | null;
}

const IDLE_STATE: UiState = {
  phase: 'idle',
  message: '在 1688 商品详情页点击按钮，自动完成图搜、采集买家秀并填写闲鱼发布页。',
  disabled: false,
};

function applySummary(summary: TaskSummary): UiState {
  const label = TASK_STATUS_LABELS[summary.status] ?? summary.status;
  if (summary.status === 'failed') {
    return {
      phase: 'error',
      message: `失败：${summary.lastError?.message ?? '未知错误'}（可在侧边栏重试）`,
      disabled: false,
      taskId: summary.id,
      retryPricingOfferId: summary.failedStep === 'generating-copy' && isPricingError(summary.lastError?.code)
        ? extract1688Id(summary.sourceUrl) : undefined,
    };
  }
  if (summary.status === 'completed') {
    return {
      phase: 'success',
      message: summary.xianyuListing?.itemId
        ? `已完成，货源映射已保存（闲鱼 ID ${summary.xianyuListing.itemId}）`
        : '任务已完成。',
      disabled: false,
      taskId: summary.id,
    };
  }
  if (summary.status === 'cancelled') {
    return { phase: 'idle', message: '任务已取消，可以重新铺货。', disabled: false };
  }
  const extra =
    summary.status === 'waiting-confirmation'
      ? '请切换到闲鱼标签页检查图片和文案，确认无误后手动点击发布。'
      : summary.currentStepLabel ?? '';
  return {
    phase: 'working',
    message: [label, summary.warnings?.find((warning) => warning.startsWith('评价图不足')), extra].filter(Boolean).join(' · '),
    disabled: true,
    taskId: summary.id,
  };
}

export function PublishWidget() {
  const [ui, setUi] = useState<UiState>(IDLE_STATE);
  const [showPanel, setShowPanel] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    let mounted = true;
    void sendRuntimeMessage<TaskSummary | null>({ type: 'GET_ACTIVE_TASK' }).then((response) => {
      if (!mounted || !response.ok || !response.data) return;
      setUi(applySummary(response.data));
      busyRef.current = applySummary(response.data).disabled;
    });

    const listener = (message: unknown) => {
      const msg = message as { type?: string; summary?: TaskSummary };
      if (msg?.type !== 'TASK_UPDATE' || !msg.summary) return;
      const next = applySummary(msg.summary);
      setUi(next);
      busyRef.current = next.disabled;
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => {
      mounted = false;
      chrome.runtime.onMessage.removeListener(listener);
    };
  }, []);

  const handleStart = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setUi({ phase: 'working', message: '正在提取 1688 商品信息…', disabled: true });
    try {
      const url = location.href;
      const offerId = extract1688Id(url);
      if (offerId && ui.taskId && ui.retryPricingOfferId === offerId) {
        const response = await sendRuntimeMessage({ type: 'RETRY_TASK', taskId: ui.taskId });
        if (!response.ok) throw new Error(response.error.message);
        return;
      }
      const [gallery, pricing] = offerId ? await Promise.all([
        sendRuntimeMessage<string[]>({ type: 'GET_1688_PRODUCT_GALLERY', offerId }),
        sendRuntimeMessage<SourcePricing>({ type: 'GET_1688_SOURCE_PRICING', offerId }),
      ]) : [];
      if (extract1688Id(location.href) !== offerId) throw new Error('当前商品已切换，请重新点击铺货');
      const product = extractSourceProduct(document, url, gallery?.ok ? gallery.data : undefined, pricing?.ok ? pricing.data : undefined);
      const taskId = crypto.randomUUID();
      const response = await sendRuntimeMessage({ type: 'START_TASK', taskId, payload: product });
      if (response.ok) {
        setUi({
          phase: 'working',
          message: '任务已启动。若侧边栏没有自动打开，请点击浏览器工具栏的插件图标。',
          disabled: true,
          taskId,
        });
        setShowPanel(true);
      } else {
        busyRef.current = false;
        setUi({ phase: 'error', message: response.error.message, disabled: false });
      }
    } catch (err) {
      busyRef.current = false;
      setUi({
        phase: 'error',
        message: err instanceof Error ? err.message : '提取 1688 商品信息失败',
        disabled: false,
      });
    }
  };

  const openSidePanel = async () => {
    const response = await sendRuntimeMessage<{ fallback?: boolean; message?: string }>({
      type: 'OPEN_SIDE_PANEL',
    });
    if (response.ok && response.data?.fallback) {
      setUi((prev) => ({ ...prev, message: response.data?.message ?? prev.message }));
    }
  };

  const statusClass = ui.phase === 'error' ? 'error' : ui.phase === 'working' ? 'working' : ui.phase === 'success' ? 'success' : 'idle';

  return (
    <div className="xy-widget">
      <div className="xy-header">
        <span className={`xy-dot ${statusClass}`} />
        <span className="xy-title">闲鱼铺货助手</span>
        {(ui.phase !== 'idle' || showPanel) && (
          <button type="button" className="xy-link" onClick={openSidePanel}>
            侧边栏
          </button>
        )}
      </div>
      <div className="xy-message">{ui.message}</div>
      <button type="button" className="xy-primary" disabled={ui.disabled} onClick={handleStart}>
        {ui.disabled ? '任务进行中…' : ui.phase === 'error' ? '重试铺货' : '铺货至闲鱼'}
      </button>
      <div className="xy-tip">自动发布默认关闭；开启后填写完成会自动点击发布，关闭时仍需人工确认。</div>
    </div>
  );
}

export const WIDGET_CSS = `
:host { all: initial; }
.xy-widget {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483646;
  width: 248px;
  padding: 12px 14px;
  border-radius: 12px;
  background: #ffffff;
  color: #1f2329;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 12px;
  line-height: 1.5;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
  border: 1px solid #ffe0cc;
}
.xy-header { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
.xy-dot { width: 8px; height: 8px; border-radius: 50%; background: #c9cdd4; flex: none; }
.xy-dot.working { background: #ff7d00; box-shadow: 0 0 0 3px rgba(255, 125, 0, 0.15); }
.xy-dot.success { background: #00b42a; }
.xy-dot.error { background: #f53f3f; }
.xy-title { font-weight: 600; font-size: 13px; flex: 1; }
.xy-link {
  border: none; background: none; color: #ff5c00; cursor: pointer; font-size: 12px; padding: 0;
}
.xy-message { color: #4e5969; margin-bottom: 10px; word-break: break-all; }
.xy-primary {
  width: 100%;
  border: none;
  border-radius: 8px;
  padding: 8px 10px;
  background: #ff5c00;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease;
}
.xy-primary:hover:not(:disabled) { background: #e65100; }
.xy-primary:disabled { background: #ffc4a3; cursor: not-allowed; }
.xy-tip { color: #86909c; font-size: 11px; margin-top: 8px; }
`;
