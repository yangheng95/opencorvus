# Round 28 Harness Audit & Optimization Plan (Slices CO & CP)

- **Status**: Completed
- **Date**: 2026-12-30
- **Branch / Base HEAD**: `main` @ `1ff20fd048c978bc1a5cc3c92cf33ff2de14cb78`
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice CO (Backend, CLI, ACP, OpenAPI, Cold Restart) & Slice CP (Desktop Web UI, Visible Headed Chrome, EN/ZH, Light/Dark, `1440×900` & `1024×760` at `100%`/`150%`)

---

## Recall

### 1. User Request & Goal
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

Run two adversarial, strictly read-only Astra real-machine audits (**Slice CO** backend and **Slice CP** desktop Web UI), inspect every finding and every defect screenshot against live `HEAD`, design single-source root-cause fixes (including horizontal scheduling/recovery audit for `CO-03`), implement fixes + focused positive contract tests, synchronize OpenAPI/JS SDK/bilingual docs, verify UI visually in visible headed Chrome across locales/themes/zooms, pass all repository gates, and commit & push cleanly to `origin/main`.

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
- UI verification strictly via visible headed Chrome (`headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`, isolated ports `19866`/`19867`) plus manual high-resolution visual inspection of every verification screenshot.

### 3. Astra Audit Evidence Summary
- **Slice CO (Backend)**:
  - Report: `scratch/slice-co/final-report.md` (exit 0, 25m04s).
  - Real-machine coverage: **285 streaming / 0 non-streaming LLM calls**, **503 HTTP exchanges** across 102 documented operations, 39 CLI invocations, ACP session, **3 cold restarts** on the same SQLite DB (`PRAGMA integrity_check = ok`, 0 FK violations), 0 surviving processes or listeners on `19861`/`19863`/`19865`, 0 repo writes.
  - Findings: **7 confirmed, all 7 `[CLEAN]`** — `CO-01` (P1), `CO-02` (P2), `CO-03` (P2), `CO-04` (P2), `CO-05` (P2), `CO-06` (P3), `CO-07` (P3).
- **Slice CP (Desktop Web UI)**:
  - Report: `scratch/slice-cp/final-report.md` & `scratch/slice-cp/teardown.json` (exit 0, 41m42s).
  - Real-machine coverage: **232 visually inspected screenshots** across `en-US`/`zh-CN`, Light/Dark, `1440×900` & `1024×760` (`100%` & `150%`), **117 streaming / 0 non-streaming LLM calls**, byte-verified served bundles, 0 surviving processes or listeners on `19862`/`19864`, 0 repo writes.
  - All 14 key defect screenshots (`100-failed-write.png`, `222-reproduction.png`, `113-covered.png`, `114-uncov.png`, `156-overlap-recheck.png`, `211-guard.png`, `212-tab-guard.png`, `213-mode.png`, `148-running-close.png`, `135-replace-md.png`, `136-find-tab.png`, `137-find.png`, `229-errors.png`, `232-errors-zh.png`) manually inspected at high resolution.
  - Findings: **7 confirmed** — `CP-01` (P1, same root cause as `CO-01`), `CP-02` (P2, `[CLEAN]`), `CP-03` (P2, `[CLEAN]`), `CP-04` (P3, `[CLEAN]`), `CP-05` (P3, `[OVERLAPS_DIRTY]` on shared `en-US.json`/`zh-CN.json` — hunk-isolatable), `CP-06` (P3, `[CLEAN]`), `CP-07` (P3, `[CLEAN]`).

