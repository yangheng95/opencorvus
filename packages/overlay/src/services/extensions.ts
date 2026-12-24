import { directoryOwnedPath } from "./task-path"
// ── Extensions Service ──
// TypeScript port of skill/extension and MCP functions
// loadExtensions, installSkill,
// removeSkillSource, deleteSkill, deleteAllSkills.
// Retired DOM-rendering functions are intentionally not ported here; Solid
// components own rendering, while this service only updates store data.

import type {
  GlobalSkillMarketSearchResponse,
  McpProjectStatusResponse,
  McpStatusResponse,
  SkillInstalledResponse,
  SkillMountsResponse,
  SkillUpdateData,
  SkillUpdateResponse,
} from "@opencorvus-ai/sdk"
import { appStore, setSkills, setMcp, setSkillMounts } from "../store/app"
import { apiJson, ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { isMcpServerStatus } from "./mcp"
import { createSkillMatrixOrder } from "./skill-matrix-order"

// ── Types ──

export interface SkillDescriptor {
  name: string
  description?: string
  location?: string
  source?: string
  source_type?: string
  builtin?: boolean
  [key: string]: unknown
}

export type SkillMarketCandidate = GlobalSkillMarketSearchResponse[number]

export interface SkillMarketDetail {
  id: string
  skill_id: string
  name: string
  description: string
  source: string
  homepage: string
  repository: string
  hash: string
  upstream_hash?: string
  files: Array<{ path: string; size: number }>
  trust: string
  risk: {
    level: "low" | "medium" | "high"
    has_scripts: boolean
    has_agents: boolean
    has_references: boolean
    has_templates: boolean
  }
  recommended_policy: "allow" | "deny"
  installed: boolean
}

export interface SkillMarketInstallResult {
  id: string
  name: string
  source: string
  path: string
  hash: string
  policy: "allow" | "deny"
  available: "next_turn"
}

export type AgentSkillMountMatrix = SkillMountsResponse

export interface SkillMountRequestOptions {
  authority?: ApiAuthority
  sessionID?: string
  expertSquadID?: string
  refresh?: boolean
  directory?: string
  isCurrentDirectory?: (directory: string) => boolean
  commit?: boolean
}

export interface DirectoryOwnedRequestOptions {
  authority?: ApiAuthority
  directory?: string
  isCurrentDirectory?: (directory: string) => boolean
}

// ── Helpers ──

function stabilizeSkillOrder(matrix: AgentSkillMountMatrix): AgentSkillMountMatrix {
  const previousSkills = appStore.skillMounts?.skills
  if (!previousSkills?.length) return matrix
  const order = new Map<string, number>()
  previousSkills.forEach((skill: SkillDescriptor, index: number) => {
    if (typeof skill?.name === "string" && !order.has(skill.name)) order.set(skill.name, index)
  })
  const sortedSkills = matrix.skills
    .map((skill, index) => ({ skill, index }))
    .sort((left, right) => {
      const leftOrder = order.get(left.skill.name)
      const rightOrder = order.get(right.skill.name)
      if (leftOrder !== undefined && rightOrder !== undefined) return leftOrder - rightOrder
      if (leftOrder !== undefined) return -1
      if (rightOrder !== undefined) return 1
      return left.index - right.index
    })
    .map((entry) => entry.skill)
  return { ...matrix, skills: sortedSkills }
}

function commitSkillMountMatrix(matrix: AgentSkillMountMatrix): AgentSkillMountMatrix {
  const stable = stabilizeSkillOrder(matrix)
  setSkillMounts(stable)
  return stable
}

function skillMountPath(
  base: string,
  options: Pick<SkillMountRequestOptions, "directory" | "expertSquadID" | "refresh" | "sessionID">,
): string {
  const query = new URLSearchParams()
  if (options.sessionID) query.set("sessionID", options.sessionID)
  if (options.expertSquadID) query.set("expertSquadID", options.expertSquadID)
  if (options.refresh) query.set("refresh", "true")
  if (options.directory) query.set("directory", options.directory)
  const suffix = query.toString()
  return suffix ? `${base}?${suffix}` : base
}

function ownsDirectoryRequest(options: DirectoryOwnedRequestOptions): boolean {
  if (options.authority && !isApiAuthorityCurrent(options.authority)) return false
  const directory = String(options.directory || "").trim()
  return !directory || !options.isCurrentDirectory || options.isCurrentDirectory(directory)
}

const observeMatrix = createSkillMatrixOrder()

function requestSkillMatrix(
  options: SkillMountRequestOptions,
  kind: "read" | "write",
  request: () => Promise<AgentSkillMountMatrix>,
) {
  const key = JSON.stringify([options.authority!.revision, options.directory?.trim() ?? ""])
  return observeMatrix(key, kind, () => {
    assertApiAuthorityCurrent(options.authority!)
    if (!ownsDirectoryRequest(options)) throw new DOMException("Skill scope retired", "AbortError")
    return request()
  }, (matrix) => options.commit !== false && ownsDirectoryRequest(options) ? commitSkillMountMatrix(matrix) : matrix)
}

/**
 * Returns the removal kind for a skill, used when calling removeSkillSource.
 * Mirrors skillRemoveKind.
 */
export function skillRemoveKind(item: SkillDescriptor): string {
  if (item?.source_type === "managed_market") return "market"
  if (item?.source_type === "managed_git") return "git"
  if (item?.source_type === "config_url") return "url"
  if (item?.source_type === "config_path") return "path"
  return ""
}

/**
 * Returns true when a skill can be removed (non-builtin, has a source and a
 * known removal kind).
 * Mirrors skillRemovable.
 */
export function skillRemovable(item: SkillDescriptor): boolean {
  return !item?.builtin && !!item?.source && !!skillRemoveKind(item)
}

export interface ExtensionLoadIssue {
  resource: "skills" | "mcp"
  message: string
}

export interface SkillLoadIssue {
  kind: string
  path: string
  message: string
  skillName?: string
  locations?: string[]
  authoritative?: string
  authoritativeScope?: "builtin" | "canonical" | "project"
  scanScope?: "project" | "global"
  sourceKind?: "opencorvus" | "configured" | "configured_not_dir" | "remote"
  detail?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// ── Loaders ──

/**
 * Fetches both installed skills and MCP config from the server and updates
 * the app store.
 * NOTE: renderExtensions() DOM call is omitted — callers should
 * react to store updates via Solid reactivity.
 */
export async function loadExtensions(
  options: DirectoryOwnedRequestOptions = {},
): Promise<{ skills: SkillDescriptor[]; mcp: McpStatusResponse; issues: ExtensionLoadIssue[] }> {
  options = { ...options, authority: options.authority ?? captureApiAuthority() }
  assertApiAuthorityCurrent(options.authority)
  const [matrixResult, mcpResult] = await Promise.allSettled([loadSkillMountMatrix(options), loadMcpStatus(options)])
  assertApiAuthorityCurrent(options.authority)
  const issues: ExtensionLoadIssue[] = []
  let skills = appStore.skillMounts?.skills ?? []
  const effective = appStore.mcp.effective
  let mcp = effective && effective.scope.directory === (options.directory?.trim() ?? "") &&
    isApiAuthorityCurrent(effective.scope.authority) ? effective.servers : {}
  if (matrixResult.status === "fulfilled") {
    skills = matrixResult.value.skills
  } else {
    issues.push({ resource: "skills", message: errorMessage(matrixResult.reason) })
  }
  if (mcpResult.status === "fulfilled") {
    mcp = mcpResult.value
  } else {
    issues.push({ resource: "mcp", message: errorMessage(mcpResult.reason) })
  }
  return { skills, mcp, issues }
}

export async function loadInstalledSkills(options: DirectoryOwnedRequestOptions = {}): Promise<SkillDescriptor[]> {
  const authority = options.authority ?? captureApiAuthority()
  const directory = String(options.directory || "").trim()
  const skills = await apiJson<SkillInstalledResponse>(directoryOwnedPath("skill/installed", { directory }), { authority })
  if (!Array.isArray(skills)) {
    throw new Error("skill/installed returned a non-array payload")
  }
  if (ownsDirectoryRequest({ ...options, directory, authority })) setSkills(skills, { directory, authority })
  return skills
}

export async function loadSkillIssues(options: DirectoryOwnedRequestOptions = {}): Promise<SkillLoadIssue[]> {
  const issues = await apiJson(directoryOwnedPath("skill/issues", options), { authority: options.authority })
  if (!Array.isArray(issues)) {
    throw new Error("skill/issues returned a non-array payload")
  }
  return issues.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return []
    const issue = candidate as Record<string, unknown>
    if (typeof issue.kind !== "string" || typeof issue.path !== "string" || typeof issue.message !== "string") return []
    const parsed: SkillLoadIssue = { kind: issue.kind, path: issue.path, message: issue.message }
    if (typeof issue.skillName === "string") parsed.skillName = issue.skillName
    if (Array.isArray(issue.locations) && issue.locations.every((item) => typeof item === "string")) {
      parsed.locations = issue.locations as string[]
    }
    if (typeof issue.authoritative === "string") parsed.authoritative = issue.authoritative
    if (issue.authoritativeScope === "builtin" || issue.authoritativeScope === "canonical" || issue.authoritativeScope === "project") {
      parsed.authoritativeScope = issue.authoritativeScope
    }
    if (issue.scanScope === "project" || issue.scanScope === "global") parsed.scanScope = issue.scanScope
    if (
      issue.sourceKind === "opencorvus" ||
      issue.sourceKind === "configured" ||
      issue.sourceKind === "configured_not_dir" ||
      issue.sourceKind === "remote"
    ) {
      parsed.sourceKind = issue.sourceKind
    }
    if (typeof issue.detail === "string") parsed.detail = issue.detail
    return [parsed]
  })
}

