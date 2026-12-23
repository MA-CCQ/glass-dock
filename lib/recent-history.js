'use strict';
function itemKey(item) {
  if (!item || typeof item !== 'object') return '';
  if (item.type === 'path' && typeof item.path === 'string' && item.path) return `path:${item.path.toLowerCase()}`;
  if (item.type === 'action' && typeof item.actionId === 'string' && item.actionId) return `action:${item.actionId}`;
  return ''; // Window handles are transient; never restore them after a restart.
}
function createRecentHistory({ maxItems = 100, initial = [] } = {}) {
  let items = (Array.isArray(initial) ? initial : []).filter(itemKey).slice(0, maxItems).map((item) => ({type:item.type,path:item.path,actionId:item.actionId,title:String(item.title || '').slice(0,160),count:Math.max(0,Math.min(100000,Number(item.count) || 0)),lastUsed:Number(item.lastUsed) || 0,alias:typeof item.alias==='string' ? item.alias.slice(0,48) : ''}));
  function get(item) { return items.find((entry) => itemKey(entry) === itemKey(item)); }
  function record(item, now = Date.now()) {
    const key = itemKey(item);
    if (!key) return false;
    const prev = get(item);
    items = items.filter((entry) => itemKey(entry) !== key);
    items.unshift({ type: item.type, path: item.path, actionId: item.actionId, title: String(item.title || '').slice(0, 160), count: Math.min(100000, (Number(prev && prev.count) || 0) + 1), lastUsed: now, alias: prev && prev.alias || '' });
    items = items.slice(0, maxItems);
    return true;
  }
  function setAlias(item, alias) {
    if (!get(item) && !record(item)) return false;
    get(item).alias = String(alias || '').trim().slice(0, 48);
    return true;
  }
  return { record, get, setAlias, list: (limit = 10) => items.slice().sort((a,b) => b.lastUsed-a.lastUsed).slice(0, limit).map((x) => ({...x})), snapshot: () => items.map((x) => ({...x})), aliases: () => items.filter((x) => x.alias).map((x) => ({...x})) };
}
module.exports = { createRecentHistory, itemKey };
