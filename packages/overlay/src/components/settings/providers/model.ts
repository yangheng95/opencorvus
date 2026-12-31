import type { ProviderConfig, ProviderListResponse } from "@opencorvus-ai/sdk"
import type { Accessor, Setter } from "solid-js"
import { formatNumber, t, tc } from "../../../utils/i18n"
import { appStore, type ProviderLoadIssue } from "../../../store/app"
import { ApiError } from "../../../services/api"
import type { ProviderSaveIssue } from "../../../services/provider-save"
import { DEFAULT_CUSTOM_PROVIDER_PROTOCOL, type LanguageProtocol } from "../../../services/provider-form"
import type { createProviderFields } from "./fields"
import {
  GOOGLE_AI_PLAN,
  modelsForProvider,
  providerAuthMethods,
  providerApiKeyConfigured,
  providerConnected,
  providerEntry,
  providerLabel,
  providerState,
  providerTestMessages,
  readProviderTestResult,
  type ProviderStatusInfo,
  type ProviderTestResult,
} from "../../../services/llm"
import type { BadgeTone } from "../../ui/Badge"
import { formatErrorDetails } from "../../../utils/error-details"
import { discoveryAuthMethodLabel, type ProviderDiscoveryItem } from "../../../services/provider-discovery"

export interface ProviderFeedback {
  key: string
  vars?: Record<string, string>
  details?: string
  action?: {
    labelKey: string
    testID?: string
    onClick: () => void
  }
}

export function formatRelative(ms: number, now: number): string {
  const diff = now - ms
  if (diff < 60_000) return t("provider.refresh.just_now")
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) return t("provider.refresh.minutes_ago", { n: formatNumber(mins) })
  const hours = Math.floor(mins / 60)
  return t("provider.refresh.hours_ago", { n: formatNumber(hours) })
}

export function feedback(key: string, details?: string, vars?: Record<string, string>): ProviderFeedback[] {
  return [{ key, vars, details }]
}

/**
 * Resolve structured provider-deletion failures (such as active/paused
 * Scheduled Automation dependencies) into localized actionable feedback while
 * keeping raw technical diagnostics behind Details.
 */
export function providerDeleteErrorFeedback(
  id: string,
  error: unknown,
  openScheduledTasks?: () => void,
): ProviderFeedback[] {
  const details = formatErrorDetails(error)
  if (error instanceof ApiError && error.body && typeof error.body === "object" && !Array.isArray(error.body)) {
    const body = error.body as Record<string, unknown>
    if (body.name === "ProviderInUseByAutomationError") {
      const data = body.data && typeof body.data === "object" && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : undefined
      const automationIDs = Array.isArray(data?.automationIDs)
        ? data.automationIDs.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : []
      const automations = automationIDs.length > 0 ? automationIDs.join(", ") : "—"
      return [
        {
          key: "provider.form.error.delete_in_use_by_automation",
          vars: { id, automations },
          details,
          ...(openScheduledTasks
            ? {
                action: {
                  labelKey: "provider.form.action.open_scheduled_tasks",
                  testID: "provider-error-open-scheduled-tasks",
                  onClick: openScheduledTasks,
                },
              }
            : {}),
        },
      ]
    }
  }
  return feedback("provider.form.error.delete_failed", details, { id })
}

export function describeProviderIssue(issue: ProviderSaveIssue): string {
  const owner = [issue.providerID, issue.stage, issue.resource, issue.phase].filter(Boolean).join(" · ")
  return owner ? `${owner}: ${issue.message}` : issue.message
}

export function providerStatusTone(tone: string | undefined): BadgeTone {
  if (tone === "active" || tone === "ready") return "ok"
  if (tone === "error") return "bad"
  if (tone === "warn") return "warn"
  return "neutral"
}

type CustomProvider = ProviderConfig & (Required<Pick<ProviderConfig, "api">> | Required<Pick<ProviderConfig, "models">>)

export function protocolDisplayLabel(protocol: LanguageProtocol): string {
  return t(`provider.form.protocol.${protocol}`)
}

