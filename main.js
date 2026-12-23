// DewDock —— 液态玻璃桌面壳（顶部三段胶囊状态栏 + 底部全功能放大镜 Dock）
const { app, utilityProcess, BrowserWindow, screen, ipcMain, shell, Menu, globalShortcut, dialog, nativeImage, nativeTheme, net, Notification, clipboard } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const win32 = require('./lib/win32-shell');
const { createUpdateChecker, downloadReleaseInstaller, fetchReleaseDetails } = require('./lib/updates');
const { PICKER_PAD, resolveWindowGroup, computeWinPickerBounds } = require('./lib/window-picker');
const { isShellUri, resolveRunningPin, migrateShellPins, windowMatchesShellPin } = require('./lib/shell-targets');
const {
  DISPLAY_MODES,
  getDisplaysList,
  resolveTargetDisplay,
  displayToPhysicalRect,
  checkFullscreenAcrossDisplays,
  dipRectToPhysicalOnDisplay,
} = require('./lib/display-manager');
const { reorderArray, clampInsertIndex } = require('./lib/dock-reorder');
const {
  makePinId,
  makePinnedCopyName,
  canDeletePinnedCopy,
  findPinIndex,
  reorderPinsByRef,
  resolveInsertIndexById,
  isDesktopItemPinned,
  isPathAlreadyPinned,
  atomicWriteJson,
  readJsonWithBackup,
  sanitizeLoadedConfig,
} = require('./lib/pin-store');
const { friendlyMediaSource, fetchSystemDetailsAsync, isProtectedProcessName } = require('./lib/system-details');
const { lookupNeteaseTrackLocal, parsePlayerTitle, parseLrc, findActiveLyric, readCoverDataUrl } = require('./lib/media-metadata');
const { createMediaCommandClient } = require('./lib/media-commands');
const {
  createControlCenter,
  formatBatteryLabel,
  listWifiAsync,
  connectWifiAsync,
  disconnectWifiAsync,
  listBluetoothAsync,
} = require('./lib/control-center');
const { createClipboardHistory } = require('./lib/clipboard-history');
const { computeWindowLayoutBounds } = require('./lib/window-layout');
const {
  NOTIFY_APP_PRESETS,
  DEFAULT_NOTIFY_APPS,
  sanitizeNotifyApps,
  sanitizeNotifyCustomApps,
  getActiveNotifyTargets,
  matchesTarget,
  detectWechatNotification,
  isWechatIdentifier,
} = require('./lib/wechat-notify');
// 硬件加速选项需要在 app.whenReady 前读取。
function readLowMemoryModeEarly() {
  try {
    if (!app || typeof app.getPath !== 'function') return false;
    const cfgPath = path.join(app.getPath('appData'), 'glass-dock', 'config.json');
    if (!fs.existsSync(cfgPath)) return false;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return Boolean(raw && raw.lowMemoryMode === true);
  } catch {
    return false;
  }
}

const LOW_MEMORY_MODE_ACTIVE = readLowMemoryModeEarly();
// 禁用硬件加速不保证 GPU 进程退出，实际占用以采样为准。
if (LOW_MEMORY_MODE_ACTIVE && app && typeof app.disableHardwareAcceleration === 'function') {
  try { app.disableHardwareAcceleration(); } catch {}
}
if (app && app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
  app.commandLine.appendSwitch('disable-http-cache');
  app.commandLine.appendSwitch('disk-cache-size', '1');
  app.commandLine.appendSwitch('media-cache-size', '1');
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=128');
  app.commandLine.appendSwitch('renderer-process-limit', LOW_MEMORY_MODE_ACTIVE ? '1' : '2');
}

const POPUP_IDLE_DESTROY_MS = 25000;
const popupIdleTimers = new Map();
function cancelPopupIdleDestroy(key) {
  const t = popupIdleTimers.get(key);
  if (t) {
    clearTimeout(t);
    popupIdleTimers.delete(key);
  }
}
function schedulePopupIdleDestroy(key, getWin, setWin, isActiveFn, onCleanup) {
  cancelPopupIdleDestroy(key);
  const t = setTimeout(() => {
    popupIdleTimers.delete(key);
    if (isActiveFn && isActiveFn()) return;
    const win = getWin();
    if (alive(win)) {
      try { win.destroy(); } catch {}
    }
    if (setWin) setWin(null);
    if (onCleanup) onCleanup();
  }, POPUP_IDLE_DESTROY_MS);
  popupIdleTimers.set(key, t);
}
function jpegDataUrl(img, quality = 80) {
  if (!img) return '';
  try {
    if (typeof img.toJPEG === 'function') {
      const buf = img.toJPEG(quality);
      if (buf && buf.length) return `data:image/jpeg;base64,${buf.toString('base64')}`;
    }
  } catch {}
  return typeof img.toDataURL === 'function' ? img.toDataURL() : '';
}

let notifyAlertMap = new Map(); // appId -> per-app unread/pulse/toast state
let notifyLastActiveAppId = 'wechat';
let wechatToastProc = null;
let wxIslandWin = null;
let wxIslandFallbackTimer = null;
const islandQueue = require('./lib/island-notifications').createIslandQueue();
let islandMergeTimer = null;
let islandHovered = false;
function dismissNotifyIsland() {
  clearTimeout(islandMergeTimer);
  clearTimeout(wxIslandFallbackTimer);
  islandMergeTimer = wxIslandFallbackTimer = null;
  islandHovered = false;
  islandQueue.clear();
  if (alive(wxIslandWin)) wxIslandWin.hide();
}
function islandBlocked() {
  return Boolean(barsSnapshot) || isForegroundFullscreen() ||
    (typeof sceneNotificationPolicy === 'function' && sceneNotificationPolicy() === 'silent');
}
function finishNotifyIsland(token) {
  if (!islandQueue.finish(token)) return;
  clearTimeout(wxIslandFallbackTimer);
  islandHovered = false;
  if (alive(wxIslandWin)) wxIslandWin.hide();
  if (islandQueue.size) islandMergeTimer = setTimeout(drainNotifyIsland, 220);
  else schedulePopupIdleDestroy('wxIsland', () => wxIslandWin, (v) => { wxIslandWin = v; }, () => alive(wxIslandWin) && wxIslandWin.isVisible());
}
function armIslandFallback(token, delay = 4300) {
  clearTimeout(wxIslandFallbackTimer);
  wxIslandFallbackTimer = setTimeout(() => { if (!islandHovered) finishNotifyIsland(token); }, delay);
}
const notifyAppIconCache = new Map();

function rememberNotifyAppIcon(appId, icon) {
  if (!appId || typeof icon !== 'string' || !/^data:image\//i.test(icon)) return '';
  if (notifyAppIconCache.size >= 32) notifyAppIconCache.delete(notifyAppIconCache.keys().next().value);
  notifyAppIconCache.set(appId, icon);
  return icon;
}

function getKnownWechatExePath() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const candidates = ['Weixin', 'WeChat'].flatMap(name => roots.map(dir => path.join(dir, 'Tencent', name, name + '.exe')));
  return candidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
}

function resolveNotifyAppIconSync(target) {
  if (!target || !target.id) return '';
  const cached = notifyAppIconCache.get(target.id);
  if (cached) return cached;
  const win = (runningWindows || []).find((w) => w && w.icon && matchesTarget(target, w));
  if (win && win.icon) return rememberNotifyAppIcon(target.id, win.icon);
  const tray = (trayItems || []).find((it) => it && it.icon && matchesTarget(target, it));
  if (tray && tray.icon) return rememberNotifyAppIcon(target.id, tray.icon);
  // 异步从固定项或常见安装路径预热高清图标（直接复用 icons/auto 缓存）
  Promise.resolve().then(async () => {
    try {
      let url = '';
      const matchedWin = (runningWindows || []).find((w) => w && w.exePath && matchesTarget(target, w));
      if (matchedWin) url = await iconForExe(matchedWin.exePath, target.name);
      if (!url) {
        const matchedPin = (config.pins || []).find((p) => p && p.path && matchesTarget(target, { name: p.name, exeName: p.fileName }));
        if (matchedPin) url = await iconFor(matchedPin);
      }
      if (!url && target.id === 'wechat') {
        const wxExe = getKnownWechatExePath();
        if (wxExe) url = await iconForExe(wxExe, target.name || '微信');
      }
      if (url && rememberNotifyAppIcon(target.id, url) && alive(wxIslandWin) && wxIslandWin.isVisible()) {
        wxIslandWin.webContents.send('wx-island-icon', { appId: target.id, icon: url });
      }
    } catch {}
  });
  return '';
}

function emptyAppAlertState() {
  return {
    unread: false,
    count: 0,
    pulseCount: 0,
    pulseGuardUntil: 0,
    hasExactSource: false,
    trayHint: '',
    toastCount: 0,
    toastLatestId: 0,
    readToastLatestId: 0,
    toastTitle: '',
    toastBody: '',
    lastPid: 0,
    updatedAt: 0,
  };
}

function getAppAlertState(appId) {
  const id = String(appId || 'wechat');
  if (!notifyAlertMap.has(id)) notifyAlertMap.set(id, emptyAppAlertState());
  return notifyAlertMap.get(id);
}

function buildNotifySummary(bounceAppId = '') {
  const targets = getActiveNotifyTargets(config);
  const activeApps = [];
  let primary = null;
  let primaryState = null;
  for (const t of targets) {
    const st = notifyAlertMap.get(t.id);
    if (!st || !st.unread) continue;
    const displayCount = (st.hasExactSource || st.trayHint) ? st.count : 0;
    const entry = {
      id: t.id,
      name: t.name,
      color: t.color,
      exes: t.exes,
      count: displayCount,
      updatedAt: st.updatedAt || 0,
    };
    activeApps.push(entry);
    if (!primary || t.id === bounceAppId || (!primaryState || (st.updatedAt || 0) >= (primaryState.updatedAt || 0))) {
      if (primary && primary.id === bounceAppId && t.id !== bounceAppId) continue;
      primary = entry;
      primaryState = st;
    }
  }
  const hasUnread = activeApps.length > 0 && !barsSnapshot;
  return {
    unread: hasUnread,
    count: hasUnread && primary ? primary.count : 0,
    bounce: Boolean(hasUnread && bounceAppId),
    appId: primary ? primary.id : '',
    appName: primary ? primary.name : '微信',
    color: primary ? primary.color : '#07c160',
    apps: hasUnread ? activeApps : [],
  };
}

function pushNotifySummary(bounceAppId = '', islandOverride = null) {
  const summary = buildNotifySummary(bounceAppId);
  if (summary.unread && summary.appId) notifyLastActiveAppId = summary.appId;
  if (alive(panelWin)) panelWin.webContents.send('wechat-alert', summary);
  topbarStatus.wechatAlert = summary;
  sendTopbarStatus();
  if (summary.unread && bounceAppId) {
    const target = getActiveNotifyTargets(config).find((t) => t.id === bounceAppId) || { id: summary.appId, name: summary.appName, color: summary.color };
    const st = getAppAlertState(bounceAppId);
    const displayCount = (st.hasExactSource || st.trayHint) ? st.count : 0;
    showWxIsland({
      appId: target.id,
      appName: target.name,
      color: target.color,
      icon: resolveNotifyAppIconSync(target),
      count: displayCount,
      title: (islandOverride && islandOverride.title) || st.toastTitle || target.name,
      body: (islandOverride && islandOverride.body) || st.toastBody || '收到新消息',
    });
  }
}

function writeNotifyAppsConfigFile() {
  const targets = getActiveNotifyTargets(config);
  const cfgPath = path.join(DATA_DIR, 'notify-apps.json');
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(targets.map((t) => ({
      id: t.id,
      name: t.name,
      exes: t.exes,
      titleTerms: t.titleTerms,
      aumidTerms: t.aumidTerms,
    }))), 'utf8');
    return cfgPath;
  } catch (e) {
    log('writeNotifyAppsConfigFile failed', e && e.message);
    return '';
  }
}

function restartNotifyWatcher() {
  dismissNotifyIsland();
  writeNotifyAppsConfigFile();
  const activeIds = new Set(getActiveNotifyTargets(config).map((t) => t.id));
  for (const id of Array.from(notifyAlertMap.keys())) {
    if (!activeIds.has(id)) notifyAlertMap.delete(id);
  }
  pushNotifySummary('');
  if (topbarEnabled()) {
    // 统一宿主下只需重启这 1 个 shell-watcher.ps1，即可热更新提醒应用列表
    stopMediaWatcher();
    startMediaWatcher();
  }
}

function positionWxIsland() {
  if (!alive(wxIslandWin)) return;
  const W = 390;
  const H = 88;
  if (alive(topbarWin)) {
    const tb = topbarWin.getBounds();
    const x = Math.round(tb.x + (tb.width - W) / 2);
    // 顶部栏胶囊上沿 +6、高度 36（底边在 tb.y + 42），此处贴近顶栏下沿留 6px 视觉间隙（含 CSS 4px padding-top）
    const y = Math.round(tb.y + 44);
    wxIslandWin.setBounds({ x, y, width: W, height: H }, false);
    return;
  }
  const wa = activeDisplay().workArea;
  wxIslandWin.setBounds({ x: Math.round(wa.x + (wa.width - W) / 2), y: Math.round(wa.y + 44), width: W, height: H }, false);
}

function createWxIslandWindow() {
  if (alive(wxIslandWin)) return wxIslandWin;
  wxIslandWin = new BrowserWindow({
    width: 390,
    height: 88,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  wxIslandWin.setAlwaysOnTop(true, 'screen-saver');
  wxIslandWin.loadFile(path.join(__dirname, 'renderer', 'wx-island.html'));
  wxIslandWin.on('closed', () => { wxIslandWin = null; });
  return wxIslandWin;
}

function showWxIsland(payload = {}) {
  if (IS_SELFTEST || islandBlocked()) return;
  islandQueue.enqueue(payload);
  if (islandQueue.current() || islandMergeTimer) return;
  const options = require('./lib/island-notifications').islandPolicyOptions(config, sceneNotificationPolicy());
  islandMergeTimer = setTimeout(drainNotifyIsland, options.mergeWindowMs);
}
function drainNotifyIsland() {
  islandMergeTimer = null;
  if (islandBlocked()) return dismissNotifyIsland();
  const policy = typeof sceneNotificationPolicy === 'function' ? sceneNotificationPolicy() : 'normal';
  const options = require('./lib/island-notifications').islandPolicyOptions(config, policy);
  const payload = islandQueue.next(options.privacy);
  if (!payload) return;
  cancelPopupIdleDestroy('wxIsland');
  const win = createWxIslandWindow();
  if (!alive(win)) return;
  positionWxIsland();
  const send = () => {
    if (!alive(win) || islandQueue.current()?.token !== payload.token) return;
    if (islandBlocked()) return dismissNotifyIsland();
    try {
      win.webContents.send('appearance', effectiveAppearance());
      win.webContents.send('wx-island-backdrop', resolveThemeLight(topbarLight));
      win.webContents.send('wx-island-show', {
        token: payload.token,
        appId: payload.appId || 'wechat',
        appName: payload.appName || '微信',
        color: payload.color || '#07c160',
        icon: typeof payload.icon === 'string' && /^data:image\//i.test(payload.icon) ? payload.icon : '',
        count: Math.max(0, Number(payload.count) || 0),
        title: payload.title || payload.appName || '微信',
        body: payload.body || '收到新消息',
        durationMs: 2800,
      });
      win.showInactive();
      armIslandFallback(payload.token);
    } catch (e) {
      log('showWxIsland error', e && e.message);
    }
  };
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function clearWechatAlertState(hideIsland = true, appId = '') {
  if (hideIsland) {
    if (!appId) dismissNotifyIsland();
    else {
      islandQueue.remove(appId);
      if (islandQueue.current()?.appId === appId) finishNotifyIsland(islandQueue.current().token);
    }
  }
  const ids = appId ? [appId] : Array.from(notifyAlertMap.keys());
  for (const id of ids) {
    const prev = getAppAlertState(id);
    notifyAlertMap.set(id, {
      ...prev,
      unread: false,
      count: 0,
      pulseCount: 0,
      pulseGuardUntil: 0,
      hasExactSource: false,
      trayHint: '',
      readToastLatestId: Math.max(prev.readToastLatestId, prev.toastLatestId),
    });
  }
  pushNotifySummary('');
}

function wakeWechatFromAlert(preferredAppId = '') {
  const targets = getActiveNotifyTargets(config);
  const summary = buildNotifySummary('');
  const targetId = preferredAppId || summary.appId || notifyLastActiveAppId || 'wechat';
  const target = targets.find((t) => t.id === targetId) || targets[0] || {
    id: 'wechat',
    name: '微信',
    exes: ['Weixin.exe', 'WeChat.exe'],
    titleTerms: ['微信', 'WeChat', 'Weixin'],
  };
  const st = getAppAlertState(target.id);
  const lastPid = st.lastPid || 0;
  clearWechatAlertState(true, target.id);
  const isWx = target.id === 'wechat';
  const matchedWin = (runningWindows || []).find((w) => matchesTarget(target, w));
  if (matchedWin) {
    if (matchedWin.minimized && isWx && win32.wakeWeChatFromTray(matchedWin.pid)) {
      setTimeout(pollShellState, 220);
    } else {
      win32.focusOrToggleWindow(matchedWin.id, true, false);
    }
    return;
  }
  if (lastPid) {
    if (isWx && win32.wakeWeChatFromTray(lastPid)) {
      setTimeout(pollShellState, 220);
      return;
    }
    if (!isWx && win32.focusProcessWindow(lastPid, '', true)) {
      setTimeout(pollShellState, 220);
      return;
    }
  }
  const matchedPin = (config.pins || []).find((p) => p && matchesTarget(target, { name: p.name, exeName: p.fileName }));
  if (matchedPin && matchedPin.path) {
    openOrWakePath(matchedPin.path);
    return;
  }
  const baseKey = String((target.exes && target.exes[0]) || 'weixin').replace(/\.exe$/i, '').toLowerCase();
  win32.focusProcessWindow(0, baseKey, true);
}

if (ipcMain && typeof ipcMain.on === 'function') {
  ipcMain.on('wx-island-hide', (e, token) => {
    if (isFromWin(e, wxIslandWin)) finishNotifyIsland(token);
  });
  ipcMain.on('wx-island-hover', (e, data) => {
    if (!isFromWin(e, wxIslandWin) || islandQueue.current()?.token !== data?.token) return;
    islandHovered = data.hovered === true;
    clearTimeout(wxIslandFallbackTimer);
    if (!islandHovered) armIslandFallback(data.token, 2300);
  });
  ipcMain.on('wx-island-click', (e, token) => {
    if (!isFromWin(e, wxIslandWin) || islandQueue.current()?.token !== token) return;
    const appId = islandQueue.current().appId;
    finishNotifyIsland(token);
    wakeWechatFromAlert(appId);
  });
  ipcMain.on('wx-island-dismiss', (e, token) => {
    if (!isFromWin(e, wxIslandWin) || islandQueue.current()?.token !== token) return;
    islandQueue.remove(islandQueue.current().appId);
    finishNotifyIsland(token);
  });
}
const clipboardHistory = createClipboardHistory({ maxItems: 20 });
const { createRecentHistory } = require('./lib/recent-history');
const SEARCH_HISTORY_FILE = path.join(app.getPath('appData'), 'glass-dock', 'search-history.json');
let recentInitial = [];
try { const stored = readJsonWithBackup(SEARCH_HISTORY_FILE, {fsImpl: fs}); if (Array.isArray(stored.data)) recentInitial = stored.data; } catch {}
const recentHistory = createRecentHistory({ initial: recentInitial });
function saveRecentHistory() { try { atomicWriteJson(SEARCH_HISTORY_FILE, recentHistory.snapshot(), {backup: true, fsImpl: fs}); return true; } catch { return false; } }
function recordRecentItem(item) {
  if (!item || (item.type === 'path' && (!item.path || (!isShellUri(item.path) && !fs.existsSync(item.path))))) return;
  if (recentHistory.record(item)) {
    saveRecentHistory();
    if (item.type === 'path' && [3,5].includes(config.dockRecentCount)) scheduleRefresh();
  }
}
let lastClipboardText = '';
function sampleClipboardText() {
  if (clipboardHistory.isPaused()) return;
  try {
    const txt = clipboard && typeof clipboard.readText === 'function' ? clipboard.readText() : '';
    if (txt && txt !== lastClipboardText) {
      lastClipboardText = txt.length <= 4000 ? txt : '';
      clipboardHistory.add(txt);
    }
  } catch {}
}
setInterval(sampleClipboardText, 1600);
const { formatDateKey, normalizeReminders, addReminder, toggleReminder, deleteReminder, markRemindersNotified, dueRemindersForNow, editReminder, snoozeReminder, remindersForDate, validDateKey, missedRemindersDuringFocus } = require('./lib/calendar');
const { searchItems } = require('./lib/search-engine');
const {
  DEFAULT_SHORTCUTS,
  getAppearanceConfig,
  validateShortcutChange,
  sanitizeImportedConfig,
} = require('./lib/settings-schema');
const { createWindhawkIntegration } = require('./lib/windhawk-integration');
const { publishTheme, getThemePath: getWindhawkThemePath } = require('./lib/windhawk-bridge');

// 统一用户数据目录与 Windows Toast AppUserModelId，确保安装版与便携版配置及通知身份一致
try { app.setPath('userData', path.join(app.getPath('appData'), 'glass-dock')); } catch {}
try { if (typeof app.setAppUserModelId === 'function') app.setAppUserModelId('com.bbing.glassdock'); } catch {}

const IS_SELFTEST = process.argv.includes('--selftest') || process.argv.includes('--selftest-topbar') || process.argv.includes('--selftest-tray') || process.argv.includes('--selftest-picker');
if (!IS_SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// ---------- 路径与配置 ----------
const USER_DESKTOP = app.getPath('desktop');
const PUBLIC_DESKTOP = path.join(process.env.PUBLIC || path.resolve(USER_DESKTOP, '..', '..', 'Public'), 'Desktop');
const DATA_DIR = app.getPath('userData');
const PIN_DIR = path.join(DATA_DIR, 'pinned');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const WINHAWK_THEME_PATH = getWindhawkThemePath(DATA_DIR);
const IS_SAFE_STYLE = process.argv.includes('--safe-style');
const windhawk = createWindhawkIntegration({ dataDir: DATA_DIR });

const DEFAULT_PINS = ['飞书', '腾讯会议', '百度网盘', 'Steam', '雷神加速器', '暴雪战网'];
const DEFAULT_CONFIG = {
  pins: [],
  initialized: false,
  checkUpdates: true,
  shortcut: 'Alt+Q',
  topbarShortcut: 'Alt+Shift+Q',
  focusPeek: false,
  preferNativeTray: true,
  bothBarsShortcut: 'Ctrl+Alt+Q',
  searchShortcut: 'Alt+Space',
  hotZoneWidth: 320, // 底部感应区宽度
  dwellMs: 200, // 鼠标停留多久后展开
  includePublicDesktop: true,
  topbarEnabled: true, // 方案 3A：顶部居中全能液态玻璃灵动岛
  topbarLayer: 'always', // 顶栏层级：'always'(始终置顶) | 'normal'(退到窗口后方，碰顶浮出) | 'desktop'(仅桌面显示)
  topbarExcludedApps: [], // 按应用单独不置顶列表（进程名小写或应用名）
  reserveTopWorkArea: false, // 居中灵动岛不遮挡左右两角，默认不挤占顶部工作区
  hideNativeTaskbar: true, // 隐藏 Windows 原生任务栏并扩展底部工作区触底（退出时自动恢复）
  dockAlwaysVisible: true, // 底部 Dock 智能常驻（窗口最大化或遮挡时自动隐藏）
  displayMode: 'primary', // 多显示器策略：'primary' | 'follow-cursor' | 'selected'
  selectedDisplayId: 0, // 指定显示器 ID（displayMode === 'selected' 时生效）
  suppressOnAnyFullscreen: true, // 任意显示器全屏时自动避让两栏
  iconSize: 48,
  tileGap: 4,
  magnifierEnabled: true,
  glassStrength: 'standard',
  themeMode: 'auto',
  accentColor: 'blue',
  topbarDensity: 'standard',
  quickNight: true, quickPower: true, quickSnip: true,
  linkedBrightness: false, brightnessPreset: [],
  controlTiles: [
    { id: 'wifi', visible: true },
    { id: 'bt', visible: true },
    { id: 'focus', visible: true },
    { id: 'taskbar', visible: true },
  ],
  onboardingDone: false,
  lowMemoryMode: false, // 低内存模式：禁用 GPU 硬件加速并合并渲染进程（重启生效）
  notifyApps: [...DEFAULT_NOTIFY_APPS], // 灵动岛消息提醒预设应用列表（默认仅微信）
  notifyCustomApps: [], // 自定义消息提醒进程列表 [{ exe, name }]
  windhawkStyleEnabled: false, // 系统样式总开关，默认关闭
  windhawkStartMenu: true, // 系统样式目标：开始菜单
  windhawkExplorer: true, // 系统样式目标：文件资源管理器
};

// 布局常量（与 panel.css / topbar.css 保持一致）
const PANEL_H = 84; // 隐藏应用名称后进一步压缩（60px 图块 + 上下各 12px 留白）
const PANEL_R = 40; // 椭圆胶囊大圆角
const WIN_PAD = 18; // 透明窗口四周留白，完整承接椭圆胶囊的外阴影，无任何矩形截断
const PAD_X = 26;
const STRIDE = 76; // 72 宽图块 + 4 间距
const DIVIDER = 25;
const BOTTOM_GAP = 10; // 面板与底边的间距
const BOTTOM_LIFT = 15; // 原生任务栏存在时抬起的高度
const HANDLE_W = 160;
const HANDLE_H = 12;
const TOPBAR_H = 68; // 6px 上边距 + 36px 灵动岛 + 26px 外阴影留白
const TOPBAR_MAX_W = 1180; // 仅覆盖居中胶囊展开区与阴影，避免 2K/4K 整屏宽透明 SwapChain 占用显存

let configNeedsSave = false;
let config = loadConfig();
const { presets: scenePresets, resolveScene, sanitizeScenes } = require('./lib/scenes');
let sceneSettings = sanitizeScenes(config.scenes);
let sceneId = sceneSettings.base;
let focusDeadline = 0;
let focusTimer = null;
const activeScene = () => scenePresets[sceneId];
const sceneNotificationPolicy = () => activeScene().notify;
const smartDock = () => activeScene().dock ?? config.dockAlwaysVisible;
function effectiveAppearance() {
  const base = getAppearanceConfig(config);
  const scene = activeScene();
  return { ...base, topbarDensity: scene.density || base.topbarDensity,
    magnifierEnabled: base.magnifierEnabled && scene.motion !== 'off', motion: scene.motion || 'normal' };
}
function syncScene() {
  const next = resolveScene(sceneSettings, fgAppKey());
  if (sceneId === next) return;
  sceneId = next;
  dismissNotifyIsland();
  if (activeScene().hide) {
    hidePanel({ immediate: true });
    hideHandleWindow();
    if (sysinfoVisible) hideSysinfoPopup();
    if (controlVisible) hideControlPopup();
  }
  pushAppearance();
  applyTopbarLayerNow();
  syncWorkArea();
  notifySettings();
}
function startTimedFocus(minutes) {
  if (barsSnapshot || !Number.isInteger(minutes) || minutes < 1 || minutes > 720) return;
  toggleBothBars();
  if (!barsSnapshot) return;
  focusDeadline = Date.now() + minutes * 60000;
  focusTimer = setTimeout(checkFocusDeadline, minutes * 60000);
}
function checkFocusDeadline() {
  if (focusDeadline && Date.now() >= focusDeadline && barsSnapshot) toggleBothBars();
}
const updates = createUpdateChecker({
  version: app.getVersion(), fetch: (...args) => net.fetch(...args),
  enableCurlFallback: true,
  show: options => dialog.showMessageBox(options), open: url => shell.openExternal(url),
  enabled: () => config.checkUpdates && !isForegroundFullscreen(),
  previous: () => config.lastUpdatePrompt,
  remember: tag => { config.lastUpdatePrompt = tag; saveConfig(); },
  onUpdateFound: tag => { latestUpdateTag = tag || ''; notifySettings(); },
  download: tag => startInAppUpdateDownload(tag),
  showUpdateDialog: (tag, opts) => openUpdateDialog(tag, opts),
  isPortable: () => Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
});
// 调试日志（仅 --selftest / --trace-log 时写入）
const DEBUG = process.argv.includes('--selftest') || process.argv.includes('--trace-log');
function log(...a) {
  if (!DEBUG) return;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.appendFileSync(path.join(DATA_DIR, 'debug.log'), new Date().toISOString() + ' ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n');
}
log('start', process.argv.slice(1));
let panelWin = null;
let handleWin = null;
let topbarWin = null;
let trayWin = null;
let trayVisible = false;
let trayLastHiddenAt = 0;
let trayItems = [];
let trayCacheReady = false;
let trayExitTimer = null;
let trayScanPromise = null;
let trayWarmTimer = null;
let trayLight = false;
let trayBackdropImg = '';
let trayMenuOpen = false;
let processDialogOpen = false;
let winPickerWin = null;
let winPickerVisible = false;
let winPickerPinned = false;
let winPickerGroupKey = '';
let winPickerData = null;
let winPickerCardRect = null;
let winPickerTriggerRect = null;
let winPickerBridgeRect = null;
let winPickerAnchorScreenX = 0;
let winPickerHoverTimer = null;
let winPickerHideTimer = null;
let winPickerLeaveStart = 0;
let winPickerSeq = 0;
let winPickerLastOpenedAt = 0;
let winPickerLight = false;
let visible = false;
let menuOpen = false;
let topbarMenuOpen = false;
let animTimer = null;
let armed = false; // 光标进过面板才允许自动收起
let reducedMotion = false;
let handleDwelling = false;
let hotZoneArmed = true; // 底部热区是否允许再次呼出底栏（点击图标收起后需鼠标离开热区才重新允许）
let suppressUntil = 0; // 点击图标后的短暂抑制期，避免底栏「收起→立刻弹回」（整条底栏会放大一遍）
let state = { pins: [], desk: [] };
let runningWindows = [];
let windowsPayload = { pinsRunning: {}, unpinned: [] };
let lastWinSig = '';
let lastFgApp = { name: '桌面', title: '', exePath: '', icon: '' };
let topbarStatus = {
  fg: lastFgApp,
  ime: '中',
  cpuMem: { cpu: 0, mem: 0 },
  online: true,
  battery: { hasBattery: false, percent: 100, charging: false },
  nativeTaskbarHidden: false,
  dockVisible: false,
  trayVisible: false,
  showCenter: true,
  media: { playing: false, title: '', artist: '' },
};
let mediaProc = null;
let mediaStopping = false;
let mediaRetryTimer = null;
let mediaRetryCount = 0;
let mediaState = { playing: false, title: '', artist: '' };
let mediaGraceUntil = 0; // 点击播放/暂停后的短暂宽限期，避免音频淡出瞬间图标回弹
let topbarRects = [];
let topbarInteractive = false;
let topbarOnTopState = null; // 首次显示也要设置正确的置顶层级
let topbarPeek = false;
let topbarPeekLeaveAt = 0;
let topbarLight = false;
let topbarBackdropImg = '';
let shellTimer = null;
let topbarBgTimer = null;
let lastDockedAutoHide = false;
let manualHidden = false; // Esc 临时收起，触底可以恢复
let manualReveal = false; // Alt+Q 主动呼出后保持显示，直到鼠标进入后再离开或手动收起
let dockSuppressed = false; // 快捷键隐藏，禁止自动唤起
let topbarSuppressed = false;
let barsSnapshot = null;
let focusPeekStart = 0;
let focusPeeking = false;
let settingsWin = null;
let trayPopupSeq = 0;
const barShortcuts = [
  { key: 'shortcut', label: '切换底栏', toggle: toggleDock, isBarToggle: true },
  { key: 'topbarShortcut', label: '切换顶栏', toggle: toggleTopbar, isBarToggle: true },
  { key: 'bothBarsShortcut', label: '专注模式', toggle: toggleBothBars, isBarToggle: true },
  { key: 'searchShortcut', label: '全局搜索', toggle: () => toggleSearchPopup(), isBarToggle: false },
];
let prevOverlapState = false;
let overlapClearAt = 0; // 遮挡刚解除的时刻，用于防抖（切到小弹窗时不立刻弹底栏）
let overlapFromWindow = false; // 上次遮挡来自窗口（非全屏），只对这种情况防抖
const OVERLAP_CLEAR_MS = 450;
const BUTTON_DWELL_MS = 900; // 按住鼠标时需更长停留才唤出（仍支持拖文件到底栏）
let topbarHoverSent = false;
let isOnDesktopNow = false;
let prevDesktopState = false;

function loadConfig() {
  try {
    const { data, recoveredFromBackup } = readJsonWithBackup(CONFIG_FILE, { fsImpl: fs });
    if (!data) return { ...DEFAULT_CONFIG };
    const { config: loaded, repaired } = sanitizeLoadedConfig(data, DEFAULT_CONFIG);
    const migrated = migrateShellPins(loaded.pins);
    if (migrated.changed) {
      loaded.pins = migrated.pins;
      configNeedsSave = true;
    }
    if (recoveredFromBackup || repaired) {
      configNeedsSave = true;
    }
    return loaded;
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

// 微软商店（WindowsApps）应用升级后版本号目录会变化，自动把失效的固定项迁移到新版路径并去重
function repairWindowsAppsPinsAsync() {
  const re = /^([a-z]:\\program files\\windowsapps\\)([^_\\]+)_[^_\\]+_([^\\]+)\\(.+)$/i;
  const broken = (config.pins || []).filter((p) => p && !isShellUri(p.path) && re.test(p.path) && !fs.existsSync(p.path));
  if (!broken.length) return;
  const pkgNames = Array.from(new Set(broken.map((p) => re.exec(p.path)[2])));
  const ps = `$names = @(${pkgNames.map((n) => `'${n.replace(/'/g, "''")}'`).join(',')}); Get-AppxPackage | Where-Object { $names -contains $_.Name } | Select-Object Name,InstallLocation | ConvertTo-Json -Compress`;
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
    if (err || !stdout) return;
    try {
      const parsed = JSON.parse(stdout.trim());
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const byName = new Map(list.filter((x) => x && x.Name && x.InstallLocation).map((x) => [x.Name.toLowerCase(), x.InstallLocation]));
      let changed = false;
      const seenPaths = new Set((config.pins || []).filter((p) => p && (isShellUri(p.path) || fs.existsSync(p.path))).map((p) => p.path.toLowerCase()));
      const nextPins = [];
      for (const p of (config.pins || [])) {
        if (!p || isShellUri(p.path) || fs.existsSync(p.path)) { nextPins.push(p); continue; }
        const m = re.exec(p.path);
        const loc = m ? byName.get(m[2].toLowerCase()) : '';
        if (!loc) { nextPins.push(p); continue; }
        const nextPath = path.join(loc, m[4]);
        if (!fs.existsSync(nextPath)) { nextPins.push(p); continue; }
        changed = true;
        if (seenPaths.has(nextPath.toLowerCase())) continue; // 新版已固定则移除重复旧项
        seenPaths.add(nextPath.toLowerCase());
        nextPins.push({ ...p, path: nextPath, sourcePath: nextPath });
      }
      if (changed) {
        config.pins = nextPins;
        saveConfig();
        scheduleRefresh();
        log('repaired WindowsApps pins');
      }
    } catch {}
  });
}
function saveConfig() {
  atomicWriteJson(CONFIG_FILE, config, { backup: true, fsImpl: fs });
}

// ---------- 全屏检测（精准区分真正的全屏游戏/F11全屏视频 vs 普通最大化触底窗口） ----------
let isForegroundFullscreen = () => false;
try {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  const GetForegroundWindow = user32.func('__stdcall', 'GetForegroundWindow', 'void *', []);
  const GetWindowRect = user32.func('__stdcall', 'GetWindowRect', 'int', ['void *', koffi.out(koffi.pointer(RECT))]);
  const GetClassNameW = user32.func('__stdcall', 'GetClassNameW', 'int', ['void *', 'void *', 'int']);
  const IsZoomed = user32.func('__stdcall', 'IsZoomed', 'int', ['void *']);
  const GetWindowLongW = user32.func('__stdcall', 'GetWindowLongW', 'int32', ['void *', 'int']);
  const GetWindowThreadProcessId = user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['void *', koffi.out(koffi.pointer('uint32'))]);
  const IGNORE = new Set([
    'Progman',
    'WorkerW',
    'Shell_TrayWnd',
    'Shell_SecondaryTrayWnd',
    'SHELLDLL_DefView',
    'SysListView32',
    'Windows.UI.Core.CoreWindow',
    'DummyDWMListenerWindow',
    'MultitaskingViewFrame',
    'ForegroundStaging',
    'Xaml_WindowedPopupClass',
  ]);
  isForegroundFullscreen = () => {
    const h = GetForegroundWindow();
    if (!h) return false;
    const pidOut = [0];
    GetWindowThreadProcessId(h, pidOut);
    if (pidOut[0] === process.pid) return false;
    const buf = Buffer.alloc(512);
    const n = GetClassNameW(h, buf, 256);
    if (IGNORE.has(buf.toString('utf16le', 0, n * 2))) return false;
    // 普通最大化窗口（上下已触边铺满）不是全屏游戏/视频，顶栏必须保持显示！
    if (IsZoomed(h)) return false;
    const style = GetWindowLongW(h, -16); // GWL_STYLE
    const hasCaption = (style & 0x00c00000) === 0x00c00000; // WS_CAPTION
    const hasThickFrame = (style & 0x00040000) !== 0;       // WS_THICKFRAME
    if (hasCaption && hasThickFrame) return false;
    const r = {};
    if (!GetWindowRect(h, r)) return false;
    return checkFullscreenAcrossDisplays(r, screen, activeDisplay(), {
      suppressOnAnyFullscreen: config.suppressOnAnyFullscreen !== false,
    });
  };
} catch (e) {
  console.warn('全屏检测不可用：', e.message);
}

// ---------- 桌面扫描 ----------
const SKIP = new Set(['desktop.ini', 'thumbs.db', '.dsh-tmp']);

// 隐藏/系统文件不显示（和资源管理器默认行为一致）
let isHidden = () => false;
try {
  const koffi = require('koffi');
  const kernel32 = koffi.load('kernel32.dll');
  const GetFileAttributesW = kernel32.func('__stdcall', 'GetFileAttributesW', 'uint32', ['str16']);
  isHidden = (p) => {
    const a = GetFileAttributesW(p);
    return a !== 0xffffffff && (a & 0x6) !== 0; // HIDDEN | SYSTEM
  };
} catch {}

function kindOf(full, isDir) {
  if (isDir) return 'folder';
  const ext = path.extname(full).toLowerCase();
  if (['.lnk', '.url', '.exe', '.appref-ms'].includes(ext)) return 'app';
  return 'file';
}
function displayName(fileName, kind) {
  if (kind === 'folder') return fileName;
  const ext = path.extname(fileName).toLowerCase();
  return ['.lnk', '.url', '.appref-ms'].includes(ext) ? fileName.slice(0, -ext.length) : fileName;
}

function scanDir(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (SKIP.has(e.name.toLowerCase()) || e.name.startsWith('~$')) continue;
    const full = path.join(dir, e.name);
    if (isHidden(full)) continue;
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    const kind = kindOf(full, st.isDirectory());
    out.push({ name: displayName(e.name, kind), fileName: e.name, path: full, kind, time: st.birthtimeMs || st.ctimeMs, mtime: st.mtimeMs });
  }
  return out;
}

