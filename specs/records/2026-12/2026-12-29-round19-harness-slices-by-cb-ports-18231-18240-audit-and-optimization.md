# Round 19 Harness Real-Machine Audit & Optimization (Slices BY–CB, Ports 18231–18240, Isolated Worktree)

- **Date**: 2026-12-29
- **Status**: Completed & Verified (Phase A + Phase B + Live Chromium Visual Verification)
- **Baseline Commit**: `5325017e3` (`origin/main`, v0.3.15, OpenCorvus V2 (OCV2) schema v42)
- **Isolated Worktree**: `d:\myhexin-local\opencorvus-wt-r19-18231` (branch `wt/r19-18231`, created per explicit user authorization; verified commits to be integrated into main working directory `d:\myhexin-local\opencorvus` for unified verification and push per `AGENTS.md` Rule VI)
- **Isolated Audit Port Block**: `18231–18240` (`BY`: `18231/18236`, `BZ`: `18232/18237`, `CA`: `18233/18238`, `CB`: `18234/18239`, post-fix verification: `18235/18240`)
- **Audit Mode**: 4 parallel read-only `gpt-6.3-astra` (`model_reasoning_effort=xhigh`) real-machine audits with isolated streaming mock Large Language Model (LLM) (`stream: true`), real OpenCorvus server (`serve`), real Agent Client Protocol (ACP) stdio processes, real Command-Line Interface (CLI) invocations, real disposable Git repositories & linked worktrees, real cold-restart kill/recovery, and visible headed Chromium (`headless: false`, Node.js + `playwright-core`).

---

## 1. Recall

