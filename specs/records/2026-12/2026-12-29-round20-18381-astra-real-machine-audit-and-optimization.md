# Round 20 (Primary Workspace · Slices EE–EH · Ports 18381–18385) — Astra Real-Machine Harness Audit & Optimization

- **Date**: 2026-12-29
- **Baseline**: `a0b5bb6e7` (primary workspace `D:\myhexin-local\opencorvus`, branch `main`; concurrent `9271bdf65` landed during audit)
- **Isolated Audit Ports**: `18381` (Slice EE), `18382` (Slice EF), `18383` (Slice EG), `18384` (Slice EH visible Chromium GUI); **Verification Port**: `18385` (post-fix visible headed Chromium)
- **Status**: Completed, verified (31/31 positive contract tests + visible headed Chromium GUI across `en-US` Light & `zh-CN` Dark + `--treeish HEAD` `api:routes-check` / `docs:check` / `module-topology`), committed, and ready for push

---

## Recall

### 1. User Original Request
> “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### 2. Hard Constraints (`AGENTS.md`)
- **Primary workspace discipline (no unauthorized worktree/branch)**: User did not request a new worktree this round; execute directly in primary workspace `D:\myhexin-local\opencorvus` on branch `main`, preserving ALL unrelated dirty/staged edits, never using `git reset`, `git clean`, whole-repo restore/checkout, rebase, force push, or `--no-verify`.
- **Dirty watchlist (ZERO edits)**:
  - `packages/channel-runtime/src/adapters/matrix.ts`
  - `packages/opencorvus/src/server/routes/experimental.ts`
  - `packages/opencorvus/src/server/routes/vcs.ts`
  - `packages/overlay/src/i18n/en-US.json`
  - `packages/overlay/src/i18n/zh-CN.json`
  - Plus preserve any concurrent uncommitted edits on shared backend files (`acp/agent.ts`, `acp/session.ts`, `scheduler/automation/commands.ts`, `specs/README.md`, `specs/records/2026-12/README.md`) by keeping our diffs strictly disjoint and committing only our exact hunks/files.
