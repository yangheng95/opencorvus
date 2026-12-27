# Round 15 (Ports 18331–18335) — Astra Real-Machine Harness Audit & Optimization (Slices BI–BL)

- **Date**: 2026-12-27
- **Baseline Commit**: `e575535c6` (Round 14 archive); live `HEAD` at implementation start: `7ea53ae63` (concurrent Round 14 Wave 137 commit touching unrelated dirty files only)
- **Isolated Audit Ports**: `18331` (Slice BI), `18332` (Slice BJ), `18333` (Slice BK), `18334` (Slice BL visible GUI); **Verification Port**: `18335` (visible headed Chromium)
- **Status**: Completed — **36/36 `[CLEAN]`** findings remediated (`2 P1`, `16 P2`, `18 P3`), **344/344** focused positive contract tests PASS, **7/7** monorepo static/architecture gates PASS, **22/22** visible headed Chromium checks PASS (`en-US` Light + `zh-CN` Dark), **26/26** PNG screenshots manually visually verified, OpenAPI / JS SDK / bilingual API docs synced from `HEAD` (`api:routes-check` & `docs:check` PASS).

---

## Recall

### 1. User Original Request
> “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### 2. Hard Constraints (`AGENTS.md`)
- **Plan-first**: Persist this spec with `Recall` before editing any source file; re-read `Recall` after any compaction.
- **Horizontal shared-mechanism audit**: Any scheduling, queue, wakeup, recovery, concurrency, or terminal-state defect (`BI-01`, `BI-02`, `BI-07`, `BJ-01`) must be audited across all sibling entry points, execution occurrences, normal/terminal paths, retries, and multi-project isolation before editing.
- **Single source of truth**: Fix root causes directly; zero fallbacks, zero compatibility shims, zero dual read/write paths, zero host-side LLM (Large Language Model) gates, and never rewrite delivered OCV2 migrations (`v1`–`v32`).
- **Strictly positive contract tests only**: Add focused positive contract tests for every non-UI (User Interface) fix; zero negative tests asserting "does not happen / not called / absent"; update stale tests touched by current contracts (e.g., `packages/opencorvus/test/lsp/lsp-routes.test.ts`); zero UI automated tests.
- **Visible GUI verification**: Verify every UI fix (`BL-01`–`BL-05`) in visible headed Chromium (`headless: false`, Node.js Playwright) served by `opencorvus serve --hostname 127.0.0.1 --port 18335 --no-mdns` across `en-US` Light and `zh-CN` Dark desktop viewports, manually inspecting every captured PNG screenshot via `read_file`.
- **Workspace & Git safety**: Preserve all 60 pre-existing dirty sibling files and untracked artifacts; commit exact paths via `git commit --only -- <exact-paths>`; sync derived OpenAPI / SDK (Software Development Kit) / bilingual API docs strictly from committed `HEAD`; push via full `.husky/pre-push` (never `--no-verify`).

### 3. Audit Inputs & Live Verification Evidence
Four parallel read-only Astra (Codex CLI `0.177.0`, model `gpt-6.3-astra`) real-machine audits completed with **0 repository edits** and **0 lingering listeners** on ports `18331`–`18334`:
- **Slice BI** (`scratch/r15-harness/bi/BI-audit.md`, port `18331`, 668 captured HTTP/SSE/SQLite/concurrency/cold-restart probes): **8 `[CLEAN]` findings** (`1 P1`, `4 P2`, `3 P3`).
- **Slice BJ** (`scratch/r15-harness/bj/BJ-audit.md`, port `18332`, 197 HTTP probes + live SQLite + OpenAPI): **12 `[CLEAN]` findings** (`1 P1`, `3 P2`, `8 P3`).
- **Slice BK** (`scratch/r15-harness/bk/BK-audit.md`, port `18333`, 241 HTTP probes + live Git/worktree/LSP/package probes): **11 `[CLEAN]` findings** (`0 P1`, `6 P2`, `5 P3`).
- **Slice BL** (`scratch/r15-harness/bl/BL-audit.md`, port `18334`, visible Node.js Playwright Chromium `headless: false`, 1,715 HTTP responses, 319 screenshots across `en-US` Light & `zh-CN` Dark at `1024×768`, `1280×720`, `1440×900`): **5 `[CLEAN]` findings** (`0 P1`, `3 P2`, `2 P3`).

