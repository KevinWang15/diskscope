'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { EMPTY_EXTENSION, directoryName } = require('./filesystem');

const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_LOCAL_BUDGET = 48;
const BATCH_RECORD_LIMIT = 400;
const BATCH_FLUSH_INTERVAL_MS = 60;

function defaultWorkerCount() {
  const cpus = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : os.cpus().length;
  return Math.max(2, Math.min(12, cpus || 4));
}

function isPathInsideOrEqual(filePath, target) {
  if (filePath === target) return true;
  if (target.endsWith('/') || target.endsWith('\\')) return filePath.startsWith(target);
  return filePath.startsWith(`${target}/`) || filePath.startsWith(`${target}\\`);
}

function insertBySize(files, file, limit) {
  if (files.length >= limit && file.logical <= files[files.length - 1].logical) return;
  let low = 0;
  let high = files.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (files[middle].logical >= file.logical) low = middle + 1;
    else high = middle;
  }
  files.splice(low, 0, file);
  if (files.length > limit) files.pop();
}

/**
 * Self-contained worker script executed via `new Worker(WORKER_SOURCE, { eval: true })`.
 * Runs synchronous OS syscalls on its own dedicated kernel thread and V8 heap, using
 * adaptive local-DFS expansion bounded by the coordinator's per-batch budget while
 * returning remaining frontier directories for work-stealing across sibling workers.
 */
const WORKER_SOURCE = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parentPort } = require('node:worker_threads');

const EMPTY_EXT = ${JSON.stringify(EMPTY_EXTENSION)};
const SEP = path.sep;

let scanId = 0;
let rootDev = null;
let rootDevIsString = false;
let largestLimit = 100;
let largest = [];
let largestMin = 0;
let largestByExt = new Map();

function extOf(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return EMPTY_EXT;
  return name.slice(dot + 1).toLowerCase();
}

function joinChild(dirPath, name) {
  const last = dirPath.charCodeAt(dirPath.length - 1);
  return (last === 47 || last === 92) ? dirPath + name : dirPath + SEP + name;
}

function insertTop(arr, file, limit) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].logical >= file.logical) lo = mid + 1;
    else hi = mid;
  }
  arr.splice(lo, 0, file);
  if (arr.length > limit) arr.pop();
}

function maybeRemember(fullPath, name, logical, physical, modified, created, ext) {
  const needsGlobal = largest.length < largestLimit || logical > largestMin;
  let extList = largestByExt.get(ext);
  const needsExt = !extList || extList.length < largestLimit || logical > extList[extList.length - 1].logical;
  if (!needsGlobal && !needsExt) return;
  const record = { path: fullPath, name, logical, physical, modified, created, extension: ext };
  if (needsGlobal) {
    insertTop(largest, record, largestLimit);
    largestMin = largest.length >= largestLimit ? largest[largest.length - 1].logical : 0;
  }
  if (needsExt) {
    if (!extList) {
      extList = [];
      largestByExt.set(ext, extList);
    }
    insertTop(extList, record, largestLimit);
  }
}

function sameDevice(dev) {
  if (!rootDevIsString && typeof dev === 'number') return dev === rootDev;
  return String(dev) === String(rootDev);
}

function exactDevIno(target, st) {
  let dev = st.dev;
  let ino = st.ino;
  if (ino > Number.MAX_SAFE_INTEGER || dev > Number.MAX_SAFE_INTEGER) {
    try {
      const big = fs.lstatSync(target, { bigint: true });
      dev = String(big.dev);
      ino = String(big.ino);
    } catch {}
  }
  return { dev, ino };
}

