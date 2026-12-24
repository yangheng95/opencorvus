import { afterEach, expect, test } from "bun:test"
import { captureApiAuthority, renewApiAuthority, ApiError } from "../src/services/api"
import { goalEditorConflict } from "../src/services/continuous-goal"
import { projectConfigWriteEvidence } from "../src/services/config"
import { deleteProjectWorktrees } from "../src/services/worktree"
import { terminalOutputOwner } from "../src/services/pty"
import { createProviderEdits } from "../src/services/provider-save"
import { invalidateVcsBranches, loadVcsBranches } from "../src/services/meta"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportResponse } from "../src/services/host-transport"
import { ownsWorkspaceSearchRequest, workspaceSearchRequest, requestWorkspaceSearch,
  consumeWorkspaceSearchRequest, workspaceHistoryKey } from "../src/services/workspace-search"
import { createContextRefreshQueue, formatCacheHitPercent, formatCompactTokens } from "../src/utils/floating-status-telemetry"
import { formatDurationCompact, formatTokenRate, setLocale } from "../src/utils/i18n"
import {
  isChannelFieldsDraftDirty,
  isNetworkProxyDraftDirty,
  isPublicUrlDraftDirty,
  isValidPublicUrl,
} from "../src/services/config"
import { compareText } from "../src/utils/text-comparison"
import { buildSplitDiffRows, collapseRichDiffLines, collapseSplitDiffRows, type RichDiffLine } from "../src/utils/inline-diff"

afterEach(() => __setHostTransportForTest(undefined))

test("goal editor retains the reviewed identity in both conflict states", () => {
  const reviewed = { id: "A", revision: 3 }
  const latest = { id: "B", revision: 1 }
  expect(goalEditorConflict(reviewed, latest)).toEqual({ kind: "replaced", reviewed, latest })
  const revised = { id: "A", revision: 4 }
  expect(goalEditorConflict(reviewed, revised)).toEqual({ kind: "revised", reviewed, latest: revised })
})

test("project writer exposes only overlapping field names as a definite conflict", () => {
  const fields = ["local_environment.variables.A", "local_environment.setup_script"]
  const error = new ApiError(409, "/config", {
    name: "ProjectEnvironmentConflictError", data: { fields, message: "review" },
  }, {}, "PATCH")
  expect(projectConfigWriteEvidence(error)).toEqual({ kind: "conflict", fields })
})

test("provider removal receipts consume only their submitted edit", () => {
  const edits = createProviderEdits()
  const drafts = new Map([["a", 1], ["b", 1]])
  const settle = (id: string) => {
    const owns = edits.capture(id)
    return () => { if (owns()) drafts.delete(id) }
  }
  const disconnect = settle("a")
  const remove = settle("b")
  edits.edit("a")
  drafts.set("a", 2)
  disconnect()
  remove()
  expect([...drafts]).toEqual([["a", 2]])
})

test("terminal exports belong to the bound launch and retire through replacement and failed startup", () => {
  const authority = captureApiAuthority()
  const a = { authority, ptyID: "pty-a", launchEpoch: 1, directory: "a", exited: true }
  const b = { ...a, launchEpoch: 3, ptyID: "pty-b", directory: "b", exited: false }
  const outputs = [terminalOutputOwner(a, 1, "a"), terminalOutputOwner(a, 2, "b"),
    terminalOutputOwner(undefined, 2, "b"), terminalOutputOwner(b, 3, "b")]
  expect(outputs.map(owner => owner?.ptyID ?? "unavailable")).toEqual(["pty-a", "unavailable", "unavailable", "pty-b"])
})