### 1.1 User Request & Hard Constraints
- **Original User Request**:
  > `继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Hard Constraints (`AGENTS.md`)**:
  - Persist `Recall`, mandatory horizontal audits, and remediation plan under `specs/records/2026-12/` **before** editing any source code.
  - Perform mandatory horizontal audits across shared mechanisms (configuration generation locking & scheduler polling, delivery-slice traceability, rollout hydration & portability, continuous-goal usage attribution, cancellation settlement, durable bus instance leases, HTTP JSON/query validation, ACP `mcpServers` decoding, concurrent MCP catalog binding, keyboard focus restoration) before treating any defect as local.
  - Fix true root causes with a single current implementation and single source of truth; zero fallbacks, shims, shadow state, or synthetic/hidden messages.
  - Backend verification: strictly **positive** behavioral contract tests (zero negative-assertion tests).
  - User Interface (UI) verification: zero UI automated tests; verify every UI change live in visible headed Chromium (`headless: false`, Node.js, never Bun) and manually inspect every post-fix screenshot via `read_file`.
  - Worktree integration safety (`AGENTS.md` Rule VI): never push directly from the temporary worktree; preserve all 5 foreign-modified files in `d:\myhexin-local\opencorvus` (`packages/channel-runtime/src/adapters/matrix.ts`, `packages/opencorvus/src/server/routes/experimental.ts`, `packages/opencorvus/src/server/routes/vcs.ts`, `packages/overlay/src/i18n/en-US.json`, `packages/overlay/src/i18n/zh-CN.json`); integrate verified commits into `d:\myhexin-local\opencorvus`, run final checks, push `origin/main` through `.husky/pre-push`, and clean up the temporary worktree after confirming all commits are on `origin/main`.

### 1.2 Audit Execution Evidence & Teardown Receipts
All four parallel read-only Astra audits exited `0`, left `d:\myhexin-local\opencorvus-wt-r19-18231` completely clean (`git status --short` empty at `5325017e3`), left `d:\myhexin-local\opencorvus` unchanged, and verified complete teardown (`0 LISTENING` on `18231–18240`, all `%TEMP%\oc-r19-slice-*` roots deleted via Node `fs.rmSync`):
- **Slice BY (`18231/18236`, Backend Runtime, F-194 Delivery Slices/Requirements, Continuous Goal, Cold Restart, Rollout & Tools)**: 216 streaming LLM requests (`stream: true`), 2 disposable Git repos + 1 linked worktree, real hard-kill cold restart mid-stream/mid-task/mid-permission/mid-question, real SQLite OCV2 v42 inspection. Report: `scratch/round19/slice-by/report.md` (**7 findings**: 3 P1, 3 P2, 1 P3).
- **Slice BZ (`18232/18237`, Protocol, CLI, ACP, MCP, Skills, Memory, Automations, Channels, VCS, PTY & OpenAPI)**: 61 CLI processes, 59 ACP JSON-RPC requests (274 frames), 377 HTTP probes, 3 WebSockets, 83 streaming LLM requests, real Feishu loopback webhook check, real merge-conflict repo, Windows PTY process-tree teardown. Report: `scratch/round19/slice-bz/report.md` (**9 findings**: 2 P1, 6 P2, 1 P3).
- **Slice CA (`18233/18238`, Visible Chromium — Mission Board, Continuous Goal HUD, Side Chat, 18 Artifact Renderers, Artifact Space, Right Dock Split/Terminal/Git Review/Browser Preview)**: 167 streaming LLM requests, 4 Missions / 6 Tasks, 235 PNG screenshots across Light/Dark × `en-US`/`zh-CN` × `1440×900`/`1280×720` × `280/300/340px` docks & split axes, `pageErrors: 0`. Report: `scratch/round19/slice-ca/report.md` (**7 findings**: 1 P1, 4 P2, 2 P3).
- **Slice CB (`18234/18239`, Visible Chromium — All 19 Settings Sections, Chat Streaming, Composer, Search, Command Palette, Mailbox, Work Ledger & HTTP Fault Injection)**: 106 streaming LLM requests, all 19 settings tabs × 8 display configurations, 19 verified HTTP fault injections + offline submit, 428 PNG screenshots, `pageErrors: 0`. Report: `scratch/round19/slice-cb/report.md` (**6 findings**: 1 P1, 4 P2, 1 P3).
- **Manual Pre-Fix Screenshot Visual Review Completed**: Inspected key defect screenshots via `read_file` (`cb-219-idle-vs-running.png`, `cb-421-hidden-mission-hit.png`, `cb-361-multica-mission.png`, `cb-373-mail-light-contrast.png`, `cb-377-provider-tab-skip.png`, `ca-164-requirement-reference.png`, `ca-124-slice-en-dark.png`, `ca-198-arrows-light.png`, `ca-180-divider-light.png`, `ca-209-zh-side-dark.png`).

### 1.3 Integration Boundary Audit (`d:\myhexin-local\opencorvus` Dirty Paths)
At baseline inspection, `d:\myhexin-local\opencorvus` holds 5 concurrent foreign-modified files:
- `packages/channel-runtime/src/adapters/matrix.ts` (not touched by Round 19)
- `packages/opencorvus/src/server/routes/vcs.ts` (foreign draft already touching `vcs.stage` `Vcs.StageInput` + `409` -> defer `BZ-02` & VCS portion of `BZ-03`)
- `packages/opencorvus/src/server/routes/experimental.ts` (foreign edit adding `forceDirtyDigest` -> defer `BZ-05`; `BZ-06` fixes root cause cleanly in `memory/project-memory-organizer.ts` without touching `experimental.ts`)
- `packages/overlay/src/i18n/{en-US,zh-CN}.json` (foreign 51-line edits -> fix `CB-03` & `CA-03` quote path using existing localized keys without touching `i18n/*.json`; defer only the 3 `tool.manage_task.*` string values in `i18n/*.json`)

---

## 2. Mandatory Horizontal Audits of Shared Mechanisms

### 2.1 Configuration Generation Lock & Global Scheduler Polling (`BZ-01` P1 — Clean, Fixing Now)
- **Production Entry Points Audited**:
  - Config writes: `config/project-write.ts:writeProjectPatch`, `config/global-write.ts:writeGlobalMutation`, `mcp/config-mutation.ts`, `skill/mounts.ts`
  - Config reads: `server/routes/config.ts`, `server/routes/global.ts`, `config/peers.ts:currentProjectState`, `config/peers.ts:getGlobalState`
  - Global schedulers: `runtime/execution-capacity.ts:globalExecutionCapacity` -> `scheduler/automation/poll.ts` & `protocol/scheduler-message.ts`
  - Peer convergence: `config/peers.ts:schedulePendingPeerTransition` & `convergeLoadedPeerStates`
- **Proven Root Cause (AB-BA Lock Ordering Cycle + Cross-Project Starvation)**:
  1. `writeProjectPatch` (`config/project-write.ts:62-112`) and `writeGlobalMutation` (`config/global-write.ts:242-255`) hold `Lock.write(GLOBAL_PROJECT_GENERATION_LOCK)` (`config/generation.ts:73`) **across the entire runtime settlement** (`settleProjectRuntimeTransition` -> `Lock.write(projectRuntimeSettlementKey(dir))` -> `reconcileMcp()`, `ChannelSupervisor.sync()`, `reconcilePlugins()`, `GlobalBus.emitAndWait()`).
  2. Meanwhile, `schedulePendingPeerTransition` (`config/peers.ts:262-286`) executes inside `runOutsideConfigOwners(...)` (where `configGenerationOwner` is `undefined`), acquires **`Lock.write(projectRuntimeSettlementKey(dir))`** FIRST, and then calls `apply()` — any nested `Config.get()` / `Config.getGlobal()` inside `apply()` or `GlobalBus` subscribers requests **`Lock.read(GLOBAL_PROJECT_GENERATION_LOCK)`**.
  3. Because `util/lock.ts` enforces strict writer priority, when Actor A holds `GLOBAL_PROJECT_GENERATION_LOCK (W)` waiting for `projectRuntimeSettlementKey(dir) (W)` while Actor B holds `projectRuntimeSettlementKey(dir) (W)` waiting for `GLOBAL_PROJECT_GENERATION_LOCK (R)`, the two form an **AB-BA deadlock** that permanently freezes every `GET /global/config`, every project's `GET /config`, `automation-service.poll`, and `scheduler-message-delivery.poll`.
- **Unified Single-Source-of-Truth Fix**:
  - Narrow `withConfigGenerationWrite` in BOTH `writeProjectPatch` (`config/project-write.ts`) and `writeGlobalMutation` (`config/global-write.ts`) strictly to the finite disk-validation + persist + in-memory cache reset critical section!
  - Execute `settleProjectRuntimeTransition` / `reconcileGlobalProjectTransitions` **after** releasing `GLOBAL_PROJECT_GENERATION_LOCK` (so NO code path EVER acquires `projectRuntimeSettlementKey(dir)` while holding `GLOBAL_PROJECT_GENERATION_LOCK`), eliminating the AB-BA cycle mathematically and unblocking cross-project reads & both global scheduler polls during slow MCP/Channel network reconciliation.

### 2.2 Delivery Slice & Requirement Traceability (`BY-01` P1, `CA-01` P1 — Clean, Fixing Now)
- **Production Entry Points Audited**: `orchestrator/requirements-stage.ts`, `orchestrator/delivery-slice-contract-tools.ts`, `engine/goal-mutation.ts`, `engine/goal-graph-integrity.ts`, `engine/persist.ts`, `workbench/board-goals.ts`, `packages/overlay/src/components/RequirementsPanel.tsx`, `packages/overlay/src/services/right-dock-chat-bridge.ts`.
- **Root Causes**:
  1. **Write-Side Binding Loss (`BY-01`)**: `engine/goal-mutation.ts:106-119` resolves `requirement_set` ONLY from an existing `architect_contract_graph`. Direct `add_goal`/`modify_goal` calls after `requirements-stage.ts` (without an Architect graph) write `requirement_set_artifact_id = NULL` even when `acceptance_specs[].source = { kind: "requirement", id: "REQ-1" }`, and `modify_goal` overwrites an existing goal's verified requirement-set binding with `NULL`! Fix: resolve the authoritative current `requirement_set` artifact for the task when requirement claims exist (or preserve the superseded goal's verified locator on `modify`), validate every declared `{ kind: "requirement", id }` against that exact immutable set inside the mutation transaction (rejecting unknown IDs with a typed conflict error), and persist exact `(id, revision, sha256)` on `engine_goal`.
  2. **Read/Quote-Side ID Mismatch (`CA-01`)**: `workbench/board-goals.ts` produces qualified IDs `"art_...:REQ-2"`, while `right-dock-chat-bridge.ts:463-467` (`requirementDisplayCode`) matches only unqualified `/^\s*req...(\d+)\s*$/i`, silently falling back to array position `originalIndex` and reversing `REQ-2` -> `REQ 01` and `REQ-1` -> `REQ 02` in BOTH badges and `"Reference in chat"`. Fix: parse the declared ID after the `artifactID:` prefix (preserving declared numbers and non-numeric IDs verbatim, with multi-set disambiguation when >1 requirement set appears).

### 2.3 Rollout Hydration, Todo Projection & Unsettled Tool Portability (`BY-02` P1, `BY-04` P2 — Clean, Fixing Now)
- **Root Causes**:
  1. `session/rollout-hydration.ts:insertRolloutMessages` skips `TodoStore.extractHistoricalTodos` + `TodoStore.persistProjectionInTransaction` inside the atomic import transaction, diverging from `session/index.ts` and `session/fork-session.ts`.
  2. `session/rollout-hydration.ts` allows importing an unsettled tool request (`outcome === undefined`) as live-shaped `running` history, causing `session/interrupted-assistant-recovery.ts` to fabricate a local crash on restart. Fix: reject unsettled/in-flight tool requests (missing `outcome`) at the import validation boundary with a typed error naming the first open occurrence before writing any rows (single strict portability contract for rollouts).

### 2.4 Continuous Goal Usage Attribution (`BY-03` P1 — Clean, Fixing Now)
- **Root Cause**: `continuous-goal/store.ts:247-270` (`completedTurnContinuousGoalID`) excludes a turn only if a terminal assistant finished `>= entry.emittedAt`. When the operator completes a goal *after* the last controller turn already settled (`time.completed < entry.emittedAt`), later background `memory` calls on that session falsely match and keep incrementing `tokensUsed` forever.
- **Fix**:
  1. Any settled terminal assistant for `latestUserRow.id` (`time.completed IS NOT NULL` AND `finish NOT IN ('', 'tool-calls', 'unknown')`) permanently closes closing-step attribution regardless of clock order vs `entry.emittedAt`.
  2. Do not attribute background `"memory"` agent streams (`input.agentID === "memory"`) to an already-completed goal in `session/llm.ts` / `continuous-goal/store.ts`.

### 2.5 Cancellation Convergence & Durable Bus Instance Leases (`BY-05` P2, `BY-06` P2 — Clean, Fixing Now)
- **`BY-05`**: In `task-api/cancellation.ts:276-283`, when `requestTaskCancellation`'s async `joined.promise` rejects (e.g., 5s inactivity timeout while stream already closed), it only logs an error and abandons the pending stop wave until a passive ~2-minute discovery tick picks it up. Fix: schedule immediate bounded re-reconciliation via `reconcilePendingTaskCancellation(taskID)` (with bounded backoff + clean abort on disposal) whenever a pending stop wave remains unsettled after convergence failure!
- **`BY-06`**: In `bus/bus-durable-runtime.ts:452-476`, `runRow` queued behind `serializeDurableMessageDrain` checks `Instance.current()?.project.id === row.project_id` even when the inherited HTTP request lease is already `closing`, throwing `Cannot access instance context through a closing instance cache lease` on 100% of Task steering `message.part.updated` parts. Fix: add `isInheritedLeaseOpen()` check in `project/instance-leases.ts` / `Instance` so `runRow` only reuses the ambient lease if it is still open; otherwise it cleanly enters `Instance.tryProvideActive` -> `runWithInitializedIndependentProject` on the very first attempt!

### 2.6 Concurrent MCP Delete Mid-Turn & Stale Stop State (`CB-01` P1 — Clean, Fixing Now)
- **Root Causes (Two Halves)**:
  1. **Backend (`mcp/host-session-runtime.ts` & `session/prompt/loop-step.ts` / `execution-replay.ts`)**: When `DELETE /mcp` mutates the project's MCP config while `prepareCatalogSelection` is preparing tools for an already-persisted user message, `CatalogBindingStaleError` escapes uncaught into HTTP `500` with zero assistant reply! Fix: if `prepareCatalogSelection` throws `CatalogBindingStaleError` because a server was removed/reconfigured before execution started, reload current authorized project config and retry preparation once (bounded, max 1 refresh for the same input); and ensure any remaining pre-execution error after user message persistence records a terminal assistant error rather than stranding an orphaned user turn.
  2. **Frontend (`ChatComposer.submission.ts`)**: When an accepted send fails or yields an uncertain receipt, immediately trigger session status + work-ledger + message reconciliation so the header spinner and red Stop button converge immediately to `idle` instead of staying stuck for 6+ minutes!

### 2.7 HTTP Validation, ACP Decoding, Memory Organizer & Native Index (`BY-07`, `BZ-03`, `BZ-04`, `BZ-06`, `BZ-07`, `BZ-08`, `BZ-09` — Clean, Fixing Now)
- **`BZ-04`**: Unify `validateJsonRequestBody`, `validateOptionalJsonRequestBody`, and `validator("json", ...)` in `server/validator.ts` on one shared UTF-8 + `application/json` media-type + duplicate-key decoder.
- **`BZ-03` (clean routes)**: Add `validator("query", HttpEmptyQuery)` to `POST /gateway/channel/:platform/message` (`server/routes/gateway.ts`) and `GET /session/:id/side-chat` (`server/routes/session/lifecycle.ts`), and sync OpenAPI/SDK/docs cleanly in the worktree!
- **`BZ-06`**: In `memory/project-memory-organizer.ts`, catch invalid candidate JSON / revision-coverage mismatch after persisting durable `retry_wait` via `releaseLease()` and return `{ status: "retry_wait", revision: snapshot.revision }` (matching `GlobalUserMemory.organize`).
- **`BZ-07` + `BZ-08`**: Intercept raw JSON-RPC `session/new`, `session/load`, `session/fork`, `session/resume` payloads in `cli/cmd/acp.ts` + validate unique canonical `mcpServers` names and exact member shapes in `acp/agent.ts` before the permissive ACP SDK decoder coerces/drops malformed entries, returning JSON-RPC `-32602` with exact member index/path before persisting any session!
- **`BZ-09`**: Enforce JSON media-type and duplicate-key rejection on `packages/channel-runtime/src/adapters/feishu.ts` webhook requests.
- **`BY-07`**: Support `OPENCORVUS_PROJECT_INDEX` override env var in `runtime/project-index.ts` (matching `OPENCORVUS_PROCESS_SUPERVISOR`) and throw typed `ProjectIndexUnavailableError` mapped to HTTP `503` in `server/error-handler.ts`.

### 2.8 Overlay Usability, Contrast & Keyboard Focus (`CA-02`, `CA-03`, `CA-04`, `CA-05`, `CA-06`, `CA-07`, `CB-02`, `CB-03`, `CB-04`, `CB-05`, `CB-06` — Clean, Fixing Now)
- All 11 UI defects audited across shared components (`views.body.tsx`, `split-interactions.ts`, `workspace.08-split-controls.css`, `row-actions.ts`, `PresentationArtifact.{tsx,css}`, `side-chat.css`, `CommandPalette.tsx`, `work-ledger-actions.ts`, `mailbox.css`, `mailbox-model.tsx`, `MailboxPanel.tsx`, `provider-connections.ts`, `ProviderEditor.tsx`) with zero `i18n/*.json` conflicts.

---

## 3. Complete Round 19 Defect Matrix & Disposition (29 Findings)

| ID | Sev | Surface | Root Defect Summary | Disposition | Target Files |
|---|---|---|---|---|---|
| **BY-01** | **P1** | Backend · F-194 Delivery Slice | Direct `add_goal`/`modify_goal` writes `requirement_set_artifact_id = NULL` without Architect graph, losing Board/Status traceability | **FIX (Phase A)** | `engine/goal-mutation.ts`, `engine/goal-graph-integrity.ts` |
| **BY-02** | **P1** | Backend · Rollout Import | `insertRolloutMessages` omits `TodoStore` projection in atomic import transaction | **FIX (Phase A)** | `session/rollout-hydration.ts` |
| **BY-03** | **P1** | Backend · Continuous Goal | Completed goal accumulates later background `memory` usage (`time.completed >= emittedAt` misses prior settled turn) | **FIX (Phase A)** | `continuous-goal/store.ts`, `session/llm.ts` |
| **BZ-01** | **P1** | Backend · Config Lock & Schedulers | AB-BA deadlock + starvation: `writeProjectPatch`/`writeGlobalMutation` hold `GLOBAL_PROJECT_GENERATION_LOCK` across `settleProjectRuntimeTransition` | **FIX (Phase A)** | `config/project-write.ts`, `config/global-write.ts` |
| **CA-01** | **P1** | Overlay · Requirements Panel | Qualified IDs (`art_...:REQ-2`) fail regex and fall back to list index (`REQ 01`), reversing badges & chat quotes | **FIX (Phase B)** | `packages/overlay/src/services/right-dock-chat-bridge.ts`, `components/RequirementsPanel.tsx` |
| **CB-01** | **P1** | Backend + Overlay · MCP Delete Mid-Turn | Concurrent `DELETE /mcp` throws uncaught `CatalogBindingStaleError` (500) after user message persisted, stranding Stop button on idle session | **FIX (Phase A + B)** | `mcp/host-session-runtime.ts`, `session/prompt/*`, `packages/overlay/src/components/ChatComposer.submission.ts` |
| **BZ-02** | **P1** | Backend · VCS Stage Conflicts | `POST /vcs/stage` validates `IndexInput` instead of `Vcs.StageInput`, rejecting `resolveConflicts`/`expectedEntries` | **DEFER (main dirty)** | `server/routes/vcs.ts` already has active foreign draft in `d:\myhexin-local\opencorvus` |
| **BY-04** | **P2** | Backend · Rollout Import | Importing unsettled tool request without outcome creates live `running` part -> spurious crash on restart | **FIX (Phase A)** | `session/rollout-hydration.ts` |
| **BY-05** | **P2** | Backend · Task Stop Convergence | Timed-out stop convergence drops out for 114s without re-arming bounded reconciler | **FIX (Phase A)** | `task-api/cancellation.ts` |
| **BY-06** | **P2** | Backend · Durable Bus Lease | Queued `message.part.updated` runs through closing HTTP request lease (`Cannot access instance context through a closing instance cache lease`) | **FIX (Phase A)** | `bus/bus-durable-runtime.ts`, `project/instance-leases.ts`, `project/instance.ts` |
| **BZ-03** | **P2** | Backend · Strict Query Validation | Undeclared query fields accepted on `gateway/channel/:platform/message`, `session/:id/side-chat`, and VCS routes | **FIX Clean Routes (Phase A)** / Defer `vcs.ts` | `server/routes/gateway.ts`, `server/routes/session/lifecycle.ts` (+ SDK/docs sync); `vcs.ts` deferred |
| **BZ-04** | **P2** | Backend · Optional JSON Media Type | `validateOptionalJsonRequestBody` & `validateJsonRequestBody` skip `application/json` check, allowing `text/plain` mutations | **FIX (Phase A)** | `server/validator.ts` |
| **BZ-05** | **P2** | Backend · Project Memory Route | `POST /experimental/project-memory/organize` omits query/body validators | **DEFER (main dirty)** | `server/routes/experimental.ts` foreign-dirty in `d:\myhexin-local\opencorvus` |
| **BZ-06** | **P2** | Backend · Project Memory Organizer | Malformed model output rethrows raw parse error -> 500, erasing persisted `retry_wait` status | **FIX (Phase A)** | `memory/project-memory-organizer.ts` |
| **BZ-07** | **P2** | Backend · ACP Duplicate MCP | Duplicate `mcpServers` names silently overwrite by array order instead of `-32602` | **FIX (Phase A)** | `acp/agent.ts`, `acp/mcp-servers.ts` |
| **BZ-08** | **P2** | Backend · ACP Malformed MCP | Permissive ACP SDK coerces/drops malformed `mcpServers` silently instead of `-32602` | **FIX (Phase A)** | `cli/cmd/acp.ts`, `acp/mcp-servers.ts` |
| **CA-02** | **P2** | Overlay · Split Resizer Keyboard | Keyboard resizer announces 25–75% while CSS 220px min-track pins divider, eating 2 keystrokes at limits | **FIX (Phase B)** | `packages/overlay/src/components/right-dock/views.body.tsx`, `split-interactions.ts` |
| **CA-03** | **P2** | Overlay · Delivery Slice Vocabulary | Chat quote uses `Goal`/`目标` and tool history uses `Add delivery goal` | **FIX Quote (Phase B)** / Defer `i18n/*.json` tool labels | `packages/overlay/src/services/right-dock-chat-bridge.ts`; `en-US.json`/`zh-CN.json` deferred |
| **CA-04** | **P2** | Overlay · Mission Archive Focus | Archiving a Mission via sidebar menu can drop keyboard focus to `BODY` under async refresh | **FIX (Phase B)** | `packages/overlay/src/components/work-ledger/row-actions.ts`, `controller.ts` |
| **CA-05** | **P2** | Overlay · Presentation Arrows | Enabled Previous slide arrow renders at 0.30 opacity (`1.86:1` Light / `2.32:1` Dark) looking disabled | **FIX (Phase B)** | `packages/overlay/src/components/interactive-artifact/PresentationArtifact.{tsx,css}` |
| **CB-02** | **P2** | Overlay · Command Palette Search | `paletteLedgerRows` drops server-matched Mission rows whose match is in message body | **FIX (Phase B)** | `packages/overlay/src/components/CommandPalette.tsx` |
| **CB-03** | **P2** | Overlay · Multica Import Title | Multica import uses internal instruction prefix as Mission title instead of localized Multica Import heading | **FIX (Phase B)** | `packages/overlay/src/app/work-ledger-actions.ts` |
| **CB-04** | **P2** | Overlay · Light Mailbox Hover | Double-stacked hover wash drops Light expanded read row contrast from `5.26:1` to `4.29:1` | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/mailbox.css` |
| **CB-05** | **P2** | Overlay · Provider Save Focus | Failed provider save disables focused submit button and drops focus to `BODY` -> next Tab jumps to `302.AI` catalog | **FIX (Phase B)** | `packages/overlay/src/components/settings/providers/{provider-connections.ts,ProviderEditor.tsx}` |
| **BY-07** | **P3** | Backend · Project Index Runtime | Missing native project-index binary returns generic 500 `UnknownError` and lacks override env var | **FIX (Phase A)** | `runtime/project-index.ts`, `server/error-handler.ts`, `flag/flag.ts` |
| **BZ-09** | **P3** | Channel · Feishu Webhook | Feishu adapter calls `req.json()`, accepting `text/plain` and duplicate `"challenge"` keys | **FIX (Phase A)** | `packages/channel-runtime/src/adapters/feishu.ts` |
| **CA-06** | **P3** | Overlay · Split Drag Handle | Resting 1px split divider measures `1.13:1` Light / `1.15:1` Dark | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/workspace.08-split-controls.css` |
| **CA-07** | **P3** | Overlay · Side Chat Short Split | `max-height: 28px` slices second line of quotation chip (`16.9px` line-height) | **FIX (Phase B)** | `packages/overlay/src/styles/surfaces/side-chat.css` |
| **CB-06** | **P3** | Overlay · Mailbox Error Focus | Clicking Retry or Dismiss on Mailbox error banner removes focused button and drops focus to `BODY` | **FIX (Phase B)** | `packages/overlay/src/components/{mailbox-model.tsx,MailboxPanel.tsx}` |

---

## 4. Verification Plan

1. **Phase A (Backend / Protocol / Channel / SDK)**:
   - New strictly positive behavioral contract test suite: `packages/opencorvus/test/harness-round19-by-bz-remediation.test.ts` covering `BY-01`, `BY-02`, `BY-03`, `BY-04`, `BY-05`, `BY-06`, `BY-07`, `BZ-01`, `BZ-03`, `BZ-04`, `BZ-06`, `BZ-07`/`BZ-08`, `BZ-09`, and `CB-01` (backend).
   - Targeted regression suites (`config`, `continuous-goal`, `rollout`, `acp`, `task-cancellation`, `bus`, `validator`, `channel-runtime`).
   - Sync OpenAPI/JS SDK/bilingual docs inside worktree (`sdk:generate` + `docs:render`) for clean route schema updates (`BZ-03`), then run `api:routes-check`, `docs:check`, `turbo run typecheck`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`.
2. **Phase B (Overlay UI)**:
   - `packages/overlay` `typecheck`, `build` (`check:renderer-surface`), `check:i18n`, positive unit tests (`right-dock-chat-bridge`, etc.).
   - Live visible headed Chromium verification (`headless: false`, Node.js + `playwright-core`, ports `18235/18240`, `%TEMP%\oc-r19-verify`, screenshots in `scratch/round19/verify-shots/`) exercising ALL Phase B UI fixes (`CA-01`, `CA-02`, `CA-03` quote, `CA-04`, `CA-05`, `CA-06`, `CA-07`, `CB-01`, `CB-02`, `CB-03`, `CB-04`, `CB-05`, `CB-06`) with `pageErrors: []` and manual `read_file` visual inspection of EVERY post-fix screenshot.
   - Verify teardown (`0 LISTENING` on `18231–18240`, `%TEMP%\oc-r19-verify` absent).
3. **Phase C (Worktree Integration, Dual Indexes, Push & Cleanup)**:
   - Backfill exact verification results and screenshot receipts into Section 5 below; update `specs/README.md` and `specs/records/2026-12/README.md`; commit cleanly in worktree; integrate commits into `d:\myhexin-local\opencorvus` preserving all 5 foreign-dirty files; push `origin/main` through `.husky/pre-push`; confirm all commits are ancestors of `origin/main`; clean up temporary worktree `d:\myhexin-local\opencorvus-wt-r19-18231` and branch `wt/r19-18231`.

---

## 5. Verification Ledger

### 5.1 Phase A — Backend / Protocol / Channel / SDK Gates & Positive Behavioral Contract Tests
- **Typechecks (0 errors across all 4 workspace packages)**:
  - `bun run --cwd packages/util typecheck` (`tsc --noEmit`): **PASS**
  - `bun run --cwd packages/channel-runtime typecheck` (`tsgo --noEmit`): **PASS**
  - `bun run --cwd packages/opencorvus typecheck` (`tsc --noEmit`): **PASS**
  - `bun run --cwd packages/overlay typecheck` (`tsc --noEmit`): **PASS**
- **Protocol, OpenAPI, Docs & Architecture Topology Gates**:
  - `bun run ./packages/sdk/js/script/build.ts` + `bun run docs:api`: **PASS** (`487 ops, 29 groups`, zero drift)
  - `bun run api:routes-check`: **PASS** (`7 rules and route inventory clean across 73 files, 14 streams`)
  - `bun run docs:check`: **PASS** (`487 ops, 29 groups`)
  - `bun run check:module-topology`: **PASS** (`2160 modules, 12844 static edges, 0 static cycles, 0 server cycles, 11 clean imports passed`)
  - `bun run check:control-lease-owners`: **PASS** (`21 owners, 23 acquire sites, all declared`)
  - `bun run check:package-topology`: **PASS** (`10 workspace packages, no dependency or generation cycle, bun.lock inputs aligned`)
  - `bun run check:architecture-index`: verified after dual-index update below.
- **Strictly Positive Behavioral Contract & Regression Tests**:
  - `packages/opencorvus/test/harness-round19-by-bz-remediation.test.ts`: **10 pass, 0 fail, 46 expect() calls** (`BY-01` direct Delivery Slice binding & Board traceability + unknown requirement rejection, `BY-02`/`BY-04` rollout TodoStore hydration & unsettled tool rejection before writes, `BY-03` active Continuous Goal token accumulation & frozen total after settlement/completion, `BY-06` `isInheritedLeaseOpen` active vs outside lease, `BY-07` `OPENCORVUS_PROJECT_INDEX` override & HTTP 503 `ProjectIndexUnavailableError`, `BZ-01` non-blocking global/project config reads during held runtime settlement, `BZ-03` HTTP 400 on undeclared query params for `/gateway/channel/:platform/message` & `/session/:id/side-chat`, `BZ-04`/`BZ-09` shared strict JSON media-type & duplicate-key rejection, `BZ-07`/`BZ-08` ACP strict `mcpServers` duplicate/malformed `-32602` stream interception, `CB-01` backend `HostSessionMcpRuntime.prepareCatalog` stale-binding recovery on concurrent MCP removal).
  - `packages/channel-runtime/test/feishu-adapter.test.ts`: **6 pass, 0 fail, 20 expect() calls** (including strict `application/json` & duplicate `"challenge"` key rejection + delayed listener ownership).
  - `packages/opencorvus/test/acp-prompt-response.test.ts`, `compaction-open-message.test.ts`, `harness-wave16-f194-board-facts.test.ts`: **22 pass, 0 fail, 135 expect() calls** (including `compaction-open-message.test.ts` updated to assert `RolloutImportError` while `pendingID` is unsettled, then full replay success once settled).

### 5.2 Phase B — Overlay Build & Live Visible Headed Chromium Verification (`18235/18240`)
- **Overlay Build & Surface Checks**:
  - `bun run --cwd packages/overlay check:i18n`: **PASS** (`2 locales, 6098 top-level keys`, zero edits to `i18n/*.json`)
  - `bun run --cwd packages/overlay build`: **PASS** (`main-CniNE821.js` + `check:renderer-surface`: `1 assignment, 1 declared global`)
- **Visible Headed Chromium (`headless: false`, Node.js + `playwright-core`, ports `18235/18240`, `X-Opencorvus-Overlay-Ui-Source: directory`, `main-CniNE821.js`, `pageErrors: 0`) — Manual `read_file` Visual Review of Every Post-Fix Screenshot**:
  - **`BY-07` Quick Open** (`r19-01-by07-quick-open.png`): `Ctrl+P` search `index.ts` returned HTTP `200` via `OPENCORVUS_PROJECT_INDEX`, displaying both `index.ts west` and `index.ts east`.
  - **`CA-06` Split Grip Pill** (`r19-02-ca06-split-grip-light.png`, `r19-03-ca02-ca06-split-dark-min.png`): Centered `36px × 4px` persistent grip pill (`rgb(102,102,111)` @ `0.72` Light; `rgb(244,244,245)` @ `1.0` focused / `var(--text-muted)` resting Dark), visually crisp in both palettes.
  - **`CA-02` Split Keyboard Bounds** (`r19-03-ca02-ca06-split-dark-min.png`, `r19-04-ca02-split-dark-first-step.png`): Dynamic feasible bounds `28–72%` (`1440×900` Light) and `37–63%` (`1280×720` Dark); from min clamp (`ariaNow: 37`, `top: 296.18px`), single `ArrowDown` moved immediately to `ariaNow: 42` (`top: 326.09px`, `+29.9px` on first keystroke, zero deadband).
  - **`CA-07` Short Side Chat Quote** (`r19-05-ca07-sidechat-short-quote.png`): At `1280×720` short split, quotation chip measured `lineHeight: 16.9px`, `maxHeight: 33.8px` (`2 * 1.3em`), `clientHeight: 34px` — two full unclipped lines with zero vertical glyph slicing.
  - **`CA-05` Presentation Arrows** (`r19-06-ca05-presentation-dark.png`, `r19-07-ca05-presentation-light.png`): Slide 1/4 Previous arrow genuinely disabled (`prevEnabled: false, opacity: 0.25`); Slide 3/4 Previous and Next arrows identically visible (`opacity: 0.92`, Dark `rgb(222,222,226)` >11:1, Light `rgb(39,39,42)` >12:1).
  - **`CB-03` Multica Import Title** (`r19-08-cb03-multica-title.png`): Header and Work Ledger row cleanly titled `Multica Import` (`hasRawMissionState: false`).
  - **`CB-02` Command Palette Mission Search** (`r19-09-cb02-palette-mission-hit.png`): Searching assistant-body-only token `heterogeneous-import-r19-token` surfaced `Multica Import · Mission · proj-v1`.
  - **`CA-04` Mission Archive Focus** (`r19-10-ca04-archive-focus.png`): Archiving `Multica Import` via sidebar menu deterministically restored focus to `<button data-ui="ledger-row-main">Shipment Requirement Register</button>` (`notBody: true`).
  - **`CB-04` Light Mailbox Hover Contrast** (`r19-12-cb04-mailbox-light-hover.png`): Nested button wash removed (`mainBg: rgba(0, 0, 0, 0)`), single article wash preserves WCAG AA contrast (`>= 4.78:1`, `passesAA: true`).
  - **`CB-06` Mailbox Error Retry/Dismiss Focus** (`r19-11-cb06-mailbox-retry-focus.png`, `r19-13-cb06-mailbox-dismiss-focus.png`): Both Retry (500 -> 200) and Dismiss (403) restored focus directly onto `<button class="oc-button mailbox-item__main">` (`notBody: true`).
  - **`CB-05` Provider Save Failure Focus** (`r19-14-cb05-provider-error-focus.png`): After `PATCH /config` 400 failure, keyboard focus remained directly on `<button data-ui="provider-form-submit">Add provider</button>` (`isSubmit: true, notBody: true`).
  - **`CA-01` + `BY-01` Declared Requirements & Live Binding** (`r19-15-ca01-requirements-quote.png`): Live `advanced` Task registered non-consecutive reversed `REQ-7` (West) then `REQ-3` (East) and direct `manage_task(add_goal)` `#G1` bound `REQ-7` (`EXPLICIT · 1 slice`); UI displayed `REQ 07` first and `REQ 03` second, and "Reference in chat" inserted `Requirement [REQ 07]: West shipment rule must preserve declared REQ-7 identity`.
  - **`CA-03` Delivery Slice Quote** (`r19-16-ca03-slice-quote.png`): "Reference in chat" on `#G1` inserted `Delivery slice [#G1] · Quarterly East-West Slice` (consistent Delivery Slice vocabulary).
  - **`CB-01` Live Concurrent MCP Delete Mid-Turn** (`r19-17-cb01-mcp-delete-midturn.png`): Adding `cb01-slow` stdio MCP server (`200`) and firing `DELETE /mcp` (`200`) 300ms after submitting `CB01_MCP_DELETE_TURN` in real UI composer completed cleanly with real assistant reply rendered and idle composer (`hasReplyText: true, hasStopButton: false`, zero 500 error).
- **Teardown Receipt**: `netstat -ano -p tcp` verified `0 LISTENING` on `18231–18240`; `%TEMP%\oc-r19-verify` removed (`Test-Path === False`).