### 4. Read Sources & Repo-Wide Search Verification
- Backend: `file/read.ts`, `file/contracts.ts`, `file/paths.ts`, `file/index.ts`, `tool/write.ts`, `tool/edit.ts`, `tool/apply_patch.ts`, `tool/surface-resolver.ts`, `session/llm.ts`, `session/loop.ts`, `session/loop-turn.ts`, `runtime/turn-budget.ts`, `question/publication.ts`, `question/pending-lifecycle.ts`, `question/index.ts`, `session/question-continuation.ts`, `session/permission-continuation.ts`, `session/interrupted-assistant-recovery.ts`, `session/assistant-commits.ts`, `session/reply-boundary.ts`, `session/message-row-writers.ts`, `session/tool-failure-cause.ts`, `session/turn-admission.ts`, `session/inbox-runner.ts`, `mission/process-recovery.ts`, `mission/process-recovery-facts.ts`, `mission/execution-closure.ts`, `mission/execution-wake-admission.ts`, `mission/execution-close-effects.ts`, `mission/session.ts`, `engine/interaction.ts`, `engine/host-recovery.ts`, `engine/task-root-ingress-scan.ts`, `engine/task-root-ingress-reducer.ts`, `engine/task-ingress-evidence.ts`, `engine/task-root-fact-store.ts`, `engine/task-scope.ts`, `server/routes/session/shared.ts`, `server/routes/session/messages.ts`, `server/routes/session/lifecycle.ts`, `server/routes/orchestrator-reads.ts`, `server/routes/gateway.ts`, `server/task-create-preflight.ts`, `server/error-handler.ts`, `quicknote/service.ts`, `memory/search-text.ts`, plus existing tests (`file-attachment-editability.test.ts`, `engine-interaction-recovery.test.ts`, `harness-slices-em-em2-remediation.test.ts`, `question-publication-projection.test.ts`, `question-process-recovery.test.ts`).
- Overlay: `BrowserExtensionInstallPrompt.tsx`, `ui/RailNoticeCard.tsx`, `styles/surfaces/conn-banner.css`, `styles/surfaces/workspace.01-foundation.css`, `styles/surfaces/workspace.04-dock-foundation.css`, `utils/tool.failure.ts`, `utils/tool.details.ts`, `components/MissionCreateDialog.tsx`, `components/mission-create-model.tsx`, `components/terminal/panel.ts`, `components/terminal/pane-session.ts`, `services/terminal-close-confirm.ts`, `components/FileEditorPane.tsx`, `components/ui/editor-core.tsx`, `styles/surfaces/markdown.css`, `styles/surfaces/workspace.02-editor-shell.css`, `styles/surfaces/workspace.03b-editor-code.css`, `components/settings/scheduled-automations/AutomationEditor.tsx`, `components/settings/scheduled-automations/draft.ts`, `i18n/en-US.json`, `i18n/zh-CN.json`.

---

## Verified Findings & Single-Source Fix Plan

### Backend Fixes (Slices CO + CP-01/CP-03)

1. **`CO-01` / `CP-01` (P1 · Lifecycle · `[CLEAN]`) — Creating new files fails across `write`, `edit`, and `apply_patch` with `Cannot edit read-only file`**
   - **Root cause**: `file/read.ts` (`isTargetWritable` / `assertEditableTarget`) collapses `ENOENT` (missing target) to `false`, causing `assertEditableTarget` to throw `FileInvalidPathError: Cannot edit read-only file` before creation branches run in `tool/write.ts`, `tool/edit.ts`, and `tool/apply_patch.ts`.
   - **Fix**:
     - Extend `isTargetWritable(target, existingStat?, options?: { allowMissing?: boolean })` and `assertEditableTarget(file, physical?, options?: { allowMissing?: boolean })` in `packages/opencorvus/src/file/read.ts`:
       - Reject managed attachment store targets first (`reason: "managed_attachment"`).
       - On `stat(target)` failure: return `options?.allowMissing === true` for `ENOENT`, `false` for `EACCES`/`EPERM`, and rethrow other errors.
       - Existing files still enforce `(Number(info.mode) & 0o222) !== 0` and `fs.promises.access(target, fs.constants.W_OK)`.
     - Callers:
       - `file/index.ts` (`File.writeText`): keeps default `{ allowMissing: false }` (existing files only).
       - `tool/write.ts`: `{ allowMissing: expected === undefined }` (create or overwrite when no `expectedAttachmentUrl`; existing read-only files are still rejected).
       - `tool/edit.ts`: `{ allowMissing: hunks.length === 1 && hunks[0]!.oldString === "" }` (only empty-`oldString` creation admits missing leaf).
       - `tool/apply_patch.ts`: track `createTargets` (`add` paths + non-case-only `move` destinations) and pass `{ allowMissing: createTargets.has(key) }`.

