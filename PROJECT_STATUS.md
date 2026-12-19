# PROJECT_STATUS — HWiNFO Sensor Tiles (Stream Deck)

**Snapshot (2026-12-19): v1.6.0.0 — OFFICIAL** (owner test campaign clean ~23:10Z). **Master-gate** (owner design): the companion toggle plugin writes an intent file (`D:/AI/state/hwinfo-master.txt` {intended, masterGen, updatedAt}); the sensor gates its poller on it — **true performance mode** (timer CLEARED while master is off: zero registry reads), crash detection (intended-on + HWiNFO dead → tiles OFFLINE + master tile amber via the `hwinfo-sensor.txt` {alive, crashedGen} signal), a 12 s **start grace** (a dead probe within 12 s of a master-on = HWiNFO launching, not crashed), master-off → tiles OFFLINE immediately, hold-to-resync. **Desync fixes (owner-retest-driven):** the grace was dead on arrival — `parseMaster` never surfaced `updatedAt` (it stayed buried in `raw`) → `sinceMaster = Infinity` → `isStarting` always false → every dead-during-launch probe false-crashed; fixed + a regression test now walks the parse→read path (the old tests fed `isStarting` correct inputs directly, which is why 86/86 missed it). Also: the tap sets intent from the ACTUAL running state (fixes amber recovery), the tap poll-loop never early-breaks on 'offline' (rides out slow launches), a fresh master-on clears a stale crash latch, + the sensor grace is aligned to the toggle's 12 s POLL_MAX_MS. Carries the v1.5.x line (polling-rate knob 0.5/1/2/3 s + sync button; renderer lean-out cleanroom-1.4.4). **87/87 tests.** Campaign verified on the MK.2: performance mode / come-online / crash→amber (task-manager kill) / amber recovery / hold-resync all pass; slow-launch not observable (HWiNFO boots fast). Future changes: 1.6.x.x (owner directive).

**Snapshot (2026-12-19): v1.5.1.1** — polling-rate knob (owner request): the
inspector's Sensor tab gains "Polling rate" — 0.5/1/2/3 s (default 2 s),
plugin-wide (one shared VSB read feeds every tile), persisted in global
settings, live poller restart on change; tick line carries the live rate.
`RENDERER_VERSION = cleanroom-1.4.4`; 80/80 tests. v1.5.0.1: renderer
lean-out (graph SVG −40% churn: dead base-stroke path dropped + integer
pixel coords). v1.5.0.0: version bump after the owner's test campaign (Run
3/3b + isolated A/B — Cost section + campaign entry below).
**Deploy status: DEPLOYED + VERIFIED 2026-12-19 23:03Z** — v1.6.0.0 OFFICIAL: sensor `master-gate.mjs` re-deploy (parseMaster `updatedAt` fix) after the 22:55Z desync-fix window; load line present, 6/6 tiles live (HWiNFO UP), zero crash-loops; owner campaign clean ~23:10Z (the dbg marker retains its 'master-gate TEST build + desync fixes' lineage label). Prior
**Deploy status: DEPLOYED + VERIFIED 2026-12-19 22:09Z** — v1.5.1.0 window
(backup …-v1.5.0.1-pre-v15100): "global poll rate: none stored - default
2000ms" + "poller timer started (rate 2000ms)" + tick lines carry
rate=2000ms; 6/6, zero errors. Prior
(v1.5.0.1, 2026-12-19 22:04Z): renderer lean-out window: cleanroom-1.4.4
load line, 6/6, deck-verified identical graphs. Prior
(v1.5.0.0, 2026-12-19 19:31Z): version-bump window (manifest + package with
the A/B cleanup): single cleanroom-1.4.3 load line, 6/6, zero errors; pager
back to one page. Prior
(v1.4.0.5, 2026-12-19 18:28Z): inspector + manifest + package kill-window;
browser-drive verified; deck unaffected. Prior
(v1.4.0.4, 2026-12-19 17:48Z): single cleanroom-1.4.3 load line, 6/6, imgSkips=0,
zero errors; deck capture confirms the CPU (Tctl/Tdie) tile titled "Temp" (Run 2
artifact fixed via guarded profile surgery), "74 %"/"85 %"/"16 %" spaced,
"71°C"/"63°C" glued, MEM "28.2 GB" spaced, no OFFLINE/ERROR. Prior
(v1.4.0.3, 2026-12-19 08:16Z): single cleanroom-1.4.2 load line, 6/6, imgSkips=0,
zero errors; deck capture confirms VRAM "78 %" / GPU "1 %" / CPU "5 %" spaced,
"47°C"/"57°C" glued, MEM "28.6 GB" spaced, no OFFLINE/ERROR. Prior
(v1.4.0.1, 2026-12-18 20:09Z): manifest-only kill-window deploy:
backup `backup-installed-hwinfosensors-v1.4.0.0-pre-v14001-20261218` → kill (count 0) →
copy manifest.json + package.json → restart. Post-restart: single cleanroom-1.4.0 load
line, 6/6 tiles, imgSkips=0, zero errors, installed manifest verified 1.4.0.1 + both flags.
Owner Run 3 (tools README, incl. item 0: the native field is gone from the gear) pending → push GO.

