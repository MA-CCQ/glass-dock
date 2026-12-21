'use strict';

// Windhawk 平台集成：只读检测安装、目标进程与心跳，不写 Windhawk 的私有配置。
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const {
  readStatus,
  getStatusPath,
  getThemePath,
  MIN_MOD_VERSION,
} = require('./windhawk-bridge');

const DETECT_TTL_MS = 30 * 1000;
const PROCESS_TTL_MS = 4 * 1000;
const UNINSTALL_KEYS = [
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Windhawk',
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Windhawk',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Windhawk',
];
const TARGETS = {
  startMenu: { label: '开始菜单', exe: 'StartMenuExperienceHost.exe', processName: 'StartMenuExperienceHost' },
  explorer: { label: '文件资源管理器', exe: 'explorer.exe', processName: 'explorer' },
};
const STATUS_KEYS = ['active', 'pending', 'disabled', 'no-theme', 'unsupported-build', 'error'];

// 只查询两个目标进程；线程没有 WaitReason 时视为普通活动线程，不算挂起。
const PROCESS_PROBE_SCRIPT = [
  '$ErrorActionPreference = "SilentlyContinue"',
  '$out = @()',
  'foreach ($n in @("StartMenuExperienceHost","explorer")) {',
  '  foreach ($p in @(Get-Process -Name $n)) {',
  '    $t = @($p.Threads)',
  '    $s = @($t | Where-Object { $_.ThreadWaitReason -and $_.ThreadWaitReason.ToString() -eq "Suspended" }).Count',
  '    $out += [pscustomobject]@{ name = $n; pid = $p.Id; suspended = ($t.Count -gt 0 -and $s -eq $t.Count) }',
  '  }',
  '}',
  'ConvertTo-Json -InputObject @($out) -Compress',
].join('\n');

function parseRegValues(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^\s+(\S+)\s+(REG_[A-Z0-9_]+)\s*(.*)$/);
    if (m) out[m[1]] = m[3].trim();
  }
  return out;
}

function parseSemver(value) {
  const m = String(value || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)];
}

function compareVersions(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}

function normalizeDetection(value) {
  const src = value && typeof value === 'object' ? value : {};
  return {
    installed: src.installed === true,
    version: typeof src.version === 'string' ? src.version : '',
    installLocation: typeof src.installLocation === 'string' ? src.installLocation : '',
    source: typeof src.source === 'string' ? src.source : '',
  };
}

function emptyProcessSnapshot() {
  const empty = () => ({ running: false, suspended: false, pids: [] });
  return { known: false, startMenu: empty(), explorer: empty() };
}

function normalizeProcessSnapshot(raw, nowMs) {
  if (raw == null) return null;
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.known === false) return null;
  const list = Array.isArray(raw)
    ? raw
    : (raw && Array.isArray(raw.processes) ? raw.processes : []);
  if (!Array.isArray(list)) return null;
  const snapshot = {
    known: true,
    startMenu: { running: false, suspended: false, pids: [] },
    explorer: { running: false, suspended: false, pids: [] },
    detectedAt: new Date(nowMs).toISOString(),
  };
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').toLowerCase();
    const key = name.includes('startmenu') ? 'startMenu' : (name === 'explorer' || name === 'explorer.exe' ? 'explorer' : '');
    if (!key) continue;
    const pid = Number(item.pid);
    if (Number.isFinite(pid)) snapshot[key].pids.push(pid);
    snapshot[key].running = true;
    if (item.suspended === true) snapshot[key].suspended = true;
  }
  for (const key of ['startMenu', 'explorer']) {
    const entry = snapshot[key];
    entry.pids = Array.from(new Set(entry.pids));
    const itemName = (p) => String(p.name || '').toLowerCase().replace(/\.exe$/, '');
    const matching = list.filter((p) => p && typeof p === 'object'
      && (key === 'startMenu' ? itemName(p).includes('startmenu') : itemName(p) === 'explorer'));
    if (entry.running && matching.length > 0) {
      // 只要有一个目标进程未挂起，就先不把整体标成已挂起，避免多实例时误报。
      entry.suspended = matching.every((p) => p.suspended === true);
    }
  }
  return snapshot;
}

