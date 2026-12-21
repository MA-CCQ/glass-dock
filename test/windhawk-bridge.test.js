'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  buildThemePayload,
  validateThemePayload,
  publishTheme,
  readStatus,
  getThemePath,
  getStatusPath,
  STALE_MS,
} = require('../lib/windhawk-bridge');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dewdock-windhawk-'));
}

function statusPayload(overrides = {}) {
  return {
    schema: 'dewdock.windhawk-status',
    version: 1,
    target: 'startMenu',
    modVersion: '0.1.0',
    build: 26300,
    pid: 12345,
    startedAt: '2026-12-21T10:30:00.000Z',
    lastSeenAt: '2026-12-21T10:31:00.000Z',
    appliedRevision: 7,
    state: 'active',
    error: '',
    ...overrides,
  };
}

test('buildThemePayload derives theme.json from appearance and target flags', () => {
  const config = {
    accentColor: 'purple',
    glassStrength: 'vivid',
    themeMode: 'dark',
    windhawkStyleEnabled: true,
    windhawkStartMenu: true,
    windhawkExplorer: false,
  };
  const payload = buildThemePayload(config, {
    revision: 7,
    now: new Date('2026-12-21T10:30:00.000Z'),
  });

  assert.equal(payload.schema, 'dewdock.windhawk-theme');
  assert.equal(payload.version, 1);
  assert.equal(payload.revision, 7);
  assert.equal(payload.generatedAt, '2026-12-21T10:30:00.000Z');
  assert.equal(payload.enabled, true);
  assert.equal(payload.appearance.themeMode, 'dark');
  assert.deepEqual(payload.appearance.accent, {
    dark: '#a78bfa',
    darkRgb: '167, 139, 250',
    light: '#7c3aed',
    lightRgb: '124, 58, 237',
  });
  assert.deepEqual(payload.appearance.glass, {
    strength: 'vivid',
    blurPx: 36,
    darkAlpha: 0.86,
    lightAlpha: 0.90,
    rimAlpha: 0.92,
  });
  assert.deepEqual(payload.appearance.radius, { window: 12, panel: 16, control: 8 });
  assert.equal(payload.appearance.respectHighContrast, true);
  assert.equal(payload.appearance.respectReducedTransparency, true);

  assert.equal(payload.targets.startMenu.enabled, true);
  assert.equal(payload.targets.startMenu.background.mode, 'acrylic');
  assert.equal(payload.targets.startMenu.background.tint, '#10121A');
  assert.equal(payload.targets.startMenu.background.blurPx, 36);
  assert.equal(payload.targets.startMenu.background.darkAlpha, 0.86);
  assert.equal(payload.targets.startMenu.panel.cornerRadius, 16);
  assert.equal(payload.targets.startMenu.panel.borderAlpha, 0.92);

  assert.equal(payload.targets.explorer.enabled, false);
  assert.equal(payload.targets.explorer.appliesTo, 'file-windows');
  assert.equal(payload.targets.explorer.window.backdrop, 'acrylic');
  assert.equal(payload.targets.explorer.window.cornerRadius, 12);
  assert.equal(payload.targets.explorer.window.blurPx, 36);
  assert.equal(payload.targets.explorer.window.darkAlpha, 0.86);
  assert.equal(payload.targets.explorer.titleBar.dark, true);
  assert.equal(payload.limits.minModVersion, '0.1.0');
  assert.equal(Object.prototype.hasOwnProperty.call(payload.limits, 'supportedBuilds'), false);

  // v1 only promises window-level fields, but reserved fields may be emitted for later phases.
  assert.equal(payload.targets.startMenu.searchBox.cornerRadius, 8);
  assert.equal(payload.targets.explorer.tabs.cornerRadius, 8);
});

test('buildThemePayload defaults to disabled with standard glass and blue accent', () => {
  const payload = buildThemePayload({}, { revision: 1, now: 2000 });
  assert.equal(payload.enabled, false);
  assert.equal(payload.appearance.themeMode, 'auto');
  assert.equal(payload.appearance.glass.strength, 'standard');
  assert.equal(payload.appearance.glass.blurPx, 22);
  assert.equal(payload.appearance.accent.dark, '#60a5fa');
  assert.equal(payload.targets.startMenu.enabled, true);
  assert.equal(payload.targets.explorer.enabled, true);
  assert.equal(payload.generatedAt, new Date(2000).toISOString());
});

