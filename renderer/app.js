'use strict';

(() => {
  const $ = (selector) => document.querySelector(selector);
  const EMPTY_EXTENSION = '(no extension)';
  const ROW_HEIGHT = 28;
  const RESTING_TILE_OPACITY = 0.82;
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
  const METRIC = () => state.settings.logical ? 'logical' : 'physical';

  const RELEASE_BASE = 'https://github.com/KevinWang15/diskscope/releases/latest/download';
  const AGENT_COMMANDS = {
    'linux-x64': {
      download: `curl -fsSL ${RELEASE_BASE}/diskscope-agent-linux-x64 -o diskscope-agent && chmod +x diskscope-agent`,
      run: (pin) => `./diskscope-agent --client ${pin}`
    },
    'linux-arm64': {
      download: `curl -fsSL ${RELEASE_BASE}/diskscope-agent-linux-arm64 -o diskscope-agent && chmod +x diskscope-agent`,
      run: (pin) => `./diskscope-agent --client ${pin}`
    },
    'darwin-arm64': {
      download: `curl -fsSL ${RELEASE_BASE}/diskscope-agent-darwin-arm64 -o diskscope-agent && chmod +x diskscope-agent`,
      run: (pin) => `./diskscope-agent --client ${pin}`
    },
    'darwin-x64': {
      download: `curl -fsSL ${RELEASE_BASE}/diskscope-agent-darwin-x64 -o diskscope-agent && chmod +x diskscope-agent`,
      run: (pin) => `./diskscope-agent --client ${pin}`
    },
    'win32-x64': {
      download: `irm ${RELEASE_BASE}/diskscope-agent-win32-x64.exe -OutFile diskscope-agent.exe`,
      run: (pin) => `.\\diskscope-agent.exe --client ${pin}`
    },
    node: {
      download: 'git clone https://github.com/KevinWang15/diskscope.git && cd diskscope',
      run: (pin) => `node src/agent/cli.js --client ${pin}`
    }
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
    screenshotMode: false
  };

  const extensionDescriptions = {
    '(no extension)': 'Files without an extension',
    exe: 'Executable application', dll: 'Dynamic Link Library', msi: 'Windows Installer package',
    app: 'macOS application', dmg: 'macOS disk image', pkg: 'Installer package',
    deb: 'Debian package', rpm: 'RPM package', appimage: 'Linux AppImage',
    zip: 'ZIP archive', rar: 'RAR archive', '7z': '7-Zip archive', gz: 'Gzip archive',
    tar: 'TAR archive', bz2: 'Bzip2 archive', xz: 'XZ archive', zst: 'Zstandard archive',
    iso: 'Disk image', asar: 'Electron archive',
    js: 'JavaScript source', mjs: 'JavaScript module', cjs: 'CommonJS module',
    jsx: 'JavaScript JSX', ts: 'TypeScript source', tsx: 'TypeScript TSX',
    vue: 'Vue component', svelte: 'Svelte component', wasm: 'WebAssembly binary',
    json: 'JSON data', map: 'Source map', html: 'HTML document', htm: 'HTML document',
    css: 'Stylesheet', scss: 'Sass stylesheet', less: 'Less stylesheet',
    png: 'PNG image', jpg: 'JPEG image', jpeg: 'JPEG image', gif: 'GIF image',
    svg: 'Vector image', ico: 'Icon image', icns: 'macOS icon', webp: 'WebP image',
    avif: 'AVIF image', heic: 'HEIC image', bmp: 'Bitmap image', tiff: 'TIFF image',
    mp3: 'MP3 audio', wav: 'WAV audio', flac: 'Lossless audio', ogg: 'Ogg audio',
    m4a: 'AAC audio', aac: 'AAC audio', mp4: 'MP4 video', mov: 'QuickTime video',
    mkv: 'Matroska video', webm: 'WebM video', avi: 'AVI video',
    pdf: 'PDF document', doc: 'Word document', docx: 'Word document',
    xlsx: 'Excel spreadsheet', pptx: 'PowerPoint deck', epub: 'EPUB e-book',
    txt: 'Plain text', md: 'Markdown document', rtf: 'Rich Text document',
    csv: 'CSV table', parquet: 'Parquet dataset',
    log: 'Log file', tmp: 'Temporary file', bak: 'Backup file', cache: 'Cache file',
    pak: 'Packed resource', bin: 'Binary data', dat: 'Data file', db: 'Database file',
    sqlite: 'SQLite database', sql: 'SQL script', pdb: 'Debug symbols',
    node: 'Native Node addon', so: 'Shared library', dylib: 'Dynamic library',
    a: 'Static library', lib: 'Library archive', o: 'Object file', obj: 'Object file',
    jar: 'Java archive', class: 'Java bytecode', java: 'Java source',
    py: 'Python source', pyc: 'Compiled Python', go: 'Go source', rb: 'Ruby source',
    php: 'PHP source', swift: 'Swift source', kt: 'Kotlin source',
    rs: 'Rust source', cpp: 'C++ source', cc: 'C++ source', c: 'C source',
    h: 'C/C++ header', hpp: 'C++ header', cs: 'C# source',
    sh: 'Shell script', bat: 'Batch script', ps1: 'PowerShell script',
    xml: 'XML document', yml: 'YAML config', yaml: 'YAML config', toml: 'TOML config',
    ini: 'INI config', env: 'Environment config', lock: 'Lockfile',
    pem: 'Certificate / key', crt: 'Certificate', key: 'Private key',
    woff: 'Web font', woff2: 'Web font', ttf: 'TrueType font', otf: 'OpenType font'
  };

  // Curated dark-mode jewel tones: rich contrast for crisp white labels.
  const palette = [
    '#4c94d4', '#3da682', '#d26e5a', '#cfa445', '#956cc9', '#3ba3b0',
    '#cf6693', '#6d82cc', '#c97e42', '#64a95e', '#c25b66', '#72899e'
  ];
  const preferredColors = {
    '(no extension)': '#4a8ec9',
    zip: '#cf5a55', rar: '#cf5a55', '7z': '#cf5a55', gz: '#c96254', tar: '#c66a4e', asar: '#5a82c9',
    js: '#d4ac3f', mjs: '#d4ac3f', cjs: '#caa23b', jsx: '#d89d3e',
    ts: '#4396d4', tsx: '#4b8fd4', json: '#89aa52', map: '#69788a',
    png: '#4fa86e', jpg: '#4fa86e', jpeg: '#4fa86e', gif: '#50a67e', webp: '#4ba486', svg: '#a472c9',
    exe: '#d26d4f', dll: '#8f6db8', node: '#b8687f', so: '#a96a88', dylib: '#a96a88', pdb: '#65a365',
    pak: '#5d8199', bin: '#647d96', dat: '#c46c91', wasm: '#7c6cd1',
    md: '#5893c9', txt: '#6e8ea8', pdf: '#cb5656', html: '#d17347', css: '#5280cf',
    mp4: '#c45e8e', mov: '#c45e8e', mkv: '#b85a8a', mp3: '#4aa6a6', wav: '#4aa6a6'
  };

  function loadStorage(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch { /* Ignore storage quota or sandbox restrictions. */ }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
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

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
    return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
  }

  function displayExtension(extension) {
    return extension === EMPTY_EXTENSION ? '(none)' : `.${extension}`;
  }

  function descriptionForExtension(extension) {
    if (extensionDescriptions[extension]) return extensionDescriptions[extension];
    return `${extension.toUpperCase()} files`;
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

  function colorString(color, alpha = 1) {
    return `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${alpha})`;
  }

  function adjustColor(hex, amount, alpha) {
    const color = parseHex(hex);
    const target = amount >= 0 ? 255 : 0;
    const fraction = Math.abs(amount);
    return colorString({
      r: color.r + (target - color.r) * fraction,
      g: color.g + (target - color.g) * fraction,
      b: color.b + (target - color.b) * fraction
    }, alpha);
  }

  function dimColor(hex, alpha) {
    const color = parseHex(hex);
    return colorString({ r: 24 + color.r * 0.14, g: 30 + color.g * 0.14, b: 38 + color.b * 0.14 }, alpha);
  }

  function createTileGradient(ctx, bounds, base, selected, alpha) {
    const gradient = ctx.createLinearGradient(bounds.x0, bounds.y1, bounds.x0, bounds.y0);
    gradient.addColorStop(0, adjustColor(base, selected ? 0.16 : -0.24, alpha));
    gradient.addColorStop(0.55, adjustColor(base, selected ? 0.30 : -0.02, alpha));
    gradient.addColorStop(1, adjustColor(base, selected ? 0.46 : 0.14, alpha));
    return gradient;
  }

  function paintItem({ ctx, hovering, item, bounds }) {
    let base;
    if (item.kind === 'extension') {
      base = colorForExtension(item.extension);
    } else if (state.highlightExtension) {
      base = colorForExtension(state.highlightExtension);
    } else if (item.dominantExtension && item.dominantExtension !== EMPTY_EXTENSION) {
      base = colorForExtension(item.dominantExtension);
    } else {
      base = palette[hashText(`${item.nodeId}:${item.name || item.text}`) % palette.length];
    }
    const selected = item.kind === 'extension' && item.extension === state.highlightExtension;
    // Treebox paints labels separately, so the fill stays subtly translucent at rest.
    const alpha = selected || hovering ? 1 : RESTING_TILE_OPACITY;
    const dimmed = state.highlightExtension && item.kind === 'extension' && !selected;
    if (dimmed) return dimColor(base, alpha);
    return createTileGradient(ctx, bounds, base, selected, alpha);
  }

  function paintPart({ ctx, hovering, bounds, part }) {
    const base = part.extension ? colorForExtension(part.extension) : '#556577';
    const selected = Boolean(part.extension && part.extension === state.highlightExtension);
    const alpha = selected || hovering ? 1 : RESTING_TILE_OPACITY;
    return createTileGradient(ctx, bounds, base, selected, alpha);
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

  function isRemote() {
    return state.mode === 'remote';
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

  function computeTreeSearchMatches() {
    const query = state.treeQuery.trim().toLowerCase();
    if (!query) return null;
    const included = new Set();
    for (const node of state.nodes.values()) {
      if (state.highlightTotals && node.id !== state.rootId && nodeFileCount(node) === 0) continue;
      if (node.name.toLowerCase().includes(query) || node.path.toLowerCase().includes(query)) {
        let cursor = node;
        while (cursor && !included.has(cursor.id)) {
          included.add(cursor.id);
          cursor = state.nodes.get(cursor.parentId);
        }
      }
    }
    return included;
  }

  function flattenDirectories() {
    const rows = [];
    const searchMatches = computeTreeSearchMatches();
    function visit(id) {
      const node = state.nodes.get(id);
      if (!node || (state.highlightTotals && id !== state.rootId && nodeFileCount(node) === 0)) return;
      if (searchMatches && !searchMatches.has(id)) return;
      rows.push(node);
      if (!searchMatches && !state.expanded.has(id)) return;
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
    const container = $('#directory-rows');
    const queryActive = Boolean(state.treeQuery.trim());
    if (!rows.length && queryActive && state.rootId !== null) {
      spacer.style.height = '120px';
      container.innerHTML = `<div class="empty-list">No folders match “${escapeHtml(state.treeQuery.trim())}”.</div>`;
      updateSortMarks();
      return;
    }
    spacer.style.height = `${rows.length * ROW_HEIGHT}px`;
    const first = Math.max(0, Math.floor(scroll.scrollTop / ROW_HEIGHT) - 8);
    const last = Math.min(rows.length, Math.ceil((scroll.scrollTop + scroll.clientHeight) / ROW_HEIGHT) + 8);
    const root = state.nodes.get(state.rootId);
    const filterColor = state.highlightExtension ? colorForExtension(state.highlightExtension) : null;
    const html = [];
    for (let index = first; index < last; index += 1) {
      const node = rows[index];
      const hasChildren = visibleChildren(node).length > 0;
      const expanded = queryActive || state.expanded.has(node.id);
      const parent = state.nodes.get(node.parentId);
      const physical = nodeMetric(node, 'physical');
      const logical = nodeMetric(node, 'logical');
      const percentage = parent ? nodeSize(node) / Math.max(1, nodeSize(parent)) : 1;
      const rootPercentage = root?.complete ? nodeSize(node) / Math.max(1, nodeSize(root)) : null;
      const isRoot = node.id === state.rootId;
      const isMuted = Boolean(node.aliasOf || node.mounted);
      const barEmpty = percentage <= 0;
      const barStyle = barEmpty
        ? 'width:0%'
        : filterColor
          ? `width:${Math.min(100, percentage * 100).toFixed(2)}%;background:${filterColor}`
          : `width:${Math.min(100, percentage * 100).toFixed(2)}%`;
      const rowBadge = node.mounted
        ? '<span class="row-tag">mount</span>'
        : node.aliasOf ? '<span class="row-tag">alias</span>' : '';
      html.push(`<div class="directory-row${node.id === state.selectedId ? ' selected' : ''}${isRoot ? ' root-row' : ''}${node.error ? ' partial' : ''}${isMuted ? ' muted-row' : ''}" data-id="${node.id}" style="top:${index * ROW_HEIGHT}px;position:absolute;left:0;right:0" title="${escapeHtml(directoryTooltip(node))}">
        <span class="tree-name" style="--indent:${node.depth}">
          <button class="tree-toggle${hasChildren ? '' : ' placeholder'}" data-toggle="${node.id}" tabindex="-1" aria-label="${expanded ? 'Collapse' : 'Expand'} ${escapeHtml(node.name)}"><i data-lucide="chevron-${expanded ? 'down' : 'right'}"></i></button>
          <i data-lucide="${isRoot ? 'hard-drive' : (hasChildren && expanded ? 'folder-open' : 'folder')}"></i>
          <span class="name-label">${escapeHtml(node.name)}</span>${rowBadge}${node.error ? `<span class="error-mark" role="img" aria-label="${escapeHtml(node.error)}" title="${escapeHtml(node.error)}"><i data-lucide="triangle-alert"></i></span>` : ''}
        </span>
        <span><span class="proportion-track"><span class="proportion-fill${barEmpty ? ' is-empty' : ''}" style="${barStyle}"></span></span></span>
        <span class="num-col">${rootPercentage === null ? '…' : formatPercent(rootPercentage)}</span>
        <span class="num-col" title="${formatNumber(physical)} bytes">${formatBytes(physical)}${node.complete ? '' : '…'}</span>
        <span class="num-col dim-col" title="${formatNumber(logical)} bytes">${formatBytes(logical)}${node.complete ? '' : '…'}</span>
        <span class="num-col dim-col">${node.complete ? formatNumber(nodeFileCount(node)) : '…'}</span>
      </div>`);
    }
    container.innerHTML = html.join('');
    refreshIcons();
    updateSortMarks();
  }

  function updateSortMarks() {
    document.querySelectorAll('[data-sort]').forEach((button) => {
      const active = button.dataset.sort === state.sortKey;
      button.classList.toggle('active-sort', active);
      const marker = button.querySelector('.sortmark');
      if (marker) marker.textContent = active ? (state.sortAscending ? '▲' : '▼') : '';
    });
    document.querySelectorAll('[data-largest-sort]').forEach((button) => {
      const active = button.dataset.largestSort === state.largestSortKey;
      button.classList.toggle('active-sort', active);
      const marker = button.querySelector('.sortmark');
      if (marker) marker.textContent = active ? (state.largestSortAscending ? '▲' : '▼') : '';
    });
    document.querySelectorAll('[data-ext-sort]').forEach((button) => {
      const active = button.dataset.extSort === state.extSortKey;
      button.classList.toggle('active-sort', active);
      const marker = button.querySelector('.sortmark');
      if (marker) marker.textContent = active ? (state.extSortAscending ? '▲' : '▼') : '';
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

  function filteredExtensionsList() {
    const query = state.extensionQuery.trim().toLowerCase();
    if (!query) return state.sortedExtensions;
    return state.sortedExtensions.filter((group) =>
      group.extension.toLowerCase().includes(query)
      || displayExtension(group.extension).toLowerCase().includes(query)
      || descriptionForExtension(group.extension).toLowerCase().includes(query)
    );
  }

  function renderCompositionBar(total) {
    const bar = $('#extension-bar');
    if (!bar) return;
    if (!state.sortedExtensions.length || total <= 0) {
      bar.innerHTML = '';
      return;
    }
    const metric = METRIC();
    const bySize = [...state.extensions.values()]
      .filter((group) => (group[metric] || 0) > 0)
      .sort((a, b) => (b[metric] || 0) - (a[metric] || 0));
    const top = bySize.slice(0, 8);
    let shownWeight = 0;
    const segments = [];
    for (const group of top) {
      const value = group[metric] || 0;
      const pct = (value / total) * 100;
      if (pct < 0.8 && segments.length >= 4) break;
      shownWeight += value;
      const active = group.extension === state.highlightExtension;
      const dimmed = Boolean(state.highlightExtension && !active);
      segments.push(`<button type="button" class="composition-seg${active ? ' active' : ''}${dimmed ? ' dimmed' : ''}" data-bar-ext="${escapeHtml(group.extension)}" style="flex:${value};background:${colorForExtension(group.extension)}" title="${escapeHtml(displayExtension(group.extension))} · ${formatBytes(value)} (${formatPercent(value / total)}) — click to filter" aria-label="Filter ${escapeHtml(displayExtension(group.extension))}"></button>`);
    }
    const remainder = Math.max(0, total - shownWeight);
    if (remainder > 0 && bySize.length > segments.length) {
      const dimmed = Boolean(state.highlightExtension);
      segments.push(`<span class="composition-seg${dimmed ? ' dimmed' : ''}" style="flex:${remainder};background:#455365" title="Other file types · ${formatBytes(remainder)} (${formatPercent(remainder / total)})"></span>`);
    }
    bar.innerHTML = segments.join('');
  }

  function renderExtensions() {
    const total = [...state.extensions.values()].reduce((sum, group) => sum + (group[METRIC()] || 0), 0);
    renderCompositionBar(total);

    const rows = filteredExtensionsList();
    const scroll = $('#extension-scroll');
    const top = scroll.scrollTop;
    const entire = $('#extension-rows');
    entire.style.position = 'relative';
    entire.setAttribute('aria-busy', String(state.filtering));

    if (!rows.length && state.extensionQuery.trim()) {
      entire.style.height = '100px';
      entire.innerHTML = `<div class="empty-list">No types match “${escapeHtml(state.extensionQuery.trim())}”.</div>`;
    } else {
      entire.style.height = `${rows.length * ROW_HEIGHT}px`;
      const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - 5);
      const last = Math.min(rows.length, Math.ceil((top + scroll.clientHeight) / ROW_HEIGHT) + 5);
      const html = [];
      for (let index = first; index < last; index += 1) {
        const group = rows[index];
        const selected = group.extension === state.highlightExtension || group.extension === state.pendingExtension;
        const pending = group.extension === state.pendingExtension;
        const color = colorForExtension(group.extension);
        const share = group[METRIC()] / Math.max(1, total);
        const desc = descriptionForExtension(group.extension);
        html.push(`<div class="extension-row${selected ? ' selected' : ''}${pending ? ' pending' : ''}" data-extension="${escapeHtml(group.extension)}" style="top:${index * ROW_HEIGHT}px;position:absolute;left:0;right:0;--row-color:${color};--share:${Math.min(100, share * 100).toFixed(1)}%" role="button" tabindex="0" aria-pressed="${selected}" aria-busy="${pending}" aria-label="Filter ${escapeHtml(displayExtension(group.extension))} files" title="${escapeHtml(displayExtension(group.extension))} — ${escapeHtml(desc)} (${formatNumber(group.count)} files)">
          <span>${escapeHtml(displayExtension(group.extension))}</span>
          <span><span class="color-swatch" style="background:${color}"></span></span>
          <span>${escapeHtml(desc)}</span>
          <span title="${formatNumber(group[METRIC()])} bytes">${formatBytes(group[METRIC()])}</span>
          <span>${formatPercent(share)}</span>
        </div>`);
      }
      entire.innerHTML = html.join('');
    }
    $('#extension-count').textContent = state.extensionQuery.trim()
      ? `${rows.length}/${state.sortedExtensions.length}`
      : `${state.sortedExtensions.length} types`;
    const clearBtn = $('#clear-selection');
    const filterActive = Boolean(state.highlightExtension || state.pendingExtension);
    clearBtn.disabled = !filterActive;
    clearBtn.classList.toggle('filter-active', filterActive);
    const clearLabel = clearBtn.querySelector('span');
    if (clearLabel) {
      clearLabel.textContent = state.highlightExtension
        ? `Clear ${selectedExtensionLabel()}`
        : 'Clear filter';
    }
    updateSortMarks();
  }

  function sortedLargestFiles(files) {
    const list = [...files];
    const query = state.treeQuery.trim().toLowerCase();
    const filtered = query
      ? list.filter((file) => file.name.toLowerCase().includes(query) || file.path.toLowerCase().includes(query))
      : list;
    const key = state.largestSortKey;
    filtered.sort((left, right) => {
      let diff = 0;
      if (key === 'name') diff = left.name.localeCompare(right.name, undefined, { numeric: true });
      else if (key === 'folder') diff = left.path.localeCompare(right.path, undefined, { numeric: true });
      else if (key === 'extension') diff = displayExtension(left.extension).localeCompare(displayExtension(right.extension));
      else if (key === 'physical') diff = left.physical - right.physical;
      else diff = left.logical - right.logical;
      if (diff === 0) diff = left.name.localeCompare(right.name);
      return state.largestSortAscending ? diff : -diff;
    });
    return filtered;
  }

  function renderLargest() {
    const container = $('#largest-rows');
    const extension = state.highlightExtension;
    const rawFiles = extension ? state.largestByExtension.get(extension) : state.largest;
    if (!rawFiles?.length) {
      const message = state.scanning
        ? 'The largest-files ranking will appear when the scan completes.'
        : state.largestLoading === extension ? `Loading largest ${selectedExtensionLabel()} files…`
          : extension ? 'No matching files were found.' : 'No regular files were found.';
      container.innerHTML = `<div class="empty-list">${message}</div>`;
      updateSortMarks();
      return;
    }
    const files = sortedLargestFiles(rawFiles);
    if (!files.length) {
      container.innerHTML = `<div class="empty-list">No largest files match “${escapeHtml(state.treeQuery.trim())}”.</div>`;
      updateSortMarks();
      return;
    }
    container.innerHTML = files.map((file) => {
      const folder = file.path.slice(0, -file.name.length).replace(/[\\/]$/, '');
      const color = colorForExtension(file.extension);
      const selected = state.selectedLargestPath === file.path;
      return `<div class="largest-row${selected ? ' selected' : ''}" data-path="${escapeHtml(file.path)}" data-extension="${escapeHtml(file.extension)}" title="${escapeHtml(file.path)} — double-click to open, right-click for actions">
        <span class="largest-name">${escapeHtml(file.name)}</span>
        <span class="largest-folder">${escapeHtml(folder)}</span>
        <span class="num-col" title="${formatNumber(file.physical)} bytes">${formatBytes(file.physical)}</span>
        <span class="num-col" title="${formatNumber(file.logical)} bytes">${formatBytes(file.logical)}</span>
        <span><span class="ext-pill"><i class="ext-dot" style="background:${color}"></i>${escapeHtml(displayExtension(file.extension))}</span></span>
      </div>`;
    }).join('');
    updateSortMarks();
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
      const color = colorForExtension(state.pendingExtension);
      const message = state.scanning ? `${label} filter will be applied when the scan finishes` : `Applying ${label} filter…`;
      detail.innerHTML = `
        <div class="detail-badge"><span class="detail-dot" style="background:${color}"></span></div>
        <div class="detail-content"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(message)}</span></div>
      `;
    } else if (state.highlightExtension) {
      const group = state.extensions.get(state.highlightExtension);
      if (group) {
        const color = colorForExtension(group.extension);
        const total = [...state.extensions.values()].reduce((sum, item) => sum + (item[METRIC()] || 0), 0);
        const share = formatPercent(group[METRIC()] / Math.max(1, total));
        detail.innerHTML = `
          <div class="detail-badge"><span class="detail-dot" style="background:${color}"></span></div>
          <div class="detail-content">
            <strong>${escapeHtml(displayExtension(group.extension))} · ${formatBytes(group[METRIC()], true)} (${share})</strong>
            <span>${formatNumber(group.count)} files · ${escapeHtml(descriptionForExtension(group.extension))}</span>
          </div>
          <div class="detail-actions">
            <button type="button" class="detail-action-btn" data-detail-action="largest" title="View largest ${escapeHtml(displayExtension(group.extension))} files"><i data-lucide="list-ordered"></i></button>
          </div>
        `;
        refreshIcons();
      }
    } else {
      const node = selectedNode();
      if (node) {
        detail.innerHTML = `
          <div class="detail-badge folder-badge"><i data-lucide="${node.id === state.rootId ? 'hard-drive' : 'folder'}"></i></div>
          <div class="detail-content">
            <strong>${escapeHtml(node.name)} · ${formatBytes(nodeSize(node), true)}${node.complete ? '' : ' (partial)'}</strong>
            <span>${formatNumber(nodeFileCount(node))} files · ${formatNumber(nodeDirectoryCount(node))} folders${node.error ? ` · ${escapeHtml(node.error)}` : ''}</span>
          </div>
          <div class="detail-actions">
            ${isRemote() ? '' : '<button type="button" class="detail-action-btn" data-detail-action="reveal" title="Reveal in file manager"><i data-lucide="folder-search"></i></button>'}
            <button type="button" class="detail-action-btn" data-detail-action="copy" title="Copy path"><i data-lucide="copy"></i></button>
          </div>
        `;
        refreshIcons();
      } else {
        detail.innerHTML = '<span class="muted">Select an extension to show only matching files.</span>';
      }
    }
  }

  function updateScopeBadge(nodeId) {
    const badge = $('#treemap-scope-badge');
    if (!badge) return;
    const node = state.nodes.get(nodeId);
    const root = state.nodes.get(state.rootId);
    if (!node || !root || node.id === root.id) {
      badge.classList.add('hidden');
      badge.textContent = '';
      return;
    }
    const share = formatPercent(nodeSize(node) / Math.max(1, nodeSize(root)));
    badge.textContent = `${formatBytes(nodeSize(node))} · ${share}`;
    badge.classList.remove('hidden');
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
      updateScopeBadge(null);
      return;
    }
    const html = [`<button class="breadcrumb-root" data-breadcrumb="${state.rootId}" title="Go to scan root: ${escapeHtml(state.directory)}" aria-label="Go to scan root: ${escapeHtml(state.directory)}"><i data-lucide="hard-drive"></i></button>`];
    for (let index = 1; index < nodes.length; index += 1) {
      const entry = nodes[index];
      const current = entry.id === nodeId;
      html.push(`<span class="breadcrumb-separator" aria-hidden="true">›</span><button class="breadcrumb-link" data-breadcrumb="${entry.id}" title="${escapeHtml(entry.path)}"${current ? ' aria-current="location" disabled' : ''}>${escapeHtml(entry.name)}</button>`);
    }
    breadcrumb.innerHTML = html.join('');
    updateScopeBadge(nodeId);
    refreshIcons();
  }

  function updateToolbarControls() {
    const normalized = (state.directory || '').replace(/[\\/]+$/, '');
    const atFsRoot = !normalized || /^[A-Za-z]:$/.test(normalized) || (!normalized.includes('/') && !normalized.includes('\\'));
    $('#up-button').disabled = !state.directory || atFsRoot;
    $('#zoom-out-button').disabled = !state.canZoomOut;
    const selectedItem = state.treeItems.get(state.selectedId);
    const canZoomIn = Boolean(
      state.treebox
      && selectedItem
      && selectedItem.children
      && selectedItem.children.length > 0
      && state.selectedId !== state.activeTreeNodeId
    );
    $('#zoom-in-button').disabled = !canZoomIn;
    $('#metric-allocated').classList.toggle('active', !state.settings.logical);
    $('#metric-logical').classList.toggle('active', state.settings.logical);
  }

  function selectDirectory(id, options = {}) {
    if (!state.nodes.has(id)) return;
    state.selectedId = id;
    expandAncestors(id);
    renderDirectoryRows();
    revealSelectionInTree();
    renderExtensions();
    updateSelectionDetail();
    const node = state.nodes.get(id);
    $('#selection-path').textContent = node.path;
    $('#selection-path').title = `${node.path} — click to copy`;
    if (options.zoom !== false) {
      renderBreadcrumb(id);
      const item = state.treeItems.get(id);
      if (state.treebox && id === state.rootId) {
        state.treebox.zoomTo(null).catch(() => {});
      } else if (state.treebox && item && item.children && item.children.length) {
        state.treebox.zoomTo(item).catch(() => {});
      }
    } else if (options.updateBreadcrumb) {
      renderBreadcrumb(id);
    }
    updateToolbarControls();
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
    setStatus(`Filtering ${selectedExtensionLabel()} files…`, 'loader-circle', 'busy');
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
      updateToolbarControls();
    };
    if (immediate) {
      clearTimeout(state.uiTimer);
      update();
      return;
    }
    if (!state.uiTimer) state.uiTimer = setTimeout(update, 130);
  }

  function sortExtensions() {
    const key = state.extSortKey;
    const metric = METRIC();
    state.sortedExtensions = [...state.extensions.values()].sort((left, right) => {
      let diff = 0;
      if (key === 'extension') diff = displayExtension(left.extension).localeCompare(displayExtension(right.extension));
      else diff = (left[metric] || 0) - (right[metric] || 0);
      if (diff === 0) diff = left.extension.localeCompare(right.extension);
      return state.extSortAscending ? diff : -diff;
    });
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
          $('#selection-path').textContent = node.path;
          $('#selection-path').title = `${node.path} — click to copy`;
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

  function computeSubtreeExtensions() {
    const metric = METRIC();
    const byNode = new Map();
    const nodes = [...state.nodes.values()].reverse();
    for (const node of nodes) {
      const map = new Map();
      for (const group of node.extensions || []) {
        const weight = group[metric] || 0;
        if (weight <= 0) continue;
        map.set(group.extension, (map.get(group.extension) || 0) + weight);
      }
      for (const childId of node.children) {
        const childEntries = byNode.get(childId);
        if (!childEntries) continue;
        for (const [ext, weight] of childEntries) {
          map.set(ext, (map.get(ext) || 0) + weight);
        }
      }
      byNode.set(node.id, map);
    }
    state.subtreeExtensions = byNode;
  }

  function buildPartsForNode(nodeId, totalWeight) {
    if (!state.settings.showParts || state.highlightExtension || totalWeight <= 0) return null;
    const map = state.subtreeExtensions.get(nodeId);
    if (!map || map.size === 0) return null;
    const sorted = [...map.entries()].sort((a, b) => b[1] - a[1]);
    const parts = [];
    let accounted = 0;
    for (const [extension, weight] of sorted) {
      if (parts.length >= 7) break;
      if (weight / totalWeight < 0.02 && parts.length >= 2) break;
      parts.push({ extension, weight, color: paintPart });
      accounted += weight;
    }
    const remainder = totalWeight - accounted;
    if (remainder > 0 && sorted.length > parts.length) {
      parts.push({ extension: null, weight: remainder, color: paintPart });
    }
    return parts.length > 1 ? parts : null;
  }

  function dominantSubtreeExtension(node) {
    const map = state.subtreeExtensions.get(node.id);
    if (!map || !map.size) return node.dominantExtension || EMPTY_EXTENSION;
    let bestExt = EMPTY_EXTENSION;
    let bestWeight = -1;
    for (const [ext, weight] of map) {
      if (weight > bestWeight) {
        bestWeight = weight;
        bestExt = ext;
      }
    }
    return bestExt;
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
          kind: 'extension',
          nodeId: node.id,
          extension: group.extension,
          text: `${displayExtension(group.extension)}\n${formatBytes(weight)}`,
          weight,
          count: group.count,
          color: paintItem
        });
      }
    }
    const ownSize = nodeSize(node);
    if (state.highlightTotals && node.id !== state.rootId && nodeFileCount(node) === 0) return null;
    if (!children.length && ownSize <= 0 && !node.complete) return null;
    const parts = buildPartsForNode(node.id, ownSize);
    const item = {
      kind: 'directory',
      nodeId: node.id,
      name: node.name,
      text: ownSize > 0 ? `${node.name}\n${formatBytes(ownSize)}` : node.name,
      children: children.length ? children : null,
      dominantExtension: dominantSubtreeExtension(node),
      color: paintItem
    };
    if (parts) item.parts = parts;
    if (!item.children) item.weight = ownSize;
    state.treeItems.set(node.id, item);
    return item;
  }

  function buildTreeboxStyle() {
    return {
      gap: state.settings.frames ? 5 : 2,
      cornerRadius: state.settings.rounded ? 4 : 0,
      fontFamily: '"Inter", "Segoe UI", "Liberation Sans", sans-serif',
      minFontSize: 8,
      maxFontSize: 13,
      fontWeight: 600,
      textColor: state.settings.labels ? '#f5f8fc' : 'rgba(0,0,0,0)',
      textStroke: state.settings.labels ? 'rgba(8, 12, 18, 0.84)' : null,
      textAlign: 'start',
      textPadding: 6,
      hoverOpacity: 0.45,
      hoverFilter: 'brightness(114%) saturate(116%)',
      previewSingleChild: !state.settings.skipSingleChild
    };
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
    computeSubtreeExtensions();
    const rootItem = buildDirectoryItem(root, 0);
    const data = rootItem ? (rootItem.children || [rootItem]) : [];
    const oldZoom = state.activeTreeNodeId;
    if (state.treebox) {
      state.treebox.destroy();
      state.treebox = null;
    }
    hideTreemapTooltip();
    $('#empty-state').classList.toggle('hidden', data.length > 0);
    if (!data.length || $('#treemap').clientWidth < 10 || $('#treemap').clientHeight < 10) return;
    state.hoverItem = null;
    state.canZoomOut = false;
    try {
      state.treebox = new window.treebox({
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        data,
        domElement: $('#treemap'),
        eventHandler: handleTreeboxEvent,
        style: buildTreeboxStyle()
      });
      const zoomItem = state.treeItems.get(oldZoom);
      if (zoomItem && zoomItem.children && oldZoom !== state.rootId) {
        state.treebox.zoomTo(zoomItem, { animate: false }).catch(() => {});
      }
      updateToolbarControls();
    } catch (error) {
      console.error(error);
      showToast(`The treemap could not be drawn: ${error.message}`);
    }
  }

  function hideTreemapTooltip() {
    const tooltip = $('#treemap-tooltip');
    if (!tooltip) return;
    tooltip.classList.add('hidden');
    tooltip.setAttribute('aria-hidden', 'true');
  }

  function positionTreemapTooltip() {
    const tooltip = $('#treemap-tooltip');
    const host = $('#treemap');
    if (!tooltip || !host || tooltip.classList.contains('hidden')) return;
    const margin = 10;
    const offset = 14;
    const maxLeft = Math.max(margin, host.clientWidth - tooltip.offsetWidth - margin);
    const maxTop = Math.max(margin, host.clientHeight - tooltip.offsetHeight - margin);
    let left = state.pointerPos.x + offset;
    let top = state.pointerPos.y + offset;
    if (left > maxLeft) left = Math.max(margin, state.pointerPos.x - tooltip.offsetWidth - offset);
    if (top > maxTop) top = Math.max(margin, state.pointerPos.y - tooltip.offsetHeight - offset);
    tooltip.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  function renderTreemapTooltip(item) {
    const tooltip = $('#treemap-tooltip');
    if (!tooltip) return;
    if (!item || !state.pointerInTreemap || state.pointerDragging || state.screenshotMode) {
      hideTreemapTooltip();
      return;
    }
    const node = state.nodes.get(item.nodeId);
    const root = state.nodes.get(state.rootId);
    const rootSize = Math.max(1, nodeSize(root));
    if (item.kind === 'extension') {
      const color = colorForExtension(item.extension);
      const share = formatPercent(item.weight / rootSize);
      tooltip.innerHTML = `
        <div class="tt-head">
          <span class="tt-swatch" style="background:${color}"></span>
          <span class="tt-title">${escapeHtml(displayExtension(item.extension))} · ${escapeHtml(descriptionForExtension(item.extension))}</span>
        </div>
        <div class="tt-metrics">${formatBytes(item.weight)} <small>${share} of scan · ${formatNumber(item.count)} files</small></div>
        <div class="tt-path">${escapeHtml(node?.path || '')}</div>
        <div class="tt-hint">Click to filter ${escapeHtml(displayExtension(item.extension))} · Right-click for actions</div>
      `;
    } else if (node) {
      const size = nodeSize(node);
      const share = formatPercent(size / rootSize);
      const map = state.subtreeExtensions.get(node.id);
      const topExts = map ? [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3) : [];
      const chips = topExts.length
        ? `<div class="tt-chips">${topExts.map(([ext, weight]) => `<span class="tt-chip"><i style="background:${colorForExtension(ext)}"></i>${escapeHtml(displayExtension(ext))} ${formatPercent(weight / Math.max(1, size))}</span>`).join('')}</div>`
        : '';
      tooltip.innerHTML = `
        <div class="tt-head">
          <span class="tt-swatch" style="background:${colorForExtension(item.dominantExtension || EMPTY_EXTENSION)}"></span>
          <span class="tt-title">${escapeHtml(node.name)}</span>
        </div>
        <div class="tt-metrics">${formatBytes(size)} <small>${share} · ${formatNumber(nodeFileCount(node))} files</small></div>
        <div class="tt-path">${escapeHtml(node.path)}</div>
        ${chips}
        <div class="tt-hint">Click to zoom · Ctrl+Click to open · Right-click for actions</div>
      `;
    } else {
      hideTreemapTooltip();
      return;
    }
    tooltip.classList.remove('hidden');
    tooltip.setAttribute('aria-hidden', 'false');
    positionTreemapTooltip();
  }

  function handleTreeboxEvent(type, payload) {
    if (type === 'hover') {
      state.hoverItem = payload || null;
      if (payload) {
        const node = state.nodes.get(payload.nodeId);
        if (payload.kind === 'extension') {
          $('#hover-detail').textContent = `${displayExtension(payload.extension)} · ${formatBytes(payload.weight)} · ${formatNumber(payload.count)} files in ${node?.name || ''}`;
        } else if (node) {
          $('#hover-detail').textContent = `${node.name} · ${formatBytes(nodeSize(node))} · ${formatNumber(nodeFileCount(node))} files`;
        }
      } else {
        $('#hover-detail').textContent = '';
      }
      renderTreemapTooltip(payload);
    } else if (type === 'zoom') {
      state.canZoomOut = Boolean(payload.canZoomOut);
      if (payload.node && payload.node.kind === 'directory') {
        state.activeTreeNodeId = payload.node.nodeId;
        selectDirectory(payload.node.nodeId, { zoom: false, keepExtension: true, updateBreadcrumb: true });
      } else {
        state.activeTreeNodeId = state.rootId;
        renderBreadcrumb(state.rootId);
      }
      updateToolbarControls();
    } else if (type === 'open' && payload) {
      if (isRemote()) {
        const node = state.nodes.get(payload.nodeId);
        if (node) copyPath(node.path, 'Remote path');
        return;
      }
      const node = state.nodes.get(payload.nodeId);
      if (node) window.diskScope.open(node.path).then((error) => { if (error) showToast(error); }).catch((error) => showToast(error.message));
    }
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
    hideTreemapTooltip();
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
    $('#extension-bar').innerHTML = '';
    $('#largest-rows').innerHTML = '';
    $('#directory-scroll').scrollTop = 0;
    $('#extension-scroll').scrollTop = 0;
    $('#largest-scroll').scrollTop = 0;
    $('#breadcrumb').textContent = state.directory;
    $('#hover-detail').textContent = '';
    $('#selection-path').textContent = '';
    updateScopeBadge(null);
    $('#empty-state').classList.remove('hidden');
    renderLargest();
    updateToolbarControls();
  }

  function rememberRecent(directory) {
    if (!directory || isRemote()) return;
    state.recents = [directory, ...state.recents.filter((entry) => entry !== directory)].slice(0, 6);
    saveStorage(STORAGE_RECENTS_KEY, state.recents);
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
    updateViewLabels();
    renderExtensions();
    updateSelectionDetail();
    $('#stop-button').disabled = true;
    $('#refresh-button').disabled = false;
    $('#scan-overlay').classList.add('hidden');
    setStatus('Stopped', 'circle-stop', 'warn');
    scheduleTreeBuild(true);
    updateToolbarControls();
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
    scheduleTreeBuild(true);
    scheduleUiUpdate(true);
    renderLargest();
    updateStatus();
    if (queuedExtension) selectExtension(queuedExtension, false);
  }

  function setStatus(text, icon, tone = 'ok') {
    $('#status-text').textContent = text;
    const container = $('#status-icon');
    container.className = `status-icon${tone === 'busy' ? ' is-busy' : tone === 'warn' ? ' is-warn' : tone === 'error' ? ' is-error' : ''}`;
    container.innerHTML = `<i data-lucide="${icon}"></i>`;
    refreshIcons();
  }

  function updateStatus() {
    const progress = state.progress;
    const totalSize = progress[METRIC() === 'logical' ? 'totalLogical' : 'totalPhysical'];
    const parts = [
      `${formatNumber(progress.totalFiles)} files`,
      `${formatNumber(progress.totalDirectories)} folders`,
      formatBytes(totalSize)
    ];
    if (progress.totalErrors) parts.push(`${progress.totalErrors} unreadable`);
    if (!state.scanning && state.lastScanDurationMs !== null) parts.push(formatDuration(state.lastScanDurationMs));
    $('#scan-stats').textContent = parts.join(' · ');
    const root = state.nodes.get(state.rootId);
    $('#root-summary').textContent = root ? `${formatBytes(nodeSize(root))} in ${formatNumber(nodeFileCount(root))} files` : '';
    $('#scan-overlay-text').textContent = `${formatNumber(progress.totalDirectories)} folders · ${formatNumber(progress.totalFiles)} files scanned`;
    updateScopeBadge(state.activeTreeNodeId);
  }

  async function chooseDirectory() {
    if (isRemote()) {
      openRemoteBrowseModal(state.directory);
      return;
    }
    try {
      const directory = await window.diskScope.chooseDirectory(state.directory);
      if (directory) startScan(directory);
    } catch (error) { showToast(error.message); }
  }

  function applyConnectionUi() {
    const remote = isRemote();
    const btn = $('#connect-button');
    const label = $('#connect-button-label');
    btn.classList.toggle('is-remote', remote);
    const icon = btn.querySelector('svg, i');
    if (icon) icon.remove();
    btn.insertAdjacentHTML('afterbegin', `<i data-lucide="${remote ? 'server' : 'plug'}"></i>`);
    label.textContent = remote ? (state.connection.hostname || state.connection.host || 'Remote') : 'Connect';
    btn.title = remote
      ? `Connected to ${state.connection.hostname || state.connection.host} (${state.connection.host}:${state.connection.port}) via TLS 1.3 mTLS`
      : 'Connect to a remote machine over TLS 1.3 mTLS (Ctrl+Shift+C)';

    const locField = $('.location-field');
    locField.classList.toggle('is-remote', remote);
    const rootsBtn = $('#roots-button');
    rootsBtn.innerHTML = `<i data-lucide="${remote ? 'server' : 'hard-drive'}"></i><i data-lucide="chevron-down" class="chevron-mini"></i>`;

    const badge = $('#remote-status-badge');
    if (remote) {
      badge.textContent = `Remote · ${state.connection.hostname || state.connection.host} · TLS 1.3 mTLS`;
      badge.classList.remove('hidden');
      document.title = `DiskScope — ${state.connection.hostname || state.connection.host} (Remote)`;
    } else {
      badge.textContent = '';
      badge.classList.add('hidden');
      document.title = 'DiskScope';
    }
    $('#memory-usage').title = remote ? 'Remote agent process memory' : 'DiskScope application memory';
    refreshIcons();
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
    applyConnectionUi();
    updateSelectionDetail();
    updateMemory();
    if (state.directory) await startScan(state.directory);
  }

  function renderConnectCommands() {
    const spec = AGENT_COMMANDS[state.remoteConnect.osTab] || AGENT_COMMANDS['linux-x64'];
    const pin = state.remoteConnect.clientPin || '<client-key>';
    $('#agent-download-cmd').textContent = spec.download;
    $('#agent-run-cmd').textContent = spec.run(pin);
    document.querySelectorAll('[data-os-tab]').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.osTab === state.remoteConnect.osTab);
    });
  }

  async function refreshClientKey(regenerate = false) {
    $('#client-key-value').textContent = 'Generating…';
    try {
      const prepared = await window.diskScope.prepareRemoteConnect(regenerate);
      state.remoteConnect.clientPin = prepared.clientPin;
      $('#client-key-value').textContent = prepared.clientPin;
      renderConnectCommands();
      if (regenerate) showToast('Generated a fresh ephemeral client keypair', 1800);
    } catch (error) {
      $('#client-key-value').textContent = 'Failed to generate key';
      showToast(error.message, 4000);
    }
  }

  async function openConnectModal() {
    closeAllPopovers();
    $('#connect-status-msg').textContent = '';
    $('#connect-status-msg').className = 'connect-status-msg';
    $('#connect-bundle-input').value = '';
    $('#bundle-preview').classList.add('hidden');
    state.remoteConnect.bundleValid = false;
    state.remoteConnect.connecting = false;
    $('#connect-submit-btn').disabled = true;
    $('#connect-modal').classList.remove('hidden');
    refreshIcons();
    await refreshClientKey(false);
  }

  function closeConnectModal() {
    $('#connect-modal').classList.add('hidden');
  }

  async function inspectConnectBundleInput() {
    const raw = $('#connect-bundle-input').value.trim();
    const preview = $('#bundle-preview');
    const seq = ++state.remoteConnect.inspectSeq;
    $('#connect-status-msg').textContent = '';
    $('#connect-status-msg').className = 'connect-status-msg';
    if (!raw) {
      preview.classList.add('hidden');
      state.remoteConnect.bundleValid = false;
      $('#connect-submit-btn').disabled = true;
      return;
    }
    const res = await window.diskScope.inspectBundle(raw);
    if (seq !== state.remoteConnect.inspectSeq) return;
    if (res.ok) {
      const info = res.preview;
      const addr = `${info.hosts[0]}:${info.port}${info.hosts.length > 1 ? ` (+${info.hosts.length - 1} more)` : ''}`;
      preview.className = 'bundle-preview valid';
      preview.innerHTML = `
        <i data-lucide="shield-check"></i>
        <div class="bundle-preview-copy">
          <strong>${escapeHtml(info.hostname)} (${escapeHtml(info.platform)}) · ${escapeHtml(addr)}</strong>
          <span>Server SHA-256: ${escapeHtml(info.fingerprintHex.slice(0, 35))}…${info.rootJail ? ` · Root: ${escapeHtml(info.rootJail)}` : ''}</span>
        </div>
      `;
      state.remoteConnect.bundleValid = true;
      $('#connect-submit-btn').disabled = state.remoteConnect.connecting;
    } else {
      preview.className = 'bundle-preview invalid';
      preview.innerHTML = `
        <i data-lucide="circle-alert"></i>
        <div class="bundle-preview-copy">
          <strong>Invalid connection bundle</strong>
          <span>${escapeHtml(res.error || 'Check that the full dsconn1:... string was pasted.')}</span>
        </div>
      `;
      state.remoteConnect.bundleValid = false;
      $('#connect-submit-btn').disabled = true;
    }
    preview.classList.remove('hidden');
    refreshIcons();
  }

  async function submitRemoteConnect() {
    if (state.remoteConnect.connecting || !state.remoteConnect.bundleValid) return;
    const raw = $('#connect-bundle-input').value.trim();
    state.remoteConnect.connecting = true;
    $('#connect-submit-btn').disabled = true;
    $('#connect-status-msg').textContent = 'Establishing TLS 1.3 mTLS handshake…';
    $('#connect-status-msg').className = 'connect-status-msg';
    try {
      const { initialState, connection } = await window.diskScope.connectRemote(raw);
      closeConnectModal();
      showToast(`Connected to ${connection.hostname || connection.host} via ${connection.protocol}`, 2800);
      await applyBackendSession(initialState, connection);
    } catch (error) {
      const message = String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
      $('#connect-status-msg').textContent = message;
      $('#connect-status-msg').className = 'connect-status-msg error';
    } finally {
      state.remoteConnect.connecting = false;
      $('#connect-submit-btn').disabled = !state.remoteConnect.bundleValid;
    }
  }

  async function disconnectRemoteHost() {
    closeAllPopovers();
    try {
      const { initialState, connection } = await window.diskScope.disconnectRemote();
      showToast('Disconnected — switched back to Local machine', 2200);
      await applyBackendSession(initialState, connection);
    } catch (error) {
      showToast(error.message, 4000);
    }
  }

  function toggleConnectionPopover() {
    if (!isRemote()) {
      openConnectModal();
      return;
    }
    const popover = $('#connection-popover');
    const opening = popover.classList.contains('hidden');
    closeAllPopovers();
    if (!opening) return;
    const c = state.connection;
    popover.innerHTML = `
      <div class="option-heading">
        <span>Remote mTLS Connection</span>
        <span class="remote-status-badge">Connected</span>
      </div>
      <dl class="conn-meta-grid">
        <dt>Host</dt><dd title="${escapeHtml(c.hostname || '')}">${escapeHtml(c.hostname || '—')} (${escapeHtml(c.platform || '?')})</dd>
        <dt>Endpoint</dt><dd>${escapeHtml(c.host || '')}:${escapeHtml(String(c.port || ''))}</dd>
        <dt>Transport</dt><dd>${escapeHtml(c.protocol || 'TLSv1.3')} · ${escapeHtml(c.cipher || 'mTLS')}</dd>
        <dt>Server FP</dt><dd title="${escapeHtml(c.serverFingerprintHex || '')}">${escapeHtml((c.serverFingerprintHex || '').slice(0, 29))}…</dd>
        <dt>Client Key</dt><dd title="${escapeHtml(c.clientPin || '')}">${escapeHtml(c.clientPin || '')}</dd>
        ${c.rootJail ? `<dt>Root Scope</dt><dd title="${escapeHtml(c.rootJail)}">${escapeHtml(c.rootJail)}</dd>` : ''}
      </dl>
      <div class="conn-popover-actions">
        <button type="button" class="secondary-button compact-btn" data-conn-action="switch"><i data-lucide="plug"></i> Switch Host</button>
        <button type="button" class="secondary-button compact-btn danger-outline" data-conn-action="disconnect"><i data-lucide="unplug"></i> Disconnect</button>
      </div>
    `;
    popover.classList.remove('hidden');
    $('#connect-button').setAttribute('aria-expanded', 'true');
    popover.querySelector('[data-conn-action="switch"]').addEventListener('click', () => openConnectModal());
    popover.querySelector('[data-conn-action="disconnect"]').addEventListener('click', () => disconnectRemoteHost());
    refreshIcons();
  }

  async function loadRemoteBrowseDirectory(target) {
    $('#remote-browse-error').textContent = '';
    $('#remote-browse-list').innerHTML = '<div class="empty-list">Loading remote folders…</div>';
    try {
      const result = await window.diskScope.listDirectory(target);
      state.remoteBrowse.currentDir = result.directory;
      state.remoteBrowse.parentDir = result.parent;
      state.remoteBrowse.selectedPath = result.directory;
      state.remoteBrowse.entries = result.entries || [];
      $('#remote-browse-path').value = result.directory;
      $('#remote-browse-up').disabled = !result.parent;
      renderRemoteBrowseList();
    } catch (error) {
      const message = String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
      $('#remote-browse-error').textContent = message;
      $('#remote-browse-list').innerHTML = `<div class="empty-list">${escapeHtml(message)}</div>`;
    }
  }

  function renderRemoteBrowseList() {
    const list = $('#remote-browse-list');
    const entries = state.remoteBrowse.entries;
    if (!entries.length) {
      list.innerHTML = '<div class="empty-list">No subdirectories in this folder. Click “Analyze Folder” to scan it.</div>';
      return;
    }
    list.innerHTML = entries.map((entry) => {
      const selected = state.remoteBrowse.selectedPath === entry.path;
      return `<button type="button" class="browse-item${selected ? ' selected' : ''}" data-browse-path="${escapeHtml(entry.path)}" role="option" aria-selected="${selected}" title="${escapeHtml(entry.path)}"><i data-lucide="folder"></i><span>${escapeHtml(entry.name)}</span></button>`;
    }).join('');
    refreshIcons();
  }

  function openRemoteBrowseModal(startDir) {
    closeAllPopovers();
    $('#remote-browse-host').textContent = `${state.connection.hostname || state.connection.host} (${state.connection.host}:${state.connection.port})`;
    const rootsContainer = $('#remote-browse-roots');
    rootsContainer.innerHTML = state.roots.map((root) => (
      `<button type="button" class="browse-root-pill" data-browse-root="${escapeHtml(root.path)}"><i data-lucide="${root.path === state.home ? 'home' : 'hard-drive'}"></i><span>${escapeHtml(root.name)}</span></button>`
    )).join('');
    $('#remote-browse-modal').classList.remove('hidden');
    refreshIcons();
    loadRemoteBrowseDirectory(startDir || state.directory || state.home);
  }

  function closeRemoteBrowseModal() {
    $('#remote-browse-modal').classList.add('hidden');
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
    if (tab === 'largest') renderLargest();
    else renderDirectoryRows();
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
    sortExtensions();
    scheduleTreeBuild(true);
    scheduleUiUpdate(true);
  }

  function applyTreeboxStyleChange() {
    persistSettings();
    if (state.treebox && typeof state.treebox.setStyle === 'function') {
      state.treebox.setStyle(buildTreeboxStyle());
    } else {
      scheduleTreeBuild(true);
    }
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

  function persistSettings() {
    saveStorage(STORAGE_SETTINGS_KEY, state.settings);
  }

  function resetSettings() {
    state.settings = { ...DEFAULT_SETTINGS };
    persistSettings();
    syncSettingsInputs();
    sortExtensions();
    scheduleTreeBuild(true);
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
    renderDirectoryRows();
  }

  function collapseAllToRoot() {
    state.expanded.clear();
    if (state.rootId !== null) state.expanded.add(state.rootId);
    renderDirectoryRows();
  }

  function getMenuDefinitions() {
    return {
      file: [
        { label: 'Open folder…', icon: 'folder-open', shortcut: 'Ctrl+O', action: chooseDirectory },
        { label: isRemote() ? 'Switch remote host…' : 'Connect to remote machine…', icon: 'plug', shortcut: 'Ctrl+Shift+C', action: openConnectModal },
        ...(isRemote() ? [{ label: 'Disconnect remote host', icon: 'unplug', action: disconnectRemoteHost }] : []),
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

  function openShortcutsModal() {
    closeAllPopovers();
    $('#shortcuts-modal').classList.remove('hidden');
    refreshIcons();
  }

  function closeShortcutsModal() {
    $('#shortcuts-modal').classList.add('hidden');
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

  function closeContextMenu() {
    $('#context-menu').classList.add('hidden');
  }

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
    popover.innerHTML = items.map((item, index) => item.divider
      ? '<div class="menu-divider"></div>'
      : `<button role="menuitem" data-menu-index="${index}"${item.disabled ? ' disabled' : ''}>${item.checked !== undefined ? `<span class="menu-check">${item.checked ? '<i data-lucide="check"></i>' : ''}</span>` : `<i data-lucide="${item.icon}"></i>`}<span>${escapeHtml(item.label)}</span>${item.shortcut ? `<span class="shortcut">${escapeHtml(item.shortcut)}</span>` : ''}</button>`).join('');
    popover.classList.remove('hidden');
    button.classList.add('open');
    popover.querySelectorAll('[data-menu-index]').forEach((entry) => entry.addEventListener('click', () => {
      const item = items[Number(entry.dataset.menuIndex)];
      closeMenus();
      if (!item.disabled) item.action?.();
    }));
    refreshIcons();
  }

  function showContextMenu(clientX, clientY, items) {
    closeAllPopovers();
    hideTreemapTooltip();
    const menu = $('#context-menu');
    menu.innerHTML = items.map((item, index) => {
      if (item.divider) return '<div class="menu-divider"></div>';
      if (item.heading) return `<div class="menu-section-label">${escapeHtml(item.heading)}</div>`;
      return `<button role="menuitem" data-ctx-index="${index}"${item.disabled ? ' disabled' : ''}><i data-lucide="${item.icon}"></i><span>${escapeHtml(item.label)}</span>${item.shortcut ? `<span class="shortcut">${escapeHtml(item.shortcut)}</span>` : ''}</button>`;
    }).join('');
    menu.classList.remove('hidden');
    refreshIcons();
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
      refreshIcons();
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
        sections.push(`<button type="button" role="menuitem" data-root-path="${escapeHtml(root.path)}"><i data-lucide="${icon}"></i><span class="root-item-copy"><span class="root-item-name">${escapeHtml(root.name)}</span><span class="root-item-path">${escapeHtml(root.path)}</span></span></button>`);
      }
    }
    const recentList = isRemote() ? [] : state.recents.filter((entry) => !state.roots.some((root) => root.path === entry));
    if (recentList.length) {
      if (sections.length) sections.push('<div class="roots-divider"></div>');
      sections.push('<div class="roots-heading">Recent Folders</div>');
      for (const dir of recentList) {
        const label = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
        sections.push(`<button type="button" role="menuitem" data-root-path="${escapeHtml(dir)}"><i data-lucide="folder"></i><span class="root-item-copy"><span class="root-item-name">${escapeHtml(label)}</span><span class="root-item-path">${escapeHtml(dir)}</span></span></button>`);
      }
    }
    if (!sections.length) {
      sections.push('<div class="roots-heading">No saved locations</div>');
    }
    popover.innerHTML = sections.join('');
    popover.classList.remove('hidden');
    $('#roots-button').setAttribute('aria-expanded', 'true');
    popover.querySelectorAll('[data-root-path]').forEach((entry) => entry.addEventListener('click', () => {
      closeRootsPopover();
      startScan(entry.dataset.rootPath);
    }));
    refreshIcons();
  }

  // Draggable splitters with persistence
  function applySavedLayout() {
    const layout = loadStorage(STORAGE_LAYOUT_KEY, null);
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
    saveStorage(STORAGE_LAYOUT_KEY, {});
    requestAnimationFrame(() => {
      state.treebox?.resize();
      renderDirectoryRows();
      renderExtensions();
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
      const onMove = (moveEvent) => {
        const available = Math.max(1, rect.height - 14);
        const y = moveEvent.clientY - rect.top - 7;
        const clamped = Math.max(190, Math.min(available - 210, y));
        const ratio = clamped / available;
        upperPanes.style.flexBasis = `${(ratio * 100).toFixed(2)}%`;
        renderDirectoryRows();
        renderExtensions();
        state.treebox?.resize();
      };
      const onUp = () => {
        hSplitter.classList.remove('dragging');
        document.body.classList.remove('resizing-row');
        hSplitter.removeEventListener('pointermove', onMove);
        hSplitter.removeEventListener('pointerup', onUp);
        hSplitter.removeEventListener('pointercancel', onUp);
        const ratio = upperPanes.getBoundingClientRect().height / Math.max(1, workspace.getBoundingClientRect().height - 14);
        const saved = loadStorage(STORAGE_LAYOUT_KEY, {});
        saveStorage(STORAGE_LAYOUT_KEY, { ...saved, upperRatio: ratio });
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
      const onMove = (moveEvent) => {
        const rightWidth = rect.right - moveEvent.clientX - 4;
        const clamped = Math.max(280, Math.min(rect.width - 370, rightWidth));
        extPanel.style.flexBasis = `${Math.round(clamped)}px`;
        renderDirectoryRows();
        renderExtensions();
      };
      const onUp = () => {
        vSplitter.classList.remove('dragging');
        document.body.classList.remove('resizing-col');
        vSplitter.removeEventListener('pointermove', onMove);
        vSplitter.removeEventListener('pointerup', onUp);
        vSplitter.removeEventListener('pointercancel', onUp);
        const saved = loadStorage(STORAGE_LAYOUT_KEY, {});
        saveStorage(STORAGE_LAYOUT_KEY, { ...saved, extWidth: extPanel.getBoundingClientRect().width });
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
    $('#roots-button').addEventListener('click', (event) => {
      event.stopPropagation();
      toggleRootsPopover();
    });
    $('#path-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); startScan(event.target.value); }
      event.stopPropagation();
    });
    $('#metric-allocated').addEventListener('click', () => setLogicalMetric(false));
    $('#metric-logical').addEventListener('click', () => setLogicalMetric(true));
    $('#all-files-tab').addEventListener('click', () => switchTab('all'));
    $('#largest-files-tab').addEventListener('click', () => switchTab('largest'));
    $('#zoom-out-button').addEventListener('click', () => state.treebox?.zoomOut());
    $('#zoom-in-button').addEventListener('click', () => selectDirectory(state.selectedId));
    $('#treemap-settings-button').addEventListener('click', (event) => {
      event.stopPropagation();
      toggleOptions();
    });
    $('#connect-button').addEventListener('click', (event) => {
      event.stopPropagation();
      toggleConnectionPopover();
    });
    $('#connect-modal-close').addEventListener('click', closeConnectModal);
    $('#connect-cancel-btn').addEventListener('click', closeConnectModal);
    $('#connect-modal').addEventListener('click', (event) => {
      if (event.target === $('#connect-modal')) closeConnectModal();
    });
    document.querySelectorAll('[data-os-tab]').forEach((tab) => tab.addEventListener('click', () => {
      state.remoteConnect.osTab = tab.dataset.osTab;
      renderConnectCommands();
    }));
    $('#regen-key-btn').addEventListener('click', () => refreshClientKey(true));
    $('#copy-download-btn').addEventListener('click', () => copyPath($('#agent-download-cmd').textContent, 'Download command'));
    $('#copy-key-btn').addEventListener('click', () => copyPath(state.remoteConnect.clientPin, 'Client Key'));
    $('#copy-run-btn').addEventListener('click', () => copyPath($('#agent-run-cmd').textContent, 'Run command'));
    $('#connect-bundle-input').addEventListener('input', inspectConnectBundleInput);
    $('#connect-bundle-input').addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        submitRemoteConnect();
      }
      event.stopPropagation();
    });
    $('#connect-submit-btn').addEventListener('click', submitRemoteConnect);

    // Remote folder browser modal
    $('#remote-browse-close').addEventListener('click', closeRemoteBrowseModal);
    $('#remote-browse-cancel').addEventListener('click', closeRemoteBrowseModal);
    $('#remote-browse-modal').addEventListener('click', (event) => {
      if (event.target === $('#remote-browse-modal')) closeRemoteBrowseModal();
    });
    $('#remote-browse-roots').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-browse-root]');
      if (btn) loadRemoteBrowseDirectory(btn.dataset.browseRoot);
    });
    $('#remote-browse-up').addEventListener('click', () => {
      if (state.remoteBrowse.parentDir) loadRemoteBrowseDirectory(state.remoteBrowse.parentDir);
    });
    $('#remote-browse-go').addEventListener('click', () => {
      const target = $('#remote-browse-path').value.trim();
      if (target) loadRemoteBrowseDirectory(target);
    });
    $('#remote-browse-path').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const target = event.target.value.trim();
        if (target) loadRemoteBrowseDirectory(target);
      }
      event.stopPropagation();
    });
    $('#remote-browse-list').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-browse-path]');
      if (!btn) return;
      state.remoteBrowse.selectedPath = btn.dataset.browsePath;
      renderRemoteBrowseList();
    });
    $('#remote-browse-list').addEventListener('dblclick', (event) => {
      const btn = event.target.closest('[data-browse-path]');
      if (btn) loadRemoteBrowseDirectory(btn.dataset.browsePath);
    });
    $('#remote-browse-select').addEventListener('click', () => {
      const target = state.remoteBrowse.selectedPath || state.remoteBrowse.currentDir || $('#remote-browse-path').value.trim();
      if (!target) return;
      closeRemoteBrowseModal();
      startScan(target);
    });
    $('#reset-options-button').addEventListener('click', resetSettings);
    $('#clear-selection').addEventListener('click', clearHighlight);
    $('#selection-path').addEventListener('click', () => copyPath($('#selection-path').textContent));
    $('#shortcuts-button').addEventListener('click', openShortcutsModal);
    $('#shortcuts-close').addEventListener('click', closeShortcutsModal);
    $('#shortcuts-modal').addEventListener('click', (event) => {
      if (event.target === $('#shortcuts-modal')) closeShortcutsModal();
    });

    // Inline quick filters
    $('#tree-filter-input').addEventListener('input', (event) => {
      state.treeQuery = event.target.value;
      $('#tree-filter-clear').classList.toggle('hidden', !state.treeQuery);
      if (state.currentTab === 'largest') renderLargest();
      else {
        $('#directory-scroll').scrollTop = 0;
        renderDirectoryRows();
      }
    });
    $('#tree-filter-input').addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.treeQuery) {
        event.preventDefault();
        state.treeQuery = '';
        event.target.value = '';
        $('#tree-filter-clear').classList.add('hidden');
        if (state.currentTab === 'largest') renderLargest();
        else renderDirectoryRows();
      }
      event.stopPropagation();
    });
    $('#tree-filter-clear').addEventListener('click', () => {
      state.treeQuery = '';
      $('#tree-filter-input').value = '';
      $('#tree-filter-clear').classList.add('hidden');
      if (state.currentTab === 'largest') renderLargest();
      else renderDirectoryRows();
      $('#tree-filter-input').focus();
    });

    $('#extension-filter-input').addEventListener('input', (event) => {
      state.extensionQuery = event.target.value;
      $('#extension-filter-clear').classList.toggle('hidden', !state.extensionQuery);
      $('#extension-scroll').scrollTop = 0;
      renderExtensions();
    });
    $('#extension-filter-input').addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && state.extensionQuery) {
        event.preventDefault();
        state.extensionQuery = '';
        event.target.value = '';
        $('#extension-filter-clear').classList.add('hidden');
        renderExtensions();
      }
      event.stopPropagation();
    });
    $('#extension-filter-clear').addEventListener('click', () => {
      state.extensionQuery = '';
      $('#extension-filter-input').value = '';
      $('#extension-filter-clear').classList.add('hidden');
      renderExtensions();
      $('#extension-filter-input').focus();
    });

    // Composition stacked bar clicks
    $('#extension-bar').addEventListener('click', (event) => {
      const seg = event.target.closest('[data-bar-ext]');
      if (seg) selectExtension(seg.dataset.barExt);
    });

    // Selection detail quick action buttons
    $('#extension-detail').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-detail-action]');
      if (!btn) return;
      const action = btn.dataset.detailAction;
      if (action === 'reveal') revealSelected();
      else if (action === 'copy') copyPath(selectedNode()?.path);
      else if (action === 'largest') switchTab('largest');
    });

    $('#breadcrumb').addEventListener('click', (event) => {
      const button = event.target.closest('[data-breadcrumb]');
      if (button) selectDirectory(Number(button.dataset.breadcrumb));
    });

    // Directory table interactions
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
    $('#directory-rows').addEventListener('contextmenu', (event) => {
      const row = event.target.closest('[data-id]');
      if (!row) return;
      event.preventDefault();
      const id = Number(row.dataset.id);
      const node = state.nodes.get(id);
      if (!node) return;
      selectDirectory(id, { zoom: false });
      const expanded = state.expanded.has(id);
      const hasChildren = visibleChildren(node).length > 0;
      const searching = Boolean(state.treeQuery.trim());
      const item = state.treeItems.get(id);
      const menuItems = [
        { heading: node.name },
        { label: 'Zoom into treemap', icon: 'zoom-in', disabled: !(item && item.children && item.children.length), action: () => selectDirectory(id) },
        { label: 'Scan folder as root', icon: 'scan-search', disabled: node.id === state.rootId, action: () => startScan(node.path) }
      ];
      if (!searching) {
        menuItems.push(
          { divider: true },
          { label: expanded ? 'Collapse folder' : 'Expand folder', icon: expanded ? 'minimize-2' : 'maximize-2', disabled: !hasChildren, action: () => { if (expanded) state.expanded.delete(id); else state.expanded.add(id); renderDirectoryRows(); } },
          { label: 'Expand subtree', icon: 'layers', disabled: !hasChildren, action: () => expandSubtree(id, 3) }
        );
      }
      menuItems.push(
        { divider: true },
        { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(node.path).catch((e) => showToast(e.message)) },
        { label: 'Open folder', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(node.path).then((e) => { if (e) showToast(e); }) },
        { label: 'Copy full path', icon: 'copy', shortcut: 'Ctrl+C', action: () => copyPath(node.path) }
      );
      showContextMenu(event.clientX, event.clientY, menuItems);
    });
    $('#directory-scroll').addEventListener('scroll', renderDirectoryRows, { passive: true });

    // Extension table interactions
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
    $('#extension-rows').addEventListener('contextmenu', (event) => {
      const row = event.target.closest('[data-extension]');
      if (!row) return;
      event.preventDefault();
      const ext = row.dataset.extension;
      const active = state.highlightExtension === ext;
      showContextMenu(event.clientX, event.clientY, [
        { heading: displayExtension(ext) },
        { label: active ? 'Clear extension filter' : `Filter by ${displayExtension(ext)}`, icon: active ? 'eraser' : 'filter', action: () => selectExtension(ext, true) },
        { label: `Show largest ${displayExtension(ext)} files`, icon: 'list-ordered', action: () => { if (!active) selectExtension(ext, false); switchTab('largest'); } }
      ]);
    });
    $('#extension-scroll').addEventListener('scroll', renderExtensions, { passive: true });

    // Largest files table interactions
    $('#largest-rows').addEventListener('click', (event) => {
      const row = event.target.closest('[data-path]');
      if (!row) return;
      state.selectedLargestPath = row.dataset.path;
      renderLargest();
      const separator = Math.max(row.dataset.path.lastIndexOf('/'), row.dataset.path.lastIndexOf('\\'));
      const parent = row.dataset.path.slice(0, separator);
      const id = state.nodePaths.get(parent);
      if (id !== undefined) selectDirectory(id, { keepExtension: true });
      selectExtension(row.dataset.extension, false);
    });
    $('#largest-rows').addEventListener('dblclick', (event) => {
      const row = event.target.closest('[data-path]');
      if (!row) return;
      if (isRemote()) copyPath(row.dataset.path, 'Remote path');
      else window.diskScope.open(row.dataset.path).then((error) => { if (error) showToast(error); });
    });
    $('#largest-rows').addEventListener('contextmenu', (event) => {
      const row = event.target.closest('[data-path]');
      if (!row) return;
      event.preventDefault();
      const filePath = row.dataset.path;
      const ext = row.dataset.extension;
      state.selectedLargestPath = filePath;
      renderLargest();
      const separator = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
      const parent = filePath.slice(0, separator);
      const parentId = state.nodePaths.get(parent);
      const filename = filePath.slice(separator + 1);
      showContextMenu(event.clientX, event.clientY, [
        { heading: filename },
        { label: 'Open file', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(filePath).then((e) => { if (e) showToast(e); }) },
        { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(filePath).catch((e) => showToast(e.message)) },
        { divider: true },
        { label: 'Locate parent folder', icon: 'folder-tree', disabled: parentId === undefined, action: () => { switchTab('all'); if (parentId !== undefined) selectDirectory(parentId); } },
        { label: `Filter by ${displayExtension(ext)}`, icon: 'filter', action: () => selectExtension(ext, false) },
        { divider: true },
        { label: 'Copy full path', icon: 'copy', action: () => copyPath(filePath) }
      ]);
    });

    // Treemap interactions & tooltip tracking
    const treemapEl = $('#treemap');
    treemapEl.addEventListener('pointerenter', () => {
      state.pointerInTreemap = true;
    });
    treemapEl.addEventListener('pointermove', (event) => {
      const rect = treemapEl.getBoundingClientRect();
      state.pointerInTreemap = true;
      state.pointerPos = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      if (state.hoverItem && !state.pointerDragging) {
        if ($('#treemap-tooltip').classList.contains('hidden')) renderTreemapTooltip(state.hoverItem);
        else positionTreemapTooltip();
      }
    });
    treemapEl.addEventListener('pointerdown', (event) => {
      if (event.button === 0) {
        state.pointerDragging = true;
        hideTreemapTooltip();
      }
    });
    window.addEventListener('pointerup', () => {
      state.pointerDragging = false;
    });
    treemapEl.addEventListener('pointerleave', () => {
      state.pointerInTreemap = false;
      hideTreemapTooltip();
    });
    treemapEl.addEventListener('click', (event) => {
      if ((event.ctrlKey || event.metaKey) || !state.hoverItem) return;
      const item = state.hoverItem;
      if (item.kind === 'extension') {
        state.selectedId = item.nodeId;
        selectExtension(item.extension, false);
      } else {
        selectDirectory(item.nodeId, { zoom: false });
      }
    });
    treemapEl.addEventListener('contextmenu', (event) => {
      if (!state.hoverItem) return;
      event.preventDefault();
      const item = state.hoverItem;
      const node = state.nodes.get(item.nodeId);
      if (!node) return;
      if (item.kind === 'extension') {
        const active = state.highlightExtension === item.extension;
        showContextMenu(event.clientX, event.clientY, [
          { heading: `${displayExtension(item.extension)} in ${node.name}` },
          { label: active ? 'Clear extension filter' : `Filter by ${displayExtension(item.extension)}`, icon: active ? 'eraser' : 'filter', action: () => selectExtension(item.extension, true) },
          { label: 'Zoom out', icon: 'zoom-out', disabled: !state.canZoomOut, action: () => state.treebox?.zoomOut() },
          { divider: true },
          { label: 'Reveal folder in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(node.path).catch((e) => showToast(e.message)) },
          { label: 'Open folder', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(node.path).then((e) => { if (e) showToast(e); }) },
          { label: 'Copy folder path', icon: 'copy', action: () => copyPath(node.path) }
        ]);
      } else {
        showContextMenu(event.clientX, event.clientY, [
          { heading: node.name },
          { label: 'Zoom in', icon: 'zoom-in', disabled: !(item.children && item.children.length), action: () => selectDirectory(node.id) },
          { label: 'Zoom out', icon: 'zoom-out', disabled: !state.canZoomOut, action: () => state.treebox?.zoomOut() },
          { label: 'Scan folder as root', icon: 'scan-search', disabled: node.id === state.rootId, action: () => startScan(node.path) },
          { divider: true },
          { label: 'Reveal in file manager', icon: 'folder-search', disabled: isRemote(), action: () => window.diskScope.reveal(node.path).catch((e) => showToast(e.message)) },
          { label: 'Open folder', icon: 'external-link', disabled: isRemote(), action: () => window.diskScope.open(node.path).then((e) => { if (e) showToast(e); }) },
          { label: 'Copy full path', icon: 'copy', action: () => copyPath(node.path) }
        ]);
      }
    });

    // Sortable column headers
    document.querySelectorAll('[data-sort]').forEach((button) => button.addEventListener('click', () => {
      const key = button.dataset.sort;
      if (state.sortKey === key) state.sortAscending = !state.sortAscending;
      else {
        state.sortKey = key;
        state.sortAscending = key === 'name';
      }
      renderDirectoryRows();
    }));

    document.querySelectorAll('[data-largest-sort]').forEach((button) => button.addEventListener('click', () => {
      const key = button.dataset.largestSort;
      if (state.largestSortKey === key) state.largestSortAscending = !state.largestSortAscending;
      else {
        state.largestSortKey = key;
        state.largestSortAscending = key === 'name' || key === 'folder' || key === 'extension';
      }
      renderLargest();
    }));

    document.querySelectorAll('[data-ext-sort]').forEach((button) => button.addEventListener('click', () => {
      const key = button.dataset.extSort;
      if (state.extSortKey === key) state.extSortAscending = !state.extSortAscending;
      else {
        state.extSortKey = key;
        state.extSortAscending = key === 'extension';
      }
      sortExtensions();
      renderExtensions();
    }));

    // Treemap settings controls (live setStyle where possible!)
    $('#show-labels').addEventListener('change', (event) => {
      state.settings.labels = event.target.checked;
      applyTreeboxStyleChange();
    });
    $('#show-frames').addEventListener('change', (event) => {
      state.settings.frames = event.target.checked;
      applyTreeboxStyleChange();
    });
    $('#rounded-tiles').addEventListener('change', (event) => {
      state.settings.rounded = event.target.checked;
      applyTreeboxStyleChange();
    });
    $('#skip-single-child').addEventListener('change', (event) => {
      state.settings.skipSingleChild = event.target.checked;
      applyTreeboxStyleChange();
    });
    $('#show-parts').addEventListener('change', (event) => {
      state.settings.showParts = event.target.checked;
      persistSettings();
      scheduleTreeBuild(true);
    });
    $('#use-logical').addEventListener('change', (event) => setLogicalMetric(event.target.checked));
    $('#max-depth').addEventListener('change', (event) => {
      state.settings.maxDepth = Number(event.target.value);
      persistSettings();
      scheduleTreeBuild(true);
    });

    // Top menu bar & click-away dismissal
    document.querySelectorAll('.menu-button').forEach((button) => {
      button.addEventListener('click', (event) => { event.stopPropagation(); openMenu(button); });
      button.addEventListener('pointerenter', () => { if (!$('#menu-popover').classList.contains('hidden')) openMenu(button); });
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('#menu-popover')) closeMenus();
      if (!event.target.closest('#context-menu')) closeContextMenu();
      if (!event.target.closest('#roots-popover') && !event.target.closest('#roots-button')) closeRootsPopover();
      if (!event.target.closest('#treemap-options') && !event.target.closest('#treemap-settings-button')) closeOptionsPopover();
      if (!event.target.closest('#connection-popover') && !event.target.closest('#connect-button')) closeConnectionPopover();
    });

    // Global keyboard shortcuts
    document.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        openConnectModal();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); chooseDirectory(); return; }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        $('#tree-filter-input').focus();
        $('#tree-filter-input').select();
        return;
      }
      if (event.key === 'F5') { event.preventDefault(); startScan(); return; }
      if (event.ctrlKey && event.key === '.') { event.preventDefault(); cancelScan(); return; }
      if (event.altKey && event.key === 'ArrowUp') { event.preventDefault(); parentDirectory(); return; }
      if (event.key === 'Escape') {
        if (!$('#connect-modal').classList.contains('hidden')) {
          closeConnectModal();
          event.preventDefault();
          return;
        }
        if (!$('#remote-browse-modal').classList.contains('hidden')) {
          closeRemoteBrowseModal();
          event.preventDefault();
          return;
        }
        if (!$('#shortcuts-modal').classList.contains('hidden')) {
          closeShortcutsModal();
          event.preventDefault();
          return;
        }
        const anyPopoverOpen = !$('#menu-popover').classList.contains('hidden')
          || !$('#treemap-options').classList.contains('hidden')
          || !$('#connection-popover').classList.contains('hidden')
          || !$('#context-menu').classList.contains('hidden')
          || !$('#roots-popover').classList.contains('hidden');
        if (anyPopoverOpen) {
          closeAllPopovers();
          event.preventDefault();
          return;
        }
      }
      if (event.target.closest('canvas, input, button, select')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && !window.getSelection()?.toString()) {
        const node = selectedNode();
        if (node) {
          event.preventDefault();
          copyPath(node.path);
          return;
        }
      }
      if (event.key === '?') {
        event.preventDefault();
        openShortcutsModal();
        return;
      }
      if (event.key === 'Escape' || event.key === 'Backspace') {
        state.treebox?.zoomOut();
        return;
      }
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
        event.preventDefault();
        selectDirectory(state.selectedId);
      }
    });

    window.addEventListener('resize', () => {
      renderDirectoryRows();
      renderExtensions();
    });

    // Keep Treebox backing store crisp across display DPI changes.
    let dpiQuery = null;
    const watchDpi = () => {
      if (dpiQuery) dpiQuery.onchange = null;
      dpiQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      dpiQuery.onchange = () => {
        state.treebox?.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        watchDpi();
      };
    };
    watchDpi();

    bindSplitters();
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
    const savedSettings = loadStorage(STORAGE_SETTINGS_KEY, null);
    if (savedSettings && typeof savedSettings === 'object') {
      state.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
    }
    const savedRecents = loadStorage(STORAGE_RECENTS_KEY, []);
    if (Array.isArray(savedRecents)) state.recents = savedRecents.filter((entry) => typeof entry === 'string').slice(0, 6);

    applySavedLayout();
    syncSettingsInputs();
    refreshIcons();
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
        applyConnectionUi();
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
      await applyBackendSession(initial, initial.connection);
      updateMemory();
      setInterval(updateMemory, 5000);
      animateScreenshot();
    } catch (error) {
      setStatus('Startup error', 'circle-alert', 'error');
      showToast(error.message, 10000);
    }
  }

  initialize();
})();
