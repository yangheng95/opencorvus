# OpenCorvus Harness Round 22 (Main Working Directory · Slices `EO`–`ER` · Ports `18291–18300`) Astra Real-Machine Audit & Root-Cause Optimization Plan

> Generated: 2026-12-29 · Baseline HEAD at Audit Start: `ad9c26846` · Implementation HEAD: `4263d08f9`
> Main Working Directory: `d:\myhexin-local\opencorvus` · Audit Model: `gpt-6.3-astra` (`model_reasoning_effort="xhigh"`, strictly read-only)

---

## 1. Recall

### 1.1 User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 Hard Constraints & Acceptance Criteria
- Operate solely inside the single main working directory `d:\myhexin-local\opencorvus`; zero extra branches, worktrees, or clones; strictly preserve every unrelated concurrent working-tree edit (`AGENTS.md` Rule VI).
- All 4 parallel Astra real-machine slices (`EO` `18291/18296`, `EP` `18292/18297`, `EQ` `18293/18298`, `ER` `18294/18299`) ran read-only with strictly streaming SSE (`text/event-stream`) mock LLM endpoints and visible headed Chromium (`headless: false`, Node.js + `playwright-core`) for UI slices (`EQ`, `ER`).
- All 4 Astra audits exited cleanly with verified teardown: `LISTENING_18291_18300=0`, `SLICE_TEMPS=0`, zero repository files touched by Astra.
- All pre-fix defect screenshots for UI findings (`EQ`: 7 defect shots; `ER`: 7 defect shots) were manually inspected via `read_file` before writing this spec.
- Backend/CLI fixes must have focused **positive** behavioral contract tests (zero negative-assertion tests).
- Overlay UI fixes must NEVER add/modify/run UI automated tests; every UI fix must be verified live in visible headed Chromium (`headless: false`, Node.js, ports `18295`/`18300`) with manual `read_file` inspection of every post-fix screenshot.
- Complete exact-path commits (strictly excluding concurrent foreign edits), fetch & merge `origin/main` (never rebase), and push through `.husky/pre-push` (never `--no-verify`).

### 1.3 Astra Real-Machine Audit Telemetry Summary
| Slice | Ports | Scope | Real-Machine Volume | Findings | Teardown |
| --- | --- | --- | --- | --- | --- |
| `EO` | `18291`/`18296` | Backend runtime: rollout import, snapshots, rewind, diff, task turn-artifacts, queue/steer/abort cold restarts | 345 HTTP attempts, 146 streaming LLM calls, 4 projects, 27 sessions, 2 cold restarts, 10 export/import CLI runs | **4** (`3 P2`, `1 P3`) | `0 LISTENING`, temp deleted |
| `EP` | `18292`/`18297` | Protocols & surfaces: PTY/system-terminal, LSP, file/find, sandbox/browser/computer, auth/usage/quicknote, CLI | 53 CLI runs, 216 HTTP + 4 WS upgrades, 13 streaming LLM calls, 4 PTYs + 3 detached shells | **4** (`1 P2`, `3 P3`) | `0 LISTENING`, temp deleted |
| `EQ` | `18293`/`18298` | Visible Chromium UI: Mission Board, Work Ledger, Side Chat, Diff/Git Review, Terminal, File Editor, Browser Preview | 90 PNGs across all 12 theme/locale/zoom combos (`1440×900` 100%, `1280×720` 125%/150%, narrow splits), 193 streaming LLM calls | **7** (`1 P1`, `2 P2`, `4 P3`) | `0 LISTENING`, temp deleted |
| `ER` | `18294`/`18299` | Visible Chromium UI: Command Palette, Quick Open, Global Search, Mailbox, Scheduled Automations, Evolution/RSI, Usage, Archive, Restart/Error recovery | 250 PNGs across all 12 display combos, 127 streaming LLM calls, 7 HTTP error injections, 1 forced server restart | **9** (`5 P2`, `4 P3`) | `0 LISTENING`, temp deleted |
| **Total** | `18291–18299` | Full-stack Harness + Overlay | 479 streaming LLM calls, 340 real UI screenshots | **24** (`1 P1`, `11 P2`, `12 P3`) | Verified clean |

