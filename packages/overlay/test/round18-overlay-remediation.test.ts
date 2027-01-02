import { afterEach, expect, mock, test } from "bun:test"
import type { TransportRequest, TransportResponse } from "../src/services/host-transport"
import type { AutomationRunView } from "../src/services/automations"

// The isolated runner defaults to Solid's server entry. Resolve the real client
// signals and keyed store for this process, without loading a renderer.
const solid = await import("solid-js/dist/solid.js")
mock.module("solid-js", () => solid)
const store = await import("solid-js/store/dist/store.js")
mock.module("solid-js/store", () => store)
const { createRoot, createEffect, createSignal } = await import("solid-js")
const { HOST_CAPABILITIES } = await import("../src/services/host-transport")
const { __setHostTransportForTest } = await import("../src/services/host-transport-runtime")
const { renewApiAuthority } = await import("../src/services/api")
const {
  openFileEditor, closeFileEditor, deleteFileItem, moveFileItem, registerFileEditorBeforeNavigate,
  selectedFileTarget, fileEditorAdmissionPhase,
} = await import("../src/services/file-workbench")
const { createManualRunWaits } = await import("../src/components/settings/scheduled-automations/reads")
const { manualRunStorage } = await import("./manual-run-storage")
const {
  manualRunSettlementRevision, reconcilePendingAutomationRun, runAutomationNow,
} = await import("../src/services/automations")
const { createProxyDraftCache, proxyDraftKey } = await import("../src/components/settings/network-proxy-draft")
const {
  missionBoardStore, missionDraftPending, reloadMissionBoard, retireMissionBoardProjection,
} = await import("../src/services/mission-board")
const { artifactSourceAnchor } = await import("../src/services/conversation-scroll")

type Reply = { status?: number; body: unknown }

function transport(reply: (request: TransportRequest) => Reply | Promise<Reply>) {
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      const result = await reply(request)
      const status = result.status ?? 200
      return { status, ok: status < 400, headers: {}, body: result.body as T }
    },
    openStream() { throw new Error("Unexpected stream") },
    async native() { throw new Error("Unexpected native operation") },
  })
}

afterEach(() => {
  __setHostTransportForTest(undefined)
  retireMissionBoardProjection()
})

for (const operation of ["rename", "delete"] as const) {
  for (const change of ["saved", "resource", "revision", "after-read"] as const) {
    test(`${operation} after saving preserves the exact entry guard with ${change}`, async () => {
      const path = "log.md"
      const scope = { directory: "/repo" }
      await openFileEditor(path, scope)
      const saved = { resourceID: "project-log", revision: "committed" }
      const live = {
        resourceID: change === "resource" ? "other" : saved.resourceID,
        revision: change === "revision" ? "external" : saved.revision,
      }
      const replaced = change === "resource" || change === "revision"
      let disk = replaced ? { entry: "replacement", text: "external" } : { entry: "written", text: "draft" }
      let dirty = true
      const unregister = registerFileEditorBeforeNavigate({
        confirmLeave: async () => { dirty = false; return 2 },
        getRevision: () => dirty ? 1 : 2,
        getSavedSnapshot: () => saved,
        isBusy: () => false,
        isDirty: () => dirty,
      })
      const receipt = operation === "rename" ? { previousPath: path, path: "new.md" } : { path }
      const guards: unknown[] = []
      transport(request => {
        if (request.path === "file/stat") {
          return { body: [{ path, entryKind: "file", entryIdentity: disk.entry }] }
        }
        if (request.path === "file/content") {
          expect(request.query).toMatchObject({ path, directory: "/repo", includeDiff: "false" })
          if (change === "after-read") disk = { entry: "replacement", text: "external" }
          return { body: live }
        }
        const guard = request.body?.kind === "json"
          ? (request.body.value as { expectedEntryIdentity: string }).expectedEntryIdentity
          : request.query?.expectedEntryIdentity
        guards.push(guard)
        if (guard !== disk.entry) return { status: 409, body: { name: "FileEntryChangedError", data: { path } } }
        disk = { entry: "removed", text: "" }
        return { body: receipt }
      })
      try {
        const source = { path, entryKind: "file" as const, entryIdentity: "selected" }
        const result = operation === "rename" ? moveFileItem(source, "new.md", scope) : deleteFileItem(source, scope)
        if (change === "saved") {
          expect(await result).toEqual(receipt)
          expect(disk.entry).toBe("removed")
        } else {
          await expect(result).rejects.toMatchObject({ status: 409, body: { name: "FileEntryChangedError" } })
          expect(disk).toEqual({ entry: "replacement", text: "external" })
          expect(selectedFileTarget()?.path).toBe(path)
        }
        expect(guards).toEqual([replaced ? "selected" : "written"])
        expect(fileEditorAdmissionPhase()).toBe("idle")
      } finally {
        unregister()
        await closeFileEditor()
      }
    })
  }
}

