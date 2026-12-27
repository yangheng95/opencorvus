# OpenCorvus Harness Slices U–V Real-Machine Audit & Remediation (MCP / Channels / LSP / Cursor Contracts / Workbench UI)

- **Date**: 2026-12-27
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice U / U-2 (isolated port `17991`, backend/channels/LSP/CLI/SSE) & Slice V (isolated port `17992`, visible GUI Chromium `headless: false` workbench)
- **Executor**: Antigravity (horizontal shared-mechanism audit, root-cause remediation, positive contract tests, isolated port `17995` visible GUI Chromium visual verification)
- **Baseline HEAD at intake**: `b9a33bc1aea615fa24b64d6df801b9bb5e06f705`

---

## Recall

### User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Hard Constraints (`AGENTS.md`)
- Single source of truth per capability: no fallbacks, no legacy compatibility layers, no shadow state, no explicit `any`, no TypeScript suppressions, streaming Large Language Model (LLM) only.
- Focused positive contract tests only (no negative tests asserting "does not happen / not called / absent"; no UI automation tests, DOM/component render tests, snapshots, or Playwright test assertions).
- Visual verification for User Interface (UI) fixes MUST launch a real visible Graphical User Interface (GUI) Chromium window (`headless: false`) via Node.js on an isolated port (`17995`), capture full-viewport screenshots, and manually inspect every screenshot.
- Never touch dirty sibling files in the shared worktree; stage surgical hunks only for shared multi-party files (`packages/overlay/src/i18n/*.json`, `specs/**/README.md`, `packages/sdk/**`).
- Delete all temporary scratch `auth.json` copies before finishing; never leak credentials into logs, specs, or commits; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- Commit every change in clean isolated commits and push to `origin/main` after `git fetch` + merge + full `.husky/pre-push` verification.

### Audit Execution Telemetry (0 Repository Writes)
- **Slice U / U-2 (port `17991`, isolated `home-u` + `work-u` `alpha`/`beta`, `PORT_17991_FREE=YES`)**:
  - 751 Hypertext Transfer Protocol (HTTP) responses (excluding streams), 73 Server-Sent Events (SSE) requests (56 accepted / 17 rejected with 400; 1,338 decoded SSE data frames), 86 journaled SQLite queries, 5 OpenCorvus Command-Line Interface (CLI) runs, 9 live Session submissions + 2 live Tasks (`deepseek/deepseek-flash`, 36 usage rows), 3 server process trees / 2 cold restarts, standalone `MatrixAdapter` + `typescript-language-server` wire controls.
  - 35 clean-file citations verified against HEAD (`CITED_DIRTY=0`, `CITED_DELTA=0`).
  - **6 confirmed clean-source findings** (`U-01`–`U-06`: 2 P2, 4 P3).
- **Slice V (port `17992`, isolated `home-v` + `work-v` `repo-one`/`repo-two`, `PORT_17992_FREE=YES`)**:
  - 195 full-viewport Portable Network Graphics (PNG) screenshots across 12/12 matrix (`en-US` Dark + `zh-CN` Light, `1440×900` + `1280×720`, `90%` / `100%` / `110%` native browser zoom), 0 `pageerror`, 0 console errors, 2,045 same-origin API responses (0 unexpected 4xx/5xx).
  - All 7 primary defect screenshots manually visually verified via `read_file`: `v128-zh-draft-gone.png` (`V-01`), `v130-zh-xlsx-cell.png` (`V-02`), `v143-zh-five-matches.png` (`V-03`), `v173-zh-code-low.png` (`V-04`), `v66-mission-refreshed.png` (`V-05`), `v139-zh-search-history.png` (`V-06`), `v14-channel-next-tab.png` (`V-07`).
  - **7 confirmed clean-source findings** (`V-01`–`V-07`: 1 P1, 3 P2, 3 P3).

