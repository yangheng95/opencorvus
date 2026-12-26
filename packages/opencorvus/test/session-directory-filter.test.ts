import z from "zod"
import { GlobalTaskBoard } from "@/engine/model-task"
import { MissionRecord } from "@/mission/projection"
import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { ensureMissionSession, listGlobalMissionSessions, listMissionSessions } from "@/mission/session"
import { findTask, listGlobalTasks, listProjectTasks } from "@/engine/store"
import { setEngineTaskArchived } from "@/engine/task"
import { Database, inArray } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { Filesystem } from "@/util/filesystem"
import { Server } from "@/server/server"
import { Log } from "@/util/log"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { persistEstablishedTask, settleEstablishedTaskIdle } from "./fixture/engine-task"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const packageRevision = {
  scope: "built_in" as const, projectID: null, namespace: "builtin", id: "base",
  version: "2026.08.06.1", packageDigest: "a".repeat(64),
}

async function records(directory: string, label: string, count: number | string[]) {
  return Instance.provide({ directory, fn: async () => {
    const mission = await ensureMissionSession({ missionID: `directory-${label}`, defaultCwd: directory,
      productPillar: "code", heldExpertSquadIDs: ["base"] })
    const roots: Session.Info[] = []
    const tasks: string[] = []
    const size = typeof count === "number" ? count : count.length
    for (let index = 0; index < size; index++) {
      const now = Date.now(), taskID = typeof count === "number" ? Identifier.ascending("task") : count[index]!
      const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: `Directory ${label}-${index}` })
      persistEstablishedTask({ taskID, rootSession: root, now, title: `Directory ${label}-${index}`,
        request: "Owned directory filter contract", productPillar: "code", source: "api", priority: "normal",
        metadata: { actor: "user" }, projectID: Instance.project.id, packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({ mode: "native", taskID,
          projectID: Instance.project.id, rootDirectory: Instance.directory,
          packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now }) })
      roots.push(await Session.get(root.id))
      tasks.push(taskID)
    }
    return { directory: Instance.directory, projectID: Instance.project.id, mission: await Session.get(mission.id), roots, tasks }
  } })
}

async function collect<T>(input: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = []
  for await (const item of input) result.push(item)
  return result
}

function ids(items: readonly { id: string }[]) { return items.map((item) => item.id).sort() }
async function get<T>(schema: z.ZodType<T>, route: string, directory?: string, extras: Record<string, string> = {}) {
  const query = new URLSearchParams(extras)
  if (directory !== undefined) query.set("directory", directory)
  const started = performance.now()
  console.log(JSON.stringify({ checkerPhase: "directory.http.begin", route, directory }))
  const response = await Server.App().request(`${route}?${query.toString()}`)
  const body: unknown = await response.json()
  const failure = z.object({ name: z.string().optional(), data: z.object({ reason: z.string().optional(), message: z.string().optional() }).optional() }).safeParse(body).data
  const requestID = response.headers.get("x-opencorvus-request-id")
  console.log(JSON.stringify({ checkerPhase: "directory.http.result", route, directory,
    durationMilliseconds: performance.now() - started, status: response.status,
    bodyKind: Array.isArray(body) ? "array" : typeof body,
    ids: Array.isArray(body) ? body.map((item) => item.id ?? item.sessionID) : undefined,
    keys: body && !Array.isArray(body) ? Object.keys(body) : undefined,
    errorName: failure?.name, reason: failure?.data?.reason, message: failure?.data?.message,
    requestID,
  }))
  if (response.status >= 500) {
    await Log.flush()
    const rows = (await fs.readFile(Log.file(), "utf8")).split(/\r?\n/).flatMap(line => {
      try { return [JSON.parse(line)] } catch { return [] }
    }).filter(row => (requestID && row.data?.requestID === requestID) || row.service === "project.open")
    console.log(JSON.stringify({ checkerPhase: "directory.http.original-diagnostics", requestID, rows }))
  }
  return { status: response.status, body: schema.parse(body) }
}

