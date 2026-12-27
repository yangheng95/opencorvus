import { createStore, reconcile } from "solid-js/store"
import { captureApiAuthority, isApiAuthorityCurrent, onAuthChange } from "../services/api-state"
import type { InteractionData, InteractionReplyEndpoint, InteractionReplyTarget } from "../services/interaction-contract"
import { projectDirectoryKey } from "../utils/project-directory"

const [notes, setNotes] = createStore<Record<string, string | undefined>>({})
onAuthChange(() => setNotes(reconcile({})))

/** The reply mutex, dialog and note editor identify the same request. */
export function interactionReplyKey(target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint) {
  return JSON.stringify([captureApiAuthority().revision, projectDirectoryKey(target.directory), endpoint, target.id.trim()])
}

export function permissionDraft(target: InteractionReplyTarget, endpoint: InteractionReplyEndpoint) {
  const authority = captureApiAuthority()
  const key = interactionReplyKey(target, endpoint)
  return {
    read: () => notes[key] ?? "",
    write(value: string) {
      if (isApiAuthorityCurrent(authority)) setNotes(key, value || undefined)
    },
    clear: () => setNotes(key, undefined),
  }
}

/** Only a complete replacement of this conversation's pending requests
 * establishes that an old permission expired while the stream was offline. */
export function retireMissingPermissions(previous: Iterable<InteractionData>, next: ReadonlyMap<string, InteractionData>) {
  for (const item of previous) {
    if (item.type === "permission" && item.directory && !next.has(item.id)) {
      permissionDraft({ id: item.id, directory: item.directory }, "permission").clear()
    }
  }
}
