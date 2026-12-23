'use strict';
function islandPolicyOptions(config = {}, policy = 'normal') {
  const requested = Number(config.notifyMergeWindowMs);
  const mergeWindowMs = Number.isFinite(requested) ? Math.max(0, Math.min(5000, Math.round(requested))) : 800;
  return { privacy: config.notifyPrivacy === true || policy === 'privacy', mergeWindowMs: policy === 'merge' ? Math.max(2000, mergeWindowMs) : mergeWindowMs };
}

// 有界、按应用合并。正在展示的卡片不会因另一应用来消息而换掉点击目标。
function createIslandQueue(limit = 8) {
  const pending = new Map();
  let current = null;
  let sequence = 0;
  return {
    enqueue(payload) {
      const id = String(payload.appId || 'wechat');
      const previous = pending.get(id);
      if (!previous && pending.size >= limit) pending.delete(pending.keys().next().value);
      pending.set(id, { ...payload, appId: id, merged: (previous ? previous.merged : 0) + 1 });
    },
    next(privacy = false) {
      if (current || !pending.size) return null;
      const [id, item] = pending.entries().next().value;
      pending.delete(id);
      current = { ...item, token: ++sequence };
      if (privacy) { current.title = current.appName || '应用消息'; current.body = '有新消息，点击查看'; }
      else if (current.merged > 1) current.body = `${current.body || '收到新消息'} · ${current.merged} 次提醒`;
      return current;
    },
    current() { return current; },
    finish(token) {
      if (!current || current.token !== token) return false;
      current = null;
      return true;
    },
    remove(appId) { pending.delete(appId); },
    clear() { pending.clear(); current = null; },
    get size() { return pending.size; },
  };
}
module.exports = { createIslandQueue, islandPolicyOptions };
