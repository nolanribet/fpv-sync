/* FPV Sync panel: asks Premiere for the open sequence, runs fpvsync.py, moves the DVR clips. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const panelDir = fs.realpathSync(path.dirname(
  decodeURIComponent(location.pathname).replace(/^\/([A-Za-z]:)/, '$1')));
// installed copy: fpvsync.py sits next to the panel; development copy: one folder up
const APP_DIR = fs.existsSync(path.join(panelDir, 'fpvsync.py')) ? panelDir : path.join(panelDir, '..');
const SCRIPT = path.join(APP_DIR, 'fpvsync.py');
const LOG = path.join(APP_DIR, 'panel_log.txt');
let cfg;
function loadConfig() {          // re-read on every click, so config edits apply without reopening
  cfg = { python: 'python', dvr: 'orqa', action: '', lead: 1, prior_window: 30 };
  try { Object.assign(cfg, JSON.parse(fs.readFileSync(path.join(panelDir, 'config.json'), 'utf8'))); } catch (e) {}
  if (cfg.python !== 'python' && !fs.existsSync(cfg.python)) cfg.python = 'python';
}
loadConfig();

function logLine(s) {
  try { fs.appendFileSync(LOG, new Date().toISOString() + '  ' + s + '\n'); } catch (e) {}
}

const $ = (id) => document.getElementById(id);
// the version at the top, from the panel's own manifest (so it can't go out of date)
try {
  const mv = /ExtensionBundleVersion="([^"]+)"/.exec(fs.readFileSync(path.join(panelDir, 'CSXS', 'manifest.xml'), 'utf8'));
  if (mv) $('ver').textContent = 'v' + mv[1].replace(/\.0$/, '');
} catch (e) {}
const evalES = (code, quiet) => new Promise((res) => window.__adobe_cep__.evalScript(code, (out) => {
  if (!quiet) {
    logLine('> ' + code.slice(0, 200));
    logLine('< ' + String(out).slice(0, 2000));
  }
  res(out);
}));
const status = (msg, cls) => {
  $('status').textContent = msg; $('status').className = TONE[cls] || cls || ''; warnLine('');
  // right under the progress bar while it shows (the run's summary first, the files after); else where it was
  const st = $('status'), wl = $('warnline'), pr = $('progress');
  const anchor = pr.hidden ? pr : pr.querySelector('.meta');
  if (st.previousElementSibling !== anchor) { anchor.after(st); st.after(wl); }
};
// a yellow heads-up on its own line under the result (worth knowing, nothing failed)
const warnLine = (msg) => { $('warnline').innerHTML = msg ? WARN_SVG + `<span>${esc(msg)}</span>` : ''; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const base = (p) => path.basename(p || '');

// the analysis that's running (a button's run): Stop talks to it.
// First click: a "stop" file tells it to read no more footage and line up what it has.
// Second click: cancel - the analysis is ended and nothing in the sequence changes.
let active = null;
function showStop(on) {
  $('stop').hidden = !on;
  $('stoptxt').textContent = 'Stop';
  $('stop').title = "Stop: line up what's analysed so far";
}
$('stop').addEventListener('click', () => {
  if (!active) return;
  if (active.stop === 0) {
    active.stop = 1;
    try { fs.writeFileSync(path.join(active.dir, 'stop'), '1'); } catch (e) {}
    $('stoptxt').textContent = 'Stopping… click to cancel';
    $('stop').title = 'Click again to cancel everything: nothing in the sequence changes';
    bar(undefined, "Stopping: lining up what's analysed so far");
  } else if (active.stop === 1) {
    active.stop = 2;
    $('stoptxt').textContent = 'Cancelling…';
    cp.exec(`taskkill /pid ${active.child.pid} /T /F`, { windowsHide: true }, () => {});
  }
});

function runPython(job, onLine) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpvsync-'));
  const jobFile = path.join(dir, 'job.json'), outFile = path.join(dir, 'out.json');
  fs.writeFileSync(jobFile, JSON.stringify(job));
  const tracked = !!onLine;
  return new Promise((resolve, reject) => {
    // UTF-8 both ways: Python on Windows would otherwise write its output in the old ANSI code page
    // (a "·" in a progress label turned into "�")
    const child = cp.spawn(cfg.python, ['-u', SCRIPT, '--job', jobFile, outFile],
      { windowsHide: true, env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) });
    if (tracked) { active = { child, dir, stop: 0 }; showStop(true); }
    let err = '', buf = '';
    child.stdout.setEncoding('utf8');            // a character split between two chunks stays whole
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      lines.forEach((l) => l && onLine && onLine(l));
    });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => reject(e));
    child.on('close', () => {
      if (tracked) {
        const cancelled = active && active.child === child && active.stop === 2;
        active = null;
        showStop(false);
        drawLive();                         // skip / undo only while the analysis runs
        if (cancelled) return reject(new Error('Cancelled: nothing in the sequence was changed.'));
      }
      if (fs.existsSync(outFile)) return resolve(JSON.parse(fs.readFileSync(outFile, 'utf8')));
      reject(new Error(err || 'no result from fpvsync.py'));
    });
  });
}

function probeSize(file) {
  return new Promise((resolve) => {
    cp.execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
      '-of', 'csv=p=0', file], { windowsHide: true }, (err, out) => {
      const m = !err && /(\d+),(\d+)/.exec(out || '');
      resolve(m ? [Number(m[1]), Number(m[2])] : null);
    });
  });
}

const TONE = { move: 'ok', moved: 'ok', 'in sync': 'ok', placed: 'ok', matched: 'ok',
               check: 'warn', 'no match': 'warn', blocked: 'warn', skipped: 'bad', error: 'bad' };
// a run's outcome per file, as the last chip on its row in the live list (no separate results list):
// what happened to it in the sequence, and anything worth a look (blocked, check by eye, why skipped)
function render(rows) {
  const tone = { ok: 'ok', warn: 'warn', bad: 'bad' };
  rows.forEach((r) => {
    if (!r.path || r.why === 'skipped by you') return;       // its row already shows it's skipped
    const t = TONE[r.status] || 'warn';
    const move = r.move_frames !== undefined && r.status === 'moved'
      ? ` ${r.move_frames > 0 ? '+' : ''}${r.move_frames} fr` : '';
    let text = r.status + move;
    if (r.status === 'skipped' || r.status === 'blocked' || r.status === 'error') text += ': ' + (r.why || '');
    else if (r.status === 'check') {
      text = 'check by eye';
      const f = live.byPath[r.path];
      if (f) f.checkWhy = CHECK_WHY[r.detail] || r.detail || '';
    }
    if (r.note) text += ' · ' + r.note;
    if (r.status === 'matched' || r.status === 'no match' || r.status === 'not analysed') return;   // already said
    finalChip(r.path, tone[t] || 'warn', text);
  });
  drawLiveNow();
}

async function readSequence(quiet) {
  if (!quiet) status('Reading sequence…');
  const raw = await evalES('fpv_dump()', quiet);
  let seq;
  try { seq = JSON.parse(raw); } catch (e) { throw new Error('Premiere returned: ' + raw); }
  if (seq.error) throw new Error(seq.error);
  return seq;
}

// ---- progress bar: percentage only (how long a session takes can't be told in advance)
const prog = { t0: 0, last: 0, lo: 0, hi: 1 };
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function stage(lo, hi) { Object.assign(prog, { lo, hi }); }
function bar(frac, label) {
  let f = frac === undefined ? prog.last : prog.lo + (prog.hi - prog.lo) * frac;
  f = Math.max(prog.last, Math.min(0.995, f));                // never goes back; 100 % only when done
  prog.last = f;
  $('fill').style.width = `${(f * 100).toFixed(1)}%`;
  $('pct').textContent = `${Math.round(f * 100)}%`;
  if (label !== undefined) $('plabel').innerHTML = label;
}

// ---- live file list + counters, fed by the analysis ("@@files [...]", "@@ev {...}")
const ROLE_NAME = { dvr: 'DVR', hd: 'HD', stick: 'Stickcam' };
const live = { files: [], byPath: {}, cur: null, synced: 0, mode: 'build', skip: new Set(), sel: null, curBy: {}, view: null };
function resetLive() {
  Object.assign(live, { files: [], byPath: {}, cur: null, synced: 0, mode: typeof action === 'string' ? action : 'build',
                        skip: new Set(), sel: null, selWas: null, curBy: {}, view: null });
  $('tiles').innerHTML = ''; $('files').innerHTML = ''; $('livebox').hidden = true;
}
function setFiles(list) {
  live.files = list.map((f) => ({ p: f.p, r: f.r, chips: [], done: null }));
  live.byPath = {};
  live.files.forEach((f) => { live.byPath[f.p] = f; });
  $('livebox').hidden = !live.files.length;
  drawLive();
}
function onEvent(e) {
  const f = live.byPath[e.p];
  if (!f) return;
  if (e.c) {
    const old = f.chips.find((c) => c.c === e.c);
    // o: the full path of the file the text names (names repeat across folders: two sessions, two cards)
    if (old) Object.assign(old, { s: e.s, t: e.t, o: e.o }); else f.chips.push({ c: e.c, s: e.s, t: e.t, o: e.o });
    if (e.s === 'run') { live.cur = f.p; live.curBy[f.r] = f.p; bar(undefined); }
  }
  if (e.d) f.done = e.d;
  if (e.d === 'matched') f.chips = f.chips.filter((c) => !(c.c === 'match' && c.s === 'bad'));   // matched after all
  if (e.d === 'skipped') {                                  // its step stopped there: nothing runs on it now
    f.chips = f.chips.filter((c) => c.s !== 'run');
    if (live.cur === f.p) live.cur = null;
    if (e.final) live.skip.add(f.p);                        // the run is over and it was left out
    else if (!live.skip.has(f.p)) { f.done = null; f.chips = []; }  // un-skipped meanwhile: waits to be processed again
  }
  if (e.d === 'part' && /^continues /.test(e.t || '')) { f.head = e.t.slice(10); f.headPath = e.o || null; }
  if (e.d && e.d !== 'skipped' && e.c === null && !live.skip.has(f.p)) {
    f.chips = f.chips.filter((c) => c.s !== 'run');          // processed again after an un-skip
  }
  drawLive();
}
// The base footage: what the other clips sync to (HD; the DVR when there's no HD).
const baseOf = (rows) => (rows.some((f) => f.r === 'hd') ? 'hd' : 'dvr');
// Red only where it cost a clip its sync: a DVR / stickcam clip that ended with no match or unread. A
// step that failed on a clip synced another way (✗ clock, then matched by motion), anything on a base
// clip, and a step still waiting on the outcome are warnings (yellow). Errors from Premiere (the final
// and PiP chips) stay as they are.
function soften(f, c, baseRole) {
  if (c.s !== 'bad' || c.c === 'final' || c.c === 'pip') return c;
  const critical = f.r !== baseRole && (f.done === 'nomatch' || f.done === 'unread');
  return critical ? c : { ...c, s: 'warn' };
}

let drawPending = false;
function drawLive() {                       // at most ~10 redraws a second
  if (drawPending) return;
  drawPending = true;
  setTimeout(() => { drawPending = false; drawLiveNow(); }, 100);
}
const DONE_WORD = { hd: 'takeoff heard', dvr: 'ARMED found', stick: 'lined up' };
const STEP_DONE = (f) => !!f.done || f.chips.some((c) => c.c === 'arm' && c.s && c.s !== 'run');
function lanesHtml(rows0, order) {            // while it runs: each camera's own progress, step and file
  return '<div class="lanes">' + order.map((r) => {
    const fs_ = rows0.filter((f) => f.r === r), done = fs_.filter(STEP_DONE).length, pc = Math.round(100 * done / Math.max(1, fs_.length));
    const cf = live.byPath[live.curBy[r]], run0 = cf && cf.chips.find((c) => c.s === 'run');
    const run = run0 && run0.c === 'more' ? { t: 'listening for the takeoff' } : run0;   // (listening further: same step to you)
    const st = run ? `${esc(run.t.charAt(0).toUpperCase() + run.t.slice(1))} · <b>${esc(base(cf.p).replace(/\.(mp4|mov|avi)(\.mp4)?$/i, ''))}</b>`
      : done >= fs_.length ? 'Done' : live.skip.size && fs_.every((f) => STEP_DONE(f) || live.skip.has(f.p)) ? 'Done' : 'Waiting';
    return `<div class="lane"><span class="nm"><span class="sw ${r}"></span>${ROLE_NAME[r]}</span><div class="b"><i class="${r}" style="width:${pc}%"></i></div>` +
      `<span class="pc">${done} / ${fs_.length}</span><div class="st">${st}</div></div>`;
  }).join('') + '</div>';
}
function flightsHtml(rows0, baseRole, order, needsCheck) {   // one row per base clip, its partners beside it
  const nm = (p) => esc(base(p).replace(/\.(mp4|mov|avi)(\.mp4)?$/i, ''));
  const plain = (p) => base(p).replace(/\.(mp4|mov|avi)(\.mp4)?$/i, '');
  const names = (f) => {                       // one recording: its file, or all its pieces when it was split
    const ns = piecesOf(f).map((x) => plain(x.p));
    return ns.length > 1 ? `<span class="nm" data-names="${esc(JSON.stringify(ns))}">${esc(ns.join(' + '))}</span>`
      : `<span class="nm">${nm(f.p)}</span>`;
  };
  const others = order.filter((r) => r !== baseRole);
  const cols = `grid-template-columns:22px repeat(${1 + others.length}, minmax(0, 1fr))`;
  const cell = (f, partners) => {
    if (!partners.length) return '<span class="c none">—</span>';
    return partners.map((m) => {
      // only what's matched with what: how it was done is in Files, and what's worth a look in Report
      return `<span class="c" data-p="${esc(m.p)}"><span class="sw ${m.r}"></span>${names(m)}</span>`;
    }).join('');
  };
  const bases = rows0.filter((f) => f.r === baseRole);
  const withMates = bases.map((f) => [f, [...matesOf(f.p)].map((p) => live.byPath[p]).filter(Boolean)]).filter(([, ms]) => ms.length);
  const paired = new Set(withMates.flatMap(([f, ms]) => [f.p, ...ms.map((m) => m.p)]));
  const left = rows0.filter((f) => !paired.has(f.p));
  return `<div class="fhead" style="${cols}"><span></span><span>${ROLE_NAME[baseRole]}</span>${others.map((r) => `<span>${ROLE_NAME[r]}</span>`).join('')}</div>` +
    withMates.map(([f, ms], i) => `<div class="frow row${live.sel && (live.sel === f.p || ms.some((m) => m.p === live.sel)) ? ' picked' : ''}" ` +
      `style="${cols}" data-p="${esc(f.p)}"><span class="k">${i + 1}</span>` +
      `<span class="c" data-p="${esc(f.p)}"><span class="sw ${f.r}"></span>${names(f)}</span>` +
      others.map((r) => `<span class="cellwrap">${cell(f, ms.filter((m) => m.r === r))}</span>`).join('') + '</div>').join('') +
    (withMates.length ? '' : '<div class="nothing">Nothing was synced.</div>') +
    (left.length ? `<details class="left"><summary>${left.length} clip${left.length === 1 ? '' : 's'} with nothing synced, left in recording order</summary>` +
      `<div class="names">${left.map((f) => `<span class="${f.r !== baseRole ? 'bad' : ''}" data-p="${esc(f.p)}"><span class="sw ${f.r}"></span>${nm(f.p)}</span>`).join('')}</div></details>` : '');
}
// Report: what went wrong, grouped by problem (each explained once, as its hover card says it), one line per clip.
// Synced but worth a look first, then not synced, then notes on the base clips (nothing was lost there).
// how bad it is: not synced (red), synced but worth a look (yellow), a note on a base clip (grey)
const sevOf = (f, baseRole) => (f.r !== baseRole && (f.done === 'nomatch' || f.done === 'unread') ? 'bad' : f.r === baseRole ? 'info' : 'warn');
function checkHtml(rows0, baseRole, needsCheck) {
  const nm = (p) => esc(base(p).replace(/\.(mp4|mov|avi)(\.mp4)?$/i, ''));
  const items = rows0.filter(needsCheck).map((f) => {
    const sev = sevOf(f, baseRole);
    const cs = f.chips.filter((c) => c.c !== 'more').map((c) => soften(f, c, baseRole));
    const miss = cs.find((x) => /no match|not analysed/.test(x.t || ''));
    const c = (sev === 'bad' && miss) || cs.find((x) => x.c === 'final' && (x.s === 'bad' || x.s === 'warn')) ||
              cs.find((x) => (x.s === 'bad' || x.s === 'warn') && !/no match/.test(x.t || '')) ||
              (cs.some((x) => /check by eye/.test(x.t || '')) ? { c: 'final', s: 'warn', t: 'check by eye' } : { c: 'final', s: sev, t: 'no match' });
    const tt = tipText(f, c) || { title: 'Worth a look', body: '' };
    const failed = cs.filter((x) => x.s === 'bad' && x !== c && !/no match/.test(x.t || '')).map((x) => howShort(String(x.t).split(/\s*[→←]/)[0]));
    const mate = [...matesOf(f.p)].map((p) => nm(p))[0];
    return { f, sev, title: tt.title, body: tt.body, causes: tt.causes, out: tipOutcome(f, c) || '', mate, failed };
  });
  if (!items.length) return '<div class="nothing">Nothing to report: every clip went through cleanly.</div>';
  const TIER = { warn: ['Synced but worth a look', '⚠'], bad: ['Not synced', '✗'], info: ['Notes', 'ⓘ'] };
  let h = '<div class="ck">';
  ['warn', 'bad', 'info'].forEach((s) => {
    const its0 = items.filter((i) => i.sev === s);
    if (!its0.length) return;
    h += `<div class="gh ${s}"><b>${TIER[s][0]}</b> · ${its0.length}</div>`;
    const groups = {};
    its0.forEach((i) => { (groups[i.title] = groups[i.title] || []).push(i); });
    Object.values(groups).sort((a, b) => b.length - a.length).forEach((its) => {
      h += `<div class="pgrp ${s}"><div class="h"><span class="t">${TIER[s][1]} ${esc(its[0].title)}</span>` +
        `<span class="n">${its.length} clip${its.length > 1 ? 's' : ''}</span></div><div class="ex">${esc(its[0].body)}${causesHtml(its[0].causes)}</div>` +
        its.map((i) => `<div class="ln${live.sel === i.f.p ? ' picked' : ''}" data-p="${esc(i.f.p)}" title="Click to show it in the timeline"><span class="nm"><span class="sw ${i.f.r}"></span>` +
          `${nm(i.f.p)}${i.mate ? ` <span class="to">→ ${i.mate}</span>` : ''}</span><span class="rs">` +
          (s === 'bad' ? `${i.failed.length ? esc(i.failed.map((x) => x + ' ✗').join(' · ')) + ' · ' : ''}left in recording order`
            : esc(i.out.replace(/\.$/, ''))) + '</span></div>').join('') + '</div>';
    });
  });
  return h + '</div>';
}
function drawLiveNow() {
  const rows0 = live.files.filter((f) => f.done !== 'part');
  const baseRole0 = baseOf(rows0);
  // "listening further" is the tool's own business (hidden in the list too): it never makes a clip worth a look
  const needsCheck = (f) => f.chips.some((c) => { const s = soften(f, c, baseRole0).s; return c.c !== 'more' && (s === 'warn' || s === 'bad'); }) ||
    f.chips.some((c) => /check by eye/.test(c.t || '')) || (f.r !== baseRole0 && (f.done === 'nomatch' || f.done === 'unread'));
  const corner0 = live.mode === 'place';
  const view = corner0 || prog.running ? 'files' : live.view || 'flights';
  const rows = view === 'check' ? rows0.filter(needsCheck) : rows0;
  const of = (r) => rows.filter((f) => f.r === r);
  const armed = (r) => of(r).filter((f) => f.chips.some((c) => c.c === 'arm' && c.s === 'ok')).length;
  const tile = (v, tot, k, cls, role) => `<div class="tile ${cls || ''}"><div class="v">${v}` +
    (tot !== undefined ? `<small> / ${tot}</small>` : '') + `</div><div class="k">` +
    (role ? `<span class="sw ${role}"></span>` : '') + `${k}</div></div>`;
  // the base footage (what the others sync to) on the far left: HD, or the DVR when there's no HD
  const baseRole = baseRole0;
  const roles = (baseRole === 'hd' ? ['hd', 'stick', 'dvr'] : ['dvr', 'stick', 'hd']).filter((r) => of(r).length);
  const matched = rows.filter((f) => f.done === 'matched' && f.r !== baseRole).length;
  // only a DVR / stickcam clip left without a match is a failure; a base clip with nothing to sync isn't
  const nomatch = rows.filter((f) => f.done === 'nomatch' && f.r !== baseRole).length;
  const corner = live.mode === 'place';       // DVR in the Corner: no matching, so no counters
  void matched; void nomatch;                  // (the summary line under the bar says these)
  const order0 = (baseRole === 'hd' ? ['hd', 'stick', 'dvr'] : ['dvr', 'stick', 'hd']).filter((r) => rows0.some((f) => f.r === r));
  const flagged = rows0.filter(needsCheck), nW = flagged.filter((f) => sevOf(f, baseRole) === 'warn').length;
  const nX = flagged.filter((f) => sevOf(f, baseRole) === 'bad').length;
  const repLabel = 'Report' + (nW ? ` · <i class="w">⚠ ${nW}</i>` : '') + (nX ? ` · <i class="x">✗ ${nX}</i>` : '');
  $('tiles').innerHTML = corner ? '' : prog.running ? lanesHtml(rows0, order0)
    : `<div class="vtabs">${[['flights', 'Flights'], ['files', 'Files'], ['check', repLabel]].map(([v, t]) =>
      `<span data-v="${v}" class="${v === view ? 'on' : ''}">${t}</span>`).join('')}</div>`;
  if (view === 'flights') { $('files').innerHTML = flightsHtml(rows0, baseRole, order0, needsCheck); fitNames(); return; }
  if (view === 'check') { $('files').innerHTML = checkHtml(rows0, baseRole, needsCheck); return; }
  const short = (t) => String(t).replace(/\.(mp4|mov|avi)(\.mp4)?/gi, '');
  const chip = (c) => `<span class="chip ${c.s}" data-c="${esc(c.c || '')}" data-t="${esc(c.t || '')}">` +
    `${c.s === 'ok' ? '✓ ' : c.s === 'bad' ? '✗ ' : c.s === 'warn' ? '⚠ ' : ''}${esc(short(chipText(c)))}</span>`;
  // one column per kind of footage (side by side when the panel is wide enough), headed by its
  // "arming detected" count; the file being worked on is highlighted where it is (no scrolling)
  // each row: click it to jump to the clip in the timeline; the skip icon (any file, any time while it
  // runs) leaves it out, and turns into undo to process it again
  const icons = (f, sk) => (prog.running && active && !corner
    ? `<div class="acts">${sk ? `<span class="ib undo" title="Skipped: click to process it again">${ICON_UNDO}</span>`
                              : `<span class="ib skip" title="Skip this clip">${ICON_SKIP}</span>`}</div>` : '');
  $('files').innerHTML = `<div class="cols">` + roles.map((r) => `<div class="col">` +
    (corner ? `<div class="grp"><span class="sw ${r}"></span>${ROLE_NAME[r]}</div>`
      : tile(armed(r), of(r).length, `${ROLE_NAME[r]} · ${DONE_WORD[r]}`, '', r)) + of(r).map((f) => {
      const sk = live.skip.has(f.p) || (f.done === 'skipped' && !prog.running);
      // skipped: a step still shown as running says "skipped" instead (it stops on the click)
      // a "listening further" that heard nothing more is the tool's own business: not shown
      const real = f.chips.filter((c) => (c.c !== 'final' || !sk) && !(c.c === 'more' && c.s === 'bad'))
        .map((c) => (sk && c.s === 'run' ? { c: c.c, s: '', t: 'skipped' } : c));
      return `<div class="row${f.p === live.cur && !f.done && !sk ? ' cur' : ''}${sk ? ' skipped' : ''}` +
        `${f.p === live.sel ? ' picked' : ''}" data-p="${esc(f.p)}">` +
        `<div class="n" title="${esc(f.p)}">${esc(base(f.p).replace(/\.(mp4|mov|avi)(\.mp4)?$/i, ''))}</div><div class="chips">` +
        (real.length ? real.map((c) => chip(soften(f, c, baseRole))).join('')
                     : `<span class="chip">${sk || f.done === 'skipped' ? 'skipped' : 'waiting'}</span>`) +
        `</div>${icons(f, sk)}</div>`;
    }).join('') + `</div>`).join('') + `</div>`;
}
// the other way round: one clip selected in the timeline -> its row is outlined and scrolled to
// (only when the selection changes; selecting several clips does nothing)
let selBusy = false;
function rowFor(p) {                          // a split file: its first file's row (by full path; by name for old results)
  let f = live.byPath[p], n = 0;
  while (f && f.done === 'part' && n++ < 50) {
    f = (f.headPath && live.byPath[f.headPath]) ||
        live.files.find((x) => base(x.p) === f.head && path.dirname(x.p) === path.dirname(f.p)) ||
        live.files.find((x) => base(x.p) === f.head);
  }
  return f ? f.p : null;
}
// all the files of one recording (a split one has several), in recording order
const piecesOf = (f) => live.files.filter((x) => x === f || (x.done === 'part' && rowFor(x.p) === f.p));
// names that don't fit their column: as many as fit, then "+ N others"; a tooltip with them all only then
function fitNames() {
  $('files').querySelectorAll('.frow .nm[data-names]').forEach((el) => {
    const ns = JSON.parse(el.dataset.names);
    let k = ns.length;
    for (; k >= 1; k--) {
      const more = ns.length - k;
      el.textContent = ns.slice(0, k).join(' + ') + (more ? ` + ${more} other${more > 1 ? 's' : ''}` : '');
      if (el.scrollWidth <= el.clientWidth + 1) break;
    }
    if (k < ns.length || el.scrollWidth > el.clientWidth + 1) el.title = ns.join(' + ');
    else el.removeAttribute('title');
  });
}
let fitTimer = null;
window.addEventListener('resize', () => { clearTimeout(fitTimer); fitTimer = setTimeout(fitNames, 120); });
async function followSelection() {
  if (document.hidden || !live.files.length || selBusy) return;
  selBusy = true;                                     // one question to Premiere at a time
  let p;
  try { p = String(await evalES('fpv_selOne()', true)); } finally { selBusy = false; }
  if (p === live.selWas) return;                      // (a new run resets it: what's selected shows again)
  live.selWas = p;
  const r = p ? rowFor(p) : null;
  if (r === live.sel) return;
  live.sel = r;
  drawLiveNow();
  // its line in any view: its own row (Files), the flight it's part of (Flights), its line (Report)
  const el = r && ($('files').querySelector('.row.picked, .ln.picked') ||
    [...$('files').querySelectorAll('.row, .ln')].find((x) => x.dataset.p === r));
  if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
setInterval(followSelection, 1000);
const ICON_SKIP = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 5l9 7-9 7zM16 5h3v14h-3z"/></svg>';
// the crop and rotation toggles of a camera in PiP Layout
const ICON_CROP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/></svg>';
// in front of the folder names under each camera (so they read as folders, not as a camera nickname)
const ICON_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 6h6l2 2h10v11H3z"/></svg>';
const ICON_SPK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>';
const ICON_MUTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>';
const ICON_UNDO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>';
// the analysis reads skip.json (in its job folder) whenever it changes
function writeSkip() {
  if (!active) return;
  try { fs.writeFileSync(path.join(active.dir, 'skip.json'), JSON.stringify([...live.skip])); } catch (e) {}
}
async function showInTimeline(p) {
  const out = String(await evalES(`fpv_show(${JSON.stringify(p)})`));
  if (out === 'missing') status(`${base(p)} isn't in the sequence right now.`, 'blocked');
}
// How a flight was synced, as the analysis names it -> a short label for the chips and cards
const HOW_SHORT = {
  clock: 'clock', motion: 'motion', order: 'file order', sound: 'sound', 'goggles mic': 'goggles mic',
  're-armed': 'clock, re-armed', 'clock, re-armed': 'clock, re-armed', 'clock, re-armed (motion)': 'clock + motion, re-armed',
  'clock, no prop sound': 'clock + motion', 'clock, no ARMED (motion)': 'clock + motion', 'clock (motion)': 'clock + motion',
  'motion only': 'motion', 'clock, same DVR': 'clock, 2nd flight in the DVR', 'mic sound': 'goggles mic', 'mic sound only': 'goggles mic',
  mic: 'goggles mic',
};
const howShort = (h) => HOW_SHORT[String(h || '').trim()] || String(h || '').trim();
// the ones synced on weaker evidence ("check by eye"): why, in plain words
const CHECK_WHY = {
  'clock, no ARMED (motion)': "This DVR clip never shows ARMED, so its takeoff couldn't set the sync to the frame. " +
    'The clocks placed it and the motion lined it up.',
  'motion only': 'The HD clip has no prop sound, so this flight was lined up from the motion alone.',
  order: 'Nothing else worked, so it was paired by file order only: it may not even be the right flight.',
};
// a "how → file" chip in short words ("clock, no ARMED (motion) → GOPR5202" -> "clock + motion → GOPR5202")
const chipText = (c) => (/→/.test(c.t || '') && c.s === 'ok'
  ? c.t.replace(/^(.*?)\s*→\s*/, (m, how) => `${howShort(how)} → `) : c.t);

