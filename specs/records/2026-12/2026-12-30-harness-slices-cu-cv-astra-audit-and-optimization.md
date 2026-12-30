# Round 31 Harness Audit & Optimization Plan (Slices CU & CV)

- **Status**: Completed
- **Date**: 2026-12-30
- **Branch / Base HEAD**: `main` @ `c75ab1f368ad270df2658a5c9bee6696ec73fd13` (launched right after Round 30 `535840f72`; concurrent sibling commit `c75ab1f36` landed overlay fixes while audits ran, leaving `packages/opencorvus` identical; all 11 findings re-verified against live `HEAD` `c75ab1f36`)
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice CU (Backend: Continuous Goals & Compaction Convergence, Scheduled Automations & Lease Recovery, Evolution/RSI & Mailbox/SSE Coherence, Squads/Skills/MCP/Hooks Lifecycle, ACP & Workspace/LSP/Worktree/OpenAPI 3.1.1) & Slice CV (Desktop Web UI, Visible Headed Chrome, EN/ZH, Light/Dark, `1440×900` & `1024×760` at `100%`/`150%`)

---

## Recall

### 1. User Request & Goal
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

Run two fresh, strictly read-only Astra real-machine audits (**Slice CU** backend on ports `19891`/`19893`/`19895` and **Slice CV** desktop Web UI on ports `19892`/`19894` against byte-verified `main-to0Lio8i.js`), manually inspect every finding and every key defect screenshot against live `HEAD`, perform horizontal root-cause audits (especially `CU-01` Continuous Goal usage attribution across Chat, Task Orchestrator/Workers, and crash-recovered Missions; `CU-02` global `mailbox.acknowledged` wire-schema alignment across single/batch operations; `CU-03` paused-automation provider-removal diagnostics; `CU-04` declarative HTTP hook failure transport classification; and all 7 UI fixes `CV-01`..`CV-07`), implement single-source fixes + focused positive contract tests, regenerate clean-`HEAD` OpenAPI/SDK/API docs if any contract schema changes, verify all UI fixes visually in visible headed Chrome across locales/themes/zooms, pass all repository gates, and commit & push cleanly to `origin/main`.

