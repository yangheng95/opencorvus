import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createRightSidebarConversationSession } from "@/chat/session"
import { ConfigPaths } from "@/config/paths"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Event } from "@/engine/model"
import { EngineProtocol } from "@/engine/protocol"
import { settledTaskStopProjection } from "@/engine/cancellation-projection"
import { recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { requireTask } from "@/engine/store"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { isTaskStopping, latestSettledTaskStopWaveInTransaction, latestTaskIngressFrontierInTransaction } from "@/engine/task-stop-fence"
import { Identifier } from "@/id/id"
import { closeMissionExecutionOperation, currentMissionExecutionClosure } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Instance, reenterActiveInstance, runOutsideInstanceContext } from "@/project/instance"
import { provideInitializedProjectExecution, runWithIndependentProjectIdentity } from "@/project/independent-project-owner"
import { ProtocolStore, type ProtocolEventView } from "@/protocol/store"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { publishSessionStatus } from "@/session/status-publication"
import { Database } from "@/storage/db"
import { EngineService } from "@/task-api"
import { withTimeout } from "@/util/await-with-timeout"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function unavailableModel(directory: string) {
  const file = ConfigPaths.projectFile(directory)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ model: "stop-unavailable/model" }))
}

function stop(directory: string, route: string, body?: object) {
  return retentionRequest(directory, route, "POST", body)
}

function retentionRequest(directory: string, route: string, method = "GET", body?: object) {
  return runOutsideInstanceContext(() => Server.App().request(route, {
    method, headers: { "x-opencorvus-directory": directory, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }))
}

async function ownedInput(session: Session.Info) {
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user", agent: "work",
    time: { created: Date.now() }, model: { providerID: "test", modelID: "original" },
  })
  const owner = SessionPromptState.start(session.id, session.directory)
  if (!owner) throw new Error("Expected the original Prompt owner")
  SessionStatus.beginExecutionOccurrence(session.id, input.id, owner)
  await publishSessionStatus(session, { type: "streaming" }, { inputMessageID: input.id, promptGenerationOwner: owner })
  let finished: Promise<boolean> | undefined
  owner.addEventListener("abort", () => {
    finished = SessionPromptState.finish(session.id, owner, session.directory, owner.reason)
  }, { once: true })
  return { input, owner, finished: () => finished }
}

async function openedTask(mission?: { id: string; missionID: string }) {
  const root = await Session.create({ kind: "root", title: "Original stop root" })
  const id = Identifier.ascending("task")
  const now = Date.now()
  Database.immediateTransaction(db => {
    db.insert(EngineTaskTable).values({
      id, project_id: Instance.project.id, session_id: root.id, source: mission ? "mission" : "test",
      product_pillar: "work", title: "Original stop task", request: "Stop the original occurrence", time_created: now,
      metadata: mission ? { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } } : { actor: "user" },
    }).run()
    acceptTaskRootIngressInTransaction(db, {
      taskID: id,
      executionEpoch: 1,
      source: "task",
      sourceID: id,
      semanticTurnLimit: 10,
      activationLimit: 20,
      now,
    })
  })
  return { id, root }
}

const provenance = { surface: "api", reason: "Operator stopped the original execution" } as const
const origin = (id: string) => ({
  actor: "user" as const, source: "task.cancel" as const, requestID: `stop:${id}`, ...provenance,
})

