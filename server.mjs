/* Local Web panel server for the fanqie chapter publisher.
 * Source is pure ASCII; all Chinese text lives in i18n.zh.json / panel.html.
 * Zero new dependencies: node built-ins only (puppeteer-core used for login).
 * Mock mode (--mock) uses temp copies and never touches real session/progress/config.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK = process.argv.indexOf('--mock') >= 0 || process.env.FANQIE_MOCK === '1';
const NO_BROWSER = MOCK || process.env.FANQIE_NO_BROWSER === '1';
const BASE_PORT = parseInt(process.env.FANQIE_PORT || '31415', 10);

function jread(f) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); }
  catch (e) { throw new Error('invalid JSON in ' + f + ': ' + String((e && e.message) || e)); }
}
function jwrite(f, o) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n', 'utf8');
}
function localPath(p) { return path.isAbsolute(p) ? p : path.join(__dirname, p); }
function i18n() { return jread(path.join(__dirname, 'i18n.zh.json')); }

/* ---------- local directory browser: real folders/files for the panel picker ---------- */
const SKIP_DIR_NAMES = new Set([
  'node_modules', '.git', '.workbuddy', '.handoff', 'extracted', 'AppData',
  '$RECYCLE.BIN', 'System Volume Information', 'Windows', 'Program Files',
  'Program Files (x86)', 'ProgramData'
]);
function browseRoots() {
  const out = [];
  const add = function (p) {
    if (!p) return;
    const r = path.resolve(p);
    try { if (fs.existsSync(r) && out.indexOf(r) < 0) out.push(r); } catch (e) { /* ignore */ }
  };
  add(os.homedir());
  add(__dirname);
  if (process.platform === 'win32') {
    for (const d of ['C:', 'D:', 'E:', 'F:', 'G:']) add(d + '\\');
  } else add('/');
  return out;
}
function quickRoots() {
  const out = [];
  const add = function (label, p) {
    if (!p) return;
    const r = path.resolve(p);
    try {
      if (fs.existsSync(r) && !out.some(function (x) { return x.path === r; })) {
        out.push({ label: label, path: r });
      }
    } catch (e) { /* ignore */ }
  };
  add('project', __dirname);
  if (process.platform === 'win32') {
    for (const d of ['C:', 'D:', 'E:', 'F:']) add('Desktop (' + d + ')', d + '\\Desktop');
    for (const d of ['D:', 'C:']) add(d + '/', d + '\\');
  }
  add('home', os.homedir());
  return out;
}
function isAllowedBrowsePath(p) {
  const r = path.resolve(p);
  if (r.indexOf('\0') >= 0) return false;
  return browseRoots().some(function (root) {
    return r === root || r.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
  });
}
function chapterFilesIn(dir) {
  try {
    return fs.readdirSync(dir)
      .filter(function (f) { return /\.(md|txt)$/i.test(f); })
      .map(function (f) {
        const st = fs.statSync(path.join(dir, f));
        return { name: f, size: st.size, mtimeMs: st.mtimeMs };
      }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  } catch (e) { return []; }
}
function browseDir(target) {
  const requested = path.resolve(String(target || '').trim());
  if (!isAllowedBrowsePath(requested)) {
    return { ok: false, message: 'path outside allowed local roots: ' + requested };
  }
  let current = requested;
  let warning = '';
  if (!fs.existsSync(current) || !fs.statSync(current).isDirectory()) {
    /* Never leave the folder browser blank: fall back to the nearest existing
     * parent (or a quick root) and tell the user which path was missing. */
    warning = 'directory not found: ' + requested;
    const fallbacks = [path.dirname(current)].concat(quickRoots().map(function (r) { return r.path; }));
    current = fallbacks.find(function (p) {
      try { return isAllowedBrowsePath(p) && fs.existsSync(p) && fs.statSync(p).isDirectory(); }
      catch (e) { return false; }
    }) || '';
    if (!current) return { ok: false, message: warning };
  }
  let entries = [];
  try { entries = fs.readdirSync(current, { withFileTypes: true }); }
  catch (e) { return { ok: false, message: 'cannot read directory: ' + current + ' (' + e.message + ')' }; }
  const dirs = [], files = [];
  for (const e of entries) {
    const nm = e.name;
    if (nm.startsWith('.') || SKIP_DIR_NAMES.has(nm)) continue;
    if (e.isDirectory()) dirs.push({ name: nm, path: path.join(current, nm) });
    else if (e.isFile() && /\.(md|txt)$/i.test(nm)) {
      const st = fs.statSync(path.join(current, nm));
      files.push({ name: nm, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  dirs.sort(function (a, b) { return a.name.localeCompare(b.name); });
  files.sort(function (a, b) { return a.name.localeCompare(b.name); });
  const parent = path.dirname(current);
  return {
    ok: true, current: current, requested: requested, warning: warning,
    parent: (parent !== current && isAllowedBrowsePath(parent)) ? parent : '',
    roots: quickRoots(),
    dirs: dirs.slice(0, 400), files: files.slice(0, 400),
    chapterCount: files.length,
    truncated: dirs.length > 400 || files.length > 400
  };
}
function candidateRoots(cfg) {
  const out = [];
  const add = function (p) {
    if (!p) return;
    const r = path.resolve(p);
    try { if (fs.existsSync(r) && out.indexOf(r) < 0) out.push(r); } catch (e) { /* ignore */ }
  };
  try {
    const cur = localPath((cfg && cfg.chapter_dir) || '');
    if (fs.existsSync(cur)) { add(cur); add(path.dirname(cur)); }
  } catch (e) { /* ignore */ }
  add(__dirname);
  add(path.dirname(__dirname));
  add(os.homedir());
  add(path.join(os.homedir(), 'Desktop'));
  add(path.join(os.homedir(), 'Documents'));
  add(path.join(os.homedir(), 'Downloads'));
  for (const r of browseRoots()) add(r);
  if (process.platform === 'win32') {
    for (const d of ['C:', 'D:', 'E:', 'F:']) add(d + '\\Desktop');
  }
  return out;
}
function resolveChapterDirByName(name, pickedFiles, cfg) {
  const target = String(name || '').trim();
  if (!target || target === '.' || target === '..') return { ok: false, matches: [] };
  const base = path.basename(target);
  const wanted = Array.isArray(pickedFiles) ? pickedFiles : [];
  const wantedNames = new Set(wanted.map(function (f) { return String((f && f.name) || f || ''); }).filter(Boolean));
  const wantedSizes = new Map();
  for (const f of wanted) {
    if (f && f.name && typeof f.size === 'number') wantedSizes.set(f.name, f.size);
  }
  const seen = new Set(), matches = [];
  const queue = candidateRoots(cfg).map(function (r) { return { dir: r, depth: 0 }; });
  let visited = 0;
  while (queue.length && visited < 3000) {
    const item = queue.shift();
    visited++;
    if (seen.has(item.dir)) continue;
    seen.add(item.dir);
    if (path.basename(item.dir).toLowerCase() === base.toLowerCase()) {
      const found = chapterFilesIn(item.dir);
      const byName = new Map(found.map(function (f) { return [f.name, f]; }));
      let score = 0;
      if (wantedNames.size) {
        for (const wn of wantedNames) {
          if (byName.has(wn)) {
            score += 10;
            const ws = wantedSizes.get(wn);
            if (typeof ws === 'number' && byName.get(wn).size === ws) score += 5;
          }
        }
      } else score = found.length > 0 ? Math.min(found.length, 20) : 0;
      if (score > 0) matches.push({ path: item.dir, score: score, chapterCount: found.length });
    }
    if (item.depth >= 3) continue;
    let children = [];
    try { children = fs.readdirSync(item.dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of children) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIR_NAMES.has(e.name)) continue;
      queue.push({ dir: path.join(item.dir, e.name), depth: item.depth + 1 });
    }
  }
  matches.sort(function (a, b) { return b.score - a.score || b.chapterCount - a.chapterCount; });
  return { ok: matches.length > 0, matches: matches.slice(0, 10) };
}
function resolveConfigChapterDir(raw, cfg) {
  const val = String(raw || '').trim();
  if (!val) return { ok: true, value: cfg.chapter_dir || '' };
  let candidate;
  try { candidate = path.resolve(localPath(val)); }
  catch (e) { return { ok: false, message: 'invalid chapterDir: ' + val }; }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    return { ok: true, value: candidate };
  }
  if (!path.isAbsolute(val)) {
    const found = resolveChapterDirByName(path.basename(val), [], cfg);
    if (found.matches.length === 1) return { ok: true, value: found.matches[0].path, resolved: true };
    if (found.matches.length > 1) {
      return { ok: false, message: 'ambiguous chapterDir "' + path.basename(val) + '": '
        + found.matches.slice(0, 5).map(function (m) { return m.path; }).join(' | ')
        + '; pick one in the folder browser' };
    }
  }
  return { ok: false, message: 'chapterDirMissing: ' + candidate
    + '; pick an existing chapter directory in the folder browser' };
}

/* Publish scripts read extracted/<name>.txt for the chapter body. Always sync
 * those files with the ACTIVE chapter report so switching chapter_dir can never
 * leave stale bodies (or chapters from a previous directory) behind. */
function syncExtractedBodies(report, cfg) {
  if (MOCK || !report || !Array.isArray(report.chapters)) return;
  const outDir = localPath(cfg.extract_dir || './extracted');
  const chapterDir = report.chapterDir ? path.resolve(report.chapterDir) : '';
  const wanted = new Set();
  for (const c of report.chapters) {
    if (!c || !c.filename) continue;
    let body = typeof c.body === 'string' ? c.body : '';
    if (!body.trim() && chapterDir) {
      /* Marker-format reports carry body; simple-format reports omit it. Derive
       * the same title-less plain body from the read-only source chapter. */
      try {
        const lines = fs.readFileSync(
          path.join(chapterDir, path.basename(c.filename)), 'utf8').split(/\r?\n/);
        let start = 0;
        while (start < lines.length && !lines[start].trim()) start++;
        body = lines.slice(start + 1).join('\n');
      } catch (e) { /* unreadable source: skip */ }
    }
    if (!body.trim()) continue;
    const name = path.basename(c.filename, path.extname(c.filename)) + '.txt';
    wanted.add(name);
    const file = path.join(outDir, name);
    const content = body.replace(/\s+$/, '') + '\n';
    try {
      fs.mkdirSync(outDir, { recursive: true });
      const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      if (prev !== content) fs.writeFileSync(file, content, 'utf8');
    } catch (e) { /* best effort */ }
  }
  try {
    for (const f of fs.readdirSync(outDir)) {
      if (f.endsWith('.txt') && !wanted.has(f)) {
        try { fs.unlinkSync(path.join(outDir, f)); } catch (e) { /* best effort */ }
      }
    }
  } catch (e) { /* outDir may not exist */ }
}

/* Fingerprint chapter files in a directory so cached reports and extracted
 * bodies are rebuilt whenever a source file is edited, added or removed. */
function dirSignature(dir) {
  try {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return '';
    const items = [];
    for (const f of fs.readdirSync(dir)) {
      if (!/\.(md|txt)$/i.test(f)) continue;
      const st = fs.statSync(path.join(dir, f));
      if (!st.isFile()) continue;
      items.push(f + ':' + st.size + ':' + st.mtimeMs);
    }
    return crypto.createHash('sha1').update(items.sort().join('|')).digest('hex');
  } catch (e) { return ''; }
}

/* Auto-generate extracted/report.json from the configured chapter directory so a
 * fresh clone works in the panel without a separate manual extraction step.
 * preflight.mjs emits its JSON report to stdout even when validation fails.
 * A report is only trusted when both chapterDir and the source-file signature
 * match the active directory, so edited chapters are never published stale. */
const REPORT_CACHE = new Map();
function invalidateReportCache() { REPORT_CACHE.clear(); }
function reportFor(cfg, reportPath) {
  const dir = localPath(cfg.chapter_dir || './sample-chapters');
  const dirExists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  const sig = dirExists ? dirSignature(dir) : '';
  const key = reportPath + '|' + dir + '|' + sig;
  try {
    const existing = jread(reportPath);
    if (existing && Array.isArray(existing.chapters) && existing.chapterDir
      && path.resolve(existing.chapterDir) === path.resolve(dir)
      && sig && existing.dirSignature === sig) {
      syncExtractedBodies(existing, cfg);
      return existing;
    }
  } catch (e) { /* missing or unreadable: regenerate */ }
  if (REPORT_CACHE.has(key)) {
    const cached = REPORT_CACHE.get(key);
    syncExtractedBodies(cached, cfg);
    return cached;
  }
  let report = { chapters: [], warning: '' };
  if (dirExists) {
    try {
      const out = execFileSync(process.execPath,
        [path.join(__dirname, 'preflight.mjs'), '--chapter-dir', dir],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      report = JSON.parse(out);
    } catch (e) {
      try { report = JSON.parse(String((e && e.stdout) || '')); }
      catch (e2) { report = { chapters: [], warning: 'preflight failed: ' + String((e && e.message) || e) }; }
    }
    report.dirSignature = sig;
    if (!MOCK && Array.isArray(report.chapters)) {
      try { jwrite(reportPath, report); } catch (e) { /* best effort */ }
      syncExtractedBodies(report, cfg);
    }
    if (report.allPass === false && !report.warning) {
      report.warning = 'local chapters have validation issues; run: node preflight.mjs';
    }
  } else {
    report = { chapters: [], warning: 'chapterDirMissing: ' + dir };
  }
  REPORT_CACHE.set(key, report);
  return report;
}

function dirDiagnostics(chapterDir) {
  const dir = localPath(chapterDir || './sample-chapters');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return { dirExists: false, chapterCount: 0, warning: 'chapterDirMissing: ' + dir };
  }
  const files = fs.readdirSync(dir).filter(function (f) { return /\.(md|txt)$/i.test(f); });
  return {
    dirExists: true,
    chapterCount: files.length,
    warning: files.length ? '' : 'noChapterFiles: ' + dir
  };
}
function now() { return new Date().toISOString(); }
function fill(tpl, vars) {
  let out = String(tpl || '');
  for (const k of Object.keys(vars || {})) {
    out = out.split('{' + k + '}').join(String(vars[k]));
  }
  return out;
}

/* ---------- runtime paths: mock uses a temp copy, never touches real files ---------- */
const realWritableConfigPath = path.join(__dirname, 'config.json');
const realConfigPath = fs.existsSync(realWritableConfigPath)
  ? realWritableConfigPath
  : path.join(__dirname, 'config.example.json');
let seedCfg = {};
try { seedCfg = jread(realConfigPath); }
catch (e) { console.error('cannot load config: ' + e.message); process.exit(1); }
const mockDir = path.join(os.tmpdir(), 'fanqie-mock-panel');
fs.mkdirSync(mockDir, { recursive: true });

const R = {
  /* Never write runtime chrome_path / settings back into the public template. */
  configPath: MOCK ? path.join(mockDir, 'config.json') : realWritableConfigPath,
  sessionPath: localPath(seedCfg.session_file || './publish-session.json'),
  progressPath: localPath(seedCfg.progress_file || './publish-progress.json'),
  reportPath: localPath(seedCfg.report_file || './extracted/report.json'),
  panelPath: path.join(__dirname, 'panel.html')
};
if (MOCK) {
  const c = JSON.parse(JSON.stringify(seedCfg));
  if (!('book_url' in c)) c.book_url = '';
  jwrite(R.configPath, c);
  R.sessionPath = path.join(mockDir, 'publish-session.json');
  R.progressPath = path.join(mockDir, 'publish-progress.json');
  const srcProgress = localPath(seedCfg.progress_file || './publish-progress.json');
  jwrite(R.progressPath, fs.existsSync(srcProgress) ? jread(srcProgress) : { completed: [] });
  try { fs.unlinkSync(R.sessionPath); } catch (e) { /* no session yet */ }
}

/* Before first save, fall back to the sanitized example template in memory so
 * a fresh clone can start without config.json and never mutates the template. */
/* Fill unreplaced BOOK_ID placeholders from the configured book_id so the
 * chapter_list check never queries a literal REPLACE_WITH_BOOK_ID endpoint. */
function materializeBookPlaceholders(cfg) {
  const id = String((cfg && cfg.book_id) || '');
  /* All-zero and REPLACE_WITH_* values are placeholders, never a real book id. */
  if (!/^\d{10,}$/.test(id) || /^0+$/.test(id)) return cfg;
  for (const key of ['chapter_list_endpoint', 'book_url']) {
    if (typeof cfg[key] !== 'string') continue;
    let v = cfg[key].split('REPLACE_WITH_BOOK_ID').join(id);
    if (key === 'chapter_list_endpoint') {
      /* Repair endpoints previously seeded with an all-zero placeholder id. */
      v = v.replace(/([?&]book_id=)0{10,}/g, '$1' + id);
    }
    cfg[key] = v;
  }
  return cfg;
}
function getCfg() {
  const c = fs.existsSync(R.configPath)
    ? jread(R.configPath)
    : JSON.parse(JSON.stringify(seedCfg));
  materializeBookPlaceholders(c);
  /* Persist the repaired URL once into a real config.json (never the template). */
  if (fs.existsSync(R.configPath) && R.configPath !== path.join(__dirname, 'config.example.json')) {
    const disk = jread(R.configPath);
    if (disk.chapter_list_endpoint !== c.chapter_list_endpoint || disk.book_url !== c.book_url) {
      saveCfg(c);
    }
  }
  return c;
}
function saveCfg(c) { jwrite(R.configPath, c); }

/* ---------- platform routing ----------
 * fanqie keeps every original filename and code path untouched. qidian uses its
 * own config / session / progress / log files so the two platforms never mix. */
function platformOf(v) { return v === 'qidian' ? 'qidian' : 'fanqie'; }

const realQidianConfigPath = path.join(__dirname, 'qidian-config.json');
const exampleQidianConfigPath = path.join(__dirname, 'qidian-config.example.json');
let seedQ = { platform: 'qidian', book_url: '', cbid: '' };
try {
  seedQ = fs.existsSync(realQidianConfigPath)
    ? jread(realQidianConfigPath)
    : (fs.existsSync(exampleQidianConfigPath)
      ? jread(exampleQidianConfigPath)
      : { platform: 'qidian', book_url: '', cbid: '' });
} catch (e) {
  console.error('cannot load qidian config, falling back to example: ' + e.message);
  try { seedQ = jread(exampleQidianConfigPath); } catch (e2) { /* keep empty seed */ }
}
const mockQDir = path.join(mockDir, 'qidian');
fs.mkdirSync(mockQDir, { recursive: true });
const RQ = {
  configPath: MOCK ? path.join(mockQDir, 'qidian-config.json') : realQidianConfigPath,
  sessionPath: MOCK ? path.join(mockQDir, 'qidian-session.json')
    : localPath(seedQ.session_file || './qidian-session.json'),
  progressPath: MOCK ? path.join(mockQDir, 'qidian-progress.json')
    : localPath(seedQ.progress_file || './qidian-progress.json'),
  logPath: MOCK ? path.join(mockQDir, 'qidian-publish.log')
    : localPath(seedQ.publish_log_file || './qidian-publish.log'),
  reportPath: localPath(seedQ.report_file || './extracted/report.json')
};
if (MOCK) {
  jwrite(RQ.configPath, JSON.parse(JSON.stringify(seedQ)));
  jwrite(RQ.progressPath, { completed: [], auditPending: [], failed: [], paused: null });
  try { fs.unlinkSync(RQ.sessionPath); } catch (e) { /* no session yet */ }
}
/* qidian-config.json is optional before the first save: fall back to the
 * example template so switching platform never 500s on a fresh ZIP. */
function getQCfg() {
  return fs.existsSync(RQ.configPath)
    ? jread(RQ.configPath)
    : JSON.parse(JSON.stringify(seedQ));
}
function saveQCfg(c) { jwrite(RQ.configPath, c); }
function getQProgress() {
  return fs.existsSync(RQ.progressPath)
    ? jread(RQ.progressPath) : { completed: [], auditPending: [], failed: [], paused: null };
}
function saveQProgress(p) { jwrite(RQ.progressPath, p); }

/* CBID from /CBID/<digits>; trailing & or ? suffixes stop the digit run. */
function extractCbid(url) {
  const m = String(url || '').match(/\/CBID\/(\d{10,})/i);
  return m ? m[1] : '';
}

/* ---------- browser path detection ---------- */
/* Order: FANQIE_CHROME_PATH env > config chrome_path/chromePath > standard
 * Chrome then Edge paths. The found path is written back to the runtime config
 * copy (real config.json in normal mode, temp copy in mock mode). */
const CHROME_CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
];
function detectChrome(cfg, getter, saver) {
  const readCfg = getter || getCfg;
  const writeCfg = saver || saveCfg;
  const envPath = process.env.FANQIE_CHROME_PATH || '';
  if (envPath) return { path: envPath, source: 'env', exists: fs.existsSync(envPath) };
  const configured = cfg.chrome_path || cfg.chromePath || '';
  if (configured && fs.existsSync(configured)) {
    return { path: configured, source: 'config', exists: true };
  }
  /* A stale or non-existent configured path must not block auto-detection. */
  for (const c of CHROME_CANDIDATES) {
    if (fs.existsSync(c)) {
      try {
        const fresh = readCfg();
        if (!fresh.chrome_path && !fresh.chromePath) {
          fresh.chrome_path = c;
          writeCfg(fresh);
        }
      } catch (e) { /* read-only config: detection still succeeds */ }
      return { path: c, source: 'detected', exists: true };
    }
  }
  if (configured) return { path: configured, source: 'config', exists: false };
  return { path: '', source: 'none', exists: false };
}

function getProgress() {
  return fs.existsSync(R.progressPath) ? jread(R.progressPath) : { completed: [] };
}
function saveProgress(p) { jwrite(R.progressPath, p); }

function extractBookId(url) {
  const s = String(url || '');
  let m = s.match(/chapter-manage\/(\d{10,})/);
  if (m) return m[1];
  m = s.match(/(\d{12,})/);
  return m ? m[1] : '';
}

/* ---------- session state ---------- */
/* Shared evaluation for mock and real modes. A session is valid only when it
 * carries cookie + csrfToken and was obtained within SESSION_TTL_MS. Anything
 * missing, corrupt or stale is reported as invalid/expired (never a 500). */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
function sessionState(cfg) {
  const p = MOCK ? R.sessionPath : localPath(cfg.session_file || './publish-session.json');
  if (!fs.existsSync(p)) return { valid: false, source: 'none' };
  let s = null;
  try {
    s = jread(p);
  } catch (e) {
    return { valid: false, source: 'invalid' };
  }
  if (!s || !s.cookie || !s.csrfToken) return { valid: false, source: 'invalid' };
  const ts = s.obtainedAt ? Date.parse(s.obtainedAt) : NaN;
  if (!isFinite(ts)) return { valid: false, source: 'invalid' };
  if (Date.now() - ts > SESSION_TTL_MS) return { valid: false, source: 'expired' };
  return { valid: true, source: MOCK ? (s.source || 'mock-scan') : 'publish-session.json' };
}

/* ---------- check / resume logic ---------- */
global.__onlineCache = MOCK ? onlineMock() : [];
global.__onlineTotal = MOCK ? global.__onlineCache.length : 0;
global.__onlineLoaded = MOCK;
global.__onlineError = null;
function onlineMock() {
  const a = [];
  for (let i = 1; i <= 12; i++) a.push(i);
  return a;
}
function onlineFail(reason) {
  global.__onlineError = reason || 'online check failed';
  global.__onlineLoaded = false;
  return [];
}
function onlineOk(nos, total) {
  global.__onlineError = null;
  global.__onlineLoaded = true;
  global.__onlineTotal = total == null ? nos.length : total;
  global.__onlineCache = nos;
  return nos;
}
async function refreshOnline(cfg) {
  global.__onlineError = null;
  if (MOCK) {
    return onlineOk(onlineMock());
  }
  const ep = materializeBookPlaceholders(cfg).chapter_list_endpoint || '';
  if (!ep) return onlineFail('chapter_list_endpoint missing');
  if (ep.indexOf('REPLACE_WITH_BOOK_ID') >= 0) return onlineFail('chapter_list_endpoint has unreplaced book_id placeholder');
  const sp = localPath(cfg.session_file || './publish-session.json');
  if (!fs.existsSync(sp)) return onlineFail('session missing');
  let s = null;
  try { s = jread(sp); } catch (e) { return onlineFail('session corrupt'); }
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, 15000);
  try {
    const res = await fetch(ep, {
      headers: { 'Cookie': s.cookie || '', 'X-Secsdk-Csrf-Token': s.csrfToken || '' },
      signal: ctl.signal
    });
    if (!res.ok) return onlineFail('HTTP ' + res.status);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { return onlineFail('invalid chapter_list response'); }
    if (!data || typeof data !== 'object') return onlineFail('empty chapter_list response');
    if (data.code !== undefined && data.code !== null && Number(data.code) !== 0) {
      return onlineFail('chapter_list API error code=' + data.code +
        (data.message ? ': ' + data.message : ''));
    }
    const d = data.data || {};
    const total = typeof d.total_count === 'number' ? d.total_count : null;
    const list = Array.isArray(d.item_list) ? d.item_list : null;
    if (list) {
      const nos = list.map(function (it) { return Number(it && it.index); })
        .filter(function (n) { return Number.isInteger(n) && n > 0; });
      if (nos.length) return onlineOk(nos, total);
    }
    /* Compatibility fallback: older field names / title parsing. */
    const arr = d.chapters || d.list || data.chapters || [];
    const fallback = [];
    for (const it of arr) {
      const t = String(it.title || it.chapterName || it.name || '');
      const m = t.match(/(\d+)/);
      if (m) fallback.push(parseInt(m[1], 10));
    }
    if (fallback.length) return onlineOk(fallback, total);
    if (total != null && total > 0) {
      const a = [];
      for (let i = 1; i <= total; i++) a.push(i);
      return onlineOk(a, total);
    }
    /* A valid response with zero published chapters is success, not failure. */
    return onlineOk([], total);
  } catch (e) {
    /* timeout / network error: surface as an explicit check failure instead
     * of pretending the book has zero published chapters. */
    return onlineFail(String((e && e.message) || e));
  } finally {
    clearTimeout(timer);
  }
}
function computeCheck(cfg) {
  const report = reportFor(cfg, R.reportPath);
  const localNos = (report.chapters || [])
    .map(function (c) { return c.chapterNo; })
    .filter(function (n) { return typeof n === 'number'; })
    .sort(function (a, b) { return a - b; });
  const maxLocal = localNos.length ? localNos[localNos.length - 1] : 0;
  const online = global.__onlineCache || [];
  const onlineSet = new Set(online);
  let maxCont = 0;
  for (let n = 1; n <= maxLocal; n++) {
    if (onlineSet.has(n)) maxCont = n; else break;
  }
  const resumeFrom = maxCont + 1;
  const prog = getProgress();
  const completed = Array.isArray(prog.completed) ? prog.completed.slice() : [];
  const auditPending = Array.isArray(prog.auditPending) ? prog.auditPending : [];
  for (const n of auditPending) if (completed.indexOf(n) < 0) completed.push(n);
  const published = localNos.filter(function (n) { return onlineSet.has(n); });
  const pending = localNos.filter(function (n) {
    return n >= resumeFrom && completed.indexOf(n) < 0;
  });
  return {
    totalLocal: localNos.length,
    publishedCount: published.length,
    onlineMax: maxCont,
    resumeFrom: resumeFrom,
    pendingCount: pending.length,
    warning: report.warning || '',
    pendingNos: pending,
    completedCount: completed.length,
    bookId: cfg.book_id || '',
    at: now()
  };
}

/* ---------- qidian session / online count (isolated from fanqie) ---------- */
const Q_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
function qidianCookieHeader(s) {
  if (!s) return '';
  if (Array.isArray(s.cookies) && s.cookies.length) {
    return s.cookies.map(function (c) { return String(c.name) + '=' + String(c.value); }).join('; ');
  }
  return String(s.cookie || '');
}
function qidianSessionState(cfg) {
  const p = MOCK ? RQ.sessionPath : localPath(cfg.session_file || './qidian-session.json');
  if (!fs.existsSync(p)) return { valid: false, source: 'none', state: 'none' };
  let s = null;
  try { s = jread(p); } catch (e) { return { valid: false, source: 'invalid', state: 'corrupt' }; }
  if (!s || typeof s !== 'object') return { valid: false, source: 'invalid', state: 'corrupt' };
  const cookies = Array.isArray(s.cookies) ? s.cookies : [];
  const hasPub = cookies.some(function (c) {
    return c && c.name === 'pubtoken' && Boolean(c.value);
  }) || /(?:^|;\s*)pubtoken=[^;]+/.test(String(s.cookie || ''));
  if (!hasPub) return { valid: false, source: 'invalid', state: 'corrupt' };
  const ts = s.obtainedAt ? Date.parse(s.obtainedAt) : NaN;
  if (!isFinite(ts)) return { valid: false, source: 'invalid', state: 'corrupt' };
  if (Date.now() - ts > Q_SESSION_TTL_MS) return { valid: false, source: 'expired', state: 'expired' };
  return {
    valid: true,
    source: MOCK ? (s.source || 'mock-qidian-scan') : 'qidian-session.json',
    state: 'fresh'
  };
}

/* result.volumes[].chapters[] -> just a count. Volume-relative chapter numbers
 * are deliberately not compared one by one; only the total is needed. */
function parseQidianVolumes(data) {
  /* Qidian Contentv3 returns 1000000 as the success returnCode/code; 0 only
   * appears in synthetic fixtures. Any other code is a genuine API failure. */
  const codes = [data && data.returnCode, data && data.code]
    .filter(function (v) { return v !== undefined && v !== null && v !== ''; });
  for (const c of codes) {
    const n = Number(c);
    if (!Number.isFinite(n) || (n !== 1000000 && n !== 0)) {
      const msg = (data && (data.returnMsg || data.message)) || '';
      return { error: 'chapter_list API error code=' + c + (msg ? ': ' + msg : ''),
        count: 0, numbers: [], volumes: 0 };
    }
  }
  const volumes = (((data || {}).result || {}).volumes) || [];
  const numbers = [];
  let counted = 0;
  for (const v of volumes) {
    const list = (v && v.chapters) || [];
    counted += list.length;
    for (const c of list) {
      let raw = null;
      if (c && typeof c === 'object') {
        if (c.chapterNo !== undefined) raw = c.chapterNo;
        else if (c.index !== undefined) raw = c.index;
        else if (c.no !== undefined) raw = c.no;
      } else if (typeof c === 'number') raw = c;
      const n = Number(raw);
      if (Number.isInteger(n) && n > 0) numbers.push(n);
    }
  }
  return { count: numbers.length ? numbers.length : counted, numbers: numbers, volumes: volumes.length };
}
function qidianOnlineFixture() {
  const f = process.env.FANQIE_TEST_QIDIAN_CHAPTERS || '';
  if (f && fs.existsSync(localPath(f))) {
    try { return parseQidianVolumes(jread(localPath(f))); } catch (e) { /* fall through */ }
  }
  const vol1 = [];
  for (let i = 1; i <= 5; i++) vol1.push({ chapterNo: i });
  const vol2 = [];
  for (let i = 1; i <= 7; i++) vol2.push({ chapterNo: i });
  return parseQidianVolumes({ result: { volumes: [{ chapters: vol1 }, { chapters: vol2 }] } });
}
global.__qidianOnline = { count: 0, numbers: [], volumes: 0 };
global.__qidianOnlineError = null;
global.__qidianOnlineLoaded = MOCK;
function qidianOnlineFail(reason) {
  global.__qidianOnlineError = reason || 'online check failed';
  global.__qidianOnlineLoaded = false;
  global.__qidianOnlineLoaded = false;
  global.__qidianOnline = { count: 0, numbers: [], volumes: 0 };
  return global.__qidianOnline;
}
async function refreshQidianOnline(cfg) {
  global.__qidianOnlineError = null;
  if (MOCK || process.env.FANQIE_TEST_QIDIAN_CHAPTERS) {
    global.__qidianOnline = qidianOnlineFixture();
    global.__qidianOnlineLoaded = true;
    return global.__qidianOnline;
  }
  const ep = cfg.chapter_list_endpoint || '';
  const sp = localPath(cfg.session_file || './qidian-session.json');
  if (!ep) return qidianOnlineFail('chapter_list_endpoint missing');
  if (!fs.existsSync(sp)) return qidianOnlineFail('session missing');
  let s = null;
  try { s = jread(sp); } catch (e) { return qidianOnlineFail('session corrupt'); }
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, 15000);
  try {
    const res = await fetch(ep, {
      headers: { 'Cookie': qidianCookieHeader(s) },
      signal: ctl.signal
    });
    if (!res.ok) return qidianOnlineFail('HTTP ' + res.status);
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { return qidianOnlineFail('invalid chapter_list response'); }
    if (!data || typeof data !== 'object') return qidianOnlineFail('empty chapter_list response');
    const parsed = parseQidianVolumes(data);
    if (parsed.error) return qidianOnlineFail(parsed.error);
    global.__qidianOnline = parsed;
    global.__qidianOnlineLoaded = true;
    return global.__qidianOnline;
  } catch (e) {
    /* timeout / network / bad response: surfaced as an explicit error so
     * publishing cannot proceed with a fabricated zero-chapter baseline. */
    return qidianOnlineFail(String((e && e.message) || e));
  } finally {
    clearTimeout(timer);
  }
}
function qLog(entry) {
  try {
    fs.mkdirSync(path.dirname(RQ.logPath), { recursive: true });
    fs.appendFileSync(RQ.logPath, JSON.stringify(entry) + '\n', 'utf8');
  } catch (e) { /* best effort */ }
}
/* Recover the qidian ledger from the online count at check time. Guardrails
 * prevent a flaky/empty response from clearing progress. */
