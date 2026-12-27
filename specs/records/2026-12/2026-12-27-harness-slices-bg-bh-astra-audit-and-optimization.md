# Harness Slices BG & BH — Astra Real-Machine Audit & Root-Cause Optimization

- **Date**: 2026-12-27
- **Status**: Completed (13/13 confirmed findings fixed at root cause, verified with backend/overlay tests, OpenAPI/SDK/API docs sync, and 9/9 visible headed Chrome screenshots manually inspected)
- **Audit Slices**:
  - **Slice BG** (Isolated Backend & Harness Audit, ports `18631`/`18633`/`18635`, read-only `gpt-6.3-astra` `xhigh`): 522 direct HTTP probes (518 responses), 120 streaming LLM calls (0 non-streaming), 124 SQLite read-only checks, 54 CLI subprocess invocations, 3 cold server restarts, 0 surviving listeners, 0 repository edits.
  - **Slice BH** (Isolated Visible Headed Chrome Web UI Audit, ports `18632`/`18634`, isolated `dist-vite` snapshot, read-only `gpt-6.3-astra` `xhigh`): 51 interactive workflows, 286 screenshots captured & visually inspected, 24 streaming execution turns, 16 interactive artifact publications, 0 page errors, 0 surviving listeners, 0 repository edits.

## Recall

- **Original User Request**: `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **Hard Constraints (`AGENTS.md`)**:
  - Write this spec with `Recall` under `specs/records/2026-12/` before editing any source file; update `specs/README.md` and `specs/records/2026-12/README.md` with exact-hunk staging.
  - Fix true root causes only; single source of truth; zero fallbacks, shadow state, compatibility layers, synthetic messages, or non-streaming LLM calls.
  - Horizontal systemic audit required for scheduling/queue/wakeup/recovery/terminal-convergence anomaly (`BG-01`) across all production ingress routes, Task/Mission/Session occurrences, retries/restarts, serial/parallel execution, and multi-project isolation.
  - Non-UI changes must have focused positive contract tests; zero negative-only tests; zero UI automated tests (no DOM/component/Playwright/snapshot/pixel tests).
  - UI fixes must support both `zh-CN` and `en-US`, obey CSS token checks, and be visually verified in **visible headed Chrome** (Node.js Playwright `headless: false`, never Bun) with full-viewport screenshots manually inspected via `read_file`.
  - Shared workspace safety: preserve all sibling staged/unstaged edits; exact-hunk staging on shared files (`i18n/{en-US,zh-CN}.json`, `specs/README.md`, `specs/records/2026-12/README.md`); never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`; sync OpenAPI/SDK/website-boundary declarations from `HEAD` when routes change; merge `origin/main` before pushing and push cleanly.
