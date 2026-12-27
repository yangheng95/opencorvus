import { batch, createEffect, createMemo, createResource, createSignal, on, onCleanup, Show, untrack } from "solid-js"
import { boardStore } from "../../store/board"
import { appStore } from "../../store/app"
import { currentProjectConfigRequestOptions, browserComputerDraftPatch, saveBrowserMode, projectConfigWriteEvidence } from "../../services/config"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../../services/api"
import { getComputerHealth, summarizeComputerHealth } from "../../services/computer"
import { activeProjectDirectory } from "../../services/project-directory"
import { t } from "../../utils/i18n"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { isFormSubmitShortcut } from "../../utils/keyboard"
import { BrowserExtensionCard } from "../BrowserExtensionCard"
import { createBrowserExtensionMonitor } from "../BrowserExtensionFeed"
import { Badge } from "../ui/Badge"
import { Button } from "../ui/Button"
import { Feedback } from "../ui/Feedback"
import { SegmentedControl, type SegmentedControlOption } from "../ui/SegmentedControl"
import { Switch } from "../ui/Switch"
import { TextField } from "../ui/TextField"
import { handleInlineFormEscape } from "./inline-form-escape"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { SettingsProjectScope } from "./SettingsProjectScope"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import {
  DEFAULT_SENSITIVE_APPS,
  isBrowserComputerDraftDirty,
  parseBrowserComputerDraft,
  validateBrowserComputerCdpEndpoint,
  type BrowserMode,
  type CdpEndpointValidationError,
  type ComputerCaptureScope,
} from "./browser-computer-draft"


type EphemeralBrowserComputerDraft = ReturnType<typeof parseBrowserComputerDraft>

// Keep unsaved Browser & Desktop drafts in memory only across Settings tab switches.
const ephemeralBrowserComputerDrafts = new Map<string, {
  baseline: EphemeralBrowserComputerDraft
  snapshot: EphemeralBrowserComputerDraft
}>
onAuthChange(() => ephemeralBrowserComputerDrafts.clear())

