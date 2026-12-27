'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { validTarget } = require('./src/core/filesystem');
const { SessionManager } = require('./src/desktop/session-manager');

let mainWindow = null;
let sessionManager = null;
let screenshotPath = null;
let screenshotCaptured = false;

function readCliOption(argv, flag) {
  const index = argv.indexOf(flag);
  if (index >= 0) return argv[index + 1] || null;
  const prefix = `${flag}=`;
  const inline = argv.find((argument) => argument.startsWith(prefix));
  return inline ? inline.slice(prefix.length) : null;
}

const screenshotArgument = readCliOption(process.argv, '--screenshot');
if (screenshotArgument) screenshotPath = path.resolve(screenshotArgument);
const initialDirArgument = readCliOption(process.argv, '--dir');

function preferencesPath() {
  return path.join(app.getPath('userData'), 'preferences.json');
}

function readPreferences() {
  try {
    const raw = fs.readFileSync(preferencesPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writePreferences(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return readPreferences();
  const current = readPreferences();
  const merged = { ...current, ...patch };
  const target = preferencesPath();
  const temp = `${target}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(merged, null, 2), 'utf8');
    fs.renameSync(temp, target);
  } catch {
    try { fs.rmSync(temp, { force: true }); } catch {}
  }
  return merged;
}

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

function clampWindowBounds(saved) {
  const width = Number.isFinite(saved?.width) ? Math.max(920, Math.min(3840, Math.round(saved.width))) : 1440;
  const height = Number.isFinite(saved?.height) ? Math.max(600, Math.min(2400, Math.round(saved.height))) : 940;
  return { width, height, isMaximized: Boolean(saved?.isMaximized) };
}

function createWindow() {
  const screenshotMode = Boolean(screenshotPath);
  const initialBounds = screenshotMode ? { width: 1440, height: 940, isMaximized: false } : clampWindowBounds(readPreferences().windowBounds);
  let lastNormalBounds = { width: initialBounds.width, height: initialBounds.height };
  let boundsSaveTimer = null;

  const persistWindowBounds = () => {
    if (screenshotMode || !mainWindow || mainWindow.isDestroyed()) return;
    const isMaximized = mainWindow.isMaximized();
    if (!isMaximized && !mainWindow.isMinimized()) {
      const current = mainWindow.getBounds();
      if (current.width >= 920 && current.height >= 600) {
        lastNormalBounds = { width: current.width, height: current.height };
      }
    }
    writePreferences({
      windowBounds: {
        width: lastNormalBounds.width,
        height: lastNormalBounds.height,
        isMaximized
      }
    });
  };
  const scheduleBoundsSave = (delay = 400) => {
    if (screenshotMode) return;
    clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(() => {
      boundsSaveTimer = null;
      persistWindowBounds();
    }, delay);
  };

  mainWindow = new BrowserWindow({
    width: initialBounds.width,
    height: initialBounds.height,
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
    if (!screenshotMode) {
      if (initialBounds.isMaximized) mainWindow.maximize();
      mainWindow.show();
    } else {
      mainWindow.showInactive();
    }
  });
  mainWindow.on('resize', () => scheduleBoundsSave(400));
  mainWindow.on('maximize', () => scheduleBoundsSave(150));
  mainWindow.on('unmaximize', () => scheduleBoundsSave(150));
  mainWindow.on('close', () => {
    clearTimeout(boundsSaveTimer);
    boundsSaveTimer = null;
    persistWindowBounds();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) event.preventDefault();
  });
  mainWindow.on('closed', () => {
    clearTimeout(boundsSaveTimer);
    boundsSaveTimer = null;
    sessionManager?.stopAllScans(true);
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  const defaultDirectory = initialDirArgument
    ? path.resolve(initialDirArgument)
    : (app.isPackaged ? os.homedir() : app.getAppPath());
  sessionManager = new SessionManager({
    defaultDirectory,
    version: app.getVersion(),
    screenshotMode: Boolean(screenshotPath),
    getMemoryUsage: () => app.getAppMetrics().reduce((sum, metric) => sum + (metric.memory.workingSetSize || 0), 0) * 1024
  });

  sessionManager.on('scan:batch', (payload) => send(mainWindow, 'scan:batch', payload));
  sessionManager.on('scan:state', (payload) => send(mainWindow, 'scan:state', payload));
  sessionManager.on('connection:state', (payload) => send(mainWindow, 'connection:state', payload));

  ipcMain.handle('dialog:choose-directory', (_event, current) => chooseDirectory(current));
  ipcMain.handle('dialog:request-folder-access', async (_event, targetPath) => {
    if (!mainWindow || sessionManager?.isRemote()) return { canceled: true, selectedPath: null };
    let defaultPath;
    try { defaultPath = validTarget(targetPath); } catch { defaultPath = undefined; }
    const properties = ['openDirectory'];
    if (process.platform === 'darwin') properties.push('treatPackageAsDirectory');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Grant Folder Access',
      buttonLabel: 'Grant Access & Retry',
      defaultPath,
      properties
    });
    return {
      canceled: Boolean(result.canceled),
      selectedPath: result.canceled ? null : (result.filePaths[0] || null)
    };
  });
  ipcMain.handle('system:open-privacy-settings', async (_event, pane = 'full-disk') => {
    if (process.platform !== 'darwin') {
      return { ok: false, reason: 'Privacy & Security deep links are only available on macOS.' };
    }
    const urls = {
      'full-disk': 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
      photos: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Photos',
      files: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
      privacy: 'x-apple.systempreferences:com.apple.preference.security?Privacy'
    };
    const url = urls[pane] || urls['full-disk'];
    try {
      await shell.openExternal(url);
      return { ok: true, url };
    } catch (error) {
      return { ok: false, reason: error.message || String(error) };
    }
  });
  ipcMain.handle('fs:list-directory', (_event, directory) => sessionManager.listDirectory(directory));
  ipcMain.handle('fs:list-files', (_event, directory) => sessionManager.listDirectoryFiles(directory));
  ipcMain.handle('file:delete', (_event, paths) => sessionManager.deletePaths(paths));
  ipcMain.handle('scan:start', (_event, target, options) => sessionManager.startScan(target, options));
  ipcMain.handle('scan:cancel', (_event, jobId) => sessionManager.cancelScan(jobId));
  ipcMain.handle('scan:largest', (_event, jobId, extension) => sessionManager.getLargest(jobId, extension));
  ipcMain.handle('scan:subtree', (_event, target, options) => sessionManager.scanSubtree(target, options));
  ipcMain.handle('app:initial-state', () => sessionManager.getInitialState());
  ipcMain.handle('app:metrics', () => sessionManager.getMetrics());
  ipcMain.handle('prefs:load', () => readPreferences());
  ipcMain.handle('prefs:save', (_event, patch) => writePreferences(patch));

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
