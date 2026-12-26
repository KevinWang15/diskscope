'use strict';

(() => {
  const EMPTY_EXTENSION = '(no extension)';
  const ROW_HEIGHT = 28;
  const RESTING_TILE_OPACITY = 0.82;

  const extensionDescriptions = {
    '(no extension)': 'Files without an extension',
    exe: 'Executable application', dll: 'Dynamic Link Library', msi: 'Windows Installer package',
    app: 'macOS application', dmg: 'macOS disk image', pkg: 'Installer package',
    deb: 'Debian package', rpm: 'RPM package', appimage: 'Linux AppImage',
    zip: 'ZIP archive', rar: 'RAR archive', '7z': '7-Zip archive', gz: 'Gzip archive',
    tar: 'TAR archive', bz2: 'Bzip2 archive', xz: 'XZ archive', zst: 'Zstandard archive',
    iso: 'Disk image', asar: 'Electron archive',
    js: 'JavaScript source', mjs: 'JavaScript module', cjs: 'CommonJS module',
    jsx: 'JavaScript JSX', ts: 'TypeScript source', tsx: 'TypeScript TSX',
    vue: 'Vue component', svelte: 'Svelte component', wasm: 'WebAssembly binary',
    json: 'JSON data', map: 'Source map', html: 'HTML document', htm: 'HTML document',
    css: 'Stylesheet', scss: 'Sass stylesheet', less: 'Less stylesheet',
    png: 'PNG image', jpg: 'JPEG image', jpeg: 'JPEG image', gif: 'GIF image',
    svg: 'Vector image', ico: 'Icon image', icns: 'macOS icon', webp: 'WebP image',
    avif: 'AVIF image', heic: 'HEIC image', bmp: 'Bitmap image', tiff: 'TIFF image',
    mp3: 'MP3 audio', wav: 'WAV audio', flac: 'Lossless audio', ogg: 'Ogg audio',
    m4a: 'AAC audio', aac: 'AAC audio', mp4: 'MP4 video', mov: 'QuickTime video',
    mkv: 'Matroska video', webm: 'WebM video', avi: 'AVI video',
    pdf: 'PDF document', doc: 'Word document', docx: 'Word document',
    xlsx: 'Excel spreadsheet', pptx: 'PowerPoint deck', epub: 'EPUB e-book',
    txt: 'Plain text', md: 'Markdown document', rtf: 'Rich Text document',
    csv: 'CSV table', parquet: 'Parquet dataset',
    log: 'Log file', tmp: 'Temporary file', bak: 'Backup file', cache: 'Cache file',
    pak: 'Packed resource', bin: 'Binary data', dat: 'Data file', db: 'Database file',
    sqlite: 'SQLite database', sql: 'SQL script', pdb: 'Debug symbols',
    node: 'Native Node addon', so: 'Shared library', dylib: 'Dynamic library',
    a: 'Static library', lib: 'Library archive', o: 'Object file', obj: 'Object file',
    jar: 'Java archive', class: 'Java bytecode', java: 'Java source',
    py: 'Python source', pyc: 'Compiled Python', go: 'Go source', rb: 'Ruby source',
    php: 'PHP source', swift: 'Swift source', kt: 'Kotlin source',
    rs: 'Rust source', cpp: 'C++ source', cc: 'C++ source', c: 'C source',
    h: 'C/C++ header', hpp: 'C++ header', cs: 'C# source',
    sh: 'Shell script', bat: 'Batch script', ps1: 'PowerShell script',
    xml: 'XML document', yml: 'YAML config', yaml: 'YAML config', toml: 'TOML config',
    ini: 'INI config', env: 'Environment config', lock: 'Lockfile',
    pem: 'Certificate / key', crt: 'Certificate', key: 'Private key',
    woff: 'Web font', woff2: 'Web font', ttf: 'TrueType font', otf: 'OpenType font'
  };

  // Curated dark-mode jewel tones with clean contrast for white labels.
  const palette = [
    '#4c94d4', '#3da682', '#d26e5a', '#cfa445', '#956cc9', '#3ba3b0',
    '#cf6693', '#6d82cc', '#c97e42', '#64a95e', '#c25b66', '#72899e'
  ];

  const preferredColors = {
    '(no extension)': '#4a8ec9',
    zip: '#cf5a55', rar: '#cf5a55', '7z': '#cf5a55', gz: '#c96254', tar: '#c66a4e', asar: '#5a82c9',
    js: '#d4ac3f', mjs: '#d4ac3f', cjs: '#caa23b', jsx: '#d89d3e',
    ts: '#4396d4', tsx: '#4b8fd4', json: '#89aa52', map: '#69788a',
    png: '#4fa86e', jpg: '#4fa86e', jpeg: '#4fa86e', gif: '#50a67e', webp: '#4ba486', svg: '#a472c9',
    exe: '#d26d4f', dll: '#8f6db8', node: '#b8687f', so: '#a96a88', dylib: '#a96a88', pdb: '#65a365',
    pak: '#5d8199', bin: '#647d96', dat: '#c46c91', wasm: '#7c6cd1',
    md: '#5893c9', txt: '#6e8ea8', pdf: '#cb5656', html: '#d17347', css: '#5280cf',
    mp4: '#c45e8e', mov: '#c45e8e', mkv: '#b85a8a', mp3: '#4aa6a6', wav: '#4aa6a6'
  };

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function formatBytes(value, precise = false) {
    if (!Number.isFinite(value) || value <= 0) return precise ? '0 bytes' : '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    const exponent = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
    const number = value / (1024 ** exponent);
    const digits = exponent === 0 ? 0 : number >= 100 ? 0 : number >= 10 ? 1 : 2;
    return `${number.toFixed(digits)} ${units[exponent]}`;
  }

  function formatNumber(value) {
    return Math.round(value || 0).toLocaleString('en-US');
  }

  function formatPercent(value) {
    return `${(Math.max(0, value || 0) * 100).toFixed(value > 0 && value < 0.001 ? 2 : 1)}%`;
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
    return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`;
  }

  function formatHostPort(host, port) {
    const clean = String(host || '');
    return clean.includes(':') && !clean.startsWith('[') ? `[${clean}]:${port}` : `${clean}:${port}`;
  }

  function parentPathOf(targetPath) {
    if (!targetPath) return '';
    const trimmed = targetPath.length > 1 ? targetPath.replace(/[\\/]+$/, '') : targetPath;
    if (!trimmed || trimmed === '/' || /^[A-Za-z]:$/.test(trimmed)) return '';
    const sep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    if (sep < 0) return '';
    if (sep === 0) return trimmed.startsWith('/') ? '/' : '';
    const parent = trimmed.slice(0, sep);
    return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
  }

  function stripIpcError(error) {
    return String(error?.message || error || 'Operation failed.').replace(/^Error invoking remote method '[^']+': Error: /, '');
  }

  function formatTimestamp(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '—';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatFullTimestamp(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return 'Unavailable';
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? 'Unavailable' : d.toLocaleString();
  }

  function isPathInside(candidate, ancestor) {
    if (!candidate || !ancestor) return false;
    const normA = ancestor.replace(/[\\/]+$/, '');
    if (candidate === ancestor || candidate === normA) return true;
    return candidate.startsWith(`${normA}/`) || candidate.startsWith(`${normA}\\`);
  }

  function pruneNestedItems(items) {
    const unique = new Map();
    for (const item of items) {
      if (item?.path && !unique.has(item.path)) unique.set(item.path, item);
    }
    const sorted = [...unique.values()].sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
    const kept = [];
    for (const candidate of sorted) {
      const covered = kept.some((existing) => existing.kind === 'dir' && isPathInside(candidate.path, existing.path));
      if (!covered) kept.push(candidate);
    }
    return kept;
  }

  function displayExtension(extension) {
    return extension === EMPTY_EXTENSION ? '(none)' : `.${extension}`;
  }

  function descriptionForExtension(extension) {
    return extensionDescriptions[extension] || `${extension.toUpperCase()} files`;
  }

  function hashText(text) {
    let hash = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function colorForExtension(extension) {
    return preferredColors[extension] || palette[hashText(extension) % palette.length];
  }

  function parseHex(hex) {
    const num = Number.parseInt(hex.slice(1), 16);
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  }

  function colorString(color, alpha = 1) {
    return `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${alpha})`;
  }

  function adjustColor(hex, amount, alpha) {
    const color = parseHex(hex);
    const target = amount >= 0 ? 255 : 0;
    const fraction = Math.abs(amount);
    return colorString({
      r: color.r + (target - color.r) * fraction,
      g: color.g + (target - color.g) * fraction,
      b: color.b + (target - color.b) * fraction
    }, alpha);
  }

  function dimColor(hex, alpha) {
    const color = parseHex(hex);
    return colorString({ r: 24 + color.r * 0.14, g: 30 + color.g * 0.14, b: 38 + color.b * 0.14 }, alpha);
  }

  function createTileGradient(ctx, bounds, base, selected, alpha) {
    const gradient = ctx.createLinearGradient(bounds.x0, bounds.y1, bounds.x0, bounds.y0);
    gradient.addColorStop(0, adjustColor(base, selected ? 0.16 : -0.24, alpha));
    gradient.addColorStop(0.55, adjustColor(base, selected ? 0.30 : -0.02, alpha));
    gradient.addColorStop(1, adjustColor(base, selected ? 0.46 : 0.14, alpha));
    return gradient;
  }

  // Cached inline SVG renderer built from window.lucide.icons so virtual-scroll
  // rows and dynamic menus never trigger full-document DOM rescans.
  const svgCache = new Map();
  function iconAttrs(attrs) {
    return Object.entries(attrs).map(([k, v]) => `${k}="${escapeHtml(v)}"`).join(' ');
  }

  function iconSvg(name, extraClass = '') {
    const cacheKey = `${name}|${extraClass}`;
    const cached = svgCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const icons = window.lucide?.icons;
    const pascal = name.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('');
    const def = icons?.[pascal];
    if (!def) return '';
    const [, rootAttrs, children] = def;
    const merged = { ...rootAttrs, 'aria-hidden': 'true' };
    if (extraClass) merged.class = extraClass;
    const inner = (children || []).map(([tag, attrs]) => `<${tag} ${iconAttrs(attrs)}/>`).join('');
    const html = `<svg ${iconAttrs(merged)}>${inner}</svg>`;
    svgCache.set(cacheKey, html);
    return html;
  }

  function loadStorage(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveStorage(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch { /* Ignore storage restrictions. */ }
  }

  window.DiskScopeFormat = {
    EMPTY_EXTENSION,
    ROW_HEIGHT,
    RESTING_TILE_OPACITY,
    palette,
    escapeHtml,
    formatBytes,
    formatNumber,
    formatPercent,
    formatDuration,
    formatHostPort,
    parentPathOf,
    stripIpcError,
    formatTimestamp,
    formatFullTimestamp,
    isPathInside,
    pruneNestedItems,
    displayExtension,
    descriptionForExtension,
    hashText,
    colorForExtension,
    adjustColor,
    dimColor,
    createTileGradient,
    iconSvg,
    loadStorage,
    saveStorage
  };
})();
