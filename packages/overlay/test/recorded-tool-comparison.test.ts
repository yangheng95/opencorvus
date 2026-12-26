import { afterEach, beforeEach, expect, test } from "bun:test"
import { captureApiAuthority, configure, renewApiAuthority } from "../src/services/api"
import { readToolPart, retainedToolPart } from "../src/services/tool-part"
import { immutableBuildChangeGroups, readRecordedToolComparison, resolveDiff, savedSessionChangeGroups, summarizeChangeGroups } from "../src/services/diff"
import { toolFileChangesFromState } from "../src/utils/tool-file-changes"
import { mergeChangeGroups, reduceToolFileChangeGroups, resolveConversationFileChangeSource } from "../src/utils/file-change-summary"
import {
  CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY,
  CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY,
} from "@opencorvus-ai/transport-protocol"
import { createTauriTransport } from "../src/services/tauri-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"

const originalFetch = globalThis.fetch
const directory = "D:/recorded-comparison"
const receipt = {
  sessionID: "ses_original",
  messageID: "msg_original",
  partID: "prt_original",
  directory,
  fileIndex: 1,
}
const completed = {
  status: "completed" as const,
  title: "Recorded file change",
  input: {},
  time: { start: 1, end: 2 },
  output: "",
}
const state = {
  ...completed,
  output: "Updated two files",
  metadata: {
    files: [
      { filePath: `${directory}/first.txt`, type: "add", before: "", after: "first\n" },
      { filePath: `${directory}/notes.md`, type: "update", before: "one\n", after: "one\ntwo\n" },
    ],
  },
}
const part = {
  type: "tool" as const,
  callID: "call_original",
  id: receipt.partID,
  sessionID: receipt.sessionID,
  messageID: receipt.messageID,
  tool: "apply_patch",
  state,
}

test("a failed immutable outcome exposes only its producer's completed comparisons through full and deferred reads", async () => {
  const failure = {
    kind: "tool-execution",
    name: "FileWriteConflictError",
    message: "Re-read shared.txt",
    originSite: "apply_patch",
    classification: "tool-execution" as const,
    data: { path: `${directory}/shared.txt`, diagnostic: "Recorded original failure\n".repeat(300) },
  }
  const failed = {
    ...part,
    state: {
      status: "error" as const,
      input: {},
      failure,
      time: { start: 1, end: 2 },
      metadata: { files: [state.metadata.files[0]] },
    },
  }
  const serialized = JSON.stringify(failed.state)
  const integrity = {
    kind: "deferred" as const,
    outputBytes: 0,
    stateBytes: new TextEncoder().encode(serialized).byteLength,
    stateSha256: Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized))),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join(""),
  }
  const bounded = {
    ...failed.state,
    metadata: {
      [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: integrity,
      [CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]: [
        { fileIndex: 0, filePath: `${directory}/first.txt`, status: "added", additions: 1, deletions: 0 },
      ],
    },
  }
  const source = { ...receipt, fileIndex: 0, deferredState: integrity }
  for (const input of [failed.state, bounded]) {
    const changes = toolFileChangesFromState(input, directory, source)
    expect(changes.length).toBe(1)
    expect(changes[0]).toMatchObject({
      openPath: `${directory}/first.txt`,
      status: "added",
      additions: 1,
      deletions: 0,
      evidence: { kind: "complete", receipts: [{ ...source, fileIndex: 0 }] },
    })
    const groups = reduceToolFileChangeGroups([{ agentID: "coding", part: { ...failed, state: input } }], [], directory)
    expect(groups.flatMap((group) => group.changes).map((change) => change.openPath)).toEqual([
      `${directory}/first.txt`,
    ])
  }
  globalThis.fetch = Object.assign(async () => Response.json(failed), originalFetch)
  const loaded = await readToolPart({ ...source, integrity, authority: captureApiAuthority() })
  expect(loaded.state).toEqual(failed.state)
  expect(await readRecordedToolComparison(source)).toMatchObject({
    before: "",
    after: "first\n",
    additions: 1,
    deletions: 0,
  })
})

beforeEach(() => {
  renewApiAuthority()
  configure({ serverUrl: "http://127.0.0.1:7878", directory })
  __setHostTransportForTest(createTauriTransport("browser"))
})
afterEach(() => {
  globalThis.fetch = originalFetch
  __setHostTransportForTest(undefined)
  configure({ directory: "" })
})

