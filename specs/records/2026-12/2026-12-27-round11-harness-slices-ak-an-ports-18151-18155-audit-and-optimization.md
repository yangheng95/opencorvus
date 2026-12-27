# Round 11 Harness Real-Machine Audit & Optimization (Slices AK–AN, Ports 18151–18155)

- **Date**: 2026-12-27
- **Branch / Base Commit**: `main` @ `2c2784d17`
- **Audit Mode**: 4 parallel isolated read-only Astra (`codex exec -m gpt-6.3-astra -c model_reasoning_effort=xhigh --ephemeral`) real-machine audits covering Backend & CLI (Slices AK, AL) and visible headed Chromium GUI (Slices AM, AN), followed by root-cause source remediation, strictly positive backend contract tests, and visible headed Chromium post-fix visual verification on isolated port `18155` (mock `18160`).
- **Scope**: 30 confirmed defects (`3 P1`, `17 P2`, `10 P3`) across permissions, scheduler, VCS, file workbench, CLI, skills, provider removal, config layering, modal focus containment, split panes, table/markdown previews, settings, missions, work ledger, and MCP.

---

## Recall

### 1. User Original Request
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. Acceptance Criteria
1. All 4 isolated read-only Astra real-machine audits (**Slices AK–AN**, ports `18151`–`18154`, mocks `18156`–`18159`) complete cleanly with zero repo writes and full teardown (`0 LISTENING` on `18151`–`18160`, `0 %TEMP%\oc-r11-*`).
2. All confirmed defects that lie in zero-collision clean files (30/30 defects verified zero-collision) are fixed at their architectural root causes with single source of truth, zero fallbacks, zero compatibility shims, zero DB schema changes, zero edits to protected files, and zero edits to concurrent foreign dirty files in the shared working tree.
3. Every Phase A backend fix is covered by strictly positive contract tests (`packages/opencorvus/test/harness-round11-astra-remediation.test.ts`, zero negative-assertion tests) plus targeted existing regression suites (`recurrence`, `vcs`, `permission`, `provider-removal`, `config-layer-inheritance`).
4. Static and build gates pass (`typecheck` where unaffected by foreign dirty files, `check:module-topology`, `check:control-lease-owners`, `check:package-topology`, `check:i18n`, `check:css-tokens`, `bun run --cwd packages/overlay build`, `check:renderer-surface`, `check:architecture-index`).
5. Every Phase B Overlay UI fix is visually verified via Node.js visible headed Chromium (`headless: false`, `playwright-core@1.65.2`, `chromium-1255/chrome-win64/chrome.exe`) against an isolated Round 11 verification server (`18155`, mock `18160`), with manual `read_file` inspection of every post-fix screenshot and zero UI automated tests added.
6. Scoped exact-path Git commits (`--only`) preserve all foreign staged & unstaged working-tree edits, followed by `--treeish HEAD` OpenAPI/SDK/docs/topology checks, `git fetch origin main`, merge, `origin/main..HEAD` audit, and `git push origin main` through `.husky/pre-push` (never `--no-verify`; report transparently if any external foreign dirty file blocks pre-push).

### 3. Hard Constraints (`AGENTS.md`)
- Persist `Recall` and remediation plan in `specs/` before modifying any source code; re-read `Recall` after context compaction.
- Single current implementation and single source of truth; no fallback paths, no legacy compatibility shims, no shadow state, no synthetic/hidden messages, no host-side gates teaching LLM tool selection.
- Strictly positive contract tests only; zero negative tests ("does not happen / not called / absent").
- Zero UI automated tests (no DOM/component render tests, snapshots, Playwright tests, or pixel-diff assertions); UI delivery uses real visible GUI interaction, screenshots, and manual visual inspection.
- Preserve all concurrent foreign working-tree changes in `git status --short`; never use `git reset`, `git clean`, whole-repo restore, `git rebase`, `git push --force`, or `--no-verify`.
- No edits to `i18n/en-US.json` or `i18n/zh-CN.json` (both are foreign dirty in the shared working tree); reuse existing localized keys everywhere.

