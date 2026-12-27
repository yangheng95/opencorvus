# Round 16 (Ports 18341–18345) — Astra Real-Machine Harness Audit & Optimization (Slices BM–BP)

- **Date**: 2026-12-27 / 2026-12-28
- **Baseline Commit**: `f29480b4c` (audit launch); live `HEAD` at implementation start: `b569eaba3`
- **Isolated Audit Ports**: `18341` (Slice BM), `18342` (Slice BN), `18343` (Slice BO), `18344` (Slice BP visible GUI); **Verification Port**: `18345` (visible headed Chromium)
- **Status**: Completed & Verified — 35/35 `[CLEAN]` findings resolved, 69/69 positive tests passing, 7/7 monorepo gates passing, `api:routes-check` & `docs:check` passing on `HEAD`, 19/19 visible Chromium checks & 16/16 PNG screenshots manually inspected across `en-US` Light and `zh-CN` Dark, 0 lingering listeners on `18341`–`18345`

---

## Recall

### 1. User Original Request
> “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### 2. Hard Constraints (`AGENTS.md`)
- **Plan-first**: Persist this spec with `Recall` before editing any source file; re-read `Recall` after any compaction.
- **Horizontal shared-mechanism audit**: Audit every concurrency, serialization, cleanup, search-normalization, and schema-projection defect across all sibling entry points (`BM-01` detached `.finally()` chains, `BM-02` `unicodeCaseInsensitiveGlob` callers, `BM-05` side-chat/fork creation symmetry, `BO-01` SDK body serialization, `BO-02` Skill directory identity) before modifying code.
- **Single source of truth**: Fix real root causes directly; zero fallbacks, zero compatibility shims, zero dual validators, zero host-side LLM (Large Language Model) gates, and never alter delivered OCV2 migrations (`v1`–`v32`).
- **Strictly positive contract tests only**: Add focused positive contract tests for every non-UI (User Interface) fix; zero negative tests asserting "does not happen / not called / absent"; zero UI automated tests.
- **Visible GUI verification**: Verify every UI fix (`BP-01`–`BP-07`) in visible headed Chromium (`headless: false`, Node.js Playwright) served by `opencorvus serve --hostname 127.0.0.1 --port 18345 --no-mdns` across `en-US` Light and `zh-CN` Dark desktop viewports (`1024×768`, `1280×720`, `1440×900`, 100% & 160% zoom), manually inspecting every captured PNG screenshot via `read_file`.
- **Workspace & Git safety**: Preserve all pre-existing dirty sibling files and untracked artifacts; commit exact paths via `git commit --only -- <exact-paths>`; sync derived OpenAPI / SDK (Software Development Kit) / bilingual API docs strictly from committed `HEAD`; merge `origin/main` (never rebase/force-push) and push via full `.husky/pre-push` (never `--no-verify`).

### 3. Audit Inputs & Live Verification Evidence
Four parallel read-only Astra (Codex CLI `0.177.0`, model `gpt-6.3-astra`) real-machine audits completed with **0 repository edits** and **0 lingering listeners** on ports `18341`–`18344`:
- **Slice BM** (`scratch/r16-harness/bm/BM-audit.md`, port `18341`, 572 completed probes + cold restarts): **8/8 `[CLEAN]`** (`2 P1`, `4 P2`, `2 P3`).
- **Slice BN** (`scratch/r16-harness/bn/BN-audit.md`, port `18342`, 272 HTTP + 27 SQLite probes): **7 `[CLEAN]`** (`1 P2`, `6 P3`) + 1 `[DIRTY]` (`BN-08`, dirty sibling `server/openapi.ts` skipped).
- **Slice BO** (`scratch/r16-harness/bo/BO-audit.md`, port `18343`, 378 live HTTP/SDK/local probes): **13/13 `[CLEAN]`** (`1 P1`, `3 P2`, `9 P3`).
- **Slice BP** (`scratch/r16-harness/bp/BP-audit.md`, port `18344`, visible Chromium `headless: false`, 343 screenshots, 1,238 HTTP responses): **7 `[CLEAN]`** (`4 P2`, `3 P3`, including `BP-06` whose target `skill-install-form.ts` is now committed and clean in `b569eaba3`) + 1 `[DIRTY]` (`BP-08`, dirty sibling `store/app.ts` skipped).

