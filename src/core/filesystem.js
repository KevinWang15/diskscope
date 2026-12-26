'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

class FileSystem {
  async readdir() { throw new Error('FileSystem.readdir is not implemented'); }
  async stat() { throw new Error('FileSystem.stat is not implemented'); }
  async realpath() { throw new Error('FileSystem.realpath is not implemented'); }
  async roots() { throw new Error('FileSystem.roots is not implemented'); }
  home() { throw new Error('FileSystem.home is not implemented'); }
}

class NodeFileSystem extends FileSystem {
  constructor() {
    super();
    this.promises = fs.promises;
  }

  readdir(directory) {
    return this.promises.readdir(directory, { withFileTypes: true });
  }

  async stat(target) {
    const stat = await this.promises.stat(target, { bigint: true });
    return {
      dev: String(stat.dev),
      ino: String(stat.ino),
      size: Number(stat.size),
      blocks: Number(stat.blocks),
      mtimeMs: Number(stat.mtimeMs),
      isFile: () => stat.isFile(),
      isDirectory: () => stat.isDirectory()
    };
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
  FileSystem,
  NodeFileSystem,
  validTarget,
  isWithinRoot,
  parentOf,
  extensionOf,
  allocatedSize,
  directoryName,
  joinPath
};
