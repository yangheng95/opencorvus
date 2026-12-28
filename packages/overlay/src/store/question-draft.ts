import { createSignal, untrack } from "solid-js"
import { questionDeadline, type InteractionData } from "../services/interaction-contract"
import { apiPrincipal, captureApiAuthority, getServerUrl, isApiAuthorityCurrent, onAuthChange } from "../services/api-state"
import { projectDirectoryKey } from "../utils/project-directory"

interface QuestionDraft {
  selected: (string[] | undefined)[]
  customText: (string | undefined)[]
}

const empty: QuestionDraft = { selected: [], customText: [] }
const storageKey = "opencorvus.question-drafts.v1"
const maxDrafts = 32
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">
type Entry = { shape: string; draft: QuestionDraft; expiresAt?: number }

function draftKey(it: InteractionData, directory: string) {
  return JSON.stringify({
    serverUrl: getServerUrl(),
    principal: apiPrincipal(),
    directory: projectDirectoryKey(it.directory?.trim() || directory),
    sessionID: it.sessionID,
    endpoint: it.replyEndpoint ?? "interaction",
    requestID: it.id,
  })
}

function validEntry(value: unknown): value is Entry {
  if (!value || typeof value !== "object") return false
  const { shape, draft, expiresAt } = value as Partial<Entry>
  return typeof shape === "string" && (expiresAt === undefined || Number.isFinite(expiresAt)) &&
    Array.isArray(draft?.selected) && draft.selected.every((values) =>
      values == null || (Array.isArray(values) && values.every((item) => typeof item === "string"))) &&
    Array.isArray(draft.customText) && draft.customText.every((text) => text == null || typeof text === "string")
}

/** Hydrate lazily, after the page has configured its server and operator. */
export function createQuestionDraftStore(storage: () => DraftStorage = () => sessionStorage) {
  const [entries, setEntries] = createSignal(new Map<string, Entry>())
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
      const restored = new Map<string, Entry>()
      for (const pair of saved.slice(-maxDrafts)) {
        if (!Array.isArray(pair) || typeof pair[0] !== "string" || !validEntry(pair[1])) continue
        const scope: unknown = JSON.parse(pair[0])
        if (!scope || typeof scope !== "object" || !("sessionID" in scope) || !scope.sessionID ||
            !("serverUrl" in scope) || scope.serverUrl !== getServerUrl() ||
            !("principal" in scope) || scope.principal !== apiPrincipal()) continue
        restored.set(pair[0], pair[1])
      }
      commit(restored)
    } catch {
      // A denied or malformed tab store leaves the current editors usable.
    }
  }

  function commit(next: Map<string, Entry>) {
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

  function open(interaction: InteractionData, directory: string) {
    hydrate()
    const authority = captureApiAuthority()
    const key = draftKey(interaction, directory)
    const shape = JSON.stringify(interaction.payload?.questions ?? [])
    const deadline = questionDeadline(interaction)
    const expiresAt = deadline?.timeExpires
    const pending = () => interaction.status === "pending" && (expiresAt === undefined || expiresAt > Date.now())
    const existing = untrack(entries).get(key)
    if (existing && (!pending() || existing.shape !== shape)) remove(key)
    const read = () => {
      const entry = entries().get(key)
      return entry?.shape === shape && pending() && isApiAuthorityCurrent(authority) ? entry.draft : empty
    }
    const clear = () => {
      if (isApiAuthorityCurrent(authority) && untrack(entries).get(key)?.shape === shape) remove(key)
    }
    return {
      deadline,
      pending,
      read,
      clear,
      write(update: (previous: QuestionDraft) => QuestionDraft) {
        if (!pending() || !isApiAuthorityCurrent(authority)) return
        const draft = update(untrack(read))
        if (!draft.selected.some((values) => values?.length) && !draft.customText.some(Boolean)) return clear()
        const next = new Map(untrack(entries))
        next.delete(key)
        next.set(key, { shape, draft, expiresAt })
        if (next.size > maxDrafts) next.delete(next.keys().next().value!)
        commit(next)
      },
    }
  }
  function retire(interactions: Iterable<InteractionData>, directory: string) {
    for (const it of interactions) {
      if (it.type !== "question" || it.status === "pending") continue
      hydrate()
      remove(draftKey(it, directory))
    }
  }
  function reset() {
    if (loaded) commit(new Map())
  }
  return { open, retire, reset }
}

const store = createQuestionDraftStore()
onAuthChange(store.reset)
export const questionDraft = store.open
/** A missing card may just be off screen. Only retire explicit terminal records. */
export const retireResolvedQuestionDrafts = store.retire
