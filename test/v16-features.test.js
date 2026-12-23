'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { toPinyin, toInitials, matchesPinyin } = require('../lib/pinyin');
const { evaluateMathExpression, convertUnits, searchItems } = require('../lib/search-engine');
const { createClipboardHistory } = require('../lib/clipboard-history');
const { computeWindowLayoutBounds } = require('../lib/window-layout');
const { parseLrc, findActiveLyric } = require('../lib/media-metadata');
const { getAppearanceConfig, sanitizeControlTiles } = require('../lib/settings-schema');
const { parseControlState } = require('../lib/control-center');
const { isProtectedProcessName } = require('../lib/system-details');

test('pinyin full and initial matching works for Chinese app names', () => {
  assert.equal(toPinyin('微信'), 'weixin');
  assert.equal(toInitials('微信'), 'wx');
  assert.ok(matchesPinyin('微信', 'wx') > 600);
  assert.ok(matchesPinyin('微信', 'weixin') > 700);
  assert.ok(matchesPinyin('网易云音乐', 'wyy') > 500);
});

test('safe offline math evaluator handles arithmetic and rejects code', () => {
  assert.equal(evaluateMathExpression('1+2*3').formatted, '7');
  assert.equal(evaluateMathExpression('=(100+25)/5').formatted, '25');
  assert.equal(evaluateMathExpression('2^10').formatted, '1024');
  assert.equal(evaluateMathExpression('process.exit()'), null);
  assert.equal(evaluateMathExpression('1/0'), null);
});

test('offline unit converter handles length, data, temp, and currency', () => {
  assert.equal(convertUnits('5km to m').formatted, '5000');
  assert.equal(convertUnits('2gb to mb').formatted, '2048');
  assert.equal(convertUnits('32f to c').formatted, '0');
  assert.ok(Number(convertUnits('100usd to cny').formatted) > 600);
});

test('searchItems supports command mode, clipboard history, and pinyin', () => {
  const cb = createClipboardHistory({ maxItems: 5 });
  cb.add('hello world secret-free');
  const calcHits = searchItems({ query: '15*24' });
  assert.equal(calcHits[0].type, 'copy');
  assert.equal(calcHits[0].copyText, '360');

  const cmdHits = searchItems({ query: '> 左半', clipboard: cb.list() });
  assert.ok(cmdHits.some((it) => it.actionId === 'layout:left'));

  const cbHits = searchItems({ query: 'cb', clipboard: cb.list() });
  assert.ok(cbHits.some((it) => it.copyText === 'hello world secret-free'));

  const pyHits = searchItems({ query: 'wx', pins: [{ name: '微信', path: 'C:\\WeChat.exe', kind: 'app' }] });
  assert.equal(pyHits[0].title, '微信');
});

test('window layout computes non-overlapping halves and quadrants', () => {
  const area = { x: 0, y: 40, width: 1920, height: 1040 };
  const left = computeWindowLayoutBounds(area, 'left', 8);
  const right = computeWindowLayoutBounds(area, 'right', 8);
  assert.ok(left.x + left.width <= right.x);
  const q1 = computeWindowLayoutBounds(area, 'q1', 8);
  const q4 = computeWindowLayoutBounds(area, 'q4', 8);
  assert.ok(q1.x + q1.width <= q4.x);
  assert.ok(q1.y + q1.height <= q4.y);
});

test('parseLrc and findActiveLyric resolve current and next lines', () => {
  const lines = parseLrc('[00:05.00]第一句\n[00:12.50]第二句\n[00:20.00]第三句');
  assert.equal(lines.length, 3);
  assert.deepEqual(findActiveLyric(lines, 6), { current: '第一句', next: '第二句' });
  assert.deepEqual(findActiveLyric(lines, 21), { current: '第三句', next: '' });
});

