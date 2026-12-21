const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function normalizePathKey(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (s.toLowerCase().startsWith('shell:')) return s.toLowerCase();
  try {
    return path.resolve(s).toLowerCase();
  } catch {
    return s.toLowerCase();
  }
}

function shortHash(text) {
  return crypto.createHash('sha1').update(String(text || '').toLowerCase()).digest('hex').slice(0, 8);
}

function makePinId(pin, existingIds = new Set()) {
  const baseSource = normalizePathKey((pin && (pin.sourcePath || pin.path)) || '') || String((pin && pin.name) || 'pin');
  let candidate = `pin_${shortHash(baseSource)}`;
  let seq = 2;
  while (existingIds.has(candidate)) {
    candidate = `pin_${shortHash(`${baseSource}#${seq}`)}`;
    seq += 1;
  }
  return candidate;
}

function ensurePinIds(pins) {
  const list = Array.isArray(pins) ? pins : [];
  const seen = new Set();
  let changed = !Array.isArray(pins);
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || typeof raw.path !== 'string' || !raw.path.trim()) {
      changed = true;
      continue;
    }
    const existing = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : '';
    if (existing && !seen.has(existing)) {
      seen.add(existing);
      out.push(raw);
    } else {
      const id = makePinId(raw, seen);
      seen.add(id);
      out.push({ ...raw, id });
      changed = true;
    }
  }
  return { pins: out, changed };
}

function makePinnedCopyName(fileName, sourcePath) {
  const safeBase = path.basename(String(fileName || 'shortcut.lnk'));
  const ext = path.extname(safeBase);
  const stem = ext ? safeBase.slice(0, -ext.length) : safeBase;
  const tag = shortHash(normalizePathKey(sourcePath) || safeBase);
  return `${stem}__${tag}${ext}`;
}

function isInsideDir(filePath, dirPath) {
  const fp = normalizePathKey(filePath);
  const dp = normalizePathKey(dirPath);
  if (!fp || !dp) return false;
  return fp === dp || fp.startsWith(dp.endsWith(path.sep) ? dp : dp + path.sep);
}

function canDeletePinnedCopy(remainingPins, removedPin, pinDir) {
  if (!removedPin || !removedPin.path || !isInsideDir(removedPin.path, pinDir)) return false;
  const targetKey = normalizePathKey(removedPin.path);
  const list = Array.isArray(remainingPins) ? remainingPins : [];
  return !list.some((p) => p && normalizePathKey(p.path) === targetKey);
}

function findPinIndex(pins, ref) {
  const list = Array.isArray(pins) ? pins : [];
  if (typeof ref === 'number') {
    return Number.isInteger(ref) && ref >= 0 && ref < list.length ? ref : -1;
  }
  if (typeof ref === 'string' && ref.trim()) {
    return list.findIndex((p) => p && p.id === ref.trim());
  }
  if (!ref || typeof ref !== 'object') return -1;
  if (typeof ref.id === 'string' && ref.id.trim()) {
    const byId = list.findIndex((p) => p && p.id === ref.id.trim());
    if (byId !== -1) return byId;
  }
  if (typeof ref.path === 'string' && ref.path.trim()) {
    const key = normalizePathKey(ref.path);
    const byPath = list.findIndex((p) => p && normalizePathKey(p.path) === key);
    if (byPath !== -1) return byPath;
  }
  const idx = Number(ref.index);
  return Number.isInteger(idx) && idx >= 0 && idx < list.length ? idx : -1;
}

function reorderPinsByRef(pins, req) {
  const list = Array.isArray(pins) ? pins.slice() : [];
  if (!req || list.length < 2) return list;

  let fromIdx = -1;
  if (typeof req.fromId === 'string' && req.fromId.trim()) {
    fromIdx = list.findIndex((p) => p && p.id === req.fromId.trim());
  }
  if (fromIdx === -1 && Number.isInteger(Number(req.fromIndex))) {
    const idx = Number(req.fromIndex);
    if (idx >= 0 && idx < list.length) fromIdx = idx;
  }
  if (fromIdx === -1) return list;

  let toIdx = -1;
  if (typeof req.toId === 'string' && req.toId.trim()) {
    toIdx = list.findIndex((p) => p && p.id === req.toId.trim());
  }
  if (toIdx === -1 && Number.isInteger(Number(req.toIndex))) {
    toIdx = Math.max(0, Math.min(list.length - 1, Number(req.toIndex)));
  }
  if (toIdx === -1 || toIdx === fromIdx) return list;

  const [moved] = list.splice(fromIdx, 1);
  list.splice(toIdx, 0, moved);
  return list;
}

function resolveInsertIndexById(pins, req) {
  const list = Array.isArray(pins) ? pins : [];
  if (req && typeof req.beforePinId === 'string' && req.beforePinId.trim()) {
    const idx = list.findIndex((p) => p && p.id === req.beforePinId.trim());
    if (idx !== -1) return idx;
  }
  if (req && Number.isInteger(req.insertIndex)) {
    return Math.max(0, Math.min(list.length, req.insertIndex));
  }
  return list.length;
}

