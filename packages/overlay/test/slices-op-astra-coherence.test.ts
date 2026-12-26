import { describe, expect, test } from "bun:test"
import { isManagedWorktreePath } from "../src/services/permission-mode"
import {
  isGlobalMemoryClearIntent,
  isGlobalMemoryDraftDirty,
  normalizeGlobalMemoryContent,
} from "../src/services/project-memory"
import { isChannelUrlField, validateChannelFieldValue } from "../src/services/config"

describe("Slices O–P Overlay pure logic contracts", () => {
  test("P-02: recognizes managed worktree paths across Windows and POSIX separators", () => {
    expect(isManagedWorktreePath("C:\\repo\\proj-vcs\\.opencorvus\\.r\\project\\worktrees\\fork-abc")).toBe(true)
    expect(isManagedWorktreePath("/repo/proj-vcs/.opencorvus/worktrees/fork-xyz")).toBe(true)
    expect(isManagedWorktreePath("C:\\repo\\proj-vcs")).toBe(false)
  })

  test("P-04 (N-11): normalizes personal preferences dirty and clear intent on whitespace-only drafts", () => {
    expect(normalizeGlobalMemoryContent("  keep concise  \n")).toBe("keep concise")
    expect(isGlobalMemoryDraftDirty("   ", "Always cite files")).toBe(true)
    expect(isGlobalMemoryClearIntent("   ", "Always cite files")).toBe(true)
    expect(isGlobalMemoryDraftDirty("   ", "")).toBe(false)
    expect(isGlobalMemoryClearIntent("   ", "")).toBe(false)
    expect(isGlobalMemoryDraftDirty("Always cite files  ", "Always cite files")).toBe(false)
    expect(isGlobalMemoryClearIntent("Updated note", "Always cite files")).toBe(false)
  })

  test("P-08: channel URL validation rejects invalid addresses while allowing empty disabled drafts and valid http/https URLs", () => {
    const homeserverField = {
      key: "homeserver",
      type: "text" as const,
      placeholder: { kind: "example", value: "https://matrix.example.com" },
    }
    const tokenField = {
      key: "token",
      type: "secret" as const,
      placeholder: { kind: "hint", key: "channel.placeholder.matrix.token" },
    }
    expect(isChannelUrlField(homeserverField)).toBe(true)
    expect(isChannelUrlField(tokenField)).toBe(false)
    expect(validateChannelFieldValue(homeserverField, "not a url")).toBe("channel.field_invalid_url")
    expect(validateChannelFieldValue(homeserverField, "javascript:alert(1)")).toBe("channel.field_invalid_url")
    expect(validateChannelFieldValue(homeserverField, "https://matrix.example.com")).toBeUndefined()
    expect(validateChannelFieldValue(homeserverField, "http://127.0.0.1:8008")).toBeUndefined()
    expect(validateChannelFieldValue(homeserverField, "   ")).toBeUndefined()
    expect(validateChannelFieldValue(tokenField, "not a url")).toBeUndefined()
  })
})