---

## 2. Mandatory Horizontal Audits (`AGENTS.md` Rule I)

1. **Deletion & Missing-Resource Stream Retirement (`EQ-01`, P1)**:
   - Audited all 3 deletion entry points (`deleteTask` in `services/task.ts`, `deleteConversationSession` in `services/conversation-session.actions.ts`, and `deleteMission` in `services/mission.ts` / `ArchivePanel.tsx` / `app/ledger-missions.ts`) and SSE reconnect handling (`services/sse.ts` + `services/host-transport.ts` + `app/selection-state.tsx`).
   - Root cause is a dual blind spot:
     (a) `captureArchiveSelection()` for `kind: "mission"` only checked if the Mission session itself was selected, ignoring a selected descendant child Task (`source.kind === "task"` whose `missionID` matches the deleted Mission); and `ArchivePanel.tsx`'s Mission deletion branch did not capture or retire the selected Mission/child before refreshing the ledger.
     (b) `services/sse.ts` retired streams on 404 `NotFoundError` ONLY for `source.kind === "session"`, so a deleted Task's stream (`onError` 404 or `performSseReconnect`'s `mergeLatestConversationTail` 404) looped every `3000ms` indefinitely (61× 404s in 182s).
   - Single-source fix: extend `captureArchiveSelection()` for `kind: "mission"` to cover both the Mission session and its selected child Tasks, call it consistently in both `ArchivePanel.tsx` and `ledger-missions.ts`, and treat authoritative 404 `NotFoundError` on Task streams & tail recovery in `services/sse.ts` as terminal (stop SSE, cancel retry, refresh ledger, retire stale missing Task selection).
2. **History, Saved Diff, Rewind Preview & Task Turn-Artifact Projections (`EO-01`, `EO-02`, `EO-03`, `EO-04`)**:
   - `EO-01`: `session/summary.ts` and `session/rewind.ts` diverged on local mutation ownership and failed to exclude pre-`a1eb24901` legacy rollout-imported assistant messages whose `path.root` belongs to another worktree or whose `session_event` `assistant_turn` predates target session creation, causing HTTP `500 SnapshotIntegrityError`. Unified behind one shared local-mutation-owner predicate (`isLocalAssistantMutationOwner`) consumed by both `session/summary.ts` and `session/rewind.ts`.
   - `EO-02`: `session/message-part-operations.ts` (`removeMessage`, plus `removePart` callers) removed persisted message/part rows without refreshing the saved session diff file or SQLite summary counters, while `session/summary.ts:summarize()` skipped publishing empty diffs (`[]`). Unify via `SessionSummary.summarize({ sessionID, persistEmpty: true })` triggered after message/part removal so empty diffs write `{ version: 2, changes: [] }`, reset `{ additions: 0, deletions: 0, files: 0 }`, and publish `Session.Event.Diff`.
   - `EO-03`: `server/routes/task-conversation.ts` applied `taskRewindCursor(taskID)` from `engine/rewind.ts` before projecting embedded turn summaries, whereas `conversation/turn-artifacts.ts` (`projectTaskTurnArtifacts` without `view`, and `readTurnArtifactDetails(..., "task", ...)`) ignored `taskRewindCursor(taskID)`. Filter both settlements and message owners by `taskRewindCursor(taskID)` in `conversation/turn-artifacts.ts` so all 4 endpoints agree at every rewind boundary.
   - `EO-04`: `session/rewind.ts` preview only checked `atRewindTarget()`, ignoring continuity & expected post-edit image checks performed at apply time by `snapshot/checkpoint.ts` & `snapshot/revert.ts`. Extract a non-mutating inspection path sharing the exact chain-continuity and `matchesBefore`/`matchesAfter` logic so fresh preview accurately reports `completeness: "partial"`, `skippedFiles`, and excludes guaranteed-skipped conflict paths from executable `affectedFileOperations`.
