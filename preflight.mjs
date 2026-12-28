import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* Chinese literals are expressed as \uXXXX escapes to keep this source pure ASCII. */
const DI = '\u7b2c';
const ZHANG = '\u7ae0';
const WAN = '\u5b8c';
const LBRACKET = '\u3010';
const RBRACKET = '\u3011';
const CN_CHARS = '\u3007\u96f6\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341\u767e\u5343\u4e07';
const CN_DIGIT = {
  '\u3007': 0,
  '\u96f6': 0,
  '\u4e00': 1,
  '\u4e8c': 2,
  '\u4e09': 3,
  '\u56db': 4,
  '\u4e94': 5,
  '\u516d': 6,
  '\u4e03': 7,
  '\u516b': 8,
  '\u4e5d': 9
};
const CN_UNIT = {
  '\u5341': 10,
  '\u767e': 100,
  '\u5343': 1000
};
const CN_WAN = '\u4e07';

/* End-of-body marker: [ chapter N chapter 'done' ] with optional whitespace. */
const END_MARKER_RE = new RegExp('^' + LBRACKET + '\\s*' + DI + '\\s*([0-9]+)\\s*'
  + ZHANG + '\\s*' + WAN + '\\s*' + RBRACKET + '\\s*$');
/* Title form: chapter N <rest>, after the markdown hash has been stripped. */
const TITLE_NO_RE = new RegExp('^' + DI + '\\s*([0-9]+)\\s*' + ZHANG + '\\s*([\\s\\S]*)$');

/* Convert a Chinese numeral string to an integer, e.g. twelve or one-hundred-and-one. */
function cnToInt(s) {
  let total = 0;
  let section = 0;
  let num = 0;
  for (const ch of s) {
    if (Object.prototype.hasOwnProperty.call(CN_DIGIT, ch)) {
      num = CN_DIGIT[ch];
    } else if (Object.prototype.hasOwnProperty.call(CN_UNIT, ch)) {
      section += (num === 0 ? 1 : num) * CN_UNIT[ch];
      num = 0;
    } else if (ch === CN_WAN) {
      section += num;
      total += section * 10000;
      section = 0;
      num = 0;
    } else {
      return NaN;
    }
  }
  return total + section + num;
}

function toInt(s) {
  if (/^[0-9]+$/.test(s)) return parseInt(s, 10);
  return cnToInt(s);
}

/* Parse a chapter number from a filename: prefixed markers, 001, chapter-N, Chinese numerals. */
function parseChapterNo(filename) {
  const base = filename.replace(/\.(md|txt)$/i, '');
  let m = base.match(new RegExp(DI + '\\s*([0-9' + CN_CHARS + ']+)\\s*' + ZHANG));
  if (m) return toInt(m[1]);
  m = base.match(/chapter[\s._-]*([0-9]+)/i);
  if (m) return parseInt(m[1], 10);
  m = base.match(/([0-9]+)/);
  if (m) return parseInt(m[1], 10);
  m = base.match(new RegExp('[' + CN_CHARS + ']+'));
  if (m) return cnToInt(m[0]);
  return null;
}

/* Parse a chapter number from the '#' title line, e.g. '# chapter 1 title'. */
function parseTitleNo(title) {
  const m = String(title || '').trim().replace(/^#{1,6}\s*/, '').match(TITLE_NO_RE);
  return m ? parseInt(m[1], 10) : null;
}

/* True when the file uses the reliable end-of-body marker convention. */
function hasEndMarker(content) {
  return content.split(/\r?\n/).some(function (line) { return END_MARKER_RE.test(line.trim()); });
}

/*
 * Marker-based extraction.
 * Body = every line after the title line and before the end marker, blank lines preserved.
 * The marker line and everything after it (metadata fields) are discarded wholesale.
 * Never strip metadata by field prefix: fields can share a line and extra fields exist.
 */
function extractMarkerChapter(content, filename) {
  const lines = content.split(/\r?\n/);
  let titleLineIdx = -1;
  let title = '';
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t) {
      titleLineIdx = i;
      title = t.replace(/^#{1,6}\s*/, '').trim();
      break;
    }
  }
  let markerIdx = -1;
  let markerNo = null;
  for (let i = titleLineIdx + 1; i < lines.length; i++) {
    const m = lines[i].trim().match(END_MARKER_RE);
    if (m) {
      markerIdx = i;
      markerNo = parseInt(m[1], 10);
      break;
    }
  }
  let bodyLines = markerIdx >= 0 ? lines.slice(titleLineIdx + 1, markerIdx) : lines.slice(titleLineIdx + 1);
  while (bodyLines.length && bodyLines[0].trim() === '') bodyLines.shift();
  while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();
  return {
    title: title,
    body: bodyLines.join('\n'),
    titleChapterNo: parseTitleNo(title),
    filenameChapterNo: parseChapterNo(filename),
    markerChapterNo: markerNo,
    hasMarker: markerIdx >= 0
  };
}

