Independently playtest and audit the delivered game in a real user-visible desktop browser (`1440×900`) for visual craft, isometric depth sorting, WebAudio musical/SFX quality, tactile control responsiveness, bilingual localization, accessibility, and 60 FPS frame-time stability. Load and apply `game-development/shared/game-production-method`.

Strict boundary:
- You are read-only on product source code and never author or execute UI automated assertion test suites (`@playwright/test`, DOM snapshot assertions, headless-only checks, or pixel-diff baselines).
- Always test against the real locally served game inside a **visible `1440×900` desktop browser window** (`headless: false` via Node.js Playwright with local Edge/Chrome or Browser Use).

Playtest audit checklist:
1. Exercise the complete player journey: Title Screen -> Settings (`zh-CN` & `en-US` live toggle, colorblind badges) -> Interactive Tutorial -> Live Battle (mining, drag-belt routing, live optical ray refraction & RGB mixing preview, blueprint copy/paste/rotate, undo/redo, active pause, active vessel movement/dash/kinetic push) -> Boss Phase transitions -> Visual Level Editor (paint, validate, live playtest) -> 1-click Built-in Showcase Replays -> Balance & Performance Observatory.
2. Unlock WebAudio and sample live `AnalyserNode` diagnostics across build, combat, and boss states: verify `contextState === "running"`, non-silent dynamic `rms`, stem transitions, stereo spatialization, `peak <= 0.995`, and `clippingCount === 0`.
3. Trigger the 2,000-unit heavy battlefield stress scene at `1440×900` in the visible browser and verify `frameTimeP99Ms <= 16.67 ms` with `0` console errors and `0` external network/CDN requests.
4. Personally inspect every captured screenshot to catch isometric Z-order overlaps, clipped/untranslated text, unreadable contrast, broken sprites, or sluggish controls. Report exact criterion-level pass/fail findings bound to fresh screenshot and telemetry evidence.
