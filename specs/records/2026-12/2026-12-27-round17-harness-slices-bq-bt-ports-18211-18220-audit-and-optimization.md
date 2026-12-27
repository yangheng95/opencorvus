# Round 17 Real-Machine Audit (`Slices BQ–BT`, Ports `18211–18220`) & Optimization Remediation

- **Date**: 2026-12-27 / 2026-12-28 (Asia/Shanghai)
- **Audit Mode**: 4 parallel isolated read-only Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) real-machine probes against live OpenCorvus servers and visible headed Chromium (`headless: false`) on isolated port block `18211–18220`
- **Shared Repo Baseline**: Started at `cfa6232ed`, advanced concurrently to `f6764b544` during audit; all edits restricted strictly to clean zero-collision files
- **Status**: Completed & Verified (15/15 zero-collision root-cause fixes implemented, tested, visually verified in visible headed Chromium, and torn down cleanly)

---

## Recall (User Request, Hard Constraints, Evidence & Pre-Edit Audit)

### 1. User Original Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. Hard Constraints (`AGENTS.md`)
1. Persist `Recall` and remediation plan under `specs/records/2026-12/` before editing any source file; re-read `Recall` after any compaction.
2. Perform mandatory horizontal audits across all shared mechanisms (`BR-01` P1 MCP catalog/worktree binding, `BQ-B` P2 interactive artifact fork/rollout rebinding, `BS-01` P1 draft creation `requestID` lifecycle) before editing.
3. Single current implementation and single source of truth; no fallbacks, compatibility shims, string-replace hacks, shadow state, or hidden/synthetic messages.
4. Strictly positive backend contract tests only (zero negative-assertion tests).
5. Zero UI automated tests; verify all Overlay UI fixes live in visible headed Chromium (`headless: false`, Node.js + `playwright-core@1.65.2`, `chromium-1255`, isolated port `18215`, mock LLM `18220`) with manual visual inspection of every post-fix screenshot and `0 pageerror`.
6. Preserve all concurrent foreign working-tree modifications (`git status --short`); never touch foreign-dirty files, never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.
7. Update both `specs/README.md` and `specs/records/2026-12/README.md`, run `check:architecture-index` and `--treeish HEAD` gates, merge `origin/main` if behind, verify `origin/main..HEAD`, and push to `origin/main`.

### 3. Completed Astra Real-Machine Audits (`Slices BQ–BT`, All Torn Down with `0 LISTENING`)
- **Slice BQ** (`18211` / `18216`): Completed live probes and 2 cold restarts (hit false-positive OpenAI safety filter right before final report write; live findings extracted from `task-7205.log`; teardown verified `0 LISTENING` and `%TEMP%\oc-r17-slice-bq` absent). Confirmed `BQ-B` (P2: session fork copies interactive artifact under a new ID while `publish_interactive_artifact` tool result still points to source ID) plus architectural observations `BQ-A` (ordinary non-durable chat/Mission questions abandon on cold restart vs durable Task continuation restore) and `BQ-C` (Permission winning-decision replay vs Question conflict error).
- **Slice BR** (`18212` / `18217`): `436 HTTP`, `75 CLI`, `132 streaming LLM`, `1 cold restart`, `0 LISTENING`, `%TEMP%\oc-r17-slice-br` absent. Confirmed 6 findings (`BR-01` P1, `BR-02` P2, `BR-03` P2, `BR-04` P2, `BR-05` P3, `BR-06` P3).
- **Slice BS** (`18213` / `18218`, visible headed Chromium): `58 PNGs`, `112 streaming LLM`, `606 focus observations`, `0 pageerror`, all 8 viewport/locale/theme combinations, `0 LISTENING`, `%TEMP%\oc-r17-slice-bs` absent. Confirmed 6 findings (`BS-01` P1, `BS-02` P2, `BS-03` P2, `BS-04` P2, `BS-05` P3, `BS-06` P3); all 6 key defect screenshots visually inspected.
- **Slice BT** (`18214` / `18219`, visible headed Chromium): `189 PNGs`, `33 streaming LLM`, `459 focus samples`, `0 pageerror`, all 10 interactive artifact renderers, all 19 settings sections + Self-Evolution, `0 LISTENING`, `%TEMP%\oc-r17-slice-bt` absent. Confirmed 7 findings (`BT-01`..`BT-04` P2, `BT-05`..`BT-07` P3); all 9 key defect screenshots visually inspected.

