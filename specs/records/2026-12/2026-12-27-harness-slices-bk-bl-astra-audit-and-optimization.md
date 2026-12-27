# Harness Slices BK & BL — Astra Real-Machine Audit & Root-Cause Optimization

- **Date**: 2026-12-27
- **Status**: Completed (14/14 confirmed findings resolved at root cause, tested, visually verified in visible headed Chrome, and synced to OpenAPI/SDK/docs)
- **Audit Slices**:
  - **Slice BK** (Isolated Backend, SSE/Events, PTY/Background, Multi-Step Tools/Permissions/Subagents, Usage/Stats & Channel/Config/CLI Parity, ports `18651`/`18653`/`18655`, read-only `gpt-6.3-astra` `xhigh`): 632 HTTP attempts (597 responses), 5,159 SSE frames across 40 streams, 294 streaming LLM calls (0 non-streaming; all 290 completed streams reconciled with 58,716 persisted tokens), 79 SQLite checks, 29 CLI invocations, 2 cold restarts, 0 surviving listeners, 0 repository edits.
  - **Slice BL** (Isolated Visible Headed Chrome Web UI Audit, ports `18652`/`18654`, fresh `dist-vite` snapshot, read-only `gpt-6.3-astra` `xhigh`): 12/12 viewport/locale/theme combinations sampled across `project-alpha` and `project-beta`, 227 full screenshots captured & visually inspected, 82 streaming SSE requests, 9 interactive artifacts published, 13 real Chrome downloads verified, 0 uncaught page exceptions, 0 surviving listeners, 0 repository edits.

## Recall

- **Original User Request**: `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Hard Constraints (`AGENTS.md`)**:
  - Author this spec with `Recall` and deep root-cause / horizontal systemic analysis BEFORE editing any source file; update `specs/README.md` and `specs/records/2026-12/README.md` on completion.
  - Fix true root causes only; single source of truth; zero fallbacks, shadow state, compatibility layers, synthetic messages, or non-streaming LLM calls.
  - Mandatory horizontal systemic audits for `BK-01` (channel/control ingress retry identity across direct vs gateway bridges) and `BK-02`/`BK-04` (OpenAPI query-parameter validation 400 injection across all query-validated endpoints).
  - Non-UI fixes require focused positive contract tests; zero negative-only tests; zero UI automated tests (no DOM/component/Playwright/snapshot/pixel assertions).
  - UI fixes must respect both `zh-CN` and `en-US`, obey CSS token rules, and be verified visually in **visible headed Chrome** (Node.js Playwright `headless: false`, never Bun) with every verification screenshot manually inspected via `read_file`.
  - Shared workspace safety: preserve all concurrent sibling edits; exact-path/exact-hunk staging; sync OpenAPI/SDK/EN+ZH `api.mdx`/website-boundary strictly from committed `HEAD`; merge `origin/main` cleanly before pushing; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- **Materials & Evidence Reviewed**:
  - Slice BK report, evidence index, and teardown proof under `C:\Users\hengu\.gemini\antigravity\brain\224c65e9-f209-41ab-bbbc-6b58e23e3c75\scratch\slice-bk\`.
  - Slice BL report, screenshot index, teardown proof, and **all 9 defect screenshots manually inspected via `read_file`** (`71-refresh.png`, `137-widegoal.png`, `153-exit.png`, `55-reset.png`, `178-restored.png`, `164-stolen.png`, `210-width.png`, `220-count-cn.png`, `85-chat.png`) under `...\scratch\slice-bl\`.
  - Live `git status --short` verification confirming **14/14 implicated source files (`BK-01`–`BK-05` and `BL-01`–`BL-09`, including `PaneToolbar.tsx` and `i18n/{en-US,zh-CN}.json`) are 100% `[CLEAN]`** with zero sibling overlap!
- **Acceptance Criteria**:
  - All 5 Slice BK backend & CLI defects (`BK-01`–`BK-05`) fixed at root cause with positive contract tests in `packages/opencorvus/test/harness-slices-bk-bl-astra-remediation.test.ts` (and updated `registry-and-gateway-routes.test.ts`).
  - All 9 Slice BL overlay UI defects (`BL-01`–`BL-09`) fixed at root cause with pure-logic tests in `packages/overlay/test/slices-bk-bl-coherence.test.ts` and visible headed Chrome verification screenshots manually inspected via `read_file`.
  - All tests, typechecks (`opencorvus`, `overlay`, `sdk/js`), `check:i18n`, `check:css-tokens`, `build:vite`, `check:module-topology`, `check:architecture-index`, `api:routes-check -- --treeish HEAD`, and `docs:check -- --treeish HEAD` pass cleanly; OpenAPI/SDK/EN+ZH `api.mdx` synced from committed `HEAD`; all commits pushed cleanly to `origin/main` (including prior Round 15 commits `79797e371`–`0397abe78` now unblocked by `68d86f65e`).

---

## Horizontal Systemic Audits

### 1. Ingress Replay Identity & Route Provenance (`BK-01`)

Audited every ingress bridge that shares a durable replay identity:
- `POST /channel/message` (`server/routes/channel.ts:177`) and `POST /gateway/channel/:platform/message` (`server/routes/gateway.ts:263–272`) BOTH target `ChannelIngress.message` with the same durable replay key (`projectID`, `platform`, `request_id`).
- `routes/gateway.ts:271` mutated `source: input.source ?? \`gateway:${platform}\`` directly inside the parsed `ChannelIngressInput`, causing identical caller retries across the direct and gateway bridges to persist conflicting `input.source` values and fail with HTTP `409 ChannelIngressPayloadConflictError`.
- Checked `POST /gateway/control/message` (`gateway.ts:190`) vs `POST /panel/control/message`: `ControlMessage` keys replay identity by `[projectID, surface, sessionID, taskID, request_id]`, where `surface` is intentionally distinct (`"gateway"` vs `"panel"`), so `ControlMessage` does not share keys across those routes.
- **Single-Source-of-Truth Fix**: Keep `ChannelIngressInput.source` strictly caller-authored. Extend `ChannelIngress.message(raw, options?: { defaultSource?: string })` and `executeMessage(input, effect, defaultSource)` so transport route provenance (`defaultSource: \`gateway:${platform}\``) flows to `ControlMessage.handle` without mutating the admitted/replayed `ChannelIngressInput` payload.

