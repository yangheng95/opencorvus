import { afterEach, expect, spyOn, test } from "bun:test"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import {
  ensureTaskMessageProtocolBridge,
  awaitTaskMessageProtocolBridgeIdle,
} from "@/orchestrator/protocol/message-bridge"
import { listRecoverableTaskIDs, requireTask, sessionIDsForTask } from "@/engine/store"
import {
  assertCurrentTaskArtifactObservation,
  assertCurrentTaskObservationAnchor,
  currentTaskObservationAnchor,
} from "@/engine/task-observation"
import { persistTaskRootMessageIngressInTransaction } from "@/engine/task-root-ingress-delivery"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { ApplicationSchema } from "@/storage/schema"
import { commitBeforeQuery } from "./fixture/peer-commit"
import { resolveSessionExecutionAuthority, sessionLineageIdentity, sessionParentID, sessionRole, taskIDForSession } from "@/engine/task-session-lineage"
import { EngineTaskTable } from "@/engine/engine.sql"
import { SessionTable } from "@/session/session.sql"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { ProtocolStore } from "@/protocol/store"
import { ensureMissionSession, type MissionSession } from "@/mission/session"
import { missionRecord, missionStatusRecord } from "@/mission/projection"
import { activityFromTaskExecution } from "@/status/task-status-snapshot"
import { Server } from "@/server/server"
import { listWorkLedger } from "@/work-ledger/projection"
import { WorkLedgerEvent } from "@opencorvus-ai/transport-protocol"
import { Database, eq } from "@/storage/db"
import { joinAll } from "@/util/queue"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, operation, request } from "./fixture/openapi"
import { persistEstablishedTask, settleEstablishedTaskIdle } from "./fixture/engine-task"
import { persistedSessionAgentID } from "@/agent/persisted-session-identity"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

async function createTask(mission?: MissionSession) {
  const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Activity contract" })
  const taskID = Identifier.ascending("task")
  const revision = {
    scope: "built_in" as const,
    projectID: null,
    namespace: "builtin",
    id: "base",
    version: "2026.08.13.1",
    packageDigest: "a".repeat(64),
  }
  const now = Date.now()
  persistEstablishedTask({
    taskID,
    rootSession: root,
    now,
    title: root.title,
    request: "Observe real execution activity",
    productPillar: "work",
    source: mission ? "mission" : "api",
    projectID: Instance.project.id,
    packageRevision: revision,
    metadata: mission
      ? { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } }
      : { actor: "user" },
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: revision.packageDigest,
      timeCreated: now,
    }),
  })
  settleEstablishedTaskIdle(taskID, now + 1)
  return { taskID, root }
}

async function begin(sessionID: string) {
  const session = await Session.get(sessionID)
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID,
    role: "user",
    author: "user",
    agent: persistedSessionAgentID({ sessionID, sessionKind: session.kind, metadata: session.metadata }),
    model: { providerID: "test", modelID: "test" },
    time: { created: Date.now() },
  })
  SessionStatus.beginExecutionOccurrence(sessionID, input.id)
  return input.id
}

for (const mode of ["read", "task", "artifact", "transaction"] as const) {
  test(`Task observation keeps one snapshot during peer admission (${mode})`, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const { taskID, root } = await createTask()
      const task = requireTask(taskID)
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID: root.id, role: "user", author: "user",
        time: { created: Date.now() }, agent: "chat", model: { providerID: "test", modelID: "test" },
      })
      await Database.awaitEffectIdle(30_000)
      const before = currentTaskObservationAnchor(taskID)
      expect(before.settled).toBe(true)
      let ingressID: string | null = null
      using commit = commitBeforeQuery('from "engine_artifact"', peer => {
        ingressID = persistTaskRootMessageIngressInTransaction(drizzle({ client: peer, schema: ApplicationSchema }), {
          task, messageID: message.id, kind: "operator", now: Date.now(),
        })
      })
      const read = () => currentTaskObservationAnchor(taskID)
      const during = mode === "task" ? assertCurrentTaskObservationAnchor(taskID, before, "Task replay")
        : mode === "artifact" ? assertCurrentTaskArtifactObservation(taskID, { task_observation: before }, "Catalog").task_observation
        : mode === "transaction" ? Database.transaction(read)
        : Database.use(read)
      expect(during).toEqual(before)
      expect(ingressID).toEqual(expect.any(String))
      expect(read()).toEqual({ ...before, latestIngressID: ingressID, settled: false })
      expect(() => assertCurrentTaskObservationAnchor(taskID, before, "Task replay"))
        .toThrow(`Task replay observed state changed for Task ${taskID}; query the current Task again`)
      expect(() => assertCurrentTaskArtifactObservation(taskID, { task_observation: before }, "Catalog"))
        .toThrow(`Catalog observed state changed for Task ${taskID}; query the current Task and its Artifact catalog again`)
    } })
  })
}

