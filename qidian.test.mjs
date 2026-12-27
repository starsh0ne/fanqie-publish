/* Mock acceptance test for the qidian platform layer. Pure ASCII source.
 * No real login, no real publish, no network calls to write.qq.com. */
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CWD = process.cwd();
const TMP = path.join(os.tmpdir(), 'fanqie-mock-panel', 'qidian');
const QSESSION = path.join(TMP, 'qidian-session.json');
const QPROGRESS = path.join(TMP, 'qidian-progress.json');
const FCONFIG = path.join(os.tmpdir(), 'fanqie-mock-panel', 'config.json');

function startServer(port, extraEnv) {
  const child = spawn(process.execPath, ['server.mjs', '--mock'], {
    cwd: CWD,
    env: Object.assign({}, process.env, {
      FANQIE_PORT: String(port), FANQIE_NO_BROWSER: '1'
    }, extraEnv || {}),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', function (d) { out += d; });
  child.stderr.on('data', function (d) { out += d; });
  return { child: child, out: function () { return out; }, base: 'http://127.0.0.1:' + port };
}
async function waitReady(s) {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(s.base + '/api/status'); if (r.ok) return; } catch (e) { /* retry */ }
    await new Promise(function (r) { setTimeout(r, 100); });
  }
  throw new Error('server not ready: ' + s.out());
}
function post(s, p, b) {
  return fetch(s.base + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {})
  }).then(function (r) { return r.json(); });
}
function get(s, p) { return fetch(s.base + p).then(function (r) { return r.json(); }); }
function writeJson(f, o) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o), 'utf8');
}
function nonAscii(f) {
  const t = fs.readFileSync(path.join(CWD, f), 'utf8');
  return Array.from(t).filter(function (c) { return c.codePointAt(0) > 127; }).length;
}

