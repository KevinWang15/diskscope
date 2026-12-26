'use strict';

const { EventEmitter } = require('node:events');
const os = require('node:os');
const { ScanService } = require('../core/scan-service');
const { NodeFileSystem } = require('../core/filesystem');
const { generateEphemeralIdentity } = require('../remote/x509');
const { encodeClientPin, decodeConnectionBundle } = require('../remote/bundle');
const { RemoteScanClient } = require('../remote/client');

/**
 * Coordinates the desktop app's unified backend: switches seamlessly between
 * the local ScanService (standalone mode) and RemoteScanClient (client-server
 * mTLS mode), exposing one identical API to Electron IPC.
 */
class SessionManager extends EventEmitter {
  constructor({ defaultDirectory, version, getMemoryUsage, screenshotMode = false }) {
    super();
    this.screenshotMode = Boolean(screenshotMode);
    this.filesystem = new NodeFileSystem();
    this.localBackend = new ScanService({
      filesystem: this.filesystem,
      defaultDirectory,
      version,
      getMemoryUsage
    });
    this.remoteBackend = null;
    this.pendingIdentity = null;

    this.localBackend.on('scan:batch', (batch) => {
      if (!this.remoteBackend) this.emit('scan:batch', batch);
    });
    this.localBackend.on('scan:state', (payload) => {
      if (!this.remoteBackend) this.emit('scan:state', payload);
    });
  }

  get activeBackend() {
    return this.remoteBackend || this.localBackend;
  }

  isRemote() {
    return Boolean(this.remoteBackend);
  }

  getConnectionInfo() {
    if (this.remoteBackend) return this.remoteBackend.getConnectionInfo();
    return {
      mode: 'local',
      hostname: os.hostname(),
      platform: process.platform
    };
  }

  async getInitialState() {
    const base = await this.activeBackend.getInitialState();
    return {
      ...base,
      mode: this.isRemote() ? 'remote' : 'local',
      connection: this.getConnectionInfo(),
      screenshotMode: this.screenshotMode
    };
  }

  listDirectory(directory) {
    return this.activeBackend.listDirectory(directory);
  }

  listDirectoryFiles(directory) {
    return this.activeBackend.listDirectoryFiles(directory);
  }

  deletePaths(paths) {
    return this.activeBackend.deletePaths(paths);
  }

  startScan(directory, options) {
    return this.activeBackend.startScan(directory, options);
  }

  cancelScan(jobId) {
    return this.activeBackend.cancelScan(jobId);
  }

  getLargest(jobId, extension) {
    return this.activeBackend.getLargest(jobId, extension);
  }

  scanSubtree(directory, options) {
    return this.activeBackend.scanSubtree(directory, options);
  }

  getMetrics() {
    return this.activeBackend.getMetrics();
  }

  stopAllScans(terminate = true) {
    this.localBackend.stopAllScans(terminate);
    this.remoteBackend?.stopAllScans(terminate);
  }

  prepareRemoteConnect(regenerate = false) {
    if (regenerate || !this.pendingIdentity) {
      this.pendingIdentity = generateEphemeralIdentity({
        role: 'client',
        commonName: `DiskScope Desktop (${os.hostname()})`
      });
    }
    return {
      clientPin: encodeClientPin(this.pendingIdentity.fingerprintBytes),
      fingerprintHex: this.pendingIdentity.fingerprintHex,
      expiresAt: this.pendingIdentity.notAfter
    };
  }

  inspectBundle(bundleString) {
    try {
      const bundle = decodeConnectionBundle(bundleString);
      const activeClientPin = this.pendingIdentity
        ? encodeClientPin(this.pendingIdentity.fingerprintBytes)
        : null;
      const clientKeyMismatch = Boolean(
        bundle.expectedClientPin &&
        activeClientPin &&
        bundle.expectedClientPin !== activeClientPin
      );
      return {
        ok: true,
        preview: {
          hosts: bundle.hosts,
          port: bundle.port,
          hostname: bundle.hostname,
          platform: bundle.platform,
          fingerprintHex: bundle.fingerprintHex,
          rootJail: bundle.rootJail,
          expectedClientPin: bundle.expectedClientPin,
          activeClientPin,
          clientKeyMismatch
        }
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  async connectRemote(bundleString) {
    if (!this.pendingIdentity) {
      throw new Error('Open the Connect dialog first so a Client Key is generated for this session.');
    }
    const clientIdentity = this.pendingIdentity;
    const client = await RemoteScanClient.connect({
      bundleString,
      clientIdentity,
      timeoutMs: 10000
    });

    // Replace any previous local scans or remote connection cleanly.
    this.localBackend.stopAllScans(true);
    if (this.remoteBackend) {
      this.remoteBackend.dispose();
      this.remoteBackend = null;
    }

    this.remoteBackend = client;
    // Rotate pending identity so future Connect dialogs generate a fresh keypair.
    this.pendingIdentity = null;

    client.on('scan:batch', (batch) => {
      if (this.remoteBackend === client) this.emit('scan:batch', batch);
    });
    client.on('scan:state', (payload) => {
      if (this.remoteBackend === client) this.emit('scan:state', payload);
    });
    client.on('disconnect', ({ reason }) => {
      if (this.remoteBackend !== client) return;
      this.remoteBackend = null;
      this.emit('connection:state', {
        status: 'disconnected',
        reason,
        connection: this.getConnectionInfo()
      });
    });

    const initialState = await this.getInitialState();
    const connection = this.getConnectionInfo();
    this.emit('connection:state', { status: 'connected', connection });
    return { initialState, connection };
  }

  async disconnectRemote() {
    if (this.remoteBackend) {
      const old = this.remoteBackend;
      this.remoteBackend = null;
      old.dispose();
    }
    const initialState = await this.getInitialState();
    const connection = this.getConnectionInfo();
    this.emit('connection:state', { status: 'local', connection });
    return { initialState, connection };
  }

  dispose() {
    this.localBackend.dispose();
    if (this.remoteBackend) {
      this.remoteBackend.dispose();
      this.remoteBackend = null;
    }
    this.pendingIdentity = null;
    this.removeAllListeners();
  }
}

module.exports = {
  SessionManager
};