// ---- hover card on a warning / failed / grey chip: what happened, the usual causes, and how this clip
// ended up (from its other chips and its outcome)
const shortName = (t) => String(t).replace(/\.(mp4|mov|avi)(\.mp4)?/gi, '');
// { title, body: what happened, causes: [usual causes] (optional) } for a chip, or null (no card)
function tipText(f, c) {
  const t = String(c.t || ''), dvr = f.r === 'dvr', stick = f.r === 'stick';
  if (c.c === 'clock') {
    return { title: "Clocks didn't line up", body: "This DVR clip's recording time and the HD footage's don't agree with " +
      'the other flights of this session.',
      causes: ["The goggles' or the camera's clock was reset (firmware update, dead RTC)",
               'A clock was changed mid-session'] };
  }
  if (c.c === 'motion') {
    return { title: "Motion didn't match", body: "The movement in this DVR clip didn't clearly match any HD clip's.",
      causes: ["The HD clip of this flight isn't in the selection", 'A very short or very calm flight'] };
  }
  if (/no ARMED/.test(t)) {
    return { title: 'No ARMED found', body: "FPV Sync couldn't find Betaflight's ARMED message in this DVR clip's OSD.",
      causes: ['The recording started after arming', 'The goggles recorded with no quad plugged',
               "An OSD font other than Betaflight's stock “Default”"] };
  }
  if (/no props/.test(t)) {
    const mic = "The camera's mic is off or covered (ND filter, case, tape)";
    return c.c === 'props'
      ? { title: 'No props heard', body: 'The HD clip under this DVR clip has no motors spinning up near its start.',
          causes: ['The HD clip starts mid-flight', mic, 'Loud wind or other parasitic sound'] }
      : { title: 'No props heard', body: "No motors spinning up in the first 45 s of this HD clip's sound.",
          causes: ['The clip starts mid-flight (a split file)', mic, 'Loud wind or other parasitic sound'] };
  }
  if (/no sound match/.test(t)) {
    return { title: "Sound didn't line up", body: "This stickcam clip's sound doesn't match the start of any HD recording.",
      causes: ['No HD camera was recording at that time', "The HD camera's mic was off or covered",
               'Loud wind or other parasitic sound'] };
  }
  if (/no HD clip under it/.test(t)) {
    return { title: 'No HD clip under it', body: 'Sync lines a stickcam clip up with the HD clip it sits over in the ' +
      "timeline, and there's none under this one. Drop it roughly over its HD clip first." };
  }
  if (/no HD at that time/.test(t)) {
    return { title: 'No HD at that time', body: "The stickcam's clock (proven right on other clips) says no HD camera was " +
      "recording then, so there's nothing to sync it to." };
  }
  if (/not analysed/.test(t)) return { title: 'Not analysed', body: 'The run was stopped before this clip was read.' };
  if (t === 'no DVR') {
    return { title: 'No DVR for this clip', body: 'No DVR or stickcam in the selection was recording at the same time as ' +
      "this HD clip, so there's nothing to sync to it. That's normal for flights the goggles didn't record." };
  }
  if (t === 'no stickcam') {
    return { title: 'No stickcam for this clip', body: "No stickcam clip's sound lined up with this DVR clip's goggles mic, " +
      'or this clip has no mic sound. It is the main picture here, so nothing failed.' };
  }
  if (/^no match/.test(t)) {
    if (dvr) {
      return { title: 'Not matched', body: 'None of the signals worked for this DVR clip: no ARMED and prop start that fit ' +
        "together, the clocks didn't place it, and its motion didn't clearly match an HD clip.",
        causes: ['No HD camera recorded this flight (another quad, a battery that ran out)', "Its HD clip isn't in the selection"] };
    }
    return { title: 'Not matched', body: stick ? "This stickcam clip's sound didn't line up with any HD recording."
                                               : 'Nothing could pair this clip with another.' };
  }
  if (c.c === 'pip') return { title: "PiP layout didn't apply", body: 'Premiere said: ' + t };
  if (t === 'check by eye') {
    return { title: 'Check it by eye', body: (f.checkWhy ? f.checkWhy + ' ' : 'It was synced on weaker evidence. ') +
      'Usually right, but take a quick look in the timeline.' };
  }
  if (/^skipped: /.test(t)) return { title: 'Skipped', body: t.slice(9) };
  if (/^blocked: /.test(t)) return { title: 'Not moved', body: t.slice(9) };
  if (/^error: /.test(t)) return { title: 'Error', body: t.slice(7) };
  return null;
}
const causesHtml = (cs) => (cs && cs.length
  ? `<div class="k">Usual causes</div><ul>${cs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
function tipOutcome(f, c) {                   // the last line: how this clip ended up
  if (prog.running && !f.done) return '';
  // the last one that worked: a clip moved to another flight later (its goggles mic) ends up with that one
  const ok = [...f.chips].reverse().find((x) => x !== c && x.s === 'ok' && /[→←]/.test(x.t || ''));
  if (f.done === 'matched' || (ok && f.done !== 'nomatch')) {
    if (!ok) return 'Synced.';
    const t = shortName(ok.t), m = /^(.*?)\s*→\s*(.+)$/.exec(t), other = m ? m[2] : t.replace(/^←\s*/, '');
    const how = m ? ` (${howShort(m[1])})` : '';
    // "anyway" only after a step that went wrong; a check-by-eye clip is simply synced, on weaker evidence
    return `Synced${(c.s === 'warn' || c.s === 'bad') && c.t !== 'check by eye' ? ' anyway' : ''} with ${other}${how}.`;
  }
  if (f.done === 'nomatch') return 'Not synced: left in recording order. Line it up by hand.';
  if (f.done === 'alone') return f.r === 'hd' ? 'Left as it is, in recording order.' : 'Left as it is: it is the main picture.';
  if (f.done === 'unread') return 'Placed in recording order. Run again to analyse it.';
  if (f.done === 'skipped') return 'Skipped by you: placed in recording order.';
  return '';
}
const tipEl = document.createElement('div');
tipEl.className = 'tip';
tipEl.hidden = true;
document.body.appendChild(tipEl);
let tipFor = null;
function hideTip() { tipEl.hidden = true; tipFor = null; }
function showTip(chipEl) {
  if (chipEl === tipFor) return;
  const row = chipEl.closest('[data-p]'), f = row && live.byPath[row.dataset.p];
  const cls = chipEl.classList.contains('bad') ? 'bad' : chipEl.classList.contains('warn') ? 'warn' : '';
  if (!f || chipEl.classList.contains('ok') || chipEl.classList.contains('run')) { hideTip(); return; }
  const c = f.chips.find((x) => (x.c || '') === chipEl.dataset.c && String(x.t || '') === chipEl.dataset.t) ||
            { c: chipEl.dataset.c, t: chipEl.dataset.t, s: cls };
  const txt = tipText(f, c);
  if (!txt) { hideTip(); return; }
  const out = tipOutcome(f, Object.assign({}, c, { s: cls || c.s }));
  tipEl.innerHTML = `<div class="t ${cls}">${cls === 'bad' ? '✗ ' : cls === 'warn' ? '⚠ ' : ''}${esc(txt.title)}</div>` +
    `<div>${esc(txt.body)}</div>` + causesHtml(txt.causes) + (out ? `<div class="o">${esc(out)}</div>` : '');
  tipEl.hidden = false;
  tipFor = chipEl;
  const r = chipEl.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const left = Math.max(6, Math.min(r.left - 14, document.documentElement.clientWidth - w - 6));
  const below = r.bottom + 8 + h < window.innerHeight || r.top - 8 - h < 0;   // above when there's no room below
  tipEl.classList.toggle('up', !below);
  tipEl.style.left = `${left + window.scrollX}px`;
  tipEl.style.top = `${(below ? r.bottom + 8 : r.top - 8 - h) + window.scrollY}px`;
  tipEl.style.setProperty('--ax', `${Math.max(8, Math.min(w - 18, r.left - left + 8))}px`);
}
// ---- hovering a file also tints the file(s) it was matched with: its chips say "clock → DJI_0002.MP4",
// "← ORQA2534.MP4", "sound → DJI_0006.MP4"... (a split file's parts all point to its first row)
function matesOf(p) {
  const byBase = {};
  live.files.forEach((f) => { byBase[base(f.p)] = f.p; });
  const out = new Set();
  // a clip's "→" chips: only its last one that worked counts (matched by motion, then moved to another flight
  // by its goggles mic: the first one is stale); "←" chips on the base clip all count (several partners)
  const lastTo = (f) => [...f.chips].reverse().find((c) => /→/.test(c.t || '') && c.s !== 'bad' && c.s !== 'run');
  live.files.forEach((f) => { const lt = lastTo(f); f.chips.forEach((c) => {
    if (/→/.test(c.t || '') && c !== lt) return;
    const m = /[→←]\s*(.+?)\s*$/.exec(c.t || ''), t = m && ((c.o && live.byPath[c.o] && c.o) || byBase[m[1]]);
    if (!t) return;
    const a = rowFor(f.p) || f.p, b = rowFor(t) || t;
    if (a === p && b !== p) out.add(b);
    if (b === p && a !== p) out.add(a);
  }); });
  return out;
}
let mateRow = null;
function showMates(row) {
  if (row === mateRow) return;
  mateRow = row;
  $('files').querySelectorAll('.row.mate').forEach((x) => x.classList.remove('mate'));
  if (!row) return;
  const ms = matesOf(row.dataset.p);
  $('files').querySelectorAll('.row').forEach((x) => { if (ms.has(x.dataset.p)) x.classList.add('mate'); });
}
$('files').addEventListener('mouseover', (e) => {
  const ch = e.target.closest('.chip');
  if (ch) showTip(ch); else hideTip();
  showMates(e.target.closest('.row'));
});
$('files').addEventListener('mouseleave', () => { hideTip(); showMates(null); });
window.addEventListener('scroll', hideTip, true);

$('tiles').addEventListener('click', (e) => {
  const t = e.target.closest('.vtabs span');
  if (!t) return;
  live.view = t.dataset.v;
  drawLiveNow();
});
$('files').addEventListener('click', (e) => {
  if (e.target.closest('summary')) return;
  const row = e.target.closest('[data-p]');
  if (!row) return;
  const p = row.dataset.p;
  if (e.target.closest('.ib.skip, .ib.undo')) {
    if (live.skip.has(p)) {
      live.skip.delete(p);
      const f = live.byPath[p];
      if (f && f.done === 'skipped') { f.done = null; f.chips = []; }    // back to waiting: processed again later
    } else live.skip.add(p);
    writeSkip();
    drawLiveNow();
    return;
  }
  showInTimeline(p);
});
// the run's last word on a file, as one more chip (what the old results list said)
function finalChip(p, s, t, key = 'final') {
  const f = live.byPath[p];
  if (!f) return;
  const old = f.chips.find((c) => c.c === key);
  if (old) Object.assign(old, { s, t }); else f.chips.push({ c: key, s, t });
}
function onPython(line) {
  try {                                       // a line that can't be read is logged, not fatal
    if (line.startsWith('@@files ')) return setFiles(JSON.parse(line.slice(8)));
    if (line.startsWith('@@ev ')) return onEvent(JSON.parse(line.slice(5)));
  } catch (e) { logLine('unreadable line from the analysis: ' + line.slice(0, 300)); return; }
  const m = /^@@ ([\d.]+) (-?\d+) (.*)$/.exec(line);     // "@@ 0.4231 312 HD DJI_0011.MP4"
  if (m && live.files.length && live.mode !== 'place' && /^(Listening|Finding ARMED|Checking a split|Reading)/.test(m[3])) {
    bar(Number(m[1]), 'Reading the footage');               // which file each camera is on: its lane
  } else if (m) bar(Number(m[1]), esc(m[3]).replace(/ · ([^·]+)$/, ' · <b>$1</b>'));   // the file after the last "·" in bold
}

async function busy(fn) {
  loadConfig();
  $('sync').disabled = $('place').disabled = $('build').disabled = true;
  $('log').textContent = ''; status('');
  Object.assign(prog, { t0: Date.now(), lo: 0, hi: 1, last: 0, running: true, stopped: false });
  $('camgo').disabled = true;                                  // the camera list is locked while it runs
  document.querySelectorAll('#camlist select, #pipbox input').forEach((s_) => { s_.disabled = true; });
  resetLive();
  $('progress').hidden = false;
  $('progress').className = '';
  $('ready').innerHTML = '';                                    // (what's ready comes back with the next selection read)
  bar(0, 'Starting…');
  const tick = () => { $('ptime').textContent = ' · ' + fmt((Date.now() - prog.t0) / 1000); };   // elapsed only
  tick();
  const timer = setInterval(tick, 1000);
  let ok = false;
  try { await fn(); ok = true; } catch (e) { status(e.message, 'error'); }
  finally {
    clearInterval(timer);
    $('ptime').textContent = '';
    prog.running = false;
    // the run is over: nothing on the list is still working (a step shown as running would be stuck there)
    live.files.forEach((f) => { f.chips = f.chips.filter((c) => c.s !== 'run'); });
    showStop(false);
    $('sync').disabled = $('place').disabled = $('build').disabled = false;
    live.cur = null; drawLiveNow();
    cams.sig = null; refreshCams(true);                         // the selection has changed: read it again
    if (ok) {
      $('fill').style.width = '100%'; $('pct').textContent = '100%'; $('progress').className = 'done';
      $('plabel').textContent = (prog.stopped ? 'Stopped early · done in ' : 'Done in ') + fmt((Date.now() - prog.t0) / 1000);
    }
    else { $('progress').className = 'failed'; $('plabel').textContent = 'Stopped'; }
  }
}

// ---- actions: the three buttons are a menu (the picked one is blue); Start is the only way to run one.
const ACTIONS = {
  build: { start: 'Start matching', short: 'Select your footage, check the cameras below, then Start.',
    help: 'Select your HD, DVR and stickcam footage in the timeline (Ctrl+A for everything), set what each camera ' +
          'is below, then Start. Flights are matched, synced and laid out in recording order where the selection ' +
          "was; clips you didn't select are never changed." },
  sync: { start: 'Start syncing', short: 'Place each DVR or stickcam clip roughly over its HD footage, select them, then Start.',
    help: 'Place each DVR and stickcam clip roughly over its HD footage, select them in the timeline, set what each ' +
          "camera is below, then Start. Each clip is synced to the HD footage it overlaps; clips you didn't select " +
          'are never changed.' },
  place: { start: 'Start PiP layout', short: 'Select the clips, set the layout below, then Start.',
    help: 'Select the clips in the timeline, set what each camera is below, then Start. Each DVR and stickcam ' +
          "clip is resized and moved as set below; clips you didn't select are never changed." },
};
let action = 'build';

// ---- cameras: which footage is DVR, HD or stickcam. The list shows the cameras in the selection (from the
// files' metadata, one row per camera and resolution) and follows the selection in Premiere. The user sets
// each one's role, which is remembered for that camera; nothing is guessed (a new camera starts on "Choose…").
const ROLE_OPTS = [['dvr', 'DVR'], ['hd', 'HD'], ['stick', 'Stickcam'], ['leave', 'None']];
const EMPTY_MSG = 'Select the clips in the timeline (Ctrl+A for everything).';
const cams = { groups: [], ctx: null, sig: null, busy: false, again: false, startAfter: false, chosen: {}, note: '' };

function rolesNow() {                       // { camera key: role } as the list shows it
  return Object.fromEntries(cams.groups.map((g) => [g.key, cams.chosen[g.key] || g.role || '']));
}
// Every DVR file goes to the analysis as a possible goggles-mic recording: it checks each file's sound and
// uses it only where there is a mic (an external mic can be on for some flights and not others). The sound
// buttons only decide what stays in the timeline.
function micPaths() {
  const roles = rolesNow();
  return cams.groups.filter((g) => roles[g.key] === 'dvr').flatMap((g) => g.paths || []);
}
// the files whose sound you removed from the timeline (any camera with a role)
function mutedPaths() {
  const roles = rolesNow();
  return cams.groups.filter((g) => ['hd', 'dvr', 'stick'].includes(roles[g.key]) && !audioKept(g.key))
    .flatMap((g) => g.paths || []);
}
function roleOfPath() {                     // { file: role } for the files in the selection
  const roles = rolesNow(), out = {};
  cams.groups.forEach((g) => (g.paths || []).forEach((p) => { out[p] = roles[g.key]; }));
  return out;
}
// What would make a run pointless or fail, checked before Start (style A: the reason under the button,
// the control to change outlined). A heads-up that doesn't block shows the same way, Start stays on.
const env = { ok: null, msg: '' };            // Python + ffmpeg, checked once when the panel opens
const WARN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/></svg>';
const INFO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>';
const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
function overlapsHD(ctx, R) {                 // Sync: a stickcam or DVR clip sits over some HD footage
  const role = {};
  cams.groups.forEach((g) => (g.paths || []).forEach((p) => { role[p] = R[g.key]; }));
  const clips = (ctx.video || []).filter((c) => ctx.paths.includes(c.path));
  const hd = clips.filter((c) => role[c.path] === 'hd');
  return clips.some((c) => (role[c.path] === 'dvr' || role[c.path] === 'stick') &&
    hd.some((x) => Math.min(x.end, c.end) > Math.max(x.start, c.start)));
}
function startCheck() {
  const R = rolesNow(), groups = cams.groups, ctx = cams.ctx;
  const roles = Object.values(R);
  const kinds = new Set(roles.filter((v) => v && v !== 'none'));
  const of = (v) => groups.map((g, k) => [g, k]).filter(([g]) => R[g.key] === v);
  const fix = [];
  const block = (text, ...f) => ({ why: text, fix: fix.concat(...f) });
  if (env.ok === false) return block(`Python or ffmpeg isn't working: run install.bat again, then restart Premiere. (${env.msg})`);
  if (!roles.length) return { why: '', fix };
  if (roles.some((v) => !v)) return block('Choose what each camera is.', groups.map((g, k) => (R[g.key] ? null : 'sel' + k)).filter(Boolean));
  const offline = (ctx ? ctx.paths : []).filter((p) => !fs.existsSync(p));
  if (offline.length) {
    return block(`${plural(offline.length, 'clip')} offline (${offline.slice(0, 3).map(base).join(', ')}` +
      `${offline.length > 3 ? '…' : ''}): reconnect the media in Premiere first.`);
  }
  // PiP on and a camera in the selection on None (PiP Layout): it has to be given a layout first
  const pipOn = action === 'place' || pipSet.on[action];
  const unset = pipOn ? LAY_KINDS.filter((kd) => kinds.has(kd) && !laid(kd)) : [];
  if (unset.length) {
    const names = unset.map((kd) => ({ hd: 'the HD camera', stick: 'the stickcam', dvr: 'the DVR' })[kd]);
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
    const are = `${list} ${names.length > 1 ? 'are' : 'is'} on None`;
    return Object.assign(block(action === 'place'
      ? `${are[0].toUpperCase() + are.slice(1)} in PiP Layout: choose ${names.length > 1 ? 'their layouts' : 'its layout'}, or leave ${names.length > 1 ? 'their' : 'its'} clips out of the selection.`
      : `PiP Layout: ${are}. Choose ${names.length > 1 ? 'their layouts' : 'its layout'}, or untick PiP Layout.`,
      unset.map((kd) => 'mode' + kd)), { openPip: action !== 'place' });
  }
  if (action === 'place') {
    return [...kinds].some((kd) => laid(kd)) ? { why: '', fix }
      : block('Nothing to lay out: select the HD, stickcam or DVR clips.');
  }
  if ((ctx ? ctx.nsel : 0) < 2) {
    return block("Only 1 clip selected: there's nothing to sync it with. Select its HD, stickcam or DVR footage too (Ctrl+A for everything).");
  }
  const silent = of('stick').filter(([g]) => g.noaudio && g.noaudio >= g.clips);
  if (silent.length) {
    return block(`The stickcam (${silent[0][0].name}) has no sound track, so it can't be synced. Set it to None.`,
      silent.map(([, k]) => 'sel' + k));
  }
  if (!kinds.has('hd')) {
    if (action === 'build' && kinds.has('dvr') && kinds.has('stick')) {
      return { why: '', fix, note: "No HD camera: each stickcam clip is lined up with its DVR by the goggles' mic only " +
        '(goggles without a mic are skipped).' };
    }
    if (action === 'sync') return block('Sync needs HD footage: select the HD clips under your stickcam or DVR clips too.');
    return block('No HD camera: select your HD footage too, or set a camera to HD below (the stickcam and DVR are synced to it).', groups.map((g, k) => 'sel' + k));
  }
  if (!kinds.has('dvr') && !kinds.has('stick')) {
    return block('Only HD footage selected: select the stickcam or DVR clips too.');
  }
  if (action === 'sync' && ctx && !overlapsHD(ctx, R)) {
    return block('Nothing to sync: drop each stickcam or DVR clip roughly over its HD footage first.');
  }
  const notes = [];                           // heads-ups: Start stays on
  of('hd').forEach(([g]) => {
    if (g.noaudio) notes.push(`${plural(g.noaudio, 'HD clip')} (${g.name}) ${g.noaudio === 1 ? 'has' : 'have'} no sound track ` +
      '(stabilised exports?): the props can\'t be heard, so those flights are matched by clock and motion only.');
  });
  of('stick').forEach(([g]) => {
    if (g.noaudio) notes.push(`${plural(g.noaudio, 'stickcam clip')} ${g.noaudio === 1 ? 'has' : 'have'} no sound track: ` +
      `${g.noaudio === 1 ? 'it' : 'they'} can't be lined up.`);
  });
  return { why: '', fix, note: notes.join(' ') };
}
function readyCheck() {
  const c = startCheck();
  if (c.openPip && !pipUi.open && !prog.running && typeof drawPip === 'function') { pipUi.open = true; drawPip(); }
  const roles = Object.values(rolesNow());
  $('camgo').disabled = prog.running || !roles.length || !!c.why;
  $('camgo').title = !roles.length ? EMPTY_MSG : c.why || '';
  const R_ = rolesNow(), cnt = { dvr: 0, hd: 0, stick: 0 };
  cams.groups.forEach((g) => { if (cnt[R_[g.key]] !== undefined) cnt[R_[g.key]] += g.clips; });
  const have = [['dvr', 'DVR'], ['hd', 'HD'], ['stick', 'stickcam']].filter(([k]) => cnt[k]).map(([k, n]) => `${cnt[k]} ${n}`);
  const listed = have.length > 1 ? have.slice(0, -1).join(', ') + ' and ' + have[have.length - 1] : have.join('');
  $('ready').innerHTML = prog.running ? '' : !roles.length ? esc(EMPTY_MSG) : c.why ? ''
    : `<b>Ready</b> · ${esc(listed)} clip${have.length === 1 && (cnt.dvr + cnt.hd + cnt.stick) === 1 ? '' : 's'}`;
  const text = c.why || c.note || '';
  $('camwhy').innerHTML = text ? `<div class="bwhy${c.why ? '' : ' note'}">${c.why ? WARN_SVG : INFO_SVG}<span>${esc(text)}</span></div>` : '';
  document.querySelectorAll('#camlist .fixme').forEach((el) => el.classList.remove('fixme'));
  if (!prog.running) {
    (c.fix || []).forEach((f) => {
      const el = document.querySelector(f.startsWith('snd') ? `#camlist button.snd[data-k="${f.slice(3)}"]`
        : f.startsWith('mode') ? `#pipbox select.mode[data-kind="${f.slice(4)}"]`       // a PiP row's layout
        : `#camlist select[data-k="${f.slice(3)}"]`);
      if (el) el.classList.add('fixme');
    });
  }
}
function drawPicker() {
  if (!cams.groups.length) {
    $('camlist').innerHTML = `<div class="empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round"><path d="M4 4l7 16 2.5-6.5L20 11z"/></svg><div><b>${esc(cams.note || EMPTY_MSG)}</b>
      <span>The cameras in the selection show up here.</span></div></div>`;
  } else {
    const roles = rolesNow();
    $('camlist').innerHTML = cams.groups.map((g, k) => {
      const role = roles[g.key];
      return `<div class="cam"><span class="nm"><b>${esc(g.name)}</b>
      <span class="sub">${g.clips} clip${g.clips === 1 ? '' : 's'} · ${esc(g.formats.join(', '))}</span>
      <span class="why" title="The folder${g.folders.length === 1 ? '' : 's'} these clips are in">${ICON_FOLDER}${esc(g.folders.join(', '))}${g.known ? '' : ' · <i>new camera</i>'}</span></span>
      ${['hd', 'dvr', 'stick'].includes(role) ? `<button class="snd ico${audioKept(g.key) ? '' : ' off'}" data-k="${k}"${prog.running ? ' disabled' : ''}
        title="${audioKept(g.key) ? "Sound kept in the timeline: click to take it out" : "Sound removed from the timeline: click to keep it"}">` +
        `${audioKept(g.key) ? ICON_SPK : ICON_MUTE}</button>` : ''}
      <select class="role ${role || 'none'}" data-k="${k}"${prog.running ? ' disabled' : ''}>` +
      (role ? '' : '<option value="" selected disabled>Choose…</option>') +
      ROLE_OPTS.map(([v, t]) => `<option value="${v}"${v === role ? ' selected' : ''}>${t}</option>`).join('') +
      `</select></div>`;
    }).join('');
    $('camlist').querySelectorAll('select').forEach((s) => s.addEventListener('change', () => {
      s.className = 'role ' + s.value;
      cams.chosen[cams.groups[Number(s.dataset.k)].key] = s.value;
      drawPicker();                            // the Audio button follows the DVR role
    }));
    $('camlist').querySelectorAll('button.snd').forEach((b) => b.addEventListener('click', () => {
      const key = cams.groups[Number(b.dataset.k)].key;
      pipSet.audio[key] = !audioKept(key);
      savePip();
      drawPicker();
    }));
  }
  if (typeof drawPip === 'function') drawPip();
  readyCheck();                               // after the PiP box: its rows can be what's outlined
}
// still images (logos, title cards): never part of a run, and left where they are in the timeline
const IMAGE_RE = '\\.(png|jpe?g|tiff?|psd|bmp|gif|webp|exr|dpx)$';
const isImage = (p) => new RegExp(IMAGE_RE, 'i').test(p || '');
// the files whose cameras matter for the picked action: the selection (Sync: and the clips it overlaps)
async function collect() {
  const seq = await readSequence(true);
  const video = seq.clips.filter((c) => c.kind === 'video' && c.path && !isImage(c.path));
  const sel = video.filter((c) => c.selected);
  const files = action === 'sync'
    ? video.filter((c) => sel.some((s) => Math.min(s.end, c.end) > Math.max(s.start, c.start)))
    : sel;
  return { seq, paths: sel.length ? [...new Set(files.map((c) => c.path))] : [], nsel: sel.length, sel, video };
}
// re-read the cameras when the selection changed (checked every 1.5 s), or right away (force)
async function refreshCams(force) {
  if (prog.running || document.hidden) return;
  if (cams.busy) { if (force) cams.again = true; return; }
  cams.busy = true;
  let changed = false;                       // redraw only then (a redraw would cut a drag or a width being typed)
  try {
    const sig = String(await evalES('fpv_selSig()', true));
    if (!force && sig === cams.sig) return;
    changed = true;
    cams.sig = sig;
    const c = await collect();
    const r = c.paths.length ? await runPython({ mode: 'cameras', paths: c.paths, dvr: cfg.dvr }) : { groups: [] };
    if (r.error) throw new Error(r.error);
    Object.assign(cams, { groups: r.groups, ctx: c, note: '' });
  } catch (e) {
    changed = true;
    logLine('cameras: ' + e.message);
    Object.assign(cams, { groups: [], ctx: null, sig: null,
      note: /sequence/i.test(e.message) ? 'Open a sequence, then select the clips in the timeline.' : '' });
  } finally {
    cams.busy = false;
    if (changed) drawPicker();
    if (cams.again) { cams.again = false; refreshCams(true); }
    else if (cams.startAfter) { cams.startAfter = false; if (!$('camgo').disabled) $('camgo').click(); }
  }
}
setInterval(() => refreshCams(false), 1500);

