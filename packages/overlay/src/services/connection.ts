import type { ManagedServerOutcome, OverlayServerInfo } from "@opencorvus-ai/transport-protocol"
// ── Connection Service ──
// Responsibilities:
// - Sync local server URL from Tauri native invoke
// - Restart local managed server via Tauri
// - Check server connection via global/health endpoint
// - Maintain a periodic connection monitor loop
// This module owns connection status and exposes typed helpers.
// Render-side effects (DOM badge updates) remain
// this module updates the Solid appStore.connectionStatus.

import {
  apiJson,
  configure as configureApi,
  captureApiAuthority,
  assertApiAuthorityCurrent,
  isApiAuthorityCurrent,
  onAuthChange,
  renewApiAuthority,
  type ApiAuthority,
} from "./api"
import type { GlobalHealthResponse } from "@opencorvus-ai/sdk"
import { batch } from "solid-js"
import { appStore, setAppStore, setConnectionStatus } from "../store/app"
import { settingsStore, setSettingsStore, saveSettings } from "../store/settings"
import { getHostTransport } from "./host-transport-runtime"
import { makeMonitorTick } from "./monitor-tick"
import { createVisibilityInterval, type VisibilityInterval } from "../utils/visibility-interval"
import { formatErrorDetails, reportError } from "./diagnostics"
import { t } from "../utils/i18n"
import { retireConnectionProjections } from "./connection-projection"
import { retireComposerModel } from "./composer-model"

// ── Helpers ──

const MANAGED_SERVER_DIAGNOSTIC_ID = "system:managed-server"

onAuthChange(() => setAppStore("coreVersion", ""))

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Whether the active host exposes the managed local-server lifecycle. */
function hostOwnsLocalServer(): boolean {
  const commands = getHostTransport().capabilities.nativeCommands
  return commands["server.info"] && commands["server.restart"]
}

function normalizeUrl(value: string | undefined, fallback: string): string {
  const input = typeof value === "string" && value.trim() ? value.trim() : fallback
  return input.replace(/\/+$/, "")
}

function isManagedLocalServerUrl(value: string): boolean {
  const input = typeof value === "string" && value.trim() ? value.trim() : settingsStore.serverUrl
  try {
    const url = new URL(input)
    return url.protocol.startsWith("http") && ["127.0.0.1", "localhost"].includes(url.hostname)
  } catch {
    return false
  }
}

function usesManagedLocalServer(): boolean {
  return settingsStore.autoServer && isManagedLocalServerUrl(settingsStore.serverUrl)
}

/** Whether this host owns the currently configured local backend process. */
export function canRestartManagedLocalServer(): boolean {
  return hostOwnsLocalServer() && usesManagedLocalServer()
}

