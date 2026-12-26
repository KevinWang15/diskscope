# DiskScope mechanics

## Reconstructed behavior

DiskScope is an original, cross-platform implementation guided by the observed WinDirStat 2.9.3 interface. It links a hierarchical directory list, an extension aggregate list, and a weighted treemap. Selecting a directory updates the information shown across views; selecting an extension filters the directory hierarchy, treemap, and largest-files list to matching files and their ancestor directories. Filter selection paints pending feedback before one deferred aggregation pass, suppresses rapid duplicate requests, and queues selections made during an active scan until completion. Clicking directory groups zooms into the treemap, while the wheel and Escape zoom out. Shift+Enter or Ctrl/Cmd-click opens a treemap item through Treebox's `open` event.

The scanner does not follow symbolic links. Dot entries are not returned by Node filesystem enumeration, and inaccessible descendants are retained as partial directories rather than aborting the whole scan. Files without an extension use the `(no extension)` group. Dotfiles with no other dot are also treated as extensionless. Extension matching is case-insensitive on every platform for consistent aggregation.

## Size rules

- **Logical size** is the file length reported by `stat.size`, summed over regular files.
- **Physical size** uses `stat.blocks * 512` when the platform exposes allocated block counts. Windows Node builds normally omit this field, so logical size is the explicit fallback. The original Windows executable calls `GetCompressedFileSizeW` for compressed/allocated size; reproducing that native call exactly would require a platform-specific native helper and is not currently verified.
- The treemap and extension percentages use the selected size metric. Empty files do not consume area. Each directory has leaves for its directly contained files, grouped by extension, plus child directory groups. A `[files]` weight is not added separately. During extension filtering, non-matching leaves and directories without matching descendants are omitted, and directory sizes and counts are recalculated from matching files.
- Directory sizes and file counts include descendants. Directories and regular files are deduplicated by their exact string-form device and inode identities, so hard links and macOS firmlink aliases are counted once. Aliased directories are retained as zero-size rows with an explanatory tooltip. Descending into a directory whose device differs from the scan root is skipped as a mounted volume.
- The largest-files list retains the 100 largest logical-size entries using a bounded top-N collection. The scanner also retains a separate top 100 for each extension and answers on-demand renderer queries after completion without transferring every extension's ranking eagerly.

## Treemap painting

Resting Treebox blocks use 82%-opaque gradient fills, allowing a subtle view of the underlying hierarchy. Directory tiles display proportional file-type breakdown `parts` colored to match the Extensions legend (configurable in Treemap Display settings) and enable Treebox 0.6.0's `previewSingleChild: false` by default so single-child folder chains peek straight through to their first subdividing layer without stacking duplicate labels. Extension filtering rebuilds the hierarchy with only matching files and their ancestor directories, so the visible treemap itself changes rather than relying on obscured leaf highlights. Treebox's existing hover opacity and filter provide the pointer focus cue alongside a floating hover tooltip. Labels retain their original opacity because the transparency is applied only to the fill colors.

## Performance and implementation choices

These are implementation decisions, not facts claimed about the original:

- Filesystem access is behind the `FileSystem` interface in `src/core/filesystem.js` (re-exported at `filesystem.js`). Both local standalone mode and remote client-server mode execute through the unified `ScanService` (`src/core/scan-service.js`) and `createScanSession` (`src/core/scanner-engine.js`). Local desktop scans run inside a worker thread (`src/core/scanner-worker.js`), while the standalone remote agent (`src/agent/cli.js`) serves the same `ScanService` over pinned TLS 1.3 mTLS (`src/remote/`).
- In client-server mode, neither private key ever leaves its host: the desktop UI shares only a 48-character SHA-256 Client Key (`dsk1_...`), and the remote agent returns a base64url connection bundle (`dsconn1:...`) containing only reachable host(s), port, hostname, and server certificate. Electron's main process owns all mTLS sockets and private keys so the renderer keeps `connect-src 'none'`.
- Results are compact directory summaries, not one renderer object per file. Per-directory extension groups preserve treemap area without transferring an entire flat file list. Renderer updates are batched on a 60 ms worker interval and treemap reconstruction is separately throttled.
- Cancelling marks a scan inactive and stops scheduling new work. Starting another scan cancels and terminates the previous worker. Stale job messages are ignored by job ID.
- The treemap is limited to six displayed levels, following the observed default. All directory data remains available in the upper tree even when deeper hierarchy is not drawn.
- The initial scan targets the application directory in development and the executable directory in packaged builds. Users can select any accessible directory. These choices keep startup useful and bounded by the selected location rather than implicitly scanning every disk.

