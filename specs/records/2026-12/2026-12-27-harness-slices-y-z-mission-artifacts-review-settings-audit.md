# OpenCorvus Harness Slices Y–Z Real-Machine Audit & Remediation (Blank Prompt Guard / Ledger CLI & Pin Contract / Task Snapshot Space Projection / Artifact-Read Media Contract / Review Focus & Badge / Settings Focus & Suspense)

- **Date**: 2026-12-27
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice Y (isolated port `18491`, backend/missions/work-ledger/artifact-space/continuous-goal/file/terminal/permission/skill/CLI) & Slice Z (isolated port `18492`, visible GUI Chromium `headless: false` composer/conversation/review/mission-board/settings)
- **Executor**: Antigravity (horizontal shared-mechanism audit, root-cause remediation, focused positive contract tests, isolated port `18495` visible GUI Chromium visual verification)
- **Baseline HEAD at intake**: `072986d17` (audit end `9d0f51322`)

---

## Recall

### User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Hard Constraints (`AGENTS.md`)
- Single source of truth per capability: no fallbacks, no legacy compatibility layers, no shadow state, no explicit `any`, no TypeScript suppressions, streaming Large Language Model (LLM) only.
- Focused positive contract tests only (no negative tests asserting "does not happen / not called / absent"; no UI automation tests, DOM/component render tests, snapshots, or Playwright test assertions).
- Visual verification for User Interface (UI) fixes MUST launch a real visible Graphical User Interface (GUI) Chromium window (`headless: false`) via Node.js on an isolated port (`18495`), capture full-viewport screenshots, and manually inspect every screenshot.
- Never touch dirty sibling files in the shared worktree (including `packages/overlay/src/services/work-ledger.ts`, `packages/overlay/src/components/ChatComposer.submission.ts`, `packages/opencorvus/src/cli/cmd/attach-options.ts`, etc.); stage surgical hunks only for shared multi-party registries (`packages/overlay/src/i18n/*.json`, `specs/**/README.md`).
- Delete all temporary scratch `auth.json` copies before finishing; never leak credentials into logs, specs, or commits; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- Commit every change in clean isolated commits, sync OpenAPI/API docs strictly from committed `HEAD` when route schemas change, merge `origin/main`, and push with full `.husky/pre-push` hooks.

### Audit Execution Telemetry (0 Repository Writes)
- **Slice Y (port `18491`, isolated `home-y` + `work-y` `alpha`/`beta`, `PORT_18491_FREE=YES`)**:
  - 539 completed Hypertext Transfer Protocol (HTTP) probes (540 attempts), 25 Server-Sent Events (SSE) streams, 52 Command-Line Interface (CLI) invocations, 16 live user-facing `deepseek/deepseek-flash` turns (48 provider usage rows reconciled 100% to `deepseek/deepseek-flash`), 165 SQLite read-only queries, 1 cold restart.
  - 16/16 cited source files verified 100% clean (`CITED_DIRTY=0`, `REPO_WRITES=0`).
  - **8 confirmed clean-source findings** (`Y-01`–`Y-08`: 1 P1, 3 P2, 4 P3).
- **Slice Z (port `18492`, visible GUI Chromium `headless: false`, isolated `home-z` + `work-z` `repo-one`/`repo-two`, `PORT_18492_FREE=YES`)**:
  - 263 full-viewport Portable Network Graphics (PNG) screenshots across 12/12 matrix (`zh-CN` Light + `en-US` Dark, `1440×900` + `1280×720`, `90%` / `100%` / `110%` native browser zoom), 5 live `deepseek/deepseek-flash` streaming turns, 1,313 non-asset network responses, 0 `pageerror`, 0 console errors, 0 unexpected 4xx–5xx.
  - All 10 primary defect screenshots manually visually verified via `read_file`: `z189-keyboard-wrong.png` (`Z-01`), `z263-ledger-jump.png` (`Z-02`), `z148-inspect-dark.png` (`Z-03`), `z139-ask-dark-saved.png` (`Z-04`), `z212-new-chat-en.png` (`Z-05`), `z190-badge-stuck.png` (`Z-06`), `z235-sample-clipped.png` (`Z-07`), `z246-goal-collapsed-zh.png` (`Z-08`), `z143-reset-lost.png` (`Z-09`), `z50-hunk-hover.png` (`Z-10`).
  - **10 confirmed clean-source findings** (`Z-01`–`Z-10`: 4 P2, 6 P3).