2. **`CO-02` (P2 · Contradiction · `[CLEAN]`) — Model with `capabilities.toolcall: false` still receives tool declarations and executes tool calls**
   - **Root cause**: `tool/surface-resolver.ts` (`projectExecutionToolIDs` / `resolveToolSurface`) and `session/llm.ts` (`LLM.resolveTools` / `LLM.stream`) ignore `model.capabilities.toolcall`, sending all 22 tools to text-only models.
   - **Fix**:
     - In `tool/surface-resolver.ts`: return `[]` in `projectExecutionToolIDs` and return `{}` (with surface state registered) in `resolveToolSurface` when `!input.model.capabilities.toolcall`.
     - In `runtime/turn-budget.ts` (`structuredOutputReservation`): when `format?.type === "json_schema"` and `!model.capabilities.toolcall`, throw a typed `Message.StructuredOutputPayloadError` before making any provider request.
     - In `session/llm.ts`: gate `LLM.resolveTools` on `input.model?.capabilities.toolcall !== false`, gate `LLM.stream` `tools` on `input.model.capabilities.toolcall`, and omit `toolChoice` when `toolKeys.length === 0`.

3. **`CO-03` (P2 · Fragmentation · `[CLEAN]`) — Cold restart abandons pending Mission and Task `question` tool calls while keeping standalone Assistant questions recoverable**
   - **Horizontal Recovery Audit**:
     - All 3 owners (`assistant` standalone, `mission`, `task` orchestrator/sessions) invoke `question` tool (`tool = 'question'`, non-A2A) and persist identical `question.asked` outbox rows + unsettled `ToolPartRequestTable` rows + unfinished assistant messages.
     - Standalone already survives cold restart via `recoverableStandaloneToolQuestions`, `settledUnfinishedStandaloneToolQuestions`, `Question.state()`, `interrupted-assistant-recovery.ts`, and `session/question-continuation.ts`.
     - Mission lost pending questions because `publication.ts` excluded `kind = 'mission'`, `interrupted-assistant-recovery.ts` gated recovery on `!taskID && session.kind !== "mission"`, `mission/process-recovery.ts` unconditionally terminalized trailing incomplete assistants, and `question-continuation.ts` returned `"unresumable"` for Mission sessions.
     - Task lost pending questions because `engine/interaction.ts` explicitly abandoned non-A2A tool-bound questions, `interrupted-assistant-recovery.ts` failed the `ToolPart`, `task-root-ingress-scan.ts` released/re-activated without holding `waiting`, and `question-continuation.ts` returned `"unresumable"` for Task sessions.
   - **Unified Single-Source Fix**:
     - `question/publication.ts`: generalize to `recoverableToolQuestions`, `settledUnfinishedToolQuestions`, `isRecoverableToolQuestion`, `hasSettledUnfinishedToolQuestion`, `hasUndecidedToolQuestionWait` covering active Standalone, Mission (latest closure `'mission.execution.opened'`, not archived/deleted/pending-delete), and Task (executable via `taskExecutionEligible`, not stopping/deleted) sessions while still excluding `que_agent_coordination_*` and non-`question` tools (`analyze_intent`, `panel/handoff`).
     - `question/pending-lifecycle.ts` & `question/index.ts`: restore all recoverable tool questions across owners on `state()` init preserving exact original deadlines, preserve recoverable tool questions on instance dispose, trigger `resumeQuestion` on post-restart reply/reject/deadline expiry, and generalize `recoverToolQuestions()`.
     - `session/interrupted-assistant-recovery.ts`: protect recoverable and settled-unfinished `question` tool calls for non-cancelled sessions across Standalone, Mission, and Task (only failing/abandoning when `options?.cancelled` is set or the question is non-recoverable).
     - `mission/process-recovery.ts` & `mission/execution-close-effects.ts`: when a Mission's trailing incomplete assistant is waiting on undecided recoverable tool questions (and no `persistedWake`), restore them and leave the Mission waiting cleanly without creating a synthetic `mission.process_recovery` wake; if already settled-unfinished, trigger `resumeQuestion`; on explicit Mission close (`mission.abort`/`archive`/`delete`), cancel pending questions even if `SessionPromptOwner` is absent.
     - `engine/interaction.ts`: in `reconcileRecoveredPendingWaiters`, retain and restore non-A2A tool-bound questions that satisfy `isRecoverableToolQuestion` or `hasSettledUnfinishedToolQuestion`; continue abandoning orphaned/non-recoverable tool-bound questions (preserving `harness-slices-em-em2-remediation.test.ts`).
     - `engine/task-ingress-evidence.ts`, `engine/task-root-ingress-reducer.ts`, `engine/task-root-ingress-scan.ts`: associate pending/settled `question` `ToolPart` IDs with their `InteractionFact` so undecided recovered Task Orchestrator `question` tool calls reduce to `{ state: "waiting", interactionID, resumeAt }` (never `reconcile_required`), and settled-unfinished `question` tool calls run `resumeQuestion` before reduction so no race window exists.
     - `session/question-continuation.ts`: handle all 3 owners cleanly:
       - **Standalone**: settle `ToolPart`, complete recovered assistant, hand off `resumeLoop`.
       - **Mission**: verify Mission closure is `"opened"`, acquire prompt under Mission `ownerPreflight` + `ownerLifecycle`, settle `ToolPart`, complete recovered assistant, hand off `resumeLoop`.
       - **Task Orchestrator** (`activationID !== undefined`): verify Task is still executable and not stopping, settle `ToolPart` with `withImmediateParkToolResultControl(formatted.metadata)` (clean `boundary: "wait"` turn receipt without falsely resolving ingress or consuming a semantic turn), complete recovered assistant under accepted-activity settlement, and signal `requestTaskControlScanInBackground(taskID)` so `TaskControlDriver` activates the successor turn with `predecessorID = assistant.id`.
       - **Non-activation Task sessions**: settle `ToolPart`, complete recovered assistant, and hand off `resumeLoop` when no detached projected runtime reconstruction blocks it.
     - `session/turn-admission.ts`, `session/inbox-runner.ts`, `server/routes/session/execution-replay.ts`: use unified `hasUndecidedToolQuestionWait` so Mission/Standalone sessions waiting on a recovered question never drain queued inbox items ahead of the decision.

