'use strict';
const { spawn, execFile } = require('child_process');
const path = require('path');

function clampPercent(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function parseControlState(raw, fallback = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fb = fallback && typeof fallback === 'object' ? fallback : {};
  return {
    volume: src.volume !== undefined ? clampPercent(src.volume, 50) : clampPercent(fb.volume, 50),
    hasVolume: typeof src.hasVolume === 'boolean' ? src.hasVolume : Boolean(fb.hasVolume !== false),
    muted: typeof src.muted === 'boolean' ? src.muted : Boolean(fb.muted),
    brightness: src.brightness !== undefined ? clampPercent(src.brightness, 80) : clampPercent(fb.brightness, 80),
    hasBrightness: typeof src.hasBrightness === 'boolean' ? src.hasBrightness : Boolean(fb.hasBrightness),
    monitors: Array.isArray(src.monitors)
      ? src.monitors
          .filter((m) => m && typeof m === 'object' && m.instanceName)
          .map((m, idx) => ({
            instanceName: String(m.instanceName),
            name: String(m.name || (idx === 0 ? '主显示器' : `显示器 ${idx + 1}`)),
            brightness: clampPercent(m.brightness, 80),
          }))
      : (Array.isArray(fb.monitors) ? fb.monitors : []),
    hasWifi: typeof src.hasWifi === 'boolean' ? src.hasWifi : Boolean(fb.hasWifi),
    wifiOn: typeof src.wifiOn === 'boolean' ? src.wifiOn : Boolean(fb.wifiOn),
    wifiSsid: typeof src.wifiSsid === 'string' ? src.wifiSsid.trim() : String(fb.wifiSsid || ''),
    hasBluetooth: typeof src.hasBluetooth === 'boolean' ? src.hasBluetooth : Boolean(fb.hasBluetooth),
    bluetoothOn: typeof src.bluetoothOn === 'boolean' ? src.bluetoothOn : Boolean(fb.bluetoothOn),
  };
}

function formatBatteryLabel(battery) {
  if (!battery || !battery.hasBattery) return '';
  const pct = clampPercent(battery.percent, 0);
  if (battery.charging) return `${pct}% · 充电中`;
  return `电池 ${pct}%`;
}

function createControlCenter(opts = {}) {
  const scriptPath = opts.scriptPath || path.join(__dirname, 'control-center-worker.ps1');
  let proc = null;
  let buf = '';
  let seq = 0;
  const pending = new Map(); // id -> { resolve, timer }
  let stopping = false;

  function failAll() {
    for (const [, item] of pending) {
      clearTimeout(item.timer);
      item.resolve(null);
    }
    pending.clear();
  }

  function ensureWorker() {
    if (stopping || proc) return proc;
    try {
      proc = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-ParentPid', String(process.pid)],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
      );
      const current = proc;
      buf = '';
      current.stdout.on('data', (chunk) => {
        if (proc !== current) return;
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          const s = line.trim();
          if (!s.startsWith('{')) continue;
          try {
            const msg = JSON.parse(s);
            const id = String(msg.id || '');
            const waiter = pending.get(id);
            if (waiter) {
              pending.delete(id);
              clearTimeout(waiter.timer);
              waiter.resolve(msg);
            }
          } catch {}
        }
      });
      current.on('exit', () => {
        if (proc === current) {
          proc = null;
          failAll();
        }
      });
      current.on('error', () => {
        if (proc === current) {
          proc = null;
          failAll();
        }
      });
      return proc;
    } catch {
      proc = null;
      return null;
    }
  }

  function send(cmd, value = undefined, timeoutMs = 4500) {
    const child = ensureWorker();
    if (!child || !child.stdin || child.stdin.destroyed) return Promise.resolve(null);
    const id = String(++seq);
    const payload = value === undefined ? { id, cmd } : { id, cmd, value };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(null);
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      try {
        child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
      } catch {
        pending.delete(id);
        clearTimeout(timer);
        resolve(null);
      }
    });
  }

  function stop() {
    stopping = true;
    failAll();
    if (proc) {
      try { proc.stdin.end(); } catch {}
      try { proc.kill(); } catch {}
      proc = null;
    }
  }

  return {
    getState: () => send('state', undefined, 5000).then((r) => (r && r.ok && r.result ? parseControlState(r.result) : null)),
    setVolume: (v) => send('setVolume', clampPercent(v, 0), 2500),
    setMute: (m) => send('setMute', Boolean(m), 2500),
    setBrightness: (v, instanceName = '') => send(
      'setBrightness',
      instanceName ? { brightness: clampPercent(v, 0), instanceName: String(instanceName) } : clampPercent(v, 0),
      2500
    ),
    setWifi: (on) => send('setWifi', Boolean(on), 6000).then((r) => (r && r.result ? { ok: r.ok, state: parseControlState(r.result) } : { ok: false, state: null })),
    setBluetooth: (on) => send('setBluetooth', Boolean(on), 6000).then((r) => (r && r.result ? { ok: r.ok, state: parseControlState(r.result) } : { ok: false, state: null })),
    stop,
  };
}

