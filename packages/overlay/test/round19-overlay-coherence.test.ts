import { afterEach, expect, test } from "bun:test"
import {
  ApiAuthorityChangedError, ApiError, apiUrl, captureApiAuthority, configure, fetchResourceAsObjectUrl,
  getServerUrl, peekResourceBlob, peekResourceObjectUrl, renewApiAuthority,
} from "../src/services/api"
import { requestTarget } from "../src/services/api-state"
import { browserExtensionDownloadUrl } from "../src/services/browser-extension"
import { downloadZipArchive } from "../src/services/project-archive"
import {
  EMPTY_ARTIFACT_SPACE_FACETS, getArtifactSpaceEntry, matchesArtifactSpaceRemoval,
  readArtifactSpaceWindow, type ArtifactSpaceItem,
} from "../src/services/artifact-space"
import { openMcpAppHostEventStream, retireMcpAppEventStreams } from "../src/services/interactive-artifact"
import { decodeVcsReviewConflictError } from "../src/services/meta"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { StreamHandlers, TransportResponse } from "../src/services/host-transport"
import { countReviewedItems, markAllReviewItemsViewed, reviewItemFingerprint } from "../src/utils/review-viewed"
import { browserHost, fixtureRequest } from "./fixtures/host"

const originalServer = getServerUrl()
afterEach(() => {
  retireMcpAppEventStreams()
  __setHostTransportForTest(undefined)
  configure({ serverUrl: originalServer, directory: "" })
})

const binary = (text: string, status = 200) => ({
  ok: status === 200, status, headers: {}, body: new TextEncoder().encode(text),
})

for (const late of [
  binary("retired bytes"),
  binary(JSON.stringify({ name: "AttachmentImageRenditionError" }), 500),
]) {
  test(`cancelled binary response ${late.status} leaves the accepted retry readable by path and object URL`, async () => {
    const path = `/attachment/project-a/late-${late.status}.png`
    const started = Promise.withResolvers<void>()
    const stale = Promise.withResolvers<TransportResponse>()
    let requests = 0
    __setHostTransportForTest(browserHost({
      request: fixtureRequest(() => {
        if (++requests === 1) {
          started.resolve()
          return stale.promise
        }
        return binary("accepted bytes")
      }),
    }))
    const reader = new AbortController()
    const pending = fetchResourceAsObjectUrl(path, { signal: reader.signal })
    await started.promise
    reader.abort(new DOMException("reader closed", "AbortError"))
    await expect(pending).rejects.toMatchObject({ name: "AbortError", message: "reader closed" })
    const accepted = await fetchResourceAsObjectUrl(path)
    stale.resolve(late)
    await Bun.sleep(0)
    expect(peekResourceObjectUrl(path)).toBe(accepted)
    expect(await peekResourceBlob(accepted)?.text()).toBe("accepted bytes")
    expect(await (await fetch(accepted)).text()).toBe("accepted bytes")
    expect(await fetchResourceAsObjectUrl(path, { reuseRenditionError: true })).toBe(accepted)
    expect(requests).toBe(2)
  })
}

test("a prefixed server resolves the browser extension route once and applies project policy by method", () => {
  configure({ serverUrl: "https://example.invalid/api", directory: "D:/selected" })
  const path = browserExtensionDownloadUrl()
  expect(path).toBe("/global/browser-extension/download")
  expect(apiUrl(path)).toBe("https://example.invalid/api/global/browser-extension/download")
  const pin = "work-ledger/project/project-a/pin?origin=ledger"
  expect(requestTarget(pin, "PATCH")).toEqual({ pathOnly: "work-ledger/project/project-a/pin", query: { origin: "ledger" } })
  expect(apiUrl(pin, undefined, "PATCH")).toBe("https://example.invalid/api/work-ledger/project/project-a/pin?origin=ledger")
  expect(apiUrl(pin)).toBe("https://example.invalid/api/work-ledger/project/project-a/pin?origin=ledger&directory=D%3A%2Fselected")
  expect(requestTarget("work-ledger/item/task/task-a/pin", "PATCH").query).toEqual({ directory: "D:/selected" })
})

test("archive requests retain the connection captured by their caller", async () => {
  const authority = captureApiAuthority()
  const path = browserExtensionDownloadUrl(authority)
  renewApiAuthority()
  await expect(downloadZipArchive({ path, authority })).rejects.toBeInstanceOf(ApiAuthorityChangedError)
})

const selected: ArtifactSpaceItem = {
  id: "entry/a", projectID: "project-a", directory: "D:/a", projectName: "Alpha", ownerKind: "chat",
  ownerID: "session-a", ownerTitle: "Owner", sessionID: "session-a", taskID: null, messageID: "message-a",
  sourceKind: "interactive", category: "document", rendererOrMime: "markdown@1", title: "Selected",
  subtitle: null, byteSize: null, coverUrl: null, sourceDownload: null, pinned: false, pinnedAt: null,
  archived: null, isForkCopy: false, timeCreated: 1, timeUpdated: 2,
  locator: { kind: "interactive", sessionID: "session-a", messageID: "message-a", artifactID: "artifact-a", renderer: "markdown@1" },
}

