# Round 35 Real-Machine Harness Audit (`EI`–`EL`, Ports `18631`–`18634`) & Source Optimization Plan

- **Date**: 2026-12-29
- **Workspace**: `D:\myhexin-local\opencorvus` (main workspace on `main`, probe baseline `9fe60ad14`, adjudication HEAD `ad9c26846`)
- **Scope**: Real-machine end-to-end Windows harness audit and direct source remediation across 4 disjoint slices (`EI`–`EL`):
  - **Slice `EI` (Port `18631`, Wave 172)**: Windows Pseudo-Terminal (PTY), File Tree/Content/Search/Ripgrep/Ignore, Language Server Protocol (LSP) diagnostics/problems, Git Worktree lifecycle, Computer-Use read-only diagnostics, Work Ledger & Workbench Board.
  - **Slice `EJ` (Port `18632`, Wave 173)**: Scheduled Automations (RFC 5545 Recurrence Rule / RRULE, Run Now, deletion replay, restart recovery), Continuous Goals (budgets, Unicode, retries), Memory/Rollout/QuickNote, Task & Mission Control Plane concurrency races.
  - **Slice `EK` (Port `18633`, Wave 174)**: Command-Line Interface (CLI) standalone vs attached (`--url`) parity, Auth/Provider/Model lifecycle & deletion guards, Skill & Skill Market, Multica, Gateway, Mailbox & OpenAPI 3.1.1 audit.
  - **Slice `EL` (Port `18634`, Wave 175)**: Visible headed Chromium (`headless: false`, `1440×900`, Node.js Playwright) live bilingual Desktop Overlay User Interface (`en-US` Dark & `zh-CN` Light): Terminal PTY dock, Workspace File Explorer, CodeMirror Editor, Find/Replace, External Conflict, Markdown Split Preview, Command Palette (`Ctrl+K`), Global Search, Expert Squads, Evolution, Work Ledger, Mailbox & Settings.

---

## 1. Recall

### 1.1 Original User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 Hard Constraints (`AGENTS.md`)
- Work directly in main workspace `D:\myhexin-local\opencorvus` on branch `main`; do not create unauthorized branches or worktrees.
- Preserve all unrelated peer workspace changes (current dirty fence at `ad9c26846`: `packages/channel-runtime/src/adapters/matrix.ts`, `packages/opencorvus/src/server/routes/experimental.ts`, `packages/opencorvus/src/server/routes/vcs.ts`, `packages/overlay/src/i18n/en-US.json`, `packages/overlay/src/i18n/zh-CN.json`, `.json`).
- Zero edits to `packages/overlay/src/i18n/*.json`, delivered `storage/migrations/*`, `bun.lock`, `Cargo.*`, or `patches/*`.
- Single source of truth per capability — zero fallbacks, shims, shadow states, or compatibility layers.
- Non-UI fixes require focused positive contract tests (zero negative-only tests).
- UI fixes forbid any UI automated tests; verify exclusively via rebuilt `packages/overlay/dist-vite` + Node.js visible headed Chromium (`headless: false`, `1440×900`) live bilingual (`en-US` Dark & `zh-CN` Light) interaction + manual `read_file` visual inspection of every after-fix screenshot.
- Any OpenAPI/route schema changes must regenerate `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/*`, and bilingual `packages/docs/{en,zh}/reference/api.mdx` from a clean route snapshot without bundling unrelated peer unstaged route diffs, and pass `api:routes-check`, `docs:check`, `generate-website-boundary.ts --check`, `check:architecture-index`, `check:control-lease-owners`, `check:module-topology`, and `.husky/pre-push`.
- Never use `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`; commit cleanly with exact pathspecs and push `main` to `origin/main`.

