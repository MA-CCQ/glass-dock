'use strict';

// 纯内存剪贴板历史（不落盘，默认保留最近 20 条，跳过空白与超长内容）
function createClipboardHistory({ maxItems = 20, maxLength = 4000 } = {}) {
  let items = [];
  let seq = 0;

  function add(rawText, now = Date.now()) {
    const text = String(rawText || '').trim();
    if (!text || text.length > maxLength) return false;
    const prevIdx = items.findIndex((it) => it.text === text);
    if (prevIdx === 0) return false;
    if (prevIdx > 0) items.splice(prevIdx, 1);
    items.unshift({
      id: `cb-${++seq}`,
      text,
      preview: text.replace(/\s+/g, ' ').slice(0, 72),
      ts: now,
    });
    if (items.length > maxItems) items.length = maxItems;
    return true;
  }

  function list(query = '', limit = 8) {
    const q = String(query || '').trim().toLowerCase();
    const filtered = q ? items.filter((it) => it.text.toLowerCase().includes(q)) : items;
    return filtered.slice(0, Math.max(1, Number(limit) || 8));
  }

  function clear() {
    items = [];
  }

  function size() {
    return items.length;
  }

  return { add, list, clear, size };
}

module.exports = { createClipboardHistory };
