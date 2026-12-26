# Round 18 Systemic Coherence Audit and Consolidation Plan (`2026-12-26`)

## Recall

### User Request
> 继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化

### Round 18 Baseline & Acceptance Targets
- **Pinned audit baseline**: `f73b98426` (`origin/main` + concurrent Slices K-L commits `7a321f02e..f73b98426`; prior Round 17 completed cleanly through `ce81bd778`).
- **Baseline quantitative census on `f73b98426`**:
  - Active TypeScript/TSX files on `HEAD`: **5,244** files → **`0` explicit `any`**, **`0` TypeScript suppression directives**.
  - Backend test tree (`packages/opencorvus/test/**`): **1,331** `.ts` files → **`179` files / `256` semantic diagnostics** remaining (down from 1,562 → 928 → 256; max 3 diagnostics per file).
  - Overlay test tree (`packages/overlay/test/**`): **323** `.ts/.tsx` files → **`85` files / `242` semantic diagnostics** remaining (down from 354 → 242).
  - Plugin test tree (`packages/plugin/test/**`): **7** `.ts` files → **`3` files / `8` semantic diagnostics** remaining.
  - Other test trees (`sdk/js` 17, `transport-protocol` 10, `channel-runtime` 39, `web` 14, `util` 24): **`0` diagnostics**.
  - Website TypeScript (`packages/web/tsconfig.json`): **`106` diagnostics** (`BK-16`: 97 cross-package `@/` imports + 6 `TS7006` + 2 `TS18046` + 1 `toolbeam-docs-theme` `TS7017`).
  - Live CI `51955747075` (`ce81bd778`) & `51957540011` (`f73b98426`): `verify`, `dependency audit`, and Website/canonical archive builds all passed, while **`service tests` failed due to a 120s hang in `packages/overlay/test/wave74-overlay-contracts.test.ts` test #7** (stale `spyOn(nativeTransport, "listenTauriEvent")` + `HostTransport` double missing `listen` after `desktop-update.ts` migrated to `host.listen`).
  - Native Rust `opencorvus-process-supervisor`: **3 `cargo clippy --all-targets` warnings** (`windows/identity.rs:59`, `windows/receipts.rs:33`, `windows/tests/arguments.rs:192`).
  - Remaining largest non-migration backend modules: Top-8 span **934–967 LOC** (`session/index.ts` 967, `computer-use/service.ts` 946, `orchestrator/protocol/message-bridge.ts` 943, `question/index.ts` 942, `scheduler/event-service.ts` 942, `llm/activity.ts` 940, `tool/surface-resolver.ts` 940, `browser-use/service.ts` 934).
  - Remaining largest Overlay TS/TSX modules: Top-6 span **758–796 LOC** (`ArtifactSpace.tsx` 796, `work-ledger/controller.ts` 790, `FileExplorerPanel.tree-selection.ts` 781, `OfficePreview.tsx` 773, `terminal/pane-session.ts` 765, `RsiEvolutionBubbleHost.tsx` 758).

### Hard Constraints (`AGENTS.md`)
1. Maintain **0 / 0 / 0** static/dynamic/combined cyclic SCCs (Strongly Connected Components), **0** workspace dependency cycles, **0** Knip production dead-code findings, **0** non-streaming LLM (Large Language Model) calls, **0** explicit `any`, and **0** TypeScript suppressions across all active TS/TSX files.
2. Never rewrite delivered OCV2 migrations v1–v30 (`storage/migrations/*`); any schema change must be additive, versioned (`>= v31`), and data-preserving.
3. Never modify protected manifests or paths (`package.json`, `bun.lock`, `Cargo.toml`, `Cargo.lock`, `script/video/**`, `packages/inspect-benchmark/**`, `packages/opencorvus/script/benchmark/harbor/**`).
4. Never add, modify, or execute prohibited UI (User Interface) automated tests; verify UI solely via visible headed Chromium (`headless: false`) screenshots inspected directly.
5. Respect shared-workspace concurrent changes: check `git status --porcelain -uall` before every wave and commit, exclude all foreign dirty files from our wave fences, commit via `git add -N` + `git commit --only -- <exact files>`, and never use `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`.
6. Always run real verification outside the Codex Windows sandbox for restricted-token Git Bash / subprocess / Office / Rust / headed Chromium paths.

