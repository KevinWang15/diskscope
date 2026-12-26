'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { RemoteAgentServer } = require('../src/remote/server');
const {
  buildWorkstationFixture,
  buildProdServerFixture,
  buildMonorepoFixture,
  createSizedFile
} = require('./fixtures');

/**
 * Scene 1: Interactive treemap exploration, rich tooltips, zooming, and linked tree reveal.
 */
async function treemapExplore({ workDir, port, profileDir, delay, DemoApp, Recorder }) {
  const workspace = buildWorkstationFixture(path.join(workDir, 'workstation'));
  const app = new DemoApp({ initialDir: workspace, port, profileDir });
  await app.launch();
  try {
    const r = new Recorder(app, 'treemap-explore');
    await r.waitForReady();
    r.caption('Linked directory tree, extension breakdown & interactive treemap');
    await r.pause(1100);

    // Glide over major treemap regions to showcase rich floating tooltips & chips
    const tm = await r.rect('#treemap canvas');
    await r.goto([tm.x + tm.w * 0.22, tm.y + tm.h * 0.28], 340);
    await r.pause(700);
    await r.goto([tm.x + tm.w * 0.64, tm.y + tm.h * 0.34], 340);
    await r.pause(700);

    // Click a major tile to zoom in smoothly and watch breadcrumb + tree stay in sync
    r.caption('Click any directory tile to zoom in — tree & breadcrumb sync live');
    await r.click([tm.x + tm.w * 0.22, tm.y + tm.h * 0.28], { moveMs: 320, afterMs: 420 });
    await delay(250);
    await r.pause(850);

    // Hover a nested folder tile inside zoomed view, then zoom one level deeper
    await r.goto([tm.x + tm.w * 0.32, tm.y + tm.h * 0.45], 300);
    await r.pause(600);
    await r.click([tm.x + tm.w * 0.32, tm.y + tm.h * 0.45], { moveMs: 100, afterMs: 420 });
    await delay(250);
    await r.pause(850);

    // Click root icon in breadcrumb to zoom cleanly back to root
    r.caption('Use breadcrumbs or Esc to zoom back out');
    const rootCrumb = await r.rect('#breadcrumb .breadcrumb-root');
    await r.click([rootCrumb.cx, rootCrumb.cy], { moveMs: 320, afterMs: 420 });
    await delay(250);
    await r.pause(950);

    await r.save();
  } finally {
    await app.close();
  }
}

/**
 * Scene 2: Extension composition bar & cross-filtering across treemap, tree, and Largest Files.
 */
async function extensionFilter({ workDir, port, profileDir, delay, DemoApp, Recorder }) {
  const workspace = buildWorkstationFixture(path.join(workDir, 'workstation'));
  const app = new DemoApp({ initialDir: workspace, port, profileDir });
  await app.launch();
  try {
    const r = new Recorder(app, 'extension-filter');
    await r.waitForReady();
    r.caption('Click any extension to cross-filter treemap, tree & largest files');
    await r.pause(950);

    // Click .mp4 in the extension breakdown
    const mp4 = await r.extRowCenter('mp4');
    await r.click(mp4, { moveMs: 460, afterMs: 360 });
    await app.waitFor("document.querySelector('#all-files-label')?.textContent.includes('.mp4')");
    await delay(240);
    await r.pause(1100);

    // Switch to Largest .mp4 Files tab
    r.caption('Pinpoint the largest files of any type in one click');
    const largestTab = await r.rect('#largest-files-tab');
    await r.click([largestTab.cx, largestTab.cy], { moveMs: 440, afterMs: 320 });
    await app.waitFor("document.querySelectorAll('.largest-row').length > 0");
    await r.pause(1050);

    // Cross-filter to .tar archives
    const tar = await r.extRowCenter('tar');
    await r.click(tar, { moveMs: 440, afterMs: 360 });
    await app.waitFor("document.querySelector('#largest-files-label')?.textContent.includes('.tar')");
    await delay(240);
    await r.pause(1050);

    // Clear filter back to full overview
    r.caption('Clear filter to return to the full breakdown');
    const clearBtn = await r.rect('#clear-selection');
    await r.click([clearBtn.cx, clearBtn.cy], { moveMs: 400, afterMs: 320 });
    await delay(220);
    await r.pause(950);

    await r.save();
  } finally {
    await app.close();
  }
}

