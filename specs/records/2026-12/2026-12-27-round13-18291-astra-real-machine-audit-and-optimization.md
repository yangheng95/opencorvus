# Round 13 Astra Real-Machine Audit and Remediation (Slices AS–AV, Ports 18291–18294)

- **Date**: 2026-12-27
- **Status**: Completed (46/46 `[CLEAN]` Root-Cause Remediated, Tested & Visually Verified)
- **Slices & Isolated Ports**:
  - **Slice AS** (Port `18291`): `browser`, `browser-use`, `browser-preview`, `computer-use` & clean server routes (`browser`, `browser-extension`, `browser-preview`, `computer`)
  - **Slice AT** (Port `18292`): `work-artifact`, `task-artifact`, `artifact-catalog`, `interactive-artifact`, `integrity`, `goal-workload-analyst`, `packages/channel-config` & clean server routes (`interactive-artifact`, `orchestrator-artifacts`, `space`, `work-ledger`)
  - **Slice AU** (Port `18293`): `engine` shared coordination/dispatch/lease/cancellation/mailbox/recovery mechanisms, `memory`, `shell`, `sandbox`, `hooks` & clean server routes (`mailbox`, `global-memory`, `orchestrator-*`, `session/{inbox,execution,events}`)
  - **Slice AV** (Port `18294`): Visible headed Chromium (`headless: false`) real-machine workbench audit across clean Overlay surfaces (File Explorer, Workspace Search, Scheduled Automations, Settings, LogViewer, ProjectDeliveries, BrowserDockLive, BrowserPreviewPanel, QueueDock, FloatingStatusHud, ContinuousGoalControl, DiffView, TitlebarMenubar)
  - **Visual Verification Port**: `18295` (visible headed Chromium `headless: false`, `en-US` Light + `zh-CN` Dark)

---

## Recall

### User Original Request
> “继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化”

### Hard Constraints (`AGENTS.md`)
1. **Plan-First & Evidence-Backed**: Record this spec with complete `Recall` before editing any production file. Every finding is backed by real-machine execution output (live HTTP/SSE, SQLite OCV2 v31, cold restarts, PowerShell workers, visible Chromium screenshots) and verified directly against live repository source.
2. **Single Source of Truth**: Zero fallbacks, zero legacy compatibility shims, zero dual read/write paths, zero host-side LLM workflow gates. Delete dangling/duplicate representations (such as `diagnostics.json` / `diagnosticsPath` in browser-preview) when consolidating onto the authoritative source.
3. **Database Migration Invariant**: Never rewrite delivered OCV2 migrations (`v1`–`v31`). For **AT-01**, add a new versioned, data-preserving OCV2 **v32** migration that verifies existing `catalog_metadata_sha256` before canonicalizing `catalog_resource_media_types` to UTF-16 code-unit order and recomputing `catalog_metadata_sha256`.
4. **Testing & UI Delivery**:
   - Write strictly **positive** contract tests for all non-UI fixes (`AS-01..AS-17`, `AT-01..AT-15`, `AU-01..AU-06`). Zero negative tests.
   - Zero UI automated tests (no source-text assertions, DOM/component tests, Playwright tests in `packages/overlay/test/`). Verify `AV-01..AV-08` via visible headed Chromium (`headless: false`, Node.js Playwright) against freshly built `packages/overlay/dist-vite` served by `opencorvus serve --hostname 127.0.0.1 --port 18295` across `en-US` Light and `zh-CN` Dark, with manual inspection of every captured PNG screenshot.
5. **Workspace & Git Fence**:
   - Shared main working directory only; never touch any dirty sibling file (`git status --porcelain` scanned at start: 226 entries; post-audit live fence: 119 entries; zero overlap with all 46 planned fix targets).
   - Commit exact paths via `git commit --only`, update `specs/README.md` & `specs/records/2026-12/README.md` surgically without disturbing parallel edits, `git fetch origin && git merge --no-edit origin/main`, and push through full `.husky/pre-push` (never `--no-verify`).

