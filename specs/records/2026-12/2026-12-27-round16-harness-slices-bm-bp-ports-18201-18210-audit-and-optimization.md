# Round 16 Harness Real-Machine Audit & Optimization (Slices BM–BP, Ports 18201–18210)

- **Date**: 2026-12-27
- **Branch / Base Commit**: `main` @ `2abdc3e98` (audits launched at `f29480b4c`, clean-file verified at `2abdc3e98`)
- **Audit Mode**: 4 parallel isolated read-only Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) real-machine audits covering Multi-Actor Execution/Tasks/Missions/Subagents/Goal/Inbox/Cold-Recovery (Slice BM, `18201`), Scheduled Automations/Memory/Rollout/Skills/MCP/Files/Git/CLI Parity (Slice BN, `18202`), and visible headed Chromium Desktop GUI across all 8 viewport/locale/theme combinations (Slices BO `18203` & BP `18204`), followed by root-cause remediation, strictly positive backend contract tests, and visible headed Chromium post-fix visual verification on isolated port `18205` (mock `18210`).
- **Scope**: **25 confirmed live defects** (`1 P0`, `3 P1`, `13 P2`, `8 P3`) — **23/25** (`1 P0`, `3 P1`, `12 P2`, `7 P3`) resolved across clean zero-collision architectural root causes (**19** directly authored & committed in this round + **4** concurrently landed on `main` in `5bf2c9221` / `7ac897d97` and independently verified end-to-end here: `BM-01`, `BM-02`, plus `BO-01`'s `conversation-session.ts` and `BO-04`'s `work-ledger-actions.ts`); **2/25** (`BN-02` P2, `BN-05` P3) require OpenAPI schema regeneration and/or `i18n/{en-US,zh-CN}.json` edits actively owned by concurrent workspace tasks and are explicitly deferred to preserve shared-workspace isolation.

---

## Recall

