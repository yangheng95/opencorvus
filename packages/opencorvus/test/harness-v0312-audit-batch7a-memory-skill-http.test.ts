import { afterEach, expect, spyOn, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { CrossSessionMemoryCoordinator } from "@/memory/cross-session-coordinator"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import { collectActiveGlobalSources, readStoredEnvelope } from "@/memory/global-user-memory-facts"
import { MemoryRolloutSummaryTable } from "@/memory/memory.sql"
import { toConsolidatedRolloutRefs } from "@/memory/organizer-document"
import { ProjectMemory } from "@/memory/project-memory"
import { ProjectMemoryOrganizer } from "@/memory/project-memory-organizer"
import { SessionRolloutMemory } from "@/memory/rollout-summary"
import { ensureMissionSession } from "@/mission/session"
import { ImplicitProject } from "@/project/implicit-project"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { acceptOccurrence } from "@/scheduler/event-acceptance"
import { EventJobFireTable, EventJobTable } from "@/scheduler/event.sql"
import { projectEventFireInTransaction } from "@/scheduler/event-projection"
import { recoverScheduledToolPart } from "@/scheduler/tool-recovery"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Skill } from "@/skill"
import { defaultSkillRefFromName } from "@/skill/default-skill-ref"
import { SkillManager } from "@/skill/manager"
import { SkillMount } from "@/skill/mounts"
import { Database, eq } from "@/storage/db"
import { executeScheduleToolInput } from "@/tool/schedule"
import { MissionSkillTool, SkillTool } from "@/tool/skill"
import { Tool } from "@/tool/tool"
import { missionOwner } from "./fixture/continuous-goal-owner"
import {
  configurePermissionProject,
  controlledMemoryReply,
  controlledProviderDefinition,
  startControlledStreamingProvider,
} from "./fixture/controlled-streaming-provider"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { persistedScheduleRequest } from "./fixture/schedule-request"

afterEach(resetMemoryDatabase)

for (const [loader, family, agent, base_role] of [
  [SkillTool, "production", "work", "general"],
  [MissionSkillTool, "mission", "mission", "mission"],
] as const) {
  test(`F-17 ${loader.id} preserves mount order for lists and ranks the best five search matches`, async () => {
    const names = ["audit-h", "audit-c", "audit-f", "audit-b", "audit-d", "audit-a", "audit-g", "audit-e"]
    const skills = [...names, "audit"].map(name => {
      const skill = Skill.Info.parse({ name, description: name, location: "builtin:" + name, content: "# " + name })
      return { name, description: name, location: skill.location, skill, enabled: name !== "audit" }
    })
    const tool = await loader.init({ skillSurface: {
      ...(family === "production" ? { family, tool_id: "skill" } : { family, tool_id: "mission_skill" }),
      agent, base_role, scope: "session", tool_available: true, unmounted_pool_count: 0, skills,
    } })
    const context: Tool.Context = {
      sessionID: "skills", messageID: "turn", agent, messages: [], abort: new AbortController().signal,
      executionSurface: Tool.executionSurface([loader.id], []), metadata() {},
    }
    for (const [params, query, expected] of [
      [{}, "", names],
      [{ query: "  \t" }, "", names],
      [{ query: " audit " }, "audit", ["audit-a", "audit-b", "audit-c", "audit-d", "audit-e"]],
    ] as const) {
      const result = await tool.execute(params, context)
      expect(result.metadata).toEqual({
        query, count: expected.length, total: 8, names: expected, name: "", dir: "", agent, scope: "session", truncated: false,
      })
      expect([...result.output.matchAll(/<name>([^<]+)<\/name>/g)].map(match => match[1])).toEqual([...expected])
      expect(result.output).toContain(`<matched>${expected.length}</matched>\n<total_compatible>8</total_compatible>`)
    }
  })
}