function calibrateQProgressFromCheck(cfg) {
  const report = reportFor(cfg, RQ.reportPath);
  const localNos = (report.chapters || [])
    .map(function (c) { return c.chapterNo; })
    .filter(function (n) { return typeof n === 'number'; });
  const maxLocal = localNos.length ? Math.max.apply(null, localNos) : 0;
  const online = global.__qidianOnline || { count: 0 };
  const publishedCount = Number(online.count) || 0;
  if (!Number.isInteger(publishedCount) || publishedCount <= 0 || publishedCount > maxLocal) {
    return false;
  }
  if (Array.isArray(online.numbers) && online.numbers.length) {
    const bad = online.numbers.some(function (n) {
      const v = Number(n);
      return !Number.isInteger(v) || v <= 0 || v > maxLocal;
    });
    if (bad) return false;
  }
  const prog = getQProgress();
  const before = Array.isArray(prog.completed) ? prog.completed.slice() : [];
  const after = [];
  for (let i = 1; i <= publishedCount; i++) after.push(i);
  const stale = before.length !== publishedCount ||
    before.some(function (n, i) { return n !== after[i]; }) ||
    (prog.lastChapterNo || 0) !== publishedCount || Boolean(prog.paused);
  if (!stale) return false;
  prog.completed = after;
  prog.lastChapterNo = publishedCount;
  prog.paused = null;
  if (Array.isArray(prog.failed)) {
    prog.failed = prog.failed.filter(function (f) {
      return Number(f && f.chapterNo) > publishedCount;
    });
  }
  if (Array.isArray(prog.auditPending)) {
    prog.auditPending = prog.auditPending.filter(function (n) {
      return Number(n) > publishedCount;
    });
  }
  prog.updatedAt = now();
  saveQProgress(prog);
  qLog({
    at: now(), kind: 'check-calibrated',
    before: before, after: after,
    failedAfter: prog.failed, pausedAfter: prog.paused,
    auditPendingAfter: prog.auditPending
  });
  return true;
}