Total verified scope: **35 `[CLEAN]` findings** (`3 P1`, `12 P2`, `20 P3`) with **0 overlap** against live `git status --short`.

### 4. Horizontal Shared-Mechanism Audits Completed
1. **Detached `.finally()` Unhandled Rejection Audit (`BM-01`)**:
   - Audited every `void *.finally(` and queue/serializer cleanup across `packages/opencorvus/src/` and `packages/util/src/`.
   - Found `task-api/retention-lane.ts:41` (`void run.finally(...)`) caused live process termination (`exit code 7`) on rejected archive/delete (e.g. HTTP 404 `NotFoundError`).
   - Also discovered two lurking siblings with identical missing `.catch(() => undefined)` on detached `.finally()`: `project/instance-admission.ts:176` (`void identityKnown.finally(...)`) and `runtime/memory-metrics.ts:139` (`void operation.finally(...)`). All three will be fixed consistently using one settled cleanup chain without swallowing caller-facing rejections.
2. **`unicodeCaseInsensitiveGlob` Second-Argument Audit (`BM-02`, `BM-06`)**:
   - Audited every call site across the monorepo (`artifact-space/query.ts`, `memory/search.ts`, `session/session-queries.ts`, `work-ledger/candidate-query.ts`, tests).
   - Confirmed `memory/search.ts:120` passed `unicodeCaseInsensitiveGlob` directly to `.map(...)`, binding array index `0` to positional `maxBytes` and crashing 7 task read endpoints whenever a task request line contained punctuation while project memory existed.
   - Changing `unicodeCaseInsensitiveGlob(term: string, options?: { maxBytes?: number })` eliminates positional `.map()` index binding structurally across the entire codebase, while also applying NFC normalization to `unicodeCaseInsensitiveGlob` / `artifact-space` search so NFD and NFC filenames (`Café.txt` vs `Cafe\u0301.txt`) match identically with or without extensions (`BM-06`).
3. **Side-Chat Creation Symmetry (`BM-05`)**:
   - Audited all callers of `POST /session/:sessionID/side-chat` (`cli/interactive/slash.ts:230`, `server/project-route-context.ts:130`, `test/server/side-chat.test.ts`, `test/project-route-context.test.ts`, and dirty sibling `test/harness-round8-yz-astra-remediation.test.ts`).
   - Confirmed `POST /session/:sessionID/side-chat` is an active CLI & SDK contract that simply omitted optional `requestID` forwarding to `port.submit({ type: "fork", purpose: "side-chat", requestID })`. Sharing the exact `requestID` body schema and 409 conflict contract with `POST /session/:sessionID/fork` gives identical retry idempotency from one source without breaking CLI `/side` or colliding with dirty sibling tests.
4. **JS SDK Request Body Serialization (`BO-01`)**:
   - Audited `packages/sdk/js/script/build.ts` (`patchTransportTemplate`), `packages/sdk/js/src/gen/client/client.gen.ts`, `packages/sdk/js/src/gen/sdk.gen.ts`, and `packages/opencorvus/src/server/routes/transport.ts`.
   - Confirmed `@hey-api/client-fetch`'s `beforeRequest` unconditionally invokes default `jsonBodySerializer` even when the body is a native Fetch binary/form value (`Blob`, `File`, `ArrayBuffer`, `ArrayBufferView`, `FormData`, `URLSearchParams`, `ReadableStream`) or a `string` sent with a non-JSON `Content-Type` (`text/plain`, `application/octet-stream`). Patching `patchTransportTemplate("fetch", ...)` in `packages/sdk/js/script/build.ts` fixes every current and future multi-media-type SDK operation structurally and survives regeneration.

---

## Phased Remediation Matrix (35/35 `[CLEAN]` Findings)