test("Task, Mission and ledger project park, descendant work and a new input from current execution", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const mission = await ensureMissionSession({
        missionID: "activity-projection",
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      const { taskID, root } = await createTask(mission)
      const scheduler = await Session.create({ kind: "orchestrator", parentID: root.id, title: "Scheduler" })
      const worker = await Session.create({ kind: "assistant", parentID: scheduler.id, title: "Independent worker" })
      ensureTaskMessageProtocolBridge()
      const firstInput = await begin(scheduler.id)
      await begin(worker.id)
      async function check(status: "running" | "inactive") {
        const response = await Server.App().request(`/task/${taskID}/status`, {
          headers: { "x-opencorvus-directory": project.path },
        })
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ status })
        expect(missionRecord(mission).taskStats).toEqual({
          total: 1,
          running: status === "running" ? 1 : 0,
          inactive: status === "inactive" ? 1 : 0,
        })
        expect(missionStatusRecord(mission)).toMatchObject({
          status,
          tasks: [{ taskID, status }],
        })
        const ledger = await listWorkLedger()
        expect(ledger.rows.find((row) => row.kind === "mission" && row.id === mission.missionID)).toMatchObject({
          tasks: [{ id: taskID, activityStatus: status }],
        })
      }
      await SessionStatus.set(scheduler.id, { type: "streaming" })
      await check("running")
      await SessionStatus.set(scheduler.id, { type: "idle" })
      await check("inactive")
      await SessionStatus.set(worker.id, { type: "streaming" })
      await check("running")
      await SessionStatus.set(worker.id, { type: "terminal", reason: "completed" })
      await check("inactive")
      const secondInput = await begin(scheduler.id)
      await SessionStatus.set(scheduler.id, {
        type: "retry",
        attempt: 1,
        message: "Transient retry",
        next: Date.now() + 1000,
      })
      await SessionStatus.set(scheduler.id, { type: "idle" }, { inputMessageID: firstInput })
      expect(SessionStatus.executionOccurrence(scheduler.id)?.inputMessageID).toBe(secondInput)
      await check("running")
      await SessionStatus.set(scheduler.id, { type: "idle" })
      await check("inactive")
      // Restart drops process liveness while the durable latest event remains streaming.
      await SessionStatus.set(scheduler.id, { type: "streaming" })
      await awaitTaskMessageProtocolBridgeIdle()
      SessionStatus.release(scheduler.id)
      await check("inactive")
    },
  })
}, 30_000)