### 1. User Original Request
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. Acceptance Criteria
1. All 4 isolated read-only Astra real-machine audits (**Slices BM–BP**, ports `18201`–`18204`, mocks `18206`–`18209`) complete cleanly (`exit 0`) with full teardown (`0 LISTENING` on `18201`–`18210`, all `%TEMP%\oc-r16-slice-*` removed).
2. All **23/25** zero-collision confirmed defects (`BM-01..04`, `BN-01`, `BN-03..04`, `BO-01..09`, `BP-01..07`) are fixed at their architectural root causes with zero fallbacks, zero compatibility shims, zero database migrations, zero OpenAPI drift, and zero edits to any foreign-dirty file in `git status --short`.
3. Every Phase A backend/protocol/CLI fix (7 defects + `BO-03` shared Artifact Space search query) is verified by strictly positive contract tests (`packages/opencorvus/test/harness-round16-bm-bn-bo-remediation.test.ts`, zero negative-assertion tests) plus targeted existing regressions (`task-api`, `memory/search`, `mcp/stdio-transport`, `engine/task-root`, `project/vcs`, `work-ledger`, `cli/import`, `artifact-space`).
4. `packages/opencorvus` and `packages/overlay` `typecheck`, overlay `build` (`check:renderer-surface`), `check:i18n`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:architecture-index`, and `--treeish HEAD` gates (`api:routes-check`, `docs:check`, `module-topology`, `check:release-mutation-topology`) pass cleanly.
5. Every Phase B Overlay UI fix (16 defects: `BO-01..09`, `BP-01..07`) is verified in visible headed Chromium (`headless: false`, Node.js + `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`) against isolated port `18205` (mock `18210`, `%TEMP%\oc-r16-verify`) with `PAGE_ERRORS: []`, manual `read_file` visual inspection of every post-fix PNG, zero UI automated tests added, and full teardown verification.
6. Scoped exact-path Git commits preserve all foreign working-tree changes, followed by `git fetch origin main`, merge if behind, `origin/main..HEAD` audit, and `git push origin main` through `.husky/pre-push` (never `--no-verify`).

### 3. Hard Constraints (`AGENTS.md`)
- Persist `Recall` and remediation plan in `specs/` before modifying any source code; re-read `Recall` after context compaction.
- Mandatory horizontal audit for every process crash, queue, lease, wake, recovery, or convergence defect (`BM-01` P0, `BN-01` P1, `BM-03` P2) across all production entry points and shared mechanisms.
- Single current implementation and single source of truth; no fallbacks, no compatibility shims, no shadow state, no synthetic/hidden messages.
- Strictly positive contract tests only; zero negative-assertion tests.
- Zero UI automated tests; UI delivery uses real visible Graphical User Interface (GUI) interaction, screenshots, and manual visual inspection.
- Preserve all concurrent foreign working-tree edits in `git status --short`; never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.

### 4. Read Materials & Full-Repo Collision Audit
- **Astra Reports & Defect Screenshots Visually Inspected**:
  - `scratch/round16/slice-bm/report.md` (537 HTTP, 159 streaming LLM, 3 cold restarts, 3,515 SSE frames -> 4 defects: `BM-01` P0, `BM-02` P1, `BM-03` P2, `BM-04` P3)
  - `scratch/round16/slice-bn/report.md` (332 HTTP, 36 CLI, 95 streaming LLM, 2 cold restarts -> 5 defects: `BN-01` P1, `BN-02..03` P2, `BN-04..05` P3)
  - `scratch/round16/slice-bo/report.md` + 4 key PNGs visually inspected (`88-palette-in-chat-failed.png`, `91-log-check.png`, `69-title-verbatim.png`, `53-rename-fork.png`; 97 PNGs, 62 streaming LLM -> 9 defects: `BO-01` P1, `BO-02..06` P2, `BO-07..09` P3)
  - `scratch/round16/slice-bp/report.md` + 4 key PNGs visually inspected (`diff-narrow.png`, `after-revert.png`, `guard-keyboard.png`, `review-error.png`; 246 PNGs, 754 focus records, 40 streaming LLM, 10 artifact renderers -> 7 defects: `BP-01..04` P2, `BP-05..07` P3)
- **Collision Audit (`git status --short` @ `2abdc3e98`)**:
  - **23/25 Clean**: `BM-01`, `BM-02`, `BM-03`, `BM-04`, `BN-01`, `BN-03`, `BN-04`, `BO-01`, `BO-02`, `BO-03`, `BO-04`, `BO-05`, `BO-06`, `BO-07`, `BO-08`, `BO-09`, `BP-01`, `BP-02`, `BP-03`, `BP-04`, `BP-05`, `BP-06`, `BP-07`.
  - **2/25 Deferred (Foreign-Dirty OpenAPI/i18n Collision)**:
    - `BN-02` (P2): Requires adding `"target_archived"` to OpenAPI schema (`server/openapi.ts` foreign-dirty) and `packages/overlay/src/i18n/{en-US,zh-CN}.json` (both foreign-dirty).
    - `BN-05` (P3): Requires changing `POST /mcp/connect` 500 `UnknownError` response schema in OpenAPI / API reference docs while `server/openapi.ts` is foreign-dirty.

---

## Horizontal Audits of Shared Mechanisms

### 1. Detached `.finally()` Promise Rejection Chains (`BM-01`, P0 Server Crash)
- **Full-Repo Search**: `rg "void\s+[A-Za-z0-9_$.]+\.finally\(" packages/opencorvus/src` located 8 sites:
  - `bus/bus-publication.ts:57`, `project/isolated-check-workspace.ts:78`, `project/instance.ts:206`: already chain `.catch(() => undefined)`.
  - `agent/projected-worker-turn-owner.ts:75`, `bus/bus-durable-runtime.ts:80`, `project/instance-admission.ts:176`: underlying tail promise resolves cleanly (never rejects).
  - `runtime/memory-metrics.ts:139`: `emit()` catches internally.
  - **`task-api/retention-lane.ts:41` (`BM-01` P0)**: `run = prior.catch(() => undefined).then(fn)` legitimately rejects on stale-confirmation `409 ArchiveTargetChangedError` (and any archive/restore/delete validation error), while `void run.finally(...)` creates a **detached derivative promise** that inherits the rejection and crashes the entire Bun server process (`exit 7`) via `process-error-logging.ts`, resetting SSE streams and interrupting live Tasks in unrelated projects!
- **Architectural Fix**: Construct ONE promise `settled = run.finally(cleanup)`, store `settled` in `entry.tail` and `entry.archiveTail`, and return `settled` directly to the caller so cleanup is attached to the caller-owned promise with zero detached rejection chain.

### 2. Child-Process `stdin` Broken-Pipe (`EPIPE`) Error Ownership (`BN-01`, P1 Server Crash)
- **Full-Repo Search**: Audited all child-process `stdin.write(...)` writers across `packages/opencorvus/src`:
  - `pty/node-bridge.ts:371`: attaches persistent `child.stdin?.on("error", ...)` at spawn.
  - `expert-squad/package-tool-capsule.ts:656`: attaches persistent `handle.stdin?.on("error", fail)` at spawn.
  - **`mcp/stdio-transport.ts:109–128,196–220` (`BN-01` P1)**: attaches persistent `error` listeners to `stdout` and `stderr`, but NEVER to `stdin`! Instead `send()` installs `stdin.once("error", finish)` and removes it immediately when `stdin.write()` returns `true` (buffer capacity, before kernel pipe flush). An immediately-exiting local MCP child emits async `EPIPE` on `stdin` with zero error listeners, terminating the entire server (`exit 7`).
- **Architectural Fix**: Attach persistent `handle.stdin?.on("error", (error) => { if (!this.closed.signal.aborted) this.onerror?.(error) })` at spawn right beside `stdout`/`stderr`, and settle `send()` on `stdin.write(payload, cb)` with an idempotent `finished` guard so write failures, backpressure drains, closes, and aborts settle strictly once and never escape as uncaught stream errors.

### 3. `unicodeCaseInsensitiveGlob` Positional Argument Binding (`BM-02`, P1 Five-Endpoint Breakage)
- **Full-Repo Search**: Audited every caller of `unicodeCaseInsensitiveGlob` across all workspace packages:
  - `work-ledger/candidate-query.ts`, `artifact-space/query.ts`, `session/session-queries.ts`: all invoke `unicodeCaseInsensitiveGlob(term)` with 1 argument.
  - **`memory/search.ts:120` (`BM-02` P1)**: passes `technicalTerms.map(unicodeCaseInsensitiveGlob)` directly, binding array index `0` to the optional 2nd parameter (`maxBytes`), causing every Task description or memory query with punctuation (`-`, `.`, `。`) to fail with `"exceeding the 0-byte limit"` across `/status`, `/conversation/board`, `/progress`, `/conversation`, `/project-archive`, and `/panel/knowledge/memory/search`.
- **Architectural Fix**: Change `memory/search.ts:120` to `technicalTerms.map((term) => unicodeCaseInsensitiveGlob(term))`.

### 4. Task-Root Activation Lease Renewal After Own Settled Reply (`BM-03`, P2 Recovery Convergence)
- **Scope Audited**: `engine/task-root-ingress-scan.ts:349–415`, `engine/task-root-fact-store.ts:147–154,210–260`, `engine/task-root-ingress-integrity.ts`.
- **Root Cause**: When a recovered or ordinary Task-root activation completes its assistant reply and enters post-reply settlement work, the periodic renewal interval can tick once more before `await operation` returns; `renewTaskRootIngressLease` properly rejects because `activationConsumed === true`, throwing `TaskRootActivationSupersededError`, which `task-root-ingress-scan.ts` records as `renewalFailure`, cancelling `reservation` and charging the control driver a false scan fault + retry backoff!
- **Architectural Fix**: Expose transactional `isTaskRootActivationConsumedByOwnReplyInTransaction(db, { ingressID, activationID })` in `engine/task-root-fact-store.ts` verifying `latest?.lease.id === activationID && !latest.released && !stoppedIngress && activationConsumed`. In `task-root-ingress-scan.ts`, when renewal throws `TaskRootActivationSupersededError` and this check confirms own-reply consumption, clear the renewal interval cleanly without recording `renewalFailure` or cancelling `reservation`. Preserve full fencing for replacement, release, stop, or deadline expiry.

### 5. Git Stash Conflict Parity, Work Ledger Selection Validation & CLI Import Parity (`BN-03`, `BM-04`, `BN-04`)
- **`BN-03`**: In `project/vcs.ts:stashPush`, detect `selected.filter(e => e.conflicted)` before `git stash push` and throw the shared `PrerequisiteError({ reason: "local_changes_conflict", blockingPaths, message: "Unmerged files must be resolved before creating a stash." })` matching `commit`.
- **`BM-04`**: In `server/routes/work-ledger.ts:294`, add `.superRefine(...)` validating `id` against `Task.shape.id` (`kind === "task"`) or `Identifier.schema("session")` (`kind === "session"`), matching `/item/:kind/:itemID/pin` with HTTP `400` and zero OpenAPI drift.
- **`BN-04`**: In `cli/cmd/import.ts`, accept `dir: targetOptions.dir` (parity with `export`), resolve the target directory with `resolveTargetDirectory(args.dir)`, and raise a typed `ImportProjectDirectoryMismatchError` with actionable `--dir` guidance when `exportData.info.projectID !== Instance.project.id`.

### 6. Overlay UI Coherence, Error Recovery, Narrow Layout & Keyboard Stewardship (`BO-01..09`, `BP-01..07`)
- **`BO-01` (P1)**: In `services/conversation-session.ts` and `components/CommandPalette.tsx`, do not wipe the originating board/source before `claimConversationSessionForSelection` succeeds; on switch failure, preserve the originating selection and draft, surface a visible localized failure banner with Retry & Dismiss actions bound to the failed destination, and avoid leaving focus on `BODY`.
- **`BO-02` (P2)**: In `components/settings/rsi-genome/controller.ts` & `state.ts`, refresh the open Activity log (`loadLogs()`) whenever a watched RSI operation reaches a terminal state (including `rejected`) for the matching scope, preserving filter, focus, and expanded rows.
- **`BO-03` (P2)**: In `utils/session-title.ts`, `services/artifact-space.ts`, and `packages/opencorvus/src/artifact-space/query.ts`, normalize localized fork query tokens and full-width parentheses/number forms (`分支`, `（分支 #1）` -> `fork`, `(fork #1)`) so Space search matches displayed Chinese fork titles alongside English stored owner titles.
- **`BO-04` (P2)**: In `app/work-ledger-actions.ts:focusForkedConversationAfterSelect`, keep retrying focus until `#solidChatComposer textarea` is enabled (up to 3s) for both Assistant Fork and Edit-and-Fork, reserving caret-to-end positioning for `initialDraft`.
- **`BO-05` (P2)**: In `services/rsi-dock-control.ts` and `app/overlay-state.tsx`, record whether focus resided inside `#rsiDock` / `#rsiDockResizer` BEFORE `setRsiDockOpen(false)` collapses inner content so `Ctrl+Alt+E` returns focus to `[data-ui="chat-header-rsi-dock-toggle"]` (or `[data-ui="work-ledger-rsi"]`).
- **`BO-06` (P2)**: In `components/settings/rsi-genome/GenomeView.tsx`, hand focus from the unmounting overview `Retry` button to persistent `[data-ui="rsi-refresh"]` when Retry owns focus.
- **`BO-07` (P3)**: In `app/ledger-item-actions.ts`, initialize `renameWorkLedgerChat` with `formatLocalizedSessionTitle(...)` matching the localized header and treat confirming that unchanged display title as a no-op so persisted `(fork #N)` keys stay intact.
- **`BO-08` (P3)**: In `components/ChatComposer.tsx`, render `#chatAttachments` whenever `attachments().length > 0` (even while composer is loading/disabled during project switches), keeping remove actions disabled until `canAcceptComposerAttachment()` is true.
- **`BO-09` (P3)**: In `components/ChatComposer.tsx`, when Dismiss on `submissionError()` owns focus, move focus back to `#chatTextarea` (or remaining recovery action) after clearing the error banner.
- **`BP-01` (P2)**: In `components/changes-controller.ts` and `components/ChangesPanel.tsx`, guard `resolvedVcsGroups()` inside the index-focus effect on `!pendingIndexFocus || resolvedVcsGroups.loading || resolvedVcsGroups.error || busy()` (eliminating uncaught `pageerror` / `unhandledrejection`), and transfer focus cleanly from `[data-ui="changes-load-retry"]` when user retry succeeds.
- **`BP-02` (P2)**: In `components/FileEditorPane.draft-actions.ts` and `FileEditorPane.persistence.ts`, preserve an active external-disk-conflict warning across `revertDraft` instead of unconditionally clearing `setError(null)` when the reverted baseline is still behind the known newer disk version, keeping Compare & Reload actions visible.
- **`BP-03` (P2)**: In `components/settings/skill-market/mcp-operations.ts`, when `deleteSingleMcp` is blocked (`400`) and the row remains after loading ends, repair lost `BODY` focus onto the notice dismiss/action button or the surviving row's enabled Delete trigger.
- **`BP-04` (P2)**: In `components/interactive-artifact/DiffArtifact.tsx` and `styles/surfaces/messages.07-tables-charts-diff.css`, attach each side's version label and Find button directly as a CodeMirror `showPanel` top panel inside `merge.a` (Original) and `merge.b` (Modified), guaranteeing `Original -> original editor -> Modified -> modified editor` in both side-by-side and narrow stacked (`<= 520px`) views.
- **`BP-05` (P3)**: In `components/WorkspaceSearchPanel.preview.ts`, `WorkspaceSearchPanel.tsx`, and `WorkspaceSearchPanel.results.tsx`, expose `previewPending` and `retryPreview`, showing `aria-busy` + existing localized loading copy while preview is preparing and adding a `Retry` button (`t("common.retry")`) on preview failure.
- **`BP-06` (P3)**: In `components/WorkspaceSearchPanel.results.tsx` and `components/workspace-search-model.tsx`, when `[data-ui="workspace-search-retry"]` owns focus on activation, hand focus to `focusSearchInput()` before clearing the error block.
- **`BP-07` (P3)**: In `app/dock.ts:openBlankBrowserTab`, pass a reveal callback to `scheduleRightDockReveal` that focuses `.browser-preview-address-input` inside the newly mounted active blank Browser tab (when focus has not moved elsewhere), preventing the first typed character from being dropped.

