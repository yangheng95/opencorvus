# Right Dock Gap Closure, File Explorer Git Status Badges, and Audit Hardening

## Recall

### User Request
> 分析现在的opencorvus的右侧栏相比于sota缺乏了那些feature，有哪些不成熟的地方，给出完整成熟的重构方案并实施。

### User Follow-Up Decisions
1. First confirmation: Wait for the concurrent Right Dock refactoring task (`specs/records/2026-12/2026-12-18-right-dock-sota-refactor.md`) to finish and commit, thoroughly audit its implementation and tests, then close all remaining State-of-the-Art (SOTA) gaps and defects (true multi-file editor tabs, File Explorer Git status badges, `TitlebarMenubar` layout reset, shortcut/terminal/diff/search hardening, and live Graphical User Interface (GUI) visual verification).
2. Second confirmation (after the parallel Right Dock task remained uncommitted for >19 minutes since its last edit at `22:12:01`): Proceed immediately on **non-colliding files only** (Phase A: File Explorer Git status badges + service + unit tests), and defer colliding Right Dock core files (`RightDock.tsx`, `main.tsx`, `file-workbench.ts`, `FileEditorPane.tsx`, `TerminalPanel.tsx`, `WorkspaceSearchPanel.tsx`, `ChangesPanel.tsx`, `diff.ts`, `routes/file.ts`, `TitlebarMenubar.tsx`, i18n/surface CSS, and `specs/` index READMEs) to Phase B once the parallel task commits.

### Acceptance Criteria & Hard Constraints
- Every capability has a single source of truth; zero fallback paths, shadow state, or parallel configs.
- Full localization across `en-US` and `zh-CN` for all visible text, tooltips, empty states, status markers, and accessible labels.
- Strictly positive non-User-Interface (non-UI) unit tests only; no UI automated tests (no Document Object Model (DOM) render tests, Playwright test specs, snapshots, or source copy assertions).
- Live visual acceptance must run via a visible Chromium window (`headless: false`) using Node.js Playwright (never Bun on Windows) against an isolated server, capturing and inspecting real screenshots via `read_file`.
- Preserve all unrelated workspace changes; never stage, revert, or overwrite colliding files while another task holds uncommitted edits in them.
- All modified/created task files must be committed cleanly (no `--no-verify`) and auto-pushed after merging upstream.

