// ── Config Service ──
import type {
  ConfigUpdateData, ConfigUpdateResponse, GlobalConfigGetResponse, HabitGuardConfig, SessionConfigGetData, SessionConfigUpdateData, SessionConfigGetResponse as SessionConfigResponse,
  ProviderAccountUsageResponse, NetworkProxyConfig, NetworkProxyTestResponse as NetworkProxyTestResult, LocalEnvironmentConfig,
} from "@opencorvus-ai/sdk"

import { ApiError, apiJson, configure as configureApi, serverSettledRequest } from "./api"
import { collectProjectLoadIssues } from "./project-load-issues"
import { type ConfigSnapshot, readConfigMutationReceipt } from "./config-mutation-receipt"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { appStore, currentConfigObservationRevision, recordConfigCommit, setAppStore, setConfigSnapshot, type ProjectLoadIssue } from "../store/app"
import { requireObjectResponse, beginConfigSnapshotRead, loadConfigInfo, loadProviderInfo } from "./config-load"
import { loadExtensions } from "./extensions"
import { loadMeta } from "./meta"
export * from "./config-validation"
import { directoryScopedPath } from "./task-path"
import { activeProjectDirectory, restoreWorkspaceDirectory } from "./project-directory"
import { boardStore, loadTasks, clearTasksForMissingDirectory } from "../store/board"
import { createSignal } from "solid-js"
import { AppLog } from "../utils/log"
import { parseAppDenylist, type BrowserComputerDraft } from "../components/settings/browser-computer-draft"

// ── Config Update ──

export type EditableConfig = ConfigSnapshot
export type ConfigMutator = (config: EditableConfig) => void

// Objects are patched recursively, arrays are replaced whole, and null deletes a key.
type MergePatch<T> = T extends readonly unknown[] ? T : T extends object
  ? { [K in keyof T]?: MergePatch<T[K]> | null }
  : T
export type ConfigMergePatch = MergePatch<ConfigUpdateResponse> & NonNullable<ConfigUpdateData["body"]>

export interface ConfigRequestOptions {
  authority?: ApiAuthority
  directory?: string
  isCurrentDirectory?: (directory: string) => boolean
  ownsResponse?: () => boolean
}

export function currentProjectConfigRequestOptions(): ConfigRequestOptions {
  const selectionEpoch = boardStore.selectEpoch
  const directory = activeProjectDirectory().trim()
  if (!directory) throw new Error("Project config update requires an active directory")
  return {
    authority: captureApiAuthority(),
    directory,
    isCurrentDirectory: (candidate) => boardStore.selectEpoch === selectionEpoch && activeProjectDirectory().trim() === candidate,
  }
}

function configRequestPath(options: ConfigRequestOptions = {}): string {
  const directory = options.directory?.trim()
  return directory ? `config?directory=${encodeURIComponent(directory)}` : "config"
}

function captureConfigWriter(options: ConfigRequestOptions, scope: "project" | "global") {
  const authority = options.authority ?? captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  const activeDirectory = activeProjectDirectory().trim()
  const requestedDirectory = options.directory?.trim()
  const directory = scope === "global" ? "" : requestedDirectory || activeDirectory
  const ownsScope = () => activeDirectory === directory && isApiAuthorityCurrent(authority) &&
    boardStore.selectEpoch === selectionEpoch &&
    activeProjectDirectory().trim() === directory
  const ownsResponse = () => ownsScope() &&
    (!requestedDirectory || !options.isCurrentDirectory || options.isCurrentDirectory(directory)) &&
    (!options.ownsResponse || options.ownsResponse())
  return {
    authority,
    scope,
    path: scope === "global" ? "global/config" : configRequestPath(options),
    ownsScope,
    ownsResponse,
  }
}

type ConfigWriter = ReturnType<typeof captureConfigWriter>

