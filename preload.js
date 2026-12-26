'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('diskScope', {
  getInitialState: () => ipcRenderer.invoke('app:initial-state'),
  getMetrics: () => ipcRenderer.invoke('app:metrics'),
  chooseDirectory: (current) => ipcRenderer.invoke('dialog:choose-directory', current),
  startScan: (directory, options) => ipcRenderer.invoke('scan:start', directory, options),
  cancelScan: (jobId) => ipcRenderer.invoke('scan:cancel', jobId),
  getLargest: (jobId, extension) => ipcRenderer.invoke('scan:largest', jobId, extension),
  reveal: (target) => ipcRenderer.invoke('file:reveal', target),
  open: (target) => ipcRenderer.invoke('file:open', target),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  showAbout: () => ipcRenderer.invoke('app:about'),
  notifyScreenshotReady: () => ipcRenderer.send('screenshot:ready'),
  onScanBatch: (callback) => subscribe('scan:batch', callback),
  onScanState: (callback) => subscribe('scan:state', callback),
  onCommand: (callback) => subscribe('app:command', callback)
});
