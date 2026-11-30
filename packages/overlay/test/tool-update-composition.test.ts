import { expect, test } from "bun:test"
import { reduceToolFileChangeGroups } from "../src/utils/file-change-summary"
import { resolveConversationFileChangeSource } from "../src/utils/file-change-summary"
import type { ProjectedMessageFacts } from "../src/services/tree-writer"
import { captureApiAuthority, configure, renewApiAuthority } from "../src/services/api"
import { retainedToolPart } from "../src/services/tool-part"
import { createTauriTransport } from "../src/services/tauri-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY,
  CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY,
} from "@opencorvus-ai/transport-protocol"

const directory = "D:/composition-project"
const pathname = `${directory}/notes.txt`

function step(
  index: number,
  tool: "edit" | "apply_patch",
  before: string,
  after: string,
  options: {
    sessionID?: string
    actor?: string
    batch?: string
    extraFile?: boolean
    moveFrom?: string
  } = {},
) {
  const sessionID = options.sessionID ?? "session-one",
    actor = options.actor ?? "chat"
  const messageID = `${sessionID}-message-${index}`,
    partID = `${messageID}-tool`
  const time = index * 10
  const file = {
    filePath: options.moveFrom ?? pathname,
    type: options.moveFrom ? "move" : "update",
    before,
    after,
    ...(options.moveFrom ? { movePath: pathname } : {}),
  }
  const metadata =
    tool === "edit"
      ? { filediff: { file: pathname, before, after } }
      : {
          files: [
            ...(options.extraFile
              ? [{ filePath: `${directory}/other.txt`, type: "update", before: "other\n", after: "other updated\n" }]
              : []),
            file,
          ],
        }
  const part = {
    type: "tool",
    tool,
    id: partID,
    sessionID,
    messageID,
    state: {
      status: "completed",
      metadata,
      time: { start: time + 1, end: time + 2 },
    },
  }
  const fact: ProjectedMessageFacts = {
    id: messageID,
    sessionID,
    sessionAgentID: actor,
    agentID: actor,
    role: "assistant",
    orderKey: `message-${index.toString().padStart(3, "0")}`,
    time,
    completed: time + 3,
    finish: "tool-calls",
    hasError: false,
    acceptedInputMessageIDs: [options.batch ?? "actual-user-one"],
    stepParts: [
      { id: `${messageID}-start`, type: "step-start", orderKey: `${messageID}-a` },
      { id: `${messageID}-finish`, type: "step-finish", reason: "tool-calls", orderKey: `${messageID}-z` },
    ],
    toolParts: [{ id: partID, tool, status: "completed", start: time + 1, end: time + 2, orderKey: `${messageID}-m` }],
  }
  return { input: { part, agentID: actor }, fact, partID }
}

for (const tools of [
  ["apply_patch", "apply_patch"],
  ["edit", "apply_patch"],
  ["apply_patch", "edit"],
] as const) {
  test(`${tools.join(" then ")} composes actual update endpoints and net counts`, () => {
    const first = step(1, tools[0], "a\nkeep\n", "temporary\nkeep\n")
    const last = step(2, tools[1], "temporary\nkeep\n", "a\nfinal\n")
    const [group] = reduceToolFileChangeGroups([last.input, first.input], [last.fact, first.fact], directory)
    expect({ additions: group.additions, deletions: group.deletions }).toEqual({ additions: 1, deletions: 1 })
    expect(group.changes[0]).toMatchObject({
      before: "a\nkeep\n",
      after: "a\nfinal\n",
      additions: 1,
      deletions: 1,
      evidence: { kind: "complete" },
    })
    expect(
      group.changes[0].evidence.receipts.map((source) => ("partID" in source ? source.partID : undefined)),
    ).toEqual([first.partID, last.partID])
  })
}

