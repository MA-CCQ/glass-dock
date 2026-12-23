// 原生 Win32 桌面壳辅助模块（通过 koffi 零依赖直调 Windows API）
// 职责：运行中窗口枚举与切换、前台应用识别、输入法中/英、电量、CPU/内存、媒体与系统快捷键、原生任务栏安全显隐
const os = require('os');
const path = require('path');

let koffi = null;
let api = null;
const hwndMap = new Map(); // id(string) -> opaque koffi handle
const seenOrder = new Map(); // id(string) -> orderIndex（保持任务栏图标位置稳定，不随切换跳动）
let orderSeq = 0;
let nativeTaskbarHidden = false;
let savedTaskbarState = null; // 原生任务栏原始状态（0=常驻, 1=自动隐藏），退出时无损恢复
let topAppBarHwnd = 0n; // 已注册为系统顶部 AppBar 的窗口句柄
let rehideTimer = null;
let trayWatchTimer = null;

const FRIENDLY_APP_NAMES = {
  explorer: '资源管理器',
  code: 'VS Code',
  msedge: 'Edge',
  chrome: 'Chrome',
  firefox: 'Firefox',
  wechat: '微信',
  weixin: '微信',
  qq: 'QQ',
  feishu: '飞书',
  lark: '飞书',
  wemeetapp: '腾讯会议',
  windowsterminal: '终端',
  powershell: 'PowerShell',
  pwsh: 'PowerShell',
  cmd: '命令提示符',
  notepad: '记事本',
  steam: 'Steam',
  steamwebhelper: 'Steam',
  'battle.net': '暴雪战网',
  bilibili: '哔哩哔哩',
  douyin: '抖音',
  flclash: 'FlClash',
  antigravity: 'Antigravity',
  cloudmusic: '网易云音乐',
  qqmusic: 'QQ音乐',
  spotify: 'Spotify',
  potplayer64: 'PotPlayer',
  potplayermini64: 'PotPlayer',
  winword: 'Word',
  excel: 'Excel',
  powerpnt: 'PowerPoint',
  wps: 'WPS',
  baidunetdisk: '百度网盘',
  systemsettings: '设置',
  taskmgr: '任务管理器',
};

const IGNORE_CLASSES = new Set([
  'Progman',
  'WorkerW',
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'Windows.UI.Core.CoreWindow',
  'DummyDWMListenerWindow',
  'EdgeUiInputTopWndClass',
  'Xaml_WindowedPopupClass',
  'MultitaskingViewFrame',
  'ForegroundStaging',
]);

function init() {
  if (api) return api;
  koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const imm32 = koffi.load('imm32.dll');
  const shell32 = koffi.load('shell32.dll');
  const advapi32 = koffi.load('advapi32.dll');
  const gdi32 = koffi.load('gdi32.dll');

  const RECT = koffi.struct('WIN_RECT', {
    left: 'int32',
    top: 'int32',
    right: 'int32',
    bottom: 'int32',
  });

  const APPBARDATA = koffi.struct('GLASS_APPBARDATA', {
    cbSize: 'uint32',
    hWnd: 'uintptr',
    uCallbackMessage: 'uint32',
    uEdge: 'uint32',
    rc: RECT,
    lParam: 'intptr',
  });

  const SYSTEM_POWER_STATUS = koffi.struct('SYSTEM_POWER_STATUS', {
    ACLineStatus: 'uint8',
    BatteryFlag: 'uint8',
    BatteryLifePercent: 'uint8',
    SystemStatusFlag: 'uint8',
    BatteryLifeTime: 'uint32',
    BatteryFullLifeTime: 'uint32',
  });

  api = {
    RECT,
    SYSTEM_POWER_STATUS,
    GetTopWindow: user32.func('__stdcall', 'GetTopWindow', 'void *', ['void *']),
    IsWindow: user32.func('__stdcall', 'IsWindow', 'int', ['void *']),
    IsWindowVisible: user32.func('__stdcall', 'IsWindowVisible', 'int', ['void *']),
    IsIconic: user32.func('__stdcall', 'IsIconic', 'int', ['void *']),
    IsZoomed: user32.func('__stdcall', 'IsZoomed', 'int', ['void *']),
    GetWindowLongW: user32.func('__stdcall', 'GetWindowLongW', 'int32', ['void *', 'int']),
    GetWindow: user32.func('__stdcall', 'GetWindow', 'void *', ['void *', 'uint32']),
    GetAncestor: user32.func('__stdcall', 'GetAncestor', 'void *', ['void *', 'uint32']),
    GetAsyncKeyState: user32.func('__stdcall', 'GetAsyncKeyState', 'int16', ['int']),
    GetWindowTextLengthW: user32.func('__stdcall', 'GetWindowTextLengthW', 'int', ['void *']),
    GetWindowTextW: user32.func('__stdcall', 'GetWindowTextW', 'int', ['void *', 'void *', 'int']),
    GetClassNameW: user32.func('__stdcall', 'GetClassNameW', 'int', ['void *', 'void *', 'int']),
    GetWindowRect: user32.func('__stdcall', 'GetWindowRect', 'int', ['void *', koffi.out(koffi.pointer(RECT))]),
    GetForegroundWindow: user32.func('__stdcall', 'GetForegroundWindow', 'void *', []),
    GetWindowThreadProcessId: user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['void *', koffi.out(koffi.pointer('uint32'))]),
    ShowWindow: user32.func('__stdcall', 'ShowWindow', 'int', ['void *', 'int']),
    ShowWindowAsync: user32.func('__stdcall', 'ShowWindowAsync', 'int', ['void *', 'int']),
    SetWindowPos: user32.func('__stdcall', 'SetWindowPos', 'int', ['uintptr', 'intptr', 'int', 'int', 'int', 'int', 'uint32']),
    SetForegroundWindow: user32.func('__stdcall', 'SetForegroundWindow', 'int', ['void *']),
    BringWindowToTop: user32.func('__stdcall', 'BringWindowToTop', 'int', ['void *']),
    AllowSetForegroundWindow: user32.func('__stdcall', 'AllowSetForegroundWindow', 'int', ['uint32']),
    PostMessageW: user32.func('__stdcall', 'PostMessageW', 'int', ['void *', 'uint32', 'uintptr', 'intptr']),
    SendMessageTimeoutW: user32.func('__stdcall', 'SendMessageTimeoutW', 'intptr', ['void *', 'uint32', 'uintptr', 'intptr', 'uint32', 'uint32', koffi.out(koffi.pointer('uintptr'))]),
    FindWindowW: user32.func('__stdcall', 'FindWindowW', 'void *', ['str16', 'str16']),
    FindWindowExW: user32.func('__stdcall', 'FindWindowExW', 'void *', ['void *', 'void *', 'str16', 'str16']),
    GetKeyboardLayout: user32.func('__stdcall', 'GetKeyboardLayout', 'void *', ['uint32']),
    keybd_event: user32.func('__stdcall', 'keybd_event', 'void', ['uint8', 'uint8', 'uint32', 'uintptr']),
    SystemParametersInfoW: user32.func('__stdcall', 'SystemParametersInfoW', 'int', ['uint32', 'uint32', koffi.inout(koffi.pointer(RECT)), 'uint32']),
    GetSystemMetrics: user32.func('__stdcall', 'GetSystemMetrics', 'int', ['int']),

    OpenProcess: kernel32.func('__stdcall', 'OpenProcess', 'void *', ['uint32', 'int', 'uint32']),
    K32EnumProcesses: kernel32.func('__stdcall', 'K32EnumProcesses', 'int', ['void *', 'uint32', koffi.out(koffi.pointer('uint32'))]),
    QueryFullProcessImageNameW: kernel32.func('__stdcall', 'QueryFullProcessImageNameW', 'int', ['void *', 'uint32', 'void *', koffi.inout(koffi.pointer('uint32'))]),
    CloseHandle: kernel32.func('__stdcall', 'CloseHandle', 'int', ['void *']),
    OpenProcessToken: advapi32.func('__stdcall', 'OpenProcessToken', 'int', ['void *', 'uint32', '_Out_ void **']),
    GetTokenInformation: advapi32.func('__stdcall', 'GetTokenInformation', 'int', ['void *', 'int', '_Out_ uint32 *', 'uint32', '_Out_ uint32 *']),
    GetSystemPowerStatus: kernel32.func('__stdcall', 'GetSystemPowerStatus', 'int', [koffi.out(koffi.pointer(SYSTEM_POWER_STATUS))]),

    DwmGetWindowAttribute: dwmapi.func('__stdcall', 'DwmGetWindowAttribute', 'int32', ['void *', 'uint32', koffi.out(koffi.pointer('uint32')), 'uint32']),
    ImmGetDefaultIMEWnd: imm32.func('__stdcall', 'ImmGetDefaultIMEWnd', 'void *', ['void *']),
    SHAppBarMessage: shell32.func('__stdcall', 'SHAppBarMessage', 'uintptr', ['uint32', koffi.inout(koffi.pointer(APPBARDATA))]),
    APPBARDATA_SIZE: koffi.sizeof(APPBARDATA),
    SetWindowDisplayAffinity: user32.func('__stdcall', 'SetWindowDisplayAffinity', 'int', ['uintptr', 'uint32']),
    GetWindowDisplayAffinity: user32.func('__stdcall', 'GetWindowDisplayAffinity', 'int', ['uintptr', koffi.out(koffi.pointer('uint32'))]),
    IsHungAppWindow: user32.func('__stdcall', 'IsHungAppWindow', 'int', ['void *']),
    PrintWindow: user32.func('__stdcall', 'PrintWindow', 'int', ['void *', 'void *', 'uint32']),
    GetDC: user32.func('__stdcall', 'GetDC', 'void *', ['void *']),
    ReleaseDC: user32.func('__stdcall', 'ReleaseDC', 'int', ['void *', 'void *']),
    CreateCompatibleDC: gdi32.func('__stdcall', 'CreateCompatibleDC', 'void *', ['void *']),
    DeleteDC: gdi32.func('__stdcall', 'DeleteDC', 'int', ['void *']),
    CreateCompatibleBitmap: gdi32.func('__stdcall', 'CreateCompatibleBitmap', 'void *', ['void *', 'int', 'int']),
    SelectObject: gdi32.func('__stdcall', 'SelectObject', 'void *', ['void *', 'void *']),
    DeleteObject: gdi32.func('__stdcall', 'DeleteObject', 'int', ['void *']),
    SetStretchBltMode: gdi32.func('__stdcall', 'SetStretchBltMode', 'int', ['void *', 'int']),
    StretchBlt: gdi32.func('__stdcall', 'StretchBlt', 'int', ['void *', 'int', 'int', 'int', 'int', 'void *', 'int', 'int', 'int', 'int', 'uint32']),
    GetDIBits: gdi32.func('__stdcall', 'GetDIBits', 'int', ['void *', 'void *', 'uint32', 'uint32', 'void *', 'void *', 'uint32']),
  };

  return api;
}

