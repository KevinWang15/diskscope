'use strict';

(() => {
  const F = window.DiskScopeFormat;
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

  function createRemoteController(ctx) {
    const { $, state } = ctx;

    function applyConnectionUi() {
      const remote = ctx.isRemote();
      const btn = $('#connect-button');
      const label = $('#connect-button-label');
      btn.classList.toggle('is-remote', remote);
      const icon = btn.querySelector('svg, i');
      if (icon) icon.remove();
      btn.insertAdjacentHTML('afterbegin', F.iconSvg(remote ? 'server' : 'plug'));
      label.textContent = remote ? (state.connection.hostname || state.connection.host || 'Remote') : 'Connect';
      btn.title = remote
        ? `Connected to ${state.connection.hostname || state.connection.host} (${F.formatHostPort(state.connection.host, state.connection.port)}) via TLS 1.3 mTLS`
        : 'Connect to a remote machine over TLS 1.3 mTLS (Ctrl+Shift+C)';

      $('.location-field').classList.toggle('is-remote', remote);
      $('#roots-button').innerHTML = `${F.iconSvg(remote ? 'server' : 'hard-drive')}${F.iconSvg('chevron-down', 'chevron-mini')}`;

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
        if (regenerate) {
          ctx.showToast('Generated a fresh ephemeral client keypair', 1800);
          if ($('#connect-bundle-input').value.trim()) inspectBundleInput();
        }
      } catch (error) {
        $('#client-key-value').textContent = 'Failed to generate key';
        ctx.showToast(error.message, 4000);
      }
    }

    async function openConnectModal() {
      ctx.closeAllPopovers();
      $('#connect-status-msg').textContent = '';
      $('#connect-status-msg').className = 'connect-status-msg';
      $('#connect-bundle-input').value = '';
      $('#bundle-preview').classList.add('hidden');
      state.remoteConnect.bundleValid = false;
      state.remoteConnect.connecting = false;
      $('#connect-submit-btn').disabled = true;
      $('#connect-modal').classList.remove('hidden');
      await refreshClientKey(false);
    }

    function closeConnectModal() {
      $('#connect-modal').classList.add('hidden');
    }

    async function inspectBundleInput() {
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
        const addr = `${F.formatHostPort(info.hosts[0], info.port)}${info.hosts.length > 1 ? ` (+${info.hosts.length - 1} more)` : ''}`;
        if (info.clientKeyMismatch) {
          const shortPin = (pin) => (pin && pin.length > 16 ? `${pin.slice(0, 16)}…` : (pin || 'unknown'));
          preview.className = 'bundle-preview invalid';
          preview.innerHTML = `
            ${F.iconSvg('shield-alert')}
            <div class="bundle-preview-copy">
              <strong>Client Key mismatch — ${F.escapeHtml(info.hostname)} (${F.escapeHtml(addr)})</strong>
              <span>This bundle expects ${F.escapeHtml(shortPin(info.expectedClientPin))}, but this window is using ${F.escapeHtml(shortPin(info.activeClientPin))}. Restart diskscope-agent with the Client Key currently shown in Step 2.</span>
            </div>
          `;
          state.remoteConnect.bundleValid = false;
          $('#connect-submit-btn').disabled = true;
        } else {
          preview.className = 'bundle-preview valid';
          preview.innerHTML = `
            ${F.iconSvg('shield-check')}
            <div class="bundle-preview-copy">
              <strong>${F.escapeHtml(info.hostname)} (${F.escapeHtml(info.platform)}) · ${F.escapeHtml(addr)}</strong>
              <span>Server SHA-256: ${F.escapeHtml(info.fingerprintHex.slice(0, 35))}…${info.rootJail ? ` · Root: ${F.escapeHtml(info.rootJail)}` : ''}</span>
            </div>
          `;
          state.remoteConnect.bundleValid = true;
          $('#connect-submit-btn').disabled = state.remoteConnect.connecting;
        }
      } else {
        preview.className = 'bundle-preview invalid';
        preview.innerHTML = `
          ${F.iconSvg('circle-alert')}
          <div class="bundle-preview-copy">
            <strong>Invalid connection bundle</strong>
            <span>${F.escapeHtml(res.error || 'Check that the full dsconn1:... string was pasted.')}</span>
          </div>
        `;
        state.remoteConnect.bundleValid = false;
        $('#connect-submit-btn').disabled = true;
      }
      preview.classList.remove('hidden');
    }

    async function submitConnect() {
      if (state.remoteConnect.connecting || !state.remoteConnect.bundleValid) return;
      const raw = $('#connect-bundle-input').value.trim();
      state.remoteConnect.connecting = true;
      $('#connect-submit-btn').disabled = true;
      $('#connect-status-msg').textContent = 'Establishing TLS 1.3 mTLS handshake…';
      $('#connect-status-msg').className = 'connect-status-msg';
      try {
        const { initialState, connection } = await window.diskScope.connectRemote(raw);
        closeConnectModal();
        ctx.showToast(`Connected to ${connection.hostname || connection.host} via ${connection.protocol}`, 2800);
        await ctx.applyBackendSession(initialState, connection);
      } catch (error) {
        const message = F.stripIpcError(error);
        $('#connect-status-msg').textContent = message;
        $('#connect-status-msg').className = 'connect-status-msg error';
      } finally {
        state.remoteConnect.connecting = false;
        $('#connect-submit-btn').disabled = !state.remoteConnect.bundleValid;
      }
    }

    async function disconnect() {
      ctx.closeAllPopovers();
      try {
        const { initialState, connection } = await window.diskScope.disconnectRemote();
        ctx.showToast('Disconnected — switched back to Local machine', 2200);
        await ctx.applyBackendSession(initialState, connection);
      } catch (error) {
        ctx.showToast(error.message, 4000);
      }
    }

    function toggleConnectionPopover() {
      if (!ctx.isRemote()) {
        openConnectModal();
        return;
      }
      const popover = $('#connection-popover');
      const opening = popover.classList.contains('hidden');
      ctx.closeAllPopovers();
      if (!opening) return;
      const c = state.connection;
      popover.innerHTML = `
        <div class="conn-popover-heading">
          <span>Remote mTLS Connection</span>
          <span class="remote-status-badge">Connected</span>
        </div>
        <dl class="conn-meta-grid">
          <dt>Host</dt><dd title="${F.escapeHtml(c.hostname || '')}">${F.escapeHtml(c.hostname || '—')} (${F.escapeHtml(c.platform || '?')})</dd>
          <dt>Endpoint</dt><dd>${F.escapeHtml(F.formatHostPort(c.host || '', c.port || ''))}</dd>
          <dt>Transport</dt><dd>${F.escapeHtml(c.protocol || 'TLSv1.3')} · ${F.escapeHtml(c.cipher || 'mTLS')}</dd>
          <dt>Server FP</dt><dd title="${F.escapeHtml(c.serverFingerprintHex || '')}">${F.escapeHtml((c.serverFingerprintHex || '').slice(0, 29))}…</dd>
          <dt>Client Key</dt><dd title="${F.escapeHtml(c.clientPin || '')}">${F.escapeHtml(c.clientPin || '')}</dd>
          ${c.rootJail ? `<dt>Root Scope</dt><dd title="${F.escapeHtml(c.rootJail)}">${F.escapeHtml(c.rootJail)}</dd>` : ''}
        </dl>
        <div class="conn-popover-actions">
          <button type="button" class="secondary-button compact-btn" data-conn-action="switch">${F.iconSvg('plug')} Switch Host</button>
          <button type="button" class="secondary-button compact-btn danger-outline" data-conn-action="disconnect">${F.iconSvg('unplug')} Disconnect</button>
        </div>
      `;
      popover.classList.remove('hidden');
      $('#connect-button').setAttribute('aria-expanded', 'true');
      popover.querySelector('[data-conn-action="switch"]').addEventListener('click', () => openConnectModal());
      popover.querySelector('[data-conn-action="disconnect"]').addEventListener('click', () => disconnect());
    }

    function renderBrowseList() {
      const list = $('#remote-browse-list');
      const entries = state.remoteBrowse.entries;
      if (!entries.length) {
        list.innerHTML = '<div class="empty-list">No subdirectories in this folder. Click “Analyze Folder” to scan it.</div>';
        return;
      }
      list.innerHTML = entries.map((entry) => {
        const selected = state.remoteBrowse.selectedPath === entry.path;
        return `<button type="button" class="browse-item${selected ? ' selected' : ''}" data-browse-path="${F.escapeHtml(entry.path)}" role="option" aria-selected="${selected}" title="${F.escapeHtml(entry.path)}">${F.iconSvg('folder')}<span>${F.escapeHtml(entry.name)}</span></button>`;
      }).join('');
    }

    async function loadBrowseDirectory(target) {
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
        renderBrowseList();
      } catch (error) {
        const message = F.stripIpcError(error);
        $('#remote-browse-error').textContent = message;
        $('#remote-browse-list').innerHTML = `<div class="empty-list">${F.escapeHtml(message)}</div>`;
      }
    }

    function openBrowseModal(startDir) {
      ctx.closeAllPopovers();
      $('#remote-browse-host').textContent = `${state.connection.hostname || state.connection.host} (${F.formatHostPort(state.connection.host, state.connection.port)})`;
      $('#remote-browse-roots').innerHTML = state.roots.map((root) => (
        `<button type="button" class="browse-root-pill" data-browse-root="${F.escapeHtml(root.path)}">${F.iconSvg(root.path === state.home ? 'home' : 'hard-drive')}<span>${F.escapeHtml(root.name)}</span></button>`
      )).join('');
      $('#remote-browse-modal').classList.remove('hidden');
      loadBrowseDirectory(startDir || state.directory || state.home);
    }

    function closeBrowseModal() {
      $('#remote-browse-modal').classList.add('hidden');
    }

    function bindEvents() {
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
      $('#copy-download-btn').addEventListener('click', () => ctx.copyPath($('#agent-download-cmd').textContent, 'Download command'));
      $('#copy-key-btn').addEventListener('click', () => ctx.copyPath(state.remoteConnect.clientPin, 'Client Key'));
      $('#copy-run-btn').addEventListener('click', () => ctx.copyPath($('#agent-run-cmd').textContent, 'Run command'));
      $('#connect-bundle-input').addEventListener('input', inspectBundleInput);
      $('#connect-bundle-input').addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          submitConnect();
        }
        event.stopPropagation();
      });
      $('#connect-submit-btn').addEventListener('click', submitConnect);

      $('#remote-browse-close').addEventListener('click', closeBrowseModal);
      $('#remote-browse-cancel').addEventListener('click', closeBrowseModal);
      $('#remote-browse-modal').addEventListener('click', (event) => {
        if (event.target === $('#remote-browse-modal')) closeBrowseModal();
      });
      $('#remote-browse-roots').addEventListener('click', (event) => {
        const btn = event.target.closest('[data-browse-root]');
        if (btn) loadBrowseDirectory(btn.dataset.browseRoot);
      });
      $('#remote-browse-up').addEventListener('click', () => {
        if (state.remoteBrowse.parentDir) loadBrowseDirectory(state.remoteBrowse.parentDir);
      });
      $('#remote-browse-go').addEventListener('click', () => {
        const target = $('#remote-browse-path').value.trim();
        if (target) loadBrowseDirectory(target);
      });
      $('#remote-browse-path').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          const target = event.target.value.trim();
          if (target) loadBrowseDirectory(target);
        }
        event.stopPropagation();
      });
      $('#remote-browse-list').addEventListener('click', (event) => {
        const btn = event.target.closest('[data-browse-path]');
        if (!btn) return;
        state.remoteBrowse.selectedPath = btn.dataset.browsePath;
        renderBrowseList();
      });
      $('#remote-browse-list').addEventListener('dblclick', (event) => {
        const btn = event.target.closest('[data-browse-path]');
        if (btn) loadBrowseDirectory(btn.dataset.browsePath);
      });
      $('#remote-browse-select').addEventListener('click', () => {
        const target = state.remoteBrowse.selectedPath || state.remoteBrowse.currentDir || $('#remote-browse-path').value.trim();
        if (!target) return;
        closeBrowseModal();
        ctx.startScan(target);
      });
    }

    return {
      applyConnectionUi,
      openConnectModal,
      closeConnectModal,
      openBrowseModal,
      closeBrowseModal,
      disconnect,
      bindEvents
    };
  }

  window.DiskScopeRemote = { createRemoteController };
})();
