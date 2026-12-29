# Round 31 — Real-Machine Harness Live Audit & Direct Source Optimization Plan

> Date: 2026-12-29  
> Scope: 4-slice real-machine live harness verification (`DM`, `DN`, `DO`, `DP`) inside an explicitly authorized isolated worktree (`D:\myhexin-local\opencorvus-r31-wt`, detached at `a35d3e52f`) + direct root-cause source optimization, positive contract verification, visible headed Chromium bilingual visual audit, clean port to main workspace `D:\myhexin-local\opencorvus` (`main`), push to `origin/main`, and temporary worktree cleanup.

---

## Recall

### 1. User Original Request
> 继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. Hard Constraints & Repository Rules (`AGENTS.md`)
- **Worktree Isolation & Single Push Source (Rule VI)**:
  - Explicit user authorization granted for isolated worktree `D:\myhexin-local\opencorvus-r31-wt` to conduct real-machine probing and direct source optimization.
  - All final commits and pushes MUST execute exclusively from the main workspace `D:\myhexin-local\opencorvus` on `main`, preserving every unrelated peer dirty change untouched.
  - Never use `git reset`, `git clean`, `git rebase`, `git push --force`, or `--no-verify`.
  - After all Round 31 commits are verified ancestors of `origin/main`, cleanly remove `D:\myhexin-local\opencorvus-r31-wt` and temporary `$env:TEMP\oc-r31-*` probe directories.
- **Live Main-Workspace Dirty Fence (DO NOT TOUCH)**:
  - `.json`
  - `packages/channel-runtime/src/adapters/matrix.ts`
  - `packages/opencorvus/src/server/routes/experimental.ts`
  - `packages/opencorvus/src/server/routes/vcs.ts`
  - `packages/overlay/src/i18n/en-US.json`
  - `packages/overlay/src/i18n/zh-CN.json`
  - Delivered `packages/opencorvus/src/storage/migrations/*`, `bun.lock`, `Cargo.toml`, `Cargo.lock`, `patches/*`.
  - Intervening main commit since worktree creation: `bd8a0a953` (`docs(api): restore clean HEAD vcs.stage and experimental.workspace.remove rows in api.mdx`).
- **Architecture & Single Source of Truth (Rule II)**:
  - Fix root causes directly; zero fallbacks, shims, shadow states, dual read/write paths, or workarounds.
  - Preserve existing persisted data without editing delivered migrations (`DM-03` stores immutable keyed-create intent in a reserved server-owned member of the existing session JSON `metadata` column, stripped from public projection/input/fork copy).
- **Testing & UI Delivery (Rules III & IV)**:
  - Non-UI fixes receive focused positive contract tests (`round31-dm-harness.test.ts`, `round31-dn-harness.test.ts`, `round31-dp-cli-harness.test.ts`, `round31-dp-harness.test.ts`, `packages/sdk/js/test/round31-dp-harness.test.ts`, optional pure non-UI service test `packages/overlay/test/round31-do-services.test.ts`). Zero negative-only tests.
  - **ZERO UI automated tests** (no DOM/component/Playwright/snapshot/copy-assertion tests). All Overlay UI fixes MUST be verified via **Node.js visible headed Chromium (`headless: false`, `1440×900`)** against real rebuilt `opencorvus serve` in both **EN Dark (`en-US`, `dark`)** and **ZH Light (`zh-CN`, `light`)** with manual screenshot inspection via `read_file`.
  - Regenerate OpenAPI (`packages/sdk/openapi.json`), JS SDK (`packages/sdk/js/src/gen/*`), bilingual API docs (`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`), and `website-boundary` cleanly after porting to main.

### 3. Live Real-Machine Probe Summary & Verified Evidence
All 4 parallel Astra real-machine probes ran inside `D:\myhexin-local\opencorvus-r31-wt` (leaving `git status --short` completely clean at `a35d3e52f` and freeing ports `18611`–`18614`):