test("a multi-file patch retains each original file index in its composed update", () => {
  const first = step(1, "apply_patch", "a\nkeep\n", "temporary\nkeep\n", { extraFile: true })
  const last = step(2, "apply_patch", "temporary\nkeep\n", "a\nfinal\n")
  const [group] = reduceToolFileChangeGroups([first.input, last.input], [first.fact, last.fact], directory)
  expect({ files: group.changes.length, additions: group.additions, deletions: group.deletions }).toEqual({
    files: 2,
    additions: 2,
    deletions: 2,
  })
  expect(
    group.changes
      .find((change) => change.openPath === pathname)!
      .evidence.receipts.map((source) => ("partID" in source ? [source.partID, source.fileIndex] : undefined)),
  ).toEqual([
    [first.partID, 1],
    [last.partID, 0],
  ])
})

test("a changed accepted input batch produces its explicit incomplete reason", () => {
  const first = step(1, "apply_patch", "a\n", "b\n")
  const last = step(2, "apply_patch", "b\n", "c\n", { batch: "actual-user-two" })
  expect(
    reduceToolFileChangeGroups([first.input, last.input], [first.fact, last.fact], directory)[0].changes[0].evidence,
  ).toMatchObject({ kind: "incomplete", reason: "changed_input_batch" })
})

test("missing message facts retain the received original order and explicit evidence reason", () => {
  const first = step(1, "apply_patch", "a\n", "b\n")
  const last = step(2, "apply_patch", "b\n", "c\n")
  const [group] = reduceToolFileChangeGroups([last.input, first.input], [last.fact], directory)
  expect(group.changes[0].evidence).toMatchObject({ kind: "incomplete", reason: "missing_message_facts" })
  expect(group.changes[0].evidence.receipts.map((source) => ("partID" in source ? source.partID : undefined))).toEqual([
    last.partID,
    first.partID,
  ])
})

test("a discontinuous recorded source produces its explicit incomplete reason", () => {
  const first = step(1, "apply_patch", "a\n", "b\n")
  const last = step(2, "apply_patch", "external update\n", "c\n")
  expect(
    reduceToolFileChangeGroups([first.input, last.input], [first.fact, last.fact], directory)[0].changes[0].evidence,
  ).toMatchObject({ kind: "incomplete", reason: "endpoint_discontinuity" })
})

test("a move followed by an update retains its explicit lifecycle reason and both paths", () => {
  const first = step(1, "apply_patch", "a\n", "b\n", { moveFrom: `${directory}/draft.txt` })
  const last = step(2, "apply_patch", "b\n", "c\n")
  expect(
    reduceToolFileChangeGroups([first.input, last.input], [first.fact, last.fact], directory)[0].changes[0],
  ).toMatchObject({
    openPath: pathname,
    previousPath: `${directory}/draft.txt`,
    evidence: { kind: "incomplete", reason: "unsupported_lifecycle" },
  })
})

test("each real session and actor owns its separate update interval", () => {
  const steps = [
    step(1, "apply_patch", "a\n", "b\n"),
    step(2, "apply_patch", "b\n", "c\n"),
    step(3, "apply_patch", "one\n", "two\n", { sessionID: "session-two", actor: "other" }),
    step(4, "apply_patch", "two\n", "three\n", { sessionID: "session-two", actor: "other" }),
  ]
  const groups = reduceToolFileChangeGroups(
    steps.map((x) => x.input),
    steps.map((x) => x.fact),
    directory,
  )
  expect(
    groups.map((group) => ({
      session: group.sessionID,
      actor: group.agentID,
      before: group.changes[0].before,
      after: group.changes[0].after,
      additions: group.additions,
      deletions: group.deletions,
    })),
  ).toEqual([
    { session: "session-one", actor: "chat", before: "a\n", after: "c\n", additions: 1, deletions: 1 },
    { session: "session-two", actor: "other", before: "one\n", after: "three\n", additions: 1, deletions: 1 },
  ])
})

test("multiple tools in one message produce the explicit ambiguous-step reason", () => {
  const first = step(1, "apply_patch", "a\n", "b\n")
  const last = step(2, "apply_patch", "b\n", "c\n")
  const ambiguous = {
    ...last.fact,
    toolParts: [...last.fact.toolParts!, { ...last.fact.toolParts![0], id: "other-tool", tool: "read" }],
  }
  expect(
    reduceToolFileChangeGroups([first.input, last.input], [first.fact, ambiguous], directory)[0].changes[0].evidence,
  ).toMatchObject({ kind: "incomplete", reason: "ambiguous_tool_step" })
})