for (const target of ["task", "session"] as const) {
  test(`persisted ${target} deletion settles the original Task cancellation and returns its deletion receipt`, async () => {
    await using project = await memoryProject(`retention-owner-${target}`)
    const task = await Instance.provideProjectIdentity({ directory: project.path, fn: () => openedTask() })
    await unavailableModel(project.path)
    await Instance.disposeAll()
    const route = target === "task" ? `/task/${task.id}` : `/session/${task.root.id}?deleteTasks=true`
    const response = await retentionRequest(project.path, route, "DELETE", target === "task" ? provenance : undefined)
    const body = await response.json()
    expect(response.status).toBe(200)
    if (target === "task") expect(body).toEqual({
      taskID: task.id, committed: true, outcome: "deleted",
      disposition: "tombstoned", auditGraphRetained: true, browserPreviewEvidenceRetained: false,
    })
    else expect(body).toMatchObject({ status: "tombstoned", sessionID: task.root.id })
    const accepted = ProtocolStore.latestTaskEvent(task.id, "task.stop.requested")
    expect(accepted).toMatchObject({
      source: target === "task" ? "task.delete" : "session.delete",
      payload: { reason: target === "task" ? provenance.reason : "Session deletion requested" },
    })
    expect(ProtocolStore.latestTaskEvent(task.id, "task.stop.settled")).toMatchObject({
      causationID: accepted!.id,
    })
    const replay = await retentionRequest(project.path, route, "DELETE", target === "task" ? provenance : undefined)
    expect({ status: replay.status, body: await replay.json() }).toMatchObject({ status: 200, body })
  }, 60_000)
}

test("retained Mission deletion leaves live Mission and Session rows on the first page across the real readers", async () => {
  await using project = await memoryProject("retention-owner-mission")
  await using sibling = await memoryProject("retention-owner-other")
  const create = (directory: string, missionID: string, title: string) =>
    Instance.provideProjectIdentity({ directory, fn: () => ensureMissionSession({
      missionID, initialTitle: title, defaultCwd: directory, productPillar: "work", heldExpertSquadIDs: ["base"],
    }) })
  const live = await create(project.path, "paging-live-mission", "Retention page keep")
  const retired = await create(project.path, "paging-retired-mission", "Retention page retire")
  const other = await create(sibling.path, "paging-other-mission", "Other Project Mission")
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const deleted = await retentionRequest(project.path, `/mission/${retired.missionID}`, "DELETE", provenance)
  expect({ status: deleted.status, body: await deleted.json() }).toEqual({ status: 200, body: true })
  expect(ProtocolStore.latestSessionEvent(retired.id, "session.deleted")?.aggregateID).toBe(retired.id)
  const page = "limit=1&search=Retention%20page"
  const [missions, sessions, ledger, otherProject] = await Promise.all([
    retentionRequest(project.path, `/mission?${page}`),
    retentionRequest(project.path, `/session?${page}`),
    retentionRequest(project.path, `/work-ledger?${page}`),
    retentionRequest(sibling.path, "/mission?search=Other%20Project%20Mission"),
  ])
  expect(await missions.json()).toMatchObject([{ missionID: live.missionID, sessionID: live.id }])
  expect(await sessions.json()).toMatchObject([{ id: live.id, title: live.title }])
  expect(await ledger.json()).toMatchObject({ rows: [{ kind: "mission", sessionID: live.id }], nextCursor: null })
  expect(await otherProject.json()).toMatchObject([{ missionID: other.missionID, sessionID: other.id }])
}, 60_000)

for (const kind of ["chat", "work", "session"] as const) {
  test(`${kind} Stop cancels the exact original input through full Server middleware with an unavailable model`, async () => {
    await using project = await memoryProject(`stop-${kind}`)
    const session = await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
      kind === "session" ? Session.create({ kind: "assistant", title: "Ordinary stop" }) : createRightSidebarConversationSession(kind),
    })
    await unavailableModel(project.path)
    await Instance.disposeAll()
    const owned = await Instance.provideProjectIdentity({ directory: project.path, fn: () => ownedInput(session) })
    try {
      const route = kind === "session" ? `/session/${session.id}/abort` : `/coding/${kind}/session/${session.id}/abort`
      const occurrence = kind === "session" ? undefined : { stopKind: "foreground", expectedInputMessageID: owned.input.id }
      const response = await stop(project.path, route, occurrence)
      expect({ status: response.status, body: await response.json(), ownerAborted: owned.owner.aborted }).toEqual({
        status: 200, body: true, ownerAborted: true,
      })
      await owned.finished()
      const fact = await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
        ProtocolStore.latestSessionOccurrenceEvent(session.id, SessionStatus.Event.Status.type, owned.input.id),
      })
      expect(fact?.payload).toMatchObject({ inputMessageID: owned.input.id, status: { type: "terminal", reason: "aborted" } })
      const replay = await stop(project.path, route, occurrence)
      expect({ status: replay.status, body: await replay.json() }).toEqual({ status: 200, body: kind === "session" })
    } finally {
      await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
        SessionPromptState.finish(session.id, owned.owner, session.directory, owned.owner.reason),
      })
    }
  }, 60_000)
}

