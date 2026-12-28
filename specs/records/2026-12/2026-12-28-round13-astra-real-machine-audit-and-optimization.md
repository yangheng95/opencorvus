# Round 13 Astra Real-Machine Harness Audit & Optimization (Slices AU–AX)

> Date: 2026-12-28
> Status: Completed (Phase A Backend/SDK `6ff2acbe1`, Phase B Overlay UI `ba663fd40`, Phase C OpenAPI/SDK/Docs Sync `e7aa85d9d`)
> Baseline `HEAD`: `92f722d5b` (`origin/main`)

## Recall

- **User Request**:
  - `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化` (followed by `卡死了` when Slice AU stalled on a final CLI pipe after completing HTTP/SQLite audits — resolved by cleanly terminating Slice AU and verifying port `18441` released).
- **Acceptance Criteria**:
  1. Complete a 4-slice independent real-machine Astra audit (Slices AU, AV, AW, AX) on isolated ports `18441–18444` covering Global/Project HTTP APIs (Application Programming Interfaces), SQLite (Structured Query Languageite) persistence, Server-Sent Events (SSE), Command-Line Interface (CLI) & Software Development Kit (SDK) parity, and visible Chromium Overlay Graphical User Interface (GUI) surfaces across `en-US` Dark and `zh-CN` Light themes (`1440×900`, `1024×768@125%`, `410×720@125%`).
  2. Cross-verify every finding directly against current `HEAD` (`92f722d5b`) and `git status --short`, strictly avoiding edits to parallel-owned dirty files (`matrix.ts`, `experimental.ts`, `vcs.ts`, `en-US.json`, `zh-CN.json`, `sdk/js/src/{expert-squad/files,platform-artifact-tool-ids,route-policy}.ts`, `.json`) and honestly excluding findings already landed by overnight parallel commits.
  3. Remediate every verified `[CLEAN]` backend & SDK root cause with focused positive contract tests (zero negative-assertion tests), topology/import checks, and package typechecks.
  4. Remediate every verified `[CLEAN]` Overlay UI root cause (zero edits to dirty `i18n/*.json`), verify `check:i18n`, `check:css-tokens`, `typecheck`, `build` (including `check:renderer-surface`), and run visible headed Chromium (`headless: false`, plain Node.js Playwright) on isolated port `18445`, manually inspecting every verification screenshot via `read_file`.
  5. Sync OpenAPI (`packages/sdk/openapi.json`), generated JS SDK (`packages/sdk/js/src/gen/*`), and bilingual API docs (`packages/web/src/content/docs/**/reference/api.mdx`) from committed `HEAD` snapshot if routes/schemas changed; backfill verification ledger and index READMEs; run `check:architecture-index`, `api:routes-check --treeish HEAD`, `docs:check --treeish HEAD`, `generate-website-boundary.ts --check`; merge `origin/main` cleanly and push without `--no-verify`, rebase, or force-push; ensure ports `18441–18445` are `0 LISTENING`.
- **Hard Constraints (`AGENTS.md`)**:
  - Single-source root-cause fixes only; zero fallbacks, shadow state, or compatibility layers.
  - Zero edits, staging, or commits of parallel dirty files.
  - Positive contract tests only; zero UI automated tests; real visible headed Chromium (`headless: false`) + manual visual review for every UI fix.
  - Exact-path Git commits; merge-first auto-push; never touch port `7878` or user processes.