### 4. Read Materials & Full-Repo Search Summary
- **Astra Reports & Screenshots Read**:
  - `scratch/round11/slice-ak/report.md` (639 HTTP, 3,339 SSE, 199 SQLite checks -> 3 defects: `AK-01..03`)
  - `scratch/round11/slice-al/report.md` (308 HTTP, 51 CLI runs, 49 FS/SQLite checks -> 9 defects: `AL-01..09`)
  - `scratch/round11/slice-am/report.md` + all 9 defect PNGs visually inspected (`AM-01..09`)
  - `scratch/round11/slice-an/report.md` + 6 key defect PNGs visually inspected (`AN-01..09`)
- **Backend Source Inspected**:
  - `packages/opencorvus/src/permission/{authority-execution.ts,policy-rules.ts,authority-ledger.ts}`
  - `packages/opencorvus/src/scheduler/{automation-fire-frontier.ts,recurrence.ts}`
  - `packages/opencorvus/src/project/vcs.ts`
  - `packages/opencorvus/src/file/{index.ts,read.ts,paths.ts}`
  - `packages/opencorvus/src/cli/{cmd/export.ts,cmd/session.ts,cmd/stats.ts,execution/export.ts}`
  - `packages/opencorvus/src/skill/{manager.ts,publication-recovery.ts,installed-inventory.ts}`
  - `packages/opencorvus/src/provider/removal.ts`
  - `packages/opencorvus/src/config/{project-write.ts,project.ts,read.ts}` & `packages/opencorvus/src/server/routes/config.ts`
  - `packages/opencorvus/src/util/filesystem.ts`
- **Overlay Source Inspected**:
  - `packages/overlay/src/app/{shortcuts.ts,navigation.ts,ledger-missions.ts}`
  - `packages/overlay/src/services/{file-workbench.ts,file-workbench/documents.ts,permission-mode.ts,config.ts}`
  - `packages/overlay/src/components/{QuickOpenDialog.tsx,ui/Dialog.tsx,ui/editor-reveal.ts,ui/ArmedConfirmButton.tsx}`
  - `packages/overlay/src/components/{DiffView.hunks.tsx,FileEditorPane.tsx,FileEditorPane.header.tsx,FileEditorPane.comparison.tsx,FileEditorPane.leave.tsx,FileEditorPane.persistence.ts,MarkdownOutline.tsx,WorkspaceTablePreview.tsx,interactive-artifact/TableArtifact.tsx}`
  - `packages/overlay/src/components/right-dock/{views.tsx,views.body.tsx,controller.ts}` & `packages/overlay/src/utils/right-dock-focus.ts`
  - `packages/overlay/src/components/{InteractionDialogHost.tsx,InteractionCard.tsx,MissionCreateDialog.tsx}`
  - `packages/overlay/src/components/settings/providers/{views.tsx,controller.ts,provider-connections.ts}` & `styles/surfaces/settings.09-providers.css`
  - `packages/overlay/src/components/settings/skill-market/mcp-controller.ts`
  - `packages/overlay/src/components/work-ledger/{row-actions.ts,rows.tsx,views.tsx}`
- **Full-Repo Collision & Cross-Reference Searches**:
  - `git status --short` + `git diff --cached --name-only`: confirmed foreign dirty files (`server/routes/vcs.ts`, `server/routes/experimental.ts`, `cli/cmd/ledger.ts`, `cli/cmd/mission.ts`, `session/inbox-replay.ts`, `artifact-space/**`, `work-ledger/projection.ts`, `WorkspacePanels.tsx`, `dock.ts`, `work-ledger-actions.ts`, `DiffView.tsx`, `FileEditorPane.{body,controller,document-preview,draft-actions}.*`, `store/right-dock.ts`, `i18n/{en-US,zh-CN}.json`, `ChangesPanel.tsx`, `PermissionsPanel.tsx`, `packages/sdk/js/src/gen/**`, etc.). All 30 Round 11 target files are 100% clean.
  - `rg` across `packages/opencorvus/`: verified all callers of `restoreScheduledAutomationFireFrontierInTransaction`, `evaluatePermissionRules`, `decision_slot`, `OPENCORVUS_DISABLE_PROJECT_CONFIG`, `UNTIL`, and `relativePathFor`; verified `Dialog` `mount=` usage in `packages/overlay/src/`.