### Phase 1 — Shared Packages (`packages/util`, `packages/channel-config`, `packages/transport-protocol`, `packages/sdk/js`, `packages/plugin`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BM-02** (API) & **BM-06** (core) | P1 / P2 | `packages/util/src/unicode-search.ts`, `packages/util/test/round15-contracts.test.ts` | Change `unicodeCaseInsensitiveGlob(term: string, options?: { maxBytes?: number })` so positional array indices from `.map(...)` can never override `MAX_SQLITE_GLOB_PATTERN_BYTES`, and normalize input via `.normalize("NFC")` so NFD/NFC accented queries match NFC-indexed titles/paths consistently. |
| **BO-01** | P1 | `packages/sdk/js/script/build.ts`, `packages/sdk/js/test/round16-bo-sdk-body.test.ts` | Patch generated fetch `client.gen.ts` in `patchTransportTemplate("fetch", ...)` so default JSON serialization is bypassed for native Fetch binary/form bodies (`Blob`, `ArrayBuffer`, `ArrayBuffer.isView`, `FormData`, `URLSearchParams`, `ReadableStream`) and for `string` bodies when `Content-Type` is non-JSON (fixing `prepareStream` `text/plain`, `Uint8Array`, and `Blob` corruption cleanly). |
| **BO-10** (core) | P3 | `packages/util/src/http-url.ts` (NEW), `packages/channel-config/src/resolve.ts`, `packages/opencorvus/src/config/mcp-schema.ts`, `packages/transport-protocol/src/native/preview.ts` | Introduce one shared `isValidHttpDestinationUrl(url: string)` validator in `@opencorvus-ai/util/http-url` enforcing `http:`/`https:`, non-empty host, and rejecting `port === "0"`; reuse across MCP remote config, channel endpoint resolution, and browser preview URL checks. |
| **BO-11** | P3 | `packages/channel-config/src/resolve.ts` | Reject non-string / non-number values (such as 1-element arrays `[18343]` or objects) BEFORE decimal port parsing in `resolveChannel`, emitting `invalid_webhook_port`. |
| **BO-07** | P3 | `packages/opencorvus/src/expert-squad/id.ts` | Re-export `ExpertSquadIDSchema` and `ExpertSquadNamespaceSchema` directly from `@opencorvus-ai/sdk/expert-squad-manifest-v2` (single authoritative source shared by runtime, SDK, and plugin) while keeping runtime-only built-in namespace constants locally. |

