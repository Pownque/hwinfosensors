// Unit + golden tests for the clean-room tile renderer (tile-render.mjs).
// Run from the plugin directory:  node --test tests/
//
// Golden SVGs self-seed on first run (tests/snapshots/) and are compared
// byte-for-byte on every run after — any renderer change that shifts output
// fails here before it can reach the deck. Re-seed deliberately (delete the
// snapshot file) only after inspecting the diff and re-checking the deck.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  RENDERER_VERSION, TILE, GRAPH_SAMPLES,
  defaultSettings, settingsFromSettingsPush, baselineY, repairDegree,
  parseVsbOutput, findSensor,
  isBooleanSensor, unitFromFormatted, formatValue, GraphBuffer,
  renderTile, renderOffline, valueTextOf, decodeDataUri, fitValueSize,
  COLOR_SCHEMES, classifySensor, parseCpuVendor, parseGpuVendors,
  schemePatch, applyScheme, normalizeSettings,
  FORMAT_KEYS, formatDefaultsFor, parseFormatMap, stringifyFormatMap,
  saveFormatUnder, formatPatchFor,
  presetTitleFor, parseTitleMap, stringifyTitleMap, saveTitleUnder, titlePatchFor,
  POSITION_PRESETS, positionPresetFor, applyPositionPreset,
  POLL_RATES_MS, DEFAULT_POLL_RATE_MS, parsePollRate,
} from '../bin/tile-render.mjs';

const S = (over = {}) => Object.assign(defaultSettings(), over);
const here = path.dirname(fileURLToPath(import.meta.url));
const snapDir = path.join(here, 'snapshots');

function golden(name, content) {
  mkdirSync(snapDir, { recursive: true });
  const file = path.join(snapDir, `${name}.svg`);
  if (!existsSync(file)) {
    writeFileSync(file, content);
    return; // seeded — first run only
  }
  assert.equal(
    readFileSync(file, 'utf8'),
    content,
    `golden drift: ${name}.svg — inspect the diff before re-seeding`,
  );
}

// Synthetic tile configs standing in for the owner's six archetypes:
// memory (GB trio), percent, temperature, custom-unit, boolean, graph-off.
const MEM = S({ sensor: 'Physical Memory Used', title: 'MEM', valueSize: '28', valueY: '81', decimals: '1', divisor: '1024', unit: 'GB', graphColor: '#3f0051', graphHighlightColor: '#9e009e', graphMax: '32' });
const PCT = S({ sensor: 'GPU Usage', title: 'GPU', graphColor: '#005128', graphHighlightColor: '#00ff00' });
const TEMP = S({ sensor: 'GPU Temperature', title: 'Temp', graphColor: '#510e00', graphHighlightColor: '#ff4d4d' });
const ERR = S({ sensor: 'CPU Total', title: 'CPU' });
const BOOL = S({ sensor: 'Some Boolean', title: 'BOOL' });
const NOGRAPH = S({ sensor: 'CPU Usage', title: 'CPU2', graphEnabled: '0' });

function warmed(value, min, max, n = 40) {
  const g = new GraphBuffer();
  for (let i = 0; i < n; i++) {
    g.push(value + Math.sin(i / 5) * (max - min) * 0.05, min, max);
  }
  return g;
}

// ------------------------------------------------------------ text layout

test('baselineY: numeric passes through as the tile baseline', () => {
  assert.equal(baselineY('38', '91'), 91);
  assert.equal(baselineY('28', 81), 81);
});

test('baselineY: word forms anchor against font size', () => {
  assert.equal(baselineY('30', 'top'), 30);
  assert.equal(baselineY('30', 'middle'), TILE / 2 + 15);
  assert.equal(baselineY('30', 'bottom'), TILE - 10);
});

test('baselineY: garbage falls back to optical center', () => {
  assert.equal(baselineY('30', 'nonsense'), TILE / 2);
});

// --------------------------------------------------------------- encoding

test('repairDegree: U+FFFD runs become degree signs; clean text untouched', () => {
  assert.equal(repairDegree('57\uFFFD\uFFFD'), '57\u00B0');
  assert.equal(repairDegree('29,555 MB'), '29,555 MB');
});

test('decodeDataUri round-trips renderTile output', () => {
  const uri = renderTile(MEM, '29.0GB', warmed(29, 0, 32));
  const svg = decodeDataUri(uri);
  assert.ok(uri.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.endsWith('</svg>'));
});

// --------------------------------------------------------- VSB registry IO

const VSB_FIXTURE = [
  'HKEY_CURRENT_USER\\Software\\HWiNFO64\\VSB',
  '    Label0    REG_SZ    Physical Memory Used',
  '    Value0    REG_SZ    29,555 MB',
  '    ValueRaw0    REG_SZ    29555',
  '    Label1    REG_SZ    GPU Temperature',
  '    Value1    REG_SZ    60\uFFFD',
  '    ValueRaw1    REG_SZ    60',
  '    (Default)    REG_SZ    N/A',
].join('\r\n');

test('parseVsbOutput: extracts Label/Value/ValueRaw rows, skips junk, repairs degrees', () => {
  const { items, byName } = parseVsbOutput(VSB_FIXTURE);
  assert.ok(items.length >= 5);
  assert.equal(byName.get('Label0'), 'Physical Memory Used');
  assert.equal(byName.get('Value0'), '29,555 MB');
  assert.equal(byName.get('ValueRaw0'), '29555');
  assert.equal(byName.get('Value1'), '60\u00B0'); // degree repaired
});

test('findSensor: matches by label, returns formatted + raw; misses return null', () => {
  const { byName } = parseVsbOutput(VSB_FIXTURE);
  const hit = findSensor(byName, 'Physical Memory Used');
  assert.deepEqual(hit, { index: '0', formatted: '29,555 MB', raw: '29555' });
  assert.equal(findSensor(byName, 'Nonexistent Sensor'), null);
  assert.equal(findSensor(byName, ''), null);
});

// ------------------------------------------------------------- formatting

