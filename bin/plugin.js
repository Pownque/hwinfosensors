// HWiNFO Sensors (Local) - sideloaded Stream Deck plugin (built 2026-12-18).
//
// Sensor tiles fed by HWiNFO64's VSB shared-memory registry
// (HKCU\Software\HWiNFO64\VSB) while HWiNFO64.EXE runs, at a 2 s cadence
// (POLL_INTERVAL_MS knob, owner-tuned 2026-12-18). Rendering is our own
// clean-room tile renderer (bin/tile-render.mjs): title on top, large live
// value, sensor history as an area chart — an original implementation written
// from scratch; it shares no code with any other project.
//
// WHY THIS PLUGIN EXISTS: HWiNFO64's VSB registry keys persist after the
// process exits, so a naive tile keeps rendering STALE values forever. The
// discipline this plugin is built around is an HONEST OFFLINE state: when
// HWiNFO64.EXE is not running, tiles keep their title and show OFFLINE instead
// of lying with stale numbers. (The HWiNFO-on-Stream-Deck concept — sensor
// tiles plus that honest offline state — was inspired by 5e's
// streamdeck-hwinfo-plugin. This is an independent clean-room implementation:
// our own registry reader, our own renderer, our own state machine. See the
// README "Credits & provenance" note.)
//
// Uncertainty rules (never lie on a failed probe):
//   - tasklist failure => null => treated as ONLINE (tile keeps last values;
//     it never flips to OFFLINE because a probe glitched).
//   - registry read failure => previous values kept for that cycle.
//   - sensor missing from VSB => tile shows ERROR.
// Graph history freezes while offline (no samples) and resumes on recovery.
//
// Settings schema is ours (tile-render.mjs defaultSettings): sensor/title/
// font/colors/sizes/baselines/graph/offline, plus the formatting trio
// (divisor/unit/decimals) that adapts any sensor type — MB->GB memory, %,
// °C, raw counts, boolean.
// v1.1.0.0 added the property inspector (gear icon); v1.1.0.1 fixed the
// didReceiveSettings wire-format read (the app nests settings under
// payload.settings — assigning the wrapper reverted every knob to default,
// flipping tiles to ERROR on the first inspector edit) and replaced the
// inspector's destructive "Reset to defaults" with revert-to-session-open.
// v1.2.0.0 adds vendor-aware color schemes (owner ask): the plugin detects
// CPU/GPU vendors from the registry (once, promise-cached) and the inspector
// offers graph palettes per hardware family — AMD CPU red / Intel CPU blue /
// NVIDIA GPU green / AMD GPU crimson / Memory purple. Settings persisted
// before the colorScheme field existed normalize to 'custom': existing tiles
// are never repainted without the owner asking.
//
// Polling: one cycle per pollIntervalMs while any tile is visible - process
// check every cycle, registry read only when online. The cadence is a
// USER-SELECTABLE preference since v1.5.1.0 (owner request): 0.5/1/2/3 s via
// the inspector's "Polling rate" select, persisted in GLOBAL settings — the
// VSB read is shared by every tile, so the rate is plugin-wide, not per-tile.
// Default 2 s (owner-tuned 2026-12-18); the tick line carries the live rate.
// Renders are DEDUPED: an image identical to the last one sent is not pushed
// again (a static OFFLINE tile then costs zero app traffic). No cycle
// overlaps (re-entrancy guard). The poller starts on the first willAppear and
// lives with the process; while no sensor tile is on screen only the cheap
// hidden heartbeat runs (60s).
//
// Master-gate (owner design 2026-12-19): polling is gated on the master
// toggle button's intent, read from the master-gate state channel
// (hwinfo-master.txt, written by the toggle plugin). No heartbeat / no probes
// while the master is intended OFF ("true performance mode"); a crash
// (intended ON but HWiNFO dead) latches the gate off + signals the toggle
// (hwinfo-sensor.txt crashedGen) to repaint its master tile amber. A long-hold
// of the master = manual resync. Watchers are fs.watch (event-driven, no
// resident polling). See bin/master-gate.mjs.
//
// Debug log: %APPDATA%\Elgato\StreamDeck\hwinfosensors-debug.log, override with
// HWINFOSensors_DEBUG_LOG. Writes are guarded: an unwritable location silently
// disables debug logging, it never breaks the plugin. (Transitions + errors go
// to both the file and the app log; per-cycle renders are never logged - it
// would spam. imgSkips on the tick line proves the dedupe is working.)