### Materials Read & Full-Repo Verification
- Read all 4 read-only Astra audit reports and verification ledgers under conversation scratch `scratch/r13-harness/{as,at,au,av}/{AS,AT,AU,AV}-audit.md`:
  - **Slice AS**: 17 `[CLEAN]` findings (6 P2, 11 P3), 0 `[DIRTY-TOUCHED]`, 0 repo writes, 0 listeners on 18291.
  - **Slice AT**: 15 `[CLEAN]` findings (1 P1, 10 P2, 4 P3), 0 `[DIRTY-TOUCHED]`, 0 repo writes, 0 listeners on 18292.
  - **Slice AU**: 6 `[CLEAN]` findings (3 P2, 3 P3), 0 `[DIRTY-TOUCHED]`, 0 repo writes, 0 listeners on 18293; verified horizontal shared-mechanism invariants across live/cold owner loss, fencing leases, cancellation, session inbox concurrency, and multi-project isolation.
  - **Slice AV**: 8 `[CLEAN]` findings (6 P2, 2 P3), 0 `[DIRTY-TOUCHED]`, 0 repo writes, 0 listeners on 18294, 149 visible headed Chromium PNG screenshots across `en-US` Light (`1024×768`, `1440×900`) and `zh-CN` Dark (`1024×768`, `1280×720`), 0 uncaught page errors.
- Cross-checked all 46 findings directly against live repository source, callers, OCV2 migration infrastructure (`v30`/`v31`), and live `git status --porcelain` fence (`f2fad9f82`). All 46 findings are 100% confirmed `[CLEAN]` with zero overlap against dirty sibling files (`packages/overlay/src/i18n/*.json`, `packages/sdk/js/src/gen/*`, `packages/opencorvus/src/storage/derived-index.ts`, etc.).

### Horizontal Shared-Mechanism Audit Summary
- **AU-01 (Mailbox acknowledgement projection)**: `EngineProtocol.emitInTransaction` clamps `emitted_at` to `>= max(existing emitted_at)` within each task aggregate while strictly incrementing `seq`. `engine/mailbox.ts` folded acknowledgements ordered by `(emitted_at DESC, id DESC)` instead of `seq DESC`, allowing an earlier archive with a lexicographically higher ID to permanently shadow later restores under tied timestamps (including across cold restarts and repeated retries). Fixed at the shared reducer (`mailboxState()`) by ordering acknowledgements by `seq DESC` (same-aggregate total order) with `(emitted_at DESC, id DESC)` only as cross-aggregate secondary order.
- **AT-01 (Catalog media-type ordering across current + historical + cold restart)**: Writer (`engine/artifact-catalog-metadata.ts`) sorted `catalog_resource_media_types` with `.localeCompare()`, whereas reader (`artifact-catalog/engine-candidates.ts`) verified with UTF-16 code-unit `compareCodeUnits`. One punctuation-bearing pair broke the entire Task resource catalog across current rows, historical versions, and restarts. Fixed via one shared canonical code-unit sorter + data-preserving OCV2 v32 migration.
- **AT-03 / AT-04 (Artifact read contract across all 3 locator types)**: Unified HTTP byte-window slicing (`readTaskArtifactBytes`) across `engine_artifact`, `task_artifact_snapshot`, and `task_artifact_resource`; unified absent-snapshot handling to `ArtifactReadNotFoundError` (404) while preserving integrity errors for damaged committed snapshots.

---

## 4-Phase Single-Source-of-Truth Remediation Matrix (46/46 `[CLEAN]`)

