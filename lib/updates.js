'use strict';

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

async function latest(fetch, signal) {
  // GitHub's public latest page also works when a shared IP hits the API rate limit.
  const options = { signal, credentials: 'omit', cache: 'no-store' };
  try {
    const page = await fetch(`${releases}/latest`, { ...options, method: 'HEAD' });
    const prefix = `${releases}/tag/`;
    if (page.ok && page.url.startsWith(prefix)) {
      const tag = page.url.slice(prefix.length);
      if (stable.test(tag)) return tag;
    }
  } catch (error) {
    if (signal.aborted) throw error;
  }
  const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, options);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  if (data.draft || data.prerelease || typeof data.tag_name !== 'string' || !stable.test(data.tag_name)) {
    throw new Error('Invalid stable release');
  }
  return data.tag_name;
}

function createUpdateChecker({ version, fetch, show, open, enabled, previous, remember }) {
  let timer, pending, controller, manual, stopped = false;
  const message = { title: 'Glass Dock · 检查更新', type: 'info', buttons: ['确定'] };
  async function run() {
    controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let tag;
    try {
      tag = await latest(fetch, controller.signal);
    } finally {
      clearTimeout(timeout);
    }
    if (stopped || (!manual && !enabled())) return;
    if (!newer(tag, version)) {
      if (manual) await show({ ...message, message: `当前版本 v${version}，暂无更新。` });
      return;
    }
    if (!manual && previous() === tag) return;
    const result = await show({ ...message, message: `Glass Dock ${tag} 已发布`,
      detail: `当前版本 v${version}。前往 GitHub 查看更新说明并选择安装版或便携版。`,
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
    pending = run().catch(async () => {
      if (!stopped && manual) await show({ ...message, type: 'warning', message: '暂时无法检查更新或打开下载页。',
        detail: `请检查网络或稍后重试。\n${releases}/latest` });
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

module.exports = { repo, createUpdateChecker, newer, latest };
