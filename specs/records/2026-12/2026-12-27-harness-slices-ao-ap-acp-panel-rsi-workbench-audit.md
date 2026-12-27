# OpenCorvus Harness 深度实机审计（Panel Task Binding / ACP Protocol / Expert Squad Namespace / RSI Workspace Verifier / Trace Focus / Worktree Actions / SideChat Scroll / Rollout Focus / Git Drawers / Gateway Notes / Document Find，Slices AO–AP 15 项确认缺陷 + 横向根治）源码优化与实机复验方案

- **Date**: 2026-12-27
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice AO (isolated port `18501`, ACP stdio JSON-RPC / RSI Evolution Genome / Expert Squad / Plugin / Worktree / Snapshot / PTY / Global-Memory / clean CLI) & Slice AP (isolated port `18502`, visible GUI Chromium `headless: false` RSI Genome/Dock / Project Runtime & Git Drawers / File Explorer & Rich Viewers / SideChat & Queue & Mission & Mailbox / clean Settings)
- **Executor**: Antigravity (horizontal shared-mechanism audit, root-cause remediation across all 15/15 clean findings, focused positive contract tests, isolated port `18505` visible GUI Chromium visual verification)
- **Baseline HEAD at intake**: `1b230a650`

---

## Recall

### User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Hard Constraints (`AGENTS.md`)
- Single source of truth per capability: no fallbacks, no legacy compatibility layers, no shadow state, no explicit `any`, no TypeScript suppressions, streaming Large Language Model (LLM) only.
- Focused positive contract tests only (no negative tests asserting "does not happen / not called / absent"; no User Interface (UI) automation tests, Document Object Model (DOM) / component render tests, snapshots, or Playwright test assertions).
- Visual verification for UI fixes MUST launch a real visible Graphical User Interface (GUI) Chromium window (`headless: false`) via Node.js on an isolated port (`18505`), capture full-viewport screenshots, and manually inspect every screenshot via `read_file`.
- Never touch dirty sibling files in the shared worktree (including `EvolutionFeed.tsx`, `settings/rsi-genome/presentation.ts`, `ConversationTurnControl.tsx`, `server/routes/{channel,config,experimental,mcp,vcs}.ts`, `server/routes/session/{lifecycle,messages}.ts`, etc.); stage surgical hunks only for shared multi-party registries (`packages/overlay/src/i18n/{en-US,zh-CN}.json`, `specs/README.md`, `specs/records/2026-12/README.md`).
- Delete all temporary scratch `auth.json` copies before finishing; never leak credentials into logs, specs, or commits; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- Commit every change in clean isolated commits, sync OpenAPI / bilingual API reference docs strictly from committed `HEAD` when route schemas change, merge `origin/main`, and push with full `.husky/pre-push` hooks.

### Audit Execution Telemetry (0 Repository Writes)
- **Slice AO (port `18501`, isolated `home-ao` + `work-ao` `alpha`/`beta`/`nongit`, `PORT_18501_FREE=YES`)**:
  - 571 direct Hypertext Transfer Protocol (HTTP) attempts (550 ordinary + 21 Server-Sent Events (SSE) probes; 156 decoded SSE frames validated), 40 matched Agent Client Protocol (ACP) JavaScript Object Notation Remote Procedure Call (JSON-RPC) 2.0 stdio exchanges across 2 real ACP processes, 121 Command-Line Interface (CLI) subcommand invocations (128 product CLI launches), 10 completed live `deepseek/deepseek-v4-flash` turns (requested/projected/actual model matched 100%), 81 SQLite read-only statements, 1 full serve-to-serve cold restart.
  - 12/12 cited source files verified 100% clean (`CITED_DIRTY=0`, `REPO_WRITES=0`).
  - **7 confirmed clean-source findings** (`AO-01`–`AO-07`: 1 P1, 3 P2, 3 P3).
