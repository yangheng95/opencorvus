# Round 27 — Systemic Coherence Audit & Consolidation Plan (Waves 143–147)

- **Date:** 2026-12-27
- **Audit Baseline:** `e575535c6258973080e5d647a72b0bb9eb958ed3` (branch advanced via peer commit `7ea53ae63`; live check confirmed **0 dirty-fence intersections** and **0 cross-slice intersections** across all four Round 27 manifests: `CW=29`, `CZ=64`, `CX=40`, `CY=15`!)
- **Scope:** Four independent read-only Astra (`gpt-6.3-astra`, `xhigh`) deep audits (`CW`, `CX`, `CY`, `CZ`), Master Coordinator 6-site verbatim spot-verification, and five implementation/verification waves (`Waves 143–147`).

---

## Recall

### User Request & Authorization
- Original request: "继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化"
- Authorized to autonomously audit, adjudicate, implement, independently verify (backend, shared packages, Website, all 3 Rust crates, dual production builds, visible headed Chromium manual visual inspection), commit atomically, and push `main` to `origin/main`.

### Hard Constraints (`AGENTS.md`)
1. **Single Source of Truth & Architecture Integrity**: No fallback paths, compatibility shims, dual read/write, shadow state, or host-side workflow gates. All Large Language Model (LLM) calls remain streaming.
2. **Graph & Type Discipline**: Backend runtime cycles `0 / 0`, Overlay cycles `0 / 0 / 0`, package cycles `0`, active non-generated explicit `any` `0`, active non-generated TypeScript (TS) suppressions `0`, Knip dead-file/dep errors `0`, Rust `#[allow]` `0` and Clippy warnings `0` across all 3 crates (`src-tauri`, `process-supervisor`, `project-index`).
3. **Test & UI Verification Rules**:
   - Positive contract tests only for non-UI fixes (Rule III — no negative-only assertions or invalid mutable-source checksum tests).
   - Never add, modify, or run User Interface (UI) automated tests (DOM, component render, copy/markup/CSS/layout assertions, Playwright test suites); remove touched UI tests statically and verify UI strictly via visible headed Chromium (`headless: false`) interaction + manual screenshot inspection (Rule IV).
4. **Workspace Safety & Protected Files**:
   - Never touch any of the 60 live peer dirty files (including `FileEditorPane.document-preview.ts`, `packages/overlay/src/i18n/*.json`, `packages/channel-runtime/src/adapters/matrix.ts`, `packages/transport-protocol/src/attachment-resource.ts`), `bun.lock`, `Cargo.toml`, `Cargo.lock`, `patches/*`, or delivered `packages/opencorvus/src/storage/migrations/*`.
   - Never use `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`.
   - Commit atomically per wave using exact pathspecs; push cleanly through `.husky/pre-push` after fetching/merging `origin/main` if needed.

