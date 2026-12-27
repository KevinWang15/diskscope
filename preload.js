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
  loadPreferences: () => ipcRenderer.invoke('prefs:load'),
  savePreferences: (patch) => ipcRenderer.invoke('prefs:save', patch),
  chooseDirectory: (current) => ipcRenderer.invoke('dialog:choose-directory', current),
  requestFolderAccess: (targetPath) => ipcRenderer.invoke('dialog:request-folder-access', targetPath),
  openPrivacySettings: (pane) => ipcRenderer.invoke('system:open-privacy-settings', pane),
  listDirectory: (directory) => ipcRenderer.invoke('fs:list-directory', directory),
  listDirectoryFiles: (directory) => ipcRenderer.invoke('fs:list-files', directory),
  startScan: (directory, options) => ipcRenderer.invoke('scan:start', directory, options),
  cancelScan: (jobId) => ipcRenderer.invoke('scan:cancel', jobId),
  getLargest: (jobId, extension) => ipcRenderer.invoke('scan:largest', jobId, extension),
  scanSubtree: (directory, options) => ipcRenderer.invoke('scan:subtree', directory, options),
  prepareRemoteConnect: (regenerate = false) => ipcRenderer.invoke('remote:prepare', regenerate),
  inspectBundle: (bundle) => ipcRenderer.invoke('remote:inspect-bundle', bundle),
  connectRemote: (bundle) => ipcRenderer.invoke('remote:connect', bundle),
  disconnectRemote: () => ipcRenderer.invoke('remote:disconnect'),
  reveal: (target) => ipcRenderer.invoke('file:reveal', target),
  open: (target) => ipcRenderer.invoke('file:open', target),
  deletePaths: (paths) => ipcRenderer.invoke('file:delete', paths),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  showAbout: () => ipcRenderer.invoke('app:about'),
  notifyScreenshotReady: () => ipcRenderer.send('screenshot:ready'),
  onScanBatch: (callback) => subscribe('scan:batch', callback),
  onScanState: (callback) => subscribe('scan:state', callback),
  onConnectionState: (callback) => subscribe('connection:state', callback)
});
