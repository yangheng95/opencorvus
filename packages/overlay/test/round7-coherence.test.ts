import { beforeEach, describe, expect, test } from "bun:test"
import {
  captureComposerDraftRevision,
  clearComposerDraftRevision,
  composerDraftAttachments,
  composerDraftText,
  retryDraftPersistence,
  setComposerDraft,
  setComposerDraftAttachments,
  startComposerDraftStorage,
} from "../src/services/composer-draft"
import { draftRecord } from "./fixtures/draft-record"
import {
  clearEphemeralChannelPublicUrlDraft,
  readEphemeralChannelPublicUrlDraft,
  resetEphemeralChannelPublicUrlDraftsForTest,
  writeEphemeralChannelPublicUrlDraft,
} from "../src/components/settings/channel-public-url-draft"
import {
  readSearchHistory,
  recordSearchHistoryEntry,
  searchHistoryModeBadges,
  writeSearchHistory,
} from "../src/components/WorkspaceSearchPanel.history"

describe("Round 7 overlay coherence contracts (R7-02, R7-03, R7-04)", () => {
  beforeEach(() => {
    resetEphemeralChannelPublicUrlDraftsForTest()
  })

  test("R7-02: clearing matching text+attachment draft revision atomically retires both caption and attachment without stale revision mismatch", async () => {
    const db = draftRecord()
    const dispose = startComposerDraftStorage(db.open)
    try {
      await retryDraftPersistence()
      const key = "session:ses_r7_image_caption"
      const screenshot = {
        kind: "file" as const,
        url: "/attachment/prj_u/W40-orbit-screenshot.png",
        mime: "image/png",
        filename: "W40-orbit-screenshot.png",
        size: 2048,
      }
      setComposerDraft(key, "R7 image test 2. 请仅读图，回复卫星数。")
      setComposerDraftAttachments(key, [screenshot])
      const revision = captureComposerDraftRevision(key)
      expect(revision).toBeDefined()

      // Clearing the matching draft revision FIRST (without pre-mutating persisted attachments)
      // succeeds and removes both text and attachment atomically (and persists deletion to IndexedDB).
      const cleared = await clearComposerDraftRevision(revision!)
      expect(cleared).toBe(true)
      expect(composerDraftText(key)).toBe("")
      expect(composerDraftAttachments(key)).toEqual([])
      expect(db.committed[key]).toBeUndefined()

      // When the operator types follow-up prose after dispatch, clearComposerDraftRevision returns false,
      // and stripping only the sent attachment preserves the newly authored follow-up prose.
      setComposerDraft(key, "Caption before send")
      setComposerDraftAttachments(key, [screenshot])
      const secondRevision = captureComposerDraftRevision(key)!
      setComposerDraft(key, "Follow-up authored while sending")
      expect(await clearComposerDraftRevision(secondRevision)).toBe(false)
      setComposerDraftAttachments(key, [])
      await retryDraftPersistence()
      expect(composerDraftText(key)).toBe("Follow-up authored while sending")
      expect(composerDraftAttachments(key)).toEqual([])
      expect(db.committed[key]?.text).toBe("Follow-up authored while sending")
      expect(db.committed[key]?.attachments).toBeUndefined()
    } finally {
      dispose()
    }
  })

  test("R7-03: Channel public base URL draft persists across Settings tab switches per scope and clears on save or reset", () => {
    const scopeU = "http://127.0.0.1:17871#1::c:/round7/repo-u"
    const scopeV = "http://127.0.0.1:17871#1::c:/round7/repo-v"

    writeEphemeralChannelPublicUrlDraft(scopeU, "https://orbit.invalid/r7", "")
    expect(readEphemeralChannelPublicUrlDraft(scopeU, "")).toBe("https://orbit.invalid/r7")
    expect(readEphemeralChannelPublicUrlDraft(scopeV, "")).toBeUndefined()

    // Matching the saved server value automatically drops the ephemeral draft.
    expect(readEphemeralChannelPublicUrlDraft(scopeU, "https://orbit.invalid/r7")).toBeUndefined()

    writeEphemeralChannelPublicUrlDraft(scopeU, "https://orbit.invalid/next", "")
    clearEphemeralChannelPublicUrlDraft(scopeU)
    expect(readEphemeralChannelPublicUrlDraft(scopeU, "")).toBeUndefined()
  })

  test("R7-04: workspace search history preserves regex/case/wholeWord modes and upgrades legacy string records", () => {
    const regexEntry = {
      pattern: "SAT-[A-Z]+",
      caseSensitive: false,
      wholeWord: false,
      regex: true,
    }
    const literalEntry = {
      pattern: "SAT-[A-Z]+",
      caseSensitive: true,
      wholeWord: false,
      regex: false,
    }
    const history = recordSearchHistoryEntry(recordSearchHistoryEntry([], regexEntry), literalEntry)
    expect(history).toEqual([literalEntry, regexEntry])
    expect(searchHistoryModeBadges(regexEntry)).toEqual([".*"])
    expect(searchHistoryModeBadges(literalEntry)).toEqual(["Aa"])
    expect(
      searchHistoryModeBadges({ pattern: "orbit", caseSensitive: true, wholeWord: true, regex: true }),
    ).toEqual(["Aa", "ab", ".*"])

    // Verify localStorage serialization + legacy string entry upgrade
    const storage = new Map<string, string>()
    const originalStorage = globalThis.localStorage
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => storage.set(k, v),
      },
    })
    try {
      const storageKey = "workspace-search:r7-test"
      writeSearchHistory(storageKey, [regexEntry])
      expect(readSearchHistory(storageKey)).toEqual([regexEntry])

      storage.set(storageKey, JSON.stringify(["legacy_literal", regexEntry]))
      expect(readSearchHistory(storageKey)).toEqual([
        { pattern: "legacy_literal", caseSensitive: false, wholeWord: false, regex: false },
        regexEntry,
      ])
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: originalStorage,
      })
    }
  })
})
