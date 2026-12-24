'use strict';
// Plugin search overlay bridge (v1.6.0, public build).
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pluginSearch', {
  getPlugins: () => ipcRenderer.invoke('plugin-search-list'),
  choose: (name, autoOpen) => ipcRenderer.invoke('plugin-search-choose', name, !!autoOpen),
  setAutoOpen: (on) => ipcRenderer.invoke('plugin-search-set-auto-open', !!on),
  toggleFavourite: (name) => ipcRenderer.invoke('plugin-search-favourite', name),
  close: () => ipcRenderer.invoke('plugin-search-close'),
  onShow: (cb) => ipcRenderer.on('plugin-search-show', () => cb()),
});