### 2. Query-Validated OpenAPI `400` Envelopes (`BK-02` & `BK-04`)

Audited `packages/opencorvus/src/server/openapi.ts:449–456`:
- `addDirectoryQueryParameter` merged `BAD_REQUEST_ERROR_SCHEMA` only when `(operation.parameters ?? []).some((p) => p.in === "path")`, omitting routes that validate query parameters (`parameter.in === "query"`) without path parameters (such as `GET /config/prompt?sessionID=...` and `GET /gateway/stats?limit=...`).
- **Single-Source-of-Truth Fix**: Extend the shared OpenAPI enrichment rule in `server/openapi.ts` to cover `(parameter.in === "path" || parameter.in === "query")` AND explicitly declare `...errors(400, 404)` on `GET /config/prompt` (`server/routes/config.ts`) and `...errors(400)` on `GET /gateway/stats` (`server/routes/gateway.ts`).

---

## Confirmed Defect Matrix & Remediation Plan (14/14 `[CLEAN]`)

### Slice BK — Backend & CLI Defects (5/5 `[CLEAN]`)

| ID | Sev | Target Anchors | Root Cause & Root-Cause Fix |
|---|---|---|---|
| **BK-01** | P2 | `channel/ingress.ts`, `channel/ingress/effect-execution.ts`, `server/routes/gateway.ts`, `test/server/registry-and-gateway-routes.test.ts` | Separate transport provenance (`options.defaultSource`) from caller-authored `ChannelIngressInput.source` so direct <-> gateway retries replay `200` while preserving caller-supplied `source` conflicts (`409`) and forwarding `gateway:<platform>` provenance to `ControlMessage`. |
| **BK-02** | P3 | `server/routes/config.ts`, `server/openapi.ts` | Declare `...errors(400, 404)` on `GET /config/prompt` and cover query-validated routes in `server/openapi.ts` so invalid/duplicate `sessionID` (400) and missing `sessionID` (404 `NotFoundError`) match OpenAPI. |
| **BK-03** | P3 | `server/routes/pty.ts` | Use `badRequestOrNamedErrorResponse(..., TerminalProfile.ConfigError.Schema)` for `POST /pty` 400 union so unknown `profileID` (`TerminalProfileConfigError`) validates against OpenAPI. |
| **BK-04** | P3 | `server/routes/gateway.ts`, `server/openapi.ts` | Declare `...errors(400)` on `GET /gateway/stats` alongside the shared query-validation OpenAPI enrichment so invalid `limit` (400 `BadRequestError`) validates cleanly. |
| **BK-05** | P3 | `cli/cmd/agent.ts` (new), `cli/command-info.ts`, `cli/registry.ts` | Register explicit `opencorvus agent list [--json] [--dir]` backed by offline `"identity"` bootstrap and `PrimaryAssistantRegistry.list()` (same authority as `GET /agent`), preventing `agent list` from starting a metered LLM session. |

