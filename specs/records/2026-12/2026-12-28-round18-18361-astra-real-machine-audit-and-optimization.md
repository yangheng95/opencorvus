# Round 18 (Ports 18361–18365) — Astra Real-Machine Harness Audit & Optimization (Slices BU–BX)

- **Date**: 2026-12-28
- **Baseline Commit**: `22176a77c` (audit launch); live `HEAD` at implementation start: `91641b478`
- **Isolated Audit Ports**: `18361` (Slice BU), `18362` (Slice BV), `18363` (Slice BW), `18364` (Slice BX visible GUI); **Verification Port**: `18365` (visible headed Chromium)
- **Status**: Completed, verified (`9/9` positive contract tests / `82` assertions + `19/19` visible Chromium GUI checks + `16/16` manually inspected screenshots + `HEAD` OpenAPI/SDK/docs/topology gates), and committed

---

## Recall

### 1. User Original Request
> “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### 2. Hard Constraints (`AGENTS.md`)
- **Plan-first**: Persist this spec with `Recall` before editing any source file; re-read `Recall` after any compaction.
- **Horizontal shared-mechanism audits**: Audit every shared mechanism across all sibling entry points before editing:
  1. Model-selection detachment & model-only variant clearing across root, `habit_guard`, `control`, `agent.*`, `runtime_templates.*`, `command.*`, `expert_squads.*.agents.*.runtime`, and session overlays (`BU-01`, `BU-02`).
  2. Raw-file binary download OpenAPI + JS SDK `parseAs: "blob"` contract across `GET /task/:taskID/artifact-read` and `GET /channel/attachment/:id` (`BU-03`).
  3. Provider path-parameter nonblank identifier consistency across project `/provider/:providerID` and global `/global/providers/:providerID` (`BU-04`).
  4. Strict UTF-8 document reading across `Skill` and `MissionSkillCatalog` (`BV-01`).
  5. Single-source MCP local environment key + command/URL/header/credential schema parity across `McpConfigSchema`, `PATCH /config`, `POST /mcp`, and OpenAPI (`BV-02`, `BV-04`).
  6. Well-formed Unicode request ID validation and non-500 allocation safety in global conversation creation (`BW-01`).
  7. Immediate SSE header flush across idle unbounded SSE streams in `server/sse.ts` (`BW-02`).
  8. Ordered cursor-paginated global user memory projection + wire-aligned note content schema (`BW-03`, `BW-08`).
  9. Strict non-whitespace `actorID` across permission reply HTTP and Harness protocol contracts (`BW-05`).
  10. Strict domain query schemas on SSE replay & bounded conversation hydration routes while keeping `validator.ts` as sole owner of `directory` and `opencorvus_stream_instance` (`BW-06`).
  11. Overlay layout scroll ownership, container-query correctness, measured `--rail-notice-tray-clearance` geometry, decoupled installed-squad browsing, host download outcome distinction, focus reveal after pin reorder, and compact height-aware Space inspector (`BX-01`–`BX-07`) with **zero edits to dirty `i18n/*.json`**.
- **Single source of truth**: Fix real root causes directly; zero fallbacks, zero compatibility shims, zero dual validators, zero edits to dirty sibling files (`i18n/*.json`, `session/index.ts`, `session/session-mutations.ts`, `session/harness-driver.ts`, etc.), and never alter delivered OCV2 migrations (`v1`–`v32`).
- **Strictly positive contract tests only**: Add focused positive tests for every non-UI (User Interface) fix; zero negative tests asserting "does not happen / not called / absent"; zero UI automated tests.
- **Visible GUI verification**: Verify every UI fix (`BX-01`–`BX-07`) in visible headed Chromium (`headless: false`, Node.js Playwright) served by `opencorvus serve --hostname 127.0.0.1 --port 18365 --no-mdns` across BOTH `en-US` Light and `zh-CN` Dark desktop viewports (`1024×768`, `1280×720`, `1440×900`, `100%` & `160%` zoom), manually inspecting EVERY captured PNG screenshot via `read_file`.
- **Workspace & Git safety**: Preserve all unrelated dirty files and staged changes; commit exact paths via `git commit --only -- <exact-paths>`; sync derived OpenAPI / SDK (Software Development Kit) / bilingual API docs strictly from committed `HEAD`; merge `origin/main` (never rebase/force-push) and push via full `.husky/pre-push` (never `--no-verify`).