All **36 `[CLEAN]` findings** (`2 P1`, `16 P2`, `18 P3`) were independently verified against live `HEAD` (`7ea53ae63`) source files and cross-checked against live `git status --porcelain` (60 unrelated dirty sibling files): **0/36 target files overlap with any dirty sibling file**.

### 4. Horizontal Shared-Mechanism Audits Completed
1. **Retention / Archive / Restore Concurrency (`BI-01`)**:
   - Audited `session/index.ts` (`Session.setArchived` — synchronous inside `Database.immediateTransaction`, re-reads `existing`, preserves `time_archived` on repeat), `mission/retention.ts` (`commitMissionArchiveRetention` — checks exact `expectedClosureEventID`, re-reads `currentRow` inside `Database.immediateTransaction`, idempotent), and `task-api/retention.ts` (`setTaskArchived`, `deleteTask`).
   - Confirmed `task-api/retention.ts:168-248` is the unique vulnerable path: `setTaskArchived` reads `task.time_archived` before async stop/settlement/worktree release without per-task serialization, then discards the refreshed row inside `Database.immediateTransaction` and calls `setEngineTaskArchived` (`engine/task.ts:72-79`), which fails with `TaskExecutionIneligibleError` (HTTP 500) on duplicate archive and lets an older delayed archive overwrite a newer successful restore.
2. **Task Creation Claim Concurrency (`BI-02`)**:
   - Audited `task-api/creation.ts` (`createTaskInExecutionDirectory`, `createTaskInner`), `task-api/global-task-service.ts`, `tool/panel/tasks.ts`, `engine/task-execution-capsule-binding.ts`, `engine/pipeline.ts`, and `mission/session.ts`.
   - Confirmed `mission/session.ts` resolves concurrent drafts cheaply under writer lock, whereas `task-api/creation.ts` only checks committed claims before running full project prep, checkpoint lease, Git lock, and root Session insert — causing concurrent retries to stall up to 164s and time out. Also confirmed `createTaskInner` called `requestAcceptedTaskReconciliation(replay)` inside `Worktree.withSandboxAdmission` instead of returning `replay` to the outer owner.
3. **Task Cancellation Accounting in Control-Plane Driver (`BI-07`)**:
   - Audited `engine/task-root-fact-store.ts`, `engine/cancellation-projection.ts`, `engine/task-root-ingress-scan.ts`, `engine/task-control-driver.ts`, and `orchestrator/agent-wake-failure.ts`.
   - Confirmed child agent wakes (`agent-wake-failure.ts:52-57`) already distinguish `ExecutionCancellationError`, whereas `task-root-ingress-scan.ts` lets an expected authorized cancellation (`source=task.archive` / `task.cancel`) propagate out of `activate()` into `task-control-driver.ts`, charging `failures=1` + backoff.
4. **Recurrence Parsing & Schedule Admission (`BJ-01`, `BJ-09`)**:
   - Audited `scheduler/recurrence.ts`, `scheduler/automation/commands.ts`, `scheduler/automation/poll.ts`, `scheduler/automation/claim.ts`, `scheduler/automation/recurring.ts`, `scheduler/automation/failure.ts`, `scheduler/schedule-operation.ts`, and `scheduler/schedule-replay.ts`.
   - Confirmed the defect is concentrated in `Recurrence.parseRaw` (`scheduler/recurrence.ts`): it fails to allowlist RFC 5545 rule parts (letting `rrule` 2.8.1 interpret inline `DTSTART=` / `TZID=` inside `RRULE`/`EXRULE` and silently override the validated top-level `DTSTART`) and fails to canonicalize property/date casing before `rrulestr` (causing lowercase `dtstart` to fail with a bogus `Invalid UNTIL value` error). All create/update/global/session/multi-project paths share `Recurrence.parseRaw`.

