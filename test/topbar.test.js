'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

// Exercise the shared Electron menu and cursor loop without changing the Windows desktop.
function fixture(saved = {}) {
  const handlers = new Map();
  const ipcMain = Object.assign(new EventEmitter(), { handle(name, fn) { handlers.set(name, fn); } });
  const events = new EventEmitter();
  const app = { setPath() {}, getPath: () => root, getVersion: () => 'test', isPackaged: true,
    getLoginItemSettings: () => ({}), requestSingleInstanceLock: () => true, on: events.on.bind(events), whenReady: () => new Promise(() => {}) };
  const state = { saved, desktop: false, pointer: { x: 20, y: 20 }, shown: false, reserve: 0, watchers: [], updates: 0 };
  const keys = new Map();
  const globalShortcut = { register(key, fn) {
    if (key === 'invalid') throw new Error('bad accelerator');
    if (keys.has(key)) return false;
    keys.set(key, fn);
    return true;
  } };
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const screen = { dipToScreenPoint: p => p, getCursorScreenPoint: () => state.pointer, getPrimaryDisplay: () => ({ bounds, workArea: bounds, scaleFactor: 1 }) };
  const Menu = { buildFromTemplate: items => ({ popup({ callback }) { state.menu = items; state.close = callback; } }) };
  const utilityProcess = { fork() {
    state.worker = Object.assign(new EventEmitter(), {
      kill() { this.killed = true; }, postMessage(msg) { this.message = msg; },
    });
    return state.worker;
  } };
  const win32 = {
    runningPids: () => state.live,
    hasVisibleTray: () => !!state.systemTray,
    isTrayPreviewActive: () => !!state.preview,
    previewSystemTray(beforeShow) {
      state.preview = true;
      beforeShow();
      assert.equal(state.dock, false);
      assert.equal(state.handle, false);
    },
    endTrayPreview() { state.preview = false; },
    focusOrToggleWindow(id) { state.selected = id; },
    getDesktopState: () => ({ onDesktop: state.desktop }), getWorkAreaInfo: () => ({ scrH: 1080 }),
    setTopAppBar: (_, px) => { state.reserve = px; }, removeTopAppBar: () => { state.reserve = 0; },
    getCpuMemUsage() {}, getInputMethod() {}, getMusicPlayerTitle() {}, getBatteryStatus() {},
    isNativeTaskbarHidden: () => true, isForegroundOverlappingBottom: () => state.overlap,
    isMouseButtonDown: () => !!state.button,
    ensureWindowAboveDesktop() {}, sendWindowToBottom() {}, listRunningWindows: () => [], getForegroundApp: () => state.foreground || null,
    closeWindow(id) { (state.closed = state.closed || []).push(id); return true; },
  };
  const modules = {
    electron: { app, Menu, screen, ipcMain, globalShortcut, utilityProcess, dialog: { async showMessageBox(_parent, options) { state.confirmation=options; return {response:state.confirmResult === undefined ? 1 : state.confirmResult}; } }, nativeTheme: { prefersReducedTransparency: true } }, path, './lib/win32-shell': win32,
    './lib/process-termination': {
      ...require('../lib/process-termination'),
      createProcessTerminator(options) { return require('../lib/process-termination').createProcessTerminator({...options,selfPid:999,inspect:async (target)=>({...target,ok:true,started:'638900000000000000',path:target.path || 'D:/Apps/example.exe'}),terminate:async(target)=>{state.terminated=target;if(state.live)state.live.delete(target.pid);return {ok:true};}}); },
    },
    './lib/updates': require('../lib/updates'), './lib/icons': require('../lib/icons'),
    './lib/window-picker': require('../lib/window-picker'),
    './lib/shell-targets': require('../lib/shell-targets'),
    './lib/display-manager': require('../lib/display-manager'),
    './lib/dock-reorder': require('../lib/dock-reorder'),
    './lib/system-details': { ...require('../lib/system-details'), fetchSystemDetailsAsync: opts => {
      state.sampling = opts;
      return new Promise(resolve => { state.completeSample = resolve; });
    } },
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
    fs: { readFileSync: () => JSON.stringify(state.saved), mkdirSync() {}, existsSync: () => true,
      readdirSync: () => [{ name: 'Example.txt' }], statSync: () => ({ isDirectory: () => false }),
      writeFileSync: (_, data) => { state.saved = JSON.parse(data); } },
    child_process: { execFile(file, args, opts, cb) {
      if (args.includes('-File')) state.scan = cb;
      else state.exitDone = cb;
    }, spawn() {
      const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() { this.stopped = true; } });
      state.watchers.push(proc);
      return proc;
    } },
  };
  modules.electron.BrowserWindow = { getAllWindows: () => [top,panel] };
  const top = { isDestroyed: () => false, getBounds: () => bounds, isVisible: () => state.shown,
    hide() { state.shown = false; }, showInactive() { state.shown = true; }, isMinimized: () => false,
    setIgnoreMouseEvents(ignore) { state.ignore = ignore; }, setAlwaysOnTop(on) { state.onTop = on; },
    getNativeWindowHandle() {}, webContents: { send() { state.updates++; } } };
  const timers = [];
  state.dock = true;
  const handle = { isDestroyed: () => false, isVisible: () => state.handle, webContents: { send() {} },
    hide() { state.handle = false; }, showInactive() { state.handle = true; } };
  state.frames = [];
  const tray = { isDestroyed: () => false, isFocused: () => !state.blurred, isVisible: () => state.trayShown,
    show() { state.trayShown = true; }, hide() { state.trayShown = false; }, setAlwaysOnTop() {},
    setBounds(bounds) { state.trayBounds = bounds; },
    webContents: { send(channel, data) {
      if (channel === 'tray-items') state.frames.push(Array.from(data, item => item.pid));
    } } };
  const panel = { isVisible: () => state.dock, setBounds() {}, webContents: { send() {} }, setAlwaysOnTop() {},
    showInactive() { state.dock = true; }, show() { state.dock = true; }, hide() { state.dock = false; }, isDestroyed: () => false, getBounds: () => bounds, isMinimized: () => false, getNativeWindowHandle() {} };
  const context = vm.createContext({ require: id => {
    if (Object.prototype.hasOwnProperty.call(modules, id)) return modules[id];
    if (/^\.\/lib\/[a-z0-9-]+$/.test(id)) return require(path.join(root, id));
    throw new Error(`Unmocked module: ${id}`);
  }, __dirname: root, AbortController, Buffer, console: { warn() {} },
    process: { env: {}, argv: [], on() {} }, setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
    clearInterval(id) { if (id === 150) state.checkExits = null; },
    setInterval(fn, ms) { if (ms === 150) state.checkExits = fn; return ms; },
    clearTimeout() {}, top, panel, tray, handle, desktopState: state });
  vm.runInContext(source, context);
  vm.runInContext(`topbarWin = top; panelWin = panel; handleWin = handle; visible = true; reducedMotion = true;
    registerBarShortcuts();
    isForegroundFullscreen = () => !!desktopState.fullscreen; applyTopbarLayerNow(); syncWorkArea(); startMediaWatcher()`, context);
  state.open = fromTop => {
    ipcMain.emit(fromTop ? 'topbar-context' : 'context', {}, { type: 'bg' });
    return state.menu[0];
  };
  state.forItem = info => {
    state.menu = null;
    ipcMain.emit('context', {}, info);
    return state.menu;
  };
  state.key = key => keys.get(key)();
  state.settings = context.settingsState;
  state.change = context.changeSetting;
  state.fromWindow = handlers.get('settings-change');
  state.run = code => vm.runInContext(code, context);
  state.launch = () => events.emit('second-instance');
  state.tick = delay => timers.splice(timers.findIndex(t => t.ms === delay), 1)[0].fn();
  state.tray = (mode, args = {}) => {
    state.run("trayWin = tray; trayVisible = true; trayItems = [{ base: 'example', pid: 4, name: 'Example' }]");
    state.menu = null;
    win32.showNativeTrayMenu = item => {
      state.sent = item;
      return mode === 'unsupported' ? null : () => mode === 'opened';
    };
    ipcMain.emit('tray-context', { sender: tray.webContents }, { item: { base: 'example', pid: 4, name: 'fake' }, x: 3, y: 4, ...args });
  };
  state.previewTray = () => {
    state.run('trayWin = tray; trayVisible = true');
    ipcMain.emit('tray-action', { sender: tray.webContents }, 'systemTray');
  };
  state.endPreview = win32.endTrayPreview;
  state.poll = context.pollCursor;
  state.pollShell = context.pollShellState;
  return state;
}