/** Use the server's resolved protocol for an implicit declaration, excluding explicit model overrides. */
export function providerDefaultProtocol(id: string, provider: ProviderConfig): LanguageProtocol {
  if (provider.protocol) return provider.protocol
  const protocols = new Set(
    Object.entries(providerEntry(id)?.models ?? {})
      .filter(([modelID]) => !provider.models?.[modelID]?.provider?.protocol)
      .map(([, model]) => model.api.protocol),
  )
  return protocols.size === 1 ? [...protocols][0] : DEFAULT_CUSTOM_PROVIDER_PROTOCOL
}

export interface AuthMutationResult {
  ok: true
  issues: Array<{ phase?: string; providerID?: string; message: string }>
}

export type ProviderTestObservation = { targetModelID?: string } & (
  { kind: "result"; result: ProviderTestResult } | { kind: "error"; error: unknown }
)

export function connectionResult(observation: ProviderTestObservation): ProviderTestResult | undefined {
  return observation.kind === "result"
    ? observation.result
    : observation.error instanceof ApiError
      ? readProviderTestResult(observation.error.body)
      : undefined
}

export function connectionSummary(observation: ProviderTestObservation): string {
  const result = connectionResult(observation)
  return providerTestMessages[result?.code] ?? "provider.test.failed"
}

export function connectionDetails(observation: ProviderTestObservation): string {
  if (observation.kind === "error") return formatErrorDetails(observation.error)
  const result = observation.result
  const identity = [result.providerID, result.modelID].filter(Boolean).join("/")
  return [identity, result.ok ? "" : result.message, result.output].filter(Boolean).join("\n")
}

const VISIBLE_MODEL_SUMMARY_LIMIT = 8

type ProviderFields = ReturnType<typeof createProviderFields>["fields"]

export interface ProvidersController extends ProviderFields {
  refs: {
    providerSearchInput?: HTMLInputElement
    providerForm?: HTMLDivElement
    providerFormApiInput?: HTMLInputElement
    providerDiscoveryFeedback?: HTMLDivElement
  }
  saving: Accessor<boolean>
  editing: Accessor<string | null>
  showAdd: Accessor<boolean>
  testing: Accessor<ReadonlyMap<string, string | undefined>>
  testResults: Accessor<ReadonlyMap<string, ProviderTestObservation>>
  authing: Accessor<ReadonlySet<string>>
  disconnecting: Accessor<ReadonlySet<string>>
  savingKey: Accessor<ReadonlySet<string>>
  deletingProviders: Accessor<ReadonlySet<string>>
  allowingProviders: Accessor<ReadonlySet<string>>
  formError: Accessor<ProviderFeedback[] | null>
  refreshingProviders: Accessor<boolean>
  refreshingModels: Accessor<boolean>
  lastProvidersRefreshedAt: Accessor<number | null>
  lastModelsRefreshedAt: Accessor<number | null>
  providerRefreshError: Accessor<ProviderFeedback[] | null>
  modelRefreshError: Accessor<ProviderFeedback[] | null>
  providerSearch: Accessor<string>
  setProviderSearch: Setter<string>
  expandedCatalogProviderID: Accessor<string>
  setExpandedCatalogProviderID: Setter<string>
  discoveringModels: Accessor<boolean>
  discoveredModelCount: Accessor<number | null>
  discoveryError: Accessor<ProviderFeedback[] | null>
  loadingProviderInfo: Accessor<boolean>
  providerInfoRetry: Accessor<{ trigger: HTMLButtonElement } | undefined>
  providerInfoBusy: Accessor<boolean>
  providerInfoIssues: Accessor<ProviderLoadIssue[]>
  providerInfoFeedbackVisible: Accessor<boolean>
  providerScope: Accessor<readonly [string, number, number]>
  handleRefreshCatalog: () => Promise<void>
  retryProviderInfo: (trigger: HTMLButtonElement) => Promise<void>
  handleRefreshModels: () => Promise<void>
  handleTest: (providerId: string, modelID?: string) => Promise<void>
  handleAuth: (providerId: string) => Promise<void>
  handleDisconnect: (providerId: string) => Promise<void>
  providerMutationBusy: (id: string) => boolean

