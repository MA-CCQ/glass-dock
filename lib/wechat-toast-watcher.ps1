# Triple-channel read-only watcher for configurable chat/notification app unread alerts:
# 0. Windows Shell Hook (RegisterShellHookWindow -> HSHELL_FLASH / HSHELL_WINDOWACTIVATED):
#    works even when the target app is muted and emits no Windows Toast (same core approach as BrimDeck / Fuyu).
# 1. Windows Toast notifications (UserNotificationListener) when enabled.
# 2. CoreAudio session peak detection for target app notification sound (fallback).
# Never hooks/patches app memory and never reads chat databases.
param(
    [string]$AppsConfig = ''
)
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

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
if ($AppsConfig -and (Test-Path -LiteralPath $AppsConfig)) {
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

# ---- Channel 0: RegisterShellHookWindow (HSHELL_FLASH + HSHELL_WINDOWACTIVATED) ----
$shellHookReady = $false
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

public sealed class WxShellEvent {
    public string Kind;
    public string AppId;
    public string AppName;
    public uint Pid;
    public long Hwnd;
    public string Cls;
    public long TsMs;
}

public sealed class WxTargetApp {
    public string Id;
    public string Name;
    public string[] Exes;
    public string[] TitleTerms;
}

public static class WxShellHook {
    private const int HSHELL_WINDOWACTIVATED = 4;
    private const int HSHELL_FLASH = 0x8006;
    private const int HSHELL_RUDEAPPACTIVATED = 0x8004;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint WS_POPUP = 0x80000000;
    private const uint WS_EX_TOOLWINDOW = 0x00000080;
    private const uint WS_EX_NOACTIVATE = 0x08000000;
    // Fixed burst window from the FIRST flash (never sliding-reset):
    // WeChat 4.x emits ~4 flashes across 2-3s per message, so 5s merges one message without swallowing later bursts.
    private const int BURST_WINDOW_MS = 5000;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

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

    private static readonly ConcurrentQueue<WxShellEvent> _queue = new ConcurrentQueue<WxShellEvent>();
    private static readonly Dictionary<string, DateTime> _lastFlashByKey = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
    private static WxTargetApp[] _targets = new WxTargetApp[0];
    private static readonly WndProcDelegate _wndProc = WndProc; // GC-pinned
    private static uint _shellHookMsg;
    private static uint _selfPid;
    private static IntPtr _hwnd;
    private static bool _started;

    public static void SetTargets(WxTargetApp[] targets) {
        _targets = targets ?? new WxTargetApp[0];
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
                string cls = "DewDockWxShellHook_" + _selfPid;
                var wc = new WNDCLASSEXW {
                    cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEXW)),
                    lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc),
                    hInstance = hInst,
                    lpszClassName = cls
                };
                RegisterClassExW(ref wc);
                // Must be a top-level hidden popup window (NOT HWND_MESSAGE) to receive SHELLHOOK broadcasts.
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

    public static WxShellEvent[] Drain() {
        var list = new List<WxShellEvent>();
        WxShellEvent ev;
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

    private static WxTargetApp MatchTargetWindow(IntPtr hwnd, out uint pid) {
        pid = 0;
        if (hwnd == IntPtr.Zero) return null;
        WxTargetApp[] list = _targets;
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
                        WxTargetApp t = list[i];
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
        // Fallback when process image cannot be queried (e.g. privilege mismatch)
        var title = new StringBuilder(128);
        if (GetWindowTextW(hwnd, title, title.Capacity) > 0) {
            string txt = title.ToString().Trim();
            for (int i = 0; i < list.Length; i++) {
                WxTargetApp t = list[i];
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
                WxTargetApp target = MatchTargetWindow(lParam, out pid);
                if (target != null && !IsProcessForeground(lParam, pid)) {
                    string key = target.Id + ":" + pid;
                    DateTime now = DateTime.UtcNow;
                    DateTime burstStart;
                    bool isNewBurst = !_lastFlashByKey.TryGetValue(key, out burstStart)
                        || (now - burstStart).TotalMilliseconds >= BURST_WINDOW_MS;
                    if (isNewBurst) {
                        _lastFlashByKey[key] = now;
                        _queue.Enqueue(new WxShellEvent {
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
                WxTargetApp target = MatchTargetWindow(lParam, out pid);
                if (target != null && IsSubstantialVisibleWindow(lParam)) {
                    string cls = GetWinClass(lParam);
                    if (cls.IndexOf("ToolSaveBits", StringComparison.OrdinalIgnoreCase) < 0
                        && cls.IndexOf("TrayIcon", StringComparison.OrdinalIgnoreCase) < 0
                        && GetForegroundWindow() == lParam) {
                        _lastFlashByKey.Remove(target.Id + ":" + pid);
                        _queue.Enqueue(new WxShellEvent {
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
"@
    $csTargets = @()
    foreach ($t in @($targetApps)) {
        $obj = New-Object WxTargetApp
        $obj.Id = [string]$t.id
        $obj.Name = [string]$t.name
        $obj.Exes = [string[]]@($t.exes)
        $obj.TitleTerms = [string[]]@($t.titleTerms)
        $csTargets += $obj
    }
    [WxShellHook]::SetTargets([WxTargetApp[]]$csTargets)
    $shellHookReady = [WxShellHook]::Start()
} catch {}

# ---- Channel 1: Windows Toast (optional) ----
$toastReady = $false
$listener = $null
$genericAsTask = $null
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
    $listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
    $access = $listener.GetAccessStatus()
    if ($access -ne [Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus]::Denied) {
        $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
            $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
        })[0]
        $listType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]
        $genericAsTask = $asTask.MakeGenericMethod($listType)
        $toastReady = $true
    }
} catch {}

# ---- Channel 2: CoreAudio notification sound peak (fallback when unmuted) ----
$audioReady = $false
try {
    Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

[Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"), ComImport]
class WxMMDeviceEnumerator {}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWxMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IWxMMDevice device);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWxMMDevice {
    int Activate(ref Guid iid, int clsCtx, IntPtr actParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
}

[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWxAudioSessionManager2 {
    int GetAudioSessionControl(IntPtr g, uint f, out IntPtr c);
    int GetSimpleAudioVolume(IntPtr g, uint f, out IntPtr v);
    int GetSessionEnumerator(out IWxAudioSessionEnumerator e);
}

[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWxAudioSessionEnumerator {
    int GetCount(out int count);
    int GetSession(int index, out IWxAudioSessionControl2 session);
}

[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IWxAudioSessionControl2 {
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
interface IWxAudioMeterInformation {
    int GetPeakValue(out float peak);
}

public static class WxAudioProbe {
    public sealed class PeakHit {
        public string AppId;
        public string AppName;
        public uint Pid;
        public float Peak;
    }

    public static PeakHit[] GetAppPeaks(string[] specs) {
        if (specs == null || specs.Length == 0) return new PeakHit[0];
        var parsedIds = new string[specs.Length];
        var parsedNames = new string[specs.Length];
        var parsedExes = new string[specs.Length][];
        for (int i = 0; i < specs.Length; i++) {
            string[] parts = (specs[i] ?? "").Split('\t');
            parsedIds[i] = parts.Length > 0 ? parts[0] : "";
            parsedNames[i] = parts.Length > 1 ? parts[1] : parsedIds[i];
            parsedExes[i] = parts.Length > 2 && parts[2].Length > 0 ? parts[2].Split('|') : new string[0];
        }
        IWxMMDeviceEnumerator en = null;
        IWxMMDevice dev = null;
        IWxAudioSessionManager2 mgr = null;
        IWxAudioSessionEnumerator se = null;
        var bestByApp = new System.Collections.Generic.Dictionary<string, PeakHit>(StringComparer.OrdinalIgnoreCase);
        try {
            en = (IWxMMDeviceEnumerator)new WxMMDeviceEnumerator();
            if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) return new PeakHit[0];
            Guid iid = typeof(IWxAudioSessionManager2).GUID;
            object obj;
            if (dev.Activate(ref iid, 23, IntPtr.Zero, out obj) != 0 || obj == null) return new PeakHit[0];
            mgr = (IWxAudioSessionManager2)obj;
            if (mgr.GetSessionEnumerator(out se) != 0 || se == null) return new PeakHit[0];
            int count = 0;
            se.GetCount(out count);
            for (int i = 0; i < count; i++) {
                IWxAudioSessionControl2 ctrl = null;
                try {
                    if (se.GetSession(i, out ctrl) != 0 || ctrl == null) continue;
                    int state = 0;
                    ctrl.GetState(out state);
                    if (state != 1) continue; // Active only
                    uint pid = 0;
                    ctrl.GetProcessId(out pid);
                    if (pid == 0) continue;
                    string procName = "";
                    try { procName = Process.GetProcessById((int)pid).ProcessName; } catch {}
                    if (string.IsNullOrEmpty(procName)) continue;
                    string exeName = procName + ".exe";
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
                    string mid = parsedIds[matchedIdx];
                    string mname = parsedNames[matchedIdx];
                    IWxAudioMeterInformation meter = ctrl as IWxAudioMeterInformation;
                    if (meter != null) {
                        float peak = 0f;
                        if (meter.GetPeakValue(out peak) == 0 && peak > 0.015f) {
                            PeakHit prev;
                            if (!bestByApp.TryGetValue(mid, out prev) || peak > prev.Peak) {
                                bestByApp[mid] = new PeakHit {
                                    AppId = mid,
                                    AppName = mname,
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
            return new PeakHit[0];
        } finally {
            if (se != null) Marshal.ReleaseComObject(se);
            if (mgr != null) Marshal.ReleaseComObject(mgr);
            if (dev != null) Marshal.ReleaseComObject(dev);
            if (en != null) Marshal.ReleaseComObject(en);
        }
        var res = new PeakHit[bestByApp.Count];
        bestByApp.Values.CopyTo(res, 0);
        return res;
    }
}
"@
    $audioReady = $true
} catch {}

function ShortText([string]$s, [int]$maxLen) {
    if (-not $s) { return '' }
    $t = ($s -replace '[\r\n\t]+', ' ').Trim()
    if ($t.Length -gt $maxLen) { return $t.Substring(0, $maxLen - 1) + '…' }
    return $t
}

if (-not $shellHookReady -and -not $toastReady -and -not $audioReady) {
    [Console]::Out.WriteLine('{"error":"unsupported"}')
    [Console]::Out.Flush()
    exit 0
}

$audioSpecs = @($targetApps | ForEach-Object { "$($_.id)`t$($_.name)`t$(($_.exes) -join '|')" })

$readyJson = @{
    status = 'ready'
    shellHook = $shellHookReady
    toast = $toastReady
    audio = $audioReady
    appCount = @($targetApps).Count
} | ConvertTo-Json -Compress
[Console]::Out.WriteLine($readyJson)
[Console]::Out.Flush()

$lastToastSigByApp = @{}
$lastToastPoll = [DateTime]::MinValue
$lastFlashByApp = @{}
$lastAudioByApp = @{}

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

while ($true) {
    $now = [DateTime]::UtcNow

    # Channel 0: Shell Hook events (HSHELL_FLASH / HSHELL_WINDOWACTIVATED)
    if ($shellHookReady) {
        try {
            $events = [WxShellHook]::Drain()
            foreach ($ev in $events) {
                $evAppId = if ($ev.AppId) { [string]$ev.AppId } else { 'wechat' }
                $evAppName = if ($ev.AppName) { [string]$ev.AppName } else { '微信' }
                if ($ev.Kind -eq 'flash') {
                    $lastFlashByApp[$evAppId] = $now
                    $obj = @{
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

    # Channel 2: CoreAudio peak fallback (per-app suppressed when flash already fired recently)
    if ($audioReady -and $audioSpecs.Count -gt 0) {
        try {
            $hits = [WxAudioProbe]::GetAppPeaks([string[]]$audioSpecs)
            foreach ($hit in @($hits)) {
                if (-not $hit -or -not $hit.AppId) { continue }
                $lf = if ($lastFlashByApp.ContainsKey($hit.AppId)) { $lastFlashByApp[$hit.AppId] } else { [DateTime]::MinValue }
                $la = if ($lastAudioByApp.ContainsKey($hit.AppId)) { $lastAudioByApp[$hit.AppId] } else { [DateTime]::MinValue }
                if (($now - $lf).TotalMilliseconds -gt 6000 -and ($now - $la).TotalMilliseconds -gt 1400) {
                    $lastAudioByApp[$hit.AppId] = $now
                    $id = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                    $obj = @{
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

    # Channel 1: Windows Toast check (every 1500ms)
    if ($toastReady -and ($now - $lastToastPoll).TotalMilliseconds -ge 1500) {
        $lastToastPoll = $now
        try {
            $op = $listener.GetNotificationsAsync([Windows.UI.Notifications.NotificationKinds]::Toast)
            $task = $genericAsTask.Invoke($null, @($op))
            $notifs = $task.GetAwaiter().GetResult()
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
        } catch {}
    }

    Start-Sleep -Milliseconds 150
}