function scanSingleDir(dirPath, isRoot) {
  let st;
  try {
    st = fs.lstatSync(dirPath);
  } catch (err) {
    return {
      dirError: err && err.message ? err.message : String(err),
      subdirs: null,
      ownLogical: 0,
      ownPhysical: 0,
      ownFiles: 0,
      extensions: null,
      hardlinks: null,
      lastModified: 0,
      created: 0,
      errors: 1
    };
  }

  const dirMtime = Number.isFinite(st.mtimeMs) ? st.mtimeMs : 0;
  const dirCreated = Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0 ? st.birthtimeMs : 0;
  const { dev: dirDev, ino: dirIno } = exactDevIno(dirPath, st);

  if (!isRoot && !sameDevice(dirDev)) {
    return {
      dev: dirDev,
      ino: dirIno,
      mounted: true,
      subdirs: null,
      ownLogical: 0,
      ownPhysical: 0,
      ownFiles: 0,
      extensions: null,
      hardlinks: null,
      lastModified: dirMtime,
      created: dirCreated,
      errors: 0
    };
  }

  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch (err) {
    return {
      dev: dirDev,
      ino: dirIno,
      dirError: err && err.message ? err.message : String(err),
      subdirs: null,
      ownLogical: 0,
      ownPhysical: 0,
      ownFiles: 0,
      extensions: null,
      hardlinks: null,
      lastModified: dirMtime,
      created: dirCreated,
      errors: 1
    };
  }

  const lastChar = dirPath.charCodeAt(dirPath.length - 1);
  const prefix = (lastChar === 47 || lastChar === 92) ? dirPath : dirPath + SEP;
  let subdirs = null;
  let ownLogical = 0;
  let ownPhysical = 0;
  let ownFiles = 0;
  let errors = 0;
  let lastModified = dirMtime;
  let ownExtMap = null;
  let hardlinks = null;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    let isLink = false;
    let isDir = false;
    try {
      isLink = entry.isSymbolicLink();
      if (!isLink) isDir = entry.isDirectory();
    } catch {
      errors += 1;
      continue;
    }
    if (isLink) continue;
    const name = entry.name;
    if (isDir) {
      if (!subdirs) subdirs = [name];
      else subdirs.push(name);
      continue;
    }

    const full = prefix + name;
    let fst;
    try {
      fst = fs.lstatSync(full, { throwIfNoEntry: false });
    } catch {
      errors += 1;
      continue;
    }
    if (!fst) continue;
    if (fst.isDirectory()) {
      if (!subdirs) subdirs = [name];
      else subdirs.push(name);
      continue;
    }
    if (!fst.isFile()) continue;

    const logical = Number.isFinite(fst.size) ? fst.size : 0;
    const physical = Number.isFinite(fst.blocks) && fst.blocks >= 0 ? fst.blocks * 512 : logical;
    const modified = Number.isFinite(fst.mtimeMs) ? fst.mtimeMs : 0;
    const created = Number.isFinite(fst.birthtimeMs) && fst.birthtimeMs > 0 ? fst.birthtimeMs : 0;
    const ext = extOf(name);

    if (fst.nlink > 1 && fst.ino !== 0) {
      const { dev: fDev, ino: fIno } = exactDevIno(full, fst);
      if (!hardlinks) hardlinks = [];
      hardlinks.push({ path: full, name, dev: fDev, ino: fIno, logical, physical, modified, created, ext });
      continue;
    }

    ownLogical += logical;
    ownPhysical += physical;
    ownFiles += 1;
    if (modified > lastModified) lastModified = modified;
    if (!ownExtMap) ownExtMap = new Map();
    let group = ownExtMap.get(ext);
    if (!group) {
      group = { extension: ext, logical: 0, physical: 0, count: 0 };
      ownExtMap.set(ext, group);
    }
    group.logical += logical;
    group.physical += physical;
    group.count += 1;
    maybeRemember(full, name, logical, physical, modified, created, ext);
  }

  return {
    dev: dirDev,
    ino: dirIno,
    subdirs,
    ownLogical,
    ownPhysical,
    ownFiles,
    extensions: ownExtMap ? [...ownExtMap.values()] : null,
    hardlinks,
    lastModified,
    created: dirCreated,
    errors
  };
}

