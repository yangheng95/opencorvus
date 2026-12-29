# Round 20 Harness Real-Machine Audit & Optimization (Slices EG–EJ, Ports 18251–18260)

- **Date**: 2026-12-29
- **Status**: Completed (19/19 `[CLEAN]` Root-Cause Fixes Implemented, Verified in Positive Backend/SDK/Transport Tests & Live Visible Headed Chromium with 18 Post-Fix Screenshots Manually Inspected; 7 Concurrent-Dirty Findings Explicitly Deferred)
- **Audit Baseline Commit**: `a0b5bb6e7` (current HEAD `bce420b58`, v0.3.15, OpenCorvus V2 (OCV2) schema v42)
- **Workspace**: Single main working directory `d:\myhexin-local\opencorvus` (strictly preserving all concurrent foreign-modified files per `AGENTS.md` Rule VI)
- **Isolated Audit Port Block**: `18251–18260` (`EG`: `18251/18256`, `EH`: `18252/18257`, `EI`: `18253/18258`, `EJ`: `18254/18259`, post-fix verification: `18255/18260`)
- **Audit Mode**: 4 parallel read-only `gpt-6.3-astra` (`model_reasoning_effort=xhigh`) real-machine audits using real OpenCorvus `serve`, real streaming mock Large Language Models (LLMs) (`stream: true`), real disposable Git repositories & linked worktrees, real hard-kill cold restarts (`taskkill /F /T`), real SQLite OCV2 v42 inspection, real Command-Line Interface (CLI) / Agent Client Protocol (ACP) / Model Context Protocol (MCP) / JavaScript Software Development Kit (JS SDK) / Pseudo-Terminal (PTY) / Language Server Protocol (LSP) probes, and real visible headed Chromium (`headless: false`, Node.js + `playwright-core`).

---

## 1. Recall