function addrKey(handle) {
  if (!handle) return '';
  try {
    return String(koffi.address(handle));
  } catch {
    return '';
  }
}

function readWindowText(hwnd) {
  const a = init();
  const len = a.GetWindowTextLengthW(hwnd);
  if (len <= 0 || len > 512) return '';
  const buf = Buffer.alloc((len + 2) * 2);
  const n = a.GetWindowTextW(hwnd, buf, len + 1);
  return n > 0 ? buf.toString('utf16le', 0, n * 2).trim() : '';
}

function readClassName(hwnd) {
  const a = init();
  const buf = Buffer.alloc(512);
  const n = a.GetClassNameW(hwnd, buf, 256);
  return n > 0 ? buf.toString('utf16le', 0, n * 2) : '';
}

const pidExeCache = new Map(); // pid -> { exePath, ts }
function getExePathByPid(pid) {
  if (!pid) return '';
  const cached = pidExeCache.get(pid);
  if (cached && Date.now() - cached.ts < 30000) return cached.exePath;
  const a = init();
  const hProc = a.OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
  if (!hProc) return '';
  try {
    const buf = Buffer.alloc(2048);
    const size = [1024];
    const ok = a.QueryFullProcessImageNameW(hProc, 0, buf, size);
    const exePath = ok && size[0] > 0 ? buf.toString('utf16le', 0, size[0] * 2) : '';
    if (!exePath) return '';
    pidExeCache.set(pid, { exePath, ts: Date.now() });
    if (pidExeCache.size > 200) {
      const firstKey = pidExeCache.keys().next().value;
      pidExeCache.delete(firstKey);
    }
    return exePath;
  } finally {
    a.CloseHandle(hProc);
  }
}

// 只取 PID，不逐个打开进程。缓冲区恰好填满时可能漏项，失败时不能当成进程已退出。
function runningPids() {
  try {
    const a = init();
    const bytes = [0];
    for (let size = 4096; size <= 65536; size *= 2) {
      const ids = new Uint32Array(size);
      if (!a.K32EnumProcesses(ids, ids.byteLength, bytes) || !bytes[0]) return null;
      if (bytes[0] < ids.byteLength) return new Set(ids.subarray(0, bytes[0] / 4));
    }
  } catch {}
  return null;
}

// 按 exe 名枚举所有进程 pid（一次 EnumProcesses 扫描 + 命中缓存）。
// 作用：微信等应用的主窗口可能属于「另一个」Weixin.exe 进程，而托盘扫描记录的是其中一个 pid，
// 只按 targetPid 匹配会漏掉真正的窗口；这里先把同名进程全收集起来再匹配窗口。
const pidBaseCache = new Map(); // base -> { pids, ts }
function enumPidsByBase(base, fresh = false) {
  const key = String(base || '').toLowerCase();
  if (!key) return [];
  const cached = pidBaseCache.get(key);
  if (!fresh && cached && Date.now() - cached.ts < 1200) return cached.pids;
  const pids = [];
  try {
    for (const pid of runningPids() || []) {
      if (!pid) continue;
      const exe = getExePathByPid(pid);
      if (exe && path.basename(exe, path.extname(exe)).toLowerCase() === key) pids.push(pid);
    }
  } catch {}
  pidBaseCache.set(key, { pids, ts: Date.now() });
  if (pidBaseCache.size > 128) pidBaseCache.delete(pidBaseCache.keys().next().value);
  return pids;
}

// 该 exe 名是否还有进程在跑（fresh=true 确保刚退出后立即点击能重新启动）
function isBaseRunning(base) {
  return enumPidsByBase(base, true).length > 0;
}

function isCloaked(hwnd) {
  const a = init();
  const out = [0];
  const hr = a.DwmGetWindowAttribute(hwnd, 14, out, 4); // DWMWA_CLOAKED
  return hr === 0 && out[0] !== 0;
}

function friendlyName(exePath, title) {
  const base = exePath ? path.basename(exePath, path.extname(exePath)) : '';
  const lower = base.toLowerCase();
  if (lower === 'applicationframehost' || !base) {
    return shortTitle(title) || '应用';
  }
  if (FRIENDLY_APP_NAMES[lower]) return FRIENDLY_APP_NAMES[lower];
  return base;
}

function shortTitle(title) {
  if (!title) return '';
  const parts = title.split(/\s[-—|·]\s/);
  return (parts[parts.length - 1] || title).trim().slice(0, 24);
}

// Keep only the first eligible title in Z order, before Dock sorting.
const MUSIC_PLAYER_EXE = /(?:^|[\\/])(?:cloudmusic|qqmusic|kugou|kuwo|sodamusic|spotify|applemusic)\.exe$/i;
const MUSIC_PLAYER_IGNORED_TITLE = /^(?:网易云音乐|QQ音乐|酷狗音乐|酷我音乐|汽水音乐|Spotify|Apple Music|桌面歌词|歌词|迷你播放器|设置|登录|搜索)$/i;
let lastPlayerWindowTitle = '';

