import { sortReasoningVariants } from "./reasoning-effort"
// This module reads provider state from appStore; it does NOT write to appStore
// directly — callers are responsible for store mutations after API calls.

import { appStore } from "../store/app"
import type { ProviderListResponse, ProviderAccountUsageCapability, ProviderAuthMethod, ProviderAuthResponse } from "@opencorvus-ai/sdk"
import { t } from "../utils/i18n"

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}
export type ProviderEntry = ProviderListResponse["all"][number]

export type AuthMethodItem = ProviderAuthMethod & { index: number }

export interface ProviderStatusInfo {
  tone: "" | "active" | "ready" | "warn" | "error"
  label: string
  detail: string
}
// ── Provider catalog helpers ──

/** Find a provider entry by ID from the current catalog. */
export function providerEntry(providerID: string): ProviderEntry | undefined {
  return (appStore.providerCatalog?.all ?? []).find((item) => item.id === providerID)
}

export const GOOGLE_AI_PLAN = "google-ai-plan"

/** Return the display name for a provider, falling back to its ID. */
export function providerLabel(providerID: string): string {
  if (providerID === GOOGLE_AI_PLAN) return t("provider.google_ai_plan.name")
  return providerEntry(providerID)?.name || providerID
}

/** Return true if the given provider is in the connected list. */
export function providerConnected(providerID: string): boolean {
  return Array.isArray(appStore.providerCatalog?.connected) && appStore.providerCatalog.connected.includes(providerID)
}

function providerCatalogUnavailable(): boolean {
  return appStore.providerLoadIssues.some((issue) => issue.resource === "catalog")
}

/** Current API-key configuration evidence is independent of runnable models. */
export function providerApiKeyConfigured(providerID: string): boolean | undefined {
  if (providerCatalogUnavailable()) return undefined
  const configured = providerEntry(providerID)?.apiKeyConfigured
  return typeof configured === "boolean" ? configured : undefined
}

/** Resolve the server-published account-usage capability for one Provider. */
export function providerAccountUsageCapability(providerID: string): ProviderAccountUsageCapability | undefined {
  const capabilities = appStore.providerCatalog?.accountUsage
  if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)) return undefined
  const capability = capabilities[providerID]
  return capability === "monetary_balance" || capability === "rate_limits" ? capability : undefined
}

export function authText(value: unknown): value is string {
  return typeof value === "string" && !!value.trim()
}

export function decodeProviderAuth(raw: unknown): ProviderAuthResponse {
  if (!record(raw)) throw new TypeError("Invalid provider auth response")
  return Object.fromEntries(Object.entries(raw).map(([id, methods]) => {
    if (!authText(id) || !Array.isArray(methods)) throw new TypeError("Invalid provider auth method list")
    return [id, methods.map((item: unknown): ProviderAuthMethod => {
      if (!record(item) || !authText(item.label) ||
          (item.type !== "oauth" && item.type !== "api" && item.type !== "external") ||
          (item.id !== undefined && !authText(item.id)) ||
          (item.preferred !== undefined && typeof item.preferred !== "boolean"))
        throw new TypeError(`Invalid provider auth method for ${id}`)
      return {
        type: item.type, label: item.label,
        ...(typeof item.id === "string" && { id: item.id }),
        ...(typeof item.preferred === "boolean" && { preferred: item.preferred }),
      }
    })]
  }))
}

export function providerAuthMethods(providerID: string): AuthMethodItem[] {
  const auth = appStore.providerAuth
  if (!auth || !Object.hasOwn(auth, providerID)) return []
  return auth[providerID].map((method, index) => ({ ...method, index }))
}

/**
 * Return the OAuth method selected by the upstream declaration order.
 * An explicit preferred marker overrides that order when a provider supplies one.
 * Returns null if no OAuth methods exist.
 */
export function providerPreferredOauthMethod(providerID: string): AuthMethodItem | null {
  const methods = providerAuthMethods(providerID).filter((m) => m.type === "oauth")
  if (methods.length === 0) return null
  if (methods.length === 1) return methods.at(0)!
  const preferred = methods.filter((m) => m.preferred)
  if (preferred.length === 1) return preferred[0]!
  if (preferred.length > 1) {
    throw new Error(`${providerLabel(providerID)} has multiple preferred OAuth auth methods`)
  }
  return methods.at(0)!
}

