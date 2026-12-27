# OpenCorvus Harness 深度实机审计（Provider Auth Prompts & Execute / Archived Session Error Contracts / Attachment Variant Vocabulary / Canonical SessionID Boundaries / Session Update Title Schema / Terminal Clear Focus / Provider Discovery Inventory / SideChat & Main Scroll Overflow / Empty Squad ZIP Localization / Squad Market & Mailbox Focus / Mailbox Markdown Preview，Slices AQ–AR 13 项确认缺陷 + 横向根治）源码优化与实机复验方案

- **Date**: 2026-12-27
- **Auditors**: Astra (`gpt-6.3-astra`, `xhigh`) — Slice AQ (isolated port `18511` + MCP stub port `18513`, MCP / Permissions / Auth & Providers / Work Ledger & Continuous Goal / Space & Attachment & Export / Session Execution & Automations / Clean CLI) & Slice AR (isolated port `18512`, visible GUI Chromium `headless: false`, SideChat / Permissions & Archive & Usage / Providers & Channels / Expert Squad & Skill Market & Mission Skill / Terminal & Mailbox & Command Palette)
- **Executor**: Antigravity (horizontal shared-mechanism audit, root-cause remediation across all 13/13 clean findings, focused positive contract tests, isolated port `18515` visible GUI Chromium visual verification)
- **Baseline HEAD at intake**: `40e72f045`

---

## Recall

### User Request
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### Hard Constraints (`AGENTS.md`)
- Single source of truth per capability: no fallbacks, no legacy compatibility layers, no shadow state, no explicit `any`, no TypeScript suppressions, streaming Large Language Model (LLM) only.
- Focused positive contract tests only (no negative tests asserting "does not happen / not called / absent"; no User Interface (UI) automation tests, Document Object Model (DOM) / component render tests, snapshots, or Playwright test assertions).
- Visual verification for UI fixes MUST launch a real visible Graphical User Interface (GUI) Chromium window (`headless: false`) via Node.js on an isolated port (`18515`), capture full-viewport screenshots, and manually inspect every screenshot via `read_file`.
- Never touch dirty sibling files in the shared worktree (`packages/overlay/src/utils/dom-utils.ts`, `server/routes/{experimental,mission,orchestrator-mutations,orchestrator-reads,question,right-sidebar-conversation,vcs}.ts`, `server/routes/session/events.ts`, etc.); stage surgical hunks only for shared multi-party registries (`packages/overlay/src/i18n/{en-US,zh-CN}.json`, `specs/README.md`, `specs/records/2026-12/README.md`).
- Never leak credentials into logs, specs, or commits; never use `git reset`, `git clean`, `git rebase`, `--force`, or `--no-verify`.
- Commit every change in clean isolated commits, sync OpenAPI / JS SDK / bilingual API reference docs strictly from committed `HEAD` when route schemas change, merge `origin/main`, and push with full `.husky/pre-push` hooks.

### Audit Execution Telemetry (0 Repository Writes)
- **Slice AQ (port `18511` + MCP stub port `18513`, isolated `home-aq` + `work-aq` `alpha`/`beta`/`nongit`, `PORT_18511_FREE=YES`, `PORT_18513_FREE=YES`)**:
  - 662 direct Hypertext Transfer Protocol (HTTP) probe attempts (661 completed responses), 7 Server-Sent Events (SSE) streams carrying 1,656 complete frames, 102 Model Context Protocol (MCP) stub deliveries, 29 Command-Line Interface (CLI) invocations, 15 distinct live `deepseek/deepseek-v4-flash` turns (all 21 original assistant messages matched `deepseek/deepseek-v4-flash`), 49 read-only SQLite queries, 1 full cold restart.
  - 14/14 cited source files verified 100% clean (`CITED_DIRTY=0`, `REPO_WRITES=0`).
  - **5 confirmed clean-source findings** (`AQ-01`–`AQ-05`: 2 P2, 3 P3).