### Phase 1 — `packages/channel-config` (`AT-14`, `AT-15`)
| ID | Sev | Target File(s) | Root-Cause Single-Source Fix |
|---|---|---|---|
| AT-14 | P3 | `packages/channel-config/src/channel-contracts.ts`, `catalog.ts` | Deep-freeze every spec created by `define()` (including `fields`, each field descriptor, `placeholder`, `implementation`) and freeze `ChannelCatalog` so returned descriptors cannot mutate process-wide channel resolution. |
| AT-15 | P3 | `packages/channel-config/src/resolve.ts` | Canonicalize IPv4/IPv6 numeric host literals (including bracketed & expanded IPv6 such as `0:0:0:0:0:0:0:1` -> `::1` and `0:0:0:0:0:0:0:0` -> `::`) in `normalizeWebhookBindHost` so equivalent listener addresses always match and collide accurately. |

### Phase 2 — `packages/opencorvus` Artifact Plane, Integrity, Workload, Coordination, Memory & Persistent Shell (`AT-01..AT-13`, `AU-01..AU-06`, OCV2 v32)
| ID | Sev | Target File(s) | Root-Cause Single-Source Fix |
|---|---|---|---|
| AT-01 | P1 | `engine/artifact-catalog-metadata.ts`, `artifact-catalog/snapshot-candidates.ts`, `storage/migrations/engine-artifact-media-type-order-v32.ts`, `storage/migrations/index.ts` | Replace `.localeCompare()` in `deriveEnvelopeCatalogIndex` with canonical UTF-16 code-unit sorting shared with `sortedMediaTypes`; add data-preserving OCV2 v32 migration that verifies pre-migration `catalog_metadata_sha256` on existing `engine_artifact` & `engine_artifact_version` rows, canonicalizes `catalog_resource_media_types`, and updates `catalog_metadata_sha256` atomically. |
| AT-02 | P2 | `engine/cross-task-artifact-import.ts` | Replace `.localeCompare()` in `stableJSON`, `normalizedImportSet`, and `resolveCrossTaskArtifactSources` with deterministic UTF-16 code-unit order and exact `(source_task_id, artifactReadLocatorKey(locator))` identity so variation-selector filenames (`☀.txt` vs `☀️.txt`) are order-invariant. |
| AT-03 | P2 | `artifact-catalog/read.ts`, `artifact-catalog/engine-read.ts`, `artifact-catalog/text-window.ts` | Serve verified raw byte windows directly in `readTaskArtifactBytes` for `engine_artifact` and `task_artifact_snapshot` (matching `task_artifact_resource`); throw `ArtifactReadRangeError` for mid-UTF-8 offsets in `boundedEngineArtifactTextReadResult` and make `UTF8ChunkBudgetError` extend `ArtifactReadRangeError`. |
| AT-04 | P2 | `task-artifact/authority.ts`, `task-artifact/verification.ts`, `artifact-catalog/read.ts` | Distinguish missing snapshot directory (`ENOENT` on snapshot root) via a typed missing-snapshot error translated once to `ArtifactReadNotFoundError` (HTTP 404), keeping integrity errors for missing files inside committed snapshots and propagating other I/O errors. |
| AT-05 | P2 | `artifact-catalog/snapshot-candidates.ts`, `engine/artifact-catalog-metadata.ts` | Use `sliceUtf16` from `@/util/utf8` in `boundedCatalogText` and `boundedCatalogSearchText` so 512-unit previews and search strings never split surrogate pairs. |
| AT-06 | P2 | `interactive-artifact/schema-base.ts` | Tighten `JsonObject` to enforce recursive finite JSON values (`FiniteJsonValue`) so `NaN`/`Infinity` fail publication validation before transaction instead of storing `null` in SQLite. |
| AT-07 | P2 | `interactive-artifact/schema-base.ts` | Refine `InteractiveArtifactBase.title` with `isWellFormedUnicode` from `@opencorvus-ai/util/text-decoding` so unpaired surrogates fail at publication boundary. |
| AT-08 | P2 | `storage/attachment-store.ts`, `interactive-artifact/persist.ts` | Return canonical normalized MIME (`canonicalMime`) on `AttachmentStore` published references (preserving display filename) and use `sameMimeIdentity(canonical.mime, reference.mime)` in `validateInteractiveArtifact`. |
| AT-09 | P3 | `work-artifact/filename.ts`, `work-artifact/office-source.ts` | Require `isWellFormedUnicode(value)` in `workArtifactFilename` (and `officeDisplaySource` / source filename validation) to align with `transport-protocol` download filename validation. |
| AT-10 | P2 | `work-artifact/office-delivery.ts`, `interactive-artifact/schema-base.ts` | Use `baseMediaType` from `@opencorvus-ai/util/mime` for Office category detection and PDF preview eligibility while preserving full MIME parameters on references. |
| AT-11 | P2 | `integrity/review-validation.ts` | In `integrityCheckGraphIssues`, derive finding IDs cited by `requiredRepairs[*].sourceFindingIDs` and emit a completeness finding for every `severity === "blocking"` finding lacking any repair. |
| AT-12 | P2 | `integrity/review-validation.ts` | In `integrityCheckGraphIssues`, when `report.verdict === "pass"`, report every `uninspectedRisks` item with `action === "block"` (with risk description & linked checks). |
| AT-13 | P3 | `engine/goal-workload-types.ts` | Require non-whitespace text (`.refine((v) => v.trim().length > 0)`) on `WorkloadBriefSchema` rationale, inventory, and reference strings without silently mutating identifiers. |
| AU-01 | P2 | `engine/mailbox.ts` | Order `mailboxState()` acknowledgement query by `desc(ProtocolEventTable.seq), desc(ProtocolEventTable.emitted_at), desc(ProtocolEventTable.id)` so task-aggregate `seq` governs archive/restore precedence on tied timestamps. |
| AU-02 | P2 | `shell/persistent-worker.ts` | In `buildPersistentPowerShellWorkerScript()`, preserve non-zero `$global:LASTEXITCODE`, check `$__oc_threw`, `-not $__oc_ok`, and `$global:Error.Count -gt $__oc_err0` before allowing native `0` to report success. |
| AU-03 | P2 | `shell/persistent-shell.ts`, `shell/persistent-frame.ts`, `shell/persistent-worker.ts` | On initial frame of a newly spawned PowerShell worker, always establish the planned `entry.cwd` via `Set-Location -LiteralPath` (failing the frame if location setup fails) so Windows PowerShell never drifts to `System32\WindowsPowerShell\v1.0` on bracketed paths like `AU [draft]`. |
| AU-04 | P3 | `engine/dispatch-collection-contract.ts` | Normalize owned paths once and use `minimatch` for glob-vs-literal matching (preserving literal directory ancestry and conservative potential overlap for two glob patterns sharing a non-disjoint static root). |
| AU-05 | P3 | `memory/index.ts` | Recognize Unicode line/paragraph separators (`\u2028`, `\u2029`) alongside `\r`/`\n` when reassembling chunks in `readFileInProject`, matching `splitChunks` multiline heading boundaries. |
| AU-06 | P3 | `memory/index.ts` | Use already-imported `sliceUtf16(text, 0, max - 1)` in `compactText` before trimming and appending `…`. |