/**
 * Scene 3: Explorer-style All Files tree (folders before files), table column chooser, and live search.
 */
async function treeColumnsSearch({ workDir, port, profileDir, delay, DemoApp, Recorder }) {
  const workspace = buildWorkstationFixture(path.join(workDir, 'workstation'));
  const app = new DemoApp({ initialDir: workspace, port, profileDir });
  await app.launch();
  try {
    const r = new Recorder(app, 'tree-columns-search');
    await r.waitForReady();
    r.caption('All Files shows folders before direct files, just like Explorer & Finder');
    await r.pause(850);

    // Expand backups/ to show nested folders + direct archive file below
    const backupsToggle = await r.rowToggleByName('backups');
    await r.click(backupsToggle, { moveMs: 420, afterMs: 360 });
    await delay(200);
    await r.pause(850);

    // Right-click directory header to open column chooser & toggle Modified + Folders
    r.caption('Right-click any table header to toggle Modified, Created & counts');
    const header = await r.rect('#directory-header');
    await r.rightClick([header.x + header.w * 0.58, header.cy], { moveMs: 400, afterMs: 420 });
    await app.waitFor("!document.querySelector('#context-menu').classList.contains('hidden')");
    await r.pause(450);

    const modItem = await r.menuItemCenter('Modified');
    await r.click(modItem, { moveMs: 320, afterMs: 450 });
    await r.pause(750);

    // Live tree search with filter input (matches 2026-11, 2026-12, and old-dump-2025.zip!)
    r.caption('Filter folders and files in real time (Ctrl+F)');
    const filterInput = await r.rect('#tree-filter-input');
    await r.click([filterInput.cx, filterInput.cy], { moveMs: 380, afterMs: 180 });
    await r.typeText('202', 110);
    await delay(200);
    await r.pause(1200);

    // Clear filter
    const clearFilter = await r.rect('#tree-filter-clear');
    await r.click([clearFilter.cx, clearFilter.cy], { moveMs: 320, afterMs: 320 });
    await r.pause(850);

    await r.save();
  } finally {
    await app.close();
  }
}

/**
 * Scene 4: Multi-select + Deletion Staging Queue batch review and permanent cleanup.
 */
