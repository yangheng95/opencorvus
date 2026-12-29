# 2026-12-29 Real-Machine Harness Audit R33: Strict HTTP Route Contracts, CLI User-Input Diagnostics, and ACP Archived-Session Mutation Guard

## Recall

- **User Original Request**:
  - 继续实机测试 opencorvus harness 中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化。
- **Acceptance Criteria**:
  1. Perform real-machine probes against an isolated OpenCorvus server (`127.0.0.1:18952`) backed by a strict streaming mock Large Language Model (LLM) server (`127.0.0.1:18962`, enforcing `stream: true` and `nonStreamingCount === 0`) and interactive visible headed Chromium Web User Interface (UI) checks (`headless: false`, Windows Node.js Playwright, `1280x720`, `deviceScaleFactor: 1`) with manual high-resolution visual screenshot inspection.
  2. Identify real fragmentation, contradictions, and historical debt strictly within clean files disjoint from concurrent workspace edits.
  3. Fix root causes cleanly under the single-source-of-truth contract (no fallback layers, no shadow states, no synthetic messages, no UI automated tests, no pure negative-assertion tests).
  4. Pass focused positive contract tests, direct regression tests, TypeScript `typecheck`, `check:module-topology`, `check:architecture-index`, `check:css-tokens`, `check:i18n`, `api:routes-check --treeish HEAD` (with clean `HEAD`-snapshot `packages/sdk/openapi.json` sync), and live re-verification on `18952`/`18962` (`nonStreamingCount === 0`).
  5. Stop isolated daemons, clean up temporary scratch fixtures, backfill the Delivery Ledger, update `specs/README.md` and `specs/records/2026-12/README.md`, create exact-path Git commits without mixing unrelated dirty files, merge `origin/main`, and push through `.husky/pre-push`.
- **Hard Constraints (`AGENTS.md`)**:
  - Single source of truth; no fallbacks, compat layers, dual reads/writes, or hidden/synthetic messages.
  - All LLM interactions strictly streaming (`nonStreamingCount === 0`).
  - Only focused positive contract tests (validating current correct outputs, states, events, or explicit error contracts); zero pure negative-assertion tests; zero UI automated tests.
  - Never modify or stage unrelated dirty files from concurrent workspace tasks; no `git reset`, `git clean`, whole-repo restore, rebase, force push, or `--no-verify`.
  - Write full name and meaning on first use of every abbreviation.
- **Files Read & Live Evidence Collected**:
  - Static baseline checks (`check:dead-code`, `check:css-tokens`, `check:i18n`, `check:architecture-index`, `check:control-lease-owners`): all green (`0` violations).
  - Live HTTP, Command-Line Interface (CLI), and Agent Client Protocol (ACP) probes (`r33-deep-audit.mjs`, `r33-live-workflows.mjs`, `r33-deep-audit-part2.mjs`, archived-session HTTP matrix, and `auth import` CLI probe) against `18952`/`18962`: `totalRequests=18, streamingCount=18, nonStreamingCount=0`.
  - Interactive visible headed Chromium Web UI audit (`r33-ui-deep-audit.mjs` + `r33-ui-deep-audit-part2.mjs`): **31 high-resolution PNG screenshots** manually inspected via `read_file` across Welcome, Command Palette, Git Review, Settings (`General`, `Appearance`, `Network`, `Code`, `Work`, `Mission Skills`, `Squad Market`, `Installed Expert Squads`, `Providers` + Add dialog, `Skill Library`, `MCP Connections` + Add dialog, `Browser & Desktop`, `Channel` + Edit modal, `Memory & Context`, `Archive`, `About`) in English Light and Simplified Chinese Dark with `pageErrors: []`, `consoleErrors: []`, `apiFailures: []`.
  - Clean source files read:
    - `packages/opencorvus/src/server/routes/gateway.ts`
    - `packages/opencorvus/src/server/routes/orchestrator-mutations.ts`
    - `packages/opencorvus/src/server/routes/session/messages.ts`
    - `packages/opencorvus/src/server/routes/right-sidebar-conversation.ts`
    - `packages/opencorvus/src/server/routes/browser.ts`
    - `packages/opencorvus/src/server/routes/global.ts`
    - `packages/opencorvus/src/server/routes/global-provider-routes.ts`
    - `packages/opencorvus/src/server/routes/provider.ts`
    - `packages/opencorvus/src/cli/cmd/question.ts`
    - `packages/opencorvus/src/cli/cmd/auth.ts`
    - `packages/opencorvus/src/cli/cmd/session-history.ts`
    - `packages/opencorvus/src/acp/agent.ts`
    - `packages/opencorvus/src/acp/agent-prompt.ts`
    - `packages/opencorvus/src/acp/agent-options.ts`
    - `packages/opencorvus/src/acp/session.ts`
    - `packages/opencorvus/src/acp/prompt-response.ts`
    - `packages/opencorvus/src/session/archive-target.ts`
    - `packages/opencorvus/src/mission/public-session-authority.ts`
  - **Excluded Dirty Files (Owned by Parallel Workspace Task — Must Not Touch)**:
    - `packages/opencorvus/src/server/routes/attachment.ts` (noticed `DELETE /attachment/:projectID/:name` missing `HttpEmptyQuery` & `validateEmptyOptionalJsonBody`, explicitly excluded because dirty in shared workspace)
    - `packages/opencorvus/src/server/validator.ts`, `packages/opencorvus/src/server/openapi.ts`, `packages/opencorvus/src/server/error-handler.ts`, `packages/opencorvus/src/cli/error.ts`, `packages/opencorvus/src/cli/cmd/session.ts`, `packages/opencorvus/src/cli/cmd/export.ts`, `packages/opencorvus/src/server/routes/session/lifecycle.ts`, `packages/opencorvus/src/server/routes/session/query.ts`, `packages/overlay/src/i18n/en-US.json`, `packages/overlay/src/i18n/zh-CN.json`, `packages/sdk/js/src/gen/sdk.gen.ts`, etc.

