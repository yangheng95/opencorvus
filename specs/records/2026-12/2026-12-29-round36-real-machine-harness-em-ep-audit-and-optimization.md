# Round 36 Real-Machine Harness Audit (`EM`–`EP`, Ports `18641`–`18644`) & Source Optimization Plan

- **Date**: 2026-12-29
- **Workspace**: `D:\myhexin-local\opencorvus` (main workspace on `main`, probe baseline `4263d08f9`, adjudication HEAD `e44357080`)
- **Scope**: Real-machine end-to-end Windows harness audit and direct source remediation across 4 disjoint slices (`EM`–`EP`):
  - **Slice `EM` (Port `18641`, Wave 176 + `EM-03` folded into Wave 177)**: Tool execution (`bash`, `run_script`, `glob`, `search_code`, `read`, `todo`), lifecycle hooks, manual & threshold compaction, checkpoint rewind, multimodal attachments, and session prompt/inbox/abort/restart recovery.
  - **Slice `EN` (Port `18642`, Wave 177)**: Agent Client Protocol (ACP) JSON-RPC stdio server, Model Context Protocol (MCP) local stdio & Streamable Hypertext Transfer Protocol (HTTP) servers, Expert Squad authoring/manifest-v2/runtime projection, and Usage/Cost/Token accounting.
  - **Slice `EO` (Port `18643`, Wave 178)**: Recursive Self-Improvement (RSI) control plane, Permission & Question authority/races/cold recovery, Project & Workspace lifecycle, and live `@opencorvus-ai/sdk` (`OpenCorvusClient`) wire parity.
  - **Slice `EP` (Port `18644`, Wave 179)**: Visible headed Chromium (`headless: false`, `1440×900`, Node.js Playwright) live bilingual Desktop Overlay User Interface (`en-US` Dark & `zh-CN` Light): Chat/Composer/Permissions/Questions/SideChat/Rewind, Missions Board, Artifact Space, Git Changes/DiffView, Quick Open (`Ctrl+P`), Document Symbols, Scheduled Automations, and Archive/MCP/Skills Settings.

---

## 1. Recall

### 1.1 Original User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 Hard Constraints (`AGENTS.md`)
- Work directly in main workspace `D:\myhexin-local\opencorvus` on branch `main`; do not create unauthorized branches or worktrees.
- Preserve all unrelated peer workspace changes (never touch peer-dirty channel/route/tool/overlay files, `packages/overlay/src/i18n/*.json`, delivered `storage/migrations/*`, `bun.lock`, `Cargo.*`, or `patches/*`).
- Single source of truth per capability — zero fallbacks, shims, shadow states, or compatibility layers.
- Non-UI fixes require focused positive contract tests (zero negative-only tests).
- UI fixes forbid any UI automated tests; verify exclusively via rebuilt `packages/overlay/dist-vite` + Node.js visible headed Chromium (`headless: false`, `1440×900`) live bilingual (`en-US` Dark & `zh-CN` Light) interaction + manual `read_file` visual inspection of every after-fix screenshot.
- Any OpenAPI/route schema changes must regenerate `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/*`, and bilingual `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` from a clean committed `HEAD` snapshot (`withSourceSnapshot(["--treeish", "HEAD"])`) without bundling unrelated peer unstaged route diffs, and pass all repo gates & `.husky/pre-push`.
- Never use `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`; commit cleanly with exact pathspecs and push `main` to `origin/main`.

