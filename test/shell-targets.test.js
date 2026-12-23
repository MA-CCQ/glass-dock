'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  isShellUri,
  resolveRunningPin,
  migrateShellPins,
  windowMatchesShellPin,
} = require('../lib/shell-targets');

test('resolveRunningPin converts running Recycle Bin Explorer window to shell:RecycleBinFolder', () => {
  const rb = resolveRunningPin({
    name: '回收站',
    exePath: 'C:\\Windows\\explorer.exe',
    windows: [{ id: '1', title: '回收站' }],
  });
  assert.deepEqual(rb, {
    name: '回收站',
    fileName: 'shell:RecycleBinFolder',
    path: 'shell:RecycleBinFolder',
    kind: 'recyclebin',
  });
  assert.equal(isShellUri(rb.path), true);

  const normalFolder = resolveRunningPin({
    name: '资源管理器',
    exePath: 'C:\\Windows\\explorer.exe',
    windows: [{ id: '2', title: '开发 - 文件资源管理器' }],
  });
  assert.equal(normalFolder.path, 'C:\\Windows\\explorer.exe');
  assert.equal(normalFolder.kind, 'app');
});

test('migrateShellPins upgrades legacy explorer.exe Recycle Bin pin without altering normal apps', () => {
  const input = [
    { name: 'Chrome', fileName: 'chrome.exe', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', kind: 'app' },
    { name: '回收站', fileName: 'explorer.exe', path: 'C:\\Windows\\explorer.exe', kind: 'app' },
  ];
  const { pins, changed } = migrateShellPins(input);
  assert.equal(changed, true);
  assert.deepEqual(pins[0], input[0]);
  assert.deepEqual(pins[1], {
    name: '回收站',
    fileName: 'shell:RecycleBinFolder',
    path: 'shell:RecycleBinFolder',
    kind: 'recyclebin',
  });

  const second = migrateShellPins(pins);
  assert.equal(second.changed, false);
});

test('windowMatchesShellPin matches only Recycle Bin windows and never ordinary folders', () => {
  const rbPin = { name: '回收站', path: 'shell:RecycleBinFolder', kind: 'recyclebin' };
  assert.equal(
    windowMatchesShellPin(rbPin, { exePath: 'C:\\Windows\\explorer.exe', title: '回收站', name: '资源管理器' }),
    true
  );
  assert.equal(
    windowMatchesShellPin(rbPin, { exePath: 'C:\\Windows\\explorer.exe', title: 'Recycle Bin - File Explorer', name: '资源管理器' }),
    true
  );
  assert.equal(
    windowMatchesShellPin(rbPin, { exePath: 'C:\\Windows\\explorer.exe', title: '开发 - 文件资源管理器', name: '资源管理器' }),
    false
  );
  assert.equal(
    windowMatchesShellPin(rbPin, { exePath: 'C:\\Windows\\notepad.exe', title: '回收站', name: '记事本' }),
    false
  );
});

test('panel.js shows labels on folders/files while keeping apps and Recycle Bin icon-only with Recycle Bin SVG', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'panel.css'), 'utf8');
  assert.match(css, /\.tile\.show-label\s+\.name\s*\{[^}]*display:\s*block/);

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
      innerHTML: '',
      textContent: '',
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
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 72, bottom: 60, width: 72, height: 60 }),
      addEventListener() {},
      matches: () => false,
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
    addEventListener() {},
  };
  const shell = makeEl('div', 'shell');
  byId.set('shell', shell);
  for (const id of ['dockTrack', 'dockContent', 'scrollLeftBtn', 'scrollRightBtn', 'scrollBar', 'scrollThumb', 'pins', 'running', 'runningGroup', 'runningDivider', 'runningCount', 'desk', 'deskCount', 'loupe', 'loupeMap', 'backdropImg']) {
    const n = makeEl('div', id);
    byId.set(id, n);
    shell.appendChild(n);
  }

  let onStateCb = null;
  const dockApi = {
    open() {}, focusWindow() {}, focusWindowGroup() {}, hide() {}, context() {}, reportReducedMotion() {},
    onState(cb) { onStateCb = cb; }, onWindows() {}, onVisible() {}, onBackdrop() {}, onBackdropImage() {},
    getState: () => Promise.resolve({ pins: [], desk: [] }),
    getWindows: () => Promise.resolve({ pinsRunning: {}, unpinned: [] }),
  };

  const ctx = vm.createContext({
    window: { dock: dockApi, matchMedia: () => ({ matches: true, addEventListener() {} }), addEventListener() {} },
    document: doc,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
    Date, Math, Set, Array, Promise, Number, String, Boolean,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'panel.js'), 'utf8'), ctx);

  onStateCb({
    pins: [
      { name: 'Chrome', path: 'C:\\chrome.exe', kind: 'app', icon: 'data:image/png;base64,a' },
      { name: '回收站', path: 'shell:RecycleBinFolder', kind: 'recyclebin', icon: '' },
    ],
    desk: [
      { name: '开发', path: 'C:\\Users\\Demo\\Desktop\\开发', kind: 'folder', icon: '' },
      { name: '文档.docx', path: 'C:\\Users\\Demo\\Desktop\\文档.docx', kind: 'file', icon: '' },
    ],
  });

  const pinTiles = byId.get('pins').querySelectorAll('.tile');
  const deskTiles = byId.get('desk').querySelectorAll('.tile');

  assert.equal(pinTiles[0].classList.contains('show-label'), false);
  assert.equal(pinTiles[1].classList.contains('show-label'), false);
  assert.match(pinTiles[1].querySelector('.icon').innerHTML, /glass-bin-body/);

  assert.equal(deskTiles[0].classList.contains('show-label'), true);
  assert.equal(deskTiles[0].querySelector('.name').textContent, '开发');
  assert.equal(deskTiles[1].classList.contains('show-label'), true);
});