test('a late exit from a timed-out screenshot worker does not cancel the next window preview', async () => {
  const s = fixture();
  const earlier = s.run('captureWindowBitmapIsolated("10")');
  const old = s.worker;
  s.tick(1500);
  assert.equal(await earlier, null);
  assert.equal(old.killed, true);
  const next = s.run('captureWindowBitmapIsolated("11")');
  const fresh = s.worker;
  assert.notEqual(fresh, old);
  old.emit('exit', 1);
  const pixels = Buffer.from([2, 5, 6, 255]);
  fresh.emit('message', { reqId: fresh.message.reqId, ok: true, buffer: pixels, width: 1, height: 1 });
  assert.deepEqual((await next)?.buffer, pixels);
  s.tick(12000);
  assert.equal(fresh.killed, true);
});

test('Alt+Q reveal stays visible under an overlapping window until pointer enters and leaves', () => {
  const s = fixture();
  s.overlap = true;
  s.pointer = { x: 960, y: -200 };
  s.run('hidePanel(); suppressUntil = 0');
  s.poll();
  assert.equal(s.dock, false);
  s.key(dock);
  assert.equal(s.dock, true);
  s.poll();
  s.run('leaveStart = Date.now() - 1000');
  s.poll();
  assert.equal(s.dock, true);
  s.pointer = { x: 960, y: 1050 }; // 鼠标移入后再移开，恢复自动收起
  s.poll();
  s.pointer = { x: 960, y: -200 };
  s.poll();
  s.run('leaveStart = Date.now() - 1000');
  s.poll();
  assert.equal(s.dock, false);
});

