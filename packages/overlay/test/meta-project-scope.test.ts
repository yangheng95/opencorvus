import { fixtureVcs } from "./fixtures/board"
import { afterEach, expect, test } from "bun:test"
import { createComputed, createRoot } from "solid-js"
import { loadMeta, refreshActiveProjectMetadata, retireMetaProjection } from "../src/services/meta"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest } from "../src/services/host-transport"
import { boardStore, setBoardStore } from "../src/store/board"
import { applySettings, DEFAULT_SETTINGS, setSettingsStore } from "../src/store/settings"

afterEach(() => {
  retireMetaProjection()
  __setHostTransportForTest(undefined)
  applySettings({ ...DEFAULT_SETTINGS })
  setBoardStore({ selectedSource: null, selectEpoch: 0, board: null })
})

function transport(read: (request: TransportRequest) => unknown | Promise<unknown>) {
  __setHostTransportForTest({
    kind: "tauri",
    async request(request) {
      return { ok: true, status: 200, headers: {}, body: await read(request) }
    },
  } as HostTransport)
}

test("metadata follows the selected session directory and exposes its non-Git facts", async () => {
  setSettingsStore("directory", "D:/old-repository")
  setBoardStore({
    selectedSource: { kind: "session", id: "session-current", directory: "D:/documents" },
    vcs: fixtureVcs({ initialized: true, branch: "old" }),
    vcsDirectory: "D:/old-repository",
  })
  const requests: TransportRequest[] = []
  transport((request) => {
    requests.push(request)
    return request.path === "path" ? { directory: "D:/documents" } : fixtureVcs({ initialized: false, hasRemote: false })
  })
  await loadMeta()
  expect(requests.map((request) => [request.path, request.query])).toEqual([
    ["path", { directory: "D:/documents" }],
    ["vcs", { directory: "D:/documents" }],
  ])
  expect({
    directory: boardStore.vcsDirectory,
    info: boardStore.vcs,
    loading: boardStore.vcsLoading,
    error: boardStore.vcsError,
  }).toEqual({ directory: "D:/documents", info: fixtureVcs({ initialized: false, hasRemote: false }), loading: false, error: null })
})

test("checkout notifications refresh the selected session's exact directory and Git facts", async () => {
  const directory = "D:/projects/Current"
  const path = { directory }
  const vcs = fixtureVcs({ initialized: true, branch: "review", dirty: true })
  setSettingsStore("directory", "D:/projects/previous")
  setBoardStore({ selectedSource: { kind: "session", id: "session-current", directory } })
  const requests: TransportRequest[] = []
  transport((request) => {
    requests.push(request)
    return request.path === "path" ? path : vcs
  })

  await refreshActiveProjectMetadata("d:\\PROJECTS\\CURRENT")

  expect(requests.map((request) => [request.path, request.query])).toEqual([
    ["path", { directory }],
    ["vcs", { directory }],
  ])
  expect({ path: boardStore.path, vcs: boardStore.vcs, directory: boardStore.vcsDirectory }).toEqual({ path, vcs, directory })
})

test("connection hydration confirms the active project's Git metadata again", async () => {
  const directory = "D:/projects/current"
  const path = { directory }
  const original = fixtureVcs({ initialized: true, branch: "main" })
  const checkout = fixtureVcs({ initialized: true, branch: "release", dirty: false })
  setSettingsStore("directory", directory)
  transport((request) => request.path === "path" ? path : original)
  await loadMeta()
  transport((request) => request.path === "path" ? path : checkout)

  await refreshActiveProjectMetadata()

  expect({ path: boardStore.path, vcs: boardStore.vcs, loading: boardStore.vcsLoading, failure: boardStore.vcsError })
    .toEqual({ path, vcs: checkout, loading: false, failure: null })
})

test("opening the environment shares the current project's pending path and Git reads", async () => {
  const directory = "D:/project"
  const path = { directory }
  const checkout = fixtureVcs({ initialized: true, branch: "review" })
  const gitRead = Promise.withResolvers<unknown>()
  const requested: string[] = []
  setSettingsStore("directory", directory)
  transport((request) => {
    requested.push(request.path)
    return request.path === "path" ? path : gitRead.promise
  })

  const refresh = loadMeta()
  const opening = loadMeta(directory, undefined, { joinPending: true })
  gitRead.resolve(checkout)
  await Promise.all([refresh, opening])

  expect(requested).toEqual(["path", "vcs"])
  expect({ path: boardStore.path, vcs: boardStore.vcs, busy: boardStore.vcsLoading })
    .toEqual({ path, vcs: checkout, busy: false })
})

