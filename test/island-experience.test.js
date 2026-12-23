'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createIslandQueue, islandPolicyOptions } = require('../lib/island-notifications');
test('office scene enforces burst merge and presentation privacy cannot be disabled by base preferences', () => {
  assert.equal(islandPolicyOptions({ notifyMergeWindowMs: 0 }, 'merge').mergeWindowMs, 2000);
  assert.equal(islandPolicyOptions({ notifyMergeWindowMs: 5000 }, 'merge').mergeWindowMs, 5000);
  assert.equal(islandPolicyOptions({ notifyPrivacy: false }, 'privacy').privacy, true);
  assert.equal(islandPolicyOptions({ notifyMergeWindowMs: 0 }, 'normal').mergeWindowMs, 0);
});
const { getAppearanceConfig, sanitizeTopbarModules } = require('../lib/settings-schema');

test('burst reminders merge by application and privacy removes title and body before display', () => {
  const queue = createIslandQueue();
  queue.enqueue({ appId: 'a', appName: '聊天', title: '秘密标题', body: '正文1' });
  queue.enqueue({ appId: 'a', appName: '聊天', title: '秘密标题', body: '正文2' });
  const card = queue.next(true);
  assert.equal(card.title, '聊天');
  assert.equal(card.body, '有新消息，点击查看');
  assert.equal(card.merged, 2);
  assert.equal(queue.size, 0);
});
test('visible card locks activation target and ignores stale dismiss events', () => {
  const queue = createIslandQueue();
  queue.enqueue({ appId: 'a' });
  const first = queue.next();
  queue.enqueue({ appId: 'b' });
  assert.equal(queue.next(), null);
  assert.equal(queue.current().appId, 'a');
  assert.equal(queue.finish(first.token + 1), false);
  assert.equal(queue.finish(first.token), true);
  assert.equal(queue.next().appId, 'b');
  assert.equal(queue.finish(first.token), false);
});
test('queue stays bounded and clear prevents stale delivery after focus/fullscreen', () => {
  const queue = createIslandQueue(2);
  for (const appId of ['a', 'b', 'c']) queue.enqueue({ appId });
  assert.equal(queue.size, 2);
  assert.equal(queue.next().appId, 'b');
  queue.clear();
  assert.equal(queue.current(), null);
  assert.equal(queue.next(), null);
});
test('module preferences reject duplicates and unknown ids, preserve order and retain an entry point', () => {
  const result = sanitizeTopbarModules([{ id: 'volume', visible: false }, { id: 'volume' }, { id: 'bad' }]);
  assert.equal(result[0].id, 'volume');
  assert.equal(result[0].visible, false);
  assert.equal(new Set(result.map((item) => item.id)).size, result.length);
  const hidden = sanitizeTopbarModules(result.map((item) => ({ ...item, visible: false })));
  assert.equal(hidden.find((item) => item.id === 'clock').visible, true);
  assert.equal(getAppearanceConfig({ notifyMergeWindowMs: 999999 }).notifyMergeWindowMs, 5000);
  assert.equal(getAppearanceConfig({ topbarAutoCollapse: 'yes' }).topbarAutoCollapse, false);
});