function scanDesktop() {
  let items = scanDir(USER_DESKTOP);
  if (config.includePublicDesktop) {
    const names = new Set(items.map((i) => i.fileName.toLowerCase()));
    items = items.concat(scanDir(PUBLIC_DESKTOP).filter((i) => !names.has(i.fileName.toLowerCase())));
  }
  items = items.filter((i) => !isDesktopItemPinned(i, config.pins, PIN_DIR));
  // 文件夹在前，其余按新建时间倒序（新东西排最前面）
  const rank = (i) => (i.kind === 'folder' ? 0 : 1);
  items.sort((a, b) => rank(a) - rank(b) || b.time - a.time);
  return items;
}

// ---------- 固定项 ----------
function pinItem(item, insertIndex = -1, persist = true) {
  fs.mkdirSync(PIN_DIR, { recursive: true });
  const ext = path.extname(item.path).toLowerCase();
  const sourcePath = item.sourcePath || item.path;
  let target = item.path;
  // 快捷方式按路径哈希命名复制到程序目录，防止同名快捷方式互相覆盖
  if (['.lnk', '.url', '.appref-ms'].includes(ext)) {
    const copyName = makePinnedCopyName(item.fileName, sourcePath);
    target = path.join(PIN_DIR, copyName);
    if (path.resolve(item.path).toLowerCase() !== path.resolve(target).toLowerCase()) {
      fs.copyFileSync(item.path, target);
    }
  }
  const existingIds = new Set(config.pins.map((p) => p && p.id).filter(Boolean));
  const entry = {
    id: makePinId({ name: item.name, path: target, sourcePath }, existingIds),
    name: item.name,
    fileName: item.fileName,
    path: target,
    sourcePath,
    kind: item.kind,
  };
  const idx = insertIndex >= 0 ? clampInsertIndex(insertIndex, config.pins.length) : config.pins.length;
  config.pins.splice(idx, 0, entry);
  if (persist) saveConfig();
}
function pinPathAt(filePath, insertIndex = -1, persist = true) {
  const raw = String(filePath || '').trim();
  if (!raw) return false;
  if (isShellUri(raw)) {
    if (isPathAlreadyPinned(raw, config.pins)) return false;
    pinItem({ name: '回收站', fileName: raw, path: raw, kind: 'recyclebin' }, insertIndex, persist);
    return true;
  }
  try {
    if (!fs.existsSync(raw)) return false;
    const st = fs.statSync(raw);
    const fileName = path.basename(raw);
    const kind = kindOf(raw, st.isDirectory());
    const name = displayName(fileName, kind);
    if (isPathAlreadyPinned(raw, config.pins)) return false;
    pinItem({ name, fileName, path: raw, kind }, insertIndex, persist);
    return true;
  } catch {
    return false;
  }
}
function unpinItem(ref) {
  const idx = findPinIndex(config.pins, ref);
  if (idx < 0 || idx >= config.pins.length) return false;
  const [p] = config.pins.splice(idx, 1);
  if (p && canDeletePinnedCopy(config.pins, p, PIN_DIR)) {
    fs.rmSync(p.path, { force: true });
  }
  saveConfig();
  return true;
}
// 递归收集开始菜单里的快捷方式（桌面上已删掉的软件也能找到）
function scanStartMenu() {
  const roots = [
    path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.ProgramData || path.join(path.parse(USER_DESKTOP).root, 'ProgramData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ];
  const out = [];
  const walk = (dir, depth) => {
    for (const i of scanDir(dir)) {
      if (i.kind === 'folder') depth < 2 && walk(i.path, depth + 1);
      else if (i.fileName.toLowerCase().endsWith('.lnk')) out.push(i);
    }
  };
  roots.forEach((r) => walk(r, 0));
  return out;
}

function initDefaultPins() {
  if (config.initialized) return;
  const all = scanDir(USER_DESKTOP).concat(scanDir(PUBLIC_DESKTOP), scanStartMenu());
  for (const name of DEFAULT_PINS) {
    const hit = all.find((i) => i.name === name);
    if (hit) pinItem(hit);
  }
  config.initialized = true;
  saveConfig();
}

// ---------- 图标 ----------
const { iconFor, iconForExe, read: readIcon } = require('./lib/icons').createIcons({
  dir: path.join(DATA_DIR, 'icons'), app, shell, nativeImage, onReady: scheduleRefresh,
});

let refreshSequence = 0;
async function refresh() {
  const sequence = ++refreshSequence;
  const pins = config.pins.map((p) => ({ ...p, missing: !isShellUri(p.path) && !fs.existsSync(p.path) }));
  const desk = scanDesktop();
  const withIcon = async (list) => Promise.all(list.map(async (i) => ({ id: i.id || '', name: i.customName || i.name, path: i.path, kind: i.kind, group: i.group || '', missing: Boolean(i.missing), icon: i.customIcon || (i.missing ? '' : await iconFor(i)) })));
  const recent = [];
  if ([3,5].includes(config.dockRecentCount)) {
    for (const item of recentHistory.list(100)) {
      if (item.type !== 'path' || !item.path || isPathAlreadyPinned(item.path, pins)) continue;
      try {
        const stat = await fs.promises.stat(item.path);
        if (sequence !== refreshSequence) return;
        recent.push({ name:item.title || path.basename(item.path), path:item.path, kind:kindOf(item.path,stat.isDirectory()) });
      } catch { continue; }
      if (recent.length >= config.dockRecentCount) break;
    }
  }
  const [nextPins, nextDesk, nextRecent] = await Promise.all([withIcon(pins),withIcon(desk),withIcon(recent)]);
  if (sequence !== refreshSequence) return;
  state = { pins:nextPins, desk:nextDesk, recent:nextRecent };
  log('refresh', desk.map((d) => d.name));
  layoutPanel();
  if (alive(panelWin)) panelWin.webContents.send('state', state);
}

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 300);
}
function watchDesktops() {
  for (const dir of [USER_DESKTOP, PUBLIC_DESKTOP]) {
    try {
      fs.watch(dir, scheduleRefresh);
    } catch (e) {
      console.warn('无法监听', dir, e.message);
    }
  }
}

// ---------- 窗口布局 ----------
let activeDisplayCursor = null;
function activeDisplay() {
  return resolveTargetDisplay(screen, config, activeDisplayCursor);
}
function workArea() {
  return activeDisplay().workArea;
}
function dockArea() {
  const d = activeDisplay();
  return win32.isNativeTaskbarHidden() ? d.bounds : d.workArea;
}
function panelSize() {
  const wa = dockArea();
  // 按当前屏幕分辨率自适应固定宽度：大屏上限 1320px，拔掉外接屏等小屏时最多占 86%（左右留出呼吸边距）
  const maxW = Math.max(480, wa.width - 56);
  const target = wa.width >= 1800 ? wa.width * 0.72 : wa.width * 0.86;
  const width = Math.round(Math.min(maxW, Math.min(1320, Math.max(880, target))));
  return { width, height: PANEL_H };
}
function panelTarget() {
  const wa = dockArea();
  const { width, height } = panelSize();
  const lift = win32.isNativeTaskbarHidden() ? 4 : BOTTOM_LIFT;
  // 返回包含外阴影留白（WIN_PAD）的透明窗口整体矩形，使胶囊本体仍对齐原位置
  return {
    x: Math.round(wa.x + (wa.width - width) / 2) - WIN_PAD,
    y: wa.y + wa.height - height - BOTTOM_GAP - lift - WIN_PAD,
    width: width + WIN_PAD * 2,
    height: height + WIN_PAD * 2,
  };
}
function alive(w) {
  return Boolean(w && !w.isDestroyed());
}

// ---------- 运行中窗口图标与系统状态轮询 ----------
const EXE_KEY_ALIASES = {
  steamwebhelper: 'steam',
  wechat: 'weixin',
  'battle.net launcher': 'battle.net',
};

function normalizeExeKey(p) {
  if (!p) return '';
  const b = path.basename(p, path.extname(p)).toLowerCase();
  return EXE_KEY_ALIASES[b] || b;
}

const pinExeKeyCache = new Map();
function pinExeKey(pin) {
  if (!pin || !pin.path || isShellUri(pin.path)) return '';
  if (pinExeKeyCache.has(pin.path)) return pinExeKeyCache.get(pin.path);
  let target = pin.path;
  if (path.extname(pin.path).toLowerCase() === '.lnk') {
    try {
      const link = shell.readShortcutLink(pin.path);
      if (link && link.target) target = link.target;
    } catch {}
  }
  const key = normalizeExeKey(target);
  pinExeKeyCache.set(pin.path, key);
  return key;
}

// 把运行中窗口按应用分组，并拆分为：常用原位高亮映射 + 未固定的中间运行区（同类多窗口合并为 1 个带数量角标的图标）
function splitRunningWindows(wins) {
  const pins = state.pins || [];
  const pinKeys = pins.map((p) => ({
    isShell: isShellUri(p.path),
    exeKey: pinExeKey(p),
    nameLower: isShellUri(p.path) ? '' : String(p.name || '').toLowerCase(),
  }));

  const pinBuckets = new Map(); // pinIdx -> wins[]
  const unpinnedBuckets = new Map(); // groupKey -> wins[]

  for (const w of wins) {
    const wKey = normalizeExeKey(w.exePath);
    const wName = String(w.name || '').toLowerCase();
    let matchIdx = pins.findIndex((p) => windowMatchesShellPin(p, w));
    if (matchIdx === -1) {
      matchIdx = pinKeys.findIndex(
        (pk) => !pk.isShell && ((pk.exeKey && wKey && pk.exeKey === wKey) || (pk.nameLower && wName && pk.nameLower === wName))
      );
    }
    if (matchIdx !== -1) {
      if (!pinBuckets.has(matchIdx)) pinBuckets.set(matchIdx, []);
      pinBuckets.get(matchIdx).push(w);
    } else {
      const gKey = wKey || wName || w.id;
      if (!unpinnedBuckets.has(gKey)) unpinnedBuckets.set(gKey, []);
      unpinnedBuckets.get(gKey).push(w);
    }
  }

  const pickBest = (list) => list.find((w) => w.active) || list.find((w) => !w.minimized) || list[0];

  const pinsRunning = {};
  for (const [idx, list] of pinBuckets) {
    const best = pickBest(list);
    const exeKey = normalizeExeKey(best.exePath);
    pinsRunning[idx] = {
      id: best.id,
      ids: list.map((w) => w.id),
      windows: list.map((w) => ({ id: w.id, title: w.title || w.name, active: Boolean(w.active), minimized: Boolean(w.minimized) })),
      count: list.length,
      name: best.name,
      exeKey,
      icon: best.icon,
      active: list.some((w) => w.active),
      minimized: list.every((w) => w.minimized),
      title: list.length > 1 ? list.map((w) => w.title || w.name).join('\n') : (best.title || best.name),
    };
  }

  const unpinned = [];
  for (const [gKey, list] of unpinnedBuckets) {
    const best = pickBest(list);
    const exeKey = normalizeExeKey(best.exePath);
    const shortExplorer = list.length === 1 && exeKey === 'explorer' && best.title
      ? best.title.replace(/\s*-\s*文件资源管理器$/i, '').trim().slice(0, 14) || best.name
      : best.name;
    unpinned.push({
      id: best.id,
      groupKey: gKey,
      exeKey,
      appName: best.name,
      ids: list.map((w) => w.id),
      windows: list.map((w) => ({ id: w.id, title: w.title || w.name, active: Boolean(w.active), minimized: Boolean(w.minimized) })),
      count: list.length,
      name: shortExplorer,
      title: list.length > 1 ? list.map((w) => w.title || w.name).join('\n') : (best.title || best.name),
      exePath: best.exePath,
      icon: best.icon,
      active: list.some((w) => w.active),
      minimized: list.every((w) => w.minimized),
    });
  }

  return { pinsRunning, unpinned };
}

let shellTickCount = 0;

// 网络连通性：Chromium 在 Windows 上走 NLM 的 IsConnectedToInternet 判定，
// 所以「Wi-Fi 连着但上不了网」也会返回 false，和系统托盘的断网观念一致
function isNetworkOnline() {
  try {
    return net.isOnline();
  } catch {
    return true;
  }
}

// 网络状态：是否联网 + 联网方式（有线/无线），供顶栏切换网络图标
function networkState() {
  if (!isNetworkOnline()) return { online: false, netKind: 'none' };
  let kind = 'wifi';
  try {
    kind = win32.getNetworkKind();
  } catch {
    kind = 'wifi';
  }
  return { online: true, netKind: kind === 'ethernet' || kind === 'wifi' ? kind : 'none' };
}

let shellPollInFlight = false;
let shellPollQueued = false;
let shellPollSeq = 0;

async function pollShellState() {
  if (activeScene().hide || (dockSuppressed && !topbarEnabled() && !focusPeeking)) {
    // Hidden scenes only need to detect a foreground change. Continue sampling the
    // scene during timed focus so returning to a game never flashes either bar.
    if (sceneSettings.rules.length) {
      try {
        const fg = win32.getForegroundApp(process.pid);
        if (fg && fgAppKey(fg) !== fgAppKey()) {
          lastFgApp = { ...fg, icon:'' };
          syncScene();
        }
      } catch (err) { log('scene foreground',err.message); }
    }
    if (activeScene().hide || (dockSuppressed && !topbarEnabled() && !focusPeeking)) return;
  }
  if (shellPollInFlight) {
    shellPollQueued = true;
    return;
  }
  shellPollInFlight = true;
  const mySeq = ++shellPollSeq;
  shellTickCount++;
  try {
    const rawWins = win32.listRunningWindows(process.pid);
    const enriched = await Promise.all(
      rawWins.map(async (w) => ({
        ...w,
        icon: await iconForExe(w.exePath, w.name),
      }))
    );
    if (mySeq !== shellPollSeq) return;
    runningWindows = enriched;
    const nextPayload = splitRunningWindows(enriched);
    const sig =
      JSON.stringify(nextPayload.pinsRunning) +
      '||' +
      nextPayload.unpinned.map((w) => `${w.id}|${w.count}|${w.active ? 1 : 0}|${w.minimized ? 1 : 0}|${w.name}|${w.title}`).join(';;');
    // 高清图标可能晚于窗口到达。直接比较缓存值，避免轮询时把整张 PNG 拼进签名。
    if (sig !== lastWinSig || nextPayload.unpinned.some((w, i) => w.icon !== windowsPayload.unpinned[i]?.icon)) {
      lastWinSig = sig;
      windowsPayload = nextPayload;
      if (alive(panelWin)) panelWin.webContents.send('windows', windowsPayload);
      if (winPickerVisible) syncWinPickerLive();
      refreshDockBackdrop();
    }
    const targets = getActiveNotifyTargets(config);
    const safeTray = Array.isArray(trayItems) ? trayItems : [];
    const nowTs = Date.now();
    let anyChanged = false;
    let bounceAppId = '';
    for (const target of targets) {
      const prev = getAppAlertState(target.id);
      const inPulseGuard = nowTs < (prev.pulseGuardUntil || 0);
      const res = detectWechatNotification({
        windows: inPulseGuard ? [] : enriched,
        trayItems: safeTray,
        prevCount: prev.count,
        prevUnread: prev.unread,
        prevTrayHint: prev.trayHint,
        toastCount: prev.toastCount,
        toastLatestId: prev.toastLatestId,
        prevToastLatestId: prev.toastLatestId,
        readToastLatestId: prev.readToastLatestId,
        pulseCount: prev.pulseCount,
        target,
      });
      if (res.changed || res.shouldBounce || res.readToastLatestId !== prev.readToastLatestId) {
        const hasExact = res.unread && Boolean(prev.hasExactSource || res.trayHint);
        notifyAlertMap.set(target.id, {
          ...prev,
          unread: res.unread,
          count: res.count,
          pulseCount: res.unread ? prev.pulseCount : 0,
          hasExactSource: res.unread ? prev.hasExactSource : false,
          trayHint: res.trayHint,
          readToastLatestId: res.readToastLatestId,
          updatedAt: res.unread ? (res.shouldBounce ? nowTs : (prev.updatedAt || nowTs)) : 0,
        });
        anyChanged = true;
        if (res.shouldBounce && !bounceAppId) bounceAppId = target.id;
      }
    }
    if (anyChanged) {
      pushNotifySummary(bounceAppId);
    }
  } catch (e) {
    log('listRunningWindows error', e.message);
  }

  try {
    const fg = win32.getForegroundApp(process.pid);
    if (fg) {
      const prevKey = fgAppKey();
      lastFgApp = {
        name: fg.name || '桌面',
        title: fg.title || '',
        exePath: fg.exePath || '',
        isDesktop: Boolean(fg.isDesktop),
        icon: fg.exePath ? await iconForExe(fg.exePath) : '',
      };
      syncScene();
      if (fgAppKey() !== prevKey) {
        applyTopbarLayerNow();
        refreshDockBackdrop();
      }
    }
  } catch (e) {
    log('getForegroundApp error', e.message);
  }
  if (topbarEnabled() && !activeScene().hide) refreshTopbarStatus();
  shellPollInFlight = false;
  if (shellPollQueued) {
    shellPollQueued = false;
    setImmediate(() => { pollShellState(); });
  }
}

const coverDataCache = new Map(); // picUrl -> dataUrl
const coverFailAt = new Map(); // picUrl -> timestamp
const coverInFlight = new Set();
const loadedMediaLyrics = new Map();
let mediaDialogOpen = false;
let lastSentMediaLyricKey = '';
let lastTopbarCover = '';
let lastDetailsCover = '';
const mediaCommands = createMediaCommandClient((command) => {
  if (!mediaProc || !mediaProc.stdin || !mediaProc.stdin.writable) return false;
  mediaProc.stdin.write(`${JSON.stringify(command)}\n`);
  return true;
});
function mediaTrackKey(media) {return `${media.sessionId || ''}|${media.title || ''}|${media.artist || ''}`;}
function withMediaLyrics(media) {
  const lines=loadedMediaLyrics.get(mediaTrackKey(media)) || [];
  const active=findActiveLyric(lines,media.positionSec);
  return {...media,lyricCurrent:active.current,lyricNext:active.next};
}
function mediaDetailsPayload(force = false) {
  const media=topbarStatus.media;
  if(!media)return null;
  if(sysinfoTab!=='media')return media;
  const key=mediaTrackKey(media);
  const lines=loadedMediaLyrics.get(key) || [];
  const token=`${key}|${lines.revision || 0}`;
  const payload = { ...media };
  if (force || token !== lastSentMediaLyricKey) {
    lastSentMediaLyricKey = token;
    payload.lyricLines = lines;
  }
  if (!force && media.cover === lastDetailsCover) delete payload.cover;
  lastDetailsCover = media.cover;
  return payload;
}
function mediaTransportState() {return {sessionId:mediaState.sessionId || '',lockedSessionId:mediaState.lockedSessionId || '',sessions:Array.isArray(mediaState.sessions) ? mediaState.sessions : [],canSeek:Boolean(mediaState.canSeek),canPlayPause:Boolean(mediaState.canPlayPause),canNext:Boolean(mediaState.canNext),canPrev:Boolean(mediaState.canPrev)};}
let lastFallbackTrackKey = '';
let lastFallbackTrackMeta = null;
let lastMediaTickAt = 0;

function fetchCoverDataUrlAsync(picUrl) {
  if (!picUrl || typeof net === 'undefined' || !net || typeof net.fetch !== 'function') return;
  if (coverDataCache.has(picUrl) || coverInFlight.has(picUrl)) return;
  const failed = coverFailAt.get(picUrl) || 0;
  if (failed && Date.now() - failed < 60000) return;
  if (coverInFlight.size >= 3) return;
  coverInFlight.add(picUrl);
  net.fetch(picUrl, { credentials: 'omit', signal: AbortSignal.timeout(10000) }).then(async (res) => {
    const rawUrl = await readCoverDataUrl(res);
    let url = rawUrl;
    if (nativeImage && typeof nativeImage.createFromDataURL === 'function') {
      try {
        const img = nativeImage.createFromDataURL(rawUrl);
        if (img && !img.isEmpty()) {
          const resized = jpegDataUrl(img.resize({ width: 96, height: 96, quality: 'good' }), 82);
          if (resized) url = resized;
        }
      } catch {}
    }
    coverDataCache.set(picUrl, url);
    while (coverDataCache.size > 12 || Array.from(coverDataCache.values()).reduce((sum, s) => sum + s.length, 0) > 1024 * 1024) {
      const firstKey = coverDataCache.keys().next().value;
      if (firstKey) coverDataCache.delete(firstKey);
    }
    coverFailAt.delete(picUrl);
    if (lastFallbackTrackMeta && lastFallbackTrackMeta.picUrl === picUrl) {
      topbarStatus.media = buildCurrentMediaStatus();
      sendTopbarStatus();
      if (sysinfoVisible && sysinfoTab === 'media') pushSysinfoData();
    }
  }).catch(() => {
    coverFailAt.set(picUrl, Date.now());
    if (coverFailAt.size > 64) coverFailAt.delete(coverFailAt.keys().next().value);
  }).finally(() => {
    coverInFlight.delete(picUrl);
  });
}

function buildCurrentMediaStatus() {
  if (mediaState.hasSession || mediaState.lockedSessionId || mediaState.title) {
    return withMediaLyrics({
      playing: Boolean(mediaState.playing),
      title: mediaState.title,
      artist: mediaState.artist || '',
      albumName: mediaState.albumName || '',
      sourceApp: mediaState.sourceApp || '',
      sourceLabel: friendlyMediaSource(mediaState.sourceApp || ''),
      positionSec: Number(mediaState.positionSec) || 0,
      durationSec: Number(mediaState.durationSec) || 0,
      cover: mediaState.cover || '',
      sessionId:mediaState.sessionId || '',
      lockedSessionId:mediaState.lockedSessionId || '',
      sessions:Array.isArray(mediaState.sessions) ? mediaState.sessions.map((s)=>({...s,sourceLabel:friendlyMediaSource(s.sourceApp)})) : [],
      canSeek:Boolean(mediaState.canSeek),canPlayPause:Boolean(mediaState.canPlayPause),canNext:Boolean(mediaState.canNext),canPrev:Boolean(mediaState.canPrev),
    });
  }
  const fallbackTitle = win32.getMusicPlayerTitle();
  if (!fallbackTitle) {
    lastFallbackTrackKey = '';
    lastFallbackTrackMeta = null;
    lastMediaTickAt = 0;
    return {
      playing: Boolean(mediaState.playing),
      title: '',
      ...mediaTransportState(),
      artist: '',
      sourceApp: '',
      sourceLabel: '',
      positionSec: 0,
      durationSec: 0,
      cover: '',
    };
  }
  if (fallbackTitle !== lastFallbackTrackKey) {
    lastFallbackTrackKey = fallbackTitle;
    lastFallbackTrackMeta = lookupNeteaseTrackLocal(fallbackTitle) || {
      ...parsePlayerTitle(fallbackTitle),
      durationSec: 0,
      picUrl: '',
      sourceApp: '',
    };
    lastFallbackTrackMeta.estimatedPosSec = 0;
    lastMediaTickAt = Date.now();
    if (lastFallbackTrackMeta.picUrl) fetchCoverDataUrlAsync(lastFallbackTrackMeta.picUrl);
  }
  const meta = lastFallbackTrackMeta;
  const now = Date.now();
  if (meta.picUrl && !coverDataCache.has(meta.picUrl)) fetchCoverDataUrlAsync(meta.picUrl);
  if (mediaState.playing && meta.durationSec > 0 && lastMediaTickAt > 0) {
    const dt = (now - lastMediaTickAt) / 1000;
    if (dt >= 0.4) {
      meta.estimatedPosSec = Math.min(meta.durationSec, (meta.estimatedPosSec || 0) + dt);
      lastMediaTickAt = now;
    }
  } else {
    lastMediaTickAt = now;
  }
  const sourceApp = meta.sourceApp || '';
  return {
    playing: Boolean(mediaState.playing),
    title: meta.title || fallbackTitle,
    ...mediaTransportState(),
    artist: meta.artist || '',
    albumName: meta.albumName || '',
    sourceApp,
    sourceLabel: friendlyMediaSource(sourceApp),
    positionSec: Math.round(meta.estimatedPosSec || 0),
    durationSec: Number(meta.durationSec) || 0,
    cover: (meta.picUrl && coverDataCache.get(meta.picUrl)) || '',
  };
}

function refreshTopbarStatus(force = false) {
  const cpuMem = (() => {
    try {
      return force || shellTickCount % 2 === 1 ? win32.getCpuMemUsage() : topbarStatus.cpuMem;
    } catch {
      return topbarStatus.cpuMem;
    }
  })();

  const netState = networkState();
  topbarStatus = {
    fg: lastFgApp,
    ime: win32.getInputMethod(),
    cpuMem,
    online: netState.online,
    netKind: netState.netKind,
    battery: win32.getBatteryStatus(),
    nativeTaskbarHidden: win32.isNativeTaskbarHidden(),
    dockVisible: visible,
    dockShortcut: barShortcuts[0].registered ? config.shortcut : null,
    trayVisible,
    showCenter: config.topbarCenterVisible !== false,
    media: buildCurrentMediaStatus(),
  };
  sendTopbarStatus();
  if (sysinfoVisible && sysinfoTab === 'media') pushSysinfoData();
}

function sendTopbarStatus(force = false) {
  if (!topbarEnabled() || !alive(topbarWin) || activeScene().hide) return;
  const media = { ...topbarStatus.media };
  delete media.sessions;
  if (!force && media.cover === lastTopbarCover) delete media.cover;
  lastTopbarCover = topbarStatus.media?.cover;
  topbarWin.webContents.send('topbar-status', { ...topbarStatus, media });
}

function scheduleMediaWatcherRestart() {
  if (IS_SELFTEST || mediaStopping || !topbarEnabled() || mediaRetryTimer) return;
  const delay = Math.min(30000, 3000 * Math.pow(2, Math.min(mediaRetryCount, 4)));
  mediaRetryCount += 1;
  mediaRetryTimer = setTimeout(() => {
    mediaRetryTimer = null;
    if (!mediaStopping && topbarEnabled() && !mediaProc) startMediaWatcher();
  }, delay);
}

function handleMediaWatcherEvent(parsed) {
  const now = Date.now();
  if (now >= mediaGraceUntil) {
    mediaState.playing = Boolean(parsed.playing);
  }
  if (typeof parsed.title === 'string') mediaState.title = parsed.title.trim();
  if (typeof parsed.artist === 'string') mediaState.artist = parsed.artist.trim();
  if (typeof parsed.sourceApp === 'string') mediaState.sourceApp = parsed.sourceApp.trim();
  if (typeof parsed.positionSec === 'number') mediaState.positionSec = parsed.positionSec;
  if (typeof parsed.durationSec === 'number') mediaState.durationSec = parsed.durationSec;
  if (typeof parsed.cover === 'string') mediaState.cover = parsed.cover;
  for (const key of ['sessionId','lockedSessionId','albumName']) if (typeof parsed[key]==='string') mediaState[key]=parsed[key];
  for (const key of ['hasSession','canSeek','canPlayPause','canNext','canPrev']) if(typeof parsed[key]==='boolean')mediaState[key]=parsed[key];
  if(Array.isArray(parsed.sessions))mediaState.sessions=parsed.sessions.slice(0,12);
  topbarStatus.media = buildCurrentMediaStatus();
  sendTopbarStatus();
  if (sysinfoVisible && sysinfoTab === 'media') pushSysinfoData();
}

function handleNotifyWatcherEvent(data) {
  if (!data || data.error) return;
  if (data.status === 'ready') {
    wechatWatcherRetryCount = 0;
    mediaRetryCount = 0;
    log('shell-watcher ready', data);
    return;
  }
  const appId = typeof data.appId === 'string' && data.appId ? data.appId : 'wechat';
  const activeTargets = getActiveNotifyTargets(config);
  const target = activeTargets.find((t) => t.id === appId);
  if (!target) return;
  const prev = getAppAlertState(appId);
  if (data.event === 'activated') {
    if (prev.unread || prev.count > 0 || alive(wxIslandWin)) {
      clearWechatAlertState(true, appId);
    }
    return;
  }
  const isPulse = data.source === 'flash' || data.source === 'audio';
  const lastPid = Number(data.pid) > 0 ? Number(data.pid) : (prev.lastPid || 0);
  let toastCount = prev.toastCount;
  let toastLatestId = prev.toastLatestId;
  const prevToastLatestId = prev.toastLatestId;
  let pulseCount = prev.pulseCount || 0;
  const toastTitle = typeof data.title === 'string' && data.title ? data.title : target.name;
  let toastBody = '收到新消息';
  let hasExactSource = prev.hasExactSource;
  let pulseGuardUntil = prev.pulseGuardUntil || 0;
  if (isPulse) {
    // HSHELL_FLASH only signals attention, never an exact unread count; avoid misleading numbers.
    pulseCount = Math.max(prev.count, pulseCount) + 1;
    pulseGuardUntil = Date.now() + 900;
    hasExactSource = false;
  } else {
    toastCount = Math.max(0, Number(data.count) || 0);
    toastLatestId = Math.max(0, Number(data.latestId) || 0);
    toastBody = typeof data.body === 'string' && data.body ? data.body : '收到新消息';
    hasExactSource = toastCount > 0;
  }
  const res = detectWechatNotification({
    // ShellHook already checked live GetForegroundWindow(); avoid stale runningWindows swallowing real alerts.
    windows: isPulse ? [] : runningWindows,
    trayItems: Array.isArray(trayItems) ? trayItems : [],
    prevCount: prev.count,
    prevUnread: prev.unread,
    prevTrayHint: prev.trayHint,
    toastCount,
    toastLatestId,
    prevToastLatestId,
    readToastLatestId: prev.readToastLatestId,
    pulseCount,
    hasNewPulse: isPulse,
    target,
  });
  notifyAlertMap.set(appId, {
    ...prev,
    unread: res.unread,
    count: res.count,
    pulseCount: res.unread ? pulseCount : 0,
    pulseGuardUntil,
    hasExactSource: res.unread ? hasExactSource : false,
    trayHint: res.trayHint,
    toastCount,
    toastLatestId,
    readToastLatestId: res.readToastLatestId,
    toastTitle,
    toastBody,
    lastPid,
    updatedAt: Date.now(),
  });
  pushNotifySummary(res.shouldBounce ? appId : '', { title: toastTitle, body: toastBody });
}

// 启动统一后台监听进程（媒体 GSMTC/WASAPI + 消息提醒 ShellHook/Toast，单进程复用 CLR/COM）
function startMediaWatcher() {
  if (IS_SELFTEST || !topbarEnabled() || mediaProc) return;
  const unifiedScript = path.join(__dirname, 'lib', 'shell-watcher.ps1');
  const legacyScript = path.join(__dirname, 'lib', 'media-watcher.ps1');
  const useUnified = fs.existsSync(unifiedScript);
  const script = useUnified ? unifiedScript : legacyScript;
  if (!fs.existsSync(script)) return;
  mediaStopping = false;
  clearTimeout(mediaRetryTimer);
  mediaRetryTimer = null;
  try {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, '-ParentPid', String(process.pid)];
    if (useUnified) {
      const targets = getActiveNotifyTargets(config);
      if (!targets.length) {
        args.push('-DisableNotify');
      } else {
        const isDefaultOnlyWechat = targets.length === 1 && targets[0].id === 'wechat';
        const cfgPath = path.join(DATA_DIR, 'notify-apps.json');
        const useCfgPath = !isDefaultOnlyWechat
          ? writeNotifyAppsConfigFile()
          : (fs.existsSync(cfgPath) ? cfgPath : '');
        if (useCfgPath) args.push('-AppsConfig', useCfgPath);
      }
    }
    mediaProc = spawn('powershell.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    const watcher = mediaProc;
    watcher.stdout.setEncoding?.('utf8');
    watcher.stdin?.on('error', () => { if (mediaProc === watcher) mediaCommands.reset(); });
    watcher.on('exit', () => {
      if (mediaProc === watcher) {
        mediaCommands.reset();
        mediaProc = null;
        scheduleMediaWatcherRestart();
      }
    });
    watcher.on('error', (error) => {
      if (mediaProc === watcher) {
        mediaProc = null;
        scheduleMediaWatcherRestart();
      }
      log('media watcher failed', error.message);
    });
    watcher.stdout.on('data', (chunk) => {
      if (mediaProc !== watcher) return;
      mediaRetryCount = 0;
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(s);
          if (parsed.channel === 'media-command') {
            mediaCommands.accept(parsed);
          } else if (parsed.channel === 'notify' || parsed.status === 'ready' || parsed.event === 'activated' || parsed.source === 'flash' || parsed.source === 'audio' || parsed.source === 'toast') {
            handleNotifyWatcherEvent(parsed);
          } else {
            handleMediaWatcherEvent(parsed);
          }
        } catch {}
      }
    });
  } catch (e) {
    log('startMediaWatcher failed', e.message);
  }
}

let wechatWatcherStopping = false;
let wechatWatcherRetryTimer = null;
let wechatWatcherRetryCount = 0;