---

## Root-Cause Analysis & Horizontal Audit

### R33-01: Clean HTTP Route Query & Bodyless Mutation Contract Contradictions

1. **Observable Phenomena (Live on `18952`)**:
   - `POST /gateway/channel/slack/message?__r33_bogus=1` returned `200 OK` and executed a real control message despite `gateway.channel.message` declaring `...errors(400)`.
   - `POST /global/projects/anonymous?__r33_bogus=1` and `POST /global/projects/anonymous` with body `{"unexpected":true}` both returned `201 Created`, creating two junk anonymous Git project directories on disk while silently ignoring invalid query parameters and unexpected JSON payloads.
   - `DELETE /goal/:goalID`, `DELETE /session/:sessionID/message/:messageID`, and `DELETE /session/:sessionID/message/:messageID/part/:partID` with non-empty JSON body `{"unexpected":true}` bypassed request validation and fell through to `404 NotFoundError`, contradicting sibling `DELETE` routes (`session.delete`, `pty.remove`, `provider.remove`, `quicknote.delete`, `global.automations.delete`) which reject non-empty bodies with `400`.
   - `GET /provider/:providerID/account-usage?__r33_bogus=1` and `GET /global/providers/:providerID/account-usage?__r33_bogus=1` returned `200 OK` (and their OpenAPI descriptions omit `400` even though live `GET /global/providers/%20%20/account-usage` and `GET /provider/%20%20/account-usage` already return `400` from `validator("param", ...)`), contradicting direct siblings `GET /provider`, `GET /provider/auth`, `GET /global/providers`, and `GET /global/providers/auth`.
