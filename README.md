# DiskScope

DiskScope is a fast, cross-platform Electron desktop disk space analyzer for Windows, macOS, and Linux. It links a sortable directory tree, a largest-files view, extension aggregates with a composition bar, and an interactive `@kevinwang15/treebox` treemap — in both **standalone local mode** and **TLS 1.3 mTLS client-server mode**.

| | |
|---|---|
| **Interactive treemap & linked tree**: hover for extension chips, click tiles to zoom in sync with breadcrumbs & tree<br>![Interactive treemap](docs/demo/treemap-explore.gif) | **Extension breakdown & cross-filtering**: filter treemap, tree, and Largest Files by any extension in one click<br>![Extension filtering](docs/demo/extension-filter.gif) |
| **Explorer-style tree, columns & live search**: folders before files, right-click header column chooser & `Ctrl+F` filter<br>![Tree, columns and search](docs/demo/tree-columns-search.gif) | **Multi-select & Deletion Staging Queue**: stage caches & archives across folders, review reclaimable size, delete in one batch<br>![Deletion staging queue](docs/demo/staging-cleanup.gif) |
| **Remote scanning over TLS 1.3 mTLS**: ephemeral client key stays local, paste agent bundle for mutual cert pinning<br>![Remote mTLS scanning](docs/demo/remote-mtls.gif) | **Parallel scanner & subtree refresh**: adaptive multi-worker traversal and economical per-folder `Refresh folder`<br>![Parallel scan and subtree refresh](docs/demo/fast-scan-stability.gif) |

These are recorded from the real app by `demo/record.sh` (see [Demo recordings](#demo-recordings)).

## Commands

- `npm install` — install Electron, Treebox, Lucide, and build tools
- `npm start` — launch the desktop application
- `npm run start:agent` — launch the headless remote scanning agent (`diskscope-agent`)
- `npm test` — run core scanner and TLS 1.3 mTLS test suites
- `npm run test:ui` — run end-to-end Electron UI smoke tests (local + live remote mTLS) via Chromium DevTools
- `npm run build` / `npm run dist` — build unpacked or distributable desktop packages (`dist:win`, `dist:mac`, `dist:linux`)
- `npm run build:agent` — bundle and build a standalone Node SEA `diskscope-agent` binary under `dist/agent/`
- `electron . --screenshot shots/now.png` — run in non-focus-stealing mode, wait for the initial scan to finish and settle, save a PNG screenshot, and exit

## Usage

- **Open** (`Ctrl+O`) or use the quick-locations dropdown inside the path bar to scan a folder; **F5** rescans, **Ctrl+.** stops, **Ctrl+F** filters folders/files or largest files, and **?** opens the full shortcuts guide.
- **All Files** shows both folders and direct files (with directories always sorted before files). Navigate smoothly with **↑/↓** (rows), **→** (expand & enter first child), **←** (up one level without collapsing), and **Space** (toggle expand/collapse). Right-click any table header to toggle columns including **Modified**, **Created**, **Folders**, and **Files**. Click any folder's amber warning icon to retry access or jump to macOS Privacy & Security settings.
- **Multi-select, staging & cleanup:** Use `Ctrl/Cmd+Click`, `Shift+Click`, `Shift+↑/↓`, or `Ctrl/Cmd+A` to select multiple folders or files. Press **Ctrl/Cmd+D** (or choose **Stage for deletion**) to collect items across folders, largest files, or treemap tiles into the **Deletion Staging Queue** (`Ctrl+Shift+D`) to review, locate, unstage, or delete all staged items in one batch — or press **Del** / **Delete permanently…** directly. All deletions confirm once and update views economically without a full rescan. Right-click any folder and choose **Refresh folder** to rescan just that subtree.
- **Customizable persistent layout:** Drag panel dividers to resize panes (double-click to reset), close the **Extensions** or **Treemap** pane via its top-right **×** button, and re-open either anytime in the **View** menu. Window size, pane visibility, split ratios, visible columns, sort orders, and metric preferences are saved automatically across restarts.
- Click treemap directory tiles to zoom in, drag to frame an area, scroll or press **Esc** to zoom out, **Ctrl/Cmd-click** or **Shift+Enter** to open, and right-click rows or tiles for contextual actions.
- Select any extension (in the list or stacked composition bar) to filter the directory tree, largest-files view, and treemap to matching files.

## Client-Server Mode (TLS 1.3 mTLS)

Click **Connect** (`Ctrl+Shift+C`) to inspect a remote machine without copying any private key across machines:

1. DiskScope generates an ephemeral ECDSA P-256 client keypair inside Electron's main process (the private key never leaves your desktop) and displays its public **Client Key** (`dsk1_...`) along with OS-specific download and run commands.
2. On the remote host, run `diskscope-agent --client <dsk1_...>` (or run `diskscope-agent` without `--client` to enter the key interactively; optional flags: `--bind <ip>`, `--port <port>`, `--advertise <host>`, `--root <dir>`, `--idle-timeout <min>`).
3. Paste the agent's printed `dsconn1:...` connection bundle (containing only public host/port/server-certificate info) into DiskScope to establish a mutually pinned TLS 1.3 connection.

## Architecture

Standalone local mode and remote client-server mode share one unified core:

- `src/core/filesystem.js` — `NodeFileSystem` adapter, path/jail validation, direct file & subdirectory listing, deletion, and extension/allocated-size helpers
- `src/core/parallel-scanner.js` — adaptive local-DFS work-stealing multi-worker scanner pool (dedicated OS threads with lazy ramp-up, idle reaping, exact hard-link & directory-alias deduplication, cross-device isolation, and exact global/per-extension top-100 file rankings)
- `src/core/scanner-engine.js` — pure async bounded-concurrency scanner fallback (supports custom filesystem adapters and restricted runtimes with identical streaming protocol)
- `src/core/scan-service.js` — unified `ScanService` contract powered by `ParallelScanRunner` identically across desktop standalone mode and the single-executable remote agent (with `DirectScanRunner` fallback)
- `src/remote/` — zero-dependency X.509 v3 cert generator (`x509.js`), bundle/pin codecs (`bundle.js`), NDJSON framing (`protocol.js`), pinned TLS 1.3 mTLS transport (`mtls.js`), `RemoteAgentServer` (`server.js`), and `RemoteScanClient` (`client.js`)
- `src/desktop/session-manager.js` & `main.js` — switches seamlessly between local `ScanService` and `RemoteScanClient` behind one Electron IPC interface while keeping the renderer strictly sandboxed (`connect-src 'none'`)
- `src/agent/` — headless CLI/TUI (`cli.js`) and Node SEA executable builder (`build-sea.js`)
- `renderer/` — zero-build desktop UI (`index.html`, `styles.css`, `format.js`, `treemap.js`, `views.js`, `remote.js`, `cleanup.js`, `app.js`)
- `demo/` — reproducible virtual-display demo GIF recorder (`record.sh`, `record.js`, `scenes.js`, `fixtures.js`, `compose.py`) writing to `docs/demo/`

### Demo recordings

`./demo/record.sh [scene ...]` re-records the GIFs in `docs/demo/` (all 6 scenes by default, about 3 minutes). It runs the real Electron app (plus a live local `RemoteAgentServer` for the mTLS scene) on a private `Xvfb` display against isolated generated fixtures under `demo/out/` — never touching your real files or DiskScope settings. Requires `Xvfb` (`xvfb-run`), `ffmpeg`, and Python 3 with `Pillow`.

## Credits

Built with Electron, `@kevinwang15/treebox` (MIT), and Lucide icons.
