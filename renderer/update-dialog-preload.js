'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('updateDialog', {
  getState: () => ipcRenderer.invoke('update-dialog-get-state'),
  action: (name, payload) => ipcRenderer.send('update-dialog-action', { name, payload }),
  onState: (cb) => ipcRenderer.on('update-dialog-state', (_e, s) => cb(s)),
});
