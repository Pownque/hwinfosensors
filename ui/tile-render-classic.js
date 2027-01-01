// GENERATED FILE — do not edit. Source of truth: bin/tile-render.mjs.
// Regenerate: node scripts/make-inspector-renderer.mjs
(function () {
  'use strict';

// tile-render.mjs — clean-room tile renderer for com.pownque.hwinfosensors.
//
// Original implementation: our own SVG template, our own settings schema, our
// own graph geometry — written from scratch; it shares no code with any other
// project. This is the plugin's render layer.
//
// Design goals (owner, 2026-12-18):
//   lean          pure string building, zero dependencies — SVG assembly is
//                 the cheap part of a 2 s poll cycle; measured plugin cost is
//                 dominated by registry/probe subprocesses, not rendering.
//   customizable  every visual knob is a tile setting: colors, font, sizes,
//                 baseline positions, graph, offline styling.
//   adaptable     any HWiNFO VSB sensor — %, MB, °C, raw counts, boolean —
//                 through one formatting trio (divisor / unit / decimals),
//                 and a graph that plots in DISPLAY units so graphMin/
//                 graphMax stay intuitive per sensor type (MEM: 0–32 with
//                 divisor 1024).
//
// Tile canvas: 144 x 144 (Stream Deck spec; the app scales to hardware).
// Layout: title near the top, large value centered, sensor history as an
// area chart across the tile. Offline: title kept, value slot shows OFFLINE
// in offlineColor, no graph — history freezes in the record so recovery
// redraws the curve seamlessly.
//
// Data URIs use the standard `data:image/svg+xml;charset=utf-8,` form (the
// app's renderer is Chromium-based; verify with a window capture after any
// change — a blank tile means the URI form needs revisiting).
//
// No SDK / no child_process here: pure functions, unit-testable in isolation
// (tests/tile-render.test.mjs — run `node --test tests/` from the plugin dir).

const RENDERER_VERSION = 'cleanroom-1.4.5';
const TILE = 144;
const GRAPH_SAMPLES = 73; // ~2.4 min of history at the 2 s poll cadence

// --- Poll-rate knob (v1.5.1.0, owner request 2026-12-19) --------------------
// The VSB read cadence is plugin-wide: one shared registry read feeds every
// visible tile, so the rate is a single plugin preference (global settings),
// not a per-tile knob. The inspector offers exactly these four; parsePollRate
// is the single validation point (PI set, startup load, everywhere). The graph
// window is 73 samples regardless of rate — its TIME window scales (0.5 s ≈
// 36 s, 3 s ≈ 3.7 min).
const POLL_RATES_MS = [500, 1000, 2000, 3000];
const DEFAULT_POLL_RATE_MS = 2000;
function parsePollRate(v) {
  const n = Number(v);
  return POLL_RATES_MS.includes(n) ? n : null;
}

// ---------------------------------------------------------------- settings

// Normalization: undefined or empty string -> default; anything else passes
// through as-is (the app stores settings as strings but may hand back numbers).
function pick(v, d) {
  return v === undefined || v === '' ? d : v;
}

const toFloat = (v, d) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : d;
};

const clampInt = (v, d, lo, hi) =>
  Math.max(lo, Math.min(hi, Math.round(toFloat(v, d))));

const truthy = (v) => {
  const s = String(v ?? '').trim().toLowerCase();
  return s !== '' && s !== '0' && s !== 'false';
};

function defaultSettings() {
  return {
    // identity
    sensor: '',            // HWiNFO VSB sensor label, e.g. "Physical Memory Used"
    title: '',             // tile title, e.g. "MEM"
    // typography
    font: 'Franklin Gothic',
    fontWeight: '400',
    background: '#000000',
    // title block
    titleColor: '#ffffff',
    titleSize: '26',
    titleY: '49',          // baseline y; numeric, or top/middle/bottom (centered preset pair, v1.3.0.0)
    // value block
    valueColor: '#ffffff',
    valueSize: '38',
    valueY: '105',         // baseline y; numeric, or top/middle/bottom (centered preset pair, v1.3.0.0)
    // offline block (the honest-OFFLINE state)
    offlineColor: '#ff4d4d',
    offlineSize: '26',
    // graph (area chart across the tile)
    graphEnabled: '1',
    graphColor: '#14532d',
    graphHighlightColor: '#4ade80',
    graphMin: '0',
    graphMax: '100',
    // formatting trio (sensor-type adaptability)
    decimals: '0',         // fractional digits shown
    divisor: '1',          // e.g. 1024 for MB -> GiB
    unit: '',              // '' = take the unit token from HWiNFO's formatted value
    // color scheme (v1.2.0.0): 'auto' follows the selected sensor's detected
    // vendor (AMD CPU red / Intel CPU blue / NVIDIA GPU green / AMD GPU crimson /
    // Memory purple); a named scheme pins the palette; 'custom' = hand-picked
    // colors, never auto-overwritten. Settings persisted before this field
    // existed normalize to 'custom' — see normalizeSettings().
    colorScheme: 'auto',
    // per-sensor format memory (v1.2.0.2): JSON string mapping sensor label
    // -> {decimals, divisor, unit, graphMin, graphMax}. Switching a tile's
    // sensor saves the current format under the old sensor and loads the new
    // sensor's saved format (or category defaults on first visit). Legacy
    // settings carry '' — the book builds lazily on the first switch, so
    // hand-tuned formats (owner's MEM tile: ÷1024 GB) are never lost.
    formatMap: '',
    // per-sensor TITLE book (v1.4.0.0, owner Run 2 item 2): JSON string
    // mapping sensor label -> title. Same lazy pattern as formatMap — ''
    // until the first switch builds the book, so hand-titles (owner's
    // "MEM") are never lost. First visit uses the family preset.
    titleMap: '',
  };
}

// The app's didReceiveSettings NESTS the settings object under
// payload.settings (the SDK's own cache reads ev.payload.settings the same
// way — see @elgato/streamdeck dist/actions/service.js). Assigning the
// WRAPPER instead of the nested object silently reverts every knob to its
// default — sensor '' => the tile flips to NO SENSOR/ERROR on the first
// inspector edit (owner-hit 2026-12-18, v1.1.0.0). Accept both shapes;
// return null when the event carries no settings at all so the caller can
// fall back to getSettings().
function settingsFromSettingsPush(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.settings && typeof payload.settings === 'object') return payload.settings;
  // Wrapper keys present but no settings object => nothing usable; caller
  // must fall back. Otherwise treat the payload itself as flat settings.
  if ('controller' in payload || 'coordinates' in payload || 'isInMultiAction' in payload) return null;
  return payload;
}

