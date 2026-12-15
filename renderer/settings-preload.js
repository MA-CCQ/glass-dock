'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('settings', {
  change: (key, value) => ipcRenderer.invoke('settings-change', key, value),
  onState: callback => ipcRenderer.on('settings-state', (_, data) => callback(data)),
});
