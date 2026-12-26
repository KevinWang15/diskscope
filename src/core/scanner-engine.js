'use strict';

const {
  NodeFileSystem,
  extensionOf,
  allocatedSize,
  directoryName,
  joinPath
} = require('./filesystem');

const EMPTY_EXTENSION = '(no extension)';

function makeLimiter(maximum, isCancelled) {
  let active = 0;
  const waiting = [];
  const release = () => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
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
  const directoryLimit = Math.max(1, Math.min(32, options.directoryConcurrency || 16));
  const statLimit = Math.max(4, Math.min(128, options.statConcurrency || 64));
  const largestLimit = Math.max(1, Math.min(500, options.largestLimit || 100));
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
    if (records.length >= 80) flush();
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
    if (files.length && file.logical < files[files.length - 1].logical && files.length >= largestLimit) return;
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

  function rememberFile(file) {
    insertBySize(largest, file);
    let files = largestByExtension.get(file.extension);
    if (!files) {
      files = [];
      largestByExtension.set(file.extension, files);
    }
    insertBySize(files, file);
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
    const stat = await limitStat(() => filesystem.stat(target));
    if (!stat || cancelled || !stat.isFile()) {
      if (stat && stat.isDirectory()) return { directory: entry };
      return null;
    }
    const identity = `${stat.dev}:${stat.ino}`;
    if (stat.ino !== '0' && seenFiles.has(identity)) return null;
    if (stat.ino !== '0') seenFiles.add(identity);
    const logical = Number.isFinite(stat.size) ? stat.size : 0;
    const physical = allocatedSize(stat, logical);
    totalLogical += logical;
    totalPhysical += physical;
    totalFiles += 1;
    const modified = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
    const extension = extensionOf(entry.name);
    rememberFile({ path: target, name: entry.name, logical, physical, modified, extension: extension || EMPTY_EXTENSION });
    return { logical, physical, modified, extension };
  }

  function finishEmptyDirectory(node, details = {}) {
    queue({
      op: 'done',
      node: {
        id: node.id, logical: 0, physical: 0, ownLogical: 0, ownPhysical: 0,
        ownFileCount: 0, fileCount: 0, directoryCount: 0, extensions: [],
        dominantExtension: EMPTY_EXTENSION, dominantLogical: 0, dominantPhysical: 0,
        lastModified: 0, error: details.error || null, complete: true,
        ...details
      }
    });
    return { logical: 0, physical: 0, fileCount: 0, directoryCount: 0, dominant: null, errors: details.error ? 1 : 0 };
  }

  async function scanDirectory(node) {
    if (cancelled) return null;
    const ownGroups = new Map();
    let ownLogical = 0;
    let ownPhysical = 0;
    let ownFiles = 0;
    let lastModified = 0;
    let errors = 0;
    let entries;

    try {
      const stat = await limitStat(() => filesystem.stat(node.path));
      if (rootDevice === null) rootDevice = stat.dev;
      if (node.parentId !== null && stat.dev !== rootDevice) return finishEmptyDirectory(node, { mounted: true });
      if (stat.ino !== '0') {
        const identity = `${stat.dev}:${stat.ino}`;
        const existing = seenDirectories.get(identity);
        if (existing && existing !== node.path) return finishEmptyDirectory(node, { aliasOf: existing });
        seenDirectories.set(identity, node.path);
      }
      entries = await limitDirectory(() => filesystem.readdir(node.path));
    } catch (error) {
      totalErrors += 1;
      return finishEmptyDirectory(node, { error: error.message });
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

    const inspected = await Promise.all(candidates.map((entry) => inspectFile(node.path, entry).catch(() => {
      totalErrors += 1;
      errors += 1;
      return null;
    })));
    for (let index = 0; index < inspected.length; index += 1) {
      const file = inspected[index];
      if (!file) continue;
      if (file.directory) {
        childEntries.push(file.directory);
        continue;
      }
      ownLogical += file.logical;
      ownPhysical += file.physical;
      ownFiles += 1;
      lastModified = Math.max(lastModified, file.modified);
      addExtension(ownGroups, file.extension, file.logical, file.physical);
    }

    childEntries.sort((left, right) => left.name.localeCompare(right.name));
    const children = childEntries.map((entry) => addDirectory(node.id, joinPath(node.path, entry.name), entry.name, node.depth + 1));
    const summaries = await Promise.all(children.map((child) => scanDirectory(child)));
    if (cancelled) return null;

    let logical = ownLogical;
    let physical = ownPhysical;
    let fileCount = ownFiles;
    let directoryCount = children.length;
    let dominant = dominantFrom(ownGroups, 'logical');
    let dominantPhysical = dominant.physical;
    for (const summary of summaries) {
      if (!summary) continue;
      logical += summary.logical;
      physical += summary.physical;
      fileCount += summary.fileCount;
      directoryCount += summary.directoryCount;
      errors += summary.errors;
      if (summary.dominant && summary.dominant.logical > dominant.logical) {
        dominant = summary.dominant;
        dominantPhysical = summary.dominant.physical;
      }
    }

    const summary = {
      logical, physical, fileCount, directoryCount,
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
        error: errors ? `${errors} unreadable entr${errors === 1 ? 'y' : 'ies'}` : null,
        complete: true
      }
    });
    return summary;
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
    isComplete: () => scanComplete,
    isCancelled: () => cancelled
  };
}

module.exports = {
  EMPTY_EXTENSION,
  createScanSession
};