// ------------------------------------------------------- color schemes (v1.2.0.0)
// Vendor-aware default palettes (owner ask 2026-12-18): tiles should read as
// their hardware's family at a glance — AMD CPU red, Intel CPU blue, NVIDIA
// GPU green, AMD GPU a crimson red DISTINCT from the CPU red (so an AMD CPU +
// AMD GPU user can tell the tiles apart by color alone), Memory purple.
// Palettes touch graph fill + graph line only: title/value stay white,
// OFFLINE text stays red in every scheme (owner rule), background stays black.
// The AMD-CPU, NVIDIA-GPU and Memory palettes ARE the owner's live tile
// colors (profile manifest 2026-12-18); AMD-GPU is the same dark-fill/bright-
// line recipe hue-shifted to crimson; Intel-CPU uses the owner-approved light
// blue (#4da6ff, the HWiNFO-toggle blue) on a dark navy fill.
// Intel-GPU (v1.6.1.0, 2027-01-01): Intel brand blue #0071C5 as the line on a
// dark azure fill (#002f51 — same max-channel-0x51 recipe as every other fill)
// and distinct from the Intel-CPU light blue via the same AMD-CPU/AMD-GPU
// "same family, different shade" pattern. PROPOSED palette: owner veto pending
// (he judges color on the physical deck); pinned in tests so any change is a
// deliberate act.
const COLOR_SCHEMES = {
  'intel-cpu':  { label: 'Intel CPU',  graphColor: '#002851', graphHighlightColor: '#4da6ff' },
  'amd-cpu':    { label: 'AMD CPU',    graphColor: '#510e00', graphHighlightColor: '#9e2000' },
  'nvidia-gpu': { label: 'NVIDIA GPU', graphColor: '#005128', graphHighlightColor: '#2fb000' },
  'amd-gpu':    { label: 'AMD GPU',    graphColor: '#510014', graphHighlightColor: '#9e0030' },
  'intel-gpu':  { label: 'Intel GPU',  graphColor: '#002f51', graphHighlightColor: '#0071c5' },
  'memory':     { label: 'Memory',     graphColor: '#3f0051', graphHighlightColor: '#9e009e' },
};

