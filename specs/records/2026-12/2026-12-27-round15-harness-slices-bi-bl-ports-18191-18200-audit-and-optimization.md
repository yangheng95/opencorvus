# Round 15 Harness Real-Machine Audit & Optimization (Slices BI–BL, Ports 18191–18200)

- **Date**: 2026-12-27
- **Branch / Base Commit**: `main` @ `5369715ef` (audits launched at `b2c9cb0af`, clean-file verified at `5369715ef`)
- **Audit Mode**: 4 parallel isolated read-only Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) real-machine audits covering Compaction/Rewind/Provider/Tools (Slice BI), RSI/Expert Squads/CLI/Import-Export/HTTP (Slice BJ), and visible headed Chromium GUI (Slices BK, BL), followed by root-cause source remediation, strictly positive backend contract tests, and visible headed Chromium post-fix visual verification on isolated port `18195` (mock `18200`).
- **Scope**: 22 confirmed live defects (`1 P1`, `8 P2`, `13 P3`) — **19/22** (`1 P1`, `7 P2`, `11 P3`) lie in 100% clean zero-collision files (`git status --short`) and are remediated at their architectural root causes; **3/22** (`BI-03`, `BK-03`, `BL-07`) target files actively edited by concurrent workspace tasks and are explicitly deferred to preserve shared-workspace isolation.

---

## Recall

