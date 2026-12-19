// ── Config Service ──
import type {
  SessionConfigGetData, SessionConfigUpdateData, SessionConfigGetResponse as SessionConfigResponse,
  TaskOperatorModelContextData, TaskOperatorModelContextResponse as TaskOperatorModelContext,
  ProviderAccountUsageResponse, NetworkProxyConfig, NetworkProxyTestResponse as NetworkProxyTestResult,
} from "@opencorvus-ai/sdk"

import { ApiError, apiJson, configure as configureApi, serverSettledRequest } from "./api"
import { readConfigMutationReceipt } from "./config-mutation-receipt"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { appStore, currentConfigObservationRevision, recordConfigCommit, setAppStore, setConfigSnapshot, type ProjectLoadIssue } from "../store/app"
import { t } from "../utils/i18n"
import { beginConfigSnapshotRead, loadConfigInfo } from "./config-load"
import { loadExtensions } from "./extensions"
import { loadMeta } from "./meta"
import { directoryScopedPath } from "./task-path"
import { activeProjectDirectory, restoreWorkspaceDirectory } from "./project-directory"
import { boardStore, loadTasks, clearTasksForMissingDirectory } from "../store/board"
import { createSignal } from "solid-js"
import { AppLog } from "../utils/log"

// ── Config Update ──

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
    path: scope === "global" ? "global/config" : configRequestPath(options),
    ownsScope,
    ownsResponse,
  }
}

type ConfigWriter = ReturnType<typeof captureConfigWriter>

function publishConfigReceipt(writer: ConfigWriter, observation: number, config: Record<string, unknown>): void {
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

export function committedConfigFromError(error: unknown): Record<string, any> | undefined {
  if (!(error instanceof ApiError)) return undefined
  return readConfigMutationReceipt(error.body)?.data.config
}

export type ProjectConfigWriteEvidence =
  | { kind: "committed"; config: Record<string, unknown> }
  | { kind: "rejected" | "unconfirmed" }

/** Interpret only the explicit receipts of the project configuration writer. */
export function projectConfigWriteEvidence(error: unknown): ProjectConfigWriteEvidence {
  if (error instanceof ApiError) {
    const receipt = readConfigMutationReceipt(error.body)
    if (receipt?.name === "ProjectConfigCommittedReconcileError") return { kind: "committed", config: receipt.data.config }
    const body = error.body
    if (isRecord(body) && isRecord(body.data) && typeof body.data.message === "string") {
      if (error.status === 400 && body.success === false && Array.isArray(body.error)) return { kind: "rejected" }
    }
  }
  return { kind: "unconfirmed" }
}

/**
 * Send a partial config diff to the server (JSON Merge Patch).
 * Settles the write and updates the current configuration projection.
 */
export async function patchConfig(diff: Record<string, any>, options: ConfigRequestOptions = {}): Promise<any> {
  if (!appStore.connected) throw new Error("Cannot patch config while disconnected")
  return await writeConfigPatch(captureConfigWriter(options, "project"), diff)
}

export async function patchGlobalConfig(
  diff: Record<string, any>,
  options: Pick<ConfigRequestOptions, "ownsResponse" | "authority"> = {},
): Promise<any> {
  if (!appStore.connected) throw new Error("Cannot patch global config while disconnected")
  return await writeConfigPatch(captureConfigWriter(options, "global"), diff)
}

export type { SessionConfigResponse, TaskOperatorModelContext, ProviderAccountUsageResponse, NetworkProxyTestResult }
export type {
  ProviderAccountUsageCapability, ProviderAccountUsage, ProviderMonetaryBalanceUsage,
  ProviderRateLimitWindow, ProviderRateLimitsUsage,
} from "@opencorvus-ai/sdk"

export type SessionConfigRequest = DirectoryScopedRequest & SessionConfigGetData["path"]
export type SessionConfigPatchRequest = SessionConfigRequest & { diff: NonNullable<SessionConfigUpdateData["body"]> }
export type TaskOperatorModelContextRequest = DirectoryScopedRequest & TaskOperatorModelContextData["path"]

export interface DirectoryScopedRequest {
  authority?: ApiAuthority
  directory: string
}

export type NetworkProxyDraft = NetworkProxyConfig & Required<Pick<NetworkProxyConfig, "url" | "llmProvider" | "webResearch">>

export function modelContextID(context: TaskOperatorModelContext | null | undefined): string {
  const providerID = context?.model?.providerID
  const modelID = context?.model?.modelID
  return providerID && modelID ? `${providerID}/${modelID}` : ""
}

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
    { authority: input.authority, signal },
  )
}

