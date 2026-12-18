'use strict';

// 外观配置、快捷键录制/冲突检测与配置导入校验的纯逻辑模块
const DEFAULT_SHORTCUTS = {
  shortcut: 'Alt+Q',
  topbarShortcut: 'Alt+Shift+Q',
  bothBarsShortcut: 'Ctrl+Alt+Q',
  searchShortcut: 'Alt+Space',
};

const GLASS_STRENGTHS = ['subtle', 'standard', 'vivid'];

const ACCENT_PRESETS = {
  blue: { label: '液态蓝', dark: '#60a5fa', light: '#2563eb' },
  purple: { label: '极光紫', dark: '#a78bfa', light: '#7c3aed' },
  emerald: { label: '翡翠绿', dark: '#34d399', light: '#059669' },
  amber: { label: '琥珀橙', dark: '#fbbf24', light: '#d97706' },
  rose: { label: '玫瑰粉', dark: '#fb7185', light: '#e11d48' },
};

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function getAppearanceConfig(config = {}) {
  const accentKey = ACCENT_PRESETS[config.accentColor] ? config.accentColor : 'blue';
  return {
    iconSize: clampInt(config.iconSize, 40, 56, 48),
    tileGap: clampInt(config.tileGap, 0, 10, 4),
    magnifierEnabled: config.magnifierEnabled !== false,
    glassStrength: GLASS_STRENGTHS.includes(config.glassStrength) ? config.glassStrength : 'standard',
    accentColor: accentKey,
    accent: ACCENT_PRESETS[accentKey].dark,
    accentLight: ACCENT_PRESETS[accentKey].light,
    hotZoneWidth: clampInt(config.hotZoneWidth, 200, 800, 320),
    dwellMs: clampInt(config.dwellMs, 40, 500, 200),
  };
}

function normalizeAccelerator(acc) {
  const raw = String(acc || '').trim();
  if (!raw) return '';
  const parts = raw.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return '';
  const mods = [];
  let key = '';
  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === 'ctrl' || low === 'control' || low === 'commandorcontrol') {
      if (!mods.includes('Ctrl')) mods.push('Ctrl');
    } else if (low === 'alt') {
      if (!mods.includes('Alt')) mods.push('Alt');
    } else if (low === 'shift') {
      if (!mods.includes('Shift')) mods.push('Shift');
    } else if (low === 'super' || low === 'meta' || low === 'win' || low === 'command') {
      if (!mods.includes('Super')) mods.push('Super');
    } else {
      const named = { space: 'Space', tab: 'Tab', enter: 'Enter', esc: 'Escape', escape: 'Escape', up: 'Up', down: 'Down', left: 'Left', right: 'Right' };
      if (named[low]) key = named[low];
      else if (/^f([1-9]|1[0-2])$/.test(low)) key = part.toUpperCase();
      else key = part.length === 1 ? part.toUpperCase() : part;
    }
  }
  if (!mods.length || !key) return '';
  return [...mods, key].join('+');
}

function validateShortcutChange(config = {}, targetKey, nextValue) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_SHORTCUTS, targetKey)) {
    return { ok: false, reason: 'unknown-key', accelerator: '' };
  }
  const acc = normalizeAccelerator(nextValue);
  if (!acc) {
    return { ok: false, reason: 'invalid-format', accelerator: '' };
  }
  const lowAcc = acc.toLowerCase();
  for (const k of Object.keys(DEFAULT_SHORTCUTS)) {
    if (k === targetKey) continue;
    const existing = normalizeAccelerator(config[k] || DEFAULT_SHORTCUTS[k]).toLowerCase();
    if (existing && existing === lowAcc) {
      return { ok: false, reason: 'conflict', conflictKey: k, accelerator: acc };
    }
  }
  return { ok: true, reason: '', accelerator: acc };
}

function sanitizeImportedConfig(raw, defaults) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = { ...defaults };
  const boolKeys = [
    'checkUpdates', 'focusPeek', 'preferNativeTray', 'includePublicDesktop',
    'topbarEnabled', 'reserveTopWorkArea', 'hideNativeTaskbar', 'dockAlwaysVisible',
    'suppressOnAnyFullscreen', 'magnifierEnabled', 'onboardingDone',
  ];
  for (const k of boolKeys) {
    if (typeof raw[k] === 'boolean') out[k] = raw[k];
  }
  for (const k of Object.keys(DEFAULT_SHORTCUTS)) {
    if (typeof raw[k] === 'string') {
      const norm = normalizeAccelerator(raw[k]);
      if (norm) out[k] = norm;
    }
  }
  if (['always', 'normal', 'desktop'].includes(raw.topbarLayer)) out.topbarLayer = raw.topbarLayer;
  if (['primary', 'follow-cursor', 'selected'].includes(raw.displayMode)) out.displayMode = raw.displayMode;
  if (Number.isFinite(Number(raw.selectedDisplayId))) out.selectedDisplayId = Number(raw.selectedDisplayId);
  if (Array.isArray(raw.topbarExcludedApps)) {
    out.topbarExcludedApps = raw.topbarExcludedApps.filter((x) => typeof x === 'string' && x.trim()).slice(0, 60);
  }
  const appCfg = getAppearanceConfig(raw);
  out.iconSize = appCfg.iconSize;
  out.tileGap = appCfg.tileGap;
  out.glassStrength = appCfg.glassStrength;
  out.accentColor = appCfg.accentColor;
  out.hotZoneWidth = appCfg.hotZoneWidth;
  out.dwellMs = appCfg.dwellMs;
  if (Array.isArray(raw.pins)) {
    out.pins = raw.pins
      .filter((p) => p && typeof p === 'object' && typeof p.path === 'string' && typeof p.name === 'string')
      .map((p) => ({
        name: p.name.slice(0, 120),
        fileName: String(p.fileName || p.name),
        path: p.path,
        kind: ['app', 'folder', 'file', 'recyclebin'].includes(p.kind) ? p.kind : 'app',
      }));
  }
  return out;
}

module.exports = {
  DEFAULT_SHORTCUTS,
  GLASS_STRENGTHS,
  ACCENT_PRESETS,
  clampInt,
  getAppearanceConfig,
  normalizeAccelerator,
  validateShortcutChange,
  sanitizeImportedConfig,
};