function computeQidianCheck(cfg) {
  const report = reportFor(cfg, RQ.reportPath);
  const localNos = (report.chapters || [])
    .map(function (c) { return c.chapterNo; })
    .filter(function (n) { return typeof n === 'number'; })
    .sort(function (a, b) { return a - b; });
  const maxLocal = localNos.length ? localNos[localNos.length - 1] : 0;
  const online = global.__qidianOnline || { count: 0 };
  const publishedCount = Math.max(0, Number(online.count) || 0);
  const onlineMax = Math.min(publishedCount, maxLocal);
  const resumeFrom = onlineMax + 1;
  const prog = getQProgress();
  const completed = Array.isArray(prog.completed) ? prog.completed.slice() : [];
  const auditPending = Array.isArray(prog.auditPending) ? prog.auditPending : [];
  /* pending is defined by the online count, not by the stale local ledger.
   * auditPending chapters above the online count stay excluded to avoid
   * resubmitting chapters that are in asynchronous review. */
  const pending = localNos.filter(function (n) {
    return n >= resumeFrom && completed.indexOf(n) < 0 && auditPending.indexOf(n) < 0;
  });
  return {
    totalLocal: localNos.length,
    publishedCount: publishedCount,
    onlineMax: onlineMax,
    onlineVolumes: online.volumes || 0,
    resumeFrom: resumeFrom,
    pendingCount: pending.length,
    pendingNos: pending,
    completedCount: completed.length,
    cbid: cfg.cbid || '',
    warning: report.warning || '',
    at: now()
  };
}

