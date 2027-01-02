import type { z } from "zod"
import { createRightSidebarConversationSession } from "@/chat/session"
import { AutomationCreated, AutomationView } from "@/server/routes/global-automations"
import { InstanceBootstrap } from "@/project/initialization"
import { EngineConfig } from "@/engine/config"
import { afterEach, expect, spyOn, test } from "bun:test"
import { Hono } from "hono"
import { Instance } from "../src/project/instance"
import { AutomationService, type AutomationTarget } from "../src/scheduler/automation-service"
import { AutomationProjectTargetTable, AutomationRunTable } from "../src/scheduler/automation.sql"
import { latestAutomationDefinitionInTransaction } from "../src/scheduler/automation-projection"
import { GlobalRoutes } from "../src/server/routes/global"
import { serverErrorResponse } from "../src/server/error-handler"
import { Session } from "../src/session"
import { listWorkLedger } from "../src/work-ledger/projection"
import { Database, eq } from "../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

const futureRecurrence = "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY"
const definition = (name: string, target: AutomationTarget) => ({
  name,
  target,
  recurrence: futureRecurrence,
  prompt: name,
})
const register = (directory: string) => Instance.provide({ directory, fn: () => Instance.project.id })
function latestMembership(id: string) {
  return Database.use((db) => {
    const revision = latestAutomationDefinitionInTransaction(db, id)!
    const projects = db
      .select()
      .from(AutomationProjectTargetTable)
      .where(eq(AutomationProjectTargetTable.automation_revision_id, revision.id))
      .orderBy(AutomationProjectTargetTable.position)
      .all()
      .map((row) => row.project_id)
    return { revisionID: revision.id, projects }
  })
}

test("real HTTP scope edits project the exact physical revision and survive database reopen", async () => {
  await using first = await memoryProject("target-revision-http-first")
  await using second = await memoryProject("target-revision-http-second")
  const firstID = await register(first.path)
  const secondID = await register(second.path)
  const session = await Instance.provide({
    directory: first.path,
    fn: () => createRightSidebarConversationSession("chat", { title: "First project conversation" }),
  })
  const otherSession = await Instance.provide({
    directory: second.path,
    fn: () => createRightSidebarConversationSession("chat", { title: "Second project conversation" }),
  })
  const app = new Hono().onError(serverErrorResponse).route("/global", GlobalRoutes())
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => await Instance.provide({ directory: first.path, fn: () => app.fetch(request) }),
  })
  async function request<T>(schema: z.ZodType<T>, route: string, method = "GET", body?: unknown) {
    const response = await fetch(new URL(route, server.url), {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    })
    const value = await response.json()
    expect(response.status, `${method} ${route}: ${JSON.stringify(value)}`).toBe(method === "POST" ? 201 : 200)
    return schema.parse(value)
  }
  try {
    const created = await request(AutomationCreated, "/global/automations", "POST", definition("scope revision", { scope: "global" }))
    const route = `/global/automations/${created.id}`
    let current = await request(AutomationView, route, "PATCH", { expectedRevisionId: created.revisionId, status: "paused" })
    const stale = await fetch(new URL(`${route}/run`, server.url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestID: "reviewed-before-pause", expectedRevisionId: created.revisionId }),
    })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({
      name: "AutomationRevisionConflictError",
      data: { automationID: created.id, expectedRevisionId: created.revisionId, currentRevisionId: current.revisionId },
    })
    for (const target of [
      { scope: "project", projectIds: [secondID, firstID] },
      { scope: "project", projectIds: [secondID] },
      { scope: "session", sessionId: session.id },
      { scope: "session", sessionId: otherSession.id },
      { scope: "project", projectIds: [firstID] },
      { scope: "global" },
      { scope: "project", projectIds: [firstID, secondID] },
    ] satisfies AutomationTarget[]) {
      const updated = await request(AutomationView, route, "PATCH", { expectedRevisionId: current.revisionId, target })
      const renamed = await request(AutomationView, route, "PATCH", { expectedRevisionId: updated.revisionId, name: `scope ${target.scope}` })
      current = renamed
      const list = await request(AutomationView.array(), "/global/automations")
      const listed = list.find((item) => item.id === created.id)
      if (!listed) throw new Error("Expected the created automation")
      expect({
        updated: updated.target,
        renamed: renamed.target,
        listed: listed.target,
      }).toEqual({ updated: target, renamed: target, listed: target })
      const targetInfo = target.scope === "session"
        ? [session, otherSession].find((item) => item.id === target.sessionId)
        : undefined
      const targetSession = targetInfo ? { id: targetInfo.id, title: targetInfo.title, directory: targetInfo.directory } : null
      expect([updated.targetSession, renamed.targetSession, listed.targetSession]).toEqual([targetSession, targetSession, targetSession])
      if (targetInfo?.id === otherSession.id) {
        const title = "Updated second project conversation"
        await Instance.provide({ directory: second.path, fn: () => Session.setTitle({ sessionID: otherSession.id, title }) })
        const changed = (await request(AutomationView.array(), "/global/automations")).find((item) => item.id === created.id)
        expect(changed).toMatchObject({
          revisionId: renamed.revisionId, target, targetSession: { id: otherSession.id, title, directory: otherSession.directory },
        })
        const removed = await Instance.provide({
          directory: second.path,
          fn: () => Database.immediateTransaction((db) => Session.deleteExactTreeInProject(db, {
            sessionID: otherSession.id, projectID: secondID, expectedSessionIDs: [otherSession.id],
          })),
        })
        expect(removed).toBe(1)
        const missing = (await request(AutomationView.array(), "/global/automations")).find((item) => item.id === created.id)
        expect(missing).toMatchObject({ revisionId: renamed.revisionId, target, targetSession: null })
      }
      expect(latestMembership(created.id).projects).toEqual(target.scope === "project" ? target.projectIds : [])
    }
    await Instance.disposeAll()
    await Database.awaitEffectIdle(20_000)
    Database.close()
    const reopened = await request(AutomationView.array(), "/global/automations")
    expect(reopened.find((item) => item.id === created.id)).toMatchObject({
      target: { scope: "project", projectIds: [firstID, secondID] },
      targetSession: null,
      status: "paused",
    })
  } finally {
    await server.stop(true)
  }
}, 60_000)

