/*
 * Qidian (write.qq.com) batch chapter publisher. Pure ASCII source.
 * All Chinese text is read from UTF-8 JSON config / i18n files at runtime.
 *
 * Safety valve:
 *   - default / --dry-run : offline preview, zero network calls, zero writes
 *   - --confirm           : real browser-driven submit via puppeteer-core
 *   - --simulate          : offline progress-only run for resume verification
 *
 * Qidian is volume based; chapter numbers in the UI are relative to a volume.
 * This script maps global chapter numbers to volume-relative numbers and builds
 * titles with the volume-relative chapter number using the pattern from config.
 *
 * Volume mode "manual": the script never creates volumes. It pauses with a clear
 * message if a mapped volume name is absent on the publish page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FLAG = {
  dryRun: '--dry-run',
  confirm: '--confirm',
  simulate: '--simulate',
  reset: '--reset-progress',
  stopAfter: '--stop-after',
  configFile: '--config-file',
  progressFile: '--progress-file',
  logFile: '--log-file',
  from: '--from',
  count: '--count'
};

function hasFlag(name) { return process.argv.indexOf(name) >= 0; }
function getArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}
function readJson(f) { return JSON.parse(fs.readFileSync(f, 'utf8')); }
function writeJson(f, o) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n', 'utf8');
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
function localPath(p) { return path.isAbsolute(p) ? p : path.join(__dirname, p); }
function fill(tpl, vars) {
  let out = String(tpl || '');
  for (const k of Object.keys(vars || {})) out = out.split('{' + k + '}').join(String(vars[k]));
  return out;
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function loadConfig() {
  const explicit = getArg(FLAG.configFile);
  const f = explicit || path.join(__dirname, 'qidian-config.json');
  const p = localPath(f);
  if (!fs.existsSync(p) && !explicit) {
    return readJson(path.join(__dirname, 'qidian-config.example.json'));
  }
  return readJson(p);
}
function volumeForChapter(volumes, no) {
  for (const v of volumes) if (no >= v.start && no <= v.end) return v;
  return null;
}
function suffixOf(title, re) {
  const m = String(title || '').match(re);
  return m && m[2] ? m[2] : String(title || '');
}

/* Global chapter no -> volume-relative chapter no plus formatted title. */
function buildPlan(cfg, i18n, overridesDoc, volumesDoc, report) {
  const re = new RegExp(cfg.source_title_regex || i18n.qidian.sourceTitleRegex);
  const pattern = cfg.title_pattern || i18n.qidian.titlePattern;
  const overrideByNo = Object.create(null);
  for (const o of overridesDoc.overrides || []) overrideByNo[o.chapterNo] = o;
  const volumes = (volumesDoc.volumes || []).slice().sort(function (a, b) { return a.start - b.start; });
  const chapters = (report.chapters || []).slice().sort(function (a, b) {
    return (a.chapterNo || 0) - (b.chapterNo || 0);
  }).map(function (c) {
    const no = c.chapterNo;
    const ov = overrideByNo[no];
    const src = ov ? ov.newTitle : c.title;
    const suffix = suffixOf(src, re);
    const vol = volumeForChapter(volumes, no);
    const relativeNo = vol ? (no - vol.start + 1) : no;
    /* Single-volume mode publishes into the default first volume, so the
     * five-act relative numbering is wrong; use the global chapter number. */
    const titleNo = singleVolumeMode(cfg) ? no : relativeNo;
    const finalTitle = fill(pattern, { N: titleNo, TITLE: suffix });
    return {
      chapterNo: no,
      relativeNo: relativeNo,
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
  return { chapters: chapters, volumes: volumes, appliedOverrides: chapters.filter(function (c) { return c.mapped; }).length };
}

function doneNumbers(progress) {
  const done = Array.isArray(progress.completed) ? progress.completed.slice() : [];
  const auditPending = Array.isArray(progress.auditPending) ? progress.auditPending : [];
  for (const n of auditPending) if (done.indexOf(n) < 0) done.push(n);
  return done;
}
function isBlocked(data, i18n, kind) {
  const d = data || {};
  const values = [d.code, d.status, d.error, d.action].map(function (v) {
    return v === undefined || v === null ? '' : String(v);
  });
  const keys = ((i18n.qidian || {}).anomaly || {})[kind + 'Keywords'] || [];
  return values.some(function (v) {
    return keys.some(function (k) { return v.indexOf(k) >= 0; });
  });
}
/* Volume mode: auto creates missing volumes via browser UI; manual never does. */
function effectiveVolumeMode(cfg) {
  return process.env.FANQIE_TEST_QIDIAN_VOLUME_MODE || cfg.volume_mode || 'manual';
}
/* Idempotent publish URL: never append a second hash / ccid fragment, and
 * never navigate to an unreplaced REPLACE_WITH_CBID template placeholder. */
function publishUrl(cfg) {
  let base = String((cfg && cfg.publish_page) || '');
  const usable = function (s) { return s && s.indexOf('REPLACE_WITH_CBID') < 0; };
  if (!usable(base)) {
    const cbid = String((cfg && cfg.cbid) || '');
    const m = String((cfg && cfg.book_url) || '').match(/\/CBID\/(\d{10,})/i);
    const id = (/^\d{10,}$/.test(cbid) ? cbid : (m ? m[1] : ''));
    if (id) base = 'https://write.qq.com/portal/booknovels/chaptertmp/CBID/' + id + '/#ccid=-1';
  }
  if (!base) return '';
  if (base.indexOf('#') >= 0 || base.indexOf('ccid=-1') >= 0) return base;
  return base + '#ccid=-1';
}
/* Match qidian's plain volume names against the five-act names in
 * volume-map.json: act prefixes are stripped before comparison. */
function normalizeVolumeName(s) {
  return String(s || '')
    .replace(/^\u7b2c\d+\u5e55\s*/, '')
    .replace(/^\u7b2c\d+\u5377\s*/, '')
    .trim();
}
function neededVolumeNames(chapters) {
  const out = [];
  for (const c of chapters) {
    if (c.volumeName && out.indexOf(c.volumeName) < 0) out.push(c.volumeName);
  }
  return out;
}
function volumeSelectors(cfg) {
  const s = (cfg && cfg.selectors) || {};
  return {
    entry: s.volume_entry || 'a.nehr-item[data-title="\u5206\u5377\u7ba1\u7406"], a.volume-list',
    dialog: s.volume_dialog || '.volume-dialog.nu_dialog_wrap._open, .volume-dialog.nu_dialog_wrap, .volume-dialog',
    list: s.volume_list || '.volume-dialog .volume-nav li .tab-coll-title, .volume-nav .tab-coll-title',
    create: s.volume_create || '.volume-dialog .volume-new-btn, .volume-new-btn',
    nameInput: s.volume_name_input || '.volume-dialog input[placeholder="\u8bf7\u8f93\u5165\u5206\u5377\u540d\u79f0"], .volume-name input',
    save: s.volume_save || '.volume-dialog .modal-edit-btn button.ui-button-primary, .modal-edit-btn button.ui-button-primary',
    error: s.volume_error || '.volume-dialog .ui-lightip-error, .volume-dialog .error-msg'
  };
}
async function pickSelector(page, selector) {
  if (!selector) return '';
  for (const part of String(selector).split(',')) {
    const s = part.trim();
    if (!s) continue;
    try { if (await page.$(s)) return s; } catch (e) { /* try next */ }
  }
  return '';
}
async function readVolumeNames(page, cfg, i18n) {
  const sel = volumeSelectors(cfg).list;
  const excluded = ((i18n.qidian || {}).volume || {}).nonBodyVolumeNames || [];
  const raw = await page.evaluate(function (s) {
    const out = [];
    for (const part of String(s).split(',')) {
      const t = part.trim();
      if (!t) continue;
      const nodes = document.querySelectorAll(t);
      for (const el of nodes) {
        const v = String(el.textContent || '').trim();
        if (v && out.indexOf(v) < 0) out.push(v);
      }
      if (out.length) break;
    }
    return out;
  }, sel);
  return raw.filter(function (v) { return excluded.indexOf(v) < 0; });
}

/* Reuse the scanned qidian session in the browser context. Puppeteer accepts
 * only a small cookie field set; extra fields from page.cookies() are dropped. */
function sanitizeCookie(c) {
  const out = {
    name: String(c.name || ''),
    value: String(c.value || ''),
    domain: c.domain || '.write.qq.com',
    path: c.path || '/'
  };
  if (typeof c.expires === 'number') out.expires = c.expires;
  if (typeof c.httpOnly === 'boolean') out.httpOnly = c.httpOnly;
  if (typeof c.secure === 'boolean') out.secure = c.secure;
  if (c.sameSite) out.sameSite = c.sameSite;
  return out;
}
async function injectSession(page, sessionFile, i18n) {
  const qm = ((i18n.qidian || {}).messages || {});
  if (!fs.existsSync(sessionFile)) throw new Error(qm.sessionMissing || 'session missing');
  const sess = readJson(sessionFile);
  const cookies = Array.isArray(sess.cookies) ? sess.cookies : [];
  const ls = Array.isArray(sess.localStorage) ? sess.localStorage : [];
  if (!cookies.length) throw new Error(qm.sessionMissing || 'session missing');
  await page.goto('about:blank');
  await page.setCookie.apply(page, cookies.map(sanitizeCookie));
  if (ls.length) {
    await page.evaluateOnNewDocument(function (items) {
      try {
        for (const it of items) {
          if (it && it.name) localStorage.setItem(String(it.name), String(it.value || ''));
        }
      } catch (e) { /* storage may be unavailable */ }
    }, ls);
  }
  return { cookies: cookies.length, localStorage: ls.length };
}

/* Stub page for mock verification of session injection and login diagnosis. */
function createStubPage(sc, logFile) {
  const scenario = sc || {};
  const actions = [];
  const record = function (name, detail) {
    actions.push({ action: name, detail: detail, at: new Date().toISOString() });
    if (scenario.actionsFile) {
      try { fs.writeFileSync(localPath(scenario.actionsFile), JSON.stringify(actions, null, 2), 'utf8'); }
      catch (e) { /* ignore */ }
    }
  };
  let current = 'about:blank';
  let volumeReads = 0;
  let textnumReads = 0;
  let editorProbeReads = 0;
  let reloads = 0;
  const page = {
    goto: async function (url) {
      record('goto', url);
      current = url === 'about:blank' ? 'about:blank' : (scenario.url || url);
    },
    setCookie: async function () {
      record('setCookie', Array.prototype.slice.call(arguments).length);
    },
    evaluateOnNewDocument: async function () {
      record('evaluateOnNewDocument', Array.prototype.slice.call(arguments).length);
    },
    url: function () { return current; },
    reload: async function () { reloads += 1; record('page.reload', ''); },
    on: function (event) { record('page.on', event); },
    waitForFunction: async function () {
      record('waitForFunction', 'publishVolumeList');
      if (scenario.modelReady === false) throw new Error('stub model not ready');
      return {};
    },
    waitForSelector: async function (sel) {
      record('waitForSelector', sel);
      if (String(sel).indexOf('nehr-item') >= 0 && !scenario.entryFound) {
        throw new Error('stub entry not found');
      }
      return {};
    },
    $: async function (sel) {
      record('$', sel);
      if (String(sel).indexOf('mce_0_ifr') >= 0) {
        if (scenario.iframeMissing) return null;
        return {
          contentFrame: async function () {
            return {
              click: async function (target) { record('keyboard-fallback', target); }
            };
          }
        };
      }
      if (String(sel).indexOf('ui-dialog-container button') >= 0) {
        return { click: async function () { record('creation-agreed-click', ''); } };
      }
      if (String(sel).indexOf('.publish-form-dialog .btn-send-sure') >= 0) {
        return scenario.publishDialogClosed ? null : {};
      }
      if (String(sel).indexOf('nehr-item') >= 0 || String(sel).indexOf('volume-list') >= 0) {
        return scenario.entryFound ? {} : null;
      }
      return scenario.dialogFound ? {} : null;
    },
    frames: function () { return []; },
    click: async function (sel) { record('click', sel); },
    type: async function (sel, val) { record('type', sel + '=' + val); },
    keyboard: {
      press: async function (key) { record('keyboard.press', key); }
    },
    waitForResponse: async function (predicate) {
      const volBody = scenario.volumeResponse || { returnCode: 1000000, result: { CVID: 'stub-cvid' } };
      const pubBody = scenario.publishResponse || {
        returnCode: 1000000, result: { ccid: 'stub-ccid', status: '2' }
      };
      const volResp = {
        url: function () { return 'https://write.qq.com/ccauthorweb/Volume/volumeManageSubmit'; },
        json: async function () { return volBody; },
        text: async function () { return JSON.stringify(volBody); }
      };
      const pubResp = {
        url: function () { return 'https://write.qq.com/ccauthorweb/Chapter/publishChapter'; },
        json: async function () { return pubBody; },
        text: async function () { return JSON.stringify(pubBody); }
      };
      const isPublish = typeof predicate === 'function' && predicate(pubResp);
      if (isPublish && scenario.publishResponseDelayMs) {
        await sleep(scenario.publishResponseDelayMs);
      }
      record('waitForResponse', isPublish ? 'publishChapter' : 'volumeManageSubmit');
      return isPublish ? pubResp : volResp;
    },
    evaluate: async function (fn, arg) {
      const src = String(fn || '');
      record('evaluate', String(arg && arg.raw ? arg.raw : (arg && arg.h ? arg.h : (arg || ''))));
      if (src.indexOf('hasParse') >= 0 && src.indexOf('getRng') >= 0) {
        record('editor-probe', '');
        if (Array.isArray(scenario.editorSequence)) {
          return scenario.editorSequence[Math.min(editorProbeReads++, scenario.editorSequence.length - 1)];
        }
        if (scenario.editorUnhealthyUntilReload) {
          if (reloads === 0) {
            return {
              ok: false,
              state: { editors: 1, active: { id: 'mce_0', initialized: false, hasRng: false, hasParse: false, hasSerialize: false } }
            };
          }
          return {
            ok: true, index: 0, id: 'mce_0',
            state: { editors: 1, active: { id: 'mce_0', initialized: true, hasRng: true, hasParse: true, hasSerialize: true } }
          };
        }
        if (scenario.editorUnhealthy) {
          return {
            ok: false,
            state: { editors: 1, active: { id: 'mce_0', initialized: false, hasRng: false, hasParse: false, hasSerialize: false } }
          };
        }
        return {
          ok: true, index: 0, id: 'mce_0',
          state: { editors: 1, active: { id: 'mce_0', initialized: true, hasRng: true, hasParse: true, hasSerialize: true } }
        };
      }
      if (src.indexOf('setContentError') >= 0) {
        record('tinyMCE.setContent', String(arg && arg.h ? arg.h : (arg || '')));
        if (src.indexOf("ed.fire('keyup')") >= 0) record('tinyMCE.keyup', '');
        if (src.indexOf('ExecCommand') >= 0) record('tinyMCE.ExecCommand', 'mceInsertContent');
        return scenario.syncResult || {
          writer: 'insertContent', editorId: 'mce_0', isComposing: false,
          contentLength: scenario.contentLength === undefined ? 2675 : scenario.contentLength
        };
      }
      if (src.indexOf('ed.setContent(h)') >= 0) {
        record('tinyMCE.setContent', String(arg || ''));
        if (src.indexOf("ed.fire('keyup')") >= 0) record('tinyMCE.keyup', '');
        return true;
      }
      if (src.indexOf('getContent') >= 0) {
        record('tinyMCE.getContent', '');
        return scenario.contentLength === undefined ? 2675 : scenario.contentLength;
      }
      if (src.indexOf("ed.fire('ExecCommand'") >= 0) {
        record('tinyMCE.ExecCommand', 'mceInsertContent');
        return true;
      }
      if (src.indexOf('tinyMCE') >= 0) {
        record('tinyMCE.detect', '');
        return scenario.tinyMCE !== false;
      }
      if (src.indexOf('publishVolumeList') >= 0) {
        record('volume-model', '');
        return scenario.modelVolume || scenario.volumeText || '';
      }
      if (src.indexOf('querySelector(') >= 0) {
        record('volume-indicator', String(arg || ''));
        return scenario.volumeText || '';
      }
      if (arg && typeof arg === 'object' && 'raw' in arg) {
        const txt = scenario.pageText || [];
        return txt.indexOf(arg.raw) >= 0 || (arg.norm && txt.indexOf(arg.norm) >= 0);
      }
      if (arg && typeof arg === 'object' && 'title' in arg) {
        const titles = scenario.publishedTitles || [];
        return titles.indexOf(arg.title) >= 0 ||
          (arg.source && titles.indexOf(arg.source) >= 0);
      }
      if (src.indexOf('innerText') >= 0) {
        record('body-word-count', '');
        return scenario.bodyWordCountText || '';
      }
      volumeReads += 1;
      if (volumeReads > 1 && Array.isArray(scenario.recheckVolumes)) {
        return scenario.recheckVolumes.slice();
      }
      if (Array.isArray(scenario.volumes)) return scenario.volumes.slice();
      return [];
    },
    $eval: async function (sel) {
      record('$eval', sel);
      const s = String(sel || '');
      if (s.indexOf('input') >= 0) return '';
      if (s.indexOf('.ui-dialog-container') >= 0) return scenario.creationNoticeText || '';
      if (s.indexOf('#creationConfirm') >= 0) return scenario.creationChecked === true;
      if (s.indexOf('#textnum') >= 0 || s.indexOf('ne-ftcl-txt') >= 0) {
        record('word-count-read', s);
        let v;
        if (Array.isArray(scenario.wordCountSequence)) {
          v = scenario.wordCountSequence[Math.min(textnumReads++, scenario.wordCountSequence.length - 1)];
        } else if (scenario.textnum !== undefined) {
          v = scenario.textnum;
        } else {
          v = scenario.bodyWordCountText || '';
        }
        if (typeof v === 'number') return v;
        const m = String(v || '').match(/(\d+)/);
        return m ? m[1] : '';
      }
      return scenario.statusText || '';
    },
    close: async function () { record('close', ''); }
  };
  return page;
}

/* Open the volume dialog on the publish page. Shared by initial read and the
 * post-create recheck so the same DOM path is used both times. */
async function openVolumeDialog(page, cfg, i18n, logFile) {
  const qm = ((i18n.qidian || {}).messages || {});
  const sels = volumeSelectors(cfg);
  await page.goto(publishUrl(cfg) || cfg.volume_manage_url || '',
    { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (/\/portal\/login|passport/i.test(String(page.url() || ''))) {
    throw new Error(qm.volumeSessionExpired || 'session expired');
  }
  try {
    await page.waitForSelector(sels.entry, { timeout: 15000 });
  } catch (e) {
    if (/\/portal\/login|passport/i.test(String(page.url() || ''))) {
      throw new Error(qm.volumeSessionExpired || 'session expired');
    }
    throw new Error(qm.volumeEntryFailed || 'volume entry missing');
  }
  const entrySel = await pickSelector(page, sels.entry);
  if (!entrySel) throw new Error(qm.volumeEntryFailed || 'volume entry missing');
  logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-entry', selector: entrySel });
  await page.click(entrySel);
  try {
    await page.waitForSelector(sels.dialog, { timeout: 15000 });
  } catch (e) {
    if (/\/portal\/login|passport/i.test(String(page.url() || ''))) {
      throw new Error(qm.volumeSessionExpired || 'session expired');
    }
    throw new Error(qm.volumeDialogFailed || 'volume dialog missing');
  }
  logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-dialog', selector: sels.dialog });
  return sels;
}

/* Ensure the needed volumes exist. Uses a test hook when set, otherwise drives
 * the qidian volume-manager UI. Every create is logged; failure is explicit. */
async function ensureVolumes(page, cfg, i18n, neededNames, logFile) {
  const q = i18n.qidian || {};
  const qm = q.messages || {};
  const mode = effectiveVolumeMode(cfg);
  const needed = neededNames || [];
  if (mode !== 'auto' || !needed.length) {
    return { ok: true, mode: mode, needed: needed, existing: [], created: [], skipped: true };
  }
  const hookFile = process.env.FANQIE_TEST_QIDIAN_VOLUMES || '';
  const excluded = ((q.volume || {}).nonBodyVolumeNames || []);
  let hook = null;
  let existing = [];
  if (hookFile) {
    hook = readJson(localPath(hookFile));
    if (hook.listFail) throw new Error(qm.volumeListFailed || 'volume list failed');
    existing = (Array.isArray(hook.existing) ? hook.existing.slice() : []);
  } else if (page) {
    await openVolumeDialog(page, cfg, i18n, logFile);
    existing = await readVolumeNames(page, cfg, i18n);
  } else {
    return { ok: true, mode: mode, needed: needed, existing: [], created: [], skipped: true };
  }
  existing = existing.filter(function (v) { return excluded.indexOf(v) < 0; });
  let existingNorm = existing.map(normalizeVolumeName);
  logEvent(logFile, {
    at: new Date().toISOString(), kind: 'volume-existing',
    names: existing, normalized: existingNorm,
    needed: needed, neededNormalized: needed.map(normalizeVolumeName)
  });
  const created = [];
  const blockedKeyword = ((q.volume || {}).blockedKeyword || '');
  for (const name of needed) {
    const norm = normalizeVolumeName(name);
    if (existingNorm.indexOf(norm) >= 0) {
      logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-found', name: name, normalized: norm });
      continue;
    }
    if (hook) {
      const resp = hook.volumeResponse || null;
      if (resp && resp.returnCode !== 1000000) {
        const rmsg = resp.returnMsg || 'invalid response';
        const blocked = blockedKeyword && String(rmsg).indexOf(blockedKeyword) >= 0;
        const msg = fill(blocked ? qm.volumeCreateBlocked : qm.volumeSubmitFailed, {
          v: name, r: rmsg
        });
        const err = new Error(msg);
        err.code = blocked ? 'volume-create-blocked' : 'volume-create-failed';
        logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-create-failed', name: name, message: msg, code: err.code });
        throw err;
      }
      if (hook.recheckFail || (Array.isArray(hook.createFail) && hook.createFail.indexOf(name) >= 0)) {
        const msg = fill(qm.volumeVerifyFailed || '', { v: name, r: 'hook recheck failure' });
        const err = new Error(msg);
        err.code = 'volume-create-failed';
        logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-create-failed', name: name, message: msg, code: err.code });
        throw err;
      }
      created.push(name);
      existing.push(name);
      existingNorm.push(norm);
      logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-created', name: name, normalized: norm, mock: true });
      continue;
    }
    try {
      const sels = volumeSelectors(cfg);
      const createSel = await pickSelector(page, sels.create);
      if (!createSel) throw new Error('volume create selector missing');
      logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-new-click', name: name, selector: createSel });
      await page.click(createSel);
      const inputSel = await pickSelector(page, sels.nameInput);
      if (!inputSel) throw new Error('volume name input selector missing');
      /* Qidian prefills an ordinal volume name with a trailing space; clear it. */
      try { await page.$eval(inputSel, function (el) { el.value = ''; }); } catch (e) { /* stub */ }
      if (page.keyboard && page.keyboard.press) {
        try { await page.keyboard.press('Backspace'); } catch (e) { /* stub */ }
      }
      await page.type(inputSel, name);
      logEvent(logFile, {
        at: new Date().toISOString(), kind: 'volume-name-filled',
        name: name, normalized: norm, selector: inputSel, clearedPrefill: true
      });
      const saveSel = await pickSelector(page, sels.save);
      if (!saveSel) throw new Error('volume save selector missing');
      logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-save-click', name: name, selector: saveSel });
      const respPromise = page.waitForResponse(function (r) {
        return String(r.url()).indexOf('volumeManageSubmit') >= 0;
      }, { timeout: 15000 });
      await page.click(saveSel);
      const resp = await respPromise;
      let body = null;
      try { body = await resp.json(); }
      catch (e) {
        try { body = JSON.parse(await resp.text()); }
        catch (e2) { body = {}; }
      }
      if (!body || body.returnCode !== 1000000 || !(body.result && body.result.CVID)) {
        const rmsg = (body && body.returnMsg) || 'invalid volumeManageSubmit response';
        const blocked = blockedKeyword && String(rmsg).indexOf(blockedKeyword) >= 0;
        const msg = fill(blocked ? qm.volumeCreateBlocked : qm.volumeSubmitFailed, {
          v: name, r: rmsg
        });
        const err = new Error(msg);
        err.code = blocked ? 'volume-create-blocked' : 'volume-create-failed';
        throw err;
      }
      let pageErr = '';
      try {
        pageErr = await page.$eval(sels.error, function (el) { return el.textContent || ''; });
      } catch (e) { /* no error node */ }
      if (pageErr) {
        const msg = fill(qm.volumeSubmitFailed || '', { v: name, r: pageErr });
        const err = new Error(msg);
        err.code = 'volume-create-failed';
        throw err;
      }
      /* Recheck from the server-backed list; local placeholder does not count. */
      await openVolumeDialog(page, cfg, i18n, logFile);
      const recheck = await readVolumeNames(page, cfg, i18n);
      const recheckNorm = recheck.map(normalizeVolumeName);
      if (recheckNorm.indexOf(norm) < 0) {
        const msg = fill(qm.volumeVerifyFailed || '', { v: name, r: recheck.join(',') });
        const err = new Error(msg);
        err.code = 'volume-create-failed';
        throw err;
      }
      created.push(name);
      existing.push(name);
      existingNorm.push(norm);
      logEvent(logFile, {
        at: new Date().toISOString(), kind: 'volume-created',
        name: name, normalized: norm, cvid: body.result.CVID
      });
    } catch (e) {
      const msg = (e && e.code)
        ? String(e.message || e)
        : fill(qm.volumeCreateFailed || '', { v: name, r: String((e && e.message) || e) });
      const err = new Error(msg);
      err.code = (e && e.code) || 'volume-create-failed';
      logEvent(logFile, {
        at: new Date().toISOString(), kind: 'volume-create-failed',
        name: name, message: msg, code: err.code
      });
      throw err;
    }
  }
  return { ok: true, mode: mode, needed: needed, existing: existing, created: created, skipped: false };
}

function logEvent(logFile, event) {
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.appendFileSync(logFile, JSON.stringify(event) + '\n', 'utf8');
}
/* Unified chapter interval: base +/- jitter, clamped to >=0. Production
 * defaults to 60s +/- 10s to respect qidian rate limits. */
async function chapterIntervalWait(cfg, logFile, chapterNo) {
  const base = Number(cfg.per_chapter_interval_ms) || 0;
  const jitter = process.env.FANQIE_TEST_QIDIAN_NO_JITTER === '1'
    ? 0 : Math.max(0, Number(cfg.interval_jitter_ms) || 0);
  const actualMs = Math.max(0, base + Math.round((Math.random() * 2 - 1) * jitter));
  if (base > 0 || jitter > 0) {
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapterNo,
      kind: 'chapter-interval', base: base, jitter: jitter,
      actualMs: actualMs
    });
  }
  if (process.env.FANQIE_TEST_QIDIAN_INTERVAL_NO_SLEEP !== '1' && actualMs > 0) {
    await sleep(actualMs);
  }
  return actualMs;
}

/* Test hook: synthetic submit results in order, no browser and no network. */
let fakeRows = null;
let fakeIndex = 0;
function loadFakeRows() {
  const f = process.env.FANQIE_TEST_QIDIAN_SUBMIT_RESULTS || '';
  if (!f) return null;
  const rows = readJson(localPath(f));
  return Array.isArray(rows) ? rows : null;
}
function nextFakeResult() {
  if (!fakeRows) return null;
  const row = fakeRows[Math.min(fakeIndex++, Math.max(0, fakeRows.length - 1))];
  if (!row) return null;
  if (row.throw) throw new Error(row.message || 'synthetic network error');
  return { ok: row.ok === true, status: row.status || (row.ok ? 'published' : 'error'), data: row.data || {} };
}

/* Browser-driven submit. Selectors are configurable in qidian-config.json;
 * nothing here invents an HTTP publish endpoint. */
async function setField(page, selector, value) {
  if (!selector) throw new Error('selector missing in config');
  await page.waitForSelector(selector, { timeout: 15000 });
  await page.evaluate(function (sel, val) {
    const el = document.querySelector(sel);
    if (!el) throw new Error('element missing: ' + sel);
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, val);
    } else {
      el.innerHTML = val;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector, value);
}
function successAction(text, i18n) {
  const anomaly = (i18n.qidian || {}).anomaly || {};
  const kws = anomaly.successKeywords || [];
  const s = String(text || '');
  return kws.some(function (k) { return s.indexOf(k) >= 0; }) ? 'saved' : '';
}
/* Best-effort read-only duplicate check before any publish click. */
async function alreadyPublishedByTitle(page, chapter, logFile) {
  try {
    const found = await page.evaluate(function (pair) {
      const txt = document.body ? document.body.innerText : '';
      const lines = txt.split(/\r?\n/).map(function (s) { return s.trim(); });
      /* Exact line / line-prefix match avoids false positives from navigation
       * or status text that merely contains the chapter title as a substring. */
      return lines.some(function (line) {
        return (pair.title && (line === pair.title || line.indexOf(pair.title + ' ') === 0)) ||
          (pair.source && (line === pair.source || line.indexOf(pair.source + ' ') === 0));
      });
    }, { title: chapter.finalTitle, source: chapter.sourceTitle });
    if (found) {
      logEvent(logFile, {
        at: new Date().toISOString(), chapterNo: chapter.chapterNo,
        kind: 'duplicate-title', title: chapter.finalTitle
      });
      return true;
    }
  } catch (e) {
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'duplicate-check-failed', message: String((e && e.message) || e)
    });
  }
  return false;
}
/* First-time creation notice (online chapters == 0): the site renders it
 * asynchronously when the publish button is clicked. Its agree button has CSS
 * pointer-events:none until #creationConfirm is checked, so the checkbox must
 * be ticked first and the dialog's disappearance verified afterwards. */
async function handleCreationNotice(page, logFile) {
  const noticeWord = '\u521b\u4f5c\u987b\u77e5';
  const noticeSel = '.ui-dialog-container';
  const sureSel = '.publish-form-dialog .btn-send-sure';
  const noticePresent = async function () {
    try {
      return await page.$eval(noticeSel, function (el, word) {
        return !!(el && el.textContent && String(el.textContent).indexOf(word) >= 0);
      }, noticeWord);
    } catch (e) { return false; }
  };
  let present = false;
  for (let i = 0; i < 20; i++) {
    present = await noticePresent();
    if (present) break;
    try { if (await page.$(sureSel)) return { handled: false }; }
    catch (e) { /* ignore */ }
    await sleep(200);
  }
  if (!present) return { handled: false };
  let checked = false;
  try {
    checked = await page.$eval('#creationConfirm', function (el) {
      if (!el) return false;
      if (!el.checked) el.click();
      return !!(el.checked || el.getAttribute('aria-checked') === 'true');
    });
    if (!checked) {
      try { await page.click('label[for="creationConfirm"].ui-checkbox'); }
      catch (e) { await page.click('#creationConfirm'); }
      checked = await page.$eval('#creationConfirm', function (el) {
        return !!(el && (el.checked || el.getAttribute('aria-checked') === 'true'));
      });
    }
  } catch (e) {
    logEvent(logFile, {
      at: new Date().toISOString(), kind: 'creation-check-failed',
      message: String((e && e.message) || e)
    });
  }
  logEvent(logFile, { at: new Date().toISOString(), kind: 'creation-check', checked: checked });
  /* Allow :checked ~ button to restore pointer-events before clicking agree. */
  await sleep(150);
  const agree = await page.$('.ui-dialog-container button.ui-button.ui-button-primary');
  if (!agree) throw new Error('creation notice agree button missing');
  await agree.click();
  logEvent(logFile, { at: new Date().toISOString(), kind: 'creation-agreed', checked: checked });
  /* Never continue into confirmPublish with a blocking notice on screen. */
  let cleared = false;
  for (let i = 0; i < 20; i++) {
    if (!(await noticePresent())) { cleared = true; break; }
    try { if (await page.$(sureSel)) { cleared = true; break; } }
    catch (e) { /* ignore */ }
    await sleep(200);
  }
  if (!cleared) {
    const err = new Error('creation-notice-still-open: agreement dialog did not close');
    err.code = 'creation-notice-still-open';
    throw err;
  }
  return { handled: true, checked: checked };
}
/* The real publish is the confirm dialog's btn-send-sure, not the top button.
 * The site validates title/word count asynchronously after opening the dialog;
 * until that finishes the button has .disabled and pointer-events:none, so a
 * click on mere DOM presence is silently swallowed by CSS. */
async function confirmPublish(page, chapter, logFile) {
  const sureSel = '.publish-form-dialog .btn-send-sure';
  await page.waitForSelector(sureSel, { timeout: 15000 });
  const readyFn = function (sel) {
    const b = document.querySelector(sel);
    if (!b) return false;
    const st = window.getComputedStyle(b);
    return !b.disabled &&
      !/\bdisabled\b/.test(String(b.className)) &&
      st.pointerEvents !== 'none' &&
      st.visibility !== 'hidden' && st.display !== 'none' &&
      b.getClientRects().length > 0;
  };
  try {
    await page.waitForFunction(readyFn, { timeout: 12000, polling: 150 }, sureSel);
  } catch (e) {
    let diag = null;
    try {
      diag = await page.evaluate(function (sel) {
        const b = document.querySelector(sel);
        const d = document.querySelector('.publish-form-dialog');
        const st = b ? window.getComputedStyle(b) : null;
        return {
          cls: b ? String(b.className) : null,
          disabled: b ? !!b.disabled : null,
          pe: st ? st.pointerEvents : null,
          text: d ? String(d.innerText || '').replace(/\s+/g, ' ').slice(0, 400) : null
        };
      }, sureSel);
    } catch (e2) { /* best effort */ }
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'publish-confirm-not-ready', diag: diag,
      message: String((e && e.message) || e)
    });
    const err = new Error('publish-confirm-not-ready: confirm button stayed disabled');
    err.code = 'publish-confirm-not-ready';
    throw err;
  }
  const respPromise = page.waitForResponse(function (r) {
    return String(r.url()).indexOf('/Chapter/publishChapter') >= 0;
  }, { timeout: 15000 });
  await page.click(sureSel);
  logEvent(logFile, {
    at: new Date().toISOString(), chapterNo: chapter.chapterNo,
    kind: 'publish-confirmed', selector: sureSel
  });
  let resp = null;
  const domFallback = false;
  try {
    resp = await Promise.race([respPromise, sleep(8000).then(function () { return null; })]);
  } catch (e) {
    /* handled below as no response */
  }
  if (!resp) {
    /* A slow response must never trigger a second click: on Qidian a duplicate
     * submit cannot be undone, and a still-open dialog is not proof that the
     * first click failed. Pause with an explicit error for human review. */
    let stillOpen = true;
    let ccidChanged = false;
    let dialogs = [];
    try { stillOpen = Boolean(await page.$(sureSel)); } catch (e) { /* unknown */ }
    try { ccidChanged = /#ccid=\d+/.test(String(page.url() || '')); } catch (e) { /* unknown */ }
    try {
      dialogs = await page.evaluate(function () {
        const out = [];
        document.querySelectorAll('.publish-form-dialog, .ui-dialog-container, .nu_dialog_wrap').forEach(function (el) {
          const st = window.getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') return;
          const t = String(el.innerText || '').replace(/\s+/g, ' ').trim();
          if (t) out.push(t.slice(0, 300));
        });
        return out;
      });
    } catch (e) { /* best effort */ }
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'publish-no-response', stillOpen: stillOpen, ccidChanged: ccidChanged,
      dialogs: dialogs
    });
    const err = new Error('publish-no-response: no publishChapter response after first click');
    err.code = 'publish-no-response';
    throw err;
  }
  let body = null;
  try { body = await resp.json(); }
  catch (e) {
    try { body = JSON.parse(await resp.text()); }
    catch (e2) { body = {}; }
  }
  const result = (body && body.result) || {};
  const ccid = String(result.CCID || result.ccid || '').trim();
  const status = Number(result.status);
  const ok = !!(
    Number(body && body.returnCode) === 1000000 && ccid &&
    [2, 5].indexOf(status) >= 0
  );
  if (!ok) {
    const msg = 'publishChapter rejected: returnCode=' + String(body && body.returnCode) +
      ' status=' + String(result.status) + ' ccid=' + ccid +
      ' returnMsg=' + String((body && body.returnMsg) || '');
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'publish-rejected', message: msg, data: body
    });
    const err = new Error(msg);
    err.code = 'publish-rejected';
    throw err;
  }
  let dialogClosed = false;
  let hashOk = false;
  try { dialogClosed = !(await page.$(sureSel)); } catch (e) { /* best effort */ }
  try { hashOk = String(page.url()).indexOf('#ccid=' + ccid) >= 0; }
  catch (e) { /* best effort */ }
  logEvent(logFile, {
    at: new Date().toISOString(), chapterNo: chapter.chapterNo,
    kind: 'chapter-published', CCID: ccid,
    status: status, dialogClosed: dialogClosed, hashOk: hashOk,
    domFallback: domFallback
  });
  return { CCID: ccid, status: status };
}
function qidianCookieHeader(s) {
  if (Array.isArray(s.cookies)) {
    return s.cookies.map(function (c) {
      return String(c.name) + '=' + String(c.value);
    }).join('; ');
  }
  return String(s.cookie || '');
}
async function fetchOnlineProgress(cfg, sessionFile) {
  const hook = process.env.FANQIE_TEST_QIDIAN_ONLINE || '';
  if (hook && fs.existsSync(localPath(hook))) {
    try { return readJson(localPath(hook)); } catch (e) { return null; }
  }
  const ep = cfg.chapter_list_endpoint || '';
  const sp = localPath(sessionFile);
  if (!ep || !fs.existsSync(sp)) return null;
  let s = null;
  try { s = readJson(sp); } catch (e) { return null; }
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, 15000);
  try {
    const res = await fetch(ep, {
      headers: { 'Cookie': qidianCookieHeader(s) }, signal: ctl.signal
    });
    return await res.json();
  } catch (e) { return null; }
  finally { clearTimeout(timer); }
}
function pickByRegex(obj, re) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (re.test(k) && v !== undefined && v !== null && typeof v !== 'object') return v;
  }
  return undefined;
}
function chapterNoFrom(c) {
  if (typeof c === 'number') return c;
  if (!c || typeof c !== 'object') return null;
  let raw = c.chaptersort !== undefined ? c.chaptersort
    : (c.chapterNo !== undefined ? c.chapterNo
      : (c.index !== undefined ? c.index
        : (c.no !== undefined ? c.no : pickByRegex(c, /chaptersort/i))));
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function collectChapterNos(arr, out) {
  if (!Array.isArray(arr)) return;
  for (const c of arr) {
    const n = chapterNoFrom(c);
    if (n) out.push(n);
    if (c && typeof c === 'object') {
      for (const k of Object.keys(c)) {
        if (/chapters/i.test(k) && Array.isArray(c[k])) collectChapterNos(c[k], out);
      }
    }
  }
}
function onlinePublishedNos(data) {
  const result = (data && data.result) || {};
  const info = (data && data.bookInfo) || {};
  const countRaw = result.allChapter !== undefined ? result.allChapter
    : (result.allchapter !== undefined ? result.allchapter
      : (info.allchapter !== undefined ? info.allchapter
        : (pickByRegex(result, /allchapter/i) !== undefined
          ? pickByRegex(result, /allchapter/i) : pickByRegex(info, /allchapter/i))));
  const count = Number(countRaw || 0);
  /* Count first: qidian's chaptersort is a display sort key (1000, 2000...),
   * not a natural chapter number. Continuous 1..N is the safe default. */
  if (count > 0 && Number.isFinite(count)) {
    const a = [];
    for (let i = 1; i <= count; i++) a.push(i);
    return a;
  }
  const raws = [];
  collectChapterNos(result.chapters, raws);
  collectChapterNos(result.volumes, raws);
  for (const k of Object.keys(result)) {
    if (/chapters/i.test(k) && Array.isArray(result[k])) collectChapterNos(result[k], raws);
  }
  const sorted = Array.from(new Set(raws)).sort(function (a, b) { return a - b; });
  if (!sorted.length) return [];
  let nos = sorted;
  if (sorted.every(function (n) { return n >= 1000 && n % 1000 === 0; })) {
    nos = sorted.map(function (n) { return n / 1000; });
  } else {
    nos = sorted.map(function (unused, i) { return i + 1; });
  }
  return Array.from(new Set(nos)).filter(function (n) {
    return Number.isInteger(n) && n > 0;
  }).sort(function (a, b) { return a - b; });
}
async function calibrateProgress(cfg, sessionFile, progress, progressFile, logFile, maxLocal) {
  const before = Array.isArray(progress.completed) ? progress.completed.slice() : [];
  try {
    const data = await fetchOnlineProgress(cfg, sessionFile);
    if (!data) throw new Error('online progress unavailable');
    const online = onlinePublishedNos(data);
    if (!online.length) throw new Error('online published list empty');
    const after = online.slice().sort(function (a, b) { return a - b; });
    const maxNo = after.length ? after[after.length - 1] : 0;
    const contiguous = after.every(function (n, i) { return n === i + 1; });
    /* Bound calibration by the local chapter plan instead of a hard-coded 90,
     * so books with more than 90 chapters can still recover progress. */
    if (maxNo > maxLocal || !contiguous) {
      throw new Error('invalid calibrated chapter numbers: ' + after.join(','));
    }
    const failedBefore = Array.isArray(progress.failed) ? progress.failed.slice() : [];
    const pausedBefore = progress.paused || null;
    progress.completed = after;
    progress.failed = failedBefore.filter(function (f) {
      const n = Number(f && f.chapterNo);
      return !(Number.isInteger(n) && n > 0 && n <= maxNo);
    });
    if (pausedBefore && Number(pausedBefore.chapterNo) <= maxNo) progress.paused = null;
    progress.lastChapterNo = maxNo;
    progress.calibration = { source: 'calibrated', at: new Date().toISOString(), count: after.length };
    logEvent(logFile, {
      at: new Date().toISOString(), kind: 'progress-calibrated',
      before: before, after: after, lastChapterNo: progress.lastChapterNo,
      failedBefore: failedBefore, failedAfter: progress.failed,
      pausedBefore: pausedBefore, pausedAfter: progress.paused
    });
    writeJson(progressFile, progress);
  } catch (e) {
    logEvent(logFile, {
      at: new Date().toISOString(), kind: 'progress-calibration-warning',
      message: String((e && e.message) || e), before: before
    });
  }
}
/* Single-volume mode publishes into the default first volume and deliberately
 * skips all volume matching / creation logic. */
function singleVolumeMode(cfg) {
  const v = process.env.FANQIE_TEST_QIDIAN_SINGLE_VOLUME;
  if (v === '0' || v === 'false') return false;
  if (v === '1' || v === 'true') return true;
  return cfg.single_volume_mode !== false;
}
function escapeHtml(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function textToHtml(text) {
  return String(text || '').split(/\r?\n/)
    .map(function (line) { return '<p>' + escapeHtml(line) + '</p>'; }).join('');
}
/* Read qidian's visible word counter. Returns null when the element is absent
 * so callers can degrade gracefully instead of inventing a count. */
async function readBodyWordCount(page) {
  const reads = [
    function () {
      return page.$eval('#textnum', function (el) {
        return parseInt(String(el.textContent || '').trim(), 10);
      });
    },
    function () {
      return page.$eval('.ne-ftcl-txt .num, .ne-ftcl-txt', function (el) {
        return parseInt(String(el.textContent || '').trim(), 10);
      });
    }
  ];
  for (const read of reads) {
    try {
      const n = await read();
      if (Number.isInteger(n) && !Number.isNaN(n)) return n;
    } catch (e) { /* selector absent, try next */ }
  }
  try {
    const text = await page.evaluate(function () {
      return document.body ? document.body.innerText : '';
    });
    const s = String(text || '');
    let m = s.match(/\u672c\u7ae0\u5b57\u6570\uff1a\s*(\d+)/);
    if (!m) m = s.match(/\u5b57\u6570\uff1a\s*(\d+)/);
    if (m) return parseInt(m[1], 10);
  } catch (e) { /* counter unavailable */ }
  return null;
}
async function getTinyContentLength(page) {
  try {
    return await page.evaluate(function () {
      const ed = window.tinyMCE && window.tinyMCE.activeEditor;
      return ed && ed.getContent ? String(ed.getContent()).length : 0;
    });
  } catch (e) { return 0; }
}
/* Focus the TinyMCE iframe body and send a real ArrowRight keyup. This does
 * not change content but triggers qidian's keyup-bound changeContent(). */
async function realKeyboardNudge(page) {
  const result = { attempted: false, ok: false, error: '' };
  try {
    result.attempted = true;
    let frame = null;
    try {
      const handle = await page.$('iframe#mce_0_ifr');
      if (handle && typeof handle.contentFrame === 'function') {
        frame = await handle.contentFrame();
      }
    } catch (e) { /* try frame list below */ }
    if (!frame && typeof page.frames === 'function') {
      for (const f of page.frames()) {
        try {
          if (String(f.url()).indexOf('mce_0_ifr') >= 0) { frame = f; break; }
        } catch (e) { /* skip */ }
      }
    }
    if (!frame) { result.error = 'iframe frame not found'; return result; }
    try { await frame.click('body#tinymce'); }
    catch (e) { result.error = 'frame click: ' + String((e && e.message) || e); return result; }
    await page.keyboard.press('ArrowRight');
    result.ok = true;
  } catch (e) {
    result.error = String((e && e.message) || e);
  }
  return result;
}
/* Probe for a truly usable TinyMCE instance. activeEditor can exist while
 * initialized=false, whose internal parsers throw "undefined.parse". */
async function probeHealthyEditor(page) {
  return page.evaluate(function () {
    const t = window.tinyMCE;
    const out = { editors: 0, active: null, candidates: [] };
    if (!t || !Array.isArray(t.editors)) return { ok: false, state: out };
    const isHealthy = function (e) {
      return !!(e && e.initialized === true && e.selection &&
        typeof e.selection.getRng === 'function' && e.parser &&
        typeof e.parser.parse === 'function' && e.serializer &&
        typeof e.serializer.serialize === 'function');
    };
    const describe = function (e) {
      return {
        id: (e && e.id) || '',
        initialized: !!(e && e.initialized === true),
        hasRng: !!(e && e.selection && typeof e.selection.getRng === 'function'),
        hasParse: !!(e && e.parser && typeof e.parser.parse === 'function'),
        hasSerialize: !!(e && e.serializer && typeof e.serializer.serialize === 'function')
      };
    };
    const active = t.activeEditor || null;
    out.active = describe(active);
    if (isHealthy(active)) {
      const idx = t.editors.indexOf(active);
      return { ok: true, index: idx >= 0 ? idx : 0, id: active.id || '', state: out };
    }
    for (let i = 0; i < t.editors.length; i++) {
      const e = t.editors[i];
      out.candidates.push(describe(e));
      if (isHealthy(e)) return { ok: true, index: i, id: e.id || '', state: out };
    }
    return { ok: false, state: out };
  });
}
async function waitForHealthyEditor(page, cfg) {
  const timeoutMs = parseInt(process.env.FANQIE_TEST_QIDIAN_EDITOR_TIMEOUT_MS || '15000', 10);
  const intervalMs = parseInt(process.env.FANQIE_TEST_QIDIAN_EDITOR_INTERVAL_MS || '100', 10);
  let last = null;
  let deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      last = await probeHealthyEditor(page);
      if (last && last.ok) return { index: last.index, id: last.id };
    } catch (e) { last = { ok: false, error: String((e && e.message) || e) }; }
    await sleep(intervalMs);
  }
  /* One reload fallback, then a second wait before giving up. */
  try {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (e) {
    await page.goto(publishUrl(cfg), { waitUntil: 'domcontentloaded', timeout: 30000 });
  }
  deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      last = await probeHealthyEditor(page);
      if (last && last.ok) return { index: last.index, id: last.id };
    } catch (e) { last = { ok: false, error: String((e && e.message) || e) }; }
    await sleep(intervalMs);
  }
  const err = new Error('editor-not-ready: ' + JSON.stringify(last || {}));
  err.code = 'editor-not-ready';
  err.state = last;
  throw err;
}
async function setBody(page, cfg, content) {
  const hasTiny = await page.evaluate(function () {
    return !!(window.tinyMCE && window.tinyMCE.activeEditor);
  });
  if (hasTiny) {
    const editor = await waitForHealthyEditor(page, cfg);
    const html = textToHtml(content);
    /* Every browser-side call stays inside the page. Use insertContent first
     * because qidian binds changeContent to ExecCommand, not keyup fields. */
    const sync = await page.evaluate(function (payload) {
      const h = payload.h;
      const ref = payload.editor;
      const out = { contentLength: 0 };
      const t = window.tinyMCE;
      let ed = null;
      if (ref && typeof ref.index === 'number' && ref.index >= 0 && t && t.editors[ref.index]) {
        ed = t.editors[ref.index];
      }
      if (!ed && ref && ref.id && t && Array.isArray(t.editors)) {
        ed = t.editors.find(function (e) { return e && e.id === ref.id; }) || null;
      }
      if (!ed && ref && ref.id && t && typeof t.get === 'function') {
        try { ed = t.get(ref.id) || null; } catch (e) { ed = null; }
      }
      if (!ed) { out.error = 'healthy editor missing'; return out; }
      try { out.editorId = ed.id || ''; } catch (e) { /* optional */ }
      try {
        if (typeof ed.insertContent === 'function') {
          ed.insertContent(h);
          out.writer = 'insertContent';
        } else if (typeof ed.execCommand === 'function') {
          ed.execCommand('mceInsertContent', false, h);
          out.writer = 'execCommand';
        } else {
          throw new Error('no insertContent/execCommand');
        }
      } catch (e) {
        out.insertError = String(e);
        try { ed.setContent(h); out.writer = 'setContent-keyup'; }
        catch (e2) { out.setContentError = String(e2); }
        try { ed.fire('keyup'); } catch (e3) { out.keyupError = String(e3); }
      }
      try { out.isComposing = !!ed.isComposing; }
      catch (e) { out.isComposing = null; }
      try {
        out.contentLength = ed.getContent ? String(ed.getContent()).length : 0;
      } catch (e) { out.getContentError = String(e); }
      return out;
    }, { h: html, editor: editor });
    const syncErrors = [];
    for (const k of ['error', 'insertError', 'setContentError', 'keyupError',
      'execCommandError', 'getContentError']) {
      if (sync[k]) syncErrors.push(k + '=' + sync[k]);
    }
    const keyboard = await realKeyboardNudge(page);
    const diag = {
      writer: sync.writer || 'unknown',
      editorId: sync.editorId || editor.id || '',
      isComposing: sync.isComposing,
      keyboardFallback: keyboard,
      pageUrl: String(page.url() || '')
    };
    if (syncErrors.length && Number(sync.contentLength) === 0) {
      return {
        writer: diag.writer, wordCount: null, contentLength: 0,
        syncErrors: syncErrors, syncFailed: true, diag: diag
      };
    }
    const timeoutMs = parseInt(process.env.FANQIE_TEST_QIDIAN_WORD_TIMEOUT_MS || '5000', 10);
    const intervalMs = parseInt(process.env.FANQIE_TEST_QIDIAN_WORD_INTERVAL_MS || '250', 10);
    let wordCount = await readBodyWordCount(page);
    const deadline = Date.now() + timeoutMs;
    while (wordCount === 0 || wordCount === null) {
      if (Date.now() >= deadline) break;
      await sleep(intervalMs);
      wordCount = await readBodyWordCount(page);
    }
    if (wordCount === 0) {
      /* One more sync attempt via the other event qidian binds. */
      await page.evaluate(function (ref) {
        const t = window.tinyMCE;
        let ed = null;
        if (ref && typeof ref.index === 'number' && ref.index >= 0 && t && t.editors[ref.index]) {
          ed = t.editors[ref.index];
        }
        if (!ed && ref && ref.id && t && Array.isArray(t.editors)) {
          ed = t.editors.find(function (e) { return e && e.id === ref.id; }) || null;
        }
        if (!ed && ref && ref.id && t && typeof t.get === 'function') {
          try { ed = t.get(ref.id) || null; } catch (e) { ed = null; }
        }
        if (ed && ed.fire) ed.fire('ExecCommand', { command: 'mceInsertContent' });
      }, editor);
      await sleep(1000);
      wordCount = await readBodyWordCount(page);
    }
    return {
      writer: diag.writer, wordCount: wordCount,
      contentLength: Number(sync.contentLength) || 0,
      syncErrors: syncErrors, diag: diag
    };
  }
  await setField(page, (cfg.selectors || {}).body, content);
  return { writer: 'fallback', wordCount: null };
}
/* document.readyState can be complete before React renders the volume model.
 * Wait for the structured model first, then fall back to the DOM indicator. */
