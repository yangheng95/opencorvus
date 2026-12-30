# Round 25 — OpenCorvus Harness Real-Machine Astra Audit & Optimization (Slices CG & CH)

- **Date**: 2026-12-30
- **Status**: Completed
- **Scope**: Backend runtime, built-in tools, CLI diagnostics, OpenAPI/SDK schema consistency (Slice CG) and visible desktop Web UI (Slice CH)
- **Baseline HEAD**: `442f2aa2b` (audit start) → `9734e17e0` (concurrent sibling commits landed cleanly during Round 25)

## Recall

### User Request & Authorization
- **Original Request**: `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Authorized Scope**: Execute two parallel read-only real-machine Astra (`gpt-6.3-astra`, `xhigh`) audits (Slice CG backend/runtime/CLI/protocol on isolated ports `19831`/`19833`/`19835`; Slice CH visible headed Chrome Web UI via Node.js Playwright on isolated ports `19832`/`19834`), manually inspect every Slice CH defect screenshot, perform horizontal root-cause analysis on confirmed findings, implement single-source root-cause fixes + focused positive contract tests, verify visually in headed Chrome (`--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`), sync clean-`HEAD` OpenAPI/SDK/docs if needed, commit cleanly, and push `main` to `origin/main`.

### Hard Constraints (`AGENTS.md`)
1. Work directly in shared `D:\myhexin-local\opencorvus` on `main`; preserve all unrelated/concurrent sibling dirty files untouched (`matrix.ts`, `worker-entry.operator.ts`, `model-reference-validation.ts`, `file/paths.ts`, `mcp/pagination.ts`, `memory/global-user-memory.ts`, `memory/search.ts`, `pty/index.ts`, `experimental.ts`, `vcs.ts`, `app/dock.ts`, `ComposerCommandMenu.tsx`, `ProviderDiscoveryBanner.tsx`, `TimelineArtifact.tsx`, `asset-editor-controller.ts`, `artifact-space.css`, `diff.css`, `messages.06-artifact-shell.css`, `en-US.json`, `zh-CN.json`, `specs/README.md`, `specs/records/2026-12/README.md`, `.json`, `round44-backend-astra-remediation.test.ts`).
2. Single-source root-cause fixes only; zero fallbacks, compatibility layers, shadow state, synthetic messages, or non-streaming Large Language Model (LLM) calls.
3. Focused positive contract tests only; zero negative-only assertion tests; zero UI automated tests.
4. Visible headed Chrome (`headless: false`, Node.js Playwright, `executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe"`, `--force-device-scale-factor=1`, never Bun, never standalone Vite dev server) with manual `read_file` visual inspection of every verification screenshot.
5. Never touch port `7878` or any user process/window; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.

### Read Materials & Evidence Reviewed
- Slice CG audit artifacts:
  - `scratch/slice-cg/final-report.md` (5 confirmed `[CLEAN]` findings: `CG-01`–`CG-05`; 150 streaming LLM calls, 0 non-streaming, 2 cold crashes recovered, SQLite `integrity_check = ok`, 0 FK violations, 0 repo writes, 0 surviving listeners).
  - `scratch/slice-cg/teardown.json`
- Slice CH audit artifacts:
  - `scratch/slice-ch/final-report.md` (7 confirmed findings: `CH-01`–`CH-07`; 556 indexed screenshots; byte-verified bundle match; offline recovery verified; 0 repo writes; 0 surviving listeners).
  - `scratch/slice-ch/teardown.json`
  - Manually inspected 19 defect screenshots at high resolution via `read_file`: `299-side-quote.png`, `300-escaped.png`, `301-tab.png`, `225-splits.png`, `229-click.png`, `086-notebook-wide.png`, `088-lightlab.png`, `318-darksvg.png`, `319-darklightbox.png`, `325-dismissdirty.png`, `326-unsaved-en.png`, `327-unsaved-draft.png`, `252-key-outline.png`, `253-key-esc.png`, `247-preview-find.png`, `248-dual-find.png`, `249-escape.png`, `316-pdfDetails.png`, `317-zhpdf.png`.