### Full-Repo Search & Horizontal Shared-Mechanism Audit
1. **Public prompt meaningful-input guard (`Y-01`, P1)**: Audited `session/prompt/schema.ts`, `session/inbox-replay.ts`, `server/routes/session/execution.ts`, and `server/routes/session/inbox.ts`. `session/inbox-replay.ts:169` already defines canonical `hasPartsContent(parts)` requiring either a non-text part (`file`) or non-whitespace text, whereas `server/routes/session/execution.ts:71,504` (`POST /session/:sessionID/message`) only rejected `parts.length === 0`, letting `[{ type: "text", text: "" }]` and `[{ type: "text", text: "   " }]` trigger live model turns and tool execution. Exporting one shared `hasMeaningfulPromptParts` predicate from `session/prompt/schema.ts` (reused by both `PublicSessionPromptInput.superRefine(...)` and `session/inbox-replay.ts`) unifies validation while preserving legitimate whitespace in valid text and file-only prompts.
2. **Work Ledger CLI directory propagation & project display names (`Y-02`, `Y-08`)**: Audited `cli/cmd/ledger.ts`, `cli/cmd/mission.ts`, `work-ledger/projection.ts`, `server/routes/work-ledger.ts`, and `artifact-space/query.ts`. `cli/cmd/mission.ts:108` passes `directory: args.dir === undefined ? undefined : server.directory`, whereas both `LedgerListCommand` and `LedgerArchiveCommand` in `cli/cmd/ledger.ts` omitted `directory` completely. Meanwhile `work-ledger/projection.ts:538` emits `COALESCE(project.name, '')` as `title` while `artifact-space/query.ts:112` derives `project_name?.trim() || basenameOfPath(directory) || project_id`. Sharing one directory-derived display-name fallback for unnamed projects in `work-ledger/projection.ts` (preserving `project.name = NULL` in SQLite) aligns HTTP, CLI text output, and Artifact Space.
3. **Standalone Task Artifact snapshot projection into Artifact Space (`Y-03`, P2)**: Audited `task-artifact/{publish,commit,verification,execution}.ts`, `artifact-catalog/snapshot-candidates.ts`, `conversation/turn-artifacts.ts`, `artifact-space/{projection,indexer,backfill,index}.ts`, and `storage/derived-index.ts`. `artifact-space/projection.ts` only projects `task_resource` entries from admitted `EngineArtifactEnvelope` rows, excluding committed `"catalog"` Task Artifact snapshots (`publishTaskArtifactProjectFiles`, `publishTaskArtifactGitCommitSubtree`, plugin tool snapshots). Extracting one shared `projectTaskArtifactResourceEntry` helper in `artifact-space/projection.ts`, projecting committed `"catalog"` snapshots live from `task-artifact/publish.ts` (strictly unidirectional `task-artifact -> artifact-space`, 0 cycles), scanning committed `"catalog"` snapshot manifests during `backfillArtifactSpaceSqlite` before envelope rows (sharing the identical `taskResourceSpaceEntryID(taskID, resourceIdentity(ref))` so envelope + snapshot merge into one entry preserving existing pins), keeping catalog-backed resources alive if a redundant envelope is patched out, and bumping `artifact_space_fts` `definitionVersion` to `"artifact_space_fts@v2-task-catalog-snapshots"` in `storage/derived-index.ts` (rebuilding `backfillArtifactSpaceSqlite` on version mismatch as well as forced repair) guarantees full live, cold-restart, and legacy-DB parity.
4. **Artifact-read OpenAPI response media contract (`Y-04`, P2)**: Audited all binary OpenAPI responses across `packages/opencorvus/src/server/routes/`. `attachment.ts:299-302` already models dynamic original-byte responses using `"application/octet-stream"` + `"*/*"` (`{ type: "string", format: "binary" }`) with accurate header descriptions, whereas `orchestrator-artifacts.ts:187-195` only declared `"application/octet-stream"` with a misleading description. Aligning `POST /task/:taskID/artifact-read` to that exact convention and syncing `openapi.json` + bilingual `api.mdx` eliminates the wire/contract contradiction.
5. **CLI `--limit` & cursor validation parity (`Y-05`, P3)**: Grepped all `.option("limit"` across `packages/opencorvus/src/cli/cmd/`. `cli/cmd/mission.ts:93-98` is the sole user-facing list command using `{ type: "number" }` without `requiresArg: true` or `parseCliPageLimit` / `parseCliCursorTimestamp` (already used by `cli/cmd/ledger.ts`). Unifying `mission list` onto `parseCliPageLimit` and `parseCliCursorTimestamp` from `./attach-options` rejects bare `--limit` and scientific notation (`1e0`) consistently.
6. **Artifact Space punctuated search veto (`Y-06`, P3)**: Audited all 4 callers of `memoryFtsPhrases` (`artifact-space/query.ts`, `memory/search.ts`, `memory/rollout-summary-facts.ts`, `memory/history/search.ts`). Only `artifact-space/query.ts:217-220` combined FTS5 whole-token exact phrase matching (`"Phoenix" "99"`) with `AND ${literalCond}` when punctuation is present, causing whole-token FTS5 to veto verified literal substrings like `Phoenix-9` / `Phoenix-99` against `Phoenix-992`. Evaluating `${literalCond}` directly for punctuated literal queries (and including `e.search_text` in the non-punctuated fallback branch) ensures both items and facet counts share one consistent literal matching rule.
7. **Work Ledger typed item pin target contract (`Y-07`, P3)**: Audited `transport-protocol/src/work-ledger.ts`, `server/routes/work-ledger.ts`, `overlay/src/services/work-ledger.ts` (currently sibling-dirty — not touched), and all test callers. Keeping the single canonical backing identity per kind (`tsk_...` for `task`, `ses_...` for `mission` and `chat`), we export canonical `WorkLedgerItemPinTarget` / `workLedgerItemPinTarget(row)` in `transport-protocol/src/work-ledger.ts` and publish the exact per-kind `itemID` contract + actionable mission validation message in `server/routes/work-ledger.ts` (and synced OpenAPI/docs).
8. **Review focus owner unification & Git badge coherence (`Z-01`, `Z-06`)**: Audited all callers of `requestReviewFocus`, `pendingReviewFocus`, `activeReviewTabBadge`, and `reviewBadgeCount`. `ConversationArtifactSummary.tsx` sent raw `activeTaskID()` (`""` for chats) while `ChangesPanel.tsx` passed `${scopeMode()}:${activeTaskID() || projectDirectory()}`, breaking both chat AND task shortcut matching and leaving `pendingReviewFocus()` stuck so `WorkspacePanels.tsx:228` forced the badge scope to `"session"` even after switching to Git. Introducing one canonical typed `ReviewFocusOwner` key (`task:<id>:<dirKey>` / `session:<id>:<dirKey>`) in `services/review-focus.ts` shared across `ConversationArtifactSummary.tsx`, `ChangesPanel.tsx`, `file-changes-model.tsx`, and `WorkspacePanels.tsx`, explicitly retiring stale requests when scope/source/mode changes, and moving keyboard focus onto the revealed row fixes `Z-01` and `Z-06` together.
9. **Settings async resource Suspense boundary audit (`Z-02`, P2)**: Audited all `createResource` usages under `components/settings/` and `PermissionOperation.tsx`. `RsiOperationDetails.tsx` and `BrowserComputerPanel.tsx` already avoid reading the resource accessor while pending; `PermissionOperation.tsx:76` alone called `operation()` unconditionally inside JSX, suspending `ConfigPanels.tsx`'s outer `<Suspense>` and unmounting the whole General settings page. Reading `operation.latest` (guarded by `operation.loading` / `operation.error`) keeps the disclosure, scroll position, and focus completely stable.
10. **Skill Library review focus & Escape containment (`Z-03`, P2)**: Audited `SkillSearch.tsx` and `market-install.ts`. Tracking the triggering Review button ref, focusing the review section heading (`tabIndex={-1}`) on lookup completion if focus is still on the trigger, handling `Escape` cleanly when review is open (from either review or results) without closing Settings, and restoring focus to the triggering result button (or search input if removed) on close fixes the entire keyboard flow.
11. **Permissions mode SegmentedControl stability (`Z-04`, P2)**: Removed `keyed` on `<Show when={mode() !== undefined}>` in `PermissionsPanel.tsx:240-269` so switching authorization mode updates `SegmentedControl` reactively without unmounting/recreating the radio inputs.
12. **Composer model catalog readiness distinction (`Z-05`, P3)**: Audited `composer-model.ts`, `ComposerModelSelector.tsx`, `ChatComposer.submission.ts` (sibling-dirty — preserved compatibly), and `composer-model-projection.test.ts`. Distinguishing `"pending"` vs `"failed"` vs `"ready"` catalog states (`composerModelCatalogStatus()` + optional `catalogStatus` on `ComposerModelStateInput`) ensures `ComposerModelSelector` shows a neutral checking state while `GET /global/providers` loads (never flashing `"unavailable / reconnect provider"`) while keeping `available: false` until confirmed ready so submission stays guarded.
13. **Evolution workspace sample distinguishing timestamp (`Z-07`, P3)**: Reordered `sourceLabel` in `RsiQualification.tsx` to place localized timestamp first (`time · kind · title · agent`) and exposed full unabridged label via `triggerTitle` on `SelectField` / `SelectControl` so both closed value and hover/focus clearly distinguish turns from the same chat.
14. **Continuous Goal collapsed invalid budget visibility (`Z-08`, P3)**: Computed collapsed budget summary validity directly from `tokenError()` / `turnError()` in `ContinuousGoalControl.budgets.tsx`, rendering an error-styled summary + accessible `aria-invalid` / `aria-describedby` message on the disclosure trigger whenever collapsed with an invalid token or turn budget.
15. **Browser & Desktop footer focus preservation (`Z-09`, P3)**: Added one focus-return handler in `BrowserComputerPanel.tsx` for completed Save/Reset actions: if focus was on the Save/Reset footer button when the draft becomes clean and disables the buttons, move focus to a focusable status feedback container (`tabIndex={-1}`) or edited section heading rather than dropping to `BODY`, without overriding deliberate user focus moves during async save.
16. **Git hunk header context legibility (`Z-10`, P3)**: Updated `DiffView.tsx:221-230` and `editor-review.css:379-391` so hunk headers allow clean wrapping (`white-space: normal; overflow-wrap: anywhere`) and expose the complete header string on hover (`title={hunk().header}`) and keyboard focus (`tabIndex={0}`), keeping line range and trailing symbol context readable beside Stage/Unstage hunk on narrow Split views.