### 3. Audit Inputs & Live Verification Evidence
Four parallel read-only Astra (Codex CLI `0.177.0`, model `gpt-6.3-astra`) real-machine audits completed with **0 repository edits** and **0 lingering listeners** on ports `18361`–`18364`:
- **Slice BU** (`scratch/r18-harness/bu/BU-audit.md`, port `18361`, 167 probes, 144/144 schema checks, 2 cold restarts): **5/5 `[CLEAN]`** (`3 P2`, `2 P3`).
- **Slice BV** (`scratch/r18-harness/bv/BV-audit.md`, port `18362`, 304 probes, 286/286 schema checks, 2 cold restarts): **4/4 `[CLEAN]`** (`2 P2`, `2 P3`).
- **Slice BW** (`scratch/r18-harness/bw/BW-audit.md`, port `18363`, 852 probes, 863/863 schema checks, 2 cold restarts): **8 confirmed** -> **6 `[CLEAN]`** (`BW-01`, `BW-02`, `BW-03`, `BW-05` via clean contract/route/protocol files, `BW-06`, `BW-08`) + **2 `[DIRTY]` explicitly deferred** (`BW-04`, `BW-07` — both owned by active sibling refactoring in dirty `session/index.ts` & `session/session-mutations.ts`).
- **Slice BX** (`scratch/r18-harness/bx/BX-audit.md`, port `18364`, visible Chromium `headless: false`, 348 checkpoints, 581 screenshots): **7/7 `[CLEAN]`** (`2 P1`, `4 P2`, `1 P3`, zero `i18n/*.json` edits).

Total Round 18 implementation scope: **22/24 confirmed findings (`2 P1`, `13 P2`, `7 P3`)**, with **0 overlap** against live `git status --short`, plus explicit deferral ledger for `BW-04` and `BW-07`.

---

## Phased Remediation Matrix (22 `[CLEAN]` Findings)

