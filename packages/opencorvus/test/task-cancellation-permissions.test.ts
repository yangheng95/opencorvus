import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { EngineTaskTable } from "@/engine/engine.sql"
import { EngineInteraction } from "@/engine/interaction"
import { requireTask } from "@/engine/store"
import { isTaskStopping, latestSettledTaskStopWaveInTransaction } from "@/engine/task-stop-fence"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Server } from "@/server/server"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function task(title: string) {
  const root = await Session.create({ kind: "root", title })
  const id = Identifier.ascending("task"),
    now = Date.now()
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id,
        project_id: Instance.project.id,
        session_id: root.id,
        source: "test",
        product_pillar: "work",
        title,
        request: title,
        metadata: { actor: "user" },
        time_created: now,
      })
      .run()
  })
  return { id, root }
}

function origin(taskID: string) {
  return {
    actor: "user" as const,
    source: "task.cancel" as const,
    surface: "api" as const,
    requestID: `${taskID}:cancel`,
    reason: "The operator cancelled this Task",
  }
}

async function pending(sessionID: string, index: number) {
  const asked = Promise.withResolvers<PermissionAuthority.Request>()
  const callID = Identifier.ascending("part")
  const stop = Bus.subscribe(PermissionAuthority.Event.Asked, (event) => {
    if (event.properties.toolCallID === callID) asked.resolve(event.properties)
  })
  const execution = PermissionAuthority.authorizeAndExecute(
    {
      projectID: Instance.project.id,
      sessionID,
      messageID: Identifier.ascending("message"),
      toolCallID: callID,
      providerKind: "builtin",
      providerID: "builtin",
      toolName: "webfetch",
      args: { url: `https://example.test/cancellation/${index}` },
    },
    async () => ({ delivered: index }),
  ).then(
    (result) => ({ kind: "delivered" as const, result }),
    (error) => ({ kind: "rejected" as const, error }),
  )
  try {
    return { request: await withTimeout(asked.promise, 10000, "Original permission Asked"), execution }
  } finally {
    stop()
  }
}

test("public Session deletion terminates a waiting permission under its registered owner", async () => {
  await using project = await memoryProject()
  const { root, permission } = await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const root = await Session.create({ kind: "root", title: "Delete pending permission" })
      return { root, permission: await pending(root.id, 10) }
    },
  })
  const response = await Server.App().request(`/session/${root.id}`, {
    method: "DELETE", headers: { "x-opencorvus-directory": project.path },
  })
  expect(response.status).toBe(200)
  expect(await permission.execution).toMatchObject({ kind: "rejected", error: expect.any(PermissionAuthority.RejectedError) })
  const facts = Database.use((db) => readPermissionRequestFacts(db, permission.request.id))!
  expect(facts.rows.map((item) => item.event_type)).toEqual(["requested", "cancelled"])
}, 30_000)

test("cold Session deletion preserves the permission terminal for the original Project's next admission", async () => {
  await using project = await memoryProject()
  const { root, permission } = await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const root = await Session.create({
        kind: "assistant", title: "Cold permission", metadata: { globalChatStart: { request_id: "cold-permission" } },
      })
      return { root, permission: await pending(root.id, 11) }
    },
  })
  await Instance.disposeAll()
  expect(await permission.execution).toMatchObject({ kind: "rejected", error: expect.any(PermissionAuthority.PermissionPausedError) })
  const response = await Server.App().request(`/session/${root.id}`, {
    method: "DELETE", headers: { "x-opencorvus-directory": project.path },
  })
  expect(response.status).toBe(200)
  const facts = Database.use((db) => readPermissionRequestFacts(db, permission.request.id))!
  const terminal = Bus.TestHooks.outbox().filter((row) => row.event_type === PermissionAuthority.Event.Terminated.type)
  expect(terminal).toMatchObject([{
    project_id: root.projectID,
    properties: { requestID: permission.request.id, ledgerEventID: facts.authority!.id, status: "cancelled" },
  }])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const delivered = Promise.withResolvers<string>()
      const stop = Bus.subscribe(PermissionAuthority.Event.Terminated, (event) => {
        if (event.properties.requestID === permission.request.id) delivered.resolve(event.occurrenceID)
      })
      try {
        Bus.resumeDurablePublications()
        expect(await withTimeout(delivered.promise, 5_000, "Resumed Permission terminal")).toBe(terminal[0]!.occurrence_id)
      } finally {
        stop()
      }
    },
  })
}, 30_000)