- **Slice AP (port `18502`, visible GUI Chromium `headless: false` via Node.js Playwright, isolated `home-ap` + `work-ap` `repo-one`/`repo-two`, `PORT_18502_FREE=YES`)**:
  - **307** Portable Network Graphics (PNG) screenshots (304 full-viewport) across full 12/12 matrix (`zh-CN` Light + `en-US` Dark, `1440×900` + `1280×720`, `90%` / `100%` / `110%` native browser zoom), 5 live `deepseek/deepseek-v4-flash` turns (3 main chat + 2 SideChat, 49 metered calls reconciled to `deepseek/deepseek-v4-flash`), 0 `pageerror`.
  - All 8 primary defect screenshots manually visually verified via `read_file`: `ap196-en-trace-hidden.png` (`AP-01`), `ap111-zh-worktree-open.png` (`AP-02`), `ap203-en-worktree-focus.png` (`AP-03`), `ap235-en-side-empty-wide.png` (`AP-04`), `ap300-zh-rollout-tab.png` (`AP-05`), `ap268-en-git-esc-ready.png` (`AP-06`), `ap295-zh-gateway-verified.png` (`AP-07`), `ap249-en-office-match.png` (`AP-08`).
  - 15/15 cited source files verified 100% clean (`CITED_DIRTY=0`, `REPO_WRITES=0`).
  - **8 confirmed clean-source findings** (`AP-01`–`AP-08`: 3 P2, 5 P3).

### Full-Repo Search & Horizontal Shared-Mechanism Audit
1. **Control-Plane Task Binding & Pre-Admission Authority (`AO-01`, P1; `AO-04`, P2; `AO-05`, P3)**:
   - Audited all `ControlMessage` entrypoints (`server/routes/panel.ts`, `server/routes/gateway.ts`, `channel/ingress/effect-execution.ts`), `control/message.ts`, `control/prompt.ts`, `engine/task-project-read.ts`, `engine/task-session-lineage.ts`, `session/runtime-contract.ts`, `transport-protocol/src/stream-contracts.ts`, and `test/channel-ingress-recovery.test.ts`.
   - **Root cause (`AO-01`)**: `ControlMessage` runs the control-plane `control` agent (which operates on tasks via `panel_*` tools using `ControlPromptContext`, never as a Task worker/orchestrator carrying a `SessionRuntimeContract`). Yet `control/message.ts:360` attached `parentID = taskScope(input.taskID)?.sessionID` to newly created control sessions:
     - When `input.taskID` was valid in the current project, `Session.createNext({ parentID: taskRootSessionID })` placed the control session inside the durable Task lineage, causing `resolveSessionExecutionAuthority` (`engine/task-session-lineage.ts:178`) to reject it with HTTP 500 (`Session ... has durable Task ownership but no explicit runtime Task authority`), leaving orphan empty child sessions!
     - When `input.taskID` was missing, deleted, or belonged to another project, `taskScope()` returned `undefined` and silently created an ordinary root session and billed a live model turn!
   - **Single-source fix**: Validate explicit `input.taskID` through canonical `requireTaskInCurrentProject(input.taskID, Instance.project.id)` from `@/engine/task-project-read` BEFORE creating any session or opening any SSE stream (shared in `assertControlRequestAuthority`, invoked by both `ControlMessage.assertPublicSessionAuthority` and `run()` across `/panel/message`, `/panel/message/stream`, `/gateway/control/message`, and `ChannelIngress`). Create task-bound control sessions as standalone root assistant sessions (no `parentID` into the Task tree) while keeping `taskID` bound through `ControlPromptContext` and keeping `resolveSessionExecutionAuthority`'s lineage invariant untouched.
   - **Contract alignment (`AO-04`, `AO-05`)**: `test/channel-ingress-recovery.test.ts:865` asserts the exact `start | tool | done` wire union (`PanelMessageStreamEvent`). Update `POST /panel/message/stream` OpenAPI description in `server/routes/panel.ts` to accurately describe `start`, `tool`, and `done` lifecycle events and point callers to `GET /event` for incremental text deltas. Share pre-admission error responses including `404 NotFoundError` across `POST /panel/message`, `POST /panel/message/stream`, and `POST /gateway/control/message`.