### 1.3 Live Probe Evidence Read & Source Verification
All 4 parallel Astra probe runs executed cleanly on Windows with zero repository edits and full port teardown:
1. **Slice `EM` (`C:\Users\hengu\AppData\Local\Temp\oc-r36-em-9a473d08\Round-36-EM.md`)**: 22 operations, 361/364 HTTP conformance, 1,868/1,868 Server-Sent Events (SSE), 207/207 streaming Large Language Model (LLM) requests, 7/7 SQLite integrity checks, **5 confirmed findings (1 P1 + 4 P2)**, 8 clean production files.
2. **Slice `EN` (`C:\Users\hengu\AppData\Local\Temp\oc-r36-en-da624f1c\Round-36-EN.md`)**: 46/46 ACP RPCs, 17/17 MCP operations, 24/24 Expert Squad operations, 395/418 HTTP conformance, 2,121/2,121 SSE, 144/144 streaming LLM calls, 12,012 accounting checks, **4 confirmed findings (4 P2)**, 7 clean production files (shares `server/routes/session/execution.ts` with `EM-03`).
3. **Slice `EO` (`C:\Users\hengu\AppData\Local\Temp\oc-r36-eo-89bdd954\Round-36-EO.md`)**: 40/40 RSI operations, 11/11 Project operations, 8/8 Permission/Question operations, 650/653 HTTP conformance, 27/27 SSE, 32 live `@opencorvus-ai/sdk` calls, 193/193 streaming LLM calls, 4 cold restarts, **2 confirmed findings (1 P1 + 1 P2)**, 2 clean production files.
4. **Slice `EP` (`C:\Users\hengu\.gemini\antigravity\brain\bcf09ead-c537-4248-baee-0d9e46b73ed1\scratch\r36-probe-ep-shots\Round-36-Slice-EP.md`)**: visible Chromium 159 (`headless: false`, `1440×900`) in `en-US` Dark & `zh-CN` Light, 307 full-viewport PNGs, 4,447 browser HTTP responses, 0 uncaught page errors, **6 confirmed bilingual findings (6 P2)**, 6 clean Overlay production files. Key failing screenshots (`zh-ignore.png`, `en-endings.png`, `en-symbol-parked.png`, `en-routes-symbols.png`, `zh-guide-symbols.png`, `en-json-compact.png`) were visually reviewed directly before adjudication.

All 17 findings (2 P1 + 15 P2) and all 22 unique production target files were verified against `HEAD` (`e44357080`) and live `git status --short`:
- Every candidate file is 100% clean in `git status --short` and unchanged since baseline `4263d08f9`.
- Assigning `EM-03` (`server/routes/session/execution.ts`) to Wave 177 alongside `EN-03` makes all 4 implementation waves **100% file-disjoint**.

---

## 2. Adjudicated Findings & File-Disjoint Remediation Plan

