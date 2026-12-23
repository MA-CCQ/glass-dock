// Dock interaction policies shared with the main process and unit tests.
function summarizePinBatch(paths, add, alreadyPinned) {
  const result = { added: 0, duplicate: 0, failed: 0 };
  for (const value of paths) {
    if (typeof value !== 'string' || !value.trim()) { result.failed++; continue; }
    if (alreadyPinned(value)) { result.duplicate++; continue; }
    try { if (add(value)) result.added++; else result.failed++; } catch { result.failed++; }
  }
  return result;
}
function createLaunchGate({ duration = 3000, now = Date.now } = {}) {
  const pending = new Map();
  return {
    begin(key) {
      const time = now();
      for (const [k, until] of pending) if (until <= time) pending.delete(k);
      if (pending.has(key)) return false;
      pending.set(key, time + duration);
      return true;
    },
    clear(key) { pending.delete(key); },
  };
}
function batchMessage(r) {
  return [`已固定 ${r.added} 个`, r.duplicate ? `${r.duplicate} 个已固定` : '', r.failed ? `${r.failed} 个失败（路径失效或无法读取）` : ''].filter(Boolean).join('，');
}
module.exports = { summarizePinBatch, createLaunchGate, batchMessage };
