import { describe, expect, test } from "bun:test"
import {
  assertConfirmedConversationArchive,
  canonicalSessionPath,
  isStandaloneConversationTarget,
} from "../src/services/conversation-session.selection"
import {
  marketInstallActionKey,
  marketInstalledBadgeKey,
} from "../src/components/settings/market-presentation"
import { isConversationForkPendingForSession } from "../src/store/conversation-fork"
import { missionCardSummaryLines } from "../src/components/mission-card-summary"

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

  test("BN-02: Squad Market badge and install CTA stay scope-consistent across project/global scopes", () => {
    expect(marketInstalledBadgeKey([])).toBeNull()
    expect(marketInstalledBadgeKey(["project"])).toBe("expert_squad.market_installed_project")
    expect(marketInstalledBadgeKey(["global"])).toBe("expert_squad.market_installed_global")
    expect(marketInstalledBadgeKey(["global", "project"])).toBe("expert_squad.market_installed_both")

    // Installed in project only, viewing global target scope -> explicit "Install for all projects"
    expect(
      marketInstallActionKey({ scopes: ["project"], targetScope: "global", busy: false }),
    ).toBe("expert_squad.market_install_global")
    // Installed in project only, viewing project target scope -> disabled "Installed"
    expect(
      marketInstallActionKey({ scopes: ["project"], targetScope: "project", busy: false }),
    ).toBe("expert_squad.market_installed")
    // Installed in global only, viewing project target scope -> explicit "Install for this project"
    expect(
      marketInstallActionKey({ scopes: ["global"], targetScope: "project", busy: false }),
    ).toBe("expert_squad.market_install_project")
    // Uninstalled -> plain "Install"
    expect(
      marketInstallActionKey({ scopes: [], targetScope: "global", busy: false }),
    ).toBe("expert_squad.market_install")
    // Installing -> "Installing..."
    expect(
      marketInstallActionKey({ scopes: ["project"], targetScope: "global", busy: true }),
    ).toBe("expert_squad.installing")
  })

  test("BN-04: pending conversation fork predicate matches only the active in-flight session", () => {
    const active = { sessionID: "ses_active", isolation: "worktree" as const }
    expect(isConversationForkPendingForSession(active, "ses_active")).toBe(true)
    expect(isConversationForkPendingForSession(active, "ses_other")).toBe(false)
    expect(isConversationForkPendingForSession(null, "ses_active")).toBe(false)
  })

  test("BN-08: missionCardSummaryLines surfaces requestText for completed missions and search hits", () => {
    const completedWithoutOutcome = {
      title: "季度复核 · Sales",
      requestText: "核对华东1450与华南1100的合计。单位为人民币元。",
      outcome: undefined,
      pendingPrompt: undefined,
    }
    expect(missionCardSummaryLines(completedWithoutOutcome, "人民币")).toEqual({
      primary: "核对华东1450与华南1100的合计。单位为人民币元。",
    })
    expect(missionCardSummaryLines(completedWithoutOutcome, "")).toEqual({
      primary: "核对华东1450与华南1100的合计。单位为人民币元。",
    })

    const completedWithOutcome = {
      title: "季度复核 · Sales",
      requestText: "核对华东1450与华南1100的合计。单位为人民币元。",
      outcome: { kind: "completed" as const, summary: "已输出最终核对报告" },
      pendingPrompt: undefined,
    }
    // Search hits requestText ("人民币") while title & outcome summary do not contain it -> renders matchedRequest too
    expect(missionCardSummaryLines(completedWithOutcome, "人民币")).toEqual({
      primary: "已输出最终核对报告",
      matchedRequest: "核对华东1450与华南1100的合计。单位为人民币元。",
    })
    // Search hits outcome summary -> no redundant duplicate matchedRequest
    expect(missionCardSummaryLines(completedWithOutcome, "最终核对")).toEqual({
      primary: "已输出最终核对报告",
    })
  })
})