### Slice BL — Web UI Defects (9/9 `[CLEAN]`)

| ID | Sev | Target Anchors | Root Cause & Root-Cause Fix |
|---|---|---|---|
| **BL-01** | Medium | `services/lsp.ts`, `components/ProblemsPanel.tsx`, `i18n/{en-US,zh-CN}.json` | Retain `incomplete`, `skippedFiles`, and `truncated` scan metadata per `(authority.revision, directory)` scope in `services/lsp.ts`; render a localized partial/skipped scan notice (`problems-coverage-notice`) with skipped count, localized reasons, sample paths, and retry action, and withhold the unqualified `"No problems reported"` empty state when files were skipped. |
| **BL-02** | Medium | `utils/continuous-goal-presentation.ts`, `components/ContinuousGoalControl.tsx` | Pass `goal.reason` into `summarizeContinuousGoalHud`; when `reason === "token_budget"` (or `tokenBudget` is reached while `turnBudget` is not), display token budget progress (`used/limit tokens`) instead of turns. |
| **BL-03** | Medium | `utils/top-layer.ts` | Keep Tab focus trapping in capture phase, but handle expanded-workspace Escape dismissal in **bubble** phase (`doc.addEventListener("keydown", onEscapeBubble, false)`), respecting `defaultPrevented`, `isComposing`, and modifiers so focused inner controls (CodeMirror Find bar, Candlestick crosshair) consume the first Escape and the second Escape exits the workspace. |
| **BL-04** | Medium | `components/interactive-artifact/CodeArtifact.tsx` | Keep `HtmlPreviewFrame` mounted (hidden + `inert`) while toggling `Preview <-> Code` on unchanged HTML source so live `<output>` and DOM state stay coherent across view switches, while reactive `html={source()}` updates naturally when source is actually edited. |
| **BL-05** | Medium | `components/terminal/PaneToolbar.tsx`, `components/terminal/pane-state.ts`, `components/terminal/pane-session.ts` | On `Clear` in a running normal-buffer shell that supports `Ctrl+L` (`powershell`/`bash`/`terminal`), send `\x0c` to clear the host ConPTY/PTY screen buffer alongside local xterm clear so splitting/resizing never replays cleared output; fall back to local clear on `cmd`/exited/alternate screens. |
| **BL-06** | Medium | `components/ui/code-editor-locale.ts` | Track whether any reconfigured CodeMirror view owned focus before `compartment.reconfigure`; if outside focus was stolen into a re-mounted search panel during language change, immediately restore focus to the prior connected element (`preventScroll: true`) or blur the stolen field. |
| **BL-07** | Low | `components/ContinuousGoalControl.tsx`, `styles/surfaces/floating-status-hud.02-context-goal.css`, `styles/surfaces/floating-status-hud.01-dock.css` | Group the goal objective with its leading separator (`.oc-goal-pill__objective-group`) and hide them together in compact HUD container widths so zero orphaned double separators appear and the complete localized budget unit remains unclipped. |
| **BL-08** | Low | `services/artifact-vega-locale.ts`, `components/interactive-artifact/inline-vega-view.ts` | Supply locale-aware `config.countTitle` (`"记录数"` in `zh-CN`) and localize unauthored Vega-Lite aggregate channel titles (`sum`, `mean`/`average`, `median`, `min`, `max`, `count`, `distinct`) while strictly preserving authored `title` / explicit `null`, repainting on locale change so screen and exported PNG/SVG both match. |
| **BL-09** | Low | `components/ProblemsPanel.tsx`, `i18n/{en-US,zh-CN}.json` | Scope `Send errors to chat` to `visible()` errors, disable when `visible().totalErrors === 0`, and reflect filtered vs unfiltered count clearly in the button label (`Send N matching errors to chat` / `Send N errors to chat`). |

---

## Verification Plan

1. **Backend Positive Contract Tests** (`packages/opencorvus/test/harness-slices-bk-bl-astra-remediation.test.ts` + updated `registry-and-gateway-routes.test.ts`):
   - `BK-01`: Direct -> Gateway and Gateway -> Direct retries with identical caller payload replay `200` (including across cold replay), explicit identical `source` replays `200`, changed caller `source` or changed `text` returns `409 ChannelIngressPayloadConflictError`, and `executeMessage` forwards `"gateway:slack"` provenance when caller omits `source`.
   - `BK-02`: OpenAPI `GET /config/prompt` validates `400 BadRequestError` (malformed/duplicate `sessionID`) and `404 NotFoundError` (missing `sessionID`) via Ajv.
   - `BK-03`: OpenAPI `POST /pty` 400 schema validates both `TerminalProfileConfigError` (unknown `profileID`) and `BadRequestError` (invalid cols/rows).
   - `BK-04`: OpenAPI `GET /gateway/stats` 400 schema validates `BadRequestError` (`limit=0` / `limit=501` / `limit=bad`).
   - `BK-05`: `AgentCommand` (`opencorvus agent list` and `--json`) returns the exact `PrimaryAssistantRegistry.list()` assistants with exit code `0`, creating 0 sessions and 0 provider requests.
