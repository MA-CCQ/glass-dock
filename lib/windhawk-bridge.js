'use strict';

// Windhawk 主题契约的纯逻辑层：不探测进程、不弹 UI，也不修改系统设置。
const fs = require('node:fs');
const path = require('node:path');
const { getAppearanceConfig, GLASS_STRENGTHS, GLASS_TOKENS } = require('./settings-schema');
const { atomicWriteJson } = require('./pin-store');

const THEME_SCHEMA = 'dewdock.windhawk-theme';
const STATUS_SCHEMA = 'dewdock.windhawk-status';
const THEME_VERSION = 1;
const STATUS_VERSION = 1;
const STALE_MS = 90 * 1000;
const MIN_MOD_VERSION = '0.1.0';
const DEFAULT_TINT = '#10121A';
const RADIUS = { window: 12, panel: 16, control: 8 };
const DEFAULT_ACCENT = {
  dark: '#60a5fa',
  darkRgb: '96, 165, 250',
  light: '#2563eb',
  lightRgb: '37, 99, 235',
};

function toMillis(value) {
  if (value === undefined || value === null) return Date.now();
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : Date.now();
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : Date.now();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
}

function normalizeAccent(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    dark: isHexColor(src.dark) ? src.dark : DEFAULT_ACCENT.dark,
    darkRgb: typeof src.darkRgb === 'string' && src.darkRgb ? src.darkRgb : DEFAULT_ACCENT.darkRgb,
    light: isHexColor(src.light) ? src.light : DEFAULT_ACCENT.light,
    lightRgb: typeof src.lightRgb === 'string' && src.lightRgb ? src.lightRgb : DEFAULT_ACCENT.lightRgb,
  };
}

function glassFromInput(strength, rawGlass) {
  const safeStrength = GLASS_STRENGTHS.includes(strength) ? strength : 'standard';
  const token = GLASS_TOKENS[safeStrength];
  const src = rawGlass && typeof rawGlass === 'object' ? rawGlass : {};
  return {
    strength: safeStrength,
    blurPx: clampNumber(src.blurPx, 0, 100, token.blur),
    darkAlpha: clampNumber(src.darkAlpha, 0, 1, token.darkAlpha),
    lightAlpha: clampNumber(src.lightAlpha, 0, 1, token.lightAlpha),
    rimAlpha: clampNumber(src.rimAlpha, 0, 1, token.rimAlpha),
  };
}

function buildTargets(config, glass, themeMode) {
  const startMenuEnabled = config.windhawkStartMenu !== false;
  const explorerEnabled = config.windhawkExplorer !== false;
  return {
    startMenu: {
      enabled: startMenuEnabled,
      background: {
        mode: 'acrylic',
        tint: DEFAULT_TINT,
        darkAlpha: glass.darkAlpha,
        lightAlpha: glass.lightAlpha,
        blurPx: glass.blurPx,
      },
      panel: {
        cornerRadius: RADIUS.panel,
        borderAlpha: glass.rimAlpha,
        showBorder: true,
      },
      searchBox: { backgroundAlpha: 0.5, cornerRadius: RADIUS.control },
      pinned: { tileOpacity: 0.94, useAccentForeground: true },
      recommended: { tileOpacity: 0.9 },
      footer: { backgroundAlpha: 0.55 },
    },
    explorer: {
      enabled: explorerEnabled,
      appliesTo: 'file-windows',
      window: {
        backdrop: 'acrylic',
        tint: DEFAULT_TINT,
        darkAlpha: glass.darkAlpha,
        lightAlpha: glass.lightAlpha,
        blurPx: glass.blurPx,
        cornerRadius: RADIUS.window,
      },
      titleBar: {
        dark: themeMode !== 'light',
        useAccent: false,
      },
      navPane: { backgroundAlpha: 0.5 },
      commandBar: { backgroundAlpha: 0.45 },
      addressBar: { backgroundAlpha: 0.5, cornerRadius: RADIUS.control },
      tabs: { backgroundAlpha: 0.45, cornerRadius: RADIUS.control, accentLine: true },
      content: { backgroundAlpha: 0.3 },
      selection: { useAccent: true, alpha: 0.2 },
    },
  };
}

function buildThemePayload(config = {}, options = {}) {
  const revision = options.revision === undefined ? Date.now() : options.revision;
  if (!Number.isInteger(revision) || revision <= 0) {
    throw new Error('revision must be a positive integer');
  }
  const nowMs = toMillis(options.now);
  const app = getAppearanceConfig(config || {});
  const glass = {
    strength: app.glassStrength,
    blurPx: app.glassTokens.blur,
    darkAlpha: app.glassTokens.darkAlpha,
    lightAlpha: app.glassTokens.lightAlpha,
    rimAlpha: app.glassTokens.rimAlpha,
  };
  const enabled = options.enabled === undefined ? config.windhawkStyleEnabled === true : options.enabled === true;
  const payload = {
    schema: THEME_SCHEMA,
    version: THEME_VERSION,
    revision,
    generatedAt: new Date(nowMs).toISOString(),
    enabled,
    appearance: {
      themeMode: app.themeMode,
      accent: {
        dark: app.accent,
        darkRgb: app.accentRgb,
        light: app.accentLight,
        lightRgb: app.accentLightRgb,
      },
      glass,
      radius: { ...RADIUS },
      respectHighContrast: true,
      respectReducedTransparency: true,
    },
    targets: buildTargets(config || {}, glass, app.themeMode),
    limits: { minModVersion: MIN_MOD_VERSION },
  };
  return payload;
}

