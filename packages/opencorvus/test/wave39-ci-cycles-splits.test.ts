import { afterAll, expect, test } from "bun:test"
import { z } from "zod"
import { ChannelCatalog, ChannelId, channelEnv, channelInfo, channelState } from "@opencorvus-ai/channel-config"
import { resolveComposerIntentRoute, routeRequiresProjectDirectory } from "@opencorvus-ai/transport-protocol"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("the first live documentation request publishes the complete cold server inventory", async () => {
  const { Server } = await import("@/server/server")
  const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: Server.App().fetch })
  try {
    const response = await fetch(new URL("/doc", listener.url))
    expect(response.status).toBe(200)
    const live = await response.json()
    const spec = JSON.parse(JSON.stringify(await Server.openapi()))
    expect(live).toEqual(spec)
    for (const [path, id] of [
      ["/global/event", "global.event"],
      ["/task/{taskID}/events", "task.events"],
    ]) {
      expect(spec.paths[path].get).toMatchObject({ operationId: id, responses: { "406": expect.any(Object) } })
    }
    expect(spec.paths["/task/{taskID}/transcript"].get.operationId).toBe("task.transcript")
    expect(spec.paths["/global/user-memory"].get.operationId).toBe("global.userMemory.get")
  } finally {
    await listener.stop(true)
  }
}, 60_000)

test("the SDK generator copies the standalone transport policy and retains directory admission", async () => {
  const { generatedRoutePolicySource } = await import("../../sdk/js/script/build")
  const sdk = await import("../../sdk/js/src/route-policy")
  const generated = await generatedRoutePolicySource()
  const checkedIn = await Bun.file(new URL("../../sdk/js/src/route-policy.ts", import.meta.url)).text()
  expect(generated).toBe(checkedIn.replaceAll("\r\n", "\n"))
  for (const policy of [routeRequiresProjectDirectory, sdk.routeRequiresProjectDirectory]) {
    expect([policy("/global/event", "GET"), policy("/task", "POST")]).toEqual([false, true])
  }
  expect(resolveComposerIntentRoute({ productPillar: "code", conversationTarget: "chat" }, false)).toEqual({
    kind: "conversation",
    productPillar: "code",
    experience: "chat",
  })
})

test("channel resolution preserves catalog order, implementation and configured webhook values", () => {
  expect(ChannelCatalog.map((entry) => entry.id)).toEqual(ChannelId.options)
  expect([channelInfo("slack"), channelInfo("clickclack")].map((channel) => channel.implementation.kind)).toEqual([
    "native",
    "planned",
  ])
  expect(channelEnv("slack", { botToken: " local ", appToken: "application" }, {})).toEqual({
    SLACK_BOT_TOKEN: "local",
    SLACK_APP_TOKEN: "application",
  })
  expect(channelState("line", { enabled: false, webhookPort: "" }, { LINE_WEBHOOK_PORT: "8000" })).toMatchObject({
    enabled: false,
    status: "disabled",
    values: { webhookPort: "" },
  })
})

test("session queries and event definitions share the persisted project identity", async () => {
  const { Instance } = await import("@/project/instance")
  const { Session } = await import("@/session")
  const { EventService } = await import("@/scheduler/event-service")
  await using directory = await memoryDirectory()
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const root = await Session.create({ kind: "root", title: "Scheduled review" })
      const projectId = Instance.project.id
      const { Database, eq } = await import("@/storage/db")
      const { SessionTable } = await import("@/session/session.sql")
      const stored = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, root.id)).get()!)
      expect(Session.Info.parse(Session.fromRow(stored))).toEqual(root)
      expect(Session.toRow(root)).toMatchObject({ id: root.id, project_id: projectId, title: root.title })
      expect([...Session.list({ roots: true, search: root.title })].map((row) => row.id)).toEqual([root.id])
      const job = await EventService.create({
        name: "Review",
        eventType: "review.ready",
        match: { "properties.team": "backend" },
        projectId,
        sessionId: root.id,
        prompt: "Review the change",
        cooldownMs: 2000,
      })
      expect(EventService.list(projectId)).toContainEqual(
        expect.objectContaining({
          ...job,
          enabled: true,
          cooldownMs: 2000,
          match: { "properties.team": "backend" },
        }),
      )
      using executor = EventService.TestHooks.installWakeExecutor(async ({ fire }) => ({
        sessionID: root.id,
        messageID: EventService.TestHooks.messageID(fire.id),
      }))
      const envelope = { occurrenceID: root.id, type: job.eventType, properties: { team: "backend" } }
      await EventService.TestHooks.acceptEnvelope(envelope)
      await EventService.TestHooks.waitForIdle()
      await EventService.TestHooks.acceptEnvelope(envelope)
      await EventService.TestHooks.waitForIdle()
      expect(EventService.TestHooks.fires(projectId)).toMatchObject([
        { target_session_id: root.id, status: "succeeded", attempt: 1 },
      ])
      expect(EventService.remove(job.id, projectId)).toBe(true)
    },
  })
}, 30_000)