2. **Horizontal Audit Across All Clean Route Files**:
   - Audited every clean file in `packages/opencorvus/src/server/routes/`. Identified all clean sibling contradictions:
     - `packages/opencorvus/src/server/routes/gateway.ts`: `POST /channel/:platform/message` lacks `validator("query", HttpEmptyQuery)`.
     - `packages/opencorvus/src/server/routes/orchestrator-mutations.ts`: `DELETE /goal/:goalID` lacks `validateEmptyOptionalJsonBody`.
     - `packages/opencorvus/src/server/routes/session/messages.ts`: `DELETE /:sessionID/message/:messageID` and `DELETE /:sessionID/message/:messageID/part/:partID` lack `validateEmptyOptionalJsonBody`.
     - `packages/opencorvus/src/server/routes/right-sidebar-conversation.ts`: `DELETE /session/:sessionID` (mounted for both `/coding/chat` and `/coding/work`) lacks `validateEmptyOptionalJsonBody`, contradicting `DELETE /session/:sessionID` in `session/lifecycle.ts`.
     - `packages/opencorvus/src/server/routes/browser.ts`: bodyless `POST /:browserSessionID/close`, `POST /:browserSessionID/tabs/:tabId/select`, `DELETE /:browserSessionID/tabs/:tabId`, `POST /:browserSessionID/takeover`, and `POST /:browserSessionID/return` all declare `...browserErrors()` (including `400`) yet lack `validateEmptyOptionalJsonBody`.
     - `packages/opencorvus/src/server/routes/global.ts`: `POST /projects/anonymous` and `POST /dispose` (direct counterpart to `POST /instance/dispose` in `app.ts`, which enforces `...errors(400)`, `validator("query", HttpEmptyQuery)`, and `validateEmptyOptionalJsonBody`) lack all three.
     - `packages/opencorvus/src/server/routes/provider.ts` & `packages/opencorvus/src/server/routes/global-provider-routes.ts`: `GET /:providerID/account-usage` and `GET /providers/:providerID/account-usage` lack `...errors(400)` and `validator("query", HttpEmptyQuery)`.
   - Excluded: `attachment.ts` (dirty in shared workspace), intentionally open transport/health/SSE endpoints (`/health`, `/event`, `/global/event`, `/work-ledger/events`, `/doc`).
3. **Root Cause & Fix**:
   - Individual routes were added across waves without applying the shared `HttpEmptyQuery` and `validateEmptyOptionalJsonBody` middleware consistently.
   - Add `validator("query", HttpEmptyQuery)`, `validateEmptyOptionalJsonBody`, and `...errors(400)` consistently on the exact clean routes above, and sync `packages/sdk/openapi.json` from a clean `HEAD` snapshot.
4. **Risk & Compatibility**:
   - Valid 0-byte requests and empty `{}` JSON bodies remain accepted (`validateEmptyOptionalJsonBody` permits empty 0-byte body and `{}`); project-scoped `?directory=` routing remains preserved by `validator("query", HttpEmptyQuery)`. Only malformed JSON, non-empty unexpected JSON bodies, or unknown query keys return `400`.

### R33-02: Raw `"Unexpected error"` Crash Wrapping User-Input Validation Failures in `question reply --answers` and `auth import`

1. **Observable Phenomena (Live on `18952`)**:
   - `opencorvus question reply que_00000000000000000000000000 --answers "{bad"` exited `1` with `Error: Unexpected error. See the log at ...\nJSON Parse error: Expected '}'`.
   - `opencorvus question reply que_00000000000000000000000000 --answers '["not-nested"]'` exited `1` with `Error: Unexpected error. See the log at ...` followed by a raw JSON-stringified `ZodError` array.
   - `opencorvus auth import <missing-file>`, `opencorvus auth import <bad-json>`, and `opencorvus auth import <bad-schema>` all exited `1` with `Error: Unexpected error. See the log at ...` wrapping raw `ENOENT`, `SyntaxError`, and `ZodError` dumps (and triggering crash log writes during credential import).
2. **Root Cause & Horizontal Audit**:
   - Scanned all `JSON.parse` and Zod `.parse(` calls across `packages/opencorvus/src/cli/cmd/`.
   - `packages/opencorvus/src/cli/cmd/session-history.ts` (`SessionSubmitCommand`) and `packages/opencorvus/src/cli/cmd/import.ts` already convert user-supplied file/JSON/schema errors into `CliInputError` (or named CLI input errors formatted by `FormatError`).
   - `packages/opencorvus/src/cli/cmd/question.ts` (`parseQuestionAnswers`) and `packages/opencorvus/src/cli/cmd/auth.ts` (`AuthImportCommand`) called raw `fs.readFile`, `JSON.parse`, and Zod `.parse(...)` inside command handlers without converting failures into `CliInputError`, causing `cli/error.ts` to treat routine operator input errors as unexpected internal crashes.
3. **Fix**:
   - In `packages/opencorvus/src/cli/cmd/question.ts`: wrap JSON parsing and `Answer.array().safeParse(...)` inside `parseQuestionAnswers` to throw `CliInputError` with clear localized diagnostics (preserving `CliValidationTypeError` for non-string input so `instanceof TypeError` callers stay satisfied without crash banners).
   - In `packages/opencorvus/src/cli/cmd/auth.ts`: add exported `parseAuthImportPayload(raw: string)` and clean file-read handling in `AuthImportCommand` throwing `CliInputError` for missing/unreadable files, invalid JSON, non-object JSON roots, and invalid credential entries (reporting only schema path and reason — never echoing secret values).