3. **File Search, Detached Terminal & CLI Input Contracts (`EP-02`, `EP-03`, `EP-04`)**:
   - `EP-02`: Extract `validateEmptyScopePattern(input)` in `file/ripgrep.ts` and invoke it in both empty-scope return paths of `searchHost` (including when `glob` excludes an explicit `path`).
   - `EP-03`: Enforce `.strict()` on `SystemTerminal.OpenInput` in `system-terminal/index.ts` (matching `PTY.CreateInput`) and sync `/terminal/open`'s `"additionalProperties": false` in `packages/sdk/openapi.json`.
   - `EP-04`: Require an explicit value on `stats --project` (`requiresArg: true` + flag-eating guard) in `cli/cmd/stats.ts` while preserving explicit `--project=` for current-project selection.
4. **Shared Modal Dialog Rapid Reopen Focus Ownership (`ER-01`)**:
   - `Dialog.tsx` relied solely on Kobalte's `onOpenAutoFocus`, which does not re-fire when a controlled modal reopens (`Escape` -> immediate `Ctrl+K` / `Ctrl+P`) before the prior exit transition unmounts. Give `Dialog` an explicit open-instance focus recovery effect (`initialFocusTarget`) that reclaims focus from `document.body` on each open epoch without overriding intentional focus inside the dialog, and guard `QuickOpenDialog`'s `onCloseAutoFocus` with `if (disclosure.open()) return`.

---

## 3. Complete 24-Finding Triage Matrix

