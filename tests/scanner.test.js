'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const { extensionOf, allocatedSize, NodeFileSystem } = require('../src/core/filesystem');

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
  assert.equal(extensionLargest.length, 1);
  assert.equal(extensionLargest[0].logical, 160);
  assert.equal(extensionLargest[0].extension, 'zip');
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