function runBatchWithBudget(items, budget) {
  const out = [];
  let localSeq = -1;
  const stack = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    stack.push({
      refId: items[i].id,
      parentRefId: null,
      name: null,
      path: items[i].path,
      isRoot: items[i].isRoot
    });
  }
  let reserved = items.length;

  while (stack.length > 0) {
    const task = stack.pop();
    const res = scanSingleDir(task.path, task.isRoot);
    res.refId = task.refId;
    res.parentRefId = task.parentRefId;
    res.name = task.name;
    res.path = task.path;

    const room = budget - reserved;
    if (res.subdirs && room > 0 && !res.mounted && !res.dirError) {
      const names = res.subdirs;
      const localCount = Math.min(names.length, room);
      reserved += localCount;
      res.localChildCount = localCount;
      if (localCount === names.length) {
        res.subdirs = null;
        for (let i = names.length - 1; i >= 0; i -= 1) {
          stack.push({
            refId: localSeq--,
            parentRefId: task.refId,
            name: names[i],
            path: joinChild(task.path, names[i]),
            isRoot: false
          });
        }
      } else {
        res.subdirs = names.slice(localCount);
        for (let i = localCount - 1; i >= 0; i -= 1) {
          stack.push({
            refId: localSeq--,
            parentRefId: task.refId,
            name: names[i],
            path: joinChild(task.path, names[i]),
            isRoot: false
          });
        }
      }
    }
    out.push(res);
  }
  return out;
}

