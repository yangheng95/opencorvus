import { afterEach, expect, test } from "bun:test"
import { createRightSidebarConversationSession } from "../src/chat/session"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { Identifier } from "../src/id/id"
import { ensureMissionSession } from "../src/mission/session"
import { Instance, runOutsideInstanceContext } from "../src/project/instance"
import { Server } from "../src/server/server"
import { Database, eq } from "../src/storage/db"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { createContinuousGoal, resolveGoalOwner } from "../src/continuous-goal/store"
import { Session } from "../src/session"
import { SessionTable } from "../src/session/session.sql"
import { listArchivedWorkLedger, listWorkLedger } from "../src/work-ledger/projection"
import { persistEstablishedTask } from "./fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Project } from "../src/project/project"

afterEach(async () => { Server.resetProjectRoutesAppForTest(); await resetMemoryDatabase() })

test("Unicode titles and children preserve directory isolation in active and archived reads", async () => {
  await using project = await memoryProject("Équipe-ledger-directory")
  await using other = await memoryProject("other-ledger-directory")
  const owners = await Instance.provide({ directory: project.path, fn: async () => {
    const chat = await createRightSidebarConversationSession("chat", { title: "Équipe Chat" })
    const work = await createRightSidebarConversationSession("work", { title: "КЛИЕНТ Work" })
    const mission = await ensureMissionSession({ missionID: "unicode-title-owner", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"] })
    await Session.setTitle({ sessionID: mission.id, title: "ΟΣ Mission" })
    return { chat, work, mission, taskID: await task("𐐀 Task"), childID: await task("ſ Child", mission) }
  } })
  const otherChat = await Instance.provide({ directory: other.path, fn: () => createRightSidebarConversationSession("chat", { title: "Équipe Chat" }) })
  const keys = (rows: Awaited<ReturnType<typeof listWorkLedger>>["rows"]) => rows.map(row => `${row.kind}:${row.id}`).sort()
  const expected = [`chat:${owners.chat.id}`, `chat:${owners.work.id}`, `mission:${owners.mission.missionID}`, `task:${owners.taskID}`].sort()
  const directoryQuery = project.path.split(/[\\/]/).at(-1)!.toUpperCase()
  expect(keys((await listWorkLedger({ search: "équipe chat" })).rows)).toEqual([`chat:${owners.chat.id}`, `chat:${otherChat.id}`].sort())
  expect(keys((await listWorkLedger({ search: directoryQuery })).rows)).toEqual([...expected, `project:${owners.chat.projectID}`].sort())
  const titleCases = [
    ["équipe chat", `chat:${owners.chat.id}`], ["клиент work", `chat:${owners.work.id}`],
    ["οσ mission", `mission:${owners.mission.missionID}`], ["𐐨 task", `task:${owners.taskID}`],
  ] as const
  for (const reader of [listWorkLedger, listArchivedWorkLedger]) {
    if (reader === listArchivedWorkLedger) await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
      for (const session of [owners.chat, owners.work, owners.mission]) await Session.setArchived({ sessionID: session.id, time: Date.now() })
      Database.use(db => db.update(EngineTaskTable).set({ time_archived: Date.now() }).where(eq(EngineTaskTable.id, owners.taskID)).run())
    } })
    for (const [search, expectedKey] of titleCases) expect(keys((await reader({ search, directory: project.path })).rows)).toEqual([expectedKey])
    const child = await reader({ search: "S CHILD", directory: project.path })
    expect(child.rows.map(row => row.kind === "mission" ? { id: row.id, children: row.tasks.map(task => task.id) } : { id: row.id }))
      .toEqual([{ id: owners.mission.missionID, children: [owners.childID] }])
  }
  expect(keys((await listArchivedWorkLedger({ search: directoryQuery })).rows)).toEqual(expected)
}, 60_000)

