'use strict';

(() => {
  const F = window.DiskScopeFormat;
  const $ = (selector) => document.querySelector(selector);
  const STORAGE_SETTINGS_KEY = 'diskscope.settings.v2';
  const STORAGE_LAYOUT_KEY = 'diskscope.layout.v2';
  const STORAGE_RECENTS_KEY = 'diskscope.recents.v1';
  const DEFAULT_SETTINGS = {
    logical: false,
    labels: true,
    frames: false,
    showParts: true,
    skipSingleChild: true,
    rounded: true,
    maxDepth: 6
  };

  const state = {
    mode: 'local',
    connection: { mode: 'local' },
    remoteConnect: { osTab: 'linux-x64', clientPin: '', bundleValid: false, connecting: false, inspectSeq: 0 },
    remoteBrowse: { currentDir: '', parentDir: null, selectedPath: '', entries: [] },
    jobId: null,
    scanning: false,
    scanStartedAt: 0,
    lastScanDurationMs: null,
    directory: '',
    home: '',
    roots: [],
    recents: [],
    nodes: new Map(),
    nodePaths: new Map(),
    rootId: null,
    expanded: new Set(),
    selectedId: null,
    selectedLargestPath: null,
    extensions: new Map(),
    sortedExtensions: [],
    subtreeExtensions: new Map(),
    highlightExtension: null,
    highlightTotals: null,
    pendingExtension: null,
    filtering: false,
    filterRequest: 0,
    filterLockUntil: 0,
    currentTab: 'all',
    largest: [],
    largestByExtension: new Map(),
    largestRequest: 0,
    largestLoading: null,
    sortKey: 'percentage',
    sortAscending: false,
    largestSortKey: 'logical',
    largestSortAscending: false,
    extSortKey: 'bytes',
    extSortAscending: false,
    treeQuery: '',
    extensionQuery: '',
    progress: { totalLogical: 0, totalPhysical: 0, totalFiles: 0, totalDirectories: 0, totalErrors: 0 },
    visibleRows: [],
    treebox: null,
    treeItems: new Map(),
    activeTreeNodeId: null,
    canZoomOut: false,
    hoverItem: null,
    pointerInTreemap: false,
    pointerDragging: false,
    pointerPos: { x: 0, y: 0 },
    treeBuildTimer: null,
    treeDirty: false,
    uiTimer: null,
    settings: { ...DEFAULT_SETTINGS },
    screenshotMode: false,
    screenshotNotified: false
  };

  const metric = () => (state.settings.logical ? 'logical' : 'physical');
  const isRemote = () => state.mode === 'remote';
  const selectedNode = () => state.nodes.get(state.selectedId) || null;
  const nodeMetric = (node, m) => (state.highlightTotals ? state.highlightTotals.get(node?.id)?.[m] || 0 : node?.[m] || 0);
  const nodeSize = (node) => nodeMetric(node, metric());
  const nodeFileCount = (node) => (state.highlightTotals ? state.highlightTotals.get(node?.id)?.count || 0 : node?.fileCount || 0);
  const nodeDirectoryCount = (node) => (state.highlightTotals ? state.highlightTotals.get(node?.id)?.directoryCount || 0 : node?.directoryCount || 0);
  const visibleChildren = (node) => [...node.children]
    .map((id) => state.nodes.get(id))
    .filter((child) => child && (!state.highlightTotals || nodeFileCount(child) > 0));

  function selectedExtensionLabel() {
    const ext = state.pendingExtension || state.highlightExtension;
    return ext === F.EMPTY_EXTENSION ? 'Extensionless' : F.displayExtension(ext);
  }

  function showToast(message, duration = 3600) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.add('hidden'), duration);
  }

  async function copyPath(text, label = 'Path') {
    if (!text) return;
    try {
      if (window.diskScope.copyText) await window.diskScope.copyText(text);
      else if (navigator.clipboard) await navigator.clipboard.writeText(text);
      showToast(`${label} copied to clipboard`, 1800);
    } catch {
      showToast('Could not copy to clipboard', 2500);
    }
  }

  function persistSettings() {
    F.saveStorage(STORAGE_SETTINGS_KEY, state.settings);
  }

  function setStatus(text, icon, tone = 'ok') {
    $('#status-text').textContent = text;
    const container = $('#status-icon');
    container.className = `status-icon${tone === 'busy' ? ' is-busy' : tone === 'warn' ? ' is-warn' : tone === 'error' ? ' is-error' : ''}`;
    container.innerHTML = F.iconSvg(icon);
  }

  // Forward declarations populated once controllers are constructed.
  let treemap;
  let views;
  let remote;

  const ctx = {
    $,
    state,
    metric,
    isRemote,
    selectedNode,
    nodeMetric,
    nodeSize,
    nodeFileCount,
    nodeDirectoryCount,
    visibleChildren,
    selectedExtensionLabel,
    showToast,
    copyPath,
    persistSettings,
    selectDirectory: (...args) => selectDirectory(...args),
    selectExtension: (...args) => selectExtension(...args),
    startScan: (...args) => startScan(...args),
    applyBackendSession: (...args) => applyBackendSession(...args),
    updateToolbarControls: () => updateToolbarControls(),
    closeAllPopovers: () => closeAllPopovers(),
    showContextMenu: (...args) => showContextMenu(...args)
  };

  treemap = window.DiskScopeTreemap.createTreemapController(ctx);
  views = window.DiskScopeViews.createViewsController(ctx);
  remote = window.DiskScopeRemote.createRemoteController(ctx);

  function updateToolbarControls() {
    const normalized = (state.directory || '').replace(/[\\/]+$/, '');
    const atFsRoot = !normalized || /^[A-Za-z]:$/.test(normalized) || (!normalized.includes('/') && !normalized.includes('\\'));
    $('#up-button').disabled = !state.directory || atFsRoot;
    $('#zoom-out-button').disabled = !state.canZoomOut;
    const selectedItem = state.treeItems.get(state.selectedId);
    const canZoomIn = Boolean(
      state.treebox
      && selectedItem?.children?.length
      && state.selectedId !== state.activeTreeNodeId
    );
    $('#zoom-in-button').disabled = !canZoomIn;
    $('#metric-allocated').classList.toggle('active', !state.settings.logical);
    $('#metric-logical').classList.toggle('active', state.settings.logical);
  }

  function updateStatus() {
    const progress = state.progress;
    const totalSize = progress[metric() === 'logical' ? 'totalLogical' : 'totalPhysical'];
    const parts = [
      `${F.formatNumber(progress.totalFiles)} files`,
      `${F.formatNumber(progress.totalDirectories)} folders`,
      F.formatBytes(totalSize)
    ];
    if (progress.totalErrors) parts.push(`${progress.totalErrors} unreadable`);
    if (!state.scanning && state.lastScanDurationMs !== null) parts.push(F.formatDuration(state.lastScanDurationMs));
    $('#scan-stats').textContent = parts.join(' · ');
    const root = state.nodes.get(state.rootId);
    $('#root-summary').textContent = root ? `${F.formatBytes(nodeSize(root))} in ${F.formatNumber(nodeFileCount(root))} files` : '';
    $('#scan-overlay-text').textContent = `${F.formatNumber(progress.totalDirectories)} folders · ${F.formatNumber(progress.totalFiles)} files scanned`;
    treemap.updateScopeBadge(state.activeTreeNodeId);
  }

  function scheduleUiUpdate(immediate = false) {
    const update = () => {
      state.uiTimer = null;
      views.sortExtensions();
      views.renderDirectoryRows();
      views.renderExtensions();
      views.updateSelectionDetail();
      updateStatus();
      updateToolbarControls();
    };
    if (immediate) {
      clearTimeout(state.uiTimer);
      update();
      return;
    }
    if (!state.uiTimer) state.uiTimer = setTimeout(update, 130);
  }

  function selectDirectory(id, options = {}) {
    if (!state.nodes.has(id)) return;
    state.selectedId = id;
    views.expandAncestors(id);
    views.renderDirectoryRows();
    views.revealSelectionInTree();
    views.renderExtensions();
    views.updateSelectionDetail();
    const node = state.nodes.get(id);
    $('#selection-path').textContent = node.path;
    $('#selection-path').title = `${node.path} — click to copy`;
    if (options.zoom !== false) {
      treemap.renderBreadcrumb(id);
      const item = state.treeItems.get(id);
      if (state.treebox && id === state.rootId) state.treebox.zoomTo(null).catch(() => {});
      else if (state.treebox && item?.children?.length) state.treebox.zoomTo(item).catch(() => {});
    } else if (options.updateBreadcrumb) {
      treemap.renderBreadcrumb(id);
    }
    updateToolbarControls();
  }

  function clearHighlight() {
    const hadAppliedFilter = Boolean(state.highlightExtension);
    state.filterRequest += 1;
    state.filtering = false;
    state.filterLockUntil = 0;
    state.pendingExtension = null;
    state.highlightExtension = null;
    state.highlightTotals = null;
    state.largestRequest += 1;
    state.largestLoading = null;
    views.updateViewLabels();
    views.renderDirectoryRows();
    views.renderExtensions();
    views.renderLargest();
    views.updateSelectionDetail();
    updateStatus();
    if (hadAppliedFilter) treemap.scheduleBuild(true);
    if (!state.scanning) setStatus('Ready', 'check-circle-2');
  }

  function beginExtensionFilter(extension) {
    const request = ++state.filterRequest;
    state.filtering = true;
    state.pendingExtension = extension;
    views.updateViewLabels();
    views.renderExtensions();
    views.updateSelectionDetail();
    setStatus(`Filtering ${selectedExtensionLabel()} files…`, 'loader-circle', 'busy');
    requestAnimationFrame(() => setTimeout(() => {
      if (request !== state.filterRequest) return;
      try {
        const totals = views.calculateExtensionTotals(extension);
        if (request !== state.filterRequest) return;
        state.highlightExtension = extension;
        state.highlightTotals = totals;
        state.pendingExtension = null;
        state.filtering = false;
        state.filterLockUntil = performance.now() + 300;
        views.updateViewLabels();
        views.renderDirectoryRows();
        views.renderExtensions();
        views.renderLargest();
        views.updateSelectionDetail();
        updateStatus();
        treemap.scheduleBuild(true);
        if (!state.largestByExtension.has(extension)) views.loadLargestFiles(extension);
        setStatus('Ready', 'check-circle-2');
        showToast(`Showing only ${selectedExtensionLabel()} files`, 1800);
      } catch (error) {
        state.pendingExtension = null;
        state.filtering = false;
        state.filterLockUntil = performance.now() + 300;
        views.updateViewLabels();
        views.renderExtensions();
        views.updateSelectionDetail();
        setStatus('Ready', 'check-circle-2');
        showToast(`Could not apply the extension filter: ${error.message}`, 5000);
      }
    }, 0));
  }

  function selectExtension(extension, toggle = true) {
    if (!state.extensions.has(extension) || state.filtering || performance.now() < state.filterLockUntil) return;
    if (state.scanning) {
      state.pendingExtension = state.pendingExtension === extension ? null : extension;
      views.updateViewLabels();
      views.renderExtensions();
      views.updateSelectionDetail();
      if (state.pendingExtension) showToast(`${selectedExtensionLabel()} filter will be applied when the scan finishes`, 2500);
      return;
    }
    if (toggle && state.highlightExtension === extension) {
      clearHighlight();
      return;
    }
    if (state.highlightExtension !== extension) beginExtensionFilter(extension);
  }

  function clearScanData() {
    if (state.treebox) state.treebox.destroy();
    state.treebox = null;
    state.treeItems.clear();
    state.subtreeExtensions.clear();
    state.nodes.clear();
    state.nodePaths.clear();
    state.extensions.clear();
    state.sortedExtensions = [];
    state.expanded.clear();
    state.rootId = null;
    state.selectedId = null;
    state.selectedLargestPath = null;
    state.activeTreeNodeId = null;
    state.canZoomOut = false;
    state.highlightExtension = null;
    state.highlightTotals = null;
    state.pendingExtension = null;
    state.filtering = false;
    state.filterRequest += 1;
    state.filterLockUntil = 0;
    state.hoverItem = null;
    state.lastScanDurationMs = null;
    treemap.hideTooltip();
    views.updateViewLabels();
    state.largest = [];
    state.largestByExtension.clear();
    state.largestRequest += 1;
    state.largestLoading = null;
    state.progress = { totalLogical: 0, totalPhysical: 0, totalFiles: 0, totalDirectories: 0, totalErrors: 0 };
    state.treeDirty = false;
    clearTimeout(state.treeBuildTimer);
    state.treeBuildTimer = null;
    $('#directory-rows').innerHTML = '';
    $('#extension-rows').innerHTML = '';
    $('#extension-bar').innerHTML = '';
    $('#largest-rows').innerHTML = '';
    $('#directory-scroll').scrollTop = 0;
    $('#extension-scroll').scrollTop = 0;
    $('#largest-scroll').scrollTop = 0;
    $('#breadcrumb').textContent = state.directory;
    $('#hover-detail').textContent = '';
    $('#selection-path').textContent = '';
    treemap.updateScopeBadge(null);
    $('#empty-state').classList.remove('hidden');
    views.renderLargest();
    updateToolbarControls();
  }

  function applyBatch(batch) {
    if (batch.jobId !== state.jobId) return;
    for (const record of batch.records) {
      if (record.op === 'add') {
        const node = { ...record.node, children: [], logical: 0, physical: 0, fileCount: 0, directoryCount: 0, extensions: [], ownFileCount: 0 };
        state.nodes.set(node.id, node);
        state.nodePaths.set(node.path, node.id);
        if (node.parentId !== null) state.nodes.get(node.parentId)?.children.push(node.id);
        if (state.rootId === null) {
          state.rootId = node.id;
          state.selectedId = node.id;
          state.activeTreeNodeId = node.id;
          state.expanded.add(node.id);
          $('#selection-path').textContent = node.path;
          $('#selection-path').title = `${node.path} — click to copy`;
          treemap.renderBreadcrumb(node.id);
        }
      } else if (record.op === 'done') {
        const node = state.nodes.get(record.node.id);
        if (!node) continue;
        Object.assign(node, record.node);
        views.mergeExtensions(record.node.extensions);
      }
    }
    state.progress = batch.progress;
    if (state.rootId !== null && state.expanded.size === 1) {
      const root = state.nodes.get(state.rootId);
      if (root && root.children.length < 40) {
        for (const child of root.children) state.expanded.add(child);
      }
    }
    if (state.highlightExtension && !state.extensions.has(state.highlightExtension)) clearHighlight();
    treemap.scheduleBuild();
    scheduleUiUpdate();
  }

  function rememberRecent(directory) {
    if (!directory || isRemote()) return;
    state.recents = [directory, ...state.recents.filter((entry) => entry !== directory)].slice(0, 6);
    F.saveStorage(STORAGE_RECENTS_KEY, state.recents);
  }

  async function startScan(directory = state.directory) {
    if (!directory || !directory.trim()) {
      await chooseDirectory();
      return;
    }
    if (state.scanning && state.jobId !== null) await window.diskScope.cancelScan(state.jobId);
    try {
      const result = await window.diskScope.startScan(directory, { directoryConcurrency: 16, statConcurrency: 64 });
      clearScanData();
      state.jobId = result.jobId;
      state.directory = result.directory;
      state.scanning = true;
      state.scanStartedAt = performance.now();
      rememberRecent(result.directory);
      $('#path-input').value = state.directory;
      $('#breadcrumb').textContent = state.directory;
      $('#stop-button').disabled = false;
      $('#refresh-button').disabled = true;
      $('#scan-overlay').classList.remove('hidden');
      setStatus('Scanning', 'loader-circle', 'busy');
      updateStatus();
      updateToolbarControls();
    } catch (error) {
      state.scanning = false;
      setStatus('Unable to scan', 'circle-alert', 'error');
      showToast(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    }
  }

  async function cancelScan() {
    if (!state.scanning || state.jobId === null) return;
    const jobId = state.jobId;
    await window.diskScope.cancelScan(jobId);
    state.scanning = false;
    state.pendingExtension = null;
    views.updateViewLabels();
    views.renderExtensions();
    views.updateSelectionDetail();
    $('#stop-button').disabled = true;
    $('#refresh-button').disabled = false;
    $('#scan-overlay').classList.add('hidden');
    setStatus('Stopped', 'circle-stop', 'warn');
    treemap.scheduleBuild(true);
    updateToolbarControls();
  }

  function notifyScreenshotWhenSettled() {
    if (!state.screenshotMode || state.screenshotNotified) return;
    state.screenshotNotified = true;
    let settleFrames = 0;
    const settle = () => {
      settleFrames += 1;
      if (settleFrames >= 12) window.diskScope.notifyScreenshotReady();
      else requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  }

  function onScanState(message) {
    if (message.jobId !== state.jobId) return;
    const queuedExtension = message.status === 'complete' ? state.pendingExtension : null;
    if (message.status !== 'complete') state.pendingExtension = null;
    views.updateViewLabels();
    state.scanning = false;
    $('#stop-button').disabled = true;
    $('#refresh-button').disabled = false;
    $('#scan-overlay').classList.add('hidden');
    if (message.status === 'complete') {
      state.largest = message.largest || [];
      state.lastScanDurationMs = performance.now() - state.scanStartedAt;
      setStatus('Ready', 'check-circle-2');
      const root = state.nodes.get(state.rootId);
      if (root && root.children.length < 16) {
        for (const child of root.children) state.expanded.add(child);
      }
    } else if (message.status === 'cancelled') {
      setStatus('Stopped', 'circle-stop', 'warn');
    } else if (message.status === 'error') {
      setStatus('Scan error', 'circle-alert', 'error');
      showToast(message.error || 'The scan could not be completed.', 6500);
    }
    treemap.scheduleBuild(true);
    scheduleUiUpdate(true);
    views.renderLargest();
    updateStatus();
    if (queuedExtension) selectExtension(queuedExtension, false);
    notifyScreenshotWhenSettled();
  }

  async function applyBackendSession(initial, connection) {
    clearScanData();
    state.mode = connection?.mode === 'remote' ? 'remote' : 'local';
    state.connection = connection || { mode: 'local' };
    state.directory = initial.directory || '';
    state.home = initial.home || '';
    state.roots = Array.isArray(initial.roots) ? initial.roots : [];
    $('#path-input').value = state.directory;
    $('#path-input').title = `${initial.hostname || ''} · ${initial.platform} · ${initial.cpus} logical processors`;
    remote.applyConnectionUi();
    views.updateSelectionDetail();
    updateMemory();
    if (state.directory) await startScan(state.directory);
  }

  async function chooseDirectory() {
    if (isRemote()) {
      remote.openBrowseModal(state.directory);
      return;
    }
    try {
      const directory = await window.diskScope.chooseDirectory(state.directory);
      if (directory) startScan(directory);
    } catch (error) { showToast(error.message); }
  }

  function parentDirectory() {
    if (!state.directory) return;
    const normalized = state.directory.replace(/[\\/]+$/, '');
    if (!normalized || /^[A-Za-z]:$/.test(normalized) || (!normalized.includes('/') && !normalized.includes('\\'))) return;
    const parent = normalized.slice(0, Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\')));
    if (parent && parent !== state.directory) startScan(/^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent);
    else if (normalized.startsWith('/') && normalized.slice(1).includes('/')) startScan('/');
  }

  function switchTab(tab) {
    state.currentTab = tab;
    $('#all-files-tab').classList.toggle('active', tab === 'all');
    $('#largest-files-tab').classList.toggle('active', tab === 'largest');
    $('#directory-container').classList.toggle('hidden', tab !== 'all');
    $('#largest-container').classList.toggle('hidden', tab !== 'largest');
    $('#tree-filter-input').placeholder = tab === 'largest' ? 'Filter largest files…' : 'Filter folders…';
    if (tab === 'largest') views.renderLargest();
    else views.renderDirectoryRows();
  }

  function setLogicalMetric(logical) {
    const next = Boolean(logical);
    $('#use-logical').checked = next;
    if (state.settings.logical === next) {
      updateToolbarControls();
      return;
    }
    state.settings.logical = next;
    persistSettings();
    views.sortExtensions();
    treemap.scheduleBuild(true);
    scheduleUiUpdate(true);
  }

  function syncSettingsInputs() {
    $('#show-labels').checked = state.settings.labels;
    $('#show-frames').checked = state.settings.frames;
    $('#show-parts').checked = state.settings.showParts;
    $('#skip-single-child').checked = state.settings.skipSingleChild;
    $('#rounded-tiles').checked = state.settings.rounded;
    $('#use-logical').checked = state.settings.logical;
    $('#max-depth').value = String(state.settings.maxDepth);
    updateToolbarControls();
  }

  function resetSettings() {
    state.settings = { ...DEFAULT_SETTINGS };
    persistSettings();
    syncSettingsInputs();
    views.sortExtensions();
    treemap.scheduleBuild(true);
    scheduleUiUpdate(true);
    showToast('Display settings reset to defaults', 1800);
  }

  function expandSubtree(id, depthLimit = 4) {
    const visit = (nodeId, depth) => {
      const node = state.nodes.get(nodeId);
      if (!node || depth > depthLimit) return;
      if (node.children.length) state.expanded.add(nodeId);
      for (const childId of node.children) visit(childId, depth + 1);
    };
    visit(id, 0);
    views.renderDirectoryRows();
  }

  function collapseAllToRoot() {
    state.expanded.clear();
    if (state.rootId !== null) state.expanded.add(state.rootId);
    views.renderDirectoryRows();
  }

  function revealSelected() {
    const node = selectedNode();
    if (node) window.diskScope.reveal(node.path).catch((e) => showToast(e.message));
  }

  function openSelected() {
    const node = selectedNode();
    if (node) window.diskScope.open(node.path).then((e) => { if (e) showToast(e); }).catch((e) => showToast(e.message));
  }

  // Menus, popovers & splitters
  function closeMenus() {
    $('#menu-popover').classList.add('hidden');
    document.querySelectorAll('.menu-button').forEach((b) => b.classList.remove('open'));
  }
  function closeContextMenu() { $('#context-menu').classList.add('hidden'); }
  function closeRootsPopover() {
    $('#roots-popover').classList.add('hidden');
    $('#roots-button').setAttribute('aria-expanded', 'false');
  }
  function closeOptionsPopover() {
    $('#treemap-options').classList.add('hidden');
    $('#treemap-settings-button').classList.remove('active');
    $('#treemap-settings-button').setAttribute('aria-expanded', 'false');
  }
  function closeConnectionPopover() {
    $('#connection-popover').classList.add('hidden');
    $('#connect-button').setAttribute('aria-expanded', 'false');
  }
  function closeAllPopovers() {
    closeMenus();
    closeContextMenu();
    closeRootsPopover();
    closeOptionsPopover();
    closeConnectionPopover();
  }

  function getMenuDefinitions() {
    return {
      file: [
        { label: 'Open folder…', icon: 'folder-open', shortcut: 'Ctrl+O', action: chooseDirectory },
        { label: isRemote() ? 'Switch remote host…' : 'Connect to remote machine…', icon: 'plug', shortcut: 'Ctrl+Shift+C', action: () => remote.openConnectModal() },
        ...(isRemote() ? [{ label: 'Disconnect remote host', icon: 'unplug', action: () => remote.disconnect() }] : []),
        { divider: true },
        { label: 'Rescan current folder', icon: 'refresh-cw', shortcut: 'F5', action: () => startScan() },
        { label: 'Stop scan', icon: 'square', shortcut: 'Ctrl+.', disabled: !state.scanning, action: cancelScan },
        { divider: true },
        { label: 'Exit', icon: 'log-out', action: () => window.close() }
      ],
      edit: [
        { label: 'Select scan root', icon: 'folder-root', disabled: state.rootId === null, action: () => state.rootId !== null && selectDirectory(state.rootId) },
        { label: 'Copy selected path', icon: 'copy', shortcut: 'Ctrl+C', disabled: !selectedNode(), action: () => copyPath(selectedNode()?.path) },
        { label: 'Reveal selection in file manager', icon: 'folder-search', disabled: isRemote() || !selectedNode(), action: revealSelected },
        { label: 'Open selected folder', icon: 'external-link', disabled: isRemote() || !selectedNode(), action: openSelected },
        { divider: true },
        { label: 'Clear extension filter', icon: 'eraser', disabled: !(state.highlightExtension || state.pendingExtension), action: clearHighlight }
      ],
      view: [
        { label: 'Directory tree', icon: 'folder-tree', checked: state.currentTab === 'all', action: () => switchTab('all') },
        { label: 'Largest files', icon: 'list-ordered', checked: state.currentTab === 'largest', action: () => switchTab('largest') },
        { divider: true },
        { label: 'Expand root folders', icon: 'layers', disabled: state.rootId === null, action: () => state.rootId !== null && expandSubtree(state.rootId, 1) },
        { label: 'Collapse tree to root', icon: 'minimize-2', disabled: state.rootId === null, action: collapseAllToRoot },
        { divider: true },
        { label: 'Zoom to selected directory', icon: 'zoom-in', action: () => selectDirectory(state.selectedId) },
        { label: 'Zoom out', icon: 'zoom-out', shortcut: 'Esc', disabled: !state.canZoomOut, action: () => state.treebox?.zoomOut() },
        { label: 'Treemap settings', icon: 'sliders-horizontal', action: toggleOptions }
      ],
      tools: [
        { label: 'Use allocated file size', icon: 'database', checked: !state.settings.logical, action: () => setLogicalMetric(false) },
        { label: 'Use logical file size', icon: 'ruler', checked: state.settings.logical, action: () => setLogicalMetric(true) },
        { divider: true },
        { label: 'Reset panel layout', icon: 'rotate-ccw', action: resetSplitLayout },
        { label: 'Keyboard shortcuts', icon: 'keyboard', shortcut: '?', action: openShortcutsModal }
      ],
      help: [
        { label: 'Keyboard & Treebox controls', icon: 'mouse-pointer-2', shortcut: '?', action: openShortcutsModal },
        { label: 'About DiskScope', icon: 'info', action: () => window.diskScope.showAbout() }
      ]
    };
  }

  function openMenu(button) {
    const name = button.dataset.menu;
    const popover = $('#menu-popover');
    if (!popover.classList.contains('hidden') && popover.dataset.menu === name) {
      closeMenus();
      return;
    }
    closeAllPopovers();
    const items = getMenuDefinitions()[name] || [];
    popover.dataset.menu = name;
    popover.style.left = `${button.offsetLeft}px`;
    popover.innerHTML = items.map((item, i) => item.divider
      ? '<div class="menu-divider"></div>'
      : `<button role="menuitem" data-menu-index="${i}"${item.disabled ? ' disabled' : ''}>${item.checked !== undefined ? `<span class="menu-check">${item.checked ? F.iconSvg('check') : ''}</span>` : F.iconSvg(item.icon)}<span>${F.escapeHtml(item.label)}</span>${item.shortcut ? `<span class="shortcut">${F.escapeHtml(item.shortcut)}</span>` : ''}</button>`).join('');
    popover.classList.remove('hidden');
    button.classList.add('open');
    popover.querySelectorAll('[data-menu-index]').forEach((entry) => entry.addEventListener('click', () => {
      const item = items[Number(entry.dataset.menuIndex)];
      closeMenus();
      if (!item.disabled) item.action?.();
    }));
  }

  function showContextMenu(clientX, clientY, items) {
    closeAllPopovers();
    treemap.hideTooltip();
    const menu = $('#context-menu');
    menu.innerHTML = items.map((item, i) => {
      if (item.divider) return '<div class="menu-divider"></div>';
      if (item.heading) return `<div class="menu-section-label">${F.escapeHtml(item.heading)}</div>`;
      return `<button role="menuitem" data-ctx-index="${i}"${item.disabled ? ' disabled' : ''}>${F.iconSvg(item.icon)}<span>${F.escapeHtml(item.label)}</span>${item.shortcut ? `<span class="shortcut">${F.escapeHtml(item.shortcut)}</span>` : ''}</button>`;
    }).join('');
    menu.classList.remove('hidden');
    const margin = 8;
    const left = Math.min(clientX, window.innerWidth - menu.offsetWidth - margin);
    const top = Math.min(clientY, window.innerHeight - menu.offsetHeight - margin);
    menu.style.left = `${Math.max(margin, left)}px`;
    menu.style.top = `${Math.max(margin, top)}px`;
    menu.querySelectorAll('[data-ctx-index]').forEach((entry) => entry.addEventListener('click', () => {
      const item = items[Number(entry.dataset.ctxIndex)];
      closeContextMenu();
      if (!item.disabled) item.action?.();
    }));
  }

  function toggleOptions() {
    const popover = $('#treemap-options');
    const opening = popover.classList.contains('hidden');
    closeAllPopovers();
    if (opening) {
      popover.classList.remove('hidden');
      $('#treemap-settings-button').classList.add('active');
      $('#treemap-settings-button').setAttribute('aria-expanded', 'true');
    }
  }

  function toggleRootsPopover() {
    const popover = $('#roots-popover');
    const opening = popover.classList.contains('hidden');
    closeAllPopovers();
    if (!opening) return;
    const sections = [];
    if (state.roots.length) {
      sections.push('<div class="roots-heading">Locations</div>');
      for (const root of state.roots) {
        const icon = root.path === state.home ? 'home' : 'hard-drive';
        sections.push(`<button type="button" role="menuitem" data-root-path="${F.escapeHtml(root.path)}">${F.iconSvg(icon)}<span class="root-item-copy"><span class="root-item-name">${F.escapeHtml(root.name)}</span><span class="root-item-path">${F.escapeHtml(root.path)}</span></span></button>`);
      }
    }
    const recentList = isRemote() ? [] : state.recents.filter((entry) => !state.roots.some((r) => r.path === entry));
    if (recentList.length) {
      if (sections.length) sections.push('<div class="roots-divider"></div>');
      sections.push('<div class="roots-heading">Recent Folders</div>');
      for (const dir of recentList) {
        const label = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
        sections.push(`<button type="button" role="menuitem" data-root-path="${F.escapeHtml(dir)}">${F.iconSvg('folder')}<span class="root-item-copy"><span class="root-item-name">${F.escapeHtml(label)}</span><span class="root-item-path">${F.escapeHtml(dir)}</span></span></button>`);
      }
    }
    if (!sections.length) sections.push('<div class="roots-heading">No saved locations</div>');
    popover.innerHTML = sections.join('');
    popover.classList.remove('hidden');
    $('#roots-button').setAttribute('aria-expanded', 'true');
    popover.querySelectorAll('[data-root-path]').forEach((entry) => entry.addEventListener('click', () => {
      closeRootsPopover();
      startScan(entry.dataset.rootPath);
    }));
  }

  function openShortcutsModal() {
    closeAllPopovers();
    $('#shortcuts-modal').classList.remove('hidden');
  }
  function closeShortcutsModal() { $('#shortcuts-modal').classList.add('hidden'); }

  function applySavedLayout() {
    const layout = F.loadStorage(STORAGE_LAYOUT_KEY, null);
    if (!layout) return;
    if (Number.isFinite(layout.upperRatio) && layout.upperRatio >= 0.22 && layout.upperRatio <= 0.78) {
      $('#upper-panes').style.flexBasis = `${(layout.upperRatio * 100).toFixed(2)}%`;
    }
    if (Number.isFinite(layout.extWidth) && layout.extWidth >= 280 && layout.extWidth <= 700) {
      $('.extension-panel').style.flexBasis = `${Math.round(layout.extWidth)}px`;
    }
  }

  function resetSplitLayout() {
    $('#upper-panes').style.flexBasis = '';
    $('.extension-panel').style.flexBasis = '';
    F.saveStorage(STORAGE_LAYOUT_KEY, {});
    requestAnimationFrame(() => {
      state.treebox?.resize();
      views.renderDirectoryRows();
      views.renderExtensions();
    });
    showToast('Panel layout reset', 1600);
  }

  function bindSplitters() {
    const hSplitter = $('#h-splitter');
    const vSplitter = $('#v-splitter');
    const workspace = $('#workspace');
    const upperPanes = $('#upper-panes');
    const extPanel = $('.extension-panel');

    hSplitter.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      hSplitter.classList.add('dragging');
      document.body.classList.add('resizing-row');
      hSplitter.setPointerCapture(event.pointerId);
      const rect = workspace.getBoundingClientRect();
      const onMove = (e) => {
        const available = Math.max(1, rect.height - 14);
        const clamped = Math.max(190, Math.min(available - 210, e.clientY - rect.top - 7));
        upperPanes.style.flexBasis = `${((clamped / available) * 100).toFixed(2)}%`;
        views.renderDirectoryRows();
        views.renderExtensions();
        state.treebox?.resize();
      };
      const onUp = () => {
        hSplitter.classList.remove('dragging');
        document.body.classList.remove('resizing-row');
        hSplitter.removeEventListener('pointermove', onMove);
        hSplitter.removeEventListener('pointerup', onUp);
        hSplitter.removeEventListener('pointercancel', onUp);
        const ratio = upperPanes.getBoundingClientRect().height / Math.max(1, workspace.getBoundingClientRect().height - 14);
        F.saveStorage(STORAGE_LAYOUT_KEY, { ...F.loadStorage(STORAGE_LAYOUT_KEY, {}), upperRatio: ratio });
        state.treebox?.resize();
      };
      hSplitter.addEventListener('pointermove', onMove);
      hSplitter.addEventListener('pointerup', onUp);
      hSplitter.addEventListener('pointercancel', onUp);
    });
    hSplitter.addEventListener('dblclick', resetSplitLayout);

    vSplitter.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      vSplitter.classList.add('dragging');
      document.body.classList.add('resizing-col');
      vSplitter.setPointerCapture(event.pointerId);
      const rect = upperPanes.getBoundingClientRect();
      const onMove = (e) => {
        const clamped = Math.max(280, Math.min(rect.width - 370, rect.right - e.clientX - 4));
        extPanel.style.flexBasis = `${Math.round(clamped)}px`;
        views.renderDirectoryRows();
        views.renderExtensions();
      };
      const onUp = () => {
        vSplitter.classList.remove('dragging');
        document.body.classList.remove('resizing-col');
        vSplitter.removeEventListener('pointermove', onMove);
        vSplitter.removeEventListener('pointerup', onUp);
        vSplitter.removeEventListener('pointercancel', onUp);
        F.saveStorage(STORAGE_LAYOUT_KEY, { ...F.loadStorage(STORAGE_LAYOUT_KEY, {}), extWidth: extPanel.getBoundingClientRect().width });
      };
      vSplitter.addEventListener('pointermove', onMove);
      vSplitter.addEventListener('pointerup', onUp);
      vSplitter.addEventListener('pointercancel', onUp);
    });
    vSplitter.addEventListener('dblclick', resetSplitLayout);
  }

  function bindEvents() {
    $('#open-button').addEventListener('click', chooseDirectory);
    $('#empty-open-button').addEventListener('click', chooseDirectory);
    $('#refresh-button').addEventListener('click', () => startScan());
    $('#stop-button').addEventListener('click', cancelScan);
    $('#up-button').addEventListener('click', parentDirectory);
    $('#scan-button').addEventListener('click', () => startScan($('#path-input').value));
    $('#roots-button').addEventListener('click', (e) => { e.stopPropagation(); toggleRootsPopover(); });
    $('#path-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); startScan(e.target.value); }
      e.stopPropagation();
    });
    $('#metric-allocated').addEventListener('click', () => setLogicalMetric(false));
    $('#metric-logical').addEventListener('click', () => setLogicalMetric(true));
    $('#all-files-tab').addEventListener('click', () => switchTab('all'));
    $('#largest-files-tab').addEventListener('click', () => switchTab('largest'));
    $('#zoom-out-button').addEventListener('click', () => state.treebox?.zoomOut());
    $('#zoom-in-button').addEventListener('click', () => selectDirectory(state.selectedId));
    $('#treemap-settings-button').addEventListener('click', (e) => { e.stopPropagation(); toggleOptions(); });
    $('#reset-options-button').addEventListener('click', resetSettings);
    $('#clear-selection').addEventListener('click', clearHighlight);
    $('#selection-path').addEventListener('click', () => copyPath($('#selection-path').textContent));
    $('#shortcuts-button').addEventListener('click', openShortcutsModal);
    $('#shortcuts-close').addEventListener('click', closeShortcutsModal);
    $('#shortcuts-modal').addEventListener('click', (e) => { if (e.target === $('#shortcuts-modal')) closeShortcutsModal(); });

    // Inline quick filters
    $('#tree-filter-input').addEventListener('input', (e) => {
      state.treeQuery = e.target.value;
      $('#tree-filter-clear').classList.toggle('hidden', !state.treeQuery);
      if (state.currentTab === 'largest') views.renderLargest();
      else { $('#directory-scroll').scrollTop = 0; views.renderDirectoryRows(); }
    });
    $('#tree-filter-input').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.treeQuery) {
        e.preventDefault();
        state.treeQuery = '';
        e.target.value = '';
        $('#tree-filter-clear').classList.add('hidden');
        if (state.currentTab === 'largest') views.renderLargest();
        else views.renderDirectoryRows();
      }
      e.stopPropagation();
    });
    $('#tree-filter-clear').addEventListener('click', () => {
      state.treeQuery = '';
      $('#tree-filter-input').value = '';
      $('#tree-filter-clear').classList.add('hidden');
      if (state.currentTab === 'largest') views.renderLargest();
      else views.renderDirectoryRows();
      $('#tree-filter-input').focus();
    });

    $('#extension-filter-input').addEventListener('input', (e) => {
      state.extensionQuery = e.target.value;
      $('#extension-filter-clear').classList.toggle('hidden', !state.extensionQuery);
      $('#extension-scroll').scrollTop = 0;
      views.renderExtensions();
    });
    $('#extension-filter-input').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.extensionQuery) {
        e.preventDefault();
        state.extensionQuery = '';
        e.target.value = '';
        $('#extension-filter-clear').classList.add('hidden');
        views.renderExtensions();
      }
      e.stopPropagation();
    });
    $('#extension-filter-clear').addEventListener('click', () => {
      state.extensionQuery = '';
      $('#extension-filter-input').value = '';
      $('#extension-filter-clear').classList.add('hidden');
      views.renderExtensions();
      $('#extension-filter-input').focus();
    });

    $('#extension-bar').addEventListener('click', (e) => {
      const seg = e.target.closest('[data-bar-ext]');
      if (seg) selectExtension(seg.dataset.barExt);
    });
    $('#extension-detail').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-detail-action]');
      if (!btn) return;
      if (btn.dataset.detailAction === 'reveal') revealSelected();
      else if (btn.dataset.detailAction === 'copy') copyPath(selectedNode()?.path);
      else if (btn.dataset.detailAction === 'largest') switchTab('largest');
    });
    $('#breadcrumb').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-breadcrumb]');
      if (btn) selectDirectory(Number(btn.dataset.breadcrumb));
    });

    // Directory table
    $('#directory-rows').addEventListener('click', (e) => {
      const toggle = e.target.closest('[data-toggle]');
      if (toggle) {
        e.stopPropagation();
        const id = Number(toggle.dataset.toggle);
        if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
        views.renderDirectoryRows();
        return;
      }
      const row = e.target.closest('[data-id]');
      if (row) selectDirectory(Number(row.dataset.id));
    });
    $('#directory-rows').addEventListener('dblclick', (e) => {
      const row = e.target.closest('[data-id]');
      if (!row) return;
      const id = Number(row.dataset.id);
      if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
      views.renderDirectoryRows();
    });
    $('#directory-rows').addEventListener('contextmenu', (e) => {
      const row = e.target.closest('[data-id]');
      if (!row) return;
      e.preventDefault();
      const id = Number(row.dataset.id);
      const node = state.nodes.get(id);
      if (!node) return;
      selectDirectory(id, { zoom: false });
      const expanded = state.expanded.has(id);
      const hasChildren = visibleChildren(node).length > 0;
      const item = state.treeItems.get(id);
      const menuItems = [
        { heading: node.name },
        { label: 'Zoom into treemap', icon: 'zoom-in', disabled: !(item?.children?.length), action: () => selectDirectory(id) },
        { label: 'Scan folder as root', icon: 'scan-search', disabled: node.id === state.rootId, action: () => startScan(node.path) }
      ];
      if (!state.treeQuery.trim()) {
        menuItems.push(
          { divider: true },
          { label: expanded ? 'Collapse folder' : 'Expand folder', icon: expanded ? 'minimize-2' : 'maximize-2', disabled: !hasChildren, action: () => { if (expanded) state.expanded.delete(id); else state.expanded.add(id); views.renderDirectoryRows(); } },
          { label: 'Expand subtree', icon: 'layers', disabled: !hasChildren, action: () => expandSubtree(id, 3) }
        );
      }
      menuItems.push(
        { divider: true },
        { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(node.path).catch((err) => showToast(err.message)) },
        { label: 'Open folder', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(node.path).then((err) => { if (err) showToast(err); }) },
        { label: 'Copy full path', icon: 'copy', shortcut: 'Ctrl+C', action: () => copyPath(node.path) }
      );
      showContextMenu(e.clientX, e.clientY, menuItems);
    });
    $('#directory-scroll').addEventListener('scroll', () => views.renderDirectoryRows(), { passive: true });

    // Extension table
    $('#extension-rows').addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.pointerType === 'touch') return;
      const row = e.target.closest('[data-extension]');
      if (!row) return;
      e.preventDefault();
      selectExtension(row.dataset.extension);
    });
    $('#extension-rows').addEventListener('click', (e) => {
      const row = e.target.closest('[data-extension]');
      if (row) selectExtension(row.dataset.extension);
    });
    $('#extension-rows').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('[data-extension]');
      if (!row) return;
      e.preventDefault();
      selectExtension(row.dataset.extension);
    });
    $('#extension-rows').addEventListener('contextmenu', (e) => {
      const row = e.target.closest('[data-extension]');
      if (!row) return;
      e.preventDefault();
      const ext = row.dataset.extension;
      const active = state.highlightExtension === ext;
      showContextMenu(e.clientX, e.clientY, [
        { heading: F.displayExtension(ext) },
        { label: active ? 'Clear extension filter' : `Filter by ${F.displayExtension(ext)}`, icon: active ? 'eraser' : 'filter', action: () => selectExtension(ext, true) },
        { label: `Show largest ${F.displayExtension(ext)} files`, icon: 'list-ordered', action: () => { if (!active) selectExtension(ext, false); switchTab('largest'); } }
      ]);
    });
    $('#extension-scroll').addEventListener('scroll', () => views.renderExtensions(), { passive: true });

    // Largest files table
    $('#largest-rows').addEventListener('click', (e) => {
      const row = e.target.closest('[data-path]');
      if (!row) return;
      state.selectedLargestPath = row.dataset.path;
      views.renderLargest();
      const sep = Math.max(row.dataset.path.lastIndexOf('/'), row.dataset.path.lastIndexOf('\\'));
      const id = state.nodePaths.get(row.dataset.path.slice(0, sep));
      if (id !== undefined) selectDirectory(id, { keepExtension: true });
      selectExtension(row.dataset.extension, false);
    });
    $('#largest-rows').addEventListener('dblclick', (e) => {
      const row = e.target.closest('[data-path]');
      if (!row) return;
      if (isRemote()) copyPath(row.dataset.path, 'Remote path');
      else window.diskScope.open(row.dataset.path).then((err) => { if (err) showToast(err); });
    });
    $('#largest-rows').addEventListener('contextmenu', (e) => {
      const row = e.target.closest('[data-path]');
      if (!row) return;
      e.preventDefault();
      const filePath = row.dataset.path;
      const ext = row.dataset.extension;
      state.selectedLargestPath = filePath;
      views.renderLargest();
      const sep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
      const parentId = state.nodePaths.get(filePath.slice(0, sep));
      showContextMenu(e.clientX, e.clientY, [
        { heading: filePath.slice(sep + 1) },
        { label: 'Open file', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(filePath).then((err) => { if (err) showToast(err); }) },
        { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(filePath).catch((err) => showToast(err.message)) },
        { divider: true },
        { label: 'Locate parent folder', icon: 'folder-tree', disabled: parentId === undefined, action: () => { switchTab('all'); if (parentId !== undefined) selectDirectory(parentId); } },
        { label: `Filter by ${F.displayExtension(ext)}`, icon: 'filter', action: () => selectExtension(ext, false) },
        { divider: true },
        { label: 'Copy full path', icon: 'copy', action: () => copyPath(filePath) }
      ]);
    });

    // Sortable headers
    document.querySelectorAll('[data-sort]').forEach((btn) => btn.addEventListener('click', () => {
      const key = btn.dataset.sort;
      if (state.sortKey === key) state.sortAscending = !state.sortAscending;
      else { state.sortKey = key; state.sortAscending = key === 'name'; }
      views.renderDirectoryRows();
    }));
    document.querySelectorAll('[data-largest-sort]').forEach((btn) => btn.addEventListener('click', () => {
      const key = btn.dataset.largestSort;
      if (state.largestSortKey === key) state.largestSortAscending = !state.largestSortAscending;
      else { state.largestSortKey = key; state.largestSortAscending = key === 'name' || key === 'folder' || key === 'extension'; }
      views.renderLargest();
    }));
    document.querySelectorAll('[data-ext-sort]').forEach((btn) => btn.addEventListener('click', () => {
      const key = btn.dataset.extSort;
      if (state.extSortKey === key) state.extSortAscending = !state.extSortAscending;
      else { state.extSortKey = key; state.extSortAscending = key === 'extension'; }
      views.sortExtensions();
      views.renderExtensions();
    }));

    // Treemap settings
    $('#show-labels').addEventListener('change', (e) => { state.settings.labels = e.target.checked; treemap.applyStyleChange(); });
    $('#show-frames').addEventListener('change', (e) => { state.settings.frames = e.target.checked; treemap.applyStyleChange(); });
    $('#rounded-tiles').addEventListener('change', (e) => { state.settings.rounded = e.target.checked; treemap.applyStyleChange(); });
    $('#skip-single-child').addEventListener('change', (e) => { state.settings.skipSingleChild = e.target.checked; treemap.applyStyleChange(); });
    $('#show-parts').addEventListener('change', (e) => { state.settings.showParts = e.target.checked; persistSettings(); treemap.scheduleBuild(true); });
    $('#use-logical').addEventListener('change', (e) => setLogicalMetric(e.target.checked));
    $('#max-depth').addEventListener('change', (e) => { state.settings.maxDepth = Number(e.target.value); persistSettings(); treemap.scheduleBuild(true); });

    // Top menu bar & click-away dismissal
    document.querySelectorAll('.menu-button').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); openMenu(btn); });
      btn.addEventListener('pointerenter', () => { if (!$('#menu-popover').classList.contains('hidden')) openMenu(btn); });
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#menu-popover')) closeMenus();
      if (!e.target.closest('#context-menu')) closeContextMenu();
      if (!e.target.closest('#roots-popover') && !e.target.closest('#roots-button')) closeRootsPopover();
      if (!e.target.closest('#treemap-options') && !e.target.closest('#treemap-settings-button')) closeOptionsPopover();
      if (!e.target.closest('#connection-popover') && !e.target.closest('#connect-button')) closeConnectionPopover();
    });

    // Global keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); remote.openConnectModal(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); chooseDirectory(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#tree-filter-input').focus(); $('#tree-filter-input').select(); return; }
      if (e.key === 'F5') { e.preventDefault(); startScan(); return; }
      if (e.ctrlKey && e.key === '.') { e.preventDefault(); cancelScan(); return; }
      if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); parentDirectory(); return; }
      if (e.key === 'Escape') {
        if (!$('#connect-modal').classList.contains('hidden')) { remote.closeConnectModal(); e.preventDefault(); return; }
        if (!$('#remote-browse-modal').classList.contains('hidden')) { remote.closeBrowseModal(); e.preventDefault(); return; }
        if (!$('#shortcuts-modal').classList.contains('hidden')) { closeShortcutsModal(); e.preventDefault(); return; }
        const anyPopoverOpen = !$('#menu-popover').classList.contains('hidden')
          || !$('#treemap-options').classList.contains('hidden')
          || !$('#connection-popover').classList.contains('hidden')
          || !$('#context-menu').classList.contains('hidden')
          || !$('#roots-popover').classList.contains('hidden');
        if (anyPopoverOpen) { closeAllPopovers(); e.preventDefault(); return; }
      }
      if (e.target.closest('canvas, input, button, select, textarea')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
        const node = selectedNode();
        if (node) { e.preventDefault(); copyPath(node.path); return; }
      }
      if (e.key === '?') { e.preventDefault(); openShortcutsModal(); return; }
      if (e.key === 'Escape' || e.key === 'Backspace') { state.treebox?.zoomOut(); return; }
      const idx = state.visibleRows.findIndex((n) => n.id === state.selectedId);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = state.visibleRows[idx + (e.key === 'ArrowDown' ? 1 : -1)];
        if (next) selectDirectory(next.id, { zoom: false });
        views.revealSelectionInTree();
      } else if (e.key === 'ArrowRight' && state.selectedId !== null) {
        e.preventDefault();
        const node = selectedNode();
        if (!state.expanded.has(node.id)) state.expanded.add(node.id);
        else if (node.children.length) selectDirectory(node.children[0], { zoom: false });
        views.renderDirectoryRows();
      } else if (e.key === 'ArrowLeft' && state.selectedId !== null) {
        e.preventDefault();
        const node = selectedNode();
        if (state.expanded.has(node.id)) state.expanded.delete(node.id);
        else if (node.parentId !== null) selectDirectory(node.parentId, { zoom: false });
        views.renderDirectoryRows();
      } else if (e.key === 'Enter' && state.selectedId !== null) {
        e.preventDefault();
        selectDirectory(state.selectedId);
      }
    });

    window.addEventListener('resize', () => {
      views.renderDirectoryRows();
      views.renderExtensions();
    });

    treemap.bindEvents();
    remote.bindEvents();
    bindSplitters();
  }

  async function updateMemory() {
    try {
      const metrics = await window.diskScope.getMetrics();
      $('#memory-usage').textContent = `Memory ${F.formatBytes(metrics.memory)}`;
    } catch { /* Ignore transient metrics unavailability. */ }
  }

  async function initialize() {
    const savedSettings = F.loadStorage(STORAGE_SETTINGS_KEY, null);
    if (savedSettings && typeof savedSettings === 'object') {
      state.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
    }
    const savedRecents = F.loadStorage(STORAGE_RECENTS_KEY, []);
    if (Array.isArray(savedRecents)) state.recents = savedRecents.filter((e) => typeof e === 'string').slice(0, 6);

    applySavedLayout();
    syncSettingsInputs();
    // Convert static HTML <i data-lucide> icons once on startup; dynamic DOM uses cached F.iconSvg().
    if (window.lucide) window.lucide.createIcons({ attrs: { 'aria-hidden': 'true' } });
    bindEvents();

    window.diskScope.onScanBatch(applyBatch);
    window.diskScope.onScanState(onScanState);
    window.diskScope.onConnectionState(async (event) => {
      if (event.status === 'disconnected') {
        state.scanning = false;
        $('#stop-button').disabled = true;
        $('#refresh-button').disabled = false;
        $('#scan-overlay').classList.add('hidden');
        state.mode = 'local';
        state.connection = event.connection || { mode: 'local' };
        remote.applyConnectionUi();
        setStatus('Disconnected', 'circle-alert', 'warn');
        showToast(`${event.reason || 'Remote host disconnected.'} Switched back to Local mode.`, 5000);
        try {
          const initial = await window.diskScope.getInitialState();
          await applyBackendSession(initial, initial.connection);
        } catch {}
      }
    });

    try {
      const initial = await window.diskScope.getInitialState();
      state.screenshotMode = initial.screenshotMode;
      if (state.screenshotMode) {
        // Fallback cap in case a huge directory takes longer than expected.
        setTimeout(() => notifyScreenshotWhenSettled(), 15000);
      }
      await applyBackendSession(initial, initial.connection);
      updateMemory();
      setInterval(updateMemory, 5000);
    } catch (error) {
      setStatus('Startup error', 'circle-alert', 'error');
      showToast(error.message, 10000);
      notifyScreenshotWhenSettled();
    }
  }

  initialize();
})();