export default function BrowserComputerPanel() {
  const directory = createMemo(() => activeProjectDirectory().trim())
  let projectScopeTrigger: HTMLElement | undefined
  const projectPicker = createSettingsProjectFolderPicker({
    directory,
    projectScopeTrigger: () => projectScopeTrigger,
  })

  const [browserEnabled, setBrowserEnabled] = createSignal(true)
  const extension = createBrowserExtensionMonitor()
  const savedDraft = createMemo(() => parseBrowserComputerDraft(appStore.config))
  const [baseline, setBaseline] = createSignal(savedDraft())
  const [browserMode, setBrowserMode] = createSignal<BrowserMode>(baseline().browserMode)
  const [cdpEndpoint, setCdpEndpoint] = createSignal("")
  const [allowPrivateNetwork, setAllowPrivateNetwork] = createSignal(false)
  const [browserHeadless, setBrowserHeadless] = createSignal(false)

  const [computerEnabled, setComputerEnabled] = createSignal(true)
  const [captureScope, setCaptureScope] = createSignal<ComputerCaptureScope>("auto")
  const [agentCursor, setAgentCursor] = createSignal(true)
  const [appDenylist, setAppDenylist] = createSignal(DEFAULT_SENSITIVE_APPS.join(", "))

  const [saving, setSaving] = createSignal(false)
  const [saveNotice, setSaveNotice] = createSignal("")
  const [saveError, setSaveError] = createSignal<{ key: string; error?: string; details?: string; warning?: boolean } | null>(null)
  const [cdpEndpointError, setCdpEndpointError] = createSignal<CdpEndpointValidationError | null>(null)
  let panelRef: HTMLDivElement | undefined
  let cdpEndpointInput: HTMLInputElement | undefined
  let mounted = true
  let healthController: AbortController | undefined
  const abortHealthRead = () => {
    healthController?.abort()
    healthController = undefined
  }
  onCleanup(() => {
    mounted = false
    abortHealthRead()
  })
  let hasLocalEdits = false
  const scope = createMemo(on(
    [directory, () => boardStore.selectEpoch, () => captureApiAuthority().revision],
    ([dir]) => dir ? Object.freeze(currentProjectConfigRequestOptions()) : undefined,
  ))
  const draftScopeKey = () => {
    const dir = directory()
    return dir ? `${dir}\0${captureApiAuthority().revision}` : undefined
  }
  let draftOwner: ReturnType<typeof scope>
  let editRevision = 0
  function currentDraftSnapshot(): EphemeralBrowserComputerDraft {
    return {
      browserEnabled: browserEnabled(),
      browserMode: browserMode(),
      cdpEndpoint: cdpEndpoint(),
      allowPrivateNetwork: allowPrivateNetwork(),
      browserHeadless: browserHeadless(),
      computerEnabled: computerEnabled(),
      captureScope: captureScope(),
      agentCursor: agentCursor(),
      appDenylist: appDenylist(),
    }
  }
  function persistEphemeralDraft() {
    const key = draftScopeKey()
    if (!key) return
    const snapshot = currentDraftSnapshot()
    if (isBrowserComputerDraftDirty(snapshot, baseline())) {
      ephemeralBrowserComputerDrafts.set(key, { baseline: baseline(), snapshot })
    } else {
      hasLocalEdits = false
      draftOwner = undefined
      applySavedDraft()
      ephemeralBrowserComputerDrafts.delete(key)
    }
  }
  function clearEphemeralDraft(key = draftScopeKey()) {
    if (key) ephemeralBrowserComputerDrafts.delete(key)
  }
  function edited() {
    hasLocalEdits = true
    draftOwner = scope()
    editRevision++
    setSaveError(null)
    setCdpEndpointError(null)
    setSaveNotice("")
  }
  function applyEdit(update: () => void) {
    batch(() => {
      edited()
      update()
    })
    persistEphemeralDraft()
  }
  function applySavedDraft(saved = savedDraft(), original = saved) {
    setBaseline(original)
    setBrowserMode(saved.browserMode)
    setBrowserEnabled(saved.browserEnabled)
    setCdpEndpoint(saved.cdpEndpoint)
    setAllowPrivateNetwork(saved.allowPrivateNetwork)
    setBrowserHeadless(saved.browserHeadless)
    setComputerEnabled(saved.computerEnabled)
    setCaptureScope(saved.captureScope)
    setAgentCursor(saved.agentCursor)
    setAppDenylist(saved.appDenylist)
  }
  createEffect(on(scope, (currentScope) => {
    const key = draftScopeKey()
    const cached = key ? ephemeralBrowserComputerDrafts.get(key) : undefined
    setSaving(false)
    setSaveError(null)
    setCdpEndpointError(null)
    setSaveNotice("")
    if (cached && currentScope) {
      hasLocalEdits = true
      draftOwner = currentScope
      applySavedDraft(cached.snapshot, cached.baseline)
    } else {
      hasLocalEdits = false
      draftOwner = undefined
      clearEphemeralDraft(key)
    }
  }))
  const dirty = createMemo(() => isBrowserComputerDraftDirty(currentDraftSnapshot(), baseline()))

  const computerEnabledSaved = createMemo(() => savedDraft().computerEnabled)
  const healthSource = createMemo(() =>
    appStore.connected && directory() && computerEnabledSaved()
      ? { authority: captureApiAuthority(), directory: directory() }
      : undefined,
  )
  createEffect(() => {
    healthSource()
    onCleanup(abortHealthRead)
  })
  const [health, { refetch: refetchHealth }] = createResource(
    healthSource,
    async (source) => {
      if (!source) return null
      abortHealthRead()
      const controller = new AbortController()
      healthController = controller
      try {
        const report = await getComputerHealth({
          directory: source.directory,
          authority: source.authority,
          signal: controller.signal,
        })
        if (!mounted || controller.signal.aborted || healthController !== controller || !isApiAuthorityCurrent(source.authority)) {
          throw controller.signal.reason ?? new DOMException("Aborted", "AbortError")
        }
        return { scope: source, report }
      } finally {
        if (healthController === controller) healthController = undefined
      }
    },
  )
  const healthSummary = createMemo(() => {
    if (health.loading || health.error) return null
    const current = healthSource()
    const result = health()
    if (!current || !result || result.scope !== current || !isApiAuthorityCurrent(result.scope.authority)) return null
    return summarizeComputerHealth(result.report)
  })

  createEffect(() => {
    scope()
    const saved = savedDraft()
    if (hasLocalEdits && (!appStore.config || untrack(dirty))) return
    hasLocalEdits = false
    draftOwner = undefined
    applySavedDraft(saved)
  })

  const browserModeOptions = (): SegmentedControlOption<BrowserMode>[] => [
    { value: "isolated", label: t("automation.browser.mode.isolated"), tone: "accent" },
    { value: "remote_debugging", label: t("automation.browser.mode.remote_debugging"), tone: "ok" },
    { value: "extension", label: t("automation.browser.mode.extension"), tone: "ok" },
    { value: "attached_chrome", label: t("automation.browser.mode.attached_chrome"), tone: "warn" },
    { value: "cdp_endpoint", label: t("automation.browser.mode.cdp_endpoint"), tone: "neutral" },
  ]

  const captureScopeOptions = (): SegmentedControlOption<ComputerCaptureScope>[] => [
    { value: "auto", label: t("automation.computer.scope.auto"), tone: "accent" },
    { value: "window", label: t("automation.computer.scope.window"), tone: "neutral" },
    { value: "desktop", label: t("automation.computer.scope.desktop"), tone: "warn" },
  ]

  const ready = () => Boolean(scope()) && appStore.config != null && appStore.connected && !projectPicker.choosing()
  const canSave = () => ready() && dirty() && !saving() && !extension()?.busy()

  function handleDraftTextKeyDown(event: KeyboardEvent, multiline = false) {
    if (dirty() || saving()) {
      const fromCdpInput = event.currentTarget === cdpEndpointInput
      if (
        handleInlineFormEscape(
          event,
          () => {
            resetDraft()
            if (fromCdpInput) {
              queueMicrotask(() => {
                if (!mounted || !panelRef?.isConnected) return
                if (!cdpEndpointInput?.isConnected) {
                  panelRef
                    .querySelector<HTMLInputElement>('.browser-extension-modes input[type="radio"]:checked')
                    ?.focus({ preventScroll: true })
                }
              })
            }
          },
          saving(),
        )
      ) {
        return
      }
    }
    if (isFormSubmitShortcut(event, multiline)) {
      event.preventDefault()
      if (canSave()) void saveChanges()
    }
  }

  async function saveChanges(origin?: HTMLButtonElement) {
    const owner = draftOwner
    if (!owner || scope() !== owner || !ready() || saving() || extension()?.busy()) return
    const key = draftScopeKey()
    const token = key && ephemeralBrowserComputerDrafts.get(key)
    const revision = editRevision
    const current = () => mounted && scope() === owner
    const accepted = () => {
      // A restored snapshot keeps its identity across tab switches. Each edit
      // produces a new snapshot, even when it returns to the submitted values.
      const cached = key && ephemeralBrowserComputerDrafts.get(key)
      if (key && token && cached === token) clearEphemeralDraft(key)
      if (!current() || revision !== editRevision || (cached && cached !== token)) return false
      hasLocalEdits = false
      draftOwner = undefined
      applySavedDraft()
      return true
    }
    const footerOwnedAtStart = Boolean(origin && document.activeElement === origin)
    setSaving(true)
    setSaveNotice("")
    setSaveError(null)
    setCdpEndpointError(null)

    const trimmedEndpoint = cdpEndpoint().trim()
    const endpointIssue = validateBrowserComputerCdpEndpoint(browserMode(), trimmedEndpoint)
    if (endpointIssue) {
      setCdpEndpointError(endpointIssue)
      setSaving(false)
      if (cdpEndpointInput?.isConnected) cdpEndpointInput.focus()
      return
    }

    try {
      const patch = browserComputerDraftPatch(baseline(), currentDraftSnapshot())
      if (!patch) return
      await saveBrowserMode(patch.browser?.mode, { scope: "project", owner, patch })
      const savedCurrent = accepted()
      if (current()) {
        setSaveNotice(savedCurrent ? "automation.saved" : "settings.earlier_saved")
        restoreFooterActionFocus(origin, footerOwnedAtStart)
      }
    } catch (error) {
      const warning = projectConfigWriteEvidence(error).kind === "committed"
      const savedCurrent = warning && accepted()
      if (!current()) return
      setSaveError({
        warning,
        key: warning ? savedCurrent ? "channel.config_saved_with_issues" : "settings.earlier_saved_warning" : "automation.save_failed",
        error: formatErrorSummary(error),
        details: formatErrorDetails(error),
      })
      if (savedCurrent) restoreFooterActionFocus(origin, footerOwnedAtStart)
    } finally {
      if (current()) setSaving(false)
    }
  }

  let saveFeedbackRef: HTMLDivElement | undefined

  function restoreFooterActionFocus(
    origin?: HTMLButtonElement,
    ownedAtStart = false,
    options?: { allowScroll?: boolean },
  ) {
    const active = document.activeElement
    const shouldMove =
      (origin && active === origin) ||
      (ownedAtStart && (active === document.body || active === null))
    if (!shouldMove) return
    queueMicrotask(() => {
      if (!mounted || !panelRef?.isConnected) return
      if (saveFeedbackRef?.isConnected) {
        saveFeedbackRef.focus({ preventScroll: true })
        return
      }
      const fallback = panelRef.querySelector<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )
      const target = fallback ?? panelRef
      if (options?.allowScroll) {
        target.focus()
        const visibleContainer =
          target instanceof HTMLInputElement && target.type === "checkbox"
            ? (target.closest<HTMLElement>(".oc-settings-row, .oc-switch") ?? target)
            : target
        visibleContainer.scrollIntoView({ block: "nearest" })
      } else {
        target.focus({ preventScroll: true })
      }
    })
  }

  function resetDraft(origin?: HTMLButtonElement) {
    const ownedAtStart = Boolean(origin && document.activeElement === origin)
    hasLocalEdits = false
    draftOwner = undefined
    editRevision++
    applySavedDraft()
    clearEphemeralDraft()
    setSaveError(null)
    setCdpEndpointError(null)
    setSaveNotice("")
    if (origin) restoreFooterActionFocus(origin, ownedAtStart, { allowScroll: true })
  }

  return (
    <SettingsPanel
      ref={(el) => {
        panelRef = el
      }}
      tabIndex={-1}
      class="automation-settings-panel"
      data-ui="browser-computer-settings-panel"
    >
      <Show
        when={directory()}
        fallback={
          <Feedback
            tone="info"
            title={t("automation.project_required_title")}
            actions={<SettingsProjectFolderButton picker={projectPicker} primary />}
          >
            {t("automation.project_required_body")}
          </Feedback>
        }
      >
        {(dir) => (
          <SettingsProjectScope
            directory={dir()}
            triggerRef={(el) => {
              projectScopeTrigger = el
            }}
          />
        )}
      </Show>

      <SettingsGroup
        title={t("automation.browser.title")}
        description={t("automation.browser.description")}
      >
        <SettingsRow
          title={<label for="settings-browser-enabled">{t("automation.browser.enabled")}</label>}
          desc={t("automation.browser.enabled_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-browser-enabled"
              data-ui="settings-browser-enabled"
              checked={browserEnabled()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setBrowserEnabled(checked))}
            />
          }
        />

        <SettingsRow
          title={t("automation.browser.mode.label")}
          desc={t("automation.browser.mode.hint")}
        >
          <SegmentedControl
            class="browser-extension-modes"
            options={browserModeOptions().map((option) => ({ ...option, disabled: !ready() || saving() || extension()?.busy() }))}
            value={browserMode()}
            ariaLabel={t("automation.browser.mode.label")}
            size="sm"
            onChange={(next) => applyEdit(() => setBrowserMode(next))}
          />
        </SettingsRow>

        <SettingsRow>
          <BrowserExtensionCard variant="settings" monitor={extension} disabled={saving()}
            onModeChanged={() => {
              const mode = savedDraft().browserMode
              setBaseline(previous => ({ ...previous, browserMode: mode }))
              setBrowserMode(mode)
              persistEphemeralDraft()
              setSaveNotice("")
              setSaveError(null)
              setCdpEndpointError(null)
            }}
          />
        </SettingsRow>

        <Show when={browserMode() === "cdp_endpoint" || cdpEndpoint().trim().length > 0}>
          <SettingsRow>
            <TextField.Root as="label" invalid={Boolean(cdpEndpointError())}>
              <TextField.Label>{t("automation.browser.cdp_endpoint_label")}</TextField.Label>
              <TextField.Input
                ref={(el) => {
                  cdpEndpointInput = el
                }}
                type="url"
                spellcheck={false}
                autocomplete="off"
                data-ui="settings-browser-cdp-endpoint"
                value={cdpEndpoint()}
                placeholder="http://127.0.0.1:9222"
                disabled={!ready() || saving()}
                onKeyDown={(e) => handleDraftTextKeyDown(e, false)}
                onInput={(e) => applyEdit(() => setCdpEndpoint(e.currentTarget.value))}
              />
              <Show when={cdpEndpointError()}>
                {(issue) => (
                  <TextField.ErrorMessage role="alert">
                    {t(
                      issue() === "required"
                        ? "automation.browser.cdp_endpoint_required"
                        : "automation.browser.cdp_endpoint_invalid",
                    )}
                  </TextField.ErrorMessage>
                )}
              </Show>
            </TextField.Root>
          </SettingsRow>
        </Show>

        <SettingsRow
          title={<label for="settings-browser-private-net">{t("automation.browser.allow_private_network")}</label>}
          desc={t("automation.browser.allow_private_network_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-browser-private-net"
              data-ui="settings-browser-private-net"
              checked={allowPrivateNetwork()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setAllowPrivateNetwork(checked))}
            />
          }
        />

        <SettingsRow
          title={<label for="settings-browser-headless">{t("automation.browser.headless")}</label>}
          desc={t("automation.browser.headless_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-browser-headless"
              data-ui="settings-browser-headless"
              checked={browserHeadless()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setBrowserHeadless(checked))}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup
        title={t("automation.computer.title")}
        description={t("automation.computer.description")}
      >
        <SettingsRow
          title={<label for="settings-computer-enabled">{t("automation.computer.enabled")}</label>}
          desc={t("automation.computer.enabled_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-computer-enabled"
              data-ui="settings-computer-enabled"
              checked={computerEnabled()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setComputerEnabled(checked))}
            />
          }
        />

        <SettingsRow
          title={t("automation.computer.scope.label")}
          desc={t("automation.computer.scope.hint")}
          align="center"
          actions={
            <SegmentedControl
              options={captureScopeOptions().map((option) => ({ ...option, disabled: !ready() || saving() }))}
              value={captureScope()}
              ariaLabel={t("automation.computer.scope.label")}
              size="sm"
              onChange={(next) => applyEdit(() => setCaptureScope(next))}
            />
          }
        />

        <SettingsRow
          title={<label for="settings-computer-cursor">{t("automation.computer.agent_cursor")}</label>}
          desc={t("automation.computer.agent_cursor_hint")}
          align="center"
          interactive
          actions={
            <Switch
              inputID="settings-computer-cursor"
              data-ui="settings-computer-cursor"
              checked={agentCursor()}
              disabled={!ready() || saving()}
              onChange={(checked) => applyEdit(() => setAgentCursor(checked))}
            />
          }
        />

        <SettingsRow
          title={t("automation.computer.self_control_title")}
          desc={t("automation.computer.self_control_hint")}
          align="center"
          actions={<Badge tone="ok">{t("automation.computer.self_control_badge")}</Badge>}
        />

        <SettingsRow>
          <TextField.Root as="label" variant="multiline">
            <TextField.Label>{t("automation.computer.app_denylist_label")}</TextField.Label>
            <TextField.TextArea
              rows={2}
              spellcheck={false}
              autocomplete="off"
              data-ui="settings-computer-app-denylist"
              value={appDenylist()}
              placeholder="1Password, Bitwarden, Keychain Access"
              disabled={!ready() || saving()}
              onKeyDown={(e) => handleDraftTextKeyDown(e, true)}
              onInput={(e) => applyEdit(() => setAppDenylist(e.currentTarget.value))}
            />
          </TextField.Root>
        </SettingsRow>

        <SettingsRow
          title={t("automation.computer.driver_health_title")}
          desc={
            !computerEnabledSaved()
              ? t("automation.computer.driver_health_disabled")
              : health.loading
                ? t("automation.computer.driver_health_checking")
                : health.error
                  ? t("automation.computer.driver_health_error", { error: formatErrorSummary(health.error) })
                  : healthSummary()
                    ? healthSummary()!.status === "ok"
                      ? t("automation.computer.driver_health_ready", {
                          version: healthSummary()!.version,
                          platform: healthSummary()!.platform,
                        })
                      : t("automation.computer.driver_health_degraded", {
                          version: healthSummary()!.version,
                          platform: healthSummary()!.platform,
                          overall: healthSummary()!.overall,
                        })
                    : t("automation.computer.driver_health_disconnected")
          }
          align="center"
          actions={
            <div class="automation-settings-panel__health-actions">
              <Show when={!computerEnabledSaved() || !health.loading}>
                <Badge
                  tone={
                    !computerEnabledSaved()
                      ? "neutral"
                      : health.error || !healthSummary() || healthSummary()!.status !== "ok"
                        ? "warn"
                        : "ok"
                  }
                >
                  {!computerEnabledSaved()
                    ? t("automation.computer.driver_health_disabled_badge")
                    : health.error || !healthSummary()
                      ? t("automation.computer.driver_health_unavailable")
                      : healthSummary()!.status === "ok"
                        ? t("automation.computer.driver_health_ok")
                        : t("automation.computer.driver_health_attention")}
                </Badge>
              </Show>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tone="neutral"
                data-ui="settings-computer-health-recheck"
                disabled={!appStore.connected || !directory() || !computerEnabledSaved()}
                aria-disabled={health.loading || undefined}
                aria-busy={health.loading || undefined}
                onClick={() => {
                  if (!health.loading && healthSource()) void refetchHealth()
                }}
              >
                {t("automation.computer.driver_health_recheck")}
              </Button>
            </div>
          }
        />
        <Show when={!health.loading && !health.error && healthSummary()?.status === "degraded"}>
          <Feedback
            tone="warning"
            data-ui="settings-computer-health-issues"
            details={
              healthSummary()!.issues.length > 0
                ? healthSummary()!
                    .issues.map((check) => `[${check.status}] ${check.name}: ${check.message}`)
                    .join("\n")
                : undefined
            }
          >
            {healthSummary()!.issues.length > 0
              ? `${t("automation.computer.driver_health_issues_heading")} ${healthSummary()!
                  .issues.map((check) => `${check.name} — ${check.message.trim().replace(/[.\u3002]+$/, "")}`)
                  .join("; ")}`
              : t("automation.computer.driver_health_degraded", {
                  version: healthSummary()!.version,
                  platform: healthSummary()!.platform,
                  overall: healthSummary()!.overall,
                })}
          </Feedback>
        </Show>
      </SettingsGroup>

      <Show when={saveError()}>
        {(err) => (
          <div ref={(el) => { saveFeedbackRef = el }} tabIndex={-1}>
            <Feedback tone={err().warning ? "warning" : "error"} details={err().details}>
              {t(err().key, { error: err().error ?? "" })}
            </Feedback>
          </div>
        )}
      </Show>
      <Show when={saveNotice()}>
        {(notice) => (
          <div ref={(el) => { saveFeedbackRef = el }} tabIndex={-1}>
            <Feedback tone="success">{t(notice())}</Feedback>
          </div>
        )}
      </Show>

      <div class="automation-settings-panel__footer">
        <Button
          type="button"
          variant="outline"
          size="sm"
          tone="neutral"
          data-ui="settings-automation-reset"
          disabled={!dirty()}
          aria-disabled={saving() || undefined}
          onClick={(event) => {
            if (!saving()) resetDraft(event.currentTarget)
          }}
        >
          {t("automation.reset")}
        </Button>
        <Button
          type="button"
          variant="solid"
          size="sm"
          tone="accent"
          data-ui="settings-automation-save"
          disabled={!ready() || !dirty()}
          aria-disabled={saving() || Boolean(extension()?.busy()) || undefined}
          aria-busy={saving() || undefined}
          onClick={(event) => {
            if (canSave()) void saveChanges(event.currentTarget)
          }}
        >
          {saving() ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </SettingsPanel>
  )
}
