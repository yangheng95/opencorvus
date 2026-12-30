# Round 30 Harness Audit & Optimization Plan (Slices CS & CT)

- **Status**: Completed
- **Date**: 2026-12-30
- **Branch / Base HEAD**: `main` @ `9b705f98d23d97d638522a92cbe9eebb884fcaa5` (audits launched at `6ff02c664c2722ecb0454852357a8e70e9ede80b`, all 12 findings re-verified against live `HEAD` `9b705f98d`)
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice CS (Backend: Multi-Agent Missions & Cold-Restart Convergence, Work Artifacts & Artifact Space, PTY/Process/PTC Supervision, Layered Config/Permissions/Memory, CLI & OpenAPI 3.1.1) & Slice CT (Desktop Web UI, Visible Headed Chrome, EN/ZH, Light/Dark, `1440×900` & `1024×760` at `100%`/`150%`)

---

## Recall

### 1. User Request & Goal
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

Run two fresh, strictly read-only Astra real-machine audits (**Slice CS** backend on ports `19881`/`19883`/`19885` and **Slice CT** desktop Web UI on ports `19882`/`19884` against `main-BiQNH84E.js`), manually inspect every finding and key defect screenshot against live `HEAD`, perform horizontal root-cause audits (especially for `CS-02` ownerless cancellation settlement across all Session/Mission/Task entry points, `CT-01` vs user intent in `88c16fcff`, and `CT-05` repo-wide hardcoded English operator stop/archive reasons), implement single-source fixes + focused positive contract tests, regenerate clean-`HEAD` OpenAPI/SDK/API docs if contract changes require it, verify all UI fixes visually in visible headed Chrome across locales/themes/zooms, pass all repository gates, and commit & push cleanly to `origin/main`.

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
- UI verification strictly via visible headed Chrome (`headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`, isolated ports `19886`/`19887`) plus manual high-resolution visual inspection of every verification screenshot.

### 3. Astra Audit Evidence Summary
- **Slice CS (Backend)**:
  - Report: `scratch/slice-cs/final-report.md` & `scratch/slice-cs/teardown.json` (exit 0, 25m25s).
  - Real-machine coverage: **281 streaming / 0 non-streaming LLM calls**, **483 HTTP responses** across 62 OpenAPI operations (**476 passed**, 5 undocumented 500s traced to `CS-01`/`CS-04`), 30 CLI runs, SQLite `PRAGMA integrity_check = ok` / 0 FK violations, 0 surviving owned processes (52 checked PIDs) and 0 listeners on `19881`/`19883`/`19885`, 0 audit repo writes.
  - Confirmed findings: **4 `[CLEAN]`** — `CS-01` (P1), `CS-02` (P2), `CS-03` (P2), `CS-04` (P3).
- **Slice CT (Desktop Web UI)**:
  - Report: `scratch/slice-ct/final-report.md`, `scratch/slice-ct/screenshots-index.md`, `scratch/slice-ct/teardown.json` (exit 0, 48m25s).
  - Real-machine coverage: **335 visually inspected full-page PNG screenshots** across EN/ZH, Light/Dark, `1440×900` (`100%`) & `1024×760` (`100%`/`150%`, verified `--ui-scale` `1.000` -> `1.500`), exact startup byte-verified `main-BiQNH84E.js` (6,156,104 bytes), **84 streaming / 0 non-streaming LLM calls**, 0 uncaught `pageerror`, 0 surviving processes or listeners on `19882`/`19884`, 0 audit repo writes.
  - All 14 key defect screenshots (`162-first.png`, `236-last-turn.png`, `034-inline.png`, `199-space-doc.png`, `111-close-split.png`, `224-two-policies.png`, `225-both-reset.png`, `256-stopped.png`, `250-toast.png`, `252-zh-toast.png`, `211-zh-after.png`, `212-tab-label.png`, `231-double.png`, `232-duplicate.png`) manually inspected at high resolution.
  - Confirmed findings: **8** — `CT-01` (P1, `[CLEAN]`), `CT-02` (P2, `[CLEAN]`), `CT-03` (P2, `[CLEAN]`), `CT-04` (P2, `[CLEAN]` + shared i18n), `CT-05` (P2, `[OVERLAPS_DIRTY]` on shared i18n), `CT-06` (P3, `[CLEAN]`), `CT-07` (P3, `[CLEAN]`), `CT-08` (P3, `[OVERLAPS_DIRTY]` on shared i18n).

