'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const tls = require('node:tls');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { generateEphemeralIdentity } = require('../src/remote/x509');
const {
  encodeClientPin,
  decodeClientPin,
  encodeConnectionBundle,
  decodeConnectionBundle
} = require('../src/remote/bundle');
const { createMtlsServer, connectMtls } = require('../src/remote/mtls');
const { RemoteAgentServer } = require('../src/remote/server');
const { RemoteScanClient } = require('../src/remote/client');

async function makeFixture() {
  const dir = await fs.promises.mkdtemp(path.join(__dirname, '.mtls-fixture-'));
  await fs.promises.mkdir(path.join(dir, 'alpha', 'nested'), { recursive: true });
  await fs.promises.mkdir(path.join(dir, 'empty'));
  await fs.promises.writeFile(path.join(dir, 'README'), Buffer.alloc(20, 1));
  await fs.promises.writeFile(path.join(dir, 'report.TXT'), Buffer.alloc(80, 2));
  await fs.promises.writeFile(path.join(dir, 'archive.zip'), Buffer.alloc(160, 3));
  await fs.promises.writeFile(path.join(dir, 'alpha', 'data.json'), Buffer.alloc(40, 4));
  await fs.promises.writeFile(path.join(dir, 'alpha', 'nested', 'image.png'), Buffer.alloc(120, 5));
  return dir;
}

test('client pin and connection bundle codecs round-trip and contain no private keys', () => {
  const clientId = generateEphemeralIdentity({ role: 'client', commonName: 'Test Client' });
  const serverId = generateEphemeralIdentity({ role: 'server', commonName: 'Test Agent', sanEntries: ['127.0.0.1'] });

  const pin = encodeClientPin(clientId.fingerprintBytes);
  assert.match(pin, /^dsk1_[A-Za-z0-9_-]{43}$/);
  const decodedPin = decodeClientPin(pin);
  assert.deepEqual(decodedPin.fingerprintBytes, clientId.fingerprintBytes);

  assert.throws(() => decodeClientPin('invalid-pin'), /Invalid Client Key/);
  assert.throws(() => decodeClientPin('dsk1_short'), /Invalid Client Key/);

  const bundleStr = encodeConnectionBundle({
    hosts: ['127.0.0.1'],
    port: 44321,
    serverCertDer: serverId.certDer,
    hostname: 'remote-box',
    platform: 'linux',
    rootJail: '/var/data'
  });
  assert.ok(bundleStr.startsWith('dsconn1:'));
  assert.ok(!bundleStr.includes('PRIVATE KEY'));

  const bundle = decodeConnectionBundle(bundleStr);
  assert.deepEqual(bundle.hosts, ['127.0.0.1']);
  assert.equal(bundle.port, 44321);
  assert.equal(bundle.hostname, 'remote-box');
  assert.equal(bundle.platform, 'linux');
  assert.equal(bundle.rootJail, '/var/data');
  assert.deepEqual(bundle.fingerprintBytes, serverId.fingerprintBytes);

  assert.throws(() => decodeConnectionBundle('dsconn1:short'), /Invalid connection bundle format/);
  assert.throws(() => decodeConnectionBundle('dsconn1:' + 'A'.repeat(64)), /Could not decode/);
  assert.throws(() => decodeConnectionBundle(pin), /That looks like a Client Key/);
});