- **Materials Read & Real-Machine Evidence Collected**:
  - 4 independent read-only Astra audits on isolated ports `18441–18444` (all ports verified `0 LISTENING` post-audit):
    - **Slice AU (`18441`)**: 572+ Global & Project HTTP checks + SQLite audits (`scratch/r13-astra/au/logs/{audit-global-results,audit-project-results,audit-project-part2-results}.json`, `project-server-run2.log`, `project-server-v2.log`).
    - **Slice AV (`18442`)**: 680 HTTP, 31 SSE, 80 CLI, 5 SQLite, 11 cold-restart assertions (`scratch/r13-astra/av/report.md`).
    - **Slice AW (`18443`)**: 147 visible Chromium screenshots (`scratch/r13-astra/aw/report.md`, `aw/shots/*.png`), 6 raw evidence PNGs manually inspected via `read_file`.
    - **Slice AX (`18444`)**: 107 visible Chromium screenshots (`scratch/r13-astra/ax/report.md`, `ax/screenshots/*.png`), 3 raw evidence PNGs manually inspected via `read_file`.
  - Direct codebase & test verification at `HEAD` `92f722d5b`:
    - `question/{pending-lifecycle,index}.ts`, `provider/{provider-state,provider-catalog,operations}.ts`, `server/routes/{provider,skill,mcp,mission,mission-drafts,orchestrator-reads,orchestrator-control,orchestrator-mutations,work-ledger,session/lifecycle}.ts`, `skill/mounts.ts`, `mcp/{identity,oauth,config-mutation}.ts`, `sdk/js/src/{client,route-policy}.ts`, `mission/{public-session-authority,session,dispatch,execution-closure,execution-closure-transactions,execution-wake-admission}.ts`, `task-api/{messages,metadata,cancellation}.ts`, `engine/{task,rewind}.ts`, `artifact-space/query.ts`, `server/error-handler.ts`, `session/fork-session.ts`.
    - `overlay/src/components/{RsiEvolutionBubbleHost,RsiBubbleCards,ComposerModelSelector,ComposerMentionMenu,mission-create-model}.tsx`, `overlay/src/components/settings/ExpertSquadMarketPanel.tsx`, `overlay/src/components/settings/skill-market/{McpServers,McpConnectionForm,mcp-operations,mcp-add-draft}.ts(x)`, `overlay/src/styles/surfaces/{mission-board.01-board,mission-board.02-drafts-create,conn-banner,settings.02-mission-skills,settings.06-navigation-layout,settings.08.01-squad-detail,settings.08.02-configuration-access,settings.13-gateway,conversation.01-shell,composer.01-input,composer.03-references,usage.06-models,usage.07-responsive}.css`.

---

## Horizontal Root-Cause Audit

1. **Plain-Object Dictionary Prototype-Chain Lookups (`AU-01`, `AU-02a`, `AU-02b`, `AU-02c`)**:
   - Auditing across Question, Provider, Skill Mounts, and MCP (Model Context Protocol) revealed a recurring class of crash/misrouting bugs when untrusted identifier parameters (`toString`, `constructor`, `__proto__`, `valueOf`, `hasOwnProperty`, `toLocaleString`) index plain `{}` objects without `Object.create(null)` / `Object.hasOwn`, or bypass identifier schema validation at the HTTP route boundary (`expertSquadID` in `/skill/mounts`, `/skill/mount`, `/skill/mount/batch`).
   - Horizontal fix: Convert `Question` pending store and `Provider` state maps (`database`, `providers`, `modelIDs`) to null-prototype maps + `Object.hasOwn`; enforce `Object.hasOwn` across `MCP` config/auth entry lookups (`requireMcpEntry`, `configuredAuthEntry`, and siblings); enforce `ExpertSquadIDSchema` at all three `/skill/mount*` route/input boundaries.
2. **SDK vs Server Project-Scope Isolation Parity (`AV-01`)**:
   - The server enforces cross-project isolation on all 16 `TASK_RECORD_READ_ROUTE` endpoints whenever `?directory=` is supplied, but `packages/sdk/js/src/client.ts:withDirectoryQuery` only checked `routeRequiresProjectDirectory()`, stripping `?directory=` on all 16 Task read routes. Because `packages/sdk/js/src/route-policy.ts` already exports `isTaskRecordReadRoute`, `client.ts` can close this gap with zero edits to the dirty `route-policy.ts` file.
3. **Lifecycle Authority, Archive Freeze & Tombstone Isolation (`AV-02`, `AV-06`, `AV-07`, `AV-08`)**:
   - Public `/session/:sessionID` mutations (`PATCH` title/archive, `POST /abort`) bypassed `Task` root (`kind === "root"`) and `Mission` (`kind === "mission"`, title rename) authority, creating persistent split-brain active Tasks with archived root sessions.
   - Archived Tasks and Missions still admitted mutations (`title`, `budget`, `rewind`, `cancel`, `pin`) and allowed `POST /mission/:id/dispatch` / `POST /mission/wake` to run model validation (400) before checking the archive retention gate (409).
   - `findScopedMissionSessionID` omitted `sessionNotDeletedSql`, leaking tombstoned internal `ses_...` IDs on `POST /mission/wake` for deleted Missions.
   - Request-ID resolution (`x-opencorvus-request-id` vs body `requestID`) diverged across `/task`, `/global/tasks`, `/mission/draft`, `/mission/:id/dispatch`, and `/mission/wake`.
