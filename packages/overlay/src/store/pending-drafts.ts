import { createSignal, untrack } from "solid-js"
import { apiPrincipal, getServerUrl } from "../services/api-state"

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">
const maxDrafts = 32
type Entry<T> = { shape: string; draft: T; expiresAt?: number }

export function pendingDraftKey(scope: { directory: string; sessionID?: string; endpoint: string; requestID: string }) {
  return JSON.stringify({ serverUrl: getServerUrl(), principal: apiPrincipal(), ...scope })
}

/** Hydrate only when an interaction opens, after server and account selection. */
export function createPendingDraftStore<T>(
  storageKey: string,
  validDraft: (value: unknown, scope: object) => value is T,
  storage: () => DraftStorage = () => sessionStorage,
) {
  function validEntry(value: unknown, scope: object): value is Entry<T> {
    if (!value || typeof value !== "object") return false
    const { shape, draft, expiresAt } = value as Partial<Entry<T>>
    return typeof shape === "string" && (expiresAt === undefined || Number.isFinite(expiresAt)) && validDraft(draft, scope)
  }

  const [entries, setEntries] = createSignal(new Map<string, Entry<T>>())
  let loaded = false
  let expiryTimer: ReturnType<typeof setTimeout> | undefined

  function hydrate() {
    if (loaded) return
    loaded = true
    try {
      const raw = storage().getItem(storageKey)
      if (!raw) return
      const saved: unknown = JSON.parse(raw)
      if (!Array.isArray(saved)) return
      const restored = new Map<string, Entry<T>>()
      for (const pair of saved.slice(-maxDrafts)) {
        if (!Array.isArray(pair) || typeof pair[0] !== "string") continue
        const scope: unknown = JSON.parse(pair[0])
        if (!scope || typeof scope !== "object" || !("requestID" in scope) || !scope.requestID ||
            !("serverUrl" in scope) || scope.serverUrl !== getServerUrl() ||
            !("principal" in scope) || scope.principal !== apiPrincipal() || !validEntry(pair[1], scope)) continue
        restored.set(pair[0], pair[1])
      }
      commit(restored)
    } catch {
      // A denied or malformed tab store leaves the current editors usable.
    }
  }

  function commit(next: Map<string, Entry<T>>) {
    clearTimeout(expiryTimer)
    const now = Date.now()
    let nearest = Infinity
    for (const [key, entry] of next) {
      if (entry.expiresAt === undefined) continue
      if (entry.expiresAt <= now) next.delete(key)
      else nearest = Math.min(nearest, entry.expiresAt)
    }
    if (Number.isFinite(nearest)) {
      expiryTimer = setTimeout(() => commit(new Map(untrack(entries))), Math.min(nearest - now, 2_147_483_647))
    }
    setEntries(next)
    try {
      if (next.size) storage().setItem(storageKey, JSON.stringify([...next]))
      else storage().removeItem(storageKey)
    } catch {
      // Discard a stale persisted revision if the new one exceeded the quota.
      try { storage().removeItem(storageKey) } catch { /* Tab storage unavailable. */ }
    }
  }

  function remove(key: string) {
    const current = untrack(entries)
    if (!current.has(key)) return
    const next = new Map(current)
    next.delete(key)
    commit(next)
  }

  function write(key: string, entry: Entry<T>) {
    const next = new Map(untrack(entries))
    next.delete(key)
    next.set(key, entry)
    if (next.size > maxDrafts) next.delete(next.keys().next().value!)
    commit(next)
  }

  function reset() {
    if (loaded) commit(new Map())
  }

  return { hydrate, entries, write, remove, reset }
}
