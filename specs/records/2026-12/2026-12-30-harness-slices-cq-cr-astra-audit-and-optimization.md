# Round 29 Harness Audit & Optimization Plan (Slices CQ & CR)

- **Status**: Completed
- **Date**: 2026-12-30
- **Branch / Base HEAD**: `main` @ `39638007ad8e9c865e036d0e647829fa94b66118`
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice CQ (Backend: Live MCP, Dual-Project Isolation, Conversation DAG, Continuous Goal, Automations, Squads/Skills/RSI, Embedded LSP, Replace-Plan, Worktrees, OpenAPI 3.1.1) & Slice CR (Desktop Web UI, Visible Headed Chrome, EN/ZH, Light/Dark, `1440×900` & `1024×760` at `100%`/`150%`)

---

## Recall

### 1. User Request & Goal
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

Run two fresh, strictly read-only Astra real-machine audits (**Slice CQ** backend on ports `19871`/`19873`/`19875` and **Slice CR** desktop Web UI on ports `19872`/`19874` against freshly built `main-BxqozVJ-.js`), manually verify every finding and defect screenshot against live `HEAD`, perform horizontal root-cause audits (import rebinding completeness + repo-wide `showAppDialog` audit), implement single-source fixes + focused positive contract tests, verify all UI fixes visually in visible headed Chrome across locales/themes/zooms, pass all repository gates, and commit & push cleanly to `origin/main`.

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
- UI verification strictly via visible headed Chrome (`headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`, isolated ports `19876`/`19877`) plus manual high-resolution visual inspection of every verification screenshot.

### 3. Astra Audit Evidence Summary
- **Slice CQ (Backend)**:
  - Report: `scratch/slice-cq/final-report.md` & `scratch/slice-cq/teardown.json` (exit 0, 19m35s).
  - Real-machine coverage: **132 streaming / 0 non-streaming LLM calls**, **273 HTTP exchanges** across 82 documented operations (**272/272** applicable OpenAPI 3.1.1 responses passed, 411 instances), live Streamable HTTP + stdio MCP servers, 2 concurrent Git projects, 2 cold restarts, SQLite `PRAGMA integrity_check = ok` / 0 FK violations, 0 surviving processes or listeners on `19871`/`19873`/`19875`, 0 repo writes.
  - Confirmed findings: **3 `[CLEAN]`** — `CQ-01` (P2), `CQ-02` (P3), `CQ-03` (P3).
- **Slice CR (Desktop Web UI)**:
  - Report: `scratch/slice-cr/final-report.md` & `scratch/slice-cr/teardown.json` (exit 0, 47m37s).
  - Real-machine coverage: **306 visually inspected full-page PNG screenshots** across EN/ZH, Light/Dark, `1440×900` (`100%`) & `1024×760` (`100%`/`150%`, verified `--ui-scale` `1.000` -> `1.500`), exact byte-verified `main-BxqozVJ-.js` (6,151,839 bytes), **45 streaming / 0 non-streaming LLM calls**, 0 surviving processes or listeners on `19872`/`19874`, 0 repo writes.
  - All 10 key defect screenshots (`072-guard.png`, `073-escape-result.png`, `240-guard-zh.png`, `176-diff-bottom.png`, `245-dark-zh-bottom.png`, `206-open-archive.png`, `207-enter-after-archive.png`, `224-sheet-menu.png`, `225-sheet-escape.png`, `104-goal-pill.png`) manually inspected at high resolution.
  - Confirmed findings: **5** — `CR-01` (P1, `[CLEAN]`), `CR-02` (P2, `[CLEAN]`), `CR-03` (P2, `[CLEAN]`), `CR-04` (P2, `[CLEAN]`), `CR-05` (P3, `[OVERLAPS_DIRTY]` on shared `en-US.json`/`zh-CN.json` — hunk-isolatable).

