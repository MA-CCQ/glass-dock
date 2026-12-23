# Unified read-only background watcher hosting:
# 1. Media status (GSMTC + cached CoreAudio master peak)
# 2. Configurable chat/notification alerts (STA Shell Hook + Windows Toast + cached per-app CoreAudio peak)
# Single PowerShell/.NET CLR process, single COM device enumerator, automatic exit when ParentPid closes.
# Never hooks/patches app memory and never reads chat databases.
param(
    [int]$ParentPid = 0,
    [string]$AppsConfig = '',
    [switch]$DisableMedia,
    [switch]$DisableNotify
)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$enableMedia = -not $DisableMedia.IsPresent
$enableNotify = -not $DisableNotify.IsPresent

# Load configurable target apps (defaults to WeChat when -AppsConfig is omitted)
$targetApps = @(
    [pscustomobject]@{
        id = 'wechat'
        name = '微信'
        exes = @('Weixin.exe', 'WeChat.exe')
        titleTerms = @('微信', 'WeChat', 'Weixin')
        aumidTerms = @('Weixin', 'WeChat', 'Tencent.Weixin', 'Tencent.WeChat')
    }
)
if ($enableNotify -and $AppsConfig -and (Test-Path -LiteralPath $AppsConfig)) {
    try {
        $rawCfg = Get-Content -LiteralPath $AppsConfig -Raw -Encoding UTF8
        $parsedCfg = $rawCfg | ConvertFrom-Json
        $loaded = @()
        foreach ($entry in @($parsedCfg)) {
            if (-not $entry -or -not $entry.id) { continue }
            $exes = @($entry.exes | Where-Object { $_ -and [string]$_ -ne '' } | ForEach-Object { [string]$_ })
            if ($exes.Count -eq 0) { continue }
            $loaded += [pscustomobject]@{
                id = [string]$entry.id
                name = if ($entry.name) { [string]$entry.name } else { [string]$entry.id }
                exes = $exes
                titleTerms = @($entry.titleTerms | Where-Object { $_ -and [string]$_ -ne '' } | ForEach-Object { [string]$_ })
                aumidTerms = @($entry.aumidTerms | Where-Object { $_ -and [string]$_ -ne '' } | ForEach-Object { [string]$_ })
            }
        }
        $targetApps = $loaded
    } catch {}
}
if ($targetApps.Count -eq 0) { $enableNotify = $false }