- **Horizontal shared-mechanism audits**:
  1. **Session-stream lifetime on committed project deletion (`EE-01`)**: Tie both `/session/:sessionID/events` and `/session/:sessionID/native-control-events` to one shared persisted session + owning project generation existence check woken by committed `Project.Event.Deleted` (never by pre-commit instance disposal alone).
  2. **Orderly SSE framing on graceful shutdown (`EE-02`)**: Register active SSE streams in `server/sse.ts` and invoke producer shutdown listeners WITHOUT cancelling the readable stream so Hono's `stream.close()`, `createGzip()` `Z_FINISH`, and Bun's chunked `0\r\n\r\n` terminator flush cleanly before `server.stop(false)` (escalating to `server.stop(true)` only on deadline expiry).
  3. **Transient plugin timeout error contract (`EE-03`)**: Preserve `PluginHookError` timeout/cancellation classification through `provider/provider-state.ts` and `config/model-reference-validation.ts` into a typed `PluginCatalogUnavailableError` (`503`) mapped in `server/error-handler.ts` and published on project/config routes via `server/openapi.ts` (`addProjectContracts`).
  4. **Linked-worktree sandbox registration persistence (`EF-01`)**: Fix `project/project.ts` preview admission to return `persisted: Boolean(currentRow) && !needsRegistration` so `Instance.ensureRegistered()` durably persists newly discovered linked worktree sandboxes into `project.sandboxes` and refreshes the cached `Project.Info`.
  5. **Successful unmetered provider stream accounting (`EF-02`)**: Bound `ProviderUnmeasuredAttemptTable` inserts in `session/provider-activity-facts.ts` by `interruptedUpperBound = event.outcome === "done" ? Math.max(0, totalAttempts - 1) : totalAttempts` so normally completed streams without usage receipts are never misclassified as `failed` interrupted attempts while genuinely failed retries remain accurately counted.
  6. **Well-formed Unicode enforcement on Scheduled Automations & Skill text imports (`EG-01`, `EG-03`)**: Reuse `nonBlankUnicodeString` / `isWellFormedUnicode` (`util/unicode-schema.ts`) in `scheduler/automation/commands.ts` and `skill/manager-bundles.ts` so lone UTF-16 surrogates return field-specific HTTP `400` before SQLite persistence or `TextEncoder.encode`.
  7. **Zero ghost projects on local CLI `run`/`exec` preflight failures (`EG-02`)**: Pass `{ persistRegistration: false }` unconditionally to `withTarget(...)` in `cli/execution/run.ts`; durable registration occurs solely at the validated `session.create` / `session.provision` / `session.fork` boundary.
  8. **Uniform Unicode `x-opencorvus-directory` handling across ALL JS SDK header input forms (`EG-04`)**: Lift non-Latin1 `x-opencorvus-directory` headers out of raw header inputs (`config.headers`, `options.headers` record/tuples, and typed `params.headers`) into `?directory=` before `Headers` construction in `packages/sdk/js/src/client.ts` and `packages/sdk/js/script/build.ts` (`client.gen.ts` / `params.gen.ts`).
  9. **Accurate ACP archived-session error `operation` (`EG-05`)**: Pass the actual requested ACP operation (`"session.set_mode"`, `"session.set_config_option"`, `"session.prompt"`, `"session.fork"`) through `loadPrimarySurface` and `assertAcpMutableSession` while keeping session authority validation on `"session.prompt"`.
  10. **Overlay picker viewport fit, single-scroll overflow menu, narrow Chinese review wrapping & Search/Replace hover visibility (`EH-01`–`EH-05`)**: Zero `i18n/*.json` edits; strictly verified via rebuilt `dist-vite`, `check:css-tokens`, and visible headed Chromium (`headless: false`, Node.js Playwright, port `18385`) across BOTH `en-US` Light and `zh-CN` Dark (`1440×900` `100%`, `1280×720` `160%`, `1024×768` `160%`) with manual `read_file` inspection of EVERY captured screenshot.
- **Strictly positive contract tests only**: Focused positive contract tests for all 10 non-UI root causes; zero negative tests; zero UI automated tests.

### 3. Audit Inputs & Live Verification Evidence
Four parallel read-only Astra (Codex CLI `0.177.0`, model `gpt-6.3-astra`, `high` reasoning) real-machine audits completed against `D:\myhexin-local\opencorvus` (`a0b5bb6e7`) with **0 repository edits** and **0 lingering listeners** on `18381`–`18384`:
- **Slice EE** (`scratch/r20-18381/ee/EE-audit.md`, port `18381`, 280 HTTP exchanges, 9 cold restarts, 475 response checks across 122 ops): **3/3 `[CLEAN]`** (`3 P2`).
- **Slice EF** (`scratch/r20-18381/ef/EF-audit.md`, port `18382`, 33 execution turns, 351 HTTP exchanges, 183 provider requests, 3 cold restarts): **2/2 `[CLEAN]`** (`1 P1`, `1 P2`).
- **Slice EG** (`scratch/r20-18381/eg/EG-audit.md`, port `18383`, 118 CLI probes, 43 ACP requests, 61 SDK probes, 354 HTTP probes, 2 cold restarts): **5/5 `[CLEAN]`** (`1 P1`, `3 P2`, `1 P3`).
- **Slice EH** (`scratch/r20-18381/eh/EH-audit.md`, port `18384`, visible Chromium `headless: false`, 365 screenshots across all 10 display combinations and all 19 settings tabs): **5/5 `[CLEAN]`** (`1 P1`, `4 P2`).

---

## Phased Remediation Matrix (15 Distinct `[CLEAN]` Root Causes)