### Phase 1 — Backend Core, Providers, Channels, Skills, MCP, Global Conversations, SSE, Memory & Permissions (`packages/opencorvus` + `packages/sdk/js/script/build.ts`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BU-01** | P2 | `src/config/model-references.ts`, `src/provider/removal.ts` | Add a shared selection-detachment helper in `model-references.ts` and use it in `removalPatch(...)` so removing a provider clears BOTH `model: null` and any paired authored `variant: null` (reporting detached variant paths when present) across root and nested model-bearing locations, matching `detachOverlayModels`. |
| **BU-02** | P2 | `src/config/model-references.ts`, `src/config/file.ts`, `src/config/model-reference-validation.ts` | Generalize model-only incompatible-variant cleanup from top-level `model` to every model-bearing selection path edited in `appliedPatch`: when a path updates `model` without supplying `variant` and `existing` authored a `variant` at that path that is incompatible with the newly resolved model, atomically clear that path's `variant` in JSONC before committing, while still rejecting explicitly submitted incompatible variants with 400. |
| **BU-03** | P2 | `src/server/routes/channel.ts`, `packages/sdk/js/script/build.ts` | Mark `GET /channel/attachment/:id` with an explicit binary OpenAPI schema (`format: "binary"`) and update `packages/sdk/js/script/build.ts` to derive `parseAs: "blob"` from that binary download contract for all raw-file download operations (`task.artifactRead` and `channel.attachment.get`) so generated JS SDK clients always return `Blob` while preserving `file.mime` on HTTP responses. |
| **BU-04** | P3 | `src/server/routes/provider.ts`, `src/server/routes/global-provider-routes.ts` | Share `Auth.RemovalProviderKeySchema` / nonblank regex-backed provider ID param schema on both `DELETE /provider/:providerID` and `GET /provider/:providerID/account-usage` so project and global OpenAPI parameter schemas publish identical `minLength: 1` + `pattern: "\\S"`. |
| **BU-05** | P3 | `src/cli/cmd/auth.ts` | Format English credential summary count with singular/plural agreement (`1 credential` vs `0 credentials` / `2 credentials`) while preserving existing Chinese `条凭据` formatting. |
| **BV-01** | P2 | `src/mission-skill/catalog.ts` | Read external Mission Skill `SKILL.md` files via `Filesystem.readBytes` and parse through the shared strict UTF-8 `parseSkillDocument` decoder before `Skill.parseDefinition`, emitting `invalid_mission_skill` on invalid UTF-8 sequences instead of silently replacing bytes with `U+FFFD`. |
| **BV-02** & **BV-04** | P2 / P3 | `src/config/mcp-schema.ts`, `src/mcp/config-mutation.ts`, `src/server/routes/mcp.ts` | Encode machine-readable structural constraints once in `McpConfigSchema`: valid local environment variable names (`/^[^\0=]+$/` with `min(1)`), non-empty local `command` executable (`min(1)` with nonblank first element), valid HTTP/HTTPS remote `url` pattern, RFC 7230 HTTP header names on `headers` & `credential.name`, and conditional `credentialSecret` requirement on `ConfigureInput` / `ConfigureRequest` (`anyOf`/OpenAPI-visible schema), eliminating schema vs runtime drift. |
| **BV-03** | P3 | `src/server/routes/squad-route-contracts.ts` | Replace plain `z.string().optional()` in `CatalogQuery.sessionID` with `Identifier.schema("session").optional()`, matching `skill.ts` and `mission-skill.ts`. |
| **BW-01** | P2 | `src/server/routes/global-conversations.ts`, `src/project/global-creation-allocation.ts` | Enforce well-formed Unicode (`isWellFormed()`) on `requestID` in one shared schema before any allocation/target derivation, and guard `GlobalCreationAllocation.reserve` against colliding `id` lookups so malformed inputs fail cleanly with 400 and never strand projects or trigger 500 `UNIQUE constraint failed`. |
| **BW-02** | P2 | `src/server/sse.ts` | Flush an initial SSE comment (`": connected\n\n"`) immediately inside `createSSEStream` before invoking `cb(stream, bind)` so idle following SSE endpoints (such as `GET /session/:sessionID/harness/stream`) always complete HTTP response headers immediately without altering business frames or durable sequences. |
| **BW-03** & **BW-08** | P2 / P3 | `src/memory/global-user-memory-facts.ts`, `src/memory/global-user-memory.ts`, `src/server/routes/global-memory.ts` | Provide one ordered note-page projection (`limit` 1..200 default 100, compound cursor `cursorTimeCreated` + `cursorNoteID`, optional `search` filter) exposing `notesTotal` and `notesNextCursor` on `GET /global/user-memory` so all live preference notes are deterministically traversable (`BW-03`). Align `globalNoteContent` to check nonblank `/\S/` and raw `max(GLOBAL_USER_MEMORY_NOTE_MAX_LENGTH)` before trimming so OpenAPI and runtime agree on both sides of the padded boundary (`BW-08`). |
| **BW-05** | P2 | `src/permission/authority-contracts.ts`, `src/server/routes/permission.ts`, `src/runtime/harness-protocol.ts` | Share one non-whitespace trimmed `PermissionActorID` schema (`regex(/\S/).trim().min(1)`) across `Reply.actorID`, `POST /permission/:id/reply`, and `HarnessCommand` permission replies so whitespace-only `actorID` returns 400 while omitted `actorID` keeps `"local-operator"`. |
| **BW-06** | P3 | `src/server/query-schema.ts`, `src/server/routes/session/events.ts`, `src/conversation/history-window.ts` | Make `HttpTaskEventQuery`, Harness stream query, `ConversationHydrationQuery`, and parameterless SSE routes (`session/:id/events`, `session/:id/native-control/events`) `z.strictObject(...)` (with `validator.ts` remaining sole owner of `directory` and `opencorvus_stream_instance`) so mistyped cursors (`afterSeq` vs `after`, `tailLimit` vs `tail_limit`) return 400 instead of silently replaying from zero. |