test("branch inventory observes a sibling at unchanged HEAD and refreshes an invalidated read", async () => {
  const first = Promise.withResolvers<void>()
  let names = ["main"]
  let calls = 0
  __setHostTransportForTest({
    kind: "browser",
    async request<T>(): Promise<TransportResponse<T>> {
      const body = names.map(name => ({ name, current: name === "main" }))
      if (++calls === 1) await first.promise
      return { status: 200, ok: true, headers: {}, body: body as T }
    },
  } as HostTransport)
  const old = loadVcsBranches("/repo")
  await Promise.resolve()
  names = ["main", "sibling"]
  invalidateVcsBranches()
  expect((await loadVcsBranches("/repo")).map(item => item.name)).toEqual(names)
  first.resolve()
  expect((await old).map(item => item.name)).toEqual(names)
  names = ["main", "external"]
  expect((await loadVcsBranches("/repo")).map(item => item.name)).toEqual(names)
})

test("search histories and queued search requests belong to one project and connection", () => {
  const authority = captureApiAuthority()
  const history = new Map([[workspaceHistoryKey("/a", authority), ["alpha"]], [workspaceHistoryKey("/b", authority), ["beta"]]])
  requestWorkspaceSearch({ directory: "/a", query: "alpha" })
  const original = workspaceSearchRequest()!
  renewApiAuthority()
  requestWorkspaceSearch({ directory: "/a", query: "new" })
  const next = workspaceSearchRequest()!
  expect([original, next].filter(request => ownsWorkspaceSearchRequest(request, "/a")).map(item => item.query)).toEqual(["new"])
  expect(["/a", "/b"].map(dir => history.get(workspaceHistoryKey(dir, authority)))).toEqual([["alpha"], ["beta"]])
  consumeWorkspaceSearchRequest(next)
})

test("continuous revisions share a fixed deadline and queue the latest while a read settles", async () => {
  let now = 0
  const first = Promise.withResolvers<void>()
  const reads: number[] = []
  const timers = new Map<number, () => void>()
  const owner = createContextRefreshQueue(async () => {
    reads.push(now)
    if (reads.length === 1) await first.promise
  }, 900, (run, ms) => {
    const due = now + ms
    timers.set(due, run)
    return () => timers.delete(due)
  })
  for (; now <= 2000; now += 100) {
    timers.get(now)?.()
    owner.request(true)
  }
  first.resolve()
  await first.promise
  await Promise.resolve()
  expect(reads).toEqual([900, 2100])
  owner.cancel()
})

test("locale thresholds and fractional telemetry preserve near-complete cache precision", () => {
  const format = (locale: string) => [999, 1000, 12345, 1000000].map(value => formatCompactTokens(value, locale))
  expect(format("en-US")).toEqual(["999", "1K", "12.3K", "1M"])
  expect(format("zh-CN")).toEqual(["999", "1,000", "1.2万", "100万"])
  expect(formatTokenRate(68.36, "en-US")).toBe("68.4")
  expect(formatTokenRate(0.01, "zh-CN")).toBe("<0.1")
  expect(formatDurationCompact(777, "en-US")).toBe("777ms")
  expect(formatDurationCompact(777, "zh-CN")).toBe("777毫秒")
  expect(formatDurationCompact(1240, "en-US")).toBe("1.24s")
  expect(formatDurationCompact(1240, "zh-CN")).toBe("1.24秒")
  expect(formatCacheHitPercent(9995, 10000)).toBe("99.95")
})