### Four Parallel Read-Only Astra Audits (`Slices BM, BN, BO, BP`, pinned to `f73b98426`)
- **Slice BM** (Backend Execution Spine, Concurrent QA Commits `107e68578`/`dfe9fc780`/`231b7fd27`, Deferred `BI-02/03/07` & Top-8 `< 850` LOC Splits):
  - **1 P0 (`BM-01`)**: `task-api/retention.ts:230-288` (`dfe9fc780`) deletes Tasks matching `mission.id` without `mission.session_id`, irreversibly tombstoning another Mission's Tasks in a different directory of the same project. Verbatim confirmed!
  - **3 Deferred Still Open (`BI-02` P1 + Mission variant, `BI-03` P1, `BI-07` P2)**: All three reproduced in memory on `f73b98426`.
  - **10 P1 + 7 P2 new findings (`BM-02..BM-18`)**: `BM-02` expected-input abort killing wrong executing turn (verbatim confirmed), `BM-03` detached cancellation waiter killing future Task activations, `BM-04` CLI preparation using wrong Session directory, `BM-05/06` snapshot import publishing files before admission & incomplete resource inventory, `BM-07` direct shell discarding `ask` policy, `BM-08/09` checkpoint `afterMode` TOCTOU & eviction crash inconsistency, `BM-10` Question expiry route divergence, `BM-11/12` lossy Memory Markdown chunking & exact-match ranking hiding higher-score results, `BM-13` FTS derived-index duplicate/stale content blind spot, `BM-14` unversioned LSP diagnostic version attribution, `BM-15` ACP replay missing provenance on decoded resources, `BM-16` OpenAPI 400 schema mismatches, `BM-17` web-embed probe DNS lookup escaping cancellation/deadline, `BM-18` work-artifact validation swallowing authoritative-output read failures.
  - **8/8 `< 850` LOC Splits (`BM-S1..BM-S8`)**: Compiler + topology verified in memory (`0` TS diags, `0/0/0` cycles, `48/48` sibling exports consumed, largest file `771` LOC).
- **Slice BN** (Overlay & Website Coherence, Deferred `BK-01/06/16/26/27/S4`, Recent Overlay Commits `260e0d99a`/`dfe9fc780`/`f73b98426`, Top-6 `< 650` LOC Splits & Overlay Test `242 → 0`):
  - **5 P1 + 13 P2 (`BN-01..BN-18`)**: `BN-01` post-save `file/stat` replacing `expectedEntryIdentity` before rename/delete (verbatim confirmed), `BN-02` (`BK-01` partial: scope dimensions/choice eligibility/history gaps), `BN-03` manual automation retry cancelling own new wait, `BN-04` (`BK-06` paginated squad search as install authority), `BN-05` (`BK-16` Website 106 TS diags → 0), `BN-06` late automation receipts not waking mounted consumers, `BN-07` unsaved proxy credential drafts leaked across `selectEpoch`, `BN-08` MissionBoard receipt retirement relying on mutable reconciled array reference, `BN-09` canonical `data-artifact-id` & producer scroll wiring, `BN-10` QueueDock edit focus selecting wrong button / detached row, `BN-11` (`BK-27` OfficePreview spreadsheet navigation locale staleness), `BN-12` remaining ANSI terminal contrast pairs `< 4.5:1`, `BN-13` Website `OcLandingFilm.astro` chapter timestamp `#059669` (`3.77:1`) → `var(--oc-color-success-text)` (`6.92:1`), `BN-14` Settings shortcut help macOS parity, `BN-15` (`BK-26` orphaned `titlebar.file.quick_chat`), `BN-16` duplicate `isArtifactOwnedTypography` in CSS checker, `BN-17` zh-CN `mission-task.mdx` missing `OPENCORVUS_SERVER_USERNAME`, `BN-18` weak UUID request-ID regexes.
  - **Overlay Test Tree (`242 → 0`)**: Compiler-verified in memory across all **85 affected files** + 4 shared typed fixtures (`0` syntactic, `0` semantic, `0` `any`, `0` suppressions, `0` source regressions).
  - **Website (`BK-16` `106 → 0` + AstroCheck `0/0/0`)**: Compiler-verified in memory via producer-owned declaration boundary (`0` backend `.ts` sources imported into web graph) + `toolbeam.d.ts` + encoded-source fix + `rejected.ts` + `exec → run` + excluding prebuilt `public/` demo JS.
  - **6/6 `< 650` LOC Overlay Splits (`BN-S1..BN-S6`)**: Compiler + topology verified in memory (`0` TS diags, `0/0/0` cycles, `0` unused sibling exports, all resulting files `<= 611` LOC).
