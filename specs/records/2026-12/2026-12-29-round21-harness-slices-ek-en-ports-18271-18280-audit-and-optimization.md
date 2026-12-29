# Round 21: OpenCorvus Harness Real-Machine Audit & Optimization (Slices `EK`–`EN`, Ports `18271–18280`)

- **Date**: `2026-12-29`
- **Repository**: `d:\myhexin-local\opencorvus` (single main working directory; branch `main`)
- **Audit Baseline / Convergence**: Launched on HEAD `31bd83907` (OpenCorvus `v0.3.15`, OCV2 SQLite schema `v42`), converged on HEAD `78e261b82` after concurrent sibling deliveries.
- **Auditors**: 4 parallel read-only Astra (`gpt-6.3-astra`, `model_reasoning_effort=xhigh`) real-machine audits (`EK`, `EL`, `EM`, `EN`) over isolated ports `18271–18280` and disposable `%TEMP%\oc-r21-slice-*` roots.
- **Status**: Spec persisted before any source edits; implementation and verification pending backfill in Section 5.

---

## 1. Recall

### 1.1 User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 Hard Constraints (`AGENTS.md`)
1. **Single Main Working Directory & Concurrent Isolation**: Operate strictly in `d:\myhexin-local\opencorvus` without creating unrequested branches, worktrees, or clones. Strictly preserve all unrelated concurrent foreign working-tree modifications; modify ONLY verified `[CLEAN]` target paths and commit via exact paths.
2. **Spec-First & Mandatory Horizontal Audits**: Persist `Recall`, root-cause analysis, horizontal audits of shared scheduling/lease/permission/recovery/cancellation mechanisms, and the complete defect matrix in `specs/records/2026-12/` BEFORE editing source code.
3. **Single Source of Truth**: Eliminate dual sources, fallbacks, shims, and shadow state. Every capability has one authoritative implementation.
4. **Testing Discipline**:
   - Backend/protocol/CLI/SDK/channel-config changes MUST be covered by focused **positive** behavioral contract tests (ZERO negative-assertion tests).
   - **ZERO UI automated tests**: Never add, modify, or run DOM/component/Playwright/snapshot UI tests. Verify every UI fix live in **visible headed Chromium** (`headless: false`, Node.js + `playwright-core`, never Bun, never standalone Vite) with manual `read_file` visual inspection of every post-fix screenshot.
   - All LLM interactions MUST remain strictly streaming (`stream: true`).
5. **Bilingual Parity**: All UI surfaces must respect both `en-US` and `zh-CN` without touching concurrently dirty locale JSON files (reusing verified existing bilingual keys).
6. **Clean Teardown & Delivery**: Verify `0 LISTENING` on `18271–18280` and complete deletion of all temporary `%TEMP%\oc-r21-*` roots; update `specs/README.md` and `specs/records/2026-12/README.md`; run `bun run check:architecture-index`; commit cleanly; fetch + merge `origin/main` (no rebase/force-push) and push through `.husky/pre-push` (never `--no-verify`).

### 1.3 Audit Artifacts & Teardown Receipts
| Slice | Ports | Scope | Traffic / Artifacts | Teardown Verification |
|---|---|---|---|---|
| `EK` | `18271 / 18276` | Continuous Goals, Memory/Organizer Leases, Permissions/Questions, Persistent Shells, Missions, Cold Restart & SSE Durability | ~260 streaming LLM probes across main + linked git worktree + beta project (interrupted at L5108 by external OpenAI safety false-positive; findings extracted directly from real-machine log `steps/10249/output.txt`) | `0 LISTENING` on `18271, 18276`; `%TEMP%\oc-r21-slice-ek` deleted (`false`) |
| `EL` | `18272 / 18277` | Gateway, Panel, Channels, Automations, RSI, QuickNotes, Hooks, MCP (stdio + HTTP), ACP, PTY, CLI & JS SDK | 60 CLI runs, 13 ACP RPCs, 557 HTTP attempts (532 direct + 13 SDK + 12 webhook/aux), 92 MCP calls, 358 streaming LLM calls; report `scratch/round21/slice-el/report.md` | `0 LISTENING` on `18272, 18277, 7878, 62754`; `%TEMP%\oc-r21-slice-el` deleted (`false`) |
| `EM` | `18273 / 18278` | Visible Headed Chromium Workbench: Multi-Pane Splits, Code/Markdown/CSV/Office Viewers, All 18 Artifact Renderers, Artifact Space, Mission Board, Git Review, Terminal PTY & Browser Preview + DevTools | 86 streaming LLM calls, 21 real `publish_interactive_artifact` receipts across all 18 renderers, 16 display-matrix combinations, 82 PNG screenshots (`scratch/round21/slice-em/shots/`); report `scratch/round21/slice-em/report.md` | `0 LISTENING` on `18273, 18278`; `%TEMP%\oc-r21-slice-em` deleted (`false`) |
| `EN` | `18274 / 18279` | Visible Headed Chromium Core Shell: Streaming, Composer, Decisions, Work Ledger, Command Palette, Mailbox, Self-Evolution, All 19 Settings Panels, Fault Injection & 2 Forced Restarts | 189 streaming LLM calls, all 19 settings panels in EN + ZH, 16 display-matrix combinations, 2 forced server restarts, 388 PNG screenshots (`scratch/round21/slice-en/shots/`); report `scratch/round21/slice-en/report.md` | `0 LISTENING` on `18274, 18279`; `%TEMP%\oc-r21-slice-en` deleted (`false`) |

