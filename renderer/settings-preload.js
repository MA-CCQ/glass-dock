'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('settings', {
  change: (key, value) => ipcRenderer.invoke('settings-change', key, value),
  refreshWindhawk: () => ipcRenderer.invoke('windhawk-refresh'),
  reapplyWindhawk: () => ipcRenderer.invoke('windhawk-reapply'),
  resetWindhawk: () => ipcRenderer.invoke('windhawk-reset'),
  openWindhawkInstall: () => ipcRenderer.invoke('windhawk-install-guide'),
  openWindhawkMods: () => ipcRenderer.invoke('windhawk-import-guide'),
  onState: callback => ipcRenderer.on('settings-state', (_, data) => callback(data)),
});