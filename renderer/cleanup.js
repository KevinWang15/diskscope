'use strict';

(() => {
  const F = window.DiskScopeFormat;

  function createCleanupController(ctx) {
    const { $, state } = ctx;

    // Folder Access & Permission Retry Modal (macOS TCC & generic unreadable folders)
    function activeHostPlatform() {
      return (ctx.isRemote() ? state.connection?.platform : state.platform) || state.platform || '';
    }

    function detectMacPrivacyPane(targetPath) {
      const lower = String(targetPath || '').toLowerCase();
      if (lower.includes('.photoslibrary') || lower.includes('/pictures')) {
        return { pane: 'photos', label: 'Open Photos Privacy' };
      }
      if (/\/(desktop|documents|downloads)(\/|$)/.test(lower)) {
        return { pane: 'files', label: 'Open Files & Folders' };
      }
      return null;
    }

    function resetAccessModal() {
      state.accessModalNodeId = null;
      state.accessRetrying = false;
      $('#access-modal')?.classList.add('hidden');
    }

    function closeAccessModal() {
      if (state.accessRetrying) return;
      state.accessModalNodeId = null;
      $('#access-modal').classList.add('hidden');
      ctx.focusTree();
    }

    function openAccessModal(nodeId) {
      const node = state.nodes.get(nodeId);
      if (!node) return;
      ctx.closeAllPopovers();
      state.accessModalNodeId = nodeId;
      state.accessRetrying = false;

      const platform = activeHostPlatform();
      const isMac = platform === 'darwin';
      const remote = ctx.isRemote();
      const isPhotos = String(node.path || '').toLowerCase().includes('.photoslibrary');
      const isDirectPermissionError = Boolean(node.error) && !/^\d+\s+unreadable\s+entr/i.test(node.error);

      $('#access-modal-title').textContent = isDirectPermissionError
        ? `Cannot Read “${node.name}”`
        : `Partial Access Inside “${node.name}”`;
      $('#access-modal-subtitle').textContent = isMac
        ? 'macOS Privacy & Security controls access to protected folders and Apple libraries.'
        : 'Retry scanning after granting filesystem permissions or unlocking this folder.';
      $('#access-target-path').textContent = node.path;
      $('#access-error-detail').textContent = node.error || 'Some entries in this folder could not be read.';
      $('#access-status-msg').textContent = '';
      $('#access-status-msg').className = 'connect-status-msg';
      $('#access-retry-btn').disabled = state.scanning;
      $('#access-picker-btn').disabled = state.scanning;

      const guidanceEl = $('#access-guidance');
      const macActions = $('#access-mac-actions');
      const paneBtn = $('#access-open-pane-btn');

      if (isMac && !remote) {
        const extraPane = detectMacPrivacyPane(node.path);
        if (isPhotos) {
          guidanceEl.innerHTML =
            '<p>macOS protects <strong>Photos Library</strong> packages under <strong>Privacy &amp; Security → Full Disk Access</strong> and will not automatically re-prompt once blocked.</p>' +
            '<p>Enable <strong>DiskScope</strong> under <strong>Full Disk Access</strong> (macOS may ask to restart DiskScope), or try selecting the package via <strong>Choose Folder &amp; Retry</strong>.</p>';
        } else {
          guidanceEl.innerHTML =
            '<p>macOS restricts apps from reading protected folders (such as Photos Library, Mail, Messages, Desktop, or Documents) until approved in <strong>System Settings → Privacy &amp; Security</strong>.</p>' +
            '<p>Grant <strong>Full Disk Access</strong> for DiskScope — or use <strong>Choose Folder &amp; Retry</strong> — then click <strong>Retry Access</strong> to rescan just this folder.</p>';
        }
        macActions.classList.remove('hidden');
        if (extraPane) {
          paneBtn.dataset.privacyPane = extraPane.pane;
          $('#access-open-pane-label').textContent = extraPane.label;
          paneBtn.classList.remove('hidden');
        } else {
          paneBtn.classList.add('hidden');
        }
      } else if (isMac && remote) {
        guidanceEl.innerHTML =
          '<p>This remote macOS host restricted access to this folder via macOS Privacy &amp; Security (TCC).</p>' +
          '<p>On the remote Mac, enable <strong>Full Disk Access</strong> for <strong>diskscope-agent</strong> (or the terminal running it), restart the agent if macOS requires it, then click <strong>Retry Access</strong>.</p>';
        macActions.classList.add('hidden');
      } else {
        guidanceEl.innerHTML =
          '<p>This folder returned a filesystem permission or read error during the scan.</p>' +
          '<p>After adjusting permissions (or closing whatever locked the folder), click <strong>Retry Access</strong> to rescan just this subtree without a full rescan.</p>';
        macActions.classList.add('hidden');
      }

      if (state.scanning) {
        $('#access-status-msg').textContent = 'Wait for the active scan to finish before retrying this folder.';
      }
      $('#access-modal').classList.remove('hidden');
    }

    async function retryAccessModal() {
      const nodeId = state.accessModalNodeId;
      if (nodeId === null || state.accessRetrying || state.scanning) return;
      const node = state.nodes.get(nodeId);
      if (!node) {
        closeAccessModal();
        return;
      }
      state.accessRetrying = true;
      $('#access-retry-btn').disabled = true;
      $('#access-picker-btn').disabled = true;
      $('#access-status-msg').textContent = `Retrying access to ${node.name}…`;
      $('#access-status-msg').className = 'connect-status-msg';

      try {
        const res = await ctx.refreshSubtree(nodeId, { silent: true });
        if (!res || res.missing) {
          state.accessRetrying = false;
          closeAccessModal();
          ctx.showToast(`“${node.name}” no longer exists on disk.`, 3000);
          return;
        }
        if (res.ok && !res.error) {
          state.accessRetrying = false;
          closeAccessModal();
          ctx.showToast(`Access granted — refreshed “${res.node.name}” (${F.formatBytes(ctx.nodeSize(res.node))}, ${F.formatNumber(res.node.fileCount)} files)`, 3400);
          return;
        }
        const errText = res.error || 'Access is still restricted.';
        $('#access-error-detail').textContent = errText;
        $('#access-status-msg').textContent = activeHostPlatform() === 'darwin'
          ? 'Still blocked by macOS. Enable Full Disk Access for DiskScope in System Settings (restarting DiskScope if macOS prompts) and retry.'
          : `Still unreadable: ${errText}`;
        $('#access-status-msg').className = 'connect-status-msg error';
      } finally {
        state.accessRetrying = false;
        $('#access-retry-btn').disabled = state.scanning;
        $('#access-picker-btn').disabled = state.scanning;
      }
    }

    async function requestFolderAccessAndRetry() {
      const nodeId = state.accessModalNodeId;
      const node = nodeId !== null ? state.nodes.get(nodeId) : null;
      if (!node || state.accessRetrying || state.scanning || ctx.isRemote()) return;
      try {
        const picked = await window.diskScope.requestFolderAccess(node.path);
        if (picked && !picked.canceled) {
          await retryAccessModal();
        }
      } catch (error) {
        $('#access-status-msg').textContent = F.stripIpcError(error);
        $('#access-status-msg').className = 'connect-status-msg error';
      }
    }

    async function openPrivacyPane(pane) {
      try {
        const res = await window.diskScope.openPrivacySettings(pane);
        if (res?.ok) {
          $('#access-status-msg').textContent = 'Opened System Settings → Privacy & Security. After granting access, click Retry Access (or restart DiskScope if macOS prompts).';
          $('#access-status-msg').className = 'connect-status-msg';
        } else {
          $('#access-status-msg').textContent = res?.reason || 'Could not open Privacy & Security settings.';
          $('#access-status-msg').className = 'connect-status-msg error';
        }
      } catch (error) {
        $('#access-status-msg').textContent = F.stripIpcError(error);
        $('#access-status-msg').className = 'connect-status-msg error';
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
        ctx.showToast('Wait for the scan to finish or stop it before deleting items.', 2800);
        return;
      }
      const targets = ctx.getRemovableTargets(rawItems);
      if (!targets.length) {
        ctx.showToast('The scan root cannot be deleted directly.', 2500);
        return;
      }
      ctx.closeAllPopovers();
      state.pendingDeleteItems = targets;

      const dirs = targets.filter((item) => item.kind === 'dir').length;
      const files = targets.length - dirs;
      const actualSize = (item) => (item.kind === 'dir' && Number.isFinite(item.fullSize) ? item.fullSize : (item.size || 0));
      const totalSize = targets.reduce((sum, item) => sum + actualSize(item), 0);

      $('#delete-modal-title').textContent = targets.length === 1
        ? `Permanently delete “${targets[0].name}”?`
        : `Permanently delete ${targets.length} items?`;
      $('#delete-modal-subtitle').textContent = ctx.isRemote()
        ? `Files are removed directly on remote host ${state.connection.hostname || state.connection.host} without using Trash or Recycle Bin.`
        : 'Files are removed directly from disk without using the Recycle Bin or Trash.';
      $('#delete-warning-banner').innerHTML = state.highlightExtension && dirs > 0
        ? `${F.iconSvg('triangle-alert')}<span>This permanently deletes the selected items and <strong>cannot be undone</strong>. Deleting a folder removes <strong>all</strong> files inside it, not only ${F.escapeHtml(ctx.selectedExtensionLabel())} files.</span>`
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

        const freed = deleted.length ? ctx.applyDeletedPaths(deleted, metaByPath) : 0;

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
          ctx.showToast(`Deleted ${deleted.length} item${deleted.length === 1 ? '' : 's'} (${F.formatBytes(freed)}) · ${failed.length} failed: ${failed[0].error}`, 5500);
        } else if (failed.length) {
          ctx.showToast(`Could not delete: ${failed[0].error}`, 5000);
        } else {
          ctx.showToast(`Deleted ${deleted.length} item${deleted.length === 1 ? '' : 's'} · Freed ${F.formatBytes(freed)}`, 3400);
        }

        for (const id of partialRefreshIds) {
          ctx.refreshSubtree(id, { silent: true });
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
      const activeMetric = ctx.metric();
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
      ctx.renderDirectoryRows({ anchorScroll: true, preserveOrder: true });
      ctx.renderLargest();
      ctx.updateSelectionDetail();
      if (!$('#staging-modal').classList.contains('hidden')) renderStagingModal();
    }

    function stageItems(rawItems) {
      const targets = ctx.getRemovableTargets(rawItems);
      if (!targets.length) {
        ctx.showToast('The scan root cannot be staged for deletion.', 2500);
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
        ctx.showToast(`Staged ${added} item${added === 1 ? '' : 's'} (${F.formatBytes(addedBytes)}) for deletion${note}`, 2600);
      } else if (alreadyCovered > 0) {
        ctx.showToast('Already staged for deletion', 1800);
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
      if (!silent) ctx.showToast(`Removed ${removed} item${removed === 1 ? '' : 's'} from staging`, 1800);
    }

    function clearStaging() {
      if (!state.staged.size || state.stagingDeleting) return;
      const count = state.staged.size;
      state.staged.clear();
      state.stagingConfirming = false;
      refreshStagingDependents();
      ctx.showToast(`Cleared ${count} staged item${count === 1 ? '' : 's'}`, 1800);
    }

    function toggleStageSelection(rawItems = ctx.getSelectedItems()) {
      if (!rawItems?.length) return;
      const removable = ctx.getRemovableTargets(rawItems);
      if (!removable.length) {
        ctx.showToast('The scan root cannot be staged for deletion.', 2500);
        return;
      }
      const directPaths = removable.filter((item) => getStagingStatus(item.path) === 'direct').map((item) => item.path);
      const unstaged = removable.filter((item) => !getStagingStatus(item.path));
      if (unstaged.length === 0 && directPaths.length > 0) {
        unstagePaths(directPaths);
      } else if (unstaged.length > 0) {
        stageItems(unstaged);
      } else {
        ctx.showToast('Already staged for deletion', 1800);
      }
    }

    function buildStageMenuItem(rawItems, singleLabelKind = null) {
      const removable = ctx.getRemovableTargets(rawItems);
      if (!removable.length) {
        return { label: singleLabelKind ? `Stage ${singleLabelKind} for deletion` : 'Stage for deletion', icon: 'archive-x', disabled: true };
      }
      const directPaths = removable.filter((item) => getStagingStatus(item.path) === 'direct').map((item) => item.path);
      const unstaged = removable.filter((item) => !getStagingStatus(item.path));

      if (removable.length === 1) {
        const status = getStagingStatus(removable[0].path);
        if (status === 'direct') {
          return { label: 'Remove from staging', icon: 'x', shortcut: 'Ctrl+D', action: () => unstagePaths([removable[0].path]) };
        }
        if (status === 'covered') {
          return { label: 'Covered by staged parent folder', icon: 'archive-x', disabled: true };
        }
        return { label: singleLabelKind ? `Stage ${singleLabelKind} for deletion` : 'Stage for deletion', icon: 'archive-x', shortcut: 'Ctrl+D', action: () => stageItems(removable) };
      }

      if (unstaged.length === 0 && directPaths.length > 0) {
        return { label: `Remove ${directPaths.length} items from staging`, icon: 'x', shortcut: 'Ctrl+D', action: () => unstagePaths(directPaths) };
      }
      if (unstaged.length === 0) {
        return { label: 'All selected already covered in staging', icon: 'archive-x', disabled: true };
      }
      return {
        label: unstaged.length === removable.length
          ? `Stage ${unstaged.length} items for deletion`
          : `Stage ${unstaged.length} remaining for deletion`,
        icon: 'archive-x',
        shortcut: 'Ctrl+D',
        action: () => stageItems(unstaged)
      };
    }

    function locateStagedItem(targetPath) {
      closeStagingModal();
      ctx.switchTab('all');
      const dirId = state.nodePaths.get(targetPath);
      if (dirId !== undefined) {
        ctx.selectDirectory(dirId);
        return;
      }
      const parentId = state.nodePaths.get(F.parentPathOf(targetPath));
      if (parentId !== undefined) {
        state.expanded.add(parentId);
        ctx.ensureFilesLoaded(parentId);
        ctx.selectDirectory(parentId, { zoom: false });
        const fileKey = `file:${targetPath}`;
        const match = state.visibleRows.find((r) => r.key === fileKey);
        if (match) {
          ctx.selectDirectoryRowEntry(match, { zoom: false });
          ctx.revealSelectionInTree();
        }
      } else {
        ctx.showToast('Item is outside the currently scanned folder.', 2400);
      }
    }

    function renderStagingModal() {
      const { count, dirs, files, totalSize } = stagedTotals();
      const hostSuffix = ctx.isRemote() ? ` · Remote host: ${state.connection.hostname || state.connection.host}` : '';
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
            <span>Press <b>Ctrl+D</b> or right-click any folder, file, or treemap tile and choose <b>Stage for deletion</b> to collect items here before permanently removing them in one batch.</span>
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
        const hostNote = ctx.isRemote() ? ` on remote host <strong>${F.escapeHtml(state.connection.hostname || state.connection.host)}</strong>` : '';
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
      ctx.closeAllPopovers();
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
        ctx.showToast('Wait for the scan to finish or stop it before deleting staged items.', 2800);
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
        const freed = deleted.length ? ctx.applyDeletedPaths(deleted, metaByPath) : 0;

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
          ctx.showToast(`Deleted ${deleted.length} staged item${deleted.length === 1 ? '' : 's'} · Freed ${F.formatBytes(freed)}`, 3600);
        } else {
          $('#staging-status-msg').textContent = `${deleted.length} deleted, ${failed.length} failed`;
          $('#staging-status-msg').className = 'connect-status-msg error';
          renderStagingModal();
          ctx.showToast(deleted.length
            ? `Deleted ${deleted.length} staged item${deleted.length === 1 ? '' : 's'} (${F.formatBytes(freed)}) · ${failed.length} failed`
            : `Could not delete staged items: ${failed[0].error}`, 5200);
        }

        for (const id of partialRefreshIds) {
          ctx.refreshSubtree(id, { silent: true });
        }
      } catch (error) {
        state.stagingDeleting = false;
        $('#staging-status-msg').textContent = F.stripIpcError(error);
        $('#staging-status-msg').className = 'connect-status-msg error';
        renderStagingModal();
      }
    }

    function pruneRemovedPaths(isRemovedPath) {
      let changed = false;
      for (const stagedPath of [...state.staged.keys()]) {
        if (isRemovedPath(stagedPath)) {
          state.staged.delete(stagedPath);
          changed = true;
        }
      }
      if (changed) updateStagingButton();
      return changed;
    }

    function resetForSession() {
      state.staged.clear();
      state.stagingConfirming = false;
      updateStagingButton();
    }

    function onScanFinished() {
      updateStagingButton();
      if (!$('#staging-modal').classList.contains('hidden')) renderStagingModal();
      if (!$('#access-modal').classList.contains('hidden')) {
        $('#access-retry-btn').disabled = false;
        $('#access-picker-btn').disabled = false;
        if ($('#access-status-msg').textContent.includes('Wait for the active scan')) {
          $('#access-status-msg').textContent = '';
        }
      }
    }

    function onMetricChanged() {
      updateStagingButton();
      if (!$('#staging-modal').classList.contains('hidden')) renderStagingModal();
    }

    function handleEscape() {
      if (!$('#access-modal').classList.contains('hidden')) {
        closeAccessModal();
        return true;
      }
      if (!$('#staging-modal').classList.contains('hidden')) {
        if (state.stagingConfirming && !state.stagingDeleting) {
          state.stagingConfirming = false;
          renderStagingModal();
        } else {
          closeStagingModal();
        }
        return true;
      }
      if (!$('#delete-modal').classList.contains('hidden')) {
        closeDeleteModal();
        return true;
      }
      return false;
    }

    function bindEvents() {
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

      // Folder access retry modal
      $('#access-modal-close').addEventListener('click', closeAccessModal);
      $('#access-close-btn').addEventListener('click', closeAccessModal);
      $('#access-modal').addEventListener('click', (e) => { if (e.target === $('#access-modal')) closeAccessModal(); });
      $('#access-retry-btn').addEventListener('click', retryAccessModal);
      $('#access-picker-btn').addEventListener('click', requestFolderAccessAndRetry);
      $('#access-open-fda-btn').addEventListener('click', () => openPrivacyPane('full-disk'));
      $('#access-open-pane-btn').addEventListener('click', (e) => {
        const pane = e.currentTarget.dataset.privacyPane || 'full-disk';
        openPrivacyPane(pane);
      });
    }

    return {
      openAccessModal,
      closeAccessModal,
      resetAccessModal,
      promptDeleteItems,
      closeDeleteModal,
      getStagingStatus,
      updateStagingButton,
      stageItems,
      unstagePaths,
      toggleStageSelection,
      buildStageMenuItem,
      openStagingModal,
      closeStagingModal,
      renderStagingModal,
      pruneRemovedPaths,
      resetForSession,
      onScanFinished,
      onMetricChanged,
      handleEscape,
      bindEvents
    };
  }

  window.DiskScopeCleanup = { createCleanupController };
})();