### 4. Read Sources & Horizontal Root-Cause Audits
- **Backend**: `tool/surface-resolver.ts`, `tool/resolved-surface-state.ts`, `session/loop-turn.ts`, `runtime/turn-budget.ts`, `session/prompt/parts.ts`, `session/prompt/run.ts`, `session/assistant-contract.ts`, `server/error.ts`, `server/error-handler.ts`, `server/routes/session/execution.ts`, `session/interrupted-assistant-recovery.ts`, `session/assistant-commits.ts`, `session/harness-driver.ts`, `session/inbox-runner.ts`, `session/runtime-retirement.ts`, `mission/execution-close-effects.ts`, `server/routes/session/lifecycle.ts`, `server/routes/right-sidebar-conversation.ts`, `permission/authority.ts`, `question/index.ts`, `question/publication.ts`, `cli/cmd/import.ts`, `session/tool-outcome-facts.ts`, `interactive-artifact/copy.ts`, `capability/reveal-receipt.ts`, `session/index.ts`, `packages/transport-protocol/src/tool-results.ts`.
  - Horizontal audit of `CS-02` uncovered ALL THREE ownerless Session cancellation entry points that lacked `terminalize(..., { cancelled })` (`session/harness-driver.ts`, `server/routes/session/lifecycle.ts` archive, and `server/routes/right-sidebar-conversation.ts` abort/archive), PLUS two deeper shared bugs: `interrupted-assistant-recovery.ts:422` recorded `ProcessExecutionInterruptedError` instead of `MessageAbortedError` (`toolExecutionStatus === "cancelled"`) when `options.cancelled` was passed, and `assistant-commits.ts` did not preserve a committed `MessageAbortedError` tool outcome across a mid-cancellation crash window.
  - Horizontal audit of `CS-04` identified `preflightUserMessageModel` in `session/prompt/parts.ts` as the single pre-persistence admission authority so incompatible `format: json_schema` + `tool_call: false` requests reject cleanly with documented HTTP `400` and zero orphaned user rows.
- **Overlay**: `specs/records/2026-12/2026-12-30-mission-subtask-500-and-transcript-chrome-cleanup.md`, `components/conversation/virtualized-cards.tsx`, `components/ChatBubble.tsx`, `components/ConversationTurnControl.tsx`, `styles/surfaces/chat-bubble.css`, `components/PdfPreview.view.tsx`, `styles/surfaces/messages.06-artifact-shell.css`, `styles/surfaces/messages.08-media-pdf.css`, `styles/surfaces/messages.09-maps-notebooks.css`, `styles/surfaces/messages.12-doc-controls.css`, `services/terminal-command-capture.ts`, `utils/terminal-shell-integration.ts`, `services/terminal-close-confirm.ts`, `components/settings/PermissionsPanel.tsx`, `services/permission-mode.ts`, `components/ConversationTurnArtifactSummary.tsx`, `app/selection-state.tsx`, `app/ledger-missions.ts`, `app/ledger-item-actions.ts`, `services/chat.ts`, `components/ImagePreview.tsx`, `styles/surfaces/messages.02-todo-image-preview.css`, `components/InteractiveArtifactPart.tsx`, `services/right-dock-artifact.ts`, `app/WorkspacePanels.tsx`, `components/ui/Icon.lucide.ts`, `components/App.tsx`, `app/OverlayComposer.tsx`, `components/ChatComposer.tsx`.
  - Checking `88c16fcff`'s spec ensured `CT-01` preserves the user's explicit rule ("only show the status bar once on completion, never while running") while restoring hover/focus-accessible checkpoint actions (`Copy` / `Branch` / `Rewind`) on every earlier settled reply without duplicating the usage/timestamp status bar.
  - Repo-wide grep for hardcoded English operator stop/archive reasons found all 7 sites (`ledger-missions.ts:409`, `ledger-item-actions.ts:23,78`, `selection-state.tsx:562,580`, `services/chat.ts:150,159`).

---

## Verified Findings & Single-Source Fix Plan

### Backend Fixes (Slice CS)