### Wave 176 — Slice `EM` Core (Inbox Attachment Preflight, Queued Waiter Settlement, Rejected Compaction Memory Filtering & Inbox Replay Headers)
**Owned files (8)**:
- `packages/opencorvus/src/session/inbox-admission.ts`
- `packages/opencorvus/src/session/harness-driver.ts`
- `packages/opencorvus/src/session/inbox.ts`
- `packages/opencorvus/src/server/routes/session/execution-replay.ts`
- `packages/opencorvus/src/server/routes/session/inbox.ts`
- `packages/opencorvus/src/memory/project/evidence.ts`
- `packages/opencorvus/src/memory/rollout-summary.ts`
- `packages/opencorvus/test/round36-em-harness.test.ts` (new positive contract test suite)

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EM-01` | **P1** | Invalid stored attachment references (foreign project, missing blob, mismatched MIME) pass inbox enqueue (`session/text-mime.ts:79` classifies locator only) and fail during claim materialization (`session/prompt/parts-files.ts:185`), whereupon `session/inbox-replay.ts:346` re-prepends them to `queue.nextTurn` and permanently blocks all subsequent valid inbox messages across restarts. | Add one shared stored-attachment preflight backed by `AttachmentStore.userInputReferences()` in `session/inbox-admission.ts` for new inbox submissions (preserving existing idempotent request replay and claim-time verification); wire it through `session/harness-driver.ts`, `server/routes/session/inbox.ts` (including mission branch), and queued prompts in `server/routes/session/execution-replay.ts`; declare typed 403/404/409 responses on inbox enqueue. |
| `EM-02` | **P2** | A synchronous queued prompt (`POST /session/{id}/message` behind an active turn) stalls indefinitely after its own inbox claim is returned with an admission failure because `session/inbox.ts:72–73` reports `disposition: "pending"` without correlating returned-claim failure events, and `execution-replay.ts:420–421` keeps polling. | Derive the latest matching returned-claim admission failure from the inbox claim/event sequence in `session/inbox.ts` (clearing it on a newer successful claim), and in `execution-replay.ts` settle the exact waiter with its typed admission error (or report the blocking busy conflict when a different earlier head failed). |
| `EM-04` | **P2** | Rejected compaction drafts (`not_smaller` / aborted) bypass `isRejectedAttemptMessage` (`session/compaction-handoff.ts:42`) in `memory/project/evidence.ts:85–98` and `memory/rollout-summary.ts:228–376`, contaminating project memory organizer prompts and rollout summaries as `[assistant final]`. | Reuse `isRejectedAttemptMessage` in both `memory/project/evidence.ts` (selecting the 2 preceding eligible messages, backfilling past rejected attempts) and `memory/rollout-summary.ts` (filtering rejected attempts before ranking, completion counting, and `[assistant final]` labeling). |
| `EM-05` | **P2** | `POST /session/{id}/inbox` (`session.inbox.enqueue` in `server/routes/session/inbox.ts:64,114`) enforces `resolveIdempotentRequestID` headers without declaring `requestIdentityParameters` in OpenAPI. | Attach `requestIdentityParameters` (and document `requestIdentitySources` agreement with `body.requestID`) on `session.inbox.enqueue` in `server/routes/session/inbox.ts`. |

---

### Wave 177 — Slice `EN` + `EM-03` (MCP Live Tool Discovery, Squad Catalog Conflict, Binary MCP Prompt 502, Prompt Attachment 403 & Bootstrap Config Conflict OpenAPI)
**Owned files (8)**:
- `packages/opencorvus/src/mcp/notifications.ts`
- `packages/opencorvus/src/mcp/project-catalog.ts`
- `packages/opencorvus/src/server/routes/squad-route-operations.ts`
- `packages/opencorvus/src/session/command-exec.ts`
- `packages/opencorvus/src/server/error-handler.ts`
- `packages/opencorvus/src/server/routes/session/execution.ts`
- `packages/opencorvus/src/server/openapi.ts`
- `packages/opencorvus/test/round36-en-harness.test.ts` (new positive contract test suite covering `EN-01`..`EN-04` + `EM-03`)

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EN-01` | **P2** | `mcp/notifications.ts:20–31` refreshes only the notifying session connection on `notifications/tools/list_changed`, while `mcp/project-catalog.ts:150` prefers the stale active project connection's `capabilitySnapshot` over the fresher session snapshot, leaving newly published tools invisible in project discovery until disconnect/reconnect. | Resolve the matching active project MCP connection by directory/project/server/config identity when handling a configured session `tools/list_changed` notification in `mcp/notifications.ts` + `mcp/project-catalog.ts`, refresh its own tool inventory via the existing generation-checked refresh before publishing the project change, and keep attachments/disabled servers and sibling projects isolated. |
| `EN-02` | **P2** | `server/routes/squad-route-operations.ts:49–55` passes through `ExpertSquadCatalogRevisionConflictError` but converts retryable `ExpertSquadCatalogConflictError` (thrown by `expert-squad/prompt-profile-resolver/catalog.ts:565` and mapped to 409) into 400 `ExpertSquadPackageError`. | Import `ExpertSquadCatalogConflictError` in `server/routes/squad-route-operations.ts` and rethrow it directly through the shared typed pass-through so 409 propagates cleanly to clients. |
| `EN-03` | **P2** | Binary/unsupported MCP prompt content throws a raw `Error` from `command/index.ts:272` which escapes `session/command-exec.ts:165` as an undocumented HTTP 500 `UnknownError` instead of a typed 502 error. | At `readMcpTemplate` in `session/command-exec.ts`, preserve typed projection/cancellation/argument errors and wrap other remote MCP prompt template failures in one named `McpPromptTemplateError` carrying command name and safe diagnostic; map it to 502 in `server/error-handler.ts` and expose its schema in `commandExecutionErrors` in `server/routes/session/execution.ts`. |
| `EM-03` | **P2** | `server/routes/session/execution.ts:108,253,380` declares only `HookBlockedResponse` (`DeclarativeHookBlockedError`) for 403 on prompt and file-bearing command execution, omitting `AttachmentProjectBoundaryError` (mapped to 403 in `error-handler.ts:135`). | Define one shared file-bearing execution 403 response (`DeclarativeHookBlockedError` + `AttachmentProjectBoundaryError.Schema`, preserving `RequestOriginForbiddenError` merge) in `server/routes/session/execution.ts` and apply it to prompt and file-bearing command routes while keeping shell's hook-only 403. |
| `EN-04` | **P2** | Project bootstrap throws 409 stored-config conflicts (`STORED_CONFIG_CONFLICT_ERROR_NAMES`) before route dispatch, but `server/openapi.ts:481–490` merges only 503 plugin-init and 404 persisted-project schemas, leaving runtime project routes missing 409 config conflict branches. | In `server/openapi.ts`, merge canonical named schemas for `STORED_CONFIG_CONFLICT_ERROR_NAMES` into runtime project operations' 409 responses using `projectRouteContextKind` and existing `mergeResponseSchemaBranch("409", ...)`, preserving operation-specific 409 unions. |

