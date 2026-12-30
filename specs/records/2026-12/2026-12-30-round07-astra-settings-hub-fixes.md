# Round 7 / 10 — Astra GUI End-to-End Audit & Fixes (Complete Settings Hub: Providers, MCP, Channels, Dialogs, Navigation & Usage)

- **Date**: 2026-12-30
- **Round**: 7 of 10
- **Model Lock**: `openai/gpt-6.3-astra` (`modelID: "gpt-6.3-astra"`, 100% persisted assistant messages verified in SQLite)
- **Auditors (Read-Only Parallel Subagents)**:
  - **Astra 7A** (`9537e408-d75c-430b-96cb-857347b3758a`, isolated port `19963`): Settings Hub — `Providers` (Connected, Discovery, Models, Custom Provider CRUD & probe), `MCP Connections` (Local & Remote CRUD, auth masking, discovery), `Code` & `Work` capabilities, and `General` Permissions across Light `100%`, Dark `125%`, Dark `150%`, and `zh-CN` Dark `150%` (`2/2` `openai/gpt-6.3-astra` assistant messages, `0` uncaught `pageerror`s, `0` secret leaks).
  - **Astra 7B** (`0e62d06f-02fd-48b8-8784-0da076e51e8e`, isolated port `19964`): Settings Hub — Sidebar Search & Keyboard Navigation, `General`, `About`, `Release Notes`, `Appearance`, `Network` (Proxy), `Usage Analytics`, `Browser & Desktop`, `Channel` (27 adapters + Edit modals), and `Archive` across Light `100%`/`110%`, Dark `125%`, Dark `150%`, and `zh-CN` Dark `150%` (`7/7` `openai/gpt-6.3-astra` assistant messages, `0` console/page/HTTP errors).

## Recall

- **User Requests**:
  1. `让astra持续做10轮修复` — Continue running 10 continuous rounds of real-LLM visible-Chromium Graphical User Interface (GUI) end-to-end audits, clean zero-conflict single-source fixes, live verification with high-resolution screenshot inspection, and clean commits + auto-push per round.
  2. `用6.3ASTRA，不要用luna` — Strictly lock every live audit and verification run to `openai/gpt-6.3-astra`.
- **Hard Constraints (`AGENTS.md`)**:
  - Fix real root causes cleanly with a single source of truth; no fallbacks, compatibility layers, or UI automated tests.
  - Focused positive non-UI unit contract tests via `bun run --cwd packages/overlay test:unit`.
  - Run `check:css-tokens`, `typecheck`, `check:module-topology`, `build:vite`, and `check:architecture-index`.
  - Visible Chromium GUI verification (`headless: false`) via Windows Node.js Playwright with high-resolution visual review.
  - Shared-workspace isolation: never touch unrelated dirty files in `git status --short` (`en-US.json`, `zh-CN.json`, backend CLI/session/RSI files actively modified by parallel tasks).
- **Files Read & Evidence Verified**:
  - Inspected high-resolution screenshots from Astra 7A (`11-providers-custom-delete-armed.png`, `12-providers-custom-deleted.png`, `30-dark-125-general-reset-no-overrides-dialog.png`, `09-providers-custom-probe-failure.png`) and Astra 7B (`stress-dark-150-zh-channel-slack-dialog.png`, `probe-05-slack-save-missing-required.png`, `11-settings-about-expanded.png`, `probe-03-zh-150-usage-official-expanded.png`).
  - Read `packages/overlay/src/components/settings/providers/model.ts`, `views.tsx`, `controller.ts`, `provider-connection-actions.ts`, `packages/overlay/src/components/settings/skill-market/McpConnectionForm.tsx`, `packages/overlay/src/components/ui/SelectControl.tsx`, `SelectField.tsx`, `packages/overlay/src/styles/primitives/select-control.css`, `packages/overlay/src/services/config-validation.ts`, `packages/overlay/src/components/settings/ChannelsPanel.controller.tsx`, `ChannelsPanel.tsx`, `packages/overlay/src/styles/surfaces/dialog.css`, `packages/overlay/src/components/ConfigDialogHost.tsx`, `packages/overlay/src/styles/surfaces/settings.06-navigation-layout.css`, `packages/overlay/src/styles/surfaces/usage.03-sections.css`, `packages/overlay/src/utils/security-reset.ts`, and `packages/overlay/test/round30-slices-ct-remediation.test.ts`.

## Confirmed Findings & Root-Cause Plan (9 Zero-Conflict Fixes)

