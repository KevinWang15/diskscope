'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const { extensionOf, allocatedSize, NodeFileSystem } = require('../src/core/filesystem');
const { ScanService, DirectScanRunner, ParallelScanRunner } = require('../src/core/scan-service');
const { createScanSession } = require('../src/core/scanner-engine');
const { createParallelScanSession, ParallelScanPool } = require('../src/core/parallel-scanner');

const workerPath = path.join(__dirname, '..', 'src', 'core', 'scanner-worker.js');

function runScan(rootPath, options = {}) {
  return new Promise((resolve, reject) => {
    const jobId = 42;
    const nodes = new Map();
    const records = [];
    let largest = [];
    let worker;
    const timeout = setTimeout(() => {
      worker?.terminate();
      reject(new Error('The scanner test timed out'));
    }, 15000);
    worker = new Worker(workerPath, {
      workerData: {
        jobId, rootPath,
        directoryConcurrency: options.directoryConcurrency || 4,
        statConcurrency: options.statConcurrency || 16,
        largestLimit: 100
      }
    });
    worker.on('message', (message) => {
      if (message.type === 'batch') {
        records.push(...message.records);
        for (const record of message.records) {
          if (record.op === 'add') nodes.set(record.node.id, { ...record.node });
          else if (record.op === 'done') {
            const node = nodes.get(record.node.id);
            assert.ok(node, 'A done record must follow its add record');
            Object.assign(node, record.node);
          }
        }
      } else if (message.type === 'complete') {
        largest = message.largest;
        worker.postMessage({ type: 'largest', jobId, requestId: 1, extension: 'zip' });
      } else if (message.type === 'largest') {
        clearTimeout(timeout);
        resolve({ nodes, records, largest, extensionLargest: message.largest });
        worker.terminate();
      } else if (message.type === 'fatal') {
        clearTimeout(timeout);
        reject(new Error(message.error));
      }
    });
    worker.on('error', (error) => { clearTimeout(timeout); reject(error); });
  });
}

async function makeFixture() {
  const directory = await fs.promises.mkdtemp(path.join(__dirname, '.scan-fixture-'));
  await fs.promises.mkdir(path.join(directory, 'alpha', 'nested'), { recursive: true });
  await fs.promises.mkdir(path.join(directory, 'empty'));
  await fs.promises.writeFile(path.join(directory, 'README'), Buffer.alloc(20, 1));
  await fs.promises.writeFile(path.join(directory, 'report.TXT'), Buffer.alloc(80, 2));
  await fs.promises.writeFile(path.join(directory, 'archive.zip'), Buffer.alloc(160, 3));
  await fs.promises.link(path.join(directory, 'archive.zip'), path.join(directory, 'archive-hard-link.zip'));
  await fs.promises.writeFile(path.join(directory, 'alpha', 'data.json'), Buffer.alloc(40, 4));
  await fs.promises.writeFile(path.join(directory, 'alpha', 'nested', 'image.png'), Buffer.alloc(120, 5));
  return directory;
}

test('extension extraction is case-insensitive and handles extensionless names', () => {
  assert.equal(extensionOf('photo.JPEG'), 'jpeg');
  assert.equal(extensionOf('archive.tar.GZ'), 'gz');
  assert.equal(extensionOf('README'), '');
  assert.equal(extensionOf('.gitignore'), '');
  assert.equal(extensionOf('trailing.'), '');
});

test('physical size uses allocated blocks, permits sparse files, and falls back to logical bytes', () => {
  assert.equal(allocatedSize({ blocks: 4 }, 1000), 2048);
  assert.equal(allocatedSize({ blocks: 0 }, 1000), 0);
  assert.equal(allocatedSize({}, 1000), 1000);
});

test('the filesystem adapter discovers at least one readable root', async () => {
  const roots = await new NodeFileSystem().roots();
  assert.ok(Array.isArray(roots));
  assert.ok(roots.length >= 1);
  assert.ok(roots.every((root) => path.isAbsolute(root.path)));
});