- **Materials & Evidence Reviewed**:
  - Slice BG full report, appendix, evidence index, SQLite/HTTP/CLI/mock logs under `C:\Users\hengu\.gemini\antigravity\brain\224c65e9-f209-41ab-bbbc-6b58e23e3c75\scratch\slice-bg\`.
  - Slice BH full report, workflow register, screenshot index, JSON state captures, and **13 defect screenshots manually inspected via `read_file`** (`253`, `255`, `227`, `229`, `264`, `149`, `151`, `198`, `199`, `192`, `193`, `274`, `275`) under `...\scratch\slice-bh\`.
  - Repo-wide source & `git status --short` verification confirming every planned target file is 100% clean (zero overlap with concurrent dirty sibling files).
- **Acceptance Criteria**:
  - All 6 backend findings (`BG-01`–`BG-06`) fixed at root cause with focused positive contract tests in `packages/opencorvus/test/harness-slices-bg-bh-astra-remediation.test.ts`.
  - All 7 UI & cross-layer findings (`BH-01`–`BH-07`) fixed at root cause with pure-logic tests in `packages/overlay/test/slices-bg-bh-coherence.test.ts` and visible headed Chrome real-machine screenshots manually inspected via `read_file`.
  - Targeted backend tests, overlay pure-logic tests, `check:i18n`, `check:css-tokens`, `build:vite`, `typecheck`, `check:module-topology`, `check:architecture-index`, `api:routes-check --treeish HEAD`, and `docs:check --treeish HEAD` all pass.

---

## Horizontal Systemic Audit — Scheduling, Queue, Wakeup & Terminal Convergence (`BG-01`)

Triggered immediately per `AGENTS.md` because `BG-01` exposed a Mission inbox drain storm (132 repeated `session inbox drain failed` entries with `ProviderModelNotFoundError`) trapping a valid queued successor (`parkgood`) behind an invalid already-admitted input:

1. **All Production Ingress Routes Audited**:
   - `POST /session/:sessionID/inbox` (`packages/opencorvus/src/server/routes/session/inbox.ts`):
     - **Mission branch (lines 120–141)**: Previously called `preflightInboxSelection` ONLY when `body.variant` was truthy, skipping model validation whenever `body.model` was provided without `body.variant`.
     - **Assistant branch (lines 142–188 -> `session/harness-driver.ts:133–159`)**: Validated explicit `model` up front via duplicated `preflightUserMessageModel(..., requireAvailableModel: true)`, duplicating logic outside `preflightInboxSelection`.
     - **Fix**: Unify upfront selection preflight inside `preflightInboxSelection` (`packages/opencorvus/src/session/inbox-admission.ts`) so EVERY new inbox submission (Mission, assistant, harness steer/user_turn) validates `model` (with `requireAvailableModel: input.model !== undefined`) and/or `variant` before durable admission, while preserving exact idempotent replay for existing `requestID` entries.
   - `POST /mission/wake` & `POST /mission/:missionID/dispatch` (`server/routes/mission.ts`): Already validate explicit model up front via `validateMissionModelSelection` / `resolveModelSelection`.
   - `POST /session/:sessionID/message` & `prompt_async` (`session/prompt/parts.ts`): Already call `preflightUserMessageModel(..., requireAvailableModel: true)` for explicit new prompts.
   - `POST /task`, `POST /task/:id/message`, `POST /global/automations`, `POST /global/chat/start`: Already reject invalid models with 400 (`ProviderModelNotFoundError` / `ConfigCandidateValidationError`) before admission.
2. **Pre-Processor Permanent Failure Convergence Across All Occurrences (Session / Mission / Task / Cold Restart / Manual Resume)**:
   - **Root Cause**: Even if an invalid model/config user input is already durably admitted (e.g., provider/model removed after admission or across cold restart), `executeStep` (`packages/opencorvus/src/session/loop-active-turn.ts:518–534`) calls `resolveSessionTurnModel(...)` **before** `processTurn` creates any `Message.Assistant` row. When `resolveSessionTurnModel` throws a deterministic configuration/model error (`Provider.ModelNotFoundError`, `MissingModelConfigError`, `ConfigCandidateValidationError`, `Provider.InitError`), `terminalizeIncompleteAssistant` finds no assistant row to mark completed/errored. Consequently:
     - `lastUser` remains permanently unsettled (`MessageStore.hasPendingInput(sessionID)` stays `true`).
     - `SessionLoop` releases the prompt owner (`finish` -> `releaseWithInboxWake`), which transfers `inbox_wake_seq` for any pending successor (`parkgood`) and calls `SessionInboxRunner.wakeReleased(...)`.
     - The newly launched drain loop re-reads the exact same unsettled `lastUser`, fails again with `ProviderModelNotFoundError`, and loops indefinitely (132 failures in 30s) while `parkgood` stays head-of-line blocked.
   - **Root-Cause Fix**:
     - When `executeStep` fails before `processTurn` creates an assistant row with a permanent pre-processor model/config resolution error (`Provider.ModelNotFoundError`, `MissingModelConfigError`, `ConfigCandidateValidationError`, `Provider.InitError`), persist **one canonical terminal error `Message.Assistant`** bound to `parentID: stepInput.lastUser.id` (with `acceptedInputMessageIDs`, `time.completed`, `finish: "error"`, `error: Message.fromError(...)`) and publish `Session.Event.Error`.
     - Because that exact admitted input now has a canonical durable terminal reply in SQLite:
       - `MessageStore.hasPendingInput(sessionID)` no longer loops on the failed input.
       - Attached direct callers receive the typed terminal failure cleanly once.
       - Detached inbox drains and manual `POST /session/:sessionID/inbox/resume` immediately advance past the settled error reply to claim and execute the valid queued successor (`parkgood`), across both single-project and multi-project workspaces and across cold restarts.
     - Additionally, guard `SessionInboxRunner.wakeReleased` (`packages/opencorvus/src/session/inbox-runner.ts`) and `SessionLoop` error settlement so an unhandled non-progressing drain error does NOT spin an unbounded auto-retry loop when queue revision and pending input frontier made zero progress.

---

## Confirmed Defect Matrix & Root-Cause Remediation Plan

### Slice BG — Backend & Harness Defects (6/6)

| ID | Sev | Category | Clean Source Anchors | Root Cause | Root-Cause Fix |
|---|---|---|---|---|---|
| **BG-01** | P1 | Reliability / Queue Convergence | `server/routes/session/inbox.ts`, `session/inbox-admission.ts`, `session/harness-driver.ts`, `session/loop-active-turn.ts`, `session/inbox-runner.ts`, `session/loop.ts` | Mission inbox skipped `preflightInboxSelection` when `variant` was omitted; pre-processor model errors left admitted user input without a durable terminal assistant reply, triggering 132x `wakeReleased` retry storm and starving valid queued follow-ups. | Unify upfront model+variant validation in `preflightInboxSelection` for all new Mission/assistant/harness inbox submissions; persist one canonical terminal error `Message.Assistant` on pre-processor permanent model/config errors so the failed input settles durably and valid queued successors advance cleanly; prevent zero-progress drain spin loops. |
| **BG-02** | P1 | Fragmentation | `cli/cmd/session.ts`, `cli/cmd/session-history.ts`, `cli/cmd/import.ts`, `cli/cmd/debug/snapshot.ts` | Offline CLI metadata commands (`session fork`, `session rewind`, `session delete`, `import`, `session rollout/context`, `debug snapshot`) invoked `bootstrap(dir, fn)` with default `"runtime"` (`InstanceBootstrap`), mounting `CrossSessionMemoryCoordinator` and triggering live LLM memory extraction for unrelated sibling sessions. | Execute offline metadata/storage CLI commands with `bootstrap(dir, fn, "identity")` so project identity, SQLite storage, and Bus are initialized without starting background `InstanceBootstrap` memory organizers or daemons. |
| **BG-03** | P2 | Contradiction | `cli/cmd/config.ts` | `opencorvus config validate --project` passed sparse `Config.getProject()` directly to `validateConfigCandidate(...)`, omitting inherited global providers and rejecting valid models that `PATCH /config` (`config/project-write.ts`) and live runtime accept. | Keep sparse project reads for `show`/`get`, but in `validate` (and post-`edit` validation) for `--project`, enforce `assertProjectOwnedConfigSource` and resolve the merged candidate through the same `resolveProjectCandidate` helper used by `config/project-write.ts`. |
| **BG-04** | P2 | Contract | `config/paths.ts`, `config/file.ts`, `cli/error.ts`, `server/error-handler.ts`, `server/routes/config.ts`, `server/routes/global.ts` | Malformed on-disk JSONC threw `ConfigJsonError` (conflated with filesystem read I/O errors), which `server/error-handler.ts` mapped to undocumented HTTP `500` on `GET`/`PATCH /config` and `/global/config`. | Separate filesystem read I/O failures into `ConfigReadError` (HTTP `503`) while keeping `ConfigJsonError` strictly for stored JSONC syntax/duplicate-key diagnostics mapped to HTTP `409`; declare `ConfigJsonError` in `409` (and `ConfigReadError` in `503`) on both project & global `GET`/`PATCH` config routes and format `ConfigReadError` in `cli/error.ts`. |
| **BG-05** | P2 | Contract | `server/routes/session/inbox.ts` | `POST /session/:sessionID/inbox` declared `400: SessionInboxBadRequest`, omitting `ProviderModelNotFoundError`, `ConfigCandidateValidationError`, and `MissingModelConfigError` returned at runtime. | Use `SessionExecutionBadRequest` for `400` on `POST /:sessionID/inbox` (`session.inbox.enqueue`) while keeping `SessionInboxBadRequest` on edit/resume routes; sync OpenAPI/SDK/website-boundary declarations from `HEAD`. |
| **BG-06** | P3 | Legacy Debt | `snapshot/index.ts`, `cli/cmd/debug/snapshot.ts` | `Snapshot.track()` returned bare `undefined` for disabled/non-Git/ACP cases and `debug snapshot track` printed literal `undefined` with exit code `0`. | Add single-source-of-truth `Snapshot.trackResult()` returning `{ status: "tracked", hash } \| { status: "skipped", reason: "not_git_repo" \| "acp_client" \| "snapshot_disabled" }`, have `Snapshot.track()` delegate to it, and print structured JSON in `debug snapshot track`. |

### Slice BH — Web UI & Cross-Layer Defects (7/7)

| ID | Sev | Category | Clean Source Anchors | Root Cause | Root-Cause Fix |
|---|---|---|---|---|---|
| **BH-01** | P1 | Interaction / Focus Safety | `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx` | `vis-timeline` pointer interaction prevented focus from leaving `#chatTextarea`, so clicking a timeline event highlighted the event while leaving focus in the main composer; pressing `Enter` accidentally dispatched the user's unfinished draft. | Move focus cleanly to the timeline host (`host.focus({ preventScroll: true })`) on user pointer interaction / user-triggered `select` events so focus leaves `#chatTextarea` immediately, `Enter` never sends composer drafts, and `ArrowLeft`/`ArrowRight`/`Home`/`End` work immediately. |
| **BH-02** | P2 | State Contradiction | `packages/opencorvus/src/mission/projection.ts`, `packages/overlay/src/services/mission.ts`, `packages/overlay/src/components/mission-card.tsx` | Consuming `pendingPrompt` on Mission dispatch removed the original request from `MissionRecord`, breaking Missions page request search for dispatched Missions (and directly woken Missions). | Project canonical `requestText?: string` on `MissionRecord` from `pendingPrompt.text` or the Mission session's first canonical user message text in SQLite, and include `mission.requestText` in `missionSearchParts`. |
| **BH-03** | P2 | State Contradiction | `packages/overlay/src/components/settings/memory-context/ProjectMemorySection.controller.ts` | Searching or loading `会话交接摘要` updated `acceptedRollouts` without re-syncing `documentState` (`MEMORY.MD` header), causing `0 份会话摘要` to display directly above an existing loaded rollout summary. | Add pure mismatch detector `shouldRefreshProjectMemoryForRollouts(doc, query, items, limit)` and silently refresh `ProjectMemoryDocument` (without flashing a loading skeleton) whenever loaded rollouts disagree with `documentValue().rolloutCount` or on window focus. |
| **BH-04** | P2 | State Contradiction & Hidden Error | `packages/opencorvus/src/continuous-goal/store.ts`, `packages/opencorvus/src/server/routes/continuous-goal.ts`, `packages/overlay/src/services/continuous-goal.ts`, `packages/overlay/src/components/goal-editor.tsx`, `packages/overlay/src/components/ContinuousGoalControl.form.tsx`, `packages/overlay/src/components/ContinuousGoalControl.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` | Stopped/closed Missions offered an active "Create a continuous goal" / "Start goal" form that returned HTTP 409, AND async mutation error `<Feedback>` sat below the scroll fold with no `scrollIntoView` or focus transfer. | Emit single-source-of-truth `X-OpenCorvus-Goal-Owner-Boundary` from `goalOwnerBoundary(owner)` on `GET /continuous-goal/:kind/:ownerID`; surface a top-of-form localized warning & disable create/resume submission when the owner is closed/stopped; also ref/scrollIntoView/focus error & conflict `<Feedback>` on any async mutation failure. |
| **BH-05** | P2 | State Loss | `packages/overlay/src/utils/html-preview-theme.ts`, `packages/overlay/src/components/interactive-artifact/HtmlPreviewFrame.tsx`, `packages/overlay/src/components/interactive-artifact/CodeArtifact.tsx`, `packages/overlay/src/components/interactive-artifact/FilePreviewArtifact.tsx`, `packages/overlay/src/store/conversation-ui.ts` | Moving an HTML preview between Inline and Right Dock unmounts and remounts `HtmlPreviewFrame`, resetting interactive DOM inputs (`<input>`, `<textarea>`, `<select>`, `<details>`, scroll position). | Persist serializable interactive HTML preview form/disclosure/scroll state via the sandboxed iframe `postMessage` bridge keyed by `(stateKey, htmlHash, authority)` in `conversation-ui.ts` (skipping `password`/`file` inputs) and restore on mount/load for identical HTML source. |
| **BH-06** | P3 | Focus / Escape Layering | `packages/overlay/src/utils/html-preview-theme.ts`, `packages/overlay/src/components/interactive-artifact/HtmlPreviewFrame.tsx` | Keyboard events inside the sandboxed HTML preview `<iframe>` do not bubble to the parent window, so pressing `Escape` while an embedded input has focus failed to dismiss an expanded HTML preview workspace. | Forward unconsumed `Escape` keydown events from the HTML preview iframe bridge to `window.parent`; in `HtmlPreviewFrame`, verify `event.source === iframeRef.contentWindow` and close the enclosing `[data-artifact-workspace]:popover-open` cleanly via `hidePopover()`. |
| **BH-07** | P3 | Layout Overflow | `packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css` | `.msg-artifact-code` inherited `.file-editor-code .cm-panels:has(.cm-search)` `max-height: min(48%, ...)`, which on a short 2-line editable code artifact inside a narrow Right Dock capped the 3-row Find/Replace panel at ~91px and clipped the Replace controls in half. | Override `.msg-artifact-code .cm-panels:has(.cm-search)` to `max-height: none; overflow-y: visible;` (since `.msg-artifact-code` itself handles scrolling up to `560px`) and add responsive wrapping + `min-width: 0` on `.msg-artifact-code .cm-panel.cm-search` matching `.msg-artifact-diff`. |

