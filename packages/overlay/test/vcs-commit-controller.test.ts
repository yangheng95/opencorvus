import { fixtureVcs } from "./fixtures/board"
import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority } from "../src/services/api-state"
import { createRoot } from "solid-js"
import { setAppStore } from "../src/store/app"
import { canSaveVcsStash, createVcsCommitController, executeVcsCommit } from "../src/services/vcs-commit-controller"
import { isValidGitBranchName } from "../src/utils/git"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import { HOST_CAPABILITIES, type StreamHandlers, type TransportRequest, type TransportResponse } from "../src/services/host-transport"
import { boardStore, setBoardStore } from "../src/store/board"

const commit = "0123456789abcdef"
const scope = (stageAll = false) => ({
  stageAll, directory: "D:/repo", authority: captureApiAuthority(),
  expectedBranch: "confirmed", selectionEpoch: boardStore.selectEpoch,
})

function transport(reply: (request: TransportRequest) => unknown) {
  const calls: TransportRequest[] = []
  __setHostTransportForTest({
    kind: "tauri", capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest): Promise<TransportResponse<T>> {
      calls.push(request)
      return { status: 200, ok: true, headers: {}, body: reply(request) as T }
    },
    openStream() { throw new Error("unexpected stream") },
    async native() { throw new Error("unexpected native") },
  })
  return calls
}

afterEach(() => {
  __setHostTransportForTest(undefined)
  setAppStore("connected", false)
  setBoardStore({ selectEpoch: 0, vcs: null, vcsDirectory: "", metadataAuthorityRevision: 0 })
})

for (const stageAll of [false, true]) {
  test(`commit sends explicit stageAll=${stageAll} and uses one authority`, async () => {
    const owner = scope(stageAll)
    const calls = transport(() => ({ commit, info: fixtureVcs({ branch: "confirmed" }) }))
    const result = await executeVcsCommit(owner, "  edited  ", stageAll, () => true)
    expect(result).toEqual({ kind: stageAll ? "pushed" : "committed", commit })
    expect(calls[0]).toMatchObject({ path: "vcs/commit", authority: owner.authority,
      body: { kind: "json", value: { message: "edited", expectedBranch: "confirmed", stageAll } } })
    if (stageAll) expect(calls.at(-1)).toMatchObject({ path: "vcs/push", authority: owner.authority,
      body: { kind: "json", value: { expectedBranch: "confirmed" } } })
  })
}

test("commit rejection during commit and push returns the commit failure", async () => {
  const error = new Error("index empty")
  transport(() => { throw error })
  expect(await executeVcsCommit(scope(), "draft", true, () => true)).toEqual({ kind: "commit_failed", error })
})

test("push rejection retains the accepted local commit", async () => {
  const error = new Error("remote refused")
  transport(request => {
    if (request.path === "vcs/push") throw error
    return { commit, info: {} }
  })
  expect(await executeVcsCommit(scope(), "draft", true, () => true)).toEqual({ kind: "push_failed", commit, error })
})

for (const change of ["connection", "selection"]) {
  test(`a retired ${change} after commit settles as local only`, async () => {
    const owner = scope()
    transport(() => ({ commit, info: {} }))
    let check = 0
    const result = await executeVcsCommit(owner, "draft", true, () => {
      if (++check === 2) {
        if (change === "connection") renewApiAuthority()
        else setBoardStore("selectEpoch", owner.selectionEpoch + 1)
      }
      return true
    })
    expect(result).toEqual({ kind: "committed", commit })
  })
}

test("confirmed branch and streamed draft survive an intervening edit and only the submitted revision settles", async () => {
  const streams: StreamHandlers[] = []
  const pending = Promise.withResolvers<TransportResponse>()
  const sent: TransportRequest[] = []
  __setHostTransportForTest({
    kind: "tauri", capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest) {
      sent.push(request)
      return await pending.promise as TransportResponse<T>
    },
    openStream(_, handlers) {
      streams.push(handlers)
      return { close() {} }
    },
    async native() { throw new Error("unexpected native") },
  })
  const owner = scope()
  setAppStore("connected", true)
  setBoardStore({
    vcsDirectory: owner.directory, metadataAuthorityRevision: owner.authority.revision,
    vcs: fixtureVcs({ branch: "one", dirty: true, staged: 1, initialized: true }), vcsLoading: false, vcsError: null,
  })
  const { git, dispose } = createRoot(dispose => ({
    git: createVcsCommitController({ directory: () => owner.directory, blocked: () => false }),
    dispose,
  }))
  try {
    git.show(true)
    streams[0]!.onEvent(JSON.stringify({ type: "delta", delta: "first" }))
    expect(git.draft()).toBe("first")
    git.edit("manual")
    streams[0]!.onEvent(JSON.stringify({ type: "done", message: "late" }))
    expect(git.message()).toBe("manual")
    setBoardStore("vcs", fixtureVcs({ branch: "two", staged: 0, dirty: true, initialized: true }))
    expect(git.confirmation()).toMatchObject({ expectedBranch: "one", stageAll: false })
    expect(git.branchChanged()).toBe(true)
    expect(git.scopeChanged()).toBe(true)
    git.confirm()
    git.generate()
    streams[1]!.onEvent(JSON.stringify({ type: "done", message: "accepted subject" }))
    const submitting = git.run("commit")
    git.edit("newer draft")
    pending.resolve({ status: 200, ok: true, headers: {}, body: { commit, info: fixtureVcs({ branch: "two" }) } })
    await submitting
    expect(sent[0]?.body).toEqual({ kind: "json", value: {
      message: "accepted subject", stageAll: true, expectedBranch: "two",
    } })
    expect(git.message()).toBe("newer draft")
    expect(git.result()).toEqual({ kind: "committed", commit })
  } finally {
    dispose()
  }
})