test('isBooleanSensor: multilingual yes/no, numbers and empties are null', () => {
  assert.equal(isBooleanSensor('yes'), true);
  assert.equal(isBooleanSensor('NO'), false);
  assert.equal(isBooleanSensor('42'), null);
  assert.equal(isBooleanSensor(''), null);
});

test('unitFromFormatted: trailing token only', () => {
  assert.equal(unitFromFormatted('29,555 MB'), 'MB');
  assert.equal(unitFromFormatted('44%'), '');
  assert.equal(unitFromFormatted(''), '');
});

test('formatValue: GB path divides, ROUNDS, appends unit override', () => {
  const f = formatValue(MEM, '29,555 MB', '29555');
  assert.equal(f.display, '28.9 GB'); // 29555/1024 = 28.862 -> toFixed(1); size unit gets the space (v1.4.0.2)
  assert.ok(Math.abs(f.graphValue - 29555 / 1024) < 1e-9);
});

test('formatValue: no-divisor path truncates the raw fraction', () => {
  const f = formatValue(S({ decimals: '1' }), '44.46 %', '44.46');
  assert.equal(f.display, '44.4 %');
  assert.equal(f.graphValue, 44.46);
});

// v1.4.0.0 (owner Run 2 item 3): the Decimals knob must mean what it says —
// HWiNFO raws often carry a single decimal, so notches past the raw fraction
// padded with zeros instead of looking dead. Knob capped at 3.
test('formatValue: fraction pads to the knob width (Run 2 item 3)', () => {
  assert.equal(formatValue(S({ decimals: '3' }), '51.4 °C', '51.4').display, '51.400°C');
  assert.equal(formatValue(S({ decimals: '2' }), '51.4 °C', '51.4').display, '51.40°C');
  assert.equal(formatValue(S({ decimals: '2' }), '29555 MB', '29555').display, '29555.00 MB');
  // Raw with MORE decimals than the knob still truncates
  assert.equal(formatValue(S({ decimals: '1' }), '51.43 °C', '51.43').display, '51.4°C');
});

test('formatValue: decimals clamped to 0..3 (knob cap)', () => {
  assert.equal(formatValue(S({ decimals: '6' }), '51.4 °C', '51.4').display, '51.400°C');
  assert.equal(formatValue(S({ decimals: '-2' }), '51.4 °C', '51.4').display, '51°C');
});

test('formatValue: integers stay clean with default decimals', () => {
  const f = formatValue(S(), '29,555 MB', '29555');
  assert.equal(f.display, '29555 MB');
  assert.equal(f.graphValue, 29555);
});

test('formatValue: unit override beats the formatted token; auto otherwise', () => {
  const over = formatValue(S({ unit: 'GiB' }), '29,555 MB', '29555');
  assert.equal(over.display, '29555 GiB');
  const auto = formatValue(S(), '29,555 MB', '29555');
  assert.equal(auto.display, '29555 MB');
});

// v1.4.0.3 (owner 2026-12-19): size units AND percent get a separating space —
// "29.0 GB" / "47 %". °C stays glued — the degree symbol adds the pseudo-space
// (owner's words).
test('formatValue: space before size units and %, °C stays glued (owner 2026-12-19)', () => {
  assert.equal(formatValue(MEM, '29,555 MB', '29555').display, '28.9 GB');
  assert.equal(formatValue(S({ unit: 'GiB' }), '29,555 MB', '29555').display, '29555 GiB');
  assert.equal(formatValue(S({ decimals: '2' }), '29555 MB', '29555').display, '29555.00 MB');
  assert.equal(formatValue(S({ unit: '%' }), '47', '47').display, '47 %');
  assert.equal(formatValue(S(), '47 %', '47').display, '47 %'); // auto unit from the formatted string (the owner's % tiles)
  assert.equal(formatValue(S({ unit: '°C' }), '54', '54').display, '54°C');
});

// v1.4.0.4 (owner Run 3 item 3, 2026-12-19): 3-decimal values ("51.400°C")
// overflow the tile at 38 px — the value font auto-fits; short strings and the
// tuned baseline are untouched.
test('fitValueSize: long values shrink to fit, short values untouched (owner Run 3)', () => {
  assert.equal(fitValueSize('47 %', 38), 38);          // short: no shrink
  assert.equal(fitValueSize('51.400°C', 38), 29.5);    // 8 chars: 8*0.55*38=167.2 > 132 -> 38*132/167.2 = 29.98 -> 29.5
  assert.ok(fitValueSize('51.400°C', 38) >= 38 * 0.55);
  assert.equal(fitValueSize('12345678901234567890', 38), 38 * 0.55); // floor
  const long = '51.400°C';
  const fitted = fitValueSize(long, 38);
  assert.ok(long.length * 0.55 * fitted <= TILE - 12, 'fitted width must fit the tile');
});

test('renderTile: long value shrinks in place, baseline from the original size', () => {
  const s = S({ valueSize: '38', valueY: '81' });
  const svg = decodeDataUri(renderTile(s, '51.400°C', null));
  assert.ok(svg.includes('font-size="29.5"'), 'value font shrunk to fit');
  assert.ok(svg.includes('51.400°C'), 'text intact');
  // baseline still computed from the ORIGINAL size (owner's tuned position)
  const yAt38 = baselineY('38', '81');
  assert.ok(svg.includes(`y="${yAt38}"`), 'baseline unchanged');
  // short value: nothing changes
  const svgShort = decodeDataUri(renderTile(S({ valueSize: '38', valueY: '81' }), '47 %', null));
  assert.ok(svgShort.includes('font-size="38"'), 'short value keeps its size');
});

test('formatValue: boolean sensors pass through, graph 0/100', () => {
  const on = formatValue(BOOL, 'Yes', 'yes');
  assert.equal(on.display, 'yes');
  assert.equal(on.graphValue, 100);
  const off = formatValue(BOOL, 'No', 'no');
  assert.equal(off.display, 'no');
  assert.equal(off.graphValue, 0);
});

test('formatValue: non-numeric raw passes through as-is, no guessed unit, graph 0', () => {
  const f = formatValue(S({ divisor: '1024', unit: 'GB' }), 'N/A', 'N/A');
  assert.equal(f.display, 'N/A'); // NOT "N/AGB"
  assert.equal(f.graphValue, 0);
  const empty = formatValue(S(), '', '');
  assert.equal(empty.display, '');
  assert.equal(empty.graphValue, 0);
});

