# 2026-12-29 Real-Machine Harness Audit R34: CLI PR/Serve/Attach Diagnostics and Remaining Clean Strict-Query Routes

## Recall

- **User Original Request**:
  - 继续实机测试 opencorvus harness 中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化。
- **Acceptance Criteria**:
  1. Perform real-machine probes against a fresh isolated OpenCorvus server (`127.0.0.1:18954`) backed by a strict streaming mock Large Language Model (LLM) server (`127.0.0.1:18964`, enforcing `stream: true` and `nonStreamingCount === 0`) and interactive visible headed Chromium Web User Interface (UI) checks (`headless: false`, Windows Node.js Playwright, `1280x720`, `deviceScaleFactor: 1`) across active workflows (live streamed Chat, Mission draft, Missions board, Artifact Space, Evolution right dock, populated Usage, Scheduled Tasks + Create modal, and populated Archive in English Light and Simplified Chinese Dark) with manual high-resolution visual screenshot review.
  2. Identify real fragmentation, contradictions, and historical debt strictly within clean files disjoint from concurrent workspace edits.
  3. Fix root causes cleanly under the single-source-of-truth contract (no fallback layers, no shadow states, no synthetic messages, no UI automated tests, no pure negative-assertion tests).
  4. Pass focused positive contract tests, direct regression tests, TypeScript `typecheck`, `check:module-topology`, `check:architecture-index`, `api:routes-check --treeish HEAD`, `render-api-md.ts --check` (with clean `HEAD`-snapshot OpenAPI and bilingual API reference sync), and live re-verification on `18954`/`18964` (`nonStreamingCount === 0`).
  5. Stop isolated daemons, clean up temporary scratch fixtures, backfill the Delivery Ledger, update `specs/README.md` and `specs/records/2026-12/README.md`, create exact-path Git commits without mixing unrelated dirty files, merge `origin/main`, and push through `.husky/pre-push`.
- **Hard Constraints (`AGENTS.md`)**:
  - Single source of truth; no fallbacks, compat layers, dual reads/writes, or hidden/synthetic messages.
  - All LLM interactions strictly streaming (`nonStreamingCount === 0`).
  - Only focused positive contract tests; zero pure negative-assertion tests; zero UI automated tests.
  - Never modify or stage unrelated dirty files from concurrent workspace tasks; no `git reset`, `git clean`, whole-repo restore, rebase, force push, or `--no-verify`.
  - Write full name and meaning on first use of every abbreviation.
- **Files Read & Live Evidence Collected**:
  - Static baselines: `check:dead-code` (knip) `0` issues, `check:css-tokens` ok (`15675 references`, `138 stylesheets`, `996 TS/TSX files`), `check:i18n` ok (`2 locales, 6101 keys`), `check:architecture-index` ok (`21 docs, 100 targets`), `check:control-lease-owners` ok (`21 owners, 23 sites`).
  - Live HTTP and Command-Line Interface (CLI) probes (`r34-deep-audit.mjs`, `r34-deep-audit-part2.mjs`, handler `TypeError` probe, and duplicate `--dir` probe) against `18954`/`18964`: `totalRequests=18, streamingCount=18, nonStreamingCount=0`.
  - Interactive visible headed Chromium Web UI audit (`r34-ui-active-audit.mjs` + `r34-ui-active-audit-part2.mjs`): **13 high-resolution PNG screenshots** manually inspected via `read_file` across active streamed Chat, Mission draft, Missions board, Artifact Space, Evolution right dock, populated Usage, Scheduled Tasks + Create modal, and populated Archive in English Light and Simplified Chinese Dark with `pageErrors: []`, `consoleErrors: []`, `apiFailures: []`.
  - Clean source files read:
    - `packages/opencorvus/src/cli/cmd/pr.ts`
    - `packages/opencorvus/src/cli/cmd/attach-options.ts`
    - `packages/opencorvus/src/cli/cmd/attach.ts`
    - `packages/opencorvus/src/cli/cmd/serve.ts`
    - `packages/opencorvus/src/cli/cmd/serve-impl.ts`
    - `packages/opencorvus/src/server/managed-server-lifecycle.ts`
    - `packages/opencorvus/src/cli/cmd/debug/work-artifact.ts`
    - `packages/opencorvus/src/cli/cmd/session-history.ts`
    - `packages/opencorvus/src/cli/cmd/models.ts`
    - `packages/opencorvus/src/server/routes/skill.ts`
    - `packages/opencorvus/src/server/routes/global.ts`
    - `packages/opencorvus/src/server/routes/global-conversations.ts`
    - `packages/opencorvus/src/server/routes/app.ts`
    - `packages/opencorvus/src/quicknote/routes.ts`
    - `packages/opencorvus/src/server/routes/mission-skill.ts`
    - `packages/opencorvus/src/server/routes/mission-drafts.ts`
  - **Excluded Dirty Files (Owned by Concurrent Workspace Tasks — Must Not Touch)**:
    - `packages/channel-runtime/src/adapters/matrix.ts`
    - `packages/opencorvus/src/server/routes/experimental.ts` (`GET /experimental/tool/ids` explicitly excluded while dirty)
    - `packages/opencorvus/src/server/routes/vcs.ts`
    - `packages/overlay/src/i18n/en-US.json`
    - `packages/overlay/src/i18n/zh-CN.json`
    - `.json`