function parseWifiProfiles(output) {
  const saved = new Set();
  for (const line of String(output || '').split(/\r?\n/)) {
    const m = /:\s*(.+?)\s*$/.exec(line);
    if (m && m[1]) saved.add(m[1].trim());
  }
  return saved;
}

function parseWifiNetworks(networksOutput, profilesOutput = '', activeSsid = '') {
  const saved = parseWifiProfiles(profilesOutput);
  const bySsid = new Map();
  let cur = null;

  const commit = () => {
    if (!cur || !cur.ssid) return;
    const existing = bySsid.get(cur.ssid);
    if (!existing) {
      bySsid.set(cur.ssid, cur);
    } else {
      existing.signal = Math.max(existing.signal, cur.signal);
      if (cur.band === '5 GHz' || !existing.band) existing.band = cur.band || existing.band;
      existing.secure = existing.secure || cur.secure;
    }
  };

  for (const rawLine of String(networksOutput || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const ssidMatch = /^SSID\s+\d+\s*:\s*(.*)$/i.exec(line);
    if (ssidMatch) {
      commit();
      const ssid = ssidMatch[1].trim();
      cur = ssid ? {
        ssid,
        signal: 0,
        secure: false,
        band: '',
        saved: saved.has(ssid),
        connected: Boolean(activeSsid && ssid === activeSsid),
      } : null;
      continue;
    }
    if (!cur) continue;
    const authMatch = /^Authentication\s*:\s*(.+)$/i.exec(line);
    if (authMatch) {
      const auth = authMatch[1].trim().toLowerCase();
      cur.secure = auth !== 'open' && !auth.includes('开放');
      continue;
    }
    const sigMatch = /^Signal\s*:\s*(\d+)%/i.exec(line);
    if (sigMatch) {
      cur.signal = Math.max(cur.signal, clampPercent(sigMatch[1], 0));
      continue;
    }
    const bandMatch = /^Band\s*:\s*(.+)$/i.exec(line);
    if (bandMatch && bandMatch[1].trim()) {
      cur.band = bandMatch[1].trim();
    }
  }
  commit();

  if (activeSsid && !bySsid.has(activeSsid)) {
    bySsid.set(activeSsid, {
      ssid: activeSsid,
      signal: 100,
      secure: true,
      band: '',
      saved: true,
      connected: true,
    });
  }

  return Array.from(bySsid.values()).sort((a, b) =>
    (b.connected ? 1 : 0) - (a.connected ? 1 : 0) ||
    (b.saved ? 1 : 0) - (a.saved ? 1 : 0) ||
    b.signal - a.signal ||
    a.ssid.localeCompare(b.ssid, 'zh-CN')
  );
}

function guessBtIconKind(name) {
  const n = String(name || '').toLowerCase();
  if (/k\d+|key|keyboard|键盘/.test(n)) return 'keyboard';
  if (/mouse|鼠标|mx\s*master|g\d{3}/.test(n)) return 'mouse';
  if (/airpods|buds|headphone|headset|wh-|wf-|ear|耳机/.test(n)) return 'headset';
  if (/speaker|sound|音箱|音响/.test(n)) return 'speaker';
  if (/iphone|phone|galaxy|xiaomi|huawei|oppo|vivo|pixel|手机/.test(n)) return 'phone';
  return 'generic';
}

function parseBluetoothDevices(raw) {
  let list = [];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      list = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      return [];
    }
  } else if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object') {
    list = [raw];
  }

  const byName = new Map();
  for (const item of list) {
    if (!item || !item.name) continue;
    const name = String(item.name).trim();
    if (!name) continue;
    const connected = Boolean(item.connected);
    const batRaw = item.battery !== null && item.battery !== undefined && item.battery !== '' ? Number(item.battery) : NaN;
    const battery = Number.isFinite(batRaw) ? clampPercent(batRaw, 0) : null;
    const key = name.toLowerCase();
    const prev = byName.get(key);
    if (!prev) {
      byName.set(key, {
        name,
        connected,
        battery,
        kind: guessBtIconKind(name),
      });
    } else {
      prev.connected = prev.connected || connected;
      if (prev.battery === null && battery !== null) prev.battery = battery;
    }
  }

  return Array.from(byName.values()).sort((a, b) =>
    (b.connected ? 1 : 0) - (a.connected ? 1 : 0) ||
    a.name.localeCompare(b.name, 'zh-CN')
  );
}