- **Slice BO** (Historic 100% Zero-Diagnostic Backend Test Tree `256 → 0` + Plugin `8 → 0` + Rule III Audit):
  - **Four independent full-program runs** (`node --max-old-space-size=8192`) pinned to `f73b98426`:
    - `BO-1` (90 files, 128 diags → `0`), `BO-2` (89 files, 128 diags → `0`), combined **1,331/1,331 backend test files at `0` syntactic, `0` semantic, `0` `any`, `0` suppressions, `0` regressions**.
  - **Plugin Test Tree**: `3` files / `8` diags → **`0`** + Rule III positive validation conversion in `artifact-locator-input-digest.test.ts`.
  - **Rule III Audit**: Classified all 9 weak-hex-digest test files (`6` REMEDIATE covering 15 regex sites, `3` LEGITIMATE protocol/artifact checks), `0` negative-only tests, `3` `.not` positive conversions, and P1 unbounded-barrier / WSL `D:` portability fixes.
- **Slice BP** (Cross-System Architectural Integrity: Storage, Config/Auth/Provider, Sandbox/Permission, Native Rust & Scripts):
  - **0 P0, 6 P1, 16 P2 (`BP-01..BP-22`)**: `BP-01` interrupted desktop DB archive receipt outside TypeScript DB admission, `BP-02` `repairDatabase()` discarding `integrity_error` (verbatim confirmed), `BP-03` `AttachmentStore.write` deleting canonical bytes before staging replacement (verbatim confirmed), `BP-04` `publicProvider()` inconsistent nested model header/option redaction, `BP-05` shell authorization vs execution grammar, `BP-06` `src-tauri/build.rs` non-atomic/unverified embedded archive reuse, `BP-07/08` derived-index signed `rowid <= 0` truncation & stale/duplicate FTS blind spot, `BP-09` Drizzle vs physical SQL constraint audit (`database_authority.instance_id` / `engine_artifact_catalog_revision.revision`), `BP-10/11/12/13` config/provider/header cache & request-option assembly alignment, `BP-14/15/16` macOS WKWebView `data_store_identifier`, desktop shutdown vs delayed startup preparation retirement, `args_os()` non-Unicode safety, `BP-17/18/19/20/21` Linux `project-index --version`, stamp-before-cleanup, `secret-scan.ts` large-file bounded streaming & coverage reporting, `check-css-token-usage.ts` component-imported stylesheets, `BP-22` 3 `process-supervisor` Clippy warnings.

---

## Round 18 Wave Plan (Strictly File-Disjoint & Concurrent-Safe)

### Parallel Wave Pair 1 — Zero-Collision Historic Zero-Diagnostic Test Trees, Website Boundary, Rust & Scripts
1. **Wave 97A (`BO-1`)** — 90 backend test files (`packages/opencorvus/test/**`, `128 → 0` TS diagnostics), plus `BO-1`-scoped Rule III weak-hex-digest (`capability/catalog.test.ts`, `expert-squad/swimlanes-01-03-packages.test.ts`), `.not` conversion (`harness-real-qa-phase1.test.ts`), and P1 unbounded-barrier / WSL `D:` portability fixes (`algorithm-batch-one.test.ts`, `execution-capsule-oci-controller-exit.test.ts`, `fixture/{provider-capacity,scheduler-busy-session}-process-worker.ts`, `fixture/skill-replacement-child.ts`).
2. **Wave 97B (`BO-2` + `plugin`)** — 89 backend test files (`packages/opencorvus/test/**`, `128 → 0` TS diagnostics), 3 `packages/plugin/test/**` files (`8 → 0` TS diagnostics + Rule III positive validation conversion), and remaining 4 weak-hex-digest / `.not` test remediations (`package-tool-files-capability.test.ts`, `goal-workload-coverage-contract.test.ts`, `expert-squad/static-distribution-archive.test.ts`, `plugin-revision.test.ts`, `harness-round17-*.test.ts`).
   - **Combined Target**: **1,331/1,331 backend test files & 7/7 plugin test files at `0` TS diagnostics**.