function startWechatToastWatcher() {
  if (IS_SELFTEST || wechatToastProc) return;
  // 统一宿主 shell-watcher.ps1 存在时，媒体与提醒共用同一个 PowerShell 进程
  if (fs.existsSync(path.join(__dirname, 'lib', 'shell-watcher.ps1'))) {
    if (topbarEnabled() && !mediaProc) startMediaWatcher();
    return;
  }
  const targets = getActiveNotifyTargets(config);
  if (!targets.length) return;
  const script = path.join(__dirname, 'lib', 'wechat-toast-watcher.ps1');
  if (!fs.existsSync(script)) return;
  const isDefaultOnlyWechat = targets.length === 1 && targets[0].id === 'wechat';
  const cfgPath = path.join(DATA_DIR, 'notify-apps.json');
  const useCfgPath = !isDefaultOnlyWechat
    ? writeNotifyAppsConfigFile()
    : (fs.existsSync(cfgPath) ? cfgPath : '');
  wechatWatcherStopping = false;
  clearTimeout(wechatWatcherRetryTimer);
  wechatWatcherRetryTimer = null;
  try {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script];
    if (useCfgPath) args.push('-AppsConfig', useCfgPath);
    wechatToastProc = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const watcher = wechatToastProc;
    let buf = '';
    const scheduleRetry = () => {
      if (wechatWatcherStopping || IS_SELFTEST || !topbarEnabled() || !getActiveNotifyTargets(config).length) return;
      const delay = Math.min(30000, 2000 * Math.pow(2, Math.min(wechatWatcherRetryCount, 4)));
      wechatWatcherRetryCount += 1;
      clearTimeout(wechatWatcherRetryTimer);
      wechatWatcherRetryTimer = setTimeout(() => {
        wechatWatcherRetryTimer = null;
        if (!wechatWatcherStopping && !wechatToastProc) startWechatToastWatcher();
      }, delay);
    };
    watcher.on('error', () => {
      if (wechatToastProc === watcher) wechatToastProc = null;
      scheduleRetry();
    });
    watcher.on('exit', () => {
      if (wechatToastProc === watcher) wechatToastProc = null;
      scheduleRetry();
    });
    watcher.stdout.setEncoding('utf8');
    watcher.stdout.on('data', (chunk) => {
      if (wechatToastProc !== watcher) return;
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s || !s.startsWith('{')) continue;
        try {
          handleNotifyWatcherEvent(JSON.parse(s));
        } catch {}
      }
    });
  } catch (e) {
    log('startWechatToastWatcher failed', e.message);
  }
}

function stopWechatToastWatcher() {
  wechatWatcherStopping = true;
  clearTimeout(wechatWatcherRetryTimer);
  wechatWatcherRetryTimer = null;
  wechatWatcherRetryCount = 0;
  if (!wechatToastProc) return;
  try { wechatToastProc.kill(); } catch {}
  wechatToastProc = null;
}

function stopMediaWatcher() {
  mediaCommands.reset();
  lastTopbarCover = lastDetailsCover = '';
  mediaStopping = true;
  clearTimeout(mediaRetryTimer);
  mediaRetryTimer = null;
  mediaRetryCount = 0;
  if (!mediaProc) return;
  try { mediaProc.kill(); } catch {}
  mediaProc = null;
}

let lastTopbarSnapGrid = null;
// 抓取顶部胶囊正下方 18px 实时色带用于顶栏无闪烁液态玻璃背景与明暗自适应
function captureTopbarBackdrop(force = false) {
  if (!alive(topbarWin) || !topbarWin.isVisible()) return;
  let hdcScreen = null;
  let hdcMem = null;
  let hbm = null;
  let oldObj = null;
  let trayHwnd = null;
  try {
    // 托盘浮窗可能正盖在这条色带上：抓取期间临时把它从屏幕捕获中排除，避免把它截进顶栏玻璃
    if (alive(trayWin) && trayWin.isVisible()) {
      trayHwnd = trayWin.getNativeWindowHandle();
      win32.setWindowCaptureExcluded(trayHwnd, true);
    }
    const api = initCaptureApi();
    const d = activeDisplay();
    const dipToScreen = typeof screen.dipToScreenPoint === 'function' ? (pt) => screen.dipToScreenPoint(pt) : null;
    const phys = displayToPhysicalRect(d, dipToScreen);
    const s = d.scaleFactor || 1;
    const scrW = Math.max(1, phys.right - phys.left);
    const scrH = Math.max(1, phys.bottom - phys.top);
    const tb = topbarWin.getBounds();
    const sx = Math.max(phys.left, Math.min(phys.right - 16, phys.left + Math.round((tb.x - d.bounds.x) * s)));
    const srcW = Math.max(16, Math.min(phys.right - sx, Math.round(tb.width * s)));
    const sy = phys.top + Math.min(scrH - 16, Math.round(44 * s));
    const srcH = Math.max(8, Math.round(18 * s));
    const sw = 200;
    const sh = 16;

    hdcScreen = api.GetDC(null);
    if (!hdcScreen) return;
    hdcMem = api.CreateCompatibleDC(hdcScreen);
    if (!hdcMem) return;
    hbm = api.CreateCompatibleBitmap(hdcScreen, sw, sh);
    if (!hbm) return;
    oldObj = api.SelectObject(hdcMem, hbm);
    api.SetStretchBltMode(hdcMem, 4);
    if (!api.StretchBlt(hdcMem, 0, 0, sw, sh, hdcScreen, sx, sy, srcW, srcH, 0x00cc0020)) return;

    const bmi = Buffer.alloc(40);
    bmi.writeUInt32LE(40, 0);
    bmi.writeInt32LE(sw, 4);
    bmi.writeInt32LE(-sh, 8);
    bmi.writeUInt16LE(1, 12);
    bmi.writeUInt16LE(32, 14);
    bmi.writeUInt32LE(0, 16);

    const buf = Buffer.alloc(sw * sh * 4);
    if (!api.GetDIBits(hdcMem, hbm, 0, sh, buf, bmi, 0)) return;

    let sumLum = 0;
    let nonZero = 0;
    for (let i = 0; i < buf.length; i += 4) {
      const b = buf[i];
      const g = buf[i + 1];
      const r = buf[i + 2];
      if (b | g | r) nonZero++;
      buf[i + 3] = 255;
      sumLum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    }
    if (nonZero === 0) return;
    // 24 点轻量采样网格：画面无明显变化时跳过 JPEG 编码与 GPU 纹理重绘
    const grid = [];
    for (let gx = 0; gx < 12; gx++) {
      for (let gy = 0; gy < 2; gy++) {
        const px = Math.min(sw - 1, Math.floor((gx + 0.5) * sw / 12));
        const py = Math.min(sh - 1, Math.floor((gy + 0.5) * sh / 2));
        const o = (py * sw + px) * 4;
        grid.push((0.2126 * buf[o + 2] + 0.7152 * buf[o + 1] + 0.0722 * buf[o]) / 255);
      }
    }
    if (!force && lastTopbarSnapGrid && gridDiff(grid, lastTopbarSnapGrid) < 0.014) return;
    lastTopbarSnapGrid = grid;
    const lum = sumLum / (sw * sh);
    topbarLight = topbarLight ? lum >= 0.42 : lum > 0.50;
    topbarBackdropImg = jpegDataUrl(nativeImage.createFromBitmap(buf, { width: sw, height: sh }), 82);
    topbarWin.webContents.send('topbar-backdrop', resolveThemeLight(topbarLight));
    topbarWin.webContents.send('topbar-backdrop-image', topbarBackdropImg);
  } catch (e) {
    log('captureTopbarBackdrop failed', e.message);
  } finally {
    if (trayHwnd) win32.setWindowCaptureExcluded(trayHwnd, false);
    if (captureApi) {
      if (hdcMem && oldObj) captureApi.SelectObject(hdcMem, oldObj);
      if (hbm) captureApi.DeleteObject(hbm);
      if (hdcMem) captureApi.DeleteDC(hdcMem);
      if (hdcScreen) captureApi.ReleaseDC(null, hdcScreen);
    }
  }
}

function fgAppKey(fg = lastFgApp) {
  if (!fg || fg.isDesktop || (!fg.exePath && (!fg.name || fg.name === '桌面'))) return '';
  if (fg.exePath) return path.basename(fg.exePath, path.extname(fg.exePath)).toLowerCase();
  return String(fg.name || '').toLowerCase();
}

function isFgAppExcluded() {
  const key = fgAppKey();
  if (!key) return false;
  const list = Array.isArray(config.topbarExcludedApps) ? config.topbarExcludedApps : [];
  return list.includes(key);
}

function setTopbarOnTop(onTop) {
  if (!alive(topbarWin) || topbarOnTopState === onTop) return;
  topbarOnTopState = onTop;
  if (onTop) {
    topbarWin.setAlwaysOnTop(true, 'pop-up-menu');
  } else {
    topbarWin.setAlwaysOnTop(false);
    win32.sendWindowToBottom(topbarWin.getNativeWindowHandle());
  }
}

function topbarEnabled() {
  return config.topbarEnabled && !topbarSuppressed;
}

function canHideLastBar() {
  return barShortcuts.some(entry => entry.isBarToggle !== false && entry.registered);
}

function toggleTopbar() {
  const enabled = !topbarEnabled();
  if (!enabled && dockSuppressed && !canHideLastBar()) return;
  leaveFocus();
  topbarSuppressed = false;
  if (config.topbarEnabled !== enabled) {
    config.topbarEnabled = enabled;
    saveConfig();
  }
  syncTopbarVisibility();
  notifySettings();
}

function syncTopbarVisibility() {
  const enabled = topbarEnabled();
  applyTopbarLayerNow();
  syncWorkArea();
  if (enabled) {
    refreshTopbarStatus(true);
    startMediaWatcher();
  startWechatToastWatcher();
    setTimeout(captureTopbarBackdrop, 100);
  } else {
    hideTrayPopup();
    stopMediaWatcher();
  stopThumbWorker();
  stopWechatToastWatcher();
    mediaGraceUntil = 0;
    mediaState = { playing: false, title: '', artist: '' };
  }
}

// 手动隐藏优先于桌面常驻和碰顶浮出。只有顶栏自己的菜单能保持浮出状态。
function applyTopbarLayerNow(fullscreen = !isOnDesktopNow && isForegroundFullscreen(), overPill = false, desktopHwnd) {
  if (!alive(topbarWin)) return;
  const onDesktop = isOnDesktopNow;
  const layer = config.topbarLayer || 'always';
  if (!topbarEnabled() || fullscreen) {
    topbarPeek = false;
    topbarPeekLeaveAt = 0;
  }
  const peek = topbarPeek || topbarMenuOpen;
  if (activeScene().hide || !topbarEnabled() || fullscreen || (layer === 'desktop' && !onDesktop && !peek)) {
    setTopbarInteractive(false);
    if (topbarWin.isVisible()) topbarWin.hide();
    return;
  }
  if (topbarWin.isMinimized()) topbarWin.restore();
  if (!topbarWin.isVisible()) topbarWin.showInactive();
  const shouldTop = peek || onDesktop || (layer === 'always' && !isFgAppExcluded());
  setTopbarOnTop(shouldTop);
  if (onDesktop) win32.ensureWindowAboveDesktop(topbarWin.getNativeWindowHandle(), desktopHwnd);
  setTopbarInteractive(topbarMenuOpen || (shouldTop && overPill));
}

function setTopbarInteractive(on) {
  if (!alive(topbarWin) || topbarInteractive === on) return;
  topbarInteractive = on;
  topbarWin.setIgnoreMouseEvents(!on);
}

function computeTopReservePx() {
  if (activeScene().hide || !topbarEnabled() || !config.reserveTopWorkArea) return 0;
  const d = activeDisplay ? activeDisplay() : screen.getPrimaryDisplay();
  const dipToScreen = typeof screen.dipToScreenPoint === 'function' ? (pt) => screen.dipToScreenPoint(pt) : null;
  const phys = displayToPhysicalRect(d, dipToScreen);
  const ratio = phys && phys.bottom > phys.top && d.bounds.height ? (phys.bottom - phys.top) / d.bounds.height : (d.scaleFactor || 1);
  return Math.round(46 * ratio);
}

function syncWorkArea() {
  if (IS_SELFTEST) return;
  const topPx = computeTopReservePx();
  if (alive(topbarWin) && topPx > 0) {
    const d = activeDisplay ? activeDisplay() : screen.getPrimaryDisplay();
    const dipToScreen = typeof screen.dipToScreenPoint === 'function' ? (pt) => screen.dipToScreenPoint(pt) : null;
    const phys = displayToPhysicalRect(d, dipToScreen);
    win32.setTopAppBar(topbarWin.getNativeWindowHandle(), topPx, phys);
  } else {
    win32.removeTopAppBar();
  }
}

function applyNativeTaskbarSetting(hidden) {
  if (IS_SELFTEST) return;
  const applied = win32.setNativeTaskbarHidden(Boolean(hidden));
  config.hideNativeTaskbar = applied;
  saveConfig();
  topbarStatus.nativeTaskbarHidden = applied;
  notifySettings();
  sendTopbarStatus();
  syncWorkArea();
  relayoutHandle();
  if (visible && alive(panelWin)) {
    const t = panelTarget();
    panelWin.setBounds(t);
  }
}

// ---------- 后景实时模糊抓取（支持任意大圆角椭圆胶囊 + 真实桌面/窗口背景模糊） ----------
// Win11 原生 DWM 亚克力仅支持固定 8px 圆角且无视 SetWindowRgn；
// 改用透明窗口 + 展开前瞬间抓取 Dock 正后方区域（StretchBlt 缩放到小纹理）+ CSS 模糊与高饱和，
// 既彻底消除四个矩形尖角，又能完整渲染 44px 抗锯齿椭圆胶囊、柔光外阴影和真实后景模糊。
let backdropLight = false;
let backdropImg = '';
let backdropTimer = null;
let captureApi = null;

function initCaptureApi() {
  if (captureApi) return captureApi;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  captureApi = {
    GetDC: user32.func('__stdcall', 'GetDC', 'void *', ['void *']),
    ReleaseDC: user32.func('__stdcall', 'ReleaseDC', 'int', ['void *', 'void *']),
    GetPixel: gdi32.func('__stdcall', 'GetPixel', 'uint32', ['void *', 'int', 'int']),
    CreateCompatibleDC: gdi32.func('__stdcall', 'CreateCompatibleDC', 'void *', ['void *']),
    DeleteDC: gdi32.func('__stdcall', 'DeleteDC', 'bool', ['void *']),
    CreateCompatibleBitmap: gdi32.func('__stdcall', 'CreateCompatibleBitmap', 'void *', ['void *', 'int', 'int']),
    SelectObject: gdi32.func('__stdcall', 'SelectObject', 'void *', ['void *', 'void *']),
    DeleteObject: gdi32.func('__stdcall', 'DeleteObject', 'bool', ['void *']),
    SetStretchBltMode: gdi32.func('__stdcall', 'SetStretchBltMode', 'int', ['void *', 'int']),
    StretchBlt: gdi32.func('__stdcall', 'StretchBlt', 'bool', ['void *', 'int', 'int', 'int', 'int', 'void *', 'int', 'int', 'int', 'int', 'uint32']),
    GetDIBits: gdi32.func('__stdcall', 'GetDIBits', 'int', ['void *', 'void *', 'uint32', 'uint32', 'void *', 'void *', 'uint32']),
  };
  return captureApi;
}

// 抓取胶囊本体（外扩 bleed 防止模糊边缘透黑）的后景缩略纹理并计算平均亮度
function captureBackdropUnder(targetBounds, pad = WIN_PAD) {
  let hdcScreen = null;
  let hdcMem = null;
  let hbm = null;
  let oldObj = null;
  try {
    const api = initCaptureApi();
    const d = activeDisplay();
    const dipToScreen = typeof screen.dipToScreenPoint === 'function' ? (pt) => screen.dipToScreenPoint(pt) : null;

    const bleed = 24; // 逻辑像素外扩，匹配 CSS blur(22px) 溢出范围
    const capX = targetBounds.x + pad - bleed;
    const capY = targetBounds.y + pad - bleed;
    const capW = targetBounds.width - pad * 2 + bleed * 2;
    const capH = targetBounds.height - pad * 2 + bleed * 2;

    const physCap = dipRectToPhysicalOnDisplay({ x: capX, y: capY, width: capW, height: capH }, d, dipToScreen);
    const dr = physCap.displayRect;
    const sx = Math.max(dr.left, physCap.left);
    const sy = Math.max(dr.top, physCap.top);
    const srcW = Math.min(dr.right - sx, physCap.width - (sx - physCap.left));
    const srcH = Math.min(dr.bottom - sy, physCap.height - (sy - physCap.top));
    if (srcW < 8 || srcH < 8) return null;

    // 缩放到轻量纹理（约 260×44），既够做 22px 丝滑模糊，耗时又不到 2ms
    const sw = Math.min(280, Math.max(120, Math.round(capW / 3.5)));
    const sh = Math.min(64, Math.max(32, Math.round(capH / 3.5)));

    hdcScreen = api.GetDC(null);
    if (!hdcScreen) return null;
    hdcMem = api.CreateCompatibleDC(hdcScreen);
    if (!hdcMem) return null;
    hbm = api.CreateCompatibleBitmap(hdcScreen, sw, sh);
    if (!hbm) return null;
    oldObj = api.SelectObject(hdcMem, hbm);

    api.SetStretchBltMode(hdcMem, 4); // HALFTONE 平滑缩放
    const bltOk = api.StretchBlt(hdcMem, 0, 0, sw, sh, hdcScreen, sx, sy, srcW, srcH, 0x00cc0020);
    if (!bltOk) return null;

    // 构造 40 字节 BITMAPINFOHEADER（top-down 32-bit BGRA）
    const bmi = Buffer.alloc(40);
    bmi.writeUInt32LE(40, 0);        // biSize
    bmi.writeInt32LE(sw, 4);         // biWidth
    bmi.writeInt32LE(-sh, 8);        // biHeight（负值表示自顶向下）
    bmi.writeUInt16LE(1, 12);        // biPlanes
    bmi.writeUInt16LE(32, 14);       // biBitCount
    bmi.writeUInt32LE(0, 16);        // biCompression = BI_RGB

    const buf = Buffer.alloc(sw * sh * 4);
    const lines = api.GetDIBits(hdcMem, hbm, 0, sh, buf, bmi, 0);
    if (!lines) return null;

    let sumLum = 0;
    let nonZero = 0;
    const total = sw * sh;
    for (let i = 0; i < buf.length; i += 4) {
      const b = buf[i];
      const g = buf[i + 1];
      const r = buf[i + 2];
      if (b | g | r) nonZero++;
      buf[i + 3] = 255; // BitBlt 不会填充 alpha 通道，必须补齐为 255
      sumLum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    }
    if (nonZero === 0) return null; // 无桌面会话/全黑失败时走优雅回退

    const lum = sumLum / total;
    const url = jpegDataUrl(nativeImage.createFromBitmap(buf, { width: sw, height: sh }), 82);
    // 8×4 粗网格亮度指纹：用于运行期自检「显示状态下抓到的到底是不是自己」
    const GW = 8;
    const GH = 4;
    const grid = [];
    for (let gy = 0; gy < GH; gy++) {
      for (let gx = 0; gx < GW; gx++) {
        let acc = 0;
        let cnt = 0;
        const y0 = Math.floor((gy * sh) / GH);
        const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * sh) / GH));
        const x0 = Math.floor((gx * sw) / GW);
        const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * sw) / GW));
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * sw + x) * 4;
            acc += (0.2126 * buf[i + 2] + 0.7152 * buf[i + 1] + 0.0722 * buf[i]) / 255;
            cnt++;
          }
        }
        grid.push(cnt ? acc / cnt : 0);
      }
    }
    return { lum, url, grid };
  } catch (e) {
    log('captureBackdropUnder failed', e.message);
    return null;
  } finally {
    if (captureApi) {
      if (hdcMem && oldObj) captureApi.SelectObject(hdcMem, oldObj);
      if (hbm) captureApi.DeleteObject(hbm);
      if (hdcMem) captureApi.DeleteDC(hdcMem);
      if (hdcScreen) captureApi.ReleaseDC(null, hdcScreen);
    }
  }
}

// 面板已显示时，仅在胶囊外圈采样亮度用于更新自适应明暗（不读到自己）
function sampleOuterLuminance() {
  try {
    const api = initCaptureApi();
    const b = panelWin.getBounds();
    const d = activeDisplay();
    const dipToScreen = typeof screen.dipToScreenPoint === 'function' ? (pt) => screen.dipToScreenPoint(pt) : null;
    const cx = b.x + WIN_PAD;
    const cy = b.y + WIN_PAD;
    const cw = b.width - WIN_PAD * 2;
    const ch = b.height - WIN_PAD * 2;
    const pts = [
      [cx - 10, cy + ch * 0.25],
      [cx - 10, cy + ch * 0.75],
      [cx + cw * 0.25, cy - 10],
      [cx + cw * 0.75, cy - 10],
      [cx + cw + 10, cy + ch * 0.5],
    ];
    const hdc = api.GetDC(null);
    if (!hdc) return null;
    let sum = 0;
    let n = 0;
    for (const [px, py] of pts) {
      const sp = dipRectToPhysicalOnDisplay({ x: px, y: py, width: 1, height: 1 }, d, dipToScreen);
      const c = api.GetPixel(hdc, sp.left, sp.top);
      if (c === 0xffffffff) continue;
      const r = c & 0xff;
      const g = (c >> 8) & 0xff;
      const bl = (c >> 16) & 0xff;
      sum += (0.2126 * r + 0.7152 * g + 0.0722 * bl) / 255;
      n += 1;
    }
    api.ReleaseDC(null, hdc);
    return n ? sum / n : null;
  } catch (e) {
    log('backdrop sample failed', e.message);
    return null;
  }
}

function pushHandleState(patch) {
  if (alive(handleWin)) handleWin.webContents.send('handle-state', patch);
}
function updateBackdropLight(l) {
  if (l == null) return;
  const next = backdropLight ? l >= 0.40 : l > 0.48;
  backdropLight = next;
  log('backdrop', l.toFixed(2), backdropLight ? 'light' : 'dark');
  if (alive(panelWin)) panelWin.webContents.send('backdrop', resolveThemeLight(backdropLight));
  pushHandleState({ light: backdropLight });
}
function pushBackdrop() {
  if (!alive(panelWin)) return;
  updateBackdropLight(sampleOuterLuminance());
}
function startBackdropWatch() {
  clearInterval(backdropTimer);
  backdropTimer = setInterval(pushBackdrop, 2500);
}
function stopBackdropWatch() {
  clearInterval(backdropTimer);
  backdropTimer = null;
}

function setPanelBoundsSafe(bounds) {
  if (!alive(panelWin)) return;
  const cur = panelWin.getBounds();
  const sizeChanged = cur.width !== bounds.width || cur.height !== bounds.height;
  if (sizeChanged) {
    try { panelWin.setResizable(true); } catch {}
  }
  panelWin.setBounds(bounds);
  if (sizeChanged) {
    try { panelWin.setResizable(false); } catch {}
  }
}
function layoutPanel() {
  if (!alive(panelWin)) return;
  const t = panelTarget();
  if (visible) setPanelBoundsSafe(t);
  else setPanelBoundsSafe({ ...t, y: t.y + 18 });
}
function hotZone() {
  const wa = dockArea();
  const w = config.hotZoneWidth;
  const lift = win32.isNativeTaskbarHidden() ? 2 : BOTTOM_LIFT;
  return { x: wa.x + (wa.width - w) / 2, y: wa.y + wa.height - 10 - lift, width: w, height: 12 };
}
function inRect(p, r, pad = 0) {
  return p.x >= r.x - pad && p.x <= r.x + r.width + pad && p.y >= r.y - pad && p.y <= r.y + r.height + pad;
}

// ---------- 显示 / 隐藏（带弹性滑动） ----------
let animating = false; // 底栏滑动动画进行中（布局看门狗此时不校验底栏矩形，避免打断动画）
function slide(fromY, toY, ms, done) {
  clearTimeout(animTimer);
  const start = Date.now();
  const tick = () => {
    if (!alive(panelWin)) {
      animating = false;
      return;
    }
    const t = Math.min(1, (Date.now() - start) / ms);
    const e = 1 - Math.pow(1 - t, 3);
    const b = panelWin.getBounds();
    panelWin.setBounds({ ...b, y: Math.round(fromY + (toY - fromY) * e) });
    if (t < 1) animTimer = setTimeout(tick, 8);
    else {
      animating = false;
      if (done) done();
    }
  };
  animating = true;
  tick();
}
// 后景刷新策略：
//  1) 展开瞬间（窗口确实隐藏时）抓一次后景——这是 100% 干净的画面；
//  2) 抓图期间临时用 WDA_EXCLUDEFROMCAPTURE 把底栏窗口从屏幕捕获中排除，并且运行期自检确认
//     「显示状态下抓到的不是自己」（liveBackdropOk），则可以在显示状态下持续重抓，
//     避免底栏常驻时玻璃里一直定格着旧壁纸（亮色背景下尤其明显，会看成两层叠在一起）；
//  3) 若上一轮收起动画还没结束（窗口仍在屏幕上），必须先真正隐藏再抓，否则会把自己截进玻璃里造成叠层。
let showSeq = 0;
let pendingShow = false;
let restoreDockAfterTray = false;
let dockBgTimer = null;
let captureApiOk = null; // null=未探测；true=系统接受显示亲和性设置；false=不支持，直接放弃实时重抓
let liveBackdropOk = false; // 运行期自检：显示状态下抓到的确实是「背后的画面」而不是自己
let liveVerifyTries = 0;
let liveVerifyFails = 0;
let hiddenSnapGrid = null;

function captureDockSnap(bounds) {
  return nativeTheme.prefersReducedTransparency ? null : captureBackdropUnder(bounds);
}
// 窗口已经在屏幕上时抓后景：临时把窗口从屏幕捕获中排除，抓完立刻还原
function captureDockSnapExcludingSelf(bounds) {
  if (!alive(panelWin) || captureApiOk === false) return null;
  const hwnd = panelWin.getNativeWindowHandle();
  if (!win32.setWindowCaptureExcluded(hwnd, true)) {
    captureApiOk = false;
    return null;
  }
  captureApiOk = true;
  try {
    return captureDockSnap(bounds);
  } finally {
    win32.setWindowCaptureExcluded(hwnd, false);
  }
}
let lastDockSnapGrid = null;
function applyDockSnap(snap) {
  if (snap) {
    lastDockSnapGrid = snap.grid || null;
    backdropImg = snap.url;
    panelWin.webContents.send('backdrop-image', backdropImg);
    updateBackdropLight(snap.lum);
  } else {
    lastDockSnapGrid = null;
    backdropImg = '';
    panelWin.webContents.send('backdrop-image', '');
    pushBackdrop();
  }
}
function gridDiff(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}
// 显示状态下重抓后景（仅在捕获排除已生效且自检通过时启用；画面无变化时跳过重绘）
function refreshDockBackdrop(force = false) {
  if (!alive(panelWin) || !visible || !liveBackdropOk) return;
  const snap = captureDockSnapExcludingSelf(panelWin.getBounds());
  if (!snap) return;
  if (!force && snap.grid && lastDockSnapGrid && gridDiff(snap.grid, lastDockSnapGrid) < 0.015) return;
  applyDockSnap(snap);
}
// 运行期自检：把「显示状态下的抓图」与「展开前隐藏状态的抓图」比对，差异过大说明自己被截进了后景
function verifyLiveBackdrop() {
  if (liveBackdropOk || !alive(panelWin) || !visible || !hiddenSnapGrid) return;
  const snap = captureDockSnapExcludingSelf(panelWin.getBounds());
  if (!snap || !snap.grid) return;
  const diff = gridDiff(snap.grid, hiddenSnapGrid);
  liveVerifyTries++;
  if (diff < 0.05) {
    liveBackdropOk = true;
    liveVerifyFails = 0;
  } else {
    liveVerifyFails++;
    // 连续多次都抓到自己（系统接受了显示亲和性设置但截屏仍包含本窗口）→ 放弃实时重抓
    if (liveVerifyFails >= 3) {
      liveBackdropOk = false;
      captureApiOk = false;
      stopDockBackdropWatch();
    }
  }
  log('live backdrop verify', diff.toFixed(3), liveBackdropOk ? 'ok' : 'self-captured');
}
function startDockBackdropWatch() {
  stopDockBackdropWatch();
  if (captureApiOk === false) return;
  dockBgTimer = setInterval(() => {
    if (!visible || !alive(panelWin)) return;
    if (!liveBackdropOk) verifyLiveBackdrop();
    else refreshDockBackdrop();
  }, 900);
}
function stopDockBackdropWatch() {
  if (dockBgTimer) clearInterval(dockBgTimer);
  dockBgTimer = null;
}

function doShowPanel(t, focus) {
  visible = true;
  armed = false;
  handleDwelling = false;
  pushHandleState({ dwelling: false });
  const snap = panelWin.isVisible() ? captureDockSnapExcludingSelf(t) : captureDockSnap(t);
  hiddenSnapGrid = snap && snap.grid ? snap.grid : null;
  liveVerifyTries = 0;
  applyDockSnap(snap);
  const instant = reducedMotion || activeScene().motion === 'off';
  panelWin.setBounds(instant ? t : { ...t, y: t.y + 18 });
  focus ? panelWin.show() : panelWin.showInactive();
  panelWin.setAlwaysOnTop(true, 'pop-up-menu');
  panelWin.webContents.send('visible', true);
  topbarStatus.dockVisible = true;
  sendTopbarStatus();
  startBackdropWatch();
  startDockBackdropWatch();
  if (!instant) slide(t.y + 18, t.y, activeScene().motion === 'short' ? 100 : 180);
}
function hideHandleWindow() {
  if (alive(handleWin)) {
    if (!handleWin.isVisible() && popupIdleTimers.has('handle')) return;
    handleWin.hide();
    schedulePopupIdleDestroy('handle', () => handleWin, (v) => { handleWin = v; }, () => alive(handleWin) && handleWin.isVisible());
  }
}
function showHandleIfNeeded() {
  if (activeScene().hide) return;
  if (visible || dockSuppressed || win32.isTrayPreviewActive() || isForegroundFullscreen()) return;
  cancelPopupIdleDestroy('handle');
  const win = ensureHandleWindow();
  if (!alive(win)) return;
  if (!win.isVisible()) win.showInactive();
}
function showPanel(focus = false) {
  if (activeScene().hide) return;
  if (win32.isTrayPreviewActive() || (dockSuppressed && !focusPeeking) || !alive(panelWin) || visible || pendingShow) return;
  hideHandleWindow();
  // 窗口仍在屏幕上时抓后景：显示亲和性可用就直接抓（不隐藏窗口，避免闪烁）；
  // 亲和性不可用时才退回「先隐藏再抓」，代价是多一次短暂隐藏
  if (panelWin.isVisible() && captureApiOk !== true) {
    pendingShow = true;
    const seq = ++showSeq;
    clearTimeout(animTimer);
    animTimer = null;
    animating = false;
    panelWin.hide();
    setTimeout(() => {
      if (seq !== showSeq) return;
      pendingShow = false;
      if (!alive(panelWin) || visible) return;
      doShowPanel(panelTarget(), focus);
    }, 45);
    return;
  }
  doShowPanel(panelTarget(), focus);
}
// 用户点击图标后收起底栏：同时解除底部热区，直到鼠标离开热区才允许再次呼出（避免刚点完就闪回）
function hidePanelAfterAction() {
  if (focusPeeking) return hidePanel();
  if (smartDock()) return;
  // 桌面状态下底栏本来就该常驻：此时若「收起→立刻弹回」，入场动画会让整条底栏放大一遍
  if (isOnDesktopNow) return;
  hotZoneArmed = false;
  suppressUntil = Date.now() + 1200;
  hidePanel();
}
function suppressDock() {
  if (!topbarEnabled() && !canHideLastBar() && !barsSnapshot) return;
  dockSuppressed = true;
  restoreDockAfterTray = false;
  dwellStart = leaveStart = 0;
  hidePanel(); // 同时取消尚未完成的后景抓取与延迟显示
  hideHandleWindow();
  if (!topbarEnabled()) hideTrayPopup();
}

function revealDock() {
  win32.endTrayPreview();
  dockSuppressed = manualHidden = false;
  manualReveal = true;
  leaveStart = 0;
  suppressUntil = 0;
  showPanel(true);
}

function leaveFocus() {
  clearTimeout(focusTimer);
  focusDeadline = 0;
  if (barsSnapshot) finishCalendarFocus(barsSnapshot.startedAt);
  const wasFocused = Boolean(barsSnapshot);
  barsSnapshot = null;
  focusPeekStart = 0;
  if (focusPeeking) hidePanel();
  focusPeeking = false;
  if (wasFocused) setTimeout(checkDueReminders, 120);
}

function toggleDock() {
  leaveFocus();
  if (visible || pendingShow) suppressDock();
  else revealDock();
  notifySettings();
}

// 专注模式不覆盖用户设置。单栏快捷键只恢复该栏，并结束本次专注。
function toggleBothBars() {
  if (barsSnapshot) {
    const previous = barsSnapshot;
    leaveFocus();
    topbarSuppressed = previous.topbarSuppressed;
    dockSuppressed = previous.dockSuppressed;
    if (topbarEnabled()) syncTopbarVisibility();
    if (previous.dockVisible && !isForegroundFullscreen()) showPanel(false);
    notifySettings();
    return;
  }
  if (!topbarEnabled() && dockSuppressed) {
    toggleTopbar();
    revealDock();
    notifySettings();
    return;
  }
  if (!barShortcuts[2].registered && !config.focusPeek) return;
  barsSnapshot = { topbarSuppressed, dockSuppressed, dockVisible: visible || pendingShow || restoreDockAfterTray, startedAt: Date.now() };
  dismissNotifyIsland();
  const hadTopbar = topbarEnabled();
  topbarSuppressed = true;
  win32.endTrayPreview();
  if (alive(settingsWin)) settingsWin.close();
  suppressDock();
  if (hadTopbar) syncTopbarVisibility();
}

function pollFocusPeek(now = Date.now()) {
  if (!config.focusPeek) return;
  const p = screen.getCursorScreenPoint();
  const area = dockArea();
  const atEdge = inRect(p, { x: area.x + (area.width - config.hotZoneWidth) / 2,
    y: area.y + area.height - 10, width: config.hotZoneWidth, height: 10 });
  if (!focusPeeking) {
    if (!atEdge || isForegroundFullscreen()) { focusPeekStart = 0; return; }
    if (!focusPeekStart) focusPeekStart = now;
    if (now - focusPeekStart < 1500) return;
    focusPeeking = true;
    focusPeekStart = 0;
    showPanel(false);
    pollShellState();
  } else if (isForegroundFullscreen() || (!menuOpen && !atEdge && !inRect(p, panelTarget(), 24))) {
    hidePanel();
  }
}

function registerBarShortcuts() {
  if (globalShortcut && typeof globalShortcut.unregisterAll === 'function') {
    try { globalShortcut.unregisterAll(); } catch {}
  }
  for (const entry of barShortcuts) {
    const key = config[entry.key];
    entry.registered = false;
    try {
      if (typeof key === 'string' && key) entry.registered = globalShortcut.register(key, entry.toggle);
    } catch (error) { log('shortcut error', entry.key, error.message); }
    if (!entry.registered) console.warn('无法注册快捷键', entry.key, key);
  }
}

function resolveThemeLight(sampledLight) {
  if (config.themeMode === 'light') return true;
  if (config.themeMode === 'dark') return false;
  return Boolean(sampledLight);
}

function applyThemeModeToAll() {
  if (alive(topbarWin)) topbarWin.webContents.send('topbar-backdrop', resolveThemeLight(topbarLight));
  if (alive(panelWin)) panelWin.webContents.send('backdrop', resolveThemeLight(backdropLight));
  if (alive(winPickerWin)) winPickerWin.webContents.send('win-picker-backdrop', resolveThemeLight(winPickerLight || backdropLight));
  if (alive(trayWin)) trayWin.webContents.send('tray-backdrop', resolveThemeLight(trayLight || topbarLight));
  if (alive(sysinfoWin)) sysinfoWin.webContents.send('sysinfo-backdrop', resolveThemeLight(sysinfoLight || topbarLight));
  if (alive(controlWin)) controlWin.webContents.send('control-backdrop', resolveThemeLight(controlLight || topbarLight));
  if (alive(calendarWin)) calendarWin.webContents.send('calendar-backdrop', resolveThemeLight(calendarLight || topbarLight));
  if (alive(searchWin)) searchWin.webContents.send('search-backdrop', resolveThemeLight(searchLight || topbarLight));
  if (alive(wxIslandWin)) wxIslandWin.webContents.send('wx-island-backdrop', resolveThemeLight(topbarLight));
}