### 2. Hard Constraints & Workspace State
- Work directly in `D:\myhexin-local\opencorvus` on branch `main`; never create unauthorized branches or worktrees; never run `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- Preserve all 8 pre-existing concurrent sibling dirty entries untouched:
  - `M packages/channel-runtime/src/adapters/matrix.ts` (never edit)
  - `M packages/opencorvus/src/server/routes/experimental.ts` (never edit)
  - `M packages/opencorvus/src/server/routes/vcs.ts` (never edit)
  - `M packages/overlay/src/i18n/en-US.json` (hunk-isolated via blob-hash staging)
  - `M packages/overlay/src/i18n/zh-CN.json` (hunk-isolated via blob-hash staging)
  - `M specs/README.md` (hunk-isolated via blob-hash staging)
  - `M specs/records/2026-12/README.md` (hunk-isolated via blob-hash staging)
  - `?? .json` (never touch)
- Single-source root-cause fixes only; zero fallbacks, legacy compatibility layers, shadow state, synthetic messages, or non-streaming LLM calls.
- Positive contract tests only; zero negative-only tests; zero UI automated tests.
- UI verification strictly via visible headed Chrome (`headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`, isolated ports `19896`/`19897`) plus manual high-resolution visual inspection of every verification screenshot.

### 3. Astra Audit Evidence Summary
- **Slice CU (Backend)**:
  - Report: `scratch/slice-cu/final-report.md` & `scratch/slice-cu/teardown.json` (exit 0, 32m10s).
  - Real-machine coverage: **177 streaming / 0 non-streaming LLM calls**, **543 completed HTTP exchanges** across 129 OpenAPI operations (**535 passed**, 2 streams with 6 invalid mailbox ack frames -> `CU-02`), 40/40 RSI operations, real local Streamable HTTP MCP server, 95 declarative hook executions, real stdio ACP JSON-RPC session, SQLite `PRAGMA integrity_check = ok` / 0 FK violations, 0 surviving owned processes, 0 listeners on `19891`/`19893`/`19895`, 0 audit repo writes.
  - Confirmed findings: **4 `[CLEAN]`** — `CU-01` (P1), `CU-02` (P2), `CU-03` (P3), `CU-04` (P3).
- **Slice CV (Desktop Web UI)**:
  - Report: `scratch/slice-cv/final-report.md`, `scratch/slice-cv/screenshots-index.md`, `scratch/slice-cv/teardown.json` (exit 0, 38m21s).
  - Real-machine coverage: **323 visually inspected full-page PNG screenshots** across EN/ZH, Light/Dark, `1440×900` (`100%`/`110%`) & `1024×760` (`100%`/`150%`/`160%`, verified `--ui-scale` `1.000 -> 1.500`), exact byte-verified `main-to0Lio8i.js` (6,164,876 bytes), **54 streaming / 0 non-streaming LLM calls**, 0 uncaught `pageerror`, 0 surviving processes or listeners on `19892`/`19894`, 0 audit repo writes.
  - All 12 key defect screenshots (`288-selfen.png`, `299-sameisolated.png`, `291-sheetsearch.png`, `296-slidefind.png`, `290-endock.png`, `272-docksheet.png`, `155-diskfind.png`, `081-terminal.png`, `083-termfind.png`, `077-retrying.png`, `230-archivelist.png`, `234-archopen.png`) manually inspected at high resolution.
  - Confirmed findings: **7** — `CV-01` (P2, shared i18n), `CV-02` (P2, `[CLEAN]`), `CV-03` (P2, `[CLEAN]`), `CV-04` (P3, `[CLEAN]`), `CV-05` (P3, `[CLEAN]`), `CV-06` (P3, shared i18n), `CV-07` (P3, shared i18n). None overlap sibling dirty source files or sibling i18n hunks.

### 4. Read Sources & Horizontal Root-Cause Audits
- **Backend**: `specs/current/architecture/continuous-goal.md`, `continuous-goal/store.ts`, `continuous-goal/projection.ts`, `continuous-goal/controller.ts`, `session/llm.ts`, `session/prompt-assembler.ts`, `task-api/messages.ts`, `task-api/task-root-message.ts`, `mission/process-recovery.ts`, `engine/task-session-lineage.ts`, `engine/mailbox.ts`, `engine/mailbox-event.ts`, `engine/model.ts`, `config/automation-model-dependencies.ts`, `provider/removal.ts`, `hooks/execution.ts`, `hooks/index.ts`, `session/loop-compaction-control.ts`, `server/error.ts`, `llm/activity-policy.ts`, `session/processor-provider-step.ts`.
  - Horizontal audit of `CU-01`: `continuous-goal/store.ts:398-470` (`shouldAttributeUsageToInactiveGoal`) and `completedTurnContinuousGoalID` (`store.ts:201-297`) queried `MessageTable` only on `goal.sessionID`. For Task goals, `task-root-message.ts` moves user/goal-controller inputs from the Task root (`goal.sessionID`) into the Task's `orchestrator` session, leaving `goal.sessionID` empty so EVERY final budgeted Task turn (where `project()` immediately marks `status = "budget_limited"` upon turn admission) returned `false` and recorded `tokensUsed = 0`. For Mission recovery, `mission/process-recovery.ts:350-373` emits an `OpenCorvus runtime recovery` user message whose `extra.wake_reason.source === "mission.process_recovery"` references `interruptedAssistantMessageIDs`; `shouldAttributeUsageToInactiveGoal` rejected it because `author !== "goal-controller"`. The fix resolves governing input lineage cleanly across Task root/orchestrator, chained continuations/steers (`resolveGoalTurnRecoveryMessageID`), and transitive `mission.process_recovery` wakes while preserving the strict post-pause/post-block/post-budget manual-user-message boundary.
  - Horizontal audit of `CU-04`: checked all consumers of `DeclarativeHookBlockedError` and `causeClass` (`hooks/index.ts`, `hooks/execution.ts`, `session/loop-compaction-control.ts`, `continuous-goal/controller.ts`, `scheduler/event-service.ts`, `session/tool-failure-cause.ts`, `server/error.ts`). `server/error.ts` uses `namedErrorResponse("DeclarativeHookBlockedError")` (dynamic schema check via `docs:check -- --treeish HEAD` will confirm if OpenAPI needs sync).
- **Overlay**: `services/browser-preview.ts`, `components/BrowserPreviewPanel.stage.tsx`, `components/BrowserPreviewPanel.core.ts`, `components/BrowserPreviewPanel.controls.ts`, `components/BrowserPreviewPanel.tsx`, `app/dock.ts`, `components/App.chat-title.tsx`, `components/interactive-artifact/SpreadsheetArtifact.tsx`, `styles/surfaces/messages.09-maps-notebooks.css`, `components/FileEditorPane.comparison.tsx`, `components/DiffView.tsx`, `components/ui/Dialog.tsx`, `components/ui/Dialog.types.ts`, `components/interactive-artifact/TerminalArtifact.tsx`, `styles/surfaces/messages.10-dashboard-timeline-network.css`, `components/ConversationCard.tsx`, `components/App.tsx`, `services/event-policy.ts`, `i18n/en-US.json`, `i18n/zh-CN.json`.

---

## Verified Findings & Single-Source Fix Plan

### Backend Fixes (Slice CU)

1. **`CU-01` (P1 · Lifecycle · `[CLEAN]`) — Final Task turn & recovered Mission reply lose Continuous Goal usage attribution**
   - **Root cause**: `continuous-goal/store.ts:398-470` (`shouldAttributeUsageToInactiveGoal`) queries `MessageTable` only on `goal.sessionID` (empty for Task goals after `task-root-message.ts` moves messages to the Orchestrator session) and ignores `mission.process_recovery` wake messages and chained continuation/steer messages (`resolveGoalTurnRecoveryMessageID`).
   - **Fix**:
     - Unify governing-session input lookup in `continuous-goal/store.ts` so Task goals inspect the Task root + `orchestrator` session lineage (ignoring worker-only delegated prompts), and Chat/Mission goals inspect `goal.sessionID`.
     - Attribute inactive `budget_limited` usage when the governing latest user input is (a) a `goal-controller` wake for `goal.id`, (b) a chained continuation/steer matched by `resolveGoalTurnRecoveryMessageID`, or (c) a `mission.process_recovery` wake whose `interruptedAssistantMessageIDs` trace back (transitively across repeated crashes) to an admitted `goal-controller` turn or pre-limit turn of `goal.id`.
     - Apply the same governing-session and recovery-lineage resolution in `completedTurnContinuousGoalID` while keeping post-pause/post-block/post-limit manual user turns strictly unattributed.

2. **`CU-02` (P2 · Contract · `[CLEAN]`) — Global mailbox acknowledgements emit 3 incompatible wire shapes vs OpenAPI `Event.mailbox.acknowledged`**
   - **Root cause**: `engine/mailbox.ts:655-666, 684-691, 713-720` hand-constructs non-conforming `GlobalBus` payloads (`{ messageID, action, eventID }`, `{ action, changedCount }`, `{ action, messageIDs, changedCount }`) instead of projecting each committed acknowledgement event through `projectMailboxAcknowledgementPayload` (`{ taskID, messageID, action, summary }`).
   - **Fix**: Add one shared `publishMailboxAcknowledgements(events)` helper in `engine/mailbox.ts` that projects every committed acknowledgement row via `projectMailboxAcknowledgementPayload` and emits canonical `Event.MailboxAcknowledged` payloads on `GlobalBus` after transaction commit across `acknowledgeMailboxItem`, `acknowledgeAllMailboxItemsRead`, and `deleteMailboxItems`, keeping HTTP receipts unchanged.

3. **`CU-03` (P3 · Contradiction · `[CLEAN]`) — `ProviderInUseByAutomationError` advises pausing already-paused automations**
   - **Root cause**: `config/automation-model-dependencies.ts` and `provider/removal.ts` enforce the invariant across both active and paused non-tombstoned automations, yet hardcode `"while active scheduled automation(s) ... Pause, update, or delete those automations first."`.
   - **Fix**: Include `status` (`"active" | "paused"`) in `activeAutomationModelBindings()` and derive all 3 error messages (`config transition`, `auth disconnect`, `provider removal`) from one shared `formatProviderInUseByAutomationMessage()` helper that accurately distinguishes active/paused bindings and advises updating model bindings or deleting those automations (never advising an ineffective pause).

4. **`CU-04` (P3 · Legacy Debt · `[CLEAN]`) — Failed HTTP declarative hook is misclassified as `causeClass: "command"`**
   - **Root cause**: `hooks/execution.ts:206-219` maps non-policy HTTP failures to `{ exitCode: 1 }` and `hooks/index.ts:588-615` maps all non-`2` failures to `causeClass: "command"` regardless of hook transport.
   - **Fix**: Carry `transport: "http" | "command"` and optional finite integer `httpStatus` on `HookExecutionResult` (`hooks/execution.ts`); add `"http"` to `DeclarativeHookBlockCauseClass` and optional sanitized `httpStatus` to `DeclarativeHookBlockedError` / `toObject()` (`hooks/index.ts`, with no raw response bodies, URLs, commands, or private headers); recognize `"http"` in `session/loop-compaction-control.ts` reconstruction.

### Desktop Web UI Fixes (Slice CV)

5. **`CV-01` (P2 · Contradiction · shared i18n) — Self-origin browser card recommends Isolated browser which rejects the same URL and cites an "external-browser button"**
   - **Root cause**: `services/browser-preview.ts:62` returns `browser_preview.web.self_origin_body` advising Isolated/Real browser even in `webEmbedHostMode()` where `BrowserPreviewPanel.core.ts:461-465` blocks same-origin navigation in live mode and emits `browser_preview.address.use_external` ("external-browser button") without a direct action button.
   - **Fix**: Pass `webEmbedHostMode` into `webCardReasonMessageKey` (selecting a web-accurate self-origin message when `webEmbedHostMode` is true); update `browser_preview.address.use_external` to reference `"Open in new tab"` / `"在新标签页打开"` and render an inline `"Open in new tab"` button right inside the `use_external` guidance bar in `BrowserPreviewPanel.tsx`.

6. **`CV-02` (P2 · Focus & Keyboard · `[CLEAN]`) — `Ctrl+F` inside a docked workbook or slide deck hijacks focus to "Find in conversation"**
   - **Root cause**: `components/App.chat-title.tsx:171-181` binds a global `window` `Ctrl+F` hotkey without checking whether focus is inside the right dock (`.right-dock`), an expanded artifact workspace (`[data-artifact-workspace]:popover-open`), Space, or Evolution.
   - **Fix**: Add a single-source pure scope check `shouldHandleConversationFindShortcut(target, activeElement)` in `utils/conversation-find-scope.ts`, guard `App.chat-title.tsx` with it so `Find in conversation` only activates when focus is outside independent dock/workspace surfaces, and ensure unhandled `Ctrl+F` inside docked artifact tabs (`app/dock.ts`) does not escape into conversation search.

7. **`CV-03` (P2 · Visual & Layout · `[CLEAN]`) — Right dock truncates the spreadsheet CSV formula-loss warning**
   - **Root cause**: `styles/surfaces/messages.09-maps-notebooks.css:464-469` sets `white-space: nowrap; overflow: hidden; text-overflow: ellipsis;` on `.right-dock-body .msg-artifact-spreadsheet__note`.
   - **Fix**: Remove single-line truncation on `.right-dock-body .msg-artifact-spreadsheet__note` (`flex: 0 0 auto; white-space: normal; overflow-wrap: anywhere;`) so the complete CSV formula-loss disclosure wraps naturally above the flexible spreadsheet grid in both EN and ZH.

8. **`CV-04` (P3 · Focus & Keyboard · `[CLEAN]`) — Compare with disk dialog advertises `Ctrl+F` but initial focus (`Disk → Draft` / footer) is outside `<TextDiffView>`'s keydown handler**
   - **Root cause**: `FileEditorPane.comparison.tsx` renders the mode `SegmentedControl` and footer outside `<TextDiffView>`, while `DiffView.tsx:205-213` only listens on its inner `<section>`.
   - **Fix**: Add optional `onKeyDown` forwarding to `Dialog` (`Dialog.types.ts`, `Dialog.tsx`), expose optional `onRegisterFind` on `TextDiffView` (`DiffView.tsx`), and wire `FileEditorPane.comparison.tsx` so `Ctrl/Cmd+F` from anywhere inside the comparison dialog opens/focuses the single version-reader Find handler (respecting topmost reader Find when already open).

9. **`CV-05` (P3 · Visual & Layout · `[CLEAN]`) — Rounded `.msg-artifact-terminal__viewport` clips the first terminal character at 150% zoom**
   - **Root cause**: `TerminalArtifact.tsx:297-301` and `styles/surfaces/messages.10-dashboard-timeline-network.css:499-506` place `border-radius: var(--oc-radius-sm); overflow: hidden;` directly on the xterm mount element with zero inner inset, clipping the top-left corner of character `(0, 0)`.
   - **Fix**: Wrap `.msg-artifact-terminal__viewport` in an outer rounded padded `.msg-artifact-terminal__frame` (`background: var(--surface-inset); border-radius: var(--oc-radius-sm); overflow: hidden; padding: var(--ui-gap-xs) var(--ui-gap-sm);`) and keep `.msg-artifact-terminal__viewport` unrounded inside it so `FitAddon` measures the exact inset box with zero corner clipping.

10. **`CV-06` (P3 · Localization · shared i18n) — Chinese retry status splices raw English server diagnostics into the localized status sentence**
    - **Root cause**: `processor-provider-step.ts:376` constructs `${event.cls}: backoff ${Math.round(event.backoffMs)}ms; last heartbeat ${lastHeartbeat}` and `ConversationCard.tsx:9-24` appends it verbatim to the localized retry sentence.
    - **Fix**: Add a single-source pure parser/formatter `utils/retry-status.ts` mapping all 9 canonical `ErrorClass` values (`rate_limit`, `request_timeout`, `server_5xx`, `provider_overload`, `network`, `tls`, `stream_protocol`, `first_byte`, `idle`) to localized retry reason summaries while preserving the raw server diagnostic in `title` tooltip metadata (and leaving non-canonical custom provider text verbatim).

11. **`CV-07` (P3 · Fragmentation · shared i18n) — Opening an archived Task labels it a "conversation" with "Restore conversation"**
    - **Root cause**: `components/App.tsx:112, 366-405` distinguishes only Mission vs Conversation, collapsing `item.kind === "task"` into `"conversation"` copy.
    - **Fix**: Add a single-source helper `utils/work-item-copy.ts` (`archivedWorkCopyKeys(kind)`) matching `ArchivePanel.rows.tsx:66`'s `"chat" | "task" | "mission"` kinds, add matching Task i18n keys (`work_ledger.archived_task_readonly`, `work_ledger.restore_task`, `work_ledger.restore_task_error`, `work_ledger.restore_task_error_hint`, `work_ledger.selection_task_error`) in `en-US.json` and `zh-CN.json`, and wire it into `App.tsx`.

---

## Verification Plan

1. **Backend Positive Contract Tests, Typecheck & Clean-HEAD Sync**:
   - New suite `packages/opencorvus/test/round31-slices-cu-cv-remediation.test.ts` covering `CU-01` (1-turn & 2-turn Task final-turn usage attribution, raising turn cap + tightening `tokenBudget` blocking extra admission, `mission.process_recovery` crash-recovery attribution, AND post-budget/post-pause manual human turns staying unattributed), `CU-02` (single read/archive/restore/delete + `read-all` + bulk `DELETE /mailbox` SSE frames strictly matching `MailboxAcknowledgementPayload` / OpenAPI `Event.mailbox.acknowledged`), `CU-03` (paused & active automations producing accurate non-contradictory `ProviderInUseByAutomationError` guidance without advising pause across config patch, provider remove, and auth disconnect), and `CU-04` (HTTP 500 declarative hook producing `causeClass: "http"`, sanitized `httpStatus: 500`, zero raw response body/header leakage, and preserving `"command"`/`"policy"`/`"timeout"`).
   - Run `round31`, `continuous-goal.test.ts`, `mailbox-cross-process.test.ts`, `round24`, `round30`, `packages/opencorvus` `typecheck`, `check:module-topology`, and check `docs:check -- --treeish HEAD`.
2. **Overlay Pure-Logic Unit Tests, Checks & Vite Production Build**:
   - New suite `packages/overlay/test/round31-slices-cv-remediation.test.ts` covering `CV-01` (`webCardReasonMessageKey` in web vs desktop host), `CV-02` (`shouldHandleConversationFindShortcut`), `CV-06` (`formatPendingRetryStatus` across canonical `ErrorClass` values in EN/ZH + custom passthrough), and `CV-07` (`archivedWorkCopyKeys` for `chat`/`task`/`mission` in EN/ZH).
   - Run overlay unit tests, `check:i18n`, `check:css-tokens`, `typecheck`, `build:vite`.
3. **Visible Headed Chrome Visual Verification (`scratch/verify-cv-runner.mjs`)**:
   - Isolated ports `19896`/`19897`, `headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`, 0 non-streaming calls, 0 `pageerror`, 0 surviving listeners.
   - Verify and manually inspect high-resolution screenshots covering ALL 7 UI fixes (`CV-01`..`CV-07`) across EN/ZH, Light/Dark, `1440×900` & `1024×760` (`150%`).
4. **Repo Gates, Merge & Push**:
   - `docs:check -- --treeish HEAD`, `api:routes-check -- --treeish HEAD`, `check:architecture-index`, `check:module-topology`, fetch + merge `origin/main` cleanly, push `origin main`, verify ancestry, preserve all 8 sibling dirty entries.

---

## Delivery Ledger

- **Commits on `main`** (preserving all concurrent sibling dirty files and hunks untouched):
  - `3c9e28229` — `fix(opencorvus): remediate Round 31 Slice CU backend findings (CU-01..CU-04)` (9 files, +1190/-120)
  - `d53ad1768` — `fix(overlay): remediate Round 31 Slice CV desktop Web UI findings (CV-01..CV-07)` (22 files, +440/-50, hunk-isolated `en-US.json` & `zh-CN.json`)
  - Spec & index delivery commit (this commit) — `specs/records/2026-12/2026-12-30-harness-slices-cu-cv-astra-audit-and-optimization.md`, hunk-isolated `specs/README.md` & `specs/records/2026-12/README.md`
- **Backend Verification (`CU-01`..`CU-04`)**:
  - `bun test --cwd packages/opencorvus test/round31-slices-cu-cv-remediation.test.ts` — **5 pass / 0 fail** (60 assertions covering Task final-turn Orchestrator+Worker attribution, post-budget manual-turn isolation, double-crash `mission.process_recovery` attribution, canonical `GlobalBus` `mailbox.acknowledged` wire validation across single/`read-all`/bulk-delete, paused/mixed `ProviderInUseByAutomationError` diagnostics, and `causeClass: "http"` + sanitized `httpStatus` across HTTP 500, HTTP 403 policy, HTTP 200 malformed JSON, and shell command hooks).
  - Targeted regressions: `continuous-goal.test.ts` (`usage references count descendant requests` — pass), `round23-slices-em-eo-remediation.test.ts` (`EM-03 & EM-08` — pass), `round24-slices-ce-cf-remediation.test.ts` (8/8 pass), `round25-co-coherence.test.ts` (`CO-04` — pass), `round41-backend-astra-remediation.test.ts` (3/3 pass), `round45-backend-astra-remediation.test.ts` (3/3 pass).
  - `packages/opencorvus` `typecheck` (`tsc --noEmit`): 0 errors; `check:module-topology`: 2176 modules, 13279 static edges, 0 static cycles, 0 server cycles, 11/11 clean imports; `docs:check -- --treeish HEAD`: ok (487 ops, 29 groups).
- **Overlay Pure-Logic & Build Verification (`CV-01`..`CV-07`)**:
  - `bun test --cwd packages/overlay test/round31-slices-cv-remediation.test.ts test/round30-slices-ct-remediation.test.ts` — **8 pass / 0 fail** (67 assertions).
  - `check:i18n`: ok (2 locales, 6173 top-level keys); `check:css-tokens`: ok (16106 refs, 300 tokens); `packages/overlay` `typecheck`: 0 errors; `build:vite`: built cleanly (`main-BPyzD2z7.js`, 6,168,792 bytes).
- **Visible Headed Chrome Real-Machine Visual Verification (`CV-01`..`CV-07`)**:
  - Runner: `scratch/verify-cv-runner.mjs` (Node.js Playwright, `headless: false`, `--force-device-scale-factor=1`, isolated ports `19896`/`19897`, exact byte-verified `servedBundle === distBundle === ./assets/main-BPyzD2z7.js`, 17 streaming / 0 non-streaming LLM calls, 0 uncaught `pageerror`, 0 surviving listeners).
  - All **11/11** full-viewport screenshots manually visually inspected at high resolution:
    - `01-cv01-self-origin-en-light.png` & `02-cv01-use-external-en-light.png` & `03-cv01-use-external-zh-dark-150.png` (`CV-01`: web-accurate self-origin card + `use_external` guidance bar with inline `Open in new tab` / `在新标签页打开` button across EN Light `1440×900` and ZH Dark `1024×760` `150%`)
    - `04-cv02-cv03-docked-sheet-en-light.png` & `05-cv03-docked-sheet-zh-dark.png` & `06-cv02-docked-slides-zh-dark.png` (`CV-02` & `CV-03`: full wrapped 2-line CSV formula-loss disclosure in EN Light and ZH Dark, zero horizontal truncation, `Ctrl+F` scoped inside docked Spreadsheet & Presentation while remaining functional in Conversation)
    - `07-cv05-terminal-150-en-light.png` (`CV-05`: `.msg-artifact-terminal__frame` inset padding with unrounded inner viewport at `1024×760` `150%` zoom, `$` at `(0, 0)` unclipped, terminal search `1 of 1 highlighted`)
    - `08-cv04-compare-disk-ctrlf-en-dark.png` (`CV-04`: `Ctrl+F` from initial `Disk → Draft` focus inside Compare with disk immediately opens `Find in version text` and highlights `FIND_TARGET_CV04`)
    - `09-cv06-retry-status-zh-light.png` (`CV-06`: Chinese retry status renders `等待重试 (#1) · 将在 ... 重试 · 提供商服务器错误 (5xx)` with raw host diagnostic preserved in `data-retry-diagnostic`, zero raw English splice)
    - `10-cv07-archived-task-zh-light.png` & `11-cv07-archived-task-en-dark.png` (`CV-07`: archived Task banner renders `此任务已归档...` / `恢复任务` in ZH and `This Task is archived...` / `Restore Task` in EN)