### Phase 3 — `packages/opencorvus` Browser, Browser-Use, Browser-Preview & Computer-Use (`AS-01..AS-17`)
| ID | Sev | Target File(s) | Root-Cause Single-Source Fix |
|---|---|---|---|
| AS-01 | P3 | `browser-preview/persist.read.ts` | In `latestBrowserPreviewEvidenceIDs`, resolve the evidence's recorded target locator against `engine_artifact` / `engine_artifact_version` (verifying `expected_sha256` integrity) and match capture identity on `(targetID, canonical URL, viewportID, width, height)` instead of rejecting on display-label or unrelated-viewport edits. |
| AS-02 | P3 | `browser-preview/evidence-runner.manifest.ts`, `evidence-runner.schema.ts`, `verification-core.ts`, `persist.paths.ts` | Make inline `diagnostics` in `manifest.json` the single durable representation; remove separate `diagnostics.json` writes and `diagnosticsPath` fields/rebasing. |
| AS-03 | P2 | `browser-preview/persist.paths.ts`, `evidence-runner.identity.ts`, `evidence-runner.regions.ts` | Use platform-aware canonical path containment/equality (`Filesystem.contains` / `canonicalDirectory`) across preview path classification and region/preparation root checks so Windows path-casing differences (`ws` vs `WS`) match consistently while preserving POSIX case sensitivity. |
| AS-04 | P2 | `browser-preview/extract.ts` | Trim unmatched outer delimiters in `trimUrlToken` using bracket/parenthesis balance tracking instead of unconditionally stripping balanced closing `)` from routes like `/docs/Intro_(New)`. |
| AS-05 | P2 | `browser-preview/dev-server-command.ts` | Limit lowercasing normalization to executable names; preserve flag case so `-H` (host) is distinct from `-h` (help) and parse option arity once. |
| AS-06 | P3 | `browser-preview/dev-server-command.ts` | Wrap bare IPv6 host literals (`::` -> `[::]`, `::1` -> `[::1]`) without converting IPv6 wildcards to IPv4, letting `canonicalBrowserPreviewUrl` own wildcard-to-loopback mapping consistently. |
| AS-07 | P3 | `browser-use/service.ts`, `browser-use/worker-entry.session.ts` | Validate the final resolved `{ mode, cdp_endpoint }` with `BrowserConnectionSchema.safeParse` at the shared resolution boundary and translate validation failures into `BrowserUseError("BROWSER_ATTACH_FAILED", ...)` with actionable field guidance. |
| AS-08 | P3 | `computer-use/protocol.ts` | Share `MAX_COMPUTER_ACTIONS_PER_BATCH = 30` and check expanded driver actions in `nativeComputerParams`, throwing `ComputerUseError("COMPUTER_UNSUPPORTED_ACTION", ...)` with incoming count, expanded count, limit, and first overflowing action index. |
| AS-09 | P2 | `browser/webpage/compiled-html.ts` | Write all sidecar asset files before publishing `assets/manifest.json` and `page.ir.json` (and clean up partial asset writes on failure via `ToolFiles`), so completion markers never exist after a partial write failure. |
| AS-10 | P2 | `browser/webpage/compiled-html.ts` | Compare source attribute spelling against parser's exact qualified name (`attribute.prefix ? `${attribute.prefix}:${attribute.name}` : attribute.name`) instead of unconditionally splitting on the last colon. |
| AS-11 | P2 | `browser/webpage/compiled-html.ts`, `browser/webpage/compiled-layout.ts` | Use namespace-aware lowercase HTML semantic attribute lookup for `class`, `id`, `href`, `src`, `alt`, and `<path d>` while preserving original source spelling in serialized `attrs`. |
| AS-12 | P3 | `browser/webpage/compiled-html.ts` | Only traverse `template.content.childNodes` for HTML-namespace `<template>` elements (`namespaceURI === "http://www.w3.org/1999/xhtml"`); traverse `element.childNodes` for foreign SVG `<template>`. |
| AS-13 | P3 | `browser/webpage/compiled-html.ts` | Parse `data:` URIs case-insensitively (supporting omitted media types like `data:,Hello` -> `text/plain`) and detect embedded `data:` URIs case-insensitively. |
| AS-14 | P3 | `browser/webpage/extract-assets.ts`, `browser/webpage/compiled-html.ts` | Normalize media types once via lowercase base type before MIME-to-extension lookup; track transient inline map keys explicitly instead of case-sensitive `source.includes("data:image/")`. |
| AS-15 | P3 | `browser/webpage/extract-assets.ts` | Visit and materialize every inline `data:image/...` CSS `url(...)` layer in `backgroundImage` globally in order instead of only the first match. |
| AS-16 | P3 | `browser/webpage/compiled-html.ts` | Carry `<script type="...">` into `encodeText` and derive asset MIME and file extension from the script descriptor so `application/ld+json` / `application/json` scripts are stored as JSON data rather than JavaScript. |
| AS-17 | P3 | `browser/webpage/compiled-html.ts`, `browser-use/worker-entry.telemetry.ts`, `browser-use/worker-entry.tabs.ts` | Use `sliceUtf16` from `@/util/utf8` for archive previews/excerpts and browser-use console/page-error excerpts. |