import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync, mkdirSync, watch } from 'node:fs';
import { streamDeck, SingletonAction, action } from '@elgato/streamdeck';
import {
  RENDERER_VERSION, defaultSettings, settingsFromSettingsPush, parseVsbOutput,
  findSensor, formatValue, GraphBuffer, renderTile, renderOffline, valueTextOf,
  parseCpuVendor, parseGpuVendors, normalizeSettings,
  parsePollRate, DEFAULT_POLL_RATE_MS,
} from './tile-render.mjs';
import { parseMaster, computePollEnabled, decideCrash, makeSensorPayload, isStarting, START_GRACE_MS } from './master-gate.mjs';

const DEBUG_LOG = process.env.HWINFOSensors_DEBUG_LOG
  || ((process.platform === 'win32' && process.env.APPDATA)
    ? process.env.APPDATA + '\\Elgato\\StreamDeck\\hwinfosensors-debug.log'
    : '/tmp/hwinfosensors-debug.log');
function dbg(msg) {
  try { appendFileSync(DEBUG_LOG, new Date().toISOString() + ' | ' + msg + '\n'); } catch (e) { /* never break */ }
}
function log(msg, level) {
  try {
    if (level === 'error' && streamDeck.logger && streamDeck.logger.error) streamDeck.logger.error(msg);
    else if (streamDeck.logger && streamDeck.logger.info) streamDeck.logger.info(msg);
  } catch (e) { /* logging must never break the plugin */ }
}
dbg('=== hwinfosensors plugin module loaded (renderer ' + RENDERER_VERSION + ', master-gate TEST build + desync fixes) ===');

// --- process check: is HWiNFO64 running? true | false | null (unknown) ---
const TASK_RE = /HWiNFO64\.EXE/i;
function hwinfoRunning() {
  return new Promise((resolve) => {
    // execFile: tasklist spawns DIRECTLY from node. exec() shells through
    // cmd.exe /d /s /c first (2 process creations per check); execFile is 1.
    execFile('tasklist.exe', ['/FI', 'IMAGENAME eq HWiNFO64.EXE', '/NH', '/FO', 'CSV'],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err) { resolve(null); return; }   // unknown => treat as online
        resolve(TASK_RE.test(String(stdout || '')));
      });
  });
}

// --- one VSB read per poll cycle, shared by all tiles ---
function readVsb() {
  return new Promise((resolve) => {
    // execFile: direct spawn, no cmd.exe middleman (see hwinfoRunning).
    execFile('reg.exe', ['query', 'HKCU\\Software\\HWiNFO64\\VSB'],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err) { resolve(null); return; }   // keep previous values on failure
        resolve(parseVsbOutput(String(stdout || '')));
      });
  });
}

// --- hardware vendor detection (v1.2.0.0, color schemes) --------------------
// One-shot + promise-cached (concurrent inspector opens share the probes):
// CPU vendor from the processor key, GPU vendors from the display-adapter
// class DriverDesc scan (multi-GPU systems yield every vendor, registry
// order). Failure => null/[] => the inspector auto-applies no scheme (never
// guess). Parsing lives in tile-render.mjs (unit-tested); the probes mirror
// readVsb (execFile, windowsHide, bounded timeout).
let vendorProbe = null;
function detectVendors() {
  if (!vendorProbe) {
    const cpuP = new Promise((resolve) => {
      execFile('reg.exe', ['query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0', '/v', 'VendorIdentifier'],
        { windowsHide: true, timeout: 4000 },
        (err, stdout) => resolve(err ? null : parseCpuVendor(String(stdout || ''))));
    });
    const gpuP = new Promise((resolve) => {
      execFile('reg.exe', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}', '/s', '/v', 'DriverDesc'],
        { windowsHide: true, timeout: 8000 },
        (err, stdout) => resolve(err ? null : parseGpuVendors(String(stdout || ''))));
    });
    vendorProbe = Promise.all([cpuP, gpuP]).then(([cpuVendor, gpuVendors]) => {
      const v = { cpuVendor: cpuVendor || null, gpuVendors: gpuVendors || [] };
      dbg('vendors: cpu=' + v.cpuVendor + ' gpus=[' + v.gpuVendors.join(',') + ']');
      return v;
    });
  }
  return vendorProbe;
}

