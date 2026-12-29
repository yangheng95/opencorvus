import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import { GlobalBus } from "@/bus/global"
import fs from "node:fs/promises"
import path from "node:path"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { SessionEventLog } from "@/session/event-log"
import { ROLLOUT_HYDRATION_KEY } from "@/session/rollout-hydration"
import { ensureMissionSession } from "@/mission/session"
import { ensureMissionDeleteRetentionIntentInTransaction } from "@/mission/retention-facts"
import { resumeMissionDeleteRetention } from "@/mission/retention"
import * as deletion from "@/session/deletion-cleanup"
import * as managed from "@/worktree/managed-session-owner"
import { Ownership } from "@/engine/ownership"
import { ProjectIdentityConvergence } from "@/project/identity-convergence"
import { ProjectTable } from "@/project/project.sql"
import { afterEach, expect, spyOn, test } from "bun:test"
import { awaitSessionPromptFinishedInScope, cancelSessionPromptInScope } from "@/engine/cancellation-scope"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { closeProjectDeletionRegistryAdmission } from "@/project/deletion-registry"
import { deleteProject } from "@/project/delete"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { SessionInboxRunner } from "@/session/inbox-runner"
import { SessionStatus } from "@/session/status"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { createExecutionCancellationOrigin } from "@/session/prompt/cancellation"
import { SessionDeletionRuntimeNotSettledError } from "@/session/deletion-cleanup"
import { Database, sql, NotFoundError } from "@/storage/db"
import { EngineService } from "@/task-api"
import { createEngineGitCheckpointTask } from "./fixture/engine-git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => { await Instance.disposeAll(); await resetMemoryDatabase() })

async function projectTest(run: (session: Session.Info) => Promise<void>) {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => run(await Session.create({ kind: "assistant" })) })
}

const user = (sessionID: string) => Session.updateMessage({
  id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "chat",
  time: { created: Date.now() }, model: { providerID: "local", modelID: "test" },
})

test("a joined durable release retry publishes the exact aborted input and admits a successor", () =>
  projectTest(async session => {
    const { id, directory } = session
    const input = await user(id)
    const owner = SessionPromptState.start(id, directory)!
    SessionPromptState.beginExecutionOccurrence(id, input.id, owner)
    const scope = { session, settleBeforeReuse: true, origin: createExecutionCancellationOrigin({
      actor: "user", source: "session.abort", surface: "test", targetSessionID: id, reason: "stop this input",
    }) }
    const receipt = cancelSessionPromptInScope(scope)!
    const fault = Object.assign(new Error("interrupted release"), { code: "SQLITE_IOERR" })
    using release = spyOn(SessionPromptOwner, "releaseWithInboxWake").mockImplementationOnce(() => { throw fault })
    await expect(SessionPromptState.finish(id, owner, directory)).rejects.toBe(fault)
    await expect(receipt.finished).rejects.toBe(fault)
    expect(cancelSessionPromptInScope(scope)).toBe(receipt)
    const successor = SessionPromptState.startExclusive(id, directory, AbortSignal.timeout(5_000))
    expect(await awaitSessionPromptFinishedInScope({ session })).toBe(true)
    expect(release).toHaveBeenCalledTimes(2)
    expect(receipt.outcome).toBe("succeeded")
    const next = await successor
    expect(SessionPromptState.promptOwner(id)).toBe(next!)
    const type = SessionStatus.Event.Status.type
    expect(ProtocolStore.latestSessionOccurrenceEvent(id, type, input.id)?.payload).toMatchObject({
      inputMessageID: input.id, status: { type: "terminal", reason: "aborted" },
    })
    expect(Database.use(db => db.get<{ terminals: number }>(sql`SELECT count(*) AS terminals FROM protocol_event
      WHERE type=${type} AND aggregate_id=${id} AND json_extract(payload,'$.status.type')='terminal'`)))
      .toEqual({ terminals: 1 })
    await SessionPromptState.finish(id, next, directory)
  }))