test('a real scan aggregates files, descendants, and per-directory extensions', async (t) => {
  const fixture = await makeFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));
  const { nodes, largest, extensionLargest } = await runScan(fixture);
  const values = [...nodes.values()];
  const root = values.find((node) => node.parentId === null);
  const alpha = values.find((node) => node.name === 'alpha');
  const nested = values.find((node) => node.name === 'nested');
  const empty = values.find((node) => node.name === 'empty');

  assert.equal(values.length, 4);
  assert.equal(root.logical, 420);
  assert.equal(root.ownLogical, 260);
  assert.equal(root.fileCount, 5);
  assert.equal(root.ownFileCount, 3);
  assert.equal(root.directoryCount, 3);
  assert.equal(alpha.logical, 160);
  assert.equal(nested.logical, 120);
  assert.equal(empty.logical, 0);
  assert.ok(root.physical >= 0);
  assert.ok(values.every((node) => node.complete));
  assert.deepEqual(root.extensions.map((group) => group.extension).sort(), ['(no extension)', 'txt', 'zip']);
  assert.equal(root.extensions.find((group) => group.extension === 'txt').logical, 80);
  assert.equal(largest[0].logical, 160);
  assert.equal(largest.length, 5);
  assert.ok(root.lastModified > 0);
  assert.ok(typeof root.created === 'number' && root.created >= 0);
  assert.ok(largest[0].modified > 0);
  assert.equal(extensionLargest.length, 1);
  assert.equal(extensionLargest[0].logical, 160);
  assert.equal(extensionLargest[0].extension, 'zip');
});

test('NodeFileSystem.listFiles returns direct files with timestamps and deduplicates hard links', async (t) => {
  const fixture = await makeFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));
  const files = await new NodeFileSystem().listFiles(fixture);
  assert.equal(files.length, 3);
  const names = files.map((f) => f.name).sort();
  assert.ok(names.includes('README'));
  assert.ok(names.includes('report.TXT'));
  assert.ok(names.includes('archive.zip') || names.includes('archive-hard-link.zip'));
  assert.ok(files.every((f) => f.modified > 0 && typeof f.created === 'number'));
});

test('ScanService.deletePaths and scanSubtree update disk and active scan state cleanly', async (t) => {
  const fixture = await makeFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));

  const filesystem = new NodeFileSystem();
  const service = new ScanService({
    filesystem,
    runner: new DirectScanRunner(filesystem),
    rootJail: fixture
  });
  t.after(() => service.dispose());

  const completed = new Promise((resolve, reject) => {
    service.on('scan:state', (st) => {
      if (st.status === 'complete') resolve(st);
      else if (st.status === 'error') reject(new Error(st.error));
    });
  });
  const started = await service.startScan(fixture);
  await completed;

  // Delete one file and one folder (plus a nested path inside that folder to verify pruning)
  const reportPath = path.join(fixture, 'report.TXT');
  const emptyPath = path.join(fixture, 'empty');
  const nestedInAlpha = path.join(fixture, 'alpha', 'nested');
  const imageInNested = path.join(nestedInAlpha, 'image.png');
  const del = await service.deletePaths([reportPath, emptyPath, nestedInAlpha, imageInNested]);
  assert.equal(del.failed.length, 0);
  assert.equal(del.deleted.length, 3);
  assert.equal(fs.existsSync(reportPath), false);
  assert.equal(fs.existsSync(emptyPath), false);
  assert.equal(fs.existsSync(nestedInAlpha), false);

  // Active scan's largest-by-extension must already be pruned for deleted .png
  const pngLargest = await service.getLargest(started.jobId, 'png');
  assert.equal(pngLargest.length, 0);

  // Deleting the root jail itself or filesystem root is refused
  const blockedJail = await service.deletePaths([fixture]);
  assert.equal(blockedJail.deleted.length, 0);
  assert.equal(blockedJail.failed.length, 1);
  const blockedFsRoot = await service.deletePaths([path.parse(fixture).root]);
  assert.equal(blockedFsRoot.deleted.length, 0);
  assert.equal(blockedFsRoot.failed.length, 1);

  // Add a new file inside alpha and run scanSubtree (economical subtree refresh)
  const newFile = path.join(fixture, 'alpha', 'fresh.bin');
  await fs.promises.writeFile(newFile, Buffer.alloc(512, 9));
  const refreshed = await service.scanSubtree(path.join(fixture, 'alpha'));
  assert.equal(refreshed.missing, false);
  assert.equal(refreshed.nodes.length, 1);
  assert.equal(refreshed.nodes[0].logical, 552);
  assert.equal(refreshed.nodes[0].fileCount, 2);
  assert.equal(refreshed.largest[0].name, 'fresh.bin');

  const binLargest = await service.getLargest(started.jobId, 'bin');
  assert.equal(binLargest.length, 1);
  assert.equal(binLargest[0].name, 'fresh.bin');

  // Refreshing a deleted folder reports missing: true
  const missing = await service.scanSubtree(emptyPath);
  assert.equal(missing.missing, true);
});