// --- property inspector: on-demand sensor inventory -------------------------
// The inspector's sensor dropdown (ui/inspector.html, sdpi-components
// datasource protocol) asks via sendToPlugin {event:'populateSensorList'}
// (isRefresh:true when the user hits the refresh icon). We answer with
// sendToPropertyInspector carrying the SAME event name + items built fresh
// per request: zero poller cost, and the refresh button always sees the
// current registry. Never lie on failure: registry read failure => empty
// list + stale flag (the inspector shows its own hint, never fake sensors).
async function buildSensorInventory() {
  const vendors = await detectVendors();
  const running = await hwinfoRunning();
  if (running === false) return { offline: true, items: [], vendors };
  const vsb = running === true ? await readVsb() : null;
  if (!vsb) return { offline: false, stale: true, items: [], vendors };
  const items = [];
  const seen = new Set();
  for (const [name, value] of vsb.byName) {
    const m = /^Label(\d+)$/.exec(name);
    if (!m) continue;
    const idx = m[1];
    const formatted = vsb.byName.get('Value' + idx);
    const raw = vsb.byName.get('ValueRaw' + idx);
    if (formatted === undefined || raw === undefined) continue;
    if (seen.has(value)) continue;   // duplicate labels: first wins
    seen.add(value);
    items.push({ label: value, value, sample: formatted, raw });
  }
  return { offline: false, items, vendors };
}

// --- per-action records (keyed by action.id; graph history survives page
// switches — one record per button, kept for the process lifetime) ---
const recs = new Map();

function ensureRec(action) {
  let rec = recs.get(action.id);
  if (!rec) {
    rec = {
      action,
      settings: defaultSettings(),
      graph: new GraphBuffer(),
      lastSensorValue: undefined,
      visible: true,
      offline: null,
      lastUri: undefined,   // dedupe: last image actually sent to the app
    };
    recs.set(action.id, rec);
  }
  rec.action = action;
  return rec;
}

// SDK calls travel over the app's websocket and have NO timeout of their
// own; a lost response would otherwise hang the awaiting cycle forever.
// Bound them: a timeout rejects, and renderRec's existing catch logs it.
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label + ' timed out after ' + ms + 'ms')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); },
                 (e) => { clearTimeout(t); reject(e); });
  });
}

async function renderRec(rec) {
  try {
    const uri = rec.offline === true
      ? renderOffline(rec.settings)
      : renderTile(rec.settings, valueTextOf(rec), rec.graph);
    // Dedupe (owner ask 2026-12-18): only push images that differ from the
    // last one actually sent. A static OFFLINE tile re-renders the identical
    // SVG every cycle -> after its first push it costs zero app traffic.
    // Caches are in-memory; a plugin restart re-sends everything once.
    if (rec.lastUri === uri) { imgSkips++; return; }
    await withTimeout(rec.action.setImage(uri), 5000, 'setImage');
    rec.lastUri = uri;
  } catch (e) {
    const m = e && e.message ? e.message : String(e);
    rec.lastUri = undefined;   // failed push: force a resend next cycle
    dbg('setImage failed: ' + m);
    log('hwinfosensors: setImage failed: ' + m, 'error');
  }
}

// --- one update: process verdict + (online) registry data -> record -> tile ---
function updateRec(rec, running, vsb) {
  const wasOffline = rec.offline;
  if (running === false) {
    rec.offline = true;
    rec.lastSensorValue = undefined;   // graph stays frozen (no samples offline)
  } else {
    rec.offline = false;
    if (vsb) {
      const hit = findSensor(vsb.byName, rec.settings.sensor);
      if (hit) {
        const f = formatValue(rec.settings, hit.formatted, hit.raw);
        rec.lastSensorValue = f.display;
        rec.graph.push(f.graphValue,
          parseFloat(rec.settings.graphMin), parseFloat(rec.settings.graphMax));
      } else {
        rec.lastSensorValue = undefined;   // sensor not in VSB => tile shows ERROR
      }
    }
    // vsb === null: keep previous values this cycle (never erase on uncertainty)
  }
  if (wasOffline !== rec.offline) {
    dbg('state edge: ' + (rec.offline ? 'HWiNFO DOWN -> OFFLINE' : 'HWiNFO UP -> live') +
      ' (action ' + rec.action.id + ')');
  }
  return renderRec(rec);
}