// 枚举所有应显示在任务栏/Dock 的顶层窗口
function listRunningWindows(ownPid = process.pid) {
  const a = init();
  const fg = a.GetForegroundWindow();
  const fgId = addrKey(fg);

  const raw = [];
  let cur = a.GetTopWindow(null);
  let guard = 0;
  while (cur && guard < 1200) {
    raw.push(cur);
    cur = a.GetWindow(cur, 2); // GW_HWNDNEXT
    guard++;
  }

  const nextMap = new Map();
  const out = [];
  let playerTitle = '';
  let playerTitleFallback = '';

  for (const hwnd of raw) {
    if (!a.IsWindowVisible(hwnd)) continue;

    const exStyle = a.GetWindowLongW(hwnd, -20); // GWL_EXSTYLE
    const isTool = (exStyle & 0x00000080) !== 0; // WS_EX_TOOLWINDOW
    const isApp = (exStyle & 0x00040000) !== 0;  // WS_EX_APPWINDOW
    const isNoActivate = (exStyle & 0x08000000) !== 0;
    if (isTool && !isApp) continue;
    if (isNoActivate && !isApp) continue;

    const owner = a.GetWindow(hwnd, 4); // GW_OWNER
    if (owner && !isApp) continue;

    const cls = readClassName(hwnd);
    if (IGNORE_CLASSES.has(cls)) continue;
    if (isCloaked(hwnd)) continue;

    const title = readWindowText(hwnd);
    if (!title) continue;

    const pidOut = [0];
    a.GetWindowThreadProcessId(hwnd, pidOut);
    const pid = pidOut[0];
    if (!pid || pid === ownPid) continue;

    const minimized = Boolean(a.IsIconic(hwnd));
    if (!minimized) {
      const r = {};
      if (a.GetWindowRect(hwnd, r)) {
        if (r.right - r.left < 20 || r.bottom - r.top < 20) continue;
      }
    }

    const id = addrKey(hwnd);
    if (!id) continue;
    nextMap.set(id, hwnd);
    if (!seenOrder.has(id)) seenOrder.set(id, ++orderSeq);

    const exePath = getExePathByPid(pid);
    const appName = friendlyName(exePath, title);
    if (MUSIC_PLAYER_EXE.test(exePath) && !MUSIC_PLAYER_IGNORED_TITLE.test(title)) {
      if (!playerTitle && title.includes(' - ')) playerTitle = title;
      else if (!playerTitleFallback) playerTitleFallback = title;
    }
    out.push({
      id,
      pid,
      title,
      name: appName,
      exePath,
      active: id === fgId,
      minimized,
      _ord: seenOrder.get(id),
    });
  }

  lastPlayerWindowTitle = playerTitle || playerTitleFallback;
  hwndMap.clear();
  for (const [k, v] of nextMap) hwndMap.set(k, v);
  for (const k of Array.from(seenOrder.keys())) {
    if (!nextMap.has(k)) seenOrder.delete(k);
  }
  out.sort((x, y) => x._ord - y._ord);
  return out.map(({ _ord, ...rest }) => rest);
}

const DESKTOP_CLASSES = new Set([
  'Progman',
  'WorkerW',
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'SHELLDLL_DefView',
  'SysListView32',
]);

// 判断当前是否处于桌面状态（点击桌面、Win+D 显示桌面、或所有普通应用窗口均已最小化/关闭）
function getDesktopState(ownPid = process.pid) {
  try {
    const a = init();
    const fg = a.GetForegroundWindow();
    if (!fg) {
      return { onDesktop: true, isOwn: false, desktopHwnd: null };
    }
    const pidOut = [0];
    a.GetWindowThreadProcessId(fg, pidOut);
    if (pidOut[0] === ownPid) {
      return { onDesktop: null, isOwn: true, desktopHwnd: null };
    }
    const cls = readClassName(fg);
    if (DESKTOP_CLASSES.has(cls)) {
      return { onDesktop: true, isOwn: false, desktopHwnd: fg };
    }
    // 前台不是桌面类时，检查是否实际上已没有任何可见且未最小化的普通应用窗口
    let cur = a.GetTopWindow(null);
    let guard = 0;
    while (cur && guard < 1200) {
      if (a.IsWindowVisible(cur) && !a.IsIconic(cur)) {
        const p2 = [0];
        a.GetWindowThreadProcessId(cur, p2);
        if (p2[0] && p2[0] !== ownPid) {
          const ex = a.GetWindowLongW(cur, -20);
          const isTool = (ex & 0x00000080) !== 0;
          const isApp = (ex & 0x00040000) !== 0;
          const isNoAct = (ex & 0x08000000) !== 0;
          const owner = a.GetWindow(cur, 4);
          const c2 = readClassName(cur);
          if (
            (!isTool || isApp) &&
            (!isNoAct || isApp) &&
            (!owner || isApp) &&
            !IGNORE_CLASSES.has(c2) &&
            !DESKTOP_CLASSES.has(c2) &&
            !/TrayIconMessageWindow/i.test(c2) &&
            !isCloaked(cur)
          ) {
            const title = readWindowText(cur);
            if (title) {
              const r = {};
              if (a.GetWindowRect(cur, r) && r.right - r.left >= 80 && r.bottom - r.top >= 60) {
                return { onDesktop: false, isOwn: false, desktopHwnd: null };
              }
            }
          }
        }
      }
      cur = a.GetWindow(cur, 2);
      guard++;
    }
    return { onDesktop: true, isOwn: false, desktopHwnd: null };
  } catch {
    return { onDesktop: false, isOwn: false, desktopHwnd: null };
  }
}

