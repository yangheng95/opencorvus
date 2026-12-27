// ── Config Service ──
import type {
  ConfigUpdateData, ConfigUpdateResponse, GlobalConfigGetResponse, HabitGuardConfig, SessionConfigGetData, SessionConfigUpdateData, SessionConfigGetResponse as SessionConfigResponse,
  ProviderAccountUsageResponse, NetworkProxyConfig, NetworkProxyTestResponse as NetworkProxyTestResult,
} from "@opencorvus-ai/sdk"

import { ApiError, apiJson, configure as configureApi, serverSettledRequest } from "./api"
import { collectProjectLoadIssues } from "./project-load-issues"
import { type ConfigSnapshot, readConfigMutationReceipt } from "./config-mutation-receipt"
import { captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { appStore, currentConfigObservationRevision, recordConfigCommit, setAppStore, setConfigSnapshot, type ProjectLoadIssue } from "../store/app"
import { requireObjectResponse, beginConfigSnapshotRead, loadConfigInfo, loadProviderInfo } from "./config-load"
import { loadExtensions } from "./extensions"
import { loadMeta } from "./meta"
import { isHttpUrl } from "../utils/external-url"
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

export function isNetworkProxyDraftDirty(
  draft: Readonly<{
    llmProvider: boolean
    webResearch: boolean
    url: string
    username: string
    password: string
  }>,
  saved: Readonly<{
    llmProvider: boolean
    webResearch: boolean
    url: string
    username: string
    password: string
  }>,
): boolean {
  return (
    draft.llmProvider !== saved.llmProvider ||
    draft.webResearch !== saved.webResearch ||
    draft.url.trim() !== saved.url.trim() ||
    draft.username !== saved.username ||
    draft.password !== saved.password
  )
}

export type NetworkProxyUrlIssueKey = "channel.field_invalid_url" | "network.proxy.url_invalid"

export function networkProxyUrlError(raw: string): NetworkProxyUrlIssueKey | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)
      ? "network.proxy.url_invalid"
      : "channel.field_invalid_url"
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "network.proxy.url_invalid"
  }
  if (!parsed.hostname) {
    return "channel.field_invalid_url"
  }
  if (parsed.username || parsed.password) {
    return "network.proxy.url_invalid"
  }
  return null
}

export function isValidNetworkProxyUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  return networkProxyUrlError(trimmed) === null
}

export type NetworkProxyValidationError = {
  field: "url" | "username"
  key:
    | "channel.field_invalid_url"
    | "network.proxy.test_url_required"
    | "network.proxy.url_required"
    | "network.proxy.url_invalid"
    | "network.proxy.username_required"
}

export function validateNetworkProxyInput(
  input: Readonly<{
    url: string
    username: string
    password: string
    llmProvider: boolean
    webResearch: boolean
  }>,
  options: { requireUrl?: boolean } = {},
): NetworkProxyValidationError | null {
  const proxyUrl = input.url.trim()
  const proxyEnabled = input.llmProvider || input.webResearch
  if (options.requireUrl && !proxyUrl) {
    return { field: "url", key: "network.proxy.test_url_required" }
  }
  if (proxyEnabled && !proxyUrl) {
    return { field: "url", key: "network.proxy.url_required" }
  }
  if (proxyUrl) {
    const urlIssue = networkProxyUrlError(proxyUrl)
    if (urlIssue) return { field: "url", key: urlIssue }
  }
  if (input.password && !input.username.trim()) {
    return { field: "username", key: "network.proxy.username_required" }
  }
  return null
}

export function isPublicUrlDraftDirty(draft: string, saved: string): boolean {
  return draft.trim() !== saved.trim()
}

export function isValidPublicUrl(value: string): boolean {
  const trimmed = value.trim()
  return !trimmed || isHttpUrl(trimmed)
}

export type ChannelFieldDraftDescriptor = Readonly<{
  key: string
  type: "boolean" | "text" | "secret"
  placeholder?: { kind: string; value?: string }
}>

export function isChannelUrlField(field: ChannelFieldDraftDescriptor): boolean {
  if (field.type !== "text") return false
  if (field.key === "homeserver" || field.key.toLowerCase().endsWith("url")) return true
  return field.placeholder?.kind === "example" && /^https?:\/\//i.test(field.placeholder.value ?? "")
}

function isValidWebhookPath(raw: string): boolean {
  if (!raw || /[?#\\\s\p{Cc}]/u.test(raw) || /(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i.test(raw)) return false
  try {
    const url = new URL("https://webhook.invalid")
    url.pathname = raw
    return url.pathname.replace(/^\/+/, "/").length > 0
  } catch {
    return false
  }
}

function isValidCallbackAesKey(raw: string): boolean {
  if (!/^[A-Za-z0-9+/]{43}$/.test(raw)) return false
  try {
    return atob(`${raw}=`).length === 32
  } catch {
    return false
  }
}

export function validateChannelFieldValue(
  field: ChannelFieldDraftDescriptor,
  rawValue: unknown,
): string | undefined {
  if (field.type === "boolean") return undefined
  const raw = String(rawValue ?? "")
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (field.key === "webhookPort") {
    return /^\d+$/.test(trimmed) && Number(trimmed) <= 65535 ? undefined : "channel.field_invalid_port"
  }
  if (field.key === "port") {
    const port = Number(trimmed)
    return /^\d+$/.test(trimmed) && port >= 1 && port <= 65535 ? undefined : "channel.field_invalid_network_port"
  }
  if (field.key === "webhookPath") {
    return isValidWebhookPath(raw) ? undefined : "channel.field_invalid_webhook_path"
  }
  if (field.key === "agentId") {
    return /^\d+$/.test(trimmed) && Number(trimmed) > 0 ? undefined : "channel.field_invalid_positive_integer"
  }
  if (field.key === "encodingAesKey") {
    return isValidCallbackAesKey(trimmed) ? undefined : "channel.field_invalid_aes_key"
  }
  if (!isChannelUrlField(field)) return undefined
  return isHttpUrl(trimmed) ? undefined : "channel.field_invalid_url"
}

export function isChannelFieldsDraftDirty(
  fields: readonly ChannelFieldDraftDescriptor[],
  draft: Readonly<Record<string, string | boolean | undefined>>,
  initial: Readonly<Record<string, string | boolean | undefined>>,
): boolean {
  for (const field of fields) {
    if (field.type === "boolean") {
      if ((draft[field.key] !== false) !== (initial[field.key] !== false)) return true
    } else {
      if (String(draft[field.key] ?? "").trim() !== String(initial[field.key] ?? "").trim()) return true
    }
  }
  return false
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
  return await apiJson("config/proxy/test", {
    authority,
    signal,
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
  const issues = collectProjectLoadIssues({
    config: configResult, extensions: extensionsResult, meta: metaResult, tasks: tasksResult,
  })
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