## Observed WinDirStat settings

The following values were read from the original executable as configuration defaults. They guide compatible behavior; this project does not claim to use the original's treemap layout algorithm.

| Setting | Default | Range / note | Source function |
| --- | ---: | --- | --- |
| TreeMapShowExtensions | false | Boolean | 0x140007300 |
| TreeMapShowFolderFrames | false | Boolean | 0x140007240 |
| TreeMapUseLogicalSize | false | Physical size is the original default | 0x140002920 |
| TreeMapMaxDepth | 6 | 1–64 | 0x140009100 |
| TreeMapScaleFactor | 91 | Maximum 100 | 0x140007bb0 |
| TreeMapHeightFactor | 38 | Maximum 200 | 0x140007c70 |
| TreeMapLightSourceX | -100 | Stored secondary default also observed as -200 | 0x140007a30 |
| TreeMapLightSourceY | -100 | Stored secondary default also observed as -200 | 0x140007970 |
| TreeMapAmbientLightPercent | 13 | Maximum 100 | 0x140007af0 |
| TreeMapSaturation | 100 | Maximum 100 | 0x140007df0 |
| TreeMapBrightness | 88 | Maximum 100 | 0x140007eb0 |
| TreeMapGridColor | 0 | Two zero defaults observed | 0x140007f70 |
| TreeMapFolderFramesDrawThreshold | 5 | 3–128 | 0x140008020 |
| TreeMapStyle | 0 | Another stored value of 3 observed; meaning unverified | 0x1400081a0 |
| TreeMapGrid | false | Boolean | 0x1400080e0 |
| TreeMapHighlightColor | 0xffffff | White | 0x140008310 |
| TreeMapContrastLabels | false | Boolean | 0x140007d30 |
| SizeProportionIndent | 16 | Maximum 1000 | 0x140001c10 |

Resource evidence names Rows, Squarified, Hilbert, and Moore layouts. The exact layout implementation was not recovered. DiskScope therefore uses Treebox's own weighted layout, and records four-digit (rows-like), Hilbert, and Moore modes as unavailable rather than presenting buttons that silently do nothing.

## Verified external behavior and remaining differences

The original uses `FindFirstFileExW` on Windows, skips `.` and `..`, queries drive capacity with `GetDiskFreeSpaceW`/`GetDiskFreeSpaceExW`, and handles network and reparse-point paths. DiskScope instead relies on the portable adapter above and currently has no native compressed-size, owner, alternate-data-stream, or NTFS change-journal integration.

The interface uses neutral original styling and Lucide icons, not WinDirStat's icon resources. Sorting and resizing are supported for the principal columns, but arbitrary saved column layouts, localized resources, cleanup recipes, reports by email, and every original options dialog are outside the current implemented interface.

Treebox 0.6.0 is installed from `@kevinwang15/treebox` under the MIT license and ships locally with the application. Its public constructor accepts weighted hierarchical data, item `parts`, a DOM element, style options (including `previewSingleChild`, `cornerRadius`, `gap`, and live updates via `setStyle`), and an event handler; zoom, undo, resize, repaint, pixel-ratio, and destruction methods support the linked treemap display.
