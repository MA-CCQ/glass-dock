// Glass Dock —— 液态玻璃桌面壳（顶部三段胶囊状态栏 + 底部全功能放大镜 Dock）
const { app, BrowserWindow, screen, ipcMain, shell, Menu, globalShortcut, dialog, nativeImage, nativeTheme, net } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const win32 = require('./lib/win32-shell');
const { createUpdateChecker } = require('./lib/updates');

// 统一用户数据目录：安装版默认会变成 %APPDATA%\Glass Dock，这里固定为 glass-dock，
// 保证已经固定的图标、配置、托盘图标缓存在安装后依然保留
try { app.setPath('userData', path.join(app.getPath('appData'), 'glass-dock')); } catch {}

const IS_SELFTEST = process.argv.includes('--selftest') || process.argv.includes('--selftest-topbar') || process.argv.includes('--selftest-tray');
if (!IS_SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// ---------- 路径与配置 ----------
const USER_DESKTOP = app.getPath('desktop');
const PUBLIC_DESKTOP = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
const DATA_DIR = app.getPath('userData');
const PIN_DIR = path.join(DATA_DIR, 'pinned');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const DEFAULT_PINS = ['飞书', '腾讯会议', '百度网盘', 'Steam', '雷神加速器', '暴雪战网'];
const DEFAULT_CONFIG = {
  pins: [],
  initialized: false,
  checkUpdates: true,
  shortcut: 'Alt+Q', // 全局快捷键呼出/收起
  hotZoneWidth: 320, // 底部感应区宽度
  dwellMs: 200, // 鼠标停留多久后展开
  includePublicDesktop: true,
  topbarEnabled: true, // 方案 3A：顶部居中全能液态玻璃灵动岛
  topbarLayer: 'always', // 顶栏层级：'always'(始终置顶) | 'normal'(退到窗口后方，碰顶浮出) | 'desktop'(仅桌面显示)
  topbarExcludedApps: [], // 按应用单独不置顶列表（进程名小写或应用名）
  reserveTopWorkArea: false, // 居中灵动岛不遮挡左右两角，默认不挤占顶部工作区
  hideNativeTaskbar: true, // 隐藏 Windows 原生任务栏并扩展底部工作区触底（退出时自动恢复）
  dockAlwaysVisible: true, // 底部 Dock 智能常驻（窗口最大化或遮挡时自动隐藏）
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

let config = loadConfig();
const updates = createUpdateChecker({
  version: app.getVersion(), fetch: (...args) => net.fetch(...args),
  show: options => dialog.showMessageBox(options), open: url => shell.openExternal(url),
  enabled: () => config.checkUpdates && !isForegroundFullscreen(),
  previous: () => config.lastUpdatePrompt,
  remember: tag => { config.lastUpdatePrompt = tag; saveConfig(); },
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
let trayScanPromise = null;
let trayWarmTimer = null;
let trayLight = false;
let trayBackdropImg = '';
let trayMenuOpen = false;
let visible = false;
let menuOpen = false;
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
let mediaState = { playing: false, title: '', artist: '' };
let mediaGraceUntil = 0; // 点击播放/暂停后的短暂宽限期，避免音频淡出瞬间图标回弹
let topbarRects = [];
let topbarInteractive = false;
let topbarOnTopState = true;
let topbarPeek = false;
let topbarPeekLeaveAt = 0;
let topbarLight = false;
let topbarBackdropImg = '';
let shellTimer = null;
let topbarBgTimer = null;
let lastDockedAutoHide = false;
let manualHidden = false;
let prevOverlapState = false;
let isOnDesktopNow = false;
let prevDesktopState = false;

function loadConfig() {
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}
function saveConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf8');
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
    const d = screen.getPrimaryDisplay();
    const w = Math.round(d.bounds.width * d.scaleFactor);
    const ht = Math.round(d.bounds.height * d.scaleFactor);
    return r.left <= 0 && r.top <= 0 && r.right >= w && r.bottom >= ht;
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
  const pinned = new Set(config.pins.map((p) => p.fileName.toLowerCase()));
  items = items.filter((i) => !pinned.has(i.fileName.toLowerCase()));
  // 文件夹在前，其余按新建时间倒序（新东西排最前面）
  const rank = (i) => (i.kind === 'folder' ? 0 : 1);
  items.sort((a, b) => rank(a) - rank(b) || b.time - a.time);
  return items;
}

// ---------- 固定项 ----------
function pinItem(item) {
  fs.mkdirSync(PIN_DIR, { recursive: true });
  const ext = path.extname(item.path).toLowerCase();
  let target = item.path;
  // 快捷方式复制一份到程序目录，以后桌面上删掉也不影响
  if (['.lnk', '.url', '.appref-ms'].includes(ext)) {
    target = path.join(PIN_DIR, item.fileName);
    fs.copyFileSync(item.path, target);
  }
  config.pins.push({ name: item.name, fileName: item.fileName, path: target, kind: item.kind });
  saveConfig();
}
function unpinItem(index) {
  const [p] = config.pins.splice(index, 1);
  if (p && p.path.startsWith(PIN_DIR)) fs.rmSync(p.path, { force: true });
  saveConfig();
}
// 递归收集开始菜单里的快捷方式（桌面上已删掉的软件也能找到）
function scanStartMenu() {
  const roots = [
    path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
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
const iconCache = new Map();
// 侧车图标（DATA_DIR/icons/*.png）。换一台电脑安装时这个目录是空的、包里也不带图标，
// 所以图标缺失时要在本机现场从 exe / 快捷方式提取一次，之后走缓存 —— 否则只能退回
// Shell 的通用图标，看起来就像「全变成默认图标了」。
const ICON_DIR = path.join(DATA_DIR, 'icons');
const iconFailed = new Set();   // 提取失败过的源文件，不再重复尝试
let iconScriptPath = null;      // null=未复制过，''=复制失败，非空=可用脚本路径
let iconJobs = 0;
const iconQueue = [];

function readSidecarIcon(p) {
  try {
    if (!fs.existsSync(p)) return '';
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) return '';
    return img.resize({ width: 64, height: 64, quality: 'best' }).toDataURL();
  } catch {
    return '';
  }
}

// PowerShell 无法直接执行 asar 内的脚本，先把提取脚本复制到用户数据目录
function iconExtractScript() {
  if (iconScriptPath !== null) return iconScriptPath;
  const dst = path.join(DATA_DIR, 'tools', 'extract-icon.ps1');
  try {
    if (!fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(__dirname, 'tools', 'extract-icon.ps1'), dst);
    }
    iconScriptPath = fs.existsSync(dst) ? dst : '';
  } catch (e) {
    log('icon script copy failed', e.message);
    iconScriptPath = '';
  }
  return iconScriptPath;
}

function pumpIconQueue() {
  while (iconJobs < 2 && iconQueue.length) {
    const job = iconQueue.shift();
    const script = iconExtractScript();
    if (!script) { job.resolve(false); continue; }
    iconJobs++;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      iconJobs--;
      job.resolve(ok && fs.existsSync(job.dst));
      pumpIconQueue();
    };
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', script, '-Path', job.src, '-Out', job.dst, '-Size', '256'], { windowsHide: true, stdio: 'ignore' });
      child.on('error', () => done(false));
      child.on('exit', (code) => done(code === 0));
      setTimeout(() => { try { child.kill(); } catch {} done(false); }, 20000);
    } catch {
      done(false);
    }
  }
}

function extractIconSidecar(src, dst) {
  return new Promise((resolve) => {
    try { fs.mkdirSync(path.dirname(dst), { recursive: true }); } catch {}
    iconQueue.push({ src, dst, resolve });
    pumpIconQueue();
  });
}

// 后台提取，不阻塞首屏：先返回能拿到的图标，提取完清缓存让面板整体刷新一次
const iconPending = new Set();
function requestIconExtraction(src, dst) {
  if (iconPending.has(src) || iconFailed.has(src)) return;
  iconPending.add(src);
  extractIconSidecar(src, dst).then((ok) => {
    iconPending.delete(src);
    if (ok) {
      iconCache.clear();
      scheduleRefresh();
    } else {
      iconFailed.add(src);
    }
  });
}

// 启动后静默预热常用应用图标：新安装的电脑 icons 目录是空的，
// 这里提前提取好，第一次打开面板就是高清图标，不会先闪一下默认图标。
async function warmPinIcons() {
  const pins = config.pins.filter((p) => fs.existsSync(p.path));
  for (const p of pins) {
    try {
      await iconFor({ name: p.name, path: p.path, kind: p.kind, mtime: p.mtime });
    } catch {}
  }
  scheduleRefresh();
}
async function iconFor(item) {
  if (item.kind === 'folder') return ''; // 文件夹用界面里自绘的玻璃文件夹图标
  const key = item.path + '|' + (item.mtime || 0);
  if (iconCache.has(key)) return iconCache.get(key);
  // 优先使用已生成的侧车高清图标（含 tools/extract-icon.ps1 与 tray_*.png）：
  // app.getFileIcon() 对部分应用（PNG 压缩的大图标 exe）只会返回通用图标
  const fileBase = path.basename(item.path, path.extname(item.path));
  const safeBase = fileBase.toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  const sidecarCandidates = [
    path.join(DATA_DIR, 'icons', fileBase + '.png'),
    item.name ? path.join(DATA_DIR, 'icons', item.name + '.png') : '',
    path.join(DATA_DIR, 'icons', `tray_${safeBase}.png`),
  ].filter(Boolean);
  for (const sidecar of sidecarCandidates) {
    const sUrl = readSidecarIcon(sidecar);
    if (sUrl) {
      iconCache.set(key, sUrl);
      return sUrl;
    }
  }
  const candidates = [];
  if (path.extname(item.path).toLowerCase() === '.lnk') {
    try {
      const link = shell.readShortcutLink(item.path);
      if (link.icon && fs.existsSync(link.icon) && !link.iconIndex) candidates.push(link.icon);
      if (link.target && fs.existsSync(link.target)) candidates.push(link.target);
    } catch {}
  }
  candidates.push(item.path);
  // 本机现场提取（新装的电脑没有 icons 目录，这是高清图标的主要来源）
  const iconSrc = candidates.find((c) => /\.(exe|ico|lnk)$/i.test(c)) || '';
  if (iconSrc) requestIconExtraction(iconSrc, path.join(ICON_DIR, safeBase + '.png'));
  let url = '';
  for (const src of candidates) {
    try {
      if (path.extname(src).toLowerCase() === '.ico') {
        // .ico 直接读，清晰度更高
        const img = nativeImage.createFromPath(src);
        if (!img.isEmpty()) url = img.resize({ width: 64, height: 64, quality: 'best' }).toDataURL();
      } else {
        url = (await app.getFileIcon(src, { size: 'large' })).toDataURL();
      }
    } catch {}
    if (url) break;
  }
  iconCache.set(key, url);
  return url;
}

async function refresh() {
  const pins = config.pins.filter((p) => fs.existsSync(p.path));
  const desk = scanDesktop();
  const withIcon = async (list) => Promise.all(list.map(async (i) => ({ name: i.name, path: i.path, kind: i.kind, icon: await iconFor(i) })));
  state = { pins: await withIcon(pins), desk: await withIcon(desk) };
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
function workArea() {
  return screen.getPrimaryDisplay().workArea;
}
function dockArea() {
  const d = screen.getPrimaryDisplay();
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
async function iconForExe(exePath, displayName = '') {
  if (!exePath && !displayName) return '';
  const key = 'exe|' + (exePath || '').toLowerCase() + '|' + displayName;
  if (iconCache.has(key)) return iconCache.get(key);
  // 优先复用 DATA_DIR/icons 下已生成的高清侧车图标（解决 FlClash / CC Switch 等 PNG 压缩大图标 exe 变白框的问题）
  const base = exePath ? path.basename(exePath, path.extname(exePath)) : '';
  const safeBase = base ? base.toLowerCase().replace(/[^a-z0-9._-]/g, '_') : '';
  const names = [displayName, base, safeBase ? `tray_${safeBase}` : ''].filter(Boolean);
  for (const n of names) {
    const sUrl = readSidecarIcon(path.join(ICON_DIR, n + '.png'));
    if (sUrl) {
      iconCache.set(key, sUrl);
      return sUrl;
    }
  }
  // 本机现场提取（新装的电脑没有 icons 目录，这是高清图标的主要来源）
  if (exePath && fs.existsSync(exePath)) {
    requestIconExtraction(exePath, path.join(ICON_DIR, (safeBase || 'app') + '.png'));
  }
  let url = '';
  try {
    if (exePath && fs.existsSync(exePath)) {
      url = (await app.getFileIcon(exePath, { size: 'large' })).toDataURL();
    }
  } catch {}
  iconCache.set(key, url);
  return url;
}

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
  if (!pin || !pin.path) return '';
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
    exeKey: pinExeKey(p),
    nameLower: String(p.name || '').toLowerCase(),
  }));

  const pinBuckets = new Map(); // pinIdx -> wins[]
  const unpinnedBuckets = new Map(); // groupKey -> wins[]

  for (const w of wins) {
    const wKey = normalizeExeKey(w.exePath);
    const wName = String(w.name || '').toLowerCase();
    const matchIdx = pinKeys.findIndex(
      (pk) => (pk.exeKey && wKey && pk.exeKey === wKey) || (pk.nameLower && wName && pk.nameLower === wName)
    );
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
    pinsRunning[idx] = {
      id: best.id,
      ids: list.map((w) => w.id),
      windows: list.map((w) => ({ id: w.id, title: w.title || w.name, active: Boolean(w.active), minimized: Boolean(w.minimized) })),
      count: list.length,
      active: list.some((w) => w.active),
      minimized: list.every((w) => w.minimized),
      title: list.length > 1 ? list.map((w) => w.title || w.name).join('\n') : (best.title || best.name),
    };
  }

  const unpinned = [];
  for (const [, list] of unpinnedBuckets) {
    const best = pickBest(list);
    const shortExplorer = list.length === 1 && normalizeExeKey(best.exePath) === 'explorer' && best.title
      ? best.title.replace(/\s*-\s*文件资源管理器$/i, '').trim().slice(0, 14) || best.name
      : best.name;
    unpinned.push({
      id: best.id,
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

async function pollShellState() {
  shellTickCount++;
  try {
    const rawWins = win32.listRunningWindows(process.pid);
    const enriched = await Promise.all(
      rawWins.map(async (w) => ({
        ...w,
        icon: await iconForExe(w.exePath, w.name),
      }))
    );
    runningWindows = enriched;
    const nextPayload = splitRunningWindows(enriched);
    const sig =
      JSON.stringify(nextPayload.pinsRunning) +
      '||' +
      nextPayload.unpinned.map((w) => `${w.id}|${w.count}|${w.active ? 1 : 0}|${w.minimized ? 1 : 0}|${w.name}|${w.title}`).join(';;');
    if (sig !== lastWinSig) {
      lastWinSig = sig;
      windowsPayload = nextPayload;
      if (alive(panelWin)) panelWin.webContents.send('windows', windowsPayload);
      refreshDockBackdrop();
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
      if (fgAppKey() !== prevKey) {
        applyTopbarLayerNow();
        refreshDockBackdrop();
      }
    }
  } catch (e) {
    log('getForegroundApp error', e.message);
  }

  const cpuMem = (() => {
    try {
      return shellTickCount % 2 === 1 ? win32.getCpuMemUsage() : topbarStatus.cpuMem;
    } catch {
      return topbarStatus.cpuMem;
    }
  })();

  const fallbackTitle = !mediaState.title ? win32.getMusicPlayerTitle() : '';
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
    trayVisible,
    showCenter: config.topbarCenterVisible !== false,
    media: {
      playing: Boolean(mediaState.playing),
      title: mediaState.title || fallbackTitle || '',
      artist: mediaState.artist || '',
    },
  };
  if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
}

// 启动轻量后台媒体监听进程（GSMTC + WASAPI 实时发声检测，父进程退出时自动终止）
function startMediaWatcher() {
  if (IS_SELFTEST || mediaProc) return;
  const script = path.join(__dirname, 'lib', 'media-watcher.ps1');
  if (!fs.existsSync(script)) return;
  try {
    mediaProc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-ParentPid', String(process.pid)],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    let buf = '';
    mediaProc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const s = line.trim();
        if (!s.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(s);
          const now = Date.now();
          if (now >= mediaGraceUntil) {
            mediaState.playing = Boolean(parsed.playing);
          }
          if (typeof parsed.title === 'string') mediaState.title = parsed.title.trim();
          if (typeof parsed.artist === 'string') mediaState.artist = parsed.artist.trim();
          const fallbackTitle = !mediaState.title ? win32.getMusicPlayerTitle() : '';
          topbarStatus.media = {
            playing: mediaState.playing,
            title: mediaState.title || fallbackTitle || '',
            artist: mediaState.artist || '',
          };
          if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
        } catch {}
      }
    });
    mediaProc.on('exit', () => { mediaProc = null; });
  } catch (e) {
    log('startMediaWatcher failed', e.message);
  }
}