---

## Root-Cause Analysis & Horizontal Audit

### R34-01: `opencorvus pr <number>` Accepts `NaN`, `0`, Negative, and Float PR Numbers and Hangs Invoking `gh pr view`

1. **Observable Phenomena (Live on `18954` in `proj-a`)**:
   - `opencorvus pr abc` printed `Checking pull request #NaN…` and hung until killed (`25s+`, `code: null`) while invoking `gh pr view NaN`.
   - `opencorvus pr 0` printed `Checking pull request #0…` and hung until killed (`25s+`, `code: null`) while invoking `gh pr view 0`.
   - `opencorvus pr -5` and `opencorvus pr 1.5` printed `Checking pull request #-5…` / `#1.5…` and invoked `gh pr view -5` / `gh pr view 1.5` before failing.
2. **Root Cause**:
   - `packages/opencorvus/src/cli/cmd/pr.ts` configured `.positional("number", { type: "number", demandOption: true })` without strict positive-integer validation. Yargs coerces non-numeric strings to `NaN` and passes `0`, negative numbers, and decimals directly into the handler (`gh pr view ${id}` and `branch = "pr/" + id`).
3. **Fix**:
   - Export `parsePrNumber(raw: unknown): number` in `packages/opencorvus/src/cli/cmd/pr.ts`, delegating to `parseCliPositiveInt(raw, "number")` (rejecting `NaN`, `0`, negatives, decimals, blanks, and non-decimal strings with `CliValidationTypeError`).
   - Switch `.positional("number", ...)` to `type: "string"` with `coerce: parsePrNumber` so invalid PR numbers fail immediately with a direct validation error before Git or `gh` is invoked.

### R34-02: Handler-Invoked CLI Validation Helpers Crash With Raw `"Unexpected error. See the log at ..."` Banner

1. **Observable Phenomena (Live on `18954`)**:
   - `OPENCORVUS_URL=not-a-valid-url opencorvus ledger list` exited `1` with `Error: Unexpected error. See the log at ...\n--attach / --url requires a valid HTTP(S) server address`.
   - `opencorvus serve --parent-pid abc --parent-process-instance-id inst-1` and `--parent-pid -5` exited `1` with `Error: Unexpected error. See the log at ...\nManaged serve requires a positive safe-integer --parent-pid`.
   - `opencorvus serve --parent-pid 1234 --parent-process-instance-id inst-1 --watchdog-interval-ms abc` exited `1` with `Error: Unexpected error. See the log at ...\n--watchdog-interval-ms requires a positive integer up to 2147483647`.
   - `opencorvus debug work-artifact-lifecycle` exited `1` with `Error: Unexpected error. See the log at ...\nPackaged Work Artifact acceptance is available only to the isolated release checker`.
