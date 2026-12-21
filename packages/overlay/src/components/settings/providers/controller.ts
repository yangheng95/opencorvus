import { directoryScopedPath } from "../../../services/task-path"
import type { ProviderRemovalReceipt } from "@opencorvus-ai/sdk"
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { t } from "../../../utils/i18n"
import { appStore, dismissProviderAuth, type ProviderLoadIssue } from "../../../store/app"
import { committedConfigFromError, updateConfig, updateGlobalConfig } from "../../../services/config"
import { apiJson, ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { boardStore } from "../../../store/board"
import { loadProviderInfo } from "../../../services/config-load"
import { requestProviderCatalogRefresh, requestProviderModelsRefresh } from "../../../services/provider-refresh"
import {
  createProviderEdits,
  settleProviderSaveFollowups,
  type ProviderSaveFollowup,
  type ProviderSaveIssue,
} from "../../../services/provider-save"
import { onProviderMutation, providerMutationScope, publishProviderMutation } from "../../../services/provider-mutation"
import {
  applyProviderForm,
  DEFAULT_CUSTOM_PROVIDER_PROTOCOL,
  ProviderFormApiError,
  providerFormID,
  providerFormValues,
  validateProviderFormApi,
  type ProviderFormValues,
} from "../../../services/provider-form"
import { matchesSearchTerms } from "../../../services/text-search"
import { activeDirectory } from "../../../services/workspace"
import {
  authenticateSelectedProvider,
  disconnectProviderAuth,
  providerAuthMethods,
  providerApiKeyConfigured,
  testProviderConnection,
  type AuthDialogCallbacks,
} from "../../../services/llm"
import { nativeConfirm, nativeOpen, nativePrompt, nativeSelect } from "../../../utils/native"
import { nativeMessage } from "../../../services/app-dialog"
import { getHostTransport } from "../../../services/host-transport-runtime"
import { formatErrorDetails } from "../../../utils/error-details"
import {
  currentDiscoveryReport,
  scanLocalProviders,
  type ProviderDiscoveryItem,
} from "../../../services/provider-discovery"
import {
  type ProviderFeedback,
  feedback,
  describeProviderIssue,
  type AuthMutationResult,
  type ProviderTestObservation,
  type ProvidersController,
  providerConfigs,
  configProviders,
  catalogProviders,
  customProviderEntries,
  catalogProviderEntries,
} from "./model"

export function createProvidersController(): ProvidersController {
  const refs: ProvidersController["refs"] = {}
  const [saving, setSaving] = createSignal(false)
  const [editing, setEditing] = createSignal<string | null>(null)
  const [showAdd, setShowAdd] = createSignal(false)
  // Per-provider connectivity-test state. testing/results are keyed by
  // provider id so the operator can run several tests in parallel and
  // see each result tagged to its row. Accepted provider mutations retire
  // the affected observation; scope changes retire the whole panel.
  const [testing, setTesting] = createSignal<Set<string>>(new Set())
  const [testResults, setTestResults] = createSignal<Map<string, ProviderTestObservation>>(new Map())
  const [authing, setAuthing] = createSignal<Set<string>>(new Set())
  const [disconnecting, setDisconnecting] = createSignal<Set<string>>(new Set())
  const [savingKey, setSavingKey] = createSignal<Set<string>>(new Set())
  const [deletingProviders, setDeletingProviders] = createSignal<Set<string>>(new Set())
  const providerEdits = createProviderEdits()
  const [apiKeyInputs, setApiKeyInputs] = createSignal<Map<string, string>>(new Map())
  // Surface every save / delete / form-validation failure into the UI.
  // Before this signal existed, handleSave/handleDelete only `console.error`d
  // (Tauri WebView users have no devtools), and a silent `return` on missing
  // id / api in handleSave produced a button that did nothing. Anything
  // user-visible writes here; clearForm / startAdd / startEdit / cancel
  // resets it so a new attempt starts clean.
  const [formError, setFormError] = createSignal<ProviderFeedback[] | null>(null)
  // The provider declaration and configured live-model identities have
  // independent writers. Keep their UI ownership independent as well so a
  // failure in one refresh never masks or suppresses the other.
  const [refreshingProviders, setRefreshingProviders] = createSignal(false)
  const [refreshingModels, setRefreshingModels] = createSignal(false)
  const [lastProvidersRefreshedAt, setLastProvidersRefreshedAt] = createSignal<number | null>(null)
  const [lastModelsRefreshedAt, setLastModelsRefreshedAt] = createSignal<number | null>(null)
  const [providerRefreshError, setProviderRefreshError] = createSignal<ProviderFeedback[] | null>(null)
  const [modelRefreshError, setModelRefreshError] = createSignal<ProviderFeedback[] | null>(null)
  const [providerSearch, setProviderSearch] = createSignal("")
  const [expandedCatalogProviderID, setExpandedCatalogProviderID] = createSignal("")
  const [discoveringModels, setDiscoveringModels] = createSignal(false)
  const [discoveredModelCount, setDiscoveredModelCount] = createSignal<number | null>(null)
  const [loadingProviderInfo, setLoadingProviderInfo] = createSignal(false)
  const [providerInfoRetry, setProviderInfoRetry] = createSignal<{ trigger: HTMLButtonElement }>()
  const providerInfoBusy = () => loadingProviderInfo() || Boolean(providerInfoRetry())
  const providerInfoIssues = createMemo<ProviderLoadIssue[]>(() => {
    const issues = appStore.providerLoadIssues
    if (activeDirectory().trim()) return issues
    const configIssue = appStore.configLoadIssues.find((issue) => issue.resource === "config")
    return configIssue ? [...issues, { resource: "config", message: configIssue.message }] : issues
  })
  const providerInfoFeedbackVisible = () => providerInfoIssues().length > 0 || Boolean(providerInfoRetry())
  const providerScope = createMemo(() => [activeDirectory().trim(), captureApiAuthority().revision, boardStore.selectEpoch] as const)

  function providerLoadOptions(directory = activeDirectory().trim(), authority = captureApiAuthority()) {
    const selectionEpoch = boardStore.selectEpoch
    const scopeGeneration = providerTestScopeGeneration
    return {
      authority,
      directory,
      isCurrentDirectory: (candidate: string) =>
        isApiAuthorityCurrent(authority) &&
        boardStore.selectEpoch === selectionEpoch &&
        scopeGeneration === providerTestScopeGeneration &&
        activeDirectory().trim() === candidate,
    }
  }

  async function updateActiveProviderConfig(
    providerID: string,
    directory: string,
    mutator: (config: Record<string, any>) => void,
    options: ReturnType<typeof providerLoadOptions>,
  ): Promise<any> {
    const observeCommit = () => {
      publishProviderMutation({
        authority: options.authority,
        scope: providerMutationScope(directory),
        providerIDs: [providerID],
      })
    }
    try {
      const result = directory.trim()
        ? await updateConfig(mutator, options)
        : await updateGlobalConfig(mutator, options.authority)
      observeCommit()
      return result
    } catch (error) {
      if (committedConfigFromError(error)) observeCommit()
      throw error
    }
  }

  let providerRefreshSequence = 0
  let modelRefreshSequence = 0
  let providerTestScopeGeneration = 0
  let providerInfoLoadSequence = 0
  const providerTestGenerations = new Map<string, number>()

  function retireProviderTest(providerID: string) {
    providerTestGenerations.set(providerID, (providerTestGenerations.get(providerID) ?? 0) + 1)
    setTesting((previous) => {
      const next = new Set(previous)
      next.delete(providerID)
      return next
    })
    setTestResults((previous) => {
      const next = new Map(previous)
      next.delete(providerID)
      return next
    })
  }

  function retireAllProviderTests() {
    for (const providerID of providerTestGenerations.keys()) retireProviderTest(providerID)
  }

  onCleanup(
    onProviderMutation((mutation) => {
      if (!isApiAuthorityCurrent(mutation.authority)) return
      if (mutation.scope.kind === "project" && mutation.scope.directory !== activeDirectory().trim()) return
      if (mutation.providerIDs === "all") retireAllProviderTests()
      else for (const providerID of mutation.providerIDs) retireProviderTest(providerID)
    }),
  )

  async function handleRefreshCatalog(): Promise<void> {
    if (refreshingProviders()) return
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const sequence = ++providerRefreshSequence
    const ownsRefresh = () => sequence === providerRefreshSequence && options.isCurrentDirectory(directory)
    setProviderRefreshError(null)
    setRefreshingProviders(true)
    try {
      const result = await requestProviderCatalogRefresh(directory, options.authority).catch((error) => {
        if (ownsRefresh()) setProviderRefreshError(feedback("provider.catalog_refresh.failed", formatErrorDetails(error)))
        return undefined
      })
      if (result?.ok)
        publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: "all" })
      if (!ownsRefresh()) return
      if (result && !result.ok) {
        setProviderRefreshError(feedback("provider.catalog_refresh.failed", result.error))
      } else if (result?.issues?.length) {
        setProviderRefreshError(
          feedback(
            "provider.catalog_refresh.completed_with_issues",
            result.issues.map(describeProviderIssue).join("\n"),
          ),
        )
      }
      await reloadProviderInfo(options)
      if (ownsRefresh() && result?.ok && result.fetchedAt !== undefined) {
        setLastProvidersRefreshedAt(result.fetchedAt)
      }
    } finally {
      if (ownsRefresh()) setRefreshingProviders(false)
    }
  }

  async function refreshProviderModels(
    directory: string,
    options: ReturnType<typeof providerLoadOptions>,
  ): Promise<void> {
    const sequence = ++modelRefreshSequence
    setModelRefreshError(null)
    setRefreshingModels(true)
    try {
      const result = await requestProviderModelsRefresh(directory, options.authority)
      if (result.ok && result.providers)
        publishProviderMutation({
          authority: options.authority,
          scope: { kind: "global" },
          providerIDs: result.providers.map((provider) => provider.providerID),
        })
      if (sequence !== modelRefreshSequence || !options.isCurrentDirectory(directory)) return
      if (!result.ok) {
        setModelRefreshError(feedback("provider.model_refresh.failed", result.error))
        return
      }
      setLastModelsRefreshedAt(result.fetchedAt ?? Date.now())
      if (result.issues?.length) {
        setModelRefreshError(
          feedback("provider.model_refresh.completed_with_issues", result.issues.map(describeProviderIssue).join("\n")),
        )
      }
    } catch (e) {
      if (sequence === modelRefreshSequence && options.isCurrentDirectory(directory)) {
        setModelRefreshError(feedback("provider.model_refresh.failed", formatErrorDetails(e)))
      }
    } finally {
      if (sequence === modelRefreshSequence && options.isCurrentDirectory(directory)) setRefreshingModels(false)
    }
  }

  function beginProviderInfoRead(options: ReturnType<typeof providerLoadOptions>) {
    const sequence = ++providerInfoLoadSequence
    const owns = () => sequence === providerInfoLoadSequence && options.isCurrentDirectory(options.directory)
    setLoadingProviderInfo(true)
    const settled = loadProviderInfo(undefined, options).finally(() => {
      if (owns()) setLoadingProviderInfo(false)
    })
    return { owns, settled }
  }

  async function reloadProviderInfo(options: ReturnType<typeof providerLoadOptions>): Promise<void> {
    const reading = beginProviderInfoRead(options)
    try {
      await reading.settled
    } catch (error) {
      if (reading.owns())
        setFormError(feedback("provider.form.error.reload_failed", formatErrorDetails(error)))
    }
  }

  async function retryProviderInfo(trigger: HTMLButtonElement): Promise<void> {
    if (providerInfoBusy()) return
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const retry = { trigger }
    setProviderInfoRetry(retry)
    try {
      await reloadProviderInfo(options)
      if (providerInfoRetry() === retry && options.isCurrentDirectory(directory)
        && providerInfoIssues().length === 0 && document.activeElement === retry.trigger) {
        refs.providerSearchInput?.focus({ preventScroll: true })
      }
    } finally {
      if (providerInfoRetry() === retry) setProviderInfoRetry(undefined)
    }
  }

  createEffect(
    on(
      providerScope,
      ([directory]) => {
        providerTestScopeGeneration += 1
        providerRefreshSequence += 1
        modelRefreshSequence += 1
        providerTestGenerations.clear()
        setRefreshingProviders(false)
        setRefreshingModels(false)
        setAuthing(new Set<string>())
        setDisconnecting(new Set<string>())
        setSavingKey(new Set<string>())
        setDeletingProviders(new Set<string>())
        setFormError(null)
        providerEdits.clear()
        setApiKeyInputs(new Map<string, string>())
        setTesting(new Set<string>())
        setTestResults(new Map<string, ProviderTestObservation>())
        setLastProvidersRefreshedAt(null)
        setLastModelsRefreshedAt(null)
        setProviderRefreshError(null)
        setModelRefreshError(null)
        setProviderInfoRetry(undefined)
        void reloadProviderInfo(providerLoadOptions(directory))
        if (!currentDiscoveryReport()) {
          void scanLocalProviders({ directory })
        }
      },
    ),
  )

  async function handleRefreshModels(): Promise<void> {
    if (refreshingModels()) return
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    await refreshProviderModels(directory, options)
    if (options.isCurrentDirectory(directory)) await reloadProviderInfo(options)
  }

  async function handleTest(providerId: string) {
    const directory = activeDirectory().trim()
    const scopeGeneration = providerTestScopeGeneration
    const options = providerLoadOptions(directory)
    retireProviderTest(providerId)
    const generation = providerTestGenerations.get(providerId)
    const ownsResult = () =>
      scopeGeneration === providerTestScopeGeneration &&
      generation === providerTestGenerations.get(providerId) &&
      options.isCurrentDirectory(directory)
    setTesting((prev) => new Set(prev).add(providerId))
    try {
      const result = await testProviderConnection(providerId, undefined, options)
      if (!ownsResult()) return
      setTestResults((prev) => {
        const next = new Map(prev)
        next.set(providerId, { kind: "result", result })
        return next
      })
    } catch (err) {
      if (!ownsResult()) return
      setTestResults((prev) => {
        const next = new Map(prev)
        next.set(providerId, { kind: "error", error: err })
        return next
      })
    } finally {
      if (!ownsResult()) return
      setTesting((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
    }
  }

  const authCallbacks = (owns: () => boolean): AuthDialogCallbacks => ({
    nativePrompt: (message, opts) => nativePrompt(message, opts),
    nativeSelect: (message, opts) =>
      nativeSelect(message, {
        ...opts,
        options: opts.options.map((item) => ({
          value: item.value,
          label: item.hint ? `${item.label} - ${item.hint}` : item.label,
        })),
      }),
    nativeConfirm: (message, opts) => nativeConfirm(message, opts),
    nativeOpen,
    externalUrlNeedsUserGesture: getHostTransport().capabilities.ui.externalUrlNeedsUserGesture,
    showLlmNotice: (message, tone = "info", _duration, link) => {
      if (!owns()) return
      void nativeMessage(message, { title: t("llm.title"), kind: tone, link }).catch((error) => {
        if (owns()) setFormError(feedback("provider.auth.failed", formatErrorDetails(error)))
      })
    },
    onAuthCancelled: (providerID) => {
      if (owns()) dismissProviderAuth(providerID)
    },
  })

  async function refreshProviderDetails(options: ReturnType<typeof providerLoadOptions>): Promise<void> {
    if (options.isCurrentDirectory(options.directory)) await beginProviderInfoRead(options).settled
  }

  async function handleAuth(providerId: string) {
    if (!providerAuthMethods(providerId).length || providerMutationBusy(providerId)) return
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setAuthing((prev) => new Set(prev).add(providerId))
    try {
      const ok = await authenticateSelectedProvider(providerId, authCallbacks(owns), options)
      if (ok) publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: "all" })
      if (ok && owns()) {
        try {
          await refreshProviderDetails(options)
          if (!owns()) return
          await nativeMessage(t("llm.status.connected"), {
            title: t("llm.title"),
            kind: "success",
          })
        } catch (error) {
          if (owns()) setFormError(feedback("provider.auth.completed_with_issues", formatErrorDetails(error)))
        }
      }
    } catch (e) {
      if (!owns()) return
      const body = e instanceof ApiError ? e.body : undefined
      setFormError(
        body && typeof body === "object" && "name" in body && body.name === "ProviderAuthOAuthExchangeActiveError"
          ? feedback("provider.auth.in_progress", formatErrorDetails(e))
          : feedback("provider.auth.failed", formatErrorDetails(e)),
      )
    } finally {
      if (!owns()) return
      setAuthing((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
    }
  }

  function providerMutationBusy(id: string) {
    return authing().has(id) || savingKey().has(id) || disconnecting().has(id) || deletingProviders().has(id) ||
      (saving() && formProviderId() === id)
  }

  async function handleDisconnect(providerId: string) {
    if (providerMutationBusy(providerId)) return
    const submittedEdit = providerEdits.capture(providerId)
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setDisconnecting((prev) => new Set(prev).add(providerId))
    try {
      await disconnectProviderAuth(providerId, options)
      publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: [providerId] })
      if (!owns()) return
      if (submittedEdit()) clearApiKeyInput(providerId)
      try {
        await refreshProviderDetails(options)
        if (!owns()) return
        await nativeMessage(t("llm.auth_disconnected"), {
          title: t("llm.title"),
          kind: "success",
        })
      } catch (error) {
        if (owns()) setFormError(feedback("provider.form.error.reload_failed", formatErrorDetails(error)))
      }
    } catch (e) {
      if (!owns()) return
      setFormError(feedback("llm.auth_disconnect_failed", formatErrorDetails(e)))
    } finally {
      if (!owns()) return
      setDisconnecting((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
    }
  }

  // Form state for add/edit
  const [formId, setFormId] = createSignal("")
  const [formName, setFormName] = createSignal("")
  const [formApi, setFormApi] = createSignal("")
  const [formNpm, setFormNpm] = createSignal<string>(DEFAULT_CUSTOM_PROVIDER_PROTOCOL)
  const [formEnvKey, setFormEnvKey] = createSignal("")
  const [formApiKey, setFormApiKey] = createSignal("")
  const [formModels, setFormModels] = createSignal("")
  const [formDirectory, setFormDirectory] = createSignal<string | null>(null)
  const [formInitialValues, setFormInitialValues] = createSignal<ProviderFormValues | null>(null)
  const formApiValidation = createMemo(() => validateProviderFormApi(formApi(), formInitialValues()?.api))
  const apiInvalid = () => Boolean(formApi().trim()) && !formApiValidation().ok
  let providerFormTrigger: HTMLButtonElement | undefined
  let formOccurrence = 0
  let discoveryRevision = 0
  let discoveryRequest: AbortController | undefined

  function invalidateDiscovery() {
    discoveryRequest?.abort()
    discoveryRevision += 1
    setDiscoveringModels(false)
    setDiscoveredModelCount(null)
  }

  function currentFormValues(): ProviderFormValues {
    return { name: formName(), api: formApi(), npm: formNpm(), env: formEnvKey(), models: formModels() }
  }

  onCleanup(() => {
    formOccurrence += 1
    discoveryRequest?.abort()
    discoveryRevision += 1
    providerTestScopeGeneration += 1
    providerRefreshSequence += 1
    modelRefreshSequence += 1
  })
  createEffect(
    on(
      providerScope,
      () => closeProviderForm(),
      { defer: true },
    ),
  )

  function providerMatchesSearch(parts: Array<unknown>): boolean {
    return matchesSearchTerms(providerSearch(), parts)
  }

  function resetForm() {
    formOccurrence += 1
    providerFormTrigger = undefined
    invalidateDiscovery()
    setSaving(false)
    setFormId("")
    setFormName("")
    setFormApi("")
    setFormNpm(DEFAULT_CUSTOM_PROVIDER_PROTOCOL)
    setFormEnvKey("")
    setFormApiKey("")
    setFormModels("")
    setFormDirectory(null)
    setFormInitialValues(null)
    setFormError(null)
    setDiscoveredModelCount(null)
  }

  function openProviderForm(trigger: HTMLButtonElement) {
    const occurrence = formOccurrence
    const scope = providerScope()
    const priorFocus = document.activeElement
    providerFormTrigger = trigger
    setShowAdd(true)
    queueMicrotask(() => {
      if (formOccurrence !== occurrence || providerScope() !== scope || !refs.providerFormApiInput?.isConnected) return
      if (document.activeElement === priorFocus || document.activeElement === document.body) {
        refs.providerFormApiInput.focus()
      }
    })
  }

  function startAdd(trigger: HTMLButtonElement) {
    if (saving()) return
    resetForm()
    setFormDirectory(activeDirectory().trim())
    setEditing(null)
    openProviderForm(trigger)
  }

  function startEdit(id: string, trigger: HTMLButtonElement) {
    if (saving()) return
    const p = configProviders()[id]
    if (!p) return
    resetForm()
    const values = providerFormValues(p)
    setFormDirectory(activeDirectory().trim())
    setFormInitialValues(values)
    setFormId(id)
    setFormName(values.name)
    setFormApi(values.api)
    setFormNpm(values.npm ?? "")
    setFormEnvKey(values.env)
    setFormModels(values.models)
    setEditing(id)
    openProviderForm(trigger)
  }

  function formProviderId(): string {
    return providerFormID({ existing: editing(), id: formId(), name: formName(), api: formApi() })
  }

  async function handleDiscoverModels() {
    if (saving()) return
    if (discoveringModels()) return
    setFormError(null)
    setDiscoveredModelCount(null)
    const directory = formDirectory()
    if (directory === null) {
      setFormError(feedback("provider.form.error.scope_missing"))
      return
    }
    const api = formApi().trim()
    const validation = validateProviderFormApi(api)
    if (validation.ok === false) {
      setFormError(
        feedback(
          validation.code === "PROVIDER_API_REQUIRED"
            ? "provider.form.error.api_required"
            : "provider.form.api_invalid",
        ),
      )
      return
    }
    const occurrence = formOccurrence
    discoveryRequest?.abort()
    const controller = discoveryRequest = new AbortController()
    const revision = ++discoveryRevision
    const options = providerLoadOptions(directory)
    const ownsResponse = () =>
      occurrence === formOccurrence && revision === discoveryRevision && options.isCurrentDirectory(directory)
    setDiscoveringModels(true)
    try {
      const path = directory
        ? directoryScopedPath("provider/discover-models", directory)
        : "global/providers/discover-models"
      const result = (await apiJson(path, {
        signal: controller.signal,
        authority: options.authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api,
          apiKey: formApiKey().trim() || undefined,
          providerID: formProviderId() || undefined,
          npm: formNpm().trim() || DEFAULT_CUSTOM_PROVIDER_PROTOCOL,
        }),
      })) as { ok: boolean; models: string[]; count: number; error?: string }
      if (!ownsResponse()) return
      if (!result.ok) {
        setFormError(feedback("provider.form.discover.failed", result.error))
        return
      }
      setFormModels(result.models.join("\n"))
      setDiscoveredModelCount(result.count)
    } catch (e) {
      if (ownsResponse()) setFormError(feedback("provider.form.discover.failed", formatErrorDetails(e)))
    } finally {
      if (discoveryRequest === controller) discoveryRequest = undefined
      if (ownsResponse()) setDiscoveringModels(false)
    }
  }

  async function handleSave() {
    if (saving()) return
    setFormError(null)
    setDiscoveredModelCount(null)
    const directory = formDirectory()
    const initial = formInitialValues()
    if (directory === null) {
      setFormError(feedback("provider.form.error.scope_missing"))
      return
    }
    const id = formProviderId()
    if (providerMutationBusy(id)) return
    if (!id) {
      setFormError(feedback("provider.form.error.id_required"))
      return
    }
    const apiValidation = formApiValidation()
    if (apiValidation.ok === false) {
      setFormError(
        feedback(
          apiValidation.code === "PROVIDER_API_REQUIRED"
            ? "provider.form.error.api_required"
            : "provider.form.api_invalid",
        ),
      )
      return
    }
    const values = currentFormValues()
    const apiKey = formApiKey().trim()
    const occurrence = formOccurrence
    const options = providerLoadOptions(directory)
    const ownsForm = () => occurrence === formOccurrence && options.isCurrentDirectory(directory)
    const hadFormFocus = refs.providerForm?.contains(document.activeElement)
    invalidateDiscovery()
    setSaving(true)
    const issues: ProviderSaveIssue[] = []
    try {
      try {
        await updateActiveProviderConfig(
          id,
          directory,
          (cfg) => {
            removeDisabledProvider(cfg, id)
            cfg.provider = cfg.provider || {}
            cfg.provider[id] = applyProviderForm({ id, current: cfg.provider[id], initial, values })
          },
          options,
        )
      } catch (error) {
        if (!committedConfigFromError(error)) throw error
        issues.push({ stage: "config.reconcile", message: formatErrorDetails(error) })
      }
      const followups: ProviderSaveFollowup[] = []
      if (apiKey) {
        let credentialCommitted = false
        followups.push(
          {
            phase: "auth.save",
            run: async () => {
              const result = (await apiJson(`auth/${id}`, {
                authority: options.authority,
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ type: "api", key: apiKey }),
              })) as AuthMutationResult
              credentialCommitted = true
              publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: [id] })
              return result.issues
            },
          },
          {
            phase: "config.credential-cleanup",
            run: async () => {
              if (credentialCommitted) {
                await updateActiveProviderConfig(id, directory, (cfg) => removeProjectApiKeyOverride(cfg, id), options)
              }
            },
          },
        )
      }
      followups.push({ phase: "provider.reload", run: () => refreshProviderDetails(options) })
      issues.push(...(await settleProviderSaveFollowups(followups, () => isApiAuthorityCurrent(options.authority))))

      if (!ownsForm()) return
      closeProviderForm(hadFormFocus || refs.providerForm?.contains(document.activeElement))
      if (issues.length > 0) {
        setFormError(feedback("provider.form.saved_with_issues", issues.map(describeProviderIssue).join("\n")))
      }
    } catch (e) {
      console.error("[providers] save failed", formatErrorDetails(e))
      if (!ownsForm()) return
      setFormError(
        e instanceof ProviderFormApiError
          ? feedback(
              e.code === "PROVIDER_API_REQUIRED" ? "provider.form.error.api_required" : "provider.form.api_invalid",
            )
          : feedback("provider.form.error.save_failed", formatErrorDetails(e)),
      )
    } finally {
      if (ownsForm()) setSaving(false)
    }
  }

  function removeProjectApiKeyOverride(cfg: Record<string, any>, providerId: string): void {
    const providers =
      cfg.provider && typeof cfg.provider === "object" && !Array.isArray(cfg.provider) ? cfg.provider : null
    if (!providers) return
    const current =
      providers[providerId] && typeof providers[providerId] === "object" && !Array.isArray(providers[providerId])
        ? { ...providers[providerId] }
        : null
    if (!current) return
    const options =
      current.options && typeof current.options === "object" && !Array.isArray(current.options)
        ? { ...current.options }
        : null
    if (options && Object.hasOwn(options, "apiKey")) delete options.apiKey
    if (options && Object.keys(options).length > 0) current.options = options
    else delete current.options
    if (Object.keys(current).length === 0) delete providers[providerId]
    else providers[providerId] = current
    if (Object.keys(providers).length === 0) delete cfg.provider
  }

  function removeDisabledProvider(cfg: Record<string, any>, providerId: string): void {
    if (!Array.isArray(cfg.disabled_providers)) return
    cfg.disabled_providers = cfg.disabled_providers.filter((id: unknown) => id !== providerId)
    if (cfg.disabled_providers.length === 0) delete cfg.disabled_providers
  }

  function apiKeyPlaceholder(id?: string): string {
    if (!id) return t("provider.api_key.placeholder_empty")
    const configured = savingKey().has(id) ? undefined : providerApiKeyConfigured(id)
    if (configured === undefined) return t("provider.api_key.placeholder_unknown")
    return t(configured ? "provider.api_key.placeholder_configured" : "provider.api_key.placeholder_empty")
  }

  function apiKeyInput(id: string): string {
    return apiKeyInputs().get(id) ?? ""
  }

  function setApiKeyInput(id: string, value: string): void {
    providerEdits.edit(id)
    setApiKeyInputs((prev) => {
      const next = new Map(prev)
      next.set(id, value)
      return next
    })
  }

  function clearApiKeyInput(id: string): void {
    setApiKeyInputs((prev) => {
      const next = new Map(prev)
      next.delete(id)
      return next
    })
  }

  async function handleSaveApiKey(providerId: string) {
    const value = apiKeyInput(providerId).trim()
    if (!value || providerMutationBusy(providerId)) return
    const submittedEdit = providerEdits.capture(providerId)
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setSavingKey((prev) => new Set(prev).add(providerId))
    try {
      let authResult: AuthMutationResult | undefined
      const followups: ProviderSaveFollowup[] = [
        {
          phase: "auth.save",
          run: async () => {
            authResult = (await apiJson(`auth/${providerId}`, {
              authority: options.authority,
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ type: "api", key: value }),
            })) as AuthMutationResult
            publishProviderMutation({
              authority: options.authority,
              scope: { kind: "global" },
              providerIDs: [providerId],
            })
            if (owns() && submittedEdit()) {
              clearApiKeyInput(providerId)
            }
            return authResult.issues
          },
        },
        {
          phase: "config.credential-cleanup",
          run: async () => {
            if (!authResult) return
            await updateActiveProviderConfig(
              providerId,
              directory,
              (cfg) => {
                removeProjectApiKeyOverride(cfg, providerId)
              },
              options,
            )
          },
        },
        {
          phase: "provider.reload",
          run: () => refreshProviderDetails(options),
        },
      ]
      const issues = await settleProviderSaveFollowups(followups, () => isApiAuthorityCurrent(options.authority))
      if (!owns()) return
      if (issues.length > 0) {
        setFormError(
          feedback(
            authResult ? "provider.api_key.saved_with_issues" : "provider.api_key.save_failed",
            issues.map(describeProviderIssue).join("\n"),
          ),
        )
      }
    } catch (e) {
      if (!owns()) return
      setFormError(feedback("provider.api_key.save_failed", formatErrorDetails(e)))
    } finally {
      if (!owns()) return
      setSavingKey((prev) => {
        const next = new Set(prev)
        next.delete(providerId)
        return next
      })
    }
  }

  async function handleDelete(id: string) {
    if (providerMutationBusy(id)) return
    const submittedEdit = providerEdits.capture(id)
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setDeletingProviders((prev) => new Set(prev).add(id))
    try {
      const path = directory
        ? directoryScopedPath(`provider/${encodeURIComponent(id)}`, directory)
        : `global/providers/${encodeURIComponent(id)}`
      const receipt = (await apiJson(path, {
        method: "DELETE",
        authority: options.authority,
      })) as ProviderRemovalReceipt
      publishProviderMutation({
        authority: options.authority,
        scope:
          receipt.scope === "global" || receipt.credential === "removed" || receipt.credential === "absent"
            ? { kind: "global" }
            : providerMutationScope(directory),
        providerIDs: [receipt.providerID],
      })
      if (!owns()) return
      const residueNotice =
        receipt.status === "committed_with_residue"
          ? feedback(
              "provider.form.error.delete_residue",
              receipt.residue.map((item) => `${item.owner}: ${item.message}`).join("\n"),
              { id },
            )
          : null
      if (residueNotice) setFormError(residueNotice)
      if (submittedEdit() && (receipt.credential === "removed" || receipt.credential === "absent")) clearApiKeyInput(id)
      try {
        await refreshProviderDetails(options)
      } catch (error) {
        if (!owns()) return
        const refreshNotice = feedback("provider.form.error.delete_refresh_failed", formatErrorDetails(error), { id })
        setFormError([...(residueNotice ?? []), ...refreshNotice])
      }
    } catch (e) {
      if (!owns()) return
      console.error("[providers] delete failed", e)
      setFormError(feedback("provider.form.error.delete_failed", formatErrorDetails(e), { id }))
    } finally {
      if (!owns()) return
      setDeletingProviders((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  function closeProviderForm(restoreFocus = false) {
    const trigger = providerFormTrigger
    const scope = providerScope()
    setShowAdd(false)
    resetForm()
    setEditing(null)
    if (!restoreFocus) return
    const occurrence = formOccurrence
    queueMicrotask(() => {
      if (formOccurrence !== occurrence || providerScope() !== scope || document.activeElement !== document.body) return
      const target = trigger?.isConnected && !trigger.disabled ? trigger : refs.providerSearchInput
      if (target?.isConnected) target.focus()
    })
  }

  const configuredProviderIDs = createMemo(() => {
    const configured = new Set(Object.keys(providerConfigs()))
    const connected = appStore.providerCatalog?.connected
    if (Array.isArray(connected)) {
      for (const providerId of connected) {
        if (typeof providerId === "string" && providerId.trim()) configured.add(providerId)
      }
    }
    return configured
  })

  const unfilteredProviderEntries = createMemo(() => customProviderEntries(configuredProviderIDs()))
  const providerEntries = createMemo(() => {
    const visible = unfilteredProviderEntries().filter((row) =>
      providerMatchesSearch([
        row.id,
        row.name,
        row.provider.api,
        row.provider.npm,
        row.protocolLabel,
        row.envText,
        row.modelCountText,
        row.modelSummaryText,
        ...row.modelIds,
        row.modelOverflowText,
        row.statusText,
        row.configurationText,
      ]),
    )
    return new Map(visible.map((row) => [row.id, row]))
  })
  const unfilteredCatalogEntries = createMemo(() => catalogProviderEntries(configuredProviderIDs()))
  const catalogEntries = createMemo(() => {
    const visible = unfilteredCatalogEntries().filter((row) =>
      providerMatchesSearch([row.id, row.name, row.modelCountText, row.statusText, row.configurationText]),
    )
    return new Map(visible.map((row) => [row.id, row]))
  })
  const filteredDiscoveryItems = createMemo<ProviderDiscoveryItem[]>(() => {
    const items = currentDiscoveryReport()?.items ?? []
    return items.filter((item) =>
      providerMatchesSearch([
        item.providerID,
        item.providerName,
        item.sourceName,
        item.envVarName,
        item.detail,
        item.status,
      ]),
    )
  })
  const totalProviderCount = createMemo(() => unfilteredProviderEntries().length + unfilteredCatalogEntries().length)
  const visibleProviderCount = createMemo(() => providerEntries().size + catalogEntries().size)
  const hasProviderSearch = createMemo(() => providerSearch().trim().length > 0)
  const configuredProviderCount = createMemo(() => configuredProviderIDs().size)
  const catalogProviderCount = createMemo(() => catalogProviders().length)
  const catalogAvailable = () =>
    Boolean(appStore.providerCatalog) && !appStore.providerLoadIssues.some((issue) => issue.resource === "catalog")
  const configuredUnavailable = () =>
    providerInfoIssues().some((issue) => ["catalog", "auth", "config"].includes(issue.resource))

  const editField = (set: (value: string) => void) => (value: string) => {
    invalidateDiscovery()
    set(value)
  }
  const edit = {
    id: editField(setFormId),
    name: editField(setFormName),
    api: editField(setFormApi),
    npm: editField(setFormNpm),
    envKey: editField(setFormEnvKey),
    apiKey: editField(setFormApiKey),
    models: editField(setFormModels),
  }

  return {
    refs, saving, editing, showAdd, testing, testResults, authing, disconnecting, savingKey, deletingProviders,
    formError, refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt,
    providerRefreshError, modelRefreshError, providerSearch, setProviderSearch, expandedCatalogProviderID,
    setExpandedCatalogProviderID, discoveringModels, discoveredModelCount, loadingProviderInfo, providerInfoRetry,
    providerInfoBusy, providerInfoIssues, providerInfoFeedbackVisible, providerScope, handleRefreshCatalog,
    retryProviderInfo, handleRefreshModels, handleTest, handleAuth, handleDisconnect, formId, formName, formApi,
    formNpm, formEnvKey, formApiKey, formModels, edit, formApiValidation, apiInvalid, startAdd, startEdit,
    formProviderId, handleDiscoverModels, handleSave, apiKeyPlaceholder, apiKeyInput, setApiKeyInput,
    handleSaveApiKey, handleDelete, closeProviderForm, providerEntries, catalogEntries, filteredDiscoveryItems,
    totalProviderCount, visibleProviderCount, hasProviderSearch, configuredProviderCount, catalogProviderCount,
    catalogAvailable, configuredUnavailable,
  }
}