- **Slice AR (port `18512`, visible GUI Chromium `headless: false` via Node.js Playwright, isolated `home-ar` + `work-ar` `repo-one`/`repo-two`, `PORT_18512_FREE=YES`)**:
  - **220** full-viewport Portable Network Graphics (PNG) screenshots across full 12/12 matrix (`zh-CN` Light + `en-US` Dark, `1440×900` + `1280×720`, `90%` / `100%` / `110%` native browser zoom), 5 live `deepseek/deepseek-v4-flash` turns across main chat and SideChat, 0 `pageerror`.
  - All 8 primary defect screenshots manually visually verified via `read_file`: `ar134-terminal-lost.png` (`AR-01`), `ar144-providers-filter-dark.png` (`AR-02`), `ar05-side-new.png` (`AR-03`), `ar183-side-en-short.png` (`AR-04`), `ar201-squad-zh-zip.png` (`AR-05`), `ar93-squad-after-keyboard.png` (`AR-06`), `ar173-mail-detail.png` (`AR-07`), `ar175-mail-read.png` (`AR-08`).
  - 16/16 cited source files verified 100% clean (`CITED_DIRTY=0`, `CITED_CHANGED=0`, `REPO_WRITES=0`).
  - **8 confirmed clean-source findings** (`AR-01`–`AR-08`: 2 P2, 6 P3).

### Full-Repo Search & Horizontal Shared-Mechanism Audit
1. **Provider Auth Method Resolution & Typed 400 Unions (`AQ-01`, P2)**:
   - Audited `provider/auth.ts`, `server/routes/provider.ts`, `server/routes/global-provider-routes.ts`, `server/error-handler.ts`, and `overlay/src/services/llm.ts`.
   - `ProviderAuth.prompts()` silently returned `[]` for unknown `providerID` or out-of-range `method`, whereas `ProviderAuth.execute()` and `ProviderAuth.authorize()` threw `ProviderNotFound` / `MethodNotFound` (HTTP 400). Meanwhile `auth/prompts` and `auth/execute` in both project and global scopes declared only generic `errors(400)`, omitting `ProviderAuthProviderNotFound`, `ProviderAuthMethodNotFound`, `ProviderAuthMethodExecutionTypeMismatch`, and `ProviderAuthExecuteFailed`.
   - **Single-source fix**: Extract one shared `resolveAuthMethod()` helper inside `ProviderAuth` used by `prompts`, `execute`, and `authorize` so unknown provider/method selections consistently throw `ProviderNotFound` / `MethodNotFound` before returning an empty prompt list. Share typed `badRequestOrNamedErrorResponse` 400 unions on both `auth/prompts` and `auth/execute` in both `provider.ts` and `global-provider-routes.ts`.
2. **Archived Session & Inbox Error Response Contract (`AQ-02`, P2)**:
   - Audited `server/error.ts`, `server/routes/session/inbox.ts`, `server/routes/session/execution.ts`, `session/harness-driver.ts`, and `session/inbox*.ts`.
   - Archived session guards in `inbox.ts` (`POST /inbox`, `POST /inbox/resume`, `PATCH /inbox/:itemID`, `DELETE /inbox/:itemID`) and `harness-driver.ts` (`POST /message`, `POST /prompt_async`) throw `SessionInboxEditUnsupportedError` (HTTP 400), yet none of those route OpenAPI 400 schemas declared `"SessionInboxEditUnsupportedError"`.
   - **Single-source fix**: Add `"SessionInboxEditUnsupportedError"` to `SessionExecutionBadRequest` in `server/error.ts` and export one shared `SessionInboxBadRequest` used across all 4 inbox mutation routes in `server/routes/session/inbox.ts`.