2. **Root Cause & Horizontal Audit**:
   - `packages/opencorvus/src/cli/cmd/attach-options.ts` threw plain `new TypeError(...)` across all shared option validators (`parseCliPageLimit`, `coerceSingleChoice`, `coerceSingleString`, `parseCliBooleanLiteral`, `parseCliPositiveInt`, `parseCliCursorTimestamp`, `serverAddress`). When invoked inside yargs `.coerce()`, yargs wrapped them as `YError`; when invoked inside command handlers (`attachBaseUrl` validating `OPENCORVUS_URL`, `serve-impl.ts` validating `--watchdog-interval-ms` / `--startup-receipt` / `--parent-process-instance-id`), `FormatError` in `cli/error.ts` only matches `CliValidationTypeError`, falling through to the unexpected-crash banner and writing a crash log.
   - `packages/opencorvus/src/cli/cmd/serve-impl.ts` (`managedLifecycleInput`) called `ManagedServerLifecycle.parentInput(...)`, which throws plain `new Error(...)`, without converting its validation errors into `CliValidationTypeError`. (Keeping this check inside `handleServeCommandInner` is essential so `publishStartupFailure` still publishes the terminal `outcome: "failed"` startup receipt for supervisor launchers!)
   - `packages/opencorvus/src/cli/cmd/serve.ts` omitted `requiresArg: true` on `--startup-receipt`, `--startup-occurrence`, `--parent-pid`, `--parent-process-instance-id`, and `--watchdog-interval-ms`.
   - `packages/opencorvus/src/cli/cmd/debug/work-artifact.ts` threw plain `new Error(...)` instead of `CliInputError`.
   - `packages/opencorvus/src/cli/cmd/session-history.ts` (`targetDirectory`) and `packages/opencorvus/src/cli/cmd/models.ts` threw plain `new TypeError(...)` inside handlers for repeated `--dir`.
3. **Fix**:
   - Update `attach-options.ts` to throw `CliValidationTypeError` (which extends `TypeError` with `name = "TypeError"`, preserving 100% compatibility with existing `TypeError` assertions while eliminating crash banners).
   - Update `serve.ts` to add `requiresArg: true` on the five managed/receipt options.
   - Update `serve-impl.ts` (`managedLifecycleInput`) to convert `ManagedServerLifecycle.parentInput(...)` validation failures into `CliValidationTypeError` (preserving the exact message strings and `publishStartupFailure` terminal receipt flow).
   - Update `debug/work-artifact.ts` to throw `CliInputError`, and `session-history.ts` / `models.ts` to throw `CliValidationTypeError` for repeated `--dir`.

### R34-03: Remaining Clean Zero-Parameter HTTP Routes Silently Ignore Unknown Query Keys

1. **Observable Phenomena (Live on `18954`)**:
   - `GET /skill/market?__r34_bogus=1` (`skill.ts:228`) returned `200 OK`, contradicting siblings `GET /skill`, `GET /skill/installed`, and `GET /skill/issues` (`400`).
   - `GET /global/skill/market?__r34_bogus=1` (`global.ts:105`) returned `200 OK`, contradicting sibling `GET /global/skill/market/search` (`400`).
   - `GET /global/agents?__r34_bogus=1` (`global.ts:86`) returned `200 OK`, contradicting project sibling `GET /agent` (`400`).
   - `GET /global/composer-references?__r34_bogus=1` (`global-conversations.ts:264`) returned `200 OK`, contradicting sibling `GET /global/composer-expert-squads` (`400`).
   - `GET /log/files?__r34_bogus=1` (`app.ts:549`), `GET /log/export?__r34_bogus=1` (`app.ts:574`), `GET /path?__r34_bogus=1` (`app.ts:376`), and `GET /lifecycle/:occurrenceID?__r34_bogus=1` (`app.ts:302`) ignored unknown query keys (`200`/`404`), contradicting siblings `GET /log/tail` and `GET /log/read` (`400`).
2. **Root Cause & Fix**:
   - Add `...errors(400)` and `validator("query", HttpEmptyQuery)` to all 8 clean routes across `skill.ts`, `global.ts`, `global-conversations.ts`, and `app.ts`, preserving project-scoped `?directory=` routing on project routes (`/skill/market`, `/path`) while keeping directory-free server/global routes (`/global/agents`, `/global/skill/market`, `/global/composer-references`, `/log/files`, `/log/export`, `/lifecycle/:occurrenceID`) strictly empty-query.
   - Sync `packages/sdk/openapi.json` and bilingual API reference (`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`) strictly from a clean `HEAD` snapshot after committing the route fixes.
   - Excluded: `/global/health`, `/doc`, SSE streams (`/event`, `/global/event`, `/work-ledger/events`), and dirty `experimental.ts`.

---

## Implementation Plan (Exact Clean Files)

