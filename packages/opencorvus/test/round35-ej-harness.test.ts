import { afterEach, beforeAll, expect, test } from "bun:test"
import { ContinuousGoalView } from "@/continuous-goal/schema"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { ProjectMemory } from "@/memory/project-memory"
import { currentMissionExecutionClosure, MissionExecutionClosureTestHooks } from "@/mission/execution-closure"
import { ensureMissionSession } from "@/mission/session"
import { provideInitializedProjectExecution } from "@/project/independent-project-owner"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ensureScheduledAutomationFireFrontierInTransaction } from "@/scheduler/automation-fire-frontier"
import { AutomationService } from "@/scheduler/automation-service"
import { AutomationTable } from "@/scheduler/automation.sql"
import { InvalidAutomationRecurrenceError, Recurrence } from "@/scheduler/recurrence"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionRuntimeContractMissingError } from "@/session/runtime-contract-error"
import { SessionWake } from "@/session/wake"
import { Database, eq } from "@/storage/db"
import { LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"
import { taskOwner } from "./fixture/continuous-goal-owner"
import { startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conforms, request } from "./fixture/openapi"

let document: Awaited<ReturnType<typeof Server.openapi>>
beforeAll(async () => {
  document = await Server.openapi()
}, 90_000)

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
}, 60_000)

const model = { providerID: "ej-local", modelID: "session-prompt-owner-model" }
const recurrence = "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY"
const automations = "/global/automations"
const definition = { name: "Daily review", prompt: "Review the project", recurrence }
const target = (sessionId: string) => ({ scope: "session" as const, sessionId })

test("EJ-01: create, retarget and resume validate Task bindings while legacy fires settle once", async () => {
  await using project = await memoryProject()
  const { chat, orchestrator, worker } = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { root } = await taskOwner()
      const orchestrator = await Session.create({ kind: "orchestrator", parentID: root.id })
      const worker = await Session.create({ kind: "delegated-worker", parentID: orchestrator.id })
      return { chat: await Session.create({ kind: "assistant" }), orchestrator, worker }
    },
  })
  const created = await request(project.path, "POST", automations, { ...definition, target: target(chat.id) })
  expect(created).toMatchObject({ status: 201, body: { nextRun: Date.UTC(2099, 0, 1) } })
  const invalidTarget = {
    status: 400,
    body: { error: [{ code: "custom", path: ["target", "sessionId"], message: expect.stringContaining("runtime contract") }] },
  }
  for (const session of [orchestrator, worker]) {
    const replacement = { target: target(session.id) }
    expect(await request(project.path, "POST", automations, { ...definition, ...replacement })).toMatchObject(invalidTarget)
    expect(await request(project.path, "PATCH", automations + "/" + created.body.id, {
      ...replacement, expectedRevisionId: created.body.revisionId,
    })).toMatchObject(invalidTarget)

    // Model an immutable revision accepted before target validation was introduced.
    const id = Identifier.ascending("automation")
    const due = Date.UTC(2025, 0, 1)
    Database.immediateTransaction(db => {
      const legacy = db.insert(AutomationTable).values({
        ...definition, id, definition_id: id, revision: 1, kind: "recurring", scope: "session",
        project_id: session.projectID, session_id: session.id, time_created: due - 1000,
        recurrence: "DTSTART:20250101T000000Z\nRRULE:FREQ=DAILY;COUNT=1",
      }).returning().get()
      ensureScheduledAutomationFireFrontierInTransaction(db, legacy, due, legacy.time_created)
    })
    await AutomationService.runDueNow()
    const error = `SessionRuntimeContractMissingError: Session message runtime contract missing for ${session.id} (${session.kind})`
    expect(AutomationService.listFireHistory(id)).toMatchObject([{
      origin: "scheduled", scheduledDueAt: due, state: "failed", attemptCount: 1, retryAt: null,
      runs: [{ sessionId: session.id, outcome: "failed", error }],
    }])
    const paused = await AutomationService.update({ id, expectedRevisionId: id, status: "paused" })
    expect(paused.status).toBe("paused")
    expect(await request(project.path, "PATCH", automations + "/" + id, {
      status: "active", expectedRevisionId: paused.revisionId,
    })).toMatchObject(invalidTarget)
    const [run] = await AutomationService.runNow(id, "legacy")
    expect(run).toMatchObject({ outcome: "failed", session: { id: session.id }, error })
    expect(AutomationService.listFireHistory(id).find(fire => fire.fireId === run!.fireId)).toMatchObject({
      origin: "manual_api", state: "failed", attemptCount: 1, retryAt: null,
    })

    const failure = new SessionRuntimeContractMissingError({
      message: "The bound runtime ended after activation", sessionID: session.id, sessionKind: session.kind, reason: "missing",
    })
    using _wake = AutomationService.TestHooks.installWakeExecutor(async input => ({
      sessionID: input.sessionID!, messageID: input.messageID!,
      activation: Promise.resolve({ owner: new AbortController().signal }),
      completion: Promise.resolve({ ok: false as const, error: failure.message }),
    }))
    expect(await AutomationService.runNow(id, "after-activation")).toMatchObject([
      { outcome: "failed", error: "Scheduled Automation Session wake failed: " + failure.message },
    ])
    expect(AutomationService.remove(id, paused.revisionId)).toEqual({ id, name: definition.name })
  }
  using _provider = AutomationService.TestHooks.installWakeExecutor(async input => ({
    sessionID: input.sessionID!, messageID: input.messageID!,
    activation: Promise.resolve({ owner: new AbortController().signal }),
    completion: Promise.resolve({ ok: false as const, error: "Provider temporarily unavailable", retryable: true }),
  }))
  expect(await AutomationService.runNow(created.body.id, "transient")).toMatchObject([
    { outcome: "retry_wait", session: { id: chat.id } },
  ])
}, 120_000)