const chapterPrefixRe = new RegExp('^' + DI + '\\s*[0-9' + CN_CHARS + ']+\\s*' + ZHANG + '\\s*');
const suffixRe = new RegExp('^' + DI + '\\s*[0-9' + CN_CHARS + ']+\\s*' + ZHANG + '\\s*([\\s\\S]*)$');

/* Title = normalized first non-empty line; fall back to filename when no chapter marker. */
function extractTitle(content, filename) {
  let first = '';
  for (const line of content.split(/\r?\n/)) {
    const t = line.trim();
    if (t) {
      first = t;
      break;
    }
  }
  first = first.replace(/^#{1,6}\s*/, '').trim();
  if (chapterPrefixRe.test(first)) return first;
  return filename.replace(/\.(md|txt)$/i, '');
}

function getSuffix(title) {
  const m = title.match(suffixRe);
  return (m ? m[1] : title).trim();
}

/* Count non-whitespace code points, a practical approximation of Chinese word count. */
function countWords(content) {
  return Array.from(content.replace(/\s/g, '')).length;
}

function naturalCompare(a, b) {
  if (a.chapterNo !== null && b.chapterNo !== null) {
    return a.chapterNo - b.chapterNo || a.filename.localeCompare(b.filename);
  }
  if (a.chapterNo !== null) return -1;
  if (b.chapterNo !== null) return 1;
  return a.filename.localeCompare(b.filename, undefined, { numeric: true });
}

function getArg(name) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return null;
}

function loadConfig() {
  let source = 'config.json';
  let cfgPath = path.join(__dirname, 'config.json');
  if (!fs.existsSync(cfgPath)) {
    source = 'config.example.json';
    cfgPath = path.join(__dirname, 'config.example.json');
  }
  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (e) {
    cfg = {};
  }
  return { cfg, source };
}

function loadI18n() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'i18n.zh.json'), 'utf8'));
  } catch (e) {
    return null;
  }
}

/*
 * Resolve the chapter directory.
 * A single chapter file path may be supplied as a positional argument or via
 * --chapter-file. When it is a bare filename it is resolved against chapter_dir
 * from the UTF-8 JSON config. Giving one file scans the whole directory.
 */
function resolveChapterDir(cfg) {
  const argv = process.argv.slice(2);
  let positional = null;
  for (const a of argv) {
    if (a.indexOf('--') === 0) continue;
    if (/\.(md|txt)$/i.test(a)) {
      positional = a;
      break;
    }
  }
  const singleArg = getArg('--chapter-file') || positional;
  const dirArg = getArg('--chapter-dir');
  const envDir = process.env.FANQIE_CHAPTER_DIR;
  let rawDir = dirArg || envDir || cfg.chapter_dir || '';
  if (!dirArg && !envDir && singleArg) {
    const candidate = path.resolve(__dirname, rawDir, singleArg);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      rawDir = path.dirname(candidate);
    }
  }
  return { chapterDir: path.resolve(__dirname, rawDir), singleArg: singleArg };
}

const QUOTA_LEVELS = [
  { key: 'lvl0_1', level: 'Lv0-1', limit: 20000 },
  { key: 'lvl2_3', level: 'Lv2-3', limit: 30000 },
  { key: 'lvl4plus', level: 'Lv4+', limit: 50000 }
];

function fill(tpl, vars) {
  let out = String(tpl);
  for (const k of Object.keys(vars)) {
    out = out.split('{' + k + '}').join(String(vars[k]));
  }
  return out;
}