| Slice | Port | Live Harness Scope & Evidence | Confirmed Findings |
|---|---:|---|---|
| **DM** | `18611` | 64 documented method/path pairs, 587 HTTP captures, 95 SSE frames, 2 same-home restarts, SQLite + CLI verification (`Round-31-DM.md`) | **8** (`1 P1, 7 P2`): `DM-01..DM-08` |
| **DN** | `18612` | 120 documented operations on 105 paths, 1,361 logged HTTP requests, 3 server lifetimes, 14/14 restart cursor checks (`Round-31-DN.md`) | **8** (`0 P1, 8 P2`): `DN-01..DN-08` |
| **DO** | `18613` | Visible headed Chromium 159 (`1440×900`, Node.js Playwright) across EN Dark + ZH Light, **264 screenshots**, full workbench/dock/Artifact Space/Missions/Automations/Squads/RSI/Settings/Logs (`Round-31-Slice-DO.md`) + coordinator root-cause trace of worker bundler 500 | **8** (`1 P1, 7 P2`): `DO-01..DO-07` (Overlay) + **`DO-08` (P1)** (`browser-use/runtime-host.ts` missing `conditions: ["source"]` in dev `Bun.build`) |
| **DP** | `18614` | 66 CLI invocations, 19 ACP JSON-RPC stdio calls, live JS SDK (`createOpenCorvusClient`), PTY (`cmd.exe`), Files/Unicode/LSP, Attachments, Artifact Space (`Round-31-DP.md`) | **8** (`2 P1, 6 P2`): `DP-01..DP-08` |
| **Total** | — | **32 confirmed real-machine root-cause defects (`4 P1, 28 P2`)**, **0 dirty-fence overlaps** | All 32 adjudicated for direct Round 31 remediation |

### 4. Master Coordinator Verbatim Spot-Checks & Cross-Slice Convergence
- **Shared Root Cause Confirmed Across `DP-08` & `DN-06`**: `packages/opencorvus/src/server/openapi.ts:511-548` infers `requestBody.required` from child property presence (`!hasRequiredSchemaFields`), whereas `packages/opencorvus/src/server/validator.ts:164-193` tests `schema.safeParse(undefined)` on zero-byte bodies. This simultaneously broke advertised ACP `session/fork`, SDK `session.fork` / `lsp.problems` / `session.config.update` (`DP-08`), and misrepresented `PATCH /config` / `PATCH /global/config` as optional-body (`DN-06`).
- **Verbatim Spot-Checks Completed**:
  - `continuous-goal/projection.ts:44-46, 393-399` (`DM-01` P1): `availableOwner` catches only `owner_unavailable`, letting `owner_forbidden` escape AFTER `SessionInbox.clear` commits in SQLite.
  - `cli/run-error.ts:289-328` (`DP-01` P1): short boolean flag conflict scanning is gated behind `if (scanned.isRun)`, allowing `session delete <id> --no-yes -y` to physically delete a session.
  - `browser-use/runtime-host.ts:70-76` vs `script/build-artifact.ts:95-101` (`DO-08` P1): dev worker `Bun.build({ target: "node" })` omits `conditions: ["source"]` that packaged build uses, causing HTTP 500 `AggregateError: Bundle failed` in clean checkouts/worktrees without prebuilt `packages/util/dist/*.js`.
  - `chat/side-chat-identity.ts:19-22` (`DM-04`), `rsi/operator-policy.ts:17-23, 217-224` (`DN-01`), `quicknote/service.ts:95-110` (`DN-03`), `packages/overlay/src/styles/surfaces/artifact-space.css:961-967` (`DO-07`), and visual inspection of `en-table-after.png`, `zh-browser-request-id.png`, `en-title-only.png`, `zh-editor-find.png`, `en-origin-offer.png`, `en-origin-400.png`.

---

## 100% File-Disjoint Parallel Implementation Plan (Waves 163–166)

All 4 implementation waves execute in parallel inside `D:\myhexin-local\opencorvus-r31-wt` with **zero pairwise file overlap**:

