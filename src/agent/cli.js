#!/usr/bin/env node
'use strict';

const readline = require('node:readline');
const { RemoteAgentServer } = require('../remote/server');
const { decodeClientPin } = require('../remote/bundle');
const { formatHostPort } = require('../remote/mtls');

const VERSION = require('../../package.json').version || '1.0.0';
const USE_COLOR = Boolean(process.stdout.isTTY && !process.env.NO_COLOR);

const style = {
  bold: (s) => (USE_COLOR ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s) => (USE_COLOR ? `\x1b[2m${s}\x1b[0m` : s),
  cyan: (s) => (USE_COLOR ? `\x1b[36m${s}\x1b[0m` : s),
  green: (s) => (USE_COLOR ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s) => (USE_COLOR ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s) => (USE_COLOR ? `\x1b[31m${s}\x1b[0m` : s)
};

function parseArgs(argv) {
  const args = {
    client: null,
    bind: '0.0.0.0',
    port: 0,
    advertise: null,
    root: null,
    idleTimeout: 0,
    help: false,
    version: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length) throw new Error(`Option ${token} requires a value.`);
      i += 1;
      return argv[i];
    };
    if (token === '-h' || token === '--help') args.help = true;
    else if (token === '-v' || token === '--version') args.version = true;
    else if (token === '-c' || token === '--client') args.client = nextValue();
    else if (token.startsWith('--client=')) args.client = token.slice('--client='.length);
    else if (token === '-b' || token === '--bind') args.bind = nextValue();
    else if (token.startsWith('--bind=')) args.bind = token.slice('--bind='.length);
    else if (token === '-p' || token === '--port') args.port = Number(nextValue());
    else if (token.startsWith('--port=')) args.port = Number(token.slice('--port='.length));
    else if (token === '-a' || token === '--advertise') args.advertise = nextValue();
    else if (token.startsWith('--advertise=')) args.advertise = token.slice('--advertise='.length);
    else if (token === '-r' || token === '--root') args.root = nextValue();
    else if (token.startsWith('--root=')) args.root = token.slice('--root='.length);
    else if (token === '--idle-timeout') args.idleTimeout = Number(nextValue());
    else if (token.startsWith('--idle-timeout=')) args.idleTimeout = Number(token.slice('--idle-timeout='.length));
    else if (!token.startsWith('-') && !args.client) args.client = token;
    else throw new Error(`Unknown option: ${token}`);
  }
  return args;
}

function printHelp() {
  console.log(`
${style.bold('DiskScope Remote Agent')} ${style.dim(`v${VERSION}`)}
Secure TLS 1.3 mTLS disk scanning agent for DiskScope client-server mode.

${style.bold('Usage:')}
  diskscope-agent --client <dsk1_...> [options]
  diskscope-agent                          ${style.dim('(interactive prompt for Client Key)')}

${style.bold('Options:')}
  -c, --client <key>        Client Key shown in DiskScope's Connect modal (dsk1_...)
  -b, --bind <ip>           Interface IP to bind (default: 0.0.0.0)
  -p, --port <port>         TCP port to listen on (default: 0 = random available port)
  -a, --advertise <host>    Override IP/hostname advertised in the connection bundle
  -r, --root <path>         Restrict browsing and scanning to this directory subtree
      --idle-timeout <min>  Exit automatically after <min> idle minutes (0 = off)
  -v, --version             Show version
  -h, --help                Show this help
`.trim());
}

function timestamp() {
  return new Date().toTimeString().slice(0, 8);
}