function buildReport(chapterDir, i18n, cfg, source, singleArg) {
  const report = {
    generatedAt: new Date().toISOString(),
    chapterDir: chapterDir,
    configSource: source,
    summary: {},
    chapters: [],
    gaps: [],
    duplicateTitles: [],
    duplicateSuffixes: [],
    shortSuffixTitles: [],
    quota: { levels: [] },
    labels: i18n.labels,
    messages: [],
    allPass: false
  };
  if (singleArg) report.inputChapterFile = singleArg;

  const files = fs.existsSync(chapterDir) && fs.statSync(chapterDir).isDirectory()
    ? fs.readdirSync(chapterDir).filter(function (f) { return /\.(md|txt)$/i.test(f); })
    : [];

  if (files.length === 0) {
    report.messages.push(files.length === 0 && !fs.existsSync(chapterDir)
      ? i18n.errors.chapterDirMissing
      : i18n.errors.noFiles);
    report.fatal = !fs.existsSync(chapterDir) ? 'chapterDirMissing' : 'noFiles';
    return report;
  }

  const chapters = files.map(function (f) {
    const content = fs.readFileSync(path.join(chapterDir, f), 'utf8');
    if (hasEndMarker(content)) {
      const ex = extractMarkerChapter(content, f);
      return {
        chapterNo: ex.filenameChapterNo,
        filename: f,
        title: ex.title,
        suffix: getSuffix(ex.title),
        words: countWords(ex.title + '\n' + ex.body),
        issues: [],
        format: 'marker',
        titleChapterNo: ex.titleChapterNo,
        markerChapterNo: ex.markerChapterNo,
        hasMarker: ex.hasMarker,
        body: ex.body
      };
    }
    const title = extractTitle(content, f);
    return {
      chapterNo: parseChapterNo(f),
      filename: f,
      title: title,
      suffix: getSuffix(title),
      words: countWords(content),
      issues: []
    };
  });
  chapters.sort(naturalCompare);

  const titleCount = Object.create(null);
  const suffixCount = Object.create(null);
  chapters.forEach(function (c) {
    titleCount[c.title] = (titleCount[c.title] || 0) + 1;
    suffixCount[c.suffix] = (suffixCount[c.suffix] || 0) + 1;
  });
  const duplicateTitles = Object.keys(titleCount).filter(function (t) { return titleCount[t] > 1; });
  const duplicateSuffixes = Object.keys(suffixCount).filter(function (s) { return suffixCount[s] > 1; });
  const dupTitleSet = new Set(duplicateTitles);
  const dupSuffixSet = new Set(duplicateSuffixes);

  chapters.forEach(function (c) {
    if (c.chapterNo === null) c.issues.push('noChapterNo');
    if (!c.title) c.issues.push('noTitle');
    if (c.suffix.length < 2) {
      c.issues.push('shortSuffix');
      report.shortSuffixTitles.push(c.title);
    }
    if (dupTitleSet.has(c.title)) c.issues.push('duplicateTitle');
    if (dupSuffixSet.has(c.suffix)) c.issues.push('duplicateSuffix');
    if (!chapterPrefixRe.test(c.title)) c.issues.push('badTitleFormat');
    if (c.format === 'marker') {
      if (!c.hasMarker) c.issues.push('noEndMarker');
      if (c.titleChapterNo !== null && c.chapterNo !== null && c.titleChapterNo !== c.chapterNo) {
        c.issues.push('chapterNoMismatch');
      }
      if (c.markerChapterNo !== null && c.chapterNo !== null && c.markerChapterNo !== c.chapterNo) {
        c.issues.push('markerNoMismatch');
      }
      if (!c.body) c.issues.push('bodyEmpty');
    }
    c.valid = c.issues.length === 0;
  });

  const nums = chapters.map(function (c) { return c.chapterNo; })
    .filter(function (n) { return n !== null; })
    .sort(function (a, b) { return a - b; });
  if (nums.length) {
    for (let n = 1; n < nums[0]; n++) report.gaps.push(n);
    for (let i = 1; i < nums.length; i++) {
      for (let n = nums[i - 1] + 1; n < nums[i]; n++) report.gaps.push(n);
    }
  }

  const totalWords = chapters.reduce(function (s, c) { return s + c.words; }, 0);
  const sim = process.env.FANQIE_SIMULATE_TOTAL_WORDS;
  const quotaWords = sim && /^[0-9]+$/.test(sim) ? parseInt(sim, 10) : totalWords;

  QUOTA_LEVELS.forEach(function (q) {
    const exceeded = quotaWords > q.limit;
    const tpl = i18n.quota[exceeded ? 'exceeded' : 'ok'];
    report.quota.levels.push({
      level: q.level,
      limit: q.limit,
      words: quotaWords,
      exceeded: exceeded,
      message: fill(tpl, { words: quotaWords, level: q.level, limit: q.limit })
    });
  });

  const validCount = chapters.filter(function (c) { return c.valid; }).length;
  report.summary = {
    totalChapters: chapters.length,
    totalWords: totalWords,
    quotaWords: quotaWords,
    validChapters: validCount,
    invalidChapters: chapters.length - validCount
  };
  report.chapters = chapters;
  report.duplicateTitles = duplicateTitles;
  report.duplicateSuffixes = duplicateSuffixes;

  const markerCount = chapters.filter(function (c) { return c.format === 'marker'; }).length;
  report.format = markerCount === chapters.length ? 'marker' : (markerCount === 0 ? 'legacy' : 'mixed');
  if (markerCount > 0) report.issueLabels = i18n.issues;
  report.extractAllPass = markerCount === chapters.length && chapters.every(function (c) {
    return c.hasMarker && !!c.body && !c.issues.includes('chapterNoMismatch')
      && !c.issues.includes('markerNoMismatch') && !c.issues.includes('noChapterNo');
  });

  const allPass = report.gaps.length === 0 && duplicateTitles.length === 0
    && report.shortSuffixTitles.length === 0 && chapters.every(function (c) { return c.valid; });
  report.allPass = allPass;

  if (allPass) {
    report.messages.push(fill(i18n.summary.pass, { n: chapters.length, w: totalWords }));
  } else {
    report.messages.push(fill(i18n.summary.fail, {
      n: chapters.length,
      w: totalWords,
      g: report.gaps.length,
      d: duplicateTitles.length,
      s: report.shortSuffixTitles.length
    }));
  }
  report.quota.levels.forEach(function (q) { report.messages.push(q.message); });
  report.messages.push(i18n.summary.quotaNote);

  return report;
}