4. **`CO-04` (P2 · Contract · `[CLEAN]`) — `POST /session/:sessionID/summarize` omits `ContextOverflowError` from OpenAPI `502` response union**
   - **Fix**: Define a single shared `CompactionUpstreamErrorSchemas` array containing `CompactionSummaryInvalidError`, `CompactionContinuationMissingError`, `ContextOverflowError`, and `APIError` in `packages/opencorvus/src/server/routes/session/messages.ts` and bind it to the `502` response schema.

5. **`CO-05` (P2 · Contract · `[CLEAN]`) — `POST /task` omits `OwnedPromptControllersError` from OpenAPI `409` response union**
   - **Fix**: Export `TASK_CREATE_DIRECTORY_CONFLICT_ERRORS = ["OwnedPromptControllersError"] as const` from `packages/opencorvus/src/server/task-create-preflight.ts` and include it in both `packages/opencorvus/src/server/routes/orchestrator-reads.ts` (`POST /task`) and `packages/opencorvus/src/server/routes/gateway.ts`.

6. **`CO-06` (P3 · Contract · `[CLEAN]`) — `x-opencorvus-compaction-request` header undocumented on `POST /session/:sessionID/summarize` and `POST /session/:sessionID/abort`**
   - **Fix**: Export shared `CompactionRequestHeaderSchema` from `packages/opencorvus/src/server/routes/session/shared.ts` and register `validator("header", CompactionRequestHeaderSchema)` on both `POST /:sessionID/summarize` (`messages.ts`) and `POST /:sessionID/abort` (`lifecycle.ts`) while retaining `readCompactionRequestHeader` validation semantics.

7. **`CO-07` (P3 · Fragmentation · `[CLEAN]`) — QuickNote search misses canonically equivalent NFC/NFD accented text**
   - **Fix**: Normalize query and candidate fields with `.normalize("NFC")` before `unicodeSimpleCaseFold(...)` in `packages/opencorvus/src/quicknote/service.ts` (`listNotes`), preserving verbatim `content` and `summary`.

