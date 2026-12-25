import { appStore } from "../store/app"
import { createSignal } from "solid-js"
import { apiPrincipal, captureApiAuthority, getServerUrl } from "./api-state"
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
  captureApiAuthority()
  const endpoint = new URL(serverUrl || getServerUrl())
  return JSON.stringify([endpoint.origin, endpoint.pathname.replace(/\/+$/, ""), appStore.enginePaths?.database, apiPrincipal()])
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
    const incoming = parseStoredState(event.newValue)
    writeStore(mergeStores(cachedStore ?? {}, incoming))
  })
}

function readStoredValue(storage: Storage | null): string | null {
  try {
    return storage?.getItem(STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

function readStore(): StoredUnreadState {
  ensureStorageListener()
  if (cachedStore) return cachedStore
  cachedStore = parseStoredState(readStoredValue(storageHandle()))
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
  entries.sort((left, right) => right[1].touchedAt - left[1].touchedAt || left[0].localeCompare(right[0]))
  return Object.fromEntries(entries.slice(0, MAX_STORED_SERVERS))
}

function mergeStores(left: StoredUnreadState, right: StoredUnreadState): StoredUnreadState {
  const result: StoredUnreadState = {}
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = left[key]
    const b = right[key]
    const baselineAt = Math.max(a?.baselineAt ?? 0, b?.baselineAt ?? 0)
    const seenSettledAt: Record<string, number> = {}
    const entries = Object.keys({ ...a?.seenSettledAt, ...b?.seenSettledAt }).sort()
    for (const row of entries) {
      const stamp = Math.max(a?.seenSettledAt[row] ?? 0, b?.seenSettledAt[row] ?? 0)
      if (stamp > baselineAt) seenSettledAt[row] = stamp
    }
    result[key] = pruneServerState({
      baselineAt, seenSettledAt, touchedAt: Math.max(a?.touchedAt ?? 0, b?.touchedAt ?? 0),
    })
  }
  return pruneStoredServers(result)
}

function writeStore(next: StoredUnreadState): void {
  const storage = storageHandle()
  // Re-read synchronously before writing. An overlapping write is reconciled
  // by the storage listener. Canonical ordering makes the repair idempotent.
  const raw = readStoredValue(storage)
  cachedStore = mergeStores(next, parseStoredState(raw))
  const serialized = JSON.stringify(cachedStore)
  if (storage && raw !== serialized) {
    try {
      storage.setItem(STORAGE_KEY, serialized)
    } catch {
      // A full storage quota still permits in-memory acknowledgements.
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