async function waitForPublishModel(page, cfg, i18n) {
  const qm = ((i18n.qidian || {}).messages || {});
  try {
    await page.waitForFunction(function () {
      return !!(window._model && Array.isArray(window._model.publishVolumeList) &&
        window._model.publishVolumeList.length > 0);
    }, { timeout: 15000 });
    return 'model';
  } catch (e) {
    const sel = (cfg.selectors || {}).volume_indicator || 'a.volume-list';
    try {
      await page.waitForSelector(sel, { timeout: 15000 });
      return 'selector';
    } catch (e2) {
      const err = new Error(fill(qm.pageNotReady || 'page not ready', { r: String((e2 && e2.message) || e2) }));
      err.code = 'page-not-ready';
      throw err;
    }
  }
}

async function defaultVolumeOk(page, cfg, i18n) {
  const qm = ((i18n.qidian || {}).messages || {});
  const expected = String(cfg.expected_volume_name || '');
  if (!expected) return { ok: true, text: '', ready: true };
  const sel = (cfg.selectors || {}).volume_indicator || 'a.volume-list';
  let text = '';
  try {
    text = await page.evaluate(function (s) {
      const m = window._model;
      let name = '';
      if (m && Array.isArray(m.publishVolumeList) && m.publishVolumeList.length) {
        const first = m.publishVolumeList[0] || {};
        name = first.showtitle || first.volumename || '';
      }
      if (!name) {
        const el = document.querySelector(s);
        name = el ? String(el.textContent || '') : '';
      }
      return String(name || '');
    }, sel);
  } catch (e) { text = ''; }
  if (!text || !text.trim()) {
    return {
      ok: false, notReady: true, text: '',
      message: fill(qm.pageNotReady || '', { r: 'empty volume text' })
    };
  }
  const normText = normalizeVolumeName(text);
  const normExpected = normalizeVolumeName(expected);
  if (normText === normExpected || normText.indexOf(normExpected) >= 0) {
    return { ok: true, text: text, ready: true };
  }
  return {
    ok: false, mismatch: true, text: text,
    message: fill(qm.volumeMismatch || '', { v: expected, c: text })
  };
}
async function submitQidianChapter(page, cfg, i18n, chapter, logFile) {
  const content = fs.readFileSync(chapter.extractedFile, 'utf8');
  if (!content || !content.trim()) {
    throw new Error(fill(((i18n.qidian || {}).messages || {}).emptyBody, {
      n: chapter.chapterNo, f: chapter.extractedFile
    }));
  }
  const sel = cfg.selectors || {};
  const url = publishUrl(cfg);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const volumeMode = effectiveVolumeMode(cfg);
  const single = singleVolumeMode(cfg);
  if (single) {
    /* Single-volume mode always publishes into the volume already selected by
     * the editor (the default volume). Never wait for or match a.volume-list /
     * _model.publishVolumeList: the current Qidian editor does not always render
     * a volume indicator, so that check used to abort valid publish pages with
     * page-not-ready. The title/body selectors below are the real readiness
     * signal, and setField() already waits for them. */
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'default-volume-direct', volumeMatched: false
    });
  } else if (chapter.volumeName) {
    const norm = normalizeVolumeName(chapter.volumeName);
    const findOnPage = function (pair) {
      const txt = document.body ? document.body.innerText : '';
      return txt.indexOf(pair.raw) >= 0 || (pair.norm && txt.indexOf(pair.norm) >= 0);
    };
    let found = await page.evaluate(findOnPage, { raw: chapter.volumeName, norm: norm });
    if (!found && volumeMode === 'auto') {
      try {
        await ensureVolumes(page, cfg, i18n, [chapter.volumeName], logFile);
        found = await page.evaluate(findOnPage, { raw: chapter.volumeName, norm: norm });
      } catch (e) {
        const code = (e && e.code) || 'volume_create_failed';
        return {
          ok: false, status: code === 'volume-create-blocked' ? 'volume-create-blocked' : 'volume_missing',
          data: { code: code, message: String((e && e.message) || e) }
        };
      }
    }
    if (!found) {
      const qm = ((i18n.qidian || {}).messages || {});
      const auto = volumeMode === 'auto';
      return {
        ok: false, status: auto ? 'volume_missing' : 'manual_volume',
        data: {
          code: auto ? 'volume_missing' : 'manual_volume_missing',
          message: fill(auto ? qm.volumeMissingHit : qm.manualVolumeHit, {
            n: chapter.chapterNo, v: chapter.volumeName
          })
        }
      };
    }
  }
  await setField(page, sel.title, chapter.finalTitle);
  let bodyInfo = null;
  try {
    bodyInfo = await setBody(page, cfg, content);
  } catch (e) {
    if (e && e.code === 'editor-not-ready') {
      const qm = ((i18n.qidian || {}).messages || {});
      const msg = fill(qm.editorNotReady || '', {
        n: chapter.chapterNo, r: JSON.stringify(e.state || {})
      });
      logEvent(logFile, {
        at: new Date().toISOString(), chapterNo: chapter.chapterNo,
        kind: 'editor-not-ready', message: msg, state: e.state || null,
        stack: String((e && e.stack) || '')
      });
      return {
        ok: false, status: 'editor-not-ready',
        data: { code: 'editor-not-ready', message: msg, state: e.state || null }
      };
    }
    throw e;
  }
  logEvent(logFile, {
    at: new Date().toISOString(), chapterNo: chapter.chapterNo,
    kind: 'body-filled', writer: bodyInfo.writer,
    wordCount: bodyInfo.wordCount, contentLength: bodyInfo.contentLength,
    singleVolume: single, diag: bodyInfo.diag || null
  });
  if (bodyInfo.syncErrors && bodyInfo.syncErrors.length) {
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'body-sync-warning', errors: bodyInfo.syncErrors,
      contentLength: bodyInfo.contentLength
    });
  }
  if (bodyInfo.syncFailed) {
    const qm = ((i18n.qidian || {}).messages || {});
    const msg = fill(qm.bodySyncFailed || '', {
      n: chapter.chapterNo, r: (bodyInfo.syncErrors || []).join('; ')
    });
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'body-sync-failed', message: msg,
      diag: bodyInfo.diag || null, errors: bodyInfo.syncErrors || []
    });
    return {
      ok: false, status: 'body-sync-failed',
      data: { code: 'body_sync_failed', message: msg }
    };
  }
  if (bodyInfo.wordCount === 0) {
    const qm = ((i18n.qidian || {}).messages || {});
    const msg = fill(qm.bodyNotCounted || '', {
      n: chapter.chapterNo,
      l: bodyInfo.contentLength,
      w: bodyInfo.wordCount
    });
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'body-not-counted', message: msg,
      writer: bodyInfo.writer, wordCount: bodyInfo.wordCount,
      contentLength: bodyInfo.contentLength, diag: bodyInfo.diag || null
    });
    return {
      ok: false, status: 'body-not-counted',
      data: { code: 'body_not_counted', message: msg }
    };
  }
  if (bodyInfo.wordCount === null) {
    logEvent(logFile, {
      at: new Date().toISOString(), chapterNo: chapter.chapterNo,
      kind: 'body-count-unavailable',
      message: ((i18n.qidian || {}).messages || {}).bodyCountUnavailable || ''
    });
  }
  const qm = ((i18n.qidian || {}).messages || {});
  if (await alreadyPublishedByTitle(page, chapter, logFile)) {
    return {
      ok: false, status: 'already-published',
      data: {
        code: 'already_published',
        message: fill(qm.duplicateTitle || '', {
          n: chapter.chapterNo, t: chapter.finalTitle
        })
      }
    };
  }
  const clickSel = single ? sel.publish : (sel.save || sel.publish);
  if (!clickSel) throw new Error('no save/publish selector in config');
  logEvent(logFile, {
    at: new Date().toISOString(), chapterNo: chapter.chapterNo,
    kind: 'publish-click', selector: clickSel, singleVolume: single
  });
  await page.click(clickSel);
  await handleCreationNotice(page, logFile);
  const published = await confirmPublish(page, chapter, logFile);
  const msg = published.status === 5
    ? (qm.scheduledSuccess || 'scheduled') : (qm.publishSuccess || 'published');
  return {
    ok: true,
    status: 'submitted',
    data: {
      code: '', action: 'published', message: msg,
      CCID: published.CCID, publishStatus: published.status,
      singleVolume: single, bodyWriter: bodyInfo.writer,
      wordCount: bodyInfo.wordCount, diag: bodyInfo.diag || null
    }
  };
}