### 1.3 Live Probe Evidence Read & Source Verification
All 4 parallel Astra probe runs executed cleanly on Windows with zero repository edits and full port teardown:
1. **Slice `EI` (`C:\Users\hengu\AppData\Local\Temp\oc-r35-ei-a4f8ad7fee\Round-35-EI.md`)**: 63 operations, 463 Hypertext Transfer Protocol (HTTP) probes, 3,898 Server-Sent Events (SSE) frames, **7 confirmed findings (1 P1 + 6 P2)**, 4 clean production files.
2. **Slice `EJ` (`C:\Users\hengu\AppData\Local\Temp\oc-r35-ej-ad75303a\Round-35-EJ.md`)**: 67 operations, 821 HTTP responses, 1,971 SSE events, 153 streaming Large Language Model (LLM) requests, 25 automation runs, 15 continuous goals, **6 confirmed findings (1 P1 + 5 P2)**, 9 clean production files.
3. **Slice `EK` (`C:\Users\hengu\AppData\Local\Temp\oc-r35-ek-39a55f1c75\Round-35-EK.md`)**: 100 documented operations (588 HTTP requests, 540/559 conformance), 142 CLI invocations, 200 streaming requests, **10 confirmed findings (3 P1 + 7 P2)**, 12 clean production files.
4. **Slice `EL` (`C:\Users\hengu\.gemini\antigravity\brain\bcf09ead-c537-4248-baee-0d9e46b73ed1\scratch\r35-probe-el-shots\Round-35-Slice-EL.md`)**: visible Chromium 159 (`headless: false`, `1440×900`) in `en-US` Dark & `zh-CN` Light, 305 full-viewport screenshots, 2,946 browser HTTP responses, 0 uncaught page errors, **7 confirmed bilingual findings (1 P1 + 6 P2)**, 6 clean Overlay production files. Key failing screenshots (`en-wrong-terminal.png`, `zh-tree-missing-src.png`, `en-md-cm-match.png`, `zh-offscreen-physical.png`, `en-single-after.png`) were visually reviewed directly before adjudication.

All 30 findings (6 P1 + 24 P2) and all 31 production target files were independently cross-checked against current `HEAD` (`ad9c26846`) source and live `git status --short`:
- Every finding remains live at `ad9c26846` (zero already-fixed duplicates).
- All 31 production files are 100% clean in `git status --short` and 100% disjoint across the 4 implementation waves.

---

## 2. Adjudicated Findings & File-Disjoint Remediation Plan

