import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { appStore, type ProviderLoadIssue } from "../../../store/app"
import { type ConfigMutator, committedConfigFromError, updateConfig, updateGlobalConfig } from "../../../services/config"
import { captureApiAuthority, isApiAuthorityCurrent } from "../../../services/api"
import { boardStore } from "../../../store/board"
import { loadProviderInfo, requireProviderReload } from "../../../services/config-load"
import { requestProviderCatalogRefresh, requestProviderModelsRefresh } from "../../../services/provider-refresh"
import { createProviderEdits } from "../../../services/provider-save"
import { onProviderMutation, providerMutationScope, publishProviderMutation } from "../../../services/provider-mutation"
import { activeDirectory } from "../../../services/workspace"
import { formatErrorDetails } from "../../../utils/error-details"
import { currentDiscoveryReport, scanLocalProviders } from "../../../services/provider-discovery"
import { type ProviderFeedback, feedback, describeProviderIssue, type ProviderTestObservation, type ProvidersController } from "./model"

export function createProviderScope() {
  const refs: ProvidersController["refs"] = {}
  const [saving, setSaving] = createSignal(false)
  const [editing, setEditing] = createSignal<string | null>(null)
  const [showAdd, setShowAdd] = createSignal(false)
  // Per-provider connectivity-test state. testing/results are keyed by
  // provider id so the operator can run several tests in parallel and
  // see each result tagged to its row. Accepted provider mutations retire
  // the affected observation; scope changes retire the whole panel.
  const [testing, setTesting] = createSignal<Map<string, string | undefined>>(new Map())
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
        !disposed &&
        isApiAuthorityCurrent(authority) &&
        boardStore.selectEpoch === selectionEpoch &&
        scopeGeneration === providerTestScopeGeneration &&
        activeDirectory().trim() === candidate,
    }
  }

  async function updateActiveProviderConfig(
    providerID: string,
    directory: string,
    mutator: ConfigMutator,
    options: ReturnType<typeof providerLoadOptions>,
  ): ReturnType<typeof updateConfig> {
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
  let disposed = false
  const providerTests = new Map<string, AbortController>()

  function retireAllProviderTests() {
    for (const request of providerTests.values()) request.abort()
    providerTests.clear()
    setTesting(new Map())
    setTestResults(new Map())
  }

  onCleanup(() => {
    disposed = true
    providerTestScopeGeneration += 1
    providerRefreshSequence += 1
    modelRefreshSequence += 1
    providerInfoLoadSequence += 1
    retireAllProviderTests()
  })

  function retireProviderTest(providerID: string) {
    providerTests.get(providerID)?.abort()
    providerTests.delete(providerID)
    setTesting((previous) => {
      const next = new Map(previous)
      next.delete(providerID)
      return next
    })
    setTestResults((previous) => {
      const next = new Map(previous)
      next.delete(providerID)
      return next
    })
  }

  onCleanup(
    onProviderMutation((mutation) => {
      if (disposed || !isApiAuthorityCurrent(mutation.authority)) return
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

  async function refreshProviderDetails(options: ReturnType<typeof providerLoadOptions>): Promise<void> {
    if (!options.isCurrentDirectory(options.directory)) return
    const reading = beginProviderInfoRead(options)
    const issues = await reading.settled
    if (reading.owns()) requireProviderReload(issues)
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
      if (providerInfoRetry() === retry && options.isCurrentDirectory(directory)) setProviderInfoRetry(undefined)
    }
  }

  createEffect(
    on(
      providerScope,
      ([directory]) => {
        providerTestScopeGeneration += 1
        providerRefreshSequence += 1
        modelRefreshSequence += 1
        retireAllProviderTests()
        setRefreshingProviders(false)
        setRefreshingModels(false)
        setAuthing(new Set<string>())
        setDisconnecting(new Set<string>())
        setSavingKey(new Set<string>())
        setDeletingProviders(new Set<string>())
        setFormError(null)
        providerEdits.clear()
        setApiKeyInputs(new Map<string, string>())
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

  return {
    refs, saving, setSaving, editing, setEditing, showAdd, setShowAdd, testing, setTesting, testResults,
    setTestResults, authing, setAuthing, disconnecting, setDisconnecting, savingKey, setSavingKey,
    deletingProviders, setDeletingProviders, providerEdits, apiKeyInputs, setApiKeyInputs, formError,
    setFormError, refreshingProviders, refreshingModels, lastProvidersRefreshedAt, lastModelsRefreshedAt,
    providerRefreshError, modelRefreshError, providerSearch, setProviderSearch, expandedCatalogProviderID,
    setExpandedCatalogProviderID, discoveringModels, setDiscoveringModels, discoveredModelCount,
    setDiscoveredModelCount, loadingProviderInfo, providerInfoRetry, providerInfoBusy, providerInfoIssues,
    providerInfoFeedbackVisible, providerScope, providerLoadOptions, updateActiveProviderConfig, providerTests,
    retireProviderTest, handleRefreshCatalog, refreshProviderDetails, retryProviderInfo, handleRefreshModels,
    isDisposed: () => disposed,
  }
}