test("network proxy and channel public URL dirty checks detect real field changes", () => {
  const savedProxy = { llmProvider: false, webResearch: false, url: "", username: "", password: "" }
  expect(isNetworkProxyDraftDirty({ ...savedProxy }, savedProxy)).toBe(false)
  expect(isNetworkProxyDraftDirty({ ...savedProxy, url: "   " }, savedProxy)).toBe(false)
  expect(isNetworkProxyDraftDirty({ ...savedProxy, llmProvider: true }, savedProxy)).toBe(true)
  expect(isNetworkProxyDraftDirty({ ...savedProxy, url: "http://127.0.0.1:7890" }, savedProxy)).toBe(true)

  expect(isPublicUrlDraftDirty("", "")).toBe(false)
  expect(isPublicUrlDraftDirty("  https://a.example  ", "https://a.example")).toBe(false)
  expect(isPublicUrlDraftDirty("https://b.example", "https://a.example")).toBe(true)
  expect(isPublicUrlDraftDirty("", "https://a.example")).toBe(true)

  expect(isValidPublicUrl("")).toBe(true)
  expect(isValidPublicUrl("   ")).toBe(true)
  expect(isValidPublicUrl("  https://opencorvus.example.com  ")).toBe(true)
  expect(isValidPublicUrl("http://127.0.0.1:8080/hook")).toBe(true)
  expect(isValidPublicUrl("ftp://opencorvus.example.com")).toBe(false)
  expect(isValidPublicUrl("javascript:alert(1)")).toBe(false)
  expect(isValidPublicUrl("https:///")).toBe(false)

  const slackFields = [
    { key: "enabled", type: "boolean" as const },
    { key: "botToken", type: "secret" as const },
    { key: "appToken", type: "secret" as const },
  ]
  const initialSlack = { enabled: true, botToken: "", appToken: "" }
  expect(isChannelFieldsDraftDirty(slackFields, { ...initialSlack }, initialSlack)).toBe(false)
  expect(isChannelFieldsDraftDirty(slackFields, { ...initialSlack, botToken: "   " }, initialSlack)).toBe(false)
  expect(isChannelFieldsDraftDirty(slackFields, { ...initialSlack, botToken: "xoxb-123" }, initialSlack)).toBe(true)
  expect(isChannelFieldsDraftDirty(slackFields, { ...initialSlack, enabled: false }, initialSlack)).toBe(true)
})

test("budget exhaustion, whitespace equivalence and line endings have distinct classifications", () => {
  expect(compareText("a\n".repeat(600), "b\n".repeat(600), true).kind).toBe("budget")
  expect(compareText(" a\n", "a\n", true).kind).toBe("whitespace")
  expect(compareText("a\r\n", "a\n", true).kind).toBe("endings")
  expect(compareText("a", "a", true).kind).toBe("unchanged")
  expect(compareText("a", "b", true).kind).toBe("changes")
})

test("long changed runs keep exact hunk, line and comment text across folded projections", () => {
  const lines: RichDiffLine[] = Array.from({ length: 3000 }, (_, i) => ({
    kind: "add", left: "", right: i + 1, hunkIndex: 4, text: "added " + i,
  }))
  const unified = collapseRichDiffLines(lines)
  const split = collapseSplitDiffRows(buildSplitDiffRows(lines))
  expect([unified.length, split.length]).toEqual([7, 7])
  const left = unified.flatMap(row => row.kind === "skip" ? row.lines : [row])
  const right = split.flatMap(row => row.kind === "skip" ? row.rows : [row]).map(row => row.right)
  expect([left[1499], right[1499]]).toEqual([lines[1499], lines[1499]])
  expect(right).toEqual(lines)
})

test("selection retirement retains both removed and preserved worktree receipts", async () => {
  await setLocale("en-US")
  const removed = { ok: true, status: "removed" }
  const preserved = { ok: true, status: "removed_with_preservation", preservations: [{
    operation: "release-project-sandbox", code: "SANDBOX_RELEASE_FAILED", scope: "worktree-cleanup", message: "retained",
  }] }
  const receipts = [removed, preserved]
  let accepted = 0
  __setHostTransportForTest({
    kind: "browser",
    async request<T>(): Promise<TransportResponse<T>> {
      return { status: 200, ok: true, headers: {}, body: receipts[accepted++] as T }
    },
  } as HostTransport)
  const targets = ["a", "b", "c"].map(id => ({ directory: "/work/" + id, occurrenceID: id }))
  await expect(deleteProjectWorktrees("/work", targets, captureApiAuthority(), () => accepted < 2)).rejects.toMatchObject({
    name: "ProjectWorktreeBulkDeleteError", deleted: 2,
    receipts: [{ ...targets[0], receipt: removed }, { ...targets[1], receipt: preserved }],
  })
})
