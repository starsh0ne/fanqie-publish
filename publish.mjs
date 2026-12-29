/*
 * Programmatic batch publisher. No model, no tokens, no in-model body transfer.
 * Reads config + extracted report + title overrides + volume map, then submits
 * chapters in ascending chapter order via plain HTTP (cookie + csrf token).
 *
 * Safety valve:
 *   - default (no flag)            -> dry-run, offline, zero network calls
 *   - --dry-run                    -> same as default, explicit
 *   - --confirm                    -> really submit (config.confirm toggled true)
 *
 * Breakpoint resume:
 *   - successful chapters are recorded in publish-progress.json
 *   - on restart, any chapter already in completed[] is skipped
 *   - quota / audit blocks are logged to publish.log and PAUSE the run;
 *     no silent skip, no hard retry loops
 *
 * Constraints:
 *   - source is pure ASCII (non-ASCII count == 0)
 *   - every Chinese path / label is read from UTF-8 JSON, never inlined
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FLAG = {
  dryRun: '--dry-run',
  confirm: '--confirm',
  reset: '--reset-progress',
  simulate: '--simulate',
  stopAfter: '--stop-after',
  progressFile: '--progress-file',
  logFile: '--log-file',
  from: '--from',
  count: '--count',
  retryWait: '--retry-wait',
  retryMax: '--retry-max'
};

function hasFlag(name) {
  return process.argv.indexOf(name) >= 0;
}

function getArg(name) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return null;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', 'utf8');
}

/* Fresh clones have no extracted/report.json until the panel runs. Generate it
 * offline via preflight.mjs so CLI preview works out of the box. */
function ensureReport(cfg) {
  const rf = localPath(cfg.report_file || './extracted/report.json');
  if (fs.existsSync(rf)) return;
  let out = '';
  try {
    out = execFileSync(process.execPath, [path.join(__dirname, 'preflight.mjs')], {
      cwd: __dirname, encoding: 'utf8'
    });
  } catch (e) {
    out = String((e && e.stdout) || '');
    if (!out) throw e;
  }
  let rep = null;
  try { rep = JSON.parse(out); }
  catch (e) { throw new Error('preflight produced invalid report'); }
  if (rep.fatal) throw new Error('preflight failed: ' + rep.fatal);
  writeJson(rf, rep);
}