test('smart dock waits out brief overlap changes and defers auto-show while a mouse button is held', () => {
  const s = fixture();
  s.run('hidePanel(); suppressUntil = 0');
  s.overlap = true;
  s.poll();
  assert.equal(s.dock, false);
  s.overlap = null; // 点击托盘/控制中心/菜单/开始菜单：保持上次遮挡状态不弹出
  s.poll();
  assert.equal(s.dock, false);
  s.run('overlapClearAt = Date.now() - 1000');
  s.poll();
  assert.equal(s.dock, false);
  s.overlap = false; // 真正切到未遮挡窗口：防抖期内仍不弹出
  s.poll();
  assert.equal(s.dock, false);
  s.run('overlapClearAt = Date.now() - 1000');
  s.button = true; // 拖动/调整窗口中：延后到松手
  s.poll();
  assert.equal(s.dock, false);
  s.button = false;
  s.poll();
  assert.equal(s.dock, true);
});

test('manual hide survives desktop, edge, shell polls and restart, then restores previous settings', async () => {
  const s = fixture({ reserveTopWorkArea: true, dockAlwaysVisible: false });
  assert.equal(s.shown, true);
  assert.equal(s.reserve, 46);
  s.change('topbarEnabled', false);
  assert.equal(s.reserve, 0);
  assert.equal(s.watchers[0].stopped, true);
  s.pointer = { x: 960, y: 1 };
  for (const desktop of [true, false, true]) {
    s.desktop = desktop;
    s.poll();
    await s.pollShell();
    assert.equal(s.shown, false);
  }
  assert.equal(s.updates, 0);
  const restarted = fixture(s.saved);
  assert.equal(restarted.shown, false);
  assert.equal(restarted.watchers.length, 0);
  restarted.change('topbarEnabled', true);
  assert.equal(restarted.shown, true);
  assert.equal(restarted.reserve, 46);
  assert.equal(restarted.saved.dockAlwaysVisible, false);
  assert.equal(restarted.saved.topbarEnabled, true);
});

