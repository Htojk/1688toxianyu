import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { readPublishPreviews, xianyuPublishAdapter } from '@/adapters/xianyu-publish';
import { findAutoPublishControl } from '@/entrypoints/xianyu-publish.content';
import { DEFAULT_SETTINGS } from '@/shared/constants';

let win: Window;
const form = '<textarea placeholder="描述宝贝"></textarea><input placeholder="0.00">';
const login = '<div role="dialog" class="login-box">请先登录，扫码登录</div>';
const fill = () => xianyuPublishAdapter.execute({
  content: { title: '球拍', description: '黑檀横拍', price: 29.9, tags: [] },
  expectedImages: 0,
  context: { taskId: 'publish', log: vi.fn(), getSettings: async () => DEFAULT_SETTINGS,
    fetchImage: async () => null, getTaskImages: async () => [] },
}, new AbortController().signal);

beforeEach(() => {
  win = new Window({ url: 'https://www.goofish.com/publish' });
  for (const key of ['window', 'document', 'location', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLMetaElement', 'Event', 'InputEvent'] as const) {
    vi.stubGlobal(key, win[key]);
  }
  vi.spyOn(win.Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: InstanceType<typeof win.Element>) {
    return new win.DOMRect(this.hasAttribute('data-offscreen') ? -500 : 0, 0, 200, 150);
  });
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  win.close();
});

describe('闲鱼发布页图片确认', () => {
  const previews = () => readPublishPreviews(win.document as unknown as Document);
  const image = (size: number, path: string) => {
    const el = win.document.createElement('img');
    el.src = 'data:image/png;base64,' + path;
    Object.defineProperties(el, {
      naturalWidth: { value: 512 }, naturalHeight: { value: 512 },
      getBoundingClientRect: { value: () => new win.DOMRect(0, 0, size, size) },
    });
    return el;
  };
  it('添加按钮不占用首图位置，加载动画和删除按钮不算图片，忽略隐藏预览', () => {
    const body = win.document.body;
    body.innerHTML = '<div class="ant-upload"><div class="upload-item--test"></div></div>';
    body.firstElementChild!.firstElementChild!.append(image(12, 'QUFB'));
    expect(previews()).toEqual({ ready: 0, pending: 0, slots: 0 });
    body.insertAdjacentHTML('beforeend', '<div class="imgList--test"><div class="preview-container--fixture"></div></div>');
    const slot = body.lastElementChild!.firstElementChild!;
    const hidden = image(96, 'QkJC');
    hidden.style.display = 'none';
    slot.append(image(16, 'Q0ND'), image(24, 'RERE'), hidden);
    expect(previews()).toEqual({ ready: 0, pending: 1, slots: 1 });
    slot.append(image(96, 'RUVF'));
    expect(previews()).toEqual({ ready: 1, pending: 0, slots: 1 });
  });

  it('页面已有完整预览时不读取缓存，不重复上传', async () => {
    win.document.body.innerHTML = form + '<div class="imgList--fixture"><div class="preview-container--test"></div></div>';
    win.document.querySelector('.preview-container--test')!.append(image(96, 'RkZG'));
    const getTaskImages = vi.fn(async () => []);
    const check = expect(xianyuPublishAdapter.execute({
      content: { title: '球拍', description: '黑檀横拍', price: 29.9, tags: [] },
      expectedImages: 1,
      context: { taskId: 'publish', log: vi.fn(), getSettings: async () => DEFAULT_SETTINGS,
        fetchImage: async () => null, getTaskImages },
    }, new AbortController().signal)).resolves.toMatchObject({ filled: { images: 1 } });
    await vi.runAllTimersAsync();
    await check;
    expect(getTaskImages).not.toHaveBeenCalled();
  });
});

describe('闲鱼自动发布按钮识别', () => {
  it('只识别可见且可点击的最终发布按钮', () => {
    win.document.body.innerHTML = `
      <button type="button">取消</button>
      <button type="submit" disabled>发布</button>
      <button type="button" id="publish"><span>确认发布</span></button>
      <button type="button" hidden>立即发布</button>`;
    const control = findAutoPublishControl(win.document as unknown as Document);
    expect(control?.id).toBe('publish');
  });
});

describe('闲鱼发布页登录判断', () => {
  it('登录提示先出现，恢复会话后再填价格，不写入原价或运费', async () => {
    win.document.body.innerHTML = login;
    const result = fill();
    setTimeout(() => {
      win.document.body.innerHTML = '<input aria-label="原价" placeholder="0.00"><input name="freight" placeholder="元">' + form;
    }, 6500);
    const check = expect(result).resolves.toMatchObject({ filled: { listingPrice: 29.9, description: true } });
    await vi.runAllTimersAsync();
    await check;
    expect([...win.document.querySelectorAll('input')].map((input) => input.value)).toEqual(['', '', '29.9']);
  });

  it.each([
    '<div style="opacity:0"><iframe src="about:blank#mini_login"></iframe></div>',
    '<div aria-hidden="true"><div class="login-box">扫码登录</div></div>',
    '<header><div class="login-box">扫码登录</div></header>',
    '<div class="login-root"><div class="modal-wrapper">已登录</div></div>',
    '<div role="dialog">发布提示<span aria-hidden="true">扫码登录</span><span style="opacity:0">安全验证</span></div>',
    '<div role="dialog" data-offscreen>请登录</div>',
    '<div style="display:none"><div class="captcha-dialog">安全验证</div></div>',
  ])('忽略非遮挡元素 %s', async (markup) => {
    win.document.body.innerHTML = markup + form;
    const check = expect(fill()).resolves.toMatchObject({ filled: { listingPrice: 29.9 } });
    await vi.runAllTimersAsync();
    await check;
  });

  it('四个登录相关节点没有明确登录提示时报告表单未就绪', async () => {
    win.document.body.innerHTML = '<div class="login-box">登录</div>'.repeat(4);
    const check = expect(fill()).rejects.toMatchObject({ code: 'XIANYU_FORM_NOT_READY',
      selectorsTried: { loginGate: 4, loginVisible: 4, loginBlocking: 0, priceInput: 0, descriptionInput: 0 } });
    await vi.runAllTimersAsync();
    await check;
  });

  it.each([
    [login, 'XIANYU_LOGIN_REQUIRED'],
    ['<div role="dialog">短信验证码登录 获取验证码</div>', 'XIANYU_LOGIN_REQUIRED'],
    ['<iframe src="about:blank#mini_login"></iframe>', 'XIANYU_LOGIN_REQUIRED'],
    ['<div role="dialog">安全验证</div>', 'XIANYU_CAPTCHA'],
  ])('遇到持续遮挡时保留表单并报告 %s', async (markup, code) => {
    win.document.body.innerHTML = markup + form;
    const check = expect(fill()).rejects.toMatchObject({ code });
    await vi.runAllTimersAsync();
    await check;
    expect(win.document.querySelector('input')?.value).toBe('');
    expect(win.document.querySelector('textarea')?.value).toBe('');
  });
});