test('formatValue: unit token carries the degree symbol (real VSB shape "60 °C")', () => {
  const f = formatValue(TEMP, '60 \u00B0C', '60');
  assert.equal(f.display, '60\u00B0C');
  assert.equal(f.graphValue, 60);
});

test('formatValue: OEM-broken degree byte landing in RAW is repaired in display', () => {
  // repairDegree applies to the assembled display string; a raw that carries
  // the U+FFFD degree byte still reads clean and graphs 0 (non-numeric, no crash).
  const f = formatValue(S(), '57\u00B0', '57\uFFFD');
  assert.equal(f.display, '57\u00B0');
  assert.equal(f.graphValue, 0);
});

// ------------------------------------------------------------------ graph

test('GraphBuffer: fractions clamp to 0..1 (out-of-range pins to the edge)', () => {
  const g = new GraphBuffer();
  g.push(200, 0, 100);
  g.push(-50, 0, 100);
  g.push(50, 0, 100);
  assert.deepEqual(g.fractions, [1, 0, 0.5]);
});

test('GraphBuffer: zero span yields 0, never NaN', () => {
  const g = new GraphBuffer();
  g.push(5, 5, 5);
  assert.deepEqual(g.fractions, [0]);
});

test('GraphBuffer: ring caps at GRAPH_SAMPLES, oldest samples shift out', () => {
  const g = new GraphBuffer();
  for (let i = 0; i < GRAPH_SAMPLES + 27; i++) g.push(i, 0, 1000);
  assert.equal(g.length, GRAPH_SAMPLES);
  assert.equal(g.fractions[0], (27 / 1000)); // first 27 shifted out
  assert.equal(g.fractions[GRAPH_SAMPLES - 1], ((GRAPH_SAMPLES + 26) / 1000));
});

// ----------------------------------------------------------------- render

test('renderTile: title + value + background land in the SVG', () => {
  const svg = decodeDataUri(renderTile(MEM, '29.0GB', warmed(29, 0, 32)));
  assert.ok(svg.includes('>MEM</text>'));
  assert.ok(svg.includes('>29.0GB</text>'));
  assert.ok(svg.includes('fill="#000000"'));
  assert.ok(svg.includes(`viewBox="0 0 ${TILE} ${TILE}"`));
});

test('renderTile: graph paths appear only when enabled and warmed (>1 sample)', () => {
  assert.ok(decodeDataUri(renderTile(MEM, '29.0GB', warmed(29, 0, 32))).includes('<path'));
  assert.ok(!decodeDataUri(renderTile(MEM, '29.0GB', new GraphBuffer())).includes('<path'));
  const one = new GraphBuffer();
  one.push(29, 0, 32);
  assert.ok(!decodeDataUri(renderTile(MEM, '29.0GB', one)).includes('<path'));
  assert.ok(!decodeDataUri(renderTile(NOGRAPH, '7%', warmed(7, 0, 100))).includes('<path'));
});

test('renderTile: XML-unsafe text is escaped, never injects markup', () => {
  const nasty = S({ title: 'A&B<C>', sensor: 'x' });
  const svg = decodeDataUri(renderTile(nasty, '5&6<C>', new GraphBuffer()));
  assert.ok(svg.includes('A&amp;B&lt;C&gt;'));
  assert.ok(svg.includes('5&amp;6&lt;C&gt;'));
  assert.ok(!svg.includes('<C>'));
});

test('renderTile: text blocks stay balanced', () => {
  const svg = decodeDataUri(renderTile(MEM, '29.0GB', warmed(29, 0, 32)));
  assert.equal((svg.match(/<text /g) || []).length, (svg.match(/<\/text>/g) || []).length);
  assert.equal((svg.match(/<text /g) || []).length, 2);
});

test('renderOffline: title kept, OFFLINE in offlineColor, no graph', () => {
  const svg = decodeDataUri(renderOffline(MEM));
  assert.ok(svg.includes('>MEM</text>'));
  assert.ok(svg.includes('>OFFLINE</text>'));
  assert.ok(svg.includes(`fill="${S().offlineColor}"`));
  assert.ok(!svg.includes('<path'));
});

test('valueTextOf: last display, else ERROR (configured) / NO SENSOR (unconfigured)', () => {
  assert.equal(valueTextOf({ lastSensorValue: '29.1GB' }), '29.1GB');
  // Sensor configured but absent from the registry => ERROR (never a stale guess).
  assert.equal(valueTextOf({ settings: { sensor: 'CPU Total' } }), 'ERROR');
  assert.equal(valueTextOf({ settings: { sensor: '' } }), 'NO SENSOR');
  // No record / no settings at all => NO SENSOR (points at the gear icon).
  assert.equal(valueTextOf({}), 'NO SENSOR');
  assert.equal(valueTextOf(null), 'NO SENSOR');
});

test('settingsFromSettingsPush: nested payload.settings is the settings (app wire format)', () => {
  // The real app nests settings under payload.settings (SDK service.js reads
  // ev.payload.settings the same way). Assigning the WRAPPER reverts every
  // knob to default — the v1.1.0.0 owner-hit this function exists to prevent.
  const inner = { sensor: 'Physical Memory Used', title: 'MEM' };
  const push = {
    controller: 'Keypad', coordinates: { column: 2, row: 1 },
    isInMultiAction: false, settings: inner,
  };
  assert.equal(settingsFromSettingsPush(push), inner);
});

test('settingsFromSettingsPush: flat payload passes through; wrapper-without-settings is null', () => {
  const flat = { sensor: 'GPU Temperature', title: 'Temp' };
  assert.equal(settingsFromSettingsPush(flat), flat);
  assert.equal(settingsFromSettingsPush({ controller: 'Keypad', coordinates: { column: 0, row: 0 } }), null);
  assert.equal(settingsFromSettingsPush(null), null);
  assert.equal(settingsFromSettingsPush(undefined), null);
  assert.equal(settingsFromSettingsPush('nonsense'), null);
});