test("an original file index returns that producer's actual endpoints and counts", async () => {
  const requests: { path: string; directory: string | null; method: string }[] = []
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input))
    requests.push({ path: url.pathname, directory: url.searchParams.get("directory"), method: init?.method ?? "GET" })
    return Response.json(part)
  }, originalFetch)
  const result = await readRecordedToolComparison(receipt)
  expect(result).toMatchObject({
    file: "notes.md",
    openPath: `${directory}/notes.md`,
    status: "modified",
    before: "one\n",
    after: "one\ntwo\n",
    additions: 1,
    deletions: 0,
    evidence: { kind: "complete", receipts: [{ ...receipt }] },
  })
  expect(requests).toEqual([
    { path: "/session/ses_original/message/msg_original/part/prt_original", directory, method: "GET" },
  ])
})

test("full and bounded rename observations retain the comparison identity and both recorded paths", async () => {
  const source = `${directory}/draft/原始方案.md`, target = `${directory}/deliverables/客户方案（已确认）.md`
  const moved = {
    status: "completed", output: "Original rename result\n".repeat(200),
    metadata: { files: [{ filePath: source, movePath: target, type: "move", before: "draft\n", after: "confirmed\n" }] },
  }
  const serialized = JSON.stringify(moved), integrity = {
    kind: "deferred" as const,
    outputBytes: new TextEncoder().encode(moved.output).byteLength,
    stateBytes: new TextEncoder().encode(serialized).byteLength,
    stateSha256: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized))), byte => byte.toString(16).padStart(2, "0")).join(""),
  }
  const bounded = { status: "completed", metadata: {
    [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: integrity,
    [CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]: [{ fileIndex: 0, filePath: source, movePath: target, status: "modified", isText: true, additions: 1, deletions: 1 }],
  } }
  for (const input of [moved, bounded]) {
    const changes = toolFileChangesFromState(input, directory, receipt)
    expect(changes[0]).toMatchObject({
      file: "draft/原始方案.md -> deliverables/客户方案（已确认）.md",
      openPath: target, previousPath: source, status: "modified", additions: 1, deletions: 1,
    })
  }
})

test("non-composable and conflicting intervals retain their recorded source and canonical destination", () => {
  const source = `${directory}/draft/原始方案.md`, target = `${directory}/deliverables/客户方案（已确认）.md`
  const input = (id: string, file: object) => ({
    agentID: "work", part: { ...part, callID: id, id, sessionID: "ses_rename", messageID: `msg_${id}`,
      state: { ...completed, metadata: { files: [file] } } },
  })
  const groups = reduceToolFileChangeGroups([
    input("move", { filePath: source, movePath: target, type: "move", before: "draft\n", after: "confirmed\n" }),
    input("edit", { filePath: target, type: "update", before: "confirmed\n", after: "confirmed\nreviewed\n" }),
  ], [], directory)
  expect(groups[0].changes[0]).toMatchObject({
    openPath: target, previousPath: source, evidence: { kind: "incomplete", reason: "unsupported_lifecycle" },
  })
  const conflicting = { ...groups[0], changes: [{ ...groups[0].changes[0], additions: 99 }] }
  expect(mergeChangeGroups([groups[0], conflicting])[0].changes[0]).toMatchObject({
    openPath: target, previousPath: source, evidence: { kind: "incomplete", reason: "conflicting_receipt" },
  })
})

test("an unresolved text resource retains both recorded rename paths and its explicit evidence contract", async () => {
  const source = `${directory}/draft/原始方案.md`, target = `${directory}/deliverables/客户方案（已确认）.md`
  const change = {
    file: "draft/原始方案.md -> deliverables/客户方案（已确认）.md",
    openPath: target, previousPath: source, status: "modified" as const, isText: true,
    additions: 1, deletions: 1, evidence: { kind: "complete" as const, receipts: [] },
  }
  expect(await resolveDiff({ filePath: change.file, groupID: "original-rename" }, [{
    id: "original-rename", observationKind: "tool_interval", additions: 1, deletions: 1, changes: [change],
  }])).toEqual({
    file: change.file, openPath: target, previousPath: source, status: "modified",
    additions: null, deletions: null, evidence: { kind: "incomplete", reason: "unknown_resource", receipts: [] },
  })
})