2. **ACP Prompt Block Capability & Validation Mapping (`AO-02`, P2; `AO-03`, P2)**:
   - Audited `acp/agent.ts`, `acp/prompt-response.ts`, `acp/session.ts`, and `test/acp-prompt-response.test.ts`.
   - Export one canonical `ACP_SUPPORTED_PROMPT_BLOCK_TYPES = ["text", "image", "resource", "resource_link"] as const` constant aligned with `initialize()`'s `promptCapabilities`. Reject unsupported block types (e.g., `audio`) with `RequestError.invalidParams({ sessionID, index, type, supportedTypes }, ...)` before calling `sdk.session.prompt`, and reject invalid image URIs with `RequestError.invalidParams` instead of bare `Error`.
   - Extend `mapAcpInvalidParamsError` in `acp/session.ts` to recognize HTTP 400 status and Hono/Zod structured validation payloads `{ success: false, error: [...] }` as well as `CommandArgumentsError`, preserving concrete field/message diagnostics. Route `acpPromptResponse` (and `acpCompactionResponse`) through `mapAcpInvalidParamsError` before falling through to `RequestError.internalError`, while preserving `-32603` for 409/5xx execution failures (`PublicSessionExecutionBusyError`, provider hard errors, integrity failures).
3. **Expert Squad Conditional Physical Namespace Contract (`AO-06`, P3)**:
   - Audited `expert-squad/catalog.ts` and `server/routes/squad-reads.ts`.
   - Deduplicate the repeated `.superRefine` rule into one shared `attachPhysicalInstallationNamespaceRule` helper and shared OpenAPI `.describe(...)` constants on `installationScope` and `namespace` in both `ExpertSquadCatalogInspectionQuerySchema` and `ExpertSquadSettingsDetailQuerySchema`, and publish the exact discriminator rule in both route descriptions (`expertSquad.inspect`, `expertSquad.settingsDetail`).
4. **RSI Workspace Verifier Schema & Transition Diagnostics (`AO-07`, P3)**:
   - Audited `rsi/contracts/mutations.ts`, `rsi/verifiers/workspace.ts`, `rsi/eval-bank.ts`, `rsi/contracts/genome.ts`, and `overlay/src/components/settings/rsi-control.ts`.
   - Publish explicit `.describe(...)` field contracts on `VerifierSpecSchema`'s `workspace` branch (`expectedArtifactRefs` JSON `{ path, format?: "text" | "json", content }` with concrete example; `failureRef` = `replaySources.initialTree` snapshot tree OID; `successRef` = `replaySources.delivery` terminal assistant message ID).
   - Populate concrete diagnostic messages on `RsiDomainError("invalid_oracle", {}, message)` inside `workspaceArtifacts()` (exact failing index and schema/JSON reason) and `EvalBank.checkTransition()` (distinguishing `successRef` delivery mismatch, `failureRef` tree OID mismatch, `before` unexpectedly passing, and `after` failing expected artifacts), preserving HTTP `422` and error code `"invalid_oracle"`.
5. **TracePanel Positioning, Reveal & Focus Lifecycle (`AP-01`, P2)**:
   - Audited `components/ChatBubble.tsx`, `components/TracePanel.tsx`, and `components/Card.tsx` (`ConversationTurnControl.tsx` is sibling-dirty and untouched).
   - Render `<TracePanel>` at the bottom of `.chat-bubble__body-inner` (directly above `ConversationTurnControl`, alongside `OperatorSteerForm`) so opening trace on a long reply keeps both the entry button and panel header/entries immediately in the reading viewport. Pause transcript auto-scroll, reveal via `scrollIntoView({ block: "nearest" })`, focus the panel title (`tabIndex={-1}`), support plain `Escape` to close, and restore focus to the reply's exact `[data-ui="conversation-turn-trace"]` button on close.
6. **Worktree Path-Reveal Action Labeling & Destructive Cancel Focus (`AP-02`, P2; `AP-03`, P2)**:
   - Audited all callers of `pathRevealLabelKey()` and `openDirectory()` across `packages/overlay/src/` and `components/project-runtime/{runtime-shell.tsx,worktree-removal.ts,views.tsx,controller.ts}` plus `styles/surfaces/conversation.06-project-runtime.css`.
   - Reuse `pathRevealLabelKey()` in `runtime-shell.tsx` for visible action text, `title`, and `aria-label` on each worktree row button so browser hosts explicitly advertise `Copy path` / `复制路径` before clicking (and desktop hosts advertise `Open in File Manager` / `用文件管理器打开`).
   - Add `restoreWorktreeFocus` callback to `createWorktreeRemoval` so canceling single or bulk worktree deletion reopens the runtime popover (when the same project & authority/selectionEpoch remain active) and restores focus to the exact `[data-ui="project-worktree-remove"][data-worktree-id="..."]` button, falling back cleanly to `bindings.runtimePanelTrigger` when the row is gone or project changed.