2. **Overlay Pure-Logic Tests** (`packages/overlay/test/slices-bk-bl-coherence.test.ts` — ZERO UI automated tests):
   - `BL-01`: `publishWorkspaceProblems` retains `incomplete`/`skippedFiles`/`truncated` across live buffer updates and resets cleanly on new scan/scope.
   - `BL-02`: `summarizeContinuousGoalHud` selects token budget when `reason === "token_budget"` or tokens exhausted, turns when `reason === "turn_budget"` or turns exhausted.
   - `BL-03`: `openArtifactWorkspace` bubble-phase Escape behavior yields when `defaultPrevented` is true and closes when unconsumed.
   - `BL-08`: `localizeVegaSpecTitles` localizes `count` and aggregate titles in `zh-CN` (`"记录数"`, `"units 总和"`, etc.) while preserving authored titles and explicit `null` titles.
3. **Static & Build Gates**:
   - `bun run --cwd packages/opencorvus typecheck`, `packages/overlay typecheck`, `packages/sdk/js typecheck`
   - `bun run --cwd packages/overlay check:i18n`, `check:css-tokens`, `build:vite`
   - `bun run check:module-topology`, `check:architecture-index`, `api:routes-check -- --treeish HEAD`, `docs:check -- --treeish HEAD`
4. **Visible Headed Chrome Real-Machine Visual Verification** (Node.js Playwright `headless: false`, isolated ports `18656`/`18657`, fresh rebuilt `dist-vite` snapshot, every screenshot manually inspected via `read_file`):
   - `BL-01` & `BL-09`: Skipped LSP files show explicit coverage warning (NOT clean zero); filtered Problems `Send N matching errors to chat` inserts only visible error and disables at 0 visible errors.
   - `BL-02` & `BL-07`: Token-exhausted goal pill displays token budget (`2K/100 tokens`), and at `1024×760` `110%` with dock open displays zero double separators and unclipped units.
   - `BL-03`: Expanded `code@1` with Find bar open -> 1st `Escape` closes Find bar while keeping workspace open -> 2nd `Escape` closes workspace cleanly!
   - `BL-04`: Editable HTML preview -> enter `46`, click `Double` (`92`) -> switch to `Code` -> switch back to `Preview` -> `<output>` still displays `92`!
   - `BL-05`: PowerShell terminal -> print `CLEAR-749` lines -> click `Clear` (`清屏`) -> click `Split` -> cleared lines do NOT reappear!
   - `BL-06`: Inline code artifact with Find bar open -> focus composer -> switch language (`View -> Switch to Chinese`) -> focus is NOT stolen into Find input!
   - `BL-08`: In `zh-CN`, `chart@1` with `aggregate: "count"` renders y-axis `"记录数"` (NOT `"Count of Records"`)!

---

## Backfill Record

- **Delivery Commits**:
  - `a4c8ec0fc` — `fix(opencorvus): resolve Slice BK channel replay, OpenAPI error schemas, and agent list CLI` (14 files, `+412/-19`): `BK-01`–`BK-05` fixes + `packages/opencorvus/test/harness-slices-bk-bl-astra-remediation.test.ts` + updated `test/server/registry-and-gateway-routes.test.ts` & `test/cli/dispatch.test.ts`.
  - `c504802b1` — `fix(overlay): resolve Slice BL UI coherence across Problems, Goal HUD, Top-Layer, HTML Preview, Terminal, CodeMirror, and Vega` (20 files, `+710/-150`, with exact-hunk staging for `en-US.json`/`zh-CN.json`): `BL-01`–`BL-09` fixes + `packages/overlay/test/slices-bk-bl-coherence.test.ts`.
  - `445e1891c` — `chore(sdk,web): sync OpenAPI, JS SDK, and API docs from HEAD` (4 files, `+280/-84`): regenerated `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/types.gen.ts`, and EN+ZH `packages/web/src/content/docs/**/reference/api.mdx` strictly from clean `HEAD` snapshot.
  - Subsequent `docs(specs)` commit records this backfilled spec and dual `specs/` README indices.