test("Task Stop returns its canonical cancellation receipt with unavailable Project models", async () => {
  await using project = await memoryProject("stop-task")
  const task = await Instance.provideProjectIdentity({ directory: project.path, fn: () => openedTask() })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const response = await stop(project.path, `/task/${task.id}/cancel`, provenance)
  expect({ status: response.status, body: await response.json() }).toMatchObject({
    status: 202, body: { source: "task.cancel", actor: "user", surface: "api", reason: provenance.reason },
  })
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    await EngineService.cancelTask(task.id, { origin: origin(task.id) })
    const settled = settledTaskStopProjection(task.id)
    expect(settled).toMatchObject({ status: "stopped", reason: provenance.reason })
    expect(requireTask(task.id).activity_status).toBe("inactive")
  } })
}, 60_000)

test("Task detached cancellation owns an independent cleanup lease with unavailable models", async () => {
  await using project = await memoryProject("stop-detached")
  const task = await Instance.provideProjectIdentity({ directory: project.path, fn: () => openedTask() })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const receipt = await EngineService.requestTaskCancellation(task.id, { origin: origin(task.id) })
    expect(receipt).toMatchObject({
      requestID: origin(task.id).requestID, reason: provenance.reason,
    })
    expect(["cancelling", "stopped"]).toContain(receipt.status)
    await EngineService.cancelTask(task.id, { origin: origin(task.id) })
    expect(settledTaskStopProjection(task.id)).toMatchObject({
      status: "stopped", requestID: origin(task.id).requestID, reason: provenance.reason,
    })
  } })
}, 60_000)

test("a stopped Mission task notifies its live owner with the committed settlement", async () => {
  await using project = await memoryProject("stop-notification")
  await Instance.provideProjectIdentity({
    directory: project.path,
    fn: async () => {
      const mission = await ensureMissionSession({
        missionID: "stop-receipt", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
      })
      const task = await openedTask(mission)
      await EngineService.cancelTask(task.id, { origin: origin(task.id) })
      const settled = ProtocolStore.latestTaskEvent(task.id, "task.stop.settled")!
      const notice = ProtocolStore.latestSessionEvent(mission.id, "scheduler.message")
      expect(notice).toMatchObject({
        aggregateID: mission.id, causationID: settled.id,
        payload: { message_kind: "notification", source_settlement_event_id: settled.id },
      })
    },
  })
}, 60_000)

test("sidebar stop binds the reviewed Mission and Task to their accepted work", async () => {
  await using project = await memoryProject("stop-reviewed-work")
  const { mission, task } = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const mission = await ensureMissionSession({
      missionID: "reviewed-stop", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    return { mission, task: await openedTask(mission) }
  } })
  const read = async (kind: "session" | "task", id: string) => {
    const response = await retentionRequest(project.path, `/work-ledger/selection/${kind}/${id}`)
    const row = await response.json()
    expect([response.status, row.kind, typeof row.stopRevision]).toEqual([
      200, kind === "session" ? "mission" : "task", "string",
    ])
    return { surface: "overlay.work_ledger", reason: "Stop reviewed work", expectedStopRevision: row.stopRevision }
  }
  const before = await read("session", mission.id)
  const child = await read("task", task.id)
  const missionRoute = `/mission/${mission.missionID}/abort`
  const taskRoute = `/task/${task.id}/cancel`
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const messageID = Identifier.ascending("message")
    await Session.persistMessage({
      info: {
        id: messageID, sessionID: task.root.id, role: "user", author: "user", agent: "work",
        time: { created: Date.now() }, model: { providerID: "test", modelID: "original" },
      },
      parts: [{ id: Identifier.ascending("part"), messageID, sessionID: task.root.id, type: "text", text: "Next delivery" }],
    })
    Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
      taskID: task.id, executionEpoch: 1, source: "message", sourceID: messageID,
      semanticTurnLimit: 10, activationLimit: 20, now: Date.now(),
    }))
  } })
  for (const [path, reviewed] of [[missionRoute, before], [taskRoute, child]] as const) {
    const stale = await stop(project.path, path, reviewed)
    expect({ status: stale.status, body: await stale.json() }).toMatchObject({
      status: 409, body: { name: "TaskCancellationIncompleteError" },
    })
  }
  const confirmed = await stop(project.path, missionRoute, await read("session", mission.id))
  expect({ status: confirmed.status, body: await confirmed.json() }).toEqual({ status: 200, body: true })
  expect(currentMissionExecutionClosure(mission.id)).toMatchObject({ state: "closed", source: "mission.abort" })
}, 60_000)

