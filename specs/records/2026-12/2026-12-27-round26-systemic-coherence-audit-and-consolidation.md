# Round 26 — Systemic Coherence Audit & Consolidation Plan (Waves 138–142)

- **Date:** 2026-12-27
- **Audit Baseline:** `4983fe4d3d47acc0af0c2f943a09dff621ad0193` (branch advanced to `369dcc300` via peer commit `47e5842c3`, which restored `stableJSON` in `cross-task-artifact-import.ts`; live check confirmed **0 dirty-fence intersections** across all four Round 26 manifests!)
- **Scope:** Four independent read-only Astra (`gpt-6.3-astra`, `xhigh`) deep audits (`CS`, `CT`, `CU`, `CV`), Master Coordinator 6-site verbatim spot-verification, and five implementation/verification waves (`Waves 138–142`).

---

## Recall

### User Request & Authorization
- Original request: "继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化"
- Authorized to autonomously audit, adjudicate, implement, independently verify (backend, shared packages, Website, 3 Rust crates, dual production builds, visible headed Chromium manual visual inspection), commit atomically, and push `main` to `origin/main`.

### Hard Constraints (`AGENTS.md`)
1. **Single Source of Truth & Architecture Integrity**: No fallback paths, compatibility shims, dual read/write, shadow state, or host-side workflow gates. All Large Language Model (LLM) calls remain streaming.
2. **Graph & Type Discipline**: Backend runtime cycles `0 / 0`, Overlay cycles `0 / 0 / 0`, package cycles `0`, explicit `any` `0`, non-generated TypeScript (TS) suppressions `0`, Knip dead-file/dep errors `0`, Rust `#[allow]` `0` and Clippy warnings `0` across all 3 crates (`src-tauri`, `process-supervisor`, `project-index`).
3. **Test & UI Verification Rules**:
   - Positive contract tests only for non-UI fixes (no negative-only assertions or invalid mutable-source checksum tests — Rule III).
   - Never add, modify, or run User Interface (UI) automated tests (DOM, component render, copy/markup/CSS/layout assertions, Playwright test suites); remove touched UI tests statically and verify UI strictly via visible headed Chromium (`headless: false`) interaction + manual screenshot inspection (Rule IV).
4. **Workspace Safety & Protected Files**:
   - Never touch live peer dirty files, `bun.lock`, `Cargo.toml`, `Cargo.lock`, `patches/*`, delivered `packages/opencorvus/src/storage/migrations/*`, or dirty `packages/overlay/src/i18n/*.json` / `workspace-search-model.tsx`.
   - Never use `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`.
   - Commit atomically per wave using exact pathspecs; push cleanly through `.husky/pre-push` after fetching/merging `origin/main` if needed.

