import { afterEach, expect, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import { ControlMessageInput } from "@/control/message-schema"
import { recoverStartedTaskExecutions } from "@/engine/host-recovery"
import { CreateTaskInput, TaskMessageInput } from "@/engine/model-task"
import { Identifier } from "@/id/id"
import { closeMissionExecutionOperation, currentMissionExecutionClosure } from "@/mission/execution-closure"
import { missionRecord, missionStatusRecord } from "@/mission/projection"
import { commitMissionArchiveRetention, requestMissionDeleteRetention } from "@/mission/retention"
import { MissionPendingPrompt } from "@/mission/schema"
import { ensureMissionSession, listMissionSessions } from "@/mission/session"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Question } from "@/question"
import { AutomationService } from "@/scheduler/automation-service"
import { projectAutomationInTransaction } from "@/scheduler/automation-projection"
import { AutomationTable } from "@/scheduler/automation.sql"
import { Server } from "@/server/server"
import { Message, Session } from "@/session"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { MessageStore } from "@/session/message-store"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionRewind } from "@/session/rewind"
import { SessionStatus } from "@/session/status"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { Snapshot } from "@/snapshot"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { openMissionThroughRealWake } from "./fixture/mission-opened"
import { snapshotStep } from "./fixture/snapshot-step"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
}, 120_000)

function projectTest(name: string, run: (directory: string) => Promise<void>) {
  test(name, async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: () => run(project.path) })
  }, 480_000)
}