---

## Phased Remediation Matrix (36/36 `[CLEAN]` Findings)

### Phase 1 — Shared Utility & Transport Protocol Packages (`packages/util`, `packages/sdk/js`, `packages/transport-protocol`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BI-04** (core) | P2 | `packages/util/src/unicode-search.ts` | Bound final UTF-8 byte length of `unicodeCaseInsensitiveGlob` at `MAX_SQLITE_GLOB_PATTERN_BYTES = 50_000` (pure runtime-agnostic UTF-8 byte counter), throwing typed `SearchPatternTooComplexError`. |
| **BK-04** | P2 | `packages/util/src/project-path.ts`, `packages/util/package.json`, `packages/sdk/js/src/project-path.ts`, `packages/transport-protocol/src/artifact-space.ts` | Move pure-JS (no `node:path`) canonical `isCanonicalProjectRelativePath` + `PROJECT_RELATIVE_PATH_CONTRACT` into `@opencorvus-ai/util/project-path`; reuse directly from `@opencorvus-ai/sdk/src/project-path.ts` and `@opencorvus-ai/transport-protocol/src/artifact-space.ts` (rejecting NFD and leading spaces identically). |
| **BK-09** | P3 | `packages/transport-protocol/src/native/preview.ts`, `packages/opencorvus/src/browser-preview/url-identity.ts` | Reject `url.port === "0"` in `isHttpBrowserPreviewUrl` (`transport-protocol`), and validate normalized destinations in `canonicalBrowserPreviewUrl` through `isHttpBrowserPreviewUrl`. |