### Read Materials & Whole-Repo Audit Evidence
- Completed 4 read-only Astra audits pinned at `4983fe4d3` (0 files modified):
  - **Slice `CS` (Backend Subsystems & 8 Zero-Cycle Non-DDL Splits)**: Confirmed P0 `CS-02` (cross-frequency equivalent exclusion streams e.g. `FREQ=MINUTELY` + `EXRULE:FREQ=SECONDLY;INTERVAL=60` cause practical 4.19B-iteration hang), `CS-01` (already partially patched by peer `47e5842c3`, still verify canonical locator/comparator cleanup), 5 P1s (`CS-03` mixed ordinal+ordinary `BYDAY=MO,1FR`, `CS-04` historical recurrence replay canonicalization, `CS-06` PowerShell `$global:Error.Count` 256-entry saturation reporting exit 0, `CS-07` `provider/auth.ts` prototype key `constructor` TypeError, `CS-08` `provider/transform-schema.ts` flattening losing discriminator-to-field correlation), 10 P2s (`CS-05`, `CS-09..CS-17`), and 8 zero-cycle non-DDL backend splits (`CS-S1..CS-S8`, ALL `<= 551` LOC, `0/0` runtime cycles, `0` new type-inclusive cycles, `21/21` control-lease owners, `0/97` website-boundary delta).
  - **Slice `CT` (Overlay Unlocked R25 Carryovers, Peer Audit & 8 Strict `0/0/0` Splits)**: Re-verified unlocked `CT-U1` (`CP-01`/`CP-02` P1 terminal secondary pane & multi-command confirmation) and `CT-U2` (`CP-07` `:L12-L17` file-reference grammar round-trip failure + `FileLineReferenceInput` safe de-export), identified 7 new P1s (`CT-01..CT-07`: terminal disconnect clearing command protection, archive completion overriding newer navigation, non-atomic fork draft transfer, hidden scheduled creation resubmittable, settings search destroying retained scheduled draft, provider scope deleting wrong cached draft, 240ms delayed live-browser click targeting replaced document) + 17 P2s (`CT-08..CT-24`, all using existing i18n keys!), and virtually verified 8 primary + 2 backup splits (`CT-S1..CT-S8`, `114/114` export names, `230/230` directional checks, max `518` LOC, strict `0/0/0` cycles, `0` child-to-parent edges).
  - **Slice `CU` (10-Package Test Tree Zero-Diagnostic Sweep, Rule III/IV & Knip Wave 7)**: Compiled 1,949 committed test-tree files across all 10 packages — found 24 semantic diagnostics across 7 files (`18` opencorvus, `6` overlay; 8 packages already at `0`), `0` explicit `any` & `0` suppressions across 5,285 non-generated files, 1 Rule III negative-only case (`CU-R3-01` `AN-04`), 7 mixed Overlay Rule IV trims (`CU-R4-01..R4-07`), and 25 compiler/Knip-verified de-exports (`7` direct Knip findings + `18` module-local type exports, `0` website-boundary delta, `0` newly exposed Knip findings).
  - **Slice `CV` (`channel-config`, Shared Packages, Native Rust IPv6 & v2 Envelope Parity, Website & v32 Docs/Tooling)**: Found 2 P1s (`CV-01` cross-project `PromotionJournal.exactOpen` AB-BA deadlock introduced by Wave 134 locked `read()`, `CV-R02` pre-publication `graceful_exit` with `port: null` violating backend v2 envelope schema), 13 P2s (`CV-R01` IPv6 `[::1]` graceful shutdown parity in `process_http.rs`/`stop.rs`/`health.rs`, `CV-R03` HTTP 401 `UnauthorizedError` refusal decoding, `CV-R04` monotonic startup/health probe deadline caps, `CV-02` canonical webhook bind host projected to adapters, `CV-04` Slack `startTimeSec` suppressing earlier-ts events on independent channels, `CV-05` attachment filename control-char/upload parity, `CV-06` Work Ledger row canonical ID schemas, `CV-W01..W03` Website v30→v32 architecture explorer, active-publication archive caching/digest verification, market download version revalidation, `CV-D01..D03` v32 migration docs in `02-data.md` & `rsi-genome.md`, `RELEASE.md` publication-scoped localization, `.husky/pre-push` treeish checker bootstrap), and 6 P3s (`CV-03`, `CV-07`, `CV-08`, `CV-W04`, `CV-W05`, `CV-D04`).
- Master Coordinator directly spot-verified 6 verbatim code sites (`cross-task-artifact-import.ts:325,330`, `promotion-journal.ts:105`, `occurrence.rs:334,361`, `persistent-worker.ts:88,103`, `pty.ts:112-116`, `file-reference.ts:89-105`) and ran live dirty-fence & cross-slice overlap checks confirming **0 dirty-fence intersections** and **100% file disjointness** after placing `services/rewind.ts` (`CU-DEAD-01`) inside Wave 140 (`CT`).

---

## Execution Plan (Waves 138–142)

### Pair 1 (Parallel, 100% File-Disjoint): Wave 138 ∥ Wave 139

