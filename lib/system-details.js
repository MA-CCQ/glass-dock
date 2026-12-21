'use strict';
const { execFile } = require('child_process');
const os = require('os');

const SOURCE_APP_LABELS = {
  cloudmusic: '网易云音乐',
  qqmusic: 'QQ 音乐',
  spotify: 'Spotify',
  kugou: '酷狗音乐',
  kuwo: '酷我音乐',
  sodamusic: '汽水音乐',
  applemusic: 'Apple Music',
  chrome: 'Chrome',
  msedge: 'Edge',
  firefox: 'Firefox',
  bilibili: '哔哩哔哩',
  potplayermini64: 'PotPlayer',
  vlc: 'VLC',
};

function friendlyMediaSource(appId) {
  const raw = String(appId || '').trim();
  if (!raw) return '';
  const cleaned = raw.replace(/\.exe$/i, '').replace(/!.*$/, '');
  const seg = cleaned.split(/[\\/.]/).filter(Boolean).pop() || cleaned;
  const low = seg.toLowerCase();
  for (const [k, label] of Object.entries(SOURCE_APP_LABELS)) {
    if (low.includes(k)) return label;
  }
  return seg.length > 22 ? `${seg.slice(0, 20)}…` : seg;
}

function formatDuration(sec) {
  const n = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(n / 60);
  const s = n % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytesPerSec(bps) {
  const v = Math.max(0, Number(bps) || 0);
  if (v < 1024) return `${Math.round(v)} B/s`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB/s`;
  return `${(v / 1024 / 1024).toFixed(2)} MB/s`;
}

function parseSystemDetailsPayload(raw, prevState = null, now = Date.now()) {
  let parsed = null;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const procs = Array.isArray(parsed.procs) ? parsed.procs : [];
  const totalMemBytes = Math.max(1, Number(parsed.totalMem) || os.totalmem());
  const freeMemBytes = Math.max(0, Number(parsed.freeMem) || os.freemem());
  const usedMemBytes = Math.max(0, totalMemBytes - freeMemBytes);

  const rxBytes = Number(parsed.rxBytes) || 0;
  const txBytes = Number(parsed.txBytes) || 0;
  let rxBps = 0;
  let txBps = 0;
  if (prevState && prevState.ts && now > prevState.ts) {
    const dtSec = Math.max(0.25, (now - prevState.ts) / 1000);
    rxBps = Math.max(0, (rxBytes - prevState.rxBytes) / dtSec);
    txBps = Math.max(0, (txBytes - prevState.txBytes) / dtSec);
  }

  const normalizedProcs = procs
    .map((p) => ({
      pid: Number(p.pid) || 0,
      name: String(p.name || ''),
      memMB: Math.round((Number(p.ws) || 0) / 1024 / 1024),
      cpuSec: Number(p.cpu) || 0,
    }))
    .filter((p) => p.pid > 0 && p.name);

  // 计算每进程 CPU 增量占比（按核心数归一化到 0~100%）
  const cores = Math.max(1, (os.cpus() || []).length);
  const dtSec = prevState && prevState.ts && now > prevState.ts ? Math.max(0.25, (now - prevState.ts) / 1000) : 0;
  const prevCpuMap = prevState && prevState.cpuMap ? prevState.cpuMap : null;
  const nextCpuMap = new Map();
  for (const p of normalizedProcs) {
    nextCpuMap.set(p.pid, p.cpuSec);
    if (prevCpuMap && prevCpuMap.has(p.pid) && dtSec > 0) {
      const delta = Math.max(0, p.cpuSec - prevCpuMap.get(p.pid));
      p.cpuPct = Math.min(100, Math.round((delta / (dtSec * cores)) * 1000) / 10);
    } else {
      p.cpuPct = 0;
    }
  }

  const byMem = normalizedProcs.slice().sort((a, b) => b.memMB - a.memMB).slice(0, 6);
  const byCpu = normalizedProcs.slice().sort((a, b) => (b.cpuPct - a.cpuPct) || (b.cpuSec - a.cpuSec)).slice(0, 6);

  return {
    snapshot: {
      cpuModel: ((os.cpus() || [])[0] && os.cpus()[0].model || '').trim(),
      cpuCores: cores,
      memUsedGB: +(usedMemBytes / 1024 / 1024 / 1024).toFixed(1),
      memTotalGB: +(totalMemBytes / 1024 / 1024 / 1024).toFixed(1),
      memPercent: Math.round((usedMemBytes / totalMemBytes) * 100),
      netRxBps: rxBps,
      netTxBps: txBps,
      netRxText: formatBytesPerSec(rxBps),
      netTxText: formatBytesPerSec(txBps),
      topByMem: byMem,
      topByCpu: byCpu,
    },
    nextState: { ts: now, rxBytes, txBytes, cpuMap: nextCpuMap },
  };
}

const VIRTUAL_NIC_RE = /(loopback|tunnel|vethernet|hyper-v|vmware|virtualbox|vbox|wintun|tap-windows|clash|mihomo|flclash|tailscale|zerotier|wireguard|bluetooth|npcap|pseudo|teredo|isatap|wan miniport|virtual)/i;

function isVirtualNetworkAdapter(name, description = '', type = '') {
  const combined = `${name || ''} ${description || ''} ${type || ''}`;
  return VIRTUAL_NIC_RE.test(combined);
}

let lastSampleState = null;
function fetchSystemDetailsAsync({ signal } = {}) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve(null);
      return;
    }
    const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Id -gt 4 } | ForEach-Object {
  @{ pid = $_.Id; name = $_.ProcessName; ws = [int64]$_.WorkingSet64; cpu = if ($_.CPU) { [double]$_.CPU } else { 0.0 } }
}
$rx = [int64]0; $tx = [int64]0
$vRe = '${VIRTUAL_NIC_RE.source}'
try {
  foreach ($nic in [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
    $t = [string]$nic.NetworkInterfaceType
    if ($nic.OperationalStatus -eq 'Up' -and $t -ne 'Loopback' -and $t -ne 'Tunnel') {
      $label = "$($nic.Name) $($nic.Description)"
      if ($label -notmatch $vRe) {
        $st = $nic.GetIPv4Statistics()
        $rx += $st.BytesReceived
        $tx += $st.BytesSent
      }
    }
  }
} catch {}
@{ procs = $procs; rxBytes = $rx; txBytes = $tx } | ConvertTo-Json -Compress -Depth 3
`;
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { windowsHide: true, timeout: 4500, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (err || !stdout || (signal && signal.aborted)) {
          resolve(null);
          return;
        }
        const res = parseSystemDetailsPayload(stdout.trim(), lastSampleState, Date.now());
        if (res) {
          lastSampleState = res.nextState;
          resolve(res.snapshot);
        } else {
          resolve(null);
        }
      }
    );
    const onAbort = () => {
      try { child.kill(); } catch {}
      resolve(null);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

const PROTECTED_PROCESS_RE = /^(system|idle|smss|csrss|wininit|winlogon|services|lsass|svchost|dwm|explorer|fontdrvhost|electron|glass dock|dewdock|dew dock)$/i;

function isProtectedProcessName(name) {
  const base = String(name || '').replace(/\.exe$/i, '').trim();
  return !base || PROTECTED_PROCESS_RE.test(base);
}

module.exports = {
  friendlyMediaSource,
  formatDuration,
  formatBytesPerSec,
  isVirtualNetworkAdapter,
  isProtectedProcessName,
  parseSystemDetailsPayload,
  fetchSystemDetailsAsync,
};