### Phase 2 — Backend Core, Control Plane, RSI, Skills, Squads, MCP, Transport & Routes (`packages/opencorvus`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BM-01** | P1 | `src/task-api/retention-lane.ts`, `src/project/instance-admission.ts`, `src/runtime/memory-metrics.ts` | Attach cleanup directly inside the returned/stored promise chain via `run.then(onDone, onError)` (or `.finally(cleanup)` chained with `.catch(() => undefined)` on the internal queue tail only, never discarding a rejecting `.finally()` promise). Also harden sibling detached `.finally()` in `instance-admission.ts` and `memory-metrics.ts`. |
| **BM-02** | P1 | `src/memory/search.ts` | Call `technicalTerms.map((term) => unicodeCaseInsensitiveGlob(term))` so punctuation-bearing task requests never fail memory recall across all 7 task read endpoints. |
| **BM-03** | P2 | `src/server/routes/orchestrator-artifacts.ts`, `src/server/routes/orchestrator-control.ts` | Share a typed `TaskModelResolutionBadRequest` response declaration (including `MissingModelConfigError` & `ProviderModelNotFoundError`) on both `GET /task/:taskID/operator-model-context` and `POST /task/:taskID/message`. |
| **BM-04** | P2 | `src/task-api/messages.ts` | Before calling `buildTaskSessionMessageBundle` (which resolves models and attachments), check replay first and enforce `requireExecutableTask` so archived tasks reliably return HTTP 409 `TaskExecutionIneligibleError` even when no model is configured. |
| **BM-05** | P2 | `src/server/routes/session/lifecycle.ts` | Accept optional `{ requestID?: NonBlankRequestID }` on `POST /session/:sessionID/side-chat` (matching `POST /session/:sessionID/fork`) and forward `requestID` to `port.submit({ type: "fork", purpose: "side-chat", requestID })` with 409 conflict declaration. |
| **BM-06** | P2 | `src/artifact-space/query.ts`, `src/artifact-space/projection.ts` | Normalize `cleaned` search text and `search_text` projection via `.normalize("NFC")` so NFD/NFC accented queries match `Café.txt` identically with or without extensions. |
| **BM-07** | P3 | `src/artifact-space/query.ts` | In `setArtifactSpacePin`, read existing pin row inside `Database.immediateTransaction`: if already pinned, return stored `time_pinned` without overwriting or emitting a change event; if already unpinned, return `pinnedAt: null` without emitting a spurious change event. |
| **BM-08** | P3 | `specs/current/architecture/07-panel.md` | Correct lines 9021–9027 so `task.time.updated` is accurately documented as the SQL-computed API projection in `engine/store.ts` rather than a non-existent `engine_task.time_updated` column, and distinguish it from board `task.activity.updated`. |
| **BN-01** | P2 | `src/rsi/contracts/mutations.ts` | Emit an OpenAPI-visible `anyOf` (via `z.union` or `.meta({ anyOf: ... })` / explicit schema projection) requiring at least one of the 12 `POLICY_UPDATE_FIELDS` on `RsiPolicyUpdateRequestSchema` alongside the runtime check. |
| **BN-02** | P3 | `src/rsi/event-feed.ts`, `src/server/routes/rsi.ts` | Reject `after > high` in `RsiEventFeed.page` with `RsiDomainError("invalid_request")` (HTTP 400) so `nextCursor` never retreats backwards below the caller's requested exclusive cursor; document the valid range on the query parameter. |
| **BN-03** | P3 | `src/rsi/contracts/genome.ts`, `src/server/routes/global-conversations.ts` | Express nonblank string requirements with schema-visible regex `/\S/` so `packages/sdk/openapi.json` rejects whitespace-only `targetActivationID` and `requestID` statically as well as at runtime. |
| **BN-04** | P3 | `src/server/routes/rsi.ts` | Reuse `HttpOptionalDirectoryQuery` from `src/server/query-schema.ts` across RSI directory query schemas (`OverviewQuerySchema`, `GenerationsQuerySchema`, `GenerationDiffQuerySchema`, `AssetContentQuerySchema`, `SkillsQuerySchema`, `ConversationsQuery`) so whitespace-only `directory` uniformly returns 400 `invalid_request` and empty/omitted values never falsely infer project scope. |
| **BN-05** & **BN-06** | P3 / P3 | `src/server/routes/global-automations.ts`, `src/server/routes/global-conversations.ts`, `src/bus/publication-read.ts` | Replace `z.coerce.number()` with strict decimal-integer query parsers (`httpQueryLimit(100)` for automation history; decimal-integer adapters for `/global/publication` and `/global/publication/source` keeping numeric limits/defaults intact). Declare `x-opencorvus-has-more` and `x-opencorvus-next-cursor` response headers on `/automations/:id/fires` and `/automations/:id/runs` using one shared header constant map. |
| **BN-07** | P3 | `src/server/routes/question.ts` | Validate `:requestID` on `POST /question/:requestID/reply` and `/reject` with `Question.Request.shape.id` (`Identifier.schema("question")`). |
| **BO-02** | P2 | `src/skill/publication-recovery.ts`, `src/skill/manager.ts`, `src/skill/installed-inventory.ts`, `src/server/routes/skill.ts`, `src/server/error-handler.ts` | Introduce one `importedSkillDirectoryName(name)` mapping: keep exact lowercase ASCII directory for lossless ASCII names (zero migration break), and assign deterministic collision-free `<prefix>-u-<sha256_12>` for Unicode/non-lossless names; map `SkillOwnershipError` to HTTP 409 in `error-handler.ts` and declare 409 on `POST /skill/import-file`. |
| **BO-03** | P2 | `src/skill/manager-bundles.ts`, `src/server/routes/skill.ts` | Enforce mutually exclusive import sources (exactly one of inline `content`, non-empty `files`, or `archiveBase64`) and mutually exclusive per-file byte representations (`content` XOR `contentBase64`), returning field-level HTTP 400 on ambiguous inputs. |
| **BO-04** | P2 | `src/server/routes/skill.ts` | Share `Identifier.schema("session")` and declare 404 (`NotFoundError`) + 400 (`PromptProfileNotFoundError` / `BAD_REQUEST_SCHEMA`) on `GET /skill/mounts` and `PATCH /skill/mount`. |
| **BO-05** | P3 | `src/server/routes/squad-route-contracts.ts` | Validate `expectedVersion` in `ImportExactFileInput` with `ExpertSquadVersionSchema` before archive decoding. |
| **BO-06** | P3 | `src/expert-squad/package-archive-input.ts` | Only treat a shared first path segment as a wrapper directory when every entry has at least two segments (`parts.length >= 2`); report missing root `expert-squad.jsonc` directly when only root files exist. |
| **BO-08** | P3 | `src/expert-squad/catalog.ts`, `src/server/routes/squad-reads.ts` | Express physical-vs-effective selector relationship cleanly in the route query schema (discriminating `built_in`/omitted vs physical `project`/`global` + `namespace`, or documenting explicit query constraints consistently across `inspect` & `settings`). |
| **BO-09** | P3 | `src/config/mcp-schema.ts`, `src/mcp/config-mutation.ts`, `src/server/routes/mcp.ts` | Share one nonblank trimmed `McpServerNameSchema` across `POST /mcp`, `DELETE /mcp`, `POST /mcp/connect`, and `POST /mcp/disconnect` so blank/whitespace names always return field-level 400 while valid missing names keep 404. |
| **BO-10** (MCP) | P3 | `src/config/mcp-schema.ts` | Validate remote MCP `url` through shared `isValidHttpDestinationUrl` (rejecting port `0`). |
| **BO-12** | P3 | `packages/transport-protocol/src/stream-socket.ts` (or `src/server/routes/transport.ts`) | Declare typed `StreamTransportError` response schemas on 400 (`invalid-target` | `invalid-body`) and 503 (`listener-required`) matching 413/429 so generated SDK error types are strongly typed instead of `unknown`. |
| **BO-13** | P3 | `src/server/routes/browser-preview.ts` | Require nonblank `targetID` (`/\S/`) on browser preview target routes and add machine-readable URL pattern/description + viewport uniqueness schema notes. |

