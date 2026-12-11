'use strict';

// Loads the SmartSpectra preload bridge (window.__smartspectraBridge) and adds
// the small config API this app needs. Nothing else crosses the boundary.

const { contextBridge, ipcRenderer } = require('electron');
require('@smartspectra/node-sdk/preload');

contextBridge.exposeInMainWorld('deskReset', {
  hasKey: () => ipcRenderer.invoke('config:get'),
  saveKey: (apiKey) => ipcRenderer.invoke('config:save', { apiKey }),
  getKey: () => ipcRenderer.invoke('config:key'),
  clearKey: () => ipcRenderer.invoke('config:clear'),
  demoMode: () => ipcRenderer.invoke('demo:mode'),
  startDemo: () => ipcRenderer.invoke('demo:start'),
  stopDemo: () => ipcRenderer.invoke('demo:stop'),
  onDemoReading: (cb) => ipcRenderer.on('demo:reading', (_e, reading) => cb(reading)),
  onDemoStatus: (cb) => ipcRenderer.on('demo:status', (_e, st) => cb(st)),
  onDemoError: (cb) => ipcRenderer.on('demo:error', (_e, msg) => cb(msg)),
});
