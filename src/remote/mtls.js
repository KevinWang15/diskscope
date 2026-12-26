'use strict';

const os = require('node:os');
const net = require('node:net');
const tls = require('node:tls');
const { sha256, constantTimeEqual, formatHexFingerprint } = require('./x509');
const { encodeClientPin, shortClientPin } = require('./bundle');

const VIRTUAL_IFACE_PATTERN = /^(lo|docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|kube|podman|zt|tun|tap|utun)/i;

function isPrivateOrVpnIpv4(address) {
  if (address.startsWith('192.168.') || address.startsWith('10.')) return true;
  const parts = address.split('.').map(Number);
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  // Carrier-grade NAT / Tailscale (100.64.0.0/10)
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

function isLinkLocalIpv4(address) {
  return address.startsWith('169.254.');
}

function formatHostPort(host, port) {
  return net.isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
}

function tuneSocket(socket) {
  try {
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 10000);
  } catch { /* Ignore if already destroyed. */ }
}

/**
 * Selects reachable candidate host addresses to advertise in the connection bundle.
 */
function detectAdvertiseHosts(bindAddress, advertiseOverride) {
  const result = [];
  const add = (host) => {
    if (!host || typeof host !== 'string') return;
    const clean = host.trim();
    if (clean && !result.includes(clean)) result.push(clean);
  };

  if (advertiseOverride) add(advertiseOverride);

  const normalizedBind = (bindAddress || '').trim();
  const isWildcard = !normalizedBind || normalizedBind === '0.0.0.0' || normalizedBind === '::';
  if (!isWildcard) {
    add(normalizedBind);
    return result;
  }

  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const [ifaceName, entries] of Object.entries(interfaces)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry.internal) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      if (isLinkLocalIpv4(entry.address)) continue;
      let score = 10;
      const isTailscale = /^tailscale/i.test(ifaceName) || entry.address.startsWith('100.');
      if (VIRTUAL_IFACE_PATTERN.test(ifaceName) && !isTailscale) score -= 20;
      if (isPrivateOrVpnIpv4(entry.address)) score += 10;
      if (isTailscale) score += 5;
      candidates.push({ address: entry.address, score, ifaceName });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.ifaceName.localeCompare(b.ifaceName));
  for (const candidate of candidates) add(candidate.address);
  if (!result.length) add('127.0.0.1');
  return result;
}

function createAuthError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

/**
 * Strictly validates that a TLS 1.3 peer presented an X.509 certificate,
 * is within its validity window, and matches the pinned SHA-256 fingerprint.
 * Note: OpenSSL/BoringSSL unconditionally verifies the TLS 1.3 CertificateVerify
 * signature proving possession of the private key matching peerCert before this runs.
 */
function verifyPeerCertificate(socket, expectedFingerprintBytes, roleLabel) {
  const peer = socket.getPeerX509Certificate();
  const isClient = roleLabel === 'client';
  if (!peer || !peer.raw) {
    throw createAuthError(
      isClient ? 'CLIENT_CERT_MISSING' : 'SERVER_CERT_MISSING',
      isClient
        ? 'Authentication failed: no client TLS certificate was presented.'
        : 'Server did not present a TLS certificate.',
      { fatalAuth: true }
    );
  }
  const actual = sha256(peer.raw);
  if (!constantTimeEqual(actual, expectedFingerprintBytes)) {
    if (isClient) {
      const expectedPin = encodeClientPin(expectedFingerprintBytes);
      const presentedPin = encodeClientPin(actual);
      throw createAuthError(
        'CLIENT_KEY_MISMATCH',
        'Client Key mismatch: this agent does not recognize your DiskScope session\'s Client Key. Restart diskscope-agent with the exact Client Key currently shown in Step 2.',
        {
          fatalAuth: true,
          expectedPin,
          presentedPin,
          serverLogMessage: `Client Key mismatch (agent expects ${shortClientPin(expectedPin)}, client presented ${shortClientPin(presentedPin)}). Restart diskscope-agent with the desktop's current Client Key.`
        }
      );
    }
    throw createAuthError(
      'SERVER_CERT_MISMATCH',
      'Server certificate mismatch: the remote host presented a different certificate than pinned in this Connection Bundle. If diskscope-agent was restarted, paste the newly printed bundle.',
      { fatalAuth: true }
    );
  }
  const now = Date.now();
  const from = Date.parse(peer.validFrom);
  const to = Date.parse(peer.validTo);
  if (Number.isFinite(from) && now < from) {
    throw createAuthError(
      'CERT_NOT_YET_VALID',
      `The ${roleLabel} TLS certificate is not yet valid — check that the system clocks on both machines are roughly in sync.`,
      { fatalAuth: true }
    );
  }
  if (Number.isFinite(to) && now > to) {
    throw createAuthError(
      'CERT_HAS_EXPIRED',
      isClient
        ? 'Your session\'s ephemeral Client Key certificate has expired (valid for 24 hours) or system clocks are out of sync. Click "New Key" in DiskScope and restart diskscope-agent.'
        : 'The remote agent\'s ephemeral certificate has expired (valid for 24 hours) or system clocks are out of sync. Restart diskscope-agent to generate a fresh Connection Bundle.',
      { fatalAuth: true }
    );
  }
  return {
    peer,
    fingerprintHex: formatHexFingerprint(actual),
    protocol: socket.getProtocol(),
    cipher: socket.getCipher()
  };
}

