import { describe, expect, test } from "bun:test"
import {
  assertConfirmedConversationArchive,
  canonicalSessionPath,
  isStandaloneConversationTarget,
} from "../src/services/conversation-session.selection"
import { isConversationForkPendingForSession } from "../src/store/conversation-fork"

describe("Slices BM–BN overlay pure-logic positive contracts", () => {
  test("BN-01: standalone assistant sessions resolve canonical /session/:id path and standalone flag", () => {
    const standaloneSession = {
      id: "ses_standalone_1",
      kind: "assistant",
      directory: "/repo-one",
      title: "Sales Atlas",
      metadata: {},
      time: { created: 1, updated: 2 },
    }
    const workLedgerChat = {
      id: "ses_chat_1",
      kind: "assistant",
      directory: "/repo-one",
      title: "Right sidebar chat",
      metadata: { conversation: { experience: "chat", surface: "right-sidebar" } },
      time: { created: 1, updated: 2 },
    }

    expect(
      isStandaloneConversationTarget(
        { sessionID: "ses_standalone_1", directory: "/repo-one", experience: "chat" },
        standaloneSession,
        null,
      ),
    ).toBe(true)
    expect(
      isStandaloneConversationTarget(
        { sessionID: "ses_standalone_1", directory: "/repo-one", experience: "chat" },
        undefined,
        { kind: "session", id: "ses_standalone_1", standalone: true },
      ),
    ).toBe(true)
    expect(
      isStandaloneConversationTarget(
        { sessionID: "ses_chat_1", directory: "/repo-one", experience: "chat" },
        workLedgerChat,
        { kind: "session", id: "ses_chat_1", standalone: false },
      ),
    ).toBe(false)
    expect(canonicalSessionPath({ sessionID: "ses_standalone_1", directory: "/repo-one" })).toBe(
      "session/ses_standalone_1?directory=%2Frepo-one",
    )

    const archivedStandalone = {
      ...standaloneSession,
      time: { created: 1, updated: 3, archived: 3 },
    }
    expect(
      assertConfirmedConversationArchive(
        { session: archivedStandalone },
        { sessionID: "ses_standalone_1", directory: "/repo-one", experience: "chat" },
        true,
        true,
      ).session.time?.archived,
    ).toBe(3)
    expect(
      assertConfirmedConversationArchive(
        { session: standaloneSession },
        { sessionID: "ses_standalone_1", directory: "/repo-one", experience: "chat" },
        false,
        true,
      ).session.time?.archived,
    ).toBeUndefined()
    expect(() =>
      assertConfirmedConversationArchive(
        { session: archivedStandalone },
        { sessionID: "ses_standalone_1", directory: "/repo-one", experience: "chat" },
        true,
        false,
      ),
    ).toThrow("different or incomplete conversation identity")
  })

  test("BN-04: pending conversation fork predicate matches only the active in-flight session", () => {
    const active = { sessionID: "ses_active", isolation: "worktree" as const }
    expect(isConversationForkPendingForSession(active, "ses_active")).toBe(true)
    expect(isConversationForkPendingForSession(active, "ses_other")).toBe(false)
    expect(isConversationForkPendingForSession(null, "ses_active")).toBe(false)
  })
})