# Single Add-Type compilation for both Shell Hook and cached CoreAudio probes
$shellHookReady = $false
$audioReady = $false
try {
    Add-Type -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class ShellWatchEvent {
    public string Kind;
    public string AppId;
    public string AppName;
    public uint Pid;
    public long Hwnd;
    public string Cls;
    public long TsMs;
}

public sealed class ShellWatchTarget {
    public string Id;
    public string Name;
    public string[] Exes;
    public string[] TitleTerms;
}

public sealed class ShellPeakHit {
    public string AppId;
    public string AppName;
    public uint Pid;
    public float Peak;
}

public static class UnifiedShellHook {
    private const int HSHELL_WINDOWACTIVATED = 4;
    private const int HSHELL_FLASH = 0x8006;
    private const int HSHELL_RUDEAPPACTIVATED = 0x8004;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint WS_POPUP = 0x80000000;
    private const uint WS_EX_TOOLWINDOW = 0x00000080;
    private const uint WS_EX_NOACTIVATE = 0x08000000;
    private const int BURST_WINDOW_MS = 5000;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left, Top, Right, Bottom; }

    private delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WNDCLASSEXW {
        public uint cbSize;
        public uint style;
        public IntPtr lpfnWndProc;
        public int cbClsExtra;
        public int cbWndExtra;
        public IntPtr hInstance;
        public IntPtr hIcon;
        public IntPtr hCursor;
        public IntPtr hbrBackground;
        public IntPtr lpszMenuName;
        [MarshalAs(UnmanagedType.LPWStr)] public string lpszClassName;
        public IntPtr hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSG {
        public IntPtr hwnd;
        public uint message;
        public IntPtr wParam;
        public IntPtr lParam;
        public uint time;
        public int ptX;
        public int ptY;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandleW(string lpModuleName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern ushort RegisterClassExW(ref WNDCLASSEXW lpwcx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateWindowExW(
        uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle,
        int x, int y, int nWidth, int nHeight,
        IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);
    [DllImport("user32.dll")]
    private static extern IntPtr DefWindowProcW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern int GetMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
    [DllImport("user32.dll")]
    private static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll")]
    private static extern IntPtr DispatchMessageW(ref MSG lpMsg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessageW(string lpString);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterShellHookWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool DeregisterShellHookWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool DestroyWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr hObject);

    private static readonly ConcurrentQueue<ShellWatchEvent> _queue = new ConcurrentQueue<ShellWatchEvent>();
    private static readonly Dictionary<string, DateTime> _lastFlashByKey = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
    private static ShellWatchTarget[] _targets = new ShellWatchTarget[0];
    private static readonly WndProcDelegate _wndProc = WndProc;
    private static uint _shellHookMsg;
    private static uint _selfPid;
    private static IntPtr _hwnd;
    private static bool _started;

    public static void SetTargets(ShellWatchTarget[] targets) {
        _targets = targets ?? new ShellWatchTarget[0];
    }

    public static bool Start() {
        if (_started) return true;
        _selfPid = (uint)Process.GetCurrentProcess().Id;
        var ready = new ManualResetEventSlim(false);
        bool ok = false;
        var th = new Thread(() => {
            try {
                _shellHookMsg = RegisterWindowMessageW("SHELLHOOK");
                if (_shellHookMsg == 0) { ready.Set(); return; }
                IntPtr hInst = GetModuleHandleW(null);
                string cls = "DewDockUnifiedHook_" + _selfPid;
                var wc = new WNDCLASSEXW {
                    cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEXW)),
                    lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc),
                    hInstance = hInst,
                    lpszClassName = cls
                };
                RegisterClassExW(ref wc);
                _hwnd = CreateWindowExW(
                    WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, cls, "", WS_POPUP,
                    0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, hInst, IntPtr.Zero);
                if (_hwnd == IntPtr.Zero) { ready.Set(); return; }
                if (!RegisterShellHookWindow(_hwnd)) {
                    DestroyWindow(_hwnd);
                    _hwnd = IntPtr.Zero;
                    ready.Set();
                    return;
                }
                ok = true;
                _started = true;
                ready.Set();
                MSG msg;
                while (GetMessageW(out msg, IntPtr.Zero, 0, 0) > 0) {
                    TranslateMessage(ref msg);
                    DispatchMessageW(ref msg);
                }
            } catch {
                ready.Set();
            } finally {
                if (_hwnd != IntPtr.Zero) {
                    try { DeregisterShellHookWindow(_hwnd); } catch {}
                    try { DestroyWindow(_hwnd); } catch {}
                    _hwnd = IntPtr.Zero;
                }
            }
        });
        th.IsBackground = true;
        th.SetApartmentState(ApartmentState.STA);
        th.Start();
        ready.Wait(2500);
        return ok;
    }

    public static ShellWatchEvent[] Drain() {
        var list = new List<ShellWatchEvent>();
        ShellWatchEvent ev;
        while (_queue.TryDequeue(out ev)) list.Add(ev);
        return list.ToArray();
    }

    private static bool MatchesTitleTerm(string title, string term) {
        if (string.IsNullOrEmpty(title) || string.IsNullOrEmpty(term)) return false;
        if (term.Length <= 3) {
            bool allAscii = true;
            for (int i = 0; i < term.Length; i++) {
                char c = term[i];
                if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))) { allAscii = false; break; }
            }
            if (allAscii) {
                int idx = 0;
                while ((idx = title.IndexOf(term, idx, StringComparison.OrdinalIgnoreCase)) >= 0) {
                    bool leftOk = idx == 0 || !char.IsLetterOrDigit(title[idx - 1]);
                    int end = idx + term.Length;
                    bool rightOk = end >= title.Length || !char.IsLetterOrDigit(title[end]);
                    if (leftOk && rightOk) return true;
                    idx = end;
                }
                return false;
            }
        }
        return title.IndexOf(term, StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static ShellWatchTarget MatchTargetWindow(IntPtr hwnd, out uint pid) {
        pid = 0;
        if (hwnd == IntPtr.Zero) return null;
        ShellWatchTarget[] list = _targets;
        if (list == null || list.Length == 0) return null;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == 0 || pid == _selfPid) return null;
        IntPtr hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProc != IntPtr.Zero) {
            try {
                var sb = new StringBuilder(512);
                uint len = (uint)sb.Capacity;
                if (QueryFullProcessImageNameW(hProc, 0, sb, ref len) && len > 0) {
                    string exe = Path.GetFileName(sb.ToString());
                    for (int i = 0; i < list.Length; i++) {
                        ShellWatchTarget t = list[i];
                        if (t == null || t.Exes == null) continue;
                        for (int j = 0; j < t.Exes.Length; j++) {
                            if (string.Equals(exe, t.Exes[j], StringComparison.OrdinalIgnoreCase)) return t;
                        }
                    }
                    return null;
                }
            } finally {
                CloseHandle(hProc);
            }
        }
        var title = new StringBuilder(128);
        if (GetWindowTextW(hwnd, title, title.Capacity) > 0) {
            string txt = title.ToString().Trim();
            for (int i = 0; i < list.Length; i++) {
                ShellWatchTarget t = list[i];
                if (t == null || t.TitleTerms == null) continue;
                if (string.Equals(t.Id, "wechat", StringComparison.OrdinalIgnoreCase)
                    && (txt.IndexOf("WXWork", StringComparison.OrdinalIgnoreCase) >= 0
                        || txt.IndexOf("WeCom", StringComparison.OrdinalIgnoreCase) >= 0
                        || txt.IndexOf("企业微信", StringComparison.OrdinalIgnoreCase) >= 0)) {
                    continue;
                }
                for (int j = 0; j < t.TitleTerms.Length; j++) {
                    if (MatchesTitleTerm(txt, t.TitleTerms[j])) return t;
                }
            }
        }
        return null;
    }

    private static bool IsSubstantialVisibleWindow(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero || !IsWindowVisible(hwnd)) return false;
        RECT r;
        if (!GetWindowRect(hwnd, out r)) return false;
        return (r.Right - r.Left) >= 180 && (r.Bottom - r.Top) >= 180;
    }

    private static string GetWinClass(IntPtr hwnd) {
        var sb = new StringBuilder(128);
        return GetClassNameW(hwnd, sb, sb.Capacity) > 0 ? sb.ToString() : "";
    }

    private static bool IsProcessForeground(IntPtr hwnd, uint pid) {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        if (fg == hwnd) return IsSubstantialVisibleWindow(fg);
        uint fgPid = 0;
        GetWindowThreadProcessId(fg, out fgPid);
        return fgPid != 0 && fgPid == pid && IsSubstantialVisibleWindow(fg);
    }

    private static IntPtr WndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam) {
        if (msg == _shellHookMsg && _shellHookMsg != 0) {
            long code = wParam.ToInt64();
            if (code == HSHELL_FLASH) {
                uint pid;
                ShellWatchTarget target = MatchTargetWindow(lParam, out pid);
                if (target != null && !IsProcessForeground(lParam, pid)) {
                    string key = target.Id + ":" + pid;
                    DateTime now = DateTime.UtcNow;
                    DateTime burstStart;
                    bool isNewBurst = !_lastFlashByKey.TryGetValue(key, out burstStart)
                        || (now - burstStart).TotalMilliseconds >= BURST_WINDOW_MS;
                    if (isNewBurst) {
                        // A process can exit without a matching activation event.
                        if (_lastFlashByKey.Count >= 128) {
                            foreach (string oldKey in new List<string>(_lastFlashByKey.Keys)) {
                                if ((now - _lastFlashByKey[oldKey]).TotalMilliseconds >= BURST_WINDOW_MS)
                                    _lastFlashByKey.Remove(oldKey);
                            }
                            if (_lastFlashByKey.Count >= 128) _lastFlashByKey.Clear();
                        }
                        _lastFlashByKey[key] = now;
                        _queue.Enqueue(new ShellWatchEvent {
                            Kind = "flash",
                            AppId = target.Id,
                            AppName = target.Name,
                            Pid = pid,
                            Hwnd = lParam.ToInt64(),
                            Cls = GetWinClass(lParam),
                            TsMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                        });
                    }
                }
            } else if (code == HSHELL_WINDOWACTIVATED || code == HSHELL_RUDEAPPACTIVATED) {
                uint pid;
                ShellWatchTarget target = MatchTargetWindow(lParam, out pid);
                if (target != null && IsSubstantialVisibleWindow(lParam)) {
                    string cls = GetWinClass(lParam);
                    if (cls.IndexOf("ToolSaveBits", StringComparison.OrdinalIgnoreCase) < 0
                        && cls.IndexOf("TrayIcon", StringComparison.OrdinalIgnoreCase) < 0
                        && GetForegroundWindow() == lParam) {
                        _lastFlashByKey.Remove(target.Id + ":" + pid);
                        _queue.Enqueue(new ShellWatchEvent {
                            Kind = "activated",
                            AppId = target.Id,
                            AppName = target.Name,
                            Pid = pid,
                            Hwnd = lParam.ToInt64(),
                            Cls = cls,
                            TsMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
                        });
                    }
                }
            }
        }
        return DefWindowProcW(hWnd, msg, wParam, lParam);
    }
}

[Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), ComImport]
class UMMDeviceEnumerator {}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IUMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IUMMDevice device);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IUMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr actParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
}

[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IUAudioSessionManager2 {
    int GetAudioSessionControl(IntPtr g, uint f, out IntPtr c);
    int GetSimpleAudioVolume(IntPtr g, uint f, out IntPtr v);
    int GetSessionEnumerator(out IUAudioSessionEnumerator e);
}

[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IUAudioSessionEnumerator {
    int GetCount(out int count);
    int GetSession(int index, out IUAudioSessionControl2 session);
}

[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IUAudioSessionControl2 {
    int GetState(out int state);
    int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
    int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid ctx);
    int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
    int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid ctx);
    int GetGroupingParam(out Guid g);
    int SetGroupingParam(ref Guid g, ref Guid ctx);
    int RegisterAudioSessionNotification(IntPtr n);
    int UnregisterAudioSessionNotification(IntPtr n);
    int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
    int GetProcessId(out uint pid);
}

[Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IUAudioMeterInformation {
    int GetPeakValue(out float peak);
}

public static class UnifiedAudioProbe {
    private static IUMMDeviceEnumerator _en;
    private static IUMMDevice _dev;
    private static IUAudioMeterInformation _masterMeter;
    private static IUAudioSessionManager2 _sessionMgr;
    private static readonly Dictionary<uint, KeyValuePair<string, DateTime>> _pidNameCache = new Dictionary<uint, KeyValuePair<string, DateTime>>();

    private static void ResetDevice() {
        if (_masterMeter != null) { try { Marshal.ReleaseComObject(_masterMeter); } catch {} _masterMeter = null; }
        if (_sessionMgr != null) { try { Marshal.ReleaseComObject(_sessionMgr); } catch {} _sessionMgr = null; }
        if (_dev != null) { try { Marshal.ReleaseComObject(_dev); } catch {} _dev = null; }
        if (_en != null) { try { Marshal.ReleaseComObject(_en); } catch {} _en = null; }
    }

    private static bool EnsureDevice() {
        if (_dev != null) return true;
        try {
            _en = (IUMMDeviceEnumerator)new UMMDeviceEnumerator();
            if (_en.GetDefaultAudioEndpoint(0, 1, out _dev) != 0 || _dev == null) {
                ResetDevice();
                return false;
            }
            return true;
        } catch {
            ResetDevice();
            return false;
        }
    }

    public static void Dispose() {
        ResetDevice();
        _pidNameCache.Clear();
    }

    public static float GetMasterPeak() {
        try {
            if (!EnsureDevice()) return -1f;
            if (_masterMeter == null) {
                Guid iid = typeof(IUAudioMeterInformation).GUID;
                object obj;
                if (_dev.Activate(ref iid, 23, IntPtr.Zero, out obj) != 0 || obj == null) return -1f;
                _masterMeter = (IUAudioMeterInformation)obj;
            }
            float peak = 0f;
            if (_masterMeter.GetPeakValue(out peak) != 0) {
                ResetDevice();
                return -1f;
            }
            return peak;
        } catch {
            ResetDevice();
            return -1f;
        }
    }

    private static string GetExeNameCached(uint pid, DateTime now) {
        KeyValuePair<string, DateTime> entry;
        if (_pidNameCache.TryGetValue(pid, out entry) && (now - entry.Value).TotalSeconds < 12) {
            return entry.Key;
        }
        if (_pidNameCache.Count > 128) _pidNameCache.Clear();
        string exe = "";
        try {
            string n = Process.GetProcessById((int)pid).ProcessName;
            if (!string.IsNullOrEmpty(n)) exe = n + ".exe";
        } catch {}
        _pidNameCache[pid] = new KeyValuePair<string, DateTime>(exe, now);
        return exe;
    }

    public static ShellPeakHit[] GetAppPeaks(string[] specs) {
        if (specs == null || specs.Length == 0) return new ShellPeakHit[0];
        var parsedIds = new string[specs.Length];
        var parsedNames = new string[specs.Length];
        var parsedExes = new string[specs.Length][];
        for (int i = 0; i < specs.Length; i++) {
            string[] parts = (specs[i] ?? "").Split('\t');
            parsedIds[i] = parts.Length > 0 ? parts[0] : "";
            parsedNames[i] = parts.Length > 1 ? parts[1] : parsedIds[i];
            parsedExes[i] = parts.Length > 2 && parts[2].Length > 0 ? parts[2].Split('|') : new string[0];
        }
        IUAudioSessionEnumerator se = null;
        var bestByApp = new Dictionary<string, ShellPeakHit>(StringComparer.OrdinalIgnoreCase);
        DateTime now = DateTime.UtcNow;
        try {
            if (!EnsureDevice()) return new ShellPeakHit[0];
            if (_sessionMgr == null) {
                Guid iid = typeof(IUAudioSessionManager2).GUID;
                object obj;
                if (_dev.Activate(ref iid, 23, IntPtr.Zero, out obj) != 0 || obj == null) return new ShellPeakHit[0];
                _sessionMgr = (IUAudioSessionManager2)obj;
            }
            if (_sessionMgr.GetSessionEnumerator(out se) != 0 || se == null) {
                ResetDevice();
                return new ShellPeakHit[0];
            }
            int count = 0;
            se.GetCount(out count);
            for (int i = 0; i < count; i++) {
                IUAudioSessionControl2 ctrl = null;
                try {
                    if (se.GetSession(i, out ctrl) != 0 || ctrl == null) continue;
                    int state = 0;
                    ctrl.GetState(out state);
                    if (state != 1) continue;
                    uint pid = 0;
                    ctrl.GetProcessId(out pid);
                    if (pid == 0) continue;
                    string exeName = GetExeNameCached(pid, now);
                    if (string.IsNullOrEmpty(exeName)) continue;
                    int matchedIdx = -1;
                    for (int ti = 0; ti < specs.Length; ti++) {
                        if (string.IsNullOrEmpty(parsedIds[ti])) continue;
                        string[] exes = parsedExes[ti];
                        for (int ei = 0; ei < exes.Length; ei++) {
                            if (string.Equals(exeName, exes[ei], StringComparison.OrdinalIgnoreCase)) {
                                matchedIdx = ti;
                                break;
                            }
                        }
                        if (matchedIdx >= 0) break;
                    }
                    if (matchedIdx < 0) continue;
                    IUAudioMeterInformation meter = ctrl as IUAudioMeterInformation;
                    if (meter != null) {
                        float peak = 0f;
                        if (meter.GetPeakValue(out peak) == 0 && peak > 0.015f) {
                            string mid = parsedIds[matchedIdx];
                            ShellPeakHit prev;
                            if (!bestByApp.TryGetValue(mid, out prev) || peak > prev.Peak) {
                                bestByApp[mid] = new ShellPeakHit {
                                    AppId = mid,
                                    AppName = parsedNames[matchedIdx],
                                    Pid = pid,
                                    Peak = peak
                                };
                            }
                        }
                    }
                } finally {
                    if (ctrl != null) Marshal.ReleaseComObject(ctrl);
                }
            }
        } catch {
            ResetDevice();
            return new ShellPeakHit[0];
        } finally {
            if (se != null) Marshal.ReleaseComObject(se);
        }
        var res = new ShellPeakHit[bestByApp.Count];
        bestByApp.Values.CopyTo(res, 0);
        return res;
    }
}
"@
    $audioReady = $true
    if ($enableNotify) {
        $csTargets = @()
        foreach ($t in @($targetApps)) {
            $obj = New-Object ShellWatchTarget
            $obj.Id = [string]$t.id
            $obj.Name = [string]$t.name
            $obj.Exes = [string[]]@($t.exes)
            $obj.TitleTerms = [string[]]@($t.titleTerms)
            $csTargets += $obj
        }
        [UnifiedShellHook]::SetTargets([ShellWatchTarget[]]$csTargets)
        $shellHookReady = [UnifiedShellHook]::Start()
    }
} catch {}

# Load WinRT once for both GSMTC media info and Windows Toast notifications
$asTaskGeneric = $null
$gsmtcMgr = $null
$toastReady = $false
$listener = $null
$toastAsTask = $null
$hasDrawing = $false

try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]
} catch {}

