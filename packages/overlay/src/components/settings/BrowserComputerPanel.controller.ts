import { batch, createEffect, createMemo, createResource, createSignal, on, onCleanup, untrack } from "solid-js"
import { boardStore } from "../../store/board"
import { appStore } from "../../store/app"
import {
  currentProjectConfigRequestOptions, browserComputerDraftPatch, saveBrowserMode, projectConfigWriteEvidence,
} from "../../services/config"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../../services/api"
import { getComputerHealth, summarizeComputerHealth } from "../../services/computer"
import { activeProjectDirectory } from "../../services/project-directory"
import { setUnsavedExitGuardState } from "../../services/unsaved-exit-guard"
import { t } from "../../utils/i18n"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { isFormSubmitShortcut } from "../../utils/keyboard"
import { createBrowserExtensionMonitor } from "../BrowserExtensionFeed"
import { type SegmentedControlOption } from "../ui/SegmentedControl"
import { handleInlineFormEscape } from "./inline-form-escape"
import { createSettingsProjectFolderPicker } from "./SettingsProjectFolderButton"
import {
  DEFAULT_SENSITIVE_APPS, isBrowserComputerDraftDirty, parseBrowserComputerDraft,
  validateBrowserComputerCdpEndpoint, type BrowserMode, type CdpEndpointValidationError,
  type ComputerCaptureScope,
} from "./browser-computer-draft"

type EphemeralBrowserComputerDraft = ReturnType<typeof parseBrowserComputerDraft>

// Keep unsaved Browser & Desktop drafts in memory only across Settings tab switches.
const ephemeralBrowserComputerDrafts = new Map<string, {
  receipt: ReturnType<typeof createSignal<"saved" | "warning" | undefined>>
  baseline: EphemeralBrowserComputerDraft
  snapshot: EphemeralBrowserComputerDraft
}>
function syncBrowserComputerExitGuard(): void {
  setUnsavedExitGuardState("settings:browser-computer", ephemeralBrowserComputerDrafts.size > 0)
}
onAuthChange(() => {
  ephemeralBrowserComputerDrafts.clear()
  syncBrowserComputerExitGuard()
})

export function createBrowserComputerPanel() {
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
      ephemeralBrowserComputerDrafts.set(key, { baseline: baseline(), snapshot, receipt: createSignal<"saved" | "warning">() })
    } else {
      hasLocalEdits = false
      draftOwner = undefined
      applySavedDraft()
      ephemeralBrowserComputerDrafts.delete(key)
    }
    syncBrowserComputerExitGuard()
  }
  function clearEphemeralDraft(key = draftScopeKey()) {
    if (key) ephemeralBrowserComputerDrafts.delete(key)
    syncBrowserComputerExitGuard()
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
      const restoredRevision = editRevision
      createEffect(on(cached.receipt[0], (receipt) => {
        if (!receipt || !mounted || scope() !== currentScope) return
        const newer = editRevision !== restoredRevision || ephemeralBrowserComputerDrafts.has(key)
        if (newer && !hasLocalEdits) return
        if (!newer) {
          hasLocalEdits = false
          draftOwner = undefined
          applySavedDraft()
        }
        if (receipt === "warning") {
          setSaveError({ warning: true, key: newer ? "settings.earlier_saved_warning" : "channel.config_saved_with_issues" })
        } else {
          setSaveNotice(newer ? "settings.earlier_saved" : "automation.saved")
        }
      }))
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
                  const radio = panelRef.querySelector<HTMLInputElement>(
                    '.browser-extension-modes input[type="radio"]:checked',
                  )
                  const visibleItem = radio?.closest<HTMLElement>(".oc-segmented__item") ?? radio
                  visibleItem?.scrollIntoView({ block: "nearest", inline: "nearest" })
                  radio?.focus({ preventScroll: true })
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
    const accepted = (receipt: "saved" | "warning") => {
      // A restored snapshot keeps its identity across tab switches. Each edit
      // produces a new snapshot, even when it returns to the submitted values.
      const cached = key && ephemeralBrowserComputerDrafts.get(key)
      if (key && token && cached === token) clearEphemeralDraft(key)
      if (!current() && token) token.receipt[1](receipt)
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
      const savedCurrent = accepted("saved")
      if (current()) {
        setSaveNotice(savedCurrent ? "automation.saved" : "settings.earlier_saved")
        restoreFooterActionFocus(origin, footerOwnedAtStart)
      }
    } catch (error) {
      const warning = projectConfigWriteEvidence(error).kind === "committed"
      const savedCurrent = warning && accepted("warning")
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

  return {
    directory, projectPicker, browserEnabled, setBrowserEnabled, extension, savedDraft, setBaseline,
    browserMode, setBrowserMode, cdpEndpoint, setCdpEndpoint, allowPrivateNetwork, setAllowPrivateNetwork,
    browserHeadless, setBrowserHeadless, computerEnabled, setComputerEnabled, captureScope, setCaptureScope,
    agentCursor, setAgentCursor, appDenylist, setAppDenylist, saving, saveNotice, setSaveNotice, saveError,
    setSaveError, cdpEndpointError, setCdpEndpointError, persistEphemeralDraft, applyEdit, dirty,
    computerEnabledSaved, healthSource, health, refetchHealth, healthSummary, browserModeOptions,
    captureScopeOptions, ready, canSave, handleDraftTextKeyDown, saveChanges, resetDraft,
    get panelRef() { return panelRef },
    set panelRef(value: typeof panelRef) { panelRef = value },
    get cdpEndpointInput() { return cdpEndpointInput },
    set cdpEndpointInput(value: typeof cdpEndpointInput) { cdpEndpointInput = value },
    get saveFeedbackRef() { return saveFeedbackRef },
    set saveFeedbackRef(value: typeof saveFeedbackRef) { saveFeedbackRef = value },
    get projectScopeTrigger() { return projectScopeTrigger },
    set projectScopeTrigger(value: typeof projectScopeTrigger) { projectScopeTrigger = value },
  }
}