### Phase 4 — `packages/overlay` Visible Workbench UI Fixes (`AV-01..AV-08`)
| ID | Sev | Target File(s) | Root-Cause Single-Source Fix |
|---|---|---|---|
| AV-01 | P2 | `packages/overlay/src/components/settings/scheduled-automations/controller.ts` | Use `{ background: true, authority }` for post-run `load()` in `performRun` and hand off focus to `refs.detailBackButton` via `focusAfterRender` only if the focused Run button became disabled/detached while the same detail remains active and focus fell to `BODY`. |
| AV-02 | P2 | `packages/overlay/src/components/WorkspaceSearchPanel.tsx` | Call `focusSearchInput()` before `dismissFileGroup` / `dismissSingleMatch` when the clicked dismiss button owns focus. |
| AV-03 | P3 | `packages/overlay/src/components/LogViewer.tsx` | Add local `refreshButtonRef` on `#btnLogRefresh`; when `#btnLogClear` owns focus in `handleClear()`, move focus to `refreshButtonRef` before clearing. |
| AV-04 | P2 | `packages/overlay/src/components/ProjectDeliveries.tsx` | When the empty-state Clear Filters button owns focus in `clearFilters()`, focus `searchInputRef` before resetting `query` and `kindFilter`. |
| AV-05 | P2 | `packages/overlay/src/components/ProjectDeliveries.tsx` | Pass `focus: true` to `openInteractiveArtifactInRightDock(...)` so opening a delivered document from Deliverables moves keyboard focus into the opened dock artifact. |
| AV-06 | P2 | `packages/overlay/src/components/settings/BrowserComputerPanel.tsx` | Allow scrolling on reset focus restoration (`focus()` without `preventScroll: true`) and reveal the visible `.oc-settings-row` container (`scrollIntoView({ block: "nearest" })`) when focusing the visually hidden switch input. |
| AV-07 | P2 | `packages/overlay/src/components/BrowserDockLive.tsx` | Key live browser tabs by `tabId` via the already-imported `<Key each={state().tabs} by="tabId">` so state refreshes preserve tab button identity and focus; when closing the focused tab removes it, hand off focus to the surviving active tab button (or new-tab button) after state update. |
| AV-08 | P3 | `packages/overlay/src/components/BrowserPreviewPanel.tsx` | On explicit `onDisconnect`, capture focus ownership and restore focus to `refs.addressInput` once disconnect clears the live toolbar (if panel active, connected, enabled, and focus not moved elsewhere). |

