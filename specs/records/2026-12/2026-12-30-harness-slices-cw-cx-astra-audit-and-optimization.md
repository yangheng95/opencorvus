# Round 32: OpenCorvus Harness Real-Machine Audit & Remediation (Slices CW & CX)

- **Date**: 2026-12-30
- **Status**: Completed
- **Baseline HEAD**: `6c130042dce1d3bb8d31c6d66481f0034d63a35d` (`main`)
- **Audit Mode**: Two independent read-only **Astra (`gpt-6.3-astra`, `xhigh`)** real-machine audits in isolated scratch environments (`scratch/slice-cw` and `scratch/slice-cx`) plus full main-agent live-source horizontal root-cause verification and high-resolution visual screenshot review.

---

## Recall

### User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Acceptance Criteria & Hard Constraints
1. **Workspace & Git Safety (`AGENTS.md` §6)**:
   - Work directly in `D:\myhexin-local\opencorvus` on branch `main`; create NO unauthorized branches, worktrees, or clones.
   - Preserve ALL concurrent sibling dirty files untouched (`packages/channel-runtime/src/adapters/matrix.ts`, `packages/opencorvus/src/server/routes/experimental.ts`, `packages/opencorvus/src/server/routes/vcs.ts`, sibling hunks in `packages/overlay/src/i18n/{en-US,zh-CN}.json`, `specs/README.md`, `specs/records/2026-12/README.md`, `.json`, and the concurrent sibling overlay diff/changes files observed during Slice CX teardown).
   - Commit cleanly scoped commits for Round 32 only, never using `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
   - Run all repository gates (`docs:check -- --treeish HEAD`, `api:routes-check -- --treeish HEAD`, `check:architecture-index`, `check:module-topology`, `check:i18n`, `check:css-tokens`, `typecheck`, `build:vite`), fetch & merge `origin/main` if behind, inspect `origin/main..HEAD`, and push automatically to `origin/main`.
2. **Architecture & Single-Source Quality (`AGENTS.md` §2)**:
   - Fix verified root causes at a single source of truth; zero fallbacks, shadow states, legacy compatibility layers, synthetic messages, or non-streaming Large Language Model (LLM) calls.
   - Horizontal shared-mechanism audit required for any scheduling, queue, wakeup, recovery, concurrency, or terminal-settlement defect (`CW-01` audited across project deletion, task cancellation, retention deletion, and background control reentry).
3. **Testing & Real Visual Verification (`AGENTS.md` §3 & §4)**:
   - Focused positive contract tests only; ZERO negative-only tests and ZERO User Interface (UI) automated tests.
   - Desktop Web UI verification MUST run in visible headed Google Chrome via Node.js Playwright (`headless: false`, `--force-device-scale-factor=1`), served from the built production bundle (`packages/overlay/dist-vite`) on isolated ports (`19906`/`19907`) with exact byte-verified `servedBundle === distBundle`, `0` non-streaming LLM calls, `0` uncaught `pageerror`s, `0` surviving processes/listeners, and **manual high-resolution inspection** of every verification screenshot via `read_file`.
4. **First-Use Abbreviation Rule**: Expand abbreviations on first use in final reporting.

### Read-Only Audit Evidence Summary
- **Astra Slice CW (Backend Runtime, CLI, Persistence, Cold-Crash Recovery & OpenAPI Schema Audit)**:
  - Evidence root: `scratch/slice-cw/` (`final-report.md`, `teardown.json`).
  - Coverage: **211 streaming / 0 non-streaming LLM calls**, **589 HTTP responses** (**568/568** JSON responses validated against live `/doc` OpenAPI 3.1.1 schemas), 17 validated Server-Sent Events (SSE) frames, 40 Command-Line Interface (CLI) invocations, 2 forced crash-recovery cycles (`taskkill /T /F`), SQLite `PRAGMA integrity_check = ok` with `0` foreign-key violations, `63` PIDs verified exited, `0` surviving processes or listeners on `19901`/`19903`/`19905`, `0` repo edits.
  - Confirmed findings (**4 `[CLEAN]`**): `CW-01` (P2), `CW-02` (P2), `CW-03` (P3), `CW-04` (P3).
- **Astra Slice CX (Desktop Web UI Interactive & Visual Coherence Audit)**:
  - Evidence root: `scratch/slice-cx/` (`final-report.md`, `screenshots-index.md`, `teardown.json`).
  - Coverage: **343 visually inspected full-frame screenshots** across English (`en-US`) and Simplified Chinese (`zh-CN`), Dark and Light themes, `1440×900` (`100%`) and `1024×760` (`100%` & `150%` View → Zoom with verified `--ui-scale: 1.500`), **108 streaming / 0 non-streaming LLM calls**, `0` uncaught `pageerror`s, startup exact byte-verified bundle `main-BPyzD2z7.js` (`6,168,792` bytes), `0` surviving processes or listeners on `19902`/`19904`, `0` audit repo edits.
  - Confirmed findings (**5 `[CLEAN]` + 1 `[OVERLAPS_DIRTY]` i18n-hunk-isolatable**): `CX-01` (P2), `CX-02` (P2), `CX-03` (P2), `CX-04` (P3), `CX-05` (P3), `CX-06` (P3).
  - Main agent independently inspected high-resolution defect screenshots (`183-running.png`, `191-mismatch.png`, `220-title-repro.png`, `221-zh-header.png`, `151-reader-search.png`, `152-read-esc.png`, `090-pausefocus.png`, `091-pauseafter.png`, `092-nextfocus.png`, `315-deny-en.png`, `316-deny-zh.png`, `263-focus-code.png`, `321-focus-dark.png`) and verified every causal line in live `HEAD` source files.

### Repository Search & Live Source Verification Summary
- Audited `project/delete.ts`, `project/instance.ts`, `project/instance-api.ts`, `project/instance-admission.ts`, `project/instance-preparation.ts`, `project/independent-project-identity.ts`, `question/pending-lifecycle.ts`, `question/index.ts`, `permission/authority.ts`, `task-api/cancellation.ts`, `task-api/retention.ts`, `engine/cancellation-scope.ts`, `engine/task-control-driver.ts`.
- Audited `session/snapshot-transfer.ts`, `session/index.ts`, `session/fork-session.ts`, `cli/execution/export.ts`, `cli/cmd/import.ts`, plus all `Session.importSnapshot` test suites (`pending-permission-retirement.test.ts`, `permission-message-retirement.test.ts`, `completed-failure-write.test.ts`, `harness-round4-astra-remediation.test.ts`).
- Audited `memory/search-text.ts`, `memory/search.ts`, `memory/rollout-summary-facts.ts`, `packages/util/src/unicode-search.ts`.
- Audited `cli/command-info.ts`, `cli/run-error.ts`, `cli/cmd/models.ts`, `cli/cmd/stats.ts`, `cli/cmd/skill.ts`, `cli/cmd/agent.ts`, `cli/cmd/status.ts`, `cli/cmd/db.ts`, `cli/cmd/interactive.ts`, `cli/registry.ts`, `cli/index.ts`, `cli/error.ts`, `test/cli/dispatch.test.ts`.
- Audited `packages/overlay/src/components/terminal/{panel.ts,pane-state.ts,pane-session.ts,views.tsx}`, `services/pty.ts`, `components/App.tsx`, `components/App.chat-title.tsx`, `components/TaskStatusHeader.tsx`, `styles/surfaces/{header.css,conversation.04-chat-header.css}`, `components/DiffView.tsx`, `components/ui/{Dialog.tsx,editor-core.tsx}` + `@kobalte/core` `createEscapeKeyDown`, `components/settings/scheduled-automations/{controller.ts,reads.ts,views.tsx,AutomationDetail.tsx}`, `components/settings/skill-market/{model.ts,scope.ts,skill-install-form.ts,market-install.ts,PanelFeedback.tsx}`, `components/ArtifactSpaceCard.tsx`, `styles/surfaces/artifact-space.css`, and `styles/tokens/design-language.css`.

---

## Verified Root-Cause Analysis & Single-Source Fix Plan

### Slice CW — Backend Runtime, Persistence & CLI (`CW-01`–`CW-04`)

#### `CW-01` (P2 · Lifecycle · Shared Mechanism) — Pending question stalls `DELETE /project/:id` for 5s and fails with HTTP 409
- **Observed Symptom**: Deleting a project with an active session awaiting an unanswered `question` tool call stalls for `DEFAULT_PROMPT_SETTLE_INACTIVITY_MS` (5,000 ms), logs ~20 `"question terminal publication failed"` errors and 5 `"Task-control heartbeat sweep faulted"` errors, and fails with HTTP `409 ProjectDeletePendingError`.
- **Shared-Mechanism Root Cause**:
  1. `deleteProject()` (`packages/opencorvus/src/project/delete.ts:474`) closes project admission (`Instance.closeProjectAdmission`), then deletes tasks (`EngineService.deleteTask` → `task-api/cancellation.ts:cancelTask`) and cancels remaining non-task session prompts (`cancelRemainingProjectSessionPrompts`).
  2. In `cancelRemainingProjectSessionPrompts` (`project/delete.ts:346-386`), prompts are aborted via `cancelSessionPromptInScope` and awaited in `assertSessionPromptSubtreeFinished`, without ever calling `Question.cancelPendingForSessions` or `PermissionAuthority.cancelPendingForSessions` under `projectDeletionAdmission`.
  3. **Horizontal finding**: `task-api/cancellation.ts:672-735` exhibits the **exact same ordering deadlock** for Task-owned sessions during project deletion — it calls `assertSessionPromptSubtreeFinished` at line 680 *before* calling `Question.cancelPendingForSessions` / `PermissionAuthority.cancelPendingForSessions` at lines 726-735.
  4. When a prompt blocked inside `Question.ask()` is aborted while project admission is closed, `question/pending-lifecycle.ts:317` (`armPending`) calls `reenterActiveInstance({ directory, admission: "identity", fn })` without `projectDeletionAdmission` → throws `"Project ... instance admission is closed during deletion"` → catches, logs `"question terminal publication failed"`, and re-arms a 250 ms timer without rejecting `entry.waiters`.
  5. Simultaneously, `projectControlReentry` (`project/independent-project-identity.ts:24`, used by `TaskControlDriver`) declines only on `ifProcessClosing: "decline"`, throwing during project-deletion admission closure and emitting noisy heartbeat fault logs.
- **Single-Source Fix**:
  1. Add optional `ifProjectClosing?: "decline"` to `ActiveInstanceInput<R>` (`project/instance-api.ts`) and honor it inside `assertNotDisposing` (`project/instance.ts`) and `tryProvideActive` (`project/instance-admission.ts`), leaving the default strict throw unchanged for all ordinary callers.
  2. Pass `ifProjectClosing: "decline"` in `projectControlReentry` (`project/independent-project-identity.ts`) so `TaskControlDriver` heartbeats decline cleanly during project deletion, and in `question/pending-lifecycle.ts` (`armPending`'s `finish`), where a declined re-entry quietly reschedules without error logging if `pending[id] === entry` (cancelled immediately via `takePending` when deletion settles questions, while preserving deadline recovery if preflight rolls back).
  3. In **both** `project/delete.ts` (`cancelRemainingProjectSessionPrompts`) and `task-api/cancellation.ts` (`cancelTask`), right after requesting prompt abort and **before** `assertSessionPromptSubtreeFinished`, settle pending `Question` and `PermissionAuthority` requests for all target session IDs under `projectDeletionAdmission`; keep a post-`assertSessionPromptSubtreeFinished` cleanup pass as the closed-producer boundary.

#### `CW-02` (P2 · Lifecycle · Snapshot Transfer Contract) — Snapshot export/import creates ownerless `status: "running"` local tool part
- **Observed Symptom**: Exporting a live session with an unanswered `question` tool (`export --format json`) and importing it (`import --new-id`) succeeds and persists a local (`copySources: undefined`) assistant message with a `status: "running"` tool part that has zero entries in `GET /question`, blocks inclusive fork with HTTP 409, and mutates into `ProcessExecutionInterruptedError` on next turn or restart.
- **Root Cause**: `session/snapshot-transfer.ts:173-177` (`prepareSnapshotMessages`) rejects `part.state.status === "pending"` drafts, but accepts local `part.state.status === "running"` tool parts without distinguishing live local execution from explicitly copied fork history (`info.copySources !== undefined`). `cli/execution/export.ts:182-199` likewise serializes unsettled local running tools into JSON snapshots.
- **Single-Source Fix**:
  1. Define typed `SessionSnapshotIncompleteToolError` (`NamedError.create("SessionSnapshotIncompleteToolError", { sessionID, messageID, partID, tool, status, message })`) in `packages/opencorvus/src/session/snapshot-transfer.ts` and re-export as `Session.SnapshotIncompleteToolError` in `packages/opencorvus/src/session/index.ts`.
  2. Export a single transferable-history validator `assertTransferableSnapshotMessages(messages)` in `session/snapshot-transfer.ts`:
     - Reject any `tool` part with `state.status === "pending"`.
     - Reject any **local** (`info.copySources === undefined`) `tool` part with `state.status === "running"` with `SessionSnapshotIncompleteToolError` naming `sessionID`, `messageID`, `partID`, `tool`, and `status`.
     - Preserve explicitly copied historical messages (`info.copySources !== undefined`) under the existing fork provenance contract.
  3. Enforce `assertTransferableSnapshotMessages` in both `prepareSnapshotMessages` (`session/snapshot-transfer.ts` → `Session.importSnapshot` / `cli/cmd/import.ts`) and `exportSession` (`cli/execution/export.ts`) when `format === "json"`.

#### `CW-03` (P3 · Fragmentation · Search Contract) — Project memory rollout search drops symbol/emoji-only queries
- **Observed Symptom**: `GET /experimental/project-memory/rollouts?query=%F0%9F%8C%8A` returns `{"query":"🌊","items":[]}` even though the indexed rollout title contains `🌊`, whereas global memory, QuickNote, and semantic project memory search all return hits.
- **Root Cause**: `memory/rollout-summary-facts.ts:300-305` relies exclusively on `memoryFtsPhrases()` (which tokenizes `/[\p{L}\p{M}\p{N}]+/gu`) and immediately returns `[]` when no Full-Text Search (FTS) word phrases exist, whereas `memory/search.ts:115-175` has a separate ad-hoc symbol-only path using `unicodeCaseInsensitiveGlob`.
- **Single-Source Fix**:
  1. Centralize query classification in `packages/opencorvus/src/memory/search-text.ts` via `classifyMemorySearchQuery(raw, maxTerms?)` returning `{ kind: "empty" } | { kind: "fts"; query; phrases } | { kind: "literal"; query; globPattern }`, plus a shared `memoryLiteralExcerpt(source, query)` helper using Normalization Form C (NFC) grapheme clustering, `unicodeSimpleCaseFold`, and surrogate-pair-safe window slicing.
  2. Wire both `packages/opencorvus/src/memory/search.ts` and `packages/opencorvus/src/memory/rollout-summary-facts.ts` (`search`) to `classifyMemorySearchQuery`, giving rollout search project-scoped NFC literal matching across `body`, `title`, and `slug` with accurate `matchField`, `excerpt`, `matchOffset`, and `score`.

#### `CW-04` (P3 · Fragmentation · CLI Machine-Output Contract) — `models` & `stats` lack `--json` / `--format json` and unified command descriptors
- **Observed Symptom**: `models --json`, `models --format json`, `stats --json`, and `stats --format json` fail with stderr `Unknown argument`, whereas neighboring commands (`status`, `config`, `session list`, `export`, `skill list`, `db`) support machine-readable JSON output and structured JSON errors (`writeRunError`).
- **Root Cause**: `cli/command-info.ts` and `cli/run-error.ts` maintain split hardcoded command lists (`FORMAT_JSON_COMMANDS`, `JSON_FLAG_COMMANDS`, `FORMAT_JSON_SUBCOMMANDS`, `jsonFlagSubcommands`) that omit `models` and `stats` (and omit `skill list` from `FORMAT_JSON_SUBCOMMANDS`), while `cli/cmd/models.ts` and `cli/cmd/stats.ts` only render text/tables and print plain `UI.error` diagnostics on failures.
- **Single-Source Fix**:
  1. Define ONE machine-output capability descriptor in `packages/opencorvus/src/cli/command-info.ts` (`cliOutputCapabilities`) consumed directly by `packages/opencorvus/src/cli/run-error.ts` (deleting parallel hardcoded sets), adding `models` and `stats` to both `--json` and `--format json` (and `skill list`/`ls` to `--format json`).
  2. Add a shared `resolveTextOrJsonOutputFormat({ format, json })` validator in `cli/run-error.ts` (matching `resolveDbOutputFormat` and rejecting contradictory `--format text --json` / `--format json --no-json`), and handle conflicting format flags cleanly in `executionInvocation`.
  3. Wire `--json` and `--format <text|json>` into `cli/cmd/models.ts` (emitting structured model metadata from `Provider.catalog` + `publicModel` on stdout and throwing typed `CliInputError` in JSON mode so `runCli` emits structured `writeRunError` JSON on stdout) and `cli/cmd/stats.ts` (emitting structured usage stats from `readSessionStats` + `rankedModelUsage` + `rankedToolUsage` on stdout).
  4. Update the two obsolete assertions in `packages/opencorvus/test/cli/dispatch.test.ts` (which used `models` as a stand-in for a non-JSON command) to use `github` and add positive JSON-mode dispatch cases for `models` and `stats`.

---

### Slice CX — Desktop Web UI (`CX-01`–`CX-06`)

#### `CX-01` (P2 · Contradiction) — Close split names a different terminal
- **Root Cause**: `components/terminal/panel.ts:102` builds the pane-2 close confirmation title as `${terminalTabState(props.tabID)?.title || ...} 2` (reading pane 0's tab title instead of pane 1's resolved title), while `pane-state.ts:248-260` computes each pane's own `paneDisplayTitle` and only publishes pane 0's title to `terminalTabState`.
- **Single-Source Fix**:
  1. Track per-pane resolved display titles in `packages/overlay/src/services/pty.ts` (`setTerminalPaneTitle`, `terminalPaneTitle`, `clearTerminalPaneTitles`) alongside `terminalPaneActiveCommands`.
  2. Publish `paneDisplayTitle()` from `components/terminal/pane-state.ts` (the exact signal rendered in `views.tsx:365`) for every pane index and clean up on unmount/tab clear.
  3. Read `terminalPaneTitle(props.tabID, 1)` inside `components/terminal/panel.ts:102` (`closeSecondaryPane`) and use `paneDisplayTitle()` in `components/terminal/pane-session.ts:542` (`replaceSession`) so pane headings and destructive confirmation modals share one identity source.

#### `CX-02` (P2 · Visual & Layout) — Evolution squeezes a running fork down to two fragments
- **Root Cause**: `styles/surfaces/header.css:34-53,309-318` uses an unscaled `380px` container breakpoint (which fails to trigger at `150%` zoom on a `~520px` chat pane beside Evolution), keeps `.chat-header-actions` completely uncompressed (including redundant `header-fork-session`, already in the `...` title menu), lets `.chat-title__base` collapse to `0px` while `.chat-title__suffix` (`flex: 0 0 auto`) and `#taskStatus` refuse to yield, causing `.chat-header-main` (`overflow: hidden`) to hard-clip `(fo` and `Ru` / `(分` and `执` mid-glyph.
- **Single-Source Fix**:
  1. Establish a single scale-aware (`em`-based) `@container chat-header` policy in `styles/surfaces/header.css` and `styles/surfaces/conversation.04-chat-header.css`.
  2. Below `34em` (narrow chat header beside Evolution/Right Dock, especially at `150%` zoom):
     - Hide `.chat-title-icon` and the redundant `.chat-header-actions [data-ui="header-fork-session"]` button (Fork remains immediately accessible in the `chat-title-more` `...` menu right beside the title).
     - Tighten `.chat-header-main` / `.chat-header-actions` gaps and compact `#taskStatus` (`.chat-task-status`) to a crisp spinner-only badge whose full localized status remains exposed via `title`, `aria-label`, and visually-hidden `.status-copy`.
     - Switch `.chat-title-usage-trigger` to single-unit ellipsis (`display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`) so the conversation title and fork suffix ellipsize smoothly as one continuous string without ever crushing the base title to zero or clipping glyphs mid-character.

