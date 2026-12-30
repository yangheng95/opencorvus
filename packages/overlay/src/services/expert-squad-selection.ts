import { ExpertSquadIDSchema, ExpertSquadNamespaceSchema } from "@opencorvus-ai/sdk/expert-squad-manifest-v2"
import type { ExpertSquadOption, ExpertSquadDetail, ExpertSquadInstallationScope } from "./expert-squad"
export type SquadInstallationIdentity =
  | { installationScope: "built_in"; id: string }
  | { installationScope: ExpertSquadInstallationScope; namespace: string; id: string }
export type SquadRefreshSelection = { kind: "installation"; key: string } | { kind: "effective" }
export function squadInstallationKey(identity: SquadInstallationIdentity): string {
  const id = ExpertSquadIDSchema.parse(identity.id)
  return identity.installationScope === "built_in"
    ? `built_in:${id}`
    : `${identity.installationScope}:${ExpertSquadNamespaceSchema.parse(identity.namespace)}:${id}`
}
export function parseSquadInstallationKey(key: string): SquadInstallationIdentity {
  const segments = key.split(":")
  if (segments[0] === "built_in" && segments.length === 2)
    return { installationScope: "built_in", id: ExpertSquadIDSchema.parse(segments[1]) }
  if ((segments[0] === "project" || segments[0] === "global") && segments.length === 3)
    return {
      installationScope: segments[0],
      namespace: ExpertSquadNamespaceSchema.parse(segments[1]),
      id: ExpertSquadIDSchema.parse(segments[2]),
    }
  throw new Error("Invalid expert squad physical selection key")
}
export function squadSelectionKey(squad: Pick<ExpertSquadOption | ExpertSquadDetail, "id" | "source">): string {
  return squadInstallationKey(
    squad.source.kind === "built_in"
      ? { installationScope: "built_in", id: squad.id }
      : { installationScope: squad.source.installation_scope, namespace: squad.source.namespace, id: squad.id },
  )
}

/**
 * Determine the next catalog refresh selection after uninstalling a package.
 * When the uninstalled installation matches the currently selected detail key,
 * switch selection to the effective active squad so catalog refresh does not
 * inspect the just-removed package and hit HTTP 404.
 */
export function squadRefreshSelectionAfterUninstall(
  selectedKey: string,
  uninstalled: { id: string; installationScope: ExpertSquadInstallationScope },
): SquadRefreshSelection | undefined {
  if (!selectedKey) return undefined
  try {
    const parsed = parseSquadInstallationKey(selectedKey)
    if (parsed.installationScope === uninstalled.installationScope && parsed.id === uninstalled.id) {
      return { kind: "effective" }
    }
  } catch {
    return undefined
  }
  return undefined
}

/**
 * Resolve which Expert Squad IDs should query `/expert-squad/market/detail`.
 * Built-in squads and non-bundled custom packages (namespace !== "builtin")
 * never exist in the bundled package market and must be skipped to avoid
 * guaranteed HTTP 404 requests. When the bundled market index is complete
 * (`next_cursor === null`), only IDs present in that index need detail
 * enrichment, and IDs whose full detail has already been loaded are
 * deduplicated.
 */
export function expertSquadMarketDetailCandidateIDs(input: {
  candidateIDs: readonly (string | undefined | null)[]
  squads: readonly Pick<ExpertSquadOption, "id" | "built_in" | "source">[]
  activePackageScope?: "built_in" | ExpertSquadInstallationScope | null
  activeSquadID?: string
  marketIndexIDs?: ReadonlySet<string>
  marketIndexComplete?: boolean
  loadedDetailIDs?: ReadonlySet<string>
}): string[] {
  const bundledMarketPackageIDs = new Set<string>()
  const nonMarketIDs = new Set<string>()
  for (const squad of input.squads) {
    if (squad.source.kind === "installed_package" && !squad.built_in && squad.source.namespace === "builtin") {
      bundledMarketPackageIDs.add(squad.id)
      nonMarketIDs.delete(squad.id)
    } else if (!bundledMarketPackageIDs.has(squad.id)) {
      nonMarketIDs.add(squad.id)
    }
  }
  if (
    input.activeSquadID &&
    input.activePackageScope === "built_in" &&
    !bundledMarketPackageIDs.has(input.activeSquadID)
  ) {
    nonMarketIDs.add(input.activeSquadID)
  }

  const result: string[] = []
  const seen = new Set<string>()
  for (const rawID of input.candidateIDs) {
    const id = typeof rawID === "string" ? rawID.trim() : ""
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (nonMarketIDs.has(id)) continue
    if (input.loadedDetailIDs?.has(id)) continue
    if (input.marketIndexComplete && input.marketIndexIDs && !input.marketIndexIDs.has(id)) continue
    result.push(id)
  }
  return result
}

export type MarketFeedbackPlacement = "preview" | "card" | "panel"

/**
 * Resolve the single surface that should display a Squad Market feedback banner
 * so package-scoped install results never duplicate simultaneously across the
 * top panel header, gallery card, and preview dialog.
 */
export function resolveMarketFeedbackPlacement(input: {
  hasPackageKey: boolean
  previewMatches: boolean
  cardMatches: boolean
}): MarketFeedbackPlacement {
  if (!input.hasPackageKey) return "panel"
  if (input.previewMatches) return "preview"
  if (input.cardMatches) return "card"
  return "panel"
}
