# Round 35 Harness Slices DC & DD — Astra Real-Machine Audit and Remediation

- **Date**: 2026-12-31
- **Status**: Completed
- **Scope**: Two parallel read-only Astra (`gpt-6.3-astra`, `xhigh`) real-machine audits (`Slice DC` backend Declarative Hooks & Permissions, Agent Client Protocol (ACP) stdio JavaScript Object Notation Remote Procedure Call (JSON-RPC), local stdio + remote HyperText Transfer Protocol (HTTP)/Server-Sent Events (SSE) Model Context Protocol (MCP), `code_intel` embedded TypeScript Language Server Protocol (LSP), Expert Squads & Skills, Artifact Space, Continuous Goals & Scheduled Automations cold crash recovery, Rollout/Rewind & full Command-Line Interface (CLI) parity on ports `19931`/`19933`/`19935`; `Slice DD` desktop Web User Interface (UI) Interactive Artifacts, Document/Media Previews, File Editor / Disk Compare / Markdown Split + Outline / Workspace Search, Built-In Terminal Split, Git Review & History, Browser Preview, Side Chat, Streaming Transcript / Rewind / Continuous Goal Heads-Up Display (HUD) / Mailbox / Mission Board & Settings Hub on ports `19932`/`19934`) and single-source remediation of all **8 confirmed `[CLEAN]` findings** (`DC-01`–`DC-03`, `DD-01`–`DD-05`).
- **Audited Base Revision**: `8bfabdba1` (concurrent sibling commits advanced `main` to `23fdaa697` during reporting; none touched any finding source file; implementation targets live `HEAD` `23fdaa697` on `main`).

## 1. Recall