1. **`CS-01` (P1 · Lifecycle · `[CLEAN]`) — Plain-text (`tool_call: false`) models break Chat, Task, and Mission execution**
   - **Root cause**: `tool/surface-resolver.ts:165` returns early when `!input.model.capabilities.toolcall` without populating `surfaceState.routine`; `session/loop-turn.ts:428` unconditionally calls `routineSurfaceForResolvedTools(tools)`, throwing `Resolved tool surface is missing its routine definitions` across Chat (`500`), Task (`exhausted/runtime_error`), and Mission (retry storm).
   - **Fix**: Make `ResolvedToolSurfaceState["routine"]["catalog"]` optional in `tool/resolved-surface-state.ts` and publish a complete empty routine projection `{ permanentRefs: [], visibleToolIDs: [], explicitSkillNames: [] }` on `!input.model.capabilities.toolcall` in `tool/surface-resolver.ts`.

2. **`CS-02` (P2 · Lifecycle · `[CLEAN]`) — Cold-restart Session abort and archive strand `question` tools in `running` state**
   - **Root cause**: After restart, pending `question` tools have no live local prompt owner; `session/harness-driver.ts`, `server/routes/session/lifecycle.ts` (archive), and `server/routes/right-sidebar-conversation.ts` cancel pending outbox entries without calling `terminalize(..., { cancelled })`, leaving the `question` tool `running` and assistant message incomplete until a future boot records `ProcessExecutionInterruptedError`. In addition, `interrupted-assistant-recovery.ts:422` stamped `ProcessExecutionInterruptedError` onto cancelled tools instead of `MessageAbortedError`.
   - **Fix**:
     - Update `session/interrupted-assistant-recovery.ts` so `options.cancelled` stamps tool failure with `MessageAbortedError` (`classification: "tool-execution"`, `kind: "MessageAbortedError"`) and passes `cancelledError` to `Question.abandon`, and export one shared helper `settleOwnerlessCancelledSessions` that settles ownerless unfinished assistants in each session's exact project directory and retires handoff state.
     - Update `session/assistant-commits.ts` so a committed `MessageAbortedError` tool outcome preserves `MessageAbortedError` across a mid-cancellation crash.
     - Wire `settleOwnerlessCancelledSessions` before queue cancellation in `session/harness-driver.ts` (including `settled > 0` in `detail.interrupted`), `server/routes/session/lifecycle.ts` (archive subtree), and `server/routes/right-sidebar-conversation.ts` (abort/archive).

3. **`CS-03` (P2 · Fragmentation · `[CLEAN]`) — `opencorvus import --new-id` leaves stale `artifactID`, attachment owner pairs, and capability reveal receipts in completed tool outcomes**
   - **Root cause**: `cli/cmd/import.ts:remapSessionSnapshotIDs` skips `copiedToolResultBindings` for `part.type === "tool"`, leaving `publish_interactive_artifact`/`work_artifact_deliver` `metadata.artifactID` & `output.artifactID`, nested `state.attachments[]` `sessionID`/`messageID`, and `capability_search` reveal receipt `occurrence_id` bound to the source session.
   - **Fix**:
     - Handle `part.type === "tool"` in `cli/cmd/import.ts` by delegating completed tool parts to `copiedToolResultBindings` (shared with `fork-history.ts` and `rollout-hydration.ts`) and rebinding MCP app metadata via `copiedMcpAppMetadata`.
     - Add admission validation in `Session.importSnapshot` (`packages/opencorvus/src/session/index.ts`) verifying local ownership of tool `state.attachments[]`, interactive-artifact publisher `artifactID` references, and `capability_search` reveal receipt `occurrence_id`.

4. **`CS-04` (P3 · Contract · `[CLEAN]`) — Structured output (`format: json_schema`) on a non-tool-capable model returns undocumented HTTP `500` and leaves an orphaned user message**
   - **Root cause**: Capability rejection happens inside `runtime/turn-budget.ts` after user input persistence, throws `StructuredOutputPayloadError`, and lacks a `400` classification in `server/error-handler.ts` and `SessionExecutionBadRequest`.
   - **Fix**:
     - Add `StructuredOutputUnsupportedModelError` to `session/assistant-contract.ts` (exported on `Message`), map it to `400` in `server/error-handler.ts`, and include it in `SessionExecutionBadRequest` (`server/error.ts`).
     - Enforce model-and-format preflight in `preflightUserMessageModel` (`session/prompt/parts.ts`) BEFORE persisting any user message, and use the same error class in `runtime/turn-budget.ts` as defense-in-depth.
     - Sync clean-`HEAD` OpenAPI / JS SDK / bilingual API docs cleanly so `docs:check -- --treeish HEAD` and `api:routes-check -- --treeish HEAD` pass.

