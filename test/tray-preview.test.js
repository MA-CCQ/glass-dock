'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// Fake the shell and timers: preview tests must not move the real Windows taskbar.
function shellFixture() {
  const state = { now: 0, modes: [], timers: new Map(), overflow: false };
  const shell = {
    FindWindowW(cls) { return cls === 'Shell_TrayWnd' ? 1 : state.overflow ? 2 : null; },
    FindWindowExW() { return null; }, IsWindowVisible() { return true; },
    GetForegroundWindow() { return null; }, ShowWindow(_, cmd) { state.visible = cmd !== 0; },
    SHAppBarMessage(msg, data) {
      if (msg === 4) return 2;
      if (msg === 10) state.modes.push(data.lParam);
      return 1;
    },
  };
  const context = vm.createContext({ require, module: {}, shell, Date: { now: () => state.now },
    setTimeout() {}, clearTimeout() {}, clearInterval: id => state.timers.delete(id),
    setInterval(fn, ms) { state.timers.set(ms, fn); return ms; },
  });
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'win32-shell.js'), 'utf8');
  vm.runInContext(source + '\napi = shell; koffi = { address: h => h };', context);
  state.api = context.module.exports;
  state.tick = now => { state.now = now; state.timers.get(300)?.(); };
  return state;
}

test('temporary system tray restores the watchdog, preserves the original shell mode and bounds preview time', () => {
  const s = shellFixture();
  s.api.setNativeTaskbarHidden(true);
  s.api.previewSystemTray();
  assert.deepEqual([...s.timers.keys()], [300]);
  assert.equal(s.visible, true);
  s.tick(9999);
  s.overflow = true;
  s.tick(12000);
  assert.equal(s.visible, true);
  s.tick(60100);
  assert.equal(s.visible, false);
  assert.deepEqual([...s.timers.keys()], [45]);
  s.api.setNativeTaskbarHidden(false);
  assert.deepEqual(s.modes, [1, 0, 1, 2]);
  assert.equal(s.timers.size, 0);
});

test('changing to a visible taskbar during preview prevents stale timer from hiding it', () => {
  const s = shellFixture();
  s.api.setNativeTaskbarHidden(true);
  s.api.previewSystemTray();
  s.api.setNativeTaskbarHidden(false);
  s.tick(12000);
  assert.equal(s.visible, true);
  assert.equal(s.timers.size, 0);
  assert.deepEqual(s.modes, [1, 0, 2]);
});

test('preview only hands off the Dock for a real takeover and releases it on cancellation', () => {
  const s = shellFixture();
  const handoff = () => {
    assert.equal(s.api.isTrayPreviewActive(), true);
    assert.equal(s.visible, false);
  };
  s.api.previewSystemTray(() => assert.fail('existing taskbar should be left alone'));
  assert.equal(s.api.isTrayPreviewActive(), false);
  s.api.setNativeTaskbarHidden(true);
  s.api.previewSystemTray(handoff);
  s.tick(9999);
  assert.equal(s.api.isTrayPreviewActive(), true);
  s.tick(10200);
  assert.equal(s.api.isTrayPreviewActive(), false);
  assert.equal(s.visible, false);
  s.api.previewSystemTray(handoff);
  s.api.setNativeTaskbarHidden(false);
  assert.equal(s.api.isTrayPreviewActive(), false);
});
