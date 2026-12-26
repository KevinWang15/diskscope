'use strict';

const os = require('node:os');
const net = require('node:net');
const tls = require('node:tls');
const { sha256, constantTimeEqual, formatHexFingerprint } = require('./x509');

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

/**
 * Strictly validates that a TLS 1.3 peer presented an X.509 certificate,
 * is within its validity window, and matches the pinned SHA-256 fingerprint.
 * Note: OpenSSL/BoringSSL unconditionally verifies the TLS 1.3 CertificateVerify
 * signature proving possession of the private key matching peerCert before this runs.
 */
function verifyPeerCertificate(socket, expectedFingerprintBytes, roleLabel) {
  const peer = socket.getPeerX509Certificate();
  if (!peer || !peer.raw) {
    throw new Error(`Missing ${roleLabel} TLS certificate.`);
  }
  const actual = sha256(peer.raw);
  if (!constantTimeEqual(actual, expectedFingerprintBytes)) {
    throw new Error(`${roleLabel[0].toUpperCase()}${roleLabel.slice(1)} certificate fingerprint mismatch.`);
  }
  const now = Date.now();
  const from = Date.parse(peer.validFrom);
  const to = Date.parse(peer.validTo);
  if (Number.isFinite(from) && now < from) {
    throw new Error(`${roleLabel} certificate is not yet valid.`);
  }
  if (Number.isFinite(to) && now > to) {
    throw new Error(`${roleLabel} certificate has expired.`);
  }
  return {
    peer,
    fingerprintHex: formatHexFingerprint(actual),
    protocol: socket.getProtocol(),
    cipher: socket.getCipher()
  };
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
function createMtlsServer({ identity, expectedClientFingerprintBytes, onAuthorizedConnection, onRejectedConnection }) {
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
        socket.destroy();
        return;
      }
      tuneSocket(socket);
      onAuthorizedConnection(socket, auth);
    }
  );
  return server;
}

function connectSingleHost({ host, port, identity, serverCertPem, expectedServerFingerprintBytes, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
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
        if (!cert || !cert.raw) return new Error('Missing server certificate.');
        const actual = sha256(cert.raw);
        if (!constantTimeEqual(actual, expectedServerFingerprintBytes)) {
          return new Error('Server certificate fingerprint mismatch.');
        }
        return undefined;
      }
    };
    if (!net.isIP(host)) tlsOptions.servername = host;

    const socket = tls.connect(tlsOptions);
    const timer = setTimeout(() => {
      const err = new Error(`Connection to ${host}:${port} timed out.`);
      socket.destroy(err);
      finish(err);
    }, timeoutMs);
    timer.unref();

    socket.once('secureConnect', () => {
      try {
        if (!socket.authorized) {
          throw new Error(socket.authorizationError || 'Server TLS certificate was not authorized.');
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
  let lastError = new Error('No reachable host addresses in connection bundle.');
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
      // Do not retry other IPs if the remote peer explicitly rejected auth or failed pinning.
      const msg = String(error.message || '');
      if (msg.includes('fingerprint') || msg.includes('certificate') || msg.includes('alert')) {
        throw error;
      }
    }
  }
  throw lastError;
}

module.exports = {
  formatHostPort,
  detectAdvertiseHosts,
  verifyPeerCertificate,
  createMtlsServer,
  connectMtls
};
