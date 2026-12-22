'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  NOTIFY_APP_PRESETS,
  normalizeExeName,
  sanitizeNotifyApps,
  sanitizeNotifyCustomApps,
  getActiveNotifyTargets,
  matchNotifyTarget,
  isWechatIdentifier,
  parseWechatUnreadFromText,
  detectWechatNotification,
} = require('../lib/wechat-notify');

test('isWechatIdentifier recognizes Weixin/WeChat/微信', () => {
  assert.equal(isWechatIdentifier('weixin'), true);
  assert.equal(isWechatIdentifier('WeChat.exe'), true);
  assert.equal(isWechatIdentifier('微信'), true);
  assert.equal(isWechatIdentifier('chrome'), false);
});

test('parseWechatUnreadFromText extracts unread counts from window titles and tray tooltips', () => {
  assert.equal(parseWechatUnreadFromText('微信 (3)'), 3);
  assert.equal(parseWechatUnreadFromText('WeChat [12]'), 12);
  assert.equal(parseWechatUnreadFromText('微信 - 5条新消息'), 5);
  assert.equal(parseWechatUnreadFromText('微信（有新消息）'), 1);
  assert.equal(parseWechatUnreadFromText('微信'), 0);
});

test('detectWechatNotification triggers bounce on new unread and clears when WeChat is active', () => {
  const first = detectWechatNotification({
    windows: [{ exeKey: 'weixin', name: '微信', title: '微信 (2)', active: false, minimized: false }],
    prevCount: 0,
    prevUnread: false,
  });
  assert.deepEqual(first, { unread: true, count: 2, shouldBounce: true, changed: true, trayHint: '', readToastLatestId: 0 });

  const same = detectWechatNotification({
    windows: [{ exeKey: 'weixin', name: '微信', title: '微信 (2)', active: false, minimized: false }],
    prevCount: 2,
    prevUnread: true,
  });
  assert.equal(same.shouldBounce, false);
  assert.equal(same.changed, false);

  const cleared = detectWechatNotification({
    windows: [{ exeKey: 'weixin', name: '微信', title: '微信 (2)', active: true, minimized: false }],
    prevCount: 2,
    prevUnread: true,
  });
  assert.deepEqual(cleared, { unread: false, count: 0, shouldBounce: false, changed: true, trayHint: '', readToastLatestId: 0 });
});

test('detectWechatNotification detects Weixin 4.x background messages via Windows Toast notifications', () => {
  const res = detectWechatNotification({
    windows: [],
    trayItems: [],
    toastCount: 3,
    toastLatestId: 105,
    prevToastLatestId: 100,
    readToastLatestId: 100,
  });
  assert.equal(res.unread, true);
  assert.equal(res.count, 3);
  assert.equal(res.shouldBounce, true);

  // Opening WeChat marks the latest toast as read so stale notifications do not re-trigger.
  const cleared = detectWechatNotification({
    windows: [{ exeKey: 'weixin', name: '微信', title: '微信', active: true, minimized: false }],
    toastCount: 3,
    toastLatestId: 105,
    prevCount: 3,
    prevUnread: true,
    readToastLatestId: 100,
  });
  assert.equal(cleared.unread, false);
  assert.equal(cleared.readToastLatestId, 105);

  const afterClose = detectWechatNotification({
    windows: [],
    toastCount: 3,
    toastLatestId: 105,
    prevToastLatestId: 105,
    readToastLatestId: 105,
  });
  assert.equal(afterClose.unread, false);
});

test('main.js showWxIsland references defined topbarLight and never undefined backdrop vars', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  assert.equal(src.includes('lastDockBackdropLight'), false);
  assert.match(src, /wx-island-backdrop',\s*resolveThemeLight\(topbarLight\)/);
});