test('validateThemePayload rejects unknown schema or version and normalizes valid payloads', () => {
  const base = buildThemePayload({ windhawkStyleEnabled: true }, { revision: 3, now: 3000 });
  const valid = validateThemePayload({ ...base, unknownField: true });
  assert.equal(valid.ok, true);
  assert.equal(valid.payload.schema, 'dewdock.windhawk-theme');
  assert.equal(valid.payload.enabled, true);
  assert.equal(valid.payload.revision, 3);
  assert.equal(valid.payload.unknownField, undefined);

  assert.equal(validateThemePayload({ ...base, schema: 'other' }).ok, false);
  assert.equal(validateThemePayload({ ...base, version: 2 }).ok, false);
  assert.equal(validateThemePayload({ ...base, revision: 0 }).ok, false);
  assert.equal(validateThemePayload({ ...base, revision: '3' }).ok, false);
  assert.equal(validateThemePayload(null).ok, false);

  const defaults = validateThemePayload({
    schema: 'dewdock.windhawk-theme',
    version: 1,
    revision: 4,
  });
  assert.equal(defaults.ok, true);
  assert.equal(defaults.payload.enabled, false);
  assert.equal(defaults.payload.appearance.themeMode, 'auto');
  assert.equal(defaults.payload.appearance.glass.strength, 'standard');
  assert.equal(defaults.payload.targets.startMenu.enabled, true);
  assert.equal(defaults.payload.targets.explorer.enabled, true);
});

test('publishTheme writes the payload atomically and increments revision over previous file', () => {
  const dir = tempDir();
  const themePath = getThemePath(dir);
  const config = { windhawkStyleEnabled: true, accentColor: 'emerald', glassStrength: 'subtle' };

  const first = publishTheme(config, { themePath, now: 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.revision, 1000);
  assert.equal(first.filePath, themePath);
  const firstSaved = JSON.parse(fs.readFileSync(themePath, 'utf8'));
  assert.equal(firstSaved.revision, 1000);
  assert.equal(firstSaved.enabled, true);
  assert.equal(firstSaved.appearance.accent.dark, '#34d399');
  assert.equal(firstSaved.appearance.glass.blurPx, 10);
  assert.equal(fs.existsSync(`${themePath}.bak`), false);

  const second = publishTheme({ ...config, windhawkStyleEnabled: false }, { themePath, now: 1000 });
  assert.equal(second.ok, true);
  assert.equal(second.revision, 1001);
  const secondSaved = JSON.parse(fs.readFileSync(themePath, 'utf8'));
  assert.equal(secondSaved.enabled, false);
  assert.equal(secondSaved.revision, 1001);
  assert.equal(Object.prototype.hasOwnProperty.call(secondSaved.limits, 'supportedBuilds'), false);

  const third = publishTheme(config, { themePath, now: 5000 });
  assert.equal(third.revision, 5000);
  assert.equal(JSON.parse(fs.readFileSync(themePath, 'utf8')).revision, 5000);
});

test('publishTheme keeps the previous file when writing fails', () => {
  const dir = tempDir();
  const themePath = getThemePath(dir);
  fs.mkdirSync(path.dirname(themePath), { recursive: true });
  const original = buildThemePayload({ windhawkStyleEnabled: true }, { revision: 7, now: 7000 });
  fs.writeFileSync(themePath, JSON.stringify(original, null, 2), 'utf8');

  const failingFs = {
    mkdirSync: fs.mkdirSync,
    existsSync: fs.existsSync,
    writeFileSync: fs.writeFileSync,
    readFileSync: fs.readFileSync,
    rmSync: fs.rmSync,
    renameSync() {
      throw new Error('rename denied');
    },
    copyFileSync() {
      throw new Error('copy denied');
    },
  };
  const result = publishTheme(
    { windhawkStyleEnabled: true, accentColor: 'rose' },
    { themePath, now: 9000, fsImpl: failingFs }
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /rename denied|copy denied/);
  assert.equal(JSON.parse(fs.readFileSync(themePath, 'utf8')).revision, 7);
  assert.equal(JSON.parse(fs.readFileSync(themePath, 'utf8')).appearance.accent.dark, '#60a5fa');
});

test('readStatus computes stale and pending without treating stale as an error', () => {
  const dir = tempDir();
  const statusPath = getStatusPath(dir, 'startMenu');
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });

  const fresh = statusPayload({
    lastSeenAt: new Date(100_000).toISOString(),
    appliedRevision: 7,
  });
  fs.writeFileSync(statusPath, JSON.stringify(fresh), 'utf8');

  const freshRead = readStatus(statusPath, 100_000 + STALE_MS, { currentRevision: 8 });
  assert.equal(freshRead.ok, true);
  assert.equal(freshRead.stale, false);
  assert.equal(freshRead.pending, true);
  assert.equal(freshRead.state, 'active');
  assert.equal(freshRead.target, 'startMenu');

  const missing = readStatus(getStatusPath(dir, 'explorer'), 100_000, { currentRevision: 8 });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'missing');
  assert.equal(missing.stale, true);
  assert.equal(missing.pending, false);

  const stale = statusPayload({
    lastSeenAt: new Date(100_000).toISOString(),
    appliedRevision: 8,
  });
  fs.writeFileSync(statusPath, JSON.stringify(stale), 'utf8');
  const staleRead = readStatus(statusPath, 100_000 + STALE_MS + 1, { currentRevision: 8 });
  assert.equal(staleRead.ok, true);
  assert.equal(staleRead.stale, true);
  assert.equal(staleRead.pending, false);
  assert.equal(staleRead.error, '');

  fs.writeFileSync(statusPath, '{bad json', 'utf8');
  const badRead = readStatus(statusPath, 100_000, { currentRevision: 8 });
  assert.equal(badRead.ok, false);
  assert.equal(badRead.error, 'invalid-json');
  assert.equal(badRead.stale, true);
});