test("current Project names select exact Chat, Work, Mission and Task rows before pagination", async () => {
  await using first = await memoryProject("named-ledger-first")
  await using second = await memoryProject("named-ledger-second")
  const names = ["Équipe_50%\\行程Alpha", "Équipex50ANYTHING\\行程Alpha"]
  const create = (directory: string, side: number) => Instance.provide({ directory, fn: async () => {
    await Project.update({ projectID: Instance.project.id, name: names[side]! })
    return {
      projectID: Instance.project.id,
      chat: await createRightSidebarConversationSession("chat", { title: `Named conversation ${side}` }),
      work: await createRightSidebarConversationSession("work", { title: `Named deliverable ${side}` }),
      mission: await ensureMissionSession({ missionID: `named-ledger-${side}`, defaultCwd: directory, productPillar: "work", heldExpertSquadIDs: ["base"] }),
      taskID: await task(`Named standalone ${side}`),
    }
  } })
  const left = await create(first.path, 0), right = await create(second.path, 1)
  const taskRootID = Database.use(db => db.select({ id: EngineTaskTable.session_id }).from(EngineTaskTable)
    .where(eq(EngineTaskTable.id, left.taskID)).get()?.id)
  if (!taskRootID) throw new Error("The named Task requires its persisted root Session")
  const taskUpdated = Date.now() + 10_000
  Database.use(db => db.update(SessionTable).set({ time_updated: taskUpdated }).where(eq(SessionTable.id, taskRootID)).run())
  const keys = (rows: Awaited<ReturnType<typeof listWorkLedger>>["rows"]) => rows.map(row => `${row.kind}:${row.id}`).sort()
  const expected = (owner: typeof left, project: boolean) => [
    ...(project ? [`project:${owner.projectID}`] : []), `chat:${owner.chat.id}`, `chat:${owner.work.id}`,
    `mission:${owner.mission.missionID}`, `task:${owner.taskID}`,
  ].sort()
  expect(keys((await listWorkLedger({ search: names[0]!.toLowerCase() })).rows)).toEqual(expected(left, true))
  expect(keys((await listWorkLedger({ search: names[1], directory: second.path })).rows)).toEqual(expected(right, true))
  const paged = async (reader: typeof listWorkLedger, search: string, expectedCount: number) => {
    const rows: Awaited<ReturnType<typeof listWorkLedger>>["rows"] = []
    let cursor: Awaited<ReturnType<typeof listWorkLedger>>["nextCursor"] = null
    for (let index = 0; index < expectedCount; index++) {
      const page = await reader({ search, limit: 1, ...(cursor ? {
        cursorPinned: cursor.pinned, cursorUpdated: cursor.updated, cursorRowKey: cursor.rowKey,
      } : {}) })
      rows.push(...page.rows)
      cursor = page.nextCursor
      if (!cursor) break
    }
    expect(cursor).toBeNull()
    return keys(rows)
  }
  const firstPage = await listWorkLedger({ search: names[0]!, limit: 1 })
  expect(firstPage).toMatchObject({
    rows: [{ kind: "task", id: left.taskID, updated: taskUpdated }],
    nextCursor: { updated: taskUpdated, pinned: false, rowKey: `task:${left.taskID}` },
  })
  expect(await paged(listWorkLedger, names[0]!, expected(left, true).length)).toEqual(expected(left, true))
  for (const [directory, owner] of [[first.path, left], [second.path, right]] as const) {
    await Instance.provideProjectIdentity({ directory, fn: async () => {
      for (const session of [owner.chat, owner.work, owner.mission]) await Session.setArchived({ sessionID: session.id, time: Date.now() })
      Database.use(db => db.update(EngineTaskTable).set({ time_archived: Date.now() }).where(eq(EngineTaskTable.id, owner.taskID)).run())
    } })
  }
  expect(keys((await listArchivedWorkLedger({ search: names[0]!.toLowerCase() })).rows)).toEqual(expected(left, false))
  expect(keys((await listArchivedWorkLedger({ search: names[1], directory: second.path })).rows)).toEqual(expected(right, false))
  expect(await paged(listArchivedWorkLedger, names[0]!, expected(left, false).length)).toEqual(expected(left, false))
  const renamed = "École新名_50%\\行程Omega"
  await Project.update({ projectID: left.projectID, name: renamed })
  expect(keys((await listArchivedWorkLedger({ search: renamed.toLowerCase() })).rows)).toEqual(expected(left, false))
}, 60_000)