test("latest metadata request owns the result when an earlier request finishes later", async () => {
  setSettingsStore("directory", "D:/project")
  let finishFirst!: (value: unknown) => void
  let vcsReads = 0
  transport((request) =>
    request.path === "path"
      ? { directory: "D:/project" }
      : ++vcsReads === 1
        ? new Promise((resolve) => {
            finishFirst = resolve
          })
        : fixtureVcs({ initialized: true, branch: "current" }),
  )
  const first = loadMeta()
  await loadMeta()
  finishFirst(fixtureVcs({ initialized: true, branch: "previous" }))
  await first
  expect(boardStore.vcs).toEqual(fixtureVcs({ initialized: true, branch: "current" }))
  expect(boardStore.vcsDirectory).toBe("D:/project")
  expect(boardStore.vcsLoading).toBe(false)
})

test.each(["path", "vcs"] as const)("the other metadata read settles while %s is pending and keeps its result when it fails", async (failing) => {
  const directory = "D:/project"
  const initialPath = { directory }
  const initialVcs = fixtureVcs({ initialized: true, branch: "main" })
  const nextPath = { directory: "D:/project/physical" }
  const nextVcs = fixtureVcs({ initialized: true, branch: "next" })
  const pathFails = failing === "path"
  const pending = Promise.withResolvers<unknown>()
  const cause = new Error(`${failing} permission denied`)
  setSettingsStore("directory", directory)
  transport((request) => request.path === "path" ? initialPath : initialVcs)
  await loadMeta()
  transport((request) => {
    if (request.path === failing) return pending.promise
    return request.path === "path" ? nextPath : nextVcs
  })
  const firstSettlement = Promise.withResolvers<void>()
  const dispose = createRoot((dispose) => {
    createComputed(() => {
      if (pathFails ? boardStore.vcs?.branch === "next" : boardStore.path?.directory === nextPath.directory) {
        firstSettlement.resolve()
      }
    })
    return dispose
  })
  try {
    const refresh = loadMeta().catch((error: unknown) => error)
    await firstSettlement.promise
    const published = { path: pathFails ? initialPath : nextPath, vcs: pathFails ? nextVcs : initialVcs }
    expect({ path: boardStore.path, vcs: boardStore.vcs, pathLoading: boardStore.pathLoading, vcsLoading: boardStore.vcsLoading })
      .toEqual({ ...published, pathLoading: pathFails, vcsLoading: !pathFails })
    pending.reject(cause)
    expect(await refresh).toBe(cause)
    expect({ path: boardStore.path, vcs: boardStore.vcs, pathLoading: boardStore.pathLoading, vcsLoading: boardStore.vcsLoading })
      .toEqual({ ...published, pathLoading: false, vcsLoading: false })
    expect((pathFails ? boardStore.pathError : boardStore.vcsError)?.cause).toBe(cause)
    transport((request) => request.path === "path" ? nextPath : nextVcs)
    await loadMeta()
    expect({ path: boardStore.path, vcs: boardStore.vcs, pathError: boardStore.pathError, vcsError: boardStore.vcsError })
      .toEqual({ path: nextPath, vcs: nextVcs, pathError: null, vcsError: null })
  } finally {
    dispose()
  }
})

test("two failed metadata reads return both original diagnostics in path and Git order", async () => {
  const path = new Error("path unavailable")
  const vcs = new Error("Git unavailable")
  setSettingsStore("directory", "D:/project")
  transport((request) => { throw request.path === "path" ? path : vcs })
  const error = await loadMeta().catch((cause: unknown) => cause)
  expect(error).toBeInstanceOf(AggregateError)
  expect((error as AggregateError).errors).toEqual([path, vcs])
  expect([boardStore.pathError?.cause, boardStore.vcsError?.cause]).toEqual([path, vcs])
})

test.each(["response", "error"] as const)("selection ABA settles the original metadata %s owner", async (outcome) => {
  const pending = Promise.withResolvers<unknown>()
  const started = Promise.withResolvers<void>()
  const directory = "D:/owned/meta-a"
  setSettingsStore("directory", directory)
  setBoardStore({ selectedSource: null, selectEpoch: 10, vcsDirectory: directory })
  transport((request) => {
    if (request.path === "path") return { directory: "D:/obsolete-meta-result" }
    started.resolve()
    return pending.promise
  })
  const loading = loadMeta()
  await started.promise
  setBoardStore({ selectEpoch: 11, selectedSource: { kind: "session", id: "ses_other", directory: "D:/owned/meta-b" } })
  setBoardStore({ selectEpoch: 12, selectedSource: { kind: "session", id: "ses_current", directory } })
  transport((request) => request.path === "path" ? { directory } : fixtureVcs({ branch: "current-view" }))
  await loadMeta()
  if (outcome === "response") pending.resolve(fixtureVcs({ branch: "old-read" }))
  else pending.reject(new Error("retired read error"))
  await loading
  expect({ path: boardStore.path, vcs: boardStore.vcs, loading: boardStore.vcsLoading, error: boardStore.vcsError }).toEqual({
    path: { directory }, vcs: fixtureVcs({ branch: "current-view" }), loading: false, error: null,
  })
})