test("retargeted manual and due runs bind exact revision members and retain historical run targets", async () => {
  await using first = await memoryProject("target-revision-run-first")
  await using second = await memoryProject("target-revision-run-second")
  const firstID = await register(first.path)
  const secondID = await register(second.path)
  await Instance.provide({
    directory: first.path,
    fn: async () => {
      const observed: Array<{ directory: string; projectID: string; sessionID: string }> = []
      using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
        const session = await Session.get(input.sessionID!)
        observed.push({ directory: session.directory, projectID: session.projectID, sessionID: session.id })
        return {
          sessionID: session.id,
          messageID: input.messageID!,
          activation: Promise.resolve({ owner: new AbortController().signal }),
          completion: Promise.resolve({ ok: true as const }),
        }
      })
      const created = await AutomationService.create(
        definition("manual exact members", { scope: "project", projectIds: [firstID] }),
      )
      await AutomationService.update({ id: created.id, expectedRevisionId: AutomationService.list().find((row) => row.id === created.id)!.revisionId, status: "paused" })
      const reviewed = latestMembership(created.id).revisionID
      const originalRun = await AutomationService.runNow(created.id, "first-delivery")
      expect(originalRun.map((row) => row.targetProjectId)).toEqual([firstID])
      const resultSessionID = originalRun[0]!.session!.id
      expect(await Session.get(resultSessionID)).toMatchObject({
        id: resultSessionID, projectID: firstID, directory: first.path, title: "manual exact members",
        metadata: { conversation: { surface: "right-sidebar", experience: "work" } },
      })
      expect((await listWorkLedger({ directory: first.path, search: "manual exact members" })).rows).toEqual([
        expect.objectContaining({ kind: "chat", experience: "work", sessionID: resultSessionID }),
      ])
      using _capacity = AutomationService.TestHooks.installExecutionCapacity(1)
      const release = await AutomationService.TestHooks.acquireExecutionPermit()
      const queued = AutomationService.runNow(created.id, "waiting-for-capacity")
      try {
        await AutomationService.update({
          id: created.id, expectedRevisionId: reviewed,
          target: { scope: "project", projectIds: [secondID, firstID] }, prompt: "new assignment",
        })
      } finally {
        release()
      }
      const revision = latestMembership(created.id)
      await expect(queued).rejects.toMatchObject({
        name: "AutomationRevisionConflictError",
        data: { automationID: created.id, expectedRevisionId: reviewed, currentRevisionId: revision.revisionID },
      })
      expect(await AutomationService.runNow(created.id, "first-delivery", undefined, reviewed)).toEqual(originalRun)
      const runs = await AutomationService.runNow(created.id)
      expect(runs.map((row) => row.targetProjectId).sort()).toEqual([firstID, secondID].sort())
      expect(runs.map((row) => row.outcome)).toEqual(["succeeded", "succeeded"])
      for (const run of runs) {
        const targetProjectID = run.targetProjectId
        if (!targetProjectID) throw new Error("Project-target fixture requires an exact target Project ID")
        const row = Database.use(
          (db) => db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, run.id)).get()!,
        )
        const actual = observed.find((item) => item.sessionID === run.session?.id)!
        expect({
          revisionID: row.automation_revision_id,
          projectID: actual.projectID,
          directory: actual.directory,
        }).toEqual({
          revisionID: revision.revisionID,
          projectID: targetProjectID,
          directory: targetProjectID === firstID ? first.path : second.path,
        })
      }
      expect(AutomationService.listRuns(created.id).find((row) => row.id === originalRun[0].id)?.targetProjectId).toBe(
        firstID,
      )
      const due = Math.floor(Date.now() / 1_000) * 1_000 + 60_000
      const stamp = new Date(due)
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}Z$/, "Z")
      const scheduled = await AutomationService.create(definition("due retarget", { scope: "global" }))
      await AutomationService.update({
        id: scheduled.id, expectedRevisionId: AutomationService.list().find((row) => row.id === scheduled.id)!.revisionId,
        target: { scope: "project", projectIds: [secondID] },
        recurrence: `DTSTART:${stamp}\nRRULE:FREQ=DAILY;COUNT=1`,
      })
      const scheduledRevision = latestMembership(scheduled.id)
      using _clock = spyOn(Date, "now").mockImplementation(() => due + 5)
      await AutomationService.TestHooks.runDueWithSignal(new AbortController().signal)
      expect(
        AutomationService.listRuns(scheduled.id).map((row) => ({
          projectID: row.targetProjectId,
          outcome: row.outcome,
        })),
      ).toEqual([{ projectID: secondID, outcome: "succeeded" }])
      expect(
        AutomationService.listFireHistory(scheduled.id).map((row) => ({
          state: row.state,
          revisionID: row.automationRevisionId,
        })),
      ).toEqual([
        { state: "succeeded", revisionID: scheduledRevision.revisionID },
      ])
    },
  })
}, 60_000)