// ------------------------------------------------------ color schemes (v1.2.0.0)

test('COLOR_SCHEMES: six palettes, valid hex, deck-matching values', () => {
  assert.deepEqual(Object.keys(COLOR_SCHEMES).sort(),
    ['amd-cpu', 'amd-gpu', 'intel-cpu', 'intel-gpu', 'memory', 'nvidia-gpu']);
  const hex = /^#[0-9a-f]{6}$/i;
  for (const [key, c] of Object.entries(COLOR_SCHEMES)) {
    assert.match(c.graphColor, hex, `${key}.graphColor`);
    assert.match(c.graphHighlightColor, hex, `${key}.graphHighlightColor`);
    assert.ok(c.label && c.label.length > 0, `${key}.label`);
  }
  // The palettes ARE the owner's live tile colors (profile manifest
  // 2026-12-18) — auto-schemes reproduce his deck. Pinned here because a
  // palette change is an owner decision, not a refactor.
  assert.equal(COLOR_SCHEMES.memory.graphColor, '#3f0051');          // his MEM tile
  assert.equal(COLOR_SCHEMES.memory.graphHighlightColor, '#9e009e');
  assert.equal(COLOR_SCHEMES['nvidia-gpu'].graphColor, '#005128');   // his GPU/VRAM tiles
  assert.equal(COLOR_SCHEMES['nvidia-gpu'].graphHighlightColor, '#2fb000');
  assert.equal(COLOR_SCHEMES['amd-cpu'].graphColor, '#510e00');      // his CPU tiles
  assert.equal(COLOR_SCHEMES['amd-cpu'].graphHighlightColor, '#9e2000');
  // Owner requirement: AMD GPU red must read DIFFERENT from AMD CPU red
  // (AMD CPU + AMD GPU users distinguish tiles by color alone).
  assert.notEqual(COLOR_SCHEMES['amd-gpu'].graphColor, COLOR_SCHEMES['amd-cpu'].graphColor);
  assert.notEqual(COLOR_SCHEMES['amd-gpu'].graphHighlightColor, COLOR_SCHEMES['amd-cpu'].graphHighlightColor);
  // v1.6.1.0: Intel GPU palette — PROPOSED (owner veto pending; he judges
  // color on the physical deck). Pinned like the rest so any change is a
  // deliberate act. Intel brand blue #0071C5 line on a dark azure fill,
  // distinct from the Intel-CPU light blue (same-family-different-shade
  // pattern as AMD CPU vs AMD GPU).
  assert.equal(COLOR_SCHEMES['intel-gpu'].graphColor, '#002f51');
  assert.equal(COLOR_SCHEMES['intel-gpu'].graphHighlightColor, '#0071c5');
  assert.notEqual(COLOR_SCHEMES['intel-gpu'].graphColor, COLOR_SCHEMES['intel-cpu'].graphColor);
  assert.notEqual(COLOR_SCHEMES['intel-gpu'].graphHighlightColor, COLOR_SCHEMES['intel-cpu'].graphHighlightColor);
});

test('classifySensor: the owner\'s seven VSB labels with his detected vendors', () => {
  // His box: Ryzen (AMD CPU) + Radeon iGPU + RTX 5090 (multi-GPU)
  const v = { cpuVendor: 'amd', gpuVendors: ['amd', 'nvidia'] };
  assert.equal(classifySensor('Physical Memory Used', v).scheme, 'memory');
  assert.equal(classifySensor('Physical Memory Load', v).scheme, 'memory');
  assert.equal(classifySensor('Total CPU Usage', v).scheme, 'amd-cpu');
  assert.equal(classifySensor('CPU (Tctl/Tdie)', v).scheme, 'amd-cpu');
  // VRAM follows the GPU vendor, not Memory; multi-GPU prefers the discrete card
  assert.equal(classifySensor('GPU Memory Usage', v).scheme, 'nvidia-gpu');
  assert.equal(classifySensor('GPU Temperature', v).scheme, 'nvidia-gpu');
  assert.equal(classifySensor('GPU D3D Usage', v).scheme, 'nvidia-gpu');
});

test('classifySensor: Intel box, AMD-only GPU box, label hints, no detection', () => {
  const intel = { cpuVendor: 'intel', gpuVendors: ['intel'] };
  assert.equal(classifySensor('Total CPU Usage', intel).scheme, 'intel-cpu');
  // v1.6.1.0: Intel GPU HAS a palette (Intel brand blue) => intel-gpu scheme
  const c = classifySensor('GPU Temperature', intel);
  assert.equal(c.category, 'gpu');
  assert.equal(c.vendor, 'intel');
  assert.equal(c.scheme, 'intel-gpu');
  const amdOnly = { cpuVendor: 'intel', gpuVendors: ['amd'] };
  assert.equal(classifySensor('GPU Temperature', amdOnly).scheme, 'amd-gpu');
  assert.equal(classifySensor('GPU D3D Usage', amdOnly).scheme, 'amd-gpu');
  // Label vendor hints beat system detection
  assert.equal(classifySensor('CPU (Ryzen 7 9800X3D)', { cpuVendor: 'intel', gpuVendors: [] }).scheme, 'amd-cpu');
  assert.equal(classifySensor('GPU (Radeon RX 7900 XTX)', { cpuVendor: null, gpuVendors: ['nvidia'] }).scheme, 'amd-gpu');
  // v1.6.1.0: Intel GPU label hints (Arc discrete / Iris / UHD)
  assert.equal(classifySensor('GPU (Intel Arc A770)', { cpuVendor: null, gpuVendors: [] }).scheme, 'intel-gpu');
  assert.equal(classifySensor('GPU (Intel(R) Iris(TM) Xe Graphics)', { cpuVendor: null, gpuVendors: [] }).scheme, 'intel-gpu');
  // Multi-GPU: discrete vendor wins for generic labels (nvidia > amd > intel)
  assert.equal(classifySensor('GPU Temperature', { cpuVendor: null, gpuVendors: ['intel', 'nvidia'] }).scheme, 'nvidia-gpu');
  assert.equal(classifySensor('GPU Temperature', { cpuVendor: null, gpuVendors: ['intel', 'amd'] }).scheme, 'amd-gpu');
  assert.equal(classifySensor('GPU Memory Usage', { cpuVendor: null, gpuVendors: ['intel'] }).scheme, 'intel-gpu');
  // No detection at all => no scheme; unknown category => nothing
  assert.equal(classifySensor('Total CPU Usage', { cpuVendor: null, gpuVendors: [] }).scheme, null);
  assert.equal(classifySensor('GPU Temperature', {}).scheme, null);
  assert.equal(classifySensor('Sound Level', intel).category, null);
  assert.equal(classifySensor('', intel).category, null);
});