test("removal selects only the named entry, artifact, owner or explicitly deleted project", () => {
  const hints = [
    { projectID: "project-a" },
    { entryID: "entry/a", directory: "d:\\a" },
    { artifactID: "artifact-a", sessionID: "session-b" },
    { artifactID: "artifact-a", sessionID: "session-a" },
    { sessionID: "session-a" },
    { sessionID: "session-a", projectID: "project-b" },
    { sourceType: "project.deleted", projectID: "project-a" },
  ]
  expect(hints.filter(hint => matchesArtifactSpaceRemoval(selected, hint))).toEqual([hints[1], hints[3], hints[4], hints[6]])
  expect(matchesArtifactSpaceRemoval({ ...selected, taskID: "task-a" }, { taskID: "task-a" })).toBe(true)
})

test("the exact reader resolves an entry displaced beyond a refreshed cursor and reports confirmed removal", async () => {
  const requests: string[] = []
  const first = { ...selected, id: "newer" }
  const page = { items: [first], nextCursor: { id: first.id, pinned: false, time: 2 }, facets: EMPTY_ARTIFACT_SPACE_FACETS }
  __setHostTransportForTest(browserHost({
    request: fixtureRequest(({ path }) => {
      requests.push(path)
      if (path === "space/artifacts") return { status: 200, ok: true, headers: {}, body: page }
      if (path === "space/artifacts/entry%2Fa" || path === "space/artifacts/mismatch")
        return { status: 200, ok: true, headers: {}, body: selected }
      return { status: 404, ok: false, headers: {}, body: { name: "NotFoundError" } }
    }),
  }))
  const options = { authority: captureApiAuthority(), signal: new AbortController().signal }
  expect(await readArtifactSpaceWindow({ directory: "D:/a" }, 1, options)).toEqual(page)
  expect(await getArtifactSpaceEntry(selected.id, options)).toEqual(selected)
  await expect(getArtifactSpaceEntry("mismatch", options)).rejects.toThrow("Artifact Space detail identity mismatch")
  await expect(getArtifactSpaceEntry("removed", options)).rejects.toMatchObject({ status: 404, body: { name: "NotFoundError" } })
  expect(requests).toEqual(["space/artifacts", "space/artifacts/entry%2Fa", "space/artifacts/mismatch", "space/artifacts/removed"])
})

test("equal-sized edits and replacement file versions earn independent review marks", () => {
  const change = { status: "modified", additions: 1, deletions: 1, before: "old", after: "one" } as const
  const version = { revision: "r1", entryIdentity: "file-a" }
  const fingerprints = [
    reviewItemFingerprint(change, version),
    reviewItemFingerprint({ ...change, after: "two" }, version),
    reviewItemFingerprint({ ...change, before: "new" }, version),
    reviewItemFingerprint({ ...change, gitPatch: "@@ -1 +1 @@\n-old\n+one" }, version),
    reviewItemFingerprint({ ...change, gitPatch: "@@ -2 +2 @@\n-old\n+one" }, version),
    reviewItemFingerprint(change, { ...version, revision: "r2" }),
    reviewItemFingerprint(change, { ...version, entryIdentity: "file-b" }),
  ]
  const key = "review.ts"
  const viewed = markAllReviewItemsViewed({}, [{ key, fingerprint: reviewItemFingerprint({ ...change }, version) }])
  expect(new Set(fingerprints).size).toBe(7)
  expect(countReviewedItems(fingerprints.map(fingerprint => ({ key, fingerprint })), viewed)).toBe(1)
})

test("review conflict decoding preserves the named error, reviewed revisions and all partial discard recovery paths", () => {
  const recovery = {
    completed: ["a", "b"], restored: ["a"], conflicted: ["c"], uncertain: ["b"], pending: ["d", "e"],
  }
  for (const reason of ["file_changed", "stash_changed", "discard_partial"] as const) {
    const body = {
      name: "VcsReviewConflictError" as const,
      data: { reason, message: "refresh review", target: "c", expected: "old", current: reason === "file_changed" ? "new" : null,
        ...(reason === "discard_partial" ? { recovery } : {}) },
    }
    const error = new ApiError(409, "vcs/discard", body, {}, "POST")
    expect(decodeVcsReviewConflictError(error)).toEqual(body)
  }
})

test("each subscriber receives connection replay, live events, decode errors, transport errors and closure independently", async () => {
  let stream!: StreamHandlers
  __setHostTransportForTest(browserHost({
    openStream(_request, handlers) {
      stream = handlers
      return { close() {} }
    },
  }))
  const owner = { directory: "D:/a", sessionID: "session-a" }
  const fail = () => { throw new Error("subscriber failed") }
  openMcpAppHostEventStream({ ...owner, artifactID: "first", onEvent: fail, onError: fail })
  stream.onEvent(JSON.stringify({ type: "mcp-app.connected" }))
  openMcpAppHostEventStream({ ...owner, artifactID: "late", onEvent: fail, onError: fail })
  const received: string[] = []
  openMcpAppHostEventStream({
    ...owner, artifactID: "second",
    onEvent: event => received.push(event.type),
    onError: error => received.push(error instanceof SyntaxError ? error.name : error instanceof Error ? error.message : String(error)),
  })
  await Promise.resolve()
  stream.onEvent(JSON.stringify({ type: "mcp-app.lifecycle_changed", artifactID: "second" }))
  stream.onEvent("{")
  stream.onError?.(new Error("disconnected"))
  stream.onClose?.("server-close")
  expect(received).toEqual(["mcp-app.connected", "mcp-app.lifecycle_changed", "SyntaxError", "disconnected",
    "MCP App Host event stream closed: server-close"])
})
