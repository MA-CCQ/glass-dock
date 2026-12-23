param([string]$IconDir = '')
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$script:iconExtractorReady = $false

function Init-IconExtractor {
  if ($script:iconExtractorReady) { return }
  $script:iconExtractorReady = $true
  Add-Type -AssemblyName System.Drawing -ErrorAction SilentlyContinue
  $cs = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class TrayShellIcon {
  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; public SIZE(int c, int y) { cx = c; cy = y; } }
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItemImageFactory { void GetImage(SIZE size, int flags, out IntPtr phbm); }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  private static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory factory);
  [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr h);
  [DllImport("gdi32.dll")] private static extern int GetDIBits(IntPtr hdc, IntPtr hbm, uint start, uint lines, IntPtr bits, ref BITMAPINFO bmi, uint usage);
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr h, IntPtr hdc);

  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER { public uint biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount; public uint biCompression; public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter; public uint biClrUsed; public uint biClrImportant; }
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO { public BITMAPINFOHEADER h; public uint c1, c2, c3; }

  public static bool Save(string path, string outFile, int size) {
    IntPtr hbm = IntPtr.Zero;
    try {
      IShellItemImageFactory f;
      var iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
      SHCreateItemFromParsingName(path, IntPtr.Zero, iid, out f);
      f.GetImage(new SIZE(size, size), 0x4, out hbm);
      if (hbm == IntPtr.Zero) return false;

      var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
      var bd = bmp.LockBits(new Rectangle(0, 0, size, size), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      var bi = new BITMAPINFO();
      bi.h.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
      bi.h.biWidth = size; bi.h.biHeight = -size; bi.h.biPlanes = 1; bi.h.biBitCount = 32; bi.h.biCompression = 0;
      IntPtr hdc = GetDC(IntPtr.Zero);
      GetDIBits(hdc, hbm, 0, (uint)size, bd.Scan0, ref bi, 0);
      ReleaseDC(IntPtr.Zero, hdc);
      for (int y = 0; y < size; y++) {
        IntPtr row = (IntPtr)((long)bd.Scan0 + y * bd.Stride);
        for (int x = 0; x < size; x++) {
          int o = x * 4;
          int b = Marshal.ReadByte(row, o), g = Marshal.ReadByte(row, o + 1), r = Marshal.ReadByte(row, o + 2), a = Marshal.ReadByte(row, o + 3);
          if (a > 0 && a < 255) { r = Math.Min(255, r * 255 / a); g = Math.Min(255, g * 255 / a); b = Math.Min(255, b * 255 / a); }
          else if (a == 0) { r = g = b = 0; }
          Marshal.WriteByte(row, o, (byte)b); Marshal.WriteByte(row, o + 1, (byte)g); Marshal.WriteByte(row, o + 2, (byte)r);
        }
      }
      bmp.UnlockBits(bd);
      bmp.Save(outFile, ImageFormat.Png);
      bmp.Dispose();
      return true;
    } catch { return false; }
    finally { if (hbm != IntPtr.Zero) DeleteObject(hbm); }
  }
}
'@
  try { Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Drawing -ErrorAction SilentlyContinue } catch {}
}

if ($IconDir -and -not (Test-Path $IconDir)) {
  New-Item -ItemType Directory -Force -Path $IconDir | Out-Null
}

function Ensure-TrayIcon([string]$base, [string]$exePath) {
  if (-not $IconDir -or -not $exePath) { return '' }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $key = [Text.Encoding]::UTF8.GetBytes($exePath.ToLowerInvariant())
    $safe = [BitConverter]::ToString($sha.ComputeHash($key)).Replace('-', '').ToLowerInvariant()
  } finally { $sha.Dispose() }
  $outPng = Join-Path $IconDir ("tray_" + $safe + ".png")
  # 已缓存直接命中，跳过 C# 编译，耗时 0ms
  if (Test-Path $outPng) { return $outPng }
  if (-not (Test-Path $exePath)) { return '' }

  Init-IconExtractor
  $src = $exePath
  $dir = Split-Path $exePath -Parent
  if ($base -eq 'onenotem') {
    $mainOneNote = Join-Path $dir 'ONENOTE.EXE'
    if (Test-Path $mainOneNote) { $src = $mainOneNote }
  } elseif ($base -eq 'phoneexperiencehost') {
    $plIco = Join-Path $dir 'PhoneLinkIcon.ico'
    if (Test-Path $plIco) { $src = $plIco }
  }

  try {
    if ([TrayShellIcon]::Save($src, $outPng, 64)) { return $outPng }
  } catch {}
  try {
    $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($src)
    if ($ico) {
      $bmp = $ico.ToBitmap()
      $bmp.Save($outPng, [System.Drawing.Imaging.ImageFormat]::Png)
      $bmp.Dispose()
      $ico.Dispose()
      return $outPng
    }
  } catch {}
  return ''
}