### Files Read & Codebase Search Evidence
- Architecture & specs: `specs/current/architecture/07-panel.md`, `specs/records/2026-12/2026-12-18-unified-right-dock-opener.md`, `specs/records/2026-12/2026-12-18-right-dock-sota-refactor.md`.
- Backend: `packages/opencorvus/src/file/{index,ripgrep}.ts`, `packages/opencorvus/src/project/vcs.ts`, `packages/opencorvus/src/server/{project-route-context,routes/file,routes/pty,routes/terminal}.ts`, `packages/opencorvus/src/system-terminal/profile.ts`, `packages/opencorvus/src/pty/{index,host}.ts`.
- Overlay: `packages/overlay/src/store/right-dock.ts`, `packages/overlay/src/services/{file-workbench,pty,workspace-search,diff,workspace}.ts`, `packages/overlay/src/components/{RightDock,TerminalPanel,WorkspaceSearchPanel,ChangesPanel,FileEditorPane,FileExplorerPanel,ChatHeaderRightDockToggle,CommandPalette,App}.tsx`, `packages/overlay/src/components/ui/FileRow.tsx`, `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx`, `packages/overlay/src/main.tsx`, `packages/overlay/src/styles/primitives/file-row.css`, `packages/overlay/src/styles/surfaces/{workspace,changes,inspector}.css`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`.
- Tests verified (read-only audit):
  - `packages/opencorvus/test/server/{file-read-identity,file-find-options,pty-project-identity}.test.ts` (all pass)
  - `packages/opencorvus/test/terminal-profile-preservation.test.ts` (3/3 pass via `bun run --cwd packages/opencorvus test`)
  - `packages/overlay/test/{right-dock-store,pty-service,workspace-search-service,diff-vcs-working-tree,file-workbench-mutation,file-workbench-revision,right-dock-artifact,workspace-file-identity}.test.ts` (all pass)
  - `packages/overlay/test/workspace-admission.test.ts` (read to verify existing admission expectations)
  - Static checks: `check:i18n` (4310 keys), `check:css-tokens`, `docs:check` (392 ops), `check:architecture-index` (20 docs) — all pass.

---

## Audit Findings on Parallel Right Dock Implementation

### Verified Strengths
1. Backend backward compatibility preserved: `GET /find` kept default `limit = 10` (`packages/opencorvus/src/server/routes/file.ts:72`), preserving `file-read-identity.test.ts`.
2. Terminal profile preservation contract intact: `TerminalProfile.list()` preserves explicit `default_profile_id` error semantics (`packages/opencorvus/src/system-terminal/profile.ts:110-126`).
3. PTY (Pseudo-Terminal) & terminal profile routes registered under `identity` project authority (`project-route-context.ts`), allowing Integrated Terminal to start without an executable Large Language Model (LLM).
4. Solid foundation for `RightDock` tab store (pinning, drag-reorder, closed-tab history, focus expand mode), `TerminalPanel` (multi-instance xterm.js + FitAddon + SearchAddon), `WorkspaceSearchPanel` (UTF-8 byte-to-UTF-16 highlight conversion, file grouping, cancellation), and `ChangesPanel` (`Session` / `Git` / `Branch` switcher).

### Remaining SOTA Gaps & Concrete Defects

| # | Area | Severity | Observable Evidence & Root Cause | Phase |
|---|------|----------|----------------------------------|-------|
| 1 | **File Explorer Git Status Badges** | High (Feature Gap) | `GET /file/status` (`packages/opencorvus/src/file/index.ts:874`) is already implemented, runs under `identity` authority, and returns `[]` cleanly on non-Git directories, but `FileExplorerPanel.tsx` never queries or renders Git change markers (`M`/`A`/`D` on files, changed-descendant indicator on ancestor folders). | **Phase A (Non-Colliding)** |
| 2 | **True Multi-File Editor Tabs** | High (Feature Gap) | `file-workbench.ts` remains single-slot (`selectedFileTarget` + `recentFileTargets` dropdown). Opening file B replaces file A and prompts to discard/save instead of holding simultaneous independent `FileEditorPane` tabs (`file:<tabID>`) with independent drafts, undo stacks, per-tab dirty dots, and shortest-distinct-path title disambiguation (`shortestDistinctPathSuffixLengths`). Also `main.tsx:3779` passes `filePathLabel(target.path)` (full path) instead of disambiguated basename as tab title. | Phase B |
| 3 | **Same-Project Conversation Switch File Lifecycle & Global Launcher Scope** | High (Defect) | `workspace.ts:1071-1078` only retains open files when `target === "project-launch"`, so switching between two chats in the **same project** still calls `closeFileEditor()`, contradicting `WORKSPACE_SCOPED_PANELS` in `right-dock.ts:46`. Additionally, `openGlobalComposer` (`main.tsx:1123`) passes `targetDirectory = undefined` to `resetCenterWorkbenchToPrimaryPanel`, misclassifying leaving a project for the global launcher as `"same-project"`. | Phase B |
| 4 | **Browser-Conflicting Web `/ui/` Shortcuts** | High (Defect) | `main.tsx:4350` binds `Ctrl+Shift+W` (which closes the entire Chromium browser window in Web `/ui/` mode and cannot be `preventDefault`ed) and `main.tsx:4330` binds `Ctrl+Shift+B` (which conflicts with Chromium's Bookmarks Bar toggle). | Phase B |
| 5 | **Integrated Terminal Key Routing & Theme Seam** | Medium (Defect) | `TerminalPanel.tsx` does not install `terminal.attachCustomKeyEventHandler`: pressing `Ctrl+F` leaks `\x06` to the shell before opening search, `Ctrl+K` leaks `\x0b`, and `Ctrl+Shift+C`/`Ctrl+Shift+V` (or `Ctrl+C` with selection) do not copy/paste cleanly. Furthermore, `inspector.css:2945` sets `.terminal-panel__viewport` to `var(--surface-inset)` while `TerminalPanel.tsx:58` sets xterm's canvas background to `var(--chat-canvas)`, creating a visible two-tone seam; and `flushInputQueue` swallows PTY write errors silently. | Phase B |
| 6 | **Workspace Search Brace-Glob Bug** | Medium (Defect) | `routes/file.ts:65` splits `query.glob` with `.split(",")`, which breaks ripgrep brace globs like `*.{ts,tsx}` into invalid fragments `["*.{ts", "tsx}"]`. | Phase B |
| 7 | **VCS Diff Empty Added/Deleted Text File Misclassification** | Medium (Defect) | `diff.ts:523-546`: for a 0-byte empty added or deleted text file, `GET /vcs/diff` emits a non-empty `patch` header without an `@@` hunk (`additions === 0 && deletions === 0`). `reconstructUnifiedPatchSides` returns `null`, causing `vcsDiffToChangeGroups` to misclassify the empty text file as `isText: false` (binary). | Phase B |
| 8 | **`TitlebarMenubar` `resetLayout()` Incomplete** | Medium (Defect) | `TitlebarMenubar.tsx:335` resets `sidebarWidth` and `sidebarCollapsed` but omits `rightDockWidth` (now clean after `04dbd1eac` -> **Phase A**) and `rightDockExpanded` (depends on uncommitted `store/right-dock.ts` -> **Phase B**). | **Phase A (`rightDockWidth`) / Phase B (`rightDockExpanded`)** |
| 9 | **Minor Dead Code / Duplicate CSS** | Low | Duplicate `.file-editor-recent-item__check` rule in `inspector.css:2828` and `workspace.css`; redundant identical ternary branches in `right-dock.ts:224` and `diff.ts:511`. | Phase B |

---

## Phase A Design: File Explorer Git Status Badges (Zero-Collision Scope)

### Files Touched in Phase A
1. **New**: `packages/overlay/src/services/file-git-status.ts`
2. **New**: `packages/overlay/test/file-git-status.test.ts`
3. **Modified (clean on HEAD)**: `packages/overlay/src/components/FileExplorerPanel.tsx`
4. **Modified (clean on HEAD)**: `packages/overlay/src/styles/primitives/file-row.css`
5. **Modified (clean on HEAD after `04dbd1eac`)**: `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx` (reset `rightDockWidth: null` in `resetLayout()` alongside `sidebarWidth` and `sidebarCollapsed`; `setRightDockExpanded(false)` deferred to Phase B so Phase A compiles cleanly against `HEAD` without depending on uncommitted `store/right-dock.ts` exports)
6. **New**: `specs/records/2026-12/2026-12-18-right-dock-gap-closure-and-explorer-git-status.md` (index README updates deferred to Phase B to avoid colliding with parallel edits to `specs/README.md` and `specs/records/2026-12/README.md`).

### Data Flow & Contracts
1. **Transport**: `loadProjectGitStatus(directory, { authority, signal })` calls `GET /file/status?directory=<directory>` via `apiJson(projectScopedPath("file/status", directory), { authority, signal })`.
   - Backend route `GET /file/status` is already registered in `PROJECT_IDENTITY_ROUTE_KEYS` (`packages/opencorvus/src/server/project-route-context.ts:12`) and returns `[]` for non-Git directories (`packages/opencorvus/src/file/index.ts:875`).
   - On Windows, `File.status()` calls `path.normalize(file)` which produces backslashes (`src\app.ts`). `indexProjectGitStatus` normalizes every path through `normalizeProjectFilePath(entry.path, directory)` and computes case-insensitive lookup keys when `isWindowsPath(directory)` is true.
2. **Indexing & Ancestor Propagation**:
   - `fileStatusByPath: ReadonlyMap<string, FileGitStatus>` stores each changed file's exact status (`"added" | "modified" | "deleted"`).
   - `directoryStatusByPath: ReadonlyMap<string, FileGitStatus>` propagates every changed file up through all non-root ancestor folders (e.g. `packages/overlay/src/app.ts` marks `packages/overlay/src`, `packages/overlay`, and `packages`).
   - Priority when a directory contains mixed descendant statuses: `modified` > `added` > `deleted` (consistent with SOTA editors where modified work takes visual precedence, followed by new files, then deletions).
3. **Refresh Lifecycle in `FileExplorerPanel.tsx`**:
   - Initial load when `active()` and `directory()` are set (cancelled cleanly on scope/directory/authority change or unmount via `AbortController`).
   - Debounced refresh (`200ms`) on:
     - Any `work-ledger.file-changed` event for the active project (including content-only edits where `affectsMembership === false`).
     - `work-ledger.changed` with `sourceType === "vcs.branch.updated"` for the active project.
     - `work-ledger.connected` stream reconnection.
     - `fileWorkbenchRevision()` increments (local editor saves and Explorer mutations).
   - Immediate refresh awaited in parallel with directory refresh on manual Refresh button (`refreshVisibleDirectories`) so `"Explorer refreshed."` never settles before Git status catches up, plus refresh on existing 15s active directory polling (`refreshActiveDirectoryListings`).
   - Non-blocking error handling: transient `GET /file/status` errors never hide or break the directory tree; stale statuses are cleared on project switch.
4. **Presentation & Accessibility**:
   - Reuses existing `en-US` / `zh-CN` i18n keys (`files.status.added`, `files.status.modified`, `files.status.deleted`, `vcs.dirty`) — zero i18n file collisions and 100% localized in both languages.
   - Reuses existing design tokens in `packages/overlay/src/styles/primitives/file-row.css` (`--diff-add-fg`, `--warn`, `--diff-del-fg`, `--good`, `--bad`, `--mono`, `--ui-font-caption`, `--ui-font-weight-strong`, `--ui-gap-*`).
   - Changed files display a compact monospace `A` / `M` / `D` indicator (`data-ui="file-explorer-git-status"`) with subtle status-tinted filename and `role="img"` + localized `aria-label` + `title`.
   - Ancestor directories containing uncommitted changes display a subtle colored dot (`data-ui="file-explorer-git-dot"`) with `role="img"` + localized `aria-label={t("vcs.dirty")}` + `title={t("vcs.dirty")}`.
   - Works uniformly in both the directory tree view and Explorer file search results, alongside existing `readStatus()` indicators (`Loading`, `Error`, `Empty`).

---

## Phase B Plan (Deferred Until Parallel Right Dock Task Commits)
1. **True Multi-File Editor Tabs**:
   - Upgrade `packages/overlay/src/services/file-workbench.ts` to maintain `openFileTabs: OpenFileTab[]`, `activeFileTabID`, per-tab `FileEditorNavigationOwner` map, per-tab dirty tracking, and `fileTabDisplayTitles()` using `shortestDistinctPathSuffixLengths`. Derive `selectedFileTarget()`, `fileWorkbenchOpen()`, and `hasUnsavedFileChanges()` from the single tab collection (zero shadow state).
   - Update `FileEditorPane.tsx` to bind to a specific `tabID`, removing the superseded single-slot recent-files dropdown and duplicate `.file-editor-recent-item__check` CSS.
   - Update `RightDock.tsx` and `main.tsx` to mount independent `file:<tabID>` tabs with `<TabPanel forceMount>`, per-tab file icon, disambiguated title, per-tab unsaved indicator, copy-path tab menu item, and batch close confirmation.
   - Align `workspace.ts` (`admitWorkspaceSelection`) and `main.tsx` (`resetCenterWorkbenchToPrimaryPanel`) so same-project conversation switches retain open project files while leaving a project / entering global launcher closes project-scoped tabs cleanly; update `file-workbench-mutation.test.ts` and `workspace-admission.test.ts` to the multi-file contract and add `file-workbench-multi-tab.test.ts`.
2. **Shortcuts, Terminal, Layout Reset, Search Glob, and Diff Fixes**:
   - Replace browser-conflicting Web `/ui/` shortcuts (`Ctrl+Shift+W` / `Ctrl+Shift+B`) with browser-safe chords and update labels across `main.tsx`, `ChatHeaderRightDockToggle.tsx`, `CommandPalette.tsx`, and `RightDock.tsx`.
   - Add `terminal.attachCustomKeyEventHandler` in `TerminalPanel.tsx`, unify terminal viewport background token with xterm theme (`--surface-inset` or `--chat-canvas`), sync initial resize immediately, and surface PTY write failures cleanly.
   - Update `TitlebarMenubar.tsx` `resetLayout()` to reset `rightDockWidth` and `rightDockExpanded`.
   - Fix brace-aware glob splitting in `routes/file.ts` (`*.{ts,tsx}`) + backend test in `file-find-options.test.ts`.
   - Fix 0-byte empty added/deleted text file handling in `diff.ts` + unit test in `diff-vcs-working-tree.test.ts`.
   - Update `specs/README.md` and `specs/records/2026-12/README.md`.

---

## Verification Plan & Results

### Phase A Verification (Completed 2026-12-18)
- `bun run --cwd packages/overlay test:unit test/file-git-status.test.ts` — 4/4 pass (POSIX + Windows path normalization, ancestor directory priority propagation, empty/non-Git handling, project-scoped `GET /file/status` transport).
- `bun run --cwd packages/overlay typecheck` — pass.
- `bun run --cwd packages/overlay check:css-tokens` — pass (12,928 references across 2 documents, 58 stylesheets, 499 TS/TSX files).
- `bun run --cwd packages/overlay check:i18n` — pass (2 locales, 4,310 top-level keys).
- `bun run --cwd packages/overlay build` (`build:vite` + `check:renderer-surface`) — pass.
- `bun run docs:check` & `bun run check:architecture-index` — pass.
- **Live Visible GUI Verification (Node.js Playwright, `headless: false`, `1440x900`, isolated server + fixture Git repo)**:
  - Initial tree view (`en-US`, Light): verified `Button.tsx` (`M`, `Modified`), `NewBadge.tsx` (`A`, `Added`), `notes.md` (`A`, `Added`), `src` & `src/components` amber modified dot (`Working tree has uncommitted changes`), `src/legacy` red deleted dot (propagated from deleted `deprecated.ts`), clean files (`README.md`, `app.ts`, `keep.ts`) unadorned.
  - Explorer file search (`Button`): verified `Button.tsx src/components` renders amber `M` badge.
  - Live refresh: edited `README.md` on disk, clicked Explorer Refresh; caught and fixed a race where `refreshVisibleDirectories()` did not await `loadGitStatus(scope)` (`Promise.all` fix applied, rebuilt, and re-verified that `README.md` displays `M` immediately when `"Explorer refreshed."` settles).
  - Layout reset (`View -> Reset layout`): resized `#rightDock` from `396px` to `560px`, clicked `Reset layout`, verified `#rightDock` returned to `396px`.
  - Localized Dark theme (`zh-CN`, Dark): verified `已修改`, `新增`, and `工作区有未提交改动` accessible labels/tooltips and high-contrast rendering in dark mode.
  - Inspected all captured screenshots via `read_file`; observed `0` console errors, `0` page errors, and `0` HTTP >= 400 responses.

