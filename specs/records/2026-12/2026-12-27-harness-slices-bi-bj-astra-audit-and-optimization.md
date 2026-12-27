# Harness Slices BI & BJ — Astra Real-Machine Audit & Root-Cause Optimization

- **Date**: 2026-12-27
- **Status**: Completed (12/13 confirmed findings root-caused and verified across backend & visible headed Chrome; 1 sibling-dirty finding `BI-04` explicitly deferred and tracked)
- **Audit Slices**:
  - **Slice BI** (Isolated Backend, Runtime, Scheduling, Questions, MCP, Worktree & CLI Audit, ports `18641`/`18643`/`18645`, read-only `gpt-6.3-astra` `xhigh`): 560 HTTP attempts (513 responses), 197 streaming LLM calls (0 non-streaming), 60 MCP requests, 59 SQLite read-only checks, 26 CLI subprocesses, 4 cold server restarts, 0 surviving listeners, 0 repository edits.
  - **Slice BJ** (Isolated Visible Headed Chrome Web UI Audit, ports `18642`/`18644`, isolated `dist-vite` snapshot, read-only `gpt-6.3-astra` `xhigh`): 286 screenshots captured & visually inspected across `zh-CN`/`en-US`, Light/Dark, `1440×900` and `1024×760` (`100%`/`110%`), 110 streaming LLM calls, 9 distinct interactive artifact renderers published, 4 Mission drafts dispatched, 2 scheduled automation runs, 0 page exceptions, 0 surviving listeners, 0 repository edits.

## Recall

