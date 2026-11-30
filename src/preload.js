'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  sendQuery(text) {
    ipcRenderer.send('query-changed', text);
  },
  setParts(parts) {
    ipcRenderer.send('parts-changed', parts);
  },
  setTag(tag) {
    ipcRenderer.send('tag-changed', tag);
  },
  setPickerOpen(open) {
    ipcRenderer.send('tag-picker-state', open);
  },
  listProjects() {
    return ipcRenderer.invoke('list-projects');
  },
  reportSize(size) {
    ipcRenderer.send('launcher-size', size);
  },
  notifyBlur() {
    ipcRenderer.send('launcher-blur');
  },
  /** The Google Photos broker: status, sessions, picked items, their bytes. */
  photos(request) {
    return ipcRenderer.invoke('photos-call', request);
  },
  /** Show a URL in the user's browser (Google's sign-in and picker pages). */
  openExternal(url) {
    return ipcRenderer.invoke('open-external', url);
  },
  onSetQuery(callback) {
    ipcRenderer.on('set-query', (_event, text) => callback(text));
  },
  onSetTag(callback) {
    ipcRenderer.on('set-tag', (_event, tag) => callback(tag));
  },
  onClosePicker(callback) {
    ipcRenderer.on('picker-close', () => callback());
  },
  onFocusQuery(callback) {
    ipcRenderer.on('focus-query', () => callback());
  },
  onMeasure(callback) {
    ipcRenderer.on('measure', () => callback());
  },
});