// ---- PiP Layout: what each camera becomes in the sequence (left as it is, filling or fitting the frame, or a
// width in px at one of 9 spots, dragged in the preview) and its crop on the four sides. One set of settings
// for the PiP Layout action and the tickbox in Match & Sync / Sync, saved next to the panel, with presets:
// named layouts loaded in one go (e.g. "Corner", "Centre big"). Presets keep widths relative to the
// sequence, so a 4K preset works in 1080p; one made for another shape (9:16 in 16:9) says so when loaded.
// (Presets, the Fill / Fit modes and the four-side crop follow Marvv90's pull request #2.)
const SETTINGS_FILE = path.join(APP_DIR, 'panel_settings.json');
const ANCHORS = { tl: [0, 0], tc: [0.5, 0], tr: [1, 0], ml: [0, 0.5], c: [0.5, 0.5], mr: [1, 0.5],
                  bl: [0, 1], bc: [0.5, 1], br: [1, 1] };
const ANCHOR_NAME = { tl: 'Top-left', tc: 'Top-centre', tr: 'Top-right', ml: 'Middle-left', c: 'Centre',
                      mr: 'Middle-right', bl: 'Bottom-left', bc: 'Bottom-centre', br: 'Bottom-right', free: 'Custom' };
const LAY_KINDS = ['hd', 'stick', 'dvr'];                   // listed in this order
const MODES = [['unchanged', 'None'], ['fill', 'Fill frame'], ['fit', 'Fit frame'], ['width', 'Free']];   // Free: placed and sized by hand (its width in px)
const MODE_NAME = Object.fromEntries(MODES);
// width null: the default (DVR: pip.dvr_width px; stickcam: as wide as the DVR; HD: the frame's width);
// crop null: the default (DVR: pip.crop_top / crop_right; the others: none)
const DEFAULT_LAY = { hd: { mode: 'fill', at: 'c', width: null, crop: null },
                      stick: { mode: 'width', at: 'bl', width: null, crop: null },
                      dvr: { mode: 'width', at: 'br', width: null, crop: null } };
