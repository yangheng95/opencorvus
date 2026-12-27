# Round 10 Harness Real-Machine Audit & Root-Cause Optimization (Slices AG–AJ, Ports `18141`–`18145`)

## Recall

### User Request (Verbatim)
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Acceptance Metrics & Hard Constraints (`AGENTS.md`)
- **Four isolated real-machine Astra audits** (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) with zero repo writes, full process/socket/temp-dir teardown, and strictly isolated `OPENCORVUS_HOME` / `OPENCORVUS_TEST_HOME` / `OPENCORVUS_TEST_PROCESS_ROOT`:
  - **Slice AG** (Backend recovery, restart, multi-project isolation, inbox/Mission wake & dispatch — port `18141`, mock `18146`)
  - **Slice AH** (Backend API surface, schedulers, memory/welcome billing, UTF-8/file/ripgrep/RSI contracts, CLI export — port `18142`, mock `18147`)
  - **Slice AI** (Visible headed Chromium GUI — Gateway RSI, Mailbox, Artifact Space, Skills, Tasks/Missions — port `18143`, mock `18148`)
  - **Slice AJ** (Visible headed Chromium GUI — Streaming Chat, QueueDock, Search/Replace, Split PTY Terminal, Git Review, Multi-Project & Cold Restart — port `18144`, mock `18149`)
