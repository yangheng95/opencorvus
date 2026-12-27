# Round 17 (Ports 18351–18355) — Astra Real-Machine Harness Audit & Optimization (Slices BQ–BT)

- **Date**: 2026-12-28
- **Baseline Commit**: `cfa6232ed` (audit launch); live `HEAD` at implementation start: `77fa6529a`
- **Isolated Audit Ports**: `18351` (Slice BQ), `18352` (Slice BR), `18353` (Slice BS), `18354` (Slice BT visible GUI); **Verification Port**: `18355` (visible headed Chromium)
- **Status**: Completed — 32/32 `[CLEAN]` findings + upstream `BT-11` SSE transport query-validation root cause fixed, verified (46/46 positive tests + 22/22 visible Chromium checks + 18/18 PNG screenshots manually inspected), committed & synced

---

## Recall

### 1. User Original Request
> “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### 2. Hard Constraints (`AGENTS.md`)
- **Plan-first**: Persist this spec with `Recall` before editing any source file; re-read `Recall` after any compaction.
- **Horizontal shared-mechanism audits**: Audit every shared mechanism across all sibling entry points before changing code:
  1. Pin idempotency across `project`, `session`/mission, `task`, and `artifact_space` (`BS-02`).
  2. Unified raster image admission verifying both normalized format identity and bounded full pixel decode (`BR-01`, `BR-02`).
  3. Compound cursor parameter grouping across all `compoundCursor(...)` routes (`BS-03`).
  4. Non-empty patch/update JSON Schema & `requestBody.required` across `Project.UpdateBody` and `Pty.UpdateInput` (`BS-01`).
  5. Canonical session/message/part ID enforcement and full user-message part membership comparison at snapshot import (`BQ-02`, `BQ-03`).
  6. Unified CLI option/boolean/JSON error-channel/strict-discovery contracts (`BQ-01`, `BQ-05`–`BQ-13`).
  7. Overlay layout height budgets (`BT-01`, `BT-02`, `BT-04`, `BT-06`), single-query Mission Create squad loading (`BT-03`), canonical conversation ownership for live browser (`BT-05`), operation-scoped browser error/retry/focus/first-frame state machine (`BT-07`–`BT-09`, `BT-11`), and post-layout dock close focus restoration (`BT-10`).
- **Single source of truth**: Fix real root causes directly; zero fallbacks, zero compatibility shims, zero dual validators, zero host-side LLM (Large Language Model) gates, zero edits to dirty sibling files (`i18n/*.json`, `conversation-session.ts`, etc.), and never alter delivered OCV2 migrations (`v1`–`v32`).
- **Strictly positive contract tests only**: Add focused positive tests for every non-UI (User Interface) fix; zero negative tests asserting "does not happen / not called / absent"; zero UI automated tests.
- **Visible GUI verification**: Verify every UI fix (`BT-01`–`BT-11`) in visible headed Chromium (`headless: false`, Node.js Playwright) served by `opencorvus serve --hostname 127.0.0.1 --port 18355 --no-mdns` across BOTH `en-US` Light and `zh-CN` Dark desktop viewports (`1024×768`, `1280×720`, `1440×900`, 100% & 160% zoom), manually inspecting EVERY captured PNG screenshot via `read_file`.
- **Workspace & Git safety**: Preserve all unrelated dirty files and staged changes; commit exact paths via `git commit --only -- <exact-paths>`; sync derived OpenAPI / SDK (Software Development Kit) / bilingual API docs strictly from committed `HEAD`; merge `origin/main` (never rebase/force-push) and push via full `.husky/pre-push` (never `--no-verify`).

### 3. Audit Inputs & Live Verification Evidence
Four parallel read-only Astra (Codex CLI `0.177.0`, model `gpt-6.3-astra`) real-machine audits completed with **0 repository edits** and **0 lingering listeners** on ports `18351`–`18354`:
- **Slice BQ** (`scratch/r17-harness/bq/BQ-audit.md`, port `18351`, 482 probes + 69/69 ACP frames): **13/13 `[CLEAN]`** (`3 P1`, `7 P2`, `3 P3`).
- **Slice BR** (`scratch/r17-harness/br/BR-audit.md`, port `18352`, 444 probes + cold restart): **5/5 `[CLEAN]`** (`2 P2`, `3 P3`).
- **Slice BS** (`scratch/r17-harness/bs/BS-audit.md`, port `18353`, 248 probes + cold restart + 3 PTY cleanup): **3/3 `[CLEAN]`** (`1 P2`, `2 P3`).
- **Slice BT** (`scratch/r17-harness/bt/BT-audit.md`, port `18354`, visible Chromium `headless: false`, 427 checkpoints, 422 screenshots, 911 HTTP responses): **11/11 `[CLEAN]`** (`3 P1`, `7 P2`, `1 P3`).