3. **Wave 98 (`BN-Tests` + `BK-16` Website + `BP-Rust/Scripts`)** —
   - **Overlay Test Tree (`242 → 0`)**: 4 shared typed fixtures under `packages/overlay/test/fixtures/` (`host.ts`, `board.ts`, `cursor.ts`, `tokens.ts`), ALL 85 diagnostic-bearing files in `packages/overlay/test/**` → `0` diagnostics, **live CI `service tests` hang fix** in `packages/overlay/test/wave74-overlay-contracts.test.ts` (provide `host.listen` on the `HostTransport` double instead of obsolete `spyOn(nativeTransport, "listenTauriEvent")`), and `BN-18` UUID v4 + storage-key identity assertions.
   - **Website (`BK-16` `106 → 0` + AstroCheck `0/0` + `BN-13` + `BN-17`)**: `packages/opencorvus/script/website-boundary/` producer-owned declaration & runtime boundary (zero `package.json` or `packages/opencorvus/tsconfig.json` mutation), `packages/web/src/types/toolbeam.d.ts`, `packages/web/tsconfig.json` excluding prebuilt `public` demo bundles, `Panels.astro` unused import cleanup, `website-registry*.ts` `exec → run` & encoded-source + `test/rejected.ts`, `BN-13` `OcLandingFilm.astro` chapter timestamp contrast (`var(--oc-color-success-text)`), `BN-17` zh-CN `mission-task.mdx` `OPENCORVUS_SERVER_USERNAME`.
   - **Native Rust & Scripts (`BP-06`, `BP-14`, `BP-15`, `BP-16`, `BP-17`, `BP-18`, `BP-19`, `BP-20`, `BP-22`, `BN-16`)**: 3 `process-supervisor` Clippy fixes (`0` warnings with `-D warnings`), `project-index` `--version` flag, `src-tauri` `build.rs` atomic verified archive cache + `main.rs` `args_os()` + `lifecycle.rs`/`supervisor/state.rs` shutdown retirement + `preview/mod.rs` macOS `data_store_identifier`, `script/package-linux-binary.ts` clean-before-stamp & verified source requirement, `script/secret-scan.ts` bounded streaming large-file scan + coverage reporting, `packages/overlay/script/check-css-token-usage.ts` component-imported stylesheets + duplicate predicate removal.

### Parallel Wave Pair 2 — Backend P0/P1/P2 + Top-8 `< 850` LOC Splits (`Wave 99`) ∥ Overlay P1/P2 + Top-5/6 `< 650` LOC Splits (`Wave 100`)
*(Exact file fences re-checked against `git status --porcelain -uall` immediately prior to launch so zero foreign dirty files are ever touched.)*
4. **Wave 99 (Backend Core + Splits)**:
   - P0 `BM-01` (`task-api/retention.ts` exact `(projectID, missionID, missionSessionID)` bindings).
   - Deferred `BI-02` (+ Mission variant), `BI-03`, `BI-07`.
   - `BM-02..BM-15`, `BM-17`, `BM-18`, `BP-01` (TypeScript DB admission check for desktop pending-archive receipt), `BP-02`, `BP-03`, `BP-07`, `BP-08`, `BP-12`, `BP-13` (plus `BP-04`, `BP-05`, `BP-10`, `BP-11`, `BM-16` where clean at launch time), plus `BN-01` backend half (`packages/opencorvus/src/file/index.ts` returning committed physical `entryIdentity` on write!).
   - ALL 8 Zero-Cycle `< 850` LOC Splits (`BM-S1..BM-S8`): `session/index.ts`, `computer-use/service.ts`, `orchestrator/protocol/message-bridge.ts`, `question/index.ts`, `scheduler/event-service.ts`, `llm/activity.ts`, `tool/surface-resolver.ts`, `browser-use/service.ts` → **100% of non-migration backend modules `< 932` LOC**.