### Read Materials & Whole-Repo Audit Evidence
- Completed 4 read-only Astra audits pinned at `e575535c6` (0 files modified, 0 tests executed, 0 subagents):
  - **Slice `CW` (Backend Coherence, Recent Peer Commits & Top-8 Zero-Cycle Non-DDL Splits)**: Confirmed **10 P1 + 5 P2** defects (`CW-01` queued sync prompt never settling on durable error, `CW-02` cancelled queue identity re-executing or resuming unrelated parked work, `CW-03` Task deletion committing against stale descendant snapshot & 1-level replay, `CW-04` permanent model-resolution failure zeroing accumulated Task-root assistant evidence, `CW-05` preempted tool wave triggering uncheckpointed patch attribution, `CW-06` external Skill cache invalidation ignoring supporting files, `CW-07` failed listener stop leaving live listener transports disposed, `CW-08` shell scorer `stdout_number` corrupting scientific notation `1e-6 → 1`, `CW-09` package tool RPC `__rpc_type` discriminator collision, `CW-10` unbounded worker stderr/outputBuffer + inactivity reset on noise, `CW-11..CW-15` dual Session error event, non-retriable exited PTY entry, LSP 500-per-file total cap, TS discovery dropping ambient `.d.ts` roots, Spreadsheet `AVERAGE` empty numeric selection) and virtually verified **8 primary + 2 backup splits** (`91/91` public exports, `202/202` directional checks, max `556/575` LOC, `0/0` runtime cycles, `0` new type-inclusive SCCs, `0` child-to-parent imports, `21/21` control-lease owners, `0` route-rule violations, `0/97` website-boundary delta).
  - **Slice `CX` (Overlay Unlocked Carryovers, Recent Peer Commits & Next-8 Strict `0/0/0` Splits)**: Confirmed **3/3 carryovers** (`CX-U1` `CT-21` resource delivery keyboard focus, `CX-U2` `CT-22` Timeline Fit all remount, `CX-U3` **P1** `services/task.ts` ID-only archive/delete selection retirement) + **4 P1 + 8 P2** defects (`CX-01` Mission/conversation delete selection ownership, `CX-02` Mission model resolution overtaking newer navigation, `CX-03` cross-mode home suggestion self-invalidating navigation, `CX-04` live-browser keyboard input reaching replacement document, `CX-05..CX-12` alternate Stop focus, pre-suspension dock snapshot flush, nonactive Project Memory read ordering, expanded artifact Escape before inner editor, Market preview install reconciliation & return focus, RSI gateway unsent guidance & scoped focus, RSI bubble card action occurrence, scheduled run `1 min 60 sec` rounding). Because `FileEditorPane.document-preview.ts` became live-dirty during audit, cleanly holds `CX-S2`/`CX-S4` and uses the verified **reserve 8-split batch** (`CX-S1`, `CX-S3`, `CX-S5`, `CX-S6`, `CX-S7`, `CX-S8`, `CX-B9`, `CX-B10`: max `501` physical LOC, `0/0/0` cycles, `0` child-to-parent edges, `0` new compiler diagnostics, `0` CSS token violations).
  - **Slice `CY` (10-Package Test Tree Zero-Diagnostic Sweep, Rule III/IV & Knip Wave 8)**: Compiled all 1,952 committed test-tree files across 10 packages — found **87 semantic diagnostics** (15 known + 26 in Round 14 harness + 45 in `conversation-export*.test.ts` + 1 in `rsi-presentation.test.ts`) restored to **0** via compiler-verified fixes (adjudicated: accept shared internal `ConversationExportInput` in `services/conversation-export.ts` to match runtime snapshot validation boundary without touching SDK, and preserve archived `specs/artifacts/` snapshots as historical evidence while active source has `0` explicit `any` & `0` suppressions across 5,622 files!), **9 Rule III** positive contract enhancements, **4 Rule IV** static UI trims (`0` whole-file deletions), and **6 verified direct Knip Wave 8 de-exports** (`0` new Knip findings, `0` new strict diagnostics, `0/97` website-boundary stale).
  - **Slice `CZ` (Shared Packages, 3-Crate Native Rust Deep Audit & 2 Clean Splits, Website & Architecture/CI Docs)**: Confirmed **2 P1 candidates** (`CZ-01` inherited `DurablePublicationStore` subject callback allowing concurrent duplicate-sequence writes, `CZ-R01` transferred Windows Job waiting indefinitely for surviving pre-transfer member) + **8 shared P2s** (`CZ-02..04`, `CZ-06..10`; adjudicated: defer `CZ-05` `localeCompare` filesystem digest collation pending persisted-digest migration analysis) + **4 Rust P2s** (`CZ-R02..R05`) + **2 clean Rust module splits** (`CZ-RS1` `platform/mod.rs` → `unix.rs` + `windows.rs`, `CZ-RS2` `lifecycle.rs` → `diagnostics.rs` + `snapshot.rs` + `install.rs`) + **5 Website fixes** (`CZ-W01..W05`) + **6 Docs/CI fixes** (`CZ-D01..D06`).
- Master Coordinator directly spot-verified 6 verbatim code sites (`execution.ts:450-453`, `metrics/executor.ts:431`, `durable-publication.ts:320-328`, `supervise.rs:226-232`, `services/task.ts:385-393`, `package-tool-capsule.ts:165-186`) and confirmed **0 dirty-fence intersections** and **0 cross-slice intersections** across all four Round 27 manifests (`CW=29`, `CZ=64`, `CX=40`, `CY=15`) after co-owning `top-layer.ts`/`html-preview-theme.ts`/`artifact-candlestick.ts`/`harness-slices-as-at-ui-contracts.test.ts` in Wave 145 (`CX`).

---

## Execution Plan (Waves 143–147)

### Pair 1 (Parallel, 100% File-Disjoint): Wave 143 ∥ Wave 144