| ID | Sev | Status | Target Files | Root-Cause Action |
| --- | --- | --- | --- | --- |
| `EO-01` | P2 | `[CLEAN]` (summary/diff); `[CONCURRENT-DIRTY]` (`rewind.ts`) | `packages/opencorvus/src/session/summary.ts` (implemented); `packages/opencorvus/src/session/rewind.ts` (deferred — modified concurrently before edit) | Exclude cross-worktree (`path.root !== worktree`), `rolloutImportedMessageIDs`, and predating imported `assistant_turn` events in `session/summary.ts` so `GET /session/:id/diff` never crashes with 500 `SnapshotIntegrityError` (and decouple `summary.ts` from `./index` to maintain 0 static cycles); `rewind.ts` sibling deferred due to concurrent dirty workspace edit |
| `EO-02` | P2 | `[CLEAN]` | `packages/opencorvus/src/session/message-part-operations.ts`, `packages/opencorvus/src/session/summary.ts` | Recompute & publish session diff (including empty `[]` with `0/0/0` summary counters via `persistEmpty: true`) after assistant message or snapshot-part deletion |
| `EO-03` | P2 | `[CLEAN]` | `packages/opencorvus/src/conversation/turn-artifacts.ts` | Apply active `taskRewindCursor(taskID)` to `projectTaskTurnArtifacts` and `readTurnArtifactDetails(..., "task", ...)` |
| `EO-04` | P3 | `[CONCURRENT-DIRTY]` | `packages/opencorvus/src/snapshot/checkpoint.ts`, `packages/opencorvus/src/session/rewind.ts` | Deferred — both files modified by concurrent workspace work immediately before Phase A edit |
| `EP-01` | P2 | `[CONCURRENT-DIRTY]` | `packages/opencorvus/src/file/indexing.ts`, `packages/opencorvus/src/file/paths.ts` | Deferred — both files modified by concurrent workspace work |
| `EP-02` | P3 | `[CLEAN]` | `packages/opencorvus/src/file/ripgrep.ts` | Validate regex pattern via shared `validateEmptyScopePattern(input)` before returning `[]` when `glob` excludes an explicit file `path` |
| `EP-03` | P3 | `[CLEAN]` | `packages/opencorvus/src/system-terminal/index.ts`, `packages/sdk/openapi.json` | Add `.strict()` to `SystemTerminal.OpenInput` and sync `"additionalProperties": false` in `openapi.json` |
| `EP-04` | P3 | `[CONCURRENT-DIRTY]` | `packages/opencorvus/src/cli/cmd/stats.ts` | Deferred — file modified by concurrent workspace work immediately before Phase A edit |
| `EQ-01` | P1 | `[CLEAN]` | `packages/overlay/src/services/conversation-session.actions.ts`, `packages/overlay/src/components/settings/ArchivePanel.tsx`, `packages/overlay/src/app/ledger-missions.ts`, `packages/overlay/src/services/sse.ts`, `packages/overlay/src/app/selection-state.tsx` | Retire selected Mission or selected child Task on Mission deletion; treat authoritative 404 `NotFoundError` on Task stream or tail reconnect as terminal |
| `EQ-02` | P2 | `[CLEAN]` | `packages/overlay/src/components/ChatComposer.submission.ts` | Classify deterministic pre-acceptance 409 rejections (`TaskExecutionIneligibleError`, `MissionSessionAuthorityError`, `RootSessionExecutionAuthorityError`, `SessionArchivedError`, etc.) as `preparation_failed` instead of `receipt_unconfirmed` |
| `EQ-03` | P2 | `[CLEAN]` | `packages/overlay/src/components/SideChatPanel.tsx`, `packages/overlay/src/styles/surfaces/side-chat.css` | Overlay jump-to-latest inside transcript container without stealing a 32px row; preserve readable history viewport & unclipped quotation chip at `1280×720` @ `150%` split |
| `EQ-04` | P3 | `[CLEAN]` | `packages/overlay/src/styles/surfaces/inspector.06-terminal.css` | Give idle `.terminal-panel__divider` an accessible `>= 3:1` grip/track against both adjacent panes in Light & Dark |
| `EQ-05` | P3 | `[CLEAN]` | `packages/overlay/src/components/ui/code-editor-theme.ts` | Raise CodeMirror `.cm-textfield` resting border and `.cm-panel.cm-search input[type=checkbox]` unchecked border to `>= 3:1` in Light & Dark |
| `EQ-06` | P3 | `[CLEAN]` | `packages/overlay/src/styles/surfaces/diff.css` | Style `.diff-inline-comment__input::placeholder` with `var(--text-muted)` and `opacity: 1` (`>= 4.5:1` in Dark & Light) |
| `EQ-07` | P3 | `[CLEAN]` | `packages/overlay/src/styles/primitives/select-control.css` | Style `.oc-combobox-input::placeholder` with `var(--text-muted)` and `opacity: 1` (`>= 4.5:1` in Dark & Light) |
| `ER-01` | P2 | `[CLEAN]` | `packages/overlay/src/components/ui/Dialog.tsx`, `packages/overlay/src/components/CommandPalette.tsx`, `packages/overlay/src/components/QuickOpenDialog.tsx` | Add open-instance focus recovery via `initialFocusTarget` in `Dialog.tsx` and guard `QuickOpenDialog`'s `onCloseAutoFocus` with `if (disclosure.open()) return` |
| `ER-02` | P2 | `[CONCURRENT-DIRTY]` | `packages/overlay/src/styles/surfaces/mailbox.css` | Deferred — file modified by concurrent workspace work |
| `ER-03` | P2 | `[CLEAN]` | `packages/overlay/src/styles/surfaces/workspace.08-split-controls.css`, `packages/overlay/src/styles/surfaces/workspace.07-quick-open.css` | Share explicit `>= 3:1` active inset border / leading mark across Quick Open symbol & file results so keyboard selection unmistakably outranks hover |
| `ER-04` | P2 | `[CLEAN]` | `packages/overlay/src/styles/surfaces/cmdk.css` | Add explicit `>= 3:1` active inset border / leading mark on `.cmdk-item[data-highlighted]` / `[data-selected]` (including `[data-group-start]::before`) in Light & Dark |
| `ER-05` | P2 | `[CONCURRENT-DIRTY]` | `packages/overlay/src/styles/surfaces/automations.02-runs-temporal.css` | Deferred — file modified by concurrent workspace work |
| `ER-06` | P3 | `[FIXED-ON-HEAD]` | `packages/overlay/src/components/QuickOpenDialog.tsx` | Already fixed on `HEAD` (`4263d08f9`: filters `Alt+Enter` in symbol/line modes); re-verify in rebuilt Chromium bundle |
| `ER-07` | P3 | `[FIXED-ON-HEAD]` | `packages/overlay/src/components/QuickOpenDialog.tsx` | Already fixed on `HEAD` (`4263d08f9`: uses `localizedSymbolKindLabel`); re-verify in rebuilt Chromium bundle |
| `ER-08` | P3 | `[CONCURRENT-DIRTY]` | `packages/overlay/src/styles/surfaces/usage.04-activity.css` | Deferred — file modified by concurrent workspace work |
| `ER-09` | P3 | `[CLEAN]` | `packages/overlay/src/components/settings/UsagePanel.tsx`, `packages/overlay/src/styles/surfaces/usage.01-overview.css` | Render textual cost states (`Unpriced tokens`) with wrapping status class `.usage-metric__value--status` so full text shows cleanly at 100% and 125% |

