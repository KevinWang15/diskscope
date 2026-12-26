'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const { NodeFileSystem } = require('./filesystem');

const filesystem = new NodeFileSystem();
const scans = new Map();
let nextJobId = 1;
let mainWindow = null;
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

function validTarget(target) {
  if (typeof target !== 'string' || !target.trim() || target.includes('\0') || target.length > 32767) {
    throw new Error('A valid filesystem path is required.');
  }
  return path.resolve(target);
}

function send(window, channel, payload) {
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    window.webContents.send(channel, payload);
  }
}

async function chooseDirectory(current) {
  if (!mainWindow) return null;
  const options = {
    title: 'Select a folder to analyze',
    buttonLabel: 'Analyze folder',
    properties: ['openDirectory']
  };
  if (current && typeof current === 'string') options.defaultPath = current;
  const result = await dialog.showOpenDialog(mainWindow, options);
  return result.canceled ? null : result.filePaths[0] || null;
}

function stopWorker(jobId, terminate = false) {
  const scan = scans.get(jobId);
  if (!scan) return;
  scan.cancelled = true;
  for (const request of scan.pendingLargest.values()) {
    clearTimeout(request.timer);
    request.resolve([]);
  }
  scan.pendingLargest.clear();
  scan.worker.postMessage({ type: 'cancel', jobId });
  if (terminate) scan.worker.terminate();
  else {
    const timer = setTimeout(() => scan.worker.terminate(), 500);
    timer.unref();
  }
  scans.delete(jobId);
}

function getLargestFiles(jobId, extension) {
  const scan = scans.get(jobId);
  if (!scan || !scan.complete || typeof extension !== 'string') return Promise.resolve([]);
  const requestId = scan.nextLargestRequestId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      scan.pendingLargest.delete(requestId);
      reject(new Error('The largest-files request timed out.'));
    }, 10000);
    timer.unref();
    scan.pendingLargest.set(requestId, { resolve, reject, timer });
    scan.worker.postMessage({ type: 'largest', jobId, requestId, extension });
  });
}

async function startScan(event, target, options = {}) {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window) throw new Error('The requesting window no longer exists.');
  let directory = validTarget(target);
  const stat = await filesystem.stat(directory);
  if (!stat.isDirectory()) throw new Error('Select a directory, not an individual file.');
  directory = await filesystem.realpath(directory);

  for (const jobId of scans.keys()) stopWorker(jobId, true);
  const jobId = nextJobId++;
  const worker = new Worker(path.join(__dirname, 'scanner-worker.js'), {
    workerData: {
      jobId,
      rootPath: directory,
      directoryConcurrency: Math.max(1, Math.min(32, options.directoryConcurrency || 16)),
      statConcurrency: Math.max(4, Math.min(128, options.statConcurrency || 64)),
      largestLimit: 100
    }
  });
  const scan = { worker, window, directory, cancelled: false, complete: false, pendingLargest: new Map(), nextLargestRequestId: 1 };
  scans.set(jobId, scan);

  worker.on('message', (message) => {
    if (message.jobId !== jobId || !scans.has(jobId)) return;
    if (message.type === 'largest') {
      const request = scan.pendingLargest.get(message.requestId);
      if (!request) return;
      clearTimeout(request.timer);
      scan.pendingLargest.delete(message.requestId);
      request.resolve(message.largest);
    } else if (message.type === 'batch') send(window, 'scan:batch', message);
    else if (message.type === 'complete') {
      scan.complete = true;
      send(window, 'scan:state', { jobId, status: 'complete', directory, largest: message.largest });
    } else if (message.type === 'cancelled') {
      send(window, 'scan:state', { jobId, status: 'cancelled', directory });
      stopWorker(jobId, true);
    } else if (message.type === 'fatal') {
      send(window, 'scan:state', { jobId, status: 'error', directory, error: message.error });
      stopWorker(jobId, true);
    }
  });
  worker.on('error', (error) => {
    if (!scans.has(jobId)) return;
    send(window, 'scan:state', { jobId, status: 'error', directory, error: error.message });
    scans.delete(jobId);
  });
  worker.on('exit', (code) => {
    if (scans.has(jobId) && code !== 0) {
      send(window, 'scan:state', { jobId, status: 'error', directory, error: `The scan worker stopped with code ${code}.` });
      scans.delete(jobId);
    }
  });
  return { jobId, directory };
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
    for (const jobId of scans.keys()) stopWorker(jobId, true);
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
    for (const jobId of scans.keys()) stopWorker(jobId, true);
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  ipcMain.handle('dialog:choose-directory', (_event, current) => chooseDirectory(current));
  ipcMain.handle('scan:start', startScan);
  ipcMain.handle('scan:cancel', (_event, jobId) => {
    stopWorker(jobId);
    return true;
  });
  ipcMain.handle('scan:largest', (_event, jobId, extension) => getLargestFiles(jobId, extension));
  ipcMain.handle('file:reveal', async (_event, target) => {
    shell.showItemInFolder(validTarget(target));
    return true;
  });
  ipcMain.handle('file:open', async (_event, target) => shell.openPath(validTarget(target)));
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
      detail: 'A fast, cross-platform disk space analyzer.\n\nBuilt with Electron, Treebox, and Lucide.\nNo scan data leaves this computer.',
      buttons: ['OK']
    });
  });
  ipcMain.handle('app:initial-state', async () => ({
    directory: app.isPackaged ? path.dirname(app.getPath('exe')) : app.getAppPath(),
    home: filesystem.home(),
    roots: await filesystem.roots(),
    platform: process.platform,
    cpus: Math.min(32, os.cpus().length),
    version: app.getVersion(),
    screenshotMode: Boolean(screenshotPath)
  }));
  ipcMain.handle('app:metrics', () => ({
    memory: app.getAppMetrics().reduce((sum, metric) => sum + (metric.memory.workingSetSize || 0), 0) * 1024
  }));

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
  for (const jobId of scans.keys()) stopWorker(jobId, true);
});

ipcMain.on('screenshot:ready', () => {
  if (screenshotPath) captureScreenshot();
});
