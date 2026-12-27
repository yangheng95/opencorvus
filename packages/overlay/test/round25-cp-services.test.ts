import { afterEach, expect, test } from "bun:test"
import { configure } from "../src/services/api"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { requestSessionTurnRewind, RewindRequestError, submitTaskRewind } from "../src/services/rewind"
import { boardStore, setBoardStore } from "../src/store/board"
import { type BrowserRecord } from "../src/services/browser-record-storage"
import {
  captureComposerDraftRevision, composerDraftAttachments, composerDraftsReady, composerDraftText, composerQuotation, composerSubmission,
  migrateComposerDraftRevisions, moveComposerDraft, setComposerDraft, setComposerDraftAttachments,
  setComposerQuotation, settleAcceptedComposerDraft, startComposerDraftStorage, type ComposerDraftRecords,
} from "../src/services/composer-draft"
import { resolveComposerModelState } from "../src/services/composer-model"
import {
  observeFileWorkbenchCheckout, requestOpenFileDiskCheck, workspaceFileChangeRevision,
} from "../src/services/file-workbench"
import {
  collectSquadConfigurationUpdates, mergeSquadConfigurationDraft, retainSquadConfigurationEdits,
} from "../src/components/settings/expert-squad/configuration-draft"
import { resolveTablePostCommitTarget, computeScrollRevealLeft, computeScrollRevealTop } from "../src/utils/table-navigation"

const directory = "D:/workspace/source"
const other = "D:/workspace/other"
const source = { kind: "session", id: "ses_origin", directory, sessionKind: "conversation" } as const
const originalSource = boardStore.selectedSource
const originalEpoch = boardStore.selectEpoch

afterEach(() => {
  __setHostTransportForTest(undefined)
  setBoardStore({ selectedSource: originalSource, selectEpoch: originalEpoch })
  configure({ directory: "" })
})

function transport(read: (request: TransportRequest) => Promise<TransportResponse>): HostTransport {
  return {
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest) {
      return await read(request) as TransportResponse<T>
    },
    openStream() { throw new Error("Unexpected stream") },
    async native() { throw new Error("Unexpected native request") },
  }
}

test("task rewind sends its owning directory and retains response diagnostics", async () => {
  configure({ directory: other })
  const requests: TransportRequest[] = []
  const body = { code: "revision_mismatch", revision: 123 }
  __setHostTransportForTest(transport(async request => {
    requests.push(request)
    return { status: 409, ok: false, headers: {}, body }
  }))
  const failure = await submitTaskRewind({ directory, taskID: "tsk_A", anchorID: "evt_A", cursorTime: 8 })
    .catch((error: unknown) => error)
  expect(requests[0]).toMatchObject({ method: "POST", path: "task/tsk_A/rewind", query: { directory } })
  expect(failure).toBeInstanceOf(RewindRequestError)
  expect(failure).toMatchObject({ status: 409, path: "task/tsk_A/rewind", body })
})

test("a later preview and a new selection occurrence retire pending rewind reads", async () => {
  configure({ directory: other })
  setBoardStore("selectedSource", source)
  const reads: Array<{ request: TransportRequest; resolve: (response: TransportResponse) => void }> = []
  __setHostTransportForTest(transport(request => new Promise(resolve => reads.push({ request, resolve }))))
  const target = { sessionID: source.id, targetMessageID: "msg_A", directory }
  const first = requestSessionTurnRewind(target)
  const second = requestSessionTurnRewind({ ...target, targetMessageID: "msg_B" })
  const result = (targetMessageID: string) => ({
    status: 200, ok: true, headers: {},
    body: { sessionID: source.id, targetMessageID, previewToken: targetMessageID, messagesAfterTarget: 1, affectedFiles: [] },
  })
  expect(reads.map(({ request }) => request.query?.directory)).toEqual([directory, directory])
  reads[0].resolve(result("msg_A"))
  expect(await first).toBeUndefined()
  setBoardStore("selectEpoch", originalEpoch + 2)
  reads[1].resolve(result("msg_B"))
  expect(await second).toBeUndefined()
})