test("stale completion retires only its own wait and unmount aborts the current retry", () => {
  const released: object[] = []
  const { waits, dispose } = createRoot(dispose => ({
    waits: createManualRunWaits(() => true, owner => released.push(owner)), dispose,
  }))
  const first = waits.start("a")
  waits.stop()
  const retry = waits.start("a")
  waits.finish(first, true)
  expect(first.controller.signal.aborted).toBe(true)
  expect(waits.current()?.owner).toBe(retry.owner)
  retry.controller.signal.throwIfAborted()
  dispose()
  expect(retry.controller.signal.aborted).toBe(true)
  expect(released).toHaveLength(2)
  expect(released[0]).toBe(first.owner)
  expect(released[1]).toBe(retry.owner)
})

test("inactive surface and authority change each release their captured manual run", () => {
  const [active, setActive] = createSignal(true)
  const released: string[] = []
  const { waits, dispose } = createRoot(dispose => ({
    waits: createManualRunWaits(active, owner => released.push(owner.id)), dispose,
  }))
  try {
    const first = waits.start("a")
    setActive(false)
    expect(first.controller.signal.aborted).toBe(true)
    setActive(true)
    const second = waits.start("b")
    renewApiAuthority()
    expect(second.controller.signal.aborted).toBe(true)
    expect(released).toEqual(["a", "b"])
  } finally {
    dispose()
  }
})

function completed(id: string): AutomationRunView {
  return {
    id: "run-" + id, automationId: id, fireId: "fire-" + id, origin: "manual_api",
    targetScope: "global", targetProjectId: "project", session: null, outcome: "succeeded",
    disposition: null, closureEventID: null, fireStartedAt: 1, startedAt: 1, completedAt: 2, error: null,
  }
}

test("late replies wake the mounted receipt observer only for a matching key and request", async () => {
  const { storage, receipts } = manualRunStorage()
  const events: AutomationRunView[][] = []
  const initial = manualRunSettlementRevision()
  const dispose = createRoot(dispose => {
    createEffect(() => {
      manualRunSettlementRevision()
      const runs = reconcilePendingAutomationRun("a", receipts)
      if (runs) events.push(runs)
    })
    return dispose
  })
  try {
    const replies = [Promise.withResolvers<Reply>(), Promise.withResolvers<Reply>()]
    const dispatched = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    let index = 0
    transport(request => {
      const slot = index++
      expect(request.body).toEqual({ kind: "json", value: { requestID: receipts.pendingRequestID("a"), expectedRevisionId: "r1" } })
      dispatched[slot].resolve()
      return replies[slot].promise
    })
    const key = receipts.storageKey("a")
    for (const slot of [0, 1]) {
      const controller = new AbortController()
      const pending = runAutomationNow({ id: "a", revisionId: "r1" }, controller.signal, receipts)
      await dispatched[slot].promise
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: "AbortError" })
      if (slot === 0) storage.set(key, JSON.stringify({ requestID: "new-request", expectedRevisionId: "r1" }))
    }
    replies[0].resolve({ body: [completed("a")] })
    await Bun.sleep(0)
    expect(receipts.pendingRequestID("a")).toBe("new-request")
    replies[1].resolve({ body: [completed("a")] })
    await Bun.sleep(0)
    expect({ events, revision: manualRunSettlementRevision(), pending: storage.size }).toEqual({
      events: [[completed("a")]], revision: initial + 1, pending: 0,
    })
  } finally {
    dispose()
  }
})

test("a stopped request and its retry share a receipt while a distinct automation settles independently", async () => {
  const { receipts, storage } = manualRunStorage()
  const firstReply = Promise.withResolvers<Reply>()
  const firstDispatch = Promise.withResolvers<void>()
  const requests: unknown[] = []
  transport(request => {
    requests.push(request.body)
    if (requests.length === 1) {
      firstDispatch.resolve()
      return firstReply.promise
    }
    return { body: [completed(request.path.endsWith("/a/run") ? "a" : "b")] }
  })
  const firstWait = new AbortController()
  const first = runAutomationNow({ id: "a", revisionId: "reviewed" }, firstWait.signal, receipts)
  await firstDispatch.promise
  const requestID = receipts.pendingRequestID("a")
  firstWait.abort()
  await expect(first).rejects.toMatchObject({ name: "AbortError" })
  const other = await receipts.acquire("b", "independent")
  const results = await Promise.all([
    runAutomationNow({ id: "a", revisionId: "changed" }, undefined, receipts),
    runAutomationNow({ id: "b", revisionId: "independent" }, undefined, receipts),
  ])
  firstReply.resolve({ body: [completed("a")] })
  await Bun.sleep(0)
  expect(requests).toEqual([
    { kind: "json", value: { requestID, expectedRevisionId: "reviewed" } },
    { kind: "json", value: { requestID, expectedRevisionId: "reviewed" } },
    { kind: "json", value: { requestID: other.requestID, expectedRevisionId: "independent" } },
  ])
  expect(results).toEqual([[completed("a")], [completed("b")]])
  expect(storage.size).toBe(0)
})