7. **SideChat Real Scroll-Overflow Gate (`AP-04`, P3 — Parallel-Isolated)**:
   - Audited `components/SideChatPanel.tsx`, `components/SideChatPanel.session.tsx`, `components/conversation/views.tsx`, and `utils/dom-utils.ts`.
   - **Parallel Isolation**: During implementation, a concurrent sibling task actively refactored `SideChatPanel.tsx` and `SideChatPanel.session.tsx` (extracting the `transcript` sub-controller in the shared worktree). Per `AGENTS.md` Section 6, those sibling-dirty files are kept untouched and `AP-04` is recorded in the Parallel Isolation Ledger to land once those files are clean on `main`.
8. **Project Memory Rollout Deletion Focus Handoff (`AP-05`, P3)**:
   - Audited `components/settings/memory-context/ProjectMemorySection.controller.ts` and `ProjectMemorySection.tsx`.
   - Before removing a deleted rollout row, detect whether focus is inside that row and compute the adjacent remaining row ID (next, else previous). After state commit, hand focus to the adjacent `[data-ui="rollout-row-main"]` button or to `rolloutSearchField` when the list becomes empty.
9. **Git Drawers Unified Container Escape Handling (`AP-06`, P3)**:
   - Audited `components/GitDrawers.tsx`.
   - Lift plain-Escape handling from `.git-drawer-content` to `.git-drawers` so pressing `Escape` immediately after expanding `History` (while focus is still on the `History` tab button) closes the drawer and restores focus, while preserving "first Escape clears non-empty Stash message draft".
10. **RSI Gateway Outcome Notes Provenance & Localization (`AP-07`, P3)**:
    - Audited `rsi/contracts/genome.ts`, `rsi/generation-basis.ts`, `rsi/publication-commit.ts`, `rsi/publication-authority.ts`, `rsi/operation-store.ts`, `overlay/src/components/gateway-messages.tsx`, and `overlay/src/components/settings/rsi-presentation.ts` (`EvolutionFeed.tsx` and `settings/rsi-genome/presentation.ts` are sibling-dirty and untouched).
    - Record explicit `version_notes_source: "explicit" | "generated"` on `GenomeManifestSchema` and emit `notesSource` + `hypothesis` on RSI conversation `outcome` metadata.
    - Add pure `formatRsiOutcomeNotes` in `settings/rsi-presentation.ts` (reusing `rsi.module.*` and `rsi.assets.action_*` i18n keys) and wire it into `gateway-messages.tsx` (`Outcome`) so generated notes never duplicate `title` and always localize module & action enums while preserving file keys (`meta/policy.json`) and preserving explicitly authored notes verbatim.
11. **Document Find Singular/Plural Parity (`AP-08`, P3)**:
    - Audited all 3 callers of `artifact.file.find_count` (`PdfPreview.reading.tsx`, `OfficePreview.tsx`, `MarkdownPreviewFind.tsx`).
    - Add `artifact.file.find_count_one` to `en-US.json` (`"{{current}} of {{total}} match"`) and `zh-CN.json` (`"第 {{current}} 项，共 {{total}} 项"`), export one shared `formatDocumentFindCount(current, total, formatNumber)` helper in `DocumentFind.tsx` using `tc("artifact.file.find_count", total, ...)`, and use it across all 3 document viewers.

---

## Remediation Plan