test('bottom menus cannot reveal a desktop-only bar, and fullscreen beats peek', () => {
  const s = fixture({ topbarLayer: 'desktop' });
  s.open(false);
  s.poll();
  assert.equal(s.shown, false);
  s.close();
  s.pointer = { x: 960, y: 1 };
  s.poll();
  assert.equal(s.shown, true);
  s.fullscreen = true;
  s.poll();
  assert.equal(s.shown, false);
  s.fullscreen = false;
  s.pointer.y = 200;
  s.poll();
  assert.equal(s.shown, false);
  s.desktop = true;
  s.poll();
  assert.equal(s.shown, true);
});

test('quick toggles keep the new watcher and respect the previous non-topmost layer', () => {
  const s = fixture({ topbarLayer: 'normal' });
  s.key('Alt+Shift+Q');
  s.key('Alt+Shift+Q');
  s.watchers[0].emit('exit');
  assert.equal(s.onTop, false);
  s.key('Alt+Shift+Q');
  assert.equal(s.watchers[1].stopped, true);
  assert.equal(s.saved.topbarLayer, 'normal');
});

function menuLabels(menu) {
  return Array.from(menu, item => item.label).filter(Boolean);
}

test('four actions on both bars, settings restrict inputs and preserve preferences', () => {
  const s = fixture();
  for (const fromTop of [false, true]) {
    s.open(fromTop);
    const labels = menuLabels(s.menu);
    assert.deepEqual(labels.slice(-4), ['打开后台托盘', '专注模式', '设置…', '退出 DewDock']);
    assert.ok(labels.includes('Dock 最近使用'));
    s.close();
  }
  s.change('topbarLayer', 'desktop');
  s.change('topbarLayer', 'unknown');
  s.change('preferNativeTray', false);
  s.change('checkUpdates', false);
  s.change('pins', []);
  assert.equal(s.saved.topbarLayer, 'desktop');
  assert.equal(s.saved.preferNativeTray, false);
  assert.equal(s.saved.checkUpdates, false);
  assert.equal(s.settings().pins, undefined);
  assert.equal(s.fromWindow({ sender: {} }, 'checkUpdates', true), null);
  assert.equal(s.saved.checkUpdates, false);
});

test('icon menus show only relevant commands and group long window lists', () => {
  const pins = ['one', 'two'].map(name => ({ name, path: name + '.exe', fileName: name + '.exe' }));
  const s = fixture({ pins, includePublicDesktop: false });
  const pin = s.forItem({ type: 'pin', index: 0 });
  assert.deepEqual(menuLabels(pin), ['打开', '自定义名称…', '选择图标…', '恢复原名称和图标', '设置分组…', '打开所在位置', '移动位置', '取消固定']);
  const move = pin.find(item => item.label === '移动位置').submenu;
  assert.equal(move[0].enabled, false);
  assert.equal(move[1].enabled, true);
  const desk = s.forItem({ type: 'desk', path: path.join(root, 'Example.txt') });
  assert.deepEqual(menuLabels(desk), ['打开', '固定到常用', '打开所在位置', '移到回收站…']);
  const single = s.forItem({ type: 'win', id: 'one' });
  assert.deepEqual(menuLabels(single), ['切换到此窗口', '最小化', '关闭窗口']);
  const windows = Array.from({ length: 12 }, (_, id) => ({ id: String(id), title: 'test ' + id }));
  const group = s.forItem({ type: 'win', windows, exePath: 'demo.exe' });
  assert.equal(menuLabels(group).length, 5);
  assert.equal(group[0].submenu.length, 12);
  group[0].submenu[7].click();
  assert.equal(s.selected, '7');
});

const dock = 'Alt+Q', topbar = 'Alt+Shift+Q', both = 'Ctrl+Alt+Q';