// 防止 Win+D 显示桌面时 WorkerW/Progman 压到置顶栏上方：仅当目标窗口真的落在桌面下方时重新置顶
function ensureWindowAboveDesktop(hwndBuffer, refHwnd = null) {
  try {
    if (!hwndBuffer || hwndBuffer.length < 4) return false;
    const a = init();
    const targetAddr = hwndBuffer.length >= 8 ? hwndBuffer.readBigUInt64LE(0) : BigInt(hwndBuffer.readUInt32LE(0));
    if (!targetAddr) return false;
    const refAddr = refHwnd ? BigInt(koffi.address(refHwnd)) : 0n;

    let cur = a.GetTopWindow(null);
    let guard = 0;
    let seenDesktop = false;
    let needRaise = false;
    while (cur && guard < 400) {
      const curAddr = BigInt(koffi.address(cur));
      if (curAddr === targetAddr) {
        needRaise = seenDesktop;
        break;
      }
      if (refAddr && curAddr === refAddr) {
        seenDesktop = true;
      } else if (!refAddr && a.IsWindowVisible(cur)) {
        const cls = readClassName(cur);
        if (cls === 'WorkerW' || cls === 'Progman') {
          seenDesktop = true;
        }
      }
      cur = a.GetWindow(cur, 2);
      guard++;
    }
    if (needRaise) {
      // HWND_TOPMOST = -1; SWP_NOSIZE(1) | SWP_NOMOVE(2) | SWP_NOACTIVATE(0x10) | SWP_SHOWWINDOW(0x40)
      a.SetWindowPos(targetAddr, -1, 0, 0, 0, 0, 0x0053);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

// 获取当前前台应用信息（用于顶部左胶囊显示）
function getForegroundApp(ownPid = process.pid) {
  const a = init();
  const fg = a.GetForegroundWindow();
  if (!fg) return { name: '桌面', title: '', exePath: '', isDesktop: true };
  const cls = readClassName(fg);
  if (cls === 'Progman' || cls === 'WorkerW' || cls === 'Shell_TrayWnd' || cls === 'Shell_SecondaryTrayWnd') {
    return { name: '桌面', title: '', exePath: '', isDesktop: true };
  }
  const pidOut = [0];
  a.GetWindowThreadProcessId(fg, pidOut);
  const pid = pidOut[0];
  if (pid === ownPid) {
    return null; // 焦点在 DewDock / 顶栏本身时不覆盖上一次前台应用名
  }
  const title = readWindowText(fg);
  const exePath = getExePathByPid(pid);
  const name = friendlyName(exePath, title);
  return { name, title, exePath, isDesktop: false, id: addrKey(fg) };
}

// 判断前台窗口是否最大化或遮挡目标屏幕底部 Dock 区域（供智能常驻模式自动避让）
// 返回 null 表示前台是自身浮窗/系统托盘/菜单等临时窗口，调用方应保持上次遮挡状态避免底栏误弹出。
function isForegroundOverlappingBottom(screenW, screenH, dockHeightPx, ownPid = process.pid, displayRect = null) {
  try {
    const a = init();
    const rawFg = a.GetForegroundWindow();
    if (!rawFg) return null;
    const rawPidOut = [0];
    a.GetWindowThreadProcessId(rawFg, rawPidOut);
    if (rawPidOut[0] === ownPid) return null;
    const rawCls = readClassName(rawFg);
    if (DESKTOP_CLASSES.has(rawCls)) return false;
    if (
      IGNORE_CLASSES.has(rawCls) ||
      rawCls === '#32768' ||
      rawCls === 'TopLevelWindowForOverflowXamlIsland'
    ) {
      return null;
    }
    // 对话框/弹窗按其根窗口判断：最大化窗口里弹出保存框时底栏不会突然弹出
    let fg = rawFg;
    try { fg = a.GetAncestor(rawFg, 3) || rawFg; } catch {} // GA_ROOTOWNER
    const cls = fg === rawFg ? rawCls : readClassName(fg);
    if (DESKTOP_CLASSES.has(cls)) return false;
    if (IGNORE_CLASSES.has(cls) || cls === 'TopLevelWindowForOverflowXamlIsland') return null;
    const pidOut = [0];
    a.GetWindowThreadProcessId(fg, pidOut);
    if (pidOut[0] === ownPid) return null;
    if (a.IsIconic(fg)) return false;
    const r = {};
    const gotRect = Boolean(a.GetWindowRect(fg, r));
    if (displayRect && gotRect) {
      const cx = (r.left + r.right) / 2;
      const cy = (r.top + r.bottom) / 2;
      const onThisDisplay =
        cx >= displayRect.left && cx <= displayRect.right &&
        cy >= displayRect.top && cy <= displayRect.bottom;
      if (!onThisDisplay) return false;
      if (a.IsZoomed(fg)) return true;
      const dispW = Math.max(1, displayRect.right - displayRect.left);
      const overlapsY = r.bottom > displayRect.bottom - dockHeightPx && r.top < displayRect.bottom;
      const wideEnough = r.right - r.left > dispW * 0.3;
      return overlapsY && wideEnough;
    }
    if (a.IsZoomed(fg)) return true;
    if (!gotRect) return false;
    // 窗口底部侵入底栏高度区，且宽度超过屏幕 30% 时视为遮挡
    const overlapsY = r.bottom > screenH - dockHeightPx && r.top < screenH;
    const wideEnough = r.right - r.left > screenW * 0.3;
    return overlapsY && wideEnough;
  } catch {
    return false;
  }
}

// 鼠标左/右/中键是否按住（拖选、拖滚动条、调整窗口大小时不误唤底栏）
function isMouseButtonDown() {
  try {
    const a = init();
    return [0x01, 0x02, 0x04].some((vk) => (a.GetAsyncKeyState(vk) & 0x8000) !== 0);
  } catch {
    return false;
  }
}

// 查询指定进程是否以管理员权限运行（用于按原权限匹配唤起后台应用，避免 UIPI 冲突或误提权）
function isProcessElevated(pid = process.pid) {
  try {
    if (!pid) return null;
    const a = init();
    const hProc = a.OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (!hProc) return null;
    try {
      const hTok = [null];
      if (!a.OpenProcessToken(hProc, 0x0008, hTok) || !hTok[0]) return null; // TOKEN_QUERY
      try {
        const val = [0];
        const ret = [0];
        const ok = a.GetTokenInformation(hTok[0], 20, val, 4, ret); // TokenElevation = 20
        return ok ? Boolean(val[0]) : null;
      } finally {
        a.CloseHandle(hTok[0]);
      }
    } finally {
      a.CloseHandle(hProc);
    }
  } catch {
    return null;
  }
}

// 切换或最小化目标窗口（使用 ShowWindowAsync 避免跨进程同步消息导致 Qt/Electron 窗口假死）
function focusOrToggleWindow(id, forceActivate = false, wasActive = false) {
  const a = init();
  const hwnd = hwndMap.get(String(id));
  if (!hwnd || !a.IsWindow(hwnd)) return false;

  const fg = a.GetForegroundWindow();
  const isFg = addrKey(fg) === String(id);
  const isMin = Boolean(a.IsIconic(hwnd));

  if (!forceActivate && (isFg || wasActive) && !isMin) {
    a.ShowWindowAsync(hwnd, 6); // SW_MINIMIZE
    return true;
  }
  if (isMin) {
    a.ShowWindowAsync(hwnd, 9); // SW_RESTORE
  }
  a.AllowSetForegroundWindow(0xffffffff);
  a.BringWindowToTop(hwnd);
  a.SetForegroundWindow(hwnd);
  return true;
}

function minimizeWindow(id) {
  const a = init();
  const hwnd = hwndMap.get(String(id));
  if (!hwnd || !a.IsWindow(hwnd)) return false;
  return Boolean(a.ShowWindowAsync(hwnd, 6));
}

function closeWindow(id) {
  const a = init();
  const hwnd = hwndMap.get(String(id));
  if (!hwnd || !a.IsWindow(hwnd)) return false;
  return Boolean(a.PostMessageW(hwnd, 0x0010, 0, 0)); // WM_CLOSE
}

// 微信 4.x 托盘唤醒：
// 1) 外部直接对隐藏的 Qt 主窗口调 ShowWindow/ShowWindowAsync 会绕过 Qt 的 QWidget::setVisible 状态机，
//    导致主窗口虽显示但内部单击聊天无响应（「伪卡死」，仅双击弹独立窗与最小化/关闭可用）；
// 2) 直接再次启动 Weixin.exe 会触发微信 4.x 多开逻辑，弹出新的初始化登录窗口；
// 3) 正解：给微信自身的托盘消息窗口（Qt51514WxTrayIconMessageWindowClass）投递与 Windows 11 原生托盘单击
//    完全一致的 NOTIFYICON_VERSION_4 回调消息（0x8385, wParam=0, lParam=NIN_SELECT(0x0400)），
//    触发微信内部 QSystemTrayIcon::activated(Trigger) -> ActiveWeChatFromSystemTray，由 Qt 自己完整恢复主窗口。
const WECHAT_BASES = new Set(['weixin', 'wechat']);
const WECHAT_TRAY_CALLBACK_MSG = 0x8385; // Weixin.dll SystemTrayIconWin::nativeEvent 托盘回调消息号
const QT5_TRAY_CALLBACK_MSG = 0x8065;    // 标准 Qt5 QSystemTrayIcon (WM_APP + 101)
const NIN_SELECT = 0x0400;

function findWeChatTrayHost(targetPid = 0) {
  const a = init();
  const basePids = new Set([
    ...enumPidsByBase('weixin', true),
    ...enumPidsByBase('wechat', true),
  ]);
  if (targetPid) basePids.add(targetPid);
  if (!basePids.size) return null;

  let cur = a.GetTopWindow(null);
  let guard = 0;
  while (cur && guard < 1500) {
    const pidOut = [0];
    a.GetWindowThreadProcessId(cur, pidOut);
    if (basePids.has(pidOut[0])) {
      const cls = readClassName(cur);
      if (/WxTrayIconMessageWindow/i.test(cls) || /QTrayIconMessageWindow/i.test(cls)) {
        return { hwnd: cur, cls };
      }
    }
    cur = a.GetWindow(cur, 2); // GW_HWNDNEXT
    guard++;
  }
  return null;
}

function wakeWeChatFromTray(targetPid = 0) {
  try {
    const a = init();
    const hit = findWeChatTrayHost(targetPid);
    if (!hit) return false;
    const msg = /WxTrayIconMessageWindow/i.test(hit.cls) ? WECHAT_TRAY_CALLBACK_MSG : QT5_TRAY_CALLBACK_MSG;
    a.AllowSetForegroundWindow(0xffffffff);
    return Boolean(a.PostMessageW(hit.hwnd, msg, 0, NIN_SELECT));
  } catch {
    return false;
  }
}

// 判定应用当前的窗口状态，供「唤醒策略」选择：
// 'open'           有可见且未最小化的主窗口 → 直接前置即可
// 'minimized'      只有最小化的主窗口 → SW_RESTORE 即可
// 'hidden-electron' 只有隐藏的 Chromium/Electron 主窗口 → 外部 ShowWindow 还原只会得到一帧陈旧画面（伪卡死），
//                   必须让应用自己走单实例激活路径（重新执行 exe，由运行中的实例 show() 并唤醒渲染进程）
// 'hidden'         只有隐藏的普通（Qt/Win32）主窗口 → 可外部还原
// 'none'           找不到任何主窗口
function getActivationKind(targetPid = 0, targetBase = '') {
  try {
    const a = init();
    const baseLower = String(targetBase || '').toLowerCase();
    const isWeChat = WECHAT_BASES.has(baseLower);
    const basePids = baseLower ? new Set(enumPidsByBase(baseLower, true)) : new Set();
    if (isWeChat) {
      for (const p of enumPidsByBase('weixin', true)) basePids.add(p);
      for (const p of enumPidsByBase('wechat', true)) basePids.add(p);
    }
    if (!basePids.size && !targetPid) return 'none';
    const minW = isWeChat ? 200 : 80;
    const minH = isWeChat ? 150 : 60;
    let cur = a.GetTopWindow(null);
    let guard = 0;
    let sawOpen = false;
    let sawMinimized = false;
    let minimizedElectron = false;
    let bestHiddenArea = 0;
    let bestHiddenCls = '';
    while (cur && guard < 1500) {
      const visible = a.IsWindowVisible(cur);
      const pidOut = [0];
      a.GetWindowThreadProcessId(cur, pidOut);
      const pid = pidOut[0];
      if (basePids.has(pid) || (targetPid && pid === targetPid)) {
        const exStyle = a.GetWindowLongW(cur, -20);
        const isTool = (exStyle & 0x00000080) !== 0;
        const isApp = (exStyle & 0x00040000) !== 0;
        const isNoActivate = (exStyle & 0x08000000) !== 0;
        const owner = a.GetWindow(cur, 4); // GW_OWNER
        const cls = readClassName(cur);
        const title = readWindowText(cur);
        const isTrayHost = /TrayIconMessageWindow/i.test(cls);
        const isCandidate = !isTrayHost && (!isTool || isApp) && (!isNoActivate || isApp) && (!owner || isApp) && !IGNORE_CLASSES.has(cls) && !isCloaked(cur) && title;
        if (isCandidate) {
          const r = {};
          const hasRect = a.GetWindowRect(cur, r);
          const w = hasRect ? r.right - r.left : 0;
          const h = hasRect ? r.bottom - r.top : 0;
          if (w >= minW && h >= minH) {
            if (visible) {
              if (a.IsIconic(cur)) {
                sawMinimized = true;
                if (/^Chrome_WidgetWin_/.test(cls)) minimizedElectron = true;
              } else sawOpen = true;
            } else {
              const area = w * h;
              if (area > bestHiddenArea) {
                bestHiddenArea = area;
                bestHiddenCls = cls;
              }
            }
          }
        }
      }
      cur = a.GetWindow(cur, 2);
      guard++;
    }
    if (sawOpen) return 'open';
    if (sawMinimized) return minimizedElectron ? 'minimized-electron' : 'minimized';
    if (bestHiddenArea > 0) return /^Chrome_WidgetWin_/.test(bestHiddenCls) ? 'hidden-electron' : 'hidden';
    return 'none';
  } catch {
    return 'none';
  }
}

// 只有已知框架且能唯一定位宿主时才请求原菜单。协议来自各框架的托盘实现，
// Windows 没有为第三方公开统一的菜单句柄。旧协议用 uID，v4 用坐标 + 事件码。
function trayContextCallback(item, cls, point) {
  const { base, uid, multipleIcons } = item;
  const coords = ((point.x & 0xffff) | ((point.y & 0xffff) << 16)) >>> 0;
  if (WECHAT_BASES.has(base) && /^Qt\d+WxTrayIconMessageWindowClass$/.test(cls)) {
    return [WECHAT_TRAY_CALLBACK_MSG, coords, 0x0078]; // 微信 4.x，WM_CONTEXTMENU
  }
  if (multipleIcons || !Number.isInteger(uid) || uid < 0) return null;
  if (/^Qt\d+TrayIconMessageWindowClass$/.test(cls) && uid === 0) {
    return [QT5_TRAY_CALLBACK_MSG, coords, 0x0078]; // Qt qwindowssystemtrayicon.cpp
  }
  if (cls === 'tray_icon_app') return [6002, uid, 0x0205]; // tray-icon (Rust), WM_RBUTTONUP
  if (base === 'flclash' && cls === 'FLUTTER_RUNNER_WIN32_WINDOW') {
    return [0x0401, uid, 0x0205]; // Flutter tray_manager, WM_USER + 1
  }
  if (cls === 'Electron_NotifyIconHostWindow') return [0x8001, uid, 0x0204]; // Electron, WM_RBUTTONDOWN
  return null;
}

function findTrayIconHost(item, point) {
  if (!item.path || !item.base) return null;
  const a = init();
  const target = item.path.toLowerCase();
  let match = null;
  let cur = a.GetTopWindow(null);
  for (let i = 0; cur && i < 1500; i++, cur = a.GetWindow(cur, 2)) {
    const args = trayContextCallback(item, readClassName(cur), point);
    if (!args) continue;
    const pid = [0];
    a.GetWindowThreadProcessId(cur, pid);
    // 多进程程序的托盘宿主可能不是扫描时的首个 PID，重新匹配完整可执行文件路径。
    pidExeCache.delete(pid[0]);
    if (getExePathByPid(pid[0]).toLowerCase() !== target) continue;
    if (match) return null;
    match = { hwnd: cur, pid: pid[0], args };
  }
  return match;
}

// 只观察目标进程，其他程序已有的 #32768 菜单不算成功。
function visibleWindowIds(pid) {
  const a = init();
  const ids = new Set();
  let cur = a.GetTopWindow(null);
  for (let i = 0; cur && i < 1500; i++, cur = a.GetWindow(cur, 2)) {
    if (!a.IsWindowVisible(cur)) continue;
    const owner = [0];
    a.GetWindowThreadProcessId(cur, owner);
    if (owner[0] === pid) ids.add(addrKey(cur));
  }
  return ids;
}

function showNativeTrayMenu(item, point) {
  try {
    const host = findTrayIconHost(item, point);
    if (!host) return null;
    const a = init();
    const before = visibleWindowIds(host.pid);
    a.AllowSetForegroundWindow(host.pid);
    if (!a.PostMessageW(host.hwnd, ...host.args)) return null;
    // 投递成功不代表菜单已经打开，由调用方稍后检查。
    return () => {
      try {
        for (const id of visibleWindowIds(host.pid)) if (!before.has(id)) return true;
      } catch {}
      return false;
    };
  } catch { return null; }
}

function focusProcessWindow(targetPid, targetBase, includeHidden = false) {
  try {
    const a = init();
    const baseLower = String(targetBase || '').toLowerCase();
    const isWeChat = WECHAT_BASES.has(baseLower);
    const basePids = baseLower ? new Set(enumPidsByBase(baseLower, true)) : new Set();
    if (isWeChat) {
      for (const p of enumPidsByBase('weixin', true)) basePids.add(p);
      for (const p of enumPidsByBase('wechat', true)) basePids.add(p);
    }
    const minW = isWeChat ? 200 : 80;
    const minH = isWeChat ? 150 : 60;
    // 非微信应用允许把“隐藏到托盘”的主窗口还原出来（如 FlClash），微信走原生托盘回调
    const allowHidden = Boolean(includeHidden) && !isWeChat;
    let cur = a.GetTopWindow(null);
    let guard = 0;
    let bestOpen = null;
    let bestOpenArea = 0;
    let bestMinimized = null;
    let bestHidden = null;
    let bestHiddenArea = 0;

    while (cur && guard < 1500) {
      const visible = a.IsWindowVisible(cur);
      if (visible || allowHidden) {
        const pidOut = [0];
        a.GetWindowThreadProcessId(cur, pidOut);
        const pid = pidOut[0];
        const matched = Boolean((targetPid && pid === targetPid) || basePids.has(pid));
        if (matched) {
          const exStyle = a.GetWindowLongW(cur, -20);
          const isTool = (exStyle & 0x00000080) !== 0;
          const isApp = (exStyle & 0x00040000) !== 0;
          const isNoActivate = (exStyle & 0x08000000) !== 0;
          const owner = a.GetWindow(cur, 4); // GW_OWNER
          const cls = readClassName(cur);
          const title = readWindowText(cur);
          // 托盘宿主窗口（如微信 Qt51514WxTrayIconMessageWindowClass）不是主窗口，排除
          const isTrayHost = /TrayIconMessageWindow/i.test(cls);
          const isCandidate = !isTrayHost && (!isTool || isApp) && (!isNoActivate || isApp) && (!owner || isApp) && !IGNORE_CLASSES.has(cls) && !isCloaked(cur) && title;
          if (isCandidate) {
            const r = {};
            const hasRect = a.GetWindowRect(cur, r);
            const w = hasRect ? r.right - r.left : 0;
            const h = hasRect ? r.bottom - r.top : 0;
            if (visible) {
              const minimized = Boolean(a.IsIconic(cur));
              if (minimized) {
                if (!bestMinimized) bestMinimized = cur;
              } else if (w >= minW && h >= minH && w * h > bestOpenArea) {
                bestOpen = cur;
                bestOpenArea = w * h;
              }
            } else if (w >= minW && h >= minH && w * h > bestHiddenArea) {
              bestHidden = cur;
              bestHiddenArea = w * h;
            }
          }
        }
      }
      cur = a.GetWindow(cur, 2);
      guard++;
    }

    if (process.env.GD_DEBUG) console.log('[focus] pid=', targetPid, 'base=', baseLower, 'open=', bestOpen, 'min=', bestMinimized, 'hidden=', bestHidden);

    if (bestOpen) {
      a.AllowSetForegroundWindow(0xffffffff);
      a.BringWindowToTop(bestOpen);
      a.SetForegroundWindow(bestOpen);
      return true;
    }

    // 微信最小化或关闭到托盘时，走原生托盘回调消息唤醒，绝不对隐藏窗口强 ShowWindow
    if (isWeChat && wakeWeChatFromTray(targetPid)) {
      return true;
    }

    if (bestMinimized) {
      a.AllowSetForegroundWindow(0xffffffff);
      a.ShowWindowAsync(bestMinimized, 9); // SW_RESTORE
      a.BringWindowToTop(bestMinimized);
      a.SetForegroundWindow(bestMinimized);
      return true;
    }

    // 其他单实例软件隐藏到托盘时（无可见/最小化窗口），还原其隐藏的主窗口
    if (bestHidden) {
      a.AllowSetForegroundWindow(0xffffffff);
      a.ShowWindowAsync(bestHidden, 9); // SW_RESTORE
      a.BringWindowToTop(bestHidden);
      a.SetForegroundWindow(bestHidden);
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

// 获取当前输入法中/英状态
function getInputMethod() {
  try {
    const a = init();
    const fg = a.GetForegroundWindow();
    if (!fg) return '中';
    const pidOut = [0];
    const tid = a.GetWindowThreadProcessId(fg, pidOut);
    const hkl = a.GetKeyboardLayout(tid);
    const addr = hkl ? Number(BigInt(koffi.address(hkl)) & 0xffffn) : 0x0804;
    const isChineseLayout = addr === 0x0804 || addr === 0x0404 || addr === 0x0c04 || addr === 0x1004;
    if (!isChineseLayout) {
      if (addr === 0x0411) return 'あ';
      if (addr === 0x0412) return '한';
      return 'EN';
    }
    const imeWnd = a.ImmGetDefaultIMEWnd(fg);
    if (imeWnd) {
      const openOut = [0];
      const okOpen = a.SendMessageTimeoutW(imeWnd, 0x0283, 5, 0, 2, 35, openOut); // IMC_GETOPENSTATUS
      if (okOpen && Number(openOut[0]) === 0) return '英';
      const convOut = [0];
      const okConv = a.SendMessageTimeoutW(imeWnd, 0x0283, 1, 0, 2, 35, convOut); // IMC_GETCONVERSIONMODE
      if (okConv) {
        return (Number(convOut[0]) & 0x0001) !== 0 ? '中' : '英';
      }
    }
    return '中';
  } catch {
    return '中';
  }
}

// 获取电池状态（台式机无电池时返回 hasBattery: false）
function getBatteryStatus() {
  try {
    const a = init();
    const s = {};
    if (!a.GetSystemPowerStatus(s)) return { hasBattery: false, percent: 100, charging: false };
    const noBattery = (s.BatteryFlag & 128) !== 0 || s.BatteryLifePercent === 255;
    if (noBattery) return { hasBattery: false, percent: 100, charging: s.ACLineStatus === 1 };
    return {
      hasBattery: true,
      percent: Math.min(100, Math.max(0, s.BatteryLifePercent)),
      charging: s.ACLineStatus === 1,
    };
  } catch {
    return { hasBattery: false, percent: 100, charging: false };
  }
}

// 轻量 CPU 与内存采样（无子进程开销）
let prevCpu = null;
function getCpuMemUsage() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle;
  }
  let cpuPct = 0;
  if (prevCpu && total > prevCpu.total) {
    const dIdle = idle - prevCpu.idle;
    const dTotal = total - prevCpu.total;
    cpuPct = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
  }
  prevCpu = { idle, total };

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const memPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;
  return { cpu: cpuPct, mem: memPct, memUsed: totalMem - freeMem, memTotal: totalMem };
}

// 当前主用网络类型：'ethernet' 有线 / 'wifi' 无线 / 'none' 无
// 说明：GetBestInterface 拿到的是首选路由接口（本机会命中 FlClash 的 TUN 虚拟网卡），
// 无法区分物理介质，且 GetIfTable 在 koffi 下稳定返回 ERROR_INSUFFICIENT_BUFFER，
// 因此按网卡名识别（中文系统 "以太网" / "WLAN"），并排除 VPN、虚拟网卡与回环。
const VIRTUAL_IF_RE = /^(flclash|clash|vethernet|hyper-v|vmware|virtualbox|tailscale|zerotier|wsl|loopback|bluetooth|tap-|openvpn|wireguard|tun)/i;
const ETHERNET_IF_RE = /^(以太网|ethernet|本地连接)/i;
const WIFI_IF_RE = /^(wlan|wi-?fi|无线)/i;

function getNetworkKind() {
  try {
    const ifs = os.networkInterfaces();
    let wired = false;
    let wifi = false;
    let any = false;
    for (const [name, list] of Object.entries(ifs)) {
      if (!list || !list.some((addr) => addr.family === 'IPv4' && !addr.internal)) continue;
      if (VIRTUAL_IF_RE.test(name)) continue;
      any = true;
      if (ETHERNET_IF_RE.test(name)) wired = true;
      else if (WIFI_IF_RE.test(name)) wifi = true;
    }
    if (wired) return 'ethernet';
    if (wifi) return 'wifi';
    return any ? 'ethernet' : 'none';
  } catch {
    return 'none';
  }
}

// 模拟系统媒体/音量/快捷键
function tapVk(vk) {
  const a = init();
  a.keybd_event(vk, 0, 0, 0);
  a.keybd_event(vk, 0, 2, 0); // KEYEVENTF_KEYUP
}

function tapCombo(modVk, keyVk) {
  const a = init();
  a.keybd_event(modVk, 0, 0, 0);
  a.keybd_event(keyVk, 0, 0, 0);
  a.keybd_event(keyVk, 0, 2, 0);
  a.keybd_event(modVk, 0, 2, 0);
}

const actions = {
  openStartMenu: () => tapVk(0x5b),           // VK_LWIN
  openSearch: () => tapCombo(0x5b, 0x53),     // Win + S
  openQuickSettings: () => tapCombo(0x5b, 0x41), // Win + A
  openNotifications: () => tapCombo(0x5b, 0x4e), // Win + N
  openTaskView: () => tapCombo(0x5b, 0x09),   // Win + Tab
  mediaPlayPause: () => tapVk(0xb3),          // VK_MEDIA_PLAY_PAUSE
  mediaNext: () => tapVk(0xb0),               // VK_MEDIA_NEXT_TRACK
  mediaPrev: () => tapVk(0xb1),               // VK_MEDIA_PREV_TRACK
  volumeUp: () => tapVk(0xaf),                // VK_VOLUME_UP
  volumeDown: () => tapVk(0xae),              // VK_VOLUME_DOWN
  volumeMute: () => tapVk(0xad),              // VK_VOLUME_MUTE
};

const TRAY_ACTIVE_CLASSES = new Set([
  'Shell_TrayWnd',
  'Shell_SecondaryTrayWnd',
  'TopLevelWindowForOverflowXamlIsland',
  'NotifyIconOverflowWindow',
  'Xaml_WindowedPopupClass',
  'Windows.UI.Core.CoreWindow',
  '#32768', // 托盘图标右键菜单
]);

function isTrayPopupVisible() {
  const a = init();
  const w11 = a.FindWindowW('TopLevelWindowForOverflowXamlIsland', null);
  if (w11 && a.IsWindowVisible(w11)) return true;
  const w10 = a.FindWindowW('NotifyIconOverflowWindow', null);
  if (w10 && a.IsWindowVisible(w10)) return true;
  return false;
}

// 只有用户主动点击「系统托盘」才临时显示任务栏，不模拟按键或移动鼠标。
let trayPreviewTimer = null;
function isTrayPreviewActive() {
  return trayPreviewTimer !== null;
}
function endTrayPreview() {
  if (!trayPreviewTimer) return;
  clearInterval(trayPreviewTimer);
  trayPreviewTimer = null;
  if (nativeTaskbarHidden) setNativeTaskbarHidden(true);
}
function previewSystemTray(beforeShow) {
  if (!nativeTaskbarHidden) return;
  const a = init();
  const tray = a.FindWindowW('Shell_TrayWnd', null);
  if (!tray) return;
  clearInterval(trayPreviewTimer);
  clearTimeout(rehideTimer);
  clearInterval(trayWatchTimer);
  trayWatchTimer = null;
  const start = Date.now();
  trayPreviewTimer = setInterval(() => {
    const elapsed = Date.now() - start;
    if (elapsed < 10000) return;
    const fg = a.GetForegroundWindow();
    if (elapsed < 60000 && (isTrayPopupVisible() || (fg && TRAY_ACTIVE_CLASSES.has(readClassName(fg))))) return;
    endTrayPreview();
  }, 300);
  // 预览期间关闭自动隐藏，否则鼠标移向图标前原生栏就可能再次滑走。
  try {
    beforeShow?.();
    a.SHAppBarMessage(10, makeAppBarData(BigInt(koffi.address(tray)), 3, null, 0));
    if (!showTaskbarWindows(true)) endTrayPreview();
  } catch (error) {
    endTrayPreview();
    throw error;
  }
}
function hasVisibleTray() {
  const a = init();
  const taskbar = a.FindWindowW('Shell_TrayWnd', null);
  return !!((taskbar && a.IsWindowVisible(taskbar)) || isTrayPopupVisible());
}

// 读取当前主屏工作区与屏幕尺寸（与当前进程 DPI 感知一致）
function getWorkAreaInfo() {
  const a = init();
  const rect = {};
  const ok = a.SystemParametersInfoW(0x0030, 0, rect, 0); // SPI_GETWORKAREA
  const scrW = a.GetSystemMetrics(0); // SM_CXSCREEN
  const scrH = a.GetSystemMetrics(1); // SM_CYSCREEN
  return { ok: Boolean(ok), rect, scrW, scrH };
}

function makeAppBarData(hWnd = 0n, uEdge = 0, rc = null, lParam = 0) {
  const a = init();
  return {
    cbSize: a.APPBARDATA_SIZE,
    hWnd: typeof hWnd === 'bigint' ? hWnd : BigInt(hWnd || 0),
    uCallbackMessage: 0x0400 + 42, // WM_USER + 42
    uEdge,
    rc: rc || { left: 0, top: 0, right: 0, bottom: 0 },
    lParam,
  };
}

function hwndFromNativeBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return 0n;
  return buf.length >= 8 ? buf.readBigUInt64LE(0) : BigInt(buf.readUInt32LE(0));
}

// WDA_EXCLUDEFROMCAPTURE：窗口正常显示，但不会被任何屏幕捕获（截图 / 录屏 / 我们自己抓后景）拍进去。
// 底栏借此可以在「已经显示」的状态下安全地重抓正后方画面，不会把自己截进玻璃里造成叠层。
const WDA_EXCLUDEFROMCAPTURE = 0x11;
// 只在抓后景的几十毫秒内临时开启，抓完立刻还原：这样用户自己截图 / 录屏时底栏依旧可见
function setWindowCaptureExcluded(hwndBuf, excluded) {
  try {
    const a = init();
    const hwnd = hwndFromNativeBuffer(hwndBuf);
    if (!hwnd) return false;
    const want = excluded ? WDA_EXCLUDEFROMCAPTURE : 0;
    const ok = a.SetWindowDisplayAffinity(hwnd, want);
    const cur = [0];
    a.GetWindowDisplayAffinity(hwnd, cur);
    return Boolean(ok) && Number(cur[0]) === want;
  } catch {
    return false;
  }
}

// 注册或更新顶部三段胶囊为真正的 Windows ABE_TOP 系统 AppBar（支持副屏负坐标与独立 DPI）
function setTopAppBar(hwndBuf, reserveHeightPx, targetRect = null) {
  try {
    const a = init();
    const hwnd = hwndFromNativeBuffer(hwndBuf);
    if (!hwnd) return false;
    const { scrW, scrH } = getWorkAreaInfo();
    const left = targetRect && Number.isFinite(targetRect.left) ? Math.round(targetRect.left) : 0;
    const top = targetRect && Number.isFinite(targetRect.top) ? Math.round(targetRect.top) : 0;
    const right = targetRect && Number.isFinite(targetRect.right) ? Math.round(targetRect.right) : scrW;
    const dispH = targetRect && Number.isFinite(targetRect.bottom) ? Math.max(0, Math.round(targetRect.bottom - top)) : scrH;
    if (right <= left || dispH <= 0) return false;

    const h = Math.max(0, Math.min(Math.round(reserveHeightPx || 0), Math.round(dispH * 0.15)));
    if (h <= 0) {
      return removeTopAppBar();
    }

    if (topAppBarHwnd && topAppBarHwnd !== hwnd) {
      removeTopAppBar();
    }

    const abd = makeAppBarData(hwnd, 1, { left, top, right, bottom: top + h }, 0); // ABE_TOP = 1
    if (topAppBarHwnd !== hwnd) {
      a.SHAppBarMessage(0, abd); // ABM_NEW
      topAppBarHwnd = hwnd;
    }
    a.SHAppBarMessage(2, abd); // ABM_QUERYPOS
    abd.rc.left = left;
    abd.rc.top = top;
    abd.rc.right = right;
    abd.rc.bottom = top + h;
    a.SHAppBarMessage(3, abd); // ABM_SETPOS
    return true;
  } catch {
    return false;
  }
}

function removeTopAppBar() {
  try {
    if (!topAppBarHwnd) return false;
    const a = init();
    const abd = makeAppBarData(topAppBarHwnd, 1);
    a.SHAppBarMessage(1, abd); // ABM_REMOVE
    topAppBarHwnd = 0n;
    return true;
  } catch {
    topAppBarHwnd = 0n;
    return false;
  }
}

// 将指定窗口沉到普通窗口底层（桌面壁纸上方、所有应用下方），用于非置顶层级模式
function sendWindowToBottom(hwndBuf) {
  try {
    const a = init();
    const hwnd = hwndFromNativeBuffer(hwndBuf);
    if (!hwnd) return false;
    // HWND_BOTTOM = 1, SWP_NOSIZE(0x1) | SWP_NOMOVE(0x2) | SWP_NOACTIVATE(0x10)
    return Boolean(a.SetWindowPos(hwnd, 1, 0, 0, 0, 0, 0x0013));
  } catch {
    return false;
  }
}

// 原生任务栏被隐藏期间的看门狗：Explorer 的自动隐藏会在鼠标碰底时把 Shell_TrayWnd 重新弹出来，
// 与底栏互相打架；这里每 45ms 检查一次，一旦被重新显示就立刻异步按回去（不阻塞 Explorer 消息循环）。
function enforceTaskbarHidden() {
  try {
    const a = init();
    const mainTray = a.FindWindowW('Shell_TrayWnd', null);
    if (mainTray && a.IsWindowVisible(mainTray)) a.ShowWindowAsync(mainTray, 0); // SW_HIDE
    let sec = a.FindWindowExW(null, null, 'Shell_SecondaryTrayWnd', null);
    let guard = 0;
    while (sec && guard < 12) {
      if (a.IsWindowVisible(sec)) a.ShowWindowAsync(sec, 0);
      sec = a.FindWindowExW(null, sec, 'Shell_SecondaryTrayWnd', null);
      guard++;
    }
  } catch {}
}

function showTaskbarWindows(show) {
  const a = init();
  const cmd = show ? 5 : 0; // SW_SHOW : SW_HIDE
  const mainTray = a.FindWindowW('Shell_TrayWnd', null);
  if (mainTray) a.ShowWindow(mainTray, cmd);
  let sec = a.FindWindowExW(null, null, 'Shell_SecondaryTrayWnd', null);
  let guard = 0;
  while (sec && guard < 12) {
    a.ShowWindow(sec, cmd);
    sec = a.FindWindowExW(null, sec, 'Shell_SecondaryTrayWnd', null);
    guard++;
  }
  return mainTray;
}

// 安全隐藏 / 恢复 Windows 原生任务栏：
// 隐藏时先用 ABM_SETSTATE(ABS_AUTOHIDE) 让 Explorer 主动释放底部 48px 工作区（最大化窗口立刻触底），再隐藏 Shell_TrayWnd 防止碰底弹出
function setNativeTaskbarHidden(hidden) {
  clearInterval(trayPreviewTimer);
  trayPreviewTimer = null;
  try {
    const a = init();
    clearTimeout(rehideTimer);
    rehideTimer = null;
    clearInterval(trayWatchTimer);
    trayWatchTimer = null;

    const mainTray = a.FindWindowW('Shell_TrayWnd', null);
    const trayAddr = mainTray ? BigInt(koffi.address(mainTray)) : 0n;

    if (savedTaskbarState === null) {
      const q = makeAppBarData(trayAddr);
      savedTaskbarState = Number(a.SHAppBarMessage(4, q)); // ABM_GETSTATE
    }

    if (hidden) {
      // 1) 开启系统级自动隐藏，让 Explorer 立刻释放底部 48px AppBar 占位并通知全部窗口触底
      const setAutoHide = makeAppBarData(trayAddr, 3, null, 1); // ABS_AUTOHIDE = 1
      a.SHAppBarMessage(10, setAutoHide); // ABM_SETSTATE
      // 2) 隐藏原生任务栏窗口（并在动画结束后补藏一次，防止碰底时弹出原生任务栏）
      showTaskbarWindows(false);
      nativeTaskbarHidden = true;
      rehideTimer = setTimeout(() => {
        if (nativeTaskbarHidden) showTaskbarWindows(false);
      }, 320);
      // 3) 常驻看门狗：鼠标碰底时 Explorer 会再次弹出原生任务栏，这里持续把它按回去，避免与底栏竞争
      trayWatchTimer = setInterval(() => {
        if (nativeTaskbarHidden) enforceTaskbarHidden();
      }, 45);
    } else {
      nativeTaskbarHidden = false;
      showTaskbarWindows(true);
      const restoreVal = savedTaskbarState === null ? 0 : savedTaskbarState;
      const restoreState = makeAppBarData(trayAddr, 3, null, restoreVal);
      a.SHAppBarMessage(10, restoreState); // ABM_SETSTATE
    }
    return nativeTaskbarHidden;
  } catch {
    return nativeTaskbarHidden;
  }
}

function isNativeTaskbarHidden() {
  return nativeTaskbarHidden;
}

// 读取常见桌面音乐播放器（如网易云音乐、QQ音乐等）的主窗口标题作为歌名兜底
function getMusicPlayerTitle() {
  try {
    const a = init();
    const netease = a.FindWindowW('OrpheusBrowserHost', null);
    if (netease) {
      const t = readWindowText(netease);
      if (t && t !== '网易云音乐') return t;
    }
    return lastPlayerWindowTitle;
  } catch {
    return '';
  }
}

// 抓取指定句柄窗口的真实缩略图位图（供独立 thumb-worker utilityProcess 调用，不阻塞主进程）
function captureWindowBitmapByHwnd(hwndAddr, maxW = 240, maxH = 148) {
  const key = `__tmp_${hwndAddr}`;
  hwndMap.set(key, hwndAddr);
  try {
    return captureWindowBitmap(key, maxW, maxH);
  } finally {
    hwndMap.delete(key);
  }
}

// 抓取指定窗口的真实缩略图位图（BGRA 像素缓冲，供多窗口选择浮窗展示实时预览）
function captureWindowBitmap(id, maxW = 240, maxH = 148) {
  let hdcScreen = null;
  let srcDC = null;
  let srcBmp = null;
  let srcOld = null;
  let dstDC = null;
  let dstBmp = null;
  let dstOld = null;
  try {
    const a = init();
    const hwnd = hwndMap.get(String(id || ''));
    if (!hwnd || !a.IsWindow(hwnd) || !a.IsWindowVisible(hwnd) || a.IsIconic(hwnd)) return null;
    if (a.IsHungAppWindow && a.IsHungAppWindow(hwnd)) return null;
    const r = {};
    if (!a.GetWindowRect(hwnd, r)) return null;
    const w = r.right - r.left;
    const h = r.bottom - r.top;
    if (w < 32 || h < 32 || w > 8192 || h > 8192) return null;

    const scale = Math.min(maxW / w, maxH / h, 1);
    const tw = Math.max(24, Math.round(w * scale));
    const th = Math.max(16, Math.round(h * scale));

    hdcScreen = a.GetDC(null);
    if (!hdcScreen) return null;
    srcDC = a.CreateCompatibleDC(hdcScreen);
    if (!srcDC) return null;
    srcBmp = a.CreateCompatibleBitmap(hdcScreen, w, h);
    if (!srcBmp) return null;
    srcOld = a.SelectObject(srcDC, srcBmp);

    // PW_RENDERFULLCONTENT = 2（完整捕获 DWM / DirectComposition 合成画面）
    let ok = a.PrintWindow(hwnd, srcDC, 2);
    if (!ok) ok = a.PrintWindow(hwnd, srcDC, 0);
    if (!ok) return null;

    dstDC = a.CreateCompatibleDC(hdcScreen);
    if (!dstDC) return null;
    dstBmp = a.CreateCompatibleBitmap(hdcScreen, tw, th);
    if (!dstBmp) return null;
    dstOld = a.SelectObject(dstDC, dstBmp);
    a.SetStretchBltMode(dstDC, 4); // HALFTONE
    if (!a.StretchBlt(dstDC, 0, 0, tw, th, srcDC, 0, 0, w, h, 0x00cc0020)) return null;

    const bmi = Buffer.alloc(40);
    bmi.writeUInt32LE(40, 0);
    bmi.writeInt32LE(tw, 4);
    bmi.writeInt32LE(-th, 8);
    bmi.writeUInt16LE(1, 12);
    bmi.writeUInt16LE(32, 14);
    bmi.writeUInt32LE(0, 16);

    const buf = Buffer.alloc(tw * th * 4);
    if (!a.GetDIBits(dstDC, dstBmp, 0, th, buf, bmi, 0)) return null;

    let nonZero = 0;
    for (let i = 0; i < buf.length; i += 4) {
      if (buf[i] | buf[i + 1] | buf[i + 2]) nonZero++;
      buf[i + 3] = 255;
    }
    if (nonZero < tw * th * 0.01) return null;
    return { buffer: buf, width: tw, height: th };
  } catch {
    return null;
  } finally {
    if (api) {
      if (dstDC && dstOld) api.SelectObject(dstDC, dstOld);
      if (dstBmp) api.DeleteObject(dstBmp);
      if (dstDC) api.DeleteDC(dstDC);
      if (srcDC && srcOld) api.SelectObject(srcDC, srcOld);
      if (srcBmp) api.DeleteObject(srcBmp);
      if (srcDC) api.DeleteDC(srcDC);
      if (hdcScreen) api.ReleaseDC(null, hdcScreen);
    }
  }
}

module.exports = {
  listRunningWindows,
  getDesktopState,
  ensureWindowAboveDesktop,
  getForegroundApp,
  isForegroundOverlappingBottom,
  isMouseButtonDown,
  focusOrToggleWindow,
  focusProcessWindow,
  getActivationKind,
  wakeWeChatFromTray,
  showNativeTrayMenu,
  trayContextCallback,
  runningPids,
  enumPidsByBase,
  isBaseRunning,
  isProcessElevated,
  minimizeWindow,
  closeWindow,
  getInputMethod,
  getBatteryStatus,
  getCpuMemUsage,
  getNetworkKind,
  getMusicPlayerTitle,
  actions,
  previewSystemTray,
  isTrayPreviewActive,
  endTrayPreview,
  hasVisibleTray,
  getWorkAreaInfo,
  setTopAppBar,
  removeTopAppBar,
  sendWindowToBottom,
  setNativeTaskbarHidden,
  isNativeTaskbarHidden,
  setWindowCaptureExcluded,
  captureWindowBitmap,
  captureWindowBitmapByHwnd,
};
