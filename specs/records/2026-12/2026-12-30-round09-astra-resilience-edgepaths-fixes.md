# Round 9 / 10 — Astra Live GUI E2E Audit & Fixes (Reload, Reconnect, Concurrency, Edge Paths, Non-Git & Malformed Inputs)

- **Date:** 2026-12-30
- **Round:** 9 of 10 (`让astra持续做10轮修复` + `用6.3ASTRA，不要用luna`)
- **Auditors:**
  - **Astra 9A** (`7a367578-d3f4-407c-a9fa-b7ee98ec866e`, isolated port `19967`, read-only): Reload Hydration, Backend Kill/Restart Auto-Reconnect, Rapid Cross-Chat Concurrency & Dark `150%` `zh-CN` Resilience. (`14/14` `openai/gpt-6.3-astra`, `0` uncaught `pageerror`s, `0` unexpected `4xx`/`5xx`, 36 screenshots visually inspected.)
  - **Astra 9B** (`470489e1-756e-42d5-be66-dbbb52d6f385`, isolated port `19968`, read-only): Edge Paths (Unicode/CJK/Spaces/`#`/`()`/`[]`/accents), Empty & Non-Git Folders, Malformed Inputs & Defensive Error Recovery. (`7/7` `openai/gpt-6.3-astra`, `0` uncaught `pageerror`s, `0` HTTP `5xx`, 40 screenshots visually inspected.)

---

## Recall

### User Requirements
1. Execute Round 9 of 10 continuous Astra-audited live Graphical User Interface (GUI) end-to-end fixing rounds across the OpenCorvus desktop/web workbench.
2. Strictly lock **100%** of live Large Language Model (LLM) audit and verification traffic to **`openai/gpt-6.3-astra`** (`modelID: "gpt-6.3-astra"`), never `gpt-5.6-luna`, verified directly against persisted SQLite `opencorvus.db` assistant rows.
3. Root-cause fix every confirmed defect from both Astra 9A and Astra 9B with zero conflicts against unrelated dirty files in the shared working tree.

### Hard Constraints (`AGENTS.md`)
- Complete depth & impact analysis and commit the written plan to `specs/` before editing source files.
- Single source of truth per capability; no shadow state, no fallback/compatibility layers, no UI automated tests.
- Focused positive non-UI unit contract tests verifying every changed contract.
- Visible Chromium GUI verification (`headless: false`) via Windows Node.js Playwright + high-resolution manual screenshot inspection (`MediaResolution: "high"`).
- Preserve all unrelated parallel-task dirty files in the shared workspace (`matrix.ts`, `experimental.ts`, `vcs.ts`, `tool.details.ts`, `tool.receipts.ts`, unrelated hunks in `en-US.json`/`zh-CN.json`/`specs/README.md`/`specs/records/2026-12/README.md`, `?? .json`).
- Run targeted checks, update `specs/README.md` & `specs/records/2026-12/README.md`, verify `check:architecture-index`, commit cleanly, fetch/merge upstream if needed, and push to `origin/main`.

### Files Inspected & Repo-Wide Searches Completed
- High-resolution visual inspection of screenshots from Astra 9A (`14`, `16`, `24`, `34`) and Astra 9B (`04`, `16`, `25`, `37`).
- Source & contract files read:
  - `packages/overlay/src/app/OverlayComposer.tsx`, `packages/overlay/src/services/conversation-session.ts`, `packages/overlay/src/services/chat.ts`, `packages/overlay/src/services/chat.session.ts`, `packages/overlay/src/store/messages.ts`, `packages/overlay/src/app/navigation.ts`
  - `packages/overlay/src/services/init.ts`, `packages/overlay/src/services/init.restore.ts`, `packages/overlay/src/services/stream-reconnect.ts`, `packages/overlay/src/store/app.ts`, `packages/overlay/src/components/App.tsx`
  - `packages/overlay/src/components/ui/RailNoticeCard.tsx`, `packages/overlay/src/styles/surfaces/conn-banner.css`, `packages/overlay/src/styles/surfaces/sidebar.css`, `packages/overlay/src/styles/surfaces/work-ledger.css`, `packages/overlay/src/components/App.sidebar.tsx`, `packages/overlay/src/components/work-ledger/views.tsx`
  - `packages/overlay/src/services/right-dock-controller.ts`, `packages/overlay/src/services/right-dock-file-sync.ts`, `packages/overlay/src/services/file-workbench/tab-admission.ts`, `packages/overlay/src/components/FileEditorPane.preview-navigation.ts`, `packages/overlay/src/components/FileEditorPane.draft-actions.ts`, `packages/overlay/src/app/overlay-state.tsx`, `packages/overlay/src/app/selection-state.tsx`
  - `packages/overlay/src/components/project-runtime/runtime-shell.tsx`, `packages/overlay/src/styles/surfaces/conversation.07-runtime-status.css`
  - `packages/overlay/src/utils/file-change-summary.ts`, `packages/overlay/src/components/session-change-groups.ts`, `packages/overlay/src/components/ConversationArtifactSummary.tsx`, `packages/overlay/src/services/diff.ts`
  - `packages/overlay/src/components/changes-read.ts`
  - `packages/overlay/src/services/workspace/selection.ts`, `packages/overlay/src/i18n/en-US.json`, `packages/overlay/src/i18n/zh-CN.json`
  - `packages/overlay/src/services/permission-mode.ts`, `packages/overlay/src/components/ComposerPermissionControl.tsx`
  - `packages/overlay/src/services/browser-preview-native.ts`, `packages/transport-protocol/src/native/preview.ts`, `packages/util/src/http-url.ts`