function errorSummary(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

function sidecarLogPath(info: LocalServerInfo | null | undefined): string {
  const value = info?.sidecarLogPath
  return typeof value === "string" && value.trim() ? value.trim() : ""
}

function managedServerDetails(input: { error?: unknown; info?: LocalServerInfo | null; probeError?: unknown }): string {
  const parts: string[] = []
  if (input.info) {
    parts.push(`server url: ${input.info.url}`)
    if (typeof input.info.pid === "number") parts.push(`server pid: ${input.info.pid}`)
    const logPath = sidecarLogPath(input.info)
    if (logPath) parts.push(`sidecar log: ${logPath}`)
  }
  if (input.error !== undefined) {
    parts.push(`native error:\n${formatErrorDetails(input.error) || errorSummary(input.error)}`)
  }
  if (input.probeError !== undefined) {
    parts.push(`health probe error:\n${formatErrorDetails(input.probeError) || errorSummary(input.probeError)}`)
  }
  return parts.filter(Boolean).join("\n\n")
}

function reportManagedServerFailure(input: {
  title?: string
  error?: unknown
  info?: LocalServerInfo | null
  probeError?: unknown
}): void {
  const summary = errorSummary(input.error ?? input.probeError ?? "unknown error")
  reportError({
    id: MANAGED_SERVER_DIAGNOSTIC_ID,
    title: input.title ?? t("diagnostics.managed_server_failed_title"),
    message: t("diagnostics.managed_server_failed_body", { error: summary }),
    details: managedServerDetails(input),
  })
}

// ── Public: sync server URL from Tauri overlay_server_info ──

export type LocalServerInfo = OverlayServerInfo

function managedResult(outcome: ManagedServerOutcome, title?: string): LocalServerInfo | null {
  switch (outcome.kind) {
    case "ready":
      return outcome.value
    case "external":
      return null
    case "failed": {
      const { executionId, stage, detail, logPath, recovery } = outcome.value
      const evidence = [
        detail,
        executionId,
        stage,
        logPath,
        recovery.kind,
        recovery.kind === "failed" && recovery.detail,
      ]
      reportManagedServerFailure({ title, error: new Error(evidence.filter(Boolean).join("\n")) })
      return null
    }
  }
}

/** Look up the local server only while this connection is managed. */
export async function localServerInfo(authority = captureApiAuthority()): Promise<LocalServerInfo | null> {
  if (!canRestartManagedLocalServer()) return null
  assertApiAuthorityCurrent(authority)
  try {
    const outcome = await getHostTransport().native({ kind: "server.info" })
    assertApiAuthorityCurrent(authority)
    if (!usesManagedLocalServer()) return null
    return managedResult(outcome)
  } catch (error) {
    if (!isApiAuthorityCurrent(authority)) throw error
    if (!usesManagedLocalServer()) return null
    reportManagedServerFailure({ error })
    return null
  }
}

export interface SyncLocalServerUrlOptions {
  authority?: ApiAuthority
}

async function confirmManagedConnection(
  info: LocalServerInfo,
  authority: ApiAuthority,
  rotated: boolean,
): Promise<LocalServerInfo | null> {
  assertApiAuthorityCurrent(authority)
  if (!usesManagedLocalServer()) return null
  const next = normalizeUrl(info.url, settingsStore.serverUrl)
  const changed = next !== normalizeUrl(settingsStore.serverUrl, settingsStore.serverUrl)
  const publish = () =>
    batch(() => {
      if (changed || rotated) {
        retireConnectionProjections(false)
        retireComposerModel(false)
      }
      setSettingsStore("serverUrl", next)
      configureApi({ serverUrl: next, managedRotation: true })
      if (rotated && !changed) renewApiAuthority()
      if (changed || rotated) setConnectionStatus("connecting")
      setAppStore("serverPid", typeof info.pid === "number" ? info.pid : undefined)
    })
  if (!changed) {
    publish()
    return info
  }
  try {
    await saveSettings({
      overrides: { serverUrl: next },
      prepare: async () => ({
        assertCurrent: () => {
          assertApiAuthorityCurrent(authority)
          // A manual save of the same endpoint keeps the API revision.
          if (!usesManagedLocalServer()) throw new DOMException("Server ownership changed", "AbortError")
        },
        release: () => {},
      }),
      onConfirmed: () => {
        publish()
        return undefined
      },
    })
    return info
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError" && !usesManagedLocalServer()) return null
    throw error
  }
}

/**
 * Sync the managed local server URL from Tauri.
 * Returns the server info on success, null if not applicable.
 */
export async function syncLocalServerUrl(options: SyncLocalServerUrlOptions = {}): Promise<LocalServerInfo | null> {
  const authority = options.authority ?? captureApiAuthority()
  const previousPid = appStore.serverPid
  const info = await localServerInfo(authority)
  if (!info) return null
  // Stash the sidecar PID even when the URL hasn't changed — overlay restart
  // / hot reload can land in a fresh process whose PID is the only thing
  // that's different from the in-memory app store.
  return confirmManagedConnection(
    info,
    authority,
    typeof previousPid === "number" && typeof info.pid === "number" && previousPid !== info.pid,
  )
}

/**
 * Restart the managed local server via Tauri.
 * Returns the new server info on success, null if not applicable.
 */
export async function restartLocalServer(): Promise<LocalServerInfo | null> {
  if (!canRestartManagedLocalServer()) return null
  const authority = captureApiAuthority()
  let outcome: ManagedServerOutcome
  try {
    outcome = await getHostTransport().native({ kind: "server.restart" })
  } catch (error) {
    if (!isApiAuthorityCurrent(authority)) throw error
    if (!usesManagedLocalServer()) return null
    reportManagedServerFailure({ title: t("diagnostics.managed_server_restart_failed_title"), error })
    return null
  }
  return publishManagedServerOutcome(outcome, authority)
}

/** Restart and updater recovery both replace the current managed occurrence. */
export async function publishManagedServerOutcome(
  outcome: ManagedServerOutcome,
  authority: ApiAuthority,
): Promise<LocalServerInfo | null> {
  assertApiAuthorityCurrent(authority)
  if (!canRestartManagedLocalServer()) return null
  const info = managedResult(
    outcome,
    outcome.kind === "failed" ? t("diagnostics.managed_server_restart_failed_title") : undefined,
  )
  if (!info) return null
  try {
    return await confirmManagedConnection(info, authority, true)
  } catch (error) {
    if (!isApiAuthorityCurrent(authority)) throw error
    // The acknowledged native restart is a real occurrence even when preference persistence failed.
    retireConnectionProjections(false)
    renewApiAuthority()
    setAppStore("serverPid", typeof info.pid === "number" ? info.pid : undefined)
    setConnectionStatus("offline")
    reportManagedServerFailure({ title: t("diagnostics.managed_server_restart_failed_title"), error, info })
    return null
  }
}

// ── Public: check connection ──

/**
 * Probe the server health endpoint.
 * server, 1 time otherwise. Updates appStore.connectionStatus.
 * Returns true when the server is reachable, false otherwise.
 */
export interface CheckConnectionOptions {
  /** Preserve an existing online presentation while a periodic probe is in flight. */
  background?: boolean
  authority?: ApiAuthority
  /** Synchronous receipt of the exact successful probe, before the caller resumes. */
  onHealthy?: (authority: ApiAuthority) => undefined
  /** Synchronous receipt of the current probe's terminal failure, with its original cause. */
  onUnavailable?: (authority: ApiAuthority, cause: unknown) => undefined
}

export async function checkConnection(options: CheckConnectionOptions = {}): Promise<boolean> {
  const managed = canRestartManagedLocalServer()
  if (options.authority) assertApiAuthorityCurrent(options.authority)
  let managedInfo: LocalServerInfo | null = null
  if (managed) {
    managedInfo = await syncLocalServerUrl({ authority: options.authority })
  }
  const authority = options.authority ?? captureApiAuthority()
  assertApiAuthorityCurrent(authority)
  if (!options.background || !appStore.connected) setConnectionStatus("connecting")

  const attempts = managed ? 8 : 1
  // A busy server can take longer than the startup probe to answer during
  // replay. Use the normal transport deadline for an already online web client.
  const onlineWebProbe = options.background && !managed && appStore.connected
  let lastError: unknown

  for (let i = 0; i < attempts; i++) {
    try {
      const health = await apiJson<GlobalHealthResponse>("global/health", {
        timeoutMilliseconds: onlineWebProbe ? undefined : 5000,
        authority,
      })
      if (!isApiAuthorityCurrent(authority)) return false
      if (typeof health?.healthy !== "boolean") {
        throw new TypeError("OpenCorvus health response must include a boolean healthy field.")
      }
      const paths = health.paths
      if (
        paths &&
        typeof paths.database === "string" &&
        typeof paths.data === "string" &&
        typeof paths.home === "string"
      ) {
        setAppStore("enginePaths", { database: paths.database, data: paths.data, home: paths.home })
      }
      if (!health.healthy) {
        const unavailable = health.databaseUnavailable
        const detail =
          unavailable && typeof unavailable === "object"
            ? `${String(unavailable.code || "database unavailable")}: ${String(unavailable.message || "")}`
            : "database unavailable"
        throw new Error(`OpenCorvus health probe reported an unavailable database: ${detail}`)
      }
      batch(() => {
        setAppStore("coreVersion", typeof health.version === "string" ? health.version : "")
        setConnectionStatus("online")
      })
      options.onHealthy?.(authority)
      return true
    } catch (e) {
      if (!isApiAuthorityCurrent(authority)) return false
      lastError = e
      if (i >= attempts - 1) break
      await wait(350)
      if (!isApiAuthorityCurrent(authority)) return false
    }
  }

  if (!isApiAuthorityCurrent(authority)) return false
  batch(() => {
    setAppStore("coreVersion", "")
    setConnectionStatus("offline")
  })
  console.warn("[connection] connection failed", String(lastError))
  if (managed) {
    reportManagedServerFailure({ info: managedInfo, probeError: lastError })
  }
  options.onUnavailable?.(authority, lastError)
  return false
}

// ── Connection monitor ──

let connectionMonitor: { interval: VisibilityInterval; tick: () => Promise<void> } | null = null
let _monitorGeneration = 0

/**
 * Start a periodic connection monitor that probes every 10 s while visible.
 * It reloads server-backed projections after an offline recovery or managed
 * sidecar process replacement. Safe to call multiple times.
 * On successful reconnect the caller is responsible for reloading data; this
 * function only updates the connection status store. In the current
 * migration phase the () owns the reconnect data-loading
 * side-effects; this function drives the Solid store status signal.
 */
export function startConnectionMonitor(
  onReconnect: () => void | Promise<void>,
  isRecoveryComplete: () => boolean,
  intervalMs = 10_000,
): void {
  stopConnectionMonitor()
  const generation = ++_monitorGeneration
  const isCurrent = () => generation === _monitorGeneration
  // audit-2026-04-29 W2-V24 — re-entrance-guarded tick lives in
  // services/monitor-tick.ts so the no-overlap contract is
  // testable.
  const tick = makeMonitorTick({
    isCurrent,
    isHidden: () => typeof document !== "undefined" && document.hidden,
    isConnected: () => appStore.connected,
    isRecoveryComplete,
    connectionIdentity: () => appStore.serverPid,
    check: async () => {
      const ok = await checkConnection({ background: true })
      return isCurrent() ? ok : false
    },
    onReconnect: async () => {
      if (!isCurrent()) return
      await onReconnect()
    },
  })
  const interval = createVisibilityInterval(tick, intervalMs)
  connectionMonitor = { interval, tick }
  interval.start()
}

export function retryBackendConnection(): Promise<void> | undefined {
  return connectionMonitor?.tick()
}

/**
 * Stop the connection monitor loop.
 * Safe to call even when no monitor is running.
 */
export function stopConnectionMonitor(): void {
  _monitorGeneration += 1
  connectionMonitor?.interval.dispose()
  connectionMonitor = null
}