8. **`CP-03` (P2 · Localization · `[CLEAN]` — Backend + Overlay)**
   - **Backend**: Add optional `reason: z.enum(["read_only", "managed_attachment"]).optional()` to `File.InvalidPathError` (`file/contracts.ts`, `file/paths.ts`) and emit `reason: "read_only"` / `reason: "managed_attachment"` from `file/read.ts` (`readOnlyFile` / `assertEditableTarget`), keeping exact existing English diagnostic messages for compatibility and technical details.
   - **Overlay**: Map `FileInvalidPathError` with `reason === "read_only"` or `"managed_attachment"` in `packages/overlay/src/utils/tool.failure.ts` to localized `tool.file_read_only` / `tool.file_read_only_hint` and `tool.file_managed_attachment` / `tool.file_managed_attachment_hint` in `en-US.json` and `zh-CN.json`, retaining file paths as data and verbatim error details in the expandable technical diagnostic trace.

### Overlay UI Fixes (Slice CP)

9. **`CP-02` (P2 · Visual & Layout · `[CLEAN]`) — Floating Real browser notice covers editor diagnostics and Go to Line at 1024×760 150% zoom**
   - **Fix**: Extend the collapsed-rail notice bottom clearance rule in `packages/overlay/src/styles/surfaces/conn-banner.css` to include `.workspace-main:is([data-right-dock-expanded="true"], [data-right-dock-compact-single="true"]) .right-dock[data-open="true"]` so full-width and zoom-collapsed right docks reserve `--rail-notice-tray-clearance` cleanly above the floating capsule.

10. **`CP-04` (P3 · Focus & Keyboard · `[CLEAN]`) — `Tab` from unsaved Mission leave warning enters the Draft/Start now mode toggle**
    - **Fix**: In `packages/overlay/src/components/MissionCreateDialog.tsx` and `mission-create-model.tsx`, wrap the form fields below the leave warning `<Feedback>` in an `inert={leaving() || undefined}` container, link the feedback via `aria-describedby`, and move focus directly to the `Keep editing` footer button when `requestLeave` enters the warning state so `Tab` stays scoped to the leave decision and `Keep editing` / `Escape` restores the prior focused control.

11. **`CP-05` (P3 · Contradiction · `[OVERLAPS_DIRTY]` on i18n) — Split terminal pane close warning says the whole tab will close**
    - **Fix**: Add `scope?: "tab" | "pane" | "session"` (defaulting `"pane"` when `paneIndex !== undefined`, `"tab"` otherwise) in `packages/overlay/src/services/terminal-close-confirm.ts`, pass explicit `scope: "pane"` in `panel.ts` and `scope: "session"` in `pane-session.ts`, and localize `terminal.close_running_pane_message` and `terminal.replace_running_message` in `en-US.json` and `zh-CN.json`.

12. **`CP-06` (P3 · Visual & Layout · `[CLEAN]`) — Markdown Split + Outline leaves only a clipped fraction of Find & Replace visible at 1024×760 150%**
    - **Fix**:
      - Shrink `.markdown-outline` when `.file-editor-pane:has(.cm-search)` is active (`markdown.css`).
      - In compact / Markdown-split panes (`workspace.02-editor-shell.css`, `workspace.03b-editor-code.css`), reclaim vertical space (hide redundant `.file-editor-meta` while searching in short split panes) and organize `.cm-panel.cm-search` with a compact ordered flex layout keeping Find and Replace rows simultaneously visible above secondary checkboxes.
      - Update `editor-core.tsx` `replace()` scrolling so focusing the Replace input keeps the Find input in view whenever both rows fit in the search panel.

13. **`CP-07` (P3 · Fragmentation · `[CLEAN]`) — Scheduled task editor duplicates the mandatory-name error above the form and below the field**
    - **Fix**: Add pure helper `selectAutomationFormSummaryBlocker(...)` in `packages/overlay/src/components/settings/scheduled-automations/draft.ts` and use it in `AutomationEditor.tsx` so each validation blocker has exactly one visible owner (suppressing the top summary banner when the active blocker is already displayed inline by its field error).

---

## Verification Plan