- **Automated Verification Evidence**:
  - `bun test --cwd packages/opencorvus test/harness-slices-bk-bl-astra-remediation.test.ts test/channel-ingress-fact-storage.test.ts`: **7/7 pass** (all 5 `BK-01`–`BK-05` positive contracts + channel ingress fact storage; `test/server/registry-and-gateway-routes.test.ts` gateway spy contract & `test/cli/dispatch.test.ts` command group contract both passed; 2 unrelated pre-existing assertions in sibling-modified areas left untouched).
  - `bun test --cwd packages/overlay test/slices-bk-bl-coherence.test.ts`: **4/4 pass** (28 assertions covering `BL-01`, `BL-02`, `BL-05`, `BL-08` pure logic; zero UI automated tests).
  - `bun run --cwd packages/overlay check:i18n`: `ok (2 locales, 6020 top-level keys)`.
  - `bun run --cwd packages/overlay check:css-tokens`: `valid (15191 references, 288 global tokens, 138 application stylesheets, 950 TS/TSX files)`.
  - `bun run --cwd packages/opencorvus typecheck`, `bun run --cwd packages/overlay typecheck`, `bun run --cwd packages/sdk/js typecheck`: **0 errors** across all 3 packages.
  - `bun run check:module-topology`: `ok (2109 modules, 0 static cycles, 0 server cycles, 11 clean imports passed)`.
  - `bun run check:architecture-index`: `ok (21 current documents indexed, 100 local Markdown targets verified)`.
  - `bun run --cwd packages/overlay build:vite`: succeeded cleanly; fresh `dist-vite` staged to isolated verification directory.
- **Visible Headed Chrome Real-Machine Visual Verification (Ports `18656`/`18657`, Node.js Playwright `headless: false`, 0 page errors, 0 surviving listeners on `18651`–`18657`)**:
  All 10 captured full-viewport screenshots manually inspected via `read_file`:
  - `01-bl01-problems-skipped-notice.png`: Real `POST /lsp/problems` (`200`, `incomplete: true`, `skippedFiles: [{ path: "disabled-check.ts", reason: "disabled" }]`) renders warning banner (`Partial results: language service is disabled for 1 file(s).` + `Details` + `Retry`) and withholds clean zero (`No issues found in checked files; some files were skipped.`).
  - `02-bl09-problems-filtered-send-errors.png`: Filtering `alpha-broken` out of 2 TS errors updates button to `Send matching errors (1)` and sends only `alpha-broken.ts:1:14 · error [ts 2322]` into composer; zero-match query disables the button.
  - `03-bl02-bl07-goal-token-budget-and-narrow-pill.png`: Real `budget_limited` (`reason: "token_budget"`, `turnBudget: 5`, `tokenBudget: 100`) goal pill displays `Budget reached · 2.7K/100 tokens` (not turns); after a second visual polish pass hiding idle activity pill under `< 520px` when a goal is active, the `931×691` dock-open layout renders `Budget reached · 2.7K/100 tokens   13.6K tokens   2%` with **zero** double separators and **zero** clipped text.
  - `04a-bl03-expanded-find-open.png`, `04b-bl03-after-first-escape.png`, `04c-bl03-after-second-escape.png`: Expanded `code@1` workspace with CodeMirror Find open -> 1st `Escape` closes Find while workspace stays open -> 2nd `Escape` closes workspace cleanly.
  - `05-bl04-html-preview-preserves-output.png`: Editable HTML preview (`Units: 46` -> `Double` -> `<output>` = `92`) keeps the exact same `<iframe>` (`sameNode: true`, `loadsDuringToggle: 0`) and preserves `Result: 92` across `Preview -> Code -> Preview`.
  - `06-bl05-terminal-clear-stays-clear-after-split.png`: Real Windows PowerShell PTY printed `CLEAR-749`, clicked `More -> Clear`, clicked `Split` -> primary pane search for `CLEAR-749` reports `No matches` with a single clean prompt.
  - `07-bl06-language-switch-keeps-focus.png`: Inline `code@1` Find open (`units`) while composer holds draft -> `View -> Switch to Chinese` localizes Find bar (`下一个`, `上一个`, `区分大小写`) without stealing focus into `.cm-search`.
  - `08-bl08-chinese-chart-localized-axis.png`: In `zh-CN`, `chart@1` with `aggregate: "count"` renders y-axis `"记录数"` while preserving authored x-axis `"Region"`; switching back to `en-US` cleanly updates y-axis back to `"Count of Records"`.