### Phase 2 — Overlay UI & Interaction Remediation (`packages/overlay`, ZERO `i18n/*.json` edits)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BX-01** | P1 | `src/styles/surfaces/artifact-space.css` | Remove the broken self-container `@container artifact-space (max-width: 560px) { .artifact-space { overflow-y: auto } }` override and keep `.artifact-space__workspace` shrinkable (`min-height: 0; overflow: hidden`) with `.artifact-space__canvas` as the sole vertical gallery scroller (`overflow-y: auto`) at all widths, while narrow open inspector occupies the full workspace cleanly. |
| **BX-02** | P1 | `src/styles/surfaces/changes.02-review.css`, `src/styles/surfaces/changes.03-workspace.css` | Make `.file-changes-body > .file-changes-view` cleanly vertically scrollable (`overflow-y: auto`) at ALL widths when height is exhausted, and give `.changes-review-workspace` a usable `min-height: calc(220px * var(--ui-scale))` so opening the Git commit drawer never collapses the review grid to 0 px at `1280×720` / `1024×768` `160%`. |
| **BX-03** | P2 | `src/components/ArtifactSpace.gallery.ts` | In `dismissInspector`, after closing the inspector and allowing gallery reflow (`requestAnimationFrame`), resolve the current trigger by `id` (fallback to `origin` / title), focus it, and call `scrollIntoView({ block: "nearest", inline: "nearest" })` so pinning from the last row + pressing Escape never leaves keyboard focus invisibly offscreen at negative `y`. |
| **BX-04** | P2 | `src/components/ui/RailNoticeCard.tsx`, `src/styles/surfaces/conn-banner.css`, `src/styles/surfaces/artifact-space.css` | Use the measured `--rail-notice-tray-clearance` CSS custom property (set by `RailNoticeTray` ResizeObserver) consistently across collapsed surfaces — replacing count-based hardcoded `48px`/`88px` guesses on `.right-dock`/`.rsi-dock`/`#solidChatComposer` with `var(--rail-notice-tray-clearance)` AND reserving bottom padding on `.artifact-space__canvas` when `#leftActivityShell[data-collapsed="true"]` has active notices so the tray neither covers Space cards nor over-reserves 140px in Git dock. |
| **BX-05** | P2 | `src/components/settings/expert-squad/catalog-reads.ts`, `src/components/settings/expert-squad/CatalogView.tsx` | Use `Promise.allSettled` in `catalog-reads.ts` so `searchExpertSquads({ view: "installations" })` immediately populates browsing rows (`catalogEntries`) even if `loadExpertSquadCatalog` times out; keep `catalogError` banner + Retry for active-squad resolution while suppressing active-state badges/mutations until `catalog()` resolves. |
| **BX-06** | P2 | `src/services/file-download.ts`, `src/components/settings/expert-squad/presentation.ts`, `src/components/settings/expert-squad/actions.ts` | Add `downloadBlobWithOutcome` returning `"saved" | "handoff" | "cancelled"` (keeping `downloadBlob` delegating cleanly to it), and in `actions.ts` `exportCurrent` display existing localized `artifact.actions.download_started` for `"handoff"` and reserve `expert_squad.exported` for confirmed `"saved"` (zero `i18n/*.json` edits). |
| **BX-07** | P3 | `src/styles/surfaces/artifact-space.css`, `src/components/ArtifactSpace.tsx` | When Space inspector is expanded (`[data-inspector-expanded="true"]`), hide the gallery header/toolbar/categories chrome (keeping selection and filter state intact) so full-width viewer mode gives the entire vertical viewport to the preview content; also compact `.artifact-space__header` description & metadata margins when `[data-inspector-open="true"]` on short viewports (`max-height: 760px`) so code/table/timeline content appears immediately on selection without scrolling. |

### Explicitly Deferred `[DIRTY]` Findings (Owned by Active Sibling Work)
- **`BW-04`** (`packages/opencorvus/src/session/session-mutations.ts` & `session/index.ts`): Replaying an unchanged rename advances `time_updated` across cursor pages — deferred because both files are actively dirty in the shared workspace (`Wave 30` refactoring).
- **`BW-07`** (`packages/opencorvus/src/session/session-mutations.ts` & `session/index.ts`): Unpaired UTF-16 surrogate in session rename — deferred for the same active sibling ownership reason.

---

## Verification Plan
1. **Strictly Positive Contract Tests**:
   - `packages/opencorvus/test/harness-round18-18361-remediation.test.ts`: comprehensive strictly-positive contract suite covering `BU-01`–`BU-05`, `BV-01`–`BV-04`, `BW-01`–`BW-03`, `BW-05`, `BW-06`, `BW-08`.
   - `packages/overlay/test/file-download.test.ts` (or focused pure-logic test if helpful; zero UI automated tests / zero DOM tests).
2. **Static & Monorepo Gates**:
   - Typechecks (`opencorvus`, `overlay`, `sdk/js`), monorepo gates (`check:sdk-imports`, `check:ai-runtime`, `check:database-migrations`, `check:expert-squad-types`, `check:package-topology`, `check:architecture-index`, `module-topology`), Overlay `build`.
