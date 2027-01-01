import type { SessionInboxEntry } from "@opencorvus-ai/sdk"
import { batch, untrack } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { activeSessionID, rootTaskSessionID } from "./board"
import { onAuthChange } from "../services/api-state"

export type SessionInboxLane = "next_turn" | "next_step"
export type BusyEnterBehavior = "queue" | "steer"

export type { SessionInboxEntry }

interface SessionInboxCapabilities {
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

export interface InboxEdit {
  id: string
  original: string
  text: string
}

interface SessionInboxStoreState {
  views: Record<string, SessionInboxView>
  pendingSubmissions: Record<string, PendingInboxSubmission[]>
  edits: Record<string, InboxEdit[]>
  busyEnterBehavior: BusyEnterBehavior
}

const [sessionInboxStore, setSessionInboxStore] = createStore<SessionInboxStoreState>({
  views: {},
  pendingSubmissions: {},
  edits: {},
  busyEnterBehavior: loadBusyEnterBehavior(),
})
export { sessionInboxStore }

onAuthChange(() => clearSessionInboxState())

const INACTIVE_VIEW_LIMIT = 64
const viewRecency = new Set<string>()

function pruneViews(draft: SessionInboxStoreState) {
  const selected = untrack(activeSessionID)
  const root = untrack(rootTaskSessionID)
  const inactive = [...viewRecency].filter(id =>
    id !== selected && id !== root && !draft.edits[id]?.length && !draft.pendingSubmissions[id]?.length)
  for (const id of inactive.slice(0, Math.max(0, inactive.length - INACTIVE_VIEW_LIMIT))) {
    viewRecency.delete(id)
    delete draft.views[id]
  }
}

export function entryEditableText(entry: SessionInboxEntry): string {
  return entry.parts
    .flatMap((part) => part?.type === "text" && typeof part.text === "string" ? [part.text] : [])
    .join("\n\n") || entry.textPreview
}

type InboxContent =
  | { kind: "message" }
  | { kind: "process" | "persistent_shell"; id: string; exitCode: number | null }
  | { kind: "subagent"; id: string; status: "completed" | "error" }

function isExitCode(value: unknown): value is number | null {
  return value === null || Number.isSafeInteger(value)
}

/** A tool result is identified by its participant and receipt, never by the prose. */
export function inboxContent(entry: SessionInboxEntry): InboxContent {
  const wake = entry.metadata?.backgroundWakeup
  if (wake && typeof wake === "object" && "kind" in wake) {
    if (entry.sourceKind === "tool_context" && entry.author === "process" &&
        (wake.kind === "process" || wake.kind === "persistent_shell") &&
        "processID" in wake && typeof wake.processID === "string" && wake.processID &&
        "exitCode" in wake && isExitCode(wake.exitCode)) {
      return { kind: wake.kind, id: wake.processID, exitCode: wake.exitCode }
    }
    if (entry.sourceKind === "subagent" && entry.author === "subagent" && wake.kind === "subagent" &&
        "childSessionID" in wake && typeof wake.childSessionID === "string" && wake.childSessionID &&
        "status" in wake && (wake.status === "completed" || wake.status === "error")) {
      return { kind: "subagent", id: wake.childSessionID, status: wake.status }
    }
  }
  return { kind: "message" }
}

export function sessionInboxEdits(sessionID: string): readonly InboxEdit[] {
  return sessionInboxStore.edits[sessionID] ?? []
}

// Edits can outlive both the mounted queue and the original pending row.
export function hasUnsavedInboxEdits(): boolean {
  return Object.values(sessionInboxStore.edits).some(edits => edits.some(edit => edit.text !== edit.original))
}

export function editInboxDraft(entry: SessionInboxEntry, text = entryEditableText(entry)): void {
  setSessionInboxStore(produce<SessionInboxStoreState>((draft) => {
    const list = draft.edits[entry.sessionID] ??= []
    const current = list.find((item) => item.id === entry.id)
    if (current) current.text = text
    else list.push({ id: entry.id, original: entryEditableText(entry), text })
  }))
}

export function discardInboxEdit(sessionID: string, edit: Pick<InboxEdit, "id" | "text">): void {
  setSessionInboxStore(produce<SessionInboxStoreState>((draft) => {
    const edits = draft.edits[sessionID]
    if (!edits) return
    const index = edits.findIndex((item) => item.id === edit.id && item.text === edit.text)
    if (index >= 0) edits.splice(index, 1)
    if (!edits.length) delete draft.edits[sessionID]
    pruneViews(draft)
  }))
}

export function isSessionInboxView(value: unknown): value is SessionInboxView {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.sessionID === "string" &&
    record.sessionID.length > 0 &&
    typeof record.revision === "number" &&
    Number.isSafeInteger(record.revision) && record.revision >= 0 &&
    Array.isArray(record.nextTurn) &&
    Array.isArray(record.nextStep) &&
    typeof record.parked === "boolean" &&
    !!record.capabilities &&
    typeof record.capabilities === "object" &&
    ["enqueue", "edit", "remove", "reorder", "steer", "resume", "clear"]
      .every(key => typeof record.capabilities[key] === "boolean") &&
    [record.nextTurn, record.nextStep].every((entries, index) => entries.every(entry =>
      entry?.sessionID === record.sessionID && typeof entry.id === "string" && entry.id.length > 0 &&
      entry.lane === (index ? "next_step" : "next_turn") && Array.isArray(entry.parts)))
  )
}

