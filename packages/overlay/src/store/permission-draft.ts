import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../services/api-state"
import type { InteractionData, InteractionReplyEndpoint, InteractionReplyTarget } from "../services/interaction-contract"
import { projectDirectoryKey } from "../utils/project-directory"
import { createPendingDraftStore, pendingDraftKey, type DraftStorage } from "./pending-drafts"

function address(target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint) {
  return { directory: projectDirectoryKey(target.directory), endpoint, requestID: target.id.trim() }
}

/** The reply mutex, dialog and note editor identify the same request. */
export function interactionReplyKey(target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint) {
  return JSON.stringify([captureApiAuthority().revision, address(target, endpoint)])
}

export function createPermissionDraftStore(storage?: () => DraftStorage) {
  const notes = createPendingDraftStore(
    "opencorvus.permission-notes.v1",
    (value): value is string => typeof value === "string",
    storage,
  )
  function open(target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint, owner?: InteractionData) {
    notes.hydrate()
    const authority = captureApiAuthority()
    const key = pendingDraftKey(address(target, endpoint))
    const tool = owner?.payload?.tool
    const shape = JSON.stringify([owner?.sessionID, tool?.messageID, tool?.callID])
    const clear = () => {
      if (isApiAuthorityCurrent(authority)) notes.remove(key)
    }
    return {
      read() {
        const entry = notes.entries().get(key)
        return isApiAuthorityCurrent(authority) && entry?.shape === shape ? entry.draft : ""
      },
      write(value: string) {
        if (!isApiAuthorityCurrent(authority)) return
        if (!value) return clear()
        notes.write(key, { shape, draft: value })
      },
      clear,
    }
  }
  return { open, reset: notes.reset }
}

const store = createPermissionDraftStore()
onAuthChange(store.reset)
export const permissionDraft = store.open

/** Only a complete replacement of this conversation's pending requests
 * establishes that an old permission expired while the stream was offline. */
export function retireMissingPermissions(previous: Iterable<InteractionData>, next: ReadonlyMap<string, InteractionData>) {
  for (const item of previous) {
    if (item.type === "permission" && item.directory && !next.has(item.id)) {
      permissionDraft({ id: item.id, directory: item.directory }, "permission").clear()
    }
  }
}
