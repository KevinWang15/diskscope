'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { validTarget } = require('./src/core/filesystem');
const { SessionManager } = require('./src/desktop/session-manager');

let mainWindow = null;
let sessionManager = null;
let screenshotPath = null;
let screenshotCaptured = false;

function readScreenshotArgument(argv) {
  const index = argv.indexOf('--screenshot');
  if (index >= 0) return argv[index + 1];
  const inline = argv.find((argument) => argument.startsWith('--screenshot='));
  return inline ? inline.slice('--screenshot='.length) : null;
}

const screenshotArgument = readScreenshotArgument(process.argv);
if (screenshotArgument) screenshotPath = path.resolve(screenshotArgument);

function send(window, channel, payload) {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send(channel, payload);
  }
}

async function chooseDirectory(current) {
  if (!mainWindow || sessionManager?.isRemote()) return null;
  const options = {
    title: 'Select a folder to analyze',
    buttonLabel: 'Analyze folder',
    properties: ['openDirectory']
  };
  if (current && typeof current === 'string') options.defaultPath = current;
  const result = await dialog.showOpenDialog(mainWindow, options);
  return result.canceled ? null : result.filePaths[0] || null;
}

function lowerScreenshotWindowOnWindows(window) {
  if (process.platform !== 'win32') return;
  try {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const setWindowPos = user32.func('bool SetWindowPos(void*, uintptr_t, int, int, int, int, uint32)');
    setWindowPos(window.getNativeWindowHandle(), 1n, 0, 0, 0, 0, 0x4013);
  } catch (error) {
    console.warn('Could not lower the screenshot window:', error.message);
  }
}

async function captureScreenshot() {
  if (screenshotCaptured || !mainWindow || mainWindow.isDestroyed()) return;
  screenshotCaptured = true;
  try {
    sessionManager?.stopAllScans(true);
    const image = await mainWindow.webContents.capturePage();
    if (image.isEmpty()) throw new Error('Electron returned an empty image.');
    const png = image.toPNG();
    if (png.length < 1000) throw new Error('The saved image would be blank or incomplete.');
    await fs.promises.mkdir(path.dirname(screenshotPath), { recursive: true });
    await fs.promises.writeFile(screenshotPath, png);
    console.log(`Screenshot saved to ${screenshotPath}`);
    app.exit(0);
  } catch (error) {
    console.error('Screenshot capture failed:', error);
    app.exit(1);
  }
}

function createWindow() {
  const screenshotMode = Boolean(screenshotPath);
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 920,
    minHeight: 600,
    show: false,
    title: 'DiskScope',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    backgroundColor: '#0d1015',
    autoHideMenuBar: true,
    focusable: !screenshotMode || process.platform !== 'win32',
    skipTaskbar: screenshotMode,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false
    }
  });
  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (!screenshotMode) mainWindow.show();
    else {
      mainWindow.showInactive();
      lowerScreenshotWindowOnWindows(mainWindow);
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    sessionManager?.stopAllScans(true);
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  sessionManager = new SessionManager({
    defaultDirectory: app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath(),
    version: app.getVersion(),
    screenshotMode: Boolean(screenshotPath),
    getMemoryUsage: () => app.getAppMetrics().reduce((sum, metric) => sum + (metric.memory.workingSetSize || 0), 0) * 1024
  });

  sessionManager.on('scan:batch', (payload) => send(mainWindow, 'scan:batch', payload));
  sessionManager.on('scan:state', (payload) => send(mainWindow, 'scan:state', payload));
  sessionManager.on('connection:state', (payload) => send(mainWindow, 'connection:state', payload));

  ipcMain.handle('dialog:choose-directory', (_event, current) => chooseDirectory(current));
  ipcMain.handle('fs:list-directory', (_event, directory) => sessionManager.listDirectory(directory));
  ipcMain.handle('scan:start', (_event, target, options) => sessionManager.startScan(target, options));
  ipcMain.handle('scan:cancel', (_event, jobId) => sessionManager.cancelScan(jobId));
  ipcMain.handle('scan:largest', (_event, jobId, extension) => sessionManager.getLargest(jobId, extension));
  ipcMain.handle('app:initial-state', () => sessionManager.getInitialState());
  ipcMain.handle('app:metrics', () => sessionManager.getMetrics());

  ipcMain.handle('remote:prepare', (_event, regenerate) => sessionManager.prepareRemoteConnect(Boolean(regenerate)));
  ipcMain.handle('remote:inspect-bundle', (_event, bundle) => sessionManager.inspectBundle(bundle));
  ipcMain.handle('remote:connect', (_event, bundle) => sessionManager.connectRemote(bundle));
  ipcMain.handle('remote:disconnect', () => sessionManager.disconnectRemote());

  ipcMain.handle('file:reveal', async (_event, target) => {
    if (sessionManager.isRemote()) throw new Error('Reveal in file manager is only available in Local mode.');
    shell.showItemInFolder(validTarget(target));
    return true;
  });
  ipcMain.handle('file:open', async (_event, target) => {
    if (sessionManager.isRemote()) throw new Error('Opening items is only available in Local mode.');
    return shell.openPath(validTarget(target));
  });
  ipcMain.handle('clipboard:write', (_event, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });
  ipcMain.handle('app:about', async () => {
    if (!mainWindow) return;
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'About DiskScope',
      message: `DiskScope ${app.getVersion()}`,
      detail: 'A fast, cross-platform disk space analyzer with optional TLS 1.3 mTLS client-server mode.\n\nBuilt with Electron, Treebox, and Lucide.',
      buttons: ['OK']
    });
  });

  if (process.argv.includes('--screenshot') && !process.argv[process.argv.indexOf('--screenshot') + 1]) {
    console.error('The --screenshot option requires an output PNG path.');
    app.exit(2);
    return;
  }
  createWindow();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  sessionManager?.dispose();
});

ipcMain.on('screenshot:ready', () => {
  if (screenshotPath) captureScreenshot();
});