test("Task history identifies automatic permission replies from their own publication after reopening", async () => {
  await using project = await memoryProject()
  const projectScope = await Instance.provide({ directory: project.path, fn: async () => {
    await Config.updateProjectPatch({ permission_mode: "ask" })
    EngineInteraction.subscribe()
    const target = await task("Permission response history")
    const receipts: Array<{ id: string; actor: string; decision: string; auto: boolean }> = []
    const stop = Bus.subscribe(PermissionAuthority.Event.Replied, ({ properties }) => {
      receipts.push({ id: properties.requestID, actor: properties.actorID,
        decision: properties.decision, auto: properties.autoReply })
    })
    try {
      for (const [index, autoReply] of [false, true].entries()) {
        const row = await pending(target.root.id, index)
        await PermissionAuthority.reply({
          requestID: row.request.id, decision: "allow_once", actorID: "permission-rule-policy", autoReply,
        })
        expect(await row.execution).toEqual({ kind: "delivered", result: { delivered: index } })
      }
      await Config.updateProjectPatch({ permission_rules: { deny: ["WebFetch"] } })
      await expect(PermissionAuthority.authorizeAndExecute({
        projectID: Instance.project.id, sessionID: target.root.id, messageID: Identifier.ascending("message"),
        toolCallID: Identifier.ascending("part"), providerKind: "builtin", providerID: "builtin", toolName: "webfetch",
        args: { url: "https://example.test/policy" },
      }, async () => "report")).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
      expect(receipts.map(({ actor, decision, auto }) => [actor, decision, auto])).toEqual([
        ["permission-rule-policy", "allow_once", false], ["permission-rule-policy", "allow_once", true],
        ["permission-rule-policy", "deny", true],
      ])
      return { id: target.id, receipts, live: await EngineService.listTaskInteractions(target.id) }
    } finally {
      stop()
    }
  } })
  await Instance.disposeAll()
  Database.close()
  await Instance.provide({ directory: project.path, fn: async () => {
    const reopened = await EngineService.listTaskInteractions(projectScope.id)
    const expected = [{ decision: "allow_once" }, { decision: "allow_once", auto_reply: true },
      { decision: "deny", auto_reply: true }]
    const history = [projectScope.live, reopened].map(rows =>
      projectScope.receipts.map(receipt => rows.find(row => row.externalID === receipt.id)?.response))
    expect(history).toEqual([expected, expected])
  } })
}, 60_000)

test("Task cancellation settles all permission pages and descendants through their canonical decisions", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      EngineInteraction.subscribe()
      const target = await task("Cancel all owned permissions"),
        peer = await task("Independent sibling")
      const child = await Session.create({ kind: "orchestrator", parentID: target.root.id, title: "Owned child" })
      const rows: Awaited<ReturnType<typeof pending>>[] = []
      for (let index = 0; index < 67; index++) rows.push(await pending(index < 65 ? target.root.id : child.id, index))
      const peerPending = await pending(peer.root.id, 100)
      expect(
        await Promise.all([
          EngineService.cancelTask(target.id, { origin: origin(target.id) }),
          EngineService.cancelTask(target.id, { origin: origin(target.id) }),
        ]),
      ).toEqual([true, true])
      expect(isTaskStopping(target.id)).toBe(false)
      expect(requireTask(target.id).activity_status).toBe("inactive")
      for (const row of rows) {
        const outcome = await row.execution
        expect(outcome.kind).toBe("rejected")
        if (outcome.kind === "rejected") expect(outcome.error).toBeInstanceOf(PermissionAuthority.RejectedError)
        const facts = Database.use((db) => readPermissionRequestFacts(db, row.request.id))!
        expect(facts.rows.map((item) => item.event_type)).toEqual(["requested", "cancelled"])
        expect(facts.authority).toMatchObject({
          decision_slot: row.request.id,
          actor_id: "system",
          reason: origin(target.id).reason,
        })
      }
      const interactions = await EngineService.listTaskInteractions(target.id)
      expect(interactions.map((item) => ({ externalID: item.externalID, status: item.status, response: item.response }))
        .sort((a, b) => a.externalID.localeCompare(b.externalID))).toEqual(
        rows.map((row) => ({
          externalID: row.request.id,
          status: "rejected" as const,
          response: {
            decision: "deny",
            termination: {
              status: "cancelled",
              ledgerEventID: Database.use((db) => readPermissionRequestFacts(db, row.request.id))!.authority!.id,
              reason: origin(target.id).reason,
            },
          },
        })).sort((a, b) => a.externalID.localeCompare(b.externalID)),
      )
      const settledWave = Database.use((db) => latestSettledTaskStopWaveInTransaction(db, target.id))
      expect(settledWave?.settledEventID).toBeTruthy()
      const late = await PermissionAuthority.reply({
        requestID: rows[0]!.request.id,
        decision: "allow_once",
        actorID: "late-operator",
      })
      expect(late).toMatchObject({
        decision: "deny",
        eventID: Database.use((db) => readPermissionRequestFacts(db, rows[0]!.request.id))!.authority!.id,
      })
      await PermissionAuthority.reply({
        requestID: peerPending.request.id,
        decision: "allow_once",
        actorID: "peer-operator",
      })
      expect(await peerPending.execution).toEqual({ kind: "delivered", result: { delivered: 100 } })
    },
  })
}, 60000)

test("a failed permission cancellation remains stopping and converges through the production retry", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      EngineInteraction.subscribe()
      const target = await task("Retry the canonical permission cancellation")
      const row = await pending(target.root.id, 300)
      Database.Client().$client.exec(`CREATE TEMP TRIGGER task_permission_cancel_cut BEFORE INSERT ON permission_ledger
      WHEN NEW.request_id = '${row.request.id}' AND NEW.event_type = 'cancelled'
      BEGIN SELECT RAISE(ABORT, 'TASK_PERMISSION_CANCEL_COMMIT_CUT'); END`)
      try {
        await expect(EngineService.cancelTask(target.id, { origin: origin(target.id) })).rejects.toMatchObject({
          code: "SQLITE_CONSTRAINT_TRIGGER",
          message: "TASK_PERMISSION_CANCEL_COMMIT_CUT",
        })
        expect(isTaskStopping(target.id)).toBe(true)
      } finally {
        Database.Client().$client.exec("DROP TRIGGER task_permission_cancel_cut")
      }
      expect(await EngineService.reconcilePendingTaskCancellation(target.id)).toBe(true)
      expect(isTaskStopping(target.id)).toBe(false)
      expect(requireTask(target.id).activity_status).toBe("inactive")
      expect((await row.execution).kind).toBe("rejected")
      expect(
        Database.use((db) => readPermissionRequestFacts(db, row.request.id))!.rows.map((item) => item.event_type),
      ).toEqual(["requested", "cancelled"])
    },
  })
}, 30000)