test("proxy drafts isolate per project scope, survive project round-trips, and retire via token or clearAll", () => {
  const [scope, select] = createSignal({ revision: 1, directory: "C:/Repo", task: "a", epoch: 1 })
  const key = () => proxyDraftKey(scope(), scope().directory, scope().task)
  const cache = createProxyDraftCache(key)
  const draft = { username: "sample", password: "synthetic", url: "http://proxy", llmProvider: true, webResearch: false }
  const original = scope()
  cache.write(draft)
  select({ ...original, directory: "c:/repo", epoch: 2 })
  expect(cache.read()?.draft).toEqual(draft)
  const saving = cache.read()!.token
  const newer = { ...draft, username: "newer" }
  cache.write(newer)
  cache.clear(saving)
  expect(cache.read()?.draft).toEqual(newer)
  // Switching to another project or task isolates its draft slot while preserving the original project's draft.
  for (const change of [{ task: "b" }, { directory: "D:/Other" }]) {
    select({ ...original, ...change })
    expect(cache.read()).toBeUndefined()
    select(original)
    expect(cache.read()?.draft).toEqual(newer)
  }
  // An in-flight save settling after switching to another project clears only its matching token.
  const committedToken = cache.read()!.token
  select({ ...original, directory: "D:/Other" })
  const otherDraft = { ...draft, url: "http://other-proxy" }
  cache.write(otherDraft)
  cache.clear(committedToken)
  expect(cache.read()?.draft).toEqual(otherDraft)
  expect(cache.size).toBe(1)
  // Authority/account change retires all cached scopes at once.
  cache.clearAll()
  expect(cache.size).toBe(0)
  cache.write(draft)
  cache.clear()
  expect(cache.size).toBe(0)
})

test("an activity read merges the owning directory in global order and preserves other draft receipts", async () => {
  const stale = { sessionID: "ses_n", directory: "/north", updated: 1, boardLane: "running", tasks: [] }
  const draft = { sessionID: "ses_s", directory: "/south", updated: 3, pendingPrompt: { text: "inspect" }, tasks: [] }
  const next = { ...stale, updated: 4, boardLane: "attention", pendingInteractions: 1 }
  const other = { ...stale, updated: 3, sessionID: "ses_z" }
  const reads: unknown[] = []
  transport(request => {
    reads.push([request.path, request.query?.directory])
    return { body: request.query?.directory === "/north" ? [next, other] : [other, draft, stale] }
  })
  await reloadMissionBoard()
  const savedAt = missionBoardStore.acceptedListRevision
  await reloadMissionBoard(undefined, stale.sessionID)
  expect(reads).toEqual([["mission", undefined], ["mission", "/north"]])
  expect(missionBoardStore.records).toEqual([next, other, draft])
  expect(missionDraftPending("ses_waiting_for_full_read", savedAt)).toBe(true)
})

test("only accepted complete mission lists advance draft retirement, including an empty first refresh", async () => {
  const savedAt = missionBoardStore.acceptedListRevision
  let savedRevision = savedAt
  const replies: Reply[] = [
    { status: 503, body: { message: "offline" } }, { body: [] },
    { body: [{ sessionID: "s", pendingPrompt: { text: "saved" }, tasks: [] }] },
    { body: [{ sessionID: "s", tasks: [] }] },
  ]
  transport(() => replies.shift()!)
  const observations: unknown[] = []
  for (let i = 0; i < 4; i++) {
    const accepted = await reloadMissionBoard()
    if (i === 2) savedRevision = missionBoardStore.acceptedListRevision // New save of the pending draft.
    observations.push([accepted, missionBoardStore.acceptedListRevision - savedAt, missionDraftPending("s", savedRevision)])
  }
  expect(observations).toEqual([
    [false, 0, true], [true, 1, false], [true, 2, true], [true, 3, false],
  ])
})

test("interactive navigation selects the second canonical record in the producer message", () => {
  const locator = {
    kind: "interactive" as const, renderer: "spreadsheet@1", sessionID: "producer", messageID: "m", artifactID: "second",
  }
  expect(artifactSourceAnchor({ sessionID: "root", messageID: "summary", locator })).toEqual({
    sessionID: "producer", messageID: "m", artifactID: "second",
  })
})
