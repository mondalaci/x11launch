'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  sendQuery(text) {
    ipcRenderer.send('query-changed', text);
  },
  reportSize(size) {
    ipcRenderer.send('launcher-size', size);
  },
  notifyBlur() {
    ipcRenderer.send('launcher-blur');
  },
  onSetQuery(callback) {
    ipcRenderer.on('set-query', (_event, text) => callback(text));
  },
  onFocusQuery(callback) {
    ipcRenderer.on('focus-query', () => callback());
  },
  onMeasure(callback) {
    ipcRenderer.on('measure', () => callback());
  },
});