test("F-18 runtime operations determine project admission and preserve request identity", async () => {
  await using project = await memoryProject()
  const app = Server.App()
  const headers = { "x-opencorvus-directory": project.path }
  const requestIDs = new Set<string>()
  async function read(url: string, status: number, init?: RequestInit) {
    const response = await app.request(url, init)
    expect(response.status).toBe(status)
    const id = response.headers.get("x-opencorvus-request-id")
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    requestIDs.add(id!)
    return response.json()
  }
  for (const url of ["/missing-operation", "/global/missing-operation", "/missing?directory=a&directory=b"]) {
    expect(await read(url, 404)).toMatchObject({ name: "NotFoundError" })
  }
  expect(await read("/missing-operation", 404, { headers })).toMatchObject({ name: "NotFoundError" })
  expect(await read("/project/current", 400)).toMatchObject({ name: "DirectoryRequiredError" })
  expect(await read("/plugin/service/operation", 400)).toMatchObject({ name: "DirectoryRequiredError" })
  expect(await read("/global/health", 200)).toMatchObject({ healthy: true })
  expect(await read("/project/current", 200, { headers })).toMatchObject({ worktree: project.path })
  expect(requestIDs.size).toBe(8)
})

test("F-146 removal prunes the discovered default grant and preserves the other mounted Skill", async () => {
  await using project = await memoryProject()
  await using source = await memoryDirectory()
  const definition = (name: string) => `---\nname: ${name}\ndescription: Review release notes\n---\nRead the notes.\n`
  const name = "audit-external"
  const other = "audit-retained"
  await writeFile(path.join(source.path, "SKILL.md"), definition(name))
  await Instance.provide({ directory: project.path, fn: async () => {
    await SkillManager.importFile({ content: definition(other), policy: "allow" })
    const mount = (skill: string) => SkillMount.mountDefaultSkillToSquad({
      defaultSkillRef: defaultSkillRefFromName(skill), override: true,
    })
    await mount(other)
    const retained = (await Config.getProject()).skill_mounts
    await SkillManager.install({ kind: "path", value: source.path })
    try {
      await Config.updateProjectPatch({ skill_policy: { [name]: "allow" } })
      const matrix = await mount(name)
      const ref = defaultSkillRefFromName(name)
      expect(matrix.skills.find(skill => skill.ref === ref)).toMatchObject({
        name, projection_source: "default", location: path.join(source.path, "SKILL.md"),
      })
      expect(matrix.matrix.flatMap(row => row.grants)).toContainEqual(expect.objectContaining({
        ref, effective: true, enabled: true, project_override: true,
      }))
    } finally {
      expect(await SkillManager.remove({ kind: "path", source: source.path })).toBe(true)
    }
    expect((await Config.getProject()).skill_mounts).toEqual(retained)
    const after = await SkillMount.matrix()
    expect(after.matrix.flatMap(row => row.grants)).toContainEqual(expect.objectContaining({
      ref: defaultSkillRefFromName(other), effective: true, enabled: true,
    }))
  } })
})

async function reopenStorage() {
  await Instance.disposeAll()
  await Database.awaitEffectIdle(10_000)
  Database.close()
}

