'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isWechatIdentifier, parseWechatUnreadFromText, detectWechatNotification } = require('../lib/wechat-notify');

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
  assert.deepEqual(first, { unread: true, count: 2, shouldBounce: true, changed: true, trayHint: '' });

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
  assert.deepEqual(cleared, { unread: false, count: 0, shouldBounce: false, changed: true, trayHint: '' });
});