Total verified scope: **32/32 `[CLEAN]` findings** (`6 P1`, `17 P2`, `9 P3`) with **0 overlap** against live `git status --short`.

---

## Phased Remediation Matrix (32/32 `[CLEAN]` Findings)

### Phase 1 — Backend Core, CLI, ACP, Attachments, Missions, Projects, PTY & Expert Squad Search (`packages/opencorvus`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BQ-01** | P1 | `src/cli/cmd/session.ts` | Require `requiresArg: true` on `--through` / `--before`, validate non-empty canonical `Identifier.schema("message")` whenever either option is present (`!== undefined`), reject conflicting `--through` + `--before` before opening a harness port, and preserve full-history fork only when both flags are omitted. |
| **BQ-02** | P1 | `src/session/message-bundle.ts` | When `options.snapshot` replays an already-persisted `user` message, load its existing ordered `part` rows inside the transaction and verify exact full part-set & canonical-content equivalence (rejecting extra/omitted/altered parts with `ImmutableContentError`), while keeping exact replays idempotent and assistant turn rules intact. |
| **BQ-03** | P1 | `src/session/index.ts`, `src/session/snapshot-transfer.ts` (and schema check) | Enforce canonical `Identifier.schema("session")`, `Identifier.schema("message")`, and `Identifier.schema("part")` on imported snapshot `info` and `parts` (including cross-reference equality `part.sessionID === info.sessionID` and `part.messageID === info.id`) before writing any rows so no unaddressable ID can enter SQLite. |
| **BQ-04** | P2 | `src/acp/agent.ts` | Call `this.sdk.session.fork(..., { throwOnError: false })` and route `response.error !== undefined` through `mapAcpSessionLookupError(sourceSessionId, "session.fork", response.error)` so missing and wrong-project sessions return `-32602 Invalid params` matching `session/load` and `session/resume`. |
| **BQ-05** | P2 | `src/cli/cmd/attach.ts` | Preserve structured `cause` metadata (`serverErrorName`, `issues` / `error`, `conflict` fields from `runErrorObject`) on `CliAttachError` alongside `operation`, `baseUrl`, `status`, `requestID`, and concise `detail` so `--format json` surfaces field paths and typed conflict bodies without losing human legibility. |
| **BQ-06** | P2 | `src/cli/cmd/session-history.ts` | When `--output` is passed to `session rollout`, write the rendered payload to disk and keep stdout silent (matching `export -o`), printing any human acknowledgment to stderr only when `!args.json`. |
| **BQ-07** | P2 | `src/cli/run-error.ts`, `src/cli/cmd/review.ts` | Add `unstaged` (and verify every registered CLI boolean flag) into the single strict boolean set in `cli/run-error.ts` so `--unstaged=invalid` and `--unstaged --no-unstaged` fail identically to `--staged`. |
| **BQ-08** | P2 | `src/cli/run-error.ts` | Recognize `export`'s default JSON output mode (`DEFAULT_JSON_COMMANDS = new Set(["export"])`) when `--format` is omitted so `opencorvus export <missing>` and `opencorvus export <missing> --format json` use the exact same structured JSON error channel, while explicit `--format text|markdown` keeps plain stderr. |
| **BQ-09** | P2 | `src/cli/cmd/auth.ts` | Drive `auth list` from `Auth.snapshotWithIssues()` (the same single projection used by `auth scan` and `doctor`), printing sanitized provider IDs and issue messages alongside valid credentials without rendering secret values. |
| **BQ-10** | P2 | `src/cli/cmd/session.ts` | Validate `<sessionID>` with `Identifier.schema("session")` before lookup across `session fork` and `session delete`, converting validation errors cleanly to `TypeError("Invalid sessionID: ...")` and catching only genuine `NotFoundError` in `session delete`. |
| **BQ-11** | P3 | `src/cli/cmd/session.ts` | Remove the redundant `/^[1-9]\d*$/` regex in `session list --max-count` and delegate strictly to the shared `HttpQueryLimit` parser (`01` -> `1`, rejecting `0` and `201`) for exact HTTP/CLI parity. |
| **BQ-12** | P3 | `src/cli/registry.ts`, `src/cli/cmd/interactive.ts` | Export `registeredCommandNames()` directly from `cli/registry.ts` (including `sandbox`, `completion`, and `exec`) and consume it in `cli/cmd/interactive.ts` `--strict-command` error messages instead of reading a partial subset of `command-info.ts`. |
| **BQ-13** | P3 | `src/cli/run-error.ts` | In `executionInvocation`, preserve `sawJsonFlag` when conflicting `--json` / `--no-json` flags appear in any order (matching `sawFormatJson`), and ignore invalid `--no-json=...` assignments consistently with `assertValidCliBooleanFlags`. |
| **BR-01** & **BR-02** | P2 / P2 | `src/storage/attachment-content.ts` | Upgrade `validateUploadImageBytes` to verify BOTH normalized decoder format (`sharp` `metadata.format` mapped to canonical MIME matching `mediaTypeOf(mime)`) AND complete bounded pixel decode (`.raw().toBuffer({ resolveWithObject: true })` with `limitInputPixels`), rejecting both mislabeled formats (PNG-as-JPEG) and truncated/incomplete pixel streams with the existing typed `422 AttachmentInvalidImageError` before publication. |
| **BR-03** | P3 | `src/mission/schema.ts`, `src/server/routes/mission-drafts.ts` | Define one reusable schema helper for nonblank trimmed bounded wire strings (pattern `/\S/` and raw length bounded consistently with trimmed bounds, or explicit trimmed-pattern constraint) across `MissionPendingPrompt`, `MissionDraftInput`, and `MissionDraftEditInput` so OpenAPI and runtime agree in both directions. |
| **BR-04** | P3 | `src/server/routes/attachment.ts` | Define one `AttachmentSizeLimitError` schema & helper derived from `AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES`, bind it to the 413 response declaration, and reuse it in both length-check branches. |
| **BR-05** | P3 | `src/server/routes/attachment.ts` | Share one plain-text 404 OpenAPI response declaration and response helper across `GET /:projectID/:name/reference` and `GET /:projectID/:name`. |
| **BS-01** | P2 | `src/project/project.ts`, `src/pty/index.ts` | Emit OpenAPI-visible `anyOf` required-field schemas on `Project.UpdateBody` (including nested `icon` requiring `url`/`color` and `commands` requiring `start`) and `Pty.UpdateInput` (`title` or `size`) so `markRequiredJsonRequestBodies` automatically marks both bodies `required: true` and rejects `{}` in JSON Schema & SDK. |
| **BS-02** | P3 | `src/project/project.ts`, `src/session/index.ts`, `src/server/routes/work-ledger.ts` | Enforce idempotent pin state transitions inside `Project.setPinned` and `Session.setPinned` (`Database.immediateTransaction`): preserve existing `time_pinned` and skip event emission when requested `pinned` already matches stored `time_pinned !== null`, matching `task-api/metadata.ts` and `artifact-space/query.ts`. |
| **BS-03** | P3 | `src/server/query-schema.ts`, `src/server/routes/work-ledger.ts`, `src/server/routes/mailbox.ts`, `src/server/routes/right-sidebar-conversation.ts` | Provide one shared `compoundCursorParamDescription(keys, label)` helper in `query-schema.ts` and apply it across all compound-cursor query schemas (`/work-ledger`, `/work-ledger/archive`, `/mailbox`, `/coding/chat/sessions`, `/coding/work/sessions`, `/global/tasks`, `/mission`, `/session`) so OpenAPI documents the exact required-together field set on every member parameter. |
| **BT-03** (backend) | P1 | `src/expert-squad/catalog.ts`, `src/expert-squad/prompt-profile-resolver/catalog.ts` | Include `active_effective: z.string().min(1).optional()` directly in `ExpertSquadCatalogPageSchema` returned by `GET /expert-squad/search` (computed from the fast active-squad config/registry resolver without full agent/skill projection). |