test("F-38 event target admission, fire allocation and exact receipts survive a restart", async () => {
  await using project = await memoryProject("events")
  await using foreign = await memoryProject("other")
  const outside = await Instance.provide({ directory: foreign.path, fn: () => Session.create({ kind: "assistant" }) })
  const event = { occurrenceID: crypto.randomUUID(), type: "audit.delivery", properties: {} }
  const saved = await Instance.provide({ directory: project.path, fn: async () => {
    const owner = await Session.create({ kind: "root", title: "Schedule owner" })
    const existing = await Session.create({ kind: "assistant", title: "Event target" })
    const draft = await ensureMissionSession({
      missionID: crypto.randomUUID(), defaultCwd: project.path, productPillar: "work", heldExpertSquadIDs: ["base"],
    })
    const mission = await missionOwner()
    async function create(name: string, sessionId?: string) {
      const request = await persistedScheduleRequest(owner.id, {
        action: "create_event", name, eventType: event.type, prompt: "Review delivery", oneShot: true,
        ...(sessionId === undefined ? {} : { sessionId }),
      })
      const { part } = request
      const receipt = await executeScheduleToolInput(request.input, {
        sessionID: owner.id, projectID: Instance.project.id,
        occurrence: { sessionID: owner.id, messageID: part.messageID, toolPartID: part.id, toolCallID: part.callID, toolName: "schedule" },
      })
      const job = Database.use(db => db.select().from(EventJobTable).where(eq(EventJobTable.tool_part_id, part.id)).get()!)
      expect(job.session_id).toBe(sessionId ?? null)
      expect(JSON.parse(receipt.output)).toEqual({
        jobId: job.definition_id, sessionId: job.session_id, name, eventType: event.type, oneShot: true, cooldownMs: 0, match: {},
      })
      expect(await recoverScheduledToolPart(part)).toEqual(receipt)
      return { id: job.definition_id, part, receipt }
    }
    await expect(create("foreign", outside.id)).rejects.toMatchObject({
      name: "NotFoundError", data: { message: `Session not found: ${outside.id}` },
    })
    await expect(create("draft", draft.id)).rejects.toMatchObject({
      name: "EventJobValidationError", data: { path: "sessionId" },
    })
    const resume = await create("resume", existing.id)
    const allocate = await create("allocate")
    const started = await create("started", mission.session.id)
    const { fires } = acceptOccurrence(event, () => {})
    expect(fires).toHaveLength(3)
    const fire = (id: string) => fires.find(row => row.event_job_id === id)!
    expect(fire(resume.id)).toMatchObject({ creates_session: false, target_session_id: existing.id })
    expect(fire(started.id)).toMatchObject({ target_session_id: mission.session.id, mission_opened_event_id: expect.any(String) })
    const fresh = fire(allocate.id)
    expect(Identifier.schema("session").parse(fresh.created_session_id)).toBe(fresh.target_session_id)
    expect(fresh.creates_session).toBe(true)
    const response = await Server.App().request("/experimental/event-schedule", {
      method: "POST", headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
      body: JSON.stringify({ name: "public", eventType: "audit.public", prompt: "Review", sessionId: existing.id }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: expect.any(String),
      name: "public",
      eventType: "audit.public",
      match: {},
      prompt: "Review",
      sessionId: existing.id,
      enabled: true,
      oneShot: false,
      cooldownMs: 0,
      lastRun: null,
      lastEvent: null,
      failureCount: 0,
      lastError: null,
    })
    return { receipts: [resume, allocate, started], targets: new Map(fires.map(row => [row.id, row.target_session_id])) }
  } })
  await reopenStorage()
  await Instance.provide({ directory: project.path, fn: async () => {
    for (const { part, receipt } of saved.receipts) expect(await recoverScheduledToolPart(part)).toEqual(receipt)
    expect(acceptOccurrence(event, () => {}).replayed).toBe(true)
    const targets = Database.readSnapshot(db => db.select().from(EventJobFireTable)
      .where(eq(EventJobFireTable.event_occurrence_id, event.occurrenceID)).all()
      .map(row => [row.id, projectEventFireInTransaction(db, row, Date.now()).target_session_id] as const))
    expect(new Map(targets)).toEqual(saved.targets)
  } })
})

const model = { providerID: "audit-memory", modelID: "session-prompt-owner-model" }

function globalProvider(apiURL: string) {
  return spyOn(Config, "getGlobal").mockResolvedValue(Config.Info.parse({
    model: `${model.providerID}/${model.modelID}`,
    provider: { [model.providerID]: controlledProviderDefinition(model.modelID, apiURL) },
  }))
}

async function completedTurn(sessionID: string, text: string) {
  const created = Date.now() - 200
  const user = Identifier.ascending("message")
  const assistant = Identifier.ascending("message")
  await Session.persistMessage({
    info: { id: user, sessionID, role: "user", author: "user", agent: "assistant", model, time: { created } },
    parts: [{ id: Identifier.ascending("part"), type: "text", messageID: user, sessionID, text }],
  })
  await Session.persistMessage({
    info: {
      id: assistant, sessionID, parentID: user, role: "assistant", author: "assistant", agent: "assistant",
      ...model, path: { cwd: Instance.directory, root: Instance.directory }, cost: 0, finish: "stop",
      time: { created: created + 10, completed: created + 20 },
      tokens: { total: 30, input: 20, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts: [{ id: Identifier.ascending("part"), type: "text", messageID: assistant, sessionID, text: "Verified the migration." }],
  })
}

function admittedSources() {
  return Database.readSnapshot(db => collectActiveGlobalSources(db).sources.map(source => source.sourceKey).sort())
}

function consolidatedSignals() {
  return Database.use(db => Object.fromEntries(
    readStoredEnvelope(db)!.consolidatedSources.map(source => [source.sourceKey, source.signals]),
  ))
}

test("F-02 anonymous handoffs stay local and a promoted Project can contribute subsequent preferences", async () => {
  await using destination = await memoryDirectory()
  await using project = await memoryProject("ordinary")
  const anonymous = await ImplicitProject.create()
  const handoff = {
    slug: "migration", title: "Storage migration", outcome: "completed",
    handoffSummary: "Migration verified", rolloutSummary: "The storage migration passed verification.",
  }
  let extraction: string | undefined
  const provider = startControlledStreamingProvider({
    memoryModelID: model.modelID,
    memoryReply: (): string => {
      if (extraction) {
        const reply = extraction
        extraction = undefined
        return reply
      }
      return controlledMemoryReply((provider.requests.at(-1)!.body as { messages: { role: string; content: string }[] }).messages)
    },
  })
  try {
    using global = globalProvider(provider.apiURL)
    await configurePermissionProject(anonymous.directory, model, provider.apiURL)
    await configurePermissionProject(project.path, model, provider.apiURL)
    async function sync(signal: string, expected: string[], revision: number, existingID?: string) {
      const projectID = Instance.project.id
      const sessionID = existingID ?? (await Session.create({ kind: "assistant", title: "Migration review" })).id
      await completedTurn(sessionID, "Verify the storage migration. " + signal)
      extraction = JSON.stringify({ ...handoff, globalPreferenceSignals: [signal] })
      const start = provider.requests.length
      const result = await CrossSessionMemoryCoordinator.syncProject({ sessionID, minIdleMs: 0 })
      expect(result.extraction).toMatchObject({ ready: 1, hasGlobalSignals: expected.length > 0 })
      const request = provider.requests[start]!.body as { messages: { role: string; content: string }[] }
      const system = request.messages.find(message => message.role === "system")!
      expect(system.content).toContain(expected.length ? "Extract globalPreferenceSignals" : "Cross-project preferences are disabled.")
      const row = Database.use(db => db.select().from(MemoryRolloutSummaryTable)
        .where(eq(MemoryRolloutSummaryTable.session_id, sessionID)).get())
      expect(row).toMatchObject({
        project_id: projectID, extraction_status: "ready", handoff_summary: handoff.handoffSummary,
        global_preference_signals: expected,
      })
      expect(SessionRolloutMemory.list(projectID)).toMatchObject([{ sessionID, handoffSummary: handoff.handoffSummary }])
      expect(result.projectMemory.status).toBe("idle")
      expect(result.globalMemory).toEqual({ status: "idle", revision })
      return sessionID
    }
    const first = await Instance.provide({ directory: anonymous.directory, fn: () => sync("Use tables.", [], 0) })
    expect(admittedSources()).toEqual([])
    const second = await Instance.provide({ directory: project.path, fn: () => sync("Keep it short.", ["Keep it short."], 1) })
    expect(admittedSources()).toEqual(["rollout:" + second])
    const promoted = await Instance.provide({ directory: anonymous.directory, fn: () =>
      ImplicitProject.promote({ project: anonymous.project, destinationParent: destination.path, name: "promoted" }) })
    await Instance.provide({ directory: promoted.directory, fn: () => sync("Give examples.", ["Give examples."], 2, first) })
    expect(consolidatedSignals()).toEqual({ ["rollout:" + first]: ["Give examples."], ["rollout:" + second]: ["Keep it short."] })
  } finally {
    await provider.server.stop(true)
  }
})

test.each(["ready", "noop"] as const)("F-02 %s rechecks the persisted owner when a stream finishes", async status => {
  await using project = await memoryProject()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<string>()
  const provider = startControlledStreamingProvider({ memoryReply: () => {
    started.resolve()
    return release.promise
  } })
  try {
    await configurePermissionProject(project.path, model, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID, projectID } = await Session.create({ kind: "assistant", title: "Scope change" })
      await completedTurn(sessionID, "Verify the migration and use tables.")
      const pending = SessionRolloutMemory.extractEligibleForProject({ sessionID, minIdleMs: 0 })
      await started.promise
      try {
        // Change the registered worktree while the original directory remains in the claimed input.
        const worktree = path.join(Global.Path.data, "projects", "2026", "12", "28", crypto.randomUUID())
        await mkdir(worktree, { recursive: true })
        expect(ImplicitProject.isAnonymousDirectory(worktree)).toBe(true)
        Database.immediateTransaction(db => db.update(ProjectTable)
          .set({ worktree }).where(eq(ProjectTable.id, projectID)).run())
      } finally {
        release.resolve(JSON.stringify({
          globalPreferenceSignals: ["Use tables"],
          ...(status === "noop" ? { preferencesOnly: true } : {
            slug: "scope", title: "Migration", outcome: "completed", handoffSummary: "Verified", rolloutSummary: "Migration passed",
          }),
        }))
      }
      const result = await pending
      const row = Database.use(db => db.select().from(MemoryRolloutSummaryTable)
        .where(eq(MemoryRolloutSummaryTable.session_id, sessionID)).get())
      expect(row).toMatchObject({
        project_id: projectID, extraction_status: status, global_preference_signals: [], last_error: null,
        handoff_summary: status === "ready" ? "Verified" : "",
      })
      expect(result).toMatchObject({ [status]: 1, hasGlobalSignals: false })
    } })
  } finally {
    await provider.server.stop(true)
  }
})

