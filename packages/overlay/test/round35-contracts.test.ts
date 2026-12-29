import { describe, expect, test } from "bun:test"
import {
  fileGitStatusLabelKey,
  fileGitStatusLetter,
  indexProjectGitStatus,
  lookupExplorerGitStatus,
} from "../src/services/file-git-status"
import { mailboxPresentation } from "../src/utils/mailbox-presentation"

describe("Round 35 overlay logic contracts (EH-04, EG-04)", () => {
  test("EH-04: conflicted Git status carries U letter, conflict label key, and highest ancestor priority", () => {
    expect(fileGitStatusLetter("conflicted")).toBe("U")
    expect(fileGitStatusLabelKey("conflicted")).toBe("rsi.operation.conflict")

    const index = indexProjectGitStatus(
      [
        { path: "src/app.ts", added: 3, removed: 1, status: "modified" },
        { path: "src/conflict.txt", added: 5, removed: 1, status: "conflicted" },
        { path: "src/new.ts", added: 10, removed: 0, status: "added" },
      ],
      "/repo/atlas",
    )

    expect(lookupExplorerGitStatus(index, "src/conflict.txt", false, "/repo/atlas")).toEqual({
      path: "src/conflict.txt",
      kind: "file",
      status: "conflicted",
    })
    expect(lookupExplorerGitStatus(index, "src", true, "/repo/atlas")).toEqual({
      path: "src",
      kind: "directory",
      status: "conflicted",
    })
  })

  test("EG-04: structured permission mailbox item uses localized permission_requested_summary and suppresses duplicate English template detail", () => {
    const presented = mailboxPresentation({
      eventType: "interaction.requested",
      sourceAgentID: "interaction.permission",
      toolName: "manage_task",
      body: "Permission requested: manage_task",
      taskTitle: "Atlas 发布验收",
    })

    expect(presented).toEqual({
      kind: "system",
      eventType: "interaction.requested",
      body: "Permission requested: manage_task",
      sourceKey: "mailbox.source.permission",
      summary: { key: "mailbox.permission_requested_summary", vars: { tool: "manage_task" } },
      detail: undefined,
    })

    const customDetail = mailboxPresentation({
      eventType: "interaction.requested",
      sourceAgentID: "interaction.permission",
      toolName: "bash",
      body: "Approve running release verification command",
      taskTitle: "Atlas 发布验收",
    })
    expect(customDetail).toEqual({
      kind: "system",
      eventType: "interaction.requested",
      body: "Approve running release verification command",
      sourceKey: "mailbox.source.permission",
      summary: { key: "mailbox.permission_requested_summary", vars: { tool: "bash" } },
      detail: "Approve running release verification command",
    })
  })
})
