import { canonicalDigestSource, canonicalWireSha256 } from "../../util/canonical-digest"
import { ProviderAuth } from "../auth"
import { Provider } from "../provider"
import {
  Status,
  Item,
  PROVIDER_DISPLAY_PRIORITY,
  MULTI_PARAM_CUSTOM_LOADER_PROVIDERS,
  type Candidate,
} from "./contract"

function statusRank(status: Status): number {
  switch (status) {
    case "ready":
      return 4
    case "activatable":
      return 3
    case "auth_required":
      return 2
    case "installed_inactive":
      return 1
  }
}

function reportSortBucket(item: Pick<Item, "status" | "sourceKind">): number {
  if (item.status === "activatable") return 0
  if (item.status === "auth_required") return 1
  if (item.status === "ready") return item.sourceKind === "process_env" ? 2 : 3
  return 4
}

function providerDisplayRank(providerID: string): number {
  const idx = PROVIDER_DISPLAY_PRIORITY.indexOf(providerID)
  return idx === -1 ? PROVIDER_DISPLAY_PRIORITY.length : idx
}

export function canActivateWithSingleApiKey(
  providerID: string,
  declaration: Provider.Info,
  envVarName: string,
  processEnv: Record<string, string | undefined>,
): boolean {
  if (MULTI_PARAM_CUSTOM_LOADER_PROVIDERS.has(providerID)) return false
  const keyLikeVar = declaration.env.length === 1 || /(?:_API_KEY|_KEY|_TOKEN|_SECRET|_PAT)$/i.test(envVarName)
  if (!keyLikeVar) return false
  const models = Object.values(declaration.models)
  for (const model of models) {
    const url = model.api?.url
    if (typeof url === "string") {
      for (const match of url.matchAll(/\$\{([^}]+)\}/g)) {
        const placeholderKey = match[1]
        if (placeholderKey && !processEnv[placeholderKey]?.trim()) {
          return false
        }
      }
    }
  }
  return true
}

export function pickAuthMethod(
  methods: ProviderAuth.Method[] | undefined,
  preferType?: "oauth" | "api" | "external",
  preferIdHint?: string,
): { methodIndex?: number; methodType: "oauth" | "api" | "external"; methodLabel: string } {
  if (!methods || methods.length === 0) {
    return {
      methodType: "api",
      methodLabel: "API key",
    }
  }
  if (preferIdHint) {
    const hintLower = preferIdHint.toLowerCase()
    const idx = methods.findIndex((m) => m.label.toLowerCase().includes(hintLower))
    if (idx !== -1) {
      return {
        methodIndex: idx,
        methodType: methods[idx]!.type,
        methodLabel: methods[idx]!.label,
      }
    }
  }
  if (preferType) {
    const preferredIdx = methods.findIndex((m) => m.type === preferType && m.preferred)
    const typeIdx = preferredIdx !== -1 ? preferredIdx : methods.findIndex((m) => m.type === preferType)
    if (typeIdx !== -1) {
      return {
        methodIndex: typeIdx,
        methodType: methods[typeIdx]!.type,
        methodLabel: methods[typeIdx]!.label,
      }
    }
  }
  const defaultIdx = Math.max(
    0,
    methods.findIndex((m) => m.preferred),
  )
  const chosen = methods[defaultIdx] ?? methods[0]!
  return {
    methodIndex: defaultIdx,
    methodType: chosen.type,
    methodLabel: chosen.label,
  }
}

export function computeFingerprint(candidate: Candidate): string {
  return canonicalDigestSource("opencorvus.provider.discovery-item.v1", {
    providerID: candidate.providerID,
    status: candidate.status,
    sourceKind: candidate.sourceKind,
    sourceName: candidate.sourceName,
    envVarName: candidate.envVarName ?? null,
    materialDigest: candidate.materialDigest,
    activation: candidate.activation ? canonicalWireSha256("provider.activation.v1", candidate.activation) : null,
  }).sha256
}

export function dedupeCandidatesByProvider(
  candidates: readonly Candidate[],
  dismissedMap: Record<string, number>,
): Item[] {
  const winners = new Map<string, Candidate>()
  for (const candidate of candidates) {
    const current = winners.get(candidate.providerID)
    if (!current) {
      winners.set(candidate.providerID, candidate)
      continue
    }
    const rankDiff = statusRank(candidate.status) - statusRank(current.status)
    if (rankDiff > 0 || (rankDiff === 0 && candidate.sourceRank > current.sourceRank)) {
      winners.set(candidate.providerID, candidate)
    }
  }

  const items: Item[] = Array.from(winners.values()).map((candidate) => {
    const fingerprint = computeFingerprint(candidate)
    return {
      id: `${candidate.providerID}:${candidate.status}:${candidate.sourceKind}`,
      fingerprint,
      providerID: candidate.providerID,
      providerName: candidate.providerName,
      status: candidate.status,
      sourceKind: candidate.sourceKind,
      sourceName: candidate.sourceName,
      ...(candidate.envVarName ? { envVarName: candidate.envVarName } : {}),
      ...(candidate.detail ? { detail: candidate.detail } : {}),
      dismissed: Object.hasOwn(dismissedMap, fingerprint),
      action: candidate.action,
    }
  })

  items.sort((left, right) => {
    const bucketDiff = reportSortBucket(left) - reportSortBucket(right)
    if (bucketDiff !== 0) return bucketDiff
    const dismissDiff = Number(left.dismissed) - Number(right.dismissed)
    if (dismissDiff !== 0) return dismissDiff
    const priorityDiff = providerDisplayRank(left.providerID) - providerDisplayRank(right.providerID)
    if (priorityDiff !== 0) return priorityDiff
    return left.providerName.localeCompare(right.providerName)
  })

  return items
}