3. **Attachment Image Variant Single Vocabulary & Architecture Sync (`AQ-03`, P3)**:
   - Audited `packages/transport-protocol/src/conversation-projection.ts`, `server/routes/attachment.ts`, `specs/current/architecture/07-panel.md`, `overlay/src/services/artifact-space.ts`, and `test/server/attachment*.test.ts`.
   - Export `ATTACHMENT_IMAGE_VARIANTS = [ATTACHMENT_IMAGE_DISPLAY_VARIANT, ATTACHMENT_IMAGE_PREVIEW_VARIANT, SCREENSHOT_BROWSER_THUMBNAIL_VARIANT] as const` in `packages/transport-protocol/src/conversation-projection.ts`, bind `variant: z.enum(ATTACHMENT_IMAGE_VARIANTS).optional()` at the route query boundary in `server/routes/attachment.ts` (advertising the exact enum in OpenAPI and rejecting obsolete selectors like `?variant=thumbnail` with structured 400 validation), and update `specs/current/architecture/07-panel.md:10418` from `?variant=thumbnail` to `?variant=screenshot-browser-thumbnail`.
4. **Canonical `sessionID` Boundary Validation Unification (`AQ-04`, P3)**:
   - Horizontally audited every clean route under `packages/opencorvus/src/server/routes/` calling `getActiveProjectSession` / `assertActiveProjectSession` / `assertValidSessionIDParam` while declaring bare `sessionID: z.string()`.
   - Replace bare `sessionID: z.string()` with `Identifier.schema("session")` across all 23 clean public session-scoped endpoints in `session/query.ts` (3), `session/messages.ts` (8), `session/conversation.ts` (3), `session/lifecycle.ts` (3), `session/execution.ts` (4), `export.ts` (1), and `mission-skill.ts` (`scopeQuery.sessionID.optional()`, covering both `/catalog` and `/settings`), while keeping active-project ownership lookup intact.
5. **Session Update Title Schema Convergence (`AQ-05`, P3)**:
   - Audited `server/routes/session/lifecycle.ts` and `session/index.ts`.
   - Replace `title: z.string().optional()` + duplicate manual trim/bounds check on `PATCH /session/:sessionID` (`lifecycle.ts:309,320-323`) with the shared `Session.TitleSchema.optional()` already used by `POST /session`, `POST /session/provision`, and `POST /session/:sessionID/fork`.
6. **Terminal More-Menu Close Focus Ownership (`AR-01`, P2)**:
   - Audited `packages/overlay/src/components/terminal/PaneToolbar.tsx`.
   - Replace `pendingRenameFocus: boolean` with `pendingCloseFocus: "rename" | "terminal" | null` owned by `DropdownMenu.Content`'s `onCloseAutoFocus`, so selecting **Clear terminal** prevents Kobalte from restoring focus onto the `...` trigger button and hands focus directly back to `bindings.restoreTerminalFocus()` once the menu closes (preserving focus if the pane is no longer connected/active).
7. **Provider Local Discovery Machine Total vs Search Match Count (`AR-02`, P2)**:
   - Audited `packages/overlay/src/components/settings/providers/{controller.ts,views.tsx}` and `i18n/{en-US,zh-CN}.json`.
   - Expose `totalDiscoveryCount` derived from the unfiltered discovery report (`currentDiscoveryReport()?.items.length ?? 0`). When unfiltered, show `discovery.settings.section_description` (`{{count}} detected on this machine`); when search is active, show `discovery.settings.section_description_filtered` (`{{matched}} of {{total}} detected on this machine match your search` / `本机共检测到 {{total}} 项，当前匹配 {{matched}} 项`) so machine inventory never appears to drop during search.
8. **Shared Scroll-Overflow Gate for SideChat & Main Chat Jump-to-Bottom (`AR-03`, P3; `AR-04`, P3 — also closing deferred `AP-04`)**:
   - Audited `SideChatPanel.transcript.tsx`, `SideChatPanel.tsx`, `conversation/controller.ts`, `conversation/views.tsx`, and `SubagentConversationScroll.tsx` (avoiding dirty `utils/dom-utils.ts`).
   - Create one clean shared primitive `packages/overlay/src/utils/scroll-overflow.ts` (`hasScrollableContentBelow` + `observeScrollableContentBelow` observing `scroll`, `ResizeObserver`, and `MutationObserver` with explicit `measure()`) and gate BOTH SideChat and Main Chat jump-to-bottom buttons on `hasOverflowBelow()` in addition to `!tracking()` and non-empty messages, suppressing zero-distance arrows without altering paused reading or follow preference.