test("Mission Stop closes its actual child Task through full Server middleware with unavailable models", async () => {
  await using project = await memoryProject("stop-mission")
  const fixture = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const mission = await ensureMissionSession({ missionID: "stop-original-mission", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"] })
    return { mission, task: await openedTask(mission) }
  } })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const response = await stop(project.path, `/mission/${fixture.mission.missionID}/abort`, provenance)
  expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: true })
  expect(await Instance.provideProjectIdentity({ directory: project.path, fn: () => ({
    closure: currentMissionExecutionClosure(fixture.mission.id), task: requireTask(fixture.task.id).activity_status,
    stopSettled: Boolean(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, fixture.task.id)?.settledEventID)),
  }) })).toMatchObject({ closure: { state: "closed", source: "mission.abort", provenance: { reason: provenance.reason } }, task: "inactive", stopSettled: true })
}, 60_000)

test("cold host recovery settles the original accepted Task cancellation before model initialization", async () => {
  await using project = await memoryProject("stop-recovery-task")
  const fixture = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const task = await openedTask()
    const owner = SessionPromptState.start(task.root.id, task.root.directory)
    if (!owner) throw new Error("Expected original Task Prompt owner")
    let failure: unknown
    try {
      await EngineService.cancelTask(task.id, { origin: origin(task.id), promptSettleInactivityMs: 25 })
    } catch (error) {
      failure = error
    } finally {
      await SessionPromptState.finish(task.root.id, owner, task.root.directory, owner.reason)
    }
    expect(failure).toMatchObject({ name: "TaskCancellationIncompleteError" })
    expect(isTaskStopping(task.id)).toBe(true)
    return { task, request: ProtocolStore.latestTaskEvent(task.id, "task.stop.requested")! }
  } })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const recovery = await runOutsideInstanceContext(() => recoverStartedTaskExecutions({ scopeProjectWorktree: project.path }))
  expect(await Instance.provideProjectIdentity({ directory: project.path, fn: () => isTaskStopping(fixture.task.id) })).toBe(false)
  const terminal = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => ({
    activity: requireTask(fixture.task.id).activity_status,
    stop: Database.use((db) => latestSettledTaskStopWaveInTransaction(db, fixture.task.id)),
  }) })
  expect({ recovery, terminal }).toMatchObject({
    terminal: { activity: "inactive", stop: { requestEventID: fixture.request.id, settledEventID: expect.any(String) } },
  })
}, 60_000)

test("cold host recovery settles the original interrupted Mission close before model initialization", async () => {
  await using project = await memoryProject("stop-recovery-mission")
  const fixture = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const mission = await ensureMissionSession({ missionID: "stop-recover-original-mission", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"] })
    const task = await openedTask(mission)
    const interrupted = new Error("Original close request connection interrupted")
    const outcome = await closeMissionExecutionOperation({
      missionID: mission.missionID, sessionID: mission.id, source: "mission.abort", requestID: "original-mission-stop",
      provenance: { kind: "request", ...provenance }, signal: AbortSignal.abort(interrupted),
    }).then(value => ({ value }), error => ({ error }))
    expect(outcome).toEqual({ error: interrupted })
    expect(currentMissionExecutionClosure(mission.id)).toMatchObject({ state: "closing", requestID: "original-mission-stop" })
    return { mission, task }
  } })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  await runOutsideInstanceContext(() => recoverStartedTaskExecutions({ scopeProjectWorktree: project.path }))
  expect(await Instance.provideProjectIdentity({ directory: project.path, fn: () => ({
    closure: currentMissionExecutionClosure(fixture.mission.id), task: requireTask(fixture.task.id).activity_status,
    stopSettled: Boolean(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, fixture.task.id)?.settledEventID)),
  }) })).toMatchObject({ closure: { state: "closed", requestID: "original-mission-stop" }, task: "inactive", stopSettled: true })
}, 60_000)