  startAdd: (trigger: HTMLButtonElement) => void
  startEdit: (id: string, trigger: HTMLButtonElement) => void
  formProviderId: () => string
  handleDiscoverModels: () => Promise<void>
  handleSave: () => Promise<void>
  apiKeyPlaceholder: (id?: string) => string
  apiKeyInput: (id: string) => string
  setApiKeyInput: (id: string, value: string) => void
  handleSaveApiKey: (providerId: string) => Promise<void>
  handleAllowProvider: (providerId: string) => Promise<void>
  handleDelete: (id: string) => Promise<void>
  closeProviderForm: (restoreFocus?: boolean) => void

  providerEntries: Accessor<ReadonlyMap<string, ReturnType<typeof customProviderEntries>[number]>>
  catalogEntries: Accessor<ReadonlyMap<string, ReturnType<typeof catalogProviderEntries>[number]>>
  filteredDiscoveryItems: Accessor<ProviderDiscoveryItem[]>
  totalDiscoveryCount: Accessor<number>
  totalProviderCount: Accessor<number>
  visibleProviderCount: Accessor<number>
  hasProviderSearch: Accessor<boolean>
  configuredProviderCount: Accessor<number>
  catalogProviderCount: Accessor<number>
  catalogAvailable: Accessor<boolean>
  configuredUnavailable: Accessor<boolean>
}

export function providerConfigs(): Record<string, ProviderConfig> {
  const cfg = appStore.config
  const p = cfg?.provider
  if (!p || typeof p !== "object" || Array.isArray(p)) return {}
  return p
}

function isCustomProviderConfig(value: ProviderConfig): value is CustomProvider {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (typeof value.api === "string" ||
      (value.models && typeof value.models === "object" && !Array.isArray(value.models)))
  )
}

export type ProviderPolicyExclusion =
  | { kind: "disabled_list" }
  | { kind: "allowlist"; allowedProviders: string[] }

export function providerPolicyExclusion(
  providerID: string,
  config: { disabled_providers?: unknown; enabled_providers?: unknown } | null | undefined = appStore.config,
): ProviderPolicyExclusion | null {
  if (!config || typeof config !== "object") return null
  if (Array.isArray(config.disabled_providers) && config.disabled_providers.includes(providerID)) {
    return { kind: "disabled_list" }
  }
  if (Array.isArray(config.enabled_providers)) {
    const allowed = config.enabled_providers.filter((id): id is string => typeof id === "string")
    if (!allowed.includes(providerID)) {
      return { kind: "allowlist", allowedProviders: allowed }
    }
  }
  return null
}

export function configProviders(): Record<string, CustomProvider> {
  const out: Record<string, CustomProvider> = {}
  for (const [id, value] of Object.entries(providerConfigs())) {
    if (isCustomProviderConfig(value)) out[id] = value
  }
  return out
}

export function catalogProviders(): ProviderListResponse["all"] {
  const cat = appStore.providerCatalog
  return Array.isArray(cat?.all) ? cat.all : []
}

function modelListIssue(providerID: string): boolean {
  return appStore.providerLoadIssues.some(
    (issue) =>
      issue.resource === "catalog" ||
      (issue.resource === "provider" && (!issue.providerID || issue.providerID === providerID)),
  )
}

/** A partial unscoped catalog warning must not hide models already validated in
 * the current provider response; only missing entries or provider-scoped errors
 * mark a provider's model list unavailable. */
export function hasKnownCustomProviderModels(
  entry: ProviderListResponse["all"][number] | undefined,
  providerID: string,
  issues: readonly { resource: string; providerID?: string }[],
): boolean {
  if (!entry || typeof entry.models !== "object" || entry.models === null) return false
  return !issues.some((issue) => issue.resource === "provider" && issue.providerID === providerID)
}