- Existing unit tests checked: `right-dock-persistence.test.ts`, `diff-change-group-identity.test.ts`, `recorded-tool-comparison.test.ts`, `review-focus-session-scope.test.ts`, `browser-preview-native.test.ts`, `workspace-startup-restore.test.ts`, `slices-bs-bt-coherence.test.ts`, `wave45-controller-splits.test.ts`.

---

## Root-Cause Fix Plan (`R9-01` – `R9-10`)

### `R9-01` (P1 — Astra 9A `#4`): Clean Loading File Tab in Closed Right Dock Blocks Cross-Project Navigation & Pops Dock Open
- **Symptom:** Switching to a project whose persisted Right Dock is closed (`saved.open === false`) with a saved file tab (`README.md`) and then clicking a chat in another project silently swallows the click, pops the closed Right Dock back open, and displays `"The file is ready. Try your action again."`
- **Root Cause:** `FileEditorPane.draft-actions.ts` registers `isBusy` (`!resourceReady() || saving() || reloading()`) as the navigation admission blocker. Even when a file tab is **clean and not saving** (`!dirty() && !saving()`), its initial background read (`!resourceReady()`) causes `prepareFileTabsAdmission` to return `{ status: "busy" }`, setting `fileEditorNavigationBlockedTabID` and triggering `onBlockedFileTab` -> `showRightDockForExplicitAction()`.
- **Fix:**
  - Export pure helper `isFileEditorNavigationBusy({ saving, dirty, resourceReady, reloading })` in `packages/overlay/src/services/file-workbench/tab-admission.ts` returning `saving || (dirty && (!resourceReady || reloading))`.
  - Use `isFileEditorNavigationBusy` in `FileEditorPane.draft-actions.ts` for `registerFileEditorBeforeNavigate`'s `isBusy` callback so only in-flight saves or dirty tabs awaiting stabilization block navigation; clean read-only loading tabs never block cross-project switches or hijack a closed Right Dock.

### `R9-02` (P1 — Astra 9A `#2`): Transient Backend Drop During Reload Leaves Permanent Non-Dismissible Link Error After Reconnect
- **Symptom:** Dropping the backend mid-reload while hydrating `?session=...&directory=...` shows a permanent red `"Could not open this workspace link"` banner with no Retry/dismiss button, wipes the launch URL intent, and never recovers or clears the banner after automatic reconnection (`Online`).
- **Root Cause:** `packages/overlay/src/services/init.ts` treats all `"link"` restore errors as permanent (`retry: undefined`), unconditionally clears `initialLocation = undefined` after the failed startup pass, and never clears `workspaceLocationError` or retries the launch location when `recoverWorkspace` reconnects.
- **Fix:**
  - Export pure helper `isTransientWorkspaceLocationError(error: unknown): boolean` in `packages/overlay/src/services/init.restore.ts` (`false` for `WorkspaceLocationError` and `ApiError` with `400 <= status < 500`; `true` for network/fetch failures, timeouts, and `5xx`).
  - In `packages/overlay/src/services/init.ts`:
    - Return `"ok" | "transient" | "permanent"` from `settleWorkspaceRestore`.
    - On `"ok"`, clear `appStore.workspaceLocationError` (`setAppStore("workspaceLocationError", null)`).
    - When a startup `"link"` restore fails with a transient error: report it as retryable (`kind: "restore"` with a working `retry` callback), call `requestOfflineProbe()` so the connection monitor transitions offline without waiting 10s, and **keep `initialLocation` intact** (do not set `initialLocation = undefined`) so the next healthy `recoverWorkspace` reconnect automatically retries the exact original URL link when `ownsStartupIntent()` still holds, clearing the banner on recovery.

