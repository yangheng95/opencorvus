# OpenCorvus Harness Slices W–X Real-Machine Audit & Remediation (Sidebar Search / Proxy 400 / Mailbox / Global Automations / Heavy Viewers & Table UX)

- **Date**: 2026-12-27
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice W (isolated port `18481` / stub `18483`, backend/automations/squads/memory/export/mailbox/provider) & Slice X (isolated port `18482`, visible GUI Chromium `headless: false` heavy viewers & workbench)
- **Executor**: Antigravity (horizontal shared-mechanism audit, root-cause remediation, positive contract tests, isolated port `18485` visible GUI Chromium visual verification)
- **Baseline HEAD at intake**: `5d4b12fb18e30f8b93baa38b61993f3fe58f3ed5` (review HEAD `97406223b`)

---

## Recall

### User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Hard Constraints (`AGENTS.md`)
- Single source of truth per capability: no fallbacks, no legacy compatibility layers, no shadow state, no explicit `any`, no TypeScript suppressions, streaming Large Language Model (LLM) only.
- Focused positive contract tests only (no negative tests asserting "does not happen / not called / absent"; no UI automation tests, DOM/component render tests, snapshots, or Playwright test assertions).
- Visual verification for User Interface (UI) fixes MUST launch a real visible Graphical User Interface (GUI) Chromium window (`headless: false`) via Node.js on an isolated port (`18485`), capture full-viewport screenshots, and manually inspect every screenshot.
- Never touch dirty sibling files in the shared worktree; stage surgical hunks only for shared multi-party files (`packages/overlay/src/i18n/*.json`, `specs/**/README.md`).
- Delete all temporary scratch `auth.json` copies before finishing; never leak credentials into logs, specs, or commits; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- Commit every change in clean isolated commits, sync OpenAPI/SDK/API docs strictly from committed `HEAD` when route schemas change, merge `origin/main`, and push with full `.husky/pre-push` hooks.

### Audit Execution Telemetry (0 Repository Writes)
- **Slice W (port `18481` / stub `18483`, isolated `home-w` + `work-w` `alpha`/`beta`, `PORT_18481_FREE=YES`, `PORT_18483_FREE=YES`)**:
  - 717 Hypertext Transfer Protocol (HTTP) probes (716 responses), 12 Server-Sent Events (SSE) streams (161 `message.part.delta` frames), 19 Command-Line Interface (CLI) probes, 28 live `deepseek/deepseek-flash` turns, 106 SQLite queries, 133 local stub provider requests, 1 cold restart (both overdue scheduled automations `coldA`/`coldB` recovered exactly once).
  - 15/15 cited source files verified 100% clean (`CITED_DIRTY=0`, `REPO_WRITES=0`).
  - **3 confirmed clean-source findings** (`W-01`–`W-03`: 1 P2, 2 P3).
- **Slice X (port `18482`, isolated `home-x` + `work-x` `repo-one`/`repo-two`, `PORT_18482_FREE=YES`)**:
  - 233 full-viewport Portable Network Graphics (PNG) screenshots across 12/12 matrix (`zh-CN` Light + `en-US` Dark, `1440×900` + `1280×720`, `90%` / `100%` / `110%` native browser zoom), 7 live `deepseek/deepseek-flash` conversation inputs (23 provider usage events), 0 `pageerror`.
  - All 7 primary defect screenshots manually visually verified via `read_file`: `x201-md-clear.png` (`X-01`), `x71-csv-focus.png` (`X-02`), `x43-quote-covered.png` (`X-03`), `x216-automation-result-zh.png` (`X-04`), `x183-tab-forward.png` (`X-05`), `x52-zip-open.png` (`X-06`), `x194-quote-draft.png` (`X-07`).
  - **7 confirmed clean-source findings** (`X-01`–`X-07`: 4 P2, 3 P3).