export function providerModelSearchTerms(providerID: string): string[] {
  const models = providerEntry(providerID)?.models
  if (!models || typeof models !== "object") return []
  const terms: string[] = []
  for (const [modelID, model] of Object.entries(models)) {
    terms.push(modelID)
    if (typeof model?.name === "string" && model.name.trim() && model.name !== modelID) {
      terms.push(model.name)
    }
  }
  return terms
}

export function customProviderEntries(configuredProviderIDs: ReadonlySet<string>) {
  return Object.entries(configProviders()).map(([id, provider]) => {
    const entry = providerEntry(id)
    const modelIssue = modelListIssue(id)
    const policyExclusion = providerPolicyExclusion(id)
    const configuredModelIds =
      provider.models && typeof provider.models === "object" && !Array.isArray(provider.models)
        ? Object.keys(provider.models)
        : []
    const modelsKnown = hasKnownCustomProviderModels(entry, id, appStore.providerLoadIssues)
    const modelIds = modelsKnown ? modelsForProvider(id) : policyExclusion ? configuredModelIds : []
    const canAuthenticate = providerAuthMethods(id).length > 0
    const canDisconnect =
      providerApiKeyConfigured(id) === true ||
      ((canAuthenticate || id === GOOGLE_AI_PLAN) && providerConnected(id))
    const status = providerState(id)
    const statusText = status
      ? status.label === status.detail
        ? status.label
        : `${status.label}: ${status.detail}`
      : ""
    const protocolLabel = protocolDisplayLabel(providerDefaultProtocol(id, provider))
    const modelOverflowText = modelIds.length > VISIBLE_MODEL_SUMMARY_LIMIT
      ? t("provider.models.more", { count: formatNumber(modelIds.length - VISIBLE_MODEL_SUMMARY_LIMIT) })
      : ""
    return {
      id,
      provider,
      name: provider.name || (id === GOOGLE_AI_PLAN ? providerLabel(id) : id),
      protocolLabel,
      envText: provider.env?.join(", ") || "",
      modelIds,
      modelSearchTerms: modelsKnown ? providerModelSearchTerms(id) : policyExclusion ? configuredModelIds : [],
      modelCountText: modelsKnown || policyExclusion ? tc("provider.models.count", modelIds.length) : "—",
      modelSummaryText:
        modelsKnown || policyExclusion
          ? modelIds.slice(0, VISIBLE_MODEL_SUMMARY_LIMIT).join(", ")
          : t(
              modelIssue
                ? "provider.models.unavailable"
                : appStore.providerCatalog
                  ? "provider.models.catalog_entry_missing"
                  : "common.loading",
            ),
      modelOverflowText,
      configurationText: configuredProviderIDs.has(id) ? t("llm.status.configured") : "",
      canAuthenticate,
      canDisconnect,
      policyExclusion,
      status,
      statusText,
    }
  })
}

export function isProviderRowActionLocked(input: {
  providerID: string
  saving: boolean
  formProviderID: string
  deleting: boolean
  authing: boolean
  disconnecting: boolean
  savingKey: boolean
}): boolean {
  return (
    input.deleting ||
    input.authing ||
    input.disconnecting ||
    input.savingKey ||
    (input.saving && input.formProviderID === input.providerID)
  )
}

export function canUseDiscoveredModel(input: {
  busy: boolean
  displayTone: BadgeTone
}): boolean {
  return !input.busy && input.displayTone !== "bad"
}