---

## 4. Verification Plan

### 4.1 Phase A — Positive Behavioral Contract Tests & Repo Gates
- Create `packages/opencorvus/test/harness-round22-eo-ep-remediation.test.ts` testing positive behavioral contracts for all 5 implemented `[CLEAN]` Phase A fixes (`EO-01`, `EO-02`, `EO-03`, `EP-02`, `EP-03`).
- Run targeted test suites, package typechecks, `check:css-tokens`, `check:i18n`, `check:sdk-imports`, `check:module-topology`, `check:package-topology`, `check:architecture-index`, and `packages/overlay` production Vite build.

### 4.2 Phase B — Live Visible Headed Chromium Verification (`headless: false`, Node.js, Ports `18295` / `18300`)
- Verify all 11 `[CLEAN]` UI fixes + 2 `[FIXED-ON-HEAD]` Quick Open fixes live against real `opencorvus serve` in visible Chromium with zero `pageErrors` and manual `read_file` inspection of every post-fix screenshot:
  - `EQ-01` (P1): Permanently delete parent Mission from Settings → Archive while child Task is selected -> child retires cleanly, zero 404 retry loop on `/task/*/conversation` or `/task/*/events`.
  - `EQ-02` (P2): Submit to ineligible Task receiving `409 TaskExecutionIneligibleError` -> classified as definite failure (`chat.send_failed_title`, error tone), NOT `receipt_unconfirmed`.
  - `EQ-03` (P2): Side Chat split above Browser Preview at `1280×720` @ `150%` with quoted text + jump-to-latest -> readable transcript viewport + visible quoted passage + unclipped remove button.
  - `EQ-04` (P3): Split Terminal idle resize separator contrast `>= 3:1` against both panes in Light & Dark.
  - `EQ-05` (P3): CodeMirror Find input border & unchecked checkboxes `>= 3:1` in Light & Dark.
  - `EQ-06` (P3): Dark Git inline review comment placeholder `>= 4.5:1`.
  - `EQ-07` (P3): Dark Mission Board project filter combobox placeholder `>= 4.5:1`.
  - `ER-01` (P2): Rapid `Escape` -> immediate `Ctrl+K` and `Ctrl+P` -> focus lands in input and typing `BEACON` populates input (`value === "BEACON"`).
  - `ER-03` (P2): Quick Open `@` symbol keyboard selection has `>= 3:1` active edge/indicator unmistakably stronger than hover in Light & Dark (plus `ER-06` & `ER-07` verified in ZH).
  - `ER-04` (P2): Command Palette keyboard selection (both regular & group-start rows) has `>= 3:1` active edge/indicator in Light & Dark.
  - `ER-09` (P3): English Usage overview at `1440×900` 100% and `1280×720` 125% displays complete `"Unpriced tokens"` without truncation.
- Confirm clean teardown: `0 LISTENING` on `18295` and `18300`, `%TEMP%\oc-r22-verify` deleted (`false`).

---

## 5. Verification & Delivery Ledger

### 5.1 Delivery Summary
- **Implemented & Verified (`16/24` `[CLEAN]` findings + `2/24` `[FIXED-ON-HEAD]` re-verified = `18/24` confirmed green)**:
  - **Phase A (Backend / Protocol / OpenAPI — 5 `[CLEAN]` fixes across 6 modified files + 1 new positive contract test file)**: `EO-01` (summary/diff side), `EO-02`, `EO-03`, `EP-02`, `EP-03`.
  - **Phase B (Desktop Overlay UI — 11 `[CLEAN]` fixes across 20 clean files, zero `i18n/*.json` overlap)**: `EQ-01` (P1), `EQ-02`, `EQ-03`, `EQ-04`, `EQ-05`, `EQ-06`, `EQ-07`, `ER-01`, `ER-03`, `ER-04`, `ER-09` (+ `ER-06` & `ER-07` `[FIXED-ON-HEAD]` visually re-verified in ZH Light).