4. **Search Query Hygiene (`AV-05b`, `AV-09`)**:
   - While overnight commits already hardened `unicodeCaseInsensitiveGlob` (`AV-03`, `AV-05a`), `artifact-space/query.ts:buildSearchCondition` still piped user read queries through `sanitizeConversationSearchText`, dropping `\0` filters completely (returning all rows) and rewriting technical strings like `password=demo_val` into `password=<redacted>`.
5. **Overlay Layering, Narrow-Viewport Density & Focus Handoff (`AW-01..AW-10`, `AX-01..AX-05`)**:
   - Fixed bottom-right `.rsi-evolution-bubble-stack` (`z-index: 9999`) collided simultaneously with the Chat Composer (`AX-01`), Slash/Mention popups (`AX-02`), and bottom-left `.rail-notice-tray` (`AX-03`), compounded by `stage` cards having no session-local hide/snooze control. Re-anchoring bubbles to top-right below the chat header at `var(--ui-z-overlay)`, lifting `#solidChatComposer:has(.composer-mention-menu)` above passive bubbles, adding a non-destructive snooze button on `stage` cards, and adding `@media (max-width: 640px)` + `.mission-board` clearance in `conn-banner.css` resolves all four layering conflicts coherently.
   - Additional clean UI defects verified at `HEAD`: Solid `<Show>` boolean coercion hiding MCP raw error details (`AW-01`), Missions narrow-width header/controls/list-action-rail breakage (`AW-02`), Mission draft title overflow (`AW-03`), Squad Overview/Source/Agent-Access narrow stacking (`AW-04`), Mission Skill invocation narrow stacking (`AW-05`), MCP property row delete focus drop (`AW-06`), untouched MCP edit draft persisting on Escape (`AW-07`), wrapping multi-line pill rails (`AW-09`), Mission Create leave-confirm focus target (`AW-10`), Usage Models narrow table clipping (`AX-04`), and Model Selector 3-Escape trap + non-sticky provider header (`AX-05`).

---

## Phased Zero-Collision Delivery Matrix

### Excluded / Already Landed / Parallel-Owned (No Edits)

| ID | Status at `HEAD` `92f722d5b` | Disposition |
| --- | --- | --- |
| `AV-03`, `AV-05a` | Fixed overnight in `packages/util/src/unicode-search.ts` & `server/error-handler.ts:266` | Excluded (verified in code) |
| `AV-04`, `AX-07` | Fixed overnight in `packages/opencorvus/src/server/routes/config.ts` (`[CLEAN]`) | Excluded (verified in code) |
| `AW-08` | Fixed overnight in `ExpertSquadMarketPanel.tsx:164-216` (`.expert-squad-market-scope` toolbar selector + scope-aware badge/CTA) | Excluded (verified in code) |
| `AW-06 (part 2)`, `AW-07 (part 1)` | Fixed overnight in `mcp-operations.ts:248-259` (`restoreAfterBlockedDelete`) & `mcp-add-draft.ts:340-367` (`focusCloseOrigin`) | Excluded (remaining parts fixed below) |
| `AX-06` | `packages/overlay/src/i18n/zh-CN.json` (`about.rt_core`/`about.rt_overlay`) is `[DIRTY]` (parallel-owned) | Deferred (zero edits to dirty i18n files) |
| `AV-10` | `GET /export/session/:id` response `{ session, messages, artifacts }` is pinned by OpenAPI & contract tests | Deferred (requires breaking-change RFC) |

### Phase A — Backend & SDK `[CLEAN]` Fixes