test("a failed inbox close preserves the generation and hands off its exact wake on retry", () =>
  projectTest(async ({ id, directory }) => {
    const owner = SessionPromptState.start(id, directory)!
    const generation = SessionPromptOwner.current(id)!.generation
    const queued = SessionInbox.enqueue({ sessionID: id, lane: "next_turn", parts: [{ type: "text", text: "later" }] }, { wakeup: true })
    const fault = new Error("close interrupted")
    using close = spyOn(SessionPromptOwner, "beginInboxClose").mockImplementationOnce(() => { throw fault })
    using handoff = spyOn(SessionInboxRunner, "wakeReleased").mockReturnValue(true)
    await expect(SessionPromptState.finish(id, owner, directory)).rejects.toBe(fault)
    expect(SessionPromptState.pendingOwnerReleases()).toContainEqual({ sessionID: id, generation, error: fault, attempts: 1 })
    expect(await SessionPromptState.finish(id, undefined, directory)).toBe(true)
    expect(close).toHaveBeenCalledTimes(2)
    expect(handoff.mock.calls).toEqual([[id, directory, queued.view.revision]])
    expect(SessionPromptOwner.pendingHandoff(id)).toBe(queued.view.revision)
  }))

test("generation loss leaves the previously admitted local input intact", () =>
  projectTest(async ({ id, directory }) => {
    const first = await user(id)
    const second = await user(id)
    const owner = SessionPromptState.start(id, directory)!
    SessionPromptState.beginExecutionOccurrence(id, first.id, owner)
    const current = SessionPromptOwner.current(id)!
    SessionPromptOwner.beginInboxClose(id, current.generation, "finish")
    expect(() => SessionPromptState.beginExecutionOccurrence(id, second.id, owner)).toThrow(SessionPromptOwner.GenerationLostError)
    expect(SessionStatus.executionOccurrence(id)).toMatchObject({ inputMessageID: first.id, owner })
    await SessionPromptState.finish(id, owner, directory)
  }))

test("Project deletion respects peer authority, fences admission, then commits following settlement", async () => {
  await using project = await memoryProject()
  const session = await Instance.provide({ directory: project.path, fn: () => Session.create({ kind: "assistant" }) })
  const target = { sessionID: session.id, directory: session.directory, projectID: session.projectID }
  const peer = SessionPromptOwner.acquire(target).authority
  const info = Project.get(session.projectID)!
  const origin = { actor: "user", source: "project.delete", surface: "api", requestID: "peer", reason: "delete" } as const
  await expect(deleteProject(info, origin)).rejects.toMatchObject({
    name: "ProjectDeletePendingError", data: { stage: "runtime-settlement" },
  })
  expect(SessionPromptOwner.current(session.id)?.generation).toBe(peer.generation)
  expect(SessionPromptOwner.release(peer)).toBe(true)
  {
    using fence = closeProjectDeletionRegistryAdmission(info.id)
    expect(fence.projectID).toBe(info.id)
    expect(() => SessionPromptOwner.acquire(target)).toThrow(Project.DurableAdmissionClosedError)
    await expect(Project.setPinned({ projectID: info.id, pinned: true })).rejects.toMatchObject({ name: "ProjectDurableAdmissionClosedError" })
  }
  const pinned = await Project.setPinned({ projectID: info.id, pinned: true })
  expect(pinned.time).toMatchObject({ updated: info.time.updated, pinned: expect.any(Number) })
  expect(await deleteProject(pinned, origin)).toMatchObject({ ok: true, projectID: info.id })
})

test("unknown liveness blocks destruction and an exact dead owner is recovered for physical deletion", () =>
  projectTest(async session => {
    const task = { sessionID: session.id, directory: session.directory, projectID: session.projectID }
    const owner = SessionPromptOwner.acquire(task).authority
    {
      const live = SessionPromptOwner.TestHooks.installOwnerObservation(() => "unknown_live")
      try {
        expect(() => SessionPromptOwner.settleForDeletion([session.id])).toThrow(SessionDeletionRuntimeNotSettledError)
        expect(SessionPromptOwner.current(session.id)?.generation).toBe(owner.generation)
      } finally { live[Symbol.dispose]() }
    }
    const dead = SessionPromptOwner.TestHooks.installOwnerObservation(() => "dead_or_reused")
    try {
      expect(await EngineService.deleteSession(session.id, { projectID: session.projectID }))
        .toMatchObject({ status: "physically_deleted", sessionID: session.id })
    } finally { dead[Symbol.dispose]() }
  }))

test("snapshot creation binds the current Project directory and preserves chronology", () =>
  projectTest(async session => {
    const info = { ...session, id: Identifier.ascending("session"), slug: "imported" }
    for (const patch of [{ projectID: "foreign" }, { directory: "unregistered" }, { metadata: { rsiRunID: "foreign" } }]) {
      await expect(Session.importSnapshot({ info: { ...info, ...patch }, messages: [] }))
        .rejects.toMatchObject({ name: "HostProcessingFaultError" })
    }
    await Session.importSnapshot({ info, messages: [] })
    expect(await Session.get(info.id)).toMatchObject({ time: info.time, directory: info.directory, projectID: info.projectID })
  }))

