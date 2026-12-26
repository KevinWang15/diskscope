'use strict';

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { derToPem, sha256, constantTimeEqual, formatHexFingerprint } = require('./x509');

const CLIENT_PIN_PREFIX = 'dsk1_';
const CONNECTION_BUNDLE_PREFIX = 'dsconn1:';

function encodeClientPin(fingerprintBytes) {
  if (!Buffer.isBuffer(fingerprintBytes) || fingerprintBytes.length !== 32) {
    throw new Error('Client identity fingerprint must be 32 bytes (SHA-256).');
  }
  return `${CLIENT_PIN_PREFIX}${fingerprintBytes.toString('base64url')}`;
}

function decodeClientPin(input) {
  if (typeof input !== 'string') throw new Error('A Client Key is required.');
  const trimmed = input.trim();
  if (!trimmed.startsWith(CLIENT_PIN_PREFIX)) {
    throw new Error(`Invalid Client Key format. Expected a key starting with "${CLIENT_PIN_PREFIX}".`);
  }
  const encoded = trimmed.slice(CLIENT_PIN_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) {
    throw new Error('Invalid Client Key length or characters.');
  }
  const fingerprintBytes = Buffer.from(encoded, 'base64url');
  if (fingerprintBytes.length !== 32) {
    throw new Error('Invalid Client Key digest length.');
  }
  return {
    version: 1,
    pin: trimmed,
    fingerprintBytes,
    fingerprintHex: formatHexFingerprint(fingerprintBytes)
  };
}

function shortClientPin(pin) {
  if (typeof pin !== 'string' || !pin) return 'unknown';
  return pin.length > 16 ? `${pin.slice(0, 16)}…` : pin;
}

function encodeConnectionBundle({ hosts, port, serverCertDer, hostname, platform, rootJail, clientPin }) {
  if (!Array.isArray(hosts) || hosts.length === 0) {
    throw new Error('At least one host address is required for a connection bundle.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('A valid TCP port (1–65535) is required.');
  }
  if (!Buffer.isBuffer(serverCertDer) || serverCertDer.length < 100) {
    throw new Error('A valid server certificate DER buffer is required.');
  }
  const payload = {
    v: 1,
    h: hosts.map((host) => String(host).trim()).filter(Boolean),
    p: port,
    fp: sha256(serverCertDer).toString('base64url'),
    c: serverCertDer.toString('base64url'),
    n: String(hostname || 'remote-host'),
    os: String(platform || 'unknown')
  };
  if (rootJail) payload.r = String(rootJail);
  if (typeof clientPin === 'string' && clientPin.startsWith(CLIENT_PIN_PREFIX)) {
    payload.ck = clientPin.trim();
  }
  const compressed = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
  return `${CONNECTION_BUNDLE_PREFIX}${compressed.toString('base64url')}`;
}

function decodeConnectionBundle(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('Paste a DiskScope connection bundle.');
  }
  const clean = input.replace(/\s+/g, '');
  if (clean.startsWith(CLIENT_PIN_PREFIX)) {
    throw new Error('That looks like a Client Key (dsk1_...), not a Connection Bundle. Pass the Client Key to diskscope-agent, then paste the dsconn1:... bundle printed by the agent here.');
  }
  let body = clean;
  if (clean.startsWith(CONNECTION_BUNDLE_PREFIX)) {
    body = clean.slice(CONNECTION_BUNDLE_PREFIX.length);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(body) || body.length < 40 || body.length > 16384) {
    throw new Error('Invalid connection bundle format. Paste the full dsconn1:... string printed by diskscope-agent.');
  }

  let parsed;
  try {
    const raw = zlib.inflateRawSync(Buffer.from(body, 'base64url'), { maxOutputLength: 32768 });
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error('Could not decode the connection bundle. Make sure the full string was copied.');
  }

  if (!parsed || parsed.v !== 1) {
    throw new Error('Unsupported connection bundle version.');
  }
  if (!Array.isArray(parsed.h) || parsed.h.length === 0 || parsed.h.some((h) => typeof h !== 'string' || !h.trim())) {
    throw new Error('Connection bundle is missing valid host addresses.');
  }
  if (!Number.isInteger(parsed.p) || parsed.p < 1 || parsed.p > 65535) {
    throw new Error('Connection bundle contains an invalid port.');
  }
  if (typeof parsed.c !== 'string' || typeof parsed.fp !== 'string') {
    throw new Error('Connection bundle is missing the server identity certificate.');
  }

  const serverCertDer = Buffer.from(parsed.c, 'base64url');
  const expectedFp = Buffer.from(parsed.fp, 'base64url');
  if (expectedFp.length !== 32) {
    throw new Error('Connection bundle contains an invalid server fingerprint.');
  }
  const actualFp = sha256(serverCertDer);
  if (!constantTimeEqual(actualFp, expectedFp)) {
    throw new Error('Server certificate integrity check failed inside the bundle.');
  }

  let x509;
  try {
    x509 = new crypto.X509Certificate(serverCertDer);
  } catch {
    throw new Error('Connection bundle contains a malformed X.509 certificate.');
  }

  return {
    version: 1,
    hosts: parsed.h.map((h) => h.trim()),
    port: parsed.p,
    serverCertDer,
    serverCertPem: derToPem(serverCertDer, 'CERTIFICATE'),
    x509,
    fingerprintBytes: expectedFp,
    fingerprintHex: formatHexFingerprint(expectedFp),
    hostname: typeof parsed.n === 'string' && parsed.n.trim() ? parsed.n.trim() : parsed.h[0],
    platform: typeof parsed.os === 'string' ? parsed.os : 'unknown',
    rootJail: typeof parsed.r === 'string' && parsed.r.trim() ? parsed.r.trim() : null,
    expectedClientPin: typeof parsed.ck === 'string' && parsed.ck.startsWith(CLIENT_PIN_PREFIX) ? parsed.ck.trim() : null
  };
}

module.exports = {
  CLIENT_PIN_PREFIX,
  CONNECTION_BUNDLE_PREFIX,
  shortClientPin,
  encodeClientPin,
  decodeClientPin,
  encodeConnectionBundle,
  decodeConnectionBundle
};