### 1. User Original Request
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. Acceptance Criteria
1. All 4 isolated read-only Astra real-machine audits (**Slices BI–BL**, ports `18191`–`18194`, mocks `18196`–`18199`) complete cleanly (`exit 0`) with full teardown (`0 LISTENING` on `18191`–`18200`, all `%TEMP%\oc-r15-slice-*` removed).
2. All **19/22** zero-collision confirmed defects (`BK-01`, `BI-01`, `BI-02`, `BI-04`, `BJ-01..05`, `BK-02`, `BK-04..06`, `BL-01..06`) are fixed at their single-source-of-truth architectural root causes with zero fallbacks, zero compatibility shims, zero database schema migrations, zero OpenAPI drift, and zero edits to any foreign-dirty file in `git status --short`.
3. Every Phase A backend/protocol/CLI fix (9 defects) is verified by strictly positive contract tests (`packages/opencorvus/test/harness-round15-bi-bj-bk-remediation.test.ts`, zero negative-assertion tests) plus targeted existing regressions (`session/rewind`, `tool/read`, `tool/bash`, `rsi/invariant-verifier`, `cli/import`, `session/loop-active-turn`).
4. `packages/opencorvus` and `packages/overlay` `typecheck`, overlay `build` (`check:renderer-surface`), `check:i18n`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:architecture-index`, and `--treeish HEAD` gates (`api:routes-check`, `docs:check`, `module-topology`, `check:release-mutation-topology`) pass cleanly.
5. Every Phase B Overlay UI fix (10 defects: `BK-02`, `BK-04..06`, `BL-01..06`) is verified in visible headed Chromium (`headless: false`, Node.js + `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`) against isolated port `18195` (mock `18200`, `%TEMP%\oc-r15-verify`) with `PAGE_ERRORS: []`, manual `read_file` visual inspection of every post-fix PNG, zero UI automated tests added, and full teardown verification.
6. Scoped exact-path Git commits preserve all foreign working-tree changes, followed by `git fetch origin main`, merge if behind, `origin/main..HEAD` audit, and `git push origin main` through `.husky/pre-push` (never `--no-verify`).

### 3. Hard Constraints (`AGENTS.md`)
- Persist `Recall` and remediation plan in `specs/` before modifying any source code; re-read `Recall` after context compaction.
- Mandatory horizontal audit for any queue, wake, recovery, or terminal-state convergence defect (`BK-01` P1) across all production entry points, standalone assistant / Task / Mission / Subagent / Inbox ownerships, normal vs error paths, restart recovery, and multi-project isolation.
- Single current implementation and single source of truth; no fallback paths, no compatibility shims, no shadow state, no synthetic/hidden messages.
- Strictly positive contract tests only; zero negative-assertion tests.
- Zero UI automated tests; UI delivery uses real visible Graphical User Interface (GUI) interaction, screenshots, and manual visual inspection.
- Preserve all concurrent foreign working-tree edits in `git status --short`; never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.

### 4. Read Materials & Full-Repo Collision Audit
- **Astra Reports & Defect Screenshots Inspected**:
  - `scratch/round15/slice-bi/report.md` (440 HTTP, 224 streaming LLM, 3 cold restarts -> 4 defects: `BI-01..02` P2, `BI-03..04` P3)
  - `scratch/round15/slice-bj/report.md` (508 HTTP, 85 CLI, 102 streaming LLM -> 5 defects: `BJ-01` P2, `BJ-02..05` P3)
  - `scratch/round15/slice-bk/report.md` + 4 key defect PNGs visually inspected (`26-submit-failed.png`, `76-stranded-after-restart.png`, `11-east-preview.png`, `53-help.png`; 85 PNGs, 66 streaming LLM -> 6 defects: `BK-01` P1, `BK-02..04` P2, `BK-05..06` P3)
  - `scratch/round15/slice-bl/report.md` + 4 key defect PNGs visually inspected (`216-command-hidden.png`, `123-false-failure.png`, `140-toggle-lost.png`, `175-archive.png`; 261 PNGs, 36 streaming LLM -> 7 defects: `BL-01..02` P2, `BL-03..07` P3)
- **Collision Audit (`git status --short` @ `5369715ef`)**:
  - **19/22 Clean**: `BK-01`, `BI-01`, `BI-02`, `BI-04`, `BJ-01`, `BJ-02`, `BJ-03`, `BJ-04`, `BJ-05`, `BK-02`, `BK-04`, `BK-05`, `BK-06`, `BL-01`, `BL-02`, `BL-03`, `BL-04`, `BL-05`, `BL-06`.
  - **3/22 Deferred (Foreign-Dirty Collision)**:
    - `BI-03` (P3): `server/routes/session/lifecycle.ts`, `server/error-handler.ts`, and generated `packages/sdk/openapi.json` / `types.gen.ts`.
    - `BK-03` (P2): `packages/overlay/src/utils/top-layer.ts` and `packages/overlay/src/components/interactive-artifact/inline-vega-view.ts`.
    - `BL-07` (P3): `packages/overlay/src/i18n/zh-CN.json`.

---

## Horizontal Audits of Shared Mechanisms

### 1. Pre-Admission Turn Preparation Failure & `pendingDelivery` Convergence (`BK-01`, P1)
- **Scope Audited**: `session/loop-active-turn.ts`, `session/loop-turn.ts`, `session/assistant-commits.ts`, `session/message-row-writers.ts`, `tool/surface-resolver.ts`, `tool/resolved-surface-state.ts`, `conversation/capability.ts`, `session/loop-wait.ts`, `session/interrupted-assistant-recovery.ts`.
- **Shared Production Entry Points**: Standalone chat (`session/harness-driver.ts`), Task root & projected worker (`engine/task.ts`, `orchestrator/*`), Mission (`mission/session.ts`), Subagent (`runtime/subagent-runtime.ts`), Inbox replay (`session/inbox-runner.ts`), Background wake (`session/background-wakeup.ts`) — ALL execute model turns through `runActiveTurnLoop` -> `executeStep` in `session/loop-active-turn.ts` and `processTurn` in `session/loop-turn.ts`.
- **Dual Root Cause**:
  1. **Catalog Snapshot TOCTOU Drift**: `tool/surface-resolver.ts` computes `activeSkillNames` from `currentCatalog` (built from `SkillManager.installed()` #1), then `finalizeSkillSurface` calls `resolveSkillTool` -> `ConversationCapability.resolveSkillSurface`, which re-reads `await SkillManager.installed()` #2 instead of resolving against the occurrence's already-captured catalog snapshot. Any external skill directory mutation between read #1 and read #2 throws `ConversationCapability.InvalidAssignmentError` (`400`) mid-occurrence.
  2. **Unsettled Pre-Admission Preparation Failure**: In `session/loop-active-turn.ts:525-547`, `executeStep` settles permanent setup errors ONLY for `resolveSessionTurnModel(...)` via `settleModelResolutionFailure` — and even that helper called `Session.updateMessage` instead of `Session.beginAssistantReply` (Wait: `upsertMessageRow` clears `pendingDelivery` on insert of a new assistant message with `acceptedInputMessageIDs`, AND `Session.beginAssistantReply` guarantees `acceptedInputMessageIDs` is present and transactional!). Worse, `processTurn(...)` at lines `575-620` had ZERO pre-admission failure settlement: if `resolveOccurrenceHarnessGrants`, `resolveTools`, `finalizeResolvedToolSkillSurface`, or prompt assembly threw any permanent non-cancellation error (`ConversationCapability.InvalidAssignmentError`, `Provider.*`, `NamedError`, etc.) BEFORE `ensureTurnAdmitted()` committed the assistant message, the error escaped raw out of `executeStep` leaving `pendingDelivery = 1` stranded on the user message across cold restarts with zero assistant reply and zero owner!
- **Architectural Root-Cause Fix**:
  1. Reuse the single occurrence's captured `installed` skill snapshot from `currentCatalog` across `tool/surface-resolver.ts` -> `tool/resolved-surface-state.ts` -> `conversation/capability.ts` (one catalog revision per occurrence, zero mid-turn TOCTOU).
  2. Unify pre-admission setup/preparation failure settlement in `session/loop-active-turn.ts`: wrap `processTurn(...)` so when a non-cancellation error occurs before any assistant reply is committed for `stepInput.lastUser` (and not a transient retryable/abort/control-lease-fence error), `settleTurnPreparationFailure` atomically persists a terminal `Message.Assistant` (`finish: "error"`, `error: replyError`, `acceptedInputMessageIDs`, `time.completed: now`) via `Session.beginAssistantReply` (or `Session.updateMessage` if `openAssistant` already exists), clearing `pendingDelivery = 0` transactionally, publishing `Session.Event.Error`, and returning `"stop"` cleanly across standalone assistant, Task root, Mission, Subagent, and Inbox occurrences!

### 2. Rewind Continuity Across Same-Target Re-Creation (`BI-01`, P2)
- **Scope Audited**: `session/rewind.ts`, `snapshot/checkpoint.ts`.
- **Root Cause**: `priorRewindBoundaries` only indexes messages strictly *after* `targetMessageID`, dropping receipts targeting `targetMessageID` itself; and `applyRewindPlan` does not splice prior applied restore transitions into the ordered per-path change sequence evaluated by `FileCheckpoints.revertFiles`, causing `checkpoint.ts:437` to compare the first creation's `afterHash` directly against the second creation's `existedBefore: false` and permanently skip the file.
- **Architectural Fix**: Persist durable per-file restored state (`restoredFiles`: path, existed, hash, mode, covered checkpoint IDs / watermark) in the existing JSON `evidence` of `user_rewind` receipts (zero DB schema change), and evaluate each path's ordered timeline including applied rewind transitions in `session/rewind.ts` + `snapshot/checkpoint.ts`. Same-target re-creation (serial, overlapping mid-turn, and post-restart) stays continuous, while unrecorded manual edits after a rewind still break continuity and are safely skipped.

### 3. Single Stream Capture Owner for Shell Recovery Output (`BI-02`, P2)
- **Scope Audited**: `shell/output.ts`, `tool/bash.ts`, `tool/tool.ts`, `tool/truncation.ts`, `session/tool-output-authority.ts`.
- **Root Cause**: `ShellOutputAccumulator` drops earlier stdout/stderr chunks beyond `512 * 1024` chars and prepends `[... N bytes truncated from earlier stdout ...]`, then `Truncate.modelResult` saves that already-truncated tail to `tool-output/<id>` while `toolOutputRecoveryHint` unconditionally promises `"Full output saved to: <path>"`.
- **Architectural Fix**: Capture unbounded redacted foreground shell stream chunks directly into a bounded-memory spill/session tool-output artifact (or pass full captured bytes when spilling to disk while keeping the live in-memory tail bounded at 512 KB!) so when `bash` exceeds the model preview cap, the saved `tool-output/<id>` file contains the **actual complete stdout/stderr** (zero dropped prefix bytes!), OR if a hard ceiling is ever enforced, carry exact dropped-byte counts explicitly in the recovery notice without falsely claiming `"Full output saved"`. Spilling chunks sequentially to the session artifact file once output exceeds `Truncate.MAX_BYTES` guarantees O(1) memory AND 100% lossless full recovery!

### 4. Exact Rendered Byte Budget for `read` Tool (`BI-04`, P3)
- **Scope Audited**: `tool/text-file.ts`, `tool/read.ts`.
- **Root Cause**: `textFilePageCollector` and `batchReadWindows` charge raw source line bytes against `MAX_TEXT_FILE_PAGE_BYTES` (`51,200`), then add `<path>`, `<type>`, `<content>`, line-number prefixes (`"1969: "`), separators, and continuation notices afterward — pushing rendered UTF-8 output to 62,094 bytes.
- **Architectural Fix**: Account for the exact rendered UTF-8 overhead (wrapper envelope, per-line number prefix width `${lineNum}: `, separators, and worst-case continuation notice) inside the shared page byte budget for both single-file and batch `read`, deriving `nextOffset` strictly from the rows that fit within `51,200` rendered UTF-8 bytes.

### 5. RSI Duplicate-Block Verification, Canonical Path Validation, Expert Squad Validation & CLI Import Diagnostics (`BJ-01..05`)
- **`BJ-01`**: Update `InvariantVerifier.checkInstructions` in `rsi/invariant-verifier.ts` to compare before vs after normalized block occurrence counts/locations: reject ONLY newly added duplicate occurrences (an additional copy or new duplicate path introduced by the edit), allowing pre-existing unchanged factory occurrences to survive unrelated edits in the same file.
- **`BJ-02`**: Change `if (query.sessionID)` -> `if (query.sessionID !== undefined)` in `server/routes/squad-route-operations.ts` so `?sessionID=` fails with canonical `400 Invalid sessionID`.
- **`BJ-03`**: Validate genome asset keys with the shared `assertValidGenomeEditPath` / canonical forward-slash check on BOTH `EffectiveGenome.readAssetContent` (`GET /gateway/rsi/asset`) and `POST /gateway/rsi/assets/edit` (rejecting Windows `\` consistently with a field-specific validation error instead of normalizing on GET and returning 422 on POST).
- **`BJ-04`**: Validate `id` and optional `namespace` in `ExpertSquadCatalogInspectionQuerySchema` and `ExpertSquadSettingsDetailQuerySchema` (`expert-squad/catalog.ts`) via shared `ExpertSquadIDSchema` / `ExpertSquadNamespaceSchema` inside `superRefine`, returning field-specific `400` errors while preserving identical OpenAPI schema output.
- **`BJ-05`**: Add named `ImportFileInvalidSnapshotError` in `cli/cmd/import.ts`, detect HTTP transcript exports (`session` + `messages` without `info`) with an actionable hint pointing to `opencorvus export --format json`, and translate `Session.importSnapshot` Zod structural errors cleanly instead of falling through to generic `"Unexpected error"`.

### 6. Overlay UI Coherence, Viewport Safety & Keyboard Focus Stewardship (`BK-02`, `BK-04..06`, `BL-01..06`)
- **`BK-02`**: Pass `entry.label` as `displayName` from `AttachmentPreview.tsx` -> `openStoredDocument` (`services/file-workbench/documents.ts`), keeping `file.filename` intact for downloads while preserving exact composer numbering (`1. report.txt`, `2. report.txt`) in Right Dock tabs regardless of opening order.
- **`BK-04`**: Fix `PresentationArtifact.tsx` shortcut help overlay to target `.r-overlay-content` (and `.r-overlay-viewport`), give it `tabindex="0"` + accessible label + keyboard stop in the `Tab` cycle with Close, and consume `ArrowDown`/`ArrowUp`/`PageDown`/`PageUp`/`Home`/`End` inside the help list so keyboard users can scroll all lower shortcuts without moving the outer deck.
- **`BK-05`**: In `conversation/views.tsx` & `conversation/controller.ts`, when user activation of `[data-ui="conversation-scroll-bottom"]` unmounts the focused button, transfer focus with `preventScroll: true` to `#chatTextarea` (without stealing focus on automatic post-submission scrolling).
- **`BK-06`**: In `SideChatPanel.tsx` & `SideChatPanel.session.tsx`, keep the config error feedback mounted while retrying (`aria-busy`/`aria-disabled`), track retry focus ownership, and move focus to the side-chat draft textarea on recovery or keep it on the retry button on repeated failure.
- **`BL-01`**: In `terminal/PaneToolbar.tsx` & `terminal/pane-state.ts`, replace destructive `bindings.terminal?.clear()` (which slices off wrapped rows above the physical cursor row while leaving them in the shell edit buffer) with a logical-line-safe clear (`clearTerminalPreservingActivePrompt`) that preserves the entire wrapped logical command row (walking back `line.isWrapped` in xterm's active buffer!) or clears scrollback + cleanly rewrites the preserved active wrapped input lines above the cursor so no pending command prefix is ever hidden!
- **`BL-02`**: In `settings/expert-squad/actions.ts` & `catalog.ts`, separate mutation failure from post-mutation catalog refresh failure and automatically reconcile/clear stale `actionError` whenever a subsequent catalog refresh succeeds and confirms the requested project/session squad is active.
- **`BL-03`**: In `GitDrawers.tsx`, track `"save"` in `pendingStashFocus` when submitting the Save stash form and restore focus to `stashInputRef` once the stash list refresh settles (if user has not moved focus elsewhere).
- **`BL-04`**: In `ChangesPanel.tsx` & `changes-controller.ts`, when closing the Commit drawer via the Commit toggle on a clean working tree causes the toggle to unmount, transfer focus to `[data-ui="changes-vcs-refresh"]` (or fallback toolbar button).
- **`BL-05`**: In `changes-controller.ts`, when `scopeMode()` is `"git"` or `"branch"` and `panelActive()` is true, always publish explicit `{ ...owner, scope: mode, count }` (including `count: 0` on clean tree, error, or scope transition) instead of returning early or resetting to `undefined` (which previously leaked stale counts or fell back to `sessionCount()`).
- **`BL-06`**: In `utils/session-title.ts` & `settings/ArchivePanel.rows.tsx`, recognize untouched archived default conversations (`archived !== undefined && updated === archived && lastSettledAt === undefined && !fork`) and pass `experience` + `pendingDefaultTitle` from `ArchivePanel.rows.tsx` to `formatLocalizedSessionTitle`, localizing unrenamed `"Chat"`/`"Work"` defaults in `zh-CN` while preserving user-entered `"Chat"` titles!

---

## Complete 22-Defect Remediation Matrix (19 Clean / 3 Deferred Foreign-Dirty)

| ID | Sev | Status | Target Files | Root-Cause Action |
|---|---|---|---|---|
| **BK-01** | P1 | Clean | `tool/capability-runtime-catalog.ts`, `tool/surface-resolver.ts`, `tool/resolved-surface-state.ts`, `conversation/capability.ts`, `session/loop-turn.ts`, `session/loop-active-turn.ts` | Single catalog snapshot (`readonly SkillManager.Installed[]`) per occurrence + transactional pre-admission failure settlement (`settleTurnPreparationFailure` -> `Session.beginAssistantReply`) clearing `pendingDelivery=0` and committing terminal error assistant across all execution ownerships. |
| **BI-01** | P2 | Clean | `session/rewind.ts`, `snapshot/checkpoint.ts` | Persist durable per-file restored state & watermark in `user_rewind` receipts and splice prior applied restores into the ordered continuity timeline for preview and apply. |
| **BI-02** | P2 | Clean | `shell/output.ts`, `tool/bash.ts`, `tool/bash-pty.ts`, `tool/tool.ts`, `tool/truncation.ts`, `session/tool-output-authority.ts` | Lazy 32 MiB disk spill in `ShellOutputAccumulator` (`readFullResult`/`cleanupSpill`) so foreground & PTY shell output saves 100% lossless full output up to 32 MiB and explicitly reports `earlierDroppedBytes` in `toolOutputRecoveryHint` if exceeded. |
| **BI-03** | P3 | Deferred | `server/routes/session/lifecycle.ts`, `server/error-handler.ts`, `packages/sdk/openapi.json` | Deferred (foreign-dirty collision on `lifecycle.ts` & `error-handler.ts`). |
| **BI-04** | P3 | Clean | `tool/text-file.ts`, `tool/read.ts` | Charge wrappers, line numbers, separators, and continuation notices into the single 50 KB (`51,200`-byte) rendered output budget for single and batch `read`. |
| **BJ-01** | P2 | Clean | `rsi/invariant-verifier.ts` | Compare before vs after normalized block multiplicities/locations so pre-existing shared factory blocks survive unrelated prompt edits while newly introduced duplicates still reject. |
| **BJ-02** | P3 | Clean | `server/routes/squad-route-operations.ts` | Check `query.sessionID !== undefined` so empty `?sessionID=` returns HTTP 400 canonical validation error instead of silently falling back to project scope. |
| **BJ-03** | P3 | Clean | `rsi/contracts/mutations.ts`, `rsi/types.ts`, `rsi/effective-genome.ts`, `server/routes/rsi.ts` | Enforce one shared canonical forward-slash asset key validator on both RSI asset reads (`GET /asset`) and edits (`POST /assets/edit`). |
| **BJ-04** | P3 | Clean | `expert-squad/catalog.ts` | Validate `id` and `namespace` with shared `ExpertSquadIDSchema` / `ExpertSquadNamespaceSchema` in `superRefine` for `/inspect` and `/settings/detail` (HTTP 400, zero OpenAPI drift). |
| **BJ-05** | P3 | Clean | `cli/cmd/import.ts` | Map snapshot schema failures and HTTP transcript JSON to actionable named `ImportFileInvalidSnapshotError` instead of generic `"Unexpected error"`. |
| **BK-02** | P2 | Clean | `overlay/components/AttachmentPreview.tsx`, `overlay/services/file-workbench/documents.ts` | Carry composer `displayLabel` as `FileEditorTarget.displayName` into Right Dock so duplicate attachment numbering matches chip order regardless of opening order. |
| **BK-03** | P2 | Deferred | `overlay/utils/top-layer.ts`, `overlay/components/interactive-artifact/inline-vega-view.ts` | Deferred (foreign-dirty collision on `top-layer.ts` & `inline-vega-view.ts`). |
| **BK-04** | P2 | Clean | `overlay/components/interactive-artifact/PresentationArtifact.tsx` | Focus and keyboard-scroll real `.r-overlay-content` in shortcut help overlay, keeping header visible and cycling `Tab` cleanly with Close. |
| **BK-05** | P3 | Clean | `overlay/components/conversation/model.ts`, `controller.ts`, `views.tsx` | Hand off focus with `preventScroll` from unmounting `conversation-scroll-bottom` button to `#chatTextarea` without stealing focus on automatic submission scrolling. |
| **BK-06** | P3 | Clean | `overlay/components/SideChatPanel.tsx`, `SideChatPanel.session.tsx` | Retain retry region with `aria-busy`/`aria-disabled` during config reload and restore focus to side-chat textarea on recovery or retry button on failure. |
| **BL-01** | P2 | Clean | `overlay/components/terminal/PaneToolbar.tsx` | Preserve all wrapped rows of the active logical command line (handling Windows ConPTY full-width wrapping and prompt-start boundaries) when clearing terminal display so pending input prefixes are never hidden. |
| **BL-02** | P2 | Clean | `overlay/components/settings/expert-squad/actions.ts` | Decouple mutation error from catalog refresh error and reconcile stale activation failures when refreshed catalog proves the requested selection is active. |
| **BL-03** | P3 | Clean | `overlay/components/GitDrawers.tsx` | Track `"save"` stash submission in `pendingStashFocus` and immediately restore focus to `stashInputRef` once `!props.busy` (without waiting on Windows Git list/diff reload). |
| **BL-04** | P3 | Clean | `overlay/components/ChangesPanel.tsx` | When dismissing the Commit drawer unmounts the focused Commit toggle on a clean tree, transfer focus to Refresh (`[data-ui="changes-vcs-refresh"]`). |
| **BL-05** | P3 | Clean | `overlay/components/changes-controller.ts` | Explicitly publish `{ ...owner, scope: mode, count }` (including `0` on clean tree/error/mismatch) for Git/Branch scopes so Review tab badge never retains stale `1`. |
| **BL-06** | P3 | Clean | `overlay/utils/session-title.ts`, `overlay/components/settings/ArchivePanel.rows.tsx` | Localize untouched archived default `"Chat"`/`"Work"` titles using `experience` and archived timestamp provenance (`Math.abs(updated - archived) <= 5000`) while preserving user-authored `"Chat"` titles. |
| **BL-07** | P3 | Deferred | `overlay/i18n/zh-CN.json` | Deferred (foreign-dirty collision on `i18n/zh-CN.json`). |

---

## Verification Ledger

### Phase A — Backend, Protocol & CLI Verification
- **New Strictly Positive Contract Suite (`packages/opencorvus/test/harness-round15-bi-bj-bk-remediation.test.ts`)**: `7 pass, 0 fail, 52 expect() calls` covering `BK-01`, `BI-01`, `BI-02`, `BI-04`, `BJ-01`, `BJ-02`, `BJ-03`, `BJ-04`, `BJ-05`.
- **Targeted Existing Subsystem Regressions (all touched subsystems 100% pass = `61/61`)**:
  - `packages/opencorvus/test/harness-round15-bi-bj-bk-remediation.test.ts`: `7/7 pass`
  - `packages/opencorvus/test/rsi/invariant-verifier.test.ts`: `10/10 pass`
  - `packages/opencorvus/test/rsi/effective-genome.test.ts`: `3/3 pass`
  - `packages/opencorvus/test/rsi/gateway-rsi-genome.test.ts`: `6/6 pass`
  - `packages/opencorvus/test/tool/read-bounds.test.ts`: `2/2 pass`
  - `packages/opencorvus/test/round32-sandbox-rewind-hardening.test.ts`: `11/11 pass`
  - `packages/opencorvus/test/server/conversation-capability-route.test.ts`: `6/6 pass`
  - `packages/opencorvus/test/session/session-loop-tool-deadline.test.ts`: `7/7 pass`
  - `packages/opencorvus/test/cli/import.test.ts`: `9/9 pass`
  - *(Note: 6 failures observed in the wider batch inside `task-rewind-fact.test.ts`, `expert-squad-selection-eligibility.test.ts`, and `session-loop-execution-occurrence.test.ts` were verified to originate solely from concurrent shared-workspace changes in `server/error-handler.ts`, `session/prompt/{owner,state}.ts`, and `engine/*`, zero overlap with any Round 15 file.)*
- **Typecheck & Topology Gates**:
  - `bun run --cwd packages/opencorvus typecheck`: **PASS (exit 0)**
  - `bun run check:module-topology`: **PASS** (`2106 modules, 12296 static edges, static cycles 0; server cycles including literal imports 0; 11 clean imports passed`)
  - `bun run check:control-lease-owners`: **PASS** (`21 owners, 23 acquire sites, all declared`)
  - `bun run check:package-topology`: **PASS** (`10 workspace packages, no dependency or generation cycle, bun.lock inputs aligned`)

### Phase B — Overlay Build & Visible Headed Chromium Visual Verification
- **Overlay Static & Bundle Gates**:
  - `bun run --cwd packages/overlay typecheck`: **PASS (exit 0)**
  - `bun run --cwd packages/overlay build` (Vite production bundle + `check:renderer-surface`): **PASS (exit 0)** (`renderer public surface check passed (1 assignment, 1 declared global)`)
  - `bun run --cwd packages/overlay check:i18n`: **PASS (exit 0)** (`check:i18n ok (2 locales, 6011 top-level keys)`)
- **Visible Headed Chromium (`headless: false`, Node.js + `playwright-core@1.65.2`, Chromium `1255`, isolated port `18195`, mock `18200`, `PAGE_ERRORS: []`) — 10/10 Visually Inspected via `read_file`**:
  - `BK-02` (`bk02-duplicate-attachment-tabs.png`): Opening composer chip 2 (`West 48`) first then chip 1 (`East 73`) second yields tabs `2 · report.txt` (inactive) and `1 · report.txt` (active, displaying `East 73`).
  - `BK-04` (`bk04-presentation-help-scroll.png`): At `1280×720`, shortcut help `.r-overlay-content` receives `tabindex="0"` focus ring and scrolls (`scrollTop: 0 -> 173.33` of `669/496`) via `PageDown`/`ArrowDown` while slide counter stays `1 / 4`.
  - `BK-05` (`bk05-scroll-bottom-focus.png`): Keyboard activation (`Enter`) of `[data-ui="conversation-scroll-bottom"]` unmounts the button and cleanly transfers focus to `#chatTextarea` (`isBody: false`).
  - `BK-06` (`bk06-sidechat-retry-focus.png`): Retrying failed side-chat config keeps `[data-ui="side-chat-config-retry"]` mounted with `aria-busy="true"`/`aria-disabled="true"` and hands focus to side-chat `TEXTAREA` upon recovery with `"Keep my side draft"` preserved.
  - `BL-01` (`bl01-terminal-clear-wrapped.png`): Clearing wrapped Windows PowerShell input (`echo Harbor-BL-read-the-whole-line-before-pressing-enter`) preserves all 3 wrapped prompt/command rows cleanly at top with cursor at end of line.
  - `BL-02` (`bl02-squad-retry-reconciled.png`): After `Set Project Default` commits `research-studio` and post-mutation catalog refresh fails with 500, clicking `Retry` displays `Project default`, `Project selection: research-studio`, `Effective selection: research-studio`, and zero error banners.
  - `BL-03` (`bl03-stash-save-focus.png`): Submitting `"R15 saved stash"` via keyboard `Enter` on `Save stash` immediately restores the blue focus ring to `[data-ui="git-stash-message"]` (`Optional stash message`, `isBody: false`) even while diff refresh is still running.
  - `BL-04` & `BL-05` (`bl04-bl05-commit-close-clean-badge.png`): Dismissing the Commit drawer via focused `Commit` toggle on a clean tree transfers focus to `[data-ui="changes-vcs-refresh"]` (`Refresh`, `isBody: false`), while the Review tab displays clean `"Review"` (no stale `1`) alongside `"Working tree is clean."`.
  - `BL-06` (`bl06-archive-zh-default-title.png`): In `zh-CN` `归档`, the untouched archived default conversation displays localized `编程` (zero raw English `Chat`), while the custom-renamed archived conversation preserves `Custom Archive Note`.
- **Teardown Verified**: `0 LISTENING` across `18191`–`18200`; `%TEMP%\oc-r15-slice-*`, `%TEMP%\oc-r15-verify`, and `%TEMP%\oc-r15-diag` all absent.