test.skipIf(process.platform !== "win32")("Windows lexical filters preserve real Session/Mission/Task scope and pagination through stores and routes", async () => {
  await using project = await memoryProject()
  await using independent = await memoryProject()
  const first = path.join(project.path, "filter-a"), sibling = path.join(project.path, "filter-b")
  await fs.mkdir(first)
  await fs.mkdir(sibling)
  const owner = await Project.fromDirectory(project.path)
  await Project.addSandbox(owner.project.id, first)
  const registered = await Project.addSandbox(owner.project.id, sibling)
  expect({ owner: registered.id, sandboxes: [...registered.sandboxes].sort(),
    firstOwner: Project.findByRegisteredDirectory(first)?.project.id,
    siblingOwner: Project.findByRegisteredDirectory(sibling)?.project.id }).toEqual({
    owner: owner.project.id, sandboxes: [first, sibling].sort(), firstOwner: owner.project.id, siblingOwner: owner.project.id,
  })
  const a = await records(first, "a", 2)
  const b = await records(sibling, "b", 2)
  const c = await records(independent.path, "c", 1)
  expect(a.projectID).toBe(b.projectID)
  expect(a.projectID).toBe(owner.project.id)
  expect({ directory: c.directory, sessionProject: c.mission.projectID,
    rootProjects: c.roots.map((root) => root.projectID), registryProject: Project.findByRegisteredDirectory(c.directory)?.project.id }).toEqual({
    directory: independent.path, sessionProject: c.projectID, rootProjects: [c.projectID], registryProject: c.projectID,
  })
  const aIDs = ids([a.mission, ...a.roots]), bIDs = ids([b.mission, ...b.roots])
  const spellings = [a.directory, a.directory.replaceAll("\\", "/"), a.directory.toUpperCase(), `${a.directory}\\`]
  for (const directory of spellings) {
    await Instance.provide({ directory: a.directory, fn: async () => {
      expect({ primaryGit: Instance.current()?.git, projectID: Instance.project.id,
        primaryRoot: Instance.project.worktree, directory: Instance.directory }).toEqual({
        primaryGit: true, projectID: owner.project.id, primaryRoot: project.path, directory: a.directory,
      })
      expect(ids([...Session.list({ directory })])).toEqual(aIDs)
      expect(ids(await collect(listMissionSessions({ directory })))).toEqual([a.mission.id])
    } })
    expect(ids([...Session.listGlobal({ directory })])).toEqual(aIDs)
    expect(ids(await collect(listGlobalMissionSessions({ directory })))).toEqual([a.mission.id])
    expect(listGlobalTasks({ directory }).map((item) => item.task.id).sort()).toEqual([...a.tasks].sort())
    const scoped = await get(Session.Info.array(), "/session", directory), global = await get(Session.GlobalInfo.array(), "/session/global", directory)
    const missions = await get(MissionRecord.array(), "/mission", directory), tasks = await get(GlobalTaskBoard, "/global/tasks", directory)
    expect({ scoped: scoped.status, global: global.status, mission: missions.status, task: tasks.status })
      .toEqual({ scoped: 200, global: 200, mission: 200, task: 200 })
    expect({ scopedStatus: scoped.status, scoped: ids(scoped.body), globalStatus: global.status, global: ids(global.body),
      missionStatus: missions.status, missions: missions.body.map((item) => item.sessionID),
      taskStatus: tasks.status, tasks: tasks.body.tasks.map((item) => item.task.id).sort() }).toEqual({
      scopedStatus: 200, scoped: aIDs, globalStatus: 200, global: aIDs,
      missionStatus: 200, missions: [a.mission.id], taskStatus: 200, tasks: [...a.tasks].sort(),
    })
  }
  expect(ids([...Session.listGlobal({ directory: b.directory })])).toEqual(bIDs)
  expect(listGlobalTasks({ directory: b.directory }).map((item) => item.task.id).sort()).toEqual([...b.tasks].sort())
  expect(ids(await collect(listGlobalMissionSessions({ directory: c.directory })))).toEqual([c.mission.id])
  await Instance.provide({ directory: a.directory, fn: () => {
    expect(ids([...Session.list()])).toEqual([...aIDs, ...bIDs].sort())
    expect(listProjectTasks(a.projectID).map((task) => task.id).sort()).toEqual([...a.tasks, ...b.tasks].sort())
  } })
  expect(ids([...Session.listGlobal()])).toEqual([...aIDs, ...bIDs, c.mission.id, ...c.roots.map((root) => root.id)].sort())
  expect(ids([...Session.listGlobal({ directory: "" })])).toEqual(ids([...Session.listGlobal()]))
  const expectedPage = [a.mission, ...a.roots].sort((left, right) => right.time.updated - left.time.updated || right.id.localeCompare(left.id))
  const page1 = [...Session.listGlobal({ directory: spellings[1], limit: 1 })]
  expect(page1.map((item) => item.id)).toEqual([expectedPage[0].id])
  const page2 = [...Session.listGlobal({ directory: spellings[2], limit: 2,
    cursorUpdated: page1[0].time.updated, cursorSessionID: page1[0].id })]
  expect(page2.map((item) => item.id)).toEqual(expectedPage.slice(1).map((item) => item.id))
  const taskRows = a.tasks.map((id) => findTask(id)!).sort((left, right) => right.time_updated - left.time_updated || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0))
  expect(listGlobalTasks({ directory: spellings[1], limit: 1 }).map((item) => item.task.id)).toEqual([taskRows[0].id])
  expect(listGlobalTasks({ directory: spellings[2], cursor: taskRows[0].time_updated, cursorTaskID: taskRows[0].id, limit: 1 }).map((item) => item.task.id)).toEqual([taskRows[1].id])
  expect(listGlobalTasks({ directory: spellings[1], query: "a-0" }).map((item) => item.task.id)).toEqual([a.tasks[0]])
  expect(listGlobalTasks({ directory: spellings[1], status: taskRows[0].activity_status }).map((item) => item.task.id).sort()).toEqual([...a.tasks].sort())
}, 90_000)

