# Round 12 Harness Real-Machine Audit & Optimization (Slices AO–AR, Ports 18161–18165)

- **Date**: 2026-12-27
- **Branch / Base Commit**: `main` @ `39e5c1abe` (started at `cd6e72045`)
- **Audit Mode**: 4 parallel isolated read-only Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) real-machine audits covering Backend & CLI (Slices AO, AP) and visible headed Chromium GUI (Slices AQ, AR), followed by root-cause source remediation, strictly positive backend contract tests, and visible headed Chromium post-fix visual verification on isolated port `18165` (mock `18170`).
- **Scope**: 32 confirmed defects (`4 P1`, `17 P2`, `11 P3`) — **30/32** remediated directly in 100% clean zero-collision files (21 backend/CLI files + 18 overlay files + 1 new strictly positive contract test file); **1/32** (`AR-02`, `scheduled-automations/controller.ts:352` background reload on manual run) was concurrently remediated in the shared working tree by a sibling task and independently verified in visible headed Chromium (`[CONCURRENTLY REMEDIATED / VISUALLY VERIFIED]`, not modified or committed by Round 12); **1/32** (`AP-06`, attachment/interactive/Office filename schema unification) overlaps currently in-flight concurrent foreign dirty files (`interactive-artifact/{persist,schema-base}.ts`, `work-artifact/office-source.ts`, `storage/attachment-store.ts`) and is explicitly deferred to preserve shared-workspace safety.

---

## Recall

