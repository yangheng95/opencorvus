import { directoryScopedPath } from "../../services/task-path"
import { Feedback } from "../ui/Feedback"
import type { ProviderRemovalReceipt } from "@opencorvus-ai/sdk"
// ── ProvidersPanel ──
// Solid.js component for managing custom LLM providers.
// Allows adding, editing, and removing OpenAI-compatible providers
// via the opencorvus config system (PATCH /config → provider field).

import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show } from "solid-js"
import { formatNumber, t, tc } from "../../utils/i18n"
import { preciseStamp } from "../../utils/time"
import { useNowTick } from "../../services/clock"
import { appStore, dismissProviderAuth, type ProviderLoadIssue } from "../../store/app"
import { committedConfigFromError, updateConfig, updateGlobalConfig } from "../../services/config"
import { apiJson, ApiError, captureApiAuthority, isApiAuthorityCurrent } from "../../services/api"
import { boardStore } from "../../store/board"
import { loadProviderInfo } from "../../services/config-load"
import { requestProviderCatalogRefresh, requestProviderModelsRefresh } from "../../services/provider-refresh"
import { createProviderEdits, settleProviderSaveFollowups, type ProviderSaveFollowup, type ProviderSaveIssue } from "../../services/provider-save"
import { onProviderMutation, providerMutationScope, publishProviderMutation } from "../../services/provider-mutation"
import {
  applyProviderForm,
  CUSTOM_PROVIDER_PROTOCOLS,
  DEFAULT_CUSTOM_PROVIDER_PROTOCOL,
  ProviderFormApiError,
  providerFormID,
  providerFormValues,
  validateProviderFormApi,
  type ProviderFormValues,
} from "../../services/provider-form"
import { matchesSearchTerms } from "../../services/text-search"
import { activeDirectory } from "../../services/workspace"
import { workLedgerProject } from "../../services/work-ledger"
import {
  authenticateSelectedProvider,
  disconnectProviderAuth,
  modelsForProvider,
  providerAuthMethods,
  providerApiKeyConfigured,
  providerConnected,
  providerEntry,
  providerState,
  readProviderTestResult,
  testProviderConnection,
  type AuthDialogCallbacks,
  type ProviderTestResult,
} from "../../services/llm"
import { nativeConfirm, nativeOpen, nativePrompt, nativeSelect } from "../../utils/native"
import { nativeMessage } from "../../services/app-dialog"
import { Icon } from "../ui/Icon"
import { AutoGrowTextarea } from "../ui/AutoGrowTextarea"
import { Badge, type BadgeTone } from "../ui/Badge"
import { Button } from "../ui/Button"
import { ArmedConfirmButton } from "../ui/ArmedConfirmButton"
import { DropdownMenu } from "../ui/DropdownMenu"
import { Disclosure } from "../ui/Disclosure"
import { createSearchResultNavigation, SearchField } from "../ui/SearchField"
import { SelectField, type SelectFieldOption } from "../ui/SelectField"
import { TextField } from "../ui/TextField"
import { Tooltip } from "../ui/Tooltip"
import { getHostTransport } from "../../services/host-transport-runtime"
import { formatErrorDetails } from "../../utils/error-details"
import { SettingsProjectScope } from "./SettingsProjectScope"
import { SettingsDetailSection, SettingsEmpty, SettingsGroup, SettingsPanel, SettingsRow } from "./layout"
import {
  activateDiscoveredProvider,
  authenticateDiscoveredProvider,
  clearDiscoveryError,
  currentDiscoveryError,
  currentDiscoveryReport,
  isDiscoveryProviderBusy,
  isDiscoveryScanning,
  scanLocalProviders,
  useDiscoveredModel,
  type ProviderDiscoveryItem,
} from "../../services/provider-discovery"

interface ProviderFeedback {
  key: string
  vars?: Record<string, string>
  details?: string
}

function formatRelative(ms: number, now: number): string {
  const diff = now - ms
  if (diff < 60_000) return t("provider.refresh.just_now")
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return t("provider.refresh.minutes_ago", { n: formatNumber(mins) })
  const hours = Math.floor(mins / 60)
  return t("provider.refresh.hours_ago", { n: formatNumber(hours) })
}

