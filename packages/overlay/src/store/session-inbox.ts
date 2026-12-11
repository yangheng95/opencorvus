import { createStore, produce } from "solid-js/store"

export type SessionInboxLane = "next_turn" | "next_step"
export type BusyEnterBehavior = "queue" | "steer"

export interface SessionInboxEntry {
  id: string
  sessionID: string
  requestID?: string
  lane: SessionInboxLane
  sourceKind: "user" | "mission" | "goal_controller" | "subagent" | "tool_context"
  author: string
  agent: string
  model?: { providerID: string; modelID: string }
  parts: Array<Record<string, any>>
  metadata?: Record<string, unknown>
  textPreview: string
  editable: boolean
  attachmentCount: number
  timeCreated: number
  timeUpdated: number
}

export interface SessionInboxCapabilities {
  enqueue: boolean
  edit: boolean
  remove: boolean
  reorder: boolean
  steer: boolean
  resume: boolean
  clear: boolean
}

export interface SessionInboxView {
  sessionID: string
  revision: number
  nextTurn: SessionInboxEntry[]
  nextStep: SessionInboxEntry[]
  parked: boolean
  capabilities: SessionInboxCapabilities
}

export interface PendingInboxSubmission {
  requestID: string
  sessionID: string
  lane: SessionInboxLane
  textPreview: string
  attachmentCount: number
  createdAt: number
}

const BUSY_ENTER_STORAGE_KEY = "opencorvus.overlay.busyEnterBehavior"

function loadBusyEnterBehavior(): BusyEnterBehavior {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "queue"
    const stored = window.localStorage.getItem(BUSY_ENTER_STORAGE_KEY)
    return stored === "steer" ? "steer" : "queue"
  } catch {
    return "queue"
  }
}

function saveBusyEnterBehavior(behavior: BusyEnterBehavior): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    window.localStorage.setItem(BUSY_ENTER_STORAGE_KEY, behavior)
  } catch {
    // Storage may be unavailable in restricted contexts; in-memory state remains active.
  }
}

export interface SessionInboxStoreState {
  views: Record<string, SessionInboxView>
  pendingSubmissions: Record<string, PendingInboxSubmission[]>
  busyEnterBehavior: BusyEnterBehavior
}

export const [sessionInboxStore, setSessionInboxStore] = createStore<SessionInboxStoreState>({
  views: {},
  pendingSubmissions: {},
  busyEnterBehavior: loadBusyEnterBehavior(),
})

export function isSessionInboxView(value: unknown): value is SessionInboxView {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.sessionID === "string" &&
    record.sessionID.length > 0 &&
    typeof record.revision === "number" &&
    Number.isFinite(record.revision) &&
    Array.isArray(record.nextTurn) &&
    Array.isArray(record.nextStep) &&
    typeof record.parked === "boolean" &&
    !!record.capabilities &&
    typeof record.capabilities === "object"
  )
}

export function applySessionInboxView(view: SessionInboxView, options?: { force?: boolean }): boolean {
  if (!isSessionInboxView(view)) return false
  const existing = sessionInboxStore.views[view.sessionID]
  if (existing && !options?.force && view.revision < existing.revision) {
    return false
  }
  const admittedRequestIDs = new Set<string>()
  for (const entry of view.nextTurn) {
    if (entry.requestID) admittedRequestIDs.add(entry.requestID)
  }
  for (const entry of view.nextStep) {
    if (entry.requestID) admittedRequestIDs.add(entry.requestID)
  }

  setSessionInboxStore(
    produce((draft) => {
      draft.views[view.sessionID] = {
        sessionID: view.sessionID,
        revision: view.revision,
        nextTurn: view.nextTurn.map((entry) => ({
          ...entry,
          parts: Array.isArray(entry.parts) ? entry.parts.map((part) => ({ ...part })) : [],
        })),
        nextStep: view.nextStep.map((entry) => ({
          ...entry,
          parts: Array.isArray(entry.parts) ? entry.parts.map((part) => ({ ...part })) : [],
        })),
        parked: view.parked,
        capabilities: { ...view.capabilities },
      }
      const pending = draft.pendingSubmissions[view.sessionID]
      if (pending?.length && admittedRequestIDs.size > 0) {
        draft.pendingSubmissions[view.sessionID] = pending.filter(
          (item) => !admittedRequestIDs.has(item.requestID),
        )
      }
    }),
  )
  return true
}

export function addPendingInboxSubmission(entry: PendingInboxSubmission): void {
  setSessionInboxStore(
    produce((draft) => {
      const list = draft.pendingSubmissions[entry.sessionID] ?? []
      if (list.some((existing) => existing.requestID === entry.requestID)) return
      draft.pendingSubmissions[entry.sessionID] = [...list, entry]
    }),
  )
}

export function removePendingInboxSubmission(sessionID: string, requestID: string): void {
  setSessionInboxStore(
    produce((draft) => {
      const list = draft.pendingSubmissions[sessionID]
      if (!list?.length) return
      const next = list.filter((item) => item.requestID !== requestID)
      if (next.length === 0) {
        delete draft.pendingSubmissions[sessionID]
      } else {
        draft.pendingSubmissions[sessionID] = next
      }
    }),
  )
}

export function clearSessionInboxState(sessionID?: string): void {
  setSessionInboxStore(
    produce((draft) => {
      if (!sessionID) {
        draft.views = {}
        draft.pendingSubmissions = {}
        return
      }
      delete draft.views[sessionID]
      delete draft.pendingSubmissions[sessionID]
    }),
  )
}

export function sessionInboxView(sessionID: string): SessionInboxView | undefined {
  return sessionID ? sessionInboxStore.views[sessionID] : undefined
}

export function sessionPendingInboxSubmissions(sessionID: string): PendingInboxSubmission[] {
  return sessionID ? (sessionInboxStore.pendingSubmissions[sessionID] ?? []) : []
}

export function sessionInboxHasPending(sessionID: string): boolean {
  const view = sessionInboxView(sessionID)
  if (!view) return sessionPendingInboxSubmissions(sessionID).length > 0
  return view.nextTurn.length > 0 || view.nextStep.length > 0 || sessionPendingInboxSubmissions(sessionID).length > 0
}

export function busyEnterBehavior(): BusyEnterBehavior {
  return sessionInboxStore.busyEnterBehavior
}

export function setBusyEnterBehavior(behavior: BusyEnterBehavior): void {
  const normalized: BusyEnterBehavior = behavior === "steer" ? "steer" : "queue"
  setSessionInboxStore("busyEnterBehavior", normalized)
  saveBusyEnterBehavior(normalized)
}

export function laneForBusyEnterBehavior(behavior: BusyEnterBehavior, inverted = false): SessionInboxLane {
  const effective: BusyEnterBehavior = inverted
    ? behavior === "queue"
      ? "steer"
      : "queue"
    : behavior
  return effective === "steer" ? "next_step" : "next_turn"
}
