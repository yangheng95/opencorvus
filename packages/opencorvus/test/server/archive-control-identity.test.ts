import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createRightSidebarConversationSession } from "@/chat/session"
import { ConfigPaths } from "@/config/paths"
import { createContinuousGoal, readContinuousGoal, resolveGoalOwner } from "@/continuous-goal/store"
import { Worktree } from "@/worktree"
import { EngineService } from "@/task-api"
import { TaskExecutionIneligibleError } from "@/engine/task"
import { EngineTaskTable } from "@/engine/engine.sql"
import { projectTaskRowInTransaction } from "@/engine/store"
import { acceptTaskRootIngressInTransaction } from "@/engine/task-root-fact-store"
import { latestSettledTaskStopWaveInTransaction } from "@/engine/task-stop-fence"
import { Identifier } from "@/id/id"
import { currentMissionExecutionClosure } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function unavailableModel(directory: string) {
  const config = ConfigPaths.projectFile(directory)
  await fs.mkdir(path.dirname(config), { recursive: true })
  await fs.writeFile(config, JSON.stringify({ model: "archive-unavailable/model" }))
}

function request(directory: string, route: string, body: object) {
  return runOutsideInstanceContext(() => Server.App().request(route, {
    method: "PATCH", headers: { "x-opencorvus-directory": directory, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }))
}

async function openedTask(mission?: { id: string; missionID: string }) {
  const root = await Session.create({ kind: "root", title: "Archive original task root" })
  const id = Identifier.ascending("task")
  const now = Date.now()
  Database.immediateTransaction(db => {
    db.insert(EngineTaskTable).values({
      id, project_id: Instance.project.id, session_id: root.id,
      source: mission ? "mission" : "test", product_pillar: "work", title: "Archive original task",
      request: "Retain the original execution history", time_created: now,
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

for (const experience of ["chat", "work"] as const) {
  test(`cold ${experience} archive settles its exact Prompt and restores its original Session without a model`, async () => {
    await using project = await memoryProject(`archive-${experience}`)
    await using other = await memoryProject(`archive-${experience}-other`)
    const session = await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
      createRightSidebarConversationSession(experience, { title: `Original ${experience} history` }),
    })
    const goal = await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
      createContinuousGoal(resolveGoalOwner({ kind: "chat", id: session.id }), {
        requestID: "original-goal", objective: "Retain explicit Goal intent through archive", turnBudget: 2,
      }, "user"),
    })
    await unavailableModel(project.path)
    await unavailableModel(other.path)
    await Instance.disposeAll()
    const owner = await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
      SessionPromptState.start(session.id, session.directory),
    })
    if (!owner) throw new Error("Expected the original Prompt owner")
    owner.addEventListener("abort", () => {
      void SessionPromptState.finish(session.id, owner, session.directory, owner.reason)
    }, { once: true })
    try {
      const route = `/coding/${experience}/session/${session.id}/archive`
      const archived = await request(project.path, route, { archived: true })
      expect({ status: archived.status, body: await archived.json(), cancelled: owner.aborted }).toMatchObject({
        status: 200, body: { session: { id: session.id, title: session.title, time: { archived: expect.any(Number) } } }, cancelled: true,
      })
      const replay = await request(project.path, route, { archived: true })
      expect({ status: replay.status, body: await replay.json() }).toMatchObject({
        status: 200, body: { session: { id: session.id, time: { archived: expect.any(Number) } } },
      })
      const restored = await request(project.path, route, { archived: false })
      expect({ status: restored.status, body: await restored.json() }).toMatchObject({
        status: 200, body: { session: { id: session.id, title: session.title, metadata: session.metadata } },
      })
      const stored = await Instance.provideProjectIdentity({ directory: project.path, fn: () => Session.get(session.id) })
      expect({ id: stored.id, archived: stored.time.archived, metadata: stored.metadata }).toEqual({
        id: session.id, archived: undefined, metadata: session.metadata,
      })
      expect(await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
        readContinuousGoal(resolveGoalOwner({ kind: "chat", id: session.id })),
      })).toMatchObject({ id: goal.id, status: "paused", tokensUsed: 0, turnsAccepted: 0, turnBudget: 2 })
      const foreign = await request(other.path, route, { archived: false })
      expect({ status: foreign.status, body: await foreign.json() }).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
    } finally {
      await Instance.provideProjectIdentity({ directory: project.path, fn: () =>
        SessionPromptState.finish(session.id, owner, session.directory, owner.reason),
      })
    }
  }, 60_000)
}