test("saved session and immutable build observations retain their actual file destinations", () => {
  const file = "deliverables/客户方案（已确认）.md"
  expect(savedSessionChangeGroups([{ file, status: "modified" }], "ses_saved")[0].changes[0]).toMatchObject({
    file, openPath: file, evidence: { kind: "incomplete", reason: "saved_session_flags_missing" },
  })
  expect(immutableBuildChangeGroups({
    sessionInvocationTopology: {
      taskID: "tsk_original", topLevelSessionIDs: ["ses_build"], edges: [],
      nodes: [{
        sessionID: "ses_build", agent: "implementation-engineer", kind: "build",
        orderKey: "1", time: { created: 1, updated: 2 },
      }],
    },
    buildObservations: [{
      id: "build_original", task_id: "tsk_original", session_id: "ses_build",
      contribution_commit_ref: null, published_commit_ref: null, diff_base_ref: null, diff_head_ref: null,
      diffs: [{ file, status: "added", is_binary: false,
        before: null, after: { oid: "a".repeat(40), bytes: 1 }, additions: 1, deletions: 0 }],
    }],
  })[0].changes[0]).toMatchObject({ file, openPath: file, status: "added", evidence: { kind: "complete" } })
})

test("saved session comparisons retain verified text, empty files and binary evidence", () => {
  const empty = { before: "", after: "", additions: 0, deletions: 0, status: "added" }
  const [group] = savedSessionChangeGroups([
    { ...empty, file: "review.txt", comparisonKind: "text", after: "Saved line.\n", additions: 1 },
    { ...empty, file: "empty.txt", comparisonKind: "text" },
    { ...empty, file: "sample.bin", comparisonKind: "binary" },
    { ...empty, file: "legacy.txt", comparisonKind: "unknown" },
  ], "ses_saved")

  expect(group.changes).toEqual([
    { file: "review.txt", openPath: "review.txt", status: "added", isText: true,
      before: "", after: "Saved line.\n", additions: 1, deletions: 0,
      evidence: { kind: "complete", receipts: [{ sessionID: "ses_saved", fileIndex: 0 }] } },
    { file: "empty.txt", openPath: "empty.txt", status: "added", isText: true,
      before: "", after: "", additions: 0, deletions: 0,
      evidence: { kind: "complete", receipts: [{ sessionID: "ses_saved", fileIndex: 1 }] } },
    { file: "sample.bin", openPath: "sample.bin", status: "added", isText: false,
      additions: null, deletions: null,
      evidence: { kind: "complete", receipts: [{ sessionID: "ses_saved", fileIndex: 2 }] } },
    { file: "legacy.txt", openPath: "legacy.txt", status: "added", additions: null, deletions: null,
      evidence: { kind: "incomplete", reason: "saved_session_flags_missing",
        receipts: [{ sessionID: "ses_saved", fileIndex: 3 }] } },
  ])
})

test("the shared reader accepts the exact immutable deferred outcome", async () => {
  const deferredPart = { ...part, state: { ...state, output: "Recorded immutable outcome\n".repeat(200) } }
  const serialized = JSON.stringify(deferredPart.state)
  const integrity = {
    kind: "deferred" as const,
    outputBytes: new TextEncoder().encode(deferredPart.state.output).byteLength,
    stateBytes: new TextEncoder().encode(serialized).byteLength,
    stateSha256: Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized))),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join(""),
  }
  globalThis.fetch = Object.assign(async () => Response.json(deferredPart), originalFetch)
  const loaded = await readToolPart({ ...receipt, authority: captureApiAuthority(), integrity })
  expect(loaded).toEqual(deferredPart)
  expect(retainedToolPart({ ...receipt, authority: captureApiAuthority(), integrity })).toBe(loaded)
  expect(await readRecordedToolComparison({ ...receipt, deferredState: integrity })).toMatchObject({
    before: "one\n",
    after: "one\ntwo\n",
    additions: 1,
    deletions: 0,
  })
})

test("verified outcomes retain their exact project-scoped cache entries", async () => {
  const authority = captureApiAuthority()
  const sources = ["D:/recorded-first", "D:/recorded-second"].map((project) => ({ ...receipt, directory: project, authority }))
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    const project = new URL(String(input)).searchParams.get("directory")
    return Response.json({ ...part, state: { ...state, output: `Recorded outcome for ${project}` } })
  }, originalFetch)
  const loaded = await Promise.all(sources.map(readToolPart))
  expect(sources.map(retainedToolPart)).toEqual(loaded)
  expect(loaded.map(({ state }) => state.status === "completed" && state.output)).toEqual([
    "Recorded outcome for D:/recorded-first",
    "Recorded outcome for D:/recorded-second",
  ])
})