test("EJ-02: a competing first open and reopen return the winning occurrence in the published 409", async () => {
  await using project = await memoryProject()
  await writeControlledProject(project.path, model, "http://127.0.0.1:1/v1")
  const mission = await provideInitializedProjectExecution({
    directory: project.path,
    fn: () => ensureMissionSession({
      missionID: "ej-race", defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    }),
  })
  const { missionID, id: sessionID } = mission
  using _loop = SessionWake.TestHooks.installWakeLoopExecutor(async () => undefined)
  const wake = (requestID: string) => request(project.path, "POST", "/mission/wake", {
    missionID, requestID, text: "Open " + requestID, productPillar: "work", expertSquadIDs: ["base"],
    model: model.providerID + "/" + model.modelID,
  })
  for (const phase of ["first", "reopen"]) {
    const requestID = phase + "-late"
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    using _hold = MissionExecutionClosureTestHooks.installBeforeOperatorWakeBundleCommit(input => {
      if (input.requestID !== requestID) return
      ready.resolve()
      return release.promise
    })
    const delayed = wake(requestID)
    try {
      await Promise.race([ready.promise, delayed.then(result => { throw new Error("Early wake " + result.status) })])
      const winningRequest = phase + "-winner"
      const winner = await wake(winningRequest)
      expect(winner).toMatchObject({ status: 200, body: { sessionID, missionID } })
      const opened = currentMissionExecutionClosure(sessionID)!
      expect(opened).toMatchObject({ state: "opened", requestID: winningRequest })
      release.resolve()
      const conflict = await delayed
      expect(conflict).toMatchObject({
        status: 409,
        body: { name: "MissionExecutionOccurrenceConflictError", data: {
          missionID, sessionID, requestID, winningEventID: opened.eventID,
        } },
      })
      conforms(document, "mission.wake", conflict)
      expect(await wake(winningRequest)).toEqual(winner)
      if (phase === "first") {
        expect(await request(project.path, "POST", "/mission/" + missionID + "/abort", {
          surface: "api", reason: "Close this occurrence",
        })).toEqual({ status: 200, body: true })
      }
    } finally {
      release.resolve()
      await delayed
    }
  }
  const history = Database.use(db => db.select({ type: ProtocolEventTable.type }).from(ProtocolEventTable)
    .where(eq(ProtocolEventTable.aggregate_id, sessionID)).orderBy(ProtocolEventTable.seq).all())
  expect(history.map(row => row.type).filter(type => type.startsWith("mission.execution."))).toEqual([
    "mission.execution.opened", "mission.execution.closing", "mission.execution.closed", "mission.execution.opened",
  ])
  const scheduled = await AutomationService.create({ ...definition, target: target(sessionID) })
  expect(await AutomationService.runNow(scheduled.id)).toMatchObject([{ outcome: "succeeded", session: { id: sessionID } }])
}, 90_000)