let pollTimer = null;
let polling = false;
let pollGen = 0;
let pollStart = 0;
// A healthy cycle is <1s (both execs self-limit at 4s). A cycle running
// longer than this is presumed hung on a lost SDK response: supersede it
// instead of waiting forever. Observed 2026-12-18: one lost setImage
// response wedged the plain boolean guard and froze the tiles permanently
// (symptom: tiles stuck at last render, zero CPU, zero spawns).
const POLL_STALE_MS = 20000;   // scaled to the 2s cadence (10 missed ticks)
// Cadence: USER-SELECTABLE since v1.5.1.0 (owner request) — 0.5/1/2/3 s via
// the inspector's "Polling rate" select, persisted in global settings
// (POLL_RATES_MS + parsePollRate live in tile-render.mjs, unit-tested). The
// default stays the owner-tuned 2 s (2026-12-18: halves the per-second spawns;
// HWiNFO's own VSB refresh is ~1-2 s). The graph keeps its 73-sample cap, so
// the cadence scales the window in TIME (0.5 s ≈ 36 s, 3 s ≈ 3.7 min).
let pollIntervalMs = DEFAULT_POLL_RATE_MS;
// Hidden-heartbeat: when the app reports no sensor tiles on screen, drop to
// a cheap 60s re-check (owner's choice 2026-12-18, was 15s) instead of the
// poll cadence - but still re-check, because
// willDisappear/willAppear bookkeeping proved unreliable (2026-12-18: both
// plugin processes froze with the poller asleep ~30-40s after connect; the
// silent willDisappear left visible=false forever). The heartbeat keeps the
// cost near zero while hidden and self-heals a wrong hidden flag within one
// beat (<=60s).
const HIDDEN_BEAT_MS = 60000;
let lastHiddenBeat = 0;
let lastVisibleCount = -1;
let tickCount = 0;
let cycleCount = 0;
let imgSkips = 0;   // cumulative deduped setImage pushes (tick-line proof)
let lastCycleEnd = 0;
let globalOffline = null;   // for one-time edge logging across all tiles

// --- poll-rate machinery (v1.5.1.0) -----------------------------------------
function pollTickBody() {
  // Instrumentation (2026-12-18 freeze hunt): the interval fired once
  // and then went silent in two consecutive processes. Log tick state
  // so a dead/silent loop is provable either way.
  tickCount++;
  if (tickCount <= 3 || tickCount % 10 === 0) {
    dbg('tick ' + tickCount + ' (visible=' + [...recs.values()].filter((r) => r.visible).length +
      '/' + recs.size + ', rate=' + pollIntervalMs + 'ms, polling=' + polling + ', cycles=' + cycleCount +
      ', idle=' + (lastCycleEnd ? Date.now() - lastCycleEnd : -1) + 'ms, imgSkips=' + imgSkips + ')');
  }
  // .catch: an async interval callback with a bare reference turns any
  // rejection into an unhandled rejection (silently swallowed under the
  // SDK's handler) - log it and keep the loop alive instead.
  pollOnce().catch((e) => dbg('pollOnce rejected: ' + ((e && e.message) || e)));
}

function restartPollTimer(reason) {
  if (!pollTimer) return;
  clearInterval(pollTimer);
  pollTimer = setInterval(pollTickBody, pollIntervalMs);
  dbg('poller restarted at ' + pollIntervalMs + 'ms' + (reason ? ' (' + reason + ')' : ''));
}

// Read the persisted rate at startup so a restart keeps the owner's choice
// (global settings survive app + plugin restarts). Fire-and-forget: the
// poller may already be running at the default — a stored rate restarts it.
// Failure => default, never block (the poller runs regardless).
async function loadPollRatePreference() {
  try {
    const gs = await withTimeout(streamDeck.settings.getGlobalSettings(), 5000, 'getGlobalSettings');
    const r = parsePollRate(gs && gs.pollRateMs);
    if (!r) {
      dbg('global poll rate: none stored - default ' + DEFAULT_POLL_RATE_MS + 'ms');
      return;
    }
    if (r !== pollIntervalMs) {
      pollIntervalMs = r;
      dbg('global poll rate loaded: ' + r + 'ms');
      restartPollTimer('global preference');
    } else {
      dbg('global poll rate: ' + r + 'ms (already active)');
    }
  } catch (e) {
    dbg('getGlobalSettings failed (default rate): ' + ((e && e.message) || e));
  }
}

async function replyPollRate(rateMs, changed) {
  try {
    await streamDeck.ui.sendToPropertyInspector({ event: 'pollRate', rateMs: rateMs, changed: !!changed });
  } catch (e) {
    dbg('inspector: pollRate reply failed: ' + ((e && e.message) || e));
  }
}