- **Explicitly Deferred (`6/24` `[CONCURRENT-DIRTY]` + `EO-01` `rewind.ts` sibling — zero foreign dirty files touched)**:
  - `EP-01` (`file/indexing.ts`, `file/paths.ts`), `EO-04` & `EO-01` rewind sibling (`session/rewind.ts`, `snapshot/checkpoint.ts`), `EP-04` (`cli/cmd/stats.ts`), `ER-02` (`styles/surfaces/mailbox.css`), `ER-05` (`styles/surfaces/automations.02-runs-temporal.css`), `ER-08` (`styles/surfaces/usage.04-activity.css`).

### 5.2 Phase A Positive Contract Tests & Static Gates
- `bun test packages/opencorvus/test/harness-round22-eo-ep-remediation.test.ts` → **5 pass, 0 fail, 20 expect() calls**:
  - `EO-01`: `SessionSummary.diff` skips legacy cross-worktree rollout-imported assistants without failing on foreign snapshot hashes (PASS).
  - `EO-02`: deleting a mutating assistant message recomputes and clears saved session diff (`[]`) and summary counters (`{ additions: 0, deletions: 0, files: 0 }`) (PASS).
  - `EO-03`: Task `/turn-artifacts` and `/turn-artifacts/detail` projections respect active `taskRewindCursor` and restore when cleared (PASS).
  - `EP-02`: `Ripgrep.searchHost` validates invalid regex even when `glob` excludes an explicit file `path` (PASS).
  - `EP-03`: `SystemTerminal.OpenInput` rejects unrecognized fields (`.strict()`) while accepting valid `cwd` and `profileID`, aligned with `"additionalProperties": false` in `packages/sdk/openapi.json` (PASS).
- `bun run --cwd packages/opencorvus typecheck` → **EXIT 0 (0 errors)**.
- `bun run --cwd packages/overlay typecheck` → **EXIT 0 (0 errors)**.
- `bun run --cwd packages/overlay build` → **EXIT 0** (`main-ReSb1Lum.js`, `renderer public surface check passed (1 assignment, 1 declared global)`).
- `bun run --cwd packages/overlay check:css-tokens` → **EXIT 0** (15,917 references across 2 documents; 296 acyclic global tokens; 138 application stylesheets and 997 TS/TSX files conform).
- `bun run --cwd packages/overlay check:i18n` → **EXIT 0** (2 locales, 6,107 top-level keys).
- `bun run check:sdk-imports` → **EXIT 0** (`OpenCorvusClient`).
- `bun run check:package-topology` → **EXIT 0** (10 workspace packages, 0 cycles, `bun.lock` aligned).
- `bun run check:module-topology` → **EXIT 0** (2,168 modules, 13,085 static edges, **0 static cycles**, **0 dynamic cycles**, 11 clean imports passed; `session/summary.ts` decoupled from `./index`).