- **Original User Request**: `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Hard Constraints (`AGENTS.md`)**:
  - Author this spec with `Recall` and deep root-cause / horizontal systemic analysis BEFORE editing any source file; update `specs/README.md` and `specs/records/2026-12/README.md` on completion.
  - Fix true root causes only; single source of truth; zero fallbacks, shadow state, compatibility layers, synthetic messages, or non-streaming LLM calls.
  - Mandatory horizontal systemic audit triggered by `BI-02` (concurrent compaction control / callback / owner convergence) AND `BI-01` (archived-session execution boundaries across all session turn entrypoints).
  - Non-UI fixes must have focused positive contract tests; zero negative-only tests; zero UI automated tests (no DOM/component/Playwright/snapshot/pixel tests).
  - UI fixes must respect both `zh-CN` and `en-US`, obey CSS token rules, and be verified visually in **visible headed Chrome** (Node.js Playwright `headless: false`, never Bun) with full-viewport screenshots manually inspected via `read_file`.
  - Shared workspace safety: preserve all concurrent sibling dirty edits (`server/routes/experimental.ts`, `server/routes/session/execution.ts`, `session/loop-active-turn.ts`, `mission/session.ts`, `server/routes/mission.ts`, `components/mission-create-model.tsx`, `i18n/{en-US,zh-CN}.json`); exact-path staging; sync OpenAPI/SDK/API docs/website-boundary from committed `HEAD`; merge `origin/main` cleanly before pushing; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- **Materials & Evidence Reviewed**:
  - Slice BI full report, evidence index, and teardown proof under `C:\Users\hengu\.gemini\antigravity\brain\224c65e9-f209-41ab-bbbc-6b58e23e3c75\scratch\slice-bi\`.
  - Slice BJ full report, screenshot index, teardown proof, and **9 defect screenshots manually inspected via `read_file`** (`191-luna-open.png`, `259-cmdbehind.png`, `263-buried.png`, `285-header-en.png`, `209-trapped.png`, `219-badreplace.png`, `179-back.png`, `248-early.png`, `94-search.png`) under `...\scratch\slice-bj\`.
  - Live `git status --short` verification confirming 12/13 findings (`BI-01`, `BI-02`, `BI-03`, `BI-05`, `BJ-01`–`BJ-08`) can be root-caused cleanly on 100% clean files with zero sibling overlap; `BI-04` (`server/routes/experimental.ts`) overlaps active sibling edits and is tracked explicitly (fix only if clean prior to commit, otherwise explicitly deferred with full evidence).
- **Acceptance Criteria**:
  - All 4 clean Slice BI backend defects (`BI-01`, `BI-02`, `BI-03`, `BI-05`) + horizontally discovered `POST /:sessionID/shell` archived-session bypass fixed at root cause with focused positive contract tests in `packages/opencorvus/test/harness-slices-bi-bj-astra-remediation.test.ts`.
  - All 8 clean Slice BJ UI/cross-layer defects (`BJ-01`–`BJ-08`) fixed at root cause with pure-logic tests in `packages/overlay/test/slices-bi-bj-coherence.test.ts` and visible headed Chrome real-machine screenshots manually inspected via `read_file`.
  - Backend tests, overlay pure-logic tests, `packages/opencorvus` / `packages/overlay` / `packages/sdk/js` `typecheck`, `check:i18n`, `check:css-tokens`, `build:vite`, `check:module-topology`, `check:architecture-index`, `api:routes-check --treeish HEAD`, and `docs:check --treeish HEAD` all pass.

---

## Horizontal Systemic Audits

### 1. Concurrency, Queue, Callback & Owner Convergence (`BI-02` — Mandatory `AGENTS.md` Audit)

`BI-02` exposed a systemic failure in `SessionLoop` control/callback settlement when two concurrent `manual_summarize` requests fail (`not_smaller`):

- **All Compaction & Turn Control Producers Audited**:
  - `POST /session/:sessionID/summarize` (`server/routes/session/messages.ts` -> `session/harness-driver.ts:304–323` -> `session/compaction-input.ts:320–323`): persists one `session_control` row (`kind: "manual_summarize"`) per request and attaches a `{ resultMode: "summary", summaryControlID }` callback.
  - Automatic / overflow compaction (`session/compaction-input.ts`, `kind: "compaction_request"`): triggered during an active user turn when context overflows.
  - Standby & peer prompt owners (`session/loop-wait.ts:65`, `session/loop.ts:272`, `session/loop-active-turn.ts:181`): already call `settledSummaryForControl` / `deliverSummary` which inspect `control.status === "failed"` and reconstruct the typed error via `summaryControlFailure(control)`.
- **Root Cause**:
  1. `executeCompactionControl` (`session/loop-compaction-control.ts:196`) durably marked `SessionControl.fail(...)`, then unconditionally threw `result.error` out of `runActiveTurn()` even for `manual_summarize` controls.
  2. `session/loop.ts:477–501` caught that thrown error, called `beginTermination(...)`, and ran `rejectCallbacks(error)` (`loop.ts:406–410`), blindly rejecting **every** attached callback in that owner generation (including unrelated concurrent `manual_summarize` waiters and ordinary reply waiters!).
  3. Any remaining pending `manual_summarize` controls stayed `pending` in SQLite `session_control`, poisoning the very next ordinary user message (`POST /session/:id/message`) with `502 CompactionSummaryInvalidError`.
  4. Additionally, `deliverSummary`'s existing `control.status === "failed"` branch (`loop.ts:428–436`) returned `true` unconditionally without checking `hasContinuationWork`, and `hasContinuationWork` (`loop.ts:241–252`) did not inspect remaining callbacks beyond a failed summary control or `MessageStore.hasPendingInput(sessionID)` when `result === undefined`.
- **Single-Source-of-Truth Root-Cause Fix (Zero Overlap with Dirty `loop-active-turn.ts`)**:
  1. In `session/loop-compaction-control.ts`:
     - Extend `compactionControlFailurePayload` / `summaryControlFailure` to preserve additional canonical configuration/model errors (`Provider.ModelNotFoundError`, `ConfigCandidateValidationError`, `MissingModelConfigError`) alongside `CompactionSummaryInvalidError`, `EmptySessionCompactionError`, `CompactionContinuationMissingError`, and `APIError`.
     - When `result.status === "failed"` on `input.control.kind === "manual_summarize"` and `!isExecutionCancellationError(result.error)` (and `!abort.aborted`), return `"stop"` instead of throwing, so `loop-active-turn.ts:475` hands off directly to `deliverSummary(target)` without aborting the owner generation.
     - Preserve throwing for `compaction_request` (auto-compaction failure must abort the overflowing turn) and for explicit execution cancellation.
  2. In `session/prompt/reply-callbacks.ts` & `session/prompt/state.ts`:
     - Add `hasCallbacksBeyondSummaryControl(sessionID, directory, summaryControlID)`.
  3. In `session/loop.ts`:
     - Update `hasContinuationWork` to check `hasCallbacksBeyondSummaryControl(sessionID, directory, summaryControlID) || MessageStore.hasPendingInput(sessionID)` when `result === undefined && mode === "summary" && summaryControlID !== undefined`.
     - In `deliverSummary` when `control.status === "failed"`: compute `continueWork = hasContinuationWork(undefined, "summary", control.id)`, update continuing/termination state (`markContinuingPromptGeneration` vs `clearContinuingPromptGeneration` + `beginTermination`), settle the active execution occurrence (`settleAcceptedExecutionOccurrence`), reject **only** `control.id`'s attached summary callbacks with `summaryControlFailure(control)`, and return `continueWork`.
     - Covers concurrent failed summaries, failed summary + concurrent ordinary reply, single failed summary clean owner release, peer standby wakeups, and multi-project isolation.

### 2. Archived-Session Execution Boundaries (`BI-01` — Horizontal Ingress Audit)

Audited every new-turn execution entrypoint across `packages/opencorvus/src/session/` and `packages/opencorvus/src/server/routes/session/`:

| Entrypoint | Archived Check Before Fix | Fix |
|---|---|---|
| `POST /session/:id/message` (`session/harness-driver.ts:168`) | Checked `session.time.archived`, non-transactional | Reuse shared `assertSessionExecutionNotArchived` + transactional commit check |
| `POST /session/:id/inbox` (`session/inbox-view.ts:132`) | Checked transactionally | Already enforced (`SessionInbox.EditUnsupportedError`) |
| `POST /session/:id/command` (`session/command-exec.ts:180,266`) | **MISSING** (allowed full template expansion, MCP read, plugin hooks, and LLM turn on archived Chat) | Check `assertSessionExecutionNotArchived` before template/MCP/plugin side effects AND `assertSessionExecutionNotArchivedInTransaction` in immediate transaction before `prompt(...)` |
| `POST /session/:id/init` (`session/initialize.ts:19`) | **MISSING** (delegates to `SessionPrompt.command`) | Covered automatically via `SessionCommand.command` |
| `POST /session/:id/shell` (`session/shell-exec.ts:350,485`) | **MISSING** (allowed shell execution & appending turns onto archived Chat) | Check `assertSessionExecutionNotArchived` before sandbox/permission/process spawn AND `assertSessionExecutionNotArchivedInTransaction` inside `persistClaimedMessagePair` commit |
| `POST /mission/:id/wake` & `POST /mission/:id/inbox` | Already enforced | Preserved |
| Idempotent replay of already-accepted `messageID` (`execution.ts` -> `convergeExisting`) | Runs before `execute()` | Preserved (replaying an already-accepted identity continues to converge cleanly) |

---

## Confirmed Defect Matrix & Remediation Plan

### Slice BI — Backend & Harness Defects (5 Confirmed / 4 Clean + 1 Dirty-Overlap Tracked)

| ID | Sev | Scope | Clean Target Anchors | Root Cause & Root-Cause Fix |
|---|---|---|---|---|
| **BI-01** | P1 | `[CLEAN]` | `session/archive-target.ts`, `session/command-exec.ts`, `session/shell-exec.ts`, `session/harness-driver.ts` | Add single-source-of-truth `assertSessionExecutionNotArchived` + `assertSessionExecutionNotArchivedInTransaction` throwing `SessionInbox.EditUnsupportedError`; enforce pre-side-effect and at commit across `command`, `init`, `shell`, and `harness-driver`. (If `server/routes/session/execution.ts` becomes clean before commit, also include `"SessionInboxEditUnsupportedError"` in `commandExecutionErrors[400]`.) |
| **BI-02** | P1 | `[CLEAN]` | `session/loop-compaction-control.ts`, `session/loop.ts`, `session/prompt/reply-callbacks.ts`, `session/prompt/state.ts` | Return `"stop"` on non-cancellation `manual_summarize` failure so `deliverSummary` settles only `control.id`'s waiter, checks `hasContinuationWork`, and lets remaining controls or ordinary user messages execute cleanly. |
| **BI-03** | P2 | `[CLEAN]` | `server/routes/session/lifecycle.ts` | Declare `TaskCancellationIncompleteError` alongside `MissionSessionAuthorityError` in `PATCH /:sessionID` 409 response schema (matching `POST /:sessionID/abort`). |
| **BI-04** | P2 | `[OVERLAPS_DIRTY]` | `server/routes/experimental.ts` (currently modified by sibling task) | Undeclared `WorktreeCreateFailedError` / `WorktreeRemoveFailedError` in `/experimental/worktree` 400 unions. Do not touch sibling dirty file unless it becomes clean before commit; document explicitly in Backfill Record. |
| **BI-05** | P3 | `[CLEAN]` | `cli/cmd/session.ts` | Project `archived` timestamp in `session list --format json`, annotate `[archived]` / `[已归档]` in table display, and expose `--archived` boolean option (default `true`, supporting `--no-archived` / `--archived=false`) wired directly to `Session.list({ archived })`. |

### Slice BJ — Web UI & Cross-Layer Defects (8/8 `[CLEAN]`)

| ID | Sev | Scope | Clean Target Anchors | Root Cause & Root-Cause Fix |
|---|---|---|---|---|
| **BJ-01** | P1 | `[CLEAN]` | `packages/overlay/src/services/composer-model.ts`, `packages/overlay/src/app/ledger-missions.ts` | Persist resolved `{ model, variant }` onto the new Mission draft's canonical Session Config (`PATCH /session/:sessionID/config`) in `createMissionBoardDraft`, and in `dispatchMissionBoardDraft` resolve from the draft's canonical saved Session Config (`resolveMissionDraftDispatchModel`) before falling back to `resolveMissionModel`. Preview, draft inspection, explicit edits in draft composer, and Start now share one single source of truth. |
| **BJ-02** | P1 | `[CLEAN]` | `packages/overlay/src/utils/top-layer.ts` | Include `[data-artifact-workspace]:popover-open` in `hasBlockingModalLayer` so global shortcuts (`Ctrl+K`, `Ctrl+F`, `Ctrl+P`, etc.) cannot open or execute dialogs behind an expanded artifact; exclude the workspace element itself (`hasBlockingModalLayer(doc, element)`) inside `openArtifactWorkspace`'s own keyboard listener so workspace Escape/Tab continues to work while yielding to dialogs/menus opened inside the workspace. |
| **BJ-03** | P2 | `[CLEAN]` | `packages/overlay/src/store/session-usage.ts` (or `card-tree.ts`), `packages/overlay/src/components/hud-readings.tsx`, `packages/overlay/src/components/App.chat-title.tsx` | Share the canonical server-authoritative `SessionUsageSummary` already fetched by `hud-readings.tsx` with `App.chat-title.tsx` via pure `resolveChatTitleUsage`; display the identical session total (`73.6K`) when available, and label card-only estimates explicitly with `floating_hud.usage_title_loaded` while pending. |
| **BJ-04** | P2 | `[CLEAN]` | `packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css` | Make `.workspace-search-activity` a `size` container (`container: workspace-search / size;`) and at `@container workspace-search (height < 300px)` let `.workspace-search-panel` scroll as one unified surface with `.workspace-search-panel__body { flex: 0 0 auto; overflow-y: visible; min-height: calc(96px * var(--ui-scale)); }` so filters and all search hits remain reachable at every supported split divider position. |
| **BJ-05** | P2 | `[CLEAN]` | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`, `packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css` | Make `.file-editor-body` a `size` container (`container: file-editor-body / size;`) and at `@container file-editor-body (height < 240px)` enable vertical scrolling on `.file-editor-code` with `.cm-editor { height: auto; min-height: 100%; }` and `.cm-panels:has(.cm-search) { max-height: none; overflow-y: visible; }` so Find & Replace inputs/buttons and code lines never collapse into a 12px slit. |
| **BJ-06** | P2 | `[CLEAN]` | `packages/overlay/src/services/workspace-location.ts`, `packages/overlay/src/app/ledger-missions.ts`, `packages/overlay/src/app/navigation.ts`, `packages/overlay/src/services/conversation-session.ts`, `packages/overlay/src/services/task.ts`, `packages/overlay/src/app/bindings.ts` | Add `pushWorkspaceLocation` + `withWorkspaceHistoryNavigation` to push distinct user-initiated surface/session/mission/task transitions while keeping `replaceWorkspaceLocation` for normalization; install a `popstate` handler in `app/bindings.ts` that resolves `workspaceLocationFromSearch(window.location.search)` without pushing duplicate history entries so Browser Back/Forward returns cleanly between Mission and Missions board. |
| **BJ-07** | P3 | `[CLEAN]` | `packages/overlay/src/index.html`, `packages/overlay/src/main.tsx` | In browser mode (`!__TAURI_INTERNALS__`), keep the startup surface hidden/neutral (`color-scheme: light dark`, `visibility: hidden` on inner content) while reading the ONE canonical IndexedDB settings record (`opencorvus-settings` / `settings` / `"overlay"`) in the inline startup bootstrap, applying saved `theme` and `locale` before first visible startup paint (with a 150ms fallback to system theme + `navigator.language`). |
| **BJ-08** | P3 | `[CLEAN]` | `packages/overlay/src/components/right-dock/views.add.tsx`, `packages/overlay/src/app/WorkspacePanels.tsx` | Prevent Kobalte `DropdownMenu.Content`'s `onCloseAutoFocus` from pulling focus back to `.right-dock-add` when a catalog tool was explicitly selected (preserving Escape-cancel focus return), and route `onOpen("search")` -> `openWorkspaceSearchPanel()` and `onOpen("explorer")` -> `openExplorerPanel()` so typing immediately enters `#workspace-search-input`. |