---

## Verification Plan

1. **Backend Positive Contract Tests** (`packages/opencorvus/test/harness-slices-bg-bh-astra-remediation.test.ts`):
   - `BG-01`: Mission inbox rejects explicit missing model (with or without variant) with `400 ProviderModelNotFoundError` and persists 0 bogus messages; pre-persisted invalid-model user message settles into ONE canonical terminal error `Message.Assistant` and immediately allows a valid queued successor to run to completion (across active drain, manual resume, and multi-project isolation, with 0 retry storms).
   - `BG-02`: Offline `session fork` / `import` / `debug snapshot` under `"identity"` executes full fork/lineage/part copy with zero `CrossSessionMemoryCoordinator` LLM extraction calls on sibling sessions.
   - `BG-03`: `opencorvus config validate --project` validates an inherited global provider model as `{ valid: true, scope: "project" }`, rejects an unknown model with `ProviderModelNotFoundError`, and preserves sparse `config show --project`.
   - `BG-04`: Malformed on-disk JSONC returns HTTP `409 ConfigJsonError` with exact source location on both `GET`/`PATCH /config` and `/global/config` while preserving file bytes; filesystem read I/O failure throws distinct `ConfigReadError` (HTTP `503`).
   - `BG-05`: OpenAPI `POST /session/{sessionID}/inbox` 400 response schema validates `ProviderModelNotFoundError` and `ConfigCandidateValidationError`.
   - `BG-06`: `Snapshot.trackResult()` and `debug snapshot track` return structured `{ status: "skipped", reason: "snapshot_disabled" }` when disabled and `{ status: "tracked", hash }` when enabled.
   - `BH-02` & `BH-04` backend contracts: `missionRecord` projects canonical `requestText` before and after dispatch; `GET /continuous-goal/mission/:id` emits `X-OpenCorvus-Goal-Owner-Boundary: mission_closed` when stopped and omits it once reopened.
