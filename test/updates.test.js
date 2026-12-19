const test = require('node:test');
const assert = require('node:assert/strict');
const { newer, createUpdateChecker, repo } = require('../lib/updates');
const url = `https://github.com/${repo}/releases/tag/v1.10.0`;

function fixture(options = {}) {
  const dialogs = [], links = [], calls = [];
  let saved;
  const checker = createUpdateChecker({ version: '1.2.0', enabled: () => true,
    fetch: async endpoint => { calls.push(endpoint); return { ok: true, url }; },
    previous: () => saved, remember: tag => { saved = tag; },
    show: async msg => { dialogs.push(msg); return { response: 0 }; },
    open: async link => links.push(link), ...options });
  return { ...checker, dialogs, links, calls };
}

test('numeric stable versions only', () => {
  for (const tag of ['v1.10.0','v1.2.1','v2.0.0']) assert.ok(newer(tag,'1.2.0'));
  for (const tag of ['v1.2.0','v1.0.5','v2.1.0-beta','v2.0.1/path','v01.3.0']) assert.ok(!newer(tag,'1.2.0'));
});
test('concurrent checks share a request, manual checks bypass the remembered release', async () => {
  const x = fixture();
  await Promise.all([x.check(), x.check(true)]);
  assert.equal(x.calls.length, 1);
  await x.check();
  assert.deepEqual(x.links, [url]);
  await x.check(true);
  assert.deepEqual(x.links, [url, url]);
});
test('full screen or automatic checks disabled', async () => {
  const x = fixture({ enabled: () => false });
  await x.check();
  assert.equal(x.calls.length, 0);
  await x.check(true);
  assert.equal(x.dialogs.length, 1);
});
test('offline error silently ignored except on manual checks', async () => {
  const x = fixture({ fetch: async () => { throw Error('offline'); } });
  await x.check();
  assert.equal(x.dialogs.length, 0);
  await x.check(true);
  assert.equal(x.dialogs[0].type,'warning');
});
test('fallback ignores external URLs and uses only verified stable tags', async () => {
  for (const data of [{draft:true}, {prerelease:true}, {tag_name:'v2.0.0/redirect'}, {}]) {
    const x = fixture({ fetch: async () => ({ ok: true, url: 'https://example.org',
      json: async () => ({ tag_name: 'v1.10.0', html_url: 'https://example.org', ...data }) }) });
    await x.check();
    assert.deepEqual(x.links, Object.keys(data).length ? [] : [url]);
  }
});
test('skip is remembered, later is not', async () => {
  for (const response of [1, 2]) {
    let count = 0;
    const x = fixture({ show: async () => { count++; return { response }; } });
    await x.check();
    await x.check();
    assert.equal(count, response === 1 ? 2 : 1);
    assert.equal(x.links.length, 0);
  }
});
test('no automatic dialog when already current, user gets manual feedback', async () => {
  const x = fixture({ version: '1.10.0' });
  await x.check();
  assert.equal(x.dialogs.length, 0);
  await x.check(true);
  assert.match(x.dialogs[0].message, /暂无更新/);
});
test('shutdown suppresses pending dialogs', async () => {
  const x = fixture();
  const p = x.check(true);
  x.stop();
  await p;
  assert.equal(x.dialogs.length, 0);
});

test('downloadReleaseInstaller streams installer, reports progress, and verifies SHA256', async () => {
  const crypto = require('node:crypto');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const {
    buildInstallerAssetName,
    buildInstallerDownloadUrl,
    parseSha256Sums,
    downloadReleaseInstaller,
  } = require('../lib/updates');

  assert.equal(buildInstallerAssetName('v1.5.0'), 'Glass-Dock-1.5.0-x64-setup.exe');
  assert.match(buildInstallerDownloadUrl('v1.5.0'), /\/v1\.5\.0\/Glass-Dock-1\.5\.0-x64-setup\.exe$/);

  const payload = Buffer.from('mock-installer-binary-content');
  const digest = crypto.createHash('sha256').update(payload).digest('hex');
  const sumText = `${digest}  Glass-Dock-1.5.0-x64-setup.exe\n`;
  assert.equal(parseSha256Sums(sumText, 'Glass-Dock-1.5.0-x64-setup.exe'), digest);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-upd-'));
  try {
    const progressEvents = [];
    const mockFetch = async (url) => {
      if (url.endsWith('SHA256SUMS.txt')) return { ok: true, text: async () => sumText };
      return {
        ok: true,
        headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(payload.length) : null) },
        arrayBuffer: async () => payload,
      };
    };
    const res = await downloadReleaseInstaller({
      fetch: mockFetch,
      tag: 'v1.5.0',
      destDir: tmpDir,
      onProgress: (p) => progressEvents.push(p),
    });
    assert.equal(res.verified, true);
    assert.equal(res.sha256, digest);
    assert.equal(fs.readFileSync(res.filePath).toString(), payload.toString());
    assert.ok(progressEvents.some((p) => p.percent === 100));

    const badFetch = async (url) => {
      if (url.endsWith('SHA256SUMS.txt')) return { ok: true, text: async () => `${'a'.repeat(64)}  Glass-Dock-1.5.0-x64-setup.exe` };
      return { ok: true, headers: { get: () => null }, arrayBuffer: async () => payload };
    };
    await assert.rejects(
      () => downloadReleaseInstaller({ fetch: badFetch, tag: 'v1.5.0', destDir: tmpDir }),
      /SHA256 checksum mismatch/
    );

    // SHA256SUMS 缺失时必须直接中止，不允许未校验放行
    const missingSumFetch = async (url) => {
      if (url.endsWith('SHA256SUMS.txt')) return { ok: false, status: 404, text: async () => '' };
      return { ok: true, headers: { get: () => null }, arrayBuffer: async () => payload };
    };
    await assert.rejects(
      () => downloadReleaseInstaller({ fetch: missingSumFetch, tag: 'v1.5.0', destDir: tmpDir }),
      /SHA256SUMS unavailable/
    );

    // 取消下载时中止并清理旧包/临时文件
    const staleFile = path.join(tmpDir, 'Glass-Dock-1.2.0-x64-setup.exe');
    fs.writeFileSync(staleFile, 'old');
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => downloadReleaseInstaller({ fetch: mockFetch, tag: 'v1.5.0', destDir: tmpDir, signal: ac.signal }),
      /aborted/i
    );
    assert.equal(fs.existsSync(staleFile), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseTagFromHeaders extracts stable tag from Location header and latest uses curlFallback', async () => {
  const { parseTagFromHeaders, latest } = require('../lib/updates');
  const hdr = 'HTTP/1.1 302 Found\r\nLocation: https://github.com/MA-CCQ/glass-dock/releases/tag/v1.6.1\r\n\r\n';
  assert.equal(parseTagFromHeaders(hdr), 'v1.6.1');
  assert.equal(parseTagFromHeaders('Location: https://evil.example/releases/tag/v9.9.9\r\n'), '');

  const failFetch = async () => { throw new Error('network down'); };
  const tag = await latest(failFetch, new AbortController().signal, async () => 'v1.6.1');
  assert.equal(tag, 'v1.6.1');
});