function RefreshTimestamp(props: {
  value: number
  labelKey:
    | "provider.catalog_refresh.last"
    | "provider.model_refresh.last"
    | "discovery.settings.last_scanned"
}) {
  const now = useNowTick()
  return (
    <Tooltip.Root placement="bottom-start" gutter={6} fitViewport>
      <Tooltip.Trigger as="span" tabIndex={0} class="provider-refresh-meta">
        {t(props.labelKey, { when: formatRelative(props.value, now()) })}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content>{preciseStamp(props.value)}</Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

function feedback(key: string, details?: string, vars?: Record<string, string>): ProviderFeedback[] {
  return [{ key, vars, details }]
}

function ProviderMessages(props: { messages: ProviderFeedback[]; testID?: string }) {
  return (
    <For each={props.messages}>
      {(message) => (
        <Feedback tone="error" details={message.details} data-testid={props.testID}>
          {t(message.key, message.vars)}
        </Feedback>
      )}
    </For>
  )
}

function describeProviderIssue(issue: ProviderSaveIssue): string {
  const owner = [issue.providerID, issue.stage, issue.resource, issue.phase].filter(Boolean).join(" · ")
  return owner ? `${owner}: ${issue.message}` : issue.message
}

function providerStatusTone(tone: string | undefined): BadgeTone {
  if (tone === "active" || tone === "ready") return "ok"
  if (tone === "error") return "bad"
  if (tone === "warn") return "warn"
  return "neutral"
}

interface ProviderModel {
  name: string
  tool_call: boolean
}

interface CustomProvider extends Record<string, unknown> {
  name: string
  api: string
  npm?: string
  env: string[]
  options?: {
    apiKey?: string
    [key: string]: unknown
  }
  models: Record<string, ProviderModel>
}

function protocolDisplayLabel(npm: string | undefined): string {
  const value = typeof npm === "string" ? npm.trim() : ""
  if (!value || value === "@ai-sdk/openai-compatible") return t("provider.form.protocol.openai_compatible")
  if (value === "@ai-sdk/anthropic") return t("provider.form.protocol.anthropic")
  if (value === "@ai-sdk/openai") return t("provider.form.protocol.openai")
  if (value === "@ai-sdk/google") return t("provider.form.protocol.google")
  return value
}

interface AuthMutationResult {
  ok: true
  issues: Array<{ phase?: string; providerID?: string; message: string }>
}

type ProviderTestObservation = { kind: "result"; result: ProviderTestResult } | { kind: "error"; error: unknown }

function connectionResult(observation: ProviderTestObservation): ProviderTestResult | undefined {
  return observation.kind === "result"
    ? observation.result
    : observation.error instanceof ApiError
      ? readProviderTestResult(observation.error.body)
      : undefined
}

function connectionSummary(observation: ProviderTestObservation): string {
  const result = connectionResult(observation)
  return result?.ok
    ? "provider.test.success"
    : result?.code === "no_models"
      ? "provider.test.no_models"
      : "provider.test.failed"
}

function connectionDetails(observation: ProviderTestObservation): string {
  if (observation.kind === "error") return formatErrorDetails(observation.error)
  const result = observation.result
  const identity = [result.providerID, result.modelID].filter(Boolean).join("/")
  return [identity, result.ok ? "" : result.message, result.output].filter(Boolean).join("\n")
}

const VISIBLE_MODEL_SUMMARY_LIMIT = 8

export default function ProvidersPanel() {
  const modelsLabelID = createUniqueId()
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
  let panel: HTMLDivElement | undefined
  let providerSearchInput: HTMLInputElement | undefined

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
        providerSearchInput?.focus({ preventScroll: true })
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
    if (!providerAuthMethods(providerId).length || authing().has(providerId)) return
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

  async function handleDisconnect(providerId: string) {
    if (disconnecting().has(providerId)) return
    const directory = activeDirectory().trim()
    const options = providerLoadOptions(directory)
    const owns = () => options.isCurrentDirectory(directory)
    setFormError(null)
    setDisconnecting((prev) => new Set(prev).add(providerId))
    try {
      await disconnectProviderAuth(providerId, options)
      publishProviderMutation({ authority: options.authority, scope: { kind: "global" }, providerIDs: [providerId] })
      if (!owns()) return
      clearApiKeyInput(providerId)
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
  const protocolOptions = createMemo<SelectFieldOption[]>(() => {
    const options: SelectFieldOption[] = CUSTOM_PROVIDER_PROTOCOLS.map((value) => ({
      value,
      label: protocolDisplayLabel(value),
      description: value,
    }))
    const current = formNpm().trim()
    if (current && !options.some((option) => option.value === current)) {
      options.push({ value: current, label: current })
    }
    return options
  })
  let providerForm: HTMLDivElement | undefined
  let providerFormApiInput: HTMLInputElement | undefined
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

  function providerConfigs(): Record<string, any> {
    const cfg = appStore.config
    const p = cfg?.provider
    if (!p || typeof p !== "object" || Array.isArray(p)) return {}
    return p as Record<string, any>
  }

  function isCustomProviderConfig(value: any): value is CustomProvider {
    return (
      !!value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (typeof value.api === "string" ||
        (value.models && typeof value.models === "object" && !Array.isArray(value.models)))
    )
  }

  function disabledProviderIds(): Set<string> {
    const disabled = appStore.config?.disabled_providers
    if (!Array.isArray(disabled)) return new Set()
    return new Set(disabled.filter((id: unknown): id is string => typeof id === "string"))
  }

  function configProviders(): Record<string, CustomProvider> {
    const out: Record<string, CustomProvider> = {}
    const disabled = disabledProviderIds()
    for (const [id, value] of Object.entries(providerConfigs())) {
      if (disabled.has(id)) continue
      if (isCustomProviderConfig(value)) out[id] = value
    }
    return out
  }

  function catalogProviders(): any[] {
    const cat = appStore.providerCatalog as any
    return Array.isArray(cat?.all) ? cat.all : []
  }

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
      if (formOccurrence !== occurrence || providerScope() !== scope || !providerFormApiInput?.isConnected) return
      if (document.activeElement === priorFocus || document.activeElement === document.body) {
        providerFormApiInput.focus()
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
    const hadFormFocus = providerForm?.contains(document.activeElement)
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
      closeProviderForm(hadFormFocus || providerForm?.contains(document.activeElement))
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
    if (!value || savingKey().has(providerId)) return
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

  function ApiKeyEditor(props: { providerId: string }) {
    const id = () => props.providerId
    return (
      <div class="provider-api-key-row">
        <TextField.Root as="label" class="provider-api-key-field">
          <TextField.Label>{t("provider.api_key.label")}</TextField.Label>
          <TextField.Input
            type="password"
            autocomplete="off"
            placeholder={apiKeyPlaceholder(id())}
            value={apiKeyInput(id())}
            onInput={(e) => setApiKeyInput(id(), e.currentTarget.value)}
            data-testid={`provider-api-key-input-${id()}`}
          />
        </TextField.Root>
        <Button
          type="button"
          variant="outline"
          size="control"
          tone="neutral"
          onClick={() => void handleSaveApiKey(id())}
          disabled={savingKey().has(id()) || !apiKeyInput(id()).trim()}
          data-testid={`provider-api-key-save-${id()}`}
        >
          {savingKey().has(id()) ? t("common.loading") : t("provider.api_key.save")}
        </Button>
      </div>
    )
  }

  async function handleDelete(id: string) {
    if (deletingProviders().has(id)) return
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
      clearApiKeyInput(id)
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
      const target = trigger?.isConnected && !trigger.disabled ? trigger : providerSearchInput
      if (target?.isConnected) target.focus()
    })
  }

  function modelListIssue(providerID: string): boolean {
    return appStore.providerLoadIssues.some(
      (issue) =>
        issue.resource === "catalog" ||
        (issue.resource === "provider" && (!issue.providerID || issue.providerID === providerID)),
    )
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

  const unfilteredProviderEntries = createMemo(() =>
    Object.entries(configProviders()).map(([id, provider]) => {
      const modelIssue = modelListIssue(id)
      const modelsKnown = Boolean(providerEntry(id)) && !modelIssue
      const modelIds = modelsKnown ? modelsForProvider(id) : []
      const canAuthenticate = providerAuthMethods(id).length > 0
      const canDisconnect = canAuthenticate && (providerConnected(id) || providerApiKeyConfigured(id) === true)
      const status = providerState(id)
      const statusText = status
        ? status.label === status.detail
          ? status.label
          : `${status.label}: ${status.detail}`
        : ""
      const protocolLabel = protocolDisplayLabel(typeof provider.npm === "string" ? provider.npm : undefined)
      const modelOverflowText = hasMoreModels(modelIds)
        ? t("provider.models.more", { count: formatNumber(modelIds.length - VISIBLE_MODEL_SUMMARY_LIMIT) })
        : ""
      return {
        id,
        provider,
        name: provider.name || id,
        protocolLabel,
        envText: provider.env?.join(", ") || "",
        modelIds,
        modelCountText: modelsKnown ? tc("provider.models.count", modelIds.length) : "—",
        modelSummaryText: modelsKnown
          ? modelIds.slice(0, VISIBLE_MODEL_SUMMARY_LIMIT).join(", ")
          : t(modelIssue ? "provider.models.unavailable"
            : appStore.providerCatalog ? "provider.models.catalog_entry_missing" : "common.loading"),
        modelOverflowText,
        configurationText: configuredProviderIDs().has(id) ? t("llm.status.configured") : "",
        canAuthenticate,
        canDisconnect,
        status,
        statusText,
      }
    }),
  )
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
  const unfilteredCatalogEntries = createMemo(() => {
    const custom = new Set(Object.keys(configProviders()))
    return catalogProviders()
      .filter((p: any) => p && typeof p.id === "string" && !custom.has(p.id))
      .map((p: any) => {
        const modelsKnown = !modelListIssue(p.id)
        const modelCount = modelsKnown ? modelsForProvider(p.id).length : 0
        const providerStatus = providerState(p.id)
        const configured = configuredProviderIDs().has(p.id)
        const configurationText = configured ? t("llm.status.configured") : ""
        const status = providerStatus.tone === "active"
          ? providerStatus
          : configured
            ? { tone: "neutral", label: configurationText, detail: configurationText }
            : null
        return {
          id: p.id,
          name: p.name || p.id,
          modelCountText: modelsKnown ? tc("provider.models.count", modelCount) : "—",
          authMethods: providerAuthMethods(p.id).length,
          configured,
          configurationText,
          status,
          statusText: status
            ? status.label === status.detail
              ? status.label
              : `${status.label}: ${status.detail}`
            : "",
        }
      })
      .sort(
        (left, right) =>
          Number(right.status?.tone === "active") - Number(left.status?.tone === "active") ||
          Number(right.configured) - Number(left.configured) || left.name.localeCompare(right.name),
      )
  })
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
  function discoveryBadgeTone(status: ProviderDiscoveryItem["status"]): BadgeTone {
    if (status === "ready") return "ok"
    if (status === "activatable") return "accent"
    if (status === "auth_required") return "warn"
    return "neutral"
  }
  function discoveryStatusText(status: ProviderDiscoveryItem["status"]): string {
    if (status === "ready") return t("discovery.status.ready")
    if (status === "activatable") return t("discovery.status.activatable")
    if (status === "auth_required") return t("discovery.status.auth_required")
    return t("discovery.status.installed_inactive")
  }
  function discoveryModelCountText(item: ProviderDiscoveryItem): string {
    if (item.action.kind === "use_model") return tc("provider.models.count", item.action.modelCount)
    if (item.action.kind === "activate" && typeof item.action.modelCount === "number") {
      return tc("provider.models.count", item.action.modelCount)
    }
    return ""
  }
  const totalProviderCount = createMemo(() => unfilteredProviderEntries().length + unfilteredCatalogEntries().length)
  const visibleProviderCount = createMemo(() => providerEntries().size + catalogEntries().size)
  const hasProviderSearch = createMemo(() => providerSearch().trim().length > 0)
  const canBrowseProviders = () => visibleProviderCount() > 0
  const searchKeyboardHintID = "provider-search-keyboard-hint"
  const providerNavigation = createSearchResultNavigation(() => {
    if (!canBrowseProviders() || !panel?.isConnected) return []
    return Array.from(panel.querySelectorAll<HTMLButtonElement>("button[data-provider-search-action]:enabled"))
  }, {
    returnToSearch: () => providerSearchInput,
    pageViewport: (action) => action.closest<HTMLElement>(".config-content"),
    pageRow: (action) => action.closest(".provider-settings-row")?.querySelector<HTMLElement>(".provider-row-main") ?? null,
  })
  const configuredProviderCount = createMemo(() => configuredProviderIDs().size)
  const catalogProviderCount = createMemo(() => catalogProviders().length)
  const catalogAvailable = () =>
    Boolean(appStore.providerCatalog) && !appStore.providerLoadIssues.some((issue) => issue.resource === "catalog")
  const configuredUnavailable = () =>
    providerInfoIssues().some((issue) => ["catalog", "auth", "config"].includes(issue.resource))

  function hasMoreModels(modelIds: string[]): boolean {
    return modelIds.length > VISIBLE_MODEL_SUMMARY_LIMIT
  }

  return (
    <SettingsPanel class="general-panel provider-panel" ref={panel}>
      <SettingsGroup class="provider-settings-flat">
        <div class="provider-command">
          <div class="provider-command-header">
            <div class="provider-command-scope">
              <Show
                when={activeDirectory().trim()}
                keyed
                fallback={<strong class="provider-scope-global">{t("provider.scope.global")}</strong>}
              >
                {(directory) => (
                  <SettingsProjectScope
                    class="provider-scope-context"
                    directory={directory}
                    customName={workLedgerProject(directory)?.title}
                  />
                )}
              </Show>
              <div class="provider-stat-strip" aria-label={t("provider.stats.label")}>
                <span>
                  <span class="provider-stat-label">{t("provider.stats.configured")}</span>
                  <strong>{configuredUnavailable() || !appStore.providerCatalog ? "—" : formatNumber(configuredProviderCount())}</strong>
                </span>
                <span>
                  <span class="provider-stat-label">{t("provider.stats.catalog")}</span>
                  <strong>{catalogAvailable() ? formatNumber(catalogProviderCount()) : "—"}</strong>
                </span>
                <Show when={hasProviderSearch() && catalogAvailable()}>
                  <span>
                    {t("provider.search.count", { shown: formatNumber(visibleProviderCount()), total: formatNumber(totalProviderCount()) })}
                  </span>
                </Show>
              </div>
            </div>
            <p class="provider-command-description">
              <span>{t(activeDirectory().trim() ? "provider.scope.project_hint" : "provider.scope.global_hint")}</span>
              {" "}
              <span>{t("provider.scope.credentials_hint")}</span>
            </p>
          </div>
          <div class="provider-toolbar">
            <div class="provider-search">
              <SearchField
                clearable
                inputDataUI="provider-search-input"
                inputDataTestID="provider-search-input"
                size="md"
                value={providerSearch()}
                placeholder={t("provider.search.placeholder")}
                ariaLabel={t("provider.search.label")}
                ariaDescribedBy={canBrowseProviders() ? searchKeyboardHintID : undefined}
                ariaKeyShortcuts={canBrowseProviders() ? "ArrowUp ArrowDown" : undefined}
                onValueChange={setProviderSearch}
                resultFocusTarget={providerNavigation.resultFocusTarget}
                inputRef={(input) => { providerSearchInput = input }}
                clearDataUI="provider-search-clear"
                clearDataTestID="provider-search-clear"
              />
            </div>
            <div class="provider-head-actions">
              <Button
                type="button"
                variant="outline"
                size="control"
                tone="neutral"
                title={t("discovery.settings.scan_title")}
                data-ui="provider-local-scan"
                aria-disabled={isDiscoveryScanning() || undefined}
                aria-busy={isDiscoveryScanning() || undefined}
                onClick={() => void scanLocalProviders({ refresh: true })}
              >
                <Icon name={isDiscoveryScanning() ? "loading" : "inspect"} />
                {t(isDiscoveryScanning() ? "discovery.settings.scanning" : "discovery.settings.scan_button")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="control"
                tone="neutral"
                title={t("provider.catalog_refresh.title")}
                data-ui="provider-catalog-refresh"
                aria-disabled={refreshingProviders() || undefined}
                aria-busy={refreshingProviders() || undefined}
                onClick={() => void handleRefreshCatalog()}
              >
                <Icon name={refreshingProviders() ? "loading" : "refresh"} />
                {t(refreshingProviders() ? "provider.catalog_refresh.refreshing" : "provider.catalog_refresh.button")}
              </Button>
              <DropdownMenu.Root placement="bottom-end" fitViewport>
                <DropdownMenu.Trigger
                  as={Button}
                  type="button"
                  class="provider-more-button"
                  variant="outline"
                  size="icon"
                  tone="neutral"
                  aria-label={t("common.more")}
                >
                  <Icon name="more-horizontal" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content>
                    <DropdownMenu.Item
                      as="button"
                      type="button"
                      title={t("provider.model_refresh.title")}
                      disabled={refreshingModels() || providerApiKeyConfigured("opencorvus") === undefined}
                      onSelect={() => {
                        if (providerApiKeyConfigured("opencorvus")) void handleRefreshModels()
                        else {
                          setProviderSearch("opencorvus")
                          setExpandedCatalogProviderID("opencorvus")
                        }
                      }}
                    >
                      <Icon name="refresh" />
                      {t(refreshingModels()
                        ? "provider.model_refresh.refreshing"
                        : providerApiKeyConfigured("opencorvus")
                          ? "provider.model_refresh.button"
                          : "provider.model_refresh.connect")}
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
              <Button
                type="button"
                variant="solid"
                size="control"
                tone="accent"
                data-ui="provider-add"
                disabled={saving()}
                onClick={(event) => startAdd(event.currentTarget)}
              >
                <Icon name="plus" />
                {t("provider.action.add")}
              </Button>
            </div>
          </div>
          <Show
            when={
              canBrowseProviders() ||
              lastProvidersRefreshedAt() ||
              lastModelsRefreshedAt() ||
              currentDiscoveryReport()?.scannedAt
            }
          >
            <div class="provider-command-meta">
              <Show when={canBrowseProviders()}>
                <p id={searchKeyboardHintID} class="settings-search-keyboard-hint">
                  {t("settings.search_paged_keyboard_hint")}
                </p>
              </Show>
              <div class="provider-refresh-status" aria-live="polite">
                <Show when={lastProvidersRefreshedAt()}>
                  {(ts) => (
                    <RefreshTimestamp value={ts()} labelKey="provider.catalog_refresh.last" />
                  )}
                </Show>
                <Show when={lastModelsRefreshedAt()}>
                  {(ts) => (
                    <RefreshTimestamp value={ts()} labelKey="provider.model_refresh.last" />
                  )}
                </Show>
                <Show when={currentDiscoveryReport()?.scannedAt}>
                  {(ts) => (
                    <RefreshTimestamp value={ts()} labelKey="discovery.settings.last_scanned" />
                  )}
                </Show>
              </div>
            </div>
          </Show>
        </div>

        <Show when={loadingProviderInfo() && !providerInfoFeedbackVisible()}>
          <Feedback tone="info" title={t("provider.load.loading")} aria-busy="true">
            {t(appStore.providerCatalog ? "provider.load.loading_retained" : "provider.load.loading_description")}
          </Feedback>
          <Show when={!appStore.providerCatalog}>
            <div class="provider-skeleton-grid" aria-hidden="true">
              <div class="provider-skeleton-card" />
              <div class="provider-skeleton-card" />
              <div class="provider-skeleton-card" />
            </div>
          </Show>
        </Show>

        <Show when={providerInfoFeedbackVisible()}>
          <div class="provider-load-feedback">
            <For each={providerInfoIssues()}>
              {(issue) => (
                <Feedback tone="error" details={issue.message}>
                  {issue.resource === "catalog" && appStore.providerCatalog
                    ? t("provider.load.catalog_retained")
                    : t("provider.load.unavailable", {
                      owner: [t(`provider.load.resource.${issue.resource}`), issue.providerID, issue.phase]
                        .filter(Boolean)
                        .join(" · "),
                    })}
                </Feedback>
              )}
            </For>
            <Button
              type="button"
              variant="outline"
              size="sm"
              tone="neutral"
              aria-disabled={providerInfoBusy() || undefined}
              aria-busy={providerInfoBusy() || undefined}
              onClick={(event) => void retryProviderInfo(event.currentTarget)}
            >
              <Icon name={providerInfoBusy() ? "loading" : "refresh"} />
              {t(
                providerInfoRetry() ? "common.retrying" : loadingProviderInfo() ? "provider.load.loading" : "provider.load.retry",
              )}
            </Button>
          </div>
        </Show>

        <Show
          when={
            providerEntries().size === 0 &&
            catalogEntries().size === 0 &&
            !showAdd() &&
            providerInfoIssues().length === 0 &&
            Boolean(appStore.providerCatalog)
          }
        >
          <SettingsEmpty>
            {hasProviderSearch()
              ? t("provider.search.no_results", { query: providerSearch().trim() })
              : t("provider.empty_message")}
          </SettingsEmpty>
        </Show>

        <Show when={providerRefreshError()}>
          {(messages) => <ProviderMessages messages={messages()} testID="provider-refresh-error" />}
        </Show>

        <Show when={modelRefreshError()}>
          {(messages) => <ProviderMessages messages={messages()} testID="provider-model-refresh-error" />}
        </Show>

        <Show when={!showAdd() ? formError() : null}>{(messages) => <ProviderMessages messages={messages()} />}</Show>

        <Show when={currentDiscoveryError()}>
          {(err) => (
            <Feedback
              tone="error"
              details={err()}
              actions={
                <Button type="button" variant="ghost" size="sm" tone="neutral" onClick={clearDiscoveryError}>
                  {t("discovery.action.dismiss")}
                </Button>
              }
            >
              {t("discovery.error.action_failed")}
            </Feedback>
          )}
        </Show>

        <Show when={filteredDiscoveryItems().length > 0}>
          <SettingsDetailSection
            class="provider-flat-section"
            title={t("discovery.settings.section_title")}
            description={t("discovery.settings.section_description", { count: formatNumber(filteredDiscoveryItems().length) })}
          >
            <div class="provider-flat-list" data-ui="provider-discovery-settings-list">
              <For each={filteredDiscoveryItems()}>
                {(item) => {
                  const busy = () => isDiscoveryProviderBusy(item.providerID)
                  const modelCountLabel = () => discoveryModelCountText(item)
                  return (
                    <SettingsRow
                      class="provider-settings-row provider-discovery-row"
                      data-ui="provider-discovery-settings-row"
                      data-provider-id={item.providerID}
                      data-discovery-status={item.status}
                      customContent
                      interactive
                    >
                      <div class="provider-row-main">
                        <span
                          class="provider-row-mark"
                          data-tone={discoveryBadgeTone(item.status)}
                          aria-hidden="true"
                        >
                          {(item.providerName || item.providerID).slice(0, 1).toUpperCase()}
                        </span>
                        <div class="provider-row-copy">
                          <div class="provider-row-title-line">
                            <strong class="provider-row-title">{item.providerName}</strong>
                            <span class="provider-row-id">{item.providerID}</span>
                            <Badge class="provider-auth-status" size="sm" tone={discoveryBadgeTone(item.status)}>
                              {discoveryStatusText(item.status)}
                            </Badge>
                          </div>
                          <div class="provider-row-meta">
                            <span>{t("discovery.settings.source_label", { source: item.sourceName })}</span>
                            <Show when={item.envVarName && item.envVarName !== item.sourceName ? item.envVarName : ""}>
                              {(envName) => (
                                <span>
                                  {t("provider.label.env")}: {envName()}
                                </span>
                              )}
                            </Show>
                            <Show when={item.detail}>
                              {(detail) => (
                                <span>
                                  {item.status === "installed_inactive"
                                    ? t("discovery.settings.inactive_hint", { detail: detail() })
                                    : detail()}
                                </span>
                              )}
                            </Show>
                            <Show when={item.action.kind === "provider_auth" ? item.action.methodLabel : ""}>
                              {(method) => <span>{method()}</span>}
                            </Show>
                            <Show when={modelCountLabel()}>
                              {(label) => <span class="provider-model-count">{label()}</span>}
                            </Show>
                          </div>
                        </div>
                      </div>
                      <div class="provider-row-actions">
                        {item.action.kind === "activate" ? (
                          <Button
                            type="button"
                            variant="solid"
                            size="md"
                            tone="accent"
                            disabled={busy()}
                            data-ui="provider-discovery-settings-activate"
                            onClick={() => void activateDiscoveredProvider(item)}
                          >
                            {busy()
                              ? t("discovery.action.activating")
                              : item.sourceKind === "local_runtime"
                                ? t("discovery.action.connect_local")
                                : t("discovery.action.activate")}
                          </Button>
                        ) : item.action.kind === "provider_auth" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            disabled={busy()}
                            data-ui="provider-discovery-settings-auth"
                            onClick={() => void authenticateDiscoveredProvider(item)}
                          >
                            {busy() ? t("discovery.action.authenticating") : t("discovery.action.authenticate")}
                          </Button>
                        ) : item.action.kind === "use_model" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            disabled={busy()}
                            data-ui="provider-discovery-settings-use-model"
                            onClick={() => {
                              if (item.action.kind !== "use_model") return
                              void useDiscoveredModel({
                                providerID: item.providerID,
                                modelID: item.action.defaultModelID,
                                fingerprint: item.fingerprint,
                              })
                            }}
                          >
                            {t("discovery.action.use_model", { model: item.action.defaultModelName })}
                          </Button>
                        ) : null}
                      </div>
                    </SettingsRow>
                  )
                }}
              </For>
            </div>
          </SettingsDetailSection>
        </Show>

        <Show when={providerEntries().size > 0 && providerScope()} keyed>
          <SettingsDetailSection
            class="provider-flat-section"
            title={t("provider.section.custom")}
            description={t("provider.section.count", { count: formatNumber(providerEntries().size) })}
          >
            <div class="provider-flat-list">
              <For each={[...providerEntries().keys()]}>
                {(providerID) => (
                  <Show when={providerEntries().get(providerID)}>
                    {(row) => (
                      <SettingsRow
                        class="provider-settings-row provider-custom-row"
                        data-testid={`provider-custom-row-${providerID}`}
                        customContent
                        interactive
                      >
                        <div class="provider-row-main">
                          <span
                            class="provider-row-mark"
                            data-tone={providerStatusTone(row().status?.tone)}
                            aria-hidden="true"
                          >
                            {(row().name || providerID).slice(0, 1).toUpperCase()}
                          </span>
                          <div class="provider-row-copy">
                            <div class="provider-row-title-line">
                              <strong class="provider-row-title">{row().name}</strong>
                              <span class="provider-row-id">{providerID}</span>
                              <Show when={row().status}>
                                {(s) => (
                                  <Badge class="provider-auth-status" size="sm" tone={providerStatusTone(s().tone)}>
                                    {row().statusText}
                                  </Badge>
                                )}
                              </Show>
                            </div>
                            <div class="provider-row-meta">
                              <span>
                                {t("provider.label.api")}: {row().provider.api}
                              </span>
                              <span>
                                {t("provider.label.protocol")}: {row().protocolLabel}
                              </span>
                              <Show when={row().envText}>
                                <span>
                                  {t("provider.label.env")}: {row().envText}
                                </span>
                              </Show>
                              <span class="provider-model-count">{row().modelCountText}</span>
                            </div>
                          </div>
                        </div>
                        <div class="provider-row-actions">
                          <Show when={row().canAuthenticate}>
                            <Button
                              type="button"
                              variant="outline"
                              size="md"
                              tone="neutral"
                              onClick={() => void handleAuth(providerID)}
                              disabled={authing().has(providerID)}
                              title={t("llm.auth_connect_title")}
                              data-testid={`provider-auth-${providerID}`}
                            >
                              {authing().has(providerID) ? t("common.loading") : t("llm.auth_connect")}
                            </Button>
                          </Show>
                          <Show when={row().canDisconnect}>
                            <ArmedConfirmButton
                              type="button"
                              variant="outline"
                              size="md"
                              tone="danger"
                              label={t("llm.auth_disconnect_title")}
                              armedDescription={t("llm.auth_disconnect_armed", { name: row().name })}
                              onConfirm={() => void handleDisconnect(providerID)}
                              disabled={disconnecting().has(providerID)}
                              data-testid={`provider-disconnect-${providerID}`}
                              confirmChildren={<span>{t("llm.auth_disconnect")}</span>}
                            >
                              {disconnecting().has(providerID) ? t("common.loading") : t("llm.auth_disconnect")}
                            </ArmedConfirmButton>
                          </Show>
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            onClick={() => void handleTest(providerID)}
                            disabled={testing().has(providerID)}
                            title={t("provider.test.button_title")}
                            data-testid={`provider-test-${providerID}`}
                          >
                            {testing().has(providerID) ? t("provider.test.testing") : t("provider.test.button")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="md"
                            tone="neutral"
                            data-provider-search-action
                            aria-label={t("provider.form.edit_title", { id: providerID })}
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            onKeyDown={providerNavigation.handleResultKeyDown}
                            disabled={saving()}
                            onClick={(event) => startEdit(providerID, event.currentTarget)}
                          >
                            {t("common.edit")}
                          </Button>
                          <ArmedConfirmButton
                            type="button"
                            variant="outline"
                            size="md"
                            tone="danger"
                            label={t("provider.delete.label", { id: providerID })}
                            armedDescription={t("provider.delete.armed", { id: providerID })}
                            onConfirm={() => void handleDelete(providerID)}
                            disabled={deletingProviders().has(providerID)}
                            data-testid={`provider-delete-${providerID}`}
                            confirmChildren={<span>{t("provider.delete.confirm")}</span>}
                          >
                            {deletingProviders().has(providerID) ? t("common.loading") : t("common.delete")}
                          </ArmedConfirmButton>
                        </div>
                        <div class="provider-row-key">
                          <ApiKeyEditor providerId={providerID} />
                        </div>
                        <Show when={testResults().get(providerID)}>
                          {(result) => (
                            <Feedback
                              class="provider-connection-feedback"
                              tone={connectionResult(result())?.ok ? "success" : "error"}
                              details={connectionDetails(result())}
                            >
                              {t(connectionSummary(result()))}
                              <Show when={connectionResult(result())?.modelID}>
                                {" · "}
                                {connectionResult(result())?.modelID}
                              </Show>
                            </Feedback>
                          )}
                        </Show>
                        <Show when={row().modelSummaryText}>
                          {(summary) => (
                            <div class="provider-row-models" title={row().modelIds.join(", ") || undefined}>
                              {summary()}
                              <Show when={row().modelOverflowText}>
                                <span class="provider-model-overflow">{row().modelOverflowText}</span>
                              </Show>
                            </div>
                          )}
                        </Show>
                      </SettingsRow>
                    )}
                  </Show>
                )}
              </For>
            </div>
          </SettingsDetailSection>
        </Show>

        {/* ── Add / Edit Form ── */}
        <Show when={showAdd()}>
          <div class="provider-add-card" ref={providerForm} aria-busy={saving() || undefined}>
            <h4 class="provider-add-title oc-section-heading">
              {editing() ? t("provider.form.edit_title", { id: editing() ?? "" }) : t("provider.form.add_title")}
            </h4>

            <TextField.Root as="label" invalid={apiInvalid()}>
              <TextField.Label>{t("provider.form.api_label")}</TextField.Label>
              <TextField.Input
                disabled={saving()}
                ref={providerFormApiInput}
                type="url"
                required={formApiValidation().changed}
                placeholder={t("provider.form.api_placeholder", { value: "https://my-gateway.com/v1" })}
                value={formApi()}
                onInput={(e) => {
                  invalidateDiscovery()
                  setFormApi(e.currentTarget.value)
                }}
              />
              <Show when={apiInvalid()}>
                <TextField.ErrorMessage>{t("provider.form.api_invalid")}</TextField.ErrorMessage>
              </Show>
            </TextField.Root>

            <TextField.Root>
              <TextField.Label>{t("provider.form.protocol_label")}</TextField.Label>
              <SelectField
                disabled={saving()}
                value={formNpm() || DEFAULT_CUSTOM_PROVIDER_PROTOCOL}
                options={protocolOptions()}
                ariaLabel={t("provider.form.protocol_label")}
                testid="provider-form-protocol"
                onChange={(value) => {
                  invalidateDiscovery()
                  setFormNpm(value)
                }}
                optionData={(option) => ({ "data-value": option.value })}
              />
            </TextField.Root>

            <TextField.Root as="label">
              <TextField.Label>{t("provider.api_key.label")}</TextField.Label>
              <TextField.Input
                disabled={saving()}
                type="password"
                autocomplete="off"
                placeholder={apiKeyPlaceholder(editing() ?? undefined)}
                value={formApiKey()}
                onInput={(e) => {
                  invalidateDiscovery()
                  setFormApiKey(e.currentTarget.value)
                }}
              />
            </TextField.Root>

            <Disclosure.Root class="provider-advanced-fields" variant="surface">
              <Disclosure.Trigger class="provider-advanced-summary">
                <span>{t("provider.form.advanced")}</span>
                <span class="provider-advanced-derived">
                  {t("provider.form.advanced_id", { id: formProviderId() || t("provider.form.advanced_id_pending") })}
                </span>
              </Disclosure.Trigger>

              <Disclosure.Content class="provider-advanced-grid">
                <Show when={!editing()}>
                  <TextField.Root as="label">
                    <TextField.Label>{t("provider.form.id_label")}</TextField.Label>
                    <TextField.Input
                      disabled={saving()}
                      type="text"
                      placeholder={t("provider.form.id_placeholder", { value: "opentoken" })}
                      value={formId()}
                      onInput={(e) => {
                        invalidateDiscovery()
                        setFormId(e.currentTarget.value)
                      }}
                    />
                  </TextField.Root>
                </Show>

                <TextField.Root as="label">
                  <TextField.Label>{t("provider.form.name_label")}</TextField.Label>
                  <TextField.Input
                    disabled={saving()}
                    type="text"
                    placeholder={t("provider.form.name_placeholder", { value: "OpenToken CN2" })}
                    value={formName()}
                    onInput={(e) => {
                      invalidateDiscovery()
                      setFormName(e.currentTarget.value)
                    }}
                  />
                </TextField.Root>

                <TextField.Root as="label">
                  <TextField.Label>{t("provider.form.env_label")}</TextField.Label>
                  <TextField.Input
                    disabled={saving()}
                    type="text"
                    placeholder={t("provider.form.env_placeholder", { value: "OPENTOKEN_API_KEY" })}
                    value={formEnvKey()}
                    onInput={(e) => {
                      invalidateDiscovery()
                      setFormEnvKey(e.currentTarget.value)
                    }}
                  />
                </TextField.Root>
              </Disclosure.Content>
            </Disclosure.Root>

            <TextField.Root>
              <div class="provider-model-field-head">
                <TextField.Label id={modelsLabelID}>{t("provider.form.models_label")}</TextField.Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  tone="neutral"
                  onClick={() => void handleDiscoverModels()}
                  disabled={saving() || discoveringModels() || !validateProviderFormApi(formApi()).ok}
                  data-testid="provider-discover-models"
                >
                  <Icon name="refresh" />
                  {discoveringModels() ? t("provider.form.discover.running") : t("provider.form.discover.button")}
                </Button>
              </div>
              <TextField.Description class="provider-form-hint">{t("provider.form.models_hint")}</TextField.Description>
              <AutoGrowTextarea
                disabled={saving()}
                class="provider-models-textarea"
                aria-labelledby={modelsLabelID}
                rows={4}
                placeholder={"gpt-5.4-mini\nqwen3-next:80b"}
                value={formModels()}
                onInput={(e) => {
                  invalidateDiscovery()
                  setFormModels(e.currentTarget.value)
                }}
              />
            </TextField.Root>

            <Show when={discoveredModelCount() !== null}>
              <Feedback tone="success">{tc("provider.form.discover.success", discoveredModelCount()!)}</Feedback>
            </Show>

            <Show when={formError()}>{(messages) => <ProviderMessages messages={messages()} />}</Show>

            <div class="dialog-actions compact provider-form-actions">
              <Button type="button" variant="outline" size="md" tone="neutral" disabled={saving()} onClick={() => closeProviderForm(true)}>
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="solid"
                size="md"
                tone="accent"
                onClick={handleSave}
                disabled={saving() || !formProviderId() || !formApiValidation().ok}
              >
                {saving() ? t("common.saving") : editing() ? t("provider.form.update") : t("provider.form.add")}
              </Button>
            </div>
          </div>
        </Show>
        <Show when={catalogEntries().size > 0 && providerScope()} keyed>
          <SettingsDetailSection
            class="provider-flat-section provider-catalog-section"
            title={t("provider.section.catalog")}
            description={t("provider.catalog.hint")}
          >
            <div class="provider-flat-list">
              <For each={[...catalogEntries().keys()]}>
                {(providerID) => (
                  <Show when={catalogEntries().get(providerID)}>
                    {(provider) => (
                      <SettingsRow
                        class="provider-settings-row provider-catalog-row"
                        data-testid={`provider-catalog-row-${providerID}`}
                        customContent
                        interactive
                      >
                        <div class="provider-row-main">
                          <span
                            class="provider-row-mark"
                            data-tone={providerStatusTone(provider().status?.tone)}
                            aria-hidden="true"
                          >
                            {(provider().name || providerID).slice(0, 1).toUpperCase()}
                          </span>
                          <div class="provider-row-copy">
                            <div class="provider-row-title-line">
                              <strong class="provider-row-title">{provider().name}</strong>
                              <span class="provider-row-id">{providerID}</span>
                              <Show when={provider().status}>
                                {(status) => (
                                  <Badge class="provider-auth-status" size="sm" tone={providerStatusTone(status().tone)}>
                                    {provider().statusText}
                                  </Badge>
                                )}
                              </Show>
                            </div>
                          </div>
                        </div>
                        <div class="provider-row-summary">
                          <span class="provider-model-count">{provider().modelCountText}</span>
                        </div>
                        <div class="provider-row-actions">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            tone="neutral"
                            data-provider-search-action
                            data-ui="provider-catalog-configure"
                            data-testid={`provider-catalog-configure-${providerID}`}
                            aria-expanded={expandedCatalogProviderID() === providerID}
                            aria-label={t(
                              expandedCatalogProviderID() === providerID
                                ? "provider.action.collapse_named"
                                : "provider.action.configure_named",
                              { name: provider().name },
                            )}
                            aria-keyshortcuts="ArrowUp ArrowDown PageUp PageDown Escape"
                            onKeyDown={providerNavigation.handleResultKeyDown}
                            title={
                              expandedCatalogProviderID() === providerID
                                ? t("provider.action.collapse")
                                : t("provider.action.configure")
                            }
                            onClick={() => setExpandedCatalogProviderID((current) => (current === providerID ? "" : providerID))}
                          >
                            <Icon name={expandedCatalogProviderID() === providerID ? "chevron-down" : "chevron"} size="compact" />
                            {expandedCatalogProviderID() === providerID
                              ? t("provider.action.collapse")
                              : t("provider.action.configure")}
                          </Button>
                        </div>
                        <Show when={expandedCatalogProviderID() === providerID}>
                          <div class="provider-row-key">
                            <Show
                              when={
                                provider().authMethods > 0 ||
                                providerConnected(providerID) ||
                                providerApiKeyConfigured(providerID) === true
                              }
                            >
                              <div class="provider-catalog-auth-actions">
                                <Show when={provider().authMethods > 0}>
                                  <Button
                                    type="button"
                                    class="provider-catalog-connect"
                                    variant="outline"
                                    size="md"
                                    tone="neutral"
                                    onClick={() => void handleAuth(providerID)}
                                    disabled={authing().has(providerID)}
                                    title={t("llm.auth_connect_title")}
                                    data-testid={`provider-auth-${providerID}`}
                                  >
                                    {authing().has(providerID) ? t("common.loading") : t("llm.auth_connect")}
                                  </Button>
                                </Show>
                                <Show
                                  when={
                                    providerConnected(providerID) || providerApiKeyConfigured(providerID) === true
                                  }
                                >
                                  <ArmedConfirmButton
                                    type="button"
                                    variant="outline"
                                    size="md"
                                    tone="danger"
                                    label={t("llm.auth_disconnect_title")}
                                    armedDescription={t("llm.auth_disconnect_armed", { name: provider().name })}
                                    onConfirm={() => void handleDisconnect(providerID)}
                                    disabled={disconnecting().has(providerID)}
                                    data-testid={`provider-disconnect-${providerID}`}
                                    confirmChildren={<span>{t("llm.auth_disconnect")}</span>}
                                  >
                                    {disconnecting().has(providerID) ? t("common.loading") : t("llm.auth_disconnect")}
                                  </ArmedConfirmButton>
                                </Show>
                              </div>
                            </Show>
                            <ApiKeyEditor providerId={providerID} />
                          </div>
                        </Show>
                      </SettingsRow>
                    )}
                  </Show>
                )}
              </For>
            </div>
          </SettingsDetailSection>
        </Show>
      </SettingsGroup>
    </SettingsPanel>
  )
}