// Pure parsers for the two registry reads vendor detection needs (the execFile
// probes live in plugin.js; parsing lives here so it is unit-testable):
//   CPU:    HKLM\HARDWARE\DESCRIPTION\System\CentralProcessor\0\VendorIdentifier
//   GPU(s): display-adapter class DriverDesc entries (multi-GPU => one vendor
//           per adapter, registry order — e.g. ['amd', 'nvidia'] on a Ryzen box
//           with a Radeon iGPU + an RTX dGPU)
//           Intel adapters carry the 'intel' token in every DriverDesc — Arc
//           discrete ('Intel(R) Arc(TM) ...'), integrated ('Intel(R) UHD
//           Graphics ...', 'Intel(R) Iris(TM) ...') — so the one substring
//           check recognizes them all; an iGPU + Arc dGPU pair dedupes to a
//           single 'intel' (v1.6.1.0).
function parseCpuVendor(regOutput) {
  const m = /VendorIdentifier\s+REG_SZ\s+(\S+)/i.exec(String(regOutput ?? ''));
  if (!m) return null;
  const v = m[1].toLowerCase();
  if (v.includes('intel')) return 'intel';
  if (v.includes('amd')) return 'amd';
  return null;
}

function parseGpuVendors(regOutput) {
  const out = [];
  const seen = new Set();
  for (const m of String(regOutput ?? '').matchAll(/DriverDesc\s+REG_SZ\s+(.+)/gi)) {
    const d = m[1].toLowerCase();
    let vendor = null;
    if (d.includes('nvidia') || d.includes('geforce')) vendor = 'nvidia';
    else if (d.includes('radeon') || d.includes('amd') || d.includes('advanced micro')) vendor = 'amd';
    else if (d.includes('intel')) vendor = 'intel';
    if (vendor && !seen.has(vendor)) { seen.add(vendor); out.push(vendor); }
  }
  return out;
}

// Classify a sensor label into a scheme. Category order: GPU before Memory
// ("GPU Memory Usage" is VRAM — it follows the GPU vendor), Memory before CPU.
// Label vendor hints beat system detection; system detection is the fallback.
// With multiple GPUs the discrete vendors win (nvidia > amd > intel): generic
// VSB "GPU ..." labels point at the primary/3D adapter. No detection => no
// scheme — never guess; the tile simply keeps whatever colors it has.
function classifySensor(label, vendors) {
  const s = String(label ?? '');
  const lower = s.toLowerCase();
  const v = vendors && typeof vendors === 'object' ? vendors : {};
  let category = null;
  if (/gpu|d3d|vulkan|opengl|geforce|radeon/.test(lower)) category = 'gpu';
  else if (/memory|\bram\b/.test(lower)) category = 'memory';
  else if (/cpu|tctl|tdie|\bcore\b|ryzen|xeon/.test(lower)) category = 'cpu';
  if (!category) return { category: null, vendor: null, scheme: null };

  let vendor = null;
  if (category === 'memory') {
    // vendor-agnostic: system memory is always the Memory scheme
  } else if (category === 'cpu') {
    if (/ryzen|amd|threadripper|epyc/.test(lower)) vendor = 'amd';
    else if (/intel|xeon|pentium|celeron|core\s*i[3579]/.test(lower)) vendor = 'intel';
    else vendor = v.cpuVendor || null;
  } else {
    if (/geforce|rtx|gtx|quadro|nvidia/.test(lower)) vendor = 'nvidia';
    else if (/radeon|\brx\s?\d|\bamd\b/.test(lower)) vendor = 'amd';
    else if (/intel|\barc\b|\biris\b|\buhd\b/.test(lower)) vendor = 'intel';   // v1.6.1.0
    else {
      const list = Array.isArray(v.gpuVendors) ? v.gpuVendors : [];
      vendor = list.includes('nvidia') ? 'nvidia'
        : list.includes('amd') ? 'amd'
        : list.includes('intel') ? 'intel'
        : null;
    }
  }

  let scheme = null;
  if (category === 'memory') scheme = 'memory';
  else if (vendor) scheme = vendor + '-' + category;   // 'amd-cpu', 'nvidia-gpu', ...
  // Unknown vendor-category combos have no palette => scheme stays null (never
  // guess). Every recognized combo has one as of v1.6.1.0, Intel GPU included;
  // the guard stays for future gaps.
  if (scheme && !COLOR_SCHEMES[scheme]) scheme = null;
  return { category, vendor, scheme };
}

// Graph-color patch for a scheme (colors only — never touches colorScheme, so
// 'auto' mode can apply a detected palette without pinning it). Unknown => null.
function schemePatch(schemeKey) {
  const c = COLOR_SCHEMES[schemeKey];
  if (!c) return null;
  return { graphColor: c.graphColor, graphHighlightColor: c.graphHighlightColor };
}