test('parseCpuVendor / parseGpuVendors: real reg.exe output shapes', () => {
  const cpuOut = '\r\nHKEY_LOCAL_MACHINE\\HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0\r\n' +
    '    VendorIdentifier    REG_SZ    AuthenticAMD\r\n\r\n';
  assert.equal(parseCpuVendor(cpuOut), 'amd');
  assert.equal(parseCpuVendor('    VendorIdentifier    REG_SZ    GenuineIntel\r\n'), 'intel');
  assert.equal(parseCpuVendor('nothing here'), null);
  assert.equal(parseCpuVendor(''), null);
  const gpuOut = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\...\\0001\r\n' +
    '    DriverDesc    REG_SZ    AMD Radeon(TM) Graphics\r\n\r\n' +
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\...\\0002\r\n' +
    '    DriverDesc    REG_SZ    NVIDIA GeForce RTX 5090\r\n\r\n';
  assert.deepEqual(parseGpuVendors(gpuOut), ['amd', 'nvidia']);
  assert.deepEqual(parseGpuVendors(''), []);
  assert.deepEqual(parseGpuVendors('    DriverDesc    REG_SZ    Intel(R) UHD Graphics\r\n'), ['intel']);
  // v1.6.1.0: Intel Arc discrete + Iris integrated DriverDesc shapes
  assert.deepEqual(parseGpuVendors('    DriverDesc    REG_SZ    Intel(R) Arc(TM) Arc A770 Graphics\r\n'), ['intel']);
  assert.deepEqual(parseGpuVendors('    DriverDesc    REG_SZ    Intel(R) Iris(TM) Xe Graphics\r\n'), ['intel']);
  // Multi-GPU: Intel iGPU + NVIDIA dGPU (registry order preserved)
  const intelNvidia = '    DriverDesc    REG_SZ    Intel(R) UHD Graphics 770\r\n' +
    '    DriverDesc    REG_SZ    NVIDIA GeForce RTX 5090\r\n';
  assert.deepEqual(parseGpuVendors(intelNvidia), ['intel', 'nvidia']);
  // iGPU + Arc dGPU (both Intel) dedupe to one 'intel'
  const dualIntel = '    DriverDesc    REG_SZ    Intel(R) UHD Graphics 770\r\n' +
    '    DriverDesc    REG_SZ    Intel(R) Arc(TM) Arc A750 Graphics\r\n';
  assert.deepEqual(parseGpuVendors(dualIntel), ['intel']);
  // Intel + AMD mixed (registry order)
  const intelAmd = '    DriverDesc    REG_SZ    AMD Radeon(TM) Graphics\r\n' +
    '    DriverDesc    REG_SZ    Intel(R) Arc(TM) Arc A770 Graphics\r\n';
  assert.deepEqual(parseGpuVendors(intelAmd), ['amd', 'intel']);
});

test('normalizeSettings: legacy settings keep manual colors; fresh tiles get auto', () => {
  const legacy = { sensor: 'Physical Memory Used', title: 'MEM', graphColor: '#123456' };
  const n = normalizeSettings(legacy);
  assert.equal(n.colorScheme, 'custom');           // never auto-repaint pre-field tiles
  assert.equal(n.graphColor, '#123456');
  assert.equal(n.sensor, 'Physical Memory Used');
  assert.equal(normalizeSettings({}).colorScheme, 'auto');    // fresh tile
  assert.equal(normalizeSettings(null).colorScheme, 'auto');
  assert.equal(normalizeSettings({ colorScheme: 'memory' }).colorScheme, 'memory');
  assert.equal(normalizeSettings({ colorScheme: 'amd-cpu', sensor: 'X' }).sensor, 'X');
});

test('schemePatch / applyScheme: pure, pinning, unknown scheme => null', () => {
  const base = defaultSettings();
  assert.deepEqual(schemePatch('amd-cpu'), { graphColor: '#510e00', graphHighlightColor: '#9e2000' });
  assert.deepEqual(schemePatch('intel-gpu'), { graphColor: '#002f51', graphHighlightColor: '#0071c5' });   // v1.6.1.0
  assert.equal(schemePatch('nope'), null);
  const out = applyScheme(base, 'memory');
  assert.equal(out.graphColor, '#3f0051');
  assert.equal(out.graphHighlightColor, '#9e009e');
  assert.equal(out.colorScheme, 'memory');
  assert.notEqual(out, base);
  assert.equal(base.graphColor, '#14532d');   // input untouched
  assert.equal(base.colorScheme, 'auto');
  assert.equal(applyScheme(base, 'nope'), null);
  const ig = applyScheme(base, 'intel-gpu');                 // v1.6.1.0 pin path
  assert.equal(ig.graphColor, '#002f51');
  assert.equal(ig.graphHighlightColor, '#0071c5');
  assert.equal(ig.colorScheme, 'intel-gpu');
});

test('defaultSettings carries colorScheme auto (fresh tiles get vendor-aware defaults)', () => {
  assert.equal(defaultSettings().colorScheme, 'auto');
});

test('scheme-applied tile renders with the palette colors in the SVG', () => {
  const s = applyScheme(defaultSettings(), 'nvidia-gpu');
  s.sensor = 'GPU Temperature';
  s.title = 'Temp';
  const svg = decodeDataUri(renderTile(s, '60\u00B0C', warmed(60, 0, 100)));
  assert.ok(svg.includes('#005128'));
  assert.ok(svg.includes('#2fb000'));
});

