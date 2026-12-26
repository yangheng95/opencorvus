import { afterEach, describe, expect, test } from "bun:test"
import { browserHost, fixtureRequest } from "./fixtures/host"
import { useDraftRecord } from "./fixtures/draft-record"
import { taskBoard } from "./fixtures/board"
import { captureApiAuthority } from "../src/services/api"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import {
  captureComposerDraftRevision, composerDraftStore, prepareComposerDraftDeparture,
  retryDraftPersistence, workspaceComposerDraftKey, type ComposerDraftEntry,
} from "../src/services/composer-draft"
import { composerMentionDirectiveRanges } from "../src/services/composer-mention"
import { browserComputerDraftPatch, currentProjectConfigRequestOptions, saveBrowserMode } from "../src/services/config"
import { parseBrowserComputerDraft } from "../src/components/settings/browser-computer-draft"
import {
  currentPermissionMode, permissionModeIssue, permissionOwnerDirectory, refreshPermissionMode,
} from "../src/services/permission-mode"
import { taskOwningDirectory } from "../src/services/task-directory"
import { agreedTaskDirectory, reviewBadgeCount } from "../src/store/board.selection"
import { boardStore, loadBoard, setBoardStore } from "../src/store/board"
import { appStore, setAppStore } from "../src/store/app"
import { currentDailyUsageReading, loadUsageStatistics, refreshSharedDailyUsage, userTimeZone } from "../src/services/usage"

const ok = (body: unknown) => ({ status: 200, ok: true, headers: {}, body })

describe("endpoint departure", () => {
  const seed = useDraftRecord()
  const owned = workspaceComposerDraftKey("", "ses_bz", "")
  const launcher = workspaceComposerDraftKey("", "", "")
  const file: ComposerDraftEntry = {
    text: "", updated: 1,
    attachments: [{ url: "file:///source", filename: "source", mime: "text/plain", kind: "file" }],
  }
  const reply = {
    text: '@squad("squad") original', updated: 2,
    quotation: { text: "quoted", sessionID: "ses_other", messageID: "msg_1" },
    submission: { messageID: "msg_retry", text: "original" },
  }
  test("only the captured launcher detaches valid references and retains incomplete syntax", async () => {
    const unfinished = '@skill("") @mission("   ")'
    const text = unfinished + ' @skill(" review ")'
    expect(composerMentionDirectiveRanges(text).map(range => range.value)).toEqual(["review"])
    const others = { [owned]: reply, "session:attachments": file, "session:empty": { text: unfinished, updated: 3 } }
    seed({ ...others, [launcher]: { text, updated: 4 } })
    const departure = prepareComposerDraftDeparture(launcher)
    expect(departure.commit()).toBe(true)
    await retryDraftPersistence()
    expect(composerDraftStore.drafts).toMatchObject({ ...others, [launcher]: { text: unfinished } })
  })

  test("connection-bound drafts keep their author and newer revisions keep their receipt", async () => {
    seed({ [owned]: file })
    expect(prepareComposerDraftDeparture(owned).commit()).toBe(true)
    expect(captureComposerDraftRevision(owned)?.entry).toEqual(file)
    seed({ [owned]: reply })
    prepareComposerDraftDeparture(owned).commit()
    await retryDraftPersistence()
    expect(captureComposerDraftRevision(owned)?.entry).toEqual(reply)
    expect(captureComposerDraftRevision(launcher)?.entry.text).toBe("original")
    seed({ [owned]: { text: "first", updated: 3 } })
    const departure = prepareComposerDraftDeparture(owned)
    seed({ [owned]: reply })
    departure.commit()
    await retryDraftPersistence()
    expect(captureComposerDraftRevision(owned)?.entry).toEqual(reply)
  })
})

