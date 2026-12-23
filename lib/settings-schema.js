'use strict';

const { sanitizeNotifyApps, sanitizeNotifyCustomApps } = require('./wechat-notify');

// 外观配置、快捷键录制/冲突检测与配置导入校验的纯逻辑模块
const DEFAULT_SHORTCUTS = {
  shortcut: 'Alt+Q',
  topbarShortcut: 'Alt+Shift+Q',
  bothBarsShortcut: 'Ctrl+Alt+Q',
  searchShortcut: 'Alt+Space',
};

const GLASS_STRENGTHS = ['subtle', 'standard', 'vivid'];
const THEME_MODES = ['auto', 'dark', 'light'];
const TOPBAR_DENSITIES = ['compact', 'standard', 'full'];
const DEFAULT_CONTROL_TILES = [
  { id: 'wifi', visible: true },
  { id: 'bt', visible: true },
  { id: 'focus', visible: true },
  { id: 'taskbar', visible: true },
];
const CONTROL_TILE_IDS = ['wifi', 'bt', 'focus', 'taskbar'];
const TOPBAR_MODULE_IDS = ['clock', 'ime', 'notifications', 'battery', 'media', 'playback', 'cpu', 'memory', 'tray', 'volume', 'network', 'search', 'start', 'dock', 'taskbar'];
function sanitizeTopbarModules(raw) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || !TOPBAR_MODULE_IDS.includes(item.id) || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push({ id: item.id, visible: item.visible !== false });
  }
  for (const id of TOPBAR_MODULE_IDS) if (!seen.has(id)) out.push({ id, visible: true });
  // 留下可发现的核心入口，避免全部隐藏后无法悬停展开。
  if (!out.some((item) => item.visible)) out.find((item) => item.id === 'clock').visible = true;
  return out;
}

// 与 renderer/tokens.css 的 body[data-glass] 三档 token 保持同一份数值
const GLASS_TOKENS = {
  subtle: { blur: 10, darkAlpha: 0.34, lightAlpha: 0.38, rimAlpha: 0.28 },
  standard: { blur: 22, darkAlpha: 0.62, lightAlpha: 0.68, rimAlpha: 0.56 },
  vivid: { blur: 36, darkAlpha: 0.86, lightAlpha: 0.90, rimAlpha: 0.92 },
};

const ACCENT_PRESETS = {
  blue: { label: '液态蓝', dark: '#60a5fa', light: '#2563eb', rgbDark: '96, 165, 250', rgbLight: '37, 99, 235' },
  purple: { label: '极光紫', dark: '#a78bfa', light: '#7c3aed', rgbDark: '167, 139, 250', rgbLight: '124, 58, 237' },
  emerald: { label: '翡翠绿', dark: '#34d399', light: '#059669', rgbDark: '52, 211, 153', rgbLight: '5, 150, 105' },
  amber: { label: '琥珀橙', dark: '#fbbf24', light: '#d97706', rgbDark: '251, 191, 36', rgbLight: '217, 119, 6' },
  rose: { label: '玫瑰粉', dark: '#fb7185', light: '#e11d48', rgbDark: '251, 113, 133', rgbLight: '225, 29, 72' },
};

