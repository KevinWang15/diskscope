'use strict';

const os = require('node:os');
const { ScanService } = require('../core/scan-service');
const { NodeFileSystem } = require('../core/filesystem');
const { generateEphemeralIdentity } = require('./x509');
const { decodeClientPin, encodeConnectionBundle } = require('./bundle');
const { createJsonLineTransport } = require('./protocol');
const { createMtlsServer, detectAdvertiseHosts } = require('./mtls');

class RemoteAgentServer {
  constructor(options = {}) {
    this.clientPin = decodeClientPin(options.clientPin);
    this.bind = (options.bind || '0.0.0.0').trim();
    this.port = options.port !== undefined && options.port !== null ? Number(options.port) : 0;
    if (!Number.isInteger(this.port) || this.port < 0 || this.port > 65535) {
      throw new Error('Port must be an integer between 0 and 65535.');
    }
    this.advertise = options.advertise ? String(options.advertise).trim() : null;
    this.rootJail = options.rootJail || null;
    this.defaultDirectory = options.defaultDirectory || null;
    this.version = options.version || '1.0.0';
    this.idleTimeoutMs = options.idleTimeoutMs || 0;
    this.onLog = options.onLog || (() => {});

    this.filesystem = options.filesystem || new NodeFileSystem();
    this.scanService = new ScanService({
      filesystem: this.filesystem,
      runner: options.runner,
      defaultDirectory: this.defaultDirectory,
      rootJail: this.rootJail,
      version: this.version
    });

    this.hosts = detectAdvertiseHosts(this.bind, this.advertise);
    this.identity = generateEphemeralIdentity({
      role: 'server',
      commonName: `DiskScope Agent (${os.hostname()})`,
      sanEntries: this.hosts
    });

    this.server = null;
    this.activeSession = null;
    this.boundPort = null;
    this.bundle = null;
    this.idleTimer = null;

    this.scanService.on('scan:batch', (batch) => {
      this.activeSession?.transport.send({ t: 'evt', event: 'scan:batch', payload: batch });
    });
    this.scanService.on('scan:state', (statePayload) => {
      if (statePayload.status === 'complete') {
        this.onLog(`Scan complete: ${statePayload.directory}`);
      } else if (statePayload.status === 'cancelled') {
        this.onLog(`Scan cancelled: ${statePayload.directory}`);
      } else if (statePayload.status === 'error') {
        this.onLog(`Scan error: ${statePayload.error}`);
      }
      this.activeSession?.transport.send({ t: 'evt', event: 'scan:state', payload: statePayload });
    });
  }

  resetIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (!this.idleTimeoutMs || this.activeSession) return;
    this.idleTimer = setTimeout(() => {
      this.onLog('Idle timeout reached; shutting down agent.');
      this.close().catch(() => {});
    }, this.idleTimeoutMs);
    this.idleTimer.unref();
  }

  async handleRequest(session, message) {
    const { id, op, params = {} } = message;
    const reply = (ok, payload) => {
      if (this.activeSession !== session) return;
      if (ok) session.transport.send({ t: 'res', id, ok: true, result: payload });
      else session.transport.send({ t: 'res', id, ok: false, error: payload });
    };

    try {
      if (op === 'init') {
        const initial = await this.scanService.getInitialState();
        reply(true, initial);
      } else if (op === 'fs:list') {
        const listed = await this.scanService.listDirectory(params.directory);
        reply(true, listed);
      } else if (op === 'fs:list-files') {
        const listed = await this.scanService.listDirectoryFiles(params.directory);
        reply(true, listed);
      } else if (op === 'fs:delete') {
        const count = Array.isArray(params.paths) ? params.paths.length : 0;
        this.onLog(`Deleting ${count} path${count === 1 ? '' : 's'}…`);
        const result = await this.scanService.deletePaths(params.paths);
        this.onLog(`Deleted ${result.deleted.length} path${result.deleted.length === 1 ? '' : 's'}${result.failed.length ? ` (${result.failed.length} failed)` : ''}`);
        reply(true, result);
      } else if (op === 'scan:start') {
        this.onLog(`Scanning ${params.directory}`);
        const started = await this.scanService.startScan(params.directory, params.options || {});
        reply(true, started);
      } else if (op === 'scan:cancel') {
        const ok = await this.scanService.cancelScan(params.jobId);
        reply(true, ok);
      } else if (op === 'scan:largest') {
        const largest = await this.scanService.getLargest(params.jobId, params.extension);
        reply(true, largest);
      } else if (op === 'scan:subtree') {
        this.onLog(`Refreshing subtree ${params.directory}`);
        const result = await this.scanService.scanSubtree(params.directory, params.options || {});
        reply(true, result);
      } else if (op === 'metrics') {
        const metrics = await this.scanService.getMetrics();
        reply(true, metrics);
      } else if (op === 'ping') {
        reply(true, { ts: Date.now() });
      } else {
        reply(false, `Unsupported operation "${String(op)}".`);
      }
    } catch (error) {
      reply(false, error.message || String(error));
    }
  }

  attachAuthorizedClient(socket, auth) {
    // Replace any previous connection from the authorized client cleanly.
    if (this.activeSession) {
      this.onLog('Replacing previous client session.');
      const previous = this.activeSession;
      this.activeSession = null;
      this.scanService.stopAllScans(true);
      previous.transport.close();
      try { previous.socket.destroy(); } catch {}
    }

    const remoteAddr = `${socket.remoteAddress || 'unknown'}:${socket.remotePort || ''}`;
    this.onLog(`Client authenticated via ${auth.protocol} (${auth.cipher?.name || 'mTLS'}) from ${remoteAddr}`);

    const session = { socket, auth, transport: null };
    session.transport = createJsonLineTransport(socket, {
      onMessage: (message) => {
        if (this.activeSession !== session) return;
        if (message.t === 'ping') {
          session.transport.send({ t: 'pong', ts: message.ts || Date.now() });
        } else if (message.t === 'req') {
          this.handleRequest(session, message);
        }
      },
      onError: (error) => {
        if (this.activeSession === session) {
          this.onLog(`Client transport error (${remoteAddr}): ${error.message}`);
        }
      },
      onClose: () => {
        if (this.activeSession === session) {
          this.activeSession = null;
          this.scanService.stopAllScans(true);
          this.onLog(`Client disconnected (${remoteAddr})`);
          this.resetIdleTimer();
        }
      }
    });

    this.activeSession = session;
    this.resetIdleTimer();
  }

  async start() {
    if (this.rootJail) {
      // Validate the root jail upfront before binding the port.
      await this.scanService.resolveAllowedDirectory(this.rootJail);
    }

    this.server = createMtlsServer({
      identity: this.identity,
      expectedClientFingerprintBytes: this.clientPin.fingerprintBytes,
      onAuthorizedConnection: (socket, auth) => this.attachAuthorizedClient(socket, auth),
      onRejectedConnection: (error, socket) => {
        this.onLog(`Rejected unauthorized connection from ${socket.remoteAddress || 'unknown'}: ${error.serverLogMessage || error.message}`);
      },
      onTlsError: (reason, _error, socket) => {
        this.onLog(`TLS handshake failed from ${socket?.remoteAddress || 'unknown'}: ${reason}`);
      }
    });

    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      this.server.once('error', onError);
      this.server.listen(this.port, this.bind, () => {
        this.server.removeListener('error', onError);
        resolve();
      });
    });

    const address = this.server.address();
    this.boundPort = address.port;
    this.bundle = encodeConnectionBundle({
      hosts: this.hosts,
      port: this.boundPort,
      serverCertDer: this.identity.certDer,
      hostname: os.hostname(),
      platform: process.platform,
      rootJail: this.rootJail,
      clientPin: this.clientPin.pin
    });

    this.resetIdleTimer();
    return this.getInfo();
  }

  getInfo() {
    return {
      bind: this.bind,
      port: this.boundPort,
      hosts: this.hosts,
      hostname: os.hostname(),
      platform: process.platform,
      rootJail: this.rootJail,
      clientPin: this.clientPin.pin,
      serverFingerprintHex: this.identity.fingerprintHex,
      bundle: this.bundle
    };
  }

  async close() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.scanService.dispose();
    if (this.activeSession) {
      const session = this.activeSession;
      this.activeSession = null;
      session.transport.close();
      try { session.socket.destroy(); } catch {}
    }
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise((resolve) => {
        srv.close(() => resolve());
        srv.destroyAllSockets?.();
      });
    }
  }
}

module.exports = {
  RemoteAgentServer
};