### Desktop Web UI Fixes (Slice CT)

5. **`CT-01` (P1 · Contradiction · `[CLEAN]`) — Rewind and branch actions are hidden on all earlier settled replies, leaving Rewind only on the last turn where nothing later exists**
   - **Root cause**: `virtualized-cards.tsx:397` gates `showTurnControl` on `id === lastCardItemID()`, hiding `Rewind`/`Branch`/`Copy` on every earlier reply while keeping `Rewind` only on the last reply.
   - **Fix**: Split full status bar (`showTurnStatusBar`: usage + timestamp, strictly shown ONLY once on `isConversationSettled() && id === lastCardItemID()`, preserving `88c16fcff`) from earlier-turn checkpoint actions (`showTurnActions`: hover/focus-reveal compact icon bar without usage/timestamp on earlier settled replies when `isConversationSettled()`).

6. **`CT-02` (P2 · Visual & Layout · `[CLEAN]`) — Word and Excel previews render controls above a `0px` blank page inline, in right dock, and in Space inspector**
   - **Root cause**: `styles/surfaces/messages.06-artifact-shell.css:492-496` sets `.msg-artifact-file__pdf-preview > .pdf-reading-layout { flex: 1 1 0; min-height: 0; }` inside content-sized auto-height containers, collapsing `.pdf-reading-layout` to `0px`.
   - **Fix**: Change `.msg-artifact-file__pdf-preview > .pdf-reading-layout` to `flex: 1 1 auto; min-height: 0; overflow: auto;` (preserving `.msg-artifact-pdf`'s bounded `--pdf-reading-height-budget` in content-sized hosts and keeping full-height flex distribution inside `.file-editor-pdf` and `[data-artifact-workspace]:popover-open`).

7. **`CT-03` (P2 · State · `[CLEAN]`) — Split terminal close confirmation quotes corrupted reflowed prompt text as the running command**
   - **Root cause**: `utils/terminal-shell-integration.ts` falls back to returning raw buffer text when ConPTY reflow destroys the prompt delimiter, and `services/terminal-close-confirm.ts` quotes it verbatim.
   - **Fix**: Track `identified` boundary confidence through `extractSubmittedCommandAndPrompt`, `TerminalCommandBlock`, and `PaneCommand` (`services/pty.ts`); when `commandIdentified === false`, display scope-matched generic running-process confirmation copy (`terminal.close_running_generic_message` / `terminal.close_running_pane_generic_message` / `terminal.replace_running_generic_message`) instead of quoting corrupted prompt text.

8. **`CT-04` (P2 · State · `[CLEAN]` + shared i18n) — `Reset overrides` immediately clears multiple security overrides on a single keystroke and drops focus to `document.body`**
   - **Root cause**: `PermissionsPanel.tsx:421-423` disables the button while pending and calls `setSecurityPreset(null, "settings")` with no confirmation or focus restoration.
   - **Fix**: Add `describeSecurityOverridesToReset(security)` in `services/permission-mode.ts` derived from the exact cleared fields; in `PermissionsPanel.tsx`, require confirmation via `showAppDialog` (`kind: "warning"`, `cancel: true`, `okTone: "danger"`) summarizing the scope and affected overrides before enqueueing, use `aria-disabled` instead of removing focusability during write, and restore focus to the Reset trigger on cancel/resolution.

9. **`CT-05` (P2 · Localization · `[OVERLAPS_DIRTY]` on shared i18n) — Chinese Mission history displays raw English operator stop/archive reasons**
   - **Root cause**: Seven overlay action sites pass fixed English strings (`"Operator stopped the active task from the composer"`, `"Operator archived the Mission from Work Ledger"`, etc.) that `ConversationTurnArtifactSummary.tsx:88-93` renders verbatim under localized `任务已停止`.
   - **Fix**: Add a single-source mapper `utils/task-stop-reason.ts` mapping all canonical operator stop/archive reasons to localized i18n summaries (preserving the raw original reason cleanly in accessible title/diagnostics while leaving non-canonical custom reasons verbatim) and use it in `ConversationTurnArtifactSummary.tsx`.

10. **`CT-06` (P3 · Visual & Layout · `[CLEAN]`) — Image preview copy feedback pill overlaps header image dimensions at 150% zoom**
    - **Root cause**: `.image-preview-dialog__copy-status` is absolutely positioned `22px * --ui-scale` from the top of `.image-preview-dialog__form`, colliding with `.image-preview-dialog__dimensions` inside `.image-preview-dialog__header`.
    - **Fix**: Place `.image-preview-dialog__copy-status` inside `.image-preview-dialog__body` (below the header) anchored cleanly at `top: var(--ui-gap-md)` centered over the image stage.

11. **`CT-07` (P3 · Visual & Layout · `[CLEAN]`) — Multiple docked interactive artifact tabs collapse to identical generic file icons and truncated prefixes**
    - **Root cause**: `InteractiveArtifactPart.tsx:194` calls `fileIconName(title)` on extensionless titles, and `WorkspacePanels.tsx` renders raw titles without prefix disambiguation.
    - **Fix**: Add single-source `interactiveArtifactIconName(renderer, title)` mapping every interactive artifact renderer to a distinct registered Lucide icon, pass `renderer` into `openInteractiveArtifactInRightDock`, and add `disambiguateArtifactTabTitles(tabs)` in `WorkspacePanels.tsx` (preserving full titles in tooltips, switcher, and `aria-label`).

12. **`CT-08` (P3 · Fragmentation · `[OVERLAPS_DIRTY]` on shared i18n) — Archived conversations duplicate the entire read-only explanation in both the top banner and a tall disabled composer**
    - **Root cause**: `App.tsx` mounts both `#archivedWorkNotice` and the full disabled `<ChatComposer>` carrying the exact same `work_ledger.archived_readonly` copy.
    - **Fix**: Let `#archivedWorkNotice` be the single owner of archived explanation and restore control; collapse the disabled composer form when archived in `App.tsx`, retaining only the compact `<FloatingStatusHud variant="composer" />` linked to `#archivedWorkNoticeMessage` via `aria-describedby`.

---

## Verification Plan

1. **Backend Positive Contract Tests, Typecheck & Clean-HEAD API/SDK Sync**:
   - New suite `packages/opencorvus/test/round30-slices-cs-ct-remediation.test.ts` covering `CS-01` (plain `tool_call: false` model succeeding in Chat, Task, AND Mission), `CS-02` (cold-restart abort, archive, and right-sidebar abort settling pending `question` tool with `MessageAbortedError` and zero `running` stragglers), `CS-03` (`import --new-id` rebinding mixed `work_artifact_deliver` + `publish_interactive_artifact` `artifactID`, tool `attachments[]`, and `capability_search` reveal receipt + `Session.importSnapshot` rejecting stale references), and `CS-04` (`format: json_schema` + `tool_call: false` returning HTTP `400 StructuredOutputUnsupportedModelError` with zero orphaned user message).
   - `bun run --cwd packages/opencorvus typecheck`, clean-`HEAD` OpenAPI/SDK/API docs sync, `docs:check -- --treeish HEAD`, `api:routes-check -- --treeish HEAD`.
2. **Overlay Pure-Logic Tests, Checks & Production Build**:
   - New suite `packages/overlay/test/round30-slices-ct-remediation.test.ts` covering `CT-03` (command boundary confidence & generic fallback copy), `CT-04` (`describeSecurityOverridesToReset`), `CT-05` (`formatTaskStopReason` in EN & ZH across all 7 canonical operator reasons + custom passthrough), and `CT-07` (`interactiveArtifactIconName` & `disambiguateArtifactTabTitles`).
   - `test:unit`, `check:i18n`, `check:css-tokens`, `typecheck`, `build:vite`.
3. **Visible Headed Chrome Visual Verification (`scratch/verify-ct-runner.mjs`)**:
   - Isolated ports `19886`/`19887`, `headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`, 0 non-streaming calls, 0 `pageerror`, 0 surviving listeners.
   - Verify and manually inspect high-resolution screenshots covering ALL 8 UI fixes (`CT-01`..`CT-08`) across EN/ZH, Light/Dark, `1440×900` & `1024×760` (`150%` zoom).
4. **Repo Gates, Merge & Push**:
   - `docs:check -- --treeish HEAD`, `api:routes-check -- --treeish HEAD`, `check:architecture-index`, `check:module-topology`, fetch + merge `origin/main` cleanly, push `origin main`, verify ancestry, preserve all 8 sibling dirty entries.

---

## Delivery Ledger

### Commits (Cleanly Scoped on `main`, Zero Sibling Dirty Contamination)
- **Backend (`CS-01`..`CS-04`)**: `f62aac29b` — `fix(opencorvus): remediate Round 30 Slice CS backend findings (CS-01..CS-04)` (19 files: `resolved-surface-state.ts`, `surface-resolver.ts`, `assistant-contract.ts`, `message-schema.ts`, `message.ts`, `prompt/parts.ts`, `turn-budget.ts`, `error-handler.ts`, `error.ts`, `ownerless-cancellation.ts`, `interrupted-assistant-recovery.ts`, `assistant-commits.ts`, `harness-driver.ts`, `routes/session/lifecycle.ts`, `routes/right-sidebar-conversation.ts`, `cli/cmd/import.ts`, `session/index.ts`, `test/round30-slices-cs-ct-remediation.test.ts`, `test/round28-slices-co-cp-remediation.test.ts`).
- **Clean-`HEAD` OpenAPI / JS SDK / Bilingual API Docs Sync (`CS-04`)**: `82e39ca10` — `chore(sdk,docs): sync OpenAPI, JS SDK, and API docs for Round 30 CS-04` (4 files: `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/types.gen.ts`, `packages/web/src/content/docs/reference/api.mdx`, `packages/web/src/content/docs/zh-cn/reference/api.mdx`; strictly generated from clean `HEAD` `f62aac29b`, excluding dirty sibling `experimental.ts` / `vcs.ts`).
- **Overlay Desktop Web UI (`CT-01`..`CT-08` + Hunk-Isolated i18n)**: `0b2572ee9` — `fix(overlay): remediate Round 30 Slice CT desktop Web UI findings (CT-01..CT-08)` (24 files including `permission-mode.ts` `settingsSecurityForReset()`, `security-reset.ts`, `task-stop-reason.ts`, `artifact-tab-presentation.ts`, and hunk-isolated 14-line additions in `en-US.json` & `zh-CN.json`).

### Automated Verification
- **Backend tests**: `bun test packages/opencorvus/test/round30-slices-cs-ct-remediation.test.ts packages/opencorvus/test/round28-slices-co-cp-remediation.test.ts packages/opencorvus/test/round29-slices-cq-cr-remediation.test.ts` -> **12 pass, 0 fail, 168 expect() calls**.
- **Backend typecheck & topology**: `bun run --cwd packages/opencorvus typecheck` (exit 0), `bun run check:module-topology` (exit 0; 0 static cycles, 0 server cycles, 11 clean imports passed).
- **Overlay pure-logic tests & lint gates**: `bun test packages/overlay/test/round30-slices-ct-remediation.test.ts packages/overlay/test/round29-slices-cr-remediation.test.ts packages/overlay/test/round28-slices-cp-remediation.test.ts` -> **9 pass, 0 fail, 66 expect() calls**; `check:i18n ok (2 locales, 6158 top-level keys)`; `check:css-tokens ok`; `packages/overlay` `tsc --noEmit` (exit 0); `build:vite` (`main-gPDYM8JS.js`, 6,163,822 bytes).

### Visible Headed Chrome Visual Verification (12/12 High-Res Screenshots Manually Inspected)
- **Runner**: `scratch/verify-ct-runner.mjs` & `scratch/verify-ct05-shot.mjs` (Node.js Playwright, `headless: false`, `--force-device-scale-factor=1`, isolated ports `19886`/`19887`, exact byte-verified `servedBundle === distBundle === ./assets/main-gPDYM8JS.js`, **25 streaming / 0 non-streaming LLM calls**, **0 `pageerror`**, **0 leftover listening sockets** on `19886`/`19887`).
- **Real-Chrome Bug Caught & Fixed Mid-Verification**: Real headed Chrome exposed two live defects in `CT-04` (`security-reset.ts` referenced non-existent `permissions.security.authorization` instead of `permissions.mode`, and an in-flight `Network access: Restricted` write was omitted from the reset preview). Both were fixed in `security-reset.ts`, `permission-mode.ts` (`settingsSecurityForReset()`), and `PermissionsPanel.tsx`, covered by unit assertions, rebuilt, and visually re-confirmed.
- **Screenshots Manually Reviewed at High Resolution**:
  1. `01-ct01-earlier-turn-actions-en.png` — `CT-01` EN Light `1440×900`: single usage/timestamp status bar on final completed turn; hover reveals compact Copy/Branch/Rewind icons (without usage/timestamp) on Turn 2.
  2. `02-ct01-earlier-rewind-preview-en.png` — `CT-01` EN Light `1440×900`: Turn 2 Rewind opens real preview (`3 later messages · 1 checkpoint will restore 1 workspace file: (Delete: 1) • ct-rewind-note.md (Delete)`).
  3. `03-ct02-pdf-inline-en.png` — `CT-02` EN Light `1440×900`: inline PDF renders `layoutHeight = 620px`, `canvasHeight = 950px` with crisp `"CT-02 PDF PAGE VERIFIED · MIDDLE"` canvas.
  4. `04-ct07-distinct-artifact-tabs-zh-150.png` — `CT-07` ZH Light `1024×760` (`150%`): four docked regional tabs display 4 distinct renderer icons and prefix-disambiguated labels (`Timeline`, `Table`, `Tree`, `Chart`) while preserving full title `CT Regional · Chart` in the card header.
  5. `05-ct02-pdf-space-zh-150.png` — `CT-02` ZH Dark `1024×760` (`150%`): Space Inspector PDF preview renders `layoutHeight = 623.39px`, `canvasHeight = 585px` with crisp readable page text.
  6. `06-ct06-image-copy-toast-zh-150.png` — `CT-06` ZH Dark `1024×760` (`150%`): `1,280 × 720 像素` header remains completely clear (`headerBottom = 168.37px < toastTop = 181.16px`) while green `已复制` feedback pill anchors cleanly inside `.image-preview-dialog__body`.
  7. `07-ct04-reset-confirm-en-150.png` — `CT-04` EN Light `1024×760` (`150%`): `Reset security overrides?` modal summarizes all three active overrides (`Authorization mode: Full access`, `Sandbox mode: Read-only`, `Network access: Restricted`) with focus on `Cancel` and `Escape` restoring focus to `permissions-security-reset`.
  8. `08-ct04-reset-confirmed-focus-en-150.png` — `CT-04` EN Light `1024×760` (`150%`): post-reset state clears overrides to `Use default` while keeping focus on `Reset overrides` (`permissions-security-reset`), never `document.body`.
  9. `09-ct08-archived-clean-en-150.png` — `CT-08` EN Light `1024×760` (`150%`): single top `#archivedWorkNotice` banner with `Restore conversation`, `composerTextareaCount = 0`, `scrollHeightPx = 480.89px`.
  10. `10-ct08-archived-clean-zh-150.png` — `CT-08` ZH Dark `1024×760` (`150%`): single top Chinese archive banner with `恢复会话`, zero duplicate disabled composer.
  11. `11-ct05-mission-stop-reason-zh-150.png` — `CT-05` ZH Dark `1440×900`: stopped Mission child receipt renders `任务已停止` / `Verify North score` (original title preserved) / `已在输入框中停止当前任务` with zero raw English leak.
  12. `12-ct03-terminal-close-confirm-zh-150.png` — `CT-03` ZH Dark `1024×760` (`150%`): split PowerShell pane 2 close confirmation cleanly states `"Windows PowerShell 2"仍在运行"Start-Sleep -Seconds 110"。关闭此窗格会立即终止该进程。` with zero corrupted prompt fragment.

### Workspace Hygiene
- All 8 pre-existing concurrent sibling dirty entries (`matrix.ts`, `experimental.ts`, `vcs.ts`, sibling hunks in `en-US.json`/`zh-CN.json`/`specs/README.md`/`specs/records/2026-12/README.md`, and `.json`) preserved untouched.
