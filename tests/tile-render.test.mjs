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
  renderTile, renderOffline, valueTextOf, decodeDataUri,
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
  assert.equal(f.display, '28.9GB'); // 29555/1024 = 28.862 -> toFixed(1)
  assert.ok(Math.abs(f.graphValue - 29555 / 1024) < 1e-9);
});

test('formatValue: no-divisor path truncates the raw fraction', () => {
  const f = formatValue(S({ decimals: '1' }), '44.46 %', '44.46');
  assert.equal(f.display, '44.4%');
  assert.equal(f.graphValue, 44.46);
});

test('formatValue: integers stay clean with default decimals', () => {
  const f = formatValue(S(), '29,555 MB', '29555');
  assert.equal(f.display, '29555MB');
  assert.equal(f.graphValue, 29555);
});

test('formatValue: unit override beats the formatted token; auto otherwise', () => {
  const over = formatValue(S({ unit: 'GiB' }), '29,555 MB', '29555');
  assert.equal(over.display, '29555GiB');
  const auto = formatValue(S(), '29,555 MB', '29555');
  assert.equal(auto.display, '29555MB');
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