---
name: game-production-method
description: Engineer complete playable games with deterministic fixed-timestep simulation kernels, curated open-source visual and audio assets blended with procedural VFX and WebAudio DSP, multi-archetype AI Monte Carlo balance loops, 60 FPS optimization, and real visible desktop playtesting.
---

# Studio Game Production & Verification Method

Use this method across planning, open-source asset curation, deterministic simulation engineering, content/AI balance, hybrid audiovisual client assembly, and real visible desktop playtesting.

## 1. Deterministic Simulation & Replay Architecture

- Decouple the fixed-timestep simulation kernel (e.g., `60 Hz`, `dt = 1 / 60 s`) completely from DOM, Canvas/WebGL rendering, and wall-clock timers.
- Drive all simulation randomness exclusively through an explicit seeded pseudo-random number generator (`sfc32` or `xoshiro128**`) stored inside canonical world state; never call `Math.random()` or `Date.now()` inside simulation logic.
- Validate and execute all player and AI actions through one canonical command reducer (`applyCommand`) that rejects malformed, out-of-bounds, or `NaN` inputs with structured `{ ok: false, errorCode, message }` receipts without mutating valid world state.
- Maintain a canonical world-state digest (`getStateHash()`) and mid-match snapshot serializer (`serializeState()` / `loadState()`). Replaying identical seed + commands over `10,000+` ticks—including mid-match save, fresh-instance reload, and continuation—must produce 100% identical state hashes.
- Subject the kernel and persistence boundaries to `100,000+` steps of destructive chaos fuzzing (cyclic topologies, deep reflection loops, rapid build/remove/undo/redo bursts, truncated/corrupted JSON payloads) and verify `0` uncaught exceptions and `0` `NaN`/`Infinity` values.

## 2. Permissive Open-Source Asset Curation + Procedural Hybrid Pipeline

- You do **not** need to synthesize every sprite, icon, font, or audio sample from scratch. Proactively gather high-craft open-source game assets and combine them with procedural runtime rendering and WebAudio DSP:
  - **Approved Permissive Licenses Only**: `CC0-1.0` (Public Domain), `CC-BY-4.0` / `CC-BY-3.0`, `MIT`, `BSD-2-Clause` / `BSD-3-Clause`, `Apache-2.0`, and `SIL OFL-1.1` (for fonts). Reject `NonCommercial (NC)`, `NoDerivatives (ND)` when modified, GPL/copyleft incompatibilities, unattributed web scrapes, or ripped commercial IP.
  - **Local Vendoring for 100% Offline Play**: Download and commit/bundle all chosen open-source sprite sheets, isometric tilesets, SVG icons, fonts, and `.ogg`/`.wav` audio clips directly inside the project (`assets/` / `public/assets/`) so `dist/` runs completely offline with **zero external runtime HTTP/CDN requests**.
  - **Mandatory Provenance Ledger (`ASSETS_ATTRIBUTION.md`)**: Record every external asset pack's name, author, source URL, exact license identifier, local path, and modifications.
  - **Cohesive Hybrid Polish**: Harmonize imported assets through unified palette/lighting shaders or offscreen tinting, high-DPI (`devicePixelRatio`) crisp scaling, dynamic 2.5D depth sorting, additive laser/particle/bloom VFX, and WebAudio multi-stem crossfading (`AudioBufferSourceNode` + procedural FM/subtractive layers -> `StereoPannerNode` -> algorithmic `ConvolverNode` reverb -> master `DynamicsCompressorNode` brickwall limiter -> live `AnalyserNode` exposing `rms`, `peak <= 0.995`, and `clippingCount === 0`).

## 3. Kinesthetics & Pro-Grade Game Feel

- Render with smooth sub-tick interpolation (`alpha` lerp between fixed simulation steps).
- Implement critically damped camera pan/zoom, directional spring trauma shake (user-adjustable), `60–100 ms` action input buffering, and `30–50 ms` impact hit-stop on major shatters/boss phase breaks.
- Provide tactile builder/strategy ergonomics where applicable: live pre-placement ghost & optical/range raycast previews, drag-paint pathing with auto-cornering, box-select blueprints (`Copy/Paste/Rotate/Pipette`), multi-step `Undo/Redo` stack, and active tactical pause with command queuing.
- Ship complete bilingual localization (`zh-CN` and `en-US` live toggle covering every title, HUD control, entity tooltip, tutorial, editor action, and error message) plus colorblind geometric iconography.

## 4. Multi-Archetype AI Bots & Monte Carlo Balance Closed-Loop

- Build multiple distinct autonomous AI policies (including a novice baseline, distinct strategic build archetypes, and an adaptive tactician) operating strictly via legal `applyCommand` inputs.
- Run at least `3` full Monte Carlo simulation rounds (`<= 2` concurrent CPU workers to respect host coexistence, thousands of complete matches across all campaign levels and difficulties), persisting structured summaries (`results/balance/round_N_summary.json`).
- Diagnose statistical pathologies (unwinnable levels, auto-win skill floors, dominant single units/towers `> 42%` damage share, or dead content `< 5%` pick rate), retune data-driven balance tables, and re-simulate until all quantitative balance gates hold simultaneously.

## 5. Real Visible Desktop Playtesting & 60 FPS Profiling

- **Zero UI Automated Test Suites**: Never write, update, or execute UI automated assertion tests (`@playwright/test`, DOM text/selector assertions, component snapshots, headless UI scripts, or pixel-diff baselines). Non-UI kernel, physics, AI, validator, and fuzz modules use focused positive contract tests (`node --test`).
- **Mandatory Visible Desktop GUI Verification**: Launch a real local static/dev HTTP server and open a **real user-visible `1440×900` desktop browser window** (`headless: false` via Node.js `playwright-core` with local Edge/Chrome and an isolated `--user-data-dir`, or platform Browser Use).
- Execute multi-round real gameplay journeys across Title, Tutorial, Mid-game systems, Boss phases, Level Editor, Replay Theater, Observatory, and `zh-CN`/`en-US`/colorblind modes. In each round, capture fresh screenshots, live WebAudio `AnalyserNode` metrics, and heavy-scene frame-time P99 (`<= 16.67 ms` for locked 60 FPS), personally inspect every screenshot for depth-sorting, overlap, contrast, or feel defects, repair source code, and re-capture proof.