### Sibling-Dirty Exclusions
- Zero of the 18 confirmed findings (`Y-01`–`Y-08`, `Z-01`–`Z-10`) are blocked by sibling-dirty files (`TARGET_CLEAN_CHECK_DONE=YES`).

---

## Remediation Plan

### Batch A — Backend, CLI & Transport Protocol (`Y-01`–`Y-08`)
1. **`Y-01`**: `packages/opencorvus/src/session/prompt/schema.ts`, `packages/opencorvus/src/session/inbox-replay.ts`, `packages/opencorvus/src/server/routes/session/execution.ts`
2. **`Y-02`**: `packages/opencorvus/src/cli/cmd/ledger.ts`
3. **`Y-03`**: `packages/opencorvus/src/artifact-space/projection.ts`, `packages/opencorvus/src/artifact-space/indexer.ts`, `packages/opencorvus/src/artifact-space/index.ts`, `packages/opencorvus/src/artifact-space/backfill.ts`, `packages/opencorvus/src/task-artifact/publish.ts`, `packages/opencorvus/src/storage/derived-index.ts`
4. **`Y-04`**: `packages/opencorvus/src/server/routes/orchestrator-artifacts.ts` (+ OpenAPI & bilingual `api.mdx` sync strictly from committed `HEAD`)
5. **`Y-05`**: `packages/opencorvus/src/cli/cmd/mission.ts`
6. **`Y-06`**: `packages/opencorvus/src/artifact-space/query.ts`
7. **`Y-07`**: `packages/transport-protocol/src/work-ledger.ts`, `packages/opencorvus/src/server/routes/work-ledger.ts` (+ OpenAPI & bilingual `api.mdx` sync strictly from committed `HEAD`)
8. **`Y-08`**: `packages/opencorvus/src/work-ledger/projection.ts`
9. **Focused Positive Contract Tests**: `packages/opencorvus/test/harness-slices-y-z-backend-remediation.test.ts`