### R33-03: ACP Allows Mutating Archived Sessions (`set_config_option`, `set_mode`, Pre-Check Attachment Leak in `prompt`) and Skips Interactive Session Authority in `set_config_option`

1. **Observable Phenomena (Live on `18952`)**:
   - After archiving an ACP session via `PATCH /session/:id { time: { archived: Date.now() } }`, live ACP `session/set_config_option` (`configId: "model"`) and `session/set_mode` (`modeId: "coding"`) both succeeded (`OK`) and mutated runtime ACP session state, contradicting HTTP turn execution (`POST /session/:id/message`, `/command`, `/summarize` -> `400 SessionInboxEditUnsupportedError: Session ... is archived and cannot execute turns until restored`).
   - `ACP.Agent.setSessionConfigOption` (`packages/opencorvus/src/acp/agent.ts:547`) never invoked `assertAcpInteractiveSession(persisted.data, "session.prompt")`, contradicting `prepareLoad` and `loadPrimarySurface`.
   - `AcpPromptAgent.runPrompt` (`packages/opencorvus/src/acp/agent-prompt.ts:215-242`) uploaded embedded `blob` attachments to disk via `this.sdk.attachment.create(...)` before `sdk.session.prompt` / `sdk.session.command` rejected the archived session, leaking unreferenced attachment files on disk.
   - `mapAcpInvalidParamsError` (`packages/opencorvus/src/acp/session.ts:23-85`) omitted `SessionInboxEditUnsupportedError` and `ArchivedSessionMutationError` from its recognized named domain errors.
2. **Root Cause**:
   - ACP intentionally lists archived sessions (`listSessions` passes `archived: "true"`), replays them (`loadSession` / `resumeSession`), and allows creating a new active branch (`unstable_forkSession`, matching HTTP `POST /session/:id/fork`).
   - However, ACP lacked a single shared mutability guard (`assertAcpMutableSession`) enforced across all three mutating session operations (`setSessionConfigOption`, `setSessionMode`, and `runPrompt`).
3. **Fix**:
   - In `packages/opencorvus/src/acp/session.ts`:
     - Recognize `"SessionInboxEditUnsupportedError"` and `"ArchivedSessionMutationError"` in `mapAcpInvalidParamsError`.
     - Add exported `assertAcpMutableSession(session, operation)` calling `assertAcpInteractiveSession(session, operation)` and throwing `RequestError.invalidParams({ sessionId: session.id, operation, name: "ArchivedSessionMutationError", archivedAt: session.time.archived }, \`Session ${session.id} is archived and cannot be modified until restored\`)` when `session.time?.archived !== undefined`.
   - In `packages/opencorvus/src/acp/agent.ts`:
     - Enforce `assertAcpMutableSession(persisted.data, "session.prompt")` in `setSessionConfigOption`.
     - Extend `loadPrimarySurface(directory, sessionID, messages, options?: { requireMutable?: boolean })` to call `assertAcpMutableSession(data, "session.prompt")` when `options?.requireMutable === true` (keeping default read-only access for `loadSession`, `resumeSession`, and `unstable_forkSession`).
     - Pass `{ requireMutable: true }` in `setSessionMode`.
   - In `packages/opencorvus/src/acp/agent-prompt.ts`:
     - Update the abstract `loadPrimarySurface` signature and pass `{ requireMutable: true }` in `runPrompt`, ensuring archived sessions fail fast with `RequestError.invalidParams` before any `/compact` call or `sdk.attachment.create(...)` blob upload.

---

## Implementation Plan (Exact Clean Files)