function readThemeRevision(fsImpl, dataDir) {
  try {
    const parsed = JSON.parse(fsImpl.readFileSync(getThemePath(dataDir), 'utf8'));
    return Number.isInteger(parsed && parsed.revision) && parsed.revision > 0 ? parsed.revision : null;
  } catch {
    return null;
  }
}

function readTargetStatus(dataDir, target, nowMs, themeRevision) {
  return readStatus(getStatusPath(dataDir, target), nowMs, { currentRevision: themeRevision });
}

function mapTargetStatus(raw, processInfo, target, config) {
  const rawState = raw && raw.ok ? raw.state : '';
  const version = raw && raw.ok && typeof raw.modVersion === 'string' ? raw.modVersion : '';
  const proc = processInfo && processInfo.known ? processInfo[target] : null;
  let status = 'missing';
  let error = '';

  if (raw && raw.ok) {
    if (version && compareVersions(version, MIN_MOD_VERSION) < 0) {
      status = 'version-unsupported';
    } else if (!STATUS_KEYS.includes(rawState)) {
      status = 'error';
      error = 'invalid-status';
    } else if (rawState === 'error') {
      status = 'error';
      error = typeof raw.error === 'string' && raw.error ? raw.error : 'mod-error';
    } else if (rawState === 'unsupported-build') {
      status = 'unsupported-build';
    } else if (rawState === 'disabled') {
      status = 'disabled';
    } else if (!proc) {
      status = 'detecting';
    } else if (!proc.running || proc.suspended) {
      status = 'inactive';
    } else if (rawState === 'no-theme') {
      status = 'no-theme';
    } else if (raw.stale) {
      status = 'unresponsive';
    } else if (rawState === 'pending' || raw.pending) {
      status = 'pending';
    } else {
      status = 'active';
    }
  } else if (!proc) {
    status = 'detecting';
  } else if (!proc.running || proc.suspended) {
    status = 'inactive';
  } else if (raw && raw.error && raw.error !== 'missing') {
    status = 'error';
    error = raw.error;
  } else {
    status = 'missing';
  }

  const enabled = target === 'startMenu'
    ? config.windhawkStartMenu !== false
    : config.windhawkExplorer !== false;
  return {
    key: target,
    label: TARGETS[target].label,
    process: TARGETS[target].exe,
    enabled,
    status,
    state: rawState,
    heartbeat: !!(raw && raw.ok),
    modVersion: raw && typeof raw.modVersion === 'string' ? raw.modVersion : '',
    build: raw && Number.isFinite(raw.build) ? raw.build : null,
    pid: raw && Number.isFinite(raw.pid) ? raw.pid : null,
    startedAt: raw && typeof raw.startedAt === 'string' ? raw.startedAt : '',
    lastSeenAt: raw && typeof raw.lastSeenAt === 'string' ? raw.lastSeenAt : '',
    appliedRevision: raw && Number.isFinite(raw.appliedRevision) ? raw.appliedRevision : null,
    stale: raw ? raw.stale === true : true,
    pending: raw ? raw.pending === true : false,
    error,
    processRunning: proc ? proc.running : null,
    processSuspended: proc ? proc.suspended : null,
  };
}