### Phase 3 — Overlay UI Remediation (`packages/overlay`)
| Finding | Sev | Target File(s) | Single-Source Root-Cause Fix |
|---|---|---|---|
| **BP-01** | P2 | `src/components/right-dock/views.overflow.tsx` | Scope `ArrowDown`/`ArrowUp` from the tab-switcher filter input exclusively to `filteredSwitcherTabs()`; when there are zero matches, prevent default arrow propagation into global actions like "Close saved tabs" and keep focus in the search input. |
| **BP-02** | P2 | `src/components/settings/market-model.tsx`, `src/components/settings/ExpertSquadMarketPanel.tsx` | Track pending search commitment (`query() !== committedQuery()`) and defer/re-resolve `ArrowDown` navigation against the committed gallery once results settle while the user still owns search focus, preventing focus from dropping to `document.body` when debounced results replace the card subtree. |
| **BP-03** | P2 | `src/styles/surfaces/settings.09-providers.css` | Under the existing `@container settings-content` narrow/compact layout, stack provider display name + technical ID on a full-width top row with wrapping allowed (`white-space: normal; overflow-wrap: anywhere`) and place model count + `Configure` below so regional variants (`Alibaba (China)` / `alibaba-cn` vs `Alibaba` / `alibaba`) stay completely legible at 160% zoom. |
| **BP-04** | P2 | `src/components/ArtifactSpace.gallery.ts`, `src/components/ArtifactSpace.tsx` | Distinguish an unresolved incoming deep-link `entryID` returning 404 from removal of an already-open item: keep the gallery usable, focus the Space heading, and show dismissible feedback reusing existing bilingual key `workspace.location_open_failed_title` (zero edits to dirty `i18n/*.json`). |
| **BP-05** | P3 | `src/components/ConfigDialogHost.tsx` | Attach a `ResizeObserver` to the settings navigation tab rail; when rail height shrinks (e.g., 100% -> 160% zoom) and the currently focused tab inside the rail falls outside its visible scroll bounds, call `scrollIntoView({ block: "nearest" })` without stealing focus or altering selection. |
| **BP-06** | P3 | `src/components/settings/skill-market/skill-install-form.ts` | When closing Install Skill via Escape/Cancel and restoring focus to the trigger button, call `trigger.scrollIntoView({ block: "nearest" })` before `trigger.focus()` so the focused button is never stranded above the viewport (`y < 0`). |
| **BP-07** | P3 | `src/services/workspace.ts` | Admit a non-empty newly discovered default project directory through the same `project/current` registration path used by manual selection BEFORE publishing `currentDirectory`, eliminating the cold-start `GET /global/rsi/overview?scope=project&directory=...` HTTP 400 (`project_identity_required`) race while keeping directory-free startup intact. |

