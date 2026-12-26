'use strict';

(() => {
  const F = window.DiskScopeFormat;
  const STORAGE_COLUMNS_KEY = 'diskscope.columns.v1';

  const COLUMN_SCHEMAS = {
    directory: [
      { key: 'name', label: 'Name', width: 'minmax(190px, 1fr)', minPx: 190, defaultVisible: true, locked: true, sortable: true },
      { key: 'proportion', label: 'Size Proportion', width: '114px', minPx: 114, defaultVisible: true, sortable: true },
      { key: 'percentage', label: 'Percentage', width: '92px', minPx: 92, defaultVisible: true, sortable: true, numeric: true },
      { key: 'physical', label: 'Physical Size', width: '102px', minPx: 102, defaultVisible: true, sortable: true, numeric: true },
      { key: 'logical', label: 'Logical Size', width: '98px', minPx: 98, defaultVisible: true, sortable: true, numeric: true },
      { key: 'files', label: 'Files', width: '68px', minPx: 68, defaultVisible: true, sortable: true, numeric: true },
      { key: 'folders', label: 'Folders', width: '74px', minPx: 74, defaultVisible: false, sortable: true, numeric: true },
      { key: 'modified', label: 'Modified', width: '132px', minPx: 132, defaultVisible: false, sortable: true, numeric: true },
      { key: 'created', label: 'Created', width: '132px', minPx: 132, defaultVisible: false, sortable: true, numeric: true }
    ],
    largest: [
      { key: 'name', label: 'Name', width: 'minmax(150px, 0.95fr)', minPx: 150, defaultVisible: true, locked: true, sortable: true },
      { key: 'folder', label: 'Folder', width: 'minmax(130px, 1fr)', minPx: 130, defaultVisible: true, sortable: true },
      { key: 'physical', label: 'Physical Size', width: '102px', minPx: 102, defaultVisible: true, sortable: true, numeric: true },
      { key: 'logical', label: 'Logical Size', width: '98px', minPx: 98, defaultVisible: true, sortable: true, numeric: true },
      { key: 'extension', label: 'Type', width: '76px', minPx: 76, defaultVisible: true, sortable: true },
      { key: 'modified', label: 'Modified', width: '132px', minPx: 132, defaultVisible: false, sortable: true, numeric: true },
      { key: 'created', label: 'Created', width: '132px', minPx: 132, defaultVisible: false, sortable: true, numeric: true }
    ],
    extension: [
      { key: 'extension', label: 'Type', width: '64px', minPx: 64, defaultVisible: true, locked: true, sortable: true },
      { key: 'color', label: 'Color', width: '24px', minPx: 24, defaultVisible: true, sortable: false, swatch: true },
      { key: 'description', label: 'Description', width: 'minmax(110px, 1fr)', minPx: 110, defaultVisible: true, sortable: false },
      { key: 'bytes', label: 'Bytes', width: '72px', minPx: 72, defaultVisible: true, sortable: true, numeric: true },
      { key: 'percent', label: '%', width: '52px', minPx: 52, defaultVisible: true, sortable: true, numeric: true },
      { key: 'count', label: 'Files', width: '60px', minPx: 60, defaultVisible: false, sortable: true, numeric: true }
    ]
  };

  function defaultColumnSet(table) {
    return COLUMN_SCHEMAS[table].filter((col) => col.defaultVisible).map((col) => col.key);
  }

  function loadColumnPrefs() {
    const saved = F.loadStorage(STORAGE_COLUMNS_KEY, null);
    const result = {};
    for (const table of Object.keys(COLUMN_SCHEMAS)) {
      const schema = COLUMN_SCHEMAS[table];
      const validKeys = new Set(schema.map((c) => c.key));
      const raw = Array.isArray(saved?.[table]) ? saved[table].filter((k) => validKeys.has(k)) : defaultColumnSet(table);
      const set = new Set(raw);
      for (const col of schema) {
        if (col.locked) set.add(col.key);
      }
      result[table] = set;
    }
    return result;
  }

  function createViewsController(ctx) {
    const { $, state } = ctx;
    state.columns = loadColumnPrefs();

    function saveColumnPrefs() {
      const plain = {};
      for (const table of Object.keys(COLUMN_SCHEMAS)) {
        plain[table] = [...state.columns[table]];
      }
      F.saveStorage(STORAGE_COLUMNS_KEY, plain);
    }

    function visibleColumns(table) {
      const enabled = state.columns[table];
      return COLUMN_SCHEMAS[table].filter((col) => col.locked || enabled.has(col.key));
    }

    function toggleColumn(table, key) {
      const schema = COLUMN_SCHEMAS[table];
      const col = schema.find((c) => c.key === key);
      if (!col || col.locked) return;
      const set = state.columns[table];
      if (set.has(key)) set.delete(key);
      else set.add(key);
      saveColumnPrefs();
      applyColumnLayouts();
      renderDirectoryRows();
      renderLargest();
      renderExtensions();
    }

    function resetColumns(table) {
      state.columns[table] = new Set(defaultColumnSet(table));
      saveColumnPrefs();
      applyColumnLayouts();
      renderDirectoryRows();
      renderLargest();
      renderExtensions();
    }

    function renderHeaderFor(table, element, sortAttr, activeSortKey, sortAsc) {
      const cols = visibleColumns(table);
      element.innerHTML = cols.map((col) => {
        if (col.swatch) return '<span class="swatch-col" aria-label="Color"></span>';
        if (!col.sortable) return `<span>${F.escapeHtml(col.label)}</span>`;
        const active = col.key === activeSortKey;
        const mark = active ? (sortAsc ? '▲' : '▼') : '';
        return `<button ${sortAttr}="${col.key}" class="${col.numeric ? 'num-col ' : ''}${active ? 'active-sort' : ''}"><span>${F.escapeHtml(col.label)}</span><span class="sortmark">${mark}</span></button>`;
      }).join('');
    }

    function applyColumnLayouts() {
      const dirCols = visibleColumns('directory');
      const dirContainer = $('#directory-container');
      dirContainer.style.setProperty('--dir-cols', dirCols.map((c) => c.width).join(' '));
      dirContainer.style.setProperty('--dir-min-width', `${dirCols.reduce((s, c) => s + c.minPx, 0)}px`);
      renderHeaderFor('directory', $('#directory-header'), 'data-sort', state.sortKey, state.sortAscending);

      const largestCols = visibleColumns('largest');
      const largestContainer = $('#largest-container');
      largestContainer.style.setProperty('--largest-cols', largestCols.map((c) => c.width).join(' '));
      largestContainer.style.setProperty('--largest-min-width', `${largestCols.reduce((s, c) => s + c.minPx, 0)}px`);
      renderHeaderFor('largest', $('#largest-header'), 'data-largest-sort', state.largestSortKey, state.largestSortAscending);

      const extCols = visibleColumns('extension');
      const extPanel = $('.extension-panel');
      extPanel.style.setProperty('--ext-cols', extCols.map((c) => c.width).join(' '));
      renderHeaderFor('extension', $('#extension-header'), 'data-ext-sort', state.extSortKey, state.extSortAscending);
    }

    function openColumnMenu(table, clientX, clientY) {
      const schema = COLUMN_SCHEMAS[table];
      const enabled = state.columns[table];
      const items = [
        { heading: 'Visible Columns' },
        ...schema.map((col) => ({
          label: col.label,
          checked: col.locked || enabled.has(col.key),
          disabled: Boolean(col.locked),
          action: () => toggleColumn(table, col.key)
        })),
        { divider: true },
        { label: 'Reset columns to default', icon: 'rotate-ccw', action: () => resetColumns(table) }
      ];
      ctx.showContextMenu(clientX, clientY, items);
    }

    function directoryTooltip(node) {
      if (node.aliasOf) return `${node.path} — alias of ${node.aliasOf}; not counted again`;
      if (node.mounted) return `${node.path} — mounted volume; not included in this scan`;
      return node.path;
    }

    function hasOwnVisibleFiles(node) {
      if (!node || !node.ownFileCount) return false;
      if (!state.highlightExtension) return true;
      return (node.extensions || []).some((g) => g.extension === state.highlightExtension && g.count > 0);
    }

    function hasExpandableContent(node) {
      return ctx.visibleChildren(node).length > 0 || hasOwnVisibleFiles(node);
    }

    function ensureFilesLoaded(nodeId) {
      if (state.scanning) return;
      const node = state.nodes.get(nodeId);
      if (!node || !node.ownFileCount || state.dirFiles.has(nodeId) || state.dirFilesLoading.has(nodeId)) return;
      const jobId = state.jobId;
      state.dirFilesLoading.add(nodeId);
      window.diskScope.listDirectoryFiles(node.path)
        .then((res) => {
          if (jobId !== state.jobId || !state.nodes.has(nodeId)) return;
          state.dirFiles.set(nodeId, Array.isArray(res?.files) ? res.files : []);
          renderDirectoryRows();
        })
        .catch(() => {
          if (jobId === state.jobId) state.dirFiles.set(nodeId, []);
        })
        .finally(() => {
          state.dirFilesLoading.delete(nodeId);
        });
    }

    function compareNodes(left, right) {
      const key = state.sortKey;
      let diff = 0;
      if (key === 'name') diff = left.name.localeCompare(right.name, undefined, { numeric: true });
      else if (key === 'files') diff = ctx.nodeFileCount(left) - ctx.nodeFileCount(right);
      else if (key === 'folders') diff = ctx.nodeDirectoryCount(left) - ctx.nodeDirectoryCount(right);
      else if (key === 'modified') diff = (left.lastModified || 0) - (right.lastModified || 0);
      else if (key === 'created') diff = (left.created || 0) - (right.created || 0);
      else if (key === 'logical' || key === 'physical') diff = ctx.nodeMetric(left, key) - ctx.nodeMetric(right, key);
      else diff = ctx.nodeSize(left) - ctx.nodeSize(right);
      if (diff === 0) diff = left.name.localeCompare(right.name);
      return state.sortAscending ? diff : -diff;
    }

    function compareFiles(left, right) {
      const key = state.sortKey;
      const activeMetric = ctx.metric();
      let diff = 0;
      if (key === 'name') diff = left.name.localeCompare(right.name, undefined, { numeric: true });
      else if (key === 'modified') diff = (left.modified || 0) - (right.modified || 0);
      else if (key === 'created') diff = (left.created || 0) - (right.created || 0);
      else if (key === 'logical') diff = left.logical - right.logical;
      else if (key === 'physical') diff = left.physical - right.physical;
      else diff = left[activeMetric] - right[activeMetric];
      if (diff === 0) diff = left.name.localeCompare(right.name);
      return state.sortAscending ? diff : -diff;
    }

    function computeTreeSearchMatches() {
      const query = state.treeQuery.trim().toLowerCase();
      if (!query) return null;
      const includedDirs = new Set();
      const matchedFilePaths = new Set();
      const addAncestors = (node) => {
        let cursor = node;
        while (cursor && !includedDirs.has(cursor.id)) {
          includedDirs.add(cursor.id);
          cursor = state.nodes.get(cursor.parentId);
        }
      };
      for (const node of state.nodes.values()) {
        if (state.highlightTotals && node.id !== state.rootId && ctx.nodeFileCount(node) === 0) continue;
        if (node.name.toLowerCase().includes(query) || node.path.toLowerCase().includes(query)) {
          addAncestors(node);
        }
        const files = state.dirFiles.get(node.id);
        if (files) {
          for (const file of files) {
            if (state.highlightExtension && file.extension !== state.highlightExtension) continue;
            if (file.name.toLowerCase().includes(query) || file.path.toLowerCase().includes(query)) {
              matchedFilePaths.add(file.path);
              addAncestors(node);
            }
          }
        }
      }
      return { includedDirs, matchedFilePaths };
    }

    function flattenDirectories() {
      const rows = [];
      const search = computeTreeSearchMatches();

      function visit(id) {
        const node = state.nodes.get(id);
        if (!node || (state.highlightTotals && id !== state.rootId && ctx.nodeFileCount(node) === 0)) return;
        if (search && !search.includedDirs.has(id)) return;
        rows.push({ kind: 'dir', key: `dir:${node.id}`, id: node.id, path: node.path, node });

        const isExpanded = search ? true : state.expanded.has(id);
        if (!isExpanded) return;

        // Directories always appear BEFORE direct files (Explorer/Finder convention).
        const children = ctx.visibleChildren(node).sort(compareNodes);
        for (const child of children) visit(child.id);

        if (hasOwnVisibleFiles(node)) {
          if (!state.dirFiles.has(id)) {
            ensureFilesLoaded(id);
          } else {
            const directFiles = state.dirFiles.get(id).filter((file) => {
              if (state.highlightExtension && file.extension !== state.highlightExtension) return false;
              if (search && !search.matchedFilePaths.has(file.path)) return false;
              return true;
            }).sort(compareFiles);
            for (const file of directFiles) {
              rows.push({
                kind: 'file',
                key: `file:${file.path}`,
                path: file.path,
                parentId: node.id,
                depth: node.depth + 1,
                file
              });
            }
          }
        }
      }

      if (state.rootId !== null) visit(state.rootId);
      state.visibleRows = rows;
      return rows;
    }

    function updateSortMarks() {
      renderHeaderFor('directory', $('#directory-header'), 'data-sort', state.sortKey, state.sortAscending);
      renderHeaderFor('largest', $('#largest-header'), 'data-largest-sort', state.largestSortKey, state.largestSortAscending);
      renderHeaderFor('extension', $('#extension-header'), 'data-ext-sort', state.extSortKey, state.extSortAscending);
    }

    function renderDirectoryCell(col, entry, ctxRow) {
      const { kind } = entry;
      if (col.key === 'name') {
        if (kind === 'dir') {
          const { node, expandable, expanded, isRoot } = ctxRow;
          const rowBadge = node.mounted
            ? '<span class="row-tag">mount</span>'
            : node.aliasOf ? '<span class="row-tag">alias</span>' : '';
          const folderIcon = isRoot ? 'hard-drive' : (expandable && expanded ? 'folder-open' : 'folder');
          return `<span class="tree-name" style="--indent:${node.depth}">
            <button class="tree-toggle${expandable ? '' : ' placeholder'}" data-toggle="${node.id}" tabindex="-1" aria-label="${expanded ? 'Collapse' : 'Expand'} ${F.escapeHtml(node.name)}">${F.iconSvg(expanded ? 'chevron-down' : 'chevron-right')}</button>
            ${F.iconSvg(folderIcon)}
            <span class="name-label">${F.escapeHtml(node.name)}</span>${rowBadge}${node.error ? `<span class="error-mark" role="img" aria-label="${F.escapeHtml(node.error)}" title="${F.escapeHtml(node.error)}">${F.iconSvg('triangle-alert')}</span>` : ''}
          </span>`;
        }
        const { file } = entry;
        const color = F.colorForExtension(file.extension);
        return `<span class="tree-name" style="--indent:${entry.depth};--file-color:${color}">
          <span class="tree-toggle placeholder" aria-hidden="true"></span>
          ${F.iconSvg('file')}
          <span class="name-label">${F.escapeHtml(file.name)}</span>
        </span>`;
      }
      if (col.key === 'proportion') {
        const barEmpty = ctxRow.percentage <= 0;
        const fillColor = ctxRow.barColor;
        const style = barEmpty
          ? 'width:0%'
          : fillColor
            ? `width:${Math.min(100, ctxRow.percentage * 100).toFixed(2)}%;background:${fillColor}`
            : `width:${Math.min(100, ctxRow.percentage * 100).toFixed(2)}%`;
        return `<span><span class="proportion-track"><span class="proportion-fill${barEmpty ? ' is-empty' : ''}" style="${style}"></span></span></span>`;
      }
      if (col.key === 'percentage') {
        return `<span class="num-col">${ctxRow.rootPercentage === null ? '…' : F.formatPercent(ctxRow.rootPercentage)}</span>`;
      }
      if (col.key === 'physical') {
        return `<span class="num-col" title="${F.formatNumber(ctxRow.physical)} bytes">${F.formatBytes(ctxRow.physical)}${ctxRow.complete ? '' : '…'}</span>`;
      }
      if (col.key === 'logical') {
        return `<span class="num-col dim-col" title="${F.formatNumber(ctxRow.logical)} bytes">${F.formatBytes(ctxRow.logical)}${ctxRow.complete ? '' : '…'}</span>`;
      }
      if (col.key === 'files') {
        if (kind === 'file') return '<span class="num-col dim-col">—</span>';
        return `<span class="num-col dim-col">${ctxRow.complete ? F.formatNumber(ctx.nodeFileCount(entry.node)) : '…'}</span>`;
      }
      if (col.key === 'folders') {
        if (kind === 'file') return '<span class="num-col dim-col">—</span>';
        return `<span class="num-col dim-col">${ctxRow.complete ? F.formatNumber(ctx.nodeDirectoryCount(entry.node)) : '…'}</span>`;
      }
      if (col.key === 'modified') {
        const ts = kind === 'dir' ? entry.node.lastModified : entry.file.modified;
        return `<span class="time-col" title="${F.escapeHtml(F.formatFullTimestamp(ts))}">${F.formatTimestamp(ts)}</span>`;
      }
      if (col.key === 'created') {
        const ts = kind === 'dir' ? entry.node.created : entry.file.created;
        return `<span class="time-col" title="${F.escapeHtml(F.formatFullTimestamp(ts))}">${F.formatTimestamp(ts)}</span>`;
      }
      return '<span></span>';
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
        container.innerHTML = `<div class="empty-list">No items match “${F.escapeHtml(state.treeQuery.trim())}”.</div>`;
        updateSortMarks();
        return;
      }
      spacer.style.height = `${rows.length * F.ROW_HEIGHT}px`;
      const first = Math.max(0, Math.floor(scroll.scrollTop / F.ROW_HEIGHT) - 8);
      const last = Math.min(rows.length, Math.ceil((scroll.scrollTop + scroll.clientHeight) / F.ROW_HEIGHT) + 8);
      const root = state.nodes.get(state.rootId);
      const rootSize = root?.complete ? Math.max(1, ctx.nodeSize(root)) : null;
      const filterColor = state.highlightExtension ? F.colorForExtension(state.highlightExtension) : null;
      const cols = visibleColumns('directory');
      const activeMetric = ctx.metric();
      const html = [];

      for (let i = first; i < last; i += 1) {
        const entry = rows[i];
        const selected = state.selectedKeys.has(entry.key);
        if (entry.kind === 'dir') {
          const node = entry.node;
          const expandable = hasExpandableContent(node);
          const expanded = queryActive || state.expanded.has(node.id);
          const parent = state.nodes.get(node.parentId);
          const physical = ctx.nodeMetric(node, 'physical');
          const logical = ctx.nodeMetric(node, 'logical');
          const size = ctx.nodeSize(node);
          const percentage = parent ? size / Math.max(1, ctx.nodeSize(parent)) : 1;
          const rootPercentage = rootSize === null ? null : size / rootSize;
          const isRoot = node.id === state.rootId;
          const isMuted = Boolean(node.aliasOf || node.mounted);
          const ctxRow = { node, expandable, expanded, isRoot, physical, logical, percentage, rootPercentage, complete: node.complete, barColor: filterColor };
          const cells = cols.map((col) => renderDirectoryCell(col, entry, ctxRow)).join('');
          html.push(`<div class="directory-row${selected ? ' selected' : ''}${isRoot ? ' root-row' : ''}${node.error ? ' partial' : ''}${isMuted ? ' muted-row' : ''}" data-key="${F.escapeHtml(entry.key)}" data-id="${node.id}" style="top:${i * F.ROW_HEIGHT}px;position:absolute;left:0;right:0" title="${F.escapeHtml(directoryTooltip(node))}">${cells}</div>`);
        } else {
          const file = entry.file;
          const parent = state.nodes.get(entry.parentId);
          const size = file[activeMetric] || 0;
          const percentage = parent ? size / Math.max(1, ctx.nodeSize(parent)) : 0;
          const rootPercentage = rootSize === null ? null : size / rootSize;
          const ctxRow = {
            physical: file.physical,
            logical: file.logical,
            percentage,
            rootPercentage,
            complete: true,
            barColor: filterColor || F.colorForExtension(file.extension)
          };
          const cells = cols.map((col) => renderDirectoryCell(col, entry, ctxRow)).join('');
          html.push(`<div class="directory-row file-row${selected ? ' selected' : ''}" data-key="${F.escapeHtml(entry.key)}" data-file-path="${F.escapeHtml(file.path)}" data-parent-id="${entry.parentId}" data-extension="${F.escapeHtml(file.extension)}" style="top:${i * F.ROW_HEIGHT}px;position:absolute;left:0;right:0" title="${F.escapeHtml(file.path)}">${cells}</div>`);
        }
      }
      container.innerHTML = html.join('');
      updateSortMarks();
    }

    function revealSelectionInTree() {
      const targetKey = state.selectedKey || (state.selectedId !== null ? `dir:${state.selectedId}` : null);
      const index = state.visibleRows.findIndex((entry) => entry.key === targetKey);
      if (index < 0) return;
      const scroll = $('#directory-scroll');
      const top = index * F.ROW_HEIGHT;
      if (top < scroll.scrollTop || top + F.ROW_HEIGHT > scroll.scrollTop + scroll.clientHeight) {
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

    function sortExtensions() {
      const key = state.extSortKey;
      const m = ctx.metric();
      state.sortedExtensions = [...state.extensions.values()].sort((left, right) => {
        let diff = 0;
        if (key === 'extension') diff = F.displayExtension(left.extension).localeCompare(F.displayExtension(right.extension));
        else if (key === 'count') diff = (left.count || 0) - (right.count || 0);
        else diff = (left[m] || 0) - (right[m] || 0);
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

    function filteredExtensionsList() {
      const query = state.extensionQuery.trim().toLowerCase();
      if (!query) return state.sortedExtensions;
      return state.sortedExtensions.filter((group) =>
        group.extension.toLowerCase().includes(query)
        || F.displayExtension(group.extension).toLowerCase().includes(query)
        || F.descriptionForExtension(group.extension).toLowerCase().includes(query)
      );
    }

    function renderCompositionBar(total) {
      const bar = $('#extension-bar');
      if (!bar) return;
      if (!state.sortedExtensions.length || total <= 0) {
        bar.innerHTML = '';
        return;
      }
      const m = ctx.metric();
      const bySize = [...state.extensions.values()]
        .filter((group) => (group[m] || 0) > 0)
        .sort((a, b) => (b[m] || 0) - (a[m] || 0));
      const top = bySize.slice(0, 8);
      let shownWeight = 0;
      const segments = [];
      for (const group of top) {
        const value = group[m] || 0;
        const pct = (value / total) * 100;
        if (pct < 0.8 && segments.length >= 4) break;
        shownWeight += value;
        const active = group.extension === state.highlightExtension;
        const dimmed = Boolean(state.highlightExtension && !active);
        segments.push(`<button type="button" class="composition-seg${active ? ' active' : ''}${dimmed ? ' dimmed' : ''}" data-bar-ext="${F.escapeHtml(group.extension)}" style="flex:${value};background:${F.colorForExtension(group.extension)}" title="${F.escapeHtml(F.displayExtension(group.extension))} · ${F.formatBytes(value)} (${F.formatPercent(value / total)}) — click to filter" aria-label="Filter ${F.escapeHtml(F.displayExtension(group.extension))}"></button>`);
      }
      const remainder = Math.max(0, total - shownWeight);
      if (remainder > 0 && bySize.length > segments.length) {
        const dimmed = Boolean(state.highlightExtension);
        segments.push(`<span class="composition-seg${dimmed ? ' dimmed' : ''}" style="flex:${remainder};background:#455365" title="Other file types · ${F.formatBytes(remainder)} (${F.formatPercent(remainder / total)})"></span>`);
      }
      bar.innerHTML = segments.join('');
    }

    function renderExtensionCell(col, group, color, share, m) {
      if (col.key === 'extension') return `<span class="ext-type-col">${F.escapeHtml(F.displayExtension(group.extension))}</span>`;
      if (col.key === 'color') return `<span class="ext-swatch-col"><span class="color-swatch" style="background:${color}"></span></span>`;
      if (col.key === 'description') return `<span class="ext-desc-col">${F.escapeHtml(F.descriptionForExtension(group.extension))}</span>`;
      if (col.key === 'bytes') return `<span class="num-col" title="${F.formatNumber(group[m])} bytes">${F.formatBytes(group[m])}</span>`;
      if (col.key === 'percent') return `<span class="num-col ext-pct-col">${F.formatPercent(share)}</span>`;
      if (col.key === 'count') return `<span class="num-col ext-pct-col">${F.formatNumber(group.count)}</span>`;
      return '<span></span>';
    }

    function renderExtensions() {
      const m = ctx.metric();
      const total = [...state.extensions.values()].reduce((sum, group) => sum + (group[m] || 0), 0);
      renderCompositionBar(total);

      const rows = filteredExtensionsList();
      const scroll = $('#extension-scroll');
      const entire = $('#extension-rows');
      entire.style.position = 'relative';
      entire.setAttribute('aria-busy', String(state.filtering));

      if (!rows.length && state.extensionQuery.trim()) {
        entire.style.height = '100px';
        entire.innerHTML = `<div class="empty-list">No types match “${F.escapeHtml(state.extensionQuery.trim())}”.</div>`;
      } else {
        entire.style.height = `${rows.length * F.ROW_HEIGHT}px`;
        const first = Math.max(0, Math.floor(scroll.scrollTop / F.ROW_HEIGHT) - 5);
        const last = Math.min(rows.length, Math.ceil((scroll.scrollTop + scroll.clientHeight) / F.ROW_HEIGHT) + 5);
        const cols = visibleColumns('extension');
        const html = [];
        for (let i = first; i < last; i += 1) {
          const group = rows[i];
          const selected = group.extension === state.highlightExtension || group.extension === state.pendingExtension;
          const pending = group.extension === state.pendingExtension;
          const color = F.colorForExtension(group.extension);
          const share = group[m] / Math.max(1, total);
          const desc = F.descriptionForExtension(group.extension);
          const cells = cols.map((col) => renderExtensionCell(col, group, color, share, m)).join('');
          html.push(`<div class="extension-row${selected ? ' selected' : ''}${pending ? ' pending' : ''}" data-extension="${F.escapeHtml(group.extension)}" style="top:${i * F.ROW_HEIGHT}px;position:absolute;left:0;right:0;--row-color:${color};--share:${Math.min(100, share * 100).toFixed(1)}%" role="button" tabindex="0" aria-pressed="${selected}" aria-busy="${pending}" aria-label="Filter ${F.escapeHtml(F.displayExtension(group.extension))} files" title="${F.escapeHtml(F.displayExtension(group.extension))} — ${F.escapeHtml(desc)} (${F.formatNumber(group.count)} files)">${cells}</div>`);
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
        clearLabel.textContent = state.highlightExtension ? `Clear ${ctx.selectedExtensionLabel()}` : 'Clear filter';
      }
      updateSortMarks();
    }

    function sortedLargestFiles(files) {
      const query = state.treeQuery.trim().toLowerCase();
      const filtered = query
        ? files.filter((file) => file.name.toLowerCase().includes(query) || file.path.toLowerCase().includes(query))
        : [...files];
      const key = state.largestSortKey;
      filtered.sort((left, right) => {
        let diff = 0;
        if (key === 'name') diff = left.name.localeCompare(right.name, undefined, { numeric: true });
        else if (key === 'folder') diff = left.path.localeCompare(right.path, undefined, { numeric: true });
        else if (key === 'extension') diff = F.displayExtension(left.extension).localeCompare(F.displayExtension(right.extension));
        else if (key === 'physical') diff = left.physical - right.physical;
        else if (key === 'modified') diff = (left.modified || 0) - (right.modified || 0);
        else if (key === 'created') diff = (left.created || 0) - (right.created || 0);
        else diff = left.logical - right.logical;
        if (diff === 0) diff = left.name.localeCompare(right.name);
        return state.largestSortAscending ? diff : -diff;
      });
      return filtered;
    }

    function renderLargestCell(col, file, folder, color) {
      if (col.key === 'name') return `<span class="largest-name">${F.escapeHtml(file.name)}</span>`;
      if (col.key === 'folder') return `<span class="largest-folder">${F.escapeHtml(folder)}</span>`;
      if (col.key === 'physical') return `<span class="num-col" title="${F.formatNumber(file.physical)} bytes">${F.formatBytes(file.physical)}</span>`;
      if (col.key === 'logical') return `<span class="num-col" title="${F.formatNumber(file.logical)} bytes">${F.formatBytes(file.logical)}</span>`;
      if (col.key === 'extension') return `<span><span class="ext-pill"><i class="ext-dot" style="background:${color}"></i>${F.escapeHtml(F.displayExtension(file.extension))}</span></span>`;
      if (col.key === 'modified') return `<span class="time-col" title="${F.escapeHtml(F.formatFullTimestamp(file.modified))}">${F.formatTimestamp(file.modified)}</span>`;
      if (col.key === 'created') return `<span class="time-col" title="${F.escapeHtml(F.formatFullTimestamp(file.created))}">${F.formatTimestamp(file.created)}</span>`;
      return '<span></span>';
    }

    function renderLargest() {
      const container = $('#largest-rows');
      const extension = state.highlightExtension;
      const rawFiles = extension ? state.largestByExtension.get(extension) : state.largest;
      if (!rawFiles?.length) {
        state.visibleLargestFiles = [];
        const message = state.scanning
          ? 'The largest-files ranking will appear when the scan completes.'
          : state.largestLoading === extension ? `Loading largest ${ctx.selectedExtensionLabel()} files…`
            : extension ? 'No matching files were found.' : 'No regular files were found.';
        container.innerHTML = `<div class="empty-list">${message}</div>`;
        updateSortMarks();
        return;
      }
      const files = sortedLargestFiles(rawFiles);
      state.visibleLargestFiles = files;
      if (!files.length) {
        container.innerHTML = `<div class="empty-list">No largest files match “${F.escapeHtml(state.treeQuery.trim())}”.</div>`;
        updateSortMarks();
        return;
      }
      const cols = visibleColumns('largest');
      container.innerHTML = files.map((file) => {
        const folder = file.path.slice(0, -file.name.length).replace(/[\\/]$/, '');
        const color = F.colorForExtension(file.extension);
        const selected = state.selectedLargestPaths.has(file.path);
        const cells = cols.map((col) => renderLargestCell(col, file, folder, color)).join('');
        return `<div class="largest-row${selected ? ' selected' : ''}" data-path="${F.escapeHtml(file.path)}" data-extension="${F.escapeHtml(file.extension)}" title="${F.escapeHtml(file.path)} — double-click to ${ctx.isRemote() ? 'copy path' : 'open'}, right-click for actions">${cells}</div>`;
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
        if (request === state.largestRequest) ctx.showToast(error.message, 4000);
      } finally {
        if (request === state.largestRequest) {
          state.largestLoading = null;
          renderLargest();
        }
      }
    }

    function updateSelectionDetail() {
      const detail = $('#extension-detail');
      const m = ctx.metric();
      if (state.pendingExtension) {
        const label = ctx.selectedExtensionLabel();
        const color = F.colorForExtension(state.pendingExtension);
        const message = state.scanning ? `${label} filter will be applied when the scan finishes` : `Applying ${label} filter…`;
        detail.innerHTML = `
          <div class="detail-badge"><span class="detail-dot" style="background:${color}"></span></div>
          <div class="detail-content"><strong>${F.escapeHtml(label)}</strong><span>${F.escapeHtml(message)}</span></div>
        `;
        return;
      }
      if (state.highlightExtension) {
        const group = state.extensions.get(state.highlightExtension);
        if (group) {
          const color = F.colorForExtension(group.extension);
          const total = [...state.extensions.values()].reduce((sum, item) => sum + (item[m] || 0), 0);
          const share = F.formatPercent(group[m] / Math.max(1, total));
          detail.innerHTML = `
            <div class="detail-badge"><span class="detail-dot" style="background:${color}"></span></div>
            <div class="detail-content">
              <strong>${F.escapeHtml(F.displayExtension(group.extension))} · ${F.formatBytes(group[m], true)} (${share})</strong>
              <span>${F.formatNumber(group.count)} files · ${F.escapeHtml(F.descriptionForExtension(group.extension))}</span>
            </div>
            <div class="detail-actions">
              <button type="button" class="detail-action-btn" data-detail-action="largest" title="View largest ${F.escapeHtml(F.displayExtension(group.extension))} files">${F.iconSvg('list-ordered')}</button>
            </div>
          `;
          return;
        }
      }

      const selectedItems = ctx.getSelectedItems();
      if (selectedItems.length > 1) {
        const pruned = F.pruneNestedItems(selectedItems);
        const totalSize = pruned.reduce((sum, item) => sum + (item.size || 0), 0);
        const dirs = selectedItems.filter((item) => item.kind === 'dir').length;
        const files = selectedItems.length - dirs;
        const breakdown = [dirs ? `${dirs} folder${dirs === 1 ? '' : 's'}` : '', files ? `${files} file${files === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
        const canDelete = ctx.getRemovableTargets().length > 0;
        detail.innerHTML = `
          <div class="detail-badge">${F.iconSvg('layers')}</div>
          <div class="detail-content">
            <strong>${selectedItems.length} items selected · ${F.formatBytes(totalSize, true)}</strong>
            <span>${breakdown}</span>
          </div>
          <div class="detail-actions">
            <button type="button" class="detail-action-btn" data-detail-action="copy" title="Copy selected paths">${F.iconSvg('copy')}</button>
            ${canDelete ? `<button type="button" class="detail-action-btn danger-icon" data-detail-action="delete" title="Delete selected permanently (Del)">${F.iconSvg('trash-2')}</button>` : ''}
          </div>
        `;
        return;
      }

      if (selectedItems.length === 1 && selectedItems[0].kind === 'file') {
        const item = selectedItems[0];
        const color = F.colorForExtension(item.extension || F.EMPTY_EXTENSION);
        detail.innerHTML = `
          <div class="detail-badge"><span class="detail-dot" style="background:${color}"></span></div>
          <div class="detail-content">
            <strong>${F.escapeHtml(item.name)} · ${F.formatBytes(item.size, true)}</strong>
            <span>${F.escapeHtml(F.displayExtension(item.extension || F.EMPTY_EXTENSION))} · ${F.escapeHtml(item.path)}</span>
          </div>
          <div class="detail-actions">
            ${ctx.isRemote() ? '' : `<button type="button" class="detail-action-btn" data-detail-action="reveal" title="Reveal in file manager">${F.iconSvg('folder-search')}</button>`}
            <button type="button" class="detail-action-btn" data-detail-action="copy" title="Copy path">${F.iconSvg('copy')}</button>
            <button type="button" class="detail-action-btn danger-icon" data-detail-action="delete" title="Delete permanently (Del)">${F.iconSvg('trash-2')}</button>
          </div>
        `;
        return;
      }

      const node = ctx.selectedNode();
      if (node) {
        const canDelete = node.id !== state.rootId;
        detail.innerHTML = `
          <div class="detail-badge folder-badge">${F.iconSvg(node.id === state.rootId ? 'hard-drive' : 'folder')}</div>
          <div class="detail-content">
            <strong>${F.escapeHtml(node.name)} · ${F.formatBytes(ctx.nodeSize(node), true)}${node.complete ? '' : ' (partial)'}</strong>
            <span>${F.formatNumber(ctx.nodeFileCount(node))} files · ${F.formatNumber(ctx.nodeDirectoryCount(node))} folders${node.error ? ` · ${F.escapeHtml(node.error)}` : ''}</span>
          </div>
          <div class="detail-actions">
            ${ctx.isRemote() ? '' : `<button type="button" class="detail-action-btn" data-detail-action="reveal" title="Reveal in file manager">${F.iconSvg('folder-search')}</button>`}
            <button type="button" class="detail-action-btn" data-detail-action="copy" title="Copy path">${F.iconSvg('copy')}</button>
            ${canDelete ? `<button type="button" class="detail-action-btn danger-icon" data-detail-action="delete" title="Delete permanently (Del)">${F.iconSvg('trash-2')}</button>` : ''}
          </div>
        `;
      } else {
        detail.innerHTML = '<span class="muted">Select an extension to show only matching files.</span>';
      }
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

    function updateViewLabels() {
      const label = state.highlightExtension
        ? (state.highlightExtension === F.EMPTY_EXTENSION ? 'Extensionless' : F.displayExtension(state.highlightExtension))
        : null;
      $('#all-files-label').textContent = label ? `All ${label} Files` : 'All Files';
      $('#largest-files-label').textContent = label ? `Largest ${label} Files` : 'Largest Files';
    }

    return {
      applyColumnLayouts,
      openColumnMenu,
      ensureFilesLoaded,
      hasExpandableContent,
      renderDirectoryRows,
      revealSelectionInTree,
      expandAncestors,
      sortExtensions,
      mergeExtensions,
      renderExtensions,
      renderLargest,
      loadLargestFiles,
      updateSelectionDetail,
      calculateExtensionTotals,
      updateViewLabels
    };
  }

  window.DiskScopeViews = { createViewsController };
})();