---

### Wave 178 — Slice `EO` (Project Metadata Update Deadlock & Concurrent Deletion 409 OpenAPI)
**Owned files (3)**:
- `packages/opencorvus/src/project/project.ts`
- `packages/opencorvus/src/server/routes/project.ts`
- `packages/opencorvus/test/round36-eo-harness.test.ts` (new positive contract test suite)

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EO-01` | **P1** | `PATCH /project/{projectID}` (`server/routes/project.ts:452–453`) calls `await Instance.refresh()` after `Project.update(...)`, entering `runTeardownTurn` -> `drainOtherServing` while holding a teardown park that blocks all new runtime admissions (including answering the very pending question/permission or cancelling the Task needed to finish the active prompt) — deadlocking Assistant, Task, and Mission sessions! | In `project/project.ts`'s `writeAttributes` post-commit `Database.effect(...)`, update `instance.project = data` when the active `ProjectInstanceContext` matches `id` and `updated.generation` (matching `updateMetadata` in `instance-preparation.ts:542`); in `server/routes/project.ts`, return the updated project directly from `PATCH /project/{projectID}` and remove the unconditional `await Instance.refresh()`. |
| `EO-02` | **P2** | Concurrent project deletions throw 409 `ProjectDurableAdmissionClosedError` (`project/deletion-registry.ts:184–188`), omitted from `deleteResponses` 409 union at `server/routes/project.ts:86–92`. | Add `Project.DurableAdmissionClosedError.Schema` to the shared `deleteResponses` 409 `namedErrorResponse` in `server/routes/project.ts:86–92`. |

---

### Wave 179 — Slice `EP` (Desktop Overlay Bilingual UI: Quick Open Surface URL & Pointer Selection, DiffView Review Key, Syntax-Accurate TS/Markdown/JSON Document Symbols)
**Owned files (6)**:
- `packages/overlay/src/app/OverlayRoot.tsx`
- `packages/overlay/src/app/dock.ts`
- `packages/overlay/src/components/DiffView.tsx`
- `packages/overlay/src/components/FileEditorPane.preview-state.ts`
- `packages/overlay/src/components/quick-open-controller.ts`
- `packages/overlay/src/utils/document-symbols.ts`

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EP-01` | **P2** | `showRightDockForExplicitAction()` (`app/dock.ts:65–68`) sets `primaryWorkspaceSurface("conversation")` in memory without updating the browser URL, leaving `?surface=space` or `?surface=mission-board` active so reloading snaps back away from the conversation/editor. | Register the existing `openConversationsSurface` navigation callback from `app/OverlayRoot.tsx` into `app/dock.ts` (avoiding circular imports) and invoke it once inside `showRightDockForExplicitAction()` when transitioning away from a non-conversation surface. |
| `EP-02` | **P2** | Quick Open's `onMouseEnter` fires on newly rendered rows under a stationary cursor (`QuickOpenDialog.tsx` calls `setSelectedIndex`), letting an unmoved pointer hijack keyboard `@entry5` + Enter to row 4 (`entry52`). | In `components/quick-open-controller.ts`, expose a guarded selection handler (only accepting focused options / explicit clicks rather than synthetic mouseenter) and attach a single delegated `pointermove` listener on the list container that tracks real pointer coordinate motion before updating `selectedIndex`, disposing cleanly with the list. |
| `EP-03` | **P2** | `DiffView.tsx:493–495` dynamically calls `t("review." + reason())`, displaying raw missing keys `review.whitespace` and `review.endings` and throwing `MissingI18nKeyError` in console. | Remove the broken `t("review." + reason())` banner in `DiffView.tsx`; rely on the localized comparison-kind explanation for whitespace-only, line-ending, and alignment-limit states, and display existing `file_editor.read_only` only when substantive hunks remain while review actions are restricted. Zero `i18n/*.json` edits. |
| `EP-04` | **P2** | `utils/document-symbols.ts:43–71` uses Latin regex line matching for JS/TS, extracting commented-out/template examples as symbols while omitting valid Unicode identifiers (`路线南岸`). | Replace JS/TS line-regex matching in `utils/document-symbols.ts` with syntax-tree declaration extraction powered by the installed CodeMirror language parser (`editorLanguage(path)`), and share a keyed reactive symbol consumer across `FileEditorPane.preview-state.ts` and `quick-open-controller.ts` so async grammar loads never publish stale results into another tab. |
| `EP-05` | **P2** | `utils/document-symbols.ts:17–27` toggles a boolean on any `>=3` backtick/tilde line, so a 4-backtick fence containing a literal 3-backtick sample exposes `# Example only` and hides `## Live routes`. | Replace the naive fence scanner in `utils/document-symbols.ts` with `lexMarkdown` (from `utils/markdown.ts`), walking heading tokens and skipping code blocks as a whole while mapping exact raw source line numbers. |
| `EP-06` | **P2** | `utils/document-symbols.ts:178–186` matches `/^  "([^"]+)":/` (literal 2-space indentation), missing all top-level keys in compact, tab-indented, or 4-space JSON/JSONC files. | Replace `extractJsonTopKeys` in `utils/document-symbols.ts` with `parseTree` from the installed `jsonc-parser` package (allowing comments for `.jsonc`), mapping root property key offsets to exact 1-based line numbers (preserving 200-entry bound and order). |

