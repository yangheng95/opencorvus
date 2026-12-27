import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { appStore } from "../../store/app"
import { ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, onAuthChange, type ApiAuthority } from "../../services/api"
import { boardStore, activeTaskID } from "../../store/board"
import {
  currentProjectConfigRequestOptions,
  isNetworkProxyDraftDirty,
  patchConfig,
  projectConfigWriteEvidence,
  testNetworkProxy,
  validateNetworkProxyInput,
  type NetworkProxyDraft,
  type NetworkProxyTestResult,
} from "../../services/config"
import { loadConfigInfo } from "../../services/config-load"
import { reportError } from "../../services/diagnostics"
import { t } from "../../utils/i18n"
import { formatErrorDetails, formatErrorSummary } from "../../utils/error-details"
import { isFormSubmitShortcut } from "../../utils/keyboard"
import { activeProjectDirectory } from "../../services/project-directory"
import { workLedgerProject } from "../../services/work-ledger"
import { Icon } from "../ui/Icon"
import { Button } from "../ui/Button"
import { TextField } from "../ui/TextField"
import { Switch } from "../ui/Switch"
import { Feedback } from "../ui/Feedback"
import { handleInlineFormEscape } from "./inline-form-escape"
import { SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import { ServerConnectionSettingsGroup } from "./ServerConnectionSettingsGroup"
import { createSettingsProjectFolderPicker, SettingsProjectFolderButton } from "./SettingsProjectFolderButton"
import { createProxyDraftCache, proxyDraftKey } from "./network-proxy-draft"
import { formatNetworkProxyTestFeedback } from "./network-proxy-feedback"
import { SettingsProjectScope } from "./SettingsProjectScope"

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
const proxyDrafts = createProxyDraftCache(draftKey)
onAuthChange(proxyDrafts.clear)

export default function NetworkPanel() {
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
    draftGeneration += 1
    if (proxyDirty()) {
      proxyDrafts.write({
        llmProvider: llmProvider(), webResearch: webResearch(), url: url(), username: username(), password: password(),
      })
    } else proxyDrafts.clear()
    clearFeedback()
  }

  function revertProxyDraft() {
    adoptedDraftGeneration = ++draftGeneration
    proxyDrafts.clear()
    const saved = configuredProxy()
    setLlmProvider(saved.llmProvider)
    setWebResearch(saved.webResearch)
    setUrl(saved.url)
    setUsername(saved.username)
    setPassword(REDACTED)
    clearFeedback()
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
      if (target?.isConnected) target.focus()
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
        setTestResult({
          ok: false,
          status: "error",
          targetUrl: "",
          durationMs: 0,
          message: formatErrorSummary(err),
        })
      }
    } finally {
      if (testController === controller) testController = undefined
      if (ownsScope(owner)) setTesting(false)
    }
  }

  return (
    <SettingsPanel class="general-panel network-panel">
      <ServerConnectionSettingsGroup />
      <SettingsGroup
        title={t("network.proxy.title")}
        description={directory() ? (
          <Show when={directory()} keyed>
            {(currentDirectory) => (
              <SettingsProjectScope
                directory={currentDirectory}
                customName={workLedgerProject(currentDirectory)?.title}
                labelKey="network.proxy.project_scope"
                triggerRef={(element) => (projectScopeTrigger = element)}
              />
            )}
          </Show>
        ) : undefined}
      >
        <Show
          when={proxyFormReady()}
          fallback={
            <Show when={directory()} fallback={
              <SettingsRow
                desc={t("network.proxy.project_required")}
                align="center"
                actions={<SettingsProjectFolderButton picker={projectPicker} />}
              />
            }>
              <Show
                when={!projectPicker.choosing() && (proxyLoadIssue() || !appStore.connected || reloadingProxy())}
                fallback={<Feedback tone="info">{t("network.proxy.configuration_loading")}</Feedback>}
              >
                <Feedback
                  tone="error"
                  details={formatErrorDetails(proxyLoadIssue()?.cause)}
                  actions={
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      tone="neutral"
                      aria-disabled={reloadingProxy() || !appStore.connected || undefined}
                      aria-busy={reloadingProxy() || undefined}
                      onClick={(event) => void reloadProxyConfiguration(event.currentTarget)}
                    >
                      {reloadingProxy() ? t("common.retrying") : t("common.retry")}
                    </Button>
                  }
                >
                  {t("network.proxy.configuration_failed")}
                </Feedback>
              </Show>
            </Show>
          }
        >
          <SettingsRow
            title={<label for="network-proxy-llm-provider">{t("network.proxy.llm_provider_label")}</label>}
            desc={t("network.proxy.llm_provider_hint")}
            align="center"
            interactive
            actions={
              <Switch
                inputID="network-proxy-llm-provider"
                checked={llmProvider()}
                disabled={busy()}
                onChange={(checked) => {
                  setLlmProvider(checked)
                  editDraft()
                }}
              />
            }
          />

          <SettingsRow
            title={<label for="network-proxy-web-research">{t("network.proxy.web_research_label")}</label>}
            desc={t("network.proxy.web_research_hint")}
            align="center"
            interactive
            actions={
              <Switch
                inputID="network-proxy-web-research"
                checked={webResearch()}
                disabled={busy()}
                onChange={(checked) => {
                  setWebResearch(checked)
                  editDraft()
                }}
              />
            }
          />

          <SettingsRow>
            <TextField.Root as="label" invalid={error()?.field === "url"}>
              <TextField.Label>{t("network.proxy.url_label")}</TextField.Label>
              <TextField.Input
                ref={(el) => {
                  urlInput = el
                }}
                type="url"
                data-ui="network-proxy-url"
                spellcheck={false}
                autocomplete="off"
                autocapitalize="off"
                readOnly={busy()}
                value={url()}
                placeholder="http://127.0.0.1:7890"
                onInput={(e) => {
                  setUrl(e.currentTarget.value)
                  editDraft()
                }}
                onKeyDown={handleProxyKeyDown}
              />
              <Show when={error()?.field === "url"}>
                <TextField.ErrorMessage role="alert">{t(error()!.key)}</TextField.ErrorMessage>
              </Show>
            </TextField.Root>
          </SettingsRow>

          <SettingsRow>
            <TextField.Root as="label" invalid={error()?.field === "username"}>
              <TextField.Label>{t("network.proxy.username_label")}</TextField.Label>
              <TextField.Input
                ref={(el) => {
                  usernameInput = el
                }}
                type="text"
                data-ui="network-proxy-username"
                spellcheck={false}
                autocapitalize="off"
                readOnly={busy()}
                value={username()}
                autocomplete="username"
                onInput={(e) => {
                  setUsername(e.currentTarget.value)
                  editDraft()
                }}
                onKeyDown={handleProxyKeyDown}
              />
              <Show when={error()?.field === "username"}>
                <TextField.ErrorMessage role="alert">{t(error()!.key)}</TextField.ErrorMessage>
              </Show>
            </TextField.Root>
          </SettingsRow>

          <SettingsRow
            actions={
              <Show when={passwordConfigured()}>
                <Button type="button" variant="outline" size="sm" tone="neutral" disabled={busy()}
                  aria-label={t("common.clear") + " " + t("network.proxy.password_label")}
                  onClick={() => {
                    setPassword("")
                    editDraft()
                  }}>
                  {t("common.clear")}
                </Button>
              </Show>
            }
          >
            <TextField.Root as="label">
              <TextField.Label>{t("network.proxy.password_label")}</TextField.Label>
              <TextField.Input
                type="password"
                data-ui="network-proxy-password"
                spellcheck={false}
                readOnly={busy()}
                value={password() === REDACTED ? "" : password()}
                placeholder={passwordConfigured() ? t("channel.status.configured") : undefined}
                autocomplete="new-password"
                onInput={(e) => {
                  setPassword(e.currentTarget.value)
                  editDraft()
                }}
                onKeyDown={handleProxyKeyDown}
              />
            </TextField.Root>
          </SettingsRow>

          {error() && !error()?.field ? (
            <Feedback tone={error()?.warning ? "warning" : "error"} details={error()?.details}>
              {t(error()!.key)}
            </Feedback>
          ) : null}

          <Show when={commit() === "deleted" || commit() === "inherited" || commit() === "newer-draft"}>
            <Feedback tone={commit() === "deleted" ? "success" : "info"}>
              {t(commit() === "deleted"
                ? "network.proxy.deleted"
                : commit() === "inherited"
                  ? "network.proxy.inherited_after_clear"
                  : "network.proxy.newer_draft_unsaved")}
            </Feedback>
          </Show>

          {proxyTestFeedback() ? (
            <Feedback tone={testResult()!.ok ? "success" : "error"} details={proxyTestFeedback()!.details}>
              {proxyTestFeedback()!.message}
            </Feedback>
          ) : null}

          <SettingsRow
            align="center"
            actions={
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="neutral"
                  data-ui="network-proxy-test"
                  onClick={() => void testProxy()}
                  disabled={!url().trim()}
                  aria-disabled={busy() || undefined}
                  aria-busy={testing() || undefined}
                  title={t("network.proxy.test_button_title")}
                >
                  {testing() ? t("network.proxy.test_testing") : t("network.proxy.test_button")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  tone="danger"
                  onClick={(event) => void deleteProxy(event.currentTarget)}
                  disabled={!proxyConfigured()}
                  aria-disabled={busy() || undefined}
                  aria-busy={deleting() || undefined}
                  title={t("network.proxy.delete_button_title")}
                  aria-label={t("network.proxy.delete_button_title")}
                  data-ui="network-proxy-delete"
                >
                  <Icon name="delete" decorative />
                  {deleting() ? t("network.proxy.deleting") : t("common.delete")}
                </Button>
                <Button
                  type="button"
                  variant="solid"
                  size="md"
                  tone="accent"
                  data-ui="network-proxy-save"
                  onClick={(event) => void saveProxy(event.currentTarget)}
                  disabled={!proxyDirty()}
                  aria-disabled={busy() || undefined}
                  aria-busy={saving() || undefined}
                >
                  {saving() ? t("common.saving") : commit() === "saved" ? t("common.saved") : t("common.save")}
                </Button>
              </>
            }
          />
        </Show>
      </SettingsGroup>
    </SettingsPanel>
  )
}
