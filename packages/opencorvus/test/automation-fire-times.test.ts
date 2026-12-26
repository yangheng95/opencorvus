import { afterEach, expect, test } from "bun:test"
import { Hono } from "hono"
import { Instance } from "@/project/instance"
import { AutomationService } from "@/scheduler/automation-service"
import {
  AutomationFireAttemptTable, AutomationFireAttemptReceiptTable, AutomationFireTable,
  AutomationRunTable, AutomationRunReceiptTable, AutomationTable,
} from "@/scheduler/automation.sql"
import {
  currentAutomationFrontiersInTransaction, projectAutomationFrontierInTransaction,
  projectAutomationInTransaction,
} from "@/scheduler/automation-projection"
import { GlobalRoutes } from "@/server/routes/global"
import { serverErrorResponse } from "@/server/error-handler"
import { Database, eq } from "@/storage/db"
import { Session } from "@/session"
import { ScheduleTool } from "@/tool/schedule"
import { Tool } from "@/tool/tool"
import {
  clearAutomationFireFrontierInTransaction, ensureScheduledAutomationFireFrontierInTransaction,
  restoreScheduledAutomationFireFrontierInTransaction,
} from "@/scheduler/automation-fire-frontier"
import { Identifier } from "@/id/id"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

async function createFuture() {
  return AutomationService.create({ name: "Future receipt review",
    target: { scope: "project", projectIds: [Instance.project.id] },
    recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY", prompt: "Read current receipt facts" })
}

test("future Fire history exposes creation and a nullable execution start through HTTP and the Tool", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const definition = await createFuture()
    const fire = Database.use((db) => db.select().from(AutomationFireTable)
      .where(eq(AutomationFireTable.automation_revision_id, definition.revisionId)).get()!)
    const expected = { fireId: fire.id, createdAt: fire.time_created, startedAt: null,
      completedAt: null, state: "scheduled", attemptCount: 0, scheduledDueAt: Date.UTC(2099, 0, 1), runs: [] }
    expect(AutomationService.listFireHistory(definition.id)).toMatchObject([expected])
    const app = new Hono().onError(serverErrorResponse).route("/global", GlobalRoutes())
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0,
      fetch: async (request) => await Instance.provide({ directory: project.path, fn: () => app.fetch(request) }) })
    try {
      const response = await fetch(new URL(`/global/automations/${definition.id}/fires`, server.url))
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject([expected])
    } finally { await server.stop(true) }
    const session = await Session.create({ kind: "assistant", title: "Read future Fire" })
    const tool = await ScheduleTool.init()
    const context: Tool.Context = {
      sessionID: session.id, messageID: Identifier.ascending("message"), callID: "read-future-fire",
      agent: "work", messages: [], abort: new AbortController().signal,
      executionSurface: Tool.executionSurface([ScheduleTool.id], []),
      extra: { toolPartID: Identifier.ascending("part") }, metadata() {},
    }
    expect(JSON.parse((await tool.execute({ action: "history", automationId: definition.id }, context)).output))
      .toMatchObject({ fires: [expected] })
  } })
})