test("cold Task archive settles running activity and restoration retains idle history", async () => {
  await using project = await memoryProject("archive-task")
  const task = await Instance.provideProjectIdentity({ directory: project.path, fn: () => openedTask() })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const route = `/task/${task.id}/archive`
  const archived = await request(project.path, route, { archived: true, surface: "api", reason: "Operator archives original task" })
  expect({ status: archived.status, body: await archived.json() }).toEqual({ status: 200, body: true })
  const projection = () => Database.use(db => {
    const row = db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, task.id)).get()!
    return {
      task: row,
      projected: projectTaskRowInTransaction(db, row),
    }
  })
  const archivedState = await Instance.provideProjectIdentity({ directory: project.path, fn: projection })
  expect(archivedState).toMatchObject({
    task: { id: task.id, time_archived: expect.any(Number) },
    projected: { activity_status: "inactive" },
  })
  await Instance.provideProjectIdentity({ directory: project.path, fn: () => {
    expect(() => Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
      taskID: task.id, source: "inline", sourceID: "archived-operator", inlinePayload: { note: "resume" },
      executionEpoch: "current", semanticTurnLimit: 10, activationLimit: 20, now: Date.now(),
    }))).toThrow(TaskExecutionIneligibleError)
  } })
  const restored = await request(project.path, route, { archived: false })
  expect({ status: restored.status, body: await restored.json() }).toEqual({ status: 200, body: true })
  const final = await Instance.provideProjectIdentity({ directory: project.path, fn: projection })
  expect({ archived: final.task.time_archived, activity: final.projected.activity_status }).toEqual({
    archived: null,
    activity: "inactive",
  })
}, 60_000)

test("archived Task deletion and replay commit to the original project while another archive stays readable", async () => {
  await using project = await memoryProject("delete-archived-task")
  await using control = await memoryProject("delete-archived-task-control")
  const target = await Instance.provideProjectIdentity({ directory: project.path, fn: () => openedTask() })
  const retained = await Instance.provideProjectIdentity({ directory: control.path, fn: () => openedTask() })
  for (const [directory, task] of [[project.path, target], [control.path, retained]] as const) {
    const response = await request(directory, `/task/${task.id}/archive`, {
      archived: true, surface: "api", reason: "Archive the isolated task",
    })
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: true })
  }
  for (const requestID of ["archive-task-delete", "archive-task-delete-replay"]) {
    const response = await runOutsideInstanceContext(() => Server.App().request(
      `/task/${target.id}?${new URLSearchParams({ directory: project.path })}`,
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json", "x-opencorvus-request-id": requestID },
        body: JSON.stringify({ surface: "api", reason: "Delete the original archived task" }),
      },
    ))
    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 200,
      body: {
        taskID: target.id, committed: true, outcome: "deleted",
        disposition: "tombstoned", auditGraphRetained: true, browserPreviewEvidenceRetained: false,
      },
    })
    expect(ProtocolStore.latestTaskEvent(target.id, "task.deleted")).toMatchObject({ taskID: target.id, type: "task.deleted" })
  }
  const response = await Server.App().request("/work-ledger/archive")
  expect(response.status).toBe(200)
  const { rows } = await response.json()
  expect(rows.map((row: { id: string; directory: string }) => ({ id: row.id, directory: row.directory }))).toEqual([
    { id: retained.id, directory: control.path },
  ])
}, 60_000)

test("cold Mission archive closes its original child Task and restoration retains the closed occurrence", async () => {
  await using project = await memoryProject("archive-mission")
  const fixture = await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const mission = await ensureMissionSession({ missionID: "archive-original-mission", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"] })
    return { mission, task: await openedTask(mission) }
  } })
  await unavailableModel(project.path)
  await Instance.disposeAll()
  const route = `/mission/${fixture.mission.missionID}/archive`
  const archived = await request(project.path, route, { archived: true, surface: "api", reason: "Operator archives original mission" })
  expect({ status: archived.status, body: await archived.json() }).toMatchObject({
    status: 200, body: { sessionID: fixture.mission.id, missionID: fixture.mission.missionID, archived: expect.any(Number) },
  })
  const projection = () => ({
    closure: currentMissionExecutionClosure(fixture.mission.id),
    stop: Database.use(db => latestSettledTaskStopWaveInTransaction(db, fixture.task.id)),
    activity: Database.use(db =>
      projectTaskRowInTransaction(db, db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, fixture.task.id)).get()!).activity_status,
    ),
  })
  const terminal = await Instance.provideProjectIdentity({ directory: project.path, fn: projection })
  expect(terminal).toMatchObject({
    closure: { state: "closed", source: "mission.archive" },
    stop: { settledEventID: expect.any(String) },
    activity: "inactive",
  })
  const restored = await request(project.path, route, { archived: false })
  expect({ status: restored.status, body: await restored.json() }).toMatchObject({ status: 200, body: { sessionID: fixture.mission.id } })
  expect(await Instance.provideProjectIdentity({ directory: project.path, fn: projection })).toEqual(terminal)
}, 60_000)