### Full-Repo Search & Horizontal Shared-Mechanism Audit
1. **Channel adapter self-identity validation (`U-01`)**: Audited all clean adapters in `packages/channel-runtime/src/adapters/` (excluding sibling-dirty `line.ts`). Found the exact same unvalidated self-identity defect in `packages/channel-runtime/src/adapters/slack.ts:59-62` (`app.client.auth.test()` accepts missing/blank `auth.user_id`, disabling bot self-message filtering). Telegram enforces `botInfo.id` in `grammy`; Discord filters `msg.author.bot`; webhook adapters do not poll `/whoami`. Both `matrix.ts` and `slack.ts` will be hardened under one identity invariant.
2. **LSP `workspace_symbols` cold document initialization (`U-02`)**: Verified `packages/opencorvus/src/lsp/manager.ts:400-414` and `packages/opencorvus/src/lsp/client.ts:426-475,584-595`. `LspClient` tracks opened documents in `documentVersions` and serializes per-URI mutations via `withKeyedLock(this.documentQueue, uri, ...)`. Adding `ensureDocumentOpen()` inside that lock opens a cold representative document (`didOpen` + `didSave`) while preserving any authoritative in-memory version already synced by the editor (`documentVersions.has(uri)`).
3. **Task conversation session cursor exclusivity (`U-03`)**: Grepped all callers of `/task/:taskID/conversation/session/:sessionID` and `HttpTaskSessionQuery` across `packages/opencorvus/` and `packages/overlay/`. Zero callers combine `after_event_sequence` with `after_live_sequence`/`after_live_epoch`. Rejecting the mutually exclusive combination in `HttpTaskSessionQuery` makes both modes explicit and epoch-invariant.
4. **CLI MCP status ownership (`U-04`)**: Audited `packages/opencorvus/src/cli/cmd/mcp.ts`, `attach.ts`, `attach-options.ts`, `mcp/instance-state.ts`, and `server/routes/mcp.ts`. `opencorvus mcp list` currently initializes a fresh `Instance` and calls `MCP.status()`, printing unqualified `Disconnected` for enabled servers even when the running server reports `connected` or `disabled / manual_disconnect`. Adding optional `--url` / `--attach` / `--dir` queries the running server's live `GET /mcp` projection when attached, and labels standalone reads explicitly as local configuration with runtime state unobserved (without calling `MCP.status()` or spawning stdio processes).
5. **Decimal HTTP query limits & integer cursors (`U-05`)**: Grepped `z.coerce.number` across all `packages/opencorvus/src/server/routes/`. In addition to `file.ts` (`/find`, `/find/file`), five more **clean** route modules used `z.coerce.number()` for query limits/offsets/context (`vcs.ts`, `squad-reads.ts`, `squad-route-contracts.ts`, `orchestrator-artifacts.ts`, `experimental.ts`), allowing hex (`0x1`), scientific notation (`1e0`), and blank-string-to-zero coercion. All 6 clean files will migrate to shared `httpQueryLimit` / `decimalCursor`.
6. **Artifact Space compound cursor parser (`U-06`)**: Verified `packages/opencorvus/src/server/routes/space.ts`, `packages/opencorvus/test/server/artifact-space.test.ts`, and `packages/overlay/src/services/artifact-space.ts`. Overlay never sends `cursorName` unless `nextCursor.name` was returned by `sort="name"`. Replacing split `superRefine` + manual cursor assembly with one sort-aware parser enforces complete 4-part cursors for `sort="name"` and rejects stray `cursorName` outside `sort="name"`.
7. **Overlay UI callers & shared primitives (`V-01`–`V-07`)**:
   - `V-01`: Audited all `clearComposerDraftRevision` callers; `goal-editor.tsx:356` is the sole caller that clears a captured composer draft after editing its text in a separate modal without checking whether the submitted objective still matches `draft.revision.entry.text.trim()`.
   - `V-02`: Audited all `DocumentSelectionActions` callers (`FileEditorPane`, `ConversationArtifactInspector`, `FilePreviewArtifact`, `DocumentArtifact`) and inspected `@silurus/ooxml` `XlsxViewer` DOM (`tabBar` `height: 30px` + `1px` border with `[data-xlsx-tab-nav]` at the bottom of `host`, plus `.slide-overview` / `.office-preview__notes` below `.office-preview__stage` for `.pptx`). Passing a measured `bottomInset` into `DocumentSelectionActions` lifts the floating pill cleanly above bottom chrome via `--document-selection-bottom-offset`.
   - `V-03`: Verified `/file/replace-plan` and `excludedLinesForFile` are strictly line-based; deriving row dismiss tooltips/labels from `match.submatches.length` distinguishes single-match vs multi-match line exclusion (`Exclude this line ({{count}} matches)` / `从结果与批量替换中剔除此行（{{count}} 处匹配）`).
   - `V-04`: Verified `resolveMissionModel` is shared by `mission-create-model.tsx` and `app/ledger-missions.ts`. Returning `source: "project_config" | "current_composer" | "remembered_selection"` preserves one selection policy while rendering accurate localized provenance in `MissionCreateDialog.tsx`.
   - `V-05`: Verified `missionBoardStore.records` holds the live `MissionRecord` after rename/refresh; resolving `currentSavedDraftReceipt` against the accepted record keeps banner text, `aria-label`, and `onOpenMission` payload synced.
   - `V-06`: Verified `WorkspaceSearchPanel.history.ts` defines entry identity across `{ pattern, caseSensitive, wholeWord, regex }`; deriving localized accessible labels (`aria-label` + `title`) from those flags differentiates every mode combination while keeping decorative `Aa` / `ab` / `.*` pills `aria-hidden="true"`.
   - `V-07`: Verified `config-load.ts:203` replaces `appStore.channelCatalog.entries` before `updateConfig` resolves, recreating `<SettingsRow>` DOM nodes and detaching the captured Edit trigger before `Dialog.onCloseAutoFocus` runs. Resolving the return target by `channelID` (plus preserving focus across reactive channel-list refreshes) restores keyboard focus directly to the saved channel's Edit button.