---

## Horizontal Audits of Shared Mechanisms

1. **Permission Policy Precedence (`AK-01`)**:
   - Audited all admission, reply, inline fast-path, durable continuation, and restart-recovery entry points in `permission/authority-execution.ts` and `permission/policy-rules.ts`.
   - Shared root cause: explicit `deny` rules were evaluated only during fresh request admission (`authorize`), not when replying to an existing pending request (`replyValidated`) and not before recording first `execution_started` on a pre-approved / restarted continuation (`authorizeAndExecute`). Additionally, `extractCommand` in `policy-rules.ts` read only `input.args.command`, omitting `scope.resource` when `replyValidated` evaluates without `args`.
   - Fix covers all entry points (reply + pre-execution recovery + bash/non-bash rule extraction) while respecting the `decision_slot` uniqueness invariant (`denied` on unsettled pending reply; `stale` retirement + `RejectedError(..., "automatic")` before first `execution_started` when `decision_slot` was already claimed before restart).
2. **Scheduler Fire Frontier & Recurrence Boundaries (`AK-02`, `AK-03`)**:
   - Audited all 3 callers of `restoreScheduledAutomationFireFrontierInTransaction` (`recurring.ts:168`, `recurring.ts:372`, `failure.ts:93`).
   - Shared root cause: eligibility filtering (`eligibleRecurringRevisions`, which excludes deleted sessions) ran before checking whether a committed unsettled scheduled `Fire` already existed; manual execution cleared the frontier and left the committed scheduled fire stranded instead of letting ordinary claim/settlement emit `target_deleted` once.
   - Recurrence `UNTIL` accepted date-only/floating strings against anchored `DTSTART`, which `rrule` silently evaluated as midnight UTC and dropped same-day/future occurrences.
3. **Host-Aware Canonical Path & Lossless Text Contracts (`AL-02`, `AL-03`, `AL-05`, `AL-06`, `AL-07`)**:
   - Audited `file/index.ts`, `file/read.ts`, `file/paths.ts`, `skill/manager.ts`, `skill/publication-recovery.ts`, and `skill/installed-inventory.ts`.
   - Unified lossless text validation across `create` and `writeText`, exact whitespace-sensitive diff generation, true on-disk casing resolution for Git baseline reads on Windows, canonical POSIX relative `path` reporting in `File.Node`, and filesystem-aware canonical path matching/deduplication for local skill paths.
4. **Modal Focus Containment & Async Focus Stewardship (`AM-01..09`, `AN-03..09`)**:
   - Audited `Dialog.tsx`, `InteractionDialogHost.tsx`, `QuickOpenDialog.tsx`, `shortcuts.ts`, `FileEditorPane.*`, `right-dock/*`, `WorkspaceTablePreview.tsx`, `TableArtifact.tsx`, `MissionCreateDialog.tsx`, `InteractionCard.tsx`, `navigation.ts`, `ledger-missions.ts`, `work-ledger/row-actions.ts`, and `mcp-controller.ts`.
   - Shared root causes:
     - Modal dialogs relied on `aria-hidden` without marking non-dialog `document.body` siblings `inert`, allowing Chromium native `Tab` from `BODY` to escape behind modals (`AM-03`); `InteractionDialogHost` rendered a full-scrim opaque dialog with `modal={false}` (`AN-04`).
     - Split-pane and quick-open actions targeted the first active DOM node or `rightDockActiveTabID()` rather than the exact opened or focused pane (`AM-01`, `AM-02`, `AM-05`).
     - Transient controls (`HunkActions`, dirty reload, split close `×`, `Save all`, inline `InteractionCard`, sidebar Archive, MCP Delete) unmounted while holding focus without transferring focus to a stable surviving target — or stole focus unconditionally after the operator moved on (`AN-09`).