test("F-62: archive time follows the Task Board while active Mission membership follows archive and restore", async () => {
  await using project = await memoryProject("task-archive-status")
  const { missionID, taskID } = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const mission = await ensureMissionSession({
        missionID: "archive-projection",
        defaultCwd: project.path,
        productPillar: "work",
        heldExpertSquadIDs: ["base"],
      })
      const { taskID } = await createTask(mission)
      return { missionID: mission.missionID, taskID }
    },
  })
  const spec = await Server.openapi()
  const published = operation(spec, "task.status").value
  expect(published.description).toContain("time.archived")
  expect(published.responses?.[200]).toMatchObject({
    content: {
      "application/json": {
        schema: {
          properties: {
            status: { enum: ["running", "inactive"] },
            time: { required: ["created", "updated", "started"], properties: { archived: { type: "number" } } },
          },
        },
      },
    },
  })
  const task = `/task/${taskID}`
  async function check(archived: boolean) {
    const row = requireTask(taskID)
    if (archived) expect(row.time_archived).toBeGreaterThan(0)
    else expect(row.time_archived).toBeNull()
    const time = {
      created: row.time_created,
      updated: row.time_updated,
      started: row.time_started,
      ...(archived && { archived: row.time_archived }),
    }
    const board = await request(project.path, "GET", task + "/board")
    const status = await request(project.path, "GET", task + "/status")
    expect(board.status).toBe(200)
    expect(board.body.task.time).toStrictEqual(time)
    expect(status.status).toBe(200)
    expect(status.body.time).toStrictEqual(board.body.task.time)
    expect(status.body).toMatchObject({ taskID, status: "inactive", activity: { total: 1, running: 0, inactive: 1 } })
    conforms(spec, "task.status", status)

    const mission = await request(project.path, "GET", `/mission/${missionID}/status`)
    expect(mission.status).toBe(200)
    const total = archived ? 0 : 1
    expect(mission.body.taskCounts).toEqual({ total, running: 0, inactive: total })
    expect(mission.body.tasks).toHaveLength(total)
    if (!archived) expect(mission.body.tasks[0]).toMatchObject({ taskID, status: "inactive", time })
    conforms(spec, "mission.status", mission)
  }
  await check(false)
  const archive = await request(project.path, "PATCH", task + "/archive", {
    archived: true, surface: "api", reason: "Archive the settled task",
  })
  expect(archive).toEqual({ status: 200, body: true })
  await check(true)
  const restore = await request(project.path, "PATCH", task + "/archive", { archived: false })
  expect(restore).toEqual({ status: 200, body: true })
  await check(false)
})

test("a retried worker uses its committed role, parent and Task after a creation rollback", async () => {
  await using project = await memoryProject("worker-creation-rollback")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const [original, retry] = await joinAll([createTask(), createTask()])
      const worker = await Session.prepareNext({
        kind: "explore",
        directory: project.path,
        parentID: original.root.id,
      })
      const identity = () => ({
        taskID: taskIDForSession(worker.id),
        parentID: sessionParentID(worker.id),
        role: sessionRole(worker.id),
      })
      const failure = new Error("Rollback prepared worker creation")
      expect(() =>
        Database.immediateTransaction<void>((db) => {
          Session.persistPreparedNextInTransaction(db, worker)
          expect(identity()).toEqual({ taskID: original.taskID, parentID: original.root.id, role: "explore" })
          throw failure
        }),
      ).toThrow(failure)
      const prepared = await Session.prepareNext({
        id: worker.id,
        kind: "assistant",
        directory: project.path,
        parentID: retry.root.id,
      })
      Session.persistPreparedNext(prepared)
      await Database.awaitEffectIdle(30_000)
      const committed = { taskID: retry.taskID, parentID: retry.root.id, role: "assistant" } as const
      expect(await Session.get(worker.id)).toMatchObject({ id: worker.id, parentID: retry.root.id, kind: "assistant" })
      expect(sessionIDsForTask(retry.taskID)).toEqual([retry.root.id, worker.id].sort())
      expect(identity()).toEqual(committed)
      Database.close()
      Database.Client()
      expect(identity()).toEqual(committed)
    },
  })
}, 60_000)

test("nested Session ancestry and tool ownership read one chain with the exact leaf directory", async () => {
  await using project = await memoryProject("deep-session-owner")
  await using directory = await memoryDirectory()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const root = await Session.create({ kind: "assistant", title: "Root" })
      const ids = [root.id]
      let leaf = root
      for (let i = 1; i < 7; i++) {
        leaf = await Session.createNext({
          kind: "assistant", title: `Child ${i}`, parentID: leaf.id, directory: i === 6 ? directory.path : project.path,
        })
        ids.unshift(leaf.id)
      }
      const owner = { sessionID: leaf.id, projectID: leaf.projectID, expected: { kind: "conversation" as const } }
      const { lineage, authority, ancestryReads, authorityReads } = Database.transaction(db => {
        using selects = spyOn(db, "select")
        using queries = spyOn(db, "all")
        const count = () => selects.mock.calls.length + queries.mock.calls.length
        const lineage = sessionLineageIdentity(leaf.id)
        const ancestryReads = count()
        const authority = resolveSessionExecutionAuthority(owner)
        return { lineage, authority, ancestryReads, authorityReads: count() - ancestryReads }
      })
      expect(lineage).toEqual({ sessionID: leaf.id, projectID: leaf.projectID, rootSessionID: root.id, sessionIDs: ids })
      expect(await authority).toEqual({
        kind: "conversation", sessionID: leaf.id, projectID: leaf.projectID, directory: directory.path,
      })
      expect({ ancestryReads, authorityReads }).toEqual({ ancestryReads: 1, authorityReads: 2 })
      const pending = await Session.prepareNext({ kind: "explore", parentID: leaf.id, directory: project.path })
      expect(await resolveSessionExecutionAuthority({ ...owner, sessionID: pending.id, pendingSession: pending })).toEqual({
        kind: "conversation", sessionID: pending.id, projectID: pending.projectID, directory: pending.directory,
      })
      const link = (parent_id: string | null) =>
        Database.use(db => db.update(SessionTable).set({ parent_id }).where(eq(SessionTable.id, root.id)).run())
      try {
        link(leaf.id)
        const cycle = `Session lineage contains a cycle at ${leaf.id}`
        expect(() => sessionLineageIdentity(leaf.id)).toThrow(cycle)
        await expect(resolveSessionExecutionAuthority(owner)).rejects.toThrow(cycle)
      } finally {
        link(null)
      }
    },
  })
}, 60_000)