test("retargeted retry reopens its exact Fire after database restart with independent parallel definitions", async () => {
  await using first = await memoryProject("target-revision-retry-first")
  await using second = await memoryProject("target-revision-retry-second")
  const firstID = await register(first.path)
  const secondID = await register(second.path)
  const prepared = await Instance.provide({
    directory: first.path,
    fn: async () => {
      const original = await AutomationService.create(
        definition("retry target", { scope: "project", projectIds: [firstID] }),
      )
      await AutomationService.update({
        id: original.id, expectedRevisionId: AutomationService.list().find((row) => row.id === original.id)!.revisionId,
        status: "paused",
        target: { scope: "project", projectIds: [secondID] },
      })
      const peer = await AutomationService.create(definition("parallel target", { scope: "global" }))
      await AutomationService.update({
        id: peer.id, expectedRevisionId: AutomationService.list().find((row) => row.id === peer.id)!.revisionId,
        status: "paused",
        target: { scope: "project", projectIds: [firstID] },
      })
      using _failure = AutomationService.TestHooks.installBeforeRunReservation(() => {
        throw new Error("target revision retry boundary")
      })
      await expect(AutomationService.runNow(original.id)).rejects.toThrow("target revision retry boundary")
      const retry = AutomationService.listFireHistory(original.id).find((row) => row.origin === "manual_api")!
      expect(retry).toMatchObject({
        state: "retry_wait",
        attemptCount: 1,
        automationRevisionId: latestMembership(original.id).revisionID,
      })
      return { original, peer, retry, revisionID: latestMembership(original.id).revisionID }
    },
  })
  await Instance.disposeAll()
  await Database.awaitEffectIdle(20_000)
  Database.close()
  await Instance.provide({
    directory: first.path,
    fn: async () => {
      const observed: Array<{ projectID: string; directory: string; sessionID: string }> = []
      using _wake = AutomationService.TestHooks.installWakeExecutor(async (input) => {
        const session = await Session.get(input.sessionID!)
        observed.push({ projectID: session.projectID, directory: session.directory, sessionID: session.id })
        return {
          sessionID: session.id,
          messageID: input.messageID!,
          activation: Promise.resolve({ owner: new AbortController().signal }),
          completion: Promise.resolve({ ok: true as const }),
        }
      })
      using _clock = spyOn(Date, "now").mockImplementation(() => prepared.retry.retryAt!)
      const owner = `target-revision:${prepared.retry.fireId}`
      const claimed = AutomationService.TestHooks.claim(
        prepared.original.id,
        owner,
        prepared.retry.retryAt!,
        false,
        prepared.retry.fireId,
      )!
      expect({ revisionID: claimed.revision_id, pendingFire: claimed.pending_fire_id }).toEqual({
        revisionID: prepared.revisionID,
        pendingFire: prepared.retry.fireId,
      })
      await Promise.all([
        AutomationService.TestHooks.executeClaimedOccurrence({ job: claimed, owner, now: prepared.retry.retryAt! }),
        AutomationService.runNow(prepared.peer.id),
      ])
      const retried = AutomationService.listFireHistory(prepared.original.id).find(
        (row) => row.fireId === prepared.retry.fireId,
      )!
      expect({
        state: retried.state,
        attempts: retried.attemptCount,
        revisionID: retried.automationRevisionId,
        targets: retried.runs.map((row) => row.targetProjectId),
      }).toEqual({ state: "succeeded", attempts: 2, revisionID: prepared.revisionID, targets: [secondID] })
      expect(AutomationService.listRuns(prepared.peer.id).map((row) => row.targetProjectId)).toEqual([firstID])
      expect(
        observed
          .map(({ projectID, directory }) => ({ projectID, directory }))
          .sort((a, b) => a.projectID.localeCompare(b.projectID)),
      ).toEqual(
        [
          { projectID: firstID, directory: first.path },
          { projectID: secondID, directory: second.path },
        ].sort((a, b) => a.projectID.localeCompare(b.projectID)),
      )
    },
  })
}, 60_000)