test("archive and restore honor the supplied Project even outside the Instance", async () => {
  await using project = await memoryProject()
  const { taskID, projectID } = await Instance.provide({ directory: project.path, fn: async () => ({
    taskID: await createEngineGitCheckpointTask({ projectPath: project.path, title: "Archive scope" }),
    projectID: Instance.project.id,
  }) })
  for (const archived of [true, false]) {
    const mismatch = await EngineService.setTaskArchived(taskID, archived, { projectID: "foreign" }).catch(error => error)
    expect(NotFoundError.isInstance(mismatch)).toBe(true)
    expect(await Instance.provide({ directory: project.path,
      fn: () => EngineService.setTaskArchived(taskID, archived, { projectID, origin: {
        actor: "user", source: "task.archive", surface: "api", requestID: "archive", reason: "archive scoped Task",
      } }) })).toBe(true)
  }
})

test("legacy rollout skills become ordered entries and reversed admission conflicts", () =>
  projectTest(async ({ id: sessionID }) => {
    const payload = {
      control_kind: "skill_surface_baseline",
      agent: "coding",
      tool_id: "skill",
      baseline_names: ["b", "a"],
      stable_section: "delivered",
      [ROLLOUT_HYDRATION_KEY]: {
        version: 4,
        event_count: 1,
        messages: [],
        resources: { artifacts: [], files: [] },
        outputs: [],
      },
    }
    await SessionEventLog.importJsonl(sessionID, JSON.stringify({
      version: 1, session_id: "old", seq: 1, kind: "session_control", ref_id: "coding:skill", time_created: 2, payload,
    }))
    const baselineEntries = ["b", "a"].map(name => ({ name, description: "" }))
    expect(SessionRuntimeContext.loadSkillSurfaceBaseline(sessionID, "coding", "skill")).toEqual({
      stableSection: "delivered", baselineEntries,
    })
    expect(() => Database.immediateTransaction(db => SessionRuntimeContext.commitSkillSurfaceBaseline(db, {
      sessionID, agent: "coding", toolID: "skill", stableSection: "delivered", baselineEntries: baselineEntries.toReversed(),
    }))).toThrow("Skill baseline changed before reply admission")
  }))

test("Mission retry after a committed tombstone records completion only after worktree cleanup", () =>
  projectTest(async ({ directory, projectID }) => {
    const missionID = "mission-retained-cleanup"
    const session = await ensureMissionSession({ missionID, defaultCwd: directory, productPillar: "code", heldExpertSquadIDs: ["base"] })
    const sessionID = session.id
    const intent = Database.immediateTransaction(db => ensureMissionDeleteRetentionIntentInTransaction(db, {
      sessionID, missionID, requestID: "cleanup", provenance: { kind: "request", surface: "api", reason: "retire" },
    }))
    const residue = [{ path: "worktree", message: "locked" }]
    using cleanup = spyOn(deletion, "cleanupSessionWorktrees").mockResolvedValueOnce(residue)
    const resume = () => resumeMissionDeleteRetention({ sessionID, projectID })
    expect(await resume()).toMatchObject({ status: "residue", intent, cleanup: { status: "tombstoned", residue } })
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const complete = await resume()
    expect(complete).toMatchObject({ status: "completed", intent, cleanup: { sessionID, residue: [] } })
    expect(await resume()).toEqual(complete)
    expect(cleanup).toHaveBeenCalledTimes(2)
  }))