export async function loadSkillMountMatrix(options: SkillMountRequestOptions = {}): Promise<AgentSkillMountMatrix> {
  options = { ...options, authority: options.authority ?? captureApiAuthority() }
  return requestSkillMatrix(options, "read", () =>
    apiJson<AgentSkillMountMatrix>(skillMountPath("skill/mounts", options), { authority: options.authority }))
}

export async function batchMountSkillToSquad(
  input: { skillName: string; expertSquadID?: string; override?: boolean | null },
  options: DirectoryOwnedRequestOptions & { commit?: boolean } = {},
): Promise<AgentSkillMountMatrix> {
  options = { ...options, authority: options.authority ?? captureApiAuthority() }
  const defaultSkillRef = `default/skill/${input.skillName.trim()}`
  return requestSkillMatrix(options, "write", () =>
    apiJson<AgentSkillMountMatrix>(directoryOwnedPath("skill/mount/batch", options), {
      authority: options.authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        defaultSkillRef,
        ...(input.expertSquadID ? { expertSquadID: input.expertSquadID } : {}),
        override: input.override === undefined ? true : input.override,
      }),
    }))
}

export async function loadMcpStatus(options: DirectoryOwnedRequestOptions = {}): Promise<McpStatusResponse> {
  options = { ...options, authority: options.authority ?? captureApiAuthority() }
  const mcp = await apiJson<McpStatusResponse>(directoryOwnedPath("mcp", options), { authority: options.authority })
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) {
    throw new Error("mcp returned a non-object payload")
  }
  if (ownsDirectoryRequest(options)) setMcp(mcp, { kind: "effective", directory: options.directory?.trim() || "", authority: options.authority! })
  return mcp
}