function fill(tpl, vars) {
  let out = String(tpl);
  for (const k of Object.keys(vars)) {
    out = out.split('{' + k + '}').join(String(vars[k]));
  }
  return out;
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function materializeBookId(cfg) {
  const id = String((cfg && cfg.book_id) || '');
  if (!/^\d{10,}$/.test(id) || /^0+$/.test(id)) return cfg;
  if (typeof cfg.chapter_list_endpoint === 'string') {
    cfg.chapter_list_endpoint = cfg.chapter_list_endpoint
      .split('REPLACE_WITH_BOOK_ID').join(id)
      .replace(/([?&]book_id=)0{10,}/g, '$1' + id);
  }
  return cfg;
}

function loadConfig() {
  let cfgPath = path.join(__dirname, 'config.json');
  if (!fs.existsSync(cfgPath)) cfgPath = path.join(__dirname, 'config.example.json');
  return materializeBookId(readJson(cfgPath));
}

/* Resolve a script-relative path; Chinese dirs always come from JSON, never argv. */
function localPath(p) {
  return path.isAbsolute(p) ? p : path.join(__dirname, p);
}

function volumeForChapter(volumes, chapterNo) {
  for (const v of volumes) {
    if (chapterNo >= v.start && chapterNo <= v.end) return v;
  }
  return null;
}

/* Build the ordered publish plan: extracted title -> override map -> final title;
 * chapter number -> volume. Body is read from the extracted UTF-8 txt file only in
 * submit mode; dry-run never opens a chapter body. */
function buildPlan(cfg, overridesDoc, volumesDoc, report) {
  const overrideByNo = Object.create(null);
  for (const o of overridesDoc.overrides || []) overrideByNo[o.chapterNo] = o;
  const volumes = (volumesDoc.volumes || []).slice().sort(function (a, b) { return a.start - b.start; });

  const chapters = (report.chapters || [])
    .slice()
    .sort(function (a, b) { return (a.chapterNo || 0) - (b.chapterNo || 0); })
    .map(function (c) {
      const no = c.chapterNo;
      const ov = overrideByNo[no];
      const finalTitle = ov ? ov.newTitle : c.title;
      const vol = volumeForChapter(volumes, no);
      return {
        chapterNo: no,
        filename: c.filename,
        sourceTitle: c.title,
        finalTitle: finalTitle,
        mapped: Boolean(ov && ov.changed),
        volumeAct: vol ? vol.act : null,
        volumeName: vol ? vol.volumeName : null,
        words: c.words || 0,
        extractedFile: path.join(localPath(cfg.extract_dir),
          path.basename(c.filename, path.extname(c.filename)) + '.txt')
      };
    });

  const dupeCheck = Object.create(null);
  for (const c of chapters) {
    const suffix = String(c.finalTitle).replace(/^.*?\s/, '');
    dupeCheck[suffix] = (dupeCheck[suffix] || 0) + 1;
  }
  const duplicateFinalSuffixes = Object.keys(dupeCheck).filter(function (s) { return dupeCheck[s] > 1; });

  return {
    chapters: chapters,
    volumes: volumes,
    duplicateFinalSuffixes: duplicateFinalSuffixes,
    appliedOverrides: chapters.filter(function (c) { return c.mapped; }).length
  };
}

/* Bridge the panel session to fanqie-autopub-mcp's cookie file. The MCP driver
 * injects cookies into a real browser context; it does not hand-build CSRF
 * headers. Prefer the full cookie array captured at login; fall back to the
 * serialized Cookie header for older session files. */
function ensureMcpCookies(cfg, session) {
  const out = localPath(process.env.FANQIE_TEST_COOKIE_FILE || cfg.mcp_cookie_file || './mcp-cookies.json');
  let list = [];
  if (Array.isArray(session.cookies) && session.cookies.length) {
    list = session.cookies;
  } else {
    const raw = String(session.cookie || '');
    list = raw.split(';').map(function (part) {
      const i = part.indexOf('=');
      if (i < 0) return null;
      return {
        name: part.slice(0, i).trim(),
        value: part.slice(i + 1).trim(),
        domain: '.fanqienovel.com',
        path: '/',
        httpOnly: false,
        secure: true,
        sameSite: 'Lax'
      };
    }).filter(function (c) { return c && c.name && c.value; });
  }
  if (!list.length) throw new Error('no cookies in session');
  writeJson(out, list);
  process.env.FANQIE_COOKIES_FILE = out;
  return out;
}

/* Test hook: return synthetic submit results in order, no browser, no network. */
let testResults = null;
let testIndex = 0;
function nextTestResult() {
  if (!testResults) {
    const f = process.env.FANQIE_TEST_SUBMIT_RESULTS || '';
    if (!f) return null;
    testResults = JSON.parse(fs.readFileSync(localPath(f), 'utf8'));
    testIndex = 0;
  }
  return testResults[Math.min(testIndex++, testResults.length - 1)] || null;
}

/* Real submit: reuse the MCP browser-driven uploadChapter (UI clicks + chapter
 * list verification). No hand-built HTTP POST, no invented publish_endpoint.
 * The services layer only reads opts.content (chapter.js:530); file_path is a
 * tool-layer concern. Read the UTF-8 extracted text here and refuse empty body. */
async function submitChapter(cfg, session, chapter) {
  const fake = nextTestResult();
  if (fake) {
    if (fake.throw) throw new Error(fake.message || 'synthetic network error');
    return {
      ok: fake.ok === true,
      status: fake.status || (fake.ok ? 'published' : 'error'),
      data: fake.data || {}
    };
  }
  const content = fs.readFileSync(chapter.extractedFile, 'utf8');
  if (!content || !content.trim()) {
    throw new Error('extracted chapter body is empty: ' + chapter.extractedFile);
  }
  const mod = await import('fanqie-autopub-mcp/dist/services/chapter.js');
  const r = await mod.uploadChapter({
    bookId: String(cfg.book_id),
    title: chapter.finalTitle,
    chapterNumber: chapter.chapterNo,
    content: content,
    detection: cfg.detection || 'basic',
    useAI: Boolean(cfg.use_ai),
    confirm: true,
    headless: cfg.headless === true
  });
  return { ok: Boolean(r && r.ok), status: (r && r.action) || 'error', data: r || {} };
}

/* Only explicit status fields are inspected. Never scan the whole message:
 * MCP appends NEXT_STEP_CHAPTER_PUBLISHED ("...audit status...") to EVERY
 * successful result, so a full-text scan would pause every chapter. */
function isBlocked(data, i18n, kind) {
  const d = data || {};
  const values = [d.code, d.status, d.error, d.action].map(function (v) {
    return v === undefined || v === null ? '' : String(v);
  });
  const keys = i18n.publish.anomaly[kind + 'Keywords'] || [];
  return values.some(function (v) {
    return keys.some(function (k) { return v.indexOf(k) >= 0; });
  });
}

/* Browser/driver launch failures are deterministic config errors: retrying
 * with a 60s wait x 3 would only hang the panel without ever submitting. */
function isFatalBrowserError(r, firstError) {
  const text = [
    (r && r.data && (r.data.message || r.data.error || r.data.action)) || '',
    firstError ? String(firstError.message || firstError) : ''
  ].join(' ');
  return /Browser was not found|executablePath|Could not find Chrome|Failed to launch|cookies \u5df2\u5931\u6548|\u4f1a\u8bdd\u5df2\u5931\u6548|\u7f3a\u5c11\u6d4f\u89c8\u5668\u9a71\u52a8|puppeteer/i.test(text);
}

/* The MCP success signal: explicit action or a growing published count. */
function isPublishedResult(r) {
  if (!r || !r.ok) return false;
  const d = r.data || {};
  return d.action === 'published' || d.action === 'scheduled' ||
    (typeof d.publishedAfter === 'number' && typeof d.publishedBefore === 'number' &&
      d.publishedAfter > d.publishedBefore);
}

/* Read-only online check before any retry. Never guess that a chapter is
 * missing; a duplicate publish would be appended to the end of the book. */
async function verifyOnline(cfg, session, chapterNo) {
  if (process.env.FANQIE_TEST_ONLINE_FAIL === '1') {
    return { ok: false, published: false, total: 0, reason: 'synthetic verify failure' };
  }
  const hook = process.env.FANQIE_TEST_ONLINE_FILE || '';
  if (hook) {
    const doc = readJson(localPath(hook));
    const list = Array.isArray(doc.online) ? doc.online : [];
    const byNo = list.indexOf(chapterNo) >= 0;
    const byTotal = typeof doc.total_count === 'number' && doc.total_count >= chapterNo;
    return { ok: true, published: byNo || byTotal, total: doc.total_count || 0, reason: '' };
  }
  const ep = cfg.chapter_list_endpoint || '';
  if (!ep) return { ok: false, published: false, total: 0, reason: 'no endpoint' };
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, 15000);
  try {
    const res = await fetch(ep, {
      headers: {
        'Cookie': session.cookie || '',
        'X-Secsdk-Csrf-Token': session.csrfToken || ''
      },
      signal: ctl.signal
    });
    const text = await res.text();
    const data = JSON.parse(text);
    const d = (data && data.data) || {};
    let published = false;
    const hasList = Array.isArray(d.item_list) && d.item_list.length > 0;
    if (hasList) {
      /* Prefer exact chapter numbers; only fall back to total_count when no
       * list is returned so a missing item cannot be mistaken for published. */
      published = d.item_list.some(function (it) { return Number(it && it.index) === chapterNo; });
    } else if (typeof d.total_count === 'number') {
      published = d.total_count >= chapterNo;
    }
    return { ok: true, published: published, total: d.total_count || 0, reason: '' };
  } catch (e) {
    return { ok: false, published: false, total: 0, reason: String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

/* Retry an http/network failure. Each attempt first verifies online state;
 * if verification itself fails we STOP (no blind resubmit) and ask for human
 * review, because a duplicate chapter cannot be undone. */
async function retryPublish(cfg, session, c, first, firstError, opts) {
  const retryMax = opts.retryMax;
  const waitMs = opts.retryWaitMs;
  let last = first || null;
  let lastError = firstError || null;
  for (let attempt = 1; attempt <= retryMax; attempt++) {
    const v = await verifyOnline(cfg, session, c.chapterNo);
    if (!v.ok) {
      logEvent(opts.logFile, {
        at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'retry-verify-failed',
        attempt: attempt, reason: v.reason
      });
      return { kind: 'verify-failed', attempt: attempt, reason: v.reason };
    }
    logEvent(opts.logFile, {
      at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'retry-verify',
      attempt: attempt, published: v.published, total: v.total
    });
    if (v.published) {
      logEvent(opts.logFile, {
        at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'retry-verified',
        attempt: attempt, message: fill(opts.i18n.publish.messages.retryVerified, { n: c.chapterNo })
      });
      return { kind: 'verified', attempt: attempt };
    }
    logEvent(opts.logFile, {
      at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'retry-wait',
      attempt: attempt, waitMs: waitMs,
      message: fill(opts.i18n.publish.messages.retryWait, { n: c.chapterNo, a: attempt, m: Math.round(waitMs / 1000) })
    });
    await sleep(waitMs);
    try {
      opts.state.networkCalls += 1;
      const r = await submitChapter(cfg, session, c);
      last = r;
      lastError = null;
      logEvent(opts.logFile, {
        at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'retry-attempt',
        attempt: attempt, result: r.status, ok: r.ok, data: r.data
      });
      if (isPublishedResult(r)) return { kind: 'submitted', attempt: attempt, result: r };
      if (isBlocked(r.data, opts.i18n, 'quota')) return { kind: 'quota', attempt: attempt, result: r };
      if (isBlocked(r.data, opts.i18n, 'audit')) return { kind: 'audit', attempt: attempt, result: r };
    } catch (e) {
      lastError = e;
      logEvent(opts.logFile, {
        at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'retry-attempt',
        attempt: attempt, result: 'network', error: String((e && e.message) || e)
      });
    }
  }
  return { kind: 'failed', attempt: retryMax, result: last, error: lastError };
}

function logEvent(logFile, event) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.appendFileSync(logFile, JSON.stringify(event) + '\n', 'utf8');
}

/* Chapter numbers already submitted: completed plus audit-pending (async audit
 * means the chapter was accepted, so a rerun must not submit it again). */
function doneNumbers(progress) {
  const done = Array.isArray(progress.completed) ? progress.completed.slice() : [];
  const auditPending = Array.isArray(progress.auditPending) ? progress.auditPending : [];
  for (const n of auditPending) if (done.indexOf(n) < 0) done.push(n);
  return done;
}

function buildDryRunReport(cfg, i18n, plan, progress, state, fromNo, countLimit) {
  const labels = i18n.publish.labels;
  const done = doneNumbers(progress);
  let scoped = plan.chapters;
  if (fromNo > 0) scoped = scoped.filter(function (c) { return c.chapterNo >= fromNo; });
  if (countLimit > 0) scoped = scoped.slice(0, countLimit);
  const pending = scoped.filter(function (c) { return done.indexOf(c.chapterNo) < 0; });
  const totalWords = scoped.reduce(function (s, c) { return s + c.words; }, 0);
  return {
    generatedAt: new Date().toISOString(),
    mode: state.mode,
    labels: labels,
    confirm: state.confirm,
    publishMode: state.confirm ? cfg.publish_mode : 'preview',
    useAi: cfg.use_ai,
    bookId: cfg.book_id,
    networkCalls: 0,
    submitted: false,
    simulated: state.simulate,
    progressFile: state.progressFile,
    logFile: state.logFile,
    from: scoped.length ? scoped[0].chapterNo : null,
    to: scoped.length ? scoped[scoped.length - 1].chapterNo : null,
    requested: countLimit > 0 ? countLimit : null,
    summary: {
      totalChapters: plan.chapters.length,
      pendingChapters: pending.length,
      completedChapters: progress.completed.length,
      totalWords: totalWords,
      appliedOverrides: plan.appliedOverrides,
      duplicateFinalSuffixes: plan.duplicateFinalSuffixes
    },
    volumes: plan.volumes.map(function (v) {
      return {
        act: v.act,
        volumeName: v.volumeName,
        start: v.start,
        end: v.end,
        chapterCount: scoped.filter(function (c) { return c.volumeAct === v.act; }).length
      };
    }),
    submitPlan: scoped.map(function (c) {
      return {
        chapterNo: c.chapterNo,
        filename: c.filename,
        originalTitle: c.sourceTitle,
        finalTitle: c.finalTitle,
        mapped: c.mapped,
        volume: c.volumeName,
        words: c.words,
        status: done.indexOf(c.chapterNo) >= 0 ? 'completed' : 'pending'
      };
    }),
    messages: [i18n.publish.messages.dryRunHeader, i18n.publish.messages.networkNone,
      fill(i18n.publish.messages.summary, {
        n: plan.chapters.length, p: pending.length, c: progress.completed.length, w: totalWords
      })]
  };
}

function main() {
  const i18n = readJson(localPath('i18n.zh.json'));
  const cfg = loadConfig();

  const confirmFlag = hasFlag(FLAG.confirm);
  const simulate = hasFlag(FLAG.simulate);
  /* Safety valve: dry-run has highest priority. Any --dry-run flag forces preview,
   * even if --confirm is also present. With no submit flag, default is dry-run. */
  const dryRun = hasFlag(FLAG.dryRun) || (!confirmFlag && !simulate);
  const mode = dryRun ? 'dry-run' : (confirmFlag ? 'confirm' : 'simulate');
  const confirm = !dryRun && confirmFlag; /* --confirm overrides config.confirm only in submit mode */

  const progressFile = localPath(getArg(FLAG.progressFile) || cfg.progress_file);
  const logFile = localPath(getArg(FLAG.logFile) || cfg.publish_log_file);
  const state = {
    mode: mode,
    confirm: confirm,
    simulate: simulate,
    progressFile: progressFile,
    logFile: logFile
  };

  ensureReport(cfg);
  const report = readJson(localPath(cfg.report_file));
  const overridesDoc = readJson(localPath(cfg.title_overrides_file));
  const volumesDoc = readJson(localPath(cfg.volume_map_file));
  const plan = buildPlan(cfg, overridesDoc, volumesDoc, report);

  /* --from / --count: incremental range filter for both preview and submit. */
  const fromNo = parseInt(getArg(FLAG.from) || '0', 10) || 0;
  const countLimit = parseInt(getArg(FLAG.count) || '0', 10) || 0;

  /* DRY RUN: highest-priority safety valve. Return before ANY file write so the
   * progress file (default or --progress-file) is never created or modified.
   * If a progress file already exists, read it read-only to show resume status. */
  if (dryRun) {
    const progress = fs.existsSync(progressFile)
      ? readJson(progressFile) : { completed: [], auditPending: [] };
    const doc = buildDryRunReport(cfg, i18n, plan, progress, state, fromNo, countLimit);
    process.stdout.write(JSON.stringify(doc, null, 2) + '\n');
    return;
  }

  /* Confirm or simulate: real chapters run in ascending order with resume. */
  if (!fs.existsSync(progressFile) || hasFlag(FLAG.reset)) {
    const fresh = {
      version: 1,
      bookId: cfg.book_id,
      startedAt: null,
      updatedAt: null,
      completed: [],
      auditPending: [],
      failed: [],
      paused: null,
      lastChapterNo: 0,
      note: i18n.publish.labels.progressNote
    };
    writeJson(progressFile, fresh);
  }
  let progress = readJson(progressFile);

  if (confirm && !fs.existsSync(localPath(cfg.session_file))) {
    process.stdout.write(JSON.stringify({
      generatedAt: new Date().toISOString(),
      mode: mode,
      confirm: confirm,
      publishMode: cfg.publish_mode,
      useAi: cfg.use_ai,
      bookId: cfg.book_id,
      networkCalls: 0,
      submitted: false,
      fatal: 'sessionMissing',
      message: i18n.publish.messages.sessionMissing
    }, null, 2) + '\n');
    return;
  }
  const session = confirm ? readJson(localPath(cfg.session_file)) : { cookie: '', csrfToken: '' };
  if (confirm) ensureMcpCookies(cfg, session);
  const done = doneNumbers(progress);
  let pending = plan.chapters.filter(function (c) { return done.indexOf(c.chapterNo) < 0; });
  if (fromNo > 0) pending = pending.filter(function (c) { return c.chapterNo >= fromNo; });
  if (countLimit > 0) pending = pending.slice(0, countLimit);
  const results = [];
  const retryState = { networkCalls: 0 };
  let paused = null;
  const retryWaitMs = Math.max(0, parseInt(getArg(FLAG.retryWait) ||
    String(cfg.retry_wait_ms || 60000), 10));
  const retryMax = Math.max(0, parseInt(getArg(FLAG.retryMax) ||
    String(cfg.retry_max || 3), 10));
  const retryOpts = {
    retryWaitMs: retryWaitMs,
    retryMax: retryMax,
    logFile: logFile,
    i18n: i18n,
    state: retryState
  };

  progress.startedAt = progress.startedAt || new Date().toISOString();
  const stopAfter = parseInt(getArg(FLAG.stopAfter) || '0', 10);

  (async function () {
    for (const c of pending) {
      if (stopAfter > 0 && results.length >= stopAfter) {
        paused = { chapterNo: c.chapterNo, reason: 'stop-after', message: i18n.publish.messages.pausedByStop };
        break;
      }

      if (simulate) {
        results.push({ chapterNo: c.chapterNo, status: 'submitted', simulated: true });
        progress.completed.push(c.chapterNo);
        progress.lastChapterNo = c.chapterNo;
        progress.updatedAt = new Date().toISOString();
        writeJson(progressFile, progress);
        continue;
      }

      try {
        retryState.networkCalls += 1;
        const r = await submitChapter(cfg, session, c);

        /* Success first. MCP appends an audit-status notice to every success
         * message; explicit action / published count is the only safe signal. */
        if (isPublishedResult(r)) {
          results.push({ chapterNo: c.chapterNo, status: 'submitted' });
          progress.completed.push(c.chapterNo);
          progress.lastChapterNo = c.chapterNo;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          if (cfg.per_chapter_interval_ms > 0) await sleep(cfg.per_chapter_interval_ms);
          continue;
        }

        if (isBlocked(r.data, i18n, 'quota')) {
          const msg = fill(i18n.publish.messages.quotaHit, { n: c.chapterNo });
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'quota', message: msg, data: r.data });
          paused = { chapterNo: c.chapterNo, reason: 'quota', message: msg };
          progress.failed.push({ chapterNo: c.chapterNo, kind: 'quota', at: new Date().toISOString() });
          progress.paused = paused;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: 'quota', message: msg });
          break;
        }
        /* Audit notices are informational: log only, keep publishing. */
        if (isBlocked(r.data, i18n, 'audit')) {
          const msg = fill(i18n.publish.messages.auditHit, { n: c.chapterNo });
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'audit', message: msg, data: r.data });
          if (!Array.isArray(progress.auditPending)) progress.auditPending = [];
          if (progress.auditPending.indexOf(c.chapterNo) < 0) progress.auditPending.push(c.chapterNo);
          progress.lastChapterNo = c.chapterNo;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: 'audit', message: msg });
          continue;
        }
        if (!r.ok) {
          if (isFatalBrowserError(r, null)) {
            const reason = String((r.data && (r.data.message || r.data.error)) || r.status || 'browser launch failed');
            const msg = '\u7b2c ' + c.chapterNo + ' \u7ae0\u53d1\u5e03\u9875\u542f\u52a8\u5931\u8d25\uff1a' + reason;
            logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'browser-error', message: msg });
            paused = { chapterNo: c.chapterNo, reason: 'browser-error', message: msg };
            progress.failed.push({ chapterNo: c.chapterNo, kind: 'browser-error', at: new Date().toISOString() });
            progress.paused = paused;
            progress.updatedAt = new Date().toISOString();
            writeJson(progressFile, progress);
            results.push({ chapterNo: c.chapterNo, status: 'error', message: msg });
            break;
          }
          const retry = await retryPublish(cfg, session, c, r, null, retryOpts);
          if (retry.kind === 'verified' || retry.kind === 'submitted') {
            results.push({ chapterNo: c.chapterNo, status: 'submitted', retried: retry.attempt });
            progress.completed.push(c.chapterNo);
            progress.lastChapterNo = c.chapterNo;
            progress.updatedAt = new Date().toISOString();
            writeJson(progressFile, progress);
            if (cfg.per_chapter_interval_ms > 0) await sleep(cfg.per_chapter_interval_ms);
            continue;
          }
          if (retry.kind === 'audit') {
            const msg = fill(i18n.publish.messages.auditHit, { n: c.chapterNo });
            if (!Array.isArray(progress.auditPending)) progress.auditPending = [];
            if (progress.auditPending.indexOf(c.chapterNo) < 0) progress.auditPending.push(c.chapterNo);
            progress.lastChapterNo = c.chapterNo;
            progress.updatedAt = new Date().toISOString();
            writeJson(progressFile, progress);
            results.push({ chapterNo: c.chapterNo, status: 'audit', message: msg });
            continue;
          }
          const msg = retry.kind === 'verify-failed'
            ? fill(i18n.publish.messages.retryVerifyFailed, {
              n: c.chapterNo, r: retry.reason || 'unknown'
            })
            : fill(i18n.publish.messages.submitResult, { n: c.chapterNo, r: JSON.stringify(retry.result ? retry.result.data : {}) });
          const reason = retry.kind === 'verify-failed' ? 'verify-failed' :
            (retry.kind === 'quota' ? 'quota' : 'http');
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: reason, message: msg });
          paused = { chapterNo: c.chapterNo, reason: reason, message: msg };
          progress.failed.push({ chapterNo: c.chapterNo, kind: reason, at: new Date().toISOString() });
          progress.paused = paused;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: reason, message: msg });
          break;
        }
        results.push({ chapterNo: c.chapterNo, status: 'submitted' });
        progress.completed.push(c.chapterNo);
        progress.lastChapterNo = c.chapterNo;
        progress.updatedAt = new Date().toISOString();
        writeJson(progressFile, progress);
      } catch (e) {
        if (isFatalBrowserError(null, e)) {
          const reason = String((e && e.message) || e);
          const msg = '\u7b2c ' + c.chapterNo + ' \u7ae0\u53d1\u5e03\u9875\u542f\u52a8\u5931\u8d25\uff1a' + reason;
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'browser-error', message: msg });
          paused = { chapterNo: c.chapterNo, reason: 'browser-error', message: msg };
          progress.failed.push({ chapterNo: c.chapterNo, kind: 'browser-error', at: new Date().toISOString() });
          progress.paused = paused;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: 'error', message: msg });
          break;
        }
        const retry = await retryPublish(cfg, session, c, null, e, retryOpts);
        if (retry.kind === 'verified' || retry.kind === 'submitted') {
          results.push({ chapterNo: c.chapterNo, status: 'submitted', retried: retry.attempt });
          progress.completed.push(c.chapterNo);
          progress.lastChapterNo = c.chapterNo;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          if (cfg.per_chapter_interval_ms > 0) await sleep(cfg.per_chapter_interval_ms);
          continue;
        }
        if (retry.kind === 'audit') {
          const msg = fill(i18n.publish.messages.auditHit, { n: c.chapterNo });
          if (!Array.isArray(progress.auditPending)) progress.auditPending = [];
          if (progress.auditPending.indexOf(c.chapterNo) < 0) progress.auditPending.push(c.chapterNo);
          progress.lastChapterNo = c.chapterNo;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: 'audit', message: msg });
          continue;
        }
        const msg = retry.kind === 'verify-failed'
          ? fill(i18n.publish.messages.retryVerifyFailed, {
            n: c.chapterNo, r: retry.reason || 'unknown'
          })
          : fill(i18n.publish.messages.submitResult, {
            n: c.chapterNo, r: String(retry.error || e)
          });
        const reason = retry.kind === 'verify-failed' ? 'verify-failed' :
          (retry.kind === 'quota' ? 'quota' : 'network');
        logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: reason, message: msg });
        paused = { chapterNo: c.chapterNo, reason: reason, message: msg };
        progress.failed.push({ chapterNo: c.chapterNo, kind: reason, at: new Date().toISOString() });
        progress.paused = paused;
        progress.updatedAt = new Date().toISOString();
        writeJson(progressFile, progress);
        results.push({ chapterNo: c.chapterNo, status: reason, message: msg });
        break;
      }

      if (cfg.per_chapter_interval_ms > 0) await sleep(cfg.per_chapter_interval_ms);
    }

    if (results.length >= pending.length && pending.length > 0 && !paused) {
      progress.paused = null;
      progress.updatedAt = new Date().toISOString();
      writeJson(progressFile, progress);
    }

    const labels = i18n.publish.labels;
    const totalWords = plan.chapters.reduce(function (s, c) { return s + c.words; }, 0);
    const header = confirm ? i18n.publish.messages.confirmHeader : i18n.publish.messages.simulateHeader;
    process.stdout.write(JSON.stringify({
      generatedAt: new Date().toISOString(),
      mode: mode,
      labels: labels,
      confirm: confirm,
      publishMode: cfg.publish_mode,
      useAi: cfg.use_ai,
      bookId: cfg.book_id,
      networkCalls: retryState.networkCalls,
      retryWaitMs: retryWaitMs,
      retryMax: retryMax,
      submitted: confirm && !simulate,
      simulated: simulate,
      progressFile: progressFile,
      logFile: logFile,
      summary: {
        totalChapters: plan.chapters.length,
        pendingChapters: pending.length,
        completedChapters: progress.completed.length,
        totalWords: totalWords,
        appliedOverrides: plan.appliedOverrides,
        duplicateFinalSuffixes: plan.duplicateFinalSuffixes
      },
      results: results,
      paused: paused,
      messages: [header, fill(i18n.publish.messages.summary, {
        n: plan.chapters.length,
        p: pending.length,
        c: progress.completed.length,
        w: totalWords
      })]
    }, null, 2) + '\n');
  })();
}

main();