---

## Mandatory Horizontal Audits (Shared Mechanisms)

### H1. `BR-01` (P1) — Project MCP Config & Instance State Split Across Managed Worktrees
- **Observable phenomenon**: Any project with an enabled local/remote Model Context Protocol (MCP) server fails its first prompt (and retries, fresh worktrees, cold-restart resumes, and standalone CLI runs) in a managed worktree with HTTP 500 `MCP Catalog binding is stale: mcp.<name>.generation`. Ordinary non-worktree turns in the owning repo succeed; deleting the enabled project MCP server makes worktree turns succeed. `GET /mcp/project` against the worktree directory also returns `{}`.
- **Direct trigger & control-flow root cause**:
  1. `EffectiveConfig.effective({ sessionID })` (`packages/opencorvus/src/config/effective.ts:49-57,113-122`) resolves the session's canonical configuration from the owning project worktree (`Project.get(root.projectID).worktree`) via `Instance.provideProjectIdentity`.
  2. `publishMcpCapabilities` (`packages/opencorvus/src/tool/catalog-mcp-publications.ts:223-230`) executes inside the managed worktree `Instance` (`Instance.directory = <worktree>`) and passes that owning-project `input.config` into `MCP.observedCatalogSnapshot(input.config)` and `HostSessionMcpRuntime.prepareCatalog(...)`.
  3. `HostSessionMcpRuntime.runtimeScope` and `prepareCatalogSelection` (`packages/opencorvus/src/mcp/host-session-runtime.ts:276,320`) call `state()` from `packages/opencorvus/src/mcp/instance-state.ts:22-25`, which uses `createInstanceState` keyed by `Instance.directory` (`packages/opencorvus/src/project/instance-state.ts:5-18`) and seeds `durableGeneration`/`durableIdentity` from `Config.get()` in the worktree directory (which lacks the owning project's `.opencorvus/opencorvus.jsonc`).
  4. `projectCatalogBinding` (`packages/opencorvus/src/mcp/project-connections.ts:409-420`) rejects `durableGeneration[name] === undefined` with `CatalogBindingStaleError(["mcp.<name>.generation"])`.
- **Horizontal impact surface audited**:
  - `packages/opencorvus/src/mcp/instance-state.ts`: `stateSource`, `state()`, `hostSessionConnectionOwners`, `closeHostSessionServer` (previously only closed host-session owners keyed by `Instance.directory`, missing managed worktree host-session owners when the owning project mutates/deletes an MCP server!).
  - `packages/opencorvus/src/mcp/host-session-runtime.ts`: `runtimeScope`, `prepareCatalogSelection`, `exactTool` (must resolve owning-project `McpState` via `owningProjectState(sessionID)` while keeping `scope.cwd` and `scope.processAuthority` strictly scoped to `Instance.directory` so worktree file execution stays isolated!).
  - `packages/opencorvus/src/mcp/project-catalog.ts`: `observedCatalogSnapshot`, `projectStatus`, `status`, `discoveredTools`, and `liveHostSessionCatalogEntry` (must inspect owning-project state/config for managed worktrees while still detecting connected host-session entries across worktrees of the same `projectID`).
  - Non-git/global projects (`Instance.project.id === "global"` or `Instance.project.worktree === "/"`): must keep using `Instance.directory` directly (never resolve to `"/"`).

### H2. `BQ-B` (P2) — Copied Interactive Artifact ID Drift in Fork & Rollout Hydration Tool Results
- **Observable phenomenon**: In forked sessions, copied `interactive-artifact` message parts open under newly generated `artifactID`s while the completed `publish_interactive_artifact` tool result (`state.metadata.artifactID` and `state.output` JSON) still points to the source session's `artifactID`.
- **Horizontal impact surface audited**:
  - `packages/opencorvus/src/tool/publish-interactive-artifact.ts:41-49` and `packages/opencorvus/src/tool/work-artifact.ts:278-380`: both emit `metadata.artifactID` and JSON `output` containing `"artifactID"` alongside `display: [{ type: "interactive-artifact", artifactID }]`.
  - `packages/opencorvus/src/interactive-artifact/copy.ts:9-15`: `copiedMcpAppMetadata` only rebinds `metadata.artifactID` when `origin === "mcp-app" || origin === "mcp-app-context"`.
  - `packages/opencorvus/src/session/tool-outcome-facts.ts:24-43`: `copiedToolResultBindings` is shared by BOTH `packages/opencorvus/src/session/fork-session.ts:545` AND `packages/opencorvus/src/session/rollout-hydration.ts:522`, and neither passes `artifacts` to rebind `metadata.artifactID` / `output` JSON `"artifactID"`.
- **Root-cause fix**: Extend `packages/opencorvus/src/interactive-artifact/copy.ts` with `copiedInteractiveArtifactToolResult`, wire optional `artifacts` into `copiedToolResultBindings`, and pass `artifacts` from both `fork-session.ts` and `rollout-hydration.ts`.

### H3. `BS-01` (P1) — Project/Global Welcome Draft Creation `requestID` Reuse Across Interrupted Navigation & Draft Replacement
- **Observable phenomenon**: Navigating away while a project-draft session creation is in flight, interacting with that created session, then starting a new project draft with brand-new text (`South review 962`) reuses the prior creation `requestID`, hits server idempotency for the old already-populated session (`North briefing 351`), and appends the new prompt into the old chat, leaking prior conversation context to the LLM.
- **Horizontal impact surface audited**:
  - `packages/overlay/src/services/conversation-session.ts:154-195`: `conversationCreationRequestBody` derives `composerSubmission(draftKey, text)` from `JSON.stringify([...scope, experience, model, variant])` WITHOUT the captured draft revision (`text`, `draftEpoch`, `quotation`, `attachments` revisions). Furthermore, when `POST /coding/.../session` or `POST /global/...` returns a real created session after `!ownsWorkspaceSelection(selectionEpoch)`, the function throws `AbortError` without retiring `body.requestID` via `forgetComposerSubmission(draftKey, requestID)` or recording `setSessionRow(response.session)`.
  - Both project (`createConversationSession`) and global (`createGlobalConversationSession`) welcome flows share `createConversationSessionFromPath` and `conversationCreationRequestBody`.
- **Root-cause fix**: (1) Include captured draft content identity (`text`, `draftEpoch`, `quotation`, `attachments` revisions) in `conversationCreationRequestBody` so exact transport retries of unchanged drafts deduplicate while any edited/replaced draft receives a fresh `requestID`; (2) retire the committed creation `requestID` via `forgetComposerSubmission` and sync `setSessionRow(response.session)` immediately upon receipt even when selection/authority moved away before hydration.

---

## Complete Round 17 Remediation Matrix (22 Findings)

| ID | Sev | Area | Target Files (Cleanliness Verified) | Disposition |
|---|---|---|---|---|
| `BR-01` | P1 | MCP worktree stale binding | `mcp/instance-state.ts`, `mcp/host-session-runtime.ts`, `mcp/project-catalog.ts` (all CLEAN) | **Fix in Phase A** |
| `BQ-B` | P2 | Fork/rollout tool result `artifactID` | `interactive-artifact/copy.ts`, `session/tool-outcome-facts.ts`, `session/fork-session.ts`, `session/rollout-hydration.ts` (all CLEAN) | **Fix in Phase A** |
| `BR-02` | P2 | Stash apply/pop conflict contract & watcher sync | `project/vcs.ts` (CLEAN; reuses existing `local_changes_conflict` + `blockingPaths`, zero OpenAPI drift) | **Fix in Phase A** |
| `BS-01` | P1 | Welcome draft `requestID` reuse leaks context | `overlay/src/services/conversation-session.ts` (CLEAN) | **Fix in Phase B** |
| `BS-02` | P2 | Stacked permission dialog drops focus to `BODY` | `overlay/src/components/InteractionDialogHost.tsx` (CLEAN) | **Fix in Phase B** |
| `BS-03` | P2 | Mention 500 shows error + "No matching references" | `overlay/src/services/composer-mention.ts`, `overlay/test/composer-mention-empty-state.test.ts` (CLEAN) | **Fix in Phase B** |
| `BS-04` | P2 | `zh-CN` interaction reply renders raw `Failed to fetch` | `overlay/src/utils/error-details.ts`, `overlay/test/error-details.test.ts` (CLEAN; reuses existing localized `connection.banner_backend_offline`) | **Fix in Phase B** |
| `BS-05` | P3 | Mailbox Mark all read drops focus to `BODY` | `overlay/src/components/MailboxPanel.tsx`, `overlay/src/components/mailbox-model.tsx` (CLEAN) | **Fix in Phase B** |
| `BS-06` | P3 | Artifact Space chip counts fail WCAG AA contrast | `overlay/src/styles/surfaces/artifact-space.css` (CLEAN) | **Fix in Phase B** |
| `BT-01` | P2 | Dock tab context menu Close Others/Right/Reopen drops focus | `overlay/src/components/right-dock/views.context.tsx` (CLEAN) | **Fix in Phase B** |
| `BT-02` | P2 | Sending quoted side question drops focus to `BODY` | `overlay/src/components/SideChatPanel.session.tsx` (CLEAN) | **Fix in Phase B** |
| `BT-03` | P2 | Single-file replacement confirmation hides target path | `overlay/src/components/WorkspaceSearchPanel.results.tsx`, `overlay/src/components/workspace-search-model.tsx` (CLEAN; uses existing `workspace_search.replace_in_file`) | **Fix in Phase B** |
| `BT-04` | P2 | Responsive browser preview clamps width to 320px & ignores zoom | `overlay/src/components/BrowserPreviewPanel.controls.ts`, `overlay/src/components/BrowserPreviewPanel.core.ts` (CLEAN) | **Fix in Phase B** |
| `BT-05` | P3 | Activating search history chip drops focus to `BODY` | `overlay/src/components/workspace-search-model.tsx` (CLEAN) | **Fix in Phase B** |
| `BT-06` | P3 | Partial Git retry removes focused Retry button without focus target | `overlay/src/components/ChangesPanel.tsx` (CLEAN) | **Fix in Phase B** |
| `BQ-A` | Info | Ordinary chat/Mission questions abandon on cold restart | `question/index.ts`, `tool/question.ts` | **Verified intentional architecture** (only durable continuation `requestID` questions survive process death) |
| `BQ-C` | Info | Permission winning-decision replay vs Question conflict | `permission/authority-ledger.ts`, `question/index.ts` | **Verified documented contract** |
| `BR-03` | P2 | Cross-process `session delete` vs live idle standby owner | `session/prompt/owner.ts` (`M`), `cli/cmd/session.ts` (`M`) | **Deferred (foreign-dirty collision)** |
| `BR-04` | P2 | `DELETE /panel/knowledge/memory/:id` throws 500 | `server/routes/panel.ts` (`M`) + OpenAPI sync | **Deferred (foreign-dirty collision)** |
| `BR-05` | P3 | `POST /vcs/discard` untracked returns `invalid_path` | `server/routes/vcs.ts` (`M`) + OpenAPI/SDK sync | **Deferred (foreign-dirty collision)** |
| `BR-06` | P3 | CLI `--json` error channel mismatch across subcommands | `cli/run-error.ts` (`M`) | **Deferred (foreign-dirty collision)** |
| `BT-07` | P3 | `zh-CN` Evolution guide says `模型与服务商` instead of `模型服务商` | `overlay/src/i18n/zh-CN.json` (`M`) | **Deferred (foreign-dirty collision)** |

---

## Verification Plan (To Be Backfilled Upon Completion)
1. **Phase A (Backend/Protocol)**:
   - New strictly positive contract tests in `packages/opencorvus/test/harness-round17-bq-br-remediation.test.ts` covering `BR-01` (owning project MCP enabled -> ordinary turn, managed worktree turn, retry, second worktree, live project MCP mutation/removal invalidation, multi-project isolation), `BQ-B` (fork + rollout hydration rebind `publish_interactive_artifact` / `work_artifact_deliver` `metadata.artifactID` and `output` JSON `artifactID`), and `BR-02` (`stashApply({ pop: true })` conflict throws `VcsPrerequisiteError` with `reason: "local_changes_conflict"` + `blockingPaths`, preserves stash, and publishes worktree file updates).
   - Targeted existing regressions + `bun run --cwd packages/opencorvus typecheck` + `check:module-topology` + `check:control-lease-owners` + `check:package-topology`.
2. **Phase B (Overlay UI)**:
   - Positive unit tests for `resolveComposerReferenceEmptyState` (`composer-mention-empty-state.test.ts`) and `formatErrorSummary` (`error-details.test.ts`).
   - `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay build && bun run --cwd packages/overlay check:i18n`.
   - Live visible headed Chromium (`headless: false`, Node.js + `playwright-core@1.65.2`, `chromium-1255`, port `18215`, mock `18220`, `%TEMP%\oc-r17-verify`, shots in `scratch/round17/verify-shots/`) exercising all 12 implemented UI fixes with `0 pageerror`, manual visual review of every post-fix PNG, and verified teardown (`0 LISTENING` on `18211–18220`, temp absent).
3. **Phase C (Specs, Commits, Gates & Push)**:
   - Backfill Verification Ledger below, update `specs/README.md` & `specs/records/2026-12/README.md`, run `check:architecture-index`, exact-path commits, `--treeish HEAD` gates, `git fetch origin main`, merge if behind, audit `origin/main..HEAD`, and push to `origin/main`.

---

## Verification Ledger (Completed)

### Phase A — Backend / Protocol Verification
- `bun test --cwd packages/opencorvus test/harness-round17-bq-br-remediation.test.ts --timeout 60000`: **3 pass, 0 fail, 29 expect() calls**
  - `BR-01` (P1): Verified `MCP.projectStatus()` in managed worktree resolves owning project's connected `br-local` server; `HostSessionMcpRuntime.prepareCatalog` succeeds on initial turn and retry without `CatalogBindingStaleError`; spawned MCP server process `cwd` verified equal to the managed worktree `realpath`; `HostSessionMcpRuntime.exactTool` binds cleanly; sibling project stays isolated; `MCP.removeConfigured` in owning project closes live worktree host-session connection.
  - `BQ-B` (P2): Verified `copiedInteractiveArtifactToolResult` rebinds `work_artifact_deliver` `metadata.artifactID` and JSON `output.artifactID`; real `Session.fork` rebinds `publish_interactive_artifact` completed tool part `metadata.artifactID` and JSON `output.artifactID` to match the copied `interactive-artifact` part's new ID.
  - `BR-02` (P2): Verified `Vcs.stashApply({ pop: true })` merge conflict throws `Vcs.PrerequisiteError` with `reason: "local_changes_conflict"` and `blockingPaths: ["conflict.txt"]`, preserves the stash (`stashes.length === 1`), and publishes `FileWatcher.Event.Updated` for both `conflict.txt` and `base.txt`.
- Existing targeted regressions:
  - `bun test --cwd packages/opencorvus test/session/fork-interactive-artifact.test.ts --timeout 60000`: **10 pass, 0 fail, 67 expect() calls**.
  - `bun test --cwd packages/opencorvus test/mcp/scoped-connection-owner-recovery.test.ts --timeout 60000`: **6 pass, 0 fail**.
- Typecheck & Topology:
  - `bun run --cwd packages/opencorvus typecheck`: **0 errors across all modified Round 17 files** (1 pre-existing unrelated error in foreign file `src/skill/manager-sources.ts(372,30)`).
  - `bun run check:module-topology`: **PASS** (`2131 modules, 12428 static edges, static cycles 0, server cycles 0, 11 clean imports passed`).
  - `bun run check:control-lease-owners`: **PASS** (`21 owners, 23 acquire sites, all declared`).
  - `bun run check:package-topology`: **PASS** (`10 workspace packages, 0 cycles`).

### Phase B — Overlay UI Build, Positive Contract Tests & Visible Headed Chromium Verification
- Build & Static Checks:
  - `bun run --cwd packages/overlay typecheck`: **PASS** (0 errors).
  - `bun run --cwd packages/overlay build`: **PASS** (Vite production bundle + `check:renderer-surface`: `1 assignment, 1 declared global`).
  - `bun run --cwd packages/overlay check:i18n`: **PASS** (`2 locales, 6031 top-level keys`).
  - `bun test packages/overlay/test/composer-mention-empty-state.test.ts packages/overlay/test/error-details.test.ts`: **12 pass, 0 fail, 20 expect() calls**.
- Live Visible Headed Chromium (`headless: false`, Node.js 25.7.0, `playwright-core@1.65.2`, `chromium-1255`, isolated port `18215`, streaming mock `18220`, `%TEMP%\oc-r17-verify`, `pageErrors: []`, **all 12/12 fixes visually verified via `read_file` on post-fix PNGs**):
  - `BS-01` (P1): `01-bs01-clean-new-session.png` — Separate `South review 962` session created alongside interrupted `Work` session under `proj-r17`; LLM received `sawNorth=false` (zero prior context leak).
  - `BS-02` (P2): `03-bs02-stacked-permission-focus.png` — Approving 1st stacked permission card (`ext-a.txt`) keeps `#interactionDialog` open on 2nd card (`ext-b.txt`) with focus cleanly inside `#interactionDialog` (`TEXTAREA` `permission-reject-reason`, not `BODY`).
  - `BS-03` (P2): `02-bs03-mention-error-only.png` — HTTP 500 on `/expert-squad/search` renders ONLY error notice + `Retry` + `Details`; `[data-ui="composer-mention-empty"]` absent.
  - `BS-04` (P2): `04-bs04-zh-network-error.png` — Aborted `POST /question/:id/reply` in `zh-CN` renders localized `"出错：OpenCorvus 后端无法访问，实时数据暂不可用。"` (zero raw `"Failed to fetch"`).
  - `BS-05` (P3): `14-bs05-mailbox-mark-read-focus.png` — Marking last unread Mailbox item read disables `mailbox-mark-all-read` and moves focus cleanly to `[data-ui="mailbox-search-input"]` (`搜索消息…`).
  - `BS-06` (P3): `06-bs06-space-dark-counts.png`, `07-bs06-space-light-counts.png` — Category chip `<small>` counts render at `opacity: 1` matching label colors (`rgb(144, 144, 154)` dark / `rgb(102, 102, 111)` light).
  - `BT-01` (P2): `05-bt01-dock-context-focus.png` — Dock tab context menu `Close Others` focused surviving tab `R17 Code Two` (`inDock: true`), and `Reopen Closed` focused `R17 Doc One` (`inDock: true`).
  - `BT-02` (P2): `08-bt02-side-chat-focus.png` — Sending side question in `zh-CN` returned focus cleanly to side-chat `TEXTAREA` (`问一个相关问题…`, `inDock: true`).
  - `BT-03` (P2): `09-bt03-replace-single-file-dialog.png` — Single-file replace confirmation dialog explicitly names `sales.csv` in title (`替换 sales.csv 中的全部匹配`), body (`sales.csv`), and destructive confirm button.
  - `BT-04` (P2): `11-bt04-browser-280-100pct.png`, `12-bt04-browser-280-90pct.png` — Embedded responsive preview at `280px` reports `280 × 679` at `100%` (matching iframe `280 x 679`) and `311 × 754` at `90%` (matching iframe `311 x 754`).
  - `BT-05` (P3): `10-bt05-search-history-focus.png` — Activating recent search history chip `Orchid` restores focus to `[data-ui="workspace-search-input"]` with `value: "Orchid"` and `selectionStart: 6`.
  - `BT-06` (P3): `13-bt06-git-partial-retry-focus.png` — Successful partial Git retry clears the error banner and restores focus to `[data-ui="changes-branch-switcher"]` inside the Review dock (`inDock: true`).
- Teardown verified: `PORTS_18211_18220=0`, `TEMP_VERIFY_EXISTS=False`.