### Wave 163 — Session Engine, Continuous Goal, Harness Streams & Dev Browser Worker (`DM-01..06`, `DN-07`, `DO-08`)
- `packages/opencorvus/src/continuous-goal/projection.ts` (`DM-01`, `DN-07`)
- `packages/opencorvus/src/continuous-goal/store.ts` (`DM-01`)
- `packages/opencorvus/src/server/routes/continuous-goal.ts` (`DN-07`)
- `packages/opencorvus/src/chat/side-chat-identity.ts` (`DM-04` — typed `SideChatIdentityIntegrityError` for malformed stored metadata)
- `packages/opencorvus/src/session/session-model.ts` (`DM-02`, `DM-03`, `DM-04`)
- `packages/opencorvus/src/session/index.ts` (`DM-02`, `DM-03`, `DM-04`)
- `packages/opencorvus/src/session/fork-session.ts` (`DM-06`)
- `packages/opencorvus/src/session/wake-hub.ts` (`DM-05`)
- `packages/opencorvus/src/session/harness-driver.ts` (`DM-05`)
- `packages/opencorvus/src/runtime/harness-protocol.ts` (`DM-05`)
- `packages/opencorvus/src/server/routes/session/events.ts` (`DM-05`)
- `packages/opencorvus/src/browser-use/runtime-host.ts` (`DO-08` — add `conditions: ["source"]` to dev `Bun.build`)
- `packages/opencorvus/test/round31-dm-harness.test.ts` (new positive contract tests for `DM-01..06`, `DN-07`, `DO-08`)

### Wave 164 — Control-Plane Semantics & CLI Validation/Flags (`DN-01,03,04,05,08`, `DP-01,07`)
- `packages/opencorvus/src/rsi/contracts/mutations.ts` (`DN-01`, `DN-05`)
- `packages/opencorvus/src/rsi/operator-policy.ts` (`DN-01`)
- `packages/opencorvus/src/rsi/gateway-daemon.ts` (`DN-05`)
- `packages/opencorvus/src/rsi/operation-store.ts` (`DN-05`)
- `packages/opencorvus/src/quicknote/service.ts` (`DN-03`)
- `packages/opencorvus/src/memory/global-user-memory-facts.ts` (`DN-03`)
- `packages/opencorvus/src/scheduler/automation/commands.ts` (`DN-04`)
- `packages/opencorvus/src/server/error-handler.ts` (`DN-08` + register `["SideChatIdentityIntegrityError", 409]` for `DM-04`)
- `packages/opencorvus/src/server/routes/orchestrator-reads.ts` (`DN-08`)
- `packages/opencorvus/src/task-api/global-task-service.ts` (`DN-08`)
- `packages/opencorvus/src/cli/command-info.ts` (`DP-01`)
- `packages/opencorvus/src/cli/run-error.ts` (`DP-01`)
- `packages/opencorvus/src/cli/cmd/session.ts` (`DP-01`, `DP-07`)
- `packages/opencorvus/src/cli/cmd/serve-impl.ts` (`DP-07`)
- `packages/opencorvus/src/cli/cmd/interactive.ts` (`DP-07`)
- `packages/opencorvus/src/cli/error.ts` (`DP-07`)
- `packages/opencorvus/test/round31-dn-harness.test.ts` (new positive contract tests for `DN-01,03,04,05,08`)
- `packages/opencorvus/test/round31-dp-cli-harness.test.ts` (new positive contract tests for `DP-01,07`)

### Wave 165 — Overlay Web UI Fixes (`DO-01..07`, Zero `i18n/*.json`, Zero UI Automated Tests)
- `packages/overlay/src/components/BrowserPreviewPanel.stage.tsx` (`DO-01`)
- `packages/overlay/src/components/BrowserPreviewPanel.core.ts` (`DO-01`)
- `packages/overlay/src/components/BrowserDockLive.session.ts` (`DO-02`)
- `packages/overlay/src/services/diff.ts` (`DO-03`)
- `packages/overlay/src/utils/top-layer.ts` (`DO-04`)
- `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css` (`DO-04`)
- `packages/overlay/src/components/mission-create-model.tsx` (`DO-05`)
- `packages/overlay/src/components/MissionCreateDialog.tsx` (`DO-05`)
- `packages/overlay/src/components/ui/CodeEditor.tsx` (`DO-06`)
- `packages/overlay/src/styles/surfaces/artifact-space.css` (`DO-07`)
- `packages/overlay/test/round31-do-services.test.ts` (pure non-UI service test for `DO-03` only)