**Push record (2026-12-19 ~01:55 ET):** pushed to https://github.com/Pownque/hwinfosensors
(public) as **ALPHA** on the owner's GO — "push it in an alpha state now with plans to
upgrade the version tomorrow after further testing." Next: owner Run 3 retest (tools
README checklist, 7 items) → version bump → re-push. Performance assessed before
pushing (owner ask: "make sure the actual gains are accurate"): plugin process
~0.34% of one core / ~0.021% of total (60 s + 2×30 s TotalProcessorTime windows,
6 tiles, HWiNFO64 running, steady state ~11 h uptime); StreamDeck app ~0.44% one
core same window; v1.1.0.0 baseline 0.234% — four feature versions later, still
≤0.4% of one core. No store-plugin A/B (com.5e.hwinfo-reader not installed on the
test machine — removed at cutover); repo README states this honestly.

**v1.4.0.2 (2026-12-19 ~02:45 ET):** owner (in bed): "Add a space for the memory
sensor between the final numerical unit and the megabyte and/or gigabyte unit so
that the units aren't slammed up against the final number." `formatValue` now
separates SIZE units (KB/MB/GB/TB/PB + i-variants, case-insensitive) with a space
— "28.0 GB"; % and °C stay glued (conventional typography; the owner's other
tiles already read clean). Both format paths (divisor + truncate) covered.
76/76 tests (+1 dedicated). Deck-verified post-deploy (capture: MEM "28.0 GB";
"58°C"/"82%" glued). Committed + pushed to the public repo (alpha line continues;
version bump still planned after Run 3).