test("worktree cleanup retry preserves the renewed marker of the successor", () =>
  projectTest(async ({ id: sessionID, directory }) => {
    const taskID = Identifier.ascending("task")
    const target = { taskID, sessionID, primaryWorktreeDir: Instance.worktree, worktreeDir: directory }
    const owner = SessionPromptState.start(sessionID, directory)!
    await Ownership.Worktree.record({ ...target, now: 101 })
    const receipt = SessionPromptState.cancelOwned(sessionID, directory, owner, {
      origin: createExecutionCancellationOrigin({
        actor: "user", source: "session.abort", surface: "test", targetSessionID: sessionID, reason: "retire predecessor",
      }),
    })!
    const fault = new Error("marker busy")
    using release = spyOn(managed, "releaseManagedWorktreeSessionOwner").mockImplementationOnce(async () => {
      await Ownership.Worktree.record({ ...target, now: 202 })
      throw fault
    })
    await expect(SessionPromptState.finish(sessionID, owner, directory)).rejects.toBe(fault)
    await receipt.finished
    expect(release).toHaveBeenCalledTimes(1)
    expect((await Ownership.Worktree.snapshot(Instance.worktree)).entries).toMatchObject([
      { status: "valid", marker: { sessionID, createdAt: 202 } },
    ])
    expect((await Ownership.Worktree.releaseOwner(target)).released).toMatchObject([{ taskID, sessionID }])
  }))

test("a duplicate Project with a pinned Session returns the exact immutable identity conflict", () =>
  projectTest(async ({ id: sessionID, projectID, directory }) => {
    const canonicalProjectID = "canonical-" + crypto.randomUUID()
    Database.immediateTransaction(db => {
      db.insert(ProjectTable).values({ id: canonicalProjectID, worktree: directory, sandboxes: [],
        time_created: 10, time_updated: 10 }).run()
      SessionEventLog.appendInTransaction(db, {
        sessionID, kind: "session_control", refID: "genome-pin:" + sessionID,
        payload: { control_kind: "genome_pin", project_id: projectID },
      })
    })
    await expect(ProjectIdentityConvergence.converge({ worktree: directory, canonicalProjectID })).rejects.toMatchObject({
      name: "ProjectIdentityConvergenceConflictError",
      data: { message: `Immutable genome pin in Session ${sessionID} references duplicate Project ${projectID}` },
    })
  }))

test("alias registration between observation and convergence conflicts with the full registry projection", () =>
  projectTest(async ({ projectID, directory }) => {
    const duplicate = "duplicate-" + crypto.randomUUID()
    Database.immediateTransaction(db => db.insert(ProjectTable).values({
      id: duplicate, worktree: directory, sandboxes: [], time_created: 10, time_updated: 10,
    }).run())
    const alias = path.join(directory, "new-alias")
    const interleave = ProjectDirectoryAdmission.TestHooks.installAfterDurableAcquire(() => {
      Database.immediateTransaction(db => db.run(sql`UPDATE project SET sandboxes=${JSON.stringify([alias])} WHERE id=${duplicate}`))
    })
    try {
      await expect(ProjectIdentityConvergence.converge({ worktree: directory, canonicalProjectID: projectID }))
        .rejects.toMatchObject({ name: "ProjectIdentityConvergenceConflictError",
          data: { message: `Expected one unchanged duplicate Project occurrence set for ${directory}` } })
      expect(Project.get(duplicate)?.sandboxes).toEqual([alias])
    } finally { interleave[Symbol.dispose]() }
  }))

test("ordinary sandbox rollback emits one committed update and is idempotent", async () => {
  await using sandbox = await memoryProject()
  await projectTest(async ({ projectID }) => {
    await Project.addSandbox(projectID, sandbox.path)
    await Database.awaitEffectIdle(10_000)
    const updates: string[][] = []
    const observe = (event: { payload: { type: string; properties: unknown } }) => {
      if (event.payload.type !== Project.Event.Updated.type) return
      const info = Project.Info.parse(event.payload.properties)
      if (info.id === projectID) updates.push(info.sandboxes)
    }
    GlobalBus.on("event", observe)
    try {
      const equivalent = process.platform === "win32" ? sandbox.path.toUpperCase() : sandbox.path + "/"
      const first = await Project.removeSandbox(projectID, equivalent)
      expect(await Project.removeSandbox(projectID, sandbox.path)).toEqual(first)
      await Database.awaitEffectIdle(10_000)
      expect(updates).toEqual([[]])
    } finally { GlobalBus.off("event", observe) }
  })
})

test("icon discovery rechecks its original worktree after asynchronous discovery", () =>
  projectTest(async ({ directory, projectID }) => {
    const file = path.join(directory, "favicon.svg")
    await fs.writeFile(file, "<svg/>")
    const project = Project.get(projectID)!
    const discovery = Project.discover(project)
    Database.immediateTransaction(db => db.run(sql`UPDATE project SET worktree=${directory + "-moved"} WHERE id=${projectID}`))
    await expect(discovery).rejects.toMatchObject({ name: "ProjectDirectoryOccurrenceChangedError" })
  }))
