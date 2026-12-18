# PROJECT_STATUS — HWiNFO Sensor Tiles (Stream Deck)

**Snapshot (2026-12-18):** v1.1.0.0 — clean-room renderer (`RENDERER_VERSION =
cleanroom-1.0.0`) + point-and-click property inspector, deployed and verified on
the owner's deck (Stream Deck MK.2, app 7.6.1, 6 tiles: VRAM/MEM/Temp×2/GPU/CPU).
42/42 tests green. Measured cost: **0.234% of one core / 0.015% of total CPU**
(16 threads) with six tiles visible at the 2 s cadence; ≤0.05% one-core when
HWiNFO64 is offline; near-zero when tiles are hidden (60 s heartbeat).

## Run / verify

```
node --test tests/tile-render.test.mjs tests/inspector-renderer.test.mjs   # 42 tests, ~60 ms
node scripts/make-inspector-renderer.mjs                                   # regen ui/tile-render-classic.js after renderer changes
node --check bin/plugin.js                                                 # syntax gate (runtime needs the SDK)
```

Tests are dependency-free (no `npm install` needed to run them). Golden SVG
snapshots in `tests/snapshots/` self-seed on first run; commit them after
intentional renderer changes.

## Open items (owner gates — nothing ships without them)

1. **Physical deck confirmation** — colors/text baselines are judged on the device, not in captures.
2. **Gear-click confirmation** — open a tile's property inspector in the Stream Deck app; the sensor dropdown must populate while HWiNFO64 runs.
3. **GO for public push** — this repo is staged locally only; no remote exists, nothing has been pushed.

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