# Round 13 Harness Real-Machine Audit & Optimization (Slices BA–BD, Ports 18171–18180)

- **Date**: 2026-12-27
- **Branch / Base Commit**: `main` @ `f7c61ee50` (started at `d098e8bef`)
- **Audit Mode**: 4 parallel isolated read-only Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) real-machine audits covering Backend/Runtime & CLI/MCP/RSI/Space/ACP (Slices BA, BB) and visible headed Chromium GUI (Slices BC, BD), followed by root-cause source remediation, strictly positive backend contract tests, and visible headed Chromium post-fix visual verification on isolated port `18175` (mock `18180`).
- **Scope**: 29 confirmed defects (`3 P1`, `16 P2`, `10 P3`) — **28/29** lie in 100% clean zero-collision files and are fixed at their architectural root causes; **1/29** (`BC-08`, extending `GET /vcs/review?kind=commit` with paged file identities & per-file patches) requires modifying currently foreign-dirty `packages/opencorvus/src/server/routes/vcs.ts` and is explicitly deferred (`[FOREIGN-DIRTY / DEFERRED]`) to preserve shared-workspace safety.

---

## Recall

### 1. User Original Request
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. Acceptance Criteria
1. All 4 isolated read-only Astra real-machine audits (**Slices BA–BD**, ports `18171`–`18174`, mocks `18176`–`18179`) complete cleanly with zero repo writes and full teardown (`0 LISTENING` on `18171`–`18180`, `0 %TEMP%\oc-r13-*`).
2. All 28 zero-collision confirmed defects (`BA-01..07`, `BB-01..08`, `BC-01..07`, `BD-01..06`) are fixed at their single-source-of-truth architectural root causes with zero fallbacks, zero compatibility shims, zero DB schema migrations, zero edits to foreign-dirty `i18n/{en-US,zh-CN}.json` or `server/routes/vcs.ts`, and zero collisions with any concurrent foreign dirty file in `git status --short`.
3. Every Phase A backend/CLI fix (`BA-01..07`, `BB-01..08`) is covered by strictly positive contract tests (`packages/opencorvus/test/harness-round13-ba-bb-remediation.test.ts`, zero negative-assertion tests) plus targeted existing regressions.
4. Typecheck, overlay build (`check:renderer-surface`), `check:i18n`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:architecture-index`, and `--treeish HEAD` gates (`api:routes-check`, `docs:check`, `module-topology`, `check:release-mutation-topology`) pass cleanly (including syncing `packages/sdk/openapi.json` strictly from `HEAD` if route schemas changed).
5. Every Phase B Overlay UI fix (`BC-01..07`, `BD-01..06`) is visually verified via Node.js visible headed Chromium (`headless: false`, `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`) against an isolated Round 13 verification server (`18175`, mock `18180`), with manual `read_file` inspection of every post-fix screenshot and zero UI automated tests added.
6. Scoped exact-path Git commits (with selective hunk staging on `specs/README.md` & `specs/records/2026-12/README.md`) preserve all foreign working-tree changes, followed by `git fetch origin main`, merge if needed, `origin/main..HEAD` audit, and `git push origin main` through `.husky/pre-push` (never `--no-verify`).

### 3. Hard Constraints (`AGENTS.md`)
- Persist `Recall` and remediation plan in `specs/` before modifying any source code; re-read `Recall` after context compaction.
- Single current implementation and single source of truth; no fallback paths, no compatibility shims, no shadow state, no synthetic/hidden messages, no host-side gates teaching LLM tool selection.
- Strictly positive contract tests only; zero negative tests.
- Zero UI automated tests; UI delivery uses real visible GUI interaction, screenshots, and manual visual inspection.
- Preserve all concurrent foreign working-tree edits in `git status --short`; never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.
- Do not touch foreign dirty files (including `server/routes/vcs.ts`, `i18n/{en-US,zh-CN}.json`, `browser-use/*`, `interactive-artifact/{persist,schema-base}.ts`, `work-artifact/*`, `storage/attachment-store.ts`, `MissionBoard.tsx`, `BrowserDockLive.tsx`, `FloatingStatusHud.tsx`).

### 4. Read Materials & Full-Repo Collision Audit
- **Astra Reports & Screenshots Read**:
  - `scratch/round13/slice-ba/report.md` (1,187 HTTP attempts, 30 SSE, 97 SQLite, 3 cold restarts -> 7 defects: `BA-01..07`)
  - `scratch/round13/slice-bb/report.md` (185 CLI, 446 HTTP, 52 MCP, 3 ACP, 51 SQLite -> 8 defects: `BB-01..08`)
  - `scratch/round13/slice-bc/report.md` + 4 key defect PNGs visually inspected (`fast-queued.png`, `sheet-after.png`, `cd-warning.png`, `stop-after.png` -> 8 defects: `BC-01..08`, 22 PNGs total)
  - `scratch/round13/slice-bd/report.md` + 4 key defect PNGs visually inspected (`BD-01a.png`, `BD-02b.png`, `BD-05b.png`, `BD-06b.png` -> 6 defects: `BD-01..06`, 16 PNGs total)
- **Clean File Verification (`git status --short`)**:
  - All 31 cited BA/BB backend/CLI files are 100% clean.
  - All 13 cited BC overlay files (`BC-01..07`) and all 12 cited BD overlay files (`BD-01..06`) are 100% clean.
  - Only `BC-08` requires extending `packages/opencorvus/src/server/routes/vcs.ts`, which is currently modified by a concurrent task; `BC-08` is explicitly deferred.

---

## Horizontal Audits of Shared Mechanisms

1. **Cross-Session Workspace Effect Attribution & Rewind Safety (`BA-01`)**:
   - Audited `session/processor-tool-batch.ts`, `session/processor-tool-state.ts`, `snapshot/index.ts`, `snapshot/checkpoint.ts`, and `session/rewind.ts`.
   - Shared root cause: `observeWorkspaceAccess` captures a pre-step workspace snapshot before tool authorization completes, and `publishSnapshotPatch` later diffs the entire worktree `.` regardless of whether any mutating tool actually executed or whether another concurrent session created/wrote the changed file. Rewind then trusts those unowned patch paths to delete files absent from the denied session's before-image.
   - Fix ties patch publication and rewind planning to actual mutating-tool execution and per-session file-checkpoint ownership: zero mutating tools executed -> zero snapshot patches emitted; when mutating tools execute, files owned solely by another session's concurrent checkpoint (without any write/checkpoint from the requesting session) are never attributed or destructively removed.
2. **Task + Owned-Session Tree Retirement Coherence (`BA-02`, `BA-06`)**:
   - Audited `task-api/retention.ts`, `task-api/retention-boundaries.ts`, `session/retention-predicate.ts`, `session/session-queries.ts`, `session/ownership-reader.ts`, `session/deletion-authority.ts`, and `engine/rewind.ts`.
   - Shared root cause: `deleteTask` only wrote a task deletion boundary without retiring its owned session tree, leaving root and child sessions visible in `GET /session?archived=false` and editable via `PATCH /session/:id`. Similarly, `engine/rewind.ts` encoded cursor clears as `task.rewound` with `cursorTime: 0` and counted them as rewinds.
   - Fix retires the Task's exact owned session tree atomically inside the deletion transaction, reconciles task-retired sessions in the canonical retention predicate/deletion authority, and counts only positive `cursorTime > 0` events in `rewindCount`.
3. **Interactive Queue Admission & Stop Contract Coherence (`BA-03`, `BA-07`, `BC-01`, `BC-05`)**:
   - Audited `server/routes/session/{execution,lifecycle,inbox}.ts`, `session/prompt/run.ts`, `session/inbox-runner.ts`, `ChatComposer.submission.ts`, and `ChatComposer.toolbar.tsx`.
   - Shared root causes: (a) synchronous `POST /session/:id/message` bypassed already-parked inbox items (`OB3` ahead of `OB1, OB2`); (b) scoped `POST /session/:id/abort` silently accepted and ignored `clearInbox: true`; (c) frontend `ChatComposer.submission.ts` left submitted text in `#chatTextarea` until after `POST /inbox` resolved, causing fast follow-ups (`cat` -> Enter -> `dog`) to enqueue `catdog`; (d) stopping a stream disabled `#chatSend` while focused, dropping focus to `BODY`.
   - Fix unifies synchronous admission behind waiting inbox work, rejects incompatible `clearInbox: true` + scoped abort with HTTP 400, clears the live composer draft immediately at dispatch (preserving retry recovery on failure without clobbering newer typing), and hands focus cleanly from Stop to `#chatTextarea` when stopping settles.
4. **TypeScript Language Service Graph & Problem Scoping (`BA-04`, `BA-05`)**:
   - Audited `lsp/typescript-service.ts` and `lsp/manager.ts`.
   - Shared root cause: `createWorkspace` suppressed project enumeration (`readDirectory: () => []`) so `diagnostics`/`definition`/`hover` missed sibling project files until `/lsp/problems` populated `files`; `workspaceProblems` mixed discovered files into requested `paths` and sliced diagnostics before counting `totalErrors`/`totalWarnings`.
   - Fix loads configured project script files when the TypeScript workspace opens, keeps requested `paths` filtering separate from compiler graph membership, and tallies full scope totals before applying response `limit`.
5. **Strict Boundary Parsing Across CLI, Hooks, Space, ACP, RSI & Usage (`BB-01..08`)**:
   - Enforces singleton raw string parsing on `question reply --answers` (`BB-01`), non-blank hook command validation (`BB-02`), non-blank Artifact Space project/directory selectors (`BB-03`), singleton decimal string parsing for `--timeout`/`--max-turns` avoiding `yargs-parser` `=1` increment coercion (`BB-04`), strict boolean flag validation on `mission list --archived` (`BB-05`), `-32602 Invalid params` for invalid ACP embedded base64 (`BB-06`), `.strict()` query validation on `GET /global/rsi/events` (`BB-07`), and named-IANA-only zone validation rejecting fixed numeric offsets in `UsageStats.Query` (`BB-08`).
6. **Workbench Stability, Bilingual Built-in Skill Projection & Focus Stewardship (`BC-02..07`, `BD-01..06`)**:
   - Preserves outer chat scroll position across Univer spreadsheet internal editor focus (`BC-02`), settles PowerShell prompt directory changes without false "still running" close warnings (`BC-03`), adds a reviewed `zh-CN` built-in skill description projection shared across Skill Library, search, and Code/Work capability panels without touching foreign-dirty `i18n/*.json` (`BD-01`), and restores deterministic keyboard focus across right-dock tab pin/unpin (`BC-04`), commit review close (`BC-06`), final stash pop/drop (`BC-07`), final matching provider deletion (`BD-02`), final matching skill removal (`BD-03`), channel public URL save/clear (`BD-04`), RSI empty log filter reset (`BD-05`), and Expert Squad default activation (`BD-06`).

---

## Complete 29-Defect Remediation Matrix (28 Clean Fixes + 1 Foreign-Dirty Deferred)

| ID | Sev | Status | Target Files | Root-Cause Fix |
|---|---|---|---|---|
| **BA-01** | P1 | Clean | `session/processor-tool-batch.ts`, `session/processor-tool-state.ts`, `session/rewind.ts`, `snapshot/checkpoint.ts` | Gate snapshot patch publication on executed mutating tools and filter out files exclusively written/checkpointed by concurrent other sessions; protect unowned/denied turns from destructive rewind deletion. |
| **BA-02** | P2 | Clean | `task-api/retention.ts`, `session/retention-predicate.ts`, `session/deletion-authority.ts` | Atomically retire the Task's exact owned session tree in `deleteTask`'s retention transaction and reconcile task-only retirements in canonical session retention/deletion predicates. |
| **BA-03** | P2 | Clean | `server/routes/session/execution.ts`, `session/inbox-runner.ts` | When a session already has pending/parked inbox items, admit new synchronous interactive `POST /session/:id/message` requests atomically behind queued work in FIFO order and await that caller's own reply. |
| **BA-04** | P2 | Clean | `lsp/typescript-service.ts` | Enumerate configured `tsconfig.json`/`jsconfig.json` script files on workspace creation instead of passing `readDirectory: () => []`, keeping editor buffers as overlays without mutating compiler roots on read. |
| **BA-05** | P2 | Clean | `lsp/typescript-service.ts` | Keep requested `paths` filter separate from the compiler project graph in `workspaceProblems`, and accumulate `totalErrors`/`totalWarnings` across all diagnostics in scope before slicing by `limit`. |
| **BA-06** | P3 | Clean | `engine/rewind.ts` | Count only positive-cursor (`cursorTime > 0`) `task.rewound` events when computing `rewindCount`, excluding `cursorTime: 0` clear markers. |
| **BA-07** | P3 | Clean | `server/routes/session/lifecycle.ts` | Reject `clearInbox: true` combined with `expectedInputMessageID` or `expectedControlID` at schema validation (HTTP 400) instead of silently ignoring `clearInbox`. |
| **BB-01** | P1 | Clean | `cli/cmd/question.ts` | Enforce singleton raw string via `coerceSingleString("--answers")` before `JSON.parse` so repeated `--answers` fragments fail locally instead of array-joining into an unintended operator decision. |
| **BB-02** | P2 | Clean | `hooks/matcher.ts` | Require non-whitespace hook `command` text (`value.trim().length > 0`) while preserving raw command text for execution so whitespace-only `fail_closed` hooks block with HTTP 403 `configuration`. |
| **BB-03** | P2 | Clean | `server/routes/space.ts`, `artifact-space/query.ts` | Share one non-blank scope schema across `/space/artifacts` list and detail routes so present-but-whitespace `projectID`/`directory` returns HTTP 400 instead of broadening to global scope. |
| **BB-04** | P2 | Clean | `cli/run-options.ts`, `cli/execution/run.ts` | Parse `--timeout` and `--max-turns` as singleton decimal strings (`type: "string"` + `coerceSinglePositiveInt`) so `yargs-parser` never applies its `=1` increment sentinel on repeated flags. |
| **BB-05** | P2 | Clean | `cli/cmd/mission.ts`, `cli/run-error.ts` | Enforce strict boolean token validation on `--archived` (rejecting `--archived=garbage`, `--archived=1`, and contradictory `--archived --no-archived`) matching HTTP `HttpQueryBoolean`. |
| **BB-06** | P3 | Clean | `acp/agent-prompt.ts` | Map `decodeMcpResourceBlob` base64 input validation failures on ACP embedded resources to `RequestError.invalidParams` (`-32602`) with sessionID/index/field metadata. |
| **BB-07** | P3 | Clean | `server/routes/rsi.ts` | Make `GET /global/rsi/events` query schema `.strict()` (matching `/logs`) so misspelled keys like `projectId` or `cursor` return HTTP 400 instead of replaying unfiltered page 1. |
| **BB-08** | P3 | Clean | `usage/index.ts` | Reject fixed numeric offset syntax (`+23:59`, `+0530`, etc.) in `UsageStats.Query.timeZone` while keeping named IANA zones, `UTC`, and `Etc/GMT±N`. |
| **BC-01** | P1 | Clean | `packages/overlay/src/components/ChatComposer.submission.ts` | Clear live `#chatTextarea` immediately at `onDispatch` (retaining submitted payload in pending state for failure retry only if no newer typing occurred) so rapid follow-ups (`cat`, Enter, `dog`) never duplicate the submitted prefix (`catdog`). |
| **BC-02** | P2 | Clean | `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js` | Preserve ancestor scroll offsets across Univer internal offscreen editor focus transfers so committing a cell address (`A2` + Enter) never scrolls the conversation to `scrollTop = 0`. |
| **BC-03** | P2 | Clean | `packages/overlay/src/utils/terminal-shell-integration.ts`, `packages/overlay/src/components/terminal/pane-state.ts` | Recognize changed-directory shell prompt return (e.g. `PS <dir>>`) as completion for submitted commands when OSC 133 is absent so idle PowerShell panes after `cd` do not falsely warn on close. |
| **BC-04** | P2 | Clean | `packages/overlay/src/components/right-dock/views.context.tsx`, `packages/overlay/src/components/right-dock/views.strip.tsx` | Retain tab identity through context-menu Pin/Unpin and restore focus to the live reordered tab button (or overflow trigger if moved out of the strip). |
| **BC-05** | P2 | Clean | `packages/overlay/src/components/ChatComposer.toolbar.tsx` | Capture Stop button focus ownership before stopping; when stopping completes and `#chatSend` becomes disabled, transfer focus cleanly to `#chatTextarea`. |
| **BC-06** | P2 | Clean | `packages/overlay/src/components/GitDrawers.tsx`, `packages/overlay/src/components/ChangesPanel.tsx` | Retain selected commit hash on `GitCommitReview` close and restore focus to its live `button.git-record` row in History (or the History toggle if removed). |
| **BC-07** | P2 | Clean | `packages/overlay/src/components/GitDrawers.tsx` | Capture stash row position on Pop/Drop confirmation and restore focus after refresh to the next surviving stash row action or `[data-ui="git-stash-message"]` when the stash list is empty. |
| **BC-08** | P3 | **Deferred (Foreign Dirty)** | `packages/opencorvus/src/server/routes/vcs.ts`, `project/vcs-status.ts`, `GitDrawers.tsx` | Requires extending `GET /vcs/review?kind=commit` in currently foreign-dirty `packages/opencorvus/src/server/routes/vcs.ts`; deferred to preserve shared-workspace safety. |
| **BD-01** | P3 | Clean | `packages/overlay/src/utils/builtin-skill-description.ts`, `InstalledSkills.tsx`, `skill-controller.ts`, `ConversationCapabilityPanel.tsx` | Add reviewed `zh-CN` descriptions for all 11 built-in skills (mirroring `expert-squad-description.ts`, without touching foreign-dirty `i18n/*.json`), shared across preview, detail, accessible name, and bilingual search; mark retained untranslated descriptions with `lang="en"`. |
| **BD-02** | P2 | Clean | `packages/overlay/src/components/settings/providers/controller.ts`, `providers/views.tsx` | Capture deleted provider row index & focus ownership; after catalog refresh removes the final matching provider, transfer focus to the nearest surviving provider action or the Providers search input. |
| **BD-03** | P3 | Clean | `packages/overlay/src/components/settings/skill-market/skill-controller.ts`, `InstalledSkills.tsx` | Capture filtered skill row index on remove confirm; after library reload removes the row, transfer focus to the next/previous skill disclosure button or the installed-skills search input. |
| **BD-04** | P3 | Clean | `packages/overlay/src/components/settings/ChannelsPanel.controller.tsx` | Track Save button focus ownership on channel public URL save/clear; when the accepted write clears the dirty flag and disables Save, transfer focus to `publicUrlInput` unless the user moved focus elsewhere. |
| **BD-05** | P3 | Clean | `packages/overlay/src/components/settings/rsi-genome/AuditLog.tsx` | Transfer focus to the persistent `"all"` filter chip when clicking `rsi-logs-filter-reset`, and give the transient reset action a distinct existing localized label (`t("common.reset")`). |
| **BD-06** | P2 | Clean | `packages/overlay/src/components/settings/expert-squad/actions.ts`, `CatalogView.tsx` | Extend scope-checked focus restoration to `activateProject` and `activateSession` so after the selected squad detail reloads and removes the activation button, focus lands on Back (or detail heading) keeping `Escape` working. |

---

## Verification Ledger

### 1. Phase A — Positive Backend & CLI Contract Tests (15/15 Fixes Verified)
- `bun test --cwd packages/opencorvus --timeout 30000 test/harness-round13-ba-bb-remediation.test.ts`: **8 pass, 0 fail, 65 expect() calls** (covers `BA-01` checkpoint-owned patch attribution & concurrent foreign write isolation on denied/approved turns, `BA-02` atomic Task + owned session tree retirement, `BA-03` synchronous `POST /session/:id/message` FIFO queueing behind parked inbox items, `BA-04`/`BA-05` TypeScript LSP configured sibling resolution & true scope `totalErrors` independent of `limit`, `BA-06` excluding 0-cursor clears from `rewindCount`, `BA-07` HTTP 400 on `clearInbox: true` + scoped abort, `BB-01`/`BB-04`/`BB-05` singleton CLI `--answers`, `--timeout`/`--max-turns`, and strict `--archived` boolean parsing, `BB-02` non-blank hook command validation, `BB-03` HTTP 400 on blank Artifact Space selectors, `BB-06` ACP embedded invalid base64 `-32602 Invalid params`, `BB-07` strict `GET /global/rsi/events` query validation, and `BB-08` rejecting fixed numeric offset strings in `UsageStats.Query.timeZone`).
- Targeted backend regressions (`test/harness-round12-astra-remediation.test.ts`, `test/cli/run-error.test.ts`, `test/wave82-ownership.test.ts`, `test/mission-status-snapshot.test.ts`): **28 pass, 0 fail, 141 expect() calls**.

### 2. Static, Build, i18n & Topology Gates
- `bun run --cwd packages/overlay typecheck`: **PASS** (0 errors).
- `bun run --cwd packages/overlay build` (`vite build` + `check:renderer-surface`): **PASS** (`renderer public surface check passed (1 assignment, 1 declared global)`).
- `bun run --cwd packages/overlay check:i18n`: **PASS** (`check:i18n ok (2 locales, 5987 top-level keys)`).
- `bun run --cwd packages/opencorvus typecheck`: **0 errors across all 19 Round 13 backend/CLI files** (only 3 unrelated concurrent foreign dirty files reported errors).
- `bun run check:module-topology`: **PASS** (`2090 modules, 12175 static edges, 0 static cycles, 0 server cycles, 11 clean imports passed`).
- `bun run check:control-lease-owners`: **PASS** (`21 owners, 23 acquire sites, all declared`).
- `bun run check:package-topology`: **PASS** (`10 workspace packages, 0 cycles`).
- `bun run check:architecture-index`: **PASS**.

### 3. Phase B — Visible Headed Chromium Visual Verification (13/13 Clean UI Fixes Verified, `PAGE_ERRORS: []`)
Executed via Node.js (`playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`, `headless: false`) against isolated Round 13 verification server on port `18175` (mock `18180`, disposable `%TEMP%\oc-r13-verify*`), with every post-fix screenshot manually visually inspected:
- **BC-01** (`01-bc01-fast-followup.png`): **PASS** — typing `cat` + Enter -> 50ms -> `dog` + Enter while streaming produced live textarea `"dog"` and exact queued inbox `["cat", "dog"]` (no `catdog` prefix duplication).
- **BC-02** (`03-bc02-sheet-scroll.png`): **PASS** — committing `A2` + Enter in inline Univer spreadsheet kept `.chat-scroll.scrollTop` at `522 -> 522` (0 px drift; earlier run `226.5 -> 226.5`).
- **BC-03** (`04-bc03-terminal-cd.png`): **PASS** — real Windows PowerShell `cd src` settled the submitted command block on changed directory prompt (`src>`); closing the terminal tab succeeded with `dialogVisible=false`, `remainingTermTabs=0`.
- **BC-04** (`05-bc04-dock-pin-focus.png`): **PASS** — right-dock context-menu Pin kept keyboard focus on the live pinned tab `button.right-dock-tab[data-tab="diff"][data-pinned="true"]`.
- **BC-05** (`02-bc05-stop-focus.png`): **PASS** — keyboard Stop from `#btnTaskInterrupt` with a paused queue transferred focus cleanly to `#chatTextarea`.
- **BC-06** (`06-bc06-commit-close-focus.png`): **PASS** — closing `GitCommitReview` via keyboard returned focus directly to the selected commit row `button.git-record[data-commit="73ba92f13184532102fd10879fb232ea0e69dd72"]`.
- **BC-07** (`07-bc07-stash-empty-focus.png`): **PASS** — popping the final stash and waiting for refresh transferred focus directly to `[data-ui="git-stash-message"]` (`Optional stash message`).
- **BD-01** (`08-bd01-zh-skills.png`): **PASS** — all `11/11` built-in skills displayed reviewed `zh-CN` descriptions in Skill Library & Code capability settings, with bilingual search matching `archify` on both `架构` (`zhMatch=1`, `codeZhMatch=1`) and `architecture` (`enMatch=1`).
- **BD-02** (`10-bd02-provider-delete-focus.png`): **PASS** — deleting the sole matching filtered custom provider returned focus cleanly to `[data-ui="provider-search-input"]`.
- **BD-03** (`09-bd03-skill-delete-focus.png`): **PASS** — deleting the sole matching filtered local skill returned focus cleanly to the installed-skills search input.
- **BD-04** (`11-bd04-channel-public-url-focus.png`): **PASS** — both saving and clearing Channel Public URL via keyboard on Save transferred focus cleanly to `[data-ui="channel-public-url-input"]`.
- **BD-05** (`12-bd05-rsi-log-reset-focus.png`): **PASS** — RSI empty log filter reset button showed distinct localized label `"重置筛选"` (distinct from `"全部"`) and transferred focus cleanly to the persistent `"全部"` filter chip (`data-active="true"`).
- **BD-06** (`13-bd06-squad-activate-focus.png`, `13-bd06-squad-activate-escape.png`): **PASS** — activating `Advanced` as project default kept focus inside detail layout on `Back to list` (`.s-detail-back`), and pressing `Escape` returned directly to the Installed Expert Squads list.

### 4. Isolation & Teardown Verification
- Post-audit & post-verification teardown confirmed `LISTENING_18171_18180=0` and `TEMP_OC_R13=0`.
- `BC-08` remains explicitly deferred (`[FOREIGN-DIRTY / DEFERRED]`) because `packages/opencorvus/src/server/routes/vcs.ts` has concurrent foreign edits in the shared workspace.