2. **Overlay Pure-Logic Tests** (`packages/overlay/test/slices-bg-bh-coherence.test.ts` — ZERO UI automated tests):
   - `BH-02`: `missionSearchParts` matches dispatched Mission `requestText`.
   - `BH-03`: `shouldRefreshProjectMemoryForRollouts` detects stale `rolloutCount` on filtered & unfiltered rollout loads.
   - `BH-05` & `BH-06`: `prepareHtmlPreviewDocument` injects Escape & state bridge for both fixed-palette and adaptive HTML documents; `previewEscapeRequested` & `previewStateSnapshot` validators verify `event.source === parent/child`; `conversation-ui.ts` HTML preview state cache isolates by `(stateKey, htmlHash, authority)` and resets when HTML changes.
3. **Static & Build Gates**:
   - `bun run --cwd packages/overlay check:i18n`, `check:css-tokens`, `build:vite`
   - `bun run typecheck`, `check:module-topology`, `check:architecture-index`
   - OpenAPI / SDK / website-boundary sync + `api:routes-check --treeish HEAD` + `docs:check --treeish HEAD`
4. **Visible Headed Chrome Real-Machine Visual Verification** (Node.js Playwright `headless: false`, isolated server on fresh free ports using isolated rebuilt `dist-vite` snapshot, every verification screenshot manually inspected via `read_file`):
   - `BH-01`: Draft in `#chatTextarea` -> click Timeline event -> confirm focus moves off `#chatTextarea` onto Timeline -> press `ArrowRight` (navigates timeline!) and `Enter` (draft stays unsent in `#chatTextarea`!).
   - `BH-02`: Create draft Mission with `"staffing"` -> Start/Dispatch -> search `"staffing"` on Missions page -> confirm dispatched Mission matches!
   - `BH-03`: Open Memory & Context with `rolloutCount: 0` -> trigger background rollout arrival -> search/clear rollouts -> confirm header updates to `1 份会话摘要` matching the visible rollout row!
   - `BH-04`: Stop Mission -> click `Goal` -> confirm top-of-form closed-Mission warning is immediately visible without scrolling and `"Start goal"` is disabled; also trigger an error and confirm error `<Feedback>` scrolls visibly into view & receives focus!
   - `BH-05` & `BH-06`: Type `"Check East 54% before release"` in inline HTML preview -> move to Right Dock -> confirm text persists -> edit in Right Dock -> Return Inline -> confirm dock edit persists -> Expand HTML preview -> focus embedded `<input>` -> press `Escape` -> confirm expanded workspace closes cleanly!
   - `BH-07`: Dock editable `code@1` artifact at narrow `1024×760` (`zh-CN` Dark) -> open Find & Replace -> confirm all 3 rows (`查找` + options + `替换`/`全部替换`) render 100% unclipped!

