import { referenceCatalogRevision } from "./reference-catalog-refresh"
import { appStore } from "../store/app"
import { activeSessionID, activeTaskID, boardStore, rootTaskSessionID } from "../store/board"
import type { ExpertSquadCatalogScope } from "./expert-squad"
import { activeProjectDirectory } from "./project-directory"
import { captureApiAuthority, type ApiAuthority } from "./api"

export type ExpertSquadCatalogScopeState =
  | ({ kind: "project"; directory: string } & ExpertSquadCatalogScope & { authority: ApiAuthority })
  | ({ kind: "session"; directory: string; taskID?: string } & ExpertSquadCatalogScope & { authority: ApiAuthority })
  | { kind: "pending"; taskID: string; directory: string; authority: ApiAuthority }
  | { kind: "unavailable" }

export function expertSquadCatalogDirectory(): string {
  if (!appStore.connected) return ""
  return activeProjectDirectory()
}

export function expertSquadCatalogScope(): ExpertSquadCatalogScopeState {
  if (!appStore.connected) return { kind: "unavailable" }
  const directory = expertSquadCatalogDirectory()
  if (!directory) return { kind: "unavailable" }
  const authority = captureApiAuthority()
  const taskID = activeTaskID()
  if (taskID) {
    if (boardStore.taskSwitching) return { kind: "pending", authority, taskID, directory }
    const sessionID = rootTaskSessionID().trim()
    return sessionID ? { kind: "session", authority, sessionID, directory, taskID } : { kind: "pending", authority, taskID, directory }
  }
  const sessionID = activeSessionID().trim()
  if (sessionID) return { kind: "session", authority, sessionID, directory }
  return { kind: "project", directory, authority }
}

/** Settings capability pages are project-owned and never inherit a Task/session runtime overlay. */
export function expertSquadSettingsScope():
  | Extract<ExpertSquadCatalogScopeState, { kind: "project" }>
  | { kind: "unavailable" } {
  const directory = expertSquadCatalogDirectory()
  return directory ? { kind: "project", directory, authority: captureApiAuthority() } : { kind: "unavailable" }
}

export function expertSquadCatalogScopeIdentity(scope: ExpertSquadCatalogScopeState): string {
  if (scope.kind === "unavailable") return scope.kind
  return `api:${scope.authority.revision}:${catalogTarget(scope)}`
}

function catalogTarget(scope: Exclude<ExpertSquadCatalogScopeState, { kind: "unavailable" }>): string {
  if (scope.kind === "project") return `project:${scope.directory}`
  if (scope.kind === "session")
    return `session:${scope.directory}:${scope.sessionID}${scope.taskID ? `:task:${scope.taskID}` : ""}`
  return `pending:${scope.directory}:${scope.taskID}`
}

export function expertSquadCatalogRequestKeyForScope(
  scope: Extract<ExpertSquadCatalogScopeState, { kind: "project" | "session" }>,
): string {
  return `${expertSquadCatalogScopeKeyForRequest(scope)}:${referenceCatalogRevision()}`
}

function expertSquadCatalogScopeKeyForRequest(
  scope: Extract<ExpertSquadCatalogScopeState, { kind: "project" | "session" }>,
): string {
  return `expert-squad:catalog:${expertSquadCatalogScopeIdentity(scope)}`
}

export function expertSquadCatalogRequestKey(): string {
  const scope = expertSquadCatalogScope()
  if (scope.kind === "unavailable") return ""
  if (scope.kind === "pending") return `expert-squad:${expertSquadCatalogScopeIdentity(scope)}`
  return expertSquadCatalogRequestKeyForScope(scope)
}

export type ComposerReferenceCatalogScopeState = ExpertSquadCatalogScopeState | { kind: "global" }

export function composerReferenceCatalogScope(): ComposerReferenceCatalogScopeState {
  const scope = expertSquadCatalogScope()
  return scope.kind === "unavailable" && appStore.connected ? { kind: "global" } : scope
}

function composerReferenceCatalogContext(productPillar: "code" | "work") {
  const authority = captureApiAuthority()
  const prefix = `api:${authority.revision}:${productPillar}:`
  const scope = composerReferenceCatalogScope()
  if (scope.kind === "global") return { key: `${prefix}composer-reference:global`, refreshes: true }
  if (scope.kind === "unavailable") return { key: "", refreshes: false }
  if (scope.kind === "pending") {
    return { key: `${prefix}composer-reference:pending-task:${scope.taskID}:${scope.directory}`, refreshes: false }
  }
  return { key: `${prefix}expert-squad:catalog:${catalogTarget(scope)}`, refreshes: true }
}

export function composerReferenceCatalogScopeKey(productPillar: "code" | "work"): string {
  return composerReferenceCatalogContext(productPillar).key
}

export function composerReferenceCatalogRequestKey(productPillar: "code" | "work"): string {
  const { key, refreshes } = composerReferenceCatalogContext(productPillar)
  return refreshes ? `${key}:${referenceCatalogRevision()}` : key
}