test('a cancelled scan sends no completed aggregate and exits quietly', async (t) => {
  const fixture = await makeFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));
  const worker = new Worker(workerPath, {
    workerData: { jobId: 9, rootPath: fixture, directoryConcurrency: 1, statConcurrency: 1, largestLimit: 100 }
  });
  const result = new Promise((resolve, reject) => {
    let completed = false;
    worker.on('message', (message) => {
      if (message.type === 'complete') completed = true;
      if (message.type === 'cancelled') resolve(completed);
    });
    worker.on('error', reject);
    worker.on('exit', () => resolve(completed));
  });
  worker.postMessage({ type: 'cancel', jobId: 9 });
  assert.equal(await result, false);
  await worker.terminate();
});

async function makeParityFixture() {
  const directory = await fs.promises.mkdtemp(path.join(__dirname, '.parity-fixture-'));
  await fs.promises.mkdir(path.join(directory, 'alpha', 'nested', 'deep'), { recursive: true });
  await fs.promises.mkdir(path.join(directory, 'beta', 'sub1'), { recursive: true });
  await fs.promises.mkdir(path.join(directory, 'beta', 'sub2'), { recursive: true });
  await fs.promises.mkdir(path.join(directory, 'empty'));

  await fs.promises.writeFile(path.join(directory, 'README'), Buffer.alloc(24, 1));
  await fs.promises.writeFile(path.join(directory, '.gitignore'), Buffer.alloc(12, 2));
  await fs.promises.writeFile(path.join(directory, 'zero.log'), Buffer.alloc(0));
  await fs.promises.writeFile(path.join(directory, 'report.TXT'), Buffer.alloc(80, 3));
  await fs.promises.writeFile(path.join(directory, 'archive.tar.GZ'), Buffer.alloc(240, 4));
  // Hard link in same directory + hard link in a DIFFERENT directory
  await fs.promises.link(path.join(directory, 'archive.tar.GZ'), path.join(directory, 'archive-same-dir.gz'));
  await fs.promises.link(path.join(directory, 'archive.tar.GZ'), path.join(directory, 'beta', 'sub1', 'archive-cross-dir.gz'));
  // Files spread across subtrees
  await fs.promises.writeFile(path.join(directory, 'alpha', 'data.json'), Buffer.alloc(45, 5));
  await fs.promises.writeFile(path.join(directory, 'alpha', 'nested', 'image.PNG'), Buffer.alloc(150, 6));
  await fs.promises.writeFile(path.join(directory, 'alpha', 'nested', 'deep', 'video.mp4'), Buffer.alloc(512, 7));
  await fs.promises.writeFile(path.join(directory, 'beta', 'sub2', 'notes.txt'), Buffer.alloc(64, 8));
  // Symlinks (file symlink + recursive dir symlink) must be ignored without loops
  try {
    await fs.promises.symlink(path.join(directory, 'report.TXT'), path.join(directory, 'link-to-file.txt'));
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
  }
  try {
    await fs.promises.symlink(
      directory,
      path.join(directory, 'beta', 'loop-to-root'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
  }
  return directory;
}

function runServiceScan(service, rootPath) {
  return new Promise((resolve, reject) => {
    const nodesById = new Map();
    const addedIds = new Set();
    let lastProgress = null;
    const onBatch = (batch) => {
      lastProgress = batch.progress;
      for (const record of batch.records) {
        if (record.op === 'add') {
          if (record.node.parentId !== null) {
            assert.ok(addedIds.has(record.node.parentId), `Parent ${record.node.parentId} must be added before child ${record.node.id}`);
          }
          addedIds.add(record.node.id);
          nodesById.set(record.node.id, { ...record.node });
        } else if (record.op === 'done') {
          const existing = nodesById.get(record.node.id);
          assert.ok(existing, `done record ${record.node.id} must follow its add record`);
          Object.assign(existing, record.node);
        }
      }
    };
    const onState = (state) => {
      if (state.status === 'complete') {
        service.off('scan:batch', onBatch);
        service.off('scan:state', onState);
        const byPath = new Map();
        for (const node of nodesById.values()) byPath.set(node.path, node);
        resolve({ jobId: state.jobId, byPath, largest: state.largest, progress: lastProgress });
      } else if (state.status === 'error') {
        service.off('scan:batch', onBatch);
        service.off('scan:state', onState);
        reject(new Error(state.error));
      }
    };
    service.on('scan:batch', onBatch);
    service.on('scan:state', onState);
    service.startScan(rootPath).catch(reject);
  });
}

test('ParallelScanRunner achieves exact parity with DirectScanRunner across hard links, symlinks, and extensions', async (t) => {
  const fixture = await makeParityFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));

  const filesystem = new NodeFileSystem();
  const directService = new ScanService({ filesystem, runner: new DirectScanRunner(filesystem) });
  const parallelService = new ScanService({
    filesystem,
    runner: new ParallelScanRunner(filesystem, { maxWorkers: 4, localBudget: 2 })
  });
  t.after(() => {
    directService.dispose();
    parallelService.dispose();
  });

  const direct = await runServiceScan(directService, fixture);
  const parallel = await runServiceScan(parallelService, fixture);

  // Exact global progress parity (including cross-directory hard-link dedup and symlink exclusion)
  assert.deepEqual(parallel.progress, direct.progress);
  assert.equal(parallel.byPath.size, direct.byPath.size);
  assert.equal(parallel.byPath.size, 8);

  // Root totals must match byte-for-byte
  const directRoot = direct.byPath.get(fixture);
  const parallelRoot = parallel.byPath.get(fixture);
  assert.equal(parallelRoot.logical, directRoot.logical);
  assert.equal(parallelRoot.physical, directRoot.physical);
  assert.equal(parallelRoot.fileCount, directRoot.fileCount);
  assert.equal(parallelRoot.directoryCount, directRoot.directoryCount);
  assert.equal(parallelRoot.lastModified, directRoot.lastModified);
  assert.equal(parallelRoot.created, directRoot.created);
  assert.equal(parallelRoot.dominantExtension, directRoot.dominantExtension);
  assert.equal(parallelRoot.dominantLogical, directRoot.dominantLogical);
  assert.equal(parallelRoot.dominantPhysical, directRoot.dominantPhysical);

  // Every directory without the cross-dir hard link must match on all fields;
  // root + beta/sub1 combined must still preserve exact totals regardless of which hard-link copy was visited first
  for (const [dirPath, dNode] of direct.byPath) {
    const pNode = parallel.byPath.get(dirPath);
    assert.ok(pNode, `Missing directory ${dirPath}`);
    assert.equal(pNode.complete, true);
    assert.equal(pNode.directoryCount, dNode.directoryCount);
    assert.equal(pNode.created, dNode.created);
    assert.equal(pNode.error, dNode.error);
    if (dirPath !== fixture && !dirPath.includes('beta')) {
      assert.equal(pNode.logical, dNode.logical);
      assert.equal(pNode.physical, dNode.physical);
      assert.equal(pNode.ownLogical, dNode.ownLogical);
      assert.equal(pNode.ownFileCount, dNode.ownFileCount);
      assert.equal(pNode.fileCount, dNode.fileCount);
      assert.equal(pNode.lastModified, dNode.lastModified);
      assert.deepEqual(
        [...pNode.extensions].sort((a, b) => a.extension.localeCompare(b.extension)),
        [...dNode.extensions].sort((a, b) => a.extension.localeCompare(b.extension))
      );
    }
  }

  // Exact top-N largest files parity (sizes & extensions)
  assert.equal(parallel.largest.length, direct.largest.length);
  assert.deepEqual(
    parallel.largest.map((f) => [f.logical, f.extension]),
    direct.largest.map((f) => [f.logical, f.extension])
  );

  // Per-extension largest parity
  for (const ext of ['gz', 'mp4', 'png', 'txt', 'json', '(no extension)']) {
    const dExt = await directService.getLargest(direct.jobId, ext);
    const pExt = await parallelService.getLargest(parallel.jobId, ext);
    assert.deepEqual(
      pExt.map((f) => [f.logical, f.extension]),
      dExt.map((f) => [f.logical, f.extension]),
      `Largest mismatch for extension ${ext}`
    );
  }
});