1. **Backend Positive Contract Tests & Typecheck**:
   - New focused test suite `packages/opencorvus/test/round28-slices-co-cp-remediation.test.ts` covering `CO-01`..`CO-07` and `CP-03` structured reason (zero negative-only tests).
   - Regression runs: `file-attachment-editability.test.ts`, `read-file-snapshot.test.ts`, `server/file-read-identity.test.ts`, `round27-slices-cm-cn-remediation.test.ts`, `round24-slices-ce-cf-remediation.test.ts`, `engine-interaction-recovery.test.ts`, `harness-slices-em-em2-remediation.test.ts`, `question-publication-projection.test.ts`, `mission-process-recovery.test.ts`.
   - `bun run --cwd packages/opencorvus typecheck` & `bun run check:module-topology`.
2. **OpenAPI / JS SDK / Bilingual API Docs Sync**:
   - Commit backend fixes first, then run `bun scratch/sync-head-openapi.ts` & `bun scratch/sync-head-openapi-docs.ts`, verify `bun run --cwd packages/sdk/js typecheck`, and commit cleanly.
3. **Overlay Pure-Logic Tests, Checks & Production Build**:
   - New pure-logic test suite `packages/overlay/test/round28-slices-cp-remediation.test.ts` (zero DOM/UI automated tests).
   - Regression tests: `scheduled-automation-dirty.test.ts`, `round24-slices-cf-remediation.test.ts`, `round27-slices-cn-remediation.test.ts`.
   - `bun run --cwd packages/overlay check:i18n`, `check:css-tokens`, `typecheck`, `build:vite`.
4. **Visible Headed Chrome Visual Verification**:
   - Run `scratch/verify-cp-runner.mjs` via Node.js Playwright (`headless: false`, `--force-device-scale-factor=1`, isolated ports `19866`/`19867`, byte-verified `servedBundle === distBundle`, `0` non-streaming calls, `0` `pageerror`, `0` surviving listeners) exercising `CP-01`..`CP-07` across EN/ZH, Light/Dark, `1440×900` & `1024×760` (`100%`/`150%`).
   - Manually inspect EVERY verification screenshot at high resolution via `read_file`.
5. **Repo Gates, Merge & Push**:
   - `bun run docs:check -- --treeish HEAD`, `bun run api:routes-check -- --treeish HEAD`, `bun run check:architecture-index`, `bun run check:module-topology`.
   - Fetch + merge `origin/main`, inspect `origin/main..HEAD`, push `origin main`, verify ancestor on `origin/main` and clean preservation of sibling dirty entries.

---

## Delivery Ledger

### Commits (on `main`)
1. `9233b9d3e` — `fix(opencorvus): remediate Round 28 Slice CO backend findings (CO-01..CO-07, CP-03)` (36 files: `CO-01`..`CO-07`, `CP-03` structured `FileInvalidPathError.reason`, unified Standalone/Mission/Task `question` cold-restart recovery + cancelled-assistant guard in `interrupted-assistant-recovery.ts`, `round28-slices-co-cp-remediation.test.ts`, updated `file-read-identity.test.ts` & `round24-slices-ce-cf-remediation.test.ts`).
2. `3e4c17ab3` — `fix(opencorvus): keep compaction header schema scoped to summarize and abort (CO-06)` (1 file: kept `CompactionRequestHeaderSchema` strictly on `POST /session/:sessionID/summarize` and `POST /session/:sessionID/abort`).
3. `6cbae16ad` — `chore(sdk): sync OpenAPI, JS SDK, and bilingual API docs for Round 28 (CO-04..CO-06, CP-03)` (5 files: clean-`HEAD` `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/{sdk,types}.gen.ts`, `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`).
4. `f350f0f8a` — `fix(overlay): remediate Round 28 Slice CP desktop Web UI findings (CP-02..CP-07)` (17 files: `CP-02`..`CP-07`, hunk-isolated `en-US.json`/`zh-CN.json` preserving all sibling dirty entries, `round28-slices-cp-remediation.test.ts`).
5. Spec & index delivery commit (this record + hunk-isolated `specs/README.md` and `specs/records/2026-12/README.md`).