#### Wave 138 — Backend P0 Recurrence/Artifacts, 5 P1 + 10 P2 Fixes & 8 Zero-Cycle Non-DDL Splits (`CS`)
1. **P0 & P1 Backend Fixes** (ZERO `bun.lock` / `patches/*` edits!):
   - `CS-02` (**P0**), `CS-03` (**P1**), `CS-05` (**P2**) in `scheduler/recurrence.ts`: Canonical subdaily period/residue coverage check for cross-frequency & collectively covering exclusions (resolving `FREQ=MINUTELY` + `EXRULE:FREQ=SECONDLY;INTERVAL=60` hang immediately), union semantics for mixed ordinal+ordinary `BYDAY` (e.g., `BYDAY=MO,1FR`) directly in `recurrence.ts` (without touching `patches/rrule@2.8.1.patch` or `bun.lock`!), and ensure no public `Recurrence` helper exposes the broken subdaily `rrule.after()` path.
   - `CS-04` (**P1**) in `scheduler/automation/commands.ts`: Canonicalize BOTH stored and submitted recurrences inside `matchesDefinitionInput` so historical pre-normalization request IDs replay idempotently.
   - `CS-01` (**P0 cleanup**) in `engine/cross-task-artifact-import.ts`: Consolidate onto canonical `compareCrossTaskImports`, `artifactReadLocatorKey`, and structural equality (removing residual locale-based ordering drift alongside peer `47e5842c3`).
   - `CS-06` (**P1**) in `shell/persistent-worker.ts`: Detect frame-local PowerShell error emission (newest error identity / frame-scoped error capture) instead of `$global:Error.Count` growth (which saturates at 256).
   - `CS-07` (**P1**) in `provider/auth.ts`: Own-property-aware method lookup across `authorize`, `resolveAuthMethod`, and revocation (returning `ProviderAuthProviderNotFound` 400 on `constructor`, never `TypeError`).
   - `CS-08` (**P1**) in `provider/transform-schema.ts`: Preserve branch-specific discriminator-to-property correlation in standard-mode flattened object unions.
2. **P2 Backend Fixes (`CS-09..CS-17`)**:
   - Bounded iterative JSON validation preserving `__proto__` safety (`interactive-artifact/schema-base.ts`, `CS-09`), reference-aware duplicate-key parsing (`config/parse.ts`, `CS-10`), canonical repaired reference assignment (`storage/attachment-store.ts`, `CS-11`), directory-descendant glob overlap (`engine/dispatch-collection-contract.ts`, `CS-12`), authoritative project identity enforcement on squad uninstall (`expert-squad/manager/uninstall.ts`, `CS-13`), unified `resolveBrowserConnection` error code (`browser-use/protocol.ts`, `CS-14`), single-pass flag arity in dev-server command classifier (`browser-preview/dev-server-command.ts`, `CS-15`), linear-time balanced URL trimming (`browser-preview/extract.ts`, `CS-16`), and whitespace-preserving VCS worktree event keys (`project/vcs.ts`, `CS-17`).
3. **8 Zero-Cycle Non-DDL Backend Splits (`CS-S1..CS-S8`)**:
   - `storage/attachment-store.ts` → `storage/attachment-content.ts`
   - `session/prompt/parts.ts` → `session/prompt/parts-files.ts`
   - `orchestrator/dispatch-agent-tool.ts` → `orchestrator/dispatch-agent-support.ts`
   - `protocol/scheduler-message.ts` → `protocol/scheduler-message-frontier.ts`
   - `session/compaction.ts` → `session/compaction-input.ts`
   - `worktree/removal.ts` → `worktree/removal-preflight.ts`
   - `mission/execution-closure.ts` → `mission/execution-wake-admission.ts` (preserving `acquireControlLease` in parent!)
   - `work-artifact/office-runtime-base.ts` → `work-artifact/office-package-inspection.ts`
4. **Verification**: New positive contract suite `packages/opencorvus/test/round26-cs-coherence.test.ts` + `module-topology` (`0/0` cycles) + `control-lease-owners` (`21/21`) + `opencorvus typecheck`.

#### Wave 139 — Shared Packages, Channel-Config, Native Rust IPv6/v2 Parity, Website & v32 Docs/Tooling (`CV`)
1. **P1 & P2 Shared / Channel Fixes (`CV-01..CV-08`)**:
   - `CV-01` (**P1**) in `packages/opencorvus/src/project/promotion-journal.ts`: Filter `exactOpen(projectID)` by intent subject predicate (`list(KIND, intent => intent.subject === subject(projectID))`) to eliminate the cross-project AB-BA deadlock!
   - `CV-02` (**P2**), `CV-03` (**P3**), `CV-08` (**P3**) in `packages/channel-config/src/{resolve,channel-contracts}.ts`: Project single canonical bind host to adapters & conflict check, deep-freeze `webhookDefaults` + nested entries, validate optional Google Chat `token_uri`.
   - `CV-04` (**P2**) in `packages/channel-runtime/src/adapters/slack.ts`: Remove global `startTimeSec` suppression across independent Slack channels, relying on exact channel-scoped event identity + durable deduplication.
   - `CV-05` (**P2**) in `packages/transport-protocol/src/attachment-resource.ts` & `packages/opencorvus/src/server/routes/attachment.ts`: Validate control chars on raw untrimmed filenames and unify upload/recorded/download filename contracts.
   - `CV-06` (**P2**) in `packages/transport-protocol/src/work-ledger.ts`: Share canonical task/session ID schemas across row definitions and pin targets.
   - `CV-07` (**P3**) in `packages/plugin/src/artifact/read-contract.ts` & `packages/opencorvus/src/tool/artifact-catalog.ts`: Align `materialized_file` descriptions with complete immutable resource bytes (including binary).