test('system tray takes over before taskbar shows, including desktop, edge and repeated clicks', () => {
  const s = fixture({ dockAlwaysVisible: false });
  s.run('reducedMotion = false');
  s.previewTray();
  s.pointer = { x: 960, y: 1079 };
  for (const desktop of [true, false]) {
    s.desktop = desktop;
    s.poll();
    s.run('dwellStart = 1; showPanel(false)');
    s.poll();
    assert.deepEqual([s.shown, s.dock, s.handle], [true, false, false]);
  }
  s.previewTray();
  assert.equal(s.settings().dockEnabled, true);
  s.endPreview();
  s.pointer = { x: 10, y: 10 };
  s.poll();
  assert.equal(s.dock, true);
});

test('tray preview cancels active slides and delayed shows, respects focus mode and manual hide', () => {
  const s = fixture({ dockAlwaysVisible: false });
  s.run('reducedMotion = false; hidePanel()');
  assert.equal(s.run('animating'), true);
  s.previewTray();
  assert.equal(s.run('animating'), false);
  s.endPreview();
  s.poll();
  assert.deepEqual([s.dock, s.handle], [false, true]);
  s.dock = true;
  s.run('showPanel()');
  assert.equal(s.run('pendingShow'), true);
  s.previewTray();
  s.tick(45);
  assert.equal(s.dock, false);
  s.key(both);
  assert.equal(s.preview, false);
  s.poll();
  assert.deepEqual([s.dock, s.handle], [false, false]);
  s.key(both);
  assert.equal(s.dock, true);
  s.key(dock);
  s.previewTray();
  s.endPreview();
  s.desktop = true;
  s.poll();
  assert.deepEqual([s.dock, s.handle, s.settings().dockEnabled], [false, false, false]);
});

test('tray preview respects fullscreen and explicit Dock requests', () => {
  const s = fixture();
  s.previewTray();
  s.fullscreen = true;
  s.endPreview();
  s.poll();
  assert.deepEqual([s.dock, s.handle], [false, false]);
  s.fullscreen = false;
  s.poll();
  assert.equal(s.dock, true);
  s.previewTray();
  s.key(dock);
  assert.deepEqual([s.preview, s.dock], [false, true]);
});

test('joint toggle preserves the previous combination and does not persist changes', () => {
  for (const hidden of [null, dock, topbar]) {
    const s = fixture({ reserveTopWorkArea: true });
    if (hidden) s.key(hidden);
    const saved = s.saved;
    s.key(both);
    s.pointer = { x: 960, y: 1079 };
    for (const desktop of [false, true, false]) {
      s.desktop = desktop;
      s.poll();
      assert.deepEqual([s.shown, s.dock, s.handle, s.reserve], [false, false, false, 0]);
    }
    s.key(both);
    assert.equal(s.saved, saved);
    assert.equal(s.shown, hidden !== topbar);
    assert.equal(s.dock, hidden !== dock);
    assert.equal(s.reserve, hidden === topbar ? 0 : 46);
  }
});

test('single key exits joint hide without revealing the other bar, and relaunch rescues Dock', () => {
  const s = fixture();
  s.key(both);
  s.key(topbar);
  s.desktop = true;
  s.poll();
  assert.deepEqual([s.shown, s.dock], [true, false]);
  s.key(both);
  s.key(dock);
  s.poll();
  assert.deepEqual([s.shown, s.dock], [false, true]);
  s.key(both);
  s.launch();
  assert.equal(s.dock, true);
});

test('joint toggle respects drawer auto-hide and cancels delayed show', () => {
  const s = fixture({ dockAlwaysVisible: false });
  s.run('hidePanel()');
  s.key(both);
  s.key(both);
  s.poll();
  assert.deepEqual([s.shown, s.dock, s.handle], [true, false, true]);
  s.dock = true; // hide animation still on screen
  s.key(dock);
  assert.equal(s.run('pendingShow'), true);
  s.key(both);
  s.tick(45);
  assert.equal(s.dock, false);
  s.key(both);
  assert.equal(s.dock, true);
});

test('custom keys survive conflicts and invalid shortcuts are marked', () => {
  const s = fixture({ shortcut: 'Alt+K', topbarShortcut: 'invalid', bothBarsShortcut: 'Alt+K' });
  s.key('Alt+K');
  assert.equal(s.dock, false);
  s.open(true);
  const keys = s.settings().shortcuts;
  assert.equal(keys[0].value, 'Alt+K');
  assert.equal(keys[1].registered, false);
  assert.equal(keys[2].registered, false);
  assert.equal(s.menu[1].enabled, false);
});