function runPsCommand(script, timeout = 12000) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : String(stdout || ''))
    );
  });
}

async function listWifiAsync(activeSsid = '') {
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$nets = (netsh wlan show networks mode=bssid 2>$null) -join "\`n"
$profs = (netsh wlan show profiles 2>$null) -join "\`n"
$ifaces = (netsh wlan show interfaces 2>$null) -join "\`n"
@{ nets = $nets; profs = $profs; ifaces = $ifaces } | ConvertTo-Json -Compress
`;
  const out = await runPsCommand(script, 8000);
  if (!out.trim()) return [];
  try {
    const parsed = JSON.parse(out.trim());
    let curSsid = activeSsid;
    if (!curSsid && parsed.ifaces) {
      for (const line of String(parsed.ifaces).split(/\r?\n/)) {
        const m = /^\s*SSID\s*:\s*(.+)$/.exec(line);
        if (m && m[1] && !/^BSSID/i.test(m[1].trim())) { curSsid = m[1].trim(); break; }
      }
    }
    return parseWifiNetworks(parsed.nets || '', parsed.profs || '', curSsid);
  } catch {
    return [];
  }
}

function connectWifiAsync(ssid) {
  const safe = String(ssid || '').trim();
  if (!safe) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('netsh', ['wlan', 'connect', `name=${safe}`], { windowsHide: true, timeout: 6000 }, (err) => {
      resolve(!err);
    });
  });
}

function disconnectWifiAsync() {
  return new Promise((resolve) => {
    execFile('netsh', ['wlan', 'disconnect'], { windowsHide: true, timeout: 5000 }, (err) => {
      resolve(!err);
    });
  });
}

async function listBluetoothAsync() {
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$items = Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue |
  Where-Object { $_.InstanceId -match '^(BTHENUM|BTHLE)\\\\DEV_' -and $_.FriendlyName } |
  ForEach-Object {
    $conn = $false
    try {
      $p = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{83DA6326-97A6-4088-9453-A1923F573B29} 15' -ErrorAction SilentlyContinue
      if ($p) { $conn = [bool]$p.Data }
    } catch {}
    $bat = $null
    try {
      $bp = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName '{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2' -ErrorAction SilentlyContinue
      if ($bp -and $null -ne $bp.Data) { $bat = [int]$bp.Data }
    } catch {}
    @{ name = [string]$_.FriendlyName; connected = $conn; battery = $bat }
  }
if (-not $items) { '[]' } else { @($items) | ConvertTo-Json -Compress }
`;
  const out = await runPsCommand(script, 15000);
  return parseBluetoothDevices(out);
}

async function disconnectBluetoothAsync(name) {
  const safe = String(name || '').trim();
  if (!safe) return { ok: false, reason: 'invalid-name' };
  const escaped = safe.replace(/'/g, "''");
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$devs = Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue |
  Where-Object { $_.InstanceId -match '^(BTHENUM|BTHLE)\\\\DEV_' -and $_.FriendlyName -eq '${escaped}' }
if (-not $devs) { @{ ok = $false; reason = 'not-found' } | ConvertTo-Json -Compress; exit 0 }
$anyOk = $false
foreach ($d in @($devs)) {
  try {
    Disable-PnpDevice -InstanceId $d.InstanceId -Confirm:$false -ErrorAction Stop | Out-Null
    Start-Sleep -Milliseconds 180
    Enable-PnpDevice -InstanceId $d.InstanceId -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
    $anyOk = $true
  } catch {}
}
@{ ok = $anyOk; reason = if ($anyOk) { 'disconnected' } else { 'permission-or-unsupported' } } | ConvertTo-Json -Compress
`;
  const out = await runPsCommand(script, 10000);
  try {
    const parsed = JSON.parse(out.trim());
    return { ok: Boolean(parsed && parsed.ok), reason: String((parsed && parsed.reason) || '') };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

module.exports = {
  clampPercent,
  parseControlState,
  formatBatteryLabel,
  parseWifiProfiles,
  parseWifiNetworks,
  parseBluetoothDevices,
  guessBtIconKind,
  listWifiAsync,
  connectWifiAsync,
  disconnectWifiAsync,
  listBluetoothAsync,
  disconnectBluetoothAsync,
  createControlCenter,
};