test("the public selected reader keeps exact active and archived Chat, Work, Mission and Task identities", async () => {
  await using project = await memoryProject("selected-reader")
  await using other = await memoryProject("selected-reader-other")
  const owners = await Instance.provide({ directory: project.path, fn: async () => {
    const chat = await createRightSidebarConversationSession("chat", { title: "Selected Chat history" })
    const work = await createRightSidebarConversationSession("work", { title: "Selected Work history" })
    const mission = await ensureMissionSession({ missionID: "selected-mission", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"] })
    const taskID = await task("Selected Task history")
    const generic = await Session.create({ kind: "assistant", title: "Generic session" })
    const goal = createContinuousGoal(resolveGoalOwner({ kind: "chat", id: chat.id }), { requestID: "selected-goal", objective: "Retain this archived goal" }, "user")
    return { chat, work, mission, taskID, generic, goal }
  } })
  const request = (url: string, directory = project.path) => runOutsideInstanceContext(() => Server.App().request(url, {
    headers: { "x-opencorvus-directory": directory },
  }))
  const read = async (kind: "task" | "session", id: string, directory = project.path) => {
    const response = await request(`/work-ledger/selection/${kind}/${id}?directory=${encodeURIComponent(directory)}`, directory)
    return { status: response.status, body: await response.json() }
  }
  const cases = [
    { kind: "session" as const, id: owners.chat.id, expected: { kind: "chat", experience: "chat", title: owners.chat.title } },
    { kind: "session" as const, id: owners.work.id, expected: { kind: "chat", experience: "work", title: owners.work.title } },
    { kind: "session" as const, id: owners.mission.id, expected: { kind: "mission", missionID: owners.mission.missionID } },
    { kind: "task" as const, id: owners.taskID, expected: { kind: "task", id: owners.taskID, title: "Selected Task history" } },
  ]
  for (const item of cases) expect(await read(item.kind, item.id)).toMatchObject({ status: 200, body: { ...item.expected, directory: project.path } })
  const archived = Date.now()
  const archivedAt = new Map<string, number>([[owners.taskID, archived]])
  await Instance.provideProjectIdentity({ directory: project.path, fn: async () => {
    for (const session of [owners.chat, owners.work, owners.mission]) {
      const saved = await Session.setArchived({ sessionID: session.id, time: archived })
      expect(saved.time.archived).toBeGreaterThanOrEqual(archived)
      archivedAt.set(session.id, saved.time.archived!)
    }
    Database.use(db => db.update(EngineTaskTable).set({ time_archived: archived }).where(eq(EngineTaskTable.id, owners.taskID)).run())
  } })
  for (const item of cases) expect(await read(item.kind, item.id)).toMatchObject({
    status: 200, body: { ...item.expected, archived: archivedAt.get(item.id), directory: project.path },
  })
  const goalResponse = await request(`/continuous-goal/chat/${owners.chat.id}`)
  expect({ status: goalResponse.status, body: await goalResponse.json() }).toMatchObject({ status: 200, body: {
    id: owners.goal.id, objective: owners.goal.objective, status: "paused", reason: "owner_archived",
  } })
  for (const [id, directory] of [[owners.chat.id, other.path], [owners.generic.id, project.path], ["ses_missing-selected-reader", project.path]]) {
    expect(await read("session", id!, directory)).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
  }
  const mutation = await runOutsideInstanceContext(() => Server.App().request(`/continuous-goal/chat/${owners.chat.id}`, {
    method: "POST", headers: { "x-opencorvus-directory": project.path, "Content-Type": "application/json" },
    body: JSON.stringify({ requestID: "archived-create", objective: "Explicit write contract" }),
  }))
  expect({ status: mutation.status, body: await mutation.json() }).toMatchObject({ status: 409, body: { name: "ContinuousGoalError", data: { code: "owner_unavailable" } } })
  const { EngineService } = await import("../src/task-api")
  const deleted = await Instance.provideProjectIdentity({ directory: project.path, fn: () => EngineService.deleteSession(owners.work.id, {
    projectID: owners.work.projectID,
  }) })
  expect(deleted).toMatchObject({ status: "physically_deleted", sessionHistoryRetained: false })
  expect(await read("session", owners.work.id)).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
}, 60_000)

test("canonical Work experience searches preserve active, archived, Project and cursor identities after renaming", async () => {
  await using first = await memoryProject("experience-first")
  await using second = await memoryProject("experience-second")
  const create = (directory: string, label: string) => Instance.provide({ directory, fn: async () => {
    const active = await createRightSidebarConversationSession("work", { title: `${label} current` })
    const archived = await createRightSidebarConversationSession("work", { title: `${label} retained` })
    await createRightSidebarConversationSession("chat", { title: `${label} conversation` })
    await Session.setArchived({ sessionID: archived.id, time: Date.now() })
    return { active, archived }
  } })
  const left = await create(first.path, "Alpha"), right = await create(second.path, "Beta")
  const identities = (rows: Awaited<ReturnType<typeof listWorkLedger>>["rows"]) => rows.map(row => ({
    id: row.id, experience: row.kind === "chat" ? row.experience : row.kind,
  })).sort((a, b) => a.id.localeCompare(b.id))
  expect(identities((await listWorkLedger({ search: "WoRk" })).rows)).toEqual([
    { id: left.active.id, experience: "work" as const }, { id: right.active.id, experience: "work" as const },
  ].sort((a, b) => a.id.localeCompare(b.id)))
  expect(identities((await listWorkLedger({ search: "work", directory: first.path })).rows))
    .toEqual([{ id: left.active.id, experience: "work" }])
  expect(identities((await listArchivedWorkLedger({ search: "work" })).rows)).toEqual([
    { id: left.archived.id, experience: "work" as const }, { id: right.archived.id, experience: "work" as const },
  ].sort((a, b) => a.id.localeCompare(b.id)))
  expect(identities((await listArchivedWorkLedger({ search: "work", directory: second.path })).rows))
    .toEqual([{ id: right.archived.id, experience: "work" }])
  const page = await listWorkLedger({ search: "work", limit: 1 })
  expect(page.rows.length).toBe(1)
  const cursor = page.nextCursor!
  const next = await listWorkLedger({ search: "work", limit: 1,
    cursorPinned: cursor.pinned, cursorUpdated: cursor.updated, cursorRowKey: cursor.rowKey,
  })
  expect(identities([...page.rows, ...next.rows])).toEqual([
    { id: left.active.id, experience: "work" as const }, { id: right.active.id, experience: "work" as const },
  ].sort((a, b) => a.id.localeCompare(b.id)))
})

async function titles(values: string[]) {
  const rows: Session.Info[] = []
  for (const title of values) rows.push(await createRightSidebarConversationSession("chat", { title }))
  return rows
}

async function task(title: string, mission?: { id: string; missionID: string }) {
  const taskID = Identifier.ascending("task")
  const packageRevision = {
    scope: "built_in" as const, projectID: null, namespace: "builtin", id: "base",
    version: "2026.08.13.1", packageDigest: "a".repeat(64),
  }
  const now = Date.now()
  persistEstablishedTask({
    taskID, title, request: "Verify the current Work Ledger search projection",
    rootSession: Session.prepareRootNext({ kind: "root", directory: Instance.directory, title }),
    now, productPillar: "work", source: mission ? "mission" : "right-sidebar-conversation", projectID: Instance.project.id,
    metadata: mission
      ? { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } }
      : { actor: "user" },
    packageRevision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native", taskID, projectID: Instance.project.id, rootDirectory: Instance.directory,
      packageRevisionSHA256: packageRevision.packageDigest, timeCreated: now,
    }),
  })
  return taskID
}

