# Round 22 Real-Machine Harness Audit & Optimization Plan (Slices ES–EV, Ports 18401–18405)

## Recall

### User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Hard Constraints (`AGENTS.md`)
- Primary workspace only (`D:\myhexin-local\opencorvus`, branch `main`); no extra branch, worktree, or clone.
- Preserve all unrelated working-tree modifications; **ZERO edits** to baseline watchlisted files (`packages/channel-runtime/src/adapters/matrix.ts`, `packages/opencorvus/src/server/routes/experimental.ts`, `packages/opencorvus/src/server/routes/vcs.ts`, `packages/overlay/src/i18n/en-US.json`, `packages/overlay/src/i18n/zh-CN.json`, `.json`) or files actively modified by concurrent peer tasks.
- Single-source root-cause fixes only (no fallbacks, dual sources, shadow states, or symptom patches); all LLM (Large Language Model) interactions remain strictly streaming.
- Positive contract tests only (zero negative tests asserting "does not happen / not called / absent"; zero UI automated tests).
- Visible headed Chromium (`headless: false`, Node.js Playwright, port `18405`) serving rebuilt `packages/overlay/dist-vite` via isolated `opencorvus serve`, verified across both `en-US` Light and `zh-CN` Dark with manual visual inspection of every verification screenshot.
- Atomic Git commits, clean-`HEAD` derived artifact sync if OpenAPI/SDK/docs change (`api:routes-check -- --treeish HEAD` & `docs:check -- --treeish HEAD`), `check:architecture-index`, merge with `origin/main`, and push through full `.husky/pre-push` (no `--no-verify`).

### Completed Real-Machine Audit Evidence (`0` Repo Edits, `0` Lingering Ports)
All 4 independent read-only Astra real-machine slices ran against isolated `OPENCORVUS_HOME` runtimes built from `ad9c26846` (subsequently triaged against current `HEAD` `4263d08f9` and active working-tree diffs):

1. **Slice `ES` (Port `18401` — HTTP, Project Lifecycle, Files, Attachments, PTY, Browser, WebSocket Transport, QuickNote)**: **9 `[CLEAN]` defects** (`ES-01`–`ES-09`: 3 P1, 6 P2).
2. **Slice `ET` (Port `18402` + Mock SSE Streaming Provider `18493` — Live Streaming, Metering, Rewind, Permissions, Missions, Tasks, Continuous Goals, Cold-Crash Recovery)**: **8 `[CLEAN]` defects** (`ET-01`–`ET-08`: 4 P1, 4 P2).
3. **Slice `EU` (Port `18403` — CLI, ACP JSON-RPC, JS SDK, Automations/Recurrence, Skills, Expert Squads, Config, Channel Ingress, RSI)**: **11 `[CLEAN]` defects** (`EU-01`–`EU-11`: 1 P1, 8 P2, 2 P3).
4. **Slice `EV` (Port `18404` — Visible Chromium Desktop Overlay UI across `en-US` Light / `zh-CN` Dark, `100%`/`125%`/`160%`, `1024×768`/`1280×720`/`1440×900`)**: **8 `[CLEAN]` defects** (`EV-01`–`EV-08`: 3 P1, 3 P2, 2 P3), all visually verified by inspecting the 11 reproduction screenshots.

### Baseline Delta (`ad9c26846..4263d08f9`) & Concurrent Working-Tree Triage
- **Already Fixed on `HEAD`**:
  - `ET-06` Part 1 (`project_memory` `project_id = NULL` on succeeded calls): fixed in `073c8f749` (`llm/api.ts`, `session/llm.ts`, `project-memory-organizer.ts`). Parts 2–3 (failed attempt `session_id` pollution & `global_user_memory` billing as `"session"`) remain active and are fixed in Round 22.
- **Already Fixed in Concurrent Peer Working Tree (Not Touched Here)**:
  - `ES-04` upload half (`file/index.ts` `File.upload` `\0`/path checks), `EU-02` file/pty/import routes (`server/routes/file.ts`, `server/routes/pty.ts`, `cli/cmd/import.ts`).