const file = { kind: "file", filename: "a.csv", mime: "text/csv", url: "/attachment/a", size: 4 } as const
const extra = { ...file, filename: "b.csv", url: "/attachment/b" }
const session = "session:one"
const sibling = "session:two"

async function withDrafts(run: () => Promise<void>) {
  let stored: ComposerDraftRecords = {}
  const record: BrowserRecord<ComposerDraftRecords> = {
    read: async () => structuredClone(stored),
    async write(mutate) {
      const result = mutate(stored)
      stored = structuredClone(result.records)
      return result
    },
    close() {},
  }
  const stop = startComposerDraftStorage(async () => record)
  try {
    // The initial asynchronous read publishes this store before its first authored edit.
    await Bun.sleep(0)
    expect(composerDraftsReady()).toBe(true)
    await run()
  } finally {
    stop()
  }
}

test("acceptance after a launcher transfer consumes only submitted occurrences in the original session", () =>
  withDrafts(async () => {
    const launcher = "launcher:new:project:page"
    setComposerDraft(launcher, "one")
    setComposerDraftAttachments(launcher, [file])
    moveComposerDraft(launcher, session)
    await composerSubmission(session, "request-1")
    const sent = captureComposerDraftRevision(session)!
    setComposerDraft(session, "two")
    setComposerDraftAttachments(session, [file, extra])
    setComposerDraft(sibling, "three")
    setComposerDraftAttachments(sibling, [file])
    await settleAcceptedComposerDraft(sent)
    expect([composerDraftText(session), composerDraftAttachments(session)]).toEqual(["two", [extra]])
    expect([composerDraftText(sibling), composerDraftAttachments(sibling)]).toEqual(["three", [file]])
  }))

test("identical retyped prose and reattached files own new revisions", () =>
  withDrafts(async () => {
    setComposerDraft(session, "one")
    setComposerDraftAttachments(session, [file])
    await composerSubmission(session, "request-2")
    const sent = captureComposerDraftRevision(session)!
    setComposerDraft(session, "")
    setComposerDraft(session, "one")
    setComposerDraftAttachments(session, [])
    setComposerDraftAttachments(session, [file])
    await settleAcceptedComposerDraft(sent)
    expect([composerDraftText(session), composerDraftAttachments(session)]).toEqual(["one", [file]])
  }))

test("an edit queued during receipt persistence keeps only new chips and quotation", () =>
  withDrafts(async () => {
    setComposerDraft(session, "one")
    setComposerDraftAttachments(session, [file])
    await composerSubmission(session, "request-3")
    const sent = captureComposerDraftRevision(session)!
    expect(composerDraftAttachments(session)).toEqual([file])
    const settling = settleAcceptedComposerDraft(sent)
    const quotation = { sessionID: "ses_2", messageID: "msg_2", text: "two" }
    setComposerDraftAttachments(session, [file, extra])
    setComposerQuotation(session, quotation)
    expect(await settling).toBe(true)
    await composerSubmission(session, "request-4")
    expect([composerDraftText(session), composerDraftAttachments(session), composerQuotation(session)])
      .toEqual(["", [extra], quotation])
  }))

test("file-only acceptance preserves the exact duplicate added after dispatch", () =>
  withDrafts(async () => {
    setComposerDraftAttachments(session, [file])
    await composerSubmission(session, "request-5")
    const sent = captureComposerDraftRevision(session)!
    setComposerDraftAttachments(session, [file, file])
    const appended = captureComposerDraftRevision(session)!.entry.attachments![1]
    await settleAcceptedComposerDraft(sent)
    expect(captureComposerDraftRevision(session)?.entry.attachments).toEqual([appended])
  }))