function publishConfigReceipt(writer: ConfigWriter, observation: number, config: ConfigSnapshot): void {
  if (!writer.ownsResponse()) return
  if (currentConfigObservationRevision() === observation) {
    recordConfigCommit(config)
    return
  }
  // The receipt settles this write. A current read settles the complete
  // projection when another snapshot has already been accepted.
  recordConfigCommit()
  void beginConfigSnapshotRead(writer.path, writer.authority, writer.ownsScope).result.catch((error) => {
    AppLog.error("config", "Failed to publish configuration read after concurrent save", { error: String(error) })
  })
}

export function extractChannelFieldErrors(
  error: unknown,
  channelID: string,
  fields: readonly { key: string }[],
): Record<string, string> {
  if (!(error instanceof ApiError) || error.status !== 400 || !error.body || typeof error.body !== "object") return {}
  const record = error.body as { error?: unknown; data?: { issues?: unknown } }
  const fieldKeys = new Set(fields.map((field) => field.key))
  const matched = new Map<string, string>()
  for (const issues of [record.error, record.data?.issues]) {
    if (!Array.isArray(issues)) continue
    for (const issue of issues) {
      if (!issue || !Array.isArray(issue.path) || issue.path.length !== 3) continue
      const [section, id, key] = issue.path
      if (section !== "channel" || id !== channelID || !fieldKeys.has(key) || matched.has(key)) continue
      const message = typeof issue.message === "string" ? issue.message.trim() : ""
      if (message) matched.set(key, message)
    }
  }
  return Object.fromEntries(matched)
}

export function committedConfigFromError(error: unknown): ConfigSnapshot | undefined {
  if (!(error instanceof ApiError)) return undefined
  return readConfigMutationReceipt(error.body)?.data.config
}

export type ProjectConfigWriteEvidence =
  | { kind: "committed"; config: ConfigSnapshot }
  | { kind: "conflict"; fields: string[] }
  | { kind: "rejected" | "unconfirmed" }

/** Interpret only the explicit receipts of the project configuration writer. */
export function projectConfigWriteEvidence(error: unknown): ProjectConfigWriteEvidence {
  if (error instanceof ApiError) {
    const receipt = readConfigMutationReceipt(error.body)
    if (receipt?.name === "ProjectConfigCommittedReconcileError") return { kind: "committed", config: receipt.data.config }
    const body = error.body
    if (isRecord(body) && isRecord(body.data) && typeof body.data.message === "string") {
      if (error.status === 409 && body.name === "ProjectEnvironmentConflictError" && Array.isArray(body.data.fields)) {
        return { kind: "conflict", fields: body.data.fields.filter((field): field is string => typeof field === "string") }
      }
      if (error.status === 400 && body.success === false && Array.isArray(body.error)) return { kind: "rejected" }
    }
  }
  return { kind: "unconfirmed" }
}

/**
 * Send a partial config diff to the server (JSON Merge Patch).
 * Settles the write and updates the current configuration projection.
 */
export async function patchConfig(diff: NonNullable<ConfigUpdateData["body"]>, options: ConfigRequestOptions = {}): Promise<ConfigSnapshot> {
  if (!appStore.connected) throw new Error("Cannot patch config while disconnected")
  return await writeConfigPatch(captureConfigWriter(options, "project"), diff)
}

export function browserComputerDraftPatch(before: BrowserComputerDraft, after: BrowserComputerDraft) {
  const snapshot = (draft: BrowserComputerDraft) => ({
    browser: {
      mode: draft.browserMode,
      enabled: draft.browserEnabled,
      cdp_endpoint: draft.cdpEndpoint.trim() || null,
      allow_private_network: draft.allowPrivateNetwork,
      headless: draft.browserHeadless,
    },
    computer: {
      enabled: draft.computerEnabled,
      default_capture_scope: draft.captureScope,
      agent_cursor: draft.agentCursor,
      app_denylist: parseAppDenylist(draft.appDenylist),
    },
  })
  return configDraftMergePatch(snapshot(before), snapshot(after))
}