### Full-Repo Search & Horizontal Shared-Mechanism Audit
1. **Raw SQLite `LIKE` search audit (`W-01`)**: Grepped `.like(` and ` LIKE ` across all `packages/opencorvus/src/`. `packages/opencorvus/src/chat/session.ts:205` is the **sole** remaining raw unescaped `like(...)` search call; `/session` and `/session/global` already share `literalSessionSearchCondition` (`packages/opencorvus/src/session/session-queries.ts:54`) using `unicodeCaseInsensitiveGlob`. Unifying `chat/session.ts` onto `literalSessionSearchCondition` aligns all four session-list endpoints with zero cycles.
2. **HTTP 400 OpenAPI schema audit (`W-02`)**: Audited every custom `400:` response declaration across `packages/opencorvus/src/server/routes/`. Every other route with a `validator(...)` (including `provider.ts:351`, `global-provider-routes.ts:519`, `global.ts`, `project.ts`, `question.ts`, `skill.ts`, `squad-reads.ts`, `session/lifecycle.ts`, `session/messages.ts`) already includes `BAD_REQUEST_SCHEMA` in its 400 union. `packages/opencorvus/src/server/routes/config.ts:181` (`/config/proxy/test`) is the sole outlier omitting `BAD_REQUEST_SCHEMA`.
3. **Mailbox `task.settled` projection (`W-03`)**: Audited `engine/mailbox.ts`, `engine/task-idle-settlement.ts`, `session/session.sql.ts`, and `overlay/src/utils/mailbox-presentation.ts`. `ProtocolEvent` for `task.settled` already stores `payload.assistantMessageID`. Batch-loading visible non-ignored, non-synthetic text parts from `PartTable` once per `listMailbox` call resolves real bounded assistant outcomes into `MailboxItem.body` for both display and `GET /mailbox?search=...`, with an explicit neutral fallback when a settlement has no visible text output (keeping `ProtocolEvent` rows immutable).
4. **Global automation conversation title (`X-04`)**: Audited `scheduler/automation/wake.ts`, `scheduler/automation/contracts.ts`, `chat/global-chat-service.ts`, `chat/session.ts`, and `server/server.ts`. Project-scoped automations already pass `job.name` into `ensureAutomationTargetSession`, whereas `wake.ts:187` omitted `title: job.name` on the global path because `GlobalConversationCreator` and `GlobalConversationService.create` did not accept `title`. Threading optional `title` through both contracts persists the automation name at initial session creation while preserving later user renames.
5. **Document find clear atomicity (`X-01`)**: Audited `MarkdownPreviewFind.tsx`, `DocumentFind.tsx`, and `PdfPreview.controller.tsx`. PDF find already routes `onClear` through `find("")`; `MarkdownPreviewFind.tsx:133-134` is the sole unbatched `setIndex(0); setQuery("")` causing a transient scroll back to match 0 before query clears.
6. **Table preview post-commit reveal & Tab traversal (`X-02`, `X-05`)**: Audited `WorkspaceTablePreview.tsx` and `TableArtifact.tsx`. Extracting pure helpers in `packages/overlay/src/utils/table-navigation.ts` (`resolveTablePostCommitTarget`, `computeScrollRevealTop`) handles both directional `Tab`/`Shift+Tab` advancement across current visible editable cells and sticky-header-aware nearest-edge scroll reveal strictly within the table's `role="region"` scroll container (never scrolling outer workbench ancestors).
7. **Collision-free floating document selection toolbar (`X-03`)**: Audited `DocumentSelectionActions.tsx`, `DocumentTools.css`, `PdfPage.tsx`, `OfficePreview.controller.ts`, and `utils/document-selection.ts`. Extending `createDocumentSelection` / `observeSelection` to pass a live `getSelectionRect` callback and computing collision-free vertical offset (`computeSelectionToolbarPlacement`) lifts the floating toolbar cleanly above overlapping bottom-edge selections across **PDF, Markdown, DOCX, PPTX, XLSX, and CSV** while preserving the `V-02` minimum Excel worksheet tab clearance (`baseBottomOffset`) and recalculating on scroll, resize, and comment-input expansion.
8. **ZIP directory count unit coherence (`X-06`)**: Audited `services/zip-archive.ts`, `components/ZipPreview.tsx`, and `test/zip-archive.test.ts`. Separating declared directory entries (`directories`, where `files + directories === entries.length`) from inferred nested folder prefixes (`logicalDirectories`) eliminates the headline vs member-counter contradiction (`3 files · 1 folder (3 folder paths)` above `Showing 4 / 4 members`).
9. **Singular/plural document quotation labels (`X-07`)**: Audited `services/right-dock-chat-bridge.ts`, `test/right-dock-chat-bridge.test.ts`, and `i18n/{en-US,zh-CN}.json`. Adding singular keys `document.page`, `document.line`, and `document.slide` fixes single-page PDF/DOCX headers, per-page multi-page PDF prefixes, single-slide PPTX headers, and single-line Markdown headers horizontally.

### Sibling-Dirty Exclusions
- Zero of the 10 confirmed findings (`W-01`–`W-03`, `X-01`–`X-07`) are blocked by sibling-dirty files (`TARGET_CLEAN_CHECK_DONE=YES`).