1. `packages/opencorvus/src/server/routes/gateway.ts` (`R33-01`)
2. `packages/opencorvus/src/server/routes/orchestrator-mutations.ts` (`R33-01`)
3. `packages/opencorvus/src/server/routes/session/messages.ts` (`R33-01`)
4. `packages/opencorvus/src/server/routes/right-sidebar-conversation.ts` (`R33-01`)
5. `packages/opencorvus/src/server/routes/browser.ts` (`R33-01`)
6. `packages/opencorvus/src/server/routes/global.ts` (`R33-01`)
7. `packages/opencorvus/src/server/routes/global-provider-routes.ts` (`R33-01`)
8. `packages/opencorvus/src/server/routes/provider.ts` (`R33-01`)
9. `packages/opencorvus/src/cli/cmd/question.ts` (`R33-02`)
10. `packages/opencorvus/src/cli/cmd/auth.ts` (`R33-02`)
11. `packages/opencorvus/src/acp/session.ts` (`R33-03`)
12. `packages/opencorvus/src/acp/agent.ts` (`R33-03`)
13. `packages/opencorvus/src/acp/agent-prompt.ts` (`R33-03`)
14. `packages/opencorvus/test/harness-r33-routes-cli-acp.test.ts` (new focused positive contract test file)
15. `packages/sdk/openapi.json` (clean `HEAD`-snapshot sync for `R33-01` OpenAPI schema parity)

## Verification Plan

- Focused positive contract tests: `bun test packages/opencorvus/test/harness-r33-routes-cli-acp.test.ts`
- Direct regression suites: `bun test packages/opencorvus/test/harness-r32-acp-fork-cli-routes.test.ts packages/opencorvus/test/harness-r30-provider-cli-acp-routes.test.ts packages/opencorvus/test/acp-prompt-response.test.ts packages/opencorvus/test/acp-prompt-terminal.test.ts`
- Static & contract checks:
  - `bun run --cwd packages/opencorvus typecheck`
  - `bun run check:module-topology`
  - `bun run check:architecture-index`
  - `bun run api:routes-check --treeish HEAD` (after exact-path commits + clean `HEAD`-snapshot `packages/sdk/openapi.json` sync)
- Live re-verification on restarted isolated `18952` + `18962` (`nonStreamingCount === 0`) verifying `R33-01`, `R33-02`, and `R33-03` end-to-end.

## Delivery Ledger

- **Code & Positive Contract Tests**: `142546c7a` (`fix(harness): tighten clean HTTP bodyless/query routes, CLI input errors, and ACP archived-session guard (R33-01..R33-03)`) — 14 files (`13` clean source files + `packages/opencorvus/test/harness-r33-routes-cli-acp.test.ts`).
- **OpenAPI Sync (`HEAD` Snapshot)**: `8ab4755af` (`chore(sdk): sync openapi.json for R33-01 strict query and bodyless mutation routes`) — `packages/sdk/openapi.json` (`+70` insertions, `0` deletions).
- **Verified Checks**:
  - `bun test packages/opencorvus/test/harness-r33-routes-cli-acp.test.ts packages/opencorvus/test/harness-r32-acp-fork-cli-routes.test.ts packages/opencorvus/test/harness-r30-provider-cli-acp-routes.test.ts packages/opencorvus/test/acp-prompt-response.test.ts packages/opencorvus/test/round36-capability-pty-acp-vcs-state.test.ts` -> **30 pass, 0 fail, 272 expect() calls**.
  - `bun run --cwd packages/opencorvus typecheck` -> **0 errors**.
  - `bun run check:module-topology` -> **ok (2162 modules, 0 static cycles, 0 server cycles, 11 clean imports passed)**.
  - `bun run check:architecture-index` -> **ok (21 current documents indexed, 100 local Markdown targets verified)**.
  - `bun run api:routes-check --treeish HEAD` (`treeish:8ab4755afc9c`) -> **ok (7 rules and route inventory clean across 73 files, 14 streams)**.
  - Live real-machine re-verification on restarted isolated `18952` + strict streaming mock LLM `18962` (`r33-live-verify.mjs`) -> **all `R33-01`, `R33-02`, and `R33-03` contracts verified end-to-end; `llmStats: { totalRequests: 57, streamingCount: 57, nonStreamingCount: 0 }`**.
  - Interactive visible headed Chromium Web UI audit (`headless: false`, Windows Node.js Playwright, `1280x720`) -> **31 high-resolution screenshots manually inspected via `read_file` across English Light and Simplified Chinese Dark with `pageErrors: []`, `consoleErrors: []`, `apiFailures: []`**.
  - Cleanup: stopped isolated daemons (`18952` and `18962`), verified zero listening sockets, and removed `scratch/audit-18952`.

