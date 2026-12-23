'use strict';
(function () {
  function applyGlassTokens(appearance) {
    if (!appearance || typeof appearance !== 'object') return;
    const root = document.documentElement;
    root.dataset.motion = appearance.motion || 'normal';
    if (appearance.accent) root.style.setProperty('--gd-accent', appearance.accent);
    if (appearance.accentRgb) root.style.setProperty('--gd-accent-rgb', appearance.accentRgb);
    if (appearance.accentLight) root.style.setProperty('--gd-accent-light', appearance.accentLight);
    if (appearance.accentLightRgb) root.style.setProperty('--gd-accent-light-rgb', appearance.accentLightRgb);
    if (appearance.glassTokens) {
      const gt = appearance.glassTokens;
      if (gt.blur) root.style.setProperty('--gd-glass-blur', `${gt.blur}px`);
      if (typeof gt.darkAlpha === 'number') root.style.setProperty('--gd-glass-alpha-dark', String(gt.darkAlpha));
      if (typeof gt.lightAlpha === 'number') root.style.setProperty('--gd-glass-alpha-light', String(gt.lightAlpha));
      if (typeof gt.rimAlpha === 'number') root.style.setProperty('--gd-rim-alpha', String(gt.rimAlpha));
    }
    if (appearance.glassStrength && document.body) {
      document.body.dataset.glass = appearance.glassStrength;
    }
    if (appearance.topbarDensity && document.body && document.getElementById('pillIsland')) {
      document.body.dataset.density = appearance.topbarDensity;
    }
  }
  window.applyGlassTokens = applyGlassTokens;
})();