---

## Backfill Record

### Commits

- `c1adef041` — `fix(opencorvus): harden inbox convergence, identity CLI bootstrap, config/snapshot contracts, and Mission/Goal metadata (Slices BG-BH)` (24 files: `BG-01`–`BG-06` + `BH-02`/`BH-04` backend contracts + `packages/opencorvus/test/harness-slices-bg-bh-astra-remediation.test.ts`).
- `5d37fd7e1` — `fix(overlay): resolve Timeline focus safety, Mission search, Project Memory sync, Goal owner-closed UX, HTML preview state/Escape, and docked code search layout (Slice BH)` (15 files: `BH-01`–`BH-07` + `packages/overlay/test/slices-bg-bh-coherence.test.ts`).
- `4139b6f24` & `764a2e3ae` — `chore(sdk,docs,opencorvus): sync OpenAPI, SDK types, API reference docs, and website-boundary declarations from HEAD`.

### Automated Verification Results

- `bun test --cwd packages/opencorvus test/harness-slices-bg-bh-astra-remediation.test.ts --timeout 60000`: **7 pass, 0 fail, 65 expect() calls** (26.13s).
- `bun test --cwd packages/overlay test/slices-bg-bh-coherence.test.ts`: **5 pass, 0 fail, 23 expect() calls** (458ms).
- `bun run --cwd packages/opencorvus typecheck`: **PASS (exit 0)**.
- `bun run --cwd packages/overlay typecheck`: **PASS (exit 0)**.
- `bun run --cwd packages/sdk/js typecheck`: **PASS (exit 0)**.
- `bun run --cwd packages/overlay check:i18n`: **PASS (2 locales, 5992 top-level keys)**.
- `bun run --cwd packages/overlay check:css-tokens`: **PASS (15167 references, 0 violations)**.
- `bun run --cwd packages/overlay build:vite`: **PASS (exit 0, isolated snapshot verified)**.
- `bun run check:module-topology`: **PASS (2098 modules, 0 static cycles, 0 server cycles)**.
- `bun run check:architecture-index`: **PASS (21 current documents indexed, 100 local Markdown targets verified)**.
- `bun run api:routes-check -- --treeish HEAD` & `bun run docs:check -- --treeish HEAD`: Verified cleanly after `764a2e3ae` and final spec commit.

