'use strict';

// Dock 固定项拖拽重排、拖出取消与插入定位的纯逻辑函数
const UNPIN_DRAG_Y_THRESHOLD = 52;

function clampInsertIndex(index, length) {
  const len = Math.max(0, Number(length) || 0);
  const n = Number(index);
  if (!Number.isFinite(n)) return len;
  return Math.max(0, Math.min(len, Math.trunc(n)));
}

function reorderArray(list, fromIndex, toIndex) {
  if (!Array.isArray(list)) return [];
  const len = list.length;
  const from = Math.trunc(Number(fromIndex));
  const to = Math.trunc(Number(toIndex));
  if (!Number.isFinite(from) || !Number.isFinite(to)) return list.slice();
  if (from < 0 || from >= len || to < 0 || to >= len || from === to) return list.slice();
  const next = list.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

// 按各图块水平中点计算插入槽位（insertBeforeIndex 为 0..n，targetIndex 为移动后的最终下标）
function resolveDropSlot(midpoints, pointerX, draggingIndex = -1) {
  const n = Array.isArray(midpoints) ? midpoints.length : 0;
  if (n === 0) return { insertBeforeIndex: 0, targetIndex: 0, isNoOp: draggingIndex === 0 };

  let insertBeforeIndex = n;
  for (let i = 0; i < n; i++) {
    if (pointerX < midpoints[i]) {
      insertBeforeIndex = i;
      break;
    }
  }

  if (draggingIndex < 0 || draggingIndex >= n) {
    return { insertBeforeIndex, targetIndex: insertBeforeIndex, isNoOp: false };
  }

  const isNoOp = insertBeforeIndex === draggingIndex || insertBeforeIndex === draggingIndex + 1;
  const targetIndex = insertBeforeIndex > draggingIndex ? insertBeforeIndex - 1 : insertBeforeIndex;
  return { insertBeforeIndex, targetIndex, isNoOp };
}

function isUnpinGesture(deltaY, threshold = UNPIN_DRAG_Y_THRESHOLD) {
  return Number.isFinite(deltaY) && deltaY <= -Math.abs(threshold);
}

module.exports = {
  UNPIN_DRAG_Y_THRESHOLD,
  clampInsertIndex,
  reorderArray,
  resolveDropSlot,
  isUnpinGesture,
};