test('ParallelScanRunner reuses warm pool across cancel, restart, deletePaths, and scanSubtree', async (t) => {
  const fixture = await makeParityFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));

  const service = new ScanService({ rootJail: fixture });
  t.after(() => service.dispose());

  // 1. Start and immediately cancel a scan, then immediately start a new scan on the same pool
  let firstCompleted = false;
  const firstStart = await service.startScan(fixture);
  const trackFirst = (state) => {
    if (state.jobId === firstStart.jobId && state.status === 'complete') firstCompleted = true;
  };
  service.on('scan:state', trackFirst);
  await service.cancelScan(firstStart.jobId);
  service.off('scan:state', trackFirst);

  const second = await runServiceScan(service, fixture);
  assert.equal(firstCompleted, false);
  assert.equal(second.byPath.get(fixture).fileCount, 9);

  // 2. Delete a file and verify active parallel scan's largest-by-extension is pruned
  const mp4Path = path.join(fixture, 'alpha', 'nested', 'deep', 'video.mp4');
  const del = await service.deletePaths([mp4Path]);
  assert.equal(del.deleted.length, 1);
  assert.equal((await service.getLargest(second.jobId, 'mp4')).length, 0);

  // 3. Add a new file and refresh subtree via warm ParallelScanPool
  const freshFile = path.join(fixture, 'alpha', 'nested', 'deep', 'rebuilt.mp4');
  await fs.promises.writeFile(freshFile, Buffer.alloc(1024, 9));
  const refreshed = await service.scanSubtree(path.join(fixture, 'alpha'));
  assert.equal(refreshed.missing, false);
  assert.equal(refreshed.nodes.length, 3);
  assert.equal(refreshed.largest[0].name, 'rebuilt.mp4');
  const mp4After = await service.getLargest(second.jobId, 'mp4');
  assert.equal(mp4After.length, 1);
  assert.equal(mp4After[0].logical, 1024);
});

