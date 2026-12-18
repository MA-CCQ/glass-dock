// 多窗口选择浮窗的纯函数工具（窗口标题整理、分组解析、浮窗矩形与屏幕边缘防裁切定位）
const PICKER_PAD = 20;
const PICKER_WIDTH = 304;
const PICKER_HEADER_H = 38;
const PICKER_HEADER_GAP = 6;
const PICKER_ROW_H = 40;
const PICKER_ROW_GAP = 4;
const PICKER_PAD_Y = 12;
const PICKER_MAX_VISIBLE = 7;
const PICKER_GAP_ABOVE_DOCK = 10;
const PICKER_CARD_W = 196;
const PICKER_CARD_H = 148;
const PICKER_CARD_GAP = 10;
const PICKER_CARDS_MAX_COLS = 4;

// 清理常见冗余后缀，让文件夹名与窗口标题一眼可辨（保留原标题做悬停完整提示）
function formatWindowTitle(title, exeKey = '', appName = '') {
  const raw = String(title || '').trim();
  const key = String(exeKey || '').toLowerCase();
  if (!raw) return String(appName || '窗口');
  if (key === 'explorer') {
    const cleaned = raw
      .replace(/\s*[-–—]\s*(文件资源管理器|File Explorer)\s*$/i, '')
      .trim();
    return cleaned || String(appName || raw);
  }
  return raw;
}

// 从当前 windowsPayload 解析指定 groupKey（'pin:<idx>' 或 'unpinned:<key>'）的多窗口列表
function resolveWindowGroup(payload, groupKey, pins = []) {
  if (!payload || !groupKey) return null;
  const key = String(groupKey);
  if (key.startsWith('pin:')) {
    const idx = Number(key.slice(4));
    const running = payload.pinsRunning && payload.pinsRunning[idx];
    if (!running || !Array.isArray(running.windows) || running.windows.length < 2) return null;
    const pin = Array.isArray(pins) ? pins[idx] : null;
    const appName = (pin && pin.name) || running.name || '应用';
    const exeKey = running.exeKey || '';
    const icon = (pin && pin.icon) || running.icon || '';
    return {
      groupKey: key,
      appName,
      exeKey,
      icon,
      windows: running.windows.map((w) => ({
        id: w.id,
        title: w.title || appName,
        displayTitle: formatWindowTitle(w.title, exeKey, appName),
        active: Boolean(w.active),
        minimized: Boolean(w.minimized),
      })),
    };
  }
  if (key.startsWith('unpinned:')) {
    const gKey = key.slice(9);
    const list = Array.isArray(payload.unpinned) ? payload.unpinned : [];
    const hit = list.find((w) => w.groupKey === gKey || w.id === gKey);
    if (!hit || !Array.isArray(hit.windows) || hit.windows.length < 2) return null;
    const appName = hit.appName || hit.name || '应用';
    const exeKey = hit.exeKey || '';
    return {
      groupKey: key,
      appName,
      exeKey,
      icon: hit.icon || '',
      windows: hit.windows.map((w) => ({
        id: w.id,
        title: w.title || appName,
        displayTitle: formatWindowTitle(w.title, exeKey, appName),
        active: Boolean(w.active),
        minimized: Boolean(w.minimized),
      })),
    };
  }
  return null;
}

// 计算紧贴触发图标正上方的浮窗窗口边界（支持列表模式与缩略图卡片模式，自动夹紧屏幕安全区）
function computeWinPickerBounds({ anchorX, dockTopY, workArea, itemCount, pad = PICKER_PAD, mode = 'list' }) {
  const wa = workArea || { x: 0, y: 0, width: 1920, height: 1080 };
  const count = Math.max(1, Number(itemCount) || 1);
  let cardW;
  let cardH;
  if (mode === 'cards') {
    const maxColsByScreen = Math.max(1, Math.floor((wa.width - 56) / (PICKER_CARD_W + PICKER_CARD_GAP)));
    const visibleCols = Math.min(count, PICKER_CARDS_MAX_COLS, maxColsByScreen);
    const innerW = visibleCols * PICKER_CARD_W + Math.max(0, visibleCols - 1) * PICKER_CARD_GAP + 28;
    cardW = Math.min(Math.max(240, wa.width - 24), Math.max(320, innerW));
    cardH = PICKER_PAD_Y * 2 + PICKER_HEADER_H + PICKER_HEADER_GAP + PICKER_CARD_H + 8;
  } else {
    const visibleRows = Math.max(1, Math.min(PICKER_MAX_VISIBLE, count));
    const listH = visibleRows * PICKER_ROW_H + Math.max(0, visibleRows - 1) * PICKER_ROW_GAP;
    cardW = Math.min(PICKER_WIDTH, Math.max(220, wa.width - 24));
    cardH = PICKER_PAD_Y * 2 + PICKER_HEADER_H + PICKER_HEADER_GAP + listH;
  }

  const minCardX = wa.x + 12;
  const maxCardX = Math.max(minCardX, wa.x + wa.width - cardW - 12);
  const cardX = Math.max(minCardX, Math.min(maxCardX, Math.round(anchorX - cardW / 2)));
  const cardY = Math.max(wa.y + 12, Math.round(dockTopY - PICKER_GAP_ABOVE_DOCK - cardH));
  const originX = Math.max(24, Math.min(cardW - 24, Math.round(anchorX - cardX)));

  return {
    x: cardX - pad,
    y: cardY - pad,
    width: cardW + pad * 2,
    height: cardH + pad * 2,
    cardRect: { x: cardX, y: cardY, width: cardW, height: cardH },
    originX,
  };
}

module.exports = {
  PICKER_PAD,
  PICKER_WIDTH,
  PICKER_HEADER_H,
  PICKER_HEADER_GAP,
  PICKER_ROW_H,
  PICKER_ROW_GAP,
  PICKER_PAD_Y,
  PICKER_MAX_VISIBLE,
  PICKER_GAP_ABOVE_DOCK,
  PICKER_CARD_W,
  PICKER_CARD_H,
  PICKER_CARD_GAP,
  PICKER_CARDS_MAX_COLS,
  formatWindowTitle,
  resolveWindowGroup,
  computeWinPickerBounds,
};