### 5.3 Phase B Live Visible Headed Chromium Verification (`headless: false`, Node.js, Ports `18295` / `18300`)
- Zero `pageErrors` (`pageErrors: []`); clean teardown verified (`LISTENING_18295_18300=0`, `TEMP_EXISTS=False`).
- Every post-fix screenshot (`17/17` PNGs under `<ArtifactDir>/scratch/round22/verify-shots/`) manually inspected at high resolution via `read_file`:
  - `EQ-01` (P1) — `r22-v01-eq01-deleted-mission-clean.png`: `urlHadChildBefore: true` → `urlRetainsDeletedTask: false`, `postDelete404Count: 0` over 7.5s (`> 2×` 3,000ms reconnect interval); clean project canvas with zero stale child content or error alert.
  - `EQ-02` (P2) — `r22-v02-eq02-ineligible-409.png`: `409 TaskExecutionIneligibleError` rendered with `tone: "error"`, `"Send failed — Your message could not be sent. Review the details before trying again."`, draft `"Check current task eligibility R22"` preserved.
  - `EQ-03` (P2) — `r22-v15-eq03-sidechat-quote150.png` (refined & re-verified after first visual pass): exact `156px × 329px` split pane at `853×480` (`1280×720 @ 150%`): `historyHeight: 32px` (up from `4px`), `> Reference history · 2 messages` unobstructed, right-aligned floating jump button (`jumpVisible: true`, `jumpOverlapsScroll: true`), `chipHeight: 33px` with complete `"Selected text | Atlas map check complete ×"` (`blockquoteVisibleInsideChip: true`, `removeBtnVisibleInsideChip: true`), composer bottom border & send button unclipped.
  - `EQ-04` (P3) — `r22-v11-eq04-terminal-split-light.png` & `r22-v12-eq04-terminal-split-dark.png`: idle split terminal divider with centered grip pill measures **3.57:1 / 4.03:1** (Light) and **4.07:1 / 4.55:1** (Dark) against both adjacent panes.
  - `EQ-05` (P3) — `r22-v09-eq05-cm-find-light.png` & `r22-v10-eq05-cm-find-dark.png`: CodeMirror Find/Replace input borders **3.57:1 / 4.03:1** (Light), **4.07:1 / 4.30:1** (Dark); unchecked checkboxes **5.04:1 / 5.68:1** (Light), **5.25:1** (Dark).
  - `EQ-06` (P3) — `r22-v13-eq06-git-comment-dark.png`: Dark Git inline review comment placeholder `rgb(144, 144, 154)` measures **5.55:1** (`>= 4.5:1`).
  - `EQ-07` (P3) — `r22-v14-eq07-mission-filter-dark.png`: Dark Mission Board project filter combobox placeholder `rgb(144, 144, 154)` measures **5.19:1** (`>= 4.5:1`).
  - `ER-01` (P2) — `r22-v03-er01-palette-rapid.png` & `r22-v04-er01-quickopen-rapid.png`: rapid `Escape` → `Ctrl+K` / `Ctrl+P` immediately captures focus inside input (`paletteVal: "BEACON"`, `paletteActiveTag: "INPUT:inside"`; `quickVal: "signal"`, `quickActiveTag: "INPUT:inside"`).
  - `ER-03`, `ER-06`, `ER-07` — `r22-v07-er03-er06-er07-quickopen-zh-light.png` & `r22-v08-er03-quickopen-dark.png`: Quick Open `@` symbol keyboard selection shows high-contrast inset border + 3px accent rail unmistakably dominating hover in Dark & Light; Chinese symbol kinds localized (`["函数", "常量"]`); footer omits `Alt+Enter` (`footerHasAltEnter: false`).
  - `ER-04` (P2) — `r22-v05-er04-cmdk-light.png` & `r22-v06-er04-cmdk-dark.png`: Command Palette keyboard-highlighted rows render crisp inset border + 3px accent rail in Light & Dark (`lightHasShadow: true`, `darkHasShadow: true`).
  - `ER-09` (P3) — `r22-v16-er09-usage-100.png` & `r22-v17-er09-usage-125.png`: English Usage overview displays complete `"Unpriced tokens"` without truncation at 100% (`118/118`, `truncated: false`) and 125% (`147/147`, `truncated: false`).

### 5.4 Delivery Commits
- Phase A (`EO-01` summary/diff, `EO-02`, `EO-03`, `EP-02`, `EP-03`, `packages/sdk/openapi.json`, `harness-round22-eo-ep-remediation.test.ts`): landed in `761c2d691` (exact clean hunks; foreign `extraParts` hunk in `message-part-operations.ts` excluded and preserved in working tree).
- Phase B (`EQ-01`–`EQ-07`, `ER-01`, `ER-03`, `ER-04`, `ER-09` across 20 overlay files): `9224065a1`.
- Dual spec indexes (`specs/README.md`, `specs/records/2026-12/README.md`): indexed in `911f04052`; full Round 22 record archived in this commit.
