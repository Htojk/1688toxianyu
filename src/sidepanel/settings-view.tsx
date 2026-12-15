import { useCallback, useEffect, useState } from 'react';
import { clearLogs, listLogs } from '@/db/log-repository';
import { clearMappings, listMappings } from '@/db/mapping-repository';
import { clearImagesCache, clearTasksAndImages } from '@/db/task-repository';
import type { LogRecord } from '@/db/database';
import { mappingsToCsv } from '@/shared/csv';
import { DEEPSEEK_BASE_URL, DEEPSEEK_MODEL } from '@/shared/constants';
import { FIELD_LIMITS } from '@/shared/validation';
import { isValidCost } from '@/shared/pricing';
import type { AppSettings } from '@/shared/types';
import { describeHostPermission, getSettings, saveSettings } from '@/services/config-service';
import { downloadTextFile, formatTime } from './utils';

type PermissionState = 'unknown' | 'granted' | 'missing' | 'invalid';

export function SettingsView() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [permission, setPermission] = useState<PermissionState>('unknown');
  const [logs, setLogs] = useState<LogRecord[]>([]);

  const load = useCallback(async () => {
    const current = await getSettings();
    setSettings(current);
    const origin = describeHostPermission(current.apiBaseUrl);
    if (!origin) {
      setPermission('invalid');
      return;
    }
    try {
      const granted = await chrome.permissions.contains({ origins: [origin] });
      setPermission(granted ? 'granted' : 'missing');
    } catch {
      setPermission('unknown');
    }
  }, []);

  const loadLogs = useCallback(async () => {
    setLogs(await listLogs(undefined, 40));
  }, []);

  useEffect(() => {
    void load();
    void loadLogs();
  }, [load, loadLogs]);

  if (!settings) {
    return <div className="empty">加载设置…</div>;
  }

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setSettings((prev) => (prev ? { ...prev, [key]: value } : prev));
    setSavedNotice(null);
  };

  const updatePriceRule = (key: keyof AppSettings['priceRule'], value: number | string) => {
    setSettings((prev) =>
      prev ? { ...prev, priceRule: { ...prev.priceRule, [key]: value } } : prev,
    );
    setSavedNotice(null);
  };

  const updateTimeout = (key: keyof AppSettings['timeouts'], value: number) => {
    setSettings((prev) =>
      prev ? { ...prev, timeouts: { ...prev.timeouts, [key]: value } } : prev,
    );
    setSavedNotice(null);
  };

  const updateFeature = (key: keyof AppSettings['features'], value: boolean) => {
    setSettings((prev) =>
      prev ? { ...prev, features: { ...prev.features, [key]: value } } : prev,
    );
    setSavedNotice(null);
  };

  const validate = (): string | null => {
    if (!settings.apiBaseUrl.trim()) return '模型接口地址不能为空';
    try {
      const url = new URL(settings.apiBaseUrl);
      if (!/^https?:$/.test(url.protocol)) return '模型接口地址必须是 http/https';
    } catch {
      return '模型接口地址格式不正确';
    }
    if (!settings.model.trim()) return '模型名称不能为空';
    if (!Number.isInteger(settings.visionMaxCandidates) ||
        settings.visionMaxCandidates < 1 || settings.visionMaxCandidates > 3) {
      return '视觉复核候选数需为 1-3 的整数';
    }
    if (settings.minImageSide < 200 || settings.minImageSide > 2000) return '图片最短边需在 200-2000 之间';
    if (settings.reviewScrollRounds < 0 || settings.reviewScrollRounds > 12) return '滚动轮次需在 0-12 之间';
    for (const [key, value] of Object.entries(settings.timeouts)) {
      if (!Number.isFinite(value) || value < 15 || value > 900) return `超时时间 ${key} 需在 15-900 秒之间`;
    }
    if (settings.priceRule.multiplier <= 0) return '加价倍率需大于 0';
    if (settings.priceRule.minPrice < FIELD_LIMITS.priceMin) return '最低价不能小于 0.01';
    if (settings.defaultShippingCost !== null && !isValidCost(settings.defaultShippingCost)) return '默认运费必须是非负金额，最多两位小数';
    return null;
  };

  const save = async () => {
    const message = validate();
    if (message) {
      setError(message);
      return;
    }
    setError(null);
    const next = await saveSettings(settings);
    setSettings(next);
    setSavedNotice('设置已保存到本机');
    const origin = describeHostPermission(next.apiBaseUrl);
    if (origin) {
      const granted = await chrome.permissions.contains({ origins: [origin] }).catch(() => false);
      setPermission(granted ? 'granted' : 'missing');
    }
  };

  const requestPermission = async () => {
    setError(null);
    const origin = describeHostPermission(settings.apiBaseUrl);
    if (!origin) {
      setError('模型接口地址不合法');
      return;
    }
    try {
      const granted = await chrome.permissions.request({ origins: [origin] });
      setPermission(granted ? 'granted' : 'missing');
      if (!granted) setError('未授权该域名，模型调用可能被浏览器拦截');
    } catch (err) {
      setError(err instanceof Error ? err.message : '申请权限失败');
    }
  };

  const exportMappings = async () => {
    const mappings = await listMappings();
    if (mappings.length === 0) {
      setError('暂无映射记录可导出');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(`xianyu-mappings-${stamp}.csv`, mappingsToCsv(mappings));
    setSavedNotice(`已导出 ${mappings.length} 条映射（含商品与货源链接，请妥善保管）`);
  };

  const clearImages = async () => {
    if (!window.confirm('清除所有临时图片缓存？（任务记录与货源映射不受影响）')) return;
    await clearImagesCache();
    setSavedNotice('临时图片缓存已清除');
  };

  const clearTasks = async () => {
    if (!window.confirm('清除任务记录与图片缓存？（货源映射不受影响）')) return;
    await clearTasksAndImages();
    await chrome.storage.local.remove(['activeTaskSummary', 'lastTaskId']);
    setSavedNotice('任务记录已清除');
  };

  const clearMappingData = async () => {
    if (!window.confirm('确定清空全部货源映射？该操作不可恢复，建议先导出 CSV 备份。')) return;
    await clearMappings();
    setSavedNotice('货源映射已清空');
  };

  const clearLogData = async () => {
    await clearLogs();
    setLogs([]);
    setSavedNotice('调试日志已清除');
  };

  return (
    <div>
      {savedNotice && <div className="notice">{savedNotice}</div>}
      {error && <div className="error-box">{error}</div>}

      <div className="card">
        <h3>铺货流程增强</h3>
        <label className="field" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <input
            type="checkbox"
            checked={settings.features.taobaoSearch}
            onChange={(event) => updateFeature('taobaoSearch', event.target.checked)}
            style={{ width: 'auto', marginTop: 2 }}
          />
          <span style={{ margin: 0 }}>
            开启淘宝图搜（可选）
            <span className="muted small"> 默认关闭。关闭时不会打开淘宝页面。</span>
          </span>
        </label>
        <label className="field" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <input
            type="checkbox"
            checked={settings.features.buyerShow}
            onChange={(event) => updateFeature('buyerShow', event.target.checked)}
            style={{ width: 'auto', marginTop: 2 }}
          />
          <span style={{ margin: 0 }}>
            开启买家秀采集（可选）
            <span className="muted small"> 先采集 1688 用户评价图；开启淘宝图搜时再用淘宝买家秀补缺口。</span>
          </span>
        </label>
        <label className="field" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <input
            type="checkbox"
            checked={settings.features.autoPublish}
            onChange={(event) => updateFeature('autoPublish', event.target.checked)}
            style={{ width: 'auto', marginTop: 2 }}
          />
          <span style={{ margin: 0 }}>
            自动发布闲鱼（默认关闭）
            <span className="muted small">
              {' '}开启后填写完成会由插件点击闲鱼发布按钮并继续保存货源映射；关闭时必须由用户手动点击发布。
            </span>
          </span>
        </label>
        <div className="muted small">
          三个开关默认都关闭。基础流程会自动选择 1688 商品图，不需要用户确认。
        </div>
      </div>

      <div className="card">
        <h3>AI 文案增强（可选）</h3>
        <button type="button" className="btn small" onClick={() => {
          const sameHost = describeHostPermission(settings.apiBaseUrl) === describeHostPermission(DEEPSEEK_BASE_URL);
          setSettings({ ...settings, apiBaseUrl: DEEPSEEK_BASE_URL, model: DEEPSEEK_MODEL, apiKey: sameHost ? settings.apiKey : '' });
          setPermission('granted');
          setSavedNotice(null);
        }}>使用 DeepSeek 默认配置</button>
        <label className="field">
          <span>接口地址</span>
          <input
            type="url"
            placeholder={DEEPSEEK_BASE_URL}
            value={settings.apiBaseUrl}
            onChange={(event) => update('apiBaseUrl', event.target.value)}
          />
        </label>
        <label className="field">
          <span>API Key（仅保存在本机插件存储）</span>
          <input
            type="password"
            placeholder="sk-..."
            value={settings.apiKey}
            onChange={(event) => update('apiKey', event.target.value)}
          />
        </label>
        <label className="field">
          <span>模型名称</span>
          <input
            type="text"
            placeholder={DEEPSEEK_MODEL}
            value={settings.model}
            onChange={(event) => update('model', event.target.value)}
          />
        </label>
        <div className="row small">
          <span className="muted">
            接口域名权限：
            {permission === 'granted'
              ? '已授权'
              : permission === 'missing'
                ? '未授权（模型请求可能失败）'
                : permission === 'invalid'
                  ? '地址无效'
                  : '未知'}
          </span>
          <div className="spacer" />
          <button type="button" className="btn small" onClick={() => void requestPermission()}>
            授权模型域名
          </button>
        </div>
        <div className="muted small" style={{ marginTop: 6 }}>
          AI 增强仅在用户填写自己的 API Key 后启用。未配置或调用失败时，自动使用内置的 10 套闲鱼发布模板，
          文案预览、编辑和发布流程仍会保留。
        </div>
      </div>

      <div className="card">
        <h3>图片相似度复核</h3>
        <div className="muted small" style={{ marginBottom: 8 }}>
          插件始终先做本地图片结构比对。填写支持图片输入的模型后，只会在前几名相似度接近时，
          将最多 1-3 个候选合并成一张图发送一次复核请求。留空则不产生额外模型成本。
        </div>
        <label className="field">
          <span>视觉复核模型（可选，复用上方接口与 API Key）</span>
          <input
            type="text"
            placeholder="例如支持 image_url 的多模态模型名称"
            value={settings.visionModel}
            onChange={(event) => update('visionModel', event.target.value)}
          />
        </label>
        <label className="field">
          <span>单次最多复核候选数</span>
          <input
            type="number"
            min={1}
            max={3}
            step={1}
            value={settings.visionMaxCandidates}
            onChange={(event) => update('visionMaxCandidates', Number(event.target.value))}
          />
        </label>
        <div className="muted small">
          相同货源与候选组合的复核结果会缓存 30 天。高置信本地结果不会调用视觉模型。
        </div>
      </div>

      <div className="card">
        <h3>价格计算规则</h3>
        <label className="field">
          <span>默认单件运费（元）</span>
          <input type="number" step="0.01" min="0" max={FIELD_LIMITS.priceMax} value={settings.defaultShippingCost ?? ''}
            placeholder="仅在 1688 运费不明确时使用" onChange={(event) => update('defaultShippingCost',
              event.target.value === '' ? null : event.target.valueAsNumber)} />
        </label>
        <div className="muted small">标价扣除单件采购成本和运费后，利润须大于 10 元。</div>
        <label className="field">
          <span>计算方式</span>
          <select
            value={settings.priceRule.mode}
            onChange={(event) => updatePriceRule('mode', event.target.value)}
          >
            <option value="multiply">按倍率（1688 价格 × 倍率）</option>
            <option value="margin">按加价（1688 价格 + 金额）</option>
            <option value="fixed">固定售价</option>
          </select>
        </label>
        <div className="grid-2">
          <label className="field">
            <span>加价倍率</span>
            <input
              type="number"
              step="0.1"
              value={settings.priceRule.multiplier}
              onChange={(event) => updatePriceRule('multiplier', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>加价金额</span>
            <input
              type="number"
              step="0.1"
              value={settings.priceRule.margin}
              onChange={(event) => updatePriceRule('margin', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>固定售价</span>
            <input
              type="number"
              step="0.1"
              value={settings.priceRule.fixedPrice}
              onChange={(event) => updatePriceRule('fixedPrice', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>取整粒度</span>
            <input
              type="number"
              step="0.1"
              value={settings.priceRule.roundTo}
              onChange={(event) => updatePriceRule('roundTo', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>最低售价</span>
            <input
              type="number"
              step="0.1"
              value={settings.priceRule.minPrice}
              onChange={(event) => updatePriceRule('minPrice', Number(event.target.value))}
            />
          </label>
        </div>
      </div>

      <div className="card">
        <h3>采集参数</h3>
        <div className="grid-2">
          <label className="field">
            <span>图片最短边（像素）</span>
            <input
              type="number"
              step="50"
              value={settings.minImageSide}
              onChange={(event) => update('minImageSide', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>买家秀滚动轮次</span>
            <input
              type="number"
              min={0}
              max={12}
              value={settings.reviewScrollRounds}
              onChange={(event) => update('reviewScrollRounds', Number(event.target.value))}
            />
          </label>
        </div>
        <div className="grid-2">
          <label className="field">
            <span>图搜等待（秒）</span>
            <input
              type="number"
              value={settings.timeouts.taobaoSearch}
              onChange={(event) => updateTimeout('taobaoSearch', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>买家秀等待（秒）</span>
            <input
              type="number"
              value={settings.timeouts.taobaoDetail}
              onChange={(event) => updateTimeout('taobaoDetail', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>闲鱼填写等待（秒）</span>
            <input
              type="number"
              value={settings.timeouts.xianyuFill}
              onChange={(event) => updateTimeout('xianyuFill', Number(event.target.value))}
            />
          </label>
          <label className="field">
            <span>AI 请求等待（秒）</span>
            <input
              type="number"
              value={settings.timeouts.ai}
              onChange={(event) => updateTimeout('ai', Number(event.target.value))}
            />
          </label>
        </div>
        <label className="field" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input
            type="checkbox"
            checked={settings.debugScreenshots}
            onChange={(event) => update('debugScreenshots', event.target.checked)}
            style={{ width: 'auto' }}
          />
          <span style={{ margin: 0 }}>失败时保存页面截图（仅本地，可能含账号信息，默认关闭）</span>
        </label>
      </div>

      <div className="row">
        <div className="spacer" />
        <button type="button" className="btn primary" onClick={() => void save()}>
          保存设置
        </button>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <h3>数据管理</h3>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <button type="button" className="btn" onClick={() => void exportMappings()}>
            导出全部映射 CSV
          </button>
          <button type="button" className="btn" onClick={() => void clearImages()}>
            清除临时图片
          </button>
          <button type="button" className="btn" onClick={() => void clearTasks()}>
            清除任务记录
          </button>
          <button type="button" className="btn danger" onClick={() => void clearMappingData()}>
            清空货源映射
          </button>
          <button type="button" className="btn" onClick={() => void clearLogData()}>
            清除调试日志
          </button>
        </div>
        <div className="muted small" style={{ marginTop: 8 }}>
          货源映射长期保存在本机 IndexedDB，重启 Chrome 后仍然存在；临时图片默认 24 小时清理。
        </div>
      </div>

      <div className="card">
        <div className="row">
          <h3 style={{ margin: 0 }}>调试日志（最近 40 条）</h3>
          <div className="spacer" />
          <button type="button" className="btn small" onClick={() => void loadLogs()}>
            刷新
          </button>
        </div>
        <div className="log-list" style={{ marginTop: 8 }}>
          {logs.length === 0 && <div className="muted">暂无日志</div>}
          {logs.map((entry) => (
            <div key={entry.id} className={`log-line ${entry.level}`}>
              [{formatTime(entry.at)}] {entry.level.toUpperCase()} {entry.message}
              {entry.detail ? ` — ${entry.detail}` : ''}
              {entry.screenshot && (
                <details style={{ marginTop: 4 }}>
                  <summary style={{ cursor: 'pointer' }}>失败截图（仅本地）</summary>
                  <img
                    src={entry.screenshot}
                    alt="失败页面截图"
                    style={{ width: '100%', borderRadius: 6, marginTop: 4 }}
                  />
                </details>
              )}
            </div>
          ))}
        </div>
        <div className="muted small" style={{ marginTop: 6 }}>
          日志中的 URL 只保留主机、路径和商品 ID，便于定位问题且避免泄露敏感查询参数。
        </div>
      </div>
    </div>
  );
}
