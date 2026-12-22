'use strict';
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const repo = 'MA-CCQ/glass-dock';
const releases = `https://github.com/${repo}/releases`;
const stable = /^v(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

function newer(tag, current) {
  const a = stable.exec(tag);
  const b = stable.exec(`v${current}`);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    if (+a[i] !== +b[i]) return +a[i] > +b[i];
  }
  return false;
}

function buildInstallerAssetName(tag) {
  const m = stable.exec(String(tag || ''));
  if (!m) return '';
  return `DewDock-${m[1]}.${m[2]}.${m[3]}-x64-setup.exe`;
}

function buildInstallerDownloadUrl(tag) {
  const name = buildInstallerAssetName(tag);
  if (!name) return '';
  return `${releases}/download/${tag}/${name}`;
}

function buildChecksumsUrl(tag) {
  if (!stable.test(String(tag || ''))) return '';
  return `${releases}/download/${tag}/SHA256SUMS.txt`;
}

function parseSha256Sums(text, fileName) {
  const target = String(fileName || '').toLowerCase();
  if (!text || !target) return '';
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2].trim().toLowerCase() === target) {
      return m[1].toLowerCase();
    }
  }
  return '';
}

function cleanupOldInstallers(destDir, keepFileName = '') {
  try {
    const keepLower = String(keepFileName || '').toLowerCase();
    for (const name of fs.readdirSync(destDir)) {
      const lower = name.toLowerCase();
      if (lower === keepLower) continue;
      if (/^(glass-dock|dewdock)-.*\.(exe|part)$/i.test(name)) {
        try { fs.rmSync(path.join(destDir, name), { force: true }); } catch {}
      }
    }
  } catch {}
}

function writeChunkWithBackpressure(stream, chunk, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('Download aborted'));
      return;
    }
    const onError = (err) => { cleanup(); reject(err); };
    const onDrain = () => { cleanup(); resolve(); };
    const onAbort = () => { cleanup(); reject(new Error('Download aborted')); };
    const cleanup = () => {
      stream.removeListener('error', onError);
      stream.removeListener('drain', onDrain);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    stream.once('error', onError);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (stream.write(chunk)) {
      cleanup();
      resolve();
    } else {
      stream.once('drain', onDrain);
    }
  });
}