### 4. Read Sources & Repo-Wide Horizontal Audits
- Backend: `cli/cmd/import.ts`, `session/copy-evidence.ts`, `session/assistant-diagnostics.ts`, `session/rollout-hydration.ts`, `session/index.ts`, `lsp/typescript-service.ts`, `lsp/manager.ts`, `tool/code-intel.ts`, `test/round23-slices-cc-cd-remediation.test.ts`, `test/round52-backend-astra-remediation.test.ts`.
  - Horizontal audit of `remapSessionSnapshotIDs` vs `rollout-hydration.ts` uncovered additional missed rebindings in `import --new-id`: `AssistantDiagnostics.rebind` (`failureOccurrence` / `convergenceFailure`), user `extra.structured_output_enforcement` & `extra.stop_hook` message references, compaction checkpoint text part attachment locators, MCP app metadata artifact IDs, plus missing `copySources[].partID` admission validation in `Session.importSnapshot`.
  - Horizontal audit of embedded TypeScript LSP showed `scripts.references` already exists in `lsp/typescript-service.ts` and `ts.LanguageService.getNavigationTree` directly provides `documentSymbols`, allowing true 6-action parity without artificial errors.
- Overlay: `components/settings/memory-context/global-preferences-controller.ts`, `services/app-dialog.ts`, `components/AppDialogHost.tsx`, `styles/surfaces/changes.02-review.css`, `styles/surfaces/changes.03-workspace.css`, `components/GitDrawers.tsx`, `app/selection-state.tsx`, `app/navigation.ts`, `components/ConfigDialogHost.tsx`, `services/config-dialog-control.ts`, `components/App.tsx`, `components/interactive-artifact/univer-spreadsheet-adapter.js`, `components/interactive-artifact/SpreadsheetArtifact.tsx`, `components/interactive-artifact/ArtifactFrame.tsx`, `utils/top-layer.ts`, `components/ContinuousGoalControl.model.tsx`, `components/FloatingStatusHud.model.ts`, `i18n/en-US.json`, `i18n/zh-CN.json`, plus `@univerjs/ui` `IContextMenuService`.
  - Repo-wide horizontal audit of all `showAppDialog` callers with `kind: "confirm"` or `cancelLabel` confirmed `global-preferences-controller.ts:260` is the sole caller omitting `cancel: true` and checking truthiness of the resolved `AppDialogResult` object.

---

## Verified Findings & Single-Source Fix Plan

### Backend Fixes (Slice CQ)