test("EJ-03: a two-project Run Now receipt survives rename and deletion with its original runs", async () => {
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await using first = await memoryProject("ej-first")
    await using second = await memoryProject("ej-second")
    const projectIds = []
    for (const directory of [first.path, second.path]) {
      await writeControlledProject(directory, model, provider.apiURL)
      projectIds.push(await Instance.provide({ directory, fn: () => Instance.project.id }))
    }
    const { id, revisionId } = await AutomationService.create({
      ...definition, target: { scope: "project", projectIds }, model,
    })
    const url = automations + "/" + id
    const run = (requestID: string) => request(first.path, "POST", url + "/run", { requestID })
    const original = await run("accepted")
    expect(original.status).toBe(200)
    expect(original.body).toHaveLength(2)
    for (const targetProjectId of projectIds) {
      expect(original.body).toContainEqual(expect.objectContaining({
        id: expect.any(String), targetProjectId, outcome: "succeeded", completedAt: expect.any(Number),
        fireId: original.body[0].fireId,
      }))
    }
    const renamed = await AutomationService.update({ id, expectedRevisionId: revisionId, name: "Renamed" })
    expect(await run("accepted")).toEqual(original)
    expect(AutomationService.remove(id, renamed.revisionId)).toEqual({ id, name: renamed.name })
    expect(await run("accepted")).toEqual(original)
    expect(await run("fresh")).toMatchObject({ status: 404, body: { name: "NotFoundError" } })
    expect(AutomationService.listFireHistory(id)).toMatchObject([{
      origin: "manual_api", automationRevisionId: revisionId, fireId: original.body[0].fireId,
      state: "succeeded", attemptCount: 1,
    }])
  } finally {
    await provider.server.stop(true)
  }
}, 120_000)

test("EJ-04: explicit DATE-TIME in either parameter order preserves instants, serialization and replay", async () => {
  const daily = "\nRRULE:FREQ=DAILY;COUNT=2"
  const utc = "DTSTART:20261229T133715Z" + daily
  const explicit = "DTSTART;VALUE=DATE-TIME:20261229T133715Z" + daily
  expect(Recurrence.normalize(explicit)).toBe(utc)
  expect(Recurrence.nextRun(explicit, 0)).toBe(Date.UTC(2026, 11, 29, 13, 37, 15))
  const local = ":20990101T090000" + daily
  const canonical = "DTSTART;TZID=Asia/Shanghai" + local
  const forms = [
    "DTSTART;VALUE=DATE-TIME;TZID=Asia/Shanghai" + local,
    "DTSTART;TZID=Asia/Shanghai;VALUE=DATE-TIME" + local,
    canonical,
  ]
  await using project = await memoryProject()
  const body = { ...definition, target: { scope: "global" }, requestID: "ej-anchor" }
  const [first, ...replays] = await Promise.all(forms.map(recurrence =>
    request(project.path, "POST", automations, { ...body, recurrence })))
  expect(first).toMatchObject({ status: 201, body: { nextRun: Date.UTC(2099, 0, 1, 1) } })
  expect(replays).toEqual([first, first])
  const secondRule = "\nRRULE:FREQ=WEEKLY;COUNT=3"
  for (const form of forms) {
    expect(Recurrence.normalize(form + secondRule)).toBe(canonical + secondRule)
  }
  const edited = await request(project.path, "PATCH", automations + "/" + first!.body.id, {
    expectedRevisionId: first!.body.revisionId, recurrence: forms[1],
  })
  expect(edited).toMatchObject({ status: 200, body: { recurrence: canonical, nextRun: first!.body.nextRun } })
  expect(AutomationService.listFireHistory(first!.body.id)).toMatchObject([
    { state: "scheduled", scheduledDueAt: first!.body.nextRun, automationRevisionId: edited.body.revisionId },
  ])
}, 60_000)

