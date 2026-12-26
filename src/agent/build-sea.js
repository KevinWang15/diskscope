#!/usr/bin/env node
'use strict';

/**
 * Zero-dependency bundler + Node Single Executable Application (SEA) builder
 * for `diskscope-agent`. Produces:
 *   1. dist/agent/diskscope-agent.bundle.cjs  (standalone single-file Node script)
 *   2. dist/agent/diskscope-agent-<platform>-<arch>[.exe] (native SEA executable)
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..', '..');
const outDir = path.join(repoRoot, 'dist', 'agent');
const entryFile = path.join(repoRoot, 'src', 'agent', 'cli.js');
const bundlePath = path.join(outDir, 'diskscope-agent.bundle.cjs');
const seaConfigPath = path.join(outDir, 'sea-config.json');
const seaBlobPath = path.join(outDir, 'sea-prep.blob');
const ext = process.platform === 'win32' ? '.exe' : '';
const binaryName = `diskscope-agent-${process.platform}-${process.arch}${ext}`;
const binaryPath = path.join(outDir, binaryName);

function collectModules(entry) {
  const modules = new Map();
  const relRequirePattern = /require\(\s*(['"])(\.\.?\/[^'"]+)\1\s*\)/g;

  function visit(absPath) {
    const resolved = (absPath.endsWith('.js') || absPath.endsWith('.json')) ? absPath : `${absPath}.js`;
    if (modules.has(resolved)) return;
    let source = fs.readFileSync(resolved, 'utf8');
    const moduleId = path.relative(repoRoot, resolved).replace(/\\/g, '/');
    if (resolved.endsWith('.json')) {
      modules.set(resolved, { id: moduleId, source: `module.exports = ${source.trim()};` });
      return;
    }
    if (source.startsWith('#!')) source = source.replace(/^#![^\n]*\n/, '');

    const deps = new Map();
    source = source.replace(relRequirePattern, (full, _quote, spec) => {
      const target = path.resolve(path.dirname(resolved), spec);
      const targetFile = (target.endsWith('.js') || target.endsWith('.json')) ? target : `${target}.js`;
      const targetId = path.relative(repoRoot, targetFile).replace(/\\/g, '/');
      deps.set(spec, targetFile);
      return `__ds_require(${JSON.stringify(targetId)})`;
    });

    modules.set(resolved, { id: moduleId, source });
    for (const depFile of deps.values()) visit(depFile);
  }

  visit(entry);
  return [...modules.values()];
}

function writeBundle() {
  fs.mkdirSync(outDir, { recursive: true });
  const modules = collectModules(entryFile);
  const entryId = path.relative(repoRoot, entryFile).replace(/\\/g, '/');

  const parts = [
    '#!/usr/bin/env node',
    "'use strict';",
    'const __ds_modules = Object.create(null);',
    'const __ds_cache = Object.create(null);',
    'function __ds_require(id) {',
    '  if (__ds_cache[id]) return __ds_cache[id].exports;',
    '  const factory = __ds_modules[id];',
    '  if (!factory) throw new Error("Unknown bundled module: " + id);',
    '  const mod = { exports: {} };',
    '  __ds_cache[id] = mod;',
    '  factory(mod, mod.exports, __ds_require);',
    '  return mod.exports;',
    '}'
  ];

  for (const mod of modules) {
    parts.push(`__ds_modules[${JSON.stringify(mod.id)}] = function(module, exports, __ds_require) {\n${mod.source}\n};`);
  }

  parts.push(`const __entry = __ds_require(${JSON.stringify(entryId)});`);
  parts.push('if (typeof __entry.main === "function") {');
  parts.push('  __entry.main().catch((err) => { console.error(err.stack || err.message); process.exit(1); });');
  parts.push('}');

  fs.writeFileSync(bundlePath, parts.join('\n\n') + '\n', { mode: 0o755 });
  console.log(`Bundled ${modules.length} modules -> ${path.relative(repoRoot, bundlePath)}`);
}

async function buildSea() {
  writeBundle();
  if (process.argv.includes('--bundle-only')) return;

  const seaConfig = {
    main: bundlePath,
    output: seaBlobPath,
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false
  };
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2));

  execFileSync(process.execPath, ['--experimental-sea-config', seaConfigPath], { stdio: 'inherit' });
  fs.copyFileSync(process.execPath, binaryPath);

  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--remove-signature', binaryPath], { stdio: 'inherit' });
  }

  const postject = require('postject');
  const seaBlob = fs.readFileSync(seaBlobPath);
  const injectOptions = {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    overwrite: true
  };
  if (process.platform === 'darwin') injectOptions.machoSegmentName = 'NODE_SEA';

  await postject.inject(binaryPath, 'NODE_SEA_BLOB', seaBlob, injectOptions);

  if (process.platform === 'darwin') {
    execFileSync('codesign', ['--sign', '-', binaryPath], { stdio: 'inherit' });
  } else if (process.platform !== 'win32') {
    fs.chmodSync(binaryPath, 0o755);
  }

  fs.rmSync(seaConfigPath, { force: true });
  fs.rmSync(seaBlobPath, { force: true });

  const stat = fs.statSync(binaryPath);
  console.log(`Built standalone SEA binary -> ${path.relative(repoRoot, binaryPath)} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
}

buildSea().catch((error) => {
  console.error(error);
  process.exit(1);
});
