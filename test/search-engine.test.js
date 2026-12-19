'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreMatch, searchItems } = require('../lib/search-engine');

test('scoreMatch ranks exact > prefix > substring > fuzzy subsequence > no match', () => {
  const exact = scoreMatch('Chrome', 'chrome');
  const prefix = scoreMatch('Chrome Canary', 'chrome');
  const substr = scoreMatch('Google Chrome', 'chrome');
  const fuzzy = scoreMatch('Google Chrome', 'gch');
  const miss = scoreMatch('Notepad', 'xyz');
  assert.ok(exact > prefix);
  assert.ok(prefix > substr);
  assert.ok(substr > fuzzy);
  assert.ok(fuzzy > 0);
  assert.equal(miss, 0);
});

test('searchItems ranks running windows, pins, desktop, startMenu, and actions without duplicates', () => {
  const results = searchItems({
    query: 'chr',
    windows: [{ id: '1', title: 'GitHub - Chrome', name: 'Chrome', exeKey: 'chrome' }],
    pins: [{ name: 'Chrome', path: 'C:\\chrome.lnk', kind: 'app' }],
    desk: [{ name: 'changelog.txt', path: 'C:\\Desktop\\changelog.txt', kind: 'file' }],
    startMenu: [
      { name: 'Chrome', path: 'C:\\StartMenu\\Chrome.lnk', kind: 'app' }, // duplicate name with pin
      { name: 'Chromium', path: 'C:\\StartMenu\\Chromium.lnk', kind: 'app' },
    ],
  });
  assert.ok(results.length >= 3);
  // Running window gets highest boost
  assert.equal(results[0].type, 'window');
  // Duplicate Start Menu "Chrome" is skipped because pin "Chrome" exists
  const chromePaths = results.filter((r) => r.type === 'path' && r.title === 'Chrome');
  assert.equal(chromePaths.length, 1);
  assert.ok(results.some((r) => r.title === 'Chromium'));
});

test('searchItems returns quick access suggestions when query is empty', () => {
  const res = searchItems({
    query: '',
    windows: [{ id: '9', title: '开发', name: '资源管理器' }],
    pins: [{ name: '微信', path: 'C:\\weixin.lnk', kind: 'app' }],
  });
  assert.ok(res.length > 0);
  assert.equal(res[0].type, 'window');
});

test('searchItems deduplicates Start Menu apps by name and filters uninstall shortcuts unless explicitly queried', () => {
  const startMenu = [
    { name: '腾讯会议', fileName: '腾讯会议.lnk', path: 'C:\\Users\\Demo\\Start Menu\\腾讯会议.lnk', kind: 'app' },
    { name: '腾讯会议', fileName: '腾讯会议.lnk', path: 'C:\\ProgramData\\Start Menu\\腾讯会议.lnk', kind: 'app' },
    { name: '卸载 腾讯会议', fileName: '卸载 腾讯会议.lnk', path: 'C:\\ProgramData\\Start Menu\\卸载 腾讯会议.lnk', kind: 'app' },
  ];
  const normal = searchItems({ query: '腾讯', startMenu });
  assert.deepEqual(normal.map((r) => r.title), ['腾讯会议']);

  const uninstall = searchItems({ query: '卸载 腾讯', startMenu });
  assert.ok(uninstall.some((r) => r.title === '卸载 腾讯会议'));
});