export async function loadProjectMcpStatus(options: DirectoryOwnedRequestOptions = {}): Promise<McpProjectStatusResponse> {
  options = { ...options, authority: options.authority ?? captureApiAuthority() }
  const mcp = await apiJson<McpProjectStatusResponse>(directoryOwnedPath("mcp/project", options), { authority: options.authority })
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) {
    throw new Error("mcp/project returned a non-object payload")
  }
  const invalid = Object.entries(mcp).find(([, status]) => !isMcpServerStatus(status))
  if (invalid) throw new Error(`mcp/project returned an invalid status for ${JSON.stringify(invalid[0])}`)
  if (ownsDirectoryRequest(options)) setMcp(mcp, { kind: "project", directory: options.directory?.trim() || "", authority: options.authority! })
  return mcp
}

// ── Mutations ──

/**
 * Removes a skill source via the API.
 * Mirrors removeSkillSource.
 */
export async function removeSkillSource(
  source: string,
  kind: string,
  options: DirectoryOwnedRequestOptions = {},
): Promise<void> {
  await apiJson(directoryOwnedPath("skill/remove", options), {
    authority: options.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, kind }),
  })
}

/**
 * Installs a skill via the API.
 * Mirrors installSkill.
 */
export async function installSkill(
  kind: string,
  value: string,
  policy: "allow" | "deny",
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<void> {
  const directory = String(options.directory || "").trim()
  if (!directory && kind === "path") throw new Error("Project directory is required for a path Skill source")
  await apiJson(directory ? directoryOwnedPath("skill/install", options) : "global/skill/install", {
    authority: options.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, value, policy: policy || undefined }),
  })
}

