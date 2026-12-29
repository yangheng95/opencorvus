# Round 19 (Worktree `tmp/r19-18371-ea-ed`, Ports 18371–18375) — Astra Real-Machine Harness Audit & Optimization (Slices EA–ED)

- **Date**: 2026-12-29
- **Isolated Worktree**: `D:\myhexin-local\opencorvus-wt-r19-18371` (branch `tmp/r19-18371-ea-ed`, baseline `a35d3e52f`; integrated into primary `main` and cleaned up upon verified remote push)
- **Isolated Audit Ports**: `18371` (Slice EA), `18372` (Slice EB), `18373` (Slice EC), `18374` (Slice ED visible Chromium GUI); **Verification Port**: `18375` (post-fix visible headed Chromium)
- **Status**: Completed, verified, integrated into `main`, and pushed

---

## Recall

### 1. User Original Request
> “继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### 2. Hard Constraints (`AGENTS.md`)
- **Isolated worktree authorization & merge-back**: User explicitly authorized a new worktree (`D:\myhexin-local\opencorvus-wt-r19-18371`, branch `tmp/r19-18371-ea-ed`) for Round 19 real-machine audit, implementation, and local verification. Per `AGENTS.md` Section 六, NEVER push directly from the temporary worktree; integrate all verified changes into the primary workspace `D:\myhexin-local\opencorvus` in this same round, verify and commit via exact paths, preserve all unrelated primary dirty & staged edits, merge `origin/main` (never rebase/force-push), push through full `.husky/pre-push` (never `--no-verify`), confirm ancestry on `origin/main`, and clean up the temporary worktree & branch after confirming zero leftover changes.
- **Primary-workspace dirty watchlist (zero edits)**: `packages/channel-runtime/src/adapters/matrix.ts`, `packages/opencorvus/src/server/routes/experimental.ts`, `packages/opencorvus/src/server/routes/vcs.ts`, `packages/overlay/src/i18n/en-US.json`, `packages/overlay/src/i18n/zh-CN.json`. All 24 distinct Round 19 root causes are `100% [CLEAN]` against this watchlist.
- **Horizontal shared-mechanism audits**:
  1. **CLI `--print` rewrite (`EA-01`)**: Rewrite root-prompt `--print` to `run` ONLY when no explicit command is present (`command === undefined`); preserve explicit execution commands (`review`, `fork`, `resume`, `exec`, `run`) so their command builders and option checks own their arguments.
  2. **Non-ghost project registration across HTTP & CLI (`EA-02`, `EA-03`)**: Enter HTTP project-registration routes with transient non-registering identity (`persistRegistration: false`), delete duplicate route-specific body cloning for `/session/provision` and `/panel/message` in `http-app.ts`, and promote durable registration once via `Instance.ensureRegistered()` AFTER route validation succeeds (before first durable write/open). For CLI, check `Project.isGitRepo` before `Instance.provide` in `pr.ts` and pass `{ persistRegistration: false }` to `debug snapshot track`.
  3. **Strict empty query & strict archive body across coding/session/transport routes (`EA-04`, `EA-06`, `EB-06`)**: Apply `HttpEmptyQuery` on all single-session/write routes without business query keys (`right-sidebar-conversation.ts`, `session/lifecycle.ts` `GET /:sessionID`, `transport.ts` `POST /stream`) and make `ConversationSessionArchiveInput` and `ConversationSessionSelectionInput` `.strict()`.
  4. **Wire-visible nonblank & well-formed Unicode primitives (`EA-05`, `EA-07`, `EC-01`, `EC-02`, `EC-03`)**: Share one well-formed nonblank Unicode schema (`packages/opencorvus/src/util/unicode-schema.ts`: `isWellFormedUnicode` + `/\S/` before `.trim()`) across `Session.TitleSchema`, `Project.NameSchema`, `Mission` schemas, `ChannelIngressInput`, `ConversationSessionCreateInput`, `ComputerOwnershipInput`, `SessionInbox` `requestID`, and `resolveIdempotentRequestID` headers/body so OpenAPI rejects whitespace-only strings and runtime rejects unpaired UTF-16 surrogates with HTTP 400 before SQLite persistence or idempotency lookup, and reuse `ChannelIngressInput.shape.request_id` on `GET /channel/message/:platform/:requestID`.
  5. **Unified operator 400 error envelope across Browser & Computer (`EA-08`)**: Define one typed operator-error response helper (`operatorErrorSchema`, `operatorErrorBody`) in `server/error.ts` emitting `{ success: false, data: { code, message, details? }, error: [{ code, message }] }` consistently across `server/routes/browser.ts` and `server/routes/computer.ts`.
  6. **Cancellation-aware Git baseline admission (`EB-01`)**: Pass the task activation `AbortSignal` into `EngineGit.prepare`, check cancellation before/after tree-digest lock acquisition, and recheck pending/terminal Task cancellation inside the atomic `beginCheckpointRequest` SQLite transaction before admitting a baseline checkpoint request.
  7. **Unified linked-worktree execution directory authority (`EB-02`, `EB-03`, `EB-04`, `EB-05`)**:
     - `ArtifactSpace` (`session-projection.ts`, `projection.ts`, `backfill.ts`, `query.ts`): project owner Session directory (`s.directory` / `COALESCE(ts.directory, p.worktree)`) while keeping `projectWorktree` separate for physical attachment sidecar reads, committed snapshot disk reads, and `projectName` fallback.
     - `Mailbox` (`engine/mailbox.ts`): `LEFT JOIN SessionTable ON SessionTable.id = EngineTaskTable.session_id` and select `COALESCE(SessionTable.directory, ProjectTable.worktree)` for `directory`.
     - `WorkLedger` (`work-ledger/candidate-query.ts`): apply the exact canonical execution-directory predicate uniformly across `mission`, `chat`, and `task` candidates when `directory` is specified.
     - `Mission` search (`session/title-disambiguator.ts`, `mission/session.ts`, `work-ledger/candidate-query.ts`): share `computeTitleDisambiguators` and `matchTitleDisambiguatorIDs` so `GET /mission?search=(#xxxx)` and `GET /mission?search=Title (#xxxx)` resolve the exact same colliding Mission rows as `GET /work-ledger?search=...`.
  8. **Idempotent unchanged Session rename (`EC-04`)**: Return the existing row in `Session.setTitleInTransaction` without updating `time_updated` or publishing an event when `current.title === input.title`.
  9. **Pure-pause exemption for global Scheduled Automations (`ED-02`)**: Guard the global model-catalog lookup in `scheduler/automation/commands.ts` with `&& !skipTargetInit`, matching the project-scoped branch.
  10. **Overlay layout, scroll, notice clearance, focus & CSV pagination (`ED-01`, `ED-03`–`ED-07`)**: Zero `i18n/*.json` edits; strictly verified via rebuilt `dist-vite` + visible headed Node.js Playwright Chromium (`headless: false`, port `18375`) across BOTH `en-US` Light and `zh-CN` Dark (`1024×768`, `1280×720`, `1440×900`, `100%` & `160%` zoom) with manual `read_file` inspection of EVERY captured screenshot.
