'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ONE_KB = 1024;
const ONE_MB = 1024 * 1024;
const CHUNK = Buffer.alloc(ONE_MB, 0x41);
let hasFallocate = null;

function canUseFallocate() {
  if (hasFallocate !== null) return hasFallocate;
  try {
    execFileSync('which', ['fallocate'], { stdio: 'ignore' });
    hasFallocate = true;
  } catch {
    hasFallocate = false;
  }
  return hasFallocate;
}

/**
 * Creates a file with real allocated disk blocks so physical size matches logical size
 * accurately on ext4/APFS/NTFS while executing in milliseconds via fallocate on Linux.
 */
function createSizedFile(filePath, sizeBytes, ageDays = 3) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const bytes = Math.max(0, Math.round(sizeBytes));
  if (bytes >= 64 * ONE_KB && canUseFallocate()) {
    try {
      execFileSync('fallocate', ['-l', String(bytes), filePath], { stdio: 'ignore' });
    } catch {
      writeFileBytes(filePath, bytes);
    }
  } else {
    writeFileBytes(filePath, bytes);
  }
  const mtime = new Date(Date.now() - ageDays * 86400 * 1000);
  try { fs.utimesSync(filePath, mtime, mtime); } catch {}
}

function writeFileBytes(filePath, bytes) {
  const fd = fs.openSync(filePath, 'w');
  try {
    let remaining = bytes;
    while (remaining > 0) {
      const toWrite = Math.min(remaining, CHUNK.length);
      fs.writeSync(fd, CHUNK, 0, toWrite);
      remaining -= toWrite;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function populateTree(rootDir, entries) {
  fs.rmSync(rootDir, { recursive: true, force: true });
  fs.mkdirSync(rootDir, { recursive: true });
  for (const [relPath, sizeBytes, ageDays] of entries) {
    createSizedFile(path.join(rootDir, relPath), sizeBytes, ageDays);
  }
}

/**
 * Curated workstation tree (~285 MB allocated) with realistic folders, file types,
 * and timestamps so the treemap, extension composition bar, and file tree shine.
 */
function buildWorkstationFixture(rootDir) {
  populateTree(rootDir, [
    // Media & video production (.mp4, .mov, .png, .wav)
    ['media/raw-footage/keynote-4k-camA.mp4', 44 * ONE_MB, 2],
    ['media/raw-footage/product-launch-broll.mp4', 32 * ONE_MB, 4],
    ['media/raw-footage/interview-studio.mov', 21 * ONE_MB, 6],
    ['media/exports/launch-trailer-final.mp4', 18 * ONE_MB, 1],
    ['media/exports/hero-thumbnails.png', 4.6 * ONE_MB, 1],
    ['media/audio/narration-master.wav', 9.2 * ONE_MB, 3],

    // Local AI models & datasets (.gguf, .parquet, .safetensors, .bin)
    ['models/llm/qwen2.5-coder-7b-q4.gguf', 48 * ONE_MB, 5],
    ['models/llm/whisper-large-v3.gguf', 26 * ONE_MB, 12],
    ['models/checkpoints/finetune-epoch3.bin', 14.5 * ONE_MB, 9],
    ['models/datasets/eval-benchmarks.parquet', 11.4 * ONE_MB, 8],
    ['models/datasets/embeddings-v2.parquet', 7.8 * ONE_MB, 14],

    // Software projects (.ts, .js, .rs, .wasm, .json, .md)
    ['projects/web-app/dist/bundle.js', 5.4 * ONE_MB, 0.5],
    ['projects/web-app/dist/vendor.js', 8.2 * ONE_MB, 0.5],
    ['projects/web-app/assets/hero-banner.png', 3.4 * ONE_MB, 2],
    ['projects/web-app/src/dashboard.ts', 420 * ONE_KB, 0.2],
    ['projects/web-app/src/treemap-renderer.ts', 310 * ONE_KB, 0.4],
    ['projects/web-app/README.md', 48 * ONE_KB, 1],
    ['projects/web-app/package.json', 12 * ONE_KB, 1],
    ['projects/engine/target/release/indexer.wasm', 9.6 * ONE_MB, 3],
    ['projects/engine/src/scanner.rs', 290 * ONE_KB, 1],
    ['projects/engine/src/protocol.rs', 180 * ONE_KB, 2],
    ['projects/docs/architecture-spec.pdf', 3.8 * ONE_MB, 7],
    ['projects/docs/release-notes.md', 64 * ONE_KB, 1],

    // Backups & database archives (.tar, .gz, .zip, .sql)
    ['backups/2026-11/postgres-snapshot.sql', 13.2 * ONE_MB, 35],
    ['backups/2026-11/assets-archive.tar', 16.8 * ONE_MB, 38],
    ['backups/2026-12/nightly-backup.tar', 11.5 * ONE_MB, 3],
    ['backups/2026-12/config-bundle.zip', 4.4 * ONE_MB, 2],
    ['backups/old-dump-2025.zip', 12.6 * ONE_MB, 95],

    // Stale caches & logs (great cleanup targets!)
    ['docker-cache/layers/node22-base.tar', 17.5 * ONE_MB, 22],
    ['docker-cache/layers/buildkit-cache.tar', 12.2 * ONE_MB, 19],
    ['docker-cache/buildx/worker-state.bin', 6.4 * ONE_MB, 18],
    ['logs/nginx-access-2026-11.log', 8.8 * ONE_MB, 28],
    ['logs/app-debug-trace.log', 6.2 * ONE_MB, 4],
    ['logs/worker-crash-dump.log', 4.1 * ONE_MB, 11],

    // Direct files at workspace root so All Files shows folders-before-files immediately
    ['quarterly-report.pdf', 3.2 * ONE_MB, 2],
    ['workspace-notes.md', 96 * ONE_KB, 0.3],
    ['metrics-export.json', 1.4 * ONE_MB, 1]
  ]);
  return rootDir;
}

/**
 * Curated remote server tree (~195 MB allocated) scanned over real TLS 1.3 mTLS.
 */
function buildProdServerFixture(rootDir) {
  populateTree(rootDir, [
    ['db-snapshots/prod-pg-20261226.sql', 42 * ONE_MB, 0.5],
    ['db-snapshots/prod-pg-20261219.sql', 38 * ONE_MB, 7],
    ['db-snapshots/analytics-rollup.parquet', 19 * ONE_MB, 2],
    ['containers/registry/api-v4.tar', 29 * ONE_MB, 3],
    ['containers/registry/worker-v4.tar', 22 * ONE_MB, 3],
    ['var-log/gateway/access.log', 14.5 * ONE_MB, 0.1],
    ['var-log/gateway/error.log', 4.2 * ONE_MB, 0.2],
    ['var-log/systemd/journal-archive.log', 9.8 * ONE_MB, 10],
    ['releases/v2.8.1/server-linux-x64.bin', 11.4 * ONE_MB, 4],
    ['releases/v2.8.1/static-assets.zip', 5.6 * ONE_MB, 4],
    ['releases/v2.7.9/server-linux-x64.bin', 10.8 * ONE_MB, 21],
    ['server-manifest.json', 120 * ONE_KB, 0.5]
  ]);
  return rootDir;
}

/**
 * Larger multi-package monorepo fixture (~220 dirs, ~1,600 files, ~88 MB) for
 * showcasing high-speed parallel scanning, live tree stability, and subtree refresh.
 */
function buildMonorepoFixture(rootDir) {
  fs.rmSync(rootDir, { recursive: true, force: true });
  fs.mkdirSync(rootDir, { recursive: true });
  const packages = [
    ['packages/core-engine', 'ts', 16, 48 * ONE_KB],
    ['packages/ui-kit', 'tsx', 18, 40 * ONE_KB],
    ['packages/treemap-gl', 'js', 14, 64 * ONE_KB],
    ['packages/agent-tls', 'js', 12, 36 * ONE_KB],
    ['packages/cli-tools', 'ts', 12, 32 * ONE_KB],
    ['services/api-gateway', 'go', 15, 52 * ONE_KB],
    ['services/media-worker', 'rs', 14, 72 * ONE_KB],
    ['services/billing-sync', 'py', 12, 44 * ONE_KB],
    ['assets/videos', 'mp4', 4, 8.5 * ONE_MB],
    ['assets/models', 'parquet', 4, 5.2 * ONE_MB],
    ['build-cache/bundles', 'tar', 5, 4.4 * ONE_MB],
    ['logs/ci-runs', 'log', 10, 820 * ONE_KB]
  ];
  for (const [pkg, ext, subdirCount, baseSize] of packages) {
    if (pkg.startsWith('assets/') || pkg.startsWith('build-cache/') || pkg.startsWith('logs/')) {
      for (let i = 1; i <= subdirCount; i += 1) {
        createSizedFile(path.join(rootDir, pkg, `artifact-${String(i).padStart(2, '0')}.${ext}`), baseSize, i);
      }
      continue;
    }
    for (let d = 1; d <= subdirCount; d += 1) {
      const sub = path.join(rootDir, pkg, `mod-${String(d).padStart(2, '0')}`);
      fs.mkdirSync(sub, { recursive: true });
      for (let f = 1; f <= 8; f += 1) {
        const size = f === 1 ? baseSize * 2 : baseSize;
        createSizedFile(path.join(sub, `unit-${f}.${ext}`), size, (d + f) % 30);
      }
    }
  }
  createSizedFile(path.join(rootDir, 'package.json'), 18 * ONE_KB, 1);
  createSizedFile(path.join(rootDir, 'README.md'), 28 * ONE_KB, 1);
  return rootDir;
}

module.exports = {
  buildWorkstationFixture,
  buildProdServerFixture,
  buildMonorepoFixture,
  createSizedFile
};
