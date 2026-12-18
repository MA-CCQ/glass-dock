'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  PICKER_PAD,
  PICKER_MAX_VISIBLE,
  formatWindowTitle,
  resolveWindowGroup,
  computeWinPickerBounds,
} = require('../lib/window-picker');

test('formatWindowTitle strips redundant File Explorer suffix while keeping folder names intact', () => {
  assert.equal(formatWindowTitle('开发 - 文件资源管理器', 'explorer', '资源管理器'), '开发');
  assert.equal(formatWindowTitle('Glass Dock - File Explorer', 'explorer', '资源管理器'), 'Glass Dock');
  assert.equal(formatWindowTitle('周报 和另外 2 个选项卡 - 文件资源管理器', 'explorer', '资源管理器'), '周报 和另外 2 个选项卡');
  assert.equal(formatWindowTitle('此电脑', 'explorer', '资源管理器'), '此电脑');
  assert.equal(formatWindowTitle(' - 文件资源管理器', 'explorer', '资源管理器'), '资源管理器');
  assert.equal(formatWindowTitle('main.js - Glass Dock - Visual Studio Code', 'code', 'VS Code'), 'main.js - Glass Dock - Visual Studio Code');
});

test('resolveWindowGroup resolves multi-window unpinned and pinned groups and ignores single windows', () => {
  const payload = {
    pinsRunning: {
      0: {
        id: '10',
        ids: ['10'],
        windows: [{ id: '10', title: 'Single', active: true, minimized: false }],
        count: 1,
        exeKey: 'code',
      },
      1: {
        id: '20',
        ids: ['20', '21'],
        windows: [
          { id: '20', title: 'Workspace A - VS Code', active: true, minimized: false },
          { id: '21', title: 'Workspace B - VS Code', active: false, minimized: true },
        ],
        count: 2,
        name: 'VS Code',
        exeKey: 'code',
        icon: 'data:image/png;base64,pin',
      },
    },
    unpinned: [
      {
        id: '30',
        groupKey: 'explorer',
        exeKey: 'explorer',
        appName: '资源管理器',
        name: '资源管理器',
        ids: ['30', '31'],
        windows: [
          { id: '30', title: '开发 - 文件资源管理器', active: false, minimized: false },
          { id: '31', title: '周报 - 文件资源管理器', active: true, minimized: false },
        ],
        count: 2,
        icon: 'data:image/png;base64,exp',
      },
    ],
  };

  assert.equal(resolveWindowGroup(payload, 'pin:0', [{ name: 'VS Code' }]), null);

  const pinGroup = resolveWindowGroup(payload, 'pin:1', [
    { name: 'App0' },
    { name: 'VS Code', icon: 'data:image/png;base64,pinIcon' },
  ]);
  assert.equal(pinGroup.appName, 'VS Code');
  assert.equal(pinGroup.icon, 'data:image/png;base64,pinIcon');
  assert.equal(pinGroup.windows.length, 2);
  assert.equal(pinGroup.windows[1].minimized, true);

  const expGroup = resolveWindowGroup(payload, 'unpinned:explorer');
  assert.equal(expGroup.appName, '资源管理器');
  assert.equal(expGroup.exeKey, 'explorer');
  assert.deepEqual(expGroup.windows.map((w) => w.displayTitle), ['开发', '周报']);
  assert.equal(expGroup.windows[1].active, true);
});

test('computeWinPickerBounds clamps within screen edges and caps height for many windows', () => {
  const wa = { x: 0, y: 0, width: 1280, height: 720 };

  const leftEdge = computeWinPickerBounds({ anchorX: 20, dockTopY: 620, workArea: wa, itemCount: 2 });
  assert.equal(leftEdge.cardRect.x, 12);
  assert.equal(leftEdge.x, 12 - PICKER_PAD);
  assert.ok(leftEdge.cardRect.y + leftEdge.cardRect.height < 620);

  const rightEdge = computeWinPickerBounds({ anchorX: 1270, dockTopY: 620, workArea: wa, itemCount: 2 });
  assert.equal(rightEdge.cardRect.x + rightEdge.cardRect.width, wa.width - 12);

  const capped = computeWinPickerBounds({ anchorX: 640, dockTopY: 620, workArea: wa, itemCount: 20 });
  const atMax = computeWinPickerBounds({ anchorX: 640, dockTopY: 620, workArea: wa, itemCount: PICKER_MAX_VISIBLE });
  assert.equal(capped.height, atMax.height);

  // Cards mode for window thumbnails
  const cards2 = computeWinPickerBounds({ anchorX: 640, dockTopY: 620, workArea: wa, itemCount: 2, mode: 'cards' });
  const cards8 = computeWinPickerBounds({ anchorX: 640, dockTopY: 620, workArea: wa, itemCount: 8, mode: 'cards' });
  assert.ok(cards2.cardRect.width >= 400);
  assert.ok(cards8.cardRect.width <= wa.width - 24);
  assert.equal(cards2.cardRect.height, cards8.cardRect.height);
});