- **Strictly positive contract tests only**: Focused positive contract tests for every non-UI fix; zero negative tests asserting "does not happen / not called / absent"; zero UI automated tests.

### 3. Audit Inputs & Live Verification Evidence
Four parallel read-only Astra (Codex CLI `0.177.0`, model `gpt-6.3-astra`, `high` reasoning) real-machine audits completed against `D:\myhexin-local\opencorvus-wt-r19-18371` (`a35d3e52f`) with **0 repository edits** and **0 lingering listeners** on `18371`–`18374`:
- **Slice EA** (port `18371`, 617 HTTP exchanges, 57 CLI runs, 560 OpenAPI checks, 2 cold restarts): **8/8 `[CLEAN]`** (`1 P1`, `3 P2`, `4 P3`).
- **Slice EB** (port `18372`, 776 HTTP exchanges, 765 OpenAPI checks, 3 cold restarts): **6/6 `[CLEAN]`** (`1 P1`, `3 P2`, `2 P3`; `EB-06` merged with `EA-04` + `EA-06`).
- **Slice EC** (port `18373`, 362 HTTP probes, 18 SDK calls, 17 CLI runs, 3 cold restarts): **4/4 `[CLEAN]`** (`2 P1`, `2 P2`).
- **Slice ED** (port `18374`, visible Chromium `headless: false`, 254 checkpoints/screenshots across all 12 desktop combinations): **7/7 `[CLEAN]`** (`3 P1`, `3 P2`, `1 P3`).

---

## Phased Remediation Matrix (24 Distinct `[CLEAN]` Root Causes)