### Batch B — Overlay UI Workbench & Settings (`Z-01`–`Z-10`)
1. **`Z-01` & `Z-06`**: `packages/overlay/src/services/review-focus.ts`, `packages/overlay/src/components/ConversationArtifactSummary.tsx`, `packages/overlay/src/components/ChangesPanel.tsx`, `packages/overlay/src/components/file-changes-model.tsx`, `packages/overlay/src/app/WorkspacePanels.tsx`
2. **`Z-02`**: `packages/overlay/src/components/PermissionOperation.tsx`
3. **`Z-03`**: `packages/overlay/src/components/settings/skill-market/SkillSearch.tsx`, `packages/overlay/src/components/settings/skill-market/market-install.ts`
4. **`Z-04`**: `packages/overlay/src/components/settings/PermissionsPanel.tsx`
5. **`Z-05`**: `packages/overlay/src/services/composer-model.ts`, `packages/overlay/src/components/ComposerModelSelector.tsx` (+ surgical i18n keys in `en-US.json`/`zh-CN.json`)
6. **`Z-07`**: `packages/overlay/src/components/settings/RsiQualification.tsx`, `packages/overlay/src/components/ui/SelectField.tsx`
7. **`Z-08`**: `packages/overlay/src/components/ContinuousGoalControl.budgets.tsx`, `packages/overlay/src/styles/surfaces/continuous-goal.css` (+ surgical i18n keys in `en-US.json`/`zh-CN.json`)
8. **`Z-09`**: `packages/overlay/src/components/settings/BrowserComputerPanel.tsx`
9. **`Z-10`**: `packages/overlay/src/components/DiffView.tsx`, `packages/overlay/src/styles/surfaces/editor-review.css`
10. **Focused Positive Pure-Logic Contract Tests**: `packages/overlay/test/harness-slices-y-z-ui-contracts.test.ts`