### Phase B Verification (Completed 2026-12-18)
- **Overlay Unit Tests** (`bun run --cwd packages/overlay test:unit`, 14 suites, all pass):
  - `test/file-workbench-multi-tab.test.ts` (5/5 pass: simultaneous independent file tabs, shortest-distinct-path disambiguation, single-tab dirty close confirmation + neighbor selection, directory move/delete multi-tab reconciliation, `reconcileFileTabsForProject` same-project retention vs cross-project/attachment/source closing)
  - `test/file-workbench-mutation.test.ts` (27/27 pass)
  - `test/file-workbench-revision.test.ts`, `test/file-workbench-refresh.test.ts`, `test/workspace-admission.test.ts` (updated with positive same-project conversation-switch file retention test), `test/workspace-file-identity.test.ts`, `test/diff-vcs-working-tree.test.ts` (updated with 0-byte empty added text file test), `test/right-dock-store.test.ts`, `test/pty-service.test.ts`, `test/workspace-search-service.test.ts`, `test/file-git-status.test.ts`, `test/right-dock-artifact.test.ts`, `test/global-composer-project.test.ts`, `test/project-configuration-ownership.test.ts` — all pass.
- **Backend Contract Tests** (`bun run --cwd packages/opencorvus test`, 4 suites, all pass):
  - `test/server/file-find-options.test.ts` (including brace-glob `*.{ts,md},!beta.md`), `test/server/file-read-identity.test.ts` (12/12), `test/server/pty-project-identity.test.ts` (3/3), `test/terminal-profile-preservation.test.ts` (3/3).