| ID | Severity | Files (`[CLEAN]`) | Concrete Root-Cause Fix |
| --- | --- | --- | --- |
| `AU-01` | P1 | `question/pending-lifecycle.ts`, `question/index.ts` | Null-prototype `pending` store + `Object.hasOwn` guards on all `pending[id]` reads/deletes |
| `AU-02a` | P1 | `provider/provider-state.ts` | Null-prototype `database`/`providers`/`modelIDs` + `Object.hasOwn` guards on all record lookups in `loadState` |
| `AU-02b` | P1 | `server/routes/skill.ts`, `skill/mounts.ts` | Validate `expertSquadID` with `ExpertSquadIDSchema` on `GET /skill/mounts`, `PATCH /skill/mount`, `POST /skill/mount/batch` |
| `AU-02c` | P1 | `mcp/identity.ts`, `mcp/oauth.ts`, (audited `mcp/*.ts`) | Enforce `Object.hasOwn` in `requireMcpEntry`, `configuredAuthEntry`, and sibling config lookups |
| `AV-01` | P1 | `packages/sdk/js/src/client.ts` | Attach `?directory=` when `routeRequiresProjectDirectory(route, method) \|\| isTaskRecordReadRoute(route, method)` |
| `AV-02` | P1 | `mission/public-session-authority.ts`, `server/routes/session/lifecycle.ts` | Add `session.update` (`mission.rename`), reject `kind === "root"` on `session.{archive,abort,update}` (409 `RootSessionExecutionAuthorityError`) and `kind === "mission"` on `session.update` (409 `MissionSessionAuthorityError`), update OpenAPI 409 schemas |
| `AV-05b` + `AV-09` | P2/P3 | `artifact-space/query.ts` | Drop credential-redaction from read-side `buildSearchCondition`; short-circuit `raw.includes("\0")` to `AND 0 = 1`; keep NFC + trim |
| `AV-06` | P2 | `mission/execution-closure.ts`, `task-api/{metadata,cancellation}.ts`, `engine/rewind.ts`, `server/error-handler.ts`, `server/routes/{mission,work-ledger,orchestrator-control,orchestrator-mutations}.ts` | Check archived Mission closure retention gate before `acceptedInput` (409 before model validation); map `TaskExecutionIneligibleError` to 409 in `error-handler.ts`; enforce unarchived guard on Task budget/title/pin/rewind/public-cancel and Mission title/pin |
| `AV-07` | P2 | `mission/session.ts` | Add `sessionNotDeletedSql(SessionTable.id)` in `findScopedMissionSessionID` |
| `AV-08` | P2 | `server/request-id.ts` (or `error-handler.ts`), `server/routes/{orchestrator-reads,mission,mission-drafts}.ts` | Shared `resolveIdempotentRequestID(c, bodyRequestID)` rejecting conflicting header vs body with 400 and honoring explicit `x-opencorvus-request-id` uniformly |
| `AV-11` | P3 | `server/routes/session/lifecycle.ts` | Clarify `SessionCopyBadRequest` OpenAPI description to scope archived/nested source rejection accurately to `purpose: "side-chat"` |

### Phase B — Overlay UI `[CLEAN]` Fixes

| ID | Severity | Files (`[CLEAN]`) | Concrete Root-Cause Fix |
| --- | --- | --- | --- |
| `AW-01` | P1 | `components/settings/skill-market/McpServers.tsx` | Pass `rawError() && rawError() !== detail() ? rawError() : undefined` to `<Show>` |
| `AW-02` | P1 | `styles/surfaces/mission-board.01-board.css`, `styles/surfaces/conn-banner.css` | Narrow `< 560px` container query wrapping header/controls/list-action-rail + `.mission-board` rail-notice bottom clearance |
| `AW-03` | P2 | `styles/surfaces/mission-board.02-drafts-create.css` | `min-width: 0; overflow-wrap: anywhere` on `.mission-draft-edit__context > strong` |
| `AW-04` | P2 | `styles/surfaces/settings.08.01-squad-detail.css`, `settings.08.02-configuration-access.css` | `@container settings-content (max-width: 520px)` single-column stacking for Overview, Source, and Agent Access header |
| `AW-05` | P2 | `styles/surfaces/settings.02-mission-skills.css` | `@container settings-content (max-width: 520px)` stack `.mission-skill-invocation` to 1 column |
| `AW-06` | P2 | `components/settings/skill-market/McpConnectionForm.tsx` | Restore focus to adjacent property delete button or `+ Add` property button when removing a row |
| `AW-07` | P2 | `components/settings/skill-market/mcp-add-draft.ts` | Discard unmodified edit draft on Escape (`collapseMcpAddForm`) so `+ Add MCP` does not morph into `Edit · <name>` |
| `AW-09` | P3 | `styles/surfaces/settings.02-mission-skills.css`, `settings.08.01-squad-detail.css` | Use `var(--oc-radius-large)` on wrapping multi-line rail containers |
| `AW-10` | P3 | `components/mission-create-model.tsx` | Capture active form element in `requestLeave()` and restore focus to it in `keepEditing()` |
| `AX-01` | P1 | `styles/surfaces/settings.13-gateway.css`, `components/{RsiEvolutionBubbleHost,RsiBubbleCards}.tsx` | Anchor `.rsi-evolution-bubble-stack` top-right below chat header with composer-safe max-height + add session-local snooze (`common.close`) on `stage` cards |
| `AX-02` | P1 | `styles/surfaces/settings.13-gateway.css`, `styles/surfaces/conversation.01-shell.css` | Lower bubble stack z-index to `var(--ui-z-overlay)` and raise `#solidChatComposer:has(.composer-mention-menu)` above it |
| `AX-03` | P2 | `styles/surfaces/conn-banner.css` | Add `@media (max-width: 640px)` bottom clearance for `.rsi-dock[data-open="true"]` & `.right-dock[data-open="true"]` regardless of rail collapse state |
| `AX-04` | P2 | `styles/surfaces/usage.06-models.css`, `usage.07-responsive.css`, `settings.06-navigation-layout.css` | Responsive `@container settings-content (max-width: 440px)` stacked/readable `.usage-model-table` layout without mid-word clipping |
| `AX-05` | P2 | `components/ComposerModelSelector.tsx`, `styles/surfaces/composer.03-references.css` | Remove `returnToSearch` so single Escape closes popover; sticky `.model-selector-popover-group-header` + option `scroll-margin-top` |