/* ---------- qidian login via the installed puppeteer-core (QR only) ---------- */
/* Shared login browser launcher: one window size for both platforms. */
function loginWindow(cfg) {
  const w = (cfg && cfg.login_window) || {};
  const width = parseInt(w.width, 10) || 1440;
  const height = parseInt(w.height, 10) || 900;
  return { width: width, height: height };
}
async function launchBrowser(det, cfg, extra) {
  const win = loginWindow(cfg);
  let puppeteer;
  try {
    puppeteer = (await import('puppeteer-core')).default;
  } catch (e) {
    throw new Error('\u7f3a\u5c11\u6d4f\u89c8\u5668\u9a71\u52a8\u4f9d\u8d56 puppeteer-core\uff0c\u8bf7\u5728\u9879\u76ee\u76ee\u5f55\u6267\u884c npm install \u540e\u91cd\u542f\u9762\u677f\uff1a' + String((e && e.message) || e));
  }
  return puppeteer.launch(Object.assign({
    executablePath: det.path,
    headless: false,
    defaultViewport: win,
    args: [
      '--no-sandbox',
      '--window-size=' + win.width + ',' + win.height,
      '--start-maximized'
    ]
  }, extra || {}));
}
async function setLoginViewport(page, cfg) {
  const win = loginWindow(cfg);
  try { await page.setViewport({ width: win.width, height: win.height }); } catch (e) { /* best effort */ }
}

