/**
 * 只读诊断：查看 Chrome 默认配置中已加载的扩展与当前打开的平台页面。
 * 不修改任何文件。
 */
import fs from 'node:fs';
import path from 'node:path';

const base = path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'User Data', 'Default');

function safeRead(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

// 1) 扩展加载状态
const prefsBuf = safeRead(path.join(base, 'Preferences'));
if (prefsBuf) {
  try {
    const prefs = JSON.parse(prefsBuf.toString('utf8'));
    const settings = prefs.extensions?.settings ?? {};
    for (const [id, value] of Object.entries(settings)) {
      const name = value?.manifest?.name ?? '';
      const extPath = value?.path ?? '';
      if (/xianyu|闲鱼|铺货/i.test(name) || /xianyu-agent-extension/i.test(extPath)) {
        console.log(`[EXT] id=${id} state=${value.state} location=${value.location}`);
        console.log(`      name=${name}`);
        console.log(`      path=${extPath}`);
      }
    }
  } catch (err) {
    console.log('[EXT] Preferences 解析失败:', String(err));
  }
} else {
  console.log('[EXT] 读取不到 Preferences');
}

// 2) 当前 / 最近打开的页面
const files = [];
for (const name of ['Current Tabs', 'Current Session', 'Last Tabs', 'Last Session']) {
  const file = path.join(base, name);
  if (fs.existsSync(file)) files.push(file);
}
const sessionsDir = path.join(base, 'Sessions');
try {
  for (const name of fs.readdirSync(sessionsDir)) {
    files.push(path.join(sessionsDir, name));
  }
} catch {
  // ignore
}

const urls = new Set();
for (const file of files) {
  const buf = safeRead(file);
  if (!buf) continue;
  const text = buf.toString('latin1');
  for (const match of text.matchAll(/https?:\/\/[\x21-\x7e]+/g)) {
    const url = match[0].replace(/[^\x20-\x7e]+$/, '');
    if (/1688\.com|taobao\.com|tmall\.com|goofish\.com/.test(url)) urls.add(url);
  }
}

console.log(`[TABS] 会话文件中匹配到的平台页面（去重）:`);
for (const url of urls) console.log('  ' + url);
if (urls.size === 0) console.log('  （未匹配到，可能会话文件尚未落盘）');