$knownFolders = @{
  '{6D809377-6AF0-444B-8957-A3773F02200E}' = $env:ProgramFiles
  '{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}' = ${env:ProgramFiles(x86)}
  '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}' = (Join-Path $env:SystemRoot 'System32')
  '{F38BF404-1D43-42F2-9305-67DE0B28FC23}' = $env:SystemRoot
  '{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}' = $env:LOCALAPPDATA
  '{3EB685DB-65F9-4CF6-A03A-E3EF65729F3D}' = $env:APPDATA
  '{5E6C858F-0E22-4760-9AFE-EA3317B67173}' = $env:USERPROFILE
  '{62AB5D82-FDC1-4DC3-A9DD-070D1D495D97}' = $env:ProgramData
  '{905E63B6-C1BF-494E-B29C-65B732D3D21A}' = $env:ProgramFiles
}

function Resolve-KnownPath([string]$raw) {
  if (-not $raw) { return '' }
  foreach ($k in $knownFolders.Keys) {
    if ($raw.StartsWith($k, [System.StringComparison]::OrdinalIgnoreCase)) {
      $rep = $knownFolders[$k]
      if ($rep) { return $rep + $raw.Substring($k.Length) }
    }
  }
  return $raw
}

$exclude = @(
  'explorer','electron','msedge','chrome','firefox','code','antigravity',
  'officeclicktorun','shellexperiencehost','searchhost','startmenuexperiencehost',
  'textinputhost','applicationframehost','runtimebroker','dwm','ctfmon','argus-admin'
)

$runningByName = @{}
# Only read ProcessName and Id here; reading .Path for every process takes 4-6 seconds.
Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
  $bn = $_.ProcessName.ToLower()
  if (-not $runningByName.ContainsKey($bn)) {
    $runningByName[$bn] = @{ pid = $_.Id; pids = [Collections.Generic.List[int]]::new() }
  }
  $runningByName[$bn].pids.Add($_.Id)
}

$seen = @{}
$result = @()

Get-ChildItem 'HKCU:\Control Panel\NotifyIconSettings' -ErrorAction SilentlyContinue | ForEach-Object {
  $prop = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
  $rawExe = [string]$prop.ExecutablePath
  if (-not $rawExe) { return }
  $base = [System.IO.Path]::GetFileNameWithoutExtension($rawExe).ToLower()
  if (-not $base -or $exclude -contains $base) { return }
  if (-not $runningByName.ContainsKey($base)) { return }

  # Only use an unambiguous numeric icon ID. Zero is a valid ID.
  if ($seen.ContainsKey($base)) {
    $seen[$base].multipleIcons = $true
    return
  }
  $info = $runningByName[$base]
  $resolved = Resolve-KnownPath $rawExe
  if (-not $resolved -or -not (Test-Path -LiteralPath $resolved)) {
    foreach ($candPid in $info.pids) {
      try {
        $candPath = (Get-Process -Id $candPid -ErrorAction Stop).Path
        if ($candPath -and (Test-Path -LiteralPath $candPath)) { $resolved = $candPath; break }
      } catch {}
    }
  }
  $tip = ([string]$prop.InitialTooltip).Trim()
  $tipLine = if ($tip) { ($tip -split "[\r\n]+")[0].Trim() } else { '' }
  $iconFile = Ensure-TrayIcon $base $resolved

  $item = [PSCustomObject]@{
    base = $base
    exeName = [System.IO.Path]::GetFileName($rawExe)
    path = $resolved
    iconFile = $iconFile
    tip = $tipLine
    pid = $info.pid
    pids = $info.pids.ToArray()
    uid = $prop.UID
    multipleIcons = $false
  }
  $seen[$base] = $item
  $result += $item
}

$result = $result | Sort-Object base
if ($result.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($result) -Compress }