test('mTLS rejects unauthorized clients (wrong key or missing cert) and rejects MITM servers with clear errors', async (t) => {
  const legitClient = generateEphemeralIdentity({ role: 'client', commonName: 'Legit Client' });
  const rogueClient = generateEphemeralIdentity({ role: 'client', commonName: 'Rogue Client' });
  const mitmServerId = generateEphemeralIdentity({ role: 'server', commonName: 'MITM Server', sanEntries: ['127.0.0.1'] });

  const serverLogs = [];
  const agent = new RemoteAgentServer({
    clientPin: encodeClientPin(legitClient.fingerprintBytes),
    bind: '127.0.0.1',
    port: 0,
    onLog: (msg) => serverLogs.push(msg)
  });
  const info = await agent.start();
  t.after(() => agent.close());

  // 1a. Rogue client caught immediately by bundle pre-flight hint with clear mismatch explanation.
  await assert.rejects(
    async () => {
      const client = await RemoteScanClient.connect({
        bundleString: info.bundle,
        clientIdentity: rogueClient,
        timeoutMs: 3000
      });
      client.dispose();
    },
    (err) => {
      assert.equal(err.code, 'CLIENT_KEY_MISMATCH');
      assert.match(err.message, /Client Key mismatch/i);
      assert.match(err.message, /Step 2/i);
      return true;
    }
  );

  // 1b. Rogue client bypassing pre-flight (e.g. legacy bundle) still gets a clear server-sent TLS rejection reason.
  await assert.rejects(
    async () => {
      const client = await RemoteScanClient.connect({
        bundleString: info.bundle,
        clientIdentity: rogueClient,
        timeoutMs: 3000,
        skipPinPreflight: true
      });
      client.dispose();
    },
    (err) => {
      assert.equal(err.code, 'CLIENT_KEY_MISMATCH');
      assert.match(err.message, /Client Key mismatch/i);
      assert.match(err.message, /Restart diskscope-agent/i);
      return true;
    }
  );
  assert.ok(
    serverLogs.some((line) => line.includes('Client Key mismatch') && line.includes('agent expects')),
    `Expected informative server rejection log, got: ${serverLogs.join('\n')}`
  );

  // 2. Client with NO certificate at all is rejected by server with structured err frame (never authorized).
  const bundle = decodeConnectionBundle(info.bundle);
  await assert.rejects(async () => {
    await new Promise((resolve, reject) => {
      const sock = tls.connect({
        host: '127.0.0.1',
        port: bundle.port,
        minVersion: 'TLSv1.3',
        ca: [bundle.serverCertPem],
        rejectUnauthorized: true,
        checkServerIdentity: () => undefined
      });
      sock.once('secureConnect', () => {
        sock.write(JSON.stringify({ t: 'req', id: 1, op: 'init', params: {} }) + '\n');
      });
      let received = '';
      sock.on('data', (d) => { received += d; });
      sock.once('close', () => {
        if (received.includes('"ok":true')) resolve();
        else {
          assert.match(received, /CLIENT_CERT_MISSING/);
          reject(new Error('Server closed connection without authorizing unauthenticated client'));
        }
      });
      sock.once('error', reject);
    });
  });

  // 3. MITM server (or restarted agent on same port) with a different certificate yields a clear mismatch message.
  const mitmServer = createMtlsServer({
    identity: mitmServerId,
    expectedClientFingerprintBytes: legitClient.fingerprintBytes,
    onAuthorizedConnection(sock) { sock.end(); }
  });
  await new Promise((r) => mitmServer.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => mitmServer.close(r)));

  await assert.rejects(
    connectMtls({
      hosts: ['127.0.0.1'],
      port: mitmServer.address().port,
      identity: legitClient,
      serverCertPem: bundle.serverCertPem,
      expectedServerFingerprintBytes: bundle.fingerprintBytes,
      timeoutMs: 3000
    }),
    (err) => {
      assert.equal(err.code, 'SERVER_CERT_MISMATCH');
      assert.match(err.message, /Server certificate mismatch/i);
      assert.match(err.message, /newly printed bundle/i);
      return true;
    }
  );

  // 4. Plain non-TLS TCP server on the target port yields a clear protocol error instead of raw OpenSSL text.
  const plainSockets = new Set();
  const plainServer = net.createServer((sock) => {
    plainSockets.add(sock);
    sock.once('close', () => plainSockets.delete(sock));
    sock.on('error', () => {});
    sock.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });
  await new Promise((r) => plainServer.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => {
    plainServer.close(r);
    for (const s of plainSockets) s.destroy();
  }));

  await assert.rejects(
    connectMtls({
      hosts: ['127.0.0.1'],
      port: plainServer.address().port,
      identity: legitClient,
      serverCertPem: bundle.serverCertPem,
      expectedServerFingerprintBytes: bundle.fingerprintBytes,
      timeoutMs: 3000
    }),
    (err) => {
      assert.equal(err.code, 'WRONG_PROTOCOL');
      assert.match(err.message, /did not respond with TLS 1\.3/i);
      return true;
    }
  );

  // 5. Connection refused on an unused port reports an actionable message (and summarizes multiple hosts).
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const closedPort = probe.address().port;
  await new Promise((r) => probe.close(r));

  await assert.rejects(
    connectMtls({
      hosts: ['127.0.0.1'],
      port: closedPort,
      identity: legitClient,
      serverCertPem: bundle.serverCertPem,
      expectedServerFingerprintBytes: bundle.fingerprintBytes,
      timeoutMs: 2000
    }),
    (err) => {
      assert.equal(err.code, 'ECONNREFUSED');
      assert.match(err.message, /Connection refused by 127\.0\.0\.1:/);
      return true;
    }
  );
});