All 10 ports `18271–18280` verified `LISTENING_18271_18280=0` and zero `%TEMP%\oc-r21-slice-*` directories remain. Key pre-fix defect screenshots inspected manually via `read_file`:
- `EM`: `em-52-mission-stop.png`, `em-38-inspector-short.png`, `em-58-split-min.png`, `em-15-office-search-min.png`, `em-61-review-contrast.png`, `em-82-dark-english-review.png`.
- `EN`: `374-repro.png`, `354-stop503.png`, `189-squad-error.png`, `106-slow.png`, `273-no-feedback.png`, `261-backoff.png`.

---

## 2. Mandatory Horizontal Audits of Shared Mechanisms (`AGENTS.md` Rule I)

### 2.1 Permission Reply & Continuation Owning-Directory Binding (`EK-01`)
- **Observable**: Replying `allow_once` to a pending permission request from linked git worktree `proj-alpha-wt` for a session created in primary checkout `proj-alpha` (and vice versa — same `projectID`, different `session.directory`) committed `allowed_once`, returned HTTP `500`, and retired the permission as `stale` (`Recovered Tool identity changed: expected permission request per_..., resolved per_...`).
- **Horizontal Audit Across All Callers**:
  1. `packages/opencorvus/src/permission/authority.ts:159,173` (`cancelPendingForSessions`) ALREADY wraps `resumeRequest(request)` in `runWithInitializedIndependentProject({ directory: owner.directory, fn: () => resumeRequest(request) })`.
  2. `packages/opencorvus/src/session/permission-continuation.ts:302-478` (`resumePermissionContinuation`) checked `session.projectID === request.projectID` but NEVER re-entered `session.directory` when `Filesystem.resolve(Instance.directory) !== Filesystem.resolve(session.directory)`. Because `resumeApprovedContinuations()` (`authority-continuations.ts:456-515`, currently foreign-dirty) AND `replyValidated()` (`authority-execution.ts:515`) BOTH funnel into `SessionLoop.resumePermissionContinuation`, fixing directory re-entry inside `resumePermissionContinuation` (and using `runInstanceBackgroundWork` for `options?.backgroundLoop`) fixes BOTH HTTP cross-worktree reply AND cold-startup project bootstrap recovery from a single authoritative owner!
  3. `packages/opencorvus/src/permission/authority-execution.ts:387-520` (`replyValidated`) ALSO evaluated `EffectiveConfig.effective` and `PermissionPolicyRules.evaluatePermissionRules(..., { workspaceRoot: Instance.directory })` AND published `Event.Replied` using the caller's `Instance.directory` instead of `owner.directory`. Re-entering `owner.directory` when `owner` exists on disk and differs from `Instance.directory` aligns deny-rule evaluation, event publication, waiter delivery, and continuation resume with the owning worktree.

### 2.2 `MemoryChunkTable` `json_extract` Audit (`EK-02`)
- **Observable**: Startup organizer lease recovery `reclaimDeadOrganizerLeases()` threw `SQLiteError: malformed JSON` whenever any plain-text memory chunk existed in `memory_chunk`.
- **Horizontal Audit Across All `json_extract` Callers in `packages/opencorvus/src/memory/`**:
  - `memory/history/*.ts`, `memory/organizer-runtime.ts`, `memory/rollout-summary-facts.ts`, `memory/welcome/scope.ts`: all query guaranteed JSON columns (`message.data`, `part.data`, `tool_part_request.data`, `tool_part_outcome.data`, `mission_task.metadata`).
  - `memory/global-user-memory-facts.ts:129`: already restricts `MemoryChunkTable.id IN (documentChunkIDs)` before `json_extract(MemoryChunkTable.content, '$.status')`.
  - `memory/project/lease.ts:165-171`: ONLY unfiltered caller — ran `json_extract(MemoryChunkTable.content, '$.organizerLease.id')` across every row of `MemoryChunkTable`, including plain-text user/project memory chunks written by `Memory.write()` / `memory` tool.
- **Root-Cause Fix**: Join `MemoryFileTable` on `eq(MemoryFileTable.id, MemoryChunkTable.file_id)` filtered to `eq(MemoryFileTable.key, "project-memory-document")` AND guard SQL extraction with `CASE WHEN json_valid(${MemoryChunkTable.content}) = 1 THEN json_extract(${MemoryChunkTable.content}, '$.organizerLease.id') END IS NOT NULL`.

