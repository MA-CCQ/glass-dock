param([int]$ParentPid = 0)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class GlassAudioPeak {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumerator {}

  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
  }

  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
  }

  [Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioMeterInformation {
    int GetPeakValue(out float pfPeak);
  }

  public static float GetPeak() {
    try {
      var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
      IMMDevice dev;
      enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
      Guid iid = typeof(IAudioMeterInformation).GUID;
      object obj;
      dev.Activate(ref iid, 23, IntPtr.Zero, out obj);
      var meter = (IAudioMeterInformation)obj;
      float peak = 0;
      meter.GetPeakValue(out peak);
      return peak;
    } catch { return -1f; }
  }
}
"@ -ErrorAction SilentlyContinue

$gsmtcMgr = $null
$asTaskGeneric = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
  $t = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]).Invoke($null, @([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()))
  if ($t.Wait(2500)) { $gsmtcMgr = $t.Result }
} catch {}

function Get-GsmtcInfo {
  if (-not $gsmtcMgr -or -not $asTaskGeneric) { return $null }
  try {
    $s = $gsmtcMgr.GetCurrentSession()
    if (-not $s) {
      $all = $gsmtcMgr.GetSessions()
      if ($all -and $all.Count -gt 0) { $s = $all[0] }
    }
    if (-not $s) { return $null }
    $pb = $s.GetPlaybackInfo()
    $st = if ($pb) { $pb.PlaybackStatus.ToString() } else { '' }
    $title = ''
    $artist = ''
    try {
      $pt = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]).Invoke($null, @($s.TryGetMediaPropertiesAsync()))
      if ($pt.Wait(800) -and $pt.Result) {
        $title = [string]$pt.Result.Title
        $artist = [string]$pt.Result.Artist
      }
    } catch {}
    return @{ hasSession = $true; playing = ($st -eq 'Playing'); title = $title; artist = $artist }
  } catch { return $null }
}

$lastSound = [DateTime]::MinValue
$lastJson = ''
$tick = 0

while ($true) {
  $tick++
  if ($ParentPid -gt 0 -and ($tick % 5 -eq 0)) {
    try { [System.Diagnostics.Process]::GetProcessById($ParentPid) | Out-Null } catch { break }
  }

  $peak = [GlassAudioPeak]::GetPeak()
  if ($peak -gt 0.0015) { $lastSound = [DateTime]::UtcNow }
  $audioActive = (([DateTime]::UtcNow - $lastSound).TotalMilliseconds -lt 1400)

  $g = if ($tick % 2 -eq 1) { Get-GsmtcInfo } else { $null }
  if ($g) {
    $script:cachedG = $g
  }
  $cg = $script:cachedG

  $playing = $audioActive
  $title = ''
  $artist = ''
  if ($cg -and $cg.hasSession) {
    $playing = ($cg.playing -or $audioActive)
    $title = $cg.title
    $artist = $cg.artist
  }

  $payload = @{
    playing = [bool]$playing
    title = [string]$title
    artist = [string]$artist
  } | ConvertTo-Json -Compress

  if ($payload -ne $lastJson) {
    $lastJson = $payload
    [Console]::Out.WriteLine($payload)
    [Console]::Out.Flush()
  }

  Start-Sleep -Milliseconds 400
}