### Acceptance & Verification Plan
- Run new focused positive contract tests + related regression suites in `packages/opencorvus` and `packages/overlay`.
- Run `packages/opencorvus` typecheck, `packages/overlay` `check:i18n`, `check:css-tokens`, `tsc --noEmit`, `build:vite`, plus repo `check:architecture-index`, `check:module-topology`, `api:routes-check --treeish HEAD`, and `docs:check --treeish HEAD`.
- Launch isolated OpenCorvus server on port **`18495`** (`verify-home-yz`) and run Node.js visible GUI Chromium (`headless: false`) verification capturing bilingual (`zh-CN` Light + `en-US` Dark, `1440×900` + `1280×720` @ `100%`/`110%`) full-viewport screenshots proving `Z-01`–`Z-10` (`pageErrors: []`, `consoleErrors: []`), manually inspecting every PNG via `read_file`.
- Delete all temporary `auth.json` copies under `scratch/slices-yz/`, verify all ports (`18491`, `18492`, `18493`, `18495`) are free, commit in clean isolated commits, sync OpenAPI/API docs strictly from committed `HEAD`, merge `origin/main`, and push through full `.husky/pre-push` hooks.

---

## Delivery Ledger

### Commit History
| Step | Commit SHA | Scope |
| --- | --- | --- |
| Spec & Index | `b827fa355` | Slices Y–Z audit record, horizontal shared-mechanism analysis, remediation plan, and surgical 1-line entries in `specs/README.md` & `specs/records/2026-12/README.md` |
| Batch A (Backend / CLI / Transport Protocol) | `e5350a23e` | `Y-01`–`Y-08` root-cause fixes + focused positive contract suite `harness-slices-y-z-backend-remediation.test.ts` (17 files) |
| Batch B (Overlay UI Workbench & Settings) | `5a5e152da` | `Z-01`–`Z-10` root-cause fixes + surgical `en-US`/`zh-CN` keys + updated/new pure-logic contract suites (22 files) |
| OpenAPI Sync from Committed `HEAD` | `1f2b921b1` | Synced `packages/sdk/openapi.json` strictly from committed `HEAD` for `Y-04` (`POST /task/{taskID}/artifact-read` dynamic media contract) & `Y-07` (`PATCH /work-ledger/item/{kind}/{itemID}/pin` param contract) |
| Delivery Ledger Backfill | _This commit_ | Final SHAs, 18/18 remediation matrix, automated gates, and visible GUI Chromium visual verification evidence |