- Repository sources & horizontal searches inspected:
  - `packages/opencorvus/src/session/rewind.ts`, `packages/opencorvus/src/snapshot/checkpoint.ts`, `packages/opencorvus/src/cli/cmd/session.ts`, `packages/overlay/src/services/rewind.ts`, `packages/opencorvus/test/round32-sandbox-rewind-hardening.test.ts`
  - `packages/opencorvus/src/tool/code-intel.ts`, `packages/opencorvus/src/lsp/manager.ts`, `packages/opencorvus/src/provider/schema.ts`, `packages/opencorvus/test/harness-round6-runscript-edit-lsp-truncate-budget-diag-lru.test.ts`, `packages/opencorvus/test/harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema.test.ts`
  - `specs/current/architecture/task-control-plane.md`, `packages/opencorvus/src/server/routes/session/projection.ts`, `packages/opencorvus/src/server/routes/session/events.ts`
  - `packages/opencorvus/src/cli/index.ts`, `packages/opencorvus/src/cli/error.ts`, `packages/opencorvus/src/cli/run-error.ts`, `node_modules/yargs/build/lib/validation.js`, `node_modules/yargs/locales/zh_CN.json`
  - `packages/opencorvus/src/tool/publish-interactive-artifact.ts`, `packages/opencorvus/src/tool/read-agent-message.ts`, `packages/opencorvus/src/orchestrator/dispatch-agents-tool.ts`, `packages/opencorvus/src/orchestrator/dispatch-agent-schema.ts`, `packages/opencorvus/src/provider/schema-nullability.ts`
  - `packages/overlay/src/app/dock.ts` (live sibling diff overlaps `CH-01` on `closeSideChatSurface`), `packages/overlay/src/components/terminal/pane-state.ts`, `packages/overlay/src/components/terminal/views.tsx`, `packages/overlay/src/components/interactive-artifact/NotebookArtifact.tsx`, `packages/overlay/src/components/FileEditorPane.body.tsx`, `packages/overlay/src/styles/cascade/dark.css`, `packages/overlay/src/styles/cascade/light.css`, `packages/overlay/src/styles/surfaces/messages.02-todo-image-preview.css`, `packages/overlay/src/styles/surfaces/workspace.03a-editor-preview.css`, `packages/overlay/src/components/MissionCreateDialog.tsx`, `packages/overlay/src/components/mission-create-model.tsx`, `packages/overlay/src/components/FileEditorPane.tsx`, `packages/overlay/src/components/FileEditorPane.header.tsx`, `packages/overlay/src/components/FileEditorPane.preview-navigation.ts`, `packages/overlay/src/components/MarkdownOutline.tsx`, `packages/overlay/src/components/MarkdownPreviewFind.tsx`, `packages/overlay/src/components/interactive-artifact/DocumentArtifact.tsx`, `packages/overlay/src/components/ui/editor-core.tsx`, `packages/overlay/src/i18n/zh-CN.json`, `packages/overlay/src/i18n/en-US.json`.

## Findings Triage & Root-Cause Fix Plan

### Slice CG (Backend / Protocol / CLI / Architecture) — 5/5 Accepted (`[CLEAN]`)

1. **CG-01 (P2, Contradiction, `[CLEAN]`) — Rewind preview advertises restorable changes for externally diverged files that staging skips**
   - **Root Cause**: `packages/opencorvus/src/session/rewind.ts` (`planRewind` / `inspectRewindPendingState`) checks only `atRewindTarget(first)` and builds `affectedFileOperations` without evaluating checkpoint-chain continuity or `matchesAfter(current, change)`. Actual staging in `packages/opencorvus/src/snapshot/checkpoint.ts` (`revertFiles`) evaluates continuity + `matchesAfter` and skips diverged files, downgrading `completeness` to `"partial"` only on apply.
   - **Single-Source Fix**:
     - Extract shared read-only chain builder (`buildRevertChains`) and eligibility evaluator (`FileCheckpoints.inspectRevertEligibility(files)`) in `packages/opencorvus/src/snapshot/checkpoint.ts` so both preview and `revertFiles` evaluate the exact same continuity + `matchesBefore` + `matchesAfter` rules.
     - Extract `buildRewindFiles(steps, worktree, resolvedGitSteps, priorBoundaries, priorRestores)` in `packages/opencorvus/src/session/rewind.ts` so both `planRewind` and `applyRewindPlan` assemble the exact same `RewindFile[]` list.
     - In `planRewind` / `rewindAndFork`: include already-known skipped paths in `skippedFiles` during preview, exclude skipped paths from `affectedFileOperations`, mark preview `completeness: "partial"` whenever `skippedFiles.length > 0`, and bind `skippedFiles` into `previewToken` alongside `pathObservations`.
     - Keep locked recheck + `RewindPreviewStaleError` (HTTP 409) unchanged.
     - In `packages/overlay/src/services/rewind.ts` (`formatSessionRewindPreviewMessage`), surface `preview.skippedFiles` clearly in the Web UI rewind preview summary when present (matching CLI `formatSessionRewindText`).