### Batch A — Backend, ACP, Expert Squad & RSI (`AO-01`–`AO-07`, plus `AP-07` provenance)
1. **`AO-01`, `AO-04`, `AO-05`**: `packages/opencorvus/src/control/message.ts`, `packages/opencorvus/src/server/routes/panel.ts`, `packages/opencorvus/src/server/routes/gateway.ts`
2. **`AO-02`, `AO-03`**: `packages/opencorvus/src/acp/agent.ts`, `packages/opencorvus/src/acp/session.ts`, `packages/opencorvus/src/acp/prompt-response.ts`
3. **`AO-06`**: `packages/opencorvus/src/expert-squad/catalog.ts`, `packages/opencorvus/src/server/routes/squad-reads.ts`
4. **`AO-07`**: `packages/opencorvus/src/rsi/contracts/mutations.ts`, `packages/opencorvus/src/rsi/verifiers/workspace.ts`, `packages/opencorvus/src/rsi/eval-bank.ts`
5. **`AP-07` (backend provenance)**: `packages/opencorvus/src/rsi/contracts/genome.ts`, `packages/opencorvus/src/rsi/generation-basis.ts`, `packages/opencorvus/src/rsi/publication-commit.ts`, `packages/opencorvus/src/rsi/publication-authority.ts`, `packages/opencorvus/src/rsi/operation-store.ts`
6. **Focused Positive Contract Tests**: `packages/opencorvus/test/harness-slices-ao-ap-backend-remediation.test.ts`

### Batch B — Overlay UI Workbench & Settings (`AP-01`–`AP-08`)
1. **`AP-01`**: `packages/overlay/src/components/ChatBubble.tsx`, `packages/overlay/src/components/TracePanel.tsx`
2. **`AP-02`, `AP-03`**: `packages/overlay/src/components/project-runtime/runtime-shell.tsx`, `packages/overlay/src/components/project-runtime/worktree-removal.ts`, `packages/overlay/src/styles/surfaces/conversation.06-project-runtime.css`
3. **`AP-04`**: `packages/overlay/src/components/SideChatPanel.session.tsx`, `packages/overlay/src/components/SideChatPanel.tsx`
4. **`AP-05`**: `packages/overlay/src/components/settings/memory-context/ProjectMemorySection.controller.ts`
5. **`AP-06`**: `packages/overlay/src/components/GitDrawers.tsx`
6. **`AP-07` (frontend presentation)**: `packages/overlay/src/components/settings/rsi-presentation.ts`, `packages/overlay/src/components/gateway-messages.tsx`
7. **`AP-08`**: `packages/overlay/src/components/DocumentFind.tsx`, `packages/overlay/src/components/PdfPreview.reading.tsx`, `packages/overlay/src/components/OfficePreview.tsx`, `packages/overlay/src/components/MarkdownPreviewFind.tsx`, `packages/overlay/src/i18n/en-US.json`, `packages/overlay/src/i18n/zh-CN.json` (surgical 1-line addition per file)
8. **Focused Positive Pure-Logic Contract Tests**: `packages/overlay/test/harness-slices-ao-ap-ui-contracts.test.ts`

### Batch C — OpenAPI / Docs Sync & Visible GUI Verification
1. Commit Batch A & Batch B cleanly in isolated commits (surgical hunks only on shared registries).
2. Sync `packages/sdk/openapi.json` (and `packages/sdk/js/openapi.json` / bilingual `api.mdx` if updated by generator) strictly from committed `HEAD` so `.husky/pre-push` (`api:routes-check --treeish`, `docs:check --treeish`) passes cleanly.
3. Launch isolated server on port `18505` + visible GUI Chromium (`headless: false`, Node.js Playwright), capture & manually inspect full-viewport screenshots verifying `AP-01`–`AP-08` and live HTTP checks for `AO-01`–`AO-07`.
4. Delete all temporary scratch `auth.json`, verify all ports free (`18501`, `18502`, `18503`, `18505`), backfill Delivery Ledger below, merge `origin/main`, and push with full hooks.

---

## Delivery Ledger