### Phase 1 — Backend, CLI, Orchestrator, ACP & JS SDK Remediation (10 Findings)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **EE-01** | P2 | `packages/opencorvus/src/session/retention-read.ts`, `packages/opencorvus/src/session/wake-hub.ts`, `packages/opencorvus/src/server/routes/session/events.ts` | Add `sessionExistsInProjectGeneration(sessionID, projectID, projectGeneration)` in `retention-read.ts`, wake `"deleted"` subscribers in `SessionWakeHub` on committed `GlobalBus` `Project.Event.Deleted` for matching `projectID`, and reconcile both `/session/:id/native-control-events` and `/session/:id/events` against committed session/project presence so deleting a project closes both streams cleanly once. |
| **EE-02** | P2 | `packages/opencorvus/src/server/sse.ts`, `packages/opencorvus/src/server/server.ts` | Track active SSE streams in `server/sse.ts`, invoke producer `onAbort` cleanup listeners WITHOUT cancelling the readable stream during `drainActiveSSEStreams(timeoutMs)` so Hono's `stream.close()`, `createGzip()` `Z_FINISH`, and HTTP chunked `0\r\n\r\n` complete cleanly, and drain SSE streams before `originalStop(false)` (escalating to `originalStop(true)` only on deadline expiry) in `server/server.ts`. |
| **EE-03** | P2 | `packages/opencorvus/src/config/candidate-error.ts`, `packages/opencorvus/src/provider/provider-state.ts`, `packages/opencorvus/src/config/model-reference-validation.ts`, `packages/opencorvus/src/server/error-handler.ts`, `packages/opencorvus/src/server/openapi.ts` | Add typed `PluginCatalogUnavailableError` (`503`), preserve `PluginHookError.code` (`PLUGIN_HOOK_TIMEOUT` / `PLUGIN_HOOK_CANCELLED`) on `plugin.catalog` issues in `provider-state.ts`, throw `PluginCatalogUnavailableError` instead of `ConfigCandidateValidationError` on transient plugin hook timeouts/cancellations in `model-reference-validation.ts`, map it to HTTP `503` in `error-handler.ts`, and inject it into `503` response contracts via `server/openapi.ts`. |
| **EF-01** | P1 | `packages/opencorvus/src/project/project.ts` | Compute `needsRegistration = !currentRow || current.worktree !== data.worktree || !sameDirectoryList(current.sandboxes, sandboxes)` and return `persisted: Boolean(currentRow) && !needsRegistration` on preview reads so `Instance.ensureRegistered()` durably persists newly discovered linked worktree sandboxes into `project.sandboxes` and refreshes the cached `Project.Info`. |
| **EF-02** | P2 | `packages/opencorvus/src/session/provider-activity-facts.ts` | Cap unmeasured interrupted attempts at `event.outcome === "done" ? Math.max(0, totalAttempts - 1) : totalAttempts` before inserting into `ProviderUnmeasuredAttemptTable`, so a normally completed stream without usage receipts never creates a `failed` attempt while genuinely failed retries remain accurately recorded. |
| **EG-01** | P1 | `packages/opencorvus/src/scheduler/automation/commands.ts` | Replace plain `nonBlank` / `requestID` / `recurrenceField` text validators with `nonBlankUnicodeString` / `isWellFormedUnicode` from `@/util/unicode-schema` so lone UTF-16 surrogates return HTTP `400` before SQLite persistence and idempotent replay remains exact. |
| **EG-02** | P2 | `packages/opencorvus/src/cli/execution/run.ts` | Always pass `{ persistRegistration: false }` to `withTarget(...)` in `cli/execution/run.ts` so failed local `run`/`exec` preflight (`--model`, `--file`, `--image`, `--command`) never leaves an empty ghost project row; valid submissions register durably when creating/provisioning/forking the session. |
| **EG-03** | P2 | `packages/opencorvus/src/skill/manager-bundles.ts` | Validate well-formed Unicode (`isWellFormedUnicode`, `LONE_SURROGATE_MESSAGE`) on text skill import fields (`content`, `path`, `filename`, `sourceName`) in `ImportBundleFile` & `ImportFileInput` before `TextEncoder.encode`, leaving base64 binary fields byte-oriented. |
| **EG-04** | P2 | `packages/sdk/js/src/client.ts`, `packages/sdk/js/script/build.ts` | Extract non-Latin1 `x-opencorvus-directory` from raw client default `headers` (`createOpenCorvusClient`) and per-call `options.headers` (record or tuple array, plus typed `params.headers`) into `?directory=` BEFORE `Headers` construction in generated client `buildClientParams` / `mergeHeaders`, preserving explicit query precedence, case-insensitivity, well-formed Unicode validation, and route directory policy. |
| **EG-05** | P3 | `packages/opencorvus/src/acp/agent.ts`, `packages/opencorvus/src/acp/session.ts` | Replace `requireMutable?: boolean` with `mutableOperation?: AcpMutableOperation` (`"session.prompt" | "session.fork" | "session.set_mode" | "session.set_config_option"`), keep session authority validation on `"session.prompt"` (or `"session.fork"`), and report the actual requested operation in `ArchivedSessionMutationError` error data. |