test('settings schema provides design tokens, topbar density, and control tiles', () => {
  const app = getAppearanceConfig({ accentColor: 'purple', glassStrength: 'vivid', topbarDensity: 'compact' });
  assert.equal(app.topbarDensity, 'compact');
  assert.equal(app.glassTokens.blur, 36);
  assert.equal(app.accentRgb, '167, 139, 250');

  const tiles = sanitizeControlTiles([{ id: 'bt', visible: false }, { id: 'bad', visible: true }]);
  assert.equal(tiles.length, 4);
  assert.equal(tiles[0].id, 'bt');
  assert.equal(tiles[0].visible, false);
});

test('parseControlState preserves multi-monitor brightness list and protected process filter works', () => {
  const st = parseControlState({
    hasBrightness: true,
    brightness: 70,
    monitors: [
      { instanceName: 'm1', name: 'Built-in', brightness: 70 },
      { instanceName: 'm2', name: 'Display 2', brightness: 45 },
    ],
  });
  assert.equal(st.monitors.length, 2);
  assert.equal(st.monitors[1].brightness, 45);
  assert.equal(isProtectedProcessName('explorer.exe'), true);
  assert.equal(isProtectedProcessName('notepad.exe'), false);
});

test('settings schema validates themeMode and search exposes light/dark/auto commands', () => {
  assert.equal(getAppearanceConfig({}).themeMode, 'auto');
  assert.equal(getAppearanceConfig({ themeMode: 'light' }).themeMode, 'light');
  assert.equal(getAppearanceConfig({ themeMode: 'dark' }).themeMode, 'dark');
  assert.equal(getAppearanceConfig({ themeMode: 'invalid' }).themeMode, 'auto');

  const darkHits = searchItems({ query: '> 夜间' });
  assert.ok(darkHits.some((it) => it.actionId === 'theme:dark'));
  const lightHits = searchItems({ query: '> 白天' });
  assert.ok(lightHits.some((it) => it.actionId === 'theme:light'));
});

test('clipboard history preserves whitespace, skips blank-only strings, and supports remove()', () => {
  const cb = createClipboardHistory({ maxItems: 5 });
  assert.equal(cb.add('   \n\t  '), false);
  assert.equal(cb.add('  keep indent  '), true);
  assert.equal(cb.list()[0].text, '  keep indent  ');
  const id = cb.list()[0].id;
  assert.equal(cb.remove(id), true);
  assert.equal(cb.size(), 0);
});

test('parseBluetoothDevices preserves hardware identities while merging same-device entries', () => {
  const { parseBluetoothDevices } = require('../lib/control-center');
  const list = parseBluetoothDevices([
    { name: 'MX Master 3', containerId: 'same-device', instanceId: 'BTHENUM\\DEV_111', connected: true, battery: 80 },
    { name: 'MX Master 3', containerId: 'same-device', instanceId: 'BTHLE\\DEV_222', connected: false, battery: null },
  ]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].instanceIds, ['BTHENUM\\DEV_111', 'BTHLE\\DEV_222']);
  assert.equal(list[0].connected, true);
});

test('main.js fixes mediaEstimate crash, clearClipboard guard, and removes redundant clearCache timer', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.equal(src.includes('mediaEstimate'), false);
  assert.match(src, /ipcMain\.handle\('sysinfo-seek-media'/);
  assert.equal(src.includes('clearCache()'), false);
  assert.match(src, /case 'clearClipboard':[\s\S]{0,220}clipboard\.readText\(\)/);
});

test('main.js opens folders via unelevated desktop ShellExecute instead of spawning explorer.exe', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.match(src, /function openFolderViaDesktopShell\(/);
  assert.match(src, /isDirectoryPath\(targetPath\)/);
  assert.match(src, /FindWindowSW\(\[ref\]0, \[ref\]0, 8, \[ref\]\$hwnd, 1\)/);
  assert.match(src, /openFolderViaDesktopShell\(folderTarget, onErr\)/);
});