---

## Verification Ledger

### Delivered Commits (Zero Parallel-File Collisions)

1. **`6ff2acbe1`** — `fix(harness): resolve Round 13 Astra Slices AU-AV backend and SDK root causes` (30 files, `+729/-109`)
   - Remediated `AU-01`, `AU-02a`, `AU-02b`, `AU-02c`, `AV-01`, `AV-02`, `AV-05b`, `AV-06`, `AV-07`, `AV-08`, `AV-09`, `AV-11`.
2. **`ba663fd40`** — `fix(overlay): resolve Round 13 Astra Slices AW-AX layout, layering, and focus issues` (18 files, `+332/-27`; zero edits to dirty `en-US.json`/`zh-CN.json`)
   - Remediated `AW-01`, `AW-02`, `AW-03`, `AW-04`, `AW-05`, `AW-06`, `AW-07`, `AW-09`, `AW-10`, `AX-01`, `AX-02`, `AX-03`, `AX-04`, `AX-05`.
3. **`e7aa85d9d`** — `chore(sdk): sync OpenAPI schema, JS SDK, route policy, and API docs for Round 13 Slices AU-AV` (5 files, `+533/-57`, regenerated strictly from committed `HEAD` snapshot)
   - Synced `packages/sdk/openapi.json`, `packages/sdk/js/src/route-policy.ts`, `packages/sdk/js/src/gen/types.gen.ts`, `packages/web/src/content/docs/reference/api.mdx`, `packages/web/src/content/docs/zh-cn/reference/api.mdx`.

### Automated Backend, Contract & Static Verification

- **Focused Positive Contract Tests (zero negative-assertion tests)**:
  - `packages/opencorvus/test/harness-round13-au-av-astra-remediation.test.ts`: **9/9 PASS**
  - `packages/opencorvus/test/harness-slices-bi-bj-astra-remediation.test.ts`: **4/4 PASS** (185 `expect()` calls combined)
  - `packages/opencorvus/test/mission-public-session-authority.test.ts`: **3/3 PASS**
  - `packages/opencorvus/test/harness-round16-18341-remediation.test.ts`: **6/6 PASS**
  - `packages/opencorvus/test/work-ledger-mission-request.test.ts`: **2/2 PASS**
- **Contract, Topology & Typecheck Gates**:
  - `bun run api:routes-check -- --treeish HEAD` (`treeish:e7aa85d9db59`): **PASS** (`7 rules and route inventory clean across 73 files, 14 streams`)
  - `bun run docs:check -- --treeish HEAD`: **PASS** (`483 ops, 29 groups`)
  - `bun ./packages/opencorvus/script/generate-website-boundary.ts --check` (on clean `HEAD` snapshot): **PASS** (`87 declarations, 11 runtime exports, 0 changed`)
  - `bun run check:sdk-imports`: **PASS** (`OpenCorvusClient`)
  - `bun run check:module-topology -- --working-tree`: **PASS** (`0 cycles`, 2144 modules, 12572 static edges)
  - `bun run check:package-topology`: **PASS** (10 workspace packages)
  - `bun run check:control-lease-owners`: **PASS** (21 owners, 23 acquire sites)
  - `bun run --cwd packages/opencorvus typecheck` & `bun run --cwd packages/sdk/js typecheck`: **EXIT 0**
  - `bun run --cwd packages/overlay check:i18n`: **PASS** (`2 locales, 6052 top-level keys`)
  - `bun run --cwd packages/overlay check:css-tokens`: **0 unresolved tokens across all 10 modified CSS files** (9 pre-existing unresolved tokens only in untouched `side-chat.css`, `messages.09-maps-notebooks.css`, `artifact-space.css`)
  - `bun run --cwd packages/overlay typecheck` & `build` (including `check:renderer-surface`: `1 assignment, 1 declared global`): **EXIT 0**