#### `CX-03` (P2 · Focus & Keyboard) — Escape in Find dismisses the entire Version Reader
- **Root Cause**: `packages/overlay/src/components/DiffView.tsx:603-620` attaches a capture-phase `keydown` listener on `.diff-version-reader` that intercepts every plain `Escape`, calls `preventDefault()` + `stopPropagation()`, and closes the entire reader before CodeMirror's `.cm-search` / `.cm-gotoLine` panel can consume `Escape`. Verified in `@kobalte/core`'s `createEscapeKeyDown` (`BASJUNIE.js`) that Kobalte already listens in bubble phase on `document` and skips dismissal whenever `e.defaultPrevented` is true.
- **Single-Source Fix**: Remove the capture-phase Escape hijack in `packages/overlay/src/components/DiffView.tsx:602-621`, delegating Escape layering cleanly to CodeMirror's search/go-to-line panels first and Kobalte `Dialog`'s shared dismissal + focus-return path on the subsequent Escape when no inner panel handled it.

#### `CX-04` (P3 · Focus & Keyboard) — Pausing a schedule loses keyboard position
- **Root Cause**: `components/settings/scheduled-automations/controller.ts:169` (`performStatusChange`) merges the confirmed status receipt, then calls `void load(current.id, { authority })` without `{ background: true }`. `reads.ts:269-271` sets `loading(true)`, causing `views.tsx:258` to unmount `<AutomationDetail>` and destroy the focused `data-ui="automation-status"` button, dropping focus to `document.body`.
- **Single-Source Fix**:
  1. Call `void load(current.id, { background: true, authority })` in `performStatusChange` so `<AutomationDetail>` remains mounted during post-receipt reconciliation.
  2. Track `refs.detailStatusButton` in `AutomationDetail.tsx` / `reads.ts` and preserve focus on `refs.detailStatusButton` after status mutation settles unless the user moved focus elsewhere (matching `performRun`'s exact focus-preservation contract).

#### `CX-05` (P3 · Localization · Hunk-Isolated i18n) — Skill policy warning keeps its previous language
- **Root Cause**: `skill-install-form.ts:207-212` and `market-install.ts:118-121` pre-interpolate `details: `${label} · ${t("skill.policy")}: ${t("skill.policy.deny")}`` into a frozen string in `ResourceNotice.details` and set the heading key to bare `"skill.policy.deny"` (`"Deny"` / `"禁止"`). Switching locale updates the heading while leaving `details` frozen in the previous language.
- **Single-Source Fix**:
  1. Allow `ResourceNotice.details` (`skill-market/model.ts`) to be a reactive getter `string | (() => string | undefined)` evaluated inside `PanelFeedback.tsx`.
  2. Extract a single shared `skillInstallResultNotice(label, policy, options?)` builder in `skill-market/scope.ts` used by both `skill-install-form.ts` and `market-install.ts`.
  3. Add clear localized key `skill.install_denied_policy` to `packages/overlay/src/i18n/{en-US,zh-CN}.json` (hunk-isolated during commit to preserve all sibling i18n hunks) explaining that installation succeeded under a denied policy, with dynamically localized `details: () => `${label} · ${t("skill.policy")}: ${t(`skill.policy.${policy}`)}``.

#### `CX-06` (P3 · Visual & Layout) — Gallery keyboard focus visible only around lower half of card
- **Root Cause**: `styles/surfaces/artifact-space.css:505-587` clips `.artifact-space-card` with `overflow: hidden` and renders an opaque `position: relative` `.artifact-space-card__cover` inside `.artifact-space-card__trigger`, occluding the top half of the browser's inner button focus outline.
- **Single-Source Fix**:
  1. Suppress the occluded inner outline on `.artifact-space-card__trigger:focus-visible` and `.artifact-space-row__main:focus-visible` (`outline: none;`).
  2. Draw the canonical full-perimeter outer focus ring (`border-color: var(--oc-control-focus-edge); box-shadow: var(--oc-control-focus-shadow);`) on `.artifact-space-card:has(> .artifact-space-card__trigger:focus-visible)` and `.artifact-space-row:has(> .artifact-space-row__main:focus-visible)` so the ring surrounds the entire card/row above the cover while keeping `.artifact-space-card__pin-btn:focus-visible` separate and preserving a distinct combined style when `[data-selected="true"]` is also focused.

---

## Verification Plan
1. **Backend Targeted Tests & Gates (`packages/opencorvus`)**:
   - Add focused positive contract test suite `packages/opencorvus/test/round32-slices-cw-cx-remediation.test.ts` covering `CW-01` (project deletion with pending session question & pending task question + clean `ifProjectClosing: "decline"` reentry), `CW-02` (reject local running/pending tool on both JSON export and `Session.importSnapshot` with `SessionSnapshotIncompleteToolError`, while preserving explicitly copied `copySources` history), `CW-03` (shared `classifyMemorySearchQuery` & `memoryLiteralExcerpt` + rollout emoji/symbol search parity with project scoping), and `CW-04` (unified `cliOutputCapabilities`, `models --json`/`--format json` success & structured error, `stats --json`/`--format json` success & structured error, conflict rejection).
   - Run `bun test --cwd packages/opencorvus test/round32-slices-cw-cx-remediation.test.ts test/cli/dispatch.test.ts test/cli/startup.test.ts`, `bun run --cwd packages/opencorvus typecheck`, and `bun run check:module-topology`.
2. **Overlay Pure-Logic Unit Tests, Gates & Production Build (`packages/overlay`)**:
   - Add focused pure-logic unit tests `packages/overlay/test/round32-slices-cx-remediation.test.ts` (zero DOM/UI automation!) covering `CX-01` per-pane title store & lookup, `CX-05` shared reactive `skillInstallResultNotice` formatting across `en-US` and `zh-CN`, and `CX-02`/`CX-03` helper invariants.
   - Run `bun test --cwd packages/overlay test/round32-slices-cx-remediation.test.ts`, `bun run check:i18n`, `bun run check:css-tokens`, `bun run --cwd packages/overlay typecheck`, and `bun run --cwd packages/overlay build:vite`.
3. **Real Visible Headed Chrome Visual Verification (`scratch/verify-cx-runner.mjs`)**:
   - Isolated ports `19906` (OpenCorvus server serving freshly built `packages/overlay/dist-vite`) and `19907` (strict streaming SSE mock LLM asserting `stream === true`).
   - Node.js Playwright with visible installed Chrome (`headless: false`, `--force-device-scale-factor=1`), exact startup byte-verification `servedBundle === distBundle`, `0` uncaught `pageerror`, `0` non-streaming LLM calls, and clean process/socket teardown.
   - Capture & **manually inspect at high resolution** via `read_file` verification screenshots proving all 6 UI fixes (`CX-01` EN/ZH split-close modal matching pane 2 heading, `CX-02` `1024×760` `150%` zoom running fork beside Evolution in EN & ZH with readable ellipsized title and unclipped compact status pill, `CX-03` Version Reader Escape #1 closing Find while keeping Reader open & Escape #2 closing Reader cleanly, `CX-04` Pause/Resume keeping focus on `data-ui="automation-status"` and next Tab advancing to Delete, `CX-05` Denied skill install notice dynamically switching heading & details from EN to ZH, `CX-06` full-perimeter Gallery focus ring around cover + body in Light and Dark themes plus distinct Pin focus).
4. **Clean Scoped Commits, Repo Gates & Push**:
   - Stage and commit backend fixes, overlay fixes (with hunk-isolated i18n staging), and updated spec + hunk-isolated `specs/README.md` / `specs/records/2026-12/README.md`.
   - Run `bun run docs:check -- --treeish HEAD`, `bun run api:routes-check -- --treeish HEAD`, `bun run check:architecture-index`, `bun run check:module-topology`.
   - Fetch, merge if behind, verify `origin/main..HEAD`, push to `origin/main`, confirm `ANCESTRY_OK` and preserved sibling dirty entries.

---

## Delivery Ledger

### Implemented Root-Cause Fixes
- **Backend (Slice CW — `CW-01`–`CW-04`)**:
  - **`CW-01`**: Added opt-in `ifProjectClosing?: "decline"` to `ActiveInstanceInput` (`project/instance-api.ts`, `project/instance.ts`, `project/instance-admission.ts`), wired it into `projectControlReentry` (`project/independent-project-identity.ts`) and `armPending` (`question/pending-lifecycle.ts`), and settled pending `Question` and `PermissionAuthority` requests under `projectDeletionAdmission` **before** `assertSessionPromptSubtreeFinished` (plus post-prompt closed-producer pass) in both `project/delete.ts` (`cancelRemainingProjectSessionPrompts`) and `task-api/cancellation.ts` (`cancelTask`).
  - **`CW-02`**: Added typed `SessionSnapshotIncompleteToolError` and shared `assertTransferableSnapshotMessages` in `session/snapshot-transfer.ts` (re-exported as `Session.SnapshotIncompleteToolError` in `session/index.ts`), enforced on both JSON snapshot export (`cli/execution/export.ts`) and snapshot import (`session/snapshot-transfer.ts` → `Session.importSnapshot`), rejecting unsettled local `pending`/`running` tool parts while preserving explicitly copied historical `copySources` provenance.
  - **`CW-03`**: Centralized `classifyMemorySearchQuery` and `memoryLiteralExcerpt` in `memory/search-text.ts` and wired both `memory/search.ts` and `memory/rollout-summary-facts.ts`, restoring project-scoped Normalization Form C (NFC) Unicode literal matching and accurate `matchField`/`excerpt`/`matchOffset` for symbol/emoji-only rollout queries (`🌊`, `::`).
  - **`CW-04`**: Consolidated CLI machine-output descriptors into `cliOutputCapabilities` in `cli/command-info.ts` consumed by `cli/run-error.ts`, added shared `resolveTextOrJsonOutputFormat`, wired `--json` / `--format <text|json>` and structured `CliInputError` JSON errors into `cli/cmd/models.ts` and `cli/cmd/stats.ts`, and aligned `test/cli/dispatch.test.ts`.
- **Desktop Web UI (Slice CX — `CX-01`–`CX-06`)**:
  - **`CX-01`**: Added per-pane display title tracking (`setTerminalPaneTitle` / `terminalPaneTitle` / `clearTerminalPaneTitles`) in `services/pty.ts`, published directly from `paneDisplayTitle()` in `components/terminal/pane-state.ts`, and consumed by `components/terminal/panel.ts` (`closeSecondaryPane`) and `components/terminal/pane-session.ts` (`replaceSession`).
  - **`CX-02`**: Replaced the unscaled `380px` breakpoint in `styles/surfaces/header.css` with a cohesive scale-aware `@container chat-header (max-width: 34em)` layout policy that hides `.chat-title-icon` and redundant `header-fork-session` (still in the adjacent `...` title menu), compacts active `#taskStatus` to an accessible spinner pill with visually hidden `.status-copy`, and ellipsizes `.chat-title-usage-trigger` as a single readable unit.
  - **`CX-03`**: Removed the capture-phase Escape hijack in `components/DiffView.tsx`, allowing CodeMirror's Find / Go to line panel to consume the first Escape and return focus to `.cm-content` while Kobalte `Dialog`'s shared bubble-phase Escape closes the Version Reader and restores trigger focus on the second Escape.
  - **`CX-04`**: Switched post-receipt reconciliation in `components/settings/scheduled-automations/controller.ts` (`performStatusChange`) to `{ background: true, authority }` and added `refs.detailStatusButton` focus preservation (`model.ts`, `AutomationDetail.tsx`, `controller.ts`) so Pause/Resume keeps keyboard focus on the status button.
  - **`CX-05`**: Extended `ResourceNotice.details` (`skill-market/model.ts`, `PanelFeedback.tsx`) to support reactive getters, unified local and market install notices via `buildSkillInstallResultNotice` (`skill-market/scope.ts`, `skill-install-form.ts`, `market-install.ts`), and added localized `skill.install_denied_policy` to `en-US.json` and `zh-CN.json`.
  - **`CX-06`**: Replaced occluded inner button outlines with full-perimeter `--oc-control-focus-shadow` outer rings on `.artifact-space-card:has(> .artifact-space-card__trigger:focus-visible)` and `.artifact-space-row:has(> .artifact-space-row__main:focus-visible)` in `styles/surfaces/artifact-space.css`, keeping Pin button focus and selected+focused states visually distinct.

### Verification Evidence
- **Backend Automated Verification**:
  - `bun test --cwd packages/opencorvus test/round32-slices-cw-cx-remediation.test.ts test/cli/dispatch.test.ts`: **11 pass / 0 fail** (119 assertions).
  - `bun run --cwd packages/opencorvus typecheck`: **0 errors**.
  - `bun run check:module-topology`: **0 static cycles, 0 server cycles, 2,176 modules / 13,279 static edges clean**.
- **Overlay Automated Verification & Build**:
  - `bun test --cwd packages/overlay test/round32-slices-cx-remediation.test.ts`: **2 pass / 0 fail** (18 assertions).
  - `bun run --cwd packages/overlay check:i18n`: **ok** (2 locales, 6,174 top-level keys).
  - `bun run --cwd packages/overlay check:css-tokens`: **ok** (16,136 references valid across 138 stylesheets & 1,007 TS/TSX files).
  - `bun run --cwd packages/overlay typecheck`: **0 errors**.
  - `bun run --cwd packages/overlay build:vite`: **ok** (`main-CrCaPwj9.js`, `6,169,920` bytes).
- **Real Visible Headed Chrome Visual Verification (`scratch/verify-cx-runner.mjs`)**:
  - Isolated ports `19906` / `19907`, Node.js Playwright, visible installed Google Chrome (`headless: false`, `--force-device-scale-factor=1`), exact startup byte-verification `servedBundle === distBundle` (`main-CrCaPwj9.js`, `6,169,920` bytes), **11 streaming / 0 non-streaming LLM calls**, **0 uncaught `pageerror`s**, **0 surviving listeners** on `19906`/`19907`.
  - **15/15 verification screenshots** manually inspected at high resolution via `read_file`:
    - `01-cx01-zh-dark-split-close.png`, `02-cx01-en-light-split-close.png` (Pane 2 close confirm matches actual secondary pane heading in ZH Dark & EN Light).
    - `03-cx02-en-zoom150-evolution-running.png`, `04-cx02-zh-zoom150-evolution-running.png` (`1024×760` at `160%` zoom beside Evolution: readable `CXGallery …` title + crisp `32px` circular running spinner pill with localized `aria-label` in EN & ZH).
    - `05-cx03-reader-find-open.png`, `06-cx03-after-first-escape-reader-open.png`, `07-cx03-after-second-escape-reader-closed.png` (Escape #1 closes Find & returns cursor to `.cm-content`; Escape #2 closes Version Reader & returns focus ring to `查找版本文本`).
    - `08-cx04-before-pause-focus.png`, `09-cx04-after-pause-focus-retained.png`, `10-cx04-next-tab-on-delete.png` (Pause keeps focus ring locked on `恢复`; next Tab lands directly on `删除`).
    - `11-cx05-en-denied-notice.png`, `12-cx05-zh-denied-notice-relocalized.png` (Denied skill notice dynamically switches heading and expanded Details from EN `Policy: Deny` to ZH `权限策略: 禁止` while preserving the literal filesystem path).
    - `13-cx06-gallery-focus-light.png`, `14-cx06-pin-focus-separate.png`, `15-cx06-gallery-focus-dark.png` (Continuous full-perimeter rounded focus ring around cover + body in Light and Dark themes, with separate circular Pin focus ring).