| ID | Severity | Source | Root Cause | Single-Source Fix |
|---|---|---|---|---|
| `R7-01` | P1 | Astra 7A (`P1-1`) | While a custom provider edit save is in flight (`saving() && formProviderId() === providerID`), `handleDelete`/`handleDisconnect`/`handleAuth` silently return early via `providerMutationBusy(id)`, yet `views.tsx` leaves `Delete`, `Disconnect`, `Connect`, and `Test` enabled so confirming `Delete` silently no-ops. | Export pure `isProviderRowActionLocked` in `providers/model.ts`, expose `providerMutationBusy` on `ProvidersController`, and disable `Connect`, `Disconnect`, `Test`, `Use default model`, and `Delete` while `providerMutationBusy(providerID)` is true in `providers/views.tsx`. |
| `R7-02` | P1 | Astra 7A (`P1-2`) | After `DELETE /provider/:id` updates `appStore.config` while `refreshProviderDetails()` is still in flight, `catalogProviderEntries()` only excludes `Object.keys(configProviders())` and `filteredDiscoveryItems()` does not exclude `deletingProviders()`, causing the deleted custom provider to flash back as green `Connected` in `Available providers` and green `Models ready` in `Local Environment Discovery`. | Exclude `deletingProviders()` from both `catalogProviderEntries()` (pure parameter `deletingIDs`) and `filteredDiscoveryItems()` in `providers/model.ts` & `providers/controller.ts`. |
| `R7-03` | P2 | Astra 7A (`P2-2`) | In `Local Environment Discovery`, a custom provider whose probe failed (`Connection failed`, `tone === "bad"`) still shows an enabled `Use <model>` action button. | Export pure `canUseDiscoveredModel({ busy, displayTone })` in `providers/model.ts` and disable `[data-ui="provider-discovery-settings-use-model"]` when `displayTone === "bad"`. |
| `R7-04` | P2 | Astra 7A (`P2-4a`) | Editing a Remote MCP server with a stored static credential sets `Name *` to `readOnly={loading() || staticCredential()}` without disabled styling, letting it capture the initial active focus ring while silently ignoring keystrokes. | Use `disabled={staticCredential()}` (alongside `readOnly={loading()}`) on `mcp-add-name` in `McpConnectionForm.tsx`, matching `Type` and `Authentication` right below it. |
| `R7-05` | P2 | Astra 7A (`P2-4b`) | `SelectControl.tsx` sets `sameWidth={props.sameWidth ?? true}`, yet `select-control.css:5` caps `.oc-select-content` at `360px * var(--ui-scale)`, squishing wide `SelectField` popups (e.g. MCP `Transport`) narrower than their trigger. | Add `data-same-width={props.sameWidth !== false ? "true" : undefined}` on `Select.Content` in `SelectControl.tsx` and apply full anchor width (`width: 100%; max-width: min(var(--kb-popper-content-available-width, 100cqw), ...)`) to `.oc-select-content[data-same-width="true"]` in `select-control.css`. |
| `R7-06` | P1 | Astra 7B (`P1-1`) | Channel Edit modal marks required fields (`Slack App Token *`, etc.) with `*`, `required`, and `aria-required="true"` when enabled, yet `fieldValidationErrors` in `ChannelsPanel.controller.tsx` skips required-field validation, allowing `Save` to persist incomplete enabled channels with a green `Saved` toast. | Export pure `validateChannelRequiredFields` in `services/config-validation.ts` (returning `"dialog.input_required"` for blank non-stored required fields when `enabled !== false`), wire it into `ChannelsPanel.controller.tsx` to block `Save`, and display inline validation feedback on missing required fields once the user edits the form. |
| `R7-07` | P2 | Astra 7B (`P2-1`) | Sticky `.dialog-actions` footer inside scrollable modals uses faint `--divider-soft` with no shadow, visually slicing right across the last input (`签名密钥`) in Channel Edit at `150%` Dark without indicating scrollable overflow. | Upgrade sticky `.dialog-actions` separator in `packages/overlay/src/styles/surfaces/dialog.css` to `border-top: var(--oc-border-width) solid var(--border)` with a subtle upward backdrop shadow. |
| `R7-08` | P2 | Astra 7B (`P2-2`, `P2-3`) | Settings sidebar renders `Release notes` and `About` directly underneath `DATA -> Archive` with no visual separator; Usage `Official sources & reconciliation` disclosure header uses `align-items: flex-start`, pushing the chevron off-center above the `Compare, never sum` pill. | Render `.config-nav-divider` before `PRODUCT_INFO_TABS` in `ConfigDialogHost.tsx` (`settings.06-navigation-layout.css`), and set `align-items: center` on `.usage-section--official > .usage-section__head` (`usage.03-sections.css`). |
| `R7-09` | P2 | Astra 7B (`P2-4`) | All 14 planned/unavailable channel adapters display `"Add the required settings to configure this channel."` in the channel list, inviting users to click `Edit` only to hit a read-only unavailable notice. | Display existing localized `t("channel.runtime_reason.planned")` as row description when `item.runtime_reason === "planned"` in `ChannelsPanel.tsx`. |