test('createParallelScanSession handles missing root identically to createScanSession', async () => {
  const missingPath = path.join(__dirname, '.definitely-does-not-exist-diskscope');
  const runOne = (factory) => new Promise((resolve) => {
    const records = [];
    let completedLargest = null;
    const session = factory({
      jobId: 1,
      rootPath: missingPath,
      onBatch: (b) => records.push(...b.records),
      onComplete: (m) => { completedLargest = m.largest; resolve({ records, completedLargest }); }
    });
    session.start();
  });

  const pool = new ParallelScanPool({ maxWorkers: 2 });
  try {
    const directRes = await runOne((opts) => createScanSession(opts));
    const parallelRes = await runOne((opts) => createParallelScanSession({ pool, ...opts }));
    assert.equal(parallelRes.records.length, 2);
    assert.equal(parallelRes.records[0].op, 'add');
    assert.equal(parallelRes.records[1].op, 'done');
    assert.ok(parallelRes.records[1].node.error);
    assert.equal(parallelRes.records[1].node.complete, true);
    assert.deepEqual(parallelRes.completedLargest, directRes.completedLargest);
  } finally {
    pool.dispose();
  }
});

test('ScanService.scanSubtree retries a TCC/EPERM-restricted folder and clears its error once accessible', async (t) => {
  const fixture = await fs.promises.mkdtemp(path.join(__dirname, '.tcc-fixture-'));
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));
  const photosPkg = path.join(fixture, 'Pictures', 'Photos Library.photoslibrary');
  await fs.promises.mkdir(path.join(photosPkg, 'originals'), { recursive: true });
  await fs.promises.writeFile(path.join(photosPkg, 'originals', 'IMG_0001.heic'), Buffer.alloc(2048, 3));

  let blocked = true;
  const baseFs = new NodeFileSystem();
  const gatedFs = {
    readdir(dir) {
      if (blocked && path.resolve(dir) === path.resolve(photosPkg)) {
        const err = new Error(`EPERM: operation not permitted, scandir '${dir}'`);
        err.code = 'EPERM';
        return Promise.reject(err);
      }
      return baseFs.readdir(dir);
    },
    stat: (target) => baseFs.stat(target),
    lstat: (target) => baseFs.lstat(target),
    realpath: (target) => baseFs.realpath(target),
    remove: (target) => baseFs.remove(target),
    home: () => baseFs.home(),
    roots: () => baseFs.roots(),
    listSubdirectories: (dir) => baseFs.listSubdirectories(dir),
    listFiles: (dir) => baseFs.listFiles(dir)
  };

  const service = new ScanService({ filesystem: gatedFs, runner: new DirectScanRunner(gatedFs) });
  t.after(() => service.dispose());

  // Initial scan records EPERM on Photos Library.photoslibrary and rolls up 1 unreadable entry
  const initial = await runServiceScan(service, fixture);
  const blockedNode = initial.byPath.get(photosPkg);
  assert.ok(blockedNode?.error?.includes('EPERM'), `Expected EPERM on blocked folder, got: ${blockedNode?.error}`);
  assert.equal(blockedNode.fileCount, 0);
  assert.equal(initial.byPath.get(fixture).error, '1 unreadable entry');

  // Retrying while still blocked returns the EPERM cleanly without crashing
  const stillBlocked = await service.scanSubtree(photosPkg);
  assert.equal(stillBlocked.missing, false);
  assert.ok(stillBlocked.nodes[0].error.includes('EPERM'));

  // Grant access and retry via scanSubtree -> error clears and contents populate!
  blocked = false;
  const unlocked = await service.scanSubtree(photosPkg);
  assert.equal(unlocked.missing, false);
  assert.equal(unlocked.nodes[0].error, null);
  assert.equal(unlocked.nodes[0].fileCount, 1);
  assert.equal(unlocked.nodes[0].logical, 2048);
  assert.equal(unlocked.largest[0].name, 'IMG_0001.heic');
});