function classifyServerTlsError(error) {
  const code = String(error?.code || '');
  const raw = String(error?.message || '');
  if (code === 'ERR_SSL_WRONG_VERSION_NUMBER' || code === 'ERR_SSL_HTTP_REQUEST' || /wrong version number|http request/i.test(raw)) {
    return 'Non-TLS or plain HTTP traffic received on the mTLS port.';
  }
  if (code === 'ERR_SSL_UNSUPPORTED_PROTOCOL' || /unsupported protocol/i.test(raw)) {
    return 'Peer attempted an unsupported TLS version (TLS 1.3 is required).';
  }
  if (/unknown ca|bad certificate|certificate unknown/i.test(raw)) {
    return 'Client aborted the TLS handshake because it did not trust this agent\'s certificate (the client may be using a stale Connection Bundle from an earlier agent run).';
  }
  if (/certificate expired|cert.*expired/i.test(raw)) {
    return 'Client aborted the TLS handshake due to an expired certificate or system clock skew.';
  }
  return raw || code || 'TLS handshake failed.';
}

function classifyClientConnectError(error, host, port) {
  if (error && error.fatalAuth) return error;
  const endpoint = formatHostPort(host, port);
  const code = String(error?.code || '');
  const raw = String(error?.message || '');

  if (
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'CERT_UNTRUSTED' ||
    code === 'CERT_SIGNATURE_FAILURE' ||
    code === 'SERVER_CERT_MISMATCH' ||
    /self[- ]signed certificate|unable to verify the first certificate|fingerprint mismatch|certificate mismatch/i.test(raw)
  ) {
    return createAuthError(
      'SERVER_CERT_MISMATCH',
      `Server certificate mismatch at ${endpoint} — the remote host presented a different certificate than the one pinned in this Connection Bundle. If you restarted diskscope-agent, paste the newly printed bundle; otherwise verify no other service is listening on that port.`,
      { fatalAuth: true, shortReason: 'certificate mismatch' }
    );
  }

  if (code === 'CERT_HAS_EXPIRED' || /certificate has expired/i.test(raw)) {
    return createAuthError(
      'CERT_HAS_EXPIRED',
      `The remote agent's certificate at ${endpoint} has expired (ephemeral certificates are valid for 24 hours) or system clocks are out of sync. Restart diskscope-agent to generate a fresh Connection Bundle.`,
      { fatalAuth: true, shortReason: 'certificate expired' }
    );
  }

  if (code === 'CERT_NOT_YET_VALID' || /not yet valid/i.test(raw)) {
    return createAuthError(
      'CERT_NOT_YET_VALID',
      `The remote agent's certificate at ${endpoint} is not yet valid — check that the system clocks on both machines are roughly in sync.`,
      { fatalAuth: true, shortReason: 'clock skew / cert not yet valid' }
    );
  }

  if (
    code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
    code === 'ERR_SSL_PACKET_LENGTH_TOO_LONG' ||
    code === 'ERR_SSL_HTTP_REQUEST' ||
    /wrong version number|packet length too long|http request/i.test(raw)
  ) {
    return createAuthError(
      'WRONG_PROTOCOL',
      `The service at ${endpoint} did not respond with TLS 1.3. Verify the port and make sure diskscope-agent is still running there.`,
      { fatalAuth: true, shortReason: 'non-TLS service on port' }
    );
  }

  if (
    code === 'ERR_SSL_UNSUPPORTED_PROTOCOL' ||
    code === 'ERR_SSL_NO_PROTOCOLS_AVAILABLE' ||
    code === 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION' ||
    /unsupported protocol|protocol version/i.test(raw)
  ) {
    return createAuthError(
      'UNSUPPORTED_TLS',
      `TLS 1.3 handshake failed with ${endpoint} — the remote endpoint does not support TLS 1.3.`,
      { fatalAuth: true, shortReason: 'TLS 1.3 unsupported' }
    );
  }

  if (
    /alert bad certificate|certificate required|alert unknown ca|alert access denied|alert handshake failure|alert certificate/i.test(raw) ||
    code.startsWith('ERR_SSL_TLSV1_ALERT_') ||
    code.startsWith('ERR_SSL_TLSV13_ALERT_')
  ) {
    return createAuthError(
      'CLIENT_CERT_REJECTED',
      `The remote agent at ${endpoint} rejected this client's TLS certificate during the handshake. Verify diskscope-agent was started with the exact Client Key currently shown in Step 2.`,
      { fatalAuth: true, shortReason: 'client certificate rejected' }
    );
  }

  if (code === 'ECONNREFUSED') {
    return createAuthError(
      'ECONNREFUSED',
      `Connection refused by ${endpoint} — verify diskscope-agent is running and reachable on that port.`,
      { fatalAuth: false, shortReason: 'connection refused' }
    );
  }

  if (code === 'ETIMEDOUT' || /timed out/i.test(raw)) {
    return createAuthError(
      'ETIMEDOUT',
      `Connection to ${endpoint} timed out — check firewall rules and network/VPN routing, or restart diskscope-agent with --advertise <reachable-ip>.`,
      { fatalAuth: false, shortReason: 'timed out' }
    );
  }

  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return createAuthError(
      code,
      `Host ${endpoint} is unreachable from this machine — check network/VPN routing or restart diskscope-agent with --advertise <reachable-ip>.`,
      { fatalAuth: false, shortReason: 'host unreachable' }
    );
  }

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return createAuthError(
      code,
      `Could not resolve host "${host}" — check DNS or restart diskscope-agent with --advertise <ip>.`,
      { fatalAuth: false, shortReason: 'DNS lookup failed' }
    );
  }

  if (code === 'ECONNRESET' || code === 'EPIPE' || /unexpected eof|socket hang up|disconnected before secure/i.test(raw)) {
    return createAuthError(
      'HANDSHAKE_RESET',
      `Connection to ${endpoint} was closed during the TLS 1.3 handshake — verify the Client Key matches and that no firewall or proxy is interrupting TLS traffic.`,
      { fatalAuth: false, shortReason: 'connection reset during handshake' }
    );
  }

  return createAuthError(
    code || 'TLS_ERROR',
    `TLS 1.3 connection to ${endpoint} failed: ${raw || 'unknown error'}.`,
    { fatalAuth: false, shortReason: raw || code || 'failed' }
  );
}

