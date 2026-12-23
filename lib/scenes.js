'use strict';
// Scene changes are overlays. Never persist foreground overrides into the user's layout.
const presets = {
  normal: { label: '日常', notify: 'normal' },
  office: { label: '办公', density: 'compact', dock: true, notify: 'merge', motion: 'short' },
  game: { label: '游戏', hide: true, notify: 'silent', motion: 'off' },
  present: { label: '演示', density: 'compact', dock: false, notify: 'privacy', motion: 'short' },
  saver: { label: '节能', density: 'compact', dock: false, notify: 'normal', motion: 'off' },
};
function appKey(name) {
  const key = String(name || '').trim().toLowerCase().replace(/\.exe$/i, '');
  return key.length <= 96 && !/[<>:"/\\|?*\x00-\x1f]/.test(key) ? key : '';
}
function sanitizeScenes(raw) {
  const valid = id => typeof id === 'string' && Object.hasOwn(presets, id);
  const rules = [];
  const seen = new Set();
  for (const item of Array.isArray(raw?.rules) ? raw.rules : []) {
    const key = appKey(item?.exe);
    if (!key || seen.has(key) || !valid(item.scene)) continue;
    seen.add(key);
    rules.push({ exe: key, scene: item.scene });
    if (rules.length === 64) break;
  }
  return { base: valid(raw?.base) && raw.base !== 'game' ? raw.base : 'normal', rules };
}
function resolveScene(settings, foreground) {
  const key = appKey(foreground);
  return settings.rules.find(rule => rule.exe === key)?.scene || settings.base;
}
module.exports = { presets, sanitizeScenes, resolveScene };
