# Round 18 Harness Real-Machine Audit & Optimization (Slices BU–BX, Ports 18221–18230)

- **Date**: 2026-12-28
- **Status**: Completed & Verified (Phase A + Phase B + Phase C)
- **Isolated Audit Port Block**: `18221–18230` (`BU`: `18221/18226`, `BV`: `18222/18227`, `BW`: `18223/18228`, `BX`: `18224/18229`, post-fix verification: `18225/18230`)
- **Audit Mode**: 4 parallel read-only `gpt-6.3-astra` (`model_reasoning_effort=xhigh`) real-machine audits with isolated streaming mock Large Language Model (LLM) (`stream: true`), real OpenCorvus server (`serve`), real Agent Client Protocol (ACP) stdio processes, real Command-Line Interface (CLI) invocations, real disposable Git repositories, and visible headed Chromium (`headless: false`, Node.js + `playwright-core`).

---

## 1. Recall

### 1.1 User Request & Acceptance Criteria
- **Original User Request**:
  > `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Hard Constraints (`AGENTS.md`)**:
  - Persist `Recall`, horizontal audits, and remediation plan under `specs/records/2026-12/` **before** editing any source code.
  - Perform mandatory horizontal audits across shared mechanisms (cancellation, prompt-owner settlement, permission mode writes, focus restoration, error mapping, config validation) before treating any issue as local.
  - Fix true root causes with a single current implementation and single source of truth; zero fallbacks, shims, shadow state, or synthetic/hidden messages.
  - Backend verification: strictly **positive** behavioral contract tests (zero negative-assertion tests).
  - User Interface (UI) verification: zero UI automated tests; verify every UI change live in visible headed Chromium (`headless: false`, Node.js, never Bun) and manually inspect every post-fix screenshot via `read_file`.
  - Shared single main working directory (`d:\myhexin-local\opencorvus`): strictly preserve all concurrent foreign workspace modifications; commit via exact file paths only; never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.
  - Auto-push to `origin/main` after exact-path commits, `--treeish HEAD` topology/docs/route gates, and upstream merge if behind.

### 1.2 Audit Execution Evidence & Teardown Receipts
All four parallel read-only Astra audits exited `0`, left zero repository edits or staged changes, and verified full cleanup (`0 LISTENING` on `18221–18230` and all `%TEMP%\oc-r18-slice-*` roots removed via Node `fs.rmSync`):
- **Slice BU (`18221/18226`, Backend & Runtime)**: 144 streaming model requests (`stream: true`), 2 disposable Git projects (`proj-alpha`, `proj-beta`), real Mission/Task/Squad delegation, cold restart crash recovery, compaction/fork/rewind/rollout export-import, deletion authority, and Git lock contention probes. Report: `scratch/round18/slice-bu/report.md` (**5 findings**: 3 P2, 2 P3).
- **Slice BV (`18222/18227`, Protocol, CLI, ACP, Skills, Memory, MCP, PTY, VCS, Channels)**: 89 CLI invocations, 7 real ACP stdio processes, 399 recorded HTTP exchanges, real Feishu loopback webhook check, PTY Windows process-tree teardown check. Report: `scratch/round18/slice-bv/report.md` (**9 findings**: 5 P2, 4 P3).
- **Slice BW (`18223/18228`, Visible Chromium — Heavy Artifacts, Artifact Space, Right Dock, Terminal, Review/Git, Browser Preview, Narrow Dock)**: All 19 native interactive artifact renderers published via real streaming tool calls, 234 screenshots across Light/Dark × `en-US`/`zh-CN` × `1440×900`/`1280×720` × `280px/300px/340px` narrow docks, 2 uncaught `pageerror`s (both `BW-01`), 7 console errors (2 injected 500s + 5 `BW-07` Univer zero-width layout errors). Report: `scratch/round18/slice-bw/report.md` (**9 findings**: 1 P1, 5 P2, 3 P3).
- **Slice BX (`18224/18229`, Visible Chromium — All 19 Settings Sections, Real Mutations, Chat Streaming, Modals, Bilingual I18n, Fault Injection)**: 96 streaming model requests, 43 fault injections across `400/403/404/429/500/abort`, 423 screenshots across 8 desktop matrix configurations, `pageErrors: []`. Report: `scratch/round18/slice-bx/report.md` (**11 findings**: 1 P1, 5 P2, 5 P3).
- **Manual Screenshot Visual Verification Completed**: Inspected key defect screenshots via `read_file` (`bw-118-space-switch-failure.png`, `bw-172-sheet-arrows-300.png`, `bw-145-candles-en.png`, `bw-211-browser-origin-detail.png`, `bw-231-model-light-fit.png`, `143-race-final.png`, `148-general-race-final.png`, `178-typed-rejection.png`, `173-mem400-locale.png`, `153-auth-zh.png`).

### 1.3 Whole-Repo Search & Collision Audit Snapshot (`git status --short` at `91641b478`)
Concurrent workspace tasks currently hold active edits in:
- Backend foreign-dirty paths: `packages/channel-runtime/src/adapters/matrix.ts`, `packages/opencorvus/src/continuous-goal/*`, `control/message.ts`, `expert-squad/package-tool-capsule.ts`, `mcp/{instance-state,project-catalog,project-connections,project-tools,resources-prompts}.ts`, `question/index.ts`, `rsi/evolution-engine.ts`, `server/routes/{experimental,panel,session/inbox,skill,vcs}.ts`, `server/server.ts`, `session/{fork-session,harness-driver,index,loop*,prompt/*,rollout-hydration,runtime-contract}.ts`, `skill/{manager-sources,publication-recovery}.ts`, `task-api/messages.ts`.
- Overlay foreign-dirty paths: `packages/overlay/src/i18n/{en-US,zh-CN}.json` ONLY (all overlay TSX/TS/JS/CSS files are clean).
- SDK foreign-dirty paths: `packages/sdk/js/src/{expert-squad/files,platform-artifact-tool-ids,route-policy}.ts` (consequently `sdk:generate` OpenAPI regeneration must NOT run while foreign `server/routes/*` edits are uncommitted).

---

## 2. Mandatory Horizontal Audits of Shared Mechanisms

### 2.1 Shared Cancellation, Owner Settlement & Protocol Boundary (`BU-03`, `BV-01`, `BU-02`/`BV-05`)
- **Production Entry Points Audited**:
  - HTTP `POST /session/:id/abort` (`server/routes/session/lifecycle.ts`) -> `session/harness-driver.ts` -> `session/inbox-runner.ts` -> `engine/cancellation-scope.ts`
  - HTTP `DELETE /session/:id` & CLI `session delete` (`cli/cmd/session.ts`) -> `task-api/retention.ts` -> `session/prompt/owner.ts` & `session/deletion-authority.ts`
  - Task cancellation (`task-api/cancellation.ts`, `engine/writer.ts`) & Mission closure (`mission/execution-close-effects.ts`)
  - ACP `session/cancel` & `session/prompt` (`acp/agent-prompt.ts`, `acp/prompt-response.ts`)
- **Root-Cause Findings**:
  1. **ACP Protocol Boundary (`BV-01`, Clean — Fixing Now)**: `AcpPromptAgent.interrupt()` calls `this.sdk.session.abort(..., { throwOnError: true })` and shares `occurrence.cancellation` between the `session/cancel` notification handler and `runPrompt()`. When the server abort endpoint hits a 409 `TaskCancellationIncompleteError` (or any HTTP error) even after the underlying assistant message has ALREADY been aborted (`MessageAbortedError`, `source: "session.abort"`), `interrupt()` rejects both `cancel()` and `runPrompt()` *before* `acpPromptResponse()` inspects the settled reply, turning a real cancellation into an opaque JSON-RPC `-32603 Internal error` with `data: {}`.
  2. **Owner Settlement Under Project Git Lock (`BU-03`, Foreign-Dirty — Deferred)**: `session/prompt/owner-settlement.ts` acquires `ProjectGitLock.withLease` (120s max wait) before releasing durable prompt ownership even for ordinary idle chats with no managed worktree, while the shared `engine/cancellation-scope.ts` inactivity timer trips at 5,000ms. Blocked right now by foreign-dirty `session/prompt/owner-settlement.ts` and `session/loop.ts`.
  3. **Live Peer Standby Ownership Classification (`BU-02`/`BV-05`, Foreign-Dirty — Deferred)**: `session/prompt/owner.ts:settleForDeletion` releases dead owners and delegates to `session/deletion-authority.ts`, which reports every remaining live row (including idle standby rows with `active_input_message_id=NULL`) as an active prompt instead of returning the shared `live_peer_standby` diagnostic used by `session/message-mutations.ts`. Blocked right now by foreign-dirty `session/prompt/owner.ts`.

### 2.2 Shared Permission-Mode State Writer (`BX-01` P1, `BX-02` P2 — Clean, Fixing Now)
- **Production Entry Points Audited**: `services/permission-mode.ts` (shared singleton write queue + worktree-owner resolver), `components/ComposerPermissionControl.tsx`, `components/settings/PermissionsPanel.tsx`.
- **Root-Cause Findings**:
  - Both UI controls bind their checked state to confirmed `currentPermissionMode()` ONLY and guard `if (value === mode()) return` (or rely on Kobalte `SegmentedControl` suppressing `onChange` when clicking the already-checked confirmed value).
  - While an in-flight `PATCH /config { permission_mode: "full_access" }` is pending, clicking `ask` (the still-confirmed value) is silently dropped before reaching `setPermissionMode()`, so `permissionWriteGeneration` never increments and the in-flight `full_access` write wins and remains active!
  - Furthermore, write failures (`403`, `500`, network abort) only call `reportError()` (sent to `/log`), leaving ZERO visible UI alert, announcement, or retry path in either Composer or Settings → General.
- **Unified Fix**: Promote `pendingIntent` and `writeIssue` into `services/permission-mode.ts` as the single source of truth, bind both controls to `displayedPermissionMode()` (`pendingIntent ?? confirmedMode`), and render localized project-scoped failure feedback with retry in both surfaces (reusing existing `permissions.mode_configuration_failed` and `common.retry` keys).

### 2.3 Shared Interactive Artifact Teardown & Mount Lifecycle (`BW-01` P1, `BW-04` P2, `BW-07` P3 — Clean, Fixing Now)
- **Production Entry Points Audited**: `ArtifactSpaceInspector.tsx`, `InteractiveArtifactPart.tsx`, `TerminalArtifact.tsx`, `SpreadsheetArtifact.tsx`, `univer-spreadsheet-adapter.js`, `CandlestickArtifact.tsx`, `Model3dArtifact.tsx`, `WorkspacePanels.tsx`.
- **Root-Cause Findings**:
  - `TerminalArtifact.tsx:onCleanup` reads reactive `query()` (`props.stateKey`) BEFORE transferring/clearing `terminal`, triggering reactive re-entry during `<Show keyed>` replacement; the inner teardown clears `terminal = undefined`, causing the outer cleanup to throw `TypeError: Cannot read properties of undefined (reading 'buffer')`, breaking Solid reconciliation in Artifact Space.
  - `SpreadsheetArtifact.tsx` mounts Univer immediately inside force-mounted inactive Right Dock tabs (`0 × 0`), logging 5 layout errors (`The column width is less than 0`) and prematurely marking `data-ready="true"`.
  - `univer-spreadsheet-adapter.js` treats portaled Univer menus (`All sheets`) as outside focus targets, deactivating the workbook on open, dropping focus to `document.body` on `Escape`, and blurring the next deliberate `Tab` into the workbook.

### 2.4 Shared Keyboard Focus Restoration Across Menus & Forms (`BW-06`, `BX-03`, `BX-08`, `BX-09` — Clean, Fixing Now)
- **Root-Cause Pattern**: Four independent surfaces drop focus or jump to the wrong target when a floating menu, confirmation dialog, or inline editor closes:
  - Right Dock tab context menu (`views.context.tsx`): `onCloseAutoFocus` returns early when `pendingFocusRestore` is null (`Escape`), leaving focus on `BODY`.
  - Mailbox delete confirmation (`mailbox-model.tsx`): catch path clears `deletePending` without restoring focus to the row delete button or bulk trigger.
  - MCP edit form (`mcp-add-draft.ts`): `collapseMcpAddForm`/`dismissMcpAddForm` always focus top-level `refs.mcpAddTrigger` instead of the edited row's Edit button.
  - Scheduled automations form (`reads.ts`, `form-actions.ts`, `automation-view-model.tsx`): `New` button unmounts while the form is open, so `listReturnFocusElement.isConnected` is false on Escape/Cancel and focus falls back to Search instead of the remounted `New` trigger.

### 2.5 Shared Config Pre-Persistence Validation (`BV-03` — Clean, Fixing Now)
- `config/model-reference-validation.ts` called `channelState(id, raw, {})` with an empty environment object and added an ad-hoc exemption `resolved.diagnostic.message !== feishuVerificationError`, causing deterministic invalid enabled Feishu configs to persist and break subsequent `PATCH /config` and `POST /channel/runtime/restart` calls. Passing `process.env` (matching `channel/supervisor.ts` and `channel-runtime/registry.ts`) and removing the exemption restores a single source of truth.

---

## 3. Complete Round 18 Defect Matrix & Disposition (32 Unique Findings)

| ID | Sev | Surface | Root Defect Summary | Disposition | Target Files |
|---|---|---|---|---|---|
| **BW-01** | **P1** | Overlay · Space / TerminalArtifact | Cleanup reads reactive `props.stateKey` before taking local terminal ownership -> re-entrant `TypeError` breaks Artifact Space & exports stale file | **FIX (Phase B)** | `packages/overlay/src/components/interactive-artifact/TerminalArtifact.tsx` |
| **BX-01** | **P1** | Overlay · Permissions (Composer & General) | Rapid `ask -> full_access -> ask` drops reversal while `full_access` PATCH is in flight, leaving `Full access` active | **FIX (Phase B)** | `packages/overlay/src/services/permission-mode.ts`, `components/ComposerPermissionControl.tsx`, `components/ChatComposer.tsx`, `components/settings/PermissionsPanel.tsx` |
| **BV-01** | **P2** | Backend · ACP Protocol | `AcpPromptAgent.interrupt()` rejects with raw SDK error on abort 409/failure before checking settled `MessageAbortedError`, emitting empty `-32603` | **FIX (Phase A)** | `packages/opencorvus/src/acp/agent-prompt.ts`, `acp/prompt-response.ts` |
| **BV-02** | **P2** | Backend · VCS Stash | `Vcs.stashApply` runs `git stash apply` without `--index`, dropping staged-only version on `pop: true` | **FIX (Phase A)** | `packages/opencorvus/src/project/vcs.ts` |
| **BV-03** | **P2** | Backend · Channel Config | `model-reference-validation.ts` exempts `feishuVerificationError`, persisting invalid enabled Feishu config & poisoning reconciliation | **FIX (Phase A)** | `packages/opencorvus/src/config/model-reference-validation.ts` |
| **BV-04 / BX-05** | **P2** | Backend + Overlay · Protected Memory | `ProtectedProjectMemoryError` unmapped -> HTTP 500; `MemoryPanel` shows raw `API 500` + internal ID without refreshing stale list | **FIX (Phase A + B)** | `packages/opencorvus/src/server/error-handler.ts`, `packages/overlay/src/components/MemoryPanel.tsx` (note: OpenAPI 403 doc in `server/routes/panel.ts` deferred due to foreign edit) |
| **BW-03** | **P2** | Overlay · Spreadsheet Footer | Narrow dock (`280–340px`) clips enabled right sheet-navigation arrow due to rigid `min-width: 96px` on middle strip | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css` |
| **BW-04** | **P2** | Overlay · Spreadsheet Focus | Escape from portaled `All sheets` menu drops focus to `BODY` and passive guard blurs subsequent `Tab` | **FIX (Phase B)** | `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js` |
| **BW-05** | **P2** | Overlay · Candlestick Contrast | Volume histogram bars measure 1.12–1.28:1 (`--good-dim`/`--bad-dim`) and Dark last-value labels measure 2.74–2.77:1 | **FIX (Phase B)** | `packages/overlay/src/styles/cascade/{light,dark}.css`, `components/interactive-artifact/CandlestickArtifact.tsx` |
| **BW-06** | **P2** | Overlay · Right Dock Context Menu | Escape from dock tab context menu drops focus to `BODY` | **FIX (Phase B)** | `packages/overlay/src/components/right-dock/views.context.tsx` |
| **BX-02** | **P2** | Overlay · Permissions Feedback | Rejected permission mode PATCH (e.g. 403) gives zero visible UI feedback or retry | **FIX (Phase B)** | `packages/overlay/src/services/permission-mode.ts`, `components/ComposerPermissionControl.tsx`, `components/ChatComposer.tsx`, `components/settings/PermissionsPanel.tsx` |
| **BX-03** | **P2** | Overlay · Mailbox Errors & Focus | Mailbox action failures (`read`/`read-all`/`delete`/`open`) are silent; failed delete drops focus to `BODY` | **FIX (Phase B)** | `packages/overlay/src/components/mailbox-model.tsx`, `components/MailboxPanel.tsx` |
| **BX-04** | **P2** | Overlay · Chat Submit Error | Pre-acceptance server rejections (`400`/`403`/`404`/`429`) rendered as "Delivery not confirmed" (`receipt_unconfirmed`) | **FIX (Phase B)** | `packages/overlay/src/components/ChatComposer.submission.ts` |
| **BX-06** | **P2** | Overlay · Global Preferences I18n | `noteErrorMessage` exposes raw English server prose as primary Chinese validation error | **FIX (Phase B)** | `packages/overlay/src/components/settings/memory-context/global-preferences-controller.ts` |
| **BU-04** | **P3** | Backend · CLI Rollout Import | `session rollout` exports JSONL with no matching CLI import subcommand | **FIX (Phase A)** | `packages/opencorvus/src/cli/cmd/session-history.ts`, `cli/cmd/session.ts` |
| **BU-05** | **P3** | Backend · Capability Schema | `panel_create_task.directory` omits same-project / unbound execution directory constraint | **FIX (Phase A)** | `packages/opencorvus/src/panel/capability.ts` |
| **BV-07** | **P3** | Backend · CLI JSON Error Channel | `cli/run-error.ts` picks JSON error stdout by top-level command family before checking subcommand flag support | **FIX (Phase A)** | `packages/opencorvus/src/cli/run-error.ts` |
| **BW-07** | **P3** | Overlay · Inactive Spreadsheet | Hidden Right Dock `SpreadsheetArtifact` mounts Univer at `0×0`, logs 5 layout errors, and sets `data-ready="true"` | **FIX (Phase B)** | `packages/overlay/src/components/interactive-artifact/SpreadsheetArtifact.tsx` |
| **BW-08** | **P3** | Overlay · Browser Preview I18n | Local `self-origin` block card attaches hardcoded English detail `"Refusing to probe the OpenCorvus server origin."` | **FIX (Phase B)** | `packages/overlay/src/components/BrowserPreviewPanel.evidence.ts`, `BrowserPreviewPanel.stage.tsx` |
| **BW-09** | **P3** | Overlay · Light 3D Model Viewer | Light `#f1f1f3` backdrop renders default white geometry at ~1.04:1 contrast | **FIX (Phase B)** | `packages/overlay/src/styles/cascade/{light,dark}.css`, `styles/surfaces/messages.10-dashboard-timeline-network.css` |
| **BX-08** | **P3** | Overlay · MCP Edit Focus | Canceling/collapsing an MCP row edit focuses top-level `Add MCP` instead of that row's `Edit` button | **FIX (Phase B)** | `packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts` |
| **BX-09** | **P3** | Overlay · Scheduled Form Focus | Closing `New scheduled task` focuses Search instead of remounted `New` button | **FIX (Phase B)** | `packages/overlay/src/components/settings/scheduled-automations/{model.ts,reads.ts,form-actions.ts,automation-view-model.tsx}` |
| **BU-01** | P2 | Backend · Rollout Hydration | Full rollout import omits `TodoStore` projection | **DEFER (foreign-dirty)** | `session/rollout-hydration.ts` foreign-modified |
| **BU-02 / BV-05** | P2 | Backend · Standby Deletion | Cross-process `session delete` reports live idle standby as active prompt | **DEFER (foreign-dirty)** | `session/prompt/owner.ts` foreign-modified |
| **BU-03** | P2 | Backend · Git Lock Settlement | Idle chat deletion waits behind `ProjectGitLock` during `owner-settlement.ts` and trips 5s timeout | **DEFER (foreign-dirty)** | `session/prompt/owner-settlement.ts`, `session/loop.ts` foreign-modified |
| **BV-06** | P3 | Backend · MCP Reconnect | `POST /mcp/connect` drops failed diagnostic ID into generic 500 | **DEFER (foreign-dirty)** | `mcp/project-connections.ts` foreign-modified |
| **BV-08** | P3 | Backend · Untracked Discard | Untracked discard without `includeUntracked: true` returns `invalid_path` | **DEFER (OpenAPI/foreign-dirty)** | `server/routes/vcs.ts` foreign-modified (blocks OpenAPI enum sync) |
| **BV-09** | P3 | Backend · Worktree List/Remove | `/experimental/worktree` omits `occurrenceID`; closed admission maps to 400 | **DEFER (foreign-dirty)** | `server/routes/experimental.ts` foreign-modified |
| **BW-02** | P2 | Backend + Overlay · PTY Replay | Reattaching resized Windows PowerShell replays multi-geometry ConPTY redraws into scrollback | **DEFER (wire-protocol/OpenAPI)** | Requires `PtyOutputStreamEvent` geometry frames + OpenAPI sync (blocked by foreign-dirty `server/routes/*`) |
| **BX-07** | P3 | Overlay · Error Details UX | Error disclosure exposes raw JS stack frames instead of separate copy-diagnostics action | **DEFER (foreign-dirty i18n)** | Requires new i18n keys in foreign-dirty `en-US.json`/`zh-CN.json` |
| **BX-10** | P3 | Overlay · OpenAI Auth I18n | Chinese OpenAI auth chooser leaves `ChatGPT Pro/Plus (headless)` untranslated | **DEFER (foreign-dirty i18n)** | Requires new i18n key in foreign-dirty `en-US.json`/`zh-CN.json` |
| **BX-11** | P3 | Overlay · Evolution Guide I18n | Chinese Evolution guide references `模型与服务商` instead of `模型服务商` | **DEFER (foreign-dirty i18n)** | `packages/overlay/src/i18n/zh-CN.json:5893` foreign-modified |

---

## 4. Verification Plan

1. **Phase A (Backend / Protocol / CLI)**:
   - New strictly positive contract test suite: `packages/opencorvus/test/harness-round18-bu-bv-remediation.test.ts` covering `BV-01`, `BV-02`, `BV-03`, `BV-04`, `BU-04`, `BU-05`, `BV-07`.
   - Targeted existing regression suites (`acp`, `vcs`, `config`, `cli`, `memory`).
   - `packages/opencorvus` `typecheck`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`.
2. **Phase B (Overlay UI)**:
   - `packages/overlay` `typecheck`, `build` (`check:renderer-surface`), `check:i18n`, positive unit tests (`packages/overlay/test/`).
   - Live visible headed Chromium verification (`headless: false`, Node.js + `playwright-core`, port `18225`, streaming mock LLM `18230`, `%TEMP%\oc-r18-verify`, screenshots in `scratch/round18/verify-shots/`) exercising ALL 14 UI fixes with `pageErrors: []` and manual `read_file` visual inspection of EVERY post-fix screenshot.
   - Verify full teardown (`0 LISTENING` on `18221–18230`, `%TEMP%\oc-r18-verify` absent).
3. **Phase C (Spec Backfill, Dual Indexes, Commits & Push)**:
   - Backfill exact verification results, screenshot receipts, and SHAs below; update `specs/README.md` and `specs/records/2026-12/README.md`; run `--treeish HEAD` gates and push to `origin/main`.

---

## 5. Verification Ledger

### 5.1 Phase A — Backend / Protocol / CLI Verification (7/7 Fixes)
- **Strictly Positive Contract Suite**: `packages/opencorvus/test/harness-round18-bu-bv-remediation.test.ts` (**7/7 PASS**, 0 negative assertions) covering:
  - `BV-01`: `AcpPromptAgent.interrupt()` + `acpPromptResponse()`/`acpCompactionResponse()` settled `MessageAbortedError` recovery and structured error data (`abortStatus`, `cancellationError`).
  - `BV-02`: `Vcs.stashApply(..., { pop: true })` preserves both staged index bytes and working-tree bytes via `--index`.
  - `BV-03`: `validateConfigModelReferences` uses `process.env` and rejects enabled Feishu config missing verification token pre-persistence with HTTP 400 `ConfigCandidateValidationError` (same root-cause fix landed cleanly in `5bcc74591`, verified by positive contract test).
  - `BV-04`: `ProtectedProjectMemoryError` maps to HTTP `403` in `server/error-handler.ts`.
  - `BU-04`: `session import-rollout <sessionID> <file>` (`--dir`, `--json`) imports canonical JSONL rollout via `SessionEventLog.importJsonl`.
  - `BU-05`: `panelLeafActionSchemaForAgent("create_task", "mission")` exposes same-project / unbound execution directory constraint.
  - `BV-07`: `cli/run-error.ts` resolves per-subcommand `--format json` / `--json` error-channel contract accurately.
- **Targeted Regression Suites**: `bun test` across `harness-round18-bu-bv-remediation.test.ts` (7/7), `acp-prompt-response.test.ts` (14/14), `cli/dispatch.test.ts` (7/7), `cli/run-error.test.ts` (5/5), `project/vcs-granular.test.ts` (5/5) -> **38/38 PASS, 0 FAIL**.
- **Typecheck & Topology**:
  - `bun run --cwd packages/opencorvus typecheck` -> **PASS (0 errors)**.
  - `bun run check:module-topology` -> **PASS** (`2142 modules, 12542 static edges, 0 cycles`).
  - `bun run check:control-lease-owners` -> **PASS** (`21 owners, 23 acquire sites`).
  - `bun run check:package-topology` -> **PASS** (`10 workspace packages, 0 cycles`).

### 5.2 Phase B — Overlay UI Build, Static Checks & Live Visible Headed Chromium Verification (14/14 Fixes, 18/18 Screenshots Visually Inspected)
- **Build & Static Checks**:
  - `bun run --cwd packages/overlay typecheck` -> **PASS (0 errors)**.
  - `bun run --cwd packages/overlay build` -> **PASS** (`main-c9iJYlOH.js`, `renderer public surface check passed (1 assignment, 1 declared global)`).
  - `bun run --cwd packages/overlay check:i18n` -> **PASS** (`2 locales, 6052 top-level keys`; zero edits to `en-US.json`/`zh-CN.json`).
  - `bun test packages/overlay/test/artifact-candlestick.test.ts` -> **8/8 PASS**.
- **Live Visible Headed Chromium (`headless: false`, Node.js + `playwright-core`, port `18225`, streaming mock LLM `18230`, `pageErrors: []`)** — every post-fix screenshot under `scratch/round18/verify-shots/` manually inspected via `read_file`:
  1. `BW-01` (P1): `r18-01-bw01-space-switch-clean.png` — Artifact Space terminal -> document switch completed cleanly (`switchedToDocument: true`, `pageErrorsCount: 0`).
  2. `BW-03` (P2): `r18-02-bw03-bw07-sheet-300px.png` — 300px dock spreadsheet footer (`clientWidth: 191 === scrollWidth: 191`), both `<` `>` sheet navigation buttons visibly unclipped.
  3. `BW-04` (P2): `r18-03-bw04-sheet-escape-focus.png` — `All sheets -> Escape` restored focus inside spreadsheet (`{ tag: 'BUTTON', inSheet: true }`) and subsequent `Tab` landed on `Region 0` sheet tab (`notBody: true`) with visible focus ring.
  4. `BW-05` (P2): `r18-04-bw05-candles-light.png` & `r18-05-bw05-candles-dark.png` — Light volume bars `4.36:1` / `4.85:1`; Dark volume bars `3.31:1` / `3.32:1`; Dark last-value badges `4.83:1` / `5.01:1`.
  5. `BW-06` (P2): `r18-07-bw06-dock-ctx-escape.png` — Right Dock tab `Shift+F10 -> Escape` restored focus and visible focus ring to `button.right-dock-tab`.
  6. `BW-07` (P3): Hidden Right Dock `SpreadsheetArtifact` deferred Univer instantiation while `0×0` (`layoutErrors: 0`, `mountedInDom: true, w: 0, h: 0, ready: null`) and rendered cleanly when activated.
  7. `BW-08` (P3): `r18-08-bw08-browser-origin-zh.png` — Chinese self-origin block card renders localized message with zero English detail disclosure (`hasDetailsTrigger: false`, `hasRawEnglishDetail: false`).
  8. `BW-09` (P3): `r18-06-bw09-model3d-light.png` — Light 3D model viewer studio slate backdrop (`--model3d-backdrop`) renders default white geometry clearly.
  9. `BX-01` (P1): `r18-09-bx01-composer-reversal-settled.png` — Rapid `ask -> full_access -> ask` reversal during in-flight `full_access` PATCH settled cleanly to `ask` in both Composer (`{ midRacePending: 'full_access', finalComposerMode: 'ask', serverMode: 'ask' }`) and Settings → General (`{ serverMode: 'ask' }`).
  10. `BX-02` (P2): `r18-11-bx02-composer-perm-403.png` & `r18-10-bx02-settings-perm-403.png` — Rejected 403 permission mode PATCH renders localized error banner with Retry & Dismiss in both Composer and Settings → General while retaining `ask`.
  11. `BX-03` (P2): `r18-12-bx03-mailbox-error.png` & `r18-13-bx03-mailbox-delete-focus.png` — Mailbox 429 `read-all` renders visible `收件箱操作失败` banner with details/Retry/Dismiss; 403 failed single delete renders `收件箱删除失败` banner and restores focus to `BUTTON[data-ui="mailbox-delete"][data-id="mb_r18_item_1"]`.
  12. `BX-04` (P2): `r18-14-bx04-chat-400-failed.png` — Pre-acceptance HTTP 400 renders `发送失败 / 消息发送未成功。请查看详情后再尝试。` (`avoidsUnconfirmed: true`).
  13. `BX-05` (P2): `r18-16-bx05-protected-memory-403.png` — Protected project memory delete renders localized `删除失败 / 删除条目失败：项目 MEMORY.MD` without `API 500` or raw file ID, and removes stale row on refresh (`staleRowGone: true`).
  14. `BX-06` (P2): `r18-15-bx06-pref-400-zh.png` — Chinese Global Preferences validation rejection renders localized `无法保存偏好规则。` (`avoidsRawEnglish: true`).
  15. `BX-08` (P3): `r18-17-bx08-mcp-edit-cancel-focus.png` — Canceling MCP row edit restores focus to `BUTTON[data-ui="mcp-connection-edit"]` on `r18-focus`.
  16. `BX-09` (P3): `r18-18-bx09-scheduled-escape-focus.png` — Live verification initially caught foreground `load()` disabling `[data-ui="automation-create"]` before microtask focus; switching unsubmitted dismiss in `form-actions.ts` to background `load(undefined, { background: true })` and tagging `rememberListFocus("create")` restored focus with a crisp visible focus ring on `+ 新建定时任务` (`BUTTON[data-ui="automation-create"]`).
- **Teardown Receipt**: `Get-NetTCPConnection -LocalPort (18221..18230) -State Listen` count = `0`; `%TEMP%\oc-r18-verify` exists = `False`.

### 5.3 Deferred Items (10 Findings — Foreign-Dirty / Wire-Schema Boundary)
All 10 deferred items (`BU-01`, `BU-02`/`BV-05`, `BU-03`, `BV-06`, `BV-08`, `BV-09`, `BW-02`, `BX-07`, `BX-10`, `BX-11`) are explicitly tracked in Section 3 above and left untouched to preserve concurrent workspace edits without conflict or premature OpenAPI regeneration.

### 5.4 Delivery Commits
- **Phase A (Backend / Protocol / CLI)**: `7dc710c4b` (9 files; `BV-03` config validation landed cleanly in `5bcc74591` and verified by `harness-round18-bu-bv-remediation.test.ts`).
- **Phase B (Overlay UI)**: `e5d9553c8` (25 files; zero edits to `packages/overlay/src/i18n/{en-US,zh-CN}.json`).
- **Phase C (Spec & Dual Indexes)**: Committed immediately following Phase B with `specs/README.md` and `specs/records/2026-12/README.md` synchronized.