### Wave 166 — HTTP Middleware, Validator/OpenAPI Body-Presence Unification, Route Schemas & JS SDK Builder (`DM-07,08`, `DN-02,06`, `DP-02..06,08`)
- `packages/opencorvus/src/server/http-app.ts` (`DP-03`)
- `packages/opencorvus/src/server/project-route-context.ts` (`DP-03`)
- `packages/opencorvus/src/server/validator.ts` (`DP-08`, `DN-06`)
- `packages/opencorvus/src/server/openapi.ts` (`DM-07`, `DN-02`, `DN-06`, `DP-04`, `DP-06`, `DP-08`)
- `packages/opencorvus/src/server/routes/attachment.ts` (`DP-02`, `DP-03`, `DP-05`)
- `packages/opencorvus/src/server/routes/file.ts` (`DP-03`)
- `packages/opencorvus/src/server/routes/pty.ts` (`DP-03`)
- `packages/opencorvus/src/server/routes/lsp.ts` (`DP-08`)
- `packages/opencorvus/src/server/routes/session/lifecycle.ts` (`DM-07`, `DM-08`, `DP-03`, `DP-08`)
- `packages/opencorvus/src/server/routes/session/query.ts` (`DP-08`)
- `packages/sdk/js/script/build.ts` (`DP-06`)
- `packages/opencorvus/test/round31-dp-harness.test.ts` (new positive contract tests for `DP-02..05,08`, `DM-07,08`, `DN-02,06`)
- `packages/sdk/js/test/round31-dp-harness.test.ts` (new positive contract tests for `DP-04,06,08`)

### Post-Wave Integration, Verification & Main Port
1. In `D:\myhexin-local\opencorvus-r31-wt`:
   - Regenerate OpenAPI & JS SDK (`bun run --cwd packages/sdk/js build` / generator) and rebuild Overlay Vite (`bun run --cwd packages/overlay build:vite`).
   - Run ALL 6 new Round 31 test suites + touched existing test suites, `typecheck`, `check:css-tokens`, `check:module-topology`, `check:control-lease-owners`, `check:dead-code` (Knip), `api:routes-check`, and live `opencorvus serve` verification (including ACP `session/fork` and Isolated Browser opening `https://example.com/`!).
   - Run visible headed Chromium (`headless: false`, `1440×900`, Node.js Playwright) in EN Dark and ZH Light verifying `DO-01`..`DO-08` live and inspect EVERY screenshot via `read_file`.
2. Port verified changes cleanly into main workspace `D:\myhexin-local\opencorvus` (`main`), preserving all 6 unrelated peer dirty files untouched.
3. Regenerate `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/*`, `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`, and `packages/opencorvus/script/website-boundary/**` against committed `HEAD` in main, run focused tests & checks on main, create atomic commits, backfill the Round 31 Delivery Ledger + surgical dual-README bullets, fetch/merge `origin/main` if needed, push to `origin/main` through full `.husky/pre-push`, verify `git merge-base --is-ancestor`, and cleanly remove `D:\myhexin-local\opencorvus-r31-wt` + `$env:TEMP\oc-r31-*`.

---

## Delivery Ledger (Completed & Verified)

