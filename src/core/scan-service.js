'use strict';

const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const {
  EMPTY_EXTENSION,
  NodeFileSystem,
  validTarget,
  isWithinRoot,
  isFilesystemRoot,
  pruneNestedPaths,
  parentOf
} = require('./filesystem');
const { createScanSession } = require('./scanner-engine');
const { ParallelScanPool, createParallelScanSession } = require('./parallel-scanner');

/**
 * Runs scans inside a dedicated Node worker thread (ideal for Electron desktop
 * standalone mode so filesystem traversal stays off the main process loop).
 */
class WorkerScanRunner {
  constructor(workerPath = path.join(__dirname, 'scanner-worker.js')) {
    this.workerPath = workerPath;
  }

  start({ jobId, directory, options, onBatch, onComplete, onCancelled, onError }) {
    const worker = new Worker(this.workerPath, {
      workerData: {
        jobId,
        rootPath: directory,
        directoryConcurrency: Math.max(1, Math.min(32, options.directoryConcurrency || 16)),
        statConcurrency: Math.max(4, Math.min(128, options.statConcurrency || 64)),
        largestLimit: 100
      }
    });
    const pendingLargest = new Map();
    let nextRequestId = 1;
    let complete = false;
    let closed = false;

    const resolveAllPending = () => {
      for (const request of pendingLargest.values()) {
        clearTimeout(request.timer);
        request.resolve([]);
      }
      pendingLargest.clear();
    };

    worker.on('message', (message) => {
      if (closed || message.jobId !== jobId) return;
      if (message.type === 'largest') {
        const request = pendingLargest.get(message.requestId);
        if (!request) return;
        clearTimeout(request.timer);
        pendingLargest.delete(message.requestId);
        request.resolve(message.largest);
      } else if (message.type === 'batch') {
        onBatch(message);
      } else if (message.type === 'complete') {
        complete = true;
        onComplete(message.largest);
      } else if (message.type === 'cancelled') {
        onCancelled();
      } else if (message.type === 'fatal') {
        onError(message.error);
      }
    });
    worker.on('error', (error) => {
      if (!closed) onError(error.message);
    });
    worker.on('exit', (code) => {
      if (!closed && code !== 0) onError(`The scan worker stopped with code ${code}.`);
    });

    return {
      cancel(terminate = false) {
        closed = true;
        resolveAllPending();
        try { worker.postMessage({ type: 'cancel', jobId }); } catch {}
        if (terminate) worker.terminate().catch(() => {});
        else {
          const timer = setTimeout(() => worker.terminate().catch(() => {}), 500);
          timer.unref();
        }
      },
      getLargest(extension) {
        if (closed || !complete || typeof extension !== 'string') return Promise.resolve([]);
        const requestId = nextRequestId++;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pendingLargest.delete(requestId);
            reject(new Error('The largest-files request timed out.'));
          }, 10000);
          timer.unref();
          pendingLargest.set(requestId, { resolve, reject, timer });
          worker.postMessage({ type: 'largest', jobId, requestId, extension });
        });
      },
      prunePaths(paths) {
        if (!closed && paths.length) {
          try { worker.postMessage({ type: 'prune', jobId, paths }); } catch {}
        }
      },
      replaceSubtreeLargest(rootPath, largest, largestByExtension) {
        if (!closed && rootPath) {
          try { worker.postMessage({ type: 'replace-subtree', jobId, rootPath, largest, largestByExtension }); } catch {}
        }
      }
    };
  }
}

/**
 * Runs scans directly using the async scan engine in-process (ideal for
 * single-executable headless remote agents where external worker files do not exist).
 */
class DirectScanRunner {
  constructor(filesystem) {
    this.filesystem = filesystem || new NodeFileSystem();
  }