test("version four preserves existing launcher ownership and separates duplicate attachment occurrences", () => {
  const page = "launcher:new:project:owned"
  const upgraded = migrateComposerDraftRevisions({
    [page]: { text: "one", updated: 8, attachments: [file, file] },
    "launcher:new": { text: "two", updated: 9 },
  }, "other")
  expect(upgraded[page].text).toBe("one")
  expect(upgraded["launcher:new::other"].text).toBe("two")
  expect(new Set(upgraded[page].attachments?.map(item => item.attachmentRevision)).size).toBe(2)
})

test("squad refresh overlays only dirty fields and explicit clears", () => {
  const fields = ([
    { key: "a", type: "text", value: "one" },
    { key: "b", type: "text", value: "two" },
    { key: "c", type: "boolean", value: true },
    { key: "d", type: "secret" },
  ] as const).map(field => ({ ...field, label: field.key, configured: true, required: false }))
  const draft = retainSquadConfigurationEdits(fields, { a: "new", b: " two ", c: true, d: "" }, { d: true }, 7)
  const refreshed = [fields[0], { ...fields[1], value: "fresh" }, { ...fields[2], value: false }, fields[3]]
  const { values, clears } = mergeSquadConfigurationDraft(refreshed, draft)
  expect(values).toEqual({ a: "new", b: "fresh", c: false, d: "" })
  expect(collectSquadConfigurationUpdates(refreshed, values, clears)).toEqual({ a: "new", d: null })
})

test("catalog readiness distinguishes pending, failure, confirmed absence, availability and omitted status", () => {
  const model = "provider/model"
  const base = { selectedSource: false, composerModel: "", config: { model }, connectedModelIDs: new Set<string>() }
  expect(resolveComposerModelState({ ...base, catalogStatus: "pending" }))
    .toMatchObject({ effectiveModel: model, available: false, checking: true, requiresSelection: false })
  expect(resolveComposerModelState({ ...base, catalogStatus: "failed" }))
    .toMatchObject({ effectiveModel: model, available: false, catalogFailed: true, requiresSelection: false })
  expect(resolveComposerModelState({ ...base, catalogStatus: "ready" }))
    .toMatchObject({ available: false, requiresSelection: true, unavailable: true })
  base.connectedModelIDs.add(model)
  expect(resolveComposerModelState({ ...base, catalogStatus: "ready" }).available).toBe(true)
  expect(resolveComposerModelState({ ...base, selectedSource: true, composerModel: model }))
    .toEqual({ effectiveModel: model, available: true, requiresSelection: false })
})

test("workspace revision follows only active project events and explicit global refresh", () => {
  setBoardStore("selectedSource", source)
  const start = workspaceFileChangeRevision()
  requestOpenFileDiskCheck({ directory: other, path: "a" })
  observeFileWorkbenchCheckout(other)
  expect(workspaceFileChangeRevision()).toBe(start)
  requestOpenFileDiskCheck({ directory, path: "a" })
  observeFileWorkbenchCheckout(directory)
  requestOpenFileDiskCheck()
  expect(workspaceFileChangeRevision()).toBe(start + 3)
})

test("table navigation maps record coordinates and nearest-edge scroll offsets in both directions", () => {
  const keys = ["a", "b", "c"].map(column => ({ sourceRecord: "1", column }))
  expect(resolveTablePostCommitTarget(keys, keys[1], "tab")).toEqual(keys[2])
  expect(resolveTablePostCommitTarget(keys, keys[1], "shift_tab")).toEqual(keys[0])
  expect(computeScrollRevealLeft({ scrollLeft: 0, clientWidth: 80, itemLeft: 65, itemRight: 110 })).toBe(34)
  expect(computeScrollRevealLeft({ scrollLeft: 90, clientWidth: 80, itemLeft: 30, itemRight: 60 })).toBe(26)
  expect(computeScrollRevealTop({ scrollTop: 70, clientHeight: 80, stickyHeaderHeight: 15, itemTop: 75, itemBottom: 95 })).toBe(56)
})