### Visible Headed Chrome Visual Verification (Ports `18636`/`18637`, Isolated `dist-vite`, 0 Page Errors, 0 Surviving Listeners)

All 9 full-viewport screenshots captured in real visible Chrome (`headless: false`, Node.js Playwright) under `C:\Users\hengu\.gemini\antigravity\brain\224c65e9-f209-41ab-bbbc-6b58e23e3c75\scratch\verify-bh\screenshots\` and manually inspected via `read_file`:

1. `01-bh01-timeline-focus-and-enter.png` (`en-US`, Dark, `1440×900`): Clicking a docked Timeline event moves focus off `#chatTextarea` onto `DIV.msg-artifact-timeline` with visible focus ring; `ArrowRight` advances `Launch milestone 1 (e1)` -> `Launch milestone 2 (e2)`; `Enter` leaves `"BH01 unsent draft stay safe"` unsent (`draftDispatchedToModel: 0`).
2. `02-bh02-mission-search-dispatched.png` (`en-US`, Light, `1024×760`): Dispatched Mission `Service review` matches search term `"staffing"` after `pendingPrompt` is cleared (`matchedCount: 1`).
3. `03-bh04-stopped-mission-goal-blocked.png` (`en-US`, Dark, `110%` scale, `1024×760`): Stopped Mission `Atlas planning` renders top-of-form amber owner-closed warning immediately visible (`y: 425.5..492.5` inside popover bottom `674`) and disables `"Start goal"` (`submitDisabled: true`).
4. `04-bh04-async-error-visible-focused.png` (`en-US`, Dark, `110%` scale, `1024×760`): Mid-form race abort returns HTTP `409`; red error `<Feedback>` scrolls visibly into the tall expanded-budgets popover (`errVisibleInViewport: true`) and receives keyboard focus (`errFocused: true`).
5. `05-bh05-html-dock-preserved.png` (`zh-CN`, Light, `1440×900`): Moving interactive HTML preview from Inline to Right Dock preserves `"Check East 54% before release"` inside `#review-note`.
6. `06-bh05-html-inline-returned.png` (`zh-CN`, Light, `1440×900`): Editing `#review-note` to `"Edited in Right Dock 54%"` in Right Dock and clicking `移回对话` preserves the dock edit inline.
7. `07-bh06-html-escape-dismissed.png` (`zh-CN`, Light, `1440×900`): Pressing `Escape` while focused inside the embedded HTML `<input>` cleanly dismisses the expanded popover workspace (`1 -> 0`) and restores focus to `展开`.
8. `08-bh07-code-search-docked-unclipped.png` (`zh-CN`, Dark, `1024×760`): Docked editable `code@1` Find & Replace panel renders 100% unclipped (`panelScrollHeight: 85 === panelClientHeight: 85`, `clipped: false`).
9. `09-bh03-project-memory-synced.png` (`zh-CN`, Light, `1440×900`): Searching `"Atlas"` in `会话交接摘要` silently refreshes `项目 MEMORY.MD` header from empty/`0` to `1 份会话摘要` matching the visible `Atlas handoff 115` row without leaving or reloading Settings.
