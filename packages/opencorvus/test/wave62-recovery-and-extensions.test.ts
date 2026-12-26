import { Log } from "@/util/log"
import { DeclarativeHooks } from "@/hooks"
import { RuntimeExecutionSettlement } from "@/runtime/execution-settlement"
import { afterEach, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import z from "zod"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Config } from "@/config/config"
import { deduplicatePlugins } from "@/config/plugins"
import { createContinuousGoal, readContinuousGoal } from "@/continuous-goal/store"
import { currentControlLeaseInTransaction, releaseControlLease } from "@/engine/control-lease"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { assertEventWakeOwnerInTransaction, claimFire, EventWakeOwnershipConflictError } from "@/scheduler/event-claims"
import { recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { closeMissionExecutionOperation } from "@/mission/execution-closure"
import { commitMissionArchiveRetention } from "@/mission/retention"
import { Plugin } from "@/plugin"
import { isCopilotVisionRequest } from "@/plugin/github-copilot/copilot"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { Scheduler } from "@/scheduler"
import { EventService } from "@/scheduler/event-service"
import { EventJobFireReceiptTable } from "@/scheduler/event.sql"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { MessageTable } from "@/session/session.sql"
import { completedReplyPredicateSql } from "@/session/reply-boundary"
import { Database, eq, sql } from "@/storage/db"
import { missionOwner } from "./fixture/continuous-goal-owner"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Scheduler.disposeGlobal()
  await resetMemoryDatabase()
})

test("Copilot classifies supported vision content and plain Responses text", () => {
  const image = { type: "image" }
  expect([
    isCopilotVisionRequest("/responses", { input: "plain text" }),
    isCopilotVisionRequest("/responses", { input: [{ content: [{ type: "input_image" }] }] }),
    isCopilotVisionRequest("/chat/completions", { messages: [{ content: [{ type: "image_url" }] }] }),
    isCopilotVisionRequest("/messages", { messages: [{ content: [{ type: "tool_result", content: [image] }] }] }),
  ]).toEqual([false, true, true, true])
})

for (const source of ["mission.archive", "mission.abort"] as const) {
  test("Mission archive writes the owner revision after " + source, async () => {
    await using project = await memoryProject(source)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { owner, missionID, session } = await missionOwner()
      const original = createContinuousGoal(owner, { requestID: "create", objective: "Review the handoff" }, "user")
      const closure = await closeMissionExecutionOperation({
        missionID, sessionID: session.id, source, requestID: "close",
        provenance: { kind: "request", surface: "api", reason: "Archive the review" },
      })
      const target = { missionID, sessionID: session.id, expectedClosureEventID: closure.eventID }
      if (source === "mission.abort") {
        expect((await commitMissionArchiveRetention({ ...target, archived: true })).status).toBe("committed")
      }
      expect((await commitMissionArchiveRetention({ ...target, archived: false })).status).toBe("committed")
      const goal = readContinuousGoal(owner)!
      expect(goal).toMatchObject({ id: original.id, status: "paused", reason: "owner_archived" })
      const revision = Database.use(db => db.select().from(ProtocolEventTable)
        .where(eq(ProtocolEventTable.id, goal.revision)).get())
      expect(revision).toMatchObject({
        type: "continuous_goal.updated",
        payload: { author: "owner-control", input: { expectedRevision: original.revision, reason: "owner_archived" } },
      })
    } })
  }, 90000)
}