async function stagingCleanup({ workDir, port, profileDir, delay, DemoApp, Recorder }) {
  const workspace = buildWorkstationFixture(path.join(workDir, 'workstation-cleanup'));
  const app = new DemoApp({ initialDir: workspace, port, profileDir });
  await app.launch();
  try {
    const r = new Recorder(app, 'staging-cleanup');
    await r.waitForReady();
    r.caption('Multi-select stale caches & logs, then Stage for deletion');
    await r.pause(850);

    // Select docker-cache, Ctrl+Click logs, Ctrl+Click quarterly-report.pdf (or direct file)
    const dockerPt = await r.rowCenterByName('docker-cache', { dirOnly: true });
    await r.click(dockerPt, { moveMs: 420, afterMs: 260 });
    const logsPt = await r.rowCenterByName('logs', { dirOnly: true });
    await r.ctrlClick(logsPt, { moveMs: 360, afterMs: 280 });
    const reportPt = await r.rowCenterByName('quarterly-report.pdf', { fileOnly: true });
    await r.ctrlClick(reportPt, { moveMs: 360, afterMs: 360 });

    // Right-click selection -> Stage for deletion
    await r.rightClick(logsPt, { moveMs: 320, afterMs: 380 });
    await app.waitFor("!document.querySelector('#context-menu').classList.contains('hidden')");
    await r.pause(450);
    const stageBtn = await r.menuItemCenter('Stage');
    await r.click(stageBtn, { moveMs: 300, afterMs: 450 });
    await r.pause(850);

    // Open Deletion Staging Queue modal via toolbar pill
    r.caption('Review reclaimable space, unstage keepers, or delete all in one batch');
    const stagingPill = await r.rect('#staging-button');
    await r.click([stagingPill.cx, stagingPill.cy], { moveMs: 440, afterMs: 420 });
    await app.waitFor("!document.querySelector('#staging-modal').classList.contains('hidden')");
    await r.pause(950);

    // Unstage quarterly-report.pdf so we keep it!
    const unstagePt = await app.eval(`
      const items = [...document.querySelectorAll('.staging-item')];
      const keep = items.find((el) => el.textContent.includes('quarterly-report.pdf'));
      const btn = keep?.querySelector('[data-staging-remove]');
      if (!btn) return null;
      const b = btn.getBoundingClientRect();
      return [b.left + b.width / 2, b.top + b.height / 2];
    `);
    if (unstagePt) {
      await r.click(unstagePt, { moveMs: 360, afterMs: 420 });
      await r.pause(700);
    }

    // Trigger inline permanent delete confirmation and confirm once
    r.caption('Confirm once — views update economically without a full rescan');
    const deleteTrigger = await r.rect('#staging-delete-trigger-btn');
    await r.click([deleteTrigger.cx, deleteTrigger.cy], { moveMs: 380, afterMs: 420 });
    await app.waitFor("!document.querySelector('#staging-confirm-banner').classList.contains('hidden')");
    await r.pause(850);

    const confirmBtn = await r.rect('#staging-confirm-delete-btn');
    await r.click([confirmBtn.cx, confirmBtn.cy], { moveMs: 320, afterMs: 420 });
    await app.waitFor("document.querySelector('#staging-modal').classList.contains('hidden')");
    await delay(260);
    await r.pause(1150);

    await r.save();
  } finally {
    await app.close();
  }
}

/**
 * Scene 5: Client-Server remote scanning over real pinned TLS 1.3 mTLS.
 */
async function remoteMtls({ workDir, port, profileDir, delay, DemoApp, Recorder }) {
  const localWorkspace = buildWorkstationFixture(path.join(workDir, 'workstation'));
  const remoteWorkspace = buildProdServerFixture(path.join(workDir, 'prod-server'));
  const app = new DemoApp({ initialDir: localWorkspace, port, profileDir });
  await app.launch();
  let agent = null;
  try {
    const r = new Recorder(app, 'remote-mtls');
    await r.waitForReady();
    r.caption('Connect generates an ephemeral client keypair — private key stays local');
    await r.pause(700);

    // Click Connect button to open the mTLS Connect modal
    const connectBtn = await r.rect('#connect-button');
    await r.click([connectBtn.cx, connectBtn.cy], { moveMs: 420, afterMs: 420 });
    await app.waitFor("/^dsk1_[A-Za-z0-9_-]{43}$/.test(document.querySelector('#client-key-value')?.textContent || '')");
    const clientPin = await app.eval("return document.querySelector('#client-key-value').textContent;");
    await r.pause(900);

    // Briefly switch OS tab to showcase cross-platform agent one-liners
    const macTab = await r.rect('[data-os-tab="darwin-arm64"]');
    await r.click([macTab.cx, macTab.cy], { moveMs: 340, afterMs: 380 });
    const winTab = await r.rect('[data-os-tab="win32-x64"]');
    await r.click([winTab.cx, winTab.cy], { moveMs: 300, afterMs: 380 });
    const linuxTab = await r.rect('[data-os-tab="linux-x64"]');
    await r.click([linuxTab.cx, linuxTab.cy], { moveMs: 300, afterMs: 320 });

    // Start a real TLS 1.3 mTLS RemoteAgentServer pinned to the desktop's Client Key
    agent = new RemoteAgentServer({
      clientPin,
      bind: '127.0.0.1',
      port: 0,
      rootJail: remoteWorkspace
    });
    const info = await agent.start();

    // Paste the real dsconn1:... bundle into Step 3
    r.caption('Paste the agent bundle — DiskScope verifies the server fingerprint');
    const bundleBox = await r.rect('#connect-bundle-input');
    await r.click([bundleBox.cx, bundleBox.cy], { moveMs: 380, afterMs: 180 });
    await app.eval(`
      const el = document.querySelector('#connect-bundle-input');
      el.value = ${JSON.stringify(info.bundle)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
    `);
    await app.waitFor("document.querySelector('#bundle-preview.valid') && !document.querySelector('#connect-submit-btn').disabled");
    await r.pause(1050);

    // Connect via mTLS!
    r.caption('Unified UI scans the remote host live over pinned TLS 1.3 mTLS');
    const submitBtn = await r.rect('#connect-submit-btn');
    await r.click([submitBtn.cx, submitBtn.cy], { moveMs: 360, afterMs: 300 });
    await app.waitFor(
      "document.querySelector('#connect-button.is-remote') && document.querySelector('#status-text')?.textContent === 'Ready' && document.querySelector('#treemap canvas')"
    );
    await delay(280);
    await r.pause(1000);

    // Click connected host pill to display live TLS 1.3 mTLS details popover
    const remoteBtn = await r.rect('#connect-button');
    await r.click([remoteBtn.cx, remoteBtn.cy], { moveMs: 380, afterMs: 420 });
    await app.waitFor("!document.querySelector('#connection-popover').classList.contains('hidden')");
    await r.pause(1200);

    await r.save();
  } finally {
    if (agent) await agent.close();
    await app.close();
  }
}