function normalizeTargets(raw, glass, themeMode) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const startSrc = src.startMenu && typeof src.startMenu === 'object' ? src.startMenu : {};
  const expSrc = src.explorer && typeof src.explorer === 'object' ? src.explorer : {};
  const bgSrc = startSrc.background && typeof startSrc.background === 'object' ? startSrc.background : {};
  const panelSrc = startSrc.panel && typeof startSrc.panel === 'object' ? startSrc.panel : {};
  const winSrc = expSrc.window && typeof expSrc.window === 'object' ? expSrc.window : {};
  const titleSrc = expSrc.titleBar && typeof expSrc.titleBar === 'object' ? expSrc.titleBar : {};

  return {
    startMenu: {
      enabled: startSrc.enabled !== false,
      background: {
        mode: typeof bgSrc.mode === 'string' && bgSrc.mode ? bgSrc.mode : 'acrylic',
        tint: isHexColor(bgSrc.tint) ? bgSrc.tint : DEFAULT_TINT,
        darkAlpha: clampNumber(bgSrc.darkAlpha, 0, 1, glass.darkAlpha),
        lightAlpha: clampNumber(bgSrc.lightAlpha, 0, 1, glass.lightAlpha),
        blurPx: clampNumber(bgSrc.blurPx, 0, 100, glass.blurPx),
      },
      panel: {
        cornerRadius: clampInt(panelSrc.cornerRadius, 0, 60, RADIUS.panel),
        borderAlpha: clampNumber(panelSrc.borderAlpha, 0, 1, glass.rimAlpha),
        showBorder: panelSrc.showBorder !== false,
      },
      searchBox: { backgroundAlpha: 0.5, cornerRadius: RADIUS.control },
      pinned: { tileOpacity: 0.94, useAccentForeground: true },
      recommended: { tileOpacity: 0.9 },
      footer: { backgroundAlpha: 0.55 },
    },
    explorer: {
      enabled: expSrc.enabled !== false,
      appliesTo: 'file-windows',
      window: {
        backdrop: typeof winSrc.backdrop === 'string' && winSrc.backdrop ? winSrc.backdrop : 'acrylic',
        tint: isHexColor(winSrc.tint) ? winSrc.tint : DEFAULT_TINT,
        darkAlpha: clampNumber(winSrc.darkAlpha, 0, 1, glass.darkAlpha),
        lightAlpha: clampNumber(winSrc.lightAlpha, 0, 1, glass.lightAlpha),
        blurPx: clampNumber(winSrc.blurPx, 0, 100, glass.blurPx),
        cornerRadius: clampInt(winSrc.cornerRadius, 0, 60, RADIUS.window),
      },
      titleBar: {
        dark: titleSrc.dark === undefined ? themeMode !== 'light' : titleSrc.dark === true,
        useAccent: titleSrc.useAccent === true,
      },
      navPane: { backgroundAlpha: 0.5 },
      commandBar: { backgroundAlpha: 0.45 },
      addressBar: { backgroundAlpha: 0.5, cornerRadius: RADIUS.control },
      tabs: { backgroundAlpha: 0.45, cornerRadius: RADIUS.control, accentLine: true },
      content: { backgroundAlpha: 0.3 },
      selection: { useAccent: true, alpha: 0.2 },
    },
  };
}

function validateThemePayload(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'invalid-payload' };
  }
  if (obj.schema !== THEME_SCHEMA) return { ok: false, error: 'unsupported-schema' };
  if (obj.version !== THEME_VERSION) return { ok: false, error: 'unsupported-version' };
  if (!Number.isInteger(obj.revision) || obj.revision <= 0) {
    return { ok: false, error: 'invalid-revision' };
  }
  const appearanceSrc = obj.appearance && typeof obj.appearance === 'object' ? obj.appearance : {};
  const themeMode = ['auto', 'dark', 'light'].includes(appearanceSrc.themeMode) ? appearanceSrc.themeMode : 'auto';
  const strength = GLASS_STRENGTHS.includes(appearanceSrc.glass && appearanceSrc.glass.strength)
    ? appearanceSrc.glass.strength
    : 'standard';
  const glass = glassFromInput(strength, appearanceSrc.glass);
  const radiusSrc = appearanceSrc.radius && typeof appearanceSrc.radius === 'object' ? appearanceSrc.radius : {};
  const limitsSrc = obj.limits && typeof obj.limits === 'object' ? obj.limits : {};
  const payload = {
    schema: THEME_SCHEMA,
    version: THEME_VERSION,
    revision: obj.revision,
    generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : '',
    enabled: obj.enabled === true,
    appearance: {
      themeMode,
      accent: normalizeAccent(appearanceSrc.accent),
      glass,
      radius: {
        window: clampInt(radiusSrc.window, 0, 60, RADIUS.window),
        panel: clampInt(radiusSrc.panel, 0, 60, RADIUS.panel),
        control: clampInt(radiusSrc.control, 0, 60, RADIUS.control),
      },
      respectHighContrast: appearanceSrc.respectHighContrast !== false,
      respectReducedTransparency: appearanceSrc.respectReducedTransparency !== false,
    },
    targets: normalizeTargets(obj.targets, glass, themeMode),
    limits: {
      minModVersion: typeof limitsSrc.minModVersion === 'string' && limitsSrc.minModVersion
        ? limitsSrc.minModVersion
        : MIN_MOD_VERSION,
    },
  };
  return { ok: true, payload };
}