---

## Verification Plan
1. **Strictly Positive Contract Tests**:
   - `packages/channel-config/test/round13-18292-channel-config-remediation.test.ts` (AT-14, AT-15)
   - `packages/opencorvus/test/harness-round13-18291-remediation.test.ts` (AS-01..AS-17, AT-01..AT-13 incl. OCV2 v31->v32 migration upgrade preserving user rows, AU-01..AU-06 incl. real Windows PowerShell worker frames & mailbox tied-timestamp seq precedence)
2. **Existing Regression Suites & Repo Gates**:
   - Affected tests across `channel-config`, `channel-runtime`, `storage/schema-migration`, `storage/ocv2-baseline-and-derived-index`, `browser-preview`, `browser-use`, `computer-use`, `artifact-catalog`, `interactive-artifact`, `integrity`, `goal-workload-analyst`, `engine/mailbox`, `memory`, `shell`.
   - `bun run check:sdk-imports`, `bun run check:ai-runtime`, `bun run check:database-migrations`, `bun run check:expert-squad-types`, `bun run check:package-topology`, `bun run check:module-topology`, `bun run check:dead-code`, `bun run check:architecture-index`, `bun run api:routes-check --treeish HEAD`, `bun run docs:check --treeish HEAD`.
   - `packages/overlay`: Vite build (`bun --cwd packages/overlay run build`), `check:renderer-surface`, `check:i18n`, `check:css-tokens`, `typecheck`.