test("global pages identify invalid limits and malformed cursor fields", async () => {
  await using project = await memoryProject()
  const group = await records(project.path, "invalid-page", 3)
  const cases: [string, Record<string, string>, string][] = [
    ["/global/tasks", { limit: "-1" }, "limit"],
    ["/global/tasks", { limit: "1.5" }, "limit"],
    ["/global/tasks", { limit: "201" }, "limit"],
    ["/global/tasks", { cursor: "10", cursorTaskID: "" }, "cursorTaskID"],
    ["/global/tasks", { cursor: "-1", cursorTaskID: group.tasks[0]! }, "cursor"],
    ["/mission", { cursorUpdated: "10", cursorSessionID: "" }, "cursorSessionID"],
    ["/mission", { cursorSessionID: group.mission.id }, "cursorUpdated"],
    ["/session/global", { cursorUpdated: "10" }, "cursorSessionID"],
    ["/session/global", { cursorUpdated: "0.25", cursorSessionID: group.mission.id }, "cursorUpdated"],
    ["/work-ledger", { cursorUpdated: "10", cursorPinned: "false", cursorRowKey: " " }, "cursorRowKey"],
    ["/work-ledger/archive", { cursorUpdated: "-1", cursorPinned: "true", cursorRowKey: "task:" + group.tasks[0] }, "cursorUpdated"],
  ]
  const results: [number, string[], string][] = []
  for (const [route, query] of cases) {
    const { status, body } = await get(z.object({
      error: z.array(z.object({ path: z.array(z.string()) })).nonempty(),
      data: z.object({ message: z.string() }),
    }), route, group.directory, query)
    results.push([status, body.error?.[0]?.path, body.data?.message])
  }
  expect(results).toEqual(cases.map(([, , field]) => [400, [field], "Request validation failed"]))
  const full = await get(GlobalTaskBoard, "/global/tasks", group.directory, { limit: "200" })
  expect(full.body.tasks.map((item) => item.task.id).sort()).toEqual([...group.tasks].sort())
  const cursor = { cursorSessionID: group.mission.id, cursorUpdated: String(group.mission.time.updated + 1) }
  const missions = await get(MissionRecord.array(), "/mission", group.directory, cursor)
  expect(missions.body.map((entry) => entry.sessionID)).toEqual([group.mission.id])
}, 60_000)

