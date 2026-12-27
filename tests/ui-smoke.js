'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const { RemoteAgentServer } = require('../src/remote/server');

const appDirectory = path.join(__dirname, '..');
const packagedExecutable = process.env.DISKSCOPE_TEST_EXE;
const electron = packagedExecutable || path.join(appDirectory, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
const port = 9337;
const profile = path.join(__dirname, '.ui-profile');
const replacementDirectory = process.env.DISKSCOPE_TEST_REPLACEMENT_DIR
  || (fs.existsSync('/Users/ke') ? '/Users/ke' : path.resolve(appDirectory, '..'));
const args = packagedExecutable ? [] : ['.'];
if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
  args.push('--no-sandbox', '--disable-gpu-sandbox');
}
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

async function makeDeleteFixture() {
  const dir = await fs.promises.mkdtemp(path.join(__dirname, '.ui-delete-fixture-'));
  await fs.promises.mkdir(path.join(dir, 'folderA'), { recursive: true });
  await fs.promises.mkdir(path.join(dir, 'folderB'), { recursive: true });
  await fs.promises.writeFile(path.join(dir, 'folderA', 'a1.txt'), Buffer.alloc(1000, 1));
  await fs.promises.writeFile(path.join(dir, 'folderB', 'b1.log'), Buffer.alloc(2000, 2));
  await fs.promises.writeFile(path.join(dir, 'root1.txt'), Buffer.alloc(500, 3));
  await fs.promises.writeFile(path.join(dir, 'root2.txt'), Buffer.alloc(600, 4));
  await fs.promises.writeFile(path.join(dir, 'staged-keep.txt'), Buffer.alloc(700, 5));
  await fs.promises.writeFile(path.join(dir, 'staged-remove.txt'), Buffer.alloc(900, 6));
  return dir;
}