test('unregistered keys cannot strand the user without either bar', () => {
  const s = fixture({ shortcut: '', topbarShortcut: '', bothBarsShortcut: '' });
  s.run('toggleDock()');
  assert.equal(s.settings().canHideTop, false);
  s.run('toggleTopbar()');
  assert.equal(s.shown, true);
  s.run('toggleDock(); toggleTopbar(); toggleDock()');
  assert.deepEqual([s.shown, s.dock], [false, true]);
});

test('native tray menu uses cached identity and does not show a second menu', () => {
  const s = fixture();
  s.tray('opened');
  assert.equal(s.sent.name, 'Example');
  s.tick(90);
  assert.equal(s.menu, null);
  assert.equal(s.run('trayVisible'), false);
});

test('unmatched, Shift, and ignored tray clicks fall back, stale events do not', () => {
  for (const mode of ['unsupported', 'simple', 'ignored', 'blurred', 'dismissed', 'stale']) {
    const s = fixture();
    s.tray(mode, mode === 'stale' ? { item: { base: 'example', pid: 2 } } : { simple: mode === 'simple' });
    if (mode === 'simple' || mode === 'stale') assert.equal(s.sent, undefined);
    if (['ignored', 'blurred', 'dismissed'].includes(mode)) {
      s.tick(90);
      if (mode === 'blurred') s.blurred = true;
      if (mode === 'dismissed') s.key(both);
      s.tick(330);
    }
    if (['blurred', 'dismissed', 'stale'].includes(mode)) assert.equal(s.menu, null);
    else assert.equal(s.menu[0].label, '打开「Example」');
  }
});

test('force quit confirms one verified PID and cancellation keeps the item', async () => {
  for (const cancelled of [true, false]) {
    const s = fixture();
    s.run('trayWin = tray; trayVisible = true; trayItems = [{base:"example",pid:730,pids:[730],name:"Example"}]; buildTrayContextMenu(trayItems[0],{x:3,y:4})');
    s.live = new Set([730]);
    s.confirmResult = cancelled ? 1 : 0;
    assert.equal(s.menu.at(-1).label, '退出「Example」');
    assert.equal(s.menu.at(-1).enabled,true);
    const pending = s.menu.at(-1).click();
    assert.deepEqual(s.frames, []);
    await pending;
    assert.deepEqual(s.frames, cancelled ? [] : [[]]);
    assert.equal(s.run('trayItems.length'), cancelled ? 1 : 0);
    assert.equal(s.confirmation.defaultId,1);
    assert.doesNotMatch(`${s.confirmation.title}\n${s.confirmation.message}\n${s.confirmation.detail}`, /PID|路径|WindowsApps/i);
    assert.equal(s.terminated && s.terminated.pid,cancelled ? undefined : 730);
    assert.equal(s.scan, undefined);
  }
});

test('tray quit tries closing visible windows first and falls back to friendly confirm only if still running', async () => {
  for (const exitsGracefully of [true, false]) {
    const s = fixture();
    s.live = new Set([730]);
    s.confirmResult = 1;
    s.run('trayWin = tray; trayVisible = true; runningWindows = [{id:"w1",pid:730,exePath:"D:\\\\Apps\\\\Example.exe"}]; trayItems = [{base:"example",pid:730,pids:[730],name:"Example"}]; buildTrayContextMenu(trayItems[0],{x:3,y:4})');
    const pending = s.menu.at(-1).click();
    assert.deepEqual(s.closed, ['w1']);
    if (exitsGracefully) s.live.delete(730);
    s.tick(1000);
    await pending;
    if (exitsGracefully) {
      assert.equal(s.confirmation, undefined);
      assert.equal(s.terminated, undefined);
      assert.equal(s.run('trayItems.length'), 0);
    } else {
      assert.match(s.confirmation.message, /未能自动退出/);
      assert.doesNotMatch(`${s.confirmation.title}\n${s.confirmation.message}\n${s.confirmation.detail}`, /PID|路径/i);
      assert.equal(s.confirmation.defaultId, 1);
      assert.equal(s.terminated, undefined);
    }
  }
});