test('readStatus rejects unknown status schema or version and treats missing appliedRevision as pending', () => {
  const dir = tempDir();
  const statusPath = getStatusPath(dir, 'explorer');
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  const now = 200_000;

  fs.writeFileSync(statusPath, JSON.stringify(statusPayload({ target: 'explorer', schema: 'other' })), 'utf8');
  assert.equal(readStatus(statusPath, now, { currentRevision: 3 }).ok, false);

  fs.writeFileSync(statusPath, JSON.stringify(statusPayload({ target: 'explorer', version: 2 })), 'utf8');
  assert.equal(readStatus(statusPath, now, { currentRevision: 3 }).ok, false);

  fs.writeFileSync(
    statusPath,
    JSON.stringify(statusPayload({ target: 'explorer', lastSeenAt: new Date(now).toISOString(), appliedRevision: undefined })),
    'utf8'
  );
  const pending = readStatus(statusPath, now, { currentRevision: 3 });
  assert.equal(pending.ok, true);
  assert.equal(pending.stale, false);
  assert.equal(pending.pending, true);
});

test('buildStartMenuStylerSnippet maps glassStrength and themeMode to WindhawkBlur', () => {
  const { buildStartMenuStylerSnippet } = require('../lib/windhawk-bridge');
  const darkSubtle = buildStartMenuStylerSnippet({ glassStrength: 'subtle', themeMode: 'dark' });
  assert.equal(darkSubtle.strength, 'subtle');
  assert.match(darkSubtle.xml, /<WindhawkBlur BlurAmount="\d+" TintColor="#[0-9A-F]{8}"\/>/);
  assert.match(darkSubtle.tintColor, /10121A$/);
  const lightVivid = buildStartMenuStylerSnippet({ glassStrength: 'vivid', themeMode: 'light' });
  assert.equal(lightVivid.strength, 'vivid');
  assert.match(lightVivid.tintColor, /F8FAFC$/);
  assert.ok(lightVivid.blurAmount > darkSubtle.blurAmount);
});
