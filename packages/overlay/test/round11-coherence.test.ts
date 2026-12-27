import { describe, expect, test } from "bun:test"
import { shouldCloseRemainingDockTabs } from "../src/store/right-dock"
import { resolveFileLineReferenceTarget } from "../src/services/right-dock-chat-bridge"
import { workLedgerRefreshScope } from "../src/services/work-ledger"
import { matchesMailboxSearch } from "../src/utils/mailbox-presentation"

describe("Round 11 overlay pure coherence contracts (R11-02, R11-04, R11-05, R11-06)", () => {
  test("R11-02: shouldCloseRemainingDockTabs aborts non-file tab closure when file tab leave prompt is canceled", () => {
    expect(shouldCloseRemainingDockTabs({ fileTabCount: 3, fileTabsClosed: false })).toBe(false)
    expect(shouldCloseRemainingDockTabs({ fileTabCount: 3, fileTabsClosed: true })).toBe(true)
    expect(shouldCloseRemainingDockTabs({ fileTabCount: 0, fileTabsClosed: false })).toBe(true)
  })

  test("R11-04: workLedgerRefreshScope refreshes selected parent session when a child fork changes", () => {
    const parentSelected = { kind: "session" as const, id: "ses_parent" }
    const unrelatedSelected = { kind: "session" as const, id: "ses_other" }

    expect(
      workLedgerRefreshScope(
        { sessionID: "ses_fork_1", conversationExperience: "work", forkSourceSessionID: "ses_parent" },
        parentSelected,
      ),
    ).toEqual({ selection: true, missionBoard: false })

    expect(
      workLedgerRefreshScope(
        { sessionID: "ses_fork_1", conversationExperience: "work", forkSourceSessionID: "ses_parent" },
        unrelatedSelected,
      ),
    ).toEqual({ selection: false, missionBoard: false })

    expect(
      workLedgerRefreshScope(
        { sessionID: "ses_parent", conversationExperience: "work" },
        { kind: "session", id: "ses_fork_1" },
        "ses_parent",
      ),
    ).toEqual({ selection: true, missionBoard: false })
  })

  test("R11-05: mailbox search matches the canonical source agent ID", () => {
    const item = {
      subject: "Task settled",
      body: "独立只读复核：queue.ts 排序正确",
      sourceAgentID: "task-control",
      expertSquadID: "base",
      taskTitle: "queue",
      taskDirectory: "C:\\work\\repo-ao",
      category: "status" as const,
      eventType: "task.settled",
    }

    expect(matchesMailboxSearch(item, "task-control", { translate: (key) => key, projectName: "repo-ao" })).toBe(true)
  })

  test("R11-06: resolveFileLineReferenceTarget prioritizes Markdown preview mapped lines and hides stale source cursor in pure preview", () => {
    const staleSource = { line: 46, startLine: 46, endLine: 46, selectedChars: 12 }

    expect(
      resolveFileLineReferenceTarget({
        filePath: "docs/report.md",
        inPreview: true,
        previewSelection: {
          kind: "markdown",
          name: "report.md",
          text: "2. Regional Latency Table",
          heading: "2. Regional Latency Table",
          lines: [6, 6],
        },
        sourceSelection: staleSource,
      }),
    ).toEqual({
      badge: "L6",
      reference: "docs/report.md:L6",
      line: 6,
    })

    expect(
      resolveFileLineReferenceTarget({
        filePath: "docs/report.md",
        inPreview: true,
        previewSelection: undefined,
        sourceSelection: staleSource,
      }),
    ).toBeUndefined()

    expect(
      resolveFileLineReferenceTarget({
        filePath: "src/engine.ts",
        inPreview: false,
        previewSelection: undefined,
        sourceSelection: { line: 4, startLine: 2, endLine: 4, selectedChars: 42 },
      }),
    ).toEqual({
      badge: "L2-L4",
      reference: "src/engine.ts:L2-L4",
      line: 2,
    })
  })
})
