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
  SkillInstalledResponse, SkillIssuesResponse,
  SkillMountsResponse,
  SkillUpdateData,
  SkillUpdateResponse,
} from "@opencorvus-ai/sdk"
import { appStore, setSkills, setMcp, setSkillMounts } from "../store/app"
import { apiJson, ApiAuthorityChangedError, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { isMcpServerStatus } from "./mcp"
import { createSkillMatrixOrder } from "./skill-matrix-order"
import { invalidateReferenceCatalog } from "./reference-catalog-refresh"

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
  const order = new Map(previousSkills.map((skill, index) => [skill.ref, index] as const))
  const sortedSkills = matrix.skills
    .map((skill, index) => ({ skill, index }))
    .sort((left, right) => {
      const leftOrder = order.get(left.skill.ref)
      const rightOrder = order.get(right.skill.ref)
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

function skillRemoveKind(item: SkillDescriptor): string {
  if (item?.source_type === "managed_market") return "market"
  if (item?.source_type === "managed_git") return "git"
  if (item?.source_type === "config_url") return "url"
  if (item?.source_type === "config_path") return "path"
  return ""
}

// The remove endpoint takes a source, which can supply several installed skills.
export function skillRemovalGroups(skills: readonly SkillDescriptor[]) {
  const groups = new Map<string, { kind: string; source: string; names: string[] }>()
  for (const skill of skills) {
    const kind = skillRemoveKind(skill)
    if (skill.builtin || !skill.source || !kind) continue
    const key = JSON.stringify([kind, skill.source])
    const group = groups.get(key)
    if (group) group.names.push(skill.name)
    else groups.set(key, { kind, source: skill.source, names: [skill.name] })
  }
  return Array.from(groups.values())
}

export interface ExtensionLoadIssue {
  resource: "skills" | "mcp"
  message: string
}

export type SkillLoadIssue = SkillIssuesResponse[number]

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
  return issues.map((issue: unknown, index): SkillLoadIssue => {
    if (!issue || typeof issue !== "object" || !("kind" in issue) ||
      typeof issue.kind !== "string" || !Object.hasOwn(skillIssueKinds, issue.kind) ||
      !("path" in issue) || typeof issue.path !== "string" || !("message" in issue) || typeof issue.message !== "string" ||
      ("locations" in issue && (!Array.isArray(issue.locations) || issue.locations.some(value => typeof value !== "string"))))
      throw new TypeError(`Invalid skill discovery issue at index ${index}`)
    return issue as SkillLoadIssue
  })
}

const skillIssueKinds = {
  invalid_external_skill: true, duplicate_external_skill: true, external_skill_shadowed: true,
  external_skill_scan_failed: true, invalid_explicit_skill: true, duplicate_explicit_skill: true,
  explicit_skill_shadowed: true, explicit_skill_scan_failed: true, skill_source_failed: true,
} satisfies Record<SkillLoadIssue["kind"], true>

export async function loadSkillMountMatrix(options: SkillMountRequestOptions = {}): Promise<AgentSkillMountMatrix> {
  options = { ...options, authority: options.authority ?? captureApiAuthority() }
  return requestSkillMatrix(options, "read", () =>
    apiJson<AgentSkillMountMatrix>(skillMountPath("skill/mounts", options), { authority: options.authority }))
}

async function writeSkillCatalog<T>(path: string, body: unknown, authority: ApiAuthority): Promise<T> {
  const response = await apiJson<T>(path, {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (isApiAuthorityCurrent(authority)) invalidateReferenceCatalog()
  return response
}

export async function batchMountSkillToSquad(
  input: { defaultSkillRef: string; expertSquadID?: string; override?: boolean | null },
  options: DirectoryOwnedRequestOptions & { commit?: boolean } = {},
): Promise<AgentSkillMountMatrix> {
  const authority = options.authority ?? captureApiAuthority()
  return requestSkillMatrix({ ...options, authority }, "write", () =>
    writeSkillCatalog<AgentSkillMountMatrix>(
      directoryOwnedPath("skill/mount/batch", options),
      {
        defaultSkillRef: input.defaultSkillRef,
        ...(input.expertSquadID ? { expertSquadID: input.expertSquadID } : {}),
        override: input.override === undefined ? true : input.override,
      },
      authority,
    ))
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
async function removeSkillSource(
  source: string,
  kind: string,
  options: DirectoryOwnedRequestOptions = {},
): Promise<void> {
  await writeSkillCatalog(directoryOwnedPath("skill/remove", options), { source, kind }, options.authority ?? captureApiAuthority())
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
): Promise<{ source: string; path?: string; kind: string }> {
  const directory = String(options.directory || "").trim()
  if (!directory && kind === "path") throw new Error("Project directory is required for a path Skill source")
  return await writeSkillCatalog(
    directory ? directoryOwnedPath("skill/install", options) : "global/skill/install",
    { kind, value, policy: policy || undefined },
    options.authority,
  )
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
  return await writeSkillCatalog("global/skill/market/install", { id, expected_hash: expectedHash, policy }, authority)
}

export type SkillUpdateSource = NonNullable<SkillUpdateData["body"]>["source"]

export async function updateSkill(
  name: string,
  source: SkillUpdateSource,
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<SkillUpdateResponse> {
  const identity = name.trim()
  if (!identity) throw new Error("Skill name is required for update")
  return await writeSkillCatalog(directoryOwnedPath("skill/update", options), { name: identity, source }, options.authority)
}

export async function importSkillFile(
  filename: string,
  content: string,
  policy: "allow" | "deny",
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<{ name: string; source: string; kind: "path"; names?: string[]; sources?: string[] }> {
  return await writeSkillCatalog(
    directoryOwnedPath("skill/import-file", options),
    { filename, content, policy: policy || undefined },
    options.authority,
  )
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
  return await writeSkillCatalog(
    directoryOwnedPath("skill/import-file", options),
    { sourceName, files, policy: policy || undefined },
    options.authority,
  )
}

export async function importSkillArchive(
  filename: string,
  archiveBase64: string,
  policy: "allow" | "deny",
  options: DirectoryOwnedRequestOptions & { authority: ApiAuthority },
): Promise<{ name: string; source: string; kind: "path"; names?: string[]; sources?: string[] }> {
  return await writeSkillCatalog(
    directoryOwnedPath("skill/import-file", options),
    { filename, archiveBase64, policy: policy || undefined },
    options.authority,
  )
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
  const list = skillRemovalGroups(skills)
  if (list.length === 0) return
  let removalError: unknown
  for (const { source, kind } of list) {
    try {
      await removeSkillSource(source, kind, options)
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
