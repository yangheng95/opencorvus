import { fixtureVcs } from "./fixtures/board"
import { afterEach, expect, test } from "bun:test"
import { ApiAuthorityChangedError, captureApiAuthority, configure, getServerUrl, renewApiAuthority } from "../src/services/api"
import { createTauriTransport } from "../src/services/tauri-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { TransportRequest, TransportResponse } from "../src/services/host-transport"
import { acknowledgeMailboxItem, deleteMailboxItem, deleteMailboxItems, markAllMailboxItemsRead } from "../src/services/mailbox"
import { InteractionSubmissionConflict, rejectInteraction, replyInteraction } from "../src/services/interaction-reply"
import { currentProjectVcs, setBoardStore } from "../src/store/board"
import { appStore, setAppStore } from "../src/store/app"
import { retireMetaProjection } from "../src/services/meta"
import { isImeKeyboardEvent } from "../src/utils/keyboard"

const original = getServerUrl()
const directory = "D:/wave63/project"
function requests(respond: (request: TransportRequest) => unknown) {
  configure({ serverUrl: "http://wave63.invalid", directory })
  const received: TransportRequest[] = []
  __setHostTransportForTest({
    ...createTauriTransport("browser"),
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      received.push(request)
      return { status: 200, ok: true, headers: {}, body: await respond(request) as T }
    },
  })
  return received
}

afterEach(() => {
  __setHostTransportForTest(undefined)
  configure({ serverUrl: original, directory: "" })
})

test("mailbox operations keep the selected IDs, signal, authority and server receipts", async () => {
  const calls = requests((request) => request.path === "mailbox/a"
    ? { changed: true, messageID: "a", action: "delete" } : { changedCount: 2 })
  const owner = { authority: captureApiAuthority(), signal: new AbortController().signal }
  expect(await deleteMailboxItem("a", owner.authority, owner.signal)).toMatchObject({ changed: true, messageID: "a" })
  expect(await deleteMailboxItems(["a", "b"], owner.authority, owner.signal)).toEqual({ changedCount: 2 })
  await acknowledgeMailboxItem("b", "read", owner.authority, owner.signal)
  expect(await markAllMailboxItemsRead(owner.authority, owner.signal)).toEqual({ changedCount: 2 })
  expect(calls.map(({ authority, method, path }) => [authority, method, path])).toEqual([
    [owner.authority, "DELETE", "mailbox/a"], [owner.authority, "DELETE", "mailbox"],
    [owner.authority, "PATCH", "mailbox/b"], [owner.authority, "PATCH", "mailbox/read-all"],
  ])
  expect(calls.map((call) => call.signal === owner.signal)).toEqual([true, true, true, true])
  expect(calls[1].body).toEqual({ kind: "json", value: { messageIDs: ["a", "b"] } })
  expect(calls[2].body).toEqual({ kind: "json", value: { action: "read" } })
})

test("retired confirmation rejects each stale mailbox action before dispatch", async () => {
  const controller = new AbortController()
  const owner = { authority: captureApiAuthority(), signal: controller.signal }
  renewApiAuthority()
  controller.abort()
  for (const result of [deleteMailboxItem("a", owner.authority, owner.signal), deleteMailboxItems(["a", "b"], owner.authority, owner.signal),
    acknowledgeMailboxItem("b", "read", owner.authority, owner.signal), markAllMailboxItemsRead(owner.authority, owner.signal)]) {
    const error = await result.catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(ApiAuthorityChangedError)
    expect(error).toMatchObject({ phase: "before_dispatch", expectedRevision: owner.authority.revision })
  }
})

test("same scoped interaction coalesces while distinct projects, endpoints and authorities settle independently", async () => {
  const pending = Promise.withResolvers<void>()
  const calls = requests(() => pending.promise)
  const target = { id: "same", directory }
  const first = captureApiAuthority()
  const question = (owner = target) => replyInteraction(owner, "answer", { answers: [["yes"]] }, "question")
  const submitted = question()
  const coalesced = question({ ...target, directory: "d:\\wave63\\PROJECT\\" })
  expect(coalesced).toBe(submitted)
  await expect(rejectInteraction(target, "question")).rejects.toBeInstanceOf(InteractionSubmissionConflict)
  const previous = Promise.allSettled([
    submitted, coalesced,
    rejectInteraction(target, "permission"),
    rejectInteraction({ ...target, directory: "D:/other" }, "question"),
  ])
  renewApiAuthority()
  const second = captureApiAuthority()
  const fresh = question()
  pending.resolve()
  await fresh
  const results = await previous
  expect(results.map((result) => result.status === "rejected" && result.reason.phase))
    .toEqual(["response", "response", "response", "response"])
  expect(calls.map(({ authority, query, path }) => [authority, query?.directory, path])).toEqual([
    [first, directory, "question/same/reply"], [first, directory, "permission/same/reply"],
    [first, "D:/other", "question/same/reject"], [second, directory, "question/same/reply"],
  ])
})

test("the current branch follows connected metadata ownership across retirement and re-admission", () => {
  const connected = appStore.connected
  try {
    setAppStore("connected", true)
    setBoardStore({ vcsDirectory: directory, vcs: fixtureVcs({ branch: "main" }), metadataAuthorityRevision: captureApiAuthority().revision })
    expect(currentProjectVcs(directory)?.branch).toBe("main")
    expect(currentProjectVcs("D:/other")).toBeNull()
    retireMetaProjection(false)
    expect(currentProjectVcs(directory)).toBeNull()
    renewApiAuthority()
    setBoardStore({ vcs: fixtureVcs({ branch: "next" }), metadataAuthorityRevision: captureApiAuthority().revision })
    expect(currentProjectVcs(directory)?.branch).toBe("next")
    setAppStore("connected", false)
    expect(currentProjectVcs(directory)).toBeNull()
  } finally {
    setAppStore("connected", connected)
    retireMetaProjection(true)
  }
})

test("composition and WebKit process keys retain input ownership", () => {
  expect([isImeKeyboardEvent({ isComposing: true, keyCode: 13 }),
    isImeKeyboardEvent({ isComposing: false, keyCode: 229 }),
    isImeKeyboardEvent({ isComposing: false, keyCode: 13 }),
    isImeKeyboardEvent({ isComposing: false, keyCode: 27 })]).toEqual([true, true, false, false])
})
