'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const {
  NodeFileSystem,
  extensionOf,
  allocatedSize,
  directoryName,
  joinPath
} = require('./filesystem');

const filesystem = new NodeFileSystem();
const jobId = workerData.jobId;
const rootPath = workerData.rootPath;
const directoryLimit = workerData.directoryConcurrency || 16;
const statLimit = workerData.statConcurrency || 64;
const largestLimit = workerData.largestLimit || 100;
const emptyExtension = '(no extension)';
let cancelled = false;
let nextId = 1;
let records = [];
let flushTimer = null;
let largest = [];
let totalLogical = 0;
let totalPhysical = 0;
let totalFiles = 0;
let totalDirectories = 0;
let totalErrors = 0;

function makeLimiter(maximum) {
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
      if (cancelled) return undefined;
      return await operation();
    } finally {
      release();
    }
  };
}

const limitDirectory = makeLimiter(directoryLimit);
const limitStat = makeLimiter(statLimit);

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
  parentPort.postMessage({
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

function rememberFile(file) {
  if (largest.length && file.logical < largest[largest.length - 1].logical && largest.length >= largestLimit) return;
  let low = 0;
  let high = largest.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (largest[middle].logical >= file.logical) low = middle + 1;
    else high = middle;
  }
  largest.splice(low, 0, file);
  if (largest.length > largestLimit) largest.pop();
}

function addExtension(groups, extension, logical, physical) {
  const key = extension || emptyExtension;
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
  let result = { extension: emptyExtension, logical: 0, physical: 0 };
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
  const logical = Number.isFinite(stat.size) ? stat.size : 0;
  const physical = allocatedSize(stat, logical);
  totalLogical += logical;
  totalPhysical += physical;
  totalFiles += 1;
  const modified = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
  rememberFile({ path: target, name: entry.name, logical, physical, modified, extension: extensionOf(entry.name) || emptyExtension });
  return { logical, physical, modified, extension: extensionOf(entry.name) };
}

async function scanDirectory(node) {
  if (cancelled) return null;
  const ownGroups = new Map();
  const childDirectories = [];
  let ownLogical = 0;
  let ownPhysical = 0;
  let ownFiles = 0;
  let lastModified = 0;
  let errors = 0;
  let entries;

  try {
    entries = await limitDirectory(() => filesystem.readdir(node.path));
  } catch (error) {
    totalErrors += 1;
    errors = 1;
    queue({
      op: 'done',
      node: {
        id: node.id, logical: 0, physical: 0, ownLogical: 0, ownPhysical: 0,
        ownFileCount: 0, fileCount: 0, directoryCount: 0, extensions: [],
        dominantExtension: emptyExtension, dominantLogical: 0, dominantPhysical: 0,
        lastModified: 0, error: error.message, complete: true
      }
    });
    return { logical: 0, physical: 0, fileCount: 0, directoryCount: 0, dominant: null, errors };
  }
  if (!entries || cancelled) return null;

  const candidates = [];
  const childEntries = [];
  for (const entry of entries) {
    if (cancelled) return null;
    try {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) childEntries.push(entry);
      else if (entry.isFile()) candidates.push(entry);
      else candidates.push(entry);
    } catch (error) {
      totalErrors += 1;
      errors += 1;
    }
  }

  const inspected = await Promise.all(candidates.map((entry) => inspectFile(node.path, entry).catch((error) => {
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

parentPort.on('message', (message) => {
  if (message.type !== 'cancel' || message.jobId !== jobId || cancelled) return;
  cancelled = true;
  records = [];
  if (flushTimer) clearTimeout(flushTimer);
  parentPort.postMessage({ type: 'cancelled', jobId });
});

(async () => {
  try {
    const root = addDirectory(null, rootPath, directoryName(rootPath), 0);
    await scanDirectory(root);
    if (cancelled) return;
    flush();
    parentPort.postMessage({ type: 'complete', jobId, largest });
  } catch (error) {
    if (!cancelled) {
      flush();
      parentPort.postMessage({ type: 'fatal', jobId, error: error.stack || error.message });
    }
  } finally {
    parentPort.close();
  }
})();
