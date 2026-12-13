import { apiJson } from "./api"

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

function request(path: string, identity: ComputerIdentity) {
  return apiJson<ComputerOwnership>(`computer/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sessionID: identity.sessionID,
      ...(identity.computerID ? { computerID: identity.computerID } : {}),
      ...(identity.displayID ? { displayID: identity.displayID } : {}),
    }),
  })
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