test("same-name manifests select by service and a config commit replaces the mounted hooks and services", async () => {
  await using project = await memoryProject("wave62-plugins")
  async function manifest(folder: string, serviceID: string) {
    const root = path.join(project.path, folder)
    await mkdir(root)
    const file = path.join(root, "plugin.jsonc")
    await writeFile(file, JSON.stringify({
      packageSpecifier: pathToFileURL(root).href, serviceID, backendExport: "./entry.ts", resources: [],
    }))
    await writeFile(path.join(root, "entry.ts"), `export default async () => ({
      "tool.definition": async (input, output) => {
        output.description += ${JSON.stringify(folder)}
      },
      service: async () => ({ id: ${JSON.stringify(serviceID)}, app: { fetch: () => new Response(${JSON.stringify(folder)}) } })
    })`)
    return pathToFileURL(file).href
  }
  const old = await manifest("old", "review")
  const other = await manifest("other", "report")
  const next = await manifest("next", "review")
  expect(deduplicatePlugins([old, other, next])).toEqual([other, next])
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ plugin: [old] })
    await Plugin.init()
    const host = await Plugin.extensionHost()
    const before = await Plugin.revision()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    await host.register({
      id: "test:hold-definition", kind: "js-plugin",
      register(extension) {
        extension.registerHook("tool.definition", async () => {
          entered.resolve()
          await release.promise
        })
      },
    })
    const active = Plugin.trigger("tool.definition", {
      toolID: "probe",
    }, { description: "", parameters: z.object({}) })
    await entered.promise
    const change = Config.updateProjectPatch({ plugin: [other, next] })
    try {
      const timeout = AbortSignal.timeout(30000)
      while (!host.getService("report")) {
        timeout.throwIfAborted()
        await Bun.sleep(25)
      }
    } finally {
      release.resolve()
    }
    expect((await active).description).toBe("old")
    await change
    expect((await Plugin.trigger("tool.definition", { toolID: "probe" }, { description: "", parameters: z.object({}) })).description).toBe("othernext")
    expect(new Set([before, await Plugin.revision()]).size).toBe(2)
    const service = (await Plugin.services()).get("review")!
    expect(await (await service.app.fetch(new Request("http://localhost/"))).text()).toBe("next")
  } })
}, 90000)

const source = BusEvent.define("test.wave62.recover-event", z.object({ text: z.string() }))

test("ordinary recovery resumes an accepted Event after eviction with no Project request", async () => {
  await using project = await memoryProject("wave62-event")
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await writeControlledProject(project.path, { providerID: "wave62", modelID: "recovery" }, provider.apiURL)
    const pending = await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Event-only target" })
      EventService.init({ sessionWake: SessionWake })
      await EventService.create({
        projectId: Instance.project.id, sessionId: session.id,
        name: "Resume accepted occurrence", prompt: "Give the current status", eventType: source.type,
      })
      using gate = EventService.acquireProcessSettlementGate()
      try {
        await Bus.publishOwnedExact(source, { text: "review" }, "wave62-accepted").retry()
        return EventService.TestHooks.fires(Instance.project.id)[0]!
      } finally {
        gate.commit()
      }
    } })
    expect(pending.status).toBe("pending")
    await Instance.disposeAll()
    const report = await recoverStartedTaskExecutions()
    expect(report).toMatchObject({ attempted: 1, initialized: 1, failures: [] })
    const receipts = () => Database.readSnapshot(db => db.select().from(EventJobFireReceiptTable)
      .where(eq(EventJobFireReceiptTable.fire_id, pending.id)).all())
    const timeout = AbortSignal.timeout(60000)
    while (!receipts().length) {
      timeout.throwIfAborted()
      await Bun.sleep(50)
    }
    expect(receipts()).toMatchObject([{
      outcome: "succeeded", fire_id: pending.id, queue_position: pending.queue_position,
      message_id: EventService.TestHooks.messageID(pending.id),
    }])
    const messageID = EventService.TestHooks.messageID(pending.id)
    const replies = () => Database.readSnapshot(db => db.select({ id: MessageTable.id }).from(MessageTable)
      .where(completedReplyPredicateSql({
        data: sql`${MessageTable.data}`, messageID: sql`${MessageTable.id}`, userMessageID: sql`${messageID}`,
      })).all())
    while (!replies().length) {
      timeout.throwIfAborted()
      await Bun.sleep(50)
    }
    expect(replies()).toHaveLength(1)
    expect(provider.promptRequests().length).toBeGreaterThan(0)
  } finally {
    provider.server.stop(true)
  }
}, 120000)

