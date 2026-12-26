'use strict';

const {
  EMPTY_EXTENSION,
  NodeFileSystem,
  extensionOf,
  allocatedSize,
  directoryName,
  joinPath
} = require('./filesystem');

function isPathInsideOrEqual(filePath, target) {
  if (filePath === target) return true;
  if (target.endsWith('/') || target.endsWith('\\')) return filePath.startsWith(target);
  return filePath.startsWith(`${target}/`) || filePath.startsWith(`${target}\\`);
}

function makeLimiter(maximum, isCancelled) {
  let active = 0;
  const waiting = [];
  let head = 0;
  const release = () => {
    active -= 1;
    if (head < waiting.length) {
      const next = waiting[head];
      waiting[head] = undefined;
      head += 1;
      if (head > 1024 && head * 2 >= waiting.length) {
        waiting.splice(0, head);
        head = 0;
      }
      next();
    }
  };
  return async function limited(operation) {
    if (active >= maximum) await new Promise((resolve) => waiting.push(resolve));
    active += 1;
    try {
      if (isCancelled()) return undefined;
      return await operation();
    } finally {
      release();
    }
  };
}

function createScanSession(options) {
  const filesystem = options.filesystem || new NodeFileSystem();
  const jobId = options.jobId;
  const rootPath = options.rootPath;
  const directoryLimit = Math.max(1, Math.min(64, options.directoryConcurrency || 32));
  const statLimit = Math.max(4, Math.min(256, options.statConcurrency || 128));
  const largestLimit = Math.max(1, Math.min(500, options.largestLimit || 100));
  const statFn = typeof filesystem.lstat === 'function'
    ? (target) => filesystem.lstat(target)
    : (target) => filesystem.stat(target);
  const onBatch = options.onBatch || (() => {});
  const onComplete = options.onComplete || (() => {});
  const onCancelled = options.onCancelled || (() => {});
  const onFatal = options.onFatal || (() => {});

  let cancelled = false;
  let nextId = 1;
  let records = [];
  let flushTimer = null;
  let largest = [];
  const largestByExtension = new Map();
  const seenFiles = new Set();
  const seenDirectories = new Map();
  let rootDevice = null;
  let scanComplete = false;
  let totalLogical = 0;
  let totalPhysical = 0;
  let totalFiles = 0;
  let totalDirectories = 0;
  let totalErrors = 0;

  const limitDirectory = makeLimiter(directoryLimit, () => cancelled);
  const limitStat = makeLimiter(statLimit, () => cancelled);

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

  function queue(record) {
    if (cancelled) return;
    records.push(record);
    if (records.length >= 400) flush();
    else if (!flushTimer) flushTimer = setTimeout(flush, 60);
  }

  function addDirectory(parentId, target, name, depth) {
    const node = {
      id: nextId++,
      parentId,
      path: target,
      name,
      depth,
      complete: false
    };
    totalDirectories += 1;
    queue({ op: 'add', node });
    return node;
  }

  function insertBySize(files, file) {
    if (files.length >= largestLimit && file.logical <= files[files.length - 1].logical) return;
    let low = 0;
    let high = files.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (files[middle].logical >= file.logical) low = middle + 1;
      else high = middle;
    }
    files.splice(low, 0, file);
    if (files.length > largestLimit) files.pop();
  }

  function rememberFile(target, name, logical, physical, modified, created, ext) {
    const needsGlobal = largest.length < largestLimit || logical > largest[largest.length - 1].logical;
    let files = largestByExtension.get(ext);
    const needsExt = !files || files.length < largestLimit || logical > files[files.length - 1].logical;
    if (!needsGlobal && !needsExt) return;
    const file = { path: target, name, logical, physical, modified, created, extension: ext };
    if (needsGlobal) insertBySize(largest, file);
    if (needsExt) {
      if (!files) {
        files = [];
        largestByExtension.set(ext, files);
      }
      insertBySize(files, file);
    }
  }

  function addExtension(groups, extension, logical, physical) {
    const key = extension || EMPTY_EXTENSION;
    let group = groups.get(key);
    if (!group) {
      group = { extension: key, logical: 0, physical: 0, count: 0 };
      groups.set(key, group);
    }
    group.logical += logical;
    group.physical += physical;
    group.count += 1;
  }

  function dominantFrom(groups, metric) {
    let result = { extension: EMPTY_EXTENSION, logical: 0, physical: 0 };
    for (const group of groups.values()) {
      if (group[metric] > result[metric]) result = { ...group };
    }
    return result;
  }

  async function inspectFile(parent, entry) {
    const target = joinPath(parent, entry.name);
    const stat = await limitStat(() => statFn(target));
    if (!stat || cancelled || !stat.isFile()) {
      if (stat && stat.isDirectory()) return { directory: entry };
      return null;
    }
    if ((stat.nlink === undefined || stat.nlink > 1) && stat.ino !== '0') {
      const identity = `${stat.dev}:${stat.ino}`;
      if (seenFiles.has(identity)) return null;
      seenFiles.add(identity);
    }
    const logical = Number.isFinite(stat.size) ? stat.size : 0;
    const physical = allocatedSize(stat, logical);
    totalLogical += logical;
    totalPhysical += physical;
    totalFiles += 1;
    const modified = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
    const created = Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : 0;
    const extension = extensionOf(entry.name);
    rememberFile(target, entry.name, logical, physical, modified, created, extension || EMPTY_EXTENSION);
    return { logical, physical, modified, created, extension };
  }

  function finishEmptyDirectory(node, details = {}) {
    queue({
      op: 'done',
      node: {
        id: node.id, logical: 0, physical: 0, ownLogical: 0, ownPhysical: 0,
        ownFileCount: 0, fileCount: 0, directoryCount: 0, extensions: [],
        dominantExtension: EMPTY_EXTENSION, dominantLogical: 0, dominantPhysical: 0,
        lastModified: details.lastModified || 0, created: details.created || 0,
        error: details.error || null, complete: true,
        ...details
      }
    });
    return { logical: 0, physical: 0, fileCount: 0, directoryCount: 0, lastModified: details.lastModified || 0, dominant: null, errors: details.error ? 1 : 0 };
  }

  async function scanDirectory(node) {
    if (cancelled) return null;
    const ownGroups = new Map();
    let ownLogical = 0;
    let ownPhysical = 0;
    let ownFiles = 0;
    let lastModified = 0;
    let created = 0;
    let errors = 0;
    let entries;

    try {
      const stat = await limitStat(() => statFn(node.path));
      if (Number.isFinite(stat.mtimeMs)) lastModified = stat.mtimeMs;
      if (Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0) created = stat.birthtimeMs;
      if (rootDevice === null) rootDevice = stat.dev;
      if (node.parentId !== null && stat.dev !== rootDevice) return finishEmptyDirectory(node, { mounted: true, lastModified, created });
      if (stat.ino !== '0') {
        const identity = `${stat.dev}:${stat.ino}`;
        const existing = seenDirectories.get(identity);
        if (existing && existing !== node.path) return finishEmptyDirectory(node, { aliasOf: existing, lastModified, created });
        seenDirectories.set(identity, node.path);
      }
      entries = await limitDirectory(() => filesystem.readdir(node.path));
    } catch (error) {
      totalErrors += 1;
      return finishEmptyDirectory(node, { error: error.message, lastModified, created });
    }
    if (!entries || cancelled) return null;

    const candidates = [];
    const childEntries = [];
    for (const entry of entries) {
      if (cancelled) return null;
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) childEntries.push(entry);
        else candidates.push(entry);
      } catch {
        totalErrors += 1;
        errors += 1;
      }
    }

    // Pipeline known subdirectories immediately in parallel with inspecting files!
    const knownChildren = childEntries.map((entry) => addDirectory(node.id, joinPath(node.path, entry.name), entry.name, node.depth + 1));
    const knownChildPromise = Promise.all(knownChildren.map((child) => scanDirectory(child)));
    const inspected = await Promise.all(candidates.map((entry) => inspectFile(node.path, entry).catch(() => {
      totalErrors += 1;
      errors += 1;
      return null;
    })));
    const lateChildren = [];
    for (let index = 0; index < inspected.length; index += 1) {
      const file = inspected[index];
      if (!file) continue;
      if (file.directory) {
        lateChildren.push(addDirectory(node.id, joinPath(node.path, file.directory.name), file.directory.name, node.depth + 1));
        continue;
      }
      ownLogical += file.logical;
      ownPhysical += file.physical;
      ownFiles += 1;
      lastModified = Math.max(lastModified, file.modified);
      addExtension(ownGroups, file.extension, file.logical, file.physical);
    }

    const [knownSummaries, lateSummaries] = await Promise.all([
      knownChildPromise,
      lateChildren.length ? Promise.all(lateChildren.map((child) => scanDirectory(child))) : Promise.resolve([])
    ]);
    if (cancelled) return null;

    let logical = ownLogical;
    let physical = ownPhysical;
    let fileCount = ownFiles;
    let directoryCount = knownChildren.length + lateChildren.length;
    let dominant = dominantFrom(ownGroups, 'logical');
    let dominantPhysical = dominant.physical;
    const summaries = lateSummaries.length ? [...knownSummaries, ...lateSummaries] : knownSummaries;
    for (const summary of summaries) {
      if (!summary) continue;
      logical += summary.logical;
      physical += summary.physical;
      fileCount += summary.fileCount;
      directoryCount += summary.directoryCount;
      lastModified = Math.max(lastModified, summary.lastModified || 0);
      errors += summary.errors;
      if (summary.dominant && summary.dominant.logical > dominant.logical) {
        dominant = summary.dominant;
        dominantPhysical = summary.dominant.physical;
      }
    }

    const summary = {
      logical, physical, fileCount, directoryCount, lastModified,
      dominant: { extension: dominant.extension, logical: dominant.logical, physical: dominantPhysical },
      errors
    };
    queue({
      op: 'done',
      node: {
        id: node.id,
        logical, physical, ownLogical, ownPhysical,
        ownFileCount: ownFiles,
        fileCount, directoryCount,
        extensions: [...ownGroups.values()],
        dominantExtension: dominant.extension,
        dominantLogical: dominant.logical,
        dominantPhysical,
        lastModified,
        created,
        error: errors ? `${errors} unreadable entr${errors === 1 ? 'y' : 'ies'}` : null,
        complete: true
      }
    });
    return summary;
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
      insertBySize(largest, file);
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
          insertBySize(list, file);
        }
      }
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
    onCancelled({ type: 'cancelled', jobId });
  }

  function getLargest(extension) {
    if (!scanComplete || typeof extension !== 'string') return [];
    return largestByExtension.get(extension) || [];
  }

  async function start() {
    try {
      const root = addDirectory(null, rootPath, directoryName(rootPath), 0);
      await scanDirectory(root);
      if (cancelled) return false;
      flush();
      scanComplete = true;
      onComplete({ type: 'complete', jobId, largest });
      return true;
    } catch (error) {
      if (!cancelled) {
        flush();
        onFatal({ type: 'fatal', jobId, error: error.stack || error.message });
      }
      return false;
    }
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
  EMPTY_EXTENSION,
  createScanSession
};