if ($enableMedia) {
    try {
        Add-Type -AssemblyName System.Drawing -ErrorAction Stop
        $hasDrawing = $true
    } catch {}
    if ($asTaskGeneric) {
        try {
            [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
            [Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
            $t = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]).Invoke($null, @([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()))
            if ($t.Wait(2500)) { $gsmtcMgr = $t.Result }
        } catch {}
    }
}

if ($enableNotify -and $asTaskGeneric) {
    try {
        $null = [Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
        $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
        $access = $listener.GetAccessStatus()
        if ($access -ne [Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus]::Denied) {
            $listType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]
            $toastAsTask = $asTaskGeneric.MakeGenericMethod($listType)
            $toastReady = $true
        }
    } catch {}
}

$script:lastCoverKey = ''
$script:lastCoverData = ''
$script:nextCoverRead = [DateTime]::MinValue
$script:cachedG = $null

function ShortText([string]$s, [int]$maxLen) {
    if (-not $s) { return '' }
    $t = ($s -replace '[\r\n\t]+', ' ').Trim()
    if ($t.Length -gt $maxLen) { return $t.Substring(0, $maxLen - 1) + '…' }
    return $t
}

function Get-CoverDataUrl($thumbRef, $cacheKey) {
    if (-not $cacheKey) { return '' }
    if ($cacheKey -ceq $script:lastCoverKey -and $script:lastCoverData) { return $script:lastCoverData }
    if ($cacheKey -cne $script:lastCoverKey) {
        $script:lastCoverKey = $cacheKey
        $script:lastCoverData = ''
        $script:nextCoverRead = [DateTime]::MinValue
    }
    if (-not $thumbRef -or -not $asTaskGeneric -or [DateTime]::UtcNow -lt $script:nextCoverRead) { return '' }
    # Avoid repeatedly decoding the same malformed image on every media poll.
    $script:nextCoverRead = [DateTime]::UtcNow.AddSeconds(5)
    $winrtStream = $netStream = $ms = $img = $bmp = $g = $outMs = $null
    try {
        $stTask = $asTaskGeneric.MakeGenericMethod([Windows.Storage.Streams.IRandomAccessStreamWithContentType]).Invoke($null, @($thumbRef.OpenReadAsync()))
        if (-not $stTask.Wait(900) -or -not $stTask.Result) { return '' }
        $winrtStream = $stTask.Result
        if ($winrtStream.Size -le 0 -or $winrtStream.Size -gt 2MB) { return '' }
        $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($winrtStream)
        $bytes = [byte[]]::new([int]$winrtStream.Size)
        $offset = 0
        while ($offset -lt $bytes.Length) {
            $read = $netStream.Read($bytes, $offset, $bytes.Length - $offset)
            if ($read -le 0) { return '' }
            $offset += $read
        }
        $mime = 'image/jpeg'
        if ($hasDrawing) {
            $ms = [System.IO.MemoryStream]::new($bytes, $false)
            $img = [System.Drawing.Image]::FromStream($ms)
            $bmp = New-Object System.Drawing.Bitmap(96, 96)
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $g.DrawImage($img, 0, 0, 96, 96)
            $outMs = New-Object System.IO.MemoryStream
            $bmp.Save($outMs, [System.Drawing.Imaging.ImageFormat]::Jpeg)
            $b64 = [Convert]::ToBase64String($outMs.ToArray())
        } else {
            if ($bytes.Length -ge 8 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47) { $mime = 'image/png' }
            elseif ($bytes.Length -ge 6 -and $bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46) { $mime = 'image/gif' }
            elseif ($bytes.Length -ge 12 -and $bytes[0] -eq 0x52 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46 -and $bytes[3] -eq 0x46 -and $bytes[8] -eq 0x57 -and $bytes[9] -eq 0x45 -and $bytes[10] -eq 0x42 -and $bytes[11] -eq 0x50) { $mime = 'image/webp' }
            elseif ($bytes.Length -ge 2 -and $bytes[0] -eq 0x42 -and $bytes[1] -eq 0x4D) { $mime = 'image/bmp' }
            $b64 = [Convert]::ToBase64String($bytes)
        }
        $script:lastCoverData = "data:$mime;base64,$b64"
        return $script:lastCoverData
    } catch { return '' } finally {
        foreach ($resource in @($outMs, $g, $bmp, $img, $ms, $netStream, $winrtStream)) {
            if ($null -ne $resource) { try { $resource.Dispose() } catch {} }
        }
    }
}

$mediaSessionEntries = @{}
$lockedMediaSession = ''
function Get-MediaSessionKey($session) {
    $unknown = [IntPtr]::Zero
    try { $unknown = [Runtime.InteropServices.Marshal]::GetIUnknownForObject($session); return $unknown.ToInt64().ToString() }
    finally { if ($unknown -ne [IntPtr]::Zero) { [void][Runtime.InteropServices.Marshal]::Release($unknown) } }
}
function Get-GsmtcInfo {
    if (-not $gsmtcMgr -or -not $asTaskGeneric) { return $null }
    try {
        $all = @($gsmtcMgr.GetSessions()) | Select-Object -First 12
        $liveKeys = @{}
        $summaries = @()
        $current = $gsmtcMgr.GetCurrentSession()
        $currentKey = if ($current) { Get-MediaSessionKey $current } else { '' }
        $selected = $null
        foreach ($session in $all) {
            $key = Get-MediaSessionKey $session
            $liveKeys[$key] = $true
            if (-not $script:mediaSessionEntries.ContainsKey($key)) {
                $script:mediaSessionEntries[$key] = @{ id = [Guid]::NewGuid().ToString('N'); session = $session; title = ''; props = $null; nextRead = [DateTime]::MinValue }
            }
            $entry = $script:mediaSessionEntries[$key]
            $entry.session = $session
            $isSelected = ($entry.id -eq $script:lockedMediaSession -or (-not $script:lockedMediaSession -and $key -eq $currentKey))
            if ($isSelected) { $selected = $entry }
            if ([DateTime]::Now -ge $entry.nextRead) {
                try {
                    $propsTask = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]).Invoke($null, @($session.TryGetMediaPropertiesAsync()))
                    if ($propsTask.Wait(150) -and $propsTask.Result) { $entry.props = $propsTask.Result; $entry.title = [string]$entry.props.Title }
                } catch {}
                $entry.nextRead = [DateTime]::Now.AddMilliseconds($(if ($isSelected) { 1200 } else { 5000 }))
            }
            $sessionPlaying = $false
            try { $sessionPlaying = ($session.GetPlaybackInfo().PlaybackStatus.ToString() -eq 'Playing') } catch {}
            $summaries += @{ id = $entry.id; sourceApp = [string]$session.SourceAppUserModelId; title = $entry.title; playing = $sessionPlaying }
        }
        foreach ($key in @($script:mediaSessionEntries.Keys)) { if (-not $liveKeys.ContainsKey($key)) { $script:mediaSessionEntries.Remove($key) } }
        if (-not $selected -and -not $script:lockedMediaSession -and $summaries.Count -gt 0) { $selected = @($script:mediaSessionEntries.Values)[0] }
        if (-not $selected) { return @{ hasSession = $false; sessions = @($summaries); lockedSessionId = $script:lockedMediaSession } }
        $s = $selected.session
        $pb = $s.GetPlaybackInfo()
        $st = if ($pb) { $pb.PlaybackStatus.ToString() } else { '' }
        $sourceApp = ''
        try { $sourceApp = [string]$s.SourceAppUserModelId } catch {}
        $posSec = 0
        $durSec = 0
        try {
            $tl = $s.GetTimelineProperties()
            if ($tl) {
                $posSec = [Math]::Max(0, [Math]::Round($tl.Position.TotalSeconds))
                $durSec = [Math]::Max(0, [Math]::Round($tl.EndTime.TotalSeconds))
            }
        } catch {}
        $title = ''
        $artist = ''
        $cover = ''
        try {
            if ($selected.props) {
                $title = [string]$selected.props.Title
                $artist = [string]$selected.props.Artist
                $cover = Get-CoverDataUrl $selected.props.Thumbnail "$($selected.id)|$title|$artist|$($selected.props.AlbumTitle)"
            }
        } catch {}
        return @{
            hasSession = $true
            playing = ($st -eq 'Playing')
            title = $title
            artist = $artist
            sourceApp = $sourceApp
            positionSec = $posSec
            durationSec = $durSec
            cover = $cover
            albumName = if ($selected.props) { [string]$selected.props.AlbumTitle } else { '' }
            sessions = @($summaries)
            sessionId = $selected.id
            lockedSessionId = $script:lockedMediaSession
            canSeek = [bool]($pb -and $pb.Controls.IsPlaybackPositionEnabled)
            canPlayPause = [bool]($pb -and ($pb.Controls.IsPlayPauseToggleEnabled -or $pb.Controls.IsPlayEnabled -or $pb.Controls.IsPauseEnabled))
            canNext = [bool]($pb -and $pb.Controls.IsNextEnabled)
            canPrev = [bool]($pb -and $pb.Controls.IsPreviousEnabled)
        }
    } catch { return $null }
}