/**
 * Compute the current status info for a provider.
 */
export function providerState(providerID: string): ProviderStatusInfo {
  const item = providerEntry(providerID)
  const connected = providerConnected(providerID)
  const authMethods = providerAuthMethods(providerID)
  const apiKeyConfigured = providerApiKeyConfigured(providerID)

  const unknownKey: ProviderStatusInfo = {
    tone: "warn",
    label: t("llm.status.api_key_unknown"),
    detail: t("llm.detail.api_key_unknown"),
  }
  if (providerCatalogUnavailable()) return unknownKey

  if (connected) {
    return {
      tone: "active",
      label: t("llm.status.connected"),
      detail: t("llm.detail.connected"),
    }
  }
  if (apiKeyConfigured === true) {
    return {
      tone: "ready",
      label: t("llm.status.configured"),
      detail: t("llm.detail.configured"),
    }
  }
  if (apiKeyConfigured === undefined) return unknownKey
  if (authMethods.length > 0) {
    return {
      tone: "warn",
      label: t("llm.status.auth_required"),
      detail: t("llm.detail.auth_methods", { value: authMethods.length }),
    }
  }
  if ((item?.env?.length ?? 0) > 0) {
    return {
      tone: "warn",
      label: t("llm.status.needs_api_key"),
      detail: t("llm.detail.needs_api_key", { names: item!.env!.join(", ") }),
    }
  }
  return {
    tone: "",
    label: t("llm.status.available"),
    detail: t("llm.detail.available"),
  }
}

// ── Provider selection data helpers ──
// Pure data logic for provider/model picker components.

export interface SortedProvider extends ProviderEntry {
  stateLabel: string
}

export interface ConnectedModelOption {
  value: string
  providerID: string
  providerLabel: string
  modelID: string
  modelLabel: string
  variants: string[]
}

/**
 * Return the sorted provider list (connected first, then alphabetical).
 */
function orderedProviders(catalog: ProviderListResponse | null | undefined): ProviderEntry[] {
  const all: ProviderEntry[] = Array.isArray(catalog?.all) ? [...catalog.all] : []
  const connected: string[] = catalog?.connected ?? []

  all.sort((a, b) => {
    const ac = connected.includes(a.id) ? 0 : 1
    const bc = connected.includes(b.id) ? 0 : 1
    if (ac !== bc) return ac - bc
    return (a.name ?? a.id).localeCompare(b.name ?? b.id)
  })

  return all
}

export function sortedProviders(): SortedProvider[] {
  return orderedProviders(appStore.providerCatalog).map((item) => ({
    ...item,
    stateLabel: providerState(item.id).label,
  }))
}

/**
 * Return the sorted model list for a given provider.
 */
export function modelsForProvider(providerID: string): string[] {
  const catalog = appStore.providerCatalog
  const provider = (catalog?.all ?? []).find((p) => p.id === providerID)
  return Object.keys(provider?.models ?? {}).sort((a, b) => a.localeCompare(b))
}

/** Return connected project models with their canonical provider variants. */
export function connectedModelOptions(catalog = appStore.providerCatalog): ConnectedModelOption[] {
  return orderedProviders(catalog)
    .filter((provider) => catalog?.connected.includes(provider.id))
    .flatMap((provider) =>
      Object.entries(provider.models ?? {})
        .map(([key, rawModel]) => {
          const model: Partial<ProviderEntry["models"][string]> = record(rawModel) ? rawModel : {}
          const modelID = typeof model.id === "string" && model.id ? model.id : key
          const modelLabel = typeof model.name === "string" && model.name ? model.name : modelID
          const variants = record(model.variants) ? sortReasoningVariants(Object.keys(model.variants)) : []
          return {
            value: `${provider.id}/${modelID}`,
            providerID: provider.id,
            providerLabel: provider.name || provider.id,
            modelID,
            modelLabel,
            variants,
          }
        })
        .sort((left, right) => left.modelLabel.localeCompare(right.modelLabel)),
    )
}