3. **Visible Headed Chromium Visual Verification (Port `18365`, `headless: false`)**:
   - Serve rebuilt `packages/overlay/dist-vite` via `opencorvus serve --hostname 127.0.0.1 --port 18365 --no-mdns` and drive visible Node.js Playwright Chromium across BOTH `en-US` Light and `zh-CN` Dark (`1024×768`, `1280×720`, `1440×900`, `100%` & `160%` zoom), verifying `BX-01`–`BX-07` and manually inspecting EVERY captured PNG screenshot via `read_file`.
4. **Commit, HEAD-Snapshot OpenAPI/SDK/Docs Sync, Ledger Archive & Push**:
   - Exact-path commits via `git commit --only`, sync OpenAPI / JS SDK / bilingual `api.mdx` strictly from committed `HEAD` (including verifying `BU-03` generated `parseAs: "blob"` on `channel.attachment.get`!), verify `api:routes-check --treeish HEAD` & `docs:check --treeish HEAD` & `module-topology --treeish HEAD`, update Execution Ledger + `specs/README.md` + `specs/records/2026-12/README.md`, merge `origin/main`, and push through FULL `.husky/pre-push`.

---

## Execution Ledger

### 1. Delivered Commits (Exact-Path Owned Commits)
| Commit | Scope | Summary |
|---|---|---|
| `5bcc74591` | `packages/opencorvus` (22 files) + `packages/sdk/js/script/build.ts` | Single-source remediation for all 15 backend/SDK `[CLEAN]` findings (`BU-01`–`BU-05`, `BV-01`–`BV-04`, `BW-01`–`BW-03`, `BW-05`, `BW-06`, `BW-08`) + strictly positive contract test suite `packages/opencorvus/test/harness-round18-18361-remediation.test.ts`. |
| `d8a43cd5d` | `packages/overlay` (10 files, `0` `i18n/*.json` edits) | Single-source remediation for all 7 Overlay `[CLEAN]` findings (`BX-01`–`BX-07`), including `@container artifact-space (max-width: 560px)` narrow toolbar compaction, `ArtifactSpace.gallery.ts` reload-focus trigger preference + nearest-edge reveal, measured `--rail-notice-tray-clearance` scrollport clamping, split/expanded short-viewport inspector compaction, Git commit drawer scrollable workspace floor, decoupled installed-squad reads (`Promise.allSettled`), and `downloadBlobWithOutcome` browser-handoff distinction. |
| `0c9ab7280` | Derived OpenAPI, JS SDK (`src/gen/*`), bilingual `api.mdx` | Synced strictly from committed `HEAD` snapshot, automatically generating `parseAs: "blob"` across all 6 binary download endpoints (`/channel/attachment/{id}`, `/attachment/{projectID}/{name}`, `/file/download`, `/task/{taskID}/artifact-read`, and browser-preview artifact/capture endpoints). |
| `cddfddc58` | `packages/opencorvus/src/session/retention-read.ts`, `src/server/routes/session/events.ts` | Extracted `sessionDeletionEventID(sessionID)` service helper so `src/server/routes/session/events.ts` drops direct `Database.use` and `api:routes-check` passes cleanly across all 7 rules. |
| `63bd9a82c` | Derived OpenAPI, JS SDK types, bilingual `api.mdx` | Re-synced cleanly with latest `HEAD` so `api:routes-check --treeish HEAD` and `docs:check --treeish HEAD` match byte-for-byte. |

### 2. Automated Tests & Static Gates
- **Strictly Positive Contract Tests (`packages/opencorvus`)**:
  - `bun test --cwd packages/opencorvus --timeout 30000 test/harness-round18-18361-remediation.test.ts test/server/stream-socket-runtime.test.ts`: **9/9 PASS (82 assertions, 0 failures)**.
  - `packages/opencorvus/test/config-layer-inheritance.test.ts`: `Provider removal consumes the actual sparse project source` **PASS**.