- **Deferred Due to Active Concurrent Peer Modifications (Zero-Collision Isolation)**:
  - `ES-05` (in-workspace symlink edit contract across `file/index.ts` & `file/replace-plan.ts`, both actively dirty in peer tree).
  - `ES-03` `/log` sibling (`server/routes/app.ts`, actively dirty in peer tree).
  - `ET-04` (parent session archive subagent/permission tree cancellation in `server/routes/session/lifecycle.ts`, actively dirty in peer tree where `retireSessionExecutionRuntimes` is in progress; re-check if peer commits before backend wrap-up).

---

## Root-Cause Remediation Matrix

### Wave 1 — Backend, Runtime, Recovery, Metering, CLI, ACP & Util (`packages/util`, `packages/opencorvus`)
- **ES-01 (P1)**: Remove `"POST /project/current/promote-anonymous"` from `PROJECT_REGISTRATION_ROUTE_KEYS` in `packages/opencorvus/src/server/project-route-context.ts` so `http-app.ts` does not call `Instance.ensureRegistered()` on a lease already disposed by `beforeMove`.
- **ES-02 (P1)**:
  - `packages/opencorvus/src/browser-use/runtime-host.ts`: allocate supervisor disposal budget exceeding `gracefulTerminationMs` (do not consume 4s of a single 5s deadline before supervisor disposal), always clear `this.child` on process exit regardless of `this.disposed`, and classify forced cleanup exit codes as settled once the worker process has exited.
  - `packages/opencorvus/src/browser-use/extension.ts`: remove duplicate `ctx.onDispose(getBrowserUseService.reset)` (keep the `browser-use` `InstanceState` as single disposal owner).
  - `packages/opencorvus/src/runtime/extension-host.ts`: retain only failed extension records and reset `disposal = undefined` when `drain()` rejects so `retryRollbackCleanup()` can converge instead of permanently poisoning the project cache and `POST /shutdown`.
  - `packages/opencorvus/src/config/peers.ts`: back off repeated peer convergence monitor warnings on persistent rollback failures instead of spamming every 250ms.
