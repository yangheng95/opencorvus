import { afterEach, beforeEach } from "bun:test"
import { reconcile } from "solid-js/store"
import type { BrowserRecord } from "../../src/services/browser-record-storage"
import {
  setComposerDraftStore, retryDraftPersistence, startComposerDraftStorage, type ComposerDraftRecords,
} from "../../src/services/composer-draft"

export function draftRecord(initial: ComposerDraftRecords = {}) {
  let committed = structuredClone(initial)
  let failure: Error | undefined
  let opens = 0
  return {
    seed(records: ComposerDraftRecords) { committed = structuredClone(records) },
    get opens() { return opens },
    get committed() { return structuredClone(committed) },
    abort(cause: Error) { failure = cause },
    recover() { failure = undefined },
    async open(): Promise<BrowserRecord<ComposerDraftRecords>> {
      opens++
      return {
        async read() { return structuredClone(committed) },
        async write(mutate) {
          const result = mutate(structuredClone(committed))
          if (failure) throw failure
          committed = structuredClone(result.records)
          return result
        },
        close() {},
      }
    },
  }
}

export function useDraftRecord() {
  let dispose: () => void
  let db: ReturnType<typeof draftRecord>
  beforeEach(async () => {
    db = draftRecord()
    dispose = startComposerDraftStorage(db.open)
    await retryDraftPersistence()
  })
  afterEach(async () => {
    await retryDraftPersistence()
    dispose()
    setComposerDraftStore("drafts", reconcile({}))
  })
  return (records: ComposerDraftRecords) => {
    db.seed(records)
    setComposerDraftStore("drafts", reconcile(structuredClone(records)))
  }
}