async function promptForClientKey() {
  if (!process.stdin.isTTY) {
    // Allow piping the client key cleanly on non-TTY stdin if provided.
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const piped = Buffer.concat(chunks).toString('utf8').trim();
    if (piped) return piped;
    throw new Error('Missing --client <dsk1_...> flag. Run interactively in a TTY or pass --client.');
  }

  const plainTitle = `  DiskScope Remote Agent  v${VERSION}  ·  TLS 1.3 mTLS`;
  const boxWidth = Math.max(62, plainTitle.length + 4);
  const pad = ' '.repeat(Math.max(0, boxWidth - plainTitle.length));
  console.log('');
  console.log(style.cyan(`┌${'─'.repeat(boxWidth)}┐`));
  console.log(style.cyan('│') + style.bold('  DiskScope Remote Agent') + style.dim(`  v${VERSION}  ·  TLS 1.3 mTLS`) + pad + style.cyan('│'));
  console.log(style.cyan(`└${'─'.repeat(boxWidth)}┘`));
  console.log(style.dim('  Open DiskScope on your desktop, click Connect, and paste the Client Key below.'));
  console.log('');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (question) => new Promise((resolve) => rl.question(question, resolve));

  try {
    while (true) {
      const answer = (await ask(`${style.cyan('?')} ${style.bold('Client Key')} ${style.dim('(dsk1_...)')}: `)).trim();
      if (!answer) {
        console.log(style.yellow('  Please enter the Client Key shown in DiskScope (or Ctrl+C to exit).'));
        continue;
      }
      try {
        decodeClientPin(answer);
        return answer;
      } catch (error) {
        console.log(style.red(`  ✗ ${error.message}`));
      }
    }
  } finally {
    rl.close();
  }
}

function printReadyBanner(info) {
  const line = '─'.repeat(64);
  console.log('');
  console.log(style.green(`● DiskScope Agent listening on ${formatHostPort(info.bind, info.port)}`));
  console.log(style.dim(line));
  console.log(`  ${style.dim('Host:')}         ${style.bold(info.hostname)} ${style.dim(`(${info.platform})`)}`);
  console.log(`  ${style.dim('Address(es):')}  ${info.hosts.map((h) => formatHostPort(h, info.port)).join(', ')}`);
  console.log(`  ${style.dim('Security:')}     TLS 1.3 mTLS (pinned client + server certificates)`);
  console.log(`  ${style.dim('Client Key:')}   ${style.cyan(info.clientPin)}`);
  console.log(`  ${style.dim('Server FP:')}    ${style.dim(info.serverFingerprintHex.slice(0, 35) + '…')}`);
  if (info.rootJail) {
    console.log(`  ${style.dim('Root scope:')}   ${style.yellow(info.rootJail)}`);
  }
  console.log(style.dim(line));
  console.log(style.bold('  Paste this Connection Bundle into DiskScope:'));
  console.log('');
  console.log(info.bundle);
  console.log('');
  console.log(style.dim('  Waiting for mTLS connection… Press Ctrl+C to stop.'));
  console.log('');
}

async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(style.red(`Error: ${error.message}`));
    console.error('Run with --help for usage.');
    process.exitCode = 2;
    return;
  }

  if (args.help) {
    printHelp();
    return;
  }
  if (args.version) {
    console.log(`diskscope-agent ${VERSION}`);
    return;
  }

  let clientPin = args.client;
  if (!clientPin) {
    try {
      clientPin = await promptForClientKey();
    } catch (error) {
      console.error(style.red(`Error: ${error.message}`));
      process.exitCode = 2;
      return;
    }
  } else {
    try {
      decodeClientPin(clientPin);
    } catch (error) {
      console.error(style.red(`Error: ${error.message}`));
      process.exitCode = 2;
      return;
    }
  }

  const idleTimeoutMs = Number.isFinite(args.idleTimeout) && args.idleTimeout > 0
    ? Math.round(args.idleTimeout * 60 * 1000)
    : 0;

  const server = new RemoteAgentServer({
    clientPin,
    bind: args.bind,
    port: args.port,
    advertise: args.advertise,
    rootJail: args.root,
    version: VERSION,
    idleTimeoutMs,
    onLog: (message) => console.log(`${style.dim(`[${timestamp()}]`)} ${message}`)
  });

  try {
    const info = await server.start();
    printReadyBanner(info);
  } catch (error) {
    console.error(style.red(`Failed to start DiskScope Agent: ${error.message}`));
    process.exitCode = 1;
    return;
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${style.dim(`[${timestamp()}]`)} Received ${signal}; shutting down…`);
    await server.close();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(style.red(`Fatal error: ${error.stack || error.message}`));
    process.exit(1);
  });
}

module.exports = { parseArgs, main };