function stopMediaWatcher() {
  if (!mediaProc) return;
  try { mediaProc.kill(); } catch {}
  mediaProc = null;
}

// 抓取顶部胶囊正下方 18px 实时色带用于顶栏无闪烁液态玻璃背景与明暗自适应
function captureTopbarBackdrop() {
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
    const d = screen.getPrimaryDisplay();
    const s = d.scaleFactor || 1;
    const scrW = Math.round(d.bounds.width * s);
    const scrH = Math.round(d.bounds.height * s);
    const sy = Math.min(scrH - 16, Math.round(44 * s));
    const srcH = Math.max(8, Math.round(18 * s));
    const sw = 240;
    const sh = 18;

    hdcScreen = api.GetDC(null);
    if (!hdcScreen) return;
    hdcMem = api.CreateCompatibleDC(hdcScreen);
    if (!hdcMem) return;
    hbm = api.CreateCompatibleBitmap(hdcScreen, sw, sh);
    if (!hbm) return;
    oldObj = api.SelectObject(hdcMem, hbm);
    api.SetStretchBltMode(hdcMem, 4);
    if (!api.StretchBlt(hdcMem, 0, 0, sw, sh, hdcScreen, 0, sy, scrW, srcH, 0x00cc0020)) return;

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
    const lum = sumLum / (sw * sh);
    topbarLight = topbarLight ? lum >= 0.42 : lum > 0.50;
    topbarBackdropImg = nativeImage.createFromBitmap(buf, { width: sw, height: sh }).toDataURL();
    topbarWin.webContents.send('topbar-backdrop', topbarLight);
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

function applyTopbarLayerNow() {
  if (!alive(topbarWin)) return;
  const onDesktop = isOnDesktopNow || !fgAppKey();
  const excluded = isFgAppExcluded();
  const layer = config.topbarLayer || 'always';
  if (!config.topbarEnabled || (!onDesktop && isForegroundFullscreen())) {
    if (topbarWin.isVisible()) topbarWin.hide();
    return;
  }
  if (layer === 'desktop' && !onDesktop && !topbarPeek && !menuOpen) {
    if (topbarWin.isVisible()) topbarWin.hide();
    return;
  }
  if (topbarWin.isMinimized()) topbarWin.restore();
  if (!topbarWin.isVisible()) topbarWin.showInactive();
  const shouldTop = topbarPeek || menuOpen || onDesktop || (layer === 'always' && !excluded);
  setTopbarOnTop(shouldTop);
  if (onDesktop) {
    win32.ensureWindowAboveDesktop(topbarWin.getNativeWindowHandle());
  }
}

function setTopbarInteractive(on) {
  if (!alive(topbarWin) || topbarInteractive === on) return;
  topbarInteractive = on;
  topbarWin.setIgnoreMouseEvents(!on);
}

function computeTopReservePx() {
  if (!config.topbarEnabled || !config.reserveTopWorkArea) return 0;
  const d = screen.getPrimaryDisplay();
  const info = win32.getWorkAreaInfo();
  const ratio = info && info.scrH && d.bounds.height ? info.scrH / d.bounds.height : (d.scaleFactor || 1);
  return Math.round(46 * ratio);
}

function syncWorkArea() {
  if (IS_SELFTEST) return;
  const topPx = computeTopReservePx();
  if (alive(topbarWin) && topPx > 0) {
    win32.setTopAppBar(topbarWin.getNativeWindowHandle(), topPx);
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
  if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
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
function captureBackdropUnder(targetBounds) {
  let hdcScreen = null;
  let hdcMem = null;
  let hbm = null;
  let oldObj = null;
  try {
    const api = initCaptureApi();
    const d = screen.getPrimaryDisplay();
    const s = d.scaleFactor || 1;
    const scrW = Math.round(d.bounds.width * s);
    const scrH = Math.round(d.bounds.height * s);

    const bleed = 24; // 逻辑像素外扩，匹配 CSS blur(22px) 溢出范围
    const capX = targetBounds.x + WIN_PAD - bleed;
    const capY = targetBounds.y + WIN_PAD - bleed;
    const capW = targetBounds.width - WIN_PAD * 2 + bleed * 2;
    const capH = targetBounds.height - WIN_PAD * 2 + bleed * 2;

    const sx = Math.max(0, Math.round(capX * s));
    const sy = Math.max(0, Math.round(capY * s));
    const srcW = Math.min(scrW - sx, Math.round(capW * s));
    const srcH = Math.min(scrH - sy, Math.round(capH * s));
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
    const url = nativeImage.createFromBitmap(buf, { width: sw, height: sh }).toDataURL();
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
    const s = screen.getPrimaryDisplay().scaleFactor || 1;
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
      const x = Math.round(px * s);
      const y = Math.round(py * s);
      if (x < 0 || y < 0) continue;
      const c = api.GetPixel(hdc, x, y);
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
  if (alive(panelWin)) panelWin.webContents.send('backdrop', backdropLight);
  pushHandleState({ light: backdropLight });
}
function pushBackdrop() {
  if (!alive(panelWin)) return;
  updateBackdropLight(sampleOuterLuminance());
}
function startBackdropWatch() {
  clearInterval(backdropTimer);
  backdropTimer = setInterval(pushBackdrop, 1200);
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
function applyDockSnap(snap) {
  if (snap) {
    backdropImg = snap.url;
    panelWin.webContents.send('backdrop-image', backdropImg);
    updateBackdropLight(snap.lum);
  } else {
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
// 显示状态下重抓后景（仅在捕获排除已生效且自检通过时启用）
function refreshDockBackdrop() {
  if (!alive(panelWin) || !visible || !liveBackdropOk) return;
  const snap = captureDockSnapExcludingSelf(panelWin.getBounds());
  if (snap) applyDockSnap(snap);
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
  }, 380);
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
  panelWin.setBounds(reducedMotion ? t : { ...t, y: t.y + 18 });
  focus ? panelWin.show() : panelWin.showInactive();
  panelWin.setAlwaysOnTop(true, 'pop-up-menu');
  panelWin.webContents.send('visible', true);
  topbarStatus.dockVisible = true;
  if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
  startBackdropWatch();
  startDockBackdropWatch();
  if (!reducedMotion) slide(t.y + 18, t.y, 180);
}
function showPanel(focus = false) {
  if (!alive(panelWin) || visible || pendingShow) return;
  if (alive(handleWin)) handleWin.hide();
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
  if (config.dockAlwaysVisible) return;
  // 桌面状态下底栏本来就该常驻：此时若「收起→立刻弹回」，入场动画会让整条底栏放大一遍
  if (isOnDesktopNow) return;
  hotZoneArmed = false;
  suppressUntil = Date.now() + 1200;
  hidePanel();
}
function hidePanel() {
  showSeq++;
  pendingShow = false;
  if (!alive(panelWin) || !visible) return;
  visible = false;
  stopBackdropWatch();
  stopDockBackdropWatch();
  panelWin.webContents.send('visible', false);
  topbarStatus.dockVisible = false;
  if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
  const finish = () => {
    if (!visible && alive(panelWin)) {
      panelWin.hide();
      if (alive(handleWin) && !isForegroundFullscreen()) handleWin.showInactive();
    }
  };
  if (reducedMotion) {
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
  const p = screen.getCursorScreenPoint();
  const deskState = win32.getDesktopState(process.pid);
  if (!deskState.isOwn && typeof deskState.onDesktop === 'boolean') {
    isOnDesktopNow = deskState.onDesktop;
  }
  const onDesktop = isOnDesktopNow;
  // 只要进入桌面，重置手动收起标志，确保底栏与顶栏立刻常驻呈现；离开桌面时允许底栏平滑自动收起
  if (onDesktop && !prevDesktopState) {
    manualHidden = false;
  } else if (!onDesktop && prevDesktopState && visible) {
    armed = true;
  }
  prevDesktopState = onDesktop;

  const fullscreen = onDesktop ? false : isForegroundFullscreen();

  // 1) 顶部全能灵动岛：桌面时强制常驻且防 Win+D 压底；应用内按全屏避让 + 层级控制 + 空白区鼠标穿透
  if (alive(topbarWin)) {
    const dTop = screen.getPrimaryDisplay();
    const tb = topbarWin.getBounds();
    const lx = p.x - tb.x;
    const ly = p.y - tb.y;
    const overPill = topbarWin.isVisible() && topbarRects.some((r) => lx >= r.x && lx <= r.x + r.width && ly >= r.y && ly <= r.y + r.height);
    const inTopCenterHot = !fullscreen && p.y <= dTop.bounds.y + 5 && Math.abs(p.x - (dTop.bounds.x + dTop.bounds.width / 2)) <= 240;

    if (!config.topbarEnabled || fullscreen) {
      topbarPeek = false;
      if (topbarWin.isVisible()) topbarWin.hide();
    } else {
      const layer = config.topbarLayer || 'always';
      const excluded = isFgAppExcluded();
      const needsPeekMode = !onDesktop && (layer !== 'always' || excluded);

      if (needsPeekMode) {
        if (inTopCenterHot || (topbarPeek && (overPill || menuOpen))) {
          topbarPeek = true;
          topbarPeekLeaveAt = 0;
        } else if (topbarPeek) {
          if (!topbarPeekLeaveAt) topbarPeekLeaveAt = Date.now();
          if (Date.now() - topbarPeekLeaveAt >= 320) {
            topbarPeek = false;
            topbarPeekLeaveAt = 0;
          }
        }
      } else {
        topbarPeek = false;
        topbarPeekLeaveAt = 0;
      }

      if (layer === 'desktop' && !onDesktop && !topbarPeek && !menuOpen) {
        if (topbarWin.isVisible()) topbarWin.hide();
        setTopbarInteractive(false);
      } else {
        if (topbarWin.isMinimized()) topbarWin.restore();
        if (!topbarWin.isVisible()) topbarWin.showInactive();
        const shouldTop = topbarPeek || menuOpen || onDesktop || (layer === 'always' && !excluded);
        setTopbarOnTop(shouldTop);
        if (onDesktop) {
          win32.ensureWindowAboveDesktop(topbarWin.getNativeWindowHandle(), deskState.desktopHwnd);
        }
        setTopbarInteractive(Boolean(menuOpen || (shouldTop && overPill) || (onDesktop && overPill)));
      }
    }
  }

  // 2) 底部 Dock 常驻逻辑：
  //    - 在桌面时：始终常驻显示（不受 dockAlwaysVisible 开关影响，并防 Win+D 被桌面遮住）；
  //    - 在应用窗口内：按 dockAlwaysVisible（智能常驻/抽屉模式）与窗口遮挡判断自动显隐。
  const d = screen.getPrimaryDisplay();
  const scrW = Math.round(d.bounds.width * d.scaleFactor);
  const scrH = Math.round(d.bounds.height * d.scaleFactor);
  const dockZonePx = Math.round((PANEL_H + BOTTOM_GAP + 14) * d.scaleFactor);
  const shouldAutoHideForWindow =
    !onDesktop &&
    config.dockAlwaysVisible &&
    (fullscreen || win32.isForegroundOverlappingBottom(scrW, scrH, dockZonePx, process.pid));
  if (prevOverlapState && !shouldAutoHideForWindow) manualHidden = false;
  prevOverlapState = shouldAutoHideForWindow;

  const shouldAlwaysShowDock = onDesktop || (config.dockAlwaysVisible && !shouldAutoHideForWindow && !fullscreen);

  if (!visible) {
    if (alive(handleWin)) {
      if ((fullscreen || onDesktop) && handleWin.isVisible()) handleWin.hide();
      else if (!fullscreen && !onDesktop && !handleWin.isVisible()) handleWin.showInactive();
    }
    // 在桌面或智能常驻无遮挡时自动常驻滑出底栏
    if (shouldAlwaysShowDock && !manualHidden && Date.now() > suppressUntil) {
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
      if (Date.now() - dwellStart >= config.dwellMs && Date.now() > suppressUntil) {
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
    }
    const inside = inRect(p, panelWin.getBounds(), 28) || inRect(p, hotZone());
    if (inside) armed = true;

    // 在桌面或智能常驻无遮挡时保持常驻；离开桌面、窗口遮挡或抽屉模式离场后自动收起
    if (shouldAlwaysShowDock || inside || menuOpen) {
      leaveStart = 0;
    } else if (armed || (config.dockAlwaysVisible && shouldAutoHideForWindow)) {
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
    title: 'Glass Dock',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  panelWin.loadFile(path.join(__dirname, 'renderer', 'panel.html'));
  // 页面加载完成前发出的 state / visible 会丢失（冷启动时窗口先 show 后加载），这里补发一次
  panelWin.webContents.on('did-finish-load', () => {
    if (!panelWin || panelWin.isDestroyed()) return;
    panelWin.webContents.send('state', state);
    panelWin.webContents.send('windows', windowsPayload);
    if (visible) {
      panelWin.webContents.send('visible', true);
      panelWin.webContents.send('backdrop', backdropLight);
      if (backdropImg) panelWin.webContents.send('backdrop-image', backdropImg);
    }
  });
  panelWin.on('blur', () => {
    if (config.dockAlwaysVisible || isOnDesktopNow) return;
    if (!menuOpen && armed) setTimeout(() => { if (visible && !menuOpen && !isOnDesktopNow && alive(panelWin) && !inRect(screen.getCursorScreenPoint(), panelWin.getBounds(), 4)) hidePanel(); }, 120);
  });
  panelWin.on('closed', () => { panelWin = null; });

  const wa = dockArea();
  const handleLift = win32.isNativeTaskbarHidden() ? 4 : BOTTOM_LIFT;
  handleWin = new BrowserWindow({
    x: Math.round(wa.x + (wa.width - HANDLE_W) / 2),
    y: wa.y + wa.height - HANDLE_H - handleLift,
    width: HANDLE_W,
    height: HANDLE_H,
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
    if (!visible) handleWin.showInactive();
  });
  handleWin.on('closed', () => { handleWin = null; });

  // 创建顶部三段式液态玻璃胶囊状态栏
  const d = screen.getPrimaryDisplay();
  topbarWin = new BrowserWindow({
    x: d.bounds.x,
    y: d.bounds.y,
    width: d.bounds.width,
    height: TOPBAR_H,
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
    topbarWin.webContents.send('topbar-status', topbarStatus);
    if (config.topbarEnabled && !IS_SELFTEST && !isForegroundFullscreen()) {
      topbarWin.showInactive();
      topbarWin.setAlwaysOnTop(true, 'pop-up-menu');
      syncWorkArea();
      setTimeout(captureTopbarBackdrop, 120);
    }
  });
  topbarWin.on('closed', () => { topbarWin = null; });

  // 创建自绘液态玻璃托盘浮窗（点顶栏 ⌃ 时在灵动岛下方弹出，完全不触发原生任务栏）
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
    if (!trayMenuOpen && trayVisible) setTimeout(() => { if (!trayMenuOpen && trayVisible) hideTrayPopup(); }, 100);
  });
  trayWin.on('closed', () => { trayWin = null; });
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
      { windowsHide: true, timeout: 6500, maxBuffer: 1024 * 1024 },
      async (err, stdout) => {
        if (err || !stdout) return resolve(trayItems);
        try {
          const parsed = JSON.parse(stdout.trim());
          const list = Array.isArray(parsed) ? parsed : [parsed];
          const enriched = await Promise.all(
            list.map(async (it) => {
              const name = TRAY_FRIENDLY_NAMES[it.base] || (it.tip ? it.tip.slice(0, 10) : it.base);
              let icon = '';
              const sidecarByName = path.join(iconDir, name + '.png');
              const sidecarByBase = path.join(iconDir, it.base + '.png');
              const chosen = [sidecarByName, sidecarByBase, it.iconFile].find((p) => p && fs.existsSync(p));
              if (chosen) {
                const img = nativeImage.createFromPath(chosen);
                if (!img.isEmpty()) icon = img.resize({ width: 64, height: 64, quality: 'best' }).toDataURL();
              }
              if (!icon) icon = await iconForExe(it.path, name);
              return { ...it, name, icon };
            })
          );
          trayItems = enriched;
          resolve(enriched);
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
  const d = screen.getPrimaryDisplay();
  const cols = 6;
  const rows = Math.max(1, Math.min(4, Math.ceil(Math.max(count, 1) / cols)));
  const cardW = 382;
  const cardH = 58 + rows * 52;
  return {
    x: Math.round(d.bounds.x + (d.bounds.width - cardW) / 2) - TRAY_PAD,
    y: d.bounds.y + 48 - TRAY_PAD,
    width: cardW + TRAY_PAD * 2,
    height: cardH + TRAY_PAD * 2,
  };
}

// 仅在浮窗已显示时原位更新列表，绝不重复抓后景（避免把自己截进背景造成越退越白/叠层）
async function refreshTrayPopupItems() {
  if (!alive(trayWin) || !trayVisible) return;
  const prevSig = trayItems.map((x) => x.base).join(',');
  const items = await scanTrayAppsAsync();
  if (!alive(trayWin) || !trayVisible) return;
  const nextSig = items.map((x) => x.base).join(',');
  if (nextSig !== prevSig) {
    const b = trayPopupBounds(items.length);
    trayWin.setBounds(b);
    trayWin.webContents.send('tray-items', items);
  }
}

async function showTrayPopup() {
  if (!alive(trayWin)) return;
  if (trayVisible && trayWin.isVisible()) {
    return refreshTrayPopupItems();
  }
  // 0 延迟秒开：若后台预热缓存已有数据，立即弹出浮窗，再异步无感核对最新变化
  const items = trayItems.length ? trayItems : await scanTrayAppsAsync();
  const b = trayPopupBounds(items.length);
  trayWin.setBounds(b);
  // 确保窗口隐藏状态下抓取正后方真实画面
  const snap = !nativeTheme.prefersReducedTransparency ? captureBackdropUnder(b) : null;
  if (snap) {
    trayBackdropImg = snap.url;
    trayLight = trayLight ? snap.lum >= 0.42 : snap.lum > 0.50;
    trayWin.webContents.send('tray-backdrop-image', trayBackdropImg);
    trayWin.webContents.send('tray-backdrop', trayLight);
  } else {
    trayWin.webContents.send('tray-backdrop-image', '');
    trayWin.webContents.send('tray-backdrop', topbarLight);
  }
  trayWin.webContents.send('tray-items', items);
  trayVisible = true;
  topbarStatus.trayVisible = true;
  if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
  trayWin.show();
  trayWin.setAlwaysOnTop(true, 'pop-up-menu');
  trayWin.webContents.send('tray-visible', true);

  // 弹出后在后台静默刷新一次，确保刚启停的软件即时同步
  refreshTrayPopupItems();
}

function hideTrayPopup() {
  if (!alive(trayWin) || !trayVisible) return;
  trayVisible = false;
  trayLastHiddenAt = Date.now();
  topbarStatus.trayVisible = false;
  if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
  trayWin.webContents.send('tray-visible', false);
  setTimeout(() => {
    if (!trayVisible && alive(trayWin)) trayWin.hide();
  }, 150);
}

function toggleTrayPopup() {
  if (trayVisible) {
    hideTrayPopup();
  } else if (Date.now() - trayLastHiddenAt > 240) {
    showTrayPopup();
  }
}

// 按权限安全启动/唤起应用：
// - 若 Glass Dock 以高权限（任务计划）运行，启动新应用或唤起普通权限后台应用时通过桌面 explorer.exe 代理启动，
//   保证微信等日常软件以普通用户权限运行（不破坏拖拽、不与非管理员实例发生 UIPI 冲突）；
// - 若目标后台进程本身已在高权限运行，则直接同权限唤起，确保单实例 IPC 正常通信。
function openPathSafe(targetPath, matchPid = 0, onErr = null) {
  if (!targetPath) return;
  const selfElevated = win32.isProcessElevated(process.pid) === true;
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
  const d = screen.getPrimaryDisplay();
  return { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: TOPBAR_H };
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
  const d = screen.getPrimaryDisplay();
  return [d.id, d.bounds.x, d.bounds.y, d.bounds.width, d.bounds.height, d.scaleFactor, win32.isNativeTaskbarHidden() ? 1 : 0].join('|');
}
function boundsDiffer(win, want) {
  const b = win.getBounds();
  return Math.abs(b.x - want.x) > 1 || Math.abs(b.y - want.y) > 1 || Math.abs(b.width - want.width) > 1 || Math.abs(b.height - want.height) > 1;
}
function checkLayoutDrift() {
  if (!alive(panelWin)) return;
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
      captureTopbarBackdrop();
      refreshDockBackdrop();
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
  menuOpen = true;
  const opts = {
    window: alive(targetWin) ? targetWin : panelWin,
    callback: () => setTimeout(() => (menuOpen = false), 150),
  };
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    opts.x = Math.round(pos.x);
    opts.y = Math.round(pos.y);
  }
  Menu.buildFromTemplate(template).popup(opts);
}

function bgMenu() {
  const curKey = fgAppKey();
  const curName = lastFgApp && lastFgApp.name ? lastFgApp.name : '';
  const excludedList = Array.isArray(config.topbarExcludedApps) ? config.topbarExcludedApps : [];
  const curExcluded = curKey ? excludedList.includes(curKey) : false;
  const curLayer = config.topbarLayer || 'always';

  const layerSubmenu = [
    {
      label: '始终置顶（覆盖普通窗口）',
      type: 'radio',
      checked: curLayer === 'always',
      click: () => {
        config.topbarLayer = 'always';
        saveConfig();
        applyTopbarLayerNow();
      },
    },
    {
      label: '不置顶（退到窗口后方，碰顶边浮出）',
      type: 'radio',
      checked: curLayer === 'normal',
      click: () => {
        config.topbarLayer = 'normal';
        saveConfig();
        applyTopbarLayerNow();
      },
    },
    {
      label: '仅在桌面显示（应用前台隐藏，碰顶边浮出）',
      type: 'radio',
      checked: curLayer === 'desktop',
      click: () => {
        config.topbarLayer = 'desktop';
        saveConfig();
        applyTopbarLayerNow();
      },
    },
    ...(curKey
      ? [
          { type: 'separator' },
          {
            label: `在「${curName}」中不置顶`,
            type: 'checkbox',
            checked: curExcluded,
            click: (m) => {
              const next = new Set(Array.isArray(config.topbarExcludedApps) ? config.topbarExcludedApps : []);
              if (m.checked) next.add(curKey);
              else next.delete(curKey);
              config.topbarExcludedApps = Array.from(next);
              saveConfig();
              applyTopbarLayerNow();
            },
          },
        ]
      : []),
    ...(excludedList.length
      ? [
          { type: 'separator' },
          ...excludedList.map((appId) => ({
            label: `移除不置顶：${appId}`,
            click: () => {
              config.topbarExcludedApps = (config.topbarExcludedApps || []).filter((x) => x !== appId);
              saveConfig();
              applyTopbarLayerNow();
            },
          })),
        ]
      : []),
  ];

  return [
    {
      label: '打开后台托盘浮窗（微信/代理等）',
      click: () => toggleTrayPopup(),
    },
    { type: 'separator' },
    {
      label: '隐藏 Windows 原生任务栏',
      type: 'checkbox',
      checked: win32.isNativeTaskbarHidden(),
      click: (m) => applyNativeTaskbarSetting(m.checked),
    },
    {
      label: '底部 Dock 智能常驻（窗口遮挡自动隐藏）',
      type: 'checkbox',
      checked: Boolean(config.dockAlwaysVisible),
      click: (m) => {
        config.dockAlwaysVisible = m.checked;
        saveConfig();
        if (m.checked && !visible) showPanel(false);
      },
    },
    {
      label: '显示顶部全能灵动岛',
      type: 'checkbox',
      checked: Boolean(config.topbarEnabled),
      click: (m) => {
        config.topbarEnabled = m.checked;
        saveConfig();
        syncWorkArea();
        applyTopbarLayerNow();
        if (m.checked) setTimeout(captureTopbarBackdrop, 100);
      },
    },
    {
      label: '顶栏显示层级',
      submenu: layerSubmenu,
    },
    {
      label: '顶部预留工作区（窗口下移 46px）',
      type: 'checkbox',
      checked: Boolean(config.reserveTopWorkArea),
      click: (m) => {
        config.reserveTopWorkArea = m.checked;
        saveConfig();
        syncWorkArea();
      },
    },
    { type: 'separator' },
    { label: '在桌面新建文件夹', click: newFolderOnDesktop },
    { label: '打开桌面文件夹', click: () => shell.openPath(USER_DESKTOP) },
    { type: 'separator' },
    { label: '开机自动启动', type: 'checkbox', checked: getAutostart(), click: (m) => setAutostart(m.checked) },
    { label: '开机自动启动（管理员权限，免 UAC 弹窗）', click: () => setupElevatedAutostart() },
    { label: '显示公共桌面的图标', type: 'checkbox', checked: config.includePublicDesktop, click: (m) => { config.includePublicDesktop = m.checked; saveConfig(); refresh(); } },
    { type: 'separator' },
    { label: `检查更新…（当前 v${app.getVersion()}）`, click: () => updates.check(true) },
    { label: '自动检查更新', type: 'checkbox', checked: Boolean(config.checkUpdates),
      click: m => { config.checkUpdates = m.checked; saveConfig(); } },
    { type: 'separator' },
    { label: '退出 Glass Dock（恢复原生任务栏）', click: () => app.quit() },
  ];
}

function buildWindowGroupMenuItems(winList, fallbackId) {
  const list = Array.isArray(winList) && winList.length ? winList : (fallbackId ? [{ id: fallbackId, title: '当前窗口', active: false }] : []);
  if (list.length > 1) {
    return [
      ...list.map((w) => ({
        label: `${w.active ? '● ' : '   '}${String(w.title || '窗口').slice(0, 32)}`,
        click: () => win32.focusOrToggleWindow(w.id, true),
      })),
      { type: 'separator' },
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
    popup([
      ...winItems,
      { type: 'separator' },
      ...(hasExe
        ? [
            {
              label: '固定到常用',
              click: () => {
                const fileName = path.basename(info.exePath);
                if (!config.pins.some((p) => p.path.toLowerCase() === info.exePath.toLowerCase())) {
                  config.pins.push({ name: info.name || path.basename(info.exePath, '.exe'), fileName, path: info.exePath, kind: 'app' });
                  saveConfig();
                  pinExeKeyCache.clear();
                  refresh();
                }
              },
            },
            { label: '打开所在位置', click: () => shell.showItemInFolder(info.exePath) },
            { type: 'separator' },
          ]
        : []),
      ...bgMenu(),
    ], info);
  } else if (info.type === 'pin') {
    const i = info.index;
    const p = config.pins[i];
    if (!p) return;
    const runningInfo = windowsPayload.pinsRunning && windowsPayload.pinsRunning[i];
    const runActions = runningInfo
      ? [
          ...buildWindowGroupMenuItems(runningInfo.windows, runningInfo.id),
          { type: 'separator' },
          { label: '打开新窗口 / 启动', click: () => { openPathSafe(p.path); hidePanelAfterAction(); } },
        ]
      : [{ label: '打开', click: () => { openOrWakePath(p.path); hidePanelAfterAction(); } }];
    popup([
      ...runActions,
      { label: '打开所在位置', click: () => revealTarget(p.path) },
      { type: 'separator' },
      { label: '向左移', enabled: i > 0, click: () => { config.pins.splice(i - 1, 0, config.pins.splice(i, 1)[0]); saveConfig(); pinExeKeyCache.clear(); refresh(); } },
      { label: '向右移', enabled: i < config.pins.length - 1, click: () => { config.pins.splice(i + 1, 0, config.pins.splice(i, 1)[0]); saveConfig(); pinExeKeyCache.clear(); refresh(); } },
      { label: '取消固定', click: () => { unpinItem(i); pinExeKeyCache.clear(); refresh(); } },
      { type: 'separator' },
      ...bgMenu(),
    ], info);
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
          const r = await dialog.showMessageBox(panelWin, { type: 'question', buttons: ['移到回收站', '取消'], defaultId: 1, cancelId: 1, title: 'Glass Dock', message: `把「${item.name}」移到回收站？`, detail: '可以在回收站里还原。' });
          menuOpen = false;
          if (r.response === 0) await shell.trashItem(item.path).catch((err) => dialog.showErrorBox('删除失败', err.message));
        },
      },
      { type: 'separator' },
      ...bgMenu(),
    ], info);
  } else {
    popup(bgMenu(), info);
  }
});

ipcMain.handle('get-state', () => state);
ipcMain.handle('get-windows', () => windowsPayload);
ipcMain.on('reduced-motion', (_e, v) => { reducedMotion = Boolean(v); });
ipcMain.on('open', (_e, p) => {
  openOrWakePath(p, (err) => dialog.showErrorBox('无法打开', err));
  hidePanelAfterAction();
});
ipcMain.on('focus-window', (_e, id) => {
  const w = runningWindows.find((x) => x.id === id);
  const wKey = w ? normalizeExeKey(w.exePath) : '';
  // 微信最小化时优先走原生托盘回调唤醒，确保 Qt 内部状态机完整恢复不出现伪卡死
  if (w && w.minimized && (wKey === 'weixin' || wKey === 'wechat') && win32.wakeWeChatFromTray(w.pid)) {
    setTimeout(pollShellState, 220);
  } else {
    win32.focusOrToggleWindow(id);
    setTimeout(pollShellState, 160);
  }
  hidePanelAfterAction();
});
ipcMain.on('focus-window-group', (_e, ids) => {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) return;
  if (list.length === 1) {
    win32.focusOrToggleWindow(list[0]);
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

// 顶部三段式胶囊栏 IPC
ipcMain.handle('topbar-get-status', () => topbarStatus);
ipcMain.on('topbar-rects', (_e, rects) => {
  if (Array.isArray(rects)) topbarRects = rects;
});
ipcMain.on('topbar-context', (_e, pos) => {
  popup(bgMenu(), pos, topbarWin);
});
ipcMain.on('topbar-action', (_e, name) => {
  if (name === 'toggleDock') {
    if (visible) {
      manualHidden = true;
      hidePanel();
    } else {
      manualHidden = false;
      showPanel(true);
    }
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
  if (name === 'mediaPlayPause') {
    // 立即乐观切换图标状态，给用户 0 延迟反馈，随后与真实媒体状态同步
    mediaState.playing = !mediaState.playing;
    mediaGraceUntil = Date.now() + 1200;
    topbarStatus.media = { ...topbarStatus.media, playing: mediaState.playing };
    if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
    win32.actions.mediaPlayPause();
    return;
  }
  if (name === 'mediaNext' || name === 'mediaPrev') {
    mediaState.playing = true;
    mediaGraceUntil = Date.now() + 1000;
    topbarStatus.media = { ...topbarStatus.media, playing: true };
    if (alive(topbarWin)) topbarWin.webContents.send('topbar-status', topbarStatus);
    win32.actions[name]();
    return;
  }
  if (win32.actions[name]) {
    win32.actions[name]();
  }
});

// 自绘液态玻璃托盘浮窗 IPC
ipcMain.handle('tray-get-items', () => trayItems);
ipcMain.on('tray-hide', hideTrayPopup);
ipcMain.on('tray-activate', (_e, it) => activateTrayApp(it));
ipcMain.on('tray-action', (_e, name) => {
  hideTrayPopup();
  if (name === 'openBluetooth') {
    shell.openExternal('ms-settings:bluetooth').catch(() => {});
  }
});
// 托盘浮窗里某个应用的右键菜单：统一用我们自绘的菜单（打开 / 应用功能命令 / 位置 / 强制退出）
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
      label: `强制退出「${it.name}」进程`,
      click: () => {
        const done = () => setTimeout(() => refreshTrayPopupItems(), 420);
        const safeExe = String(it.exeName || '').replace(/[^a-zA-Z0-9._ -]/g, '');
        execFile('taskkill.exe', ['/F', '/IM', safeExe, '/T'], { windowsHide: true }, (err) => {
          if (!err) return done();
          // 普通权限被拒（如雷神加速器等管理员进程）：自动走 Windows 标准 UAC 提权直接强杀
          trayMenuOpen = true;
          const psCmd = `Start-Process taskkill.exe -ArgumentList '/F','/IM','${safeExe}','/T' -Verb RunAs -WindowStyle Hidden -Wait`;
          execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], { windowsHide: true }, () => {
            trayMenuOpen = false;
            done();
          });
        });
      },
    },
  ]);
  menu.popup({
    window: trayWin,
    x: info.x,
    y: info.y,
    callback: () => setTimeout(() => { trayMenuOpen = false; }, 160),
  });
}

ipcMain.on('tray-context', (_e, info) => {
  const it = info && info.item;
  if (!it || !alive(trayWin)) return;
  // 右键一律弹出我们自己的菜单（行为可预期，也不再提供「跳去系统托盘点原版菜单」的入口）
  buildTrayContextMenu(it, info);
});

// ---------- 启动 ----------
app.whenReady().then(async () => {
  log('ready');
  initDefaultPins();
  log('pins', config.pins.length);
  if (!IS_SELFTEST && config.hideNativeTaskbar) {
    win32.setNativeTaskbarHidden(true);
    topbarStatus.nativeTaskbarHidden = true;
  }
  createWindows();
  log('windows');
  if (!IS_SELFTEST) {
    syncWorkArea();
    setTimeout(syncWorkArea, 450);
  }
  await refresh();
  await pollShellState();
  log('refreshed', state.pins.length, state.desk.length, runningWindows.length);
  watchDesktops();
  pollTimer = setInterval(pollCursor, 50);
  shellTimer = setInterval(pollShellState, 800);
  topbarBgTimer = setInterval(captureTopbarBackdrop, 1500);
  layoutWatchTimer = setInterval(checkLayoutDrift, 700);
  startMediaWatcher();
  // 启动后立即预热后台托盘缓存，之后每 15 秒静默更新，确保点 ⌃ 零延迟秒开
  if (!IS_SELFTEST) {
    updates.start();
    setTimeout(() => scanTrayAppsAsync(), 400);
    trayWarmTimer = setInterval(() => { if (!trayVisible) scanTrayAppsAsync(); }, 15000);
    // 新装电脑的 icons 目录是空的，后台先把固定图标提取成侧车，避免显示成默认图标
    setTimeout(() => { warmPinIcons().catch(() => {}); }, 1500);
  }
  screen.on('display-metrics-changed', relayoutHandle);
  screen.on('display-added', relayoutHandle);
  screen.on('display-removed', relayoutHandle);
  try {
    globalShortcut.register(config.shortcut, () => {
      if (visible) {
        manualHidden = true;
        hidePanel();
      } else {
        manualHidden = false;
        showPanel(true);
      }
    });
  } catch {}
  if (!IS_SELFTEST && (process.argv.includes('--show') || config.dockAlwaysVisible)) {
    setTimeout(() => showPanel(false), 450);
  }
  if (process.argv.includes('--selftest-tray')) selfTestTray();
  else if (process.argv.includes('--selftest-topbar')) selfTestTopbar();
  else if (process.argv.includes('--selftest')) selfTest();
});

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
  if (IS_SELFTEST) return;
  win32.removeTopAppBar();
  if (win32.isNativeTaskbarHidden()) {
    win32.setNativeTaskbarHidden(false);
  }
}

app.on('second-instance', () => showPanel(true));
app.on('before-quit', () => {
  updates.stop();
  clearInterval(pollTimer);
  clearInterval(shellTimer);
  clearInterval(topbarBgTimer);
  clearInterval(layoutWatchTimer);
  clearInterval(trayWarmTimer);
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