test('detectWechatNotification tracks flash pulses independently from toast IDs', () => {
  const p1 = detectWechatNotification({
    windows: [],
    pulseCount: 1,
    hasNewPulse: true,
    prevCount: 0,
    prevUnread: false,
    readToastLatestId: 100,
  });
  assert.equal(p1.unread, true);
  assert.equal(p1.count, 1);
  assert.equal(p1.shouldBounce, true);
  assert.equal(p1.readToastLatestId, 100);

  // Subsequent toast with a small ID (105 > 100) still works after flash pulses.
  const t1 = detectWechatNotification({
    windows: [],
    pulseCount: 1,
    toastCount: 2,
    toastLatestId: 105,
    prevToastLatestId: 100,
    readToastLatestId: p1.readToastLatestId,
    prevCount: 1,
    prevUnread: true,
  });
  assert.equal(t1.unread, true);
  assert.equal(t1.count, 2);
  assert.equal(t1.shouldBounce, true);
});

test('configurable notify app presets and custom apps sanitize and match without collisions', () => {
  assert.ok(NOTIFY_APP_PRESETS.some((p) => p.id === 'wechat'));
  assert.ok(NOTIFY_APP_PRESETS.some((p) => p.id === 'qq'));
  assert.ok(NOTIFY_APP_PRESETS.some((p) => p.id === 'feishu'));

  assert.deepEqual(sanitizeNotifyApps(undefined), ['wechat']);
  assert.deepEqual(sanitizeNotifyApps(['qq', 'unknown', 'QQ', 'wechat']), ['qq', 'wechat']);
  assert.deepEqual(sanitizeNotifyApps([]), []);

  assert.equal(normalizeExeName('C:\\Apps\\Yuanbao'), 'Yuanbao.exe');
  assert.equal(normalizeExeName('bad;cmd.exe'), '');
  assert.deepEqual(
    sanitizeNotifyCustomApps([
      { exe: 'Yuanbao', name: '腾讯元宝' },
      { exe: 'yuanbao.exe', name: '重复项' },
      { exe: 'invalid|name.exe', name: '无效' },
    ]),
    [{ exe: 'Yuanbao.exe', name: '腾讯元宝' }]
  );

  const targets = getActiveNotifyTargets({
    notifyApps: ['wechat', 'wecom', 'qq'],
    notifyCustomApps: [{ exe: 'Yuanbao.exe', name: '元宝' }],
  });
  assert.equal(matchNotifyTarget(targets, { exeKey: 'wxwork', name: '企业微信' })?.id, 'wecom');
  assert.equal(matchNotifyTarget(targets, { exeKey: 'weixin', name: '微信' })?.id, 'wechat');
  assert.equal(matchNotifyTarget(targets, { name: 'QQ' })?.id, 'qq');
  assert.equal(matchNotifyTarget(targets, { name: 'MomoQQTool' }), null);
  assert.equal(matchNotifyTarget(targets, { exeKey: 'yuanbao', name: '元宝' })?.id, 'custom:yuanbao');

  // Target-scoped detection clears only the activated app and ignores unrelated apps
  const qqTarget = targets.find((t) => t.id === 'qq');
  const qqRes = detectWechatNotification({
    windows: [{ exeKey: 'qq', name: 'QQ', title: 'QQ (4)', active: false, minimized: false }],
    target: qqTarget,
    prevUnread: false,
    prevCount: 0,
  });
  assert.equal(qqRes.unread, true);
  assert.equal(qqRes.count, 4);
  assert.equal(qqRes.shouldBounce, true);

  const qqIgnoredWx = detectWechatNotification({
    windows: [{ exeKey: 'weixin', name: '微信', title: '微信 (5)', active: true, minimized: false }],
    target: qqTarget,
    prevUnread: true,
    prevCount: 4,
  });
  assert.equal(qqIgnoredWx.unread, false);
  assert.equal(qqIgnoredWx.count, 0);
});

test('sanitizeImportedConfig preserves valid notifyApps and notifyCustomApps', () => {
  const { sanitizeImportedConfig } = require('../lib/settings-schema');
  const out = sanitizeImportedConfig(
    {
      notifyApps: ['wechat', 'telegram', 'not-real'],
      notifyCustomApps: [{ exe: 'MyChat', name: 'MyChat' }, { exe: 'bad;exe', name: 'bad' }],
    },
    { notifyApps: ['wechat'], notifyCustomApps: [] }
  );
  assert.deepEqual(out.notifyApps, ['wechat', 'telegram']);
  assert.deepEqual(out.notifyCustomApps, [{ exe: 'MyChat.exe', name: 'MyChat' }]);
});
