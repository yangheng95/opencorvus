import { isRecord } from "./tree/event-identity"
import { decodeProviderAuth } from "./llm"
import type { ProviderAccountUsageResponse, GlobalProvidersListResponse, ProviderListResponse, ProviderAuthResponse } from "@opencorvus-ai/sdk"
import { directoryOwnedPath } from "./task-path"
import { batch, createSignal } from "solid-js"
import { appStore, currentConfigCommitRevision, setAppStore, setConfigSnapshot, type ConfigLoadIssue, type ProviderLoadIssue } from "../store/app"
import { settingsStore } from "../store/settings"
import { boardStore } from "../store/board"
import { ApiError, apiJsonWithTimeout, captureApiAuthority, isApiAuthorityCurrent, assertApiAuthorityCurrent, type ApiAuthority } from "./api"
import { activeProjectDirectory } from "./project-directory"
import { projectDirectoryKey } from "../utils/project-directory"

export const CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS = 20_000
let configInfoLoadSequence = 0
let configSnapshotReadSequence = 0
let providerInfoLoadSequence = 0
let workspaceConfigRefreshSequence = 0

const [pendingWorkspaceProviderRefresh, setPendingWorkspaceProviderRefresh] = createSignal<{
  authorityRevision: number
  directory: string
} | null>(null)

export function isWorkspaceProviderCatalogRefreshing(directory: string): boolean {
  const pending = pendingWorkspaceProviderRefresh()
  if (!pending) return false
  return (
    pending.authorityRevision === captureApiAuthority().revision &&
    projectDirectoryKey(pending.directory) === projectDirectoryKey(directory)
  )
}

export interface DirectoryOwnedLoadOptions {
  authority?: ApiAuthority
  directory?: string
  isCurrentDirectory?: (directory: string) => boolean
}

export interface LoadConfigInfoOptions extends DirectoryOwnedLoadOptions {
  onAcceptedConfig?: (config: Record<string, unknown>) => void
}

function ownsDirectoryLoad(options: DirectoryOwnedLoadOptions): boolean {
  if (options.authority && !isApiAuthorityCurrent(options.authority)) return false
  const directory = String(options.directory || "").trim()
  return (
    activeProjectDirectory().trim() === directory &&
    (!options.isCurrentDirectory || options.isCurrentDirectory(directory))
  )
}

function captureDirectoryLoad(options: DirectoryOwnedLoadOptions): DirectoryOwnedLoadOptions & { authority: ApiAuthority; directory: string } {
  const selectionEpoch = boardStore.selectEpoch
  const directoryEpoch = settingsStore.directoryEpoch
  const directory = (options.directory ?? activeProjectDirectory()).trim()
  return {
    ...options,
    directory,
    authority: options.authority ?? captureApiAuthority(),
    isCurrentDirectory: (candidate) =>
      boardStore.selectEpoch === selectionEpoch && settingsStore.directoryEpoch === directoryEpoch &&
      candidate === directory && (!options.isCurrentDirectory || options.isCurrentDirectory(candidate)),
  }
}

function providerInfoRequests(timeoutMilliseconds: number, options: DirectoryOwnedLoadOptions = {}) {
  return [
    apiJsonWithTimeout<ProviderListResponse>(directoryOwnedPath("provider", options), timeoutMilliseconds, { authority: options.authority }),
    apiJsonWithTimeout(directoryOwnedPath("provider/auth", options), timeoutMilliseconds, { authority: options.authority }),
  ] as const
}

export function requireObjectResponse<T>(path: string, value: T): T & Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${path} returned an invalid object response`)
  }
  return value
}

function requireArrayResponse(path: string, value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${path} returned an invalid array response`)
  return value
}

function providerLoadIssue(
  resource: ProviderLoadIssue["resource"],
  error: unknown,
  detail: Partial<Pick<ProviderLoadIssue, "phase" | "providerID">> = {},
): ProviderLoadIssue {
  return {
    resource,
    ...detail,
    message: providerLoadErrorMessage(error),
  }
}

function providerLoadErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.body && typeof error.body === "object" && !Array.isArray(error.body)) {
    const body = error.body as Record<string, unknown>
    for (const value of [body.message, body.error, body.detail]) {
      if (typeof value === "string" && value.trim()) return value.trim()
    }
    if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) {
      const message = (body.data as Record<string, unknown>).message
      if (typeof message === "string" && message.trim()) return message.trim()
    }
  }
  return error instanceof Error ? error.message : String(error)
}

function configLoadIssue(resource: ConfigLoadIssue["resource"], cause: unknown): ConfigLoadIssue {
  return { resource, message: providerLoadErrorMessage(cause), cause }
}

function equalJsonSnapshot(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

function dedupeProviderLoadIssues(issues: ProviderLoadIssue[]): ProviderLoadIssue[] {
  return issues.filter(
    (issue, index) =>
      issues.findIndex(
        (candidate) =>
          candidate.resource === issue.resource &&
          candidate.phase === issue.phase &&
          candidate.providerID === issue.providerID &&
          candidate.message === issue.message,
      ) === index,
  )
}

export function providerProjectionIssues(value: Record<string, unknown>): ProviderLoadIssue[] {
  const issues = value.issues
  if (!Array.isArray(issues)) return []
  return issues.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return []
    const issue = candidate as Record<string, unknown>
    if (typeof issue.phase !== "string" || typeof issue.message !== "string") return []
    const providerID = typeof issue.providerID === "string" && issue.providerID.trim() ? issue.providerID : undefined
    const isCatalogIssue = issue.phase === "catalog.read" || (!providerID && issue.phase.startsWith("catalog."))
    return [
      {
        resource: (isCatalogIssue ? "catalog" : "provider") as ProviderLoadIssue["resource"],
        phase: issue.phase,
        ...(providerID ? { providerID } : {}),
        message: issue.message,
      },
    ]
  })
}

async function readConfigResource<T>(
  resource: ConfigLoadIssue["resource"],
  path: string,
  authority: ApiAuthority,
  timeoutMilliseconds: number,
  validate: (path: string, value: unknown) => T,
): Promise<{ value: T; issue?: never } | { value?: never; issue: ConfigLoadIssue }> {
  try {
    const value = await apiJsonWithTimeout(path, timeoutMilliseconds, { authority })
    return { value: validate(path, value) }
  } catch (error) {
    return { issue: configLoadIssue(resource, error) }
  }
}

/** Read a configuration without publishing it to the active worktree's projection. */
export function readConfigSnapshot(
  path: string,
  authority: ApiAuthority,
  timeoutMilliseconds = CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS,
) {
  return readConfigResource("config", path, authority, timeoutMilliseconds, requireObjectResponse)
}

export function beginConfigSnapshotRead(
  path: string,
  authority: ApiAuthority,
  ownsScope: () => boolean,
  timeoutMilliseconds = CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS,
) {
  const sequence = ++configSnapshotReadSequence
  const commitRevision = currentConfigCommitRevision()
  const owns = () => sequence === configSnapshotReadSequence && currentConfigCommitRevision() === commitRevision && ownsScope()
  const result = readConfigSnapshot(path, authority, timeoutMilliseconds).then((result) => {
    if (owns()) {
      batch(() => {
        if (result.value) setConfigSnapshot(result.value)
        setAppStore("configLoadIssues", result.issue ? [result.issue] : [])
      })
    }
    return result
  })
  return { result, owns }
}

