/* Mock end-to-end test for the local panel server. Pure ASCII source. */
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 18765;
const BASE = 'http://127.0.0.1:' + PORT;

/* Test rig. The real publish-progress.json is live author data: never read it
 * as a mock seed and never write it. The rig has its own fixed fixture. */
const TEST_RIG = path.join(os.tmpdir(), 'fanqie-server-testrig-' + process.pid);
const FIXTURE_PROGRESS = path.join(TEST_RIG, '__tester_tmp__', 'progress-fixture.json');
function cleanRig() {
  /* Best effort: the killed child may still hold its cwd on Windows. */
  try { fs.rmSync(TEST_RIG, { recursive: true, force: true }); } catch (e) { /* temp dir only */ }
}
function makeTestRig() {
  cleanRig();
  fs.mkdirSync(path.dirname(FIXTURE_PROGRESS), { recursive: true });
  for (const f of ['server.mjs', 'preflight.mjs', 'panel.html', 'i18n.zh.json', 'publish.mjs',
    'title-overrides.json', 'volume-map.json']) {
    fs.copyFileSync(path.join(process.cwd(), f), path.join(TEST_RIG, f));
  }
  fs.cpSync(path.join(process.cwd(), 'sample-chapters'),
    path.join(TEST_RIG, 'sample-chapters'), { recursive: true });
  fs.mkdirSync(path.join(TEST_RIG, 'extracted'), { recursive: true });
  /* Synthetic 90-chapter report so the test is portable on a fresh clone/ZIP
   * without depending on the author's private extracted/report.json. */
  const chapters = [];
  for (let i = 1; i <= 90; i++) {
    const n = String(i).padStart(3, '0');
    chapters.push({
      chapterNo: i, filename: 'CH-' + n + '.md',
      title: '\u7b2c' + i + '\u7ae0 \u6d4b\u8bd5\u6807\u9898' + i,
      suffix: '\u6d4b\u8bd5\u6807\u9898' + i, body: 'mock body', words: 100
    });
  }
  fs.writeFileSync(path.join(TEST_RIG, 'extracted', 'report.json'),
    JSON.stringify({
      chapterDir: path.resolve(path.join(TEST_RIG, 'sample-chapters')),
      chapters: chapters, allPass: true, summary: { totalChapters: 90 }
    }, null, 2) + '\n', 'utf8');
  for (const c of chapters) {
    fs.writeFileSync(path.join(TEST_RIG, 'extracted',
      path.basename(c.filename, '.md') + '.txt'), 'mock body\n', 'utf8');
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config.example.json'), 'utf8'));
  cfg.chapter_dir = './sample-chapters';
  cfg.progress_file = './__tester_tmp__/progress-fixture.json';
  cfg.session_file = './__tester_tmp__/session.json';
  cfg.mcp_cookie_file = './__tester_tmp__/mcp-cookies.json';
  fs.writeFileSync(path.join(TEST_RIG, 'config.json'), JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(TEST_RIG, '__tester_tmp__', 'session.json'),
    JSON.stringify({ cookie: 'mock=1', csrfToken: 'mock-csrf-token', savedAt: new Date().toISOString() }) + '\n', 'utf8');
  fs.writeFileSync(FIXTURE_PROGRESS, JSON.stringify({
    version: 1, bookId: '7709383827772148760', startedAt: null, updatedAt: null,
    completed: [10], auditPending: [], failed: [], paused: null, lastChapterNo: 10
  }, null, 2) + '\n', 'utf8');
}
makeTestRig();

const child = spawn(process.execPath, ['server.mjs', '--mock'], {
  cwd: TEST_RIG,
  env: Object.assign({}, process.env, { FANQIE_PORT: String(PORT), FANQIE_NO_BROWSER: '1' }),
  stdio: ['ignore', 'pipe', 'pipe']
});
let out = '';
child.stdout.on('data', function (d) { out += d; });
child.stderr.on('data', function (d) { out += d; });

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/status'); if (r.ok) return; } catch (e) { /* retry */ }
    await new Promise(function (r) { setTimeout(r, 100); });
  }
  throw new Error('server not ready: ' + out);
}
function post(p, b) {
  return fetch(BASE + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(b || {})
  }).then(function (r) { return r.json(); });
}
function get(p) { return fetch(BASE + p).then(function (r) { return r.json(); }); }