---

## Remediation Plan

### Batch A — Backend (`W-01`, `W-02`, `W-03`, `X-04`)
1. **`W-01`** (`packages/opencorvus/src/chat/session.ts`):
   - Replace raw `like(...)` on `SessionTable.title` and `SessionTable.id` with `literalSessionSearchCondition` from `@/session/session-queries`.
2. **`W-02`** (`packages/opencorvus/src/server/routes/config.ts`):
   - Update `POST /config/proxy/test` 400 OpenAPI schema to `z.union([BAD_REQUEST_SCHEMA, NetworkProxyTestResponse])`.
3. **`W-03`** (`packages/opencorvus/src/engine/mailbox.ts`):
   - Batch-resolve `PartTable` visible non-ignored, non-synthetic text excerpts for `task.settled` events carrying `assistantMessageID` via `formatSettledAssistantExcerpt(...)`, with an explicit neutral fallback when no visible text exists, shared identically by list projection and `GET /mailbox?search=...`.
4. **`X-04`** (`packages/opencorvus/src/scheduler/automation/contracts.ts`, `packages/opencorvus/src/chat/global-chat-service.ts`, `packages/opencorvus/src/scheduler/automation/wake.ts`):
   - Pass optional `title` through `GlobalConversationCreator` and `GlobalConversationService.create`, supplying `title: job.name` when global automations create their target conversation.
5. **Focused Positive Contract Tests**:
   - `packages/opencorvus/test/harness-slices-w-x-backend-remediation.test.ts`

### Batch B — Overlay UI Workbench (`X-01`, `X-02`, `X-03`, `X-05`, `X-06`, `X-07`)
1. **`X-01`** (`packages/overlay/src/components/MarkdownPreviewFind.tsx`):
   - Wrap query+index updates (`onValueChange`, `onClear`, `close`) in `batch(...)` so clearing search never transiently scrolls to match 0.
2. **`X-02` & `X-05`** (`packages/overlay/src/utils/table-navigation.ts`, `packages/overlay/src/components/WorkspaceTablePreview.tsx`):
   - Add pure `resolveTablePostCommitTarget(...)` for `Tab`/`Shift+Tab` directional traversal across visible editable cells (keeping `Enter`/`Escape` on the committed record) and `computeScrollRevealTop(...)` to reveal the resolved cell cleanly inside the table scroll container beneath the sticky header before calling `focus({ preventScroll: true })`.
3. **`X-03`** (`packages/overlay/src/utils/document-selection.ts`, `packages/overlay/src/components/DocumentSelectionActions.tsx`):
   - Add pure `computeSelectionToolbarPlacement(...)` and live range-rect measurement inside `observeSelection` / `createDocumentSelection`, recalculating on scroll, resize, and comment expansion so the floating quote toolbar lifts above footer selections without occluding selected text or bottom worksheet tabs.
4. **`X-06`** (`packages/overlay/src/services/zip-archive.ts`, `packages/overlay/src/components/ZipPreview.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`, `packages/overlay/test/zip-archive.test.ts`):
   - Count declared directory entries in `ZipDirectory.directories` (`files + directories === entries.length`), expose inferred prefix count in `ZipDirectory.logicalDirectories`, and display explicit localized summary when nested folder paths exceed declared folder records.