test('main.js loadConfig migrates legacy explorer.exe Recycle Bin pin cleanly on startup without TDZ fallback', () => {
  const { EventEmitter } = require('node:events');
  const root = path.resolve(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const savedConfig = {
    pins: [
      { name: 'Chrome', fileName: 'chrome.exe', path: 'C:\\chrome.exe', kind: 'app' },
      { name: '回收站', fileName: 'explorer.exe', path: 'C:\\Windows\\explorer.exe', kind: 'app' },
    ],
    initialized: true,
    dockAlwaysVisible: false,
  };
  const modules = {
    electron: {
      app: { setPath() {}, getPath: () => root, getVersion: () => 'test', isPackaged: true, getLoginItemSettings: () => ({}), requestSingleInstanceLock: () => true, on() {}, whenReady: () => new Promise(() => {}) },
      Menu: {}, screen: {}, ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
      globalShortcut: { register: () => true }, utilityProcess: {}, nativeTheme: { prefersReducedTransparency: true },
    },
    path,
    fs: { readFileSync: () => JSON.stringify(savedConfig), mkdirSync() {}, existsSync: () => true, writeFileSync() {} },
    child_process: { execFile() {}, spawn() {} },
    './lib/win32-shell': { isNativeTaskbarHidden: () => true },
    './lib/updates': require('../lib/updates'),
    './lib/icons': require('../lib/icons'),
    './lib/window-picker': require('../lib/window-picker'),
    './lib/shell-targets': require('../lib/shell-targets'),
    './lib/display-manager': require('../lib/display-manager'),
    './lib/dock-reorder': require('../lib/dock-reorder'),
    './lib/system-details': require('../lib/system-details'),
    './lib/media-metadata': require('../lib/media-metadata'),
    './lib/control-center': require('../lib/control-center'),
    './lib/clipboard-history': require('../lib/clipboard-history'),
    './lib/window-layout': require('../lib/window-layout'),
    './lib/wechat-notify': require('../lib/wechat-notify'),
    './lib/calendar': require('../lib/calendar'),
    './lib/search-engine': require('../lib/search-engine'),
    './lib/settings-schema': require('../lib/settings-schema'),
    './lib/pin-store': require('../lib/pin-store'),
    './lib/windhawk-integration': require('../lib/windhawk-integration'),
    './lib/windhawk-bridge': require('../lib/windhawk-bridge'),
  };
  const ctx = vm.createContext({
    require: (id) => {
      if (Object.prototype.hasOwnProperty.call(modules, id)) return modules[id];
      if (/^\.\/lib\/[a-z0-9-]+$/.test(id)) return require(path.join(__dirname, '..', id));
      throw new Error(`Unmocked module: ${id}`);
    },
    __dirname: root,
    console: { warn() {} },
    process: { env: {}, argv: [], on() {} },
    setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {},
  });
  vm.runInContext(src, ctx);
  const loaded = vm.runInContext('({ pins: config.pins, dockAlwaysVisible: config.dockAlwaysVisible, needsSave: configNeedsSave })', ctx);
  assert.equal(loaded.dockAlwaysVisible, false);
  assert.equal(loaded.needsSave, true);
  assert.equal(loaded.pins.length, 2);
  assert.equal(loaded.pins[1].path, 'shell:RecycleBinFolder');
  assert.equal(loaded.pins[1].kind, 'recyclebin');
});