  start({ jobId, directory, options, onBatch, onComplete, onCancelled, onError }) {
    let closed = false;
    const session = createScanSession({
      jobId,
      rootPath: directory,
      filesystem: this.filesystem,
      directoryConcurrency: options.directoryConcurrency,
      statConcurrency: options.statConcurrency,
      largestLimit: 100,
      onBatch: (message) => { if (!closed) onBatch(message); },
      onComplete: (message) => { if (!closed) onComplete(message.largest); },
      onCancelled: () => { if (!closed) onCancelled(); },
      onFatal: (message) => { if (!closed) onError(message.error); }
    });
    const startTimer = setImmediate(() => {
      if (!closed) session.start();
    });

    return {
      cancel() {
        if (closed) return;
        closed = true;
        clearImmediate(startTimer);
        session.cancel();
      },
      getLargest(extension) {
        if (closed || !session.isComplete()) return Promise.resolve([]);
        return Promise.resolve(session.getLargest(extension));
      },
      prunePaths(paths) {
        if (!closed && paths.length) session.prunePaths(paths);
      },
      replaceSubtreeLargest(rootPath, largest, largestByExtension) {
        if (!closed && rootPath) session.replaceSubtreeLargest(rootPath, largest, largestByExtension);
      }
    };
  }
}

/**
 * Runs scans across a lazily-ramped pool of OS worker threads using adaptive
 * local-DFS work-stealing. Shared identically by desktop standalone mode and
 * remote agents (including Node SEA single-executable binaries), with automatic
 * fallback to DirectScanRunner for custom filesystems or restricted runtimes.
 */
class ParallelScanRunner {
  constructor(filesystem, options = {}) {
    this.filesystem = filesystem || new NodeFileSystem();
    this.pool = new ParallelScanPool(options);
    this.fallback = new DirectScanRunner(this.filesystem);
    this.workersSupported = this.filesystem instanceof NodeFileSystem;
  }

  canUsePool() {
    return this.workersSupported && !this.pool.disposed && !this.pool.isBusy();
  }

  start({ jobId, directory, options = {}, onBatch, onComplete, onCancelled, onError }) {
    if (!this.canUsePool()) {
      return this.fallback.start({ jobId, directory, options, onBatch, onComplete, onCancelled, onError });
    }
    let closed = false;
    let fallbackHandle = null;
    let sawFirstBatch = false;
    const session = createParallelScanSession({
      pool: this.pool,
      jobId,
      rootPath: directory,
      largestLimit: options.largestLimit || 100,
      localBudget: options.localBudget,
      onBatch: (message) => {
        sawFirstBatch = true;
        if (!closed) onBatch(message);
      },
      onComplete: (message) => { if (!closed) onComplete(message.largest); },
      onCancelled: () => { if (!closed) onCancelled(); },
      onFatal: (message) => {
        if (closed) return;
        if (!sawFirstBatch) {
          this.workersSupported = false;
          this.pool.dispose();
          fallbackHandle = this.fallback.start({ jobId, directory, options, onBatch, onComplete, onCancelled, onError });
          return;
        }
        onError(message.error);
      }
    });
    const startTimer = setImmediate(() => {
      if (!closed) session.start();
    });

    return {
      cancel(terminate) {
        if (closed) return;
        closed = true;
        clearImmediate(startTimer);
        if (fallbackHandle) fallbackHandle.cancel(terminate);
        else session.cancel();
      },
      getLargest(extension) {
        if (closed) return Promise.resolve([]);
        if (fallbackHandle) return fallbackHandle.getLargest(extension);
        if (!session.isComplete()) return Promise.resolve([]);
        return Promise.resolve(session.getLargest(extension));
      },
      prunePaths(paths) {
        if (closed || !paths.length) return;
        if (fallbackHandle) fallbackHandle.prunePaths(paths);
        else session.prunePaths(paths);
      },
      replaceSubtreeLargest(rootPath, largest, largestByExtension) {
        if (closed || !rootPath) return;
        if (fallbackHandle) fallbackHandle.replaceSubtreeLargest(rootPath, largest, largestByExtension);
        else session.replaceSubtreeLargest(rootPath, largest, largestByExtension);
      }
    };
  }

  createSubtreeSession(config) {
    if (this.canUsePool()) {
      return createParallelScanSession({
        pool: this.pool,
        ...config
      });
    }
    return createScanSession({
      filesystem: this.filesystem,
      ...config
    });
  }

  dispose() {
    this.pool.dispose();
  }
}

/**
 * Unified ScanService shared identically by Local standalone mode and Remote agent mode.
 * Emits 'scan:batch' and 'scan:state' events.
 */