### Phase 2 — Overlay UI & Live Browser Remediation (`packages/overlay`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BT-01** & **BT-02** | P1 / P2 | `src/styles/surfaces/mission-board.01-board.css` | Give `.mission-board` vertical scroll capability (`overflow-y: auto; overflow-x: hidden`), give `.mission-board__lanes` a usable `min-height` (e.g., `calc(220px * var(--ui-scale))`) while preserving horizontal lane scrolling, and give `.mission-board__state` `justify-content: safe center` (or `margin: auto` on `.mission-board__empty-card` with `flex-shrink: 0`) so empty state never paints upward over `.mission-board__search-hint` and `Reset filters` stays fully reachable at 160% zoom. |
| **BT-03** (UI) | P1 | `src/components/mission-create-model.tsx` | Resolve Mission Create's compatible squads and default selection solely from `searchExpertSquads` (reading `page.active_effective` when present in `page.entries`, else `page.entries[0]?.id`), removing the redundant slow `loadExpertSquadCatalog` `Promise.all` dependency. |
| **BT-04** | P2 | `src/styles/surfaces/composer.03-references.css` | Constrain `.model-selector-popover` height to `min(calc(520px * var(--ui-scale)), var(--kb-popper-content-available-height, calc(var(--ui-overlay-shell-height) - 32px)))` and let `.model-selector-popover-body` be the sole flex-shrinking vertical scroll container (`max-height: none; flex: 1 1 auto; min-height: 0`) so `Configure Provider` never sits off-screen or scrolls `body`. |
| **BT-05** | P1 | `src/components/BrowserDockLive.session.ts`, `src/utils/browser-dock.ts` | Remove the fabricated `"dock_" + randomUUID()` owner fallback. When `props.sessionID()` is absent on a new chat and the user starts a live browser session, create & select a real canonical project conversation via `createConversationSession` + `selectConversationSession` (for the active directory/authority) before calling `openBrowserSession`, ensuring every live browser open/retry uses a valid `ses_...` owner. |
| **BT-06** | P2 | `src/components/BrowserPreviewPanel.tsx`, `src/components/BrowserDevToolsDrawer.tsx`, `src/styles/surfaces/inspector.02-browser-preview.css`, `src/styles/surfaces/inspector.05.01-browser.live.css` | Measure available height inside `.browser-preview-panel` after command + preset bars, reserve a usable preview stage floor (`min-height: calc(140px * var(--ui-scale))`), clamp DevTools drawer height & `aria-valuemax`/`aria-valuenow` dynamically to the remaining budget (allowing `.browser-preview-panel` vertical scroll if viewport cannot hold both minima), so the live canvas never collapses to 0 px. |
| **BT-07** & **BT-08** & **BT-09** | P2 / P2 / P3 | `src/components/BrowserDockLive.session.ts`, `src/components/BrowserDockLive.tsx` | Separate viewport receipts (`setState` only, preserving active navigation/action failure) from operation settlement (`BT-07`). Track the failed action (`{ kind: "reload" | "navigate" | "connection", url?, summaryKey, detail }`) so `Retry` after a failed `reload` re-executes reload (not `listBrowserTabs`) and returns keyboard focus to `[data-ui="browser-preview-reload"]` / address input before unmounting (`BT-08`). Render only the concise localized summary in the primary alert with a `<details>` technical disclosure reusing existing localized keys (zero edits to dirty `i18n/*.json`) (`BT-09`). |
| **BT-10** | P2 | `src/app/overlay-state.tsx` | Capture `hadDockFocus` BEFORE flipping `rightDock` open/inert state and calling `renderRightDockWidth()`, then restore focus to `[data-ui="chat-header-right-dock-toggle"]` on the next animation frame once layout reveals the toggle at 160% zoom, respecting any intervening user focus change. |
| **BT-11** | P2 | `src/services/browser-live-stream.ts`, `src/components/BrowserDockLive.session.ts` | Add a bounded first-frame wait deadline (15 s) scoped to the active live stream connection in `createBrowserLiveStream` / `BrowserDockLive.session.ts`; on timeout emit a typed connection error using the existing localized unavailable key + reconnect recovery action, cancelling cleanly on first frame, explicit error, close, disposal, or ownership change. |

