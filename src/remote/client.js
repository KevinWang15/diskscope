'use strict';

const { EventEmitter } = require('node:events');
const { decodeConnectionBundle, encodeClientPin, shortClientPin } = require('./bundle');
const { createJsonLineTransport } = require('./protocol');
const { connectMtls } = require('./mtls');

/**
 * RemoteScanClient implements the exact same ScanService interface as local
 * ScanService so the Electron desktop app shares one unified code path for both
 * standalone and client-server modes.
 */
class RemoteScanClient extends EventEmitter {
  constructor({ bundle, clientIdentity, socket, host, port, auth }) {
    super();
    this.bundle = bundle;
    this.clientIdentity = clientIdentity;
    this.socket = socket;
    this.host = host;
    this.port = port;
    this.auth = auth;
    this.nextRequestId = 1;
    this.pending = new Map();
    this.disposed = false;
    this.latencyMs = null;
    this.initialStateCache = null;

    this.transport = createJsonLineTransport(socket, {
      onMessage: (message) => this.handleMessage(message),
      onError: (error) => this.handleDisconnect(error.message),
      onClose: () => this.handleDisconnect('Connection to remote host closed.')
    });

    this.pingTimer = setInterval(() => {
      if (this.disposed) return;
      const sentAt = Date.now();
      this.request('ping', {}, 6000)
        .then(() => { this.latencyMs = Math.max(0, Date.now() - sentAt); })
        .catch(() => { /* Disconnect handler fires on socket close/timeout. */ });
    }, 15000);
    this.pingTimer.unref();
  }

  static async connect({ bundleString, clientIdentity, timeoutMs = 8000, skipPinPreflight = false }) {
    const bundle = typeof bundleString === 'string' ? decodeConnectionBundle(bundleString) : bundleString;
    if (!skipPinPreflight && bundle.expectedClientPin && clientIdentity?.fingerprintBytes) {
      const activePin = encodeClientPin(clientIdentity.fingerprintBytes);
      if (bundle.expectedClientPin !== activePin) {
        const err = new Error(
          `Client Key mismatch: this Connection Bundle was generated for ${shortClientPin(bundle.expectedClientPin)}, ` +
          `but this DiskScope session is using ${shortClientPin(activePin)}. ` +
          'Restart diskscope-agent with the exact Client Key currently shown in Step 2 (and avoid clicking "New Key" after starting the agent).'
        );
        err.code = 'CLIENT_KEY_MISMATCH';
        throw err;
      }
    }
    const { socket, host, port, auth } = await connectMtls({
      hosts: bundle.hosts,
      port: bundle.port,
      identity: clientIdentity,
      serverCertPem: bundle.serverCertPem,
      expectedServerFingerprintBytes: bundle.fingerprintBytes,
      timeoutMs
    });

    const client = new RemoteScanClient({ bundle, clientIdentity, socket, host, port, auth });
    try {
      const started = Date.now();
      client.initialStateCache = await client.request('init', {}, timeoutMs);
      client.latencyMs = Math.max(0, Date.now() - started);
      return client;
    } catch (error) {
      client.dispose();
      // If an older agent (or proxy) closed the TLS connection immediately after handshake
      // without sending an explicit { t: 'err' } frame, translate the opaque close/reset
      // into an actionable Client Key mismatch hint.
      const msg = String(error?.message || '');
      if (!error?.code && /closed|ECONNRESET|EPIPE|hang up/i.test(msg)) {
        const friendly = new Error(
          'The remote agent closed the connection right after the TLS 1.3 handshake. ' +
          'This usually means a Client Key mismatch — make sure diskscope-agent was started with the exact Client Key currently shown in Step 2.'
        );
        friendly.code = 'CLIENT_KEY_MISMATCH';
        throw friendly;
      }
      throw error;
    }
  }

  handleMessage(message) {
    if (message.t === 'err') {
      this.handleDisconnect(message.message || 'Connection rejected by remote agent.', message.code || 'REMOTE_REJECTED');
      return;
    }
    if (message.t === 'res') {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(message.id);
      if (message.ok) entry.resolve(message.result);
      else entry.reject(new Error(message.error || 'Remote request failed.'));
    } else if (message.t === 'evt') {
      if (message.event === 'scan:batch' || message.event === 'scan:state') {
        this.emit(message.event, message.payload);
      }
    }
  }

  handleDisconnect(reason, code = null) {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.pingTimer);
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      const err = new Error(reason);
      if (code) err.code = code;
      entry.reject(err);
    }
    this.pending.clear();
    this.emit('disconnect', { reason, code });
  }

  request(op, params = {}, timeoutMs = 15000) {
    if (this.disposed) return Promise.reject(new Error('Remote connection is closed.'));
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Remote request "${op}" timed out.`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      const sent = this.transport.send({ t: 'req', id, op, params });
      if (!sent) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('Could not send request over closed remote connection.'));
      }
    });
  }

  getConnectionInfo() {
    return {
      mode: 'remote',
      hostname: this.initialStateCache?.hostname || this.bundle.hostname,
      host: this.host,
      port: this.port,
      platform: this.initialStateCache?.platform || this.bundle.platform,
      protocol: this.auth.protocol,
      cipher: this.auth.cipher?.name || 'TLSv1.3',
      serverFingerprintHex: this.bundle.fingerprintHex,
      clientPin: encodeClientPin(this.clientIdentity.fingerprintBytes),
      rootJail: this.initialStateCache?.rootJail || this.bundle.rootJail || null,
      latencyMs: this.latencyMs
    };
  }

  async getInitialState() {
    const fresh = await this.request('init');
    this.initialStateCache = fresh;
    return fresh;
  }

  listDirectory(directory) {
    return this.request('fs:list', { directory });
  }

  listDirectoryFiles(directory) {
    return this.request('fs:list-files', { directory });
  }

  deletePaths(paths) {
    return this.request('fs:delete', { paths }, 60000);
  }

  startScan(directory, options = {}) {
    return this.request('scan:start', { directory, options }, 30000);
  }

  cancelScan(jobId) {
    return this.request('scan:cancel', { jobId });
  }

  getLargest(jobId, extension) {
    return this.request('scan:largest', { jobId, extension }, 15000);
  }

  scanSubtree(directory, options = {}) {
    return this.request('scan:subtree', { directory, options }, 120000);
  }

  getMetrics() {
    return this.request('metrics', {}, 6000);
  }

  stopAllScans() {
    // Active scans are cleaned up server-side on cancel or socket disconnect.
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.pingTimer);
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Remote connection closed.'));
    }
    this.pending.clear();
    this.transport.close();
    try { this.socket.destroy(); } catch {}
    this.removeAllListeners();
  }
}

module.exports = {
  RemoteScanClient
};
