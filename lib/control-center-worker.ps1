param([int]$ParentPid = 0)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class GlassMasterAudio {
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

  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr p);
    int UnregisterControlChangeNotify(IntPtr p);
    int GetChannelCount(out uint c);
    int SetMasterVolumeLevel(float lvl, ref Guid g);
    int SetMasterVolumeLevelScalar(float lvl, ref Guid g);
    int GetMasterVolumeLevel(out float lvl);
    int GetMasterVolumeLevelScalar(out float lvl);
    int SetChannelVolumeLevel(uint i, float lvl, ref Guid g);
    int SetChannelVolumeLevelScalar(uint i, float lvl, ref Guid g);
    int GetChannelVolumeLevel(uint i, out float lvl);
    int GetChannelVolumeLevelScalar(uint i, out float lvl);
    int SetMute(bool m, ref Guid g);
    int GetMute(out bool m);
  }

  static IAudioEndpointVolume GetEndpoint() {
    var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
    IMMDevice dev;
    enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    object obj;
    dev.Activate(ref iid, 23, IntPtr.Zero, out obj);
    return (IAudioEndpointVolume)obj;
  }

  public static int GetVolume() {
    try {
      float lvl;
      GetEndpoint().GetMasterVolumeLevelScalar(out lvl);
      return (int)Math.Round(Math.Max(0f, Math.Min(1f, lvl)) * 100f);
    } catch { return -1; }
  }

  public static bool GetMute() {
    try {
      bool m;
      GetEndpoint().GetMute(out m);
      return m;
    } catch { return false; }
  }

  public static bool SetVolume(int pct) {
    try {
      float v = Math.Max(0f, Math.Min(1f, pct / 100f));
      Guid g = Guid.Empty;
      var ep = GetEndpoint();
      ep.SetMasterVolumeLevelScalar(v, ref g);
      if (pct > 0) ep.SetMute(false, ref g);
      return true;
    } catch { return false; }
  }

  public static bool SetMute(bool mute) {
    try {
      Guid g = Guid.Empty;
      GetEndpoint().SetMute(mute, ref g);
      return true;
    } catch { return false; }
  }
}
"@ -ErrorAction SilentlyContinue

$script:asTaskGeneric = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  [Windows.Devices.Radios.Radio,Windows.Devices.Radios,ContentType=WindowsRuntime] | Out-Null
  [Windows.Devices.Radios.RadioState,Windows.Devices.Radios,ContentType=WindowsRuntime] | Out-Null
  [Windows.Devices.Radios.RadioAccessStatus,Windows.Devices.Radios,ContentType=WindowsRuntime] | Out-Null
} catch {}

function Get-RadiosList {
  if (-not $script:asTaskGeneric) { return @() }
  try {
    $t = $script:asTaskGeneric.MakeGenericMethod([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]).Invoke($null, @([Windows.Devices.Radios.Radio]::GetRadiosAsync()))
    if ($t.Wait(2200) -and $t.Result) { return @($t.Result) }
  } catch {}
  return @()
}

function Get-WifiSsid {
  $script:WifiInterfaceName = ''
  try {
    $lines = netsh wlan show interfaces 2>$null
    if (-not $lines) { return '' }
    foreach ($line in $lines) {
      if ($line -match '^\s*(?:Name|名称)\s*:\s*(.+)$') { $script:WifiInterfaceName = $Matches[1].Trim() }
      if ($line -match '^\s*SSID\s*:\s*(.+)$') {
        $val = $Matches[1].Trim()
        if ($val -and $val -notmatch '^BSSID') { return $val }
      }
    }
  } catch {}
  return ''
}
function Get-WifiInfo([string]$ssid) {
  try {
    $adapters = @([System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Wireless80211 })
    $adapter = $null
    if ($script:WifiInterfaceName) { $adapter = $adapters | Where-Object { $_.Name -eq $script:WifiInterfaceName } | Select-Object -First 1 }
    if (-not $adapter -and $adapters.Count -eq 1) { $adapter = $adapters[0] }
    if (-not $adapter) { return $null }
    $ips = @($adapter.GetIPProperties().UnicastAddresses | Where-Object { $_.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork } | ForEach-Object { $_.Address.ToString() })
    return @{ adapter = $adapter.Name; connected = [bool]($ssid -and $adapter.OperationalStatus -eq 'Up'); ipv4 = $ips; linkSpeedMbps = if ($adapter.OperationalStatus -eq 'Up' -and $adapter.Speed -gt 0) { [Math]::Round($adapter.Speed / 1000000) } else { $null } }
  } catch { return $null }
}

function Get-BrightnessState {
  $list = @()
  try {
    $items = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop
    $idx = 1
    foreach ($b in @($items)) {
      if ($null -eq $b -or !$b.Active -or !$b.InstanceName) { continue }
      $inst = [string]$b.InstanceName
      $name = if ($idx -eq 1) { 'Built-in' } else { "Display $idx" }
      $list += @{
        instanceName = $inst
        name = $name
        brightness = [int]$b.CurrentBrightness
      }
      $idx++
    }
  } catch {}
  if ($list.Count -gt 0) {
    return @{ has = $true; value = [int]$list[0].brightness; monitors = $list }
  }
  return @{ has = $false; value = 100; monitors = @() }
}