3. **Visible Headed Chromium Visual Verification (Port `18295`)**:
   - Build fresh `packages/overlay/dist-vite`, launch isolated `opencorvus serve --hostname 127.0.0.1 --port 18295 --project-dir <isolated-ws> --no-mdns` (`OPENCORVUS_TEST_PROCESS_ROOT=<verify-dir>`, `OPENCORVUS_HOME=<verify-dir>\home`), run Node.js Playwright (`headless: false`) exercising ALL 8 fixes (`AV-01..AV-08`) across `en-US` Light and `zh-CN` Dark, verify 0 console errors, 0 page errors, 0 lingering listeners on `18291`–`18295`, and inspect EVERY PNG screenshot via `read_file`.

---

## Execution Ledger

### Commits Delivered
| Commit | Package / Scope | Findings Covered | Files |
|---|---|---|---|
| `aa23bb0e7` | `packages/channel-config` | `AT-14`, `AT-15` | 4 (`catalog.ts`, `channel-contracts.ts`, `resolve.ts`, `test/round13-18292-channel-config-remediation.test.ts`) |
| `5aadf37d3` | `packages/opencorvus` | `AS-01..AS-17`, `AT-01..AT-13` (incl. OCV2 **v32** migration `engine-artifact-media-type-order-v32.ts`), `AU-01..AU-06` | 42 (40 modified + 2 new: v32 migration & `test/harness-round13-18291-remediation.test.ts`) |
| `3028d01cb` | `packages/overlay` | `AV-01`, `AV-03..AV-07` (`AV-02` & `AV-08` already landed on `main` in `20398c910` and verified live below) | 5 (`BrowserDockLive.tsx`, `LogViewer.tsx`, `ProjectDeliveries.tsx`, `settings/BrowserComputerPanel.tsx`, `settings/scheduled-automations/controller.ts`) |
| `1f55778cc` | `packages/opencorvus` | `AT-06` OpenAPI 3.1-safe `superRefine` finite JSON validator & `website-boundary` declarations (`browser-use/protocol.d.ts`, `computer-use/protocol.d.ts`) | 3 |
| `47e5842c3` | `packages/opencorvus` | `AT-02` / `AT-03` TypeScript strict fixes (`override readonly name` on `UTF8ChunkBudgetError`, deterministic `stableJSON` & UTF-16 code-unit sort across all cross-task import paths) | 2 |

### Automated Contract Tests & Static Gates
- `bun test packages/channel-config/test/` (5 files incl. `round13-18292-channel-config-remediation.test.ts`): **15 pass / 0 fail** (125 expects).
- `bun test --cwd packages/opencorvus test/harness-round13-18291-remediation.test.ts`: **13 pass / 0 fail** (120 expects, incl. real SQLite OCV2 v31→v32 data-preserving migration + real Windows `powershell.exe` / `pwsh.exe` persistent worker frames + mailbox tied-timestamp `seq DESC` precedence).
- Existing regression suites: `attachment-media-identity.test.ts` (11/11), `mailbox-protocol-envelope-projection.test.ts` (1/1), `browser-preview/{target-persistence,evidence-lifecycle}.test.ts`, `browser-preview-artifact-identity.test.ts`, `computer-use/native-action-mapping.test.ts`, `integrity/review-validation.test.ts`, `goal-workload-coverage-contract.test.ts`, `work-artifact/filename.test.ts`, `memory/stable-key-contract.test.ts`, `interactive-artifact-validation.test.ts`, `storage/bus-retention-migration.test.ts` — **all PASS**.
- Repository gates: `check:sdk-imports`, `check:ai-runtime`, `check:database-migrations` (OCV2 v32, 32 steps replayed, 117 Drizzle mappings, 278 indexes, 132 FKs), `check:expert-squad-types`, `check:package-topology` (10 packages, 0 cycles), `check:module-topology` (2,089 modules, 12,155 static edges, 0 cycles), `check:dead-code` (Knip across 9 workspaces), `packages/channel-config typecheck`, `packages/overlay typecheck`, `packages/overlay build` (`dist-vite` + `check:renderer-surface`), `packages/overlay check:i18n`, `packages/overlay check:css-tokens` — **all exit 0**.