function dryRunReport(cfg, i18n, plan, progress, state, fromNo, countLimit) {
  const q = i18n.qidian || {};
  const done = doneNumbers(progress);
  let scoped = plan.chapters;
  if (fromNo > 0) scoped = scoped.filter(function (c) { return c.chapterNo >= fromNo; });
  if (countLimit > 0) scoped = scoped.slice(0, countLimit);
  const pending = scoped.filter(function (c) { return done.indexOf(c.chapterNo) < 0; });
  const totalWords = scoped.reduce(function (s, c) { return s + c.words; }, 0);
  return {
    generatedAt: new Date().toISOString(),
    platform: 'qidian',
    mode: state.mode,
    confirm: false,
    cbid: cfg.cbid || '',
    volumeMode: effectiveVolumeMode(cfg),
    from: scoped.length ? scoped[0].chapterNo : null,
    to: scoped.length ? scoped[scoped.length - 1].chapterNo : null,
    requested: countLimit > 0 ? countLimit : null,
    volumePlan: {
      mode: effectiveVolumeMode(cfg),
      needed: neededVolumeNames(pending),
      existing: [],
      willCreate: effectiveVolumeMode(cfg) === 'auto' ? neededVolumeNames(pending) : [],
      dryRun: true,
      note: ((i18n.qidian || {}).messages || {}).volumeDryRunNote || ''
    },
    networkCalls: 0,
    submitted: false,
    simulated: false,
    progressFile: state.progressFile,
    logFile: state.logFile,
      summary: {
        totalChapters: plan.chapters.length,
        pendingChapters: pending.length,
        completedChapters: progress.completed.length,
        totalWords: totalWords,
        appliedOverrides: plan.appliedOverrides
      },
      volumes: plan.volumes.map(function (v) {
        return {
          act: v.act, volumeName: v.volumeName, start: v.start, end: v.end,
          chapterCount: scoped.filter(function (c) { return c.volumeAct === v.act; }).length
        };
      }),
      submitPlan: scoped.map(function (c) {
        return {
          chapterNo: c.chapterNo,
          relativeNo: c.relativeNo,
          filename: c.filename,
          originalTitle: c.sourceTitle,
          finalTitle: c.finalTitle,
          mapped: c.mapped,
          volume: c.volumeName,
          words: c.words,
          status: done.indexOf(c.chapterNo) >= 0 ? 'completed' : 'pending'
        };
      }),
      messages: [
        ((q.messages || {}).dryRunHeader || ''),
        ((q.messages || {}).networkNone || ''),
        fill((q.messages || {}).summary || '', {
          n: plan.chapters.length, p: pending.length, c: progress.completed.length, w: totalWords
        }),
      effectiveVolumeMode(cfg) === 'auto'
        ? ((q.messages || {}).volumeDryRunNote || '')
        : ((q.messages || {}).manualVolumeRequired || '')
    ]
  };
}