describe("project ownership", () => {
  afterEach(() => {
    __setHostTransportForTest(undefined)
    setBoardStore({ board: null, selectedSource: null, boardEtag: "", snapshotVersion: "" })
    setAppStore({ connected: false, config: null })
  })

  test("desktop edits commit just the authored delta across a concurrent browser update", async () => {
    setBoardStore("selectedSource", { kind: "session", id: "ses_bz", directory: "/repo" })
    setAppStore({ connected: true, config: { browser: { mode: "extension", headless: true } } })
    const baseline = parseBrowserComputerDraft({ browser: { mode: "isolated" } })
    const patch = browserComputerDraftPatch(baseline, { ...baseline, agentCursor: false })!
    const writes: unknown[] = []
    __setHostTransportForTest(browserHost({ request: fixtureRequest(request => {
      writes.push(request.body)
      return ok({ browser: { mode: "extension", headless: true }, computer: { agent_cursor: false } })
    }) }))
    await saveBrowserMode(patch.browser?.mode, { scope: "project", owner: currentProjectConfigRequestOptions(), patch })
    expect(writes).toEqual([{ kind: "json", value: { computer: { agent_cursor: false } } }])
    expect(appStore.config?.browser).toMatchObject({ mode: "extension", headless: true })
    expect(browserComputerDraftPatch(baseline, { ...baseline, browserMode: "extension" }))
      .toEqual({ browser: { mode: "extension" } })
  })

  test("Reload retries the primary owner without replacing linked worktree configuration", async () => {
    const directory = "/repo/.opencorvus/worktrees/fork"
    setBoardStore("selectedSource", { kind: "session", id: "ses_linked", directory })
    setAppStore({ connected: true, config: { permission_mode: "ask" } })
    const reads: unknown[] = []
    __setHostTransportForTest(browserHost({ request: fixtureRequest(request => {
      if (request.path === "project/current") return ok({ worktree: "/repo" })
      reads.push(request.query?.directory)
      if (reads.length === 1) throw new Error("unavailable")
      return ok({ permission_mode: "workspace_auto" })
    }) }))
    await refreshPermissionMode()
    expect(permissionModeIssue()).toMatchObject({ resource: "config" })
    expect(permissionOwnerDirectory()).toBe("/repo")
    await refreshPermissionMode({ reload: true })
    expect(reads).toEqual(["/repo", "/repo"])
    expect(currentPermissionMode()).toBe("workspace_auto")
    expect(appStore.config?.permission_mode).toBe("ask")
  })

  test("task selection and refresh agree on Windows identity and retain request spelling", async () => {
    const directory = "C:\\Project\\Src"
    const alias = "c:/project/src"
    const id = "tsk_bz"
    const board = taskBoard(id, { directory })
    setBoardStore({ selectedSource: { kind: "task", id, directory: alias }, board })
    expect(taskOwningDirectory(id, alias)).toBe(alias)
    expect(taskOwningDirectory(id)).toBe(directory)
    const reads: unknown[] = []
    __setHostTransportForTest(browserHost({ request: fixtureRequest(request => {
      reads.push(request.query?.directory)
      return { ...ok(structuredClone(board)), headers: { etag: "accepted-board" } }
    }) }))
    await loadBoard({ requireFresh: true })
    expect(reads).toEqual([directory])
    expect(boardStore.boardEtag).toBe("accepted-board")
    expect(() => agreedTaskDirectory(id, "/Repo", "/repo")).toThrow("inconsistent project directories")
  })

  test("only the visible review's matching scope and selection own the count", () => {
    const owner = { directory: "/repo", authorityRevision: 1, selectEpoch: 4 }
    const snapshot = { ...owner, scope: "branch", count: 3 } satisfies Parameters<typeof reviewBadgeCount>[1]
    expect([
      reviewBadgeCount(snapshot, snapshot, true),
      reviewBadgeCount({ ...owner, scope: "git" }, snapshot, true),
      reviewBadgeCount({ ...owner, scope: "session" }, snapshot, true),
      reviewBadgeCount({ ...snapshot, selectEpoch: 5 }, snapshot, true),
      reviewBadgeCount(snapshot, snapshot, false),
    ]).toEqual([3, 0, 0, 0, 0])
  })

  test("a slow daily refresh yields publication to the newer reading for this authority and time zone", async () => {
    const authority = captureApiAuthority()
    const timeZone = userTimeZone()
    const first = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    let requests = 0
    __setHostTransportForTest(browserHost({ request: fixtureRequest(async () => {
      const calls = ++requests
      if (calls === 1) {
        entered.resolve()
        await first.promise
      }
      return ok({ period: "day", timeZone, current: { summary: { calls } } })
    }) }))
    const earlier = refreshSharedDailyUsage({ force: true, authority })
    await entered.promise
    try {
      const newer = await loadUsageStatistics({ period: "day", timeZone, authority })
      expect(newer.current.summary.calls).toBe(2)
    } finally {
      first.resolve()
    }
    await earlier
    expect(currentDailyUsageReading()?.stats.current.summary.calls).toBe(2)
  })
})