test("a delegated reply and a stalled preparation settle independently in one fire", async () => {
  await using first = await memoryProject("delegated")
  await using second = await memoryProject("stalled")
  // Start both Projects before timing the delegated wake. A cold Project
  // bootstrap can exceed this test’s short admission window on its own.
  const ready = (directory: string) => Instance.provide({ directory, init: InstanceBootstrap, fn: () => Instance.project.id })
  const left = await ready(first.path)
  const right = await ready(second.path)
  await Instance.provide({ directory: first.path, fn: async () => {
    using config = spyOn(EngineConfig, "getGlobal").mockResolvedValue({
      ...EngineConfig.defaults, activity: { ...EngineConfig.defaults.activity, execution_progress_idle_ms: 1500 },
    })
    const job = await AutomationService.create(definition("independent timers", { scope: "project", projectIds: [left, right] }))
    const completion = Promise.withResolvers<{ ok: true }>()
    let timeout: unknown
    using wake = AutomationService.TestHooks.installWakeExecutor(async input => {
      const session = await Session.get(input.sessionID!)
      if (session.projectID === right) {
        const signal = input.signal!
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }))
        timeout = signal.reason
        completion.resolve({ ok: true })
        throw timeout
      }
      return { sessionID: session.id, messageID: input.messageID!,
        activation: Promise.resolve({ owner: new AbortController().signal }), completion: completion.promise }
    })
    const runs = await AutomationService.runNow(job.id)
    expect(timeout).toMatchObject({ name: "SchedulerExecutionInactivityError", phase: "wake admission" })
    expect(new Set(runs.map(run => run.fireId)).size).toBe(1)
    expect(Object.fromEntries(runs.map(run => [run.targetProjectId, run.outcome])))
      .toEqual({ [left]: "succeeded", [right]: "retry_wait" })
  } })
}, 30_000)