---

## Complete 30-Defect Remediation Matrix

| ID | Sev | Area | Target Files (All Clean) | Root-Cause Fix |
|---|---|---|---|---|
| **AK-01** | P1 | Permissions | `packages/opencorvus/src/permission/authority-execution.ts`, `policy-rules.ts` | Enforce live `permission_rules.deny` in `replyValidated` (settling pending as `denied`, no resume) and before first `execution_started` in `authorizeAndExecute` (retiring pre-execution authority and throwing `RejectedError(..., "automatic")`); support bash command extraction from `scope.resource` as fallback when `args` omitted. |
| **AK-02** | P2 | Scheduler | `packages/opencorvus/src/scheduler/automation-fire-frontier.ts` | In `restoreScheduledAutomationFireFrontierInTransaction`, restore an already-committed unsettled scheduled `fire` (when not paused) before applying `eligibleRecurringRevisions` for successor creation, so manual runs never strand a scheduled fire past session deletion. |
| **AK-03** | P2 | Scheduler | `packages/opencorvus/src/scheduler/recurrence.ts` | Reject date-only and floating `UNTIL` values against anchored `DTSTART`; require explicit UTC `YYYYMMDDTHHMMSSZ` (400 `InvalidAutomationRecurrenceError`). |
| **AL-01** | P2 | VCS | `packages/opencorvus/src/project/vcs.ts` | Validate `expectedEntries` on ordinary `POST /vcs/stage` regardless of `resolveConflicts` (rejecting stale revision/entryIdentity with `ReviewConflict` 409 and unknown/duplicate paths with 400). |
| **AL-02** | P2 | File API | `packages/opencorvus/src/file/index.ts` | Validate `File.create` text content with `assertLosslessEditableText` (rejecting NUL bytes and unpaired surrogates consistently with `writeText`). |
| **AL-03** | P2 | File API | `packages/opencorvus/src/file/read.ts` | Remove `ignoreWhitespace: true` from `structuredPatch` in `File.read` so whitespace-only edits produce real diff hunks. |
| **AL-04** | P2 | CLI | `packages/opencorvus/src/cli/cmd/export.ts`, `cli/cmd/session.ts`, `cli/execution/export.ts` | Coerce `--format` as single scalar choice (rejecting duplicate `--format` flags before target/output setup); add exhaustive runtime format validation in `exportSession`. |
| **AL-05** | P2 | File API | `packages/opencorvus/src/file/read.ts` | Resolve true on-disk canonical casing (`realpath.native` on Windows) relative to canonical worktree in `readGitFileBaseline` so case-variant paths return accurate diffs on case-insensitive filesystems. |
| **AL-06** | P2 | Skills | `packages/opencorvus/src/skill/manager.ts`, `publication-recovery.ts`, `installed-inventory.ts` | Use canonical filesystem-aware path identity (`Filesystem.normalizeForCompare(path.resolve(...))`) for local skill path storage, deduplication, conflict detection, and removal. |
| **AL-07** | P3 | File API | `packages/opencorvus/src/file/paths.ts` | Return forward-slash project-relative `path` from `relativePathFor` across all platforms while keeping native OS `absolute`. |
| **AL-08** | P3 | VCS | `packages/opencorvus/src/project/vcs.ts` | Distinguish dirty-worktree empty-index error message when `stageAll: false` (`"vcs commit with stageAll=false requires staged changes"`) from clean worktree (`"vcs commit requires working-tree changes"`). |
| **AL-09** | P3 | CLI | `packages/opencorvus/src/cli/cmd/stats.ts` | Validate `--days`, `--tools`, and `--models` in yargs builder `.coerce(...)` (including rejecting duplicate array values) so bad CLI flags fail cleanly without stack traces. |
| **AN-01** | P1 | Providers | `packages/opencorvus/src/provider/removal.ts` | Add `sessionNotDeletedSql(SessionTable.id)` filter in `clearRemovedProviderSessionOverlays` matching `clearRemovedGlobalProviderSessionOverlays`. |
| **AN-02** | P2 | Config / Permissions | `packages/opencorvus/src/server/routes/config.ts`, `packages/overlay/src/services/permission-mode.ts` | Reject `PATCH /config` patches setting `permission_mode` when `Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG` is true (400 before writing dead project config), and surface warning in `permission-mode.ts` if an effective returned mode still differs from requested mode. |
| **AM-01** | P1 | Quick Open / Split | `packages/overlay/src/components/QuickOpenDialog.tsx`, `services/file-workbench/documents.ts`, `services/file-workbench.ts` | Track exact target `tabID` opened by Quick Open and focus `#centerWorkbenchFile-<tabID>` instead of first active view, so `Alt+Enter` split opens always focus the secondary pane editor. |
| **AM-02** | P2 | Split Shortcuts | `packages/overlay/src/app/shortcuts.ts` | Resolve `Ctrl+Alt+W` target tab from focused `.center-workbench-view[data-active="true"]` (secondary split pane if focused) before falling back to `rightDockActiveTabID()`. |
| **AM-03** | P2 | Compare / Modal | `packages/overlay/src/components/FileEditorPane.persistence.ts`, `FileEditorPane.comparison.tsx`, `components/ui/Dialog.tsx` | Transfer focus inside Compare dialog to next surviving hunk / Adopt disk base / Close after hunk decision removes active button; make `Dialog.tsx` mark non-dialog `document.body` siblings `inert` while any modal dialog is open. |
| **AM-04** | P2 | Table Preview | `packages/overlay/src/components/WorkspaceTablePreview.tsx`, `components/interactive-artifact/TableArtifact.tsx` | Reveal focused cells and newly mounted cell `<textarea>` below sticky `thead` using `computeScrollRevealTop` before `focus({ preventScroll: true })`. |
| **AM-05** | P2 | Quick Open Line Jump | `packages/overlay/src/components/QuickOpenDialog.tsx`, `components/ui/editor-reveal.ts` | For line/symbol jumps (and while an editor is still loading), wait for `.cm-content` / textarea rather than focusing header `button.file-editor-copy-path`; stop if user intentionally moves focus elsewhere. |
| **AM-06** | P3 | Markdown Outline | `packages/overlay/src/components/MarkdownOutline.tsx`, `FileEditorPane.tsx`, `FileEditorPane.header.tsx` | Track active Markdown preview section on outline selection and preview scroll; mark active outline button with `aria-current="location"` and reflect active preview heading & line number in the header breadcrumb and line badge. |
| **AM-07** | P3 | Dirty Reload Focus | `packages/overlay/src/components/FileEditorPane.persistence.ts` | Restore focus to the reloaded pane's editor after explicit dirty reload (`Discard and reload` or `Save and reload`) completes if focus dropped to `BODY`. |
| **AM-08** | P3 | Split Close Focus | `packages/overlay/src/components/right-dock/views.body.tsx` | Restore focus to the surviving primary pane editor (or dock focus target) when closing secondary split pane via `×`. |
| **AM-09** | P3 | Save All Focus | `packages/overlay/src/components/right-dock/views.tsx`, `controller.ts` | Keep `Save all` mounted while batch save is in flight and restore focus to the originating editor (tracked via dock `focusin`) on completion if user hasn't moved focus elsewhere. |
| **AN-03** | P2 | Providers Confirm | `packages/overlay/src/components/settings/providers/views.tsx`, `styles/surfaces/settings.09-providers.css` | Place armed shared-credential warning in grid row right under `main actions` (for both custom and catalog rows), auto-scroll warning into view on arming, and visually distinguish Disconnect's armed button with warning icon + confirm emphasis. |
| **AN-04** | P2 | Interaction Modal | `packages/overlay/src/components/InteractionDialogHost.tsx` | Set `modal={true}` on `#interactionDialog` so its scrim and modal focus scope prevent `Shift+Tab` from reaching occluded background controls. |
| **AN-05** | P2 | Mission Create Resize | `packages/overlay/src/components/MissionCreateDialog.tsx` | Observe dialog form/list size via `ResizeObserver` while open and reveal any focused control inside the form on resize using nearest-edge scroll. |
| **AN-06** | P2 | Inline Interaction Focus | `packages/overlay/src/components/InteractionCard.tsx` | When an inline permission/question reply succeeds and unmounts the card while the same conversation remains active and user did not move focus elsewhere, restore focus to `#solidChatComposer textarea`. |
| **AN-07** | P3 | Mission Dispatch Focus | `packages/overlay/src/app/navigation.ts`, `app/ledger-missions.ts` | Export `focusReadyComposerForSelection` from `navigation.ts` and invoke it after `openMissionSession` in `dispatchMissionBoardDraft` and `createMissionBoardWithAI`. |
| **AN-08** | P3 | Sidebar Archive Focus | `packages/overlay/src/components/work-ledger/row-actions.ts` | Capture surviving adjacent sidebar row button (or project heading) before archiving a row and restore focus after removal if focus dropped to `BODY` or stayed on the removed row. |
| **AN-09** | P3 | MCP Async Delete Focus | `packages/overlay/src/components/settings/skill-market/mcp-controller.ts` | Only focus `mcpStatusHeading` after async single/bulk MCP delete when focus remained on the pending trigger or dropped to `BODY`; never steal focus after the operator tabs elsewhere. |