### Verification Evidence
- **Backend tests**:
  - `bun test packages/opencorvus/test/round28-slices-co-cp-remediation.test.ts packages/opencorvus/test/round24-slices-ce-cf-remediation.test.ts packages/opencorvus/test/question-publication-projection.test.ts` — **33 pass, 0 fail (220 expect() calls)** (covering `CO-01`..`CO-07`, `CP-03` structured reason, Standalone/Mission/Task cold-restart recovery and abort cleanup).
  - Additional regressions passed: `mission-process-recovery.test.ts` (9/9), `read-file-snapshot.test.ts` (17/17), `round27-slices-cm-cn-remediation.test.ts` (7/7), `EM2-01` orphaned Task question crash abandonment (`harness-slices-em-em2-remediation.test.ts`).
  - `bun run --cwd packages/opencorvus typecheck` — exit 0.
  - `bun run check:module-topology` — exit 0 (`head:9233b9d3ea53`, 2175 modules, 13253 static edges, 0 static cycles, 0 server cycles, 11 clean imports passed).
- **SDK & API Docs**:
  - Clean-`HEAD` generation (`sync-head-openapi.ts` + `sync-head-openapi-docs.ts`) — 487 operations across 29 groups.
  - `bun run --cwd packages/sdk/js typecheck` — exit 0.
- **Overlay pure-logic tests, static checks & production build**:
  - `bun run --cwd packages/overlay test:unit test/round28-slices-cp-remediation.test.ts test/scheduled-automation-dirty.test.ts test/round27-slices-cn-remediation.test.ts` — **14 pass, 0 fail (160 expect() calls)**.
  - `bun run --cwd packages/overlay check:i18n` — ok (2 locales, 6144 top-level keys).
  - `bun run --cwd packages/overlay check:css-tokens` — ok (16102 references across 2 documents).
  - `bun run --cwd packages/overlay typecheck` — exit 0.
  - `bun run --cwd packages/overlay build:vite` — built `packages/overlay/dist-vite/assets/main-DVo-uG_p.js` (6,150,981 bytes).
- **Visible Headed Chrome Visual Verification (`scratch/verify-cp-runner.mjs`)**:
  - Isolated ports `19866`/`19867`, `headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle` (`main-DVo-uG_p.js`, 6,150,981 bytes), **7 streaming / 0 non-streaming LLM calls**, **0 `pageerror`**, **0 surviving listening sockets** after teardown.
  - **13/13 high-resolution PNG screenshots manually inspected** across EN/ZH, Light/Dark, `1440×900` (`100%`) and `1024×760` (max zoom `--ui-scale = 1.600`, `compactSingle = true`):
    - `01-cp01-new-file-created-en-dark.png`: `CPGATE.md` created cleanly on disk (`Stage one\n`).
    - `02-cp03-readonly-zh-summary.png` & `03-cp03-readonly-zh-expanded.png`: Chinese summary `写入文件 · 文件为只读 · locked.txt · 1 次失败` and expanded card `文件为只读` / `无法编辑只读文件: ...` with collapsible technical details.
    - `04-cp02-clearance-zh-dark-150.png` & `05-cp02-clearance-en-light-150.png`: Editor status bar (`bottom=677.6px`) completely clear above floating Real browser pill (`top=699.2px`, 21.6px gap, zero overlap) in both ZH Dark and EN Light.
    - `06-cp06-md-split-find-replace-zh-dark-150.png` & `07-cp06-md-split-find-active-zh-dark-150.png`: Markdown Split + Outline open + `Ctrl+H` shows both Find and Replace inputs + checkboxes simultaneously visible with zero clipped controls before and after Enter (`第 2 项，共 13 项`).
    - `08-cp05-terminal-split-pane-zh-150.png` & `09-cp05-terminal-split-pane-en-150.png`: Split terminal pane 2 close dialog uses accurate pane-scoped warning (`关闭此窗格会立即终止该进程。` / `Closing this pane will terminate the active process.`).
    - `10-cp04-mission-leave-guard-zh-150.png` & `11-cp04-mission-leave-tab-scoped-zh-150.png`: Unsaved leave confirmation sets form fields `inert`, focuses `继续编辑`, `Tab` moves to `放弃输入`, and `ArrowLeft` keeps mode locked at `manual` (`先存草稿`).
    - `12-cp07-schedule-single-error-en-150.png` & `13-cp07-schedule-single-error-zh-150.png`: Scheduled task editor shows only the single inline Name error with zero duplicate top summary alert.