test("a mismatched persisted identity returns the explicit recorded-part error", async () => {
  globalThis.fetch = Object.assign(async () => Response.json({ ...part, id: "prt_other" }), originalFetch)
  const result = await readToolPart({ ...receipt, authority: captureApiAuthority() }).catch((error) => error)
  expect(result).toBeInstanceOf(Error)
  expect(result.message).toBe("Recorded Tool Part prt_original returned drifted persisted identity")
})

test("an unfinished outcome returns the explicit terminal-outcome error", async () => {
  globalThis.fetch = Object.assign(async () => Response.json({ ...part, state: { status: "running" } }), originalFetch)
  const result = await readToolPart({ ...receipt, authority: captureApiAuthority() }).catch((error) => error)
  expect(result).toBeInstanceOf(Error)
  expect(result.message).toBe("Recorded Tool Part prt_original has no terminal outcome")
})

const attachmentSource = {
  url: `/attachment/prj_recorded/${"a".repeat(64)}.xlsx`,
  sha: "a".repeat(64),
  size: 5895,
}
const attachmentState = {
  ...completed,
  output: "Created the requested file",
  metadata: {
    filepath: `${directory}/deliverables/issue-register-updated.xlsx`,
    exists: false,
    bytes: 5895,
    source: attachmentSource,
  },
}

test("an attachment replacement preserves both original versions at the recorded destination", () => {
  const previousSource = {
    url: `/attachment/prj_recorded/${"b".repeat(64)}.jpg`, sha: "b".repeat(64), mime: "image/jpeg", size: 3701,
  }
  const source = { ...attachmentSource, url: `/attachment/prj_recorded/${attachmentSource.sha}.jpg`, mime: "image/jpeg" }
  const [change] = toolFileChangesFromState({
    ...attachmentState,
    metadata: { filepath: `${directory}/gallery/live.jpg`, exists: true, previousSource, source, bytes: source.size },
  }, directory, receipt)
  expect(change).toMatchObject({
    file: "gallery/live.jpg", status: "modified", isText: false, additions: null, deletions: null,
    beforeAttachment: { ...previousSource, filename: "live.jpg" },
    afterAttachment: { ...source, filename: "live.jpg" },
  })
  const entries = [[previousSource, source], [source, previousSource]].map(([before, after], i) => ({
    agentID: "coding", part: {
      ...part, tool: "write", id: `prt_swap_${i}`, state: {
        ...attachmentState,
        metadata: { filepath: change.openPath, exists: true, previousSource: before, source: after, bytes: after.size },
      },
    },
  }))
  const groups = reduceToolFileChangeGroups(entries, [], directory)
  expect(groups[0].changes).toMatchObject([{
    isText: false, status: "modified", evidence: {
      kind: "incomplete", reason: "binary_versions", receipts: [{ partID: "prt_swap_0" }, { partID: "prt_swap_1" }],
    },
  }])
  expect(summarizeChangeGroups(groups)).toMatchObject({ files: 1, isText: false, additions: null, deletions: null })
})

test("an image creation retains the recorded media and the destination name independently of the source name", () => {
  const image = {
    ...attachmentSource,
    url: `/attachment/prj_recorded/${attachmentSource.sha}.jpg`,
    filename: "全景,宽.jpg",
    mime: "image/jpeg",
  }
  const [change] = toolFileChangesFromState({
    ...attachmentState,
    metadata: { ...attachmentState.metadata, filepath: `${directory}/gallery/补交 样.jpg`, source: image },
  }, directory, receipt)
  expect(change.afterAttachment).toEqual({ ...image, filename: "补交 样.jpg" })
})