export async function searchSkillMarket(query: string, authority: ApiAuthority, limit = 10): Promise<SkillMarketCandidate[]> {
  const params = new URLSearchParams({ query: query.trim(), limit: String(limit) })
  return await apiJson<SkillMarketCandidate[]>(`global/skill/market/search?${params.toString()}`, { authority })
}

export async function inspectSkillMarket(id: string, authority: ApiAuthority): Promise<SkillMarketDetail> {
  const params = new URLSearchParams({ id })
  return await apiJson<SkillMarketDetail>(`global/skill/market/detail?${params.toString()}`, { authority })
}

export async function installSkillMarket(
  id: string,
  expectedHash: string,
  policy: "allow" | "deny",
  authority: ApiAuthority,
): Promise<SkillMarketInstallResult> {
  return await apiJson<SkillMarketInstallResult>("global/skill/market/install", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, expected_hash: expectedHash, policy }),
  })
}

export type SkillUpdateSource = NonNullable<SkillUpdateData["body"]>["source"]

export async function updateSkill(
  name: string,
  source: SkillUpdateSource,
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<SkillUpdateResponse> {
  const identity = name.trim()
  if (!identity) throw new Error("Skill name is required for update")
  return await apiJson(directoryOwnedPath("skill/update", options), {
    authority: options.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: identity, source }),
  })
}

export async function importSkillFile(
  filename: string,
  content: string,
  policy: "allow" | "deny",
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<{ name: string; source: string; kind: "path"; names?: string[]; sources?: string[] }> {
  return await apiJson(directoryOwnedPath("skill/import-file", options), {
    authority: options.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, content, policy: policy || undefined }),
  })
}

export interface SkillImportPackageFile {
  path: string
  contentBase64: string
}

export async function importSkillPackage(
  sourceName: string,
  files: SkillImportPackageFile[],
  policy: "allow" | "deny",
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<{ name: string; source: string; kind: "path"; names?: string[]; sources?: string[] }> {
  return await apiJson(directoryOwnedPath("skill/import-file", options), {
    authority: options.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sourceName, files, policy: policy || undefined }),
  })
}

export async function importSkillArchive(
  filename: string,
  archiveBase64: string,
  policy: "allow" | "deny",
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<{ name: string; source: string; kind: "path"; names?: string[]; sources?: string[] }> {
  return await apiJson(directoryOwnedPath("skill/import-file", options), {
    authority: options.authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename, archiveBase64, policy: policy || undefined }),
  })
}

/**
 * Removes a single skill after optional UI confirmation.
 * NOTE: The native confirm dialog call
 * responsible for confirming before calling this function.
 * Mirrors the API call portion of deleteSkill.
 */
export async function deleteSkill(
  source: string,
  kind: string,
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<void> {
  if (!source || !kind) return
  await removeSkillSource(source, kind, options)
}

/**
 * Removes all removable (non-builtin) skills sequentially.
 * NOTE: The native confirm dialog call
 * responsible for confirming before calling this function.
 * Mirrors the API call portion of deleteAllSkills.
 */
export async function deleteAllSkills(
  options: DirectoryOwnedRequestOptions & { skills?: readonly SkillDescriptor[] } = {},
): Promise<void> {
  options = { ...options, authority: options.authority ?? captureApiAuthority() }
  assertApiAuthorityCurrent(options.authority)
  const skills: readonly SkillDescriptor[] = options.skills ?? await loadInstalledSkills(options)
  const custom = skills.filter((item) => !item.builtin)
  const list = custom.filter(skillRemovable)
  if (list.length === 0) return
  let removalError: unknown
  for (const item of list) {
    try {
      await removeSkillSource(item.source!, skillRemoveKind(item), options)
    } catch (error) {
      if (error instanceof ApiAuthorityChangedError) throw error
      removalError = error
      break
    }
  }

  try {
    await loadInstalledSkills(options)
  } catch (refreshError) {
    if (refreshError instanceof ApiAuthorityChangedError) throw refreshError
    if (removalError) {
      throw new Error(
        `Failed to delete all skills: ${errorMessage(removalError)}; failed to refresh installed skills: ${errorMessage(
          refreshError,
        )}`,
      )
    }
    throw refreshError
  }

  if (removalError) throw removalError
}
