'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const EMPTY_EXTENSION = '(no extension)';

class NodeFileSystem {
  constructor() {
    this.promises = fs.promises;
  }

  readdir(directory) {
    return this.promises.readdir(directory, { withFileTypes: true });
  }

  async stat(target) {
    const stat = await this.promises.stat(target, { bigint: true });
    const mtimeMs = Number(stat.mtimeMs);
    const birthtimeMs = Number(stat.birthtimeMs);
    return {
      dev: String(stat.dev),
      ino: String(stat.ino),
      nlink: Number(stat.nlink),
      size: Number(stat.size),
      blocks: Number(stat.blocks),
      mtimeMs: Number.isFinite(mtimeMs) ? mtimeMs : 0,
      birthtimeMs: Number.isFinite(birthtimeMs) && birthtimeMs > 0 ? birthtimeMs : 0,
      isFile: () => stat.isFile(),
      isDirectory: () => stat.isDirectory()
    };
  }

  async lstat(target) {
    const stat = await this.promises.lstat(target);
    let dev = String(stat.dev);
    let ino = String(stat.ino);
    if (stat.ino > Number.MAX_SAFE_INTEGER) {
      const big = await this.promises.lstat(target, { bigint: true });
      dev = String(big.dev);
      ino = String(big.ino);
    }
    const mtimeMs = Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : 0;
    const birthtimeMs = Number.isFinite(stat.birthtimeMs) && stat.birthtimeMs > 0 ? stat.birthtimeMs : 0;
    return {
      dev,
      ino,
      nlink: Number.isFinite(stat.nlink) ? stat.nlink : 1,
      size: Number.isFinite(stat.size) ? stat.size : 0,
      blocks: stat.blocks,
      mtimeMs,
      birthtimeMs,
      isFile: () => stat.isFile(),
      isDirectory: () => stat.isDirectory()
    };
  }

  remove(target) {
    return this.promises.rm(target, { recursive: true, force: false });
  }

  realpath(target) {
    return this.promises.realpath(target);
  }

  home() {
    return os.homedir();
  }

  async roots() {
    if (process.platform !== 'win32') {
      const roots = [{ path: path.parse(process.cwd()).root, name: 'Filesystem' }];
      const home = this.home();
      if (home && home !== roots[0].path) roots.push({ path: home, name: 'Home' });
      return roots;
    }

    const checks = [];
    for (let letter = 65; letter <= 90; letter += 1) {
      const root = `${String.fromCharCode(letter)}:\\`;
      checks.push(this.promises.access(root, fs.constants.R_OK).then(() => ({
        path: root,
        name: `Local disk (${root.slice(0, 2)})`
      })).catch(() => null));
    }
    return (await Promise.all(checks)).filter(Boolean);
  }

  async listSubdirectories(directory) {
    const entries = await this.readdir(directory);
    const directories = [];
    for (const entry of entries) {
      try {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          directories.push({ name: entry.name, path: joinPath(directory, entry.name) });
        }
      } catch { /* Skip unreadable dirent metadata. */ }
    }
    directories.sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
    return directories;
  }

  async listFiles(directory) {
    const entries = await this.readdir(directory);
    const candidates = [];
    for (const entry of entries) {
      try {
        if (entry.isSymbolicLink() || entry.isDirectory()) continue;
        candidates.push(entry);
      } catch { /* Skip unreadable dirent metadata. */ }
    }
    const files = [];
    const seen = new Set();
    const concurrency = 32;
    let cursor = 0;
    const worker = async () => {
      while (cursor < candidates.length) {
        const entry = candidates[cursor++];
        const target = joinPath(directory, entry.name);
        try {
          const stat = await this.stat(target);
          if (!stat.isFile()) continue;
          const identity = `${stat.dev}:${stat.ino}`;
          if (stat.ino !== '0' && seen.has(identity)) continue;
          if (stat.ino !== '0') seen.add(identity);
          const logical = Number.isFinite(stat.size) ? stat.size : 0;
          const physical = allocatedSize(stat, logical);
          files.push({
            path: target,
            name: entry.name,
            logical,
            physical,
            modified: stat.mtimeMs || 0,
            created: stat.birthtimeMs || 0,
            extension: extensionOf(entry.name) || EMPTY_EXTENSION
          });
        } catch { /* Skip unreadable individual files. */ }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, worker));
    return files;
  }
}

function validTarget(target) {
  if (typeof target !== 'string' || !target.trim() || target.includes('\0') || target.length > 32767) {
    throw new Error('A valid filesystem path is required.');
  }
  return path.resolve(target);
}

function isWithinRoot(targetPath, rootPath) {
  if (!rootPath) return true;
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(rootPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function isFilesystemRoot(targetPath) {
  const resolved = path.resolve(targetPath);
  return path.parse(resolved).root === resolved;
}

function pruneNestedPaths(paths) {
  const unique = [...new Set(paths.map((p) => path.resolve(p)))];
  unique.sort((a, b) => a.length - b.length || a.localeCompare(b));
  const kept = [];
  for (const candidate of unique) {
    const covered = kept.some((ancestor) => {
      const rel = path.relative(ancestor, candidate);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
    if (!covered) kept.push(candidate);
  }
  return kept;
}

function parentOf(directory) {
  if (!directory) return null;
  const resolved = path.resolve(directory);
  const parent = path.dirname(resolved);
  return parent && parent !== resolved ? parent : null;
}

function extensionOf(filename) {
  const extension = path.extname(filename);
  if (!extension || extension === '.' || extension === filename) return '';
  return extension.slice(1).toLocaleLowerCase('en-US');
}

function allocatedSize(stat, logicalSize) {
  return Number.isFinite(stat.blocks) && stat.blocks >= 0
    ? stat.blocks * 512
    : logicalSize;
}

function directoryName(directory) {
  return path.basename(directory) || directory;
}

function joinPath(parent, name) {
  return path.join(parent, name);
}

module.exports = {
  EMPTY_EXTENSION,
  NodeFileSystem,
  validTarget,
  isWithinRoot,
  isFilesystemRoot,
  pruneNestedPaths,
  parentOf,
  extensionOf,
  allocatedSize,
  directoryName,
  joinPath
};
