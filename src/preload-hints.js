'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hints', {
  reportSize(size) {
    ipcRenderer.send('hints-size', size);
  },
  onSetText(callback) {
    ipcRenderer.on('set-text', (_event, text) => callback(text));
  },
});