// --- master-gate channel (owner design 2026-12-19) -------------------------
// Cross-plugin state channel with the companion HWiNFO master-toggle plugin.
// The toggle WRITES <state>/hwinfo-master.txt {intended, masterGen} on every
// tap/hold; this plugin READS it to gate polling: no heartbeat and no probes
// while the master is intended OFF ("true performance mode"). This plugin
// WRITES <state>/hwinfo-sensor.txt {alive, crashedGen} (the toggle watches
// it): on a crash - intended ON but HWiNFO dead - it bumps crashedGen so the
// toggle repaints its master tile amber (offline). Both watchers are fs.watch
// (event-driven OS notifications, NOT polling - the owner's no-resident-
// polling rule). Pure logic lives in master-gate.mjs. The state location is
// portable (works on any machine); override with HWINFO_STATE_DIR.
const STATE_DIR = process.env.HWINFO_STATE_DIR
  || ((process.platform === 'win32' && process.env.APPDATA)
    ? process.env.APPDATA + '\\Elgato\\StreamDeck\\hwinfostate'
    : '/tmp/hwinfostate');
const MASTER_FILE = STATE_DIR + '/hwinfo-master.txt';
const SENSOR_FILE = STATE_DIR + '/hwinfo-sensor.txt';
function ensureStateDir() { try { mkdirSync(STATE_DIR, { recursive: true }); } catch (e) { /* exists */ } }
function readMasterFile() {
  try { return parseMaster(readFileSync(MASTER_FILE, 'utf8')); } catch (e) { return null; }
}
function writeSensorFile(alive, crashedGen) {
  ensureStateDir();
  try { writeFileSync(SENSOR_FILE, JSON.stringify(makeSensorPayload(alive, crashedGen))); }
  catch (e) { dbg('writeSensorFile FAILED: ' + ((e && e.message) || e)); }
}

let masterOn = true;          // intended state from the master file; default true
                              // (safe: tiles work until the owner turns master off)
let crashed = false;          // latched crash state (intended-on + dead detected)
let lastMasterGen = -1;       // last seen masterGen (resync trigger)
let lastCrashedGen = 0;       // our crashedGen counter (bumped on the crash edge)
let lastWrittenAlive = null;  // last alive value written (write-on-change only)

function pollEnabled() { return computePollEnabled(masterOn, crashed); }

// Start/stop the poller timer from the gate. TRUE performance mode: when
// disabled the timer is CLEARED (no ticks at all, not even cheap early-returns).
function syncPollerGate(reason) {
  const want = pollEnabled() && recs.size > 0;
  if (want && !pollTimer) {
    pollTimer = setInterval(pollTickBody, pollIntervalMs);
    dbg('poller gate ON (' + (reason || '') + '): timer started at ' + pollIntervalMs + 'ms');
  } else if (!want && pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
    dbg('poller gate OFF (' + (reason || '') + '): timer cleared (master off / crashed)');
  }
}

// Evaluate the master gate + maintain the sensor file after a probe verdict.
// `running`: true | false | null (null = probe glitch: change nothing - the
// uncertainty rule; the gate keeps its current state).
async function evaluateMasterGate(running) {
  if (running === false) {
    // HWiNFO dead: re-read intent FRESH (guards the user-initiated-off race -
    // the toggle writes intended=off before HWiNFO finishes stopping).
    const m = readMasterFile();
    const intendedFresh = m ? m.intended : null;
    const sinceMaster = m && m.updatedAt ? Date.now() - Date.parse(m.updatedAt) : Infinity;
    // DESYNC FIX 1: a master-on write fires the start task; HWiNFO takes a few
    // seconds to come up. A probe within START_GRACE_MS of that write is HWiNFO
    // STARTING, not crashed - do NOT latch the gate / signal amber; keep polling
    // so we catch it when it arrives. (Tiles render OFFLINE this cycle via
    // updateRec and flip live on the next alive probe.)
    if (isStarting(intendedFresh, sinceMaster)) {
      dbg('HWiNFO dead but master-on is recent (' + sinceMaster + 'ms < ' + START_GRACE_MS + ') - STARTING, not crashed');
      if (lastWrittenAlive !== false) { writeSensorFile(false, lastCrashedGen); lastWrittenAlive = false; }
      return;
    }
    if (decideCrash(intendedFresh, false)) {
      // GENUINE crash: master intended ON (not a recent tap) and HWiNFO dead.
      if (!crashed) {
        crashed = true;
        lastCrashedGen += 1;                       // bump on the EDGE only
        writeSensorFile(false, lastCrashedGen);    // signal the toggle -> amber
        lastWrittenAlive = false;
        dbg('CRASH DETECTED: master intended ON but HWiNFO dead - amber flip + gate latch off');
        log('hwinfosensors: HWiNFO crashed while master ON - master tile flips offline');
        syncPollerGate('crash');                   // clears the timer
      }
      // already crashed: the toggle is already amber; no re-signal needed.
    } else if (lastWrittenAlive !== false) {
      writeSensorFile(false, lastCrashedGen);      // expected off: record, no signal
      lastWrittenAlive = false;
    }
  } else if (running === true) {
    if (crashed) {
      crashed = false;
      dbg('RECOVERY: HWiNFO alive - crash latch cleared, gate back on');
      log('hwinfosensors: HWiNFO recovered - master gate re-enabled');
    }
    if (lastWrittenAlive !== true) { writeSensorFile(true, lastCrashedGen); lastWrittenAlive = true; }
    syncPollerGate('alive');
  }
  // running === null: no change (uncertainty rule).
}

