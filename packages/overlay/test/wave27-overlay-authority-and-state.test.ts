import { afterEach, expect, test } from "bun:test"
import { ApiError, captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { appStore, setAppStore } from "../src/store/app"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { importDiscoveredExternalMcp, externalMcpScanError } from "../src/services/external-mcp-discovery"
import { batchMountSkillToSquad, loadSkillMountMatrix } from "../src/services/extensions"
import { manualRunFailure } from "../src/services/automations"
import { captureMissionDeletion, confirmMissionDeletion } from "../src/services/mission-deletion"
import { deleteMission } from "../src/services/mission"
import { captureProjectOrganization } from "../src/services/project-memory"
import { createSkillMatrixOrder, defaultSkillMountRef, hasEffectiveSkillGrant } from "../src/services/skill-matrix-order"
import { createRevision } from "../src/utils/operation-revision"
import { createLifecycleRefresh } from "../src/components/interactive-artifact/lifecycle-refresh"
import { __setHostTransportForTest } from "../src/services/host-transport-runtime"
import type { HostTransport, TransportRequest } from "../src/services/host-transport"

afterEach(() => __setHostTransportForTest(undefined))

const mission = { missionID: "mission-1", sessionID: "session-1", directory: "/a", title: "Review" }
const deletion = { surface: "overlay.work_ledger", reason: "Operator confirmed permanent deletion" } as const

test("Mission confirmation captures a stable target and retires with its connection", async () => {
  const original = { ...mission }
  const authority = captureApiAuthority()
  const target = captureMissionDeletion(original)
  const lifetime = new AbortController()
  const decision = Promise.withResolvers<boolean>()
  const pending = confirmMissionDeletion(target, lifetime, (signal) => {
    signal.addEventListener("abort", () => decision.resolve(true), { once: true })
    return decision.promise
  })
  original.directory = "/b"
  original.missionID = "mission-2"
  renewApiAuthority()
  expect(target).toEqual({ ...mission, authority })
  expect(lifetime.signal.aborted).toBe(true)
  expect(await pending).toBe(false)
  await expect(deleteMission(target, deletion)).rejects.toMatchObject({
    name: "ApiAuthorityChangedError",
    phase: "before_dispatch",
    expectedRevision: authority.revision,
  })
})

test("confirmed board deletion submits the captured target and preserves a missing-target response", async () => {
  const target = captureMissionDeletion(mission)
  const requests: TransportRequest[] = []
  __setHostTransportForTest({
    kind: "tauri",
    async request(request: TransportRequest) {
      requests.push(request)
      return { status: 404, ok: false, headers: {}, body: { name: "NotFoundError" } }
    },
  } as unknown as HostTransport)
  expect(await confirmMissionDeletion(target, new AbortController(), async () => true)).toBe(true)
  await expect(deleteMission(target, deletion)).rejects.toMatchObject({ status: 404 })
  expect(requests[0]).toMatchObject({ method: "DELETE", authority: target.authority, query: { directory: "/a" } })
})

test("mount observations serialize writes, isolate projects and publish the newest matrix", async () => {
  const observe = createSkillMatrixOrder()
  const published: string[] = []
  const publish = (value: string) => {
    published.push(value)
    return value
  }
  const read = Promise.withResolvers<string>()
  const first = Promise.withResolvers<string>()
  const state: string[] = []
  const old = observe("a", "read", () => read.promise, publish)
  const a = observe(
    "a",
    "write",
    async () => {
      state.push(await first.promise)
      return state.join(",")
    },
    publish,
  )
  const b = observe(
    "a",
    "write",
    async () => {
      state.push("beta")
      return state.join(",")
    },
    publish,
  )
  await observe("b", "write", async () => "other", publish)
  first.resolve("alpha")
  await Promise.all([a, b])
  read.resolve("initial")
  await old
  expect(published).toEqual(["other", "alpha", "alpha,beta"])
})

test("mount eligibility requires a usable effective grant for the exact default skill", () => {
  const ref = defaultSkillMountRef([
    { name: "review", projection_source: "package", ref: "package/skill/review" },
    { name: "review", projection_source: "default", ref: "default/skill/external-review" },
  ], "review")
  expect(ref).toBe("default/skill/external-review")
  const grants = [
    { ref, effective: false, enabled: null },
    { ref, effective: true, enabled: false },
    { ref: "package/skill/review", effective: true, enabled: true },
  ]
  expect(hasEffectiveSkillGrant([], ref)).toBe(false)
  expect(hasEffectiveSkillGrant([{ grants }], ref)).toBe(false)
  expect(hasEffectiveSkillGrant([{ grants }, { grants: [{ ref, effective: true, enabled: true }] }], ref)).toBe(
    true,
  )
})

test("channel save settles the submitted edit even after returning to the same field value", () => {
  const edits = createRevision()
  const channel = { enabled: true, endpoint: "a" }
  const submission = edits.snapshot(channel)
  expect(edits.current(submission.revision)).toBe(true)
  channel.endpoint = "b"
  edits.advance()
  channel.endpoint = "a"
  edits.advance()
  expect({ submitted: submission.endpoint, newer: edits.current(submission.revision) ? null : channel }).toEqual({
    submitted: "a",
    newer: { endpoint: "a", enabled: true },
  })
})

test("asset submission freezes title and content while later edits belong to another revision", () => {
  const edits = createRevision()
  const asset = { content: "first", title: "one" }
  const submission = edits.snapshot(asset)
  asset.content = "second"
  asset.title = "two"
  edits.advance()
  const receipt = { ...submission, operationID: "edit-1" }
  expect(receipt).toEqual({ operationID: "edit-1", content: "first", title: "one", revision: 0 })
  expect(edits.current(receipt.revision) ? null : edits.snapshot(asset)).toEqual({
    content: "second",
    title: "two",
    revision: 1,
  })
})

test("manual run disposition distinguishes occupancy from an accepted request and an uncertain transport", () => {
  const conflict = (name: string) => new ApiError(409, "/global/automations/a/run", { name }, {}, "POST")
  expect(manualRunFailure(conflict("AutomationRunningConflictError"))).toBe("conflict")
  expect(manualRunFailure(conflict("AutomationManualRunPendingError"))).toBe("pending")
  expect(manualRunFailure(conflict("AutomationManualRunReceiptUnavailableError"))).toBe("failed")
  expect(manualRunFailure(new ApiError(500, "/global/automations/a/run", { name: "UnknownError" }, {}, "POST"))).toBe("unconfirmed")
  expect(manualRunFailure(new TypeError("offline"))).toBe("unconfirmed")
})

test("MCP App refresh success and error share ownership across out-of-order reads", async () => {
  const refresh = createLifecycleRefresh(() => true)
  const events: unknown[] = []
  const observe = (value: unknown) => {
    events.push(value)
  }
  const older = Promise.withResolvers<{ timeUpdated: number }>()
  const oldest = Promise.withResolvers<{ timeUpdated: number }>()
  const first = refresh(() => oldest.promise, observe, observe)
  const second = refresh(() => older.promise, observe, observe)
  await refresh(async () => ({ timeUpdated: 2 }), observe, observe)
  older.reject(new Error("offline"))
  oldest.resolve({ timeUpdated: 1 })
  await Promise.all([first, second])
  await refresh(async () => ({ timeUpdated: 1 }), observe, observe)
  await refresh(
    async () => {
      throw 503
    },
    observe,
    observe,
  )
  expect(events).toEqual([{ timeUpdated: 2 }, 503])
})

test("project organization A to B to A settles only the latest occurrence", () => {
  const first = captureProjectOrganization("/a")
  const second = captureProjectOrganization("/b")
  const latest = captureProjectOrganization("/a")
  const requests = [first, second, latest]
  const active = requests.filter((request) => request.current(latest.owner, "/a"))
  expect(active).toHaveLength(1)
  expect(active[0]).toBe(latest)
})

test("skill mount service accepts both ordered writes over an older inventory read", async () => {
  const authority = captureApiAuthority()
  const previous = appStore.skillMounts
  const options = { directory: "/wave27", authority }
  const reading = Promise.withResolvers<void>()
  const stale = Promise.withResolvers<void>()
  const committed: string[] = []
  __setHostTransportForTest({
    kind: "tauri",
    async request(request: TransportRequest) {
      const active_profile = "squad"
      if (request.method === "POST" && request.body?.kind === "json") {
        const input = request.body.value as { defaultSkillRef: string }
        committed.push(input.defaultSkillRef)
      } else {
        reading.resolve()
        await stale.promise
      }
      const names = request.method === "POST" ? committed.slice() : []
      const grants = names.map((ref) => ({ ref, effective: true, enabled: true }))
      return {
        status: 200,
        ok: true,
        headers: {},
        body: { active_profile, skills: [], matrix: [{ agent_id: "review", grants }] },
      }
    },
  } as unknown as HostTransport)
  try {
    const inventory = loadSkillMountMatrix(options)
    await reading.promise
    await Promise.all(
      ["default/skill/a", "default/skill/b"].map((defaultSkillRef) =>
        batchMountSkillToSquad({ defaultSkillRef, expertSquadID: "squad" }, options)),
    )
    stale.resolve()
    await inventory
    expect(appStore.skillMounts?.matrix[0]?.grants.map((grant) => grant.ref)).toEqual([
      "default/skill/a",
      "default/skill/b",
    ])
  } finally {
    setAppStore("skillMounts", previous)
  }
})

test("an MCP import retains individual receipts and independent status and discovery failures", async () => {
  const directory = settingsStore.directory
  const connected = appStore.connected
  const receipt = {
    imported: [{ targetID: "a", name: "server-a", targetScope: "project" }],
    skipped: [{ targetID: "b", reason: "already_configured" }],
  }
  setSettingsStore("directory", "/wave27")
  setAppStore("connected", true)
  __setHostTransportForTest({
    kind: "tauri",
    async request(request: TransportRequest) {
      if (request.path === "mcp/discovery/import") return { status: 200, ok: true, headers: {}, body: receipt }
      if (request.path === "mcp/discovery") throw new Error("scan-503")
      throw new Error("status-502")
    },
  } as unknown as HostTransport)
  try {
    const result = await importDiscoveredExternalMcp({
      directory: "/wave27",
      items: [{ targetID: "a" }, { targetID: "b" }],
    })
    expect(result).toMatchObject(receipt)
    expect(result?.refreshIssues).toEqual([
      expect.stringContaining("status-502"),
      expect.stringContaining("status-502"),
    ])
    expect(externalMcpScanError()).toContain("scan-503")
  } finally {
    setSettingsStore("directory", directory)
    setAppStore("connected", connected)
  }
})
