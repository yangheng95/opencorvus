import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { appStore } from "../../store/app"
import {
  ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, onAuthChange, type ApiAuthority,
} from "../../services/api"
import { boardStore, activeTaskID } from "../../store/board"
import {
  currentProjectConfigRequestOptions, isNetworkProxyDraftDirty, patchConfig, projectConfigWriteEvidence,
  testNetworkProxy, validateNetworkProxyInput, type NetworkProxyDraft, type NetworkProxyTestResult,
} from "../../services/config"
import { loadConfigInfo } from "../../services/config-load"
import { reportError } from "../../services/diagnostics"
import { t } from "../../utils/i18n"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { isFormSubmitShortcut } from "../../utils/keyboard"
import { activeProjectDirectory } from "../../services/project-directory"
import { setUnsavedExitGuardState } from "../../services/unsaved-exit-guard"
import { handleInlineFormEscape } from "./inline-form-escape"
import { createSettingsProjectFolderPicker } from "./SettingsProjectFolderButton"
import { createProxyDraftCache, proxyDraftKey } from "./network-proxy-draft"
import { formatNetworkProxyTestFeedback } from "./network-proxy-feedback"

// Only a password edit can supply a value to the wire. The cache uses the
// server's reserved marker for an untouched field, including across tab switches.
const REDACTED = "<redacted>"

function configuredProxy(): {
  llmProvider: boolean
  webResearch: boolean
  url: string
  username: string
  password: string
} {
  const proxy = appStore.config?.network?.proxy
  const url = typeof proxy?.url === "string" ? proxy.url : ""
  return {
    llmProvider: proxy?.llmProvider === true,
    webResearch: proxy?.webResearch === true,
    url,
    username: typeof proxy?.username === "string" ? proxy.username : "",
    password: proxy?.password ? REDACTED : "",
  }
}

interface ProxyInput {
  proxyUrl: string
  proxyUsername: string
  proxyPassword?: string
}

interface NetworkOperationOwner {
  generation: number
  authority: ApiAuthority
  selectionEpoch: number
  taskID: string
  directory: string
  draftGeneration: number
  cachedDraft?: symbol
}

interface NetworkFeedback {
  warning?: boolean
  field?: "url" | "username"
  key: string
  details?: string
}

type ProxyCommit = "saved" | "deleted" | "inherited" | "newer-draft"
const draftKey = () => proxyDraftKey(captureApiAuthority(), activeProjectDirectory())
const proxyDrafts = createProxyDraftCache(draftKey, (dirty) =>
  setUnsavedExitGuardState("settings:network-proxy", dirty),
)
onAuthChange(proxyDrafts.clearAll)