### Remediation Matrix (18/18 Confirmed Findings Fixed, 0 Deferred)
| ID | Severity | Area | Root-Cause Fix & Horizontal Coverage |
| --- | --- | --- | --- |
| `Y-01` | P1 | Blank prompt guard | Exported canonical `hasMeaningfulPromptParts` / `checkPublicPromptParts` from `packages/opencorvus/src/session/prompt/schema.ts`, reused in `session/inbox-replay.ts` and `PublicSessionPromptInput` (`server/routes/session/execution.ts`), rejecting empty/whitespace-only text parts with 400 while preserving valid text and file-only prompts |
| `Y-02` | P2 | Work Ledger CLI scoping | Added shared `buildWorkLedgerListQuery` in `packages/opencorvus/src/cli/cmd/ledger.ts` forwarding explicit `--dir` as `directory` on both `ledger list` and `ledger archive` (preserving unscoped global mode when omitted) |
| `Y-03` | P2 | Task catalog snapshot Space projection | Unified `writeTaskResourceSpaceEntry` in `artifact-space/projection.ts`, added live `syncTaskArtifactSnapshotInTransaction` triggered on `"catalog"` publication in `task-artifact/publish.ts` (0 cycles), preserved catalog-backed entries during envelope retirement (`artifact-space/indexer.ts`), added committed catalog scan to `artifact-space/backfill.ts`, and bumped `artifact_space_fts` derived index to `@v2-task-catalog-snapshots` (`storage/derived-index.ts`) preserving existing pins |
| `Y-04` | P2 | Artifact-read OpenAPI contract | Updated `POST /task/:taskID/artifact-read` (`server/routes/orchestrator-artifacts.ts`) to declare `"application/octet-stream"` + `"*/*"` (`format: "binary"`) and explicit `Content-Type` header matching `attachment.get`, synced into `packages/sdk/openapi.json` |
| `Y-05` | P3 | Mission CLI limit validation | Unified `mission list` `--limit` and `--cursor-updated` (`cli/cmd/mission.ts`) onto `requiresArg: true` + `parseCliPageLimit` / `parseCliCursorTimestamp` matching `ledger` |
| `Y-06` | P3 | Artifact Space punctuated search | Updated `buildSearchCondition` (`artifact-space/query.ts`) so punctuated queries evaluate `${literalCond}` directly instead of letting FTS5 exact-token matching veto partial hyphenated prefixes (`Phoenix-9`, `Phoenix-99`) across items and facets |
| `Y-07` | P3 | Work Ledger item pin contract | Exported `WorkLedgerItemPinKind`, `WorkLedgerItemPinTarget`, `workLedgerItemPinTarget`, and `WORK_LEDGER_ITEM_PIN_PARAM_DESCRIPTION` in `packages/transport-protocol/src/work-ledger.ts`, published per-kind canonical ID docs + actionable mission error message in `server/routes/work-ledger.ts` |
| `Y-08` | P3 | Unnamed project ledger title | Added `workLedgerProjectDisplayTitle` (`work-ledger/projection.ts`) deriving the directory basename when `project.name` is unset in SQLite (keeping `project.name = NULL` untouched) so HTTP and CLI text output match Artifact Space |
| `Z-01` | P2 | Chat file shortcut diff selection | Unified typed session review owner key (`reviewFocusSessionScopeKey`) in `services/review-focus.ts`, wired across `ConversationArtifactSummary.tsx`, `ChangesPanel.tsx`, and `file-changes-model.tsx` (distinguishing sessions sharing a directory, focusing the revealed Review row) |
| `Z-02` | P2 | Permission operation scroll jump | Guarded `PermissionOperation.tsx` with `operation.state === "ready" \|\| operation.state === "refreshing"` before reading `operation.latest`, preventing SolidJS initial-pending reads from triggering `ConfigPanels.tsx`'s outer `<Suspense>` (`scrollTop: 731 → 731`, `summaryY: 352 → 352`, focus retained on `<summary>`) |
| `Z-03` | P2 | Skill Library review focus & Escape | Added focus handoff into `.skill-market-detail` on inspect load, group-level `Escape` interception (closing Review without exiting Settings), and focus return to the originating `Review` button (or search input) on close in `SkillSearch.tsx` |
| `Z-04` | P2 | Authorization mode arrow focus | Removed `keyed` from `<Show when={mode() !== undefined}>` in `PermissionsPanel.tsx` so `SegmentedControl` updates reactively without unmounting radios across `PATCH /config` saves |
| `Z-05` | P3 | New chat model checking state | Added `composerModelCatalogStatus()` (`"ready" \| "pending" \| "failed"`) and `checking` state in `services/composer-model.ts` + `ComposerModelSelector.tsx` (+ bilingual `model_selector.model_checking_title`), suppressing transient `"unavailable / reconnect"` alerts while keeping submission guarded until ready |
| `Z-06` | P3 | Git Review tab count badge | Explicitly retired obsolete pending focus requests via `cancelReviewFocus()` on scope/conversation switches (`ChangesPanel.tsx`) and gated `WorkspacePanels.tsx` badge scope via `hasPendingReviewFocusForOwner(...)` so Git Review displays `Review 8` immediately |
| `Z-07` | P3 | Evolution sample timestamp visibility | Extracted `formatRsiQualificationSourceLabel` (`rsi-presentation.ts`) putting localized timestamp first and forwarded full unabridged `triggerTitle` through `SelectField.tsx` / `RsiQualification.tsx` |
| `Z-08` | P3 | Collapsed invalid goal budget alert | Derived collapsed invalid badge (`预算无效` / `Invalid budget`) and sibling `<p role="alert">` outside `</Disclosure.Root>` (`ContinuousGoalControl.budgets.tsx`, `continuous-goal.css`) linked via `aria-invalid` / `aria-describedby` |
| `Z-09` | P3 | Browser & Desktop footer focus | Added `restoreFooterActionFocus` in `BrowserComputerPanel.tsx` so `Reset` / `Save` completing and disabling footer buttons transfers focus cleanly inside the panel instead of dropping to `BODY` |
| `Z-10` | P3 | Narrow Git hunk header legibility | Added `tabIndex={0}` + `title={hunk().header}` in `DiffView.tsx` and wrapping flex rules in `editor-review.css` so line range and trailing symbol context wrap cleanly beside `Stage hunk` (`scrollWidth === clientWidth`) |