**v1.4.0.3 (2026-12-19 ~03:15 ET):** owner (in bed, same night): "Do what I'm about to
tell you now not tomorrow morning. For any tile that uses a percent unit [add a] space
just like we did with our memory. We don't have to do this with temperature because the
degree symbol adds the pseudo space." `SPACED_UNIT_RE` = size units (KB/MB/GB/TB/PB +
i-variants) **AND %**; °C stays glued (owner's pseudo-space rule). Both unit sources
covered — the owner's % tiles (VRAM/GPU/CPU) take the AUTO path (settings.unit empty →
`unitFromFormatted("86 %")` → "%"). Deck-verified: "78 %"/"1 %"/"5 %" spaced;
"47°C"/"57°C" glued; "28.6 GB" spaced. `RENDERER_VERSION` cleanroom-1.4.2; manifest
1.4.0.3 / package 1.4.3; 76/76 (3 assertions updated + 1 auto-% assertion added).
Deployed 08:16Z (kill-window — first attempt's git-bash `taskkill //F` failed and the
tasklist count check read a false 0; redone via PowerShell Stop-Process/Get-Process,
skill pitfall #15); backup …-v1.4.0.2-pre-v14003-20261219. Pushed: HEAD ba94504.

**v1.4.0.4 (2026-12-19 ~12:50 ET):** owner Run 3 item 3: "Except when we're using
three decimals, it will push the digits off to the left of the screen. So with the
three decimals used, we should maybe bump the text scale down a little bit so that
all the numerical values still fit on the screen." New `fitValueSize` in the
renderer: long value strings shrink the VALUE font just enough to fit (~0.55 em/char
estimate, 0.5 px steps, floor 55% of the set size); the baseline comes from the
ORIGINAL size (tuned valueY never moves); short strings untouched. Bonus: the
NO SENSOR marker now fits instead of clipping (its golden reseeded at 26.5 px).
78/78 tests (+2). Same kill-window deploy: the toggle orientation fix (v1.1.0.1,
out of repo — PI send-gate dropped the angled→flat switch-back, pitfalls #16) and
the CPU (Tctl/Tdie) tile's "MEM" Run 2 artifact retitled "Temp" via guarded
profile surgery (slot 3,1; titleMap was empty — plain title field). Deployed
17:48Z; deck-verified; pushed.

**v1.4.0.5 (2026-12-19 ~13:30 ET):** owner Run 3b: items 1-2 (orientation
round-trip, 3-decimal fit) CONFIRMED fixed; item 3 follow-up — the "Temp"
retitle worked, but the Title field's grey suggestion was a hardcoded "MEM" on
every tile (inspector HTML `placeholder="MEM"`), so clearing a CPU tile's title
suggested "MEM" instead of "CPU"/"Temp". Fix: `syncTitlePlaceholder()` — the
suggestion is now `presetTitleFor(current sensor)`, synced from
`applyDraftToControls` + the sensor branch (the no-sensor path skips the full
control sync). Plus the owner's recommendation: a ↺ reset button beside the
Title field restores the sensor's family-preset title in one click, banking
under the current sensor exactly like a hand edit (v1.4.0.0 rule). Browser-drive
verified end-to-end (5/5 placeholders; reset banks/restores/no-op-without-sensor;
manual banking intact; reset overrides a hand title). NOTE: the vendored
sdpi-textfield's placeholder PROPERTY setter throws internally (hasChanged/.equals)
— the sync uses the attribute + the shadow input (pitfalls #17). Deployed
18:28Z; inspector + manifest + package only (renderer untouched —
cleanroom-1.4.3 stays).

**Baseline A/B campaign + version bump (2026-12-19 ~14:35 ET):** the owner's
holistic comparison — marketplace "HWiNFO Reader" (com.5e.hwinfo-reader, 5e)
reinstalled from the Elgato marketplace; both plugins measured **in isolation**
on the same machine/session/method (3×60 s TotalProcessorTime windows, six tiles
each, HWiNFO64 running). Method: the owner's old setup (six store tiles, saved
pre-cutover profile manifest with all customizations — titles, alignment, vendor
graph colors) was imported onto a spare page; ours was quarantined out of the
Plugins tree for the store run (and the store's tiles stayed hidden for our run —
its 1 s poller only starts on first tile appearance). Two home-brew toggle
plugins measured alongside both runs: median 0% (contamination check).
**Results: ours 0.339% one-core median (0.26–0.50), 62.4 MB stable; store 0.599%
median (0.55–0.63), 46.8 MB growing 43→52 MB over the window → ~43% less CPU,
+16 MB memory.** Numbers now in the repo README Cost table (the old "no A/B
possible" caveat is replaced). Cleanup: store plugin removed (reference copy in
the tools dir), test page restored empty + dropped from the page order, ours
re-enabled. **Version bumped 1.4.0.5 → 1.5.0.0** (manifest + package, deployed in the
cleanup window; renderer untouched; 78/78).

**v1.5.0.1 renderer lean-out (2026-12-19 ~18:00 ET):** owner asked what
renderer optimizations were available. Benchmarked first (renderTile 9.5–11.6
µs/tile ≈ 1% of the 2s cycle's CPU — subprocess probes dominate; CPU-side
renderer work is a dead end), then implemented the two string-churn wins
(owner GO): (1) the graph's 2px base-stroke path was dead markup — the 3px
highlight stroke rides the same path and fully covers it — removed (28% of the
SVG); (2) graph coordinates round to whole pixels (0.5px on the 72px keys —
invisible on an area chart). Measured: graph goldens 1949–1988 → 1148–1178
bytes (−40%), paths 3 → 2. Goldens reseeded per the harness protocol (old
preserved, diff inspected: only the two intended changes); inspector classic
build regenerated; parity pin updated (cleanroom-1.4.4); 78/78. Deployed
22:04Z; deck-verified: all six graphs render identically. Expected effect:
~40% less per-cycle string allocation (the heap high-water driver);
steady-state WS may settle a few MB lower over hours (churn is inherent to a
live graph — the build happens every poll no matter what).

**v1.5.1.0 polling-rate knob (2026-12-19 ~18:15 ET):** owner request — users
choose the sensor poll rate: 0.5/1/2/3 s. Architecture: the VSB read is one
shared cycle feeding every tile, so the rate is a plugin-wide preference
(global settings via the SDK's settings API), not per-tile. Inspector: Sensor
tab "Polling rate" select — options built from TR.POLL_RATES_MS (single
source of truth), send/reply via the proven populateSensorList client pattern
(getPollRate/setPollRate), echo-guarded, confirmation-synced. Plugin:
parsePollRate validates everywhere; a change persists to global settings +
restarts the poller interval immediately; startup reads the stored rate
(fire-and-forget, default on failure); the tick line carries the live rate.
Graph: 73 samples regardless — the TIME window scales (0.5 s ≈ 36 s, 3 s ≈
3.7 min). Tests: +2 (rate list + parsePollRate validation) → 80/80; classic
build regenerated (42 exports). Browser drive: select builds 4 options,
default 2 s shown, user-change path clean. Deployed 22:09Z: startup logs
prove the load path, tick lines prove the live rate. CPU tradeoff
(owner-facing): 0.5 s ≈ 4× the cycle rate (~1.4% of one core vs 0.34%);
3 s ≈ 0.67× (~0.23%).
**v1.5.1.1 (same evening):** "Sync Sensor Polling Rate" button beside the
select — re-reads the plugin's live rate (getPollRate) and corrects the
display (manual recovery for echo-drift, the orientation-select bug class of
v1.1.0.0); bounded 1.5s flash confirmation ("Synced: X s" / "Sync failed —
retry"). Inspector-only change; browser-driven (button + click path + bounded
flash); deployed 22:11Z, zero errors.

**v1.4.0.1 (2026-12-18 ~20:10 ET):** owner reported two Title fields in the gear — the
extra one is the Stream Deck app's NATIVE action title field (the app adds it to every
plugin action's property inspector unless the manifest sets `UserTitleEnabled: false`).
It never controlled our tiles (we bake titles into the image; plugin.js never calls
setTitle). Fix per the SDK's fully-plugin-owned-face guidance: action-level
`UserTitleEnabled: false` (field gone from every tile's gear) + State-level `ShowTitle:
false` (a saved native title can never draw over the image). Owner's six tiles: profile
States carry ShowTitle:true but no saved Title → nothing was ever drawn; no profile surgery
needed. Manifest-only change (2 files).

**v1.4.0.0 (2026-12-18 ~15:30 ET):** from the owner's Run 2 (items 1/5/6 PASSED; 2/3/4
drove this release). (1) **Titles follow the sensor** — new `titleMap` settings key, the
same lazy per-sensor book pattern as `formatMap`: switching a sensor banks the current
title under the old sensor and loads the new sensor's title; first visit shows the family
preset title (Temp / MEM / VRAM / RPM / V / W / Clock / GPU / CPU from the sensor family,
else the label's first word). Hand-typed titles bank under the current sensor and are
never lost by a switch; the Title field's grey default now tracks the sensor. (2) **Decimals
knob fixed + capped** — HWiNFO raws carry ≤1 decimal, so notches past the raw fraction
looked dead; the fraction now zero-pads to the knob width ("51.4" at 3 → "51.400",
divisor path still rounds via toFixed) and the knob caps at 0–3 in both the inspector
range and the renderer clamp. (3) **MEM position restored** — the owner's custom valueY 81
(flat-desk viewing-angle tuning) was overwritten by applying the Raised preset; restored
via profile surgery in the deploy window (presets fill both knobs by design — manual
slider edits still read back as Custom). 75/75 tests (6 new); verified headless (WS
harness + browser drive: title follow/bank/detour, typed-title wire frame, decimals
padding + cap, position-preset regression) and deployed on the physical deck
(19:54Z 5-file kill-window; backup …-v1.3.0.0-pre-v1400-20261218; parity 5/5; MEM 35/81 held).

**Previous snapshot — v1.3.0.0 (2026-12-18):** text position presets + centered defaults;
owner Run 2 items 1/5/6 PASSED; 69/69 tests; deployed 19:21Z.

**v1.3.0.0 (2026-12-18 ~14:00 ET):** text position presets (owner ask): most decks sit on
the angled stand (centered text reads best); a flat-on-desk deck is viewed at a shallow
angle (raised text reads better — the owner's layout, no angled stand). `POSITION_PRESETS`:
centered {titleY 49, valueY 105} — the title+value block optically centered on the 144 px
canvas (~31 px margins at default font sizes) — and raised {titleY 35, valueY 91} — the
v1.2.x default = the owner's proven flat-desk look, 14 px higher. New-tile defaults are now
CENTERED; existing tiles keep their persisted positions (nothing migrates — the owner's
five 35/91 tiles and MEM 35/81 stay exactly as tuned). Inspector Layout tab: "Text
position" select (Centered / Raised / Custom) — picking a preset fills both knobs at once;
manual slider edits read back as Custom (the select mirrors `positionPresetFor(draft)`, so
the owner's 35/91 tiles honestly show "Raised"). Pure renderer functions
(`positionPresetFor` / `applyPositionPreset` + `POSITION_PRESETS`) + 5 unit tests; goldens
re-seeded after inspecting position-only diffs (7/7 y-attribute-only shifts); classic build
regenerated (33 exports).

**Previous snapshot — v1.2.0.2 (2026-12-18):** per-sensor format memory + inspector textfield fix;
owner test run 1 PASSED (gear loop + color schemes + deck sweep); `RENDERER_VERSION =
cleanroom-1.2.0`; 64/64 tests.

**v1.2.0.2 (2026-12-18 ~13:50 ET):** per-sensor format memory + textfield fix — from the
owner's first real test run (gear loop + color schemes + deck sweep all PASS; one finding:
switching a sensor kept the OLD sensor's display format — a hand-tuned GB package divided a
% reading into "0.0GB"). Design (owner decision D5, "remember per sensor"): each tile keeps
a format book (`formatMap`: sensor label → {divisor, unit, decimals, graphMin, graphMax}) in
its settings; switching a sensor saves the current format under the old sensor and loads the
new sensor's entry (first visit = family defaults: memory labels get a GB package, everything
else native units on a 0–100 graph); manual format edits save under the CURRENT sensor.
Legacy tiles (no book) build it lazily on the first switch — nothing is ever lost.
Corruption-tolerant: a malformed book parses to empty, never bricks the inspector. Also
fixed: `sdpi-textfield` values not repainting the shadow-DOM input in the app webview (Title
looked empty; the draft always held the value) — textfields now get their value pushed into
the inner input directly (`syncComponentInput()`). 64/64 tests (10 new); verified headless
(WS harness + browser drive: 12 checks — live GB→%→GB round-trip, per-sensor save, revert,
textfield reflection) and deployed on the physical deck (renderer line + 6/6 willAppear +
imgSkips=0 + zero errors; profile settings byte-intact, books build lazily on first switch).

**Previous snapshot — v1.2.0.0 (2026-12-18):** vendor-aware color schemes (owner ask),
on top of the v1.1.0.1 hotfix (`RENDERER_VERSION = cleanroom-1.1.0`):
- **Registry vendor detection** (one-shot, promise-cached): CPU from
  `VendorIdentifier`, GPU vendors from the display-adapter class
  `DriverDesc` scan — multi-GPU systems yield every vendor, and the
  discrete vendor (nvidia > amd > intel) wins for generic "GPU ..." labels.
- **Five palettes** in `COLOR_SCHEMES` (graph fill + line only — OFFLINE
  stays red in every scheme, title/value stay white): Intel CPU blue,
  AMD CPU red, NVIDIA GPU green, AMD GPU crimson (deliberately distinct
  from the CPU red so an AMD-CPU + AMD-GPU owner can tell the tile families
  apart by color alone), Memory purple. The AMD-CPU / NVIDIA-GPU / Memory
  palettes ARE the owner's live tile colors.
- **Inspector**: "Color scheme" select on the Graph tab (Auto / named /
  Custom) + a detection note under the sensor select. Auto follows the
  picked sensor; hand-editing a graph color switches to Custom; a named
  scheme pins it.
- **Legacy safety**: settings persisted before the `colorScheme` field
  existed normalize to `'custom'` (`normalizeSettings()`) — existing tiles
  are never repainted without the owner asking. Fresh tiles default to
  `'auto'`.
54/54 tests green; verified headless (WS harness + browser drive: all nine
scheme paths, schema-clean setSettings frames) and on the physical deck
(restart kept all six tile colors byte-identical; the debug log shows
`scheme="custom"` on all six legacy tiles).

**v1.2.0.1 (2026-12-18 ~03:06 ET):** debug-log portability, from the pre-push hygiene audit —
the debug log now defaults to `%APPDATA%\Elgato\StreamDeck\hwinfosensors-debug.log`
(override: `HWINFOSensors_DEBUG_LOG`; guarded writes, silently disabled if the location is
unwritable), so the public code carries no machine-specific paths. Deployed + verified live:
module-loaded line, 6/6 willAppear `scheme="custom"`, imgSkips=0, profile settings byte-intact.

**Previous — v1.1.0.1 hotfix (2026-12-18):** the first real gear-session
broke the MEM tile (sensor switch → ERROR; "Reset to defaults" then wiped
the tile's identity). Two root causes, both fixed: (1) **didReceiveSettings
wire format** — the app nests settings under `ev.payload.settings`; the
plugin assigned the WRAPPER, reverting every knob on the first inspector
edit (fixed via `settingsFromSettingsPush()` + a bounded `getSettings()`
fallback). (2) **Destructive Reset** — replaced with **"Revert changes"**
(restores the persisted settings as first seen when the inspector session
opened); unconfigured tiles now read NO SENSOR instead of a bare ERROR. The
owner's MEM tile was restored from the pre-inspector manifest backup.

Measured cost (v1.1.0.0 baseline): **0.234% of one core /
0.015% of total CPU** (16 threads) with six tiles visible at the 2 s cadence;
≤0.05% one-core when HWiNFO64 is offline; near-zero when tiles are hidden
(60 s heartbeat). v1.2.0.x post-deploy sanity sample (60 s): StreamDeck.exe
process total **0.806% one core / 0.0503% total** — no regression; the scheme
code adds no timers (one-shot cached registry reads).

## Run / verify

```
node --test tests/tile-render.test.mjs tests/inspector-renderer.test.mjs   # 75 tests, ~80 ms
node scripts/make-inspector-renderer.mjs                                   # regen ui/tile-render-classic.js after renderer changes
node --check bin/plugin.js                                                 # syntax gate (runtime needs the SDK)
```

Tests are dependency-free (no `npm install` needed to run them). Golden SVG
snapshots in `tests/snapshots/` self-seed on first run; commit them after
intentional renderer changes.

## Open items (owner gates — nothing ships without them)

1. **Physical deck confirmation** — PASSED 2026-12-18 ("looks good … for now";
   refinement possible later, resolution doesn't justify fine-tuning).
2. **Gear-click confirmation** — Run 2 (2026-12-18): items 1/5/6 PASSED
   (sensor-following units + vendor colors; clean deck glance; position
   presets); items 2/3/4 drove v1.4.0.0 (title memory, decimals knob, MEM
   position restore). Owner Run 3 PENDING (tools README checklist).
3. **GO for public push** — GIVEN 2026-12-19 ~01:55 ET (alpha): pushed to
   https://github.com/Pownque/hwinfosensors as an ALPHA state; version bump
   planned after the owner's next test round (Run 3), then re-push.

## Continuation conventions

- Settings schema: `defaultSettings()` in `bin/tile-render.mjs` is the single source of truth; the profile manifest may store numeric strings as JSON numbers (the app normalizes) — every consumer must `parseInt`/coerce, never strict-compare strings.
- Inspector renderer is GENERATED — never hand-edit `ui/tile-render-classic.js`; the staleness/parity test fails on drift.
- Plugin deploy loop on the owner's machine: full installed-dir backup → kill Stream Deck app → **verify process count = 0** → copy → restart → verify the `module loaded (renderer …)` debug line + zero crash-loop lines + deck capture.
- Owner-side detail (backups index, tuning dials, phase plan + decision log, handoff state) lives outside the repo, in the owner's private workspace.

## Pitfalls (hard-won; full detail in the workspace skill `stream-deck-plugins`)

- `@elgato/streamdeck` does NOT auto-connect: a plugin that never calls `await streamDeck.connect()` exits 0 and the app restarts it every ~10 s until it disables the plugin.
- `setState()` beyond the manifest's states poisons the app's persisted State field — states stay 0-2; transient feedback goes through `setImage` overrides.
- Marketplace plugins are checksum-protected — never patch a store plugin; sideloaded replacements are not checksum-verified.
- Killing the Stream Deck app from git-bash on this machine: single-slash flags (`taskkill /F /T /IM StreamDeck.exe`); `//F` is rejected as an invalid option — and a failed kill looks identical to a successful restart until you verify the process count.
- The app rewrites profile manifests and normalizes numeric settings values to JSON numbers; never assume a settings value is still a string after a restart.
- sdpi-components datasource protocol: the plugin's reply must carry the SAME `event` name the request asked for (`populateSensorList`), with `items: [{value, label}]`; `sdpi-select` is a shadow-DOM component — set its `value` property, it has no `.options`.
- Programmatic `.value` sets on sdpi components can fire change events — guard inspector handlers with an `applying` flag or the draft gets wiped to empty strings on init.
- The Stream Deck app adds its OWN native "Title" field to every plugin action's property inspector unless the manifest action sets `UserTitleEnabled: false` (defaults true; the field carries text-options chrome and never touches plugin-baked titles). For a fully plugin-owned face also set `ShowTitle: false` in the manifest State — hiding the field alone leaves any SAVED native title rendering over the key image.

## Where truth lives

| Thing | Location |
|---|---|
| Settings schema + rendering | `bin/tile-render.mjs` (`defaultSettings()`, `renderTile()`, `formatValue()`) |
| Poller / OFFLINE state machine / inventory | `bin/plugin.js` (`POLL_INTERVAL_MS`, `buildSensorInventory()`, `onSendToPlugin()`) |
| Inspector UI | `ui/inspector.html` + generated `ui/tile-render-classic.js` |
| Live per-tile settings (owner machine) | `%APPDATA%\Elgato\StreamDeck\ProfilesV3\<profile>\Profiles\<page>\manifest.json` |
| Backups index + tuning dials | owner private workspace (outside repo) |
| Phase plan + decision log | owner private workspace (outside repo) |
| Handoff state | owner private workspace (outside repo) |