function saveSignals(session: Session.Info, signal: string, status: "ready" | "noop") {
  const table = MemoryRolloutSummaryTable
  const values = {
    extraction_status: status, global_preference_signals: [signal],
    ...(status === "ready" ? {
      slug: "review", title: "Project review", outcome: "completed" as const,
      handoff_summary: "Review finished", rollout_summary: "Reviewed the release.",
    } : {}),
  }
  Database.immediateTransaction(db => db.insert(table).values({
    session_id: session.id, project_id: session.projectID, directory: session.directory, keywords: [], pointers: [],
    ...values,
  }).onConflictDoUpdate({ target: table.session_id, set: values }).run())
}

test("F-60 blocked Project evidence survives independent global runs and resumes after restart and repair", async () => {
  await using blocked = await memoryProject("blocked")
  await using healthy = await memoryProject("healthy")
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    const source = await Instance.provide({ directory: blocked.path, fn: async () => {
      const old = await Session.create({ kind: "assistant", title: "Earlier evidence" })
      const fresh = await Session.create({ kind: "assistant", title: "New evidence" })
      saveSignals(old, "Use examples", "noop")
      GlobalUserMemory.updateContent({ content: "Use examples", expectedRevision: 0 })
      saveSignals(old, "Use diagrams", "ready")
      saveSignals(fresh, "Explain briefly", "noop")
      const result = await CrossSessionMemoryCoordinator.syncProject({ minIdleMs: 0 })
      expect(result.projectMemory).toEqual({ status: "unavailable", revision: 0 })
      expect(result.globalMemory).toEqual({ status: "idle", revision: 1 })
      expect(GlobalUserMemory.read()).toMatchObject({ pendingChanges: 0, content: "Use examples\n" })
      return { old: "rollout:" + old.id, fresh: "rollout:" + fresh.id, projectID: old.projectID }
    } })
    using global = globalProvider(provider.apiURL)
    const available = await Instance.provide({ directory: healthy.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Independent preferences" })
      saveSignals(session, "Cite sources", "noop")
      const note = GlobalUserMemory.addNote({ sourceProjectID: source.projectID, content: "Include dates" })
      const keys = ["note:" + note.id, "rollout:" + session.id]
      expect(admittedSources()).toEqual(keys)
      const results = await Promise.all([GlobalUserMemory.organize(), GlobalUserMemory.organize()])
      expect(results).toEqual([{ status: "idle", revision: 2 }, { status: "idle", revision: 2 }])
      return { [keys[0]!]: ["Include dates"], [keys[1]!]: ["Cite sources"] }
    } })
    expect(consolidatedSignals()).toEqual({ [source.old]: ["Use examples"], ...available })
    await reopenStorage()
    await Instance.provide({ directory: blocked.path, fn: async () => {
      expect(await GlobalUserMemory.organize()).toEqual({ status: "idle", revision: 2 })
      expect(GlobalUserMemory.read().content).toBe("Use examples\n")
      await configurePermissionProject(blocked.path, model, provider.apiURL)
      ProjectMemoryOrganizer.init()
      const timeout = AbortSignal.timeout(15_000)
      while (GlobalUserMemory.read().revision === 2) {
        timeout.throwIfAborted()
        await Bun.sleep(25)
      }
      expect(ProjectMemory.read(source.projectID)).toMatchObject({ revision: 1, status: "idle" })
      expect(GlobalUserMemory.read()).toMatchObject({ revision: 3, pendingChanges: 0 })
      expect(consolidatedSignals()).toEqual({ [source.old]: ["Use diagrams"], [source.fresh]: ["Explain briefly"], ...available })
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("F-60 global settlement rechecks Project admission after streaming", async () => {
  await using project = await memoryProject()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<string>()
  const provider = startControlledStreamingProvider({ memoryReply: () => {
    started.resolve()
    return release.promise
  } })
  try {
    using global = globalProvider(provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Pending change" })
      saveSignals(session, "Use diagrams", "noop")
      const pending = GlobalUserMemory.organize({ sessionID: session.id })
      await started.promise
      try {
        expect(Database.immediateTransaction(db => ProjectMemory.beginOrganizerAttemptInTransaction(db, {
          projectID: session.projectID, leaseID: "in-flight", expectedRevision: 0,
        }))).toMatchObject({ id: "in-flight" })
      } finally {
        release.resolve(JSON.stringify({ disposition: "organized", baseRevision: 0, markdown: "Use diagrams" }))
      }
      expect(await pending).toEqual({ status: "idle", revision: 0 })
      expect(GlobalUserMemory.read()).toMatchObject({ content: "", revision: 0, pendingChanges: 0 })
      expect(Database.immediateTransaction(db => ProjectMemory.setStatusInTransaction(db, {
        projectID: session.projectID, status: "idle", generation: "ready", leaseID: "in-flight", expectedRevision: 0,
      }))).toBe(true)
      expect(await GlobalUserMemory.organize()).toEqual({ status: "idle", revision: 1 })
      expect(consolidatedSignals()).toEqual({ ["rollout:" + session.id]: ["Use diagrams"] })
    } })
  } finally {
    await provider.server.stop(true)
  }
})

test("F-63 only a committed Project revision advances its timestamp through retries, invalidation and restart", async () => {
  await using project = await memoryProject()
  const t = Date.now() - 10_000
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Document clock" })
    const projectID = session.projectID
    const begin = (leaseID: string, expectedRevision: number, timeUpdated: number) => {
      const lease = Database.immediateTransaction(db => ProjectMemory.beginOrganizerAttemptInTransaction(db, {
        projectID, leaseID, expectedRevision, timeUpdated, leaseTtlMs: 500,
      }))
      expect(lease).toMatchObject({ id: leaseID, expiresAt: timeUpdated + 500 })
    }
    const stable = (status: string) => expect(ProjectMemory.read(projectID)).toMatchObject({
      revision: 2, timeUpdated: t + 200, content: "Revision two\n", status,
    })
    for (const [index, markdown] of ["Revision one", "Revision two"].entries()) {
      const occurrenceID = "commit-" + index
      const timeUpdated = t + (index + 1) * 100
      Database.immediateTransaction(db => ProjectMemory.captureOccurrenceInTransaction(db, {
        projectID, sessionID: session.id, occurrenceID, occurrenceKind: "interaction_reply",
        timeCreated: timeUpdated - 20, text: markdown, surface: "audit",
      }))
      begin(occurrenceID, index, timeUpdated - 10)
      expect(Database.immediateTransaction(db => ProjectMemory.commitOrganizationInTransaction(db, {
        projectID, leaseID: occurrenceID, baseRevision: index, coveredOccurrenceIDs: [occurrenceID], markdown, timeUpdated,
      }))).toMatchObject({ revision: index + 1 })
    }
    stable("idle")
    begin("unavailable", 2, t + 300)
    stable("organizing")
    expect(Database.immediateTransaction(db => ProjectMemory.markUnavailableAndTrimInTransaction(db, {
      projectID, leaseID: "unavailable", expectedRevision: 2, expectedOccurrenceIDs: [], generation: "missing",
      pendingAvailabilityLimit: 2, allowTrim: false, timeUpdated: t + 301, message: "No model selected",
    }))).toEqual({ applied: true, droppedOccurrenceIDs: [] })
    stable("unavailable")
    for (const leaseID of ["first", "second"]) {
      begin(leaseID, 2, t + 400)
      stable("organizing")
      expect(Database.immediateTransaction(db => ProjectMemory.releaseOrganizerAttemptInTransaction(db, {
        projectID, leaseID,
      }))).toBe(true)
      stable("retry_wait")
    }
    begin("superseded", 2, t + 500)
    Database.immediateTransaction(db => ProjectMemory.invalidateOrganizerAvailabilityInTransaction(db, { projectID }))
    stable("retry_wait")
    begin("capacity", 2, t + 600)
    expect(Database.immediateTransaction(db => ProjectMemory.setStatusInTransaction(db, {
      projectID, leaseID: "capacity", status: "capacity_reached", message: "At capacity", generation: "limit",
      timeUpdated: t + 601,
    }))).toBe(true)
    stable("capacity_reached")
    expect(ProjectMemory.acknowledgeNotice({ projectID, generation: "limit" })).toBe(true)
    stable("capacity_reached")
    saveSignals(session, "Cite sources", "ready")
    const stale = toConsolidatedRolloutRefs(ProjectMemory.readForOrganization(projectID).activeRollouts)
    begin("stale", 2, t + 700)
    Database.immediateTransaction(db => db.update(MemoryRolloutSummaryTable)
      .set({ handoff_summary: "New facts" }).where(eq(MemoryRolloutSummaryTable.session_id, session.id)).run())
    expect(Database.immediateTransaction(db => ProjectMemory.commitOrganizationInTransaction(db, {
      projectID, leaseID: "stale", baseRevision: 2, coveredOccurrenceIDs: [], markdown: "Outdated",
      rollouts: { refs: stale, selection: {} }, timeUpdated: t + 701,
    }))).toMatchObject({ status: "retry_wait", revision: 2 })
    stable("retry_wait")
  } })
  await reopenStorage()
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    expect(ProjectMemory.read(projectID)).toMatchObject({ revision: 2, timeUpdated: t + 200, status: "retry_wait" })
    const refs = toConsolidatedRolloutRefs(ProjectMemory.readForOrganization(projectID).activeRollouts)
    Database.immediateTransaction(db => {
      ProjectMemory.beginOrganizerAttemptInTransaction(db, { projectID, leaseID: "third", expectedRevision: 2, timeUpdated: t + 800 })
      ProjectMemory.commitOrganizationInTransaction(db, {
        projectID, leaseID: "third", baseRevision: 2, coveredOccurrenceIDs: [], markdown: "Revision three",
        rollouts: { refs, selection: {} }, timeUpdated: t + 810,
      })
    })
    expect(ProjectMemory.read(projectID)).toMatchObject({ revision: 3, timeUpdated: t + 810, content: "Revision three\n" })
  } })
})