### `R9-03` (P1 — Astra 9A `#1`): Rapid Cross-Chat Switch During New-Chat Submission Leaves Orphaned 0-Message Session & Drops Prompt
- **Symptom:** Submitting a prompt on a project's Home composer and rapidly clicking another chat (~200ms later) leaves an orphaned 0-message `"Work"` session on the server and silently drops the submitted prompt.
- **Root Cause:** `OverlayComposer.tsx` performs `createConversationSession(...)` followed by `panelMessage(...)` in two sequential steps. When navigation bumps `selectEpoch` while `POST coding/:experience/session` is in flight or just returned, `conversation-session.ts` and `OverlayComposer.tsx` throw `AbortError("Conversation submission superseded")` *after* the server already created the empty session, abandoning it without dispatching the user's committed prompt.
- **Fix:**
  - Add `allowBackgroundCompletion?: boolean` to `createConversationSession` / `createGlobalConversationSession` (`packages/overlay/src/services/conversation-session.ts`): if navigation occurs *before* the `POST`, still abort cleanly; if navigation occurs *after* `POST` already committed `response.session`, record the session row, move the draft to the new session key, skip `selectConversationSession` (preserving the user's active navigation target), and return `{ sessionID, directory }` (via existing string return + `onSessionCreated(id, directory)` callback so existing callers remain unchanged).
  - Add `backgroundDispatch?: boolean` to `promptSessionMessage` (`packages/overlay/src/services/chat.session.ts`): dispatches the committed first prompt to `POST session/:id/message` under `isApiAuthorityCurrent(authority)` without clobbering the active chat's `chatRequest` or transcript projection, settling `onAccepted` cleanly.
  - Wire `OverlayComposer.tsx` so when `!ownsCreatedSession()` after session creation committed, it dispatches the submitted message via `promptSessionMessage(..., { backgroundDispatch: true })` and refreshes the Work Ledger — zero orphaned 0-message sessions, zero dropped prompts, zero focus hijack.

### `R9-04` (P1 — Astra 9A `#3`): Dark `150%` Zoom Left-Rail Notice Tray Starves Projects List to `24px`
- **Symptom:** At Dark `150%` zoom (`1280×800`, `zh-CN`), two stacked `.rail-notice-tray` cards floating `calc(48px * var(--ui-scale))` (`72px`) above the viewport bottom plus un-clamped static nav row heights (`37.5px` each) shrink `[data-ui="work-ledger-projects-scroll"]` to only `~24px` visible height.
- **Root Cause:** `conn-banner.css` hardcodes `bottom: calc(48px * var(--ui-scale))` (leaving wasted dead air above `.sidebar-footer` at `150%`), `RailNoticeCard.tsx` folds that dead air into `--rail-notice-tray-clearance`, and `sidebar.css` `@media (max-height: 820px)` scales static nav rows linearly with `--ui-scale` (`calc(25px * 1.5) = 37.5px`) instead of capping row height for compact viewports.
- **Fix:**
  - In `RailNoticeCard.tsx`: measure actual `.sidebar-footer` height when the rail is expanded and set `--rail-notice-tray-bottom` cleanly (`footerHeight + 6px`) alongside accurate `--rail-notice-tray-clearance`, removing dead air at `150%` zoom.
  - In `conn-banner.css`: bind `.rail-notice-tray` `bottom` to `var(--rail-notice-tray-bottom, calc(44px * var(--ui-scale)))` and tighten tray padding/item `min-height` at `@media (max-height: 820px)`.
  - In `sidebar.css`: under `@media (max-height: 820px)`, cap static nav button heights via `min(calc(25px * var(--ui-scale)), 30px)` and primary action via `min(calc(28px * var(--ui-scale)), 34px)` (zero visual change at `100%` zoom; reclaims `~130px` at `150%` zoom so projects and chats remain cleanly readable above the notice tray).

### `R9-05` (P1 — Astra 9B `#1`): Text Overlap in Project Runtime Dropdown `Recorded changes` Row
- **Symptom:** In `#projectRuntimeStatusPanel`, `"Recorded changes"` and `"Combined counts unknown"` paint directly on top of each other.
- **Root Cause:** `.project-runtime-info-row` (`conversation.07-runtime-status.css`) uses `grid-template-columns: var(--project-runtime-leading-icon-column) minmax(0, 1fr) auto`, while the middle label `<span>` lacks `min-width: 0; overflow: hidden; text-overflow: ellipsis` inside `.oc-button` (`white-space: nowrap`), overflowing over column 3.
- **Fix:**
  - Add `.project-runtime-info-label` class to the label `<span>` elements in `packages/overlay/src/components/project-runtime/runtime-shell.tsx`.
  - Style `.project-runtime-info-label` with `min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` and constrain `.project-runtime-change-totals` with `min-width: 0; max-width: 100%; overflow: hidden; text-overflow: ellipsis;` in `packages/overlay/src/styles/surfaces/conversation.07-runtime-status.css`.

### `R9-06` (P2 — Astra 9A `#5` & Astra 9B `#2`): Duplicate File Change Records (`Saved comparison` + `Tool edits`), `"Combined counts unknown"`, & Raw `ses_*` ID Leak
- **Symptom:** Every single live file edit in both Git and non-Git sessions renders 2 duplicate records (`Saved comparison · ses_...` and `Tool edits · Assistant`), degrading aggregate counts to `File changes · 2 records` / `Combined counts unknown` and exposing raw `ses_*` IDs in user-facing labels.
- **Root Cause:** `mergeChangeGroups([...loaded, ...saved])` keeps both `tool_interval` (from transcript tool parts) and `saved_session_interval` (from `board.changes`) for the same `sessionID` even when they record the exact same file comparison; `summarizeFileChanges` sees duplicate `openPath` and nulls totals; `changeGroupLabel` falls back to raw `group.sessionID` for `saved_session_interval`.
- **Fix (`packages/overlay/src/utils/file-change-summary.ts`):**
  - Export and wire redundant-projection deduplication inside `mergeChangeGroups`: when a `saved_session_interval` group for `sessionID` contains a file change identically covered by a complete `tool_interval` change for the same `sessionID` (same normalized relative file path, status, `isText`, `additions`, `deletions`, and matching `before`/`after` when both carry text sides), suppress the duplicate `saved_session_interval` entry, recompute `summarizeFileChanges` on remaining saved entries, and drop the saved group if empty. Uncovered saved entries (e.g., older unhydrated history or shell edits) remain preserved.
  - In `changeGroupLabel`, omit raw `group.sessionID` for `saved_session_interval` without `agentID` so user-facing copy reads cleanly as `"Saved comparison"` / `"已保存的比较"` without leaking internal `ses_*` identifiers.

### `R9-07` (P2 — Astra 9B `#3`): Spurious HTTP `412` + Console Error on `Review -> Git` for Non-Git Folders
- **Symptom:** Opening `Review -> Git` (or `Branch`) on a non-Git folder fires `GET /vcs/status` (or `GET /vcs/diff?mode=branch`), producing HTTP `412` (`VcsPrerequisiteError: not_git`) and a browser `console.error` even though `boardStore.vcs` already reported `initialized: false`.
- **Root Cause:** `changes-read.ts` does not short-circuit `vcsScopeKey` when `boardStore.vcs` already confirms the active directory is not a Git repository.
- **Fix (`packages/overlay/src/utils/changes-panel-state.ts` & `packages/overlay/src/components/changes-read.ts`):**
  - Export pure helper `isKnownUninitializedGitWorkspace(directory, vcsDirectory, vcs)` using `projectDirectoryKey` normalization.
  - Short-circuit `vcsScopeKey()` to `false` and return `t("diff.vcs.not_git")` from `prerequisiteNotice()` when `knownNotGit()` is true (`0` HTTP `412` requests, `0` console errors; automatically resumes loading if `Init Git` sets `initialized: true`).

### `R9-08` (P2 — Astra 9B `#4`): Misleading Task-Creation Copy in `Init Git` Prompt When Opening Non-Git Folder
- **Symptom:** With `initGit: true`, opening a non-Git folder via `+ -> Use existing folder` shows `"This directory is not a git repository. Initialize it now to create the task?"` even though no task is being created.
- **Root Cause:** `packages/overlay/src/services/workspace/selection.ts:285` reuses `t("git.init_required")`.
- **Fix:** Add dedicated key `"git.init_directory_required"` to `packages/overlay/src/i18n/en-US.json` and `packages/overlay/src/i18n/zh-CN.json` (surgically staged alongside zero parallel-task hunks) and use it in `packages/overlay/src/services/workspace/selection.ts`.

### `R9-09` (P3 — Astra 9B `#5`): Transient `? Not loaded` Permission Badge Flash on Project Switch
- **Symptom:** Immediately after switching projects, `ComposerPermissionControl` briefly flashes `? Not loaded` before settling to `Full access`.
- **Root Cause:** In `packages/overlay/src/services/permission-mode.ts:323`, when a project switch resets `appStore.config = null` while `loadConfigInfo()` is in flight, `refreshSurfacePermissionMode` runs with `reload: false`, sees `!issue && !appStore.config`, and writes `{ ...target, issue: undefined, security: undefined }`, clearing `permissionModeLoading()` prematurely.
- **Fix:** Export pure helper `shouldDeferUnloadedPermissionRead({ reload, hasConfig, hasIssue })` in `packages/overlay/src/services/permission-mode.ts`; when `!reload && !hasConfig && !hasIssue`, call `writeRead(undefined)` so `permissionModeLoading()` remains `true` (`Loading...`) until either `appStore.config` hydrates or a real `configLoadIssues` error lands.

### `R9-10` (P3 — Astra 9B `#6`): Browser Preview Malformed-Host Diagnostic Misattributes Invalid URL Syntax
- **Symptom:** Submitting `http://invalid host name!!` in Browser Preview reports `"browser preview URL must use HTTP or HTTPS without credentials or internal hosts"` instead of `"browser preview URL must be a valid HTTP(S) address"`.
- **Root Cause:** WHATWG `new URL("http://invalid host name!!")` percent-encodes spaces instead of throwing, so `normalizeBrowserPreviewNativeUrl` falls through to `!isHttpBrowserPreviewUrl(url.href)` and throws the protocol/credentials/internal-host message instead of distinguishing invalid host syntax.
- **Fix (`packages/overlay/src/services/browser-preview-native.ts`):** Distinguish protocol/credentials/internal-host violations from malformed HTTP(S) host/port syntax so invalid hostnames like `http://invalid host name!!` throw `"browser preview URL must be a valid HTTP(S) address"` while `file://`, `javascript:`, credentialed URLs, and `tauri.localhost`/`ipc.localhost` keep the exact policy error contract.

### `R9-11` (P1 — Exposed During Live R9 Verification): Rapid Cross-Project Bounce & Passive Right-Dock File Restore Preempting User Navigation
- **Symptom:** Rapidly clicking `Project A` -> `Project B` within ~60ms (back to the originating conversation before `Project A`'s async session claim updates `selectedSource`), or clicking a chat while `dockPersistence.select` asynchronously restores a closed Right Dock file tab (`README.md`), allowed the older switch to win or silently dropped the click with `AbortError`.
- **Root Cause:**
  1. `isWorkspaceSelectionReady` in `packages/overlay/src/services/workspace/selection.ts` returned `true` (`{ kind: "unchanged" }`) without bumping `selectEpoch` even when a competing navigation already owned the current `selectEpoch`.
  2. `dockPersistence.openFile` (`packages/overlay/src/app/selection-state.tsx`) called `openFileEditor` -> `runTabAdmission` -> `prepareFileTabsAdmission`, incrementing `fileEditorNavigationGeneration` and superseding an active user navigation; additionally, `decideBeforeNavigate` in `FileEditorPane.draft-actions.ts` checked raw `isBusy()` (`!resourceReady()`) before `!dirty()`, returning `null` (`"cancelled"`) on clean background-loading tabs.
- **Fix:**
  - Track `lastAdmittedWorkspaceSelection` in `packages/overlay/src/services/workspace/selection.ts` so `isWorkspaceSelectionReady` returns `false` whenever a competing target owns the current `selectEpoch`, ensuring the user's latest click always supersedes the in-flight switch.
  - Add `{ passive: true }` support to `prepareFileTabsAdmission`, `openFileEditor`, and `openSourceFileEditor` (`tab-admission.ts`, `documents.ts`, `selection-state.tsx`) so background Right-Dock restoration yields to active user navigation without bumping `fileEditorNavigationGeneration` or forcing reveal.
  - Align `decideBeforeNavigate` (`FileEditorPane.draft-actions.ts`) with `isFileEditorNavigationBusy` so clean loading tabs never return `null` on `"leave"`.

---

## Verification Log

- **Focused Positive Non-UI Unit Contract Tests (`74/74` PASS across 8 suites):**
  - `packages/overlay/test/round09-resilience-edgepaths-contracts.test.ts` (`9/9` pass, 48 expectations: `R9-01`, `R9-02`, `R9-03`, `R9-06`, `R9-07`, `R9-09`, `R9-10`, `R9-11`)
  - Regression suites: `right-dock-persistence.test.ts` (`7/7`), `diff-change-group-identity.test.ts` (`5/5`), `recorded-tool-comparison.test.ts` (`22/22`), `review-focus-session-scope.test.ts` (`2/2`), `workspace-startup-restore.test.ts` (`20/20`), `slices-bs-bt-coherence.test.ts` (`2/2`), `wave74-overlay-contracts.test.ts` (`7/7`).
- **Static & Build Checks:**
  - `bun run --cwd packages/overlay check:css-tokens` -> PASS (`16,237` references, `300` acyclic tokens, `138` stylesheets).
  - `bun run --cwd packages/overlay typecheck` -> PASS (`0` errors).
  - `bun run ./packages/opencorvus/script/check/module-topology.ts --working-tree` -> PASS (`2,179` modules, `13,315` static edges, `0` cycles).
  - `bun run --cwd packages/overlay build:vite` -> PASS.
- **Live Visible-Chromium GUI Verification (`scratch/verify-r9-gui.cjs`, isolated port `19981`, `headless: false`, strictly `openai/gpt-6.3-astra`):**
  - **SQLite Model Telemetry:** `6/6` (`100%`) persisted assistant messages = `openai/gpt-6.3-astra` (`0` other models), `4` user turns, `0` uncaught `pageerror`s, `0` console errors, `0` unexpected HTTP `4xx`/`5xx`, `0` listeners remaining on port `19981`.
  - **Visual High-Res Verification (`11/11` screenshots inspected at `MediaResolution: "high"`):**
    - `01-r9-cjk-dedup-file-changes.png`, `02-r9-runtime-dropdown-no-overlap.png`, `03-r9-review-session-dedup.png`: Single edit to `src/费用 统计 (2026).ts` displays `File changes · 1 record` (`+1 -0`, `Tool edits · Assistant`), zero duplicate `Saved comparison · ses_*` row, zero `"Combined counts unknown"`, and `Recorded changes` + `+1 -0` in `#projectRuntimeStatusPanel` with `6px` separation (`overlaps: false`).
    - `04-r9-closed-dock-cross-switch.png`: Rapid bounce `projB -> projCJK -> projB` (`R9-11`) and closed Right-Dock `README.md` switch `projCJK -> projB` (`R9-01`) both landed on `PROJB-R9-OK` on 1st click with Right Dock remaining closed and composer showing `Loading…` (no `? Not loaded` flash, `R9-09`).
    - `05-r9-rapid-switch-no-orphan.png`: Rapid new-chat submit in `project-b-r9` + 120ms switch to `projCJK` stayed cleanly on `DONE-R9-CJK` while the new `project-b-r9` session completed in background (`messageCount: 2`, `zeroMsgOrphans: 0`, blue unread dot, `R9-03`).
    - `06-r9-offline-reload-banner.png`, `07-r9-post-reconnect-recovered.png`: Real backend kill mid-reload showed retryable `"Could not restore previous workspace"` banner (`hasPermanentLinkBanner: false`, `hasRetryButton: true`); backend restart automatically reconnected (`Online`), cleared the banner, restored `?sessionID=...` (`DONE-R9-CJK`), and completed live post-reconnect turn `RECONNECT-R9-OK` (`R9-02`).
    - `08-r9-dark150-zh-sidebar-clearance.png`: Dark `150%` `zh-CN` (`1280×800`) reclaimed `visibleProjectsHeight` from `24px` to **`198.25px`** (`trayOverlapsLedger: false`, both projects and chat row clearly readable above `.rail-notice-tray`, `R9-04`).
    - `09-r9-init-git-directory-copy.png`: `Init Git` modal displayed `"当前目录尚未初始化 Git 仓库。是否立即在此文件夹中初始化 Git？"` (`R9-08`).
    - `10-r9-nongit-review-zero-412.png`: Non-Git `Review -> Git` showed `"当前工作区尚未初始化为 Git 仓库。"` with **`0` HTTP `412`** requests and **`0` console errors** (`R9-07`).
    - `11-r9-browser-invalid-host-syntax.png`: Browser Preview `http://invalid host name!!` displayed `"browser preview URL must be a valid HTTP(S) address"` (`R9-10`).