(async function main() {
  const cfg = loadConfig();
  const i18n = readJson(localPath(cfg.i18n_file || './i18n.zh.json'));
  const qmsg = ((i18n.qidian || {}).messages || {});

  const confirmFlag = hasFlag(FLAG.confirm);
  const simulate = hasFlag(FLAG.simulate);
  const dryRun = hasFlag(FLAG.dryRun) || (!confirmFlag && !simulate);
  const mode = dryRun ? 'dry-run' : (confirmFlag ? 'confirm' : 'simulate');
  const confirm = !dryRun && confirmFlag;

  const progressFile = localPath(getArg(FLAG.progressFile) || cfg.progress_file || './qidian-progress.json');
  const logFile = localPath(getArg(FLAG.logFile) || cfg.publish_log_file || './qidian-publish.log');
  const sessionFile = localPath(process.env.FANQIE_TEST_QIDIAN_SESSION_FILE
    || cfg.session_file || './qidian-session.json');
  const state = { mode: mode, progressFile: progressFile, logFile: logFile };

  ensureReport(cfg);
  const report = readJson(localPath(cfg.report_file));
  const overridesDoc = readJson(localPath(cfg.title_overrides_file));
  const volumesDoc = readJson(localPath(cfg.volume_map_file));
  const plan = buildPlan(cfg, i18n, overridesDoc, volumesDoc, report);

  const fromNo = parseInt(getArg(FLAG.from) || '0', 10) || 0;
  const countLimit = parseInt(getArg(FLAG.count) || '0', 10) || 0;
  if (dryRun) {
    const progress = fs.existsSync(progressFile)
      ? readJson(progressFile) : { completed: [], auditPending: [] };
    const doc = dryRunReport(cfg, i18n, plan, progress, state, fromNo, countLimit);
    process.stdout.write(JSON.stringify(doc, null, 2) + '\n');
    return;
  }

  if (!fs.existsSync(progressFile) || hasFlag(FLAG.reset)) {
    writeJson(progressFile, {
      version: 1,
      platform: 'qidian',
      cbid: cfg.cbid || '',
      startedAt: null,
      updatedAt: null,
      completed: [],
      auditPending: [],
      failed: [],
      paused: null,
      lastChapterNo: 0
    });
  }
  let progress = readJson(progressFile);

  if (confirm && !fs.existsSync(sessionFile)) {
    process.stdout.write(JSON.stringify({
      platform: 'qidian', mode: mode, confirm: true, cbid: cfg.cbid || '',
      networkCalls: 0, submitted: false, fatal: 'sessionMissing',
      message: qmsg.sessionMissing || ''
    }, null, 2) + '\n');
    return;
  }

  if (confirm) {
    const maxLocal = plan.chapters.reduce(function (m, c) {
      return Math.max(m, Number(c.chapterNo) || 0);
    }, 0);
    await calibrateProgress(cfg, sessionFile, progress, progressFile, logFile, maxLocal);
  }
  fakeRows = confirm ? loadFakeRows() : null;
  const stopAfter = parseInt(getArg(FLAG.stopAfter) || '0', 10) || 0;
  const done = doneNumbers(progress);
  let pending = plan.chapters.filter(function (c) { return done.indexOf(c.chapterNo) < 0; });
  if (fromNo > 0) pending = pending.filter(function (c) { return c.chapterNo >= fromNo; });
  if (countLimit > 0) pending = pending.slice(0, countLimit);
  const results = [];
  let paused = null;
  let networkCalls = 0;
  progress.startedAt = progress.startedAt || new Date().toISOString();

  let browser = null;
  let page = null;
  const pageHook = process.env.FANQIE_TEST_QIDIAN_PAGE || '';
  if (confirm && pageHook) {
    page = createStubPage(readJson(localPath(pageHook)), logFile);
  } else if (confirm && !fakeRows) {
    const puppeteer = (await import('puppeteer-core')).default;
    const chromeCandidates = [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
    ];
    let chrome = process.env.FANQIE_CHROME_PATH || cfg.chrome_path || cfg.chromePath || '';
    if (!chrome) {
      for (const candidate of chromeCandidates) {
        if (fs.existsSync(candidate)) { chrome = candidate; break; }
      }
    }
    browser = await puppeteer.launch({
      executablePath: chrome || undefined,
      headless: cfg.headless === true,
      args: ['--no-sandbox']
    });
    page = await browser.newPage();
  }
  if (confirm && page && typeof page.on === 'function') {
    try {
      page.on('pageerror', function (err) {
        logEvent(logFile, {
          at: new Date().toISOString(), kind: 'page-error',
          message: String((err && err.message) || err),
          stack: String((err && err.stack) || '')
        });
      });
    } catch (e) { /* best effort */ }
  }
  if (confirm && page) {
    try {
      const inj = await injectSession(page, sessionFile, i18n);
      logEvent(logFile, { at: new Date().toISOString(), kind: 'session-injected',
        cookies: inj.cookies, localStorage: inj.localStorage });
    } catch (e) {
      const msg = String((e && e.message) || e);
      logEvent(logFile, { at: new Date().toISOString(), kind: 'session-inject-failed', message: msg });
      paused = { chapterNo: pending.length ? pending[0].chapterNo : 0, reason: 'session-expired', message: msg };
      progress.paused = paused;
      progress.updatedAt = new Date().toISOString();
      writeJson(progressFile, progress);
      process.stdout.write(JSON.stringify({
        platform: 'qidian', mode: mode, confirm: true, cbid: cfg.cbid || '',
        networkCalls: 0, submitted: false, paused: paused, results: []
      }, null, 2) + '\n');
      if (browser) await browser.close().catch(function () {});
      return;
    }
  }

  /* Auto mode: create all volumes needed by this batch before publishing. */
  let volumeReport = null;
  if (confirm && !singleVolumeMode(cfg) && effectiveVolumeMode(cfg) === 'auto' && pending.length) {
    try {
      volumeReport = await ensureVolumes(page, cfg, i18n,
        neededVolumeNames(pending), logFile);
    } catch (e) {
      const msg = String((e && e.message) || e);
      logEvent(logFile, { at: new Date().toISOString(), kind: 'volume-create-failed', message: msg });
      const expired = qmsg.volumeSessionExpired && msg.indexOf(qmsg.volumeSessionExpired) >= 0;
      const reason = (e && e.code === 'volume-create-blocked')
        ? 'volume-create-blocked'
        : (expired ? 'session-expired' : 'volume-create-failed');
      paused = {
        chapterNo: pending[0].chapterNo,
        reason: reason,
        message: msg
      };
      progress.paused = paused;
      progress.updatedAt = new Date().toISOString();
      writeJson(progressFile, progress);
      results.push({
        chapterNo: pending[0].chapterNo,
        status: paused.reason,
        message: msg
      });
      pending = [];
      volumeReport = { ok: false, message: msg };
    }
  }

  try {
    for (const c of pending) {
      if (stopAfter > 0 && results.length >= stopAfter) {
        paused = { chapterNo: c.chapterNo, reason: 'stop-after', message: qmsg.pausedByStop || '' };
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
        let r = null;
        if (fakeRows) {
          r = nextFakeResult();
        } else {
          r = await submitQidianChapter(page, cfg, i18n, c, logFile);
          networkCalls += 1;
        }
        if (r && r.status === 'already-published') {
          results.push({
            chapterNo: c.chapterNo, status: 'already-published',
            message: (r.data && r.data.message) || ''
          });
          /* Duplicate titles are only skipped; online calibration owns the
           * completed ledger, so never push here. */
          continue;
        }
        const action = r && r.data && r.data.action;
        const published = Boolean(r && r.ok && (
          (i18n.qidian || {}).anomaly?.successActions?.includes(action)
        ));

        /* Success first: audit notices are informational and never pause. */
        if (published) {
          results.push({ chapterNo: c.chapterNo, status: 'submitted', relativeNo: c.relativeNo });
          progress.completed.push(c.chapterNo);
          progress.lastChapterNo = c.chapterNo;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          await chapterIntervalWait(cfg, logFile, c.chapterNo);
          continue;
        }
        if (isBlocked(r && r.data, i18n, 'quota')) {
          const msg = fill(qmsg.quotaHit || '', { n: c.chapterNo });
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'quota', message: msg, data: r.data });
          paused = { chapterNo: c.chapterNo, reason: 'quota', message: msg };
          progress.failed.push({ chapterNo: c.chapterNo, kind: 'quota', at: new Date().toISOString() });
          progress.paused = paused;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: 'quota', message: msg });
          break;
        }
        if (isBlocked(r && r.data, i18n, 'audit')) {
          const msg = fill(qmsg.auditHit || '', { n: c.chapterNo });
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'audit', message: msg, data: r.data });
          if (!Array.isArray(progress.auditPending)) progress.auditPending = [];
          if (progress.auditPending.indexOf(c.chapterNo) < 0) progress.auditPending.push(c.chapterNo);
          progress.lastChapterNo = c.chapterNo;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: 'audit', message: msg });
          continue;
        }
        if (r && (r.status === 'manual_volume' || r.status === 'volume_missing' ||
          r.status === 'volume-mismatch' || r.status === 'page-not-ready' ||
          r.status === 'body-not-counted' || r.status === 'body-sync-failed' ||
          r.status === 'editor-not-ready' ||
          r.status === 'volume-create-blocked')) {
          const msg = (r.data && r.data.message) || qmsg.manualVolumeHit || '';
          const reason = r.status;
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: reason, message: msg });
          paused = { chapterNo: c.chapterNo, reason: reason, message: msg };
          progress.paused = paused;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: reason, message: msg });
          break;
        }
        if (!r || !r.ok) {
          const msg = fill(qmsg.submitResult || '', {
            n: c.chapterNo, r: JSON.stringify(r && r.data ? r.data : r)
          });
          logEvent(logFile, { at: new Date().toISOString(), chapterNo: c.chapterNo, kind: 'http', message: msg, data: r && r.data });
          paused = { chapterNo: c.chapterNo, reason: 'http', message: msg };
          progress.failed.push({ chapterNo: c.chapterNo, kind: 'http', at: new Date().toISOString() });
          progress.paused = paused;
          progress.updatedAt = new Date().toISOString();
          writeJson(progressFile, progress);
          results.push({ chapterNo: c.chapterNo, status: 'http', message: msg });
          break;
        }
        results.push({ chapterNo: c.chapterNo, status: 'submitted', relativeNo: c.relativeNo });
        progress.completed.push(c.chapterNo);
        progress.lastChapterNo = c.chapterNo;
        progress.updatedAt = new Date().toISOString();
        writeJson(progressFile, progress);
      } catch (e) {
        const msg = fill(qmsg.submitResult || '', { n: c.chapterNo, r: String(e) });
        logEvent(logFile, {
          at: new Date().toISOString(), chapterNo: c.chapterNo,
          kind: 'network', message: msg, stack: String((e && e.stack) || '')
        });
        paused = {
          chapterNo: c.chapterNo, reason: 'network', message: msg,
          stack: String((e && e.stack) || '')
        };
        progress.paused = paused;
        progress.updatedAt = new Date().toISOString();
        writeJson(progressFile, progress);
        results.push({ chapterNo: c.chapterNo, status: 'network', message: msg });
        break;
      }
      await chapterIntervalWait(cfg, logFile, c.chapterNo);
    }

    if (results.length >= pending.length && pending.length > 0 && !paused) {
      progress.paused = null;
      progress.updatedAt = new Date().toISOString();
      writeJson(progressFile, progress);
    }
    const totalWords = plan.chapters.reduce(function (s, c) { return s + c.words; }, 0);
    process.stdout.write(JSON.stringify({
      generatedAt: new Date().toISOString(),
      platform: 'qidian',
      mode: mode,
      confirm: confirm,
      cbid: cfg.cbid || '',
      volumeMode: effectiveVolumeMode(cfg),
      volumeReport: volumeReport,
      networkCalls: networkCalls,
      submitted: confirm && !simulate,
      simulated: simulate,
      progressFile: progressFile,
      logFile: logFile,
      summary: {
        totalChapters: plan.chapters.length,
        pendingChapters: pending.length,
        completedChapters: progress.completed.length,
        totalWords: totalWords,
        appliedOverrides: plan.appliedOverrides
      },
      results: results,
      paused: paused,
      messages: [
        confirm ? (qmsg.confirmHeader || '') : (qmsg.simulateHeader || ''),
        fill(qmsg.summary || '', {
          n: plan.chapters.length, p: pending.length, c: progress.completed.length, w: totalWords
        })
      ]
    }, null, 2) + '\n');
  } finally {
    if (browser) await browser.close();
  }
})().catch(function (e) {
  process.stdout.write(JSON.stringify({
    platform: 'qidian', fatal: 'error', message: String((e && e.message) || e)
  }) + '\n');
  process.exitCode = 1;
});
