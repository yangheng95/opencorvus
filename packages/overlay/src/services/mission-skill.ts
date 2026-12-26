import type {
  MissionSkillCatalogResponse,
  MissionSkillDirectoryResponse,
  MissionSkillSettingsResponse,
} from "@opencorvus-ai/sdk"
import { appStore } from "../store/app"
import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, type ApiAuthority } from "./api"
import { resourceAbortReason, shareResourceRead, type SharedResourceRead } from "./shared-resource-read"
import type { ExpertSquadCatalogScope } from "./expert-squad"

const pendingMissionSkillCatalogLoads = new Map<
  string,
  { authority: ApiAuthority; shared: SharedResourceRead<MissionSkillCatalogResponse> }
>()
const pendingMissionSkillSettingsLoads = new Map<
  string,
  { authority: ApiAuthority; shared: SharedResourceRead<MissionSkillSettingsResponse> }
>()

function missionSkillPath(scope: ExpertSquadCatalogScope, endpoint: "catalog" | "settings" | "directory"): string {
  const directory = scope.directory.trim()
  if (!directory) throw new Error(`Mission Skill ${endpoint} request requires a directory`)
  const sessionID = scope.kind === "session" ? scope.sessionID.trim() : ""
  if (scope.kind === "session" && !sessionID) {
    throw new Error(`Mission Skill ${endpoint} request requires a sessionID`)
  }
  const params = new URLSearchParams({ directory })
  if (sessionID) params.set("sessionID", sessionID)
  return `mission-skill/${endpoint}?${params.toString()}`
}

export function missionSkillCatalogPath(scope: ExpertSquadCatalogScope): string {
  return missionSkillPath(scope, "catalog")
}

export function missionSkillSettingsPath(scope: ExpertSquadCatalogScope): string {
  return missionSkillPath(scope, "settings")
}

export function missionSkillDirectoryPath(scope: ExpertSquadCatalogScope): string {
  return missionSkillPath(scope, "directory")
}

function readSharedMissionSkill<T>(
  pendingLoads: Map<string, { authority: ApiAuthority; shared: SharedResourceRead<T> }>,
  path: string,
  authority: ApiAuthority,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(resourceAbortReason(signal))
  const pending = pendingLoads.get(path)
  if (pending?.authority.revision === authority.revision && !pending.shared.signal.aborted) {
    return pending.shared.read(signal)
  }
  const shared = shareResourceRead((sharedSignal) => apiJson<T>(path, { authority, signal: sharedSignal }))
  const entry = { authority, shared }
  pendingLoads.set(path, entry)
  const cleanup = () => {
    if (pendingLoads.get(path) === entry) pendingLoads.delete(path)
  }
  shared.promise.then(cleanup, cleanup)
  shared.signal.addEventListener("abort", cleanup, { once: true })
  return shared.read(signal)
}

export async function loadMissionSkillCatalog(
  scope: ExpertSquadCatalogScope,
  options?: { signal?: AbortSignal },
): Promise<MissionSkillCatalogResponse> {
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) throw new Error("Cannot load Mission Skills while disconnected")
  return await readSharedMissionSkill(pendingMissionSkillCatalogLoads, missionSkillCatalogPath(scope), authority, options?.signal)
}

export async function loadMissionSkillSettings(
  scope: ExpertSquadCatalogScope,
  options?: { signal?: AbortSignal },
): Promise<MissionSkillSettingsResponse> {
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) throw new Error("Cannot load Mission Skill Settings while disconnected")
  return await readSharedMissionSkill(pendingMissionSkillSettingsLoads, missionSkillSettingsPath(scope), authority, options?.signal)
}

export async function ensureMissionSkillDirectory(
  scope: ExpertSquadCatalogScope,
  source: "global" | "project",
): Promise<string> {
  const authority = scope.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) throw new Error("Cannot prepare a Mission Skill directory while disconnected")
  const path = missionSkillDirectoryPath(scope)
  const response = await apiJson<MissionSkillDirectoryResponse>(path, {
    authority,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source }),
  })
  return response.path
}