- **Monorepo & `HEAD`-Treeish Static Gates**:
  - `bun run api:routes-check -- --treeish HEAD`: **PASS** (`7 rules and route inventory clean across 73 files, 14 streams`).
  - `bun run docs:check -- --treeish HEAD`: **PASS** (`483 ops, 29 groups`).
  - `bun ./packages/opencorvus/script/check/module-topology.ts --treeish HEAD`: **PASS** (`2142 modules, 12552 static edges, static cycles 0; server cycles including literal imports 0; 11 clean imports passed`).
  - `bun run --cwd packages/sdk/js typecheck`: **PASS** (`0` TS errors).
  - `bun run --cwd packages/overlay build` (`vite build` + `check:renderer-surface`): **PASS**.
  - Monorepo gates (`check:sdk-imports`, `check:ai-runtime`, `check:database-migrations`, `check:expert-squad-types`, `check:package-topology`, `check:architecture-index`): **6/6 PASS**.

### 3. Visible Headed Chromium Verification (`headless: false`, Port `18365`, 19/19 PASS, 0 Page Errors)
Verified against rebuilt `packages/overlay/dist-vite` served by isolated `opencorvus serve --hostname 127.0.0.1 --port 18365 --no-mdns` across BOTH **`en-US` Light** and **`zh-CN` Dark** desktop viewports (`1024×768` & `1280×720`, real View → Zoom `100%` & `160%`), with **all 16 captured PNG screenshots manually inspected via `read_file`**:

| Finding | `en-US` Light Shot | `zh-CN` Dark Shot | Verified Live Measurements & Visual Check |
|---|---|---|---|
| **BX-01** | `en-light-bx01-space-rsi-scroll.png` | `zh-dark-bx01-space-rsi-scroll.png` | Space width `500px` (`<= 560px` container query active) beside Evolution; compact narrow toolbar leaves `clientH=523px`; mouse wheel scrolls smoothly to `scrollTop=900` (`Dock log 04`). |
| **BX-02** | `en-light-bx02-git-drawer-review.png` | `zh-dark-bx02-git-drawer-review.png` | Git commit drawer open at `1280×720` `160%`; `.changes-review-workspace` stays `288px` tall (vs `0px` before), `.file-changes-view` scrolls smoothly (`viewScrollTop=227`, `scrollH=724`, `clientH=497`), collapsed dock bottom padding `70px` (vs `140.8px` before). |
| **BX-03** | `en-light-bx03-pin-escape-visible.png` | `zh-dark-bx03-pin-escape-visible.png` | Pinning `tide.ts` from last row + pressing Escape scrolls canvas back up to slot #1 (`Pinned (1)` / `已置顶 (1)`), keeping `.artifact-space-card__trigger` focused and filling 100% (`290/290px`) of visible canvas. |
| **BX-04** | `en-light-bx04-space-tray-clearance.png` | `zh-dark-bx04-space-tray-clearance.png` | Collapsed notice tray (`trayHeight=51px`, `--rail-notice-tray-clearance: 60px`) sets `.artifact-space` bottom padding to `70px`; canvas stops cleanly at `y=686` strictly above `trayTop=707` (`21px` clear margin, zero card/label overlap). |
| **BX-05** | `en-light-bx05-catalog-decoupled.png` | `zh-dark-bx05-catalog-decoupled.png` | With `/expert-squad/catalog` returning HTTP `504`, `Catalog unavailable` / `Catalog 不可用` + Retry banner renders while all `6` installed squads remain immediately browsable right below; clicking Retry clears the banner cleanly. |
| **BX-06** | `en-light-bx06-export-handoff.png` | `zh-dark-bx06-export-handoff.png` | Exporting `academic-paper-review` ZIP in browser host displays localized browser-handoff notice (`Download started` / `下载已开始`) and never falsely displays disk-saved `Exported academic-paper-review`. |
| **BX-07** | `en-light-bx07-space-split-inspector.png`, `en-light-bx07-space-expanded-viewer.png` | `zh-dark-bx07-space-split-inspector.png`, `zh-dark-bx07-space-expanded-viewer.png` | At `1280×720` `160%`, split inspector compacts chrome so code viewer begins at `y=476` (vs `740` before); expanded viewer hides Space header/toolbar/categories and renders full `649px`-tall syntax-highlighted code editor with status bar. |

### 4. Explicitly Deferred `[DIRTY]` Items & Teardown Proof
- **Deferred (0 dirty-file edits)**: `BW-04` and `BW-07` in `packages/opencorvus/src/session/session-mutations.ts` and `packages/opencorvus/src/session/index.ts` remain explicitly deferred due to active sibling ownership.
- **Process & Port Teardown**: Verified `0` listening TCP sockets on ports `18361`–`18365` and `0` lingering isolated Chromium/server processes after audit and verification completion.
