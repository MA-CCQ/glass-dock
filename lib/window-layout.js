'use strict';

// 窗口分屏布局纯函数（基于显示器 workArea 计算像素矩形）
const LAYOUT_PRESETS = {
  left: '左半屏',
  right: '右半屏',
  top: '上半屏',
  bottom: '下半屏',
  maximize: '最大化',
  center: '居中窗口',
  q1: '左上四宫格',
  q2: '右上四宫格',
  q3: '左下四宫格',
  q4: '右下四宫格',
};

function computeWindowLayoutBounds(workArea, layoutId, gap = 8) {
  if (!workArea || typeof workArea !== 'object') return null;
  const x = Math.round(Number(workArea.x) || 0);
  const y = Math.round(Number(workArea.y) || 0);
  const w = Math.max(320, Math.round(Number(workArea.width) || 1280));
  const h = Math.max(240, Math.round(Number(workArea.height) || 720));
  const g = Math.max(0, Math.min(24, Math.round(Number(gap) || 0)));
  const halfW = Math.floor((w - g * 3) / 2);
  const halfH = Math.floor((h - g * 3) / 2);

  switch (layoutId) {
    case 'left':
      return { x: x + g, y: y + g, width: halfW, height: h - g * 2 };
    case 'right':
      return { x: x + g * 2 + halfW, y: y + g, width: w - halfW - g * 3, height: h - g * 2 };
    case 'top':
      return { x: x + g, y: y + g, width: w - g * 2, height: halfH };
    case 'bottom':
      return { x: x + g, y: y + g * 2 + halfH, width: w - g * 2, height: h - halfH - g * 3 };
    case 'maximize':
      return { x, y, width: w, height: h };
    case 'center': {
      const cw = Math.round(w * 0.72);
      const ch = Math.round(h * 0.76);
      return { x: x + Math.round((w - cw) / 2), y: y + Math.round((h - ch) / 2), width: cw, height: ch };
    }
    case 'q1':
      return { x: x + g, y: y + g, width: halfW, height: halfH };
    case 'q2':
      return { x: x + g * 2 + halfW, y: y + g, width: w - halfW - g * 3, height: halfH };
    case 'q3':
      return { x: x + g, y: y + g * 2 + halfH, width: halfW, height: h - halfH - g * 3 };
    case 'q4':
      return { x: x + g * 2 + halfW, y: y + g * 2 + halfH, width: w - halfW - g * 3, height: h - halfH - g * 3 };
    default:
      return null;
  }
}

module.exports = {
  LAYOUT_PRESETS,
  computeWindowLayoutBounds,
};