test("the global scan recovers a retry after the Instance owning its timer has been evicted", async () => {
  await using project = await memoryProject("wave62-retry")
  const report = await recoverStartedTaskExecutions({ scopeProjectWorktree: project.path })
  expect(report.attempted).toBe(0)
  const resumed = Promise.withResolvers<string>()
  let attempts = 0
  using executor = EventService.TestHooks.installWakeExecutor(async ({ fire }) => {
    if (++attempts === 1) throw new Error("First admission interrupted")
    resumed.resolve(fire.id)
    return { sessionID: fire.target_session_id, messageID: EventService.TestHooks.messageID(fire.id) }
  })
  const retry = await Instance.provide({ directory: project.path, fn: async () => {
    EventService.init({ sessionWake: SessionWake })
    await EventService.create({
      projectId: Instance.project.id, name: "Evicted retry", prompt: "Summarize", eventType: source.type,
    })
    await Bus.publishOwnedExact(source, { text: "resume" }, "wave62-retry").retry()
    await EventService.TestHooks.waitForIdle()
    const fire = EventService.TestHooks.fires(Instance.project.id)[0]!
    await Instance.dispose()
    return fire
  } })
  expect(retry.status).toBe("retry_wait")
  expect(await resumed.promise).toBe(retry.id)
  const receipts = () => Database.readSnapshot(db => db.select().from(EventJobFireReceiptTable)
    .where(eq(EventJobFireReceiptTable.fire_id, retry.id)).all())
  const limit = AbortSignal.timeout(15000)
  while (receipts().length < 2) {
    limit.throwIfAborted()
    await Bun.sleep(25)
  }
  expect(receipts().map(row => row.outcome).sort()).toEqual(["retry_wait", "succeeded"])
}, 90000)

test("a failed observational HTTP hook records its result and settles its physical reservation", async () => {
  await using project = await memoryProject("wave62-hook")
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0, fetch: () => new Response("observation unavailable", { status: 503 }),
  })
  try {
    const output = { title: "Read", output: "Recorded result", metadata: {} }
    const name = "wave62-observation"
    await DeclarativeHooks.dispatchPluginLifecycle({
      name: "tool.execute.after",
      projectDir: project.path,
      inlineHooks: { PostToolUse: [{
        type: "http", name, matcher: "read", url: server.url.href, allow_private_network: true, async: true,
      }] },
      input: { tool: "read", sessionID: "ses_wave62", callID: "call_wave62", args: {} },
      output,
    })
    using gate = RuntimeExecutionSettlement.acquireSettlementGate()
    gate.closeAdmission(["declarative_hook_async"])
    await gate.waitForIdle(["declarative_hook_async"], 15000)
    gate.commit()
    await Log.flush()
    const records = (await Log.read({ lines: 100 })).lines.map(line => JSON.parse(line))
    expect(records.find(record => record.data?.hookName === name && record.data?.exitCode === 1)).toMatchObject({
      level: "warn", data: { event: "PostToolUse", async: true, stderr: "HTTP 503: observation unavailable" },
    })
    expect(output.output).toBe("Recorded result")
  } finally {
    await server.stop(true)
  }
}, 60000)

test("Prompt owner admission observes the exact successor Event lease", async () => {
  await using project = await memoryProject("wave62-event-owner")
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Lease takeover" })
    const projectID = Instance.project.id
    EventService.init({ sessionWake: SessionWake })
    await EventService.create({
      projectId: projectID, name: "Owned wake", prompt: "Review", sessionId: session.id, eventType: source.type,
    })
    using gate = EventService.acquireProcessSettlementGate()
    gate.commit()
    await Bus.publishOwnedExact(source, { text: "review" }, "wave62-owner").retry()
    const fireID = EventService.TestHooks.fires(projectID)[0]!.id
    const sessionID = session.id
    const acquire = (ownerID: string) => SessionPromptOwner.acquire({
      sessionID, projectID, directory: Instance.directory,
      preflight: db => assertEventWakeOwnerInTransaction(db, { fireID, ownerID, sessionID }),
    })
    expect(claimFire(fireID, "first")).toMatchObject({ owner_id: "first", attempt: 1 })
    const leaseID = Database.readSnapshot(db => currentControlLeaseInTransaction(db, "event_fire", fireID)!.id)
    expect(releaseControlLease({
      target: "event_fire", targetID: fireID, leaseID, ownerOccurrenceID: "first", now: Date.now(),
    })).toBe(true)
    expect(claimFire(fireID, "second")).toMatchObject({ owner_id: "second", attempt: 2 })
    expect(() => acquire("first")).toThrow(EventWakeOwnershipConflictError)
    const next = acquire("second")
    expect(next.acquired).toBe(true)
    if (next.acquired) expect(SessionPromptOwner.release(next.authority)).toBe(true)
  } })
}, 60000)