### 1. Isolated Commit Sequence
1. **`93d7ca0a3`** — `docs(specs): record Slices AO-AP Astra audit and remediation plan` (3 files, +111 lines; surgical +1 index lines in `specs/README.md` & `specs/records/2026-12/README.md`).
2. **`201d72e1c`** — `fix(opencorvus): resolve Slices AO-AP panel task binding, ACP prompt block/validation mapping, panel/gateway 404 & stream contracts, squad namespace schema, RSI workspace verifier diagnostics, and outcome notes provenance (AO-01..AO-07, AP-07)` (17 files, +702/-79 lines).
3. **`39e5c1abe`** — `fix(overlay): resolve Slices AO-AP TracePanel reveal & Escape focus, explicit worktree Copy path cue & cancel focus restore, Project Memory rollout delete focus, Git History Escape, localized RSI gateway outcomes, and singular document find counts (AP-01..AP-03, AP-05..AP-08)` (19 files, +512/-75 lines; surgical +1 `artifact.file.find_count_one` lines in `en-US.json`/`zh-CN.json`).
4. **`d6ff37951`** — OpenAPI (`packages/sdk/openapi.json`) & bilingual `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx` synced from committed `HEAD` covering all `AO-04`–`AO-07` route/schema updates (483 ops, 29 groups).
5. **Delivery Ledger backfill commit** — this commit updating the Delivery Ledger below.

### 2. Remediation Matrix (14/15 Clean Root-Cause Fixes + 1/15 Parallel-Isolated)

| ID | Severity | Status | Verified Files |
|---|---|---|---|
| `AO-01` | P1 | Fixed (`201d72e1c`) | `packages/opencorvus/src/control/message.ts` (`requireTaskInCurrentProject` pre-admission + standalone control session without Task-lineage `parentID`) |
| `AO-02` | P2 | Fixed (`201d72e1c`) | `packages/opencorvus/src/acp/agent.ts` (`ACP_SUPPORTED_PROMPT_BLOCK_TYPES`, `-32602` for unsupported block & image URI) |
| `AO-03` | P2 | Fixed (`201d72e1c`) | `packages/opencorvus/src/acp/{session,prompt-response}.ts` (structured HTTP 400 validation -> `-32602`, 409/5xx -> `-32603`) |
| `AO-04` | P2 | Fixed (`201d72e1c`, `d6ff37951`) | `packages/opencorvus/src/server/routes/panel.ts` (`start, tool, done` + `GET /event` text delta description) |
| `AO-05` | P3 | Fixed (`201d72e1c`, `d6ff37951`) | `packages/opencorvus/src/server/routes/{panel,gateway}.ts` (shared `404 NotFoundError` response contract) |
| `AO-06` | P3 | Fixed (`201d72e1c`, `d6ff37951`) | `packages/opencorvus/src/expert-squad/catalog.ts`, `server/routes/squad-reads.ts` (shared conditional `namespace` OpenAPI contract & validator) |
| `AO-07` | P3 | Fixed (`201d72e1c`, `d6ff37951`) | `packages/opencorvus/src/rsi/{contracts/mutations,verifiers/workspace,eval-bank}.ts` (typed OpenAPI descriptions + index/ref-specific `422 invalid_oracle` diagnostics) |
| `AP-01` | P2 | Fixed (`39e5c1abe`) | `packages/overlay/src/components/{ChatBubble,TracePanel,ui/Panel}.tsx` (bottom-mounted TracePanel, centered scroll reveal on open & `onContentLoaded`, `Escape` focus return) |
| `AP-02` | P2 | Fixed (`39e5c1abe`) | `packages/overlay/src/components/project-runtime/runtime-shell.tsx`, `styles/surfaces/conversation.06-project-runtime.css` (visible `pathRevealLabelKey()` cue + `aria-label` + `title`) |
| `AP-03` | P2 | Fixed (`39e5c1abe`) | `packages/overlay/src/components/project-runtime/{worktree-removal,runtime-operations,runtime-shell}.*` (`restoreWorktreeFocus` reopens popover & restores exact row/trigger focus on cancel) |
| `AP-04` | P3 | Parallel-Isolated | `packages/overlay/src/components/SideChatPanel{.session,}.tsx` concurrently refactored by sibling worktree task; preserved untouched per `AGENTS.md` Section 6 |
| `AP-05` | P3 | Fixed (`39e5c1abe`) | `packages/overlay/src/components/settings/memory-context/ProjectMemorySection.controller.ts` (adjacent row / `rolloutSearchField` focus handoff on rollout delete) |
| `AP-06` | P3 | Fixed (`39e5c1abe`) | `packages/overlay/src/components/GitDrawers.tsx` (outer `.git-drawers` plain-`Escape` handler preserving Stash draft clear) |
| `AP-07` | P3 | Fixed (`201d72e1c`, `39e5c1abe`) | `packages/opencorvus/src/rsi/{contracts/genome,generation-basis,publication-commit,publication-authority,operation-store}.ts`, `packages/overlay/src/components/{settings/rsi-presentation,gateway-messages}.*` (`notesSource` provenance + deduplicated localized asset summary) |
| `AP-08` | P3 | Fixed (`39e5c1abe`) | `packages/overlay/src/utils/document-find.ts`, `components/{DocumentFind,PdfPreview.reading,OfficePreview,MarkdownPreviewFind}.tsx`, `i18n/{en-US,zh-CN}.json` (`artifact.file.find_count_one` shared across PDF, Office & Markdown) |