#### Wave 143 — Backend 10 P1 + 5 P2 Coherence Fixes & Top-8 Zero-Cycle Non-DDL Splits (`CW`, 29 files)
1. **10 P1 Backend Fixes (`CW-01..CW-10`)**:
   - `CW-01` & `CW-02` (`server/routes/session/execution.ts` → `execution-replay.ts`, `session/inbox.ts`): Settle queued synchronous prompts on durable `finish: "error"` replies using `session/loop-wait.ts` contract; project existing inbox request/occurrence disposition before direct harness execution so cancelled queue IDs return 409 and deduplicated replays never resume unrelated parked work.
   - `CW-03` (`task-api/retention.ts` → `retention-operations.ts`): Enforce recursive project-scoped tree membership at the Task deletion terminal boundary (matching retained Session deletion) and repair full descendant trees on replay via `includeDeletedRoot: true`.
   - `CW-04` (`session/loop-active-turn.ts`): Derive permanent model-resolution terminal failure from `openAssistant` when present, preserving accumulated cost, tokens, billing, protocol, and identity.
   - `CW-05` (`session/processor-tool-batch.ts`): Record workspace mutation outcomes only for physically admitted calls, excluding `ToolWavePreemptedError` from marking uncheckpointed mutations.
   - `CW-06` (`skill/skill.ts` → `skill-catalog-loader.ts`, `skill/external.ts`): Incorporate competing external Skill supporting-file tree identity into catalog cache invalidation.
   - `CW-07` (`server/server.ts`): Separate listener closing/draining from irreversible disposal so failed `originalStop` restores live listener `streamSockets` & `extensionRelay` cleanly.
   - `CW-08` (`metrics/executor.ts`): Replace partial regex `/-?\d+(?:\.\d+)?/` in `stdout_number` mode with full trimmed finite-number decoding (supporting scientific notation `1e-6`, `2.5E+3`, `.75` accurately).
   - `CW-09` & `CW-10` (`expert-squad/package-tool-capsule.ts`): Eliminate `__rpc_type` namespace collision via explicit tagged record envelopes across host and worker; bound stderr and incomplete protocol frame accumulation and stop diagnostic noise from renewing inactivity timeout.
2. **5 P2 Backend Fixes (`CW-11..CW-15`)**:
   - Single post-persistence Session error publication on unavailable model (`agent/worker-turn-adapter.ts`, `session/loop-active-turn.ts`, `CW-11`), retriable exited PTY cleanup on connection-close failure (`pty/host.ts`, `CW-12`), complete pre-truncation workspace diagnostic totals (`lsp/manager.ts`, `lsp/typescript-service.ts`, `CW-13`), preserving configured ambient `.d.ts` declaration roots in TS discovery (`lsp/typescript-service.ts`, `CW-14`), and rejecting empty numeric selections in Spreadsheet `AVERAGE` plans (`work-artifact/office/spreadsheet-plan.ts`, `CW-15`).
3. **8 Primary Zero-Cycle Non-DDL Splits (`CW-S1..CW-S8`)**:
   - `server/routes/session/execution.ts` → `execution-replay.ts`
   - `skill/skill.ts` → `skill-catalog-loader.ts`
   - `task-api/retention.ts` → `retention-operations.ts`
   - `session/processor.ts` → `processor-provider-step.ts`
   - `server/routes/mission.ts` → `mission-drafts.ts`
   - `build/agent.ts` → `agent-preparation.ts`
   - `server/routes/global.ts` → `global-conversations.ts`
   - `engine/task-root-fact-store.ts` → `task-root-ingress-facts.ts` (preserving `acquireControlLeaseInTransaction` in parent!)
4. **Verification**: New `packages/opencorvus/test/round27-cw-coherence.test.ts` + `opencorvus typecheck` + `module-topology` (`0/0` cycles) + `control-lease-owners` (`21/21`) + `api:routes-check` rules + focused suites.

