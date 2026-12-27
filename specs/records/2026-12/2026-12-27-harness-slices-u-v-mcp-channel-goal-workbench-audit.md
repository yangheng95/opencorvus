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

### Commit History
| Step | Commit SHA | Scope |
| --- | --- | --- |
| Spec & Index | `b3342db7a` | Audit record, horizontal shared-mechanism analysis, remediation plan, and index links (`specs/README.md`, `specs/records/2026-12/README.md`) |
| Batch A (Backend / Channels / CLI) | `2ce3904d3` | `U-01`–`U-06` + horizontal Slack self-identity & 5-route decimal query limit hardening + 2 positive contract test suites (15 files) |
| Batch B (Overlay UI Workbench) | `2b78ef3eb` | `V-01`–`V-07` + localized `en-US`/`zh-CN` keys + 1 pure-logic contract test suite (20 files) |
| Delivery Ledger Backfill | _This commit_ | Final SHAs, remediation matrix, automated checks, and 13-screenshot visible GUI verification evidence |

### Remediation Matrix (13/13 Confirmed Findings Fixed, 0 Deferred)
| ID | Severity | Area | Root-Cause Fix & Horizontal Coverage |
| --- | --- | --- | --- |
| `U-01` | P2 | Channel identity | Validated non-empty trimmed `user_id` in `MatrixAdapter.whoami()` (`packages/channel-runtime/src/adapters/matrix.ts`) and horizontally in `SlackAdapter.connect()` (`packages/channel-runtime/src/adapters/slack.ts`) before sync/message admission or cursor skipping |
| `U-02` | P2 | LSP cold symbols | Added `LspClient.ensureDocumentOpen(...)` inside per-URI `documentQueue` lock (`packages/opencorvus/src/lsp/client.ts`) and called it from `LspManager.workspaceSymbols` (`packages/opencorvus/src/lsp/manager.ts`) without clobbering already-open authoritative versions |
| `U-03` | P3 | SSE cursor exclusivity | Rejected combining `after_event_sequence` with `after_live_sequence` or `after_live_epoch` in `HttpTaskSessionQuery` (`packages/opencorvus/src/server/query-schema.ts`) with explicit 400 validation error |
| `U-04` | P3 | CLI MCP status | Added `--url` / `--attach` / `--dir` live `GET /mcp` query mode to `opencorvus mcp list` (`packages/opencorvus/src/cli/cmd/mcp.ts`); standalone mode reads config only and labels `configured (runtime state unobserved)` / `disabled by config` without calling `MCP.status()` |
| `U-05` | P3 | HTTP query integer limits | Added `httpQueryLimitWithDefault(...)` preserving OpenAPI `"default"` (`packages/opencorvus/src/server/query-schema.ts`) and migrated all 6 clean `z.coerce.number()` route files (`file.ts`, `vcs.ts`, `squad-reads.ts`, `squad-route-contracts.ts`, `orchestrator-artifacts.ts`, `experimental.ts`) to strict decimal parsing |
| `U-06` | P3 | Artifact Space cursor | Unified `space.ts` cursor parser (`packages/opencorvus/src/server/routes/space.ts`) to require all 4 compound cursor fields for `sort="name"` and reject stray `cursorName` outside `sort="name"` |
| `V-01` | P1 | Goal composer draft retention | Guarded `clearComposerDraftRevision` in `goal-editor.tsx` via `shouldConsumeGoalComposerDraft` (`packages/overlay/src/utils/continuous-goal-submit.ts`) so rewritten modal objectives preserve the user's untouched chat draft |
| `V-02` | P2 | Excel quote-bar clearance | Measured Excel `[data-xlsx-tab-nav]` tab bar (min 32px) and PPTX overview/notes via `computeDocumentSelectionBottomInset` (`packages/overlay/src/utils/document-selection.ts`, `OfficePreview.controller.ts`, `DocumentSelectionActions.tsx`, `DocumentTools.css`) so the floating selection toolbar clears bottom tabs |
| `V-03` | P2 | Multi-match line dismiss label | Added `workspaceSearchDismissRowLabel` (`packages/overlay/src/utils/workspace-search-filter.ts`, `WorkspaceSearchPanel.tsx`) + localized `workspace_search.dismiss_line_matches` distinguishing single-match vs multi-match line exclusion |
| `V-04` | P2 | Mission model provenance | Extended `resolveMissionModel` (`packages/overlay/src/services/composer-model.ts`, `mission-create-model.tsx`, `MissionCreateDialog.tsx`) with `source: "project_config" | "current_composer" | "remembered_selection"` (requiring `hasActiveSessionInDirectory` for `"current_composer"`) and localized provenance notes |
| `V-05` | P3 | Synced draft receipt | Added `resolvePendingMissionDraftReceipt` (`packages/overlay/src/services/mission-board.ts`, `MissionBoard.tsx`) so receipt copy, `aria-label`, and open target stay live-synced with `missionBoardStore.records` after rename/refresh |
| `V-06` | P3 | Search-history a11y | Added `searchHistoryAccessibleLabel` (`packages/overlay/src/components/WorkspaceSearchPanel.history.ts`, `WorkspaceSearchPanel.tsx`) + localized `aria-label`/`title` per mode combination while keeping decorative `Aa`/`ab`/`.*` pills `aria-hidden="true"` |
| `V-07` | P3 | Channel save focus return | Added `resolveChannelEditReturnTarget` (`packages/overlay/src/components/settings/channel-focus.ts`, `ChannelsPanel.controller.tsx`, `ChannelsPanel.tsx`) resolving by `channelID` and preserving focus across reactive catalog replacement |