// Full scheme application: patch + pin colorScheme to the named scheme. Pure
// (returns a copy); unknown scheme => null.
function applyScheme(settings, schemeKey) {
  const patch = schemePatch(schemeKey);
  if (!patch) return null;
  return Object.assign({}, settings, patch, { colorScheme: schemeKey });
}

// Settings merge with legacy compatibility: settings persisted BEFORE the
// colorScheme field existed carry the owner's hand-tuned colors — normalizing
// them to 'auto' would let a sensor re-selection repaint a tile nobody asked
// to repaint. Non-empty settings without colorScheme => 'custom' (the stored
// colors stay authoritative); empty/fresh => 'auto' (new tiles get the
// vendor-aware defaults).
function normalizeSettings(incoming) {
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  const merged = Object.assign(defaultSettings(), src);
  if (Object.keys(src).length > 0 && !('colorScheme' in src)) merged.colorScheme = 'custom';
  return merged;
}

// ------------------------------------------------- per-sensor format memory (v1.2.0.2)
// Owner test 2026-12-18: switching a tile's sensor kept the OLD sensor's
// display format — the MEM tile's hand-tuned GB package (÷1024, "GB", 1
// decimal, graph 0–32) turned a % sensor into "0.0GB" (19.7 ÷ 1024). Format
// is a package (divisor/unit/decimals + graph range) and must move with the
// sensor, but hand tuning must never be lost. Design (owner decision D5):
// each tile keeps a per-sensor format book under settings key `formatMap`
// (JSON string). On sensor switch: save the current format under the old
// sensor, load the new sensor's entry — or sensible category defaults on
// first visit. Manual edits to any format knob save under the CURRENT
// sensor, so tuning sticks per sensor. All functions pure; the inspector
// orchestrates (applyKnobChange('sensor') and the format-knob path).

const FORMAT_KEYS = ['decimals', 'divisor', 'unit', 'graphMin', 'graphMax'];

// First-visit defaults by sensor family. Memory-ish labels get the GB
// package (raw VSB memory values are MB; a native-MB display is a wall of
// digits — the owner's tuned MEM tile proves GB reads best). Everything
// else (%, °C, counts) takes the sensor's NATIVE unit (unit '' => formatValue
// pulls the token from HWiNFO's formatted value) with a 0–100 graph band.
// Exotic scales (fan RPM, wattage) start here too and get tuned once — the
// book remembers the tuning per sensor from then on.
function formatDefaultsFor(sensorLabel) {
  const lower = String(sensorLabel ?? '').toLowerCase();
  if (/memory|\bram\b|vram|swap|pagefile/.test(lower)) {
    return { unit: 'GB', divisor: '1024', decimals: '1', graphMin: '0', graphMax: '64' };
  }
  return { unit: '', divisor: '1', decimals: '0', graphMin: '0', graphMax: '100' };
}

