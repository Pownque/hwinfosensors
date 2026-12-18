# PROJECT_STATUS — HWiNFO Sensor Tiles (Stream Deck)

**Snapshot (2026-12-18):** v1.1.0.1 — hotfix on the v1.1.0.0 clean-room build
(`RENDERER_VERSION = cleanroom-1.0.0`): the first real gear-session broke the
MEM tile (sensor switch → ERROR; "Reset to defaults" then wiped the tile's
identity). Two root causes, both fixed:
1. **didReceiveSettings wire format** — the app nests settings under
   `ev.payload.settings` (the SDK's own cache reads it that way); the plugin
   assigned the WRAPPER, reverting every knob to default on the first
   inspector edit. Fixed via `settingsFromSettingsPush()` (shape-safe,
   unit-tested) + a bounded `getSettings()` fallback + sensor/title in the
   settings-update debug line.
2. **Destructive Reset** — "Reset to defaults" wrote generic defaults
   (`sensor: ''`, `title: ''`) onto a configured tile. Replaced with
   **"Revert changes"**: restores the persisted settings as first seen when
   the inspector session opened. Unconfigured tiles now read **NO SENSOR**
   (points at the gear) instead of a bare ERROR.
The owner's MEM tile was restored from the pre-inspector manifest backup.
45/45 tests green. Measured cost (v1.1.0.0 baseline): **0.234% of one core /
0.015% of total CPU** (16 threads) with six tiles visible at the 2 s cadence;
≤0.05% one-core when HWiNFO64 is offline; near-zero when tiles are hidden
(60 s heartbeat).

## Run / verify

```
node --test tests/tile-render.test.mjs tests/inspector-renderer.test.mjs   # 45 tests, ~60 ms
node scripts/make-inspector-renderer.mjs                                   # regen ui/tile-render-classic.js after renderer changes
node --check bin/plugin.js                                                 # syntax gate (runtime needs the SDK)
```

Tests are dependency-free (no `npm install` needed to run them). Golden SVG
snapshots in `tests/snapshots/` self-seed on first run; commit them after
intentional renderer changes.

## Open items (owner gates — nothing ships without them)

1. **Physical deck confirmation** — PASSED 2026-12-18 ("looks good … for now";
   refinement possible later, resolution doesn't justify fine-tuning).
2. **Gear-click confirmation** — the first real gear session FOUND TWO BUGS
   (see snapshot above; fixed in v1.1.0.1). Owner re-test of the full gear
   loop (switch sensor → tile follows; switch back; Revert changes) PENDING.
3. **GO for public push** — HELD by the owner 2026-12-18: fix the errors
   found in gear testing and re-test before publishing. This repo is staged
   locally only; no remote exists, nothing has been pushed.

## Continuation conventions

- Settings schema: `defaultSettings()` in `bin/tile-render.mjs` is the single source of truth; the profile manifest may store numeric strings as JSON numbers (the app normalizes) — every consumer must `parseInt`/coerce, never strict-compare strings.
- Inspector renderer is GENERATED — never hand-edit `ui/tile-render-classic.js`; the staleness/parity test fails on drift.
- Plugin deploy loop on the owner's machine: full installed-dir backup → kill Stream Deck app → **verify process count = 0** → copy → restart → verify the `module loaded (renderer …)` debug line + zero crash-loop lines + deck capture.
- This workspace's owner-side detail (backups index, tuning dials, phase plan + decision log) lives outside the repo: `D:\AI\tools\streamdeck-plugins\README.md`, `PLAN-inspector.md`, and `D:\AI\experience\STATE.md`.

## Pitfalls (hard-won; full detail in the workspace skill `stream-deck-plugins`)

- `@elgato/streamdeck` does NOT auto-connect: a plugin that never calls `await streamDeck.connect()` exits 0 and the app restarts it every ~10 s until it disables the plugin.
- `setState()` beyond the manifest's states poisons the app's persisted State field — states stay 0-2; transient feedback goes through `setImage` overrides.
- Marketplace plugins are checksum-protected — never patch a store plugin; sideloaded replacements are not checksum-verified.
- Killing the Stream Deck app from git-bash on this machine: single-slash flags (`taskkill /F /T /IM StreamDeck.exe`); `//F` is rejected as an invalid option — and a failed kill looks identical to a successful restart until you verify the process count.
- The app rewrites profile manifests and normalizes numeric settings values to JSON numbers; never assume a settings value is still a string after a restart.
- sdpi-components datasource protocol: the plugin's reply must carry the SAME `event` name the request asked for (`populateSensorList`), with `items: [{value, label}]`; `sdpi-select` is a shadow-DOM component — set its `value` property, it has no `.options`.
- Programmatic `.value` sets on sdpi components can fire change events — guard inspector handlers with an `applying` flag or the draft gets wiped to empty strings on init.

## Where truth lives

| Thing | Location |
|---|---|
| Settings schema + rendering | `bin/tile-render.mjs` (`defaultSettings()`, `renderTile()`, `formatValue()`) |
| Poller / OFFLINE state machine / inventory | `bin/plugin.js` (`POLL_INTERVAL_MS`, `buildSensorInventory()`, `onSendToPlugin()`) |
| Inspector UI | `ui/inspector.html` + generated `ui/tile-render-classic.js` |
| Live per-tile settings (owner machine) | `%APPDATA%\Elgato\StreamDeck\ProfilesV3\<profile>\Profiles\<page>\manifest.json` |
| Backups index + tuning dials (owner workspace) | `D:\AI\tools\streamdeck-plugins\README.md` |
| Phase plan + decision log | `D:\AI\tools\streamdeck-plugins\PLAN-inspector.md` |
| Handoff state | `D:\AI\experience\STATE.md` |