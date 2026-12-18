// HWiNFO Sensors (Local) - sideloaded Stream Deck plugin (built 2026-12-18).
//
// Sensor tiles fed by HWiNFO64's VSB shared-memory registry
// (HKCU\Software\HWiNFO64\VSB) while HWiNFO64.EXE runs, at a 2 s cadence
// (POLL_INTERVAL_MS knob, owner-tuned 2026-12-18). Rendering is our own
// clean-room tile renderer (bin/tile-render.mjs, built 2026-12-18): title on
// top, large live value, sensor history as an area chart. Same visual family
// as the store tiles it replaces, original implementation — publishable.
//
// WHY THIS PLUGIN EXISTS: the store plugin (com.5e.hwinfo-reader) keeps
// rendering STALE registry values forever after HWiNFO64 is killed (the VSB
// keys persist), and Elgato checksums marketplace plugin.js - a modified copy
// is "forbidden to start (tamper detection)" (verified 2026-12-18, app log).
// This local plugin adds the offline state the store plugin cannot have:
// when HWiNFO64.EXE is not running, tiles keep their title and show OFFLINE.
//
// Uncertainty rules (never lie on a failed probe):
//   - tasklist failure => null => treated as ONLINE (tile keeps last values;
//     it never flips to OFFLINE because a probe glitched).
//   - registry read failure => previous values kept for that cycle.
//   - sensor missing from VSB => tile shows ERROR (store-plugin behavior).
// Graph history freezes while offline (no samples) and resumes on recovery.
//
// Settings schema is ours (tile-render.mjs defaultSettings): sensor/title/
// font/colors/sizes/baselines/graph/offline, plus the formatting trio
// (divisor/unit/decimals) that adapts any sensor type — MB->GB memory, %,
// °C, raw counts, boolean. The retired mirror schema's profile settings are
// mapped key-by-key by tools/streamdeck-plugins/settings-migration.mjs.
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
// Polling: one cycle per POLL_INTERVAL_MS (2 s, owner-tuned) while any tile
// is visible - process check every cycle, registry read only when online.
// Renders are DEDUPED: an image identical to the last one sent is not pushed
// again (a static OFFLINE tile then costs zero app traffic). No cycle
// overlaps (re-entrancy guard). The poller starts on the first willAppear and
// lives with the process; while no sensor tile is on screen only the cheap
// hidden heartbeat runs (60s).
//
// Debug log: %APPDATA%\Elgato\StreamDeck\hwinfosensors-debug.log, override with
// HWINFOSensors_DEBUG_LOG. Writes are guarded: an unwritable location silently
// disables debug logging, it never breaks the plugin. (Transitions + errors go
// to both the file and the app log; per-cycle renders are never logged - it
// would spam. imgSkips on the tick line proves the dedupe is working.)

import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { streamDeck, SingletonAction, action } from '@elgato/streamdeck';
import {
  RENDERER_VERSION, defaultSettings, settingsFromSettingsPush, parseVsbOutput,
  findSensor, formatValue, GraphBuffer, renderTile, renderOffline, valueTextOf,
  parseCpuVendor, parseGpuVendors, normalizeSettings,
} from './tile-render.mjs';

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
dbg('=== hwinfosensors plugin module loaded (renderer ' + RENDERER_VERSION + ') ===');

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
// switches exactly like the store plugin's buttons map) ---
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
// Cadence knob (owner-tuned 2026-12-18, was 1 Hz): 2 s halves the per-second
// spawns. HWiNFO's own VSB refresh is ~1-2 s, so nothing perceptible is lost;
// the graph keeps its 73-sample cap, so a slower cadence = a longer visible
// window (~2.4 min instead of ~1.2).
const POLL_INTERVAL_MS = 2000;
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
    if (!pollTimer) {
      pollTimer = setInterval(() => {
        // Instrumentation (2026-12-18 freeze hunt): the interval fired once
        // and then went silent in two consecutive processes. Log tick state
        // so a dead/silent loop is provable either way.
        tickCount++;
        if (tickCount <= 3 || tickCount % 10 === 0) {
          dbg('tick ' + tickCount + ' (visible=' + [...recs.values()].filter((r) => r.visible).length +
            '/' + recs.size + ', polling=' + polling + ', cycles=' + cycleCount +
            ', idle=' + (lastCycleEnd ? Date.now() - lastCycleEnd : -1) + 'ms, imgSkips=' + imgSkips + ')');
        }
        // .catch: an async interval callback with a bare reference turns any
        // rejection into an unhandled rejection (silently swallowed under the
        // SDK's handler) - log it and keep the loop alive instead.
        pollOnce().catch((e) => dbg('pollOnce rejected: ' + ((e && e.message) || e)));
      }, POLL_INTERVAL_MS);
      dbg('poller timer started');
    }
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
} catch (e) {
  log('connect failed: ' + (e && e.message ? e.message : String(e)), 'error');
}