test("final archive writer detects new ingress committed after physical settlement", async () => {
  await using project = await memoryProject("archive-writer")
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    const { id } = await openedTask()
    const release = Worktree.releaseManagedWorktreeTaskOwners
    using competingWriter = spyOn(Worktree, "releaseManagedWorktreeTaskOwners").mockImplementation(async taskID => {
      const result = await release(taskID)
      Database.immediateTransaction(db => acceptTaskRootIngressInTransaction(db, {
        taskID, source: "inline", sourceID: "concurrent-input", inlinePayload: { note: "accepted during cleanup" },
        executionEpoch: "current", semanticTurnLimit: 10, activationLimit: 20, now: Date.now(),
      }))
      return result
    })
    await expect(EngineService.setTaskArchived(id, true, {
      origin: { actor: "user", source: "task.archive", surface: "api", reason: "Archive", requestID: "race" },
    })).rejects.toMatchObject({
      name: "TaskCancellationIncompleteError", data: { taskID: id, handle: `Task archive ${id}` },
    })
    const state = Database.use(db => projectTaskRowInTransaction(db,
      db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, id)).get()!))
    expect(state).toMatchObject({ activity_status: "running", time_archived: null })
  } })
}, 30_000)

for (const kind of ["task", "mission", "chat", "work"] as const) {
  test(`DELETE ${kind} checks the confirmed archive occurrence and replays the committed deletion`, async () => {
    await using project = await memoryProject(`delete-archive-occurrence-${kind}`)
    const { route, id } = await Instance.provideProjectIdentity({
      directory: project.path,
      fn: async () => {
        if (kind === "task") {
          const task = await openedTask()
          return { route: `/task/${task.id}`, id: task.id }
        }
        if (kind === "mission") {
          const mission = await ensureMissionSession({
            missionID: "archive-occurrence", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
          })
          return { route: `/mission/${mission.missionID}`, id: mission.id }
        }
        const session = await createRightSidebarConversationSession(kind, { title: "Archive occurrence" })
        return { route: `/coding/${kind}/session/${session.id}`, id: session.id }
      },
    })
    const provenance = { surface: "api", reason: "Delete only this confirmed archive occurrence" }
    const requiresBody = kind === "task" || kind === "mission"
    async function archive(archived: boolean) {
      const response = await request(project.path, route + "/archive", {
        archived, ...(archived && requiresBody ? provenance : {}),
      })
      expect(response.status).toBe(200)
      return Instance.provideProjectIdentity({ directory: project.path, fn: async () =>
        kind === "task"
          ? Database.use(db => db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, id)).get()!.time_archived)
          : (await Session.get(id)).time.archived ?? null,
      })
    }
    const remove = (expectedArchivedAt: number, body = false) =>
      runOutsideInstanceContext(() => Server.App().request(
        route + (body ? "" : `?expectedArchivedAt=${expectedArchivedAt}`),
        {
          method: "DELETE",
          headers: { "x-opencorvus-directory": project.path, ...(requiresBody ? { "Content-Type": "application/json" } : {}) },
          ...(requiresBody ? { body: JSON.stringify({ ...provenance, ...(body ? { expectedArchivedAt } : {}) }) } : {}),
        },
      ))
    const original = await archive(true)
    if (!original) throw new Error("Missing original archive timestamp")
    expect(await archive(false)).toBeNull()
    const restored = await remove(original)
    expect({ status: restored.status, body: await restored.json() }).toMatchObject({
      status: 409, body: { name: "ArchiveTargetChangedError", data: { expectedArchivedAt: original, actualArchivedAt: null } },
    })
    const current = await archive(true)
    if (!current) throw new Error("Missing replacement archive timestamp")
    expect(current).toBeGreaterThan(original)
    const changed = await remove(original, requiresBody)
    expect({ status: changed.status, body: await changed.json() }).toMatchObject({
      status: 409, body: { name: "ArchiveTargetChangedError", data: { expectedArchivedAt: original, actualArchivedAt: current } },
    })
    for (const stamp of [current, original]) {
      const result = await remove(stamp, requiresBody && stamp === current)
      expect({ status: result.status, body: await result.json() }).toMatchObject({
        status: 200,
        body: kind === "task" ? {
          taskID: id, committed: true, outcome: "deleted",
          disposition: "tombstoned", auditGraphRetained: true, browserPreviewEvidenceRetained: false,
        } : kind === "mission" ? true : { sessionID: id },
      })
    }
  }, 60_000)
}
