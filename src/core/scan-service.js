'use strict';

const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const {
  NodeFileSystem,
  validTarget,
  isWithinRoot,
  parentOf
} = require('./filesystem');
const { createScanSession } = require('./scanner-engine');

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
    session.start();

    return {
      cancel() {
        if (closed) return;
        closed = true;
        session.cancel();
      },
      getLargest(extension) {
        if (closed || !session.isComplete()) return Promise.resolve([]);
        return Promise.resolve(session.getLargest(extension));
      }
    };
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
    this.runner = options.runner || new DirectScanRunner(this.filesystem);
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

  async getMetrics() {
    return { memory: this.getMemoryUsage() };
  }

  dispose() {
    this.stopAllScans(true);
    this.removeAllListeners();
  }
}

module.exports = {
  ScanService,
  WorkerScanRunner,
  DirectScanRunner
};
