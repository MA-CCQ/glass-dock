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
$hasDrawing = $false
try {
  Add-Type -AssemblyName System.Drawing -ErrorAction Stop
  $hasDrawing = $true
} catch {}
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
  [Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
  $t = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]).Invoke($null, @([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()))
  if ($t.Wait(2500)) { $gsmtcMgr = $t.Result }
} catch {}

$script:lastCoverKey = ''
$script:lastCoverData = ''

function Get-CoverDataUrl($thumbRef, $cacheKey) {
  if (-not $cacheKey) { return '' }
  if ($cacheKey -eq $script:lastCoverKey -and $script:lastCoverData) { return $script:lastCoverData }
  if ($cacheKey -ne $script:lastCoverKey) {
    $script:lastCoverKey = $cacheKey
    $script:lastCoverData = ''
  }
  if (-not $thumbRef -or -not $asTaskGeneric) { return '' }
  try {
    $stTask = $asTaskGeneric.MakeGenericMethod([Windows.Storage.Streams.IRandomAccessStreamWithContentType]).Invoke($null, @($thumbRef.OpenReadAsync()))
    if (-not $stTask.Wait(900) -or -not $stTask.Result) { return '' }
    $winrtStream = $stTask.Result
    $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($winrtStream)
    $ms = New-Object System.IO.MemoryStream
    $netStream.CopyTo($ms)
    $netStream.Dispose()
    $winrtStream.Dispose()
    if ($ms.Length -le 0) { $ms.Dispose(); return '' }
    if ($hasDrawing) {
      $ms.Position = 0
      $img = [System.Drawing.Image]::FromStream($ms)
      $bmp = New-Object System.Drawing.Bitmap(96, 96)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.DrawImage($img, 0, 0, 96, 96)
      $outMs = New-Object System.IO.MemoryStream
      $bmp.Save($outMs, [System.Drawing.Imaging.ImageFormat]::Jpeg)
      $b64 = [Convert]::ToBase64String($outMs.ToArray())
      $outMs.Dispose(); $g.Dispose(); $bmp.Dispose(); $img.Dispose(); $ms.Dispose()
      $script:lastCoverData = "data:image/jpeg;base64,$b64"
      return $script:lastCoverData
    }
    $b64 = [Convert]::ToBase64String($ms.ToArray())
    $ms.Dispose()
    $script:lastCoverData = "data:image/jpeg;base64,$b64"
    return $script:lastCoverData
  } catch { return '' }
}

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
      $pt = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]).Invoke($null, @($s.TryGetMediaPropertiesAsync()))
      if ($pt.Wait(800) -and $pt.Result) {
        $title = [string]$pt.Result.Title
        $artist = [string]$pt.Result.Artist
        $cover = Get-CoverDataUrl $pt.Result.Thumbnail "$title|$artist"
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
    }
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
  $sourceApp = ''
  $posSec = 0
  $durSec = 0
  $cover = ''
  if ($cg -and $cg.hasSession) {
    $playing = ($cg.playing -or $audioActive)
    $title = $cg.title
    $artist = $cg.artist
    $sourceApp = $cg.sourceApp
    $posSec = $cg.positionSec
    $durSec = $cg.durationSec
    $cover = $cg.cover
  }

  $payload = @{
    playing = [bool]$playing
    title = [string]$title
    artist = [string]$artist
    sourceApp = [string]$sourceApp
    positionSec = [int]$posSec
    durationSec = [int]$durSec
    cover = [string]$cover
  } | ConvertTo-Json -Compress

  if ($payload -ne $lastJson) {
    $lastJson = $payload
    [Console]::Out.WriteLine($payload)
    [Console]::Out.Flush()
  }

  Start-Sleep -Milliseconds 400
}