// Force one full resync over ALL records (the hold gesture's ping, and every
// master-file change). Updates tiles to reality + re-evaluates the gate.
async function forceResync(reason) {
  if (recs.size === 0) { syncPollerGate('forceResync-empty'); return; }
  dbg('forceResync (' + reason + ')');
  await runCycle([...recs.values()]);
  syncPollerGate('forceResync');
}

// DESYNC FIX 2: render every known tile OFFLINE (one-time, no polling). Used
// when the master is turned OFF: the owner's intent is clear, so the tiles show
// OFFLINE now instead of freezing on the last live values (the stop task takes
// a few seconds, so a probe right at master-off can still see HWiNFO alive and
// would otherwise leave the tiles live forever once the gate clears).
async function renderAllOffline(reason) {
  if (recs.size === 0) return;
  let n = 0;
  for (const rec of recs.values()) {
    rec.offline = true;
    rec.lastSensorValue = undefined;
    await renderRec(rec);
    n++;
  }
  dbg('rendered ' + n + ' tile(s) OFFLINE (' + reason + ')');
}

// Watch the master file: the toggle writes it on every tap/hold. On an intent
// flip or a masterGen bump, act on the new intent.
function startMasterWatch() {
  try {
    watch(STATE_DIR, { persistent: true }, () => {
      const m = readMasterFile();
      if (!m) return;
      const intendedChanged = m.intended !== null && m.intended !== masterOn;
      const genChanged = m.masterGen !== lastMasterGen;
      if (m.intended !== null) masterOn = m.intended;
      if (genChanged) lastMasterGen = m.masterGen;
      if (intendedChanged || genChanged) {
        dbg('master-gate: intended=' + masterOn + ' masterGen=' + lastMasterGen +
          ' (intendedChanged=' + intendedChanged + ', genChanged=' + genChanged + ')');
        if (masterOn === false) {
          // Master turned OFF: tiles OFFLINE now (fix 2) + gate off.
          renderAllOffline('master off').catch((e) => dbg('renderAllOffline failed: ' + ((e && e.message) || e)));
          syncPollerGate('master off');
        } else {
          // Master turned ON (or a resync ping): a FRESH master-on request
          // supersedes any previous crash latch - clear it so the gate comes
          // back ON and we poll for HWiNFO arriving. (Without this, a recovery
          // tap on an amber master would leave crashed=true -> gate stays OFF
          // -> the sensor never sees HWiNFO start -> persistent desync.)
          if (crashed) { crashed = false; dbg('crash latch cleared by fresh master-on request'); }
          // Resync to reality (fix 1's grace prevents a false crash while
          // HWiNFO starts) + gate on.
          forceResync('master file change').catch((e) => dbg('forceResync failed: ' + ((e && e.message) || e)));
          syncPollerGate('master on');
        }
      }
    });
    dbg('master file watch started on ' + STATE_DIR);
  } catch (e) { dbg('master file watch FAILED: ' + ((e && e.message) || e)); }
}