function Set-BrightnessValue([int]$pct, [string]$instanceName = '') {
  $clamped = [Math]::Max(0, [Math]::Min(100, $pct))
  try {
    $methods = @(Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop)
    $m = $null
    if ($instanceName) {
      $m = $methods | Where-Object { [string]$_.InstanceName -eq $instanceName } | Select-Object -First 1
    }
    else { $m = $methods | Select-Object -First 1 }
    if ($null -ne $m) {
      $outcome = Invoke-CimMethod -InputObject $m -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$clamped } -ErrorAction Stop
      return ($outcome.ReturnValue -eq 0)
    }
  } catch {}
  return $false
}

function Set-RadioState([string]$kindName, [bool]$on) {
  if (-not $script:asTaskGeneric) { return $false }
  try {
    $radios = Get-RadiosList
    $target = $radios | Where-Object { $_.Kind.ToString() -eq $kindName } | Select-Object -First 1
    if (-not $target) { return $false }
    $desired = if ($on) { [Windows.Devices.Radios.RadioState]::On } else { [Windows.Devices.Radios.RadioState]::Off }
    $t = $script:asTaskGeneric.MakeGenericMethod([Windows.Devices.Radios.RadioAccessStatus]).Invoke($null, @($target.SetStateAsync($desired)))
    if ($t.Wait(2800)) {
      return ($t.Result -eq [Windows.Devices.Radios.RadioAccessStatus]::Allowed)
    }
  } catch {}
  return $false
}

function Get-FullState {
  $vol = [GlassMasterAudio]::GetVolume()
  $mute = [GlassMasterAudio]::GetMute()
  $br = Get-BrightnessState
  $hasWifi = $false; $wifiOn = $false
  $hasBt = $false; $btOn = $false
  foreach ($r in (Get-RadiosList)) {
    $k = $r.Kind.ToString()
    if ($k -eq 'WiFi') {
      $hasWifi = $true
      $wifiOn = ($r.State.ToString() -eq 'On')
    } elseif ($k -eq 'Bluetooth') {
      $hasBt = $true
      $btOn = ($r.State.ToString() -eq 'On')
    }
  }
  $ssid = if ($wifiOn) { Get-WifiSsid } else { '' }
  return @{
    volume = if ($vol -ge 0) { $vol } else { 50 }
    hasVolume = ($vol -ge 0)
    muted = [bool]$mute
    brightness = [int]$br.value
    hasBrightness = [bool]$br.has
    monitors = @($br.monitors)
    hasWifi = [bool]$hasWifi
    wifiOn = [bool]$wifiOn
    wifiSsid = [string]$ssid
    wifiInfo = if ($wifiOn) { Get-WifiInfo $ssid } else { $null }
    hasBluetooth = [bool]$hasBt
    bluetoothOn = [bool]$btOn
  }
}

# Emit ready state once? No, wait for explicit commands so requests match 1:1.
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($ParentPid -gt 0) {
    try { [System.Diagnostics.Process]::GetProcessById($ParentPid) | Out-Null } catch { break }
  }
  $s = $line.Trim()
  if (-not $s) { continue }
  $req = $null
  try { $req = $s | ConvertFrom-Json } catch { continue }
  $id = if ($null -ne $req.id) { [string]$req.id } else { '' }
  $cmd = [string]$req.cmd
  $ok = $true
  $result = $null
  try {
    switch ($cmd) {
      'state' {
        $result = Get-FullState
      }
      'audio' {
        if (-not ('DewAudioDevices' -as [type])) {
          . (Join-Path $PSScriptRoot 'audio-devices.ps1')
        }
        $result = [DewAudioDevices]::Run([string]$req.value.cmd, [string]$req.value.id, [int]$req.value.volume)
        $ok = $result.ok
      }
      'setVolume' {
        $v = [int]$req.value
        $ok = [GlassMasterAudio]::SetVolume($v)
        $result = @{ volume = [Math]::Max(0, [Math]::Min(100, $v)); muted = ($v -le 0 -and [GlassMasterAudio]::GetMute()) }
      }
      'setMute' {
        $m = [bool]$req.value
        $ok = [GlassMasterAudio]::SetMute($m)
        $result = @{ muted = $m }
      }
      'setBrightness' {
        $inst = ''
        if ($req.value -is [System.Management.Automation.PSCustomObject] -or $req.value -is [hashtable]) {
          $b = [int]$req.value.brightness
          if ($null -ne $req.value.instanceName) { $inst = [string]$req.value.instanceName }
        } else {
          $b = [int]$req.value
        }
        $ok = Set-BrightnessValue $b $inst
        $result = @{ brightness = [Math]::Max(0, [Math]::Min(100, $b)); instanceName = $inst }
      }
      'setWifi' {
        $on = [bool]$req.value
        $ok = Set-RadioState 'WiFi' $on
        Start-Sleep -Milliseconds 180
        $result = Get-FullState
      }
      'setBluetooth' {
        $on = [bool]$req.value
        $ok = Set-RadioState 'Bluetooth' $on
        Start-Sleep -Milliseconds 180
        $result = Get-FullState
      }
      default {
        $ok = $false
      }
    }
  } catch {
    $ok = $false
  }
  $resp = @{ id = $id; ok = [bool]$ok; result = $result } | ConvertTo-Json -Compress -Depth 4
  [Console]::Out.WriteLine($resp)
  [Console]::Out.Flush()
}
