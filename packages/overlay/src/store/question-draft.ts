import { untrack } from "solid-js"
import { questionDeadline, type InteractionData } from "../services/interaction-contract"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../services/api-state"
import { projectDirectoryKey } from "../utils/project-directory"
import { createPendingDraftStore, pendingDraftKey, type DraftStorage } from "./pending-drafts"

interface QuestionDraft {
  selected: (string[] | undefined)[]
  customText: (string | undefined)[]
}

const empty: QuestionDraft = { selected: [], customText: [] }
const storageKey = "opencorvus.question-drafts.v1"

function draftKey(it: InteractionData, directory: string) {
  return pendingDraftKey({
    directory: projectDirectoryKey(it.directory?.trim() || directory),
    sessionID: it.sessionID,
    endpoint: it.replyEndpoint ?? "interaction",
    requestID: it.id,
  })
}

function validDraft(value: unknown, scope: object): value is QuestionDraft {
  if (!("sessionID" in scope) || !scope.sessionID || !value || typeof value !== "object") return false
  const draft = value as Partial<QuestionDraft>
  return Array.isArray(draft.selected) && draft.selected.every((values) =>
      values == null || (Array.isArray(values) && values.every((item) => typeof item === "string"))) &&
    Array.isArray(draft.customText) && draft.customText.every((text) => text == null || typeof text === "string")
}

export function createQuestionDraftStore(storage?: () => DraftStorage) {
  const { hydrate, entries, write: save, remove, reset } = createPendingDraftStore(storageKey, validDraft, storage)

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
        save(key, { shape, draft, expiresAt })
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
  return { open, retire, reset }
}

const store = createQuestionDraftStore()
onAuthChange(store.reset)
export const questionDraft = store.open
/** A missing card may just be off screen. Only retire explicit terminal records. */
export const retireResolvedQuestionDrafts = store.retire
