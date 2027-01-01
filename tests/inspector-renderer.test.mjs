// inspector-renderer.test.mjs — gates the inspector's classic renderer build.
//
// The property inspector loads ui/tile-render-classic.js (a generated classic
// script — see scripts/make-inspector-renderer.mjs). These tests prove the
// generated build is behaviorally identical to the ESM module:
//   1. same export surface, same RENDERER_VERSION;
//   2. byte-identical renderTile/renderOffline output on golden settings;
//   3. the file ON DISK is not stale (regeneration gate — any renderer change
//      must be followed by `node scripts/make-inspector-renderer.mjs`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as esm from '../bin/tile-render.mjs';
import {
  generateRendererClassic,
  collectExportNames,
  generateFromFile,
  SRC_PATH,
  OUT_PATH,
} from '../scripts/make-inspector-renderer.mjs';

const src = readFileSync(SRC_PATH, 'utf8');
const classicCode = generateRendererClassic(src);

function loadClassic(code) {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  assert.ok(sandbox.TileRender, 'generated build must attach globalThis.TileRender');
  return sandbox.TileRender;
}
const classic = loadClassic(classicCode);

// Golden settings: the owner's MEM tile (formatting trio + graph scale),
// bare defaults, and graph-disabled.
function goldenSettings(kind) {
  const base = esm.defaultSettings();
  if (kind === 'mem') {
    return Object.assign(base, {
      sensor: 'Physical Memory Used', title: 'MEM',
      valueColor: '#a855f7', valueSize: '28', valueY: '81',
      decimals: '1', divisor: '1024', unit: 'GB',
      graphColor: '#3f0051', graphHighlightColor: '#9e009e', graphMax: '32',
    });
  }
  if (kind === 'nograph') return Object.assign(base, { graphEnabled: '0', title: 'GPU' });
  return base;
}

function seededGraph(mod, value) {
  const gb = new mod.GraphBuffer();
  for (let i = 0; i < 30; i++) gb.push(value, 0, 100);
  return gb;
}

test('classic build exposes the same export surface as the ESM module', () => {
  const esmNames = Object.keys(esm).sort();
  const classicNames = Object.keys(classic).sort();
  assert.deepEqual(classicNames, esmNames);
  assert.deepEqual(collectExportNames(src).sort(), esmNames);
});

test('classic build reports the same renderer version', () => {
  assert.equal(classic.RENDERER_VERSION, esm.RENDERER_VERSION);
  assert.equal(classic.RENDERER_VERSION, 'cleanroom-1.4.5');
});

for (const kind of ['mem', 'default', 'nograph']) {
  test(`renderTile is byte-identical (golden: ${kind})`, () => {
    const s = goldenSettings(kind);
    const f1 = esm.formatValue(s, kind === 'mem' ? '29,941 MB' : '65 °C', kind === 'mem' ? '29941' : '65');
    const f2 = classic.formatValue(s, kind === 'mem' ? '29,941 MB' : '65 °C', kind === 'mem' ? '29941' : '65');
    // spread: vm-realm results carry a different Object.prototype — normalize
    // to this realm before deep comparison (schema values are flat strings)
    assert.deepEqual({ ...f2 }, f1);
    const a = esm.renderTile(s, f1.display, seededGraph(esm, f1.graphValue));
    const b = classic.renderTile(s, f2.display, seededGraph(classic, f2.graphValue));
    assert.equal(b, a);
  });
}

test('renderOffline is byte-identical (golden: mem)', () => {
  const s = goldenSettings('mem');
  assert.equal(classic.renderOffline(s), esm.renderOffline(s));
});