test("reverse Task lookup distinguishes a nearest owner from a conflict on the same ancestor", async () => {
  await using project = await memoryProject("worker-ambiguous-owner")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { root, taskID } = await createTask()
      const worker = await Session.create({ kind: "explore", parentID: root.id, title: "Nested worker" })
      const child = await Session.create({ kind: "assistant", parentID: worker.id, title: "Child" })
      await Database.awaitEffectIdle(30_000)
      const attach = (db: Database.TxOrDb, sessionID: string) => {
        const id = Identifier.ascending("task")
        db.insert(EngineTaskTable).values({
          id, project_id: Instance.project.id, session_id: sessionID, title: "Additional owner",
          source: "test", product_pillar: "work", request: "Identify the nearest Task", time_created: Date.now(),
        }).run()
        return id
      }
      {
        using commit = commitBeforeQuery('from "engine_task"', peer => {
          attach(drizzle({ client: peer, schema: ApplicationSchema }), root.id)
        })
        expect(taskIDForSession(child.id)).toBe(taskID)
      }
      const conflict = `Session ${child.id} has multiple Task owners at ancestor ${root.id}`
      expect(() => taskIDForSession(child.id)).toThrow(conflict)
      Database.close()
      Database.Client()
      expect(() => taskIDForSession(child.id)).toThrow(conflict)
      const nearest = Database.immediateTransaction(db => attach(db, worker.id))
      expect(taskIDForSession(child.id)).toBe(nearest)
      await expect(resolveSessionExecutionAuthority({
        sessionID: child.id, projectID: Instance.project.id, expected: { kind: "task", taskID: nearest },
      })).rejects.toThrow(`Session ${child.id} Task ownership does not equal explicit runtime Task ${nearest}`)
    },
  })
}, 60_000)

test("Task activity and recovery follow the project of every persisted descendant", async () => {
  await using first = await memoryProject("task-project-parked")
  await using second = await memoryProject("task-project-executing")
  const parked = await Instance.provide({ directory: first.path, fn: () => createTask() })
  await Instance.provide({
    directory: second.path,
    fn: async () => {
      const live = await createTask()
      const worker = await Session.create({ kind: "assistant", parentID: live.root.id, title: "Executing worker" })
      const parentID = await begin(worker.id)
      await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: worker.id,
        role: "assistant",
        author: "agent",
        parentID,
        providerID: "test",
        modelID: "test",
        agent: "work",
        path: { cwd: second.path, root: second.path },
        cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: Date.now() },
      })
      await SessionStatus.set(worker.id, { type: "streaming" })
      await awaitTaskMessageProtocolBridgeIdle()
      // A persisted parent edge can outlive the original project assignment.
      const link = (parent_id: string | null) =>
        Database.use((db) => db.update(SessionTable).set({ parent_id }).where(eq(SessionTable.id, live.root.id)).run())
      const snapshot = (taskID: string) => ({
        sessions: sessionIDsForTask(taskID),
        activity: activityFromTaskExecution(taskID),
        storedActivity: requireTask(taskID).activity_status,
        settled: currentTaskObservationAnchor(taskID).settled,
      })
      try {
        link(parked.root.id)
        expect({
          parked: snapshot(parked.taskID),
          live: snapshot(live.taskID),
          recovery: listRecoverableTaskIDs(),
        }).toEqual({
          parked: { sessions: [parked.root.id], activity: "inactive", storedActivity: "inactive", settled: true },
          live: {
            sessions: [live.root.id, worker.id].sort(),
            activity: "running",
            storedActivity: "running",
            settled: false,
          },
          recovery: [live.taskID],
        })
      } finally {
        link(null)
        await SessionStatus.set(worker.id, { type: "terminal", reason: "completed" })
      }
    },
  })
}, 60_000)