// Safe JSON parse for the book: '' / malformed / non-object => empty book.
// A corrupt string must never brick the inspector — worst case the tile
// falls back to defaults and the book rebuilds on the next switch.
function parseFormatMap(json) {
  if (!json) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function stringifyFormatMap(map) {
  try {
    return JSON.stringify(map && typeof map === 'object' ? map : {});
  } catch (e) {
    return '';
  }
}

// Save the current settings' format package under a sensor label. Pure:
// returns a new map. Empty/whitespace label => unchanged copy (nothing to
// key the entry on). Only FORMAT_KEYS are stored — titles and colors live
// in the tile settings, not in the book.
function saveFormatUnder(map, sensorLabel, settings) {
  const out = Object.assign({}, map && typeof map === 'object' ? map : {});
  const label = String(sensorLabel ?? '').trim();
  if (!label) return out;
  const s = settings && typeof settings === 'object' ? settings : {};
  const entry = {};
  for (const k of FORMAT_KEYS) entry[k] = String(s[k] ?? '');
  out[label] = entry;
  return out;
}

// The format patch to apply for a sensor: its saved entry if the book has
// one, otherwise category defaults. Accepts the map as object OR the
// persisted JSON string. Always returns all FORMAT_KEYS.
function formatPatchFor(map, sensorLabel) {
  const book = map && typeof map === 'object' ? map : parseFormatMap(map);
  const label = String(sensorLabel ?? '').trim();
  const entry = label ? book[label] : null;
  if (entry && typeof entry === 'object') {
    const patch = {};
    for (const k of FORMAT_KEYS) patch[k] = String(entry[k] ?? '');
    return patch;
  }
  return formatDefaultsFor(label);
}

// ------------------------------------------------- per-sensor title memory (v1.4.0.0)
// Owner Run 2 item 2 (2026-12-18): the tile title should follow the sensor
// the way the format package does. Same book pattern as formatMap: per-sensor
// titles under settings key `titleMap` (JSON string); hand edits bank under
// the CURRENT sensor; switching banks the old title and loads the new
// sensor's entry — or the family preset below on first visit.

// Family preset titles, derived from the owner's six tiles (Run 2):
// temperature -> "Temp", memory -> "MEM", GPU memory -> "VRAM",
// CPU usage -> "CPU", GPU usage -> "GPU". Fan/voltage/power/clock join the
// set; anything unrecognized falls back to the label's first word.
function presetTitleFor(sensorLabel) {
  const raw = String(sensorLabel ?? '').trim();
  if (!raw) return '';
  const l = raw.toLowerCase();
  if (/temperature|tctl|tdie|thermal|\btemp\b/.test(l)) return 'Temp';
  if (/memory|vram|\bram\b/.test(l)) return /gpu|vram|dedicated/.test(l) ? 'VRAM' : 'MEM';
  if (/\bfan\b|\brpm\b/.test(l)) return 'RPM';
  if (/voltage|\bvolt/.test(l)) return 'V';
  if (/power|watt/.test(l)) return 'W';
  if (/clock|frequency|\bmhz\b|\bghz\b/.test(l)) return 'Clock';
  if (/usage|load|d3d|utili[sz]/.test(l)) {
    if (/gpu|d3d|3d/.test(l)) return 'GPU';
    if (/cpu/.test(l)) return 'CPU';
  }
  return raw.split(/\s+/)[0];
}

// Safe JSON parse for the title book — same corruption tolerance as
// parseFormatMap: '' / malformed / non-object => empty book, never a brick.
function parseTitleMap(json) {
  if (!json) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function stringifyTitleMap(map) {
  try {
    return JSON.stringify(map && typeof map === 'object' ? map : {});
  } catch (e) {
    return '';
  }
}

// Bank the current title under a sensor label. Pure: returns a new map.
// Empty label or empty title => unchanged copy (nothing to bank).
function saveTitleUnder(map, sensorLabel, title) {
  const out = Object.assign({}, map && typeof map === 'object' ? map : {});
  const label = String(sensorLabel ?? '').trim();
  const t = String(title ?? '').trim();
  if (!label || !t) return out;
  out[label] = t;
  return out;
}

// The title patch for a sensor: its banked title if the book has one,
// otherwise the family preset. Accepts object OR persisted JSON string.
// Null when there's no sensor to key on.
function titlePatchFor(map, sensorLabel) {
  const book = map && typeof map === 'object' ? map : parseTitleMap(map);
  const label = String(sensorLabel ?? '').trim();
  if (!label) return null;
  const saved = typeof book[label] === 'string' ? book[label].trim() : '';
  return { title: saved || presetTitleFor(label) };
}

// ------------------------------------------------------------- text layout

// Baseline y for a text block. Numeric settings are direct baseline
// coordinates in the 144 px tile space; word forms anchor against the font
// size ('middle' centers a block optically, 'bottom' keeps descenders on).
function baselineY(fontSize, align) {
  const n = parseInt(fontSize, 10) || 0;
  if (align === 'top') return n;
  if (align === 'middle') return TILE / 2 + n / 2;
  if (align === 'bottom') return TILE - n / 3;
  const y = parseInt(align, 10);
  return Number.isFinite(y) ? y : TILE / 2;
}

// ------------------------------------------------- text position presets (v1.3.0.0)
// Owner ask (2026-12-18): most decks sit on the angled stand (keys face the
// user — a centered title+value block reads best); a deck lying FLAT on the
// desk is viewed at a shallow angle, and lifting the block improves it (the
// owner's flat-desk layout: his tiles run the raised pair). Canonical PAIRS
// on the 144 px canvas: 'centered' optically balances the block (~31 px
// margins top/bottom at the default font sizes); 'raised' is the v1.2.x
// default — the owner's proven flat-desk look, 14 px higher. Presets are
// starting points: the manual knobs stay, and any other combination reads as
// 'custom'. Existing tiles keep their persisted positions — nothing migrates.
const POSITION_PRESETS = {
  centered: { titleY: '49', valueY: '105' },
  raised:   { titleY: '35', valueY: '91' },
};

// Which preset the current positions match: 'centered' | 'raised' | 'custom'.
function positionPresetFor(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const t = String(s.titleY ?? '').trim();
  const v = String(s.valueY ?? '').trim();
  for (const name of Object.keys(POSITION_PRESETS)) {
    const p = POSITION_PRESETS[name];
    if (t === p.titleY && v === p.valueY) return name;
  }
  return 'custom';
}

// Position patch for a preset (fresh copy); unknown name => null.
function applyPositionPreset(name) {
  const p = POSITION_PRESETS[name];
  return p ? Object.assign({}, p) : null;
}

// ---------------------------------------------------------- VSB registry I/O
// HWiNFO exports sensor rows to HKCU\Software\HWiNFO64\VSB as
// Label<N> / Value<N> / ValueRaw<N> REG_SZ entries; `reg query` stdout is
// parsed here. (The row format is dictated by HWiNFO; this code is ours.)

// Degree-symbol repair: `reg query` stdout decoded as UTF-8 turns the OEM
// degree byte into U+FFFD runs; map them back to U+00B0.
function repairDegree(s) {
  return String(s).replace(/\uFFFD+/g, '\u00B0');
}

function parseVsbOutput(text) {
  const repaired = repairDegree(text);
  const items = [];
  const byName = new Map();
  for (const line of repaired.split(/\r?\n/)) {
    const m = line.match(/^\s+(\S+)\s+REG_SZ\s+(.*)$/);
    if (!m) continue;
    items.push({ name: m[1], value: m[2] });
    byName.set(m[1], m[2]);
  }
  return { items, byName };
}

// Find the sensor row whose Label text === sensorLabel; return its formatted
// + raw values, or null when the label is absent (HWiNFO renamed/disabled the
// sensor -> the tile shows ERROR, never a stale guess).
function findSensor(byName, sensorLabel) {
  if (!sensorLabel) return null;
  for (const [name, value] of byName) {
    if (value !== sensorLabel) continue;
    const m = name.match(/\d+$/);
    if (!m) continue;
    const formatted = byName.get(`Value${m[0]}`);
    const raw = byName.get(`ValueRaw${m[0]}`);
    if (formatted === undefined || raw === undefined) continue;
    return { index: m[0], formatted, raw };
  }
  return null;
}

// ------------------------------------------------------------- formatting

// Multilingual boolean-sensor detection: some HWiNFO sensors report yes/no
// instead of numbers; those graph as 0/100.
const YES_WORDS = new Set(['yes', 'oui', 'ja', 'sí', 'sim', '是', '對', 'はい', '예', 'có', 'نعم', 'да', 'так', 'ano', 'áno', 'igen', 'tak', 'kyllä', 'ναι', 'evet']);
const NO_WORDS = new Set(['no', 'non', 'nein', 'não', '否', '不', 'いいえ', '아니요', 'không', 'لا', 'нет', 'ні', 'ne', 'nie', 'nem', 'nej', 'ei', 'nei', 'όχι', 'hayır']);

function isBooleanSensor(raw) {
  if (!raw) return null;
  const n = String(raw).trim().toLowerCase();
  if (YES_WORDS.has(n)) return true;
  if (NO_WORDS.has(n)) return false;
  return null;
}

// Unit token = trailing word of HWiNFO's formatted value ("29,555 MB" -> "MB").
function unitFromFormatted(formatted) {
  const s = String(formatted ?? '').trim();
  const i = s.lastIndexOf(' ');
  return i >= 0 ? s.slice(i + 1).trim() : '';
}

// Spaced-unit separator: a space goes between the value and size units
// (KB/MB/GB/TB/PB + i-variants) AND percent (owner 2026-12-19: "units aren't
// slammed up against the final number"; then: percent units get the same space
// "just like we did with our memory"). °C stays glued — the degree symbol adds
// the pseudo-space (owner's words, 2026-12-19).
const SPACED_UNIT_RE = /^(?:(?:K|M|G|T|P)(?:i?)B|%)$/i;

// Fractional digits: the no-divisor path TRUNCATES the raw fraction (keeps
// integer sensor reads clean), then PADS to the requested width so the
// Decimals knob always means what it says (v1.4.0.0, owner Run 2 item 3:
// HWiNFO raws often carry a single decimal — notches past it looked dead
// because the raw fraction ran out; "51.4" at 3 decimals reads "51.400").
// The divisor path ROUNDS via toFixed (owner preference for scaled units,
// 2026-12-18 — 28.97 GB reads "29.0", not "28.9").
function truncateFraction(raw, decimals) {
  const s = String(raw ?? '').trim();
  const m = /^([-+]?[\d,]*)(?:[.,](\d+))?$/.exec(s);
  if (!m) return s; // non-numeric raw passes through untouched
  const int = m[1].replace(/,/g, '');
  const frac = m[2] || '';
  if (decimals <= 0) return int;
  return `${int}.${frac.padEnd(decimals, '0').slice(0, decimals)}`;
}

// One formatting pass for every sensor type. Returns:
//   display    the tile's value string (degree-repaired, XML-safe downstream)
//   graphValue the number the graph plots — in DISPLAY units when a divisor
//              applies, so graphMin/graphMax stay intuitive per sensor type.
// Rules: boolean sensors pass through as-is and graph 0/100; non-numeric raw
// passes through as-is with NO unit appended (never a guessed unit on "N/A");
// divisor !== 1 rounds via toFixed; otherwise the raw fraction truncates,
// padded to the knob width (v1.4.0.0).
function formatValue(settings, formatted, raw) {
  const decimals = clampInt(settings.decimals, 0, 0, 3); // knob capped at 3 (owner Run 2: no use case past thousandths)
  const divisor = toFloat(settings.divisor, 1);
  const unit = String(settings.unit ?? '').trim() || unitFromFormatted(formatted);
  const unitSep = SPACED_UNIT_RE.test(unit) ? ' ' : '';
  const rawStr = String(raw ?? '').trim();
  const rn = Number(rawStr.replace(/,/g, ''));
  const numeric = rawStr !== '' && Number.isFinite(rn);
  const bool = isBooleanSensor(rawStr);

  let display;
  let graphValue;
  if (bool !== null) {
    display = rawStr;
    graphValue = bool ? 100 : 0;
  } else if (numeric && divisor !== 1) {
    const scaled = rn / divisor;
    display = `${scaled.toFixed(decimals)}${unitSep}${unit}`;
    graphValue = scaled;
  } else if (numeric) {
    display = `${truncateFraction(rawStr, decimals)}${unitSep}${unit}`;
    graphValue = rn;
  } else {
    display = rawStr;
    graphValue = 0;
  }
  return { display: repairDegree(display), graphValue };
}

// ------------------------------------------------------------------ graph

// Ring buffer of graph fractions (0..1, clamped). Storing the fraction — not
// pixels — keeps the buffer resolution-independent; the renderer maps
// fractions to the tile at draw time. Out-of-range values pin to the band
// edge instead of flying off-canvas (the retired mirror's unclamped y
// produced a full-tile smear on out-of-range sensors).
class GraphBuffer {
  constructor() {
    this.fractions = [];
  }
  push(value, min, max) {
    const span = max - min;
    const f = span === 0 ? 0 : (value - min) / span;
    this.fractions.push(Math.max(0, Math.min(1, f)));
    if (this.fractions.length > GRAPH_SAMPLES) this.fractions.shift();
  }
  get length() {
    return this.fractions.length;
  }
}

// ---------------------------------------------------------------- render

// XML-escape anything that lands in the template — a sensor label or title
// containing & or < must not break the tile.
function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function dataUri(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

// Inverse of dataUri — used by tests and the preview harness.
function decodeDataUri(uri) {
  const s = String(uri ?? '');
  const i = s.indexOf(',');
  return i < 0 ? '' : decodeURIComponent(s.slice(i + 1));
}

// Owner Run 3 (2026-12-19): long value strings (3 decimals + unit, e.g.
// "51.400°C", or the NO SENSOR marker) overflow the 144 px tile at the set
// font size. Shrink the VALUE font just enough to fit: ~0.55 em/char estimate,
// 0.5 px steps, floor at 55% of the set size (past that the text is less
// readable than clipped). The baseline is computed from the ORIGINAL size —
// the owner's tuned valueY never moves.
const VALUE_CHAR_EM = 0.55;
const VALUE_FIT_FLOOR = 0.55;
function fitValueSize(text, size) {
  const avail = TILE - 12; // 6 px breathing room per side
  const est = String(text ?? '').length * VALUE_CHAR_EM * size;
  if (!(est > avail) || est <= 0) return size;
  const scaled = size * (avail / est);
  return Math.max(size * VALUE_FIT_FLOOR, Math.floor(scaled * 2) / 2);
}

function textBlock(x, y, size, weight, family, fill, content) {
  return `<text x="${x}" y="${y}" font-family="${esc(family)}" font-size="${size}" ` +
    `font-weight="${esc(weight)}" fill="${esc(fill)}" text-anchor="middle">${esc(content)}</text>`;
}

// Area chart: history fractions -> polyline across the tile width, filled to
// the bottom edge, highlight stroke over the fill. Straight segments (2 px
// sample spacing reads smooth at tile scale) — leaner than smoothed curves.
// v1.5.0.1 optimizations (owner GO 2026-12-19; measured ~40% less string
// churn per tile per cycle): coordinates round to whole pixels (0.5 px on the
// 72 px keys — invisible on an area chart), and the 2 px BASE STROKE is gone:
// the 3 px highlight stroke rides the same path and fully covers it, so the
// base was dead markup (28% of the SVG). Area fill + highlight only.
function graphPaths(fractions, color, highlight) {
  const n = fractions.length;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const x = Math.round((i * TILE) / (n - 1));
    const y = Math.round(TILE - fractions[i] * TILE);
    pts.push(`${x} ${y}`);
  }
  const line = `M ${pts.join(' L ')}`;
  const lastX = pts[pts.length - 1].split(' ')[0];
  const area = `${line} L ${lastX} ${TILE} L 0 ${TILE} Z`;
  return `<path d="${area}" fill="${esc(color)}" stroke="none"/>` +
    `<path d="${line}" fill="none" stroke="${esc(highlight)}" stroke-width="3"/>`;
}

// Live tile: background, history area chart (when enabled and warmed up),
// title block, value block.
function renderTile(settings, valueText, graph) {
  const s = settings;
  const titleY = baselineY(s.titleSize, s.titleY);
  const valueY = baselineY(s.valueSize, s.valueY);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}">`;
  svg += `<rect width="${TILE}" height="${TILE}" fill="${esc(s.background)}"/>`;
  const fractions = (graph && graph.fractions) || [];
  if (truthy(s.graphEnabled) && fractions.length > 1) {
    svg += graphPaths(fractions, s.graphColor, s.graphHighlightColor);
  }
  svg += textBlock(TILE / 2, titleY, toFloat(s.titleSize, 26), s.fontWeight, s.font, s.titleColor, s.title);
  svg += textBlock(TILE / 2, valueY, fitValueSize(valueText, toFloat(s.valueSize, 38)), s.fontWeight, s.font, s.valueColor, valueText);
  svg += '</svg>';
  return dataUri(svg);
}

// Offline tile — the honest-OFFLINE state. Instead of rendering stale values
// forever after HWiNFO64 dies, the tile says OFFLINE. Same title block; the
// value slot shows OFFLINE in
// offlineColor; no graph — the record's history freezes, so recovery redraws
// the curve seamlessly.
function renderOffline(settings) {
  const s = settings;
  const titleY = baselineY(s.titleSize, s.titleY);
  const valueY = baselineY(s.valueSize, s.valueY);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TILE}" height="${TILE}" viewBox="0 0 ${TILE} ${TILE}">`;
  svg += `<rect width="${TILE}" height="${TILE}" fill="${esc(s.background)}"/>`;
  svg += textBlock(TILE / 2, titleY, toFloat(s.titleSize, 26), s.fontWeight, s.font, s.titleColor, s.title);
  svg += textBlock(TILE / 2, valueY, toFloat(s.offlineSize, 26), s.fontWeight, s.font, s.offlineColor, 'OFFLINE');
  svg += '</svg>';
  return dataUri(svg);
}

