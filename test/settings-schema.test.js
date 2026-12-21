'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_SHORTCUTS,
  GLASS_STRENGTHS,
  getAppearanceConfig,
  normalizeAccelerator,
  validateShortcutChange,
  sanitizeImportedConfig,
} = require('../lib/settings-schema');

test('GLASS_TOKENS stays in sync with renderer/tokens.css glass strengths', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'tokens.css'), 'utf8');
  for (const strength of GLASS_STRENGTHS) {
    const block = new RegExp(`body\\[data-glass="${strength}"\\]\\s*\\{([\\s\\S]*?)\\}`).exec(css);
    assert.ok(block, `missing body[data-glass="${strength}"] block in tokens.css`);
    const blur = Number(/--gd-glass-blur:\s*([\d.]+)px/.exec(block[1])?.[1]);
    const darkAlpha = Number(/--gd-glass-alpha-dark:\s*([\d.]+)/.exec(block[1])?.[1]);
    const lightAlpha = Number(/--gd-glass-alpha-light:\s*([\d.]+)/.exec(block[1])?.[1]);
    const rimAlpha = Number(/--gd-rim-alpha:\s*([\d.]+)/.exec(block[1])?.[1]);
    assert.deepEqual(getAppearanceConfig({ glassStrength: strength }).glassTokens, {
      blur, darkAlpha, lightAlpha, rimAlpha,
    }, `glassStrength "${strength}" differs between settings-schema.js and tokens.css`);
  }
});

test('getAppearanceConfig clamps iconSize, tileGap, hotZoneWidth, dwellMs and resolves accents', () => {
  const cfg = getAppearanceConfig({
    iconSize: 99,
    tileGap: -5,
    hotZoneWidth: 1200,
    dwellMs: 10,
    glassStrength: 'vivid',
    accentColor: 'purple',
    magnifierEnabled: false,
  });
  assert.equal(cfg.iconSize, 56);
  assert.equal(cfg.tileGap, 0);
  assert.equal(cfg.hotZoneWidth, 800);
  assert.equal(cfg.dwellMs, 40);
  assert.equal(cfg.glassStrength, 'vivid');
  assert.equal(cfg.accentColor, 'purple');
  assert.equal(cfg.accent, '#a78bfa');
  assert.equal(cfg.magnifierEnabled, false);
});

test('validateShortcutChange normalizes valid keys and blocks conflicts or bare keys', () => {
  const cfg = { ...DEFAULT_SHORTCUTS };
  assert.equal(normalizeAccelerator('ctrl + shift + k'), 'Ctrl+Shift+K');
  assert.equal(validateShortcutChange(cfg, 'searchShortcut', 'K').ok, false);
  const conflict = validateShortcutChange(cfg, 'searchShortcut', 'alt+q');
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'conflict');
  assert.equal(conflict.conflictKey, 'shortcut');

  const ok = validateShortcutChange(cfg, 'searchShortcut', 'ctrl+space');
  assert.equal(ok.ok, true);
  assert.equal(ok.accelerator, 'Ctrl+Space');
});

test('sanitizeImportedConfig strips invalid types and preserves valid settings and pins', () => {
  const defaults = { ...DEFAULT_SHORTCUTS, iconSize: 48, tileGap: 4, topbarLayer: 'always', selectedDisplayId: null, pins: [] };
  const res = sanitizeImportedConfig(
    {
      iconSize: 52,
      topbarLayer: 'invalid-layer',
      selectedDisplayId: '',
      shortcut: 'Alt+Q',
      searchShortcut: 'Alt+Q', // 与 shortcut 冲突，不应覆盖为重复值
      pins: [
        { id: 'pin_1', name: 'Chrome', path: 'C:\\chrome.exe', sourcePath: 'C:\\Desktop\\Chrome.lnk', kind: 'app' },
        { bad: true },
      ],
    },
    defaults
  );
  assert.equal(res.iconSize, 52);
  assert.equal(res.topbarLayer, 'always');
  assert.equal(res.selectedDisplayId, null);
  assert.equal(res.searchShortcut, DEFAULT_SHORTCUTS.searchShortcut);
  assert.equal(res.pins.length, 1);
  assert.equal(res.pins[0].id, 'pin_1');
  assert.equal(res.pins[0].sourcePath, 'C:\\Desktop\\Chrome.lnk');
  assert.equal(sanitizeImportedConfig(null, defaults), null);
});