### Phase 1 — Backend, CLI, Orchestrator, Worktree Scope, Unicode & Automation Remediation (`packages/opencorvus`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **EA-01** | P1 | `src/cli/run-error.ts` | Treated `EXECUTION_COMMANDS` (`run`, `exec`) alongside explicit commands; rewrite root-prompt `--print` to prepend `run` only when `command === undefined`, strip `--print` cleanly for explicit `run`/`exec`, and leave explicit `review`/`fork`/`resume` untouched. |
| **EA-02** | P2 | `src/project/{instance-admission,instance-api,instance-preparation,instance-turns}.ts`, `src/server/http-app.ts`, `src/server/routes/{project,orchestrator-reads,mission-drafts,mission,panel,right-sidebar-conversation}.ts`, `src/server/routes/session/lifecycle.ts` | Added single-flight `Instance.ensureRegistered()`, removed duplicate `raw.clone()` body parsing from `http-app.ts`, entered non-experimental routes with `persistRegistration: false`, and promoted durable registration only after validation succeeds (post-validator on SQLite-writing creation routes and post-success `< 400` in `http-app.ts`). |
| **EA-03** | P2 | `src/cli/cmd/pr.ts`, `src/cli/cmd/debug/snapshot.ts` | Checked `Project.isGitRepo(process.cwd())` before entering `Instance.provide` in `pr.ts` (with `persistRegistration: false`) and passed `{ persistRegistration: false }` to `bootstrap` in `debug snapshot track`. |
| **EA-04**, **EA-06**, **EB-06** | P2 / P3 | `src/server/routes/right-sidebar-conversation.ts`, `src/server/routes/session/lifecycle.ts`, `src/server/routes/transport.ts` | Enforced `validator("query", HttpEmptyQuery)` on queryless single-session/write/transport routes, unioned `BAD_REQUEST_SCHEMA` into `POST /global/transport/stream` `400` OpenAPI response, and made `ConversationSessionArchiveInput` and `ConversationSessionSelectionInput` `.strict()`. |
| **EA-05**, **EA-07**, **EC-01**, **EC-02**, **EC-03** | P1 / P2 / P3 | `src/util/unicode-schema.ts`, `src/session/index.ts`, `src/project/project.ts`, `src/mission/schema.ts`, `src/channel/ingress/schema.ts`, `src/server/routes/channel.ts`, `src/server/routes/right-sidebar-conversation.ts`, `src/server/native-control-peer.ts`, `src/server/routes/session/{inbox,lifecycle}.ts`, `src/session/inbox-replay.ts`, `src/server/error-handler.ts` | Introduced `nonBlankUnicodeString` / `isWellFormedUnicode` emitting OpenAPI `{ minLength: 1, pattern: "\\S" }` and rejecting blank strings and lone UTF-16 surrogates with HTTP 400 across titles, project names, channel request IDs, idempotency headers/body, and ownership IDs; reused `ChannelIngressInput.shape.request_id` on `GET /channel/message/:platform/:requestID`. |
| **EA-08** | P3 | `src/computer-use/protocol.ts`, `src/server/error.ts`, `src/server/routes/{browser,computer}.ts` | Exported `ComputerErrorCodeSchema`, introduced unified `operatorErrorSchema` / `operatorErrorBody` in `server/error.ts`, and aligned both `/browser/*` and `/computer/*` 400 error responses to `{ success: false, data: { code, message, details? }, error: [{ code, message }] }`. |
| **EB-01** | P1 | `src/orchestrator/loop.ts`, `src/engine/git.ts` | Propagated task activation `{ signal }` into `EngineGit.prepare` and checked `signal?.aborted` plus `baselineTaskCancelledInTransaction` before/after `withRepositoryTreeLock` and inside the atomic `beginCheckpointRequest` SQLite transaction. |
| **EB-02** | P2 | `src/artifact-space/{session-projection,projection,backfill,query}.ts` | Projected owner Session / Task root Session `directory` (`COALESCE(ts.directory, p.worktree)`) while keeping `projectWorktree` separate for physical attachment sidecar reads, committed snapshot reads, and `projectName` fallback. |
| **EB-03** | P2 | `src/engine/mailbox.ts` | Joined `SessionTable` on `EngineTaskTable.session_id` and projected `COALESCE(SessionTable.directory, ProjectTable.worktree)` as canonical `directory`. |
| **EB-04** | P2 | `src/work-ledger/candidate-query.ts` | Removed the asymmetric `OR EXISTS (... owning_project.worktree)` disjunction from `mission` and `chat` so explicit `?directory=` filtering matches canonical execution directory uniformly across `mission`, `chat`, and `task`. |
| **EB-05** | P3 | `src/session/title-disambiguator.ts`, `src/mission/session.ts`, `src/work-ledger/candidate-query.ts` | Extracted shared `computeTitleDisambiguators` and `matchTitleDisambiguatorIDs` so `GET /mission?search=(#xxxx)` and `GET /mission?search=Title (#xxxx)` match `GET /work-ledger?search=...`. |
| **EC-04** | P2 | `src/session/session-mutations.ts` | Returned `fromRow(current)` immediately inside `setTitleInTransaction` when `current.title === input.title`, preventing unnecessary `time_updated` mutation and recency reordering. |
| **ED-02** | P1 | `src/scheduler/automation/commands.ts` | Guarded global model-catalog validation with `&& !skipTargetInit` so pure-pause transitions succeed even after the saved global model leaves the connected catalog. |

