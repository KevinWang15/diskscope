# DiskScope

DiskScope is an English-language Electron desktop application for exploring disk usage on Windows, macOS, and Linux. It combines a sortable directory tree, a largest-files ranking, extension totals, and an interactive Treebox treemap. All processing is local; the renderer cannot access Node or the network.

## Run and verify

- `npm install` installs Electron, Treebox, Lucide, and the Windows screenshot helper.
- `npm start` launches the application.
- `npm test` runs real filesystem-worker tests, including size aggregation and cancellation.
- `npm run test:ui` starts one development instance, verifies real scans and linked-view interactions through Chromium DevTools, and closes it. Set `DISKSCOPE_TEST_EXE` to a packaged executable to run the same check against a production build.
- `npm run build` creates an unpacked production application under `dist/` without starting a watcher.
- `npm run dist` creates the current platform's distributable packages. The `dist:win`, `dist:mac`, and `dist:linux` scripts select a platform explicitly; macOS installers must be produced on macOS.
- `electron . --screenshot shots/now.png` starts normally in a non-focus-stealing window, draws 120 animation frames, saves a screenshot, and exits. On Windows the window is explicitly lowered behind other windows; this lowering is not applied on macOS or Linux.

Choose **Open** (or the quick-locations dropdown inside the path bar) to analyze a folder, **F5** to rescan, **Ctrl+.** to stop, **Ctrl+F** to filter folders or largest files, and **?** for the full keyboard and treemap controls reference. Drag the panel dividers to resize panes (double-click to reset). Click directory groups to zoom into the treemap, drag to zoom into a frame, use the wheel or Escape to zoom out, or use arrow keys and Enter on the focused canvas. Ctrl/Cmd-click and Shift+Enter open the active group, and right-clicking rows or treemap tiles opens contextual actions. Selecting an extension (from the list or composition bar) filters the directory tree, treemap, and largest-files view to matching files; clear the filter to restore all files. Pending filters show immediate busy feedback, and filters selected during a scan are queued until the scan finishes.

## Design

`filesystem.js` is the replaceable filesystem boundary. `scanner-worker.js` performs bounded-concurrency traversal off the UI thread and sends compact per-directory extension summaries in batches. The main process owns dialogs, opening/revealing files, scan lifetimes, and screenshot capture. The renderer holds no continuous direct filesystem access.

DiskScope counts regular files, never follows symbolic links during traversal, and retains partial results when a descendant cannot be read. Logical sizes are byte lengths. Allocated sizes use block counts when supplied by the operating system and otherwise fall back to logical size. Native Windows compressed-size behavior, hard-link deduplication, ownership, and NTFS-specific accounting are documented limitations in `MECHANICS.md` and `mechanics.json`.

Treebox is loaded from the locally installed MIT-licensed package. Lucide supplies interface icons. No original WinDirStat artwork or executable resources are shipped.