1. **`CQ-01` (P2 · Lifecycle · `[CLEAN]`) — `opencorvus import --new-id` leaves stale `copySources[].partID` (and other internal message/part references), breaking subsequent rollout replay**
   - **Root cause**: `remapSessionSnapshotIDs` in `packages/opencorvus/src/cli/cmd/import.ts` mints fresh session/message/part/artifact IDs but spreads `entry.info` without remapping `copySources[].partID`, `AssistantDiagnostics` (`failureOccurrence` / `convergenceFailure`), user `extra` enforcement/stop-hook message refs, or compaction text attachment/MCP-app refs; `Session.importSnapshot` in `packages/opencorvus/src/session/index.ts` also omits local `copySources[].partID` ownership validation.
   - **Fix**:
     - Update `remapSessionSnapshotIDs` in `packages/opencorvus/src/cli/cmd/import.ts`:
       - Remap outer `copySources[].partID` entries using `partIDMap` (throwing when an outer `partID` is not in the message's local parts, while preserving `"field" in entry` diagnostics entries and nested `sources[]` provenance verbatim).
       - Rebind assistant diagnostics via `AssistantDiagnostics.rebind` so `failureOccurrence.session_id`, `failureOccurrence.assistant_message_id`, and `convergenceFailure.failure_occurrence` match the fresh IDs.
       - Remap user `extra.structured_output_enforcement` and `extra.stop_hook` message IDs via `messageIDMap`.
       - Remap compaction summary text parts with `bindImportedAttachmentLocators` and text part MCP-app metadata with `copiedMcpAppMetadata`.
     - Add local `copySources[].partID` ownership check to `Session.importSnapshot` in `packages/opencorvus/src/session/index.ts` so stale copied part links are rejected at the single snapshot admission boundary.

2. **`CQ-02` (P3 · Legacy Debt · `[CLEAN]`) — Deleted-session import fence error claims `opencorvus import` has no remap option**
   - **Root cause**: `packages/opencorvus/src/cli/cmd/import.ts:396-405` retains outdated English and Chinese text contradicting `--new-id` declared in the same file.
   - **Fix**: Update the bilingual `ImportDeletedSessionFencedError` message to explain that the original session ID remains permanently fenced and direct users to `opencorvus import <file> --new-id` (or transferring a previously exported `opencorvus session rollout <sessionID>` JSONL via `opencorvus session import-rollout` into an empty session), removing the contradictory `"has no remap option"` / `"不支持重映射"` claim.

3. **`CQ-03` (P3 · Fragmentation · `[CLEAN]`) — Embedded TypeScript language service rejects `references` and `document_symbols` in `code_intel` despite declaring them**
   - **Root cause**: `packages/opencorvus/src/lsp/typescript-service.ts` already implements `references(...)` and wraps `ts.LanguageService` (which provides `getNavigationTree`), but `packages/opencorvus/src/lsp/manager.ts:600-655` only dispatches `hover` and `definition` on the embedded path and rejects `references` and `document_symbols`.
   - **Fix**:
     - In `packages/opencorvus/src/lsp/typescript-service.ts`:
       - Add `ensureWorkspaceFiles()` for workspaces without a `tsconfig.json` / `jsconfig.json` so `references` and `workspaceSymbols` index sibling workspace script files (capped at `maxFiles`).
       - Export `documentSymbols(root, file, content?, idle?)` backed by `project.service.getNavigationTree(canonical)` returning canonical 0-based LSP `DocumentSymbol[]` (`name`, `kind`, `range`, `selectionRange`, `children?`).
     - In `packages/opencorvus/src/lsp/manager.ts`: wire `references` (`scripts.references`) and `document_symbols` (`scripts.documentSymbols`) on the embedded TypeScript path (`serverID: EMBEDDED_TYPESCRIPT_SERVER_ID`), achieving full 6-action parity with external LSP servers and eliminating the stale rejection error.

### Overlay UI Fixes (Slice CR)

4. **`CR-01` (P1 · Focus & Keyboard · `[CLEAN]`) — Pressing Escape on the unsaved personal preferences warning discards the draft**
   - **Root cause**: `packages/overlay/src/components/settings/memory-context/global-preferences-controller.ts:260-268` calls `showAppDialog` without `cancel: true` (hiding the Keep editing button and focusing Discard input) and treats the resolved `{ confirmed: boolean }` object as a truthy boolean, clearing the draft even on Escape dismissal.
   - **Fix**: Match the canonical unsaved-draft confirmation pattern: add a re-entry guard, pass `kind: "warning"`, `cancel: true`, `cancelLabel: t("mission_board.unsaved.keep")`, `okLabel: t("mission_board.unsaved.discard")`, `okTone: "danger"`, `openingGuard`, and `returnFocusTarget` restoring the textarea on cancel; discard and collapse ONLY when `result.confirmed === true`.

5. **`CR-02` (P2 · Visual & Layout · `[CLEAN]`) — Git history commit diff clips all changed lines at maximum scroll at 150% zoom**
   - **Root cause**: In `packages/overlay/src/styles/surfaces/changes.02-review.css:51-57`, `.git-commit-review` and `.git-commit-review > .file-changes-view` inherit `flex: 1 1 0; overflow: hidden;` with `min-height: calc(240px * var(--ui-scale))`, shrinking and clipping the nested commit `FileChangesView` instead of letting it expand inside the outer `.file-changes-body > .file-changes-view` scroller.
   - **Fix**: Set `flex: 1 0 auto; overflow: visible;` on `.git-commit-review` and `.git-commit-review > .file-changes-view` so the entire commit diff (header, file list, and diff rows) contributes to the single outer review scroller with zero hidden-overflow clipping.

6. **`CR-03` (P2 · Focus & Keyboard · `[CLEAN]`) — Opening an archived conversation from Settings leaves keyboard focus on another project**
   - **Root cause**: `closeConfigDialog()` always triggers `ConfigDialogHost.tsx` return-focus restoration to the pre-settings active element (e.g. another project's sidebar row), and `selection-state.tsx` clears its `archiveFocus` intent before `#archivedWorkNotice` is mounted and focusable.
   - **Fix**:
     - Add `closeConfigDialogWithoutReturnFocus()` and `consumeSuppressConfigReturnFocus()` in `services/config-dialog-control.ts` (preserving zero-arg `closeConfigDialog()` callback signature) and honor suppression in `ConfigDialogHost.tsx` so archive navigation skips stale pre-settings return focus.
     - In `app/selection-state.tsx`, call `closeConfigDialogWithoutReturnFocus()` when opening an archived item from Settings, track genuine user focus interruptions separately from transient `body`/disconnected-trigger/`#chatScroll` focus states, and observe `#chatMessagePane` until `#archivedWorkNotice` is mounted and visible before focusing it.

7. **`CR-04` (P2 · Focus & Keyboard · `[CLEAN]`) — Escape closes the expanded spreadsheet before dismissing its cell context menu**
   - **Root cause**: `univer-spreadsheet-adapter.js` does not intercept Escape when Univer's `IContextMenuService` is visible, and `utils/top-layer.ts` `onEscapeBubble` stops propagation and closes `[data-artifact-workspace]:popover-open` while leaving Univer's portaled menu open over the conversation.
   - **Fix**:
     - Resolve `IContextMenuService` from `@univerjs/preset-sheets-core` in `univer-spreadsheet-adapter.js`. On plain Escape in capture phase, when `contextMenuService?.visible` is true, call `event.preventDefault()`, `event.stopPropagation()`, `event.stopImmediatePropagation()`, `contextMenuService.hideContextMenu()`, and restore focus to the spreadsheet host.
     - Expose `dismissTransientMenus()` on the mounted spreadsheet runtime and call it in `SpreadsheetArtifact.tsx` when closing the expanded workspace and in `dispose()`.
     - Recognize open Univer/Radix popups (`section.univer-popup:is(.univer-popup-enter, .univer-popup-enter-active, .univer-popup-enter-done)`, `[data-u-context-menu-submenu]`, `[data-u-comp="rect-popup"]:not(.univer-hidden)`, `[data-radix-popper-content-wrapper]:has([role="menu"], [role="listbox"])`) in `utils/top-layer.ts` `hasBlockingModalLayer` so active portaled spreadsheet menus always dismiss before the workspace closes without being blocked by Univer's permanently mounted off-screen idle `<section class="univer-popup">` wrapper.

8. **`CR-05` (P3 · Localization · `[OVERLAPS_DIRTY]` on shared i18n) — English continuous-goal progress displays `"1/1 turns"`**
   - **Root cause**: `components/ContinuousGoalControl.model.tsx:78-81` calls `t("floating_hud.goal_turns_progress", ...)` with a hardcoded plural string instead of `tc(...)` plural selection.
   - **Fix**: Use `tc("floating_hud.goal_turns_progress", progress.limit, ...)` and `tc("floating_hud.goal_tokens_progress", progress.limit, ...)` in `ContinuousGoalControl.model.tsx`, and upgrade both keys in `en-US.json` and `zh-CN.json` to plural `{ one, other }` entries (hunk-isolated via blob-hash staging on commit).

---

## Verification Plan

1. **Backend Positive Contract Tests & Typecheck**:
   - New focused suite `packages/opencorvus/test/round29-slices-cq-cr-remediation.test.ts` covering `CQ-01` (remapped `copySources`, `AssistantDiagnostics`, user `extra`, snapshot admission check, and full `export -> import --new-id -> rollout -> import-rollout` round trip), `CQ-02` (accurate `--new-id` + rollout recovery message in `ImportDeletedSessionFencedError`), and `CQ-03` (embedded TypeScript `code_intel` `references` across files without `tsconfig.json` and `document_symbols` with 1-based coordinates).
   - Regression runs: `round23-slices-cc-cd-remediation.test.ts`, `round23-slices-em-eo-remediation.test.ts`, `round52-backend-astra-remediation.test.ts`, `round25-slices-cg-ch-remediation.test.ts`.
   - `bun run --cwd packages/opencorvus typecheck` & `bun run check:module-topology`.
2. **Overlay Pure-Logic Tests, Checks & Production Build**:
   - New pure-logic suite `packages/overlay/test/round29-slices-cr-remediation.test.ts` covering `CR-05` singular/plural English & Chinese goal progress formatting and `CR-04` `hasBlockingModalLayer` Univer/Radix popup recognition.
   - `bun run --cwd packages/overlay check:i18n`, `check:css-tokens`, `typecheck`, `build:vite`.
3. **Visible Headed Chrome Visual Verification (`scratch/verify-cr-runner.mjs`)**:
   - Isolated ports `19876`/`19877`, `headless: false`, Node.js Playwright, `--force-device-scale-factor=1`, byte-verified `servedBundle === distBundle`, 0 non-streaming calls, 0 `pageerror`, 0 surviving listeners.
   - Exercise and screenshot `CR-01` (EN + ZH at `1024×760` `150%` showing Keep editing + Discard input buttons, Escape preserves draft and returns focus to textarea), `CR-02` (Git history commit diff at `1024×760` `150%` in Split & Unified showing actual changed code lines scrolled cleanly into view), `CR-03` (Archive Open from Settings focuses `#archivedWorkNotice` in Project B, pressing `Enter` stays on Project B!), `CR-04` (expanded spreadsheet right-click cell menu -> first Escape dismisses ONLY the menu while spreadsheet stays expanded -> second Escape closes expanded spreadsheet cleanly), and `CR-05` (`0/1 turn` and `1/1 turn` in English + `1/1 轮` in Chinese).
   - Manually inspect EVERY verification screenshot at high resolution via `read_file`.
4. **Repo Gates, Merge & Push**:
   - `bun run docs:check -- --treeish HEAD`, `bun run api:routes-check -- --treeish HEAD`, `bun run check:architecture-index`, `bun run check:module-topology`.
   - Fetch + merge `origin/main`, inspect `origin/main..HEAD`, push `origin main`, verify ancestor on `origin/main`, and confirm preservation of all 8 pre-existing sibling dirty entries.

---

## Delivery Ledger

### Commits (Scoped, Sibling Dirty Entries Preserved)
- **Backend (`CQ-01`..`CQ-03`)**: `dc898883286a97c16cae78a7c7a863cd1d1ed808` — `fix(opencorvus): remediate Round 29 Slice CQ backend findings (CQ-01..CQ-03)`
  - `packages/opencorvus/src/cli/cmd/import.ts`: Full `remapSessionSnapshotIDs` rebinding (`copySources[].partID`, `AssistantDiagnostics.rebind`, user `extra.structured_output_enforcement` / `extra.stop_hook` / `extra.sourceArtifactID`, compaction checkpoint attachment locators, MCP-app text metadata) + accurate bilingual `ImportDeletedSessionFencedError` guidance for `--new-id` and rollout transfer.
  - `packages/opencorvus/src/session/index.ts`: Local `copySources[].partID` admission validation in `Session.importSnapshot`.
  - `packages/opencorvus/src/lsp/typescript-service.ts` & `packages/opencorvus/src/lsp/manager.ts`: Embedded TypeScript LSP `ensureWorkspaceFiles()` discovery without `tsconfig.json`, `documentSymbols` via `ts.LanguageService.getNavigationTree` (handling both `scriptElement` and ES-module `moduleElement` roots), and full 6-action parity (`hover`, `definition`, `references`, `document_symbols`, `workspace_symbols`, `diagnostics`).
  - `packages/opencorvus/test/round29-slices-cq-cr-remediation.test.ts` (3 focused positive contract tests, 33 assertions) & `packages/opencorvus/test/round23-slices-em-eo-remediation.test.ts` (updated pre-CM-04 `serverID: "ts"` expectation).
- **Overlay UI (`CR-01`..`CR-05`)**: `e9541039c104ee862f1c3e6e6e1e074a36e81d83` — `fix(overlay): remediate Round 29 Slice CR desktop Web UI findings (CR-01..CR-05)`
  - `packages/overlay/src/components/settings/memory-context/global-preferences-controller.ts`: Unsaved-input warning dialog with `cancel: true`, `Keep editing` default focus, `Discard input` danger button, re-entry guard, `returnFocusTarget` to textarea, and strict `result.confirmed === true` check.
  - `packages/overlay/src/styles/surfaces/changes.02-review.css`: `.git-commit-review` and `.git-commit-review > .file-changes-view` set to `flex: 1 0 auto; overflow: visible;` for single-scroller full-height Git history commit diffs at 150% zoom.
  - `packages/overlay/src/services/config-dialog-control.ts`, `packages/overlay/src/components/ConfigDialogHost.tsx`, `packages/overlay/src/app/selection-state.tsx`: Suppress stale pre-settings return focus when opening an archived conversation from Settings and focus `#archivedWorkNotice` once mounted and visible.
  - `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js`, `packages/overlay/src/components/interactive-artifact/SpreadsheetArtifact.tsx`, `packages/overlay/src/utils/top-layer.ts`: Univer `IContextMenuService` capture-phase Escape interception, `dismissTransientMenus()` cleanup on workspace close/dispose, and exact active Univer popup selector `section.univer-popup:is(.univer-popup-enter, .univer-popup-enter-active, .univer-popup-enter-done)` + `[data-u-context-menu-submenu]` + `[data-u-comp="rect-popup"]:not(.univer-hidden)`.
  - `packages/overlay/src/utils/continuous-goal-presentation.ts`, `packages/overlay/src/components/ContinuousGoalControl.model.tsx`, hunk-isolated `packages/overlay/src/i18n/en-US.json` & `zh-CN.json`: `tc()` singular/plural goal turn and token budget formatting.
  - `packages/overlay/test/round29-slices-cr-remediation.test.ts` (2 pure-logic unit tests, 10 assertions).
- **Spec & Indexes**: Committed alongside updated `specs/README.md` and `specs/records/2026-12/README.md` (hunk-isolated via blob-hash staging).

### Verification Evidence
- **Backend**:
  - `bun run --cwd packages/opencorvus typecheck`: exit 0.
  - `bun test packages/opencorvus/test/round29-slices-cq-cr-remediation.test.ts`: 3 pass, 0 fail (33 `expect()` calls).
  - Regression suites (`round23-slices-cc-cd`, `round23-slices-em-eo`, `round25-slices-cg-ch`, `round52-backend-astra`): 20/20 pass, 0 fail.
- **Overlay**:
  - `bun run --cwd packages/overlay test:unit test/round29-slices-cr-remediation.test.ts test/round28-slices-cp-remediation.test.ts`: 5 pass, 0 fail (28 `expect()` calls).
  - `bun run --cwd packages/overlay check:i18n`: ok (2 locales, 6144 top-level keys).
  - `bun run --cwd packages/overlay check:css-tokens`: ok.
  - `bun run --cwd packages/overlay typecheck`: exit 0.
  - `bun run --cwd packages/overlay build:vite`: built cleanly (`packages/overlay/dist-vite/assets/main-BiQNH84E.js`, 6,156,104 bytes).
- **Visible Headed Chrome Visual Verification** (`scratch/verify-cr-runner.mjs`, isolated ports `19876`/`19877`, `headless: false`, `--force-device-scale-factor=1`, byte-verified `main-BiQNH84E.js`, 10 streaming / 0 non-streaming LLM calls, 0 `pageerror`, 0 surviving listeners on `19876`/`19877`, all 12 screenshots manually inspected at high resolution):
  - `01-cr01-guard-en-150.png`, `02-cr01-preserved-en-150.png`, `03-cr01-guard-zh-150.png` (`CR-01` EN/ZH guard + Escape draft preservation & textarea focus return).
  - `04-cr02-history-split-zh-dark-150.png`, `05-cr02-history-unified-en-light-150.png` (`CR-02` Git history diff Split Dark ZH & Unified Light EN at 150%, `scrollHeight: 1061`, `scrollTop: 524`, all changed lines visible).
  - `06-cr05-goal-singular-en-150.png`, `07-cr05-goal-zh-150.png` (`CR-05` `Budget reached · 1/1 turn` & `已达预算 · 1/1 轮`).
  - `08-cr04-sheet-menu-open-zh-150.png`, `09-cr04-sheet-first-escape-zh-150.png`, `10-cr04-sheet-second-escape-zh-150.png` (`CR-04` right-click cell menu open -> first Escape dismisses only menu while spreadsheet stays open -> second Escape closes expanded spreadsheet cleanly and restores focus to Expand button).
  - `11-cr03-archive-opened-focused-en.png`, `12-cr03-archive-after-enter-en.png` (`CR-03` Archive Open from Settings focuses `#archivedWorkNotice` in `project-cr-b` and `Enter` stays on archived chat with visible focus ring rather than switching to `project-cr-a`).
