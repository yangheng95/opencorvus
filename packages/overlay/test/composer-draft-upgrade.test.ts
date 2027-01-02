import { expect, test } from "bun:test"
import { draftRecord } from "./fixtures/draft-record"
import {
  composerDraftsReady, composerDraftText, DraftPersistenceError, draftStorageUpgrade, retryDraftPersistence, setComposerDraft, setComposerDraftAttachments,
  startComposerDraftStorage, workspaceComposerDraftKey,
} from "../src/services/composer-draft"
import { activeUnsavedExitGuardKeys, hasUnsavedPageChanges } from "../src/services/unsaved-exit-guard"

const key = workspaceComposerDraftKey("", "", "C:/delivery", "north")

test("a version change drains accepted edits and attachments before the owner releases its connection", async () => {
  const storage = draftRecord()
  let upgrade!: () => Promise<void>
  const close = startComposerDraftStorage(onVersionChange => {
    upgrade = onVersionChange
    return storage.open()
  })
  try {
    await retryDraftPersistence()
    setComposerDraft(key, "north 17")
    setComposerDraftAttachments(key, [{ url: "attachment://north", filename: "north.csv", kind: "file", mime: "text/csv" }])
    setComposerDraft(key, "north 18")
    const drained = upgrade()
    expect([draftStorageUpgrade(), activeUnsavedExitGuardKeys()]).toEqual(["saving", ["composer:draft"]])
    await drained
    expect(storage.committed[key]).toMatchObject({ text: "north 18", attachments: [{ filename: "north.csv" }] })
    expect([draftStorageUpgrade(), hasUnsavedPageChanges(false)]).toEqual(["reload", false])
  } finally {
    close()
  }
})

test("a failed final save keeps the authored text and exit protection across a version change", async () => {
  const storage = draftRecord()
  let upgrade!: () => Promise<void>
  const close = startComposerDraftStorage(onVersionChange => {
    upgrade = onVersionChange
    return storage.open()
  })
  try {
    await retryDraftPersistence()
    storage.abort(new DOMException("Quota exceeded", "QuotaExceededError"))
    setComposerDraft(key, "keep these corrections")
    await upgrade()
    expect([draftStorageUpgrade(), composerDraftText(key), activeUnsavedExitGuardKeys()])
      .toEqual(["unsaved", "keep these corrections", ["composer:draft"]])
  } finally {
    close()
  }
  storage.recover()
  const reopen = startComposerDraftStorage(storage.open)
  try {
    await retryDraftPersistence()
    expect(storage.committed[key]?.text).toBe("keep these corrections")
    expect(composerDraftsReady()).toBe(true)
  } finally {
    reopen()
  }
})

test("opening a previously upgraded database offers reload even without a live versionchange", async () => {
  const close = startComposerDraftStorage(async () => {
    throw new DOMException("Database version", "VersionError")
  })
  try {
    await expect(retryDraftPersistence()).rejects.toBeInstanceOf(DraftPersistenceError)
    expect(draftStorageUpgrade()).toBe("reload")
  } finally {
    close()
  }
})
