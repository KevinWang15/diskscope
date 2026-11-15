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
  extensionOf,
  allocatedSize,
  directoryName,
  joinPath
};