test("parallel Task and Project trees retain independent activity, including terminal tasks", async () => {
  await using projects = new AsyncDisposableStack()
  const open = async (seed: string) => projects.use(await memoryProject(seed))
  const [first, second] = await joinAll([open("activity-first"), open("activity-second")])
  const liveSessionID = await Instance.provide({
    directory: first.path,
    fn: async () => {
      const { taskID, root } = await createTask()
      await begin(root.id)
      await SessionStatus.set(root.id, { type: "streaming" })
      expect(activityFromTaskExecution(taskID)).toBe("running")
      return root.id
    },
  })
  await joinAll([
    Instance.provide({
      directory: first.path,
      fn: async () => {
        const sibling = await createTask()
        expect(activityFromTaskExecution(sibling.taskID)).toBe("inactive")
        const ledger = await listWorkLedger({ directory: first.path })
        expect(ledger.rows.find((row) => row.id === sibling.taskID)).toMatchObject({
          activityStatus: "inactive",
        })
      },
    }),
    Instance.provide({
      directory: second.path,
      fn: async () => {
        const [{ taskID }, settled] = await joinAll([createTask(), createTask()])
        expect(SessionStatus.get(liveSessionID).type).toBe("streaming")
        expect(activityFromTaskExecution(taskID)).toBe("inactive")
        expect(activityFromTaskExecution(settled.taskID)).toBe("inactive")
        expect(requireTask(settled.taskID).activity_status).toBe("inactive")
      },
    }),
  ])
}, 30_000)

test("global ledger stream delivers real Task execution park and wake invalidations across projects", async () => {
  await using first = await memoryProject("activity-stream-first")
  await using second = await memoryProject("activity-stream-second")
  const abort = new AbortController()
  const response = await Server.App().request("/work-ledger/events", { signal: abort.signal })
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffered = ""
  async function nextTaskEvent(taskID: string) {
    const timeout = setTimeout(() => abort.abort(), 5000)
    try {
      while (true) {
        const frames = buffered.split("\n\n")
        buffered = frames.pop() ?? ""
        for (const frame of frames) {
          const data = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n")
          if (!data) continue
          const event = WorkLedgerEvent.parse(JSON.parse(data))
          if (
            event.type === "work-ledger.changed" &&
            event.sourceType === "agent.execution.lifecycle" &&
            event.taskID === taskID
          )
            return event
        }
        const chunk = await reader.read()
        if (chunk.done) throw new Error("Ledger stream ended before the lifecycle update")
        buffered += decoder.decode(chunk.value, { stream: true })
      }
    } finally {
      clearTimeout(timeout)
    }
  }
  try {
    for (const project of [first, second]) {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const { taskID, root } = await createTask()
          const scheduler = await Session.create({ kind: "orchestrator", parentID: root.id, title: "Event owner" })
          await begin(scheduler.id)
          ensureTaskMessageProtocolBridge()
          for (const type of ["streaming", "idle", "streaming", "idle"] as const) {
            await SessionStatus.set(scheduler.id, { type })
            await awaitTaskMessageProtocolBridgeIdle()
            await Database.awaitEffectIdle(5000)
            expect(await nextTaskEvent(taskID)).toMatchObject({
              type: "work-ledger.changed",
              sourceType: "agent.execution.lifecycle",
              taskID,
              sequence: expect.any(Number),
            })
            expect(activityFromTaskExecution(taskID)).toBe(type === "streaming" ? "running" : "inactive")
          }
        },
      })
    }
  } finally {
    abort.abort()
    await reader.cancel()
  }
}, 30_000)