/* Write one UTF-8 body preview per marker-format chapter, and remove stale
 * previews left over from a previously configured chapter directory. */
function writeExtracted(report, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  const keep = new Set();
  report.chapters.forEach(function (c) {
    if (c.format !== 'marker' || typeof c.body !== 'string' || !c.body.trim()) return;
    const name = path.basename(c.filename, path.extname(c.filename)) + '.txt';
    const content = c.body.replace(/\s+$/, '') + '\n';
    fs.writeFileSync(path.join(outDir, name), content, 'utf8');
    written.push(name);
    keep.add(name);
  });
  try {
    fs.readdirSync(outDir).forEach(function (f) {
      if (f.endsWith('.txt') && !keep.has(f)) {
        try { fs.unlinkSync(path.join(outDir, f)); } catch (e) { /* best effort */ }
      }
    });
  } catch (e) { /* best effort */ }
  return written;
}

function emitReport(report) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

function main() {
  const i18n = loadI18n();
  if (!i18n) {
    process.stdout.write(JSON.stringify({ fatal: 'i18nMissing' }) + '\n');
    process.exit(1);
    return;
  }

  const { cfg, source } = loadConfig();
  const { chapterDir, singleArg } = resolveChapterDir(cfg);
  const report = buildReport(chapterDir, i18n, cfg, source, singleArg);

  if (report.fatal) {
    emitReport(report);
    process.exit(1);
    return;
  }

  const extractDirArg = getArg('--extract-dir');
  if (extractDirArg) {
    const outDir = path.resolve(__dirname, extractDirArg);
    report.extractedDir = outDir;
    report.extractedFiles = writeExtracted(report, outDir);
    report.extractedCount = report.extractedFiles.length;
  }

  emitReport(report);
  process.exit(report.allPass ? 0 : 1);
}

/* Entry point used by extract.mjs: scan the whole dir and write extracted previews. */
export function runExtract() {
  const i18n = loadI18n();
  if (!i18n) {
    process.stdout.write(JSON.stringify({ fatal: 'i18nMissing' }) + '\n');
    process.exit(1);
    return;
  }
  const { cfg, source } = loadConfig();
  const { chapterDir, singleArg } = resolveChapterDir(cfg);
  const report = buildReport(chapterDir, i18n, cfg, source, singleArg);
  if (report.fatal) {
    emitReport(report);
    process.exit(1);
    return;
  }
  const outArg = getArg('--extract-dir') || cfg.extract_dir || './extracted';
  const outDir = path.resolve(__dirname, outArg);
  report.extractedDir = outDir;
  report.extractedFiles = writeExtracted(report, outDir);
  report.extractedCount = report.extractedFiles.length;
  emitReport(report);
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