---

## Verification Plan

1. **Backend Positive Contract Tests** (`packages/opencorvus/test/harness-slices-bi-bj-astra-remediation.test.ts`):
   - `BI-01`: Archived Chat rejects `POST /session/:id/command`, `POST /session/:id/init`, and `POST /session/:id/shell` with `400 SessionInboxEditUnsupportedError`, triggers 0 template/plugin/model/shell side effects, and preserves idempotent replay of a pre-archive `messageID`.
   - `BI-02`: Two concurrent failing `POST /session/:id/summarize` calls both settle cleanly as `200 false`, leave 0 pending `session_control` rows in SQLite, and the immediately following `POST /session/:id/message` succeeds with `200` and its own assistant reply; also verify a failing `manual_summarize` running alongside a concurrent ordinary message settles only the summary waiter while the ordinary message completes cleanly.
   - `BI-03`: OpenAPI `PATCH /session/{sessionID}` 409 response schema validates both `MissionSessionAuthorityError` and `TaskCancellationIncompleteError`.
   - `BI-05`: `SessionListCommand` / `formatSessionJSON` / `formatSessionTable` expose `archived` timestamp and `[archived]` marker, and `--archived=false` filters to active sessions only.
2. **Overlay Pure-Logic Tests** (`packages/overlay/test/slices-bi-bj-coherence.test.ts` — ZERO UI automated tests):
   - `BJ-01`: `resolveMissionDraftModelPatch` / `selectMissionDraftDispatchModel` preserves draft session model+variant over unrelated project default.
   - `BJ-02`: `hasBlockingModalLayer` detects `[data-artifact-workspace]:popover-open` for global shortcuts and excludes the workspace element itself while still detecting nested dialogs/menus.
   - `BJ-03`: `resolveChatTitleUsage` prefers authoritative session summary matching `sessionID`, and falls back to card aggregate with `floating_hud.usage_title_loaded` label when unavailable.
   - `BJ-06`: `workspaceLocationHref`, `pushWorkspaceLocation`, `replaceWorkspaceLocation`, and `withWorkspaceHistoryNavigation` push distinct transitions and replace during popstate restoration.
