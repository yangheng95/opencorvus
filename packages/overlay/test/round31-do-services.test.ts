import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority } from "../src/services/api"
import { loadHistoricalFileSides, loadVcsDiffChangeGroups } from "../src/services/diff"
import type { TransportRequest } from "../src/services/host-transport"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { browserHost, fixtureRequest } from "./fixtures/host"

const directory = "D:/Git review"
const file = "example.txt"
const patch = "@@ -1 +1 @@\n-before\n+after\n"
const sides = { before: "before\n", after: "after\n" }

function recordDiffRequests() {
  const requests: TransportRequest[] = []
  __setHostTransportForTest(browserHost({
    request: fixtureRequest(request => {
      requests.push(request)
      return { status: 200, ok: true, headers: {}, body: [{ file, patch, additions: 1, deletions: 1 }] }
    }),
  }))
  return requests
}

afterEach(() => __setHostTransportForTest(undefined))

for (const mode of ["staged", "unstaged"] as const) {
  test(`${mode} change groups use a 30 second budget and decode the review patch`, async () => {
    const requests = recordDiffRequests()
    const authority = captureApiAuthority()
    const { signal } = new AbortController()
    const groups = await loadVcsDiffChangeGroups({ directory, mode, authority, signal })

    expect(requests).toMatchObject([{ method: "GET", path: "vcs/diff", query: { directory, mode }, timeoutMilliseconds: 30_000 }])
    expect(requests[0].authority).toBe(authority)
    expect(requests[0].signal).toBe(signal)
    expect(groups).toMatchObject([{ gitScope: mode, changes: [{ file, gitPatch: patch, ...sides }] }])
  })

  test(`${mode} historical sides keep the full context and transport default`, async () => {
    const requests = recordDiffRequests()
    expect(await loadHistoricalFileSides({ directory, mode, file })).toEqual(sides)
    expect(requests).toMatchObject([{
      path: "vcs/diff", query: { directory, mode, context: "100000000" }, timeoutMilliseconds: undefined,
    }])
  })
}

for (const mode of ["git", "branch"] as const) {
  test(`${mode} change groups keep the transport default`, async () => {
    const requests = recordDiffRequests()
    const groups = await loadVcsDiffChangeGroups({ directory, mode })
    expect(requests).toMatchObject([{ path: "vcs/diff", query: { directory, mode }, timeoutMilliseconds: undefined }])
    expect(groups).toMatchObject([{ changes: [{ file, vcsDiffMode: mode, ...sides }] }])
  })
}
