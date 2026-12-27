# Round 25 — Systemic Coherence Audit & Consolidation Plan (Waves 133–137)

- **Date:** 2026-12-27
- **Audit Baseline:** `39e5c1abe19a4edef1b915410fe744ef3e332fb4` (shared branch advanced to `7322a76950cd1d5b020ca161e79169f8165970b8` via peer OpenAPI/SDK sync commits `d6ff37951` & `7322a7695`, with 0 overlap on clean Round 25 targets)
- **Scope:** Four independent read-only Astra (`gpt-6.3-astra`, `xhigh`) deep audits (`CO`, `CP`, `CQ`, `CR`), Master Coordinator spot-verification, and five implementation/verification waves (`Waves 133–137`).

---

## Recall

### User Request & Authorization
- Original request: "继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化"
- Authorized to autonomously audit, adjudicate, implement, independently verify (backend, shared packages, 3 Rust crates, dual production builds, visible headed Chromium manual visual inspection), commit atomically, and push `main` to `origin/main` (including Round 24's 8 local commits now unblocked by peer OpenAPI/SDK sync commits `d6ff37951` and `7322a7695`).

### Hard Constraints (`AGENTS.md`)
1. **Single Source of Truth & Architecture Integrity**: No fallback paths, legacy compatibility shims, dual read/write, shadow state, or host-side workflow gates. All Large Language Model (LLM) calls remain streaming.
2. **Graph & Type Discipline**: Backend runtime cycles `0 / 0`, Overlay cycles `0 / 0 / 0` (static / dynamic / type-inclusive), package cycles `0`, explicit `any` `0`, non-generated TypeScript (TS) suppressions `0`, Knip dead-file/dep errors `0`, Rust `#[allow]` `0` and Clippy warnings `0` across all 3 crates (`src-tauri`, `process-supervisor`, `project-index`).
3. **Test & UI Verification Rules**:
   - Positive contract tests only for non-UI fixes (no negative-only assertions or invalid mutable-source checksum tests — Rule III).
   - Never add, modify, or run User Interface (UI) automated tests (DOM, component render, copy/markup/CSS/layout assertions, Playwright test suites); remove touched UI tests statically and verify UI strictly via visible headed Chromium (`headless: false`) interaction + manual screenshot inspection (Rule IV).
4. **Workspace Safety & Protected Files**:
   - Never touch peer dirty files (`git status --porcelain`), `bun.lock`, `Cargo.toml`, `Cargo.lock`, delivered migrations (`packages/opencorvus/src/storage/migrations/*`), or dirty `packages/overlay/src/i18n/*.json` / `packages/overlay/src/components/workspace-search-model.tsx`.
   - Never use `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`.
   - Always commit atomically per wave using exact pathspecs; push via `git fetch origin`, merge if needed, verify `origin/main..HEAD`, and push through full `.husky/pre-push`.

### Read Materials & Whole-Repo Audit Evidence
- Completed 4 read-only Astra audits pinned at `39e5c1abe` (0 files modified):
  - **Slice `CO` (Backend Unlocked Carryovers, New Coherence Findings & 8 Non-DDL Splits)**: Confirmed P0 `CO-U1` (`scheduler/recurrence.ts` infinite subdaily phase exhaustion & nested carry drift), 4 unlocked items (`CO-U2..U5`), 14 new backend findings (`CO-01..14`, 8 P1 / 6 P2), and 8 zero-cycle non-DDL splits (`CO-S1..S8`, 9 new child modules, `0/0` runtime cycles, `0` new type-inclusive cycles, `21` control-lease owners preserved).
  - **Slice `CP` (Overlay Unlocked Carryovers, New Coherence Findings & 8 Strict `0/0/0` Splits)**: Re-verified 7 unlocked carryovers (`CP-U1..U7`, noting `CP-U2` `workspace-search-model.tsx` became live-dirty and is held), 15 new Overlay findings (`CP-01..15`, 6 P1 / 9 P2, all fixable without editing dirty `i18n/*.json`), and 8 primary splits (`CP-S1..S8`, 72/72 bidirectional TS exports preserved, max `<= 566` LOC, strict `0/0/0` cycles, `check:css-tokens` PASS).
  - **Slice `CQ` (10-Package Test Tree Zero-Diagnostic Sweep, Rule III/IV Guard & Knip Wave 6)**: Programmatically compiled 1,930 committed test-tree files across all 10 packages — found 22 semantic diagnostics across 9 files (`11` opencorvus, `10` overlay, `1` plugin; 7 packages already at `0`), 20 explicit `any` regressions (`harness-round12-18281-remediation.test.ts`), 1 Rule III cleanup (`CQ-R3-01`), 13 Rule IV cleanups (1 whole-file deletion `harness-round10-ui-contracts.test.ts` + 12 mixed files), and 28 compiler/Knip-verified dead exports across 22 files (0 newly exposed Knip findings, 0 new strict TS diagnostics).
  - **Slice `CR` (Channel Runtime, Shared Packages, Native Rust & Tooling/Docs)**: Re-verified unlocked channel items (`CR-U1`/`CR-U4` already fixed; `CR-U5` WeCom XML P1, `CR-U3` Slack, `CR-U6` Feishu/Teams still open), 11 new shared-package findings (4 P1: `CR-01` LINE/Mattermost HTTP 200 empty/non-JSON resend bug, `CR-02` DingTalk/WeCom error-code handling, `CR-03` Mattermost/WhatsApp receipt identity, `CR-07` `durable-publication.ts` generation-mixing read outside lock; 7 P2), 6 Native Rust/cross-process findings (`CR-R01`+`CR-R06` managed sidecar `--port 0` eliminating TOCTOU race + `OverlayServerInfoSchema` parity, `CR-R02` Windows surrogate validation, `CR-R03` Unix `/bin/ps` deadline, `CR-R04` POSIX root/backslash path identity, `CR-R05` `DATABASE_ARCHIVE_PENDING` health classification parity), and 4 docs/tooling fixes (`CR-D03..D06`; `CR-D01/D02` already resolved by peer commits `d6ff37951` & `7322a7695`).
- Master Coordinator directly spot-verified 6 verbatim code sites (`scheduler/recurrence.ts`, `durable-publication.ts:474-501`, `wecom.ts:41-76`, `line.ts:86-127`, `app/dock.ts:513-536`, `GlobalPreferencesSection.tsx:213-235`) and ran live `git status --porcelain` intersection checks confirming 0 dirty-fence hits across all scheduled Round 25 edits.

---

## Execution Plan (Waves 133–137)

### Pair 1 (Parallel, 100% File-Disjoint): Wave 133 ∥ Wave 134

#### Wave 133 — Backend Coherence, P0 Recurrence Repair & 8 Zero-Cycle Non-DDL Splits (`CO`)
1. **Unlocked Carryovers**:
   - `CO-U1` (**P0**): Bounded wall-clock subdaily progression primitive in `packages/opencorvus/src/scheduler/recurrence.ts` (zero `bun.lock` changes) resolving infinite phase exhaustion and nested-carry phase drift (`HOURLY`/`MINUTELY`/`SECONDLY`) while preserving TZID/DST/COUNT/UNTIL/EXDATE/RDATE/RRuleSet.
   - `CO-U2` (**P1**): Fix `isAuthorizedTaskStopCancellation` in `packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts` to use the member-level recovery predicate rather than collection readiness.
   - `CO-U3` (**P1/P2**): Canonical `ViewCursor` constructor + `enqueue` + revision-0 handling in `packages/opencorvus/src/session/inbox.ts` (`inbox-view.ts`) & `server/routes/session/events.ts`, plus opening-event revalidation in `session/inbox-admission.ts` (historical DB backfill stays deferred per migration fence).
   - `CO-U4` (**P2**): Preserve `Auth.inspect()` failures as `committed_with_residue` / `credential: "residue"` in `packages/opencorvus/src/provider/removal.ts`.
2. **New Backend Coherence Fixes (`CO-01..CO-14`)**:
   - `CO-01` (**P1**): Require catalog scan completeness before destructive orphan/pin repair (`artifact-space/projection.ts`, `artifact-space/backfill.ts`).
   - `CO-02` (**P1**) & `CO-03` (**P2**): Preserve richer engine-envelope metadata on idempotent snapshot replay (`artifact-space/projection.ts`, `artifact-space/indexer.ts`) and defer `publications` registration until Artifact Space sync succeeds (`task-artifact/publish.ts`).
   - `CO-04` (**P1**) & `CO-05` (**P2**): Structure-aware bounded JSON decision decoding for truncated hook output (`hooks/index.ts`) and exact 16,384-byte HTTP hook capture stop (`hooks/execution.ts`).
   - `CO-06` (**P1**): Reserve retirement promise in `retiringByID` prior to `runDisposersLIFO` (`runtime/extension-host.ts`).
   - `CO-07` (**P1**): Enforce `LLMActivityPolicy.totalMs` as single hard deadline cap across transport phase options (`llm/activity.ts`).
   - `CO-08` (**P2**): Localize CLI import errors and success receipt via `cli/interactive/i18n.ts` (`cli/cmd/import.ts`).
   - `CO-09` (**P1**) & `CO-10` (**P1**): Use `sameConfiguredSkillPath` consistently and `Config.getProject()` for project-scoped policy satisfaction (`skill/publication-recovery.ts`).
   - `CO-11` (**P2**): Resolve relative LSP executables against canonical workspace root (`lsp/manager.ts`).
   - `CO-12` (**P1**): Validate ACP prompt blocks before `/compact` dispatch with text-only compaction contract (`acp/agent.ts` → `acp/agent-prompt.ts`).
   - `CO-13` (**P2**) & `CO-14` (**P2**): Derive RSI version-note provenance from verified manifest (`rsi/publication-commit.ts`) and unify 6-field model identity comparison across approval/resumption/publication (`rsi/publication-authority.ts` + `rsi/publication-commands.ts`).
3. **8 Zero-Cycle Non-DDL Backend Splits (`CO-S1..CO-S8`)**:
   - `session/inbox.ts` → `session/inbox-view.ts` (eliminates last >900 LOC non-DDL backend file!)
   - `cli/cmd/session.ts` → `cli/cmd/session-history.ts`
   - `skill/manager.ts` → `skill/manager-sources.ts`
   - `engine/ownership.ts` → `engine/ownership-observation.ts`
   - `rsi/publication-authority.ts` → `rsi/publication-commands.ts`
   - `permission/invocation.ts` → `permission/invocation-policy.ts`
   - `engine/git-repository-checkpoint.ts` → `engine/git-checkpoint-prepare.ts` + `engine/git-checkpoint-types.ts` (with type re-exports preserved on `git-process.ts` & `repository-tree.ts`)
   - `acp/agent.ts` → `acp/agent-prompt.ts`
4. **Verification**: New positive contract suite `packages/opencorvus/test/round25-co-coherence.test.ts` + `module-topology` (`0/0` cycles) + `control-lease-owners` + `opencorvus typecheck`.

#### Wave 134 — Channel Runtime, Shared Packages, Native Rust & Tooling/Docs (`CR`)
1. **Channel Runtime (`CR-U3`, `CR-U5`, `CR-U6`, `CR-01..CR-05`)**:
   - Structural XML scanner in `wecom.ts` (`CR-U5` P1); ambiguous non-resend error on empty/non-JSON/non-object HTTP 200 in `line.ts` & `mattermost.ts` (`CR-01` P1); DingTalk `ok:false` & WeCom `"0"` error-code parity (`CR-02` P1); Mattermost `channel_id` & WhatsApp non-blank string `id` receipt verification (`CR-03` P1); Slack startup clock resilience (`CR-U3`); Feishu string text & Teams trim (`CR-U6`); Telegram/Discord reply target integrity (`CR-04`); Signal per-envelope batch isolation (`CR-05`).
2. **Shared Packages (`CR-07..CR-11`)**:
   - Generation-consistent occurrence reads in `packages/util/src/durable-publication.ts` (`CR-07` P1).
   - Mutually exclusive inline vs materialized evidence in `packages/plugin/src/artifact/read-facts.ts` (`CR-08`).
   - Canonical kind-specific pin ID schema in `packages/transport-protocol/src/work-ledger.ts` (`CR-09`) & filename validation in `packages/transport-protocol/src/attachment-resource.ts` (`CR-10`).
   - SemVer 2.0.0 Rule 9 leading-zero rejection in `packages/script/src/version.ts` (`CR-11`).
3. **Native Rust & Cross-Process (`CR-R01..CR-R06`)**:
   - Managed sidecar `--port 0` unbound-to-bound endpoint transition across `src-tauri/src/{occurrence.rs,supervisor/{spawn,health,state,observation,stop}.rs}` & `runtime/process-occurrence.ts` + `OverlayServerInfoSchema` URL/port consistency in `transport-protocol/src/native/server.ts` (`CR-R01` P1 + `CR-R06`).
   - Windows UTF-16 unpaired surrogate validation in `util/src/process-node.ts` & `shell/process-supervisor/{windows-spawn,windows-transfer}.ts` (`CR-R02` P1).
   - Settlement-deadline-bounded Unix `/bin/ps` inspection in `src-tauri/src/platform/mod.rs` (`CR-R03`).
   - POSIX root `"/"` containment & literal backslash preservation in `file/paths.ts` & `util/filesystem.ts` (`CR-R04`).
   - `DATABASE_ARCHIVE_PENDING` → `DatabaseMigrationBlocked` parity in `src-tauri/src/supervisor/health.rs` (`CR-R05`).
4. **Tooling & Docs (`CR-D03..CR-D06`)**:
   - Load `api-zh.ts` from `--treeish` in `packages/opencorvus/script/docs/render-api-md.ts` (`CR-D03`).
   - Update v31 migration & `policy_blocked` docs (`02-data.md`, `rsi-genome.md`, `task-control-plane.md`, `CR-D04`), local pre-push snapshot docs (`RELEASE.md`, `CR-D05`), and QuickNote full CRUD docs (`quicknote/README.md`, `03-control.md`, `CR-D06`).
5. **Verification**: Updated channel/script/transport tests + new `packages/opencorvus/test/round25-cr-coherence.test.ts` & `packages/plugin/test/round25-cr-read-facts.test.ts` + all 3 Rust crates (`cargo clippy --all-targets -- -D warnings`, `0` `#[allow]`, `cargo test`) + `architecture-index`.

---

### Pair 2 (Parallel, 100% File-Disjoint): Wave 135 ∥ Wave 136

#### Wave 135 — Overlay Coherence, 8 Strict `0/0/0` Splits & Owned Knip De-Exports (`CP`)
1. **Unlocked Carryovers (`CP-U1`, `CP-U3..U7`; `CP-U2` held for live-dirty `workspace-search-model.tsx`)**:
   - Canonical MCP name clarity & focus restoration (`CP-U1`); rewind preview epoch guard & explicit task directory (`CP-U3`); composer draft epoch & attachment revision transaction (`CP-U4`); QuickOpen focus generation guard & line clamp (`CP-U5`); GlobalPreferences collapsed dirty-draft preservation across revision bumps (`CP-U6`); WorkspaceTablePreview horizontal `Tab`/`Shift+Tab` reveal (`CP-U7`).
2. **New Overlay Findings (`CP-01..CP-15`, 0 edits to `i18n/*.json`)**:
   - Secondary terminal pane close confirmation & multi-command summary (`CP-01`, `CP-02` P1); `/side` & `/fork` attachment guard (`CP-03` P1); squad config per-field merge (`CP-04` P1); project-scoped skill draft retention (`CP-05` P1); review-focus preserving active Git mutation lock (`CP-06` P1); plus `CP-07..CP-15` (incl. `CP-14` single-source RSI presentation & `CP-15` project-scoped search revision in `file-workbench.ts`).
3. **8 Strict `0/0/0` Overlay Splits (`CP-S1..CP-S8`) + 5 Overlapping Knip De-Exports**:
   - `work-ledger-actions.ts` → `ledger-projects.ts`
   - `ChangesPanel.tsx` → `changes-controller.ts`
   - `McpServers.tsx` → `McpConnectionForm.tsx`
   - `OverlayRoot.tsx` → `OverlayComposer.tsx`
   - `app/dock.ts` → `app/dock-close.ts`
   - `QuickOpenDialog.tsx` → `quick-open-controller.ts`
   - `mcp-controller.ts` → `mcp-operations.ts`
   - `GlobalPreferencesSection.tsx` → `global-preferences-controller.ts`
   - Apply the 5 `CQ` Knip de-exports located in Wave 135's own files (`rsi-genome/presentation.ts`, `rsi-presentation.ts`, `mcp-add-draft.ts`, `services/rewind.ts`, `services/right-dock-chat-bridge.ts`).
4. **Verification**: Pure non-UI service tests in `packages/overlay/test/round25-cp-services.test.ts` (zero DOM/copy/layout assertions), `overlay typecheck`, `check:css-tokens`, strict `0/0/0` Overlay cycle check.

#### Wave 136 — 10-Package Test Tree Zero-Diagnostic Restoration, Rule III/IV Cleanup & Remaining Knip Wave 6 (`CQ`)
1. **22 → 0 Test Semantic Diagnostics (`CQ-T01..CQ-T22`) & 20 → 0 Explicit `any` (`CQ-ANY-01`)** across 5 backend test files, 3 Overlay test files, and `packages/plugin/test/round24-cn-read-facts.test.ts`.
2. **Rule III & Rule IV Static Cleanup**: Merge `CQ-R3-01` into positive assertion (`round24-cl-services.test.ts`), delete 1 pure-UI test file (`harness-round10-ui-contracts.test.ts`), and trim presentation/copy/CSS/markup assertions from 12 mixed Overlay test files (preserving pure data/state contracts; never running UI tests).
3. **Remaining 17 Knip Wave 6 Files** (8 backend + 9 Overlay files strictly disjoint from Wave 135).
4. **Verification**: Programmatic 10-package test-tree compiler check (`0` diagnostics across all 10 packages, `0` explicit `any`), `check:dead-code`, and targeted non-UI backend/plugin test runs.

---

### Wave 137 — Full Gates, Dual Builds, Visible Headed Chromium Manual Visual Audit, Ledger & Push
1. Execute all repository hard gates (`bun typecheck`, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:architecture-index`, `check:dead-code`, `check:css-tokens`, `check:website-boundary`, `check:version-consistency`, `check:openapi` / `render-api-md --check`, etc.), all 3 Rust crates Clippy/tests/`0` `#[allow]`, and dual production builds (`packages/overlay build:vite` + `packages/web astro build`).
2. Run Node.js **visible headed Chromium (`headless: false`, `1440×900`)** against an isolated backend dev instance (`http://localhost:<port>/ui`) capturing EN/ZH and Light/Dark desktop screenshots covering Wave 135 UI changes, and inspect EVERY screenshot manually via `read_file`.
3. Backfill the delivery ledger below, surgically add `+1` line entries to `specs/README.md` and `specs/records/2026-12/README.md`, commit Wave 137, fetch & merge `origin/main` if needed, verify `origin/main..HEAD`, and push cleanly through `.husky/pre-push` until `origin/main...HEAD = 0 0`.

---

## Deferred / Blocked Items Explicitly Tracked
- **`CO-U3` historical Mission admission DB backfill**, **`CR-U2` persistent Retry-After storage**, and **`CR-06` persisted channel rejection evidence**: require new versioned SQLite migrations (deferred because `packages/opencorvus/src/storage/migrations/*` is live-dirty in peer workspace).
- **`CO-U5` native vs listing ignore-policy contract unification**: `specs/current/architecture/07-panel.md` currently codifies root-only listing/mutation rules as the intentional contract; deferred for explicit product-contract alignment while `CR-R04` fixes the unambiguous POSIX root/backslash defect.
- **`CP-U2` `workspace-search-model.tsx` leading/trailing whitespace recall**, **`CP-S1` `work-ledger-actions.ts`**, **`CP-S5`/`CP-01`/`CP-02` `app/dock.ts` & `terminal/pane-state.ts`**, and **`CP-07` `right-dock-chat-bridge.ts`**: held because those 5 Overlay paths became live-dirty in peer workspace (all 8 Overlay splits were still delivered by activating verified backups `CP-B9` `right-dock/controller.ts → split-interactions.ts` and `CP-B10` `expert-squad/catalog-reads.ts → catalog-state.ts`, and `CP-15` project-scoped search revision was repaired cleanly via `services/file-workbench.ts`).

---

## Delivery Ledger

| Wave | Scope | Commit | Independent Verification |
|---|---|---|---|
| Plan | Round 25 Audit & Plan (`CO`/`CP`/`CQ`/`CR`) | `47dc5293a` | 4 read-only Astra audits (`CO`/`CP`/`CQ`/`CR`) + 6 verbatim coordinator spot-checks + live dirty-fence check |
| Wave 133 | Backend `CO` (P0 recurrence + 17 fixes + 8 zero-cycle non-DDL splits, 38 files) | `5c61df193` | `round25-co-coherence.test.ts` 24/24, `skill-replacement-config-scope.test.ts` 4/4, `module-topology` `0/0` cycles (2,089 modules), `control-lease-owners` 21/21, all 8 parents `<= 607` LOC (0 non-DDL backend files `> 830` LOC) |
| Wave 134 | Shared/Channel/Rust/Docs `CR` (sidecar `--port 0`, channel P1s, Rust/docs, 50 files) | `fc4925eb1` | Channel/shared/backend contract tests PASS, 5/5 shared `tsc --noEmit` PASS, `architecture-index` (21 docs / 100 targets), `render-api-md --treeish HEAD --check` (483 ops / 29 groups), 3 Rust crates (`opencorvus-overlay` 168/168, `process-supervisor` 24/24, `project-index` 5/5 = **197/197 tests**, **0 Clippy warnings**, **0 `#[allow(`**) |
| Wave 135 | Overlay `CP` (19 fixes + 8 strict `0/0/0` splits + 4 owned Knip cleanups, 44 files) | `4d41a8e66` | `overlay typecheck` 0 errors, `check:css-tokens` 15,113 refs / 288 tokens 0 violations, strict `0 / 0 / 0` cycles across 957 modules (0 child-to-parent edges), `round25-cp-services.test.ts` 11/11 (pure non-UI), all 8 parents `<= 589` LOC |
| Wave 136 | Test tree `CQ` (22→0 target diags, 20→0 `any`, Rule III/IV, 17 Knip files, 37 files) | `e7e9309d9` | Programmatic `tsc --noEmit` 0 allowlist diags & 0 `AnyKeyword`, `check:dead-code` exit 0, 6 non-UI backend/plugin suites 40/40 (455 expects), 1 pure-UI Overlay test deleted (`harness-round10-ui-contracts.test.ts`), 0 UI tests executed |
| Wave 137 | Full `HEAD` snapshot gates, dual production builds, 18-shot visible Chromium manual visual audit, ledger/indexes & push | *(this commit)* | `turbo typecheck` 9/9 + `sdk-imports` + `ai-runtime` + `database-migrations` (v31) + `expert-squad-types`, `api:routes-check` (70 files / 14 streams), `docs:check` (483 ops / 29 groups), `module-topology` (`0/0` cycles), `package-topology`, `sync-version` (`0.3.12`), `website-boundary` (86 decls / 0 changed), `check:css-tokens`, `check:dead-code`, `overlay build:vite` + `web astro build` (398 HTML pages), 18-shot visible headed Chromium (`headless: false`, `1440×900`, EN Dark + ZH Light) manual inspection (`0` console/page/HTTP errors) |

### Visible Headed Chromium Manual Visual Verification (`1440×900`, `headless: false`, `0` Errors)
- **EN Dark (`en-US`, dark theme)**: Active session + `OverlayComposer` (`01`), `QuickOpenDialog` (`02`), `Mission Skills` (`04`), `GlobalPreferencesSection` active edit mode (`05`), `Squad Market` 117 bundled squads (`06`), `SessionForkLineagePill` fork `#1` (`11`), `MCP Connections` + `McpConnectionForm` (`12`), Right Dock launcher (`15`), Right Dock `Review` / `ChangesPanel` (`17`).
- **ZH Light (`zh-CN`, light theme)**: Active session + `OverlayComposer` (`07`), `QuickOpenDialog` (`10`), `多步任务技能` (`08`), `记忆与上下文 / 个人偏好` (`09`), `SessionForkLineagePill` 分支 `#2` (`13`), `MCP 连接` + 新增表单 (`14`), 右侧停靠栏 (`16`), 右侧 `审阅 / ChangesPanel` 实时 Git 差异 (`18`).
- Every screenshot was inspected directly via `read_file` with 0 console errors, 0 page errors, 0 layout/clipping/localization defects.

