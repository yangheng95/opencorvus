import { expect, test } from "bun:test"
import { captureApiAuthority, serverSettledRequest } from "../src/services/api"
import { HOST_CAPABILITIES, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  addGlobalUserMemoryNote, deleteGlobalUserMemoryNote, organizeGlobalUserMemory, organizeProjectMemory,
} from "../src/services/project-memory"

test("serverSettledRequest removes only the wall-clock timeout and preserves caller cancellation", () => {
  const controller = new AbortController()
  const request = serverSettledRequest({
    method: "DELETE",
    headers: { "x-test": "server-settled" },
    signal: controller.signal,
  })

  expect(request.timeoutMilliseconds).toBeNull()
  expect(request.signal).toBe(controller.signal)
  expect(request.method).toBe("DELETE")
  expect(request.headers).toEqual({ "x-test": "server-settled" })
})

test("preference edits and explicit organization wait for the server's organizer receipt in their own scope", async () => {
  const authority = captureApiAuthority()
  const directory = "D:/concert hall"
  const requests: TransportRequest[] = []
  const note = { id: "note_1", content: "Show whole packs" }
  const document = { revision: 44, status: "idle", notes: [] }
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      requests.push(request)
      const body = request.method === "DELETE" ? { deleted: true, document }
        : request.path.endsWith("/notes") ? { note, document: { ...document, notes: [note] } }
        : { document }
      return { status: 200, ok: true, headers: {}, body: body as T }
    },
    openStream() { throw new Error("Expected a memory request") },
    async native() { throw new Error("Expected a memory request") },
  })
  try {
    const added = await addGlobalUserMemoryNote(note.content, { authority })
    expect(added.document.notes).toEqual([note])
    expect(await deleteGlobalUserMemoryNote(added.note.id, { authority })).toEqual({ deleted: true, document })
    expect(await organizeGlobalUserMemory({ authority })).toEqual({ document })
    expect(await organizeProjectMemory({ authority, directory })).toEqual(document)
    expect(requests.map(({ method, path, query, timeoutMilliseconds }) => [
      method, path, query?.directory, timeoutMilliseconds,
    ])).toEqual([
      ["POST", "global/user-memory/notes", undefined, null],
      ["DELETE", "global/user-memory/notes/note_1", undefined, null],
      ["POST", "global/user-memory/organize", undefined, null],
      ["POST", "experimental/project-memory/organize", directory, null],
    ])
  } finally {
    __setHostTransportForTest(undefined)
  }
})