#### Wave 144 — Shared Packages, 3-Crate Native Rust Fixes & 2 Splits, Website & Docs/CI (`CZ`, 64 files)
1. **Shared Packages (`CZ-01..CZ-04`, `CZ-06..CZ-10`; `CZ-05` deferred for digest migration review)**:
   - `CZ-01` (**P1**, `packages/util/src/durable-publication.ts`): Serialize conflicting sibling occurrence mutations within an inherited live subject owner while preserving true nested reentrancy and cross-process lease ownership.
   - `CZ-02` (`packages/util/src/process/{output,run}.ts`): Track falsy input rejections explicitly and guard synchronous `iterator.return()` throws so `handle.dispose()` always executes.
   - `CZ-03` (`packages/util/src/runtime-paths.ts`, `packages/channel-runtime/src/shared-session.ts`): Preserve Windows extended UNC `\\?\UNC\server\share` prefix identity during normalization.
   - `CZ-04` (`packages/util/src/windows-supervisor-receipts.ts`): Enforce unsigned 32-bit PID bounds and canonical process-instance identity across all receipt stages.
   - `CZ-06` (`packages/channel-runtime/src/bootstrap.ts`): Inject host-neutral HTTP listener builder into shared channel composition root.
   - `CZ-07` (`packages/channel-runtime/src/adapters/signal.ts`): Enforce exact canonical integer quote timestamp identity across ingress and replies.
   - `CZ-08` (`packages/plugin/src/artifact/{read-contract,exact-read}.ts`): Unify zero-offset materialization validation and delivery exclusivity between direct reads, reference reads, and exact reads.
   - `CZ-09` (`packages/transport-protocol/src/stream-socket.ts`): Validate HTTP `Response` ByteString-compatible `statusText`.
   - `CZ-10` (`packages/util/src/changelog.ts`): Reject empty HTML containers (e.g. `<div></div>`) via shared visible text projection.
2. **Native Rust Behavioral Fixes & 2 Clean Splits (`CZ-R01..R05`, `CZ-RS1..RS2`, STRICT `0` Clippy & `0` `#[allow(`)**:
   - `CZ-R01` (**P1**, `process-supervisor/src/windows/supervise.rs`): Bound post-transfer provisional Job settlement for surviving pre-transfer descendants after committed successor exits.
   - `CZ-R02` (`src-tauri/src/preview/{guest_runtime,selection}.rs`, `transport-protocol/src/native/preview.ts`): Enforce 2,000 code-point comment limit before clearing input and keep valid fractional subpixel geometry + recoverable rejection handling.
   - `CZ-R03` (`src-tauri/src/preview/{scope,mod}.rs`): Restrict scope creation to mount admission so delayed closes never recreate retired registry entries.
   - `CZ-R04` (`src-tauri/src/os.rs`): Replace lossy `to_string_lossy()` directory selection with explicit fallible UTF-8 conversion and typed diagnostic.
   - `CZ-R05` (`src-tauri/src/supervisor/health.rs`): Omit empty optional startup diagnostic fields so valid failure responses never fail transport schema minLength validation.
   - `CZ-RS1` (`src-tauri/src/platform/mod.rs` → `unix.rs`, `windows.rs`) & `CZ-RS2` (`src-tauri/src/lifecycle.rs` → `diagnostics.rs`, `snapshot.rs`, `install.rs`).
3. **Website (`CZ-W01..W05`) & Docs/CI (`CZ-D01..D06`)**:
   - Extend Caddy mutable cache policy to `.md`, `/examples/parcel-notes.zip`, `/demos/` (`deploy/racknerd/Caddyfile` + `caddy-cache.test.mjs`, `CZ-W01`).
   - Add localized HTTP 503 marketplace unavailable state (`pages/{,zh-cn/}market/{index,[namespace]/[id]}.astro`, `CZ-W02`), retryable initial bundle preparation (`market-client.ts`, `market-copy.ts`, `expert-squad-publication.ts`, `CZ-W03`), `dispatch_agents` troubleshooting alignment (`troubleshooting.mdx` EN+ZH, `CZ-W04`), and filtered domain count + a11y status region in Architecture Explorer (`architecture-explorer/render.ts`, `EnterpriseArchitectureExplorer.astro`, `CZ-W05`).
   - Add missing website deploy triggers (`deploy-opencorvus-com.yml`), ensure frozen dependency installation before release checks (`build.yml`), add channel-config suites & Rust Clippy checks (`test.yml`, `github-actions-workflow-contract.test.ts`), and align `specs/current/architecture/{03-control,public-website,task-control-plane}.md` (`CZ-D01..D06`).

---

### Pair 2 (Parallel, 100% File-Disjoint): Wave 145 ∥ Wave 146

#### Wave 145 — Overlay Unlocked Carryovers, 4 P1 + 8 P2 Fixes, Reserve 8 Strict `0/0/0` Splits & Owned Rule IV/Knip (`CX`, 40 files)
1. **3 Unlocked Carryovers (`CX-U1..CX-U3`)**:
   - `CX-U1` (`ProjectDeliveries.tsx`, `services/right-dock-artifact.ts`): Forward `focus: true` on resource delivery tab creation and reuse.
   - `CX-U2` (`TimelineArtifact.tsx`, `store/conversation-ui.ts`): Persist `fitScope?: "authored" | "all"` in `TimelineReadingPosition` and honor it on remount.
   - `CX-U3` (**P1**, `services/task.ts`, `services/conversation-session.ts`): Extend `captureArchiveSelection` with discriminated Task target + common `occurrenceCurrent()` predicate, retiring active/saved workspace selection only when original ownership still holds across archive, permanent delete, and committed-residue responses.