---

## Verification Plan
1. **Strictly Positive Contract Tests**:
   - `packages/opencorvus/test/harness-round17-18351-remediation.test.ts`: comprehensive strictly-positive suite covering `BQ-01`–`BQ-13`, `BR-01`–`BR-05`, `BS-01`–`BS-03`, and `BT-03` (`searchCatalog` `active_effective`).
2. **Static & Monorepo Gates**:
   - Typechecks across affected packages (`opencorvus`, `sdk/js`, `overlay`), monorepo static gates, Overlay `build` (`vite build` + `check:renderer-surface`), `check:i18n`.
3. **Visible Headed Chromium Visual Verification (Port `18355`, `headless: false`)**:
   - Serve rebuilt `packages/overlay/dist-vite` via `opencorvus serve --hostname 127.0.0.1 --port 18355 --no-mdns` and drive visible Node.js Playwright Chromium across BOTH `en-US` Light and `zh-CN` Dark (`1024×768`, `1280×720`, `1440×900`, 100% & 160% zoom), verifying `BT-01`–`BT-11` and manually inspecting EVERY captured PNG screenshot via `read_file`.
4. **Commit, HEAD-Snapshot OpenAPI/SDK/Docs Sync, Ledger Archive & Push**:
   - Exact-path commits via `git commit --only` (preserving all unrelated workspace/staged edits), sync OpenAPI / JS SDK / bilingual `api.mdx` strictly from committed `HEAD`, verify `api:routes-check --treeish HEAD` & `docs:check --treeish HEAD`, update Execution Ledger + `specs/README.md` + `specs/records/2026-12/README.md`, run `check:architecture-index`, merge `origin/main`, and push through FULL `.husky/pre-push`.