- **ES-03 (P1)**: Reject lone UTF-16 surrogates (`!name.isWellFormed()`) in `packages/util/src/entry-basename.ts`, `ImplicitProject.PromotionInput` (`packages/opencorvus/src/project/promotion-contracts.ts`), and `Pty.Title` (`packages/opencorvus/src/pty/index.ts`).
- **ES-04 (P2)**: Reject NUL bytes (`\0`) in `Filesystem.resolve` (`packages/opencorvus/src/util/filesystem.ts`) with `InvalidDirectoryError` (HTTP `400`), and pass `resolved` to `stat()` in `assertDirectoryIntegrity` (`packages/opencorvus/src/project/project-identity.ts`).
- **ES-06 (P2)**: Reject trailing path separators (`/[\\/]$/.test(input.file)`) in `assertAllowedFilePath` (`packages/opencorvus/src/file/paths.ts`) so file-targeting routes cannot create malformed trailing-`\` paths or trigger unhandled `ENOENT` HTTP `500` in `File.copy`.
- **ES-07 (P2)**: Reject wildcard media ranges (`type === "*" || subtype === "*"`) in `parseValidMimeType` (`packages/opencorvus/src/storage/attachment-names.ts`), and normalize `*/*` (with optional valid parameters) to `application/octet-stream` in `packages/opencorvus/src/server/routes/attachment.ts` before validation while rejecting partial wildcards (`image/*`, `text/*`) with `400`.
- **ES-08 (P2)**: Percent-decode (rejecting malformed `%` escapes with `400`), collapse duplicate slashes, and strip trailing slashes on `target.pathname` before comparing against `STREAM_SOCKET_PATH` in `packages/opencorvus/src/server/stream-socket.ts`.
- **ES-09 (P2)**: Unify all `/api/v1/notes` CRUD routes (`GET|POST|PATCH|DELETE`) under `PROJECT_PERSISTED_ROUTE_PATTERNS` (`packages/opencorvus/src/server/project-route-context.ts`) and `PersistedProjectContext.currentProject().id` (`packages/opencorvus/src/quicknote/routes.ts`) with consistent OpenAPI `404` responses.
- **ET-01 (P1)**:
  - `packages/opencorvus/src/mission/process-recovery.ts`: release the exclusive `lifecycle` handoff lease immediately after `await receipt.activation` (once `SessionPromptOwner` holds execution ownership) instead of holding and renewing it across `await receipt.completion`.
  - `packages/opencorvus/src/engine/control-lease.ts` + `mission/process-recovery.ts` + `mission/retention.ts`: encode optional process-occurrence liveness into `lifecycle` leases (`owner_occurrence_id` registered via `runtime_process`) and allow immediate superseding when `observeProcessLiveness` proves the owning OS process is `dead_or_reused`.
- **ET-02 (P1)**: Enforce `assertPublicSessionOperationAuthority(session, "session.rewind")`, reject `applyFiles: true` on archived sessions (`ArchivedSessionMutationError`), and fence `applyFiles: true` against live active prompt execution (`BusyError`, retiring idle standby first) in `packages/opencorvus/src/session/rewind.ts` and `packages/opencorvus/src/server/routes/session/messages.ts`.
- **ET-03 (P1)**: Track terminal `priorRestores` matching the final step index per file in `packages/opencorvus/src/session/rewind.ts` and `packages/opencorvus/src/snapshot/checkpoint.ts` so chained rewinds (`v0 -> T1 -> T2 -> rewind(T1) -> T3 -> rewind(T1) -> rewind(userT1)`) verify against the true post-rewind disk image and restore accurately instead of skipping.
- **ET-05 (P2)**: Skip recording `0-token / unknown` `provider_usage_event` rows on errored/aborted steps in `packages/opencorvus/src/llm/api.ts`, and guard `recordStandaloneUnmeasuredAttempt` (`packages/opencorvus/src/usage/unmeasured-attempt.ts`) against inserting duplicate unmeasured rows when a measured usage event already exists for that `(activityID, attemptOrdinal)`.
- **ET-06 (P2)**: Omit `sessionID` from `collectLLMText` `context` (passing `projectID` instead) when `omitSessionAttribution: true` in `packages/opencorvus/src/memory/project-memory-organizer.ts` and `packages/opencorvus/src/memory/organizer-runtime.ts`; pass `projectID` for project-scoped welcome suggestions in `packages/opencorvus/src/memory/welcome/runtime.ts`; always set `usagePurpose: "global-memory"` and `omitSessionAttribution: true` in `packages/opencorvus/src/memory/global-user-memory.ts`.
- **ET-07 (P2)**: In `packages/opencorvus/src/server/routes/permission.ts`, return the authoritative terminal `PermissionAuthority` resolution (`HTTP 200` + `x-opencorvus-permission-disposition`) directly when a retained ledger request is already terminally settled, without requiring a live `session` row via `Plugin.openHarnessPort`.
- **ET-08 (P2)**: Pass `abort` signal through `Snapshot.track()` / `Snapshot.trackRequired()` (`packages/opencorvus/src/snapshot/index.ts`, `packages/opencorvus/src/session/loop-active-turn.ts`), settle idle standby prompt owners cleanly on cancellation (`packages/opencorvus/src/session/prompt/owner-settlement.ts` + `packages/opencorvus/src/session/loop.ts`), and observe `SessionPromptState.activity(sessionID, directory)?.timeUpdated` in `waitForPromptFinishAfterInactivity` (`packages/opencorvus/src/engine/cancellation-scope.ts`).
- **EU-01 & EU-05 (P1/P2)**: Include all CLI safety/network boolean flags (`dry-run`, `keep-config`, `keep-data`, `force`, `apply`, `rebuild-fts`, `import-all`, `mdns`) and command-scoped short aliases (`-c`, `-d`, `-f`) in `packages/opencorvus/src/cli/run-error.ts`; normalize `--no-<flag>=true|false` uniformly for all strict boolean flags and recognize `--no-json=true|false` in `scanCliArgs`.
- **EU-02 & EU-09 (P2)**: Eliminate premature `Instance.ensureRegistered()` before validation/admission in `server/routes/gateway.ts`, `server/routes/panel.ts`, and `server/routes/orchestrator-reads.ts`; pass `persistRegistration: false` in ACP `loadPrimarySurface` (`acp/agent.ts`), `effectiveAcpSelection` (`acp/agent-options.ts`), and CLI `mcp add` (`cli/cmd/mcp.ts`); add non-TTY `InteractionRequired` (exit 3) preflight before `@clack/prompts` and `Instance.provide` in `cli/cmd/mcp.ts`.
- **EU-03 (P2)**: Pass `tzid` to `assertCalendarDate` for `DTSTART`, `RDATE`, and `EXDATE`, and reject `VALUE=DATE` on `EXDATE`/`RDATE` (enforcing RFC 5545 value-type matching with anchored `DATE-TIME` `DTSTART`) in `packages/opencorvus/src/scheduler/recurrence.ts`.
- **EU-04 (P2)**: Add `requiresArg: true` to `url`/`dir`/`format` (`cli/cmd/attach-options.ts`), `pillar`/`query`/`cursor` (`cli/cmd/mission.ts`), `project` (`cli/cmd/stats.ts`), and `cwd` (`cli/cmd/acp.ts`).
- **EU-06 (P2)**: Route `setSessionConfigOption`, `setSessionMode`, and `prompt` errors through `throwACPRequestError` (unwrapping `sdk.config.providers` with `throwOnError: false`), validate `effectiveAcpSelection` on a candidate state before mutating `sessionManager`, and call `parseAcpMcpServersRecord` upfront in `unstable_forkSession` and `resumeSession` (`packages/opencorvus/src/acp/agent.ts`, `packages/opencorvus/src/acp/agent-prompt.ts`).
- **EU-07 (P2)**: Reject lone UTF-16 surrogates in ACP `resource_link`/`image` (`acp/agent-prompt.ts`), `PromptInput` (`session/prompt/schema.ts`), and recursively across config patches in `validateConfigCandidate` (`config/candidate-validation.ts`).
- **EU-10 (P3)**: Replace `z.coerce.number()` with `decimalCursor` and `httpQueryLimit(32, 16)` in `packages/opencorvus/src/channel/ingress/schema.ts`.
- **EU-11 (P3)**: Reject `directory` under `scope=global` (`400 invalid_request`) and throw `NotFoundError` (`404 project_not_found`) for unregistered `directory` in `packages/opencorvus/src/server/routes/rsi.ts`.

### Wave 2 — JS SDK (`packages/sdk/js`)
- **EU-08 (P2)**: Treat blank `?directory=` as unset in `withDirectoryQuery` (`packages/sdk/js/src/client.ts`) so Unicode `headerDirectory` is promoted consistently; use `mergeHeaders` instead of `new Headers(...)` in `createOpenCorvus` (`packages/sdk/js/src/index.ts`); verify/fix `204` empty-body response handling when `Content-Type` is omitted.

### Wave 3 — Desktop Overlay UI (`packages/overlay`)
- **EV-01 (P1)**: Switch `TimelineArtifact` item coloring to CSS custom property `--timeline-item-color` with theme-safe `color-mix` fills (`>= 4.5:1` WCAG AA contrast in Light and Dark), clean `.vis-dot` coloring for point items with no crescent halo, separated background-band labels, and scrollable `min-height: 0` expanded dialog layout (`services/artifact-timeline.ts`, `components/interactive-artifact/TimelineArtifact.tsx`, `styles/surfaces/messages.10-dashboard-timeline-network.css`, `styles/surfaces/messages.09-maps-notebooks.css`).
- **EV-02 (P1)**: Anchor internal `960×540` Reveal slide typography/padding to logical pixels in `PresentationArtifact.css` (eliminating `160%` double-scaling overflow) with `scrollbar-width: thin` fallback.
- **EV-03 (P1)**: Add short-height / high-scale compaction in `styles/surfaces/artifact-space.css` so Artifact Space gallery stays usable alongside RSI Dock and Inspector artifact previews render rows above the fold at `160%`.
- **EV-04 (P2)**: Measure resolved `--right-dock-active-width` token, track badge text updates reactively, and enforce `strip.scrollWidth <= strip.clientWidth` in `components/right-dock/tab-overflow.ts` so active tab `×` never clips.
- **EV-05 (P2)**: Pin horizontal scrollbar inside `.mission-board[data-layout="board"]` (`overflow: hidden` + `.mission-board__lanes { flex: 1 1 0; min-height: 0; overflow-x: auto; overflow-y: hidden; }`) and compact top chrome on short/160% viewports in `styles/surfaces/mission-board.01-board.css`.
- **EV-06 (P2)**: Use scale-aware `em` breakpoints in `.file-editor-language` and compact split/outline chrome in `styles/surfaces/workspace.03b-editor-code.css` so `.file-editor-language-name` never clips to `|` and Markdown split editor keeps usable height at `1280×720@160%`.
- **EV-07 (P3)**: Override expanded `TableArtifact` body to flex column and add top-edge sticky header mask (`box-shadow: 0 -2px 0 var(--surface-satin)`) in `styles/surfaces/messages.07-tables-charts-diff.css` (cleanly avoiding concurrent edits in `messages.06-artifact-shell.css`).
- **EV-08 (P3)**: Compact `.mission-create-form` gap, fieldset padding, and textarea `min-height` on short viewports in `styles/surfaces/mission-board.02-drafts-create.css` so `执行设置` stays visible above the footer at `1280×720@160%`.

---

## Verification Plan
1. **Focused Positive Contract Tests**:
   - `packages/opencorvus/test/harness-round22-18401-remediation.test.ts` covering Waves 1 fixes (`ES-01..ES-04`, `ES-06..ES-09`, `ET-01..ET-03`, `ET-05..ET-08`, `EU-01..EU-07`, `EU-09..EU-11`).
   - `packages/sdk/js/test/round22-eu08-remediation.test.ts` covering Wave 2 (`EU-08`).
2. **Static & Regression Gates**:
   - `packages/opencorvus`: `bun test --timeout 60000` on new + touched subsystem regression tests, `bun run typecheck`, `bun run check:database-migrations`, `bun run check:module-topology`.
   - `packages/sdk/js`: `bun test`, `bun run typecheck`.
   - `packages/overlay`: `bun run check:css-tokens`, `bun run typecheck`, `bun run build`.
3. **Visible Headed Chromium Visual Verification (Port `18405`, `headless: false`, `en-US` Light + `zh-CN` Dark)**:
   - Serve rebuilt `packages/overlay/dist-vite` from isolated `opencorvus serve --hostname 127.0.0.1 --port 18405 --no-mdns` and re-capture every fixed `EV-01`–`EV-08` surface, inspecting every verification PNG manually via `read_file`.
4. **Derived Artifact Sync & Push**:
   - Verify `bun run api:routes-check -- --treeish HEAD` and `bun run docs:check -- --treeish HEAD` (syncing cleanly from committed `HEAD` if OpenAPI/SDK/docs changed), run `bun run check:architecture-index`, merge `origin/main`, and push through full `.husky/pre-push`.

---

## Execution Ledger

### Atomic Commits Delivered on `main` (Primary Workspace `D:\myhexin-local\opencorvus`)
1. `b5f2f384b` — `fix(util,opencorvus): remediate Round 22 Slices ES-EU backend, recovery, metering, rewind, CLI, and ACP defects` (58 files; `ES-01`–`ES-04`, `ES-06`–`ES-09`, `ET-01`–`ET-03`, `ET-05`–`ET-08`, `EU-01`–`EU-07`, `EU-09`–`EU-11`, plus 13-case positive contract suite `packages/opencorvus/test/harness-round22-18401-remediation.test.ts` and `packages/util/test/entry-basename.test.ts`).
2. `3da2ae04b` — `fix(sdk): preserve Unicode directory headers on blank query, null tombstone, and Basic Auth, and normalize 204 empty responses (EU-08)` (6 files; `client.ts`, `index.ts`, `script/build.ts`, `client.gen.ts`, `utils.gen.ts`, plus `packages/sdk/js/test/round22-eu08-remediation.test.ts`).
3. `5eafaa525` — `fix(overlay): remediate Round 22 Slice EV bilingual multi-zoom desktop UI defects (EV-01..EV-08)` (12 files; `artifact-timeline.ts`, `TimelineArtifact.tsx`, `PresentationArtifact.css`, `tab-overflow.ts`, `artifact-space.css`, `messages.07-tables-charts-diff.css`, `messages.09-maps-notebooks.css`, `messages.10-dashboard-timeline-network.css`, `mission-board.01-board.css`, `mission-board.02-drafts-create.css`, `workspace.02-editor-shell.css`, `workspace.03b-editor-code.css`).
4. `bd75d4e3d` — `fix(opencorvus): use static NotFoundError import in permission route for api:routes-check` (1 file).
5. `b8b585eda` — `chore(sdk,docs): sync clean-HEAD OpenAPI, JS SDK, and bilingual API reference for Round 22 (ES-04, ES-09, ET-02, EU-08, EU-10)` (4 files generated from clean `HEAD` snapshot without mixing dirty peer working-tree changes).
6. `00f9f44a9` — `docs(specs): archive Round 22 Astra real-machine audit and optimization record (Slices ES-EV)` (3 files: this spec + `specs/README.md` + `specs/records/2026-12/README.md`).
7. `cee36eb52` — `fix(opencorvus): route ET-01 dead-owner takeover through acquireControlLease for control-lease-owners` (5 files: routes out-of-transaction `isProcessBoundLeaseOwnerDead` through `acquireControlLease({ shouldSupersedeActive })` so `control-lease-owners` passes cleanly with all 21 owners and 23 acquire sites explicitly declared).

### Verified Test & Static Gate Results
- `packages/util`: `bun test test/entry-basename.test.ts` — **33/33 pass (`51 expect()`)**.
- `packages/opencorvus`:
  - `bun test --timeout 60000 test/harness-round22-18401-remediation.test.ts` — **13/13 pass (`71 expect()`)**.
  - `bun test --timeout 60000 test/control-lease-settlement.test.ts test/mission-process-recovery.test.ts` — **22/22 pass (`85 expect()`)**.
  - Combined re-verification after `cee36eb52`: **35/35 pass (`156 expect()`)**.
  - Regression checks: `test/runtime/extension-host.test.ts` (7/7 pass), `test/scheduler-recurrence-contract.test.ts` (4/4 pass), `test/server/project-promotion-error-contracts.test.ts` (6/6 pass).
  - `bun run typecheck` (`tsc --noEmit`) — **0 errors**.
  - `bun run check:control-lease-owners` — **ok** (21 owners, 23 acquire sites, all declared).
  - `bun run check:database-migrations` — **ok** (OCV2 v44, 44 steps, 120 mappings, 292 indexes, 132 FKs).
  - `bun run check:module-topology` — **ok** (2171 modules, 13143 static edges, **0 static/server cycles**, 11 clean imports passed).
  - `bun run api:routes-check -- --treeish HEAD` & `bun run docs:check -- --treeish HEAD` — verified clean on synced `HEAD` (`b8b585eda`).
- `packages/sdk/js`: `bun run typecheck` (**0 errors**) + `bun test test/round22-eu08-remediation.test.ts test/round20-unicode-directory-headers.test.ts test/round16-bo-sdk-body.test.ts` (**10/10 pass, `56 expect()`**).
- `packages/overlay`: `bun run check:css-tokens` (**15,895 refs valid, 0 violations**), `bun run build` (**built cleanly**, `renderer public surface check passed`).

### Visible Headed Chromium Visual Verification (`port 18405`, `headless: false`, `0` Console / Page / HTTP Errors)
All 8 UI defects (`EV-01`–`EV-08`) were re-captured against rebuilt `packages/overlay/dist-vite` served by isolated `opencorvus serve --port 18405` across `zh-CN` Dark (`1280×720 @ 160%`) and `en-US` Light (`1440×900 @ 160%` and `1024×768 @ 100%`), with manual high-resolution `read_file` visual inspection of every screenshot:
- **EV-01 (`TimelineArtifact`)**: `v-ev01-timeline-dark-zh-1280-160.png` (`minContrast = 15.96:1`, `axisClippedPx = -12`, both top/bottom axes inside dialog) & `v2-ev01-timeline-light-en-1440-160.png` (`minContrast = 18.86:1`, zero crescent point halos, zero background label collision).
- **EV-02 (`PresentationArtifact`)**: `v-ev02-presentation-notes-dark-zh-1280-160.png` (`scrollHeight = 540 === clientHeight = 540`, `overflowPx = 0`, all 3 bullets and side speaker notes cleanly visible).
- **EV-03 (`ArtifactSpace`)**: `v-ev03-space-rsi-dark-zh-1280-160.png` (gallery `352px` vs `45px` before; full card visible alongside RSI Dock), `v2-ev03-space-inspector-dark-zh-1280-160.png` (`rendererVisibleHeight = 182px` with document preview heading above fold), `v-ev03-space-table-light-en-1440-160.png` (4 table rows + pagination above fold vs `0` before).
- **EV-04 (`RightDock` Tab Overflow)**: `v-ev04-tab-overflow-dark-zh-1280-160.png` (`clientWidth = 953 === scrollWidth = 953`, `overflowedCount = 1`, active `notes.md` `×` button cleanly unclipped at `-6.4px` inside strip edge).
- **EV-05 (`MissionBoard` Swimlanes)**: `v-ev05-missions-board-dark-zh-1280-160.png` (`firstCardVisibleHeight = 406px` vs `127px` before, card actions visible above fold) & `v-ev05-missions-board-light-en-1024-100.png` (horizontal scrollbar permanently pinned inside `760 <= 768` viewport).
- **EV-06 (Markdown Split + Outline)**: `v2-ev06-notes-split-outline-dark-zh-1280-160.png` (`bodyHeight = 302px` vs `192px` before, `statusScrollOverflow = 0`, `.file-editor-language-name` cleanly hidden with zero `|`/`M` clipping).
- **EV-07 (`TableArtifact` Expanded Sorted + Scrolled)**: `v-ev07-table-sorted-light-en-1024-100.png` (`bodyDisplay = flex`, `borderCollapse = separate`, `thead` sticky at `top: -var(--ui-gap-3xs)`, **0 pixels** of scrolled text bleeding above sticky `<th>`).
- **EV-08 (`MissionCreateDialog`)**: `v-ev08-mission-create-dark-zh-1280-160.png` (`执行设置` with `所属项目` & `工作类型` controls cleanly visible `87px` above dialog footer).

### Explicitly Deferred / Already-Converged Items
- **Already Fixed on `HEAD` prior to Round 22**: `ET-06` Part 1 (`073c8f749`, `project_memory` `project_id` propagation); `ET-08` `cancellation-scope.ts` & `EU-02` `control/message.ts` co-landed cleanly in `4c6bef15b`.
- **Deferred (Zero-Collision Isolation against Active Concurrent Peer Working-Tree Edits)**: `ES-05` (`file/index.ts`, `file/replace-plan.ts`), `ES-03` `/log` (`server/routes/app.ts`), `ET-04` (`server/routes/session/lifecycle.ts`), and `ES-04`/`EU-02` peer-dirty files (`file/index.ts`, `routes/file.ts`, `routes/pty.ts`, `cli/cmd/import.ts`).
- **Port & Cleanup Verification**: `0` lingering TCP listeners across `18401`–`18405` and `18493`; `0` modifications to baseline watchlisted files (`matrix.ts`, `experimental.ts`, `vcs.ts`, `en-US.json`, `zh-CN.json`, `.json`).