parentPort.on('message', (msg) => {
  if (msg.type === 'init') {
    scanId = msg.scanId;
    rootDev = msg.rootDev;
    rootDevIsString = typeof rootDev === 'string';
    largestLimit = msg.largestLimit || 100;
    largest = [];
    largestMin = 0;
    largestByExt = new Map();
    return;
  }
  if (msg.type === 'batch') {
    if (msg.scanId !== scanId) {
      parentPort.postMessage({ type: 'stale', scanId: msg.scanId });
      return;
    }
    const results = runBatchWithBudget(msg.items, msg.budget || 1);
    parentPort.postMessage({ type: 'results', scanId, results });
    return;
  }
  if (msg.type === 'finish') {
    if (msg.scanId !== scanId) {
      parentPort.postMessage({ type: 'finished', scanId: msg.scanId, largest: [], byExt: [] });
      return;
    }
    const byExt = [];
    for (const [ext, arr] of largestByExt) byExt.push([ext, arr]);
    parentPort.postMessage({ type: 'finished', scanId, largest, byExt });
    largest = [];
    largestMin = 0;
    largestByExt = new Map();
  }
});
`;

/**
 * Reusable, lazily-ramped pool of synchronous OS-thread scan workers.
 * Workers are `.unref()`'d so they never block process shutdown, and automatically
 * reaped after an idle timeout to keep idle memory footprint near zero.
 */
class ParallelScanPool {
  constructor(options = {}) {
    this.maxWorkers = Math.max(1, Math.min(24, options.maxWorkers || defaultWorkerCount()));
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.localBudget = Math.max(1, Math.min(256, options.localBudget || DEFAULT_LOCAL_BUDGET));
    this.workers = [];
    this.nextScanId = 1;
    this.activeConsumer = null;
    this.idleTimer = null;
    this.disposed = false;
  }

  isBusy() {
    return Boolean(this.activeConsumer);
  }

  workerCount() {
    return this.workers.length;
  }

  _clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  _scheduleIdleReap() {
    this._clearIdleTimer();
    if (this.disposed || this.activeConsumer || this.workers.length === 0 || this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this.activeConsumer && !this.disposed) {
        this._terminateWorkers();
      }
    }, this.idleTimeoutMs);
    this.idleTimer.unref();
  }

  _terminateWorkers() {
    const old = this.workers;
    this.workers = [];
    for (const entry of old) {
      entry.dead = true;
      try { entry.worker.terminate().catch(() => {}); } catch {}
    }
  }

  _spawnOne() {
    if (this.disposed || this.workers.length >= this.maxWorkers) return null;
    const worker = new Worker(WORKER_SOURCE, { eval: true });
    worker.unref();
    const entry = {
      worker,
      busy: false,
      initedScanId: 0,
      dead: false
    };

    worker.on('message', (msg) => {
      if (entry.dead) return;
      if (msg.type === 'results' || msg.type === 'stale') {
        entry.busy = false;
      }
      if (this.activeConsumer) {
        this.activeConsumer.onWorkerMessage(entry, msg);
      }
    });

    const handleWorkerFailure = (error) => {
      if (entry.dead) return;
      entry.dead = true;
      const idx = this.workers.indexOf(entry);
      if (idx !== -1) this.workers.splice(idx, 1);
      if (this.activeConsumer) {
        this.activeConsumer.onWorkerError(entry, error);
      }
    };

    worker.on('error', (error) => handleWorkerFailure(error));
    worker.on('exit', (code) => {
      if (!entry.dead && code !== 0) {
        handleWorkerFailure(new Error(`Parallel scan worker exited with code ${code}.`));
      }
    });

    this.workers.push(entry);
    return entry;
  }

  ensureWorkers(desiredCount) {
    const target = Math.min(this.maxWorkers, Math.max(1, desiredCount));
    const spawned = [];
    while (this.workers.length < target) {
      const entry = this._spawnOne();
      if (!entry) break;
      spawned.push(entry);
    }
    return spawned;
  }

  acquire(consumer) {
    if (this.disposed) throw new Error('ParallelScanPool has been disposed.');
    if (this.activeConsumer) throw new Error('ParallelScanPool already has an active scan.');
    this._clearIdleTimer();
    const scanId = this.nextScanId++;
    this.activeConsumer = consumer;
    return scanId;
  }

  release(consumer) {
    if (this.activeConsumer === consumer) {
      this.activeConsumer = null;
      this._scheduleIdleReap();
    }
  }

  dispose() {
    this.disposed = true;
    this._clearIdleTimer();
    this.activeConsumer = null;
    this._terminateWorkers();
  }
}

/**
 * Adaptive work-stealing parallel scan session backed by a shared ParallelScanPool.
 * Preserves the exact event protocol and semantics of createScanSession:
 * parent-before-child `add`, bottom-up `done` rollups, exact hard-link deduplication,
 * cross-device mount isolation, bind-mount directory alias detection, and exact
 * global & per-extension top-N largest files.
 */
function createParallelScanSession(options) {
  const pool = options.pool;
  const ownsPool = !pool;
  const activePool = pool || new ParallelScanPool({ maxWorkers: options.workers });
  const jobId = options.jobId;
  const rootPath = options.rootPath;
  const largestLimit = Math.max(1, Math.min(500, options.largestLimit || 100));
  const localBudget = Math.max(1, Math.min(256, options.localBudget || activePool.localBudget || DEFAULT_LOCAL_BUDGET));
  const onBatch = options.onBatch || (() => {});
  const onComplete = options.onComplete || (() => {});
  const onCancelled = options.onCancelled || (() => {});
  const onFatal = options.onFatal || (() => {});

  let cancelled = false;
  let scanComplete = false;
  let nextId = 1;
  let records = [];
  let flushTimer = null;
  let largest = [];
  const largestByExtension = new Map();
  const seenFiles = new Set();
  const seenDirectories = new Map();
  const aliasPaths = [];
  let totalLogical = 0;
  let totalPhysical = 0;
  let totalFiles = 0;
  let totalDirectories = 0;
  let totalErrors = 0;

  let activeConsumer = null;
  let resolveRun = null;

  function flush() {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (cancelled) {
      records = [];
      return;
    }
    const outgoing = records;
    records = [];
    onBatch({
      type: 'batch',
      jobId,
      records: outgoing,
      progress: { totalLogical, totalPhysical, totalFiles, totalDirectories, totalErrors }
    });
  }

  function queueRecord(record) {
    if (cancelled) return;
    records.push(record);
    if (records.length >= BATCH_RECORD_LIMIT) flush();
    else if (!flushTimer) {
      flushTimer = setTimeout(flush, BATCH_FLUSH_INTERVAL_MS);
      flushTimer.unref();
    }
  }

  function prunePaths(deletedPaths) {
    if (!Array.isArray(deletedPaths) || !deletedPaths.length) return;
    const isRemoved = (filePath) => deletedPaths.some((target) => isPathInsideOrEqual(filePath, target));
    largest = largest.filter((file) => !isRemoved(file.path));
    for (const [ext, files] of largestByExtension) {
      const kept = files.filter((file) => !isRemoved(file.path));
      if (kept.length) largestByExtension.set(ext, kept);
      else largestByExtension.delete(ext);
    }
  }

  function getAllLargestByExtension() {
    const snapshot = {};
    for (const [ext, files] of largestByExtension) {
      snapshot[ext] = files.slice();
    }
    return snapshot;
  }

  function replaceSubtreeLargest(subtreeRootPath, newLargest = [], newLargestByExtension = {}) {
    if (typeof subtreeRootPath !== 'string' || !subtreeRootPath) return;
    prunePaths([subtreeRootPath]);
    const existingGlobal = new Set(largest.map((file) => file.path));
    for (const file of newLargest) {
      if (!file || existingGlobal.has(file.path)) continue;
      existingGlobal.add(file.path);
      insertBySize(largest, file, largestLimit);
    }
    if (newLargestByExtension && typeof newLargestByExtension === 'object') {
      for (const [ext, files] of Object.entries(newLargestByExtension)) {
        if (!Array.isArray(files) || !files.length) continue;
        let list = largestByExtension.get(ext);
        if (!list) {
          list = [];
          largestByExtension.set(ext, list);
        }
        const existingExt = new Set(list.map((file) => file.path));
        for (const file of files) {
          if (!file || existingExt.has(file.path)) continue;
          existingExt.add(file.path);
          insertBySize(list, file, largestLimit);
        }
      }
    }
  }

  function getLargest(extension) {
    if (!scanComplete || typeof extension !== 'string') return [];
    return largestByExtension.get(extension) || [];
  }

  function cleanupPool() {
    if (activeConsumer) {
      activePool.release(activeConsumer);
      activeConsumer = null;
    }
    if (ownsPool) {
      activePool.dispose();
    }
  }

  function cancel() {
    if (cancelled) return;
    cancelled = true;
    records = [];
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    cleanupPool();
    if (resolveRun) {
      const done = resolveRun;
      resolveRun = null;
      done(false);
    }
    onCancelled({ type: 'cancelled', jobId });
  }

  function rememberHardlink(hl) {
    const needsGlobal = largest.length < largestLimit || hl.logical > largest[largest.length - 1].logical;
    let extList = largestByExtension.get(hl.ext);
    const needsExt = !extList || extList.length < largestLimit || hl.logical > extList[extList.length - 1].logical;
    if (!needsGlobal && !needsExt) return;
    const record = {
      path: hl.path,
      name: hl.name,
      logical: hl.logical,
      physical: hl.physical,
      modified: hl.modified,
      created: hl.created,
      extension: hl.ext
    };
    if (needsGlobal) insertBySize(largest, record, largestLimit);
    if (needsExt) {
      if (!extList) {
        extList = [];
        largestByExtension.set(hl.ext, extList);
      }
      insertBySize(extList, record, largestLimit);
    }
  }

  function isInsideAlias(filePath) {
    for (let i = 0; i < aliasPaths.length; i += 1) {
      if (isPathInsideOrEqual(filePath, aliasPaths[i])) return true;
    }
    return false;
  }

  async function start() {
    let rootStat;
    try {
      rootStat = fs.lstatSync(rootPath);
    } catch (error) {
      if (cancelled) return false;
      const rootNode = {
        id: nextId++,
        parentId: null,
        path: rootPath,
        name: directoryName(rootPath),
        depth: 0,
        complete: false
      };
      totalDirectories += 1;
      totalErrors += 1;
      queueRecord({ op: 'add', node: rootNode });
      queueRecord({
        op: 'done',
        node: {
          id: rootNode.id,
          logical: 0,
          physical: 0,
          ownLogical: 0,
          ownPhysical: 0,
          ownFileCount: 0,
          fileCount: 0,
          directoryCount: 0,
          extensions: [],
          dominantExtension: EMPTY_EXTENSION,
          dominantLogical: 0,
          dominantPhysical: 0,
          lastModified: 0,
          created: 0,
          error: error && error.message ? error.message : String(error),
          complete: true
        }
      });
      flush();
      scanComplete = true;
      if (ownsPool) activePool.dispose();
      onComplete({ type: 'complete', jobId, largest: [] });
      return true;
    }

    let rootDev = rootStat.dev;
    if (rootDev > Number.MAX_SAFE_INTEGER) {
      try {
        rootDev = String(fs.lstatSync(rootPath, { bigint: true }).dev);
      } catch {}
    }

    const nodes = new Map();
    const queue = [];
    let head = 0;
    let inflight = 0;
    const participatingWorkers = new Set();
    let scanId = 0;
    let finishedPhase = false;
    let pendingFinishes = 0;

    function createNode(parentId, target, name, depth, enqueue) {
      const id = nextId++;
      const node = {
        id,
        parentId,
        path: target,
        name,
        depth,
        pending: 0,
        selfScanned: false,
        logical: 0,
        physical: 0,
        ownLogical: 0,
        ownPhysical: 0,
        ownFileCount: 0,
        fileCount: 0,
        directoryCount: 0,
        extensions: [],
        dominantExtension: EMPTY_EXTENSION,
        dominantLogical: 0,
        dominantPhysical: 0,
        lastModified: 0,
        created: 0,
        errors: 0,
        dirError: null,
        mounted: false,
        aliasOf: null
      };
      nodes.set(id, node);
      totalDirectories += 1;
      queueRecord({
        op: 'add',
        node: { id, parentId, path: target, name, depth, complete: false }
      });
      if (enqueue) {
        queue.push({ id, path: target, isRoot: parentId === null });
      }
      return node;
    }

    function completeUpward(node) {
      let cur = node;
      while (cur && cur.selfScanned && cur.pending === 0) {
        const doneNode = {
          id: cur.id,
          logical: cur.logical,
          physical: cur.physical,
          ownLogical: cur.ownLogical,
          ownPhysical: cur.ownPhysical,
          ownFileCount: cur.ownFileCount,
          fileCount: cur.fileCount,
          directoryCount: cur.directoryCount,
          extensions: cur.extensions,
          dominantExtension: cur.dominantExtension,
          dominantLogical: cur.dominantLogical,
          dominantPhysical: cur.dominantPhysical,
          lastModified: cur.lastModified,
          created: cur.created,
          error: cur.dirError || (cur.errors ? `${cur.errors} unreadable entr${cur.errors === 1 ? 'y' : 'ies'}` : null),
          complete: true
        };
        if (cur.mounted) doneNode.mounted = true;
        if (cur.aliasOf) doneNode.aliasOf = cur.aliasOf;
        queueRecord({ op: 'done', node: doneNode });

        const parent = cur.parentId !== null ? nodes.get(cur.parentId) : null;
        nodes.delete(cur.id);
        if (!parent) break;

        parent.logical += cur.logical;
        parent.physical += cur.physical;
        parent.fileCount += cur.fileCount;
        parent.directoryCount += cur.directoryCount;
        if (cur.lastModified > parent.lastModified) parent.lastModified = cur.lastModified;
        parent.errors += cur.errors;
        if (cur.dominantLogical > parent.dominantLogical) {
          parent.dominantExtension = cur.dominantExtension;
          parent.dominantLogical = cur.dominantLogical;
          parent.dominantPhysical = cur.dominantPhysical;
        }
        parent.pending -= 1;
        cur = parent;
      }
    }

    function initWorkerIfNeeded(entry) {
      if (entry.initedScanId !== scanId) {
        entry.initedScanId = scanId;
        participatingWorkers.add(entry);
        entry.worker.postMessage({ type: 'init', scanId, rootDev, largestLimit });
      }
    }

    function failScan(error) {
      if (cancelled) return;
      cleanupPool();
      flush();
      const message = error && (error.stack || error.message) ? (error.stack || error.message) : String(error);
      onFatal({ type: 'fatal', jobId, error: message });
      if (resolveRun) {
        const done = resolveRun;
        resolveRun = null;
        done(false);
      }
    }

    function beginFinishPhase() {
      if (finishedPhase || cancelled) return;
      finishedPhase = true;
      const aliveWorkers = [];
      for (const entry of participatingWorkers) {
        if (!entry.dead) aliveWorkers.push(entry);
      }
      if (aliveWorkers.length === 0) {
        finalizeComplete();
        return;
      }
      pendingFinishes = aliveWorkers.length;
      for (const entry of aliveWorkers) {
        entry.worker.postMessage({ type: 'finish', scanId });
      }
    }

    function finalizeComplete() {
      if (cancelled) return;
      cleanupPool();
      flush();
      scanComplete = true;
      onComplete({ type: 'complete', jobId, largest });
      if (resolveRun) {
        const done = resolveRun;
        resolveRun = null;
        done(true);
      }
    }

    function dispatch() {
      if (cancelled || finishedPhase) return;
      const avail = queue.length - head;
      if (avail > 0) {
        // Lazily ramp up worker count based on queue demand so tiny folders never pay
        // multi-worker spawn overhead while medium/large trees saturate all cores immediately.
        const currentCount = activePool.workers.length;
        if (currentCount < activePool.maxWorkers) {
          let idleCount = 0;
          for (let i = 0; i < currentCount; i += 1) {
            if (!activePool.workers[i].busy && !activePool.workers[i].dead) idleCount += 1;
          }
          if (avail > idleCount) {
            const needed = Math.min(activePool.maxWorkers, currentCount + Math.min(avail - idleCount, activePool.maxWorkers - currentCount));
            try {
              activePool.ensureWorkers(needed);
            } catch (error) {
              failScan(error);
              return;
            }
          }
        }
      }

      const workers = activePool.workers;
      const maxWorkers = activePool.maxWorkers;
      for (let i = 0; i < workers.length && head < queue.length; i += 1) {
        const entry = workers[i];
        if (entry.busy || entry.dead) continue;
        initWorkerIfNeeded(entry);
        const remaining = queue.length - head;
        const saturated = remaining >= maxWorkers * 2;
        const take = saturated ? Math.min(8, Math.ceil(remaining / (maxWorkers * 2))) : 1;
        const budget = saturated ? localBudget : 1;
        const items = queue.slice(head, head + take);
        head += take;
        if (head > 4096 && head * 2 > queue.length) {
          queue.splice(0, head);
          head = 0;
        }
        entry.busy = true;
        inflight += 1;
        entry.worker.postMessage({ type: 'batch', scanId, items, budget });
      }

      if (inflight === 0 && head >= queue.length) {
        beginFinishPhase();
      }
    }

    function processResults(results) {
      const localToGlobal = new Map();
      const skippedLocals = new Set();

      for (let i = 0; i < results.length; i += 1) {
        if (cancelled) return;
        const r = results[i];
        let node;
        if (r.refId > 0) {
          node = nodes.get(r.refId);
        } else {
          if (skippedLocals.has(r.parentRefId)) {
            skippedLocals.add(r.refId);
            continue;
          }
          const parentGlobalId = r.parentRefId > 0 ? r.parentRefId : localToGlobal.get(r.parentRefId);
          const parent = nodes.get(parentGlobalId);
          if (!parent) {
            skippedLocals.add(r.refId);
            continue;
          }
          node = createNode(parent.id, r.path, r.name, parent.depth + 1, false);
          localToGlobal.set(r.refId, node.id);
        }
        if (!node) continue;

        node.lastModified = r.lastModified || 0;
        node.created = r.created || 0;

        if (r.mounted) {
          node.mounted = true;
          node.selfScanned = true;
          completeUpward(node);
          continue;
        }

        if (r.ino !== undefined && r.ino !== 0 && r.ino !== '0') {
          const did = `${r.dev}:${r.ino}`;
          const existing = seenDirectories.get(did);
          if (existing && existing !== node.path) {
            skippedLocals.add(r.refId);
            aliasPaths.push(node.path);
            node.aliasOf = existing;
            node.selfScanned = true;
            completeUpward(node);
            continue;
          }
          seenDirectories.set(did, node.path);
        }

        if (r.dirError) {
          totalErrors += 1;
          node.errors = 1;
          node.dirError = r.dirError;
          node.selfScanned = true;
          completeUpward(node);
          continue;
        }

        if (r.errors) {
          totalErrors += r.errors;
          node.errors = r.errors;
        }

        let ownLogical = r.ownLogical;
        let ownPhysical = r.ownPhysical;
        let ownFiles = r.ownFiles;
        let extensions = r.extensions || [];

        if (r.hardlinks && r.hardlinks.length) {
          const extMap = new Map();
          for (let j = 0; j < extensions.length; j += 1) {
            extMap.set(extensions[j].extension, extensions[j]);
          }
          for (let h = 0; h < r.hardlinks.length; h += 1) {
            const hl = r.hardlinks[h];
            const fid = `${hl.dev}:${hl.ino}`;
            if (seenFiles.has(fid)) continue;
            seenFiles.add(fid);
            ownLogical += hl.logical;
            ownPhysical += hl.physical;
            ownFiles += 1;
            if (hl.modified > node.lastModified) node.lastModified = hl.modified;
            let group = extMap.get(hl.ext);
            if (!group) {
              group = { extension: hl.ext, logical: 0, physical: 0, count: 0 };
              extMap.set(hl.ext, group);
            }
            group.logical += hl.logical;
            group.physical += hl.physical;
            group.count += 1;
            rememberHardlink(hl);
          }
          extensions = [...extMap.values()];
        }

        totalLogical += ownLogical;
        totalPhysical += ownPhysical;
        totalFiles += ownFiles;

        node.ownLogical = ownLogical;
        node.ownPhysical = ownPhysical;
        node.ownFileCount = ownFiles;
        node.logical = ownLogical;
        node.physical = ownPhysical;
        node.fileCount = ownFiles;
        node.extensions = extensions;

        for (let j = 0; j < extensions.length; j += 1) {
          if (extensions[j].logical > node.dominantLogical) {
            node.dominantExtension = extensions[j].extension;
            node.dominantLogical = extensions[j].logical;
            node.dominantPhysical = extensions[j].physical;
          }
        }

        node.selfScanned = true;
        const localCount = r.localChildCount || 0;
        const frontierCount = r.subdirs ? r.subdirs.length : 0;
        node.pending = localCount + frontierCount;
        node.directoryCount = localCount + frontierCount;

        if (r.subdirs && r.subdirs.length) {
          const lastChar = node.path.charCodeAt(node.path.length - 1);
          const prefix = (lastChar === 47 || lastChar === 92) ? node.path : node.path + path.sep;
          for (let j = 0; j < r.subdirs.length; j += 1) {
            const childName = r.subdirs[j];
            createNode(node.id, prefix + childName, childName, node.depth + 1, true);
          }
        }

        if (node.pending === 0) {
          completeUpward(node);
        }
      }
    }

    const consumer = {
      onWorkerMessage(entry, msg) {
        if (cancelled) return;
        if (msg.type === 'stale') {
          dispatch();
          return;
        }
        if (msg.type === 'results') {
          if (msg.scanId !== scanId) {
            dispatch();
            return;
          }
          inflight -= 1;
          processResults(msg.results);
          dispatch();
          return;
        }
        if (msg.type === 'finished' && msg.scanId === scanId) {
          if (msg.largest && msg.largest.length) {
            for (let i = 0; i < msg.largest.length; i += 1) {
              const file = msg.largest[i];
              if (aliasPaths.length && isInsideAlias(file.path)) continue;
              insertBySize(largest, file, largestLimit);
            }
          }
          if (msg.byExt && msg.byExt.length) {
            for (let i = 0; i < msg.byExt.length; i += 1) {
              const ext = msg.byExt[i][0];
              const arr = msg.byExt[i][1];
              let list = largestByExtension.get(ext);
              if (!list) {
                list = [];
                largestByExtension.set(ext, list);
              }
              for (let j = 0; j < arr.length; j += 1) {
                const file = arr[j];
                if (aliasPaths.length && isInsideAlias(file.path)) continue;
                insertBySize(list, file, largestLimit);
              }
            }
          }
          pendingFinishes -= 1;
          if (pendingFinishes <= 0) {
            finalizeComplete();
          }
        }
      },
      onWorkerError(_entry, error) {
        failScan(error);
      }
    };

    try {
      activeConsumer = consumer;
      scanId = activePool.acquire(consumer);
      // Spawn at least 1 worker to start immediately; additional workers ramp lazily with queue depth.
      if (activePool.workers.length === 0) {
        activePool.ensureWorkers(1);
      }
    } catch (error) {
      failScan(error);
      return false;
    }

    return new Promise((resolve) => {
      resolveRun = resolve;
      createNode(null, rootPath, directoryName(rootPath), 0, true);
      dispatch();
    });
  }

  return {
    start,
    cancel,
    getLargest,
    getAllLargestByExtension,
    prunePaths,
    replaceSubtreeLargest,
    isComplete: () => scanComplete,
    isCancelled: () => cancelled
  };
}

module.exports = {
  ParallelScanPool,
  createParallelScanSession,
  defaultWorkerCount
};