test('RemoteAgentServer and RemoteScanClient run full scan, browse, largest-files, and root jail over TLS 1.3 mTLS', async (t) => {
  const fixture = await makeFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));

  const clientId = generateEphemeralIdentity({ role: 'client', commonName: 'Desktop UI' });
  const agent = new RemoteAgentServer({
    clientPin: encodeClientPin(clientId.fingerprintBytes),
    bind: '127.0.0.1',
    port: 0,
    rootJail: fixture
  });
  const info = await agent.start();
  t.after(() => agent.close());

  const client = await RemoteScanClient.connect({
    bundleString: info.bundle,
    clientIdentity: clientId,
    timeoutMs: 5000
  });
  t.after(() => client.dispose());

  const conn = client.getConnectionInfo();
  assert.equal(conn.mode, 'remote');
  assert.equal(conn.protocol, 'TLSv1.3');
  assert.equal(conn.host, '127.0.0.1');

  const initial = await client.getInitialState();
  assert.equal(initial.directory, await fs.promises.realpath(fixture));
  assert.equal(initial.roots.length, 1);

  // Browse subdirectories inside root jail
  const listed = await client.listDirectory(fixture);
  assert.deepEqual(listed.entries.map((e) => e.name), ['alpha', 'empty']);
  assert.equal(listed.parent, null);

  // Attempting to escape root jail is rejected
  await assert.rejects(
    client.listDirectory(path.dirname(fixture)),
    /Access is restricted/
  );

  // Run full scan over mTLS and verify exact totals + per-extension largest files
  const nodes = new Map();
  const completed = new Promise((resolve, reject) => {
    client.on('scan:batch', (batch) => {
      for (const rec of batch.records) {
        if (rec.op === 'add') nodes.set(rec.node.id, { ...rec.node });
        else if (rec.op === 'done') Object.assign(nodes.get(rec.node.id), rec.node);
      }
    });
    client.on('scan:state', (st) => {
      if (st.status === 'complete') resolve(st);
      else if (st.status === 'error') reject(new Error(st.error));
    });
  });

  const started = await client.startScan(fixture);
  const done = await completed;
  const rootNode = [...nodes.values()].find((n) => n.parentId === null);
  assert.equal(rootNode.logical, 420);
  assert.equal(rootNode.fileCount, 5);
  assert.equal(rootNode.directoryCount, 3);
  assert.equal(done.largest.length, 5);
  assert.equal(done.largest[0].logical, 160);

  const zipLargest = await client.getLargest(started.jobId, 'zip');
  assert.equal(zipLargest.length, 1);
  assert.equal(zipLargest[0].name, 'archive.zip');

  // List direct files over mTLS
  const direct = await client.listDirectoryFiles(fixture);
  assert.equal(direct.files.length, 3);
  assert.ok(direct.files.every((f) => f.modified > 0));

  // Delete files/folders over mTLS and enforce rootJail protection
  const delRes = await client.deletePaths([
    path.join(fixture, 'report.TXT'),
    path.join(fixture, 'empty')
  ]);
  assert.equal(delRes.deleted.length, 2);
  assert.equal(delRes.failed.length, 0);
  assert.equal(fs.existsSync(path.join(fixture, 'report.TXT')), false);

  const blockedJail = await client.deletePaths([fixture]);
  assert.equal(blockedJail.deleted.length, 0);
  assert.equal(blockedJail.failed.length, 1);
  const blockedOutside = await client.deletePaths([path.dirname(fixture)]);
  assert.equal(blockedOutside.deleted.length, 0);
  assert.equal(blockedOutside.failed.length, 1);

  // Economical subtree refresh over mTLS picks up new files and updates active scan rankings
  await fs.promises.writeFile(path.join(fixture, 'alpha', 'remote-new.dat'), Buffer.alloc(600, 7));
  const subtree = await client.scanSubtree(path.join(fixture, 'alpha'));
  assert.equal(subtree.missing, false);
  assert.equal(subtree.nodes[0].logical, 760);
  assert.equal(subtree.nodes[0].fileCount, 3);
  const datLargest = await client.getLargest(started.jobId, 'dat');
  assert.equal(datLargest.length, 1);
  assert.equal(datLargest[0].name, 'remote-new.dat');
});

test('diskscope-agent CLI accepts interactive stdin key when --client is omitted and serves --bind', async (t) => {
  const fixture = await makeFixture();
  t.after(() => fs.promises.rm(fixture, { recursive: true, force: true }));

  const clientId = generateEphemeralIdentity({ role: 'client', commonName: 'CLI Test Client' });
  const pin = encodeClientPin(clientId.fingerprintBytes);
  const cliPath = path.join(__dirname, '..', 'src', 'agent', 'cli.js');

  const child = spawn(process.execPath, [cliPath, '--bind', '127.0.0.1', '--root', fixture], {
    stdio: ['pipe', 'pipe', 'pipe']
  });
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });

  // Provide Client Key via stdin (interactive fallback when --client is omitted)
  child.stdin.write(`${pin}\n`);
  child.stdin.end();

  const bundleStr = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for agent bundle. Output:\n${out}`)), 8000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const match = out.match(/dsconn1:[A-Za-z0-9_-]+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    child.stderr.on('data', (chunk) => { out += chunk.toString('utf8'); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Agent exited early with code ${code}. Output:\n${out}`));
    });
  });

  const client = await RemoteScanClient.connect({
    bundleString: bundleStr,
    clientIdentity: clientId,
    timeoutMs: 5000
  });
  t.after(() => client.dispose());

  const listed = await client.listDirectory(fixture);
  assert.deepEqual(listed.entries.map((e) => e.name), ['alpha', 'empty']);
});
