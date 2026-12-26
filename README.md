# DiskScope

DiskScope is an English-language Electron desktop application for exploring disk usage on Windows, macOS, and Linux. It combines a sortable directory tree, a largest-files ranking, extension totals, and an interactive Treebox treemap. All processing is local; the renderer cannot access Node or the network.

## Run and verify

- `npm install` installs Electron, Treebox, Lucide, and the Windows screenshot helper.
- `npm start` launches the application.
- `npm run start:agent` launches the headless remote scanning agent (`diskscope-agent`).
- `npm test` runs real filesystem-worker and TLS 1.3 mTLS client-server tests, including size aggregation, cancellation, certificate pinning, and root-jail enforcement.
- `npm run test:ui` starts one development instance, verifies real scans and linked-view interactions through Chromium DevTools, and closes it. Set `DISKSCOPE_TEST_EXE` to a packaged executable to run the same check against a production build.
- `npm run build` creates an unpacked production application under `dist/` without starting a watcher.
- `npm run build:agent` bundles and builds a standalone Node SEA `diskscope-agent` binary under `dist/agent/` for GitHub Releases.
- `npm run dist` creates the current platform's distributable packages. The `dist:win`, `dist:mac`, and `dist:linux` scripts select a platform explicitly; macOS installers must be produced on macOS.
- `electron . --screenshot shots/now.png` starts normally in a non-focus-stealing window, draws 120 animation frames, saves a screenshot, and exits. On Windows the window is explicitly lowered behind other windows; this lowering is not applied on macOS or Linux.

Choose **Open** (or the quick-locations dropdown inside the path bar) to analyze a folder, **F5** to rescan, **Ctrl+.** to stop, **Ctrl+F** to filter folders or largest files, and **?** for the full keyboard and treemap controls reference. Drag the panel dividers to resize panes (double-click to reset). Click directory groups to zoom into the treemap, drag to zoom into a frame, use the wheel or Escape to zoom out, or use arrow keys and Enter on the focused canvas. Ctrl/Cmd-click and Shift+Enter open the active group, and right-clicking rows or treemap tiles opens contextual actions. Selecting an extension (from the list or composition bar) filters the directory tree, treemap, and largest-files view to matching files; clear the filter to restore all files. Pending filters show immediate busy feedback, and filters selected during a scan are queued until the scan finishes.

## Client-Server Mode (mTLS)

Click **Connect** (`Ctrl+Shift+C`) in DiskScope to analyze another machine over mutual TLS 1.3:

1. DiskScope generates an ephemeral ECDSA P-256 client keypair in the main process (the private key never leaves your desktop) and displays your public **Client Key** (`dsk1_...`) alongside copyable download and run commands for `diskscope-agent`.
2. On the remote machine, run `diskscope-agent --client <dsk1_...>` (or run `diskscope-agent` with no arguments to enter the Client Key interactively; optional flags include `--bind <ip>`, `--port <port>`, `--advertise <host>`, and `--root <dir>`).
3. Paste the agent's printed `dsconn1:...` connection bundle (containing only public host/port/server-certificate info — no private secrets) back into DiskScope to establish a pinned TLS 1.3 mTLS session.

## Design

Both standalone local mode and remote client-server mode share the same unified core: `src/core/filesystem.js`, `src/core/scanner-engine.js`, and `src/core/scan-service.js`. Desktop local mode runs scans via `WorkerScanRunner` (`src/core/scanner-worker.js`); the headless remote agent runs the same `ScanService` over `src/remote/server.js` via TLS 1.3 mTLS (`src/remote/mtls.js`, `src/remote/x509.js`, `src/remote/bundle.js`). `src/desktop/session-manager.js` switches seamlessly between local `ScanService` and `RemoteScanClient` behind one Electron IPC surface, keeping the renderer strictly sandboxed (`connect-src 'none'`).

DiskScope counts regular files, never follows symbolic links during traversal, and retains partial results when a descendant cannot be read. Logical sizes are byte lengths. Allocated sizes use block counts when supplied by the operating system and otherwise fall back to logical size. Native Windows compressed-size behavior, hard-link deduplication, ownership, and NTFS-specific accounting are documented limitations in `MECHANICS.md` and `mechanics.json`.

Treebox is loaded from the locally installed MIT-licensed package. Lucide supplies interface icons. No original WinDirStat artwork or executable resources are shipped.