test("empty form refreshes commit scope after a completed staged commit while preserving scope lock for active drafts", async () => {
  const sent: TransportRequest[] = []
  transport((request) => {
    sent.push(request)
    if (request.path === "vcs/commit") return { commit, info: fixtureVcs({ branch: "main", dirty: true, staged: 0, initialized: true }) }
    return fixtureVcs({ branch: "main", dirty: true, staged: 0, initialized: true })
  })
  const owner = scope(false)
  setAppStore("connected", true)
  setBoardStore({
    vcsDirectory: owner.directory,
    metadataAuthorityRevision: owner.authority.revision,
    vcs: fixtureVcs({ branch: "main", dirty: true, staged: 1, initialized: true }),
    vcsLoading: false,
    vcsError: null,
  })
  const { git, dispose } = createRoot((dispose) => ({
    git: createVcsCommitController({ directory: () => owner.directory, blocked: () => false }),
    dispose,
  }))
  try {
    git.show()
    expect(git.scope()).toBe("staged")
    expect(git.confirmation()?.stageAll).toBe(false)
    git.edit("first staged commit")
    await git.run("commit")
    expect(git.message()).toBe("")
    expect(git.result()).toEqual({ kind: "committed", commit })

    // Remaining unstaged edits shift scope from "staged" -> "all" while textarea is empty:
    // beginning a fresh draft binds cleanly to the new live scope so the user can commit immediately.
    setBoardStore("vcs", fixtureVcs({ branch: "main", dirty: true, staged: 0, initialized: true }))
    expect(git.scope()).toBe("all")
    git.edit("draft for all changes")
    expect(git.scopeChanged()).toBe(false)
    expect(git.confirmation()?.stageAll).toBe(true)
    expect(git.canCommit()).toBe(true)

    // Once a draft is non-empty, an external scope shift still locks commit until confirmed.
    setBoardStore("vcs", fixtureVcs({ branch: "main", dirty: true, staged: 1, initialized: true }))
    expect(git.scope()).toBe("staged")
    expect(git.scopeChanged()).toBe(true)
    expect(git.canCommit()).toBe(false)
    // Continuing to edit an existing draft must NOT bypass the scope lock.
    git.edit("draft for all changes (edited)")
    expect(git.scopeChanged()).toBe(true)
    expect(git.canCommit()).toBe(false)
  } finally {
    dispose()
  }
})

test("observedInfo preserves same-scope branch identity during transient vcsLoading while info gates commits", () => {
  const owner = scope(false)
  setAppStore("connected", true)
  setBoardStore({
    vcsDirectory: owner.directory,
    metadataAuthorityRevision: owner.authority.revision,
    vcs: fixtureVcs({ branch: "feat/r12", commit: "12345678", dirty: true, staged: 0, initialized: true }),
    vcsLoading: false,
    vcsError: null,
  })
  const { git, dispose } = createRoot((dispose) => ({
    git: createVcsCommitController({ directory: () => owner.directory, blocked: () => false }),
    dispose,
  }))
  try {
    expect(git.info()?.branch).toBe("feat/r12")
    expect(git.observedInfo()?.branch).toBe("feat/r12")

    // Transient same-scope metadata refresh keeps observedInfo alive for branch UI while withholding commit info.
    setBoardStore("vcsLoading", true)
    expect(git.info()).toBeNull()
    expect(git.observedInfo()?.branch).toBe("feat/r12")

    // Switching directory or recording a VCS error clears both views.
    setBoardStore("vcsDirectory", "D:/other-repo")
    expect(git.observedInfo()).toBeNull()
    setBoardStore({ vcsDirectory: owner.directory, vcsError: { cause: new Error("failed") } })
    expect(git.observedInfo()).toBeNull()
  } finally {
    dispose()
  }
})

test("canSaveVcsStash reflects tracked changes and includeUntracked mode", () => {
  expect(canSaveVcsStash(undefined, false)).toBe(false)
  expect(canSaveVcsStash([], false)).toBe(false)
  expect(canSaveVcsStash([], true)).toBe(false)
  expect(canSaveVcsStash([{ untracked: true }], false)).toBe(false)
  expect(canSaveVcsStash([{ untracked: true }], true)).toBe(true)
  expect(canSaveVcsStash([{ untracked: false }], false)).toBe(true)
  expect(canSaveVcsStash([{ untracked: true }, { untracked: false }], false)).toBe(true)
})