### Phase 2 — Overlay UI & Interaction Remediation (5 Findings, ZERO `i18n/*.json` edits)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **EH-01** | P1 | `packages/overlay/src/styles/surfaces/automations.02-runs-temporal.css` | Constrain `.automation-clock-popover` to `max-block-size: calc(var(--kb-popper-content-available-height, 100vh) - var(--ui-gap-lg))` with `grid-template-rows: auto minmax(0, 1fr) auto; overflow: hidden;` and shrinkable `.automation-clock-choices` / `.automation-clock-column` / `.automation-clock-listbox` (`min-block-size: 0; max-height: min(calc(180px * var(--ui-scale)), 100%)`) so the Apply button always stays inside the viewport. |
| **EH-02** | P2 | `packages/overlay/src/components/settings/ScheduledCalendarField.tsx`, `packages/overlay/src/styles/surfaces/automations.02-runs-temporal.css` | Pass `positioning: { fitViewport: true, overflowPadding: 12 }` to `datePicker.machine`, wrap the calendar table in `.automation-calendar-grid-scroll`, make `.automation-calendar-positioner` / `.automation-calendar-popover` a bounded flex column (`max-block-size: 100%; overflow: hidden`) with fixed navigation and vertically scrollable day grid, and scroll the focused day into view on keyboard navigation/month change. |
| **EH-03** | P2 | `packages/overlay/src/styles/surfaces/workspace.06-overflow-launcher.css`, `packages/overlay/src/styles/surfaces/workspace.08-split-controls.css` | Lay out `.right-dock-overflow-menu.right-dock-menu.oc-menu` as a bounded flex column (`display: flex; flex-direction: column; overflow: hidden`) with fixed-size filter/heading/separator/footer siblings around a single shrinkable scrolling `.right-dock-overflow-list` (`flex: 1 1 auto; min-block-size: 0; overflow-y: auto`), eliminating double scrolling and filter/footer clipping. |
| **EH-04** | P2 | `packages/overlay/src/styles/surfaces/changes.01-toolbar-commit.css` | Under `@container file-review (max-width: 420px)` (or `.changes-panel-toolbar .oc-segmented` bounded to `max-width: 100%; flex-wrap: wrap;`), allow the Review scope segmented control to wrap whole options cleanly at narrow split widths without clipping Chinese labels (`分支对比`). |
| **EH-05** | P2 | `packages/overlay/src/components/WorkspaceSearchPanel.results.tsx`, `packages/overlay/src/services/workspace-search.ts`, `packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css` | Under `@container workspace-search (max-width: 420px)`, place `.workspace-search-match__actions` in-flow below/trailing without stealing 128px from `.workspace-search-match__text` on hover/focus (keeping full preview width) AND tighten leading context dynamically in `WorkspaceSearchPanel.results.tsx` / `windowHighlightSegments` when narrow so matched and replacement spans remain 100% visible on idle, hover, and keyboard focus. |

---

## Verification Plan
1. **Strictly Positive Contract Tests**:
   - `packages/opencorvus/test/harness-round20-18381-remediation.test.ts` covering `EE-01`–`EE-03`, `EF-01`–`EF-02`, `EG-01`–`EG-03`, `EG-05`, and `packages/sdk/js/test/round20-unicode-directory-headers.test.ts` covering `EG-04` (all 4 header input forms against live server!).
   - Re-run directly affected existing tests (`packages/opencorvus` + `packages/sdk/js`).
