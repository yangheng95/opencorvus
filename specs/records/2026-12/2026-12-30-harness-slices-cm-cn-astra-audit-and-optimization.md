# Harness Round 27 (Slices CM & CN): Astra Live-Machine Audit and Remediation

- **Date**: 2026-12-30
- **Status**: Completed
- **Scope**: Backend (`packages/opencorvus`), Desktop Web User Interface (UI, `packages/overlay`), Channel Configuration (`packages/channel-config`), OpenAPI (Open Application Programming Interface) / TypeScript Software Development Kit (SDK) / Bilingual API Documentation sync
- **Base Commit**: `e1d27d379` (`chore(sdk,docs): sync OpenAPI, JS SDK, and bilingual API docs for Round 23 Slices EM-EP`)
- **Audit Evidence Root (scratch)**: `C:\Users\hengu\.gemini\antigravity\brain\224c65e9-f209-41ab-bbbc-6b58e23e3c75\scratch\`

---

## Recall

### 1. User Original Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. Acceptance Criteria
1. All live-machine findings from parallel read-only Astra audits **Slice CM (Backend)** and **Slice CN (Desktop Web UI)** are verified directly against clean `HEAD = e1d27d379` and high-resolution defect screenshots.
2. Every live-confirmed finding is fixed at its single-source root cause (zero fallbacks, zero legacy compatibility shims, zero shadow state, zero non-streaming Large Language Model (LLM) calls).
3. Focused positive contract tests (zero negative-only tests, zero UI automated tests) cover every non-UI backend and pure-logic fix.
4. Overlay production bundle (`packages/overlay/dist-vite`) passes `check:i18n`, `check:css-tokens`, `typecheck`, and `build:vite`.
5. Every UI fix (`CN-01`..`CN-08`) is verified live in a **visible headed Google Chrome window** via Node.js Playwright (`headless: false`, `--force-device-scale-factor=1`) against the real OpenCorvus server serving the byte-verified production bundle across English (`en-US`) and Simplified Chinese (`zh-CN`), Light and Dark themes, and `1440×900` / `1024×760` (`100%` & `150%` zoom), with manual high-resolution visual inspection of every screenshot, `0` non-streaming LLM calls, `0` `pageerror`, and `0` surviving audit processes or listening sockets.
6. Any public Hypertext Transfer Protocol (HTTP) response schema change (`CN-02` `VcsReviewComparison`, `CN-05` `AttachmentInvalidImageError`) is synchronized cleanly from `HEAD` to `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/**`, and bilingual API docs (`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`) with `packages/sdk/js typecheck` passing.
7. Changes are committed in scoped commits preserving all 8 pre-existing concurrent sibling dirty files untouched (hunk-isolated where shared), verified by `docs:check -- --treeish HEAD`, `api:routes-check -- --treeish HEAD`, `check:architecture-index`, `check:module-topology`, merged with `origin/main` (no rebase), and pushed cleanly to `origin/main`.

### 3. Hard Constraints (`AGENTS.md`)
- Work exclusively in `D:\myhexin-local\opencorvus` on `main`; never create unauthorized branches or worktrees; never run `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- Preserve all 8 pre-existing concurrent sibling dirty files untouched:
  - `packages/channel-runtime/src/adapters/matrix.ts`
  - `packages/opencorvus/src/server/routes/experimental.ts`
  - `packages/opencorvus/src/server/routes/vcs.ts`
  - `packages/overlay/src/i18n/en-US.json` (shared; hunk-isolated commit)
  - `packages/overlay/src/i18n/zh-CN.json` (shared; hunk-isolated commit)
  - `specs/README.md` (shared; hunk-isolated commit)
  - `specs/records/2026-12/README.md` (shared; hunk-isolated commit)
  - `.json` (untracked sibling file)
- Never touch port `7878` or any user-owned process or window.
- Positive contract tests only; zero UI automated tests; visible headed Chrome via Node.js Playwright only (never Bun, never standalone Vite).

### 4. Read Sources, Repository Searches & Audit Evidence
- **Astra Slice CM report**: `scratch/slice-cm/final-report.md` (400 HTTP exchanges across 99 schema-checked operations, 132 streaming / 0 non-streaming LLM calls, SQLite `integrity_check = ok`, 0 Foreign Key (FK) violations, 0 surviving processes/listeners on `19851`/`19853`/`19855`).
- **Astra Slice CN report**: `scratch/slice-cn/final-report.md` (372 visually inspected screenshots across 12 EN/ZH × Light/Dark × 1440×900 / 1024×760 100%/150% combinations, 73 streaming / 0 non-streaming LLM calls, 0 `pageerror`, byte-verified `v0.3.17` bundle, 0 surviving processes/listeners on `19852`/`19854`).
- **Manually inspected high-resolution defect screenshots**: `feishu.png`, `zh-feishu-scroll.png`, `history.png`, `b-commit-wide.png`, `e-focus.png`, `e-lost.png`, `slash-miss.png`, `slash-stuck.png`, `zh-png-error.png`, `zh-docs-error.png`, `b-folder.png`, `e-folder.png`, `b-png-only.png`, `e-problems.png`, `en-diff150.png`, `e-compare.png`.
- **Audited source files & full-repo searches**:
  - `packages/opencorvus/src/project/delete.ts`, `packages/opencorvus/src/protocol/protocol.sql.ts`, `packages/opencorvus/src/storage/ddl-messages.ts`
  - `packages/opencorvus/src/file/replace-plan.ts`, `packages/opencorvus/src/file/read.ts`, `packages/opencorvus/src/file/index.ts`, `packages/opencorvus/src/util/rename-no-replace.ts`
  - `packages/opencorvus/src/lsp/manager.ts`, `packages/opencorvus/src/lsp/typescript-service.ts`, `packages/opencorvus/src/server/routes/lsp.ts`, `packages/opencorvus/test/round16-lsp-problems-missing-file.test.ts`, `packages/opencorvus/test/harness-round15-18331-remediation.test.ts`, `packages/opencorvus/test/harness-round4-astra-remediation.test.ts`, `packages/opencorvus/test/harness-slices-u-v-backend-remediation.test.ts`
  - `packages/opencorvus/src/project/vcs-status.ts`, `packages/opencorvus/src/project/vcs-diff.ts`, `packages/opencorvus/test/harness-v0312-audit-batch4b1-runtime.test.ts`
  - `packages/opencorvus/src/storage/attachment-content.ts`, `packages/opencorvus/src/server/routes/attachment.ts`
  - `packages/channel-config/src/native-catalog.ts`, `packages/overlay/src/components/settings/ChannelsPanel.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json`
  - `packages/overlay/src/components/GitDrawers.tsx`, `packages/overlay/src/components/ChangesPanel.tsx`, `packages/overlay/src/components/changes-read.ts`, `packages/overlay/src/components/FileChangesView.tsx`, `packages/overlay/src/services/diff.ts`
  - `packages/overlay/src/components/DiffView.hunks.tsx`, `packages/overlay/src/components/DiffView.tsx`, `packages/overlay/src/components/FileEditorPane.disk-review.ts`, `packages/overlay/src/components/FileEditorPane.comparison.tsx`, `packages/overlay/src/styles/surfaces/workspace.03c-comparison.css`, `packages/overlay/src/styles/surfaces/diff.css`
  - `packages/overlay/src/components/ChatComposer.contract.tsx`, `packages/overlay/src/components/ChatComposer.submission.ts`, `packages/overlay/src/components/ChatComposer.attachments.ts`, `packages/overlay/src/components/ChatComposer.shared.tsx`, `packages/overlay/src/components/ChatComposer.loaders.tsx`, `packages/overlay/src/services/attachment-upload.ts`
  - `packages/overlay/src/components/ProblemsPanel.tsx`, `packages/overlay/src/services/lsp.ts`, `packages/overlay/test/lsp-diagnostics.test.ts`

---

## Finding Triage & Single-Source Remediation Plan

### Backend Findings (Slice CM)

| ID | Severity | Live Status on `e1d27d379` | Root Cause | Single-Source Fix |
|---|---|---|---|---|
| **CM-01** | P1 | **Already resolved on `HEAD`** (verify via regression test) | During Slice CM, a transient dirty `project/delete.ts` deleted `ProtocolEventTable` against trigger `protocol_event_no_delete`. On clean `HEAD = e1d27d379`, `project/delete.ts` (614 lines) never deletes `protocol_event`, and `protocol.sql.ts` omits ownership FKs so append-only protocol facts outlive project deletion. | Add positive regression test verifying `DELETE /project/current` commits cleanly after a completed session with `protocol_event` rows while preserving immutable protocol facts. |
| **CM-02** | P2 | **Live confirmed** (`[CLEAN]`) | `packages/opencorvus/src/file/replace-plan.ts:190` decodes `Buffer.concat(chunks)` with `new TextDecoder("utf-8", { fatal: true })` (default `ignoreBOM: false`), stripping the leading UTF-8 (Unicode Transformation Format, 8-bit) Byte Order Mark (BOM, `EF BB BF`) even though line 153 accounted for `bom = 3` and copied BOM bytes into `chunks`. | Decode assembled replacement bytes with `new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })` (matching `file/read.ts`'s `ignoreBOM: true` editable-file decoder contract) so leading `U+FEFF` is preserved byte-for-byte on both line-1 and later-line replacements with LF and CRLF. |
| **CM-03** | P3 | **Live confirmed** (`[CLEAN]`) | `packages/opencorvus/src/file/read.ts:185,402-405` only checks managed attachment ownership and ignores filesystem read-only permissions (`0o100444` / Windows `FILE_ATTRIBUTE_READONLY`). `GET /file/content` emits an editable `revision`, then `PATCH /file/content` calls `Filesystem.writeAtomic` which fails with `EACCES`/`EPERM` (`SetFileInformationByHandle(FileRenameInfoEx)`) and escapes as `500 UnknownError`. | Add one shared `isTargetWritable(target, stat?)` check in `file/read.ts` (checking managed attachment ownership + `(stat.mode & 0o200) !== 0` + `fs.promises.access(target, fs.constants.W_OK)`). Reuse it in `readResolvedContent` (omitting `revision`/`resourceID` for read-only targets), `assertEditableTarget` (throwing `readOnlyFile(file)` → `400 FileInvalidPathError`), and `File.writeText` (translating `EACCES`/`EPERM` from `writeAtomic` when the target became read-only after read into `readOnlyFile(file)` while leaving genuine I/O failures as `500`). |
| **CM-04** | P3 | **Live confirmed** (`[CLEAN]`) | `packages/opencorvus/src/lsp/manager.ts:467` returns `serverID: "typescript"` for embedded TypeScript `workspace_symbols` while lines `520`, `588`, `606`, `802` return `"ts"` for `diagnostics`, `hover`, `definition`, and `inspectDocument`; line `614` omits `workspace_symbols` from supported actions. | Export one canonical `EMBEDDED_TYPESCRIPT_SERVER_ID = "ts"` in `lsp/manager.ts`, use it across all embedded TypeScript Language Server Protocol (LSP) paths (`workspace_symbols`, `diagnostics`, `hover`, `definition`, `inspectDocument`), and update line `614`'s supported-actions message. |

### Desktop Web UI & Cross-Layer Findings (Slice CN)

| ID | Severity | Live Status on `e1d27d379` | Root Cause | Single-Source Fix |
|---|---|---|---|---|
| **CN-01** | P2 | **Live confirmed** (`[OVERLAPS_DIRTY]` i18n) | `packages/channel-config/src/native-catalog.ts:114-120` marks Feishu `verificationToken` as `required: true` (enforced by `adapters/feishu.ts:103`), while `en-US.json:371` and `zh-CN.json:371` set `channel.placeholder.feishu.verificationToken` to `"Optional"` / `"可选"`. Full audit of all `nativeCatalog` fields confirms Feishu `verificationToken` is the sole required field with an optional placeholder. | Replace `channel.placeholder.feishu.verificationToken` with `"Verification token"` (`en-US.json`) and `"验证令牌"` (`zh-CN.json`). Add a positive contract test over every `nativeCatalog` channel verifying no `required: true` field uses an optional placeholder in either locale. |
| **CN-02** | P2 | **Live confirmed** (`[CLEAN]`) | `packages/opencorvus/src/project/vcs-status.ts:461-519` (`Vcs.review`) computes only aggregate `numstat` counts (`files`, `additions`, `deletions`) with no changed files or patches. `packages/overlay/src/components/GitDrawers.tsx:467-490` (`GitCommitReview`) renders only revision IDs and aggregate counts. | Add reusable immutable-revision diff helper `diffRevisions(cwd, base, head)` in `packages/opencorvus/src/project/vcs-diff.ts` (reusing `parseNameStatus`, `parseNumstat`, `MAX_PATCH_BYTES`, `MAX_TOTAL_PATCH_BYTES`, `PATCH_LOAD_CONCURRENCY`, binary detection, and `--root` root-commit support), return `changes: FileDiff[]` on `Vcs.ReviewComparison` in `vcs-status.ts` (without touching sibling-dirty `server/routes/vcs.ts`), update `harness-v0312-audit-batch4b1-runtime.test.ts`, and render `<FileChangesView git={undefined} ... />` inside `GitCommitReview` via a shared `commitReviewToChangeGroups` projection in `services/diff.ts` (read-only: zero working-tree stage/unstage/discard actions). |
| **CN-03** | P2 | **Live confirmed** (`[CLEAN]`) | `packages/overlay/src/components/FileEditorPane.disk-review.ts:171-187` returns early on `decision.kind === "keep"`, bypassing focus handoff while `DiffView.hunks.tsx:44` immediately disables the focused `Keep Mine` (or `Accept`) button, causing browsers to drop keyboard focus to `document.body`. | Unify focus handoff across both `keep` and `replace` decisions in `FileEditorPane.disk-review.ts` (via one testable focus-target selection helper): after DOM flush, move focus to the next remaining enabled hunk decision button (wrapping to earlier pending hunks if the last hunk was resolved, scrolling into view with `block: "nearest"`), or to the primary completion button (`file-comparison-adopt-disk-base` → `file-comparison-close`) once all hunks are settled. |
| **CN-04** | P3 | **Live confirmed** (`[CLEAN]`) | `packages/overlay/src/components/ChatComposer.contract.tsx:50-58` prevents default on `Tab` even when `selectedSlashOption()` is `null` ("No matching commands"), trapping keyboard focus unlike the `@` mention menu in `ChatComposer.submission.ts:529-540`. | In `handleComposerSlashKeyDown`, when `!option`, dismiss the slash query and return `false` for both `Enter` and `Tab` so `Tab` releases focus to the next control identically to `@` mentions. |
| **CN-05** | P3 | **Live confirmed** (`[CLEAN]` code + shared i18n) | `packages/overlay/src/components/ChatComposer.shared.tsx:6-23` localizes only `AttachmentMediaTypeConflictError`, letting `422 AttachmentInvalidImageError`, `413` size limit, `400` bad request, and browser `DOMException` messages leak raw English text into Chinese summaries. | Add optional structured `reason: z.enum(["empty", "format_mismatch", "unreadable"]).optional()` to `AttachmentStore.InvalidImageError` (`storage/attachment-content.ts`), and map all typed attachment API errors (`409`, `422`, `413`, `400`, other HTTP statuses) and browser `DOMException` names (`NotFoundError`, `NotReadableError`, `SecurityError`) into localized messages in `composerDialogErrorMessage`, keeping raw status/details exclusively in expandable `Details`. |
| **CN-06** | P3 | **Live confirmed** (`[CLEAN]` code + shared i18n) | `packages/overlay/src/components/ChatComposer.attachments.ts:264-270` ignores `DataTransfer.items` directory entries and passes dropped folders into `file.arrayBuffer()`, failing with browser `NotFoundError` misattributed to the project attachment index. | Add pure `partitionDroppedAttachments(dataTransfer)` helper inspecting `DataTransfer.items` (`webkitGetAsEntry()?.isDirectory`) synchronously before any `await`. Upload all valid sibling files normally, and show a clear localized folder-drop notice referencing desktop folder attachment only when `capabilities.nativeCommands["workspace.pickDir"]` is supported (otherwise guiding Web users to drop individual files). |
| **CN-07** | P3 | **Live confirmed** (`[CLEAN]`) | `packages/opencorvus/src/lsp/manager.ts:760-797,935-950` marks any existing file without an active LSP server as `status: "unavailable"`, so opening `.png`, `.csv`, or `.md` tabs alongside code files turns Problems into a retryable "incomplete language-service results" warning. | Add `declaredLanguageServiceState(filePath, config)` in `lsp/manager.ts` over the single canonical catalog (`scripts.scriptExtensions` + `BUILTIN_LSP_SERVERS` + `config.lsp.servers`): return `"active"` (declared server available/missing binary), `"disabled"` (declared server explicitly disabled), or `"none"` (inapplicable document type such as `.png`/`.csv`/`.md`). In `workspaceProblems`, treat existing `"none"` documents as inapplicable (0 diagnostics, not `incomplete`, not in `skippedFiles`), while continuing to report missing files (`round16-lsp-problems-missing-file.test.ts`), explicitly disabled servers (`reason: "disabled"`), and missing executables for declared servers (`reason: "unavailable"`). Update `BK-11` (`harness-round15-18331-remediation.test.ts`) to assert `unavailable` for a declared server with a missing binary and keep `diagnosticsForEditor` `status: "unavailable"`. |
| **CN-08** | P3 | **Live confirmed** (`[CLEAN]`) | `packages/overlay/src/components/FileEditorPane.comparison.tsx` stacks full path card + multi-line hint + warning banner + mode pills + duplicate `.file-comparison-labels` (`− Disk` / `+ Draft`, already rendered by `TextDiffView` split header) + 2-row wrapped toolbar, leaving 0 px of changed code above the fold at `1024×760` `150%` zoom. | Remove redundant `.file-comparison-labels` whenever `TextDiffView` renders `showLineHeader` (keep it only for rendered Markdown/unchanged views); merge path + collapsible version-guide disclosure (`<details>`) into one compact bar; tighten comparison vertical gaps/padding and toolbar compactness so hunk `1 / 2`, `Adopt Disk`, `Keep Mine`, and changed code are immediately visible above the fold at `1024×760` `150%` zoom in both EN and ZH. |
| **CN-09** | P2 (resolved) | **Cleared concurrently** (`829fec0eb`) | Verified resolved on builds D/E (`repeat(3, max-content)` in `conversation.01-shell.css`). No code edit required; preserve untouched. | — |

---

## Verification Plan
1. **Backend unit & contract tests**:
   - `bun test packages/opencorvus/test/round27-slices-cm-cn-remediation.test.ts` (positive tests for `CM-01`..`CM-04`, `CN-02`, `CN-05`, `CN-07`)
   - Regression suite: `round16-lsp-problems-missing-file.test.ts`, `harness-round15-18331-remediation.test.ts`, `harness-round4-astra-remediation.test.ts`, `harness-slices-u-v-backend-remediation.test.ts`, `harness-v0312-audit-batch4b1-runtime.test.ts`, file replace-plan & file content tests
   - `bun run --cwd packages/opencorvus typecheck` & `bun run check:module-topology`
2. **Overlay pure-logic tests & build gates**:
   - `bun test --cwd packages/overlay test/round27-slices-cn-remediation.test.ts test/lsp-diagnostics.test.ts`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build:vite`
3. **Real Visible Headed Chrome Visual Verification**:
   - Launch isolated OpenCorvus server on `127.0.0.1:19856` + streaming mock provider on `127.0.0.1:19857` (strict `stream === true`, 0 non-streaming calls) serving byte-verified `packages/overlay/dist-vite`.
   - Drive visible Google Chrome via Node.js Playwright (`headless: false`, `--force-device-scale-factor=1`) verifying `CN-01`..`CN-08` across EN/ZH, Light/Dark, `1440×900` and `1024×760` (`100%` & `150%` zoom).
   - Manually inspect every verification screenshot at high resolution via `read_file`.
4. **OpenAPI / JS SDK / Bilingual Docs Sync & Repo Gates**:
   - Commit backend fixes, run `bun scratch/sync-head-openapi.ts` + `bun scratch/sync-head-openapi-docs.ts`, verify `bun run --cwd packages/sdk/js typecheck`.
   - Commit overlay fixes (with blob-hash hunk isolation for `en-US.json` and `zh-CN.json`), finalize this spec (`Status: Completed`) + hunk-isolated `specs/README.md` & `specs/records/2026-12/README.md`.
   - Run `bun run docs:check -- --treeish HEAD`, `bun run api:routes-check -- --treeish HEAD`, `bun run check:architecture-index`, `bun run check:module-topology`.
   - Fetch & merge `origin/main`, verify `origin/main..HEAD`, push `origin main`, confirm `git merge-base --is-ancestor` on `origin/main`, and confirm `git status --short` preserves all 8 sibling dirty entries.

---

## Delivery Ledger

### Commits
1. **`9d8caf8f6`** — `fix(opencorvus): remediate Round 27 Slices CM & CN backend findings (CM-02..CM-04, CN-02, CN-05, CN-07)` (10 files, +713/-33)
2. **`1a77ef1b2`** — `chore(sdk,docs): sync OpenAPI, JS SDK, and bilingual API docs for Round 27 Slices CM & CN` (pure `HEAD` generation from `9d8caf8f6`, 487 ops across 29 groups, `packages/sdk/js typecheck` exit 0)
3. **`8cc3f5909`** — `fix(overlay): remediate Round 27 Slice CN desktop Web UI findings (CN-01..CN-08)` (12 files, +627/-94, blob-hash hunk-isolated `en-US.json` and `zh-CN.json`)
4. **Docs commit** — updates this specification and hunk-isolated `specs/README.md` + `specs/records/2026-12/README.md`

### Automated Verification
- **Backend contract tests**:
  - `packages/opencorvus/test/round27-slices-cm-cn-remediation.test.ts`: **7/7 PASS** (69 assertions) covering `CM-01` (live `HEAD` regression), `CM-02`, `CM-03`, `CM-04`, `CN-02`, `CN-05`, `CN-07`
  - Regression suites: `harness-round15-18331-remediation.test.ts` (**7/7 PASS**), `round16-lsp-problems-missing-file.test.ts` (**3/3 PASS**), `harness-slices-u-v-backend-remediation.test.ts` (**5/5 PASS**), `harness-v0312-audit-batch4b1-runtime.test.ts` (**15/15 PASS**), `round35-ei-harness.test.ts` (**8/8 PASS**), `harness-round4-astra-remediation.test.ts` (`J-05` & `J-06` **PASS**)
  - `bun run --cwd packages/opencorvus typecheck`: **EXIT 0**
  - `bun run check:module-topology`: **EXIT 0** (`0` static cycles, `0` server cycles including literal dynamic imports, `11/11` clean imports)
- **SDK & API docs**:
  - `bun run --cwd packages/sdk/js typecheck`: **EXIT 0**
- **Overlay pure-logic tests & build gates**:
  - `bun test --cwd packages/overlay test/round27-slices-cn-remediation.test.ts test/lsp-diagnostics.test.ts`: **9/9 PASS** (135 assertions)
  - `bun run --cwd packages/overlay check:i18n`: **OK** (2 locales, 6,138 top-level keys)
  - `bun run --cwd packages/overlay check:css-tokens`: **OK** (16,074 references, 300 global tokens, acyclic, 138 stylesheets)
  - `bun run --cwd packages/overlay typecheck`: **EXIT 0**
  - `bun run --cwd packages/overlay build:vite`: **EXIT 0**

### Visible Headed Chrome Visual Verification (Node.js Playwright, `headless: false`, `--force-device-scale-factor=1`)
- **Isolated runtime**: OpenCorvus server on `127.0.0.1:19856` + streaming mock provider on `127.0.0.1:19857` (`0` non-streaming LLM calls, `0` `pageerror`, `0` surviving listeners on `19856`/`19857`, byte-verified production bundle equality).
- **14/14 screenshots manually inspected at high resolution (`read_file` `MediaResolution: "high"`)** in `scratch/verify-cn/screens/`:
  - `CN-01`: `01-cn01-feishu-en.png` (`Verification Token *` → `"Verification token"`), `02-cn01-feishu-zh-dark.png` (`验证令牌 *` → `"验证令牌"`)
  - `CN-02`: `03-cn02-commit-history-en.png` (child commit `extra.ts` + `sample.ts` read-only list & diff hunks, `0` stage/unstage buttons), `04-cn02-root-commit-zh-150.png` (root commit at `1024×760` `150%` zoom in `zh-CN`)
  - `CN-04`: `05-cn04-slash-tab-zh.png` (`/zzcn999` + single `Tab` dismisses empty menu and moves focus ring onto `+` `更多操作`)
  - `CN-05`: `06-cn05-invalid-png-zh.png` (100% localized Chinese summary, zero raw English `API 422`), `07-cn05-invalid-png-details-zh.png` (HTTP 422 & structured `reason: "unreadable"` preserved inside `详细信息`)
  - `CN-06`: `08-cn06-folder-drop-en.png` & `09-cn06-folder-drop-zh.png` (clear folder-drop explanation naming `docs`, valid sibling `square.png` preserved)
  - `CN-07`: `10-cn07-problems-clean-with-png.png` (`src/issue.ts` 2 TypeScript diagnostics shown with `square.png`, `counts.csv`, `README.md` open and zero partial-results warning)
  - `CN-08` & `CN-03`: `11-cn08-compare-150-dark-initial.png` (EN Dark `1024×760` `150%`: `scrollTop=0`, `duplicateLabels=0`, both hunks + actions visible above the fold), `12-cn03-keep-mine-focus-next.png` (Enter on hunk `2 / 2` `Keep Mine` moves focus ring onto hunk `1 / 2` `Adopt Disk`), `13-cn03-all-settled-focus.png` (resolving all hunks moves focus ring onto `Keep draft and adopt disk baseline`), `14-cn08-compare-150-zh.png` (ZH Dark `1024×760` `150%` above-the-fold parity)
