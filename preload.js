'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cook', {
  getState: () => ipcRenderer.invoke('get-state'),
  setMode: (mode) => ipcRenderer.invoke('set-mode', mode),
  resetSession: () => ipcRenderer.invoke('reset-session'),
  resetAll: () => ipcRenderer.invoke('reset-all'),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),
  openDiscordDev: () => ipcRenderer.invoke('open-discord-dev'),
  setIntention: (text) => ipcRenderer.invoke('set-intention', text),
  setOutcome: (id, outcome) => ipcRenderer.invoke('set-outcome', id, outcome),
  dismissPendingOutcome: () => ipcRenderer.invoke('dismiss-pending-outcome'),
  toggleFocus: () => ipcRenderer.invoke('toggle-focus'),
  openPluginSearch: () => ipcRenderer.invoke('plugin-search-open'),
  windowControl: (action) => ipcRenderer.invoke('window-control', action),
  setFocus: (on) => ipcRenderer.invoke('set-focus', on),
  simSet: (patch) => ipcRenderer.invoke('sim-set', patch),
  onState: (cb) => ipcRenderer.on('state', (_e, state) => cb(state)),
  getUpdateState: () => ipcRenderer.invoke('get-update-state'),
  checkUpdates: () => ipcRenderer.invoke('check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  dismissUpdate: () => ipcRenderer.invoke('dismiss-update'),
  onUpdateState: (cb) => ipcRenderer.on('update-state', (_e, state) => cb(state)),
});