class ScanService extends EventEmitter {
  constructor(options = {}) {
    super();
    this.filesystem = options.filesystem || new NodeFileSystem();
    this.runner = options.runner || (
      this.filesystem instanceof NodeFileSystem
        ? new ParallelScanRunner(this.filesystem)
        : new DirectScanRunner(this.filesystem)
    );
    this.defaultDirectory = options.defaultDirectory || null;
    this.rootJail = options.rootJail ? path.resolve(options.rootJail) : null;
    this.version = options.version || '1.0.0';
    this.getMemoryUsage = options.getMemoryUsage || (() => process.memoryUsage().rss);
    this.scans = new Map();
    this.nextJobId = 1;
  }

  async resolveAllowedDirectory(target) {
    let directory = validTarget(target);
    const stat = await this.filesystem.stat(directory);
    if (!stat.isDirectory()) throw new Error('Select a directory, not an individual file.');
    directory = await this.filesystem.realpath(directory);
    if (this.rootJail) {
      const jailReal = await this.filesystem.realpath(this.rootJail);
      if (!isWithinRoot(directory, jailReal)) {
        throw new Error(`Access is restricted to ${jailReal}.`);
      }
    }
    return directory;
  }

  async getInitialState() {
    let roots = await this.filesystem.roots();
    let home = this.filesystem.home();
    let directory = this.defaultDirectory || home || roots[0]?.path || process.cwd();
    if (this.rootJail) {
      const jailReal = await this.filesystem.realpath(this.rootJail);
      roots = [{ path: jailReal, name: path.basename(jailReal) || jailReal }];
      home = jailReal;
      directory = jailReal;
    } else {
      try { directory = await this.filesystem.realpath(directory); } catch {}
    }
    return {
      directory,
      home,
      roots,
      platform: process.platform,
      cpus: Math.min(32, os.cpus().length),
      version: this.version,
      hostname: os.hostname(),
      rootJail: this.rootJail
    };
  }

  async listDirectory(target) {
    const initialTarget = target || this.rootJail || this.defaultDirectory || this.filesystem.home();
    const directory = await this.resolveAllowedDirectory(initialTarget);
    const entries = await this.filesystem.listSubdirectories(directory);
    let parent = parentOf(directory);
    if (parent && this.rootJail) {
      const jailReal = await this.filesystem.realpath(this.rootJail);
      if (!isWithinRoot(parent, jailReal)) parent = null;
    }
    return { directory, parent, entries };
  }

  async listDirectoryFiles(target) {
    const directory = await this.resolveAllowedDirectory(target);
    const files = await this.filesystem.listFiles(directory);
    return { directory, files };
  }

  stopScan(jobId, terminate = false) {
    const scan = this.scans.get(jobId);
    if (!scan) return false;
    this.scans.delete(jobId);
    scan.handle.cancel(terminate);
    return true;
  }

  stopAllScans(terminate = true) {
    for (const jobId of [...this.scans.keys()]) {
      this.stopScan(jobId, terminate);
    }
  }

  async startScan(target, options = {}) {
    const directory = await this.resolveAllowedDirectory(target);
    this.stopAllScans(true);
    const jobId = this.nextJobId++;
    const scan = { jobId, directory, complete: false, handle: null };
    this.scans.set(jobId, scan);

    scan.handle = this.runner.start({
      jobId,
      directory,
      options,
      onBatch: (batch) => {
        if (!this.scans.has(jobId)) return;
        this.emit('scan:batch', batch);
      },
      onComplete: (largest) => {
        if (!this.scans.has(jobId)) return;
        scan.complete = true;
        this.emit('scan:state', { jobId, status: 'complete', directory, largest });
      },
      onCancelled: () => {
        if (!this.scans.has(jobId)) return;
        this.scans.delete(jobId);
        this.emit('scan:state', { jobId, status: 'cancelled', directory });
      },
      onError: (error) => {
        if (!this.scans.has(jobId)) return;
        this.scans.delete(jobId);
        this.emit('scan:state', { jobId, status: 'error', directory, error: String(error || 'Scan failed.') });
      }
    });

    return { jobId, directory };
  }

  async cancelScan(jobId) {
    return this.stopScan(jobId, false);
  }

  async getLargest(jobId, extension) {
    const scan = this.scans.get(jobId);
    if (!scan || !scan.complete || typeof extension !== 'string') return [];
    return scan.handle.getLargest(extension);
  }