/** An omitted mode leaves the current project mode untouched. */
export async function saveBrowserMode(
  mode: NonNullable<NonNullable<ConfigSnapshot["browser"]>["mode"]> | undefined,
  target:
    | { scope: "project"; owner: ConfigRequestOptions; patch: NonNullable<ConfigUpdateData["body"]> }
    | { scope: "default"; authority: ApiAuthority; current: () => boolean },
) {
  const project = target.scope === "project"
  const authority = project ? target.owner.authority ?? captureApiAuthority() : target.authority
  const epoch = boardStore.selectEpoch
  const directory = (project ? target.owner.directory ?? "" : activeProjectDirectory()).trim()
  const current = () => isApiAuthorityCurrent(authority) && boardStore.selectEpoch === epoch &&
    activeProjectDirectory().trim() === directory &&
    (project ? !!directory && (target.owner.isCurrentDirectory?.(directory) ?? true) && (target.owner.ownsResponse?.() ?? true) : target.current())
  const check = () => {
    if (!current()) throw new Error("Browser mode selection changed")
  }
  check()
  const previous = appStore.config?.browser?.mode
  const reconcile = directory && previous && previous !== mode
  if (!project) {
    if (!mode) throw new Error("A default browser mode is required")
    await patchGlobalConfig({ browser: { mode } }, { authority, ownsResponse: current })
    check()
  }
  if (project || reconcile) {
    const patch = project ? target.patch : {}
    const diff = mode ? { ...patch, browser: { ...(isRecord(patch.browser) ? patch.browser : {}), mode } } : patch
    await patchConfig(diff, { directory, authority, ownsResponse: current })
    check()
  }
  return current
}

export function readGlobalConfig(authority: ApiAuthority, signal: AbortSignal) {
  return apiJson<GlobalConfigGetResponse>(captureConfigWriter({ authority }, "global").path, { authority, signal })
}

export type GuardEdit = { mode: NonNullable<HabitGuardConfig["mode"]> } | { max_interceptions: number }

export async function saveGlobalGuard(change: GuardEdit, authority: ApiAuthority) {
  const habit_guard = "mode" in change ? { mode: change.mode } : { max_interceptions: change.max_interceptions }
  try {
    const config: GlobalConfigGetResponse = await patchGlobalConfig({ habit_guard }, { authority })
    return { kind: "committed" as const, config }
  } catch (error) {
    const receipt = error instanceof ApiError && error.status === 409 ? readConfigMutationReceipt(error.body) : undefined
    if (receipt?.name === "GlobalConfigCommittedReconcileError") {
      return { kind: "committed" as const, config: receipt.data.config, error }
    }
    const rejected = error instanceof ApiError && (error.status === 400 ||
      (isRecord(error.body) && error.body.name === "NonCanonicalConfigFileError"))
    return { kind: rejected ? "rejected" as const : "unconfirmed" as const, error }
  }
}

export async function patchGlobalConfig(
  diff: ConfigMergePatch,
  options: Pick<ConfigRequestOptions, "ownsResponse" | "authority"> = {},
): Promise<ConfigSnapshot> {
  if (!appStore.connected) throw new Error("Cannot patch global config while disconnected")
  return await writeConfigPatch(captureConfigWriter(options, "global"), diff)
}

export type { SessionConfigResponse, ProviderAccountUsageResponse, NetworkProxyTestResult }
export type {
  ProviderMonetaryBalanceUsage,
  ProviderRateLimitsUsage,
} from "@opencorvus-ai/sdk"

export type SessionConfigRequest = DirectoryScopedRequest & SessionConfigGetData["path"]
export type SessionConfigPatchRequest = SessionConfigRequest & { diff: NonNullable<SessionConfigUpdateData["body"]> }

interface DirectoryScopedRequest {
  authority?: ApiAuthority
  directory: string
}

export type NetworkProxyDraft = NetworkProxyConfig & Required<Pick<NetworkProxyConfig, "url" | "llmProvider" | "webResearch">>

const [sessionConfigRefreshTokenValue, setSessionConfigRefreshTokenValue] = createSignal(0)

