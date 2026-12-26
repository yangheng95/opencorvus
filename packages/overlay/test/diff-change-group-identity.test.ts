import { expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import zhCN from "../src/i18n/zh-CN.json"
import { ApiAuthorityChangedError, captureApiAuthority, configure } from "../src/services/api"
import { changeGroupIdentity, immutableBuildChangeGroups, resolveDiff, type ChangeGroup } from "../src/services/diff"
import { HOST_CAPABILITIES, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { setBoardStore } from "../src/store/board"
import { changeGroupLabel, mergeChangeGroups } from "../src/utils/file-change-summary"
import { getLocale, setLocale, setLocaleData } from "../src/utils/i18n"

const initial: ChangeGroup = {
  id: "observed-group",
  observationKind: "tool_interval",
  taskID: "task-a",
  sessionID: "session-a",
  agentID: "producer",
  additions: 1,
  deletions: 0,
  changes: [
    { file: "hello.txt", openPath: "hello.txt", status: "added", additions: 1, deletions: 0, evidence: { kind: "complete", receipts: [] } },
  ],
}

test("a live observation retains its identity as current file evidence changes", () => {
  const selected = new Map([[changeGroupIdentity(initial), "selected producer observation"]])
  const current: ChangeGroup = {
    ...initial,
    additions: 2,
    changes: [
      ...initial.changes,
      { file: "notes.txt", openPath: "notes.txt", status: "added", additions: 1, deletions: 0, evidence: { kind: "complete", receipts: [] } },
    ],
  }
  expect(selected.get(changeGroupIdentity(current))).toBe("selected producer observation")
  expect(
    mergeChangeGroups([current, { ...current }]).map((group) => group.changes.map((change) => change.file)),
  ).toEqual([["hello.txt", "notes.txt"]])
})

test("matching display ids retain separately scoped observation records", () => {
  const groups: ChangeGroup[] = [
    initial,
    { ...initial, taskID: "task-b", sessionID: "session-b" },
    {
      ...initial,
      observationKind: "immutable_build_interval",
      artifactID: "build-a",
      diffBaseRef: "base-a",
      diffHeadRef: "head-a",
      commitRef: "contribution-a",
      publishedCommitRef: "published-a",
    },
    {
      ...initial,
      observationKind: "immutable_build_interval",
      artifactID: "build-b",
      diffBaseRef: "base-b",
      diffHeadRef: "head-b",
      commitRef: "contribution-b",
      publishedCommitRef: "published-b",
    },
  ]
  const records = new Map(groups.map((group, index) => [changeGroupIdentity(group), index]))
  expect(mergeChangeGroups(groups).map((group) => records.get(changeGroupIdentity(group)))).toEqual([0, 1, 2, 3])
})

test("identity encoding retains literal field boundaries", () => {
  const first = { ...initial, id: "group:one", sessionID: "session" }
  const second = { ...initial, id: "group", sessionID: "one:session" }
  const records = new Map([
    [changeGroupIdentity(first), first],
    [changeGroupIdentity(second), second],
  ])
  expect([...records.values()].map((group) => [group.id, group.sessionID])).toEqual([
    ["group:one", "session"],
    ["group", "one:session"],
  ])
})

test("concurrent build observations over the exact same git interval deduplicate while retaining all receipts", () => {
  const sharedDiff = {
    file: "dist/bastion.svg",
    status: "added",
    is_binary: false,
    before: null,
    after: { oid: "b".repeat(40), bytes: 256 },
    additions: 1,
    deletions: 0,
  }
  const secondIntervalDiff = {
    file: "src/main.ts",
    status: "modified",
    is_binary: false,
    before: { oid: "c".repeat(40), bytes: 100 },
    after: { oid: "d".repeat(40), bytes: 120 },
    additions: 5,
    deletions: 2,
  }
  const groups = immutableBuildChangeGroups({
    task: { id: "tsk_1" },
    sessionInvocationTopology: {
      nodes: [
        { sessionID: "ses_1", agent: "implementation-engineer" },
        { sessionID: "ses_2", agent: "implementation-engineer" },
        { sessionID: "ses_3", agent: "implementation-engineer" },
      ],
    },
    buildObservations: [
      {
        id: "art_obs_1",
        task_id: "tsk_1",
        session_id: "ses_1",
        diff_base_ref: "9b592e63aaaa",
        diff_head_ref: "bd2e6227bbbb",
        contribution_commit_ref: "e3ad4361cccc",
        published_commit_ref: "e3ad4361cccc",
        diffs: [sharedDiff],
      },
      {
        id: "art_obs_2",
        task_id: "tsk_1",
        session_id: "ses_2",
        diff_base_ref: "9b592e63aaaa",
        diff_head_ref: "bd2e6227bbbb",
        contribution_commit_ref: "e3ad4361cccc",
        published_commit_ref: "e3ad4361cccc",
        diffs: [sharedDiff],
      },
      {
        id: "art_obs_3",
        task_id: "tsk_1",
        session_id: "ses_3",
        diff_base_ref: "bd2e6227bbbb",
        diff_head_ref: "ffffffffdddd",
        contribution_commit_ref: "11111111eeee",
        published_commit_ref: "11111111eeee",
        diffs: [secondIntervalDiff],
      },
    ],
  })
  expect(groups.length).toBe(2)
  expect(groups[0].changes).toHaveLength(1)
  expect(groups[0].changes[0].file).toBe("dist/bastion.svg")
  expect(groups[0].changes[0].evidence).toEqual({
    kind: "complete",
    receipts: [
      { artifactID: "art_obs_1", fileIndex: 0 },
      { artifactID: "art_obs_2", fileIndex: 0 },
    ],
  })
  expect(groups[1].changes[0].file).toBe("src/main.ts")
})

test("changeGroupLabel localizes built-in agent roles and preserves custom squad agent identities", async () => {
  const previousLocale = getLocale()
  setLocaleData("en-US", enUS)
  setLocaleData("zh-CN", zhCN)
  try {
    await setLocale("en-US")
    expect(changeGroupLabel({ ...initial, agentID: "chat" })).toBe("Tool edits · Assistant")
    expect(changeGroupLabel({ ...initial, agentID: "coding" })).toBe("Tool edits · Build")
    expect(changeGroupLabel({ ...initial, agentID: "literature-landscape-reviewer" })).toBe(
      "Tool edits · literature-landscape-reviewer",
    )

    await setLocale("zh-CN")
    expect(changeGroupLabel({ ...initial, agentID: "chat" })).toBe("工具编辑 · 助手")
    expect(changeGroupLabel({ ...initial, agentID: "coding" })).toBe("工具编辑 · 构建")
    expect(changeGroupLabel({ ...initial, agentID: "literature-landscape-reviewer" })).toBe(
      "工具编辑 · literature-landscape-reviewer",
    )
  } finally {
    await setLocale(previousLocale)
  }
})

test("resolveDiff forwards explicit ApiAuthority and AbortSignal for build observation reads and rejects on cancellation or retired authority", async () => {
  const directory = "D:/projects/diff-cancel"
  const group: ChangeGroup = {
    id: "build-obs-1",
    observationKind: "immutable_build_interval",
    taskID: "tsk_diff",
    artifactID: "art_obs_cancel",
    additions: 1,
    deletions: 0,
    changes: [
      {
        file: "src/app.ts",
        openPath: "src/app.ts",
        status: "added",
        isText: true,
        additions: 1,
        deletions: 0,
        beforeObject: null,
        afterObject: { oid: "a".repeat(40), bytes: 11 },
        evidence: { kind: "complete", receipts: [{ artifactID: "art_obs_cancel", fileIndex: 0 }] },
      },
    ],
  }
  const seen: TransportRequest[] = []
  const encoder = new TextEncoder()
  configure({ serverUrl: "http://127.0.0.1:7878", directory })
  setBoardStore({ tasks: [], board: null, selectedSource: { kind: "task", id: "tsk_diff", directory } })
  try {
    const authority = captureApiAuthority()
    const controller = new AbortController()
    __setHostTransportForTest({
      kind: "browser",
      capabilities: HOST_CAPABILITIES.browser,
      async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
        seen.push(request)
        return {
          status: 200,
          ok: true,
          headers: {},
          body: encoder.encode("export {}\r\n") as unknown as T,
        }
      },
      openStream() {
        throw new Error("stream not used")
      },
      async native() {
        throw new Error("native not used")
      },
    })

    const resolved = await resolveDiff({ filePath: "src/app.ts", groupID: "build-obs-1" }, [group], {
      authority,
      signal: controller.signal,
    })
    expect(resolved?.after).toBe("export {}\r\n")
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      method: "GET",
      authority,
      signal: controller.signal,
    })

    const cancelled = new AbortController()
    const reason = new DOMException("Switched diff file", "AbortError")
    cancelled.abort(reason)
    await expect(
      resolveDiff({ filePath: "src/app.ts", groupID: "build-obs-1" }, [group], {
        authority,
        signal: cancelled.signal,
      }),
    ).rejects.toBe(reason)

    configure({ serverUrl: "http://127.0.0.1:7979", directory })
    await expect(
      resolveDiff({ filePath: "src/app.ts", groupID: "build-obs-1" }, [group], {
        authority,
      }),
    ).rejects.toBeInstanceOf(ApiAuthorityChangedError)
  } finally {
    __setHostTransportForTest(undefined)
    configure({ serverUrl: "http://127.0.0.1:7878", directory: "" })
    setBoardStore({ tasks: [], board: null, selectedSource: null })
  }
})