---

## Verification Plan
1. **Positive Contract Tests**:
   - `packages/util/test/round15-contracts.test.ts` & `packages/util/test/round16-contracts.test.ts`: positive tests for `unicodeCaseInsensitiveGlob` options-object signature + NFC normalization (`BM-02`, `BM-06`) and `isValidHttpDestinationUrl` (`BO-10`).
   - `packages/channel-config/test/round16-bo-contracts.test.ts`: positive tests for port-0 URL rejection (`BO-10`) and array webhookPort rejection (`BO-11`).
   - `packages/sdk/js/test/round16-bo-sdk-body.test.ts`: positive tests verifying exact outgoing wire bytes for `prepareStream` with JSON, `text/plain`, `Uint8Array`, and `Blob` (`BO-01`), plus typed 400/503 `StreamTransportError` (`BO-12`).
   - `packages/opencorvus/test/harness-round16-18341-remediation.test.ts`: comprehensive strictly-positive contract tests covering `BM-01`–`BM-07`, `BN-01`–`BN-07`, `BO-02`–`BO-13`.
2. **Static & Monorepo Gates**:
   - Typechecks across `util`, `channel-config`, `transport-protocol`, `sdk/js`, `plugin`, `opencorvus`, `overlay`; monorepo architecture/topology/migration/dead-code checks; Overlay `build`, `check:renderer-surface`, `check:i18n`, `check:css-tokens`.
3. **Visible Headed Chromium Visual Verification (Port `18345`)**:
   - Serve built `packages/overlay/dist-vite` via `opencorvus serve --hostname 127.0.0.1 --port 18345 --no-mdns` and drive visible `chromium.launch({ headless: false })` via Node.js Playwright across `en-US` Light and `zh-CN` Dark (`1024×768`, `1280×720`, `1440×900`, 100% & 160% zoom) verifying `BP-01`–`BP-07` with **0 unexpected startup 400s** (proving `BP-07` eliminates the cold-start Evolution 400!), **0 uncaught page errors**, and **manual `read_file` visual inspection of EVERY captured PNG screenshot**.
4. **Commit, HEAD-Snapshot OpenAPI/SDK/Docs Sync, Ledger Archive & Push**:
   - Exact-path commits per package (`git commit --only`), sync OpenAPI/JS SDK/bilingual `api.mdx` strictly from committed `HEAD`, verify `api:routes-check --treeish HEAD` & `docs:check --treeish HEAD`, update Execution Ledger + `specs/README.md` + `specs/records/2026-12/README.md`, run `check:architecture-index`, merge `origin/main`, and push through full `.husky/pre-push`.

---

## Execution Ledger