/**
 * Creates a strict TLS 1.3 mTLS server authenticating clients by their pinned
 * self-signed certificate SHA-256 fingerprint.
 *
 * Security note: `rejectUnauthorized: false` is used ONLY because the client
 * presents an ephemeral self-signed certificate without an external CA chain.
 * OpenSSL still unconditionally verifies the TLS 1.3 CertificateVerify signature
 * against the client's public key, and we synchronously enforce both peer-cert
 * presence and constant-time SHA-256 pinning BEFORE attaching any data listener.
 */
function createMtlsServer({ identity, expectedClientFingerprintBytes, onAuthorizedConnection, onRejectedConnection, onTlsError }) {
  const server = tls.createServer(
    {
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      handshakeTimeout: 10000,
      key: identity.keyPem,
      cert: identity.certPem,
      requestCert: true,
      rejectUnauthorized: false
    },
    (socket) => {
      let auth;
      try {
        auth = verifyPeerCertificate(socket, expectedClientFingerprintBytes, 'client');
      } catch (error) {
        if (onRejectedConnection) onRejectedConnection(error, socket);
        // Never read inbound bytes from an unauthorized peer; send one explicit
        // rejection frame over the TLS channel so legitimate users see why auth
        // failed (e.g. Client Key mismatch) instead of an opaque ECONNRESET.
        try {
          socket.pause();
          const frame = JSON.stringify({
            t: 'err',
            code: error.code || 'UNAUTHORIZED',
            message: error.message
          }) + '\n';
          socket.end(frame, () => {
            if (!socket.destroyed) socket.destroy();
          });
        } catch {
          try { socket.destroy(); } catch {}
          return;
        }
        const killTimer = setTimeout(() => {
          if (!socket.destroyed) socket.destroy();
        }, 250);
        killTimer.unref();
        return;
      }
      tuneSocket(socket);
      onAuthorizedConnection(socket, auth);
    }
  );
  const sockets = new Set();
  server.on('connection', (rawSocket) => {
    sockets.add(rawSocket);
    rawSocket.once('close', () => sockets.delete(rawSocket));
  });
  server.destroyAllSockets = () => {
    for (const rawSocket of sockets) {
      try { rawSocket.destroy(); } catch {}
    }
    sockets.clear();
  };
  server.on('tlsClientError', (error, socket) => {
    if (onTlsError) {
      onTlsError(classifyServerTlsError(error), error, socket);
    }
  });
  return server;
}