5. **Wave 100 (Overlay Core + Splits)**:
   - `BN-01` client half (`services/file-workbench/mutations.ts`, `FileEditorPane.persistence.ts`), `BN-03`, `BN-06`, `BN-07`, `BN-08`, `BN-09`, `BN-10`, `BN-11` (`BK-27`), `BN-14`, plus `BN-02` (`BK-01`), `BN-04` (`BK-06`), `BN-12`, `BN-15` (`BK-26`) if clean at launch time.
   - 5–6 Zero-Cycle `< 650` LOC Splits (`BN-S1..BN-S5`, plus `BN-S6` if clean): `work-ledger/controller.ts`, `ArtifactSpace.tsx`, `FileExplorerPanel.tree-selection.ts`, `OfficePreview.tsx`, `terminal/pane-session.ts` (, `RsiEvolutionBubbleHost.tsx`).

### Final Convergence (`Wave 101`)
- Sync OpenAPI / SDK / generated docs via `bun ./script/generate.ts` if any route schema changed.
- Re-verify ALL hard gates on committed `HEAD`: `check:module-topology` (`0/0/0`), `check:package-topology`, `check:dead-code` (Knip `0`), `check:database-migrations` (v30), `check:control-lease-owners`, `check:architecture-index`, `api:routes-check`, `docs:check`, `secret-scan`, 9-package `typecheck`, Rust `cargo clippy -- -D warnings` & `cargo test`.
- Run fast `git cat-file --batch` AST census proving **`0` explicit `any` & `0` TS suppressions** across all active TS/TSX files + full monorepo TS test-tree census proving **`0` diagnostics across 100% of backend (`1,331`), Overlay (`323+`), plugin (`7`), SDK (`17`), transport-protocol (`10`), channel-runtime (`39`), web (`14`), util (`24`) test trees + `packages/web` (`0` TS diags)**.
- Build `packages/overlay` & `packages/web`, launch **visible headed Chromium (`headless: false`)** via Node.js across Dark EN + Light ZH-CN Overlay and Light/Dark EN + ZH-CN Website, inspect every screenshot directly (`0` console/page errors, `0` failed requests).
- Run forensic `git ls-tree`, update `specs/README.md` & `specs/records/2026-12/README.md` (once clean), backfill the delivery ledger below, commit cleanly, merge any remote advances cleanly, and auto-push to `origin/main` via full `.husky/pre-push` hooks.

---

## Delivery & Verification Ledger

| Wave | Commit | Scope | Outside-Sandbox Verification | Status |
|---|---|---|---|---|
| Plan | *(pending)* | Round 18 master spec | `git status --short` | In progress |
| Wave 97A | *(pending)* | `BO-1` (90 backend test files `128 → 0` + Rule III / P1 flaky) | Pending | Pending |
| Wave 97B | *(pending)* | `BO-2` (89 backend test files `128 → 0`) + `plugin/test` (`8 → 0`) + Rule III | Pending | Pending |
| Wave 98 | *(pending)* | Overlay tests (`242 → 0` + CI `wave74` hang fix) + Website (`BK-16` `106 → 0`, `BN-13`, `BN-17`) + Rust (`BP-06/14/15/16/17/22`) + Scripts (`BP-17..20`, `BN-16`) | Pending | Pending |
| Wave 99 | *(pending)* | Backend `BM-01` (P0), `BI-02/03/07`, `BM-02..18`, `BP-01..13`, `BM-S1..S8` (`< 850` LOC) | Pending | Pending |
| Wave 100 | *(pending)* | Overlay `BN-01..15` (clean fence) + `BN-S1..S6` (`< 650` LOC) | Pending | Pending |
| Wave 101 | *(pending)* | Final gates, 100% zero-diag test census, visible headed Chromium review, ledger & push | Pending | Pending |