test("accepted Task cancellation retains its cleanup owner after the HTTP request finishes", async () => {
  await using project = await memoryProject("stop-delayed-cleanup")
  const task = await Instance.provideProjectIdentity({ directory: project.path, fn: () => openedTask() })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const release = Promise.withResolvers<void>()
  const abortObserved = Promise.withResolvers<void>()
  let finished: Promise<boolean> | undefined
  const owner = await Instance.provideProjectIdentity({ directory: project.path, fn: () => {
    const owner = SessionPromptState.start(task.root.id, task.root.directory)
    if (!owner) throw new Error("Expected original Task Prompt owner")
    owner.addEventListener("abort", () => {
      abortObserved.resolve()
      finished = release.promise.then(() => runWithIndependentProjectIdentity({
        directory: project.path, fn: () => SessionPromptState.finish(task.root.id, owner, task.root.directory, owner.reason),
      }))
      void finished.catch(() => undefined)
    }, { once: true })
    return owner
  } })
  try {
    const response = await stop(project.path, `/task/${task.id}/cancel`, provenance)
    const accepted = await response.json()
    // Acceptance precedes physical settlement. Hold the owner until its exact cancellation arrives.
    await withTimeout(abortObserved.promise, 5_000, `Prompt cancellation for ${task.id}`)
    expect({ status: response.status, accepted, originalOwner: owner.aborted }).toMatchObject({
      status: 202, accepted: { status: "cancelling", reason: provenance.reason }, originalOwner: true,
    })
    release.resolve()
    await finished
    const deadline = Date.now() + 5_000
    let wave
    while (Date.now() < deadline) {
      wave = await runWithIndependentProjectIdentity({ directory: project.path, fn: () =>
        Database.use((db) => latestSettledTaskStopWaveInTransaction(db, task.id)),
      })
      if (wave?.settledEventID) break
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    expect(wave).toMatchObject({ requestEventID: accepted.requestEventID, settledEventID: expect.any(String) })
  } finally {
    release.resolve()
    await finished
    await runWithIndependentProjectIdentity({ directory: project.path, fn: () =>
      SessionPromptState.finish(task.root.id, owner, task.root.directory, owner.reason),
    })
  }
}, 60_000)

test("parallel Stop requests retain exact Task receipts across two Projects", async () => {
  await using first = await memoryProject("stop-parallel-first")
  await using second = await memoryProject("stop-parallel-second")
  const fixtures: Array<{ directory: string; task: Awaited<ReturnType<typeof openedTask>> }> = []
  for (const project of [first, second]) {
    const tasks = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => [await openedTask(), await openedTask()] })
    await unavailableModel(project.path)
    fixtures.push(...tasks.map(task => ({ directory: project.path, task })))
  }
  await Instance.disposeAll()
  await Promise.all(fixtures.map(async ({ directory, task }) => {
    // A 202 acknowledges the request. Settlement can commit on either side of that response.
    const settled = Promise.withResolvers<ProtocolEventView>()
    const unsubscribe = ProtocolStore.subscribeEvents(event => settled.resolve(event), {
      aggregate: "task", taskID: task.id, types: ["task.stop.settled"],
    })
    try {
      const response = await stop(directory, `/task/${task.id}/cancel`, { ...provenance, reason: task.id })
      expect(response.status).toBe(202)
      const accepted = await response.json()
      expect(accepted).toMatchObject({ reason: task.id, requestEventID: expect.any(String) })
      const event = await withTimeout(settled.promise, 5_000, `Stop settlement for ${task.id}`)
      expect(event).toMatchObject({ taskID: task.id, causationID: accepted.requestEventID })
      const wave = await runWithIndependentProjectIdentity({ directory, fn: () =>
        Database.use((db) => latestSettledTaskStopWaveInTransaction(db, task.id)),
      })
      expect(wave).toMatchObject({ requestEventID: accepted.requestEventID, settledEventID: event.id })
    } finally {
      unsubscribe()
    }
  }))
}, 60_000)