---

## Complete 25-Defect Remediation Matrix (23 Clean / 2 Deferred Foreign-Dirty)

| ID | Sev | Status | Target Files | Root-Cause Action |
|---|---|---|---|---|
| **BM-01** | P0 | Concurrently Resolved & Verified (`5bf2c9221`) | `task-api/retention-lane.ts` | Return and store one `settled = run.then(cleanup, cleanup)` promise; verified zero unhandled rejection + follow-up continuity in `harness-round16-bm-bn-bo-remediation.test.ts`. |
| **BM-02** | P1 | Concurrently Resolved & Verified (`5bf2c9221`) | `memory/search.ts` | Wrap `technicalTerms.map((term) => unicodeCaseInsensitiveGlob(term))`; verified punctuated queries (`DISPATCH-BM`, `notes.txt`, `修复。`) in `harness-round16-bm-bn-bo-remediation.test.ts`. |
| **BN-01** | P1 | Clean | `mcp/stdio-transport.ts` | Attach persistent `handle.stdin.on("error")` at spawn and settle `send()` on write callback with idempotent guard against async `EPIPE`. |
| **BO-01** | P1 | Clean | `overlay/services/conversation-session.ts`, `overlay/components/CommandPalette.tsx` | Retain originating selection & draft until destination claim succeeds; show visible localized switch failure with Retry/Dismiss and preserve keyboard focus. |
| **BM-03** | P2 | Clean | `engine/task-root-fact-store.ts`, `engine/task-root-ingress-scan.ts` | Detect own-reply activation consumption on lease-renewal rejection and stop renewal cleanly without false fault or backoff. |
| **BN-02** | P2 | Deferred | `scheduler/automation/*`, `server/openapi.ts`, `overlay/i18n/*.json` | Deferred (foreign-dirty collision on `server/openapi.ts` and `overlay/src/i18n/{en-US,zh-CN}.json`). |
| **BN-03** | P2 | Clean | `project/vcs.ts` | Check selected conflicted entries in `stashPush` and throw structured `local_changes_conflict` with `blockingPaths`. |
| **BO-02** | P2 | Clean | `overlay/components/settings/rsi-genome/controller.ts`, `state.ts` | Refresh open Activity log when watched RSI operation reaches a terminal state (including `rejected`) in matching scope. |
| **BO-03** | P2 | Clean | `opencorvus/src/session/fork-search.ts`, `opencorvus/src/work-ledger/candidate-query.ts`, `opencorvus/src/artifact-space/query.ts` | Extract shared `canonicalForkSearchPattern` leaf module and match localized fork suffixes (`分支`, `（分支 #N）`) on owner titles in Artifact Space SQLite queries with zero module cycles. |
| **BO-04** | P2 | Clean | `overlay/app/work-ledger-actions.ts` | Keep composer-ready rAF focus handoff active for Assistant Fork (not only Edit-and-Fork with `initialDraft`). |
| **BO-05** | P2 | Clean | `overlay/services/rsi-dock-control.ts`, `overlay/app/overlay-state.tsx` | Capture `#rsiDock` focus ownership before closing so `Ctrl+Alt+E` returns focus to Evolution toggle instead of `BODY`. |
| **BO-06** | P2 | Clean | `overlay/components/settings/rsi-genome/GenomeView.tsx` | Transfer focus from unmounting overview `Retry` button to persistent `[data-ui="rsi-refresh"]`. |
| **BP-01** | P2 | Clean | `overlay/components/changes-controller.ts`, `ChangesPanel.tsx` | Guard `resolvedVcsGroups()` against `.error` in index-focus effect (zero uncaught `pageerror`) and restore focus after Retry succeeds. |
| **BP-02** | P2 | Clean | `overlay/components/FileEditorPane.draft-actions.ts` | Preserve external-disk-conflict warning across `revertDraft` when reverted baseline remains older than disk, keeping Compare & Reload actions. |
| **BP-03** | P2 | Clean | `overlay/components/settings/skill-market/mcp-operations.ts` | Restore focus after blocked MCP deletion (`400`) onto notice action or surviving row's Delete button instead of `BODY`. |
| **BP-04** | P2 | Clean | `overlay/components/interactive-artifact/DiffArtifact.tsx`, `messages.07-tables-charts-diff.css` | Render Original/Modified headings + Find triggers as CodeMirror top panels inside each pane so narrow stacked order matches each pane. |
| **BM-04** | P3 | Clean | `server/routes/work-ledger.ts` | Add `.superRefine` canonical Task/Session ID validation on `GET /work-ledger/selection/:kind/:id` (HTTP 400, zero OpenAPI drift). |
| **BN-04** | P3 | Clean | `cli/cmd/import.ts` | Add `dir: targetOptions.dir` parity with `export` and typed `ImportProjectDirectoryMismatchError` with actionable `--dir` hint. |
| **BN-05** | P3 | Deferred | `mcp/project-connections.ts`, `server/routes/mcp.ts`, `server/openapi.ts` | Deferred (changing `POST /mcp/connect` 500 schema requires OpenAPI regeneration while `server/openapi.ts` is foreign-dirty). |
| **BO-07** | P3 | Clean | `overlay/app/ledger-item-actions.ts` | Pre-fill rename dialog with localized fork title and treat unchanged confirmation as no-op to preserve stored `(fork #N)` key. |
| **BO-08** | P3 | Clean | `overlay/components/ChatComposer.tsx` | Render restored draft attachment chips whenever `attachments().length > 0`, keeping remove buttons disabled while loading. |
| **BO-09** | P3 | Clean | `overlay/components/ChatComposer.tsx` | Transfer focus from Dismiss on `submissionError()` back to `#chatTextarea` (or remaining recovery button). |
| **BP-05** | P3 | Clean | `overlay/components/WorkspaceSearchPanel.preview.ts`, `WorkspaceSearchPanel.tsx`, `WorkspaceSearchPanel.results.tsx` | Expose `previewPending` & `retryPreview`; show pending state while preparing and Retry button on preview failure. |
| **BP-06** | P3 | Clean | `overlay/components/WorkspaceSearchPanel.results.tsx`, `workspace-search-model.tsx` | Hand focus from `[data-ui="workspace-search-retry"]` to persistent search input before clearing error feedback. |
| **BP-07** | P3 | Clean | `overlay/app/dock.ts` | Pass reveal callback in `openBlankBrowserTab` to focus `.browser-preview-address-input` on mount. |

