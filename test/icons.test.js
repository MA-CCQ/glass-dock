'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');
const { createIcons, iconPath } = require('../lib/icons');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-icons-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = name => { const p = path.join(dir, name); fs.writeFileSync(p, name); return p; };
  const calls = [];
  const opts = {
    dir, onReady() {}, shell: {},
    app: { getFileIcon: async () => ({ toDataURL: () => 'fallback' }) },
    nativeImage: { createFromPath: p => ({ isEmpty: () => false, resize: () => ({ toDataURL: () => fs.readFileSync(p, 'utf8') }) }) },
    run(src, dst) {
      calls.push(src);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, 'image:' + src);
      return true;
    },
  };
  return { dir, calls, file, opts };
}

test('cold and warm caches keep non-Latin names, spaces and same basenames distinct', async t => {
  const { dir, file, calls, opts } = fixture(t);
  const files = ['微信.exe', '飞书.exe', 'Glass Dock.exe', 'Glass_Dock.exe'].map(file);
  assert.notEqual(iconPath(dir, 'a/one.exe'), iconPath(dir, 'b/one.exe'));
  const cold = createIcons(opts);
  await Promise.all(files.map(p => cold.iconForExe(p)));
  await tick();
  const warm = createIcons(opts);
  for (const p of files) assert.equal(await warm.iconForExe(p), 'image:' + p);
  assert.equal(calls.length, files.length);
});

test('one extraction updates both shortcut and running app, even with late fallback', async t => {
  const { file, calls, opts } = fixture(t);
  const target = file('example.exe'), link = file('捷径.lnk');
  opts.shell.readShortcutLink = () => ({ target });
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  opts.app.getFileIcon = () => slow;
  const icons = createIcons(opts);
  const results = [icons.iconFor({ path: link }), icons.iconForExe(target)];
  await tick();
  release({ toDataURL: () => 'late' });
  assert.deepEqual(await Promise.all(results), ['image:' + target, 'image:' + target]);
  assert.deepEqual(calls, [target]);
  assert.equal(await icons.iconFor({ path: link }), 'image:' + target);
});

test('failed extractions keep a fallback, run at most two jobs and do not loop', async t => {
  const { file, opts } = fixture(t);
  let jobs = 0, peak = 0, count = 0;
  opts.run = async () => { peak = Math.max(peak, ++jobs); count++; await tick(); jobs--; throw Error('blocked'); };
  const icons = createIcons(opts);
  const files = ['a.exe','b.exe','c.exe','d.exe'].map(file);
  for (const p of files) assert.equal(await icons.iconForExe(p), 'fallback');
  await tick(); await tick(); await tick();
  for (const p of files) await icons.iconFor({ path: p, mtime: 2 });
  assert.equal(count, 4);
  assert.equal(peak, 2);
});

test('old manual PNG remains readable and folders never request a shell icon', async t => {
  const { opts, file, calls } = fixture(t);
  file('手动.png');
  const icons = createIcons(opts);
  assert.equal(await icons.iconForExe(file('Manual.exe'), '手动'), '手动.png');
  assert.equal(await icons.iconFor({ path: 'test', kind: 'folder' }), '');
  assert.equal(calls.length, 0);
});