- **Single source of truth** (Rule II): no fallback paths, no compatibility layers, no dual read/write, no synthetic messages, no DB schema changes, no edits to protected files (`package.json`, `bun.lock`, `Cargo.toml`, etc.).
- **Shared workspace safety** (Rule VI): preserve all 66 concurrent foreign modified/untracked files visible in `git status --short`; zero edits to foreign dirty files; never run `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.
- **Testing & Visual Verification** (Rules III & IV): strictly positive contract tests for backend and pure non-UI overlay logic (zero UI automated tests); UI changes verified exclusively via Node.js visible headed Chromium (`headless: false`, `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`) on isolated port `18145` (mock `18150`) with manual `read_file` visual inspection of every post-fix screenshot.
- **Exact-HEAD OpenAPI / SDK / Docs sync & push**: check `api:routes-check --treeish HEAD` and `render-api-md.ts --check --treeish HEAD` after scoped commits, regenerate strictly from committed `HEAD` via `withSourceSnapshot(["--treeish", "HEAD"], ...)` if route schemas changed, fetch & merge `origin/main`, verify `origin/main..HEAD`, and push through `.husky/pre-push`.

### Read Materials, Audits & Repo Searches
- Audit reports inspected in full:
  - `scratch/round10/slice-ag/report.md`: 347 HTTP, 21 SSE (7,702 events), 287 streaming requests (4,737 frames), 229 SQLite checks, 7 forced cold restarts -> **6 confirmed defects** (`4 P1`, `2 P2`).
  - `scratch/round10/slice-ah/report.md`: 657 HTTP across 97 operations, 76 streaming requests, 5 SSE, 3 CLI exports, 2 cold restarts, 3,600 global tokens reconciled -> **12 confirmed defects** (`1 P1`, `5 P2`, `6 P3`).
  - `scratch/round10/slice-ai/report.md`: 285 PNGs across 12/12 locale/theme/viewport/zoom cells, 132/132 checks, 0 uncaught page errors -> **8 confirmed defects** (`0 P1`, `2 P2`, `6 P3`); 9 key defect PNGs manually inspected via `read_file`.
  - `scratch/round10/slice-aj/report.md`: 248 PNGs across 12/12 cells, 2 cold restarts, 96 authenticated streaming requests, 0 uncaught page errors -> **7 confirmed defects** (`0 P1`, `3 P2`, `4 P3`); 7 key defect PNGs manually inspected via `read_file`.
- Post-audit teardown verified: `netstat -ano` on `18141`–`18150` = `0 LISTENING`; `%TEMP%\oc-r10-*` = `0` directories.
- Shared working-tree collision audit (`git status --short` at `HEAD = 5d4b12fb1`):
  - Foreign dirty files that intersect Round 10 candidate areas (STRICTLY UNTOUCHED):
    - `packages/opencorvus/src/server/routes/experimental.ts` -> `AH-01` fixed purely in clean `scheduler/event-definitions.ts`, `scheduler/event-acceptance.ts`, and `scheduler/event-projection.ts` (`EventJobValidationError` already maps to 400 in `server/error-handler.ts:172`).
    - `packages/opencorvus/src/rsi/publication-authority.ts` -> `AH-12` fixed purely in clean `rsi/publication-commit.ts:activate()`.
    - `packages/overlay/src/components/ChatComposer.tsx` -> `AJ-02` fixed purely in clean `QueueDock.state.tsx` (stays mounted inside `ChatComposer` while `props.sessionInbox` exists).
    - `packages/overlay/src/i18n/en-US.json` & `zh-CN.json` -> `AI-05`, `AI-06`, and `AI-08` fixed purely in clean TypeScript modules reusing existing localized keys (`rsi.logs.action.daemon_maintenance`, `rsi.reason.curatedNoEvidence`, `rsi.reason.curatedNoop`, `work_ledger.kind.mission`, `cwd.path_missing`, `skill.issue_message.explicit_skill_not_directory`, `skill.error.missing_skill_md`); **`AI-07` (P3, built-in skill descriptions in `zh-CN`) cleanly deferred** to avoid touching foreign dirty `i18n/*.json`.
  - Note on Round 9 external push blocker: verified `HEAD:packages/opencorvus/src/project/vcs.ts` now defines `Vcs.StageInput` (`5d4b12fb1` already synced OpenAPI/docs cleanly from `HEAD`).

---

## Horizontal Audits of Shared Mechanisms (Rule I)

1. **Task Read Project-Directory Scoping (`AG-01`)**:
   - Audited `packages/transport-protocol/src/route-policy.ts`, `packages/opencorvus/src/server/http-app.ts`, `packages/opencorvus/src/server/validator.ts`, and all 14+ routes matched by `TASK_RECORD_READ_ROUTE` (`/task/:id`, `/status`, `/bindings`, `/progress`, `/events`, `/brief`, `/board`, `/transcript`, `/operator-model-context`, `/interactions`, `/conversation/**`).
   - Root cause: `http-app.ts:197-199` returns `next()` without entering project context whenever `!routeRequiresProjectDirectory(...)`, silently discarding explicit `?directory=` / `x-opencorvus-directory` headers, while `engine/task-project-read.ts` reads `Instance.current()` (which is `undefined`). Furthermore, `PersistedProjectContext` uses its own `Context` independent of `Instance.current()`, so entering `PersistedProjectContext` alone would not populate `Instance.current()` unless `task-project-read.ts` checks it or `http-app.ts` resolves project identity.
   - Fix: Export `isTaskRecordReadRoute(routePath, method)` from `@opencorvus-ai/transport-protocol`; in `http-app.ts`, when `isTaskRecordReadRoute(...) && selectedDirectory`, enter `Instance.provideProjectIdentity({ directory: Filesystem.resolve(selectedDirectory), fn: () => next() })` (or verify registered directory -> 404 if unregistered/mismatched, without running `InstanceBootstrap`!), AND in `server/validator.ts` strip `directory` query param for `isTaskRecordReadRoute` when strict query schemas (such as `HttpTaskEventQuery`) do not declare `directory`.
2. **Startup & Replay Recovery Across Standalone & Mission Occurrences (`AG-02`, `AG-03`, `AG-04`)**:
   - Audited `session/inbox-admission.ts`, `session/inbox-replay.ts`, `session/inbox-runner.ts`, `engine/host-recovery.ts`, `mission/session.ts`, `mission/process-recovery-facts.ts`, and `mission/process-recovery.ts`.
   - Verified `session/inbox-replay.ts:493` is the sole remaining `gt(MessageTable.id, ...)` lexicographic ordering bug in the repository (`memory/project/evidence.ts:79` already uses `(time_created, id)`).
   - `AG-02`: `engine/host-recovery.ts:discoverInterruptedStandaloneSessions` only queried `SessionPromptOwnerTable WHERE active_input_message_id IS NOT NULL`, missing inbox admissions killed before `active_input_message_id` binding. Fix: scan non-deleted non-mission sessions with persisted `session_inbox_event.kind = 'admitted'` via `findStrandedAdmittedInputInTransaction` regardless of `active_input_message_id`.
   - `AG-03`: Replace `gt(MessageTable.id, messageID)` in `findStrandedAdmittedInputInTransaction` with canonical `(time_created, id)` tuple comparison.
   - `AG-04`: Add canonical `unansweredMissionOperatorInputSql` / `readUnansweredMissionOperatorInput` in `mission/process-recovery-facts.ts`, wire into `listGlobalMissionProcessRecoveryCandidates` (`mission/session.ts`) and `recoverMissionProcessSession` (`mission/process-recovery.ts`) to release any dead prompt owner and resume the real persisted operator message via `SessionWake.resumePersistedWakeWithReceipt` without creating synthetic messages.
3. **Shared Event-Acceptance Transaction Fault Isolation (`AH-01`)**:
   - Audited `scheduler/event-definitions.ts`, `scheduler/event-acceptance.ts`, `scheduler/event-projection.ts`, and `server/error-handler.ts`.
   - Blank `sessionId: ""` bypassed `if (!sessionId) return` and wrote `""` to SQLite; firing that event threw inside the shared `event-acceptance.ts` transaction, rolling back every valid sibling event subscription across restarts.
   - Fix: Reject blank or non-canonical `sessionId` at creation in `event-definitions.ts` with `EventJobValidationError` (400), store `null` when omitted, and treat empty `session_id` defensively as `null` in `event-acceptance.ts` and `event-projection.ts` so legacy rows cannot poison sibling subscriptions.
4. **Shared Fatal UTF-8 JSON Decoding & Editable-Text Validation (`AH-03`, `AH-04`, `AH-07`, `AH-08`, `AH-10`)**:
   - `AH-03`: Enforce `new TextDecoder("utf-8", { fatal: true })` on cloned request bytes in shared `server/validator.ts` for `target === "json"` (preserving OpenAPI symbols).
   - `AH-04` / `AH-07` / `AH-08`: Share `assertLosslessEditableText` between `file/index.ts` and `file/replace-plan.ts`; validate NUL bytes and single-line pattern newlines in `file/ripgrep.ts` (`InvalidQueryError` 400); reject NUL bytes at entry of `file/read.ts:resolveSourceFilePath`.
   - `AH-10`: Enforce `.isWellFormed()` via shared `globalDocumentContent` schema in `memory/global-user-memory-facts.ts` and `server/routes/global-memory.ts`.
5. **Shared Isolated-Profile Predicate (`AH-06`)**:
   - Share `isIsolatedRuntimeProfile(env)` between `runtime/system-proxy.ts` and `provider/discovery/probes.ts` so isolated runs (`OPENCORVUS_TEST_PROCESS_ROOT` / `OPENCORVUS_TEST_HOME`) skip Windows `reg.exe` / host desktop proxy queries.
6. **Shared Modal Focus Trap & Cross-Project Right-Dock Reconciliation (`AI-01`, `AJ-01`)**:
   - `AI-01`: Add top-modal capture-phase `Tab` containment in `components/ui/Dialog.tsx` when `document.activeElement` falls outside the top open modal dialog (e.g. `document.body` after active child unmount), plus explicit conversation-container focus retention and settled composer restoration in `RsiGatewayConversationModal.tsx`.
   - `AJ-01`: Reconcile right-dock tabs (`reconcileRightDockForContextChange`) inside `services/workspace/selection.ts:applyDirectory` whenever `options.preserveSelection !== true`, fixing all 7 directory-picker entry points (`Work Ledger`, `Command Palette`, `Titlebar`, `Project Runtime`, `Settings`, `OverlayRoot`) through one single path.

---

## Remediation Plan (32 Root-Cause Fixes, 1 Clean Deferral)

### Phase A — Backend (`18/18` Zero-Collision Fixes)
| ID | Sev | Target File(s) | Root-Cause Fix |
|---|---|---|---|
| `AG-01` | P1 | `packages/transport-protocol/src/route-policy.ts`, `packages/opencorvus/src/server/http-app.ts`, `packages/opencorvus/src/server/validator.ts`, `packages/opencorvus/src/engine/task-project-read.ts` | Export `isTaskRecordReadRoute`; bind explicit `?directory=` / `x-opencorvus-directory` on task read routes via `PersistedProjectContext` (checked by `assertTaskProjectBinding` or lightweight identity lookup returning 404 for unknown/mismatched project without running `InstanceBootstrap`); strip `directory` query param in `validator.ts` for task read routes. |
| `AG-02` | P1 | `packages/opencorvus/src/engine/host-recovery.ts` | Discover standalone sessions with persisted `session_inbox_event.kind = 'admitted'` via `findStrandedAdmittedInputInTransaction` even when `SessionPromptOwner.active_input_message_id` is `NULL` or absent. |
| `AG-03` | P1 | `packages/opencorvus/src/session/inbox-replay.ts` | Compare `(MessageTable.time_created, MessageTable.id) > (userRow.time_created, userRow.id)` instead of bare `gt(MessageTable.id, messageID)`. |
| `AG-04` | P1 | `packages/opencorvus/src/mission/process-recovery-facts.ts`, `packages/opencorvus/src/mission/session.ts`, `packages/opencorvus/src/mission/process-recovery.ts` | Discover and recover `opened` Missions whose latest operator message in the current occurrence has no assistant reply and no operator stop by resuming that exact persisted user message under the recovery lease. |
| `AG-05` | P2 | `packages/opencorvus/src/mission/execution-closure.ts`, `packages/opencorvus/src/mission/dispatch.ts` | Return typed 409 `MissionDispatchDraftConflictError` (`reason: "missing"`) for both concurrent dispatch races (when `before.state === "opened"`) and post-consumption late dispatch requests. |
| `AG-06` | P2 | `packages/opencorvus/src/server/routes/mission.ts` | When `input.missionID` is explicitly supplied (`!firstLaunch`) and no matching Mission exists in the current directory/project, throw `NotFoundError` (404) instead of silently creating a new Mission. |
| `AH-01` | P1 | `packages/opencorvus/src/scheduler/event-definitions.ts`, `packages/opencorvus/src/scheduler/event-acceptance.ts`, `packages/opencorvus/src/scheduler/event-projection.ts` | Reject blank/non-canonical `sessionId` with `EventJobValidationError` (400), store `null` when omitted, and handle empty `session_id` defensively in acceptance and projection so sibling subscriptions are never blocked. |
| `AH-02` | P2 | `packages/opencorvus/src/memory/welcome/runtime.ts` | Pass `sessionID: "welcome-suggestions"`, `usagePurpose: resolved.scope === "global" ? "global-memory" : "project_memory"`, and `omitSessionAttribution: true` so welcome suggestion generation never bills unrelated sessions. |
| `AH-03` | P2 | `packages/opencorvus/src/server/validator.ts` | Decode cloned raw request bytes with `new TextDecoder("utf-8", { fatal: true })` before JSON validation and return 400 on invalid UTF-8 sequences. |
| `AH-04` | P2 | `packages/opencorvus/src/file/read.ts`, `packages/opencorvus/src/file/index.ts`, `packages/opencorvus/src/file/replace-plan.ts` | Share `assertLosslessEditableText` to reject NUL bytes and unpaired UTF-16 surrogates in `replace-plan` replacement inputs and computed `nextContent` with typed 400. |
| `AH-05` | P2 | `packages/opencorvus/src/cli/execution/export.ts` | Separate system-context parts (`source === "system" || kind === "context" || synthetic === true`) under a distinct `System context` / `系统上下文` heading in Markdown and text exports instead of attributing them to `User`. |
| `AH-06` | P2 | `packages/opencorvus/src/runtime/system-proxy.ts`, `packages/opencorvus/src/provider/discovery/probes.ts` | Share `isIsolatedRuntimeProfile(env)` predicate and skip OS proxy discovery (`reg.exe` / `scutil` / `gsettings` / KDE) when running under an isolated test/audit profile. |
| `AH-07` | P3 | `packages/opencorvus/src/file/ripgrep.ts`, `packages/opencorvus/src/file/replace-plan.ts` | Reject NUL bytes in search patterns, globs, and replacements and single-line pattern newlines with typed `Ripgrep.InvalidQueryError` (400) instead of 500 `EmbeddedNul` / `ExitError(2)`. |
| `AH-08` | P3 | `packages/opencorvus/src/file/read.ts` | Reject NUL bytes at the entry of `resolveSourceFilePath` with `File.InvalidPathError` (400) before `realpath` / promotion lookup. |
| `AH-09` | P3 | `packages/opencorvus/src/memory/welcome/results.ts` | Increment dedup suffix in a `while (seenIds.has(uniqueId))` loop so generated welcome suggestion IDs never collide with existing suffixed IDs. |
| `AH-10` | P3 | `packages/opencorvus/src/memory/global-user-memory-facts.ts`, `packages/opencorvus/src/server/routes/global-memory.ts` | Enforce `.isWellFormed()` on `PUT /global/user-memory` via shared `globalDocumentContent` schema. |
| `AH-11` | P3 | `packages/opencorvus/src/server/routes/global-memory.ts` | Reuse settled `retry_wait` receipt handling on `POST /global/user-memory/organize` matching `addNote` and `deleteNote` instead of leaking 500 `UnknownError`. |
| `AH-12` | P3 | `packages/opencorvus/src/rsi/publication-commit.ts` | When `op.kind === "rollback"` targets the already-current commit SHA with zero asset changes and a healthy genome, finish with `("noop", "no_changes")` without superseding, inserting a duplicate activation row, or bumping revision. |

### Phase B — Overlay UI (`14/15` Zero-Collision Fixes; `AI-07` Deferred)
| ID | Sev | Target File(s) | Root-Cause Fix |
|---|---|---|---|
| `AI-01` | P2 | `packages/overlay/src/components/ui/Dialog.tsx`, `packages/overlay/src/components/RsiGatewayConversationModal.tsx` | Guard capture-phase `Tab` in top open modal `Dialog` when focus falls outside dialog; retain focus on persistent conversation region on note submit and restore to composer input when settled. |
| `AI-02` | P2 | `packages/overlay/src/components/mailbox-model.tsx` | Capture pre-delete focus ownership and ordered index in `confirmDeleteMessages`; after `refresh()`, restore focus to nearest surviving item or mailbox search entry when empty. |
| `AI-03` | P3 | `packages/overlay/src/styles/surfaces/mailbox.css` | Reserve right padding on collapsed `.mailbox-item__topline` during hover / focus-visible so hover action icons never overlay timestamp or disclosure chevron. |
| `AI-04` | P3 | `packages/overlay/src/components/ArtifactSpace.gallery.ts` | After gallery inspector opens and reflows columns, scroll `triggerFor(selectedID)` into view (`block: "nearest"`) without stealing keyboard focus from Close. |
| `AI-05` | P3 | `packages/overlay/src/components/settings/rsi-genome/AuditLog.tsx`, `packages/overlay/src/components/settings/rsi-genome/presentation.ts` | Render localized headings and summaries for gateway curation / daemon maintenance audit entries from structured reason codes and action types, keeping the raw record under Details. |
| `AI-06` | P3 | `packages/overlay/src/services/artifact-space.ts` | Map `ownerKind === "mission"` to existing `work_ledger.kind.mission` (`Mission` / `多步任务`) in `artifactSpaceOwnerKindLabelKey`. |
| `AI-07` | P3 | **DEFERRED** (`packages/overlay/src/i18n/{en-US,zh-CN}.json` dirty in shared workspace) | Built-in skill descriptions (`archify`, `browser-use`, `computer-use`, etc.) in `zh-CN` require updating `i18n/*.json`; deferred cleanly to preserve foreign working-tree edits. |
| `AI-08` | P3 | `packages/overlay/src/components/settings/skill-market/presentation.ts`, `packages/overlay/src/components/settings/skill-market/skill-controller.ts` | Map `SkillLocalSourceError` (`missing_directory`, `not_directory`, `empty_directory`) to clear localized notices (`cwd.path_missing`, `skill.issue_message.explicit_skill_not_directory`, `skill.error.missing_skill_md`) on folder install failure. |
| `AJ-01` | P2 | `packages/overlay/src/services/workspace/selection.ts` | Call `reconcileRightDockForContextChange` in `applyDirectory` when `options.preserveSelection !== true` before publishing the new directory, preventing stale Side Chat / project tabs from leaking across projects and allowing destination dock tabs to restore. |
| `AJ-02` | P2 | `packages/overlay/src/components/QueueDock.state.tsx` | Keep row-action focus recovery alive across queue list detachment and asynchronous SSE drain after `Send now` / `Remove`, transferring focus to the nearest surviving row or enabled main composer textarea while respecting intervening user focus. |
| `AJ-03` | P2 | `packages/overlay/src/components/workspace-search-model.tsx` | After confirmed `Replace all` settles with focus lost on `document.body` while the same project owns the panel, call `focusSearchInput()`, preserving Cancel focus return to Replace all. |
| `AJ-04` | P3 | `packages/overlay/src/components/terminal/pane-session.ts` | Track pane focus ownership across explicit recovery/create launches; focus the replacement `New Terminal` button on `missingSession` and focus `pane.terminal` once `"running"` settles if the user stayed in that pane. |
| `AJ-05` | P3 | `packages/overlay/src/components/App.chat-title.tsx`, `packages/overlay/src/app/work-ledger-actions.ts` | When archiving the active conversation from the chat header menu drops focus to `document.body` upon selection clear, focus the enabled main composer textarea on the replacement project start page. |
| `AJ-06` | P3 | `packages/overlay/src/components/ChangesPanel.tsx` | After a successful Git commit in the Review commit drawer disables the submit button, reuse `scheduleCommitFocus` to return focus to `commitInput` (or `commitToggleButton` if closed) only when the commit drawer owned focus. |
| `AJ-07` | P3 | `packages/overlay/src/components/SessionForkLineagePill.tsx` | Render a compact distinguishing branch label (`compactWorktreeBranchLabel`, stripping redundant `opencorvus/fork-` or leading namespace segments) inside the narrow badge while keeping the full branch ref in `title` and `aria-label`. |

---

## Planned Verification Matrix
1. **Backend Positive Contract Tests**: `packages/opencorvus/test/harness-round10-astra-remediation.test.ts` covering all 18 backend fixes (`AG-01`..`AG-06`, `AH-01`..`AH-12`), plus targeted regressions (`mission-dispatch-replay.test.ts`, `mission-first-wake-replay.test.ts`, `mission-durable-activity.test.ts`, `session-inbox-routes.test.ts`, `system-proxy.test.ts`).
2. **Backend Static Gates**: `bun run --cwd packages/opencorvus typecheck`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:dead-code`.
3. **Overlay Pure Non-UI Logic Tests**: `packages/overlay/test/harness-round10-ui-contracts.test.ts` covering pure logic (`artifactSpaceOwnerKindLabelKey`, `auditEntryPresentation`, `skillSourceErrorNotice`, `compactWorktreeBranchLabel`).
4. **Overlay Build & Static Gates**: `bun run --cwd packages/overlay typecheck`, `check:i18n`, `check:css-tokens`, `bun run --cwd packages/overlay build`.
5. **Visible Headed Chromium Visual Verification (`headless: false`, Port `18145`, Mock `18150`)**:
   - Launch isolated backend + mock streaming server + Node.js `playwright-core@1.65.2` headed Chromium (`chromium-1255/chrome-win64/chrome.exe`, `headless: false`).
   - Verify and capture post-fix PNGs across `en-US` Dark (`1280×720` `110%`) and `zh-CN` Light (`1280×720` `110%` / `1440×900` `110%`) covering all 14 UI fixes (`AI-01`..`AI-06`, `AI-08`, `AJ-01`..`AJ-07`).
   - Manually inspect EVERY captured post-fix PNG via `read_file`; verify `netstat` 0 listeners on `18141`–`18150` and 0 residual `%TEMP%\oc-r10-*` dirs.
6. **Spec Index, Scoped Commits, Exact-HEAD OpenAPI/SDK/Docs Sync, Merge & Push**.

---

## Verification Ledger

### Delivered Commits
- **Phase A (Backend, 29 files)**: `9e55a22a7` — `fix(opencorvus): resolve Round 10 Astra backend recovery, task scoping, event isolation, UTF-8, and rollback defects (AG-01..AH-12)`
- **Phase B (Overlay, 20 files)**: `7c6650222` — `fix(overlay): resolve Round 10 Astra modal, queue, search, terminal, git focus, dock reconciliation, and localization defects (AI-01..AJ-07)`
- **Phase B Visual-QA Refinements (2 files)**: `4f038763e` — `fix(overlay): preserve narrow worktree badge width (AJ-07) and recover composer focus after archiving active chat (AJ-05)`
  - Caught directly by visible headed Chromium visual review (`09-en-fork-badge-narrow.png` revealed `.session-fork-lineage { overflow: hidden }` clipping the badge to `b`; `13-en-archive-chat-focus.png` + focus timeline revealed `setConversationSessionArchived` already cleared `selectedSource` before returning to `archiveWorkLedgerChat`, and Kobalte's menu exit held `body.style.pointerEvents = "none"` across the first frame).
- **Deferred (1/33)**: `AI-07` (P3, built-in skill descriptions in `zh-CN`) cleanly deferred without touching concurrent foreign edits in `packages/overlay/src/i18n/{en-US,zh-CN}.json`.

### Automated Positive Contract Tests & Static / Build / Topology Gates
| Check | Scope | Result |
|---|---|---|
| `bun run --cwd packages/opencorvus test test/harness-round10-astra-remediation.test.ts` | All 18 backend fixes (`AG-01`..`AG-06`, `AH-01`..`AH-12`) | **15 pass, 0 fail (`54 expect() calls`)** |
| Mission replay regressions (`mission-dispatch-replay.test.ts`, `mission-draft-edit.test.ts`, `mission-first-wake-replay.test.ts`) | `AG-04`..`AG-06` regression safety | **4 pass, 0 fail** |
| `bun test packages/overlay/test/harness-round10-ui-contracts.test.ts` | Pure non-UI overlay logic (`AI-05`, `AI-06`, `AI-08`, `AJ-07`) | **4 pass, 0 fail (`16 expect() calls`)** |
| `bun run api:routes-check --treeish HEAD` | Committed OpenAPI route inventory & rules | **PASS** (7 rules clean across 70 files, 14 streams) |
| `bun run docs:check --treeish HEAD` | Committed bilingual API reference parity | **PASS** (479 ops, 29 groups, 0 drift) |
| `bun run packages/opencorvus/script/check/module-topology.ts --treeish HEAD` | Committed runtime & static module graph | **PASS** (2,063 modules, 12,470 edges, 0 cycles) |
| `bun run script/check-release-mutation-topology.ts --treeish HEAD` | Committed release authority boundaries | **PASS** (5 canonical authorities) |
| `bun run check:control-lease-owners` & `bun run check:package-topology` | Lease declarations & workspace DAG | **PASS** (21 owners / 23 sites; 10 workspace packages, 0 cycles) |
| `bun run --cwd packages/overlay check:css-tokens` & `check:i18n` | CSS design tokens & locale parity | **PASS** (15,053 CSS refs valid; 2 locales, 5,939 keys) |
| `bun run --cwd packages/overlay build` (`vite build` + `check:renderer-surface`) | Production bundle (`main-BTBKsP_h.js`) | **PASS** (exit 0; 1 assignment, 1 declared global) |
| `bun run check:dead-code` (`knip`) & package `typecheck` | Dead code & TypeScript safety on owned files | **PASS** (0 errors across all Round 10 files) |

### Visible Headed Chromium Visual Verification (`14/14` Post-Fix PNGs Manually Inspected via `read_file`)
Executed via Node.js `playwright-core@1.65.2` + `chromium-1255/chrome-win64/chrome.exe` (`headless: false`) on isolated port `18145` (mock streaming provider `18150`), `0` uncaught page errors, `0` residual `LISTENING` sockets on `18141`–`18150`, `0` residual `%TEMP%\oc-r10-*` directories:

| ID | Post-Fix PNG (`scratch/round10/verify-shots/`) | Locale / Viewport | Observed & Visually Confirmed Result |
|---|---|---|---|
| `AI-01` | `04-en-gateway-modal-focus.png` | `en-US` Dark `1280×720` `110%` | After Gateway note submit + `Tab`, focus remains trapped inside `.rsi-gw-dialog` on `rsi-gw-followup`; zero escape to `"Hide sidebar"`. |
| `AI-02` | `06-en-mailbox-deleted-focus.png` | `en-US` Dark `1280×720` `110%` | Deleting the last mailbox message restores focus to `mailbox-search-toggle` (`isBody: false`). |
| `AI-03` | `05-en-mailbox-hover.png` | `en-US` Dark `1280×720` `110%` | Collapsed hovered row reserves right padding (`timeRight: 144.76`, `actionsLeft: 169.61`, `overlapPx: 0`); `"1m ago"` and `>` fully legible. |
| `AI-04` | `02-zh-space-gallery-selected.png` | `zh-CN` Light `1280×720` `110%` | With 8 real interactive artifacts, opening inspector for card 3 (`R10 Doc 5`) reflows gallery and scrolls the selected card into view (`cardTop: 281.4`, `cardBottom: 652.5`, `viewportH: 720`) while keeping keyboard focus on inspector Close (`关闭`, `isBody: false`). |
| `AI-05` | `03-zh-rsi-audit-log.png` | `zh-CN` Light `1280×720` `110%` | Activity Log renders localized `"中枢记录梳理"` and `"暂时没有足够的例子来验证改动，也没有需要清理的技能。"` with zero `"Gateway window curation"` English leakage. |
| `AI-06` | `01-zh-space-mission-owner.png` | `zh-CN` Light `1280×720` `110%` | Artifact Space owner filter displays `"全部来源 / 代码对话 / 办公对话 / 多步任务 / 任务"` (zero English `"Mission"`). |
| `AI-08` | `07-zh-skill-invalid-dir.png` | `zh-CN` Light `1280×720` `110%` | Missing local skill folder renders `"服务器上没有此目录。请检查路径或选择其他目录。"` inline below form. |
| `AJ-01` | `08-en-folder-switch-no-sidechat.png` | `en-US` Dark `1280×720` `110%` | Switching from `proj-b` (with Side Chat open, `sideChatBefore: true`) to `proj-a` via `Projects -> + -> Use existing folder` reconciles right dock (`sideChatAfter: false`); zero Side Chat leak. |
| `AJ-02` | `10-en-queue-last-removed-focus.png` | `en-US` Dark `1280×720` `110%` | Removing the last queued message transfers focus with visible focus ring to `#chatTextarea` (`isBody: false`). |
| `AJ-03` | `11-zh-replace-all-focus.png` | `zh-CN` Light `1440×900` `110%` | Confirmed Replace All (`Astra-R10` -> `星河-R10`, `"已在 2 个文件中替换 2 处匹配。"`) returns focus to `workspace-search-input` (`isBody: false`). |
| `AJ-04` | `14-en-terminal-recovery-focus.png` | `en-US` Dark `1280×720` `110%` | Cold restart -> `Reconnect` focuses `New Terminal` (`terminal-error-retry`) -> `New Terminal` focuses `xterm-helper-textarea` (`isBody: false`). |
| `AJ-05` | `13-en-archive-chat-focus.png` | `en-US` Dark `1280×720` `110%` | Archiving the active chat from `[data-ui="chat-title-archive"]` transitions cleanly to `"Let's work on proj-a"` and restores visible focus ring to `#chatTextarea` (`isBody: false`, `focusin` 57ms after header trigger unmount). |
| `AJ-06` | `12-zh-git-commit-focus.png` | `zh-CN` Light `1440×900` `110%` | Committing staged `stage.txt` (`"已提交 c4c2c62。"`) closes commit drawer and returns focus to `changes-commit-toggle` (`isBody: false`). |
| `AJ-07` | `09-en-fork-badge-narrow.png` | `en-US` Dark `1280×720` `110%` | With Search right dock open beside a forked worktree chat, `[data-ui="session-fork-worktree-badge"]` renders full distinguishing branch tail `"tidy-knight"` (`116.4px × 22.1px`, `title` / `aria-label` = full `opencorvus/fork-tidy-knight`). |