test("unavailable-model Stop keeps the canonical Mission Session authority error", async () => {
  await using project = await memoryProject("stop-authority")
  const mission = await Instance.provideProjectIdentity({ directory: project.path, fn: () => ensureMissionSession({
    missionID: "stop-authority-mission", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
  }) })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const response = await stop(project.path, `/session/${mission.id}/abort`)
  expect({ status: response.status, body: await response.json() }).toMatchObject({
    status: 409, body: { name: "MissionSessionAuthorityError" },
  })
}, 60_000)

test("scoped cold Stop recovery preserves each Project's original cancellation occurrence", async () => {
  await using first = await memoryProject("stop-scoped-first")
  await using second = await memoryProject("stop-scoped-second")
  const fixtures: Array<{ directory: string; task: Awaited<ReturnType<typeof openedTask>>; requestEventID: string }> = []
  for (const project of [first, second]) {
    const task = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      const task = await openedTask()
      // Seed the committed request at the restart boundary. A live cancelTask also
      // starts online recovery, which can settle both Projects before the scoped scan.
      const request = Database.immediateTransaction(db => {
        const { epoch, sequence } = latestTaskIngressFrontierInTransaction(db, task.id)
        const { actor, surface, reason, source, requestID } = origin(task.id)
        return EngineProtocol.emitInTransaction(Event.TaskStopRequested, {
          taskID: task.id, stopped_through_epoch: epoch, stopped_through_sequence: sequence,
          actor, surface, reason, summary: `Stop requested: ${reason}`,
        }, { source, correlationID: requestID })
      })
      return { ...task, request }
    } })
    await unavailableModel(project.path)
    fixtures.push({ directory: project.path, task, requestEventID: task.request.id })
  }
  await Instance.disposeAll()
  expect(fixtures.map(fixture => isTaskStopping(fixture.task.id))).toEqual([true, true])
  await runOutsideInstanceContext(() => recoverStartedTaskExecutions({ scopeProjectWorktree: first.path }))
  const states = await Promise.all(fixtures.map(fixture => runWithIndependentProjectIdentity({
    directory: fixture.directory, fn: () => isTaskStopping(fixture.task.id),
  })))
  expect(states).toEqual([false, true])
  await runOutsideInstanceContext(() => recoverStartedTaskExecutions({ scopeProjectWorktree: second.path }))
  for (const fixture of fixtures) {
    const wave = await runWithIndependentProjectIdentity({ directory: fixture.directory, fn: () =>
      Database.use((db) => latestSettledTaskStopWaveInTransaction(db, fixture.task.id)),
    })
    expect(wave).toMatchObject({ requestEventID: fixture.requestEventID, settledEventID: expect.any(String) })
  }
}, 60_000)

test("unavailable-model child Stop retains the projected worker runtime authority check", async () => {
  await using project = await memoryProject("stop-child-authority")
  const fixture = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const task = await openedTask()
    const child = await Session.create({ kind: "delegated-worker", parentID: task.root.id, title: "Original child" })
    return { task, child }
  } })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const response = await stop(project.path, `/task/${fixture.task.id}/session/${fixture.child.id}/cancel`)
  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({
    success: false,
    data: { message: `Session ${fixture.child.id} has no projected worker runtime identity for agent session control` },
  })
}, 60_000)