test("message hits resolve to a conversation, standalone Task and owning Mission across pages", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const chat = await createRightSidebarConversationSession("work", { title: "Receipt" })
    const mission = await ensureMissionSession({
      missionID: "shipment", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const standalone = await task("Manifest")
    await task("Manifest")
    const child = await task("Warehouse", mission)
    const root = (taskID: string) => {
      const id = Database.use(db => db.select({ id: EngineTaskTable.session_id }).from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, taskID)).get()?.id)
      if (!id) throw new Error("Expected a persisted Task root")
      return id
    }
    const worker = await Session.create({ kind: "orchestrator", parentID: root(child), title: "Inventory" })
    for (const sessionID of [chat.id, chat.id, root(standalone), worker.id]) {
      const message = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
        time: { created: Date.now() }, agent: "work", model: { providerID: "test", modelID: "test" },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"), messageID: message.id, sessionID, type: "text", text: "Found 运单 R109",
      })
    }
    const request = { search: "运单 r109", directory: project.path, limit: 2 }
    const first = await listWorkLedger(request)
    const cursor = first.nextCursor!
    const second = await listWorkLedger({
      ...request, cursorPinned: cursor.pinned, cursorUpdated: cursor.updated, cursorRowKey: cursor.rowKey,
    })
    expect([...first.rows, ...second.rows].map(row => row.id).sort()).toEqual([chat.id, standalone, mission.missionID].sort())
    await Session.setArchived({ sessionID: chat.id, time: Date.now() })
    expect((await listArchivedWorkLedger(request)).rows.map(row => row.id)).toEqual([chat.id])
  } })
}, 60_000)