export async function loadConfigInfo(
  timeoutMilliseconds = CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS,
  options: LoadConfigInfoOptions = {},
): Promise<ConfigLoadIssue[]> {
  const scope = captureDirectoryLoad(options)
  assertApiAuthorityCurrent(scope.authority)
  const loadSequence = ++configInfoLoadSequence
  const configPath = scope.directory ? directoryOwnedPath("config", scope) : "global/config"
  const owns = () => loadSequence === configInfoLoadSequence && ownsDirectoryLoad(scope)
  const configRead = beginConfigSnapshotRead(configPath, scope.authority, owns, timeoutMilliseconds)
  const channelRead = scope.directory
    ? readConfigResource("channel", directoryOwnedPath("channel", scope), scope.authority, timeoutMilliseconds,
      (_path, value) => requireArrayResponse("channel", value)).then((result) => {
        if (owns()) {
          const previous = appStore.channelCatalog
          const previousEntries = previous?.directory === scope.directory && previous.authorityRevision === scope.authority.revision
            ? previous.entries
            : null
          setAppStore("channelCatalog", {
            directory: scope.directory,
            authorityRevision: scope.authority.revision,
            entries: result.value ?? previousEntries,
            failure: result.issue,
          })
        }
        return result
      })
    : undefined

  const [config, channel] = await Promise.all([configRead.result, channelRead])
  if (!owns()) return []
  if (!scope.directory) setAppStore("channelCatalog", null)
  const issues: ConfigLoadIssue[] = []
  if (configRead.owns()) {
    if (config.value) options.onAcceptedConfig?.(config.value)
    if (config.issue) issues.push(config.issue)
  }
  if (channel?.issue) issues.push(channel.issue)
  return issues
}

type UsageFailure = Extract<ProviderAccountUsageResponse, { ok: false }>["error"]

/** Only a changed scope or a manual retry can restore a missing credential or capability. */
export function providerUsagePollDelay(failures: number, reason?: UsageFailure["code"] | number): number | null {
  if (reason === "PROVIDER_CREDENTIAL_REQUIRED" || reason === "PROVIDER_USAGE_UNSUPPORTED" ||
      reason === 401 || reason === 403) return null
  return Math.min(300_000, 60_000 * 2 ** Math.min(failures, 3))
}

export function requireProviderReload(issues: readonly ProviderLoadIssue[]): void {
  if (issues.length) throw new Error(issues.map(issue => issue.message).join("\n"))
}