3. **Static & Build Gates**:
   - `bun run --cwd packages/opencorvus typecheck`, `bun run --cwd packages/overlay typecheck`, `bun run --cwd packages/sdk/js typecheck`
   - `bun run --cwd packages/overlay check:i18n`, `check:css-tokens`, `build:vite`
   - `bun run check:module-topology`, `check:architecture-index`, `api:routes-check -- --treeish HEAD`, `docs:check -- --treeish HEAD`
4. **Visible Headed Chrome Real-Machine Visual Verification** (Node.js Playwright `headless: false`, isolated ports `18646`/`18647`, fresh rebuilt `dist-vite` snapshot, every screenshot manually inspected via `read_file`):
   - `BJ-01`: Create draft under `Luna` (project default `Helios`) -> open draft -> confirm composer shows `Luna` -> return to Missions -> click Start -> confirm dispatched model is `bj/luna`!
   - `BJ-02`: Expand Document artifact -> press `Ctrl+K` and `Ctrl+F` -> confirm neither dialog opens behind the expanded artifact (`#commandPaletteInput` & `#conversationSearchInput` absent) -> press `Escape` once -> confirm expanded artifact closes cleanly!
   - `BJ-03`: Open multi-turn session -> hover title -> confirm title tooltip token total matches bottom HUD and `GET /session/:id/usage`!
   - `BJ-04`: Split right dock at 25% height (`1024×760`, `110%` scale) with Search + Replace + Include/Exclude filters open -> confirm results remain reachable & visible by scrolling (`scrollHeight > clientHeight`, hits visible)!
   - `BJ-05`: Split right dock at 25% height (`1024×760`, `110%` scale) with File Editor Find & Replace (`Ctrl+H`) open -> confirm full Find & Replace inputs/buttons render unclipped!
   - `BJ-06`: Visit Missions board -> open Mission -> press Browser Back -> confirm return to Missions board (`?surface=mission-board`) -> press Forward -> confirm return to Mission!
   - `BJ-07`: Switch Appearance to `zh-CN` Dark -> reload -> capture early startup frame & settled frame -> confirm ZERO English light flash!
   - `BJ-08`: Open Right Dock `+` menu -> click Full-text Search -> type immediately -> confirm `#workspace-search-input` receives focus & text!