test.each(["response", "error"] as const)("successor metadata retains busy ownership after old %s settlement", async (outcome) => {
  const first = Promise.withResolvers<unknown>()
  const second = Promise.withResolvers<unknown>()
  const started = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  let index = 0
  setSettingsStore("directory", "D:/owned/meta-a")
  setBoardStore({ selectedSource: null, selectEpoch: 20 })
  transport((request) => {
    if (request.path === "path") return { directory: request.query?.directory }
    const current = index++
    started[current].resolve()
    return current === 0 ? first.promise : second.promise
  })
  const previous = loadMeta()
  await started[0].promise
  setBoardStore({ selectEpoch: 21, selectedSource: { kind: "session", id: "ses_b", directory: "D:/owned/meta-b" } })
  const current = loadMeta(undefined, undefined, { joinPending: true })
  await started[1].promise
  // A stale explicit refresh must leave the actual B request and its visible state intact.
  await loadMeta("D:/owned/meta-a")
  if (outcome === "response") first.resolve(fixtureVcs({ branch: "old" }))
  else first.reject(new Error("old failure"))
  await previous
  expect({ directory: boardStore.vcsDirectory, loading: boardStore.vcsLoading, error: boardStore.vcsError }).toEqual({ directory: "D:/owned/meta-b", loading: true, error: null })
  second.resolve(fixtureVcs({ branch: "b-current" }))
  await current
  expect({ path: boardStore.path, vcs: boardStore.vcs, loading: boardStore.vcsLoading }).toEqual({ path: { directory: "D:/owned/meta-b" }, vcs: fixtureVcs({ branch: "b-current" }), loading: false })
})

test("an empty current scope settles the canonical metadata projection", async () => {
  setSettingsStore("directory", "")
  setBoardStore({ selectedSource: null, board: null, path: { directory: "D:/old" }, vcs: fixtureVcs({ branch: "old" }), vcsDirectory: "D:/old", vcsLoading: true, vcsError: { cause: new Error("old failure") } })
  await loadMeta()
  expect({ path: boardStore.path, vcs: boardStore.vcs, directory: boardStore.vcsDirectory, loading: boardStore.vcsLoading, error: boardStore.vcsError }).toEqual({ path: null, vcs: null, directory: "", loading: false, error: null })
})

test("superseded awaitVcs:false metadata read resolves cleanly without leaking AbortError while current failures still reject", async () => {
  const directory = "D:/projects/alpha"
  setSettingsStore("directory", directory)
  const firstPathStarted = Promise.withResolvers<void>()
  let pathCalls = 0
  transport((request) => {
    if (request.path === "path") {
      pathCalls += 1
      if (pathCalls === 1) {
        firstPathStarted.resolve()
        return new Promise((_resolve, reject) => {
          request.signal?.addEventListener("abort", () => {
            reject(new DOMException("The operation was aborted.", "AbortError"))
          })
        })
      }
      return { directory }
    }
    return fixtureVcs({ initialized: true, branch: "main" })
  })

  const superseded = loadMeta(directory, undefined, { awaitVcs: false })
  await firstPathStarted.promise
  const latest = loadMeta(directory)

  const [supersededResult, latestResult] = await Promise.allSettled([superseded, latest])
  expect(supersededResult.status).toBe("fulfilled")
  expect(latestResult.status).toBe("fulfilled")
  expect({
    path: boardStore.path,
    vcs: boardStore.vcs,
    pathError: boardStore.pathError,
    vcsError: boardStore.vcsError,
  }).toEqual({
    path: { directory },
    vcs: fixtureVcs({ initialized: true, branch: "main" }),
    pathError: null,
    vcsError: null,
  })

  // A real failure on the active awaitVcs:false path read still surfaces the original error.
  const currentFailure = new Error("directory inaccessible")
  transport((request) => {
    if (request.path === "path") throw currentFailure
    return fixtureVcs({ initialized: false, hasRemote: false })
  })
  const error = await loadMeta(directory, undefined, { awaitVcs: false }).catch((cause: unknown) => cause)
  expect(error).toBe(currentFailure)
  expect(boardStore.pathError?.cause).toBe(currentFailure)
})