test("EJ-04: invalid start cardinality, timezone, type and wall time return typed recurrence errors", () => {
  for (const start of [
    "DTSTART;VALUE=DATE-TIME:20261229T133715",
    "DTSTART;VALUE=DATE:20261229",
    "DTSTART;TZID=Asia/Shanghai;VALUE=DATE-TIME:20261229T133715Z",
    "DTSTART;VALUE=DATE-TIME;TZID=America/New_York:20270314T023000",
    "DTSTART;VALUE=DATE-TIME;TZID=Invalid/Zone:20261229T133715",
    "DTSTART;VALUE=DATE-TIME;VALUE=DATE-TIME:20261229T133715Z",
    "DTSTART:20261229T133715Z,20261230T133715Z",
    "DTSTART:20261229T133715Z\nDTSTART;VALUE=DATE-TIME:20261230T133715Z",
    "RDATE:20261229T133715Z",
  ]) {
    expect(() => Recurrence.normalize(start + "\nRRULE:FREQ=DAILY")).toThrow(InvalidAutomationRecurrenceError)
  }
})

test("EJ-05: goal mutations reject isolated surrogates and persist trimmed multilingual text", async () => {
  await using project = await memoryProject()
  const session = await Instance.provide({ directory: project.path, fn: () => Session.create({ kind: "assistant" }) })
  const route = "/continuous-goal/chat/" + session.id
  const create = { requestID: "create", objective: "  校验 🛰️ launch  ", turnBudget: 2 }
  const invalid = (field: string) => ({
    status: 400, body: { error: [{ path: [field], message: LONE_SURROGATE_MESSAGE }] },
  })
  for (const objective of ["high \ud800", "low \udc00"]) {
    expect(await request(project.path, "POST", route, { ...create, objective })).toMatchObject(invalid("objective"))
  }
  expect(await request(project.path, "POST", route, { ...create, requestID: "\ud800" })).toMatchObject(invalid("requestID"))
  const created = await request(project.path, "POST", route, create)
  expect(created).toMatchObject({ status: 200, body: { status: "active", objective: create.objective.trim() } })
  const update = {
    requestID: "pause", status: "paused", goalID: created.body.id,
    expectedRevision: created.body.revision, reason: "  等待 🚀 review  ",
  }
  for (const reason of ["high \ud83d", "low \udfff"]) {
    expect(await request(project.path, "PATCH", route, { ...update, reason })).toMatchObject(invalid("reason"))
  }
  const paused = await request(project.path, "PATCH", route, update)
  expect(paused).toMatchObject({
    status: 200, body: { status: "paused", reason: update.reason.trim(), objective: create.objective.trim() },
  })
  expect(new Set([created.body.revision, paused.body.revision]).size).toBe(2)
  expect(await request(project.path, "GET", route)).toEqual(paused)
  const historical = { ...paused.body, objective: "\ud800", reason: "\ud83d" }
  expect(ContinuousGoalView.parse(historical)).toEqual(historical)
}, 60_000)

test("EJ-06: the generated delete response validates protected memory and foreign origin denials", async () => {
  await using project = await memoryProject()
  const projectId = await Instance.provide({ directory: project.path, fn: () => Instance.project.id })
  const before = ProjectMemory.read(projectId)
  const fileID = ProjectMemory.TestHooks.documentFile(projectId)
  const prefix = "/panel/knowledge/memory/"
  const operation = "panel.knowledge.memory.delete"
  const denied = await request(project.path, "DELETE", prefix + fileID)
  expect(denied).toMatchObject({
    status: 403, body: { name: "ProtectedProjectMemoryError", data: { code: "protected_project_memory", fileID } },
  })
  conforms(document, operation, denied)
  expect(ProjectMemory.read(projectId)).toMatchObject({ revision: before.revision, content: before.content })

  const note = Memory.writeFile({ projectId, source: "user", title: "My note", content: "Private research" })
  const origin = "https://untrusted.example"
  const response = await Server.App().request(prefix + note.id, {
    method: "DELETE", headers: { origin, "x-opencorvus-directory": project.path },
  })
  const forbidden = { status: response.status, body: await response.json() }
  expect(forbidden).toMatchObject({ status: 403, body: { name: "RequestOriginForbiddenError", data: { origin } } })
  conforms(document, operation, forbidden)
  expect(await request(project.path, "DELETE", prefix + note.id)).toEqual({ status: 200, body: { ok: true } })
}, 60_000)