export function applySessionInboxView(view: SessionInboxView): boolean {
  if (!isSessionInboxView(view)) return false
  const existing = sessionInboxStore.views[view.sessionID]
  if (existing && view.revision < existing.revision) {
    return false
  }
  const admittedRequestIDs = new Set<string>()
  for (const entry of view.nextTurn) {
    if (entry.requestID) admittedRequestIDs.add(entry.requestID)
  }
  for (const entry of view.nextStep) {
    if (entry.requestID) admittedRequestIDs.add(entry.requestID)
  }

  const copyEntry = (entry: SessionInboxEntry) => ({
    ...entry,
    parts: Array.isArray(entry.parts) ? entry.parts.map((part) => ({ ...part })) : [],
  })
  batch(() => {
    // Keep the editor mounted while its row moves or another item is admitted.
    setSessionInboxStore("views", view.sessionID, reconcile({
      ...view,
      nextTurn: view.nextTurn.map(copyEntry),
      nextStep: view.nextStep.map(copyEntry),
      capabilities: { ...view.capabilities },
    }))
    setSessionInboxStore(produce<SessionInboxStoreState>((draft) => {
      const edits = draft.edits[view.sessionID]
      if (edits) {
        const present = new Map([...view.nextStep, ...view.nextTurn].map((entry) => [entry.id, entry]))
        const retained = edits.filter((edit) => {
          const entry = present.get(edit.id)
          if (!entry) return edit.text.trim() && edit.text !== edit.original
          const saved = entryEditableText(entry)
          // Follow peer changes only for untouched drafts or when both writers agree.
          if (edit.text === edit.original || edit.text === saved) {
            edit.original = saved
            edit.text = saved
          }
          return true
        })
        if (retained.length) draft.edits[view.sessionID] = retained
        else delete draft.edits[view.sessionID]
      }
      const pending = draft.pendingSubmissions[view.sessionID]
      if (pending?.length && admittedRequestIDs.size > 0) {
        const remaining = pending.filter(item => !admittedRequestIDs.has(item.requestID))
        if (remaining.length) draft.pendingSubmissions[view.sessionID] = remaining
        else delete draft.pendingSubmissions[view.sessionID]
      }
      viewRecency.delete(view.sessionID)
      viewRecency.add(view.sessionID)
      pruneViews(draft)
    }))
  })
  return true
}

export function addPendingInboxSubmission(entry: PendingInboxSubmission): void {
  setSessionInboxStore(
    produce<SessionInboxStoreState>((draft) => {
      const list = draft.pendingSubmissions[entry.sessionID] ?? []
      if (list.some((existing) => existing.requestID === entry.requestID)) return
      draft.pendingSubmissions[entry.sessionID] = [...list, entry]
    }),
  )
}

export function removePendingInboxSubmission(sessionID: string, requestID: string): void {
  setSessionInboxStore(
    produce<SessionInboxStoreState>((draft) => {
      const list = draft.pendingSubmissions[sessionID]
      if (!list?.length) return
      const next = list.filter((item) => item.requestID !== requestID)
      if (next.length === 0) {
        delete draft.pendingSubmissions[sessionID]
        pruneViews(draft)
      } else {
        draft.pendingSubmissions[sessionID] = next
      }
    }),
  )
}

export function clearSessionInboxState(sessionID?: string): void {
  setSessionInboxStore(
    produce<SessionInboxStoreState>((draft) => {
      if (!sessionID) {
        viewRecency.clear()
        draft.views = {}
        draft.pendingSubmissions = {}
        draft.edits = {}
        return
      }
      viewRecency.delete(sessionID)
      delete draft.views[sessionID]
      delete draft.pendingSubmissions[sessionID]
      delete draft.edits[sessionID]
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