### Sibling-Dirty Exclusions
- Zero of the 13 confirmed findings (`U-01`–`U-06`, `V-01`–`V-07`) or their horizontal audit targets are blocked by sibling-dirty files!
- Unclassified Slice U lead (cross-project Task routing on `server/routes/task-event-stream.ts` / `task-history.ts` / `http-app.ts`) remains out of scope because those files are actively dirty in the shared worktree.

---

## Remediation Plan

### Batch A — Backend, Channel Runtime & CLI (`U-01`–`U-06` + Horizontal Audits)
1. **`U-01` + Slack horizontal** (`packages/channel-runtime/src/adapters/matrix.ts`, `packages/channel-runtime/src/adapters/slack.ts`):
   - Validate non-empty trimmed `user_id` in `MatrixAdapter.whoami()` and `SlackAdapter.connect()` (`auth.test()`); fail startup cleanly before admitting sync/messages or skipping cursor persistence.
2. **`U-02`** (`packages/opencorvus/src/lsp/client.ts`, `packages/opencorvus/src/lsp/manager.ts`):
   - Add `LspClient.ensureDocumentOpen(filePath, readText, signal)` inside `withKeyedLock(this.documentQueue, uri, ...)` so cold `workspace_symbols` with a representative `filePath` sends `textDocument/didOpen` without clobbering any already-open authoritative document version.
3. **`U-03`** (`packages/opencorvus/src/server/query-schema.ts` + OpenAPI/SDK description sync if changed):
   - Reject combining `after_event_sequence` with `after_live_sequence` or `after_live_epoch` in `HttpTaskSessionQuery` with a clear 400 validation error and document the exclusivity.
4. **`U-04`** (`packages/opencorvus/src/cli/cmd/mcp.ts`):
   - Support optional `--url` / `--attach` / `--dir` on `opencorvus mcp list` to query a running server's authoritative `GET /mcp` projection; label standalone reads explicitly as local configuration (`configured (runtime state unobserved)` / `disabled by config`) without calling `MCP.status()` or spawning stdio processes.
5. **`U-05` + horizontal clean routes** (`packages/opencorvus/src/server/routes/{file,vcs,squad-reads,squad-route-contracts,orchestrator-artifacts,experimental}.ts`):
   - Replace every remaining `z.coerce.number()` query integer validator with `httpQueryLimit(...)` or `decimalCursor(...)` from `server/query-schema.ts`.
6. **`U-06`** (`packages/opencorvus/src/server/routes/space.ts`):
   - Replace split cursor refinements and manual cursor object construction with a single sort-aware parser/transform enforcing all 4 fields for `sort="name"` and rejecting `cursorName` outside `sort="name"`.