2. **Overlay Build & Static Gates**:
   - `bun run --cwd packages/overlay check:css-tokens`, `bun run --cwd packages/overlay typecheck`, `bun run --cwd packages/overlay build`.
3. **Visible Headed Chromium GUI Verification (`headless: false`, Port `18385`, Node.js Playwright)**:
   - Drive rebuilt `packages/overlay/dist-vite` via `opencorvus serve --hostname 127.0.0.1 --port 18385 --no-mdns` across BOTH `en-US` Light and `zh-CN` Dark (`1024×768` `160%`, `1280×720` `160%`, `1440×900` `100%`), proving ALL 5 `EH-01`–`EH-05` fixes with measured DOM metrics and manual `read_file` visual inspection of EVERY captured PNG screenshot!
4. **Derived Artifact Sync, Full Pre-Push Gates & Push**:
   - Sync `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/*`, `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` cleanly from committed `HEAD`, pass `api:routes-check`, `docs:check`, `check:architecture-index`, `check:module-topology`, `check:css-tokens`, `turbo typecheck`, populate Execution Ledger + README indexes, merge `origin/main`, and push through FULL `.husky/pre-push` (preserving all unrelated dirty/staged files!).

---

## Execution Ledger

### 1. Atomic Commits (Primary Workspace `D:\myhexin-local\opencorvus`, Branch `main`)
- **`e54bea6a7`** *(shared workspace wave commit)*: carried initial `EG-01` (`nonBlankUnicodeString` / `recurrenceField` well-formed Unicode) and `EG-05` (`AcpMutableOperation` on `setSessionMode` / `setSessionConfigOption`) hunks in `scheduler/automation/commands.ts`, `acp/session.ts`, and `acp/agent.ts`.
- **`7118e09d0`** `fix(opencorvus): resolve Round 20 backend/CLI/ACP harness root causes (EE-01..EE-03, EF-01..EF-02, EG-01..EG-03, EG-05)`:
  - `EE-01`: `session/retention-read.ts`, `session/wake-hub.ts`, `server/routes/session/events.ts` (project-generation session existence check + committed `GlobalBus` `project.deleted` wakeup terminating both `/session/:id/events` and `/session/:id/native-control-events`).
  - `EE-02`: `server/sse.ts`, `server/server.ts` (active SSE registry, non-cancelling graceful `drainActiveSSEStreams(1_500)` + bounded `originalStop(false)` grace window flushing RFC 9112 `0\r\n\r\n` chunk terminators and gzip `Z_FINISH` trailers).
  - `EE-03`: `config/candidate-error.ts`, `provider/provider-declarations.ts`, `provider/provider-catalog.ts`, `config/model-reference-validation.ts`, `server/error-handler.ts`, `server/openapi.ts` (`PluginInitializationUnavailableError` mapped to HTTP `503` and published on all project-scoped OpenAPI routes; protocol-issue narrowing in `provider-catalog.ts` and `cli/execution/run.ts`).
  - `EF-01`: `project/project.ts` (`persisted: Boolean(currentRow) && !needsRegistration` so `Instance.ensureRegistered()` durably persists newly discovered linked Git worktree sandboxes into `project.sandboxes`).
  - `EF-02`: `session/provider-activity-facts.ts` (bounded `maxInterruptedAttempts = event.outcome === "done" ? Math.max(0, totalAttempts - 1) : totalAttempts` so normally completed unmetered streams record `0` `failed` rows while genuinely failed retries remain accurately recorded).
  - `EG-01`: `scheduler/automation/commands.ts` (`AutomationRequestID` well-formed Unicode refinement completing `EG-01` coverage alongside `e54bea6a7`).
  - `EG-02`: `cli/execution/run.ts` (unconditional `{ persistRegistration: false }` on `withTarget(...)` so failed local CLI `run`/`exec` preflight creates `0` ghost projects).
  - `EG-03`: `skill/manager-bundles.ts` (well-formed Unicode validation on text skill import fields before `TextEncoder.encode`, leaving base64 binary fields byte-oriented).
  - `EG-05`: `acp/agent-prompt.ts`, `acp/agent.ts` (unified `AcpPromptAgent.loadPrimarySurface` and `Agent.loadPrimarySurface` on `options?: { mutableOperation?: AcpMutableOperation }` with `{ mutableOperation: "session.prompt" }`).
  - Positive contract test suite: `packages/opencorvus/test/harness-round20-18381-remediation.test.ts` (9/9 passing).