async function createTaskRoot() {
  const { Instance } = await import("@/project/instance")
  const { Session } = await import("@/session")
  const { Database } = await import("@/storage/db")
  const { EngineTaskTable } = await import("@/engine/engine.sql")
  const { Identifier } = await import("@/id/id")
  const root = await Session.create({ kind: "root", title: "Management contract" })
  const taskID = Identifier.ascending("task")
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "code",
        title: root.title,
        request: "Review the plan",
        time_created: Date.now(),
      })
      .run()
  })
  return { taskID, root }
}

test("the exact management tool and task transcript route resolve the same persisted root", async () => {
  const { Instance } = await import("@/project/instance")
  const { createExactOrchestratorTool } = await import("@/orchestrator/tools")
  const { toolExecutionModeOf } = await import("@/tool/execution-mode")
  const { sendSchedulerMessage } = await import("@/protocol/scheduler-message")
  const { EngineRoutes } = await import("@/server/routes/orchestrator")
  const { GlobalRoutes } = await import("@/server/routes/global")
  await using directory = await memoryDirectory()
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const { taskID, root } = await createTaskRoot()
      const tool = createExactOrchestratorTool({
        taskID,
        agentSessionID: root.id,
        sendSchedulerMessage,
        toolID: "manage_task",
        dispatchAgents: [],
      })
      const action = { action: "delete_goal", goalID: "goal_replaced", reason: "Replaced in the review" }
      if (!(tool.inputSchema instanceof z.ZodType)) throw new Error("Expected the manage_task Zod input schema")
      expect(tool.inputSchema.parse(action)).toEqual(action)
      expect(toolExecutionModeOf(tool)).toBe("turn_control_exclusive")
      const transcript = await EngineRoutes().request("/task/" + taskID + "/transcript")
      expect({ status: transcript.status, entries: await transcript.json() }).toEqual({ status: 200, entries: [] })
      const automations = await GlobalRoutes().request("/automations")
      expect({ status: automations.status, entries: await automations.json() }).toEqual({ status: 200, entries: [] })
    },
  })
}, 30_000)

test("shutdown handoff reconstructs the exact recovery source and keeps it on replay", async () => {
  const { Instance } = await import("@/project/instance")
  const { Database, eq } = await import("@/storage/db")
  const { EngineTaskRootIngressTable } = await import("@/engine/engine.sql")
  const { eventForIngress } = await import("@/engine/task-ingress-event")
  const { persistTaskRootIngressInTransaction, persistProcessShutdownRecoveryHandoffs, shutdownFrontierInTransaction } =
    await import("@/engine/task-root-ingress-delivery")
  await using directory = await memoryDirectory()
  await Instance.provide({
    directory: directory.path,
    fn: async () => {
      const { root, taskID } = await createTaskRoot()
      const frontierID = Database.immediateTransaction((db) =>
        persistTaskRootIngressInTransaction(
          db,
          { id: taskID, session_id: root.id },
          { taskCreation: { taskID } },
          { taskCreationID: taskID },
        ),
      )
      const capture = { tasks: [{ taskID, frontierID, ownedSessionIDs: [root.id] }], reason: "shutdown" }
      const [handoff] = persistProcessShutdownRecoveryHandoffs(capture)
      persistProcessShutdownRecoveryHandoffs(capture)
      const rows = Database.use((db) =>
        db
          .select()
          .from(EngineTaskRootIngressTable)
          .where(eq(EngineTaskRootIngressTable.task_id, taskID))
          .orderBy(EngineTaskRootIngressTable.sequence)
          .all(),
      )
      expect(handoff).toEqual({ taskID, recoveryFactID: rows[1].source_id, wakeID: rows[1].id })
      expect(rows.map(eventForIngress)).toEqual([
        { taskCreation: { taskID } },
        { processRecovery: { recoveryFactID: handoff.recoveryFactID } },
      ])
      expect(Database.use((db) => shutdownFrontierInTransaction(db, taskID))).toBe(handoff.wakeID)
    },
  })
}, 30_000)