  async scanSubtree(target, options = {}) {
    let directory;
    try {
      directory = await this.resolveAllowedDirectory(target);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        const resolved = validTarget(target);
        if (this.rootJail) {
          const jailReal = await this.filesystem.realpath(this.rootJail);
          if (!isWithinRoot(resolved, jailReal)) {
            throw new Error(`Access is restricted to ${jailReal}.`);
          }
        }
        for (const scan of this.scans.values()) {
          scan.handle.prunePaths?.([resolved]);
        }
        return { directory: resolved, missing: true, nodes: [], largest: [] };
      }
      throw error;
    }

    const nodesById = new Map();
    let sessionLargest = [];
    let fatalError = null;
    const sessionConfig = {
      jobId: 0,
      rootPath: directory,
      filesystem: this.filesystem,
      directoryConcurrency: options.directoryConcurrency,
      statConcurrency: options.statConcurrency,
      largestLimit: 100,
      onBatch: (batch) => {
        for (const record of batch.records) {
          if (record.op === 'add') {
            nodesById.set(record.node.id, {
              ...record.node,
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
              error: null,
              complete: false
            });
          } else if (record.op === 'done') {
            const existing = nodesById.get(record.node.id);
            if (existing) Object.assign(existing, record.node);
          }
        }
      },
      onComplete: (message) => {
        sessionLargest = message.largest || [];
      },
      onFatal: (message) => {
        fatalError = new Error(message.error || 'Subtree scan failed.');
      }
    };
    const session = typeof this.runner.createSubtreeSession === 'function'
      ? this.runner.createSubtreeSession(sessionConfig)
      : createScanSession(sessionConfig);

    let ok = await session.start();
    if (fatalError && nodesById.size === 0 && this.runner instanceof ParallelScanRunner) {
      this.runner.workersSupported = false;
      this.runner.pool.dispose();
      fatalError = null;
      const fallbackSession = createScanSession(sessionConfig);
      ok = await fallbackSession.start();
      if (fatalError) throw fatalError;
      if (!ok) throw new Error('Subtree scan did not complete.');
      const fallbackLargestByExtension = fallbackSession.getAllLargestByExtension();
      for (const scan of this.scans.values()) {
        scan.handle.replaceSubtreeLargest?.(directory, sessionLargest, fallbackLargestByExtension);
      }
      return {
        directory,
        missing: false,
        nodes: [...nodesById.values()],
        largest: sessionLargest
      };
    }
    if (fatalError) throw fatalError;
    if (!ok) throw new Error('Subtree scan did not complete.');

    const largestByExtension = session.getAllLargestByExtension();
    for (const scan of this.scans.values()) {
      scan.handle.replaceSubtreeLargest?.(directory, sessionLargest, largestByExtension);
    }

    return {
      directory,
      missing: false,
      nodes: [...nodesById.values()],
      largest: sessionLargest
    };
  }

  async deletePaths(rawPaths) {
    if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
      throw new Error('At least one path is required to delete.');
    }
    const validated = rawPaths.map((target) => validTarget(target));
    const canonical = pruneNestedPaths(validated);
    const jailReal = this.rootJail ? await this.filesystem.realpath(this.rootJail) : null;
    const deleted = [];
    const failed = [];

    for (const target of canonical) {
      try {
        if (isFilesystemRoot(target)) {
          throw new Error('Refusing to delete a filesystem root.');
        }
        if (jailReal) {
          const parentReal = await this.filesystem.realpath(path.dirname(target));
          const resolvedInJail = path.join(parentReal, path.basename(target));
          if (!isWithinRoot(resolvedInJail, jailReal) || path.resolve(resolvedInJail) === path.resolve(jailReal)) {
            throw new Error(`Deletion is restricted to items inside ${jailReal}.`);
          }
        }
        await this.filesystem.remove(target);
        deleted.push(target);
      } catch (error) {
        failed.push({ path: target, error: error.message || String(error) });
      }
    }

    if (deleted.length) {
      for (const scan of this.scans.values()) {
        scan.handle.prunePaths?.(deleted);
      }
    }
    return { deleted, failed };
  }

  async getMetrics() {
    return { memory: this.getMemoryUsage() };
  }

  dispose() {
    this.stopAllScans(true);
    this.runner.dispose?.();
    this.removeAllListeners();
  }
}

module.exports = {
  ScanService,
  ParallelScanRunner,
  WorkerScanRunner,
  DirectScanRunner
};