---

## 3. Verification & Delivery Gates
1. **Combined Backend Positive Contract Suites**:
   - `bun test packages/opencorvus/test/round36-em-harness.test.ts packages/opencorvus/test/round36-en-harness.test.ts packages/opencorvus/test/round36-eo-harness.test.ts`
2. **Typecheck, Clean-HEAD OpenAPI/SDK/Docs Sync & Repo Gates**:
   - `bun run --cwd packages/opencorvus typecheck`, `bun run --cwd packages/overlay typecheck`
   - Clean-HEAD sync of `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/*`, `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` + `docs:check` + `api:routes-check`
   - `check:control-lease-owners`, `check:database-migrations`, `check:sdk-imports`, `check:ai-runtime`, `generate-website-boundary.ts --check`, `check:module-topology`, `check:architecture-index`
3. **Real-Machine Bilingual Visible Chromium Visual Audit (`EP-01`–`EP-06`)**:
   - Rebuild `packages/overlay/dist-vite` (`bun run --cwd packages/overlay build:vite`).
   - Boot live `opencorvus serve` on fresh port `18649` and verify EVERY `EP-01`–`EP-06` fix in BOTH `en-US` Dark and `zh-CN` Light (`headless: false`, `1440×900`, Node.js Playwright) with manual `read_file` screenshot review and zero `MissingI18nKeyError` console errors.
4. **Atomic Commits, Delivery Ledger, Push & Cleanup**:
   - Exact-pathspec atomic commits on `main`, Delivery Ledger backfill + dual READMEs, pull-merge if behind, full `.husky/pre-push`, push to `origin/main`, confirm every commit `on_origin=True`, clean up all `$env:TEMP\oc-r36-*` temp dirs.

---

## 4. Delivery Ledger

### 4.1 Atomic Commits on `main`
1. `a8138df51` — `fix(opencorvus): remediate Round 36 Slice EM inbox attachment preflight, waiter settlement, compaction memory filtering, and replay headers (EM-01..EM-02, EM-04..EM-05)` (8 files, `+508 / -79`, includes `packages/opencorvus/test/round36-em-harness.test.ts`).
2. `4e430125f` — `fix(opencorvus): remediate Round 36 Slice EN + EM-03 MCP discovery, squad conflict, binary prompt 502, attachment 403, and bootstrap 409 contracts (EN-01..EN-04, EM-03)` (8 files, `+499 / -28`, includes `packages/opencorvus/test/round36-en-harness.test.ts`).
3. `f6145abb8` — `fix(opencorvus): remediate Round 36 Slice EO project metadata refresh deadlock and concurrent deletion 409 contract (EO-01..EO-02)` (3 files, `+191 / -42`, includes `packages/opencorvus/test/round36-eo-harness.test.ts`).
4. `f5e041371` — `fix(overlay): remediate Round 36 Slice EP bilingual Quick Open URL/pointer, DiffView i18n, and syntax-aware TS/Markdown/JSON symbols (EP-01..EP-06)` (6 files, `+286 / -99`, zero `i18n/*.json` edits, zero UI automated tests).
5. `30f3dd4f2` — `chore(sdk,docs): sync clean-HEAD OpenAPI, JS SDK, and bilingual API reference for Round 36 (EM-01, EM-03, EM-05, EN-03..EN-04, EO-02)` (5 files synced cleanly via `withSourceSnapshot(["--treeish", "HEAD"])` from `f5e041371`, `docs:check ok (487 ops, 29 groups)`, `api:routes-check ok — 7 rules and route inventory clean across 73 files, 14 streams`).