2. **4 P1 + 8 P2 Fixes (`CX-01..CX-12`)** (ZERO `i18n/*.json` edits!):
   - Mission & conversation deletion occurrence ownership (`CX-01`), Mission model lookup inside workspace preflight (`CX-02`), cross-mode home suggestion accepted-occurrence draft handoff (`CX-03`), live-browser keyboard input bound to displayed `frameDocument()` (`CX-04`), alternate Stop button focus recovery (`CX-05`), pre-suspension dock snapshot flush (`CX-06`), nonactive Project Memory revision ordering (`CX-07`), plain-Escape inner-editor priority (`CX-08`), Market preview install reconciliation & return focus (`CX-09`), RSI gateway discard guard & scoped focus (`CX-10`), RSI bubble card action occurrence (`CX-11`), and scheduled duration rounding before minute division (`CX-12`).
3. **Reserve 8 Strict `0/0/0` Splits** (`CX-S1` `BrowserDockLive.tsx`, `CX-S3` `WorkspaceSearchPanel.tsx`, `CX-S5` `MissionBoard.tsx`, `CX-S6` `InlineToolPart.tsx`, `CX-S7` `scheduled-automations/views.tsx`, `CX-S8` `conversation/controller.ts`, `CX-B9` `ExpertSquadMarketPanel.tsx`, `CX-B10` `ConfigDialogHost.tsx` — holding `CX-S2`/`CX-S4` due to peer-dirty `FileEditorPane.document-preview.ts`!).
4. **Co-Owned Rule IV Trim & 3 Knip De-Exports**: `CY-R4-03` (`harness-slices-as-at-ui-contracts.test.ts` static trim) + `CY-DEAD-04` (`HtmlPreviewControlState` in `html-preview-theme.ts`), `CY-DEAD-05` (`isBackdropPointerOutside` in `top-layer.ts`), `CY-DEAD-06` (`SPARSE_CANDLE_MAX_BAR_SPACING` in `artifact-candlestick.ts`), plus pure non-UI service tests in `packages/overlay/test/round27-cx-services.test.ts`.

#### Wave 146 — 10-Package Test Tree 87→0 Diagnostic Sweep, Rule III/IV & Remaining Knip Wave 8 (`CY`, 15 files)
- Restore `CY-T01..CY-T20` (all remaining 87→0 test diagnostics across `harness-round13-ba-bb-remediation.test.ts`, `harness-slices-bg-bh-astra-remediation.test.ts`, `harness-round14-18321-remediation.test.ts`, `round15-coherence.test.ts`, `rsi-presentation.test.ts`, plus shared internal `ConversationExportInput` in `services/conversation-export.ts` & `conversation-export-bundle.ts`).
- Apply 9 Rule III positive contract upgrades (`CY-R3-01..09`), 3 remaining Rule IV static trims (`CY-R4-01`, `CY-R4-02`, `CY-R4-04`), and 3 backend Knip Wave 8 de-exports (`CY-DEAD-01..03`: `active-project-session.ts`, `contract-graph.ts`, `rsi/contracts/pointer.ts`). NEVER run Overlay UI tests!

---

### Wave 147 — Full `HEAD` Snapshot Hard Gates, Dual Production Builds, Visible Chromium Visual Audit, Ledger & Push
- Verify ALL hard gates on isolated `HEAD` snapshot, sync OpenAPI/SDK/docs/boundary cleanly from `HEAD` snapshot if needed, pass all 3 Rust crates Clippy/tests/`0` `#[allow(`, pass dual production builds (`overlay build:vite` + `web astro build`), run visible headed Chromium (`headless: false`, `1440×900`) manual visual audit covering Wave 145 Overlay surfaces (EN Dark & ZH Light) and Wave 144 Website surfaces (EN & ZH Architecture Explorer filtered count + Market/Troubleshooting), backfill ledger & surgical dual-README updates, merge `origin/main` if needed, and push cleanly through `.husky/pre-push`!

---

## Delivery Ledger