test('defaultSettings + valueTextOf + settingsFromSettingsPush agree (ESM <-> classic)', () => {
  assert.deepEqual({ ...classic.defaultSettings() }, esm.defaultSettings());
  assert.equal(classic.valueTextOf({ lastSensorValue: '29.2GB' }), '29.2GB');
  // v1.1.0.1 semantics: configured-but-missing => ERROR; unconfigured => NO SENSOR.
  assert.equal(classic.valueTextOf({ settings: { sensor: 'X' } }), 'ERROR');
  assert.equal(classic.valueTextOf({}), 'NO SENSOR');
  assert.equal(classic.valueTextOf({}), esm.valueTextOf({}));
  const push = { controller: 'Keypad', settings: { sensor: 'S', title: 'T' } };
  assert.deepEqual({ ...classic.settingsFromSettingsPush(push) }, esm.settingsFromSettingsPush(push));
  assert.equal(classic.settingsFromSettingsPush({ controller: 'Keypad' }), esm.settingsFromSettingsPush({ controller: 'Keypad' }));
});

test('color-scheme surface agrees (ESM <-> classic)', () => {
  // vm-realm objects carry a different Object.prototype — JSON round-trips
  // normalize both sides to this realm before deep comparison.
  const rt = (o) => JSON.parse(JSON.stringify(o));
  assert.deepEqual(rt(classic.COLOR_SCHEMES), rt(esm.COLOR_SCHEMES));
  const v = { cpuVendor: 'amd', gpuVendors: ['amd', 'nvidia'] };
  for (const label of ['Physical Memory Used', 'Total CPU Usage', 'CPU (Tctl/Tdie)',
                       'GPU Memory Usage', 'GPU Temperature', 'GPU D3D Usage', 'Sound Level']) {
    assert.deepEqual(rt(classic.classifySensor(label, v)), rt(esm.classifySensor(label, v)), label);
  }
  assert.deepEqual(rt(classic.normalizeSettings({ sensor: 'S' })), rt(esm.normalizeSettings({ sensor: 'S' })));
  assert.deepEqual(rt(classic.schemePatch('memory')), rt(esm.schemePatch('memory')));
  assert.equal(classic.applyScheme(esm.defaultSettings(), 'amd-cpu').graphColor,
               esm.applyScheme(esm.defaultSettings(), 'amd-cpu').graphColor);
  const gpuOut = '    DriverDesc    REG_SZ    NVIDIA GeForce RTX 5090\r\n';
  assert.deepEqual(rt(classic.parseGpuVendors(gpuOut)), rt(esm.parseGpuVendors(gpuOut)));
  assert.equal(classic.parseCpuVendor('VendorIdentifier    REG_SZ    AuthenticAMD'), 'amd');
  // v1.6.1.0: Intel GPU paths agree across realms too
  const vi = { cpuVendor: 'intel', gpuVendors: ['intel'] };
  const vm = { cpuVendor: null, gpuVendors: ['intel', 'nvidia'] };
  for (const [label, vendors] of [['GPU Temperature', vi], ['GPU Memory Usage', vi],
                                  ['Total CPU Usage', vi], ['GPU Temperature', vm],
                                  ['GPU (Intel Arc A770)', vm]]) {
    assert.deepEqual(rt(classic.classifySensor(label, vendors)), rt(esm.classifySensor(label, vendors)), label);
  }
  assert.equal(classic.classifySensor('GPU Temperature', vi).scheme, 'intel-gpu');
  assert.deepEqual(rt(classic.schemePatch('intel-gpu')), rt(esm.schemePatch('intel-gpu')));
  assert.equal(classic.applyScheme(esm.defaultSettings(), 'intel-gpu').graphHighlightColor,
               esm.applyScheme(esm.defaultSettings(), 'intel-gpu').graphHighlightColor);
  const intelOut = '    DriverDesc    REG_SZ    Intel(R) Arc(TM) Arc A770 Graphics\r\n';
  assert.deepEqual(rt(classic.parseGpuVendors(intelOut)), rt(esm.parseGpuVendors(intelOut)));
});

test('generated file on disk is fresh (staleness gate)', () => {
  let onDisk;
  try {
    onDisk = readFileSync(OUT_PATH, 'utf8');
  } catch {
    assert.fail(`ui/tile-render-classic.js missing — run: node scripts/make-inspector-renderer.mjs`);
  }
  assert.equal(onDisk, generateFromFile(), 'ui/tile-render-classic.js is STALE — regenerate it');
});