test("Task pages use the same order as their cursor for mixed-case IDs updated together", async () => {
  await using project = await memoryProject()
  const tasks = ["tsk_PageA", "tsk_PageZ", "tsk_Pagea"]
  const group = await records(project.path, "page", tasks)
  settleEstablishedTaskIdle("tsk_Pagea")
  const updated = Date.now() + 1
  Database.immediateTransaction(db => db.update(SessionTable).set({ time_updated: updated })
    .where(inArray(SessionTable.id, group.roots.map(row => row.id))).run())
  const pages: string[][] = []
  let cursor: Record<string, string> = {}
  for (let index = 0; index < tasks.length; index++) {
    const page = await get(GlobalTaskBoard, "/global/tasks", group.directory, { limit: "1", ...cursor })
    expect(page.status).toBe(200)
    pages.push(page.body.tasks.map((item) => item.task.id))
    const last = page.body.tasks.at(-1)
    if (!last) break
    expect(last.updated_at).toBe(updated)
    cursor = { cursor: String(last.updated_at), cursorTaskID: last.task.id }
  }
  expect(pages).toEqual([["tsk_Pagea"], ["tsk_PageZ"], ["tsk_PageA"]])
  expect(listProjectTasks(group.projectID, { limit: Number.MAX_SAFE_INTEGER }).map(row => row.id))
    .toEqual(["tsk_Pagea", "tsk_PageZ", "tsk_PageA"])
  expect(listProjectTasks(group.projectID, { status: "running", limit: 1 }).map(row => row.id)).toEqual(["tsk_PageZ"])
  const match = await get(GlobalTaskBoard, "/global/tasks", group.directory, { q: "PAGE-1", status: "running", limit: "1" })
  expect(match.body.tasks.map((item) => item.task.id)).toEqual(["tsk_PageZ"])
  const request = await get(GlobalTaskBoard, "/global/tasks", group.directory, { q: "owned directory", status: "inactive", limit: "1" })
  expect(request.body.tasks.map((item) => item.task.id)).toEqual(["tsk_Pagea"])
}, 60_000)

test("exact global Task identity resolves its owning directory before pagination limits", async () => {
  await using project = await memoryProject()
  await using independent = await memoryProject()
  const original = await records(project.path, "exact-original", 12)
  const peer = await records(independent.path, "exact-peer", 1)
  const targetID = original.tasks[0]
  const expected = { id: targetID, directory: original.directory, projectID: original.projectID }
  expect(listGlobalTasks({ limit: 20 }).map(({ task }) => task.id)).toEqual([peer.tasks[0], ...original.tasks.toReversed()])
  expect(listGlobalTasks({ limit: 10 })).toHaveLength(10)
  expect(listGlobalTasks({ taskID: targetID, limit: 1 }).map(({ task, directory }) => ({
    id: task.id, directory, projectID: task.project_id,
  }))).toEqual([expected])
  const result = await get(GlobalTaskBoard, "/global/tasks", undefined, { taskID: targetID, limit: "1" })
  expect({ status: result.status, tasks: result.body.tasks.map(({ task, project }) => ({
    id: task.id, directory: task.directory, projectID: project?.id,
  })) }).toEqual({ status: 200, tasks: [expected] })
  const peerResult = await get(GlobalTaskBoard, "/global/tasks", undefined, { taskID: peer.tasks[0], limit: "1" })
  expect({ status: peerResult.status, tasks: peerResult.body.tasks.map(({ task, project }) => ({
    id: task.id, directory: task.directory, projectID: project?.id,
  })) }).toEqual({ status: 200, tasks: [{ id: peer.tasks[0], directory: peer.directory, projectID: peer.projectID }] })
}, 90_000)

test("exact global Task identity retains archived ownership while the ordinary board lists active records", async () => {
  await using project = await memoryProject()
  await using independent = await memoryProject()
  const original = await records(project.path, "archived-original", 2)
  const peer = await records(independent.path, "archived-peer", 1)
  const targetID = original.tasks[0]
  const archivedAt = Date.now()
  Database.transaction((db) => setEngineTaskArchived(db, {
    taskID: targetID, timeArchived: archivedAt, timeUpdated: archivedAt,
  }))
  const expected = { id: targetID, directory: original.directory, projectID: original.projectID, archived: archivedAt }
  expect(listGlobalTasks({ taskID: targetID, limit: 1 }).map(({ task, directory }) => ({
    id: task.id, directory, projectID: task.project_id, archived: task.time_archived,
  }))).toEqual([expected])
  const exact = await get(GlobalTaskBoard, "/global/tasks", undefined, { taskID: targetID, limit: "1" })
  expect({ status: exact.status, tasks: exact.body.tasks.map(({ task, project }) => ({
    id: task.id, directory: task.directory, projectID: project?.id, archived: task.time.archived,
  })) }).toEqual({ status: 200, tasks: [expected] })
  const active = await get(GlobalTaskBoard, "/global/tasks")
  expect({ status: active.status, ids: active.body.tasks.map(({ task }) => task.id) }).toEqual({
    status: 200, ids: [peer.tasks[0], original.tasks[1]],
  })
  const independentTask = await get(GlobalTaskBoard, "/global/tasks", undefined, { taskID: peer.tasks[0], limit: "1" })
  expect({ status: independentTask.status, tasks: independentTask.body.tasks.map(({ task, project }) => ({
    id: task.id, directory: task.directory, projectID: project?.id,
  })) }).toEqual({ status: 200, tasks: [{ id: peer.tasks[0], directory: peer.directory, projectID: peer.projectID }] })
  Database.transaction((db) => setEngineTaskArchived(db, {
    taskID: targetID, timeArchived: null, timeUpdated: Date.now(),
  }))
  const restored = await get(GlobalTaskBoard, "/global/tasks")
  expect({ status: restored.status, ids: restored.body.tasks.map(({ task }) => task.id) }).toEqual({
    status: 200, ids: [peer.tasks[0], original.tasks[1], targetID],
  })
}, 90_000)