---

## Backfill Record

- **Delivered Commits**:
  - `79797e371` (`fix(opencorvus)`): Slice BI backend root-cause fixes (`BI-01` archived-session execution boundaries across `command`/`init`/`shell`/`harness-driver` + transactional commit check; `BI-02` `manual_summarize` non-cancellation failure convergence & per-control callback settlement; `BI-03` `PATCH /session/{sessionID}` 409 `TaskCancellationIncompleteError` declaration; `BI-05` `session list` `--archived`/`--no-archived` filter, JSON `archived` timestamp projection, and `[archived]`/`[已归档]` title tags) + `packages/opencorvus/test/harness-slices-bi-bj-astra-remediation.test.ts` (4/4 positive contract tests, 64 assertions).
  - `1b71a9f6d` (`fix(overlay)`): Slice BJ overlay root-cause fixes (`BJ-01` Mission draft canonical Session Config persistence & dispatch resolution; `BJ-02` `[data-artifact-workspace]:popover-open` modal guard in `hasBlockingModalLayer` with self-exclusion for workspace Escape/Tab; `BJ-03` shared server-authoritative `SessionUsageSummary` in `App.chat-title.tsx` with explicit `floating_hud.usage_title_loaded` fallback; `BJ-04` `@container workspace-search (height < 300px)` unified scrollable search panel; `BJ-05` `@container file-editor-body (height < 240px)` scrollable editor & unclipped CodeMirror Find & Replace; `BJ-06` `pushWorkspaceLocation` + `popstate` handler for Browser Back/Forward; `BJ-07` browser-mode startup `data-startup-hydrating` reading canonical IndexedDB `opencorvus-settings` safely with `onupgradeneeded` abort + `onversionchange` release; `BJ-08` Kobalte `onCloseAutoFocus` guard + modal-layer-aware `scheduleDockPanelFieldFocus` in `dock.ts` / `WorkspacePanels.tsx`) + `packages/overlay/test/slices-bi-bj-coherence.test.ts` (4/4 pure-logic tests, 19 assertions). Note: `packages/overlay/src/components/interactive-artifact/inline-vega-view.ts` `enclosingWorkspace` guard was already present in `HEAD` (`0ee25f56b`).
  - `305785aeb` (`chore(sdk,web)`): Synced `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/*`, `packages/web/src/content/docs/reference/api.mdx`, and `packages/web/src/content/docs/zh-cn/reference/api.mdx` strictly from committed `HEAD` (`website-boundary`: 0 changes; `packages/sdk/js` typecheck passed).