// Value-string resolver: the last successfully formatted display, or an
// honest failure marker (never a stale guess). Two distinct failure modes:
// sensor CONFIGURED but absent/failed => ERROR; tile never configured
// (sensor '') => NO SENSOR, which points the owner at the gear icon instead
// of implying something broke (owner-hit 2026-12-18: a wiped tile showed a
// bare ERROR with no clue where to go from there).
function valueTextOf(rec) {
  if (rec && rec.lastSensorValue !== undefined) return rec.lastSensorValue;
  const sensor = rec && rec.settings && rec.settings.sensor;
  return sensor ? 'ERROR' : 'NO SENSOR';
}

  globalThis.TileRender = Object.freeze({
    RENDERER_VERSION,
    TILE,
    GRAPH_SAMPLES,
    POLL_RATES_MS,
    DEFAULT_POLL_RATE_MS,
    parsePollRate,
    defaultSettings,
    settingsFromSettingsPush,
    COLOR_SCHEMES,
    parseCpuVendor,
    parseGpuVendors,
    classifySensor,
    schemePatch,
    applyScheme,
    normalizeSettings,
    FORMAT_KEYS,
    formatDefaultsFor,
    parseFormatMap,
    stringifyFormatMap,
    saveFormatUnder,
    formatPatchFor,
    presetTitleFor,
    parseTitleMap,
    stringifyTitleMap,
    saveTitleUnder,
    titlePatchFor,
    baselineY,
    POSITION_PRESETS,
    positionPresetFor,
    applyPositionPreset,
    repairDegree,
    parseVsbOutput,
    findSensor,
    isBooleanSensor,
    unitFromFormatted,
    formatValue,
    GraphBuffer,
    decodeDataUri,
    fitValueSize,
    renderTile,
    renderOffline,
    valueTextOf
  });
})();