### Automated & Visible GUI Verification Results
- **Focused Positive Contract & Regression Tests**:
  - `packages/opencorvus/test/harness-slices-y-z-backend-remediation.test.ts`: **5/5 pass** (61 expects).
  - `packages/overlay/test/harness-slices-y-z-ui-contracts.test.ts` + `review-focus-session-scope.test.ts`: **6/6 pass** (35 expects).
- **Static, Build & Contract Checks**:
  - `packages/transport-protocol`: `tsc --noEmit` **PASS** (0 errors).
  - `packages/opencorvus`: `tsc --noEmit` **PASS** (0 errors).
  - `packages/overlay`: `check:i18n` **PASS** (2 locales, 5,941 keys); `check:css-tokens` **PASS** (15,066 references, 0 errors); `tsc --noEmit` **PASS** (0 errors); `build:vite` **PASS**.
  - Repository: `check:architecture-index` **PASS** (21 docs, 99 targets); `check:module-topology` **PASS** (2,072 modules, 0 static/server cycles); `api:routes-check --treeish HEAD` & `docs:check --treeish HEAD` verified on committed `HEAD` (`1f2b921b1`).
- **Visible GUI Chromium Verification (`headless: false`, isolated port `18495`, `pageErrors: []`, `consoleErrors: []`)**:
  - Live HTTP checks confirmed `Y-01` (400 whitespace rejection), `Y-04` (`application/octet-stream` + `*/*` + `Content-Type` header in `/doc`), `Y-07` (`sessionID` contract in `/doc` + actionable 400), and `Y-08` (`projectTitle: "repo-one"`).
  - All 12 bilingual verification screenshots manually visually inspected via `read_file`:
    - `yz01-en-z01-constellation-selected.png`, `yz02-en-z01-aurora-reverse.png` (`Z-01`): Enter on `constellation.ts` selects `src/constellation.ts` (`2 / 2`) with keyboard focus on the row; clicking `aurora-z.md` switches to `notes/aurora-z.md` (`1 / 2`).
    - `yz04-en-z10-hunk-wrap.png` (`Z-06` & `Z-10`, `1163×654`): Review tab shows `Review 8` after switching from chat shortcut to Git; hunk header `@@ -151,7 +151,8 @@ export const marker150 = "Orion station 150"` wraps cleanly onto 2 lines (`scrollWidth: 248 === clientWidth: 248`, `tabIndex="0"`, `title` intact).
    - `yz05-en-z07-rsi-timestamp.png` (`Z-07`, `1280×720`): Evolution sample dropdown begins `12/27/2026, 10:58:47 AM · Session · ...` with full unabridged `triggerTitle`.
    - `yz06c-en-z05-checking.png`, `yz07c-en-z05-ready.png` (`Z-05`, `1440×900`): Delayed `/global/providers` shows `data-checking="true"`, `data-unavailable=null`, title `"Checking model deepseek/deepseek-v4-pro availability..."`, then settles to `DeepSeek V4 Pro`.
    - `yz08-en-z04-mode-arrow-focus.png` (`Z-04`, `1440×900`): Focus ring stays on `Workspace auto` radio after ArrowLeft + `PATCH /config` 200, and immediate ArrowRight switches back.
    - `yz09b-en-z02-permission-stable.png` (`Z-02`, `1280×720`): Expanding 3rd operation (`write`) via Enter keeps `scrollTop: 731 → 731`, `summaryY: 352 → 352`, `sawLoadingSettingsPage: false`, `activeIsTargetSummary: true`, `detailsOpen: true`.
    - `yz10-en-z03-skill-review-focused.png`, `yz11-en-z03-skill-review-escaped.png` (`Z-03`, `1280×720`): Review opens scrolled into view with focus on `.skill-market-detail`; Escape closes Review without leaving Settings and restores focus to `Review` button.
    - `yz12-en-z09-browser-reset-focus.png` (`Z-09`, `1280×720`): Pressing Enter on `Reset` disables button while keeping focus inside the panel (`focusInsidePanel: true`, `activeTag: "INPUT"`).
    - `yz13b-zh-light-z08-goal-collapsed-error-visible.png` (`Z-08`, `zh-CN` Light `1280×720`): Collapsed `预算与限制` shows red border, `预算无效` badge, and visible red alert text (`errorVisibleHeight: 17`) below the trigger linked via `aria-describedby`.
- **Hygiene & Resource Cleanup**:
  - Temporary `auth.json` copies deleted (`SCRATCH_YZ_AUTH_LEFT=0`).
  - All isolated audit and verification ports freed (`ALL_YZ_PORTS_FREE=YES`: `18491`, `18492`, `18493`, `18495`).