### Phase 2 — Core Engine, Retention, Scheduler, Memory, Hooks, LSP, Worktree & HTTP Routes (`packages/opencorvus`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BI-01** | P1 | `src/task-api/retention.ts`, `src/engine/task.ts` | Add per-`(dbPath, projectID, taskID)` retention admission serializer covering `setTaskArchived` and `deleteTask` (joining identical in-flight `setTaskArchived` requests). Re-read live task inside serialized lane AND inside final `Database.immediateTransaction`, preserving existing `time_archived` idempotently (no `TaskExecutionIneligibleError` 500, no duplicate `Task archived` event, and no out-of-order late archive overwriting a later restore). Make `setEngineTaskArchived` report `{ changed: boolean }` and only fail if task is deleted/missing. |
| **BI-02** | P2 | `src/task-api/creation.ts` | Add per-`(dbPath, projectID, claimKey)` in-process pending-claim coordinator before `prepareProject` / `prepareTaskProcessBinding` / `Session.prepareRootNext`; every waiter still re-evaluates `resolveTaskCreationClaims` (preserving fingerprint/tool/channel/tombstone checks) and DB unique index remains cross-process authority. Return `replay` from `createTaskInner` so outer `createTaskInExecutionDirectory` owns post-lock `requestAcceptedTaskReconciliation`. |
| **BI-03** | P2 | `src/continuous-goal/schema.ts`, `src/server/routes/continuous-goal.ts` | Export `ContinuousGoalOwnerID = nonBlankToken("ownerID")` from `schema.ts` and reuse in `OwnerParams` on GET/POST/PATCH so whitespace-only or >200-char `ownerID` returns field-level 400. |
| **BI-04** (HTTP) | P2 | `src/server/error-handler.ts`, `src/session/session-queries.ts`, `src/mission/session.ts`, `src/work-ledger/projection.ts` | Map `SearchPatternTooComplexError` to standard HTTP 400 `badRequestBody` in `error-handler.ts` and evaluate normalized search patterns (including fork variants) before querying, even on empty pages. |
| **BI-05** | P2 | `src/server/query-schema.ts`, `src/server/routes/work-ledger.ts`, `src/session/directory-filter.ts`, `src/work-ledger/projection.ts` | Introduce one shared `HttpOptionalDirectoryQuery` schema: omitted or `""` -> `undefined`; supplied whitespace-only -> 400; supplied non-blank -> trimmed consistently across `/work-ledger`, `/work-ledger/archive`, `/session`, `/mission`, and global `/task`. Trim consistently in `sessionDirectoryFilterCondition`. |
| **BI-06** | P3 | `src/engine/store.ts`, `src/engine/mailbox.ts`, `src/session/session-queries.ts`, `src/mission/session.ts` | Trim surrounding whitespace once and use `unicodeSimpleCaseFold` from `@opencorvus-ai/util/unicode-search` for in-memory searches in `engine/store.ts` and `engine/mailbox.ts`, matching SQLite `unicodeCaseInsensitiveGlob` on Greek sigma and accented characters. |
| **BI-07** | P3 | `src/engine/task-root-ingress-scan.ts` | In `activate()`, after releasing activation lease and settling reservation, reconcile `ExecutionCancellationError` against persisted pending/settled stop wave for the task (matching `causationEventID`/task); treat authorized task stop as clean cancellation (`{ activated: false, cancelled: true }`) routed to stop reconciliation rather than a driver fault with backoff. |
| **BI-08** | P3 | `src/session/index.ts` | Defer `log.info("created", result)` inside `Database.effect(...)` in `persistPreparedNextInTransaction` so rolled-back root sessions never emit phantom creation logs. |
| **BJ-01** & **BJ-09** | P1 / P3 | `src/scheduler/recurrence.ts` | Allowlist exact RFC 5545 `RRULE`/`EXRULE` part names before `rrulestr` (rejecting inline `DTSTART=`/`TZID=` with 400 `InvalidAutomationRecurrenceError`). Canonicalize property names (`DTSTART`/`RDATE`/`EXDATE`/`RRULE`/`EXRULE`), `TZID=` parameter keyword (preserving IANA timezone casing), and `T`/`Z` date markers once; validate `RDATE`/`EXDATE` timezones; attribute date errors to the actual property name. |
| **BJ-02**, **BJ-03**, **BJ-05** | P2 / P2 / P3 | `src/memory/index.ts`, `src/tool/memory.ts` | Guard all semantic metadata/content/key inputs with `isWellFormedUnicode` (throwing `InvalidContentError`/`InvalidKeyError` on lone surrogates). Apply `sanitizeMemoryText` once to semantic titles & bodies before chunking across `createFile`, `writeFile`, and `writeChunks`; return persisted sanitized `file.title` from `tool/memory.ts`. Export `MEMORY_KEY_MAX_CODE_UNITS = 120`, report clipping from `normalizeKey`, describe the 120-code-unit limit & replacement contract in `tool/memory.ts`, and reject clipped overwrites of existing records from `tool/memory.ts` with `InvalidKeyError` (`invalid_memory_key`) while preserving direct `Memory.writeFile` and ordinary case/spacing alias contracts. |
| **BJ-04** | P2 | `src/hooks/matcher.ts`, `src/hooks/execution.ts`, `src/hooks/index.ts` | Reject hook entries specifying both `command` and `url` (or contradicting explicit `type`), export `resolveDeclarativeHookKind(entry)`, and reuse it across `hooks/execution.ts` and `hooks/index.ts`. |
| **BJ-06** & **BJ-07** | P3 | `src/memory/types.ts`, `src/server/routes/panel.ts` | Export shared `MemoryFileSchema` and `MemorySearchResultSchema` (including `projectId`, `timeCreated`, optional `excerpt`, `textCoverage`) from `memory/types.ts` and reuse across all 3 panel memory routes. Bound panel search `content` via `Memory.searchPreview(result, 1200)` with `passageExcerpts: true`, keeping full reads on `GET /panel/knowledge/memory/:id`. |
| **BJ-08** | P3 | `src/quicknote/text-processor.ts` | Reject embedded NUL (`\u0000`) in `QuickNoteContent` with a field-specific 400 error and delegate `validateContent` directly to `QuickNoteContent.safeParse`. |
| **BJ-10** | P3 | `src/interactive-artifact/schema-base.ts` | Document `columns[].dataType` as a presentation/formatting hint and `rows` as preserving arbitrary `JsonScalar` values (including mixed scalars and `null`). |
| **BJ-11** | P3 | `src/server/routes/attachment.ts` | Declare optional `directory` query parameter and optional `x-opencorvus-directory` header parameter on both `GET /attachment/:projectID/:name` and `GET /attachment/:projectID/:name/reference`. |
| **BJ-12** | P3 | `src/acp/agent-content.ts` | Map `"websearch"` to `"search"` in `toToolKind`. |
| **BK-01** | P2 | `src/worktree/project-api.ts`, `src/server/routes/project.ts` | Check `assertWorkspaceOwnership` for present managed worktrees (matching the `missing` branch) before setting `removable = true`, and include `"WorkspaceLifecycleIdentityConflictError"` in the 409 response union on `POST /project/worktree/remove`. |
| **BK-02** | P2 | `src/file/replace-plan.ts`, `src/server/routes/file.ts` | Share one `resolveScopedSearchPath` helper representing project root (`entry.path === ""`) as unscoped `undefined` before building target comparison keys. |
| **BK-03**, **BK-05**, **BK-10**, **BK-11** | P2 / P2 / P3 / P2 | `src/lsp/typescript-service.ts`, `src/lsp/manager.ts`, `src/server/routes/lsp.ts`, `test/lsp/lsp-routes.test.ts` | (1) Decode UTF-8 disk files with `{ ignoreBOM: true }` matching `file/read.ts` so disk and editor buffer snapshots share identical line-1 coordinates under BOM; also track `.gitignore` version so config reload reflects `.gitignore` changes. (2) Count full error/warning severities BEFORE slicing diagnostics to `maxDiagnostics`, exposing `totalErrors`, `totalWarnings`, `truncated`. (3) Normalize Windows relative `\` and benign `./` spellings once in `editorFile` (still rejecting drive roots, UNC/absolute paths, `..`, `.git`, NUL) and return canonical slash-separated `file`. (4) Expose explicit `status: "ok" | "unavailable" | "disabled"` on `/lsp/diagnostics` and `skippedFiles` + `incomplete` on `/lsp/problems`. Update stale assertions in `test/lsp/lsp-routes.test.ts`. |
| **BK-06** | P3 | `src/worktree/create.ts` | Replace stale bootstrap-commit error message with an explicit unborn-`HEAD` precondition asking for an initial commit; keep project open free of automatic commits. |
| **BK-07** | P3 | `src/server/routes/squad-route-contracts.ts` | Use `ExpertSquadIDSchema` on `ExportInput`, `InstallPayloadInput`, `UpdateInput`, and `UninstallInput`. |
| **BK-08** | P3 | `src/server/routes/browser.ts` | Replace loose `BrowserScope` with strict `OperatorScope` on `/sessions`, `/takeover`, `/return`, and `/stream`. |

### Phase 3 — Overlay UI Remediation (`packages/overlay`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BL-01** | P2 | `src/components/ui/RailNoticeCard.tsx`, `src/styles/surfaces/conn-banner.css`, `src/styles/surfaces/work-ledger.css`, `src/styles/surfaces/sidebar.css` | Measure `.rail-notice-tray` actual rendered height via `ResizeObserver` into `--rail-notice-tray-clearance` on `:root`; apply expanded-rail clearance + `scroll-padding-bottom` to `.work-ledger` and `.mailbox-panel__body`; allow `.work-ledger` to own vertical scroll when constrained while giving `.work-ledger-projects-scroll` a minimum usable height so Settings, toolbar actions, and Projects scroll completely above the tray and always win center hit-tests at 160% zoom (`1024×768` & `1280×720`). |
| **BL-02** | P2 | `src/styles/surfaces/settings.01-primitives.css`, `src/styles/surfaces/settings.06-navigation-layout.css` | Allow `.s-row:not([data-value-row="true"])` to wrap (`flex-wrap: wrap`) with a readable font-relative `.s-row-main` floor (`flex: 1 1 min(100%, 16rem); min-width: min(100%, 14rem)`) and `.s-row-actions { margin-inline-start: auto; }` so badges/actions wrap cleanly onto their own row instead of crushing titles/descriptions into 8px vertical letters. |
| **BL-03** | P2 | `src/components/QuickOpenDialog.tsx` | When the focused Retry button is activated, immediately move focus to `controller.inputRef` before `errorDetails()` unmounts on recovery, preserving query & selection so `Enter` opens the selected file without dropping focus to `body`. |
| **BL-04** | P3 | `src/components/WorkspaceHtmlPreview.tsx` | On ordinary HTML preview readiness (`returnEntry !== target`), if focus is stranded on `document.body` and `props.claimReturnFocus(frame)` succeeds, focus the iframe without posting `"returnToLink"`. |
| **BL-05** | P3 | `src/components/FileExplorerPanel.listing.ts`, `src/components/quick-open-controller.ts`, `src/components/mission-create-model.tsx` | Unify workspace display label on `projectLedgerDisplayName` using `workLedgerProject(directory)?.title` and `t("work_ledger.implicit_project_row")` across Explorer, Quick Open (keeping full path in tooltip), and Mission Create (matching Sidebar `"Workspace <suffix>"` / `"工作区 <suffix>"` without touching dirty `i18n/*.json`). |

---

## Verification Plan
1. **Positive Contract Tests**:
   - `packages/util`: positive tests for `unicodeCaseInsensitiveGlob` byte cap (`BI-04`) and `isCanonicalProjectRelativePath` (`BK-04`).
   - `packages/opencorvus/test/harness-round15-18331-remediation.test.ts`: focused positive contract tests covering EVERY backend/shared finding (`BI-01`–`BI-08`, `BJ-01`–`BJ-12`, `BK-01`–`BK-11`), plus updated `test/lsp/lsp-routes.test.ts` and targeted regression suites (`test/memory/stable-key-contract.test.ts`, `test/scheduler/`, `test/hooks/`, `test/quicknote/`, `test/worktree/`, `test/session-directory-filter.test.ts`).
2. **Static & Monorepo Gates**:
   - `turbo run typecheck` (or per-package `typecheck` + full `.husky/pre-push`), `check:sdk-imports`, `check:ai-runtime`, `check:database-migrations`, `check:expert-squad-types`, `check:package-topology`, `check:module-topology`, `check:dead-code`, and Overlay `build`, `check:renderer-surface`, `check:i18n`, `check:css-tokens`.
3. **Visible Headed Chromium Visual Verification (Port `18335`)**:
   - Chain `bun run --cwd packages/overlay build && node scratch/r15-harness/verify-r15-gui.mjs` in a single command (logging `X-Opencorvus-Overlay-Ui-Assets` / `X-Opencorvus-Overlay-Ui-Identity`), launching visible `chromium.launch({ headless: false })` against `opencorvus serve --hostname 127.0.0.1 --port 18335 --no-mdns`.
   - Verify `BL-01`–`BL-05` across `en-US` Light and `zh-CN` Dark (`1024×768`, `1280×720`, `1440×900`) with 0 console errors, 0 page errors, 0 HTTP >= 400 errors, and manually inspect EVERY captured PNG screenshot via `read_file`.
4. **HEAD-Snapshot Sync, Archival & Push**:
   - Exact-path commits per package (`git commit --only`), sync OpenAPI/SDK/bilingual `api.mdx`/website-boundary from committed `HEAD` via `withSourceSnapshot(["--treeish", "HEAD"])`, verify `api:routes-check --treeish HEAD` & `docs:check --treeish HEAD`, update Execution Ledger + `specs/README.md` + `specs/records/2026-12/README.md`, run `check:architecture-index`, merge `origin/main`, and push through full `.husky/pre-push`.

---

## Execution Ledger

### 1. Committed Code & Derived Contract Artifacts
| Commit | Scope | Summary |
|---|---|---|
| `6cdadd87b` | `packages/util`, `packages/sdk/js`, `packages/transport-protocol` | `BI-04`, `BK-04`: runtime-agnostic UTF-8 byte cap (`50_000`) + `SearchPatternTooComplexError`; single-source pure-JS `isCanonicalProjectRelativePath` in `@opencorvus-ai/util/project-path` reused by SDK and `transport-protocol`; positive tests in `packages/util/test/round15-contracts.test.ts`. |
| `315549445` | `packages/opencorvus` | `BI-01`–`BI-08`, `BJ-01`–`BJ-12`, `BK-01`–`BK-11` (39 files): per-`(dbPath, projectID, taskID)` retention lane (`task-api/retention-lane.ts`), in-process task creation claim coordinator (`task-api/creation.ts`), authorized cancellation reconciliation (`engine/task-root-ingress-scan.ts`), RFC 5545 allowlist & casing canonicalization (`scheduler/recurrence.ts`), memory unicode/sanitization/key-clipping/preview schemas, hook exclusivity, QuickNote NUL rejection, worktree ownership/unborn-HEAD, file search root path, LSP BOM/truncation/Windows-path/skipped-file status, strict squad/browser/attachment/continuous-goal route schemas, and positive contract suite (`test/harness-round15-18331-remediation.test.ts`). |
| `e590add85` | `packages/overlay` | `BL-01`–`BL-05` (9 files): `ResizeObserver` `--rail-notice-tray-clearance` in `RailNoticeCard.tsx` + `.work-ledger` scrolling (`work-ledger.css`), responsive wrapping on `.s-row` (`settings.01-primitives.css`, `settings.06-navigation-layout.css`), Quick Open Retry focus transfer (`QuickOpenDialog.tsx`), ordinary HTML preview iframe focus claim (`WorkspaceHtmlPreview.tsx`), unified `projectLedgerDisplayName` across Explorer, Quick Open, and Mission Create. |
| `d979eb66a` | `packages/sdk`, `packages/web` | Regenerated `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/sdk.gen.ts`, `packages/sdk/js/src/gen/types.gen.ts`, `packages/web/src/content/docs/reference/api.mdx`, and `packages/web/src/content/docs/zh-cn/reference/api.mdx` strictly from committed `HEAD` (`e590add85`). |
| *(Integrated in prior shared-checkout `HEAD` commits)* | `packages/opencorvus/src/lsp/{manager,typescript-service}.ts`, `packages/transport-protocol/src/native/preview.ts`, `packages/overlay/src/styles/surfaces/conn-banner.css` | Verified intact in `HEAD` (`1449bb1c8`, `0ee25f56b`, `0a2299997`, `523b7ba2b`): LSP BOM `{ ignoreBOM: true }`, `.gitignore` stamp reload, uncapped `totalErrors`/`totalWarnings`, `skippedFiles`/`incomplete`, `url.port === "0"` rejection, and `:root --rail-notice-tray-clearance` declaration + expanded-rail selectors. |

### 2. Automated Tests & Static Gates
- **Positive Contract & Regression Suites (344/344 PASS, 0 fail, 0 negative tests)**:
  - `packages/util`: **274/274 PASS** (`round15-contracts.test.ts` + full util suite).
  - `packages/opencorvus/test/harness-round15-18331-remediation.test.ts`: **7/7 PASS** (covering `BI-01`–`BK-11`).
  - `packages/opencorvus/test/lsp/lsp-routes.test.ts`: **3/3 PASS**.
  - `packages/opencorvus/test/session-directory-filter.test.ts`: **7/7 PASS**.
  - `packages/opencorvus/test/scheduler-recurrence-contract.test.ts`: **14/14 PASS**.
  - `packages/opencorvus/test/memory/stable-key-contract.test.ts`: **7/7 PASS**.
  - `packages/opencorvus/test/declarative-hooks.test.ts`: **32/32 PASS**.
- **Typechecks & Monorepo Architecture / Contract Gates (ALL PASS)**:
  - `packages/util`, `packages/transport-protocol`, `packages/sdk/js`, `packages/plugin`, `packages/opencorvus` `tsc --noEmit`: **0 errors**.
  - `check:sdk-imports`, `check:ai-runtime`, `check:database-migrations`, `check:expert-squad-types`, `check:package-topology`, `check:module-topology`, `check:dead-code` (Knip): **7/7 PASS**.
  - `packages/overlay`: `build`, `check:renderer-surface`, `check:i18n`, `check:css-tokens`: **ALL PASS**.
  - `api:routes-check -- --treeish HEAD`: **PASS** (7 rules, 73 files, 14 streams).
  - `docs:check -- --treeish HEAD`: **PASS** (483 ops, 29 groups).

### 3. Visible Headed Chromium Visual Verification (Port `18335`, `headless: false`, Node.js Playwright)
- **Served UI Identity**: `UI_HEADERS status: 200`, `uiIdentity: directory:b02910e2546e73c551589e5a57b289b38ef046e77cfe52aefe07a9b13cdca069`, `0` console errors, `0` page errors, `0` unexpected HTTP ≥ 400 responses across both passes (`ALL_VISIBLE_GUI_CHECKS_PASSED 22`).
- **Manually Inspected Screenshots (26/26 PNGs reviewed via `read_file`)**:
  | Finding | `en-US` Light Screenshots | `zh-CN` Dark Screenshots | Verified Visual Result |
  |---|---|---|---|
  | **BL-01** | `en-light-bl01-1024x768-{settings,project}.png`, `en-light-bl01-1280x720-{settings,project}.png` | `zh-dark-bl01-1024x768-{settings,project}.png`, `zh-dark-bl01-1280x720-{settings,project}.png` | At 160% zoom (`uiScale: 1.600`) with 2 stacked rail notices (`clearanceVar: 127px`, `trayRect.height: 113px`), `Settings` / `设置` and `PROJECTS` / `项目` sit completely above the tray (`hitOwnsBtn: true`, `aboveTray: true`, `scrollerClientH: 230px`). |
  | **BL-02** | `en-light-bl02-{channel,general}-160.png` | `zh-dark-bl02-{channel,general}-160.png` | At 160% zoom + 354px sidebar, Channel rows (`Slack`/`Telegram`/`Discord`) wrap cleanly (`mainWidth: 513px`, `rowHeight: 161px`, `titleHeight: 28px`) and General rows keep readable text width (`minWidth: 383px` en / `406px` zh) with right-aligned action rows below. |
  | **BL-03** | `en-light-bl03-{before-retry,after-retry,enter-opened}.png` | `zh-dark-bl03-{before-retry,after-retry,enter-opened}.png` | Clicking focused `Retry` / `重试` restores focus directly to `INPUT[role=combobox]` with `sample.ts` highlighted; pressing `Enter` closes Quick Open and opens `sample.ts` in the editor. |
  | **BL-04** | `en-light-bl04-html-focused.png` | `zh-dark-bl04-html-focused.png` | Opening `page.html` via Explorer `Enter` renders Preview (`Local R15 preview`) and moves `document.activeElement` to `IFRAME.file-editor-html-preview`. |
  | **BL-05** | `en-light-bl05-{explorer,quickopen,missions}.png` | `zh-dark-bl05-{explorer,quickopen,missions}.png` | Anonymous workspace displays identical unified label (`Workspace 874c27` / `工作区 874c27`) across Sidebar, Main Stage, Explorer, Quick Open badge, and Mission Create Project combobox with zero raw UUID leakage. |
- **Teardown Proof**: `0` active TCP listeners on ports `18331`–`18335`; `0` orphan processes.
