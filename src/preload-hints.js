'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hints', {
  reportSize(size) {
    ipcRenderer.send('hints-size', size);
  },
  onSetHints(callback) {
    ipcRenderer.on('set-hints', (_event, entries) => callback(entries));
  },
});
