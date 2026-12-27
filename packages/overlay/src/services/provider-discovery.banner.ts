import { GOOGLE_AI_PLAN } from "./llm"
import { t } from "../utils/i18n"

type ProviderDiscoveryStatus = "ready" | "activatable" | "auth_required" | "installed_inactive"

type ProviderDiscoverySourceKind =
  | "process_env"
  | "saved_auth"
  | "shell_env"
  | "windows_registry_env"
  | "external_cli"
  | "local_runtime"

type ProviderDiscoveryAction =
  | {
      kind: "use_model"
      defaultModelID: string
      defaultModelName: string
      modelCount: number
      sampleModels: string[]
    }
  | {
      kind: "activate"
      targetID: string
      credentialKind: "api_key" | "oauth" | "external" | "local"
      modelCount?: number
      sampleModels?: string[]
      hasCustomBaseURL?: boolean
    }
  | {
      kind: "provider_auth"
      methodIndex?: number
      methodType: "oauth" | "api" | "external"
      methodLabel: string
    }
  | {
      kind: "none"
    }

export interface ProviderDiscoveryItem {
  id: string
  fingerprint: string
  providerID: string
  providerName: string
  status: ProviderDiscoveryStatus
  sourceKind: ProviderDiscoverySourceKind
  sourceName: string
  envVarName?: string
  detail?: string
  dismissed: boolean
  action: ProviderDiscoveryAction
}

export interface ProviderDiscoveryReport {
  scannedAt: number
  scope: "project" | "global"
  items: ProviderDiscoveryItem[]
  issues: Array<{ phase: string; providerID?: string; modelID?: string; message: string }>
}

export interface ProviderDiscoveryActivationResult {
  ok: boolean
  providerID: string
  providerName: string
  connected: boolean
  modelCount: number
  defaultModelID?: string
  defaultModelName?: string
  sampleModels: string[]
  issues: Array<{ phase: string; providerID?: string; modelID?: string; message: string }>
}

export interface ProviderActivationReceipt {
  providerID: string
  providerName: string
  modelCount: number
  defaultModelID: string
  defaultModelName: string
  readyFingerprint?: string
}

export type BannerDiscoveryEntry =
  | {
      entryKind: "just_activated"
      key: string
      providerID: string
      providerName: string
      modelCount: number
      defaultModelID: string
      defaultModelName: string
      fingerprint?: string
    }
  | {
      entryKind: "discovered"
      key: string
      item: ProviderDiscoveryItem
    }

export interface SelectedBannerDiscoveryView {
  visible: BannerDiscoveryEntry[]
  allFingerprints: string[]
  totalCount: number
  overflowCount: number
}

export function discoveryAuthMethodLabel(item: Pick<ProviderDiscoveryItem, "providerID" | "action">): string {
  if (item.action.kind !== "provider_auth") return ""
  if (item.providerID === GOOGLE_AI_PLAN) return t("provider.google_ai_plan.hint")
  switch (item.action.methodType) {
    case "api":
      return t("discovery.auth_method.api")
    case "oauth":
      return t("discovery.auth_method.oauth")
    case "external":
      return t("discovery.auth_method.external")
  }
}

const DEFAULT_BANNER_VISIBLE_LIMIT = 3

/**
 * Pure deterministic projection of which discovery entries belong in the
 * non-blocking conversation banner (excluding inactive tools, already-dismissed
 * fingerprints, and providers already selected in the active Composer).
 */
export function selectBannerDiscoveryItems(input: {
  items: readonly ProviderDiscoveryItem[]
  receipts: ReadonlyMap<string, ProviderActivationReceipt>
  currentComposerModel: string
  maxVisible?: number
}): SelectedBannerDiscoveryView {
  const maxVisible = input.maxVisible ?? DEFAULT_BANNER_VISIBLE_LIMIT
  const currentModel = input.currentComposerModel.trim()
  const entries: BannerDiscoveryEntry[] = []
  const allFingerprints = new Set<string>()

  for (const receipt of input.receipts.values()) {
    const modelRef = `${receipt.providerID}/${receipt.defaultModelID}`
    if (!receipt.defaultModelID || currentModel === modelRef) continue
    if (receipt.readyFingerprint) allFingerprints.add(receipt.readyFingerprint)
    entries.push({
      entryKind: "just_activated",
      key: `receipt:${receipt.providerID}:${receipt.defaultModelID}`,
      providerID: receipt.providerID,
      providerName: receipt.providerName,
      modelCount: receipt.modelCount,
      defaultModelID: receipt.defaultModelID,
      defaultModelName: receipt.defaultModelName,
      ...(receipt.readyFingerprint ? { fingerprint: receipt.readyFingerprint } : {}),
    })
  }

  for (const item of input.items) {
    if (item.dismissed) continue
    if (input.receipts.has(item.providerID)) continue
    if (item.status === "installed_inactive") continue

    if (item.status === "ready") {
      if (currentModel.startsWith(`${item.providerID}/`)) continue
      // Saved credentials only prompt in the inline banner when no Composer model is selected yet;
      // process environment credentials prompt until dismissed or selected.
      if (item.sourceKind === "saved_auth" && currentModel.length > 0) continue
    }

    allFingerprints.add(item.fingerprint)
    entries.push({
      entryKind: "discovered",
      key: item.fingerprint,
      item,
    })
  }

  return {
    visible: entries.slice(0, maxVisible),
    allFingerprints: Array.from(allFingerprints),
    totalCount: entries.length,
    overflowCount: Math.max(0, entries.length - maxVisible),
  }
}

/** A receipt describes a specific, still actionable discovery result. */
export function activationReceipt(
  report: ProviderDiscoveryReport,
  providerID: string,
  connected: ReadonlySet<string>,
): ProviderActivationReceipt | undefined {
  const item = report.items.find(candidate => candidate.providerID === providerID &&
    candidate.status === "ready" && !candidate.dismissed && candidate.action.kind === "use_model")
  if (!item || item.action.kind !== "use_model") return
  const { defaultModelID, defaultModelName, modelCount } = item.action
  if (!connected.has(`${providerID}/${defaultModelID}`)) return
  return { providerID, providerName: item.providerName, modelCount, defaultModelID, defaultModelName,
    readyFingerprint: item.fingerprint }
}

export function reconcileActivationReceipts(
  receipts: ReadonlyMap<string, ProviderActivationReceipt>,
  report: ProviderDiscoveryReport,
  connected: ReadonlySet<string>,
) {
  const retained = new Map<string, ProviderActivationReceipt>()
  for (const [id, receipt] of receipts) {
    const current = activationReceipt(report, id, connected)
    if (current && current.defaultModelID === receipt.defaultModelID &&
      current.readyFingerprint === receipt.readyFingerprint) retained.set(id, receipt)
  }
  return retained
}