- **Explicitly Deferred Sibling-Dirty Scope**:
  - `BI-04` (`packages/opencorvus/src/server/routes/experimental.ts`, undeclared `WorktreeCreateFailedError` / `WorktreeRemoveFailedError` in `/experimental/worktree` 400 unions) and `packages/opencorvus/src/server/routes/session/execution.ts` (`commandExecutionErrors[400]` OpenAPI union for `SessionInboxEditUnsupportedError`) remained actively modified by parallel sibling tasks at commit time and were deliberately left untouched to preserve shared-workspace isolation.
- **Automated & Static Verification Evidence**:
  - `bun test --cwd packages/opencorvus test/harness-slices-bi-bj-astra-remediation.test.ts --timeout 120000`: **4 pass, 0 fail (64 expect() calls)**.
  - `bun test --cwd packages/overlay test/slices-bi-bj-coherence.test.ts`: **4 pass, 0 fail (19 expect() calls)**.
  - `bun run --cwd packages/opencorvus typecheck`: **PASS (0 errors)**.
  - `bun run --cwd packages/overlay typecheck`: **0 errors across all 19 edited overlay files** (5 unrelated errors observed solely in concurrently edited sibling files `FileExplorerPanel.mutations.ts` and `settings/scheduled-automations/model.ts`).
  - `bun run --cwd packages/sdk/js typecheck`: **PASS (0 errors)**.
  - `bun run --cwd packages/overlay check:i18n`: **PASS** (2 locales, 6011 keys).
  - `bun run --cwd packages/overlay check:css-tokens`: **PASS** (15181 refs, 138 stylesheets, 950 TS/TSX files).
  - `bun run check:module-topology`: **PASS** (0 static cycles, 0 dynamic cycles across 2098 modules & 12696 edges).
  - `bun run check:architecture-index`: **PASS** (21 docs, 100 local links).
  - `bun run --cwd packages/overlay build:vite`: **PASS** (clean production bundle staged to `scratch/verify-bj/dist-vite`).
