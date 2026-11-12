'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');

const appDirectory = path.join(__dirname, '..');
const packagedExecutable = process.env.DISKSCOPE_TEST_EXE;
const electron = packagedExecutable || path.join(appDirectory, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const port = 9337;
const profile = path.join(__dirname, '.ui-profile');
const args = packagedExecutable ? [] : ['.'];
args.push(`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run');
const child = spawn(electron, args, { cwd: appDirectory, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', (data) => { output += data; });
child.stderr.on('data', (data) => { output += data; });

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function getPage() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      const page = targets.find((target) => target.type === 'page' && target.url.endsWith('renderer/index.html'));
      if (page) return page;
    } catch { /* Chromium needs a short startup interval. */ }
    await delay(150);
  }
  throw new Error('The Electron debugging page did not appear.');
}

async function run() {
  await delay(1500);
  const page = await getPage();
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 1;
  const consoleMessages = [];
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.consoleAPICalled') {
      consoleMessages.push(message.params.args.map(argument => argument.value ?? argument.description ?? '').join(' '));
    }
    if (!message.id || !pending.has(message.id)) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(new Error(JSON.stringify(message.error)));
    else request.resolve(message.result);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await call('Runtime.enable');
  const expression = `(async () => {
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    for (let attempt = 0; attempt < 300 && document.querySelector('#status-text')?.textContent !== 'Ready'; attempt += 1) await delay(100);
    assert(document.querySelector('#status-text')?.textContent === 'Ready', 'The real scan did not complete');
    const directoryRows = document.querySelectorAll('.directory-row').length;
    const extensionRows = document.querySelectorAll('.extension-row').length;
    assert(directoryRows > 1, 'The directory tree is empty');
    assert(extensionRows > 0, 'The extension list is empty');
    assert(document.querySelector('#treebox-engine')?.textContent === 'Treebox', 'The Treebox integration label is missing');
    assert(typeof window.treebox === 'function', 'The local Treebox component is not loaded');
    assert(document.querySelector('#treemap canvas'), 'Treebox did not create a canvas');

    const rootBreadcrumb = document.querySelector('#breadcrumb').textContent;
    const secondDirectory = document.querySelectorAll('.directory-row')[1];
    const childName = secondDirectory.querySelector('.name-label').textContent;
    secondDirectory.click();
    await delay(750);
    assert(document.querySelector('#breadcrumb').textContent.includes(childName), 'Directory selection did not zoom the treemap');
    const canvas = document.querySelector('#treemap canvas');
    canvas.focus();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await delay(750);
    assert(document.querySelector('#breadcrumb').textContent === rootBreadcrumb, 'Treemap Escape did not return to the root');

    const gradientColors = [];
    const createLinearGradient = CanvasRenderingContext2D.prototype.createLinearGradient;
    CanvasRenderingContext2D.prototype.createLinearGradient = function (...args) {
      const gradient = createLinearGradient.apply(this, args);
      const addColorStop = gradient.addColorStop.bind(gradient);
      gradient.addColorStop = (offset, color) => {
        gradientColors.push(color);
        addColorStop(offset, color);
      };
      return gradient;
    };
    try {
      document.querySelector('#refresh-button').click();
      for (let attempt = 0; attempt < 300 && !document.querySelector('#refresh-button').disabled; attempt += 1) await delay(100);
      assert(document.querySelector('#refresh-button').disabled, 'The rescan did not start');
      for (let attempt = 0; attempt < 300 && document.querySelector('#refresh-button').disabled; attempt += 1) await delay(100);
      assert(document.querySelector('#status-text')?.textContent === 'Ready', 'The diagnostic rescan did not complete');
      for (let attempt = 0; attempt < 300 && (!document.querySelector('#treemap canvas') || !document.querySelector('.extension-row')); attempt += 1) await delay(100);
      assert(document.querySelector('#treemap canvas'), 'The treemap did not finish rebuilding after the rescan');

      document.querySelector('.extension-row').click();
      assert(document.querySelector('.extension-row.selected'), 'Extension selection did not become active');
      assert(!document.querySelector('#clear-selection').disabled, 'Clear highlight was not enabled');
      await delay(100);
      assert(gradientColors.some(color => color.endsWith(', 1)')), 'The selected tile did not receive an opaque highlight');

      const currentCanvas = document.querySelector('#treemap canvas');
      currentCanvas.blur();
      currentCanvas.dispatchEvent(new PointerEvent('pointerleave', { pointerId: 1, pointerType: 'mouse' }));
      gradientColors.length = 0;
      document.querySelector('#clear-selection').click();
      assert(!document.querySelector('.extension-row.selected'), 'Clear highlight left a selection active');
      await delay(250);
      const restingColors = gradientColors.filter(color => color.startsWith('rgba('));
      assert(restingColors.length > 0, 'The treemap did not repaint its resting colors');
      assert(restingColors.every(color => color.endsWith(', 0.82)')), 'Resting tiles must have subtly translucent fills: ' + JSON.stringify([...new Set(restingColors)].slice(0, 12)));
    } finally {
      CanvasRenderingContext2D.prototype.createLinearGradient = createLinearGradient;
    }

    document.querySelector('#largest-files-tab').click();
    const largestRows = document.querySelectorAll('.largest-row').length;
    assert(largestRows > 0, 'The largest-files view is empty');
    document.querySelector('#all-files-tab').click();

    document.querySelector('#treemap-settings-button').click();
    assert(!document.querySelector('#treemap-options').classList.contains('hidden'), 'Treemap options did not open');
    document.querySelector('#show-labels').click();
    document.querySelector('#show-labels').click();
    document.querySelector('#treemap-settings-button').click();

    document.querySelector('#refresh-button').click();
    for (let attempt = 0; attempt < 300 && document.querySelector('#stop-button').disabled; attempt += 1) await delay(50);
    assert(!document.querySelector('#stop-button').disabled, 'The replacement scan did not start');
    document.querySelector('#stop-button').click();
    for (let attempt = 0; attempt < 300 && document.querySelector('#status-text')?.textContent !== 'Stopped'; attempt += 1) await delay(50);
    assert(document.querySelector('#status-text')?.textContent === 'Stopped', 'Cancellation did not stop the replacement scan');
    return { scan: 'complete', directoryRows, extensionRows, largestRows, zoom: 'passed', escape: 'passed', highlight: 'passed', options: 'passed', cancellation: 'passed' };
  })()`;
  const evaluation = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  socket.send(JSON.stringify({ id: nextId++, method: 'Browser.close', params: {} }));
  await delay(400);
  socket.close();
  if (evaluation.exceptionDetails) {
    if (consoleMessages.length) console.error('Browser console:\n' + consoleMessages.join('\n'));
    throw new Error(evaluation.exceptionDetails.exception?.description || evaluation.exceptionDetails.text);
  }
  return evaluation.result.value;
}

(async () => {
  try {
    const result = await run();
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = 0;
  } catch (error) {
    console.error(error.stack || error);
    console.error(output.slice(-4000));
    process.exitCode = 1;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      } else {
        child.kill();
      }
    }
    await delay(300);
    await fs.promises.rm(profile, { recursive: true, force: true });
  }
})();