function isDesktopItemPinned(deskItem, pins, pinDir) {
  if (!deskItem || !deskItem.path) return false;
  const deskKey = normalizePathKey(deskItem.path);
  const deskFileLower = String(deskItem.fileName || path.basename(deskItem.path)).toLowerCase();
  const list = Array.isArray(pins) ? pins : [];
  return list.some((p) => {
    if (!p || typeof p.path !== 'string') return false;
    if (p.sourcePath && normalizePathKey(p.sourcePath) === deskKey) return true;
    if (normalizePathKey(p.path) === deskKey) return true;
    // 兼容旧配置：早期固定项未记录 sourcePath 且路径已被复制到 PIN_DIR
    if (!p.sourcePath && pinDir && isInsideDir(p.path, pinDir)) {
      return String(p.fileName || '').toLowerCase() === deskFileLower;
    }
    return false;
  });
}

function isPathAlreadyPinned(filePath, pins) {
  const key = normalizePathKey(filePath);
  if (!key) return false;
  const list = Array.isArray(pins) ? pins : [];
  return list.some((p) => {
    if (!p) return false;
    return normalizePathKey(p.path) === key || (p.sourcePath && normalizePathKey(p.sourcePath) === key);
  });
}

function atomicWriteJson(filePath, data, opts = {}) {
  const backup = opts.backup !== false;
  const f = opts.fsImpl || fs;
  const dir = path.dirname(filePath);
  if (typeof f.mkdirSync === 'function') f.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify(data, null, 2);
  if (typeof f.renameSync !== 'function') {
    f.writeFileSync(filePath, payload, 'utf8');
    return;
  }
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  f.writeFileSync(tmpPath, payload, 'utf8');
  if (backup && typeof f.copyFileSync === 'function' && f.existsSync(filePath)) {
    try {
      f.copyFileSync(filePath, `${filePath}.bak`);
    } catch {}
  }
  try {
    f.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (typeof f.copyFileSync === 'function') f.copyFileSync(tmpPath, filePath);
      if (typeof f.rmSync === 'function') f.rmSync(tmpPath, { force: true });
    } catch (fallbackErr) {
      try { if (typeof f.rmSync === 'function') f.rmSync(tmpPath, { force: true }); } catch {}
      throw fallbackErr || err;
    }
  }
}

function readJsonWithBackup(filePath, opts = {}) {
  const f = opts.fsImpl || fs;
  const candidates = [filePath, `${filePath}.bak`];
  for (let i = 0; i < candidates.length; i += 1) {
    const p = candidates[i];
    if (typeof f.existsSync === 'function' && !f.existsSync(p)) continue;
    try {
      const parsed = JSON.parse(f.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return { data: parsed, recoveredFromBackup: i === 1 };
      }
    } catch {}
  }
  return { data: null, recoveredFromBackup: false };
}

function sanitizeLoadedConfig(raw, defaults) {
  const base = { ...defaults };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { config: base, repaired: true };
  }
  const merged = { ...base, ...raw };
  let repaired = false;

  if (!Array.isArray(merged.pins)) {
    merged.pins = [];
    repaired = true;
  }
  if (!Array.isArray(merged.topbarExcludedApps)) {
    merged.topbarExcludedApps = [];
    repaired = true;
  } else {
    merged.topbarExcludedApps = merged.topbarExcludedApps.filter((x) => typeof x === 'string' && x.trim());
  }
  for (const boolKey of [
    'initialized', 'includePublicDesktop', 'hideNativeTaskbar', 'topbarEnabled',
    'reserveTopWorkArea', 'dockAlwaysVisible', 'focusPeek', 'preferNativeTray',
    'checkUpdates', 'suppressOnAnyFullscreen', 'magnifierEnabled', 'onboardingDone',
    'windhawkStyleEnabled', 'windhawkStartMenu', 'windhawkExplorer',
  ]) {
    if (typeof merged[boolKey] !== 'boolean') {
      merged[boolKey] = base[boolKey];
      repaired = true;
    }
  }
  for (const strKey of ['shortcut', 'topbarShortcut', 'bothBarsShortcut', 'searchShortcut']) {
    if (typeof merged[strKey] !== 'string') {
      merged[strKey] = base[strKey];
      repaired = true;
    }
  }
  if (merged.selectedDisplayId === '' || merged.selectedDisplayId === undefined) {
    merged.selectedDisplayId = null;
  } else if (merged.selectedDisplayId !== null && !Number.isFinite(Number(merged.selectedDisplayId))) {
    merged.selectedDisplayId = null;
    repaired = true;
  }

  const ensured = ensurePinIds(merged.pins);
  merged.pins = ensured.pins;
  if (ensured.changed) repaired = true;

  return { config: merged, repaired };
}

module.exports = {
  normalizePathKey,
  makePinId,
  ensurePinIds,
  makePinnedCopyName,
  canDeletePinnedCopy,
  findPinIndex,
  reorderPinsByRef,
  resolveInsertIndexById,
  isDesktopItemPinned,
  isPathAlreadyPinned,
  atomicWriteJson,
  readJsonWithBackup,
  sanitizeLoadedConfig,
};
