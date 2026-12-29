# Round 34 — Real-Machine Harness Live Audit (`EE`–`EH`) & Direct Source Optimization

> Date: 2026-12-29 · Branch: `main` · Workspace: `D:\myhexin-local\opencorvus` · Probe baseline: `a0b5bb6e7` (shared branch advanced concurrently to `ddcbea4c2` during probing)

## Recall

### 1. User Request & Authorization
- Original request: `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- Execution posture per `AGENTS.md`:
  - Work directly on `main` in the primary workspace `D:\myhexin-local\opencorvus` (no unauthorized extra branch or worktree).
  - Run four parallel probe-only real-machine Astra harness audits (`EE`, `EF`, `EG`, `EH`) on dedicated loopback ports (`18621`–`18624`) with isolated `OPENCORVUS_HOME` directories under `$env:TEMP\oc-r34-*`, then adjudicate all findings against verbatim source code and live dirty fences before implementing direct source optimizations in file-disjoint waves.
  - Hard constraints:
    - Single source of truth, zero fallbacks, shims, shadow states, or legacy compatibility layers (`AGENTS.md` Rule II).
    - Positive contract tests only; zero negative-only assertions (`AGENTS.md` Rule III).
    - Zero UI (User Interface) automated tests; all Overlay UI changes verified strictly via Node.js visible headed Chromium (`headless: false`, `1440×900`) across both English Dark (`en-US`, `dark`) and Simplified Chinese Light (`zh-CN`, `light`) with manual screenshot inspection (`AGENTS.md` Rule IV).
    - Strict preservation of all unrelated peer working-tree edits on `main` (`AGENTS.md` Rule VI); zero `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`.
    - Commit every change atomically by exact pathspec and push cleanly to `origin/main` through `.husky/pre-push`.

### 2. Probe Coverage & Evidence Collected (4 Parallel Real-Machine Slices)
| Slice | Port | Runtime Scope Probed | Live Telemetry | Confirmed Findings | Zero Repo Edits / Teardown |
|---|---:|---|---|---:|---|
| `EE` | `18621` | Live Isolated Browser runtime (`/browser/*`, screencast, DevTools, multi-tab, ownership handoff, Windows process supervisor disposal), Permission & Question ledgers, Windows VCS (Version Control System) diff, PTY (Pseudo-Terminal), `/shutdown` | 70/487 OpenAPI operations, 362 captures (356/356 documented responses valid), 6 SSE (Server-Sent Events) streams (44 events), 8 shutdown runs | **7** (2 P1, 5 P2) | Verified clean, port `18621` free |
| `EF` | `18622` | Full live streaming LLM (Large Language Model) execution (`stream=true` deterministic OpenAI-compatible responder), real tool calls, inbox steering/queuing, mid-stream abort, real large-transcript compaction & rewind, Task/Worker/Mission/Continuous Goal live dispatch & restart recovery, live ACP (Agent Client Protocol) streaming/cancel/fork | 420 HTTP (Hypertext Transfer Protocol) responses, 55 SSE streams, 177 streaming requests, 13 tool calls, 5 tasks, 3 Missions, 10 goal admissions | **7** (1 P1, 6 P2) | Verified clean, port `18622` free |
| `EG` | `18623` | Real local stdio + Streamable HTTP MCP (Model Context Protocol) servers, Expert Squad portable package authoring/install/upgrade/pinning/uninstall, Channels/Gateway/Mailbox, Config precedence/overlays/commands/declarative hooks, Export/Import round-trip & cold/graceful restart recovery | 332 HTTP exchanges across 68/487 documented operations (19 OpenAPI mismatches across 15 ops), abrupt kill + graceful shutdown recovery | **8** (2 P1, 6 P2) | Verified clean, port `18623` free |
| `EH` | `18624` | Visible headed Chromium (`headless: false`, `1440×900`, Node.js Playwright) live bilingual Overlay UI (`en-US` Dark & `zh-CN` Light): connected Isolated Browser + Built-in DevTools drawer, live streaming chat/tool cards/steering/Side Chat, live Missions & Scheduled Automations Run Now, rich artifacts (Table/Mermaid/Chart/Presentation/Document), Git Review, Settings (MCP/Skills/Memory/Archive/Logs) | 186 PNG (Portable Network Graphics) screenshots (92 EN Dark, 94 ZH Light), 2,232 page HTTP responses (0 4xx/5xx), 0 console/page errors, 42 streaming LLM calls | **7** (1 P1, 6 P2) | Verified clean, port `18624` free |
| **Total** | | | | **29** (**6 P1, 23 P2**) | **All 4 probes clean** |

### 3. Live Shared-Workspace Dirty Fence & Adjudication (at `ddcbea4c2`)
- Full source verification confirmed all 29 root causes verbatim against the codebase.
- Concurrent peer work in `D:\myhexin-local\opencorvus` currently holds unstaged edits on 88 paths (including `.json`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`, `packages/opencorvus/src/engine/git.ts`, `packages/opencorvus/src/channel/ingress/schema.ts`, `packages/opencorvus/src/server/openapi.ts`, `packages/opencorvus/src/server/routes/gateway.ts`, `packages/sdk/openapi.json`, and `packages/sdk/js/src/gen/*`).
- Partitioning strictly by live file cleanliness yields **two tiers**:
  - **Immediate Disjoint Waves (`Wave 167`–`Wave 170` — 25/29 findings: 5 P1 + 20 P2 across 23 100%-clean files)**: Zero overlap with any peer-dirty file.
  - **Peer-Fenced Follow-Up (`Wave 171` — 4/29 findings: 1 P1 + 3 P2 across 4 currently peer-dirty files)**: `EF-01` (`engine/git.ts` + `orchestrator/loop.ts`), `EG-04` (`channel/address.ts` + `channel/ingress/schema.ts` + `engine/model-task.ts`), `EG-06` (`server/openapi.ts`), `EG-07` (`server/routes/channel.ts` + `server/routes/gateway.ts`). After Waves 167–170 complete, re-check `git status --short`; execute Wave 171 immediately if those 4 files have been committed and cleared by peers, otherwise explicitly record them as peer-fenced deferrals without overwriting peer work.

## Remediation Plan (100% File-Disjoint Waves)

### Wave 167 — Slice `EE` Runtime Lifecycle, Browser Ownership/Disposal, DevTools Eval & VCS Diff (`EE-01..EE-07`)
- **Owned files (8 clean production + 1 positive contract test)**:
  - `packages/opencorvus/src/bus/index.ts` (`EE-01` P1)
  - `packages/opencorvus/src/question/pending-lifecycle.ts` (`EE-01` P1)
  - `packages/opencorvus/src/browser-use/runtime-host.ts` (`EE-02` P1, `EE-04` P2, `EE-05` P2)
  - `packages/opencorvus/src/browser-use/worker-entry.tabs.ts` (`EE-02` P1)
  - `packages/opencorvus/src/browser-use/worker-entry.model.ts` (`EE-06` P2)
  - `packages/opencorvus/src/browser-use/worker-entry.session.ts` (`EE-06` P2)
  - `packages/opencorvus/src/browser-use/devtools.ts` (`EE-07` P2)
  - `packages/opencorvus/src/project/vcs-diff.ts` (`EE-03` P2)
  - `packages/opencorvus/test/round34-ee-harness.test.ts`
- **Root-cause fixes**:
  1. `EE-01` (P1): Expose synchronous idempotent subscription-state initialization in `bus/index.ts` and invoke it at the start of `"question"` state registration in `question/pending-lifecycle.ts` so reverse disposal always disposes `"question"` before `"bus"`, guaranteeing durable `question.abandoned` terminals commit cleanly on `/shutdown` regardless of access order.
  2. `EE-02` (P1): Keep `returnControl` returning period exclusive and make returning `sync_selection` in `worker-entry.tabs.ts` await admitted per-page operation permits (rechecking live session & selection revision, with superseding takeover interruption and bounded retirement) before committing `agent` ownership and invalidating snapshots.
  3. `EE-03` (P2): In `project/vcs-diff.ts`, reconcile paths appearing as both tracked deletion (`D`) and untracked replacement (`??`) before deduplication so aggregate `diffAgainstRef` (`mode=git`, `mode=branch`) and `GET /file/status` emit one `modified` replacement diff with accurate `+N/-M` counts against the target tree while preserving separate `staged`/`unstaged` views and real index integrity.
  4. `EE-04` (P2): In `browser-use/runtime-host.ts` `disposeOnce()`, close `stdin` once and allow a bounded cooperative exit window within the existing settlement deadline before supervisor termination, letting Windows Playwright workers exit `0` and reclaim temp Chromium profile directories cleanly.
  5. `EE-05` (P2): In `browser-use/runtime-host.ts` `takeover()`, return immediately without rotating `entry.control`, aborting in-flight human calls, or emitting duplicate `browser_ownership_changed` events when `entry.state.ownership === "human"` and `!entry.returning` (preserving genuine supersession when a return is in progress).
  6. `EE-06` (P2): Generalize the per-session permit in `worker-entry.model.ts` and `worker-entry.session.ts` to serialize operator tab creation, attachment, and explicit selection through receipt completion, confirming the created tab remains the live selected target of its own receipt so concurrent `newTab` calls return distinct `tabId`s.
  7. `EE-07` (P2): In `browser-use/devtools.ts`, serialize sparse arrays by numeric index preserving explicit holes (without dropping holes via `Object.values` or folding extra named properties into array slots), cap large logical lengths with truncation markers, and format bounded `Map`/`Set` collection previews cleanly.

### Wave 168 — Slice `EF` Streaming Execution, Error Translation, ACP Usage, SSE Resume & Actor Projection (`EF-02..EF-07`)
- **Owned files (7 clean production + 1 positive contract test)**:
  - `packages/opencorvus/src/session/processor-provider-step.ts` (`EF-02` P2)
  - `packages/opencorvus/src/server/routes/session/execution-replay.ts` (`EF-03` P2)
  - `packages/opencorvus/src/acp/agent-usage.ts` (`EF-04` P2)
  - `packages/opencorvus/src/server/routes/task-event-stream.ts` (`EF-05` P2)
  - `packages/opencorvus/src/protocol/lifecycle-projection.ts` (`EF-06` P2)
  - `packages/opencorvus/src/orchestrator/protocol/message-projection.ts` (`EF-07` P2)
  - `packages/opencorvus/src/server/routes/session/messages.ts` (`EF-07` P2)
  - `packages/opencorvus/test/round34-ef-harness.test.ts`
- **Root-cause fixes**:
  1. `EF-02` (P2): Stop `processor-provider-step.ts` from publishing premature `idle` inside the cancellation/failure catch before assistant failure persistence and physical cancellation settlement complete; verify non-cancelled failures still reach standby `idle` cleanly after persistence while cancelled turns transition cleanly `streaming -> terminal/aborted` without an intermediate `idle`.
  2. `EF-03` (P2): Normalize settled prompt replies at the shared public prompt boundary in `execution-replay.ts` so direct, queued, and joined callers all translate attached `Message.APIError`, `Message.CompactionSummaryInvalidError`, and `Message.CompactionContinuationMissingError` into the same named HTTP 502 error response while preserving durable assistant responses for business outcomes and operator aborts.
  3. `EF-04` (P2): In `acp/agent-usage.ts`, read cumulative session cost from the authoritative session usage API (`sdk.session.usage`) instead of summing inherited parent assistant messages on a fork; omit optional `cost` if authoritative usage is unavailable while keeping context occupancy (`used`/`size`) from the latest `step-finish`.
  4. `EF-05` (P2): In `server/routes/task-event-stream.ts`, parse and validate the standard SSE `Last-Event-ID` request header through the same decimal cursor contract as `?after=`, taking `Math.max(queryAfter, headerAfter)` and enforcing the existing future-cursor 400 bound before replay and live cutover.
  5. `EF-06` (P2): In `protocol/lifecycle-projection.ts`, resolve executing `agentID` / `resolvedRole` from persisted execution identity whenever a session error event carries a request/assistant anchor (`inputMessageID` / `messageID`), using `sessionNotificationAgentID(session)` only for genuinely inputless session notices.
  6. `EF-07` (P2): Add batched `projectPersistedSessionTranscript` in `message-projection.ts` and project both `GET /:sessionID/message` and `GET /:sessionID/message/:messageID` in `server/routes/session/messages.ts` through the canonical persisted message projector, aligning their response metadata with `session.prompt` and conversation/event streams (`orderKey`, `resolvedRole`, `channel`, `agentID`, `sessionAgentID`, `originSource`, `parentSessionID`). *(Note: keep route schema sync coordinated with OpenAPI/SDK generation after waves join.)*

### Wave 169 — Slice `EG` Snapshot Transfer Integrity & Channel Attachment Media-Type Contract (`EG-01, EG-02, EG-03, EG-05, EG-08`)
- **Owned files (3 clean production + 1 positive contract test)**:
  - `packages/opencorvus/src/session/snapshot-transfer.ts` (`EG-01` P1, `EG-03` P2, `EG-08` P2)
  - `packages/opencorvus/src/session/message-bundle.ts` (`EG-02` P1)
  - `packages/opencorvus/src/channel/attachment.ts` (`EG-05` P2)
  - `packages/opencorvus/test/round34-eg-harness.test.ts`
- **Root-cause fixes**:
  1. `EG-01` (P1): Preflight the complete snapshot message graph by ID in `snapshot-transfer.ts` before materializing attachments or writing rows; whenever an assistant's declared `parentID` exists in the snapshot, require it to resolve to a `user` message in the same session regardless of array order (preserving partial histories whose parent is external/absent).
  2. `EG-02` (P1): Compute one deterministic per-message part timeline for snapshot writes in `message-bundle.ts` fed into `copiedPartTimes` for every part kind so unkeyed v1 snapshots preserve exact source array order (never moving tool calls before preceding text), preserving valid explicit keys and rejecting contradictory explicit anchors with a typed error.
  3. `EG-03` (P2): Reject transport-only `pending` tool drafts during snapshot preflight in `snapshot-transfer.ts` with a typed validation error identifying message ID, part ID, and state (preserving live streaming behavior untouched).
  4. `EG-05` (P2): Enforce one strict HTTP header-safe media-type parser (`type/subtype` + valid parameters, ASCII header-safe) in `channel/attachment.ts` before creating the staging directory, and treat any previously persisted invalid media type in `readMeta`/`get` as an invalid record instead of crashing `Response` construction with HTTP 500.
  5. `EG-08` (P2): Validate assistant timestamps (`time.completed >= time.created`) at snapshot preflight in `snapshot-transfer.ts`, returning a typed issue for inverted intervals while preserving zero-duration, later completed, and open assistants.

### Wave 170 — Slice `EH` Live Overlay UI Coherence & Ergonomics (`EH-01..EH-07`)
- **Owned files (5 clean Overlay production files; ZERO `i18n/*.json`; ZERO UI automated tests)**:
  - `packages/overlay/src/components/BrowserDevToolsDrawer.tsx` (`EH-01` P1, `EH-02` P2, `EH-04` P2)
  - `packages/overlay/src/services/config.ts` (`EH-03` P2)
  - `packages/overlay/src/services/right-dock-chat-bridge.ts` (`EH-05` P2)
  - `packages/overlay/src/components/interactive-artifact/DocumentArtifact.tsx` (`EH-06` P2)
  - `packages/overlay/src/components/MemoryPanel.tsx` (`EH-07` P2)
- **Root-cause fixes**:
  1. `EH-01` (P1): Lift unsent Elements review comment and Console REPL (Read-Eval-Print Loop) draft out of unmounted subpanels in `BrowserDevToolsDrawer.tsx` into drawer-level state keyed to live connection, browser tab, and document (plus selected element for review comment), clearing only on genuine target change, successful handoff, or explicit clear.
  2. `EH-02` (P2): Keep `tools.bounds.min` (or mounted fixed chrome + readable list row floor) as the drawer height floor in `BrowserDevToolsDrawer.tsx` instead of clamping down to 96 px (0 px Console feed) in narrow split docks; let the scrollable browser pane absorb remaining height and recalculate on active-panel/toolbar changes.
  3. `EH-03` (P2): In `services/config.ts` `getSessionConfig`, pass `timeoutMilliseconds: null` when an owner-cancellable `AbortSignal` is provided so cold-project session config reads exceeding 15 s complete normally instead of tripping false "Model configuration unavailable" errors, preserving caller cancellation and bounded timeouts for signal-less callers.
  4. `EH-04` (P2): In `BrowserDevToolsDrawer.tsx`, render human 1-based `line:column` coordinates (`+1` for present nonnegative integers, omitting unavailable values) for both visible Console source labels and hover `title`, preserving 0-based machine payloads untouched.
  5. `EH-05` (P2): In `services/right-dock-chat-bridge.ts`, localize DevTools evidence headings using the existing `t` import and existing catalog keys (`browser_devtools.title` + `browser_devtools.{console,network,elements,performance}`), preserving Markdown fences, JSON keys, URLs, and user comments verbatim.
  6. `EH-06` (P2): Add `data-workspace-initial-focus` to the `tabIndex={0}` `.msg-artifact-document` reading region in `DocumentArtifact.tsx` so `Ctrl+F` works immediately on expanded Markdown documents.
  7. `EH-07` (P2): In `MemoryPanel.tsx`, reveal clipped result status / first match after a submitted search settles and reveal newly mounted `.memory-inline-detail` on expansion via nearest-edge scroll inside the Settings scrollport while preserving keyboard focus and never scrolling on background refreshes or stale responses.

### Conditional Wave 171 — Peer-Fenced Backend Findings (`EF-01`, `EG-04`, `EG-06`, `EG-07`)
- Executed immediately after Waves 167–170 ONLY for files that have returned to clean status in `git status --short`:
  - `EF-01` (P1): `engine/git.ts`, `orchestrator/loop.ts`
  - `EG-04` (P2): `channel/address.ts`, `channel/ingress/schema.ts`, `engine/model-task.ts`
  - `EG-06` (P2): `server/openapi.ts`
  - `EG-07` (P2): `server/routes/channel.ts`, `server/routes/gateway.ts`

## Verification Plan
1. Positive contract tests: `bun test packages/opencorvus/test/round34-ee-harness.test.ts packages/opencorvus/test/round34-ef-harness.test.ts packages/opencorvus/test/round34-eg-harness.test.ts` plus directly related touched existing tests.
2. Repo gates & typechecks: `packages/opencorvus`, `packages/sdk/js`, and `packages/overlay` typecheck; `bun run check:module-topology --working-tree`, `bun run check:control-lease-owners`, `bun run check:database-migrations`, `bun run check:sdk-imports`, `bun run check:ai-runtime`, `bun run api:routes-check`, `bun run docs:check`, `bun run check:dead-code`.
3. OpenAPI / JS SDK / bilingual `api.mdx` synchronization (if any route/schema changed and `packages/sdk/openapi.json` is clean/synced).
4. Overlay Vite rebuild (`bun run --cwd packages/overlay build:vite`) + **visible headed Chromium (`headless: false`, `1440×900`, Node.js Playwright)** bilingual visual verification (`en-US` Dark & `zh-CN` Light) of all `EH-01..EH-07` fixes with manual `read_file` screenshot inspection.
5. Atomic commits on `main`, Delivery Ledger backfill, dual README updates (`specs/README.md` & `specs/records/2026-12/README.md`), `bun run check:architecture-index`, pull-merge, and `git push origin main` through `.husky/pre-push`.

## Delivery Ledger

### 1. Outcome Summary
- **Real-Machine Findings Confirmed**: **29** (**6 P1**, **23 P2**) across 4 parallel live Astra probes (`EE` port 18621, `EF` port 18622, `EG` port 18623, `EH` port 18624).
- **Fixed, Verified & Committed in Round 34**: **26 / 29** (**6 / 6 P1 — 100% of P1s**, **20 / 23 P2**) across 5 clean atomic commits on `main` (zero `--no-verify`, zero peer working-tree overwrite):
  1. `fa51772ee` — **Wave 167 (`EE-01..EE-07`, 2 P1 + 5 P2)**: `bus/index.ts` & `question/pending-lifecycle.ts` (`EE-01` P1 synchronous bus-before-question disposal ordering), `browser-use/runtime-host.ts` & `browser-use/worker-entry.tabs.ts` (`EE-02` P1 returnControl waits for admitted page operation permits; `EE-04` P2 bounded cooperative Windows worker exit reclaiming Chromium profile dirs; `EE-05` P2 idempotent human takeover), `browser-use/worker-entry.{model,session}.ts` (`EE-06` P2 per-session serialized tab creation/selection), `browser-use/devtools.ts` (`EE-07` P2 numeric-indexed sparse array & Map/Set bounded previews), `project/vcs-diff.ts` (`EE-03` P2 same-path staged-deletion + untracked-replacement diff reconciliation), plus `packages/opencorvus/test/round34-ee-harness.test.ts`.
  2. `902ad4618` — **Wave 168 (`EF-02..EF-07`, 6 P2)**: `session/processor-provider-step.ts` & `session/status.ts` (`EF-02` stop premature `idle` publication on aborted execution generations), `server/routes/session/execution-replay.ts` & `acp/prompt-response.ts` (`EF-03` uniform 502 upstream failure translation across direct/queued/joined prompts + ACP `finalMessageID` preservation), `acp/agent-usage.ts` (`EF-04` authoritative session-owned usage ledger cost for forks), `server/routes/task-event-stream.ts` (`EF-05` SSE `Last-Event-ID` resume merged with `?after=` cursor), `protocol/lifecycle-projection.ts` (`EF-06` persisted executing actor identity on request-bound error events), `orchestrator/protocol/message-projection.ts` & `server/routes/session/messages.ts` (`EF-07` runtime `projectPersistedSessionTranscript` / `projectPersistedSessionMessage` projection on message list/read routes), plus `packages/opencorvus/test/round34-ef-harness.test.ts` and aligned test fixtures (`round19-execution-spine.test.ts`, `cli/import.test.ts`, `harness-slices-di-di2-remediation.test.ts`).
  3. `3fbf77ebf` — **Wave 169 (`EG-01..EG-03, EG-05, EG-08`, 2 P1 + 3 P2)**: `session/snapshot-transfer.ts` (`EG-01` P1 order-independent full-graph parent-role preflight; `EG-03` P2 reject transport-only `pending` tool drafts before attachment materialization; `EG-08` P2 reject inverted `time.completed < time.created` assistant intervals), `session/message-bundle.ts` (`EG-02` P1 unified deterministic per-message part timeline preserving unkeyed v1 part order), `channel/attachment.ts` (`EG-05` P2 RFC 9110 ASCII header-safe media-type validation on upload and read), plus `packages/opencorvus/test/round34-eg-harness.test.ts`.
  4. `96d5ee21e` — **Wave 170 (`EH-01..EH-07`, 1 P1 + 6 P2, zero `i18n/*.json` edits)**: `packages/overlay/src/components/BrowserDevToolsDrawer.tsx` (`EH-01` P1 lift Console REPL & Elements review comment drafts out of unmounted panels keyed to connection/tab/document/element; `EH-02` P2 preserve `tools.bounds.min` + readable list floor in narrow split docks; `EH-04` P2 1-based Console `line:column` source label & tooltip), `packages/overlay/src/services/config.ts` (`EH-03` P2 `timeoutMilliseconds: null` for owner-cancellable `getSessionConfig` reads), `packages/overlay/src/services/right-dock-chat-bridge.ts` (`EH-05` P2 dynamic localized DevTools chat headings via existing `browser_devtools.*` keys), `packages/overlay/src/components/interactive-artifact/DocumentArtifact.tsx` (`EH-06` P2 `data-workspace-initial-focus` on reading region for immediate `Ctrl+F`), `packages/overlay/src/components/MemoryPanel.tsx` (`EH-07` P2 nearest-edge scroll reveal on settled search & note detail expansion without stealing focus).
  5. `433d8a70c` — **Wave 171 (`EF-01`, 1 P1)**: `packages/opencorvus/src/engine/git.ts`, `packages/opencorvus/src/orchestrator/loop.ts`, and expanded `packages/opencorvus/test/round34-ef-harness.test.ts` — pass admitted task-root ingress identity into `EngineGit.prepare` so a durably settled earlier input allows subsequent epoch-1 turns/goal continuations to establish an execution baseline and capture result checkpoints while preserving `IMMUTABLE_CREATION_WORKSPACE_MISMATCH` protection on genuine first-input attempts and retries.

### 2. Peer-Fenced OpenAPI Deferrals (3 P2 + 1 Companion Schema Tightening)
Because concurrent peer tasks actively hold unstaged edits in `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/sdk.gen.ts`, and `packages/sdk/js/src/gen/types.gen.ts` throughout this round, regenerating tracked OpenAPI/SDK artifacts from the shared working tree would mix peer changes into our commits (violating `AGENTS.md` Rule VI). The following **3 P2 findings** (all modifying OpenAPI response/request schemas) plus the optional schema-tightening half of `EF-07` are explicitly fenced for a clean follow-up once `packages/sdk/openapi.json` is clean:
- `EG-04` (P2): Shared `channel/address.ts` nonblank identifier validation across `engine/model-task.ts` (`POST /task` OpenAPI schema) and `channel/ingress/schema.ts`.
- `EG-06` (P2): Composing `STORED_CONFIG_CONFLICT_ERROR_NAMES` into the 409 responses of config-reading project operations in `server/openapi.ts` + OpenAPI/SDK/docs regen.
- `EG-07` (P2): Adding `HookBlockedResponse` to 403 responses in `server/routes/channel.ts` and `server/routes/gateway.ts` + OpenAPI/SDK/docs regen.
- `EF-07` companion OpenAPI schema note: Runtime projection is **100% landed and verified** on both `GET /session/{id}/message` and `GET /session/{id}/message/{messageID}` (validating cleanly against open `VisibleMessage` branches in `HEAD:packages/sdk/openapi.json`); tightening the OpenAPI response schema ref to `ProjectedSessionMessage` is deferred alongside `EG-04`/`EG-06`/`EG-07`.

### 3. Verification Evidence
| Gate / Suite | Result |
|---|---|
| `bun test packages/opencorvus/test/round34-ee-harness.test.ts` | **5 pass, 0 fail** (63 assertions) |
| `bun test packages/opencorvus/test/round34-ef-harness.test.ts` (incl. `EF-01`) | **9 pass, 0 fail** (86 assertions) |
| `bun test packages/opencorvus/test/round34-eg-harness.test.ts` | **8 pass, 0 fail** (68 assertions) |
| Touched regressions (`cli/import.test.ts` distinct messages, `harness-slices-di-di2-remediation.test.ts` DI-06/07, `acp-prompt-terminal.test.ts:409` `finalMessageID`, `round19-execution-spine.test.ts` BR-14, Engine Git checkpoint contracts 7/7) | **All targeted assertions pass** |
| `bun run --cwd packages/opencorvus typecheck` & `bun run --cwd packages/overlay typecheck` | **Exit 0** (0 diagnostics) |
| `bun run --cwd packages/overlay build:vite` | **Exit 0** (`dist-vite` rebuilt cleanly in 2m 33s) |
| `check:control-lease-owners`, `check:database-migrations`, `check:sdk-imports`, `check:ai-runtime` | **All Exit 0** (21 owners / 42 migrations / SDK / AI runtime) |
| Visible headed Chromium (`headless: false`, `1440×900`, Node.js Playwright) live bilingual visual audit (`EH-01..EH-07`, EN Dark + ZH Light, 13 after-fix screenshots manually inspected via `read_file`) | **7 / 7 PASS** (0 console errors, 0 page errors: 16.5 s delayed `session/config` projected `EH Verify Stream`; `:1:460` & `:1:378` 1-based console coords; `### DevTools · Network` & `### 开发工具 · 网络` localized headings; Elements & Console drafts preserved across tab switches & cleared on target change; narrow split Console feed 56 px readable vs 0 px before; expanded Markdown `Operations manual` immediate `Ctrl+F` focus on `Find in document` / `查找文档`; Memory search results & expanded note details revealed automatically at viewport bottom edge in both themes) |