export async function patchSessionConfig(input: SessionConfigPatchRequest): Promise<SessionConfigResponse> {
  const authority = input.authority ?? captureApiAuthority()
  if (!appStore.connected) {
    throw new Error("Cannot patch session config while disconnected")
  }
  const sessionID = input.sessionID.trim()
  if (!sessionID) throw new Error("patchSessionConfig: sessionID is required")
  const saved = await apiJson(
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

export async function getTaskOperatorModelContext(
  input: TaskOperatorModelContextRequest,
): Promise<TaskOperatorModelContext> {
  if (!appStore.connected) {
    throw new Error("Cannot load task operator model context while disconnected")
  }
  const taskID = input.taskID.trim()
  if (!taskID) throw new Error("getTaskOperatorModelContext: taskID is required")
  return await apiJson(
    directoryScopedPath(
      `task/${encodeURIComponent(taskID)}/operator-model-context`,
      input.directory,
      "getTaskOperatorModelContext",
    ),
    { authority: input.authority },
  )
}

export async function getProviderAccountUsage(input: {
  providerID: string
  directory?: string
}): Promise<ProviderAccountUsageResponse> {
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
  return await apiJson(path)
}

export async function testNetworkProxy(proxy: NetworkProxyDraft, authority = captureApiAuthority()): Promise<NetworkProxyTestResult> {
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) {
    throw new Error("Cannot test network proxy while disconnected")
  }
  return await apiJson("config/proxy/test", {
    authority,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ proxy }),
  })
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
): Record<string, unknown> | undefined {
  const diff = mergePatchDiff(before, after)
  return isRecord(diff) ? diff : undefined
}

function configMergePatchIsReflected(current: unknown, patch: Record<string, unknown>): boolean {
  if (!isRecord(current)) return false
  return Object.entries(patch).every(([key, value]) => {
    if (value === null) return !Object.hasOwn(current, key)
    if (!Object.hasOwn(current, key)) return false
    return isRecord(value) ? configMergePatchIsReflected(current[key], value) : sameJsonValue(current[key], value)
  })
}

/** Compare only fields owned by the submitted merge patch against a current read. */
export function compareConfigMergePatch(current: unknown, patch: Record<string, unknown>): "matches" | "different" {
  return configMergePatchIsReflected(current, patch) ? "matches" : "different"
}

/**
 * Fetch the current server config, apply `mutator` to a clone, then PATCH the
 * resulting JSON Merge Patch back. Returns the saved config.
 * Use patchConfig() for simple field updates; use this for complex mutations
 * that need the current state (e.g., conditional delete of nested keys).
 */
export async function updateConfig(
  mutator: (config: Record<string, any>) => void,
  options: ConfigRequestOptions = {},
): Promise<any> {
  return await updateConfigPath(captureConfigWriter(options, "project"), mutator)
}

export async function updateGlobalConfig(mutator: (config: Record<string, any>) => void, authority = captureApiAuthority()): Promise<any> {
  return await updateConfigPath(captureConfigWriter({ authority }, "global"), mutator)
}

