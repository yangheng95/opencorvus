import { createSignal } from "solid-js"
import { getServerUrl } from "./api"
import {
  workLedgerPresentationStatus,
  type WorkLedgerItemRow,
  type WorkLedgerRow,
} from "./work-ledger"

const STORAGE_KEY = "opencorvus.workLedgerTurnSeen.v1"
const MAX_SEEN_ENTRIES_PER_SERVER = 500
const MAX_STORED_SERVERS = 16

type ServerUnreadState = {
  baselineAt: number
  seenSettledAt: Record<string, number>
  touchedAt: number
}

type StoredUnreadState = Record<string, ServerUnreadState>

const [unreadRevision, setUnreadRevision] = createSignal(0)
let cachedStore: StoredUnreadState | null = null
let storageListenerAttached = false

function storageHandle(): Storage | null {
  try {
    const candidate = (globalThis as { window?: { localStorage?: Storage }; localStorage?: Storage }).window?.localStorage
      ?? (globalThis as { localStorage?: Storage }).localStorage
    return candidate ?? null
  } catch {
    return null
  }
}

function normalizeServerKey(serverUrl: string | undefined): string {
  const trimmed = (serverUrl ?? "").trim().replace(/\/+$/, "")
  return trimmed || "default"
}

function validPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined
}

function validNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function parseStoredState(raw: string | null): StoredUnreadState {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const out: StoredUnreadState = {}
    for (const [serverKey, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!serverKey || !entry || typeof entry !== "object" || Array.isArray(entry)) continue
      const candidate = entry as Record<string, unknown>
      const baselineAt = validNonNegativeNumber(candidate.baselineAt)
      if (baselineAt === undefined) continue
      const seenSettledAt: Record<string, number> = {}
      if (candidate.seenSettledAt && typeof candidate.seenSettledAt === "object" && !Array.isArray(candidate.seenSettledAt)) {
        for (const [rowKey, stamp] of Object.entries(candidate.seenSettledAt as Record<string, unknown>)) {
          const valid = validPositiveNumber(stamp)
          if (rowKey && valid !== undefined) seenSettledAt[rowKey] = valid
        }
      }
      out[serverKey] = {
        baselineAt,
        seenSettledAt,
        touchedAt: validNonNegativeNumber(candidate.touchedAt) ?? baselineAt,
      }
    }
    return out
  } catch {
    return {}
  }
}

function ensureStorageListener(): void {
  if (storageListenerAttached || typeof window === "undefined" || typeof window.addEventListener !== "function") return
  storageListenerAttached = true
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return
    cachedStore = parseStoredState(event.newValue)
    setUnreadRevision((revision) => revision + 1)
  })
}

function readStore(): StoredUnreadState {
  ensureStorageListener()
  if (cachedStore) return cachedStore
  const storage = storageHandle()
  cachedStore = parseStoredState(storage ? storage.getItem(STORAGE_KEY) : null)
  return cachedStore
}

function pruneServerState(state: ServerUnreadState, maxEntries = MAX_SEEN_ENTRIES_PER_SERVER): ServerUnreadState {
  const entries = Object.entries(state.seenSettledAt)
  if (entries.length <= maxEntries) return state
  entries.sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))
  const evictCount = entries.length - maxEntries
  let nextBaselineAt = state.baselineAt
  for (let index = 0; index < evictCount; index += 1) {
    nextBaselineAt = Math.max(nextBaselineAt, entries[index]![1])
  }
  const retained: Record<string, number> = {}
  for (let index = evictCount; index < entries.length; index += 1) {
    const [key, stamp] = entries[index]!
    if (stamp > nextBaselineAt) retained[key] = stamp
  }
  return {
    baselineAt: nextBaselineAt,
    seenSettledAt: retained,
    touchedAt: state.touchedAt,
  }
}

function pruneStoredServers(store: StoredUnreadState): StoredUnreadState {
  const entries = Object.entries(store)
  if (entries.length <= MAX_STORED_SERVERS) return store
  entries.sort((left, right) => right[1].touchedAt - left[1].touchedAt)
  return Object.fromEntries(entries.slice(0, MAX_STORED_SERVERS))
}