### Wave 172 — Slice `EI` (LSP, File Search/Ignore, Worktree OpenAPI)
**Owned files (5)**:
- `packages/opencorvus/src/lsp/manager.ts`
- `packages/opencorvus/src/file/paths.ts`
- `packages/opencorvus/src/server/routes/file.ts`
- `packages/opencorvus/src/server/openapi.ts`
- `packages/opencorvus/test/round35-ei-harness.test.ts` (new positive contract test suite)

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EI-01` | **P1** | `POST /lsp/problems` (`lsp/manager.ts:859–877`) passes an async `inspect` callback whose embedded TypeScript branch runs synchronous compiler diagnostics in a loop without yielding to the event loop, starving `GET /global/health` and unrelated project reads for 16–40 s. | Yield to the host event loop (`setImmediate`) at the start of the aggregate `inspect` callback in `lsp/manager.ts` and re-check `input.signal?.throwIfAborted()` after yielding before running `inspectDocument`. |
| `EI-02` | **P2** | `server/routes/file.ts:38–83` preserves backslash in escaped literal comma glob (`comma\,ei.txt`), which downstream separator normalization converts into `comma/,ei.txt`, selecting the wrong file in `GET /find` and producing 409 in `POST /file/replace-plan`. | Add one shared glob-token normalization step after `splitGlobQuery` in `server/routes/file.ts` that compiles escaped literal commas outside bracket classes (`\,`) into `[,]` before handing the tokens to both `GET /find` and `POST /file/replace-plan`, while preserving Windows path separators, braces, negation, and bracket classes. |
| `EI-03` | **P2** | `lsp/manager.ts` does not invalidate the cached embedded TypeScript workspace via `scripts.disposeWorkspace(root)` when configured script sources are created, moved, copied, or deleted via file mutations or watcher events, leaving stale TS2304 diagnostics and empty definitions until the new file is separately inspected. | Bind workspace source-membership invalidation to `workspaceCleanupState` in `lsp/manager.ts`: subscribe once per instance to `File.Event.Edited` (`file/contracts.ts`) and `FileWatcher.Event.Updated` (`file/watcher.ts`), call `scripts.disposeWorkspace(root)` when script files are created/edited/removed under registered roots, and unsubscribe cleanly on instance disposal. |
| `EI-04` | **P2** | `file/paths.ts:734–837` omits Git `info/exclude`, merges `.gitignore`/`.ignore`/`.rgignore` into one matcher per directory, and uses case-insensitive matching, disagreeing with ripgrep and the native project index on 4 rules. | Resolve the worktree's `info/exclude` via existing Git helper (`rev-parse --git-path info/exclude`), evaluate ignore families in exact ripgrep precedence (`.rgignore` > `.ignore` > `.gitignore` > `info/exclude`, deeper rule winning within each family), and use case-sensitive matching (`ignore({ ignorecase: false })`). |
| `EI-05` | **P2** | `DELETE /experimental/worktree` (`worktree.remove`) returns 409 `WorktreeUnmergedError` at runtime, missing from its OpenAPI 409 union (`server/routes/experimental.ts` is peer-dirty). | Extend `mergeResponseSchemaBranch` in `server/openapi.ts` to accept `"409"`, build `badRequestBranch(WorktreeUnmergedError, ...)` from the existing schema, and merge it into `worktree.remove` (matching `worktreeCreation` at lines 213 & 456–459). |
| `EI-06` | **P2** | `POST /experimental/worktree/reset` (`worktree.reset`) returns 400 `WorktreeResetFailedError` at runtime, missing from its OpenAPI 400 union. | Build `worktreeReset = badRequestBranch(WorktreeResetFailedError, ...)` in `server/openapi.ts` and attach via `mergeBadRequestSchemaBranch` on `worktree.reset`. |
| `EI-07` | **P2** | `lsp/manager.ts:826–833` emits duplicate entries in `skippedFiles` when the same missing file is requested under path aliases (`gone.ts`, `./gone.ts`). | Deduplicate resolved workspace problem targets by canonical `Filesystem.normalizeForCompare(absolute)` before splitting into `existing` and `missingSkipped` in `lsp/manager.ts`, preserving first wire spelling. |

---

### Wave 173 — Slice `EJ` (Automations, Recurrence, Mission Concurrency, Continuous Goals, Protected Memory OpenAPI)
**Owned files (10)**:
- `packages/opencorvus/src/scheduler/automation/commands.ts`
- `packages/opencorvus/src/scheduler/automation/wake.ts`
- `packages/opencorvus/src/scheduler/automation/manual.ts`
- `packages/opencorvus/src/scheduler/recurrence.ts`
- `packages/opencorvus/src/mission/execution-wake-admission.ts`
- `packages/opencorvus/src/server/error-handler.ts`
- `packages/opencorvus/src/server/routes/mission.ts`
- `packages/opencorvus/src/continuous-goal/schema.ts`
- `packages/opencorvus/src/server/routes/panel.ts`
- `packages/opencorvus/test/round35-ej-harness.test.ts` (new positive contract test suite)

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EJ-01` | **P1** | `scheduler/automation/commands.ts:530–568` accepts Task-owned runtime-bound sessions (`orchestrator`, `delegated-worker`, etc.) as `target.scope=session`, which fail on wake with `SessionRuntimeContractMissingError` and retry 5x (`scheduler/automation/wake.ts:114–118`). | Reject runtime-contract-required sessions (using the shared `RuntimeTemplateRegistry.isWorkerSessionKind` + `AgentRoleContract` / `sessionKindRequiresRuntimeContract` owner) with a typed 400 `ZodError` at `["target", "sessionId"]` in both snapshot and commit checks in `commands.ts` (while still permitting deletion/retirement of legacy definitions), and classify `SessionRuntimeContractMissingError` as permanent in `wake.ts` `isPermanentWakeFailure`. |
| `EJ-02` | **P2** | `mission/execution-wake-admission.ts:306` throws an untyped `Error` when a competing Mission opener commits between planning and preflight, producing undocumented HTTP 500 instead of a typed 409 carrying the winning opening event ID. | Define & throw a named `MissionExecutionOccurrenceConflictError` carrying `missionID`, `sessionID`, `requestID`, and `winningEventID` (when an active open closure won) in `execution-wake-admission.ts`, map it to 409 in `server/error-handler.ts`, and include `MissionExecutionOccurrenceConflictError.Schema` in the `mission.wake` 409 union in `server/routes/mission.ts`. |
| `EJ-03` | **P2** | `scheduler/automation/manual.ts:35–39` checks for a live automation definition before checking the deterministic accepted `AutomationFireTable` row, making already-accepted Run Now receipts return 404 after deletion even though fire & run history remain persisted. | Look up the deterministic manual `AutomationFireTable` row first in `manualApiRunReceipt`; on a hit, validate its immutable owning revision (`kind === "recurring"`, `definition_id === id`, `origin === "manual_api"`) and project the accepted receipt (including pending / unavailable-runs errors); preserve the live-definition 404 check for fresh non-accepted requests. |
| `EJ-04` | **P2** | `scheduler/recurrence.ts:20,96–100,220,603–604` runs a narrow regex (`DTSTART_PATTERN`) that rejects valid RFC 5545 `DTSTART;VALUE=DATE-TIME:...` and `DTSTART;TZID=...;VALUE=DATE-TIME:...` (either parameter order), even though `canonicalDatePropertyPrefix` already parses `VALUE=DATE-TIME`. | Remove the narrow `DTSTART_PATTERN` pre-check and derive the single anchored `DTSTART`, timezone, and value type directly from the parsed property parameters (`canonicalDatePropertyPrefix`), canonicalizing explicit `VALUE=DATE-TIME` to default `DTSTART` spelling before `rrule` parsing and deduplication while keeping all floating-start / invalid-zone / DST gap rejections intact. |
| `EJ-05` | **P2** | `continuous-goal/schema.ts:23,30` accepts unpaired UTF-16 surrogates in `objective` and `reason`, persisting malformed Unicode into SQLite and SSE streams. | Reuse `nonBlankUnicodeString` from `@/util/unicode-schema` (single source of truth) for `objective` (max 16,000) and `reason` (max 4,000) in `continuous-goal/schema.ts`, preserving length bounds, trimming, and readable historical views. |
| `EJ-06` | **P2** | `DELETE /panel/knowledge/memory/{id}` (`server/routes/panel.ts:290–304`) omits `ProtectedProjectMemoryError.Schema` from its 403 declaration, so OpenAPI only lists `RequestOriginForbiddenError`. | Declare `403: namedErrorResponse("Protected project memory document cannot be deleted", ProtectedProjectMemoryError.Schema)` on `DELETE /panel/knowledge/memory/{id}` in `server/routes/panel.ts` (letting `openapi.ts` merge `RequestOriginForbiddenError`). |

