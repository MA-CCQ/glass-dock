'use strict';

// 纯内存剪贴板历史（不落盘，默认保留最近 20 条，跳过空白与超长内容）
function createClipboardHistory({ maxItems = 20, maxLength = 4000 } = {}) {
  let items = [];
  let seq = 0;
  let paused = false;

  function add(rawText, now = Date.now()) {
    const text = String(rawText ?? '');
    if (paused || !text || !text.trim() || text.length > maxLength) return false;
    const prevIdx = items.findIndex((it) => it.text === text);
    if (prevIdx === 0) return false;
    const pinned = prevIdx > 0 && items[prevIdx].pinned;
    if (prevIdx > 0) items.splice(prevIdx, 1);
    items.unshift({
      id: `cb-${++seq}`,
      text,
      preview: text.trim().replace(/\s+/g, ' ').slice(0, 72),
      ts: now,
      pinned: Boolean(pinned),
    });
    if (items.length > maxItems) {
      const idx = items.findLastIndex((it) => !it.pinned);
      items.splice(idx < 0 ? items.length - 1 : idx, 1);
    }
    return true;
  }

  function remove(id) {
    const idx = items.findIndex((it) => it.id === id);
    if (idx < 0) return false;
    items.splice(idx, 1);
    return true;
  }

  function list(query = '', limit = 8) {
    const q = String(query || '').trim().toLowerCase();
    const filtered = q ? items.filter((it) => it.text.toLowerCase().includes(q)) : items;
    return filtered.slice().sort((a,b) => Number(b.pinned)-Number(a.pinned) || b.ts-a.ts).slice(0, Math.max(1, Number(limit) || 8)).map((it) => ({...it}));
  }

  function clear() {
    items = [];
  }

  function size() {
    return items.length;
  }

  function togglePin(id) { const item = items.find((it) => it.id === id); if (!item) return false; item.pinned = !item.pinned; return true; }
  return { add, remove, list, clear, size, togglePin, setPaused: (value) => { paused = Boolean(value); return paused; }, isPaused: () => paused };
}

module.exports = { createClipboardHistory };