const copyOf = (o) => JSON.parse(JSON.stringify(o));
const pipSet = { on: { build: true, sync: true }, audio: {}, lay: copyOf(DEFAULT_LAY), cropOpt: {}, seen: {},
                 presets: {}, preset: { name: 'Default', changed: false } };
try {
  const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')).pip || {};
  ['on', 'audio', 'presets', 'preset', 'cropOpt', 'seen'].forEach((k) => Object.assign(pipSet[k], saved[k] || {}));
  if (saved.lay) LAY_KINDS.forEach((k) => Object.assign(pipSet.lay[k], saved.lay[k] || {}));
  else ['dvr', 'stick'].forEach((k) => {     // settings from before the layouts: a spot and a width
    if (!saved[k]) return;
    Object.assign(pipSet.lay[k], { at: saved[k].at || pipSet.lay[k].at, width: saved[k].width || null });
    if (pipSet.lay[k].at !== DEFAULT_LAY[k].at || pipSet.lay[k].width) pipSet.preset.changed = true;   // not quite Default
  });
} catch (e) {}
const pipUi = { saveAs: false, del: false, msg: '', menu: false };   // the preset bar's state (not saved)
// sound in the timeline, per camera: what you set, else kept for HD and stickcam, removed for the DVR
const audioKept = (key) => (key in pipSet.audio ? pipSet.audio[key] !== false : rolesNow()[key] !== 'dvr');
function savePip() { try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ pip: pipSet }, null, 1)); } catch (e) {} }
const pipCfg = () => Object.assign({ dvr_width: 970, crop_top: 0.6, crop_right: 0, dvr_size_fallback: [1280, 960] }, cfg.pip || {});
// pixel size of the selection's camera with that role; with none selected, the last one seen (remembered, so the
// preview keeps its shapes when the clips are deselected), else a guess
function srcSize(kind) {
  const roles = rolesNow();
  const g = cams.groups.find((x) => roles[x.key] === kind && x.size && x.size[0] && x.size[1]);
  if (g) {
    const was = pipSet.seen[kind];
    if (!was || was[0] !== g.size[0] || was[1] !== g.size[1]) { pipSet.seen[kind] = [g.size[0], g.size[1]]; savePip(); }
    return g.size;
  }
  if (pipSet.seen[kind]) return pipSet.seen[kind];
  return kind === 'dvr' ? pipCfg().dvr_size_fallback : kind === 'hd' ? [3840, 2160] : [1920, 1080];
}
const dvrDefault = () => Math.round(pipCfg().dvr_width);   // the same on-screen width whatever the DVR's resolution
const laid = (kind) => !!pipSet.lay[kind] && pipSet.lay[kind].mode !== 'unchanged';
function cropOf(kind) {                      // { t, r, b, l } in % of the clip
  const c = pipSet.lay[kind].crop;
  if (c) return Object.assign({ t: 0, r: 0, b: 0, l: 0 }, c);
  const pc = pipCfg();
  return kind === 'dvr' ? { t: pc.crop_top, r: pc.crop_right, b: 0, l: 0 } : { t: 0, r: 0, b: 0, l: 0 };
}
function widthOf(kind, W) {                  // on-screen width in px (Width mode), before the crop
  const v = pipSet.lay[kind].width;
  if (v) return v;
  if (kind === 'dvr') return dvrDefault();
  if (kind === 'stick') return pipSet.lay.dvr.mode === 'width' ? widthOf('dvr', W) : dvrDefault();
  return W;
}
// Where a clip of w x h px goes in a W x H frame: the scale (1 = 100 %), the centre x / y (Premiere's
// Position), its size on screen vw x vh, the crop and the visible rectangle vis [left, top, width, height].
// A spot puts the visible part (after the crop) flush with the frame's edges. The preview and Premiere both
// use it.
function placement(kind, w, h, W, H, at) {
  const L = pipSet.lay[kind], mode = L.mode;
  const deg = mode === 'unchanged' ? 0 : Number(L.rot) || 0, q = ((Math.round(deg / 90) % 4) + 4) % 4;
  const W0 = q % 2 ? h : w, H0 = q % 2 ? w : h;            // the clip as it shows, turned
  const c = mode === 'unchanged' ? { t: 0, r: 0, b: 0, l: 0 } : cropOf(kind);
  // Fill / Fit work on what's left after the crop: that part fills / fits the frame exactly (Width: the px are
  // the clip's width before the crop)
  const cs = toScreen(c, q), keepX = Math.max(0.02, 1 - (cs.l + cs.r) / 100), keepY = Math.max(0.02, 1 - (cs.t + cs.b) / 100);
  const sc = mode === 'fill' ? Math.max(W / (W0 * keepX), H / (H0 * keepY))
    : mode === 'width' ? widthOf(kind, W) / W0 : Math.min(W / (W0 * keepX), H / (H0 * keepY));
  const vw = sc * W0, vh = sc * H0;
  // the crop is on the clip's own sides (Premiere crops before it turns the clip): on screen they turn with it
  const own = [c.t / 100 * sc * h, c.r / 100 * sc * w, c.b / 100 * sc * h, c.l / 100 * sc * w];
  const [mT, mR, mB, mL] = [0, 1, 2, 3].map((i) => own[(i - q + 4) % 4]);
  const spot = mode === 'unchanged' ? 'c' : at || L.at;
  const [fx, fy] = ANCHORS[spot] || ANCHORS.c;
  const free = spot === 'free' && L.pos;      // anywhere (Magnet): the visible part's centre is at pos
  const x = free ? L.pos[0] * W + (mR - mL) / 2 : fx === 0 ? vw / 2 - mL : fx === 1 ? W - vw / 2 + mR : W / 2 + (mR - mL) / 2;
  const y = free ? L.pos[1] * H + (mB - mT) / 2 : fy === 0 ? vh / 2 - mT : fy === 1 ? H - vh / 2 + mB : H / 2 + (mB - mT) / 2;
  return { sc, x, y, vw, vh, deg, crop: c, m: [mT, mR, mB, mL],
           vis: [x - vw / 2 + mL, y - vh / 2 + mT, vw - mL - mR, vh - mT - mB] };
}
// ---- presets: { name: { seq: [w, h], lay: { kind: { mode, at, wrel (width / sequence width), crop } } } }
const sameShape = (a, b) => Math.abs(a[0] / a[1] - b[0] / b[1]) < 0.01;
function shapeName([w, h]) {
  const r = w / h, known = [[16 / 9, '16:9'], [9 / 16, '9:16'], [1, '1:1'], [4 / 3, '4:3'], [4 / 5, '4:5'], [21 / 9, '21:9']];
  const k = known.find(([v]) => Math.abs(v - r) < 0.01);
  return k ? k[1] : `${w}×${h}`;
}
function presetFrom(W, H) {
  return { seq: [W, H], lay: Object.fromEntries(LAY_KINDS.map((k) => {
    const L = pipSet.lay[k];
    return [k, { mode: L.mode, at: L.at, pos: L.at === 'free' && L.pos ? L.pos.slice() : null,
                 wrel: L.width ? L.width / W : null, crop: L.crop ? copyOf(L.crop) : null,
                 rot: L.rot === undefined ? null : L.rot }];
  })) };
}
function presetLay(name, W) {                  // the layout a preset gives on a sequence W px wide (null: no such preset)
  const p = pipSet.presets[name];
  if (name !== 'Default' && !p) return null;
  return Object.fromEntries(LAY_KINDS.map((k) => {
    const q = p ? p.lay[k] || DEFAULT_LAY[k] : DEFAULT_LAY[k];
    return [k, { mode: q.mode, at: q.at, pos: q.pos ? q.pos.slice() : null, width: q.wrel ? Math.round(q.wrel * W) : q.width || null,
                 crop: q.crop ? copyOf(q.crop) : null, rot: q.rot === undefined ? null : q.rot }];
  }));
}
function loadPreset(name, W) {
  const lay = presetLay(name, W);
  if (!lay) return;
  LAY_KINDS.forEach((k) => { pipSet.lay[k] = lay[k]; });
  pipSet.preset = { name, changed: false };
}
// "(modified)" is worked out, not remembered: put a box back where it was and the preset is itself again
function presetChanged(W, H) {
  const lay = pipSet.preset.name && presetLay(pipSet.preset.name, W);
  if (!lay) return false;
  H = H || Math.round(W * 9 / 16);
  // what a camera looks like with layout L: where its visible part is, its crop and its turn (None: nothing)
  const look = (kind, L) => {
    if (!L || L.mode === 'unchanged') return null;
    const keep = pipSet.lay[kind];
    pipSet.lay[kind] = L;
    try {
      const [w, h] = srcSize(kind), p = placement(kind, w, h, W, H);
      return { mode: L.mode, rot: Number(L.rot) || 0, vis: p.vis, crop: cropOf(kind) };
    } finally { pipSet.lay[kind] = keep; }
  };
  // the same to the eye: snapping rounds edges to whole px and trims a Fit frame crop by hundredths of a %, so a box
  // moved away and back is the preset again, not "(modified)"
  const same = (a, b) => (!a || !b ? a === b : a.mode === b.mode && a.rot === b.rot &&
    a.vis.every((v, i) => Math.abs(v - b.vis[i]) <= 1.5) && ['t', 'r', 'b', 'l'].every((f) => Math.abs(a.crop[f] - b.crop[f]) <= 0.25));
  return LAY_KINDS.some((kd) => !same(look(kd, pipSet.lay[kd]), look(kd, lay[kd])));
}
// ---- stills of each camera's footage, for the Crop & rotate popup (taken with ffmpeg when it opens, cached in
// the temp folder)
const STILL_DIR = path.join(os.tmpdir(), 'fpvsync-stills');
const STILL_AT = [0.2, 0.4, 0.6, 0.8];          // where in a clip the stills are taken ("another frame" steps on)
const stills = {};                              // clip path -> file URL, 'loading', or null (couldn't)
function probeDuration(p) {
  return new Promise((res) => cp.execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', p],
    { windowsHide: true }, (e, out) => res(e ? 0 : Number(String(out).trim()) || 0)));
}
function grabStill(p, t) {                      // a JPEG of the clip at t s (cached), or null
  return new Promise((res) => {
    try { fs.mkdirSync(STILL_DIR, { recursive: true }); } catch (e) {}
    const out = path.join(STILL_DIR, `${base(p).replace(/[^\w.-]/g, '_')}_${fs.existsSync(p) ? fs.statSync(p).size : 0}_${Math.round(t * 10)}.jpg`);
    if (fs.existsSync(out)) return res(out);
    cp.execFile('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(2), '-i', p, '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '3', out],
      { windowsHide: true }, (e) => res(!e && fs.existsSync(out) ? out : null));
  });
}
const fileUrl = (f) => 'file:///' + f.replace(/\\/g, '/');
function cameraPaths(kind) {                    // the selection's clips of the camera(s) with that role
  const roles = rolesNow();
  return cams.groups.filter((g) => roles[g.key] === kind).flatMap((g) => g.paths || []);
}
// the crop on screen (as the clip shows, turned) <-> on the clip's own sides (what Premiere's Crop gets)
const toScreen = (c, q) => { const o = [c.t, c.r, c.b, c.l], s = [0, 1, 2, 3].map((i) => o[(i - q + 4) % 4]); return { t: s[0], r: s[1], b: s[2], l: s[3] }; };
const toOwn = (c, q) => { const s = [c.t, c.r, c.b, c.l], o = [0, 1, 2, 3].map((j) => s[(j + q) % 4]); return { t: o[0], r: o[1], b: o[2], l: o[3] }; };
function crSummary(kind) {                      // what the Crop & rotate button says
  const L = pipSet.lay[kind], parts = [];
  if (L.crop) parts.push('Crop');
  if (Number(L.rot)) parts.push(`${L.rot}°`);
  return parts.join(' · ');
}
let pipMenuClose = false;
// which side of a visible rectangle [l, t, w, h] spans the whole frame: 'w' (as wide: only its top and bottom can
// move), 'h' (as tall: its left and right), or null
let fullSide = () => null;
function drawPip() {
  const box = $('pipbox');
  const noSel = !cams.groups.length;          // nothing selected: still there, to set up the next runs
  const tick = action !== 'place';
  const on = !tick || pipSet.on[action];
  const seq = cams.ctx && cams.ctx.seq;
  const SW = (seq && seq.width) || 1920, SH = (seq && seq.height) || 1080;
  const PW = 236, PH = Math.round(PW * SH / SW), k = PW / SW;
  fullSide = (v) => (Math.abs(v[2] - SW) < 1 ? 'w' : Math.abs(v[3] - SH) < 1 ? 'h' : null);
  const roles = Object.values(rolesNow()), here = (kind) => noSel || roles.includes(kind);
  const dis = prog.running ? ' disabled' : '';
  if (action !== 'place' && !pipUi.open) {
    if (pipSet.preset.name) pipSet.preset.changed = presetChanged(SW, SH);
    const P0 = pipSet.preset;
    const parts = LAY_KINDS.filter((kd) => here(kd) && laid(kd)).map((kd) => {
      const L = pipSet.lay[kd], cs = crSummary(kd).toLowerCase(), at = ANCHOR_NAME[L.at].toLowerCase();
      return `${ROLE_NAME[kd]} ${L.mode === 'fill' ? 'fill frame' : L.mode === 'fit' ? 'fit, ' + at : at}${cs ? ', ' + cs : ''}`;
    });
    const sum = on ? `· preset <b>${esc(P0.name || 'not saved')}${P0.changed ? ' (modified)' : ''}</b>` +
      (parts.length ? ' · ' + esc(parts.join(' · ')) : '') : '· off';
    box.className = 'pipbox folded';           // the line is the frame (no second box around it)
    box.innerHTML = `<div class="pfold"><label><input type="checkbox" id="pipon"${on ? ' checked' : ''}${dis}>PiP Layout</label>` +
      `<span class="ps" title="${esc(sum.replace(/<[^>]+>/g, ''))}">${sum}</span><button class="pb" id="pipedit"${dis || (on ? "" : " disabled title=\"Tick PiP Layout to edit it\"")}>Edit ▾</button></div>`;
    $('pipon').addEventListener('change', (e) => { pipSet.on[action] = e.target.checked; savePip(); drawPip(); readyCheck(); });
    $('pipedit').addEventListener('click', () => { pipUi.open = true; drawPip(); });
    return;
  }
  // header: the tickbox, the preset in use ("(modified)" once edited), Save when there's something to save, ⋯ menu
  if (pipSet.preset.name) pipSet.preset.changed = presetChanged(SW, SH);
  const P = pipSet.preset, names = Object.keys(pipSet.presets).sort((a, b) => a.localeCompare(b));
  const named = P.name && P.name !== 'Default';
  const optLabel = (n) => esc(n) + (pipSet.presets[n] && !sameShape(pipSet.presets[n].seq, [SW, SH])
    ? ` (${shapeName(pipSet.presets[n].seq)})` : '') + (n === P.name && P.changed ? ' (modified)' : '');
  const menu = pipUi.menu ? '<div class="pmenu">' +
    '<a data-m="saveas">Save as…</a>' + (named ? '<a data-m="rename">Rename…</a><i class="sep"></i>' +
    `<a data-m="delete" class="red">${pipUi.del ? `Click again to delete “${esc(P.name)}”` : `Delete “${esc(P.name)}”`}</a>` : '') +
    '</div>' : '';
  const presetCtl = pipUi.saveAs
    ? `<input id="prename" class="prename" placeholder="${pipUi.saveAs === 'rename' ? 'New name' : 'Name, e.g. Corner'}" value="${
        pipUi.saveAs === 'rename' ? esc(P.name) : ''}"${dis}><button class="pb pri" id="preok"${dis}>${pipUi.saveAs === 'rename' ? 'Rename' : 'Save'}</button>` +
      '<button class="pb" id="precancel">Cancel</button>'
    : `<select id="prepick" title="Preset"${dis}>` + (P.name ? '' : '<option value="" selected disabled>Not saved</option>') +
      ['Default', ...names].map((n) => `<option value="${esc(n)}"${n === P.name ? ' selected' : ''}>${optLabel(n)}</option>`).join('') +
      '</select>' + (named && P.changed ? `<button class="pb pri" id="presave" title="Keep these changes in “${esc(P.name)}”"${dis}>Save</button>` : '') +
      `<button class="pb more" id="premenu" title="Save as, rename, delete"${dis}>⋯</button>${menu}`;
  const head = `<div class="phead">` + (tick ? `<label><input type="checkbox" id="pipon"${on ? ' checked' : ''}${dis}>PiP Layout</label>`
    : '<span class="ptitle">PiP Layout</span>') + `<div class="pre">${presetCtl}</div>` +
    (action !== 'place' ? `<button class="pb fold" id="pipfold" title="Fold to one line">▴</button>` : '') + '</div>';
  const ap = pipSet.presets[P.name];
  const warn = ap && !sameShape(ap.seq, [SW, SH])
    ? `“${P.name}” was made for a ${shapeName(ap.seq)} sequence and this one is ${shapeName([SW, SH])}: sizes and spots may look off.` : '';
  // one line per camera: what it becomes, its width and spot, and Crop & rotate (says what's set)
  const rows = LAY_KINDS.map((kind) => {
    const L = pipSet.lay[kind], off = !here(kind), un = L.mode === 'unchanged';
    const [sw0, sh0] = srcSize(kind), p = placement(kind, sw0, sh0, SW, SH), sum = un ? '' : crSummary(kind);
    return `<div class="crow lay${off ? ' off' : ''}"${off ? ' title="Not in this selection: set it up for later runs"' : ''}><div class="l1"><span class="who"><span class="sw ${kind}"></span>${ROLE_NAME[kind]}</span>` +
      `<select class="mode" data-kind="${kind}"${dis}>` +
      MODES.map(([v, t]) => `<option value="${v}"${v === L.mode ? ' selected' : ''}>${t}</option>`).join('') + '</select>' +
      (L.mode === 'width' ? `<span class="num" title="Width in px: type it, or drag a corner of the box in the preview"><em>width</em>` +
        `<input class="w" data-kind="${kind}" value="${Math.round(p.vw)}"${dis}><em>px</em></span>` : '') +

      `<button class="crbtn${sum ? ' on' : ''}" data-kind="${kind}" title="${un ? 'Choose a layout for this camera to crop or turn it'
        : 'Crop and turn this camera on a still of its footage'}"${dis || (un ? ' disabled' : '')}>${ICON_CROP}<span>${sum || 'Crop & rotate'}</span></button>` +
      '</div></div>';
  });
  const rect = (kind, at) => {                // the visible part of a box in the preview
    const [sw0, sh0] = srcSize(kind);
    return placement(kind, sw0, sh0, SW, SH, at).vis.map((v) => v * k);
  };
  // the preview: each camera's visible part, where and how big it will be (turned)
  const boxes = LAY_KINDS.filter((kind) => laid(kind)).map((kind) => {     // HD first: it lies underneath; None: no box
    const [sw0, sh0] = srcSize(kind), p = placement(kind, sw0, sh0, SW, SH);
    const [l, t, w, h] = p.vis.map((v) => v * k), off = !here(kind), fixed = !laid(kind), L = pipSet.lay[kind];
    const fa = L.mode === 'fit' ? fullSide(p.vis) : null;
    const hs = fixed || prog.running ? [] : L.mode === 'width' ? ['tl', 'tr', 'bl', 'br'] : fa === 'w' ? ['t', 'b'] : fa === 'h' ? ['l', 'r'] : [];
    return `<div class="pip ${kind}${off ? ' off' : ''}${fixed ? ' fixed' : ''}" data-kind="${kind}" ` +
      `style="left:${l}px;top:${t}px;width:${w}px;height:${h}px"><span>` +           // just the name: the dashed edge says
      `${{ hd: 'HD', dvr: 'DVR', stick: 'Stick' }[kind]}</span>` +                     // "not in selection", its row the turn
      hs.map((x) => `<i class="hd_ h-${x}" data-h="${x}"></i>`).join('') + '</div>';
  });
  // opened with Edit while PiP is off: the settings show (dimmed) so they can be set up before ticking it
  box.className = 'pipbox' + (tick ? (on ? '' : ' offopen') : ' plain');
  box.innerHTML = head + '<div class="body">' +
    (warn ? `<div class="pipwarn">${WARN_SVG}<span>${esc(warn)}</span></div>` : '') +
    `<div class="pipgrid"><div class="piprows">${rows.join('')}</div>` +
    `<div class="pcol"><div class="preview" id="pipprev" title="Drag a box to move it, a corner or a side to resize it: it snaps to the frame and the other cameras (hold Alt to place it freely)" style="width:${PW}px;height:${PH}px">${boxes.join('')}</div>` +
    `<div class="pipnote" id="pipnote">${esc(pipUi.msg || `${SW}×${SH}`)}</div></div></div>` +
    (noSel ? '<div class="pipnote">Nothing selected: set the layout up for your next runs.</div>' : '') + '</div>';
  pipUi.msg = '';
  if ($('pipfold')) $('pipfold').addEventListener('click', () => { pipUi.open = false; drawPip(); });
  if (tick) $('pipon').addEventListener('change', (e) => { pipSet.on[action] = e.target.checked; if (!e.target.checked) pipUi.open = false; savePip(); drawPip(); readyCheck(); });
  const edited = () => {                      // a change by hand: the preset in use is "(modified)"
    if (pipSet.preset.name) pipSet.preset.changed = true;
    pipUi.del = false;
    savePip(); drawPip(); readyCheck();
  };
  box.querySelectorAll('select.mode').forEach((s) => s.addEventListener('change', () => {
    pipSet.lay[s.dataset.kind].mode = s.value;
    edited();
  }));
  box.querySelectorAll('input.w').forEach((inp) => inp.addEventListener('change', () => {
    const v = Math.round(Number(String(inp.value).replace(',', '.'))), kind = inp.dataset.kind;
    if (v > 0) pipSet.lay[kind].width = kind === 'dvr' && v === dvrDefault() ? null : v;   // the default stays "default"
    edited();
  }));
  box.querySelectorAll('button.crbtn').forEach((b) => b.addEventListener('click', () => openCropEditor(b.dataset.kind)));
  // presets
  const say = (m) => { pipUi.msg = m; pipUi.menu = false; savePip(); drawPip(); readyCheck(); };
  if (pipUi.saveAs) {
    const ok = () => {
      const name = $('prename').value.trim();
      if (!name) return say('Type a name for the preset first.');
      if (name.toLowerCase() === 'default') return say('“Default” is built in: pick another name.');
      if (pipUi.saveAs === 'rename') {
        const old = P.name;
        if (name !== old) {
          pipSet.presets[name] = pipSet.presets[old];
          delete pipSet.presets[old];
          pipSet.preset.name = name;
        }
        pipUi.saveAs = false;
        return say(`Renamed to “${name}”.`);
      }
      const had = !!pipSet.presets[name];
      pipSet.presets[name] = presetFrom(SW, SH);
      pipSet.preset = { name, changed: false };
      pipUi.saveAs = false;
      say(had ? `Preset “${name}” replaced.` : `Saved as “${name}”.`);
    };
    $('preok').addEventListener('click', ok);
    $('precancel').addEventListener('click', () => { pipUi.saveAs = false; drawPip(); });
    $('prename').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') ok();
      if (e.key === 'Escape') { pipUi.saveAs = false; drawPip(); }
    });
    $('prename').focus();
  } else {
    $('prepick').addEventListener('change', (e) => {
      loadPreset(e.target.value, SW);
      pipUi.del = false;
      say(`Preset “${e.target.value}” loaded.`);
    });
    if ($('presave')) $('presave').addEventListener('click', () => {
      pipSet.presets[P.name] = presetFrom(SW, SH);
      pipSet.preset.changed = false;
      say(`Saved in “${P.name}”.`);
    });
    $('premenu').addEventListener('click', (e) => { e.stopPropagation(); pipUi.menu = !pipUi.menu; pipUi.del = false; drawPip(); });
    box.querySelectorAll('.pmenu a').forEach((a) => a.addEventListener('click', (e) => {
      e.stopPropagation();
      const m = a.dataset.m;
      if (m === 'saveas' || m === 'rename') { pipUi.saveAs = m === 'rename' ? 'rename' : 'new'; pipUi.menu = false; drawPip(); return; }
      if (m === 'delete') {
        if (!pipUi.del) { pipUi.del = true; drawPip(); return; }     // asks once more
        const name = P.name;
        delete pipSet.presets[name];
        pipSet.preset = { name: '', changed: false };                // the layout stays, under no name
        pipUi.del = false;
        say(`Preset “${name}” deleted.`);
      }
    }));
  }
  if (!pipMenuClose) {                          // a click anywhere else closes the ⋯ menu
    pipMenuClose = true;
    document.addEventListener('click', (e) => {
      if (pipUi.menu && !e.target.closest('.pmenu, #premenu')) { pipUi.menu = false; pipUi.del = false; drawPip(); }
    });
  }
  // Drag a box to move it, a handle to resize it: anywhere, snapping to the frame's edges and centre lines and to
  // the other cameras' edges and centres (hold Alt: no snapping).
  // Resizing keeps what the box is lined up with: centred, it grows from its centre on that axis; touching an
  // edge of the frame, that edge stays; else the side opposite the one pulled stays. Fit frame: the clip spans the
  // frame one way, so only its other two sides move, cropping the clip by the same amount on both of its sides (its
  // picture stays centred). Fill frame: the 9 spots.
  const prev = $('pipprev'), SNAP = 6 / k;     // 6 preview px, in sequence px
  const visOf = (kind) => { const [sw0, sh0] = srcSize(kind); return placement(kind, sw0, sh0, SW, SH).vis; };
  // What a box snaps to. Its edges: the frame's edges and centre lines and the other boxes' edges (xs / ys); its
  // centre: the frame's centre lines and the other boxes' centres (cxs / cys). An edge never snaps to a centre or
  // the other way round: each pairing is a position of its own a few px away, and those flickered near a spot.
  const targets = (kind) => {
    const xs = [0, SW / 2, SW], ys = [0, SH / 2, SH], cxs = [SW / 2], cys = [SH / 2];
    LAY_KINDS.forEach((o) => {
      if (o === kind || !laid(o)) return;          // every box, dashed (not in the selection) too; None has none
      const [l, t, w, h] = visOf(o);
      xs.push(l, l + w); ys.push(t, t + h); cxs.push(l + w / 2); cys.push(t + h / 2);
    });
    // where the preset in use has this camera: moved or resized back near it, it locks onto it exactly (and the
    // preset is itself again, not "(modified)")
    const P = pipSet.preset.name ? presetLay(pipSet.preset.name, SW) : null, L = pipSet.lay[kind];
    const own = { x: [], y: [], cx: [], cy: [] };
    if (P && P[kind] && P[kind].mode === L.mode && L.mode !== 'unchanged') {
      pipSet.lay[kind] = P[kind];
      try {
        const [l, t, w, h] = visOf(kind);
        own.x = [l, l + w]; own.y = [t, t + h]; own.cx = [l + w / 2]; own.cy = [t + h / 2];
        xs.push(l, l + w); ys.push(t, t + h); cxs.push(l + w / 2); cys.push(t + h / 2);
      } finally { pipSet.lay[kind] = L; }
    }
    return { xs, ys, cxs, cys, own };
  };
  // The snap for one axis: edges = the box's [start, centre, end], each [value, offset to apply]; ts: the edge
  // targets, cs: the centre ones. { d, at: [targets], hold: [[edge, target]] } or null. An edge in reach wins over
  // the centre (one position near a corner, wherever the box was grabbed). Snaps landing within 2 px of each other
  // are one position (a box that fits a gap: its top and bottom both hold): it goes by the first edge (top / left),
  // and every edge that holds there gets its guide. The preset's own spot (oe / oc: its edges / centre) is a
  // target only where nothing real (the frame, another camera) is in reach a different way: it never pulls a box
  // off a real edge, a gap or a centre line.
  // t is the preset's own spot only (no real target there too)
  const only = (t, list, os) => os.some((o) => Math.abs(o - t) < 1e-6) && list.filter((x) => Math.abs(x - t) < 1e-6).length === 1;
  // a resize's snap, from the targets in reach ({ d, t, dir, own }): the closest real one; the preset's own spot
  // only when nothing real is in reach, or where it is the same position as the real one (then exactly as saved)
  const pickSize = (cands) => {
    if (!cands.length) return null;
    const min = (a) => a.reduce((x, y) => (y.d < x.d ? y : x)), real = cands.filter((c) => !c.own);
    if (!real.length) return min(cands);
    const rb = min(real), near = cands.filter((c) => c.own && c.dir === rb.dir && Math.abs(c.t - rb.t) <= 2);
    return near.length ? min(near) : rb;
  };
  const nearest = (edges, ts, cs, oe = [], oc = []) => {
    let all = [];
    edges.forEach(([e, f], i) => (i === 1 ? cs : ts).forEach((t) => {
      const dist = Math.abs(t - e);
      if (dist <= SNAP) all.push({ i, dist, d: f(t), t, own: i === 1 ? only(t, cs, oc) : only(t, ts, oe) });
    }));
    if (all.some((c) => c.i !== 1)) all = all.filter((c) => c.i !== 1);
    const real = all.filter((c) => !c.own);
    if (real.length) {                         // the preset's spot only where it is the same position as a real one
      const rb = real.reduce((a, b) => (b.dist < a.dist ? b : a));
      all = all.filter((c) => !c.own || Math.abs(c.d - rb.d) <= 2);
    }
    if (!all.length) return null;
    const best = all.reduce((a, b) => (b.dist < a.dist ? b : a));
    const same = all.filter((c) => Math.abs(c.d - best.d) <= 2);
    const pick = same.reduce((a, b) => (b.i < a.i || (b.i === a.i && b.dist < a.dist) ? b : a));
    // where it lands, every target an edge meets holds and shows its guide, in reach or not (the same spot always
    // shows the same guides); centre lines only when it went by its centre
    const hold = [];
    edges.forEach(([e], i) => {
      if ((i === 1) !== (pick.i === 1)) return;
      (i === 1 ? cs : ts).forEach((t) => { if (Math.abs(t - (e + pick.d)) <= 2) hold.push([i, t]); });
    });
    return { d: pick.d, at: [...new Set(hold.map(([, t]) => t))], hold };
  };
  const clear = () => prev.querySelectorAll('.guide, .snap, .ghost, .sz').forEach((g) => g.remove());
  const guide = (dir, v) => {
    const g = document.createElement('div');
    g.className = 'guide ' + dir;
    // on the last pixel inside at the frame's right / bottom edge (one past it would be clipped)
    g.style[dir === 'v' ? 'left' : 'top'] = `${Math.max(0, Math.min(v * k, (dir === 'v' ? PW : PH) - 1))}px`;
    prev.appendChild(g);
  };
  const tag = (el, txt) => {
    const s = document.createElement('div');
    s.className = 'sz'; s.textContent = txt;
    s.style.left = `${el.offsetLeft + 3}px`; s.style.top = `${el.offsetTop + 3}px`;
    prev.appendChild(s);
  };
  const show = (el, kind) => {
    const [l, t, w, h] = visOf(kind).map((v) => v * k);
    Object.assign(el.style, { left: `${l}px`, top: `${t}px`, width: `${w}px`, height: `${h}px` });
  };
  // a free box that lands exactly on one of the 9 spots takes its name
  const settle = (kind) => {
    const L = pipSet.lay[kind];
    if (L.at !== 'free') return;
    const v = visOf(kind);
    for (const at of Object.keys(ANCHORS)) {
      L.at = at;
      if (visOf(kind).every((x, i) => Math.abs(x - v[i]) < 0.5)) { delete L.pos; return; }
    }
    L.at = 'free';
  };
  const drag = (move, up) => {
    const stop = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', stop); clear(); up(); };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', stop);
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const snapshot = (L) => [L.at, L.pos || null, L.width || null, L.crop || null];
  const finish = (kind, before) => {
    settle(kind);
    if (!same(before, snapshot(pipSet.lay[kind]))) edited(); else drawPip();
  };
  // Fill frame: the 9 spots (it follows the mouse, the nearest spot lights up, and it lands there on release)
  const spotMove = (el, kind, e) => {
    const x0 = e.clientX, y0 = e.clientY, l0 = el.offsetLeft, t0 = el.offsetTop, before = snapshot(pipSet.lay[kind]);
    const rect = (at) => { const [sw0, sh0] = srcSize(kind); return placement(kind, sw0, sh0, SW, SH, at).vis.map((v) => v * k); };
    let best = pipSet.lay[kind].at in ANCHORS ? pipSet.lay[kind].at : 'c';
    const move = (ev) => {
      clear();
      const ghost = document.createElement('div');
      ghost.className = 'ghost';
      prev.appendChild(ghost);
      Object.keys(ANCHORS).forEach((at) => {
        const d = document.createElement('div'), [fx, fy] = ANCHORS[at];
        d.className = 'snap' + (at === best ? ' on' : '');
        d.style.left = `${fx * PW}px`; d.style.top = `${fy * PH}px`;
        prev.appendChild(d);
      });
      const l = l0 + ev.clientX - x0, t = t0 + ev.clientY - y0;
      el.style.left = `${l}px`; el.style.top = `${t}px`;
      best = Object.keys(ANCHORS).reduce((b, at) => {
        const [al, aT] = rect(at), [bl_, bt] = rect(b);
        return Math.hypot(al - l, aT - t) < Math.hypot(bl_ - l, bt - t) ? at : b;
      }, best);
      const [gl, gt, gw, gh] = rect(best);
      Object.assign(ghost.style, { left: `${gl}px`, top: `${gt}px`, width: `${gw}px`, height: `${gh}px` });
      prev.querySelectorAll('.snap').forEach((d, i) => d.classList.toggle('on', Object.keys(ANCHORS)[i] === best));
    };
    drag(move, () => { pipSet.lay[kind].at = best; delete pipSet.lay[kind].pos; finish(kind, before); });
    move(e);
  };
  // anywhere, its edges and centre held by the frame's and the other cameras'
  // Snapped edges cover their target with no gap in the render: an edge meeting another box or a frame edge on a
  // fraction of a pixel leaves a faint line of background there. So a start edge goes to the pixel at or before
  // its target, an end edge to the pixel at or after it, and a box that fits a gap (both edges hold) grows by up
  // to a pixel to cover it: neighbours overlap by under a pixel instead.
  // own: the preset's own edges for this camera, where it goes back exactly as saved (no rounding, not a gap)
  const cover = (s_, lo, len, own) => {      // [new start, new length] on one axis, or null (no edge held)
    if (!s_) return null;
    const isOwn = (t) => own.some((o) => Math.abs(o - t) < 1e-6);
    const st0 = s_.hold.filter(([i]) => i === 0).map(([, t]) => t), en0 = s_.hold.filter(([i]) => i === 2).map(([, t]) => t);
    const st = st0.filter((t) => !isOwn(t)), en = en0.filter((t) => !isOwn(t));
    if (!st.length && !en.length) {             // back on its saved spot only
      if (st0.length) return [st0[0], len, false, 'start'];
      if (en0.length) return [en0[0] - len, len, false, 'end'];
      return null;
    }
    if (st.length && en.length) {
      const a = Math.floor(Math.min(...st) + 1e-6), b = Math.ceil(Math.max(...en) - 1e-6);
      return [a, b - a, true];                 // the gap: grown to it if smaller, centred on it either way
    }
    if (st.length) return [Math.floor(Math.min(...st) + 1e-6), len, false, 'start'];
    if (en.length) return [Math.ceil(Math.max(...en) - 1e-6) - len, len, false, 'end'];
    return null;                                // the centre only
  };
  // anywhere, its edges and centre held by the frame's and the other cameras'
  const freeMove = (el, kind, e) => {
    const L = pipSet.lay[kind], before = snapshot(L), v0 = visOf(kind), T = targets(kind);
    // a box as wide (tall) as the frame only slides the other way: no snapping or guides across
    const lockX = v0[2] >= SW - 1, lockY = v0[3] >= SH - 1;
    const x0 = e.clientX, y0 = e.clientY, [, , w, h] = v0;
    const wb = widthOf(kind, SW), crop0 = L.crop ? copyOf(L.crop) : null;
    const [sw0, sh0] = srcSize(kind), p0 = placement(kind, sw0, sh0, SW, SH);
    const q = ((Math.round((Number(L.rot) || 0) / 90) % 4) + 4) % 4, cs0 = toScreen(cropOf(kind), q);
    const move = (ev) => {
      clear();
      L.width = before[2]; L.crop = crop0 ? copyOf(crop0) : null;   // as it was: a fit below may grow it
      let l = lockX ? v0[0] : v0[0] + (ev.clientX - x0) / k, t = lockY ? v0[1] : v0[1] + (ev.clientY - y0) / k;
      let W_ = w, H_ = h;
      // kept in the frame before snapping: pushed past an edge, it sits on that edge and snaps (guide shown) there
      l = Math.min(Math.max(l, Math.min(0, SW - w)), Math.max(0, SW - w));
      t = Math.min(Math.max(t, Math.min(0, SH - h)), Math.max(0, SH - h));
      if (!ev.altKey) {
        const sx = lockX ? null : nearest([[l, (x) => x - l], [l + w / 2, (x) => x - l - w / 2], [l + w, (x) => x - l - w]], T.xs, T.cxs, T.own.x, T.own.cx);
        const sy = lockY ? null : nearest([[t, (y) => y - t], [t + h / 2, (y) => y - t - h / 2], [t + h, (y) => y - t - h]], T.ys, T.cys, T.own.y, T.own.cy);
        if (sx) { l += sx.d; sx.at.forEach((v) => guide('v', v)); }
        if (sy) { t += sy.d; sy.at.forEach((v) => guide('h', v)); }
        const cx = cover(sx, l, w, T.own.x), cy = cover(sy, t, h, T.own.y);
        const g = Math.max(cx && cx[2] ? cx[1] / w : 1, cy && cy[2] ? cy[1] / h : 1);
        if (g > 1 + 1e-9 && L.mode === 'width') {          // Free: a little wider (its shape kept)
          L.width = Math.ceil(wb * g - 1e-6);
          const g2 = L.width / wb;
          W_ = w * g2; H_ = h * g2;
        } else if (g > 1 + 1e-9 && L.mode === 'fit') {    // Fit frame: a little less crop on its free sides
          const vert = lockX, [a_, b_] = vert ? ['t', 'b'] : ['l', 'r'], full = vert ? p0.vh : p0.vw;
          const need = (vert ? cy : cx)[1], total = Math.max(0, 100 * (1 - need / full)), dl = (total - cs0[a_] - cs0[b_]) / 2;
          let na = Math.max(0, cs0[a_] + dl), nb = Math.max(0, total - na);
          na = Math.max(0, total - nb);
          const fl = (v) => Math.floor(v * 100) / 100;      // rounded down: never less than the gap
          L.crop = toOwn(Object.assign({}, cs0, { [a_]: fl(na), [b_]: fl(nb) }), q);
          const nv = visOf(kind);
          W_ = nv[2]; H_ = nv[3];
        }
        // where each axis starts now: a held edge where cover says, else grown around where it was
        // grown (a gap on the other axis): a held start stays, a held end stays
        if (cx) l = cx[2] ? cx[0] + (cx[1] - W_) / 2 : cx[3] === 'start' ? cx[0] : cx[0] + w - W_;
        else l -= (W_ - w) / 2;
        if (cy) t = cy[2] ? cy[0] + (cy[1] - H_) / 2 : cy[3] === 'start' ? cy[0] : cy[0] + h - H_;
        else t -= (H_ - h) / 2;
      }
      l = Math.min(Math.max(l, Math.min(0, SW - W_)), Math.max(0, SW - W_));   // stays in the frame
      t = Math.min(Math.max(t, Math.min(0, SH - H_)), Math.max(0, SH - H_));
      L.at = 'free'; L.pos = [(l + W_ / 2) / SW, (t + H_ / 2) / SH];
      show(el, kind);
    };
    drag(move, () => finish(kind, before));
  };
  // What stays while a box is resized, on one axis (lo: its start, len: its length, S: the frame's): 0.5 its centre
  // (centred in the frame), 0 its start, 1 its end (touching that edge of the frame), else the side not pulled
  const hold = (lo, len, S, pulledStart) => (Math.abs(lo + len / 2 - S / 2) < 1 ? 0.5 : Math.abs(lo) < 1 ? 0
    : Math.abs(lo + len - S) < 1 ? 1 : pulledStart ? 1 : 0);
  // the new length on an axis for a mouse move of dm (sign: +1 pulling the end side, -1 the start side)
  const grow = (len, fa, dm, sign) => len + (fa === 0.5 ? 2 : 1) * dm * sign;
  // the length that puts the moving edge on target t (null: t isn't on the side that moves)
  const toward = (t, lo, len, fa) => (fa === 0.5 ? 2 * Math.abs(t - (lo + len / 2)) : fa === 0 ? (t > lo ? t - lo : null)
    : (t < lo + len ? lo + len - t : null));
  const centreOf = (lo, len, fa, n) => (fa === 0.5 ? lo + len / 2 : fa === 0 ? lo + n / 2 : lo + len - n / 2);
  // Width: the clip's shape kept; it grows or shrinks as held above
  const resize = (el, kind, e, hn) => {
    const L = pipSet.lay[kind], before = snapshot(L), v0 = visOf(kind), w0 = widthOf(kind, SW);
    const fx = hold(v0[0], v0[2], SW, hn[1] === 'l'), fy = hold(v0[1], v0[3], SH, hn[0] === 't');
    const sx = hn[1] === 'r' ? 1 : -1, sy = hn[0] === 'b' ? 1 : -1;
    const x0 = e.clientX, y0 = e.clientY, T = targets(kind);
    const move = (ev) => {
      clear();
      let f = Math.max(grow(v0[2], fx, (ev.clientX - x0) / k, sx) / v0[2], grow(v0[3], fy, (ev.clientY - y0) / k, sy) / v0[3]), snapped = false;
      if (!ev.altKey) {                         // the size that puts a moving edge on a target, if one is close
        const cands = [];
        [[T.xs, v0[0], v0[2], fx, 'v', T.own.x], [T.ys, v0[1], v0[3], fy, 'h', T.own.y]].forEach(([ts, lo, len, fa, dir, os]) => ts.forEach((t) => {
          const n = toward(t, lo, len, fa);
          if (n === null || n < len * 0.03) return;
          const d = Math.abs(n / len - f) * len / (fa === 0.5 ? 2 : 1);
          if (d <= SNAP) cands.push({ d, fc: n / len, t, dir, own: only(t, ts, os) });
        }));
        const best = pickSize(cands);
        if (best) { f = best.fc; guide(best.dir, best.t); }
        snapped = !!best;
      }
      // snapped: rounded up, so the pulled edge covers its target (no line of background in the render)
      L.width = Math.max(16, (snapped ? Math.ceil(w0 * Math.max(0.03, f) - 1e-6) : Math.round(w0 * Math.max(0.03, f))));
      const g = L.width / w0;
      L.at = 'free';
      L.pos = [centreOf(v0[0], v0[2], fx, v0[2] * g) / SW, centreOf(v0[1], v0[3], fy, v0[3] * g) / SH];
      show(el, kind);
      const inp = box.querySelector(`input.w[data-kind="${kind}"]`);
      if (inp) inp.value = L.width;
      tag(el, `${L.width} px`);
    };
    drag(move, () => {
      if (kind === 'dvr' && L.width === dvrDefault()) L.width = null;   // the default stays "default"
      finish(kind, before);
    });
  };
  // Fit frame: its two free sides, held as above; the clip is cropped by the same amount on both of its sides,
  // so its picture stays centred in the box (its size doesn't change)
  const cropSides = (el, kind, e, hn) => {
    const L = pipSet.lay[kind], before = snapshot(L), v0 = visOf(kind), T = targets(kind);
    const [sw0, sh0] = srcSize(kind), p0 = placement(kind, sw0, sh0, SW, SH);
    const q = ((Math.round((Number(L.rot) || 0) / 90) % 4) + 4) % 4, cs0 = toScreen(cropOf(kind), q);
    const vert = hn === 't' || hn === 'b', [a, b] = vert ? ['t', 'b'] : ['l', 'r'];
    const lo = vert ? v0[1] : v0[0], len = vert ? v0[3] : v0[2], S = vert ? SH : SW;
    const fa = hold(lo, len, S, hn === 't' || hn === 'l'), sign = hn === 'b' || hn === 'r' ? 1 : -1;
    const full = vert ? p0.vh : p0.vw, other = vert ? v0[0] + v0[2] / 2 : v0[1] + v0[3] / 2;
    const m0 = vert ? e.clientY : e.clientX, ts = vert ? T.ys : T.xs;
    const move = (ev) => {
      clear();
      let n = grow(len, fa, ((vert ? ev.clientY : ev.clientX) - m0) / k, sign), snapped = false;
      if (!ev.altKey) {
        const cands = [], os = vert ? T.own.y : T.own.x;
        ts.forEach((t) => {
          const nt = toward(t, lo, len, fa);
          if (nt === null) return;
          const d = Math.abs(nt - n) / (fa === 0.5 ? 2 : 1);
          if (d <= SNAP) cands.push({ d, nt, t, dir: 0, own: only(t, ts, os) });
        });
        const best = pickSize(cands);
        if (best) { n = best.nt; guide(vert ? 'h' : 'v', best.t); }
        snapped = !!best;
      }
      const size = Math.min(full, Math.max(full * 0.06, n));
      const total = 100 * (1 - size / full), dl = (total - cs0[a] - cs0[b]) / 2;
      let na = Math.max(0, cs0[a] + dl), nb = Math.max(0, total - na);
      na = Math.max(0, total - nb);
      const rd = (v) => (snapped ? Math.floor(v * 100) / 100 : Math.round(v * 10) / 10);   // snapped: never short of it
      const cs = Object.assign({}, cs0, { [a]: rd(na), [b]: rd(nb) });
      L.crop = toOwn(cs, q);
      const c = centreOf(lo, len, fa, size);
      L.at = 'free';
      L.pos = vert ? [other / SW, c / SH] : [c / SW, other / SH];
      show(el, kind);
      tag(el, `crop ${a === 't' ? 'top / bottom' : 'left / right'} ${Math.round(total)} %`);
    };
    drag(move, () => { settleCrop(kind); finish(kind, before); });
  };
  prev.querySelectorAll('.pip').forEach((el) => el.addEventListener('mousedown', (e) => {
    const kind = el.dataset.kind, L = pipSet.lay[kind];
    if (prog.running || !laid(kind)) return;
    e.preventDefault();
    el.classList.add('dragging');
    const h = e.target.closest('.hd_');
    if (h) return /^[tblr]$/.test(h.dataset.h) ? cropSides(el, kind, e, h.dataset.h) : resize(el, kind, e, h.dataset.h);
    if (L.mode !== 'fill') freeMove(el, kind, e); else spotMove(el, kind, e);
  }));
}