9. **Typed Empty Squad Archive Error Localization (`AR-05`, P3)**:
   - Audited `components/settings/market-model.tsx`, `services/expert-squad.ts`, and `utils/expert-squad-import-error.ts`.
   - Export typed `ExpertSquadInvalidArchiveError` in `utils/expert-squad-import-error.ts`, throw it from `importExpertSquadArchive` (when `archiveBase64` is empty) and `market-model.tsx` (when `file.size === 0`), and map `instanceof ExpertSquadInvalidArchiveError` directly to `t("expert_squad.error.invalid_zip")` with diagnostic details preserved (zero new string/regex matching).
10. **Expert Squad Market Keyboard Install Focus Handoff (`AR-06`, P3)**:
    - Audited `components/settings/ExpertSquadMarketPanel.tsx` and `components/settings/market-model.tsx`.
    - When `installMarketEntry(entry)` completes and disables the initiating Install button (and only while that button still owns focus or focus fell to `document.body`), transfer focus to the same card's enabled `[data-ui="expert-squad-market-preview"][data-squad-id="<entry.id>"]` Details button, falling back to `refs.gallerySearchInput` if the entry was filtered out.
11. **Mailbox Markdown Excerpt Presentation via Shared Parser (`AR-07`, P3)**:
    - Audited `utils/mailbox-presentation.ts`, `components/MailboxPanel.tsx`, and `@opencorvus-ai/util/markdown-preview`.
    - Reuse existing `@opencorvus-ai/util/markdown-preview` (`markdownPreviewText`) in `mailbox-presentation.ts` to format expanded system detail previews cleanly (stripping raw `**` / backtick syntax while preserving code text and list/table boundaries) while keeping the raw event `body` untouched and sharing one presented detail across both UI preview and `matchesMailboxSearch`.
12. **Mailbox Mark-All-Read Keyboard Focus Handoff (`AR-08`, P3)**:
    - Audited `components/MailboxPanel.tsx` and `components/mailbox-model.tsx`.
    - Capture `refs.markAllReadButton` and detect whether it owned focus before `markAllAsRead()`; when unread drops to `0` and disables the button (and focus stayed on the button or fell to `document.body`), transfer focus cleanly to `refs.searchInput` (when open/connected) or `refs.searchToggle`.

---

## Remediation Plan

### Batch A — Backend, Provider Auth, Session Contracts & Attachment Vocabulary (`AQ-01`–`AQ-05`)
1. **`AQ-01`**: `packages/opencorvus/src/provider/auth.ts`, `packages/opencorvus/src/server/routes/provider.ts`, `packages/opencorvus/src/server/routes/global-provider-routes.ts`
2. **`AQ-02`**: `packages/opencorvus/src/server/error.ts`, `packages/opencorvus/src/server/routes/session/inbox.ts`
3. **`AQ-03`**: `packages/transport-protocol/src/conversation-projection.ts`, `packages/opencorvus/src/server/routes/attachment.ts`, `specs/current/architecture/07-panel.md`
4. **`AQ-04` & `AQ-05`**: `packages/opencorvus/src/server/routes/session/{query,messages,conversation,lifecycle,execution}.ts`, `packages/opencorvus/src/server/routes/{export,mission-skill}.ts`
5. **Focused Positive Contract Tests**: `packages/opencorvus/test/harness-slices-aq-ar-backend-remediation.test.ts`