### 1. Commits Delivered (`main`)
| Commit | Scope | Summary |
|---|---|---|
| `ef8d81cf5` | `packages/util`, `packages/channel-config`, `packages/transport-protocol`, `packages/sdk/js` | Options-object `unicodeCaseInsensitiveGlob` (`BM-02`), single-source `parseHttpDestinationUrl` rejecting port `0` (`BO-10`), scalar `webhookPort` validation (`BO-11`), fetch SDK non-JSON / binary body passthrough (`BO-01`), and positive contract suites. |
| `5bf2c9221` | `packages/opencorvus`, `specs/current/architecture/07-panel.md` | Settled cleanup chains in `retention-lane.ts`, `instance-admission.ts`, `memory-metrics.ts` (`BM-01`); memory search glob fix (`BM-02`); model-resolution 400 declarations (`BM-03`); pre-model archived task 409 gate (`BM-04`); side-chat `requestID` idempotency (`BM-05`); Space NFC search & idempotent pin (`BM-06`, `BM-07`); panel doc SQL projection fix (`BM-08`); RSI/automation/publication/question contracts (`BN-01`–`BN-07`); Skill Unicode identity + 409 mapping + XOR bundle unions + session mounts (`BO-02`–`BO-04`); Squad/MCP/stream transport/browser preview contracts (`BO-05`–`BO-13`); and comprehensive positive suite `harness-round16-18341-remediation.test.ts`. |
| `cda3f94ac` | `packages/overlay` | Right-dock overflow Arrow key scoping (`BP-01`), Squad Market debounced ArrowDown focus preservation (`BP-02`), scale-invariant `@container settings-content (max-width: 42em)` Providers card wrapping at 160% zoom (`BP-03`), Artifact Space missing deep-link dismissible localized warning (`BP-04`), Settings rail `ResizeObserver` focused-tab reveal (`BP-05`), Skill Library Install Skill Escape scroll-before-focus (`BP-06`), and cold-start default directory admission eliminating `/global/rsi/overview` 400 (`BP-07`). |
| `9710fb7ec` | `packages/overlay` | Isolated Round 16 `BP-02` `ExpertSquadMarketPanel.tsx` hunk cleanly from a concurrent uncommitted sibling helper (`./market-presentation`), preserving the sibling working-tree state untouched. |
| `af9b77251` | `packages/sdk`, `packages/web` | Synced `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/{client/client.gen.ts,sdk.gen.ts,types.gen.ts}`, and bilingual `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` strictly from committed `HEAD`. |

### 2. Automated Verification & Monorepo Gates
- **Positive Contract Tests (69/69 PASS, 0 FAIL, 0 negative tests)**:
  - `packages/util`: `tsc --noEmit` 0 errors; `bun test` **25/25 PASS** (10,654 assertions).
  - `packages/channel-config`: `tsc --noEmit` 0 errors; `bun test` **2/2 PASS**.
  - `packages/transport-protocol`: `tsc --noEmit` 0 errors.
  - `packages/sdk/js`: `tsc --noEmit` 0 errors; `bun test test/round16-bo-sdk-body.test.ts test/wave53-transport.test.ts` **18/18 PASS** (241 assertions) against freshly materialized `src/gen/client/client.gen.ts`.
  - `packages/opencorvus`: `tsc --noEmit` 0 errors; `harness-round16-18341-remediation.test.ts` **6/6 PASS**, `harness-round15-18331-remediation.test.ts` **7/7 PASS**, `test/server/side-chat.test.ts` **11/11 PASS**.
- **Monorepo Static & Contract Gates (ALL PASS)**:
  - `check:sdk-imports`, `check:ai-runtime`, `check:database-migrations`, `check:expert-squad-types`, `check:package-topology`, `check:module-topology`, `check:architecture-index`: **7/7 PASS**.
  - `packages/overlay`: `check:i18n` PASS (6,020 keys); `build` (`vite build` + `check:renderer-surface`) PASS; `settings.09-providers.css` verified 0 unresolved tokens.
  - `bun run api:routes-check -- --treeish HEAD` (`treeish:af9b7725188a`): **PASS** (`7 rules and route inventory clean across 73 files, 14 streams`).
  - `bun run docs:check -- --treeish HEAD`: **PASS** (`483 ops, 29 groups`).