---

## Execution Ledger

### 1. Commits Landed
- `263913361` — `fix(opencorvus): resolve Round 17 Slices BQ-BS & BT-03/BT-11 CLI, snapshot, ACP, attachment, project/PTY, cursor, squad search, and SSE transport defects` (25 files, including strictly positive test suite `packages/opencorvus/test/harness-round17-18351-remediation.test.ts` and `packages/opencorvus/src/server/validator.ts` SSE transport root-cause fix).
- `321ee0805` — `fix(overlay): resolve Round 17 Slice BT (BT-01..11) mission board/popover budgets, single-search create squads, canonical new-chat live browser, DevTools floor, error/retry/focus, and first-frame recovery` (13 files).
- `e547d9a0f` — `chore(sdk): sync OpenAPI spec and JS SDK types for Round 17 Slices BQ-BT` (3 generated files synced strictly from committed `HEAD`).

### 2. Additional Real-Machine Root Cause Uncovered During Visible Chromium Verification
- **Upstream `BT-11` SSE Live Screencast Failure (`packages/opencorvus/src/server/validator.ts`)**: Manual visual inspection of `en-light-bt05-newchat-isolated.png` exposed why web-mode live screencast frames were failing upstream: `packages/overlay/src/services/tauri-stream.ts` appends the transport correlation query key `opencorvus_stream_instance` (`STREAM_INSTANCE_QUERY_KEY`) to every SSE stream URL, while `validator("query", ...)` only stripped `directory` and rejected `opencorvus_stream_instance` with `400 unrecognized_keys` on every strict-query SSE route (including `GET /browser/:browserSessionID/stream`). Updated `validator.ts` to strip `STREAM_INSTANCE_QUERY_KEY` strictly on `Accept: text/event-stream` requests (when undeclared by the route schema) while preserving strict rejection on non-SSE routes and retaining `c.req.raw.url` correlation telemetry.
- **Live-Frame Passive Sync Race (`BT-07`, `packages/overlay/src/components/BrowserDockLive.session.ts`)**: Once live screencast frames began streaming, navigating to an unreachable address emitted a `chrome-error://chromewebdata/` frame whose URL change triggered passive background `tabs()` reconciliation, inadvertently clearing the navigation failure banner. Scoped failure clearing in `tabs(operation)` to explicit user tab operations (`clearFailure: Boolean(operation)`), preserving active navigation/reload/action failures across both viewport receipts and stream-driven tab syncs.

### 3. Automated Positive Contract Tests & Static Gates
- `packages/opencorvus/test/harness-round17-18351-remediation.test.ts`: **8/8 PASS** (84 assertions; strictly positive contracts for `BQ-01`–`BQ-13`, `BR-01`–`BR-05`, `BS-01`–`BS-03`, `BT-03` `active_effective`, and `BT-11` SSE transport query handling).
- `packages/opencorvus/test/server/stream-socket-runtime.test.ts` + `stream-socket.test.ts`: **13/13 PASS** (79 assertions).
- `packages/opencorvus/test/cli/dispatch.test.ts`: **7/7 PASS**.
- `packages/opencorvus/test/storage/attachment-media-identity.test.ts`: **11/11 PASS**.
- `packages/overlay/test/browser-dock.test.ts`: **7/7 PASS** (30 assertions).
- Typechecks & Build: `packages/overlay` `tsc --noEmit` (**0 errors**), `packages/overlay` `build` (`vite build` + `check:renderer-surface`, **PASS**), `packages/sdk/js` `tsc --noEmit` (**0 errors**), `packages/opencorvus` `tsc --noEmit` (**0 errors** on all Round 17 owned files).
- Contract & Monorepo Gates: `api:routes-check --treeish HEAD` (**ok — 73 files, 14 streams**), `docs:check --treeish HEAD` (**ok — 483 ops, 29 groups**), `check:sdk-imports`, `check:ai-runtime`, `check:database-migrations`, `check:expert-squad-types`, `check:package-topology`, `check:architecture-index` (**ALL PASS**).

