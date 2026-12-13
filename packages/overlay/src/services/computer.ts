import { ApiError, apiJson } from "./api"

export type ComputerIdentity = {
  sessionID: string
  computerID?: string
  displayID?: string
}

export type ComputerActiveTarget = {
  pid: number
  windowId: number
  appName: string
  title: string
}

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

export type ComputerHealthReport = {
  available?: boolean
  driver_version?: string
  platform?: string
  accessibility_granted?: boolean
  screen_recording_granted?: boolean
  [key: string]: unknown
}

async function request(path: string, identity: ComputerIdentity): Promise<ComputerOwnership | null> {
  try {
    return await apiJson<ComputerOwnership>(`computer/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(identity),
    })
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) {
      const body = error.body
      if (body && typeof body === "object" && "error" in body && Array.isArray(body.error)) {
        const code = body.error[0]?.code
        if (code === "COMPUTER_SESSION_NOT_FOUND" || code === "COMPUTER_SESSION_IDENTITY_MISMATCH") return null
      }
    }
    throw error
  }
}

export function getComputerHealth(): Promise<ComputerHealthReport> {
  return apiJson<ComputerHealthReport>("computer/health", { method: "GET" })
}

export function getComputerOwnership(identity: ComputerIdentity) {
  return request("status", identity)
}

export function takeOverComputer(identity: ComputerIdentity) {
  return request("takeover", identity)
}

export function returnComputerControl(identity: ComputerIdentity) {
  return request("return", identity)
}