### Batch B — Overlay UI Workbench & Clean Settings (`AR-01`–`AR-08`)
1. **`AR-01`**: `packages/overlay/src/components/terminal/PaneToolbar.tsx`
2. **`AR-02`**: `packages/overlay/src/components/settings/providers/{controller.ts,views.tsx}`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` (surgical 1-line addition per file)
3. **`AR-03` & `AR-04`**: `packages/overlay/src/utils/scroll-overflow.ts`, `packages/overlay/src/components/SideChatPanel.transcript.tsx`, `packages/overlay/src/components/SideChatPanel.tsx`, `packages/overlay/src/components/conversation/controller.ts`, `packages/overlay/src/components/conversation/views.tsx`
4. **`AR-05` & `AR-06`**: `packages/overlay/src/utils/expert-squad-import-error.ts`, `packages/overlay/src/services/expert-squad.ts`, `packages/overlay/src/components/settings/market-model.tsx`, `packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx`
5. **`AR-07` & `AR-08`**: `packages/overlay/src/utils/mailbox-presentation.ts`, `packages/overlay/src/components/MailboxPanel.tsx`, `packages/overlay/src/components/mailbox-model.tsx`
6. **Focused Positive Pure-Logic Contract Tests**: `packages/overlay/test/harness-slices-aq-ar-ui-contracts.test.ts`

### Batch C — OpenAPI / JS SDK / Bilingual Docs Sync & Visible GUI Verification
1. Commit Batch A and Batch B cleanly in isolated commits (surgical hunks only on shared registries).
2. Sync `packages/sdk/openapi.json`, `packages/sdk/js/src/gen/*`, and bilingual `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx` strictly from committed `HEAD`.
3. Rebuild `packages/overlay` (`check:i18n`, `check:css-tokens`, `tsc --noEmit`, `build:vite`), launch isolated server on port `18515` + visible GUI Chromium (`headless: false`, Node.js Playwright), capture and manually inspect full-viewport PNG screenshots verifying `AR-01`–`AR-08` plus live HTTP checks for `AQ-01`–`AQ-05`.
4. Backfill the Delivery Ledger below, verify ports free (`18511`, `18512`, `18513`, `18515`) and zero leaked secrets, merge `origin/main`, and push through full `.husky/pre-push` hooks.

---

## Delivery Ledger

### 1. Isolated Commit Sequence
1. **`c610db13c`** — `docs(specs): record Slices AQ-AR Astra audit and remediation plan` (3 files, +104 lines; surgical +1 index lines in `specs/README.md` & `specs/records/2026-12/README.md`).
2. **`d9d1f61ea`** — `fix(opencorvus,transport-protocol): resolve Slices AQ-AR provider auth prompts/execute 400 unions, archived session error schemas, attachment variant enum, canonical sessionID boundaries, and session title schema (AQ-01..AQ-05)` (16 files, +432/-65 lines).
3. **`fb40895d0`** — `fix(overlay): resolve Slices AQ-AR terminal clear focus, provider discovery total under search, SideChat & main scroll-overflow gating, empty squad ZIP localization, squad install & mailbox mark-all-read focus, and mailbox Markdown preview (AR-01..AR-08)` (20 files, +330/-29 lines; surgical +1 `discovery.settings.section_description_filtered` lines in `en-US.json`/`zh-CN.json`).
4. **`479f719b9`** — `chore(sdk,docs): sync openapi.json, js SDK gen, and bilingual api.mdx from HEAD for Slices AQ-AR contracts` (5 files, +2855/-129 lines; `api:routes-check ok` across 70 files / 14 streams, `docs:check ok` across 483 ops / 29 groups).
5. **Delivery Ledger backfill commit** — this commit recording the final verification and SHA ledger below.

### 2. Remediation Matrix (13/13 Clean Root-Cause Fixes, Zero Parallel Deferrals)

| ID | Severity | Status | Verified Files |
|---|---|---|---|
| `AQ-01` | P2 | Fixed (`d9d1f61ea`, `479f719b9`) | `packages/opencorvus/src/provider/auth.ts`, `server/routes/{provider,global-provider-routes}.ts` (`resolveAuthMethod` shared lookup + typed 400 unions on `auth/prompts` & `auth/execute`) |
| `AQ-02` | P2 | Fixed (`d9d1f61ea`, `479f719b9`) | `packages/opencorvus/src/server/error.ts`, `server/routes/session/inbox.ts` (`SessionInboxEditUnsupportedError` declared in `SessionExecutionBadRequest` & shared `SessionInboxBadRequest`) |
| `AQ-03` | P3 | Fixed (`d9d1f61ea`, `479f719b9`) | `packages/transport-protocol/src/conversation-projection.ts`, `server/routes/attachment.ts`, `specs/current/architecture/07-panel.md` (`ATTACHMENT_IMAGE_VARIANTS` single enum + architecture doc alignment) |
| `AQ-04` | P3 | Fixed (`d9d1f61ea`, `479f719b9`) | `packages/opencorvus/src/server/routes/session/{query,messages,conversation,lifecycle,execution}.ts`, `server/routes/{export,mission-skill}.ts` (23 clean public `sessionID` boundaries unified onto `Identifier.schema("session")`) |
| `AQ-05` | P3 | Fixed (`d9d1f61ea`, `479f719b9`) | `packages/opencorvus/src/server/routes/session/lifecycle.ts` (`PATCH /session/:sessionID` `title` bound to shared `Session.TitleSchema`) |
| `AR-01` | P2 | Fixed (`fb40895d0`) | `packages/overlay/src/components/terminal/PaneToolbar.tsx` (`pendingCloseFocus: "rename" \| "terminal" \| null` in `onCloseAutoFocus`) |
| `AR-02` | P2 | Fixed (`fb40895d0`) | `packages/overlay/src/components/settings/providers/{controller,model,views}.*`, `i18n/{en-US,zh-CN}.json` (`totalDiscoveryCount` preserved alongside filtered match count) |
| `AR-03` | P3 | Fixed (`fb40895d0`) | `packages/overlay/src/utils/scroll-overflow.ts`, `components/{SideChatPanel.transcript,SideChatPanel}.tsx` (real downward overflow gate; also closes deferred `AP-04`) |
| `AR-04` | P3 | Fixed (`fb40895d0`) | `packages/overlay/src/utils/scroll-overflow.ts`, `components/conversation/{model,controller,views}.*` (shared downward overflow gate across resizes) |
| `AR-05` | P3 | Fixed (`fb40895d0`) | `packages/overlay/src/utils/expert-squad-import-error.ts`, `services/expert-squad.ts`, `components/settings/market-model.tsx` (typed `ExpertSquadInvalidArchiveError` -> localized ZIP guidance) |
| `AR-06` | P3 | Fixed (`fb40895d0`) | `packages/overlay/src/components/settings/{market-model,ExpertSquadMarketPanel}.tsx` (post-install focus handoff from disabled Install button to same card's Details button or search input) |
| `AR-07` | P3 | Fixed (`fb40895d0`) | `packages/overlay/src/utils/mailbox-presentation.ts` (`formatMailboxDetailPreview` reusing `@opencorvus-ai/util/markdown-preview`) |
| `AR-08` | P3 | Fixed (`fb40895d0`) | `packages/overlay/src/components/{MailboxPanel,mailbox-model}.tsx` (Mark-all-read focus handoff to search input / search toggle when unread reaches 0) |

### 3. Automated Verification & Visible GUI Chromium Visual Audit
- **Backend & Attachment Positive Contract Tests**: `bun test --timeout=30000 --cwd packages/opencorvus test/harness-slices-aq-ar-backend-remediation.test.ts test/server/attachment-download.test.ts test/server/attachment-image-display.test.ts` — **14/14 PASS** (4/4 new `AQ-01`–`AQ-05` with 83 expects + 10/10 attachment regression).
- **Overlay Pure-Logic Positive Contract Tests**: `bun run --cwd packages/overlay test:unit -- test/harness-slices-aq-ar-ui-contracts.test.ts` — **4/4 PASS** (17 expects).
- **Static & Build Gates**: `packages/overlay` `check:i18n` (**PASS**, 2 locales / 5,981 keys), `check:css-tokens` (**PASS**, 15,113 refs / 0 errors), `tsc --noEmit` (**PASS**), `build:vite` (**PASS**, freshly rebuilt after `AR-06` live refinement); `packages/sdk/js` `typecheck` (**PASS**); `api:routes-check --treeish HEAD` (**PASS**); `docs:check --treeish HEAD` (**PASS**).
- **Visible GUI Chromium Visual Verification (`headless: false`, Node.js Playwright, isolated port `18515`, `pageErrors: []`, `consoleErrors: []`)**:
  - All 9 full-viewport PNG screenshots under `scratch/slices-aq-ar/verify-shots-aq-ar/` manually inspected via `read_file`:
    - `aqar01-en-ar02-providers-filter.png` (`en-US`, `1280×720`): displays `1 of 8 detected on this machine match your search`.
    - `aqar02-zh-ar02-providers-filter.png` (`zh-CN` Light, `1280×720`): displays `本机共检测到 8 项，当前匹配 1 项`.
    - `aqar03-zh-ar05-empty-zip.png` (`zh-CN` Light, `1440×900`): selecting zero-byte `empty-review.zip` via real file chooser renders localized Chinese ZIP error (`所选文件不是有效的 ZIP 压缩包。请选择完整的专家团导出包后重试。`) with collapsible details (`Archive "empty-review.zip" is empty (0 bytes)`).
    - `aqar04-zh-ar06-squad-keyboard-install.png` (`1280×720`): initial live capture caught `finally { finishInstall(captured) }` clearing `activeInstall` before the `queueMicrotask` focus handoff ran; refined post-install guard to check scope & authority, rebuilt `build:vite`, and re-verified `Enter` on `Mining Resource Operations` Install moves focus ring directly to its enabled `Details` button (`[data-ui="expert-squad-market-preview"][data-squad-id="mining-resource-operations"]`).
    - `aqar05-zh-ar01-terminal-clear-focus.png` (`zh-CN` Light, `1280×720`): after `More -> 清屏`, solid black cursor sits focused inside PowerShell (`document.activeElement` = `textarea.xterm-helper-textarea`), zero focus ring stuck on `...`.
    - `aqar06-zh-ar03-sidechat-new-no-arrow.png` (`zh-CN` Light, `1440×900`): fresh SideChat (`scrollHeight: 567, clientHeight: 567, scrollTop: 0`) shows zero downward jump arrow (`jumpButtonCount: 0`).
    - `aqar07-en-ar04-main-resize-no-arrow.png` (`en-US` Dark, `1280×720 -> 1440×900`): full conversation visible after viewport resize with zero downward jump arrow (`jumpButtonCount: 0`) on both Main Chat and SideChat.
    - `aqar08-en-ar07-mailbox-markdown.png` (`en-US` Dark, `1440×900`): expanded `task.settled` mailbox card displays clean plain-text excerpt (`Verification result for notes/samples.csv - Data row count: 60 ... (item-1,color-1,20)`) with `hasRawStars: false`, `hasRawBackticks: false`.
    - `aqar09-en-ar08-mailbox-mark-all-read-focus.png` (`en-US` Dark, `1440×900`): pressing `Enter` on Mark-all-read transitions to `All messages read`, disables the button, and moves focus cleanly onto `[data-ui="mailbox-search-toggle"]` with visible focus ring.
  - Live HTTP verification on `18515` confirmed all 5 backend contracts (`AQ-01`–`AQ-05`).
- **Cleanup**: `SCRATCH_AQ_AR_AUTH_LEFT=0`, `ALL_AQ_AR_PORTS_FREE=YES` (`18511`, `18512`, `18513`, `18515`).