- **Visible Headed Chrome Real-Machine Visual Verification (`18646`/`18647`, Node.js Playwright `headless: false`, every screenshot manually inspected via `read_file`)**:
  - `01a-bj01-draft-opened-shows-luna.png` & `01b-bj01-dispatched-mission-used-luna.png` (`BJ-01`): Under project default `Helios`, draft created under `Luna` opened showing `Luna`, survived Browser Back to Missions board, and Start dispatched the 42-tool call on `model: "luna"` (`"Regional totals report executed on model luna."`).
  - `02-bj02-expanded-artifact-blocks-global-shortcuts.png` (`BJ-02`): Expanded `Orion document` blocked `Ctrl+K` (`cmdPaletteBehind: 0`) and `Ctrl+F` (`searchBehind: 0`); single `Escape` closed workspace cleanly (`workspaceAfterEsc: 0`).
  - `03-bj03-title-tooltip-matches-hud-usage.png` (`BJ-03`): Chat title tooltip (`#chatTitleUsage`) displayed `Session model usage · 49.4K Tokens`, matching bottom HUD (`49.4K tokens`) and server `GET /session/:id/usage` (`49,400`).
  - `04-bj04-split-search-results-reachable.png` (`BJ-04`): At `931×691` (`1024×760 @ 110%`) and 120px minimum top split height with Replace + File Filters expanded, `.workspace-search-panel__body` measured `383px` (`scrollHeight: 583`) and scrolled cleanly to show all 10 matches across 4 files.
  - `05-bj05-split-editor-find-replace-unclipped.png` (`BJ-05`): At `931×691` and 120px minimum top split height, File Editor `Ctrl+H` Find & Replace rendered `106px` unclipped (`search`/`replace` inputs `28×168px`, all checkboxes and actions readable).
  - `06-bj06-browser-back-returns-to-missions.png` (`BJ-06`): Browser Back from Mission returned directly to `?surface=mission-board`, Forward returned to the Mission, and Back returned cleanly to `?surface=mission-board`.
  - `07-bj07-reload-zh-dark-no-en-light-flash.png` (`BJ-07`): Reloading with saved `zh-CN` + Dark kept `bodyOpacity: "0"` while `hydrating: "true"`, transitioning to `bodyOpacity: "1"` only after `theme: "dark"` and `lang: "zh-CN"` were applied (`pageErrors: []`, `consoleErrors: []`).
  - `08-bj08-add-menu-search-focuses-input.png` (`BJ-08`): Opening Full-text Search from Right Dock `+` menu and typing `"Orion"` immediately focused `[data-ui="workspace-search-input"]` (`value: "Orion"`, `10 matches in 4 files`).
  - Teardown confirmed 0 surviving listeners on ports `18646` and `18647`.