function readExistingRevision(themePath, fsImpl) {
  try {
    const raw = fsImpl.readFileSync(themePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Number.isInteger(parsed && parsed.revision) && parsed.revision > 0 ? parsed.revision : 0;
  } catch {
    return 0;
  }
}

function publishTheme(config = {}, state = {}) {
  const themePath = state.themePath;
  if (!themePath) return { ok: false, error: 'themePath required' };
  const fsImpl = state.fsImpl || fs;
  const nowMs = toMillis(state.now);
  const previous = readExistingRevision(themePath, fsImpl);
  const revision = Math.max(nowMs, previous + 1, 1);
  let payload;
  try {
    payload = buildThemePayload(config || {}, {
      revision,
      now: nowMs,
      enabled: state.enabled,
    });
    atomicWriteJson(themePath, payload, { backup: false, fsImpl });
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
  return { ok: true, filePath: themePath, revision, payload };
}

function readStatus(statusPath, now, options = {}) {
  const nowMs = toMillis(now);
  let raw;
  try {
    raw = fs.readFileSync(statusPath, 'utf8');
  } catch (err) {
    return {
      ok: false,
      error: err && err.code === 'ENOENT' ? 'missing' : 'read-failed',
      stale: true,
      pending: false,
    };
  }
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid-json', stale: true, pending: false };
  }
  if (!obj || typeof obj !== 'object' || obj.schema !== STATUS_SCHEMA || obj.version !== STATUS_VERSION) {
    return { ok: false, error: 'invalid-status', stale: true, pending: false };
  }
  const lastSeenMs = Date.parse(String(obj.lastSeenAt || ''));
  const stale = !Number.isFinite(lastSeenMs) || nowMs - lastSeenMs > STALE_MS;
  const currentRevision = options && Number.isFinite(options.currentRevision) ? options.currentRevision : null;
  const appliedRevision = Number.isFinite(obj.appliedRevision) ? obj.appliedRevision : null;
  const pending = currentRevision !== null && (appliedRevision === null || appliedRevision < currentRevision);
  return {
    ok: true,
    ...obj,
    error: typeof obj.error === 'string' ? obj.error : '',
    stale,
    pending,
  };
}

function buildStartMenuStylerSnippet(config = {}) {
  const appearance = getAppearanceConfig(config);
  const token = appearance.glassTokens || GLASS_TOKENS.standard;
  const isLight = appearance.themeMode === 'light';
  const alpha = clampNumber(isLight ? token.lightAlpha : token.darkAlpha, 0.1, 0.95, 0.62);
  const alphaHex = Math.round(alpha * 255).toString(16).toUpperCase().padStart(2, '0');
  const rgbHex = isLight ? 'F8FAFC' : '10121A';
  const blur = clampInt(token.blur, 4, 60, 22);
  return {
    strength: appearance.glassStrength,
    themeMode: appearance.themeMode,
    blurAmount: blur,
    tintColor: `#${alphaHex}${rgbHex}`,
    xml: `<WindhawkBlur BlurAmount="${blur}" TintColor="#${alphaHex}${rgbHex}"/>`,
  };
}

function getThemePath(dataDir) {
  return path.join(dataDir, 'windhawk', 'theme.json');
}

function getStatusPath(dataDir, target) {
  const file = target === 'startMenu'
    ? 'status-start-menu.json'
    : target === 'explorer'
      ? 'status-explorer.json'
      : `status-${String(target || 'unknown')}.json`;
  return path.join(dataDir, 'windhawk', file);
}

module.exports = {
  THEME_SCHEMA,
  STATUS_SCHEMA,
  THEME_VERSION,
  STATUS_VERSION,
  STALE_MS,
  MIN_MOD_VERSION,
  buildThemePayload,
  buildStartMenuStylerSnippet,
  validateThemePayload,
  publishTheme,
  readStatus,
  getThemePath,
  getStatusPath,
};