### Automated & Visual Verification Results
- **Positive Contract & Regression Tests**:
  - `packages/channel-runtime`: `harness-slices-u-v-channel-remediation.test.ts` + `slack-adapter.test.ts` — **5/5 pass** (26 expects).
  - `packages/opencorvus`: `harness-slices-u-v-backend-remediation.test.ts` + `server/artifact-space.test.ts` — **9/9 pass** (89 expects).
  - `packages/overlay`: `harness-slices-u-v-ui-contracts.test.ts` (7/7 pass, 30 expects) + 5 regression suites — **35/35 pass** (175 expects).
- **Static, Build & Contract Checks**:
  - `packages/opencorvus`: `tsc --noEmit` **0 errors**; OpenAPI route parameter parity check across all 13 checked routes **`OUR_ROUTE_PARAM_DIFFS=0`**; `check:module-topology` **PASS** (0 cycles); `check:architecture-index` **PASS**.
  - `packages/overlay`: `check:i18n` **PASS** (2 locales, 5,913 top-level keys); `DocumentTools.css` **0 CSS token errors**; `tsc --noEmit` **0 errors in touched files**; `build:vite` **PASS**.
- **Visible GUI Chromium Verification (`headless: false`, isolated port `17995`, `pageErrors: []`, `consoleErrors: []`)**:
  - All 13 full-viewport PNGs manually visually inspected via `read_file`:
    - `uv01-zh-v01-draft-preserved.png` (`V-01`, `zh-CN` Light `1440×900`): chat draft + `Draft` badge preserved after rewritten continuous-goal submission & project round-trip.
    - `uv02-zh-v02-xlsx-tabs-clear.png`, `uv03-zh-v02-xlsx-sheet-switched.png`, `uv04-en-v02-xlsx-110.png` (`V-02`, `zh-CN` Light `1440×900` + `en-US` Dark `1163×654` @ `110%` zoom): +15px / +12px clearance above Excel worksheet tabs; live click switches sheet to `海岸` (`Station 2`) cleanly with empty composer.
    - `uv05-zh-v06-history.png`, `uv08-en-v06-history.png` (`V-06`, both locales): distinct localized accessible names across `BayKey`, `BayKey Aa`, `BayKey Aa ab`.
    - `uv06-zh-v03-dismiss-line.png`, `uv07-en-v03-dismiss-line.png` (`V-03`, both locales): distinct single-match vs 2-match line exclusion labels (`Exclude this line (2 matches) from results & replace` / `从结果与批量替换中剔除此行（2 处匹配）`).
    - `uv09-zh-v04-mission-provenance.png`, `uv10-en-v04-mission-provenance.png` (`V-04`, both locales): truthful remembered-selection provenance note in draft Mission create modal.
    - `uv11-en-v05-mission-receipt-synced.png` (`V-05`, `en-US` Dark): receipt banner synced to `Saved draft “Cape V2”` + `aria-label="Open Mission: Cape V2"`.
    - `uv12-en-v07-channel-focus.png`, `uv13-zh-v07-channel-focus.png` (`V-07`, both locales): saving Telegram keeps focus on connected `channel-edit-button[data-channel-id="telegram"]`, next Tab moves to Discord `Docs`/`文档`.
- **Hygiene & Resource Cleanup**:
  - Temporary `auth.json` copies deleted (`SCRATCH_ALL_AUTH_LEFT=0`).
  - All isolated audit and verification ports freed (`PORT_17991_FREE=YES`, `PORT_17992_FREE=YES`, `PORT_17993_FREE=YES`, `PORT_17995_FREE=YES`).