async function runCycle(targets) {
  const gen = ++pollGen;
  polling = true;
  pollStart = Date.now();
  try {
    const running = await hwinfoRunning();
    const offline = running === false;
    const vsb = offline ? null : await readVsb();
    if (globalOffline !== null && globalOffline !== offline) {
      const edge = offline ? 'HWiNFO DOWN -> tiles show OFFLINE' : 'HWiNFO UP -> tiles show live values';
      dbg('global state edge: ' + edge);
      log('hwinfosensors: ' + edge);
    }
    globalOffline = offline;
    await evaluateMasterGate(running);   // master-gate: sensor file + crash/recovery + gate
    for (const rec of targets) await updateRec(rec, running, vsb);
  } finally {
    if (pollGen === gen) polling = false;  // a superseded (hung) cycle must not clear the live guard
    cycleCount++;
    lastCycleEnd = Date.now();
  }
}
async function pollOnce() {
  if (polling && Date.now() - pollStart < POLL_STALE_MS) return;  // cycle in flight
  if (polling) {
    dbg('poll cycle stuck >' + POLL_STALE_MS + 'ms - presumed hung await; force-resuming');
    log('hwinfosensors: poll cycle stuck >' + POLL_STALE_MS + 'ms - force-resuming (presumed hung await)', 'error');
  }
  const visible = [...recs.values()].filter((r) => r.visible);
  if (visible.length !== lastVisibleCount) {
    lastVisibleCount = visible.length;
    dbg('visible tiles: ' + visible.length + ' of ' + recs.size + ' rec(s)');
  }
  if (visible.length === 0) {
    if (recs.size === 0) return;   // never appeared: nothing to track
    if (Date.now() - lastHiddenBeat < HIDDEN_BEAT_MS) return;
    lastHiddenBeat = Date.now();
    dbg('hidden heartbeat: re-checking ' + recs.size + ' rec(s) at ' + (HIDDEN_BEAT_MS / 1000) + 's cadence');
    await runCycle([...recs.values()]);
    return;
  }
  await runCycle(visible);
}

class SensorAction extends SingletonAction {
  async onWillAppear(ev) {
    const rec = ensureRec(ev.action);
    rec.visible = true;
    // Bounded + caught: a settings-read timeout must not skip the resync
    // below or the poller start at the end of this handler.
    try {
      rec.settings = normalizeSettings(await withTimeout(rec.action.getSettings(), 5000, 'getSettings'));
    } catch (e) {
      dbg('willAppear getSettings failed (using defaults): ' + ((e && e.message) || e));
    }
    dbg('willAppear: action ' + rec.action.id + ' sensor=' +
      JSON.stringify(rec.settings.sensor) + ' title=' + JSON.stringify(rec.settings.title) +
      ' scheme=' + JSON.stringify(rec.settings.colorScheme));
    // Immediate resync (first paint): process + registry checked NOW so the
    // first frame is never stale (same rule as the IR tile's willAppear).
    const running = await hwinfoRunning();
    const vsb = running === false ? null : await readVsb();
    if (globalOffline === null) globalOffline = running === false;
    await updateRec(rec, running, vsb);
    // master-gate: re-read the master file (fallback for a missed watcher
    // event), evaluate the gate/crash state for this resync, then gate the
    // poller. (Replaces the old unconditional timer start.)
    const m = readMasterFile();
    if (m) {
      if (m.intended !== null) masterOn = m.intended;
      if (m.masterGen !== lastMasterGen) lastMasterGen = m.masterGen;
    }
    await evaluateMasterGate(running);
    syncPollerGate('willAppear');
  }

  async onWillDisappear(ev) {
    const rec = recs.get(ev.action.id);
    if (rec) {
      rec.visible = false;
      // Log it: this handler was silent, which made the 2026-12-18 freeze
      // (app-side willDisappear with tiles still on screen) undiagnosable.
      dbg('willDisappear: action ' + rec.action.id + ' (hidden: ' +
        [...recs.values()].filter((r) => !r.visible).length + '/' + recs.size + ')');
    }
  }

  async onDidReceiveSettings(ev) {
    const rec = recs.get(ev.action.id);
    if (!rec) return;
    // Wire format: the app NESTS settings under ev.payload.settings (the
    // SDK's own cache reads ev.payload.settings the same way). v1.1.0.0
    // assigned ev.payload itself — copying the wrapper (controller /
    // coordinates / isInMultiAction) and reverting every knob to default —
    // so the FIRST inspector edit flipped tiles to ERROR (owner-hit
    // 2026-12-18). settingsFromSettingsPush accepts both shapes; when the
    // event carries no settings, fall back to getSettings() (bounded) and
    // keep the current record on failure — never erase on uncertainty.
    let incoming = settingsFromSettingsPush(ev.payload);
    if (!incoming) {
      try {
        incoming = await withTimeout(rec.action.getSettings(), 5000, 'getSettings');
      } catch (e) {
        dbg('settings push: getSettings fallback failed (keeping current): ' + ((e && e.message) || e));
        return;
      }
    }
    rec.settings = normalizeSettings(incoming);
    dbg('settings updated for action ' + rec.action.id +
      ' sensor=' + JSON.stringify(rec.settings.sensor) +
      ' title=' + JSON.stringify(rec.settings.title) +
      ' scheme=' + JSON.stringify(rec.settings.colorScheme));
    if (rec.visible) {
      const running = await hwinfoRunning();
      const vsb = running === false ? null : await readVsb();
      await updateRec(rec, running, vsb);
    }
  }