test('panel.js opens window picker on multi-window hover/click/ArrowUp instead of blindly cycling', () => {
  const calls = [];
  const docListeners = new Map();
  const byId = new Map();

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add(...n) { n.forEach((x) => set.add(x)); },
      remove(...n) { n.forEach((x) => set.delete(x)); },
      contains(x) { return set.has(x); },
      toggle(x, f) { if (f === undefined) { set.has(x) ? set.delete(x) : set.add(x); } else if (f) set.add(x); else set.delete(x); },
    };
  }
  function makeEl(tag, id = '') {
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      id,
      classList: makeClassList(),
      style: { setProperty() {} },
      children,
      parentNode: null,
      isConnected: true,
      scrollLeft: 0,
      scrollWidth: 400,
      clientWidth: 400,
      set className(v) { el.classList = makeClassList(String(v || '').split(/\s+/).filter(Boolean)); },
      setAttribute() {},
      setAttributeNS() {},
      removeAttribute() {},
      append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
      appendChild(n) { n.parentNode = el; children.push(n); return n; },
      replaceChildren(...nodes) { children.length = 0; nodes.forEach((n) => { n.parentNode = el; children.push(n); }); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : '';
        const out = [];
        const walk = (node) => {
          for (const c of node.children) {
            if (cls && c.classList.contains(cls)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      getBoundingClientRect: () => ({ left: 200, top: 30, right: 272, bottom: 90, width: 72, height: 60 }),
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      dispatch(type, evt = {}) {
        const e = { type, preventDefault() {}, stopPropagation() {}, ...evt };
        for (const fn of listeners.get(type) || []) fn(e);
      },
      matches: () => false,
      focus() { doc.activeElement = el; el.dispatch('focus'); },
      blur() { if (doc.activeElement === el) doc.activeElement = null; },
      click(evt = { detail: 0 }) { el.dispatch('click', evt); },
      scrollIntoView() {},
    };
    return el;
  }

  const doc = {
    activeElement: null,
    body: makeEl('body', 'body'),
    getElementById: (id) => byId.get(id) || null,
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0, height: 0,
          getContext: () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }),
          toDataURL: () => 'data:image/png;base64,',
        };
      }
      return makeEl(tag);
    },
    querySelectorAll: (sel) => shell.querySelectorAll(sel),
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
    dispatch(type, evt = {}) {
      const e = { type, preventDefault() {}, stopPropagation() {}, ...evt };
      for (const fn of docListeners.get(type) || []) fn(e);
    },
  };
  const shell = makeEl('div', 'shell');
  shell.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 84, width: 600, height: 84 });
  byId.set('shell', shell);
  for (const id of ['dockTrack', 'dockContent', 'scrollLeftBtn', 'scrollRightBtn', 'scrollBar', 'scrollThumb', 'pins', 'running', 'runningGroup', 'runningDivider', 'runningCount', 'desk', 'deskCount', 'loupe', 'loupeMap', 'backdropImg']) {
    const n = makeEl('div', id);
    byId.set(id, n);
    shell.appendChild(n);
  }

  let onWindowsCb = null;
  let onStateCb = null;
  const dockApi = {
    open(p) { calls.push(['open', p]); },
    focusWindow(id) { calls.push(['focusWindow', id]); },
    focusWindowGroup(ids) { calls.push(['focusWindowGroup', ids]); },
    hoverWindowPicker(req) { calls.push(['hoverPicker', req.groupKey, req.trigger]); },
    leaveWindowPicker(key) { calls.push(['leavePicker', key]); },
    showWindowPicker(req) { calls.push(['showPicker', req.groupKey, req.trigger]); },
    hideWindowPicker(opts) { calls.push(['hidePicker', opts]); },
    hide() {},
    context() {},
    reportReducedMotion() {},
    onState(cb) { onStateCb = cb; },
    onWindows(cb) { onWindowsCb = cb; },
    onVisible() {},
    onBackdrop() {},
    onBackdropImage() {},
    getState: () => Promise.resolve({ pins: [], desk: [] }),
    getWindows: () => Promise.resolve({ pinsRunning: {}, unpinned: [] }),
  };

  const context = vm.createContext({
    window: { dock: dockApi, matchMedia: () => ({ matches: true, addEventListener() {} }), addEventListener() {} },
    document: doc,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
    Date, Math, Set, Array, Promise, Number, String, Boolean,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'panel.js'), 'utf8'), context);

  onStateCb({ pins: [], desk: [] });
  onWindowsCb({
    pinsRunning: {},
    unpinned: [
      {
        id: '30',
        groupKey: 'explorer',
        exeKey: 'explorer',
        appName: '资源管理器',
        name: '资源管理器',
        ids: ['30', '31'],
        windows: [{ id: '30', title: '开发 - 文件资源管理器' }, { id: '31', title: '周报 - 文件资源管理器' }],
        count: 2,
      },
      {
        id: '40',
        groupKey: 'notepad',
        exeKey: 'notepad',
        appName: '记事本',
        name: '记事本',
        ids: ['40'],
        windows: [{ id: '40', title: 'notes.txt' }],
        count: 1,
      },
    ],
  });

  const tiles = byId.get('running').querySelectorAll('.tile');
  assert.equal(tiles.length, 2);

  // Hover multi-window Explorer tile -> hoverWindowPicker
  tiles[0].dispatch('pointerenter', { clientX: 236, clientY: 60 });
  assert.deepEqual(calls.at(-1), ['hoverPicker', 'unpinned:explorer', 'hover']);

  // Click multi-window Explorer tile -> showWindowPicker (not blind focusWindowGroup)
  tiles[0].click({ detail: 1 });
  assert.deepEqual(calls.at(-1), ['showPicker', 'unpinned:explorer', 'click']);

  // ArrowUp on hovered multi-window tile -> keyboard showWindowPicker
  doc.dispatch('keydown', { key: 'ArrowUp' });
  assert.deepEqual(calls.at(-1), ['showPicker', 'unpinned:explorer', 'keyboard']);

  // Hover single-window Notepad tile -> leaveWindowPicker('') & click -> focusWindow directly
  tiles[1].dispatch('pointerenter', { clientX: 312, clientY: 60 });
  assert.deepEqual(calls.at(-1), ['leavePicker', '']);
  tiles[1].click({ detail: 1 });
  assert.deepEqual(calls.at(-1), ['focusWindow', '40']);
});
