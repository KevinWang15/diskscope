'use strict';

const crypto = require('node:crypto');
const net = require('node:net');

// Minimal zero-dependency ASN.1 DER encoder for ephemeral X.509 v3 certificates.
function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const payload = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(payload.length), payload]);
}

function derSequence(items) {
  return derTag(0x30, items);
}

function derSet(items) {
  return derTag(0x31, items);
}

function derInteger(value) {
  let bytes;
  if (typeof value === 'number') {
    if (value === 0) bytes = Buffer.from([0]);
    else {
      const arr = [];
      let n = value;
      while (n > 0) {
        arr.unshift(n & 0xff);
        n = Math.floor(n / 256);
      }
      bytes = Buffer.from(arr);
    }
  } else {
    bytes = Buffer.from(value);
    let offset = 0;
    while (offset < bytes.length - 1 && bytes[offset] === 0) offset += 1;
    bytes = bytes.subarray(offset);
  }
  if (bytes[0] & 0x80) bytes = Buffer.concat([Buffer.from([0x00]), bytes]);
  return derTag(0x02, bytes);
}

function derBitString(bytes, unusedBits = 0) {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function derOctetString(bytes) {
  return derTag(0x04, bytes);
}

function derBoolean(value) {
  return derTag(0x01, Buffer.from([value ? 0xff : 0x00]));
}

function derOid(oid) {
  const parts = oid.split('.').map(Number);
  const encoded = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let value = parts[i];
    const stack = [value & 0x7f];
    value >>>= 7;
    while (value > 0) {
      stack.unshift((value & 0x7f) | 0x80);
      value >>>= 7;
    }
    encoded.push(...stack);
  }
  return derTag(0x06, Buffer.from(encoded));
}

function derUtf8String(text) {
  return derTag(0x0c, Buffer.from(text, 'utf8'));
}

function derUtcTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  const year = date.getUTCFullYear() % 100;
  const formatted = `${pad(year)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(formatted, 'ascii'));
}

function derContext(tagNumber, content, constructed = true) {
  return derTag((constructed ? 0xa0 : 0x80) | tagNumber, content);
}

function derExtension(oid, valueDer, critical = false) {
  const fields = [derOid(oid)];
  if (critical) fields.push(derBoolean(true));
  fields.push(derOctetString(valueDer));
  return derSequence(fields);
}

function parseIpv4(ip) {
  const octets = ip.split('.').map(Number);
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return Buffer.from(octets);
}

function parseIpv6(ip) {
  const clean = ip.split('%')[0];
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const parseSide = (part) => (part ? part.split(':').map((g) => Number.parseInt(g, 16)) : []);
  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) return null;
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...left, ...new Array(missing).fill(0), ...right];
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) out.writeUInt16BE(groups[i], i * 2);
  return out;
}

function encodeSanExtension(sanEntries = []) {
  const names = [];
  const seen = new Set();
  for (const raw of sanEntries) {
    if (!raw || typeof raw !== 'string') continue;
    const entry = raw.trim();
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    const ipType = net.isIP(entry);
    if (ipType === 4) {
      const bytes = parseIpv4(entry);
      if (bytes) names.push(derContext(7, bytes, false));
    } else if (ipType === 6) {
      const bytes = parseIpv6(entry);
      if (bytes) names.push(derContext(7, bytes, false));
    } else {
      names.push(derContext(2, Buffer.from(entry, 'ascii'), false));
    }
  }
  if (!names.length) return null;
  return derExtension('2.5.29.17', derSequence(names), false);
}

function derToPem(der, label) {
  const b64 = der.toString('base64');
  const lines = [];
  for (let i = 0; i < b64.length; i += 64) lines.push(b64.slice(i, i + 64));
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest();
}

function constantTimeEqual(left, right) {
  if (!Buffer.isBuffer(left) || !Buffer.isBuffer(right) || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function formatHexFingerprint(bytes) {
  return Buffer.from(bytes).toString('hex').toUpperCase().match(/.{1,2}/g).join(':');
}

// ECDSA P-256 with SHA-256 (1.2.840.10045.4.3.2) works identically across
// Node OpenSSL 3.x and Electron BoringSSL under TLS 1.3.
const OID_ECDSA_WITH_SHA256 = '1.2.840.10045.4.3.2';
const OID_COMMON_NAME = '2.5.4.3';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_KEY_USAGE = '2.5.29.15';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';
const OID_CLIENT_AUTH = '1.3.6.1.5.5.7.3.2';

/**
 * Generates an ephemeral ECDSA P-256 keypair and self-signed X.509 v3 certificate.
 * Setting selfSignedTrustAnchor=true (used for server certs trusted directly as a CA
 * anchor) sets CA:TRUE + keyCertSign so OpenSSL/BoringSSL strict chain checks succeed.
 */
function generateEphemeralIdentity(options = {}) {
  const commonName = options.commonName || 'DiskScope Peer';
  const role = options.role === 'server' ? 'server' : 'client';
  const validDays = Math.max(1, Math.min(30, options.validDays || 7));
  const sanEntries = Array.isArray(options.sanEntries) ? options.sanEntries : [];

  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

  const now = Date.now();
  const notBefore = new Date(now - 5 * 60 * 1000);
  const notAfter = new Date(now + validDays * 24 * 60 * 60 * 1000);
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (serial[0] === 0) serial[0] = 1;

  const sigAlg = derSequence([derOid(OID_ECDSA_WITH_SHA256)]);
  const name = derSequence([
    derSet([derSequence([derOid(OID_COMMON_NAME), derUtf8String(commonName)])])
  ]);
  const validity = derSequence([derUtcTime(notBefore), derUtcTime(notAfter)]);

  // KeyUsage bits: digitalSignature (bit 0 = 0x80), keyCertSign (bit 5 = 0x04)
  const isAnchor = role === 'server';
  const basicConstraints = derExtension(
    OID_BASIC_CONSTRAINTS,
    isAnchor ? derSequence([derBoolean(true), derInteger(0)]) : derSequence([]),
    true
  );
  const keyUsage = derExtension(
    OID_KEY_USAGE,
    isAnchor ? derBitString(Buffer.from([0x84]), 2) : derBitString(Buffer.from([0x80]), 7),
    true
  );
  const extKeyUsage = derExtension(
    OID_EXT_KEY_USAGE,
    derSequence([derOid(role === 'server' ? OID_SERVER_AUTH : OID_CLIENT_AUTH)]),
    false
  );

  const extensions = [basicConstraints, keyUsage, extKeyUsage];
  if (role === 'server') {
    const san = encodeSanExtension(['127.0.0.1', 'localhost', ...sanEntries]);
    if (san) extensions.push(san);
  }

  const tbsCertificate = derSequence([
    derContext(0, derInteger(2), true), // v3
    derInteger(serial),
    sigAlg,
    name,
    validity,
    name,
    spkiDer,
    derContext(3, derSequence(extensions), true)
  ]);

  const signature = crypto.sign('sha256', tbsCertificate, privateKey);
  const certDer = derSequence([tbsCertificate, sigAlg, derBitString(signature, 0)]);
  const certPem = derToPem(certDer, 'CERTIFICATE');

  // Verify the generated certificate parses cleanly in Node's native X509Certificate.
  const x509 = new crypto.X509Certificate(certDer);
  const fingerprintBytes = sha256(certDer);
  const spkiFingerprintBytes = sha256(spkiDer);

  return {
    role,
    commonName,
    keyPem,
    certPem,
    certDer,
    spkiDer,
    x509,
    fingerprintBytes,
    fingerprintBase64Url: fingerprintBytes.toString('base64url'),
    fingerprintHex: formatHexFingerprint(fingerprintBytes),
    spkiFingerprintBase64Url: spkiFingerprintBytes.toString('base64url'),
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString()
  };
}

module.exports = {
  generateEphemeralIdentity,
  derToPem,
  sha256,
  constantTimeEqual,
  formatHexFingerprint
};