### 3. Visible Headed Chromium Verification (`18345`, `headless: false`, 19/19 PASS & 16/16 PNGs Inspected)
Served `packages/overlay/dist-vite` via `opencorvus serve --hostname 127.0.0.1 --port 18345 --no-mdns` (`uiIdentity: directory:dcb1dbc6bb1741f9ef4345ae35528a1a3c7ae8c158a1c6689fbb527cbb3e7e55`), verified across **both `en-US` Light and `zh-CN` Dark** with **0 console errors, 0 uncaught page errors, and 0 unexpected HTTP 4xx/5xx responses** (`ALL_ROUND16_VISIBLE_GUI_CHECKS_PASSED 19`):

| Finding | `en-US` Light PNG (Inspected) | `zh-CN` Dark PNG (Inspected) | Visual Inspection Outcome |
|---|---|---|---|
| **BP-07** Cold launch RSI overview | `en-light-bp07-cold-start.png` | `zh-dark-bp07-cold-start.png` | Cold start admits project before RSI overview; `Evolution · Collecting` / `自进化 · 积累中` rendered with 0 HTTP 400. |
| **BP-05** Archive tab zoom reveal | `en-light-bp05-archive-zoom.png` | `zh-dark-bp05-archive-zoom.png` | Shrinking viewport from `1440×900` to `900×562` keeps focused `Archive` / `归档` tab visibly scrolled inside left rail (`tabTop: 512, tabBottom: 542` inside `railTop: 127..546`). |
| **BP-03** Providers 160% legibility | `en-light-bp03-providers-160.png` | `zh-dark-bp03-providers-160.png` | At `1024×768` 160% app zoom, `@container settings-content (max-width: 42em)` stacks into clean 2-row cards; `Alibaba` (`alibaba`), `Alibaba (China)` (`alibaba-cn`), and `Vercel AI Gateway` (`vercel`) render with `titleClipped: false, idClipped: false`. |
| **BP-02** Squad Market debounced ArrowDown | `en-light-bp02-market-focus.png` | `zh-dark-bp02-market-focus.png` | Fast paste `"research"` + immediate `ArrowDown` (`<180ms` debounce) preserves focus cleanly on fresh filtered card `Details` / `详情` button (`browser-research-acceptance`), never dropping to `document.body`. |
| **BP-06** Skill Library Escape focus | `en-light-bp06-skill-esc.png` | `zh-dark-bp06-skill-esc.png` | Closing Install Skill with `Escape` scrolls `+ Install Skill` / `+ 安装技能` cleanly into viewport (`top: 336..337, bottom: 378`) with visible focus ring. |
| **BP-01** Overflow filter ArrowDown scope | `en-light-bp01-after-down.png`, `en-light-bp01-after-enter.png` | `zh-dark-bp01-after-down.png`, `zh-dark-bp01-after-enter.png` | On empty `"no-such-view"` filter while `Close saved tabs (3)` / `关闭已保存标签页 (3)` is visible, `ArrowDown` + `Enter` keeps focus in `right-dock-tab-filter` and preserves all 4 open tabs (`Explorer`/`资源管理器`, `review.txt`, `readme.md`, `sample.txt`). |
| **BP-04** Space missing deep-link | `en-light-bp04-space-missing-link.png` | `zh-dark-bp04-space-missing-link.png` | Opening `?surface=space&entryID=bp-retired-deliverable` displays localized warning banner (`Could not open this workspace link` / `无法打开此工作区链接` + `bp-retired-deliverable` + `Close`/`关闭`), focuses `#artifactSpaceTitle`, and restores heading focus cleanly on dismiss. |

### 4. Process & Port Teardown Proof
- Verified `0` listeners across isolated ports `18341`–`18345` after both Astra audits and visible Chromium verification.
- Preserved all unrelated concurrent working-tree changes across the shared workspace; zero sibling regressions introduced.