// ---- Crop & rotate: a still of the camera's footage, turned as set, with the crop window on it (as you see it).
// Drag inside the window to move it (onto the controller); drag a side or a corner: with Symmetric on, the
// opposite one follows by the same amount; Keep shape holds the window's proportions. The rotation is in the
// same bar. Done writes both into that camera's layout (the crop back on the clip's own sides for Premiere).
const cropEd = { st: null, el: null };
function openCropEditor(kind) {
  const L = pipSet.lay[kind], paths = cameraPaths(kind), rot = ((Number(L.rot) || 0) % 360 + 360) % 360;
  const first = paths[0] && stills[paths[0]] && stills[paths[0]] !== 'loading' ? stills[paths[0]] : null;
  const opt = Object.assign({ sym: true, keep: false }, pipSet.cropOpt[kind] || {});   // as left last time, per camera
  cropEd.st = { kind, rot, scr: toScreen(cropOf(kind), rot / 90), sym: !!opt.sym, keep: !!opt.keep, paths, pi: 0, ti: 0,
                img: first, label: first ? `still from ${base(paths[0])}` : paths.length ? 'Taking a still…' : '', busy: false };
  if (!cropEd.el) {
    cropEd.el = document.createElement('div');
    cropEd.el.id = 'cropedit';
    document.body.appendChild(cropEd.el);
    cropEd.el.addEventListener('mousedown', cropDragStart);
    document.addEventListener('keydown', (e) => {
      if (!cropEd.st) return;
      if (e.key === 'Escape') closeCropEditor(false);
      if (e.key === 'Enter') closeCropEditor(true);
    });
  }
  drawCropEditor();
  if (paths.length && !first) loadStill();
}
async function loadStill() {                    // the still for the clip / position the editor is on
  const st = cropEd.st;
  if (!st || st.busy) return;
  st.busy = true;
  const p = st.paths[st.pi], dur = await probeDuration(p), t = Math.max(0, dur * STILL_AT[st.ti]);
  const file = await grabStill(p, t);
  st.busy = false;
  if (cropEd.st !== st) return;                 // closed meanwhile
  st.img = file ? fileUrl(file) : null;
  st.label = file ? `still from ${base(p)} at ${fmt(t)}` : `couldn't take a still from ${base(p)}`;
  drawCropEditor();
}
function settleCrop(kind) {                   // a crop equal to the camera's default is stored as none
  const L = pipSet.lay[kind];
  if (!L.crop) return;
  const c = L.crop;
  L.crop = null;
  const d = cropOf(kind);
  if (!['t', 'r', 'b', 'l'].every((f) => Math.abs((c[f] || 0) - d[f]) < 0.05)) L.crop = c;
}
function closeCropEditor(save) {
  const st = cropEd.st;
  if (!st) return;
  pipSet.cropOpt[st.kind] = { sym: st.sym, keep: st.keep };   // kept however it's closed
  savePip();
  if (save) {
    const L = pipSet.lay[st.kind], r1 = (v) => Math.round(v * 10) / 10;
    const own = toOwn(st.scr, st.rot / 90), before = JSON.stringify([L.crop, L.rot || null]);
    L.crop = null;
    const dflt = cropOf(st.kind);                // the camera's default crop: kept as "no crop set"
    const same = ['t', 'r', 'b', 'l'].every((f) => Math.abs(own[f] - dflt[f]) < 0.05);
    L.crop = same ? null : { t: r1(own.t), r: r1(own.r), b: r1(own.b), l: r1(own.l) };
    L.rot = st.rot ? st.rot : null;               // 0: the clip's rotation is left as it is
    if (pipSet.preset.name && before !== JSON.stringify([L.crop, L.rot || null])) pipSet.preset.changed = true;
    savePip();
  }
  cropEd.st = null;
  cropEd.el.innerHTML = '';
  cropEd.el.className = '';
  drawPip(); readyCheck();
}
function drawCropEditor() {
  const st = cropEd.st, el = cropEd.el;
  if (!st) return;
  const [sw, sh] = srcSize(st.kind), q = st.rot / 90, lying = q % 2 === 1;
  const aw = lying ? sh : sw, ah = lying ? sw : sh;          // the picture as it shows, turned
  const cardW = Math.min(760, window.innerWidth - 20);
  let w = cardW - 22, h = w * ah / aw;
  const maxH = window.innerHeight - 170;
  if (h > maxH) { h = maxH; w = h * aw / ah; }
  const c = st.scr, r1 = (v) => Math.round(v * 10) / 10;
  const H = (n, x, y) => `<span class="h" data-h="${n}" style="left:${x}%;top:${y}%"></span>`;
  el.className = 'on';
  el.innerHTML = `<div class="card" style="width:${cardW}px">` +
    `<div class="hd"><span class="sw ${st.kind}"></span><b>Crop & rotate · ${ROLE_NAME[st.kind]}</b><span class="sub">${esc(st.label)}</span>` +
    (st.paths.length ? '<a class="next">another frame ›</a>' : '') + '</div>' +
    `<div class="stage" style="width:${w}px;height:${h}px">` +
    (st.img ? `<img src="${st.img}" draggable="false" style="width:${lying ? h : w}px;height:${lying ? w : h}px;` +
      `transform:translate(-50%,-50%) rotate(${st.rot}deg)">`
      : `<div class="blank">${st.paths.length ? '' : 'Select clips of this camera in the timeline to crop on a still of its footage.'}</div>`) +
    `<div class="dim" style="left:0;top:0;width:100%;height:${c.t}%"></div>` +
    `<div class="dim" style="left:0;bottom:0;width:100%;height:${c.b}%"></div>` +
    `<div class="dim" style="left:0;top:${c.t}%;width:${c.l}%;height:${100 - c.t - c.b}%"></div>` +
    `<div class="dim" style="right:0;top:${c.t}%;width:${c.r}%;height:${100 - c.t - c.b}%"></div>` +
    `<div class="win" data-h="move" style="left:${c.l}%;top:${c.t}%;width:${100 - c.l - c.r}%;height:${100 - c.t - c.b}%">` +
    H('tl', 0, 0) + H('t', 50, 0) + H('tr', 100, 0) + H('r', 100, 50) + H('br', 100, 100) + H('b', 50, 100) + H('bl', 0, 100) +
    H('l', 0, 50) + '<span class="ctr"></span></div></div>' +
    '<div class="bar"><span class="lb">Rotation</span><div class="rseg"><button data-turn="-90" title="Turn left">↺</button>' +
    [0, 90, 180, 270].map((d) => `<button data-rot="${d}" class="${d === st.rot ? 'on' : ''}">${d}°</button>`).join('') +
    '<button data-turn="90" title="Turn right">↻</button></div>' +
    `<span class="chip${st.sym ? ' on' : ''}" data-opt="sym">⇆ Symmetric</span>` +
    `<span class="chip${st.keep ? ' on' : ''}" data-opt="keep">▢ Keep shape</span>` +
    '<span class="sp"></span><button class="b" data-act="reset" title="No crop, no rotation">Reset</button>' +
    '<button class="b" data-act="cancel">Cancel</button><button class="b pri" data-act="done">Done</button></div>' +
    `<div class="vals">Crop: top ${r1(c.t)} · right ${r1(c.r)} · bottom ${r1(c.b)} · left ${r1(c.l)} %</div></div>`;
  const turnTo = (deg) => {                     // the crop stays on the same part of the picture
    const own = toOwn(st.scr, st.rot / 90);
    st.rot = ((deg % 360) + 360) % 360;
    st.scr = toScreen(own, st.rot / 90);
    drawCropEditor();
  };
  el.querySelectorAll('[data-rot]').forEach((b) => b.addEventListener('click', () => turnTo(Number(b.dataset.rot))));
  el.querySelectorAll('[data-turn]').forEach((b) => b.addEventListener('click', () => turnTo(st.rot + Number(b.dataset.turn))));
  el.querySelectorAll('.chip').forEach((x) => x.addEventListener('click', () => { st[x.dataset.opt] = !st[x.dataset.opt]; drawCropEditor(); }));
  el.querySelector('[data-act="reset"]').addEventListener('click', () => {
    const L = pipSet.lay[st.kind], was = L.crop;
    L.crop = null;
    st.rot = 0;
    st.scr = toScreen(cropOf(st.kind), 0);      // the camera's default crop, not turned
    L.crop = was;
    drawCropEditor();
  });
  el.querySelector('[data-act="cancel"]').addEventListener('click', () => closeCropEditor(false));
  el.querySelector('[data-act="done"]').addEventListener('click', () => closeCropEditor(true));
  const nx = el.querySelector('.next');
  if (nx) nx.addEventListener('click', () => {
    if (st.busy || !st.paths.length) return;
    st.ti += 1;
    if (st.ti >= STILL_AT.length) { st.ti = 0; st.pi = (st.pi + 1) % st.paths.length; }
    st.label = 'Taking a still…';
    drawCropEditor();
    loadStill();
  });
}
function cropDragStart(e) {
  const st = cropEd.st, stage = cropEd.el.querySelector('.stage');
  const h = e.target.closest('[data-h]');
  if (!st || !stage || !h || !stage.contains(h)) return;
  e.preventDefault();
  const mode = h.dataset.h, rect = stage.getBoundingClientRect(), c0 = Object.assign({}, st.scr);
  const ratio0 = ((100 - c0.l - c0.r) * rect.width) / ((100 - c0.t - c0.b) * rect.height);   // the window's shape
  const x0 = e.clientX, y0 = e.clientY;
  const clamp = (v) => Math.max(0, Math.min(98, v));
  const MIN = 3;                                  // smallest window, % of the frame
  const move = (ev) => {
    const dx = (ev.clientX - x0) / rect.width * 100, dy = (ev.clientY - y0) / rect.height * 100;
    let { t, r, b, l } = c0;
    if (mode === 'move') {                        // the whole window, inside the frame
      const mx = Math.max(-l, Math.min(r, dx)), my = Math.max(-t, Math.min(b, dy));
      l += mx; r -= mx; t += my; b -= my;
    } else {
      const hz = /l|r/.test(mode) ? (mode.includes('r') ? -dx : dx) : 0;   // how much the dragged side moves in
      const vt = /t|b/.test(mode) ? (mode.includes('b') ? -dy : dy) : 0;
      if (mode.includes('l')) { l += hz; if (st.sym) r += hz; }
      if (mode.includes('r')) { r += hz; if (st.sym) l += hz; }
      if (mode.includes('t')) { t += vt; if (st.sym) b += vt; }
      if (mode.includes('b')) { b += vt; if (st.sym) t += vt; }
      if (st.keep) {                              // hold the window's shape: the other direction follows, around its centre
        if (hz && !vt) {
          const wpx = (100 - l - r) / 100 * rect.width, hp = wpx / ratio0 / rect.height * 100, cy = c0.t + (100 - c0.t - c0.b) / 2;
          t = cy - hp / 2; b = 100 - t - hp;
        } else if (vt) {
          const hpx = (100 - t - b) / 100 * rect.height, wp = hpx * ratio0 / rect.width * 100, cx = c0.l + (100 - c0.l - c0.r) / 2;
          l = cx - wp / 2; r = 100 - l - wp;
        }
      }
    }
    [t, r, b, l] = [t, r, b, l].map(clamp);
    if (100 - l - r < MIN || 100 - t - b < MIN) return;
    st.scr = { t, r, b, l };
    drawCropStage();
  };
  const up = () => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    drawCropEditor();
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}
function drawCropStage() {                      // while dragging: only the window, the dims and the values move
  const el = cropEd.el, c = cropEd.st.scr, r1 = (v) => Math.round(v * 10) / 10;
  const d = el.querySelectorAll('.dim'), win = el.querySelector('.win');
  Object.assign(d[0].style, { height: `${c.t}%` });
  Object.assign(d[1].style, { height: `${c.b}%` });
  Object.assign(d[2].style, { top: `${c.t}%`, width: `${c.l}%`, height: `${100 - c.t - c.b}%` });
  Object.assign(d[3].style, { top: `${c.t}%`, width: `${c.r}%`, height: `${100 - c.t - c.b}%` });
  Object.assign(win.style, { left: `${c.l}%`, top: `${c.t}%`, width: `${100 - c.l - c.r}%`, height: `${100 - c.t - c.b}%` });
  el.querySelector('.vals').textContent = `Crop: top ${r1(c.t)} · right ${r1(c.r)} · bottom ${r1(c.b)} · left ${r1(c.l)} %`;
}