function sendAppearance(win) {
  if (!alive(win)) return;
  win.webContents.send('appearance', effectiveAppearance());
}

function pushAppearance() {
  for (const w of BrowserWindow.getAllWindows()) sendAppearance(w);
  applyThemeModeToAll();
}

// 在 Explorer 显示任务栏前同步撤下两个窗口，避免收起动画、延迟显示或触底唤起造成重叠。
function yieldDockToSystemTray() {
  restoreDockAfterTray ||= visible || pendingShow;
  dwellStart = leaveStart = focusPeekStart = 0;
  hidePanel({ immediate: true });
  hideHandleWindow();
}

function hidePanel({ immediate = false } = {}) {
  hideWinPicker({ immediate: true });
  focusPeeking = false;
  manualReveal = false;
  showSeq++;
  pendingShow = false;
  if (immediate) {
    clearTimeout(animTimer);
    animTimer = null;
    animating = false;
    // 收起动画期间 visible 已为 false，但窗口可能还留在屏幕上。
    if (alive(panelWin) && panelWin.isVisible()) panelWin.hide();
  }
  if (!alive(panelWin) || !visible) return;
  visible = false;
  stopBackdropWatch();
  stopDockBackdropWatch();
  panelWin.webContents.send('visible', false);
  topbarStatus.dockVisible = false;
  sendTopbarStatus();
  if (immediate) return;
  const finish = () => {
    if (!visible && alive(panelWin)) {
      panelWin.hide();
      if (!dockSuppressed && !isForegroundFullscreen()) showHandleIfNeeded();
    }
  };
  if (reducedMotion || activeScene().motion === 'off') {
    finish();
  } else {
    const b = panelWin.getBounds();
    slide(b.y, b.y + 18, 140, finish);
  }
}

// ---------- 鼠标感应循环 ----------
let dwellStart = 0;
let leaveStart = 0;
let pollTimer = null;
function pollCursor() {
  if (!alive(panelWin)) return;
  if (focusDeadline) checkFocusDeadline();
  if (activeScene().hide) return;
  if (islandQueue.current() && islandBlocked()) dismissNotifyIsland();
  if (barsSnapshot) return pollFocusPeek();
  if (dockSuppressed && !topbarEnabled()) return;
  const p = screen.getCursorScreenPoint();
  if (config.displayMode === 'follow-cursor') {
    const prevId = activeDisplay().id;
    activeDisplayCursor = p;
    const nextId = activeDisplay().id;
    if (prevId !== nextId && !menuOpen && !trayVisible && !winPickerVisible) {
      relayoutHandleOnce();
      setTimeout(() => {
        captureTopbarBackdrop();
        refreshDockBackdrop();
      }, 60);
    }
  }
  const deskState = win32.getDesktopState(process.pid);
  if (!deskState.isOwn && typeof deskState.onDesktop === 'boolean') {
    isOnDesktopNow = deskState.onDesktop;
  }
  const onDesktop = isOnDesktopNow;
  // 返回桌面只重置底栏的临时收起状态，顶栏遵循用户保存的选择。
  if (onDesktop && !prevDesktopState) {
    manualHidden = false;
  } else if (!onDesktop && prevDesktopState && visible) {
    armed = true;
  }
  prevDesktopState = onDesktop;

  const fullscreen = onDesktop ? false : isForegroundFullscreen();

  // 手动隐藏时无需轮询顶栏位置或检测热区。
  if (topbarEnabled() && alive(topbarWin)) {
    let overPill = false;
    if (!fullscreen) {
      const tb = topbarWin.getBounds();
      const lx = p.x - tb.x;
      const ly = p.y - tb.y;
      overPill = topbarWin.isVisible() && topbarRects.some((r) => lx >= r.x && lx <= r.x + r.width && ly >= r.y && ly <= r.y + r.height);
      const needsPeek = !onDesktop && ((config.topbarLayer || 'always') !== 'always' || isFgAppExcluded());
      const atTop = ly >= 0 && ly <= 5 && Math.abs(lx - tb.width / 2) <= 240;
      if (!needsPeek) {
        topbarPeek = false;
        topbarPeekLeaveAt = 0;
      } else if (atTop || (topbarPeek && (overPill || topbarMenuOpen))) {
        topbarPeek = true;
        topbarPeekLeaveAt = 0;
      } else if (topbarPeek) {
        if (!topbarPeekLeaveAt) topbarPeekLeaveAt = Date.now();
        if (Date.now() - topbarPeekLeaveAt >= 320) {
          topbarPeek = false;
          topbarPeekLeaveAt = 0;
        }
      }
    }
    applyTopbarLayerNow(fullscreen, overPill, deskState.desktopHwnd);
    // 点击穿透后渲染进程收不到 mouseleave，由主进程推送真实悬停状态供空闲收缩使用
    const hoverNow = Boolean(overPill || topbarMenuOpen);
    if (hoverNow !== topbarHoverSent) {
      topbarHoverSent = hoverNow;
      topbarWin.webContents.send('topbar-hover', hoverNow);
    }
  }

  if (dockSuppressed || win32.isTrayPreviewActive()) return;

  // 2) 底部 Dock 常驻逻辑：
  //    - 在桌面时：始终常驻显示（不受 dockAlwaysVisible 开关影响，并防 Win+D 被桌面遮住）；
  //    - 在应用窗口内：按 dockAlwaysVisible（智能常驻/抽屉模式）与窗口遮挡判断自动显隐。
  const d = activeDisplay();
  const dipToScreen = typeof screen.dipToScreenPoint === 'function' ? (pt) => screen.dipToScreenPoint(pt) : null;
  const dispPhys = displayToPhysicalRect(d, dipToScreen);
  const scrW = Math.max(1, dispPhys.right - dispPhys.left);
  const scrH = Math.max(1, dispPhys.bottom - dispPhys.top);
  const dockZonePx = Math.round((PANEL_H + BOTTOM_GAP + 14) * (d.scaleFactor || 1));
  const overlapNow = (!onDesktop && smartDock() && !fullscreen)
    ? win32.isForegroundOverlappingBottom(scrW, scrH, dockZonePx, process.pid, dispPhys)
    : false;
  // 前台是自身浮窗/系统托盘/菜单时返回 null，保持上次遮挡状态避免点击托盘时底栏误弹出
  const rawAutoHide =
    !onDesktop &&
    smartDock() &&
    (fullscreen || (overlapNow === null ? prevOverlapState : overlapNow));
  if (rawAutoHide) { overlapClearAt = 0; overlapFromWindow = !fullscreen; }
  else if (prevOverlapState && !overlapClearAt) overlapClearAt = Date.now();
  const shouldAutoHideForWindow = rawAutoHide ||
    (!onDesktop && !fullscreen && overlapFromWindow && prevOverlapState && overlapClearAt > 0 && Date.now() - overlapClearAt < OVERLAP_CLEAR_MS);
  if (!shouldAutoHideForWindow) overlapClearAt = 0;
  if (prevOverlapState && !shouldAutoHideForWindow) manualHidden = false;
  prevOverlapState = shouldAutoHideForWindow;
  const buttonDown = typeof win32.isMouseButtonDown === 'function' && win32.isMouseButtonDown();

  const shouldAlwaysShowDock = onDesktop || (smartDock() && !shouldAutoHideForWindow && !fullscreen);

  // 复用现有轮询，原生菜单延长预览时不会提前唤回。全屏和新出现的遮挡优先。
  const restore = restoreDockAfterTray && !fullscreen && !shouldAutoHideForWindow;
  restoreDockAfterTray = false;
  if (!visible) {
    if (pendingShow) return;
    if (fullscreen || onDesktop) {
      hideHandleWindow();
    } else if (!dockSuppressed && !win32.isTrayPreviewActive()) {
      showHandleIfNeeded();
    }
    // 在桌面或智能常驻无遮挡时自动常驻滑出底栏（按住鼠标拖动/调整窗口时延后到松手）
    if ((shouldAlwaysShowDock || restore) && !manualHidden && Date.now() > suppressUntil) {
      if (buttonDown) {
        if (restore) restoreDockAfterTray = true;
        dwellStart = 0;
        return;
      }
      dwellStart = 0;
      lastDockedAutoHide = false;
      showPanel(false);
      return;
    }
    const hovering = !fullscreen && inRect(p, hotZone());
    if (hovering !== handleDwelling) {
      handleDwelling = hovering;
      pushHandleState({ dwelling: hovering });
    }
    // 鼠标离开底部热区后才重新允许呼出：点击图标后底栏收起时不会被同一位置立刻唤回（消除闪烁）
    if (!hovering) hotZoneArmed = true;
    if (hovering && hotZoneArmed) {
      if (!dwellStart) dwellStart = Date.now();
      if (Date.now() - dwellStart >= (buttonDown ? Math.max(config.dwellMs, BUTTON_DWELL_MS) : config.dwellMs) && Date.now() > suppressUntil) {
        dwellStart = 0;
        manualHidden = false;
        lastDockedAutoHide = shouldAutoHideForWindow;
        showPanel(false);
      }
    } else dwellStart = 0;
  } else {
    if (panelWin.isMinimized()) panelWin.restore();
    if (onDesktop) {
      win32.ensureWindowAboveDesktop(panelWin.getNativeWindowHandle(), deskState.desktopHwnd);
      if (winPickerVisible && alive(winPickerWin)) {
        win32.ensureWindowAboveDesktop(winPickerWin.getNativeWindowHandle(), deskState.desktopHwnd);
      }
    }
    if (winPickerVisible && !winPickerPinned) {
      const overPicker =
        (winPickerCardRect && inRect(p, winPickerCardRect, 14)) ||
        (winPickerBridgeRect && inRect(p, winPickerBridgeRect, 6)) ||
        (winPickerTriggerRect && inRect(p, winPickerTriggerRect, 6));
      if (overPicker) {
        winPickerLeaveStart = 0;
      } else {
        if (!winPickerLeaveStart) winPickerLeaveStart = Date.now();
        if (Date.now() - winPickerLeaveStart >= 240) {
          winPickerLeaveStart = 0;
          hideWinPicker();
        }
      }
    } else {
      winPickerLeaveStart = 0;
    }
    const insidePicker = winPickerVisible && winPickerCardRect && inRect(p, winPickerCardRect, 18);
    const inside = inRect(p, panelWin.getBounds(), 28) || inRect(p, hotZone()) || insidePicker;
    if (inside) { armed = true; manualReveal = false; }

    // 在桌面或智能常驻无遮挡时保持常驻；Alt+Q 主动呼出后暂不自动收起，直至鼠标进入再离开
    if (shouldAlwaysShowDock || inside || menuOpen || winPickerVisible || (manualReveal && !armed)) {
      leaveStart = 0;
    } else if (armed || (smartDock() && shouldAutoHideForWindow)) {
      if (!leaveStart) leaveStart = Date.now();
      if (Date.now() - leaveStart >= (lastDockedAutoHide ? 380 : 280)) {
        leaveStart = 0;
        hidePanel();
      }
    } else leaveStart = 0;
  }
}