| Wave | Scope | Commit | Independent Verification |
|---|---|---|---|
| Plan | Round 27 Audit & Plan (`CW`/`CX`/`CY`/`CZ`) | `d2fd5ec5f` | 4 read-only Astra audits pinned at `e575535c6` + 6 verbatim spot-checks + live dirty-fence & disjointness proof |
| Wave 144 | Shared/Rust/Web/Docs `CZ` (`CZ-01` P1 publication serialization, `CZ-R01` P1 transferred Windows Job settlement, `CZ-02..04`/`CZ-06..10`, `CZ-R02..05`, 2 Rust splits `platform/{unix,windows}.rs` & `lifecycle/{install,diagnostics,snapshot}.rs`, Website `CZ-W01..W05`, Docs/CI `CZ-D01..D06`, 64 files; `CZ-05` deferred) | `0a2299997` | 5-package `tsc` exit 0; `architecture-index` exit 0 (21 docs/100 links); 3 Rust crates 4 Clippy configs 0 warnings + 0 `#[allow(` + 205/205 Rust tests (`src-tauri` 175, `process-supervisor` 25, `project-index` 5); `util` full suite + 94 shared/workflow tests + 10 web tests + Caddy syntax check all exit 0 |
| Wave 143 | Backend `CW` (10 P1 + 5 P2 + 8 zero-cycle non-DDL splits `<= 553` LOC, 29 files) | `1449bb1c8` | `opencorvus typecheck` exit 0; `module-topology` 2,109 modules `0/0` runtime cycles & `11/11` clean imports; `control-lease-owners` 21/21; 29/29 focused backend tests (`round27-cw-coherence` 17/17, `wave43-splits-and-topology` 8/8, `external-skill-discovery` 4/4); 0 `any`/suppressions |
| Wave 145 | Overlay `CX` (`CX-U1`, `CX-U2`, `CX-04..CX-11`, **9 strict `0/0/0` splits** `<= 505` LOC including newly unlocked coordinated `S2`/`S4`, `CY-R4-03` static trim, `CY-DEAD-04`/`06`, 34 files; `CX-U3`/`CX-01..03`/`CX-12`/`top-layer.ts` deferred due to live peer-dirty files) | `a3e218938` | `overlay typecheck` exit 0; `check:css-tokens` exit 0 (15,181 refs/950 files); AST graph 984 modules strict `0/0/0` cycles & 0 child-to-parent edges; `harness-slices-as-at-ui-contracts.test.ts` static 0 diagnostics (0 UI tests run); 12/12 pure non-UI service tests; 0 `any`/suppressions |
| Wave 146 | 10-package test tree `CY` (87→0 targeted semantic diagnostics across 17 files, 9 Rule III positive controls, 3 Rule IV static trims, 3 backend Knip Wave 8 de-exports, 15 files) | `5369715ef` | Static TS `createProgram` 0/0 diagnostics on all 17 files (`CY_BACKEND_9`, `CY_UTIL_1`, `CY_OVERLAY_7`; 0 Overlay UI tests run); `check:dead-code` (Knip 6.57.0) exit 0; 63/63 pure backend & `util` tests across 7 files; 0 `any`/suppressions |
| Wave 147 | Isolated `HEAD` hard gates, dual production builds, 16-shot visible Chromium manual visual audit, ledger, surgical specs indexes & Slice BI-03 `types.gen.ts` restoration | `504a8212a` + *(this commit)* | Isolated `HEAD` snapshot: `sync-version`, `package-topology`, `architecture-index`, `control-lease-owners`, `module-topology` (2,106 modules, `0/0`), `website-boundary --check` (0 changed), `api:routes-check` (73 files/14 streams), `docs:check` (483 ops/29 groups), `check:css-tokens`, `check:dead-code`, full `typecheck` (9/9 Turbo + v32 migrations) all exit 0; `overlay build:vite` & `web astro build` (398 pages) exit 0; 16 visible headed Chromium (`headless: false`, `1440×900`) EN Dark & ZH Light Overlay + EN/ZH Website screenshots manually inspected via `read_file` (`WorkspaceSearch` match, `BrowserDock`, `MissionBoard`, `SquadMarket`, `ProjectMemory`, Architecture Explorer filtered domain count `CZ-W05`, `dispatch_agents` `CZ-W04`, Market publication copy `CZ-W03`); restored `packages/sdk/js/src/gen/types.gen.ts` to `305785aeb` and re-verified `sdk/js typecheck`, `api:routes-check`, and `docs:check` on `HEAD` |
