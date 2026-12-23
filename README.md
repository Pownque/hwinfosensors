# HWiNFO Sensor Tiles for Stream Deck

Live hardware telemetry tiles for the Elgato Stream Deck desktop app. GPU, memory,
and CPU values are read from [HWiNFO64]'s registry sensor export (the VSB key) and
rendered as crisp SVG tiles — with optional rolling history graphs, a
**divisor / unit / decimals** formatting trio that turns any sensor into GB, °C, %,
or raw counts, and an honest **OFFLINE** state for when HWiNFO64 isn't running.

A point-and-click **property inspector** (gear icon on any tile) lets you pick a
sensor from a live dropdown of everything HWiNFO64 reports and restyle the tile —
with a live preview rendered by the production renderer as you tweak.

Built on the official [@elgato/streamdeck](https://www.npmjs.com/package/@elgato/streamdeck)
SDK v3. **No network access, ever** — all data is read locally from the registry.

![HWiNFO tiles on the deck template — live values with rolling graph traces, the master tile, and the honest OFFLINE state](preview-tiles.png)

> **Status: v1.6.0.0** (first public push 2026-12-19; the owner's master-gate
> test campaign came back clean 2026-12-19 — performance mode, crash→amber,
> amber recovery, hold-resync all verified on the MK.2; see Cost +
> PROJECT_STATUS). Sideloaded install only — no marketplace listing. Running
> daily on the owner's MK.2.

## Features

- **Any sensor, any unit** — the inspector's sensor dropdown is populated live from
  HWiNFO64's registry export; scale and label each tile independently (MEM in GB,
  temps in °C, usage in %, raw counts as-is).
- **Live preview** — the property inspector renders your actual tile through the
  same renderer the deck uses, including an OFFLINE-state preview toggle.
- **History graph** — optional rolling graph (~2.4 min window at the 2 s cadence),
  plotted in *display* units, with configurable colors and range.
- **Honest OFFLINE state** — when HWiNFO64 exits or dies, tiles flip to a
  configurable OFFLINE look instead of freezing on stale values.
- **Master-gate + true performance mode** — pairs with the companion HWiNFO
  toggle plugin: a master button gates the poller (zero registry reads while the
  master is off), catches HWiNFO dying or tray-exiting while the master is on
  (tiles flip OFFLINE + the master tile flips amber), waits out HWiNFO's own
  launch instead of false-crashing mid-start, and a long-press forces a manual
  resync. Event-driven throughout — no resident poller.
- **User-selectable poll rate** — 0.5 / 1 / 2 / 3 s (default 2 s), plugin-wide,
  from the inspector's Sensor tab, with a one-click sync to re-read the live rate.
- **Lean by design** — one registry read per poll cycle shared by all tiles, poll
  gated on tile visibility, per-tile image dedupe (a static tile costs zero app
  traffic), 60 s hidden heartbeat, sensor inventory built on demand (no resident
  listener). Measured: ~0.34% of one core / ~0.02% of total CPU with six tiles
  visible (see Cost).
- **Per-sensor memory** — each tile remembers its display format (divisor/unit/
  decimals/graph range) AND its title per sensor; switching sensors banks the
  current settings and loads that sensor's own. New sensors get family-aware
  defaults (memory → GB package; temps → a "Temp" preset title).
- **Vendor-aware color schemes** — graph palettes auto-match the hardware vendor
  (Intel/AMD CPU, NVIDIA/AMD GPU, memory), with manual override.
- **Text position presets** — Centered (angled stand, default) or Raised (deck
  lying flat on the desk), plus fine-grained position sliders.

## Requirements