### Phase 2 — Overlay UI & Interaction Remediation (`packages/overlay`, ZERO `i18n/*.json` edits)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **ED-01** | P1 | `src/styles/surfaces/work-ledger.css` | Set `.work-ledger` to `overflow-y: auto; overflow-x: hidden;`, gave `.work-ledger-projects-scroll` `min-height: calc(180px * var(--ui-scale))`, and under `@media (max-height: 820px)` made `.work-ledger-projects-scroll` `flex: 0 0 auto; min-height: 0; overflow-y: visible;` so `.work-ledger` serves as the sole vertical rail scroller above the floating notice tray. |
| **ED-03** | P1 | `src/styles/surfaces/changes.03-workspace.css`, `src/styles/surfaces/diff.css` | Sized `.changes-review-workspace` to `flex: 1 0 auto; min-height: calc(360px * var(--ui-scale));` with `min-height`/`max-height` bounds on narrow `.changes-file-pane`, and switched `.diff-text-comparison__toolbar` to `position: static` under `@container diff-comparison (max-width: 540px)` and `@media (max-height: 820px)`. |
| **ED-04** | P2 | `src/styles/surfaces/artifact-space.css` | Raised compact inspector cutoff from `max-height: 760px` to `max-height: 820px` and switched `[data-inspector-open="true"]` to full-width single-pane inspector below `@container artifact-space (max-width: 760px)`. |
| **ED-05** | P2 | `src/styles/surfaces/artifact-space.css` | Gated `.artifact-space` collapsed notice-tray `padding-bottom` with `:not(:has(.oc-global-dock-layer))` so `.oc-global-dock-layer` is the sole inset owner when visible. |
| **ED-06** | P2 | `src/components/ui/RailNoticeCard.tsx` | Added `isFocusableControl` rejecting `[inert], [aria-hidden="true"], [hidden]` ancestors and focused `[data-ui="titlebar-sidebar-toggle"]` when `#leftActivityShell` is collapsed upon dismissing the final notice. |
| **ED-07** | P3 | `src/styles/surfaces/workspace.03a-editor-preview.css` | Set `.file-editor-table-preview` to `overflow-y: auto`, tuned `.msg-artifact-table__scroll` `min-height` to `calc(76px * var(--ui-scale))` (`68px` at `max-height: 360px`), and raised compact thresholds to `max-height: 460px` / `360px`. |

---

## Execution Ledger

### 1. Committed Changes (`main` in `D:\myhexin-local\opencorvus`)
- `949b4786f` — `fix(harness): resolve 18 Round 19 (EA-ED) CLI, registration, strict-route, Unicode, worktree, cancellation, and automation root causes` (43 files, including positive contract suite `packages/opencorvus/test/harness-round19-18371-remediation.test.ts` and shared helpers `packages/opencorvus/src/util/unicode-schema.ts`, `packages/opencorvus/src/session/title-disambiguator.ts`).
- `41de29134` — `fix(overlay): resolve 6 Round 19 (ED) rail scroll, Git review diff, Space inspector, notice clearance, focus, and CSV pagination issues` (6 files; 0 `i18n/*.json` edits).
- `dd64ca0eb` — `chore(sdk,docs): sync OpenAPI, JS SDK types, and bilingual API docs for Round 19 (EA-ED)` (`packages/sdk/openapi.json`, `packages/sdk/js/src/gen/types.gen.ts`, `packages/web/src/content/docs/reference/api.mdx`, `packages/web/src/content/docs/zh-cn/reference/api.mdx`).
- `a6701ae78` — `chore(sdk): include HEAD cancellation source enum entries in openapi.json and JS SDK types` (clean `HEAD` alignment following concurrent `ac8a23900`).

### 2. Positive Contract Tests & Static Gate Results
- **Round 19 Positive Contract Suite** (`bun test --cwd packages/opencorvus test/harness-round19-18371-remediation.test.ts`): **7/7 PASS, 0 FAIL, 131 `expect()` calls** (verified in both isolated worktree and primary workspace).
- **Regression Suites** (verified in worktree merged with `main`):
  - `test/harness-r32-acp-fork-cli-routes.test.ts` + `test/harness-round19-18371-remediation.test.ts`: **11/11 PASS, 0 FAIL, 239 `expect()` calls**.
  - `test/cli/dispatch.test.ts` (**7/7 PASS**), `test/engine-git-checkpoint-ownership.test.ts` (**4/4 PASS**), `test/server/mailbox-search.test.ts` (**6/6 PASS**), `test/harness-slices-cg-ch-backend-remediation.test.ts` (`CG-01`..`CG2-03` **PASS**).
