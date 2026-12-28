import { discoveryScope, discoverySignal, updateDismissal } from "./discovery-state"
import {
  importMcpDiscoveryBatches, isActionableMcpDiscoveryItem, type McpDiscoveryImportOutcome, type McpDiscoveryReceipt,
} from "@opencorvus-ai/transport-protocol"
import { batch, createSignal } from "solid-js"
import { appStore } from "../store/app"
import { settingsStore } from "../store/settings"
import {
  ApiAuthorityChangedError,
  apiJson,
  captureApiAuthority,
  type ApiAuthority,
} from "./api"
import { loadMcpStatus, loadProjectMcpStatus } from "./extensions"
import { activeDirectory } from "./workspace"
import { formatErrorDetails } from "../utils/error-details"
import { t } from "../utils/i18n"
import { AppLog } from "../utils/log"

export type ExternalMcpEcosystem = "claude" | "codex" | "dsh" | "cursor"

export type ExternalMcpDiscoveryStatus =
  | "importable"
  | "name_conflict"
  | "already_configured"
  | "native_equivalent"
  | "unsupported"

interface ExternalMcpNativeEquivalent {
  kind: "tool" | "skill"
  id: string
  title: string
}

export interface ExternalMcpDiscoveryItem {
  id: string
  fingerprint: string
  name: string
  suggestedTargetName: string
  ecosystem: ExternalMcpEcosystem
  sourceScope: "global" | "project"
  sourceLabel: string
  sourcePath: string
  transport: "stdio" | "streamable-http" | "sse" | "unknown"
  summary: string
  envVarNames: string[]
  missingEnvVars: string[]
  status: ExternalMcpDiscoveryStatus
  reason?: string
  nativeEquivalent?: ExternalMcpNativeEquivalent
  recommendedTargetScope: "global" | "project"
  dismissed: boolean
}

export interface ExternalMcpDiscoveryReport {
  scannedAt: number
  scope: "project" | "global"
  items: ExternalMcpDiscoveryItem[]
  issues: Array<{ sourcePath: string; message: string }>
}

export interface ExternalMcpImportResult extends McpDiscoveryImportOutcome {
  refreshIssues: string[]
}

export function externalMcpImportDetails({ skipped, partial }: McpDiscoveryImportOutcome): string {
  const details: string[] = []
  if (partial) {
    details.push(t("mcp.discovery.import_failed"), partial.message, partial.failedTargetIDs.join(", "))
    if (partial.unattemptedTargetIDs.length) {
      details.push(t("rsi.plan.not_started") + " · " + partial.unattemptedTargetIDs.join(", "))
    }
  }
  for (const entry of skipped) details.push(`${entry.targetID}: ${entry.reason}`)
  return details.join("\n")
}

interface ExternalMcpSnapshot {
  authorityRevision: number
  directory: string
  directoryEpoch: number
  report: ExternalMcpDiscoveryReport
}

const [mcpDiscoverySnapshot, setMcpDiscoverySnapshot] = createSignal<ExternalMcpSnapshot | null>(null)
const [scanningExternalMcp, setScanningExternalMcp] = discoverySignal(false)
const [busyExternalMcpIDs, setBusyExternalMcpIDs] = discoverySignal<Set<string>>(new Set())
const [importingAllExternalMcp, setImportingAllExternalMcp] = discoverySignal(false)
const [externalMcpError, setExternalMcpError] = discoverySignal<string | null>(null)
const [externalMcpScanError, setExternalMcpScanError] = discoverySignal<string | null>(null)
export { externalMcpScanError }

let mcpScanSequence = 0
let mcpScanController: AbortController | undefined

function mcpDiscoveryScopedPath(subpath: string, directory: string): string {
  const trimmed = directory.trim()
  if (trimmed) {
    return `mcp/${subpath}?directory=${encodeURIComponent(trimmed)}`
  }
  return `global/mcp/${subpath}`
}

export function ecosystemDisplayLabel(ecosystem: ExternalMcpEcosystem | "agents"): string {
  switch (ecosystem) {
    case "claude":
      return "Claude"
    case "codex":
      return "Codex"
    case "dsh":
      return "DSH"
    case "cursor":
      return "Cursor"
    case "agents":
      return "Agents"
  }
}

export function currentExternalMcpDiscoveryReport(directoryOverride?: string): ExternalMcpDiscoveryReport | null {
  const snap = mcpDiscoverySnapshot()
  if (!snap || !appStore.connected) return null
  const authority = captureApiAuthority()
  const expectedDir = (directoryOverride ?? activeDirectory()).trim()
  if (snap.authorityRevision !== authority.revision || snap.directoryEpoch !== settingsStore.directoryEpoch || snap.directory !== expectedDir) {
    return null
  }
  return snap.report
}

export function isExternalMcpScanning(): boolean {
  return scanningExternalMcp()
}

export function isExternalMcpTargetBusy(targetID?: string): boolean {
  if (importingAllExternalMcp()) return true
  return targetID ? busyExternalMcpIDs().has(targetID) : busyExternalMcpIDs().size > 0
}

export function currentExternalMcpError(): string | null {
  return externalMcpError()
}

export function clearExternalMcpError(): void {
  setExternalMcpError(null)
}

export interface BannerExternalMcpSummary {
  items: ExternalMcpDiscoveryItem[]
  fingerprints: string[]
  ecosystemsLabel: string
  sampleNames: string
}