2. **Native Rust Crates (`CV-R01..CV-R04`, STRICT `0` Clippy warnings & `0` `#[allow(`)**:
   - `CV-R02` (**P1**) in `src-tauri/src/occurrence.rs`: Guard `graceful_exit` terminal classification on listener publication (`port.is_some()`), preventing `{ state: "graceful_exit", port: null }` v2 envelope schema violations.
   - `CV-R01` (**P2**) & `CV-R03` (**P2**) in `src-tauri/src/{process_http.rs,supervisor/{stop,health}.rs}`: Unify IPv4+IPv6 loopback `SocketAddr` for health & shutdown (removing IPv6 shutdown refusal), and classify documented HTTP 401 `UnauthorizedError` as `ShutdownAdmission::Refused`.
   - `CV-R04` (**P2**) in `src-tauri/src/supervisor/health.rs`: Enforce monotonic deadline checks around blocking receipt/health observations and cap each probe to remaining budget.
3. **Website (`CV-W01..CV-W05`)**:
   - Update architecture explorer v30 → v32 (`data.ts`), replace immutable cache-control on active-publication archive route + bind detail download to expected byte length/digest (`website-registry-archives.ts`, `squad-detail/{model.ts,RevisionHero.astro,client.ts}`), revalidate stored publication version at market download time (`expert-squad-publication.ts`, `market-client.ts`), normalize explicit `zh-cn`/`zh-CN` locale tags (`website-api.ts`), and add `tabindex="0"` focus destination on active squad detail panels (`Panels.astro`).
4. **v32 Architecture Docs & Tooling (`CV-D01..CV-D04`)**:
   - Update v31 → v32 migration baseline in `specs/current/architecture/{02-data.md,rsi-genome.md}` (`CV-D01`), document publication-scoped translations in `RELEASE.md` (`CV-D02`), bootstrap pushed-tip checker scripts from `--treeish` in `.husky/pre-push` (`CV-D03`), and add missing website producer trigger paths in `.github/workflows/deploy-opencorvus-com.yml` + `script/github-actions-workflow-contract.test.ts` (`CV-D04`).
5. **Verification**: Focused TS tests across `channel-config`, `channel-runtime`, `transport-protocol`, `plugin`, `web`, `opencorvus`, `script` + all 3 Rust crates (`cargo clippy --all-targets -- -D warnings`, `0` `#[allow(`, full `cargo test`) + `architecture-index`.

---

### Pair 2 (Parallel, 100% File-Disjoint): Wave 140 ∥ Wave 141

#### Wave 140 — Overlay Unlocked P1s, 7 New P1 + 17 P2 Fixes, 8 Strict `0/0/0` Splits & Owned Knip De-Exports (`CT`)
1. **Unlocked Carryovers (`CT-U1..CT-U2`)**:
   - `CT-U1` (`CP-01` & `CP-02`, **P1**): Base `shouldConfirmTerminalClose(activeCommands)` strictly on active pane commands (`services/pty.ts`, `terminal/{pane-state,panel}.ts`), show all affected running commands across split/multi-tab closures using existing multiline `terminal.close_running_message`, and revalidate before destructive close (`app/dock.ts` → `app/dock-close.ts`).
   - `CT-U2` (`CP-07`): Recognize `:L12-L17` in `utils/file-reference.ts`, align `FileEditorPane.draft-actions.ts` no-selection insertion & `ui/editor-core.tsx` exclusive endpoint, and de-export `FileLineReferenceInput` from `services/right-dock-chat-bridge.ts`.