- **`77392c21d`** `fix(sdk): hoist Unicode x-opencorvus-directory headers across all input forms (EG-04)`:
  - `packages/sdk/js/script/build.ts`, `packages/sdk/js/src/gen/client/utils.gen.ts`, `packages/sdk/js/src/client.ts` (`unicodeDirectoryHeaders` `WeakMap<Headers, string>` + `getUnicodeDirectoryHeader` hoisting non-Latin1 `x-opencorvus-directory` across typed params, per-call record/tuple `options.headers`, and client default `headers`, preserving explicit query precedence, `null` deletion, ASCII override, well-formed Unicode validation, and global-route non-pollution).
  - Positive contract test suite: `packages/sdk/js/test/round20-unicode-directory-headers.test.ts` (3/3 passing).
- **`1fabc2e88`** `fix(overlay): resolve Round 20 picker bounds, single-scroll overflow menu, narrow review toolbar, and search preview visibility (EH-01..EH-05)`:
  - `EH-01` / `EH-02`: `packages/overlay/src/components/settings/ScheduledCalendarField.tsx`, `packages/overlay/src/styles/surfaces/automations.02-runs-temporal.css` (viewport-bounded clock popover with shrinkable listboxes; Zag datePicker `fitViewport: true, overflowPadding: 12` with fixed navigation, `.automation-calendar-grid-scroll`, and focused/selected day scroll reveal).
  - `EH-03`: `packages/overlay/src/styles/surfaces/workspace.06-overflow-launcher.css`, `packages/overlay/src/styles/surfaces/workspace.08-split-controls.css` (bounded flex-column overflow menu with single shrinkable `.right-dock-overflow-list` keeping filter & `Close saved tabs` footer pinned and unclipped).
  - `EH-04`: `packages/overlay/src/styles/surfaces/changes.01-toolbar-commit.css` (`@container file-review (max-width: 440px)` segmented-control wrapping plus shrinkable `.changes-panel-toolbar__trailing` / `.changes-panel-branch-pill` achieving `toolbarScrollW === toolbarClientW === 333` at minimum split width).
  - `EH-05`: `packages/overlay/src/services/workspace-search.ts`, `packages/overlay/src/components/WorkspaceSearchPanel.results.tsx`, `packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css`, `packages/overlay/test/workspace-search-service.test.ts` (`leadingMatchContextBudget` + `ResizeObserver`/`MutationObserver` text capacity measurement + `@container workspace-search (max-width: 34em)` in-flow action row beneath full-width match text on hover/focus).
- **`b9c17d4eb`** `chore(sdk,docs): sync openapi.json and bilingual API reference for Round 20 EE-03`:
  - Regenerated cleanly from committed `HEAD` snapshot (`1fabc2e88`) via `withSourceSnapshot` without absorbing any dirty working-tree routes; preserved concurrent dirty `openapi.json` hunks cleanly via 3-way merge.

### 2. Verification Evidence
- **Strictly Positive Contract Tests (`bun test --timeout 90000`)**: **31/31 pass, 0 fail, 138 `expect()` calls**:
  - `packages/opencorvus/test/harness-round20-18381-remediation.test.ts`: 9/9 pass (`EE-01`–`EE-03`, `EF-01`–`EF-02`, `EG-01`–`EG-03`, `EG-05`).
  - `packages/sdk/js/test/round20-unicode-directory-headers.test.ts`: 3/3 pass (`EG-04`).
  - `packages/overlay/test/workspace-search-service.test.ts`: 19/19 pass (`EH-05` dynamic leading context budget + UTF-8 windowing).