async function doQidianLogin(cfg, isAborted) {
  const t = ((i18n().qidian || {}).loginErrors || {});
  const aborted = function () { return Boolean(isAborted && isAborted()); };
  if (aborted()) throw new Error('login-cancelled');
  const det = detectChrome(cfg);
  if (!det.path) throw new Error(t.chromeNotFound || 'chrome not found');
  if (!det.exists) throw new Error(fill(t.chromeMissing || 'chrome path missing: {path}', { path: det.path }));
  let browser = null;
  try {
    browser = await launchBrowser(det, cfg);
  } catch (e) {
    throw new Error(fill(t.launchFailed || 'launch failed: {error}', {
      error: String((e && e.message) || e)
    }));
  }
  try {
    const page = await browser.newPage();
    await setLoginViewport(page, cfg);
    await page.goto(cfg.login_url || 'https://write.qq.com/portal/dashboard/books',
      { waitUntil: 'domcontentloaded', timeout: 30000 });
    await new Promise(function (r) { setTimeout(r, 1500); });
    await tryClickScanTab(page);
    const deadline = Date.now() + (cfg.login_timeout_ms || 180000);
    while (Date.now() < deadline) {
      if (aborted()) throw new Error('login-cancelled');
      let cookies = [];
      try { cookies = await page.cookies(); } catch (e) { /* window closed */ }
      const pub = cookies.find(function (c) { return c && c.name === 'pubtoken' && c.value; });
      if (pub) {
        let ls = [];
        try {
          ls = await page.evaluate(function () {
            const out = [];
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              out.push({ name: k, value: localStorage.getItem(k) });
            }
            return out;
          });
        } catch (e) { /* no localStorage access */ }
        return {
          cookies: cookies,
          cookie: cookies.map(function (c) { return c.name + '=' + c.value; }).join('; '),
          localStorage: ls,
          pubtoken: pub.value,
          source: 'puppeteer-qr-scan'
        };
      }
      await new Promise(function (r) { setTimeout(r, 2000); });
    }
    throw new Error(t.timeout || 'qidian login timeout');
  } finally {
    await browser.close();
  }
}

/* ---------- real login via existing puppeteer-core (not executed in mock) ---------- */
/* CSRF source: the fanqie secsdk script monkey-patches fetch and injects the
 * token as a REQUEST header on POST/PUT/DELETE calls to fanqienovel.com.
 * Capture it from page.on('request'); response headers carry a different
 * token (x-ware-csrf-token) and document.cookie does not carry it at all. */
function attachCsrfCapture(page) {
  const state = { token: '' };
  page.on('request', function (req) {
    const m = String(req.method() || '').toUpperCase();
    if (m !== 'POST' && m !== 'PUT' && m !== 'DELETE') return;
    const u = String(req.url() || '');
    if (u.indexOf('fanqienovel.com') < 0) return;
    const h = req.headers() || {};
    for (const k of Object.keys(h)) {
      if (k.toLowerCase() !== 'x-secsdk-csrf-token') continue;
      const v = String(h[k] || '');
      if (v.length >= 20) state.token = v;
      break;
    }
  });
  return state;
}

/* Signals 1+2: URL has left the login page and there is a long-lived
 * session cookie (>=2 cookies, one with a long value, excluding analytics). */
async function probeLoginSignals(page) {
  const url = String(page.url() || '');
  const urlOk = !/\/writer\/login|passport|\/login(?:\/|\?|$)/i.test(url);
  let cookies = [];
  try { cookies = await page.cookies(); } catch (e) { /* window closed */ }
  const hasSession = cookies.some(function (c) {
    return c.value && c.value.length > 20 && !/^_|analytics|logger/i.test(c.name);
  });
  return { url: url, urlOk: urlOk, cookieOk: Boolean(hasSession && cookies.length >= 2), cookies: cookies };
}

/* Signal 3 (authoritative): book-manage does not redirect to login, and
 * account/info + book_list both return code===0 with user/book data. */
async function authorApiOk(page) {
  let data = null;
  try {
    data = await page.evaluate(async function () {
      const out = {};
      try {
        const a = await fetch('/api/author/account/info/v0/', { credentials: 'include' });
        out.account = await a.json();
      } catch (e) { out.account = { error: String(e) }; }
      try {
        const b = await fetch('/api/author/book/book_list/v0/?page_count=50&page_index=0&image_fmt_list=270x480',
          { credentials: 'include' });
        out.books = await b.json();
      } catch (e) { out.books = { error: String(e) }; }
      return out;
    });
  } catch (e) { return { ok: false, user: '', bookCount: 0 }; }
  const account = (data && data.account) || {};
  const books = (data && data.books) || {};
  const ad = account.data || {};
  const user = ad.author_name || ad.nick_name || ad.name ||
    (ad.author_info && ad.author_info.author_name) || '';
  const list = books.data && books.data.book_list;
  const ok = account.code === 0 && books.code === 0 && Boolean(user) && Array.isArray(list);
  return { ok: ok, user: String(user), bookCount: Array.isArray(list) ? list.length : 0 };
}