// ---------- 创建窗口 ----------
function createWindows() {
  const t = panelTarget();
  panelWin = new BrowserWindow({
    ...t,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'DewDock',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  panelWin.loadFile(path.join(__dirname, 'renderer', 'panel.html'));
  // 页面加载完成前发出的 state / visible 会丢失（冷启动时窗口先 show 后加载），这里补发一次
  panelWin.webContents.on('did-finish-load', () => {
    if (!panelWin || panelWin.isDestroyed()) return;
    sendAppearance(panelWin);
    panelWin.webContents.send('state', state);
    panelWin.webContents.send('windows', windowsPayload);
    if (visible) {
      panelWin.webContents.send('visible', true);
      panelWin.webContents.send('backdrop', resolveThemeLight(backdropLight));
      if (backdropImg) panelWin.webContents.send('backdrop-image', backdropImg);
    }
  });
  panelWin.on('blur', () => {
    if (smartDock() || isOnDesktopNow || focusPeeking || winPickerVisible) return;
    if (!menuOpen && armed) setTimeout(() => { if (visible && !menuOpen && !winPickerVisible && !isOnDesktopNow && alive(panelWin) && !inRect(screen.getCursorScreenPoint(), panelWin.getBounds(), 4)) hidePanel(); }, 120);
  });
  panelWin.on('closed', () => { panelWin = null; });

  // 底部触底指示条（160×12）改为按需创建、隐藏空闲自动销毁，省去 1 个常驻 Renderer 进程
  if (IS_SELFTEST) ensureHandleWindow();

  // 创建顶部三段式液态玻璃胶囊状态栏（仅覆盖居中胶囊与阴影区域，减小透明窗口显存）
  const tbInit = expectedTopbarBounds();
  topbarWin = new BrowserWindow({
    x: tbInit.x,
    y: tbInit.y,
    width: tbInit.width,
    height: tbInit.height,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'Glass Top Bar',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  topbarWin.setIgnoreMouseEvents(true);
  topbarWin.loadFile(path.join(__dirname, 'renderer', 'topbar.html'));
  topbarWin.webContents.on('did-finish-load', () => {
    if (!alive(topbarWin)) return;
    sendAppearance(topbarWin);
    sendTopbarStatus(true);
    if (topbarEnabled() && !IS_SELFTEST) {
      applyTopbarLayerNow();
      syncWorkArea();
      setTimeout(captureTopbarBackdrop, 120);
    }
  });
  topbarWin.on('closed', () => { topbarWin = null; });

  // 托盘浮窗与多窗口选择浮窗改为按需创建（空闲 25 秒自动销毁），减少常驻 Chromium 进程
  if (IS_SELFTEST) {
    ensureTrayWindow();
    ensureWinPickerWindow();
  }
}

function ensureHandleWindow() {
  if (alive(handleWin)) return handleWin;
  const b = expectedHandleBounds();
  handleWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  handleWin.setIgnoreMouseEvents(true);
  handleWin.loadFile(path.join(__dirname, 'renderer', 'handle.html'));
  handleWin.once('ready-to-show', () => {
    if (!alive(handleWin)) return;
    pushBackdrop();
    if (!visible && !dockSuppressed && !win32.isTrayPreviewActive() && !isForegroundFullscreen()) handleWin.showInactive();
  });
  handleWin.on('closed', () => { handleWin = null; });
  return handleWin;
}

function ensureTrayWindow() {
  if (alive(trayWin)) return trayWin;
  const d = activeDisplay ? activeDisplay() : screen.getPrimaryDisplay();
  trayWin = new BrowserWindow({
    x: Math.round(d.bounds.x + (d.bounds.width - (368 + WIN_PAD * 2)) / 2),
    y: d.bounds.y + 42 - WIN_PAD,
    width: 368 + WIN_PAD * 2,
    height: 260 + WIN_PAD * 2,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'Glass Tray',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  trayWin.loadFile(path.join(__dirname, 'renderer', 'tray.html'));
  trayWin.on('blur', () => {
    if (!trayMenuOpen && !processDialogOpen && trayVisible) setTimeout(() => { if (!trayMenuOpen && !processDialogOpen && trayVisible) hideTrayPopup(); }, 100);
  });
  trayWin.on('closed', () => { clearInterval(trayExitTimer); trayWin = null; });
  return trayWin;
}

function ensureWinPickerWindow() {
  if (alive(winPickerWin)) return winPickerWin;
  const d = activeDisplay ? activeDisplay() : screen.getPrimaryDisplay();
  winPickerWin = new BrowserWindow({
    x: Math.round(d.bounds.x + (d.bounds.width - (304 + PICKER_PAD * 2)) / 2),
    y: d.bounds.y + d.bounds.height - 260,
    width: 304 + PICKER_PAD * 2,
    height: 160 + PICKER_PAD * 2,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'Glass Window Picker',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  winPickerWin.loadFile(path.join(__dirname, 'renderer', 'winpicker.html'));
  winPickerWin.on('blur', () => {
    if (!winPickerVisible) return;
    setTimeout(() => {
      if (!winPickerVisible || !alive(winPickerWin) || winPickerWin.isFocused()) return;
      if (Date.now() - winPickerLastOpenedAt < 220) return;
      const p = screen.getCursorScreenPoint();
      const overTrigger = winPickerTriggerRect && inRect(p, winPickerTriggerRect, 4);
      if (!overTrigger) hideWinPicker();
    }, 100);
  });
  winPickerWin.on('closed', () => { winPickerWin = null; });
  return winPickerWin;
}

// ---------- 底部 Dock 多窗口选择浮窗逻辑 ----------
function setWinPickerBoundsSafe(bounds) {
  if (!alive(winPickerWin)) return;
  const cur = winPickerWin.getBounds();
  const sizeChanged = cur.width !== bounds.width || cur.height !== bounds.height;
  if (sizeChanged) {
    try { winPickerWin.setResizable(true); } catch {}
  }
  winPickerWin.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
  if (sizeChanged) {
    try { winPickerWin.setResizable(false); } catch {}
  }
}

function captureWinPickerBackdrop(bounds) {
  if (nativeTheme.prefersReducedTransparency) return null;
  let excludedHwnd = null;
  try {
    if (alive(winPickerWin) && winPickerWin.isVisible()) {
      excludedHwnd = winPickerWin.getNativeWindowHandle();
      win32.setWindowCaptureExcluded(excludedHwnd, true);
    }
    return captureBackdropUnder(bounds, PICKER_PAD);
  } finally {
    if (excludedHwnd) win32.setWindowCaptureExcluded(excludedHwnd, false);
  }
}

const WIN_THUMB_TTL_MS = 15000;
const winThumbCache = new Map(); // id -> { url, ts, title }
function getCachedWinThumb(w) {
  if (!w || !w.id) return '';
  const cached = winThumbCache.get(String(w.id));
  if (!cached) return '';
  if (Date.now() - cached.ts > WIN_THUMB_TTL_MS) {
    winThumbCache.delete(String(w.id));
    return '';
  }
  if (cached.title !== String(w.title || '')) {
    winThumbCache.delete(String(w.id));
    return '';
  }
  return cached.url;
}
let thumbWorker = null;
let thumbWorkerIdleTimer = null;
let thumbReqSeq = 0;
const thumbPending = new Map();

function stopThumbWorker() {
  if (thumbWorkerIdleTimer) { clearTimeout(thumbWorkerIdleTimer); thumbWorkerIdleTimer = null; }
  if (thumbWorker) {
    try { thumbWorker.kill(); } catch {}
    thumbWorker = null;
  }
  for (const { timer, resolve } of thumbPending.values()) {
    clearTimeout(timer);
    resolve(null);
  }
  thumbPending.clear();
}

function scheduleThumbWorkerIdleStop() {
  if (thumbWorkerIdleTimer) clearTimeout(thumbWorkerIdleTimer);
  thumbWorkerIdleTimer = setTimeout(() => {
    thumbWorkerIdleTimer = null;
    if (!thumbPending.size) stopThumbWorker();
  }, 12000);
}

function ensureThumbWorker() {
  if (thumbWorker) return thumbWorker;
  if (!utilityProcess || typeof utilityProcess.fork !== 'function') return null;
  const workerPath = path.join(__dirname, 'lib', 'thumb-worker.js');
  if (!fs.existsSync(workerPath)) return null;
  try {
    const child = utilityProcess.fork(workerPath, [], { serviceName: 'DewDockThumbWorker' });
    child.on('message', (data) => {
      if (child !== thumbWorker || !data || !thumbPending.has(data.reqId)) return;
      const entry = thumbPending.get(data.reqId);
      thumbPending.delete(data.reqId);
      clearTimeout(entry.timer);
      if (data.ok && data.buffer && data.width && data.height) {
        entry.resolve({ buffer: Buffer.from(data.buffer), width: data.width, height: data.height });
      } else {
        entry.resolve(null);
      }
      if (!thumbPending.size) scheduleThumbWorkerIdleStop();
    });
    child.on('exit', () => {
      // A timed-out worker may exit after its replacement has accepted new requests.
      if (thumbWorker !== child) return;
      thumbWorker = null;
      stopThumbWorker();
    });
    child.on('error', () => { if (thumbWorker === child) stopThumbWorker(); });
    thumbWorker = child;
    return child;
  } catch {
    return null;
  }
}

function captureWindowBitmapIsolated(id, maxW = 240, maxH = 148) {
  const hwndAddr = Number(id);
  if (!Number.isSafeInteger(hwndAddr) || hwndAddr <= 0) return Promise.resolve(null);
  const worker = ensureThumbWorker();
  if (!worker) return Promise.resolve(null);
  if (thumbWorkerIdleTimer) { clearTimeout(thumbWorkerIdleTimer); thumbWorkerIdleTimer = null; }
  const reqId = ++thumbReqSeq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (thumbPending.has(reqId)) {
        thumbPending.delete(reqId);
        resolve(null);
        // 超时说明某个窗口 PrintWindow 卡住，直接终止并清理隔离进程，不影响主进程
        stopThumbWorker();
      }
    }, 1500);
    thumbPending.set(reqId, { resolve, timer });
    try {
      worker.postMessage({ reqId, hwnd: hwndAddr, maxW, maxH });
    } catch {
      thumbPending.delete(reqId);
      clearTimeout(timer);
      resolve(null);
      if (thumbWorker === worker && !thumbPending.size) scheduleThumbWorkerIdleStop();
    }
  });
}

function captureWinPickerThumbsAsync(windows, seq) {
  if (!Array.isArray(windows) || !windows.length) return;
  let idx = 0;
  const step = async () => {
    if (!winPickerVisible || seq !== winPickerSeq || !alive(winPickerWin)) return;
    if (idx >= windows.length) return;
    const w = windows[idx++];
    if (w && w.id && !w.minimized) {
      try {
        const bmp = await captureWindowBitmapIsolated(w.id, 240, 148);
        if (bmp && bmp.buffer && bmp.width && bmp.height && winPickerVisible && seq === winPickerSeq && alive(winPickerWin)) {
          const url = jpegDataUrl(nativeImage.createFromBitmap(bmp.buffer, { width: bmp.width, height: bmp.height }), 78);
          winThumbCache.set(String(w.id), { url, ts: Date.now(), title: String(w.title || '') });
          if (winThumbCache.size > 12) {
            const firstKey = winThumbCache.keys().next().value;
            if (firstKey) winThumbCache.delete(firstKey);
          }
          winPickerWin.webContents.send('win-picker-thumbs', { [w.id]: url });
        }
      } catch {}
    }
    if (winPickerVisible && seq === winPickerSeq && alive(winPickerWin)) {
      setTimeout(step, 12);
    }
  };
  setTimeout(step, 16);
}

function showWinPicker(req, { pinned = false, focus = false } = {}) {
  cancelPopupIdleDestroy('winPicker');
  if (!alive(panelWin) || !visible || menuOpen) return;
  ensureWinPickerWindow();
  if (!alive(winPickerWin)) return;
  const group = resolveWindowGroup(windowsPayload, req && req.groupKey, state.pins);
  if (!group) {
    hideWinPicker();
    return;
  }
  clearTimeout(winPickerHoverTimer);
  winPickerHoverTimer = null;
  clearTimeout(winPickerHideTimer);
  winPickerHideTimer = null;
  winPickerLeaveStart = 0;

  const pickerMode = 'cards';
  const pb = panelWin.getBounds();
  const anchorScreenX = pb.x + (Number(req.anchorX) || Math.round(pb.width / 2));
  const dockTopY = pb.y + WIN_PAD;
  const layout = computeWinPickerBounds({
    anchorX: anchorScreenX,
    dockTopY,
    workArea: dockArea(),
    itemCount: group.windows.length,
    pad: PICKER_PAD,
    mode: pickerMode,
  });

  winPickerGroupKey = group.groupKey;
  winPickerPinned = Boolean(pinned);
  winPickerAnchorScreenX = anchorScreenX;
  winPickerCardRect = layout.cardRect;
  const tr = req.tileRect || { left: (req.anchorX || 0) - 36, top: WIN_PAD + 12, width: 72, height: 60 };
  winPickerTriggerRect = {
    x: pb.x + tr.left,
    y: pb.y + tr.top,
    width: tr.width,
    height: tr.height,
  };
  // 悬停桥接走廊：连接触发图标顶部到浮窗底边，鼠标垂直/微斜上移进入浮窗时绝不中途收起
  const bridgeW = Math.max(winPickerTriggerRect.width + 36, 128);
  winPickerBridgeRect = {
    x: Math.round(anchorScreenX - bridgeW / 2),
    y: layout.cardRect.y + layout.cardRect.height - 4,
    width: bridgeW,
    height: Math.max(16, winPickerTriggerRect.y + winPickerTriggerRect.height - (layout.cardRect.y + layout.cardRect.height) + 8),
  };

  setWinPickerBoundsSafe(layout);
  const snap = captureWinPickerBackdrop(layout);
  if (snap) {
    winPickerLight = winPickerLight ? snap.lum >= 0.42 : snap.lum > 0.50;
    winPickerWin.webContents.send('win-picker-backdrop-image', snap.url);
    winPickerWin.webContents.send('win-picker-backdrop', resolveThemeLight(winPickerLight));
  } else {
    winPickerWin.webContents.send('win-picker-backdrop-image', '');
    winPickerWin.webContents.send('win-picker-backdrop', resolveThemeLight(backdropLight));
  }

  winPickerData = {
    ...group,
    mode: pickerMode,
    windows: group.windows.map((w) => {
      const thumb = getCachedWinThumb(w);
      return thumb ? { ...w, thumb } : w;
    }),
    originX: layout.originX,
    focusFirst: Boolean(focus && req.trigger === 'keyboard'),
  };
  winPickerWin.webContents.send('win-picker-data', winPickerData);
  winPickerVisible = true;
  winPickerLastOpenedAt = Date.now();
  const mySeq = ++winPickerSeq;
  const openPicker = (afterLoad = false) => {
    if (!alive(winPickerWin) || mySeq !== winPickerSeq || !winPickerVisible) return;
    if (afterLoad) winPickerWin.webContents.send('win-picker-data', winPickerData);
    if (focus) winPickerWin.show();
    else winPickerWin.showInactive();
    winPickerWin.setAlwaysOnTop(true, 'pop-up-menu');
    winPickerWin.webContents.send('win-picker-visible', true);
    captureWinPickerThumbsAsync(group.windows, mySeq);
  };
  if (typeof winPickerWin.webContents.isLoading === 'function' && winPickerWin.webContents.isLoading()) winPickerWin.webContents.once('did-finish-load', () => openPicker(true));
  else openPicker(false);
}

function hideWinPicker({ immediate = false, restoreFocus = false } = {}) {
  clearTimeout(winPickerHoverTimer);
  winPickerHoverTimer = null;
  clearTimeout(winPickerHideTimer);
  winPickerHideTimer = null;
  winPickerLeaveStart = 0;
  const seq = ++winPickerSeq;
  if (!alive(winPickerWin)) {
    winPickerVisible = false;
    winPickerPinned = false;
    winPickerGroupKey = '';
    return;
  }
  const wasVisible = winPickerVisible;
  winPickerVisible = false;
  winPickerPinned = false;
  winPickerGroupKey = '';
  winPickerCardRect = null;
  winPickerTriggerRect = null;
  winPickerBridgeRect = null;
  if (wasVisible) winPickerWin.webContents.send('win-picker-visible', false);
  if (immediate) {
    if (winPickerWin.isVisible()) winPickerWin.hide();
  } else if (wasVisible) {
    winPickerHideTimer = setTimeout(() => {
      if (seq === winPickerSeq && !winPickerVisible && alive(winPickerWin)) winPickerWin.hide();
    }, 150);
  }
  schedulePopupIdleDestroy('winPicker', () => winPickerWin, (v) => { winPickerWin = v; }, () => winPickerVisible, () => winThumbCache.clear());
  if (restoreFocus && alive(panelWin) && visible) {
    panelWin.focus();
  }
}

function syncWinPickerLive() {
  if (!winPickerVisible || !winPickerGroupKey || !alive(winPickerWin) || !alive(panelWin)) return;
  const group = resolveWindowGroup(windowsPayload, winPickerGroupKey, state.pins);
  if (!group) {
    hideWinPicker();
    return;
  }
  const pickerMode = 'cards';
  const prevCount = winPickerData && Array.isArray(winPickerData.windows) ? winPickerData.windows.length : 0;
  let originX = winPickerData ? winPickerData.originX : 152;
  if (group.windows.length !== prevCount) {
    const dockTopY = panelWin.getBounds().y + WIN_PAD;
    const layout = computeWinPickerBounds({
      anchorX: winPickerAnchorScreenX,
      dockTopY,
      workArea: dockArea(),
      itemCount: group.windows.length,
      pad: PICKER_PAD,
      mode: pickerMode,
    });
    winPickerCardRect = layout.cardRect;
    originX = layout.originX;
    setWinPickerBoundsSafe(layout);
  }
  const enriched = {
    ...group,
    mode: pickerMode,
    windows: group.windows.map((w) => {
      const thumb = getCachedWinThumb(w);
      const closing = dockClosingWindows.has(w.id);
      return { ...w, ...(thumb ? { thumb } : {}), closing };
    }),
    originX,
    focusFirst: false,
  };
  const nextSig = JSON.stringify(enriched.windows.map((w) => [w.id, w.displayTitle, w.active, w.minimized, w.closing]));
  const prevSig = winPickerData ? JSON.stringify(winPickerData.windows.map((w) => [w.id, w.displayTitle, w.active, w.minimized, w.closing])) : '';
  if (nextSig !== prevSig) {
    winPickerData = enriched;
    winPickerWin.webContents.send('win-picker-data', winPickerData);
    captureWinPickerThumbsAsync(group.windows, winPickerSeq);
  }
}

// ---------- 自绘液态玻璃托盘浮窗逻辑 ----------
const TRAY_FRIENDLY_NAMES = {
  weixin: '微信',
  wechat: '微信',
  flclash: 'FlClash',
  'cc-switch': 'CC Switch',
  cloudmusic: '网易云音乐',
  hipstray: '火绒安全',
  awesun: '向日葵',
  onedrive: 'OneDrive',
  onenotem: 'OneNote',
  snipaste: 'Snipaste',
  leigod: '雷神加速器',
  phoneexperiencehost: '手机连接',
  securityhealthsystray: '安全中心',
  copilotapp: 'Copilot',
  'deepseek harness': 'DeepSeek',
  argus: 'Argus',
  'argus-admin': 'Argus 服务',
};

const TRAY_PAD = 24;

function scanTrayAppsAsync() {
  if (trayScanPromise) return trayScanPromise;
  trayScanPromise = new Promise((resolve) => {
    const script = path.join(__dirname, 'lib', 'scan-tray.ps1');
    if (!fs.existsSync(script)) return resolve(trayItems);
    const iconDir = path.join(DATA_DIR, 'icons');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-IconDir', iconDir],
      { windowsHide: true, timeout: 12000, maxBuffer: 1024 * 1024 },
      async (err, stdout) => {
        if (err || !stdout) {
          if (err) log('scanTrayAppsAsync failed', err.message);
          return resolve(trayItems);
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          const list = Array.isArray(parsed) ? parsed : [parsed];
          const enriched = await Promise.all(
            list.map(async (it) => {
              const name = TRAY_FRIENDLY_NAMES[it.base] || (it.tip ? it.tip.slice(0, 10) : it.base);
              const icon = readIcon(it.iconFile) || await iconForExe(it.path, name);
              return { ...it, name, icon };
            })
          );
          // 扫描和图标读取期间应用可能已退出，只有核对过的结果才能覆盖缓存。
          updateTrayItems(enriched);
          trayCacheReady = true;
          resolve(trayItems);
        } catch {
          resolve(trayItems);
        }
      }
    );
  }).finally(() => {
    trayScanPromise = null;
  });
  return trayScanPromise;
}

function trayPopupBounds(count) {
  const d = activeDisplay();
  const cols = 6;
  const rows = Math.max(1, Math.min(4, Math.ceil(Math.max(count, 1) / cols)));
  const cardW = 382;
  const cardH = 66 + rows * 52;
  return {
    x: Math.round(d.bounds.x + (d.bounds.width - cardW) / 2) - TRAY_PAD,
    y: d.bounds.y + 48 - TRAY_PAD,
    width: cardW + TRAY_PAD * 2,
    height: cardH + TRAY_PAD * 2,
  };
}

// 托盘可见时只按一份 PID 快照清理缓存，不重扫注册表、不读取图标或重新截取后景。
function updateTrayItems(items = trayItems) {
  const live = items.length ? win32.runningPids() : null;
  if (live && items.some(it => !live.has(it.pid))) {
    const remaining = [];
    for (const it of items) {
      if (live.has(it.pid)) {
        remaining.push(it);
        continue;
      }
      // 多进程应用的首个 PID 可能只是辅助进程。保留旧对象以便检测 PID 变化并刷新点击目标。
      const pids = it.pids?.filter(pid => live.has(pid));
      if (pids?.length) remaining.push({ ...it, pid: pids[0], pids });
    }
    items = remaining;
  }
  if (items === trayItems) return;
  const previous = trayItems;
  trayItems = items;
  if (!trayVisible || !alive(trayWin)) return;
  if (previous.length === items.length && items.every((it, i) =>
    it.base === previous[i].base && it.pid === previous[i].pid)) return;
  trayPopupSeq++;
  cancelTrayLookup();
  if (previous.length !== items.length) trayWin.setBounds(trayPopupBounds(items.length));
  trayWin.webContents.send('tray-items', items);
}

async function showTrayPopup() {
  cancelPopupIdleDestroy('tray');
  hideWinPicker({ immediate: true });
  if (typeof hideControlPopup === 'function') hideControlPopup();
  ensureTrayWindow();
  if (!alive(trayWin)) return;
  if (trayVisible && trayWin.isVisible()) {
    updateTrayItems();
    return scanTrayAppsAsync();
  }
  // 0 延迟秒开：不再阻塞等待 PowerShell 扫描完成，若缓存未就绪先弹出窗口再异步填充
  const seq = ++trayPopupSeq;
  const warm = trayCacheReady;
  if (warm) updateTrayItems();
  const items = trayItems;
  if (seq !== trayPopupSeq || !alive(trayWin) || (dockSuppressed && !topbarEnabled())) return;
  const b = trayPopupBounds(items.length);
  trayWin.setBounds(b);
  // 确保窗口隐藏状态下抓取正后方真实画面
  const snap = !nativeTheme.prefersReducedTransparency ? captureBackdropUnder(b) : null;
  if (snap) {
    trayBackdropImg = snap.url;
    trayLight = trayLight ? snap.lum >= 0.42 : snap.lum > 0.50;
    trayWin.webContents.send('tray-backdrop-image', trayBackdropImg);
    trayWin.webContents.send('tray-backdrop', resolveThemeLight(trayLight));
  } else {
    trayWin.webContents.send('tray-backdrop-image', '');
    trayWin.webContents.send('tray-backdrop', resolveThemeLight(topbarLight));
  }
  trayWin.webContents.send('tray-items', items);
  trayVisible = true;
  topbarStatus.trayVisible = true;
  sendTopbarStatus();
  const openTray = (afterLoad = false) => {
    if (!alive(trayWin) || seq !== trayPopupSeq || !trayVisible) return;
    if (afterLoad) {
      if (trayBackdropImg) {
        trayWin.webContents.send('tray-backdrop-image', trayBackdropImg);
        trayWin.webContents.send('tray-backdrop', resolveThemeLight(trayLight));
      }
      trayWin.webContents.send('tray-items', items);
    }
    trayWin.show();
    trayWin.setAlwaysOnTop(true, 'pop-up-menu');
    trayWin.webContents.send('tray-visible', true);
  };
  if (typeof trayWin.webContents.isLoading === 'function' && trayWin.webContents.isLoading()) trayWin.webContents.once('did-finish-load', () => openTray(true));
  else openTray(false);

  // 只有浮窗可见时检查退出。原生菜单会关闭浮窗，重开前也会核对缓存。
  clearInterval(trayExitTimer);
  trayExitTimer = setInterval(updateTrayItems, 150);
  scanTrayAppsAsync();
}

function hideTrayPopup() {
  cancelTrayLookup();
  trayPopupSeq++;
  if (!alive(trayWin) || !trayVisible) return;
  trayVisible = false;
  clearInterval(trayExitTimer);
  trayExitTimer = null;
  trayLastHiddenAt = Date.now();
  topbarStatus.trayVisible = false;
  sendTopbarStatus();
  trayWin.webContents.send('tray-visible', false);
  setTimeout(() => {
    if (!trayVisible && alive(trayWin)) trayWin.hide();
  }, 150);
  schedulePopupIdleDestroy('tray', () => trayWin, (v) => { trayWin = v; }, () => trayVisible, () => { trayBackdropImg = ''; });
}

function toggleTrayPopup() {
  if (trayVisible) {
    hideTrayPopup();
  } else if (Date.now() - trayLastHiddenAt > 240) {
    showTrayPopup();
  }
}

// ---------- 顶栏系统性能 & 正在播放详情浮窗 ----------
const SYSINFO_PAD = 18;
let sysinfoWin = null;
let sysinfoVisible = false;
let sysinfoLastHiddenAt = 0;
let sysinfoTab = 'perf';
let sysinfoDetails = null;
let sysinfoPollTimer = null;
let sysinfoGpu = false;
let sysinfoAbortController = null;
let sysinfoActiveRequest = null;
let sysinfoLight = false;

function sysinfoBounds() {
  const d = activeDisplay();
  const cardW = Math.min(432, d.bounds.width - SYSINFO_PAD * 2);
  const cardH = Math.min(444, d.bounds.height - 56 - SYSINFO_PAD);
  return {
    x: Math.round(d.bounds.x + (d.bounds.width - cardW) / 2) - SYSINFO_PAD,
    y: d.bounds.y + 48 - SYSINFO_PAD,
    width: cardW + SYSINFO_PAD * 2,
    height: cardH + SYSINFO_PAD * 2,
  };
}

function getSysinfoPayload(switchTab = false) {
  return {
    tab: sysinfoTab,
    switchTab: Boolean(switchTab),
    cpuMem: topbarStatus.cpuMem || null,
    media: sysinfoTab === 'media' ? mediaDetailsPayload(switchTab) : null,
    gpuEnabled: sysinfoGpu,
    details: sysinfoTab === 'perf' ? sysinfoDetails : null,
  };
}

function pushSysinfoData(switchTab = false) {
  if (alive(sysinfoWin) && sysinfoVisible) {
    sysinfoWin.webContents.send('sysinfo-data', getSysinfoPayload(switchTab));
  }
}

function stopSysinfoSampling() {
  lastDetailsCover = '';
  clearInterval(sysinfoPollTimer);
  sysinfoPollTimer = null;
  sysinfoAbortController?.abort();
  sysinfoAbortController = null;
  sysinfoActiveRequest = null;
  sysinfoDetails = null;
}
function startSysinfoSampling() {
  stopSysinfoSampling();
  if (!sysinfoVisible || sysinfoTab !== 'perf') return;
  sysinfoAbortController = new AbortController();
  pollSysinfoOnce();
  sysinfoPollTimer = setInterval(pollSysinfoOnce, 2000);
}
async function pollSysinfoOnce() {
  if (!sysinfoVisible || sysinfoTab !== 'perf' || !sysinfoAbortController || sysinfoActiveRequest) return;
  const ac = sysinfoActiveRequest = sysinfoAbortController;
  try {
    const snap = await fetchSystemDetailsAsync({ signal: ac.signal, gpu: sysinfoGpu });
    if (ac.signal.aborted || !sysinfoVisible || sysinfoTab !== 'perf') return;
    if (snap) {
      // 同名 electron.exe 可能来自其他应用，归属仅按本应用及已启动的辅助进程 PID 确认。
      const ours = new Set([process.pid, mediaProc?.pid, wechatToastProc?.pid, thumbWorker?.pid, controlCenter.workerPid?.(), snap.samplerPid]);
      for (const metric of app.getAppMetrics?.() || []) ours.add(metric.pid);
      for (const p of snap.processes) p.ours = ours.has(p.pid);
    }
    sysinfoDetails = snap || { unavailable: true };
    pushSysinfoData();
  } catch (err) {
    if (!ac.signal.aborted) { sysinfoDetails = { unavailable: true }; pushSysinfoData(); }
  } finally {
    if (sysinfoActiveRequest === ac) sysinfoActiveRequest = null;
  }
}

function ensureSysinfoWindow() {
  if (alive(sysinfoWin)) return sysinfoWin;
  const b = sysinfoBounds();
  sysinfoWin = new BrowserWindow({
    ...b,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'Glass System Info',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  sysinfoWin.loadFile(path.join(__dirname, 'renderer', 'sysinfo.html'));
  sysinfoWin.webContents.on('did-finish-load', () => sendAppearance(sysinfoWin));
  sysinfoWin.on('blur', () => {
    if (sysinfoVisible && !mediaDialogOpen && !processDialogOpen) hideSysinfoPopup();
  });
  sysinfoWin.on('closed', () => {
    sysinfoWin = null;
    sysinfoVisible = false;
    stopSysinfoSampling();
  });
  return sysinfoWin;
}

function showSysinfoPopup(tab = 'perf') {
  cancelPopupIdleDestroy('sysinfo');
  hideTrayPopup();
  hideWinPicker({ immediate: true });
  if (typeof hideCalendarPopup === 'function') hideCalendarPopup();
  if (typeof hideSearchPopup === 'function') hideSearchPopup();
  if (typeof hideControlPopup === 'function') hideControlPopup();
  sysinfoTab = tab === 'media' ? 'media' : 'perf';
  const win = ensureSysinfoWindow();
  const b = sysinfoBounds();
  win.setBounds(b);
  const snap = !nativeTheme.prefersReducedTransparency ? captureBackdropUnder(b, SYSINFO_PAD) : null;
  const sendAndShow = () => {
    if (!alive(win)) return;
    if (snap) {
      sysinfoLight = sysinfoLight ? snap.lum >= 0.42 : snap.lum > 0.50;
      win.webContents.send('sysinfo-backdrop-image', snap.url);
      win.webContents.send('sysinfo-backdrop', resolveThemeLight(sysinfoLight));
    } else {
      win.webContents.send('sysinfo-backdrop-image', '');
      win.webContents.send('sysinfo-backdrop', resolveThemeLight(topbarLight));
    }
    sysinfoVisible = true;
    win.webContents.send('sysinfo-data', getSysinfoPayload(true));
    win.show();
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.focus();
    win.webContents.send('sysinfo-visible', true);
    startSysinfoSampling();
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', sendAndShow);
  else sendAndShow();
}

function hideSysinfoPopup() {
  stopSysinfoSampling();
  if (!sysinfoVisible || !alive(sysinfoWin)) {
    sysinfoVisible = false;
    return;
  }
  sysinfoVisible = false;
  sysinfoLastHiddenAt = Date.now();
  sysinfoWin.webContents.send('sysinfo-visible', false);
  setTimeout(() => {
    if (!sysinfoVisible && alive(sysinfoWin)) sysinfoWin.hide();
  }, 150);
  schedulePopupIdleDestroy('sysinfo', () => sysinfoWin, (v) => { sysinfoWin = v; }, () => sysinfoVisible);
}

function toggleSysinfoPopup(tab = 'perf') {
  if (sysinfoVisible && sysinfoTab === tab) {
    hideSysinfoPopup();
  } else if (sysinfoVisible) {
    sysinfoTab = tab;
    startSysinfoSampling();
    pushSysinfoData(true);
  } else if (Date.now() - sysinfoLastHiddenAt > 200) {
    showSysinfoPopup(tab);
  }
}

// ---------- 顶栏液态玻璃控制中心（Wi-Fi / 蓝牙 / 亮度 / 音量 / 专注模式） ----------
const CONTROL_PAD = 6;
const controlCenter = createControlCenter();
const { monitorValues, planBrightness, createBrightnessQueue } = require('./lib/brightness');
const quickLinks = { quickNight:'ms-settings:nightlight', quickPower:'ms-settings:powersleep', quickSnip:'ms-screenclip:' };
function quickSettings() {
  return { quickNight:!!config.quickNight, quickPower:!!config.quickPower, quickSnip:!!config.quickSnip };
}
let controlWin = null;
let controlVisible = false;
let controlLastHiddenAt = 0;
let controlLight = false;
let controlStateCache = {
  volume: 50,
  hasVolume: true,
  muted: false,
  monitors: [], brightness: 0, hasBrightness: false,
  hasWifi: true,
  wifiOn: true,
  wifiSsid: '',
  hasBluetooth: true,
  bluetoothOn: false,
};

function getControlPayload() {
  const appCfg = getAppearanceConfig(config);
  return {
    ...controlStateCache,
    ...quickSettings(),
    linkedBrightness: config.linkedBrightness === true,
    canRestoreBrightness: planBrightness(controlStateCache.monitors, config.brightnessPreset).length > 0,
    focusActive: Boolean(barsSnapshot),
    nativeTaskbarHidden: win32.isNativeTaskbarHidden(),
    batteryText: formatBatteryLabel(topbarStatus.battery || win32.getBatteryStatus()),
    controlTiles: appCfg.controlTiles,
    themeMode: appCfg.themeMode,
  };
}

function pushControlData() {
  if (alive(controlWin) && controlVisible) {
    controlWin.webContents.send('control-data', getControlPayload());
  }
}

let controlRevision = 0;
let controlRefreshTimer;
let lastBrightnessRead = 0;
let wheelBrightness = 0;
let wheelReading = false;
let brightnessFeedback = '';
function controlNotice(notice) {
  if (controlVisible && alive(controlWin)) controlWin.webContents.send('control-data', { ...getControlPayload(), notice });
  else sendControlFeedback(notice);
}
function scheduleControlRefresh() {
  clearTimeout(controlRefreshTimer);
  controlRefreshTimer = setTimeout(refreshControlStateAsync, 360);
}
async function refreshControlStateAsync() {
  const revision = controlRevision;
  const st = await controlCenter.getState().catch(() => null);
  if (!st || revision !== controlRevision || brightnessWrites.busy()) return null;
  lastBrightnessRead = Date.now();
  controlStateCache = st;
  if (controlVisible && alive(controlWin)) {
    const bounds = controlBounds();
    if (bounds.height !== controlWin.getBounds().height) controlWin.setBounds(bounds);
    pushControlData();
  }
  return st;
}
const brightnessWrites = createBrightnessQueue((value, id) => controlCenter.setBrightness(value, id), failed => {
  if (failed) controlNotice('部分亮度设置未生效，请检查显示器连接');
  else sendControlFeedback(brightnessFeedback);
  scheduleControlRefresh();
});
function adjustBrightness(request) {
  const changes = planBrightness(controlStateCache.monitors, request, config.linkedBrightness === true);
  if (!changes.length) {
    controlNotice('未找到匹配的显示器');
    scheduleControlRefresh();
    return;
  }
  controlRevision++;
  clearTimeout(controlRefreshTimer);
  for (const {instanceName, brightness} of changes) {
    const monitor = controlStateCache.monitors.find(m => m.instanceName === instanceName);
    monitor.brightness = brightness;
  }
  controlStateCache.brightness = controlStateCache.monitors[0].brightness;
  brightnessFeedback = Array.isArray(request) ? '已恢复亮度' : '亮度 ' + changes[0].brightness + '%';
  brightnessWrites.enqueue(changes);
  if (changes.length > 1 || Array.isArray(request)) pushControlData();
}
async function adjustBrightnessByWheel(delta) {
  wheelBrightness += delta;
  if (wheelReading) return;
  // First gesture reads the real panel, not the startup placeholder. Coalesce input while WMI is busy.
  if (!brightnessWrites.busy() && Date.now() - lastBrightnessRead > 2000) {
    wheelReading = true;
    const st = await refreshControlStateAsync();
    wheelReading = false;
    if (!st) { wheelBrightness = 0; return sendControlFeedback('暂时无法读取亮度'); }
  }
  const step = wheelBrightness;
  wheelBrightness = 0;
  const primary = controlStateCache.monitors?.[0];
  if (!primary) return sendControlFeedback('当前显示器不支持亮度调节');
  adjustBrightness({ instanceName: primary.instanceName, brightness: primary.brightness + step });
}

function controlBounds() {
  const d = activeDisplay();
  const cardW = Math.min(348, d.bounds.width - 32);
  const cardH = Math.min(d.bounds.height - 64, !controlStateCache.hasBrightness ? 248 : controlStateCache.monitors?.length > 1 ? 404 : 324);
  // 锚定在灵动岛右侧区域下方（靠近音量/Wi-Fi 图标）
  const targetX = Math.round(d.bounds.x + (d.bounds.width + 60) / 2);
  const clampedX = Math.max(d.bounds.x + 16, Math.min(d.bounds.x + d.bounds.width - cardW - 16, targetX));
  return {
    x: clampedX - CONTROL_PAD,
    y: d.bounds.y + 48 - CONTROL_PAD,
    width: cardW + CONTROL_PAD * 2,
    height: cardH + CONTROL_PAD * 2,
  };
}

function ensureControlWindow() {
  if (alive(controlWin)) return controlWin;
  const b = controlBounds();
  controlWin = new BrowserWindow({
    ...b,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'Glass Control Center',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  controlWin.loadFile(path.join(__dirname, 'renderer', 'control.html'));
  controlWin.webContents.on('did-finish-load', () => sendAppearance(controlWin));
  controlWin.on('blur', () => {
    if (controlVisible) hideControlPopup();
  });
  controlWin.on('closed', () => {
    controlWin = null;
    controlVisible = false;
  });
  return controlWin;
}

function showControlPopup() {
  cancelPopupIdleDestroy('control');
  hideTrayPopup();
  hideWinPicker({ immediate: true });
  hideSysinfoPopup();
  if (typeof hideCalendarPopup === 'function') hideCalendarPopup();
  if (typeof hideSearchPopup === 'function') hideSearchPopup();
  const win = ensureControlWindow();
  const b = controlBounds();
  win.setBounds(b);
  const snap = !nativeTheme.prefersReducedTransparency ? captureBackdropUnder(b, CONTROL_PAD) : null;
  const sendAndShow = () => {
    if (!alive(win)) return;
    if (snap) {
      controlLight = controlLight ? snap.lum >= 0.42 : snap.lum > 0.50;
      win.webContents.send('control-backdrop-image', snap.url);
      win.webContents.send('control-backdrop', resolveThemeLight(controlLight));
    } else {
      win.webContents.send('control-backdrop-image', '');
      win.webContents.send('control-backdrop', resolveThemeLight(topbarLight));
    }
    controlVisible = true;
    win.webContents.send('control-data', getControlPayload());
    win.show();
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.focus();
    win.webContents.send('control-visible', true);
    refreshControlStateAsync();
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', sendAndShow);
  else sendAndShow();
}

function hideControlPopup() {
  if (!controlVisible || !alive(controlWin)) {
    controlVisible = false;
    return;
  }
  controlVisible = false;
  controlLastHiddenAt = Date.now();
  controlWin.webContents.send('control-visible', false);
  setTimeout(() => {
    if (!controlVisible && alive(controlWin)) controlWin.hide();
  }, 150);
  schedulePopupIdleDestroy('control', () => controlWin, (v) => { controlWin = v; }, () => controlVisible);
}

function toggleControlPopup() {
  if (controlVisible) hideControlPopup();
  else if (Date.now() - controlLastHiddenAt > 200) showControlPopup();
}

// ---------- 顶栏月历与日程浮窗（联动专注模式） ----------
const CALENDAR_PAD = 18;
const REMINDERS_FILE = path.join(DATA_DIR, 'reminders.json');
let calendarWin = null;
let calendarVisible = false;
let calendarLastHiddenAt = 0;
let calendarLight = false;
let calendarReminders = null;
let remindersSaveError = '';
let reminderUndo = null;
let calendarFocusSummary = '';
let reminderNotificationDate = formatDateKey();
const notifiedReminderIds = new Set();

function loadReminders() {
  if (calendarReminders) return calendarReminders;
  try {
    const { data, recoveredFromBackup } = readJsonWithBackup(REMINDERS_FILE, { fsImpl: fs });
    if (Array.isArray(data)) {
      calendarReminders = normalizeReminders(data);
      const todayKey = formatDateKey(new Date());
      for (const r of calendarReminders) {
        if (r.notifiedAt === todayKey) notifiedReminderIds.add(r.id);
      }
      if (recoveredFromBackup) saveReminders(calendarReminders);
      return calendarReminders;
    }
  } catch {}
  calendarReminders = [];
  return calendarReminders;
}
function saveReminders(list) {
  const next = normalizeReminders(list);
  try {
    atomicWriteJson(REMINDERS_FILE, next, { backup: true, fsImpl: fs });
    calendarReminders = next;
    remindersSaveError = '';
  } catch (err) {
    remindersSaveError = `保存日程失败：${err && err.message ? err.message : '写入错误'}`;
    console.warn(remindersSaveError);
  }
  return calendarReminders;
}
function getCalendarPayload() {
  return {
    reminders: loadReminders(),
    focusActive: Boolean(barsSnapshot),
    saveError: remindersSaveError,
    canUndo: Boolean(reminderUndo && Date.now() - reminderUndo.at < 30000),
    undoUntil: reminderUndo ? reminderUndo.at+30000 : 0,
    focusSummary: calendarFocusSummary,
  };
}
function finishCalendarFocus(startedAt) {
  if (!startedAt) return;
  const end = new Date(), start = new Date(startedAt);
  const missed = missedRemindersDuringFocus(loadReminders(),startedAt,end.getTime());
  calendarFocusSummary = `上次专注 ${Math.max(1,Math.round((end-start)/60000))} 分钟${missed.length ? ` · 期间 ${missed.length} 项提醒：${missed.slice(0,3).map((r) => r.title).join('、')}` : ' · 没有错过提醒'}`;
  let summaryShown=false;
  if (missed.length && typeof Notification === 'function') { try { if (Notification.isSupported()) {new Notification({title:'DewDock 专注摘要',body:calendarFocusSummary}).show();summaryShown=true;} } catch {} }
  if(summaryShown){
    const todayKey=formatDateKey(end);
    if(reminderNotificationDate!==todayKey){notifiedReminderIds.clear();reminderNotificationDate=todayKey;}
    const summarizedToday=new Set(missed.filter((r)=>r.dateKey===todayKey).map((r)=>r.id));
    for(const id of summarizedToday)notifiedReminderIds.add(id);
    if(summarizedToday.size)saveReminders(markRemindersNotified(loadReminders(),summarizedToday,todayKey));
  }
  if (alive(calendarWin)) calendarWin.webContents.send('calendar-data', {...getCalendarPayload(),focusActive:false});
}
function calendarBounds() {
  const d = activeDisplay();
  const cardW = 356;
  const cardH = 472;
  return {
    x: Math.round(d.bounds.x + (d.bounds.width - cardW) / 2) - CALENDAR_PAD,
    y: d.bounds.y + 48 - CALENDAR_PAD,
    width: cardW + CALENDAR_PAD * 2,
    height: cardH + CALENDAR_PAD * 2,
  };
}
function ensureCalendarWindow() {
  if (alive(calendarWin)) return calendarWin;
  calendarWin = new BrowserWindow({
    ...calendarBounds(),
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'Glass Calendar',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  calendarWin.loadFile(path.join(__dirname, 'renderer', 'calendar.html'));
  calendarWin.webContents.on('did-finish-load', () => sendAppearance(calendarWin));
  calendarWin.on('blur', () => { if (calendarVisible) hideCalendarPopup(); });
  calendarWin.on('closed', () => { calendarWin = null; calendarVisible = false; });
  return calendarWin;
}
function showCalendarPopup() {
  cancelPopupIdleDestroy('calendar');
  hideTrayPopup();
  hideSysinfoPopup();
  if (typeof hideControlPopup === 'function') hideControlPopup();
  hideWinPicker({ immediate: true });
  if (typeof hideSearchPopup === 'function') hideSearchPopup();
  const win = ensureCalendarWindow();
  const b = calendarBounds();
  win.setBounds(b);
  const snap = !nativeTheme.prefersReducedTransparency ? captureBackdropUnder(b, CALENDAR_PAD) : null;
  const open = () => {
    if (!alive(win)) return;
    if (snap) {
      calendarLight = calendarLight ? snap.lum >= 0.42 : snap.lum > 0.50;
      win.webContents.send('calendar-backdrop-image', snap.url);
      win.webContents.send('calendar-backdrop', resolveThemeLight(calendarLight));
    } else {
      win.webContents.send('calendar-backdrop-image', '');
      win.webContents.send('calendar-backdrop', resolveThemeLight(topbarLight));
    }
    calendarVisible = true;
    win.webContents.send('calendar-data', getCalendarPayload());
    win.show();
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.focus();
    win.webContents.send('calendar-visible', true);
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', open);
  else open();
}
function hideCalendarPopup() {
  if (!calendarVisible || !alive(calendarWin)) {
    calendarVisible = false;
    return;
  }
  calendarVisible = false;
  calendarLastHiddenAt = Date.now();
  calendarWin.webContents.send('calendar-visible', false);
  setTimeout(() => {
    if (!calendarVisible && alive(calendarWin)) calendarWin.hide();
  }, 150);
  schedulePopupIdleDestroy('calendar', () => calendarWin, (v) => { calendarWin = v; }, () => calendarVisible);
}
function toggleCalendarPopup() {
  if (calendarVisible) hideCalendarPopup();
  else if (Date.now() - calendarLastHiddenAt > 200) showCalendarPopup();
}

// ---------- 全局液态玻璃搜索与启动浮窗（Spotlight 风格） ----------
const SEARCH_PAD = 20;
let searchWin = null;
let searchVisible = false;
let searchLastHiddenAt = 0;
let searchLight = false;
let startMenuCache = [];
let startMenuCacheAt = 0;
let startMenuRefreshing = false;

function refreshStartMenuAsync() {
  if (startMenuRefreshing) return;
  startMenuRefreshing = true;
  setImmediate(() => {
    try {
      startMenuCache = scanStartMenu();
      startMenuCacheAt = Date.now();
    } catch {
      if (!startMenuCache.length) startMenuCache = [];
    } finally {
      startMenuRefreshing = false;
    }
  });
}

function getStartMenuCached() {
  const now = Date.now();
  if (!startMenuCacheAt) {
    refreshStartMenuAsync();
    return startMenuCache;
  }
  if (now - startMenuCacheAt > 60000) {
    refreshStartMenuAsync();
  }
  return startMenuCache;
}

function searchBounds() {
  const d = activeDisplay();
  const cardW = Math.min(580, Math.max(360, d.bounds.width - 80));
  const cardH = 446;
  return {
    x: Math.round(d.bounds.x + (d.bounds.width - cardW) / 2) - SEARCH_PAD,
    y: Math.round(d.bounds.y + Math.max(82, d.bounds.height * 0.16)) - SEARCH_PAD,
    width: cardW + SEARCH_PAD * 2,
    height: cardH + SEARCH_PAD * 2,
  };
}

function ensureSearchWindow() {
  if (alive(searchWin)) return searchWin;
  searchWin = new BrowserWindow({
    ...searchBounds(),
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    title: 'Glass Search',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  searchWin.loadFile(path.join(__dirname, 'renderer', 'search.html'));
  searchWin.webContents.on('did-finish-load', () => sendAppearance(searchWin));
  searchWin.on('blur', () => { if (searchVisible) hideSearchPopup(); });
  searchWin.on('closed', () => { searchWin = null; searchVisible = false; });
  return searchWin;
}

let searchOpenSeq = 0;
let searchTargetWin = null;

function showSearchPopup() {
  cancelPopupIdleDestroy('search');
  // 打开搜索前锁定当前活动窗口，供分屏/窗口布局命令准确操作
  const activeWin = (runningWindows || []).find((w) => w && w.active && !w.minimized);
  searchTargetWin = activeWin ? { id: activeWin.id, pid: activeWin.pid, name: activeWin.name } : null;
  hideTrayPopup();
  hideSysinfoPopup();
  if (typeof hideControlPopup === 'function') hideControlPopup();
  hideCalendarPopup();
  hideWinPicker({ immediate: true });
  const win = ensureSearchWindow();
  const b = searchBounds();
  win.setBounds(b);
  const mySeq = ++searchOpenSeq;
  const snap = !nativeTheme.prefersReducedTransparency ? captureBackdropUnder(b, SEARCH_PAD) : null;
  const open = () => {
    if (!alive(win) || mySeq !== searchOpenSeq) return;
    if (snap) {
      searchLight = searchLight ? snap.lum >= 0.42 : snap.lum > 0.50;
      win.webContents.send('search-backdrop-image', snap.url);
      win.webContents.send('search-backdrop', resolveThemeLight(searchLight));
    } else {
      win.webContents.send('search-backdrop-image', '');
      win.webContents.send('search-backdrop', resolveThemeLight(topbarLight));
    }
    searchVisible = true;
    win.show();
    win.setAlwaysOnTop(true, 'pop-up-menu');
    win.focus();
    win.webContents.send('search-visible', true);
  };
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', open);
  else open();
}

function hideSearchPopup() {
  searchOpenSeq++;
  if (!searchVisible || !alive(searchWin)) {
    searchVisible = false;
    return;
  }
  searchVisible = false;
  searchLastHiddenAt = Date.now();
  searchWin.webContents.send('search-visible', false);
  setTimeout(() => {
    if (!searchVisible && alive(searchWin)) searchWin.hide();
  }, 140);
  schedulePopupIdleDestroy('search', () => searchWin, (v) => { searchWin = v; }, () => searchVisible);
}

function toggleSearchPopup() {
  if (searchVisible) hideSearchPopup();
  else if (Date.now() - searchLastHiddenAt > 160) showSearchPopup();
}
function checkDueReminders() {
  if (IS_SELFTEST || typeof Notification !== 'function') return;
  const now = new Date();
  const todayKey = formatDateKey(now);
  if (todayKey !== reminderNotificationDate) { notifiedReminderIds.clear(); reminderNotificationDate = todayKey; }
  const list = loadReminders();
  const due = dueRemindersForNow(list, now, notifiedReminderIds, Boolean(barsSnapshot));
  if (!due.length) return;
  const firedIds = new Set();
  for (const r of due) {
    try {
      if (Notification.isSupported && Notification.isSupported()) {
        const prefix = r.time ? `${r.time} · ` : '全天 · ';
        new Notification({ title: 'DewDock 日程提醒', body: `${prefix}${r.title}` }).show();
        notifiedReminderIds.add(r.id);
        firedIds.add(r.id);
      }
    } catch {}
  }
  saveReminders(markRemindersNotified(list, firedIds, formatDateKey(now)));
}

// 通过已运行在普通权限的桌面 Shell 进程（IShellWindows -> SWC_DESKTOP -> Document.Application.ShellExecute）
// 按系统默认关联打开文件夹：既保持普通用户权限，又直接触发 Arke 等第三方文件管理器，不经过 explorer.exe 闪烁。
function openFolderViaDesktopShell(targetPath, onErr = null) {
  const escaped = String(targetPath || '').replace(/'/g, "''");
  const script = [
    `$ErrorActionPreference = 'Stop';`,
    `$t = [type]::GetTypeFromCLSID([Guid]'9BA05972-F6A8-11CF-A442-00A0C90A8F39');`,
    `$sw = [Activator]::CreateInstance($t);`,
    `$hwnd = 0;`,
    `$desk = $sw.FindWindowSW([ref]0, [ref]0, 8, [ref]$hwnd, 1);`,
    `if (-not $desk -or -not $desk.Document -or -not $desk.Document.Application) { exit 2 }`,
    `$desk.Document.Application.ShellExecute('${escaped}', '', '', 'open', 1);`,
    `Write-Output 'ok'`,
  ].join(' ');
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 6000 }, (err, stdout) => {
    if (!err && String(stdout || '').trim() === 'ok') return;
    shell.openPath(targetPath).then((openErr) => openErr && onErr && onErr(openErr)).catch(() => {});
  });
}

function isDirectoryPath(targetPath) {
  try {
    return Boolean(targetPath && fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory());
  } catch {
    return false;
  }
}

// 按权限安全启动/唤起应用：
// - 文件夹走系统默认关联（提权运行时通过桌面 Shell 代理降权执行 ShellExecute），避免强启 explorer.exe 与 Arke 竞争闪烁；
// - 若 DewDock 以高权限（任务计划）运行，启动新应用或唤起普通权限后台应用时通过桌面 explorer.exe 代理启动，
//   保证微信等日常软件以普通用户权限运行（不破坏拖拽、不与非管理员实例发生 UIPI 冲突）；
// - 若目标后台进程本身已在高权限运行，则直接同权限唤起，确保单实例 IPC 正常通信。
function openPathSafe(targetPath, matchPid = 0, onErr = null) {
  if (!targetPath) return;
  if (isShellUri(targetPath)) {
    try {
      const child = spawn('explorer.exe', [targetPath], { detached: true, stdio: 'ignore' });
      child.on('error', (err) => onErr && onErr(err.message));
      child.unref();
    } catch (e) {
      if (onErr) onErr(e.message);
    }
    return;
  }
  const selfElevated = win32.isProcessElevated(process.pid) === true;
  const folderTarget = isDirectoryPath(targetPath)
    ? targetPath
    : (path.extname(targetPath).toLowerCase() === '.lnk'
      ? (() => {
          const resolved = resolveShortcutTargetPath(targetPath);
          return isDirectoryPath(resolved) ? resolved : '';
        })()
      : '');
  if (folderTarget) {
    if (selfElevated) {
      openFolderViaDesktopShell(folderTarget, onErr);
      return;
    }
    shell.openPath(folderTarget).then((err) => err && onErr && onErr(err)).catch(() => {});
    return;
  }
  const targetElevated = matchPid ? win32.isProcessElevated(matchPid) : false;
  const useExplorer =
    selfElevated &&
    targetElevated !== true &&
    fs.existsSync(targetPath) &&
    !String(targetPath).includes(',');

  if (useExplorer) {
    try {
      const child = spawn('explorer.exe', [targetPath], { detached: true, stdio: 'ignore' });
      child.on('error', () => {
        shell.openPath(targetPath).then((err) => err && onErr && onErr(err)).catch(() => {});
      });
      child.unref();
      return;
    } catch {}
  }
  shell.openPath(targetPath).then((err) => err && onErr && onErr(err)).catch(() => {});
}

// 取快捷方式指向的真实程序路径（非 .lnk 直接原样返回）
function resolveShortcutTargetPath(targetPath) {
  if (!targetPath) return '';
  if (path.extname(targetPath).toLowerCase() !== '.lnk') return targetPath;
  try {
    const link = shell.readShortcutLink(targetPath);
    if (link && link.target) return link.target;
  } catch {}
  return '';
}

// 部分应用「已在运行」时二次启动只会弹「已经在运行」提示，它们提供命令行动作，
// 用官方命令行把动作转给正在运行的实例，才是用户期望的行为（如 Snipaste 直接开始截图）
// 这张表同时驱动「点击兜底」和托盘浮窗的右键菜单；key 是 exe 名去扩展名的小写
const APP_COMMANDS = {
  // Snipaste 的命令行说明内嵌在它自己的帮助文档里：snip / --full / --active-window / --last / -o
  snipaste: [
    { label: '开始截图', args: ['snip'] },
    { label: '全屏截图并复制', args: ['snip', '--full', '-o', 'clipboard'] },
    { label: '窗口截图', args: ['snip', '--active-window'] },
    { label: '上次区域截图', args: ['snip', '--last'] },
  ],
};

function appCommandsFor(key) {
  const list = APP_COMMANDS[String(key || '').toLowerCase()];
  return Array.isArray(list) ? list : [];
}

// 用命令行把动作转给正在运行的实例；返回是否已经发出（exe 不存在则不发出）
function runAppCommand(exePath, args, onFail = null) {
  if (!exePath || !fs.existsSync(exePath)) return false;
  try {
    const child = spawn(exePath, args, {
      detached: true,
      stdio: 'ignore',
      cwd: path.dirname(exePath),
    });
    child.on('error', () => {
      if (onFail) onFail();
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// 打开任务管理器（内存控制面板）：已在运行就直接切到前台，不再重复拉起
function openTaskManager() {
  try {
    if (win32.focusProcessWindow(0, 'taskmgr', true)) {
      log('taskmgr focus');
      return;
    }
  } catch {
    // 枚举失败时退回直接启动
  }
  try {
    const child = spawn('taskmgr.exe', [], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    log('taskmgr spawn');
  } catch (e) {
    log('taskmgr spawn error', e.message);
  }
}

// 针对微信等「关闭到托盘后再次启动会弹出登录窗」的应用：若后台进程已在运行，优先通过原生托盘回调唤醒主窗口
function resolveShortcutExeKey(targetPath) {
  if (!targetPath) return '';
  let resolved = targetPath;
  if (path.extname(targetPath).toLowerCase() === '.lnk') {
    try {
      const link = shell.readShortcutLink(targetPath);
      if (link && link.target) resolved = link.target;
    } catch {}
  }
  return normalizeExeKey(resolved);
}

// 单实例激活：重新执行应用自身的 exe，由运行中的实例接管这次启动（Electron 的 second-instance 机制），
// 应用自己 show() 窗口并唤醒渲染进程，比外部 ShowWindow 可靠得多（外部还原只会得到一帧陈旧画面）。
function activateViaRelaunch(targetPath, exeKey, onErr = null) {
  openPathSafe(targetPath, 0, onErr);
  setTimeout(() => {
    // 兜底：900ms 后仍没有可见窗口，再退回外部唤起
    const kind = win32.getActivationKind(0, exeKey);
    log('relaunch fallback', exeKey, kind);
    if (kind === 'hidden' || kind === 'hidden-electron') win32.focusProcessWindow(0, exeKey, true);
    pollShellState();
  }, 900);
}

function openOrWakePath(targetPath, onErr = null) {
  if (!targetPath) return;
  if (isShellUri(targetPath)) {
    openPathSafe(targetPath, 0, onErr);
    return;
  }
  const exeKey = resolveShortcutExeKey(targetPath);
  // 应用已在运行：优先把（可能藏在托盘里的）主窗口唤到前台；单实例应用二次启动往往毫无反应
  if (exeKey && win32.isBaseRunning(exeKey)) {
    const kind = win32.getActivationKind(0, exeKey);
    log('dock activation', exeKey, kind);
    // Electron/Chromium 应用（MiniMax Code、VS Code 等）关窗后进程仍在、渲染进程被冻结：
    // 外部 ShowWindow 还原只会得到一帧陈旧画面（伪卡死，和昨天微信是同一个坑）。
    // 这里让应用自己走单实例激活路径重新显示窗口并唤醒渲染进程。
    if (kind === 'hidden-electron' || kind === 'minimized-electron') {
      activateViaRelaunch(targetPath, exeKey, onErr);
      setTimeout(pollShellState, 220);
      return;
    }
    const woke = win32.focusProcessWindow(0, exeKey, true);
    log('dock wake', exeKey, woke);
    if (woke) {
      setTimeout(pollShellState, 220);
      return;
    }
    // 没有可唤起的窗口时，若该应用支持命令行动作，直接触发动作而不是二次启动
    const firstCmd = appCommandsFor(exeKey)[0];
    if (firstCmd && runAppCommand(resolveShortcutTargetPath(targetPath), firstCmd.args, () => openPathSafe(targetPath, 0, onErr))) {
      log('dock command', exeKey, firstCmd.args.join(' '));
      return;
    }
    // 微信进程还在但未能定位窗口时也绝不二次启动（会弹新登录页）
    if (exeKey === 'weixin' || exeKey === 'wechat') return;
  }
  openPathSafe(targetPath, 0, onErr);
}

function activateTrayApp(it) {
  hideTrayPopup();
  if (!it) return;
  if (it.base === 'securityhealthsystray') {
    shell.openExternal('windowsdefender://').catch(() => {});
    return;
  }
  if (it.base === 'phoneexperiencehost') {
    shell.openExternal('ms-phone:').catch(() => {});
    return;
  }
  // 0) Electron/Chromium 应用（MiniMax Code 等）隐藏或最小化后渲染进程可能被冻结：
  //    外部 ShowWindow 还原只会得到一帧陈旧画面，改走单实例激活路径让应用自己恢复
  const kind = win32.getActivationKind(it.pid, it.base);
  if (kind === 'hidden-electron' || kind === 'minimized-electron') {
    log('tray relaunch activate', it.base, kind);
    activateViaRelaunch(it.path, it.base);
    return;
  }
  // 1) 优先前置可见主窗口；微信最小化/关闭到托盘时走 Qt 原生托盘回调消息 (0x8385 / NIN_SELECT) 唤醒
  const focused = win32.focusProcessWindow(it.pid, it.base);
  log('tray activate', it.base, 'pid', it.pid, 'focused', focused);
  if (focused) {
    setTimeout(pollShellState, 220);
    return;
  }
  // 2) 支持命令行动作的应用（如 Snipaste 的 snip）：直接触发动作，避免二次启动弹「已经在运行」
  const baseKey = String(it.base || '').toLowerCase();
  const firstCmd = appCommandsFor(baseKey)[0];
  if (firstCmd && runAppCommand(it.path, firstCmd.args)) {
    log('tray command', it.base, firstCmd.args.join(' '));
    return;
  }
  // 3) 仅微信禁止在进程存活时二次启动（微信 4.x 二次启动会弹新登录页）；其他单实例软件可正常由启动器唤醒
  if ((baseKey === 'weixin' || baseKey === 'wechat') && (win32.isBaseRunning('weixin') || win32.isBaseRunning('wechat'))) {
    log('tray activate', it.base, 'weixin-running-skip-relaunch');
    setTimeout(pollShellState, 180);
    return;
  }
  // 4) 火绒托盘进程对应主界面为同目录 HipsMain.exe
  if (baseKey === 'hipstray' && it.path) {
    const mainExe = path.join(path.dirname(it.path), 'HipsMain.exe');
    if (fs.existsSync(mainExe)) {
      openPathSafe(mainExe, it.pid);
      return;
    }
  }
  // 5) 其他单实例后台软件隐藏在托盘时，交由其自身启动器唤醒主窗口
  if (it.path && fs.existsSync(it.path)) {
    openPathSafe(it.path, it.pid);
    setTimeout(pollShellState, 450);
  }
}

let relayoutRetryTimer = null;
function expectedHandleBounds() {
  const wa = dockArea();
  const lift = win32.isNativeTaskbarHidden() ? 4 : BOTTOM_LIFT;
  return { x: Math.round(wa.x + (wa.width - HANDLE_W) / 2), y: wa.y + wa.height - HANDLE_H - lift, width: HANDLE_W, height: HANDLE_H };
}
function expectedTopbarBounds() {
  const d = activeDisplay();
  const w = Math.min(d.bounds.width, TOPBAR_MAX_W);
  return { x: Math.round(d.bounds.x + (d.bounds.width - w) / 2), y: d.bounds.y, width: w, height: TOPBAR_H };
}
function relayoutHandleOnce() {
  if (alive(handleWin)) {
    // 分辨率 / 缩放变化后窗口尺寸可能被系统改写，这里强制按设计尺寸复位（否则感应条会留在屏幕中间）
    try { handleWin.setResizable(true); } catch {}
    handleWin.setBounds(expectedHandleBounds());
    try { handleWin.setResizable(false); } catch {}
  }
  if (alive(topbarWin)) {
    try { topbarWin.setResizable(true); } catch {}
    topbarWin.setBounds(expectedTopbarBounds());
    try { topbarWin.setResizable(false); } catch {}
    syncWorkArea();
  }
  layoutPanel();
}

// ---------- 布局漂移看门狗 ----------
// 插拔显示器 / 改分辨率 / 改缩放后，Electron 的 display 事件不一定每次都及时触发，窗口会停在旧坐标：
// 底栏悬空或超出屏幕底部、底部感应条留在屏幕中间（就是你看到的「残留状态条」）。
// 这里每 700ms 校验一次实际矩形与期望矩形，发现漂移立刻复位；显示参数变了同时重抓一次后景。
let layoutWatchTimer = null;
let lastDisplaySig = '';
function displaySig() {
  const d = activeDisplay();
  return [d.id, d.bounds.x, d.bounds.y, d.bounds.width, d.bounds.height, d.scaleFactor, config.displayMode || 'primary', win32.isNativeTaskbarHidden() ? 1 : 0].join('|');
}
function boundsDiffer(win, want) {
  const b = win.getBounds();
  return Math.abs(b.x - want.x) > 1 || Math.abs(b.y - want.y) > 1 || Math.abs(b.width - want.width) > 1 || Math.abs(b.height - want.height) > 1;
}
function checkLayoutDrift() {
  if (!alive(panelWin) || (barsSnapshot && !focusPeeking)) return;
  const sig = displaySig();
  const sigChanged = sig !== lastDisplaySig;
  lastDisplaySig = sig;
  let drift = sigChanged;
  if (alive(handleWin) && boundsDiffer(handleWin, expectedHandleBounds())) drift = true;
  if (alive(topbarWin) && boundsDiffer(topbarWin, expectedTopbarBounds())) drift = true;
  if (!animating && !pendingShow) {
    const t = panelTarget();
    const want = visible ? t : { ...t, y: t.y + 18 };
    if (boundsDiffer(panelWin, want)) drift = true;
  }
  if (!drift) return;
  log('layout drift', sigChanged ? 'display-changed' : 'bounds');
  relayoutHandle();
  if (sigChanged) {
    setTimeout(() => {
      captureTopbarBackdrop(true);
      refreshDockBackdrop(true);
    }, 160);
  }
}
function relayoutHandle() {
  relayoutHandleOnce();
  // 插拔外接屏 / 切 DPI 时 Windows 往往延迟 200~400ms 才完成工作区刷新，再补一次校准
  clearTimeout(relayoutRetryTimer);
  relayoutRetryTimer = setTimeout(relayoutHandleOnce, 380);
}

// ---------- 开机自启 ----------
function loginArgs() {
  return app.isPackaged ? [] : [app.getAppPath()];
}
function getAutostart() {
  return app.getLoginItemSettings({ path: process.execPath, args: loginArgs() }).openAtLogin;
}
function setAutostart(on) {
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: loginArgs() });
}

// 注册「高权限开机自启」：用 Windows 计划任务以管理员身份运行（需一次 UAC 授权）。
// 好处：之后在托盘里结束以管理员运行的软件（如各类加速器）不会再弹 UAC。
function setupElevatedAutostart() {
  const script = path.join(__dirname, 'tools', 'setup-elevated-task.ps1');
  if (!fs.existsSync(script)) {
    dialog.showErrorBox('无法配置开机自启', '未找到脚本：' + script);
    return;
  }
  try {
    // 脚本自身会判断是否已提权，未提权时用官方 UAC 重新拉起自己
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {});
    child.unref();
  } catch (e) {
    dialog.showErrorBox('无法配置开机自启', e.message);
  }
}

// ---------- 右键菜单 ----------
function newFolderOnDesktop() {
  let name = '新建文件夹';
  for (let i = 2; fs.existsSync(path.join(USER_DESKTOP, name)); i++) name = `新建文件夹 (${i})`;
  fs.mkdirSync(path.join(USER_DESKTOP, name));
}
function revealTarget(p) {
  if (path.extname(p).toLowerCase() === '.lnk') {
    try {
      const t = shell.readShortcutLink(p).target;
      if (t && fs.existsSync(t)) return shell.showItemInFolder(t);
    } catch {}
  }
  shell.showItemInFolder(p);
}

function popup(template, pos, targetWin = panelWin) {
  hideWinPicker({ immediate: true });
  menuOpen = true;
  topbarMenuOpen = targetWin === topbarWin;
  const opts = {
    window: alive(targetWin) ? targetWin : panelWin,
    callback: () => {
      topbarMenuOpen = false;
      setTimeout(() => { menuOpen = false; }, 150);
    },
  };
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    opts.x = Math.round(pos.x);
    opts.y = Math.round(pos.y);
  }
  Menu.buildFromTemplate(template).popup(opts);
}

// 设置窗只在打开时创建，关闭后释放渲染进程。只暴露设置需要的字段。
let settingsApp = null;
let settingsLastNotice = '';
let latestUpdateTag = '';
let updateDownloading = false;
let updateProgress = null;
let windhawkLastPublish = null;
let windhawkLastNotice = '';
let windhawkPublishTimer = null;
let windhawkSettingsTimer = null;
let windhawkLastPollSignature = '';
let windhawkRefreshPromise = null;
let windhawkPublishPaused = IS_SAFE_STYLE;
const WINHAWK_PUBLISH_KEYS = new Set([
  'windhawkStyleEnabled', 'windhawkStartMenu', 'windhawkExplorer',
  'glassStrength', 'themeMode', 'accentColor',
]);

function windhawkStateView() {
  let state;
  try {
    state = windhawk.getWindhawkState(config);
  } catch (err) {
    state = {
      installed: false,
      version: '',
      installLocation: '',
      source: '',
      enabled: !!config.windhawkStyleEnabled,
      themeRevision: null,
      themePath: WINHAWK_THEME_PATH,
      processKnown: false,
      targets: {},
      lastCheckedAt: new Date().toISOString(),
    };
    windhawkLastNotice = `读取 Windhawk 状态失败：${err && err.message ? err.message : err}`;
  }
  return {
    ...state,
    paused: windhawkPublishPaused,
    lastPublish: windhawkLastPublish,
    lastNotice: windhawkLastNotice,
  };
}

function windhawkSignature(view) {
  if (!view) return '';
  const { lastCheckedAt, ...stable } = view;
  return JSON.stringify(stable);
}

function publishWindhawkNow(opts = {}) {
  if (windhawkPublishPaused && !opts.ignorePause) return null;
  try {
    const state = { themePath: WINHAWK_THEME_PATH };
    if (opts.enabledOverride !== undefined) state.enabled = opts.enabledOverride;
    const result = publishTheme(config, state);
    if (result && result.ok) {
      windhawkLastPublish = {
        ok: true, revision: result.revision, error: '', at: new Date().toISOString(),
      };
    } else {
      const error = result && result.error ? String(result.error) : 'unknown-error';
      windhawkLastPublish = { ok: false, revision: null, error, at: new Date().toISOString() };
      windhawkLastNotice = `系统样式发布失败：${error}`;
    }
    return result;
  } catch (err) {
    const error = err && err.message ? err.message : String(err);
    windhawkLastPublish = { ok: false, revision: null, error, at: new Date().toISOString() };
    windhawkLastNotice = `系统样式发布失败：${error}`;
    return { ok: false, error };
  }
}

function scheduleWindhawkPublish() {
  if (windhawkPublishPaused) return;
  if (windhawkPublishTimer) clearTimeout(windhawkPublishTimer);
  windhawkPublishTimer = setTimeout(() => {
    windhawkPublishTimer = null;
    publishWindhawkNow();
    if (alive(settingsWin)) notifySettings();
  }, 150);
}

async function refreshWindhawkState(opts = {}) {
  if (windhawkRefreshPromise) return windhawkRefreshPromise;
  const pending = windhawk.refreshWindhawk({ config, force: opts.force === true }).catch((err) => {
    windhawkLastNotice = `刷新 Windhawk 状态失败：${err && err.message ? err.message : err}`;
    return null;
  });
  windhawkRefreshPromise = pending;
  try {
    return await pending;
  } finally {
    if (windhawkRefreshPromise === pending) windhawkRefreshPromise = null;
  }
}

function stopWindhawkPolling() {
  if (windhawkSettingsTimer) clearInterval(windhawkSettingsTimer);
  windhawkSettingsTimer = null;
}

function startWindhawkPolling() {
  stopWindhawkPolling();
  windhawkLastPollSignature = '';
  const tick = async () => {
    if (!alive(settingsWin)) {
      stopWindhawkPolling();
      return;
    }
    await refreshWindhawkState();
    if (!alive(settingsWin)) {
      stopWindhawkPolling();
      return;
    }
    const view = windhawkStateView();
    const signature = windhawkSignature(view);
    if (signature !== windhawkLastPollSignature) {
      windhawkLastPollSignature = signature;
      settingsWin.webContents.send('settings-state', settingsState());
    }
  };
  tick();
  windhawkSettingsTimer = setInterval(tick, 2000);
}

function windhawkModsDir() {
  if (app.isPackaged) return path.join(process.resourcesPath || '', 'mods', 'windhawk');
  return path.join(__dirname, 'mods', 'windhawk');
}

function settingsState() {
  const shortcuts = barShortcuts.map(({ key, label, registered }) => ({
    key, label, value: config[key] || '', registered: !!registered,
  }));
  const appCfg = getAppearanceConfig(config);
  const noticeMsg = settingsLastNotice;
  settingsLastNotice = '';
  return {
    scenes: sceneSettings, scenePresets, sceneId, focusDeadline,
    ...quickSettings(),
    version: app.getVersion(), shortcuts, topbarEnabled: topbarEnabled(), dockEnabled: !dockSuppressed,
    topbarLayer: config.topbarLayer, reserveTopWorkArea: !!config.reserveTopWorkArea,
    dockAlwaysVisible: !!config.dockAlwaysVisible, hideNativeTaskbar: win32.isNativeTaskbarHidden(),
    canHideTop: !dockSuppressed || canHideLastBar(), canHideDock: topbarEnabled() || canHideLastBar(),
    canFocus: shortcuts[2].registered || !!config.focusPeek,
    focusPeek: !!config.focusPeek, preferNativeTray: !!config.preferNativeTray,
    includePublicDesktop: !!config.includePublicDesktop, checkUpdates: !!config.checkUpdates,
    lowMemoryMode: !!config.lowMemoryMode,
    autoStart: getAutostart(), currentApp: settingsApp,
    excluded: Array.isArray(config.topbarExcludedApps) ? config.topbarExcludedApps : [],
    displayMode: DISPLAY_MODES.includes(config.displayMode) ? config.displayMode : 'primary',
    selectedDisplayId: Number(config.selectedDisplayId) || 0,
    suppressOnAnyFullscreen: config.suppressOnAnyFullscreen !== false,
    displays: getDisplaysList(screen),
    iconSize: appCfg.iconSize,
    tileGap: appCfg.tileGap,
    magnifierEnabled: appCfg.magnifierEnabled,
    glassStrength: appCfg.glassStrength,
    themeMode: appCfg.themeMode,
    accentColor: appCfg.accentColor,
    topbarDensity: appCfg.topbarDensity,
    topbarModules: appCfg.topbarModules,
    topbarAutoCollapse: appCfg.topbarAutoCollapse,
    notifyPrivacy: appCfg.notifyPrivacy,
    notifyMergeWindowMs: appCfg.notifyMergeWindowMs,
    controlTiles: appCfg.controlTiles,
    notifyApps: sanitizeNotifyApps(config.notifyApps),
    notifyCustomApps: sanitizeNotifyCustomApps(config.notifyCustomApps),
    notifyAppPresets: NOTIFY_APP_PRESETS.map((p) => ({ id: p.id, name: p.name, color: p.color, exes: p.exes })),
    hotZoneWidth: appCfg.hotZoneWidth,
    dwellMs: appCfg.dwellMs,
    windhawkStyleEnabled: !!config.windhawkStyleEnabled,
    windhawkStartMenu: config.windhawkStartMenu !== false,
    windhawkExplorer: config.windhawkExplorer !== false,
    windhawk: windhawkStateView(),
    latestTag: latestUpdateTag,
    updateDownloading,
    updateProgress,
    lastNotice: noticeMsg,
  };
}
function notifySettings() {
  if (alive(settingsWin)) settingsWin.webContents.send('settings-state', settingsState());
}
function openSettings() {
  if (barsSnapshot) toggleBothBars();
  hideTrayPopup();
  const key = fgAppKey();
  settingsApp = key ? { key, name: lastFgApp.name } : null;
  if (alive(settingsWin)) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show();
    if (!windhawkSettingsTimer) startWindhawkPolling();
    notifySettings();
    return;
  }
  const win = settingsWin = new BrowserWindow({
    width: 724, height: 534, minWidth: 580, minHeight: 415, show: false,
    title: 'DewDock 设置', autoHideMenuBar: true, backgroundMaterial: 'mica',
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'renderer', 'settings-preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.setMenu(null);
  win.once('ready-to-show', () => { if (alive(win)) win.show(); });
  win.webContents.once('did-finish-load', () => { if (alive(win)) notifySettings(); });
  win.on('closed', () => {
    if (settingsWin === win) settingsWin = null;
    stopWindhawkPolling();
  });
  startWindhawkPolling();
  win.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
}

// ---------- 首次使用引导 & 应用内更新下载 ----------
let onboardingWin = null;
function openOnboarding(force = false) {
  if (!force && config.onboardingDone) return;
  if (alive(onboardingWin)) {
    if (onboardingWin.isMinimized()) onboardingWin.restore();
    onboardingWin.show();
    onboardingWin.focus();
    return;
  }
  const win = onboardingWin = new BrowserWindow({
    width: 560,
    height: 516,
    resizable: false,
    show: false,
    title: '欢迎使用 DewDock',
    autoHideMenuBar: true,
    backgroundMaterial: 'mica',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenu(null);
  win.once('ready-to-show', () => { if (alive(win)) win.show(); });
  win.on('closed', () => {
    if (onboardingWin === win) onboardingWin = null;
    if (!config.onboardingDone) {
      config.onboardingDone = true;
      try { saveConfig(); } catch {}
    }
  });
  win.loadFile(path.join(__dirname, 'renderer', 'onboarding.html'));
}

let updateAbortController = null;
let updateDialogWin = null;
let updateDialogState = {
  tag: '',
  currentVersion: '',
  phase: 'available', // available | downloading | ready | error | portable
  loadingNotes: false,
  releases: [],
  assetSize: 0,
  progress: null,
  error: '',
  installerPath: '',
};
let updateNotesFetchTag = '';

function notifyUpdateDialog() {
  if (alive(updateDialogWin)) {
    updateDialogWin.webContents.send('update-dialog-state', updateDialogState);
  }
}

function createUpdateDialogWindow() {
  if (alive(updateDialogWin)) return updateDialogWin;
  const win = updateDialogWin = new BrowserWindow({
    width: 636,
    height: 626,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    center: true,
    hasShadow: false,
    show: false,
    title: 'DewDock 更新',
    webPreferences: {
      preload: path.join(__dirname, 'renderer', 'update-dialog-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenu(null);
  win.once('ready-to-show', () => {
    if (alive(win)) {
      win.show();
      win.focus();
    }
  });
  win.webContents.once('did-finish-load', () => notifyUpdateDialog());
  win.on('closed', () => {
    if (updateDialogWin === win) updateDialogWin = null;
  });
  win.loadFile(path.join(__dirname, 'renderer', 'update-dialog.html'));
  return win;
}

async function openUpdateDialog(tag, { portable = false, autoDownload = false } = {}) {
  const targetTag = String(tag || latestUpdateTag || '').trim();
  if (!targetTag) return;
  const isSameReady = updateDialogState.tag === targetTag && updateDialogState.phase === 'ready' && updateDialogState.installerPath;
  const isSameDownloading = updateDialogState.tag === targetTag && updateDownloading;
  updateDialogState = {
    ...updateDialogState,
    tag: targetTag,
    currentVersion: app.getVersion(),
    phase: portable ? 'portable' : (isSameReady ? 'ready' : (isSameDownloading ? 'downloading' : 'available')),
    loadingNotes: updateNotesFetchTag !== targetTag || !updateDialogState.releases.length,
    releases: updateDialogState.tag === targetTag ? updateDialogState.releases : [],
    error: isSameReady || isSameDownloading ? updateDialogState.error : '',
    progress: isSameDownloading ? updateProgress : null,
    installerPath: isSameReady ? updateDialogState.installerPath : '',
  };
  const win = createUpdateDialogWindow();
  if (alive(win)) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  notifyUpdateDialog();

  if (updateNotesFetchTag !== targetTag || !updateDialogState.releases.length) {
    updateNotesFetchTag = targetTag;
    fetchReleaseDetails({
      fetch: (...args) => net.fetch(...args),
      tag: targetTag,
      currentVersion: app.getVersion(),
      enableCurlFallback: true,
    }).then((releases) => {
      if (updateDialogState.tag !== targetTag) return;
      const latestAssetSize = releases[0] && releases[0].assetSize ? releases[0].assetSize : 0;
      updateDialogState = {
        ...updateDialogState,
        loadingNotes: false,
        releases: Array.isArray(releases) ? releases : [],
        assetSize: latestAssetSize,
      };
      notifyUpdateDialog();
    }).catch(() => {
      if (updateDialogState.tag !== targetTag) return;
      updateDialogState = { ...updateDialogState, loadingNotes: false };
      notifyUpdateDialog();
    });
  }

  if (autoDownload && !portable && !isSameReady && !isSameDownloading) {
    startInAppUpdateDownload(targetTag);
  }
}

async function launchDownloadedInstaller(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    updateDialogState = {
      ...updateDialogState,
      phase: 'error',
      error: '找不到已下载的安装包文件，请重试下载。',
    };
    notifyUpdateDialog();
    return;
  }
  const openErr = await shell.openPath(filePath);
  if (openErr) {
    settingsLastNotice = `启动安装程序失败：${openErr}，请从文件夹手动运行。`;
    notifySettings();
    updateDialogState = {
      ...updateDialogState,
      phase: 'error',
      error: `启动安装程序失败：${openErr}`,
    };
    notifyUpdateDialog();
    shell.showItemInFolder(filePath);
  } else {
    if (alive(updateDialogWin)) updateDialogWin.close();
    // 先优雅退出当前实例以释放文件占用并恢复原生任务栏
    setTimeout(() => app.quit(), 400);
  }
}

if (ipcMain && typeof ipcMain.handle === 'function') {
  ipcMain.handle('update-dialog-get-state', (e) => (isFromWin(e, updateDialogWin) ? updateDialogState : null));
  ipcMain.on('update-dialog-action', (e, payload) => {
    if (!isFromWin(e, updateDialogWin) || !payload || typeof payload !== 'object') return;
    const { name } = payload;
    const tag = updateDialogState.tag || latestUpdateTag;
    if (name === 'later') {
      if (alive(updateDialogWin)) updateDialogWin.close();
    } else if (name === 'skip') {
      if (tag) {
        config.lastUpdatePrompt = tag;
        saveConfig();
      }
      if (alive(updateDialogWin)) updateDialogWin.close();
    } else if (name === 'openGithub') {
      const url = tag
        ? `https://github.com/MA-CCQ/glass-dock/releases/tag/${tag}`
        : 'https://github.com/MA-CCQ/glass-dock/releases/latest';
      shell.openExternal(url);
    } else if (name === 'cancelDownload') {
      if (updateAbortController) {
        try { updateAbortController.abort(); } catch {}
      }
    } else if (name === 'download') {
      startInAppUpdateDownload(tag);
    } else if (name === 'install') {
      launchDownloadedInstaller(updateDialogState.installerPath);
    }
  });
}

async function startInAppUpdateDownload(tag = latestUpdateTag) {
  const targetTag = String(tag || latestUpdateTag || '').trim();
  if (!targetTag || updateDownloading) return;
  if (process.env.PORTABLE_EXECUTABLE_FILE) {
    openUpdateDialog(targetTag, { portable: true });
    settingsLastNotice = `便携版请从 GitHub 下载 ${targetTag} 便携程序并替换当前文件。`;
    notifySettings();
    return;
  }
  updateDownloading = true;
  updateAbortController = new AbortController();
  let lastNotifyAt = 0;
  let lastSpeedBytes = 0;
  let lastSpeedAt = Date.now();
  let speedText = '';
  updateProgress = { percent: 0, text: `正在校验并下载 ${targetTag}…` };
  updateDialogState = {
    ...updateDialogState,
    tag: targetTag,
    currentVersion: app.getVersion(),
    phase: 'downloading',
    error: '',
    progress: updateProgress,
    installerPath: '',
  };
  notifySettings();
  notifyUpdateDialog();
  try {
    const destDir = path.join(app.getPath('temp'), 'glass-dock-updates');
    const res = await downloadReleaseInstaller({
      fetch: (...args) => net.fetch(...args),
      enableCurlFallback: true,
      tag: targetTag,
      destDir,
      signal: updateAbortController.signal,
      onProgress: ({ percent, received, total }) => {
        const now = Date.now();
        if (percent < 100 && now - lastNotifyAt < 200) return;
        const dt = (now - lastSpeedAt) / 1000;
        if (dt >= 0.4) {
          const bps = Math.max(0, (received - lastSpeedBytes) / dt);
          speedText = bps >= 1024 * 1024 ? `${(bps / 1024 / 1024).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`;
          lastSpeedBytes = received;
          lastSpeedAt = now;
        }
        lastNotifyAt = now;
        const mb = (b) => (b / 1024 / 1024).toFixed(1);
        const text = total > 0
          ? `正在下载 ${percent}% · ${mb(received)} / ${mb(total)} MB${speedText ? ` · ${speedText}` : ''}`
          : `已下载 ${mb(received)} MB${speedText ? ` · ${speedText}` : ''}`;
        updateProgress = { percent, text };
        updateDialogState = { ...updateDialogState, progress: updateProgress };
        notifySettings();
        notifyUpdateDialog();
      },
    });
    updateDownloading = false;
    updateAbortController = null;
    updateProgress = { percent: 100, text: `${targetTag} 下载完成（SHA256 校验通过）` };
    updateDialogState = {
      ...updateDialogState,
      phase: 'ready',
      progress: updateProgress,
      installerPath: res.filePath,
      error: '',
    };
    notifySettings();
    if (alive(updateDialogWin)) {
      notifyUpdateDialog();
      updateDialogWin.show();
      updateDialogWin.focus();
    } else {
      await openUpdateDialog(targetTag);
    }
  } catch (err) {
    const aborted = updateAbortController && updateAbortController.signal && updateAbortController.signal.aborted;
    updateDownloading = false;
    updateAbortController = null;
    updateProgress = null;
    const msg = err && err.message ? err.message : '网络异常';
    if (aborted || /abort/i.test(msg)) {
      updateDialogState = { ...updateDialogState, phase: 'available', progress: null, error: '' };
      settingsLastNotice = '已取消下载。';
    } else {
      const errText = /SHA256/i.test(msg)
        ? `安装包安全校验未通过（${msg}），已中止下载，请前往 GitHub 核对。`
        : `应用内下载失败：${msg}，可重试或前往 GitHub 下载。`;
      updateDialogState = { ...updateDialogState, phase: 'error', progress: null, error: errText };
      settingsLastNotice = errText;
    }
    notifySettings();
    notifyUpdateDialog();
  }
}

function changeSetting(key, value) {
  switch (key) {
    case 'scenes':
      config.scenes = sceneSettings = sanitizeScenes(value);
      syncScene();
      break;
    case 'timedFocus': startTimedFocus(value); return;
    case 'quickNight': case 'quickPower': case 'quickSnip':
      if (typeof value !== 'boolean') return;
      config[key] = value;
      pushControlData();
      break;
    case 'read': return;
    case 'topbarEnabled':
      if (typeof value === 'boolean' && value !== topbarEnabled()) toggleTopbar();
      return;
    case 'dockEnabled':
      if (typeof value === 'boolean' && value === dockSuppressed) {
        if (value) { dockSuppressed = manualHidden = false; showPanel(false); }
        else suppressDock();
      }
      return;
    case 'focus':
      if (!barsSnapshot && settingsState().canFocus) toggleBothBars();
      return;
    case 'topbarLayer':
      if (!['always', 'normal', 'desktop'].includes(value)) return;
      config.topbarLayer = value;
      applyTopbarLayerNow();
      break;
    case 'excludeCurrent':
    case 'removeExclusion': {
      const list = new Set(Array.isArray(config.topbarExcludedApps) ? config.topbarExcludedApps : []);
      if (key === 'excludeCurrent' && settingsApp) list.add(settingsApp.key);
      else if (key === 'removeExclusion') list.delete(value);
      config.topbarExcludedApps = Array.from(list);
      applyTopbarLayerNow();
      break;
    }
    case 'hideNativeTaskbar': if (typeof value === 'boolean') applyNativeTaskbarSetting(value); return;
    case 'autoStart': if (typeof value === 'boolean') setAutostart(value); return;
    case 'elevated': setupElevatedAutostart(); return;
    case 'update': updates.check(true); return;
    case 'desktop': openPathSafe(USER_DESKTOP); return;
    case 'newFolder': newFolderOnDesktop(); return;
    case 'displayMode':
      if (!DISPLAY_MODES.includes(value)) return;
      config.displayMode = value;
      relayoutHandle();
      setTimeout(() => { captureTopbarBackdrop(true); refreshDockBackdrop(true); }, 100);
      break;
    case 'selectedDisplayId': {
      const id = Number(value);
      if (!Number.isFinite(id)) return;
      config.selectedDisplayId = id;
      if (config.displayMode === 'selected') {
        relayoutHandle();
        setTimeout(() => { captureTopbarBackdrop(true); refreshDockBackdrop(true); }, 100);
      }
      break;
    }
    case 'suppressOnAnyFullscreen':
      if (typeof value !== 'boolean') return;
      config.suppressOnAnyFullscreen = value;
      break;
    case 'iconSize': case 'tileGap': case 'hotZoneWidth': case 'dwellMs': {
      const next = getAppearanceConfig({ ...config, [key]: value });
      config[key] = next[key];
      pushAppearance();
      break;
    }
    case 'magnifierEnabled':
      if (typeof value !== 'boolean') return;
      config.magnifierEnabled = value;
      pushAppearance();
      break;
    case 'glassStrength': case 'themeMode': case 'accentColor': case 'topbarDensity': case 'controlTiles':
    case 'topbarModules': case 'topbarAutoCollapse': case 'notifyPrivacy': case 'notifyMergeWindowMs': {
      const next = getAppearanceConfig({ ...config, [key]: value });
      config[key] = next[key];
      if (key === 'notifyPrivacy') dismissNotifyIsland();
      pushAppearance();
      pushControlData();
      break;
    }
    case 'setShortcut': {
      if (!value || typeof value !== 'object') return;
      const check = validateShortcutChange(config, value.key, value.value);
      if (!check.ok) {
        settingsLastNotice = check.reason === 'conflict'
          ? `快捷键 ${check.accelerator} 已被其他功能使用，请选择其他组合。`
          : '快捷键格式无效（需包含 Ctrl/Alt/Shift + 主键）。';
        return;
      }
      const prevKey = config[value.key];
      config[value.key] = check.accelerator;
      registerBarShortcuts();
      const targetEntry = barShortcuts.find((e) => e.key === value.key);
      if (targetEntry && !targetEntry.registered) {
        config[value.key] = prevKey;
        registerBarShortcuts();
        settingsLastNotice = `快捷键 ${check.accelerator} 已被系统或其他程序占用，已保留原快捷键。`;
        return;
      }
      settingsLastNotice = `已更新快捷键为 ${check.accelerator}`;
      break;
    }
    case 'resetShortcuts':
      Object.assign(config, DEFAULT_SHORTCUTS);
      registerBarShortcuts();
      break;
    case 'exportConfig':
      if (dialog && typeof dialog.showSaveDialog === 'function') {
        dialog.showSaveDialog(settingsWin, {
          title: '导出 DewDock 配置',
          defaultPath: path.join(USER_DESKTOP, 'dewdock-config.json'),
          filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
        }).then((r) => {
          if (!r || r.canceled || !r.filePath) return;
          fs.writeFileSync(r.filePath, JSON.stringify(config, null, 2), 'utf8');
          settingsLastNotice = `配置已导出到 ${path.basename(r.filePath)}`;
          notifySettings();
        }).catch((err) => {
          settingsLastNotice = `导出配置失败：${err && err.message ? err.message : '无法写入目标文件'}`;
          notifySettings();
        });
      }
      return;
    case 'importConfig':
      if (dialog && typeof dialog.showOpenDialog === 'function') {
        dialog.showOpenDialog(settingsWin, {
          title: '导入 DewDock 配置',
          filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
          properties: ['openFile'],
        }).then((r) => {
          if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return;
          const raw = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
          const sanitized = sanitizeImportedConfig(raw, DEFAULT_CONFIG);
          if (!sanitized) {
            settingsLastNotice = '配置文件格式无效，未导入。';
            notifySettings();
            return;
          }
          const prevHideTaskbar = Boolean(config.hideNativeTaskbar);
          const prevTopbarEnabled = topbarEnabled();
          const { config: nextCfg } = sanitizeLoadedConfig({ ...config, ...sanitized, initialized: true }, DEFAULT_CONFIG);
          config = nextCfg;
          sceneSettings = sanitizeScenes(config.scenes);
          syncScene();
          saveConfig();
          scheduleWindhawkPublish();
          if (config.hideNativeTaskbar !== prevHideTaskbar) {
            applyNativeTaskbarSetting(config.hideNativeTaskbar);
          }
          if (topbarEnabled() !== prevTopbarEnabled) {
            if (topbarEnabled()) {
              topbarSuppressed = false;
              if (alive(topbarWin)) topbarWin.showInactive();
              startMediaWatcher();
  startWechatToastWatcher();
            } else {
              stopMediaWatcher();
              stopWechatToastWatcher();
              if (alive(topbarWin)) topbarWin.hide();
            }
          }
          applyTopbarLayerNow();
          syncWorkArea();
          registerBarShortcuts();
          restartNotifyWatcher();
          pushAppearance();
          relayoutHandle();
          if (config.dockAlwaysVisible && !visible && !dockSuppressed) showPanel(false);
          pinExeKeyCache.clear();
          refresh();
          settingsLastNotice = '配置导入成功并已生效。';
          notifySettings();
        }).catch(() => {
          settingsLastNotice = '读取配置文件失败，请检查文件内容。';
          notifySettings();
        });
      }
      return;
    case 'openOnboarding':
      if (typeof openOnboarding === 'function') openOnboarding(true);
      return;
    case 'downloadUpdate':
      if (typeof openUpdateDialog === 'function') {
        openUpdateDialog(latestUpdateTag, {
          portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
          autoDownload: !process.env.PORTABLE_EXECUTABLE_FILE,
        });
      }
      return;
    case 'reserveTopWorkArea': case 'dockAlwaysVisible': case 'focusPeek':
    case 'preferNativeTray': case 'checkUpdates': case 'includePublicDesktop': case 'lowMemoryMode':
      if (typeof value !== 'boolean') return;
      config[key] = value;
      if (key === 'reserveTopWorkArea') syncWorkArea();
      if (key === 'includePublicDesktop') refresh();
      if (key === 'dockAlwaysVisible' && value && !visible && !dockSuppressed) showPanel(false);
      if (key === 'lowMemoryMode') {
        settingsLastNotice = value
          ? '已开启低内存模式，重启 DewDock 后将关闭硬件加速。'
          : '已关闭低内存模式，重启 DewDock 后恢复 GPU 硬件加速。';
      }
      break;
    case 'notifyApps':
      config.notifyApps = sanitizeNotifyApps(value);
      saveConfig();
      restartNotifyWatcher();
      return;
    case 'addNotifyCustomApp': {
      const next = sanitizeNotifyCustomApps([...(Array.isArray(config.notifyCustomApps) ? config.notifyCustomApps : []), value]);
      if (next.length === sanitizeNotifyCustomApps(config.notifyCustomApps).length) {
        settingsLastNotice = '请输入有效的程序名（例如 MyApp.exe），且不要重复添加。';
        notifySettings();
        return;
      }
      config.notifyCustomApps = next;
      saveConfig();
      restartNotifyWatcher();
      settingsLastNotice = '已添加自定义提醒应用。';
      return;
    }
    case 'removeNotifyCustomApp': {
      const targetExe = String(value || '').trim().toLowerCase();
      config.notifyCustomApps = sanitizeNotifyCustomApps(
        (Array.isArray(config.notifyCustomApps) ? config.notifyCustomApps : []).filter((it) => String(it.exe || '').toLowerCase() !== targetExe)
      );
      saveConfig();
      restartNotifyWatcher();
      return;
    }
    case 'windhawkStyleEnabled': {
      if (typeof value !== 'boolean') return;
      if (value) {
        const detection = windhawk.detectWindhawk();
        if (!detection.installed) {
          settingsLastNotice = '尚未检测到 Windhawk，请先安装后再启用系统样式。';
          notifySettings();
          return;
        }
      }
      config.windhawkStyleEnabled = value;
      break;
    }
    case 'windhawkStartMenu': case 'windhawkExplorer':
      if (typeof value !== 'boolean') return;
      config[key] = value;
      break;
    default: return;
  }
  saveConfig();
  if (WINHAWK_PUBLISH_KEYS.has(key)) {
    scheduleWindhawkPublish();
    if (key.startsWith('windhawk')) notifySettings();
  }
}
function isSettingsSender(event) {
  return alive(settingsWin) && event.sender === settingsWin.webContents;
}
ipcMain.handle('settings-change', (event, key, value) => {
  if (!isSettingsSender(event)) return null;
  changeSetting(key, value);
  return settingsState();
});
ipcMain.handle('windhawk-refresh', async (event) => {
  if (!isSettingsSender(event)) return null;
  await refreshWindhawkState({ force: true });
  windhawkLastNotice = '状态已刷新。';
  return settingsState();
});
ipcMain.handle('windhawk-reapply', async (event) => {
  if (!isSettingsSender(event)) return null;
  windhawkPublishPaused = false;
  windhawkLastNotice = '';
  const result = publishWindhawkNow();
  if (result && result.ok) windhawkLastNotice = `已重新发布主题（修订 ${result.revision}）。`;
  else if (result) windhawkLastNotice = `主题发布失败：${result.error}`;
  await refreshWindhawkState();
  notifySettings();
  return settingsState();
});
ipcMain.handle('windhawk-reset', async (event) => {
  if (!isSettingsSender(event)) return null;
  windhawkPublishPaused = false;
  config.windhawkStyleEnabled = false;
  config.windhawkStartMenu = true;
  config.windhawkExplorer = true;
  saveConfig();
  const result = publishWindhawkNow();
  windhawkLastNotice = result && result.ok
    ? '已恢复默认并关闭系统样式；如需彻底移除，可在 Windhawk 中停用两个 mod。'
    : `恢复默认时发布关闭主题失败：${result ? result.error : 'unknown-error'}`;
  await refreshWindhawkState();
  notifySettings();
  return settingsState();
});
ipcMain.handle('windhawk-install-guide', (event) => {
  if (!isSettingsSender(event)) return null;
  shell.openExternal('https://windhawk.net/').catch(() => {});
  return { ok: true };
});
ipcMain.handle('windhawk-import-guide', (event) => {
  if (!isSettingsSender(event)) return null;
  const dir = windhawkModsDir();
  if (!fs.existsSync(dir)) {
    windhawkLastNotice = '未找到 mod 目录，请更新 DewDock 或查看文档 docs/windhawk-integration.md。';
    notifySettings();
    return { ok: false };
  }
  openPathSafe(dir);
  return { ok: true };
});

function bgMenu() {
  return [
    { label: 'Dock 最近使用', submenu: [0, 3, 5].map((count) => ({ label: count ? `显示 ${count} 项` : '关闭', type: 'radio', checked: (config.dockRecentCount || 0) === count, click: () => { config.dockRecentCount = count; saveConfig(); refresh(); } })) },
    { label: 'Dock 操作提示：滚轮切换窗口；Alt + 拖文件到应用打开', enabled: false },
    { label: trayVisible ? '收起后台托盘' : '打开后台托盘', enabled: !barsSnapshot, click: toggleTrayPopup },
    { label: barsSnapshot ? '退出专注模式' : '专注模式',
      enabled: !!barsSnapshot || !!barShortcuts[2].registered || !!config.focusPeek, click: toggleBothBars },
    { label: '设置…', click: openSettings },
    { type: 'separator' },
    { label: '退出 DewDock', click: () => app.quit() },
  ];
}

function buildWindowGroupMenuItems(winList, fallbackId) {
  const list = Array.isArray(winList) && winList.length ? winList : (fallbackId ? [{ id: fallbackId, title: '当前窗口', active: false }] : []);
  if (list.length > 1) {
    return [
      { label: `切换窗口（${list.length}）`, submenu: list.map((w) => ({
        label: `${w.active ? '● ' : '   '}${String(w.title || '窗口').slice(0, 32)}`,
        click: () => win32.focusOrToggleWindow(w.id, true),
      })) },
      { label: `最小化全部 (${list.length})`, click: () => { list.forEach((w) => win32.minimizeWindow(w.id)); setTimeout(pollShellState, 180); } },
      { label: `关闭全部窗口 (${list.length})`, click: () => { list.forEach((w) => win32.closeWindow(w.id)); setTimeout(pollShellState, 280); } },
    ];
  }
  const singleId = list[0] ? list[0].id : fallbackId;
  if (!singleId) return [];
  return [
    { label: '切换到此窗口', click: () => win32.focusOrToggleWindow(singleId, true) },
    { label: '最小化', click: () => win32.minimizeWindow(singleId) },
    { label: '关闭窗口', click: () => { win32.closeWindow(singleId); setTimeout(pollShellState, 250); } },
  ];
}

ipcMain.on('context', (_e, info) => {
  if (info.type === 'win') {
    const hasExe = Boolean(info.exePath && fs.existsSync(info.exePath));
    const winItems = buildWindowGroupMenuItems(info.windows, info.id);
    if (!winItems.length && !hasExe) return;
    popup([
      ...winItems,
      ...(hasExe
        ? [
            ...(winItems.length ? [{ type: 'separator' }] : []),
            {
              label: '固定到常用',
              click: () => {
                const entry = resolveRunningPin(info);
                if (!isPathAlreadyPinned(entry.path, config.pins)) {
                  const existingIds = new Set(config.pins.map((p) => p && p.id).filter(Boolean));
                  config.pins.push({
                    ...entry,
                    id: makePinId(entry, existingIds),
                    sourcePath: entry.path,
                  });
                  saveConfig();
                  pinExeKeyCache.clear();
                  refresh();
                }
              },
            },
            { label: '打开所在位置', click: () => shell.showItemInFolder(info.exePath) },
          ]
        : []),
    ], info);
  } else if (info.type === 'pin') {
    const i = findPinIndex(config.pins, { id: info.id, path: info.path, index: info.index });
    const p = i >= 0 ? config.pins[i] : null;
    if (!p) return;
    const movePin = (offset) => {
      const index = config.pins.indexOf(p);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= config.pins.length) return;
      config.pins.splice(index, 1);
      config.pins.splice(target, 0, p);
      saveConfig();
      pinExeKeyCache.clear();
      refresh();
    };
    const visIdx = state.pins.findIndex((x) => (p.id && x.id === p.id) || x.path === p.path);
    const runningInfo = windowsPayload.pinsRunning && (visIdx >= 0 ? windowsPayload.pinsRunning[visIdx] : windowsPayload.pinsRunning[info.index]);
    const runActions = runningInfo
      ? [
          ...buildWindowGroupMenuItems(runningInfo.windows, runningInfo.id),
          { type: 'separator' },
          { label: '打开新窗口 / 启动', click: () => { openPathSafe(p.path); hidePanelAfterAction(); } },
        ]
      : [{ label: '打开', click: () => { openOrWakePath(p.path); hidePanelAfterAction(); } }];
    popup([
      ...runActions,
      ...(p.missing || (!isShellUri(p.path) && !fs.existsSync(p.path)) ? [{ label: '修复失效路径…', click: async () => {
        const picked = await dialog.showOpenDialog(panelWin, { title: '选择新的文件、应用或文件夹', properties: ['openFile', 'openDirectory'] });
        const next = picked.filePaths && picked.filePaths[0];
        if (picked.canceled || !next || !fs.existsSync(next)) return;
        if (config.pins.some((x) => x !== p && isPathAlreadyPinned(next, [x]))) { dockNotice('该项目已经固定'); return; }
        p.path = next; p.sourcePath = next; p.fileName = path.basename(next); p.kind = kindOf(next, isDirectoryPath(next));
        pinExeKeyCache.clear(); saveConfig(); refresh();
      } }] : []),
      { label: '自定义名称…', click: () => panelWin.webContents.send('dock-edit', { id: p.id, field: 'customName', value: p.customName || p.name, title: '显示名称' }) },
      { label: '选择图标…', click: async () => {
        const picked = await dialog.showOpenDialog(panelWin, { title: '选择图标', properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'ico', 'webp'] }] });
        if (picked.canceled || !picked.filePaths[0]) return;
        try {
          if (fs.statSync(picked.filePaths[0]).size > 8 * 1024 * 1024) { dockNotice('请选择小于 8 MB 的图片'); return; }
          const img = nativeImage.createFromPath(picked.filePaths[0]);
          if (img.isEmpty()) { dockNotice('无法读取此图标'); return; }
          p.customIcon = img.resize({ width: 128, height: 128, quality: 'good' }).toDataURL(); saveConfig(); refresh();
        } catch { dockNotice('无法读取此图标'); }
      } },
      { label: '恢复原名称和图标', enabled: Boolean(p.customName || p.customIcon), click: () => { delete p.customName; delete p.customIcon; saveConfig(); refresh(); } },
      { label: '设置分组…', click: () => panelWin.webContents.send('dock-edit', { id: p.id, field: 'group', value: p.group || '', title: '分组名称（留空移出分组）' }) },
      ...(!isShellUri(p.path) ? [{ label: '打开所在位置', click: () => revealTarget(p.path) }] : []),
      { type: 'separator' },
      ...(config.pins.length > 1 ? [{ label: '移动位置', submenu: [
        { label: '向左移', enabled: i > 0, click: () => movePin(-1) },
        { label: '向右移', enabled: i < config.pins.length - 1, click: () => movePin(1) },
      ] }] : []),
      { label: '取消固定', click: () => { unpinItem({ id: p.id, path: p.path, index: i }); pinExeKeyCache.clear(); refresh(); } },
    ], info);
  } else if (info.type === 'recent') {
    const item = state.recent && state.recent.find((x) => x.path === info.path);
    if (!item) return;
    popup([{ label: '打开', click: () => { openOrWakePath(item.path); hidePanelAfterAction(); } }, { label: '固定到常用', click: () => { if (pinPathAt(item.path)) refresh(); } }, { label: '打开所在位置', click: () => revealTarget(item.path) }], info);
  } else if (info.type === 'desk') {
    const item = scanDesktop().find((d) => d.path === info.path);
    if (!item) return;
    popup([
      { label: '打开', click: () => { openPathSafe(item.path); hidePanel(); } },
      { label: '固定到常用', click: () => { pinItem(item); refresh(); } },
      { label: '打开所在位置', click: () => revealTarget(item.path) },
      { type: 'separator' },
      {
        label: '移到回收站…',
        click: async () => {
          menuOpen = true;
          const r = await dialog.showMessageBox(panelWin, { type: 'question', buttons: ['移到回收站', '取消'], defaultId: 1, cancelId: 1, title: 'DewDock', message: `把「${item.name}」移到回收站？`, detail: '可以在回收站里还原。' });
          menuOpen = false;
          if (r.response === 0) await shell.trashItem(item.path).catch((err) => dialog.showErrorBox('删除失败', err.message));
        },
      },
    ], info);
  } else {
    popup(bgMenu(), info);
  }
});

ipcMain.handle('get-state', () => state);
ipcMain.handle('get-windows', () => windowsPayload);
ipcMain.on('reduced-motion', (_e, v) => { reducedMotion = Boolean(v); });
const { createLaunchGate, summarizePinBatch, batchMessage } = require('./lib/dock-actions');
const dockLaunchGate = createLaunchGate();
function dockNotice(message) { if (alive(panelWin)) panelWin.webContents.send('dock-notice', String(message)); }
ipcMain.on('dock-edit-save', (_e, req) => {
  if (!isFromWin(_e, panelWin)) return;
  const p = req && config.pins.find((x) => x.id === req.id);
  if (!p || !['customName', 'group'].includes(req.field) || typeof req.value !== 'string') return;
  p[req.field] = req.value.trim().slice(0, 60); saveConfig(); refresh();
});
ipcMain.on('open', (_e, p) => {
  if (typeof p !== 'string' || !p) return;
  const key = p.toLowerCase();
  if (!dockLaunchGate.begin(key)) { dockNotice('正在启动，请稍候…'); return; }
  if (!isShellUri(p) && !fs.existsSync(p)) { dockLaunchGate.clear(key); dockNotice('项目路径已失效，请右键修复'); return; }
  if (alive(panelWin)) panelWin.webContents.send('dock-launch', { path: p, pending: true });
  openOrWakePath(p, (err) => { dockLaunchGate.clear(key); dockNotice(`无法打开：${err}`); if (alive(panelWin)) panelWin.webContents.send('dock-launch', { path: p, pending: false }); });
  if (typeof recordRecentItem === 'function') recordRecentItem({ type: 'path', path: p, title: (config.pins.find((x) => x.path === p) || {}).name || path.basename(p) });
  setTimeout(() => { dockLaunchGate.clear(key); if (alive(panelWin)) panelWin.webContents.send('dock-launch', { path: p, pending: false }); }, 3000);
});
ipcMain.on('dock-cycle-window', (_e, req) => {
  if (!isFromWin(_e, panelWin)) return;
  const ids = req && Array.isArray(req.ids) ? req.ids.filter((id) => runningWindows.some((w) => w.id === id)) : [];
  if (!ids.length) return;
  const active = runningWindows.find((w) => w.active && ids.includes(w.id));
  const idx = active ? ids.indexOf(active.id) : (req.direction < 0 ? 0 : -1);
  win32.focusOrToggleWindow(ids[(idx + (req.direction < 0 ? -1 : 1) + ids.length) % ids.length], true);
  setTimeout(pollShellState, 100);
});
ipcMain.on('dock-open-files', (_e, req) => {
  if (!isFromWin(_e, panelWin)) return;
  // Only explicit Alt-drop on an existing application may execute with file arguments.
  const target = req && String(req.target || '');
  const known = config.pins.some((p) => p.path === target && p.kind === 'app') || runningWindows.some((w) => w.exePath === target);
  const exe = target && resolveShortcutTargetPath(target);
  if (!known || !exe || path.extname(exe).toLowerCase() !== '.exe' || !fs.existsSync(exe)) { dockNotice('此项目不支持接收文件'); return; }
  const files = Array.isArray(req.paths) ? req.paths.filter((p) => typeof p === 'string' && fs.existsSync(p)).slice(0, 100) : [];
  if (!files.length) { dockNotice('没有可打开的文件'); return; }
  try { const child = spawn(exe, files, { detached: true, stdio: 'ignore', windowsHide: true }); child.once('error', (e) => dockNotice(`打开失败：${e.message}`)); child.unref(); dockNotice(`已向应用发送 ${files.length} 个项目`); } catch (e) { dockNotice(`打开失败：${e.message}`); }
});
ipcMain.on('focus-window', (_e, id) => {
  const w = runningWindows.find((x) => x.id === id);
  const wKey = w ? normalizeExeKey(w.exePath) : '';
  // 微信最小化时优先走原生托盘回调唤醒，确保 Qt 内部状态机完整恢复不出现伪卡死
  if (w && w.minimized && (wKey === 'weixin' || wKey === 'wechat') && win32.wakeWeChatFromTray(w.pid)) {
    setTimeout(pollShellState, 220);
  } else {
    win32.focusOrToggleWindow(id, false, Boolean(w && w.active));
    setTimeout(pollShellState, 160);
  }
  hidePanelAfterAction();
});
ipcMain.on('focus-window-group', (_e, ids) => {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) return;
  if (list.length === 1) {
    const single = runningWindows.find((x) => x.id === list[0]);
    win32.focusOrToggleWindow(list[0], false, Boolean(single && single.active));
  } else {
    // 同一应用开了多个窗口：若其中之一正处于前台则顺滑轮切到下一个窗口，否则激活最近一个
    const activeWin = runningWindows.find((w) => w.active && list.includes(w.id));
    if (activeWin) {
      const idx = list.indexOf(activeWin.id);
      const nextId = list[(idx + 1) % list.length];
      win32.focusOrToggleWindow(nextId, true);
    } else {
      const firstOpen = list.find((id) => {
        const w = runningWindows.find((x) => x.id === id);
        return w && !w.minimized;
      });
      win32.focusOrToggleWindow(firstOpen || list[0], true);
    }
  }
  setTimeout(pollShellState, 160);
  hidePanelAfterAction();
});
ipcMain.on('hide', () => { manualHidden = true; hidePanel(); });
ipcMain.on('pin-reorder', (_e, req) => {
  if (!req) return;
  const next = reorderPinsByRef(config.pins, req);
  if (next.length === config.pins.length && next.some((p, idx) => p !== config.pins[idx])) {
    config.pins = next;
    saveConfig();
    pinExeKeyCache.clear();
    refresh();
  }
});
ipcMain.on('pin-unpin', (_e, ref) => {
  if (!unpinItem(ref)) return;
  pinExeKeyCache.clear();
  refresh();
});
ipcMain.on('pin-drop-files', (_e, req) => {
  if (!req || !Array.isArray(req.paths) || !req.paths.length) return;
  let insertIdx = resolveInsertIndexById(config.pins, req);
  const result = summarizePinBatch(req.paths.slice(0, 200), (p) => { const ok = pinPathAt(p, insertIdx, false); if (ok) insertIdx++; return ok; }, (p) => isPathAlreadyPinned(p, config.pins));
  dockNotice(batchMessage(result));
  if (result.added) {
    saveConfig();
    pinExeKeyCache.clear();
    refresh();
  }
});

// 底部 Dock 多窗口选择浮窗 IPC
ipcMain.handle('win-picker-get-data', () => winPickerData);
ipcMain.on('win-picker-hover', (_e, req) => {
  if (!req || !req.groupKey || !visible || menuOpen) return;
  clearTimeout(winPickerHoverTimer);
  winPickerHoverTimer = null;
  if (winPickerVisible && winPickerGroupKey === req.groupKey) {
    winPickerLeaveStart = 0;
    return;
  }
  // 正在悬停浏览其他分组时无缝切换；首次悬停略微延迟 160ms 避免快速划过底栏误闪
  const delay = winPickerVisible && !winPickerPinned ? 70 : 160;
  winPickerHoverTimer = setTimeout(() => {
    winPickerHoverTimer = null;
    if (visible && !menuOpen) showWinPicker(req, { pinned: false, focus: false });
  }, delay);
});
ipcMain.on('win-picker-leave', (_e, groupKey) => {
  clearTimeout(winPickerHoverTimer);
  winPickerHoverTimer = null;
  // 鼠标移到其他单窗口图标上时，若当前是悬停态浮窗则加快收起
  if (!groupKey && winPickerVisible && !winPickerPinned) {
    hideWinPicker();
  }
});
ipcMain.on('win-picker-show', (_e, req) => {
  if (!req || !req.groupKey || !visible) return;
  clearTimeout(winPickerHoverTimer);
  winPickerHoverTimer = null;
  if (winPickerVisible && winPickerGroupKey === req.groupKey) {
    if (!winPickerPinned) {
      // 刚通过悬停预览浮出，点击图标则转为固定展开并允许键盘操作（不立刻闪关）
      winPickerPinned = true;
      winPickerLastOpenedAt = Date.now();
      if (alive(winPickerWin)) {
        winPickerWin.show();
        if (req.trigger === 'keyboard' && winPickerData) {
          winPickerWin.webContents.send('win-picker-data', { ...winPickerData, focusFirst: true });
        }
      }
      return;
    }
    if (Date.now() - winPickerLastOpenedAt > 220) {
      hideWinPicker();
      return;
    }
  }
  showWinPicker(req, { pinned: true, focus: true });
});
ipcMain.on('win-picker-hide', (_e, opts) => {
  hideWinPicker(opts || {});
});
ipcMain.on('win-picker-activate', (_e, id) => {
  if (!id) return;
  hideWinPicker({ immediate: true });
  const w = runningWindows.find((x) => x.id === id);
  const wKey = w ? normalizeExeKey(w.exePath) : '';
  if (w && w.minimized && (wKey === 'weixin' || wKey === 'wechat') && win32.wakeWeChatFromTray(w.pid)) {
    setTimeout(pollShellState, 220);
  } else {
    win32.focusOrToggleWindow(id, true);
    setTimeout(pollShellState, 160);
  }
  hidePanelAfterAction();
});
ipcMain.on('win-picker-activate-all', (_e, ids) => {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) return;
  hideWinPicker({ immediate: true });
  // 倒序激活，使列表第一项最终落在最前，同时把组内所有窗口都还原并前置
  for (let i = list.length - 1; i >= 0; i--) {
    win32.focusOrToggleWindow(list[i], true);
  }
  setTimeout(pollShellState, 220);
  hidePanelAfterAction();
});
const dockClosingWindows = new Set();
ipcMain.on('win-picker-close', (_e, id) => {
  if (!id) return;
  if (!runningWindows.some((w) => w.id === id) || dockClosingWindows.has(id)) return;
  if (!win32.closeWindow(id)) { dockNotice('无法请求关闭此窗口'); return; }
  dockClosingWindows.add(id); syncWinPickerLive();
  setTimeout(() => {
    dockClosingWindows.delete(id); syncWinPickerLive();
    if (runningWindows.some((w) => w.id === id)) {
      dockNotice('窗口仍未关闭，请切换到窗口处理保存或确认提示');
      if (alive(winPickerWin)) winPickerWin.webContents.send('win-picker-close-pending', id);
    }
  }, 2500);
  setTimeout(pollShellState, 180);
  setTimeout(pollShellState, 420);
});

// 顶部三段式胶囊栏 IPC
ipcMain.handle('topbar-get-status', () => topbarStatus);
ipcMain.on('topbar-rects', (_e, rects) => {
  if (Array.isArray(rects)) topbarRects = rects;
});
ipcMain.on('topbar-context', (_e, pos) => {
  popup(bgMenu(), pos, topbarWin);
});
ipcMain.on('topbar-modules', (e, modules) => {
  if (!isFromWin(e, topbarWin)) return;
  config.topbarModules = getAppearanceConfig({ ...config, topbarModules: modules }).topbarModules;
  saveConfig();
  pushAppearance();
  notifySettings();
});
let feedbackRefreshTimer = null;
function sendControlFeedback(text) {
  if (alive(topbarWin) && topbarWin.isVisible()) topbarWin.webContents.send('topbar-feedback', { text });
}
function refreshVolumeFeedback() {
  clearTimeout(feedbackRefreshTimer);
  feedbackRefreshTimer = setTimeout(async () => {
    const state = await controlCenter.getState().catch(() => null);
    if (!state || !state.hasVolume) return sendControlFeedback('音量状态暂不可用');
    controlStateCache = state;
    pushControlData();
    sendControlFeedback(state.muted ? '已静音' : `音量 ${state.volume}%`);
  }, 160);
}
ipcMain.on('topbar-action', (_e, name) => {
  if (!isFromWin(_e, topbarWin)) return;
  if (name === 'brightnessUp' || name === 'brightnessDown') {
    void adjustBrightnessByWheel(name === 'brightnessUp' ? 5 : -5);
    return;
  }
  if (name === 'toggleDock') {
    toggleDock();
    return;
  }
  if (name === 'toggleNativeTaskbar') {
    applyNativeTaskbarSetting(!win32.isNativeTaskbarHidden());
    return;
  }
  if (name === 'openTaskManager') {
    openTaskManager();
    return;
  }
  if (name === 'openTrayOverflow') {
    toggleTrayPopup();
    return;
  }
  if (name === 'openSystemDetails') {
    toggleSysinfoPopup('perf');
    return;
  }
  if (name === 'openMediaDetails') {
    toggleSysinfoPopup('media');
    return;
  }
  if (name === 'toggleCalendar') {
    toggleCalendarPopup();
    return;
  }
  if (name === 'toggleSearch') {
    toggleSearchPopup();
    return;
  }
  if (name === 'toggleControlCenter') {
    toggleControlPopup();
    return;
  }
  if (name === 'openWechat') {
    wakeWechatFromAlert();
    return;
  }
  if (name === 'mediaPlayPause') {
    void mediaCommands.request(name,{sessionId:mediaState.sessionId});
    return;
  }
  if (name === 'mediaNext' || name === 'mediaPrev') {
    void mediaCommands.request(name,{sessionId:mediaState.sessionId});
    return;
  }
  if (win32.actions[name]) {
    win32.actions[name]();
    if (['volumeUp', 'volumeDown', 'volumeMute'].includes(name)) refreshVolumeFeedback();
  }
});

// 统一校验 IPC 来源窗口，防止跨窗口误调用
function isFromWin(event, win) {
  if (!event || !event.sender) return true;
  return alive(win) && event.sender === win.webContents;
}

// 自绘液态玻璃托盘浮窗 IPC
ipcMain.handle('tray-get-items', (e) => (isFromWin(e, trayWin) ? trayItems : []));
ipcMain.handle('sysinfo-get-data', (e) => (isFromWin(e, sysinfoWin) ? getSysinfoPayload(true) : null));
ipcMain.handle('calendar-get-data', (e) => (isFromWin(e, calendarWin) ? getCalendarPayload() : null));
ipcMain.handle('calendar-add-reminder', (e, item) => {
  if (!isFromWin(e, calendarWin)) return null;
  if (!validReminderInput(item)) return {...getCalendarPayload(),saveError:'请输入有效的日期、时间和日程内容'};
  reminderUndo = {list: normalizeReminders(loadReminders()), at: Date.now()};
  saveReminders(addReminder(loadReminders(), item || {}));
  return getCalendarPayload();
});
ipcMain.handle('calendar-toggle-reminder', (e, id, dateKey) => {
  if (!isFromWin(e, calendarWin)) return null;
  reminderUndo = {list: normalizeReminders(loadReminders()), at: Date.now()};
  saveReminders(toggleReminder(loadReminders(), id, dateKey));
  return getCalendarPayload();
});
ipcMain.handle('calendar-delete-reminder', (e, id) => {
  if (!isFromWin(e, calendarWin)) return null;
  reminderUndo = {list: normalizeReminders(loadReminders()), at: Date.now()};
  saveReminders(deleteReminder(loadReminders(), id));
  return getCalendarPayload();
});
ipcMain.handle('calendar-edit-reminder', (e, id, patch) => {
  if (!isFromWin(e, calendarWin)) return null;
  if (!validReminderInput(patch)) return {...getCalendarPayload(),saveError:'请输入有效的日期、时间和日程内容'};
  reminderUndo = {list: normalizeReminders(loadReminders()),at:Date.now()};
  const allowed = patch && typeof patch === 'object' ? {title:patch.title,time:patch.time,dateKey:patch.dateKey,repeat:patch.repeat} : {};
  saveReminders(editReminder(loadReminders(), id, allowed));
  notifiedReminderIds.delete(id);
  return getCalendarPayload();
});
ipcMain.handle('calendar-snooze-reminder', (e,id,dateKey) => {
  if (!isFromWin(e,calendarWin)) return null;
  reminderUndo = {list:normalizeReminders(loadReminders()),at:Date.now()};
  saveReminders(snoozeReminder(loadReminders(),id,new Date(),10,dateKey));
  notifiedReminderIds.delete(id);
  return getCalendarPayload();
});
ipcMain.handle('calendar-undo', (e) => {
  if (!isFromWin(e,calendarWin)) return null;
  if (reminderUndo && Date.now()-reminderUndo.at < 30000) { saveReminders(reminderUndo.list); if (!remindersSaveError) { reminderUndo = null; notifiedReminderIds.clear(); } }
  return getCalendarPayload();
});
function validReminderInput(item) {
  return item && typeof item.title === 'string' && item.title.trim() && validDateKey(String(item.dateKey || '')) && (!item.time || /^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)) && (!item.repeat || ['daily','weekly','monthly'].includes(item.repeat));
}
ipcMain.on('calendar-hide', (e) => { if (isFromWin(e, calendarWin)) hideCalendarPopup(); });
ipcMain.handle('control-get-data', (e) => (isFromWin(e, controlWin) ? getControlPayload() : null));
ipcMain.handle('control-audio', async (e, request) => {
  if (!isFromWin(e, controlWin)) return { ok: false, outputs: [], sessions: [], reason: 'invalid-source' };
  const result = await controlCenter.audio(request);
  if (result.ok && request && request.cmd === 'output') refreshControlStateAsync();
  return result;
});
ipcMain.handle('control-list-wifi', async (e) => {
  if (!isFromWin(e, controlWin)) return [];
  const latest = await controlCenter.getState().catch(() => null);
  if (latest) { controlStateCache = latest; pushControlData(); }
  return listWifiAsync(controlStateCache.wifiSsid || '');
});
ipcMain.handle('control-list-bluetooth', async (e) => {
  if (!isFromWin(e, controlWin)) return [];
  return listBluetoothAsync();
});
ipcMain.handle('control-connect-wifi', async (e, ssid) => {
  if (!isFromWin(e, controlWin)) return { ok: false };
  const ok = await connectWifiAsync(ssid);
  if (ok) {
    setTimeout(refreshControlStateAsync, 800);
  }
  return { ok };
});
ipcMain.handle('control-disconnect-wifi', async (e) => {
  if (!isFromWin(e, controlWin)) return { ok: false };
  const ok = await disconnectWifiAsync();
  if (ok) {
    controlStateCache.wifiSsid = '';
    pushControlData();
    setTimeout(refreshControlStateAsync, 600);
  }
  return { ok };
});
ipcMain.on('control-hide', (e) => { if (isFromWin(e, controlWin)) hideControlPopup(); });
ipcMain.on('control-action', (e, payload) => {
  if (!isFromWin(e, controlWin) || !payload || typeof payload !== 'object') return;
  const { name, value } = payload;
  if (name === 'setVolume') {
    if (!Number.isFinite(value)) return;
    const revision = ++controlRevision;
    clearTimeout(controlRefreshTimer);
    controlStateCache.volume = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    if (controlStateCache.volume > 0) controlStateCache.muted = false;
    const requestedVolume = controlStateCache.volume;
    controlCenter.setVolume(requestedVolume).then((result) => {
      if (revision !== controlRevision) return;
      sendControlFeedback(result?.ok ? `音量 ${requestedVolume}%` : '音量调整失败');
      scheduleControlRefresh();
    });
    return;
  }
  if (name === 'setMute') {
    const revision = ++controlRevision;
    controlStateCache.muted = Boolean(value);
    const requestedMute = controlStateCache.muted;
    controlCenter.setMute(requestedMute).then((result) => {
      if (revision !== controlRevision) return;
      sendControlFeedback(result?.ok ? (requestedMute ? '已静音' : '已取消静音') : '静音切换失败');
      scheduleControlRefresh();
    });
    return;
  }
  if (name === 'setBrightness') {
    if (value && typeof value === 'object' && !Array.isArray(value)) adjustBrightness(value);
    return;
  }
  if (name === 'linkedBrightness' && typeof value === 'boolean') {
    config.linkedBrightness = value;
    saveConfig();
    pushControlData();
    return;
  }
  if (name === 'saveBrightness') {
    const screens = monitorValues(controlStateCache.monitors);
    if (!screens.length || brightnessWrites.busy()) return controlNotice('请等待亮度调整完成后再保存');
    const connected = new Set(screens.map(m => m.instanceName));
    const previous = monitorValues(config.brightnessPreset).filter(m => !connected.has(m.instanceName));
    config.brightnessPreset = [...screens, ...previous].slice(0,32);
    saveConfig();
    controlNotice('已记住当前显示器亮度');
    return;
  }
  if (name === 'restoreBrightness') {
    adjustBrightness(monitorValues(config.brightnessPreset));
    return;
  }
  if (name === 'timedFocus') {
    if (value !== 25 || barsSnapshot) return;
    if (!barShortcuts[2].registered && !config.focusPeek) return controlNotice('请先在设置中启用专注快捷键或底边呼出');
    hideControlPopup();
    startTimedFocus(25);
    return;
  }
  if (typeof name === 'string' && Object.hasOwn(quickLinks, name) && config[name]) {
    hideControlPopup();
    const openLink = () => shell.openExternal(quickLinks[name]).catch(() => sendControlFeedback('无法打开该系统功能'));
    if (name === 'quickSnip') setTimeout(openLink, 200); else openLink();
    return;
  }
  if (name === 'setWifi') {
    controlCenter.setWifi(Boolean(value)).then((res) => {
      if (res && res.state) controlStateCache = res.state;
      const payload = getControlPayload();
      if (!res || !res.ok) payload.notice = '未能切换 Wi-Fi 状态，可点击右侧箭头打开网络设置';
      if (alive(controlWin) && controlVisible) controlWin.webContents.send('control-data', payload);
    }).catch(() => {
      const payload = getControlPayload();
      payload.notice = '切换 Wi-Fi 失败，请检查系统权限或无线网卡';
      if (alive(controlWin) && controlVisible) controlWin.webContents.send('control-data', payload);
    });
    return;
  }
  if (name === 'setBluetooth') {
    controlCenter.setBluetooth(Boolean(value)).then((res) => {
      if (res && res.state) controlStateCache = res.state;
      const payload = getControlPayload();
      if (!res || !res.ok) payload.notice = '未能切换蓝牙状态，可点击右侧箭头打开蓝牙设置';
      if (alive(controlWin) && controlVisible) controlWin.webContents.send('control-data', payload);
    }).catch(() => {
      const payload = getControlPayload();
      payload.notice = '切换蓝牙失败，请检查系统权限或蓝牙适配器';
      if (alive(controlWin) && controlVisible) controlWin.webContents.send('control-data', payload);
    });
    return;
  }
  if (name === 'setThemeMode') {
    const mode = ['auto', 'light', 'dark'].includes(value) ? value : 'auto';
    config.themeMode = mode;
    saveConfig();
    pushAppearance();
    pushControlData();
    notifySettings();
    return;
  }
  if (name === 'toggleFocus') {
    hideControlPopup();
    toggleBothBars();
    return;
  }
  if (name === 'toggleNativeTaskbar') {
    applyNativeTaskbarSetting(!win32.isNativeTaskbarHidden());
    pushControlData();
    return;
  }
  if (name === 'openWifiSettings') { hideControlPopup(); shell.openExternal('ms-settings:network-wifi'); return; }
  if (name === 'openBtSettings') { hideControlPopup(); shell.openExternal('ms-settings:bluetooth'); return; }
  if (name === 'openSoundSettings') { hideControlPopup(); shell.openExternal('ms-settings:sound'); return; }
  if (name === 'openWinSettings') { hideControlPopup(); shell.openExternal('ms-settings:'); return; }
  if (name === 'openDockSettings') { hideControlPopup(); openSettings(); return; }
  if (name === 'openNativeQuick') { hideControlPopup(); win32.actions.openQuickSettings(); return; }
});
ipcMain.handle('search-query', async (e, text, seq) => {
  if (!isFromWin(e, searchWin)) return [];
  const flatWins = [];
  for (const w of runningWindows || []) {
    flatWins.push({ id: w.id, title: w.title, name: w.name, appName: w.name, exeKey: w.exeKey, icon: w.icon || '' });
  }
  const hits = searchItems({
    query: text,
    windows: flatWins,
    pins: state.pins || [],
    desk: state.desk || [],
    startMenu: getStartMenuCached(),
    clipboard: clipboardHistory.list('', 20),
    recent: recentHistory.list(100),
    limit: 10,
  });
  // 先立刻返回文字结果，图标异步按需补齐后推送，避免慢图标阻塞首屏渲染
  const needIcons = hits.filter((item) => item && item.type === 'path' && !item.icon && item.path);
  if (needIcons.length && alive(searchWin)) {
    const winRef = searchWin;
    setImmediate(async () => {
      const icons = {};
      await Promise.all(
        needIcons.map(async (item) => {
          try {
            const icon = await iconFor({ name: item.title, path: item.path, kind: item.kind || 'app' });
            if (icon) icons[item.path] = icon;
          } catch {}
        })
      );
      if (alive(winRef) && Object.keys(icons).length) {
        try { winRef.webContents.send('search-icons', { seq, icons }); } catch {}
      }
    });
  }
  return hits;
});
ipcMain.on('search-hide', (e) => { if (isFromWin(e, searchWin)) hideSearchPopup(); });
ipcMain.handle('search-tools', async (e, op, item, value) => {
  if (!isFromWin(e,searchWin)) return null;
  if (op === 'clipboard-state') return {paused:clipboardHistory.isPaused()};
  if (op === 'clipboard-pause') {
    clipboardHistory.setPaused(value);
    lastClipboardText = '';
    if (!value) {
      try {
        const current = clipboard.readText();
        if (current.length <= 4000) lastClipboardText = current;
      } catch {}
    }
    return {paused:clipboardHistory.isPaused()};
  }
  if (op === 'clipboard-pin' || op === 'clipboard-delete') {
    if (item && typeof item.id === 'string') clipboardHistory[op === 'clipboard-pin' ? 'togglePin' : 'remove'](item.id);
    return {ok:true};
  }
  if (op === 'settings') { hideSearchPopup(); openSettings(); return {ok:true}; }
  if (!item || typeof item !== 'object') return null;
  if (op === 'alias' && item.type === 'path' && typeof item.path === 'string') {
    if (!recentHistory.setAlias(item,value)) return {error:'无法保存此别名'};
    return saveRecentHistory() ? {ok:true} : {error:'保存别名失败，请重试'};
  }
  if (item.type !== 'path' || typeof item.path !== 'string' || !path.isAbsolute(item.path)) return {error:'此项目不支持文件操作'};
  if (op === 'copy-path') { clipboard.writeText(item.path); lastClipboardText=item.path; return {ok:true}; }
  if (op === 'reveal') { shell.showItemInFolder(item.path); return {ok:true}; }
  if (op === 'preview') {
    try {
      const stat = await fs.promises.stat(item.path);
      let text = '';
      if (stat.isFile() && /\.(txt|md|json|js|ts|css|html|csv|log|ya?ml|ini)$/i.test(item.path)) {
        const handle = await fs.promises.open(item.path,'r');
        try { const buf=Buffer.alloc(12000); const {bytesRead}=await handle.read(buf,0,buf.length,0); text=buf.subarray(0,bytesRead).toString('utf8'); } finally {await handle.close();}
      }
      return {path:item.path,size:stat.size,directory:stat.isDirectory(),modified:stat.mtime.toLocaleString(),text};
    } catch { return {error:'文件不存在或无法读取'}; }
  }
  return null;
});
ipcMain.handle('onboarding-get-state', (e) => {
  if (!isFromWin(e, onboardingWin)) return null;
  return {
    hideNativeTaskbar: win32.isNativeTaskbarHidden(),
    autoStart: getAutostart(),
    shortcuts: {
      shortcut: config.shortcut || DEFAULT_SHORTCUTS.shortcut,
      topbarShortcut: config.topbarShortcut || DEFAULT_SHORTCUTS.topbarShortcut,
      bothBarsShortcut: config.bothBarsShortcut || DEFAULT_SHORTCUTS.bothBarsShortcut,
      searchShortcut: config.searchShortcut || DEFAULT_SHORTCUTS.searchShortcut,
    },
  };
});
ipcMain.handle('onboarding-apply', (e, patch) => {
  if (!isFromWin(e, onboardingWin)) return false;
  if (patch && typeof patch === 'object') {
    if (typeof patch.hideNativeTaskbar === 'boolean') applyNativeTaskbarSetting(patch.hideNativeTaskbar);
    if (typeof patch.autoStart === 'boolean') setAutostart(patch.autoStart);
    notifySettings();
  }
  return true;
});
ipcMain.on('onboarding-finish', (e) => {
  if (!isFromWin(e, onboardingWin)) return;
  config.onboardingDone = true;
  saveConfig();
  if (alive(onboardingWin)) onboardingWin.close();
});
ipcMain.on('search-execute', (e, item) => {
  if (!isFromWin(e, searchWin)) return;
  hideSearchPopup();
  if (!item || typeof item !== 'object') return;
  if (item.type === 'window' && item.id) {
    win32.focusOrToggleWindow(item.id, true);
    setTimeout(pollShellState, 160);
    return;
  }
  if (item.type === 'path' && item.path) {
    recordRecentItem(item);
    openOrWakePath(item.path);
    return;
  }
  if (item.type === 'copy' && typeof item.copyText === 'string') {
    try { clipboard.writeText(item.copyText); lastClipboardText = item.copyText; if (item.category === '剪贴板') clipboardHistory.add(item.copyText); } catch {}
    return;
  }
  if (item.type === 'action') {
    recordRecentItem(item);
    if (String(item.actionId || '').startsWith('theme:')) {
      const mode = String(item.actionId).slice(6);
      if (['auto', 'light', 'dark'].includes(mode)) {
        config.themeMode = mode;
        saveConfig();
        pushAppearance();
        pushControlData();
        notifySettings();
      }
      return;
    }
    if (String(item.actionId || '').startsWith('layout:')) {
      const preset = String(item.actionId).slice(7);
      const lockedHwnd = searchTargetWin && Number(searchTargetWin.id) > 0 ? Number(searchTargetWin.id) : 0;
      const lockedPid = searchTargetWin && Number(searchTargetWin.pid) > 0 ? Number(searchTargetWin.pid) : 0;
      const disp = activeDisplay ? activeDisplay() : screen.getPrimaryDisplay();
      const bounds = computeWindowLayoutBounds(disp.workArea, preset, 8);
      if (bounds) {
        const ps = [
          `$sig = '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c); [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h); [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();';`,
          `Add-Type -MemberDefinition $sig -Name GDWin -Namespace GD -ErrorAction SilentlyContinue;`,
          lockedHwnd
            ? `$h = [IntPtr]::new(${lockedHwnd}); if (-not [GD.GDWin]::IsWindow($h)) { $h = [IntPtr]::Zero }`
            : `$h = [GD.GDWin]::GetForegroundWindow()`,
          `if ($h -ne [IntPtr]::Zero) { [GD.GDWin]::ShowWindow($h, 9) | Out-Null; [GD.GDWin]::SetWindowPos($h, [IntPtr]::Zero, ${bounds.x}, ${bounds.y}, ${bounds.width}, ${bounds.height}, 0x0040) | Out-Null }`,
        ].join(' ');
        if (lockedPid) {
          try { win32.focusOrToggleWindow(lockedHwnd, true, false); } catch {}
        }
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 4000 }, () => {});
      }
      searchTargetWin = null;
      return;
    }
    switch (item.actionId) {
      case 'settings': openSettings(); break;
      case 'control': if (typeof toggleControlPopup === 'function') toggleControlPopup(); break;
      case 'focus': if (barsSnapshot || settingsState().canFocus) toggleBothBars(); break;
      case 'calendar': showCalendarPopup(); break;
      case 'sysinfo': showSysinfoPopup('perf'); break;
      case 'tray': showTrayPopup(); break;
      case 'newFolder': newFolderOnDesktop(); break;
      case 'toggleTaskbar': applyNativeTaskbarSetting(!win32.isNativeTaskbarHidden()); break;
      case 'lockScreen': execFile('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true }, () => {}); break;
      case 'taskManager': openTaskManager(); break;
      case 'clearClipboard':
        clipboardHistory.clear();
        // 保留当前系统剪贴板文本作为已记录基准，避免 1.6s 轮询后把刚清空的内容重新入库
        try { lastClipboardText = clipboard && typeof clipboard.readText === 'function' ? clipboard.readText() : ''; } catch {}
        break;
      case 'testWxIsland': showWxIsland({ appId: 'wechat', appName: '微信', color: '#07c160', count: 0, title: '微信', body: '收到新消息' }); break;
      case 'update': updates.check(true); break;
      case 'onboarding': if (typeof openOnboarding === 'function') openOnboarding(true); break;
      default: break;
    }
  }
});
ipcMain.on('calendar-action', (e, name) => {
  if (!isFromWin(e,calendarWin)) return;
  if (name === 'toggleFocus') {
    hideCalendarPopup();
    if (!barsSnapshot && settingsState().canFocus) toggleBothBars();
    else if (barsSnapshot) toggleBothBars();
  } else if (name === 'openNotifications') {
    hideCalendarPopup();
    if (win32.actions && win32.actions.openNotifications) win32.actions.openNotifications();
  } else if (name === 'settings') {
    hideCalendarPopup(); openSettings();
  }
});
ipcMain.on('sysinfo-hide', hideSysinfoPopup);
async function requestVerifiedTermination(target, parent, opts = {}) {
  const friendly = Boolean(opts && opts.friendly);
  if (processDialogOpen || (!friendly && !alive(parent))) return {ok:false,reason:'busy'};
  processDialogOpen = true;
  const showBox = (boxOpts) => (alive(parent) && (parent !== trayWin || trayVisible)
    ? dialog.showMessageBox(parent, boxOpts)
    : dialog.showMessageBox(boxOpts));
  try {
    const { createProcessTerminator, terminationMessage } = require('./lib/process-termination');
    const terminate = createProcessTerminator({ confirm: async (identity) => {
      if (!friendly && !alive(parent)) return false;
      const displayName = (opts && opts.displayName) || identity.name;
      const boxOpts = friendly
        ? {
            type: 'warning',
            title: `退出「${displayName}」`,
            message: opts.reason === 'not-exited'
              ? `「${displayName}」未能自动退出`
              : `强制退出「${displayName}」？`,
            detail: opts.reason === 'not-exited'
              ? '程序仍在后台运行，是否强制退出？未保存的数据可能会丢失。'
              : '该程序没有可关闭的窗口，未保存的数据可能会丢失。',
            buttons: ['强制退出', '取消'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          }
        : {
            type: 'warning',
            title: '结束所选进程',
            message: `结束 ${identity.name}（PID ${identity.pid}）？`,
            detail: `仅结束此 PID。未保存的数据可能丢失。\n路径：${identity.path}`,
            buttons: ['结束此进程', '取消'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          };
      const answer = await showBox(boxOpts);
      return answer.response === 0;
    } });
    const result = await terminate(target);
    const message = terminationMessage(result);
    if (!result.ok && result.reason !== 'cancelled' && (friendly || alive(parent))) {
      await showBox({ type: 'error', title: friendly ? '无法退出' : '无法结束进程', message, buttons: ['确定'] });
    }
    return {...result,message};
  } finally {
    processDialogOpen = false;
    if (alive(parent) && typeof parent.focus === 'function' && ((parent === sysinfoWin && sysinfoVisible) || (parent === trayWin && trayVisible))) parent.focus();
  }
}
ipcMain.handle('sysinfo-kill-process', async (e, payload) => {
  if (!isFromWin(e, sysinfoWin) || !payload || !Number.isInteger(payload.pid) || !payload.started) return {ok:false,reason:'identity-missing'};
  const current = (sysinfoDetails?.processes || []).find((p) => !p.ours && p.pid === payload.pid && p.name === payload.name && p.started === String(payload.started));
  if (!current) return {ok:false,reason:'identity-changed'};
  const result = await requestVerifiedTermination({pid:current.pid,name:current.name,started:current.started}, sysinfoWin);
  if (result.ok) setTimeout(pollSysinfoOnce, 200);
  return result;
});
function seekMediaPositionAsync(positionSec, sessionId = mediaState.sessionId) {
  return mediaCommands.request('seek',{sessionId,positionSec});
}

ipcMain.handle('sysinfo-seek-media', async (e, positionSec, sessionId) => {
  if (!isFromWin(e, sysinfoWin)) return { ok: false, reason: 'unauthorized' };
  const dur = Number(mediaState.durationSec) || 0;
  if (dur <= 0) return { ok: false, reason: 'unsupported' };
  const pos = Math.max(0, Math.min(Math.round(dur), Math.round(Number(positionSec) || 0)));
  if (!sessionId || sessionId !== mediaState.sessionId || !mediaState.canSeek) return {ok:false,reason:'unsupported'};
  const res = await seekMediaPositionAsync(pos,sessionId);
  if (res.ok && sessionId === mediaState.sessionId) {
    mediaState.positionSec = pos;
    if (topbarStatus.media) topbarStatus.media.positionSec = pos;
    sendTopbarStatus();
    pushSysinfoData();
  }
  if(res.ok && sessionId!==mediaState.sessionId)return {ok:false,reason:'no-session'};
  return res;
});
ipcMain.handle('sysinfo-media-command', async (e, op, sessionId) => {
  if (!isFromWin(e,sysinfoWin)) return {ok:false,reason:'unauthorized'};
  if (op === 'select') return mediaCommands.request('select',{sessionId:typeof sessionId==='string' ? sessionId : ''});
  if (!['mediaPlayPause','mediaPrev','mediaNext'].includes(op) || !sessionId || sessionId!==mediaState.sessionId) return {ok:false,reason:'no-session'};
  return mediaCommands.request(op,{sessionId});
});
ipcMain.handle('sysinfo-load-lyrics', async (e,sessionId) => {
  if (!isFromWin(e,sysinfoWin) || !sessionId || sessionId!==mediaState.sessionId || mediaDialogOpen) return {ok:false,reason:'no-session'};
  const key=mediaTrackKey(mediaState);
  mediaDialogOpen=true;
  try {
    const result=await dialog.showOpenDialog(sysinfoWin,{title:'为当前歌曲载入 LRC 歌词',properties:['openFile'],filters:[{name:'LRC 歌词',extensions:['lrc']}]});
    if(result.canceled || !result.filePaths[0]) return {ok:false,reason:'canceled'};
    if(key!==mediaTrackKey(mediaState)) return {ok:false,reason:'changed'};
    const file=result.filePaths[0],stat=await fs.promises.stat(file);
    if(!stat.isFile() || stat.size>1024*1024) return {ok:false,reason:'size'};
    const lines=parseLrc(await fs.promises.readFile(file,'utf8')).slice(0,2000);
    if(key!==mediaTrackKey(mediaState))return {ok:false,reason:'changed'};
    if(!lines.length)return {ok:false,reason:'empty'};
    lines.revision=Date.now();
    loadedMediaLyrics.set(key,lines);
    if(loadedMediaLyrics.size>16)loadedMediaLyrics.delete(loadedMediaLyrics.keys().next().value);
    topbarStatus.media=buildCurrentMediaStatus();pushSysinfoData();
    return {ok:true};
  } catch {return {ok:false,reason:'failed'};}
  finally {mediaDialogOpen=false;if(alive(sysinfoWin) && sysinfoVisible)sysinfoWin.focus();}
});
ipcMain.on('sysinfo-action', (e, name) => {
  if (!isFromWin(e,sysinfoWin)) return;
  if (name === 'tab:perf' || name === 'tab:media') {
    const tab = name === 'tab:media' ? 'media' : 'perf';
    if (tab !== sysinfoTab) {
      sysinfoTab = tab;
      startSysinfoSampling();
    }
    pushSysinfoData(true);
    return;
  }
  if ((name === 'gpu:on' || name === 'gpu:off') && sysinfoTab === 'perf') {
    sysinfoGpu = name === 'gpu:on';
    startSysinfoSampling();
    pushSysinfoData();
    return;
  }
  if (name === 'openTaskManager') {
    hideSysinfoPopup();
    openTaskManager();
    return;
  }
  if (name === 'mediaPrev' || name === 'mediaNext') {
    void mediaCommands.request(name,{sessionId:mediaState.sessionId});
    return;
  }
  if (name === 'mediaPlayPause') {
    void mediaCommands.request(name,{sessionId:mediaState.sessionId});
    return;
  }
  if (name === 'focusMediaApp') {
    const raw = String((topbarStatus.media && topbarStatus.media.sourceApp) || '').toLowerCase();
    const base = raw.replace(/\.exe$/i, '').replace(/!.*$/, '').split(/[\\/.]/).filter(Boolean).pop() || '';
    if (base) {
      win32.focusProcessWindow(0, base, true);
      hideSysinfoPopup();
    }
  }
});
ipcMain.on('tray-hide', hideTrayPopup);
function currentTrayItem(event, ref) {
  if (!ref || !trayVisible || !alive(trayWin) || event.sender !== trayWin.webContents) return null;
  return trayItems.find(it => it.base === ref.base && it.pid === ref.pid);
}
ipcMain.on('tray-activate', (event, ref) => {
  const item = currentTrayItem(event, ref);
  if (item) activateTrayApp(item);
});
ipcMain.on('tray-action', (event, name) => {
  if (!alive(trayWin) || event.sender !== trayWin.webContents || !trayVisible) return;
  hideTrayPopup();
  if (name === 'systemTray') {
    try { win32.previewSystemTray(yieldDockToSystemTray); }
    catch (error) { log('system tray preview failed', error.message); }
    return;
  }
  if (name === 'openBluetooth') {
    shell.openExternal('ms-settings:bluetooth').catch(() => {});
  }
});
function trayAppWindows(it) {
  if (!it) return [];
  const pids = new Set([
    ...(Array.isArray(it.pids) ? it.pids : []),
    ...(Number.isInteger(it.pid) ? [it.pid] : []),
  ]);
  const base = String(it.base || '').toLowerCase();
  return (runningWindows || []).filter((w) => {
    if (!w) return false;
    if (pids.has(w.pid)) return true;
    if (base && w.exePath) {
      const exeBase = path.basename(w.exePath).replace(/\.exe$/i, '').toLowerCase();
      if (exeBase === base) return true;
    }
    return false;
  });
}

async function quitTrayApp(it) {
  const wins = trayAppWindows(it);
  let closedCount = 0;
  if (wins.length > 0 && typeof win32.closeWindow === 'function') {
    for (const w of wins) {
      if (win32.closeWindow(w.id)) closedCount++;
    }
    if (closedCount > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const live = typeof win32.runningPids === 'function' ? win32.runningPids() : null;
      if (live && !live.has(it.pid)) {
        updateTrayItems();
        pollShellState();
        return { ok: true, graceful: true };
      }
    }
  }
  const result = await requestVerifiedTermination(
    { pid: it.pid, name: it.exeName || it.base, path: it.path || '' },
    trayWin,
    { friendly: true, displayName: it.name, reason: closedCount > 0 ? 'not-exited' : '' },
  );
  if (result.ok) {
    updateTrayItems();
    pollShellState();
  }
  return result;
}

// 简版托盘菜单，供不支持原菜单的应用或 Shift + 右键使用。
function buildTrayContextMenu(it, info) {
  trayMenuOpen = true;
  const hasPath = Boolean(it.path && fs.existsSync(it.path));
  // 该应用的真实功能（来自 APP_COMMANDS 表，如 Snipaste 的四种截图），用官方命令行代执行
  const appExePath = it.path ? resolveShortcutTargetPath(it.path) : '';
  const appCmds = appExePath ? appCommandsFor(normalizeExeKey(appExePath)) : [];
  // 音乐类应用的原生托盘菜单里最常用的三个动作（播放/暂停、上一首、下一首）
  const MEDIA_BASES = new Set(['cloudmusic', 'qqmusic', 'kugou', 'kuwo', 'sodamusic', 'spotify', 'applemusic']);
  const mediaItems = MEDIA_BASES.has(String(it.base || '').toLowerCase())
    ? [
        { label: '播放 / 暂停', click: () => { hideTrayPopup(); win32.actions.mediaPlayPause(); } },
        { label: '上一首', click: () => { hideTrayPopup(); win32.actions.mediaPrev(); } },
        { label: '下一首', click: () => { hideTrayPopup(); win32.actions.mediaNext(); } },
      ]
    : [];
  const menu = Menu.buildFromTemplate([
    { label: `打开「${it.name}」`, click: () => activateTrayApp(it) },
    ...(appCmds.length ? [{ type: 'separator' }, ...appCmds.map((cmd) => ({
      label: cmd.label,
      click: () => {
        hideTrayPopup();
        const ok = runAppCommand(appExePath, cmd.args);
        log('tray command', it.name, cmd.args.join(' '), ok);
      },
    }))] : []),
    ...(mediaItems.length ? [{ type: 'separator' }, ...mediaItems] : []),
    ...(hasPath ? [{ label: '打开所在位置', click: () => { hideTrayPopup(); shell.showItemInFolder(it.path); } }] : []),
    { type: 'separator' },
    {
      label: `退出「${it.name}」`,
      enabled: Number.isInteger(it.pid) && it.pid > 4 && it.pid !== process.pid && !isProtectedProcessName(it.exeName || it.base),
      click: () => quitTrayApp(it),
    },
  ]);
  menu.popup({
    window: trayWin,
    x: info.x,
    y: info.y,
    callback: () => setTimeout(() => { trayMenuOpen = false; }, 160),
  });
}

// 仅缓存短期的失败记录，不缓存窗口句柄。应用重启、图标变化后重新识别。
const trayMisses = new Map();
let activeTrayLookup = null;
function cancelTrayLookup() {
  if (activeTrayLookup) activeTrayLookup();
}
function requestAccessibleMenu(it, current, fallback) {
  if (it.multipleIcons || !utilityProcess || !win32.hasVisibleTray()) return fallback();
  const id = JSON.stringify([it.path, it.pid, it.uid, it.tip]);
  if (Date.now() < (trayMisses.get(id) || 0)) return fallback();
  let worker, timer, sent = false, done = false;
  const stop = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    activeTrayLookup = null;
    try { worker?.kill(); } catch {}
  };
  const finish = (ok) => {
    if (done) return;
    stop();
    if (!current()) return;
    if (ok) return hideTrayPopup();
    if (trayMisses.size >= 64) trayMisses.clear();
    trayMisses.set(id, Date.now() + 15000);
    fallback();
  };
  try {
    worker = utilityProcess.fork(path.join(__dirname, 'lib', 'tray-uia.js'), [], { serviceName: 'DewDock Tray' });
    activeTrayLookup = stop;
    timer = setTimeout(() => finish(false), 1000);
    worker.on('exit', () => finish(false));
    worker.on('error', () => finish(false));
    worker.on('message', result => {
      if (done) return;
      if (!current()) return stop();
      if (result !== 'ready' || sent) return finish(sent && result === 'sent');
      // 查询和执行分开，避免图标找到后用户已关闭浮窗或切换应用。
      sent = true;
      try { worker.postMessage('show'); } catch { finish(false); }
    });
    worker.postMessage({ base: it.base, name: it.name, tip: it.tip });
  } catch { finish(false); }
}

ipcMain.on('tray-context', (event, info) => {
  const it = currentTrayItem(event, info?.item);
  if (!it || trayMenuOpen || !Number.isInteger(info.x) || !Number.isInteger(info.y)) return;
  cancelTrayLookup();
  const seq = ++trayPopupSeq;
  if (info.simple || !config.preferNativeTray) return buildTrayContextMenu(it, info);
  const current = () => seq === trayPopupSeq && !trayMenuOpen && currentTrayItem(event, info.item) && trayWin.isFocused();
  const fallback = () => { if (current()) buildTrayContextMenu(it, info); };
  const checkMenu = win32.showNativeTrayMenu(it, screen.dipToScreenPoint(screen.getCursorScreenPoint()));
  if (!checkMenu) return requestAccessibleMenu(it, current, fallback);

  // 原生消息已投递时不再发送第二次右键，以免应用响应慢时弹出两个原生菜单。
  const check = (last) => {
    if (seq !== trayPopupSeq || !trayVisible || !alive(trayWin)) return;
    if (!trayWin.isFocused() || checkMenu()) return hideTrayPopup();
    if (!last) return setTimeout(() => check(true), 330);
    fallback();
  };
  setTimeout(() => check(false), 90);
});

// ---------- 启动 ----------
app.whenReady().then(async () => {
  log('ready');
  if (!IS_SELFTEST && configNeedsSave) {
    configNeedsSave = false;
    saveConfig();
  }
  if (!IS_SELFTEST) {
    if (windhawkPublishPaused) {
      publishWindhawkNow({ enabledOverride: false, ignorePause: true });
      windhawkLastNotice = '已按 --safe-style 发布关闭主题，自动发布已暂停。';
    } else if (config.windhawkStyleEnabled || fs.existsSync(WINHAWK_THEME_PATH)) {
      publishWindhawkNow();
    }
    refreshWindhawkState({ force: true });
  }
  const freshInstall = !config.initialized && !config.onboardingDone;
  if (!IS_SELFTEST) initDefaultPins();
  log('pins', config.pins.length);
  if (!IS_SELFTEST && config.hideNativeTaskbar) {
    win32.setNativeTaskbarHidden(true);
    topbarStatus.nativeTaskbarHidden = true;
  }
  if (!IS_SELFTEST) registerBarShortcuts();
  createWindows();
  log('windows');
  if (!IS_SELFTEST) {
    syncWorkArea();
    setTimeout(syncWorkArea, 450);
  }
  await refresh();
  pushAppearance();
  await pollShellState();
  log('refreshed', state.pins.length, state.desk.length, runningWindows.length);
  watchDesktops();
  pollTimer = setInterval(pollCursor, 50);
  shellTimer = setInterval(pollShellState, 800);
  topbarBgTimer = setInterval(captureTopbarBackdrop, 2500);
  layoutWatchTimer = setInterval(checkLayoutDrift, 700);
  startMediaWatcher();
  startWechatToastWatcher();
  // 启动后预热后台托盘缓存，之后仅在进程变化或 45 秒低频更新，避免每 15 秒冷启 PowerShell
  if (!IS_SELFTEST) {
    updates.start();
    setTimeout(checkDueReminders, 5000);
    setInterval(checkDueReminders, 30000);
    if (freshInstall) setTimeout(() => openOnboarding(false), 900);
    setTimeout(() => scanTrayAppsAsync(), 400);
    setTimeout(repairWindowsAppsPinsAsync, 1200);
    let lastTrayProcCount = 0;
    trayWarmTimer = setInterval(() => {
      if (trayVisible || activeScene().hide || (dockSuppressed && !topbarEnabled())) return;
      const curCount = win32.runningPids?.()?.size ?? 0;
      if (!trayCacheReady || curCount !== lastTrayProcCount) {
        lastTrayProcCount = curCount;
        scanTrayAppsAsync();
      }
    }, 45000);
  }
  screen.on('display-metrics-changed', relayoutHandle);
  screen.on('display-added', relayoutHandle);
  screen.on('display-removed', relayoutHandle);
  const refreshMonitors = () => {
    lastBrightnessRead = 0;
    if (controlVisible) scheduleControlRefresh();
  };
  screen.on('display-added', refreshMonitors);
  screen.on('display-removed', refreshMonitors);
  if (!IS_SELFTEST && (process.argv.includes('--show') || config.dockAlwaysVisible)) {
    setTimeout(() => showPanel(false), 450);
  }
  if (process.argv.includes('--selftest-picker')) selfTestPicker();
  else if (process.argv.includes('--selftest-tray')) selfTestTray();
  else if (process.argv.includes('--selftest-topbar')) selfTestTopbar();
  else if (process.argv.includes('--selftest')) selfTest();
});

// 多窗口选择浮窗离屏自检
function selfTestPicker() {
  const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(DATA_DIR, 'selftest-picker.png');
  setTimeout(() => app.exit(3), 15000);
  const mockData = {
    groupKey: 'unpinned:explorer',
    appName: '资源管理器',
    exeKey: 'explorer',
    icon: '',
    originX: 152,
    windows: [
      { id: '101', title: '开发 - 文件资源管理器', displayTitle: '开发', active: true, minimized: false },
      { id: '102', title: '周报 - 文件资源管理器', displayTitle: '周报', active: false, minimized: false },
      { id: '103', title: 'Glass Dock - 文件资源管理器', displayTitle: 'Glass Dock', active: false, minimized: true },
    ],
  };
  const b = computeWinPickerBounds({
    anchorX: 500,
    dockTopY: 600,
    workArea: { x: 0, y: 0, width: 1280, height: 720 },
    itemCount: mockData.windows.length,
    pad: PICKER_PAD,
  });
  const off = new BrowserWindow({ width: b.width, height: b.height, show: false, frame: false, webPreferences: { offscreen: true, preload: path.join(__dirname, 'preload.js') } });
  off.loadFile(path.join(__dirname, 'renderer', 'winpicker.html'));
  off.webContents.once('did-finish-load', () => {
    const isLight = process.argv.includes('--light');
    off.webContents.insertCSS(
      isLight
        ? 'html{background:radial-gradient(circle at 18% 25%,#38bdf8,transparent 50%),radial-gradient(circle at 84% 25%,#f472b6,transparent 50%),linear-gradient(135deg,#bae6fd,#e0e7ff,#fce7f3)!important}'
        : 'html{background:radial-gradient(circle at 18% 25%,#0ea5e9,transparent 50%),radial-gradient(circle at 84% 25%,#ec4899,transparent 50%),linear-gradient(135deg,#0f172a,#1e1b4b)!important}'
    );
    off.webContents.send('win-picker-backdrop', isLight);
    off.webContents.send('win-picker-data', mockData);
    off.webContents.send('win-picker-visible', true);
  });
  setTimeout(async () => {
    const img = await off.webContents.capturePage();
    fs.writeFileSync(out, img.toPNG());
    app.quit();
  }, 1200);
}

// 自绘托盘浮窗离屏自检
async function selfTestTray() {
  const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(DATA_DIR, 'selftest-tray.png');
  setTimeout(() => app.exit(3), 15000);
  const items = await scanTrayAppsAsync();
  const b = trayPopupBounds(items.length);
  const off = new BrowserWindow({ width: b.width, height: b.height, show: false, frame: false, webPreferences: { offscreen: true, preload: path.join(__dirname, 'preload.js') } });
  off.loadFile(path.join(__dirname, 'renderer', 'tray.html'));
  off.webContents.once('did-finish-load', () => {
    const isLight = process.argv.includes('--light');
    off.webContents.insertCSS(
      isLight
        ? 'html{background:radial-gradient(circle at 18% 25%,#38bdf8,transparent 50%),radial-gradient(circle at 84% 25%,#f472b6,transparent 50%),linear-gradient(135deg,#bae6fd,#e0e7ff,#fce7f3)!important}'
        : 'html{background:radial-gradient(circle at 18% 25%,#0ea5e9,transparent 50%),radial-gradient(circle at 84% 25%,#ec4899,transparent 50%),linear-gradient(135deg,#0f172a,#1e1b4b)!important}'
    );
    off.webContents.send('tray-backdrop', isLight);
    off.webContents.send('tray-items', items);
    off.webContents.send('tray-visible', true);
  });
  setTimeout(async () => {
    const img = await off.webContents.capturePage();
    fs.writeFileSync(out, img.toPNG());
    app.quit();
  }, 1400);
}

// 顶栏离屏自检：渲染方案 3A 顶部居中全能灵动岛（支持 --expand 预览展开态）并输出 PNG
function selfTestTopbar() {
  const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(DATA_DIR, 'selftest-topbar.png');
  setTimeout(() => app.exit(3), 15000);
  const off = new BrowserWindow({ width: 960, height: 82, show: false, frame: false, webPreferences: { offscreen: true, preload: path.join(__dirname, 'preload.js') } });
  off.loadFile(path.join(__dirname, 'renderer', 'topbar.html'));
  off.webContents.once('did-finish-load', () => {
    const isLight = process.argv.includes('--light');
    off.webContents.insertCSS(
      isLight
        ? 'html{background:radial-gradient(circle at 12% 30%,#38bdf8,transparent 48%),radial-gradient(circle at 86% 25%,#f472b6,transparent 48%),linear-gradient(135deg,#bae6fd,#e0e7ff,#fce7f3)!important}'
        : 'html{background:radial-gradient(circle at 12% 30%,#0ea5e9,transparent 48%),radial-gradient(circle at 86% 25%,#ec4899,transparent 48%),linear-gradient(135deg,#0f172a,#1e1b4b)!important}'
    );
    off.webContents.send('topbar-backdrop', isLight);
    off.webContents.send('topbar-status', {
      ime: '中',
      cpuMem: { cpu: 12, mem: 0 },
      battery: { hasBattery: true, percent: 100, charging: true },
      nativeTaskbarHidden: true,
      dockVisible: true,
      media: { playing: true, title: '晴天 (地表最强演唱会现场版)', artist: '周杰伦' },
    });
    if (process.argv.includes('--expand')) {
      setTimeout(() => off.webContents.executeJavaScript('window.__expandIsland && window.__expandIsland(true)'), 250);
    }
  });
  setTimeout(async () => {
    const img = await off.webContents.capturePage();
    fs.writeFileSync(out, img.toPNG());
    app.quit();
  }, 1300);
}

// 自检：把界面渲染成 PNG 并输出状态，然后退出
function selfTest() {
  const out = process.argv.find((a) => a.startsWith('--out='))?.slice(6) || path.join(DATA_DIR, 'selftest.png');
  setTimeout(() => app.exit(3), 15000); // 兜底：自检最多 15 秒
  const mockPayload = {
    pinsRunning: {
      7: { id: '1', ids: ['1'], windows: [{ id: '1', title: 'Antigravity', active: true }], count: 1, active: true, minimized: false, title: 'Antigravity' },
      9: { id: '2', ids: ['2'], windows: [{ id: '2', title: 'DeepSeek Harness', active: false, minimized: true }], count: 1, active: false, minimized: true, title: 'DeepSeek Harness' },
    },
    unpinned: [
      { id: '3', ids: ['3', '4', '5'], windows: [{ id: '3', title: '开发' }, { id: '4', title: '周报' }, { id: '5', title: '此电脑' }], count: 3, name: '资源管理器', title: '开发\n周报\n此电脑', exePath: 'C:\\Windows\\explorer.exe', icon: '', active: false, minimized: false },
    ],
  };
  // 离屏渲染一份同尺寸的透明窗口（自带 18px 阴影留白，叠在模拟壁纸上核对四角零裁切与外阴影）
  const widthArg = process.argv.find((a) => a.startsWith('--width='));
  const size = widthArg ? { width: Math.max(480, Number(widthArg.slice(8)) || 960), height: PANEL_H } : panelSize();
  const off = new BrowserWindow({ width: size.width + WIN_PAD * 2, height: size.height + WIN_PAD * 2, show: false, frame: false, webPreferences: { offscreen: true, preload: path.join(__dirname, 'preload.js') } });
  off.loadFile(path.join(__dirname, 'renderer', 'panel.html'));
  off.webContents.once('did-finish-load', () => {
    off.webContents.insertCSS('html{background:radial-gradient(circle at 15% 30%,#38bdf8,transparent 45%),radial-gradient(circle at 85% 20%,#f472b6,transparent 45%),linear-gradient(135deg,#1e293b,#312e81)!important}');
    off.webContents.send('state', state);
    off.webContents.send('windows', mockPayload);
    off.webContents.send('visible', true);
    off.webContents.send('backdrop', process.argv.includes('--light'));
    const scrollArg = process.argv.find((a) => a.startsWith('--scroll='));
    if (scrollArg) {
      const px = Number(scrollArg.slice(9)) || 0;
      setTimeout(() => off.webContents.executeJavaScript(`window.__scrollDock && window.__scrollDock(${px})`), 350);
    }
    const hoverArg = process.argv.find((a) => a.startsWith('--hover='));
    if (hoverArg) {
      const idx = Number(hoverArg.slice(8));
      setTimeout(() => off.webContents.executeJavaScript(`window.__previewLoupe && window.__previewLoupe(${idx})`), 450);
    }
  });
  setTimeout(async () => {
    log('selftest capture');
    const img = await off.webContents.capturePage();
    log('captured', img.getSize());
    fs.writeFileSync(out, img.toPNG());
    const report = {
      bounds: panelWin.getBounds(),
      workArea: workArea(),
      pins: state.pins.map((p) => [p.name, p.icon.length]),
      running: mockPayload.unpinned.map((w) => [w.name, w.active, w.minimized]),
      desk: state.desk.map((d) => [d.name, d.kind, d.icon.length]),
      fullscreenCheck: isForegroundFullscreen(),
    };
    fs.writeFileSync(out + '.json', JSON.stringify(report, null, 2));
    app.quit();
  }, 1500);
}

function restoreNativeTaskbarOnExit() {
  stopMediaWatcher();
  stopThumbWorker();
  stopWechatToastWatcher();
  if (controlCenter && typeof controlCenter.stop === 'function') controlCenter.stop();
  if (IS_SELFTEST) return;
  win32.removeTopAppBar();
  if (win32.isNativeTaskbarHidden()) {
    win32.setNativeTaskbarHidden(false);
  }
}

app.on('second-instance', () => {
  if (barsSnapshot) toggleBothBars();
  revealDock();
  notifySettings();
});
app.on('before-quit', () => {
  stopSysinfoSampling();
  clearTimeout(controlRefreshTimer);
  clearTimeout(feedbackRefreshTimer);
  clearTimeout(focusTimer);
  cancelTrayLookup();
  updates.stop();
  clearInterval(pollTimer);
  clearInterval(shellTimer);
  clearInterval(topbarBgTimer);
  clearInterval(layoutWatchTimer);
  clearInterval(trayWarmTimer);
  clearInterval(trayExitTimer);
  clearTimeout(winPickerHoverTimer);
  clearTimeout(winPickerHideTimer);
  clearTimeout(animTimer);
  restoreNativeTaskbarOnExit();
});
app.on('will-quit', () => {
  clearInterval(pollTimer);
  clearInterval(shellTimer);
  clearInterval(topbarBgTimer);
  clearInterval(layoutWatchTimer);
  clearInterval(trayWarmTimer);
  clearTimeout(animTimer);
  restoreNativeTaskbarOnExit();
  globalShortcut.unregisterAll();
});
process.on('exit', restoreNativeTaskbarOnExit);
process.on('SIGINT', () => { restoreNativeTaskbarOnExit(); process.exit(0); });
process.on('SIGTERM', () => { restoreNativeTaskbarOnExit(); process.exit(0); });
process.on('uncaughtException', (err) => {
  restoreNativeTaskbarOnExit();
  console.error(err);
  process.exit(1);
});
app.on('window-all-closed', () => app.quit());