- **Static & Architecture Gates**:
  - `bun run --cwd packages/overlay check:css-tokens`: PASS (`15,703` references across 2 documents, 296 tokens, 138 stylesheets, 996 TS/TSX files).
  - `bun run --cwd packages/overlay typecheck` & `bun run --cwd packages/overlay build`: PASS (`check:renderer-surface` passed).
  - `bun run --cwd packages/sdk/js typecheck`: PASS.
  - `bun run --cwd packages/opencorvus typecheck`: PASS.
  - `bun run check:module-topology`: PASS (`static cycles 0`, `server cycles including literal imports 0`, `11 clean imports passed`).
  - `bun run api:routes-check -- --treeish HEAD`: PASS (`7 rules and route inventory clean across 73 files, 14 streams`).
  - `bun run docs:check -- --treeish HEAD`: PASS (`487 ops, 29 groups`).
  - `bun run check:architecture-index`: PASS (`21 current documents indexed, 100 local Markdown targets verified`).
- **Visible Headed Chromium GUI Verification (`headless: false`, Node.js Playwright, `http://127.0.0.1:18385/ui`, rebuilt `packages/overlay/dist-vite`)**:
  - All 13 verification screenshots captured under `scratch/r20-18381/verify-gui/shots/` and manually inspected via `read_file`:
    - `EH-01` (`eh01-clock-zh-dark-160.png`, `eh01-clock-en-light-160.png`, `1024×768` `160%`): popover `height=347px`, Apply button (`使用此时间` / `Use this time`) `bottom=361.3px <= 768px`, clickable and applies time cleanly.
    - `EH-02` (`eh02-calendar-{top,bottom}-{zh-dark,en-light}-160.png`, `1024×768` `160%`): popover `height=361–362px`, `bottom=374px <= 768px`, header fixed, grid scrolls cleanly to Day `31` (`bottom=354.5px <= 374px`).
    - `EH-03` (`eh03-overflow-{before,after}-{en-light,zh-dark}-160.png`, `1280×720` `160%`, 11 open tabs with saved `forecast.ts`): `menuClientH=573 === menuScrollH=573`, `menuScrollTop=0` before & after 650+370px wheel; inner `.right-dock-overflow-list` (`386/528`) scrolls cleanly while filter (`top=128.3`) and `Close saved tabs (1)` / `关闭已保存标签页 (1)` footer (`bottom=682.5 <= 692.8`) stay 100% pinned and unclipped.
    - `EH-04` (`eh04-review-zh-dark-160.png`, `1280×720` `160%`, minimum `352px` split): `会话变更 / Git 工作区 / 分支对比` wraps cleanly across two rows with zero clipping of “比”, and shrinkable `.changes-panel-branch-pill` + refresh icon achieve exact `toolbarClientW=333 === toolbarScrollW=333`.
    - `EH-05` (`eh05-{idle,hover,focus-match,focus-action}-en-light-160.png`, `1280×720` `160%`, minimum `352px` split): `textContent="…const forecast = (x: number) => Math.round(x * 2.14)"`, `textRect.width=253.3px` unchanged across idle/hover/focus/Tab-to-action, `<del>forecast</del>` (`right=597.8 <= textRight=686.3`) 100% visible, and action buttons (`Open to side`, `Quote`, `Dismiss`) render cleanly in-flow below on hover/focus.
    - `sanity-1440x900-en-light-100.png`: standard desktop `1440×900` `100%` sanity verified crisp with 0 page errors.
  - Clean `POST /shutdown` (`200`), confirmed **0 TCP listeners** on ports `18381`–`18385`.
- **Dirty Watchlist & Shared Workspace Safety**: Zero edits to all 5 watchlisted files (`matrix.ts`, `experimental.ts`, `vcs.ts`, `en-US.json`, `zh-CN.json`) and `.json`; all concurrent uncommitted edits preserved intact.