test('intel-gpu scheme tile renders with the Intel-blue palette in the SVG (v1.6.1.0)', () => {
  const s = applyScheme(defaultSettings(), 'intel-gpu');
  s.sensor = 'GPU Temperature';
  s.title = 'Temp';
  const svg = decodeDataUri(renderTile(s, '60\u00B0C', warmed(60, 0, 100)));
  assert.ok(svg.includes('#002f51'));
  assert.ok(svg.includes('#0071c5'));
});

// ------------------------------------------------- text position presets (v1.3.0.0)

test('position presets: canonical centered + raised pairs', () => {
  assert.deepEqual(POSITION_PRESETS.centered, { titleY: '49', valueY: '105' });
  assert.deepEqual(POSITION_PRESETS.raised, { titleY: '35', valueY: '91' });
});

test('positionPresetFor: matches pairs exactly, else custom', () => {
  assert.equal(positionPresetFor({ titleY: '49', valueY: '105' }), 'centered');
  assert.equal(positionPresetFor({ titleY: '35', valueY: '91' }), 'raised');
  assert.equal(positionPresetFor({ titleY: '35', valueY: '81' }), 'custom');   // owner's MEM tune
  assert.equal(positionPresetFor({ titleY: '49', valueY: '91' }), 'custom');   // mixed pair
  assert.equal(positionPresetFor({ titleY: ' 49 ', valueY: ' 105 ' }), 'centered'); // trimmed
  assert.equal(positionPresetFor({}), 'custom');
  assert.equal(positionPresetFor(null), 'custom');
  assert.equal(positionPresetFor(undefined), 'custom');
});

test('applyPositionPreset: fresh copy each call; unknown name => null', () => {
  const p = applyPositionPreset('raised');
  assert.deepEqual(p, { titleY: '35', valueY: '91' });
  p.titleY = '0';                       // mutating the copy must not touch the source
  assert.equal(POSITION_PRESETS.raised.titleY, '35');
  assert.equal(applyPositionPreset('nope'), null);
  assert.equal(applyPositionPreset('custom'), null);   // 'custom' is a UI state, not a preset
});

test('defaults are centered (v1.3.0.0): fresh tiles get the angled-stand layout', () => {
  const d = defaultSettings();
  assert.equal(d.titleY, '49');
  assert.equal(d.valueY, '105');
  assert.equal(positionPresetFor(d), 'centered');
});

test('preset round-trip through renderTile: centered vs raised shift both baselines 14px', () => {
  const ys = (uri) => (decodeDataUri(uri).match(/<text [^>]*y="(\d+)"/g) || [])
    .map((m) => Number(m.match(/y="(\d+)"/)[1]));
  const s = defaultSettings();
  assert.deepEqual(ys(renderTile(s, '50%', null)), [49, 105]);            // title, value
  assert.deepEqual(ys(renderTile(Object.assign({}, s, applyPositionPreset('raised')), '50%', null)), [35, 91]);
});

// ---------------------------------------------------------------- goldens

test('golden: MEM live tile (GB trio, tuned baseline 81, warmed graph)', () => {
  golden('mem-live', decodeDataUri(renderTile(MEM, '29.0GB', warmed(29, 0, 32))));
});

test('golden: MEM offline tile', () => {
  golden('mem-offline', decodeDataUri(renderOffline(MEM)));
});

test('golden: percent tile with graph', () => {
  golden('pct-live', decodeDataUri(renderTile(PCT, '74%', warmed(74, 0, 100))));
});

test('golden: temperature tile with graph', () => {
  golden('temp-live', decodeDataUri(renderTile(TEMP, '60\u00B0', warmed(60, 0, 100))));
});

test('golden: ERROR tile (sensor configured, value missing)', () => {
  // Configured sensor absent from the registry => ERROR. (The v1.1.0.0
  // semantics put an UNCONFIGURED tile here too; that case now reads
  // NO SENSOR and has its own golden below.)
  golden('error-live', decodeDataUri(renderTile(ERR, valueTextOf({ settings: ERR }), new GraphBuffer())));
});

test('golden: NO SENSOR tile (never configured — points at the gear icon)', () => {
  golden('no-sensor-live', decodeDataUri(renderTile(S(), valueTextOf({}), new GraphBuffer())));
});

test('golden: graph-off tile', () => {
  golden('nograph-live', decodeDataUri(renderTile(NOGRAPH, '7%', warmed(7, 0, 100))));
});

// ------------------------------------------------------------ performance

test('render throughput: 6 tiles x 200 frames stays fast (pathology guard)', () => {
  const tiles = [MEM, PCT, TEMP, ERR, BOOL, NOGRAPH];
  const graphs = [warmed(29, 0, 32), warmed(74, 0, 100), warmed(60, 0, 100), new GraphBuffer(), new GraphBuffer(), warmed(7, 0, 100)];
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 200; i++) {
    for (let j = 0; j < tiles.length; j++) {
      renderTile(tiles[j], '29.0GB', graphs[j]);
    }
    renderOffline(MEM);
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  // 1200 renders + 200 offline tiles. Real cost is single-digit ms; the bound
  // catches pathological regressions (accidental O(n^2) geometry), not noise.
  assert.ok(ms < 500, `render pass took ${ms.toFixed(1)}ms`);
});

test('renderer version is exported (cutover debug-log handle)', () => {
  assert.equal(typeof RENDERER_VERSION, 'string');
  assert.ok(RENDERER_VERSION.startsWith('cleanroom'));
});

// ------------------------------------------------- per-sensor format memory (v1.2.0.2)

test('FORMAT_KEYS covers exactly the format package', () => {
  assert.deepEqual([...FORMAT_KEYS].sort(), ['decimals', 'divisor', 'graphMax', 'graphMin', 'unit']);
});

test('formatDefaultsFor: memory labels get the GB package', () => {
  for (const label of ['Physical Memory Used', 'Memory Used', 'VRAM Used', 'RAM Used', 'Swap Space']) {
    const d = formatDefaultsFor(label);
    assert.equal(d.unit, 'GB', label);
    assert.equal(d.divisor, '1024', label);
    assert.equal(d.decimals, '1', label);
    assert.equal(d.graphMin, '0', label);
    assert.equal(d.graphMax, '64', label);
  }
});