export function createNetworkPanel() {
  const [llmProvider, setLlmProvider] = createSignal(false)
  const [webResearch, setWebResearch] = createSignal(false)
  const [url, setUrl] = createSignal("")
  const [username, setUsername] = createSignal("")
  const [password, setPassword] = createSignal(REDACTED)
  const passwordConfigured = () => password() === REDACTED && !!configuredProxy().password
  const [write, setWrite] = createSignal<"save" | "delete">()
  const [proxyReload, setProxyReload] = createSignal<NetworkOperationOwner>()
  const [testing, setTesting] = createSignal(false)
  const [commit, setCommit] = createSignal<ProxyCommit>()
  const [error, setError] = createSignal<NetworkFeedback | null>(null)
  const [testResult, setTestResult] = createSignal<NetworkProxyTestResult | null>(null)
  const saving = () => write() === "save"
  const deleting = () => write() === "delete"
  const busy = () => !!write() || testing() || reloadingProxy()
  const proxyConfigured = createMemo(() => !!appStore.config?.network?.proxy)
  const proxyDirty = createMemo(() =>
    isNetworkProxyDraftDirty(
      {
        llmProvider: llmProvider(),
        webResearch: webResearch(),
        url: url(),
        username: username(),
        password: password() === REDACTED ? configuredProxy().password : password(),
      },
      configuredProxy(),
    ),
  )
  const directory = createMemo(() => activeProjectDirectory().trim())
  let operationGeneration = 0
  let draftGeneration = 0
  // A newer authored draft stays independent of the last accepted configuration.
  let adoptedDraftGeneration = 0
  let scopeIdentity = ""
  let selectionEpoch = -1
  let projectScopeTrigger: HTMLElement | undefined
  let urlInput: HTMLInputElement | undefined
  let usernameInput: HTMLInputElement | undefined
  let testController: AbortController | undefined
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined
  const projectPicker = createSettingsProjectFolderPicker({
    directory,
    projectScopeTrigger: () => projectScopeTrigger,
  })
  const reloadingProxy = () => {
    const owner = proxyReload()
    return owner !== undefined && ownsScope(owner)
  }
  const proxyFormReady = () => !!directory() && !projectPicker.choosing() && !reloadingProxy() && appStore.config != null
  const proxyLoadIssue = () => appStore.configLoadIssues.find((issue) => issue.resource === "config")

  createEffect(() => {
    const nextScopeIdentity = draftKey()
    const scopeChanged = nextScopeIdentity !== scopeIdentity
    if (scopeChanged || selectionEpoch !== boardStore.selectEpoch) {
      selectionEpoch = boardStore.selectEpoch
      scopeIdentity = nextScopeIdentity
      operationGeneration += 1
      testController?.abort()
      testController = undefined
      setWrite(undefined)
      setProxyReload(undefined)
      if (scopeChanged) adoptedDraftGeneration = draftGeneration
      setTesting(false)
      setError(null)
      setCommit(undefined)
      if (feedbackTimer) clearTimeout(feedbackTimer)
      feedbackTimer = undefined
    }
    const proxy = configuredProxy()
    if (scopeChanged) {
      const cached = proxyDrafts.read()?.draft
      if (cached && isNetworkProxyDraftDirty({
        ...cached, password: cached.password === REDACTED ? proxy.password : cached.password,
      }, proxy)) {
        draftGeneration += 1
        setLlmProvider(cached.llmProvider)
        setWebResearch(cached.webResearch)
        setUrl(cached.url)
        setUsername(cached.username)
        setPassword(cached.password)
        setTestResult(null)
        return
      }
      proxyDrafts.clear()
    }
    if (write() || adoptedDraftGeneration !== draftGeneration) return
    adoptedDraftGeneration = ++draftGeneration
    setLlmProvider(proxy.llmProvider)
    setWebResearch(proxy.webResearch)
    setUrl(proxy.url)
    setUsername(proxy.username)
    setPassword(REDACTED)
    setTestResult(null)
  })

  function captureOwner(): NetworkOperationOwner {
    return {
      generation: ++operationGeneration,
      authority: captureApiAuthority(),
      selectionEpoch: boardStore.selectEpoch,
      taskID: String(activeTaskID() || "").trim(),
      directory: directory(),
      draftGeneration,
      cachedDraft: proxyDrafts.read()?.token,
    }
  }

  function ownsScope(owner: NetworkOperationOwner): boolean {
    return (
      isApiAuthorityCurrent(owner.authority) &&
      owner.selectionEpoch === boardStore.selectEpoch &&
      owner.generation === operationGeneration &&
      owner.taskID === String(activeTaskID() || "").trim() &&
      owner.directory === directory()
    )
  }

  function ownsCurrentDraft(owner: NetworkOperationOwner): boolean {
    return ownsScope(owner) && owner.draftGeneration === draftGeneration
  }

  async function reloadProxyConfiguration(button: HTMLButtonElement): Promise<void> {
    if (busy() || !directory() || projectPicker.choosing() || appStore.config != null || !appStore.connected) return
    const owner = captureOwner()
    const hadFocus = document.activeElement === button
    setProxyReload(owner)
    try {
      await loadConfigInfo(undefined, { ...currentProjectConfigRequestOptions(), authority: owner.authority })
    } catch (error) {
      if (ownsScope(owner)) {
        reportError({
          id: "network-proxy-reload",
          title: t("network.proxy.configuration_failed"),
          message: formatErrorSummary(error),
          details: formatErrorDetails(error),
        })
      }
    } finally {
      if (ownsScope(owner) && proxyReload() === owner) setProxyReload(undefined)
    }
    if (!ownsScope(owner) || !proxyFormReady() || !hadFocus) return
    if (document.activeElement === button || document.activeElement === document.body) {
      if (projectScopeTrigger?.isConnected) projectScopeTrigger.focus({ preventScroll: true })
    }
  }

  function recordProxyCommit(owner: NetworkOperationOwner, committed: Exclude<ProxyCommit, "newer-draft">): void {
    // A write can commit after this panel has unmounted or a new draft has been authored.
    if (owner.cachedDraft) proxyDrafts.clear(owner.cachedDraft)
    if (!ownsScope(owner)) return
    const ownsDraft = ownsCurrentDraft(owner)
    const result = ownsDraft ? committed : "newer-draft"
    if (ownsDraft) adoptedDraftGeneration = draftGeneration
    if (feedbackTimer) clearTimeout(feedbackTimer)
    feedbackTimer = undefined
    setCommit(result)
    if (result === "inherited" || result === "newer-draft") return
    feedbackTimer = setTimeout(() => {
      if (ownsScope(owner)) setCommit(undefined)
      feedbackTimer = undefined
    }, 1800)
  }

  onCleanup(() => {
    operationGeneration += 1
    testController?.abort()
    testController = undefined
    if (feedbackTimer) clearTimeout(feedbackTimer)
    feedbackTimer = undefined
  })

  function settleWriteError(
    owner: NetworkOperationOwner,
    error: unknown,
    failedKey: string,
    removing: boolean,
    trigger?: HTMLButtonElement,
    hadFocus = false,
  ) {
    const evidence = projectConfigWriteEvidence(error)
    if (evidence.kind !== "committed") {
      if (ownsScope(owner)) setError({ key: failedKey, details: formatErrorDetails(error) })
      return
    }
    const proxy = (evidence.config.network as { proxy?: unknown } | undefined)?.proxy
    recordProxyCommit(owner, removing ? proxy ? "inherited" : "deleted" : "saved")
    restoreFocusAfterProxyCommit(owner, trigger, hadFocus)
    if (!ownsScope(owner)) return
    setError({ warning: true, details: formatErrorDetails(error), key: ownsCurrentDraft(owner)
      ? "channel.config_saved_with_issues" : "settings.earlier_saved_warning" })
  }

  function clearFeedback() {
    if (feedbackTimer) clearTimeout(feedbackTimer)
    feedbackTimer = undefined
    setError(null)
    setCommit(undefined)
    setTestResult(null)
  }

  function editDraft() {
    if (!proxyDirty()) return revertProxyDraft()
    draftGeneration += 1
    proxyDrafts.write({
      llmProvider: llmProvider(), webResearch: webResearch(), url: url(), username: username(), password: password(),
    })
    clearFeedback()
  }

  function revertProxyDraft() {
    batch(() => {
      adoptedDraftGeneration = ++draftGeneration
      proxyDrafts.clear()
      const saved = configuredProxy()
      setLlmProvider(saved.llmProvider)
      setWebResearch(saved.webResearch)
      setUrl(saved.url)
      setUsername(saved.username)
      setPassword(REDACTED)
      clearFeedback()
    })
  }

  function handleProxyKeyDown(event: KeyboardEvent) {
    if (isFormSubmitShortcut(event, false)) {
      event.preventDefault()
      void saveProxy()
      return
    }
    if (busy() || proxyDirty() || Boolean(error()) || Boolean(testResult())) {
      handleInlineFormEscape(event, revertProxyDraft, busy())
    }
  }

  function readProxyInput(): ProxyInput {
    const proxyUrl = url().trim()
    const proxyUsername = username()
    const proxyPassword = password() === REDACTED ? undefined : password()
    return { proxyUrl, proxyUsername, proxyPassword }
  }

  function validateProxyInput(input: ProxyInput, requireUrl: boolean): boolean {
    const issue = validateNetworkProxyInput(
      {
        url: input.proxyUrl,
        username: input.proxyUsername,
        password: input.proxyPassword ?? configuredProxy().password,
        llmProvider: llmProvider(),
        webResearch: webResearch(),
      },
      { requireUrl },
    )
    if (issue) {
      setError(issue)
      const target = issue.field === "url" ? urlInput : usernameInput
      if (target?.isConnected) {
        target.focus()
        requestAnimationFrame(() => {
          if (!target.isConnected) return
          const field = target.closest<HTMLElement>(".oc-text-field, .config-field, .network-proxy-field") ?? target
          field.scrollIntoView({ block: "nearest", inline: "nearest" })
        })
      }
      return false
    }
    return true
  }

  function proxyDraft(input: ProxyInput): NetworkProxyDraft {
    return {
      url: input.proxyUrl,
      llmProvider: llmProvider(),
      webResearch: webResearch(),
      ...(input.proxyUsername ? { username: input.proxyUsername } : {}),
      ...(input.proxyPassword ? { password: input.proxyPassword } : {}),
    }
  }

  const proxyTestFeedback = () => {
    const result = testResult()
    return result ? formatNetworkProxyTestFeedback(result) : undefined
  }

  function restoreFocusAfterProxyCommit(owner: NetworkOperationOwner, trigger: HTMLButtonElement | undefined, hadFocus: boolean): void {
    if (!hadFocus) return
    queueMicrotask(() => {
      if (!ownsScope(owner)) return
      const active = document.activeElement
      if (active && active !== document.body && active !== trigger && active.isConnected) return
      const target =
        urlInput?.isConnected && !urlInput.disabled
          ? urlInput
          : projectScopeTrigger?.isConnected
            ? projectScopeTrigger
            : undefined
      target?.focus({ preventScroll: true })
    })
  }

  async function saveProxy(trigger?: HTMLButtonElement) {
    if (busy() || !proxyFormReady() || !proxyDirty()) return
    clearFeedback()
    const input = readProxyInput()
    if (!validateProxyInput(input, false)) return
    const owner = captureOwner()
    const hadFocus = Boolean(trigger && document.activeElement === trigger)

    setWrite("save")
    try {
      const nextProxy = input.proxyUrl
        ? {
            ...proxyDraft(input),
            username: input.proxyUsername || null,
            ...(input.proxyPassword === "" ? { password: null } : {}),
          }
        : null
      const savedConfig = await patchConfig({ network: { proxy: nextProxy } }, { ...currentProjectConfigRequestOptions(), authority: owner.authority })
      if (!savedConfig) {
        if (ownsScope(owner)) setError({ key: "network.proxy.save_failed" })
        return
      }
      recordProxyCommit(owner, nextProxy === null && savedConfig.network?.proxy ? "inherited" : "saved")
      restoreFocusAfterProxyCommit(owner, trigger, hadFocus)
    } catch (err) {
      settleWriteError(owner, err, "network.proxy.save_failed", !input.proxyUrl, trigger, hadFocus)
    } finally {
      if (ownsScope(owner)) setWrite(undefined)
    }
  }

  async function deleteProxy(trigger?: HTMLButtonElement) {
    if (busy() || !proxyFormReady() || !proxyConfigured()) return
    clearFeedback()
    const owner = captureOwner()
    const hadFocus = Boolean(trigger && document.activeElement === trigger)

    setWrite("delete")
    try {
      const savedConfig = await patchConfig({ network: { proxy: null } }, { ...currentProjectConfigRequestOptions(), authority: owner.authority })
      if (!savedConfig) {
        if (ownsScope(owner)) setError({ key: "network.proxy.delete_failed" })
        return
      }
      recordProxyCommit(owner, savedConfig.network?.proxy ? "inherited" : "deleted")
      restoreFocusAfterProxyCommit(owner, trigger, hadFocus)
    } catch (err) {
      settleWriteError(owner, err, "network.proxy.delete_failed", true, trigger, hadFocus)
    } finally {
      if (ownsScope(owner)) setWrite(undefined)
    }
  }

  async function testProxy() {
    if (busy() || !proxyFormReady()) return
    clearFeedback()
    const input = readProxyInput()
    if (!validateProxyInput(input, true)) return
    const owner = captureOwner()
    testController?.abort()
    const controller = new AbortController()
    testController = controller

    setTesting(true)
    try {
      const result = await testNetworkProxy(proxyDraft(input), owner.authority, controller.signal)
      if (!controller.signal.aborted && ownsCurrentDraft(owner)) setTestResult(result)
    } catch (err) {
      if (
        controller.signal.aborted ||
        err instanceof ApiAuthorityChangedError ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return
      }
      if (ownsCurrentDraft(owner)) {
        setError({ key: "network.proxy.test_error_generic", details: formatErrorDetails(err) })
      }
    } finally {
      if (testController === controller) testController = undefined
      if (ownsScope(owner)) setTesting(false)
    }
  }

  return {
    REDACTED, llmProvider, setLlmProvider, webResearch, setWebResearch, url, setUrl, username, setUsername,
    password, setPassword, passwordConfigured, testing, commit, error, testResult, saving, deleting, busy,
    proxyConfigured, proxyDirty, directory, projectPicker, reloadingProxy, proxyFormReady, proxyLoadIssue,
    reloadProxyConfiguration, editDraft, handleProxyKeyDown, proxyTestFeedback, saveProxy, deleteProxy,
    testProxy,
    get projectScopeTrigger() { return projectScopeTrigger },
    set projectScopeTrigger(value: typeof projectScopeTrigger) { projectScopeTrigger = value },
    get urlInput() { return urlInput },
    set urlInput(value: typeof urlInput) { urlInput = value },
    get usernameInput() { return usernameInput },
    set usernameInput(value: typeof usernameInput) { usernameInput = value },
  }
}