function connectSingleHost({ host, port, identity, serverCertPem, expectedServerFingerprintBytes, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(classifyClientConnectError(err, host, port));
      else resolve(value);
    };

    const tlsOptions = {
      host,
      port,
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      key: identity.keyPem,
      cert: identity.certPem,
      ca: [serverCertPem],
      rejectUnauthorized: true,
      checkServerIdentity: (_servername, cert) => {
        if (!cert || !cert.raw) {
          return createAuthError('SERVER_CERT_MISSING', 'Server did not present a TLS certificate.', { fatalAuth: true });
        }
        const actual = sha256(cert.raw);
        if (!constantTimeEqual(actual, expectedServerFingerprintBytes)) {
          return createAuthError('SERVER_CERT_MISMATCH', 'Server certificate fingerprint mismatch.', { fatalAuth: true });
        }
        return undefined;
      }
    };
    if (!net.isIP(host)) tlsOptions.servername = host;

    const socket = tls.connect(tlsOptions);
    const timer = setTimeout(() => {
      const err = createAuthError('ETIMEDOUT', `Connection to ${formatHostPort(host, port)} timed out.`);
      socket.destroy(err);
      finish(err);
    }, timeoutMs);
    timer.unref();

    socket.once('secureConnect', () => {
      try {
        if (!socket.authorized) {
          const authErr = new Error(socket.authorizationError || 'Server TLS certificate was not authorized.');
          authErr.code = socket.authorizationError;
          throw authErr;
        }
        const auth = verifyPeerCertificate(socket, expectedServerFingerprintBytes, 'server');
        tuneSocket(socket);
        finish(null, { socket, host, port, auth });
      } catch (error) {
        socket.destroy(error);
        finish(error);
      }
    });

    socket.once('error', (error) => {
      finish(error);
    });
  });
}

/**
 * Connects over strict TLS 1.3 mTLS, trying candidate host addresses in order.
 */
async function connectMtls({ hosts, port, identity, serverCertPem, expectedServerFingerprintBytes, timeoutMs = 8000 }) {
  if (!Array.isArray(hosts) || hosts.length === 0) {
    throw new Error('No reachable host addresses in connection bundle.');
  }
  const attempts = [];
  let lastError = null;
  for (const host of hosts) {
    try {
      return await connectSingleHost({
        host,
        port,
        identity,
        serverCertPem,
        expectedServerFingerprintBytes,
        timeoutMs
      });
    } catch (error) {
      lastError = error;
      // Do not waste time trying secondary IPs if the peer already answered and failed TLS/auth.
      if (error.fatalAuth) throw error;
      attempts.push(`${host}: ${error.shortReason || error.message}`);
    }
  }
  if (hosts.length === 1) throw lastError;
  throw createAuthError(
    lastError?.code || 'UNREACHABLE',
    `Could not reach remote agent on port ${port} (tried ${attempts.join('; ')}). Check firewall rules and network reachability, or restart diskscope-agent with --advertise <reachable-ip>.`
  );
}

module.exports = {
  formatHostPort,
  detectAdvertiseHosts,
  verifyPeerCertificate,
  createMtlsServer,
  connectMtls
};