test("invalid cross-platform directory filters preserve the named error and actual global route response", async () => {
  const directory = process.platform === "win32" ? "/unsupported-posix/path" : "C:\\unsupported\\path"
  expect(() => [...Session.listGlobal({ directory })]).toThrow(Filesystem.InvalidDirectoryError)
  expect(() => listGlobalTasks({ directory })).toThrow(Filesystem.InvalidDirectoryError)
  const missionError = await collect(listGlobalMissionSessions({ directory })).catch((error: unknown) => error)
  expect(missionError).toBeInstanceOf(Filesystem.InvalidDirectoryError)
  const result = await get(z.object({ name: z.string(), data: z.object({ reason: z.string() }) }), "/session/global", directory)
  expect({ status: result.status, name: result.body.name, reason: result.body.data.reason }).toEqual({
    status: 400, name: "InvalidDirectoryError", reason: process.platform === "win32" ? "posix-path-on-windows" : "windows-path-on-posix",
  })
})

test.skipIf(process.platform !== "win32")("Mission directory filtering precedes compound pagination and retains exact sibling output", async () => {
  await using project = await memoryProject()
  const directory = path.join(project.path, "mission-a"), sibling = path.join(project.path, "mission-b")
  await fs.mkdir(directory)
  await fs.mkdir(sibling)
  const owner = await Project.fromDirectory(project.path)
  await Project.addSandbox(owner.project.id, directory)
  const registered = await Project.addSandbox(owner.project.id, sibling)
  expect({ owner: registered.id, sandboxes: [...registered.sandboxes].sort(),
    firstOwner: Project.findByRegisteredDirectory(directory)?.project.id,
    siblingOwner: Project.findByRegisteredDirectory(sibling)?.project.id }).toEqual({
    owner: owner.project.id, sandboxes: [directory, sibling].sort(), firstOwner: owner.project.id, siblingOwner: owner.project.id,
  })
  const saved: Session.Info[] = []
  await Instance.provide({ directory, fn: async () => {
    for (const missionID of ["directory-page-a1", "directory-page-a2", "directory-page-a3"]) {
      const mission = await ensureMissionSession({ missionID, defaultCwd: directory, productPillar: "code", heldExpertSquadIDs: ["base"] })
      saved.push(await Session.get(mission.id))
    }
  } })
  const peer = await Instance.provide({ directory: sibling, fn: () => ensureMissionSession({
    missionID: "directory-page-b", defaultCwd: sibling, productPillar: "code", heldExpertSquadIDs: ["base"],
  }) })
  const expected = saved.sort((left, right) => right.time.updated - left.time.updated || right.id.localeCompare(left.id))
  const first = await collect(listGlobalMissionSessions({ directory: directory.replaceAll("\\", "/"), limit: 1 }))
  expect(first.map((item) => item.id)).toEqual([expected[0].id])
  const rest = await collect(listGlobalMissionSessions({ directory: directory.toUpperCase(), limit: 2,
    cursorUpdated: first[0].time.updated, cursorSessionID: first[0].id }))
  expect(rest.map((item) => item.id)).toEqual(expected.slice(1).map((item) => item.id))
  expect(ids(await collect(listGlobalMissionSessions({ directory: sibling })))).toEqual([peer.id])
  await Instance.provide({ directory, fn: async () => {
    expect(ids(await collect(listMissionSessions()))).toEqual([...saved.map((item) => item.id), peer.id].sort())
    expect(ids(await collect(listMissionSessions({ directory: `${directory}\\` })))).toEqual(ids(saved))
  } })
}, 90_000)