---

## Verification Ledger

### 1. Backend Positive Contract Tests & Targeted Regressions (`85/85 PASS`, `0 fail`)
- `bun test packages/opencorvus/test/harness-round11-astra-remediation.test.ts` — **9/9 PASS** (`49 expect()` calls, exit 0), strictly positive contract tests verifying all 14 backend fixes (`AK-01..03`, `AL-01..09`, `AN-01`, `AN-02`).
- `bun test packages/opencorvus/test/scheduler-recurrence-contract.test.ts` — **14/14 PASS** (`47 expect()` calls, exit 0), confirming strict UTC `UNTIL` enforcement plus `Recurrence.normalize()` round-trip preservation when `TZID` is present.
- `bun test packages/opencorvus/test/config-layer-inheritance.test.ts` — **36/36 PASS** (`120 expect()` calls, exit 0).
- `bun test packages/opencorvus/test/permission-continuation-recovery.test.ts` — **9/9 PASS** (`23 expect()` calls, exit 0).
- `bun test packages/opencorvus/test/project/vcs-granular.test.ts` — **5/5 PASS** (`51 expect()` calls, exit 0).
- `bun test packages/opencorvus/test/server/file-read-identity.test.ts` — **12/12 PASS** (`112 expect()` calls, exit 0).

### 2. Typecheck, Build & Static Topology Gates
- `bun run --cwd packages/opencorvus typecheck` — **PASSED** (`0 errors`, exit 0).
- `bun run --cwd packages/overlay typecheck` — **PASSED** (`0 errors`, exit 0).
- `bun run --cwd packages/overlay build` — **PASSED** (`main-nIH3xM7A.js` + `check:renderer-surface` passed: `1 assignment, 1 declared global`).
- `bun run --cwd packages/overlay check:i18n` — **PASSED** (`2 locales, 5943 top-level keys`).
- `bun run --cwd packages/overlay check:css-tokens` — **0 errors** in Round 11 edited stylesheets (`button.css`, `settings.09-providers.css`; only 2 pre-existing unrelated errors in foreign dirty `queue-dock.css:32` and `usage.05-insights.css:97`).
- `bun run check:module-topology` — **PASSED** (`2072 modules, 12070 static edges, static cycles 0; server cycles 0; 11 clean imports passed`).
- `bun run check:control-lease-owners` — **PASSED** (`21 owners, 23 acquire sites, all declared`).
- `bun run check:package-topology` — **PASSED** (`10 workspace packages, no dependency or generation cycle, bun.lock inputs aligned`).