export async function loadProviderInfo(
  timeoutMilliseconds = CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS,
  options: DirectoryOwnedLoadOptions = {},
): Promise<ProviderLoadIssue[]> {
  options = captureDirectoryLoad(options)
  assertApiAuthorityCurrent(options.authority)
  const loadSequence = ++providerInfoLoadSequence
  const directory = String(options.directory || "").trim()
  if (!directory) {
    const [providerResult, authResult, configResult] = await Promise.allSettled([
      apiJsonWithTimeout<GlobalProvidersListResponse>("global/providers", timeoutMilliseconds, { authority: options.authority }),
      apiJsonWithTimeout("global/providers/auth", timeoutMilliseconds, { authority: options.authority }),
      loadConfigInfo(timeoutMilliseconds, options),
    ])
    if (
      !isApiAuthorityCurrent(options.authority) ||
      loadSequence !== providerInfoLoadSequence ||
      !ownsDirectoryLoad(options)
    )
      return []
    const issues: ProviderLoadIssue[] = []
    let providerCatalog: ProviderListResponse | undefined
    let providerAuth: ProviderAuthResponse | undefined
    if (providerResult.status === "fulfilled") {
      try {
        const response = requireObjectResponse("global/providers", providerResult.value)
        providerCatalog = requireObjectResponse("global/providers.catalog", response.catalog)
        issues.push(...providerProjectionIssues(providerCatalog))
      } catch (error) {
        issues.push(providerLoadIssue("catalog", error))
      }
    } else {
      issues.push(providerLoadIssue("catalog", providerResult.reason))
    }
    if (authResult.status === "fulfilled") {
      try {
        providerAuth = decodeProviderAuth(authResult.value)
      } catch (error) {
        issues.push(providerLoadIssue("auth", error))
      }
    } else {
      issues.push(providerLoadIssue("auth", authResult.reason))
    }
    const settledIssues = dedupeProviderLoadIssues(issues)
    const catalogChanged = providerCatalog !== undefined && !equalJsonSnapshot(appStore.providerCatalog, providerCatalog)
    const authChanged = providerAuth !== undefined && !equalJsonSnapshot(appStore.providerAuth, providerAuth)
    const issuesChanged = !equalJsonSnapshot(appStore.providerLoadIssues, settledIssues)
    if (catalogChanged || authChanged || issuesChanged) {
      setAppStore({
        ...(catalogChanged && providerCatalog ? { providerCatalog } : {}),
        ...(authChanged && providerAuth ? { providerAuth } : {}),
        ...(issuesChanged ? { providerLoadIssues: settledIssues } : {}),
        ...((catalogChanged || authChanged) && {
          providerAuthRefreshRevision: appStore.providerAuthRefreshRevision + 1,
        }),
      })
    }
    const configIssues: ProviderLoadIssue[] = configResult.status === "fulfilled"
      ? configResult.value.map(({ message }) => ({ resource: "config", message }))
      : [providerLoadIssue("config", configResult.reason)]
    return [...settledIssues, ...configIssues]
  }
  const [catalogResult, authResult] = await Promise.allSettled(providerInfoRequests(timeoutMilliseconds, options))
  if (!isApiAuthorityCurrent(options.authority) || loadSequence !== providerInfoLoadSequence || !ownsDirectoryLoad(options))
    return []
  const issues: ProviderLoadIssue[] = []
  let providerCatalog: ProviderListResponse | undefined
  let providerAuth: ProviderAuthResponse | undefined
  if (catalogResult.status === "fulfilled") {
    try {
      providerCatalog = requireObjectResponse("provider", catalogResult.value)
      issues.push(...providerProjectionIssues(providerCatalog))
    } catch (error) {
      issues.push(providerLoadIssue("catalog", error))
    }
  } else {
    issues.push(providerLoadIssue("catalog", catalogResult.reason))
  }
  if (authResult.status === "fulfilled") {
    try {
      providerAuth = decodeProviderAuth(authResult.value)
    } catch (error) {
      issues.push(providerLoadIssue("auth", error))
    }
  } else {
    issues.push(providerLoadIssue("auth", authResult.reason))
  }
  const settledIssues = dedupeProviderLoadIssues(issues)
  const catalogChanged = providerCatalog !== undefined && !equalJsonSnapshot(appStore.providerCatalog, providerCatalog)
  const authChanged = providerAuth !== undefined && !equalJsonSnapshot(appStore.providerAuth, providerAuth)
  const issuesChanged = !equalJsonSnapshot(appStore.providerLoadIssues, settledIssues)
  if (catalogChanged || authChanged || issuesChanged) {
    setAppStore({
      ...(catalogChanged && providerCatalog ? { providerCatalog } : {}),
      ...(authChanged && providerAuth ? { providerAuth } : {}),
      ...(issuesChanged ? { providerLoadIssues: settledIssues } : {}),
      ...((catalogChanged || authChanged) && {
        providerAuthRefreshRevision: appStore.providerAuthRefreshRevision + 1,
      }),
    })
  }
  return settledIssues
}

/**
 * Reconcile both configuration and directory-scoped provider availability
 * together when live server config or global runtime state changes so existing
 * drafts never display a newly connected model as unavailable until picker open.
 */
export async function refreshWorkspaceConfigurationAndProviders(
  directory: string,
  options: { authority?: ApiAuthority; timeoutMilliseconds?: number } = {},
): Promise<void> {
  const authority = options.authority ?? captureApiAuthority()
  const timeoutMilliseconds = options.timeoutMilliseconds ?? CONFIG_INFO_LOAD_TIMEOUT_MILLISECONDS
  const targetDirectory = String(directory || "").trim()
  const refreshSeq = ++workspaceConfigRefreshSequence
  setPendingWorkspaceProviderRefresh({
    authorityRevision: authority.revision,
    directory: targetDirectory,
  })
  try {
    if (!targetDirectory) {
      await loadProviderInfo(timeoutMilliseconds, { authority, directory: "" })
      return
    }
    const [configResult, providerResult] = await Promise.allSettled([
      loadConfigInfo(timeoutMilliseconds, { authority, directory: targetDirectory }),
      loadProviderInfo(timeoutMilliseconds, { authority, directory: targetDirectory }),
    ])
    if (configResult.status === "rejected") throw configResult.reason
    if (providerResult.status === "rejected") throw providerResult.reason
  } finally {
    if (refreshSeq === workspaceConfigRefreshSequence) {
      setPendingWorkspaceProviderRefresh(null)
    }
  }
}