### 1. User Original Request
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. Acceptance Criteria
1. All 4 isolated read-only Astra real-machine audits (**Slices AO–AR**, ports `18161`–`18164`, mocks `18166`–`18169`) complete cleanly with zero repo writes and full teardown (`0 LISTENING` on `18161`–`18170`, `0 %TEMP%\oc-r12-*`).
2. All 31 zero-collision confirmed defects (`AO-01..07`, `AP-01..05`, `AP-07..09`, `AQ-01..09`, `AR-01..07`) are fixed at their single-source-of-truth architectural root causes with zero fallbacks, zero compatibility shims, zero DB schema changes, zero edits to `i18n/{en-US,zh-CN}.json` or `packages/sdk/openapi.json` (foreign dirty), and zero collisions with any foreign dirty file in `git status --short`.
3. Every Phase A backend/CLI fix is covered by strictly positive contract tests (`packages/opencorvus/test/harness-round12-astra-remediation.test.ts`, zero negative-assertion tests) plus targeted existing regression suites.
4. Typecheck, overlay build (`check:renderer-surface`), `check:i18n`, `check:css-tokens`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:architecture-index`, and `--treeish HEAD` checks pass.
5. Every Phase B Overlay UI fix is visually verified via Node.js visible headed Chromium (`headless: false`, `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`) against an isolated Round 12 verification server (`18165`, mock `18170`), with manual `read_file` visual inspection of every post-fix screenshot and zero UI automated tests added.
6. Scoped exact-path Git commits preserve all foreign staged & unstaged working-tree edits, followed by `git fetch origin main`, merge (if needed), `origin/main..HEAD` audit, and `git push origin main` through `.husky/pre-push` (never `--no-verify`; report transparently if any external foreign dirty file blocks pre-push).

### 3. Hard Constraints (`AGENTS.md`)
- Persist `Recall` and remediation plan in `specs/` before modifying any source code; re-read `Recall` after context compaction.
- Single current implementation and single source of truth; no fallback paths, no legacy compatibility shims, no shadow state, no synthetic/hidden messages, no host-side gates teaching LLM tool selection.
- Strictly positive contract tests only; zero negative tests.
- Zero UI automated tests; UI delivery uses real visible GUI interaction, screenshots, and manual visual inspection.
- Preserve all concurrent foreign working-tree changes in `git status --short`; never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.
- Do not touch foreign dirty files (`interactive-artifact/{persist,schema-base}.ts`, `work-artifact/office-source.ts`, `storage/attachment-store.ts`, `i18n/{en-US,zh-CN}.json`, `packages/sdk/**`).

### 4. Read Materials & Full-Repo Search Summary
- **Astra Reports & Screenshots Read**:
  - `scratch/round12/slice-ao/report.md` (602 HTTP, 13 Task SSE, 80 SQLite, 4 cold restarts -> 7 defects: `AO-01..07`)
  - `scratch/round12/slice-ap/report.md` (567 HTTP, 14 mock SSE, 199 CLI runs, 74 FS/SQLite -> 9 defects: `AP-01..09`)
  - `scratch/round12/slice-aq/report.md` + 6 key defect PNGs visually inspected (`AQ-01..09`, 32 workflow groups, 152 PNGs)
  - `scratch/round12/slice-ar/report.md` + 6 key defect PNGs visually inspected (`AR-01..07`, 22 workflow groups, 16 PNGs)
- **Backend & CLI Source Inspected**:
  - `packages/opencorvus/src/server/{http-app.ts,task-create-preflight.ts,query-schema.ts,routes/{project,mission,orchestrator-mutations,orchestrator-artifacts,right-sidebar-conversation,question}.ts}`
  - `packages/opencorvus/src/engine/{runtime.ts,task-root-fact-store.ts,task-root-ingress-reducer.ts,task-root-disposition.ts,model-task.ts,persist.ts,persist-failures.ts}`
  - `packages/opencorvus/src/orchestrator/{agent.ts,orchestrator-control.ts,invocation-failure.ts}`
  - `packages/opencorvus/src/session/index.ts`, `src/project/project.ts`, `src/scheduler/automation/commands.ts`, `src/browser-use/service.ts`
  - `packages/opencorvus/src/cli/{index.ts,run-error.ts,run-options.ts,cmd/{attach-options,config,sandbox,db,task,status,doctor,question,permission}.ts}`
- **Overlay Source Inspected**:
  - `packages/overlay/src/utils/{dom-utils.ts,browser-dock.ts}`
  - `packages/overlay/src/components/{ViewportContent.tsx,InteractiveArtifactPart.tsx,card-bodies.tsx,ChatComposer.tsx,ChatComposer.toolbar.tsx,ComposerPermissionControl.tsx,ComposerReasoningSelector.tsx,TodoListPart.tsx,WorkspaceSearchPanel.tsx,workspace-search-model.tsx,VcsCommitForm.tsx,BrowserPreviewPanel.tsx,BrowserPreviewPanel.core.ts,BrowserDockLive.tsx,BrowserDevToolsDrawer.tsx,MissionBoard.tsx,MissionBoard.lanes.tsx}`
  - `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`, `components/titlebar/TitlebarMenubar.tsx`, `components/ui/{AutoGrowTextarea.tsx,DropdownMenu.tsx}`
  - `packages/overlay/src/components/settings/{NetworkPanel.tsx,scheduled-automations/controller.ts}`
  - `packages/overlay/src/styles/surfaces/composer.01-input.css`
- **Full-Repo Collision & Cross-Reference Searches**:
  - `git status --short`: confirmed all 31 remediated defects target 100% clean files; only `AP-06` collides with foreign dirty `interactive-artifact/{persist,schema-base}.ts`, `work-artifact/office-source.ts`, and `storage/attachment-store.ts` and is explicitly deferred.
  - `rg`: verified all callers of `hasProjectOwnedPromptControllers`, `retireProjectIdleStandbyPromptControllers`, `exhaustedDisposition`, `gateReason`, and `.todo-progress__sr-only`.

---

## Horizontal Audits of Shared Mechanisms

1. **Project Identity Mutation Ownership Guard (`AO-01`)**:
   - Audited all project-identity-changing / instance-disposing entry points (`server/routes/project.ts`, `server/routes/app.ts`, `server/routes/global.ts`, `server/task-create-preflight.ts`).
   - Shared root cause: `POST /project/current/init-git` checks `retireProjectIdleStandbyPromptControllers()` and `hasProjectOwnedPromptControllers()` before mutating `.git`, whereas `POST /task` ran `prepareTaskCreateDirectory` (`Project.initGit`) BEFORE entering `Instance.provide`, bypassing the guard, mutating disk under an active prompt/question owner, and causing instance teardown to deadlock even the question's own expiry timer.
   - Fix introduces directory-aware ownership guard helpers in `engine/runtime.ts` (resolving existing non-Git project row for the target directory, retiring idle standby owners, and throwing `OwnedPromptControllersError` 409 before mutating disk) used by `prepareTaskCreateDirectory`.
2. **Task-Root Participant Delivery & Terminal Exhaustion Fidelity (`AO-02`, `AO-03`)**:
   - Audited fresh-vs-established Orchestrator control paths in `orchestrator/agent.ts` and `orchestrator/orchestrator-control.ts`: fresh conversations (`materializeCreatorBeforeTypedControl`) omitted `commitParticipantDelivery` from `controlPreflight`, leaving accepted follow-up messages (both user and Continuous Goal controller) stranded in the Task root Session.
   - Audited all 3 `exhaustedDisposition` consumers (`task-root-fact-store.ts`, `task-root-ingress-reducer.ts`, `task-root-disposition.ts`): committed `runtime_error` exhaustion receipts were re-derived as `activation_limit`, causing debug projection lies and repeated `disposition drift` rewrite attempts on scan.
3. **Shared CLI Scalar, Boolean & Limit Option Grammar (`AP-01`, `AP-03`, `AP-04`, `AP-07`, `AP-08`, `AP-09`)**:
   - Audited `cli/index.ts`, `cli/run-error.ts`, `cli/run-options.ts`, `cli/cmd/{attach-options,config,sandbox,db,task,status,doctor}.ts`.
   - Shared root causes: yargs silently collected repeated scalar flags (`--format`, `--preset`, `--mode`, `--dir`, `--workspace`) into arrays that bypassed `=== "json"` / `trim()` / `path.resolve()`, coerced any non-`"true"` boolean literal (`--json=bogus`, `--network=garbage`) to `false`, allowed surplus positional args in `config`, and diverged from `HttpTaskListQuery` leading-zero decimal grammar on `--limit`.
   - Fix introduces shared singleton choice/string/boolean validators used across `attach-options.ts`, `run-options.ts`, `db.ts`, `sandbox.ts`, `status.ts`, `doctor.ts`, `config.ts`, `cli/index.ts`, and `cli/run-error.ts`, and aligns `parseCliPageLimit` with the shared route schema.
4. **Transcript Scroll Ownership, Viewport Stability & Focus Stewardship (`AQ-01..09`, `AR-01..07`)**:
   - Audited `utils/dom-utils.ts` capture-phase keydown, `ViewportContent.tsx` + `InteractiveArtifactPart.tsx` loading-height preservation, `AutoGrowTextarea.tsx` manual-floor isolation, `DropdownMenu.tsx` non-modal composer menus (`AQ-09`), and 6 focus-stewardship losses across `NetworkPanel`, `scheduled-automations`, `BrowserPreviewPanel`, `VcsCommitForm`, `BrowserDevToolsDrawer`, and `MissionBoard`.

---

## Complete 32-Defect Remediation Matrix (31 Clean Fixes + 1 Foreign-Dirty Deferred)

| ID | Sev | Status | Target Files | Root-Cause Fix |
|---|---|---|---|---|
| **AO-01** | P1 | Clean | `engine/runtime.ts`, `server/task-create-preflight.ts`, `server/routes/project.ts` | Check & retire idle standby prompt controllers for target directory's persisted project before `Project.initGit` in `prepareTaskCreateDirectory`; throw `OwnedPromptControllersError` (409) before mutating disk when an active owner (e.g. pending question) exists. |
| **AO-02** | P1 | Clean | `orchestrator/agent.ts` | Pass `commitParticipantDelivery` into `controlPreflight(currentControlMessage, commitParticipantDelivery)` in the `materializeCreatorBeforeTypedControl` branch and skip the redundant `else if (currentSchedulerInputMessageID)` lookup when `currentControlMessage` was already materialized (validating the control message as current visible input). |
| **AO-03** | P2 | Clean | `engine/task-root-fact-store.ts`, `engine/task-root-ingress-reducer.ts`, `engine/task-root-disposition.ts`, `engine/model-task.ts` | Read recorded `context.gateReason` from committed exhausted infrastructure evidence, widen `exhausted` projection reason to include `"runtime_error"`, and reuse committed `exhaustedDisposition.evidenceIDs` in `recordAbsorbingTaskRootIngressDisposition` instead of synthesizing a conflicting gate ID. |
| **AO-04** | P2 | Clean | `session/index.ts` | Make `Session.setArchived` idempotent in transaction: preserve existing `time_archived` when already archived (or already unarchived), publishing `archiveUpdated` only on real transitions while still honoring optional `title` edits. |
| **AO-05** | P3 | Clean | `server/routes/mission.ts` | Validate conflicting query vs body `expectedArchivedAt` before `findMissionDeleteRetention` replay lookup, matching `orchestrator-mutations.ts`. |
| **AO-06** | P3 | Clean | `server/routes/right-sidebar-conversation.ts`, `server/routes/mission.ts`, `server/routes/orchestrator-mutations.ts` | Use `.strict()` schemas on sidebar session PATCH (requiring `title` since it is the sole supported edit) and on Mission/Task title PATCH routes so unknown fields like `{"archived": true}` fail with 400. |
| **AO-07** | P3 | Clean | `server/routes/question.ts` | Correct `GET /question` route description to match live project/directory-scoped behavior. |
| **AP-01** | P2 | Clean | `cli/cmd/attach-options.ts`, `cli/cmd/db.ts`, `cli/run-options.ts`, `cli/run-error.ts` | Add shared singleton choice validator (`coerceSingleChoice`) for `--format` across attach options (`task`/`question`/`permission`), `db`, and `turnOptions`, and keep `executionInvocation` consistent on repeated/invalid format flags. |
| **AP-02** | P2 | Clean | `scheduler/automation/commands.ts` | Skip target-directory `runInTargetProject` initialization during a pure status-only pause (`allowMissingTarget && input.model === undefined && input.reasoningEffort === undefined`) so registered projects with missing directories can still be paused atomically. |
| **AP-03** | P2 | Clean | `cli/cmd/config.ts` | Enforce exact per-action positional arity (`set`: key+value; `get`/`unset`: key only; `path`/`validate`/`edit`: 0 operands; `show`: optional key only) rejecting surplus arguments before any config write. |
| **AP-04** | P2 | Clean | `cli/cmd/sandbox.ts` | Validate `--preset` and `--mode` as singleton choices via shared `coerceSingleChoice` so repeated options fail cleanly with a usage error instead of falling back to defaults or crashing. |
| **AP-05** | P2 | Clean | `cli/cmd/db.ts` | Reject non-finite JavaScript numbers (`Infinity`, `-Infinity`, `NaN`) in `encodeDbJsonCell` / `formatDbQueryOutput` with a structured error naming the row and column before printing any JSON. |
| **AP-06** | P2 | **Deferred (Foreign Dirty)** | `interactive-artifact/{persist,schema-base}.ts`, `work-artifact/office-source.ts`, `storage/attachment-store.ts` | All 4 core schema/persistence files are actively modified by a concurrent task in the shared working tree; deferred to avoid collision. |
| **AP-07** | P3 | Clean | `cli/index.ts`, `cli/run-error.ts`, `cli/cmd/{status,doctor,sandbox,config,db}.ts` | Validate explicit boolean `--flag=value` tokens (`true`/`false` only) and reject contradictory duplicate boolean flags before yargs lossily coerces unknown spellings to `false`. |
| **AP-08** | P3 | Clean | `cli/cmd/attach-options.ts`, `cli/run-options.ts`, `cli/cmd/sandbox.ts` | Validate `--dir` / `-C` / `--cd` and `--workspace` with a shared singleton non-empty string validator so repeated directory flags produce a clean usage error instead of `TypeError`. |
| **AP-09** | P3 | Clean | `cli/cmd/attach-options.ts` | Align `parseCliPageLimit` with the shared `HttpTaskListQuery` / `HttpQueryLimit` decimal grammar (`/^\d+$/`) while retaining singleton string enforcement and range bounds. |
| **AQ-01** | P1 | Clean | `packages/overlay/src/utils/dom-utils.ts` | Exempt composite ARIA navigation widgets (`[role="application"]`, `[role="tree"]`, `[role="treeitem"]`, `[role="listbox"]`, `[role="grid"]`, `[role="tablist"]`) from unmodified capture-phase `Home`/`End`/Arrow transcript scroll-follow interception. |
| **AQ-02** | P1 | Clean | `packages/overlay/src/components/ViewportContent.tsx`, `InteractiveArtifactPart.tsx` | Mark artifact loading fallback with `data-viewport-loading="true"`, hold last settled `min-height` in `ViewportContent` until loading finishes, and never overwrite `owner.height` with transient loading placeholder measurements. |
| **AQ-03** | P2 | Clean | `packages/overlay/src/components/ui/AutoGrowTextarea.tsx` | Temporarily clear `min-height` (`"0px"`) while measuring natural `scrollHeight` in `resize()`, then clear inline `min-height` so CSS `--chat-textarea-height` governs the manual floor cleanly on `Home`, `ArrowUp`/`ArrowDown`, and drag. |
| **AQ-04** | P2 | Clean | `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx` | Handle `ArrowLeft`/`ArrowRight` on a focused closed menubar trigger by moving focus directly to the adjacent trigger in `MENU_IDS` order (wrapping cleanly) instead of letting Kobalte restart at `File`. |
| **AQ-05** | P2 | Clean | `packages/overlay/src/components/workspace-search-model.tsx`, `WorkspaceSearchPanel.tsx` | Preserve `historyCursor` and `historyDraftBeforeStep` when debounced search results arrive for a recalled history entry; only record history and clear browsing state on fresh user edits or explicit search execution. |
| **AQ-06** | P3 | Clean | `packages/overlay/src/components/WorkspaceSearchPanel.tsx` | Disable `Replace all` when applicable planned replacements equal 0 and disable each per-file replace button unless that file has `replacementCount > 0`. |
| **AQ-07** | P2 | Clean | `packages/overlay/src/components/TodoListPart.tsx` | Include visually hidden localized status text (`class="todo-progress__sr-only"`) reusing existing `todo.status.*` keys in every to-do list item. |
| **AQ-08** | P2 | Clean | `packages/overlay/src/components/ChatComposer.tsx` | Give `<AutoGrowTextarea>` an explicit localized message-entry `aria-label` (`props.placeholder?.trim() || t("chat.placeholder")`) and remove duplicate `title={t("chat.tip")}` from the textarea (keeping it on `.chat-textarea-wrap`). |
| **AQ-09** | P2 | Clean | `packages/overlay/src/components/ChatComposer.toolbar.tsx`, `ComposerPermissionControl.tsx`, `ComposerReasoningSelector.tsx` | Pass `modal={false}` to the non-blocking composer picker `DropdownMenu.Root` instances so opening them never sets `aria-hidden="true"` on `#overlayAppHost` while focus is inside the composer. |
| **AR-01** | P2 | Clean | `packages/overlay/src/components/settings/NetworkPanel.tsx` | Track whether Save or Delete owned focus when clicked; on commit (including async config receipt settlement and committed-with-issues warnings), transfer focus to `urlInput` (or `projectScopeTrigger`) while respecting any intervening user focus navigation or scope change. |
| **AR-02** | P2 | **Concurrently Remediated / Verified** | `packages/overlay/src/components/settings/scheduled-automations/controller.ts` | Concurrently fixed in shared working tree (`await load(id, { background: true, authority })`); left untouched in Round 12 commits and independently verified in visible headed Chromium (`ar02-scheduled-run-focus.png`, focus retained on `automation-run-now` after `Succeeded`). |
| **AR-03** | P3 | Clean | `packages/overlay/src/components/BrowserPreviewPanel.tsx` | When Back or Forward reaches the history boundary and disables itself while focused, transfer focus to the enabled opposite direction button or the address input. |
| **AR-04** | P3 | Clean | `packages/overlay/src/components/VcsCommitForm.tsx` | Capture the commit message `<textarea>` ref and restore focus to it after confirming a changed Git scope or branch removes the focused warning button. |
| **AR-05** | P2 | Clean | `packages/overlay/src/components/BrowserDevToolsDrawer.tsx` | Restore focus to the `browser-preview-devtools-toggle` button when closing DevTools from inside the drawer (and support plain `Escape` closing the drawer when search is empty). |
| **AR-06** | P3 | Clean | `packages/overlay/src/utils/browser-dock.ts`, `packages/opencorvus/src/browser-use/service.ts` | Stop hardcoding `headless: true` in `browserDockOpenInput` and `operatorOpen` so the resolved project `browser.headless` preference (`config.headless`, defaulting to `true` when unset) is the single source of truth for isolated browser launches. |
| **AR-07** | P3 | Clean | `packages/overlay/src/components/MissionBoard.tsx` | Add `laneLayoutSignature` reactivity (tracking `layout()` and every lane's mission count across in-place Solid store `reconcile` updates) and extend focus reconciliation to transfer focus from an emptied hidden lane heading to the next visible lane heading, enabled status jump, or board title. |

---

## Verification Ledger

### 1. Isolated Read-Only Astra Audits (`Slices AO–AR`)
- **Slice AO** (`18161`, mock `18166`): 602 HTTP requests, 13 Task SSE streams, 80 SQLite queries, 4 cold restarts -> 7 confirmed defects (`AO-01..07`, 2 P1, 2 P2, 3 P3); 0 repo edits.
- **Slice AP** (`18162`, mock `18167`): 567 HTTP requests, 14 mock SSE streams, 199 CLI runs, 74 FS/SQLite inspections -> 9 confirmed defects (`AP-01..09`, 6 P2, 3 P3); 0 repo edits.
- **Slice AQ** (`18163`, mock `18168`): 32 visible Chromium workflow groups, 152 PNG captures -> 9 confirmed defects (`AQ-01..09`, 2 P1, 6 P2, 1 P3); 0 repo edits.
- **Slice AR** (`18164`, mock `18169`): 22 visible Chromium workflow groups, 16 retained PNG captures -> 7 confirmed defects (`AR-01..07`, 3 P2, 4 P3); 0 repo edits.
- **Audit & Verification Teardown**: `LISTENING_COUNT=0` across ports `18161`–`18170`; `TEMP_COUNT=0` for `%TEMP%\oc-r12-*`.

### 2. Strictly Positive Backend & CLI Contract Tests
- `bun test --cwd packages/opencorvus --timeout 30000 test/harness-round12-astra-remediation.test.ts`: **8/8 PASS** (65 `expect()` assertions, exit 0), covering `AO-01..07`, `AP-01..05`, `AP-07..09`, and `AR-06`.
- `bun test --cwd packages/opencorvus --timeout 30000 test/harness-round11-astra-remediation.test.ts test/harness-slices-op-remediation.test.ts test/cli/run-error.test.ts`: **21/21 PASS** (exit 0).

### 3. Typecheck, Build, i18n & Topology Gates
- `bun run --cwd packages/overlay typecheck`: **0 errors** (exit 0).
- `bun run --cwd packages/overlay build`: **PASSED** (`dist-vite/assets/main-CQMmI7z-.js` + `check:renderer-surface`: `1 assignment, 1 declared global`).
- `bun run --cwd packages/overlay check:i18n`: **PASSED** (`2 locales, 5980 top-level keys`).
- `bun run check:module-topology`, `bun run check:control-lease-owners`, `bun run check:package-topology`, `bun run check:architecture-index`: **PASSED**.

### 4. Visible Headed Chromium Post-Fix Visual Verification (`18165`, mock `18170`)
- Driver: Node.js + `playwright-core@1.65.2` + `chromium-1255/chrome-win64/chrome.exe` (`headless: false`, 1440×900) serving the rebuilt overlay bundle at `http://127.0.0.1:18165/ui`.
- Outcome: **`SUMMARY: 15/15 PASS`**, **`PAGE_ERRORS: []`**, `0` `aria-hidden` console warnings, exit 0. Every post-fix PNG manually visually inspected via `read_file`:
  - **AQ-01** (`aq01-timeline-tree-end.png`): Timeline `End` kept scroll top pinned (`12 -> 12`, `0px` jump) and `data-follow-lock="false"`, selecting `Release` in view (`tlTop=405`).
  - **AQ-02** (`aq02-viewport-scroll-up.png`): Upward wheel `-350px` from `R12 Report Card` smoothly shifted `scrollTop` `682 -> 332` and `docTop` `145 -> 495` (`+350px`) with zero `ViewportContent` collapse (`scrollHeight` constant `3111 -> 3111`).
  - **AQ-03** (`aq03-composer-resize-home.png`): After `End` -> type/delete -> `Home`, empty `#chatTextarea` collapsed cleanly back (`before=26`, `afterHome=32`, `aria-valuenow=42`).
  - **AQ-04** (`aq04-menubar-arrows.png`): Closed focused `View` trigger moved `ArrowRight -> Help`, `ArrowLeft x2 -> Edit` with `aria-expanded="false"`.
  - **AQ-05** (`aq05-search-history.png`): Recalled `Orbit` via `Alt+ArrowUp`, waited `600ms` past search debounce, pressed `Alt+ArrowDown` -> restored `draftBeforeR12`.
  - **AQ-06** (`aq06-zero-replace-disabled.png`): Identical replacement `Orbit -> Orbit` disabled both `Replace all` and per-file replace (`replaceAllDisabled=true`, `replaceFileDisabled=true`).
  - **AQ-07** (`aq07-todo-a11y.png`): All 3 `.msg-todo-item` rows exposed localized `.todo-progress__sr-only` status text (`Completed,`, `In progress,`, `Pending,`) with clean layout.
  - **AQ-08** (`aq08-composer-name.png`): `#chatTextarea` exposed `aria-label="Describe the outcome or finished deliverable you need..."` with `title=null`.
  - **AQ-09** (`aq09-composer-menus.png`): Opening composer dropdown pickers kept `#overlayAppHost` `aria-hidden=null` with `0` console warnings.
  - **AR-01** (`ar01-network-proxy-save-focus.png`, `ar01-network-proxy-delete-focus.png`): Both proxy Save and Delete settled cleanly and transferred focus to `INPUT/network-proxy-url` (verified live fix for async SSE-triggered config refresh timing).
  - **AR-02** (`ar02-scheduled-run-focus.png`): After manual run settled to `Succeeded`, focus remained on `BUTTON[data-ui="automation-run-now"]` (verifying concurrent sibling fix).
  - **AR-03** (`ar03-browser-nav-focus.png`): Embedded Back at history start transferred focus to `browser-preview-forward`; Forward at history end transferred focus to `browser-preview-back`.
  - **AR-04** (`ar04-vcs-scope-confirm-focus.png`): Confirming changed Git commit scope restored focus directly to `TEXTAREA[data-ui="changes-commit-input"]` with draft intact.
  - **AR-05** (`ar05-devtools-close-focus.png`): Closing DevTools from inside the drawer restored focus directly to `BUTTON[data-ui="browser-preview-devtools-toggle"]`.
  - **AR-07** (`ar07-mission-lane-focus.png`): When the sole Running Mission left the Running lane in List mode (`data-empty="true"`), focus transferred from `missionBoardLane-running` to `H2#missionBoardLane-backlog` (verified live fix for Solid store `laneLayoutSignature` reactivity).

### 5. Scoped Commits (Phase A & Phase B)
- **Phase A (Backend, CLI & Positive Contract Tests)**: `cd841e517` (`fix(opencorvus): remediate Round 12 Astra slices AO-AP backend, CLI, and browser launch defects`, 22 files).
- **Phase B (Overlay UI)**: `20398c910` (`fix(overlay): remediate Round 12 Astra slices AQ-AR scroll, viewport, focus, and accessibility defects`, 18 files).

### 6. Explicit Exclusions & Deferrals
- **`AP-06`** (`[FOREIGN-DIRTY / DEFERRED]`): Attachment/interactive/Office filename schema unification overlaps 4 actively modified foreign dirty files (`interactive-artifact/{persist,schema-base}.ts`, `work-artifact/office-source.ts`, `storage/attachment-store.ts`) and was deferred to avoid shared-workspace collision.
- **`AR-02`** (`[CONCURRENTLY REMEDIATED / VISUALLY VERIFIED]`): Fixed concurrently in `scheduled-automations/controller.ts` by a sibling task; preserved untouched and verified visually in Chromium.
