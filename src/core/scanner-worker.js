'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { createScanSession } = require('./scanner-engine');

const session = createScanSession({
  jobId: workerData.jobId,
  rootPath: workerData.rootPath,
  directoryConcurrency: workerData.directoryConcurrency,
  statConcurrency: workerData.statConcurrency,
  largestLimit: workerData.largestLimit,
  onBatch: (message) => parentPort.postMessage(message),
  onComplete: (message) => parentPort.postMessage(message),
  onCancelled: (message) => parentPort.postMessage(message),
  onFatal: (message) => parentPort.postMessage(message)
});

parentPort.on('message', (message) => {
  if (message.jobId !== workerData.jobId || session.isCancelled()) return;
  if (message.type === 'largest' && session.isComplete()) {
    parentPort.postMessage({
      type: 'largest',
      jobId: workerData.jobId,
      requestId: message.requestId,
      extension: message.extension,
      largest: session.getLargest(message.extension)
    });
    return;
  }
  if (message.type === 'prune') {
    session.prunePaths(message.paths);
    return;
  }
  if (message.type === 'replace-subtree') {
    session.replaceSubtreeLargest(message.rootPath, message.largest, message.largestByExtension);
    return;
  }
  if (message.type === 'cancel') session.cancel();
});

session.start().finally(() => {
  if (!session.isComplete()) parentPort.close();
});