test('formatDefaultsFor: percent/temp/unknown take native unit with 0-100 band', () => {
  for (const label of ['Total CPU Usage', 'GPU Temperature', 'CPU (Tctl/Tdie)', 'Fan #1', 'Core Voltage', '']) {
    const d = formatDefaultsFor(label);
    assert.equal(d.unit, '', label);
    assert.equal(d.divisor, '1', label);
    assert.equal(d.decimals, '0', label);
    assert.equal(d.graphMin, '0', label);
    assert.equal(d.graphMax, '100', label);
  }
});

test('parseFormatMap: empty/malformed/non-object => {} (never bricks the inspector)', () => {
  assert.deepEqual(parseFormatMap(''), {});
  assert.deepEqual(parseFormatMap(undefined), {});
  assert.deepEqual(parseFormatMap(null), {});
  assert.deepEqual(parseFormatMap('{oops'), {});
  assert.deepEqual(parseFormatMap('[1,2]'), {});
  assert.deepEqual(parseFormatMap('"str"'), {});
  assert.deepEqual(parseFormatMap('{"A":{"unit":"GB"}}'), { A: { unit: 'GB' } });
});

test('stringifyFormatMap round-trips through parseFormatMap', () => {
  const map = { 'Physical Memory Used': { decimals: '1', divisor: '1024', unit: 'GB', graphMin: '0', graphMax: '32' } };
  assert.deepEqual(parseFormatMap(stringifyFormatMap(map)), map);
  assert.equal(stringifyFormatMap(null), '{}');
});

test('saveFormatUnder: stores only FORMAT_KEYS, keyed by trimmed label', () => {
  const s = S({ decimals: '1', divisor: '1024', unit: 'GB', graphMin: '0', graphMax: '32', title: 'MEM', colorScheme: 'custom' });
  const map = saveFormatUnder({}, '  Physical Memory Used  ', s);
  assert.deepEqual(map['Physical Memory Used'], { decimals: '1', divisor: '1024', unit: 'GB', graphMin: '0', graphMax: '32' });
  assert.equal('title' in map['Physical Memory Used'], false);
  assert.equal('colorScheme' in map['Physical Memory Used'], false);
  assert.deepEqual(saveFormatUnder({ A: { unit: 'GB' } }, '   ', s), { A: { unit: 'GB' } });  // blank label => unchanged
});

test('formatPatchFor: saved entry wins; missing entry => category defaults; string input parses', () => {
  const book = { 'Physical Memory Used': { decimals: '2', divisor: '1000', unit: 'GBi', graphMin: '5', graphMax: '40' } };
  assert.deepEqual(formatPatchFor(book, 'Physical Memory Used'),
    { decimals: '2', divisor: '1000', unit: 'GBi', graphMin: '5', graphMax: '40' });
  assert.deepEqual(formatPatchFor(book, 'Total CPU Usage'),
    { unit: '', divisor: '1', decimals: '0', graphMin: '0', graphMax: '100' });
  // The persisted shape is a JSON string — formatPatchFor accepts it directly
  assert.equal(formatPatchFor(stringifyFormatMap(book), 'Physical Memory Used').unit, 'GBi');
  // Missing entry keys fall back to '' rather than undefined
  const partial = formatPatchFor({ X: { unit: '%' } }, 'X');
  assert.deepEqual(partial, { decimals: '', divisor: '', unit: '%', graphMin: '', graphMax: '' });
});

// v1.4.0.0 (owner Run 2 item 2): the title follows the sensor like the
// format package — per-sensor title book + family presets on first visit.
test('presetTitleFor: family presets match the owner\'s tile naming', () => {
  assert.equal(presetTitleFor('GPU Temperature'), 'Temp');
  assert.equal(presetTitleFor('CPU (Tctl/Tdie)'), 'Temp');
  assert.equal(presetTitleFor('Physical Memory Used'), 'MEM');
  assert.equal(presetTitleFor('GPU Memory Usage'), 'VRAM');
  assert.equal(presetTitleFor('Total CPU Usage'), 'CPU');
  assert.equal(presetTitleFor('GPU D3D Usage'), 'GPU');
  assert.equal(presetTitleFor('Pump Fan Speed'), 'RPM');
  assert.equal(presetTitleFor('+12V Voltage'), 'V');
  assert.equal(presetTitleFor('CPU Package Power'), 'W');
  assert.equal(presetTitleFor('Core Clock'), 'Clock');
  assert.equal(presetTitleFor('Data Read Rate'), 'Data');   // fallback: first word
  assert.equal(presetTitleFor(''), '');
  assert.equal(presetTitleFor(null), '');
});

test('title book: round-trips, corruption-tolerant, banks trimmed values', () => {
  const map = { 'Physical Memory Used': 'MEM' };
  assert.deepEqual(parseTitleMap(stringifyTitleMap(map)), map);
  assert.equal(stringifyTitleMap(null), '{}');
  assert.deepEqual(parseTitleMap('{corrupt'), {});
  assert.deepEqual(parseTitleMap('[1,2]'), {});
  assert.deepEqual(parseTitleMap(''), {});
  const saved = saveTitleUnder({}, '  GPU Temperature  ', '  Temp!  ');
  assert.equal(saved['GPU Temperature'], 'Temp!');
  assert.deepEqual(saveTitleUnder({}, 'X', '   '), {});        // blank title => nothing banked
  assert.deepEqual(saveTitleUnder({}, '  ', 'T'), {});          // blank label => nothing banked
});

test('titlePatchFor: banked title wins; first visit => family preset; no sensor => null', () => {
  const book = { 'GPU Temperature': 'Temp!' };
  assert.deepEqual(titlePatchFor(book, 'GPU Temperature'), { title: 'Temp!' });
  assert.deepEqual(titlePatchFor(book, 'Total CPU Usage'), { title: 'CPU' });
  assert.equal(titlePatchFor(book, ''), null);
  // The persisted shape is a JSON string — accepted directly
  assert.deepEqual(titlePatchFor(stringifyTitleMap(book), 'GPU Temperature'), { title: 'Temp!' });
});

