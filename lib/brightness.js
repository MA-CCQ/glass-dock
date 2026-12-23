'use strict';

// Only IDs currently returned by WMI can be targeted. Never redirect a stale ID to the first screen.
function monitorValues(items) {
  const values = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const id = item?.instanceName;
    if (typeof id !== 'string' || !id.trim() || id.length > 512 || !Number.isFinite(item.brightness)) continue;
    values.set(id, Math.max(0, Math.min(100, Math.round(item.brightness))));
    if (values.size >= 32) break;
  }
  return Array.from(values, ([instanceName, brightness]) => ({ instanceName, brightness }));
}
function planBrightness(current, request, linked = false) {
  const screens = monitorValues(current);
  if (Array.isArray(request)) {
    const saved = new Map(monitorValues(request).map(m => [m.instanceName, m.brightness]));
    return screens.filter(m => saved.has(m.instanceName)).map(m => ({...m, brightness:saved.get(m.instanceName)}));
  }
  const [target] = monitorValues([request]);
  if (!target || !screens.some(m => m.instanceName === target.instanceName)) return [];
  return linked ? screens.map(m => ({...m, brightness:target.brightness})) : [target];
}

// Keep at most one command in flight and one latest target per display during slider drags.
function createBrightnessQueue(write, onDrain) {
  const pending = new Map();
  let running = false;
  async function drain() {
    running = true;
    const failures = new Set();
    while (pending.size) {
      const [id, value] = pending.entries().next().value;
      pending.delete(id);
      let result;
      try { result = await write(value, id); } catch { result = null; }
      if (result?.ok) failures.delete(id); else failures.add(id);
    }
    running = false;
    onDrain(failures.size);
  }
  return {
    busy: () => running,
    enqueue(changes) {
      for (const item of changes) pending.set(item.instanceName, item.brightness);
      if (!running && pending.size) void drain();
    },
  };
}
module.exports = { monitorValues, planBrightness, createBrightnessQueue };