function createWindhawkIntegration(options = {}) {
  const dataDir = options.dataDir;
  const fsImpl = options.fsImpl || fs;
  const execFileSyncImpl = options.execFileSync || execFileSync;
  const execFileImpl = options.execFile || execFile;
  const probeImpl = options.probe || null;
  const env = options.env || process.env;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const detectTtlMs = Number.isFinite(options.detectTtlMs) ? options.detectTtlMs : DETECT_TTL_MS;
  const processTtlMs = Number.isFinite(options.processTtlMs) ? options.processTtlMs : PROCESS_TTL_MS;

  let detectionCache = null;
  let processCache = null;
  let processProbePromise = null;
  let lastDetection = null;

  function clockMs() {
    const value = now();
    return Number.isFinite(value) ? value : Date.now();
  }

  function detectWindhawk(opts = {}) {
    const force = opts.force === true;
    const at = clockMs();
    if (!force && detectionCache && at - detectionCache.at < detectTtlMs) {
      lastDetection = detectionCache.value;
      return detectionCache.value;
    }

    let found = null;
    for (const key of UNINSTALL_KEYS) {
      try {
        const output = execFileSyncImpl('reg.exe', ['query', key], {
          encoding: 'utf8', windowsHide: true, timeout: 5000,
        });
        const values = parseRegValues(output);
        if (values.DisplayName && /windhawk/i.test(values.DisplayName)) {
          const installLocation = values.InstallLocation
            || (values.DisplayIcon ? path.dirname(values.DisplayIcon.replace(/^"|"$/g, '')) : '');
          found = {
            installed: true,
            version: values.DisplayVersion || '',
            installLocation,
            source: 'registry',
          };
          break;
        }
      } catch {}
    }

    if (!found) {
      const roots = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']]
        .filter((v) => typeof v === 'string' && v);
      for (const root of roots) {
        const exe = path.join(root, 'Windhawk', 'windhawk.exe');
        try {
          if (fsImpl.existsSync(exe)) {
            found = { installed: true, version: '', installLocation: path.dirname(exe), source: 'path' };
            break;
          }
        } catch {}
      }
    }

    const value = found || { installed: false, version: '', installLocation: '', source: '' };
    detectionCache = { at, value };
    lastDetection = value;
    return value;
  }

  async function runProcessProbe() {
    let raw;
    try {
      if (probeImpl) {
        raw = await probeImpl();
      } else {
        const result = await new Promise((resolve) => {
          execFileImpl('powershell.exe', [
            '-NoProfile', '-NonInteractive', '-Command', PROCESS_PROBE_SCRIPT,
          ], { windowsHide: true, maxBuffer: 1024 * 1024, timeout: 8000 }, (err, stdout) => {
            resolve({ err, stdout });
          });
        });
        if (result.err) throw result.err;
        const text = result.stdout ? String(result.stdout).trim() : '';
        raw = text ? JSON.parse(text) : [];
      }
    } catch {
      raw = null;
    }
    const snapshot = normalizeProcessSnapshot(raw, clockMs());
    if (!snapshot) {
      // 探测失败时沿用上一份已知快照，避免状态在“检测中”和实际状态之间抖动。
      if (processCache && processCache.snapshot && processCache.snapshot.known) {
        return processCache.snapshot;
      }
      return emptyProcessSnapshot();
    }
    processCache = { at: clockMs(), snapshot };
    return snapshot;
  }

  async function getProcessSnapshot(opts = {}) {
    const force = opts.force === true;
    const at = clockMs();
    if (!force && processCache && at - processCache.at < processTtlMs) {
      return processCache.snapshot;
    }
    if (processProbePromise && !force) return processProbePromise;
    const pending = runProcessProbe();
    processProbePromise = pending;
    try {
      return await pending;
    } finally {
      if (processProbePromise === pending) processProbePromise = null;
    }
  }

  function buildState(config = {}, detection = null, processInfo = null) {
    const det = normalizeDetection(detection || lastDetection || detectWindhawk());
    const at = clockMs();
    const themeRevision = readThemeRevision(fsImpl, dataDir);
    const targets = {};
    for (const target of Object.keys(TARGETS)) {
      const raw = dataDir
        ? readTargetStatus(dataDir, target, at, themeRevision)
        : { ok: false, error: 'missing', stale: true, pending: false };
      targets[target] = mapTargetStatus(raw, processInfo, target, config || {});
    }
    return {
      installed: det.installed,
      version: det.version,
      installLocation: det.installLocation,
      source: det.source,
      enabled: !!(config && config.windhawkStyleEnabled),
      themeRevision,
      themePath: dataDir ? getThemePath(dataDir) : '',
      processKnown: !!(processInfo && processInfo.known),
      targets,
      lastCheckedAt: new Date(at).toISOString(),
    };
  }

  function getWindhawkState(config = {}) {
    const detection = lastDetection || detectWindhawk();
    return buildState(config, detection, processCache ? processCache.snapshot : null);
  }

  async function refreshWindhawk(opts = {}) {
    const config = opts.config || {};
    const force = opts.force === true;
    const detection = detectWindhawk({ force });
    const processInfo = await getProcessSnapshot({ force });
    return buildState(config, detection, processInfo);
  }

  return {
    detectWindhawk,
    getWindhawkState,
    refreshWindhawk,
  };
}

module.exports = {
  createWindhawkIntegration,
  parseRegValues,
  parseSemver,
  compareVersions,
  normalizeProcessSnapshot,
  TARGETS,
};