1. `packages/opencorvus/src/cli/cmd/pr.ts` (`R34-01`)
2. `packages/opencorvus/src/cli/cmd/attach-options.ts` (`R34-02`)
3. `packages/opencorvus/src/cli/cmd/serve.ts` (`R34-02`)
4. `packages/opencorvus/src/cli/cmd/serve-impl.ts` (`R34-02`)
5. `packages/opencorvus/src/cli/cmd/debug/work-artifact.ts` (`R34-02`)
6. `packages/opencorvus/src/cli/cmd/session-history.ts` (`R34-02`)
7. `packages/opencorvus/src/cli/cmd/models.ts` (`R34-02`)
8. `packages/opencorvus/src/server/routes/skill.ts` (`R34-03`)
9. `packages/opencorvus/src/server/routes/global.ts` (`R34-03`)
10. `packages/opencorvus/src/server/routes/global-conversations.ts` (`R34-03`)
11. `packages/opencorvus/src/server/routes/app.ts` (`R34-03`)
12. `packages/opencorvus/test/harness-r34-cli-pr-serve-routes.test.ts` (new focused positive contract test file)
13. `packages/sdk/openapi.json` + bilingual `api.mdx` (clean `HEAD`-snapshot sync for `R34-03`)

## Verification Plan

- Focused positive contract tests: `bun test packages/opencorvus/test/harness-r34-cli-pr-serve-routes.test.ts`
- Direct regression suites: `bun test packages/opencorvus/test/harness-r33-routes-cli-acp.test.ts packages/opencorvus/test/cli/m4-reliability.test.ts packages/opencorvus/test/parent-watchdog-occurrence.test.ts packages/opencorvus/test/server-lifecycle-occurrence.test.ts`
- Static & contract checks:
  - `bun run --cwd packages/opencorvus typecheck`
  - `bun run check:module-topology`
  - `bun run check:architecture-index`
  - `bun run api:routes-check --treeish HEAD`
  - `bun run ./packages/opencorvus/script/docs/render-api-md.ts --check`
- Live re-verification on restarted isolated `18954` + `18964` (`nonStreamingCount === 0`) verifying `R34-01`, `R34-02`, and `R34-03` end-to-end.

## Delivery Ledger

- **Code & Positive Contract Tests**: `9271bdf65` (`fix(harness): validate pr numbers, direct CLI validation diagnostics, and strict empty-query routes (R34-01..R34-03)`) — 12 files (`11` clean source files + `packages/opencorvus/test/harness-r34-cli-pr-serve-routes.test.ts`).
- **OpenAPI & Bilingual API Docs Sync (`HEAD` Snapshot)**: `bce420b58` (`chore(sdk,docs): sync openapi.json and bilingual API reference for R34-03 strict empty-query routes`) — `packages/sdk/openapi.json`, `packages/web/src/content/docs/reference/api.mdx`, `packages/web/src/content/docs/zh-cn/reference/api.mdx` (`+81/-20`).
- **Verified Checks**:
  - `bun test packages/opencorvus/test/harness-r34-cli-pr-serve-routes.test.ts packages/opencorvus/test/harness-r33-routes-cli-acp.test.ts packages/opencorvus/test/parent-watchdog-occurrence.test.ts packages/opencorvus/test/server-lifecycle-occurrence.test.ts` + `bun test --timeout 20000 packages/opencorvus/test/cli/m4-reliability.test.ts` -> **33 pass, 0 fail across 5 files**.
  - `bun run --cwd packages/opencorvus typecheck` -> **0 errors**.
  - `bun run check:module-topology` -> **ok (2163 modules, 0 static cycles, 0 server cycles, 11 clean imports passed)**.
  - `bun run check:architecture-index` -> **ok (21 current documents indexed, 100 local Markdown targets verified)**.
  - `bun run api:routes-check --treeish HEAD` (`treeish:bce420b58d22`) -> **ok (7 rules and route inventory clean across 73 files, 14 streams)**.
  - `bun run ./packages/opencorvus/script/docs/render-api-md.ts --check` -> **docs:check ok (487 ops, 29 groups)**.
  - Live real-machine re-verification on restarted isolated `18954` + strict streaming mock LLM `18964` (`r34-live-verify.mjs`) -> **all `R34-01`, `R34-02`, and `R34-03` contracts verified end-to-end; `llmStats: { totalRequests: 39, streamingCount: 39, nonStreamingCount: 0 }`**.
  - Interactive visible headed Chromium Web UI audit (`headless: false`, Windows Node.js Playwright, `1280x720`) -> **13 high-resolution screenshots manually inspected via `read_file` across active streamed Chat, Mission draft, Missions board, Artifact Space, Evolution right dock, populated Usage, Scheduled Tasks + Create modal, and populated Archive in English Light and Simplified Chinese Dark with `pageErrors: []`, `consoleErrors: []`, `apiFailures: []`**.
  - Cleanup: stopped isolated daemons (`18954` and `18964`), verified zero listening sockets, and removed `scratch/audit-18954`.

