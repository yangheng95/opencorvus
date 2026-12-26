import { createEffect, createMemo, createResource, onCleanup } from "solid-js"
import { activeTaskID, boardStore } from "../store/board"
import { captureApiAuthority } from "../services/api"
import { changeGroupsRevisionKey, currentChangeGroups } from "../services/diff"
import {
  currentConversationFileChangeSource, mergeChangeGroups, reduceToolFileChangeGroups,
  resolveConversationFileChangeSource,
} from "../utils/file-change-summary"
import { previewSubscription } from "./interactive-artifact/preview-lifetime"

/** Each surface owns its comparison subscription. Tool receipts are shared by identity. */
export function createSessionChangeGroups(active: () => boolean) {
  const subscription = previewSubscription()
  onCleanup(subscription.retire)
  const source = createMemo(() => active() ? currentConversationFileChangeSource() : undefined)
  const agents = createMemo(() => {
    const input = source()
    return input ? reduceToolFileChangeGroups(input.inputs, input.facts, input.directory) : []
  })
  const persisted = createMemo(() => active() ? currentChangeGroups() : [])
  const requestKey = createMemo(() => {
    if (!active()) return false
    return JSON.stringify([
      captureApiAuthority().revision, boardStore.selectEpoch,
      boardStore.selectedSource?.kind, boardStore.selectedSource?.id, source()?.directory, activeTaskID(),
      changeGroupsRevisionKey(agents()), changeGroupsRevisionKey(persisted()),
    ])
  })
  createEffect(() => { if (!requestKey()) subscription.retire() })
  const [resolved, { refetch }] = createResource(requestKey, async key => {
    const signal = subscription.replace()
    try {
      const saved = persisted()
      const loaded = await resolveConversationFileChangeSource(source()!, captureApiAuthority(), signal)
      return { key, groups: mergeChangeGroups([...loaded, ...saved]) }
    } finally {
      if (!signal.aborted) subscription.retire()
    }
  })
  const visible = createMemo(() => {
    if (!active()) return []
    const result = resolved.error ? undefined : resolved.latest
    return result?.key === requestKey() ? result.groups : mergeChangeGroups([...agents(), ...persisted()])
  })
  return { requestKey, resolved, refetch, visible }
}