export function sessionConfigRefreshToken(): number {
  return sessionConfigRefreshTokenValue()
}

export function markSessionConfigStale(_sessionID?: string): void {
  setSessionConfigRefreshTokenValue((value) => value + 1)
}

export async function getSessionConfig(input: SessionConfigRequest, signal?: AbortSignal): Promise<SessionConfigResponse> {
  // A Session stream may reconnect before the periodic health observation.
  // This read resolves through its actual transport and captured authority.
  const sessionID = input.sessionID.trim()
  if (!sessionID) throw new Error("getSessionConfig: sessionID is required")
  return await apiJson(
    directoryScopedPath(`session/${encodeURIComponent(sessionID)}/config`, input.directory, "getSessionConfig"),
    { authority: input.authority, signal, timeoutMilliseconds: signal ? null : undefined },
  )
}

export async function patchSessionConfig(input: SessionConfigPatchRequest): Promise<SessionConfigResponse> {
  const authority = input.authority ?? captureApiAuthority()
  if (!appStore.connected) {
    throw new Error("Cannot patch session config while disconnected")
  }
  const sessionID = input.sessionID.trim()
  if (!sessionID) throw new Error("patchSessionConfig: sessionID is required")
  const saved = await apiJson<SessionConfigResponse>(
    directoryScopedPath(`session/${encodeURIComponent(sessionID)}/config`, input.directory, "patchSessionConfig"),
    serverSettledRequest({
      authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input.diff),
    }),
  )
  if (isApiAuthorityCurrent(authority)) markSessionConfigStale(sessionID)
  return saved
}

export async function getProviderAccountUsage(input: {
  providerID: string
  directory?: string
  authority?: ApiAuthority
  signal?: AbortSignal
}): Promise<ProviderAccountUsageResponse> {
  const authority = input.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) {
    throw new Error("Cannot load Provider account usage while disconnected")
  }
  const providerID = input.providerID.trim()
  if (!providerID) throw new Error("getProviderAccountUsage: providerID is required")
  const path = input.directory?.trim()
    ? directoryScopedPath(
        `provider/${encodeURIComponent(providerID)}/account-usage`,
        input.directory,
        "getProviderAccountUsage",
      )
    : `global/providers/${encodeURIComponent(providerID)}/account-usage`
  const response = await apiJson<ProviderAccountUsageResponse>(path, { authority, signal: input.signal })
  input.signal?.throwIfAborted()
  assertApiAuthorityCurrent(authority)
  return response
}

function isProxyDiagnostic(value: unknown): value is NetworkProxyTestResult {
  return isRecord(value) && value.ok === false && value.status === "error" &&
    typeof value.targetUrl === "string" && typeof value.message === "string" &&
    typeof value.durationMs === "number" && Number.isFinite(value.durationMs) && value.durationMs >= 0 &&
    (value.statusCode === undefined || Number.isInteger(value.statusCode))
}

export async function testNetworkProxy(
  proxy: NetworkProxyDraft,
  authority = captureApiAuthority(),
  signal?: AbortSignal,
): Promise<NetworkProxyTestResult> {
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) {
    throw new Error("Cannot test network proxy while disconnected")
  }
  try {
    return await apiJson("config/proxy/test", {
      authority,
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proxy }),
    })
  } catch (error) {
    if (error instanceof ApiError && isProxyDiagnostic(error.body)) return error.body
    throw error
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function mergePatchDiff(before: unknown, after: unknown): unknown {
  if (!isRecord(before) || !isRecord(after)) {
    return sameJsonValue(before, after) ? undefined : after
  }

  const patch: Record<string, unknown> = {}
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) {
    if (!Object.hasOwn(after, key)) {
      patch[key] = null
      continue
    }
    const nextValue = after[key]
    if (nextValue === undefined) {
      patch[key] = null
      continue
    }
    if (!Object.hasOwn(before, key)) {
      patch[key] = nextValue
      continue
    }
    const child = mergePatchDiff(before[key], nextValue)
    if (child !== undefined) patch[key] = child
  }
  return Object.keys(patch).length > 0 ? patch : undefined
}