### 3. Visible Headed Chromium (`headless: false`) Post-Fix Visual Verification (Isolated Port `18155`, Mock `18160`)
- Verified via Node.js + `playwright-core@1.65.2` + visible Chromium window (`chromium-1255/chrome-win64/chrome.exe`, `headless: false`).
- **Result**: **15/15** Phase B UI defects (`AM-01..09`, `AN-03..09`) PASSED behavioral & visual checks with **0 uncaught page errors** (`PAGE_ERRORS: []`); all 14 post-fix screenshots manually visually inspected via `read_file` in `scratch/round11/verify-shots/`:
  - `AM-01` (`am01-split-typing.png`): `Alt+Enter` split open waited for secondary `second.ts` pane load (`data-loading`) and typed `//SPLIT_OK ` directly into secondary editor while primary `app.ts` stayed untouched.
  - `AM-02` (`am02-split-close-target.png`): `Ctrl+Alt+W` while focused inside secondary split pane closed `second.ts` and retained primary `app.ts`.
  - `AM-03` (`am03-compare-modal-focus.png`): Compare dialog hunk decision transferred focus to `file-comparison-adopt-disk-base` (`Tab` -> `Close` stayed inside modal; `bgInert: true` on non-dialog `document.body` siblings).
  - `AM-04` (`am04-csv-sticky-edit.png`): Focused CSV cell (`TRACK-12`) and newly mounted `<textarea>` scrolled cleanly below sticky `thead` (`editorTop: 486`).
  - `AM-05` (`am05-quick-line.png`): Quick Open line jump (`app.ts:21`) placed caret at `Ln 21, Col 1` inside `.cm-content` instead of header copy button.
  - `AM-06` (`am06-markdown-outline.png`): Markdown outline click & preview scroll marked active section (`7 · Rollout`) with `aria-current="location"` + `data-active="true"`, updating header breadcrumb (`h2 7 · Rollout`) and line badge (`L95`).
  - `AM-07` (`am07-dirty-reload-focus.png`): Explicit `Discard and reload` loaded `"disk-changed"` and restored focus inside `.cm-content`.
  - `AM-08` (`am08-split-close-focus.png`): Clicking secondary split pane `×` restored focus into primary `app.ts` `.cm-content`.
  - `AM-09` (`am09-save-all-focus.png`): `Save all` stayed mounted during save (`Saved 2 · Failed 0`) and restored focus to line 3 of originating `second.ts` `.cm-content`.
  - `AN-03` (`an03-provider-armed-warning.png`): Armed `Disconnect` rendered solid danger emphasis + warning icon (`error-reason`) with warning banner directly beneath row header inside the 720px viewport.
  - `AN-04` (`an04-interaction-modal.png`): `#interactionDialog` (`modal={true}`) trapped `Shift+Tab` × 8 inside the Permission Request dialog (`escapedInteractionModal: false`).
  - `AN-05` (`an05-mission-create-resize.png`): Resizing `1440×900 -> 1280×720` kept focused `Generate Expert Squads` checkbox scrolled into view (`rowTop: 576..rowBottom: 637` within `formBottom: 641`).
  - `AN-06` (`an06-inline-reply-focus.png`): Inline permission reply unmounted the card and restored focus ring cleanly to `#solidChatComposer textarea`.
  - `AN-07` (`an07-mission-dispatch-focus.png`): Dispatching a Mission board draft (`Start`) opened the mission session and focused `#solidChatComposer textarea`.
  - `AN-08` (`an08-sidebar-archive-focus.png`): Archiving `R11 Chat Archive Target` restored focus to surviving adjacent row `R11 Chat Primary`.
  - `AN-09` (`an09-mcp-delete-no-steal.png`): Delayed MCP delete did not steal focus after operator moved to Settings `Search` input.
- **Full Process & Temp Teardown Verified**: `0 LISTENING` sockets on ports `18151`–`18160`, `0` `%TEMP%\oc-r11-*` directories remaining.