test("a cold Task Stop automatically retries its original failed physical settlement", async () => {
  await using project = await memoryProject("stop-online-task")
  const task = await Instance.provideProjectIdentity({ directory: project.path, fn: () => openedTask() })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const request = await runWithIndependentProjectIdentity({ directory: project.path, fn: async () => {
    const owner = SessionPromptState.start(task.root.id, task.root.directory)
    if (!owner) throw new Error("Expected original interrupted Prompt owner")
    try {
      const result = await EngineService.cancelTask(task.id, { origin: origin(task.id), promptSettleInactivityMs: 25 })
        .then(value => ({ value }), error => ({ error }))
      expect(result).toMatchObject({ error: { name: "TaskCancellationIncompleteError" } })
      expect(isTaskStopping(task.id)).toBe(true)
      return ProtocolStore.latestTaskEvent(task.id, "task.stop.requested")!
    } finally {
      await SessionPromptState.finish(task.root.id, owner, task.root.directory, owner.reason)
    }
  } })
  let stopping = true
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline && stopping) {
    stopping = await runWithIndependentProjectIdentity({ directory: project.path, fn: () => isTaskStopping(task.id) })
    if (stopping) await new Promise(resolve => setTimeout(resolve, 25))
  }
  expect(stopping).toBe(false)
  const wave = await runWithIndependentProjectIdentity({ directory: project.path, fn: () =>
    Database.use((db) => latestSettledTaskStopWaveInTransaction(db, task.id)),
  })
  expect(wave).toMatchObject({ requestEventID: request.id, settledEventID: expect.any(String) })
}, 60_000)

test("a cold Mission Stop automatically resumes its original interrupted close occurrence", async () => {
  await using project = await memoryProject("stop-online-mission")
  const fixture = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const mission = await ensureMissionSession({ missionID: "stop-online-mission", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"] })
    return { mission, task: await openedTask(mission) }
  } })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const original = await runWithIndependentProjectIdentity({ directory: project.path, fn: async () => {
    const interrupted = new Error("Original Mission Stop connection closed")
    const result = await closeMissionExecutionOperation({
      missionID: fixture.mission.missionID, sessionID: fixture.mission.id, source: "mission.abort", requestID: "online-original-mission-stop",
      provenance: { kind: "request", ...provenance }, signal: AbortSignal.abort(interrupted),
    }).then(value => ({ value }), error => ({ error }))
    expect(result).toEqual({ error: interrupted })
    const closure = currentMissionExecutionClosure(fixture.mission.id)!
    expect(closure).toMatchObject({ state: "closing", requestID: "online-original-mission-stop" })
    return closure
  } })
  const deadline = Date.now() + 5_000
  let state = original.state
  while (Date.now() < deadline && state === "closing") {
    state = await runWithIndependentProjectIdentity({ directory: project.path, fn: () => currentMissionExecutionClosure(fixture.mission.id)!.state })
    if (state === "closing") await new Promise(resolve => setTimeout(resolve, 25))
  }
  expect(await runWithIndependentProjectIdentity({ directory: project.path, fn: () => ({
    closure: currentMissionExecutionClosure(fixture.mission.id), child: requireTask(fixture.task.id).activity_status,
    stopSettled: Boolean(Database.use((db) => latestSettledTaskStopWaveInTransaction(db, fixture.task.id)?.settledEventID)),
  }) })).toMatchObject({ closure: { state: "closed", operationID: original.operationID, requestID: original.requestID }, child: "inactive", stopSettled: true })
}, 60_000)

test("cached cleanup identity retains its Project while executable admission reports the original model error", async () => {
  await using project = await memoryProject("stop-cached-identity")
  const session = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Session.create({ kind: "assistant", title: "Retained cleanup identity" }) })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const observe = () => runWithIndependentProjectIdentity({ directory: project.path, fn: () =>
    reenterActiveInstance({ directory: project.path, admission: "identity", fn: async () => ({
      projectID: Instance.project.id, directory: Instance.directory, sessionID: (await Session.get(session.id)).id,
    }) }),
  })
  const before = await observe()
  expect(before).toEqual({ projectID: session.projectID, directory: project.path, sessionID: session.id })
  const result = await runOutsideInstanceContext(() => provideInitializedProjectExecution({ directory: project.path, fn: () => "runtime admitted" }))
    .then(value => ({ value }), error => ({ error }))
  expect(result).toMatchObject({ error: { name: "ProviderModelNotFoundError" } })
  const after = await observe()
  expect(after).toEqual({ projectID: session.projectID, directory: project.path, sessionID: session.id })
}, 60_000)