function selectAction(a) {
  if (prog.running) return;
  action = a;
  ['build', 'sync', 'place'].forEach((b) => $(b).classList.toggle('primary', b === a));
  $('actionhelp').textContent = ACTIONS[a].short;
  $('actionhelp').title = ACTIONS[a].help;
  $('camgo').textContent = ACTIONS[a].start;
  drawPip();
  readyCheck();
  refreshCams(true);                         // Sync looks at the clips the selection overlaps too
}
['build', 'sync', 'place'].forEach((b) => $(b).addEventListener('click', () => selectAction(b)));

$('camgo').addEventListener('click', () => {
  if (prog.running || $('camgo').disabled) return;
  if (cams.busy) { cams.startAfter = true; return; }      // the list is refreshing: start right after
  const roles = rolesNow(), ctx = cams.ctx;
  if (!ctx) return;
  const run = { build: runBuild, sync: runSync, place: runPlace }[action];
  busy(() => run(roles, ctx));
});

async function runSync(roles, ctx) {
  const seq = ctx.seq;
  const fps = 254016000000 / seq.tpf;
  stage(0, 0.85);
  bar(0, 'Analysing the selected flights');
  const res = await runPython({ fps, clips: seq.clips, dvr: cfg.dvr, action: cfg.action, roles,
    lead: cfg.lead, prior_window: cfg.prior_window, only_selected: true, osd_search: cfg.osd_search || 'auto',
    dvr_audio: micPaths() },
    onPython);
  if (res.error) {
    $('log').textContent = (res.log || []).join('\n') + (res.trace ? '\n' + res.trace : '');
    throw new Error(res.error);
  }
  prog.stopped = !!res.stopped;
  const rows = res.rows;
  live.synced = rows.filter((r) => r.status === 'in sync').length;
  const todo = rows.filter((x) => x.status === 'move').sort((a, b) => a.order - b.order);
  stage(0.85, pipSet.on.sync ? 0.95 : 1);
  for (const [k, r] of todo.entries()) {
    bar(k / Math.max(1, todo.length), `Moving <b>${esc(r.dvr)}</b>`);
    const out = await evalES(`fpv_move(${JSON.stringify(r.movers.join('|'))}, ${r.move_frames})`);
    if (out === 'ok') { r.status = 'moved'; live.synced++; drawLive(); }
    else { r.status = 'error'; r.why = out; }
  }
  render(rows);
  if (pipSet.on.sync) {                       // then the PiP layout on what was synced
    stage(0.95, 1);
    const ids = new Set(rows.filter((r) => r.status === 'moved' || r.status === 'in sync').flatMap((r) => r.movers || [r.id]));
    const role = roleOfPath();
    const now = await readSequence(true);
    const clips = now.clips.filter((c) => c.kind === 'video' && laid(role[c.path]) &&
      (role[c.path] === 'hd' ? c.selected : ids.has(c.id)));
    await corner(now, clips.map((c) => [c, role[c.path]]));
  }
  const n = (s) => rows.filter((r) => r.status === s).length;
  if (!rows.length) status('Nothing to sync: select DVR or stickcam clips placed over their HD footage.', 'blocked');
  else status((res.stopped ? 'Stopped early: ' : '') + `${n('moved')} moved, ${n('in sync')} already in sync, ` +
    `${n('skipped') + n('blocked') + n('error')} need a look.`, n('moved') ? 'moved' : '');
}

