'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getDisplaysList,
  resolveTargetDisplay,
  checkFullscreenAcrossDisplays,
  dipRectToPhysicalOnDisplay,
} = require('../lib/display-manager');

function makeScreen() {
  const primary = {
    id: 101,
    label: 'DELL U2723QE',
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1400 },
    scaleFactor: 1.5,
  };
  const secondary = {
    id: 202,
    label: 'Built-in',
    bounds: { x: 2560, y: 0, width: 1920, height: 1080 },
    workArea: { x: 2560, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
  };
  return {
    primary,
    secondary,
    getPrimaryDisplay: () => primary,
    getAllDisplays: () => [primary, secondary],
    getCursorScreenPoint: () => ({ x: 3000, y: 500 }),
    getDisplayNearestPoint: (pt) => (pt.x >= 2560 ? secondary : primary),
    dipToScreenPoint: (pt) => {
      if (pt.x >= 2560) {
        return { x: Math.round(2560 * 1.5 + (pt.x - 2560)), y: pt.y };
      }
      return { x: Math.round(pt.x * 1.5), y: Math.round(pt.y * 1.5) };
    },
  };
}

test('getDisplaysList formats primary and secondary monitor labels with physical resolutions', () => {
  const screen = makeScreen();
  const list = getDisplaysList(screen);
  assert.equal(list.length, 2);
  assert.equal(list[0].isPrimary, true);
  assert.match(list[0].label, /主显示器.*3840×2160/);
  assert.equal(list[1].isPrimary, false);
  assert.match(list[1].label, /显示器 2.*1920×1080/);
});

test('resolveTargetDisplay supports primary, selected, follow-cursor, and disconnected fallback', () => {
  const screen = makeScreen();
  assert.equal(resolveTargetDisplay(screen, { displayMode: 'primary' }).id, 101);
  assert.equal(resolveTargetDisplay(screen, { displayMode: 'selected', selectedDisplayId: 202 }).id, 202);
  assert.equal(resolveTargetDisplay(screen, { displayMode: 'selected', selectedDisplayId: 999 }).id, 101);
  assert.equal(resolveTargetDisplay(screen, { displayMode: 'follow-cursor' }, { x: 2800, y: 400 }).id, 202);
  assert.equal(resolveTargetDisplay(screen, { displayMode: 'follow-cursor' }, { x: 500, y: 400 }).id, 101);
});

test('checkFullscreenAcrossDisplays detects fullscreen on secondary display when enabled', () => {
  const screen = makeScreen();
  // Fullscreen window on secondary display (physical x: 3840..5760, y: 0..1080)
  const secondaryFsRect = { left: 3840, top: 0, right: 5760, bottom: 1080 };
  assert.equal(
    checkFullscreenAcrossDisplays(secondaryFsRect, screen, screen.primary, { suppressOnAnyFullscreen: true }),
    true
  );
  assert.equal(
    checkFullscreenAcrossDisplays(secondaryFsRect, screen, screen.primary, { suppressOnAnyFullscreen: false }),
    false
  );
  assert.equal(
    checkFullscreenAcrossDisplays(secondaryFsRect, screen, screen.secondary, { suppressOnAnyFullscreen: false }),
    true
  );
});

test('dipRectToPhysicalOnDisplay maps secondary monitor coordinates accurately', () => {
  const screen = makeScreen();
  const mapped = dipRectToPhysicalOnDisplay(
    { x: 2660, y: 100, width: 400, height: 84 },
    screen.secondary,
    screen.dipToScreenPoint
  );
  assert.equal(mapped.left, 3940);
  assert.equal(mapped.top, 100);
  assert.equal(mapped.width, 400);
  assert.equal(mapped.height, 84);
});