function runCurl(args, { timeout = 12000, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('请求已取消')); return; }
    const child = execFile('curl.exe', args, { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(String(stdout || ''));
    });
    const onAbort = () => { try { child.kill(); } catch {} reject(new Error('请求超时')); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseTagFromHeaders(headerText) {
  const prefix = `${releases}/tag/`;
  const lines = String(headerText || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*location:\s*(\S+)/i.exec(lines[i]);
    if (!m) continue;
    const raw = m[1].trim();
    const url = raw.startsWith('/MA-CCQ/') ? `https://github.com${raw}` : raw;
    if (url.startsWith(prefix)) {
      const tag = url.slice(prefix.length).split(/[?#]/)[0];
      if (stable.test(tag)) return tag;
    }
  }
  return '';
}

async function latestWithCurl(signal) {
  try {
    const headers = await runCurl(['-s', '-I', '--max-time', '10', '-A', 'DewDock-Updater', `${releases}/latest`], { timeout: 11500, signal });
    const tag = parseTagFromHeaders(headers);
    if (tag) return tag;
  } catch {}
  const jsonText = await runCurl([
    '-s', '-S', '-L', '--max-time', '10',
    '-A', 'DewDock-Updater',
    '-H', 'Accept: application/vnd.github+json',
    `https://api.github.com/repos/${repo}/releases/latest`,
  ], { timeout: 11500, signal });
  const data = JSON.parse(jsonText);
  if (data.draft || data.prerelease || typeof data.tag_name !== 'string' || !stable.test(data.tag_name)) {
    throw new Error('未找到有效的正式版本');
  }
  return data.tag_name;
}

async function fetchTextWithCurlFallback(fetch, url, signal, enableCurlFallback = false) {
  try {
    const res = await fetch(url, { signal, credentials: 'omit', cache: 'no-store', headers: { 'User-Agent': 'DewDock-Updater' } });
    if (!res || !res.ok) throw new Error(`SHA256SUMS unavailable (HTTP ${res ? res.status : 'ERR'})`);
    return await res.text();
  } catch (err) {
    if (!enableCurlFallback || (signal && signal.aborted)) throw err;
    return await runCurl(['-s', '-S', '-L', '--fail', '--max-time', '15', '-A', 'DewDock-Updater', url], { timeout: 17000, signal });
  }
}

async function downloadReleaseInstaller({ fetch, tag, destDir, onProgress, signal, enableCurlFallback = false }) {
  const fileName = buildInstallerAssetName(tag);
  const url = buildInstallerDownloadUrl(tag);
  if (!fileName || !url) throw new Error('Invalid release tag');

  fs.mkdirSync(destDir, { recursive: true });
  cleanupOldInstallers(destDir);
  const destPath = path.join(destDir, fileName);
  const tmpPath = `${destPath}.part`;

  // 强制拉取并解析官方 SHA256SUMS.txt，缺失或找不到对应条目直接中止
  const sumsText = await fetchTextWithCurlFallback(fetch, buildChecksumsUrl(tag), signal, enableCurlFallback);
  const expectedSha = parseSha256Sums(sumsText, fileName);
  if (!expectedSha) {
    throw new Error('SHA256SUMS missing installer entry');
  }

  let usedCurl = false;
  let actualSha = '';
  try {
    const res = await fetch(url, { signal, credentials: 'omit', cache: 'no-store', headers: { 'User-Agent': 'DewDock-Updater' } });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'ERR'}`);

    const total = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : 0) || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(tmpPath);
    let streamErr = null;
    out.on('error', (err) => { streamErr = err; });
    let received = 0;

    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        while (true) {
          if (signal && signal.aborted) throw new Error('Download aborted');
          if (streamErr) throw streamErr;
          const { done, value } = await reader.read();
          if (done) break;
          const buf = Buffer.from(value);
          hash.update(buf);
          await writeChunkWithBackpressure(out, buf, signal);
          received += buf.length;
          if (onProgress) {
            const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
            onProgress({ received, total, percent });
          }
        }
      } else {
        if (signal && signal.aborted) throw new Error('Download aborted');
        const buf = Buffer.from(await res.arrayBuffer());
        if (signal && signal.aborted) throw new Error('Download aborted');
        hash.update(buf);
        await writeChunkWithBackpressure(out, buf, signal);
        received = buf.length;
        if (onProgress) onProgress({ received, total: total || received, percent: 100 });
      }
      if (streamErr) throw streamErr;
      await new Promise((resolve, reject) => {
        out.once('error', reject);
        out.end(() => resolve());
      });
    } catch (err) {
      try { out.destroy(); } catch {}
      try { fs.rmSync(tmpPath, { force: true }); } catch {}
      throw err;
    }
    actualSha = hash.digest('hex');
  } catch (err) {
    if (!enableCurlFallback || (signal && signal.aborted)) throw err;
    usedCurl = true;
    await runCurl(['-s', '-S', '-L', '--fail', '--max-time', '180', '-A', 'DewDock-Updater', '-o', tmpPath, url], { timeout: 185000, signal });
    const fileBuf = fs.readFileSync(tmpPath);
    actualSha = crypto.createHash('sha256').update(fileBuf).digest('hex');
    if (onProgress) onProgress({ received: fileBuf.length, total: fileBuf.length, percent: 100 });
  }

  if (actualSha !== expectedSha) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw new Error('SHA256 checksum mismatch');
  }

  try { fs.rmSync(destPath, { force: true }); } catch {}
  fs.renameSync(tmpPath, destPath);
  return { filePath: destPath, sha256: actualSha, verified: true, usedCurl };
}

async function latest(fetch, signal, curlFallback = null) {
  // GitHub's public latest page also works when a shared IP hits the API rate limit.
  const baseHeaders = { 'User-Agent': 'DewDock-Updater' };
  const options = { signal, credentials: 'omit', cache: 'no-store', headers: baseHeaders };
  const prefix = `${releases}/tag/`;
  let firstErr = null;
  try {
    const page = await fetch(`${releases}/latest`, { ...options, method: 'HEAD' });
    const loc = page && page.headers && typeof page.headers.get === 'function' ? String(page.headers.get('location') || '') : '';
    const candidateUrl = (page && page.url && page.url.startsWith(prefix)) ? page.url : (loc.startsWith(prefix) ? loc : (loc.startsWith('/MA-CCQ/') ? `https://github.com${loc}` : ''));
    if (candidateUrl.startsWith(prefix)) {
      const tag = candidateUrl.slice(prefix.length).split(/[?#]/)[0];
      if (stable.test(tag)) return tag;
    }
    if (page && page.ok && page.url && page.url.startsWith(prefix)) {
      const tag = page.url.slice(prefix.length).split(/[?#]/)[0];
      if (stable.test(tag)) return tag;
    }
    if (page && !page.ok) firstErr = new Error(`GitHub 页面返回 HTTP ${page.status}`);
  } catch (error) {
    if (signal && signal.aborted) throw new Error('请求超时');
    firstErr = error;
  }
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      ...options,
      headers: { ...baseHeaders, Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw new Error(`GitHub API 返回 HTTP ${response.status}`);
    const data = await response.json();
    if (data.draft || data.prerelease || typeof data.tag_name !== 'string' || !stable.test(data.tag_name)) {
      throw new Error('未找到有效的正式版本');
    }
    return data.tag_name;
  } catch (error) {
    if (signal && signal.aborted) throw new Error('请求超时');
    if (typeof curlFallback === 'function') {
      try {
        return await curlFallback(signal);
      } catch {}
    }
    throw error || firstErr || new Error('网络连接失败');
  }
}

function createUpdateChecker({ version, fetch, show, open, enabled, previous, remember, onUpdateFound, download, showUpdateDialog, isPortable, enableCurlFallback = false, curlFallback = null }) {
  let timer, pending, controller, manual, stopped = false;
  const fallbackFn = typeof curlFallback === 'function' ? curlFallback : (enableCurlFallback ? latestWithCurl : null);
  const message = { title: 'DewDock · 检查更新', type: 'info', buttons: ['确定'] };
  async function run() {
    controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let tag;
    try {
      tag = await latest(fetch, controller.signal, fallbackFn);
    } finally {
      clearTimeout(timeout);
    }
    if (stopped || (!manual && !enabled())) return;
    if (!newer(tag, version)) {
      if (onUpdateFound) onUpdateFound('');
      if (manual) await show({ ...message, message: `当前版本 v${version}，暂无更新。` });
      return;
    }
    if (onUpdateFound) onUpdateFound(tag);
    if (!manual && previous() === tag) return;
    const portable = typeof isPortable === 'function' && Boolean(isPortable());
    if (typeof showUpdateDialog === 'function') {
      await showUpdateDialog(tag, { portable, manual });
      return;
    }
    if (typeof download === 'function' && !portable) {
      const result = await show({
        ...message,
        message: `DewDock ${tag} 已发布`,
        detail: `当前版本 v${version}。可直接在应用内下载安装版（强制校验 SHA256），或前往 GitHub 查看更新说明。`,
        buttons: ['立即下载安装', '前往下载页', '稍后提醒', '跳过此版本'],
        cancelId: 2,
        defaultId: 0,
      });
      if (stopped) return;
      if (result.response === 0) {
        remember(tag);
        try { await download(tag); } catch {}
        return;
      }
      if (result.response === 1) await open(`${releases}/tag/${tag}`);
      if (result.response === 1 || result.response === 3) remember(tag);
      return;
    }
    const result = await show({ ...message, message: `DewDock ${tag} 已发布`,
      detail: portable
        ? `当前正在运行便携版 v${version}。请前往 GitHub 下载新版便携程序并替换当前 exe。`
        : `当前版本 v${version}。前往 GitHub 查看更新说明并选择安装版或便携版。`,
      buttons: ['查看并下载', '稍后提醒', '跳过此版本'], cancelId: 1, defaultId: 0 });
    if (stopped) return;
    if (result.response === 0) await open(`${releases}/tag/${tag}`);
    if (result.response === 0 || result.response === 2) remember(tag);
  }
  function check(requested = false) {
    if (stopped || (!requested && !enabled())) return;
    if (pending) {
      manual ||= requested;
      return pending;
    }
    manual = requested;
    pending = run().catch(async (err) => {
      if (!stopped && manual) {
        const reason = err && err.message ? String(err.message).slice(0, 120) : '未知网络错误';
        const res = await show({
          ...message,
          type: 'warning',
          message: '暂时无法检查更新。',
          detail: `原因：${reason}\n请检查网络或代理设置，也可直接前往下载页：\n${releases}/latest`,
          buttons: ['打开下载页', '确定'],
          defaultId: 0,
          cancelId: 1,
        });
        if (res && res.response === 0) await open(`${releases}/latest`);
      }
    }).catch(() => {}).finally(() => { pending = null; });
    return pending;
  }
  function start() {
    timer = setTimeout(() => {
      check();
      timer = setInterval(() => check(), 12 * 60 * 60 * 1000);
    }, 30000);
  }
  function stop() {
    stopped = true;
    clearTimeout(timer);
    clearInterval(timer);
    controller?.abort();
  }
  return { start, stop, check };
}

function formatDateIso(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const RELEASE_CATEGORIES = [
  { key: 'feat', label: '新功能' },
  { key: 'fix', label: '修复' },
  { key: 'perf', label: '性能' },
  { key: 'breaking', label: '破坏性变更' },
  { key: 'notice', label: '升级提示' },
];

function classifySectionHeading(heading) {
  const h = String(heading || '').trim().toLowerCase();
  if (/(破坏|breaking|incompatible|移除|removed|重大变更)/.test(h)) return 'breaking';
  if (/(升级提示|注意|重要|提示|迁移|security|安全|deprecated|弃用|note|notice|migration|upgrade)/.test(h)) return 'notice';
  if (/(性能|优化|perf|performance|improve|improvement|speed)/.test(h)) return 'perf';
  if (/(修复|修正|bug|fix|fixed|bugfix|hotfix|解决)/.test(h)) return 'fix';
  if (/(新功能|新增|添加|feat|feature|added|add|new|亮点|更新)/.test(h)) return 'feat';
  return 'feat';
}

function splitEntryTitleBody(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  // 提取加粗前缀：**标题** 说明 或 **标题**：说明
  const boldMatch = /^\*\*(.+?)\*\*\s*(?:[：:\-—–]\s*)?([\s\S]*)$/.exec(text);
  if (boldMatch) {
    return {
      title: boldMatch[1].trim(),
      body: boldMatch[2].replace(/`([^`]+)`/g, '$1').trim(),
    };
  }
  // 提取 "标题：说明"（限制标题长度避免整句被加粗）
  const colonMatch = /^([^：:\n]{2,26})[：:]\s+([\s\S]+)$/.exec(text);
  if (colonMatch) {
    return {
      title: colonMatch[1].replace(/`([^`]+)`/g, '$1').trim(),
      body: colonMatch[2].replace(/`([^`]+)`/g, '$1').trim(),
    };
  }
  return {
    title: '',
    body: text.replace(/`([^`]+)`/g, '$1').trim(),
  };
}

function parseReleaseNotes(markdown) {
  const src = String(markdown || '').replace(/\r\n/g, '\n');
  const buckets = { feat: [], fix: [], perf: [], breaking: [], notice: [] };
  if (!src.trim()) {
    return {
      groups: [],
      counts: { feat: 0, fix: 0, perf: 0, breaking: 0, notice: 0 },
      totalItems: 0,
    };
  }
  let currentCat = 'feat';
  let skipSection = false;
  for (const rawLine of src.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    // 跳过 SHA256 / 下载说明等非更新内容区块
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (headingMatch) {
      const h = headingMatch[1].trim();
      if (/(下载|安装|校验|sha256|checksum|assets?|附件|full changelog|安装说明|下载文件)/i.test(h)) {
        skipSection = true;
      } else {
        skipSection = false;
        currentCat = classifySectionHeading(h);
      }
      continue;
    }
    if (skipSection) continue;
    if (/^\*\*Full Changelog\*\*/i.test(line)) continue;
    const bulletMatch = /^(?:[-*+]|•|\d+\.)\s+(.+)$/.exec(line);
    if (!bulletMatch) continue;
    const parsed = splitEntryTitleBody(bulletMatch[1]);
    if (!parsed || (!parsed.title && !parsed.body)) continue;
    // 单条内容内的显式标签可覆盖分组（例如 "[修复]" 或 "fix:"）
    let cat = currentCat;
    const joined = `${parsed.title} ${parsed.body}`;
    if (/^(breaking|破坏性变更)/i.test(joined)) cat = 'breaking';
    else if (/^(fix|修复|修正)[:：\s]/i.test(bulletMatch[1])) cat = 'fix';
    else if (/^(perf|性能|优化)[:：\s]/i.test(bulletMatch[1])) cat = 'perf';
    else if (/^(notice|注意|升级提示)[:：\s]/i.test(bulletMatch[1])) cat = 'notice';
    buckets[cat].push(parsed);
  }
  const counts = {};
  const groups = [];
  let totalItems = 0;
  for (const { key, label } of RELEASE_CATEGORIES) {
    const items = buckets[key];
    counts[key] = items.length;
    if (items.length > 0) {
      totalItems += items.length;
      groups.push({ key, label, items });
    }
  }
  return { groups, counts, totalItems };
}

function buildFallbackRelease(tag) {
  const version = String(tag || '').replace(/^v/i, '');
  return {
    tag,
    version,
    publishedAt: '',
    assetSize: 0,
    htmlUrl: `${releases}/tag/${tag}`,
    groups: [],
    counts: { feat: 0, fix: 0, perf: 0, breaking: 0, notice: 0 },
    totalItems: 0,
  };
}

async function fetchReleaseDetails({ fetch, tag, currentVersion, signal, enableCurlFallback = false }) {
  const fallback = [buildFallbackRelease(tag)];
  const apiUrl = `https://api.github.com/repos/${repo}/releases?per_page=10`;
  let jsonText = '';
  try {
    const res = await fetch(apiUrl, {
      signal,
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'User-Agent': 'DewDock-Updater', Accept: 'application/vnd.github+json' },
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'ERR'}`);
    jsonText = await res.text();
  } catch (err) {
    if (!enableCurlFallback || (signal && signal.aborted)) return fallback;
    try {
      jsonText = await runCurl([
        '-s', '-S', '-L', '--fail', '--max-time', '12',
        '-A', 'DewDock-Updater',
        '-H', 'Accept: application/vnd.github+json',
        apiUrl,
      ], { timeout: 14000, signal });
    } catch {
      return fallback;
    }
  }
  try {
    const arr = JSON.parse(jsonText);
    if (!Array.isArray(arr)) return fallback;
    const filtered = arr
      .filter((r) => r && !r.draft && !r.prerelease && typeof r.tag_name === 'string' && stable.test(r.tag_name))
      .filter((r) => r.tag_name === tag || (newer(r.tag_name, currentVersion) && !newer(r.tag_name, tag)));
    if (!filtered.length) return fallback;
    const list = filtered.map((r) => {
      const assetName = buildInstallerAssetName(r.tag_name).toLowerCase();
      const assets = Array.isArray(r.assets) ? r.assets : [];
      const setupAsset = assets.find((a) => a && String(a.name || '').toLowerCase() === assetName);
      const parsed = parseReleaseNotes(r.body || '');
      return {
        tag: r.tag_name,
        version: r.tag_name.replace(/^v/i, ''),
        publishedAt: formatDateIso(r.published_at || r.created_at),
        assetSize: Number(setupAsset && setupAsset.size) || 0,
        htmlUrl: `${releases}/tag/${r.tag_name}`,
        groups: parsed.groups,
        counts: parsed.counts,
        totalItems: parsed.totalItems,
      };
    });
    list.sort((a, b) => (a.tag === tag ? -1 : b.tag === tag ? 1 : (newer(a.tag, b.version) ? -1 : 1)));
    return list;
  } catch {
    return fallback;
  }
}

module.exports = {
  repo,
  RELEASE_CATEGORIES,
  createUpdateChecker,
  newer,
  latest,
  parseTagFromHeaders,
  buildInstallerAssetName,
  buildInstallerDownloadUrl,
  buildChecksumsUrl,
  parseSha256Sums,
  parseReleaseNotes,
  fetchReleaseDetails,
  downloadReleaseInstaller,
};