// PiP Layout: each clip laid out as its camera's layout says (fill / fit the frame, or its width in px at
// its spot, flush with the frame's edges) and cropped. A camera on None can't be in the selection (Start is off).
// clips: [[{ id, path }, 'hd' | 'dvr' | 'stick']] in sequence seq. Returns the failures.
async function corner(seq, clips) {
  const sizes = {};
  const size = async (p) => { if (!(p in sizes)) sizes[p] = (await probeSize(p)) || srcSize(roleOfPath()[p] || 'dvr'); return sizes[p]; };
  const bad = [], jobs = [];
  clips = clips.filter(([, kind]) => laid(kind));
  if (!clips.length) return bad;
  bar(0, `PiP layout: ${clips.length} clip${clips.length === 1 ? '' : 's'}`);
  for (const [c, kind] of clips) {
    const [w, h] = await size(c.path);
    const L = pipSet.lay[kind], p = placement(kind, w, h, seq.width, seq.height), cr = p.crop;
    const rot = L.rot === null || L.rot === undefined ? null : Number(L.rot);
    const text = (L.mode === 'width' ? `${ANCHOR_NAME[L.at]} · ${Math.round(p.vw)} px` : MODE_NAME[L.mode]) + (rot ? ` · ${rot}°` : '');
    jobs.push({ c, text, args: [c.id, p.sc * 100, p.x / seq.width, p.y / seq.height, cr.t, cr.r, cr.b, cr.l, rot] });
  }
  // every clip in one call, like pasting attributes on a selection (one sequence walk, one screen redraw)
  const raw = String(await evalES(`fpv_placeAll(${JSON.stringify(jobs.map((j) => j.args))})`));
  let outs;
  try { outs = JSON.parse(raw); } catch (e) { outs = raw; }
  if (!Array.isArray(outs)) outs = jobs.map(() => String(outs));
  for (const [k, { c, text }] of jobs.entries()) {
    const out = String(outs[k] || 'error: no answer');
    const ok = out.startsWith('ok');
    finalChip(c.path, ok ? 'ok' : 'bad', ok ? text : out, 'pip');
    if (!ok) bad.push(`${base(c.path)} (${out})`);
  }
  drawLiveNow();
  return bad;
}