- **Clean-`HEAD` (`a6701ae78`) Static Gates**:
  - `bun run api:routes-check`: **PASS** (`7 rules and route inventory clean across 73 files, 14 streams`).
  - `bun run docs:check`: **PASS** (`487 ops, 29 groups`).
  - `bun run check:module-topology`: **PASS** (`2162 modules, 12888 static edges, static cycles 0; server cycles 0; 11 clean imports passed`).
  - `bun run check:package-topology`: **PASS** (`10 workspace packages, no cycle`).
  - `bun run check:sdk-imports`: **PASS** (`OpenCorvusClient`).
  - `bun run check:ai-runtime`: **PASS**.
  - `bun run check:database-migrations`: **PASS** (`OCV2 target version 42, 42 steps replayed`).
  - `bun run check:expert-squad-types` & `bun run --cwd packages/sdk/js typecheck` & `bun run --cwd packages/opencorvus typecheck` & `bun run --cwd packages/overlay typecheck`: **ALL EXIT 0**.
  - `bun run --cwd packages/overlay check:css-tokens`: **PASS** (`15638 references across 2 documents; 296 global tokens; 138 stylesheets; 0 violations`).
  - `bun run --cwd packages/overlay build`: **EXIT 0** (`vite build` + `check:renderer-surface`).

### 3. Visible Headed Chromium Real-Machine GUI Verification (`headless: false`, Port `18375`, Node.js Playwright)
- **Result**: **14/14 PASS (`ED-01`–`ED-07` × `en-US` Light & `zh-CN` Dark), 0 `pageErrors`**, clean `POST /shutdown` (HTTP 200), **0 lingering TCP listeners** on `18371`–`18375`.
- **Key Measured & Visually Verified Metrics**:
  - `ED-01` (rail scroll at `1280×720` `160%` EN & `1024×768` `160%` ZH): `projClientH` `269 px` (EN) / `284 px` (ZH), `visibleProjects: 15`, `settingsHeight: 48 px`, `ledgerBottom (506/681) <= trayTop (531/707)`.
  - `ED-02` (pause retired-model global automation): `resumeVisible: true, errorVisible: false` in both EN (`Monday operations briefing`) and ZH (`Weekly operations review`, `已暂停` / `恢复`).
  - `ED-03` (Git review split at `1024×768` `160%`): `filePaneH: 432 px`, `diffBodyH: 512 px`, `toolbarPos: "static"`, `fileRowCount: 23` in both EN and ZH (`审阅 6`).
  - `ED-04` (Space list inspector at `1024×768` `160%` with rail open): `spaceWidth: 658 px`, `inspectorWidth: 658 px`, `bodyClientH: 529 px`, `canvasDisplay: "none"` in both EN and ZH.
  - `ED-05` (Space collapsed rail with `.oc-global-dock-layer`): `dockPresent: true`, `spacePaddingBottom: "0px"`, `dockPaddingBottom: "69.6px"` in both EN and ZH.
  - `ED-06` (keyboard Enter dismissal of last notice while rail collapsed): `remainingNotices: 0`, `activeDataUi: "titlebar-sidebar-toggle"` (`Show sidebar` / `展开侧边栏`), `inInert: false`.
  - `ED-07` (CSV table pagination at `1024×768` `160%` after `Next` + hover `Previous`): `previewClientH: 488 px`, `pagerBottom: 755 px`, `prevBottom: 746 px`, `clippedPx: 0` in both EN and ZH.
- **All 16 Captured PNG Screenshots Manually Inspected via `read_file`**:
  - EN Light (`8`): `baseline-en-1440x900-100.png`, `ed01-en-1280x720-160-top.png`, `ed01-en-1280x720-160-scrolled.png`, `ed02-en-paused.png`, `ed03-en-git-review.png`, `ed04-en-inspector-open.png`, `ed05-en-space-tray.png`, `ed06-en-focus-after-dismiss.png`, `ed07-en-csv-pagination.png` (9 EN PNGs).
  - ZH Dark (`7`): `ed01-zh-1024x768-160-scrolled.png`, `ed02-zh-paused.png`, `ed03-zh-git-review.png`, `ed04-zh-inspector-open.png`, `ed05-zh-space-tray.png`, `ed06-zh-focus-after-dismiss.png`, `ed07-zh-csv-pagination.png`.
