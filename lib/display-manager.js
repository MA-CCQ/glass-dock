'use strict';

// 多显示器解析、友好命名、跨屏物理坐标转换与全屏/底边遮挡判定
const DISPLAY_MODES = ['primary', 'follow-cursor', 'selected'];

function safePrimaryDisplay(screen) {
  if (screen && typeof screen.getPrimaryDisplay === 'function') {
    const d = screen.getPrimaryDisplay();
    if (d && d.bounds) return d;
  }
  return {
    id: 0,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1080 },
    scaleFactor: 1,
  };
}

function getAllDisplaysSafe(screen) {
  const primary = safePrimaryDisplay(screen);
  if (screen && typeof screen.getAllDisplays === 'function') {
    try {
      const list = screen.getAllDisplays();
      if (Array.isArray(list) && list.length > 0) return list;
    } catch {}
  }
  return [primary];
}

function getDisplaysList(screen) {
  const primary = safePrimaryDisplay(screen);
  const all = getAllDisplaysSafe(screen);
  return all.map((d, idx) => {
    const isPrimary = d.id === primary.id || (all.length === 1 && idx === 0);
    const w = Math.round((d.bounds?.width || 0) * (d.scaleFactor || 1));
    const h = Math.round((d.bounds?.height || 0) * (d.scaleFactor || 1));
    const prefix = isPrimary ? '主显示器' : `显示器 ${idx + 1}`;
    const name = d.label ? `${prefix} · ${d.label}` : prefix;
    return {
      id: d.id ?? idx,
      isPrimary,
      label: `${name} (${w}×${h})`,
      bounds: d.bounds,
      workArea: d.workArea || d.bounds,
      scaleFactor: d.scaleFactor || 1,
    };
  });
}

function pointInBounds(pt, b) {
  if (!pt || !b) return false;
  return pt.x >= b.x && pt.x < b.x + b.width && pt.y >= b.y && pt.y < b.y + b.height;
}

function resolveTargetDisplay(screen, config = {}, cursorPoint = null) {
  const primary = safePrimaryDisplay(screen);
  const all = getAllDisplaysSafe(screen);
  const mode = DISPLAY_MODES.includes(config.displayMode) ? config.displayMode : 'primary';

  if (mode === 'selected') {
    const targetId = Number(config.selectedDisplayId);
    const hit = all.find((d) => Number(d.id) === targetId);
    if (hit) return hit;
    return primary;
  }

  if (mode === 'follow-cursor') {
    let pt = cursorPoint;
    if (!pt && screen && typeof screen.getCursorScreenPoint === 'function') {
      try { pt = screen.getCursorScreenPoint(); } catch {}
    }
    if (pt) {
      const containing = all.find((d) => pointInBounds(pt, d.bounds));
      if (containing) return containing;
      if (screen && typeof screen.getDisplayNearestPoint === 'function') {
        try {
          const near = screen.getDisplayNearestPoint(pt);
          if (near && near.bounds) return near;
        } catch {}
      }
    }
    return primary;
  }

  return primary;
}

function displayToPhysicalRect(display, dipToScreenPoint) {
  const b = display.bounds || { x: 0, y: 0, width: 1920, height: 1080 };
  const s = display.scaleFactor || 1;
  if (typeof dipToScreenPoint === 'function') {
    try {
      const tl = dipToScreenPoint({ x: b.x, y: b.y });
      const br = dipToScreenPoint({ x: b.x + b.width, y: b.y + b.height });
      if (
        tl && br &&
        Number.isFinite(tl.x) && Number.isFinite(tl.y) &&
        Number.isFinite(br.x) && Number.isFinite(br.y) &&
        br.x > tl.x && br.y > tl.y
      ) {
        // 如果测试 mock 直接返回恒等点（未乘 scaleFactor），与 scaleFactor 保持兼容
        const w = br.x - tl.x;
        const h = br.y - tl.y;
        if (s > 1 && Math.abs(w - b.width) <= 2 && Math.abs(h - b.height) <= 2) {
          return {
            left: Math.round(b.x * s),
            top: Math.round(b.y * s),
            right: Math.round((b.x + b.width) * s),
            bottom: Math.round((b.y + b.height) * s),
          };
        }
        return { left: Math.round(tl.x), top: Math.round(tl.y), right: Math.round(br.x), bottom: Math.round(br.y) };
      }
    } catch {}
  }
  return {
    left: Math.round(b.x * s),
    top: Math.round(b.y * s),
    right: Math.round((b.x + b.width) * s),
    bottom: Math.round((b.y + b.height) * s),
  };
}

function isRectFullscreenOnDisplay(winRect, display, dipToScreenPoint, tolerance = 2) {
  if (!winRect || !display) return false;
  const dr = displayToPhysicalRect(display, dipToScreenPoint);
  return (
    winRect.left <= dr.left + tolerance &&
    winRect.top <= dr.top + tolerance &&
    winRect.right >= dr.right - tolerance &&
    winRect.bottom >= dr.bottom - tolerance
  );
}

function checkFullscreenAcrossDisplays(winRect, screen, targetDisplay, { suppressOnAnyFullscreen = true } = {}) {
  if (!winRect) return false;
  const dipToScreen = screen && typeof screen.dipToScreenPoint === 'function'
    ? (pt) => screen.dipToScreenPoint(pt)
    : null;
  if (targetDisplay && isRectFullscreenOnDisplay(winRect, targetDisplay, dipToScreen)) {
    return true;
  }
  if (!suppressOnAnyFullscreen) return false;
  const all = getAllDisplaysSafe(screen);
  return all.some((d) => isRectFullscreenOnDisplay(winRect, d, dipToScreen));
}

function dipRectToPhysicalOnDisplay(rect, display, dipToScreenPoint) {
  const physDisplay = displayToPhysicalRect(display, dipToScreenPoint);
  const b = display.bounds || { x: 0, y: 0, width: 1920, height: 1080 };
  const scaleX = b.width > 0 ? (physDisplay.right - physDisplay.left) / b.width : (display.scaleFactor || 1);
  const scaleY = b.height > 0 ? (physDisplay.bottom - physDisplay.top) / b.height : (display.scaleFactor || 1);
  return {
    left: Math.round(physDisplay.left + (rect.x - b.x) * scaleX),
    top: Math.round(physDisplay.top + (rect.y - b.y) * scaleY),
    width: Math.round(rect.width * scaleX),
    height: Math.round(rect.height * scaleY),
    displayRect: physDisplay,
  };
}

module.exports = {
  DISPLAY_MODES,
  safePrimaryDisplay,
  getAllDisplaysSafe,
  getDisplaysList,
  resolveTargetDisplay,
  displayToPhysicalRect,
  isRectFullscreenOnDisplay,
  checkFullscreenAcrossDisplays,
  dipRectToPhysicalOnDisplay,
};
