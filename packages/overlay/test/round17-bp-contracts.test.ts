import { describe, expect, test } from "bun:test"
import { settleGitDiffScopes } from "../src/utils/git-review-partial"
import { parseConversationTurnArtifacts } from "../src/services/conversation-decode"
import { vcsDiffToChangeGroups } from "../src/services/diff"
import type { ReviewedFile } from "../src/services/meta"

function reviewed(path: string, overrides: Partial<ReviewedFile> = {}): ReviewedFile {
  return {
    path,
    revision: "a".repeat(64),
    entryIdentity: `id:${path}`,
    indexStatus: "M",
    worktreeStatus: ".",
    staged: false,
    unstaged: false,
    untracked: false,
    conflicted: false,
    ...overrides,
  }
}

describe("Round 17 Overlay pure-logic contracts (BP-01, BM-04)", () => {
  test("BP-01: settleGitDiffScopes preserves staged diffs and verified unstaged status rows when unstaged diff fails", () => {
    const stagedEntry = reviewed("src/staged.ts", { staged: true, indexStatus: "M", worktreeStatus: "." })
    const unstagedEntry = reviewed("src/unstaged.ts", { unstaged: true, indexStatus: ".", worktreeStatus: "M" })
    const untrackedEntry = reviewed("src/new.ts", { unstaged: true, untracked: true, indexStatus: "?", worktreeStatus: "?" })
    const stagedGroups = vcsDiffToChangeGroups(
      [
        {
          file: "src/staged.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          patch: "--- a/src/staged.ts\n+++ b/src/staged.ts\n@@ -1,1 +1,2 @@\n export const a = 1\n+export const b = 2\n",
        },
      ],
      "staged",
      "/repo",
    )
    const timeoutError = new Error("GET /vcs/diff?mode=unstaged timed out")

    const settled = settleGitDiffScopes({
      directory: "/repo",
      status: [stagedEntry, unstagedEntry, untrackedEntry],
      results: [
        {
          scope: "staged",
          selected: new Map([[stagedEntry.path, stagedEntry]]),
          outcome: { status: "fulfilled", value: stagedGroups },
        },
        {
          scope: "unstaged",
          selected: new Map([
            [unstagedEntry.path, unstagedEntry],
            [untrackedEntry.path, untrackedEntry],
          ]),
          outcome: { status: "rejected", reason: timeoutError },
        },
      ],
    })

    expect(settled.scopeErrors).toEqual([{ scope: "unstaged", error: timeoutError }])
    expect([...settled.failedScopes]).toEqual(["unstaged"])
    expect(settled.groups).toHaveLength(2)

    const stagedGroup = settled.groups.find((group) => group.gitScope === "staged")!
    expect(stagedGroup.changes).toHaveLength(1)
    expect(stagedGroup.changes[0]).toMatchObject({
      file: "src/staged.ts",
      additions: 1,
      deletions: 0,
      evidence: { kind: "complete" },
    })

    const unstagedGroup = settled.groups.find((group) => group.gitScope === "unstaged")!
    expect(unstagedGroup.changes.map((item) => ({ file: item.file, status: item.status, evidence: item.evidence.kind }))).toEqual([
      { file: "src/unstaged.ts", status: "modified", evidence: "incomplete" },
      { file: "src/new.ts", status: "added", evidence: "incomplete" },
    ])
  })

  test("BP-01: settleGitDiffScopes preserves unstaged diffs when staged diff fails and settles cleanly when both succeed", () => {
    const stagedEntry = reviewed("src/staged.ts", { staged: true, indexStatus: "A", worktreeStatus: "." })
    const unstagedEntry = reviewed("src/unstaged.ts", { unstaged: true, indexStatus: ".", worktreeStatus: "M" })
    const unstagedGroups = vcsDiffToChangeGroups(
      [
        {
          file: "src/unstaged.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          patch: "--- a/src/unstaged.ts\n+++ b/src/unstaged.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n",
        },
      ],
      "unstaged",
      "/repo",
    )
    const stagedError = new Error("staged diff failed")

    const partial = settleGitDiffScopes({
      directory: "/repo",
      status: [stagedEntry, unstagedEntry],
      results: [
        {
          scope: "staged",
          selected: new Map([[stagedEntry.path, stagedEntry]]),
          outcome: { status: "rejected", reason: stagedError },
        },
        {
          scope: "unstaged",
          selected: new Map([[unstagedEntry.path, unstagedEntry]]),
          outcome: { status: "fulfilled", value: unstagedGroups },
        },
      ],
    })
    expect([...partial.failedScopes]).toEqual(["staged"])
    expect(partial.groups.find((group) => group.gitScope === "unstaged")?.changes[0]?.evidence.kind).toBe("complete")
    expect(partial.groups.find((group) => group.gitScope === "staged")?.changes[0]).toMatchObject({
      file: "src/staged.ts",
      status: "added",
      evidence: { kind: "incomplete", reason: "vcs_diff_unavailable" },
    })

    const stagedOk = vcsDiffToChangeGroups(
      [
        {
          file: "src/staged.ts",
          status: "added",
          additions: 1,
          deletions: 0,
          patch: "--- /dev/null\n+++ b/src/staged.ts\n@@ -0,0 +1,1 @@\n+hello\n",
        },
      ],
      "staged",
      "/repo",
    )
    const full = settleGitDiffScopes({
      directory: "/repo",
      status: [stagedEntry, unstagedEntry],
      results: [
        {
          scope: "staged",
          selected: new Map([[stagedEntry.path, stagedEntry]]),
          outcome: { status: "fulfilled", value: stagedOk },
        },
        {
          scope: "unstaged",
          selected: new Map([[unstagedEntry.path, unstagedEntry]]),
          outcome: { status: "fulfilled", value: unstagedGroups },
        },
      ],
    })
    expect(full.scopeErrors).toEqual([])
    expect([...full.failedScopes]).toEqual([])
    expect(full.groups.every((group) => group.changes.every((item) => item.evidence.kind === "complete"))).toBe(true)
  })

  test("BM-04: parseConversationTurnArtifacts preserves explicit catalogAvailable flags for deleted vs live child receipts", () => {
    const parsed = parseConversationTurnArtifacts([
      {
        messageID: "msg_1",
        userMessageID: "msg_0",
        scope: "mission",
        settlementEventID: "pev_1",
        task: { id: "tsk_live", title: "Live child", status: "settled", catalogAvailable: true },
      },
      {
        messageID: "msg_2",
        userMessageID: "msg_1b",
        scope: "mission",
        settlementEventID: "pev_2",
        task: { id: "tsk_deleted", title: "Deleted child", status: "settled", catalogAvailable: false },
      },
    ])

    expect(parsed).toEqual([
      {
        messageID: "msg_1",
        userMessageID: "msg_0",
        scope: "mission",
        settlementEventID: "pev_1",
        task: { id: "tsk_live", title: "Live child", status: "settled", catalogAvailable: true },
      },
      {
        messageID: "msg_2",
        userMessageID: "msg_1b",
        scope: "mission",
        settlementEventID: "pev_2",
        task: { id: "tsk_deleted", title: "Deleted child", status: "settled", catalogAvailable: false },
      },
    ])
  })
})
