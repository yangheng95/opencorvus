import { setLocale } from "../src/utils/i18n"
await setLocale("en-US")
import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { HOST_CAPABILITIES, type HostTransport, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { createWorktreeCleanupHistory, deleteProjectWorktree, deleteProjectWorktrees, loadProjectWorktrees } from "../src/services/worktree"

afterEach(() => __setHostTransportForTest(undefined))

function install(reply: (request: TransportRequest) => TransportResponse<unknown> | Promise<TransportResponse<unknown>>) {
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    kind: "browser",
    capabilities: HOST_CAPABILITIES.browser,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      requests.push(request)
      return await reply(request) as TransportResponse<T>
    },
    openStream() { throw new Error("This fixture only implements HTTP requests") },
    async native() { throw new Error("This fixture only implements HTTP requests") },
  } satisfies HostTransport)
  return requests
}

const target = (directory: string) => ({ directory, occurrenceID: "selected" })
const removed = { ok: true, status: "removed" } as const
const ok = (body: unknown): TransportResponse<unknown> => ({ status: 200, ok: true, headers: {}, body })

test("worktree list projects the canonical public rows from its exact captured project", async () => {
  const authority = captureApiAuthority()
  const rows = [{ name: "feature", ...target("/a/feature"), status: "managed" as const, removable: true }]
  const requests = install(() => ok(rows))
  expect(await loadProjectWorktrees("/a", authority)).toEqual(rows)
  expect(requests.map((request) => ({ path: request.path, directory: request.query?.directory }))).toEqual([
    { path: "project/current/worktrees", directory: "/a" },
  ])
})

test("same-authority bulk deletion keeps successful count and exact ordinary failure aggregation", async () => {
  const requests = install((request) => {
    const body = request.body?.kind === "json" ? request.body.value as { directory: string } : undefined
    return body?.directory === "/a/blocked"
      ? { status: 409, ok: false, headers: {}, body: { message: "owned worktree is busy" } }
      : ok(removed)
  })
  await expect(deleteProjectWorktrees("/a", ["/a/blocked", "/a/ready"].map(target))).rejects.toMatchObject({
    name: "ProjectWorktreeBulkDeleteError", deleted: 1,
    receipts: [{ ...target("/a/ready"), receipt: removed }],
    failures: [{ directory: "/a/blocked", error: "API 409 project/worktree/remove?directory=%2Fa: owned worktree is busy" }],
  })
  expect(requests.map((request) => request.body)).toEqual([
    { kind: "json", value: target("/a/blocked") },
    { kind: "json", value: target("/a/ready") },
  ])
})

test("bulk retirement preserves the accepted original delete receipt and stops with its typed transport outcome", async () => {
  const requests = install(() => {
    renewApiAuthority()
    return ok(removed)
  })
  await expect(deleteProjectWorktrees("/a", ["/a/first", "/a/second"].map(target))).rejects.toMatchObject({
    name: "ApiAuthorityChangedError",
    receipts: [{ ...target("/a/first"), receipt: removed }],
    outcome: { phase: "response", response: { status: 200, body: removed } },
  })
  expect(requests.map((request) => request.body)).toEqual([
    { kind: "json", value: target("/a/first") },
  ])
})

test("a retained logical authority gets the exact before-dispatch conflict after connection renewal", async () => {
  const authority = captureApiAuthority()
  renewApiAuthority()
  await expect(deleteProjectWorktrees("/a", ["/a/first"].map(target), authority)).rejects.toMatchObject({
    name: "ApiAuthorityChangedError", expectedRevision: authority.revision,
    outcome: { phase: "before_dispatch" },
  })
})

test("preserved worktrees carry the exact selection and cleanup operation in single and bulk receipts", async () => {
  const preserved = { ok: true as const, status: "removed_with_preservation" as const, preservations: [{
    operation: "release-project-sandbox", code: "SANDBOX_RELEASE_FAILED", scope: "worktree-cleanup" as const, message: "retained",
  }] }
  const row = target("/a/one")
  const other = target("/a/two")
  const requests = install(request => ok(request.body?.kind === "json" &&
    (request.body.value as typeof row).directory === row.directory ? preserved : removed))
  expect(await deleteProjectWorktree("/a", row)).toEqual(preserved)
  expect(await deleteProjectWorktrees("/a", [row, other])).toEqual([{ ...row, receipt: preserved }, { ...other, receipt: removed }])
  expect(requests[0]).toMatchObject({ path: "project/worktree/remove", method: "POST", body: { kind: "json", value: row } })
})

test("same-path replacement preserves the server's typed occurrence conflict", async () => {
  const body = { name: "WorktreeOccurrenceChangedError", data: { directory: "/a/one", message: "changed" } }
  install(() => ({ status: 409, ok: false, headers: {}, body }))
  await expect(deleteProjectWorktree("/a", target("/a/one"))).rejects.toMatchObject({ status: 409, body })
})

test("switching projections retires the old project's read and accepts the replacement list", async () => {
  const rows = [{ name: "feature", ...target("/b/feature"), status: "managed" as const, removable: true }]
  const request = new AbortController()
  const requests = install(() => ok(rows))
  const authority = captureApiAuthority()
  const original = loadProjectWorktrees("/a", authority, request.signal)
  request.abort()
  expect(requests[0].signal?.reason).toMatchObject({ name: "AbortError" })
  await original
  expect(await loadProjectWorktrees("/b", authority, new AbortController().signal)).toEqual(rows)
  expect(requests[1].query?.directory).toBe("/b")
})

test("single and bulk cleanup receipts follow their dispatch project across navigation", async () => {
  const history = createWorktreeCleanupHistory()
  const authority = captureApiAuthority()
  const retained = (message: string) => ({ ok: true, status: "removed_with_preservation", preservations: [{
    operation: "release-project-sandbox", code: "SANDBOX_RELEASE_FAILED", scope: "worktree-cleanup", message,
  }] })
  const bulk = install(() => ok(retained("B warning")))
  expect(await history.remove("/b", [target("/b/feature")], authority)).toBe(true)
  const response = Promise.withResolvers<TransportResponse<unknown>>()
  const request = target("/a/feature")
  const single = install(() => response.promise)
  let selected = "/a"
  const pending = history.remove(selected, request, authority)
  selected = "/b"
  response.resolve(ok(retained("A warning")))
  expect(await pending).toBe(true)
  expect(bulk[0]).toMatchObject({ query: { directory: selected }, body: { kind: "json", value: target("/b/feature") } })
  expect(single[0]).toMatchObject({ query: { directory: "/a" }, body: { kind: "json", value: request } })
  expect(history.warningFeedback(selected)).toBeDefined()
  expect(history.warningFeedback("/a")).toBeDefined()
})
