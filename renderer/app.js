'use strict';

(() => {
  const F = window.DiskScopeFormat;
  const $ = (selector) => document.querySelector(selector);
  const STORAGE_SETTINGS_KEY = 'diskscope.settings.v2';
  const STORAGE_LAYOUT_KEY = 'diskscope.layout.v2';
  const STORAGE_RECENTS_KEY = 'diskscope.recents.v1';
  const DEFAULT_SETTINGS = { logical: false };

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
    nextSyntheticNodeId: 1,
    rootId: null,
    expanded: new Set(),
    dirFiles: new Map(),
    dirFilesLoading: new Set(),
    selectedId: null,
    selectedKey: null,
    selectedKeys: new Set(),
    selectionAnchorKey: null,
    selectedLargestPath: null,
    selectedLargestPaths: new Set(),
    largestAnchorPath: null,
    visibleLargestFiles: [],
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
    visibleExtensionRows: [],
    hoveredDirKey: null,
    hoveredExtKey: null,
    dirInteractUntil: 0,
    extInteractUntil: 0,
    lastDirSortAt: 0,
    lastExtSortAt: 0,
    liveDirOrder: new Map(),
    liveExtOrder: [],
    treebox: null,
    treeItems: new Map(),
    activeTreeNodeId: null,
    pendingZoomNodeId: null,
    canZoomOut: false,
    hoverItem: null,
    pointerInTreemap: false,
    pointerDragging: false,
    pointerPos: { x: 0, y: 0 },
    pointerClientPos: { x: 0, y: 0 },
    treeBuildTimer: null,
    treeDirty: false,
    uiTimer: null,
    columns: null,
    pendingDeleteItems: [],
    deleting: false,
    staged: new Map(),
    stagingQuery: '',
    stagingSort: 'size',
    stagingConfirming: false,
    stagingDeleting: false,
    refreshingNodes: new Set(),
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

  function copySelectedPaths() {
    const items = getSelectedItems();
    if (!items.length) return;
    if (items.length === 1) copyPath(items[0].path);
    else copyPath(items.map((item) => item.path).join('\n'), `${items.length} paths`);
  }

  function persistSettings() {
    F.saveStorage(STORAGE_SETTINGS_KEY, { logical: Boolean(state.settings.logical) });
  }

  function setStatus(text, icon, tone = 'ok') {
    $('#status-text').textContent = text;
    const container = $('#status-icon');
    container.className = `status-icon${tone === 'busy' ? ' is-busy' : tone === 'warn' ? ' is-warn' : tone === 'error' ? ' is-error' : ''}`;
    container.innerHTML = F.iconSvg(icon);
  }

  function findFileMetadata(filePath) {
    for (const files of state.dirFiles.values()) {
      const hit = files.find((f) => f.path === filePath);
      if (hit) return hit;
    }
    const fromLargest = state.largest.find((f) => f.path === filePath);
    if (fromLargest) return fromLargest;
    for (const files of state.largestByExtension.values()) {
      const hit = files.find((f) => f.path === filePath);
      if (hit) return hit;
    }
    return null;
  }

  function itemFromDirEntry(entry) {
    if (!entry) return null;
    if (entry.kind === 'dir') {
      const node = entry.node || state.nodes.get(entry.id);
      if (!node) return null;
      return {
        kind: 'dir',
        key: `dir:${node.id}`,
        id: node.id,
        name: node.name,
        path: node.path,
        size: nodeSize(node),
        fullSize: node[metric()] || 0,
        logical: node.logical || 0,
        physical: node.physical || 0,
        fileCount: node.fileCount || 0,
        isRoot: node.id === state.rootId
      };
    }
    const file = entry.file;
    if (!file) return null;
    return {
      kind: 'file',
      key: `file:${file.path}`,
      parentId: entry.parentId,
      name: file.name,
      path: file.path,
      extension: file.extension || F.EMPTY_EXTENSION,
      size: file[metric()] || 0,
      logical: file.logical || 0,
      physical: file.physical || 0,
      isRoot: false
    };
  }

  function itemFromKey(key) {
    if (!key) return null;
    if (key.startsWith('dir:')) {
      const id = Number(key.slice(4));
      const node = state.nodes.get(id);
      return node ? itemFromDirEntry({ kind: 'dir', id, node }) : null;
    }
    if (key.startsWith('file:')) {
      const filePath = key.slice(5);
      const visible = state.visibleRows.find((r) => r.key === key);
      if (visible) return itemFromDirEntry(visible);
      const file = findFileMetadata(filePath);
      if (!file) return null;
      return {
        kind: 'file',
        key,
        parentId: state.nodePaths.get(F.parentPathOf(filePath)) ?? null,
        name: file.name,
        path: file.path,
        extension: file.extension || F.EMPTY_EXTENSION,
        size: file[metric()] || 0,
        logical: file.logical || 0,
        physical: file.physical || 0,
        isRoot: false
      };
    }
    return null;
  }

  function itemFromLargestFile(file) {
    if (!file) return null;
    return {
      kind: 'file',
      key: `file:${file.path}`,
      parentId: state.nodePaths.get(F.parentPathOf(file.path)) ?? null,
      name: file.name,
      path: file.path,
      extension: file.extension || F.EMPTY_EXTENSION,
      size: file[metric()] || 0,
      logical: file.logical || 0,
      physical: file.physical || 0,
      isRoot: false
    };
  }

  function getSelectedItems() {
    if (state.currentTab === 'largest') {
      const items = [];
      for (const filePath of state.selectedLargestPaths) {
        const file = state.visibleLargestFiles.find((f) => f.path === filePath) || findFileMetadata(filePath);
        if (file) items.push(itemFromLargestFile(file));
      }
      return items;
    }
    const items = [];
    for (const key of state.selectedKeys) {
      const item = itemFromKey(key);
      if (item) items.push(item);
    }
    return items;
  }

  function getRemovableTargets(rawItems = getSelectedItems()) {
    const eligible = rawItems.filter((item) => item?.path && !item.isRoot && item.path !== state.directory);
    return F.pruneNestedItems(eligible);
  }

  function updateSelectionStatusBar() {
    const el = $('#selection-path');
    const items = getSelectedItems();
    if (items.length > 1) {
      const pruned = F.pruneNestedItems(items);
      const total = pruned.reduce((sum, item) => sum + (item.size || 0), 0);
      el.textContent = `${items.length} items selected (${F.formatBytes(total)})`;
      el.title = 'Click to copy all selected paths';
      return;
    }
    if (items.length === 1) {
      el.textContent = items[0].path;
      el.title = `${items[0].path} — click to copy`;
      return;
    }
    const node = selectedNode();
    el.textContent = node ? node.path : '';
    el.title = node ? `${node.path} — click to copy` : '';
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
    getSelectedItems,
    getRemovableTargets,
    getStagingStatus: (...args) => getStagingStatus(...args),
    stageItems: (...args) => stageItems(...args),
    unstagePaths: (...args) => unstagePaths(...args),
    selectDirectory: (...args) => selectDirectory(...args),
    selectExtension: (...args) => selectExtension(...args),
    startScan: (...args) => startScan(...args),
    refreshSubtree: (...args) => refreshSubtree(...args),
    promptDeleteItems: (...args) => promptDeleteItems(...args),
    applyBackendSession: (...args) => applyBackendSession(...args),
    updateToolbarControls: () => updateToolbarControls(),
    closeAllPopovers: () => closeAllPopovers(),
    showContextMenu: (...args) => showContextMenu(...args)
  };

  treemap = window.DiskScopeTreemap.createTreemapController(ctx);
  views = window.DiskScopeViews.createViewsController(ctx);
  remote = window.DiskScopeRemote.createRemoteController(ctx);

  function canZoomInSelection() {
    const selectedItem = state.treeItems.get(state.selectedId);
    return Boolean(
      state.treebox
      && selectedItem?.children?.length
      && state.selectedId !== state.activeTreeNodeId
    );
  }

  function updateToolbarControls() {
    $('#up-button').disabled = !F.parentPathOf(state.directory);
    $('#zoom-out-button').disabled = !state.canZoomOut;
    $('#zoom-in-button').disabled = !canZoomInSelection();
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
      views.sortExtensions(immediate);
      views.renderDirectoryRows({ anchorScroll: true });
      views.renderExtensions({ anchorScroll: true });
      views.updateSelectionDetail();
      updateSelectionStatusBar();
      updateStatus();
      updateToolbarControls();
    };
    if (immediate) {
      clearTimeout(state.uiTimer);
      update();
      return;
    }
    if (!state.uiTimer) state.uiTimer = setTimeout(update, 220);
  }

  function selectDirectory(id, options = {}) {
    if (!state.nodes.has(id)) return;
    const key = `dir:${id}`;
    state.selectedId = id;
    state.selectedKey = key;
    state.selectedKeys = new Set([key]);
    state.selectionAnchorKey = key;
    views.expandAncestors(id);
    views.renderDirectoryRows();
    views.revealSelectionInTree();
    views.renderExtensions();
    views.updateSelectionDetail();
    updateSelectionStatusBar();
    if (options.zoom !== false) {
      treemap.renderBreadcrumb(id);
      const item = state.treeItems.get(id);
      if (state.treebox && id === state.rootId) {
        state.pendingZoomNodeId = null;
        state.treebox.zoomTo(null).catch(() => {});
      } else if (state.treebox && item?.children?.length) {
        state.pendingZoomNodeId = id;
        state.treebox.zoomTo(item).catch(() => { state.pendingZoomNodeId = null; });
      }
    } else if (options.updateBreadcrumb) {
      treemap.renderBreadcrumb(id);
    }
    updateToolbarControls();
  }

  function applyMultiSelect({ orderedKeys, selectedSet, anchorKey, targetKey, shift, toggle }) {
    if (shift && anchorKey) {
      const anchorIdx = orderedKeys.indexOf(anchorKey);
      const targetIdx = orderedKeys.indexOf(targetKey);
      if (anchorIdx >= 0 && targetIdx >= 0) {
        const start = Math.min(anchorIdx, targetIdx);
        const end = Math.max(anchorIdx, targetIdx);
        if (!toggle) selectedSet.clear();
        for (let i = start; i <= end; i += 1) selectedSet.add(orderedKeys[i]);
        return { focusedKey: targetKey, anchorKey };
      }
    }
    if (toggle) {
      let focusedKey = targetKey;
      if (selectedSet.has(targetKey) && selectedSet.size > 1) {
        selectedSet.delete(targetKey);
        const remaining = [...selectedSet];
        focusedKey = remaining[remaining.length - 1] || null;
      } else {
        selectedSet.add(targetKey);
      }
      return { focusedKey, anchorKey: targetKey };
    }
    selectedSet.clear();
    selectedSet.add(targetKey);
    return { focusedKey: targetKey, anchorKey: targetKey };
  }

  function selectDirectoryRowEntry(entry, event = {}) {
    if (!entry) return;
    const shift = Boolean(event.shiftKey);
    const toggle = Boolean(event.ctrlKey || event.metaKey);

    if (!shift && !toggle && entry.kind === 'dir') {
      selectDirectory(entry.id, { zoom: event.zoom !== false });
      return;
    }

    const res = applyMultiSelect({
      orderedKeys: state.visibleRows.map((r) => r.key),
      selectedSet: state.selectedKeys,
      anchorKey: state.selectionAnchorKey,
      targetKey: entry.key,
      shift,
      toggle
    });
    state.selectedKey = res.focusedKey;
    state.selectionAnchorKey = res.anchorKey;
    const focused = state.visibleRows.find((r) => r.key === state.selectedKey) || entry;
    state.selectedId = focused.kind === 'dir' ? focused.id : focused.parentId;
    views.renderDirectoryRows();
    views.updateSelectionDetail();
    updateSelectionStatusBar();
    updateToolbarControls();
  }

  function selectLargestRowPath(filePath, event = {}) {
    if (!filePath) return;
    const res = applyMultiSelect({
      orderedKeys: state.visibleLargestFiles.map((f) => f.path),
      selectedSet: state.selectedLargestPaths,
      anchorKey: state.largestAnchorPath,
      targetKey: filePath,
      shift: Boolean(event.shiftKey),
      toggle: Boolean(event.ctrlKey || event.metaKey)
    });
    state.selectedLargestPath = res.focusedKey;
    state.largestAnchorPath = res.anchorKey;
    views.renderLargest();
    views.updateSelectionDetail();
    updateSelectionStatusBar();
  }

  function selectAllVisible() {
    if (state.currentTab === 'largest') {
      if (!state.visibleLargestFiles.length) return;
      state.selectedLargestPaths = new Set(state.visibleLargestFiles.map((f) => f.path));
      state.selectedLargestPath = state.visibleLargestFiles[0].path;
      state.largestAnchorPath = state.visibleLargestFiles[0].path;
      views.renderLargest();
      views.updateSelectionDetail();
      updateSelectionStatusBar();
      return;
    }
    if (!state.visibleRows.length) return;
    const selectable = state.visibleRows.filter((row) => !(row.kind === 'dir' && row.id === state.rootId));
    const list = selectable.length ? selectable : state.visibleRows;
    state.selectedKeys = new Set(list.map((r) => r.key));
    state.selectedKey = list[0].key;
    state.selectionAnchorKey = list[0].key;
    views.renderDirectoryRows();
    views.updateSelectionDetail();
    updateSelectionStatusBar();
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

  // Economical tree mutation helpers (used by direct delete & subtree refresh)
  function subtractExtensionGroup(targetMap, ext, logical, physical, count) {
    const group = targetMap.get(ext);
    if (!group) return;
    group.logical = Math.max(0, group.logical - logical);
    group.physical = Math.max(0, group.physical - physical);
    group.count = Math.max(0, group.count - count);
    if (group.count <= 0) targetMap.delete(ext);
  }

  function recomputeDominantForAncestors(ancestorIds) {
    const ordered = [...ancestorIds]
      .map((id) => state.nodes.get(id))
      .filter(Boolean)
      .sort((a, b) => b.depth - a.depth);
    for (const node of ordered) {
      let bestExt = F.EMPTY_EXTENSION;
      let bestLogical = 0;
      let bestPhysical = 0;
      for (const g of node.extensions || []) {
        if ((g.logical || 0) > bestLogical) {
          bestExt = g.extension;
          bestLogical = g.logical || 0;
          bestPhysical = g.physical || 0;
        }
      }
      for (const childId of node.children) {
        const child = state.nodes.get(childId);
        if (child && (child.dominantLogical || 0) > bestLogical) {
          bestExt = child.dominantExtension || F.EMPTY_EXTENSION;
          bestLogical = child.dominantLogical || 0;
          bestPhysical = child.dominantPhysical || 0;
        }
      }
      node.dominantExtension = bestExt;
      node.dominantLogical = bestLogical;
      node.dominantPhysical = bestPhysical;
    }
  }

  function collectSubtreeNodes(rootNode) {
    const result = [];
    const stack = [rootNode];
    while (stack.length) {
      const current = stack.pop();
      if (!current) continue;
      result.push(current);
      for (const childId of current.children) {
        const child = state.nodes.get(childId);
        if (child) stack.push(child);
      }
    }
    return result;
  }

  function repairActiveAndSelection(fallbackNodeId) {
    // Repair active treemap zoom node
    if (state.activeTreeNodeId !== null && !state.nodes.has(state.activeTreeNodeId)) {
      state.activeTreeNodeId = state.nodes.has(fallbackNodeId) ? fallbackNodeId : state.rootId;
    }
    // Repair directory/file multi-selection
    const keptKeys = new Set();
    for (const key of state.selectedKeys) {
      if (key.startsWith('dir:')) {
        if (state.nodes.has(Number(key.slice(4)))) keptKeys.add(key);
      } else if (key.startsWith('file:')) {
        const filePath = key.slice(5);
        const parentId = state.nodePaths.get(F.parentPathOf(filePath));
        const cached = parentId !== undefined ? state.dirFiles.get(parentId) : null;
        if (cached && cached.some((f) => f.path === filePath)) keptKeys.add(key);
      }
    }
    state.selectedKeys = keptKeys;
    if (!state.selectedKeys.size && state.rootId !== null) {
      const fallback = state.nodes.has(fallbackNodeId) ? fallbackNodeId : state.rootId;
      const key = `dir:${fallback}`;
      state.selectedKeys.add(key);
      state.selectedKey = key;
      state.selectedId = fallback;
      state.selectionAnchorKey = key;
    } else {
      if (!state.selectedKeys.has(state.selectedKey)) {
        state.selectedKey = [...state.selectedKeys][0] || null;
      }
      if (!state.selectedKeys.has(state.selectionAnchorKey)) {
        state.selectionAnchorKey = state.selectedKey;
      }
      if (state.selectedKey?.startsWith('dir:')) state.selectedId = Number(state.selectedKey.slice(4));
      else if (state.selectedKey?.startsWith('file:')) {
        state.selectedId = state.nodePaths.get(F.parentPathOf(state.selectedKey.slice(5))) ?? state.rootId;
      }
    }
    // Repair largest-file multi-selection
    const existingLargest = new Set([
      ...state.largest.map((f) => f.path),
      ...[...state.largestByExtension.values()].flat().map((f) => f.path)
    ]);
    for (const p of [...state.selectedLargestPaths]) {
      if (!existingLargest.has(p)) state.selectedLargestPaths.delete(p);
    }
    if (!state.selectedLargestPaths.has(state.selectedLargestPath)) {
      state.selectedLargestPath = [...state.selectedLargestPaths][0] || null;
    }
    if (!state.selectedLargestPaths.has(state.largestAnchorPath)) {
      state.largestAnchorPath = state.selectedLargestPath;
    }
  }

  function finalizeTreeMutation(affectedAncestors, fallbackNodeId, { reloadFilteredLargest = false, reloadDirIds = [] } = {}) {
    recomputeDominantForAncestors(affectedAncestors);
    if (state.highlightExtension) {
      if (!state.extensions.has(state.highlightExtension)) {
        state.highlightExtension = null;
        state.highlightTotals = null;
        views.updateViewLabels();
      } else {
        state.highlightTotals = views.calculateExtensionTotals(state.highlightExtension);
        if (reloadFilteredLargest) views.loadLargestFiles(state.highlightExtension);
      }
    }
    repairActiveAndSelection(fallbackNodeId);
    for (const id of reloadDirIds) views.ensureFilesLoaded(id);
    views.sortExtensions(true);
    views.renderDirectoryRows({ anchorScroll: true });
    views.renderExtensions({ anchorScroll: true });
    views.renderLargest();
    views.updateSelectionDetail();
    updateSelectionStatusBar();
    updateStatus();
    treemap.renderBreadcrumb(state.activeTreeNodeId);
    treemap.scheduleBuild(true);
    updateStagingButton();
    updateToolbarControls();
  }

  function applyDeletedPaths(deletedPaths, metaByPath = new Map()) {
    if (!deletedPaths.length) return 0;
    const affectedAncestors = new Set();
    let fallbackNodeId = state.rootId;
    let freedBytes = 0;
    const activeMetric = metric();

    for (const deletedPath of deletedPaths) {
      const dirId = state.nodePaths.get(deletedPath);
      if (dirId !== undefined) {
        const dirNode = state.nodes.get(dirId);
        if (!dirNode || dirId === state.rootId) continue;
        freedBytes += dirNode[activeMetric] || 0;
        const parentId = dirNode.parentId;
        if (parentId !== null) fallbackNodeId = parentId;
        const subtree = collectSubtreeNodes(dirNode);
        const removedDirCount = subtree.length;
        for (const sub of subtree) {
          for (const g of sub.extensions || []) {
            subtractExtensionGroup(state.extensions, g.extension, g.logical || 0, g.physical || 0, g.count || 0);
          }
          state.nodes.delete(sub.id);
          state.nodePaths.delete(sub.path);
          state.expanded.delete(sub.id);
          state.dirFiles.delete(sub.id);
        }
        const parent = state.nodes.get(parentId);
        if (parent) {
          parent.children = parent.children.filter((cid) => cid !== dirId);
        }
        let anc = parent;
        while (anc) {
          anc.logical = Math.max(0, (anc.logical || 0) - (dirNode.logical || 0));
          anc.physical = Math.max(0, (anc.physical || 0) - (dirNode.physical || 0));
          anc.fileCount = Math.max(0, (anc.fileCount || 0) - (dirNode.fileCount || 0));
          anc.directoryCount = Math.max(0, (anc.directoryCount || 0) - removedDirCount);
          affectedAncestors.add(anc.id);
          anc = state.nodes.get(anc.parentId);
        }
        state.progress.totalLogical = Math.max(0, state.progress.totalLogical - (dirNode.logical || 0));
        state.progress.totalPhysical = Math.max(0, state.progress.totalPhysical - (dirNode.physical || 0));
        state.progress.totalFiles = Math.max(0, state.progress.totalFiles - (dirNode.fileCount || 0));
        state.progress.totalDirectories = Math.max(0, state.progress.totalDirectories - removedDirCount);
      } else {
        const parentId = state.nodePaths.get(F.parentPathOf(deletedPath));
        const parentNode = parentId !== undefined ? state.nodes.get(parentId) : null;
        if (parentNode) fallbackNodeId = parentNode.id;
        let fileInfo = null;
        if (parentId !== undefined && state.dirFiles.has(parentId)) {
          const list = state.dirFiles.get(parentId);
          const idx = list.findIndex((f) => f.path === deletedPath);
          if (idx >= 0) {
            fileInfo = list[idx];
            list.splice(idx, 1);
          }
        }
        if (!fileInfo) fileInfo = metaByPath.get(deletedPath) || findFileMetadata(deletedPath);
        if (fileInfo) {
          const logical = fileInfo.logical || 0;
          const physical = fileInfo.physical || 0;
          const ext = fileInfo.extension || F.EMPTY_EXTENSION;
          freedBytes += fileInfo[activeMetric] || fileInfo.size || 0;
          subtractExtensionGroup(state.extensions, ext, logical, physical, 1);
          if (parentNode) {
            parentNode.ownLogical = Math.max(0, (parentNode.ownLogical || 0) - logical);
            parentNode.ownPhysical = Math.max(0, (parentNode.ownPhysical || 0) - physical);
            parentNode.ownFileCount = Math.max(0, (parentNode.ownFileCount || 0) - 1);
            if (Array.isArray(parentNode.extensions)) {
              const g = parentNode.extensions.find((entry) => entry.extension === ext);
              if (g) {
                g.logical = Math.max(0, (g.logical || 0) - logical);
                g.physical = Math.max(0, (g.physical || 0) - physical);
                g.count = Math.max(0, (g.count || 0) - 1);
                if (g.count <= 0) {
                  parentNode.extensions = parentNode.extensions.filter((entry) => entry.extension !== ext);
                }
              }
            }
            let anc = parentNode;
            while (anc) {
              anc.logical = Math.max(0, (anc.logical || 0) - logical);
              anc.physical = Math.max(0, (anc.physical || 0) - physical);
              anc.fileCount = Math.max(0, (anc.fileCount || 0) - 1);
              affectedAncestors.add(anc.id);
              anc = state.nodes.get(anc.parentId);
            }
          }
          state.progress.totalLogical = Math.max(0, state.progress.totalLogical - logical);
          state.progress.totalPhysical = Math.max(0, state.progress.totalPhysical - physical);
          state.progress.totalFiles = Math.max(0, state.progress.totalFiles - 1);
        }
      }
    }

    const isRemovedPath = (filePath) => deletedPaths.some((p) => F.isPathInside(filePath, p));
    state.largest = state.largest.filter((file) => !isRemovedPath(file.path));
    for (const [ext, files] of state.largestByExtension) {
      const kept = files.filter((file) => !isRemovedPath(file.path));
      if (kept.length) state.largestByExtension.set(ext, kept);
      else state.largestByExtension.delete(ext);
    }
    let stagedChanged = false;
    for (const stagedPath of [...state.staged.keys()]) {
      if (isRemovedPath(stagedPath)) {
        state.staged.delete(stagedPath);
        stagedChanged = true;
      }
    }
    if (stagedChanged) updateStagingButton();

    finalizeTreeMutation(affectedAncestors, fallbackNodeId);
    if (stagedChanged && !$('#staging-modal').classList.contains('hidden')) renderStagingModal();
    return freedBytes;
  }

  async function refreshSubtree(nodeId, options = {}) {
    const oldNode = state.nodes.get(nodeId);
    if (!oldNode || state.scanning || state.refreshingNodes.has(nodeId)) return;
    if (nodeId === state.rootId) {
      await startScan(oldNode.path);
      return;
    }

    const jobId = state.jobId;
    const targetPath = oldNode.path;
    const nodeName = oldNode.name;
    state.refreshingNodes.add(nodeId);
    if (!options.silent) setStatus(`Refreshing ${nodeName}…`, 'loader-circle', 'busy');

    try {
      const result = await window.diskScope.scanSubtree(targetPath, { directoryConcurrency: 16, statConcurrency: 64 });
      if (jobId !== state.jobId || !state.nodes.has(nodeId)) return;

      if (result.missing) {
        applyDeletedPaths([targetPath]);
        if (!options.silent) showToast(`“${nodeName}” no longer exists on disk and was removed from view.`, 3200);
        return;
      }
      if (!Array.isArray(result.nodes) || !result.nodes.length) return;

      const currentNode = state.nodes.get(nodeId);
      const parentId = currentNode.parentId;
      const baseDepth = currentNode.depth;
      const oldSubtree = collectSubtreeNodes(currentNode);
      const expandedPaths = new Set();
      for (const sub of oldSubtree) {
        if (state.expanded.has(sub.id)) expandedPaths.add(sub.path);
      }

      const oldLogical = currentNode.logical || 0;
      const oldPhysical = currentNode.physical || 0;
      const oldFileCount = currentNode.fileCount || 0;
      const oldDescendantDirs = oldSubtree.length - 1;

      for (const sub of oldSubtree) {
        for (const g of sub.extensions || []) {
          subtractExtensionGroup(state.extensions, g.extension, g.logical || 0, g.physical || 0, g.count || 0);
        }
        if (sub.id !== nodeId) {
          state.nodes.delete(sub.id);
          state.nodePaths.delete(sub.path);
          state.expanded.delete(sub.id);
        }
        state.dirFiles.delete(sub.id);
      }

      const freshNodes = result.nodes;
      const freshRoot = freshNodes[0];
      const idMap = new Map();
      idMap.set(freshRoot.id, nodeId);
      for (let i = 1; i < freshNodes.length; i += 1) {
        idMap.set(freshNodes[i].id, state.nextSyntheticNodeId++);
      }

      Object.assign(currentNode, freshRoot, {
        id: nodeId,
        parentId,
        depth: baseDepth,
        children: []
      });
      state.nodePaths.set(currentNode.path, nodeId);
      views.mergeExtensions(currentNode.extensions || []);

      const newlyExpandedIds = [];
      if (expandedPaths.has(currentNode.path)) {
        state.expanded.add(nodeId);
        newlyExpandedIds.push(nodeId);
      }

      for (let i = 1; i < freshNodes.length; i += 1) {
        const raw = freshNodes[i];
        const mappedId = idMap.get(raw.id);
        const mappedParentId = idMap.get(raw.parentId);
        const node = {
          ...raw,
          id: mappedId,
          parentId: mappedParentId,
          depth: baseDepth + raw.depth,
          children: []
        };
        state.nodes.set(mappedId, node);
        state.nodePaths.set(node.path, mappedId);
        state.nodes.get(mappedParentId)?.children.push(mappedId);
        views.mergeExtensions(node.extensions || []);
        if (expandedPaths.has(node.path)) {
          state.expanded.add(mappedId);
          newlyExpandedIds.push(mappedId);
        }
      }

      const newDescendantDirs = freshNodes.length - 1;
      const deltaLogical = (currentNode.logical || 0) - oldLogical;
      const deltaPhysical = (currentNode.physical || 0) - oldPhysical;
      const deltaFiles = (currentNode.fileCount || 0) - oldFileCount;
      const deltaDirs = newDescendantDirs - oldDescendantDirs;

      const affectedAncestors = new Set();
      let anc = state.nodes.get(parentId);
      while (anc) {
        anc.logical = Math.max(0, (anc.logical || 0) + deltaLogical);
        anc.physical = Math.max(0, (anc.physical || 0) + deltaPhysical);
        anc.fileCount = Math.max(0, (anc.fileCount || 0) + deltaFiles);
        anc.directoryCount = Math.max(0, (anc.directoryCount || 0) + deltaDirs);
        anc.lastModified = Math.max(anc.lastModified || 0, currentNode.lastModified || 0);
        affectedAncestors.add(anc.id);
        anc = state.nodes.get(anc.parentId);
      }
      state.progress.totalLogical = Math.max(0, state.progress.totalLogical + deltaLogical);
      state.progress.totalPhysical = Math.max(0, state.progress.totalPhysical + deltaPhysical);
      state.progress.totalFiles = Math.max(0, state.progress.totalFiles + deltaFiles);
      state.progress.totalDirectories = Math.max(0, state.progress.totalDirectories + deltaDirs);

      const keptLargest = state.largest.filter((file) => !F.isPathInside(file.path, targetPath));
      const seenLargest = new Set(keptLargest.map((f) => f.path));
      for (const file of result.largest || []) {
        if (file && !seenLargest.has(file.path)) {
          seenLargest.add(file.path);
          keptLargest.push(file);
        }
      }
      keptLargest.sort((a, b) => (b.logical || 0) - (a.logical || 0));
      state.largest = keptLargest.slice(0, 100);
      state.largestByExtension.clear();

      finalizeTreeMutation(affectedAncestors, nodeId, { reloadFilteredLargest: true, reloadDirIds: newlyExpandedIds });

      if (!options.silent) {
        showToast(`Refreshed “${currentNode.name}” · ${F.formatBytes(nodeSize(currentNode))} (${F.formatNumber(currentNode.fileCount)} files)`, 2600);
      }
    } catch (error) {
      if (!options.silent) showToast(`Could not refresh “${nodeName}”: ${F.stripIpcError(error)}`, 4500);
    } finally {
      state.refreshingNodes.delete(nodeId);
      if (!state.scanning && state.refreshingNodes.size === 0) setStatus('Ready', 'check-circle-2');
    }
  }

  async function refreshSelectedFolders(dirItems) {
    const pruned = F.pruneNestedItems(dirItems.filter((item) => item.kind === 'dir' && item.id !== undefined));
    for (const item of pruned) {
      await refreshSubtree(item.id);
    }
  }

  // Direct Permanent Delete Modal
  function closeDeleteModal() {
    if (state.deleting) return;
    state.pendingDeleteItems = [];
    $('#delete-modal').classList.add('hidden');
  }

  function promptDeleteItems(rawItems) {
    if (state.scanning) {
      showToast('Wait for the scan to finish or stop it before deleting items.', 2800);
      return;
    }
    const targets = getRemovableTargets(rawItems);
    if (!targets.length) {
      showToast('The scan root cannot be deleted directly.', 2500);
      return;
    }
    closeAllPopovers();
    state.pendingDeleteItems = targets;

    const dirs = targets.filter((item) => item.kind === 'dir').length;
    const files = targets.length - dirs;
    const actualSize = (item) => (item.kind === 'dir' && Number.isFinite(item.fullSize) ? item.fullSize : (item.size || 0));
    const totalSize = targets.reduce((sum, item) => sum + actualSize(item), 0);

    $('#delete-modal-title').textContent = targets.length === 1
      ? `Permanently delete “${targets[0].name}”?`
      : `Permanently delete ${targets.length} items?`;
    $('#delete-modal-subtitle').textContent = isRemote()
      ? `Files are removed directly on remote host ${state.connection.hostname || state.connection.host} without using Trash or Recycle Bin.`
      : 'Files are removed directly from disk without using the Recycle Bin or Trash.';
    $('#delete-warning-banner').innerHTML = state.highlightExtension && dirs > 0
      ? `${F.iconSvg('triangle-alert')}<span>This permanently deletes the selected items and <strong>cannot be undone</strong>. Deleting a folder removes <strong>all</strong> files inside it, not only ${F.escapeHtml(selectedExtensionLabel())} files.</span>`
      : `${F.iconSvg('triangle-alert')}<span>This action permanently deletes the selected items and <strong>cannot be undone</strong>.</span>`;

    const maxShown = 50;
    const shown = targets.slice(0, maxShown);
    const listHtml = shown.map((item) => `
      <div class="delete-target-row${item.kind === 'file' ? ' is-file' : ''}">
        ${F.iconSvg(item.kind === 'dir' ? 'folder' : 'file')}
        <div class="delete-target-info">
          <span class="delete-target-name">${F.escapeHtml(item.name)}</span>
          <span class="delete-target-path">${F.escapeHtml(item.path)}</span>
        </div>
        <span class="delete-target-size">${F.formatBytes(actualSize(item))}</span>
      </div>
    `);
    if (targets.length > maxShown) {
      listHtml.push(`<div class="delete-target-row"><div class="delete-target-info"><span class="delete-target-path">+ ${targets.length - maxShown} more items</span></div></div>`);
    }
    $('#delete-target-list').innerHTML = listHtml.join('');

    const countParts = [];
    if (dirs) countParts.push(`${dirs} folder${dirs === 1 ? '' : 's'}`);
    if (files) countParts.push(`${files} file${files === 1 ? '' : 's'}`);
    $('#delete-summary-count').textContent = countParts.join(' · ');
    $('#delete-summary-size').textContent = `${F.formatBytes(totalSize, true)} to free`;

    $('#delete-status-msg').textContent = '';
    $('#delete-status-msg').className = 'connect-status-msg';
    $('#delete-confirm-btn').disabled = false;
    $('#delete-cancel-btn').disabled = false;
    $('#delete-modal').classList.remove('hidden');
    $('#delete-cancel-btn').focus();
  }

  async function confirmDelete() {
    if (state.deleting || !state.pendingDeleteItems.length) return;
    const targets = state.pendingDeleteItems.slice();
    const metaByPath = new Map(targets.map((item) => [item.path, item]));
    const paths = targets.map((item) => item.path);

    state.deleting = true;
    $('#delete-confirm-btn').disabled = true;
    $('#delete-cancel-btn').disabled = true;
    $('#delete-status-msg').textContent = 'Deleting permanently…';
    $('#delete-status-msg').className = 'connect-status-msg';

    try {
      const result = await window.diskScope.deletePaths(paths);
      const deleted = Array.isArray(result?.deleted) ? result.deleted : [];
      const failed = Array.isArray(result?.failed) ? result.failed : [];

      const freed = deleted.length ? applyDeletedPaths(deleted, metaByPath) : 0;

      // For any folder whose removal failed partway, refresh just that subtree economically.
      const partialRefreshIds = [];
      for (const failure of failed) {
        const nodeId = state.nodePaths.get(failure.path);
        if (nodeId !== undefined && nodeId !== state.rootId) partialRefreshIds.push(nodeId);
      }

      state.deleting = false;
      state.pendingDeleteItems = [];
      $('#delete-modal').classList.add('hidden');

      if (failed.length && deleted.length) {
        showToast(`Deleted ${deleted.length} item${deleted.length === 1 ? '' : 's'} (${F.formatBytes(freed)}) · ${failed.length} failed: ${failed[0].error}`, 5500);
      } else if (failed.length) {
        showToast(`Could not delete: ${failed[0].error}`, 5000);
      } else {
        showToast(`Deleted ${deleted.length} item${deleted.length === 1 ? '' : 's'} · Freed ${F.formatBytes(freed)}`, 3400);
      }

      for (const id of partialRefreshIds) {
        refreshSubtree(id, { silent: true });
      }
    } catch (error) {
      state.deleting = false;
      $('#delete-confirm-btn').disabled = false;
      $('#delete-cancel-btn').disabled = false;
      $('#delete-status-msg').textContent = F.stripIpcError(error);
      $('#delete-status-msg').className = 'connect-status-msg error';
    }
  }

  // Deletion Staging Queue (pure UI batch cleanup workflow)
  function getStagingStatus(targetPath) {
    if (!targetPath || !state.staged.size) return null;
    if (state.staged.has(targetPath)) return 'direct';
    for (const entry of state.staged.values()) {
      if (entry.kind === 'dir' && F.isPathInside(targetPath, entry.path)) return 'covered';
    }
    return null;
  }

  function stagedItemMetrics(entry) {
    const activeMetric = metric();
    if (entry.kind === 'dir') {
      const nodeId = state.nodePaths.get(entry.path);
      const node = nodeId !== undefined ? state.nodes.get(nodeId) : null;
      if (node) {
        return {
          logical: node.logical || 0,
          physical: node.physical || 0,
          fileCount: node.fileCount || 0,
          size: node[activeMetric] || 0
        };
      }
    }
    return {
      logical: entry.logical || 0,
      physical: entry.physical || 0,
      fileCount: entry.fileCount || 0,
      size: entry[activeMetric] || 0
    };
  }

  function stagedTotals() {
    let dirs = 0;
    let files = 0;
    let totalSize = 0;
    for (const entry of state.staged.values()) {
      if (entry.kind === 'dir') dirs += 1;
      else files += 1;
      totalSize += stagedItemMetrics(entry).size;
    }
    return { count: state.staged.size, dirs, files, totalSize };
  }

  function updateStagingButton() {
    const btn = $('#staging-button');
    const badge = $('#staging-count-badge');
    const label = $('#staging-button-label');
    const { count, totalSize } = stagedTotals();
    btn.classList.toggle('has-staged', count > 0);
    badge.classList.toggle('hidden', count === 0);
    badge.textContent = String(count);
    label.textContent = count > 0 ? F.formatBytes(totalSize) : 'Staging';
    btn.title = count > 0
      ? `Deletion staging queue: ${count} item${count === 1 ? '' : 's'} (${F.formatBytes(totalSize)}) — Ctrl+Shift+D`
      : 'Deletion staging queue (Ctrl+Shift+D)';
  }

  function refreshStagingDependents() {
    updateStagingButton();
    views.renderDirectoryRows();
    views.renderLargest();
    views.updateSelectionDetail();
    if (!$('#staging-modal').classList.contains('hidden')) renderStagingModal();
  }

  function stageItems(rawItems) {
    const targets = getRemovableTargets(rawItems);
    if (!targets.length) {
      showToast('The scan root cannot be staged for deletion.', 2500);
      return;
    }

    let added = 0;
    let alreadyCovered = 0;
    let absorbed = 0;
    let addedBytes = 0;

    for (const item of targets) {
      const existingStatus = getStagingStatus(item.path);
      if (existingStatus === 'direct' || existingStatus === 'covered') {
        alreadyCovered += 1;
        continue;
      }
      if (item.kind === 'dir') {
        for (const existingPath of [...state.staged.keys()]) {
          if (F.isPathInside(existingPath, item.path)) {
            state.staged.delete(existingPath);
            absorbed += 1;
          }
        }
      }
      const entry = {
        kind: item.kind,
        name: item.name,
        path: item.path,
        logical: item.logical || 0,
        physical: item.physical || 0,
        fileCount: item.fileCount || 0,
        extension: item.extension || F.EMPTY_EXTENSION,
        error: null
      };
      state.staged.set(item.path, entry);
      added += 1;
      addedBytes += stagedItemMetrics(entry).size;
    }

    state.stagingConfirming = false;
    refreshStagingDependents();

    if (added > 0) {
      const note = absorbed ? ` (merged ${absorbed} nested staged item${absorbed === 1 ? '' : 's'})` : '';
      showToast(`Staged ${added} item${added === 1 ? '' : 's'} (${F.formatBytes(addedBytes)}) for deletion${note}`, 2600);
    } else if (alreadyCovered > 0) {
      showToast('Already staged for deletion', 1800);
    }
  }

  function unstagePaths(paths, silent = false) {
    let removed = 0;
    for (const p of paths) {
      if (state.staged.delete(p)) removed += 1;
    }
    if (!removed) return;
    state.stagingConfirming = false;
    refreshStagingDependents();
    if (!silent) showToast(`Removed ${removed} item${removed === 1 ? '' : 's'} from staging`, 1800);
  }

  function clearStaging() {
    if (!state.staged.size || state.stagingDeleting) return;
    const count = state.staged.size;
    state.staged.clear();
    state.stagingConfirming = false;
    refreshStagingDependents();
    showToast(`Cleared ${count} staged item${count === 1 ? '' : 's'}`, 1800);
  }

  function toggleStageSelection(rawItems = getSelectedItems()) {
    const removable = getRemovableTargets(rawItems);
    if (!removable.length) return;
    const allDirect = removable.every((item) => getStagingStatus(item.path) === 'direct');
    if (allDirect) unstagePaths(removable.map((item) => item.path));
    else stageItems(removable);
  }

  function buildStageMenuItem(rawItems, singleLabelKind = null) {
    const removable = getRemovableTargets(rawItems);
    if (!removable.length) {
      return { label: singleLabelKind ? `Stage ${singleLabelKind} for deletion` : 'Stage for deletion', icon: 'archive-x', disabled: true };
    }
    const directPaths = removable.filter((item) => getStagingStatus(item.path) === 'direct').map((item) => item.path);
    const unstaged = removable.filter((item) => !getStagingStatus(item.path));

    if (removable.length === 1) {
      const status = getStagingStatus(removable[0].path);
      if (status === 'direct') {
        return { label: 'Remove from staging', icon: 'x', action: () => unstagePaths([removable[0].path]) };
      }
      if (status === 'covered') {
        return { label: 'Covered by staged parent folder', icon: 'archive-x', disabled: true };
      }
      return { label: singleLabelKind ? `Stage ${singleLabelKind} for deletion` : 'Stage for deletion', icon: 'archive-x', action: () => stageItems(removable) };
    }

    if (unstaged.length === 0 && directPaths.length > 0) {
      return { label: `Remove ${directPaths.length} items from staging`, icon: 'x', action: () => unstagePaths(directPaths) };
    }
    if (unstaged.length === 0) {
      return { label: 'All selected already covered in staging', icon: 'archive-x', disabled: true };
    }
    return {
      label: unstaged.length === removable.length
        ? `Stage ${unstaged.length} items for deletion`
        : `Stage ${unstaged.length} remaining for deletion`,
      icon: 'archive-x',
      action: () => stageItems(unstaged)
    };
  }

  function locateStagedItem(targetPath) {
    closeStagingModal();
    switchTab('all');
    const dirId = state.nodePaths.get(targetPath);
    if (dirId !== undefined) {
      selectDirectory(dirId);
      return;
    }
    const parentId = state.nodePaths.get(F.parentPathOf(targetPath));
    if (parentId !== undefined) {
      state.expanded.add(parentId);
      views.ensureFilesLoaded(parentId);
      selectDirectory(parentId, { zoom: false });
      const fileKey = `file:${targetPath}`;
      const match = state.visibleRows.find((r) => r.key === fileKey);
      if (match) {
        selectDirectoryRowEntry(match, { zoom: false });
        views.revealSelectionInTree();
      }
    } else {
      showToast('Item is outside the currently scanned folder.', 2400);
    }
  }

  function renderStagingModal() {
    const { count, dirs, files, totalSize } = stagedTotals();
    const hostSuffix = isRemote() ? ` · Remote host: ${state.connection.hostname || state.connection.host}` : '';
    $('#staging-modal-subtitle').textContent = count
      ? `${count} item${count === 1 ? '' : 's'} queued for permanent removal${hostSuffix}`
      : `Review staged folders and files before permanently deleting them${hostSuffix}.`;

    const query = state.stagingQuery.trim().toLowerCase();
    const items = [...state.staged.values()]
      .map((entry) => ({ entry, metrics: stagedItemMetrics(entry) }))
      .filter(({ entry }) => !query || entry.name.toLowerCase().includes(query) || entry.path.toLowerCase().includes(query));

    items.sort((a, b) => {
      if (state.stagingSort === 'name') return a.entry.name.localeCompare(b.entry.name, undefined, { numeric: true });
      return (b.metrics.size - a.metrics.size) || a.entry.name.localeCompare(b.entry.name);
    });

    $('#staging-toolbar').classList.toggle('hidden', count === 0);
    $('#staging-sort-label').textContent = state.stagingSort === 'size' ? 'Sort: Size' : 'Sort: Name';
    $('#staging-clear-btn').disabled = count === 0 || state.stagingDeleting;
    $('#staging-sort-btn').disabled = count < 2;

    const listEl = $('#staging-list');
    if (count === 0) {
      listEl.innerHTML = `
        <div class="staging-empty">
          ${F.iconSvg('list-checks')}
          <strong>Deletion staging queue is empty</strong>
          <span>Right-click any folder, file, or treemap tile and choose <b>Stage for deletion</b> to collect items here before permanently removing them in one batch.</span>
        </div>
      `;
    } else if (!items.length) {
      listEl.innerHTML = `<div class="empty-list">No staged items match “${F.escapeHtml(state.stagingQuery.trim())}”.</div>`;
    } else {
      listEl.innerHTML = items.map(({ entry, metrics }) => {
        const isFile = entry.kind === 'file';
        const color = isFile ? F.colorForExtension(entry.extension) : '';
        const meta = isFile
          ? F.displayExtension(entry.extension)
          : `${F.formatNumber(metrics.fileCount)} file${metrics.fileCount === 1 ? '' : 's'}`;
        const canLocate = state.nodePaths.has(entry.path) || state.nodePaths.has(F.parentPathOf(entry.path));
        return `
          <div class="staging-item${isFile ? ' is-file' : ''}${entry.error ? ' has-error' : ''}" data-staged-path="${F.escapeHtml(entry.path)}"${color ? ` style="--item-color:${color}"` : ''}>
            <span class="staging-item-icon">${F.iconSvg(isFile ? 'file' : 'folder')}</span>
            <div class="staging-item-info">
              <div class="staging-item-top">
                <span class="staging-item-name" title="${F.escapeHtml(entry.name)}">${F.escapeHtml(entry.name)}</span>
                <span class="staging-item-meta">${F.escapeHtml(meta)}</span>
              </div>
              <span class="staging-item-path" title="${F.escapeHtml(entry.path)}">${F.escapeHtml(entry.path)}</span>
              ${entry.error ? `<span class="staging-item-error">${F.escapeHtml(entry.error)}</span>` : ''}
            </div>
            <span class="staging-item-size" title="${F.formatNumber(metrics.size)} bytes">${F.formatBytes(metrics.size)}</span>
            <div class="staging-item-actions">
              ${canLocate ? `<button type="button" class="staging-row-btn" data-staging-locate="${F.escapeHtml(entry.path)}" title="Locate in All Files">${F.iconSvg('locate-fixed')}</button>` : ''}
              <button type="button" class="staging-row-btn remove-btn" data-staging-remove="${F.escapeHtml(entry.path)}" title="Remove from staging"${state.stagingDeleting ? ' disabled' : ''}>${F.iconSvg('x')}</button>
            </div>
          </div>
        `;
      }).join('');
    }

    const parts = [];
    if (dirs) parts.push(`${dirs} folder${dirs === 1 ? '' : 's'}`);
    if (files) parts.push(`${files} file${files === 1 ? '' : 's'}`);
    $('#staging-summary-count').textContent = parts.length ? parts.join(' · ') : '0 items staged';
    $('#staging-summary-size').textContent = `${F.formatBytes(totalSize, true)} to reclaim`;

    const confirming = state.stagingConfirming && count > 0;
    $('#staging-confirm-banner').classList.toggle('hidden', !confirming);
    if (confirming) {
      const hostNote = isRemote() ? ` on remote host <strong>${F.escapeHtml(state.connection.hostname || state.connection.host)}</strong>` : '';
      $('#staging-confirm-text').innerHTML = `This permanently deletes <strong>${count} staged item${count === 1 ? '' : 's'}</strong> (${F.formatBytes(totalSize, true)})${hostNote} directly from disk without using the Recycle Bin or Trash, and <strong>cannot be undone</strong>.`;
      $('#staging-confirm-btn-label').textContent = `Delete ${count} Item${count === 1 ? '' : 's'} Permanently`;
    }

    $('#staging-actions-default').classList.toggle('hidden', confirming);
    $('#staging-actions-confirm').classList.toggle('hidden', !confirming);
    $('#staging-delete-trigger-btn').disabled = count === 0 || state.scanning || state.stagingDeleting;
    $('#staging-confirm-delete-btn').disabled = state.stagingDeleting;
    $('#staging-confirm-back-btn').disabled = state.stagingDeleting;
    $('#staging-close-btn').disabled = state.stagingDeleting;
  }

  function openStagingModal() {
    closeAllPopovers();
    state.stagingConfirming = false;
    $('#staging-status-msg').textContent = '';
    $('#staging-status-msg').className = 'connect-status-msg';
    renderStagingModal();
    $('#staging-modal').classList.remove('hidden');
  }

  function closeStagingModal() {
    if (state.stagingDeleting) return;
    state.stagingConfirming = false;
    $('#staging-modal').classList.add('hidden');
  }

  async function executeStagedDelete() {
    if (state.stagingDeleting || !state.staged.size) return;
    if (state.scanning) {
      showToast('Wait for the scan to finish or stop it before deleting staged items.', 2800);
      return;
    }

    const entries = [...state.staged.values()];
    const metaByPath = new Map(entries.map((entry) => {
      const metrics = stagedItemMetrics(entry);
      return [entry.path, { ...entry, ...metrics }];
    }));
    const paths = entries.map((entry) => entry.path);

    state.stagingDeleting = true;
    $('#staging-status-msg').textContent = `Deleting ${paths.length} staged item${paths.length === 1 ? '' : 's'}…`;
    $('#staging-status-msg').className = 'connect-status-msg';
    renderStagingModal();

    try {
      const result = await window.diskScope.deletePaths(paths);
      const deleted = Array.isArray(result?.deleted) ? result.deleted : [];
      const failed = Array.isArray(result?.failed) ? result.failed : [];

      for (const entry of state.staged.values()) entry.error = null;
      const freed = deleted.length ? applyDeletedPaths(deleted, metaByPath) : 0;

      const partialRefreshIds = [];
      for (const failure of failed) {
        const entry = state.staged.get(failure.path);
        if (entry) entry.error = failure.error;
        const nodeId = state.nodePaths.get(failure.path);
        if (nodeId !== undefined && nodeId !== state.rootId) partialRefreshIds.push(nodeId);
      }

      state.stagingDeleting = false;
      state.stagingConfirming = false;
      refreshStagingDependents();

      if (failed.length === 0) {
        $('#staging-modal').classList.add('hidden');
        showToast(`Deleted ${deleted.length} staged item${deleted.length === 1 ? '' : 's'} · Freed ${F.formatBytes(freed)}`, 3600);
      } else {
        $('#staging-status-msg').textContent = `${deleted.length} deleted, ${failed.length} failed`;
        $('#staging-status-msg').className = 'connect-status-msg error';
        renderStagingModal();
        showToast(deleted.length
          ? `Deleted ${deleted.length} staged item${deleted.length === 1 ? '' : 's'} (${F.formatBytes(freed)}) · ${failed.length} failed`
          : `Could not delete staged items: ${failed[0].error}`, 5200);
      }

      for (const id of partialRefreshIds) {
        refreshSubtree(id, { silent: true });
      }
    } catch (error) {
      state.stagingDeleting = false;
      $('#staging-status-msg').textContent = F.stripIpcError(error);
      $('#staging-status-msg').className = 'connect-status-msg error';
      renderStagingModal();
    }
  }

  function clearScanData() {
    if (state.treebox) state.treebox.destroy();
    state.treebox = null;
    state.treeItems.clear();
    state.subtreeExtensions.clear();
    state.nodes.clear();
    state.nodePaths.clear();
    state.nextSyntheticNodeId = 1;
    state.extensions.clear();
    state.sortedExtensions = [];
    state.expanded.clear();
    state.dirFiles.clear();
    state.dirFilesLoading.clear();
    state.refreshingNodes.clear();
    state.rootId = null;
    state.selectedId = null;
    state.selectedKey = null;
    state.selectedKeys.clear();
    state.selectionAnchorKey = null;
    state.selectedLargestPath = null;
    state.selectedLargestPaths.clear();
    state.largestAnchorPath = null;
    state.visibleLargestFiles = [];
    state.activeTreeNodeId = null;
    state.pendingZoomNodeId = null;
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
    state.visibleRows = [];
    state.visibleExtensionRows = [];
    state.hoveredDirKey = null;
    state.hoveredExtKey = null;
    state.dirInteractUntil = 0;
    state.extInteractUntil = 0;
    views.invalidateLiveOrder('all');
    state.progress = { totalLogical: 0, totalPhysical: 0, totalFiles: 0, totalDirectories: 0, totalErrors: 0 };
    state.treeDirty = false;
    clearTimeout(state.treeBuildTimer);
    state.treeBuildTimer = null;
    $('#directory-rows').innerHTML = '';
    $('#extension-rows').innerHTML = '';
    $('#extension-bar').innerHTML = '';
    $('#largest-rows').innerHTML = '';
    $('#directory-scroll').scrollTop = 0;
    $('#directory-scroll').scrollLeft = 0;
    $('#directory-header').scrollLeft = 0;
    $('#extension-scroll').scrollTop = 0;
    $('#largest-scroll').scrollTop = 0;
    $('#largest-scroll').scrollLeft = 0;
    $('#largest-header').scrollLeft = 0;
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
        const node = { ...record.node, children: [], logical: 0, physical: 0, fileCount: 0, directoryCount: 0, extensions: [], ownFileCount: 0, lastModified: 0, created: 0 };
        state.nodes.set(node.id, node);
        state.nodePaths.set(node.path, node.id);
        if (node.id >= state.nextSyntheticNodeId) state.nextSyntheticNodeId = node.id + 1;
        if (node.parentId !== null) state.nodes.get(node.parentId)?.children.push(node.id);
        if (state.rootId === null) {
          state.rootId = node.id;
          state.selectedId = node.id;
          state.selectedKey = `dir:${node.id}`;
          state.selectedKeys = new Set([state.selectedKey]);
          state.selectionAnchorKey = state.selectedKey;
          state.activeTreeNodeId = node.id;
          state.expanded.add(node.id);
          updateSelectionStatusBar();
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
      showToast(F.stripIpcError(error));
    }
  }

  async function cancelScan() {
    if (!state.scanning || state.jobId === null) return;
    const jobId = state.jobId;
    await window.diskScope.cancelScan(jobId);
    state.scanning = false;
    state.pendingExtension = null;
    views.invalidateLiveOrder('all');
    views.updateViewLabels();
    views.sortExtensions(true);
    views.renderDirectoryRows({ anchorScroll: true });
    views.renderExtensions({ anchorScroll: true });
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
    } else if (message.status === 'cancelled') {
      setStatus('Stopped', 'circle-stop', 'warn');
    } else if (message.status === 'error') {
      setStatus('Scan error', 'circle-alert', 'error');
      showToast(message.error || 'The scan could not be completed.', 6500);
    }
    views.invalidateLiveOrder('all');
    treemap.scheduleBuild(true);
    scheduleUiUpdate(true);
    views.renderLargest();
    updateStatus();
    updateStagingButton();
    if (!$('#staging-modal').classList.contains('hidden')) renderStagingModal();
    if (queuedExtension) selectExtension(queuedExtension, false);
    notifyScreenshotWhenSettled();
  }

  async function applyBackendSession(initial, connection) {
    clearScanData();
    state.staged.clear();
    state.stagingConfirming = false;
    updateStagingButton();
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
    const parent = F.parentPathOf(state.directory);
    if (parent && parent !== state.directory) startScan(parent);
  }

  function switchTab(tab) {
    state.currentTab = tab;
    $('#all-files-tab').classList.toggle('active', tab === 'all');
    $('#largest-files-tab').classList.toggle('active', tab === 'largest');
    $('#directory-container').classList.toggle('hidden', tab !== 'all');
    $('#largest-container').classList.toggle('hidden', tab !== 'largest');
    $('#tree-filter-input').placeholder = tab === 'largest' ? 'Filter largest files…' : 'Filter folders & files…';
    if (tab === 'largest') views.renderLargest();
    else views.renderDirectoryRows();
    views.updateSelectionDetail();
    updateSelectionStatusBar();
  }

  function setLogicalMetric(logical) {
    const next = Boolean(logical);
    if (state.settings.logical === next) {
      updateToolbarControls();
      return;
    }
    state.settings.logical = next;
    persistSettings();
    updateStagingButton();
    if (!$('#staging-modal').classList.contains('hidden')) renderStagingModal();
    views.sortExtensions();
    treemap.scheduleBuild(true);
    scheduleUiUpdate(true);
  }

  function expandSubtree(id, depthLimit = 4) {
    const visit = (nodeId, depth) => {
      const node = state.nodes.get(nodeId);
      if (!node || depth > depthLimit) return;
      if (views.hasExpandableContent(node)) state.expanded.add(nodeId);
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

  function primarySelectedItem() {
    const items = getSelectedItems();
    if (items.length === 1) return items[0];
    const node = selectedNode();
    return node ? { kind: 'dir', id: node.id, name: node.name, path: node.path, size: nodeSize(node), isRoot: node.id === state.rootId } : null;
  }

  function revealSelected() {
    const item = primarySelectedItem();
    if (item) window.diskScope.reveal(item.path).catch((e) => showToast(e.message));
  }

  function openSelected() {
    const item = primarySelectedItem();
    if (item) window.diskScope.open(item.path).then((e) => { if (e) showToast(e); }).catch((e) => showToast(e.message));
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
  function closeConnectionPopover() {
    $('#connection-popover').classList.add('hidden');
    $('#connect-button').setAttribute('aria-expanded', 'false');
  }
  function closeAllPopovers() {
    closeMenus();
    closeContextMenu();
    closeRootsPopover();
    closeConnectionPopover();
  }

  function getMenuDefinitions() {
    const selectedItems = getSelectedItems();
    const removable = getRemovableTargets(selectedItems);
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
        { label: 'Select all visible items', icon: 'layers', shortcut: 'Ctrl+A', action: selectAllVisible },
        { label: 'Select scan root', icon: 'folder-root', disabled: state.rootId === null, action: () => state.rootId !== null && selectDirectory(state.rootId) },
        { label: selectedItems.length > 1 ? `Copy ${selectedItems.length} selected paths` : 'Copy selected path', icon: 'copy', shortcut: 'Ctrl+C', disabled: !selectedItems.length, action: copySelectedPaths },
        { label: 'Reveal selection in file manager', icon: 'folder-search', disabled: isRemote() || selectedItems.length !== 1, action: revealSelected },
        { label: 'Open selected item', icon: 'external-link', disabled: isRemote() || selectedItems.length !== 1, action: openSelected },
        { divider: true },
        buildStageMenuItem(selectedItems),
        { label: state.staged.size ? `Open deletion staging queue (${state.staged.size})…` : 'Open deletion staging queue…', icon: 'list-checks', shortcut: 'Ctrl+Shift+D', action: openStagingModal },
        { label: removable.length > 1 ? `Delete ${removable.length} items permanently…` : 'Delete selected permanently…', icon: 'trash-2', danger: true, shortcut: 'Del', disabled: state.scanning || !removable.length, action: () => promptDeleteItems(selectedItems) },
        { divider: true },
        { label: 'Clear extension filter', icon: 'eraser', disabled: !(state.highlightExtension || state.pendingExtension), action: clearHighlight }
      ],
      view: [
        { label: 'All files & folders', icon: 'folder-tree', checked: state.currentTab === 'all', action: () => switchTab('all') },
        { label: 'Largest files', icon: 'list-ordered', checked: state.currentTab === 'largest', action: () => switchTab('largest') },
        { divider: true },
        { label: 'Expand root folders', icon: 'layers', disabled: state.rootId === null, action: () => state.rootId !== null && expandSubtree(state.rootId, 1) },
        { label: 'Collapse tree to root', icon: 'minimize-2', disabled: state.rootId === null, action: collapseAllToRoot },
        { divider: true },
        { label: 'Zoom to selected directory', icon: 'zoom-in', disabled: !canZoomInSelection(), action: () => selectDirectory(state.selectedId) },
        { label: 'Zoom out', icon: 'zoom-out', shortcut: 'Esc', disabled: !state.canZoomOut, action: () => state.treebox?.zoomOut() }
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

  function renderMenuItemHtml(item, attrName, index) {
    if (item.divider) return '<div class="menu-divider"></div>';
    if (item.heading) return `<div class="menu-section-label">${F.escapeHtml(item.heading)}</div>`;
    const iconHtml = item.checked !== undefined
      ? `<span class="menu-check">${item.checked ? F.iconSvg('check') : ''}</span>`
      : F.iconSvg(item.icon);
    const cls = item.danger ? ' class="danger-item"' : '';
    return `<button role="menuitem"${cls} ${attrName}="${index}"${item.disabled ? ' disabled' : ''}>${iconHtml}<span>${F.escapeHtml(item.label)}</span>${item.shortcut ? `<span class="shortcut">${F.escapeHtml(item.shortcut)}</span>` : ''}</button>`;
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
    popover.innerHTML = items.map((item, i) => renderMenuItemHtml(item, 'data-menu-index', i)).join('');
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
    menu.innerHTML = items.map((item, i) => renderMenuItemHtml(item, 'data-ctx-index', i)).join('');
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

  function findRowEntry(rowEl) {
    if (!rowEl) return null;
    const key = rowEl.dataset.key;
    if (!key) return null;
    return state.visibleRows.find((r) => r.key === key) || null;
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
    $('#clear-selection').addEventListener('click', clearHighlight);
    $('#selection-path').addEventListener('click', copySelectedPaths);
    $('#shortcuts-button').addEventListener('click', openShortcutsModal);
    $('#shortcuts-close').addEventListener('click', closeShortcutsModal);
    $('#shortcuts-modal').addEventListener('click', (e) => { if (e.target === $('#shortcuts-modal')) closeShortcutsModal(); });

    // Permanent delete modal
    $('#delete-modal-close').addEventListener('click', closeDeleteModal);
    $('#delete-cancel-btn').addEventListener('click', closeDeleteModal);
    $('#delete-confirm-btn').addEventListener('click', confirmDelete);
    $('#delete-modal').addEventListener('click', (e) => { if (e.target === $('#delete-modal')) closeDeleteModal(); });

    // Deletion staging queue modal
    $('#staging-button').addEventListener('click', openStagingModal);
    $('#staging-modal-close').addEventListener('click', closeStagingModal);
    $('#staging-close-btn').addEventListener('click', closeStagingModal);
    $('#staging-modal').addEventListener('click', (e) => { if (e.target === $('#staging-modal')) closeStagingModal(); });
    $('#staging-filter-input').addEventListener('input', (e) => {
      state.stagingQuery = e.target.value;
      $('#staging-filter-clear').classList.toggle('hidden', !state.stagingQuery);
      renderStagingModal();
    });
    $('#staging-filter-input').addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && state.stagingQuery) {
        e.preventDefault();
        state.stagingQuery = '';
        e.target.value = '';
        $('#staging-filter-clear').classList.add('hidden');
        renderStagingModal();
      }
      e.stopPropagation();
    });
    $('#staging-filter-clear').addEventListener('click', () => {
      state.stagingQuery = '';
      $('#staging-filter-input').value = '';
      $('#staging-filter-clear').classList.add('hidden');
      renderStagingModal();
      $('#staging-filter-input').focus();
    });
    $('#staging-sort-btn').addEventListener('click', () => {
      state.stagingSort = state.stagingSort === 'size' ? 'name' : 'size';
      renderStagingModal();
    });
    $('#staging-clear-btn').addEventListener('click', clearStaging);
    $('#staging-list').addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-staging-remove]');
      if (removeBtn) {
        unstagePaths([removeBtn.dataset.stagingRemove], true);
        return;
      }
      const locateBtn = e.target.closest('[data-staging-locate]');
      if (locateBtn) locateStagedItem(locateBtn.dataset.stagingLocate);
    });
    $('#staging-delete-trigger-btn').addEventListener('click', () => {
      if (!state.staged.size || state.scanning || state.stagingDeleting) return;
      state.stagingConfirming = true;
      renderStagingModal();
      $('#staging-confirm-back-btn').focus();
    });
    $('#staging-confirm-back-btn').addEventListener('click', () => {
      state.stagingConfirming = false;
      renderStagingModal();
    });
    $('#staging-confirm-delete-btn').addEventListener('click', executeStagedDelete);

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
      const action = btn.dataset.detailAction;
      if (action === 'reveal') revealSelected();
      else if (action === 'copy') copySelectedPaths();
      else if (action === 'stage') toggleStageSelection(getSelectedItems());
      else if (action === 'delete') promptDeleteItems(getSelectedItems());
      else if (action === 'largest') switchTab('largest');
    });
    $('#breadcrumb').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-breadcrumb]');
      if (btn) selectDirectory(Number(btn.dataset.breadcrumb));
    });

    // Directory & File rows (All Files tab)
    $('#directory-rows').addEventListener('click', (e) => {
      const toggle = e.target.closest('[data-toggle]');
      if (toggle) {
        e.stopPropagation();
        const id = Number(toggle.dataset.toggle);
        if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
        views.renderDirectoryRows();
        return;
      }
      const row = e.target.closest('.directory-row');
      const entry = findRowEntry(row);
      if (entry) selectDirectoryRowEntry(entry, e);
    });
    $('#directory-rows').addEventListener('dblclick', (e) => {
      const row = e.target.closest('.directory-row');
      const entry = findRowEntry(row);
      if (!entry) return;
      if (entry.kind === 'dir') {
        const id = entry.id;
        if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
        views.renderDirectoryRows();
      } else if (entry.kind === 'file') {
        if (isRemote()) copyPath(entry.path, 'Remote path');
        else window.diskScope.open(entry.path).then((err) => { if (err) showToast(err); });
      }
    });
    $('#directory-rows').addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.directory-row');
      const entry = findRowEntry(row);
      if (!entry) return;
      e.preventDefault();
      if (!state.selectedKeys.has(entry.key)) {
        selectDirectoryRowEntry(entry, { zoom: false });
      }

      const selectedItems = getSelectedItems();
      const removable = getRemovableTargets(selectedItems);

      if (selectedItems.length > 1) {
        const pruned = F.pruneNestedItems(selectedItems);
        const totalSize = pruned.reduce((sum, item) => sum + (item.size || 0), 0);
        const selectedDirs = F.pruneNestedItems(selectedItems.filter((item) => item.kind === 'dir'));
        const menuItems = [
          { heading: `${selectedItems.length} items selected (${F.formatBytes(totalSize)})` }
        ];
        if (selectedDirs.length) {
          menuItems.push({
            label: selectedDirs.length === 1 ? 'Refresh folder' : `Refresh ${selectedDirs.length} folders`,
            icon: 'refresh-cw',
            disabled: state.scanning,
            action: () => refreshSelectedFolders(selectedDirs)
          });
        }
        menuItems.push(
          { label: `Copy ${selectedItems.length} paths`, icon: 'copy', shortcut: 'Ctrl+C', action: copySelectedPaths },
          { divider: true },
          buildStageMenuItem(selectedItems),
          {
            label: `Delete ${removable.length} item${removable.length === 1 ? '' : 's'} permanently…`,
            icon: 'trash-2',
            danger: true,
            shortcut: 'Del',
            disabled: state.scanning || !removable.length,
            action: () => promptDeleteItems(selectedItems)
          }
        );
        showContextMenu(e.clientX, e.clientY, menuItems);
        return;
      }

      if (entry.kind === 'file') {
        const file = entry.file;
        const fileItem = itemFromDirEntry(entry);
        showContextMenu(e.clientX, e.clientY, [
          { heading: file.name },
          { label: 'Open file', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(file.path).then((err) => { if (err) showToast(err); }) },
          { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(file.path).catch((err) => showToast(err.message)) },
          { label: `Filter by ${F.displayExtension(file.extension)}`, icon: 'filter', action: () => selectExtension(file.extension, false) },
          { divider: true },
          { label: 'Copy full path', icon: 'copy', shortcut: 'Ctrl+C', action: () => copyPath(file.path) },
          { divider: true },
          buildStageMenuItem([fileItem], 'file'),
          { label: 'Delete file permanently…', icon: 'trash-2', danger: true, shortcut: 'Del', disabled: state.scanning, action: () => promptDeleteItems([fileItem]) }
        ]);
        return;
      }

      const id = entry.id;
      const node = entry.node;
      const expanded = state.expanded.has(id);
      const expandable = views.hasExpandableContent(node);
      const item = state.treeItems.get(id);
      const dirItem = itemFromDirEntry(entry);
      const menuItems = [
        { heading: node.name },
        { label: 'Zoom into treemap', icon: 'zoom-in', disabled: !(item?.children?.length), action: () => selectDirectory(id) },
        { label: 'Refresh folder', icon: 'refresh-cw', disabled: state.scanning, action: () => refreshSubtree(id) },
        { label: 'Scan folder as root', icon: 'scan-search', disabled: node.id === state.rootId, action: () => startScan(node.path) }
      ];
      if (!state.treeQuery.trim()) {
        menuItems.push(
          { divider: true },
          { label: expanded ? 'Collapse folder' : 'Expand folder', icon: expanded ? 'minimize-2' : 'maximize-2', disabled: !expandable, action: () => { if (expanded) state.expanded.delete(id); else state.expanded.add(id); views.renderDirectoryRows(); } },
          { label: 'Expand subtree', icon: 'layers', disabled: !expandable, action: () => expandSubtree(id, 3) }
        );
      }
      menuItems.push(
        { divider: true },
        { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(node.path).catch((err) => showToast(err.message)) },
        { label: 'Open folder', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(node.path).then((err) => { if (err) showToast(err); }) },
        { label: 'Copy full path', icon: 'copy', shortcut: 'Ctrl+C', action: () => copyPath(node.path) },
        { divider: true },
        buildStageMenuItem([dirItem], 'folder'),
        { label: 'Delete folder permanently…', icon: 'trash-2', danger: true, shortcut: 'Del', disabled: state.scanning || node.id === state.rootId, action: () => promptDeleteItems([dirItem]) }
      );
      showContextMenu(e.clientX, e.clientY, menuItems);
    });
    let dirSettleTimer = null;
    const touchDirInteraction = (ms = 1000) => {
      if (!state.scanning) return;
      const now = performance.now();
      state.dirInteractUntil = now + ms;
      const waitMs = Math.max(ms + 60, Math.ceil(1240 - (now - state.lastDirSortAt)));
      clearTimeout(dirSettleTimer);
      dirSettleTimer = setTimeout(() => {
        dirSettleTimer = null;
        if (state.scanning) views.renderDirectoryRows({ anchorScroll: true });
      }, waitMs);
    };
    $('#directory-rows').addEventListener('pointermove', (e) => {
      const row = e.target.closest('.directory-row');
      state.hoveredDirKey = row?.dataset.key || null;
      touchDirInteraction(1000);
    }, { passive: true });
    $('#directory-scroll').addEventListener('pointerdown', () => touchDirInteraction(1200), { passive: true });
    $('#directory-scroll').addEventListener('wheel', () => touchDirInteraction(1200), { passive: true });
    $('#directory-scroll').addEventListener('pointerleave', () => { state.hoveredDirKey = null; });
    $('#directory-scroll').addEventListener('scroll', (e) => {
      $('#directory-header').scrollLeft = e.target.scrollLeft;
      views.renderDirectoryRows();
    }, { passive: true });

    // Extension table
    let extSettleTimer = null;
    const touchExtInteraction = (ms = 1000) => {
      if (!state.scanning) return;
      const now = performance.now();
      state.extInteractUntil = now + ms;
      const waitMs = Math.max(ms + 60, Math.ceil(1240 - (now - state.lastExtSortAt)));
      clearTimeout(extSettleTimer);
      extSettleTimer = setTimeout(() => {
        extSettleTimer = null;
        if (state.scanning) {
          views.sortExtensions();
          views.renderExtensions({ anchorScroll: true });
        }
      }, waitMs);
    };
    $('#extension-rows').addEventListener('pointermove', (e) => {
      const row = e.target.closest('[data-extension]');
      state.hoveredExtKey = row?.dataset.extension || null;
      touchExtInteraction(1000);
    }, { passive: true });
    $('#extension-scroll').addEventListener('pointerdown', () => touchExtInteraction(1200), { passive: true });
    $('#extension-scroll').addEventListener('wheel', () => touchExtInteraction(1200), { passive: true });
    $('#extension-scroll').addEventListener('pointerleave', () => { state.hoveredExtKey = null; });
    let skipNextExtClick = false;
    $('#extension-rows').addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.pointerType === 'touch') return;
      const row = e.target.closest('[data-extension]');
      if (!row) return;
      e.preventDefault();
      skipNextExtClick = true;
      setTimeout(() => { skipNextExtClick = false; }, 400);
      selectExtension(row.dataset.extension);
    });
    $('#extension-rows').addEventListener('click', (e) => {
      if (skipNextExtClick) {
        skipNextExtClick = false;
        return;
      }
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

    // Largest files table (supports multi-select + permanent delete)
    $('#largest-rows').addEventListener('click', (e) => {
      const row = e.target.closest('[data-path]');
      if (!row) return;
      selectLargestRowPath(row.dataset.path, e);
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
      if (!state.selectedLargestPaths.has(filePath)) {
        selectLargestRowPath(filePath, {});
      }
      const selectedItems = getSelectedItems();
      if (selectedItems.length > 1) {
        const totalSize = selectedItems.reduce((sum, item) => sum + (item.size || 0), 0);
        showContextMenu(e.clientX, e.clientY, [
          { heading: `${selectedItems.length} files selected (${F.formatBytes(totalSize)})` },
          { label: `Copy ${selectedItems.length} paths`, icon: 'copy', shortcut: 'Ctrl+C', action: copySelectedPaths },
          { divider: true },
          buildStageMenuItem(selectedItems),
          { label: `Delete ${selectedItems.length} files permanently…`, icon: 'trash-2', danger: true, shortcut: 'Del', disabled: state.scanning, action: () => promptDeleteItems(selectedItems) }
        ]);
        return;
      }
      const sep = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
      const parentId = state.nodePaths.get(F.parentPathOf(filePath));
      showContextMenu(e.clientX, e.clientY, [
        { heading: filePath.slice(sep + 1) },
        { label: 'Open file', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(filePath).then((err) => { if (err) showToast(err); }) },
        { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(filePath).catch((err) => showToast(err.message)) },
        { divider: true },
        { label: 'Locate parent folder', icon: 'folder-tree', disabled: parentId === undefined, action: () => { switchTab('all'); if (parentId !== undefined) selectDirectory(parentId); } },
        { label: `Filter by ${F.displayExtension(ext)}`, icon: 'filter', action: () => selectExtension(ext, false) },
        { divider: true },
        { label: 'Copy full path', icon: 'copy', shortcut: 'Ctrl+C', action: () => copyPath(filePath) },
        { divider: true },
        buildStageMenuItem(selectedItems, 'file'),
        { label: 'Delete file permanently…', icon: 'trash-2', danger: true, shortcut: 'Del', disabled: state.scanning, action: () => promptDeleteItems(selectedItems) }
      ]);
    });
    $('#largest-scroll').addEventListener('scroll', (e) => {
      $('#largest-header').scrollLeft = e.target.scrollLeft;
    }, { passive: true });

    // Delegated sortable headers & right-click column chooser
    $('#directory-header').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sort]');
      if (!btn) return;
      const key = btn.dataset.sort;
      if (state.sortKey === key) state.sortAscending = !state.sortAscending;
      else { state.sortKey = key; state.sortAscending = key === 'name'; }
      views.invalidateLiveOrder('directory');
      views.renderDirectoryRows();
    });
    $('#largest-header').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-largest-sort]');
      if (!btn) return;
      const key = btn.dataset.largestSort;
      if (state.largestSortKey === key) state.largestSortAscending = !state.largestSortAscending;
      else { state.largestSortKey = key; state.largestSortAscending = key === 'name' || key === 'folder' || key === 'extension'; }
      views.renderLargest();
    });
    $('#extension-header').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ext-sort]');
      if (!btn) return;
      const key = btn.dataset.extSort;
      if (state.extSortKey === key) state.extSortAscending = !state.extSortAscending;
      else { state.extSortKey = key; state.extSortAscending = key === 'extension'; }
      views.invalidateLiveOrder('extension');
      views.sortExtensions(true);
      views.renderExtensions();
    });
    document.querySelectorAll('[data-table-header]').forEach((header) => {
      header.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        views.openColumnMenu(header.dataset.tableHeader, e.clientX, e.clientY);
      });
    });

    // Top menu bar & click-away dismissal
    document.querySelectorAll('.menu-button').forEach((btn) => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); openMenu(btn); });
      btn.addEventListener('pointerenter', () => { if (!$('#menu-popover').classList.contains('hidden')) openMenu(btn); });
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#menu-popover')) closeMenus();
      if (!e.target.closest('#context-menu')) closeContextMenu();
      if (!e.target.closest('#roots-popover') && !e.target.closest('#roots-button')) closeRootsPopover();
      if (!e.target.closest('#connection-popover') && !e.target.closest('#connect-button')) closeConnectionPopover();
    });

    // Global keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); remote.openConnectModal(); return; }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') { e.preventDefault(); openStagingModal(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); chooseDirectory(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#tree-filter-input').focus(); $('#tree-filter-input').select(); return; }
      if (e.key === 'F5') { e.preventDefault(); startScan(); return; }
      if (e.ctrlKey && e.key === '.') { e.preventDefault(); cancelScan(); return; }
      if (e.altKey && e.key === 'ArrowUp') { e.preventDefault(); parentDirectory(); return; }
      if (e.key === 'Escape') {
        if (!$('#staging-modal').classList.contains('hidden')) {
          if (state.stagingConfirming && !state.stagingDeleting) {
            state.stagingConfirming = false;
            renderStagingModal();
          } else {
            closeStagingModal();
          }
          e.preventDefault();
          return;
        }
        if (!$('#delete-modal').classList.contains('hidden')) { closeDeleteModal(); e.preventDefault(); return; }
        if (!$('#connect-modal').classList.contains('hidden')) { remote.closeConnectModal(); e.preventDefault(); return; }
        if (!$('#remote-browse-modal').classList.contains('hidden')) { remote.closeBrowseModal(); e.preventDefault(); return; }
        if (!$('#shortcuts-modal').classList.contains('hidden')) { closeShortcutsModal(); e.preventDefault(); return; }
        const anyPopoverOpen = !$('#menu-popover').classList.contains('hidden')
          || !$('#connection-popover').classList.contains('hidden')
          || !$('#context-menu').classList.contains('hidden')
          || !$('#roots-popover').classList.contains('hidden');
        if (anyPopoverOpen) { closeAllPopovers(); e.preventDefault(); return; }
      }
      const anyModalOpen = !$('#staging-modal').classList.contains('hidden')
        || !$('#delete-modal').classList.contains('hidden')
        || !$('#connect-modal').classList.contains('hidden')
        || !$('#remote-browse-modal').classList.contains('hidden')
        || !$('#shortcuts-modal').classList.contains('hidden');
      if (anyModalOpen) return;
      if (e.target.closest('canvas, input, button, select, textarea')) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectAllVisible();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
        if (getSelectedItems().length) { e.preventDefault(); copySelectedPaths(); return; }
      }
      if (e.key === 'Delete') {
        const removable = getRemovableTargets();
        if (removable.length) {
          e.preventDefault();
          promptDeleteItems(getSelectedItems());
          return;
        }
      }
      if (e.key === '?') { e.preventDefault(); openShortcutsModal(); return; }
      if (e.key === 'Escape' || e.key === 'Backspace') { state.treebox?.zoomOut(); return; }

      if (state.currentTab === 'largest') {
        const idx = state.visibleLargestFiles.findIndex((f) => f.path === state.selectedLargestPath);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const nextIdx = idx < 0 ? 0 : idx + (e.key === 'ArrowDown' ? 1 : -1);
          const next = state.visibleLargestFiles[nextIdx];
          if (next) {
            selectLargestRowPath(next.path, { shiftKey: e.shiftKey });
            $('#largest-rows')?.children[nextIdx]?.scrollIntoView({ block: 'nearest' });
          }
        } else if (e.key === 'Enter' && state.selectedLargestPath) {
          e.preventDefault();
          if (isRemote()) copyPath(state.selectedLargestPath, 'Remote path');
          else window.diskScope.open(state.selectedLargestPath).then((err) => { if (err) showToast(err); });
        }
        return;
      }

      const idx = state.visibleRows.findIndex((row) => row.key === state.selectedKey);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        touchDirInteraction(1200);
        const nextIdx = idx < 0 ? 0 : idx + (e.key === 'ArrowDown' ? 1 : -1);
        const next = state.visibleRows[nextIdx];
        if (next) selectDirectoryRowEntry(next, { shiftKey: e.shiftKey, zoom: false });
        views.revealSelectionInTree();
      } else if (e.key === 'ArrowRight' && idx >= 0) {
        e.preventDefault();
        const current = state.visibleRows[idx];
        if (current.kind === 'dir') {
          if (!state.expanded.has(current.id)) {
            state.expanded.add(current.id);
            views.renderDirectoryRows();
          } else if (state.visibleRows[idx + 1] && (
            (state.visibleRows[idx + 1].kind === 'dir' && state.visibleRows[idx + 1].node.parentId === current.id)
            || (state.visibleRows[idx + 1].kind === 'file' && state.visibleRows[idx + 1].parentId === current.id)
          )) {
            selectDirectoryRowEntry(state.visibleRows[idx + 1], { zoom: false });
            views.revealSelectionInTree();
          }
        }
      } else if (e.key === 'ArrowLeft' && idx >= 0) {
        e.preventDefault();
        const current = state.visibleRows[idx];
        if (current.kind === 'dir') {
          if (state.expanded.has(current.id)) {
            state.expanded.delete(current.id);
            views.renderDirectoryRows();
          } else if (current.node.parentId !== null) {
            selectDirectory(current.node.parentId, { zoom: false });
          }
        } else if (current.parentId !== null) {
          selectDirectory(current.parentId, { zoom: false });
        }
      } else if (e.key === 'Enter' && idx >= 0) {
        e.preventDefault();
        const current = state.visibleRows[idx];
        if (current.kind === 'dir') selectDirectory(current.id);
        else if (current.kind === 'file') {
          if (isRemote()) copyPath(current.path, 'Remote path');
          else window.diskScope.open(current.path).then((err) => { if (err) showToast(err); });
        }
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
      state.settings = { logical: Boolean(savedSettings.logical) };
    }
    const savedRecents = F.loadStorage(STORAGE_RECENTS_KEY, []);
    if (Array.isArray(savedRecents)) state.recents = savedRecents.filter((e) => typeof e === 'string').slice(0, 6);

    applySavedLayout();
    views.applyColumnLayouts();
    updateToolbarControls();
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