test('title round-trip: hand title survives a sensor detour (Run 2 item 2)', () => {
  // Legacy tile: hand-titled "MEM", no title book yet (the owner's shape)
  let draft = S({ sensor: 'Physical Memory Used', title: 'MEM', titleMap: '' });
  // --- switch to GPU Temperature. Inspector order matters: the change
  //     handler reads the controls into draft FIRST (draft.sensor is already
  //     the NEW sensor), then applyKnobChange('sensor') banks under the OLD
  //     sensor (lastSensorDraft) and loads the new one's entry. ---
  draft.sensor = 'GPU Temperature';
  draft.titleMap = stringifyTitleMap(saveTitleUnder(parseTitleMap(draft.titleMap), 'Physical Memory Used', draft.title));
  Object.assign(draft, titlePatchFor(parseTitleMap(draft.titleMap), draft.sensor));
  assert.equal(draft.title, 'Temp');                       // first visit => family preset
  // --- hand edit under the new sensor banks there ---
  draft.title = 'GPU T';
  draft.titleMap = stringifyTitleMap(saveTitleUnder(parseTitleMap(draft.titleMap), draft.sensor, draft.title));
  // --- switch back to Physical Memory Used ---
  draft.sensor = 'Physical Memory Used';
  draft.titleMap = stringifyTitleMap(saveTitleUnder(parseTitleMap(draft.titleMap), 'GPU Temperature', draft.title));
  Object.assign(draft, titlePatchFor(parseTitleMap(draft.titleMap), draft.sensor));
  assert.equal(draft.title, 'MEM');                        // hand title restored, never lost
});

test('switch round-trip: MEM GB package survives a detour through a % sensor', () => {
  // Legacy tile: GB trio, no format book yet (the owner's MEM tile shape)
  let draft = S({
    sensor: 'Physical Memory Used', title: 'MEM',
    decimals: '1', divisor: '1024', unit: 'GB', graphMin: '0', graphMax: '32',
    formatMap: '',
  });
  // --- switch to Total CPU Usage (inspector applyKnobChange('sensor') logic) ---
  draft.formatMap = stringifyFormatMap(saveFormatUnder(parseFormatMap(draft.formatMap), 'Physical Memory Used', draft));
  Object.assign(draft, formatPatchFor(parseFormatMap(draft.formatMap), 'Total CPU Usage'));
  assert.equal(draft.unit, ''); assert.equal(draft.divisor, '1');
  assert.equal(draft.decimals, '0'); assert.equal(draft.graphMax, '100');
  // ...and the live sample formats sanely (the old bug: "0.0GB")
  const f = formatValue(draft, '19.7 %', '19.7');
  assert.equal(f.display, '19 %');
  // --- switch back: the saved GB package returns ---
  draft.formatMap = stringifyFormatMap(saveFormatUnder(parseFormatMap(draft.formatMap), 'Total CPU Usage', draft));
  Object.assign(draft, formatPatchFor(parseFormatMap(draft.formatMap), 'Physical Memory Used'));
  assert.equal(draft.unit, 'GB'); assert.equal(draft.divisor, '1024');
  assert.equal(draft.decimals, '1'); assert.equal(draft.graphMax, '32');
  const g = formatValue(draft, '29,825 MB', '29825');
  assert.equal(g.display, '29.1 GB');
  // The book keeps both sensors' setups
  const book = parseFormatMap(draft.formatMap);
  assert.equal(book['Physical Memory Used'].unit, 'GB');
  assert.equal(book['Total CPU Usage'].divisor, '1');
});

test('manual format edit saves under the CURRENT sensor (tuning sticks per sensor)', () => {
  let draft = S({ sensor: 'Total CPU Usage', decimals: '0', divisor: '1', unit: '', graphMin: '0', graphMax: '100' });
  // User hand-sets a scaled unit while on the CPU sensor:
  draft.unit = 'GiB'; draft.divisor = '1024';
  draft.formatMap = stringifyFormatMap(saveFormatUnder(parseFormatMap(draft.formatMap), draft.sensor, draft));
  assert.equal(parseFormatMap(draft.formatMap)['Total CPU Usage'].unit, 'GiB');
  // Revisiting the sensor loads the tuning back:
  const patch = formatPatchFor(parseFormatMap(draft.formatMap), 'Total CPU Usage');
  assert.equal(patch.unit, 'GiB'); assert.equal(patch.divisor, '1024');
});

test('normalizeSettings: formatMap passes through as string; legacy => ""', () => {
  const legacy = normalizeSettings({ sensor: 'X', title: 'MEM' });
  assert.equal(legacy.formatMap, '');
  assert.equal(legacy.colorScheme, 'custom');   // legacy color rule intact
  const withBook = normalizeSettings({ sensor: 'X', formatMap: '{"A":{"unit":"GB"}}' });
  assert.equal(withBook.formatMap, '{"A":{"unit":"GB"}}');
  assert.deepEqual(parseFormatMap(withBook.formatMap), { A: { unit: 'GB' } });
  assert.equal(defaultSettings().formatMap, '');
});

// ------------------------------------------------- poll-rate knob (v1.5.1.0)

test('POLL_RATES_MS: the four owner-chosen rates, ascending, 2 s default inside', () => {
  assert.deepEqual(POLL_RATES_MS, [500, 1000, 2000, 3000]);
  assert.equal(DEFAULT_POLL_RATE_MS, 2000);
  assert.ok(POLL_RATES_MS.includes(DEFAULT_POLL_RATE_MS), 'default must be an offered rate');
});

test('parsePollRate: the four rates (number or string); everything else => null', () => {
  assert.equal(parsePollRate(500), 500);
  assert.equal(parsePollRate('1000'), 1000);
  assert.equal(parsePollRate(2000), 2000);
  assert.equal(parsePollRate('3000'), 3000);
  assert.equal(parsePollRate(1500), null);      // not offered
  assert.equal(parsePollRate(0), null);
  assert.equal(parsePollRate(-500), null);
  assert.equal(parsePollRate('fast'), null);
  assert.equal(parsePollRate(null), null);
  assert.equal(parsePollRate(undefined), null);
  assert.equal(parsePollRate({}), null);
});