2. **CG-02 (P2, Contract, `[CLEAN]`) — `code_intel` machine schema accepts omitted `filePath` for five file-bound actions**
   - **Root Cause**: `packages/opencorvus/src/tool/code-intel.ts` declares one flat object with `filePath: z.string().min(1).optional()` across all six actions, whereas `packages/opencorvus/src/lsp/manager.ts:477-479` rejects omitted `filePath` for `definition`, `references`, `hover`, `document_symbols`, and `diagnostics` (only `workspace_symbols` allows omitting `filePath`).
   - **Single-Source Fix**:
     - Replace the flat object in `packages/opencorvus/src/tool/code-intel.ts` with a compact union of action-specific schemas:
       - File-position branch (`action: z.enum(["definition", "references", "hover"])`, required `filePath: z.string().min(1)`, optional `line`, `character`)
       - File-document branch (`action: z.enum(["document_symbols", "diagnostics"])`, required `filePath: z.string().min(1)`) — or combined 2-branch union with `action: z.enum(["definition", "references", "hover", "document_symbols", "diagnostics"])` + `action: z.literal("workspace_symbols")` to stay tightly within the compact schema byte budget verified by `test/harness-round6-runscript-edit-lsp-truncate-budget-diag-lru.test.ts` while enforcing required non-empty `filePath` on all five file-bound actions and keeping `query` exclusive to `workspace_symbols`.
     - Verify both Zod runtime parsing AND provider-emitted JSON Schema (`asSchema` + `ProviderSchema.input` in both standard and OpenAI strict modes) reject action-only calls for all five file-bound actions and accept `workspace_symbols` without `filePath`.

3. **CG-03 (P3, Contradiction, `[CLEAN]`) — `specs/current/architecture/task-control-plane.md` contradicts per-input reconnect replay**
   - **Root Cause**: `specs/current/architecture/task-control-plane.md:137` claims connection cutover replays "at most the latest terminal lifecycle and latest error for each Session", contradicting line 159 ("Reusing a Session preserves earlier outcomes") and the verified implementation (`src/server/routes/session/projection.ts:25-44`, `src/protocol/store.ts:399-455`, `src/server/routes/session/events.ts:465-486`, `test/server/session-event-connection-snapshot.test.ts`).
   - **Single-Source Fix**: Update `specs/current/architecture/task-control-plane.md:137` to state the real tested contract: connection cutover replays the latest lifecycle event per distinct `inputMessageID` in the visible conversation window (preserving distinct settled outcomes across reused sessions and avoiding live-only historical streaming/retry replay without a live owner) plus at most the latest non-superseded `session.error` per Session in the selected tree, deduplicated by immutable event ID.

