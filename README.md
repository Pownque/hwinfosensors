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
- **Lean by design** — one registry read per poll cycle shared by all tiles, poll
  gated on tile visibility, per-tile image dedupe (a static tile costs zero app
  traffic), 60 s hidden heartbeat, sensor inventory built on demand (no resident
  listener). Measured: ~0.23% of one core with six tiles visible; ≤0.05% offline.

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
  it never shows a fake or stale list.
- **Layout** — title and value text, sizes, colors, and vertical positions.
  `titleY`/`valueY` are numeric baselines in the 144 px tile space.
- **Style** — font, weight, background, and the OFFLINE appearance
  (color + size).
- **Graph** — enable/disable the history graph, its colors and range (in display
  units), plus the formatting trio: `divisor` (divide the raw value), `unit`
  (override the unit token), `decimals` (rounding).

Every change persists per tile immediately; the preview at the top of the
inspector shows exactly what the deck will render.

## Settings schema

All settings are strings (the app's settings transport; the profile manifest may
store numeric values as JSON numbers — every consumer coerces). `defaultSettings()`
in `bin/tile-render.mjs` is the single source of truth:

`sensor`, `title`, `font`, `fontWeight`, `background`, `titleColor`, `titleSize`,
`titleY`, `valueColor`, `valueSize`, `valueY`, `offlineColor`, `offlineSize`,
`graphEnabled`, `graphColor`, `graphHighlightColor`, `graphMin`, `graphMax`,
`decimals`, `divisor`, `unit`.

## Architecture

| Piece | Role |
|---|---|
| `bin/plugin.js` | SDK action: 2 s VSB poll gated on tile visibility, HWiNFO64 process probe driving the OFFLINE state machine, per-tile image dedupe, bounded SDK awaits, file-based debug log |
| `bin/tile-render.mjs` | The renderer (`RENDERER_VERSION = cleanroom-1.1.0`): pure functions from settings + sensor record to an SVG data URI. No imports, no state, ~7 µs/tile |
| `ui/inspector.html` | Property inspector: sdpi-components UI, live preview, on-demand sensor inventory |
| `ui/tile-render-classic.js` | **Generated** from the renderer by `scripts/make-inspector-renderer.mjs` (ESM → classic script for the inspector webview). Never hand-edit; a test fails on staleness/drift |
| `tests/` | 54 tests: unit coverage of formatting/graph/color-scheme logic, golden SVG snapshots (self-seeding), cross-realm parity + staleness gates for the inspector build |

The inspector's sensor dropdown speaks the sdpi-components datasource protocol:
the plugin answers `sendToPlugin {event: 'populateSensorList'}` with
`sendToPropertyInspector` carrying the same event name and fresh `items` per
request — zero poller cost, and the refresh button always sees the current
registry.

## Development

```
node --test tests/tile-render.test.mjs tests/inspector-renderer.test.mjs
node scripts/make-inspector-renderer.mjs   # REQUIRED after any renderer change
node --check bin/plugin.js                 # syntax gate
```

The test suite is dependency-free (no `npm install` needed). After an intentional
renderer change, regenerate the classic build and commit the updated goldens.

## Cost

Measured on a 16-thread Ryzen 7 (2026-12-18, `TotalProcessorTime` deltas over a
60 s window with six tiles visible):

| State | One core | All 16 threads |
|---|---|---|
| HWiNFO64 running, tiles visible | 0.234% | 0.015% |
| HWiNFO64 offline (process-probe floor) | ≤0.05% | — |
| Tiles hidden (60 s heartbeat) | ~0% | ~0% |

## Privacy

The plugin makes **no network connections**. It runs `tasklist` (is HWiNFO64
alive?) and `reg query HKCU\Software\HWiNFO64\VSB` (read sensor values) as local
subprocesses, renders SVGs in-process, and pushes images to the Stream Deck app
over its local websocket. The debug log stays in a local scratch file.

## Credits

- The "HWiNFO on Stream Deck" pattern and the OFFLINE-state idea were inspired by
  5e's [streamdeck-hwinfo-plugin](https://github.com/5e/streamdeck-hwinfo-plugin).
  That project is unlicensed; **this repo shares no code with it** — the renderer
  and schema were written clean-room from the Elgato SDK and HWiNFO's public
  registry-export format.
- Property-inspector UI: [sdpi-components](https://sdpi-components.dev/) by Elgato
  (downloaded separately, see Install).
- Sensor data: [HWiNFO64](https://www.hwinfo.com/) by REAL-SDI.

## License

MIT — see [LICENSE](LICENSE). Resume point for future work:
[PROJECT_STATUS.md](PROJECT_STATUS.md).