2. **7 New P1s (`CT-01..CT-07`) + 17 P2s (`CT-08..CT-24`)** (ALL using existing i18n keys — ZERO edits to `i18n/*.json`!):
   - Terminal disconnect retaining running-command protection (`CT-01`), single-authority archive selection retirement (`CT-02`), atomic `mutateComposerDrafts` fork draft transfer (`CT-03`), durable scheduled creation settling hidden retained forms (`CT-04`), keeping retained scheduled panel mounted during settings search (`CT-05`), per-form-key provider draft cache retirement (`CT-06`), frame-bound document-occurrence guard on delayed live-browser clicks (`CT-07`), plus `CT-08..CT-24` (rewind admission sequence, post-unmount provider draft retirement, global scheduled execution-mode canonicalization, manual-run focus guard, browser settings remount reconciliation, clean network draft generation adoption, titlebar menu occurrence guards & localized doc failure, comparison close generation guard, last live-browser tab focus to address field, Mission search frame cancellation, genome asset focus guard, log retry focus recovery, uniform delivery keyboard focus, timeline Fit-all persistence, candlestick range-change custom viewport detection, map control readiness gating).
3. **8 Strict `0/0/0` Overlay Splits (`CT-S1..CT-S8`) + 2 Owned Knip De-Exports**:
   - `app/work-ledger-actions.ts` (940 LOC — last >760 LOC Overlay file!) → `app/ledger-projects.ts` + `app/ledger-item-actions.ts`
   - `app/dock.ts` (757) → `app/dock-close.ts`
   - `settings/scheduled-automations/controller.ts` (730) → `form-actions.ts`
   - `settings/BrowserComputerPanel.tsx` (728) → `BrowserComputerPanel.controller.ts`
   - `titlebar/TitlebarMenubar.tsx` (728) → `TitlebarMenubar.controller.ts`
   - `services/composer-draft.ts` (726) → `composer-draft-records.ts`
   - `settings/NetworkPanel.tsx` (722) → `NetworkPanel.controller.ts`
   - `settings/providers/provider-connections.ts` (715) → `provider-connection-actions.ts`
   - Plus `services/rewind.ts` (`CU-DEAD-01` de-export `formatSessionRewindPreviewMessage`) & `services/right-dock-chat-bridge.ts` (`FileLineReferenceInput`).
4. **Verification**: Pure non-UI service tests in `packages/overlay/test/round26-ct-services.test.ts` (+ updated `round12-coherence.test.ts` secondary-pane contract), `overlay typecheck`, `check:css-tokens`, strict `0/0/0` Overlay AST cycle check.

#### Wave 141 — 10-Package Test Tree Zero-Diagnostic Restoration, Rule III/IV Cleanup & Remaining Knip Wave 7 (`CU`)
1. **24 → 0 Test Semantic Diagnostics (`CU-T01..CU-T24`)** across 5 backend test files (+ 1 production type narrowing in `browser-use/worker-entry.telemetry.ts`) and 3 Overlay test files.
2. **Rule III (`CU-R3-01`) + Rule IV (`CU-R4-01..CU-R4-07`) Static Cleanup**: Add positive TS diagnostic control to `AN-04` (`harness-round11-am-an-astra-remediation.test.ts`), and statically trim presentation/copy/pixel/DOM assertions from 7 mixed Overlay test files (strictly preserving pure data/protocol contracts; NEVER running UI tests!).
3. **Remaining 8 Knip Wave 7 Files** (`utils/markdown-math.ts`, `utils/scroll-overflow.ts`, `utils/mailbox-presentation.ts`, `utils/tool.details.ts`, `components/settings/layout.tsx`, `utils/keyboard.ts`, `utils/terminal-links.ts`, `services/trace.ts` — 24 de-exports strictly disjoint from Wave 140!).
4. **Verification**: Programmatic 10-package test-tree `tsc --noEmit` (`0` diagnostics across all 10 packages, `0` explicit `any`, `0` suppressions), `check:dead-code`, and targeted non-UI backend test runs.

---