test("mixed script edits keep the original file indices and per-write attachment identities", async () => {
  const files = [
    { filePath: `${directory}/report.txt`, type: "add", before: "", after: "ready" },
    attachmentState.metadata,
    { ...attachmentState.metadata, filepath: `${directory}/other/copy.xlsx` },
  ]
  const state = { status: "completed", output: "3", metadata: { files } }
  globalThis.fetch = Object.assign(async () => Response.json({ ...part, tool: "run_script", state }), originalFetch)
  const selected = await readRecordedToolComparison({ ...receipt, fileIndex: 2 })
  expect(selected).toMatchObject({
    file: "other/copy.xlsx", afterAttachment: { ...attachmentSource, filename: "copy.xlsx" },
    evidence: { kind: "complete", receipts: [{ ...receipt, fileIndex: 2 }] },
  })
  const changes = toolFileChangesFromState(state, directory, receipt)
  expect(changes.map(change => change.file)).toEqual(["report.txt", "deliverables/issue-register-updated.xlsx", "other/copy.xlsx"])
})

test("a script change set too large for a path list resolves all ordered originals on demand", async () => {
  const files = Array.from({ length: 80 }, (_, i) => ({
    ...attachmentState.metadata, filepath: `${directory}/pack/record-${i}.xlsx`,
  }))
  const state = { ...completed, output: "80", metadata: { files } }
  const serialized = JSON.stringify(state)
  const integrity = {
    kind: "deferred", outputBytes: 2, stateBytes: new TextEncoder().encode(serialized).byteLength,
    stateSha256: new Bun.CryptoHasher("sha256").update(serialized).digest("hex"),
  }
  const original = { ...part, tool: "run_script", state }
  const bounded = { ...original, state: { ...completed, metadata: {
    [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: integrity, scriptFileChangeCount: files.length,
  } } }
  const inputs = [{ part: bounded, agentID: "chat" }]
  expect(reduceToolFileChangeGroups(inputs, [], directory)[0]).toMatchObject({
    observationKind: "path_coverage", unavailableReceipts: [{ partID: part.id }],
  })
  const response = Promise.withResolvers<Response>()
  globalThis.fetch = Object.assign(async () => response.promise, originalFetch)
  const request = new AbortController()
  const source = { inputs, facts: [], directory }
  const first = resolveConversationFileChangeSource(source, captureApiAuthority(), request.signal)
  const second = resolveConversationFileChangeSource(source, captureApiAuthority(), new AbortController().signal)
  request.abort()
  await expect(first).rejects.toMatchObject({ name: "AbortError" })
  response.resolve(Response.json(original))
  const [group] = await second
  expect(group.changes.length).toBe(files.length)
  expect(group.changes.find(change => change.file === "pack/record-79.xlsx")?.evidence.receipts).toMatchObject([
    { partID: part.id, fileIndex: 79 },
  ])
})

test("large tool changes preserve the recorded line and keep partial comparisons separate", () => {
  const excerpt = { firstLine: 86, beforeLines: 4510, afterLines: 4510, before: "原图核对\n", after: "原件比对\n" }
  const row = { filePath: directory + "/index.html", type: "update", additions: 1, deletions: 1, excerpt }
  const current = { ...part, tool: "run_script", state: { ...completed, metadata: { files: [row] } } }
  const [change] = toolFileChangesFromState(current.state, directory, receipt)
  expect(change).toMatchObject({
    file: "index.html", isText: true, additions: 1, deletions: 1, excerpt, evidence: { kind: "complete" },
  })
  const [group] = reduceToolFileChangeGroups([
    { part: current, agentID: "coding" },
    { part: { ...current, id: "prt_second" }, agentID: "coding" },
  ], [], directory)
  expect(group.changes[0].evidence).toMatchObject({ kind: "incomplete", reason: "excerpt" })
})

test("ambiguous empty endpoints report missing evidence and unknown statistics", () => {
  const state = { status: "completed", metadata: { files: [
    { filePath: "first.txt", type: "add", before: "", after: "", additions: 4511, deletions: 0 },
    { filePath: "second.txt", type: "update", before: "", after: "", additions: 0, deletions: 0 },
  ] } }
  const changes = toolFileChangesFromState(state, directory, receipt)
  expect(changes.map(item => item.file)).toEqual(["first.txt", "second.txt"])
  for (const change of changes) expect(change).toMatchObject({
    additions: null, deletions: null, evidence: { kind: "incomplete", reason: "missing_endpoints" },
  })
})

test("a completed attachment creation projects its exact recorded source and destination filename", async () => {
  globalThis.fetch = Object.assign(async () => Response.json({ ...part, tool: "write", state: attachmentState }), originalFetch)
  const result = await readRecordedToolComparison({ ...receipt, fileIndex: 0 })
  expect(result).toMatchObject({
    file: "deliverables/issue-register-updated.xlsx",
    status: "added",
    isText: false,
    additions: null,
    deletions: null,
    afterAttachment: { ...attachmentSource, filename: "issue-register-updated.xlsx", mime: "" },
    evidence: { kind: "complete", receipts: [{ ...receipt, fileIndex: 0 }] },
  })
})

test.each(["added", "modified"] as const)("bounded binary %s observations load the recorded original versions", async status => {
  const previousSource = { url: `/attachment/prj_recorded/${"c".repeat(64)}.xlsx`, sha: "c".repeat(64), size: 5000 }
  const deferredState = {
    ...attachmentState, output: attachmentState.output.repeat(200),
    metadata: status === "added" ? attachmentState.metadata : { ...attachmentState.metadata, exists: true, previousSource },
  }
  const serialized = JSON.stringify(deferredState)
  const integrity = {
    kind: "deferred" as const,
    outputBytes: new TextEncoder().encode(deferredState.output).byteLength,
    stateBytes: new TextEncoder().encode(serialized).byteLength,
    stateSha256: Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized))),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join(""),
  }
  const changes = toolFileChangesFromState({
    status: "completed",
    metadata: {
      [CONVERSATION_DEFERRED_TOOL_STATE_METADATA_KEY]: integrity,
      [CONVERSATION_TOOL_FILE_CHANGES_METADATA_KEY]: [{
        fileIndex: 0,
        filePath: attachmentState.metadata.filepath,
        status,
        isText: false,
        additions: null,
        deletions: null,
      }],
    },
  }, directory, { ...receipt, deferredState: integrity })
  const requests: string[] = []
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    requests.push(new URL(String(input)).pathname)
    return Response.json({ ...part, tool: "write", state: deferredState })
  }, originalFetch)
  const result = await resolveDiff({ filePath: changes[0].file, groupID: "original-write" }, [{
    id: "original-write",
    observationKind: "tool_interval",
    additions: null,
    deletions: null,
    changes,
  }])
  expect(result).toMatchObject({
    file: "deliverables/issue-register-updated.xlsx",
    isText: false,
    status,
    ...(status === "modified" ? { beforeAttachment: { ...previousSource, filename: "issue-register-updated.xlsx", mime: "" } } : {}),
    afterAttachment: { ...attachmentSource, filename: "issue-register-updated.xlsx", mime: "" },
    evidence: { kind: "complete" },
  })
  expect(requests).toEqual(["/session/ses_original/message/msg_original/part/prt_original"])
})

