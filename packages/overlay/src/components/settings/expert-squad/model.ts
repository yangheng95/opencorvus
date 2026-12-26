import { ApiError } from "../../../services/api"
import {
  loadExpertSquadMarketDetail,
  type ExpertSquadDetail,
  type ExpertSquadSettingsSurface,
  type ExpertSquadMarketItem,
  type ExpertSquadMarketIndexItem,
  type ExpertSquadDiagnosticsPage,
  type ExpertSquadOption,
  type ExpertSquadInstallationScope,
} from "../../../services/expert-squad"
import { expertSquadCatalogScope, expertSquadCatalogScopeIdentity } from "../../../services/expert-squad-scope"

export type ExpertSquadSelectionIdentity =
  | Pick<ExpertSquadOption, "id" | "source">
  | Pick<ExpertSquadDetail, "id" | "source">
export function catalogScopeIdentity(scope = expertSquadCatalogScope()): string {
  return expertSquadCatalogScopeIdentity(scope)
}

type WritableCatalogScope = Extract<ReturnType<typeof expertSquadCatalogScope>, { kind: "project" | "session" }>
export type CapturedCatalogActionScope = { scope: WritableCatalogScope; identity: string; current: () => boolean }
export type MarketInstallation = ExpertSquadMarketItem["installations"][number]
type MarketDetailResult = PromiseSettledResult<ExpertSquadMarketItem> | { status: "absent" }
export type MarketSnapshot = {
  index: ExpertSquadMarketIndexItem[]
  details: Map<string, MarketDetailResult>
  complete: boolean
  identity: string
}

export async function readMarketDetails(ids: string[], scope: WritableCatalogScope) {
  const results = await Promise.allSettled(
    ids.map((id) => loadExpertSquadMarketDetail(scope.directory, id, scope.authority)),
  )
  return new Map<string, MarketDetailResult>(
    ids.map((id, index) => {
      const entry = results[index]!
      if (entry.status === "rejected" && entry.reason instanceof ApiError && entry.reason.status === 404) {
        return [id, { status: "absent" }] as const
      }
      return [id, entry] as const
    }),
  )
}

export type BusyAction = {
  key: string
  scopeIdentity: string
  itemID?: string
  installationScope?: ExpertSquadInstallationScope
}
export type CatalogFilter = "all" | "active" | "package" | "built_in"
export type InstalledSquadSection = "overview" | "agents" | "configuration" | "package"
export type CatalogDiscoveryIssue = Extract<ExpertSquadDiagnosticsPage["entries"][number], { kind: "issue" }>["issue"]
export type CatalogDiagnosticsSnapshot = Pick<ExpertSquadDiagnosticsPage, "entries" | "next_cursor" | "total_count">
export type DiagnosticContinuation = { kind: "loading" } | { kind: "failed"; error: unknown }
export type ConfigurationFeedback = { kind: "saved" } | { kind: "failed"; operation: "load" | "save"; error: unknown }
type InstallationContinuationFailure = { error: unknown; action: "retry" | "refresh" }
export type InstallationContinuation =
  | { kind: "loading"; failure?: InstallationContinuationFailure }
  | { kind: "failed"; failure: InstallationContinuationFailure }

export function installationContinuationFailure(error: unknown): InstallationContinuationFailure {
  if (error instanceof ApiError && error.body && typeof error.body === "object" && "name" in error.body) {
    if (
      (error.status === 409 && error.body.name === "ExpertSquadCatalogRevisionConflictError") ||
      (error.status === 400 && error.body.name === "ExpertSquadCatalogCursorInvalidError")
    ) {
      return { error, action: "refresh" }
    }
  }
  return { error, action: "retry" }
}

export type InstalledDetailRead = { identity: string } & (
  | { kind: "loading" }
  | { kind: "failed" | "retrying"; error: unknown }
  | { kind: "ready"; surface: ExpertSquadSettingsSurface }
)
