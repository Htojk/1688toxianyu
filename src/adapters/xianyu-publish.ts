import { ERRORS } from '@/shared/constants';
import {
  dataUrlToBlob,
  delay,
  findByText,
  isVisible,
  PageDomError,
  queryAll,
  setContentEditableValue,
  setNativeInputValue,
  throwIfAborted,
  waitFor,
} from '@/shared/dom';
import { SELECTORS } from '@/shared/selectors';
import {
  extractXianyuItemId,
  hostEndsWith,
  isXianyuItemUrl,
  isXianyuPublishUrl,
  normalizeXianyuUrl,
} from '@/shared/url';
import type { GeneratedContent } from '@/shared/types';
import { AdapterError, selectorsDiagnostics, type AdapterContext, type PageAdapter } from './adapter';

export interface XianyuFillInput {
  content: GeneratedContent;
  expectedImages: number;
  context: AdapterContext;
}

export interface XianyuFillOutput {
  filled: {
    title: boolean;
    description: boolean;
    price: boolean;
    listingPrice: number;
    images: number;
  };
}

export function isGoofishUrl(url: URL): boolean {
  return hostEndsWith(url, 'goofish.com');
}

function rendered(el: Element): boolean {
  if (!isVisible(el) || el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  // 登录组件收起时，内部 iframe 仍可能保留宽高。
  for (let parent = el.parentElement; parent; parent = parent.parentElement) {
    const style = window.getComputedStyle(parent);
    if (style.opacity === '0' || style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function onScreen(el: Element): boolean {
  if (!rendered(el)) return false;
  const rect = el.getBoundingClientRect();
  return rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth;
}

function publishGates(doc: Document) {
  const { loginGate, captchaGate } = SELECTORS.xianyuPublish;
  const loginElements = queryAll(doc, loginGate.selectors).filter(onScreen);
  const promptText = (el: Element) => {
    // innerText 仍可能包含透明或 aria-hidden 子树中的登录文案。
    const walker = doc.createTreeWalker(el, 4 /* SHOW_TEXT */);
    let text = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeValue?.trim() && node.parentElement && onScreen(node.parentElement)) text += node.nodeValue;
    }
    return text.replace(/\s+/gu, '');
  };
  const hasLoginPrompt = (el: Element) => {
    const text = promptText(el);
    return loginGate.textMatches.some((prompt) => text.includes(prompt));
  };
  const dialogs = queryAll(doc, loginGate.textSelectors).filter(onScreen);
  const captcha = queryAll(doc, captchaGate.selectors).some(onScreen) ||
    queryAll(doc, captchaGate.textSelectors).some((el) => {
      if (!onScreen(el)) return false;
      const text = promptText(el).replace(/(?:短信)?验证码登录|获取(?:短信)?验证码/gu, '');
      return captchaGate.textMatches.some((prompt) => text.includes(prompt));
    });
  const login = dialogs.some(hasLoginPrompt) || loginElements.some((el) => {
    if (el.tagName === 'IFRAME') {
      const rect = el.getBoundingClientRect();
      return rect.width >= 100 && rect.height >= 100;
    }
    // 通用 login / modal 类名也用于导航栏和空容器，必须有登录提示。
    return !el.closest('header, nav, [role="navigation"]') && hasLoginPrompt(el);
  });
  return { login, captcha, visibleLoginElements: loginElements.length };
}

function publishDiagnostics(doc: Document, gates = publishGates(doc)) {
  return { ...selectorsDiagnostics(doc, SELECTORS.xianyuPublish), loginVisible: gates.visibleLoginElements,
    loginBlocking: Number(gates.login), captchaBlocking: Number(gates.captcha) };
}

function editableField<T extends HTMLElement>(doc: Document, selectors: readonly string[]): T | undefined {
  return queryAll<T>(doc, selectors).find((el) => rendered(el) && !el.matches(':disabled, [readonly], [aria-disabled="true"]'));
}

function listingPriceField(doc: Document): HTMLInputElement | undefined {
  return queryAll<HTMLInputElement>(doc, SELECTORS.xianyuPublish.priceInput.selectors).find((el) => {
    if (!rendered(el) || el.matches(':disabled, [readonly], [aria-disabled="true"]')) return false;
    const label = [el.name, el.placeholder, el.getAttribute('aria-label'), el.closest('label')?.innerText,
      el.parentElement?.className].join(' ');
    return !/(?:原价|入手价|运费|邮费|押金|originalPrice|originPrice|shipping|freight|postage)/iu.test(label);
  });
}

async function waitForPublishControl<T>(
  doc: Document, signal: AbortSignal, probe: () => T | undefined, timeoutMs: number, code: string, message: string,
): Promise<T> {
  let loginSince: number | undefined;
  try {
    return await waitFor(() => {
      if (!isXianyuPublishUrl(doc.location.href)) {
        throw new AdapterError(ERRORS.XIANYU_FORM_NOT_READY, '已离开闲鱼发布页，请重新打开发布页后重试。', doc.location.pathname);
      }
      const gates = publishGates(doc);
      if (gates.captcha) {
        throw new AdapterError(ERRORS.XIANYU_CAPTCHA, '闲鱼页面出现安全验证，请人工完成验证后重试。',
          doc.location.pathname, publishDiagnostics(doc, gates));
      }
      // 等待闲鱼恢复会话。登录弹窗在加载中短暂出现时不操作被遮挡的表单，也不立即判定登录失效。
      if (gates.login) {
        loginSince ??= Date.now();
        return;
      }
      loginSince = undefined;
      return probe();
    }, { timeoutMs, signal });
  } catch (err) {
    if (!(err instanceof PageDomError) || err.code !== 'WAIT_TIMEOUT') throw err;
    const gates = publishGates(doc);
    const diagnostics = publishDiagnostics(doc, gates);
    if (gates.login && loginSince !== undefined && Date.now() - loginSince >= 2000) {
      throw new AdapterError(ERRORS.XIANYU_LOGIN_REQUIRED, '闲鱼发布页仍显示登录提示。请检查该页弹窗，确认发布表单可编辑后重试。',
        doc.location.pathname, diagnostics);
    }
    throw new AdapterError(code, message, doc.location.pathname, diagnostics);
  }
}

async function findImageFileInput(doc: Document, signal: AbortSignal): Promise<HTMLInputElement> {
  const { fileInput, imageUploadTriggers } = SELECTORS.xianyuPublish;
  let clicked = false;
  return waitForPublishControl(doc, signal, () => {
    // 商品上传 input 通常隐藏且支持多选。不要向视频或单个规格图片的控件发送整组图片。
    const inputs = queryAll<HTMLInputElement>(doc, fileInput.selectors).filter((el) =>
      !el.matches(':disabled') && (!el.accept || /image\/|\.(?:jpe?g|png|webp)\b/iu.test(el.accept)));
    const input = inputs.find((el) => el.multiple && el.accept) ?? inputs.find((el) => el.multiple) ?? inputs[0];
    if (input) return input;
    if (clicked) return;
    const trigger = findByText<HTMLElement>(doc, imageUploadTriggers.selectors, imageUploadTriggers.textMatches);
    if (trigger && isVisible(trigger)) {
      (trigger.closest<HTMLElement>('button, [role="button"], label') ?? trigger).click();
      clicked = true;
    }
  }, 12000, ERRORS.XIANYU_UPLOAD_FAILED, '未找到闲鱼图片上传控件。可在当前页手动添加图片后重试。');
}

/** 闲鱼把缩略图列表和添加按钮分开渲染。一个位置可能同时有加载动画、删除按钮、隐藏的大图和缩略图。 */
export function readPublishPreviews(doc: Document) {
  const { previewSlots, uploadedImages } = SELECTORS.xianyuPublish;
  const slots = queryAll(doc, previewSlots.selectors).filter(rendered);
  const ready = new Set<string>();
  let pending = 0;
  const thumbnail = (image: HTMLImageElement) => {
    if (!rendered(image) || image.closest('[class*="upload-item--"], [class*="upload-content"], [class*="delete-btn"], [class*="deleteBtn"]')) return false;
    const rect = image.getBoundingClientRect();
    return Math.min(rect.width, rect.height) >= 40 && image.naturalWidth > 2 && image.naturalHeight > 2;
  };
  if (slots.length) {
    for (const slot of slots) {
      const image = [...slot.querySelectorAll<HTMLImageElement>('img[src]')].find(thumbnail);
      if (!image || slot.matches('[aria-busy="true"], .ant-upload-list-item-uploading, .ant-upload-list-item-error')) pending++;
      else ready.add(image.currentSrc || image.src);
    }
  } else {
    for (const image of queryAll<HTMLImageElement>(doc, uploadedImages.selectors)) {
      if (thumbnail(image)) ready.add(image.currentSrc || image.src);
    }
  }
  return { ready: ready.size, pending, slots: slots.length };
}

function uploadProblem(doc: Document): string | undefined {
  for (const el of queryAll(doc, SELECTORS.xianyuPublish.uploadErrors.selectors).filter(onScreen)) {
    const text = el.textContent ?? '';
    if (/二维码/u.test(text)) return '闲鱼提示图片包含二维码，请更换该图片。';
    if (/图片大小|文件大小|超过.{0,6}MB/iu.test(text)) return '闲鱼提示图片超出大小限制。';
    if (/格式|类型不支持/u.test(text)) return '闲鱼不支持上传的图片格式。';
    if (/上传失败|上传出错|图片异常|网络异常/u.test(text) || el.matches('.ant-upload-list-item-error')) {
      return '闲鱼页面提示上传失败，请检查图片或网络。';
    }
  }
}

async function waitForPreviews(doc: Document, signal: AbortSignal, required: number, total: number) {
  let stableSince: number | undefined;
  let lastCount = -1;
  const failure = (reason: string) => {
    const state = readPublishPreviews(doc);
    return new AdapterError(ERRORS.XIANYU_UPLOAD_FAILED,
      reason + ' 已确认 ' + state.ready + '/' + total + ' 张，待确认 ' + state.pending + ' 张。请核对发布页后重试。',
      doc.location.pathname, { ...publishDiagnostics(doc), expectedImages: total, confirmedImages: state.ready,
        pendingImages: state.pending, previewSlots: state.slots });
  };
  try {
    return await waitForPublishControl(doc, signal, () => {
      const state = readPublishPreviews(doc);
      const problem = uploadProblem(doc);
      if (problem) throw failure(problem);
      if (state.pending || state.ready < required) {
        stableSince = undefined;
        return;
      }
      if (state.ready !== lastCount) stableSince = undefined;
      lastCount = state.ready;
      stableSince ??= Date.now();
      if (Date.now() - stableSince >= 500) return state;
    }, 45000, ERRORS.XIANYU_UPLOAD_FAILED, '等待闲鱼图片预览超时。');
  } catch (err) {
    if (err instanceof AdapterError && err.code === ERRORS.XIANYU_UPLOAD_FAILED &&
        err.selectorsTried?.confirmedImages === undefined) throw failure(err.message);
    throw err;
  }
}

function fileFromDataUrl(dataUrl: string, mime: string, index: number): File {
  const blob = dataUrlToBlob(dataUrl);
  const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
  return new File([blob], `xianyu-${index + 1}.${ext}`, { type: mime || blob.type || 'image/jpeg' });
}

function injectFiles(input: HTMLInputElement, files: File[]): void {
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function formatPrice(price: number): string {
  return Number.isInteger(price) ? String(price) : price.toFixed(2).replace(/0$/, '');
}

export const xianyuPublishAdapter: PageAdapter<XianyuFillInput, XianyuFillOutput> = {
  site: 'xianyu-publish',
  matches(url) {
    return isGoofishUrl(url);
  },
  async waitUntilReady(signal) {
    await waitFor(() => document.readyState !== 'loading' && document.body,
      { timeoutMs: 25000, signal, errorCode: ERRORS.XIANYU_FORM_NOT_READY, errorMessage: '闲鱼页面未加载完成' });
  },
  async execute(input, signal) {
    const { content, context, expectedImages } = input;
    const doc = document;
    const { titleInput, descriptionInput, submitButton } = SELECTORS.xianyuPublish;
    throwIfAborted(signal);

    if (!isXianyuPublishUrl(location.href)) {
      throw new AdapterError(
        ERRORS.XIANYU_FORM_NOT_READY,
        `当前闲鱼页面不是发布页（${location.host}${location.pathname}），请确认已打开闲鱼网页版发布页`,
        location.pathname,
        selectorsDiagnostics(doc, SELECTORS.xianyuPublish),
      );
    }

    const waitForFields = () => waitForPublishControl(doc, signal, () => {
      const title = editableField<HTMLInputElement | HTMLTextAreaElement>(doc, titleInput.selectors);
      const description = editableField<HTMLElement>(doc, descriptionInput.selectors);
      const price = listingPriceField(doc);
      if (description && price) return { title, description, price };
    }, 30000, ERRORS.XIANYU_FORM_NOT_READY, '等待 30 秒后仍未找到可编辑的商品描述或售价。请检查闲鱼发布页是否加载完整，再重试当前步骤。');
    await waitForFields();

    // 1. 上传图片
    let visibleImages = expectedImages ? (await waitForPreviews(doc, signal, 0, expectedImages)).ready : 0;
    if (visibleImages < expectedImages) {
      const images = await context.getTaskImages();
      throwIfAborted(signal);
      if (images.length !== expectedImages) {
        throw new AdapterError(ERRORS.XIANYU_UPLOAD_FAILED,
          `可读取的缓存图片只有 ${images.length} 张，任务需要 ${expectedImages} 张。`, doc.location.pathname);
      }
      const files = images.map((image, index) => fileFromDataUrl(image.dataUrl, image.mime, index));
      while (visibleImages < files.length) {
        const fileInput = await findImageFileInput(doc, signal);
        const current = readPublishPreviews(doc);
        if (current.pending || current.ready !== visibleImages) {
          visibleImages = (await waitForPreviews(doc, signal, visibleImages, expectedImages)).ready;
          continue;
        }
        const batch = files.slice(visibleImages, fileInput.multiple ? undefined : visibleImages + 1);
        const expected = visibleImages + batch.length;
        context.log('提交闲鱼商品图片', { confirmed: visibleImages, batch: batch.length, expected });
        injectFiles(fileInput, batch);
        visibleImages = (await waitForPreviews(doc, signal, expected, expectedImages)).ready;
      }
    }
    // 闲鱼部分发布页把标题和描述合为一个字段，第一行用于商品标题。
    const { title, description, price } = await waitForFields();
    const separateTitle = title && title !== description;
    if (separateTitle) setNativeInputValue(title, content.title);
    const copy = separateTitle ? content.description : `${content.title}\n\n${content.description}`;
    const expectedDescription = description instanceof HTMLTextAreaElement && description.maxLength >= 0
      ? copy.slice(0, description.maxLength) : copy;
    if (description instanceof HTMLTextAreaElement) {
      setNativeInputValue(description, expectedDescription);
    } else {
      setContentEditableValue(description, expectedDescription);
    }
    const expectedPrice = formatPrice(content.price);
    setNativeInputValue(price, expectedPrice);
    await delay(250);
    const descriptionValue = description instanceof HTMLTextAreaElement ? description.value : description.textContent;
    const listingPrice = Number(price.value);
    const filled = {
      title: separateTitle ? title.isConnected && title.value === content.title : descriptionValue?.startsWith(content.title) === true,
      description: description.isConnected && descriptionValue === expectedDescription && expectedDescription.length > 0,
      price: price.isConnected && listingPrice === Number(expectedPrice),
      listingPrice,
      images: readPublishPreviews(doc).ready,
    };
    context.log('发布页填写结果', { ...filled, submitButtonFound: !!findByText(doc, submitButton.selectors, submitButton.textMatches) });
    if (!filled.title || !filled.description || !filled.price || filled.images < expectedImages) {
      throw new AdapterError(ERRORS.XIANYU_FORM_NOT_READY, '闲鱼发布页未保留完整文案、价格或图片，请检查表单后重试。',
        doc.location.pathname, selectorsDiagnostics(doc, SELECTORS.xianyuPublish));
    }
    return { filled };
  },
};

/** 检测发布成功：URL 已跳转到闲鱼商品详情页时返回商品 ID */
export function detectPublishSuccess(doc: Document, url: string): { itemId: string; url: string } | null {
  if (isXianyuItemUrl(url)) {
    const itemId = extractXianyuItemId(url);
    if (itemId) return { itemId, url: normalizeXianyuUrl(itemId) ?? url };
  }
  const markers = queryAll(doc, SELECTORS.xianyuPublish.successMarkers.selectors).filter(isVisible);
  const textMatched = markers.some((el) =>
    SELECTORS.xianyuPublish.successMarkers.textMatches.some((text) => (el.textContent ?? '').includes(text)),
  );
  if (!textMatched) return null;
  // 成功提示出现后，尝试寻找页面内的商品链接
  const anchors = markers.flatMap((marker) => queryAll<HTMLAnchorElement>(marker, ['a[href*="item"]']));
  for (const anchor of anchors) {
    if (isXianyuItemUrl(anchor.href)) {
      const itemId = extractXianyuItemId(anchor.href);
      if (itemId) return { itemId, url: normalizeXianyuUrl(itemId) ?? anchor.href };
    }
  }
  return null;
}