test("independent comparison subscribers share a read and one can retire while the other accepts it", async () => {
  const request = Promise.withResolvers<Response>()
  const signals: AbortSignal[] = []
  globalThis.fetch = Object.assign(async (_: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (init?.signal) signals.push(init.signal)
    return request.promise
  }, originalFetch)
  const controller = new AbortController()
  const first = readRecordedToolComparison({ ...receipt, signal: controller.signal })
  const second = readToolPart({ ...receipt, authority: captureApiAuthority() })
  controller.abort()
  await expect(first).rejects.toMatchObject({ name: "AbortError" })
  request.resolve(Response.json(part))
  expect(await second).toMatchObject(part)
  expect(signals.map(signal => signal.aborted)).toEqual([false])
})

test("retiring the final comparison subscriber aborts the underlying read and allows a fresh read", async () => {
  const transport = Promise.withResolvers<AbortSignal>()
  globalThis.fetch = Object.assign(async (_: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const signal = init?.signal
    if (!signal) throw new Error("expected a transport signal")
    transport.resolve(signal)
    return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  }, originalFetch)
  const subscribers = [new AbortController(), new AbortController()]
  const requests = subscribers.map(({ signal }) => readRecordedToolComparison({ ...receipt, signal }))
  const pending = Promise.allSettled(requests)
  const signal = await transport.promise
  subscribers.forEach(controller => controller.abort())
  expect(await pending).toMatchObject(subscribers.map(() => ({ status: "rejected", reason: { name: "AbortError" } })))
  expect(signal.reason).toMatchObject({ name: "AbortError" })
  globalThis.fetch = Object.assign(async () => Response.json(part), originalFetch)
  expect(await readRecordedToolComparison(receipt)).toMatchObject({ before: "one\n", after: "one\ntwo\n" })
})