/** Derive the exact fields edited between two configuration snapshots. */
export function configDraftMergePatch(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): ConfigMergePatch | undefined {
  const diff = mergePatchDiff(before, after)
  return isRecord(diff) ? diff : undefined
}

function configMergePatchIsReflected(current: unknown, patch: ConfigMergePatch): boolean {
  if (!isRecord(current)) return false
  return Object.entries(patch).every(([key, value]) => {
    if (value === null) return !Object.hasOwn(current, key)
    if (!Object.hasOwn(current, key)) return false
    return isRecord(value) ? configMergePatchIsReflected(current[key], value) : sameJsonValue(current[key], value)
  })
}

/** Compare only fields owned by the submitted merge patch against a current read. */
export function compareConfigMergePatch(current: unknown, patch: ConfigMergePatch): "matches" | "different" {
  return configMergePatchIsReflected(current, patch) ? "matches" : "different"
}

/** Called only after the operator chooses saved values for conflicting edits.
 * Keep the server's field identities (including platform aliases) and check
 * for further changes made between the rejected write and this read. */
export function mergeLocalEnvironmentDraft(
  baseline: LocalEnvironmentConfig | undefined,
  draft: LocalEnvironmentConfig,
  saved: LocalEnvironmentConfig | undefined,
  conflicts: readonly string[],
): LocalEnvironmentConfig | undefined {
  const choose = (field: string, before: string | undefined, edited: string | undefined, current: string | undefined) =>
    before === current && !conflicts.includes(`local_environment.${field}`) ? edited : current
  const name = choose("name", baseline?.name, draft.name, saved?.name)
  if (name === undefined) return undefined
  const setup = choose("setup_script", baseline?.setup_script, draft.setup_script, saved?.setup_script)
  const names = new Set([
    ...Object.keys(saved?.variables ?? {}),
    ...Object.keys(draft.variables ?? {}),
  ])
  const variables = new Map<string, string>()
  for (const key of names) {
    const value = choose(
      `variables.${key}`,
      baseline?.variables?.[key],
      draft.variables?.[key],
      saved?.variables?.[key],
    )
    if (value !== undefined) variables.set(key, value)
  }
  return {
    name,
    ...(setup !== undefined ? { setup_script: setup } : {}),
    ...(variables.size ? { variables: Object.fromEntries(variables) } : {}),
  }
}

/**
 * Fetch the current server config, apply `mutator` to a clone, then PATCH the
 * resulting JSON Merge Patch back. Returns the saved config.
 * Use patchConfig() for simple field updates; use this for complex mutations
 * that need the current state (e.g., conditional delete of nested keys).
 */
export async function updateConfig(
  mutator: ConfigMutator,
  options: ConfigRequestOptions = {},
): Promise<ConfigSnapshot> {
  return await updateConfigPath(captureConfigWriter(options, "project"), mutator)
}

export async function updateGlobalConfig(mutator: ConfigMutator, authority = captureApiAuthority()): Promise<ConfigSnapshot> {
  return await updateConfigPath(captureConfigWriter({ authority }, "global"), mutator)
}

async function updateConfigPath(
  writer: ConfigWriter,
  mutator: ConfigMutator,
): Promise<ConfigSnapshot> {
  const observation = currentConfigObservationRevision()
  const current = requireObjectResponse(writer.path, await apiJson<ConfigSnapshot>(writer.path, { authority: writer.authority }))
  assertApiAuthorityCurrent(writer.authority)
  const next = structuredClone(current)
  mutator(next)
  const diff = configDraftMergePatch(current, next)
  if (diff === undefined) {
    if (writer.ownsResponse() && currentConfigObservationRevision() === observation)
      setConfigSnapshot(current)
    return current
  }
  if (Object.hasOwn(diff, "local_environment") && writer.scope === "project") {
    diff.expectedLocalEnvironment = current.local_environment ?? null
  }
  return await writeConfigPatch(writer, diff, observation)
}