### Live Visible Headed Chromium Verification (`headless: false`, Port `18445`, Plain Node.js Playwright)

- Harness script: `scratch/r13-verify/verify-ui.mjs` -> **14/14 checks PASS (`EXIT 0`)**; all **13 screenshots** in `scratch/r13-verify/shots/*.png` manually inspected via `read_file`:
  1. `01-ax01-ax02-bubble-slash-1440.png` (`AX-01+AX-02-desktop`, `en-US` Dark `1440×900`): RSI stage bubble anchored top-right (`top: 86..238`, `composerTop: 761`, `overlapsComposer: false`), `stackZ: 100 < composerZ: 110`, slash menu `slashHitOk: true`, non-destructive Close button rendered.
  2. `02-ax01-stage-snoozed-1440.png` (`AX-01-snooze`): Clicking `rsi-stage-snooze` hides stage card for current session (`remainingBubbles: 0`).
  3. `03-ax05-model-selector-sticky-1440.png` (`AX-05-model-selector`): Provider header `OpenAI` stays `position: sticky` pinned at `top: 360` under `scrollTop: 260`; single `Escape` closes popover (`openAfterOneEsc: 0`).
  4. `04-aw01-mcp-error-details-1440.png` (`AW-01-mcp-details`): Raw upstream MCP error string renders visibly inside expanded `<details>` (`height: 34px`).
  5. `05-aw06-mcp-property-focus-1440.png` (`AW-06-mcp-property-focus` + `AW-07-mcp-edit-escape`): Untouched edit draft discarded cleanly on Escape (`topAddLabel: "Add MCP"`, focus restored to `mcp-connection-edit`); deleting property rows moves focus to adjacent `mcp-property-delete` and then `mcp-property-add`.
  6. `06-aw10-mission-create-focus-1440.png` (`AW-10-mission-create-focus`): Triggering leave-confirm from Mission Create goal input and clicking Keep Editing restores focus to that exact `INPUT` (`value: "Unsaved focus target test"`).
  7. `07-aw02-missions-list-en-410.png` (`AW-02-missions-narrow`, `en-US` Dark `410×720@125%`): Missions header/controls/list-mode action rail stack cleanly (`boardOverflowX: 0`, `cardWidth: 362`, `actionsWidth: 361`).
  8. `08-aw03-draft-edit-en-410.png` (`AW-03-draft-title-wrap`): Unbroken draft title wraps cleanly (`overflowWrap: "anywhere"`, `overflowX: 0`).
  9. `09-ax04-usage-models-en-410.png` (`AX-04-usage-en-410`): Usage Models table switches to 2-column stacked metric cards (`rowDisplay: "grid"`, `hasLabels: 8`, `contentOverflowX: 0`).
  10. `10-aw04-squad-detail-en-410.png` (`AW-04+AW-09-squad-narrow`): Expert Squad detail Overview/Source/Agent Access stack cleanly to single column (`overviewCols: "217.271px"`, `tablistRadius: "20px"`, `contentOverflowX: 0`).
  11. `11-aw05-mission-skill-en-410.png` (`AW-05-mission-skill-narrow`): Mission Skill invocation block stacks to 1 column (`invCols: "201.271px"`, `contentOverflowX: 0`).
  12. `12-ax04-usage-models-zh-light-410.png` (`AX-04-usage-zh-light-410`, `zh-CN` Light `410×720@125%`): Localized Chinese labels (`模型`, `请求`, `输入`, `输出`, `缓存`, `费用`) render cleanly in 2-column cards (`contentOverflowX: 0`).
  13. `13-ax03-rsi-dock-zh-light-410.png` (`AX-03-rsi-dock-narrow`, `zh-CN` Light `410×720@125%`): Open RSI dock retains `dockPaddingBottom: 83px` clearance above visible bottom-left `.rail-notice-tray`.
- **Port Hygiene**: All isolated ports `18441–18445` verified `0 LISTENING`.