test("commit controller signals onActionStart and clearFeedback resets receipts while keeping draft text", async () => {
  let actionStarts = 0
  transport((request) => {
    if (request.path === "vcs/commit") return { commit, info: fixtureVcs({ branch: "main", dirty: true, staged: 0, initialized: true }) }
    return fixtureVcs({ branch: "main", dirty: true, staged: 0, initialized: true })
  })
  const owner = scope(false)
  setAppStore("connected", true)
  setBoardStore({
    vcsDirectory: owner.directory,
    metadataAuthorityRevision: owner.authority.revision,
    vcs: fixtureVcs({ branch: "main", dirty: true, staged: 1, initialized: true }),
    vcsLoading: false,
    vcsError: null,
  })
  const { git, dispose } = createRoot((dispose) => ({
    git: createVcsCommitController({
      directory: () => owner.directory,
      blocked: () => false,
      onActionStart: () => {
        actionStarts++
      },
    }),
    dispose,
  }))
  try {
    git.show()
    git.edit("staged commit")
    await git.run("commit")
    expect(actionStarts).toBe(1)
    expect(git.result()).toEqual({ kind: "committed", commit })

    git.edit("next draft")
    git.clearFeedback()
    expect(git.result()).toBeUndefined()
    expect(git.pushResult()).toBeUndefined()
    expect(git.message()).toBe("next draft")
  } finally {
    dispose()
  }
})

test("isValidGitBranchName accepts valid Git refs and rejects malformed names", () => {
  for (const valid of ["main", "feat/ui-polish", "fix-123", "release/v1.2.3", "  hotfix/a_b  "]) {
    expect(isValidGitBranchName(valid)).toBe(true)
  }
  for (const invalid of [
    "",
    "   ",
    "@",
    "-leading-dash",
    "/leading-slash",
    "trailing-slash/",
    "trailing-dot.",
    "double//slash",
    "range..dots",
    "ref@{0}",
    "has space",
    "bad~name",
    "bad^name",
    "bad:name",
    "bad?name",
    "bad*name",
    "bad[name",
    "bad\\name",
    ".hidden-segment",
    "dir/.hidden",
    "foo.lock",
    "dir/foo.lock/bar",
  ]) {
    expect(isValidGitBranchName(invalid)).toBe(false)
  }
})

test("pendingAction identifies the exact active Git operation and clears cleanly on completion or dispose", async () => {
  const pendingCommit = Promise.withResolvers<TransportResponse>()
  const pendingPush = Promise.withResolvers<TransportResponse>()
  __setHostTransportForTest({
    kind: "tauri",
    capabilities: HOST_CAPABILITIES.tauri,
    async request<T>(request: TransportRequest) {
      if (request.path === "vcs/commit") return await pendingCommit.promise as TransportResponse<T>
      if (request.path === "vcs/push") return await pendingPush.promise as TransportResponse<T>
      throw new Error(`unexpected path: ${request.path}`)
    },
    openStream() { throw new Error("unexpected stream") },
    async native() { throw new Error("unexpected native") },
  })
  const owner = scope(true)
  setAppStore("connected", true)
  setBoardStore({
    vcsDirectory: owner.directory,
    metadataAuthorityRevision: owner.authority.revision,
    vcs: fixtureVcs({ branch: "main", commit, dirty: true, staged: 0, hasRemote: true, initialized: true }),
    vcsLoading: false,
    vcsError: null,
  })
  const { git, dispose } = createRoot((dispose) => ({
    git: createVcsCommitController({ directory: () => owner.directory, blocked: () => false }),
    dispose,
  }))
  try {
    git.show()
    git.edit("track active action")
    expect(git.pendingAction()).toBeUndefined()
    expect(git.busy()).toBe(false)

    const committing = git.run("commit")
    expect(git.pendingAction()).toBe("commit")
    expect(git.busy()).toBe(true)
    expect(git.staticReady()).toBe(true)
    expect(git.staticCanCommit()).toBe(true)
    expect(git.ready()).toBe(false)
    expect(git.canCommit()).toBe(false)
    pendingCommit.resolve({ status: 200, ok: true, headers: {}, body: { commit, info: fixtureVcs({ branch: "main" }) } })
    await committing
    expect(git.pendingAction()).toBeUndefined()
    expect(git.busy()).toBe(false)
    expect(git.ready()).toBe(true)

    const pushing = git.run("push")
    expect(git.pendingAction()).toBe("push")
    expect(git.busy()).toBe(true)
    dispose()
    expect(git.pendingAction()).toBeUndefined()
    expect(git.busy()).toBe(false)
    pendingPush.resolve({ status: 200, ok: true, headers: {}, body: { ok: true } })
    await pushing
    expect(git.pushResult()).toBeUndefined()
  } finally {
    dispose()
  }
})