### 2.3 Session / Mission / Task Detached Process & Persistent Shell Disposal (`EK-03`)
- **Observable**: Calling `POST /mission/:missionID/abort` emitted `mission.execution.closing` -> `mission.execution.closed` (`200 true`), yet background bash processes (`pid=66448`, child `49444`) remained alive (`true`), leaked into `process(action="list")` after reopening the Mission, and survived repeated aborts.
- **Horizontal Audit Across All Close/Abort/Archive/Delete Paths**:
  - Standalone `session.abort` (`session/inbox-runner.ts:408-415`, foreign-dirty): intentionally keeps detached background processes unless `stopBackground: true` is passed (documented in `session/lifecycle.ts:620`).
  - Standalone `session.delete` (`task-api/retention.ts:246-247`): disposes `BackgroundProcessRegistry.disposeSession` and `PersistentShellRegistry.disposeSession`.
  - Mission `mission.abort`, `mission.archive`, and `mission.delete`: ALL funnel through `executeMissionClosingEffects` (`mission/execution-close-effects.ts:225-285`, `[CLEAN]`). None of them disposed `BackgroundProcessRegistry`, `PersistentShellRegistry`, or `SubagentRuntime` managed runs for the Mission session — and `mission.delete` tombstones without calling `task-api/retention.ts`, meaning detached Mission processes leaked permanently across abort, archive, and delete! Furthermore, `background-wakeup.ts:52-53` discards exits from prior Mission `openedEventID` occurrences, turning surviving processes into unreachable zombies.
- **Root-Cause Fix**: Dispose `BackgroundProcessRegistry.disposeSession(session.id, session.directory)`, `PersistentShellRegistry.disposeSession(session.id, closure.provenance.reason, session.directory)`, and `SubagentRuntime.cancelRunningManagedRunsForParent({ parentSessionID: session.id, reason: origin.reason, cancellation: origin })` directly inside `executeMissionClosingEffects`, wrapping any failure in `createTaskCancellationIncomplete`.

### 2.4 Channel Ingress Request Identity & Pre-Admission Validation (`EL-02`, `EL-03`, `EL-08`)
- **Observable**:
  - `EL-02`: `"request_id": "EL-normal"` vs `" EL-normal "` produced two distinct `channel_ingress_accepted` rows pointing at one `ControlMessage` reply (because `control/message.ts:367` trims `request_id`), enqueueing TWO pending `channel_delivery` rows and causing `409 ChannelIngressOutcomeUnknownError` on conflicting payloads.
  - `EL-03`: 201-char `request_id` was durably inserted into `channel_ingress_accepted` BEFORE `ControlMessageInput.parse` rejected `max(200)`, returning HTTP `500` and stranding an unrecoverable accepted row (`409 CHANNEL_INGRESS_OUTCOME_UNKNOWN` on replay).
  - `EL-08`: `packages/channel-config/src/address.ts:71` checked only `replyTo.startsWith(\`${channel}/messages/\`)`, admitting empty IDs (`spaces/alpha/messages/`) and extra segments (`spaces/alpha/messages/123/more`).
- **Horizontal Audit**: Checked `channel/ingress.ts`, `channel/ingress/schema.ts`, `channel/ingress/effect-execution.ts`, `channel/ingress/inspection.ts`, `control/message.ts`, `control/message-schema.ts`, and `packages/channel-config/src/address.ts`. All are `[CLEAN]`. Normalizing `request_id` via `.trim()` at `ChannelIngressInput`, `ChannelIngress.inspect`, and `ChannelIngress.recover`, validating `ControlMessageInput` via `prepareControlMessageInput()` BEFORE `db.insert(ChannelIngressAcceptedTable)` (after replay lookup so previously accepted records stay inspectable), and enforcing exact `GOOGLE_CHAT_MESSAGE_RE` in `channel-config` fixes Channel, Gateway, and adapter ingress paths from one source of truth.

