'use strict';

(() => {
  const F = window.DiskScopeFormat;

  function createViewsController(ctx) {
    const { $, state } = ctx;

    function directoryTooltip(node) {
      if (node.aliasOf) return `${node.path} — alias of ${node.aliasOf}; not counted again`;
      if (node.mounted) return `${node.path} — mounted volume; not included in this scan`;
      return node.path;
    }

    function compareNodes(left, right) {
      const key = state.sortKey;
      let diff = 0;
      if (key === 'name') diff = left.name.localeCompare(right.name, undefined, { numeric: true });
      else if (key === 'files') diff = ctx.nodeFileCount(left) - ctx.nodeFileCount(right);
      else if (key === 'logical' || key === 'physical') diff = ctx.nodeMetric(left, key) - ctx.nodeMetric(right, key);
      else diff = ctx.nodeSize(left) - ctx.nodeSize(right);
      if (diff === 0) diff = left.name.localeCompare(right.name);
      return state.sortAscending ? diff : -diff;
    }

    function computeTreeSearchMatches() {
      const query = state.treeQuery.trim().toLowerCase();
      if (!query) return null;
      const included = new Set();
      for (const node of state.nodes.values()) {
        if (state.highlightTotals && node.id !== state.rootId && ctx.nodeFileCount(node) === 0) continue;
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
        if (!node || (state.highlightTotals && id !== state.rootId && ctx.nodeFileCount(node) === 0)) return;
        if (searchMatches && !searchMatches.has(id)) return;
        rows.push(node);
        if (!searchMatches && !state.expanded.has(id)) return;
        const children = ctx.visibleChildren(node).sort(compareNodes);
        for (const child of children) visit(child.id);
      }
      if (state.rootId !== null) visit(state.rootId);
      state.visibleRows = rows;
      return rows;
    }

    function updateSortMarks() {
      document.querySelectorAll('[data-sort]').forEach((btn) => {
        const active = btn.dataset.sort === state.sortKey;
        btn.classList.toggle('active-sort', active);
        const marker = btn.querySelector('.sortmark');
        if (marker) marker.textContent = active ? (state.sortAscending ? '▲' : '▼') : '';
      });
      document.querySelectorAll('[data-largest-sort]').forEach((btn) => {
        const active = btn.dataset.largestSort === state.largestSortKey;
        btn.classList.toggle('active-sort', active);
        const marker = btn.querySelector('.sortmark');
        if (marker) marker.textContent = active ? (state.largestSortAscending ? '▲' : '▼') : '';
      });
      document.querySelectorAll('[data-ext-sort]').forEach((btn) => {
        const active = btn.dataset.extSort === state.extSortKey;
        btn.classList.toggle('active-sort', active);
        const marker = btn.querySelector('.sortmark');
        if (marker) marker.textContent = active ? (state.extSortAscending ? '▲' : '▼') : '';
      });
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
        container.innerHTML = `<div class="empty-list">No folders match “${F.escapeHtml(state.treeQuery.trim())}”.</div>`;
        updateSortMarks();
        return;
      }
      spacer.style.height = `${rows.length * F.ROW_HEIGHT}px`;
      const first = Math.max(0, Math.floor(scroll.scrollTop / F.ROW_HEIGHT) - 8);
      const last = Math.min(rows.length, Math.ceil((scroll.scrollTop + scroll.clientHeight) / F.ROW_HEIGHT) + 8);
      const root = state.nodes.get(state.rootId);
      const filterColor = state.highlightExtension ? F.colorForExtension(state.highlightExtension) : null;
      const html = [];
      for (let i = first; i < last; i += 1) {
        const node = rows[i];
        const hasChildren = ctx.visibleChildren(node).length > 0;
        const expanded = queryActive || state.expanded.has(node.id);
        const parent = state.nodes.get(node.parentId);
        const physical = ctx.nodeMetric(node, 'physical');
        const logical = ctx.nodeMetric(node, 'logical');
        const percentage = parent ? ctx.nodeSize(node) / Math.max(1, ctx.nodeSize(parent)) : 1;
        const rootPercentage = root?.complete ? ctx.nodeSize(node) / Math.max(1, ctx.nodeSize(root)) : null;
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
        const folderIcon = isRoot ? 'hard-drive' : (hasChildren && expanded ? 'folder-open' : 'folder');
        html.push(`<div class="directory-row${node.id === state.selectedId ? ' selected' : ''}${isRoot ? ' root-row' : ''}${node.error ? ' partial' : ''}${isMuted ? ' muted-row' : ''}" data-id="${node.id}" style="top:${i * F.ROW_HEIGHT}px;position:absolute;left:0;right:0" title="${F.escapeHtml(directoryTooltip(node))}">
          <span class="tree-name" style="--indent:${node.depth}">
            <button class="tree-toggle${hasChildren ? '' : ' placeholder'}" data-toggle="${node.id}" tabindex="-1" aria-label="${expanded ? 'Collapse' : 'Expand'} ${F.escapeHtml(node.name)}">${F.iconSvg(expanded ? 'chevron-down' : 'chevron-right')}</button>
            ${F.iconSvg(folderIcon)}
            <span class="name-label">${F.escapeHtml(node.name)}</span>${rowBadge}${node.error ? `<span class="error-mark" role="img" aria-label="${F.escapeHtml(node.error)}" title="${F.escapeHtml(node.error)}">${F.iconSvg('triangle-alert')}</span>` : ''}
          </span>
          <span><span class="proportion-track"><span class="proportion-fill${barEmpty ? ' is-empty' : ''}" style="${barStyle}"></span></span></span>
          <span class="num-col">${rootPercentage === null ? '…' : F.formatPercent(rootPercentage)}</span>
          <span class="num-col" title="${F.formatNumber(physical)} bytes">${F.formatBytes(physical)}${node.complete ? '' : '…'}</span>
          <span class="num-col dim-col" title="${F.formatNumber(logical)} bytes">${F.formatBytes(logical)}${node.complete ? '' : '…'}</span>
          <span class="num-col dim-col">${node.complete ? F.formatNumber(ctx.nodeFileCount(node)) : '…'}</span>
        </div>`);
      }
      container.innerHTML = html.join('');
      updateSortMarks();
    }

    function revealSelectionInTree() {
      const index = state.visibleRows.findIndex((node) => node.id === state.selectedId);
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
      const metric = ctx.metric();
      state.sortedExtensions = [...state.extensions.values()].sort((left, right) => {
        let diff = 0;
        if (key === 'extension') diff = F.displayExtension(left.extension).localeCompare(F.displayExtension(right.extension));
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
      const metric = ctx.metric();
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
        segments.push(`<button type="button" class="composition-seg${active ? ' active' : ''}${dimmed ? ' dimmed' : ''}" data-bar-ext="${F.escapeHtml(group.extension)}" style="flex:${value};background:${F.colorForExtension(group.extension)}" title="${F.escapeHtml(F.displayExtension(group.extension))} · ${F.formatBytes(value)} (${F.formatPercent(value / total)}) — click to filter" aria-label="Filter ${F.escapeHtml(F.displayExtension(group.extension))}"></button>`);
      }
      const remainder = Math.max(0, total - shownWeight);
      if (remainder > 0 && bySize.length > segments.length) {
        const dimmed = Boolean(state.highlightExtension);
        segments.push(`<span class="composition-seg${dimmed ? ' dimmed' : ''}" style="flex:${remainder};background:#455365" title="Other file types · ${F.formatBytes(remainder)} (${F.formatPercent(remainder / total)})"></span>`);
      }
      bar.innerHTML = segments.join('');
    }

    function renderExtensions() {
      const metric = ctx.metric();
      const total = [...state.extensions.values()].reduce((sum, group) => sum + (group[metric] || 0), 0);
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
        const html = [];
        for (let i = first; i < last; i += 1) {
          const group = rows[i];
          const selected = group.extension === state.highlightExtension || group.extension === state.pendingExtension;
          const pending = group.extension === state.pendingExtension;
          const color = F.colorForExtension(group.extension);
          const share = group[metric] / Math.max(1, total);
          const desc = F.descriptionForExtension(group.extension);
          html.push(`<div class="extension-row${selected ? ' selected' : ''}${pending ? ' pending' : ''}" data-extension="${F.escapeHtml(group.extension)}" style="top:${i * F.ROW_HEIGHT}px;position:absolute;left:0;right:0;--row-color:${color};--share:${Math.min(100, share * 100).toFixed(1)}%" role="button" tabindex="0" aria-pressed="${selected}" aria-busy="${pending}" aria-label="Filter ${F.escapeHtml(F.displayExtension(group.extension))} files" title="${F.escapeHtml(F.displayExtension(group.extension))} — ${F.escapeHtml(desc)} (${F.formatNumber(group.count)} files)">
            <span>${F.escapeHtml(F.displayExtension(group.extension))}</span>
            <span><span class="color-swatch" style="background:${color}"></span></span>
            <span>${F.escapeHtml(desc)}</span>
            <span title="${F.formatNumber(group[metric])} bytes">${F.formatBytes(group[metric])}</span>
            <span>${F.formatPercent(share)}</span>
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
          : state.largestLoading === extension ? `Loading largest ${ctx.selectedExtensionLabel()} files…`
            : extension ? 'No matching files were found.' : 'No regular files were found.';
        container.innerHTML = `<div class="empty-list">${message}</div>`;
        updateSortMarks();
        return;
      }
      const files = sortedLargestFiles(rawFiles);
      if (!files.length) {
        container.innerHTML = `<div class="empty-list">No largest files match “${F.escapeHtml(state.treeQuery.trim())}”.</div>`;
        updateSortMarks();
        return;
      }
      container.innerHTML = files.map((file) => {
        const folder = file.path.slice(0, -file.name.length).replace(/[\\/]$/, '');
        const color = F.colorForExtension(file.extension);
        const selected = state.selectedLargestPath === file.path;
        return `<div class="largest-row${selected ? ' selected' : ''}" data-path="${F.escapeHtml(file.path)}" data-extension="${F.escapeHtml(file.extension)}" title="${F.escapeHtml(file.path)} — double-click to ${ctx.isRemote() ? 'copy path' : 'open'}, right-click for actions">
          <span class="largest-name">${F.escapeHtml(file.name)}</span>
          <span class="largest-folder">${F.escapeHtml(folder)}</span>
          <span class="num-col" title="${F.formatNumber(file.physical)} bytes">${F.formatBytes(file.physical)}</span>
          <span class="num-col" title="${F.formatNumber(file.logical)} bytes">${F.formatBytes(file.logical)}</span>
          <span><span class="ext-pill"><i class="ext-dot" style="background:${color}"></i>${F.escapeHtml(F.displayExtension(file.extension))}</span></span>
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
      const metric = ctx.metric();
      if (state.pendingExtension) {
        const label = ctx.selectedExtensionLabel();
        const color = F.colorForExtension(state.pendingExtension);
        const message = state.scanning ? `${label} filter will be applied when the scan finishes` : `Applying ${label} filter…`;
        detail.innerHTML = `
          <div class="detail-badge"><span class="detail-dot" style="background:${color}"></span></div>
          <div class="detail-content"><strong>${F.escapeHtml(label)}</strong><span>${F.escapeHtml(message)}</span></div>
        `;
      } else if (state.highlightExtension) {
        const group = state.extensions.get(state.highlightExtension);
        if (group) {
          const color = F.colorForExtension(group.extension);
          const total = [...state.extensions.values()].reduce((sum, item) => sum + (item[metric] || 0), 0);
          const share = F.formatPercent(group[metric] / Math.max(1, total));
          detail.innerHTML = `
            <div class="detail-badge"><span class="detail-dot" style="background:${color}"></span></div>
            <div class="detail-content">
              <strong>${F.escapeHtml(F.displayExtension(group.extension))} · ${F.formatBytes(group[metric], true)} (${share})</strong>
              <span>${F.formatNumber(group.count)} files · ${F.escapeHtml(F.descriptionForExtension(group.extension))}</span>
            </div>
            <div class="detail-actions">
              <button type="button" class="detail-action-btn" data-detail-action="largest" title="View largest ${F.escapeHtml(F.displayExtension(group.extension))} files">${F.iconSvg('list-ordered')}</button>
            </div>
          `;
        }
      } else {
        const node = ctx.selectedNode();
        if (node) {
          detail.innerHTML = `
            <div class="detail-badge folder-badge">${F.iconSvg(node.id === state.rootId ? 'hard-drive' : 'folder')}</div>
            <div class="detail-content">
              <strong>${F.escapeHtml(node.name)} · ${F.formatBytes(ctx.nodeSize(node), true)}${node.complete ? '' : ' (partial)'}</strong>
              <span>${F.formatNumber(ctx.nodeFileCount(node))} files · ${F.formatNumber(ctx.nodeDirectoryCount(node))} folders${node.error ? ` · ${F.escapeHtml(node.error)}` : ''}</span>
            </div>
            <div class="detail-actions">
              ${ctx.isRemote() ? '' : `<button type="button" class="detail-action-btn" data-detail-action="reveal" title="Reveal in file manager">${F.iconSvg('folder-search')}</button>`}
              <button type="button" class="detail-action-btn" data-detail-action="copy" title="Copy path">${F.iconSvg('copy')}</button>
            </div>
          `;
        } else {
          detail.innerHTML = '<span class="muted">Select an extension to show only matching files.</span>';
        }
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