function post(directory: string, route: string, data: object) {
  return runOutsideInstanceContext(() => Server.App().request(route, {
    method: "POST",
    headers: { "x-opencorvus-directory": directory, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }))
}

function mission(directory: string, missionID: string) {
  return ensureMissionSession({ defaultCwd: directory, productPillar: "work", missionID, heldExpertSquadIDs: ["base"] })
}

function user(sessionID: string) {
  return Session.updateMessage({
    sessionID, id: Identifier.ascending("message"), author: "user", agent: "work", role: "user",
    model: { providerID: "test", modelID: "wave102" }, time: { created: Date.now() },
  })
}

async function assistant(session: Session.Info) {
  const parent = await user(session.id)
  const message: Message.Assistant = {
    id: Identifier.ascending("message"), sessionID: session.id, parentID: parent.id,
    role: "assistant", author: "work", agent: "work", providerID: "test", modelID: "wave102",
    path: { cwd: session.directory, root: session.directory }, cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  }
  await Session.updateMessage(message)
  return message
}

projectTest("BQ-03 public abort returns the exact preparation receipt while another input is streaming", async directory => {
  const session = await Session.create({ kind: "assistant", title: "Scoped stop" })
  const active = await user(session.id)
  const owner = SessionPromptState.start(session.id, directory)!
  owner.addEventListener("abort", () => void SessionPromptState.finish(session.id, owner, directory), { once: true })
  try {
    SessionPromptState.beginExecutionOccurrence(session.id, active.id, owner)
    await SessionStatus.set(session.id, { type: "streaming" }, { promptGenerationOwner: owner })
    const expectedInputMessageID = Identifier.ascending("message")
    const withdrawn = new AbortController()
    const stop = () => post(directory, `/session/${session.id}/abort`, { expectedInputMessageID })
    {
      using pending = SessionInboxRunner.preparing(session, reason => withdrawn.abort(reason), expectedInputMessageID)
      expect(await (await stop()).json()).toBe(true)
      expect(withdrawn.signal.reason).toMatchObject({ source: "dispatch_preparation" })
    }
    expect(await (await stop()).json()).toBe(false)
    expect(SessionStatus.getExecution(session.id, active.id)).toEqual({ type: "streaming" })
    await SessionStatus.set(session.id, { type: "terminal", reason: "completed" }, { promptGenerationOwner: owner })
  } finally {
    await SessionPromptState.finish(session.id, owner, directory)
  }
})

projectTest("BQ-02 an old archive confirmation conflicts before close and before delete admission", async directory => {
  const session = await mission(directory, "archive-race")
  const target = { sessionID: session.id, missionID: session.missionID }
  const provenance = { kind: "request", surface: "api", reason: "Archive review" } as const
  const closed = await closeMissionExecutionOperation({ ...target, source: "mission.archive", requestID: "archive", provenance })
  const expectedArchivedAt = (await Session.get(session.id)).time.archived!
  expect(expectedArchivedAt).toBeGreaterThan(0)
  expect(await commitMissionArchiveRetention({
    ...target, archived: false, expectedClosureEventID: closed.eventID,
  })).toMatchObject({ status: "committed" })
  const opened = await openMissionThroughRealWake({ ...target, requestID: "resume", source: "mission.wake" })
  const stale = { ...target, expectedArchivedAt, requestID: "stale-delete", provenance }
  const conflict = { name: "ArchiveTargetChangedError", data: { expectedArchivedAt, actualArchivedAt: null } }
  await expect(closeMissionExecutionOperation({ ...stale, source: "mission.delete" })).rejects.toMatchObject(conflict)
  await expect(requestMissionDeleteRetention({ ...stale, expectedClosureEventID: closed.eventID })).rejects.toMatchObject(conflict)
  expect(currentMissionExecutionClosure(session.id)).toEqual(opened)
})

projectTest("BQ-09 and BQ-16 Mission projections track a physical owner and search literal path characters", async directory => {
  const current = await mission(directory, "peer-visible")
  const other = await mission(directory, "peer-other")
  await Session.setTitle({ sessionID: current.id, title: "Review 30%_done\\notes" })
  await Session.setTitle({ sessionID: other.id, title: "Review 300XdoneXnotes" })
  const search = async (search: string) => (await Array.fromAsync(listMissionSessions({ search }))).map(item => item.id)
  for (const term of ["30%", "%_done", "done\\notes", "peer-visible"]) expect(await search(term)).toEqual([current.id])
  expect(await search("Review\0suffix")).toEqual([])
  const scope = { directory, projectID: current.projectID, sessionID: current.id }
  const input = await user(current.id)
  const { authority } = SessionPromptOwner.acquire(scope)
  try {
    SessionPromptOwner.setExecutionInput(authority, input.id)
    expect(missionRecord(current)).toMatchObject({ interruptible: true })
    expect(missionStatusRecord(current)).toMatchObject({ status: "running" })
  } finally {
    SessionPromptOwner.release(authority)
  }
  expect(missionStatusRecord(current)).toMatchObject({ status: "inactive" })
})

projectTest("BQ-07 and BQ-08 a paused edit replays its exact receipt during the resumed revision's running Fire", async () => {
  const original = await AutomationService.create({
    name: "Receipt", prompt: "Review changes", target: { scope: "project", projectIds: [Instance.project.id] },
    recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
  })
  const edit = { id: original.id, expectedRevisionId: original.revisionId, status: "paused" as const }
  const paused = await AutomationService.update(edit, "pause")
  expect(paused).toMatchObject({ status: "paused", nextRun: null })
  expect(AutomationService.list().find(row => row.id === original.id)).toEqual(paused)
  const resumed = await AutomationService.update({
    id: original.id, expectedRevisionId: paused.revisionId, status: "active",
    recurrence: "DTSTART:20990201T000000Z\nRRULE:FREQ=DAILY",
  }, "resume")
  expect(resumed.nextRun).toBe(Date.UTC(2099, 1, 1))
  const owner = "wave102-manual"
  const job = AutomationService.TestHooks.claim(original.id, owner, Date.now(), true)!
  expect(job).toMatchObject({ revision_id: resumed.revisionId, pending_state: "running" })
  expect(await AutomationService.update(edit, "pause")).toEqual(paused)
  const historical = Database.readSnapshot(db => {
    const revision = db.select().from(AutomationTable).where(eq(AutomationTable.id, paused.revisionId)).get()!
    return projectAutomationInTransaction(db, revision)
  })
  expect(historical).toMatchObject({ revision_id: paused.revisionId, next_run: null, pending_state: null, last_run: null })
  expect(AutomationService.list().find(row => row.id === original.id)).toMatchObject({
    revisionId: resumed.revisionId, pendingState: "running",
  })
})

projectTest("BQ-15 authored input preserves meaningful text and validates attachment-only requests", async directory => {
  const text = " \t\n"
  const attachments = [{ mime: "text/plain", url: "/attachment/project/file.txt" }]
  const task = { request: text, productPillar: "work", promptProfile: "base" }
  const message = { text, source: "api" }
  const control = { text, surface: "panel" }
  for (const result of [
    CreateTaskInput.safeParse(task), TaskMessageInput.safeParse(message),
    ControlMessageInput.safeParse(control), MissionPendingPrompt.safeParse({ text }),
  ]) expect(result.error?.issues[0]).toMatchObject({ code: "custom" })
  expect(CreateTaskInput.parse({ ...task, attachments }).attachments).toEqual(attachments)
  expect(TaskMessageInput.parse({ ...message, attachments }).attachments).toEqual(attachments)
  expect(ControlMessageInput.parse({ ...control, attachments }).attachments).toEqual(attachments)
  expect(TaskMessageInput.parse({ ...message, text: "  authored " }).text).toBe("  authored ")
  expect(MissionPendingPrompt.parse({ text: "  review " }).text).toBe("review")
  for (const [route, body] of [
    ["/mission/wake", { text, productPillar: "work" }],
    ["/gateway/control/message", { text }],
  ] as const) expect((await post(directory, route, body)).status).toBe(400)
})

test("BQ-05 and BQ-06 cold recovery settles the abandoned frontier and exact failed Question calls", async () => {
  await using project = await memoryProject()
  const prepared = await Instance.provide({ directory: project.path, fn: async () => {
    async function setup(completed: boolean) {
      const session = await Session.create({ kind: "assistant", title: completed ? "Orphan" : "Interrupted" })
      const info = await assistant(session)
      const sessionID = session.id
      const tool = { messageID: info.id, callID: "question-call" }
      const question = (callID: string) => {
        const request = Question.Request.parse({
          id: Identifier.ascending("question"), sessionID, timeCreated: Date.now(), tool: { ...tool, callID },
          questions: [{ question: "Continue?", header: "Review", options: [] }],
        })
        Database.immediateTransaction(() => { Bus.publishOwnedInTransaction(Question.Event.Asked, request) })
        return request
      }
      const start = Date.now()
      const part = { id: Identifier.ascending("part"), sessionID, ...tool, type: "tool" as const, tool: "question" }
      await Session.updatePart({ ...part, state: { status: "running", input: {}, time: { start } } })
      const asked = question(tool.callID)
      const other = question("new-call")
      if (completed) {
        const failure = toolFailureCauseFromUnknown({
          error: new Error("Lost connection"), originSite: "question", classification: "tool-execution",
          kind: "interrupted", data: { sessionID },
        })
        await Session.updatePart({ ...part, state: { status: "error", input: {}, time: { start, end: Date.now() }, failure } })
        await Session.updateMessage({ ...info, finish: "stop", time: { ...info.time, completed: Date.now() } })
      }
      return { sessionID, projectID: session.projectID, messageID: info.id, asked, other }
    }
    return [await setup(true), await setup(false)]
  } })
  await Instance.disposeAll()
  const report = await recoverStartedTaskExecutions({ scopeProjectWorktree: project.path })
  expect(report).toMatchObject({ failures: [], initialized: 1 })
  await Instance.provide({ directory: project.path, fn: async () => {
    const [failedOrphan, liveInterrupted] = prepared
    // Already-failed question tool invocation is abandoned on cold recovery.
    const failedQuestions = Question.publicationHistory({
      projectID: failedOrphan!.projectID,
      sessionIDs: [failedOrphan!.sessionID],
    })
    expect(failedQuestions.find(item => item.request.id === failedOrphan!.asked.id)?.terminal).toMatchObject({
      type: "question.abandoned",
      properties: { requestID: failedOrphan!.asked.id, origin: "infrastructure" },
    })
    expect(failedQuestions.filter(item => !item.terminal).map(item => item.request.id)).toEqual([failedOrphan!.other.id])
    expect(await MessageStore.get({ sessionID: failedOrphan!.sessionID, messageID: failedOrphan!.messageID })).toMatchObject({
      info: { time: { completed: expect.any(Number) } },
      parts: [{ type: "tool", state: { status: "error" } }],
    })

    // CE-02: Live standalone pending question tool call survives cold recovery
    // in Question.list() while its ToolPart remains running until answered/rejected.
    const liveQuestions = Question.publicationHistory({
      projectID: liveInterrupted!.projectID,
      sessionIDs: [liveInterrupted!.sessionID],
    })
    expect(liveQuestions.find(item => item.request.id === liveInterrupted!.asked.id)?.terminal).toBeUndefined()
    expect((await Question.list()).map(item => item.id)).toContain(liveInterrupted!.asked.id)
    const liveMessage = await MessageStore.get({
      sessionID: liveInterrupted!.sessionID,
      messageID: liveInterrupted!.messageID,
    })
    expect(liveMessage.info.time.completed).toBeUndefined()
    expect(liveMessage.parts).toMatchObject([{ type: "tool", state: { status: "running" } }])
  } })
}, 300_000)

projectTest("BQ-05 a replaced generation rejects stale terminal writes and keeps its successor's assistant", async directory => {
  const session = await Session.create({ kind: "assistant", title: "Successor" })
  const sessionID = session.id
  const scope = { sessionID, projectID: session.projectID, directory }
  const stale = SessionPromptOwner.acquire(scope).authority
  const previous = await assistant(session)
  SessionPromptOwner.release(stale)
  const current = SessionPromptOwner.acquire(scope).authority
  try {
    const next = await assistant(session)
    expect(() => Session.completeInterruptedAssistant({
      sessionID, messageID: previous.id, recoveryGeneration: stale.generation,
    }, { completedAt: Date.now(), interruption: new Error("stale"), recoveredCoordinationPart: false }))
      .toThrow(SessionPromptOwner.GenerationLostError)
    expect(SessionPromptOwner.unfinishedAssistantMessageIDs(sessionID)).toEqual([next.id, previous.id])
    expect(SessionPromptOwner.current(sessionID)?.generation).toBe(current.generation)
  } finally {
    SessionPromptOwner.release(current)
  }
})

projectTest("BQ-12 consecutive rewinds follow Git, checkpoint and mixed paths, preserving external edits", async directory => {
  const session = await Session.create({ kind: "assistant", title: "Deeper rewind" })
  const sessionID = session.id
  const file = (name: string) => path.join(directory, name)
  const contents = () => Promise.all(["git.txt", "mixed.txt", "checkpoint.txt", "manual.txt"].map(name => readFile(file(name), "utf8")))
  const checkpoint = async (messageID: string, names: string[], from: string, to: string) => {
    for (const name of names) await writeFile(file(name), to)
    await FileCheckpoints.record({
      sessionID, messageID, tool: "write",
      files: names.map(name => ({
        filePath: file(name), existedBefore: true, beforeBytes: Buffer.from(from), afterBytes: Buffer.from(to),
        beforeMode: 0o644, afterMode: 0o644,
      })),
    })
  }
  for (const name of ["git.txt", "mixed.txt", "checkpoint.txt", "manual.txt"]) await writeFile(file(name), "one")
  const one = await user(sessionID)
  const first = await assistant(session)
  const tree = await Snapshot.trackRequired()
  await writeFile(file("git.txt"), "two")
  await writeFile(file("mixed.txt"), "two")
  for (const part of await snapshotStep(sessionID, first.id, tree)) await Session.updatePart(part)
  const two = await user(sessionID)
  await checkpoint(two.id, ["checkpoint.txt", "manual.txt"], "one", "two")
  const second = await assistant(session)
  const next = await Snapshot.trackRequired()
  await writeFile(file("git.txt"), "three")
  for (const part of await snapshotStep(sessionID, second.id, next)) await Session.updatePart(part)
  await checkpoint((await user(sessionID)).id, ["mixed.txt", "checkpoint.txt", "manual.txt"], "two", "three")
  const rewind = async (targetMessageID: string) => {
    const { previewToken } = await SessionRewind.preview(sessionID, targetMessageID)
    return SessionRewind.rewindAndFork({ sessionID, targetMessageID, applyFiles: true, expectedPreviewToken: previewToken })
  }
  expect(await rewind(two.id)).toMatchObject({ filesReverted: true, completeness: "complete" })
  expect(await contents()).toEqual(["two", "two", "two", "two"])
  await writeFile(file("manual.txt"), "external")
  expect(await rewind(one.id)).toMatchObject({ filesReverted: true, completeness: "partial", skippedFiles: ["manual.txt"] })
  expect(await contents()).toEqual(["one", "one", "one", "external"])
})