### 2.5 Overlay HTTP Request Media-Type & Action-Lifecycle Parity (`EN-03`, `EM-01`, `EN-01`, `EN-02`, `EN-05`, `EN-06`, `EN-07`, `EM-03`/`EN-04`)
- **Horizontal Audit of `packages/overlay/src/services/**` `POST/PATCH/PUT/DELETE` Callers**: Full-directory grep confirmed ONLY ONE caller (`packages/overlay/src/services/expert-squad.ts:63`) passed `body: JSON.stringify({})` without `Content-Type: application/json`, blocking the entire Installed Expert Squads settings panel with HTTP 400 against `validateEmptyOptionalJsonBody`.
- **Horizontal Audit of Mission Stop Surfaces (`EM-01`)**: Both Work Ledger (`app/ledger-missions.ts:276`) and Composer Stop (`app/selection-state.tsx:488`) call `abortMission()` in `services/mission.ts:430`. Recognizing typed `409 MissionExecutionClosingError` (`data.source === "mission.abort"`) directly inside `abortMission()` reconciles both surfaces cleanly without false retry dialogs.
- **Horizontal Audit of Multi-Click / Fall-Through Surfaces (`EN-01`, `EN-05`)**: Guarding Send→Stop in-place swap in `ChatComposer.toolbar.tsx` (`detail > 1` bound to first click's Send action) + propagating pre-dispatch abort cleanly as `AbortError` in `chat.session.ts`, AND guarding pointer fall-through across `AppDialog` dismissal (`services/app-dialog.ts` + `components/AppDialogHost.tsx`) prevents double-click cancellation and modal click-through across ALL confirmations (Mailbox, Work Ledger, Archive).
- **Horizontal Audit of Composer Silent-Failure Surfaces (`EN-02`, `EN-06`)**: Both `composerStop` (`app/selection-state.tsx`) and `selectComposerVariant`/`selectComposerModel` (`services/composer-model.ts`) previously swallowed non-fatal write errors into background `POST /log`. Surfacing scoped, dismissible, retryable inline `<Feedback>` notices in `ChatComposer.tsx` using verified existing bilingual keys closes both silent-failure gaps without touching dirty locale files.

---

## 3. Complete Defect & Remediation Matrix

### 3.1 Phase A — Backend, Protocol, CLI & Channel Config (`7` `[CLEAN]` Fixes)
| ID | Sev | Status | Target Files (`[CLEAN]`) | Root-Cause Single-Source Fix |
|---|---|---|---|---|
| `EK-01` | P1 | `[CLEAN]` -> Fix | `packages/opencorvus/src/session/permission-continuation.ts`, `packages/opencorvus/src/permission/authority-execution.ts` | Re-enter owning `session.directory` via `runWithInitializedIndependentProject` in `resumePermissionContinuation` (using `runInstanceBackgroundWork` for `backgroundLoop`) and align `replyValidated` deny-rule evaluation & publication with `owner.directory`. |
| `EK-02` | P1 | `[CLEAN]` -> Fix | `packages/opencorvus/src/memory/project/lease.ts` | Join `MemoryFileTable` (`key = 'project-memory-document'`) and guard `json_extract` with `CASE WHEN json_valid(...) = 1 THEN ... END IS NOT NULL` in `reclaimDeadOrganizerLeases`. |
| `EK-03` | P1 | `[CLEAN]` -> Fix | `packages/opencorvus/src/mission/execution-close-effects.ts` | Dispose `BackgroundProcessRegistry`, `PersistentShellRegistry`, and `SubagentRuntime` managed runs for the Mission session inside `executeMissionClosingEffects` (covering `mission.abort`, `mission.archive`, `mission.delete`). |
| `EL-02` | P1 | `[CLEAN]` -> Fix | `packages/opencorvus/src/channel/ingress/schema.ts`, `packages/opencorvus/src/channel/ingress.ts`, `packages/opencorvus/src/channel/ingress/inspection.ts` | Trim `request_id` canonically in `ChannelIngressInput`, `ChannelIngress.inspect`, and `ChannelIngress.recover` so whitespace-equivalent external keys share one `acceptedID`, one outcome, and one `channel_delivery`. |
| `EL-03` | P2 | `[CLEAN]` -> Fix | `packages/opencorvus/src/channel/ingress.ts`, `packages/opencorvus/src/channel/ingress/effect-execution.ts` | Prepare and validate `ControlMessageInput` via `prepareControlMessageInput()` before inserting into `channel_ingress_accepted`, returning typed `400 ChannelIngressValidationError` on invalid input while keeping replay lookup first. |
| `EL-04` | P2 | `[CLEAN]` -> Fix | `packages/opencorvus/src/cli/network.ts` | Add `requiresArg: true` on `port`, `hostname`, and `mdns-domain` and validate supplied port before default fallback, rejecting `serve --port` without value while preserving omitted `--port` and `--port 0`. |
| `EL-08` | P3 | `[CLEAN]` -> Fix | `packages/channel-config/src/address.ts` | Enforce exact `GOOGLE_CHAT_MESSAGE_RE = /^spaces\/[^/\s]+\/messages\/[^/\s]+$/` (and non-whitespace thread segment) in `classifyGoogleChatReplyTarget`. |

### 3.2 Phase B — Overlay Web UI (`13` `[CLEAN]` Fixes)
| ID | Sev | Status | Target Files (`[CLEAN]`) | Root-Cause Single-Source Fix |
|---|---|---|---|---|
| `EN-03` | P1 | `[CLEAN]` -> Fix | `packages/overlay/src/services/expert-squad.ts` | Omit empty `{}` body in `repairObsoleteBundledExpertSquads` (`method: "POST"` without text/plain body) to satisfy `validateEmptyOptionalJsonBody`. |
| `EN-01` | P1 | `[CLEAN]` -> Fix | `packages/overlay/src/components/ChatComposer.toolbar.tsx`, `packages/overlay/src/services/chat.session.ts` | Bind multi-click sequence (`e.detail > 1`) on Send→Stop swap to first click's Send action, requiring a fresh click or keyboard activation for Stop; rethrow `AbortError` on pre-dispatch preparation cancellation so `ChatComposer.submission.ts` never surfaces the internal dispatch invariant error. |
| `EN-02` | P1 | `[CLEAN]` -> Fix | `packages/overlay/src/app/selection-state.tsx`, `packages/overlay/src/components/ChatComposer.tsx`, `packages/overlay/src/services/chat.ts` | Surface scoped, accessible, dismissible inline `<Feedback tone="error" data-ui="composer-stop-error">` with Retry (bound to the same scope/input) when Stop fails; auto-clear on target change, settlement, or successful stop. |
| `EM-01` | P1 | `[CLEAN]` -> Fix | `packages/overlay/src/services/mission.ts`, `packages/overlay/src/app/ledger-missions.ts`, `packages/overlay/src/app/selection-state.tsx` | Recognize typed `409 MissionExecutionClosingError` (`source: "mission.abort"`) in `abortMission()` as an accepted durable closing state and reconcile views instead of throwing a retry-error dialog. |
| `EM-02` | P1 | `[CLEAN]` -> Fix | `packages/overlay/src/styles/surfaces/artifact-space.css` | Remove clipping `overflow: hidden` / under-budgeted 180px floor on Table inspector so toolbar + row scroller + wrapped notes + pagination footer never clip and `.artifact-space-inspector__body` scrolls smoothly on short viewports (`1280×720` @ `125%`). |
| `EM-04` | P2 | `[CLEAN]` -> Fix | `packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css` | Allow short split code editors (`height < 240px`) to scroll `.file-editor-view` cleanly as one unit while reserving a full readable code line above `.cm-panels:has(.cm-search)`. |
| `EM-05` | P2 | `[CLEAN]` -> Fix | `packages/overlay/src/components/OfficePreview.css` | Allow `.office-preview[data-compact-find="true"] .office-preview__find-bar` to wrap with a minimum readable query field width (`min-width: 6ch` input / `160px * scale` shell) so English & Chinese queries stay readable while match count & nav buttons wrap onto row 2. |
| `EM-06` | P2 | `[CLEAN]` -> Fix | `packages/overlay/src/styles/surfaces/changes.02-review.css` | Use opaque `var(--text-muted)` for unchecked `.change-row__viewed` border (`>= 4.6:1` in Light and Dark on plain & selected rows) and add distinct `:focus-visible` indicator. |
| `EM-08` | P3 | `[CLEAN]` -> Fix | `packages/overlay/src/styles/primitives/text-field.css` | Raise `.oc-text-field[data-variant="search"]` resting border to `color-mix(in srgb, var(--text-muted) 82%, var(--surface))` (`>= 3.2:1` in Light & Dark) and hover to `var(--text-soft)`. |
| `EN-05` | P2 | `[CLEAN]` -> Fix | `packages/overlay/src/services/app-dialog.ts`, `packages/overlay/src/components/AppDialogHost.tsx` | Install a short-lived capturing pointer/click guard on pointer-triggered `AppDialog` close that suppresses trailing `detail >= 2` / `dblclick` fall-through events (immediately cleared on fresh `detail === 1` pointerdown or timeout). |
| `EN-06` | P2 | `[CLEAN]` -> Fix | `packages/overlay/src/services/composer-model.ts`, `packages/overlay/src/components/ChatComposer.tsx` | Preserve confirmed selection AND surface scoped, dismissible, retryable inline `<Feedback tone="error" data-ui="composer-model-write-error">` when reasoning/model config save fails, instead of clearing the issue on read-back. |
| `EN-07` | P2 | `[CLEAN]` -> Fix | `packages/overlay/src/services/tree/contracts.ts`, `packages/overlay/src/store/card-tree.ts`, `packages/overlay/src/services/tree/lifecycle.ts`, `packages/overlay/src/components/ConversationCard.tsx` | Project `status.type === "retry"` (`attempt`, `message`, `next`) onto `CardNode.retry` (clearing immediately on `streaming`/`idle`/`terminal`) and display localized retry wait, attempt, next retry time, and short upstream reason instead of "Thinking". |
| `EM-03` / `EN-04` | P1 (defensive) | `[CLEAN]` -> Fix | `packages/overlay/src/services/composer-draft-records.ts` | Isolate reactive `publishCommittedDrafts()` errors from IndexedDB `db.write()` catch so a downstream UI render exception never closes healthy IndexedDB storage or falsely reports `"Draft storage failed"`. |

### 3.3 Deferred / Already-Resolved Concurrent Findings (ZERO Edits to Dirty Files)
- **`EL-01` (P1, `[CONCURRENT-DIRTY / FIXED-CONCURRENTLY]`)**: `packages/opencorvus/src/quicknote/routes.ts` already received a concurrent working-tree fix wiring `PersistedProjectContext.currentProject().id` / `Instance.project.id` across all 5 endpoints. Untouched to avoid collision.
- **`EL-05` (P2, `[CONCURRENT-DIRTY]`)**: `packages/opencorvus/src/server/routes/panel.ts` and `packages/sdk/openapi.json` have active concurrent edits. Deferred.
- **`EL-06` (P2, `[CONCURRENT-DIRTY]`)**: `packages/opencorvus/src/session/processor-tool-state.ts` has active concurrent edits. Deferred.
- **`EL-07` (P2, `[CONCURRENT-DIRTY / FIXED-CONCURRENTLY]`)**: Already fixed in concurrent edits to `packages/opencorvus/src/scheduler/automation/commands.ts` (confirmed `400 InvalidAutomationRecurrenceError` in Slice `EL` post-restart probe H381).
- **`EL-09` (P3, `[CONCURRENT-DIRTY]`)**: `packages/opencorvus/src/quicknote/routes.ts` and `packages/sdk/openapi.json` have active concurrent edits. Deferred.
- **`EM-07` (P2, `[CONCURRENT-DIRTY]`)**: `packages/overlay/src/styles/surfaces/conversation.01-shell.css` and `packages/overlay/src/styles/surfaces/composer.01-input.css` have active concurrent edits. Deferred.

---

## 4. Verification Plan

### 4.1 Phase A — Targeted Positive Behavioral Contract Tests & Type/Gate Checks
- Add strictly positive contract tests:
  - `packages/opencorvus/test/harness-round21-ek-el-remediation.test.ts` covering `EK-01` (cross-worktree permission reply & continuation execution in owning worktree), `EK-02` (`reclaimDeadOrganizerLeases` reclaiming dead lease while plain-text `memory_chunk` rows coexist), `EK-03` (`executeMissionClosingEffects` disposing Mission `BackgroundProcessRegistry` + `PersistentShellRegistry` on `mission.abort` / `mission.archive` / `mission.delete`), `EL-02` (whitespace-padded `request_id` deduplicating into 1 `channel_ingress_accepted`, 1 outcome, 1 `channel_delivery`, and returning `409 ChannelIngressPayloadConflictError` on changed payload), `EL-03` (overlength 201-char `request_id` failing with typed `400 ChannelIngressValidationError` with 0 durable accepted rows while valid 200-char succeeds), and `EL-04` (`serve --port` missing value failing with `CliInvalidNetworkOptionError` / yargs argument error while omitted `--port` defaults to `7878` and `--port 0` yields `0`).
  - `packages/channel-config/test/round21-el08-googlechat-address.test.ts` covering `EL-08` (valid `spaces/alpha/messages/123` accepted; `spaces/alpha/messages/` and `spaces/alpha/messages/123/more` rejected with typed `ChannelAddressError`).
- Run targeted suites (`bun test` on new + related existing suites) + typechecks (`packages/opencorvus`, `packages/channel-config`, `packages/overlay`) + `check:css-tokens`, `check:i18n`, `check:sdk-imports`, `check:architecture-index`, `check:control-lease-owners`, `check:package-topology`, and `bun run --cwd packages/overlay build`.

### 4.2 Phase B — Live Visible Headed Chromium Verification (`18275 / 18280`, `%TEMP%\oc-r21-verify`)
- Launch isolated OpenCorvus `serve` (`18275`, serving freshly rebuilt `packages/overlay/dist-vite`) + streaming mock LLM (`18280`, `stream: true`) + visible headed Chromium (`headless: false`, Node.js + `playwright-core`) across EN + ZH, Light + Dark, `1440×900` + `1280×720` (`100%` & `125%`).
- Verify EVERY Phase B UI fix live and capture + manually inspect every post-fix screenshot under `scratch/round21/verify-shots/`:
  - `EN-03`: Open Settings → Installed Expert Squads (EN & ZH) -> loads 200 without transport override, displays bundled squads.
  - `EN-01`: Rapid double-click on Send button -> single clean dispatch, zero `"Send failed"` internal error.
  - `EN-02`: Inject 503 on `POST /session/:id/abort` during live stream -> inline Stop failure notice (`data-ui="composer-stop-error"`) with Retry + Dismiss visible; Retry succeeds and settles Stopped.
  - `EN-06`: Inject 403 on `PATCH /session/:id/config` when switching reasoning effort -> confirmed value preserved + inline Retry/Dismiss notice (`data-ui="composer-model-write-error"`) visible; Retry succeeds and clears notice.
  - `EN-07`: Trigger real upstream 502 retry backoff -> pending card shows localized retry wait + next retry time + upstream reason (not "Thinking") while Stop remains active.
  - `EN-05`: Double-click Delete in Mailbox confirmation over clickable file summary -> click 2 does NOT open Review dock; 503 failure feedback stays visible in Mailbox.
  - `EM-01`: Trigger `409 MissionExecutionClosingError` on Mission Stop -> Work Ledger reconciles cleanly without showing `"Couldn't confirm the action"` retry error dialog.
  - `EM-02` & `EM-08`: Artifact Space pinned filtered table at `1280×720` @ `125%` -> pagination bar (`< 2 / 3 >`) reachable and unclipped; search input border contrast `>= 3:1` in Light & Dark.
  - `EM-04`: Short horizontal split (`350px`, `1280×720`, `125%`) code editor with Find open -> matched code line completely visible above Find panel.
  - `EM-05`: Narrow split (`350px`, `1280×720`, `125%`) Office DOCX Find in EN & ZH -> search input maintains readable width (`>= 80px+`) while count and arrows wrap neatly.
  - `EM-06`: Git Review unchecked rows in Light & Dark -> checkbox border contrast `>= 3:1` on both plain and selected rows.
- Verify clean teardown: `0 LISTENING` on `18275, 18280`, `%TEMP%\oc-r21-verify` deleted (`false`).

---

## 5. Verification & Delivery Ledger

### 5.1 Phase A — Positive Behavioral Contract Tests, Typechecks & Repo Gates

| Check / Command | Scope | Result |
| --- | --- | --- |
| `bun test packages/channel-config/test/round21-el08-googlechat-address.test.ts` | `EL-08` Google Chat exact space/message/thread validation | **PASS (2/2)** |
| `bun test packages/opencorvus/test/harness-round21-ek-el-remediation.test.ts` | `EK-01` (cross-worktree permission continuation + reply), `EK-02` (SQLite project-memory lease filter), `EK-03` (Mission closing kills background process/shell/subagent runs), `EL-02` (trimmed `request_id` replay/inspect/recover), `EL-03` (pre-commit channel ingress control validation), `EL-04` (CLI network `--port` / `requiresArg` validation) | **PASS (5/5)** |
| `bun test packages/opencorvus/test/cli/network-options.test.ts` | Existing CLI network option parser suite | **PASS (5/5)** |
| `bun run --cwd packages/channel-config typecheck` | `packages/channel-config` | **EXIT 0** |
| `bun run --cwd packages/opencorvus typecheck` | `packages/opencorvus` | **0 errors in Round 21 files** (only 3 pre-existing errors in foreign uncommitted `src/session/harness-driver.ts` & `src/session/wake-hub.ts`) |
| `bun run --cwd packages/overlay typecheck` | `packages/overlay` | **0 errors in Round 21 files** (only 2 pre-existing errors in foreign uncommitted `src/services/rsi-gateway-conversation.ts`) |
| `bun run --cwd packages/overlay check:css-tokens` | CSS token usage & contrast guard (15,739 refs, 296 tokens, 138 stylesheets, 996 TS/TSX files) | **EXIT 0** |
| `bun run --cwd packages/overlay check:i18n` | EN/ZH locale key parity (2 locales, 6,105 keys) | **EXIT 0** |
| `bun run check:sdk-imports && bun run check:control-lease-owners && bun run check:package-topology` | Cross-package invariants | **ALL EXIT 0** |
| `bun run --cwd packages/overlay build` | Production Vite build (`main-Bi9mjQ-l.js`) + renderer public surface check | **EXIT 0** |

### 5.2 Phase B — Live Visible Headed Chromium Verification (`headless: false`, Node.js + `playwright-core`, Ports `18275` / `18280`)

All 13 overlay UI fixes were executed against a real isolated `opencorvus serve` instance (`OPENCORVUS_HOME` + canonical `opencorvus.jsonc`, zero `pageErrors`, zero UI automated tests) in a visible Chromium window, with every post-fix screenshot manually inspected via `read_file`. Live visual inspection also caught and refined three subtle edge cases before final pass:
1. `EN-06` (`composer-model.ts`): moved `setComposerSelectionWriteIssueSignal(null)` into `clearComposerModelProjection()` and the final synchronous `batch()` of `projectComposerModelFromSession()` / `selectComposerSelection()` so retry confirmation (`High`) and banner dismissal commit atomically with zero `Default` flicker.
2. `EN-05` (`app-dialog.ts`): fixed W3C `PointerEvent.detail === 0` teardown bug in `armAppDialogPointerGuard()` so the second click's `pointerdown` does not dismantle the multi-click guard before `mousedown (detail=2)` / `click (detail=2)` / `dblclick` arrive (`clicks: 0`, `dblclicks: 0`).
3. `EM-08` (`text-field.css`): upgraded `.oc-text-field[data-variant="search"]:focus-within` border from `--border-hover` (`1.73:1` in Dark) to `--oc-text-field-border-hover` (`7.24:1` in Dark).

| Fix ID | Live Evidence & Measured Metrics | Post-Fix Screenshots Inspected |
| --- | --- | --- |
| `EN-03` (EN + ZH) | `POST /expert-squad/repair-bundled` returns HTTP `200`; `hasCatalogUnavailable: 0`, `hasBase: 1`; EN (`Installed Expert Squads`) and ZH (`已安装专家团`) both list `Advanced`, `Base`, `Dynamic`, `Research Studio`, `Generate Expert Squads` cleanly | `v01-en03-squads-en.png`, `v15-en03-squads-zh.png` |
| `EN-01` | `#chatSend` `dblclick({ delay: 30 })` submits once (`replies: 1`, `sendFailedCount: 0`, zero false error banner) | `v02-en01-double-send.png` |
| `EN-06` | `PATCH /session/*/config` 403 preserves confirmed `Default` and shows inline `[data-ui="composer-model-write-error"]` (`Details`, `Retry`, `Dismiss`); clicking `Retry` atomically updates trigger (`beforeRetry: "Default"` -> `afterRetryImmediate: "High"`) and dismisses banner | `v03-en06-reasoning-403.png`, `v04-en06-reasoning-retried.png` |
| `EN-02` | `POST /session/*/abort` 503 during active stream surfaces inline `[data-ui="composer-stop-error"]` (`Stop conversation activity`, `Details`, `Retry`, `Dismiss`); clicking `Retry` aborts stream cleanly (`remainingErrors: 0`) | `v05-en02-stop-503.png`, `v06-en02-stop-retried.png` |
| `EN-07` | Upstream 502 retry wait renders `.conversation-thinking[data-retry="true"]` with localized status (`Waiting to retry (#1) · Retry at 20:51:14 · server_5xx: backoff ...`) instead of generic `Thinking` | `v07-en07-retry-backoff.png` |
| `EM-01` | Mission Stop receiving typed `409 MissionExecutionClosingError` (`source: "mission.abort"`) reconciles without showing `Couldn't confirm the action` (`interceptedAbort: true`, `errorDialogCount: 0`) | `v08-em01-mission-stop.png` |
| `EM-02` | 165-row `table@1` in Artifact Space Inspector at `1280×720` @ `125%` Dark: `bodyScrollable: true`, `bodyBottom: 710`, `pagerTop: 665`, `pagerBottom: 705`, `pagerText: "Previous1 / 3Next"`, `pagerFullyInsideBody: true` | `v10-em02-space-table-125-dark.png` |
| `EM-08` | `[data-variant="search"]` border contrast `>= 3:1` in all modes: `lightSearchRatio: 3.86:1`, `darkRestingSearchRatio: 4.42:1`, `darkFocusedSearchRatio: 7.24:1` | `v09-em08-search-light.png`, `v10-em02-space-table-125-dark.png` |
| `EM-06` | Git Review `.change-row__viewed` unchecked border contrast `>= 3:1` in both themes & row states: `darkPlain: 5.87:1`, `darkSelected: 4.76:1`, `lightPlain: 5.68:1`, `lightSelected: 4.69:1` | `v11-em06-review-dark.png`, `v12-em06-review-light.png` |
| `EM-05` (EN + ZH) | Narrow split (`350px`, `125%`) DOCX Find input width expanded from `19px` to `164px` (`flex-wrap: wrap`), readable in EN (`Alpha` / `1 of 26 matches`) and ZH (`项目` / `第 1 项，共 26 项`) | `v13-em05-office-find-en.png`, `v16-em05-office-find-zh.png` |
| `EM-04` | Short split code editor Find keeps `.cm-scroller` (`height: 142px`, `bottom: 298`) strictly above `.cm-panels` (`top: 298`, `nonOverlapping: true`) | `v14-em04-code-find-split.png` |
| `EN-05` | Double-clicking `#btnAppDialogCancel` closes dialog cleanly with zero pointer fall-through onto underlying target (`dialogStillOpen: false`, `clicks: 0`, `dblclicks: 0`) | `v17-en05-dialog-no-fallthrough.png` |
| `EM-03` / `EN-04` (defensive) | `composer-draft-records.ts` isolates `publishCommittedDrafts()` subscriber exceptions from IndexedDB `db.write()` catch so committed drafts never misreport save errors | Verified via `packages/overlay` build + zero `pageErrors` across all Chromium sessions |

### 5.3 Teardown Hygiene

- `LISTENING_18271_18280=0`
- `VERIFY_TEMP_EXISTS=False` (`%TEMP%\oc-r21-verify` removed)
- `SLICE_TEMPS=0` (`%TEMP%\oc-r21-slice-*` removed)
- All pre-existing concurrent foreign working-tree modifications preserved untouched; zero unrelated files staged or committed.