### 1.1 User Request & Hard Constraints
- **Original User Request**:
  > `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Hard Constraints (`AGENTS.md`)**:
  - Work directly in the single main working directory `d:\myhexin-local\opencorvus` (no unrequested branch/worktree/clone); strictly preserve all concurrent foreign uncommitted files and never modify/stage/commit them.
  - Persist `Recall`, mandatory horizontal audits across shared mechanisms, complete defect matrix, and verification plan under `specs/records/2026-12/` **before** editing any source code.
  - Fix true root causes with a single current implementation and single source of truth; zero fallbacks, shims, shadow state, or synthetic/hidden messages.
  - Backend verification: strictly **positive** behavioral contract tests (zero negative-assertion tests).
  - User Interface (UI) verification: zero UI automated tests; verify every UI change live in visible headed Chromium (`headless: false`, Node.js, never Bun) and manually inspect every post-fix screenshot via `read_file`.
  - Git delivery (`AGENTS.md` Rule VI): commit only our task's clean paths using exact-path staging/commits, verify `origin/main..HEAD`, merge latest `origin/main` cleanly if needed, run `.husky/pre-push` (never `--no-verify`), and push automatically unless blocked by an unresolvable external issue.

### 1.2 Audit Execution, Visual Review & Teardown Receipts
All four parallel read-only Astra audits exited `0`, made zero modifications to `d:\myhexin-local\opencorvus`, and verified clean teardown (`0 LISTENING` on `18251–18259`, all `%TEMP%\oc-r20-slice-*` roots deleted via Node `fs.rmSync`):
- **Slice EG (`18251/18256`, Multi-Agent Orchestration, Subagents, Mission/Task Convergence, Cold Restart & Context/Rewind)**: 309 streaming LLM requests (`stream: true`), 2 hard process kills & cold restarts, SQLite OCV2 v42 `integrity_check = ok` & `foreign_key_check = 0 rows`. Report: `scratch/round20/slice-eg/report.md` (**4 findings**: 2 P1, 2 P2).
- **Slice EH (`18252/18257`, CLI, ACP, HTTP, JS SDK, MCP, Hooks, Skills, Automations, RSI Genome, QuickNotes, Artifact Space, Channels, PTY & File/LSP)**: 54 CLI commands, 43 ACP JSON-RPC requests, 361 direct HTTP requests, 65 JS SDK calls, 1 WebSocket probe, 270 streaming LLM requests, 321 MCP stdio frames + 89 HTTP MCP requests. Report: `scratch/round20/slice-eh/report.md` (**4 findings**: 1 P1, 2 P2, 1 P3).
- **Slice EI (`18253/18258`, Visible Chromium Workbench — Multi-Pane Splits, 18 Artifact Renderers, Artifact Space, Mission Board, Side Chat, Terminal, Git Review & Browser Preview)**: 97 streaming LLM requests, 18 published interactive artifacts, 195 PNG screenshots across Light/Dark × `en-US`/`zh-CN` × `1440×900`/`1280×720` × `100%`/`125%`, `pageErrors = 0`. Report: `scratch/round20/slice-ei/report.md` (**10 findings**: 5 P2, 5 P3).
- **Slice EJ (`18254/18259`, Visible Chromium Core Shell — Streaming, Composer, Permissions/Questions, Work Ledger, Global Search, Command Palette, All 19 Settings Panels, Mailbox & Fault Injection)**: 166 streaming LLM requests, all 19 settings tabs visited, 23 injected HTTP faults across 400/401/403/404/409/422/500/503 + offline submit + 2 backend restarts, 271 PNG screenshots, `pageErrors = 0`. Report: `scratch/round20/slice-ej/report.md` (**8 findings**: 1 P1, 5 P2, 2 P3).
- **Manual Pre-Fix Screenshot Visual Review**: Inspected 9 key defect screenshots via `read_file` (`ei-180-git-filter-shift.png`, `ei-60-space-sorted.png`, `ei-69-csv-scroll-trap.png`, `ei-165-terminal-compact.png`, `ei-92-goal-running.png`, `165-selfpin.png`, `235-after-retry.png`, `207-stale-palette.png`, `156-cal-down.png`).

### 1.3 Live Concurrent Workspace Boundary (`d:\myhexin-local\opencorvus`)
At `bce420b58`, the shared checkout contains active unrelated foreign edits in 28 paths (notably `matrix.ts`, `acp/{agent,agent-events,session}.ts`, `config/plugins.ts`, `mcp/resources-prompts.ts`, `quicknote/service.ts`, `scheduler/automation/{commands,views}.ts`, `server/project-route-context.ts`, `server/routes/{experimental,session/lifecycle,vcs}.ts`, `session/index.ts`, `terminal/{panel,views}.tsx`, `services/{chat,composer-model}.ts`, `i18n/{en-US,zh-CN}.json`, `workspace.02-editor-shell.css`, etc.).
- **19/26 confirmed findings** (including **ALL 4 P1s**) have **100% `[CLEAN]`** zero-collision fix paths and will be implemented and verified in this round.
- **7/26 findings** (`EG-03`, `EH-03`, `EH-04`, `EI-08`, `EJ-02`, `EJ-03`, `EJ-08`) directly overlap those concurrent foreign-dirty paths and are explicitly deferred with exact source analysis so zero foreign work is clobbered.

---

## 2. Mandatory Horizontal Audits of Shared Mechanisms

### 2.1 Mission Retention/Closure ↔ Child Task Execution Admission (`EG-01` P1 — `[CLEAN]`)
- **All Production Entry Points Audited (`git grep` over `taskExecutionEligible`, `requireExecutableTask`, `currentMissionTasks`)**:
  - Direct operator messages: `server/routes/orchestrator-control.ts` -> `task-api/messages.ts:231,317,477` -> `requireExecutableTask`
  - Ingress acceptance & scan: `engine/task-root-ingress-facts.ts:124`, `engine/task-root-ingress-disposition.ts:569`, `engine/task-root-ingress-scan.ts:93`
  - Physical activation & leases: `engine/task-root-fact-store.ts:71,212`, `engine/dispatch-lineage.ts:682`
  - Recovery & listing: `engine/store.ts:667,734,773,805`
  - Rewind, metadata, cancellation: `engine/rewind.ts:74,126,147,154`, `task-api/metadata.ts:24,39,56`, `task-api/cancellation.ts:311`
  - Mission closure & board: `mission/board.ts:185` (`currentMissionTasks`), `engine/store.ts:249,319,339` (`currentMissionTasks`)
- **Root Cause**: `engine/task-scope.ts:33` defines `taskExecutionEligible = and(isNull(EngineTaskTable.time_archived), taskNotDeleted)!` without checking parent Mission Session retention/closure when `EngineTaskTable.source = 'mission'`. Meanwhile, `mission/execution-closure-transactions.ts:172` archives ONLY the Mission Session (`session.time_archived`), and `work-ledger` hides the Mission and all nested Tasks. Thus `POST /task/:id/message` on a Task under an archived/closed Mission passes `requireExecutableTask`, accepts a new sequence, and runs live model turns invisibly!
- **Single-Source-of-Truth Fix**:
  - Keep a task-local predicate `taskRowActive = and(isNull(EngineTaskTable.time_archived), taskNotDeleted)!` for task-level retention/board enumeration (`currentMissionTasks`, `setEngineTaskArchived` self-check, stop cleanup).
  - Strengthen `taskExecutionEligible` in `engine/task-scope.ts` so that when `EngineTaskTable.source = 'mission'`, the owning Mission Session (`json_extract(metadata, '$.mission.session_id')` in the same `project_id` with `kind = 'mission'`) MUST exist with `time_archived IS NULL`, NOT have a `session.deleted` tombstone, AND NOT be closed under a latest `mission.execution.closed` event (while still permitting `mission.execution.closing` so in-flight stop settlement in `task-api/cancellation.ts` completes cleanly!).
  - Result: every single execution admission, lease, dispatch, rewind, metadata edit, and recovery scan automatically enforces parent Mission archive/delete/closure in the same transaction without duplicating SQL across 11 callers!

### 2.2 Cold-Restart Background Subagent Settlement Wakeup (`EG-02` P1 — `[CLEAN]`)
- **All Production Entry Points Audited**:
  - Live completion/error: `tool/delegate-agent.ts:340-349` -> `runtime/managed-subagents.ts:138-207` -> `BackgroundWakeup.notifySubagentSettled`
  - Cold-recovered permission continuation: `session/permission-continuation.ts:448-450,466-468` -> `BackgroundWakeup.reconcileSubagentSettlement`
  - Cold-restart interrupted assistant takeover: `engine/host-recovery.ts:623-666` -> `session/interrupted-assistant-recovery.ts:401-449`
  - Abandoned-turn recovery on next prompt / lazy takeover: all callers of `terminalizeRecoveredIncompleteAssistant`
- **Root Cause**: `session/interrupted-assistant-recovery.ts:401-449` commits `Session.completeInterruptedAssistant` and publishes the terminal error receipt, but NEVER triggers `BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: sessionID })`. Furthermore, if a second crash occurs *after* terminal commit but *before* parent inbox admission, `discoverInterruptedStandaloneSessions` only scans unfinished assistants and never rediscovers settled uncollected background children!
- **Single-Source-of-Truth Fix**:
  1. In `session/interrupted-assistant-recovery.ts`, after committing a terminal error/interruption on a non-task child session (excluding explicit cancellation `options?.cancelled`), invoke `BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: sessionID })` (reusing the exact deterministic `subagent-settled:<childID>:<finalMessageID>` idempotency key and live-parent/unarchived/unconsumed guards).
  2. In `engine/host-recovery.ts` (startup project initialization), run a bounded idempotent scan (`reconcileSettledBackgroundSubagents(projectID)`) over settled unarchived `session-local` background child sessions whose deterministic `subagent-settled:...` wake item has not yet been admitted and whose result has not been consumed, ensuring even crash-between-commit-and-enqueue delivers exactly once!

### 2.3 Internal Plugin Initialization Timeout Classification & Startup Recovery (`EG-04` P2 — `[CLEAN]`)
- **All Production Entry Points Audited**:
  - Internal plugin loading: `plugin/host/selection.ts:48-65`, `plugin/host/hook-lifetime.ts:5-60`, `plugin/azure.ts:74-82`
  - Catalog loading & issue capture: `provider/provider-state.ts:118-122`
  - Model reference validation & error mapping: `config/model-reference-validation.ts:249-260`, `server/error-handler.ts:174`
  - Startup recovery: `engine/host-recovery.ts:297-325`
- **Root Cause**:
  1. `plugin/azure.ts:77` runs synchronous `Bun.which("az")` during plugin startup inside `loadSelection`'s 5-second wall deadline (`PluginHookLifetime`). Under Windows cold-boot PATH/AV contention, `AzureAuthPlugin` exceeds 5s and throws `PluginHookError("PLUGIN_HOOK_TIMEOUT", "initialization (internal:AzureAuthPlugin)")`.
  2. `provider/provider-state.ts:118-122` flattens that typed `PluginHookError` into an untyped `{ phase: "plugin.catalog", message }` issue.
  3. `config/model-reference-validation.ts:249-260` converts EVERY `phase === "plugin.catalog"` issue into `ConfigCandidateValidationError` (HTTP `400`!) even for unchanged read-only calls (`GET /session/:id/usage`) and transient internal plugin hook timeouts!
- **Single-Source-of-Truth Fix**:
  1. In `plugin/azure.ts`, resolve `az` availability asynchronously/lazily when Azure CLI auth is actually invoked (or via non-blocking probe) instead of blocking internal plugin initialization with synchronous `Bun.which("az")` on every unrelated project boot!
  2. Preserve typed transient failure metadata (`code: "PLUGIN_HOOK_TIMEOUT" | "PLUGIN_HOOK_CANCELLED"`, `transient: true`) on `provider/provider-state.ts` `loadIssue` so `config/model-reference-validation.ts` throws a typed 503-mapped runtime availability error (`PluginInitializationUnavailableError`) instead of misclassifying transient hook timeouts as HTTP 400 `ConfigCandidateValidationError` (preserving 400 strictly for genuine user config/plugin declaration failures!).
  3. In `engine/host-recovery.ts`, schedule a bounded retry for transiently failed startup recovery directories so a transient initialization timeout never leaves a project unrecovered until the next manual request.

### 2.4 Capability Catalog Owner Isolation for Session-Attached MCP Servers (`EH-01` P1 — `[CLEAN]`)
- **All Production Entry Points Audited**:
  - `tool/catalog-mcp-publications.ts:210-467`
  - `mcp/host-session-runtime.ts:70-218`
  - `mcp/project-catalog.ts:170-260`
  - `tool/capability-runtime-catalog.ts:410-460`
  - `capability/catalog.ts:340-405`
- **Root Cause**: `tool/catalog-mcp-publications.ts:293` builds `mcpServerDescriptors` under `ownerRef: "mcp-config"` using `[...Object.keys(input.config.mcp ?? {}), ...attachedServers]` while reusing `ownerRevision: mcpCatalog.owner_revision` (which is a SHA-256 digest of `liveConfig.mcp` ONLY — never `attachedServers`!). Adding/removing/changing an ACP editor session's `mcpServers` changes the descriptor array published under `mcp-config` without changing `mcpCatalog.owner_revision`, tripping `capability/catalog.ts`'s immutable-source invariant (`CapabilityCatalogContractError`) and breaking prompts across every session, Panel, and Channel in that project with HTTP 500!
- **Single-Source-of-Truth Fix**:
  1. Publish ONLY `Object.keys(mcpCatalog.statuses)` (the exact configured servers from the observed `mcpCatalog` snapshot) under `ownerRef: "mcp-config"` with `ownerRevision: mcpCatalog.owner_revision`.
  2. Publish session-attached editor MCP servers (`hostCatalog.owner.entries` whose server is an attachment, not project-configured) as `mcp_server` descriptors under their OWN session owner `ownerRef = HostSessionMcpRuntime.catalogOwnerRef(hostCatalog.owner.owner_id)` with `ownerRevision: hostCatalog.owner_revision`, and bind their tools' `server_ref` to that same session `ownerRef` (instead of `"mcp-config"`).
  3. Retain `capability/catalog.ts`'s strict immutable-source check untouched so real contract violations remain caught!

### 2.5 JS SDK Header-Merge Generator Enforcement (`EH-02` P2 — `[CLEAN]`)
- **Root Cause**: `packages/sdk/js/script/build.ts:419-429` already patches bare `...options,\n ...params,` call sites with `headers: mergeHeaders(options?.headers, params.headers),`, but `a0b5bb6e7` overwrote `packages/sdk/js/src/gen/sdk.gen.ts` from a stale generator without `api:routes-check` or `check:sdk-imports` catching the regression!
- **Single-Source-of-Truth Fix**:
  1. Regenerate `packages/sdk/js/src/gen/sdk.gen.ts` via `bun run ./packages/sdk/js/script/build.ts` (restoring all 245 `mergeHeaders` call sites cleanly against current HEAD `openapi.json`).
  2. Add an explicit invariant check in `script/check-sdk-imports.ts` (run on every `.husky/pre-push`) that rejects any unmerged `...options, ...params,` call site in `packages/sdk/js/src/gen/sdk.gen.ts`, making this regression permanently impossible!

### 2.6 Overlay Transport Method-Aware Scope Resolution (`EJ-01` P1 — `[CLEAN]`)
- **All Production Entry Points Audited**:
  - `packages/overlay/src/services/api-request.ts:86-94`
  - `packages/overlay/src/services/tauri-transport.ts:202-210`
  - `packages/overlay/src/services/tauri-stream.ts:26-35,60-66`
  - `packages/overlay/src/services/api-state.ts:136-152,192-199`
  - All `apiUrl(` and `buildUrl(` callers across `packages/overlay/src/**`
- **Root Cause**: `buildUrl(path, query, baseUrl)` in `tauri-stream.ts:26` calls `apiUrlFromState(path, baseUrl)` without forwarding `method`, defaulting to `"GET"`. For `PATCH /work-ledger/project/:id/pin`, `routeRequiresProjectDirectory(path, "PATCH")` is `false`, while `routeRequiresProjectDirectory(path, "GET")` is `true` — so `tauri-transport.ts:204` re-injects `?directory=<activeDir>` onto a strict empty-query `PATCH` route, breaking 100% of Project Pin/Unpin operations with HTTP 400!
- **Single-Source-of-Truth Fix**:
  - Require `method` in `buildUrl(path, query, baseUrl, method)` and forward `input.method ?? "GET"` from BOTH `tauri-transport.ts:204` (`transport.request`) AND `tauri-stream.ts:62` (`openSocketStream`), ensuring every transport request resolves directory scope with its exact HTTP method!

### 2.7 Shared UI Primitives, Layout Budgets, Keyboard Focus & Live Search (`EI-01..07, EI-09..10, EJ-04..07` — `[CLEAN]`)
- **`EI-02` + `EI-09` (`Checkbox.tsx` + `selection-control.css`)**: Check `event.composedPath()` (not `event.target.closest(...)` on a detached SVG!) for `.oc-checkbox-control` / interactive ancestors before forwarding blank-area clicks in `Checkbox.tsx`, add `pointer-events: none` on `.oc-checkbox-indicator`, and strengthen unchecked `.oc-checkbox-control` and `.oc-radio-control` borders to >= 3:1 WCAG AA contrast in both Light and Dark themes using semantic tokens passing `check:css-tokens`.
- **`EI-01` + `EI-06` (`FileChangesView.tsx` + `changes.02-review.css`)**: Place the `Hide reviewed` filter before mutable bulk review buttons (`Mark all reviewed` / `Reset`) so toggling the filter never shifts its own horizontal coordinate, and restore keyboard focus to the surviving counterpart button (or stable toolbar control) when `Mark all reviewed` or `Reset` unmounts after click/Enter.
- **`EI-03` (`artifact-space.css`)**: Replace fixed `min-height: calc(160px * var(--ui-scale))` on `.msg-artifact-table__scroll` inside the Artifact Space inspector with `min-height: 0` (and allow `.artifact-space-inspector__body` to scroll gracefully at tiny heights) so sorting notes never clip `.msg-artifact-table__pagination` (`Next`) below `overflow: hidden`.
- **`EI-04` (`workspace.03a-editor-preview.css`, `workspace.03b-editor-code.css`)**: Bound `.file-editor-error.file-editor-compare-feedback` height cleanly in compact split panes, remove redundant nested scrolling on `.file-editor-table-preview` when `.msg-artifact-table__scroll` owns grid scroll, and reserve height for sticky header + >= 1 full editable row + horizontal scrollbar.
- **`EI-05` (`HtmlPreviewFrame.tsx` + `html-preview-theme.ts`)**: Intercept ordinary `<a href>` navigation inside the injected preview bridge script (keeping the authored artifact document mounted and notifying parent instead of silently replacing `srcdoc` with an unbridged origin document that kills `Escape`), preserving the existing `sandbox="allow-scripts"`.
- **`EI-07` (`inspector.06-terminal.css`)**: In `@container terminal-pane (height < 190px)`, allow wrapping or shrinkable input `flex: 1 1 calc(92px * var(--ui-scale)); min-width: calc(72px * var(--ui-scale))` and keep match count + Close button visible without hidden horizontal clipping.
- **`EI-10` (`continuous-goal.css`)**: Apply a visible >= 3:1 control-edge border & contrast surface token to `.continuous-goal__budgets .oc-text-field__input` in both Dark and Light themes (passing `check:css-tokens`).
- **`EJ-04` (`PermissionsPanel.tsx`)**: Use value equality on `modeScope`, keep pending focus handoff resilient across button unmount until `mode()` renders `SegmentedControl`, and move focus cleanly onto the checked radio input so `Escape` continues closing Settings.
- **`EJ-05` (`CommandPalette.tsx`)**: Refresh open palette search on Work Ledger membership changes (`task.created`, `task.deleted`, `session.created`, `session.deleted`, `mission.*`, etc.), not just `titleChanged`/`archiveUpdated`/`project.updated`, coalescing bursts cleanly.
- **`EJ-06` (`AutomationEditor.tsx` + `automations.01-list-form.css`)**: Keep downstream date/time controls stationary when Name blurs empty by reserving stable space / placing form-level blocker outside the upward-shifting path above Start date/Time so pointerdown->pointerup on the calendar button lands on the first click.
- **`EJ-07` (`work-ledger/candidate-query.ts` + `CommandPalette.commands.ts`)**: Support ordinal-prefixed chat queries (`"3. Twin Orchard"` -> matches `"Twin Orchard"` chats with backend pre-filter + disambiguated ordinal check, preserving literal numbered titles).

---

## 3. Complete Round 20 Defect Matrix & Disposition (26 Findings)

| ID | Sev | Surface | Root Defect Summary | Disposition | Target Files |
|---|---|---|---|---|---|
| **EG-01** | **P1** | Backend · Mission/Task Scope | Direct `POST /task/:id/message` runs new turns under closed, archived Missions invisibly | **FIX (Phase A)** | `engine/task-scope.ts`, `engine/task.ts` |
| **EG-02** | **P1** | Backend · Cold Restart Subagent | Cold recovery settles background child error without invoking durable parent wakeup | **FIX (Phase A)** | `session/interrupted-assistant-recovery.ts`, `engine/host-recovery.ts`, `session/background-wakeup.ts` |
| **EH-01** | **P1** | Backend · MCP Capability Catalog | Session-scoped ACP MCP attachments mixed into project `mcp-config` under unchanged revision -> 500 across sessions/Panel/Channel | **FIX (Phase A)** | `tool/catalog-mcp-publications.ts` |
| **EJ-01** | **P1** | Overlay · Transport Scope | Project Pin/Unpin always fails 400 (`Unrecognized key: "directory"`) because `buildUrl` drops HTTP method | **FIX (Phase B)** | `packages/overlay/src/services/{tauri-stream.ts,tauri-transport.ts}` |
| **EG-03** | **P2** | Backend · Session Archive | Archiving coding parent leaves delegated child writes and pending permissions live | **DEFER (dirty)** | `server/routes/session/lifecycle.ts` (active concurrent edit) |
| **EG-04** | **P2** | Backend · Plugin Init Timeout | Unrelated built-in `AzureAuthPlugin` timeout becomes HTTP 400 `ConfigCandidateValidationError` & blocks startup recovery | **FIX (Phase A)** | `plugin/azure.ts`, `provider/provider-state.ts`, `config/model-reference-validation.ts`, `server/error-handler.ts`, `engine/host-recovery.ts` |
| **EH-02** | **P2** | JS SDK · Header Merging | `a0b5bb6e7` regressed 245 `mergeHeaders` lines in `sdk.gen.ts`, turning 304 into 200 | **FIX (Phase A)** | `packages/sdk/js/src/gen/sdk.gen.ts`, `script/check-sdk-imports.ts` |
| **EH-03** | **P2** | Backend · ACP Question Opt-in | `OPENCORVUS_ENABLE_QUESTION_TOOL=1` exposes `question` to ACP clients without reply operation | **DEFER (dirty)** | `acp/agent-events.ts` (active concurrent edit) |
| **EI-01** | **P2** | Overlay · Git Review Toolbar | Clicking `Hide reviewed` shifts checkbox 54.8px right under `Mark visible reviewed`, risking unintended bulk review | **FIX (Phase B)** | `packages/overlay/src/components/FileChangesView.tsx`, `styles/surfaces/changes.02-review.css` |
| **EI-02** | **P2** | Overlay · Shared Checkbox | Clicking checked box directly on tick `<svg>` detaches SVG and causes root handler to re-check it | **FIX (Phase B)** | `packages/overlay/src/components/ui/Checkbox.tsx`, `styles/primitives/selection-control.css` |
| **EI-03** | **P2** | Overlay · Space Table Inspector | Sorting table adds note that pushes Pagination (`Next`) off-screen behind `overflow: hidden` | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/artifact-space.css` |
| **EI-04** | **P2** | Overlay · Split CSV Conflict | Conflict banner + preview + grid create 3-level scroll trap leaving 27px below sticky header | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/workspace.03a-editor-preview.css`, `workspace.03b-editor-code.css` |
| **EI-05** | **P2** | Overlay · HTML Artifact Preview | Following HTML link replaces `srcdoc`, breaking Escape dismissal in Inspector and Expanded views | **FIX (Phase B)** | `packages/overlay/src/utils/html-preview-theme.ts`, `components/interactive-artifact/HtmlPreviewFrame.tsx` |
| **EJ-02** | **P2** | Overlay · Stop Failure UX | Failed `POST /session/:id/abort` (500) gives no inline error while stream continues | **DEFER (dirty)** | `packages/overlay/src/services/chat.ts` (active concurrent edit) |
| **EJ-03** | **P2** | Overlay · Session Config Recovery | Retrying model leaves permission control stuck at "Not loaded" (and vice versa) | **DEFER (dirty)** | `packages/overlay/src/services/composer-model.ts` (active concurrent edit) |
| **EJ-04** | **P2** | Overlay · Settings Permission Reload | Clicking "Reload permissions" drops focus to `BODY` and breaks Escape closing Settings | **FIX (Phase B)** | `packages/overlay/src/components/settings/PermissionsPanel.tsx` |
| **EJ-05** | **P2** | Overlay · Live Global Search | Open Command Palette misses newly created tasks (`task.created`) and keeps stale unsuffixed label | **FIX (Phase B)** | `packages/overlay/src/components/CommandPalette.tsx` |
| **EJ-06** | **P2** | Overlay · Scheduled Calendar Click | Blank Name blur shifts calendar button down ~40px mid-click, causing first click to miss | **FIX (Phase B)** | `packages/overlay/src/components/settings/scheduled-automations/AutomationEditor.tsx`, `styles/surfaces/automations.01-list-form.css` |
| **EH-04** | **P3** | Backend · ACP Archived Error | Archived `set_mode` / `set_config_option` mislabel `data.operation` as `session.prompt` | **DEFER (dirty)** | `acp/agent.ts`, `acp/session.ts` (active concurrent edit) |
| **EI-06** | **P3** | Overlay · Git Review Focus | Bulk `Mark all reviewed` and `Reset` unmount focused button and drop focus to `BODY` | **FIX (Phase B)** | `packages/overlay/src/components/FileChangesView.tsx` |
| **EI-07** | **P3** | Overlay · Compact Terminal Search | Compact `< 190px` search bar clips match count and Close button off-screen | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/inspector.06-terminal.css` |
| **EI-08** | **P3** | Overlay · Terminal Search Escape | Terminal search stops handling Escape after Tab moves to Clear/Close | **DEFER (dirty)** | `packages/overlay/src/components/terminal/views.tsx` (active concurrent edit) |
| **EI-09** | **P3** | Overlay · Checkbox Contrast | Unchecked Checkbox border falls below 3:1 in Light (`2.11:1`) and Dark (`2.70:1`) | **FIX (Phase B)** | `packages/overlay/src/styles/primitives/selection-control.css` |
| **EI-10** | **P3** | Overlay · Goal Budget Inputs | Continuous Goal budget fields blend into disclosure (`1.06:1` border / `1.12:1` fill) | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/continuous-goal.css` |
| **EJ-07** | **P3** | Backend + Overlay · Ordinal Search | Displayed numbered chat label (`3. Twin Orchard`) returns 0 results in Global Search | **FIX (Phase A + B)** | `packages/opencorvus/src/work-ledger/candidate-query.ts` |
| **EJ-08** | **P3** | Overlay · Model Retry Focus | Successful model Retry unmounts button and drops focus to `BODY` | **DEFER (dirty)** | `packages/overlay/src/services/composer-model.ts` (active concurrent edit) |

---

## 4. Verification Plan

1. **Phase A (Backend / SDK)**:
   - Strictly positive behavioral contract test suite `packages/opencorvus/test/harness-round20-eg-eh-remediation.test.ts` verifying `EG-01`, `EG-02`, `EG-04`, `EH-01`, and `EJ-07` backend search, plus `packages/sdk/js/test/round30-sdk-headers-merge.test.ts` + `script/check-sdk-imports.ts` for `EH-02`.
   - Targeted regression checks: `packages/opencorvus`, `packages/sdk/js`, `packages/overlay` `typecheck`, `check:css-tokens`, `check:i18n`, `api:routes-check`, `docs:check`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:architecture-index`.
2. **Phase B (Overlay UI — Live Visible Headed Chromium `headless: false`, Node.js + `playwright-core`, ports `18255/18260`)**:
   - Rebuild `packages/overlay` (`bun run --cwd packages/overlay build`) and verify `check:renderer-surface`.
   - Drive real live UI verification in visible headed Chromium covering ALL 13 Phase B UI fixes (`EJ-01`, `EI-01`, `EI-02`, `EI-03`, `EI-04`, `EI-05`, `EI-06`, `EI-07`, `EI-09`, `EI-10`, `EJ-04`, `EJ-05`, `EJ-06`, plus `EJ-07` live search) across Light & Dark themes, `en-US` & `zh-CN`, `1280×720` & `1440×900`, zero `pageErrors`, capturing post-fix PNG screenshots under `scratch/round20/verify-shots/` and manually inspecting EVERY screenshot via `read_file`.
   - Verify complete teardown (`0 LISTENING` on `18255, 18260`, `%TEMP%\oc-r20-verify` deleted).
3. **Phase C (Spec Ledger, Exact-Path Commit & Push)**:
   - Backfill exact verification results and screenshot receipts into Section 5 below; sync `specs/README.md` & `specs/records/2026-12/README.md` cleanly without clobbering foreign lines; commit ONLY our clean files via exact-path commit; merge latest `origin/main` cleanly; verify `origin/main..HEAD`; push `origin/main` through `.husky/pre-push`!

---

## 5. Verification Ledger

### 5.1 Phase A — Positive Behavioral Contract Tests, Typechecks & Static Gates
- **Backend & Transport Contract Tests**:
  - `bun test --timeout 120000 packages/opencorvus/test/harness-round20-eg-eh-remediation.test.ts packages/overlay/test/round20-ej01-transport-scope.test.ts`: **6 pass, 0 fail (28 expect() calls, 36.14s)**
    - `EG-01`: `requireExecutableTask` rejects child Tasks under archived/closed Missions while `currentMissionTasks` retains board visibility and explicit reopen (`mission.execution.opened`) restores eligibility (**PASS**, 9.95s).
    - `EG-02`: `BackgroundWakeup.listUnreconciledSettledBackgroundSubagents` & `reconcileProjectSettledBackgroundSubagents` wake live parent idempotently exactly once for `ProcessExecutionInterruptedError` cold-restart child settlement (**PASS**, 4.22s).
    - `EG-04`: `PluginHookError("PLUGIN_HOOK_TIMEOUT")` preserved on `LoadIssue.code`, mapped to HTTP `503` `PluginInitializationUnavailableError`, startup `recoverStartedTaskProjects` retries once and succeeds, and `AzureAuthPlugin` caches `az` availability (**PASS**, 4.84ms).
    - `EH-01`: Real stdio MCP child attachment/detachment churn across Session A & Session B stays isolated under `host-session-mcp:<owner_id>` without mutating `mcp-config` `owner_revision` (**PASS**, 9.08s).
    - `EJ-07`: `topRowCandidates` resolves `"3. Twin Orchard"` to the exact 3rd duplicate chat while preserving literal numbered chat titles `"3. Release Checklist"` (**PASS**, 2.21s).
    - `EJ-01`: `buildUrl` forwards HTTP `PATCH` method so `/work-ledger/project/:id/pin` omits `?directory=` even when an active project directory is selected (**PASS**, 1.54ms).
- **JavaScript SDK (`EH-02`)**:
  - Patched all **245** bare `...options, ...params,` call sites in `packages/sdk/js/src/gen/sdk.gen.ts` with `headers: mergeHeaders(options?.headers, params.headers),` and enforced permanently in `script/check-sdk-imports.ts`.
  - `bun run check:sdk-imports`: **PASS (`sdk import check passed (OpenCorvusClient)`)**.
  - `bun test packages/sdk/js/test/round30-sdk-headers-merge.test.ts`: **3 pass, 0 fail (8 expect() calls, 5.45s)** (GET `If-None-Match` 304 + DELETE custom headers + generator patch check).
- **Typechecks, Build & Repository Checks**:
  - `packages/opencorvus` `typecheck`: **PASS (0 errors)**
  - `packages/overlay` `typecheck`: **PASS (0 errors)**
  - `packages/sdk/js` `typecheck`: **PASS (0 errors)**
  - `packages/overlay` `check:css-tokens`: **PASS (0 violations)**
  - `packages/overlay` `check:i18n`: **PASS (2 locales, 6105 top-level keys)**
  - `packages/overlay` `build` + `check-renderer-public-surface.ts`: **PASS (`1 assignment, 1 declared global`)**
  - `check:architecture-index`: **PASS**
  - `check:control-lease-owners`: **PASS (21 owners, 23 acquire sites)**
  - `check:package-topology`: **PASS (10 workspace packages, 0 cycles)**

### 5.2 Phase B — Live Visible Headed Chromium Verification (`headless: false`, Node.js + `playwright-core`, Ports `18255/18260`)
- **Runtime**: Real OpenCorvus `serve` on `http://127.0.0.1:18255/ui/` (`x-opencorvus-overlay-ui-source: directory`, freshly built `packages/overlay/dist-vite`, both native executables bound, real streaming mock OpenAI-compatible LLM on `127.0.0.1:18260`, **`pageErrors = 0`** across all runs).
- **All 13 Overlay UI Fixes + `EJ-07` Live Search Verified with 18 Post-Fix Screenshots Manually Inspected via `read_file`**:
  - **`EJ-01` (P1)** (`v01-ej01-pinned.png`, `v02-ej01-unpinned.png`): Pin & Unpin of both non-active (`proj-r20-1`) and active (`proj-r20-2`) projects returned **4× HTTP `200` `PATCH`** with `hasDirectoryQuery: false`; `PINNED` group transitioned `1 -> 0` cleanly.
  - **`EI-01` (P2)** (`v03-ei01-ei09-git-light.png`, `v04-ei01-hide-reviewed-checked.png`): Checking `Hide reviewed` shifted checkbox horizontal position by **`0.00 px`** (was `+54.79 px`); `Mark visible reviewed (3)` expanded cleanly to its right.
  - **`EI-02` (P2)** (`v05-ei02-tick-uncheck.png`): Clicking the exact center of the checked SVG checkmark unchecked `Hide reviewed` (`checkedAfterFirst: true -> checkedAfterTickClick: false`).
  - **`EI-03` (P2)** (`v10-ei03-space-table-sorted.png`): 156-row `table@1` sorted by `Amount ↑` in Artifact Space at `1280×720` Dark kept `Previous 1 / 4 Next` inside the viewport (`paginationTop: 675.3`, `paginationBottom: 707.3 <= bodyBottom: 712 <= viewportHeight: 720`, `nextVisibleInViewport: true`).
  - **`EI-04` (P2)** (`v09-ei04-csv-conflict-split.png`): Split CSV conflict pane under Review removed nested preview vertical scroll (`previewOverflowY: "hidden"`), bounded conflict banner (`108 px`), and exposed sticky header (`38.3 px`) + over 2 full editable rows (`usableRowSpace: 65.7 px` vs `firstRowHeight: 32.7 px`).
  - **`EI-05` (P2)** (`v11-ei05-html-preview.png`): Clicking external `<a href>` inside HTML `code@1` Preview kept authored `srcdoc` mounted (`stillAuthored: true`); focusing inner input and pressing `Escape` dismissed BOTH Expanded modal (`expandedClosedOnEsc: true`) and Space Inspector (`inspectorClosedOnEsc: true`).
  - **`EI-06` (P3)** (`v06-ei06-mark-all-focus.png`, `v07-ei06-reset-focus.png`): Keyboard `Enter` on `Mark all reviewed` transferred focus to `[data-ui="changes-reset-reviewed"]`, and `Enter` on `Reset` transferred focus back to `[data-ui="changes-mark-all-reviewed"]` (zero drop to `BODY`).
  - **`EI-07` (P3)** (`v12-ei07-terminal-compact.png`): Compact split terminal search bar wrapped cleanly (`barFlexWrap: "wrap"`, `barScrollWidth: 396 === barClientWidth: 396`) with `"1 of 4 highlighted"` and Close button fully visible (`closeRight: 1255.3 <= paneRight: 1272`, `clipped: false`).
  - **`EI-09` (P3)** (`v03-ei01-ei09-git-light.png`, `v08-ei09-git-dark.png`): Unchecked Checkbox border contrast measured **`3.79:1` Light** (was `2.11:1`) and **`5.23:1` Dark** (was `2.70:1`).
  - **`EI-10` (P3)** (`v13-ei10-goal-budgets-dark.png`, `v14-ei10-goal-budgets-light.png`): After live visual inspection caught `dialog.css` `(0,4,0)` specificity overriding `.continuous-goal__budgets .oc-text-field`, raised selector specificity in `continuous-goal.css`, rebuilt overlay, and confirmed Continuous Goal budget input border contrast **`5.43:1` Dark** (was `1.06:1`) and **`4.10:1` Light** (was `1.16:1`).
  - **`EJ-04` (P2)** (`v15-ej04-reload-focus.png`, `v16-ej04-escape-closed.png`): After injected 500 -> `Reload permissions` in Settings General, focus transferred onto checked `INPUT[type="radio"]` inside Settings (`insideSettings: true`), and `Escape` immediately closed Settings (`settingsStillOpen: false`).
  - **`EJ-05` (P2)** (`v17-ej05-live-palette.png`): While Command Palette remained open searching `Twin Harbor`, creating a 2nd `Twin Harbor` task via live `POST /task` automatically refreshed open results from `1 -> 2` showing both suffixed rows (`Twin Harbor (#ZQdL)` & `Twin Harbor (#1exB)`).
  - **`EJ-06` (P2)** (`v19-ej06-calendar-first-click.png`): Leaving Name blank and clicking Start date calendar button produced only `1.85 px` sub-pixel rounding (was `40.35 px` shift) and opened the calendar popover on the **very first click** (`calendarOpen: true`).
  - **`EJ-07` (P3)** (`v18-ej07-ordinal-search.png`): Searching `"3. Twin Orchard"` in Command Palette matched exact `1` result (3rd duplicate chat in `proj-r20-2`).
- **Teardown Receipt**: `18255` & `18260` -> **`0 LISTENING`**, `%TEMP%\oc-r20-verify` exists -> **`false`**.
