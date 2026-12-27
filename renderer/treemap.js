'use strict';

(() => {
  const F = window.DiskScopeFormat;

  function createTreemapController(ctx) {
    const { $, state } = ctx;
    let restoringZoom = false;
    const pendingZoomTokens = [];

    function consumePendingZoom(targetKey) {
      const idx = pendingZoomTokens.findIndex((t) => !t.consumed && t.key === targetKey);
      if (idx < 0) return false;
      pendingZoomTokens[idx].consumed = true;
      pendingZoomTokens.splice(idx, 1);
      return true;
    }

    function zoomToNode(id, { animate = true } = {}) {
      if (!state.treebox) return;
      const isRoot = id === state.rootId;
      const item = isRoot ? null : state.treeItems.get(id);
      if (!isRoot && !item?.children?.length) return;
      const token = { key: isRoot ? '__root__' : id, consumed: false };
      pendingZoomTokens.push(token);
      Promise.resolve(state.treebox.zoomTo(item, { animate }))
        .catch(() => {})
        .finally(() => {
          if (!token.consumed) {
            const idx = pendingZoomTokens.indexOf(token);
            if (idx >= 0) pendingZoomTokens.splice(idx, 1);
          }
        });
    }

    function paintItem({ ctx: canvasCtx, hovering, item, bounds }) {
      let base;
      if (item.kind === 'extension') {
        base = F.colorForExtension(item.extension);
      } else if (state.highlightExtension) {
        base = F.colorForExtension(state.highlightExtension);
      } else if (item.dominantExtension && item.dominantExtension !== F.EMPTY_EXTENSION) {
        base = F.colorForExtension(item.dominantExtension);
      } else {
        base = F.palette[F.hashText(`${item.nodeId}:${item.name || item.text}`) % F.palette.length];
      }
      const selected = item.kind === 'extension' && item.extension === state.highlightExtension;
      const alpha = selected || hovering ? 1 : F.RESTING_TILE_OPACITY;
      const dimmed = state.highlightExtension && item.kind === 'extension' && !selected;
      if (dimmed) return F.dimColor(base, alpha);
      return F.createTileGradient(canvasCtx, bounds, base, selected, alpha);
    }

    function paintPart({ ctx: canvasCtx, hovering, bounds, part }) {
      const base = part.extension ? F.colorForExtension(part.extension) : '#556577';
      const selected = Boolean(part.extension && part.extension === state.highlightExtension);
      const alpha = selected || hovering ? 1 : F.RESTING_TILE_OPACITY;
      return F.createTileGradient(canvasCtx, bounds, base, selected, alpha);
    }

    function computeSubtreeExtensions() {
      const metric = ctx.metric();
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
      if (state.highlightExtension || totalWeight <= 0) return null;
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
      if (!map || !map.size) return node.dominantExtension || F.EMPTY_EXTENSION;
      let bestExt = F.EMPTY_EXTENSION;
      let bestWeight = -1;
      for (const [ext, weight] of map) {
        if (weight > bestWeight) {
          bestWeight = weight;
          bestExt = ext;
        }
      }
      return bestExt;
    }

    function buildProtectedIds() {
      const ids = new Set();
      for (const seed of [state.activeTreeNodeId, state.selectedId]) {
        let cur = seed !== null && seed !== undefined ? state.nodes.get(seed) : null;
        while (cur && !ids.has(cur.id)) {
          ids.add(cur.id);
          cur = cur.parentId !== null ? state.nodes.get(cur.parentId) : null;
        }
      }
      return ids;
    }

    function buildDirectoryItem(node, level, protectedIds) {
      const metric = ctx.metric();
      const maxDepth = state.scanning ? 3 : 6;
      const maxChildren = state.scanning ? 60 : Infinity;
      const children = [];
      if (level < maxDepth) {
        const descendants = ctx.visibleChildren(node).sort((a, b) => ctx.nodeSize(b) - ctx.nodeSize(a));
        const limit = Math.min(descendants.length, maxChildren);
        const added = new Set();
        for (let i = 0; i < limit; i += 1) {
          added.add(descendants[i].id);
          const item = buildDirectoryItem(descendants[i], level + 1, protectedIds);
          if (item) children.push(item);
        }
        if (protectedIds && limit < descendants.length) {
          for (let i = limit; i < descendants.length; i += 1) {
            if (!protectedIds.has(descendants[i].id) || added.has(descendants[i].id)) continue;
            const item = buildDirectoryItem(descendants[i], level + 1, protectedIds);
            if (item) children.push(item);
          }
        }
        for (const group of node.extensions || []) {
          if (state.highlightExtension && group.extension !== state.highlightExtension) continue;
          const weight = group[metric] || 0;
          if (weight <= 0) continue;
          children.push({
            kind: 'extension',
            nodeId: node.id,
            extension: group.extension,
            text: `${F.displayExtension(group.extension)}\n${F.formatBytes(weight)}`,
            weight,
            count: group.count,
            color: paintItem
          });
        }
      }
      const ownSize = ctx.nodeSize(node);
      if (state.highlightTotals && node.id !== state.rootId && ctx.nodeFileCount(node) === 0) return null;
      if (!children.length && ownSize <= 0 && !node.complete) return null;
      const parts = buildPartsForNode(node.id, ownSize);
      const item = {
        kind: 'directory',
        nodeId: node.id,
        name: node.name,
        text: ownSize > 0 ? `${node.name}\n${F.formatBytes(ownSize)}` : node.name,
        children: children.length ? children : null,
        dominantExtension: dominantSubtreeExtension(node),
        color: paintItem
      };
      if (parts) item.parts = parts;
      if (!item.children) item.weight = ownSize;
      state.treeItems.set(node.id, item);
      return item;
    }

    function buildStyle() {
      return {
        gap: 2,
        cornerRadius: 4,
        fontFamily: '"Inter", "Segoe UI", "Liberation Sans", sans-serif',
        minFontSize: 8,
        maxFontSize: 13,
        fontWeight: 600,
        textColor: '#f5f8fc',
        textStroke: 'rgba(8, 12, 18, 0.84)',
        textAlign: 'start',
        textPadding: 6,
        hoverOpacity: 0.45,
        hoverFilter: 'brightness(114%) saturate(116%)',
        previewSingleChild: false
      };
    }

    function hideTooltip() {
      const tooltip = $('#treemap-tooltip');
      if (!tooltip) return;
      tooltip.classList.add('hidden');
      tooltip.setAttribute('aria-hidden', 'true');
    }

    function positionTooltip() {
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

    function renderTooltip(item) {
      const tooltip = $('#treemap-tooltip');
      if (!tooltip) return;
      if (!item || !state.pointerInTreemap || state.pointerDragging || state.screenshotMode) {
        hideTooltip();
        return;
      }
      const node = state.nodes.get(item.nodeId);
      const root = state.nodes.get(state.rootId);
      const rootSize = Math.max(1, ctx.nodeSize(root));
      if (item.kind === 'extension') {
        const color = F.colorForExtension(item.extension);
        const share = F.formatPercent(item.weight / rootSize);
        tooltip.innerHTML = `
          <div class="tt-head">
            <span class="tt-swatch" style="background:${color}"></span>
            <span class="tt-title">${F.escapeHtml(F.displayExtension(item.extension))} · ${F.escapeHtml(F.descriptionForExtension(item.extension))}</span>
          </div>
          <div class="tt-metrics">${F.formatBytes(item.weight)} <small>${share} of scan · ${F.formatNumber(item.count)} files</small></div>
          <div class="tt-path">${F.escapeHtml(node?.path || '')}</div>
          <div class="tt-hint">Click to filter ${F.escapeHtml(F.displayExtension(item.extension))} · Right-click for actions</div>
        `;
      } else if (node) {
        const size = ctx.nodeSize(node);
        const share = F.formatPercent(size / rootSize);
        const map = state.subtreeExtensions.get(node.id);
        const topExts = map ? [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3) : [];
        const chips = topExts.length
          ? `<div class="tt-chips">${topExts.map(([ext, weight]) => `<span class="tt-chip"><i style="background:${F.colorForExtension(ext)}"></i>${F.escapeHtml(F.displayExtension(ext))} ${F.formatPercent(weight / Math.max(1, size))}</span>`).join('')}</div>`
          : '';
        tooltip.innerHTML = `
          <div class="tt-head">
            <span class="tt-swatch" style="background:${F.colorForExtension(item.dominantExtension || F.EMPTY_EXTENSION)}"></span>
            <span class="tt-title">${F.escapeHtml(node.name)}</span>
          </div>
          <div class="tt-metrics">${F.formatBytes(size)} <small>${share} · ${F.formatNumber(ctx.nodeFileCount(node))} files</small></div>
          <div class="tt-path">${F.escapeHtml(node.path)}</div>
          ${chips}
          <div class="tt-hint">Click to zoom · Ctrl+Click to open · Right-click for actions</div>
        `;
      } else {
        hideTooltip();
        return;
      }
      tooltip.classList.remove('hidden');
      tooltip.setAttribute('aria-hidden', 'false');
      positionTooltip();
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
      const share = F.formatPercent(ctx.nodeSize(node) / Math.max(1, ctx.nodeSize(root)));
      badge.textContent = `${F.formatBytes(ctx.nodeSize(node))} · ${share}`;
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
      const html = [`<button class="breadcrumb-root" data-breadcrumb="${state.rootId}" title="Go to scan root: ${F.escapeHtml(state.directory)}" aria-label="Go to scan root: ${F.escapeHtml(state.directory)}">${F.iconSvg('hard-drive')}</button>`];
      for (let i = 1; i < nodes.length; i += 1) {
        const entry = nodes[i];
        const current = entry.id === nodeId;
        html.push(`<span class="breadcrumb-separator" aria-hidden="true">›</span><button class="breadcrumb-link" data-breadcrumb="${entry.id}" title="${F.escapeHtml(entry.path)}"${current ? ' aria-current="location" disabled' : ''}>${F.escapeHtml(entry.name)}</button>`);
      }
      breadcrumb.innerHTML = html.join('');
      updateScopeBadge(nodeId);
    }

    function handleEvent(type, payload) {
      if (type === 'hover') {
        state.hoverItem = payload || null;
        if (payload) {
          const node = state.nodes.get(payload.nodeId);
          if (payload.kind === 'extension') {
            $('#hover-detail').textContent = `${F.displayExtension(payload.extension)} · ${F.formatBytes(payload.weight)} · ${F.formatNumber(payload.count)} files in ${node?.name || ''}`;
          } else if (node) {
            $('#hover-detail').textContent = `${node.name} · ${F.formatBytes(ctx.nodeSize(node))} · ${F.formatNumber(ctx.nodeFileCount(node))} files`;
          }
        } else {
          $('#hover-detail').textContent = '';
        }
        renderTooltip(payload);
      } else if (type === 'zoom') {
        state.canZoomOut = Boolean(payload.canZoomOut);
        if (payload.node && payload.node.kind === 'directory') {
          const zoomedId = payload.node.nodeId;
          state.activeTreeNodeId = zoomedId;
          const fromTreeSelection = restoringZoom || consumePendingZoom(zoomedId);
          if (fromTreeSelection) renderBreadcrumb(zoomedId);
          else ctx.selectDirectory(zoomedId, { zoom: false, keepExtension: true, updateBreadcrumb: true, revealMode: 'center' });
        } else {
          const fromTreeSelection = restoringZoom || consumePendingZoom('__root__');
          if (!restoringZoom) {
            state.activeTreeNodeId = state.rootId;
            renderBreadcrumb(state.rootId);
            if (!fromTreeSelection) ctx.updateToolbarControls();
          }
        }
        ctx.updateToolbarControls();
      } else if (type === 'open' && payload) {
        const node = state.nodes.get(payload.nodeId);
        if (!node) return;
        if (ctx.isRemote()) ctx.copyPath(node.path, 'Remote path');
        else window.diskScope.open(node.path).then((err) => { if (err) ctx.showToast(err); }).catch((err) => ctx.showToast(err.message));
      }
    }

    function replayPointerHover() {
      if (!state.pointerInTreemap || state.pointerDragging || state.screenshotMode) {
        hideTooltip();
        return;
      }
      const canvas = $('#treemap canvas');
      if (!canvas) {
        hideTooltip();
        return;
      }
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        clientX: state.pointerClientPos.x,
        clientY: state.pointerClientPos.y,
        pointerType: 'mouse',
        bubbles: false
      }));
      if (!state.hoverItem) hideTooltip();
    }

    function buildTree() {
      state.treeBuildTimer = null;
      if (!state.panes?.treemap) {
        if (state.treebox) {
          state.treebox.destroy();
          state.treebox = null;
        }
        return;
      }
      if (!state.treeDirty || state.rootId === null) return;
      if (state.scanning && (state.pointerDragging || !$('#context-menu').classList.contains('hidden'))) {
        state.treeBuildTimer = setTimeout(buildTree, 450);
        return;
      }
      state.treeDirty = false;
      const root = state.nodes.get(state.rootId);
      if (!root) return;
      state.treeItems = new Map();
      if (!state.highlightExtension) state.highlightTotals = null;
      // Avoid allocating per-node extension Maps across 100k+ nodes every 1.4s during live scans;
      // tiles use node.dominantExtension while scanning, then get full multi-extension parts on completion.
      if (state.scanning) state.subtreeExtensions = new Map();
      else computeSubtreeExtensions();
      const protectedIds = state.scanning ? buildProtectedIds() : null;
      const rootItem = buildDirectoryItem(root, 0, protectedIds);
      const data = rootItem ? (rootItem.children || [rootItem]) : [];
      const oldZoom = state.activeTreeNodeId;
      if (state.treebox) {
        state.treebox.destroy();
        state.treebox = null;
      }
      $('#empty-state').classList.toggle('hidden', data.length > 0);
      if (!data.length || $('#treemap').clientWidth < 10 || $('#treemap').clientHeight < 10) {
        state.hoverItem = null;
        hideTooltip();
        return;
      }
      state.hoverItem = null;
      state.canZoomOut = false;
      pendingZoomTokens.length = 0;
      try {
        restoringZoom = true;
        state.treebox = new window.treebox({
          pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
          data,
          domElement: $('#treemap'),
          eventHandler: handleEvent,
          style: buildStyle()
        });
        const zoomItem = state.treeItems.get(oldZoom);
        if (zoomItem && zoomItem.children && oldZoom !== state.rootId) {
          Promise.resolve(state.treebox.zoomTo(zoomItem, { animate: false }))
            .catch(() => {})
            .finally(() => {
              restoringZoom = false;
            });
        } else {
          restoringZoom = false;
        }
        replayPointerHover();
        ctx.updateToolbarControls();
      } catch (error) {
        restoringZoom = false;
        console.error(error);
        hideTooltip();
        ctx.showToast(`The treemap could not be drawn: ${error.message}`);
      }
    }

    function scheduleBuild(immediate = false) {
      state.treeDirty = true;
      if (immediate) {
        clearTimeout(state.treeBuildTimer);
        state.treeBuildTimer = null;
        buildTree();
        return;
      }
      if (!state.treeBuildTimer) state.treeBuildTimer = setTimeout(buildTree, state.treebox ? 1400 : 180);
    }

    function bindEvents() {
      const treemapEl = $('#treemap');
      treemapEl.addEventListener('pointerenter', () => { state.pointerInTreemap = true; });
      treemapEl.addEventListener('pointermove', (event) => {
        const rect = treemapEl.getBoundingClientRect();
        state.pointerInTreemap = true;
        state.pointerPos = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        state.pointerClientPos = { x: event.clientX, y: event.clientY };
        if (state.hoverItem && !state.pointerDragging) {
          if ($('#treemap-tooltip').classList.contains('hidden')) renderTooltip(state.hoverItem);
          else positionTooltip();
        }
      });
      treemapEl.addEventListener('pointerdown', (event) => {
        if (event.button === 0) {
          state.pointerDragging = true;
          hideTooltip();
        }
      });
      window.addEventListener('pointerup', () => { state.pointerDragging = false; });
      treemapEl.addEventListener('pointerleave', () => {
        state.pointerInTreemap = false;
        hideTooltip();
      });
      treemapEl.addEventListener('click', (event) => {
        if ((event.ctrlKey || event.metaKey) || !state.hoverItem) return;
        const item = state.hoverItem;
        if (item.kind === 'extension') {
          state.selectedId = item.nodeId;
          ctx.selectExtension(item.extension, false);
        } else {
          ctx.selectDirectory(item.nodeId, { zoom: false, preserveOrder: true });
        }
      });
      treemapEl.addEventListener('contextmenu', (event) => {
        if (!state.hoverItem) return;
        event.preventDefault();
        const item = state.hoverItem;
        const node = state.nodes.get(item.nodeId);
        if (!node) return;
        const remote = ctx.isRemote();
        if (item.kind === 'extension') {
          const active = state.highlightExtension === item.extension;
          ctx.showContextMenu(event.clientX, event.clientY, [
            { heading: `${F.displayExtension(item.extension)} in ${node.name}` },
            { label: active ? 'Clear extension filter' : `Filter by ${F.displayExtension(item.extension)}`, icon: active ? 'eraser' : 'filter', action: () => ctx.selectExtension(item.extension, true) },
            { label: 'Zoom out', icon: 'zoom-out', disabled: !state.canZoomOut, action: () => state.treebox?.zoomOut() },
            { divider: true },
            { label: 'Reveal folder in file manager', icon: 'folder-search', disabled: remote, action: () => window.diskScope.reveal(node.path).catch((e) => ctx.showToast(e.message)) },
            { label: 'Open folder', icon: 'external-link', disabled: remote, action: () => window.diskScope.open(node.path).then((e) => { if (e) ctx.showToast(e); }) },
            { label: 'Copy folder path', icon: 'copy', action: () => ctx.copyPath(node.path) }
          ]);
        } else {
          const dirTarget = {
            kind: 'dir',
            id: node.id,
            name: node.name,
            path: node.path,
            size: ctx.nodeSize(node),
            fullSize: node[ctx.metric()] || 0,
            logical: node.logical,
            physical: node.physical,
            fileCount: node.fileCount || 0,
            isRoot: node.id === state.rootId
          };
          ctx.showContextMenu(event.clientX, event.clientY, [
            { heading: node.name },
            ...(node.error ? [{ label: 'Retry access…', icon: 'shield-alert', action: () => ctx.openAccessModal(node.id) }] : []),
            { label: 'Zoom in', icon: 'zoom-in', disabled: !(item.children && item.children.length), action: () => ctx.selectDirectory(node.id) },
            { label: 'Zoom out', icon: 'zoom-out', disabled: !state.canZoomOut, action: () => state.treebox?.zoomOut() },
            { label: 'Refresh folder', icon: 'refresh-cw', disabled: state.scanning, action: () => ctx.refreshSubtree(node.id) },
            { label: 'Scan folder as root', icon: 'scan-search', disabled: node.id === state.rootId, action: () => ctx.startScan(node.path) },
            { divider: true },
            { label: 'Reveal in file manager', icon: 'folder-search', disabled: remote, action: () => window.diskScope.reveal(node.path).catch((e) => ctx.showToast(e.message)) },
            { label: 'Open folder', icon: 'external-link', disabled: remote, action: () => window.diskScope.open(node.path).then((e) => { if (e) ctx.showToast(e); }) },
            { label: 'Copy full path', icon: 'copy', action: () => ctx.copyPath(node.path) },
            { divider: true },
            ctx.buildStageMenuItem([dirTarget], 'folder'),
            { label: 'Delete folder permanently…', icon: 'trash-2', danger: true, shortcut: 'Del', disabled: node.id === state.rootId || state.scanning, action: () => ctx.promptDeleteItems([dirTarget]) }
          ]);
        }
      });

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
    }

    return {
      scheduleBuild,
      buildTree,
      zoomToNode,
      renderBreadcrumb,
      updateScopeBadge,
      hideTooltip,
      bindEvents
    };
  }

  window.DiskScopeTreemap = { createTreemapController };
})();
