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

type ComputerHealthCheck = {
  name: string
  status: string
  message: string
  data?: unknown
}

export type ComputerHealthReport = {
  schema_version?: string
  driver_version?: string
  platform?: string
  overall?: string
  checks?: ComputerHealthCheck[]
  [key: string]: unknown
}

export type ComputerHealthSummary = {
  status: "ok" | "degraded"
  overall: string
  version: string
  platform: string
  issues: ComputerHealthCheck[]
}

export function summarizeComputerHealth(report: ComputerHealthReport): ComputerHealthSummary {
  const checks = Array.isArray(report.checks)
    ? report.checks.filter(
        (check): check is ComputerHealthCheck =>
          Boolean(check) &&
          typeof check === "object" &&
          typeof check.name === "string" &&
          typeof check.status === "string" &&
          typeof check.message === "string",
      )
    : []
  const issues = checks.filter((check) => {
    const normalized = check.status.trim().toLowerCase()
    return normalized !== "pass" && normalized !== "skip" && normalized !== "ok"
  })
  const overall =
    typeof report.overall === "string" && report.overall.trim()
      ? report.overall.trim()
      : issues.length > 0
        ? "degraded"
        : "ok"
  const status = overall.toLowerCase() === "ok" && issues.length === 0 ? "ok" : "degraded"
  return {
    status,
    overall,
    version:
      typeof report.driver_version === "string" && report.driver_version.trim()
        ? report.driver_version.trim()
        : "unknown",
    platform: typeof report.platform === "string" && report.platform.trim() ? report.platform.trim() : "native",
    issues,
  }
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
