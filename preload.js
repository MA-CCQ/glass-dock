const { contextBridge, ipcRenderer } = require('electron');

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
  context: (info) => ipcRenderer.send('context', info),
  hide: () => ipcRenderer.send('hide'),
  reportReducedMotion: (v) => ipcRenderer.send('reduced-motion', Boolean(v)),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onWindows: (cb) => ipcRenderer.on('windows', (_e, wins) => cb(wins)),
  onVisible: (cb) => ipcRenderer.on('visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('backdrop-image', (_e, url) => cb(url)),
  onHandleState: (cb) => ipcRenderer.on('handle-state', (_e, s) => cb(s)),
});

contextBridge.exposeInMainWorld('topbar', {
  getStatus: () => ipcRenderer.invoke('topbar-get-status'),
  action: (name) => ipcRenderer.send('topbar-action', name),
  reportRects: (rects) => ipcRenderer.send('topbar-rects', rects),
  context: (pos) => ipcRenderer.send('topbar-context', pos),
  onStatus: (cb) => ipcRenderer.on('topbar-status', (_e, s) => cb(s)),
  onBackdrop: (cb) => ipcRenderer.on('topbar-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('topbar-backdrop-image', (_e, url) => cb(url)),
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
  onVisible: (cb) => ipcRenderer.on('win-picker-visible', (_e, v) => cb(v)),
  onBackdrop: (cb) => ipcRenderer.on('win-picker-backdrop', (_e, light) => cb(light)),
  onBackdropImage: (cb) => ipcRenderer.on('win-picker-backdrop-image', (_e, url) => cb(url)),
});