| Wave | Scope | Main Workspace Commit | Verification Summary |
|---|---|---|---|
| Plan | Round 31 Recall & Remediation Plan | `e91969a60` | 4-slice real-machine audit adjudicated (`32` confirmed root-cause findings: `4 P1 + 28 P2`, zero dirty-fence overlaps) |
| 164 | `DN-01,03,04,05,08`, `DP-01,07`, `DM-04` 409 map + stale automation test fix | `b3acc8550` | `round31-dn-harness.test.ts` (`7/7`, 291 assertions) + `round31-dp-cli-harness.test.ts` (`3/3`, 318 assertions) + `scheduler-automation-edit-receipt.test.ts` (`1/1`) |
| 163 | `DM-01..06`, `DN-07`, `DO-08` + 2 stale side-chat test fixes | `2fc3d2e56` | `round31-dm-harness.test.ts` (`15/15`, 167 assertions) + `artifact-space-index.test.ts` & `compaction-fork-lifecycle.test.ts` (`2/2`); real dev browser worker `ping` + live Isolated Browser render without `packages/util/dist` |
| 165 | `DO-01..DO-06` Overlay Web UI fixes + `DO-03` pure service test (`DO-07` already landed in `41de29134`) | `63f4cb5d0` | `packages/overlay/test/round31-do-services.test.ts` (`6/6`, 16 assertions), `packages/overlay typecheck` (exit `0`), `build:vite` (exit `0`), visible headed Chromium (`headless: false`, `1440×900`) bilingual EN Dark + ZH Light manual screenshot audit across `DO-01..DO-08` (all verified visually, zero UI automated tests) |
| 166 | `DM-07,08`, `DN-02,06`, `DP-02,04,05,06,08` (`DP-03` outer routing & `lsp`/`fork` optional body already on `main` via `996fc3578`/`949b4786f`) | `f38ef657a` | `round31-dp-harness.test.ts` (`8/8`, 116 assertions, incl. real ACP `session/fork`), `packages/sdk/js/test/round31-dp-harness.test.ts` (`3/3`, 8 assertions) |
| DP-03 | Pre-write `Instance.ensureRegistered()` on `attachment.ts`, `file.ts`, `pty.ts` (closing cold-project 500 gap after `949b4786f`) | `5a437875d` | Re-verified `round31-dp-harness.test.ts` (`8/8`, 116 assertions) + `tsc --noEmit` (exit `0`) on pure committed `HEAD` |
| SDK/Docs | Pure `HEAD`-only OpenAPI, JS SDK (`params.gen.ts`, `sdk.gen.ts`, `types.gen.ts`), and bilingual API docs (`en`/`zh-cn`) sync | `a7c752af4` | `packages/sdk/js build` + `docs:api` + `docs:check` (`487 ops, 29 groups`), `packages/sdk/js typecheck` & tests (`3/3`), `api:routes-check`, `module-topology` (`0` cycles), `check:control-lease-owners`, `check:database-migrations`, `check:sdk-imports`, `check:ai-runtime`, `check:dead-code` (Knip `6.57.0`) all exit `0` |
| Ledger | Final Delivery Ledger + surgical dual-README bullets | *(this commit)* | `check:architecture-index` exit `0` |

### Final Pure-`HEAD` Verification Summary
- **Backend & SDK & Overlay Pure Service Tests**: **45 passed, 0 failed, 981 assertions** across all 6 new Round 31 positive contract suites + 3 updated existing tests (`round31-dm-harness.test.ts`, `round31-dn-harness.test.ts`, `round31-dp-cli-harness.test.ts`, `round31-dp-harness.test.ts`, `packages/sdk/js/test/round31-dp-harness.test.ts`, `packages/overlay/test/round31-do-services.test.ts`, `artifact-space-index.test.ts`, `compaction-fork-lifecycle.test.ts`, `scheduler-automation-edit-receipt.test.ts`).
- **Visible Headed Chromium Bilingual Visual Verification (`headless: false`, `1440×900`, Node.js Playwright)**:
  - Verified `DO-01`, `DO-02`, `DO-04`, `DO-05`, `DO-06`, `DO-07` in both **EN Dark** and **ZH Light**, plus `DO-08` live Isolated Browser + DevTools connection (`● Connected`, live rendered page) after `conditions: ["source"]` fix.
  - Visual verification caught and drove the final fix for `DO-04` dynamic `Code -> Preview` iframe mounting (`top-layer.ts` always installs `1px×1px` transparent `aria-hidden` focus guards on expanded workspaces; confirmed `Tab` wraps to first toolbar button `Copy text`/`复制文本`, `Shift+Tab` reverses cleanly, `Escape` removes both guards and restores focus to `Expand`).
- **Static & Architecture Gates**: `api:routes-check`, `module-topology` (`0` static / `0` server cycles across 2,162 modules), `check:control-lease-owners`, `check:database-migrations` (OCV2 v42), `check:sdk-imports`, `check:ai-runtime`, `docs:check` (`487 ops, 29 groups`), `check:dead-code` (Knip `6.57.0`), `tsc --noEmit` across `packages/opencorvus`, `packages/sdk/js`, and `packages/overlay`, and `packages/overlay build:vite` all exited `0`.

