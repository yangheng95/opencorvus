import type { Accessor, Setter } from "solid-js"
import { formatNumber, t, tc } from "../../../utils/i18n"
import { appStore, type ProviderLoadIssue } from "../../../store/app"
import { ApiError } from "../../../services/api"
import type { ProviderSaveIssue } from "../../../services/provider-save"
import type { validateProviderFormApi } from "../../../services/provider-form"
import {
  modelsForProvider,
  providerAuthMethods,
  providerApiKeyConfigured,
  providerConnected,
  providerEntry,
  providerState,
  readProviderTestResult,
  type ProviderTestResult,
} from "../../../services/llm"
import type { BadgeTone } from "../../ui/Badge"
import { formatErrorDetails } from "../../../utils/error-details"
import type { ProviderDiscoveryItem } from "../../../services/provider-discovery"

export interface ProviderFeedback {
  key: string
  vars?: Record<string, string>
  details?: string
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

export function protocolDisplayLabel(npm: string | undefined): string {
  const value = typeof npm === "string" ? npm.trim() : ""
  if (!value || value === "@ai-sdk/openai-compatible") return t("provider.form.protocol.openai_compatible")
  if (value === "@ai-sdk/anthropic") return t("provider.form.protocol.anthropic")
  if (value === "@ai-sdk/openai") return t("provider.form.protocol.openai")
  if (value === "@ai-sdk/google") return t("provider.form.protocol.google")
  return value
}

export interface AuthMutationResult {
  ok: true
  issues: Array<{ phase?: string; providerID?: string; message: string }>
}

export type ProviderTestObservation = { kind: "result"; result: ProviderTestResult } | { kind: "error"; error: unknown }

export function connectionResult(observation: ProviderTestObservation): ProviderTestResult | undefined {
  return observation.kind === "result"
    ? observation.result
    : observation.error instanceof ApiError
      ? readProviderTestResult(observation.error.body)
      : undefined
}

export function connectionSummary(observation: ProviderTestObservation): string {
  const result = connectionResult(observation)
  return result?.ok
    ? "provider.test.success"
    : result?.code === "no_models"
      ? "provider.test.no_models"
      : "provider.test.failed"
}

export function connectionDetails(observation: ProviderTestObservation): string {
  if (observation.kind === "error") return formatErrorDetails(observation.error)
  const result = observation.result
  const identity = [result.providerID, result.modelID].filter(Boolean).join("/")
  return [identity, result.ok ? "" : result.message, result.output].filter(Boolean).join("\n")
}

const VISIBLE_MODEL_SUMMARY_LIMIT = 8

export interface ProvidersController {
  refs: {
    providerSearchInput?: HTMLInputElement
    providerForm?: HTMLDivElement
    providerFormApiInput?: HTMLInputElement
  }
  saving: Accessor<boolean>
  editing: Accessor<string | null>
  showAdd: Accessor<boolean>
  testing: Accessor<ReadonlySet<string>>
  testResults: Accessor<ReadonlyMap<string, ProviderTestObservation>>
  authing: Accessor<ReadonlySet<string>>
  disconnecting: Accessor<ReadonlySet<string>>
  savingKey: Accessor<ReadonlySet<string>>
  deletingProviders: Accessor<ReadonlySet<string>>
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
  loadingProviderInfo: Accessor<boolean>
  providerInfoRetry: Accessor<{ trigger: HTMLButtonElement } | undefined>
  providerInfoBusy: Accessor<boolean>
  providerInfoIssues: Accessor<ProviderLoadIssue[]>
  providerInfoFeedbackVisible: Accessor<boolean>
  providerScope: Accessor<readonly [string, number, number]>
  handleRefreshCatalog: () => Promise<void>
  retryProviderInfo: (trigger: HTMLButtonElement) => Promise<void>
  handleRefreshModels: () => Promise<void>
  handleTest: (providerId: string) => Promise<void>
  handleAuth: (providerId: string) => Promise<void>
  handleDisconnect: (providerId: string) => Promise<void>

  formId: Accessor<string>
  formName: Accessor<string>
  formApi: Accessor<string>
  formNpm: Accessor<string>
  formEnvKey: Accessor<string>
  formApiKey: Accessor<string>
  formModels: Accessor<string>
  edit: {
    id: (value: string) => void
    name: (value: string) => void
    api: (value: string) => void
    npm: (value: string) => void
    envKey: (value: string) => void
    apiKey: (value: string) => void
    models: (value: string) => void
  }
  formApiValidation: Accessor<ReturnType<typeof validateProviderFormApi>>
  apiInvalid: Accessor<boolean>
  startAdd: (trigger: HTMLButtonElement) => void
  startEdit: (id: string, trigger: HTMLButtonElement) => void
  formProviderId: () => string
  handleDiscoverModels: () => Promise<void>
  handleSave: () => Promise<void>
  apiKeyPlaceholder: (id?: string) => string
  apiKeyInput: (id: string) => string
  setApiKeyInput: (id: string, value: string) => void
  handleSaveApiKey: (providerId: string) => Promise<void>
  handleDelete: (id: string) => Promise<void>
  closeProviderForm: (restoreFocus?: boolean) => void

  providerEntries: Accessor<ReadonlyMap<string, ReturnType<typeof customProviderEntries>[number]>>
  catalogEntries: Accessor<ReadonlyMap<string, ReturnType<typeof catalogProviderEntries>[number]>>
  filteredDiscoveryItems: Accessor<ProviderDiscoveryItem[]>
  totalProviderCount: Accessor<number>
  visibleProviderCount: Accessor<number>
  hasProviderSearch: Accessor<boolean>
  configuredProviderCount: Accessor<number>
  catalogProviderCount: Accessor<number>
  catalogAvailable: Accessor<boolean>
  configuredUnavailable: Accessor<boolean>
}

export function providerConfigs(): Record<string, any> {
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

export function configProviders(): Record<string, CustomProvider> {
  const out: Record<string, CustomProvider> = {}
  const disabled = disabledProviderIds()
  for (const [id, value] of Object.entries(providerConfigs())) {
    if (disabled.has(id)) continue
    if (isCustomProviderConfig(value)) out[id] = value
  }
  return out
}

export function catalogProviders(): any[] {
  const cat = appStore.providerCatalog as any
  return Array.isArray(cat?.all) ? cat.all : []
}

function modelListIssue(providerID: string): boolean {
  return appStore.providerLoadIssues.some(
    (issue) =>
      issue.resource === "catalog" ||
      (issue.resource === "provider" && (!issue.providerID || issue.providerID === providerID)),
  )
}

export function customProviderEntries(configuredProviderIDs: ReadonlySet<string>) {
  return Object.entries(configProviders()).map(([id, provider]) => {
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
    const modelOverflowText = modelIds.length > VISIBLE_MODEL_SUMMARY_LIMIT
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
      configurationText: configuredProviderIDs.has(id) ? t("llm.status.configured") : "",
      canAuthenticate,
      canDisconnect,
      status,
      statusText,
    }
  })
}

export function catalogProviderEntries(configuredProviderIDs: ReadonlySet<string>) {
  const custom = new Set(Object.keys(configProviders()))
  return catalogProviders()
    .filter((p: any) => p && typeof p.id === "string" && !custom.has(p.id))
    .map((p: any) => {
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