### 4.2 Automated Backend Contract Tests & Static Gates
- **Combined Round 36 Positive Contract Suites**:
  - `bun test packages/opencorvus/test/round36-em-harness.test.ts packages/opencorvus/test/round36-en-harness.test.ts packages/opencorvus/test/round36-eo-harness.test.ts` -> **14 pass, 0 fail, 213 `expect()` calls** (`EM` 5/5, `EN`+`EM-03` 6/6, `EO` 3/3), plus 39 existing `packages/opencorvus/test/project` regression assertions passing.
- **Typecheck & Overlay Production Build**:
  - `bun run --cwd packages/opencorvus typecheck` -> exit `0`.
  - `bun run --cwd packages/overlay typecheck` -> exit `0`.
  - `bun run --cwd packages/overlay build:vite` -> exit `0` (`main-BlzdU5oD.js`).
- **Repository Static & Architecture Gates**:
  - `bun run check:database-migrations` -> PASS.
  - `bun run check:sdk-imports` -> PASS.
  - `bun run check:ai-runtime` -> PASS.
  - `bun run check:module-topology --working-tree` -> PASS (`2,171` modules, `13,143` static edges, `0` static/server/dynamic cycles).
  - Clean-HEAD `docs:check` -> PASS (`487 ops, 29 groups`); `api:routes-check` -> PASS (`73 files, 14 streams`).
  - `bun run check:architecture-index` -> PASS.

### 4.3 Visible Headed Chromium Bilingual Visual Verification (`EP-01`–`EP-06`)
- Executed via Node.js Playwright (`headless: false`, `1440×900`) against live `opencorvus serve` on port `18649` serving the freshly built `packages/overlay/dist-vite` in both `en-US` Dark and `zh-CN` Light themes (**12/12 checks `ok: true`**, `0` uncaught `pageerror`, `0` `MissingI18nKeyError` console errors). Every after-fix screenshot was manually reviewed:
  - **`EP-01`** (`verify-ep01-space-en.png`, `verify-ep01-space-zh.png` & Missions surface check): Quick Open file/line jumps from `?surface=space` and `?surface=mission-board` update the URL to `?launcher=chat&productPillar=work`, switch to the conversation + right editor dock, and survive page reload.
  - **`EP-02`** (`verify-ep02-en.png`, `verify-ep02-fixed-zh.png`): With a stationary cursor parked over candidate row 4 (`entry52`), typing `@entry5` keeps keyboard selection locked on `quickOpenOption-0` (`Function entry5 L5` / `函数 entry5 L5`) and `Enter` navigates to line 5.
  - **`EP-03`** (`verify-ep03a-en.png`, `verify-ep03a-zh.png`, `verify-ep03b-en.png`, `verify-ep03b-zh.png`): Ignore-whitespace and `LF` -> `CRLF` Compare versions views render localized explanations and the conversion table cleanly with zero raw `review.whitespace` / `review.endings` strings and zero `MissingI18nKeyError`.
  - **`EP-04`** (`verify-ep04-en.png`, `verify-ep04-zh.png`): `routes.ts` Quick Open `@` symbol list shows only syntax-true declarations (`routeNorth (L4)`, `路线南岸 (L5)`, `docs (L6)`, `routeSouth (L9)`), excluding commented `routeRetired` and template-string `routeExample`, and `@路线` navigates to line 5.
  - **`EP-05`** (`verify-ep05-en.png`, `verify-ep05-zh.png`): `guide.md` 4-backtick outer fence containing a literal 3-backtick sample is skipped as a code block, surfacing only `H1 Route handbook (L1)` and `H2 Live routes (L9)`.
  - **`EP-06`** (`verify-ep06-en.png`, `verify-ep06-zh.png`): Compact single-line `compact.json` (`{"team":"EP",...}`) resolves `@team` to `Const team (L1)` / `常量 team (L1)`.