async function run() {
  const deleteFixture = await makeDeleteFixture();
  try {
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
    for (let attempt = 0; attempt < 300 && (document.querySelector('#status-text')?.textContent !== 'Ready' || document.querySelectorAll('.directory-row').length <= 1); attempt += 1) await delay(100);
    assert(document.querySelector('#status-text')?.textContent === 'Ready', 'The real scan did not complete');
    const directoryRows = document.querySelectorAll('.directory-row').length;
    const extensionRows = document.querySelectorAll('.extension-row').length;
    assert(directoryRows > 1, 'The directory tree is empty');
    assert(extensionRows > 0, 'The extension list is empty');
    assert(!document.querySelector('.treemap-title') && !document.querySelector('#treebox-engine'), 'Unnecessary treemap labels are still present');
    const directoryScroll = document.querySelector('#directory-scroll');
    directoryScroll.focus();
    assert(getComputedStyle(directoryScroll).outlineStyle === 'none', 'Directory focus outline covers the panel border');
    assert(typeof window.treebox === 'function', 'The local Treebox component is not loaded');
    assert(document.querySelector('#treemap canvas'), 'Treebox did not create a canvas');

    const rootBreadcrumb = document.querySelector('#breadcrumb').textContent;
    const secondDirectory = document.querySelectorAll('.directory-row')[1];
    const childName = secondDirectory.querySelector('.name-label').textContent;
    secondDirectory.click();
    for (let attempt = 0; attempt < 300 && !document.querySelector('#breadcrumb').textContent.includes(childName); attempt += 1) await delay(50);
    assert(document.querySelector('#breadcrumb').textContent.includes(childName), 'Directory selection did not zoom the treemap');
    const canvas = document.querySelector('#treemap canvas');
    canvas.focus();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    for (let attempt = 0; attempt < 300 && document.querySelector('#breadcrumb').textContent !== rootBreadcrumb; attempt += 1) await delay(50);
    assert(document.querySelector('#breadcrumb').textContent === rootBreadcrumb, 'Treemap Escape did not return to the root');

    const treeScroll = document.querySelector('#directory-scroll');
    treeScroll.scrollTop = treeScroll.scrollHeight;
    treeScroll.dispatchEvent(new Event('scroll'));
    await delay(50);
    const canvasBounds = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: canvasBounds.left + canvasBounds.width * 0.2, clientY: canvasBounds.top + 50 }));
    for (let attempt = 0; attempt < 300 && (!document.querySelector('#breadcrumb').textContent.includes(childName) || document.querySelector('.directory-row.selected')?.querySelector('.name-label').textContent !== childName); attempt += 1) await delay(50);
    const revealedRow = document.querySelector('.directory-row.selected');
    assert(revealedRow?.querySelector('.name-label').textContent === childName, 'The treemap did not select ' + childName);
    const revealedBounds = revealedRow.getBoundingClientRect();
    const treeBounds = treeScroll.getBoundingClientRect();
    assert(revealedBounds.top >= treeBounds.top - 1 && revealedBounds.bottom <= treeBounds.bottom + 1, 'The selected treemap directory was not revealed in the file tree');
    const breadcrumb = document.querySelector('#breadcrumb');
    assert(breadcrumb.querySelector('.breadcrumb-root'), 'The breadcrumb root control is missing');
    assert(!breadcrumb.textContent.includes('diskscope'), 'The breadcrumb still shows the scan-root name');
    assert(breadcrumb.textContent.includes(childName), 'The current directory is missing from the breadcrumb');
    breadcrumb.querySelector('.breadcrumb-root').click();
    for (let attempt = 0; attempt < 300 && breadcrumb.textContent.includes(childName); attempt += 1) await delay(50);
    assert(!breadcrumb.textContent.includes(childName), 'The root breadcrumb control did not navigate');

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
      let rescanStarted = false;
      const refreshBtn = document.querySelector('#refresh-button');
      const refreshObserver = new MutationObserver(() => {
        if (refreshBtn.disabled) rescanStarted = true;
      });
      refreshObserver.observe(refreshBtn, { attributes: true, attributeFilter: ['disabled'] });
      refreshBtn.click();
      for (let attempt = 0; attempt < 300 && !rescanStarted; attempt += 1) await delay(20);
      refreshObserver.disconnect();
      assert(rescanStarted, 'The rescan did not start');
      for (let attempt = 0; attempt < 300 && refreshBtn.disabled; attempt += 1) await delay(50);
      assert(document.querySelector('#status-text')?.textContent === 'Ready', 'The diagnostic rescan did not complete');
      for (let attempt = 0; attempt < 300 && (!document.querySelector('#treemap canvas') || !document.querySelector('.extension-row')); attempt += 1) await delay(100);
      assert(document.querySelector('#treemap canvas'), 'The treemap did not finish rebuilding after the rescan');

      const restingCanvas = document.querySelector('#treemap canvas');
      restingCanvas.blur();
      restingCanvas.dispatchEvent(new PointerEvent('pointerleave', { pointerId: 1, pointerType: 'mouse' }));
      await delay(100);
      const restingPixels = restingCanvas.getContext('2d').getImageData(0, 0, restingCanvas.width, restingCanvas.height).data;
      const filterRow = document.querySelector('.extension-row');
      const filterExtension = filterRow.dataset.extension;
      const filterLabel = filterExtension === '(no extension)' ? 'Extensionless' : '.' + filterExtension;
      const filteredBytes = filterRow.children[3].textContent;
      assert(getComputedStyle(filterRow).cursor === 'pointer', 'The extension row does not look clickable');
      filterRow.click();
      document.querySelector('.extension-row.selected').click();
      assert(document.querySelector('.extension-row.selected'), 'Extension selection did not become active');
      assert(document.querySelector('#extension-rows').getAttribute('aria-busy') === 'true', 'The filter did not show immediate pending feedback');
      assert(!document.querySelector('#clear-selection').disabled, 'Clear filter was not enabled');
      assert(document.querySelector('#all-files-label').textContent === 'All Files', 'Pending feedback changed the directory tab before filtering');
      assert(document.querySelector('#largest-files-label').textContent === 'Largest Files', 'Pending feedback changed the largest-files tab before filtering');
      for (let attempt = 0; attempt < 300 && (document.querySelector('#extension-rows').getAttribute('aria-busy') === 'true' || document.querySelector('#all-files-label').textContent !== 'All ' + filterLabel + ' Files'); attempt += 1) await delay(50);
      assert(document.querySelector('#all-files-label').textContent === 'All ' + filterLabel + ' Files', 'The directory tab did not show the extension filter');
      assert(document.querySelector('#largest-files-label').textContent === 'Largest ' + filterLabel + ' Files', 'The largest-files tab did not show the extension filter');
      assert(document.querySelector('#root-summary').textContent.startsWith(filteredBytes + ' in '), 'The filtered root size does not match the extension total: expected ' + filteredBytes + ', got ' + document.querySelector('#root-summary').textContent);
      await delay(100);
      assert(gradientColors.some(color => color.endsWith(', 1)')), 'The selected tile did not receive an opaque highlight');
      const highlightedCanvas = document.querySelector('#treemap canvas');
      const highlightedPixels = highlightedCanvas.getContext('2d').getImageData(0, 0, highlightedCanvas.width, highlightedCanvas.height).data;
      assert(restingPixels.length === highlightedPixels.length, 'The highlight changed the canvas dimensions');
      let changedPixels = 0;
      for (let index = 0; index < restingPixels.length; index += 4) {
        if (restingPixels[index] !== highlightedPixels[index] || restingPixels[index + 1] !== highlightedPixels[index + 1] || restingPixels[index + 2] !== highlightedPixels[index + 2]) changedPixels += 1;
      }
      const changedRatio = changedPixels / (restingPixels.length / 4);
      assert(changedRatio > 0.01, 'Extension filtering barely changed the visible canvas: ' + (changedRatio * 100).toFixed(2) + '%');
      document.querySelector('#largest-files-tab').click();
      for (let attempt = 0; attempt < 300 && !document.querySelector('.largest-row'); attempt += 1) await delay(50);
      const filteredLargestRows = [...document.querySelectorAll('.largest-row')];
      assert(filteredLargestRows.length > 0, 'The filtered largest-files view is empty');
      assert(filteredLargestRows.every(row => row.dataset.extension === filterExtension), 'The largest-files view contains a non-matching extension');
      document.querySelector('#all-files-tab').click();

      const currentCanvas = document.querySelector('#treemap canvas');
      currentCanvas.blur();
      currentCanvas.dispatchEvent(new PointerEvent('pointerleave', { pointerId: 1, pointerType: 'mouse' }));
      await delay(100);
      document.querySelector('#clear-selection').click();
      gradientColors.length = 0;
      assert(!document.querySelector('.extension-row.selected'), 'Clear filter left a selection active');
      assert(document.querySelector('#all-files-label').textContent === 'All Files', 'Clear filter did not restore the directory tab');
      assert(document.querySelector('#largest-files-label').textContent === 'Largest Files', 'Clear filter did not restore the largest-files tab');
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

    // Verify treemap settings menu is completely gone
    assert(!document.querySelector('#treemap-settings-button') && !document.querySelector('#treemap-options'), 'Treemap settings menu should have been removed');

    // Verify metric toggle buttons still sync cleanly
    document.querySelector('#metric-logical').click();
    assert(document.querySelector('#metric-logical').classList.contains('active'), 'Logical metric button did not activate');
    document.querySelector('#metric-allocated').click();
    assert(document.querySelector('#metric-allocated').classList.contains('active'), 'Allocated metric button did not activate');

    // Verify directories under root are strictly sorted descending by size after scan completes
    const rootChildrenPct = [...document.querySelectorAll('.directory-row:not(.root-row):not(.file-row)')].map((r) => {
      const pctText = r.children[2]?.textContent || '0%';
      return Number.parseFloat(pctText);
    });
    for (let i = 1; i < rootChildrenPct.length; i += 1) {
      assert(rootChildrenPct[i - 1] >= rootChildrenPct[i] - 0.1, 'Root directories are not strictly sorted descending: ' + JSON.stringify(rootChildrenPct));
    }

    // Verify table header right-click column chooser + Modified/Created columns
    const dirHeader = document.querySelector('#directory-header');
    dirHeader.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 160 }));
    assert(!document.querySelector('#context-menu').classList.contains('hidden'), 'Column chooser menu did not open on header right-click');
    const modBtn = [...document.querySelectorAll('#context-menu button')].find((b) => b.textContent.trim() === 'Modified');
    assert(modBtn, 'Modified column option missing from column chooser');
    modBtn.click();
    assert(dirHeader.textContent.includes('Modified'), 'Modified column header did not appear');
    assert(document.querySelector('.directory-row .time-col'), 'Modified timestamp cell did not render');

    dirHeader.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 160 }));
    const createdBtn = [...document.querySelectorAll('#context-menu button')].find((b) => b.textContent.trim() === 'Created');
    assert(createdBtn, 'Created column option missing from column chooser');
    createdBtn.click();
    assert(dirHeader.textContent.includes('Created'), 'Created column header did not appear');

    dirHeader.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 160 }));
    const resetColsBtn = [...document.querySelectorAll('#context-menu button')].find((b) => b.textContent.includes('Reset columns'));
    assert(resetColsBtn, 'Reset columns action missing');
    resetColsBtn.click();
    assert(!dirHeader.textContent.includes('Modified') && !dirHeader.textContent.includes('Created'), 'Reset columns did not restore defaults');

    // Verify quick filter on appDirectory before switching to disposable fixture
    const filterInput = document.querySelector('#tree-filter-input');
    filterInput.value = 'electron';
    filterInput.dispatchEvent(new Event('input', { bubbles: true }));
    assert([...document.querySelectorAll('.directory-row .name-label')].some(el => el.textContent === 'electron'), 'Quick filter did not reveal matching folder');
    document.querySelector('#tree-filter-clear').click();
    assert(filterInput.value === '', 'Quick filter clear button did not clear query');

    document.querySelector('#roots-button').click();
    assert(!document.querySelector('#roots-popover').classList.contains('hidden'), 'Quick locations popover did not open');
    document.querySelector('#roots-button').click();

    document.querySelector('#shortcuts-button').click();
    assert(!document.querySelector('#shortcuts-modal').classList.contains('hidden'), 'Shortcuts modal did not open');
    document.querySelector('#shortcuts-close').click();
    assert(document.querySelector('#shortcuts-modal').classList.contains('hidden'), 'Shortcuts modal did not close');

    // Scan disposable fixture to verify files-after-dirs, multi-select, direct delete & economical refresh
    document.querySelector('#path-input').value = ${JSON.stringify(deleteFixture)};
    document.querySelector('#scan-button').click();
    const fixtureBase = ${JSON.stringify(path.basename(deleteFixture))};
    for (let attempt = 0; attempt < 200 && (document.querySelector('#status-text')?.textContent !== 'Ready' || document.querySelector('.directory-row .name-label')?.textContent !== fixtureBase || document.querySelectorAll('.directory-row.file-row').length < 2); attempt += 1) await delay(50);
    assert(document.querySelector('#status-text')?.textContent === 'Ready', 'Disposable fixture scan did not complete');

    // Verify directories appear before direct files under root
    const fixtureRows = [...document.querySelectorAll('.directory-row')];
    const rowLabels = fixtureRows.map((r) => ({ name: r.querySelector('.name-label')?.textContent, isFile: r.classList.contains('file-row') }));
    const idxFolderA = rowLabels.findIndex((r) => r.name === 'folderA' && !r.isFile);
    const idxFolderB = rowLabels.findIndex((r) => r.name === 'folderB' && !r.isFile);
    const idxRoot1 = rowLabels.findIndex((r) => r.name === 'root1.txt' && r.isFile);
    const idxRoot2 = rowLabels.findIndex((r) => r.name === 'root2.txt' && r.isFile);
    assert(idxFolderA > 0 && idxFolderB > 0 && idxRoot1 > 0 && idxRoot2 > 0, 'Expected folders and files missing in All Files: ' + JSON.stringify(rowLabels));
    assert(Math.max(idxFolderA, idxFolderB) < Math.min(idxRoot1, idxRoot2), 'Files did not appear after directories: ' + JSON.stringify(rowLabels));

    // Multi-select folderB and root1.txt with Click + Ctrl+Click (re-query live DOM after virtual rerender)
    const findRowByName = (name, isFile) => [...document.querySelectorAll('.directory-row')].find((r) => r.classList.contains('file-row') === isFile && r.querySelector('.name-label')?.textContent === name);
    findRowByName('folderB', false).click();
    findRowByName('root1.txt', true).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    assert(document.querySelectorAll('.directory-row.selected').length === 2, 'Ctrl+Click multi-select did not select 2 rows');

    // Context menu on multi-selection offers permanent delete
    findRowByName('root1.txt', true).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 220, clientY: 240 }));
    const deleteMenuBtn = [...document.querySelectorAll('#context-menu button.danger-item')].find((b) => b.textContent.includes('Delete 2 items permanently'));
    assert(deleteMenuBtn, 'Multi-select permanent delete context menu item missing');
    deleteMenuBtn.click();

    // Confirm once in modal
    assert(!document.querySelector('#delete-modal').classList.contains('hidden'), 'Permanent delete confirmation modal did not open');
    assert(document.querySelectorAll('.delete-target-row').length === 2, 'Delete modal did not list both selected items');
    document.querySelector('#delete-confirm-btn').click();
    for (let attempt = 0; attempt < 200 && !document.querySelector('#delete-modal').classList.contains('hidden'); attempt += 1) await delay(50);
    assert(document.querySelector('#delete-modal').classList.contains('hidden'), 'Delete modal did not close after confirmation');

    // Economical refresh updated stats and DOM without full rescan
    assert(document.querySelector('#scan-stats').textContent.includes('4 files · 2 folders'), 'Economical delete refresh did not update stats accurately: ' + document.querySelector('#scan-stats').textContent);
    const remainingNames = [...document.querySelectorAll('.directory-row .name-label')].map((el) => el.textContent);
    assert(!remainingNames.includes('folderB') && !remainingNames.includes('root1.txt'), 'Deleted items still appear in All Files: ' + remainingNames.join(', '));

    // Test Ctrl+D keyboard shortcut to stage & unstage for deletion
    findRowByName('staged-keep.txt', true).click();
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }));
    assert(document.querySelector('#staging-button').classList.contains('has-staged') && document.querySelector('#staging-count-badge').textContent === '1', 'Ctrl+D did not stage selected item for deletion');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }));
    assert(!document.querySelector('#staging-button').classList.contains('has-staged'), 'Second Ctrl+D did not unstage selected item');

    // Test Deletion Staging Queue: stage 2 files, remove 1 from staging, then delete all staged permanently
    findRowByName('staged-keep.txt', true).click();
    findRowByName('staged-remove.txt', true).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    findRowByName('staged-remove.txt', true).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 220, clientY: 260 }));
    const stageMenuBtn = [...document.querySelectorAll('#context-menu button')].find((b) => b.textContent.includes('Stage 2 items for deletion'));
    assert(stageMenuBtn, 'Stage 2 items for deletion context menu option missing');
    stageMenuBtn.click();

    assert(document.querySelector('#staging-button').classList.contains('has-staged'), 'Staging toolbar button did not highlight with staged items');
    assert(document.querySelector('#staging-count-badge').textContent === '2', 'Staging badge did not show 2');
    assert(document.querySelectorAll('.directory-row.is-staged').length === 2, 'Staged rows did not show visual staged highlight');

    // Open staging modal, unstage staged-keep.txt, then delete remaining staged-remove.txt
    document.querySelector('#staging-button').click();
    assert(!document.querySelector('#staging-modal').classList.contains('hidden'), 'Deletion staging modal did not open');
    assert(document.querySelectorAll('.staging-item').length === 2, 'Staging modal did not list both staged items');
    const keepRemoveBtn = [...document.querySelectorAll('.staging-item')].find((el) => el.textContent.includes('staged-keep.txt'))?.querySelector('[data-staging-remove]');
    assert(keepRemoveBtn, 'Remove from staging button missing for staged-keep.txt');
    keepRemoveBtn.click();
    assert(document.querySelectorAll('.staging-item').length === 1, 'Unstaging item did not remove it from staging modal');
    assert(document.querySelector('#staging-count-badge').textContent === '1', 'Staging badge did not decrement to 1');

    // Delete all staged permanently via inline confirmation
    document.querySelector('#staging-delete-trigger-btn').click();
    assert(!document.querySelector('#staging-confirm-banner').classList.contains('hidden'), 'Inline staging delete confirmation banner did not appear');
    document.querySelector('#staging-confirm-delete-btn').click();
    for (let attempt = 0; attempt < 200 && !document.querySelector('#staging-modal').classList.contains('hidden'); attempt += 1) await delay(50);
    assert(
      document.querySelector('#staging-modal').classList.contains('hidden'),
      'Staging modal did not close after batch delete (status=' + document.querySelector('#staging-status-msg')?.textContent + ', items=' + document.querySelectorAll('.staging-item').length + ')'
    );
    assert(!document.querySelector('#staging-button').classList.contains('has-staged'), 'Staging button did not reset after deleting all staged items');
    assert(document.querySelector('#scan-stats').textContent.includes('3 files · 2 folders'), 'Economical staged delete did not update stats accurately: ' + document.querySelector('#scan-stats').textContent);
    const afterStagedNames = [...document.querySelectorAll('.directory-row .name-label')].map((el) => el.textContent);
    assert(afterStagedNames.includes('staged-keep.txt') && !afterStagedNames.includes('staged-remove.txt'), 'Staged delete removed wrong items: ' + afterStagedNames.join(', '));

    document.querySelector('#path-input').value = ${JSON.stringify(replacementDirectory)};
    document.querySelector('#scan-button').click();
    for (let attempt = 0; attempt < 300 && document.querySelector('#stop-button').disabled; attempt += 1) await delay(20);
    assert(!document.querySelector('#stop-button').disabled, 'The replacement scan did not start');
    for (let attempt = 0; attempt < 300 && !document.querySelector('.extension-row'); attempt += 1) await delay(20);
    const queuedRow = document.querySelector('.extension-row');
    const dirHeaderBtn = document.querySelector('#directory-header button');
    assert(queuedRow, 'No extension appeared during the replacement scan');

    // Verify live directory row stability while hovering during an active scan
    const liveDirRows = [...document.querySelectorAll('.directory-row')];
    const hoveredDirRow = liveDirRows[Math.min(1, liveDirRows.length - 1)];
    if (hoveredDirRow) {
      const beforeTop = hoveredDirRow.style.top;
      hoveredDirRow.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 120, clientY: 160, pointerType: 'mouse' }));
      await delay(280);
      assert(hoveredDirRow.isConnected, 'Hovered directory row was destroyed during live scan');
      assert(
        hoveredDirRow.style.top === beforeTop,
        'Hovered directory row jumped while user was interacting during live scan: key=' + hoveredDirRow.dataset.key + ' before=' + beforeTop + ' after=' + hoveredDirRow.style.top + ' status=' + document.querySelector('#status-text')?.textContent + ' count=' + document.querySelectorAll('.directory-row').length
      );
    }

    // Verify keyboard arrow navigation ALWAYS works (even when a toolbar button or canvas is focused)
    // and that ArrowRight expands + selects first child while ArrowLeft goes up a level without collapsing.
    const sendArrow = (key, target) => {
      const el = target || document.activeElement || document.body;
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    };
    const metricBtn = document.querySelector('#metric-allocated');
    metricBtn.focus();
    // Move down from root to an expandable folder 'a' while focus is on a toolbar button!
    let folderA = null;
    for (let step = 0; step < 15; step += 1) {
      sendArrow('ArrowDown', step === 0 ? metricBtn : undefined);
      const sel = document.querySelector('.directory-row.selected');
      if (sel && !sel.classList.contains('root-row') && !sel.classList.contains('file-row') && !sel.querySelector('[data-toggle]')?.classList.contains('placeholder')) {
        folderA = sel;
        break;
      }
    }
    assert(folderA, 'ArrowDown from a focused toolbar button did not select an expandable folder');
    const keyA = folderA.dataset.key;
    // Click folderA so treemap zooms into folderA (triggering future buildTree zoom restores!)
    folderA.click();
    // Focus canvas explicitly, then press ArrowRight: must STILL navigate tree, expand A, and select first child B!
    const liveCanvas = document.querySelector('#treemap canvas');
    if (liveCanvas) liveCanvas.focus();
    sendArrow('ArrowRight', liveCanvas || undefined);
    const rowB = document.querySelector('.directory-row.selected');
    assert(rowB && rowB.dataset.key !== keyA, 'ArrowRight did not move into first child of ' + keyA);
    const keyB = rowB.dataset.key;
    const toggleA = document.querySelector('.directory-row[data-key="' + keyA + '"] [data-toggle]');
    assert(toggleA?.getAttribute('aria-label')?.startsWith('Collapse'), 'ArrowRight did not expand parent folder ' + keyA);

    // Try descending one more level (a -> b -> c) if B also has children
    let deepKey = keyB;
    let parentOfDeepKey = keyA;
    if (!rowB.classList.contains('file-row') && !rowB.querySelector('[data-toggle]')?.classList.contains('placeholder')) {
      sendArrow('ArrowRight');
      const rowC = document.querySelector('.directory-row.selected');
      if (rowC && rowC.dataset.key !== keyB) {
        deepKey = rowC.dataset.key;
        parentOfDeepKey = keyB;
      }
    }

    // Measure exact viewport Y of selected deep row during heavy live scanning, then wait 1600ms
    // (past BOTH the 1.2s live re-sort interval AND the 1.4s treemap rebuild interval!).
    const dirScroll = document.querySelector('#directory-scroll');
    const selectedBeforeEl = document.querySelector('.directory-row[data-key="' + deepKey + '"]');
    assert(selectedBeforeEl, 'Selected deep row not rendered before heavy live scan wait');
    const beforeViewportY = selectedBeforeEl.getBoundingClientRect().top - dirScroll.getBoundingClientRect().top;
    await delay(1650);

    // 1. Cursor must NOT have been hijacked by treemap rebuild or live scan updates
    const selectedAfterEl = document.querySelector('.directory-row.selected');
    assert(
      selectedAfterEl?.dataset.key === deepKey,
      'Selected cursor moved during heavy live scan: expected ' + deepKey + ', got ' + selectedAfterEl?.dataset.key
    );
    // 2. Expanded ancestor level(s) must NOT have collapsed
    const toggleAAfter = document.querySelector('.directory-row[data-key="' + keyA + '"] [data-toggle]');
    if (toggleAAfter) {
      assert(toggleAAfter.getAttribute('aria-label')?.startsWith('Collapse'), 'Expanded ancestor collapsed during heavy live scan');
    }
    // 3. Selected row must stay pinned at the exact same viewport Y (unless physically clamped at scrollTop === 0)
    const afterViewportY = selectedAfterEl.getBoundingClientRect().top - dirScroll.getBoundingClientRect().top;
    const pinnedOk = Math.abs(afterViewportY - beforeViewportY) <= 1.5 || (dirScroll.scrollTop === 0 && afterViewportY <= beforeViewportY + 1.5);
    assert(
      pinnedOk,
      'Selected row viewport Y drifted during heavy live scan: beforeY=' + beforeViewportY.toFixed(1) + ' afterY=' + afterViewportY.toFixed(1) + ' scrollTop=' + dirScroll.scrollTop
    );

    // 4. ArrowLeft must go UP one level (deepKey -> parentOfDeepKey) WITHOUT collapsing expanded levels!
    sendArrow('ArrowLeft');
    const afterLeftEl = document.querySelector('.directory-row.selected');
    assert(
      afterLeftEl?.dataset.key === parentOfDeepKey,
      'ArrowLeft did not move up one level: expected ' + parentOfDeepKey + ', got ' + afterLeftEl?.dataset.key
    );
    const parentToggleAfterLeft = afterLeftEl.querySelector('[data-toggle]');
    assert(
      parentToggleAfterLeft?.getAttribute('aria-label')?.startsWith('Collapse'),
      'ArrowLeft unexpectedly collapsed the parent folder when moving up a level'
    );

    // Verify new macOS/TCC access retry preload APIs and modal are wired
    assert(typeof window.diskScope.openPrivacySettings === 'function', 'openPrivacySettings preload API missing');
    assert(typeof window.diskScope.requestFolderAccess === 'function', 'requestFolderAccess preload API missing');
    assert(document.querySelector('#access-modal'), 'Access retry modal missing from DOM');

    // Start a fresh scan on replacementDirectory specifically to test queued extension filter + mid-scan cancellation deterministically
    document.querySelector('#scan-button').click();
    for (let attempt = 0; attempt < 300 && document.querySelector('#stop-button').disabled; attempt += 1) await delay(20);
    assert(!document.querySelector('#stop-button').disabled, 'Second replacement scan for cancellation test did not start');
    for (let attempt = 0; attempt < 300 && !document.querySelector('.extension-row'); attempt += 1) await delay(20);
    const queuedRow2 = document.querySelector('.extension-row');
    const dirHeaderBtn2 = document.querySelector('#directory-header button');
    assert(queuedRow2, 'No extension appeared during the cancellation test scan');
    queuedRow2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    assert(document.querySelector('.extension-row.pending'), 'Pointer-down did not queue the filter before a rerender');
    assert(document.querySelector('#extension-detail').textContent.includes('when the scan finishes'), 'The queued filter explanation is missing');
    assert(document.querySelector('#all-files-label').textContent === 'All Files', 'A queued filter changed the directory tab before completion');
    assert(document.querySelector('#largest-files-label').textContent === 'Largest Files', 'A queued filter changed the largest-files tab before completion');
    assert(queuedRow2.isConnected, 'Rerendering during scan should reuse the existing row element instead of replacing it');
    assert(dirHeaderBtn2.isConnected, 'Rerendering during scan should not replace table header buttons');
    queuedRow2.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    assert(document.querySelector('.extension-row.selected'), 'A delayed click on the row after pointer-down toggled the queued selection off');
    document.querySelector('#stop-button').click();
    for (let attempt = 0; attempt < 300 && document.querySelector('#status-text')?.textContent !== 'Stopped'; attempt += 1) await delay(50);
    assert(document.querySelector('#status-text')?.textContent === 'Stopped', 'Cancellation did not stop the replacement scan');
    assert(!document.querySelector('.extension-row.pending'), 'Cancellation left a queued filter active');
    assert(document.querySelector('#all-files-label').textContent === 'All Files', 'Cancellation did not restore the directory tab');

    // Open Connect modal and read the generated Client Key so Node can spin up a real mTLS agent.
    document.querySelector('#connect-button').click();
    for (let attempt = 0; attempt < 100 && !/^dsk1_[A-Za-z0-9_-]{43}$/.test(document.querySelector('#client-key-value')?.textContent || ''); attempt += 1) await delay(50);
    const clientPin = document.querySelector('#client-key-value').textContent;
    assert(/^dsk1_[A-Za-z0-9_-]{43}$/.test(clientPin), 'Connect modal did not generate a valid Client Key: ' + clientPin);
    return { scan: 'complete', directoryRows, extensionRows, largestRows, zoom: 'passed', escape: 'passed', reveal: 'passed', breadcrumb: 'passed', highlight: 'passed', columns: 'passed', filesAfterDirs: 'passed', multiSelectDelete: 'passed', stagingQueue: 'passed', stageShortcut: 'passed', liveStability: 'passed', livePinningAndArrows: 'passed', cancellation: 'passed', clientPin };
  })()`;
  const evaluation = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (evaluation.exceptionDetails) {
    if (consoleMessages.length) console.error('Browser console:\n' + consoleMessages.join('\n'));
    throw new Error(evaluation.exceptionDetails.exception?.description || evaluation.exceptionDetails.text);
  }
  const localResult = evaluation.result.value;

  // Verify permanent deletions really happened on disk (and unstaged file was preserved!), then mutate folderA and test subtree Refresh over mTLS
  if (fs.existsSync(path.join(deleteFixture, 'folderB')) || fs.existsSync(path.join(deleteFixture, 'root1.txt')) || fs.existsSync(path.join(deleteFixture, 'staged-remove.txt'))) {
    throw new Error('Deleted paths still exist on disk after confirmed direct removal');
  }
  if (!fs.existsSync(path.join(deleteFixture, 'staged-keep.txt'))) {
    throw new Error('Unstaged file was erroneously deleted from disk');
  }
  await fs.promises.writeFile(path.join(deleteFixture, 'folderA', 'added-after-scan.dat'), Buffer.alloc(4096, 8));

  // Spin up a real TLS 1.3 mTLS RemoteAgentServer and test full Electron <-> Agent remote mode.
  const agent = new RemoteAgentServer({
    clientPin: localResult.clientPin,
    bind: '127.0.0.1',
    port: 0,
    rootJail: deleteFixture
  });
  let remoteResult;
  try {
    const info = await agent.start();
    const remoteConnectExpr = `(async () => {
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const assert = (condition, message) => { if (!condition) throw new Error(message); };
      const input = document.querySelector('#connect-bundle-input');
      input.value = ${JSON.stringify(info.bundle)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      for (let attempt = 0; attempt < 100 && document.querySelector('#connect-submit-btn').disabled; attempt += 1) await delay(50);
      assert(document.querySelector('#bundle-preview.valid'), 'Valid connection bundle preview did not appear');
      assert(!document.querySelector('#connect-submit-btn').disabled, 'Connect via mTLS button stayed disabled');
      document.querySelector('#connect-submit-btn').click();
      for (let attempt = 0; attempt < 300 && (!document.querySelector('#connect-button.is-remote') || document.querySelector('#status-text')?.textContent !== 'Ready' || document.querySelectorAll('.directory-row').length <= 1); attempt += 1) await delay(100);
      assert(document.querySelector('#connect-button.is-remote'), 'UI did not switch to remote connected state');
      assert(!document.querySelector('#remote-status-badge').classList.contains('hidden'), 'Remote mTLS status badge did not appear');
      assert(document.querySelector('#status-text')?.textContent === 'Ready', 'Remote scan did not complete');
      assert(document.querySelector('#treemap canvas'), 'Remote scan did not draw treemap');
      assert(document.querySelector('#scan-stats').textContent.includes('4 files · 2 folders'), 'Initial remote fixture stats unexpected: ' + document.querySelector('#scan-stats').textContent);
      return true;
    })()`;
    const r1 = await call('Runtime.evaluate', { expression: remoteConnectExpr, awaitPromise: true, returnByValue: true });
    if (r1.exceptionDetails) {
      if (consoleMessages.length) console.error('Browser console:\n' + consoleMessages.join('\n'));
      throw new Error(r1.exceptionDetails.exception?.description || r1.exceptionDetails.text);
    }

    // Mutate folderA on the "remote" disk and use right-click -> Refresh folder over mTLS!
    await fs.promises.writeFile(path.join(deleteFixture, 'folderA', 'remote-refreshed.bin'), Buffer.alloc(8192, 6));

    const remoteVerifyExpr = `(async () => {
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const assert = (condition, message) => { if (!condition) throw new Error(message); };

      const folderARow = [...document.querySelectorAll('.directory-row')].find((r) => !r.classList.contains('file-row') && r.querySelector('.name-label')?.textContent === 'folderA');
      assert(folderARow, 'folderA row not found in remote tree');
      // Select folderA, press ArrowRight on this files-only folder, and verify it expands & async-selects its first direct file!
      folderARow.click();
      await delay(50);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      for (let attempt = 0; attempt < 100 && !document.querySelector('.directory-row.selected.file-row'); attempt += 1) await delay(40);
      assert(document.querySelector('.directory-row.selected.file-row'), 'ArrowRight on direct-files-only folder did not expand and select first file');
      // Press ArrowLeft to return up one level to folderA without collapsing it!
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await delay(50);
      const backAtFolderA = document.querySelector('.directory-row.selected:not(.file-row) .name-label')?.textContent;
      assert(backAtFolderA === 'folderA', 'ArrowLeft from direct file did not move up to folderA, got ' + backAtFolderA);
      assert(document.querySelector('.directory-row.file-row'), 'ArrowLeft unexpectedly collapsed folderA');
      const liveFolderA = [...document.querySelectorAll('.directory-row')].find((r) => !r.classList.contains('file-row') && r.querySelector('.name-label')?.textContent === 'folderA');
      liveFolderA.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 220 }));
      const refreshBtn = [...document.querySelectorAll('#context-menu button')].find((b) => b.textContent.trim() === 'Refresh folder');
      assert(refreshBtn, 'Refresh folder action missing from directory context menu');
      refreshBtn.click();
      for (let attempt = 0; attempt < 200 && !document.querySelector('#scan-stats').textContent.includes('5 files · 2 folders'); attempt += 1) await delay(50);
      assert(document.querySelector('#scan-stats').textContent.includes('5 files · 2 folders'), 'Subtree refresh did not update remote stats: ' + document.querySelector('#scan-stats').textContent);
      for (let attempt = 0; attempt < 100 && ![...document.querySelectorAll('.directory-row.file-row .name-label')].some((el) => el.textContent === 'remote-refreshed.bin'); attempt += 1) await delay(50);
      assert([...document.querySelectorAll('.directory-row.file-row .name-label')].some((el) => el.textContent === 'remote-refreshed.bin'), 'Refreshed subtree file did not appear in All Files');

      document.querySelector('#open-button').click();
      for (let attempt = 0; attempt < 100 && !document.querySelector('.browse-item'); attempt += 1) await delay(50);
      assert(!document.querySelector('#remote-browse-modal').classList.contains('hidden'), 'Remote folder browser did not open');
      const remoteFolderNames = [...document.querySelectorAll('.browse-item')].map((el) => el.textContent.trim());
      assert(remoteFolderNames.includes('folderA'), 'Remote folder browser missing expected directory: ' + remoteFolderNames.join(', '));
      document.querySelector('#remote-browse-close').click();

      document.querySelector('#connect-button').click();
      assert(!document.querySelector('#connection-popover').classList.contains('hidden'), 'Remote connection popover did not open');
      document.querySelector('[data-conn-action="disconnect"]').click();
      for (let attempt = 0; attempt < 200 && document.querySelector('#connect-button.is-remote'); attempt += 1) await delay(50);
      assert(!document.querySelector('#connect-button.is-remote'), 'Disconnect did not return UI to local mode');

      // Test closing Extensions & Treemap panes via top-right close buttons and toggling a column
      for (let attempt = 0; attempt < 200 && document.querySelector('#status-text')?.textContent !== 'Ready'; attempt += 1) await delay(50);
      document.querySelector('#directory-header').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 140 }));
      const modColBtn = [...document.querySelectorAll('#context-menu button')].find((b) => b.textContent.trim() === 'Modified');
      assert(modColBtn, 'Modified column option missing');
      modColBtn.click();
      assert([...document.querySelectorAll('#directory-header button')].some((b) => b.textContent.includes('Modified')), 'Modified column did not enable');

      document.querySelector('#close-extensions-btn').click();
      assert(document.querySelector('.extension-panel').classList.contains('hidden'), 'Close button did not hide Extensions pane');
      assert(document.querySelector('#v-splitter').classList.contains('hidden'), 'Vertical splitter stayed visible when Extensions hidden');

      document.querySelector('#close-treemap-btn').click();
      assert(document.querySelector('.treemap-panel').classList.contains('hidden'), 'Close button did not hide Treemap pane');
      assert(document.querySelector('#h-splitter').classList.contains('hidden'), 'Horizontal splitter stayed visible when Treemap hidden');
      assert(document.querySelector('#upper-panes').classList.contains('treemap-hidden'), 'Upper panes did not expand to fill workspace when Treemap hidden');
      await delay(150);
      return { remoteMtls: 'passed', remoteSubtreeRefresh: 'passed', remoteBrowse: 'passed', remoteDisconnect: 'passed', closePanes: 'passed' };
    })()`;
    const remoteEval = await call('Runtime.evaluate', { expression: remoteVerifyExpr, awaitPromise: true, returnByValue: true });
    if (remoteEval.exceptionDetails) {
      if (consoleMessages.length) console.error('Browser console:\n' + consoleMessages.join('\n'));
      throw new Error(remoteEval.exceptionDetails.exception?.description || remoteEval.exceptionDetails.text);
    }
    remoteResult = remoteEval.result.value;

    // Verify preferences.json was persisted to disk and survives a full page reload!
    const prefsFile = path.join(profile, 'preferences.json');
    if (!fs.existsSync(prefsFile)) throw new Error('preferences.json was not written to userData');
    const savedPrefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
    if (savedPrefs.panes?.extensions !== false || savedPrefs.panes?.treemap !== false) {
      throw new Error('preferences.json did not persist closed panes: ' + JSON.stringify(savedPrefs.panes));
    }
    if (!Array.isArray(savedPrefs.columns?.directory) || !savedPrefs.columns.directory.includes('modified')) {
      throw new Error('preferences.json did not persist directory columns: ' + JSON.stringify(savedPrefs.columns));
    }

    await call('Page.reload', { ignoreCache: true });
    await delay(800);
    const persistExpr = `(async () => {
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const assert = (condition, message) => { if (!condition) throw new Error(message); };
      for (let attempt = 0; attempt < 200 && document.querySelector('#status-text')?.textContent !== 'Ready'; attempt += 1) await delay(50);
      assert(document.querySelector('.extension-panel').classList.contains('hidden'), 'Hidden Extensions pane did not persist across reload');
      assert(document.querySelector('.treemap-panel').classList.contains('hidden'), 'Hidden Treemap pane did not persist across reload');
      assert(document.querySelector('#upper-panes').classList.contains('treemap-hidden'), 'Full-height tree layout did not persist across reload');
      assert([...document.querySelectorAll('#directory-header button')].some((b) => b.textContent.includes('Modified')), 'Modified column did not persist across reload');

      // Re-open both panes via View menu!
      document.querySelector('.menu-button[data-menu="view"]').click();
      const showExt = [...document.querySelectorAll('#menu-popover button')].find((b) => b.textContent.includes('Show Extensions pane'));
      assert(showExt, 'Show Extensions pane missing from View menu');
      showExt.click();
      assert(!document.querySelector('.extension-panel').classList.contains('hidden'), 'View menu did not reopen Extensions pane');

      document.querySelector('.menu-button[data-menu="view"]').click();
      const showTreemap = [...document.querySelectorAll('#menu-popover button')].find((b) => b.textContent.includes('Show Treemap pane'));
      assert(showTreemap, 'Show Treemap pane missing from View menu');
      showTreemap.click();
      assert(!document.querySelector('.treemap-panel').classList.contains('hidden'), 'View menu did not reopen Treemap pane');
      for (let attempt = 0; attempt < 100 && !document.querySelector('#treemap canvas'); attempt += 1) await delay(50);
      assert(document.querySelector('#treemap canvas'), 'Reopened Treemap pane did not rebuild canvas');
      return { prefsPersistence: 'passed', reopenPanes: 'passed' };
    })()`;
    const persistEval = await call('Runtime.evaluate', { expression: persistExpr, awaitPromise: true, returnByValue: true });
    if (persistEval.exceptionDetails) {
      if (consoleMessages.length) console.error('Browser console:\n' + consoleMessages.join('\n'));
      throw new Error(persistEval.exceptionDetails.exception?.description || persistEval.exceptionDetails.text);
    }
    remoteResult = { ...remoteResult, ...persistEval.result.value };
  } finally {
    await agent.close();
  }

  socket.send(JSON.stringify({ id: nextId++, method: 'Browser.close', params: {} }));
  await delay(600);
  socket.close();
  const finalPrefs = JSON.parse(fs.readFileSync(path.join(profile, 'preferences.json'), 'utf8'));
  if (!Number.isFinite(finalPrefs.windowBounds?.width) || !Number.isFinite(finalPrefs.windowBounds?.height)) {
    throw new Error('preferences.json did not persist windowBounds on close: ' + JSON.stringify(finalPrefs.windowBounds));
  }
  delete localResult.clientPin;
  return { ...localResult, ...remoteResult, windowBoundsPersisted: finalPrefs.windowBounds };
  } finally {
    await fs.promises.rm(deleteFixture, { recursive: true, force: true });
  }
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