export function catalogProviderEntries(
  configuredProviderIDs: ReadonlySet<string>,
  deletingProviderIDs?: ReadonlySet<string>,
) {
  const custom = new Set(Object.keys(configProviders()))
  return catalogProviders()
    .filter((p) => p && typeof p.id === "string" && !custom.has(p.id) && !deletingProviderIDs?.has(p.id))
    .map((p) => {
      const modelsKnown = !modelListIssue(p.id)
      const modelCount = modelsKnown ? modelsForProvider(p.id).length : 0
      const providerStatus = providerState(p.id)
      const configured = configuredProviderIDs.has(p.id)
      const configurationText = configured ? t("llm.status.configured") : ""
      const status = providerStatus.tone === "active"
        ? providerStatus
        : configured
          ? { tone: "neutral", label: configurationText, detail: configurationText }
          : null
      return {
        id: p.id,
        name: p.id === GOOGLE_AI_PLAN ? providerLabel(p.id) : p.name || p.id,
        modelSearchTerms: modelsKnown ? providerModelSearchTerms(p.id) : [],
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
}

export function customProviderDisplayStatus(
  rawStatus: ProviderStatusInfo | null | undefined,
  observation?: ProviderTestObservation,
  policyExclusion?: ProviderPolicyExclusion | null,
  translate: typeof t = t,
): { tone: BadgeTone; label: string } | null {
  if (policyExclusion) {
    return { tone: "neutral", label: translate("channel.status.disabled") }
  }
  if (observation && !observation.targetModelID) {
    const result = connectionResult(observation)
    if (result?.code === "provider_disabled") {
      return { tone: "neutral", label: translate("channel.status.disabled") }
    }
    if (observation.kind === "error" || result?.ok === false) {
      return { tone: "bad", label: translate("provider.test.failed") }
    }
    if (result?.ok === true) {
      return { tone: "ok", label: translate("llm.status.verified") }
    }
  }
  if (!rawStatus) return null
  if (rawStatus.tone === "active" || rawStatus.tone === "ready") {
    return { tone: "neutral", label: translate("llm.status.configured_untested") }
  }
  return {
    tone: providerStatusTone(rawStatus.tone),
    label: rawStatus.label === rawStatus.detail ? rawStatus.label : `${rawStatus.label}: ${rawStatus.detail}`,
  }
}

export function discoveryBadgeTone(status: ProviderDiscoveryItem["status"]): BadgeTone {
  if (status === "ready") return "ok"
  if (status === "activatable") return "accent"
  if (status === "auth_required") return "warn"
  return "neutral"
}
export function discoveryStatusText(status: ProviderDiscoveryItem["status"]): string {
  if (status === "ready") return t("discovery.status.ready")
  if (status === "activatable") return t("discovery.status.activatable")
  if (status === "auth_required") return t("discovery.status.auth_required")
  return t("discovery.status.installed_inactive")
}
export function discoveryModelCountText(item: ProviderDiscoveryItem): string {
  if (item.action.kind === "use_model") return tc("provider.models.count", item.action.modelCount)
  if (item.action.kind === "activate" && typeof item.action.modelCount === "number") {
    return tc("provider.models.count", item.action.modelCount)
  }
  return ""
}

export function providerDiscoverySearchTerms(
  item: ProviderDiscoveryItem,
  options?: {
    customStatusLabel?: string
    providerDisplayName?: string
    authLabel?: string
    modelSearchTerms?: readonly string[]
  },
): string[] {
  const statusLabel = options?.customStatusLabel || discoveryStatusText(item.status)
  const terms: Array<string | undefined> = [
    item.providerID,
    options?.providerDisplayName ?? item.providerName,
    item.providerName,
    item.sourceName,
    t("discovery.settings.source_label", { source: item.sourceName }),
    item.envVarName,
    item.detail,
    item.status,
    statusLabel,
    discoveryStatusText(item.status),
    discoveryModelCountText(item),
    discoveryAuthMethodLabel(item) ?? undefined,
    ...(options?.modelSearchTerms ?? []),
  ]
  if (item.action.kind === "use_model") {
    terms.push(
      item.action.defaultModelID,
      item.action.defaultModelName,
      t("discovery.action.use_model", { model: item.action.defaultModelName }),
    )
  } else if (item.action.kind === "activate") {
    terms.push(
      item.sourceKind === "local_runtime"
        ? t("discovery.action.connect_local")
        : t("discovery.action.activate"),
    )
  } else if (item.action.kind === "provider_auth") {
    terms.push(options?.authLabel || t("discovery.action.authenticate"))
  }
  return terms.filter((value): value is string => typeof value === "string" && value.trim().length > 0)
}