async function writeConfigPatch(
  writer: ConfigWriter,
  diff: NonNullable<ConfigUpdateData["body"]>,
  observation = currentConfigObservationRevision(),
): Promise<ConfigSnapshot> {
  let saved: ConfigSnapshot
  try {
    saved = requireObjectResponse(writer.path, await apiJson<ConfigUpdateResponse>(writer.path, serverSettledRequest({
      authority: writer.authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(diff),
    })))
  } catch (error) {
    const committed = committedConfigFromError(error)
    if (committed) publishConfigReceipt(writer, observation, committed)
    throw error
  }
  publishConfigReceipt(writer, observation, saved)
  return saved
}

// ── Project Scope Reload ──

/**
 * Reset and then reload project-scope data (tasks, meta, extensions, config,
 * provider/config state).
 */
export async function reloadProjectScope(options: { restoreWorkspace?: boolean; authority?: ApiAuthority } = {}): Promise<ProjectLoadIssue[]> {
  const authority = options.authority ?? captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  assertApiAuthorityCurrent(authority)
  const directory = activeProjectDirectory().trim()
  const owns = () => isApiAuthorityCurrent(authority) && boardStore.selectEpoch === selectionEpoch && activeProjectDirectory().trim() === directory
  if (!directory) {
    clearTasksForMissingDirectory()
    const resources = await loadProviderInfo(undefined, {
      authority,
      directory,
      isCurrentDirectory: (candidate) => candidate === directory && owns(),
    })
    if (!owns()) return []
    const configIssues = resources.filter(issue => issue.resource === "config")
    const issues = collectProjectLoadIssues({ config: { status: "fulfilled", value: configIssues } })
    setAppStore("projectLoadIssues", issues)
    return issues
  }
  configureApi({ directory })
  void loadProviderInfo(undefined, {
    authority,
    directory,
    isCurrentDirectory: (candidate) => candidate === directory && owns(),
  }).catch((error) => {
    AppLog.warn("project-load", "provider catalog reload failed", { directory, error: String(error) })
  })
  // Extension discovery (Skills/MCP) reconciles asynchronously like startup
  // restoration in init.ts so slow package/MCP probes never delay switching
  // into a newly created or selected conversation.
  const extensionsPromise = loadExtensions({
    authority,
    directory,
    isCurrentDirectory: (candidate) => candidate === directory && owns(),
  })
  const [configResult, metaResult, tasksResult] = await Promise.allSettled([
    loadConfigInfo(undefined, {
      authority,
      directory,
      isCurrentDirectory: (candidate) => candidate === directory && owns(),
    }),
    loadMeta(directory, authority, { awaitVcs: false }),
    loadTasks({ authority }),
  ])
  if (!owns()) return []
  const issues = collectProjectLoadIssues({
    config: configResult, meta: metaResult, tasks: tasksResult,
  })
  setAppStore("projectLoadIssues", issues)
  for (const issue of issues) {
    AppLog.error("project-load", `${issue.resource} reload failed`, { directory, error: issue.message })
  }
  void extensionsPromise
    .then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason) => ({ status: "rejected" as const, reason }),
    )
    .then((extensionsResult) => {
      if (!owns()) return
      const extensionIssues = collectProjectLoadIssues({ extensions: extensionsResult })
      for (const issue of extensionIssues) {
        AppLog.error("project-load", `${issue.resource} reload failed`, { directory, error: issue.message })
      }
      setAppStore("projectLoadIssues", (current) => [
        ...current.filter((issue) => issue.resource !== "extensions"),
        ...extensionIssues,
      ])
    })
  if (options.restoreWorkspace) {
    try {
      restoreWorkspaceDirectory()
    } catch (e: unknown) {
      console.error("[reloadProjectScope] restoreWorkspaceDirectory", e)
    }
  }
  return issues
}