(async function () {
  await waitReady();
  console.log('server out: ' + out.trim());

  var html = await fetch(BASE + '/').then(function (r) { return r.text(); });
  for (const k of ['loginBadge', 'chapterDir', 'btnCheck', 'btnPublish', 'id="count"', 'class="risk"', 'charset="UTF-8"']) {
    assert(html.indexOf(k) >= 0, 'panel missing ' + k);
  }
  console.log('PASS panel sections');

  var cn = '\u660e\u672b\u65e0\u5996';
  var cfg = await post('/api/config', {
    chapterDir: './sample-chapters',
    bookUrl: 'https://fanqienovel.com/main/writer/chapter-manage/7709383827772148760&' + cn + '?type=1'
  });
  assert.equal(cfg.bookId, '7709383827772148760');
  console.log('PASS config bookId=' + cfg.bookId + ' configPath=' + cfg.configPath);

  var st = await get('/api/status');
  assert.equal(st.loginValid, false);
  console.log('PASS status before login source=' + st.sessionSource);

  var lg = await post('/api/login', {});
  assert.equal(lg.ok, true);
  st = await get('/api/status');
  assert.equal(st.loginValid, true);
  console.log('PASS login mock source=' + st.sessionSource);

  var ck = await post('/api/check', {});
  assert.equal(ck.ck.publishedCount, 12);
  assert.equal(ck.ck.resumeFrom, 13);
  assert.equal(ck.ck.pendingCount, 78);
  console.log('PASS check published=' + ck.ck.publishedCount + ' resume=' + ck.ck.resumeFrom + ' pending=' + ck.ck.pendingCount);

  var pv = await post('/api/publish', { count: 5, confirm: false });
  assert.deepEqual(pv.chapters, [13, 14, 15, 16, 17]);
  assert.equal(pv.submitted, false);
  console.log('PASS publish preview ' + pv.from + '-' + pv.to + ' ' + JSON.stringify(pv.chapters));

  var pb = await post('/api/publish', { count: 5, confirm: true });
  assert.deepEqual(pb.chapters.map(function (r) { return r.chapterNo; }), [13, 14, 15, 16, 17]);
  assert.equal(pb.submitted, false);
  assert.equal(pb.simulated, true);
  console.log('PASS publish mock confirm ' + pb.from + '-' + pb.to + ' ' + pb.message);

  var ck2 = await post('/api/check', {});
  assert.equal(ck2.ck.completedCount, 6);
  assert.equal(ck2.ck.pendingCount, 73);
  var pv2 = await post('/api/publish', { count: 5, confirm: false });
  assert.deepEqual(pv2.chapters, [18, 19, 20, 21, 22]);
  console.log('PASS resume no-duplicate ' + JSON.stringify(pv2.chapters));

  /* Session validity: fresh / expired / corrupt, all on the mock temp copy. */
  const sp = path.join(os.tmpdir(), 'fanqie-mock-panel', 'publish-session.json');
  fs.writeFileSync(sp, JSON.stringify({
    cookie: 'c', csrfToken: 't', source: 'mock-scan', obtainedAt: new Date().toISOString()
  }), 'utf8');
  st = await get('/api/status');
  assert.equal(st.loginValid, true);
  console.log('PASS session fresh loginValid=' + st.loginValid + ' source=' + st.sessionSource);

  fs.writeFileSync(sp, JSON.stringify({
    cookie: 'c', csrfToken: 't', source: 'mock-scan', obtainedAt: '2020-01-01T00:00:00Z'
  }), 'utf8');
  st = await get('/api/status');
  assert.equal(st.loginValid, false);
  assert.equal(st.sessionSource, 'expired');
  console.log('PASS session expired loginValid=' + st.loginValid + ' source=' + st.sessionSource);

  fs.writeFileSync(sp, '{bad json', 'utf8');
  var raw = await fetch(BASE + '/api/status');
  st = await raw.json();
  assert.equal(raw.status, 200);
  assert.equal(st.loginValid, false);
  assert.equal(st.sessionSource, 'invalid');
  console.log('PASS session corrupt http=' + raw.status + ' loginValid=' + st.loginValid + ' source=' + st.sessionSource);

  /* Non-mock login error path: explicit bad Chrome path returns a real message. */
  const badPort = 18768;
  const badBase = 'http://127.0.0.1:' + badPort;
  const badChild = spawn(process.execPath, ['server.mjs'], {
    cwd: TEST_RIG,
    env: Object.assign({}, process.env, {
      FANQIE_PORT: String(badPort), FANQIE_NO_BROWSER: '1',
      FANQIE_CHROME_PATH: 'C:/__missing__/chrome.exe'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let badOut = '';
  badChild.stdout.on('data', function (d) { badOut += d; });
  badChild.stderr.on('data', function (d) { badOut += d; });
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(badBase + '/api/status'); if (r.ok) { ready = true; break; } } catch (e) { /* retry */ }
      await new Promise(function (r) { setTimeout(r, 100); });
    }
    assert(ready, 'non-mock server not ready: ' + badOut);
    const st2 = await fetch(badBase + '/api/status').then(function (r) { return r.json(); });
    assert.equal(st2.chromeSource, 'env');
    assert.equal(st2.chromeFound, false);
    const lr = await fetch(badBase + '/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    const lj = await lr.json();
    assert.equal(lr.status, 200);
    assert.equal(lj.ok, false);
    assert(lj.message && lj.message.indexOf('C:/__missing__/chrome.exe') >= 0,
      'message missing path: ' + JSON.stringify(lj));
    assert.equal(lj.message, lj.error);
    console.log('PASS login bad chrome http=' + lr.status + ' message=' + lj.message);
  } finally {
    badChild.kill();
  }

  /* Synthetic child result: panel must show the real status distribution. */
  const fakePath = path.join(os.tmpdir(), 'fanqie-fake-publish-result.json');
  fs.writeFileSync(fakePath, JSON.stringify({
    code: 0,
    data: {
      results: [
        { chapterNo: 10, status: 'submitted' },
        { chapterNo: 11, status: 'http', message: 'HTTP 404' },
        { chapterNo: 12, status: 'quota', message: 'quota hit' }
      ],
      paused: { chapterNo: 12, reason: 'quota', message: 'quota hit' },
      summary: { totalChapters: 3, pendingChapters: 3, completedChapters: 1 }
    }
  }), 'utf8');
  const fakePort = 18769;
  const fakeBase = 'http://127.0.0.1:' + fakePort;
  const fakeChild = spawn(process.execPath, ['server.mjs'], {
    cwd: TEST_RIG,
    env: Object.assign({}, process.env, {
      FANQIE_PORT: String(fakePort), FANQIE_NO_BROWSER: '1',
      FANQIE_TEST_PUBLISH_RESULT: fakePath
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let fakeOut = '';
  fakeChild.stdout.on('data', function (d) { fakeOut += d; });
  fakeChild.stderr.on('data', function (d) { fakeOut += d; });
  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(fakeBase + '/api/status'); if (r.ok) { ready = true; break; } } catch (e) { /* retry */ }
      await new Promise(function (r) { setTimeout(r, 100); });
    }
    assert(ready, 'fake-result server not ready: ' + fakeOut);
    const pr = await fetch(fakeBase + '/api/publish', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ count: 3, confirm: true })
    });
    const pj = await pr.json();
    assert.equal(pj.submitted, true);
    assert.equal(pj.results.length, 3);
    assert.deepEqual(pj.results.map(function (r) { return r.status; }), ['submitted', 'http', 'quota']);
    assert.equal(pj.ok, false);
    assert.equal(pj.paused.reason, 'quota');
    assert.equal(pj.summary.completedChapters, 1);
    console.log('PASS fake publish statuses=' + pj.results.map(function (r) { return r.status; }).join(',') +
      ' paused=' + pj.paused.reason);
  } finally {
    fakeChild.kill();
  }

  /* publish.mjs status classification with synthetic submit results. */
  function runPublishFake(name, rows, keep, count, opts) {
    const o = opts || {};
    const fakeFile = path.join(os.tmpdir(), 'fanqie-' + name + '.json');
    const onlineFile = path.join(os.tmpdir(), 'fanqie-' + name + '-online.json');
    const progFile = path.join(os.tmpdir(), 'fanqie-' + name + '-prog.json');
    const cookieFile = path.join(os.tmpdir(), 'fanqie-' + name + '-cookies.json');
    const logFile = path.join(os.tmpdir(), 'fanqie-' + name + '.log');
    fs.writeFileSync(fakeFile, JSON.stringify(rows), 'utf8');
    fs.writeFileSync(onlineFile, JSON.stringify({ online: o.online || [], total_count: 0 }), 'utf8');
    if (!keep) { try { fs.unlinkSync(progFile); } catch (e) { /* fresh */ } }
    try { fs.unlinkSync(logFile); } catch (e) { /* fresh */ }
    const env = Object.assign({}, process.env, {
      FANQIE_TEST_SUBMIT_RESULTS: fakeFile,
      FANQIE_TEST_COOKIE_FILE: cookieFile,
      FANQIE_TEST_ONLINE_FILE: onlineFile
    });
    if (o.verifyFail) env.FANQIE_TEST_ONLINE_FAIL = '1'; else delete env.FANQIE_TEST_ONLINE_FAIL;
    const outText = execFileSync(process.execPath, [
      'publish.mjs', '--confirm', '--from', '11', '--count', String(count || 3),
      '--progress-file', progFile, '--log-file', logFile,
      '--retry-wait', String(o.retryWait === undefined ? 1 : o.retryWait),
      '--retry-max', String(o.retryMax === undefined ? 1 : o.retryMax)
    ], { cwd: TEST_RIG, env: env, encoding: 'utf8' });
    return {
      json: JSON.parse(outText),
      progress: JSON.parse(fs.readFileSync(progFile, 'utf8')),
      log: fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''
    };
  }

  const okMsg = 'Chapter published. Check the audit status in writer console.';
  const ok = function (no) {
    return {
      ok: true, status: 'published',
      data: { action: 'published', message: okMsg, publishedBefore: no - 1, publishedAfter: no }
    };
  };
  var r1 = runPublishFake('auditmsg', [ok(11), ok(12), ok(13)]);
  assert.deepEqual(r1.json.results.map(function (r) { return r.status; }),
    ['submitted', 'submitted', 'submitted']);
  assert.equal(r1.json.paused, null);
  assert.deepEqual(r1.progress.completed, [11, 12, 13]);
  console.log('PASS success with audit notice continues all chapters');

  var r2 = runPublishFake('quota', [
    ok(11), { ok: false, status: 'quota', data: { code: 'quota_exceeded', message: 'quota' } }, ok(12)
  ]);
  assert.deepEqual(r2.json.results.map(function (r) { return r.status; }), ['submitted', 'quota']);
  assert.equal(r2.json.paused.reason, 'quota');
  assert.deepEqual(r2.progress.completed, [11]);
  console.log('PASS quota pauses batch');

  var r3 = runPublishFake('http', [{ ok: false, status: 'error', data: { code: 'http_404' } }]);
  assert.equal(r3.json.results[0].status, 'http');
  assert.equal(r3.json.paused.reason, 'http');
  console.log('PASS http pauses batch');

  var r4 = runPublishFake('network', [{ throw: true, message: 'socket hang up' }]);
  assert.equal(r4.json.results[0].status, 'network');
  assert.equal(r4.json.paused.reason, 'network');
  console.log('PASS network pauses batch');

  var auditRows = [
    { ok: false, status: 'audit', data: { status: 'audit_pending' } },
    ok(12)
  ];
  var a1 = runPublishFake('auditdedupe', auditRows, false, 2);
  assert.deepEqual(a1.json.results.map(function (r) { return r.status; }), ['audit', 'submitted']);
  assert.deepEqual(a1.progress.auditPending, [11]);
  assert.deepEqual(a1.progress.completed, [12]);
  var a2 = runPublishFake('auditdedupe', auditRows, true, 2);
  assert(a2.json.results.every(function (r) { return r.chapterNo !== 11; }),
    'audit chapter 11 was resubmitted');
  assert.deepEqual(a2.progress.auditPending, [11, 13]);
  console.log('PASS audit dedupe skips chapter 11 on rerun');

  /* Retry: http error but online verification says the chapter is already there. */
  var httpErr = { ok: false, status: 'error', data: { code: 'http_404' } };
  var rv = runPublishFake('retry-verified', [httpErr, ok(12)], false, 1,
    { online: [11], retryMax: 3, retryWait: 1 });
  assert.deepEqual(rv.json.results.map(function (r) { return r.status; }), ['submitted']);
  assert.deepEqual(rv.progress.completed, [11]);
  assert.equal(rv.json.networkCalls, 1);
  assert(rv.log.indexOf('retry-verified') >= 0);
  console.log('PASS retry verifies already-online chapter, no resubmit');

  /* Retry: first attempt fails, second succeeds. */
  var rs = runPublishFake('retry-success', [httpErr, ok(11)], false, 1,
    { online: [], retryMax: 3, retryWait: 1 });
  assert.deepEqual(rs.json.results.map(function (r) { return r.status; }), ['submitted']);
  assert.deepEqual(rs.progress.completed, [11]);
  assert.equal(rs.json.networkCalls, 2);
  assert(rs.log.indexOf('retry-attempt') >= 0);
  console.log('PASS retry succeeds on second attempt');

  /* Retry: exhausted after max attempts. */
  var re = runPublishFake('retry-exhausted', [httpErr], false, 1,
    { online: [], retryMax: 3, retryWait: 1 });
  assert.equal(re.json.results[0].status, 'http');
  assert.equal(re.json.paused.reason, 'http');
  assert.equal(re.json.networkCalls, 4);
  console.log('PASS retry exhausts after 3 attempts');

  /* Retry: network error also retries. */
  var rn = runPublishFake('retry-network', [{ throw: true, message: 'socket hang up' }, ok(11)], false, 1,
    { online: [], retryMax: 3, retryWait: 1 });
  assert.deepEqual(rn.json.results.map(function (r) { return r.status; }), ['submitted']);
  assert.equal(rn.json.networkCalls, 2);
  console.log('PASS network error retries');

  /* Retry: verify failure pauses, never blind-resubmits. */
  var rf = runPublishFake('retry-verifyfail', [httpErr], false, 1,
    { retryMax: 3, retryWait: 1, verifyFail: true });
  assert.equal(rf.json.results[0].status, 'verify-failed');
  assert.equal(rf.json.paused.reason, 'verify-failed');
  assert(rf.json.paused.message.indexOf('\u7b2c 11 \u7ae0') >= 0, 'paused message lacks chapter number');
  assert(rf.json.paused.message.indexOf('synthetic verify failure') >= 0,
    'paused message lacks real reason');
  assert(rf.json.paused.message.indexOf('{}') < 0, 'paused message still empty object');
  assert.equal(rf.json.networkCalls, 1);
  console.log('PASS verify failure pauses without resubmit: ' + rf.json.paused.message);

  /* quota must not retry. */
  var rq = runPublishFake('retry-quota', [
    { ok: false, status: 'quota', data: { code: 'quota_exceeded' } }
  ], false, 1, { retryMax: 3, retryWait: 1 });
  assert.equal(rq.json.results[0].status, 'quota');
  assert.equal(rq.json.networkCalls, 1);
  console.log('PASS quota does not retry');

  /* This checks the fixed test seed, never the real publish-progress.json. */
  var prog = JSON.parse(fs.readFileSync(FIXTURE_PROGRESS, 'utf8'));
  assert.deepEqual(prog.completed, [10]);
  assert.equal(prog.failed.length, 0);
  assert.equal(prog.paused, null);
  assert.equal(prog.lastChapterNo, 10);
  console.log('PASS progress corrected for chapter 10');

  /* Optional live online calibration (author's real session only): opt in with
   * FANQIE_TEST_LIVE_CALIBRATION=1 so a fresh clone never hits the live API. */
  if (process.env.FANQIE_TEST_LIVE_CALIBRATION === '1') {
    const calPort = 18775;
    const calBase = 'http://127.0.0.1:' + calPort;
    const calChild = spawn(process.execPath, ['server.mjs'], {
      cwd: process.cwd(),
      env: Object.assign({}, process.env, { FANQIE_PORT: String(calPort), FANQIE_NO_BROWSER: '1' }),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let calOut = '';
    calChild.stdout.on('data', function (d) { calOut += d; });
    calChild.stderr.on('data', function (d) { calOut += d; });
    try {
      let ready = false;
      for (let i = 0; i < 60; i++) {
        try { const r = await fetch(calBase + '/api/status'); if (r.ok) { ready = true; break; } } catch (e) { /* retry */ }
        await new Promise(function (r) { setTimeout(r, 100); });
      }
      assert(ready, 'calibration server not ready: ' + calOut);
      const cr = await fetch(calBase + '/api/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      const cj = await cr.json();
      assert.equal(cj.ok, true);
      assert(cj.ck.publishedCount >= 10, 'online count below 10');
      assert.equal(cj.ck.resumeFrom, cj.ck.publishedCount + 1);
      console.log('PASS online calibration published=' + cj.ck.publishedCount +
        ' resume=' + cj.ck.resumeFrom);
    } finally {
      calChild.kill();
    }
  } else {
    console.log('SKIP online calibration: no session');
  }

  /* Static guard for the corrected login/CSRF signals. */
  const src = fs.readFileSync(path.join(process.cwd(), 'server.mjs'), 'utf8');
  for (const k of [
    "page.on('request'", 'x-secsdk-csrf-token', 'code === 0',
    '/api/author/account/info/v0/', '/api/author/book/book_list/v0/',
    'book-manage', 'c.value.length > 20', 'cookies.length >= 2'
  ]) {
    assert(src.indexOf(k) >= 0, 'server.mjs missing signal: ' + k);
  }
  for (const k of [
    "r.headers.get('X-Secsdk-Csrf-Token')", 'document.cookie.match'
  ]) {
    assert(src.indexOf(k) < 0, 'server.mjs still has wrong CSRF path: ' + k);
  }
  const pub = fs.readFileSync(path.join(process.cwd(), 'publish.mjs'), 'utf8');
  assert(pub.indexOf('cfg.publish_endpoint') < 0, 'publish.mjs still uses invented endpoint');
  assert(pub.indexOf("import('fanqie-autopub-mcp/dist/services/chapter.js')") >= 0,
    'publish.mjs missing MCP uploadChapter import');
  assert(pub.indexOf("readFileSync(chapter.extractedFile, 'utf8')") >= 0,
    'publish.mjs does not read UTF-8 body');
  assert(pub.indexOf('content: content') >= 0, 'publish.mjs does not pass content to uploadChapter');
  assert(pub.indexOf('content.trim()') >= 0, 'publish.mjs missing empty-body guard');
  assert(pub.indexOf('file_path: chapter.extractedFile') < 0,
    'publish.mjs still passes tool-layer file_path to services layer');
  assert(pub.indexOf('if (isPublishedResult(r))') >= 0, 'publish.mjs lacks success-first check');
  assert(pub.indexOf('d.publishedAfter > d.publishedBefore') >= 0,
    'publish.mjs lacks published-count success check');
  assert(pub.indexOf("reason: 'audit'") < 0, 'publish.mjs still pauses on audit');
  assert(src.indexOf('async function launchBrowser') >= 0, 'server.mjs lacks shared launcher');
  assert((src.match(/puppeteer\.launch\(/g) || []).length === 1,
    'server.mjs has more than one puppeteer.launch call');
  assert(src.indexOf('--window-size=') >= 0, 'server.mjs lacks window-size arg');
  assert(src.indexOf('setLoginViewport') >= 0, 'server.mjs lacks setViewport helper');
  assert((src.match(/tryClickScanTab\(page\)/g) || []).length >= 2,
    'server.mjs does not try scan tab on both platforms');
  assert(pub.indexOf('progress.auditPending.push(c.chapterNo)') >= 0,
    'publish.mjs does not record audit-pending chapters');
  assert(src.indexOf('function calibrateQProgressFromCheck') >= 0,
    'qidian check calibration missing');
  assert(src.indexOf("kind: 'check-calibrated'") >= 0,
    'qidian calibration log missing');
  assert(src.indexOf('n >= resumeFrom && completed.indexOf(n) < 0 && auditPending.indexOf(n) < 0') >= 0,
    'qidian pending formula not online-authoritative');
  console.log('PASS static login/csrf/publish signals');

  /* Chapter file import: browser cannot expose absolute paths, so the panel
   * posts selected .md/.txt contents and expects a relative staged directory. */
  const impChild = spawn(process.execPath, ['server.mjs'], {
    cwd: TEST_RIG,
    env: Object.assign({}, process.env, {
      FANQIE_PORT: '18767', FANQIE_NO_BROWSER: '1',
      FANQIE_CHROME_PATH: 'C:/__missing__/chrome.exe'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let impOut = '';
  impChild.stdout.on('data', function (d) { impOut += d; });
  impChild.stderr.on('data', function (d) { impOut += d; });
  try {
    let impReady = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch('http://127.0.0.1:18767/api/status'); if (r.ok) { impReady = true; break; } } catch (e) { /* retry */ }
      await new Promise(function (r) { setTimeout(r, 100); });
    }
    assert(impReady, 'import server not ready: ' + impOut);
    const two = [
      { name: 'CH-001.md', content: '# \u7b2c1\u7ae0 \u5bfc\u5165\u6d4b\u8bd5\u4e00\n\n\u6b63\u6587\u4e00\u3002\n\n\u3010\u7b2c1\u7ae0 \u5b8c\u3011\n' },
      { name: 'CH-002.md', content: '# \u7b2c2\u7ae0 \u5bfc\u5165\u6d4b\u8bd5\u4e8c\n\n\u6b63\u6587\u4e8c\u3002\n\n\u3010\u7b2c2\u7ae0 \u5b8c\u3011\n' }
    ];
    const imp = await fetch('http://127.0.0.1:18767/api/import-chapters', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'fanqie', files: two })
    }).then(function (r) { return r.json(); });
    assert.equal(imp.ok, true, 'import failed: ' + JSON.stringify(imp));
    assert.equal(imp.chapterCount, 2, 'import detail: ' + JSON.stringify(imp));
    assert.equal(imp.chapterDir, './.panel-selected-chapters');
    const impStatus = await fetch('http://127.0.0.1:18767/api/status').then(function (r) { return r.json(); });
    assert.equal(impStatus.totalLocal, 2);
    assert.equal(impStatus.pendingCount, 2);
    const body1 = fs.readFileSync(path.join(TEST_RIG, 'extracted', 'CH-001.txt'), 'utf8');
    assert(body1.indexOf('\u6b63\u6587\u4e00') >= 0, 'imported body missing');
    assert(body1.indexOf('\u5bfc\u5165\u6d4b\u8bd5\u4e00') < 0, 'body should not repeat title');
    console.log('PASS chapter file import -> relative staged dir');
  } finally {
    impChild.kill();
  }

  console.log('ALL PASS');
  child.kill();
  cleanRig();
})().catch(function (e) {
  console.error('FAIL', e);
  console.error('server out: ' + out);
  child.kill();
  cleanRig();
  process.exit(1);
});
