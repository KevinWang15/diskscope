'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const EMPTY_EXTENSION = '(no extension)';
  const ROW_HEIGHT = 24;
  const METRIC = () => state.settings.logical ? 'logical' : 'physical';
  const state = {
    jobId: null,
    scanning: false,
    directory: '',
    nodes: new Map(),
    nodePaths: new Map(),
    rootId: null,
    expanded: new Set(),
    selectedId: null,
    extensions: new Map(),
    sortedExtensions: [],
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
    progress: { totalLogical: 0, totalPhysical: 0, totalFiles: 0, totalDirectories: 0, totalErrors: 0 },
    visibleRows: [],
    treebox: null,
    treeItems: new Map(),
    activeTreeNodeId: null,
    hoverItem: null,
    treeBuildTimer: null,
    treeDirty: false,
    uiTimer: null,
    settings: { logical: false, labels: true, frames: false, maxDepth: 6 },
    screenshotMode: false
  };

  const extensionDescriptions = {
    '(no extension)': 'Files without an extension',
    exe: 'Executable application', dll: 'Dynamic Link Library', msi: 'Windows Installer package',
    zip: 'Compressed archive', rar: 'Compressed archive', '7z': 'Compressed archive', gz: 'Gzip compressed data',
    js: 'JavaScript source', mjs: 'JavaScript module', cjs: 'CommonJS module', ts: 'TypeScript source',
    json: 'JSON data', map: 'Source map', html: 'HTML document', css: 'Cascading Style Sheets',
    png: 'PNG image', jpg: 'JPEG image', jpeg: 'JPEG image', gif: 'GIF image', svg: 'Vector image', ico: 'Icon image', webp: 'WebP image',
    mp3: 'Audio file', wav: 'Audio file', flac: 'Lossless audio', mp4: 'Video file', mov: 'Video file', mkv: 'Video file',
    pdf: 'PDF document', doc: 'Word document', docx: 'Word document', txt: 'Plain text', md: 'Markdown document',
    log: 'Log file', tmp: 'Temporary file', pak: 'Packed data', bin: 'Binary data', dat: 'Data file',
    node: 'Native Node module', so: 'Shared library', dylib: 'macOS dynamic library', app: 'macOS application',
    jar: 'Java archive', class: 'Java class', java: 'Java source', py: 'Python source', pyc: 'Compiled Python',
    rs: 'Rust source', cpp: 'C++ source', c: 'C source', h: 'C/C++ header', cs: 'C# source',
    xml: 'XML document', yml: 'YAML document', yaml: 'YAML document', toml: 'TOML configuration',
    woff: 'Web font', woff2: 'Web font', ttf: 'TrueType font', otf: 'OpenType font'
  };
  const palette = ['#6298d4', '#58b788', '#d47b62', '#d3b152', '#a47ccc', '#4db4bd', '#dd78a0', '#879cd7', '#cf8d4d', '#79b867', '#c66e70', '#8e9eaa'];
  const preferredColors = {
    zip: '#d75f58', rar: '#d75f58', '7z': '#d75f58', gz: '#d75f58',
    js: '#ddb94f', mjs: '#ddb94f', cjs: '#ddb94f', ts: '#4f9ed5', json: '#a2b66a', map: '#7b8794',
    png: '#66af79', jpg: '#66af79', jpeg: '#66af79', gif: '#66af79', webp: '#66af79', svg: '#b687d1',
    exe: '#d87858', dll: '#9f7cba', node: '#ae8588', so: '#ae8588', dylib: '#ae8588',
    md: '#6e9dcc', txt: '#87a2b7', pdf: '#cf6262', html: '#d57f54', css: '#678ed0'
  };

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  }

  function formatBytes(value, precise = false) {
    if (!Number.isFinite(value) || value <= 0) return precise ? '0 bytes' : '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    const exponent = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
    const number = value / (1024 ** exponent);
    const digits = exponent === 0 ? 0 : number >= 100 ? 0 : number >= 10 ? 1 : 2;
    return `${number.toFixed(digits)} ${units[exponent]}`;
  }

  function formatNumber(value) {
    return Math.round(value || 0).toLocaleString('en-US');
  }

  function formatPercent(value) {
    return `${(Math.max(0, value || 0) * 100).toFixed(value > 0 && value < 0.001 ? 2 : 1)}%`;
  }

  function displayExtension(extension) {
    return extension === EMPTY_EXTENSION ? '(none)' : `.${extension}`;
  }

  function hashText(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function colorForExtension(extension) {
    return preferredColors[extension] || palette[hashText(extension) % palette.length];
  }

  function parseHex(hex) {
    const number = Number.parseInt(hex.slice(1), 16);
    return { r: (number >> 16) & 255, g: (number >> 8) & 255, b: number & 255 };
  }

  const RESTING_TILE_OPACITY = .82;

  function colorString(color, alpha = 1) {
    return `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${alpha})`;
  }

  function adjustColor(hex, amount, alpha) {
    const color = parseHex(hex);
    const target = amount >= 0 ? 255 : 0;
    const fraction = Math.abs(amount);
    return colorString({ r: color.r + (target - color.r) * fraction, g: color.g + (target - color.g) * fraction, b: color.b + (target - color.b) * fraction }, alpha);
  }

  function dimColor(hex, alpha) {
    const color = parseHex(hex);
    return colorString({ r: 32 + color.r * .15, g: 38 + color.g * .15, b: 45 + color.b * .15 }, alpha);
  }

  function paintItem({ ctx, hovering, item, bounds }) {
    const base = item.kind === 'extension'
      ? colorForExtension(item.extension)
      : palette[hashText(`${item.nodeId}:${item.text}`) % palette.length];
    const selected = item.kind === 'extension' && item.extension === state.highlightExtension;
    // Treebox paints labels separately, so the fill can stay translucent at rest.
    const alpha = selected || hovering ? 1 : RESTING_TILE_OPACITY;
    const dimmed = state.highlightExtension && item.kind === 'extension' && !selected;
    if (dimmed) return dimColor(base, alpha);
    const gradient = ctx.createLinearGradient(bounds.x0, bounds.y1, bounds.x0, bounds.y0);
    gradient.addColorStop(0, adjustColor(base, selected ? .32 : -.22, alpha));
    gradient.addColorStop(.55, adjustColor(base, selected ? .52 : .04, alpha));
    gradient.addColorStop(1, adjustColor(base, selected ? .72 : .26, alpha));
    return gradient;
  }

  function nodeMetric(node, metric) {
    if (state.highlightTotals) return state.highlightTotals.get(node?.id)?.[metric] || 0;
    return node?.[metric] || 0;
  }

  function nodeSize(node) {
    return nodeMetric(node, METRIC());
  }

  function nodeFileCount(node) {
    if (state.highlightTotals) return state.highlightTotals.get(node?.id)?.count || 0;
    return node?.fileCount || 0;
  }

  function nodeDirectoryCount(node) {
    if (state.highlightTotals) return state.highlightTotals.get(node?.id)?.directoryCount || 0;
    return node?.directoryCount || 0;
  }

  function visibleChildren(node) {
    return [...node.children]
      .map((childId) => state.nodes.get(childId))
      .filter((child) => child && (!state.highlightTotals || nodeFileCount(child) > 0));
  }

  function directoryTooltip(node) {
    if (node.aliasOf) return `${node.path} — alias of ${node.aliasOf}; not counted again`;
    if (node.mounted) return `${node.path} — mounted volume; not included in this scan`;
    return node.path;
  }

  function selectedNode() {
    return state.nodes.get(state.selectedId) || null;
  }

  function showToast(message, duration = 4000) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.add('hidden'), duration);
  }

  function refreshIcons() {
    if (window.lucide) window.lucide.createIcons({ attrs: { 'aria-hidden': 'true' } });
  }

  function compareNodes(left, right) {
    const key = state.sortKey;
    let difference = 0;
    if (key === 'name') difference = left.name.localeCompare(right.name, undefined, { numeric: true });
    else if (key === 'files') difference = nodeFileCount(left) - nodeFileCount(right);
    else if (key === 'logical' || key === 'physical') difference = nodeMetric(left, key) - nodeMetric(right, key);
    else difference = nodeSize(left) - nodeSize(right);
    if (difference === 0) difference = left.name.localeCompare(right.name);
    return state.sortAscending ? difference : -difference;
  }

  function flattenDirectories() {
    const rows = [];
    function visit(id) {
      const node = state.nodes.get(id);
      if (!node || (state.highlightTotals && id !== state.rootId && nodeFileCount(node) === 0)) return;
      rows.push(node);
      if (!state.expanded.has(id)) return;
      const children = visibleChildren(node).sort(compareNodes);
      for (const child of children) visit(child.id);
    }
    if (state.rootId !== null) visit(state.rootId);
    state.visibleRows = rows;
    return rows;
  }

  function renderDirectoryRows() {
    if (state.currentTab !== 'all') return;
    const rows = flattenDirectories();
    const scroll = $('#directory-scroll');
    const spacer = $('#directory-spacer');
    spacer.style.height = `${rows.length * ROW_HEIGHT}px`;
    const first = Math.max(0, Math.floor(scroll.scrollTop / ROW_HEIGHT) - 8);
    const last = Math.min(rows.length, Math.ceil((scroll.scrollTop + scroll.clientHeight) / ROW_HEIGHT) + 8);
    const html = [];
    for (let index = first; index < last; index += 1) {
      const node = rows[index];
      const hasChildren = visibleChildren(node).length > 0;
      const expanded = state.expanded.has(node.id);
      const parent = state.nodes.get(node.parentId);
      const root = state.nodes.get(state.rootId);
      const physical = nodeMetric(node, 'physical');
      const logical = nodeMetric(node, 'logical');
      const percentage = parent ? nodeSize(node) / Math.max(1, nodeSize(parent)) : 1;
      const rootPercentage = root?.complete ? nodeSize(node) / Math.max(1, nodeSize(root)) : null;
      html.push(`<div class="directory-row${node.id === state.selectedId ? ' selected' : ''}${node.error ? ' partial' : ''}" data-id="${node.id}" style="top:${index * ROW_HEIGHT}px;position:absolute;left:0;right:0" title="${escapeHtml(directoryTooltip(node))}">
        <span class="tree-name" style="--indent:${node.depth}">
          <button class="tree-toggle${hasChildren ? '' : ' placeholder'}" data-toggle="${node.id}" tabindex="-1" aria-label="${expanded ? 'Collapse' : 'Expand'} ${escapeHtml(node.name)}"><i data-lucide="chevron-${expanded ? 'down' : 'right'}"></i></button>
          <i data-lucide="${hasChildren ? (expanded ? 'folder-open' : 'folder') : 'folder'}"></i>
          <span class="name-label">${escapeHtml(node.name)}</span>${node.error ? `<span class="error-mark" role="img" aria-label="${escapeHtml(node.error)}" title="${escapeHtml(node.error)}"><i data-lucide="triangle-alert"></i></span>` : ''}
        </span>
        <span><span class="proportion-track"><span class="proportion-fill" style="width:${Math.min(100, percentage * 100).toFixed(2)}%"></span></span></span>
        <span>${rootPercentage === null ? '…' : formatPercent(rootPercentage)}</span>
        <span title="${formatNumber(physical)} bytes">${formatBytes(physical)}${node.complete ? '' : '…'}</span>
        <span title="${formatNumber(logical)} bytes">${formatBytes(logical)}${node.complete ? '' : '…'}</span>
        <span>${node.complete ? formatNumber(nodeFileCount(node)) : '…'}</span>
      </div>`);
    }
    $('#directory-rows').innerHTML = html.join('');
    refreshIcons();
    updateSortMarks();
  }

  function updateSortMarks() {
    document.querySelectorAll('[data-sort]').forEach((button) => {
      const marker = button.querySelector('.sortmark');
      if (marker) marker.textContent = button.dataset.sort === state.sortKey ? (state.sortAscending ? '▲' : '▼') : '';
    });
  }

  function revealSelectionInTree() {
    const index = state.visibleRows.findIndex((node) => node.id === state.selectedId);
    if (index < 0) return;
    const scroll = $('#directory-scroll');
    const top = index * ROW_HEIGHT;
    if (top < scroll.scrollTop || top + ROW_HEIGHT > scroll.scrollTop + scroll.clientHeight) {
      scroll.scrollTop = Math.max(0, top - scroll.clientHeight / 2);
    }
  }

  function expandAncestors(id) {
    let node = state.nodes.get(id);
    while (node && node.parentId !== null) {
      state.expanded.add(node.parentId);
      node = state.nodes.get(node.parentId);
    }
  }

  function renderExtensions() {
    const rows = state.sortedExtensions;
    const scroll = $('#extension-scroll');
    const top = scroll.scrollTop;
    const entire = $('#extension-rows');
    entire.style.position = 'relative';
    entire.style.height = `${rows.length * ROW_HEIGHT}px`;
    entire.setAttribute('aria-busy', String(state.filtering));
    const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - 5);
    const last = Math.min(rows.length, Math.ceil((top + scroll.clientHeight) / ROW_HEIGHT) + 5);
    const total = [...state.extensions.values()].reduce((sum, group) => sum + (group[METRIC()] || 0), 0);
    const html = [];
    for (let index = first; index < last; index += 1) {
      const group = rows[index];
      const selected = group.extension === state.highlightExtension || group.extension === state.pendingExtension;
      const pending = group.extension === state.pendingExtension;
      html.push(`<div class="extension-row${selected ? ' selected' : ''}${pending ? ' pending' : ''}" data-extension="${escapeHtml(group.extension)}" style="top:${index * ROW_HEIGHT}px;position:absolute;left:0;right:0" role="button" tabindex="0" aria-pressed="${selected}" aria-busy="${pending}" aria-label="Filter ${escapeHtml(displayExtension(group.extension))} files" title="${escapeHtml(extensionDescriptions[group.extension] || `${group.extension.toUpperCase()} files`)}">
        <span>${escapeHtml(displayExtension(group.extension))}</span>
        <span><span class="color-swatch" style="background:${colorForExtension(group.extension)}"></span></span>
        <span>${escapeHtml(extensionDescriptions[group.extension] || `${group.extension.toUpperCase()} files`)}</span>
        <span title="${formatNumber(group[METRIC()])} bytes">${formatBytes(group[METRIC()])}</span>
        <span>${formatPercent(group[METRIC()] / Math.max(1, total))}</span>
      </div>`);
    }
    entire.innerHTML = html.join('');
    $('#extension-count').textContent = `${rows.length} types`;
    $('#clear-selection').disabled = !(state.highlightExtension || state.pendingExtension);
  }

  function renderLargest() {
    const container = $('#largest-rows');
    const extension = state.highlightExtension;
    const files = extension ? state.largestByExtension.get(extension) : state.largest;
    if (!files?.length) {
      const message = state.scanning
        ? 'The largest-files ranking is available when the scan completes.'
        : state.largestLoading === extension ? `Loading largest ${selectedExtensionLabel()} files…`
          : extension ? 'No matching files were found.' : 'No regular files were found.';
      container.innerHTML = `<div class="empty-list">${message}</div>`;
      return;
    }
    container.innerHTML = files.map((file) => `<div class="largest-row" data-path="${escapeHtml(file.path)}" data-extension="${escapeHtml(file.extension)}" title="${escapeHtml(file.path)} — double-click to open">
      <span>${escapeHtml(file.name)}</span><span>${escapeHtml(file.path.slice(0, -file.name.length).replace(/[\\/]$/, ''))}</span><span>${formatBytes(file.physical)}</span><span>${formatBytes(file.logical)}</span><span>${escapeHtml(displayExtension(file.extension))}</span>
    </div>`).join('');
  }

  async function loadLargestFiles(extension) {
    const request = ++state.largestRequest;
    const jobId = state.jobId;
    state.largestLoading = extension;
    renderLargest();
    try {
      const files = await window.diskScope.getLargest(jobId, extension);
      if (request === state.largestRequest && jobId === state.jobId && state.highlightExtension === extension) {
        state.largestByExtension.set(extension, files);
      }
    } catch (error) {
      if (request === state.largestRequest) showToast(error.message, 4000);
    } finally {
      if (request === state.largestRequest) {
        state.largestLoading = null;
        renderLargest();
      }
    }
  }

  function updateSelectionDetail() {
    const detail = $('#extension-detail');
    if (state.pendingExtension) {
      const label = selectedExtensionLabel();
      const message = state.scanning ? `${label} filter will be applied when the scan finishes` : `Applying ${label} filter…`;
      detail.innerHTML = `<div class="detail-content"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(message)}</span></div>`;
    } else if (state.highlightExtension) {
      const group = state.extensions.get(state.highlightExtension);
      if (group) {
        detail.innerHTML = `<div class="detail-content"><strong>${escapeHtml(displayExtension(group.extension))} · ${formatBytes(group[METRIC()], true)}</strong><span>${formatNumber(group.count)} files · ${escapeHtml(extensionDescriptions[group.extension] || 'Only matching files are shown')}</span></div>`;
      }
    } else {
      const node = selectedNode();
      detail.innerHTML = node
        ? `<div class="detail-content"><strong>${escapeHtml(node.name)} · ${formatBytes(nodeSize(node), true)}${node.complete ? '' : ' (partial)'}</strong><span>${formatNumber(nodeFileCount(node))} files · ${formatNumber(nodeDirectoryCount(node))} folders${node.error ? ` · ${escapeHtml(node.error)}` : ''}</span></div>`
        : '<span class="muted">Select an extension to show only matching files.</span>';
    }
  }

  function renderBreadcrumb(nodeId) {
    const breadcrumb = $('#breadcrumb');
    const nodes = [];
    let node = state.nodes.get(nodeId);
    while (node) {
      nodes.unshift(node);
      node = state.nodes.get(node.parentId);
    }
    if (!nodes.length) {
      breadcrumb.textContent = state.directory || 'Waiting for a scan';
      return;
    }
    const html = [`<button class="breadcrumb-root" data-breadcrumb="${state.rootId}" title="Go to scan root: ${escapeHtml(state.directory)}" aria-label="Go to scan root: ${escapeHtml(state.directory)}"><i data-lucide="hard-drive"></i></button>`];
    for (let index = 1; index < nodes.length; index += 1) {
      const entry = nodes[index];
      const current = entry.id === nodeId;
      html.push(`<span class="breadcrumb-separator" aria-hidden="true">›</span><button class="breadcrumb-link" data-breadcrumb="${entry.id}" title="${escapeHtml(entry.path)}"${current ? ' aria-current="location" disabled' : ''}>${escapeHtml(entry.name)}</button>`);
    }
    breadcrumb.innerHTML = html.join('');
    refreshIcons();
  }

  function selectDirectory(id, options = {}) {
    if (!state.nodes.has(id)) return;
    state.selectedId = id;
    expandAncestors(id);
    renderDirectoryRows();
    revealSelectionInTree();
    renderExtensions();
    updateSelectionDetail();
    $('#selection-path').textContent = state.nodes.get(id).path;
    renderBreadcrumb(id);
    if (options.zoom !== false) {
      const item = state.treeItems.get(id);
      if (state.treebox && id === state.rootId) state.treebox.zoomTo(null).catch(() => {});
      else if (state.treebox && item && item.children && item.children.length) {
        state.treebox.zoomTo(item).catch(() => {});
      }
    }
  }

  function selectedExtensionLabel() {
    const extension = state.pendingExtension || state.highlightExtension;
    return extension === EMPTY_EXTENSION ? 'Extensionless' : displayExtension(extension);
  }

  function updateViewLabels() {
    const label = state.highlightExtension
      ? (state.highlightExtension === EMPTY_EXTENSION ? 'Extensionless' : displayExtension(state.highlightExtension))
      : null;
    $('#all-files-label').textContent = label ? `All ${label} Files` : 'All Files';
    $('#largest-files-label').textContent = label ? `Largest ${label} Files` : 'Largest Files';
  }

  function renderFilteredViews() {
    renderDirectoryRows();
    renderExtensions();
    renderLargest();
    updateSelectionDetail();
    updateStatus();
    scheduleTreeBuild(true);
  }

  function queueExtensionFilter(extension) {
    state.pendingExtension = state.pendingExtension === extension ? null : extension;
    updateViewLabels();
    renderExtensions();
    updateSelectionDetail();
    if (state.pendingExtension) showToast(`${selectedExtensionLabel()} filter will be applied when the scan finishes`, 2500);
  }

  function beginExtensionFilter(extension) {
    const request = ++state.filterRequest;
    state.filtering = true;
    state.pendingExtension = extension;
    updateViewLabels();
    renderExtensions();
    updateSelectionDetail();
    setStatus(`Filtering ${selectedExtensionLabel()} files…`, 'loader-circle');
    requestAnimationFrame(() => setTimeout(() => {
      if (request !== state.filterRequest) return;
      try {
        const totals = calculateExtensionTotals(extension);
        if (request !== state.filterRequest) return;
        state.highlightExtension = extension;
        state.highlightTotals = totals;
        state.pendingExtension = null;
        state.filtering = false;
        state.filterLockUntil = performance.now() + 300;
        updateViewLabels();
        renderFilteredViews();
        if (!state.largestByExtension.has(extension)) loadLargestFiles(extension);
        setStatus('Ready', 'check-circle-2');
        showToast(`Showing only ${selectedExtensionLabel()} files`, 1800);
      } catch (error) {
        state.pendingExtension = null;
        state.filtering = false;
        state.filterLockUntil = performance.now() + 300;
        updateViewLabels();
        renderExtensions();
        updateSelectionDetail();
        setStatus('Ready', 'check-circle-2');
        showToast(`Could not apply the extension filter: ${error.message}`, 5000);
      }
    }, 0));
  }

  function selectExtension(extension, toggle = true) {
    if (!state.extensions.has(extension) || state.filtering || performance.now() < state.filterLockUntil) return;
    if (state.scanning) {
      queueExtensionFilter(extension);
      return;
    }
    if (toggle && state.highlightExtension === extension) {
      clearHighlight();
      return;
    }
    if (state.highlightExtension !== extension) beginExtensionFilter(extension);
  }

  function scheduleUiUpdate(immediate = false) {
    const update = () => {
      state.uiTimer = null;
      sortExtensions();
      renderDirectoryRows();
      renderExtensions();
      updateSelectionDetail();
      updateStatus();
    };
    if (immediate) {
      clearTimeout(state.uiTimer);
      update();
      return;
    }
    if (!state.uiTimer) state.uiTimer = setTimeout(update, 130);
  }

  function sortExtensions() {
    state.sortedExtensions = [...state.extensions.values()].sort((left, right) => right[METRIC()] - left[METRIC()] || left.extension.localeCompare(right.extension));
  }

  function mergeExtensions(groups) {
    for (const incoming of groups) {
      let group = state.extensions.get(incoming.extension);
      if (!group) {
        group = { ...incoming };
        state.extensions.set(incoming.extension, group);
      } else {
        group.logical += incoming.logical;
        group.physical += incoming.physical;
        group.count += incoming.count;
      }
    }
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
          renderBreadcrumb(node.id);
        }
      } else if (record.op === 'done') {
        const node = state.nodes.get(record.node.id);
        if (!node) continue;
        Object.assign(node, record.node);
        mergeExtensions(record.node.extensions);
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
    scheduleTreeBuild();
    scheduleUiUpdate();
  }

  function calculateExtensionTotals(extension) {
    const totals = new Map();
    const nodes = [...state.nodes.values()].reverse();
    for (const node of nodes) {
      let logical = 0;
      let physical = 0;
      let count = 0;
      let directoryCount = 0;
      for (const group of node.extensions || []) {
        if (group.extension !== extension) continue;
        logical += group.logical || 0;
        physical += group.physical || 0;
        count += group.count || 0;
      }
      for (const childId of node.children) {
        const child = totals.get(childId);
        if (!child) continue;
        logical += child.logical;
        physical += child.physical;
        count += child.count;
        if (child.count > 0) directoryCount += child.directoryCount + 1;
      }
      totals.set(node.id, { logical, physical, count, directoryCount });
    }
    return totals;
  }

  function buildDirectoryItem(node, level) {
    const children = [];
    if (level < state.settings.maxDepth) {
      const descendants = visibleChildren(node).sort((a, b) => nodeSize(b) - nodeSize(a));
      for (const child of descendants) {
        const item = buildDirectoryItem(child, level + 1);
        if (item) children.push(item);
      }
      for (const group of node.extensions || []) {
        if (state.highlightExtension && group.extension !== state.highlightExtension) continue;
        const weight = group[METRIC()] || 0;
        if (weight <= 0) continue;
        children.push({
          kind: 'extension', nodeId: node.id, extension: group.extension,
          text: `${displayExtension(group.extension)}\n${formatBytes(weight)}`,
          weight, count: group.count, color: paintItem
        });
      }
    }
    const ownSize = nodeSize(node);
    if (state.highlightTotals && node.id !== state.rootId && nodeFileCount(node) === 0) return null;
    if (!children.length && ownSize <= 0 && !node.complete) return null;
    const item = {
      kind: 'directory', nodeId: node.id, text: node.name,
      children: children.length ? children : null,
      dominantExtension: node.dominantExtension,
      color: paintItem
    };
    if (!item.children) item.weight = ownSize;
    state.treeItems.set(node.id, item);
    return item;
  }

  function scheduleTreeBuild(immediate = false) {
    state.treeDirty = true;
    if (immediate) {
      clearTimeout(state.treeBuildTimer);
      state.treeBuildTimer = null;
      buildTree();
      return;
    }
    if (!state.treeBuildTimer) state.treeBuildTimer = setTimeout(buildTree, state.treebox ? 1400 : 180);
  }

  function buildTree() {
    state.treeBuildTimer = null;
    if (!state.treeDirty || state.rootId === null) return;
    state.treeDirty = false;
    const root = state.nodes.get(state.rootId);
    if (!root) return;
    state.treeItems = new Map();
    if (!state.highlightExtension) state.highlightTotals = null;
    const rootItem = buildDirectoryItem(root, 0);
    const data = rootItem ? (rootItem.children || [rootItem]) : [];
    const oldZoom = state.activeTreeNodeId;
    if (state.treebox) {
      state.treebox.destroy();
      state.treebox = null;
    }
    $('#empty-state').classList.toggle('hidden', data.length > 0);
    if (!data.length || $('#treemap').clientWidth < 10 || $('#treemap').clientHeight < 10) return;
    state.hoverItem = null;
    try {
      state.treebox = new window.treebox({
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        data,
        domElement: $('#treemap'),
        eventHandler: handleTreeboxEvent,
        style: {
          gap: state.settings.frames ? 4 : 2,
          cornerRadius: 0,
          fontFamily: '"Segoe UI", sans-serif',
          minFontSize: 6,
          maxFontSize: 13,
          fontWeight: 'normal',
          textColor: state.settings.labels ? '#f7f9fc' : 'rgba(0,0,0,0)',
          textStroke: state.settings.labels ? 'rgba(5,8,12,.75)' : null,
          textAlign: 'start',
          textPadding: 5,
          hoverOpacity: .56,
          hoverFilter: 'brightness(112%) saturate(115%)'
        }
      });
      const zoomItem = state.treeItems.get(oldZoom);
      if (zoomItem && zoomItem.children && oldZoom !== state.rootId) {
        state.treebox.zoomTo(zoomItem, { animate: false }).catch(() => {});
      }
    } catch (error) {
      console.error(error);
      showToast(`The treemap could not be drawn: ${error.message}`);
    }
  }

  function handleTreeboxEvent(type, payload) {
    if (type === 'hover') {
      state.hoverItem = payload || null;
      if (payload) {
        const node = state.nodes.get(payload.nodeId);
        if (payload.kind === 'extension') {
          $('#hover-detail').textContent = `${payload.text.replace('\n', ' · ')} · ${formatNumber(payload.count)} files in ${node?.name || ''}`;
        } else if (node) {
          $('#hover-detail').textContent = `${formatBytes(nodeSize(node))} · ${formatNumber(nodeFileCount(node))} files`;
        }
      } else $('#hover-detail').textContent = '';
    } else if (type === 'zoom') {
      if (payload.node && payload.node.kind === 'directory') {
        state.activeTreeNodeId = payload.node.nodeId;
        selectDirectory(payload.node.nodeId, { zoom: false, keepExtension: true });
      } else {
        state.activeTreeNodeId = state.rootId;
        renderBreadcrumb(state.rootId);
      }
      $('#zoom-out-button').disabled = !payload.canZoomOut;
    } else if (type === 'open' && payload) {
      const node = state.nodes.get(payload.nodeId);
      if (node) window.diskScope.open(node.path).then((error) => { if (error) showToast(error); }).catch((error) => showToast(error.message));
    }
  }

  function clearScanData() {
    if (state.treebox) state.treebox.destroy();
    state.treebox = null;
    state.treeItems.clear();
    state.nodes.clear();
    state.nodePaths.clear();
    state.extensions.clear();
    state.sortedExtensions = [];
    state.expanded.clear();
    state.rootId = null;
    state.selectedId = null;
    state.activeTreeNodeId = null;
    state.highlightExtension = null;
    state.highlightTotals = null;
    state.pendingExtension = null;
    state.filtering = false;
    state.filterRequest += 1;
    state.filterLockUntil = 0;
    state.hoverItem = null;
    updateViewLabels();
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
    $('#largest-rows').innerHTML = '';
    $('#breadcrumb').textContent = state.directory;
    $('#hover-detail').textContent = '';
    $('#empty-state').classList.remove('hidden');
    renderLargest();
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
      $('#path-input').value = state.directory;
      $('#breadcrumb').textContent = state.directory;
      $('#stop-button').disabled = false;
      $('#refresh-button').disabled = true;
      $('#scan-overlay').classList.remove('hidden');
      setStatus('Scanning', 'loader-circle');
      updateStatus();
    } catch (error) {
      state.scanning = false;
      setStatus('Unable to scan', 'circle-alert');
      showToast(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
    }
  }

  async function cancelScan() {
    if (!state.scanning || state.jobId === null) return;
    const jobId = state.jobId;
    await window.diskScope.cancelScan(jobId);
    state.scanning = false;
    state.pendingExtension = null;
    updateViewLabels();
    renderExtensions();
    updateSelectionDetail();
    $('#stop-button').disabled = true;
    $('#refresh-button').disabled = false;
    $('#scan-overlay').classList.add('hidden');
    setStatus('Stopped', 'circle-stop');
    scheduleTreeBuild(true);
  }

  function onScanState(message) {
    if (message.jobId !== state.jobId) return;
    const queuedExtension = message.status === 'complete' ? state.pendingExtension : null;
    if (message.status !== 'complete') state.pendingExtension = null;
    updateViewLabels();
    state.scanning = false;
    $('#stop-button').disabled = true;
    $('#refresh-button').disabled = false;
    $('#scan-overlay').classList.add('hidden');
    if (message.status === 'complete') {
      state.largest = message.largest || [];
      setStatus('Ready', 'check-circle-2');
      const root = state.nodes.get(state.rootId);
      if (root && root.children.length < 16) {
        for (const child of root.children) state.expanded.add(child);
      }
    } else if (message.status === 'cancelled') setStatus('Stopped', 'circle-stop');
    else if (message.status === 'error') {
      setStatus('Scan error', 'circle-alert');
      showToast(message.error || 'The scan could not be completed.', 6500);
    }
    scheduleTreeBuild(true);
    scheduleUiUpdate(true);
    renderLargest();
    updateStatus();
    if (queuedExtension) selectExtension(queuedExtension, false);
  }

  function setStatus(text, icon) {
    $('#status-text').textContent = text;
    $('#status-icon').innerHTML = `<i data-lucide="${icon}"></i>`;
    refreshIcons();
  }

  function updateStatus() {
    const progress = state.progress;
    $('#scan-stats').textContent = `${formatNumber(progress.totalFiles)} files · ${formatBytes(progress[METRIC() === 'logical' ? 'totalLogical' : 'totalPhysical'])}${progress.totalErrors ? ` · ${progress.totalErrors} unreadable` : ''}`;
    const root = state.nodes.get(state.rootId);
    $('#root-summary').textContent = root ? `${formatBytes(nodeSize(root))} in ${formatNumber(nodeFileCount(root))} files` : '';
    $('#scan-overlay-text').textContent = `${formatNumber(progress.totalDirectories)} folders · ${formatNumber(progress.totalFiles)} files scanned`;
  }

  async function chooseDirectory() {
    try {
      const directory = await window.diskScope.chooseDirectory(state.directory);
      if (directory) startScan(directory);
    } catch (error) { showToast(error.message); }
  }

  function parentDirectory() {
    if (!state.directory) return;
    const normalized = state.directory.replace(/[\\/]+$/, '');
    if (!normalized || /^[A-Za-z]:$/.test(normalized) || !normalized.includes('/') && !normalized.includes('\\')) return;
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
    if (tab === 'largest') renderLargest();
    else renderDirectoryRows();
  }

  const menuDefinitions = {
    file: [
      { label: 'Open folder…', icon: 'folder-open', shortcut: 'Ctrl+O', action: chooseDirectory },
      { label: 'Rescan current folder', icon: 'refresh-cw', shortcut: 'F5', action: () => startScan() },
      { label: 'Stop scan', icon: 'square', shortcut: 'Ctrl+.', action: cancelScan },
      { divider: true },
      { label: 'Exit', icon: 'log-out', action: () => window.close() }
    ],
    edit: [
      { label: 'Select scan root', icon: 'folder-root', action: () => state.rootId !== null && selectDirectory(state.rootId) },
      { label: 'Reveal selection in file manager', icon: 'folder-search', action: revealSelected },
      { label: 'Open selected folder', icon: 'external-link', action: openSelected },
      { divider: true },
      { label: 'Clear extension filter', icon: 'eraser', action: clearHighlight }
    ],
    view: [
      { label: 'Directory tree', icon: 'folder-tree', action: () => switchTab('all') },
      { label: 'Largest files', icon: 'list-ordered', action: () => switchTab('largest') },
      { divider: true },
      { label: 'Zoom to selected directory', icon: 'zoom-in', action: () => selectDirectory(state.selectedId) },
      { label: 'Zoom out', icon: 'zoom-out', shortcut: 'Esc', action: () => state.treebox?.zoomOut() },
      { label: 'Treemap settings', icon: 'sliders-horizontal', action: toggleOptions }
    ],
    tools: [
      { label: 'Use logical file size', icon: 'ruler', action: () => { $('#use-logical').checked = true; $('#use-logical').dispatchEvent(new Event('change')); } },
      { label: 'Use allocated file size', icon: 'database', action: () => { $('#use-logical').checked = false; $('#use-logical').dispatchEvent(new Event('change')); } },
      { divider: true },
      { label: 'Keyboard shortcuts', icon: 'keyboard', action: showShortcuts }
    ],
    help: [
      { label: 'Treebox controls', icon: 'mouse-pointer-2', action: showShortcuts },
      { label: 'About DiskScope', icon: 'info', action: () => window.diskScope.showAbout() }
    ]
  };

  function showShortcuts() {
    showToast('Treemap: click to zoom, drag to frame, scroll or Escape to zoom out.\nKeyboard: arrows to choose, Enter to zoom, Shift+Enter to open.\nScan: Ctrl+O opens a folder, F5 rescans, Ctrl+. stops.', 7500);
  }

  function revealSelected() {
    const node = selectedNode();
    if (node) window.diskScope.reveal(node.path).catch((error) => showToast(error.message));
  }

  function openSelected() {
    const node = selectedNode();
    if (node) window.diskScope.open(node.path).then((error) => { if (error) showToast(error); }).catch((error) => showToast(error.message));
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
    updateViewLabels();
    renderDirectoryRows();
    renderExtensions();
    renderLargest();
    updateSelectionDetail();
    updateStatus();
    if (hadAppliedFilter) scheduleTreeBuild(true);
    if (!state.scanning) setStatus('Ready', 'check-circle-2');
  }

  function closeMenus() {
    $('#menu-popover').classList.add('hidden');
    document.querySelectorAll('.menu-button').forEach((button) => button.classList.remove('open'));
  }

  function openMenu(button) {
    const name = button.dataset.menu;
    const popover = $('#menu-popover');
    if (!popover.classList.contains('hidden') && popover.dataset.menu === name) {
      closeMenus();
      return;
    }
    closeMenus();
    $('#treemap-options').classList.add('hidden');
    popover.dataset.menu = name;
    popover.style.left = `${button.offsetLeft}px`;
    popover.innerHTML = menuDefinitions[name].map((item, index) => item.divider
      ? '<div class="menu-divider"></div>'
      : `<button role="menuitem" data-menu-index="${index}"><i data-lucide="${item.icon}"></i><span>${item.label}</span>${item.shortcut ? `<span class="shortcut">${item.shortcut}</span>` : ''}</button>`).join('');
    popover.classList.remove('hidden');
    button.classList.add('open');
    popover.querySelectorAll('[data-menu-index]').forEach((entry) => entry.addEventListener('click', () => {
      const item = menuDefinitions[name][Number(entry.dataset.menuIndex)];
      closeMenus();
      item.action?.();
    }));
    refreshIcons();
  }

  function toggleOptions() {
    closeMenus();
    $('#treemap-options').classList.toggle('hidden');
  }

  function bindEvents() {
    $('#open-button').addEventListener('click', chooseDirectory);
    $('#empty-open-button').addEventListener('click', chooseDirectory);
    $('#refresh-button').addEventListener('click', () => startScan());
    $('#stop-button').addEventListener('click', cancelScan);
    $('#up-button').addEventListener('click', parentDirectory);
    $('#scan-button').addEventListener('click', () => startScan($('#path-input').value));
    $('#path-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); startScan(event.target.value); }
      event.stopPropagation();
    });
    $('#all-files-tab').addEventListener('click', () => switchTab('all'));
    $('#largest-files-tab').addEventListener('click', () => switchTab('largest'));
    $('#zoom-out-button').addEventListener('click', () => state.treebox?.zoomOut());
    $('#zoom-in-button').addEventListener('click', () => selectDirectory(state.selectedId));
    $('#treemap-settings-button').addEventListener('click', toggleOptions);
    $('#clear-selection').addEventListener('click', clearHighlight);
    $('#breadcrumb').addEventListener('click', (event) => {
      const button = event.target.closest('[data-breadcrumb]');
      if (button) selectDirectory(Number(button.dataset.breadcrumb));
    });

    $('#directory-rows').addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-toggle]');
      if (toggle) {
        event.stopPropagation();
        const id = Number(toggle.dataset.toggle);
        if (state.expanded.has(id)) state.expanded.delete(id);
        else state.expanded.add(id);
        renderDirectoryRows();
        return;
      }
      const row = event.target.closest('[data-id]');
      if (row) selectDirectory(Number(row.dataset.id));
    });
    $('#directory-rows').addEventListener('dblclick', (event) => {
      const row = event.target.closest('[data-id]');
      if (row) {
        const id = Number(row.dataset.id);
        if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
        renderDirectoryRows();
      }
    });
    $('#directory-scroll').addEventListener('scroll', renderDirectoryRows, { passive: true });
    $('#extension-rows').addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.pointerType === 'touch') return;
      const row = event.target.closest('[data-extension]');
      if (!row) return;
      event.preventDefault();
      selectExtension(row.dataset.extension);
    });
    $('#extension-rows').addEventListener('click', (event) => {
      const row = event.target.closest('[data-extension]');
      if (row) selectExtension(row.dataset.extension);
    });
    $('#extension-rows').addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest('[data-extension]');
      if (!row) return;
      event.preventDefault();
      selectExtension(row.dataset.extension);
    });
    $('#extension-scroll').addEventListener('scroll', renderExtensions, { passive: true });
    $('#largest-rows').addEventListener('click', (event) => {
      const row = event.target.closest('[data-path]');
      if (!row) return;
      const separator = Math.max(row.dataset.path.lastIndexOf('/'), row.dataset.path.lastIndexOf('\\'));
      const parent = row.dataset.path.slice(0, separator);
      const id = state.nodePaths.get(parent);
      if (id !== undefined) selectDirectory(id, { keepExtension: true });
      selectExtension(row.dataset.extension, false);
    });
    $('#largest-rows').addEventListener('dblclick', (event) => {
      const row = event.target.closest('[data-path]');
      if (row) window.diskScope.open(row.dataset.path).then((error) => { if (error) showToast(error); });
    });
    $('#treemap').addEventListener('click', (event) => {
      if ((event.ctrlKey || event.metaKey) || !state.hoverItem) return;
      const item = state.hoverItem;
      if (item.kind === 'extension') {
        state.selectedId = item.nodeId;
        selectExtension(item.extension, false);
      } else selectDirectory(item.nodeId, { zoom: false });
    });

    document.querySelectorAll('[data-sort]').forEach((button) => button.addEventListener('click', () => {
      const key = button.dataset.sort;
      if (key === 'proportion' || key === 'percentage') state.sortKey = key;
      else if (state.sortKey === key) state.sortAscending = !state.sortAscending;
      else { state.sortKey = key; state.sortAscending = key === 'name'; }
      renderDirectoryRows();
    }));

    $('#show-labels').addEventListener('change', (event) => { state.settings.labels = event.target.checked; scheduleTreeBuild(true); });
    $('#show-frames').addEventListener('change', (event) => { state.settings.frames = event.target.checked; scheduleTreeBuild(true); });
    $('#use-logical').addEventListener('change', (event) => {
      state.settings.logical = event.target.checked;
      sortExtensions();
      scheduleTreeBuild(true);
      scheduleUiUpdate();
    });
    $('#max-depth').addEventListener('change', (event) => { state.settings.maxDepth = Number(event.target.value); scheduleTreeBuild(true); });

    document.querySelectorAll('.menu-button').forEach((button) => {
      button.addEventListener('click', (event) => { event.stopPropagation(); openMenu(button); });
      button.addEventListener('pointerenter', () => { if (!$('#menu-popover').classList.contains('hidden')) openMenu(button); });
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('#menu-popover')) closeMenus();
      if (!event.target.closest('#treemap-options') && !event.target.closest('#treemap-settings-button')) $('#treemap-options').classList.add('hidden');
    });

    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); chooseDirectory(); return; }
      if (event.key === 'F5') { event.preventDefault(); startScan(); return; }
      if (event.ctrlKey && event.key === '.') { event.preventDefault(); cancelScan(); return; }
      if (event.key === 'Escape' && (!$('#menu-popover').classList.contains('hidden') || !$('#treemap-options').classList.contains('hidden'))) {
        closeMenus(); $('#treemap-options').classList.add('hidden'); event.preventDefault(); return;
      }
      if (event.target.closest('canvas, input, button, select')) return;
      if (event.key === 'Escape') { state.treebox?.zoomOut(); return; }
      const currentIndex = state.visibleRows.findIndex((node) => node.id === state.selectedId);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = state.visibleRows[currentIndex + (event.key === 'ArrowDown' ? 1 : -1)];
        if (next) selectDirectory(next.id, { zoom: false });
        revealSelectionInTree();
      } else if (event.key === 'ArrowRight' && state.selectedId !== null) {
        event.preventDefault();
        const node = selectedNode();
        if (!state.expanded.has(node.id)) state.expanded.add(node.id);
        else if (node.children.length) selectDirectory(node.children[0], { zoom: false });
        renderDirectoryRows();
      } else if (event.key === 'ArrowLeft' && state.selectedId !== null) {
        event.preventDefault();
        const node = selectedNode();
        if (state.expanded.has(node.id)) state.expanded.delete(node.id);
        else if (node.parentId !== null) selectDirectory(node.parentId, { zoom: false });
        renderDirectoryRows();
      } else if (event.key === 'Enter' && state.selectedId !== null) {
        event.preventDefault(); selectDirectory(state.selectedId);
      }
    });
    window.addEventListener('resize', () => { renderDirectoryRows(); renderExtensions(); });
  }

  async function updateMemory() {
    try {
      const metrics = await window.diskScope.getMetrics();
      $('#memory-usage').textContent = `Memory ${formatBytes(metrics.memory)}`;
    } catch { /* The status bar remains useful if a metric is unavailable. */ }
  }

  function animateScreenshot() {
    if (!state.screenshotMode) return;
    let frames = 0;
    const frame = () => {
      frames += 1;
      if (frames >= 120) window.diskScope.notifyScreenshotReady();
      else requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  async function initialize() {
    refreshIcons();
    bindEvents();
    window.diskScope.onScanBatch(applyBatch);
    window.diskScope.onScanState(onScanState);
    try {
      const initial = await window.diskScope.getInitialState();
      state.directory = initial.directory;
      state.screenshotMode = initial.screenshotMode;
      $('#path-input').value = initial.directory;
      $('#path-input').title = `${initial.platform} · ${initial.cpus} logical processors`;
      await startScan(initial.directory);
      updateMemory();
      setInterval(updateMemory, 5000);
      animateScreenshot();
    } catch (error) {
      setStatus('Startup error', 'circle-alert');
      showToast(error.message, 10000);
    }
  }

  initialize();
})();
