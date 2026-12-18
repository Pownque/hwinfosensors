#!/usr/bin/env node
// make-inspector-renderer.mjs — generates ui/tile-render-classic.js from
// bin/tile-render.mjs so the property inspector can render live previews.
//
// WHY: the inspector is a plain webview page; classic <script> tags load there
// reliably (sdpi-components.js is classic — the 5e store plugin's inspector
// proves the pattern), while ES-module imports from the app's inspector
// context are not guaranteed. This generator keeps ONE source of truth:
// strip `export` keywords, wrap in a strict IIFE, attach the module's export
// surface as globalThis.TileRender.
//
// The shipped ui/tile-render-classic.js must be regenerated after ANY change
// to bin/tile-render.mjs — tests/inspector-renderer.test.mjs fails on a stale
// generated file (staleness gate).
//
// Usage: node scripts/make-inspector-renderer.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..');
export const SRC_PATH = join(PLUGIN_ROOT, 'bin', 'tile-render.mjs');
export const OUT_PATH = join(PLUGIN_ROOT, 'ui', 'tile-render-classic.js');

// All names this module exports (inline `export const/function/class` and any
// trailing `export { ... }` list).
export function collectExportNames(srcText) {
  const names = [];
  let m;
  const reInline = /^export\s+(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = reInline.exec(srcText)) !== null) names.push(m[1]);
  const reList = /^export\s*\{([^}]*)\}/gm;
  while ((m = reList.exec(srcText)) !== null) {
    for (const part of m[1].split(',')) {
      const t = part.trim();
      if (!t) continue;
      const alias = t.includes(' as ') ? t.split(' as ')[1].trim() : t;
      if (!names.includes(alias)) names.push(alias);
    }
  }
  return names;
}

export function generateRendererClassic(srcText) {
  if (/^\s*import\s/m.test(srcText)) {
    throw new Error('renderer source contains imports — classic build not supported');
  }
  const names = collectExportNames(srcText);
  if (names.length === 0) throw new Error('no exports found in renderer source');
  const body = srcText.replace(/^export\s+(?=(?:const|let|var|function|class)\s)/gm, '');
  const bag = names.map((n) => `    ${n}`).join(',\n');
  return [
    '// GENERATED FILE — do not edit. Source of truth: bin/tile-render.mjs.',
    '// Regenerate: node scripts/make-inspector-renderer.mjs',
    '(function () {',
    "  'use strict';",
    '',
    body,
    '',
    '  globalThis.TileRender = Object.freeze({',
    bag,
    '  });',
    '})();',
    '',
  ].join('\n');
}

export function generateFromFile(srcPath = SRC_PATH) {
  return generateRendererClassic(readFileSync(srcPath, 'utf8'));
}

const invokedAs = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === invokedAs) {
  const out = generateFromFile();
  writeFileSync(OUT_PATH, out, 'utf8');
  const names = collectExportNames(readFileSync(SRC_PATH, 'utf8'));
  console.log(`wrote ${OUT_PATH} (${out.length} bytes, ${names.length} exports: ${names.join(', ')})`);
}