7. **Focused Positive Contract Tests**:
   - `packages/channel-runtime/test/harness-slices-u-v-channel-remediation.test.ts`
   - `packages/opencorvus/test/harness-slices-u-v-backend-remediation.test.ts`

### Batch B — Overlay UI Workbench (`V-01`–`V-07`)
1. **`V-01`** (`packages/overlay/src/utils/continuous-goal-submit.ts`, `packages/overlay/src/components/goal-editor.tsx`):
   - Add `shouldConsumeGoalComposerDraft(...)` and only clear the captured composer draft revision when the submitted objective matches `draft.revision.entry.text.trim()`.
2. **`V-02`** (`packages/overlay/src/components/DocumentSelectionActions.tsx`, `packages/overlay/src/components/DocumentTools.css`, `packages/overlay/src/components/OfficePreview.controller.ts`):
   - Expose measured `bottomInset` from `OfficePreview` (worksheet tab bar / slide overview / notes) via `DocumentSelectionActions` `--document-selection-bottom-offset` so the quote toolbar never occludes worksheet tabs.
3. **`V-03`** (`packages/overlay/src/utils/workspace-search-filter.ts`, `packages/overlay/src/components/WorkspaceSearchPanel.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`):
   - Add `workspaceSearchDismissRowLabel(...)` and localized `workspace_search.dismiss_line_matches` for multi-match lines.
4. **`V-04`** (`packages/overlay/src/services/composer-model.ts`, `packages/overlay/src/components/mission-create-model.tsx`, `packages/overlay/src/components/MissionCreateDialog.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`):
   - Return `source: "project_config" | "current_composer" | "remembered_selection"` from `resolveMissionModel` and display accurate localized provenance in `MissionCreateDialog`.
5. **`V-05`** (`packages/overlay/src/services/mission-board.ts`, `packages/overlay/src/components/MissionBoard.tsx`):
   - Add `resolvePendingMissionDraftReceipt(...)` so the saved-draft receipt dynamically reflects the current `MissionRecord` title, directory, and pillar after rename/refresh.
6. **`V-06`** (`packages/overlay/src/components/WorkspaceSearchPanel.history.ts`, `packages/overlay/src/components/WorkspaceSearchPanel.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`):
   - Add `searchHistoryAccessibleLabel(...)` and bind `aria-label` + `title` on every recent-search chip while keeping short visual badges `aria-hidden="true"`.
7. **`V-07`** (`packages/overlay/src/components/settings/ChannelsPanel.controller.tsx`, `packages/overlay/src/components/settings/ChannelsPanel.tsx`):
   - Add `resolveChannelEditReturnTarget(...)` resolving by `channelID` after catalog refresh (plus focus retention across list updates) so keyboard navigation stays on the saved channel's Edit button.
8. **Focused Positive Pure-Logic Contract Tests**:
   - `packages/overlay/test/harness-slices-u-v-ui-contracts.test.ts`

### Acceptance & Verification Plan
- Run new focused positive contract tests + related regression tests across `packages/channel-runtime`, `packages/opencorvus`, and `packages/overlay`.
- Run `bun run --cwd packages/channel-runtime typecheck` (if script exists), `bun run --cwd packages/opencorvus typecheck`, `bun run --cwd packages/overlay typecheck`, `bun run --cwd packages/overlay check:i18n`, `bun run --cwd packages/overlay check:css-tokens`, `bun run --cwd packages/overlay build:vite`, `bun run check:module-topology`, `bun run check:architecture-index`, `bun run api:routes-check`, and `bun run docs:check`.
- Launch isolated OpenCorvus server on port **`17995`** (`verify-home-uv`, `--project-dir scratch/slices-uv/work-v/repo-one`) and run Node.js visible GUI Chromium (`headless: false`) verification capturing bilingual (`zh-CN` Light + `en-US` Dark, `1440×900` + `1280×720`, `100%` + `110%`) screenshots proving every `V-01`–`V-07` fix (`pageErrors: []`, 0 console errors), manually inspecting every PNG via `read_file`.
- Remove all temporary `auth.json` copies under `scratch/slices-uv/`, verify all audit/verification ports (`17991`, `17992`, `17993`, `17995`) are free, commit cleanly in isolated commits, merge `origin/main`, and push with full hooks.

---

## Delivery Ledger

_To be backfilled after verification, isolated commits, and push._
