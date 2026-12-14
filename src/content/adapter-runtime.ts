import { AdapterError, type AdapterContext, type AdapterImagePayload } from '@/adapters/adapter';
import { PageDomError } from '@/shared/dom';
import { ERRORS } from '@/shared/constants';
import { sendRuntimeMessage, type ApiResponse, type FetchImageResult, type StepInstruction } from '@/shared/messages';
import { sanitizeUrlForLog } from '@/shared/url';
import type { AppSettings, PublishTask, SiteKey, TaskError, TaskStatus } from '@/shared/types';
import { getSettings } from '@/services/config-service';

export interface ContentAdapterDefinition<TOutput = unknown> {
  site: SiteKey;
  matches(url: URL): boolean;
  waitUntilReady(signal: AbortSignal): Promise<void>;
  execute(task: PublishTask, context: AdapterContext, signal: AbortSignal): Promise<TOutput>;
  /** 步骤成功后回调（例如闲鱼填写完成后启动发布结果监听） */
  onAfterExecute?(task: PublishTask, output: TOutput): void;
  /** 后台要求监听发布结果（仅在闲鱼页面使用） */
  onWatchPublish?(taskId: string): void;
}

const MAX_STEP_MS = 10 * 60 * 1000;

function errorToTaskError(err: unknown, step: TaskStatus | string): TaskError {
  const at = new Date().toISOString();
  if (err instanceof AdapterError) {
    return {
      code: err.code,
      message: err.message,
      step,
      detail: err.detail,
      selectorsTried: err.selectorsTried,
      retryable: err.retryable,
      at,
    };
  }
  if (err instanceof PageDomError) {
    return {
      code: err.code,
      message: err.message,
      step,
      detail: err.detail,
      retryable: true,
      at,
    };
  }
  if (err instanceof Error && err.name === 'AbortError') {
    return {
      code: ERRORS.STEP_TIMEOUT,
      message: '页面步骤超时或被取消，请重试当前步骤',
      step,
      retryable: true,
      at,
    };
  }
  return {
    code: ERRORS.UNKNOWN,
    message: err instanceof Error ? err.message : String(err),
    step,
    retryable: true,
    at,
  };
}

export function mountAdapterContentScript<TOutput>(definition: ContentAdapterDefinition<TOutput>): void {
  const tabUrl = () => new URL(location.href);
  let runningTaskId: string | null = null;
  let runningPage: number | undefined;
  let watcherStartedFor: string | null = null;

  const buildContext = (task: PublishTask): AdapterContext => ({
    taskId: task.id,
    log(message, detail) {
      void sendRuntimeMessage({ type: 'CONTENT_LOG', taskId: task.id, message, detail });
    },
    reportTaobaoSearchProgress(progress, imageIndex) {
      void sendRuntimeMessage({ type: 'TAOBAO_SEARCH_PROGRESS', taskId: task.id, progress, imageIndex });
    },
    async fetchImage(url: string) {
      const response = await sendRuntimeMessage<FetchImageResult>({ type: 'FETCH_IMAGE', url });
      if (!response.ok || !response.data) return null;
      return { dataUrl: response.data.dataUrl, mime: response.data.mime };
    },
    async getSettings(): Promise<AppSettings> {
      return getSettings();
    },
    async getTaskImages(): Promise<AdapterImagePayload[]> {
      const images: AdapterImagePayload[] = [];
      for (const { id } of task.selectedImages) {
        const response = await sendRuntimeMessage<AdapterImagePayload>({ type: 'GET_IMAGE_DATAURL', imageId: id });
        if (response.ok && response.data) images.push(response.data);
      }
      return images;
    },
  });

  const runStep = async (task: PublishTask, step: TaskStatus): Promise<void> => {
    if (runningTaskId) return; // 同一页面同一时间只执行一个任务步骤
    runningTaskId = task.id;
    runningPage = task.taobaoNextPage?.page;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MAX_STEP_MS);
    const context = buildContext(task);
    try {
      await definition.waitUntilReady(controller.signal);
      const output = await definition.execute(task, context, controller.signal);
      const response = await sendRuntimeMessage({ type: 'STEP_RESULT', taskId: task.id, step, data: output });
      if (!response.ok) {
        context.log('后台未接受步骤结果（可能是重复消息）', response.error);
      } else {
        definition.onAfterExecute?.(task, output);
      }
    } catch (err) {
      const error = errorToTaskError(err, step);
      await sendRuntimeMessage({ type: 'STEP_ERROR', taskId: task.id, step, error });
    } finally {
      clearTimeout(timer);
      runningTaskId = null;
      runningPage = undefined;
    }
  };

  const handleInstruction = (instruction: StepInstruction | undefined) => {
    if (!instruction) return;
    if (instruction.mode === 'EXECUTE_STEP') {
      if (instruction.task) void runStep(instruction.task, instruction.step);
    } else if (instruction.mode === 'WATCH_PUBLISH') {
      if (watcherStartedFor !== instruction.taskId) {
        watcherStartedFor = instruction.taskId;
        definition.onWatchPublish?.(instruction.taskId);
      }
    }
  };

  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    const msg = message as { type?: string; task?: PublishTask; step?: TaskStatus; taskId?: string };
    if (msg?.type === 'PING') {
      sendResponse({ ok: true, data: { site: definition.site } } satisfies ApiResponse);
      return;
    }
    if (msg?.type === 'EXECUTE_STEP' && msg.task && msg.step) {
      let matches = false;
      try {
        matches = definition.matches(tabUrl());
      } catch {
        matches = false;
      }
      if (!matches) {
        sendResponse({
          ok: false,
          error: { code: 'SITE_MISMATCH', message: `当前页面不是 ${definition.site} 适配范围` },
        } satisfies ApiResponse);
        return;
      }
      // 本页全是重复店铺时，后台可能在 STEP_RESULT 返回前就派发下一页。让投递方稍后重试。
      if (runningTaskId && msg.step === 'searching-taobao' && msg.task.taobaoNextPage &&
          runningPage !== msg.task.taobaoNextPage.page) {
        sendResponse({ ok: false, error: { code: 'STEP_BUSY', message: '上一页结果正在保存' } } satisfies ApiResponse);
        return;
      }
      void runStep(msg.task, msg.step);
      sendResponse({ ok: true } satisfies ApiResponse);
      return;
    }
    if (msg?.type === 'WATCH_PUBLISH' && msg.taskId) {
      if (watcherStartedFor !== msg.taskId) {
        watcherStartedFor = msg.taskId;
        definition.onWatchPublish?.(msg.taskId);
      }
      sendResponse({ ok: true } satisfies ApiResponse);
      return;
    }
  });

  const announce = async () => {
    const response = await sendRuntimeMessage({ type: 'PAGE_READY', site: definition.site, url: location.href });
    if (response.ok && response.instruction) handleInstruction(response.instruction);
  };

  void announce();

  // SPA 路由变化时重新向后台报到，便于接管等待中的任务步骤
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      if (definition.matches(new URL(location.href))) void announce();
    }
  }, 2000);

  console.debug(`[xianyu-agent] ${definition.site} content script ready`, sanitizeUrlForLog(location.href));
}