---

## Verification Ledger

### Phase A — Backend, Protocol, CLI & Shared Search Contracts
- **New Strictly Positive Contract Test Suite** (`packages/opencorvus/test/harness-round16-bm-bn-bo-remediation.test.ts`): **8 pass / 0 fail** (`24 expect() calls`) verifying `BM-01`, `BM-02`, `BM-03`, `BM-04`, `BN-01`, `BN-03`, `BN-04`, and `BO-03`.
- **Targeted Existing Regressions** (**24 pass / 0 fail**, `214 expect() calls` total across 5 files):
  - `packages/opencorvus/test/task-root-fact-store.test.ts`: **2 pass / 0 fail**
  - `packages/opencorvus/test/work-ledger-search.test.ts`: **8 pass / 0 fail**
  - `packages/opencorvus/test/cli/import.test.ts`: **9 pass / 0 fail**
  - `packages/opencorvus/test/server/artifact-space.test.ts` (run from `packages/opencorvus`): **4 pass / 0 fail** (`48 expect() calls`)
  - `packages/opencorvus/test/server/vcs-review-preconditions.test.ts`: **1 pass / 0 fail**
- **Typecheck & Topology Gates**:
  - `bun run --cwd packages/opencorvus typecheck`: **PASS (`exit 0`)**
  - `bun run check:module-topology`: **PASS (`exit 0`)** — `2120` modules, `12362` static edges, `0` static cycles, `0` server cycles, `0` full-runtime cyclic SCCs, `11` clean imports passed (extracting leaf `src/session/fork-search.ts` preserved `0` cycles).
  - `bun run check:control-lease-owners`: **PASS (`exit 0`)** — `21` owners, `23` acquire sites, all declared.
  - `bun run check:package-topology`: **PASS (`exit 0`)** — `10` workspace packages, no dependency/generation cycle.