---

### Wave 174 — Slice `EK` (Provider Removal Guard, Gateway Fork Idempotency & Validation, Command/Skill/Mailbox/Multica Contracts)
**Owned files (13)**:
- `packages/opencorvus/src/provider/removal.ts`
- `packages/opencorvus/src/tool/panel/sessions.ts`
- `packages/opencorvus/src/panel/capability.ts`
- `packages/opencorvus/src/panel/capability-schema.ts`
- `packages/opencorvus/src/panel/artifact-query.ts`
- `packages/opencorvus/src/server/routes/app.ts`
- `packages/opencorvus/src/server/routes/global-provider-routes.ts`
- `packages/opencorvus/src/server/routes/skill.ts`
- `packages/opencorvus/src/expert-squad/multica/source-reader.ts`
- `packages/opencorvus/src/expert-squad/multica/operations.ts`
- `packages/opencorvus/src/server/routes/gateway.ts`
- `packages/opencorvus/src/server/routes/mailbox.ts`
- `packages/opencorvus/test/round35-ek-harness.test.ts` (new positive contract test suite)

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EK-01` | **P1** | `provider/removal.ts:225–347` omits `model_id`/`reasoning_effort`, checks merged `Config.snapshotForProject` on global removal (making inherited global providers appear project-owned), and short-circuits project removal on any same-named global provider (stranding project-only model extensions). | Select `model_id` and `reasoning_effort` on active non-tombstoned automations in `provider/removal.ts`; evaluate the exact post-removal candidate config per bound target (global, every project target, and session project) using the existing model/catalog resolution owner before any writes, returning 409 `ProviderInUseByAutomationError` with all affected definition IDs whenever a binding would lose its runnable model/variant. |
| `EK-02` | **P1** | `tool/panel/sessions.ts:107–125` drops `panelUIRequestContext(ctx)?.requestID` when calling `Session.fork`, causing identical `Idempotency-Key` gateway `fork_session` retries (and replays after restart) to create duplicate durable sessions instead of replaying or returning 409 `SessionForkReplayConflictError`. | Forward `panelUIRequestContext(ctx)?.requestID` into `Session.fork` in `tool/panel/sessions.ts` (matching `create_session` at line 85), preserving `session/fork-session.ts` deterministic identity & replay conflict checks. |
| `EK-03` | **P1** | `panel/capability.ts:399–409` accepts unqualified strings for `messageID`, `throughMessageID`, `title`; `tool/panel/sessions.ts:110–122` uses truthiness so empty strings silently drop fork boundaries and copy the entire conversation; dual boundaries and invalid titles throw 500. | Use canonical message ID schema and existing bounded trimmed fork title schema in `panel/capability.ts`, preserve the mutual-exclusion (`messageID` vs `throughMessageID`) refinement and emit its JSON Schema `not: { required: ["messageID", "throughMessageID"] }` in `panel/capability-schema.ts`, and forward validated fields by `!== undefined` presence in `tool/panel/sessions.ts`. |
| `EK-04` | **P2** | `panel/capability.ts` and `panel/artifact-query.ts` admit raw non-canonical strings for `sessionID` / `taskID`, causing malformed IDs in gateway `fork_session`, `delete_session`, and `query_task_artifacts` to escape as HTTP 500 `UnknownError`. | Use canonical `Identifier.schema("session")` and canonical task ID schema in `panel/capability.ts` and `panel/artifact-query.ts` so malformed IDs fail with typed 400 validation envelopes while well-formed missing/foreign IDs remain 404. |
| `EK-05` | **P2** | `GET /command` (`server/routes/app.ts:421–461`) supports exact lookup via `x-opencorvus-command-resolve` (used by CLI) and returns 404 `NotFoundError`, neither documented in OpenAPI `command.list`. | Document the optional `x-opencorvus-command-resolve` header parameter (percent-encoding, trimming, precedence over `catalog`) and 404 `NotFoundError` response in `server/routes/app.ts`. |
| `EK-06` | **P2** | `DELETE /global/providers/{providerID}` (`server/routes/global-provider-routes.ts:602–619`) declares only generic `errors(400)`, omitting `ProviderModelNotFoundError` returned when a dependent project default selects a removed global model. | Compose the 400 response in `server/routes/global-provider-routes.ts` using `badRequestOrNamedErrorResponse` with `Provider.ModelNotFoundError.Schema` (matching `routes/config.ts` and `routes/global.ts`). |
| `EK-07` | **P2** | `server/routes/skill.ts:57–62` (`SkillMountMutationBadRequest`) omits `ConfigCandidateValidationError`, returned on 400 when setting a project skill mount for an undeclared agent owner. | Add `ConfigCandidateValidationError` (via `ConfigCandidateValidationError.Schema` or named branch) to `SkillMountMutationBadRequest` in `server/routes/skill.ts`. |
| `EK-08` | **P2** | `expert-squad/multica/operations.ts:68–89` accepts duplicate squad IDs with conflicting names in upstream Multica catalog arrays, while preview resolves only the first row. | Export the existing `uniqueByID` guard from `expert-squad/multica/source-reader.ts` and apply it to fetched Multica catalog squads in `expert-squad/multica/operations.ts`, throwing 400 `ExpertSquadPackageError` identifying the duplicate squad ID. |
| `EK-09` | **P2** | `POST /gateway/control/action` and `POST /gateway/control/message` (`server/routes/gateway.ts`) enforce `x-opencorvus-request-id`, `Idempotency-Key`, and `X-Request-Id` via `resolveIdempotentRequestID` without declaring `requestIdentityParameters` in OpenAPI. | Attach `requestIdentityParameters` to both `gateway.control.action` and `gateway.control.message` route declarations in `server/routes/gateway.ts`. |
| `EK-10` | **P2** | `DELETE /mailbox` (`server/routes/mailbox.ts:46–54`) keeps ID uniqueness in an object-level runtime refinement invisible to JSON Schema (`uniqueItems`), and `PATCH /mailbox/read-all` accepts an optional strict empty JSON object without declaring an optional request body in OpenAPI. | Expose `uniqueItems: true` on `messageIDs` schema (preserving runtime error path) and declare the optional (`required: false`) `MailboxReadAllInput` JSON request body on `PATCH /mailbox/read-all` in `server/routes/mailbox.ts`. |

---

### Wave 175 — Slice `EL` (Desktop Overlay Bilingual UI: Terminal Focus/Shortcuts/Search, File Explorer, Palette Return Focus, Search Reveal, Split Editor CSS)
**Owned files (6)**:
- `packages/overlay/src/components/terminal/controller.ts`
- `packages/overlay/src/components/terminal/pane-state.ts`
- `packages/overlay/src/app/dock.ts`
- `packages/overlay/src/components/FileExplorerPanel.listing.ts`
- `packages/overlay/src/components/CommandPalette.commands.ts`
- `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`

| ID | Sev | Defect & Root Cause | Single-Source Remediation |
|---|---|---|---|
| `EL-01` | **P1** | Creating a new terminal tab from the lower secondary pane's toolbar keeps keyboard input inside the old lower shell: `terminal/controller.ts:272–287` re-runs focus restoration on visibility recomputation while `active() && focused` stays `true`, stealing focus back from the new upper tab. | Separate fit scheduling from focus restoration in `terminal/controller.ts`: track a memoized `isActiveFocused` boolean with `on(..., { defer: false })` (firing only on `false -> true` transitions or an explicit internal split transfer claim), never stealing focus back when `isActiveFocused` remains `true`. |
| `EL-02` | **P2** | `Ctrl+\`` (`openOrFocusTerminalTab` in `app/dock.ts:368–376`) unconditionally selects the first terminal tab in `rightDockTabs`, silently replacing a focused later terminal tab (e.g., tab 3 -> tab 1). | In `openOrFocusTerminalTab`, first resolve any visible terminal tab currently containing `document.activeElement` (or already active in primary/secondary dock), focusing it in place without swapping split positions; fall back to opening/selecting a terminal tab only when no visible terminal is targeted. |
| `EL-03` | **P2** | Returning to File Explorer (`Ctrl+Shift+E`) after opening another file clears child directory listings on activation (`FileExplorerPanel.listing.ts:248–266`) while keeping `expanded` state, leaving expanded sibling folders (`src`, `docs`) visibly open (`aria-expanded=true`) with zero children until manual Refresh. | Reconcile retained `expanded` directories during Explorer activation in `FileExplorerPanel.listing.ts`: after the scoped root listing loads, reload reachable expanded paths parent-first via the existing directory reader and concurrency limit, pruning paths removed from disk and honoring scope/cancellation. |
| `EL-04` | **P2** | Choosing a project in Command Palette (`Ctrl+K`) when an unsaved file is open, then selecting "Keep editing" in the unsaved changes dialog drops focus to `document.body`: `CommandPalette.commands.ts:397–401` ignores `context?.returnFocusTarget`. | Accept `context` in the project row callback in `CommandPalette.commands.ts` and invoke existing `restoreOriginFocus(context?.returnFocusTarget)` right before `onSelectProject(...)` so the unsaved-changes dialog captures the real editor as its return-focus opener. |
| `EL-05` | **P2** | Resizing a terminal pane (`terminal/pane-state.ts:347–362`) lets `@xterm/addon-search` refresh matches with `noScroll`, pushing the single highlighted match off-screen while the counter still displays `1 of 1 highlighted`. | In `terminal/pane-state.ts`, before fitting, check whether the active search-owned selection's buffer range is currently inside the viewport; after a real dimension change, if fitting scrolled that same search-owned selection out of view, scroll the buffer to reveal it without advancing matches or hijacking manual scrolls. |
| `EL-06` | **P2** | Pressing `Ctrl+Shift+F` (`focusWorkspaceSearchField` in `app/dock.ts:135–141`) in a scrolled short Search pane focuses and selects the query input with `preventScroll: true` while leaving it clipped completely above the scroll viewport. | After focusing and selecting the search query field in `focusWorkspaceSearchField`, measure its bounding rect against its nearest scrollable search panel container and adjust that container's `scrollTop` only when clipped (leaving page, editor, and secondary pane scroll offsets untouched). |
| `EL-07` | **P2** | In a narrow short Markdown Split pane (`workspace.02-editor-shell.css:434–499`), short-pane rules reset `min-height: 0` and outrank the preview-find sibling selector, collapsing preview find to 32 px rows and letting `.cm-search` completely bury source code lines. | Scope the short-pane rules in `workspace.02-editor-shell.css` for both `.document-tools--find ~ .file-editor-body[data-md-split="true"]` and `.file-editor-body[data-md-split="true"]:has(.cm-search)` (including inside `.right-dock-body[data-split="true"]`) so preview find preserves its 108 scaled px minimum (56/44 row floors) and `.cm-search` reserves space for the wrapped search form plus visible source lines and a usable preview row while scrolling cleanly inside `.file-editor-pane`. |