- **Static Checks & Production Build**:
  - `bun run --cwd packages/overlay typecheck` — pass.
  - `bun run --cwd packages/overlay check:i18n` — pass (2 locales, 4,309 top-level keys; removed unused `file_editor.recent_files`).
  - `bun run --cwd packages/overlay check:css-tokens` — pass (12,922 references across 2 documents, 58 stylesheets, 499 TS/TSX files).
  - `bun run --cwd packages/overlay build` (`build:vite` + `check:renderer-surface`) — pass.
  - `bun run --cwd packages/opencorvus typecheck`, `api:routes-check` (6 rules, 37 files), `docs:check` (392 ops, 27 groups), `check:architecture-index` (20 docs), `check:control-lease-owners`, `check:package-topology`, `module-topology`, `secret-scan` (0 hits) — all pass.
- **Live Visible GUI Verification (Node.js Playwright, `headless: false`, `1440x900`, isolated server + fixture Git repo)**:
  - **Multi-file editor tabs & disambiguation**: Opened `README.md`, `packages/a/src/index.ts`, and `packages/b/src/index.ts` simultaneously; verified all 4 tabs (`Explorer` + 3 files) remain open side by side, duplicate basenames disambiguate to `…/a/src/index.ts` & `…/b/src/index.ts`, editing `pkg A` displays an amber dirty badge exclusively on `pkg A`, switching across tabs preserves the unsaved draft without prompting, and closing `pkg A` automatically collapses `…/b/src/index.ts` back to `index.ts`.
  - **Tab context menu & shortcuts**: Verified right-click `Copy full path` copies the native absolute path to clipboard; closing clean `README.md` + pressing `Ctrl+Alt+T` reopens it; closing dirty `pkg A` triggers the per-tab opaque `Unsaved changes` modal without disturbing sibling tabs; `Ctrl+Alt+B` toggles the Right Dock closed and open without browser conflict.
  - **Workspace Search brace globs**: Searched `ALPHA` with glob `*.{ts,md},!notes.md`; verified `3 matches in 3 files` (`README.md`, `packages/a/src/index.ts`, `packages/b/src/index.ts`) excluding `notes.md`, and clicking `ALPHA_A` reopened and activated `…/a/src/index.ts`.
  - **Integrated Terminal & Layout Reset**: Pressed ``Ctrl+` ``, executed `echo PHASE_B_TERM_OK`, pressed `Ctrl+F` inside the focused terminal and confirmed the search bar highlighted `1 of 2 highlighted` without leaking `\x06` to PowerShell; confirmed seamless uniform `--surface-inset` canvas in both Light (`en-US`) and Dark (`zh-CN`) themes; verified `Ctrl+Alt+M` expanded the dock to `1175px` and `View -> Reset layout` restored both expanded mode and width back to `396px`.
  - **Review Git Working-Tree Diff**: Selected `Git` scope and clicked 0-byte added file `empty.txt`; verified it renders cleanly as a text file (`Added +0 -0`, `Read current file`, `Find in version text`, `No text differences in this recorded comparison.`) rather than a binary placeholder.
  - **Dark `zh-CN` localization**: Inspected full Chinese tab labels (`全文搜索`, `审阅`, `demo-git-repo 运行中`) and tab context menu (`固定标签页`, `全宽展开面板`, `复制完整路径`, `关闭标签页`, `关闭其他标签页`, `关闭右侧标签页`, `关闭全部标签页`, `重新打开已关闭的标签页`).
  - Inspected all 8 captured screenshots via `read_file`; observed `0` console errors, `0` page errors, and `0` HTTP >= 400 responses.