### Wave 142 — Full `HEAD` Snapshot Hard Gates, OpenAPI/Boundary Sync (if needed), Dual Builds, Visible Chromium Visual Audit, Ledger & Push
1. Sync `openapi.json` / `api.mdx` / `website-boundary` cleanly from `HEAD` snapshot if `CV-05`/`CV-06` updated route schemas.
2. Run ALL repository hard gates on `HEAD` snapshot, all 3 Rust crates Clippy/tests/`0` `#[allow(`, and dual production builds (`packages/overlay build:vite` + `packages/web astro build`).
3. Run Node.js **visible headed Chromium (`headless: false`, `1440×900`)** capturing EN Dark & ZH Light desktop screenshots covering Wave 140 Overlay surfaces (`work-ledger-actions`, `dock`, `ScheduledAutomations`, `BrowserComputerPanel`, `TitlebarMenubar`, `NetworkPanel`, `Providers`, `BrowserDockLive`) and Wave 139 Website (`architecture-explorer` v32 + squad detail panel) and **manually inspect EVERY screenshot via `read_file`**!
4. Backfill delivery ledger, surgically update `specs/README.md` & `specs/records/2026-12/README.md` (`+1` line each), commit Wave 142, fetch/merge `origin/main` if needed, and push cleanly through `.husky/pre-push`!

---

## Delivery Ledger

| Wave | Scope | Commit | Independent Verification |
|---|---|---|---|
| Plan | Round 26 Audit & Plan (`CS`/`CT`/`CU`/`CV`) | `d50ba38fc` | 4 read-only Astra audits pinned at `4983fe4d3` + 6 verbatim spot-checks + live dirty-fence check |
| Wave 138 | Backend `CS` (P0 recurrence + 5 P1 + 10 P2 + 8 zero-cycle splits, 30 files) | `adba90f54` | `opencorvus typecheck` exit 0; `module-topology` 0/0 cycles; `control-lease-owners` 21/21; 65/65 focused backend tests (`round26-cs-coherence` 19/19, `scheduler-recurrence-contract`, `round25-co-coherence`, `wave43-splits-and-topology`); 0 `any`/suppressions |
| Wave 139 | Shared/Channel/Rust/Web/Docs `CV` (P1 promotion deadlock, Rust IPv6/v2 P1, channel/shared contracts, Website v32/security/a11y, v32 docs/tooling, 42 files) | `809e47f7e` | 5-package `tsc` exit 0; `architecture-index` exit 0 (21 docs/100 links); 3 Rust crates Clippy 0 warnings + 0 `#[allow(` + 201/201 tests (`src-tauri` 172, `process-supervisor` 24, `project-index` 5); `channel-config` 14/14, `channel-runtime` 9/9, `transport-protocol`+`plugin` 39/39, `opencorvus`+`script` 72/72, `web` 28/28; `sh -n .husky/pre-push` exit 0 |
| Wave 140 | Overlay `CT` (`CT-U1`/`CT-U2` + 7 P1 + 15 P2 + 8 strict `0/0/0` splits <=516 LOC + 2 Knip de-exports, 47 files; `CT-21`/`CT-22` deferred due to peer-dirty `right-dock-artifact.ts`/`TimelineArtifact.tsx`/`store/conversation-ui.ts`) | `e86e539c1` | `overlay typecheck` exit 0; `check:css-tokens` exit 0; AST graph 971 modules `0/0/0` cycles & 0 child-to-parent edges; 116/116 pure non-UI service tests across 6 files; 0 `any`/suppressions |
| Wave 141 | 10-package test tree `CU` (24→0 allowlist semantic diagnostics, Rule III `AN-04` positive TS control, 7 Rule IV static trims, 24 Knip Wave 7 de-exports, 22 files) | `d53d7f837` | Static TS `createProgram` 0/0 diagnostics on all 22 allowlist files (0 Overlay UI tests executed); 37/37 backend tests across 5 files; `check:dead-code` (Knip 6.57.0) exit 0; 0 `any`/suppressions |
| Wave 142 | Isolated `HEAD` hard gates, website-boundary sync (`parse.d.ts`, `bus-event.d.ts`), dual production builds, 17-shot visible Chromium manual visual audit, ledger & push | *(this commit)* | Isolated `HEAD` snapshot: `sync-version`, `package-topology`, `architecture-index`, `control-lease-owners`, `module-topology` (0/0), `api:routes-check --treeish HEAD` (70 files/14 streams), `docs:check --treeish HEAD` (483 ops/29 groups), `website-boundary --check` (0 changed), `check:css-tokens`, `check:dead-code`, full `typecheck` (9/9 Turbo packages + migrations v32) all exit 0; `overlay build:vite` & `web astro build` (398 pages) exit 0; 17 visible headed Chromium (`headless: false`, `1440×900`) EN Dark / ZH Light Overlay + EN/ZH Website v32 screenshots manually inspected via `read_file` (`CT-05` draft retention across settings filter & `CV-W01` v32 verified live) |
