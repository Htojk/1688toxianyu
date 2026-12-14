/**
 * 页面 DOM 选择器集中维护（设计文档 6.2）。
 *
 * 每个关键元素给出多组候选选择器，按顺序回退。
 * 注意：1688 / 淘宝 / 闲鱼 的页面结构会持续改版，这里的候选值基于公开页面
 * 常见结构整理，**未经已登录真实页面逐条联调确认**。遇到失效时只需要在
 * 此文件补充新选择器，业务代码不需要改动。
 */

export interface SelectorGroup {
  /** 稳定的语义属性优先，层级选择器兜底 */
  selectors: readonly string[];
  /** 可选：按中文文案匹配（用于按钮/页签） */
  textMatches?: readonly string[];
  description: string;
}

export const PRODUCT_BRAND_SELECTORS = [
  'meta[itemprop="brand"]', '[itemprop="brand"] [itemprop="name"]', '[itemprop="brand"]',
  '[data-attr-name="品牌"]', '.offer-attr-item', '[class*="attributeItem"]', '[class*="paramItem"]',
] as const;

export const SELECTORS = {
  ali1688: {
    ready: {
      selectors: ['h1', '[class*="title"] h1', '[class*="offer-title"]', '[class*="detail-title"]'],
      description: '1688 商品详情页标题',
    },
    title: {
      selectors: [
        '[data-testid="offer-title"]',
        '[class*="offer-title"]',
        '[class*="detail-title"] h1',
        '[itemprop="name"] h1',
        '.d-title',
        'meta[property="og:title"]',
      ],
      description: '1688 商品标题',
    },
    titleFallback: {
      selectors: ['main h1', 'h1'],
      description: '1688 商品页正文标题回退',
    },
    price: {
      selectors: [
        '[data-testid="offer-price"]', '#mainPrice', '[id*="offer-price"]', '[data-module-name="mainPrice"]',
        '[class*="main-price"]', '[class*="od-price"]', '[class*="price-container"]', '[class*="priceContainer"]',
        '[class*="price-text"]',
        '[class*="price-now"]',
        'meta[property="og:price:amount"]',
        'meta[itemprop="price"]',
      ],
      description: '1688 商品价格',
    },
    selectedSku: {
      selectors: ['[data-sku-id][aria-selected="true"]', '[data-sku-id][aria-checked="true"]',
        '[data-sku-id].selected', '[data-sku-id][class*="Selected"]', '[data-sku-id][class*="-selected"]'],
      description: '1688 当前选中的规格',
    },
    shipping: {
      selectors: ['[data-testid="shipping-fee"]', '[data-testid="delivery-info"]',
        '[data-module-name*="logistic" i]', '[data-module-name*="delivery" i]', '[id*="logistic" i]',
        '[id*="freight" i]', '[class*="logistic" i]', '[class*="freight" i]', '[class*="delivery" i]',
        '[class*="shipping" i]', '[class*="postage" i]', '[class*="transport" i]'],
      description: '1688 当前收货地区的运费',
    },
    mainImage: {
      selectors: [
        '.detail-gallery-turn img.detail-gallery-img',
        '[data-testid="main-image"] img',
        'img[data-testid="main-image"]',
        '[class*="detail-gallery"] img.detail-gallery-img',
        '[class*="detail-gallery"] img[aria-current="true"]',
      ],
      description: '1688 商品详情的主图预览',
    },
    galleryThumbnails: {
      selectors: ['.img-list-wrapper img.od-gallery-img', '.detail-gallery-turn .img-list-wrapper img', '#dt-tab img.od-gallery-img'],
      description: '1688 商品相册缩略图',
    },
    sku: {
      selectors: [
        '[class*="sku"] [class*="item"]',
        '[class*="sku-item"]',
        '[class*="prop"] [class*="value"]',
        '[class*="spec"] [class*="item"]',
        '[class*="attribute"] [class*="value"]',
      ],
      description: '1688 SKU / 规格文本',
    },
    detail: {
      selectors: [
        'meta[name="description"]',
        '[class*="detail"] [class*="desc"]',
        '[class*="description"]',
        '[class*="offer-detail"]',
      ],
      description: '1688 商品描述要点',
    },
  },

  ali1688Scout: {
    searchOfferLinks: {
      selectors: [
        'a[href*="detail.1688.com/offer/"]',
        'a[href*="/offer/"]',
      ],
      description: '1688 搜索结果中的商品详情链接',
    },
    searchCards: {
      selectors: [
        '[data-h5-type="offerCard"]',
        '[data-testid*="offer-card" i]',
        '[class*="offer-card" i]',
        '[class*="offerCard" i]',
        '[class*="OfferCard" i]',
        '[class*="offer-item" i]',
        '[class*="search-card" i]',
        '[data-name="offer"]',
      ],
      description: '1688 搜索结果卡片容器',
    },
    loginGate: {
      selectors: [
        '.login-box',
        '#J_LoginBox',
        '[class*="login-dialog"]',
        '[class*="login-modal"]',
        'iframe[src*="login.1688.com"]',
        'iframe[src*="login.taobao.com"]',
      ],
      textMatches: ['请登录', '登录后查看', '扫码登录'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]', 'dialog[open]'],
      description: '1688 搜索或详情页登录遮挡',
    },
    captchaGate: {
      selectors: [
        '#nc_1_wrapper',
        '.nc-container',
        '[class*="captcha-dialog"]',
        '[class*="verify-dialog"]',
        '[id*="baxia"]',
        'iframe[src*="punish"]',
        'iframe[src*="captcha"]',
      ],
      textMatches: ['验证码', '滑动验证', '安全验证', '拖动滑块'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]', 'dialog[open]'],
      description: '1688 验证码或安全验证遮挡',
    },
  },

  ali1688Reviews: {
    reviewTabTriggers: {
      selectors: [
        '[role="tab"]',
        '[class*="tabItem" i]',
        '[class*="tab-item" i]',
        '[class*="tab"] button',
        'button',
        'a',
        'li',
      ],
      textMatches: ['评价', '买家评价', '商品评价', '用户评价', '全部评价', '查看评价'],
      description: '1688 商品详情页的评价页签',
    },
    allReviews: {
      selectors: ['button', 'a', '[role="button"]', '[class*="more" i]', '[class*="all" i]'],
      textMatches: ['查看全部评价', '全部评价', '查看更多评价', '查看所有评价', '更多评价'],
      description: '打开 1688 全部评价',
    },
    reviewPhotos: {
      selectors: ['button', '[role="button"]', '[role="tab"]', '[class*="tag" i]', '[class*="filter" i]'],
      textMatches: ['有图', '带图', '晒图', '买家秀', '有图评价', '带图评价', '图片'],
      description: '筛选 1688 有图评价',
    },
    reviewContainers: {
      selectors: [
        '[class*="reviewItem" i]',
        '[class*="review-item" i]',
        '[class*="commentItem" i]',
        '[class*="comment-item" i]',
        '[class*="feedbackItem" i]',
        '[class*="feedback-item" i]',
        '[class*="evaluationItem" i]',
        '[class*="evaluation-item" i]',
        '[data-testid*="review" i] [data-testid*="item" i]',
        '[class*="buyerShow" i] [class*="item" i]',
      ],
      description: '1688 用户评价卡片',
    },
    reviewRoots: {
      selectors: [
        '[class*="review" i]',
        '[class*="comment" i]',
        '[class*="feedback" i]',
        '[class*="evaluation" i]',
        '[data-testid*="review" i]',
        '[id*="review" i]',
      ],
      description: '1688 用户评价区域',
    },
    reviewImages: {
      selectors: [
        ':scope > img',
        '[class*="media"] img',
        '[class*="reviewImage" i] img',
        '[class*="reviewImg" i] img',
        '[class*="commentImg" i] img',
        '[class*="commentImage" i] img',
        '[class*="buyerShow" i] img',
        '[class*="photo" i] img',
        '[class*="picture" i] img',
        '[class*="picList" i] img',
        'img[src]',
        'img[data-src]',
        'img[data-lazy-src]',
        'img[data-original]',
        'img[data-ks-lazyload]',
      ],
      description: '1688 用户评价图片',
    },
    ignoredReviewImages: {
      selectors: [
        '[class*="avatar" i]',
        '[class*="headPic" i]',
        '[class*="headImg" i]',
        '[class*="userIcon" i]',
        '[class*="sku" i]',
        '[class*="icon" i]',
        '[class*="badge" i]',
        '[class*="orderGoods" i]',
      ],
      description: '1688 评价中的头像、规格和图标',
    },
    reviewBackgroundImages: {
      selectors: [
        '[class*="photo" i][style*="background-image"]',
        '[class*="picture" i][style*="background-image"]',
        '[class*="reviewPic" i][style*="background-image"]',
        '[class*="commentPic" i][style*="background-image"]',
      ],
      description: '1688 以背景图显示的评价图',
    },
  },

  taobaoSearch: {
    fileInput: {
      selectors: [
        '#image-search-custom-file-input',
        'input[type="file"][accept*="image"]',
        'input[type="file"][accept*="jpg"]',
        'input[type="file"]',
      ],
      description: '淘宝图搜文件输入框',
    },
    cameraTriggers: {
      selectors: [
        '[aria-label="搜同款"]',
        '[title="搜同款"]',
        '.search-img-btn',
        '.image-search-icon-pic',
        '[data-spm="image_search_icon"]',
        '[class*="imgsearch"]',
        '[class*="image-search"]',
        '[class*="search-camera"]',
        '[class*="camera"]',
        '[title*="拍照"]',
        '[title*="图片"]',
        '[aria-label*="图片"]',
        '#J_ImgSearchBtn',
      ],
      textMatches: ['拍照搜', '图片搜索', '搜同款'],
      description: '淘宝首页/图搜页相机按钮',
    },
    imageSearchPanel: {
      selectors: ['.search-image-container', '[class*="search-image-container"]', '.image-search-context-wrapper',
        '[role="dialog"][aria-label="按图片搜索"]', '[role="dialog"]:has(#image-search-custom-file-input)'],
      description: '淘宝搜同款上传和粘贴区域',
    },
    imageSearchConfirm: {
      selectors: ['button', '[role="button"]', 'input[type="submit"]', 'a', '[class*="search-btn"]',
        '[class*="search-button"]', '[class*="searchButton"]', '[class*="confirm-btn"]', 'div', 'span'],
      textMatches: ['搜索', '确认搜索', '开始搜索', '立即搜索', '按图搜索', '以图搜图', '搜索同款', '搜同款'],
      description: '淘宝图搜面板内的搜索按钮',
    },
    imageSearchPreview: {
      selectors: ['.image-search-success-img-wrapper img[src]', 'img[src]'],
      description: '淘宝图搜面板内的已上传图片',
    },
    imageSearchRetry: {
      selectors: ['button', '[role="button"]', 'a', 'span', 'div'],
      textMatches: ['重试'],
      description: '淘宝图搜上传失败后的重试控件',
    },
    resultLinks: {
      selectors: [
        '#J_ItemList a[href*="item.taobao.com/item.htm"]',
        '#J_ItemList a[href*="detail.tmall.com/item.htm"]',
        '[class*="items"] a[href*="item.taobao.com/item.htm"]',
        '[class*="items"] a[href*="detail.tmall.com/item.htm"]',
        '[class*="search-item"] a[href*="item.taobao.com/item.htm"]',
        '[class*="search-item"] a[href*="detail.tmall.com/item.htm"]',
        'a[href*="item.taobao.com/item.htm"]',
        'a[href*="detail.tmall.com/item.htm"]',
        '[data-name="item"] a[href]',
        '[data-name="itemNT"] a[href]',
        'a[href*="item.taobao.com/"]',
        'a[href*="detail.tmall.com/"]',
        'a[href*="item.tmall.com/"]',
        'a[href*="world.taobao.com/item/"]',
      ],
      description: '淘宝图搜结果商品链接',
    },
    resultCards: {
      selectors: ['[data-name="item"]', '[data-name="itemNT"]', '[data-item-id]', 'a[class*="doubleCardWrapper"]',
        '[class*="search-item"]', '.item'],
      description: '淘宝商品结果卡片',
    },
    resultSales: {
      selectors: ['[class*="realSales"]', '[class*="payCount"]', '[class*="deal-cnt"]',
        '[class*="soldCount"]', '[class*="monthSales"]', '[class*="salesCount"]', '[class*="soldText"]', '[data-sales]'],
      description: '淘宝结果卡片销量',
    },
    resultTitle: {
      selectors: ['[data-item-title]', '[class*="titleText"]', '[class*="TitleText"]', '[class*="title"] [title]'],
      description: '淘宝结果卡片商品标题',
    },
    resultImage: {
      selectors: ['img[src]', 'img[data-src]', 'img[data-lazyload-src]', 'img[data-ks-lazyload]'],
      description: '淘宝结果卡片商品主图',
    },
    resultPrice: {
      selectors: ['[data-price]', '[itemprop="price"]', '[class*="priceWrapper"]', '[class*="priceText"]', '[class*="Price--"]'],
      description: '淘宝图搜商品展示价',
    },
    platformTabs: {
      selectors: ['[role="tablist"]', '.next-tabs-bar', '[class*="tabsNav" i]', '[class*="tabList" i]'],
      description: '同时提供淘宝和天猫的图搜平台选项卡',
    },
    platformOptions: {
      selectors: ['.next-tabs-tab-inner', '[role="tab"]', 'button', '[role="button"]', 'li'],
      description: '图搜平台选项',
    },
    tmallBadge: {
      selectors: ['[data-is-tmall="true"]', '[data-is-tmall="1"]', '[data-shop-type="tmall" i]',
        '[class*="tmallIcon" i]', '[class*="icon-tmall" i]', '[class*="tmall-logo" i]',
        'img[alt="天猫"]', '[aria-label="天猫"]', '[title="天猫"]', 'img[alt="天猫超市"]'],
      description: '商品卡片的天猫标识',
    },
    platformLabels: {
      selectors: ['span', 'i', '[class*="badge" i]', '[class*="tag" i]'],
      description: '商品卡片的平台文字标签',
    },
    salesSort: {
      selectors: ['.next-tabs-tab-inner', '[role="tab"]', '[role="tablist"] button'],
      description: '淘宝图搜销量排序标签',
    },
    nextResults: {
      selectors: ['button.next-pagination-item.next-next', '.next-pagination button', '[class*="pagination" i] button',
        'button[aria-label="下一页"]', '[role="button"][aria-label="下一页"]', 'button[class*="loadMore" i]'],
      description: '图搜结果内的下一页或加载更多按钮',
    },
    resultShop: {
      selectors: ['[class*="shopNameText"]', '[class*="shopName"]', '[class*="shop-name"]',
        '[class*="shopname"]', 'a[href*="shop.taobao.com"]', 'a[href*=".tmall.com"]:not([href*="item.htm"])'],
      description: '淘宝结果卡片商家名称和链接',
    },
    resultsReady: {
      selectors: [
        '#J_ItemList .item',
        '[class*="items"] [class*="item"]',
        '[class*="search-item"]',
        'a[href*="item.taobao.com/item.htm"]',
        'a[href*="detail.tmall.com/item.htm"]',
      ],
      description: '淘宝图搜结果列表',
    },
    loginGate: {
      selectors: ['.login-box', '#J_LoginBox', '[class*="login-dialog"]'],
      textMatches: ['请登录', '扫码登录'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]'],
      description: '淘宝登录遮挡层',
    },
    captchaGate: {
      selectors: ['#nc_1_wrapper', '.nc-container', '[class*="captcha-dialog"]', '[class*="verify-dialog"]'],
      textMatches: ['验证码', '滑动验证', '安全验证'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]'],
      description: '淘宝验证码/风控遮挡',
    },
    adLinkMarkers: ['simba', 'click.simba', 's.click.taobao.com', 'click.taobao.com', 'acm=1'],
  },

  taobaoDetail: {
    title: {
      selectors: [
        '#tbpc-detail-item-title h1',
        'h1[class*="mainTitle"]',
        '[class*="ItemHeader"] [class*="mainTitle"]',
        '[class*="tb-main-title"]',
        '.tb-main-title',
        'h1[class*="title"]',
        'main h1',
        'meta[property="og:title"]',
        'title',
      ],
      description: '淘宝商品标题',
    },
    ready: {
      selectors: [
        '#tbpc-detail-item-title h1',
        '#purchasePanel',
        '[itemprop="name"]',
        'h1[class*="mainTitle"]',
        '[class*="ItemHeader"]',
        '.tb-main-title',
        'h1[class*="title"]',
        '[class*="item-title"]',
      ],
      description: '淘宝详情页主体',
    },
    reviewTabTriggers: {
      selectors: [
        '[role="tab"]',
        '[class*="tabDetailItemTitle--"]',
        '[class*="review"] [class*="tab"]',
        '[class*="comment"] [class*="tab"]',
        '[data-tab*="review"]',
        '[class*="DetailTabs"] [role="tab"]',
        'li[class*="tab"]',
        'button',
      ],
      textMatches: ['买家秀', '带图评价', '有图评价', '晒图', '用户评价', '商品评价', '宝贝评价', '评价'],
      description: '买家秀 / 评价页签',
    },
    allReviews: {
      selectors: ['[class*="ShowButton--"]', 'button', '[role="button"]', 'a'],
      textMatches: ['查看全部评价', '查看所有评价', '查看全部评论', '查看全部用户评价', '全部评价'],
      description: '打开全部评价的按钮',
    },
    reviewPhotos: {
      selectors: ['[role="tab"]', 'button', '[role="button"]', '[class*="tag" i]', '[class*="filter" i]'],
      textMatches: ['有图', '带图', '晒图', '有图评价', '带图评价', '图片'],
      description: '评价抽屉的图片筛选',
    },
    reviewDrawer: {
      selectors: ['.next-drawer-body', '.ant-drawer-body', '[role="dialog"]', '[class*="Drawer"]'],
      description: '全部评价的弹层或抽屉',
    },
    unavailableItem: {
      selectors: ['#J_Error', '#J_ErrorInfo', '[role="alert"]', 'h1', 'h2',
        '[class*="itemNotFound" i]', '[class*="errorMessage" i]'],
      textMatches: ['宝贝不存在', '商品不存在', '该商品已下架', '该宝贝已下架', '此商品已下架', '您查看的商品已下架', '您查看的宝贝已下架'],
      description: '商品不存在或已下架的页面提示',
    },
    reviewContainers: {
      selectors: [
        '[class^="Comment--"]',
        '[class*="--CommentItem--"]',
        '[class*="--commentItem--"]',
        '[class*="Comment"] [class*="content"]',
        '[class*="comment"] [class*="content"]',
        '[class*="rate-content"]',
        '[class*="rate-item"]',
        '[class*="review-item"]',
        '[class*="Feedback"] [class*="content"]',
      ],
      description: '买家评价条目',
    },
    reviewImages: {
      selectors: [':scope > img', '[class*="media"] img', '[class*="reviewImage"] img', '[class*="commentImg"] img',
        '[class*="photo" i] img', '[class*="picture" i] img', '[class*="pic-list"] img', '[class*="image" i] img',
        'img[data-ks-lazyload]', 'img[data-src]'],
      description: '评价中的图片',
    },
    ignoredReviewImages: {
      selectors: ['[class*="avatar" i]', '[class*="headPic" i]', '[class*="headImg" i]', '[class*="sku" i]',
        '[class*="icon" i]', '[class*="orderGoods" i]'],
      description: '评价中的头像、图标和订单商品图',
    },
    reviewBackgroundImages: {
      selectors: ['[class*="photo" i][style*="background-image"]', '[class*="picture" i][style*="background-image"]',
        '[class*="reviewPic" i][style*="background-image"]', '[class*="commentPic" i][style*="background-image"]'],
      description: '以背景图显示的用户评价图',
    },
    reviewUser: {
      selectors: ['[class*="user-name"]', '[class*="nick"]', '[class*="user"] [class*="name"]'],
      description: '评价用户名（仅用于生成评价标识，不展示）',
    },
    loginGate: {
      selectors: ['.login-box', '#J_LoginBox', '[class*="login-dialog"]', '[class*="--GoLoginInfo--"]'],
      textMatches: ['请登录', '扫码登录'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]'],
      description: '淘宝登录遮挡层',
    },
    captchaGate: {
      selectors: ['#nc_1_wrapper', '.nc-container', '[class*="captcha-dialog"]', '[class*="verify-dialog"]'],
      textMatches: ['验证码', '滑动验证'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]'],
      description: '淘宝验证码/风控遮挡',
    },
  },

  xianyuPublish: {
    ready: {
      selectors: [
        'input[placeholder*="标题"]',
        'textarea[placeholder*="描述"]',
        '[contenteditable="true"]',
        'input[placeholder*="价格"]',
        'input[placeholder="0.00"]',
      ],
      description: '闲鱼发布表单',
    },
    titleInput: {
      selectors: [
        'input[placeholder*="标题"]',
        'input[placeholder*="宝贝"]',
        'textarea[placeholder*="标题"]',
      ],
      description: '闲鱼标题输入框',
    },
    descriptionInput: {
      selectors: [
        'textarea[placeholder*="描述"]',
        'textarea[placeholder*="介绍"]',
        'textarea[placeholder*="宝贝"]',
        'textarea[placeholder*="闲置"]',
        'textarea:not([placeholder*="标题"])',
        '[contenteditable="true"]',
      ],
      description: '闲鱼描述输入框',
    },
    priceInput: {
      selectors: [
        'input[name="price"]',
        'input[aria-label*="售价"]',
        'input[placeholder*="价格"]',
        'input[placeholder*="售价"]',
        'input[placeholder*="元"]',
        '[class*="price" i] input[inputmode="decimal"]',
        '[class*="price" i] input[type="number"]',
        '[class*="price" i] input[type="text"]',
        'input[placeholder="0.00"]',
      ],
      description: '闲鱼价格输入框',
    },
    fileInput: {
      selectors: [
        'input[type="file"][accept*="image"]',
        'input[type="file"][multiple]',
        'input[type="file"]',
      ],
      description: '闲鱼图片上传输入框',
    },
    imageUploadTriggers: {
      selectors: [
        '[class*="upload"]',
        '[class*="add-image"]',
        '[class*="image-picker"]',
        '[class*="photo"]',
      ],
      textMatches: ['添加首图', '添加细节图', '添加图片', '上传图片', '添加照片'],
      description: '闲鱼图片上传触发按钮',
    },
    previewSlots: {
      selectors: ['[class*="imgList"] [class*="preview-container"]', '[class*="imgList"] [class*="imgItem"]',
        '[class*="upload"] [class*="preview-container"]', '.ant-upload-list-item'],
      description: '每张图片的预览位置（含上传中的占位）',
    },
    uploadErrors: {
      selectors: ['.ant-message-error', '[role="alert"]', '[class*="upload-error"]', '.ant-upload-list-item-error'],
      description: '闲鱼上传错误提示',
    },
    uploadedImages: {
      selectors: [
        '[class*="imgList"] img[src]',
        '[class*="preview-container"] img[src]',
        '[class*="upload" i] img[src]',
        '[class*="image-list"] img[src]',
        '[class*="imageList"] img[src]',
        '[class*="photo-list"] img[src]',
        '[class*="pic-list"] img[src]',
      ],
      description: '闲鱼已上传的图片预览',
    },
    submitButton: {
      selectors: ['button[type="submit"]', '[class*="publish"] button', '[class*="submit"]'],
      textMatches: ['发布', '确认发布'],
      description: '闲鱼发布按钮（仅用于检测表单完整性，绝不自动点击）',
    },
    loginGate: {
      selectors: ['.login-box', '[class*="login"] [class*="modal"]', 'iframe[src*="mini_login"]'],
      textMatches: ['请登录', '请先登录', '扫码登录', '扫码登陆', '登录后发布', '登录后再发布', '登录已失效', '密码登录', '短信登录', '验证码登录'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]', 'dialog[open]', '[class*="login-modal" i]', '[class*="loginDialog" i]'],
      description: '闲鱼登录遮挡层',
    },
    captchaGate: {
      selectors: ['#nc_1_wrapper', '.nc-container', '[class*="captcha-dialog"]', '[class*="verify-dialog"]'],
      textMatches: ['验证码', '滑动验证', '安全验证'],
      textSelectors: ['[role="dialog"]', '[aria-modal="true"]'],
      description: '闲鱼验证码/风控遮挡',
    },
    successMarkers: {
      selectors: ['[class*="success"]', '[class*="published"]'],
      textMatches: ['发布成功', '已发布'],
      description: '闲鱼发布成功提示',
    },
  },
} as const;

export const TEXT_MATCHERS = {
  buyerShow: ['买家秀', '有图评价', '晒图', '带图评价'],
  reviewAny: ['用户评价', '评价', '口碑'],
} as const;

/** 用于诊断输出：统计每组选择器在当前页面命中的元素数量（不产生任何点击） */
export const DIAGNOSTIC_SELECTOR_GROUPS = {
  ali1688: SELECTORS.ali1688,
  taobaoSearch: SELECTORS.taobaoSearch,
  taobaoDetail: SELECTORS.taobaoDetail,
  xianyuPublish: SELECTORS.xianyuPublish,
} as const;