(async function () {
  /* Test-only: keep the 60s base + 10s jitter production interval out of isolated mock runs. */
  const qcfgPath = path.join(CWD, 'qidian-config.json');
  const qcfgOriginal = fs.readFileSync(qcfgPath, 'utf8');
  const qcfgFast = JSON.parse(qcfgOriginal);
  qcfgFast.per_chapter_interval_ms = 1500;
  qcfgFast.interval_jitter_ms = 0;
  fs.writeFileSync(qcfgPath, JSON.stringify(qcfgFast, null, 2) + '\n', 'utf8');
  try {
  const s = startServer(18790, {});
  await waitReady(s);
  console.log('server out: ' + s.out().trim());

  /* 1. platform switch UI */
  const html = await fetch(s.base + '/').then(function (r) { return r.text(); });
  for (const k of ['id="platform"', 'value="fanqie"', 'value="qidian"', 'id="loginBadge"',
    'id="bookUrl"', 'id="btnCheck"', 'id="btnPublish"', 'charset="UTF-8"']) {
    assert(html.indexOf(k) >= 0, 'panel missing ' + k);
  }
  console.log('PASS platform switch UI markers');

  /* 2. default platform is fanqie; qidian status is isolated */
  const stFanqie = await get(s, '/api/status');
  assert.equal(stFanqie.platform, 'fanqie');
  assert(stFanqie.configPath.indexOf('qidian') < 0, 'fanqie config path polluted');
  const stQ = await get(s, '/api/status?platform=qidian');
  assert.equal(stQ.platform, 'qidian');
  assert.equal(stQ.cbid, '37766070203989109');
  assert.equal(stQ.bookId, '37766070203989109');
  assert(stQ.configPath.indexOf('qidian') >= 0, 'qidian config path not isolated');
  assert(stQ.progressPath.indexOf('qidian') >= 0, 'qidian progress path not isolated');
  assert.equal(stQ.sessionState, 'none');
  console.log('PASS status platform isolation cbid=' + stQ.cbid);

  /* 3. CBID parsing with & and ? suffixes */
  const cfg = await post(s, '/api/config', {
    platform: 'qidian',
    bookUrl: 'https://write.qq.com/portal/booknovels/chaptertmp/CBID/37766070203989109?a=1&b=2'
  });
  assert.equal(cfg.cbid, '37766070203989109');
  assert.equal(cfg.bookId, '37766070203989109');
  const cfg2 = await post(s, '/api/config', {
    platform: 'qidian',
    bookUrl: 'https://write.qq.com/portal/booknovels/chaptertmp/CBID/12345678901234567&x'
  });
  assert.equal(cfg2.cbid, '12345678901234567');
  /* restore the real CBID used by the rest of the test */
  await post(s, '/api/config', {
    platform: 'qidian',
    bookUrl: 'https://write.qq.com/portal/booknovels/chaptertmp/CBID/37766070203989109'
  });
  console.log('PASS qidian URL parse cbid=' + cfg.cbid + ' suffix=' + cfg2.cbid);

  /* 4. fanqie mock config was not touched by qidian config writes */
  const fanqieCfgBefore = fs.readFileSync(FCONFIG, 'utf8');
  await post(s, '/api/config', { platform: 'qidian', chapterDir: 'C:/tmp/qidian-chapters' });
  assert.equal(fs.readFileSync(FCONFIG, 'utf8'), fanqieCfgBefore, 'fanqie config polluted');
  console.log('PASS config isolation: fanqie mock config unchanged');

  /* 5. session fresh / expired / corrupt */
  writeJson(QSESSION, {
    cookies: [{ name: 'pubtoken', value: 'mock-token', domain: '.qq.com' }],
    source: 'mock-qidian-scan', obtainedAt: new Date().toISOString()
  });
  let st = await get(s, '/api/status?platform=qidian');
  assert.equal(st.loginValid, true);
  assert.equal(st.sessionState, 'fresh');
  console.log('PASS qidian session fresh state=' + st.sessionState);

  writeJson(QSESSION, {
    cookies: [{ name: 'pubtoken', value: 'mock-token' }],
    obtainedAt: '2020-01-01T00:00:00Z'
  });
  st = await get(s, '/api/status?platform=qidian');
  assert.equal(st.loginValid, false);
  assert.equal(st.sessionState, 'expired');
  assert.equal(st.sessionSource, 'expired');
  console.log('PASS qidian session expired state=' + st.sessionState);

  fs.writeFileSync(QSESSION, '{bad json', 'utf8');
  st = await get(s, '/api/status?platform=qidian');
  assert.equal(st.loginValid, false);
  assert.equal(st.sessionState, 'corrupt');
  console.log('PASS qidian session corrupt state=' + st.sessionState);

  writeJson(QSESSION, { cookies: [{ name: 'other', value: 'x' }], obtainedAt: new Date().toISOString() });
  st = await get(s, '/api/status?platform=qidian');
  assert.equal(st.loginValid, false);
  assert.equal(st.sessionState, 'corrupt');
  console.log('PASS qidian session without pubtoken rejected');

  /* 6. mock QR login writes the qidian session */
  const lg = await post(s, '/api/login', { platform: 'qidian' });
  assert.equal(lg.ok, true);
  assert.equal(lg.platform, 'qidian');
  st = await get(s, '/api/status?platform=qidian');
  assert.equal(st.loginValid, true);
  assert.equal(st.sessionState, 'fresh');
  console.log('PASS qidian mock QR login source=' + st.sessionSource);

  /* 7. chapter detection: mock volumes 5 + 7 = 12 */
  const ck = await post(s, '/api/check', { platform: 'qidian' });
  assert.equal(ck.platform, 'qidian');
  assert.equal(ck.onlineVolumes, 2);
  assert.equal(ck.ck.publishedCount, 12);
  assert.equal(ck.ck.resumeFrom, 13);
  assert.equal(ck.ck.pendingCount, 78);
  console.log('PASS qidian check volumes=' + ck.onlineVolumes + ' published=' + ck.ck.publishedCount +
    ' resume=' + ck.ck.resumeFrom + ' pending=' + ck.ck.pendingCount);

  /* 8. publish preview + mock confirm + resume */
  const pv = await post(s, '/api/publish', { platform: 'qidian', count: 5, confirm: false });
  assert.deepEqual(pv.chapters, [13, 14, 15, 16, 17]);
  assert.equal(pv.submitted, false);
  const pb = await post(s, '/api/publish', { platform: 'qidian', count: 5, confirm: true });
  assert.deepEqual(pb.chapters.map(function (r) { return r.chapterNo; }), [13, 14, 15, 16, 17]);
  assert.equal(pb.simulated, true);
  assert.equal(pb.submitted, false);
  const prog = JSON.parse(fs.readFileSync(QPROGRESS, 'utf8'));
  assert.deepEqual(prog.completed, Array.from({ length: 17 }, function (unused, i) { return i + 1; }));
  const ck2 = await post(s, '/api/check', { platform: 'qidian' });
  assert.equal(ck2.ck.completedCount, 12, 'check must align ledger with online count');
  const pv2 = await post(s, '/api/publish', { platform: 'qidian', count: 5, confirm: false });
  assert.deepEqual(pv2.chapters, [13, 14, 15, 16, 17]);
  console.log('PASS qidian mock publish + check recalibrates stale ledger');

  /* 9. qidian progress was not written into the fanqie progress file path */
  const stF2 = await get(s, '/api/status');
  assert.equal(stF2.platform, 'fanqie');
  assert(stF2.progressPath.indexOf('qidian') < 0);
  console.log('PASS progress isolation paths differ');
  s.child.kill();

  /* 10. volume fixture via hook: count-only parsing, different total */
  const fixture = path.join(os.tmpdir(), 'qidian-chapters-fixture.json');
  writeJson(fixture, {
    result: { volumes: [{ chapters: [{ chapterNo: 1 }, { chapterNo: 2 }, { chapterNo: 3 }] },
      { chapters: [{ index: 1 }, { index: 2 }, { index: 3 }, { index: 4 }] }] }
  });
  const s2 = startServer(18791, { FANQIE_TEST_QIDIAN_CHAPTERS: fixture });
  await waitReady(s2);
  const ck3 = await post(s2, '/api/check', { platform: 'qidian' });
  assert.equal(ck3.ck.publishedCount, 7);
  assert.equal(ck3.ck.resumeFrom, 8);
  console.log('PASS qidian volume grouping count=' + ck3.ck.publishedCount + ' resume=' + ck3.ck.resumeFrom);
  s2.child.kill();

  /* 10b. stale ledger recovered from online count at check time. */
  const fixture12 = path.join(os.tmpdir(), 'qidian-chapters-fixture-12.json');
  writeJson(fixture12, {
    result: { volumes: [{ chapters: Array.from({ length: 12 }, function (unused, i) {
      return { chapterNo: i + 1 };
    }) }] }
  });
  const s3 = startServer(18792, { FANQIE_TEST_QIDIAN_CHAPTERS: fixture12 });
  await waitReady(s3);
  writeJson(QPROGRESS, {
    version: 1, platform: 'qidian',
    completed: Array.from({ length: 20 }, function (unused, i) { return i + 1; }),
    auditPending: [25], failed: [{ chapterNo: 11, kind: 'http' }],
    paused: { chapterNo: 21, reason: 'network' }, lastChapterNo: 20
  });
  const ck4 = await post(s3, '/api/check', { platform: 'qidian' });
  assert.equal(ck4.ck.publishedCount, 12);
  assert.equal(ck4.ck.completedCount, 12);
  assert.equal(ck4.ck.resumeFrom, 13);
  assert.equal(ck4.ck.pendingCount, 77);
  assert(ck4.ck.pendingNos.indexOf(25) < 0, 'auditPending chapter resubmitted');
  const prog4 = JSON.parse(fs.readFileSync(QPROGRESS, 'utf8'));
  assert.deepEqual(prog4.completed, Array.from({ length: 12 }, function (unused, i) { return i + 1; }));
  assert.equal(prog4.lastChapterNo, 12);
  assert.equal(prog4.paused, null);
  assert.equal(prog4.failed.length, 0);
  assert.deepEqual(prog4.auditPending, [25]);
  const qlog = path.join(os.tmpdir(), 'fanqie-mock-panel', 'qidian', 'qidian-publish.log');
  assert(fs.readFileSync(qlog, 'utf8').indexOf('check-calibrated') >= 0,
    'check calibration log missing');
  console.log('PASS qidian check calibrates stale ledger 20 -> 12, pending 78');
  s3.child.kill();

  /* 10c. guardrail: empty online response must not clear the ledger. */
  const fixture0 = path.join(os.tmpdir(), 'qidian-chapters-fixture-0.json');
  writeJson(fixture0, { result: { volumes: [] } });
  const s4 = startServer(18793, { FANQIE_TEST_QIDIAN_CHAPTERS: fixture0 });
  await waitReady(s4);
  writeJson(QPROGRESS, {
    version: 1, platform: 'qidian', completed: [1, 2, 3],
    failed: [], paused: null, lastChapterNo: 3
  });
  const ck5 = await post(s4, '/api/check', { platform: 'qidian' });
  assert.equal(ck5.ck.publishedCount, 0);
  const prog5 = JSON.parse(fs.readFileSync(QPROGRESS, 'utf8'));
  assert.deepEqual(prog5.completed, [1, 2, 3], 'empty online response cleared ledger');
  console.log('PASS qidian check guardrail keeps ledger when online count is 0');
  s4.child.kill();

  /* 11. qidian-publish.mjs dry-run: offline and write-free */
  const i18n = JSON.parse(fs.readFileSync(path.join(CWD, 'i18n.zh.json'), 'utf8'));
  const qcfg = JSON.parse(fs.readFileSync(path.join(CWD, 'qidian-config.json'), 'utf8'));
  const report = JSON.parse(fs.readFileSync(path.join(CWD, 'extracted/report.json'), 'utf8'));
  const dryProg = path.join(os.tmpdir(), 'qidian-dry-progress.json');
  try { fs.unlinkSync(dryProg); } catch (e) { /* fresh */ }
  const dryOut = JSON.parse(execFileSync(process.execPath, [
    'qidian-publish.mjs', '--dry-run', '--progress-file', dryProg
  ], { cwd: CWD, encoding: 'utf8' }));
  assert.equal(dryOut.platform, 'qidian');
  assert.equal(dryOut.networkCalls, 0);
  assert.equal(dryOut.submitted, false);
  assert.equal(dryOut.summary.totalChapters, 90);
  assert.equal(fs.existsSync(dryProg), false, 'dry-run created progress file');
  const plan13 = dryOut.submitPlan.find(function (r) { return r.chapterNo === 13; });
  assert.equal(plan13.relativeNo, 1);
  assert.equal(plan13.words, report.chapters.find(function (c) { return c.chapterNo === 13; }).words);
  const plan90 = dryOut.submitPlan.find(function (r) { return r.chapterNo === 90; });
  assert.equal(plan90.relativeNo, 20);
  assert.equal(dryOut.volumePlan.dryRun, true);

  function dryPlanFor(single) {
    const env = Object.assign({}, process.env, {
      FANQIE_TEST_QIDIAN_SINGLE_VOLUME: single ? '1' : '0'
    });
    return JSON.parse(execFileSync(process.execPath, [
      'qidian-publish.mjs', '--dry-run', '--progress-file', dryProg
    ], { cwd: CWD, encoding: 'utf8', env: env })).submitPlan;
  }
  const oneVol = dryPlanFor(true);
  const findTitle = function (plan, n) {
    return plan.find(function (r) { return r.chapterNo === n; }).finalTitle;
  };
  assert.equal(findTitle(oneVol, 1), '\u7b2c1\u7ae0 \u56db\u53e3');
  assert.equal(findTitle(oneVol, 12), '\u7b2c12\u7ae0 \u65e7\u53f7');
  assert.equal(findTitle(oneVol, 13), '\u7b2c13\u7ae0 \u540c\u53f7');
  assert.equal(findTitle(oneVol, 14), '\u7b2c14\u7ae0 \u5e76\u7ad9');
  assert.equal(findTitle(oneVol, 16), '\u7b2c16\u7ae0 \u672b\u7b14');
  assert.equal(oneVol.find(function (r) { return r.chapterNo === 13; }).relativeNo, 1);
  const fiveVol = dryPlanFor(false);
  assert.equal(findTitle(fiveVol, 13), '\u7b2c1\u7ae0 \u540c\u53f7');
  assert.equal(fiveVol.find(function (r) { return r.chapterNo === 13; }).relativeNo, 1);
  console.log('PASS qidian title numbering: single=global, five-act=relative');
  assert.equal(dryOut.volumePlan.mode, 'auto');
  assert(dryOut.volumePlan.willCreate.length > 0, 'dry-run did not list planned volumes');
  console.log('PASS qidian dry-run offline chapters=' + dryOut.summary.totalChapters +
    ' rel13=' + plan13.relativeNo + ' rel90=' + plan90.relativeNo +
    ' willCreate=' + dryOut.volumePlan.willCreate.length);

  /* 12. real-result classification with synthetic submits */
  const sessFile = path.join(os.tmpdir(), 'qidian-test-session.json');
  writeJson(sessFile, {
    cookies: [{ name: 'pubtoken', value: 'mock-token', domain: '.write.qq.com', path: '/' }],
    localStorage: [{ name: 'mock-key', value: 'mock-value' }],
    obtainedAt: new Date().toISOString()
  });
  const okAction = 'saved';
  const auditText = (i18n.qidian.anomaly.auditKeywords || [])[0];
  function runFake(name, rows, keep, count, opts) {
    const o = opts || {};
    const from = o.from || 13;
    const f = path.join(os.tmpdir(), 'qidian-fake-' + name + '.json');
    const p = path.join(os.tmpdir(), 'qidian-fake-' + name + '-prog.json');
    const l = path.join(os.tmpdir(), 'qidian-fake-' + name + '.log');
    writeJson(f, rows);
    if (!keep) { try { fs.unlinkSync(p); } catch (e) { /* fresh */ } }
    if (o.progressSeed) writeJson(p, o.progressSeed);
    try { fs.unlinkSync(l); } catch (e) { /* fresh */ }
    const env = Object.assign({}, process.env, {
      FANQIE_TEST_QIDIAN_SUBMIT_RESULTS: f,
      FANQIE_TEST_QIDIAN_SESSION_FILE: sessFile,
      FANQIE_TEST_QIDIAN_SINGLE_VOLUME: o.single === undefined ? '0' : String(o.single)
    });
    if (o.volumes) {
      const vf = path.join(os.tmpdir(), 'qidian-fake-' + name + '-volumes.json');
      writeJson(vf, o.volumes);
      env.FANQIE_TEST_QIDIAN_VOLUMES = vf;
    } else {
      delete env.FANQIE_TEST_QIDIAN_VOLUMES;
    }
    if (o.volumeMode) env.FANQIE_TEST_QIDIAN_VOLUME_MODE = o.volumeMode;
    else delete env.FANQIE_TEST_QIDIAN_VOLUME_MODE;
    if (o.online) {
      const of = path.join(os.tmpdir(), 'qidian-fake-' + name + '-online.json');
      writeJson(of, o.online);
      env.FANQIE_TEST_QIDIAN_ONLINE = of;
    } else {
      delete env.FANQIE_TEST_QIDIAN_ONLINE;
    }
    const outText = execFileSync(process.execPath, [
      'qidian-publish.mjs', '--confirm', '--from', String(from), '--count', String(count || 3),
      '--progress-file', p, '--log-file', l
    ], { cwd: CWD, encoding: 'utf8', env: env });
    return {
      json: JSON.parse(outText),
      prog: JSON.parse(fs.readFileSync(p, 'utf8')),
      log: fs.existsSync(l) ? fs.readFileSync(l, 'utf8') : ''
    };
  }
  const good = function (n) { return { ok: true, status: 'published', data: { action: okAction, message: auditText } }; };

  const r1 = runFake('auditmsg', [good(13), good(14), good(15)]);
  assert.deepEqual(r1.json.results.map(function (r) { return r.status; }),
    ['submitted', 'submitted', 'submitted']);
  assert.equal(r1.json.paused, null);
  assert.deepEqual(r1.prog.completed, [13, 14, 15]);
  console.log('PASS qidian success with audit notice continues');

  const calib = runFake('calibrate', [good(3)], false, 1, {
    from: 99,
    online: { result: { allChapter: 2, chapters: [{ chaptersort: '1000' }, { chaptersort: '2000' }] } },
    progressSeed: {
      version: 1, platform: 'qidian', completed: [2],
      failed: [{ chapterNo: 1, kind: 'http' }, { chapterNo: 2, kind: 'http' }],
      paused: { chapterNo: 2, reason: 'http' }, lastChapterNo: 2
    }
  });
  assert.deepEqual(calib.prog.completed, [1, 2]);
  assert.equal(calib.prog.failed.length, 0);
  assert.equal(calib.prog.paused, null);
  assert.equal(calib.prog.lastChapterNo, 2);
  assert(calib.log.indexOf('progress-calibrated') >= 0,
    'calibration log missing');
  console.log('PASS qidian calibration uses allChapter/chaptersort and clears ledger');

  const badCalib = runFake('badcalib', [good(3)], false, 1, {
    from: 99,
    online: { result: { chapters: [{ chaptersort: '3000' }, { chaptersort: '5000' }] } },
    progressSeed: {
      version: 1, platform: 'qidian', completed: [2],
      failed: [{ chapterNo: 3, kind: 'http' }],
      paused: { chapterNo: 3, reason: 'http' }, lastChapterNo: 2
    }
  });
  assert.deepEqual(badCalib.prog.completed, [2], 'invalid calibration corrupted completed');
  assert.equal(badCalib.prog.paused.chapterNo, 3, 'invalid calibration cleared paused');
  assert(badCalib.log.indexOf('progress-calibration-warning') >= 0,
    'invalid calibration warning missing');
  console.log('PASS qidian rejects invalid calibrated chapter numbers');

  const r2 = runFake('quota', [good(13),
    { ok: false, status: 'error', data: { code: 'quota_exceeded' } }, good(14)]);
  assert.deepEqual(r2.json.results.map(function (r) { return r.status; }), ['submitted', 'quota']);
  assert.equal(r2.json.paused.reason, 'quota');
  assert.deepEqual(r2.prog.completed, [13]);
  console.log('PASS qidian quota pauses batch');

  const r3 = runFake('http', [{ ok: false, status: 'error', data: { code: 'http_404' } }]);
  assert.equal(r3.json.results[0].status, 'http');
  assert.equal(r3.json.paused.reason, 'http');
  console.log('PASS qidian http pauses batch');

  const r4 = runFake('network', [{ throw: true, message: 'socket hang up' }]);
  assert.equal(r4.json.results[0].status, 'network');
  assert.equal(r4.json.paused.reason, 'network');
  assert(r4.log.indexOf('"stack"') >= 0 && r4.log.indexOf('socket hang up') >= 0,
    'network log missing stack');
  console.log('PASS qidian network pauses batch with stack log');

  const auditRows = [{ ok: false, status: 'audit', data: { status: 'audit_pending' } }, good(14)];
  const a1 = runFake('auditdedupe', auditRows, false, 2);
  assert.deepEqual(a1.json.results.map(function (r) { return r.status; }), ['audit', 'submitted']);
  assert.deepEqual(a1.prog.auditPending, [13]);
  assert.deepEqual(a1.prog.completed, [14]);
  const a2 = runFake('auditdedupe', auditRows, true, 2);
  assert(a2.json.results.every(function (r) { return r.chapterNo !== 13; }),
    'audit chapter 13 was resubmitted');
  console.log('PASS qidian audit dedupe skips chapter 13 on rerun');

  const mv = runFake('manualvol', [{ ok: false, status: 'manual_volume',
    data: { code: 'manual_volume_missing' } }], false, 1);
  assert.equal(mv.json.paused.reason, 'manual_volume');
  console.log('PASS qidian manual volume pauses batch');

  const vol2 = '\u7b2c2\u5e55 \u9a7f\u9053\u4e0a\u7684\u8d26';
  const va = runFake('autovol', [good(13)], false, 1,
    { volumes: { existing: [], createFail: [] } });
  assert.deepEqual(va.json.volumeReport.created, [vol2]);
  assert(va.log.indexOf('volume-created') >= 0, 'volume creation not logged');
  console.log('PASS qidian auto creates missing volume');

  const nonBody = ['\u4f5c\u54c1\u76f8\u5173', '\u5b58\u7a3f\u7bb1'];
  const vb = runFake('volexists', [good(13)], false, 1,
    { volumes: { existing: [vol2].concat(nonBody), createFail: [] } });
  assert.deepEqual(vb.json.volumeReport.created, []);
  assert(vb.json.volumeReport.existing.every(function (v) { return nonBody.indexOf(v) < 0; }),
    'non-body volume not filtered');
  console.log('PASS qidian skips existing volume and filters non-body volumes');

  const vc = runFake('volfail', [good(13)], false, 1,
    { volumes: { existing: [], createFail: [vol2] } });
  assert.equal(vc.json.paused.reason, 'volume-create-failed');
  assert(vc.log.indexOf('volume-create-failed') >= 0, 'volume failure not logged');
  console.log('PASS qidian volume create failure pauses');

  const vm = runFake('manualmode', [{ ok: false, status: 'manual_volume',
    data: { code: 'manual_volume_missing' } }], false, 1, { volumeMode: 'manual' });
  assert.equal(vm.json.paused.reason, 'manual_volume');
  console.log('PASS qidian manual mode compatibility');

  const vol1 = '\u7b2c1\u5e55 \u63a5\u5355\u4e0e\u542f\u7a0b';
  const pure1 = '\u63a5\u5355\u4e0e\u542f\u7a0b';
  const norm = runFake('normalize', [good(1)], false, 1,
    { from: 1, volumes: { existing: [pure1] } });
  assert.deepEqual(norm.json.volumeReport.created, []);
  assert(norm.log.indexOf('volume-found') >= 0, 'normalized volume not matched');
  console.log('PASS qidian normalized volume matches existing: ' + vol1 + ' == ' + pure1);

  const blockedMsg = '\u5df2\u6709\u5206\u5377\u9700\u53d1\u5e03\u7ae0\u8282\u540e\u624d\u80fd\u65b0\u5efa\u5206\u5377';
  const blocked = runFake('blocked', [good(13)], false, 1, {
    volumes: { existing: [], volumeResponse: { returnCode: 0, returnMsg: blockedMsg } }
  });
  assert.equal(blocked.json.paused.reason, 'volume-create-blocked');
  assert(blocked.json.paused.message.indexOf(blockedMsg) >= 0,
    'server returnMsg not surfaced');
  console.log('PASS qidian volume-create-blocked from server returnMsg');

  const rejected = runFake('reject', [good(13)], false, 1, {
    volumes: { existing: [], volumeResponse: { returnCode: 0, returnMsg: 'server reject' } }
  });
  assert.equal(rejected.json.paused.reason, 'volume-create-failed');
  assert(rejected.json.paused.message.indexOf('server reject') >= 0,
    'generic server rejection not surfaced');
  console.log('PASS qidian server rejection is not recorded as created');

  const recheck = runFake('recheckfail', [good(13)], false, 1, {
    volumes: { existing: [], recheckFail: true }
  });
  assert.equal(recheck.json.paused.reason, 'volume-create-failed');
  console.log('PASS qidian recheck failure is not recorded as created');

  function runPageScenario(name, scenario, opts) {
    const o = opts || {};
    const sf = path.join(os.tmpdir(), 'qidian-page-' + name + '.json');
    const af = path.join(os.tmpdir(), 'qidian-page-' + name + '-actions.json');
    const pf = path.join(os.tmpdir(), 'qidian-page-' + name + '-prog.json');
    const lf = path.join(os.tmpdir(), 'qidian-page-' + name + '.log');
    const rf = path.join(os.tmpdir(), 'qidian-page-' + name + '-results.json');
    writeJson(sf, Object.assign({}, scenario, { actionsFile: af }));
    writeJson(rf, o.noFake ? [] : [good(13)]);
    try { fs.unlinkSync(pf); } catch (e) { /* fresh */ }
    try { fs.unlinkSync(af); } catch (e) { /* fresh */ }
    const outText = execFileSync(process.execPath, [
      'qidian-publish.mjs', '--confirm', '--from', '13', '--count', '1',
      '--progress-file', pf, '--log-file', lf
    ], {
      cwd: CWD, encoding: 'utf8',
      env: (function () {
        const e = Object.assign({}, process.env, {
          FANQIE_TEST_QIDIAN_PAGE: sf,
          FANQIE_TEST_QIDIAN_SESSION_FILE: sessFile,
          FANQIE_TEST_QIDIAN_WORD_TIMEOUT_MS: '500',
          FANQIE_TEST_QIDIAN_WORD_INTERVAL_MS: '50',
          FANQIE_TEST_QIDIAN_EDITOR_TIMEOUT_MS: '200',
          FANQIE_TEST_QIDIAN_EDITOR_INTERVAL_MS: '20'
        });
        if (!o.noFake) e.FANQIE_TEST_QIDIAN_SUBMIT_RESULTS = rf;
        else delete e.FANQIE_TEST_QIDIAN_SUBMIT_RESULTS;
        if (o.singleVolume !== undefined) {
          e.FANQIE_TEST_QIDIAN_SINGLE_VOLUME = String(o.singleVolume);
        }
        return e;
      })()
    });
    return {
      json: JSON.parse(outText),
      actions: fs.existsSync(af) ? JSON.parse(fs.readFileSync(af, 'utf8')) : [],
      log: fs.existsSync(lf) ? fs.readFileSync(lf, 'utf8') : ''
    };
  }
  const pageUrl = 'https://write.qq.com/portal/booknovels/chaptertmp/CBID/37766070203989109/#ccid=-1';
  const okPage = runPageScenario('inject', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    recheckVolumes: [vol2]
  }, { singleVolume: false });
  const names = okPage.actions.map(function (a) { return a.action; });
  for (const k of ['setCookie', 'evaluateOnNewDocument', 'waitForSelector', 'waitForResponse']) {
    assert(names.indexOf(k) >= 0, 'stub page missing action: ' + k);
  }
  const typeAction = okPage.actions.find(function (a) {
    return a.action === 'type' && String(a.detail).indexOf(vol2) >= 0;
  });
  assert(typeAction, 'volume name was not typed');
  assert(String(typeAction.detail).indexOf('\u7b2c\u4e8c\u5377') < 0,
    'prefilled volume name was not cleared');
  assert.equal(okPage.json.paused, null);
  const gotos = okPage.actions.filter(function (a) { return a.action === 'goto'; })
    .map(function (a) { return String(a.detail || ''); });
  const pubGoto = gotos.find(function (u) { return u.indexOf('chaptertmp') >= 0; }) || '';
  assert.equal((pubGoto.match(/#ccid=-1/g) || []).length, 1,
    'publish URL has duplicate ccid fragment: ' + pubGoto);
  assert(pubGoto.indexOf('##') < 0, 'publish URL has duplicate hash: ' + pubGoto);
  console.log('PASS qidian publish URL idempotent: ' + pubGoto);
  console.log('PASS qidian stub page injects session and waits for entry');

  const badPage = runPageScenario('expired', {
    url: 'https://write.qq.com/portal/login', entryFound: false, dialogFound: false, volumes: []
  }, { singleVolume: false });
  assert.equal(badPage.json.paused.reason, 'session-expired');
  assert(badPage.json.paused.message.indexOf('\u4f1a\u8bdd\u5df2\u5931\u6548') >= 0,
    'session expired message missing');
  assert(badPage.json.paused.message.indexOf('volume entry missing') < 0,
    'session expiry misreported as selector error');
  console.log('PASS qidian stub page reports session expired instead of selector error');

  const successText = (i18n.qidian.anomaly.successKeywords || [])[0] || 'saved';
  const singleOk = runPageScenario('single', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    volumeText: qcfg.expected_volume_name,
    modelVolume: qcfg.expected_volume_name,
    tinyMCE: true, statusText: successText,
    bodyWordCountText: '\u672c\u7ae0\u5b57\u6570\uff1a11 \u5b57',
    textnum: 11, contentLength: 2675,
    syncResult: {
      writer: 'insertContent', editorId: 'mce_0', isComposing: false,
      contentLength: 2675
    },
    creationNoticeText: '\u9605\u6587\u96c6\u56e2\u4f5c\u5bb6\u521b\u4f5c\u987b\u77e5',
    publishResponse: { returnCode: 1000000, result: { ccid: 'stub-ccid', status: '2' } }
  }, { noFake: true });
  assert.equal(singleOk.json.paused, null);
  assert.equal(singleOk.json.results[0].status, 'submitted');
  const singleActions = singleOk.actions.map(function (a) { return a.action; });
  assert(singleActions.indexOf('editor-probe') >= 0, 'healthy editor probe missing');
  assert(singleActions.indexOf('page.reload') < 0, 'healthy editor triggered reload');
  assert(singleActions.indexOf('waitForFunction') >= 0, 'render wait missing');
  assert(singleActions.indexOf('volume-model') >= 0, 'structured volume read missing');
  assert(singleActions.indexOf('tinyMCE.detect') >= 0, 'TinyMCE not detected');
  assert(singleActions.indexOf('tinyMCE.setContent') >= 0, 'TinyMCE setContent not called');
  assert(singleActions.indexOf('keyboard-fallback') >= 0, 'iframe keyboard fallback missing');
  const arrow = singleOk.actions.find(function (a) {
    return a.action === 'keyboard.press' && String(a.detail) === 'ArrowRight';
  });
  assert(arrow, 'ArrowRight not pressed');
  for (const k of ['"writer":"insertContent"', '"editorId"', '"isComposing"', '"pageUrl"']) {
    assert(singleOk.log.indexOf(k) >= 0, 'diagnostic field missing: ' + k);
  }
  assert(singleActions.indexOf('word-count-read') >= 0, 'word count not read');
  assert(singleActions.indexOf('waitForResponse') >= 0, 'publish response wait missing');
  assert(singleOk.actions.some(function (a) {
    return a.action === 'click' && String(a.detail).indexOf('btn-send-sure') >= 0;
  }), 'final publish button not clicked');
  assert(singleOk.log.indexOf('creation-agreed') >= 0, 'creation notice not agreed');
  assert(singleOk.log.indexOf('publish-confirmed') >= 0, 'publish not confirmed');
  assert(singleOk.log.indexOf('chapter-published') >= 0, 'publish success not logged');
  assert(singleActions.indexOf('volume-entry') < 0, 'single mode still entered volume logic');
  const publishClick = singleOk.actions.find(function (a) {
    return a.action === 'click' && String(a.detail).indexOf('ui-button-primary') >= 0;
  });
  assert(publishClick, 'publish button not clicked');
  const saveClick = singleOk.actions.find(function (a) {
    return a.action === 'click' && String(a.detail).indexOf(':not(.ui-button-primary)') >= 0;
  });
  assert(!saveClick, 'save button clicked instead of publish');
  console.log('PASS qidian single volume uses TinyMCE and publish button');

  const title13 = dryOut.submitPlan.find(function (r) { return r.chapterNo === 13; }).finalTitle;
  const duplicate = runPageScenario('duplicate', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    volumeText: qcfg.expected_volume_name, modelVolume: qcfg.expected_volume_name,
    tinyMCE: true, statusText: successText,
    bodyWordCountText: '\u672c\u7ae0\u5b57\u6570\uff1a11 \u5b57', textnum: 11,
    syncResult: { writer: 'insertContent', editorId: 'mce_0', isComposing: false, contentLength: 2675 },
    publishedTitles: [title13],
    publishResponse: { returnCode: 1000000, result: { ccid: 'stub-ccid', status: '2' } }
  }, { noFake: true });
  assert.equal(duplicate.json.results[0].status, 'already-published');
  assert(duplicate.log.indexOf('publish-confirmed') < 0,
    'duplicate title still reached final publish');
  console.log('PASS qidian duplicate title skips publish');

  const mismatch = runPageScenario('mismatch', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    volumeText: 'ZZ-OTHER', modelVolume: 'ZZ-OTHER', tinyMCE: true, statusText: successText
  }, { noFake: true });
  assert.equal(mismatch.json.paused.reason, 'volume-mismatch');
  assert(mismatch.actions.every(function (a) { return a.action !== 'tinyMCE.setContent'; }),
    'mismatch still wrote body');
  console.log('PASS qidian volume mismatch pauses without building volumes');

  const notReady = runPageScenario('notready', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    modelReady: false, volumeText: '', tinyMCE: true, statusText: successText
  }, { noFake: true });
  assert.equal(notReady.json.paused.reason, 'page-not-ready');
  assert(notReady.json.paused.message.indexOf('\u9875\u9762\u672a\u5c31\u7eea') >= 0,
    'page-not-ready message missing');
  assert(notReady.actions.every(function (a) { return a.action !== 'tinyMCE.setContent'; }),
    'not-ready still wrote body');
  console.log('PASS qidian empty volume text reports page-not-ready, not mismatch');

  const notCounted = runPageScenario('notcounted', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    volumeText: qcfg.expected_volume_name, modelVolume: qcfg.expected_volume_name,
    tinyMCE: true, statusText: successText,
    bodyWordCountText: '\u672c\u7ae0\u5b57\u6570\uff1a0 \u5b57',
    textnum: 0, contentLength: 2675,
    syncResult: { contentLength: 2675 }
  }, { noFake: true });
  assert.equal(notCounted.json.paused.reason, 'body-not-counted');
  assert(notCounted.actions.every(function (a) { return a.action !== 'click'; }),
    'publish clicked despite zero word count');
  assert(notCounted.actions.some(function (a) { return a.action === 'tinyMCE.ExecCommand'; }),
    'ExecCommand retry not fired');
  assert(notCounted.json.paused.message.indexOf('2675') >= 0,
    'diagnostic contentLength missing');
  console.log('PASS qidian zero word count pauses before publish click');

  const syncFail = runPageScenario('syncfail', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    volumeText: qcfg.expected_volume_name, modelVolume: qcfg.expected_volume_name,
    tinyMCE: true, statusText: successText,
    syncResult: { contentLength: 0, keyupError: 'TypeError: undefined.parse' }
  }, { noFake: true });
  assert.equal(syncFail.json.paused.reason, 'body-sync-failed');
  assert(syncFail.actions.every(function (a) { return a.action !== 'click'; }),
    'publish clicked after failed body sync');
  assert(syncFail.log.indexOf('body-sync-warning') >= 0,
    'body sync warning not logged');
  console.log('PASS qidian body sync failure pauses with warning');

  const editorRetry = runPageScenario('editorretry', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    volumeText: qcfg.expected_volume_name, modelVolume: qcfg.expected_volume_name,
    tinyMCE: true, statusText: successText, textnum: 11, contentLength: 2675,
    syncResult: { writer: 'insertContent', editorId: 'mce_0', isComposing: false, contentLength: 2675 },
    editorUnhealthyUntilReload: true
  }, { noFake: true });
  assert.equal(editorRetry.json.paused, null);
  assert(editorRetry.actions.some(function (a) { return a.action === 'page.reload'; }),
    'editor reload fallback not used');
  assert(editorRetry.actions.some(function (a) { return a.action === 'tinyMCE.setContent'; }),
    'write did not happen after editor became healthy');
  console.log('PASS qidian waits for healthy editor and reloads once');

  const editorFail = runPageScenario('editorfail', {
    url: pageUrl, entryFound: true, dialogFound: true, volumes: [],
    volumeText: qcfg.expected_volume_name, modelVolume: qcfg.expected_volume_name,
    tinyMCE: true, statusText: successText, editorUnhealthy: true
  }, { noFake: true });
  assert.equal(editorFail.json.paused.reason, 'editor-not-ready');
  assert(editorFail.actions.every(function (a) { return a.action !== 'tinyMCE.setContent'; }),
    'wrote while editor was unhealthy');
  console.log('PASS qidian editor-not-ready pauses without writing');

  /* 13. static guards: ASCII, no invented endpoint, no real credentials */
  for (const f of ['server.mjs', 'qidian-publish.mjs', 'qidian.test.mjs']) {
    assert.equal(nonAscii(f), 0, f + ' is not pure ASCII');
  }
  console.log('PASS ASCII=0 for server.mjs / qidian-publish.mjs / qidian.test.mjs');
  const srcPub = fs.readFileSync(path.join(CWD, 'qidian-publish.mjs'), 'utf8');
  assert(srcPub.indexOf('publish_endpoint') < 0, 'invented endpoint present');
  assert(srcPub.indexOf('pubtoken=') < 0, 'credential literal in source');
  assert(qcfg.volume_mode === 'auto', 'auto volume mode not configured');
  for (const k of ['volume_entry', 'volume_dialog', 'volume_list', 'volume_create',
    'volume_name_input', 'volume_save']) {
    assert(qcfg.selectors && qcfg.selectors[k], 'missing selector: ' + k);
  }
  assert.equal(qcfg.volume_manage_url, qcfg.publish_page, 'volume URL must be publish page');
  assert(qcfg.selectors.volume_dialog.indexOf('.volume-dialog.nu_dialog_wrap._open') >= 0,
    'dialog selector not from real DOM');
  assert(qcfg.selectors.volume_dialog.indexOf('.ui-dialog.volume-dialog') < 0,
    'dialog selector still uses wrong ui-dialog class');
  for (const k of ['volume_list', 'volume_create', 'volume_name_input', 'volume_save']) {
    assert(qcfg.selectors[k].indexOf('.volume-dialog') >= 0,
      k + ' missing volume-dialog scope');
  }
  assert(srcPub.indexOf('async function ensureVolumes') >= 0, 'ensureVolumes missing');
  assert(srcPub.indexOf('page.setCookie.apply') >= 0, 'session cookie injection missing');
  assert(srcPub.indexOf('evaluateOnNewDocument') >= 0, 'localStorage injection missing');
  assert(srcPub.indexOf('waitForSelector(sels.entry') >= 0, 'entry render wait missing');
  assert(srcPub.indexOf('volumeSessionExpired') >= 0, 'session expiry diagnosis missing');
  assert(srcPub.indexOf('.volume-dialog.nu_dialog_wrap._open') >= 0,
    'hardcoded dialog default not updated');
  assert(srcPub.indexOf('.ui-dialog.volume-dialog') < 0,
    'hardcoded dialog default still wrong');
  assert(srcPub.indexOf('function normalizeVolumeName') >= 0, 'volume name normalization missing');
  assert(srcPub.indexOf('page.waitForResponse') >= 0, 'volume submit response wait missing');
  assert(srcPub.indexOf("el.value = ''") >= 0, 'prefilled volume name not cleared');
  assert(srcPub.indexOf("'volume-create-blocked'") >= 0,
    'blocked volume state missing');
  assert.equal(qcfg.single_volume_mode, true, 'single volume mode not default');
  assert.equal(qcfg.selectors.title, '#inputTitle', 'title selector not real DOM');
  assert(qcfg.selectors.body.indexOf('iframe#mce_0_ifr') >= 0,
    'body fallback must target TinyMCE iframe');
  assert(qcfg.selectors.body.indexOf('aria-hidden=true') >= 0,
    'body fallback must exclude hidden textarea');
  assert(qcfg.selectors.body.indexOf('#mce_0') < 0 ||
    qcfg.selectors.body.indexOf('iframe#mce_0_ifr') >= 0,
    'body fallback still targets hidden textarea');
  assert.equal(qcfg.selectors.publish, '#guideHeaderBtns button.ui-button.ui-button-primary',
    'publish selector not real DOM');
  assert.equal(qcfg.selectors.volume_indicator, 'a.volume-list',
    'volume indicator selector missing');
  assert(srcPub.indexOf('function singleVolumeMode') >= 0, 'single volume mode missing');
  assert(srcPub.indexOf('function textToHtml') >= 0, 'TinyMCE html conversion missing');
  assert(srcPub.indexOf('.setContent(h)') >= 0, 'TinyMCE setContent missing');
  assert(srcPub.indexOf('waitForFunction') >= 0, 'publish model wait missing');
  assert(srcPub.indexOf('publishVolumeList[0]') >= 0 ||
    srcPub.indexOf('publishVolumeList.length') >= 0,
    'structured volume model read missing');
  assert(srcPub.indexOf('page-not-ready') >= 0, 'page-not-ready status missing');
  assert(srcPub.indexOf("ed.fire('keyup')") >= 0, 'TinyMCE keyup sync missing');
  assert(srcPub.indexOf('body-not-counted') >= 0, 'body-not-counted status missing');
  assert(srcPub.indexOf("page.$eval('#textnum'") >= 0, 'textnum reader missing');
  assert(srcPub.indexOf("ed.fire('ExecCommand'") >= 0, 'ExecCommand retry missing');
  assert(srcPub.indexOf("'5000'") >= 0 && srcPub.indexOf("'250'") >= 0,
    'word count polling defaults missing');
  assert(srcPub.indexOf('setContentError') >= 0, 'browser-side try/catch missing');
  assert(srcPub.indexOf('body-sync-warning') >= 0, 'sync warning log missing');
  assert(srcPub.indexOf("kind: 'network', message: msg, stack:") >= 0,
    'main loop stack log missing');
  assert(srcPub.indexOf("page.on('pageerror'") >= 0, 'pageerror listener missing');
  assert(srcPub.indexOf('ed.insertContent(h)') >= 0, 'insertContent writer missing');
  assert(srcPub.indexOf("keyboard.press('ArrowRight')") >= 0,
    'real keyboard fallback missing');
  assert(srcPub.indexOf('isComposing') >= 0 && srcPub.indexOf('editorId') >= 0,
    'extended diagnostics missing');
  assert(srcPub.indexOf('async function waitForHealthyEditor') >= 0,
    'healthy editor wait missing');
  assert(srcPub.indexOf("typeof e.selection.getRng === 'function'") >= 0 &&
    srcPub.indexOf("typeof e.parser.parse === 'function'") >= 0 &&
    srcPub.indexOf("typeof e.serializer.serialize === 'function'") >= 0,
    'health checks missing');
  assert(srcPub.indexOf("err.code = 'editor-not-ready'") >= 0,
    'editor-not-ready status missing');
  assert(srcPub.indexOf('page.reload(') >= 0, 'editor reload fallback missing');
  assert(srcPub.indexOf('getEditor') < 0, 'getEditor API still used');
  assert(srcPub.indexOf('t.editors.find(') >= 0 &&
    srcPub.indexOf("typeof t.get === 'function'") >= 0,
    'editor id fallback chain incomplete');
  assert(srcPub.indexOf('index: idx >= 0 ? idx : 0') >= 0,
    'active editor index not normalized');
  assert(srcPub.indexOf('creation-agreed') >= 0, 'creation notice flow missing');
  assert(srcPub.indexOf('btn-send-sure') >= 0, 'final publish button missing');
  assert(srcPub.indexOf('/Chapter/publishChapter') >= 0, 'publish response wait missing');
  assert(srcPub.indexOf('already-published') >= 0, 'duplicate title guard missing');
  assert(srcPub.indexOf('allChapter') >= 0, 'allChapter field not supported');
  assert(srcPub.indexOf('chaptersort') >= 0, 'chaptersort field not supported');
  assert(srcPub.indexOf('/allchapter/i') >= 0, 'case-insensitive count fallback missing');
  assert(srcPub.indexOf('n % 1000 === 0') >= 0, 'chaptersort normalization missing');
  assert(srcPub.indexOf('maxNo > 90 || !contiguous') >= 0,
    'calibration safety guard missing');
  assert(srcPub.indexOf('singleVolumeMode(cfg) ? no : relativeNo') >= 0,
    'single-volume global title numbering missing');
  const riskExact = '\u5e73\u53f0\u98ce\u63a7\uff0c\u65b0\u4eba\u6bcf\u5929\u5efa\u8bae\u53d1\u5e03\u4e0d\u8981\u8d85\u8fc710\u7ae0\uff0c7\u7ae014000\u5b57\u662f\u4e00\u4e2a\u5b89\u5168\u503c\uff0c\u968f\u6bcf\u7ae0\u5b57\u6570\u800c\u5b9a\uff0c\u4e5f\u4e0e\u7b49\u7ea7\u6743\u9650\u6709\u5173\uff01';
  assert.equal(i18n.qidian.labels.riskWarning, riskExact,
    'qidian risk warning must match exactly');
  const panelSrc = fs.readFileSync(path.join(CWD, 'panel.html'), 'utf8');
  assert(panelSrc.indexOf('lab.riskWarning') >= 0, 'panel risk warning not wired');
  const prodQcfg = JSON.parse(qcfgOriginal);
  assert.equal(prodQcfg.per_chapter_interval_ms, 60000);
  assert.equal(prodQcfg.interval_jitter_ms, 10000);
  assert.equal(JSON.parse(fs.readFileSync(path.join(CWD, 'config.json'), 'utf8')).per_chapter_interval_ms, 1500);
  console.log('PASS qidian risk warning and 60s +/- 10s config');

  assert(srcPub.indexOf('async function chapterIntervalWait') >= 0,
    'chapterIntervalWait missing');
  assert((srcPub.match(/await chapterIntervalWait\(cfg, logFile, c\.chapterNo\)/g) || []).length === 2,
    'both interval call sites must use chapterIntervalWait');
  assert(srcPub.indexOf('sleep(cfg.per_chapter_interval_ms)') < 0,
    'bare interval sleep still present');
  assert(srcPub.indexOf('Math.max(0, base + Math.round((Math.random() * 2 - 1) * jitter))') >= 0,
    'jitter formula or clamp missing');

  const jitterCfgPath = path.join(os.tmpdir(), 'qidian-jitter-config.json');
  const jitterCfg = JSON.parse(qcfgOriginal);
  writeJson(jitterCfgPath, jitterCfg);
  const jitterResults = path.join(os.tmpdir(), 'qidian-jitter-results.json');
  writeJson(jitterResults, [good(13), good(14), good(15), good(16)]);
  const jitterProg = path.join(os.tmpdir(), 'qidian-jitter-prog.json');
  const jitterLog = path.join(os.tmpdir(), 'qidian-jitter.log');
  try { fs.unlinkSync(jitterProg); } catch (e) { /* fresh */ }
  try { fs.unlinkSync(jitterLog); } catch (e) { /* fresh */ }
  execFileSync(process.execPath, [
    'qidian-publish.mjs', '--config-file', jitterCfgPath,
    '--confirm', '--from', '13', '--count', '4',
    '--progress-file', jitterProg, '--log-file', jitterLog
  ], {
    cwd: CWD, encoding: 'utf8',
    env: Object.assign({}, process.env, {
      FANQIE_TEST_QIDIAN_SUBMIT_RESULTS: jitterResults,
      FANQIE_TEST_QIDIAN_SESSION_FILE: sessFile,
      FANQIE_TEST_QIDIAN_INTERVAL_NO_SLEEP: '1',
      FANQIE_TEST_QIDIAN_NO_JITTER: '0'
    })
  });
  const intervalRows = fs.readFileSync(jitterLog, 'utf8').trim().split('\n')
    .map(function (line) { return JSON.parse(line); })
    .filter(function (e) { return e.kind === 'chapter-interval'; });
  assert(intervalRows.length >= 3, 'chapter-interval logs missing');
  for (const row of intervalRows) {
    assert.equal(row.base, 60000);
    assert.equal(row.jitter, 10000);
    assert(row.actualMs >= 50000 && row.actualMs <= 70000,
      'actualMs out of range: ' + row.actualMs);
  }
  console.log('PASS qidian jitter samples=' + intervalRows.length + ' in [50000,70000]');
  console.log('PASS no invented endpoint / no credential literal / auto volume mode');

  console.log('ALL QIDIAN PASS');
  } finally {
    fs.writeFileSync(qcfgPath, qcfgOriginal, 'utf8');
  }
})().catch(function (e) {
  console.error('FAIL', e);
  process.exit(1);
});