test('a warm popup prunes exits before painting and an older scan cannot resurrect a dead process', async () => {
  const s = fixture();
  s.live = new Set([4, 8]);
  s.run('trayWin = tray; trayCacheReady = true; trayItems = [{base:"demo",pid:4,pids:[4,8]},{base:"old",pid:7}]');
  await s.run('showTrayPopup()');
  assert.deepEqual(s.frames, [[4]]);
  s.checkExits();
  s.live = null;
  s.checkExits();
  assert.equal(s.frames.length, 1);
  s.live = new Set([8]);
  s.checkExits();
  assert.equal(s.run('trayItems[0].pid'), 8);
  s.live.clear();
  s.checkExits();
  assert.deepEqual(s.frames, [[4], [8], []]);
  const scan = s.run('trayScanPromise');
  await s.scan(null, JSON.stringify([{base:'demo',pid:4,pids:[4,8]}]));
  await scan;
  assert.equal(s.run('trayItems.length'), 0);
  assert.equal(s.frames.length, 3);
  s.run('hideTrayPopup()');
  assert.equal(s.checkExits, null);
  await s.run('showTrayPopup()');
  assert.deepEqual(s.frames.at(-1), []);
});

test('reopening after a native menu rejects cached exited apps even with the popup hidden', async () => {
  const s = fixture();
  s.live = new Set([4]);
  s.tray('opened');
  s.tick(90);
  s.live.clear();
  await s.run('trayCacheReady = true; showTrayPopup()');
  assert.deepEqual(s.frames, [[]]);
  assert.equal(s.run('trayItems.length'), 0);
});

test('tray protocols distinguish Qt v4 coordinates and legacy icon IDs', () => {
  const { trayContextCallback: callback } = require('../lib/win32-shell');
  const p = { x: -1, y: 1 };
  assert.deepEqual(callback({ base: 'weixin' }, 'Qt51514WxTrayIconMessageWindowClass', p), [0x8385, 131071, 0x78]);
  assert.deepEqual(callback({ uid: 0 }, 'Qt624TrayIconMessageWindowClass', p), [0x8065, 131071, 0x78]);
  assert.deepEqual(callback({ uid: 2 }, 'tray_icon_app', p), [6002, 2, 0x205]);
  assert.deepEqual(callback({ uid: 1, base: 'flclash' }, 'FLUTTER_RUNNER_WIN32_WINDOW', p), [0x401, 1, 0x205]);
  assert.equal(callback({ uid: 1 }, 'FLUTTER_RUNNER_WIN32_WINDOW', p), null);
  assert.equal(callback({ uid: 1, multipleIcons: true }, 'tray_icon_app', p), null);
  assert.equal(callback({ uid: null }, 'Electron_NotifyIconHostWindow', p), null);
});


test('a foreground game hides bars and releases reserved space; ordinary work restores the original layout', async () => {
  const s = fixture({reserveTopWorkArea:true, dockAlwaysVisible:true});
  s.change('scenes', {base:'normal',rules:[{exe:'demo.exe',scene:'game'}]});
  s.foreground = {name:'Demo'};
  await s.pollShell();
  s.poll();
  assert.deepEqual([s.dock,s.shown,s.reserve],[false,false,0]);
  s.foreground = {name:'work'};
  await s.pollShell();
  s.poll();
  assert.deepEqual([s.dock,s.shown,s.reserve],[true,true,46]);
  assert.equal(s.saved.dockAlwaysVisible,true);
});

test('timed focus returns once on wake and the stale timer cannot exit a later manual focus', () => {
  const s=fixture();
  s.change('timedFocus', 25);
  assert.deepEqual([s.dock,s.shown],[false,false]);
  s.run('focusDeadline=Date.now()-1');
  s.poll();
  assert.deepEqual([s.dock,s.shown],[true,true]);
  s.key(both);
  s.tick(25*60000);
  assert.deepEqual([s.dock,s.shown],[false,false]);
});