- Windows 10/11 and the [Stream Deck app](https://www.elgato.com/stream-deck/downloads) 7.1+
- [HWiNFO64](https://www.hwinfo.com/download/) running, with sensor values reported
  to the registry (see setup below)
- Node.js 24+ on the machine (the plugin host runs the version declared in
  `manifest.json`; the app ships/uses it)

### HWiNFO64 setup (one time)

HWiNFO64 exports sensor readings to `HKCU\Software\HWiNFO64\VSB` as
`LabelN` / `ValueN` (formatted) / `ValueRawN` (numeric) entries, refreshed about
every 2 seconds while it runs. To export the sensors you care about:

1. Open the HWiNFO64 **Sensors** window.
2. **Settings (F4) → HWiNFO Gadget** tab → enable reporting — or right-click an
   individual reading → **Report to…**.
3. The plugin discovers whatever appears under the VSB key; no HWiNFO-side naming
   rules apply (labels can be anything).

## Install

1. Copy this folder to
   `%APPDATA%\Elgato\StreamDeck\Plugins\com.pownque.hwinfosensors.sdPlugin\`
2. Install the SDK dependency inside that folder: `npm install`
   (pins `@elgato/streamdeck@^3.0.8`).
3. Download the property-inspector UI library to `ui\sdpi-components.js`:
   <https://sdpi-components.dev/releases/v4/sdpi-components.js>
   (Elgato's community UI library for property inspectors — intentionally not
   committed here.)
4. Restart the Stream Deck app. In the app's action list, find
   **HWiNFO Sensors (Local) → Show Sensor Value** and drag it onto a key.

## Configure

Select a tile and open its property inspector (gear icon). Four tabs:

- **Sensor** — pick the sensor from the live dropdown. The refresh icon re-reads
  HWiNFO64 on demand. If HWiNFO64 isn't running the list is empty with a hint —
  it never shows a fake or stale list. Also holds the plugin-wide poll rate
  (0.5/1/2/3 s) + a sync button that re-reads the live rate.
- **Layout** — title and value text, sizes, colors, and vertical positions
  (`titleY`/`valueY` are numeric baselines in the 144 px tile space), plus a
  Text-position preset (Centered / Raised / Custom). Titles follow the selected
  sensor family by default and are remembered per sensor once customized.
- **Style** — font, weight, background, and the OFFLINE appearance
  (color + size).
- **Graph** — enable/disable the history graph, its colors and range (in display
  units) with vendor-aware color schemes (Auto / named / Custom), plus the
  formatting trio: `divisor` (divide the raw value), `unit` (override the unit
  token), `decimals` (0–3, zero-padded to the knob width); size units
  (KB/MB/GB/TB/PB) render with a separating space ("28.0 GB").

Every change persists per tile immediately; the preview at the top of the
inspector shows exactly what the deck will render.

**Moving to another machine?** A tile is bound to the exact sensor *label* it was
configured with, and labels come from HWiNFO64 on that PC. Move a profile to a
system with different hardware — or different HWiNFO sensor labeling — and the
old labels won't resolve, so affected tiles show **ERROR** until you re-pick
their sensor from the dropdown. This is deliberate: ERROR/OFFLINE beats painting
a stale or wrong number. Re-picking is a few clicks per tile; per-sensor format
and title memory are keyed to the label, so choosing the same label again
restores them — a genuinely new sensor starts from its family defaults.

## Settings schema

All settings are strings (the app's settings transport; the profile manifest may
store numeric values as JSON numbers — every consumer coerces). `defaultSettings()`
in `bin/tile-render.mjs` is the single source of truth:

`sensor`, `title`, `font`, `fontWeight`, `background`, `titleColor`, `titleSize`,
`titleY`, `valueColor`, `valueSize`, `valueY`, `offlineColor`, `offlineSize`,
`graphEnabled`, `graphColor`, `graphHighlightColor`, `graphMin`, `graphMax`,
`decimals`, `divisor`, `unit`, `colorScheme`, `formatMap`, `titleMap`. The last
three: `colorScheme` = auto/named/custom palette; `formatMap` and `titleMap` =
per-sensor JSON books (format and title memory — built lazily, corruption-tolerant).

## Architecture

| Piece | Role |
|---|---|
| `bin/plugin.js` | SDK action: VSB poll gated on tile visibility + master-gate, HWiNFO64 process probe driving the OFFLINE state machine + crash detection, per-tile image dedupe, bounded SDK awaits, file-based debug log |
| `bin/tile-render.mjs` | The renderer (`RENDERER_VERSION = cleanroom-1.4.4`): pure functions from settings + sensor record to an SVG data URI. No imports, no state, ~7 µs/tile |
| `bin/master-gate.mjs` | Pure master-gate helpers (poll gating, crash-vs-starting decisions) — no SDK/filesystem side effects, unit-tested |
| `ui/inspector.html` | Property inspector: sdpi-components UI, live preview, on-demand sensor inventory |
| `ui/tile-render-classic.js` | **Generated** from the renderer by `scripts/make-inspector-renderer.mjs` (ESM → classic script for the inspector webview). Never hand-edit; a test fails on staleness/drift |
| `tests/` | 87 tests: unit coverage of formatting/graph/color-scheme/memory logic + master-gate decisions, golden SVG snapshots (self-seeding), cross-realm parity + staleness gates for the inspector build |

The inspector's sensor dropdown speaks the sdpi-components datasource protocol:
the plugin answers `sendToPlugin {event: 'populateSensorList'}` with
`sendToPropertyInspector` carrying the same event name and fresh `items` per
request — zero poller cost, and the refresh button always sees the current
registry.

## Development

```
node --test tests/tile-render.test.mjs tests/inspector-renderer.test.mjs tests/master-gate.test.mjs
node scripts/make-inspector-renderer.mjs   # REQUIRED after any renderer change
node --check bin/plugin.js                 # syntax gate
```

The test suite is dependency-free (no `npm install` needed). After an intentional
renderer change, regenerate the classic build and commit the updated goldens.

## Cost

Measured with `TotalProcessorTime` deltas on the owner's 16-thread Ryzen desktop,
six tiles visible at the 2 s cadence (HWiNFO64 running):

| Build | One core | All 16 threads | Working set | Measured |
|---|---|---|---|---|
| v1.6.0.0 master-gate build | 0.391% median (0.26–0.39) | 0.024% | 72.2 MB | 2026-12-19 |
| v1.4.0.5 | 0.339% median (0.26–0.50) | 0.021% | 62.4 MB | 2026-12-19 |
| v1.4.0.1 (steady state, ~11 h uptime) | ~0.34% | ~0.021% | — | 2026-12-19 |
| v1.1.0.0 (baseline) | 0.234% | 0.015% | — | 2026-12-18 |
| HWiNFO64 offline (process-probe floor) | ≤0.05% | — | — | 2026-12-18 |
| Tiles hidden (60 s heartbeat) | ~0% | ~0% | — | 2026-12-18 |

The 2 s cadence is one constant (`POLL_INTERVAL_MS`); per-cycle work is a single
shared registry read plus per-tile renders that skip identical images (dedupe).
The master-gate (v1.6.0.0) adds an event-driven state channel + poll gating — no
resident poller — holding the footprint at ~0.4% of one core / ~0.02% of total CPU
with six tiles visible. The companion toggle plugins measured 0% median while idle
(they only work on a press), confirming no background contamination.

## Privacy

The plugin makes **no network connections**. It runs `tasklist` (is HWiNFO64
alive?) and `reg query HKCU\Software\HWiNFO64\VSB` (read sensor values) as local
subprocesses, renders SVGs in-process, and pushes images to the Stream Deck app
over its local websocket. The debug log stays in a local scratch file.

## Credits & provenance

- **Inspiration.** The "HWiNFO on Stream Deck" concept — live sensor tiles on the
  deck, and the honest OFFLINE state — was inspired by 5e's
  [streamdeck-hwinfo-plugin](https://github.com/5e/streamdeck-hwinfo-plugin). We
  credit that work because it's the right thing to do.
- **This project is our own, end to end.** Everything in this repo is an
  independent clean-room implementation — no shared code, no derived artifacts,
  nothing ported from anywhere. Under the hood the technical approach differs in
  its logic methodology at every layer: our own VSB registry reader + probe
  discipline, our own SVG tile renderer (with image dedupe), our own settings
  schema, and our own event-driven master-gate state machine (fs.watch file
  notifications — no resident poller). If you're evaluating the code, evaluate it
  on its own merits.
- Property-inspector UI: [sdpi-components](https://sdpi-components.dev/) by Elgato
  (downloaded separately, see Install).
- Sensor data: [HWiNFO64](https://www.hwinfo.com/) by REAL-SDI.

## License

MIT — see [LICENSE](LICENSE). Resume point for future work:
[PROJECT_STATUS.md](PROJECT_STATUS.md).