4. **CG-04 (P3, Fragmentation, `[CLEAN]`) — Single unknown hyphenated CLI flag is reported twice**
   - **Root Cause**: `packages/opencorvus/src/cli/index.ts:70` leaves yargs-parser's default `camel-case-expansion` enabled (required because CLI handlers consume camelCase aliases for declared options like `args.printLogs`, `args.dryRun`, `args.maxCount`), so yargs-parser injects synthetic camelCase twins for unknown hyphenated flags (e.g., `--unknown-switch` produces both `unknown-switch` and `unknownSwitch`), and yargs strict validation reports both names.
   - **Single-Source Fix**: Add a pure helper (e.g. in `packages/opencorvus/src/cli/unknown-options.ts` or `run-error.ts`, invoked in `cli/index.ts`'s `.fail(...)` handler) that reconciles yargs unknown-argument diagnostics against the actually supplied CLI tokens before `--`: when yargs reports both a supplied hyphenated flag (`unknown-switch`) and its parser-generated camelCase expansion (`unknownSwitch`) when that camelCase token was NOT supplied by the user, strip the synthetic twin and re-render the exact singular/plural localized EN/ZH message (`Unknown argument: ...` / `Unknown arguments: ...` / `无法识别的选项：...` / `无法识别这些选项：...`). Preserve declared camelCase aliases for all handlers and preserve exit code `1` + JSON envelope.

5. **CG-05 (P3, Legacy Debt, `[CLEAN]`) — Explicit `z.toJSONSchema(...) as JSONSchema7` tool declarations emit JSON Schema 2020-12 instead of Draft 7**
   - **Horizontal Root Cause**: Four tool schema sites call Zod v4 `z.toJSONSchema(...)` without `target: "draft-7"` and type-assert `as JSONSchema7`, emitting `"$schema": "https://json-schema.org/draft/2020-12/schema"` alongside 41 Draft 7 tool schemas:
     - `packages/opencorvus/src/tool/publish-interactive-artifact.ts:25`
     - `packages/opencorvus/src/tool/read-agent-message.ts:440`
     - `packages/opencorvus/src/orchestrator/dispatch-agents-tool.ts:109`
     - `packages/opencorvus/src/orchestrator/dispatch-agent-schema.ts:165`
   - **Single-Source Fix**: Pass `target: "draft-7"` (with `io: "input", reused: "ref", cycles: "ref"`) consistently across all four `z.toJSONSchema(...)` tool converters so the emitted wire dialect matches `JSONSchema7` and compiles cleanly under Ajv Draft 7 while preserving nested `$ref` / `definitions` resolution and `ProviderSchema.normalize` behavior.

### Slice CH (Visible Headed Chrome Desktop Web UI) — 6/7 Accepted (`CH-02`–`CH-07`), 1 Deferred (`CH-01`)

- **CH-01 (Medium, Focus & Keyboard, `[OVERLAPS_DIRTY]` — Deferred)**: `packages/overlay/src/app/dock.ts` currently carries an uncommitted concurrent sibling diff directly modifying `closeSideChatSurface()` (lines 83–92) to restore right-dock focus. Per `AGENTS.md` shared-workspace safety, leave `packages/overlay/src/app/dock.ts` completely untouched and record `CH-01` as owned/deferred to the sibling task.

6. **CH-02 (Medium, Focus & Keyboard, `[CLEAN]`) — Clicking terminal viewport redirects typing into open Terminal Find bar**
   - **Root Cause**: `packages/overlay/src/components/terminal/views.tsx:558` calls `bindings.restoreTerminalFocus(undefined, { explicit: true })`, and `packages/overlay/src/components/terminal/pane-state.ts:141-152` unconditionally diverts focus to `pane.searchInputRef` whenever `search.searchOpen()` is true, even for explicit clicks on the terminal viewport.
   - **Single-Source Fix**: Add `target?: "terminal" | "auto"` (or explicit viewport focus option `{ explicit: true, target: "terminal" }`) to `restoreTerminalFocus` in `packages/overlay/src/components/terminal/pane-state.ts`. When `target === "terminal"`, focus `pane.terminal?.focus()` directly while leaving the search bar and highlights open; passive restoration (resize/toolbar/reconnect) keeps `target: "auto"` so active search focus is preserved. Update `views.tsx` stage click (and scroll-to-bottom click) to pass `target: "terminal"`.

7. **CH-03 (Medium, Visual & Layout, `[CLEAN]`) — Transparent SVG/image dark ink loses legibility on dark surfaces**
   - **Root Cause**: Transparent media inside Notebook outputs (`NotebookArtifact.tsx` → `FilePart` → `.md-img`), standalone SVG/image file previews (`.file-editor-svg` / `.file-editor-image`), and the Image Preview Lightbox (`.image-preview-dialog__image-frame`) paint over dark theme backgrounds (`transparent` or `var(--surface)`), making dark-ink vector labels virtually invisible in Dark mode.
   - **Single-Source Fix**:
     - Define symmetric theme tokens `--media-checker-a` and `--media-checker-b` (high-legibility neutral transparency checkerboard in both `dark.css` and `light.css` — `#d4d6dc`/`#bfc3cb` in Dark, `#f4f5f7`/`#e4e6eb` in Light) and `--media-checker-size` in `design-language.css`.
     - Apply the shared transparency checkerboard surface directly to `.md-img`, `.file-editor-svg__image`, and `.image-preview-dialog__image-frame` (in `markdown.css`, `workspace.03a-editor-preview.css`, `messages.02-todo-image-preview.css`). Opaque images completely paint over the checkerboard pixels so opaque screenshots/photos remain visually unchanged, while transparent SVGs and PNGs gain crisp contrast across Notebook, standalone file preview, chat attachments, and Lightbox without altering exported image files.

8. **CH-04 (Medium, Contradiction, `[CLEAN]`) — Mission exit confirmation still exposes enabled primary `Create and start` / `Save draft` CTA**
   - **Root Cause**: `packages/overlay/src/components/MissionCreateDialog.tsx:95-140` keeps the primary submit button mounted and enabled while `leaving()` is true, and `packages/overlay/src/components/mission-create-model.tsx:234-245,416-448` allows `submit()` while `leaving()` is active, contradicting the warning text ("Keep editing, or discard this input to leave the form").
   - **Single-Source Fix**:
     - While `leaving()` is true in `MissionCreateDialog.tsx`, hide the primary submit button (`<Show when={!leaving()}>`) so the footer exposes strictly the two stated choices (**Keep editing** and **Discard input**).
     - Also guard `submit()` in `mission-create-model.tsx` with `if (leaving()) return` so keyboard form submission (`Enter`) cannot dispatch or save while exit confirmation is active.

9. **CH-05 (Low, Focus & Keyboard, `[CLEAN]`) — Opening Markdown Outline leaves focus on trigger so immediate `Escape` shrinks expanded right dock**
   - **Root Cause**: `packages/overlay/src/components/FileEditorPane.preview-navigation.ts:201-208` toggles `markdownOutlineOpen` without moving focus into `MarkdownOutline`, and `FileEditorPane.header.tsx` + `DocumentArtifact.tsx` do not intercept `Escape` on the outline trigger button while the outline is open, letting `app/shortcuts.ts` collapse the right dock.
   - **Single-Source Fix**:
     - In `packages/overlay/src/components/MarkdownOutline.tsx`, focus the active heading (`[data-active="true"]`) or first enabled `[data-ui="markdown-outline-item"]` on mount (via `onMount` + `queueMicrotask`, preserving scroll) so `ArrowDown` and `Escape` work immediately after keyboard or pointer open.
     - In `packages/overlay/src/components/FileEditorPane.header.tsx` and `packages/overlay/src/components/interactive-artifact/DocumentArtifact.tsx`, add plain-`Escape` handling on the outline trigger button when the outline is open to close the outline and stop propagation before outer dock shortcuts run.

10. **CH-06 (Low, Fragmentation, `[CLEAN]`) — Markdown Split can display two simultaneously active Find bars**
    - **Root Cause**: `FileEditorPane.tsx:474-481` keeps `MarkdownPreviewFind` mounted in Split while CodeMirror (`ui/editor-core.tsx`) owns an independent search panel. Opening preview Find and then pressing `Ctrl+F` in source renders two active Find bars with different queries and unclear Replace scope.
    - **Single-Source Fix**:
      - Expose a clean imperative handle (`{ open, close, isOpen, query }`) from `MarkdownPreviewFind` (`onReady`), and expose `closeSearch()` + `onSearchOpen` callback (firing when CodeMirror's `searchPanelOpen` transitions `false → true`) on `CodeEditor` (`ui/editor-core.tsx`).
      - Coordinate single active Find bar inside `FileEditorPane`: opening source Find (either via `findInFile`/`replaceInFile` or native CodeMirror `Ctrl+F` inside source) automatically closes `MarkdownPreviewFind` (`close({ restoreFocus: false })`); opening preview Find automatically closes CodeMirror's search panel (`closeSearch()`). When transitioning from one bar to the other via `findInFile`, optionally transfer the non-empty query only if desired — closing the inactive bar ensures only one Find bar is ever visible in Split, eliminating scope ambiguity without extra chrome.

11. **CH-07 (Low, Localization, non-overlapping single key in `zh-CN.json`) — Chinese error heading calls local corrupt PDF a "deliverable" (`无法显示此交付内容`)**
    - **Root Cause**: `packages/overlay/src/i18n/zh-CN.json:2347` translates `chat.artifacts.render_failed` as `"无法显示此交付内容"`, whereas `en-US.json:2347` is neutral (`"Unable to display this content"`), and `PdfPreview.view.tsx:102-105` reuses this shared key for ordinary workspace PDF files.
    - **Single-Source Fix**: Update `chat.artifacts.render_failed` (and verify neighboring `chat.artifacts.read_failed` / `loading` usage across workspace vs artifact surfaces) in `zh-CN.json` to neutral `"无法显示此内容"`, matching English `"Unable to display this content"` cleanly and staged via hunk-isolated blob index update to preserve all sibling edits in `zh-CN.json`.

## Verification Ledger (Completed 2026-12-30)

### 1. Backend / Architecture / CLI / Schema Gates
- `bun run --cwd packages/opencorvus typecheck`: **PASS** (exit 0)
- `bun test --cwd packages/opencorvus test/round25-slices-cg-ch-remediation.test.ts`: **6/6 PASS** (`CG-01` single-file & mixed rewind preview/apply/409 stale token, `CG-02` `code_intel` Zod + Ajv + OpenAI strict envelope round-trip, `CG-04` pure helper + live EN/ZH CLI exit code 1 single-option JSON diagnostic, `CG-05` Draft 7 Ajv compilation across explicit `z.toJSONSchema` tool schemas)
- `bun test --cwd packages/opencorvus test/harness-round6-runscript-edit-lsp-truncate-budget-diag-lru.test.ts`: **6/6 PASS** (confirming `code_intel` schema remains under the `< 820`-byte compact budget)
- `bun test --cwd packages/opencorvus test/server/session-event-connection-snapshot.test.ts`: **15/15 PASS** (matching `CG-03` architecture alignment)
- `bun run check:module-topology`: **PASS** (2,174 modules, 0 static cycles, 0 server cycles)

### 2. Overlay Pure-Logic, Static & Production Build Gates
- `bun test --cwd packages/overlay test/round25-slices-ch-remediation.test.ts`: **3/3 PASS** (`CG-01` UI rewind preview all-skipped & mixed formatting in EN/ZH, `CH-07` neutral i18n wording parity)
- `bun run --cwd packages/overlay check:i18n`: **PASS** (`2 locales, 6110 top-level keys`)
- `bun run --cwd packages/overlay check:css-tokens`: **PASS** (`16040 references across 2 documents; 300 global tokens acyclic; 138 stylesheets conform`)
- `bun run --cwd packages/overlay typecheck`: **PASS** (exit 0)
- `bun run --cwd packages/overlay build:vite`: **PASS** (`../dist-vite/assets/main-BFXtoOMz.js`, 6,044,645 bytes)

### 3. Visible Headed Chrome Real-Machine Visual Verification (`scratch/verify-ch-runner.mjs`)
- Environment: Installed Google Chrome (`headless: false`, `--force-device-scale-factor=1`), Node.js Playwright, isolated ports `19836` (OpenCorvus server) / `19837` (streaming SSE mock provider).
- Bundle integrity: `servedBundle === distBundle` (`./assets/main-BFXtoOMz.js`, `6,044,645` bytes byte-identical).
- Telemetry: `mockCallCount = 3`, **`nonStreamingCount = 0`**, **`pageErrors = []`**, **`consoleErrors = []`**, `0` surviving listeners on `19830..19840`.
- All 13 verification screenshots manually inspected via `read_file` (`MediaResolution: "high"`):
  - `CH-02`: `ch02-terminal-direct-type.png` (Terminal Find preserves `"Forecast"` while clicking shell stage routes `Write-Host "DIRECT_SHELL_OK"` directly to PowerShell).
  - `CH-03`: `ch03-dark-notebook-svg.png`, `ch03-dark-standalone-svg.png`, `ch03-dark-lightbox-svg.png`, `ch03-light-standalone-svg.png` (neutral transparency checkerboard renders black `"December"` text crisply across Dark Notebook, Dark Standalone SVG, Dark Lightbox, and Light Standalone SVG).
  - `CH-04`: `ch04-mission-unsaved-en.png`, `ch04-mission-unsaved-draft-en.png` (unsaved exit warning shows only `Keep editing` and `Discard input`; primary `Create and start` / `Save draft` CTA hidden and submit blocked).
  - `CH-05`: `ch05-outline-focused.png`, `ch05-outline-escaped-still-expanded.png` (`Enter` focuses Markdown Outline item; `ArrowDown` advances to `Section 2`; `Escape` closes outline, returns focus to trigger, and preserves expanded dock width `1175px -> 1175px`).
  - `CH-06`: `ch06-split-preview-find.png`, `ch06-split-source-find-single.png` (opening CodeMirror Source Find via `Ctrl+F` in Markdown Split automatically closes Preview Find so only one Find bar exists; `Escape` dismisses cleanly).
  - `CH-07`: `ch07-pdf-corrupt-en.png` (`"Unable to display this content"`), `ch07-pdf-corrupt-zh.png` (`"无法显示此内容"`, zero deliverable wording).

### 4. Deferred / Concurrently Resolved Item
- `CH-01` (`packages/overlay/src/app/dock.ts` `closeSideChatSurface` focus restoration): deferred cleanly because a concurrent sibling task (Wave 211, landed on `main` at `9734e17e0`) already modified `closeSideChatSurface` in `packages/overlay/src/app/dock.ts` to call `restoreRightDockFocus`; left untouched to preserve shared-workspace isolation.
