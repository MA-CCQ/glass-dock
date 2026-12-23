const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('dock', {
  getState: () => ipcRenderer.invoke('get-state'),
  getWindows: () => ipcRenderer.invoke('get-windows'),
  open: (p) => ipcRenderer.send('open', p),
  focusWindow: (id) => ipcRenderer.send('focus-window', id),
  focusWindowGroup: (ids) => ipcRenderer.send('focus-window-group', ids),
  hoverWindowPicker: (req) => ipcRenderer.send('win-picker-hover', req),
  leaveWindowPicker: (groupKey) => ipcRenderer.send('win-picker-leave', groupKey),
  showWindowPicker: (req) => ipcRenderer.send('win-picker-show', req),
  hideWindowPicker: (opts) => ipcRenderer.send('win-picker-hide', opts),
  reorderPin: (fromOrReq, toIndex) => ipcRenderer.send('pin-reorder', typeof fromOrReq === 'object' && fromOrReq ? fromOrReq : { fromIndex: fromOrReq, toIndex }),
  unpinPin: (ref) => ipcRenderer.send('pin-unpin', ref),
  pinPaths: (paths, insertIndex, beforePinId) => ipcRenderer.send('pin-drop-files', { paths, insertIndex, beforePinId }),
  cycleWindow: (ids, direction) => ipcRenderer.send('dock-cycle-window', { ids, direction }),
  openFiles: (target, paths) => ipcRenderer.send('dock-open-files', { target, paths }),
  saveEdit: (req) => ipcRenderer.send('dock-edit-save', req),
  onEdit: (cb) => ipcRenderer.on('dock-edit', (_e, data) => cb(data)),
  onNotice: (cb) => ipcRenderer.on('dock-notice', (_e, message) => cb(message)),
  onLaunch: (cb) => ipcRenderer.on('dock-launch', (_e, data) => cb(data)),
  getPathForFile: (file) => {
    try { return webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : (file && file.path) || ''; } catch { return ''; }
  },
  context: (info) => ipcRenderer.send('context', info),
  hide: () => ipcRenderer.send('hide'),
  reportReducedMotion: (v) => ipcRenderer.send('reduced-motion', Boolean(v)),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onWindows: (cb) => ipcRenderer.on('windows', (_e, wins) => cb(wins)),
  onVisible: (cb) => ipcRenderer.on('visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('backdrop-image', (_e, url) => cb(url)),
  onHandleState: (cb) => ipcRenderer.on('handle-state', (_e, s) => cb(s)),
  onAppearance: (cb) => ipcRenderer.on('appearance', (_e, a) => cb(a)),
  onWechatAlert: (cb) => ipcRenderer.on('wechat-alert', (_e, info) => cb(info)),
});

contextBridge.exposeInMainWorld('topbar', {
  getStatus: () => ipcRenderer.invoke('topbar-get-status'),
  action: (name) => ipcRenderer.send('topbar-action', name),
  reportRects: (rects) => ipcRenderer.send('topbar-rects', rects),
  context: (pos) => ipcRenderer.send('topbar-context', pos),
  saveModules: (modules) => ipcRenderer.send('topbar-modules', modules),
  onFeedback: (cb) => ipcRenderer.on('topbar-feedback', (_e, payload) => cb(payload)),
  onHover: (cb) => ipcRenderer.on('topbar-hover', (_e, v) => cb(Boolean(v))),
  onStatus: (cb) => ipcRenderer.on('topbar-status', (_e, s) => cb(s)),
  onBackdrop: (cb) => ipcRenderer.on('topbar-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('topbar-backdrop-image', (_e, url) => cb(url)),
  onAppearance: (cb) => ipcRenderer.on('appearance', (_e, a) => cb(a)),
});

contextBridge.exposeInMainWorld('trayPopup', {
  getItems: () => ipcRenderer.invoke('tray-get-items'),
  activate: (item) => ipcRenderer.send('tray-activate', item),
  action: (name) => ipcRenderer.send('tray-action', name),
  context: (info) => ipcRenderer.send('tray-context', info),
  hide: () => ipcRenderer.send('tray-hide'),
  onItems: (cb) => ipcRenderer.on('tray-items', (_e, items) => cb(items)),
  onVisible: (cb) => ipcRenderer.on('tray-visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('tray-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('tray-backdrop-image', (_e, url) => cb(url)),
});

contextBridge.exposeInMainWorld('winPicker', {
  getData: () => ipcRenderer.invoke('win-picker-get-data'),
  activate: (id) => ipcRenderer.send('win-picker-activate', id),
  activateAll: (ids) => ipcRenderer.send('win-picker-activate-all', ids),
  closeWindow: (id) => ipcRenderer.send('win-picker-close', id),
  hide: (opts) => ipcRenderer.send('win-picker-hide', opts),
  onData: (cb) => ipcRenderer.on('win-picker-data', (_e, d) => cb(d)),
  onThumbs: (cb) => ipcRenderer.on('win-picker-thumbs', (_e, map) => cb(map)),
  onClosePending: (cb) => ipcRenderer.on('win-picker-close-pending', (_e, id) => cb(id)),
  onVisible: (cb) => ipcRenderer.on('win-picker-visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('win-picker-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('win-picker-backdrop-image', (_e, url) => cb(url)),
});

contextBridge.exposeInMainWorld('sysinfo', {
  getData: () => ipcRenderer.invoke('sysinfo-get-data'),
  action: (name) => ipcRenderer.send('sysinfo-action', name),
  killProcess: (pid, name, started) => ipcRenderer.invoke('sysinfo-kill-process', { pid, name, started }),
  seekMedia: (positionSec, sessionId) => ipcRenderer.invoke('sysinfo-seek-media', positionSec, sessionId),
  mediaCommand: (op, sessionId) => ipcRenderer.invoke('sysinfo-media-command', op, sessionId),
  loadLyrics: (sessionId) => ipcRenderer.invoke('sysinfo-load-lyrics', sessionId),
  hide: () => ipcRenderer.send('sysinfo-hide'),
  onData: (cb) => ipcRenderer.on('sysinfo-data', (_e, d) => cb(d)),
  onVisible: (cb) => ipcRenderer.on('sysinfo-visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('sysinfo-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('sysinfo-backdrop-image', (_e, url) => cb(url)),
  onAppearance: (cb) => ipcRenderer.on('appearance', (_e, a) => cb(a)),
});

contextBridge.exposeInMainWorld('calendarPopup', {
  getData: () => ipcRenderer.invoke('calendar-get-data'),
  addReminder: (item) => ipcRenderer.invoke('calendar-add-reminder', item),
  toggleReminder: (id, dateKey) => ipcRenderer.invoke('calendar-toggle-reminder', id, dateKey),
  deleteReminder: (id) => ipcRenderer.invoke('calendar-delete-reminder', id),
  editReminder: (id, patch) => ipcRenderer.invoke('calendar-edit-reminder', id, patch),
  snoozeReminder: (id, dateKey) => ipcRenderer.invoke('calendar-snooze-reminder', id, dateKey),
  undo: () => ipcRenderer.invoke('calendar-undo'),
  action: (name) => ipcRenderer.send('calendar-action', name),
  hide: () => ipcRenderer.send('calendar-hide'),
  onData: (cb) => ipcRenderer.on('calendar-data', (_e, d) => cb(d)),
  onVisible: (cb) => ipcRenderer.on('calendar-visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('calendar-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('calendar-backdrop-image', (_e, url) => cb(url)),
  onAppearance: (cb) => ipcRenderer.on('appearance', (_e, a) => cb(a)),
});

contextBridge.exposeInMainWorld('searchBox', {
  query: (text, seq) => ipcRenderer.invoke('search-query', text, seq),
  tools: (op, item, value) => ipcRenderer.invoke('search-tools', op, item, value),
  execute: (item) => ipcRenderer.send('search-execute', item),
  hide: () => ipcRenderer.send('search-hide'),
  onIcons: (cb) => ipcRenderer.on('search-icons', (_e, payload) => cb(payload)),
  onVisible: (cb) => ipcRenderer.on('search-visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('search-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('search-backdrop-image', (_e, url) => cb(url)),
  onAppearance: (cb) => ipcRenderer.on('appearance', (_e, a) => cb(a)),
});

contextBridge.exposeInMainWorld('onboarding', {
  getState: () => ipcRenderer.invoke('onboarding-get-state'),
  apply: (patch) => ipcRenderer.invoke('onboarding-apply', patch),
  finish: () => ipcRenderer.send('onboarding-finish'),
});

contextBridge.exposeInMainWorld('controlCenter', {
  getData: () => ipcRenderer.invoke('control-get-data'),
  listWifi: () => ipcRenderer.invoke('control-list-wifi'),
  listBluetooth: () => ipcRenderer.invoke('control-list-bluetooth'),
  audio: (request) => ipcRenderer.invoke('control-audio', request),
  connectWifi: (ssid) => ipcRenderer.invoke('control-connect-wifi', ssid),
  disconnectWifi: () => ipcRenderer.invoke('control-disconnect-wifi'),
  action: (name, value) => ipcRenderer.send('control-action', { name, value }),
  hide: () => ipcRenderer.send('control-hide'),
  onData: (cb) => ipcRenderer.on('control-data', (_e, d) => cb(d)),
  onVisible: (cb) => ipcRenderer.on('control-visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('control-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('control-backdrop-image', (_e, url) => cb(url)),
  onAppearance: (cb) => ipcRenderer.on('appearance', (_e, a) => cb(a)),
});

contextBridge.exposeInMainWorld('wxIsland', {
  click: (token) => ipcRenderer.send('wx-island-click', token),
  hide: (token) => ipcRenderer.send('wx-island-hide', token),
  dismiss: (token) => ipcRenderer.send('wx-island-dismiss', token),
  hover: (token, hovered) => ipcRenderer.send('wx-island-hover', { token, hovered }),
  onShow: (cb) => ipcRenderer.on('wx-island-show', (_e, payload) => cb(payload)),
  onIcon: (cb) => ipcRenderer.on('wx-island-icon', (_e, payload) => cb(payload)),
  onBackdrop: (cb) => ipcRenderer.on('wx-island-backdrop', (_e, light) => cb(light)),
  onAppearance: (cb) => ipcRenderer.on('appearance', (_e, a) => cb(a)),
});