test("real pre-reservation failure and retry retain the first execution across both frontier readers", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const definition = await createFuture()
    {
      using failure = AutomationService.TestHooks.installBeforeRunReservation(() => {
        throw new Error("Receipt target preparation requires retry")
      })
      await expect(AutomationService.runNow(definition.id)).rejects.toThrow("Receipt target preparation requires retry")
    }
    const manual = AutomationService.listFireHistory(definition.id).find((fire) => fire.origin === "manual_api")!
    const attempts = () => Database.use((db) => db.select().from(AutomationFireAttemptTable)
      .where(eq(AutomationFireAttemptTable.fire_id, manual.fireId)).all())
    const first = attempts()[0]!
    expect(manual).toMatchObject({ state: "retry_wait", startedAt: first.time_created,
      attemptCount: 1, runs: [], error: "Receipt target preparation requires retry" })
    const projected = () => Database.use((db) => {
      const row = db.select().from(AutomationTable).where(eq(AutomationTable.id, definition.revisionId)).get()!
      const readers = [projectAutomationInTransaction(db, row), projectAutomationFrontierInTransaction(db, row),
        currentAutomationFrontiersInTransaction(db).find((item) => item.id === definition.id)!]
      return readers.map((item) => ({ lastRun: item.last_run, nextRun: item.next_run,
        failures: item.failure_count, pendingFire: item.pending_fire_id }))
    })
    expect(projected()).toEqual(Array(3).fill({ lastRun: first.time_created,
      nextRun: manual.retryAt, failures: 1, pendingFire: manual.fireId }))
    const retryTime = manual.retryAt!
    const claim = AutomationService.TestHooks.claim(definition.id, "receipt-retry-owner", retryTime, false, manual.fireId)!
    expect(claim).toMatchObject({ id: definition.id, pending_fire_id: manual.fireId, last_run: first.time_created })
    expect(AutomationService.listFireHistory(definition.id).find((fire) => fire.fireId === manual.fireId))
      .toMatchObject({ state: "running", attemptCount: 2, startedAt: first.time_created })
    const second = attempts().find((attempt) => attempt.ordinal === 2)!
    // These canonical target facts exercise the shared reducer locally. Real Provider
    // execution and page history are qualified separately in the visible browser.
    Database.immediateTransaction((db) => {
      clearAutomationFireFrontierInTransaction(db, definition.id)
      db.insert(AutomationFireAttemptReceiptTable).values({ attempt_id: second.id,
        outcome: "reserved", time_created: retryTime + 1 }).run()
      for (const [id, offset] of [["north-target", 2], ["south-target", 5]] as const) {
        db.insert(AutomationRunTable).values({ id, automation_revision_id: definition.revisionId,
          fire_id: manual.fireId, started_at: retryTime + offset }).run()
        db.insert(AutomationRunReceiptTable).values({ id: `receipt-${id}`, run_id: id, outcome: "succeeded",
          time_created: retryTime + offset + 10 }).run()
      }
      restoreScheduledAutomationFireFrontierInTransaction(db,
        db.select().from(AutomationTable).where(eq(AutomationTable.id, definition.revisionId)).get()!)
    })
    const settled = AutomationService.listFireHistory(definition.id).find((fire) => fire.fireId === manual.fireId)!
    expect(settled).toMatchObject({ state: "succeeded", attemptCount: 2, startedAt: first.time_created,
      completedAt: retryTime + 15, runs: [{ startedAt: retryTime + 2 }, { startedAt: retryTime + 5 }] })
    expect(projected().map(({ lastRun, failures, pendingFire }) => ({ lastRun, failures, pendingFire })))
      .toEqual(Array(3).fill({ lastRun: first.time_created, failures: 0, pendingFire: null }))
  } })
})

test("Run facts independently establish the earliest execution time and retain target timestamps", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const definition = await createFuture()
    const fire = AutomationService.listFireHistory(definition.id)[0]!
    Database.immediateTransaction((db) => {
      clearAutomationFireFrontierInTransaction(db, definition.id)
      for (const [id, offset] of [["first-receipt", 20], ["second-receipt", 40]] as const) {
        db.insert(AutomationRunTable).values({ id, automation_revision_id: definition.revisionId,
          fire_id: fire.fireId, started_at: fire.scheduledDueAt + offset }).run()
        db.insert(AutomationRunReceiptTable).values({ id: `receipt-${id}`, run_id: id, outcome: "succeeded",
          time_created: fire.scheduledDueAt + offset + 10 }).run()
      }
      ensureScheduledAutomationFireFrontierInTransaction(db,
        db.select().from(AutomationTable).where(eq(AutomationTable.id, definition.revisionId)).get()!,
        Date.UTC(2099, 0, 2), fire.scheduledDueAt + 50)
    })
    expect(AutomationService.listFireHistory(definition.id).find((item) => item.fireId === fire.fireId)).toMatchObject({
      createdAt: fire.createdAt, startedAt: fire.scheduledDueAt + 20, completedAt: fire.scheduledDueAt + 50,
      state: "succeeded", attemptCount: 0,
      runs: [{ startedAt: fire.scheduledDueAt + 20 }, { startedAt: fire.scheduledDueAt + 40 }],
    })
  } })
})