### Visible Headed Chromium Visual Verification (Port `18295`, `headless: false`, Node.js Playwright)
- Served freshly built `packages/overlay/dist-vite` via `opencorvus serve --hostname 127.0.0.1 --port 18295 --project-dir <isolated-ws> --no-mdns` across **`en-US` Light** (`1024×768`, `1440×900`) and **`zh-CN` Dark** (`1280×720`).
- **0 console errors**, **0 uncaught page errors**, **0 lingering listeners** on ports `18291`–`18295`.
- Every single one of the **11 captured PNG screenshots** was manually inspected via `read_file`:

| Check | Locale / Theme / Viewport | Verified Focus Target & Visual Outcome | Inspected Screenshot |
|---|---|---|---|
| `AV-01` | `en-US` Light `1440×900` | Settled post-run (`Failed · Manual run · 1.2 s`) preserved focus ring directly on `BUTTON [data-ui="automation-run-now"]` (`isConnected: true`, `disabled: false`) | `en-US-1440-av01-run-now.png` |
| `AV-02` | `en-US` Light `1024×768` | Dismissing line match (`3 matches in 3 files`) and dismissing `alpha.txt` group (`2 matches in 2 files`) both returned focus cleanly to `INPUT [data-ui="workspace-search-input"]` | `en-US-1024-av02-dismiss-match.png`, `en-US-1024-av02-dismiss-file.png` |
| `AV-03` | `en-US` Light `1440×900` | Clearing loaded logs disabled `Clear`/`Copy`/`Copy path` and visibly handed focus to `BUTTON #btnLogRefresh` (`Refresh`) | `en-US-1440-av03-log-clear.png` |
| `AV-04` | `zh-CN` Dark `1280×720` | Pressing Enter on `清除全部筛选` restored `交付物 (1)` and visibly returned focus to `INPUT [data-ui="deliveries-search-input"]` | `zh-CN-1280-av04-clear-filters.png` |
| `AV-05` | `zh-CN` Dark `1280×720` | Opening `AV sample` from Deliverables moved keyboard focus into the right-dock document toolbar (`BUTTON [aria-label="复制文本"]`) | `zh-CN-1280-av05-open-delivery.png` |
| `AV-06` | `en-US` Light `1024×768` | Pressing Reset from bottom of Browser & Desktop scrolled `#settings-browser-enabled` row (`y: 212..238`) cleanly inside the `768px` viewport | `en-US-1024-av06-reset-visible.png` |
| `AV-07` | `zh-CN` Dark `1280×720` | Live isolated browser tab select preserved DOM node identity (`sameNodePreserved: true`, focus ring on `R13 Live Preview`); closing `about:blank` handed focus to surviving active tab `R13 Live Preview` | `zh-CN-1280-av07-live-connected.png`, `zh-CN-1280-av07-tab-select.png`, `zh-CN-1280-av07-tab-close.png` |
| `AV-08` | `zh-CN` Dark `1280×720` | Disconnecting live browser toolbar cleared live view and visibly restored focus to `INPUT [data-ui="browser-preview-address-input"]` (`地址栏`) | `zh-CN-1280-av08-disconnect.png` |