/* Best effort: land on the QR-code tab after the writer page opens. The phone
 * code path shows a slider captcha that cannot be driven by automation. */
async function tryClickScanTab(page) {
  try {
    await page.evaluate(function () {
      const wanted = ['\u626b\u7801\u767b\u5f55', '\u626b\u7801\u767b\u5165'];
      const nodes = Array.prototype.slice.call(
        document.querySelectorAll('div,span,li,a,button,p'));
      for (const el of nodes) {
        if (el.children.length) continue;
        const txt = (el.textContent || '').trim();
        if (wanted.indexOf(txt) >= 0) { el.click(); break; }
      }
    });
  } catch (e) { /* best effort only */ }
}

async function doPuppeteerLogin(cfg, isAborted) {
  const t = (i18n().panel || {}).loginErrors || {};
  const aborted = function () { return Boolean(isAborted && isAborted()); };
  if (aborted()) throw new Error('login-cancelled');
  const det = detectChrome(cfg);
  if (!det.path) throw new Error(t.chromeNotFound || 'chrome not found');
  if (!det.exists) throw new Error(fill(t.chromeMissing || 'chrome path missing: {path}', { path: det.path }));
  let browser = null;
  try {
    browser = await launchBrowser(det, cfg);
  } catch (e) {
    throw new Error(fill(t.launchFailed || 'launch failed: {error}', {
      error: String((e && e.message) || e)
    }));
  }
  try {
    const page = await browser.newPage();
    await setLoginViewport(page, cfg);
    const csrf = attachCsrfCapture(page);
    await page.goto('https://fanqienovel.com/main/writer/');
    await new Promise(function (r) { setTimeout(r, 1500); });
    await tryClickScanTab(page);
    const deadline = Date.now() + (cfg.login_timeout_ms || 180000);
    const manageUrl = 'https://fanqienovel.com/main/writer/book-manage';
    while (Date.now() < deadline) {
      if (aborted()) throw new Error('login-cancelled');
      const sig = await probeLoginSignals(page);
      if (sig.urlOk && sig.cookieOk) {
        if (!/\/main\/writer\/book-manage/i.test(sig.url)) {
          try {
            await page.goto(manageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
          } catch (e) { /* retry next tick */ }
        }
        const after = await probeLoginSignals(page);
        if (after.urlOk && after.cookieOk) {
          const api = await authorApiOk(page);
          if (api.ok) {
            const csrfDeadline = Math.min(Date.now() + 20000, deadline);
            while (!csrf.token && Date.now() < csrfDeadline) {
              if (aborted()) throw new Error('login-cancelled');
              await new Promise(function (r) { setTimeout(r, 500); });
            }
            if (!csrf.token) {
              /* Trigger one read-only POST so secsdk injects its request header. */
              try {
                await page.evaluate(async function () {
                  try {
                    await fetch('/api/author/book/book_list/v0/?page_count=1&page_index=0',
                      { method: 'POST', credentials: 'include' });
                  } catch (e) { /* ignore */ }
                });
              } catch (e) { /* ignore */ }
              const csrfDeadline2 = Math.min(Date.now() + 10000, deadline);
              while (!csrf.token && Date.now() < csrfDeadline2) {
                if (aborted()) throw new Error('login-cancelled');
                await new Promise(function (r) { setTimeout(r, 500); });
              }
            }
            if (!csrf.token) throw new Error(t.csrfMissing || 'csrf token missing');
            const fresh = await page.cookies();
            const ck = fresh.map(function (c) { return c.name + '=' + c.value; }).join('; ');
            return {
              cookie: ck, cookies: fresh, csrfToken: csrf.token, source: 'puppeteer-scan',
              user: api.user, bookCount: api.bookCount
            };
          }
        }
      }
      await new Promise(function (r) { setTimeout(r, 2000); });
    }
    throw new Error(t.timeout || 'login timeout or cancelled');
  } finally {
    await browser.close();
  }
}

/* ---------- spawn publish.mjs and parse its JSON output ---------- */
function spawnJson(args, extraEnv) {
  return new Promise(function (resolve) {
    const p = spawn(process.execPath, args, {
      cwd: __dirname,
      env: Object.assign({}, process.env, extraEnv || {})
    });
    let out = '', err = '';
    const timeoutMs = parseInt(process.env.FANQIE_CHILD_TIMEOUT_MS || '600000', 10);
    const timer = setTimeout(function () {
      try { p.kill(); } catch (e) { /* best effort */ }
      resolve({ code: 124, data: {
        fatal: 'timeout',
        message: '\u53d1\u5e03\u5b50\u8fdb\u7a0b\u8d85\u65f6\uff08' + timeoutMs + 'ms\uff09\uff0c\u5df2\u7ec8\u6b62\uff1b\u8bf7\u68c0\u67e5\u6d4f\u89c8\u5668\u4e0e\u7f51\u7edc\u540e\u91cd\u8bd5'
      }, stderr: err });
    }, timeoutMs);
    p.stdout.on('data', function (d) { out += d; });
    p.stderr.on('data', function (d) { err += d; });
    p.on('close', function (code) {
      clearTimeout(timer);
      let data = null;
      try { data = JSON.parse(out); } catch (e) { data = { raw: out }; }
      resolve({ code: code, data: data, stderr: err });
    });
  });
}

/* ---------- handlers ---------- */
function statusPayload() {
  const cfg = getCfg();
  const ss = sessionState(cfg);
  const ck = computeCheck(cfg);
  const report = reportFor(cfg, R.reportPath);
  const det = detectChrome(cfg);
  return {
    ok: true,
    platform: 'fanqie',
    mock: MOCK,
    chromePath: det.path,
    chromeSource: det.source,
    chromeFound: det.exists,
    loginValid: ss.valid,
    sessionSource: ss.source,
    chapterDir: cfg.chapter_dir || '',
    bookUrl: cfg.book_url || '',
    bookId: cfg.book_id || '',
    onlineLoaded: Boolean(global.__onlineLoaded),
    onlineError: global.__onlineError || '',
    publishedCount: ck.publishedCount,
    resumeFrom: ck.resumeFrom,
    pendingCount: ck.pendingCount,
    totalLocal: ck.totalLocal,
    completedCount: ck.completedCount,
    configPath: R.configPath,
    progressPath: R.progressPath,
    warning: report.warning || ''
  };
}

function qidianStatusPayload() {
  const cfg = getQCfg();
  const ss = qidianSessionState(cfg);
  const ck = computeQidianCheck(cfg);
  const report = reportFor(cfg, RQ.reportPath);
  const det = detectChrome(cfg, getQCfg, saveQCfg);
  return {
    ok: true,
    platform: 'qidian',
    mock: MOCK,
    chromePath: det.path,
    chromeSource: det.source,
    chromeFound: det.exists,
    loginValid: ss.valid,
    sessionSource: ss.source,
    sessionState: ss.state,
    chapterDir: cfg.chapter_dir || '',
    bookUrl: cfg.book_url || '',
    cbid: cfg.cbid || '',
    bookId: cfg.cbid || '',
    volumeMode: cfg.volume_mode || 'manual',
    onlineLoaded: Boolean(global.__qidianOnlineLoaded),
    onlineError: global.__qidianOnlineError || '',
    publishedCount: ck.publishedCount,
    onlineVolumes: ck.onlineVolumes,
    resumeFrom: ck.resumeFrom,
    pendingCount: ck.pendingCount,
    totalLocal: ck.totalLocal,
    completedCount: ck.completedCount,
    configPath: RQ.configPath,
    progressPath: RQ.progressPath,
    warning: report.warning || ''
  };
}

/* Platform-aware status wrapper: default stays exactly the fanqie payload. */
function statusPayloadFor(platform) {
  return platform === 'qidian' ? qidianStatusPayload() : statusPayload();
}

function handleQidianConfig(body) {
  const cfg = getQCfg();
  if (typeof body.chapterDir === 'string' && body.chapterDir.trim()) {
    const resolved = resolveConfigChapterDir(body.chapterDir, cfg);
    if (!resolved.ok) {
      const diag = dirDiagnostics(body.chapterDir);
      return { ok: false, platform: 'qidian', chapterCount: 0, dirExists: false,
        chapterDir: body.chapterDir.trim(), warning: resolved.message,
        message: resolved.message, error: resolved.message };
    }
    cfg.chapter_dir = resolved.value;
  }
  /* Always force a fresh report on save, even when the directory path is
   * unchanged, so edited source chapters are visible immediately. */
  if (!MOCK) { try { fs.unlinkSync(RQ.reportPath); } catch (e) { /* ignore */ } }
  invalidateReportCache();
  if (typeof body.bookUrl === 'string' && body.bookUrl.trim()) {
    cfg.book_url = body.bookUrl.trim();
    const id = extractCbid(cfg.book_url);
    if (id) cfg.cbid = id;
  }
  /* Fill any unreplaced CBID placeholders in Qidian URLs from the parsed cbid
   * so panel-driven publishing never navigates to a template URL. */
  if (cfg.cbid && /^\d{10,}$/.test(String(cfg.cbid))) {
    for (const key of ['publish_page', 'volume_manage_url', 'chapter_list_endpoint']) {
      if (typeof cfg[key] === 'string' && cfg[key].indexOf('REPLACE_WITH_CBID') >= 0) {
        cfg[key] = cfg[key].split('REPLACE_WITH_CBID').join(cfg.cbid);
      }
    }
  }
  saveQCfg(cfg);
  const report = reportFor(cfg, RQ.reportPath);
  const diag = dirDiagnostics(cfg.chapter_dir);
  return {
    ok: true,
    platform: 'qidian',
    cbid: cfg.cbid || '',
    bookId: cfg.cbid || '',
    bookUrl: cfg.book_url || '',
    chapterDir: cfg.chapter_dir || '',
    chapterCount: Array.isArray(report.chapters) ? report.chapters.length : diag.chapterCount,
    dirExists: diag.dirExists,
    warning: report.warning || diag.warning || '',
    configPath: RQ.configPath,
    mock: MOCK
  };
}

function handleConfig(body) {
  const cfg = getCfg();
  if (typeof body.chapterDir === 'string' && body.chapterDir.trim()) {
    const resolved = resolveConfigChapterDir(body.chapterDir, cfg);
    if (!resolved.ok) {
      const diag = dirDiagnostics(body.chapterDir);
      return { ok: false, chapterCount: 0, dirExists: false,
        chapterDir: body.chapterDir.trim(), warning: resolved.message,
        message: resolved.message, error: resolved.message };
    }
    cfg.chapter_dir = resolved.value;
  }
  /* Always force a fresh report on save, even when the directory path is
   * unchanged, so edited source chapters are visible immediately. */
  if (!MOCK) { try { fs.unlinkSync(R.reportPath); } catch (e) { /* ignore */ } }
  invalidateReportCache();
  if (typeof body.bookUrl === 'string' && body.bookUrl.trim()) {
    cfg.book_url = body.bookUrl.trim();
    const id = extractBookId(cfg.book_url);
    if (id) cfg.book_id = id;
  }
  materializeBookPlaceholders(cfg);
  saveCfg(cfg);
  const report = reportFor(cfg, R.reportPath);
  const diag = dirDiagnostics(cfg.chapter_dir);
  return {
    ok: true,
    bookId: cfg.book_id || '',
    bookUrl: cfg.book_url || '',
    chapterDir: cfg.chapter_dir || '',
    chapterCount: Array.isArray(report.chapters) ? report.chapters.length : diag.chapterCount,
    dirExists: diag.dirExists,
    warning: report.warning || diag.warning || '',
    configPath: R.configPath,
    mock: MOCK
  };
}

async function handleQidianLogin(body) {
  if (MOCK) {
    jwrite(RQ.sessionPath, {
      cookies: [{ name: 'pubtoken', value: 'mock-pubtoken', domain: '.qq.com', path: '/' }],
      cookie: 'pubtoken=mock-pubtoken',
      localStorage: [],
      source: 'mock-qidian-scan',
      obtainedAt: now()
    });
    return {
      ok: true, mock: true, platform: 'qidian', source: 'mock-qidian-scan',
      message: 'mock qidian login ok, session written to temp copy'
    };
  }
  const cfg = getQCfg();
  const t = ((i18n().qidian || {}).loginErrors || {});
  const cur = qidianSessionState(cfg);
  if (cur.valid && body.force !== true) {
    return { ok: true, platform: 'qidian', alreadyValid: true, source: cur.source,
      message: 'session already valid; pass force=true to rescan' };
  }
  try {
    const s = await doQidianLogin(cfg, body.__isAborted);
    jwrite(RQ.sessionPath, Object.assign(s, { obtainedAt: now() }));
    return { ok: true, platform: 'qidian', source: s.source, message: t.loginOk || 'login ok' };
  } catch (e) {
    const msg = String((e && e.message) || e);
    return { ok: false, platform: 'qidian', message: msg, error: msg };
  }
}

async function handleLogin(body) {
  if (MOCK) {
    jwrite(R.sessionPath, {
      cookie: 'mock-cookie',
      csrfToken: 'mock-csrf-token',
      source: 'mock-scan',
      obtainedAt: now()
    });
    return { ok: true, mock: true, source: 'mock-scan', message: 'mock login ok, session written to temp copy' };
  }
  const cfg = getCfg();
  const t = (i18n().panel || {}).loginErrors || {};
  const cur = sessionState(cfg);
  if (cur.valid && body.force !== true) {
    return { ok: true, alreadyValid: true, source: cur.source,
      message: 'session already valid; pass force=true to rescan' };
  }
  try {
    const s = await doPuppeteerLogin(cfg, body.__isAborted);
    jwrite(localPath(cfg.session_file || './publish-session.json'),
      Object.assign(s, { obtainedAt: now() }));
    return { ok: true, source: s.source, message: t.loginOk || 'login ok' };
  } catch (e) {
    /* Always return both fields so the panel can show the real reason. */
    const msg = String((e && e.message) || e);
    return { ok: false, message: msg, error: msg };
  }
}

async function handleQidianCheck(body) {
  const cfg = getQCfg();
  global.__qidianOnline = await refreshQidianOnline(cfg);
  const failed = Boolean(global.__qidianOnlineError);
  if (!failed) calibrateQProgressFromCheck(cfg);
  const ck = computeQidianCheck(cfg);
  return {
    ok: !failed, onlineError: global.__qidianOnlineError || '',
    message: global.__qidianOnlineError || '',
    mock: MOCK, platform: 'qidian', cbid: cfg.cbid || '',
    bookUrl: cfg.book_url || '', chapterDir: cfg.chapter_dir || '',
    onlineTotal: global.__qidianOnline.count || 0,
    onlineVolumes: global.__qidianOnline.volumes || 0,
    ck: ck
  };
}

async function handleCheck(body) {
  const cfg = getCfg();
  global.__onlineCache = await refreshOnline(cfg);
  const failed = Boolean(global.__onlineError);
  const ck = computeCheck(cfg);
  return {
    ok: !failed, onlineError: global.__onlineError || '',
    message: global.__onlineError || '',
    mock: MOCK, bookUrl: cfg.book_url || '', chapterDir: cfg.chapter_dir || '',
    onlineTotal: global.__onlineTotal || 0, ck: ck
  };
}

/* Convert a publish.mjs child result into panel-facing fields. Never claim a
 * chapter was submitted unless the child reported status='submitted'. */
function applyPublishResult(base, result) {
  const payload = (result && result.data) || result || {};
  const rows = Array.isArray(payload.results) ? payload.results : [];
  base.ok = !payload.paused && result && result.code === 0;
  base.submitted = rows.some(function (r) { return r && r.status === 'submitted'; });
  base.chapters = rows.map(function (r) {
    return { chapterNo: r.chapterNo, status: r.status, message: r.message || '' };
  });
  base.results = base.chapters;
  base.summary = payload.summary || null;
  base.failed = payload.failed || null;
  base.paused = payload.paused || null;
  base.result = result;
  const childMsg = payload && (payload.message || payload.fatal || payload.raw);
  base.message = base.submitted
    ? 'child reported submitted chapters'
    : (childMsg ? String(childMsg).slice(0, 800)
      : 'no chapter was confirmed submitted by the child process');
  return base;
}

/* One active publish at a time: concurrent confirms would race on the shared
 * progress ledger and could submit the same chapter twice. */
let publishInFlight = false;
function busyPublishResult() {
  const msg = 'publish already in progress; wait for the current batch to finish';
  return {
    ok: false, submitted: false,
    paused: { chapterNo: null, reason: 'busy', message: msg },
    message: msg
  };
}

async function handleQidianPublish(body) {
  if (publishInFlight) return busyPublishResult();
  publishInFlight = true;
  try {
    const cfg = getQCfg();
    const count = Math.max(1, Math.min(90, parseInt(body.count, 10) || 10));
    const confirm = body.confirm === true;
    /* Preview is strictly offline; only a real confirm refreshes online state. */
    if (confirm) {
      global.__qidianOnline = await refreshQidianOnline(cfg);
      if (global.__qidianOnlineError) {
        const msg = 'qidian online check failed; paused to avoid duplicate submit: '
          + global.__qidianOnlineError;
        return {
          ok: false, submitted: false, platform: 'qidian',
          paused: { chapterNo: null, reason: 'online-check-failed', message: msg },
          message: msg
        };
      }
    }
    const ck = computeQidianCheck(cfg);
    const selected = ck.pendingNos.slice(0, count);
    const base = {
      ok: true,
      at: now(),
      mock: MOCK,
      platform: 'qidian',
      cbid: cfg.cbid || '',
      resumeFrom: ck.resumeFrom,
      requested: count,
      submitted: false,
      preview: !confirm,
      planned: selected.length,
      chapters: selected,
      from: selected.length ? selected[0] : null,
      to: selected.length ? selected[selected.length - 1] : null
    };
    if (!confirm) {
      base.message = 'preview only: no network call, no submit';
      return base;
    }
    if (MOCK) {
      const prog = getQProgress();
      prog.completed = Array.isArray(prog.completed) ? prog.completed : [];
      for (const n of selected) if (prog.completed.indexOf(n) < 0) prog.completed.push(n);
      prog.lastChapterNo = selected.length ? selected[selected.length - 1] : (prog.lastChapterNo || 0);
      prog.updatedAt = now();
      saveQProgress(prog);
      const msg = ((i18n().qidian || {}).messages || {}).mockSubmit || 'mock qidian submit';
      base.simulated = true;
      base.submitted = false;
      base.chapters = selected.map(function (n) {
        return { chapterNo: n, status: 'submitted', message: 'mock only' };
      });
      base.results = base.chapters;
      base.message = msg;
      return base;
    }
    /* Child reads --config-file directly: materialize the fallback template and
     * the detected Chrome path so publishing works on a fresh ZIP. */
    detectChrome(getQCfg(), getQCfg, saveQCfg);
    if (!fs.existsSync(RQ.configPath)) saveQCfg(getQCfg());
    const args = [
      path.join(__dirname, 'qidian-publish.mjs'),
      '--confirm', '--from', String(ck.resumeFrom), '--count', String(count),
      '--config-file', RQ.configPath,
      '--progress-file', RQ.progressPath,
      '--log-file', RQ.logPath
    ];
    /* Same real-result contract as fanqie: never claim submitted without child data. */
    const fake = process.env.FANQIE_TEST_QIDIAN_PUBLISH_RESULT || '';
    const result = fake ? jread(localPath(fake)) : await spawnJson(args);
    return applyPublishResult(base, result);
  } finally {
    publishInFlight = false;
  }
}

async function handlePublish(body) {
  if (publishInFlight) return busyPublishResult();
  publishInFlight = true;
  try {
    const cfg = getCfg();
    const count = Math.max(1, Math.min(90, parseInt(body.count, 10) || 10));
    const confirm = body.confirm === true;
    /* Calibrate from the read-only chapter_list total_count before submitting;
     * on failure, stop instead of assuming zero chapters are online. Preview
     * stays strictly offline with zero network calls. */
    if (confirm) {
      global.__onlineCache = await refreshOnline(cfg);
      if (global.__onlineError) {
        const msg = 'fanqie online check failed; paused to avoid duplicate submit: '
          + global.__onlineError;
        return {
          ok: false, submitted: false,
          paused: { chapterNo: null, reason: 'online-check-failed', message: msg },
          message: msg
        };
      }
    }
    const ck = computeCheck(cfg);
    const selected = ck.pendingNos.slice(0, count);
    const base = {
      ok: true,
      at: now(),
      mock: MOCK,
      bookId: cfg.book_id || '',
      resumeFrom: ck.resumeFrom,
      requested: count,
      submitted: false,
      preview: !confirm,
      planned: selected.length,
      chapters: selected,
      from: selected.length ? selected[0] : null,
      to: selected.length ? selected[selected.length - 1] : null
    };
    if (!confirm) {
      base.message = 'preview only: no network call, no submit';
      return base;
    }
    if (MOCK) {
      const prog = getProgress();
      prog.completed = Array.isArray(prog.completed) ? prog.completed : [];
      for (const n of selected) if (prog.completed.indexOf(n) < 0) prog.completed.push(n);
      prog.lastChapterNo = selected.length ? selected[selected.length - 1] : (prog.lastChapterNo || 0);
      prog.updatedAt = now();
      saveProgress(prog);
      base.simulated = true;
      base.submitted = false;
      base.chapters = selected.map(function (n) {
        return { chapterNo: n, status: 'submitted', message: 'mock only' };
      });
      base.results = base.chapters;
      base.message = 'mock submit: progress written to temp copy, no real chapter submitted';
      return base;
    }
    const args = [
      path.join(__dirname, 'publish.mjs'),
      '--confirm', '--from', String(ck.resumeFrom), '--count', String(count),
      '--progress-file', R.progressPath
    ];
    /* Pass the detected browser path to the MCP driver used by publish.mjs. */
    const det = detectChrome(cfg);
    const env = det.path ? { FANQIE_CHROME_PATH: det.path } : {};
    /* Test hook: feed a synthetic child result without launching a browser. */
    const fake = process.env.FANQIE_TEST_PUBLISH_RESULT || '';
    const result = fake ? jread(localPath(fake)) : await spawnJson(args, env);
    return applyPublishResult(base, result);
  } finally {
    publishInFlight = false;
  }
}

/* ---------- http plumbing ---------- */
function readBody(req) {
  return new Promise(function (resolve, reject) {
    let b = '';
    req.on('data', function (d) { b += d; });
    req.on('end', function () {
      try { resolve(b ? JSON.parse(b) : {}); } catch (e) { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}
function json(res, obj, code) {
  const s = JSON.stringify(obj);
  res.writeHead(code || 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(s)
  });
  res.end(s);
}
function sendFile(res, f, ct) {
  const b = fs.readFileSync(f);
  res.writeHead(200, { 'Content-Type': ct, 'Content-Length': b.length });
  res.end(b);
}

const server = http.createServer(async function (req, res) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  const aborted = { value: false };
  res.on('close', function () { if (!res.writableEnded) aborted.value = true; });
  const isAborted = function () { return aborted.value; };
  try {
    if (req.method === 'GET' && p === '/') return sendFile(res, R.panelPath, 'text/html; charset=utf-8');
    if (req.method === 'GET' && p === '/api/status') {
      return json(res, statusPayloadFor(platformOf(u.searchParams.get('platform'))));
    }
    if (req.method === 'GET' && p === '/api/i18n') return json(res, i18n());
    if (req.method === 'GET' && p === '/api/dirs') {
      return json(res, browseDir(u.searchParams.get('path')));
    }
    if (req.method === 'POST' && p === '/api/resolve-dir') {
      const b = await readBody(req);
      const cfg = platformOf(b.platform || u.searchParams.get('platform')) === 'qidian' ? getQCfg() : getCfg();
      return json(res, resolveChapterDirByName(b.name, b.files, cfg));
    }
    if (req.method === 'POST' && p === '/api/config') {
      const b = await readBody(req);
      return json(res, platformOf(b.platform || u.searchParams.get('platform')) === 'qidian'
        ? handleQidianConfig(b) : handleConfig(b));
    }
    if (req.method === 'POST' && p === '/api/login') {
      const b = await readBody(req);
      b.__isAborted = isAborted;
      return json(res, platformOf(b.platform || u.searchParams.get('platform')) === 'qidian'
        ? await handleQidianLogin(b) : await handleLogin(b));
    }
    if (req.method === 'POST' && p === '/api/check') {
      const b = await readBody(req);
      return json(res, platformOf(b.platform || u.searchParams.get('platform')) === 'qidian'
        ? await handleQidianCheck(b) : await handleCheck(b));
    }
    if (req.method === 'POST' && p === '/api/publish') {
      const b = await readBody(req);
      return json(res, platformOf(b.platform || u.searchParams.get('platform')) === 'qidian'
        ? await handleQidianPublish(b) : await handlePublish(b));
    }
    return json(res, { ok: false, error: 'not found', message: 'not found' }, 404);
  } catch (e) {
    const msg = String((e && e.message) || e);
    return json(res, { ok: false, error: msg, message: msg }, 500);
  }
});

function openBrowser(url) {
  if (NO_BROWSER) return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch (e) { /* best effort */ }
}

let port = BASE_PORT;
function listen() {
  const onErr = function (e) {
    if (e.code === 'EADDRINUSE' && port < BASE_PORT + 20) {
      port++;
      server.listen(port, '127.0.0.1', onReady);
    } else {
      console.error('server error: ' + e.message);
      process.exit(1);
    }
  };
  const onReady = function () {
    server.removeListener('error', onErr);
    const url = 'http://127.0.0.1:' + port + '/';
    console.log('panel ready: ' + url + ' (mock=' + MOCK + ')');
    openBrowser(url);
  };
  server.on('error', onErr);
  server.listen(port, '127.0.0.1', onReady);
}
listen();