/**
 * Scene 6: High-speed parallel scanning + economical subtree Refresh folder.
 */
async function fastScanStability({ workDir, port, profileDir, delay, DemoApp, Recorder }) {
  const monorepo = buildMonorepoFixture(path.join(workDir, 'monorepo'));
  const app = new DemoApp({ initialDir: monorepo, port, profileDir });
  await app.launch();
  try {
    const r = new Recorder(app, 'fast-scan-stability');
    await r.waitForReady();
    r.caption('Adaptive multi-worker scanner analyzes entire trees in milliseconds');
    await r.pause(800);

    // Trigger a fresh full rescan (F5 / Refresh button) and capture rapid completion
    const refreshBtn = await r.rect('#refresh-button');
    await r.click([refreshBtn.cx, refreshBtn.cy], { moveMs: 380, afterMs: 120 });
    // Capture a few rapid frames while parallel workers stream results
    for (let i = 0; i < 4; i += 1) {
      await r.frame(80);
    }
    await r.waitForReady();
    await r.pause(950);

    // Mutate logs/ci-runs on disk (adding a fresh 24 MB CI dump) then run right-click -> Refresh folder
    r.caption('Right-click any folder → Refresh folder rescans just that subtree');
    createSizedFile(path.join(monorepo, 'logs', 'ci-runs', 'nightly-trace-new.log'), 24 * 1024 * 1024, 0.05);

    const logsPt = await r.rowCenterByName('logs', { dirOnly: true });
    await r.rightClick(logsPt, { moveMs: 420, afterMs: 380 });
    await app.waitFor("!document.querySelector('#context-menu').classList.contains('hidden')");
    await r.pause(550);

    const refreshFolderBtn = await r.menuItemCenter('Refresh folder');
    await r.click(refreshFolderBtn, { moveMs: 300, afterMs: 360 });
    await delay(280);
    await r.pause(1000);

    // Click logs to show the newly refreshed subtree zoomed in the treemap
    const refreshedLogs = await r.rowCenterByName('logs', { dirOnly: true });
    await r.click(refreshedLogs, { moveMs: 320, afterMs: 420 });
    await delay(250);
    await r.pause(1000);

    await r.save();
  } finally {
    await app.close();
  }
}

module.exports = {
  ALL: {
    'treemap-explore': treemapExplore,
    'extension-filter': extensionFilter,
    'tree-columns-search': treeColumnsSearch,
    'staging-cleanup': stagingCleanup,
    'remote-mtls': remoteMtls,
    'fast-scan-stability': fastScanStability
  }
};