async function updateConfigPath(
  writer: ConfigWriter,
  mutator: (config: Record<string, any>) => void,
): Promise<any> {
  const observation = currentConfigObservationRevision()
  const current = await apiJson(writer.path, { authority: writer.authority })
  assertApiAuthorityCurrent(writer.authority)
  const next = structuredClone(current || {})
  mutator(next)
  const diff = configDraftMergePatch(current || {}, next)
  if (diff === undefined) {
    if (writer.ownsResponse() && currentConfigObservationRevision() === observation)
      setConfigSnapshot(current)
    return current
  }
  return await writeConfigPatch(writer, diff, observation)
}

async function writeConfigPatch(
  writer: ConfigWriter,
  diff: Record<string, unknown>,
  observation = currentConfigObservationRevision(),
): Promise<Record<string, unknown>> {
  let saved: Record<string, any>
  try {
    saved = await apiJson(writer.path, serverSettledRequest({
      authority: writer.authority,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(diff),
    }))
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
 * provider/config state). Delegates to the during the Solid migration; direct
 * port available for post-migration use.
 */
export async function reloadProjectScope(options: { restoreWorkspace?: boolean; authority?: ApiAuthority } = {}): Promise<ProjectLoadIssue[]> {
  const authority = options.authority ?? captureApiAuthority()
  const selectionEpoch = boardStore.selectEpoch
  assertApiAuthorityCurrent(authority)
  const directory = activeProjectDirectory().trim()
  const owns = () => isApiAuthorityCurrent(authority) && boardStore.selectEpoch === selectionEpoch && activeProjectDirectory().trim() === directory
  if (!directory) {
    clearTasksForMissingDirectory()
    const configIssues = await loadConfigInfo(undefined, {
      authority,
      directory,
      isCurrentDirectory: (candidate) => candidate === directory && owns(),
    })
    if (!owns()) return []
    const issues: ProjectLoadIssue[] = configIssues.map((issue) => ({ resource: "config", message: `${issue.resource}: ${issue.message}` }))
    setAppStore("projectLoadIssues", issues)
    return issues
  }
  configureApi({ directory })
  const [configResult, extensionsResult, metaResult, tasksResult] = await Promise.allSettled([
    loadConfigInfo(undefined, {
      authority,
      directory,
      isCurrentDirectory: (candidate) => candidate === directory && owns(),
    }),
    loadExtensions({
      authority,
      directory,
      isCurrentDirectory: (candidate) => candidate === directory && owns(),
    }),
    loadMeta(directory, authority, { awaitVcs: false }),
    loadTasks({ authority }),
  ])
  if (!owns()) return []
  const issues: ProjectLoadIssue[] = []
  const appendFailure = (resource: ProjectLoadIssue["resource"], result: PromiseSettledResult<unknown>) => {
    if (result.status === "rejected") {
      issues.push({
        resource,
        message: result.reason instanceof Error ? result.reason.message : String(result.reason),
      })
    }
  }
  appendFailure("config", configResult)
  appendFailure("extensions", extensionsResult)
  appendFailure("meta", metaResult)
  appendFailure("tasks", tasksResult)
  if (configResult.status === "fulfilled") {
    issues.push(
      ...configResult.value.map((issue) => ({
        resource: "config" as const,
        message: `${issue.resource}: ${issue.message}`,
      })),
    )
  }
  if (extensionsResult.status === "fulfilled") {
    issues.push(
      ...extensionsResult.value.issues.map((issue) => ({
        resource: "extensions" as const,
        message: `${issue.resource}: ${issue.message}`,
      })),
    )
  }
  setAppStore("projectLoadIssues", issues)
  for (const issue of issues) {
    AppLog.error("project-load", `${issue.resource} reload failed`, { directory, error: issue.message })
  }
  if (options.restoreWorkspace) {
    try {
      restoreWorkspaceDirectory()
    } catch (e: unknown) {
      console.error("[reloadProjectScope] restoreWorkspaceDirectory", e)
    }
  }
  return issues
}