---

## 3. Verification & Delivery Gates
1. **Backend positive contract tests**:
   - `bun test packages/opencorvus/test/round35-ei-harness.test.ts`
   - `bun test packages/opencorvus/test/round35-ej-harness.test.ts`
   - `bun test packages/opencorvus/test/round35-ek-harness.test.ts`
   - Targeted existing regression tests covering `lsp`, `file`, `scheduler`, `mission`, `continuous-goal`, `provider/removal`, `gateway`, `mailbox`, `multica`, `skill`.
2. **Typecheck, OpenAPI/SDK/Docs & Repo Gates**:
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run --cwd packages/overlay typecheck`
   - Clean-HEAD OpenAPI, JS SDK, and bilingual `packages/docs/{en,zh}/reference/api.mdx` sync + `bun run api:routes-check` + `bun run docs:check`
   - `bun run check:control-lease-owners`, `bun run check:database-migrations`, `bun run check:sdk-imports`, `bun run check:ai-runtime`, `bun packages/opencorvus/script/generate-website-boundary.ts --check`, `bun run check:architecture-index`, `bun run check:module-topology`
3. **Real-Machine Bilingual Visible Chromium Visual Audit (`EL-01`..`EL-07`)**:
   - Rebuild `packages/overlay/dist-vite` (`bun run --cwd packages/overlay build:vite`).
   - Boot live `opencorvus serve` on fresh port `18639` with isolated `OPENCORVUS_HOME` and local streaming responder, drive visible headed Chromium (`headless: false`, `1440×900`, Node.js Playwright) across BOTH `en-US` Dark and `zh-CN` Light verifying every single `EL-01`..`EL-07` fix live, and inspect every after-fix screenshot via `read_file`.
4. **Atomic Git Delivery**:
   - Exact-pathspec atomic commits on `main`, Delivery Ledger backfill in this spec + surgical `+1` bullets in `specs/README.md` and `specs/records/2026-12/README.md`, pull-merge if behind `origin/main`, full `.husky/pre-push` verification, push to `origin/main`, confirm every commit `on_origin=True`, clean up all `$env:TEMP\oc-r35-*` temp directories.

---

## 4. Delivery Ledger

### 4.1 Atomic Commits (`main`)
| Commit | Wave / Slice | Summary | Files |
|---|---|---|---|
| `30f363311` | Wave 172 (`EI`) | `fix(opencorvus): remediate Round 35 Slice EI LSP, file search/ignore, and worktree OpenAPI defects (EI-01..EI-07)` | 5 (`lsp/manager.ts`, `file/paths.ts`, `server/routes/file.ts`, `server/openapi.ts`, `test/round35-ei-harness.test.ts`) |
| `3cca172d7` | Wave 173 (`EJ`) | `fix(opencorvus): remediate Round 35 Slice EJ automation, recurrence, mission, goal, and memory defects (EJ-01..EJ-06)` | 10 (`scheduler/automation/{commands,wake,manual}.ts`, `scheduler/recurrence.ts`, `mission/execution-wake-admission.ts`, `server/error-handler.ts`, `server/routes/{mission,panel}.ts`, `continuous-goal/schema.ts`, `test/round35-ej-harness.test.ts`) |
| `c5a72dcb1` | Wave 174 (`EK`) | `fix(opencorvus): remediate Round 35 Slice EK provider removal, gateway fork/validation, and route contract defects (EK-01..EK-10)` | 13 (`provider/removal.ts`, `tool/panel/sessions.ts`, `panel/{capability,capability-schema,artifact-query}.ts`, `server/routes/{app,global-provider-routes,skill,gateway,mailbox}.ts`, `expert-squad/multica/{source-reader,operations}.ts`, `test/round35-ek-harness.test.ts`) |
| `3b014a2a7` | Wave 175 (`EL`) | `fix(overlay): remediate Round 35 Slice EL bilingual terminal, explorer, palette, search, and split-editor UI defects (EL-01..EL-07)` | 6 (`app/dock.ts`, `components/CommandPalette.commands.ts`, `components/FileExplorerPanel.listing.ts`, `components/terminal/{controller,pane-state}.ts`, `styles/surfaces/workspace.02-editor-shell.css`) |
| `8c097ea1a` | Clean-HEAD SDK/Docs | `chore(sdk,docs): sync clean-HEAD OpenAPI, JS SDK, and bilingual API reference for Round 35 (EI-05..EI-06, EJ-02, EJ-06, EK-03..EK-07, EK-09..EK-10)` | 5 (`packages/sdk/openapi.json`, `packages/sdk/js/src/gen/{sdk,types}.gen.ts`, `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`) |

### 4.2 Automated & Repository Gate Verification
- **Combined Round 35 Backend Positive Contract Suites**:
  - `bun test packages/opencorvus/test/round35-ei-harness.test.ts packages/opencorvus/test/round35-ej-harness.test.ts packages/opencorvus/test/round35-ek-harness.test.ts` -> **28 pass, 0 fail, 349 expect() calls** (`EI` 9/9, `EJ` 7/7, `EK` 12/12).
- **Typecheck & Build**:
  - `bun run --cwd packages/opencorvus typecheck` (verified cleanly across Waves 172 & 174; Wave 173 initial pass before peer concurrent `session/index.ts` working-tree edits; full committed-HEAD `turbo run typecheck` verified via `.husky/pre-push`).
  - `bun run --cwd packages/overlay typecheck` -> **passed (exit 0)**.
  - `bun run --cwd packages/overlay build:vite` -> **built cleanly (`main-V-SjpmMz.js`)**.
- **Clean-HEAD Contract & Repository Gates**:
  - `bun run docs:check` (clean `HEAD` `3b014a2a7b12`) -> **`docs:check ok (487 ops, 29 groups)`**.
  - `bun run api:routes-check` (clean `HEAD` `3b014a2a7b12`) -> **`api:routes-check ok — 7 rules and route inventory clean across 73 files, 14 streams`**.
  - `bun run check:control-lease-owners` -> **passed (21 owners, 23 acquire sites)**.
  - `bun run check:database-migrations` -> **passed (OCV2 v44, 44 steps, 120 Drizzle mappings, 292 indexes, 132 foreign keys)**.
  - `bun run check:sdk-imports` -> **passed (`OpenCorvusClient`)**.
  - `bun run check:ai-runtime` -> **passed**.
  - `bun packages/opencorvus/script/generate-website-boundary.ts --check` -> **passed (87 declarations, 11 runtime exports, 0 changed)**.
  - `bun run check:module-topology --working-tree` -> **passed (2,168 modules, 13,082 static edges, 0 static cycles, 0 server cycles, 0 dynamic cycles)**.
  - `bun run check:architecture-index` -> verified prior to spec commit.

### 4.3 Real-Machine Bilingual Visible Chromium Visual Verification (`EL-01`–`EL-07`)
Executed via Node.js Playwright with **visible headed Chromium (`headless: false`, `1440×900`)** against rebuilt `packages/overlay/dist-vite` served on isolated `http://127.0.0.1:18639/ui/` in BOTH **`en-US` Dark** and **`zh-CN` Light** (**0 uncaught page errors**), with manual visual review of every after-fix screenshot:
- **`EL-01` (P1)** (`verify-el01-{en,zh}.png`): Creating a new terminal from the lower secondary pane's toolbar (`terminal-new`) directs subsequent typing (`echo NEW-TAB-FIXED-35`) straight into the newly selected upper terminal with zero clicks; old lower shell retains hollow unfocused cursor and untouched `OLD-SHELL-EL01`.
- **`EL-02` (P2)** (`verify-el02-{en,zh}.png`): Pressing `Ctrl+\`` while focused in `3. Windows PowerShell` preserves Tab 3 active and executes `echo TAB3-AFTER-HOTKEY` in Tab 3 without switching to Tab 1.
- **`EL-03` (P2)** (`verify-el03-{en,zh}.png`): Opening `docs/guide.md` and returning via `Ctrl+Shift+E` automatically restores expanded `src/deep/demo.ts` alongside `docs/guide.md` with zero manual Refresh click.
- **`EL-04` (P2)** (`verify-el04-{en,zh}.png`): Cancelling a Command Palette (`Ctrl+K`) project switch via "Keep editing / 继续编辑" restores focus straight back to `.cm-content` in `multi.txt`, accepting `CARETOK` at the preserved cursor with zero pointer clicks.
- **`EL-05` (P2)** (`verify-el05-{en,zh}.png`): Shrinking the lower terminal pane keeps the single highlighted search hit (`EL-line-19`, `1 of 1 highlighted` / `第 1 处·1 处高亮`) centered and visible across resize drags.
- **`EL-06` (P2)** (`verify-el06-{en,zh}.png`): Pressing `Ctrl+Shift+F` from the scrolled-down Exclude field in a short narrow Search pane smoothly scrolls the Search panel back to top (`scrollTop: 4`, `panelTop: 76`, `inputTop: 80..104`), revealing the focused and selected `R35Z-EL` query input with full focus ring.
- **`EL-07` (P2)** (`verify-el07a-{en,zh}.png`, `verify-el07b-cm-{en,zh}.png`, `verify-el07b-cm-scrolled-{en,zh}.png`): At `295 × 220` px split pane, Preview Find maintains `bodyHeight: 134px` (`minHeight: 108px`, rows `[77, 57]`), and CodeMirror Source Find (`.cm-search`) maintains `bodyHeight: 296px` (`sourceSlotHeight: 240px`, `scrollerHeight: 77px` clearly displaying highlighted `## Section 23` above the search box, `previewSlotHeight: 56px`, and smooth outer `.file-editor-pane` scrolling revealing all Find/Replace controls plus Markdown preview).

### 4.4 Accounting
- **Confirmed real-machine findings**: **30 / 30 remediated (100%)**, including **6 / 6 P1 (100%)** and **24 / 24 P2 (100%)**, with **0 deferred findings** and **0 peer workspace conflicts**.

