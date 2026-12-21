# Changelog

All notable changes to **SchaltFlow Digital** are documented in this file.
Versioning follows `vX.Y-rZ.W` (see [`docs/versioning.md`](./docs/versioning.md)).

## [v0.3-r0.0] - 2026-12-21

### Added

- **SystemVerilog / Verilog Batch 3 Language & Verification Support** (`src/core/{types,parser,elaborator,simulator,moduleTree}.ts`, `src/components/CodePanel.tsx`, `tests/batch3_sv.test.ts`):
  - **Preprocessor Upgrades**: Function-like macros (`` `define MACRO(a, b) ... `` with nested expansion & backslash line continuation) and conditional compilation (`` `ifdef `` / `` `ifndef `` / `` `elsif `` / `` `else `` / `` `endif `` / `` `undef ``).
  - **SystemVerilog `interface` & `modport`**: Parameterized `interface ... endinterface` instantiation, `modport` declarations, module interface port connections (`iface.modport` / `iface`), canonical `signalAliases` resolution for reads/writes/sensitivity (`@(posedge bus.clk)`), and hierarchy tree display.
  - **Testbench Synchronization & `final` Block**: Level-sensitive `wait (cond);`, named `event` (`event ev; -> ev; @(ev)`), `disable fork;` / `wait fork;` for timeout-guarded coroutines, and IEEE 1800 `final` blocks executed at simulation completion.
  - **Set-Membership `inside` Operator**: `expr inside {val, [lo:hi], 4'b10??}` with range and wildcard matching, plus syntax highlighting keywords (`modport`, `event`, `wait`, `disable`, `inside`).

## [v0.2-r0.1] - 2026-12-21

### Fixed / Changed

- **Process & Register Inspector Popup Overflow Fix** (`src/core/logic4.ts`, `src/components/VisualizerCanvas.tsx`, `src/styles.css`, `tests/waveform_analog.test.ts`):
  - Added 4-bit nibble grouping (`formatGroupedBinary`) and clean line wrapping (`flex-wrap`, `overflow-wrap: anywhere`) so wide multi-bit registers (e.g., 44-bit / 48-bit) stay inside `.vis-inspect-card` without overflowing.
- **OGP Image Alignment** (`public/og-image.png`, `index.html`):
  - Regenerated 1200×630 `og-image.png` using the exact `favicon.svg` 90° square-wave icon inline beside the `SchaltFlow Digital` title to match `SchaltFlow Logic` / `SchaltFlow Analog`, and bumped `og:image` query to `?v=2`.

## [v0.2-r0.0] - 2026-12-20

### Added

- **Multi-Bit Analog Waveform Display** (`src/core/waveformAnalog.ts`, `src/components/WaveformDock.tsx`, `src/styles.css`, `tests/waveform_analog.test.ts`):
  - Added per-signal display modes for multi-bit signals (`BUS` / `STEP` sample-and-hold analog / `LINE` linear-interpolated analog) plus a one-click toolbar toggle for all multi-bit signals.
  - Supports arbitrary-width unsigned and two's-complement signed `BigInt` decoding, auto-scaled `min`/`max` bounds pinned to expanded `68px` signal rows, dashed zero-baseline for bipolar waveforms, isolated `X`/`Z` spans, vertical scroll sync, and interpolated live cursor dots.
- **Per-Signal Radix Override & Right-Click Context Menu** (`src/core/types.ts`, `src/core/waveformAnalog.ts`, `src/components/WaveformDock.tsx`, `src/App.tsx`):
  - Added right-click (and touch long-press) context menu on waveform signal rows to choose between inheriting the global radix (`一括設定に従う`) or forcing `HEX` / `BIN` / `DEC` / `SIGNED` per signal (persisted in `project.settings.signalRadix`), alongside waveform display mode options.
- **Simulation Duration Config & High-Density Waveform Performance** (`src/core/simConfig.ts`, `src/core/simulator.ts`, `src/core/waveformAnalog.ts`, `src/components/TopBar.tsx`, `src/components/WaveformDock.tsx`, `tests/sim_duration_perf.test.ts`):
  - Added simulation duration selector in `TopBar` (`2 µs` / `10 µs` / `50 µs` / `100 µs` / `500 µs` / `1 ms` + custom unit input) and automatic `maxEvents` scaling (`80,000` to `5,000,000`) for long DSP testbenches such as `tb_cic_decimator.sv`.
  - Added viewport-culled sub-pixel digital/bus dense-band aggregation, peak-preserving analog min/max decimation, `ns`/`µs`/`ms` time formatting, and `64×` max time zoom.

### Fixed

- Fixed waveform `ResizeObserver` lifecycle (`hasTrace` dependency + `el.clientWidth` measurement) so initial waveforms span the full width of the dock with `endTime` at the right edge and non-constant signals never clip mid-viewport.

## [v0.1-r0.2] - 2026-12-20

### Added

- Added `LICENSE` (MIT License, Copyright (c) 2026 JJ1URG) and `"license": "MIT"` in `package.json`.

## [v0.1-r0.1] - 2026-12-20

### Added / Changed

- **Icons, PWA & OGP Assets** (`public/{favicon-32,apple-touch-icon,icon-192,icon-512,og-image}.png`, `public/manifest.webmanifest`, `public/sw.js`, `public/_headers`, `index.html`):
  - Generated PNG favicons, full-bleed opaque iOS/Android maskable PWA icons, and 1200×630 Open Graph preview image (`og-image.png`).
  - Unified PWA `short_name` to `SchaltFlow Digital` and added Cloudflare static asset headers (`public/_headers`).
- **SEO & AI Search Metadata** (`index.html`):
  - Added `<link rel="canonical">`, `robots` / `keywords`, `SoftwareApplication` JSON-LD structured data, and `<noscript>` fallback summary.

## [v0.1-r0.0] - 2026-12-20

### Added

- **Initial Launch of SchaltFlow Digital** (`/digital/`, Cloudflare Worker `schaltflow-digital`).
- **Behavioral Verilog / SystemVerilog Core Engine (`src/core/`)**:
  - 4-state (`0`/`1`/`X`/`Z`) arbitrary-width bit-vector engine (`logic4.ts`) including multi-driver IEEE 1364 resolution (`resolveLogicVecs`).
  - Multi-file preprocessor & parser (`parser.ts`) supporting `` `define ``, `` `include ``, `package`, `typedef enum`, `typedef struct`, `module`, `parameter`/`localparam` (including parameter arrays and assignment patterns `'{...}` / `'{default: ...}`), continuous `wire x = expr;`, `assign`, `always_ff`/`always_comb`/`always_latch`/`always`, `initial`, `function`/`task` (ANSI & non-ANSI), `generate ... endgenerate` / `genvar` (`for` / `if`), `fork ... join`/`join_any`/`join_none`, `#delay`, `forever`, `repeat`, `for`, `while`, `do..while`, `break`/`continue`, `if/else`, `case/casez/casex`, `assert`, `real` arithmetic & `$cos`/`$sin`/`$rtoi`/`$clog2`, `$signed`/`$unsigned`/`$bits`/`$urandom`/`$readmemh`/`$readmemb`, `$display`/`$strobe`/`$monitor`/`$finish`/`$fatal`, `$time`, multi-dimensional packed/unpacked arrays, and hierarchical module instantiation.
  - Elaborator (`elaborator.ts`) expanding `generate` blocks, canonical `inout` tri-state bus aliases, Hierarchy tree, Process & Register dataflow graph, and automatic FSM state/transition graph.
  - Stratified IEEE 1364 discrete-event simulator (`simulator.ts`) with Active / Inactive / NBA / Postponed (`$strobe`/`$monitor`) regions, parallel `fork` coroutine scheduling, multi-driver `inout` bus contention (`0`/`1`/`Z`/`X`), time-travel `SimTrace`, `sampleAtTime()`, process trigger & FSM transition history, infinite-loop safety guard, and standard `.vcd` exporter.
  - Web Worker execution client (`simWorker.ts` / `simClient.ts`) designed with a clean engine boundary for future Rust/WASM acceleration.
- **Read-Only 3-View Time-Travel Visualizer (`VisualizerCanvas.tsx`)**:
  - Hierarchy Block Diagram, Process & Register Dataflow Graph, and FSM State Transition Diagram synced live to the waveform time cursor.
  - Full Mouse / Trackpad (`auto` / `trackpad` / `mouse`) + Touch (1-finger pan, 2-finger pinch zoom) viewport navigation matching `SchaltFlow-Logic` and `SchaltFlow-Analog`.
- **Waveform Time-Travel Dock & Multi-File Code Editor**:
  - 1:1 `ResizeObserver` SVG waveform viewer with scrubbing, Play/Pause, Prev/Next event stepping, radix switcher, `$display`/`$strobe`/`$monitor` console, and `.vcd` download.
  - Multi-file `.sv` / `.v` / `.svh` code editor with realtime HDL syntax highlighting, error-line highlighting, collapsible Module Hierarchy Tree, tabs with inline New HDL / File Import buttons, top module selection, instant hover tooltips, and 3 built-in multi-file sample projects (`Traffic Light FSM`, `4-bit ALU Pipeline`, `UART TX`).
- **SchaltFlow Suite Integration**:
  - Local-First persistence (`schaltflow-digital:*`), 4-choice New Project workflow (Save JSON / Cloud Sync / Discard / Cancel), Hub Cloud Sync (`/api/projects`, `app: 'digital'`), PWA scoped to `/digital/`, and responsive touch UI.
