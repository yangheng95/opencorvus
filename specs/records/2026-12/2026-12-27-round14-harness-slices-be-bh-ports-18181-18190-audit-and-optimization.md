# Round 14 Harness Real-Machine Audit & Optimization (Slices BE–BH, Ports 18181–18190)

- **Date**: 2026-12-27
- **Branch / Base Commit**: `main` @ `68a13f863` (audits launched at `89ff27dc6`, clean-file verified at `68a13f863`)
- **Audit Mode**: 4 parallel isolated read-only Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) real-machine audits covering Backend/Runtime & CLI/MCP/ACP/HTTP (Slices BE, BF) and visible headed Chromium GUI (Slices BG, BH), followed by root-cause source remediation, strictly positive backend contract tests, and visible headed Chromium post-fix visual verification on isolated port `18185` (mock `18190`).
- **Scope**: 22 confirmed defects (`1 P1`, `7 P2`, `14 P3`) — **22/22** lie in 100% clean zero-collision files (`git status --short`) and are fixed at their architectural root causes with zero edits to foreign-dirty files.

---

## Recall

### 1. User Original Request
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. Acceptance Criteria
1. All 4 isolated read-only Astra real-machine audits (**Slices BE–BH**, ports `18181`–`18184`, mocks `18186`–`18189`) complete cleanly (`exit 0`) with zero repository writes and full teardown (`0 LISTENING` on `18181`–`18190`, `0` Round 14 audit temp directories remaining).
2. All **22/22** zero-collision confirmed defects (`BE-01..02`, `BF-01..05`, `BG-01..08`, `BH-01..07`) are fixed at their single-source-of-truth architectural root causes with zero fallbacks, zero compatibility shims, zero database schema migrations, zero edits to foreign-dirty `packages/overlay/src/i18n/{en-US,zh-CN}.json` or `packages/sdk/openapi.json`, and zero collisions with any concurrent foreign dirty file in `git status --short`.
3. Every Phase A backend/CLI fix (`BE-01..02`, `BF-01..05`) is covered by strictly positive contract tests (`packages/opencorvus/test/harness-round14-be-bf-remediation.test.ts`, zero negative-assertion tests) plus targeted existing regressions (`permission-denial-continuation`, `permission-continuation-recovery`, `permission-message-settlement`, `permission-message-retirement`, `permission-two-mode`, `cli/run-error`, `harness-round13-ba-bb-remediation`).
4. Typecheck (`packages/overlay` and `packages/opencorvus`), overlay build (`check:renderer-surface`), `check:i18n`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:architecture-index`, and `--treeish HEAD` gates (`api:routes-check`, `docs:check`, `module-topology`, `check:release-mutation-topology`) pass cleanly.
5. Every Phase B Overlay UI fix (`BG-01..08`, `BH-01..07`) is visually verified via Node.js visible headed Chromium (`headless: false`, `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`) against an isolated Round 14 verification server (`18185`, mock `18190`, `%TEMP%\oc-r14-verify`) with `PAGE_ERRORS: []`, manual `read_file` inspection of every post-fix screenshot, zero UI automated tests added, and full teardown verification.
6. Scoped exact-path Git commits (with selective 1-line hunk staging on `specs/README.md` and `specs/records/2026-12/README.md`) preserve all foreign working-tree changes, followed by `git fetch origin main`, merge if behind, `origin/main..HEAD` audit, and `git push origin main` through `.husky/pre-push` (never `--no-verify`).

### 3. Hard Constraints (`AGENTS.md`)
- Persist `Recall` and remediation plan in `specs/` before modifying any source code; re-read `Recall` after context compaction.
- Mandatory horizontal audit for any recovery, terminal-state convergence, or wake defect (`BE-01`) across all production entry points, standalone assistant / Task / Mission ownerships, normal vs terminal paths, restart recovery, and multi-project isolation.
- Single current implementation and single source of truth; no fallback paths, no compatibility shims, no shadow state, no synthetic/hidden messages, no host-side gates teaching Large Language Model (LLM) tool selection.
- Strictly positive contract tests only; zero negative-assertion tests.
- Zero UI automated tests; UI delivery uses real visible Graphical User Interface (GUI) interaction, screenshots, and manual visual inspection.
- Preserve all concurrent foreign working-tree edits in `git status --short`; never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.
- Do not modify foreign-dirty files (including `packages/overlay/src/i18n/{en-US,zh-CN}.json`, `packages/sdk/openapi.json`, `packages/opencorvus/src/server/routes/{experimental,vcs}.ts`, `packages/channel-runtime/src/adapters/matrix.ts`, `packages/sdk/js/src/*`, `packages/web/src/content/docs/*`).

### 4. Read Materials & Full-Repo Collision Audit
- **Astra Reports & Screenshots Read**:
  - `scratch/round14/slice-be/report.md` (438 HTTP responses, 226 streaming LLM requests -> 2 defects: `BE-01` P2, `BE-02` P3)
  - `scratch/round14/slice-bf/report.md` (318 HTTP, 88 CLI, 139 streaming LLM, 17 MCP, 9 ACP -> 5 defects: `BF-01` P2, `BF-02..05` P3)
  - `scratch/round14/slice-bg/report.md` + 4 key defect PNGs visually inspected (`pending-zh.png`, `sheet-before.png`, `sheet-after.png`, `document-hidden-zh.png`; 26 PNGs total, 126 streaming LLM -> 8 defects: `BG-01..03` P2, `BG-04..08` P3)
  - `scratch/round14/slice-bh/report.md` + 4 key defect PNGs visually inspected (`space-mismatch.png`, `evo-result.png`, `space-time.png`, `skill-result.png`; 27 PNGs total, 27 streaming LLM -> 7 defects: `BH-01` P1, `BH-02..03` P2, `BH-04..07` P3)
- **Clean File Verification (`git status --short` @ `68a13f863`)**:
  - **22/22** findings target 100% clean files; zero collisions with any concurrent dirty entry.
  - All reused i18n keys (`memory.created`, `memory.updated`, `skill.market_install_success`) verified present and localized in both `en-US.json` and `zh-CN.json` (read-only).
  - OpenAPI schema verification confirmed `/expert-squad/search` `limit` (`z.preprocess` + `z.number().int().min(1).max(20).default(20)`) emits the exact same JSON Schema already committed in `packages/sdk/openapi.json` (matching `/expert-squad/market`).

---

## Horizontal Audits of Shared Mechanisms

1. **Waiterless Denied Permission Settlement & Restart Convergence (`BE-01`)**:
   - **Scope Audited**: `permission/authority-execution.ts`, `permission/authority-continuations.ts`, `permission/authority-waiters.ts`, `permission/ledger-facts.ts`, `session/permission-continuation.ts`, `session/tool-outcome-facts.ts`, `session/tool-result-recovery.ts`, `session/interrupted-assistant-recovery.ts`, `session/assistant-commits.ts`, `mission/process-recovery.ts`.
   - **Observable Phenomenon**: A pending permission request survives a cold process restart (`undecidedToolRequests` preserves the open `"running"` `ToolPart`). When the operator subsequently calls `POST /permission/:id/reply { "decision": "deny" }`, the reply commits `"denied"` and returns HTTP 200, but `waiterCount === 0` skips continuation settlement (`decision !== "deny"`), leaving the `ToolPart` permanently `"running"` with zero `tool_part_outcome` and zero prompt owners. A subsequent restart then overwrites the real operator denial with generic `ProcessExecutionInterruptedError`.
   - **Shared Root Cause Across Execution Ownerships**:
     - `permission/authority-execution.ts:461` excludes `decision === "deny"` from waiterless `resumeRequest(request)`.
     - `permission/authority-continuations.ts:52-57,164-168` excludes `"denied"` requests from `"recoverable"` and `continuationReady(facts)`, so a crash between committing `"denied"` and settling the `ToolPart` / completing the assistant message never converges.
     - `session/permission-continuation.ts` has no zero-execution settlement branch for durably denied invocations.
     - `session/interrupted-assistant-recovery.ts` (shared by standalone assistant, Task, and Mission recovery) recovers durable `execution_succeeded` tool results (`recoverCompletedToolResult`) but has no symmetric durable `denied` permission recovery (`recoverDeniedToolPermission`), causing Task and Mission recovery to overwrite committed denials with `ProcessExecutionInterruptedError`.
   - **Root-Cause Architectural Fix (Single Source of Truth)**:
     - Add canonical `deniedToolPermissionDecision(db, part)` in `session/tool-outcome-facts.ts` and `recoverDeniedToolPermission(part, writeOutcome?)` in `session/tool-result-recovery.ts`, producing the exact `PermissionAuthority.RejectedError` (`name: "PermissionRejectedError"`, exact operator/automatic reason) with project-boundary enforcement and zero tool execution.
     - Call `recoverDeniedToolPermission` right alongside `recoverCompletedToolResult` in `session/interrupted-assistant-recovery.ts` (converges standalone assistant, Task, and Mission recovery paths uniformly).
     - Call `resumeRequest(request)` for all waiterless winning replies (`if (won && waiterCount === 0)`) in `permission/authority-execution.ts`.
     - In `permission/authority-continuations.ts`, include unsettled `"denied"` invocations (those whose persisted `ToolPart` lacks an outcome OR whose assistant message is still incomplete) in `"recoverable"` and `continuationReady(facts)` while preserving the immutable `["requested", "denied"]` ledger contract (never appending `"stale"` to `"denied"`, converging to zero replayed items immediately once the `ToolPart` outcome and message completion persist).
     - In `session/permission-continuation.ts`, settle denied invocations directly via `recoverDeniedToolPermission` without reconstructing or executing any tool, complete the assistant turn via `Session.completeRecoveredToolMessage`, and hand off to `resumeLoop` for standalone assistant turns so the model observes `PermissionRejectedError` and produces its canonical final response.

2. **Session Auto-Title Length Invariant (`BE-02`)**:
   - Audited `session/index.ts` (`TitleSchema`: 1–200 chars), `session/fork-session.ts`, and `session/fork-lineage.ts`.
   - Shared root cause: `nextForkedTitleInProject` and side-chat title generation append/prepend affixes (` (fork #N)`, `Side chat · `) without reserving room within the 200-char title contract.
   - Fix introduces Unicode surrogate-safe truncation reserving exact affix space in `session/fork-lineage.ts` (`SESSION_TITLE_MAX_LENGTH = 200`), keeping fork numbering monotonic across truncated bases and guaranteeing every generated title satisfies `Session.TitleSchema`.

3. **Attachment Filename Sanitization Across MCP Materialization & Space Projection (`BF-01`)**:
   - Audited `packages/transport-protocol/src/attachment-resource.ts`, `mcp/materialize.ts`, `storage/attachment-store.ts`, and `artifact-space/projection.ts`.
   - Shared root cause: `mcp/materialize.ts` stores raw MCP resource URIs (`file:///bf-alpha.txt`) directly as `filename`, and `artifact-space/projection.ts` copies them verbatim into `sourceDownload.filename`, violating `AttachmentDownloadFilenameSchema` (no `/` or `\` or control characters).
   - Fix adds a single shared `sanitizeAttachmentDownloadFilename` helper in `@opencorvus-ai/transport-protocol` (next to `AttachmentDownloadFilenameSchema`), applies it during MCP resource materialization (preserving the raw URI in provenance `source` without corrupting `filename`) and defensively in `artifact-space/projection.ts` for legacy records.

4. **CLI Boolean Validation & HTTP Decimal Limit Consistency (`BF-02`, `BF-03`, `BF-04`, `BF-05`)**:
   - Audited `cli/run-error.ts`, `cli/cmd/{stats,models,mission,config}.ts`, `expert-squad/catalog.ts`, `server/routes/{squad-reads,global}.ts`, and `server/query-schema.ts`.
   - Fixes: consume adjacent `true`/`false` tokens before conflict checks (`BF-02`), scope `--project` boolean validation away from `stats` where `--project` is a string selector (`BF-03`), validate `--verbose` as a strict boolean (`BF-04`), and enforce decimal-only integer preprocessing on `ExpertSquadCatalogSearchQuerySchema.limit` covering both `/expert-squad/search` and `/global/composer-expert-squads` (`BF-05`).

5. **Artifact Space Reactive Identity & Timestamp Coherence (`BH-01`, `BH-02`, `BH-04`)**:
   - Audited `ArtifactSpace.tsx`, `ArtifactSpace.gallery.ts`, `ArtifactSpaceInspector.tsx`, `ArtifactSpaceCard.tsx`, and `utils/time.ts`.
   - Root cause of P1 `BH-01`: Unkeyed `<Show when={selectedItem()}>` passed a live accessor into `ArtifactSpaceInspector`; closing via `Escape` during an active Copy state invalidated the accessor during reactive teardown (`Stale read from <Show>.`), leaving the inspector DOM partially stale (previous header vs next item's download action).
   - Fix keys the inspector lifecycle by `selectedItemID()` with a retained-previous memo so teardown never throws `Stale read from <Show>.` and switching/reopening always mounts a fresh inspector bound strictly to one item identity; restores focus to the first newly appended card after final-page "Load more" (`BH-02`); aligns card/inspector timestamps with active sort (`updated` vs `newest`), shows distinct created/updated stamps in the inspector, and formats non-today dates with month/day in `shortStamp` (`BH-04`).

6. **Approval Readiness, Spreadsheet/Document Viewport Integrity & Keyboard Focus Stewardship (`BG-01..08`, `BH-03`, `BH-05..07`)**:
   - Gates affirmative permission controls on verified `<PermissionOperation>` readiness while keeping Reject and Retry active (`BG-01`); restores ancestor scroll across Univer editor `beforeinput`/`input`/typing without fighting user wheel scroll (`BG-02`); reveals clamped Document Find hits in the outer scroller above the composer (`BG-03`); focuses open terminal Find input on split close (`BG-04`); restores deterministic keyboard focus across Git Discard (`BG-05`), Stash Apply (`BG-06`), bulk Queue Resume/Clear (`BG-07`), Table Reset view (`BG-08`), RSI AssetEditor rejection with inline feedback (`BH-03`), Expert Squad Configuration save (`BH-05`), ProviderEditor Discover models via `aria-disabled` (`BH-06`), and clears stale drop notices while publishing accurate global install receipts in Skill Library (`BH-07`).

---

## Complete 22-Defect Remediation Matrix (22/22 Clean)

| ID | Sev | Status | Target Files | Root-Cause Fix |
|---|---|---|---|---|
| **BE-01** | P2 | Clean | `permission/authority-execution.ts`, `permission/authority-continuations.ts`, `session/permission-continuation.ts`, `session/tool-outcome-facts.ts`, `session/tool-result-recovery.ts`, `session/interrupted-assistant-recovery.ts` | Settle waiterless and restarted `denied` permission invocations directly as canonical `PermissionRejectedError` without executing the tool, complete the owning turn/resume standalone loop, preserve `PermissionRejectedError` in standalone/Task/Mission interrupted recovery, and keep ledger `["requested", "denied"]` convergent. |
| **BE-02** | P3 | Clean | `session/fork-lineage.ts`, `session/fork-session.ts` | Reserve prefix/suffix capacity within the 200-char `Session.TitleSchema` limit using UTF-16 surrogate-safe truncation for fork numbering (` (fork #N)`) and side-chat titles (`Side chat · ...`). |
| **BF-01** | P2 | Clean | `packages/transport-protocol/src/attachment-resource.ts`, `mcp/materialize.ts`, `artifact-space/projection.ts` | Add shared `sanitizeAttachmentDownloadFilename`, derive a safe single-segment basename for MCP embedded resources (keeping URI in provenance), and defensively sanitize legacy filenames in Artifact Space projection. |
| **BF-02** | P3 | Clean | `cli/run-error.ts` | Consume adjacent `true`/`false` literal arguments for strict boolean options (`--flag false`, `--no-flag false`) before comparing occurrences, honoring `--` terminator. |
| **BF-03** | P3 | Clean | `cli/run-error.ts` | Resolve active CLI subcommand and exclude `stats --project` from boolean validation so string project selectors (`--project=<id>`, `--project=`) pass through to `StatsCommand`. |
| **BF-04** | P3 | Clean | `cli/run-error.ts` | Include `verbose` in strict boolean flag validation so malformed (`--verbose=wrong`) and conflicting (`--no-verbose --verbose`) forms fail fast. |
| **BF-05** | P3 | Clean | `expert-squad/catalog.ts` | Replace `z.coerce.number()` with decimal-only integer preprocessing on `ExpertSquadCatalogSearchQuerySchema.limit` so `0x2`/`2e0` return HTTP 400 on both `/expert-squad/search` and `/global/composer-expert-squads` with zero OpenAPI diff. |
| **BG-01** | P2 | Clean | `overlay/components/PermissionOperation.tsx`, `PermissionRequestContent.tsx`, `InteractionCard.tsx` | Propagate verified operation readiness from `PermissionOperation` to `InteractionCard`; block affirmative decisions (`aria-disabled`/`aria-busy` + handler guard) until loaded while keeping Reject and Retry active. |
| **BG-02** | P2 | Clean | `overlay/components/interactive-artifact/univer-spreadsheet-adapter.js` | Restore captured ancestor scroll offsets across Univer internal editor typing (`beforeinput`/`input`/`keydown` while editor focused) in addition to `focusin`, while clearing saved scroll on explicit user `wheel`. |
| **BG-03** | P2 | Clean | `overlay/components/MarkdownPreviewFind.tsx` | Compute visible document viewport clipped against outer scroll container and composer bottom edge; when inner scroll hits its clamp, scroll the outer transcript container so the active highlight is revealed above the composer. |
| **BG-04** | P3 | Clean | `overlay/components/terminal/pane-state.ts` | In `restoreTerminalFocus`, focus `pane.searchInputRef` when terminal Find is open instead of skipping focus restoration entirely. |
| **BG-05** | P3 | Clean | `overlay/components/changes-controller.ts` | Capture invoking Discard row index/path and restore focus after post-discard refresh to a surviving neighbor row or Changes section toggle under existing ownership guards. |
| **BG-06** | P3 | Clean | `overlay/components/GitDrawers.tsx` | Keep row stash action buttons focusable across busy cycles via `aria-disabled`/`aria-busy` + handler guard, reconcile stash/log entries by `oid`/`hash` (`solid-js/store`) so background file-watcher VCS refreshes do not unmount surviving buttons, track `data-stash-oid`/`data-stash-op`, and restore focus after `pop`/`drop` removal. |
| **BG-07** | P3 | Clean | `overlay/components/QueueDock.state.tsx` | Track `parked()` and `totalCount()` reactively during bulk `Resume all` and confirmed `Clear` so focus moves cleanly to surviving queue controls or the composer as SSE drains and unmounts the header/dock while preserving Cancel focus return and respecting user focus changes. |
| **BG-08** | P3 | Clean | `overlay/components/interactive-artifact/TableArtifact.tsx` | Transfer keyboard focus from Reset view to the table `SearchField` input before clearing filters/sorting/paging disables the button. |
| **BH-01** | P1 | Clean | `overlay/components/ArtifactSpace.tsx`, `ArtifactSpaceInspector.tsx` | Key inspector mount by `selectedItemID()` with retained-previous item memo so `Escape` during active Copy never triggers `Stale read from <Show>.` and subsequent selections always bind header, preview, and download strictly to the mounted item. |
| **BH-02** | P2 | Clean | `overlay/components/ArtifactSpace.gallery.ts` | Capture focus ownership and prior item IDs before `loadMore()`; when the last page removes Load more and focus drops, focus the first newly appended card/row trigger. |
| **BH-03** | P2 | Clean | `overlay/components/settings/rsi-genome/state.ts`, `controller.ts`, `AssetEditor.tsx` | Render rejected asset-commit feedback inline inside `AssetEditor` beside the draft actions and return focus cleanly to the inline feedback/editor when Submit disables. |
| **BH-04** | P3 | Clean | `overlay/utils/time.ts`, `ArtifactSpace.tsx`, `ArtifactSpaceCard.tsx`, `ArtifactSpaceInspector.tsx` | Include month/day in `shortStamp` for non-today timestamps, pass active `sort` mode to display `timeUpdated` when sorted by `updated`, and show distinct Created and Updated timestamps in the inspector. |
| **BH-05** | P3 | Clean | `overlay/components/settings/expert-squad/ConfigurationEditor.tsx`, `actions.ts` | Restore focus to the Reload button in the configuration action bar when an accepted Save clears dirty state and disables the focused Save button. |
| **BH-06** | P3 | Clean | `overlay/components/settings/providers/ProviderEditor.tsx` | Keep "Discover models" focusable while discovering via `aria-disabled` + `aria-busy` + existing busy guard instead of native `disabled`. |
| **BH-07** | P3 | Clean | `overlay/services/extensions.ts`, `overlay/components/settings/skill-market/skill-controller.ts` | Return install receipt from `installSkill`, clear any prior panel-level drop notice when submitting a form install, and publish a fresh global install receipt (`skill.market_install_success`) with the installed source. |

---

## Verification Ledger

### 1. Phase A — Backend, Protocol & CLI Verification
- **New Strictly Positive Contract Test Suite**:
  - `bun test packages/opencorvus/test/harness-round14-be-bf-remediation.test.ts --timeout 30000`: **6/6 PASS (63 `expect()` calls, 0 fail)** covering `BE-01` (waiterless cold-restart denied permission settlement & zero-execution `PermissionRejectedError` convergence across standalone assistant + Task/Mission interrupted recovery with immutable `["requested", "denied"]` ledger), `BE-02` (UTF-16 surrogate-safe 200-char fork & side-chat title capping), `BF-01` (`sanitizeAttachmentDownloadFilename` across `@opencorvus-ai/transport-protocol`, MCP resource materialization, and Artifact Space projection), `BF-02`/`BF-03`/`BF-04` (CLI strict boolean parsing, `stats --project` string passthrough, `--verbose` strict validation), and `BF-05` (decimal-only integer limit validation on `/expert-squad/search` and `/global/composer-expert-squads`).
- **Targeted Existing Regressions**:
  - `packages/opencorvus/test/cli/run-error.test.ts`: **5/5 PASS**
  - `packages/opencorvus/test/server/permission-denial-continuation.test.ts`: **4/4 PASS**
  - `packages/opencorvus/test/permission-continuation-recovery.test.ts`: **9/9 PASS**
  - `packages/opencorvus/test/permission-ledger-facts.test.ts`: **4/4 PASS**
  - `packages/opencorvus/test/permission/execution-retirement.test.ts`: **2/2 PASS**
  - `packages/opencorvus/test/session/permission-message-settlement.test.ts`: **14/14 PASS**
  - `packages/opencorvus/test/harness-round13-ba-bb-remediation.test.ts`: **8/8 PASS**
  - `packages/opencorvus/test/session/permission-message-retirement.test.ts`: **9/10 PASS** (1 unrelated failure `supported foreign-ambient import` introduced by a concurrent workspace commit changing `session/index.ts` `importSnapshot` project ownership check; untouched by Round 14).
- **Static & Architecture Checks**:
  - `bun run --cwd packages/opencorvus typecheck`: **PASS (0 errors)**
  - `bun run check:module-topology`: **PASS (`2098 modules, 12208 static edges, static cycles 0; server cycles 0`)**
  - `bun run check:control-lease-owners`: **PASS (`21 owners, 23 acquire sites`)**
  - `bun run check:package-topology`: **PASS (`10 workspace packages, no cycle`)**

### 2. Phase B — Overlay Build & Visible Headed Chromium Verification (15/15 PASS)
- **Overlay Static & Bundle Checks (after all final UI fixes)**:
  - `bun run --cwd packages/overlay typecheck`: **PASS (0 errors)**
  - `bun run --cwd packages/overlay build`: **PASS** (`vite build` + `check:renderer-surface`: `1 assignment, 1 declared global`)
  - `bun run --cwd packages/overlay check:i18n`: **PASS (`2 locales, 5992 top-level keys`)**
- **Visible Headed Chromium Live Verification** (`headless: false`, Node.js + `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`, isolated server `127.0.0.1:18185`, mock LLM `127.0.0.1:18190`, isolated `%TEMP%\oc-r14-verify`, zero UI automated tests added):
  - **Result**: **`SUMMARY: 15/15 passed`**, **`PAGE_ERRORS: []`**, all 15 post-fix PNGs manually visually inspected via `read_file`:
    - `BG-01` (`bg01-loading-guarded.png`): `Allow Once` rendered with `aria-disabled="true" aria-busy="true"` while `Requested operation: Loading…` held; `Enter` stayed pending (`stayed=true`), `Reject` remained active (`rejectAriaDisabled=null`), and after release `Allow Once` unlocked (`readyDisabled=null`) and approved cleanly.
    - `BG-02` (`bg02-sheet-edit-anchored.png`): `.chat-scroll` stayed anchored at `1115.3 -> 1115.3 (delta=0.0 px)` while editing cells in Sheet 2.
    - `BG-03` (`bg03-doc-find-visible.png`): At `1280×720`, Document Find for `Station 12` revealed the match above the composer (`composerTop=580.7, matchTop=415.3, matchBottom=435.5`).
    - `BG-04` (`bg04-terminal-split-find-focus.png`): Closing split pane 2 via keyboard returned focus to `[data-ui="terminal-search-input"]` (`isBody: false`).
    - `BG-05` (`bg05-git-discard-focus.png`): Confirming Git Discard reduced file count `3 -> 2` and placed focus on surviving row `[data-ui="git-stage-file"]` (`Stage src/alpha.ts`, `isBody: false`).
    - `BG-06` (`bg06-stash-apply-focus.png`): Applying `stash@{0}` kept focus squarely on `[data-stash-op="apply"]` (`Apply`, `isBody: false`) uninterrupted even through background `Loading diff...` VCS refresh (OID reconciliation).
    - `BG-07` (`bg07-queue-bulk-focus.png`): Both `Resume all` drain (`resumeFocus: #chatTextarea`) and confirmed `Clear` (`clearFocus: #chatTextarea`) preserved keyboard focus (`isBody: false`).
    - `BG-08` (`bg08-table-reset-focus.png`): Reset view restored `64 of 64 rows` and transferred focus to table search `<input>` (`isBody: false`).
    - `BH-01` (`bh01-space-inspector-clean.png`, **P1**): Opening `Notes 2.txt`, copying, pressing `Escape`, and opening `Notes 5.txt` produced zero `Stale read from <Show>.` errors (`newErrors=0`) with header `Notes 5.txt`, preview body, and download filename `Notes 5.txt` 100% aligned.
    - `BH-02` (`bh02-space-load-more-focus.png`): Triggering final-page `Load more` removed the button and focused newly appended `.artifact-space-card__trigger` (`Notes 37.txt`, `isBody: false`).
    - `BH-03` (`bh03-rsi-inline-feedback-focus.png`): Submitting `{broken2` on `meta/policy.json` rendered inline `[data-ui="rsi-asset-feedback"]` (`Rejected`) inside `AssetEditor` with focus on the inline feedback (`isBody: false`).
    - `BH-04` (`bh04-space-updated-timestamps.png`): Sorted by `Recently updated`, `Notes 1.txt` card displayed `Dec 25, 11:15 PM` (month/day + updated time) and inspector displayed distinct `Updated Dec 25, 2026, 11:15 PM — 2d ago` and `Created Dec 22, 2026, 11:15 PM — 5d ago`.
    - `BH-05` (`bh05-squad-config-save-focus.png`): Saving `R14 Config Squad` configuration disabled `Save`, showed `Saved`, and focused `[data-ui="expert-squad-configuration-reload"]` (`Reload`, `isBody: false`).
    - `BH-06` (`bh06-provider-discover-focus.png`): `Discover models` remained focusable during discovery (`disabled=false, aria-disabled="true", aria-busy="true"`) and retained focus after discovery finished (`isBody: false`).
    - `BH-07` (`bh07-skill-install-receipt.png`): Form install cleared the prior drop notice (`r14-dropped-skill`) and displayed the fresh global install receipt for `r14-form-skill`.
- **Teardown Verification**:
  - `LISTENING_COUNT=0` across ports `18181`–`18190`.
  - `%TEMP%\oc-r14-verify` removed (`VERIFY_DIR_EXISTS=False`); pre-existing unrelated temp directories untouched.
