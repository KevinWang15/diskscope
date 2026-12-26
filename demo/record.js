#!/usr/bin/env node
'use strict';

/**
 * Reproducible README demo GIF recorder for DiskScope.
 * Drives the real Electron desktop app via Chromium DevTools Protocol (CDP)
 * against isolated curated fixtures under demo/out/, captures crisp frames,
 * and invokes demo/compose.py to render polished GIFs under docs/demo/.
 *
 * Usage:
 *   ./demo/record.sh [scene ...]
 *   xvfb-run -a -s "-screen 0 1600x1050x24" node demo/record.js [scene ...]
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const scenes = require('./scenes');

const ROOT = path.resolve(__dirname, '..');
const WORK = path.join(ROOT, 'demo', 'out');
const OUT = path.join(ROOT, 'docs', 'demo');
const VIEWPORT_W = 1240;
const VIEWPORT_H = 780;
const BASE_PORT = 9440;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function ease(t) {
  return 0.5 - Math.cos(Math.PI * t) / 2;
}

class DemoApp {
  constructor({ initialDir, port, profileDir }) {
    this.initialDir = initialDir;
    this.port = port;
    this.profileDir = profileDir;
    this.child = null;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.logs = '';
  }

  async launch() {
    fs.rmSync(this.profileDir, { recursive: true, force: true });
    fs.mkdirSync(this.profileDir, { recursive: true });

    const electron = path.join(
      ROOT,
      'node_modules',
      'electron',
      'dist',
      process.platform === 'win32' ? 'electron.exe' : 'electron'
    );
    const args = ['.', `--dir=${this.initialDir}`];
    if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
      args.push('--no-sandbox', '--disable-gpu-sandbox');
    }
    args.push(
      `--remote-debugging-port=${this.port}`,
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run'
    );

    this.child = spawn(electron, args, {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.child.stdout.on('data', (chunk) => { this.logs += chunk.toString('utf8'); });
    this.child.stderr.on('data', (chunk) => { this.logs += chunk.toString('utf8'); });

    const page = await this._waitForPage();
    this.socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !this.pending.has(msg.id)) return;
      const req = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) req.reject(new Error(JSON.stringify(msg.error)));
      else req.resolve(msg.result);
    });

    await this.cdp('Page.enable');
    await this.cdp('Runtime.enable');
    try {
      const { windowId } = await this.cdp('Browser.getWindowForTarget', { targetId: page.id });
      await this.cdp('Browser.setWindowBounds', {
        windowId,
        bounds: { width: VIEWPORT_W, height: VIEWPORT_H, windowState: 'normal' }
      });
    } catch { /* Fallback to Emulation override below. */ }
    await this.cdp('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT_W,
      height: VIEWPORT_H,
      deviceScaleFactor: 1,
      mobile: false
    });
    // Wait for window resize + initial render
    await delay(250);
  }

  async _waitForPage() {
    for (let i = 0; i < 120; i += 1) {
      try {
        const targets = await fetch(`http://127.0.0.1:${this.port}/json/list`).then((r) => r.json());
        const page = targets.find((t) => t.type === 'page' && t.url.endsWith('renderer/index.html'));
        if (page) return page;
      } catch {}
      await delay(120);
    }
    throw new Error(`Electron CDP page did not appear.\n${this.logs}`);
  }

  cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.cdp('Runtime.evaluate', {
      expression: `(() => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }

  async waitFor(predicateExpr, timeoutMs = 15000, pollMs = 60) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await this.eval(`return Boolean(${predicateExpr});`);
      if (value) return true;
      await delay(pollMs);
    }
    throw new Error(`Timed out waiting for condition: ${predicateExpr}`);
  }

  async close() {
    try {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ id: this.nextId++, method: 'Browser.close', params: {} }));
        await delay(250);
        this.socket.close();
      }
    } catch {}
    if (this.child && this.child.exitCode === null) {
      this.child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { this.child.kill('SIGKILL'); } catch {}
          resolve();
        }, 3000);
        this.child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  }
}

class Recorder {
  constructor(app, name, options = {}) {
    this.app = app;
    this.name = name;
    this.windowTitle = options.windowTitle || 'DiskScope';
    this.dir = path.join(WORK, 'frames', name);
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    this.frames = [];
    this.pos = [VIEWPORT_W * 0.72, VIEWPORT_H * 0.68];
    this.showCursor = false;
    this.currentCaption = null;
    this.settleMs = options.settleMs ?? 45;
  }

  caption(text) {
    this.currentCaption = text;
  }

  async waitForReady() {
    await this.app.waitFor(
      "document.querySelector('#status-text')?.textContent === 'Ready' && document.querySelector('#treemap canvas') && document.querySelectorAll('.directory-row').length > 1"
    );
    await delay(220);
  }

  async rect(selector) {
    const r = await this.app.eval(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, w: b.width, h: b.height, cx: b.left + b.width / 2, cy: b.top + b.height / 2 };
    `);
    if (!r) throw new Error(`Element not found for selector: ${selector}`);
    return r;
  }

  async rowCenterByName(name, { fileOnly = false, dirOnly = false, offsetX = 110 } = {}) {
    const r = await this.app.eval(`
      const rows = [...document.querySelectorAll('.directory-row')];
      const match = rows.find((row) => {
        if (${Boolean(fileOnly)} && !row.classList.contains('file-row')) return false;
        if (${Boolean(dirOnly)} && row.classList.contains('file-row')) return false;
        return row.querySelector('.name-label')?.textContent.trim() === ${JSON.stringify(name)};
      });
      if (!match) return null;
      const b = match.getBoundingClientRect();
      return { x: b.left + Math.min(${offsetX}, b.width * 0.45), y: b.top + b.height / 2, rect: { left: b.left, top: b.top, width: b.width, height: b.height } };
    `);
    if (!r) throw new Error(`Directory/file row not found: ${name}`);
    return [r.x, r.y];
  }

  async rowToggleByName(name) {
    const r = await this.app.eval(`
      const rows = [...document.querySelectorAll('.directory-row')];
      const match = rows.find((row) => !row.classList.contains('file-row') && row.querySelector('.name-label')?.textContent.trim() === ${JSON.stringify(name)});
      const toggle = match?.querySelector('[data-toggle]');
      if (!toggle) return null;
      const b = toggle.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    `);
    if (!r) throw new Error(`Toggle button not found for folder: ${name}`);
    return [r.x, r.y];
  }

  async extRowCenter(extension) {
    const r = await this.app.eval(`
      const row = document.querySelector('.extension-row[data-extension=' + JSON.stringify(${JSON.stringify(extension)}) + ']');
      if (!row) return null;
      const b = row.getBoundingClientRect();
      return { x: b.left + Math.min(95, b.width * 0.45), y: b.top + b.height / 2 };
    `);
    if (!r) throw new Error(`Extension row not found: ${extension}`);
    return [r.x, r.y];
  }

  async menuItemCenter(labelSubstring) {
    const r = await this.app.eval(`
      const btns = [...document.querySelectorAll('#context-menu button')];
      const match = btns.find((b) => b.textContent.toLowerCase().includes(${JSON.stringify(labelSubstring.toLowerCase())}));
      if (!match) return null;
      const b = match.getBoundingClientRect();
      return { x: b.left + Math.min(110, b.width / 2), y: b.top + b.height / 2 };
    `);
    if (!r) throw new Error(`Context menu item not found: ${labelSubstring}`);
    return [r.x, r.y];
  }

  async frame(ms, { ripple = null } = {}) {
    if (this.settleMs > 0) await delay(this.settleMs);
    const { data } = await this.app.cdp('Page.captureScreenshot', { format: 'png' });
    const filePath = path.join(this.dir, `${String(this.frames.length).padStart(4, '0')}.png`);
    fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
    this.frames.push({
      path: filePath,
      ms,
      showCursor: this.showCursor,
      cursor: [this.pos[0], this.pos[1]],
      ripple,
      caption: this.currentCaption
    });
  }

  async pause(ms) {
    await this.frame(ms);
  }

  async move(pt) {
    this.pos = [pt[0], pt[1]];
    await this.app.cdp('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(pt[0]),
      y: Math.round(pt[1]),
      pointerType: 'mouse'
    });
  }

  async goto(pt, ms = 420) {
    this.showCursor = true;
    const [sx, sy] = this.pos;
    const [ex, ey] = pt;
    const steps = Math.max(3, Math.round(ms / 50));
    const stepMs = Math.round(ms / steps);
    for (let i = 1; i <= steps; i += 1) {
      const t = ease(i / steps);
      await this.move([sx + (ex - sx) * t, sy + (ey - sy) * t]);
      await this.frame(stepMs);
    }
  }

  async click(pt = null, { moveMs = 360, modifiers = 0, afterMs = 240 } = {}) {
    this.showCursor = true;
    if (pt) await this.goto(pt, moveMs);
    const [x, y] = this.pos;
    await this.app.cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: Math.round(x),
      y: Math.round(y),
      button: 'left',
      buttons: 1,
      clickCount: 1,
      modifiers
    });
    await this.frame(90, { ripple: 'left' });
    await this.app.cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: Math.round(x),
      y: Math.round(y),
      button: 'left',
      buttons: 0,
      clickCount: 1,
      modifiers
    });
    await delay(80);
    await this.frame(afterMs);
  }

  async ctrlClick(pt, opts = {}) {
    // CDP bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8
    await this.click(pt, { ...opts, modifiers: 2 });
  }

  async rightClick(pt = null, { moveMs = 360, afterMs = 300 } = {}) {
    this.showCursor = true;
    if (pt) await this.goto(pt, moveMs);
    const [x, y] = this.pos;
    await this.app.cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: Math.round(x),
      y: Math.round(y),
      button: 'right',
      buttons: 2,
      clickCount: 1
    });
    await this.frame(90, { ripple: 'right' });
    await this.app.cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: Math.round(x),
      y: Math.round(y),
      button: 'right',
      buttons: 0,
      clickCount: 1
    });
    await delay(100);
    await this.frame(afterMs);
  }

  async key(keyName, { code = keyName, keyCode = 0, modifiers = 0, afterMs = 280 } = {}) {
    await this.app.cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: keyName,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers
    });
    await this.app.cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: keyName,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
      modifiers
    });
    await delay(80);
    await this.frame(afterMs);
  }

  async typeText(text, perCharMs = 85) {
    for (const ch of text) {
      await this.app.cdp('Input.insertText', { text: ch });
      await this.frame(perCharMs);
    }
  }

  async save(composeOptions = {}) {
    const manifestPath = path.join(this.dir, 'manifest.json');
    const outputGif = path.join(OUT, `${this.name}.gif`);
    const manifest = {
      name: this.name,
      windowTitle: this.windowTitle,
      outputGif,
      width: composeOptions.width || 900,
      padX: composeOptions.padX ?? 30,
      padTop: composeOptions.padTop ?? 24,
      padBottom: composeOptions.padBottom ?? 68,
      titlebarH: composeOptions.titlebarH ?? 28,
      radius: composeOptions.radius ?? 12,
      frames: this.frames
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    execFileSync('python3', [path.join(__dirname, 'compose.py'), manifestPath], { stdio: 'inherit' });
  }
}

async function runScene(name, index) {
  const fn = scenes.ALL[name];
  if (!fn) {
    throw new Error(`Unknown demo scene "${name}". Available: ${Object.keys(scenes.ALL).join(', ')}`);
  }
  console.log(`\n▶ Recording scene: ${name}`);
  const port = BASE_PORT + index;
  const profileDir = path.join(WORK, 'profiles', name);
  await fn({
    rootDir: ROOT,
    workDir: WORK,
    port,
    profileDir,
    delay,
    DemoApp,
    Recorder
  });
}

async function main() {
  fs.mkdirSync(WORK, { recursive: true });
  fs.mkdirSync(OUT, { recursive: true });
  const requested = process.argv.slice(2);
  const targetScenes = requested.length ? requested : Object.keys(scenes.ALL);
  for (let i = 0; i < targetScenes.length; i += 1) {
    await runScene(targetScenes[i], i);
  }
  console.log(`\n✓ Recorded ${targetScenes.length} demo GIF${targetScenes.length === 1 ? '' : 's'} into docs/demo/`);
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