### Preserved Contracts & Deferred Out-of-Scope Notes
- **`security-reset.ts` (`7A-P2-1`)**: Existing positive contract test `packages/overlay/test/round30-slices-ct-remediation.test.ts` (`CT-04`) explicitly requires `formatSecurityResetConfirmationMessage` to enumerate active values when `origin` is omitted on project scope. Changing `origin` propagation requires backend `GET /config` changes outside our clean overlay scope and is intentionally preserved.
- **Zero-Conflict i18n Preservation**: `en-US.json` and `zh-CN.json` are actively modified by a parallel task; all 9 Round 7 fixes reuse existing canonical localized keys (`dialog.input_required`, `channel.runtime_reason.planned`) with zero i18n JSON edits.

## Verification Log

- **Focused Positive Non-UI Unit Contract Tests (`bun run --cwd packages/overlay test:unit`)**:
  - `test/round07-settings-hub-contracts.test.ts` (`3/3` pass: `isProviderRowActionLocked`, `canUseDiscoveredModel`, `validateChannelRequiredFields`).
  - `test/round30-slices-ct-remediation.test.ts` (`4/4` pass, confirming preserved `CT-04` security reset contract).
  - `test/wave56-css-token-policy.test.ts` (`6/6` pass).
- **Static, Token, Topology & Production Build Checks**:
  - `bun run --cwd packages/overlay check:css-tokens` — valid (`16217` references across `2` documents, `300` acyclic global tokens, `138` stylesheets, `1008` TS/TSX files).
  - `bun run --cwd packages/overlay typecheck` — `0` errors.
  - `bun run check:module-topology` — `2176` modules, `13287` static edges, `0` cycles.
  - `bun run --cwd packages/overlay build:vite` — built cleanly.
- **Real Live `openai/gpt-6.3-astra` Visible-Chromium GUI Verification (`scratch/verify-r7-gui.cjs`, isolated port `19979`, `headless: false`)**:
  - **Model Lock Telemetry (SQLite `opencorvus.db`)**: `6/6` (`100%`) persisted assistant messages matched `openai/gpt-6.3-astra`.
  - **Runtime Cleanliness**: `0` console errors, `0` uncaught `pageerror`s, `0` unexpected HTTP `4xx`/`5xx` responses, `0` leaked test secrets.
  - **All 9 Fixes Verified Live + High-Resolution Visual Inspection (`01`–`10`)**:
    - `R7-01`: `sawDeleteDisabled: true`, `sawTestDisabled: true`, `sawDisconnectDisabled: true` during real custom-provider edit save.
    - `R7-02`: `ghostCount: 0`, `remaining: 0` across continuous `MutationObserver` + timed checks (`50ms`–`1500ms`) after deleting `astra-r7-custom`.
    - `R7-03`: Failed custom provider `Use bad-probe-model` disabled (`disabled: true`) in `Local Environment Discovery` while healthy discovered providers stayed enabled.
    - `R7-04`: Editing static-credential remote MCP server renders `Name *` disabled (`disabled: true`, `nameIsFocused: false`).
    - `R7-05`: Dark `150%` MCP `Transport` `SelectField` popup (`data-same-width="true"`) matched trigger width (`775px` vs `775px`, `deltaPx: 0`).
    - `R7-06`: Dark `150%` `zh-CN` Slack Edit with only `Bot Token` filled shows inline error `"请输入内容后再继续。"` on `App Token *` and disables `Save`; toggling `Enabled` off clears required errors and enables `Save`.
    - `R7-07`: Sticky modal `.dialog-actions` renders crisp `var(--border-strong)` top hairline + upward backdrop shadow separating scrollable inputs from footer buttons at Dark `150%`.
    - `R7-08`: `.config-nav-divider` (`flex-shrink: 0`, `height: 1px`, `role="separator"`) cleanly separates `DATA -> Archive` from `Release notes` & `About`; Usage `Official sources & reconciliation` header (`align-items: center`) vertically centers the chevron in Light `100%` and Dark `150%` `zh-CN`.
    - `R7-09`: All `14/14` planned/unavailable channel adapters display `"Channel connector is planned and not available in this build."` (`stillSaysAddRequiredCount: 0`).