### 4. Visible Headed Chromium Visual Verification (`headless: false`, Port `18355`, `22/22 PASS`, `18/18` PNGs Manually Inspected)
Served rebuilt `packages/overlay/dist-vite` from `opencorvus serve --hostname 127.0.0.1 --port 18355 --no-mdns` across BOTH `en-US` Light and `zh-CN` Dark (`0` console/page errors, `0` lingering listeners on ports `18351`–`18355`):

| Surface / Finding | Viewport & Zoom | `en-US` Light Evidence | `zh-CN` Dark Evidence | Visual Inspection Result |
|---|---|---|---|---|
| **BT-04** Compact Model Picker | `1024×768` @ `160%` | `en-light-bt04-compact-model.png` (`popH=386`, `cfgBottom=394 <= 768`, `scrollY=0`) | `zh-dark-bt04-compact-model.png` (`popH=386`, `cfgBottom=394 <= 768`, `scrollY=0`) | Pass — footer visible inside bounded popover, zero body scroll |
| **BT-01** Mission Board Lanes | `1280×720` @ `160%` | `en-light-bt01-board-visible.png` (`laneH=437`, `cardH=418`, `cardTop=280 < 707`) | `zh-dark-bt01-board-visible.png` (`laneH=437`, `cardH=418`, `cardTop=280 < 707`) | Pass — Backlog draft card & actions clearly visible and focused |
| **BT-02** No-Match Empty State | `1280×720` @ `160%` | `en-light-bt02-nomatch.png` (`hintBottom=306 <= emptyTop=357`, `resetBottom=630`) | `zh-dark-bt02-nomatch.png` (`hintBottom=305 <= emptyTop=357`, `resetBottom=629`) | Pass — zero overlap with search hint; Reset filters fully reachable |
| **BT-03** Mission Create Draft | `1440×900` @ `160%` | `en-light-bt03-create-draft.png` (`checked=1`, `0` `/catalog` calls) | `zh-dark-bt03-create-draft.png` (`checked=1`, `0` `/catalog` calls) | Pass — Save draft enabled via single `/expert-squad/search` |
| **BT-10** Dock Close Focus | `1440×900` @ `160%` | `en-light-bt10-dock-close-focus.png` (`activeDataUi=chat-header-right-dock-toggle`) | `zh-dark-bt10-dock-close-focus.png` (`activeDataUi=chat-header-right-dock-toggle`) | Pass — `Ctrl+Alt+B` restores focus to header dock toggle |
| **BT-05 & BT-11** Unsent New-Chat Isolated Browser + Live Screencast | `1440×900` @ `100%` | `en-light-bt05-newchat-isolated.png` (`ses_hSkofqMaesuY53evLi5D`, live frame `396×649`, `hasErrorBanner=false`) | `zh-dark-bt05-newchat-isolated.png` (`ses_hqqiG9Ceng7bLKvvAWQ0`, live frame `396×681`, `hasErrorBanner=false`) | Pass — real canonical `ses_...` created & live `"Weekly report 周报"` frame rendered |
| **BT-06** DevTools + Viewport Bar | `1280×720` @ `160%` | `en-light-bt06-devtools-viewport.png` (`stageH=166`, `drawerH=96`) | `zh-dark-bt06-devtools-viewport.png` (`stageH=166`, `drawerH=96`) | Pass — BOTH live canvas AND DevTools tabs simultaneously visible above fold |
| **BT-07 & BT-09** Error Persistence & Clean Localization | `1440×900` @ `100%` | `en-light-bt07-09-live-feedback.png` (`body="Error"`, `Details >` disclosure) | `zh-dark-bt07-09-live-feedback.png` (`body="连接出错"`, `详细信息 >` disclosure) | Pass — persists across Fit resize & passive frame/tab sync; zero raw query paths inline |
| **BT-08** Retry Action & Focus Transfer | `1440×900` @ `100%` | `en-light-bt08-retry-focus.png` (`activeDataUi=browser-preview-address-input`, `inputRequestsDelta=1`) | `zh-dark-bt08-retry-focus.png` (`activeDataUi=browser-preview-address-input`, `inputRequestsDelta=1`) | Pass — keyboard Retry focuses address input and replays failed navigation |