test("an original failed step produces its explicit non-normal-step reason", () => {
  const first = step(1, "apply_patch", "a\n", "b\n")
  const last = step(2, "apply_patch", "b\n", "c\n")
  expect(
    reduceToolFileChangeGroups([first.input, last.input], [first.fact, { ...last.fact, hasError: true }], directory)[0]
      .changes[0].evidence,
  ).toMatchObject({ kind: "incomplete", reason: "non_normal_step" })
})

test("creation followed by an update retains the explicit lifecycle reason", () => {
  const first = step(1, "apply_patch", "", "b\n")
  first.input.part.state.metadata.files![0].type = "add"
  const last = step(2, "apply_patch", "b\n", "c\n")
  expect(
    reduceToolFileChangeGroups([first.input, last.input], [first.fact, last.fact], directory)[0].changes[0].evidence,
  ).toMatchObject({ kind: "incomplete", reason: "unsupported_lifecycle" })
})

test("bounded update observations resolve their verified complete outcomes through the shared reader", async () => {
  const originalFetch = globalThis.fetch
  renewApiAuthority()
  configure({ serverUrl: "http://127.0.0.1:7878", directory })
  __setHostTransportForTest(createTauriTransport("browser"))
  try {
    const first = step(1, "apply_patch", "a\nkeep\n", "temporary\nkeep\n")
    const last = step(2, "apply_patch", "temporary\nkeep\n", "a\nfinal\n")
    const records = []
    for (const [index, source] of [first, last].entries()) {
      const state = { ...source.input.part.state, output: "Original immutable result\n".repeat(200) }
      const serialized = JSON.stringify(state)
      const integrity = {
        kind: "deferred" as const,
        stateBytes: new TextEncoder().encode(serialized).byteLength,
        outputBytes: new TextEncoder().encode(state.output).byteLength,
        stateSha256: Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized))),
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join(""),
      }
      expect(integrity.stateBytes).toBeGreaterThan(4096)
      const full = { ...source.input.part, state }
      const bounded = {
        ...source.input,
        part: {
          ...source.input.part,
          state: {
            status: "completed",
            time: state.time,
            metadata: {
              [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: integrity,
              [CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]: [
                {
                  fileIndex: 0,
                  filePath: pathname,
                  status: "modified",
                  isText: true,
                  additions: index + 1,
                  deletions: index + 1,
                },
              ],
            },
          },
        },
      }
      records.push({ full, bounded, integrity })
    }
    const source = { directory, inputs: records.map((x) => x.bounded), facts: [first.fact, last.fact] }
    expect(reduceToolFileChangeGroups(source.inputs, source.facts, directory)[0].changes[0].evidence).toMatchObject({
      kind: "incomplete",
      reason: "missing_endpoints",
    })
    const requests: string[] = []
    globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input))
      requests.push(url.pathname + "?" + url.searchParams.get("directory"))
      const record = records.find((x) => url.pathname.endsWith("/" + x.full.id))!
      return Response.json(record.full)
    }, originalFetch)
    const authority = captureApiAuthority()
    const [group] = await resolveConversationFileChangeSource(source, authority)
    expect({ additions: group.additions, deletions: group.deletions }).toEqual({ additions: 1, deletions: 1 })
    expect(group.changes[0]).toMatchObject({ before: "a\nkeep\n", after: "a\nfinal\n", evidence: { kind: "complete" } })
    expect(requests).toEqual(
      records.map((x) => `/session/${x.full.sessionID}/message/${x.full.messageID}/part/${x.full.id}?${directory}`),
    )
    expect(
      records.map((x) =>
        retainedToolPart({
          authority,
          sessionID: x.full.sessionID,
          messageID: x.full.messageID,
          partID: x.full.id,
          directory,
          integrity: x.integrity,
        }),
      ),
    ).toEqual(records.map((x) => x.full))
  } finally {
    globalThis.fetch = originalFetch
    __setHostTransportForTest(undefined)
    configure({ directory: "" })
  }
})