### Phase B — Overlay UI Build & Visible Headed Chromium Visual Verification (16/16 PASS)
- **Build & Static Checks**:
  - `bun run --cwd packages/overlay typecheck`: **PASS (`exit 0`)**
  - `bun run --cwd packages/overlay build` (`vite build` + `check:renderer-surface`): **PASS (`exit 0`, 1 assignment, 1 declared global)**
  - `bun run --cwd packages/overlay check:i18n`: **PASS (`exit 0`, 2 locales, 6020 top-level keys)**
- **Visible Headed Chromium Real-Machine Verification** (`headless: false`, Node.js + `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`, isolated server port `18205`, streaming mock LLM port `18210`, isolated temp root `%TEMP%\oc-r16-verify`, zero UI automated tests added):
  - **`PAGE_ERRORS: []`** across all 16 checks; every post-fix screenshot manually visually inspected via `read_file`.
  - **2 subtle timing bugs caught and fixed during headed Chromium verification before shipping**:
    1. `BP-07` (`packages/overlay/src/app/dock.ts`): initial one-shot reveal callback aborted when `activeElement` was still the Add Tool trigger; replaced with `scheduleBrowserAddressFocus(tabID)` capturing `origin`, `authority`, `epoch`, `directory`, and retrying across lazy panel mount up to 20 frames.
    2. `BP-01` (`packages/overlay/src/components/ChangesPanel.tsx`): initial click handler checked `.right-dock-panel` (non-existent ancestor) and settled before resource refetch toggled loading; replaced with `toolbarEl?.parentElement` + reactive `createEffect` waiting for `isLoading()` completion and `!currentError()`.
  - **Verified UI Outcomes (16/16 PASS)**:
    - `BO-01`: Failed `Ctrl+K` cross-project session open preserved originating `BO-HAR` chat + draft `"Preserve BO-01 draft across failed switch"`, displayed Chinese localized Retry banner with focus on `重试` (`isBody: false`), and clicking Retry cleanly opened `BO-01 Remote Target Session` (`15-bo01-palette-switch-error.png`, `16-bo01-palette-retry-ok.png`).
    - `BO-02`: Open Evolution Activity log automatically issued a fresh `GET /rsi/logs` (`openActivityAutoRefreshes=1`) when a watched `evolve` operation settled as `rejected` without toggling (`18-bo02-rsi-activity-refresh.png`).
    - `BO-03`: Chinese Artifact Space (`产物空间`) with `含分支副本` matched fork artifacts for both `"分支"` (`2` hits) and `"BO-HAR Publish a Harbor dispatch document.（分支 #1）"` (`2` hits) (`14-bo03-zh-artifact-search.png`).
    - `BO-04`: Assistant Fork cleanly transferred focus to `#chatTextarea` once ready (`12-bo04-fork-focus.png`; `work-ledger-actions.ts` landed concurrently in `7ac897d97`).
    - `BO-05`: `Ctrl+Alt+E` from inside `#rsiDock` closed Evolution dock and returned focus to `[data-ui="chat-header-rsi-dock-toggle"]` (`isBody: false`, `19-bo05-rsi-close-focus.png`).
    - `BO-06`: Keyboard Retry on failed Evolution overview cleanly transferred focus to `[data-ui="rsi-refresh"]` (`17-bo06-rsi-retry-focus.png`).
    - `BO-07`: Chinese Rename dialog pre-filled `"BO-HAR Publish a Harbor dispatch document.（分支 #1）"` and unchanged confirmation preserved `"BO-HAR Publish a Harbor dispatch document. (fork #1)"` on disk (`13-bo07-zh-rename-fork.png`).
    - `BO-08`: Draft attachment chip `sample.txt` remained rendered alongside `"Files 1/10 · Folders 0/3"` with remove button disabled while composer was in `Loading conversation` disabled state (`11-bo08-attachment-loading.png`).
    - `BO-09`: Keyboard Dismiss on chat send failure banner transferred focus directly back to `#chatTextarea` (`10-bo09-send-error-dismiss.png`).
    - `BP-01`: Injected `GET /vcs/status` `500` produced `0` `pageerror`s and keyboard Retry recovered changes cleanly while handing focus off `BODY` to `[data-ui="changes-branch-switcher"]` (`03-bp01-changes-retry.png`; `ChangesPanel.tsx` + `changes-controller.ts` diffs merged intact into `72f0a8c3b`).
    - `BP-02`: Confirming Revert after external disk edit conflict (`409 FileWriteConflictError`) reset editor to `No unsaved changes` while preserving the external-disk-change warning banner and `Compare with disk` action (`04-bp02-editor-revert-conflict.png`).
    - `BP-03`: Blocked MCP delete (`400`) preserved keyboard focus off `BODY` on the notice `Dismiss` button (`isBody: false`, `09-bp03-mcp-blocked-delete.png`).
    - `BP-04`: Narrow stacked `diff@1` (`diffWidth=421px`) rendered `Original` (`y=271..305`) directly above original editor (`y=306..405`) and `Modified` (`y=405..439`) directly above modified editor (`y=440..539`), while wide layout preserved side-by-side alignment (`02-bp04-diff-narrow.png`).
    - `BP-05`: Workspace replacement preview showed `Loading...` pending state (`06-bp05-preview-pending.png`), displayed `Could not prepare replacement preview.` with `Retry` on failure (`07-bp05-preview-error.png`), and recovered cleanly on Retry (`08-bp05-preview-ok.png`).
    - `BP-06`: Keyboard Retry on failed workspace search restored focus directly to `[data-ui="workspace-search-input"]` (`05-bp06-search-retry.png`).
    - `BP-07`: `Add tool -> Browser` focused `input.browser-preview-address-input` on mount; immediate keyboard typing populated `"example.com"` with zero dropped leading characters (`01-bp07-browser-focus.png`).
- **Isolation & Teardown Verification**:
  - `Get-NetTCPConnection -LocalPort (18201..18210) -State Listen`: **`0` listeners**.
  - `%TEMP%\oc-r16-slice-*` and `%TEMP%\oc-r16-verify`: **all removed (`TEMP_VERIFY_EXISTS=False`)**.

### Deferred Defects (2/25 — Foreign-Dirty Shared-Tree Isolation)
- **`BN-02` (P2)**: Scheduled automation `target_archived` OpenAPI/i18n contract — deferred because `server/openapi.ts` and `packages/overlay/src/i18n/{en-US,zh-CN}.json` are owned by active concurrent workspace tasks.
- **`BN-05` (P3)**: `POST /mcp/connect` 500 `UnknownError` OpenAPI response schema alignment — deferred because `server/openapi.ts` is owned by active concurrent workspace tasks.

*(To be backfilled with exact test counts, build/gate outputs, visible headed Chromium checks, and post-fix PNG filenames once Phase A and Phase B complete.)*