test("search finds an older real conversation beyond the recent page and preserves its exact identity", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const [older] = await titles(["较早的逐条阅读与来源"])
    await titles(Array.from({ length: 20 }, (_, index) => `Recent conversation ${index}`))
    const result = await listWorkLedger({ search: "逐条阅读", limit: 12 })
    expect(result.rows.map(row => ({ kind: row.kind, id: row.id, title: row.title, directory: row.directory })))
      .toEqual([{ kind: "chat", id: older!.id, title: older!.title, directory: project.path }])
  } })
})

test("literal search preserves percent, underscore, backslash, Chinese and ASCII case matching", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const rows = await titles(["build_50%\\中文", "buildX50any\\中文", "100%done", "100Xdone", "A_B", "AxB", "Équipe*?[]-^标记", "ÉquipeABC标记"])
    for (const [search, selected] of [
      [" BUILD_50%\\中文 ", [0]], ["100%", [2]], ["A_B", [4]], ["\\中文", [0, 1]], ["équipe*?[]-^", [6]],
    ] as const) {
      const result = await listWorkLedger({ directory: project.path, search, limit: 12 })
      expect(result.rows.map(row => row.id).sort()).toEqual(selected.map(index => rows[index]!.id).sort())
    }
    const [archived, active] = await titles(["归档_50% 已完成", "归档_50% 进行中"])
    await Session.setArchived({ sessionID: archived!.id, time: Date.now() })
    expect((await listArchivedWorkLedger({ search: "归档_50%" })).rows.map(row => row.id)).toEqual([archived!.id])
    expect((await listWorkLedger({ search: "归档_50%" })).rows.map(row => row.id)).toEqual([active!.id])
  } })
})

test("the same search returns exact global and directory-scoped Project results", async () => {
  await using first = await memoryProject("search-project-first")
  await using second = await memoryProject("search-project-second")
  const left = await Instance.provide({ directory: first.path, fn: async () => (await titles(["共同片段 A"]))[0]! })
  const right = await Instance.provide({ directory: second.path, fn: async () => (await titles(["共同片段 B"]))[0]! })
  expect((await listWorkLedger({ search: "共同片段" })).rows.map(row => row.id).sort()).toEqual([left.id, right.id].sort())
  expect((await listWorkLedger({ search: "共同片段", directory: first.path })).rows.map(row => row.id)).toEqual([left.id])
  expect((await listWorkLedger({ search: "共同片段", directory: second.path })).rows.map(row => row.id)).toEqual([right.id])
})

test("kind search follows the canonical cursor and includes Mission child Tasks", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const chats = await titles(["Alpha", "Beta", "Gamma"])
    const first = await listWorkLedger({ directory: project.path, search: "chat", limit: 1 })
    const actual = first.rows.map(row => row.id)
    let cursor = first.nextCursor
    while (cursor) {
      const page = await listWorkLedger({
        directory: project.path, search: "chat", limit: 1,
        cursorPinned: cursor.pinned, cursorUpdated: cursor.updated, cursorRowKey: cursor.rowKey,
      })
      actual.push(...page.rows.map(row => row.id))
      cursor = page.nextCursor
    }
    expect(actual).toEqual((await listWorkLedger({ directory: project.path, search: "chat", limit: 12 })).rows.map(row => row.id))
    expect(actual.toSorted()).toEqual(chats.map(row => row.id).sort())

    const mission = await ensureMissionSession({
      missionID: "search-owner", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const directID = await task("standalone_%\\记录")
    const taskID = await task("来源归档_50%", mission)
    for (const search of ["task", "来源归档_50%", taskID]) {
      const result = await listWorkLedger({ directory: project.path, search })
      expect(result.rows.filter(row => row.kind === "mission").map(row => ({ id: row.id, tasks: row.tasks.map(task => task.id) })))
        .toEqual([{ id: mission.missionID, tasks: [taskID] }])
    }
    expect((await listWorkLedger({ directory: project.path, search: "standalone_%\\" })).rows.map(row => row.id)).toEqual([directID])
    const kinds = await listWorkLedger({ directory: project.path, search: "task" })
    expect(kinds.rows.flatMap(row => row.kind === "mission" ? row.tasks.map(child => child.id) : [row.id]).sort())
      .toEqual([directID, taskID].sort())
    expect((await listWorkLedger({ directory: project.path, search: "mission" })).rows.map(row => row.id)).toEqual([mission.missionID])
  } })
}, 60_000)