async function runPlace(roles, ctx) {
  // the roles are remembered as for the other actions (the corner itself doesn't need the analysis)
  runPython({ mode: 'cameras', paths: ctx.paths, dvr: cfg.dvr, save_roles: roles }).catch(() => {});
  const seq = await readSequence(true);                    // where the clips are now
  const role = roleOfPath();
  const sel = seq.clips.filter((c) => c.kind === 'video' && c.path && c.selected);
  const clips = LAY_KINDS.filter(laid).flatMap((kind) => sel.filter((c) => role[c.path] === kind).map((c) => [c, kind]));
  if (!clips.length) return status('Nothing to lay out: select the HD, stickcam or DVR clips.', 'blocked');
  setFiles(clips.map(([c, k]) => ({ p: c.path, r: k })));
  const bad = await corner(seq, clips);
  status(`${clips.length - bad.length} laid out` + (bad.length ? `; not done: ${bad.join(', ')}.` : '.'),
    bad.length ? 'error' : 'moved');
}


async function runBuild(roles, ctx) {
  const { seq, paths } = ctx;
  const fps = 254016000000 / seq.tpf;
  const tpf = seq.tpf;
  stage(0, 0.8);
  bar(0, `Analysing ${paths.length} clips`);
  const res = await runPython({ mode: 'build', fps, paths, dvr: cfg.dvr, action: cfg.action, roles, dvr_audio: micPaths(),
    lead: cfg.lead, gap: cfg.gap || 30, osd_search: cfg.osd_search || 'auto' }, onPython);
  if (res.error) {
    $('log').textContent = (res.log || []).join('\n') + (res.trace ? '\n' + res.trace : '');
    throw new Error(res.error);
  }
  prog.stopped = !!res.stopped;

  // replace the selection in place: the layout starts where the first selected clip started; if it
  // would run into clips that weren't selected, those get pushed later (they keep their order and
  // spacing). Only if a clip runs across that spot does the layout go after the end of the sequence.
  stage(0.8, 0.95);
  bar(0, 'Taking the selected clips out');
  const span = Math.max(...res.placements.map((p) => p.est_start + p.length));
  // the clips selected when Start was pressed (still images and clips without a file stay put)
  const picked = seq.clips.filter((c) => c.kind === 'video' && c.selected && c.path && !isImage(c.path)).map((c) => c.id);
  const tk = String(await evalES(`fpv_takeClips(${JSON.stringify(JSON.stringify(picked))})`));
  if (tk.startsWith('missing: ')) {
    const gone = new Set(tk.slice(9).split(','));
    const names = [...new Set(seq.clips.filter((c) => gone.has(c.id)).map((c) => base(c.path)))];
    throw new Error(`${names.join(', ')} left the sequence during the run, so nothing was changed. ` +
      'Start again: it goes much faster the second time.');
  }
  if (!tk.startsWith('ok')) throw new Error(tk);
  let base0 = Math.round(Number(tk.slice(4)) / tpf);
  let note = '';
  if (String(await evalES(`fpv_isFree(${base0 * tpf}, ${(base0 + span + 1) * tpf})`)) !== 'free') {
    const gapF = Math.round((cfg.gap || 30) * fps);
    bar(0, 'Making room: pushing the later clips right');
    const push = String(await evalES(`fpv_pushAfter(${base0 * tpf}, ${(base0 + span + gapF) * tpf})`));
    if (push.startsWith('ok')) {
      const secs = Math.round(Number(push.slice(4)) / tpf / fps);
      if (secs > 0) note = ` The clips after them were pushed ${secs} s later to make room.`;
    } else {                           // can't push them (a clip runs across that spot, or Premiere said no):
      // the selected clips are already out, so they go after the end of the sequence instead of nowhere
      const end = Math.ceil(Number(await evalES('fpv_seqEnd()')) / tpf);
      base0 = (Number.isFinite(end) ? end : base0 + span) + gapF;
      note = push.startsWith('blocked')
        ? ` They went after the end of the sequence: ${push.slice(9)}, so the later clips couldn't be pushed.`
        : ` They went after the end of the sequence: the later clips couldn't be pushed (${push}).`;
      if (!push.startsWith('blocked')) logLine('push: ' + push);
    }
  }
  const topTrack = Math.max(...res.placements.map((p) => p.track));
  const tr = String(await evalES(`fpv_ensureTracks(${topTrack})`));
  if (!tr.startsWith('ok')) logLine('tracks: ' + tr);
  // the clips synced to an HD clip (DVR, stickcam): counted as synced once they're in place
  const syncedPaths = new Set(res.report.filter((r) => r.how !== 'no match')
    .map((r) => r.dvr_path || r.stick_path).filter(Boolean));
  // DVRs first, so the HD sound wins wherever the DVR sound landed on the same audio track
  const order = res.placements.filter((p) => p.track > 1).concat(res.placements.filter((p) => p.track === 1));
  const ends = {};                                  // per track: end of the piece just placed
  const notPut = [];                                // one clip Premiere wouldn't take back doesn't stop the others
  let n = 0;
  for (const p of order) {
    bar(n / order.length, `Placing ${++n}/${order.length}: <b>${esc(base(p.path))}</b>`);
    const ticks = p.after_previous && ends[p.track] !== undefined ? ends[p.track] : (base0 + p.start) * tpf;
    let out;
    try { out = String(await evalES(`fpv_put(${JSON.stringify(p.path)}, ${p.track - 1}, ${ticks})`)); } catch (e) { out = 'error: ' + e.message; }
    if (!out.startsWith('ok')) { notPut.push(base(p.path)); logLine(`put back ${base(p.path)}: ${out}`); continue; }
    ends[p.track] = Number(out.slice(4));
    if (!p.after_previous && syncedPaths.has(p.path)) { live.synced++; drawLive(); }
  }
  if (notPut.length && notPut.length === order.length) {     // Premiere took nothing back: say so plainly
    throw new Error("Premiere wouldn't take any clip back into the timeline (" + notPut.slice(0, 2).join(', ') + '…). ' +
      'They are all still in the Project panel: Ctrl+Z in Premiere puts the sequence back as it was.');
  }
  let putWarn = '';
  if (notPut.length) {
    putWarn = `${plural(notPut.length, 'clip')} couldn't be put back in the timeline (${notPut.slice(0, 3).join(', ')}` +
      `${notPut.length > 3 ? '…' : ''}): ${notPut.length === 1 ? "it's" : "they're"} still in the Project panel, drag ${notPut.length === 1 ? 'it' : 'them'} back in.`;
  }
  const from = base0 * tpf, to = (base0 + span + 1) * tpf;
  bar(1, 'Removing the sound you turned off');
  const dvrFiles = new Set(live.files.filter((f) => f.r === 'dvr').map((f) => f.p));
  // by full path: names like DJI_0001.MP4 can be in several folders
  const muted = [...new Set(paths.filter((p_) => new Set(mutedPaths()).has(p_)))];
  if (muted.length) {
    const out = String(await evalES(`fpv_dropAudioPaths(${JSON.stringify(muted.join('\n'))}, ${from}, ${to})`));
    if (!out.startsWith('ok')) logLine('remove sound: ' + out);
  }
  stage(0.95, 1);
  // PiP layout (when ticked) on the clips just placed: every DVR, and the stickcam clips that were lined up
  if (pipSet.on.build) {
    const stickFiles = new Set(res.report.filter((r) => r.stick && r.how !== 'no match').map((r) => r.stick_path));
    const noHD = res.report.some((r) => r.no_hd);      // the DVR is the main picture then: it stays full size
    const now = await readSequence(true);
    const placed = now.clips.filter((c) => c.kind === 'video' && c.path && c.start >= base0 && c.start < base0 + span + 1);
    const role = roleOfPath();
    await corner(now, placed.filter((c) => !noHD && role[c.path] === 'hd' && !dvrFiles.has(c.path)).map((c) => [c, 'hd'])
      .concat(placed.filter((c) => !noHD && dvrFiles.has(c.path)).map((c) => [c, 'dvr']))
      .concat(placed.filter((c) => stickFiles.has(c.path)).map((c) => [c, 'stick'])));
  }
  const rows = res.report.map((r) => {
    if (r.stick) {
      return r.how === 'no match'
        ? { dvr: r.stick, path: r.stick_path, status: r.unread ? 'not analysed' : 'no match', detail: 'stickcam, placed at the end' }
        : { dvr: r.stick, path: r.stick_path, status: 'matched', detail: `stickcam · ${r.action} · lined up by sound` };
    }
    return r.how === 'no match'
      ? { dvr: r.dvr || r.action, path: r.path, status: r.unread ? 'not analysed' : 'no match',
          detail: `${r.kind}, ` + (r.unread ? 'stopped before it was read; placed in recording order' : 'placed in recording order') }
      : { dvr: r.dvr, path: r.dvr_path, status: (r.how === 'order' || r.how === 'motion only' || /no ARMED/.test(r.how)) ? 'check' : 'matched',
          detail: r.how };
  });
  render(rows);
  const flights = res.report.filter((r) => r.how !== 'no match' && !r.stick);
  const sticks = res.report.filter((r) => r.how !== 'no match' && r.stick);
  const pl = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const unread = res.report.filter((r) => r.unread).length;
  const skipped = res.report.filter((r) => r.skipped).length;
  // base clips (HD, or the DVR without HD) with nothing synced to them aren't a failure: said apart
  const baseKind = baseOf(live.files) === 'hd' ? 'HD' : 'DVR';
  const free = (r) => r.how === 'no match' && !r.unread && !r.skipped;
  const alone = res.report.filter((r) => free(r) && r.kind === baseKind).length;
  const lone = res.report.filter((r) => free(r) && r.kind !== baseKind).length;
  const noHDrun = res.report.some((r) => r.no_hd);
  status((res.stopped ? 'Stopped early: ' : '') + (noHDrun
      ? `${pl(sticks.length, 'stickcam clip')} lined up with ${sticks.length === 1 ? 'its' : 'their'} DVR by the goggles' mic`
      : `${pl(flights.length, 'flight')} matched and synced` + (sticks.length ? `, ${pl(sticks.length, 'stickcam clip')} lined up` : '')) +
    (lone ? `, ${pl(lone, 'clip')} without a match left in recording order` : '') +
    (skipped ? `, ${pl(skipped, 'clip')} skipped (left in recording order)` : '') +
    (unread ? `, ${pl(unread, 'clip')} not analysed (placed in recording order)` : '') + '.' +
    (alone ? ` ${pl(alone, baseKind + ' clip')} had nothing to sync (left in recording order).` : '') + note, 'moved');
  // without HD footage the goggles' mic is the only way to line up a stickcam: say so when none had one
  if (baseKind === 'DVR' && !sticks.length && res.report.some((r) => r.stick) && (res.no_mic || []).length) {
    warnLine("No goggles-mic sound on the DVR clips: without HD footage the stickcam can't be lined up.");
  }
  if (putWarn) warnLine(putWarn);
}

selectAction('build');
runPython({ mode: 'check' }).then((r) => { env.ok = !r.error; env.msg = r.error || ''; readyCheck(); })
  .catch((e) => { env.ok = false; env.msg = String(e.message || e).split('\n')[0]; readyCheck(); });