$script:pendingMediaCommands = New-Object System.Collections.Generic.List[object]

function Write-MediaCommandResponse([string]$id, [bool]$ok, [string]$reason) {
    $response = @{ channel = 'media-command'; id = $id; ok = $ok; reason = $reason }
    [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
}

function Flush-PendingMediaCommands {
    if (-not $script:pendingMediaCommands -or $script:pendingMediaCommands.Count -eq 0) { return }
    $now = [DateTime]::UtcNow
    for ($i = $script:pendingMediaCommands.Count - 1; $i -ge 0; $i--) {
        $item = $script:pendingMediaCommands[$i]
        $done = $false
        $ok = $false
        $reason = 'unsupported'
        if ($item.task.IsCompleted) {
            $done = $true
            try {
                if ($item.task.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion -and $item.task.Result) {
                    $ok = $true
                    $reason = ''
                }
            } catch { $reason = 'failed' }
        } elseif (($now - $item.startedAt).TotalMilliseconds -ge 1800) {
            $done = $true
            $reason = 'timeout'
        }
        if ($done) {
            $script:pendingMediaCommands.RemoveAt($i)
            Write-MediaCommandResponse $item.id $ok $reason
            foreach ($entry in @($script:mediaSessionEntries.Values)) { $entry.nextRead = [DateTime]::MinValue }
            $script:lastGsmtcPoll = [DateTime]::MinValue
            $script:lastMediaSig = ''
        }
    }
}

function Invoke-MediaCommand($command) {
    $cmdId = [string]$command.id
    try {
        if ($command.op -eq 'select') {
            $requested = [string]$command.sessionId
            $exists = @($script:mediaSessionEntries.Values | Where-Object { $_.id -eq $requested }).Count -gt 0
            if (-not $requested -or $exists) {
                $script:lockedMediaSession = $requested
                foreach ($entry in @($script:mediaSessionEntries.Values)) { $entry.nextRead = [DateTime]::MinValue }
                $script:lastGsmtcPoll = [DateTime]::MinValue
                $script:lastMediaSig = ''
                Write-MediaCommandResponse $cmdId $true ''
            } else {
                Write-MediaCommandResponse $cmdId $false 'no-session'
            }
            return
        }
        $entry = @($script:mediaSessionEntries.Values | Where-Object { $_.id -eq [string]$command.sessionId }) | Select-Object -First 1
        if (-not $entry) {
            Write-MediaCommandResponse $cmdId $false 'no-session'
            return
        }
        $s = $entry.session
        $operation = $null
        switch ([string]$command.op) {
            'seek' { $operation = $s.TryChangePlaybackPositionAsync([int64]([Math]::Max(0,[double]$command.positionSec) * 10000000)) }
            'mediaPlayPause' {
                $pb = $s.GetPlaybackInfo()
                if (-not $pb) { $operation = $null }
                elseif ($pb.Controls.IsPlayPauseToggleEnabled) { $operation = $s.TryTogglePlayPauseAsync() }
                elseif ($pb.PlaybackStatus.ToString() -eq 'Playing') { $operation = $s.TryPauseAsync() }
                else { $operation = $s.TryPlayAsync() }
            }
            'mediaNext' { $operation = $s.TrySkipNextAsync() }
            'mediaPrev' { $operation = $s.TrySkipPreviousAsync() }
        }
        if (-not $operation) {
            Write-MediaCommandResponse $cmdId $false 'unsupported'
            return
        }
        $task = $asTaskGeneric.MakeGenericMethod([bool]).Invoke($null, @($operation))
        if ($script:pendingMediaCommands.Count -ge 12) {
            Write-MediaCommandResponse $cmdId $false 'busy'
            return
        }
        $script:pendingMediaCommands.Add([pscustomobject]@{
            id = $cmdId
            task = $task
            startedAt = [DateTime]::UtcNow
        })
        Flush-PendingMediaCommands
    } catch {
        Write-MediaCommandResponse $cmdId $false 'failed'
    }
}
$mediaCommandRead = $null
$mediaCommandReader = $null
# Console.In is a synchronized reader whose ReadLineAsync can block synchronously.
# A dedicated StreamReader preserves asynchronous reads from the redirected pipe.
try { $mediaCommandReader = [IO.StreamReader]::new([Console]::OpenStandardInput(), [Text.UTF8Encoding]::new($false)); $mediaCommandRead = $mediaCommandReader.ReadLineAsync() } catch {}
function Match-ToastTarget([string]$appName, [string]$aumid) {
    foreach ($t in @($targetApps)) {
        if (-not $t) { continue }
        if ($t.id -eq 'wechat' -and ($appName -match '(企业微信|WXWork|WeCom)' -or $aumid -match '(WXWork|WeCom)')) {
            continue
        }
        foreach ($term in @($t.aumidTerms)) {
            if (-not $term) { continue }
            if ($term.Length -le 3 -and $term -match '^[A-Za-z0-9]+$') {
                if ($aumid -match "(?:^|[^A-Za-z0-9])$([regex]::Escape($term))(?:$|[^A-Za-z0-9])") { return $t }
            } elseif ($aumid -match [regex]::Escape($term)) {
                return $t
            }
        }
        foreach ($term in @($t.titleTerms)) {
            if (-not $term) { continue }
            if ($term.Length -le 3 -and $term -match '^[A-Za-z0-9]+$') {
                if ($appName -match "(?:^|[^A-Za-z0-9])$([regex]::Escape($term))(?:$|[^A-Za-z0-9])") { return $t }
            } elseif ($appName -match [regex]::Escape($term)) {
                return $t
            }
        }
    }
    return $null
}

$audioSpecs = if ($enableNotify) { @($targetApps | ForEach-Object { "$($_.id)`t$($_.name)`t$(($_.exes) -join '|')" }) } else { @() }

$readyJson = @{
    channel = 'notify'
    status = 'ready'
    shellHook = $shellHookReady
    toast = $toastReady
    audio = $audioReady
    media = $enableMedia
    mediaGsmtc = ($null -ne $gsmtcMgr)
    appCount = if ($enableNotify) { @($targetApps).Count } else { 0 }
} | ConvertTo-Json -Compress
[Console]::Out.WriteLine($readyJson)
[Console]::Out.Flush()

# Reclaim temporary memory created during Add-Type compilation / WinRT warmup
try { [GC]::Collect(); [GC]::WaitForPendingFinalizers() } catch {}

$lastMediaSig = ''
$lastCoverSentKey = $null
$lastMediaSound = [DateTime]::MinValue
$lastParentCheck = [DateTime]::MinValue
$lastMediaAudioPoll = [DateTime]::MinValue
$lastGsmtcPoll = [DateTime]::MinValue
$lastNotifyAudioPoll = [DateTime]::MinValue
$lastToastPoll = [DateTime]::MinValue
$pendingToast = $null
$lastToastSigByApp = @{}
$lastFlashByApp = @{}
$lastAudioByApp = @{}

try {
    while ($true) {
        $now = [DateTime]::UtcNow

        if ($ParentPid -gt 0 -and ($now - $lastParentCheck).TotalMilliseconds -ge 2000) {
            $lastParentCheck = $now
            try { [System.Diagnostics.Process]::GetProcessById($ParentPid) | Out-Null } catch { break }
        }

        # 1) Notify Channel 0: Pure event-driven Shell Hook drain
        if ($enableNotify -and $shellHookReady) {
            try {
                $events = [UnifiedShellHook]::Drain()
                foreach ($ev in $events) {
                    $evAppId = if ($ev.AppId) { [string]$ev.AppId } else { 'wechat' }
                    $evAppName = if ($ev.AppName) { [string]$ev.AppName } else { '微信' }
                    if ($ev.Kind -eq 'flash') {
                        $lastFlashByApp[$evAppId] = $now
                        $obj = @{
                            channel = 'notify'
                            appId = $evAppId
                            appName = $evAppName
                            count = 1
                            latestId = $ev.TsMs
                            title = $evAppName
                            body = '收到新消息'
                            source = 'flash'
                            pid = $ev.Pid
                            hwnd = $ev.Hwnd
                            cls = $ev.Cls
                        } | ConvertTo-Json -Compress
                        [Console]::Out.WriteLine($obj)
                        [Console]::Out.Flush()
                    } elseif ($ev.Kind -eq 'activated') {
                        $obj = @{
                            channel = 'notify'
                            appId = $evAppId
                            appName = $evAppName
                            event = 'activated'
                            source = 'flash'
                            pid = $ev.Pid
                            hwnd = $ev.Hwnd
                            cls = $ev.Cls
                            latestId = $ev.TsMs
                        } | ConvertTo-Json -Compress
                        [Console]::Out.WriteLine($obj)
                        [Console]::Out.Flush()
                    }
                }
            } catch {}
        }

        # 2) Notify Channel 2: Per-app CoreAudio fallback (600ms, cached session manager + pid map)
        if ($enableNotify -and $audioReady -and $audioSpecs.Count -gt 0 -and ($now - $lastNotifyAudioPoll).TotalMilliseconds -ge 600) {
            $lastNotifyAudioPoll = $now
            try {
                $hits = [UnifiedAudioProbe]::GetAppPeaks([string[]]$audioSpecs)
                foreach ($hit in @($hits)) {
                    if (-not $hit -or -not $hit.AppId) { continue }
                    $lf = if ($lastFlashByApp.ContainsKey($hit.AppId)) { $lastFlashByApp[$hit.AppId] } else { [DateTime]::MinValue }
                    $la = if ($lastAudioByApp.ContainsKey($hit.AppId)) { $lastAudioByApp[$hit.AppId] } else { [DateTime]::MinValue }
                    if (($now - $lf).TotalMilliseconds -gt 6000 -and ($now - $la).TotalMilliseconds -gt 1400) {
                        $lastAudioByApp[$hit.AppId] = $now
                        $id = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                        $obj = @{
                            channel = 'notify'
                            appId = [string]$hit.AppId
                            appName = [string]$hit.AppName
                            count = 1
                            latestId = $id
                            title = [string]$hit.AppName
                            body = '收到新消息'
                            source = 'audio'
                            pid = $hit.Pid
                        } | ConvertTo-Json -Compress
                        [Console]::Out.WriteLine($obj)
                        [Console]::Out.Flush()
                    }
                }
            } catch {}
        }

        # 3) Notify Channel 1: Windows Toast check (5000ms fallback; ShellHook handles instant muted alerts)
        # Never wait on Toast here: this loop also services playback commands and parent exit.
        if ($enableNotify -and $toastReady -and -not $pendingToast -and ($now - $lastToastPoll).TotalMilliseconds -ge 5000) {
            $lastToastPoll = $now
            try {
                $op = $listener.GetNotificationsAsync([Windows.UI.Notifications.NotificationKinds]::Toast)
                $pendingToast = $toastAsTask.Invoke($null, @($op))
            } catch {} finally { $op = $null }
        }
        if ($pendingToast -and $pendingToast.IsCompleted) {
            try {
                $notifs = $pendingToast.GetAwaiter().GetResult()
                $byApp = @{}
                foreach ($n in $notifs) {
                    if (-not $n) { continue }
                    $appName = ''
                    try { $appName = [string]$n.AppInfo.DisplayInfo.DisplayName } catch {}
                    $aumid = ''
                    try { $aumid = [string]$n.AppInfo.AppUserModelId } catch {}
                    $matched = Match-ToastTarget $appName $aumid
                    if (-not $matched) { continue }
                    $aid = [string]$matched.id
                    if (-not $byApp.ContainsKey($aid)) {
                        $byApp[$aid] = @{
                            appId = $aid
                            appName = [string]$matched.name
                            count = 0
                            latestId = [int64]0
                            latestTitle = ''
                            latestBody = ''
                        }
                    }
                    $bucket = $byApp[$aid]
                    $bucket.count++
                    $id = [int64]$n.Id
                    if ($id -ge $bucket.latestId) {
                        $bucket.latestId = $id
                        try {
                            $binding = $n.Notification.Visual.GetBinding('ToastGeneric')
                            if ($binding) {
                                $texts = @($binding.GetTextElements() | ForEach-Object { [string]$_.Text })
                                if ($texts.Count -ge 1) { $bucket.latestTitle = ShortText $texts[0] 24 }
                                if ($texts.Count -ge 2) { $bucket.latestBody = ShortText $texts[1] 40 }
                            }
                        } catch {}
                    }
                }
                foreach ($aid in @($byApp.Keys)) {
                    $bucket = $byApp[$aid]
                    $sig = "$($bucket.count)|$($bucket.latestId)"
                    $prevSig = if ($lastToastSigByApp.ContainsKey($aid)) { $lastToastSigByApp[$aid] } else { '' }
                    if ($sig -ne $prevSig) {
                        $lastToastSigByApp[$aid] = $sig
                        if ($bucket.count -gt 0) {
                            $obj = @{
                                channel = 'notify'
                                appId = $bucket.appId
                                appName = $bucket.appName
                                count = $bucket.count
                                latestId = $bucket.latestId
                                title = if ($bucket.latestTitle) { $bucket.latestTitle } else { $bucket.appName }
                                body = if ($bucket.latestBody) { $bucket.latestBody } else { '收到新消息' }
                                source = 'toast'
                            } | ConvertTo-Json -Compress
                            [Console]::Out.WriteLine($obj)
                            [Console]::Out.Flush()
                        }
                    }
                }
            } catch {} finally {
                $pendingToast = $notifs = $n = $binding = $texts = $byApp = $bucket = $null
            }
        }

        # 4) Media Channel: cached master peak (600ms) + GSMTC (1500ms)
        Flush-PendingMediaCommands
        if ($mediaCommandRead -and $mediaCommandRead.IsCompleted) {
            try {
                $line = $mediaCommandRead.Result
                if ($null -ne $line) {
                    if ($line.Length -lt 4096) { $command = $line | ConvertFrom-Json; if ($command.id) { Invoke-MediaCommand $command } }
                    $mediaCommandRead = $mediaCommandReader.ReadLineAsync()
                } else { $mediaCommandRead = $null }
            } catch { $mediaCommandRead = $mediaCommandReader.ReadLineAsync() }
        }
        if ($enableMedia -and ($now - $lastMediaAudioPoll).TotalMilliseconds -ge 600) {
            $lastMediaAudioPoll = $now
            if ($audioReady) {
                $peak = [UnifiedAudioProbe]::GetMasterPeak()
                if ($peak -gt 0.0015) { $lastMediaSound = $now }
            }
            $audioActive = (($now - $lastMediaSound).TotalMilliseconds -lt 1800)

            if (($now - $lastGsmtcPoll).TotalMilliseconds -ge 1500) {
                $lastGsmtcPoll = $now
                $g = Get-GsmtcInfo
                $script:cachedG = $g
            }
            $cg = $script:cachedG
            $playing = $audioActive
            $title = ''
            $artist = ''
            $sourceApp = ''
            $posSec = 0
            $durSec = 0
            $coverKey = ''
            if ($cg -and $cg.hasSession) {
                $playing = $cg.playing
                $title = $cg.title
                $artist = $cg.artist
                $sourceApp = $cg.sourceApp
                $posSec = $cg.positionSec
                $durSec = $cg.durationSec
                # A thumbnail may only become available after the track is already paused.
                $coverKey = "$($cg.sessionId)|$title|$artist|$($cg.albumName)|$([bool]$cg.cover)"
            }
            if ($cg -and $cg.lockedSessionId -and -not $cg.hasSession) { $playing = $false }
            $sessionsSig = if ($cg) { @($cg.sessions) | ConvertTo-Json -Compress -Depth 4 } else { '' }
            $sig = "$playing|$title|$artist|$sourceApp|$posSec|$durSec|$coverKey|$sessionsSig|$($cg.lockedSessionId)|$($cg.canSeek)|$($cg.canPlayPause)|$($cg.canNext)|$($cg.canPrev)"
            if ($sig -cne $lastMediaSig) {
                $lastMediaSig = $sig
                $sessionList = @()
                if ($cg) { $sessionList = @($cg.sessions | Where-Object { $_ }) }
                $msg = @{
                    channel = 'media'
                    playing = [bool]$playing
                    title = [string]$title
                    artist = [string]$artist
                    sourceApp = [string]$sourceApp
                    positionSec = [int]$posSec
                    durationSec = [int]$durSec
                    hasSession = [bool]($cg -and $cg.hasSession)
                    sessionId = if ($cg) { [string]$cg.sessionId } else { '' }
                    lockedSessionId = if ($cg) { [string]$cg.lockedSessionId } else { '' }
                    sessions = $sessionList
                    albumName = if ($cg) { [string]$cg.albumName } else { '' }
                    canSeek = [bool]($cg -and $cg.canSeek)
                    canPlayPause = [bool]($cg -and $cg.canPlayPause)
                    canNext = [bool]($cg -and $cg.canNext)
                    canPrev = [bool]($cg -and $cg.canPrev)
                }
                if ($coverKey -cne $lastCoverSentKey) {
                    $lastCoverSentKey = $coverKey
                    $msg.cover = if ($cg -and $cg.cover) { [string]$cg.cover } else { '' }
                }
                [Console]::Out.WriteLine(($msg | ConvertTo-Json -Compress -Depth 5))
                [Console]::Out.Flush()
            }
        }

        Start-Sleep -Milliseconds 200
    }
} finally {
    if ($audioReady) {
        try { [UnifiedAudioProbe]::Dispose() } catch {}
    }
}
