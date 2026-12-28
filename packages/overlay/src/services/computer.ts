import type { ComputerHealthReport } from "@opencorvus-ai/sdk"
import { ApiError, apiJson, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"

export type ComputerIdentity = {
  sessionID: string
  computerID?: string
}

type ComputerActiveTarget = {
  pid: number
  windowId: string
  appName: string
  title: string
}

export type ComputerOwner = Readonly<ComputerIdentity & { directory: string; authority: ApiAuthority }>

export type ComputerOwnership = {
  sessionId: string
  ownerSessionID: string
  ownership: "human" | "agent"
  effectiveScope: "window" | "desktop"
  desktopUnlocked: boolean
  driverVersion: string
  activeTarget?: ComputerActiveTarget
  desktopPreserved?: true
  freshObservationRequired?: true
}

export type { ComputerHealthReport }

type HealthFacts = Pick<ComputerHealthReport, "driver_version" | "platform" | "overall" | "checks" | "readiness">

function remediationKey(platform: string, issues: HealthFacts["checks"]) {
  const failed = new Set(issues.map((issue) => issue.name))
  if (failed.has("bundle_identity")) return "automation.computer.readiness.identity"
  if (failed.has("windowserver_connection")) return "automation.computer.readiness.desktop_session"
  if (platform === "darwin") {
    const control = failed.has("tcc_accessibility") || failed.has("ax_capability")
    const capture = failed.has("tcc_screen_recording") || failed.has("screen_capture_capability")
    if (control && capture) return "automation.computer.readiness.macos"
    if (control) return "automation.computer.readiness.accessibility"
    if (capture) return "automation.computer.readiness.screen_recording"
  }
  return "automation.computer.readiness.permissions"
}

export function summarizeComputerHealth(report: HealthFacts) {
  const { overall, platform, readiness } = report
  const issues = report.checks.filter((check) => check.status !== "pass" && check.status !== "skip")
  const ready = readiness.discovery && readiness.capture && readiness.control
  const status = overall === "ok" && ready && issues.length === 0 ? "ok" : "degraded"
  const facts = { overall, version: report.driver_version, platform, readiness, issues }
  return status === "ok"
    ? { ...facts, status } as const
    : { ...facts, status, remediationKey: remediationKey(platform, issues) } as const
}

type OwnershipResult =
  | { kind: "active"; ownership: ComputerOwnership }
  | { kind: "ended"; code: "COMPUTER_SESSION_NOT_FOUND" }
  | { kind: "mismatch"; code: "COMPUTER_SESSION_IDENTITY_MISMATCH" }

async function request(path: string, identity: ComputerOwner): Promise<OwnershipResult> {
  try {
    const { directory, authority, sessionID, computerID } = identity
    const ownership = await apiJson<ComputerOwnership>(directoryScopedPath(`computer/${path}`, directory), {
      authority,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionID, computerID }),
    })
    return { kind: "active", ownership }
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      const body = error.body
      if (body && typeof body === "object" && "error" in body && Array.isArray(body.error)) {
        const code = body.error[0]?.code
        if (code === "COMPUTER_SESSION_NOT_FOUND") return { kind: "ended", code }
        if (code === "COMPUTER_SESSION_IDENTITY_MISMATCH") return { kind: "mismatch", code }
      }
    }
    throw error
  }
}

export function getComputerHealth(
  options: { directory?: string; authority?: ApiAuthority; signal?: AbortSignal } = {},
): Promise<ComputerHealthReport> {
  const path = options.directory
    ? directoryScopedPath("computer/health", options.directory, "computer health")
    : "computer/health"
  return apiJson<ComputerHealthReport>(path, {
    method: "GET",
    authority: options.authority,
    signal: options.signal,
  })
}

export function getComputerOwnership(identity: ComputerOwner) {
  return request("status", identity)
}

export function takeOverComputer(identity: ComputerOwner) {
  return request("takeover", identity)
}

export function returnComputerControl(identity: ComputerOwner) {
  return request("return", identity)
}