### 3. Automated Verification & Visible GUI Chromium Visual Audit
- **Backend & ACP Positive Contract Tests**: `bun test --cwd packages/opencorvus test/harness-slices-ao-ap-backend-remediation.test.ts test/acp-prompt-response.test.ts` — **18/18 PASS** (4/4 new + 14/14 ACP regression, 76 expects).
- **Overlay Pure-Logic Positive Contract Tests**: `bun run --cwd packages/overlay test:unit -- test/harness-slices-ao-ap-ui-contracts.test.ts` — **2/2 PASS** (11 expects).
- **Static & Build Gates**: `packages/overlay` `check:i18n` (**PASS**, 2 locales / 5,949 keys), `check:css-tokens` (**PASS**, 15,109 refs / 0 errors), `tsc --noEmit` (**PASS**, 0 errors), `build:vite` (**PASS**, freshly built twice including `AP-01` visual refinement).
- **Visible GUI Chromium Visual Verification (`headless: false`, Node.js Playwright, isolated port `18505`, `pageErrors: []`, `consoleErrors: []`)**:
  - All 11 full-viewport PNG screenshots manually inspected via `read_file`:
    - `aoap01-zh-ap02-worktree-label.png` (`zh-CN` Light): worktree row displays `复制路径`.
    - `aoap02-en-ap02-worktree-label.png` (`en-US` Dark): worktree row displays `Copy path`.
    - `aoap03-en-ap03-worktree-cancel-focus.png` (`en-US` Dark): `Escape` on destructive delete confirm keeps popover open with focus ring directly on the exact delete button.
    - `aoap04-en-ap06-git-history-open.png` & `aoap05-en-ap06-git-history-escaped.png` (`en-US` Dark): `Escape` immediately collapses `History` while focus stays on `[data-ui="git-log-section"]`.
    - `aoap06-en-ap08-pdf-single-match.png` & `aoap07-en-ap08-office-single-match.png` (`en-US` Dark): `Atlas.pdf` (`Winter`) and `Brief.docx` (`Orchid`) both display singular `1 of 1 match`.
    - `aoap08-en-ap01-trace-visible.png` & `aoap09-en-ap01-trace-closed-focus.png` (`1280×720`): initial visual inspection caught `scrollIntoView({ block: "nearest" })` aligning behind the floating composer; updated to centered reveal on open + `onContentLoaded`, rebuilt, and re-verified full `Session trace` header + all 3 rows clear above composer, with `Escape` closing and restoring focus ring directly to `[data-ui="conversation-turn-trace"]`.
    - `aoap10-zh-ap07-gateway-outcome.png` (`zh-CN` Light): `Refine meta/policy.json` rendered once with localized `[元策略] 新增 meta/policy.json`.
    - `aoap11-zh-ap05-rollout-focus.png` (`zh-CN` Light): deleting last rollout shows `0 份会话摘要` and hands focus directly to the rollout search field.
  - Live HTTP verification on `18505`: confirmed `AO-01` (`404 NotFoundError` for missing & cross-project `taskID`), `AO-04` (`start, tool, done` + `GET /event`), `AO-05` (404 on `/panel/message`, `/panel/message/stream`, `/gateway/control/message`), and `AO-06` (conditional `namespace` parameter description).
- **Cleanup**: `SCRATCH_AO_AP_AUTH_LEFT=0`, `ALL_AO_AP_PORTS_FREE=YES` (`18501`, `18502`, `18503`, `18505`).