function sanitizeControlTiles(raw) {
  const src = Array.isArray(raw) ? raw : DEFAULT_CONTROL_TILES;
  const seen = new Set();
  const out = [];
  for (const item of src) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '').trim();
    if (!CONTROL_TILE_IDS.includes(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, visible: item.visible !== false });
  }
  for (const id of CONTROL_TILE_IDS) {
    if (!seen.has(id)) out.push({ id, visible: true });
  }
  return out;
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function getAppearanceConfig(config = {}) {
  const accentKey = ACCENT_PRESETS[config.accentColor] ? config.accentColor : 'blue';
  const glassStrength = GLASS_STRENGTHS.includes(config.glassStrength) ? config.glassStrength : 'standard';
  const preset = ACCENT_PRESETS[accentKey];
  return {
    iconSize: clampInt(config.iconSize, 40, 56, 48),
    tileGap: clampInt(config.tileGap, 0, 10, 4),
    magnifierEnabled: config.magnifierEnabled !== false,
    themeMode: THEME_MODES.includes(config.themeMode) ? config.themeMode : 'auto',
    glassStrength,
    glassTokens: GLASS_TOKENS[glassStrength],
    accentColor: accentKey,
    accent: preset.dark,
    accentLight: preset.light,
    accentRgb: preset.rgbDark,
    accentLightRgb: preset.rgbLight,
    topbarDensity: TOPBAR_DENSITIES.includes(config.topbarDensity) ? config.topbarDensity : 'standard',
    topbarModules: sanitizeTopbarModules(config.topbarModules),
    topbarAutoCollapse: config.topbarAutoCollapse === true,
    notifyPrivacy: config.notifyPrivacy === true,
    notifyMergeWindowMs: clampInt(config.notifyMergeWindowMs, 0, 5000, 800),
    controlTiles: sanitizeControlTiles(config.controlTiles),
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
    'suppressOnAnyFullscreen', 'magnifierEnabled', 'onboardingDone', 'lowMemoryMode',
    'windhawkStyleEnabled', 'windhawkStartMenu', 'windhawkExplorer',
    'topbarAutoCollapse', 'notifyPrivacy', 'quickNight', 'quickPower', 'quickSnip', 'linkedBrightness',
  ];
  for (const k of boolKeys) {
    if (typeof raw[k] === 'boolean') out[k] = raw[k];
  }
  const usedShortcuts = new Set();
  for (const k of Object.keys(DEFAULT_SHORTCUTS)) {
    if (typeof raw[k] === 'string') {
      const norm = normalizeAccelerator(raw[k]);
      const low = norm ? norm.toLowerCase() : '';
      if (norm && !usedShortcuts.has(low)) {
        out[k] = norm;
        usedShortcuts.add(low);
      } else if (out[k]) {
        usedShortcuts.add(String(out[k]).toLowerCase());
      }
    } else if (out[k]) {
      usedShortcuts.add(String(out[k]).toLowerCase());
    }
  }
  if (['always', 'normal', 'desktop'].includes(raw.topbarLayer)) out.topbarLayer = raw.topbarLayer;
  if (['primary', 'follow-cursor', 'selected'].includes(raw.displayMode)) out.displayMode = raw.displayMode;
  if (raw.selectedDisplayId === null || raw.selectedDisplayId === '' || raw.selectedDisplayId === undefined) {
    out.selectedDisplayId = null;
  } else if (Number.isFinite(Number(raw.selectedDisplayId))) {
    out.selectedDisplayId = Number(raw.selectedDisplayId);
  }
  if (Array.isArray(raw.topbarExcludedApps)) {
    out.topbarExcludedApps = raw.topbarExcludedApps.filter((x) => typeof x === 'string' && x.trim()).slice(0, 60);
  }
  if (Array.isArray(raw.notifyApps)) {
    out.notifyApps = sanitizeNotifyApps(raw.notifyApps);
  }
  if (Array.isArray(raw.notifyCustomApps)) {
    out.notifyCustomApps = sanitizeNotifyCustomApps(raw.notifyCustomApps);
  }
  const appCfg = getAppearanceConfig(raw);
  out.iconSize = appCfg.iconSize;
  out.tileGap = appCfg.tileGap;
  out.glassStrength = appCfg.glassStrength;
  out.themeMode = appCfg.themeMode;
  out.accentColor = appCfg.accentColor;
  out.topbarDensity = appCfg.topbarDensity;
  out.controlTiles = appCfg.controlTiles;
  out.topbarModules = appCfg.topbarModules;
  out.topbarAutoCollapse = appCfg.topbarAutoCollapse;
  out.notifyPrivacy = appCfg.notifyPrivacy;
  out.notifyMergeWindowMs = appCfg.notifyMergeWindowMs;
  if (Object.prototype.hasOwnProperty.call(raw, 'scenes')) out.scenes = require('./scenes').sanitizeScenes(raw.scenes);
  if (Array.isArray(raw.brightnessPreset)) out.brightnessPreset = require('./brightness').monitorValues(raw.brightnessPreset);
  if ([0, 3, 5].includes(raw.dockRecentCount)) out.dockRecentCount = raw.dockRecentCount;
  out.hotZoneWidth = appCfg.hotZoneWidth;
  out.dwellMs = appCfg.dwellMs;
  if (Array.isArray(raw.pins)) {
    out.pins = raw.pins
      .filter((p) => p && typeof p === 'object' && typeof p.path === 'string' && typeof p.name === 'string')
      .map((p) => ({
        ...(typeof p.id === 'string' && p.id.trim() ? { id: p.id.trim() } : {}),
        ...(typeof p.sourcePath === 'string' && p.sourcePath.trim() ? { sourcePath: p.sourcePath.trim() } : {}),
        name: p.name.slice(0, 120),
        ...(typeof p.customName === 'string' ? { customName: p.customName.trim().slice(0,60) } : {}),
        ...(typeof p.group === 'string' ? { group: p.group.trim().slice(0,60) } : {}),
        ...(typeof p.customIcon === 'string' && p.customIcon.length <= 131072 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(p.customIcon) ? { customIcon:p.customIcon } : {}),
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
  THEME_MODES,
  GLASS_TOKENS,
  TOPBAR_DENSITIES,
  DEFAULT_CONTROL_TILES,
  CONTROL_TILE_IDS,
  TOPBAR_MODULE_IDS,
  sanitizeTopbarModules,
  ACCENT_PRESETS,
  clampInt,
  sanitizeControlTiles,
  getAppearanceConfig,
  normalizeAccelerator,
  validateShortcutChange,
  sanitizeImportedConfig,
};