function writeStore(next: StoredUnreadState): void {
  const bounded = pruneStoredServers(next)
  cachedStore = bounded
  const storage = storageHandle()
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(bounded))
    } catch {
      // Best-effort persistence: retain in-memory unread state even when storage quota is unavailable.
    }
  }
  setUnreadRevision((revision) => revision + 1)
}

export function workLedgerUnreadKey(row: Pick<WorkLedgerItemRow, "kind" | "id">): string {
  return `${row.kind}:${row.id}`
}

function collectSettledTimestamps(rows: readonly WorkLedgerRow[]): number[] {
  const stamps: number[] = []
  for (const row of rows) {
    if (row.kind === "project") continue
    const own = validPositiveNumber(row.lastSettledAt)
    if (own !== undefined) stamps.push(own)
    if (row.kind === "mission") {
      for (const task of row.tasks) {
        const child = validPositiveNumber(task.lastSettledAt)
        if (child !== undefined) stamps.push(child)
      }
    }
  }
  return stamps
}

/**
 * Initialize a server-clock baseline once on the first completed Work Ledger
 * snapshot for a server so historical rows never flood unread dots on upgrade,
 * while any turn settling strictly after that baseline lights up reliably.
 */
export function syncWorkLedgerUnreadBaseline(
  rows: readonly WorkLedgerRow[],
  serverUrl = getServerUrl(),
): void {
  const key = normalizeServerKey(serverUrl)
  const store = readStore()
  if (store[key]) return
  const stamps = collectSettledTimestamps(rows)
  const baselineAt = stamps.length > 0 ? Math.max(...stamps) : 0
  writeStore({
    ...store,
    [key]: {
      baselineAt,
      seenSettledAt: {},
      touchedAt: Date.now(),
    },
  })
}

export function isWorkLedgerRowUnread(
  row: WorkLedgerItemRow,
  serverUrl = getServerUrl(),
): boolean {
  unreadRevision()
  if (workLedgerPresentationStatus(row) === "active") return false
  const settledAt = validPositiveNumber(row.lastSettledAt)
  if (settledAt === undefined) return false
  const state = readStore()[normalizeServerKey(serverUrl)]
  if (!state) return false
  const seenAt = Math.max(state.baselineAt, state.seenSettledAt[workLedgerUnreadKey(row)] ?? 0)
  return settledAt > seenAt
}

export function markWorkLedgerRowSeen(
  row: Pick<WorkLedgerItemRow, "kind" | "id" | "lastSettledAt">,
  serverUrl = getServerUrl(),
  options?: { maxEntries?: number },
): void {
  const settledAt = validPositiveNumber(row.lastSettledAt)
  if (settledAt === undefined) return
  const serverKey = normalizeServerKey(serverUrl)
  const store = readStore()
  const existing = store[serverKey] ?? { baselineAt: 0, seenSettledAt: {}, touchedAt: Date.now() }
  const rowKey = workLedgerUnreadKey(row)
  const currentSeen = Math.max(existing.baselineAt, existing.seenSettledAt[rowKey] ?? 0)
  if (settledAt <= currentSeen) return
  const updated = pruneServerState(
    {
      baselineAt: existing.baselineAt,
      seenSettledAt: {
        ...existing.seenSettledAt,
        [rowKey]: settledAt,
      },
      touchedAt: Date.now(),
    },
    options?.maxEntries ?? MAX_SEEN_ENTRIES_PER_SERVER,
  )
  writeStore({
    ...store,
    [serverKey]: updated,
  })
}

export function __resetWorkLedgerUnreadForTest(options?: { clearStorage?: boolean }): void {
  cachedStore = null
  if (options?.clearStorage) {
    try {
      storageHandle()?.removeItem(STORAGE_KEY)
    } catch {
      // Ignore unavailable storage in test environments.
    }
  }
  setUnreadRevision((revision) => revision + 1)
}