5. **`X-07`** (`packages/overlay/src/services/right-dock-chat-bridge.ts`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`, `packages/overlay/test/right-dock-chat-bridge.test.ts`):
   - Add localized singular keys `document.page`, `document.line`, and `document.slide`, using singular labels for single-page PDF/DOCX, per-page PDF prefixes, single-slide PPTX, and single-line Markdown quotations.
6. **Focused Positive Pure-Logic Contract Tests**:
   - `packages/overlay/test/harness-slices-w-x-ui-contracts.test.ts`

### Acceptance & Verification Plan
- Run new focused positive contract tests + related regression suites in `packages/opencorvus` and `packages/overlay`.
- Run `bun run --cwd packages/opencorvus typecheck`, `bun run --cwd packages/overlay typecheck`, `bun run --cwd packages/overlay check:i18n`, `bun run --cwd packages/overlay check:css-tokens`, `bun run --cwd packages/overlay build:vite`, `bun run check:module-topology`, `bun run check:architecture-index`, `bun run api:routes-check`, and `bun run docs:check`.
- Launch isolated OpenCorvus server on port **`18485`** (`verify-home-wx`, `--project-dir scratch/slices-wx/work-x/repo-one`) and run Node.js visible GUI Chromium (`headless: false`) verification capturing bilingual (`zh-CN` Light + `en-US` Dark, `1440×900` + `1280×720` @ `100%`/`110%`) screenshots proving every `X-01`–`X-07` fix (`pageErrors: []`, 0 console errors), manually inspecting every PNG via `read_file`.
- Remove all temporary `auth.json` copies under `scratch/slices-wx/`, verify all audit/verification ports (`18481`, `18482`, `18483`, `18485`) are free, commit in clean isolated commits, sync OpenAPI/SDK/API docs strictly from committed `HEAD`, merge `origin/main`, and push with full `.husky/pre-push` hooks.

---

## Delivery Ledger

### Commit History
| Step | Commit SHA | Scope |
| --- | --- | --- |
| Spec & Index | `3429cf805` | Audit record, horizontal shared-mechanism analysis, remediation plan, and index links (`specs/README.md`, `specs/records/2026-12/README.md`) |
| Batch A (Backend / Automations / Mailbox) | `ed1037a6f` | `W-01`–`W-03`, `X-04` + focused positive contract test suite `harness-slices-w-x-backend-remediation.test.ts` (7 files) |
| Batch B (Overlay UI Workbench) | `371f423dd` | `X-01`–`X-03`, `X-05`–`X-07` + localized `en-US`/`zh-CN` keys + updated/new pure-logic contract test suites (13 files) |
| OpenAPI & Bilingual API Docs Sync | `6f9fca337` | Synced `packages/sdk/openapi.json` and bilingual `api.mdx` strictly from committed `HEAD` for `W-02` (`POST /config/proxy/test` 400 union) |
| Delivery Ledger Backfill | _This commit_ | Final SHAs, remediation matrix, automated checks, and 12-screenshot visible GUI Chromium verification evidence |

### Remediation Matrix (10/10 Confirmed Findings Fixed, 0 Deferred)
| ID | Severity | Area | Root-Cause Fix & Horizontal Coverage |
| --- | --- | --- | --- |
| `W-01` | P2 | Sidebar session search | Replaced sole remaining raw SQLite `like(...)` in `packages/opencorvus/src/chat/session.ts` with canonical `literalSessionSearchCondition` (`unicodeCaseInsensitiveGlob`), aligning `/coding/chat/sessions`, `/coding/work/sessions`, `/session`, and `/session/global` |
| `W-02` | P3 | Proxy test 400 contract | Updated `POST /config/proxy/test` 400 OpenAPI schema in `packages/opencorvus/src/server/routes/config.ts` to `z.union([BAD_REQUEST_SCHEMA, NetworkProxyTestResponse])` matching `provider.test`, and synced `openapi.json` + bilingual `api.mdx` |
| `W-03` | P3 | Mailbox settlement outcomes | Added `formatSettledAssistantExcerpt(...)` and single-query `PartTable` batch lookup in `packages/opencorvus/src/engine/mailbox.ts` so `task.settled` displays and searches real bounded assistant outcomes (with neutral fallback for silent settlements) while keeping immutable `ProtocolEvent` rows |
| `X-01` | P2 | Markdown find clear scroll | Batched `setIndex(0)` + `setQuery(...)` in `packages/overlay/src/components/MarkdownPreviewFind.tsx` (`onValueChange`, `onClear`, `close`) so clearing search leaves scroll position stationary (`deltaPx: 0`) |
| `X-02` | P2 | CSV sorted-edit focus reveal | Added `computeScrollRevealTop(...)` (`packages/overlay/src/utils/table-navigation.ts`) and wired sticky-header-aware reveal inside `WorkspaceTablePreview.tsx`'s scroll region before `focus({ preventScroll: true })` |
| `X-03` | P2 | PDF/document quote bar overlap | Added `computeSelectionToolbarBottomOffset(...)` (`packages/overlay/src/utils/document-selection.ts`) and live range bounds tracking in `DocumentSelectionActions.tsx` (recalculating on scroll, resize, and comment expansion) while preserving Excel bottom-tab clearance |
| `X-04` | P2 | Global automation result title | Threaded optional `title` through `GlobalConversationCreator` (`contracts.ts`), `GlobalConversationService.create` (`global-chat-service.ts`), and `wake.ts` (`title: job.name`), persisting the automation name while preserving later user renames |
| `X-05` | P3 | CSV Tab / Shift+Tab traversal | Added `resolveTablePostCommitTarget(...)` (`packages/overlay/src/utils/table-navigation.ts`) so `Tab` advances and `Shift+Tab` reverses across current visible editable cells while `Enter`/`Escape` retain the committed cell |
| `X-06` | P3 | ZIP folder count coherence | Aligned `ZipDirectory.directories` to declared directory entries (`files + directories === entries.length`), exposed `logicalDirectories` (`packages/overlay/src/services/zip-archive.ts`), and surfaced explicit localized folder-path breakdown in `ZipPreview.tsx` |
| `X-07` | P3 | Singular document quote labels | Added `document.page`, `document.line`, and `document.slide` in `en-US.json`/`zh-CN.json` and updated `formatDocumentContextForChat` (`right-dock-chat-bridge.ts`) across PDF, DOCX, PPTX, and Markdown |

### Automated & Visual Verification Results
- **Positive Contract & Regression Tests**:
  - `packages/opencorvus`: `harness-slices-w-x-backend-remediation.test.ts` — **4/4 pass** (50 expects).
  - `packages/overlay`: `harness-slices-w-x-ui-contracts.test.ts` + `zip-archive.test.ts` + `right-dock-chat-bridge.test.ts` + `delimited-text-edit.test.ts` + `harness-slices-u-v-ui-contracts.test.ts` — **68/68 pass** (225 expects).
- **Static, Build & Contract Checks**:
  - `packages/overlay`: `check:i18n` **PASS** (2 locales, 5,937 keys); `check:css-tokens` **PASS** (15,030 references, 0 errors); `tsc --noEmit` **PASS** (0 errors); `build:vite` **PASS**.
  - Repository: `check:architecture-index` **PASS**; `check:module-topology` **PASS** (0 cycles); `api:routes-check --treeish HEAD` **PASS** (7 rules, 70 files, 14 streams); `docs:check --treeish HEAD` **PASS** (479 ops, 29 groups).
- **Visible GUI Chromium Verification (`headless: false`, isolated port `18485`, `pageErrors: []`, `consoleErrors: []`)**:
  - Live HTTP verification of `W-01` (`Budget 100%` / `Budget État`) and `W-02` (`400` + `BadRequestError` & `NetworkProxyTestResponse` in `/doc`) confirmed on port `18485`.
  - All 12 full-viewport bilingual screenshots manually visually inspected via `read_file`:
    - `wx01-zh-x04-automation-history.png`, `wx02-zh-x04-automation-result.png` (`X-04`, `zh-CN` Light `1440×900`): run history, conversation header, and sidebar all retain `Astra Verify Juniper`.
    - `wx03b-zh-x03-pdf-footer-clear.png`, `wx11-en-x03-pdf-footer-clear.png` (`X-03`, `zh-CN` Light & `en-US` Dark `1163×654` @ `110%`): PDF footer word `Horizon` is 100% visible & hit-testable (`hitInsideBar: false`) with quote toolbar lifted cleanly `+8.6px` above the selection.
    - `wx04-zh-x06-zip-counts.png`, `wx08-en-x06-zip-counts.png` (`X-06`, both locales): `3 个文件 · 1 个文件夹成员（含 3 个目录路径）` / `Files: 3 · Folder entries: 1 (3 folder paths)` aligned directly above `4 / 4` members.
    - `wx05-zh-x02-csv-revealed.png` (`X-02`, `zh-CN` Light `1163×654` @ `110%`): editing `Units` to `999` under ascending sort scrolled table container (`scrollTop: 117.3`) so focused cell `999` stayed 100% inside viewport (`fullyVisible: true`).
    - `wx06-en-x05-tab-forward.png`, `wx07-en-x05-shift-tab-back.png` (`X-05`, `en-US` Dark `1440×900`): `Tab` moved focus to `South` (`col 3`); `Shift+Tab` returned focus to `17` (`col 2`).
    - `wx09-en-x01-md-last-match.png`, `wx10-en-x01-md-after-clear.png` (`X-01`, `en-US` Dark `1163×654` @ `110%`): clearing match `48 of 48` via `Escape` kept `Station 12` & `Appendix` stationary (`scrollTop: 3467 → 3467`, `deltaPx: 0`).
    - `wx12-en-x07-singular-page.png` (`X-07`, `en-US` Dark `1163×654` @ `110%`): quoting page 2 produced singular `report.pdf · Page 2`.
- **Hygiene & Resource Cleanup**:
  - Temporary `auth.json` copies deleted (`SCRATCH_WX_AUTH_LEFT=0`).
  - All isolated audit and verification ports freed (`PORT_18481_FREE=YES`, `PORT_18482_FREE=YES`, `PORT_18483_FREE=YES`, `PORT_18485_FREE=YES`).