### 1.1 User Request & Hard Constraints
- **Original Request**: `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Hard Constraints (`AGENTS.md`)**:
  - Work directly in `D:\myhexin-local\opencorvus` on branch `main`; never create unauthorized branches, worktrees, or clones.
  - Preserve all pre-existing and concurrent sibling dirty entries untouched (`packages/channel-runtime/src/adapters/matrix.ts`, `packages/opencorvus/src/server/routes/{experimental,vcs}.ts`, `packages/overlay/src/utils/tool.{details,receipts}.ts`, sibling hunks in `packages/overlay/src/i18n/{en-US,zh-CN}.json`, `specs/README.md`, `specs/records/2026-12/README.md`, `specs/records/2026-12/2026-12-31-goal-desktop-journeys.md`, and untracked `.json`).
  - Write this spec with full `Recall` before editing any repository source file.
  - Single-source root-cause fixes only; zero fallbacks, zero legacy compatibility shims, zero shadow state, zero synthetic messages, zero non-streaming Large Language Model (LLM) calls.
  - Positive contract tests only for backend (`packages/opencorvus/test/`) and pure-logic unit tests for overlay (`packages/overlay/test/`); zero UI automated tests and zero negative-only tests.
  - Verify all UI fixes in real visible headed Chrome via Node.js Playwright (`headless: false`, `--force-device-scale-factor=1`, exact bundle byte match `servedBundle === distBundle`, isolated ports `19936`/`19937`), manually inspecting every verification screenshot at high resolution via `read_file`.
  - Keep all credentials, secrets, and user-owned processes/ports (`7878`) strictly untouched; commit cleanly on `main`, pass all repository gates (`docs:check`, `api:routes-check`, `check:architecture-index`, `check:module-topology`), sync OpenAPI Specification (OpenAPI) / JavaScript (JS) Software Development Kit (SDK) / bilingual Application Programming Interface (API) docs from clean `HEAD` for `DC-02`, merge `origin/main` cleanly before push (no rebase/force/`--no-verify`), and push.

### 1.2 Audit Evidence Read & Verified
- **Slice DC Backend Report & Teardown**:
  - `scratch/slice-dc/final-report.md` & `scratch/slice-dc/teardown.json`
  - Metrics: `377` streaming LLM requests (`0` non-streaming; `371` Chat Completions + `6` native Responses), `475` direct HTTP attempts (`471` responses), `462` OpenAPI 3.1.1 JSON responses validated (`459` passed, `3` failed — all `DC-02`), `84` CLI invocations, `24` ACP JSON-RPC requests (`2` real stdio processes), `4,887` MCP fixture messages, `3,331` SSE records, `117` command hooks + `204` HTTP hook callbacks, `5` exact-PID forced server stops & cold restarts, `DA-01`/`DA-02`/`DA-03` regressions all passed, SQLite `PRAGMA integrity_check = ok` & `PRAGMA foreign_key_check = 0` rows & `0` live capacity leases, `0` remaining processes/listeners on `19931`/`19933`/`19935`, `0` audit repo writes.
  - Confirmed **3 `[CLEAN]` findings**: `DC-01` (P2), `DC-02` (P2), `DC-03` (P3).
- **Slice DD Desktop Web UI Report, Teardown & High-Resolution Manual Screenshot Inspection**:
  - `scratch/slice-dd/final-report.md` & `scratch/slice-dd/teardown.json`
  - Metrics: `310` visually inspected screenshots across `en-US`/`zh-CN`, Light/Dark, `1440×900` (`100%`) and `1024×760` (`100%` & `150%` via View → Zoom), startup bundle byte-match verified (`main-DiDgDcf6.js`, `6,180,336` bytes, exact match), `91` streaming LLM requests (`0` non-streaming), `0` remaining processes/listeners on `19932`/`19934`, `0` audit repo writes.
  - Manually inspected **9 key defect screenshots** at high resolution via `read_file` (`copy-svg.png`, `svg-zoom-feedback.png`, `excluded.png`, `disabled-only.png`, `disabled.png`, `uncached-selected.png`, `quote-worksheet.png`, `rsi-zh-dark.png`, `rsi-scroll.png`).
  - Confirmed **5 `[CLEAN]` findings**: `DD-01` (P2), `DD-02` (P2), `DD-03` (P2), `DD-04` (P2), `DD-05` (P3).

### 1.3 Live-Source Horizontal Audit & Root-Cause Analysis
1. **`DC-01` (P2 · Contradiction · `[CLEAN]`) — MCP prompt name collision leaves project status `connected` with visible tools while sessions retire the server and hide the reason**:
   - **Phenomenon & Trigger**: Registering an MCP server whose prompt names normalize to the same runtime identifier (e.g., `test_greet` and `test:greet` -> `dcpair:test_greet`) leaves `GET /mcp/project` reporting `{ "dcpair": { "status": "connected" } }` and `GET /mcp/tools` listing both tools, yet session `capability_search` reports `"availability": "unavailable"` with generic `"MCP server dcpair is unavailable."` while the actual collision diagnostic appears only in server logs.
   - **Horizontal Shared-Mechanism Audit**:
     - `mcp/inventory.ts:171-215` (`refreshConnectionCapabilityInventory`) supports only single-family `"tool" | "prompt" | "resource"`.
     - `mcp/connection-factory.ts:428-434` verifies only `"tool"` on initial connection, bypassing prompt collision validation until a later prompt fetch.
     - `mcp/resources-prompts.ts:93-110` (`fetchPromptsForClient`) and `mcp/notifications.ts:50-72` (`registerNotificationHandlers`) catch `McpRuntimeNameCollisionError`, log a warning, and silently retain the prior connection and `"connected"` status.
     - Meanwhile `mcp/scoped-tools.ts:37-55` validates all capability families together and `mcp/scoped-connections.ts:327-334` retires the scoped connection with `{ status: "failed", error }` on `McpRuntimeNameCollisionError`.
     - `tool/catalog-mcp-publications.ts:413-435, 489-500` discards `status.error` and emits a generic `"MCP server <id> is unavailable."`.
   - **Root-Cause Fix**:
     - Extend `refreshConnectionCapabilityInventory` (`packages/opencorvus/src/mcp/inventory.ts`) with a canonical `"tool_and_prompt"` verification mode (validating tools and prompts in one `commitConnectionCapabilityInventory` pass while keeping `resources/templates/list` lazy for servers that advertise `resources: {}` without responding eagerly on connect).
     - In `packages/opencorvus/src/mcp/connection-factory.ts:430`, verify `"tool_and_prompt"` when `!options.skipToolListVerification` so a colliding server fails cleanly during connection establishment with exact collision diagnostics across `GET /mcp`, `GET /mcp/project`, `GET /mcp/tools`, and `GET /command`.
     - In `packages/opencorvus/src/mcp/resources-prompts.ts:93-110` and `packages/opencorvus/src/mcp/notifications.ts:50-75`, when a subsequent refresh throws `McpRuntimeNameCollisionError`, invoke `markClientListFailure` (retiring the invalid connection revision and invalidating `CapabilityCatalogCache`) instead of swallowing it as `connected`.
     - In `packages/opencorvus/src/tool/catalog-mcp-publications.ts`, introduce `unavailableMcpServerReason(serverID, status)` so failed MCP servers surface their exact `status.error` (including colliding capability names) in `capability_search` `nextOwner.reason`.

2. **`DC-02` (P2 · Contract · `[CLEAN]`) — `POST /session/{sessionID}/summarize` omits `DeclarativeHookBlockedError` from its published OpenAPI 403 schema**:
   - **Phenomenon & Trigger**: A `PreCompact` declarative hook blocking `POST /session/:id/summarize` (and its idempotent retry / cold-restart replay) returns HTTP `403` with `{"name":"DeclarativeHookBlockedError",...}`, which fails OpenAPI 3.1.1 validation because `GET /doc` only publishes `RequestOriginForbiddenError` on 403.
   - **Horizontal Shared-Mechanism Audit**: Grepped all references to `DeclarativeHookBlockedError` across `packages/opencorvus/src/`: `server/error-handler.ts:336` maps it to 403, `server/routes/session/execution.ts:101` already declares it in its 403 `namedErrorResponse`, and `server/openapi.ts:672-705` (`addRequestOriginForbiddenContract`) automatically appends `RequestOriginForbiddenError` into any declared 403 `anyOf` schema. `server/routes/session/messages.ts:156-201` (`POST /:sessionID/summarize`) was the sole route omitting it.
   - **Root-Cause Fix**: Declare `403: namedErrorResponse("Compaction blocked by a declarative hook", "DeclarativeHookBlockedError")` on `POST /:sessionID/summarize` in `packages/opencorvus/src/server/routes/session/messages.ts`, then regenerate OpenAPI 3.1.1, JS SDK, and bilingual API docs from clean `HEAD`.

3. **`DC-03` (P3 · Fragmentation · `[CLEAN]`) — Text `write` on a previously read binary file returns an impossible "Use the Read tool first" error**:
   - **Phenomenon & Trigger**: Reading a PNG image via `read` succeeds via the binary snapshot path (without recording a text revision in `FileTime`), then calling `write({ filePath, content })` fails with `You must read file ... before overwriting it. Use the Read tool first`, trapping callers in an unsatisfiable loop.
   - **Horizontal Shared-Mechanism Audit**: Checked all callers of `FileTime.assert*`: `tool/edit.ts:174-175` and `tool/apply_patch.ts:124-126` use `FileTime.assertUnmodifiedIfObserved` (only failing if previously observed as text and modified) before binary checks; ONLY `tool/write.ts:124-125` invokes `FileTime.assert(ctx.sessionID, filepath, beforeBytes)` BEFORE `assertTextBytesNotBinary(beforeBytes, filepath)`.
   - **Root-Cause Fix**: Export `BinaryTextFileError` (with optional custom message & preserved `detail`/`reason`/`byteOffset`/`code`) from `packages/opencorvus/src/tool/text-file.ts`, and in `packages/opencorvus/src/tool/write.ts:121-126` run `assertTextBytesNotBinary(beforeBytes, filepath)` BEFORE `FileTime.assert`, throwing a typed `BinaryTextFileError` that explicitly explains the file is binary and directs the caller to `write` with `attachmentUrl` and `expectedAttachmentUrl` (from `Read`'s `source.url`).

4. **`DD-01` (P2 · State · `[CLEAN]`) — Copy image fails on displayed SVGs (`image/svg+xml`)**:
   - **Root Cause**: `packages/overlay/src/components/image-preview-model.tsx:505-534` sends every non-PNG blob directly to `createImageBitmap(blob)`, which Chromium does not support for `image/svg+xml` even though the lightbox `<img>` already decoded and rendered the SVG cleanly (`720 × 320`).
   - **Root-Cause Fix**: Extract a pure/canonical image-copy rasterization path in `packages/overlay/src/components/image-preview-model.tsx` (with testable MIME classification & dimension helper):
     - `image/png`: return unchanged bytes directly.
     - `image/svg+xml`: load a same-origin `URL.createObjectURL(blob)` into an `HTMLImageElement` (always revoking the object URL in `finally`), resolve exact positive target dimensions (`img.naturalWidth || imageSize().width`, `img.naturalHeight || imageSize().height`, bounded safely), render onto `<canvas>`, and encode once to `image/png`.
     - Other raster blobs: keep `createImageBitmap(blob)` -> `<canvas>` -> `image/png`.

5. **`DD-02` (P2 · Visual & Layout · `[CLEAN]`) — Zooming scrolls lightbox copy feedback out of view**:
   - **Root Cause**: `packages/overlay/src/components/ImagePreview.tsx:194,270-283` mounts `<span class="image-preview-dialog__copy-status">` inside the scrolling `.image-preview-dialog__body` (`overflow: auto`), so zooming/panning scrolls the toast up beneath `.image-preview-dialog__header` (clipping 28 of 46 px at `150%` zoom).
   - **Root-Cause Fix**: Wrap `.image-preview-dialog__body` and the `<Show when={copyFeedback()}>` live status pill inside a non-scrolling `.image-preview-dialog__viewport` container (`position: relative; flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden`) in `packages/overlay/src/components/ImagePreview.tsx` and `packages/overlay/src/styles/surfaces/messages.02-todo-image-preview.css`, anchoring the toast cleanly inside the visible preview viewport below the header across every zoom and pan offset.

6. **`DD-03` (P2 · Contradiction · `[CLEAN]`) — Explicitly disabled custom providers disappear from Settings → Providers management**:
   - **Horizontal Shared-Mechanism Audit**: `packages/overlay/src/components/settings/providers/controller.ts:215-229` counts all configured providers (`Configured 2`), while `packages/overlay/src/components/settings/providers/model.ts:223-230` (`configProviders`) silently skips any ID present in `disabled_providers` before `customProviderEntries` and `views.tsx:558-595` can render the existing `provider.policy.excluded_by_disabled_list` banner and Enable action.
   - **Root-Cause Fix**: Remove the `disabledProviderIds()` drop in `configProviders()` (`packages/overlay/src/components/settings/providers/model.ts`) so management counts, rows, search, Edit/Delete, and policy banners derive from the exact same saved custom provider definitions, and extend `allowProviderInConfig` (`packages/overlay/src/components/settings/providers/config-edits.ts`) + `handleAllowProvider` (`packages/overlay/src/components/settings/providers/provider-connections.ts`) with `effectiveAllowed`, `effectiveDisabled`, and `preserveEmptyDisabledOverride` so enabling a provider excluded by `enabled_providers` or inherited global `disabled_providers` succeeds in one explicit action (writing explicit `disabled_providers: []` in project scope when overriding an inherited global disable list).

7. **`DD-04` (P2 · State · `[CLEAN]`) — Spreadsheet formula cell without cached result is quoted as `(empty)` with empty display text**:
   - **Root Cause**: `packages/overlay/src/services/right-dock-chat-bridge.ts:160-167` labels every `cell.value === null` as `document.empty` (`(empty)` / `（空白）`) and appends `Displayed ""` even when `cell.formula` is present without a cached workbook value, and `packages/overlay/src/components/SpreadsheetCellBar.tsx` displays the formula with no indication that the cached result is unavailable.
   - **Root-Cause Fix**: Add `spreadsheetCellValueState(cell)` (`"value" | "empty" | "uncached_formula"`) in `packages/overlay/src/utils/document-selection.ts`; add localized key `document.result_unavailable` (`"Result unavailable"` / `"结果不可用"`) cleanly to `en-US.json` and `zh-CN.json` (hunk-staged from `HEAD`); use `spreadsheetCellValueState` in BOTH `right-dock-chat-bridge.ts` (quoting `Value Result unavailable` / `值 结果不可用` and omitting misleading `Displayed ""`) and `SpreadsheetCellBar.tsx` + `OfficePreview.css` (showing a compact localized `Result unavailable` / `结果不可用` indicator in the formula bar without inventing calculated values or modifying the file).

8. **`DD-05` (P3 · Localization · `[CLEAN]`) — Chinese Evolution completed-turn options expose generated English `Side chat · ` and `(fork #N)` title decorations**:
   - **Root Cause**: `packages/opencorvus/src/session/fork-lineage.ts:9,161-163,191-198` stores generated `"Side chat · "` prefixes and `" (fork #N)"` suffixes; `packages/overlay/src/utils/session-title.ts:34-58` localizes `(fork #N)` but omits `"Side chat · "`; and `packages/overlay/src/components/settings/rsi-presentation.ts` emits raw `source.title` without passing session titles through `formatLocalizedSessionTitle`.
   - **Root-Cause Fix**: Extend `formatLocalizedSessionTitleParts` in `packages/overlay/src/utils/session-title.ts` to localize generated leading `"Side chat · "` (including combined `"Side chat · <base> (fork #N)"`) using the existing `side_chat.title` and `fork.title.numbered` keys, and invoke `formatLocalizedSessionTitle` for session replay sources inside `packages/overlay/src/components/settings/rsi-presentation.ts` while preserving user-authored text, request excerpts, and collision discriminators.

## 2. Verification Plan
1. **Backend Positive Contract Tests & Clean-`HEAD` OpenAPI/SDK/Docs Sync**:
   - Add `packages/opencorvus/test/round35-slices-dc-remediation.test.ts` covering:
     - `DC-01`: MCP server with colliding prompt names (`test_greet` & `test:greet`) fails validation cleanly during connection/refresh (never reporting `connected` with visible tools while sessions reject it), and `capability_search` surfaces the exact collision error in `reason`.
     - `DC-02`: `POST /session/:id/summarize` returns HTTP `403` with `DeclarativeHookBlockedError` on `PreCompact` block and its OpenAPI route schema includes BOTH `DeclarativeHookBlockedError` and `RequestOriginForbiddenError`.
     - `DC-03`: Text `write` against an existing binary file (even without a text `FileTime.read`) throws `BinaryTextFileError` directing the caller to `attachmentUrl` and `expectedAttachmentUrl`, while existing text files still enforce `FileTime.assert`.
   - Run targeted backend tests, `packages/opencorvus typecheck`, Commit 1, then regenerate OpenAPI 3.1.1 / JS SDK / bilingual API docs from clean `HEAD` (Commit 2) and run `packages/sdk/js typecheck`.
2. **Overlay Pure-Logic Unit Tests & Static Checks**:
   - Add `packages/overlay/test/round35-slices-dd-remediation.test.ts` covering `DD-01` (SVG MIME & raster dimension resolution), `DD-03` (`configProviders` & `customProviderEntries` retaining `disabled_providers` with `policyExclusion.kind === "disabled_list"` and `allowProviderInConfig` enabling doubly-excluded custom providers), `DD-04` (`spreadsheetCellValueState`, `readSelectedCell`, and `formatDocumentContextForChat` for uncached formula vs cached formula vs truly empty cell in `en-US` and `zh-CN`), and `DD-05` (`formatLocalizedSessionTitle` & `formatRsiQualificationSourceOptions` localizing `Side chat · ` and `(fork #N)` in `zh-CN` while preserving authored text and discriminators).
   - Run overlay unit tests, `check:i18n`, `check:css-tokens`, `packages/overlay typecheck`, and `packages/overlay build:vite`.
3. **Real Visible Headed Chrome Visual Verification (Ports `19936`/`19937`)**:
   - Run `scratch/verify-dd-runner.mjs` using Node.js Playwright + visible Chrome (`headless: false`, `--force-device-scale-factor=1`), byte-verifying `servedBundle === distBundle`, verifying `0` non-streaming LLM requests, `0` `pageerror`, `0` surviving listeners, and manually inspecting EVERY verification screenshot at high resolution via `read_file` for `DD-01` (SVG copy succeeds as PNG), `DD-02` (zoomed `150%` `1024×760` lightbox copy toast fully visible below 4-line header), `DD-03` (`disabled_providers` custom provider visible, searchable, showing policy banner + Enable action, and re-enabling cleanly), `DD-04` (uncached `forecast.xlsx` formula bar badge + localized `Result unavailable` / `结果不可用` chat quote without fake `Displayed ""`), and `DD-05` (Chinese Evolution completed-turn selector showing `侧聊 ·` and `（分支 #1）` at `1024×760` `150%` Light & Dark).
4. **Clean Commits, Repository Gates & Push**:
   - Commit cleanly on `main` (Commit 1: backend `DC-01`–`DC-03`; Commit 2: clean-`HEAD` OpenAPI/JS SDK/API docs sync; Commit 3: overlay `DD-01`–`DD-05` with hunk-isolated `en-US.json`/`zh-CN.json`; Commit 4: Round 35 spec + hunk-isolated READMEs), pass `docs:check -- --treeish HEAD`, `api:routes-check -- --treeish HEAD`, `check:architecture-index`, `check:module-topology`, fetch/merge `origin/main`, verify `origin/main..HEAD`, and push.

## 3. Delivery & Verification Ledger

### 3.1 Delivered Commits on `main`
- **Commit 1 (`0c719b93a`)** — `fix(opencorvus): remediate Round 35 Slice DC MCP collision validation, summarize 403 OpenAPI contract, and binary write guard` (9 files, `+312/-22`):
  - `DC-01`: `packages/opencorvus/src/mcp/inventory.ts`, `packages/opencorvus/src/mcp/connection-factory.ts`, `packages/opencorvus/src/mcp/resources-prompts.ts`, `packages/opencorvus/src/mcp/notifications.ts`, `packages/opencorvus/src/tool/catalog-mcp-publications.ts`
  - `DC-02`: `packages/opencorvus/src/server/routes/session/messages.ts`
  - `DC-03`: `packages/opencorvus/src/tool/text-file.ts`, `packages/opencorvus/src/tool/write.ts`
  - Positive contract tests: `packages/opencorvus/test/round35-slices-dc-remediation.test.ts`
- **Commit 2 (`d5bf875ef`)** — `chore(sdk,docs): sync OpenAPI, JS SDK, and bilingual API docs for summarize 403 DeclarativeHookBlockedError` (4 files, `+37/-6`):
  - Generated strictly from clean `HEAD` (`0c719b93a`) via `withSourceSnapshot(["--treeish", "HEAD"], ...)`: `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/types.gen.ts`, `packages/web/src/content/docs/reference/api.mdx`, `packages/web/src/content/docs/zh-cn/reference/api.mdx` (zero sibling dirty route leaks).
- **Commit 3 (`984870e59`)** — `fix(overlay): remediate Round 35 Slice DD SVG copy, lightbox toast clip, disabled custom providers, uncached formula quote, and Chinese Evolution titles` (16 files, `+368/-61`):
  - `DD-01`: `packages/overlay/src/utils/image-preview-scale.ts`, `packages/overlay/src/components/image-preview-model.tsx`
  - `DD-02`: `packages/overlay/src/components/ImagePreview.tsx`, `packages/overlay/src/styles/surfaces/messages.02-todo-image-preview.css`
  - `DD-03`: `packages/overlay/src/components/settings/providers/model.ts`, `packages/overlay/src/components/settings/providers/config-edits.ts`, `packages/overlay/src/components/settings/providers/provider-connections.ts`
  - `DD-04`: `packages/overlay/src/utils/document-selection.ts`, `packages/overlay/src/components/SpreadsheetCellBar.tsx`, `packages/overlay/src/components/OfficePreview.css`, `packages/overlay/src/services/right-dock-chat-bridge.ts`, plus hunk-isolated `+1` line (`"document.result_unavailable"`) in `packages/overlay/src/i18n/en-US.json` and `packages/overlay/src/i18n/zh-CN.json`
  - `DD-05`: `packages/overlay/src/utils/session-title.ts`, `packages/overlay/src/components/settings/rsi-presentation.ts`
  - Pure-logic unit tests: `packages/overlay/test/round35-slices-dd-remediation.test.ts`
- **Commit 4 (this spec commit)** — `docs(specs): record Round 35 Slices DC & DD Astra audit and remediation` (Round 35 spec + hunk-isolated index bullets in `specs/README.md` and `specs/records/2026-12/README.md`).

### 3.2 Automated Verification
- **Backend Positive Contract & MCP Regression Tests**:
  - `bun test packages/opencorvus/test/round35-slices-dc-remediation.test.ts`: **3/3 pass** (`23` assertions — `DC-01` prompt collision retirement & surfaced `capability_search` reason, `DC-02` `POST /session/:id/summarize` 403 `DeclarativeHookBlockedError` runtime + OpenAPI schema with `RequestOriginForbiddenError`, `DC-03` binary `write` throwing `BinaryTextFileError` before `FileTime.assert` while text files still enforce `FileTime.assert`).
  - `bun test packages/opencorvus/test/mcp/mcp-discovery.test.ts`: **3/3 pass** (`29` assertions).
- **Overlay Pure-Logic Unit Tests & Static Checks**:
  - `bun test packages/overlay/test/round35-slices-dd-remediation.test.ts`: **4/4 pass** (`34` assertions).
  - `bun test packages/overlay/test/round34-slices-db-remediation.test.ts`: **4/4 pass** (`24` assertions).
  - `bun run check:i18n`: passed (`2` locales, `6,181` keys).
  - `bun run check:css-tokens`: passed (`16,235` refs, `300` global tokens, acyclic).
- **Typecheck & Production Build**:
  - `bun run --cwd packages/opencorvus typecheck`: `0` errors.
  - `bun run --cwd packages/sdk/js typecheck`: `0` errors.
  - `bun run --cwd packages/overlay typecheck`: `0` errors.
  - `bun run --cwd packages/overlay build:vite`: succeeded.

### 3.3 Real Visible Headed Chrome Visual Verification (Ports `19936` / `19937`)
- **Runner**: Node.js Playwright + visible installed Chrome (`headless: false`, `--force-device-scale-factor=1`), isolated user profile & server (`19936`) + strict streaming mock (`19937`), zero independent Vite server.
- **Startup Bundle Proof**: `servedBundle === distBundle === ./assets/main-DFVIDKoM.js` (`6,186,685` bytes, `exactMatch: true`).
- **Runtime Hygiene**: `10` streaming / `0` non-streaming LLM requests, `0` `pageerror`, `0` surviving listening sockets on `19931`–`19937`, all pre-existing sibling working-tree edits preserved untouched.
- **All 9 Verification Screenshots Manually Inspected at High Resolution (`read_file`, `MediaResolution: "high"`)**:
  1. `01-dd03-disabled-provider-visible.png`: `Configured 2 · Catalog 1 · 1 / 2 shown`, `Atlas Edited ddextra [Disabled]` row visible with `Test`/`Edit`/`Delete`, `Disabled by configuration (disabled_providers includes ddextra).` banner + `Enable in config` button.
  2. `02-dd03-provider-reenabled.png`: After clicking `Enable in config` in project scope (overriding inherited global `disabled_providers: ["ddextra"]`), `Catalog 2`, `Atlas Edited ddextra [Configured · Untested]`, policy banner cleared cleanly.
  3. `03-dd01-svg-copy-success-dark.png`: `region.svg` (`720 × 320 px`) lightbox zoomed to `125%`, Copy image succeeds via SVG-to-PNG rasterization with crisp green `Copied` pill below header.
  4. `04-dd02-svg-zoom-toast-150-light.png`: `1024×760` Light `150%` zoom with 4-line wrapped header (`headerBottom: 234`, `viewportTop: 234`, `bodyScrollTop: 80`), `Copied` pill (`toastTop: 247`, `toastBottom: 296`, `toastHeight: 49`) 100% visible below header inside `.image-preview-dialog__viewport`.
  5. `05-dd04-xlsx-uncached-bar-en.png`: `forecast.xlsx` cell `D2` (`=B2*C2`, uncached) renders compact `Result unavailable` badge in formula bar alongside `Quote to AI` pill.
  6. `06a-dd04-xlsx-uncached-bar-zh-150.png`: `1024×760` Dark `150%` zoom Chinese `forecast.xlsx` cell `D2` renders `结果不可用` badge cleanly in formula bar alongside floating `引用给 AI` pill.
  7. `06-dd04-xlsx-uncached-quote-zh-150.png`: Clicking `引用给 AI` quotes `D2 · 公式 =B2*C2 · 值 结果不可用` with zero `（空白）` and zero fake `显示文本 ""`.
  8. `07-dd05-rsi-zh-dark-150.png` & `08-dd05-rsi-zh-light-150.png`: `1024×760` `150%` zoom Chinese Evolution completed-turn selector in both Dark and Light modes displays `会话 · 侧聊 · ATLAS-DD publish the review artifacts` and `会话 · ATLAS-DD publish the review artifacts（分支 #1）` with zero English `Side chat ·` or `(fork #1)` leaks while preserving authored text and `#<suffix>` collision discriminators.