  // Property inspector (v1.1.0.0): the sensor dropdown's datasource asks for
  // the live inventory; answer with the same event name (sdpi-components
  // protocol — see buildSensorInventory). The scoped reply goes to the
  // visible inspector via streamDeck.ui (a no-op when none is open — the
  // dropdown's refresh icon is the natural retry).
  async onSendToPlugin(ev) {
    const p = ev.payload ?? {};
    // --- poll-rate select (v1.5.1.0) -----------------------------------------
    if (p.event === 'getPollRate') {
      await replyPollRate(pollIntervalMs, false);
      return;
    }
    if (p.event === 'setPollRate') {
      const r = parsePollRate(p.rateMs);
      if (!r) {
        dbg('inspector: setPollRate REJECTED (invalid rate: ' + JSON.stringify(p.rateMs) +
          ') - replying the live value');
        await replyPollRate(pollIntervalMs, false);
        return;
      }
      const changed = r !== pollIntervalMs;
      pollIntervalMs = r;
      try {
        await withTimeout(streamDeck.settings.setGlobalSettings({ pollRateMs: r }), 5000, 'setGlobalSettings');
        dbg('poll rate set to ' + r + 'ms (persisted in global settings)');
        log('hwinfosensors: poll rate = ' + (r / 1000) + 's');
      } catch (e) {
        dbg('setGlobalSettings failed (rate active this session only): ' + ((e && e.message) || e));
      }
      if (changed) restartPollTimer('inspector select');
      await replyPollRate(r, changed);
      return;
    }
    if (p.event !== 'populateSensorList') return;
    const inv = await buildSensorInventory();
    const v = inv.vendors || { cpuVendor: null, gpuVendors: [] };
    dbg('inspector: populateSensorList -> ' + inv.items.length + ' sensor(s), offline=' +
      inv.offline + (inv.stale ? ', stale registry read' : '') +
      ', cpu=' + v.cpuVendor + ', gpus=[' + v.gpuVendors.join(',') + ']');
    try {
      await streamDeck.ui.sendToPropertyInspector({
        event: 'populateSensorList', items: inv.items, offline: inv.offline, stale: !!inv.stale,
        cpuVendor: v.cpuVendor, gpuVendors: v.gpuVendors,
      });
    } catch (e) {
      dbg('inspector: sendToPropertyInspector failed: ' + ((e && e.message) || e));
    }
  }
}

// SDK v3: registerAction requires an instance manifestId; the action() decorator
// supplies it (returns a subclass carrying the manifestId field). Plain JS has
// no decorator syntax, so apply the decorator manually. (Crash 2026-12-18:
// registering the bare class threw "The action's manifestId cannot be
// undefined" -> exit 0 -> app restart loop every 10s until this fix.)
const RegisteredSensorAction = action({ UUID: 'com.pownque.hwinfosensors.sensor' })(SensorAction);
streamDeck.actions.registerAction(new RegisteredSensorAction());

// The SDK does NOT auto-connect on import (same as the IR plugin): connect()
// opens the WebSocket and sends registration; without it node exits and the
// app restarts the plugin in a crash loop. Always connect explicitly.
log('HWiNFO Sensors (local) plugin loaded; connecting...');
try {
  await streamDeck.connect();
  log('HWiNFO Sensors (local) plugin connected to Stream Deck.');
  dbg('connected');
  loadPollRatePreference();   // v1.5.1.0: fire-and-forget (its own catch)
  // --- master-gate startup (owner 2026-12-19) ---
  const m0 = readMasterFile();
  if (m0) {
    if (m0.intended !== null) masterOn = m0.intended;
    lastMasterGen = m0.masterGen;
    dbg('master-gate startup: intended=' + masterOn + ' masterGen=' + lastMasterGen);
  } else {
    dbg('master-gate startup: no master file yet - defaulting intended=on (polling enabled)');
  }
  startMasterWatch();
  syncPollerGate('startup');
} catch (e) {
  log('connect failed: ' + ((e && e.message) || e), 'error');
}