export function selectBannerExternalMcpSummary(
  report: ExternalMcpDiscoveryReport | null,
): BannerExternalMcpSummary | null {
  if (!report) return null
  const actionable = report.items.filter(isActionableMcpDiscoveryItem)
  if (actionable.length === 0) return null

  const ecosystems = Array.from(new Set(actionable.map((item) => ecosystemDisplayLabel(item.ecosystem))))
  const sampleList = actionable.slice(0, 3).map((item) => item.name)
  const sampleNames =
    actionable.length > 3 ? `${sampleList.join(", ")} +${actionable.length - 3}` : sampleList.join(", ")

  return {
    items: actionable,
    fingerprints: Array.from(new Set(actionable.map((item) => item.fingerprint))),
    ecosystemsLabel: ecosystems.join(" / "),
    sampleNames,
  }
}

export async function scanExternalMcp(options?: {
  refresh?: boolean
  directory?: string
  authority?: ApiAuthority
}): Promise<ExternalMcpDiscoveryReport | null> {
  if (!appStore.connected) return null
  const { directory, authority, directoryEpoch, owns: ownsScope } = discoveryScope(options)
  if (!ownsScope()) return null
  const sequence = ++mcpScanSequence
  const owns = () => sequence === mcpScanSequence && ownsScope()
  mcpScanController?.abort()
  const controller = new AbortController()
  mcpScanController = controller

  setScanningExternalMcp(true)
  try {
    const base = mcpDiscoveryScopedPath("discovery", directory)
    const separator = base.includes("?") ? "&" : "?"
    const urlPath = options?.refresh ? `${base}${separator}refresh=true` : base
    const report = (await apiJson(urlPath, { authority, signal: controller.signal })) as ExternalMcpDiscoveryReport
    if (!owns() || controller.signal.aborted) return null

    batch(() => {
      setMcpDiscoverySnapshot({
        authorityRevision: authority.revision,
        directory,
        directoryEpoch,
        report,
      })
      setExternalMcpScanError(report.issues.map(issue => `${issue.sourcePath}: ${issue.message}`).join("\n") || null)
    })
    return report
  } catch (error) {
    if (
      owns() &&
      !controller.signal.aborted &&
      !(error instanceof ApiAuthorityChangedError) &&
      !(error instanceof DOMException && error.name === "AbortError")
    ) {
      setExternalMcpScanError(formatErrorDetails(error))
      AppLog.warn("external-mcp-discovery", "external MCP scan failed", {
        error: formatErrorDetails(error),
      })
    }
    return null
  } finally {
    if (mcpScanController === controller) mcpScanController = undefined
    if (owns()) setScanningExternalMcp(false)
  }
}

export async function dismissExternalMcpFingerprints(
  fingerprints: readonly string[],
  options?: { restore?: boolean; directory?: string; authority?: ApiAuthority },
): Promise<void> {
  const clean = Array.from(new Set(fingerprints.map((fp) => fp.trim()).filter(Boolean)))
  const { authority, directory, owns } = discoveryScope(options)
  if (!owns()) return
  try {
    const accepted = await updateDismissal({
      read: mcpDiscoverySnapshot,
      publish: setMcpDiscoverySnapshot,
      authorityRevision: authority.revision,
      directory,
      owns,
      fingerprints: clean,
      restore: options?.restore,
      submit: async () => {
        if (clean.length === 0) return
        await apiJson(mcpDiscoveryScopedPath("discovery/dismiss", directory), {
          authority,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fingerprints: clean, ...(options?.restore ? { restore: true } : {}) }),
        })
      },
    })
    if (!accepted || !owns()) return
    setExternalMcpError(null)
  } catch (error) {
    if (owns()) setExternalMcpError(formatErrorDetails(error))
  }
}

export async function importDiscoveredExternalMcp(input: {
  items: ReadonlyArray<{ targetID: string; targetName?: string }>
  targetScope?: "global" | "project"
  directory?: string
  authority?: ApiAuthority
}): Promise<ExternalMcpImportResult | null> {
  if (input.items.length === 0) return null
  const isBatch = input.items.length > 1
  const singleID = input.items[0]!.targetID
  if (isExternalMcpTargetBusy(isBatch ? undefined : singleID)) return null

  const { authority, directory, owns } = discoveryScope(input)
  if (!owns()) return null

  setExternalMcpError(null)
  if (isBatch) {
    setImportingAllExternalMcp(true)
  } else {
    setBusyExternalMcpIDs((prev) => new Set(prev).add(singleID))
  }

  try {
    const result = await importMcpDiscoveryBatches(input, request => {
      if (!owns()) throw new DOMException("Aborted", "AbortError")
      return apiJson<McpDiscoveryReceipt>(mcpDiscoveryScopedPath("discovery/import", directory), {
        authority,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      })
    }, formatErrorDetails)

    if (!owns()) return null
    const owner = { directory, authority, isCurrentDirectory: owns }
    const [statuses] = await Promise.all([
      Promise.allSettled(directory ? [loadProjectMcpStatus(owner), loadMcpStatus(owner)] : []),
      scanExternalMcp({ refresh: true, directory, authority }),
    ])
    if (!owns()) return null
    const refreshIssues = statuses.flatMap(status =>
      status.status === "rejected" ? [formatErrorDetails(status.reason)] : [])
    if (result.partial) setExternalMcpError(externalMcpImportDetails(result))
    return { ...result, refreshIssues }
  } catch (error) {
    if (owns()) {
      setExternalMcpError(formatErrorDetails(error))
    }
    return null
  } finally {
    if (owns() && isBatch) {
      setImportingAllExternalMcp(false)
    } else if (owns()) {
      setBusyExternalMcpIDs((prev) => {
        const next = new Set(prev)
        next.delete(singleID)
        return next
      })
    }
  }
}