test('switching to media cancels process sampling and rejects late results', async () => {
  const s = fixture();
  s.run("sysinfoVisible=true;sysinfoTab='perf';startSysinfoSampling()");
  assert.equal(s.sampling.gpu,false);
  s.run("toggleSysinfoPopup('media')");
  assert.equal(s.sampling.signal.aborted,true);
  s.completeSample({processes:[{pid:50}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.run('sysinfoDetails'),null);
  assert.equal(s.run('sysinfoPollTimer'),null);
  assert.equal(s.run('getSysinfoPayload().details'),null);
});

test('focus peek requires continuous dwell and never reveals the bar over fullscreen', () => {
  const s = fixture({ focusPeek: true });
  s.key(both);
  const tick = n => s.run(`pollFocusPeek(${n})`);
  s.pointer = { x: 960, y: 1079 };
  tick(100);
  tick(1599);
  assert.equal(s.dock, false);
  s.fullscreen = true;
  tick(1700);
  assert.equal(s.dock, false);
  s.fullscreen = false;
  tick(1800);
  tick(3300);
  assert.deepEqual([s.dock, s.shown], [true, false]);
  s.pointer.y = 1020;
  tick(3500);
  assert.equal(s.dock, true);
  s.pointer.y = 500;
  tick(3600);
  assert.equal(s.dock, false);
  s.key(both);
  assert.deepEqual([s.shown, s.dock], [true, true]);
});

test('focus edge peek is opt-in and a single key can leave a temporary peek', () => {
  const s = fixture();
  s.key(both);
  s.pointer = { x: 960, y: 1079 };
  s.run('pollFocusPeek(1); pollFocusPeek(3000)');
  assert.equal(s.dock, false);
  s.key(both);
  s.change('focusPeek', true);
  s.key(both);
  s.run('pollFocusPeek(1); pollFocusPeek(3000)');
  s.key(dock);
  assert.equal(s.dock, true);
  assert.equal(s.run('barsSnapshot'), null);
});

test('accessible menu requests are cancellable, bounded and cache misses only', () => {
  for (const mode of ['closed', 'ready', 'timeout', 'miss', 'blurred']) {
    const s = fixture();
    s.systemTray = true;
    s.tray('unsupported');
    const worker = s.worker;
    assert.equal(worker.message.base, 'example');
    if (mode === 'closed') s.key(both);
    if (mode === 'blurred') s.blurred = true;
    if (mode === 'timeout') s.tick(1000);
    worker.emit('message', mode === 'miss' ? 'miss' : 'ready');
    if (mode === 'ready') {
      assert.equal(worker.message, 'show');
      worker.emit('message', 'sent');
      assert.equal(s.run('trayVisible'), false);
    } else assert.notEqual(worker.message, 'show');
    assert.equal(worker.killed, true);
    if (mode === 'miss' || mode === 'timeout') {
      assert.equal(s.menu[0].label, '打开「Example」');
      s.run('trayMenuOpen = false');
      s.tray('unsupported');
      assert.equal(s.worker, worker);
      assert.ok(s.menu);
    } else assert.equal(s.menu, null);
  }
});

test('manual simple preference skips all automatic tray menu requests', () => {
  const s = fixture({ preferNativeTray: false });
  s.systemTray = true;
  s.tray('opened');
  assert.ok(s.menu);
  assert.equal(s.worker, undefined);
  assert.equal(s.sent, undefined);
});

test('UIA matches only exact names on tray controls and rejects ambiguous icons', () => {
  const { matchesIcon } = require('../lib/tray-uia');
  const ui = { name: 'Example', cls: 'SystemTray.NotifyIconView', type: 50000 };
  const item = { base: 'example' };
  assert.equal(matchesIcon(item, ui), true);
  assert.equal(matchesIcon(item, { ...ui, name: 'Example 2' }), false);
  assert.equal(matchesIcon(item, { ...ui, cls: 'Taskbar.TaskListButton' }), false);
  assert.equal(matchesIcon({ ...item, multipleIcons: true }, ui), false);
});
